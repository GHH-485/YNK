import { RRule, rrulestr } from 'rrule';
import { q, tx } from '../db';

export function nextOccurrence(rrule: string, from: Date): Date | null {
  try {
    return rrulestr(rrule, { dtstart: from }).after(from, false);
  } catch {
    return null;
  }
}

/**
 * Clone a recurring task into its next occurrence. Copies assignees, tags,
 * checklist structure and custom field values; remaps dates relative to the
 * previous due date.
 */
export async function spawnOccurrence(taskId: number, forceDate?: Date): Promise<number | null> {
  return tx(async (client) => {
    const { rows: [rule] } = await client.query(
      'SELECT * FROM recurring_rules WHERE task_id=$1 AND active FOR UPDATE', [taskId],
    );
    if (!rule) return null;
    const { rows: [task] } = await client.query(
      `SELECT t.*, s.key AS space_key, (
         SELECT st.id FROM statuses st WHERE st.workspace_id=t.workspace_id
         AND st.scope_id IN (l.id,l.folder_id,l.space_id) AND st.bucket='not_started'
         ORDER BY CASE st.scope_id WHEN l.id THEN 0 WHEN l.folder_id THEN 1 ELSE 2 END, st.position LIMIT 1
       ) AS initial_status FROM tasks t JOIN lists l ON l.id=t.primary_list_id
       JOIN spaces s ON s.id=l.space_id
       WHERE t.id=$1 AND t.deleted_at IS NULL AND l.deleted_at IS NULL AND s.deleted_at IS NULL`, [taskId],
    );
    if (!task) return null;
    const now = new Date();
    const scheduled = rule.next_run_at ? new Date(rule.next_run_at) : null;
    const completed = task.completed_at ? new Date(task.completed_at) : null;
    const due = rule.mode === 'on_schedule'
      ? scheduled && scheduled <= now
      : completed && (!rule.last_run_at || completed > new Date(rule.last_run_at));
    if (!forceDate && !due) return null;
    const anchor = forceDate ?? (rule.mode === 'on_schedule' ? scheduled! : (nextOccurrence(rule.rrule, completed!) ?? now));
    const shiftMs = task.due_date ? anchor.getTime() - new Date(task.due_date).getTime() : 0;
    const inserted = await client.query(
      `INSERT INTO tasks (
         workspace_id, primary_list_id, title, description, description_text, status_id,
         priority, task_type, start_date, due_date, date_all_day, time_estimate,
         sprint_points, custom_id, created_by, parent_task_id
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
      [
        task.workspace_id, task.primary_list_id, task.title, task.description, task.description_text,
        task.initial_status, task.priority, task.task_type,
        task.start_date ? new Date(new Date(task.start_date).getTime() + shiftMs) : null,
        anchor, task.date_all_day, task.time_estimate, task.sprint_points, null,
        task.created_by,
        null,
      ],
    );
    const id = Number(inserted.rows[0].id);
    await client.query('UPDATE tasks SET custom_id=$1 WHERE id=$2', [task.space_key + '-' + id, id]);
    await client.query(
      'INSERT INTO task_list_placements (task_id, list_id, is_primary) VALUES ($1,$2,true) ON CONFLICT DO NOTHING',
      [id, task.primary_list_id],
    );
    await client.query(
      `INSERT INTO task_assignees (task_id, user_id, assigned_by)
       SELECT $1, a.user_id, a.assigned_by FROM task_assignees a
       JOIN workspace_members m ON m.workspace_id=$3 AND m.user_id=a.user_id AND m.status='active' AND m.role<>'guest'
       WHERE a.task_id=$2`,
      [id, taskId, task.workspace_id],
    );
    await client.query(
      `INSERT INTO task_tags (task_id, tag_id) SELECT $1, tag_id FROM task_tags WHERE task_id=$2`,
      [id, taskId],
    );
    const { rows: checklists } = await client.query('SELECT id,title,position FROM checklists WHERE task_id=$1', [taskId]);
    for (const checklist of checklists) {
      const { rows: [copy] } = await client.query(
        'INSERT INTO checklists (task_id,title,position) VALUES ($1,$2,$3) RETURNING id',
        [id, checklist.title, checklist.position],
      );
      await client.query(
        `INSERT INTO checklist_items (checklist_id,content,position)
         SELECT $1,content,position FROM checklist_items WHERE checklist_id=$2`, [copy.id, checklist.id],
      );
    }
    await client.query(
      `INSERT INTO custom_field_values (task_id, field_id, value, num_value, text_value, date_value)
       SELECT $1, field_id, value, num_value, text_value, date_value
       FROM custom_field_values WHERE task_id=$2`,
      [id, taskId],
    );
    if (!forceDate) {
      const next = rule.mode === 'on_schedule' ? nextOccurrence(rule.rrule, anchor) : null;
      await client.query(
        `UPDATE recurring_rules SET last_run_at=now(), next_run_at=$1, run_count=run_count+1,
           active=CASE WHEN mode='on_schedule' AND $1::timestamptz IS NULL THEN false ELSE active END
           WHERE task_id=$2`, [next, taskId],
      );
    }
    return id;
  });
}

/** Scan rules whose next run is due; returns number of occurrences created. */
export async function processDueRecurrences(): Promise<number> {
  const due = await q<any>(
    `SELECT r.task_id FROM recurring_rules r JOIN tasks t ON t.id=r.task_id
     WHERE r.active AND t.deleted_at IS NULL AND ((r.mode='on_schedule' AND r.next_run_at<=now())
       OR (r.mode='on_complete' AND t.completed_at>coalesce(r.last_run_at,'-infinity')))
     ORDER BY r.next_run_at NULLS LAST, r.task_id LIMIT 50`,
  );
  let created = 0;
  for (const row of due) {
    const id = await spawnOccurrence(Number(row.task_id));
    if (id) created += 1;
  }
  return created;
}

export function parseHumanSchedule(input: {
  frequency: 'daily' | 'weekly' | 'monthly' | 'yearly';
  interval?: number;
  weekdays?: number[];
}): string {
  const freq = { daily: RRule.DAILY, weekly: RRule.WEEKLY, monthly: RRule.MONTHLY, yearly: RRule.YEARLY }[input.frequency];
  const parts = [`FREQ=${RRule.FREQUENCIES[freq]}`, `INTERVAL=${input.interval ?? 1}`];
  if (input.frequency === 'weekly' && input.weekdays?.length) {
    const map = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
    parts.push(`BYDAY=${input.weekdays.map((d) => map[d]).join(',')}`);
  }
  const start = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return `DTSTART:${start}\nRRULE:${parts.join(';')}`;
}
