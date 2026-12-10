import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { one, q } from '../db';
import { badRequest, notFound, parse, uuidParam } from '../lib/http';
import { requireScopeAccess, requireTaskManager, visibleListIds } from '../lib/permissions';

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const input = z.object({
  workspaceId: z.string().uuid(), listId: z.string().uuid(),
  title: z.string().trim().min(1).max(500), description: z.string().max(5000).default(''),
  assigneeId: z.string().uuid().optional(), targetRole: z.string().max(36).optional(),
  runTime: time, dueTime: time, timezone: z.string().min(1).max(100),
});

export default async function dailyTaskRoutes(app: FastifyInstance) {
  const auth = { preHandler: [app.authenticate] };
  async function requireRuleAccess(userId: string, workspaceId: string, id: string) {
    await requireTaskManager(userId, workspaceId);
    const rule = await one<{list_id: string}>('SELECT list_id FROM daily_task_rules WHERE id=$1 AND workspace_id=$2', [id,workspaceId]);
    if (!rule) throw notFound('Daily task rule not found.');
    await requireScopeAccess(userId, {workspaceId,listId:rule.list_id}, 'edit');
    return rule.list_id;
  }
  async function validate(userId: string, body: z.infer<typeof input>) {
    await requireTaskManager(userId, body.workspaceId);
    await requireScopeAccess(userId, { workspaceId: body.workspaceId, listId: body.listId }, 'edit');
    if (Boolean(body.assigneeId) === Boolean(body.targetRole)) throw badRequest('Choose one assignee or one role.');
    if (!await one('SELECT 1 FROM pg_timezone_names WHERE name=$1', [body.timezone])) throw badRequest('Choose a valid time zone.');
    if (body.assigneeId) {
      const access = await requireScopeAccess(body.assigneeId, { workspaceId: body.workspaceId, listId: body.listId }, 'edit');
      if (access.features.tasks === false) throw badRequest('This assignee cannot access tasks.');
    }
    if (body.targetRole && !['owner','admin','manager','member'].includes(body.targetRole)
      && !await one('SELECT 1 FROM custom_roles WHERE workspace_id=$1 AND id::text=$2', [body.workspaceId, body.targetRole])) {
      throw badRequest('Choose a workspace role.');
    }
    return [body.workspaceId, body.listId, body.title, body.description, body.assigneeId ?? null, body.targetRole ?? null, body.runTime, body.dueTime, body.timezone];
  }
  app.get('/daily-task-rules', auth, async req => {
    const workspaceId = uuidParam((req.query as { workspaceId?: string }).workspaceId ?? '');
    await requireTaskManager(req.user.sub, workspaceId);
    const lists = await visibleListIds(req.user.sub, workspaceId);
    return q('SELECT * FROM daily_task_rules WHERE workspace_id=$1 AND list_id=ANY($2::uuid[]) ORDER BY created_at DESC', [workspaceId,lists]);
  });
  app.get('/daily-task-rules/roles', auth, async req => {
    const workspaceId = uuidParam((req.query as { workspaceId?: string }).workspaceId ?? '');
    await requireTaskManager(req.user.sub, workspaceId);
    return q('SELECT id,name FROM custom_roles WHERE workspace_id=$1 ORDER BY name', [workspaceId]);
  });
  app.post('/daily-task-rules', auth, async req => {
    const body = parse(input, req.body);
    const values = await validate(req.user.sub, body);
    return one(`INSERT INTO daily_task_rules(workspace_id,list_id,title,description,assignee_id,target_role,run_time,due_time,timezone,created_by)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`, [...values, req.user.sub]);
  });
  app.patch('/daily-task-rules/:id', auth, async req => {
    const id = uuidParam((req.params as { id: string }).id);
    const body = parse(z.object({workspaceId: z.string().uuid(), active: z.boolean().optional(), config: input.optional()}), req.body);
    const previousListId = await requireRuleAccess(req.user.sub, body.workspaceId, id);
    let row;
    if (body.config) {
      if (body.config.workspaceId !== body.workspaceId) throw badRequest('Workspace mismatch.');
      const values = await validate(req.user.sub, body.config);
      row = await one(`UPDATE daily_task_rules SET list_id=$2,title=$3,description=$4,assignee_id=$5,target_role=$6,
        run_time=$7,due_time=$8,timezone=$9 WHERE workspace_id=$1 AND id=$10 AND list_id=$11 RETURNING *`, [...values,id,previousListId]);
    } else if (body.active !== undefined) {
      row = await one('UPDATE daily_task_rules SET active=$3 WHERE id=$1 AND workspace_id=$2 AND list_id=$4 RETURNING *', [id,body.workspaceId,body.active,previousListId]);
    } else throw badRequest('Specify an update.');
    if (!row) throw notFound('Daily task rule not found.');
    return row;
  });
  app.delete('/daily-task-rules/:id', auth, async req => {
    const id = uuidParam((req.params as { id: string }).id);
    const workspaceId = uuidParam((req.query as { workspaceId?: string }).workspaceId ?? '');
    const listId = await requireRuleAccess(req.user.sub, workspaceId, id);
    await q('DELETE FROM daily_task_rules WHERE id=$1 AND workspace_id=$2 AND list_id=$3', [id,workspaceId,listId]);
    return { ok: true };
  });
}
