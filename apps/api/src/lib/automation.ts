import { one, q } from '../db';
import { logActivity, notify } from './activity';
import { chat, getAiConfig } from '../services/ai';
import { requireTaskAccess } from './permissions';

export interface AutomationAction {
  type: string;
  [key: string]: unknown;
}
export interface AutomationCondition {
  field: string;
  op: string;
  value?: unknown;
}
export interface TriggerContext {
  workspaceId: string;
  task: any;
  taskId: number;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  actorId?: string | null;
}

const norm = (value: unknown) =>
  value === null || value === undefined ? '' : String(value).trim().toLowerCase();

function fieldValue(ctx: TriggerContext, field: string): unknown {
  const task = ctx.task;
  if (field.startsWith('cf:')) {
    const id = field.slice(3);
    return task.custom_fields?.[id]?.value ?? task.custom_fields?.[id] ?? null;
  }
  switch (field) {
    case 'status':
      return task.status_name ?? task.status_id;
    case 'status_bucket':
      return task.status_bucket;
    case 'assignee':
      return (task.assignees ?? []).map((a: any) => a.userId ?? a.user_id);
    case 'tag':
      return (task.tags ?? []).map((t: any) => t.name);
    default:
      return task[field];
  }
}

export function evaluateConditions(ctx: TriggerContext, conditions: AutomationCondition[]): boolean {
  if (!Array.isArray(conditions) || conditions.length === 0) return true;
  return conditions.every((c) => {
    const actual = fieldValue(ctx, c.field);
    const expected = c.value;
    switch (c.op) {
      case 'is':
        return Array.isArray(actual) ? actual.map(norm).includes(norm(expected)) : norm(actual) === norm(expected);
      case 'is_not':
        return norm(actual) !== norm(expected);
      case 'contains':
        return norm(actual).includes(norm(expected));
      case 'not_contains':
        return !norm(actual).includes(norm(expected));
      case 'gt':
        return Number(actual) > Number(expected);
      case 'gte':
        return Number(actual) >= Number(expected);
      case 'lt':
        return Number(actual) < Number(expected);
      case 'lte':
        return Number(actual) <= Number(expected);
      case 'in':
        return Array.isArray(expected) && expected.map(norm).includes(norm(actual));
      case 'not_in':
        return Array.isArray(expected) && !expected.map(norm).includes(norm(actual));
      case 'empty':
        return actual === null || actual === undefined || actual === '' || (Array.isArray(actual) && actual.length === 0);
      case 'not_empty':
        return !(actual === null || actual === undefined || actual === '' || (Array.isArray(actual) && actual.length === 0));
      case 'changed_from':
        return norm(ctx.before?.status_name ?? ctx.before?.status) === norm(expected);
      case 'changed_to':
        return norm(ctx.after?.status_name ?? ctx.after?.status) === norm(expected);
      default:
        return false;
    }
  });
}

async function firstStatusId(workspaceId: string, listId: string, bucket = 'not_started'): Promise<string | null> {
  const row = await one<{ id: string }>(
    `SELECT s.id FROM statuses s
     WHERE s.workspace_id=$1 AND s.bucket=$2
       AND (s.scope_id IN (SELECT space_id FROM lists WHERE id=$3)
            OR s.scope_id IN (SELECT folder_id FROM lists WHERE id=$3))
     ORDER BY s.position LIMIT 1`,
    [workspaceId, bucket, listId],
  );
  return row?.id ?? null;
}

async function resolveStatus(workspaceId: string, task: any, value: unknown): Promise<string | null> {
  if (!value) return null;
  const row = await one<{ id: string }>(
    `SELECT id FROM statuses
     WHERE workspace_id=$1 AND (id::text=$2 OR lower(name)=lower($2))
       AND (scope_id=(SELECT space_id FROM lists WHERE id=$3) OR scope_id=(SELECT folder_id FROM lists WHERE id=$3))
     ORDER BY position LIMIT 1`,
    [workspaceId, String(value), task.primary_list_id],
  );
  return row?.id ?? null;
}

async function applyAction(action: AutomationAction, ctx: TriggerContext): Promise<Record<string, unknown>> {
  const { workspaceId, taskId, task } = ctx;
  const value = action.value as any;
  switch (action.type) {
    case 'set_status': {
      const statusId = await resolveStatus(workspaceId, task, value);
      if (!statusId) return { skipped: 'status_not_found' };
      const st = await one<any>('SELECT name,bucket FROM statuses WHERE id=$1', [statusId]);
      await q(
        `UPDATE tasks SET status_id=$1,
           completed_at = CASE WHEN $2='done' AND completed_at IS NULL THEN now() ELSE completed_at END,
           closed_at = CASE WHEN $2='closed' AND closed_at IS NULL THEN now() ELSE closed_at END
         WHERE id=$3`,
        [statusId, st?.bucket, taskId],
      );
      await logActivity({
        workspaceId, entityType: 'task', entityId: taskId, actorId: null,
        verb: 'automation.status', field: 'status', newValue: st?.name,
      });
      return { status: st?.name };
    }
    case 'set_priority':
      await q('UPDATE tasks SET priority=$1 WHERE id=$2', [String(value), taskId]);
      return { priority: value };
    case 'set_custom_field': {
      const fieldId = String(action.field_id);
      await q(
        `INSERT INTO custom_field_values (task_id, field_id, value, num_value, text_value)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (task_id, field_id) DO UPDATE SET value=EXCLUDED.value, num_value=EXCLUDED.num_value,
           text_value=EXCLUDED.text_value, updated_at=now()`,
        [taskId, fieldId, JSON.stringify(value), Number.isFinite(Number(value)) ? Number(value) : null, String(value)],
      );
      return { fieldId };
    }
    case 'assign': {
      let userId = action.user_id ? String(action.user_id) : null;
      if (!userId || userId === 'auto' || userId === 'workload') {
        const member = await one<{ user_id: string }>(
          `SELECT wm.user_id FROM workspace_members wm
           LEFT JOIN task_assignees ta ON ta.user_id = wm.user_id
             AND ta.task_id IN (SELECT id FROM tasks WHERE workspace_id=$1 AND completed_at IS NULL AND deleted_at IS NULL)
           WHERE wm.workspace_id=$1 AND wm.role <> 'guest'
           GROUP BY wm.user_id ORDER BY count(ta.task_id) ASC, random() LIMIT 1`,
          [workspaceId],
        );
        userId = member?.user_id ?? null;
      }
      if (!userId) return { skipped: 'no_assignee' };
      await q(
        'INSERT INTO task_assignees (task_id, user_id, assigned_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
        [taskId, userId, ctx.actorId ?? null],
      );
      await notify({
        workspaceId, userIds: [userId], kind: 'assignment',
        title: `Assigned to you by automation: ${task.title}`,
        entityType: 'task', entityId: taskId, actorId: ctx.actorId ?? null,
      });
      return { assigned: userId };
    }
    case 'create_subtask': {
      const title = String(action.title ?? 'Automated subtask');
      const statusId = await firstStatusId(workspaceId, task.primary_list_id);
      const row = await one<{ id: string }>(
        `INSERT INTO tasks (workspace_id, primary_list_id, parent_task_id, title, status_id, priority, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [workspaceId, task.primary_list_id, taskId, title, statusId, task.priority ?? 'normal', ctx.actorId ?? null],
      );
      await q('INSERT INTO task_list_placements (task_id, list_id, is_primary) VALUES ($1,$2,true) ON CONFLICT DO NOTHING', [row!.id, task.primary_list_id]);
      return { subtaskId: row!.id };
    }
    case 'comment':
    case 'add_comment': {
      const text = String(value ?? action.text ?? '');
      await q(
        `INSERT INTO comments (workspace_id, entity_type, entity_id, author_id, body, body_text)
         VALUES ($1,'task',$2,$3,$4,$5)`,
        [workspaceId, String(taskId), ctx.actorId ?? null, JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] }), text],
      );
      return { commented: true };
    }
    case 'notify': {
      const recipients: string[] = action.user_id ? [String(action.user_id)] : task.assignees?.map((a: any) => a.userId ?? a.user_id) ?? [];
      const visible = await Promise.all(recipients.map(async (userId) => {
        try { await requireTaskAccess(userId, taskId, 'view'); return userId; }
        catch (error) {
          if ([403, 404].includes((error as { statusCode?: number }).statusCode ?? 0)) return null;
          throw error;
        }
      }));
      const userIds = visible.filter((userId): userId is string => Boolean(userId));
      await notify({
        workspaceId, userIds, kind: 'automation',
        title: String(value ?? `Automation update on ${task.title}`),
        entityType: 'task', entityId: taskId, actorId: ctx.actorId ?? null,
      });
      return { notified: userIds.length };
    }
    case 'webhook': {
      const { addJob, Q } = await import('../queues');
      await addJob(Q.webhooks, 'deliver', {
        workspaceId,
        url: String(action.url ?? ''),
        secret: action.secret ? String(action.secret) : null,
        event: 'automation',
        payload: { taskId, task: ctx.task, action: action.type },
      });
      return { queued: true };
    }
    case 'email': {
      const { addJob, Q } = await import('../queues');
      await addJob(Q.email, 'send', {
        to: String(action.to ?? ''),
        subject: String(action.subject ?? `YNK automation: ${task.title}`),
        text: String(action.body ?? `Task: ${task.title}`),
      });
      return { queued: true };
    }
    case 'move_to_list':
    case 'add_to_list': {
      const listId = String(action.list_id);
      const isPrimary = action.type === 'move_to_list';
      if (isPrimary) {
        await q('UPDATE tasks SET primary_list_id=$1 WHERE id=$2', [listId, taskId]);
      }
      await q(
        `INSERT INTO task_list_placements (task_id, list_id, is_primary, added_by)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (task_id, list_id) DO UPDATE SET is_primary = EXCLUDED.is_primary`,
        [taskId, listId, isPrimary, ctx.actorId ?? null],
      );
      return { listId };
    }
    case 'apply_template': {
      const template = await one<any>(
        'SELECT payload FROM templates WHERE id=$1 AND workspace_id=$2',
        [String(action.template_id), workspaceId],
      );
      const items: string[] = template?.payload?.checklist ?? template?.payload?.subtasks ?? [];
      for (const item of items) {
        await q(
          `INSERT INTO checklists (task_id, title) VALUES ($1,$2)`,
          [taskId, String(item)],
        );
      }
      return { applied: items.length };
    }
    case 'ai_agent': {
      const config = await getAiConfig(workspaceId);
      const output = await chat(config, [
        { role: 'system', content: String(action.instructions ?? 'You are a project triage assistant. Reply with one short action recommendation.') },
        { role: 'user', content: `Task: ${task.title}\nDescription: ${task.description_text ?? ''}\nPriority: ${task.priority}\nStatus: ${task.status_name ?? ''}` },
      ]);
      await q(
        `INSERT INTO comments (workspace_id, entity_type, entity_id, author_id, body, body_text)
         VALUES ($1,'task',$2,NULL,$3,$4)`,
        [workspaceId, String(taskId), JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: output }] }] }), output],
      );
      return { ai: output.slice(0, 500) };
    }
    default:
      return { skipped: `unknown_action:${action.type}` };
  }
}

export async function runAutomation(automationId: string, ctx: TriggerContext): Promise<{ ran: boolean; results: unknown[] }> {
  const automation = await one<any>('SELECT * FROM automations WHERE id=$1 AND enabled', [automationId]);
  if (!automation) return { ran: false, results: [] };
  if (!evaluateConditions(ctx, automation.conditions ?? [])) return { ran: false, results: [] };

  const started = Date.now();
  const results: unknown[] = [];
  const run = await one<{ id: string }>(
    `INSERT INTO automation_runs (automation_id, status, trigger_payload) VALUES ($1,'running',$2) RETURNING id`,
    [automationId, JSON.stringify({ taskId: ctx.taskId, before: ctx.before, after: ctx.after })],
  );
  try {
    for (const action of automation.actions as AutomationAction[]) {
      results.push(await applyAction(action, ctx));
    }
    await q(
      `UPDATE automation_runs SET status='success', result=$1, duration_ms=$2 WHERE id=$3`,
      [JSON.stringify(results), Date.now() - started, run!.id],
    );
    await q('UPDATE automations SET run_count=run_count+1, last_run_at=now() WHERE id=$1', [automationId]);
    return { ran: true, results };
  } catch (err) {
    await q(`UPDATE automation_runs SET status='failed', error=$1, duration_ms=$2 WHERE id=$3`, [
      (err as Error).message,
      Date.now() - started,
      run!.id,
    ]);
    throw err;
  }
}

/**
 * Trigger events the task engine emits, with the dotted spellings people (and
 * the web UI) have used for them. Both forms are accepted so automations saved
 * either way fire.
 */
const EVENT_ALIASES: Record<string, string[]> = {
  task_created: ['task.created'],
  status_changed: ['task.status.changed', 'task.status_changed'],
  priority_changed: ['task.priority.changed', 'task.priority_changed'],
  assignee_added: ['task.assignee.added', 'task.assignee_added'],
  assignee_removed: ['task.assignee.removed', 'task.assignee_removed'],
  custom_field_changed: ['task.custom_field.changed', 'task.custom_field_changed'],
};

/** Map any accepted spelling of a trigger event to the engine's canonical name. */
export function canonicalEvent(event: string): string {
  for (const [canonical, aliases] of Object.entries(EVENT_ALIASES)) {
    if (event === canonical || aliases.includes(event)) return canonical;
  }
  return event;
}

function eventSpellings(canonical: string): string[] {
  return [canonical, ...(EVENT_ALIASES[canonical] ?? [])];
}

/** Load every automation in scope whose trigger.event matches. */
export async function dispatchTrigger(payload: {
  workspaceId: string;
  scopeType: string;
  scopeId: string;
  trigger: string;
  data: Record<string, unknown>;
}): Promise<number> {
  const rows = await q<any>(
    `SELECT a.id FROM automations a
     WHERE a.workspace_id=$1 AND a.enabled
       AND a.trigger->>'event' = ANY($2::text[])
       AND (a.scope_id IS NULL
            OR (a.scope_type=$3 AND a.scope_id=$4)
            OR (a.scope_type='workspace'))
     LIMIT 50`,
    [payload.workspaceId, eventSpellings(canonicalEvent(payload.trigger)), payload.scopeType, payload.scopeId],
  );

  const taskId = Number(payload.data.taskId);
  if (!taskId) return 0;
  const task = await one<any>(
    `SELECT t.*, s.name AS status_name, s.bucket AS status_bucket,
            (SELECT coalesce(json_agg(json_build_object('userId', a.user_id)), '[]'::json)
               FROM task_assignees a WHERE a.task_id=t.id) AS assignees
     FROM tasks t LEFT JOIN statuses s ON s.id=t.status_id WHERE t.id=$1`,
    [taskId],
  );
  if (!task) return 0;
  const cf = await q<any>(
    `SELECT field_id, value FROM custom_field_values WHERE task_id=$1`, [taskId],
  );
  task.custom_fields = Object.fromEntries(cf.map((r) => [r.field_id, r]));

  let ran = 0;
  for (const row of rows) {
    const result = await runAutomation(row.id, {
      workspaceId: payload.workspaceId,
      task,
      taskId,
      before: payload.data.before as any,
      after: payload.data.after as any,
      actorId: (payload.data.actorId as string) ?? null,
    });
    if (result.ran) ran += 1;
  }
  return ran;
}
