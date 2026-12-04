import { RRule } from 'rrule';
import { one, q, tx } from '../db';

export function nextOccurrence(rrule: string, from: Date, timezone = 'UTC'): Date | null {
  try {
    const rule = RRule.fromString(rrule);
    const next = rule.after(from, false);
    if (next) return next;
    const yearAhead = new Date(from.getTime() + 366 * 24 * 3600 * 1000);
    return rule.after(yearAhead, false) ?? null;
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
  const task = await one<any>('SELECT * FROM tasks WHERE id=$1 AND deleted_at IS NULL', [taskId]);
  const rule = await one<any>('SELECT * FROM recurring_rules WHERE task_id=$1 AND active', [taskId]);
  if (!task || !rule) return null;

  const anchor = forceDate ?? (await nextOccurrence(rule.rrule, rule.next_run_at ? new Date(rule.next_run_at) : new Date()));
  if (!anchor) return null;

  const shiftMs = task.due_date ? anchor.getTime() - new Date(task.due_date).getTime() : 0;

  const newTask = await tx(async (client) => {
    const inserted = await client.query(
      `INSERT INTO tasks (
         workspace_id, primary_list_id, title, description, description_text, status_id,
         priority, task_type, start_date, due_date, date_all_day, time_estimate,
         sprint_points, custom_id, created_by, parent_task_id
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
      [
        task.workspace_id, task.primary_list_id, task.title, task.description, task.description_text,
        task.status_id, task.priority, task.task_type,
        task.start_date ? new Date(new Date(task.start_date).getTime() + shiftMs) : null,
        anchor, task.date_all_day, task.time_estimate, task.sprint_points, task.custom_id,
        task.created_by,
        null,
      ],
    );
    const id = inserted.rows[0].id as number;
    await client.query(
      'INSERT INTO task_list_placements (task_id, list_id, is_primary) VALUES ($1,$2,true) ON CONFLICT DO NOTHING',
      [id, task.primary_list_id],
    );
    await client.query(
      `INSERT INTO task_assignees (task_id, user_id, assigned_by)
       SELECT $1, user_id, assigned_by FROM task_assignees WHERE task_id=$2`,
      [id, taskId],
    );
    await client.query(
      `INSERT INTO task_tags (task_id, tag_id) SELECT $1, tag_id FROM task_tags WHERE task_id=$2`,
      [id, taskId],
    );
    await client.query(
      `INSERT INTO checklists (task_id, title, position)
       SELECT $1, title, position FROM checklists WHERE task_id=$2`,
      [id, taskId],
    );
    await client.query(
      `INSERT INTO checklist_items (checklist_id, content, position)
       SELECT nc.id, ci.content, ci.position
       FROM checklists nc
       JOIN checklists oc ON oc.task_id=$2 AND oc.position=nc.position
       JOIN checklist_items ci ON ci.checklist_id=oc.id
       WHERE nc.task_id=$1`,
      [id, taskId],
    );
    await client.query(
      `INSERT INTO custom_field_values (task_id, field_id, value, num_value, text_value, date_value)
       SELECT $1, field_id, value, num_value, text_value, date_value
       FROM custom_field_values WHERE task_id=$2`,
      [id, taskId],
    );
    return id;
  });

  await q(
    `UPDATE recurring_rules SET last_run_at=now(), next_run_at=$1, run_count=run_count+1 WHERE task_id=$2`,
    [anchor, taskId],
  );
  return newTask;
}

/** Scan rules whose next run is due; returns number of occurrences created. */
export async function processDueRecurrences(): Promise<number> {
  const due = await q<any>(
    `SELECT task_id FROM recurring_rules
     WHERE active AND ((next_run_at IS NOT NULL AND next_run_at <= now())
       OR (mode='on_complete' AND next_run_at IS NULL))
     LIMIT 50`,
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
  return `RRULE:${parts.join(';')}`;
}
