import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { one, q } from '../db';
import { badRequest, notFound, parse, uuidParam } from '../lib/http';
import { requireScopeAccess, requireTaskAccess, requireWorkspaceAccess } from '../lib/permissions';
import { setCustomFields } from '../lib/tasks';
import { addJob, Q } from '../queues';

const FIELD_TYPES = [
  'text', 'long_text', 'email', 'url', 'phone', 'rich_text',
  'number', 'currency', 'percent', 'rating', 'progress', 'time_estimate',
  'date', 'date_range', 'created_at', 'updated_at', 'due_date',
  'dropdown', 'labels', 'checkbox', 'people', 'status', 'priority', 'task_type',
  'location', 'relationship', 'rollup', 'formula', 'subtasks', 'files', 'checklist',
  'ai_summary', 'ai_sentiment', 'ai_translation', 'ai_tags', 'ai_action_items',
  'color', 'signature', 'emoji', 'vote', 'formula_ref', 'custom_id', 'sprint', 'goal',
] as const;

function toNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** Safe arithmetic evaluator: substituted values only, whitelisted grammar. */
export function evaluateFormula(expression: string, values: Record<string, unknown>): number | null {
  let substituted = expression.replace(/\{([^}]+)\}/g, (_match, key) => {
    const raw = values[key.trim()];
    if (typeof raw === 'boolean') return raw ? '1' : '0';
    const n = Number(raw);
    return Number.isFinite(n) ? String(n) : '0';
  });
  substituted = substituted.replace(/\b(SUM|AVG|MIN|MAX|ROUND|ABS)\b/gi, (m) => m.toLowerCase());
  if (!/^[\d\s+\-*/().,%<>=!&|?:_a-z]*$/.test(substituted)) return null;
  if (/[a-z_]{2,}/i.test(substituted.replace(/\b(sum|avg|min|max|round|abs)\b/g, ''))) return null;

  const helpers = `
    const sum = (...a) => a.flat().reduce((x, y) => x + Number(y || 0), 0);
    const avg = (...a) => { const f = a.flat(); return f.length ? sum(f) / f.length : 0; };
    const min = Math.min, max = Math.max, round = Math.round, abs = Math.abs;
    return (${substituted});
  `;
  try {
    const fn = new Function(helpers);
    const result = fn();
    return Number.isFinite(result) ? Number(result) : null;
  } catch {
    return null;
  }
}

export default async function fieldRoutes(app: FastifyInstance) {
  app.get('/custom-fields', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId, scopeType, scopeId } = req.query as Record<string, string | undefined>;
    if (!workspaceId) throw badRequest('workspaceId is required');
    await requireWorkspaceAccess(req.user.sub, workspaceId, 'view');
    const rows = await q<any>(
      `SELECT * FROM custom_field_defs
       WHERE workspace_id=$1 AND deleted_at IS NULL
         AND ($2::text IS NULL OR scope_type::text=$2)
         AND ($3::uuid IS NULL OR scope_id=$3 OR scope_type='workspace')
       ORDER BY position, name`,
      [workspaceId, scopeType ?? null, scopeId ?? null],
    );
    return { fields: rows, catalog: FIELD_TYPES };
  });

  app.post('/custom-fields', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({
        workspaceId: z.string().uuid(),
        scopeType: z.enum(['workspace', 'space', 'folder', 'list']).optional(),
        scopeId: z.string().uuid().nullable().optional(),
        name: z.string().min(1),
        fieldType: z.enum(FIELD_TYPES),
        config: z.record(z.any()).optional(),
        aiPrompt: z.string().optional(),
        required: z.boolean().optional(),
      }),
      req.body,
    );
    await requireWorkspaceAccess(req.user.sub, body.workspaceId, 'edit');
    const field = await one<any>(
      `INSERT INTO custom_field_defs
        (workspace_id, scope_type, scope_id, name, field_type, config, ai_prompt, required, position)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,
         (SELECT coalesce(max(position),0)+1 FROM custom_field_defs WHERE workspace_id=$1))
       RETURNING *`,
      [
        body.workspaceId, body.scopeType ?? 'workspace', body.scopeId ?? null, body.name,
        body.fieldType, JSON.stringify(body.config ?? {}), body.aiPrompt ?? null, body.required ?? false,
      ],
    );
    return field;
  });

  app.patch('/custom-fields/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const field = await one<any>('SELECT * FROM custom_field_defs WHERE id=$1 AND deleted_at IS NULL', [id]);
    if (!field) throw notFound();
    await requireWorkspaceAccess(req.user.sub, field.workspace_id, 'edit');
    const body = parse(
      z.object({
        name: z.string().optional(), config: z.record(z.any()).optional(),
        aiPrompt: z.string().optional(), required: z.boolean().optional(), position: z.number().optional(),
      }),
      req.body,
    );
    if (body.name) await q('UPDATE custom_field_defs SET name=$1 WHERE id=$2', [body.name, id]);
    if (body.config) await q('UPDATE custom_field_defs SET config=$1::jsonb WHERE id=$2', [JSON.stringify(body.config), id]);
    if (body.aiPrompt !== undefined) await q('UPDATE custom_field_defs SET ai_prompt=$1 WHERE id=$2', [body.aiPrompt, id]);
    if (body.required !== undefined) await q('UPDATE custom_field_defs SET required=$1 WHERE id=$2', [body.required, id]);
    if (body.position !== undefined) await q('UPDATE custom_field_defs SET position=$1 WHERE id=$2', [body.position, id]);
    return one('SELECT * FROM custom_field_defs WHERE id=$1', [id]);
  });

  app.delete('/custom-fields/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const field = await one<any>('SELECT workspace_id FROM custom_field_defs WHERE id=$1', [id]);
    if (!field) throw notFound();
    await requireWorkspaceAccess(req.user.sub, field.workspace_id, 'edit');
    await q('UPDATE custom_field_defs SET deleted_at=now() WHERE id=$1', [id]);
    return { ok: true };
  });

  app.put('/tasks/:id/custom-fields', { preHandler: [app.authenticate] }, async (req) => {
    const id = Number((req.params as any).id);
    await requireTaskAccess(req.user.sub, id, 'edit');
    const body = parse(z.object({ values: z.record(z.any()) }), req.body);
    await setCustomFields(id, body.values);
    return { ok: true };
  });

  /** Compute formula/rollup/AI fields for a task without persisting derived values. */
  app.get('/tasks/:id/custom-fields', { preHandler: [app.authenticate] }, async (req) => {
    const id = Number((req.params as any).id);
    const { task } = await requireTaskAccess(req.user.sub, id, 'view');
    const defs = await q<any>(
      `SELECT * FROM custom_field_defs WHERE workspace_id=$1 AND deleted_at IS NULL
         AND (scope_type='workspace' OR scope_id=$2 OR scope_id=$3) ORDER BY position`,
      [task.workspace_id, task.space_id, task.primary_list_id],
    );
    const values = await q<any>('SELECT * FROM custom_field_values WHERE task_id=$1', [id]);
    const valueMap: Record<string, unknown> = {};
    for (const v of values) valueMap[v.field_id] = v.value;
    for (const d of defs) {
      if (d.field_type === 'formula') {
        const named: Record<string, unknown> = {
          priority: task.priority, status: task.status_id, points: task.sprint_points,
          estimate: task.time_estimate,
        };
        for (const other of defs) named[other.name] = valueMap[other.id];
        valueMap[d.id] = evaluateFormula(String(d.config.formula ?? '0'), named);
      }
      if (d.field_type === 'rollup') {
        const agg = d.config?.agg ?? 'sum';
        const sourceField = d.config?.field;
        const subtasks = await q<any>('SELECT id, time_spent, sprint_points FROM tasks WHERE parent_task_id=$1 AND deleted_at IS NULL', [id]);
        if (sourceField === 'time_spent' || sourceField === 'time_estimate') {
          const nums = subtasks.map((s) => toNumber(s[sourceField]));
          valueMap[d.id] = agg === 'avg' ? nums.reduce((a, b) => a + b, 0) / (nums.length || 1) : nums.reduce((a, b) => a + b, 0);
        } else if (sourceField === 'sprint_points') {
          valueMap[d.id] = subtasks.reduce((a, s) => a + toNumber(s.sprint_points), 0);
        } else if (sourceField === 'count') {
          valueMap[d.id] = subtasks.length;
        } else {
          valueMap[d.id] = subtasks.length;
        }
      }
      if (d.field_type === 'progress') {
        const stats = await one<any>(
          `SELECT count(i.id) AS total, count(i.id) FILTER (WHERE i.resolved) AS resolved
           FROM checklists c JOIN checklist_items i ON i.checklist_id=c.id WHERE c.task_id=$1`, [id],
        );
        valueMap[d.id] = stats?.total ? Math.round((Number(stats.resolved) / Number(stats.total)) * 100) : toNumber(valueMap[d.id]);
      }
    }
    return { fields: defs, values: valueMap };
  });

  app.post('/custom-fields/:id/run', { preHandler: [app.authenticate] }, async (req) => {
    const fieldId = uuidParam((req.params as any).id);
    const field = await one<any>('SELECT * FROM custom_field_defs WHERE id=$1', [fieldId]);
    if (!field) throw notFound();
    await requireWorkspaceAccess(req.user.sub, field.workspace_id, 'edit');
    const body = parse(z.object({ taskIds: z.array(z.coerce.number()).min(1) }), req.body);
    for (const taskId of body.taskIds) {
      await q(
        `INSERT INTO ai_field_jobs (field_id, task_id, status) VALUES ($1,$2,'queued')
         ON CONFLICT (field_id, task_id) DO UPDATE SET status='queued'`,
        [fieldId, taskId],
      );
      await addJob(Q.ai, 'field', { fieldId, taskId });
    }
    return { queued: body.taskIds.length };
  });

  app.get('/custom-fields/catalog', async () => ({ catalog: FIELD_TYPES }));
}
