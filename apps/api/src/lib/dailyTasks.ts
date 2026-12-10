import { q, tx } from '../db';
import { notify } from './activity';
import { resolveScopeAccess } from './permissions';

const due = `r.active AND (now() AT TIME ZONE r.timezone)::time >= r.run_time
  AND (r.last_day IS NULL OR r.last_day < (now() AT TIME ZONE r.timezone)::date)`;

export async function runDailyTasks(): Promise<number> {
  const candidates = await q<{ id: string }>(`SELECT r.id FROM daily_task_rules r WHERE ${due} ORDER BY r.last_day NULLS FIRST, r.id`);
  let created = 0;
  for (const candidate of candidates) {
    const result = await tx(async client => {
      const { rows: [rule] } = await client.query(
        `SELECT r.*, s.key AS space_key, (now() AT TIME ZONE r.timezone)::date::text AS day,
           (((now() AT TIME ZONE r.timezone)::date + r.due_time)
             + CASE WHEN r.due_time < r.run_time THEN interval '1 day' ELSE interval '0' END) AT TIME ZONE r.timezone AS due_at,
           (SELECT st.id FROM statuses st WHERE st.workspace_id=r.workspace_id AND st.bucket='not_started'
            AND st.scope_id IN (l.id,l.folder_id,l.space_id)
            ORDER BY CASE st.scope_id WHEN l.id THEN 0 WHEN l.folder_id THEN 1 ELSE 2 END,st.position LIMIT 1) AS status_id
         FROM daily_task_rules r JOIN lists l ON l.id=r.list_id AND l.deleted_at IS NULL
         JOIN workspaces w ON w.id=r.workspace_id AND w.deleted_at IS NULL
         JOIN spaces s ON s.id=l.space_id AND s.deleted_at IS NULL
         WHERE r.id=$1 AND ${due} FOR UPDATE OF r`, [candidate.id],
      );
      if (!rule) return null;
      const { rows: members } = await client.query<{ user_id: string }>(
        `SELECT m.user_id FROM workspace_members m JOIN users u ON u.id=m.user_id AND u.deleted_at IS NULL
         LEFT JOIN custom_roles cr ON cr.id=m.custom_role_id
         WHERE m.workspace_id=$1 AND m.status='active' AND m.role<>'guest'
          AND (m.user_id=$2 OR ($2::uuid IS NULL AND (cr.id::text=$3 OR m.role::text=$3)))`,
        [rule.workspace_id, rule.assignee_id, rule.target_role],
      );
      const targets: string[] = [];
      for (const member of members) {
        const access = await resolveScopeAccess(member.user_id, { workspaceId: rule.workspace_id, listId: rule.list_id }).catch(error => {
          if (error.statusCode === 403 || error.statusCode === 404) return null;
          throw error;
        });
        if (access && access.features.tasks !== false) targets.push(member.user_id);
      }
      if (!targets.length) return null;
      const { rows: [task] } = await client.query(
        `INSERT INTO tasks(workspace_id,primary_list_id,title,description,description_text,status_id,due_date,created_by)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [rule.workspace_id, rule.list_id, rule.title, JSON.stringify({ type:'doc', content: rule.description
          ? [{ type:'paragraph', content:[{ type:'text', text:rule.description }] }] : [] }),
        rule.description, rule.status_id, rule.due_at, rule.created_by],
      );
      await client.query('UPDATE tasks SET custom_id=$1 WHERE id=$2', [rule.space_key + '-' + task.id, task.id]);
      await client.query('INSERT INTO task_list_placements(task_id,list_id,is_primary,added_by) VALUES($1,$2,true,$3)', [task.id, rule.list_id, rule.created_by]);
      await client.query('INSERT INTO task_assignees(task_id,user_id,assigned_by) SELECT $1,unnest($2::uuid[]),$3', [task.id, targets, rule.created_by]);
      await client.query('UPDATE daily_task_rules SET last_day=$2 WHERE id=$1', [rule.id, rule.day]);
      return { rule, task, targets };
    });
    if (!result) continue;
    created++;
    await notify({ workspaceId: result.rule.workspace_id, userIds: result.targets, kind: 'assignment',
      title: `Assigned: ${result.rule.title}`, entityType: 'task', entityId: result.task.id, actorId: result.rule.created_by });
  }
  return created;
}
