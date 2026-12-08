import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { one, q } from '../db';
import { badRequest, notFound, parse, uuidParam } from '../lib/http';
import { requireScopeAccess, requireWorkspaceAccess, scopeRefFor } from '../lib/permissions';
import { listTasks } from '../lib/tasks';

const configSchema = z.object({
  filters: z.array(z.object({ field: z.string(), op: z.string(), value: z.unknown().optional() })).optional(),
  sorts: z.array(z.object({ field: z.string(), dir: z.enum(['asc', 'desc']) })).optional(),
  group_by: z.string().optional(),
  columns: z.array(z.string()).optional(),
  show_subtasks: z.boolean().optional(),
  show_closed: z.boolean().optional(),
  wip_limits: z.record(z.number()).optional(),
  calendar_mode: z.enum(['day', '4day', 'week', 'month']).optional(),
  gantt: z.record(z.any()).optional(),
  workload: z.record(z.any()).optional(),
  map: z.record(z.any()).optional(),
  embed: z.record(z.any()).optional(),
  subview: z.enum(['list', 'board', 'table', 'calendar', 'gantt', 'timeline', 'workload', 'box', 'mindmap', 'map', 'activity']).optional(),
}).passthrough();

export default async function viewRoutes(app: FastifyInstance) {
  app.get('/views', { preHandler: [app.authenticate] }, async (req) => {
    const { scopeType, scopeId } = req.query as { scopeType: string; scopeId: string };
    await requireScopeAccess(req.user.sub, await scopeRefFor(scopeType, scopeId), 'view');
    const rows = await q(
      `SELECT v.*, (SELECT state FROM view_user_state s WHERE s.view_id=v.id AND s.user_id=$3) AS user_state
       FROM views v WHERE v.scope_type=$1 AND v.scope_id=$2 AND v.deleted_at IS NULL
       ORDER BY v.position, v.created_at`,
      [scopeType, scopeId, req.user.sub],
    );
    return { views: rows };
  });

  app.post('/views', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({
        workspaceId: z.string().uuid(),
        scopeType: z.enum(['workspace', 'space', 'folder', 'list']),
        scopeId: z.string().uuid(),
        name: z.string().min(1),
        viewType: z.enum(['list', 'board', 'table', 'calendar', 'gantt', 'timeline', 'workload', 'box', 'mindmap', 'map', 'activity', 'embed', 'doc', 'whiteboard', 'form', 'chat']),
        config: configSchema.optional(),
        isDefault: z.boolean().optional(),
      }),
      req.body,
    );
    const scope = await scopeRefFor(body.scopeType, body.scopeId);
    if (scope.workspaceId !== body.workspaceId) throw notFound();
    await requireScopeAccess(req.user.sub, scope, 'edit');
    if (body.isDefault) {
      await q('UPDATE views SET is_default=false WHERE scope_type=$1 AND scope_id=$2', [body.scopeType, body.scopeId]);
    }
    return one(
      `INSERT INTO views (workspace_id, scope_type, scope_id, name, view_type, config, is_default, created_by, position)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,
         (SELECT coalesce(max(position),0)+1 FROM views WHERE scope_type=$2 AND scope_id=$3)) RETURNING *`,
      [
        body.workspaceId, body.scopeType, body.scopeId, body.name, body.viewType,
        JSON.stringify(body.config ?? {}), body.isDefault ?? false, req.user.sub,
      ],
    );
  });

  app.patch('/views/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const view = await one<any>('SELECT * FROM views WHERE id=$1 AND deleted_at IS NULL', [id]);
    if (!view) throw notFound();
    await requireScopeAccess(req.user.sub, await scopeRefFor(view.scope_type, view.scope_id), 'edit');
    const body = parse(
      z.object({
        name: z.string().optional(), config: configSchema.optional(),
        position: z.number().optional(), isDefault: z.boolean().optional(),
      }),
      req.body,
    );
    if (body.name) await q('UPDATE views SET name=$1 WHERE id=$2', [body.name, id]);
    if (body.config) await q('UPDATE views SET config=$1::jsonb WHERE id=$2', [JSON.stringify(body.config), id]);
    if (body.position !== undefined) await q('UPDATE views SET position=$1 WHERE id=$2', [body.position, id]);
    if (body.isDefault) {
      await q('UPDATE views SET is_default=(id=$1) WHERE scope_type=$2 AND scope_id=$3', [id, view.scope_type, view.scope_id]);
    }
    return one('SELECT * FROM views WHERE id=$1', [id]);
  });

  app.delete('/views/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const view = await one<any>('SELECT workspace_id, scope_type, scope_id FROM views WHERE id=$1', [id]);
    if (!view) throw notFound();
    await requireScopeAccess(req.user.sub, await scopeRefFor(view.scope_type, view.scope_id), 'edit');
    await q('UPDATE views SET deleted_at=now() WHERE id=$1', [id]);
    return { ok: true };
  });

  /** Execute a saved view: returns tasks, grouping metadata and aggregates. */
  app.get('/views/:id/run', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const view = await one<any>('SELECT * FROM views WHERE id=$1 AND deleted_at IS NULL', [id]);
    if (!view) throw notFound('View not found');
    await requireWorkspaceAccess(req.user.sub, view.workspace_id, 'view');

    let spaceId: string | undefined;
    let folderId: string | undefined;
    let listId: string | undefined;
    if (view.scope_type === 'list') listId = view.scope_id;
    else if (view.scope_type === 'folder') folderId = view.scope_id;
    else if (view.scope_type === 'space') spaceId = view.scope_id;
    await requireScopeAccess(req.user.sub, { workspaceId: view.workspace_id, spaceId, folderId, listId }, 'view');

    const config = view.config ?? {};
    const tasks = await listTasks({
      workspaceId: view.workspace_id,
      viewerId: req.user.sub,
      listId,
      folderId,
      spaceId,
      filters: config.filters,
      sorts: config.sorts,
      includeSubtasks: config.show_subtasks,
      showClosed: config.show_closed,
      limit: 2000,
    });

    const groupBy = config.group_by;
    const groups: Record<string, any[]> = {};
    for (const task of tasks) {
      let key = 'none';
      if (groupBy === 'status') key = task.status_name ?? 'No status';
      else if (groupBy === 'assignee') key = task.assignees?.[0]?.name ?? 'Unassigned';
      else if (groupBy === 'priority') key = task.priority;
      else if (groupBy === 'tag') key = task.tags?.[0]?.name ?? 'No tag';
      else if (groupBy?.startsWith('cf:')) key = String(task.customValues?.[groupBy.slice(3)] ?? 'None');
      else key = 'all';
      (groups[key] ??= []).push(task);
    }

    const aggregate = {
      count: tasks.length,
      estimateMinutes: tasks.reduce((a, t) => a + Number(t.time_estimate ?? 0), 0),
      trackedSeconds: tasks.reduce((a, t) => a + Number(t.time_tracked ?? 0), 0),
      points: tasks.reduce((a, t) => a + Number(t.sprint_points ?? 0), 0),
      done: tasks.filter((t) => t.status_bucket === 'done' || t.status_bucket === 'closed').length,
      overdue: tasks.filter((t) => t.due_date && new Date(t.due_date) < new Date() && !t.completed_at).length,
    };

    return {
      view,
      tasks,
      groups: Object.entries(groups).map(([name, items]) => ({ name, tasks: items })),
      aggregate,
    };
  });

  app.put('/views/:id/state', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const view = await one<any>('SELECT workspace_id, scope_type, scope_id FROM views WHERE id=$1', [id]);
    if (!view) throw notFound();
    await requireScopeAccess(req.user.sub, await scopeRefFor(view.scope_type, view.scope_id), 'view');
    const body = parse(z.object({ state: z.record(z.any()) }), req.body);
    await q(
      `INSERT INTO view_user_state (view_id, user_id, state) VALUES ($1,$2,$3)
       ON CONFLICT (view_id, user_id) DO UPDATE SET state=EXCLUDED.state`,
      [id, req.user.sub, JSON.stringify(body.state)],
    );
    return { ok: true };
  });

  app.post('/views/:id/reorder', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(z.object({ ids: z.array(z.string().uuid()).max(500) }), req.body);
    for (const [index, id] of body.ids.entries()) {
      const v = await one<any>('SELECT scope_type, scope_id FROM views WHERE id=$1 AND deleted_at IS NULL', [id]);
      if (!v) continue;
      await requireScopeAccess(req.user.sub, await scopeRefFor(v.scope_type, v.scope_id), 'edit');
      await q('UPDATE views SET position=$1 WHERE id=$2', [index, id]);
    }
    return { ok: true };
  });
}
