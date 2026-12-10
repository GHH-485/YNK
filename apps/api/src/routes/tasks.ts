import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { one, q, tx } from '../db';
import { badRequest, intParam, notFound, parse, uuidParam } from '../lib/http';
import { atLeast, canManageTasks, requireScopeAccess, requireTaskAccess, requireTaskManager } from '../lib/permissions';
import {
  applyTaskPatch, createTask, fetchTask, listTasks, softDeleteTask,
} from '../lib/tasks';
import { logActivity, mentionTargets, notify } from '../lib/activity';
import { addJob, Q } from '../queues';
import { nextOccurrence, parseHumanSchedule, spawnOccurrence } from '../lib/recurrence';

const filtersSchema = z.array(z.object({ field: z.string(), op: z.string(), value: z.unknown().optional() })).optional();
const sortsSchema = z.array(z.object({ field: z.string(), dir: z.enum(['asc', 'desc']) })).optional();

export default async function taskRoutes(app: FastifyInstance) {
  app.get('/tasks', { preHandler: [app.authenticate] }, async (req) => {
    const query = req.query as Record<string, string | undefined>;
    const workspaceId = query.workspaceId;
    if (!workspaceId) throw badRequest('workspaceId is required');
    await requireScopeAccess(req.user.sub, {
      workspaceId, spaceId: query.spaceId, folderId: query.folderId, listId: query.listId,
    }, 'view');

    const tasks = await listTasks({
      workspaceId,
      viewerId: req.user.sub,
      listId: query.listId,
      spaceId: query.spaceId,
      folderId: query.folderId,
      everything: query.everything === 'true',
      parentId: query.parentId ? Number(query.parentId) : undefined,
      includeSubtasks: query.includeSubtasks === 'true',
      showClosed: query.showClosed === 'true',
      search: query.search,
      filters: query.filters ? JSON.parse(query.filters) : undefined,
      sorts: query.sorts ? JSON.parse(query.sorts) : undefined,
      limit: query.limit ? Number(query.limit) : 500,
      offset: query.offset ? Number(query.offset) : 0,
    });
    return { tasks };
  });

  app.post('/tasks', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({
        workspaceId: z.string().uuid(), listId: z.string().uuid(),
        parentTaskId: z.coerce.number().nullable().optional(),
        title: z.string().min(1).optional(),
        fields: z.record(z.any()).optional(),
        assignees: z.array(z.string().uuid()).optional(),
        tags: z.array(z.string().uuid()).optional(),
        customFields: z.record(z.any()).optional(),
        position: z.number().optional(),
      }),
      req.body,
    );
    const list = await one<any>('SELECT space_id FROM lists WHERE id=$1', [body.listId]);
    if (!list) throw notFound('List not found');
    await requireScopeAccess(req.user.sub, { workspaceId: body.workspaceId, listId: body.listId, spaceId: list.space_id }, 'edit');
    const task = await createTask({
      workspaceId: body.workspaceId,
      listId: body.listId,
      actorId: req.user.sub,
      parentTaskId: body.parentTaskId ?? null,
      fields: { ...(body.fields ?? {}), title: body.title ?? (body.fields as any)?.title },
      assignees: body.assignees,
      tags: body.tags,
      customFields: body.customFields,
      position: body.position,
    });
    if (body.assignees?.length) {
      await notify({
        workspaceId: body.workspaceId, userIds: body.assignees, kind: 'assignment',
        title: `Assigned: ${task.title}`, entityType: 'task', entityId: task.id, actorId: req.user.sub,
      });
    }
    return task;
  });

  app.get('/tasks/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = intParam((req.params as any).id);
    const { task, access } = await requireTaskAccess(req.user.sub, id, 'view');
    const full = await fetchTask(id);
    const fields = await q<any>(
      `SELECT id, name, field_type, config FROM custom_field_defs
       WHERE workspace_id=$1 AND deleted_at IS NULL
         AND (scope_type='workspace' OR scope_id=$2 OR scope_id=$3)
       ORDER BY position`,
      [task.workspace_id, task.space_id, task.primary_list_id],
    );
    const comments = await q<any>(
      `SELECT c.*, u.name AS author_name, u.avatar_url AS author_avatar
       FROM comments c LEFT JOIN users u ON u.id=c.author_id
       WHERE c.entity_type='task' AND c.entity_id=$1 AND c.deleted_at IS NULL
       ORDER BY c.created_at`,
      [String(id)],
    );
    const canManage = canManageTasks(access.role) && atLeast(access.access, 'edit');
    const visibleDependencies = await Promise.all((full?.dependencies ?? []).map(async (dependency: any) => {
      try { await requireTaskAccess(req.user.sub, Number(dependency.related_task_id), 'view'); return dependency; }
      catch (error) {
        if ([403, 404].includes((error as { statusCode?: number }).statusCode ?? 0)) return null;
        throw error;
      }
    }));
    const isParticipant = task.created_by === req.user.sub || full?.assignees?.some((a: any) => a.user_id === req.user.sub);
    const review = task.review_state ? await one<{ note: string | null }>(
      `SELECT new_value->>'note' AS note FROM activity_events WHERE workspace_id=$1
       AND entity_type='task' AND entity_id=$2 AND verb='task.reviewed' ORDER BY id DESC LIMIT 1`,
      [task.workspace_id, String(id)],
    ) : null;
    return { ...full, dependencies: visibleDependencies.filter(Boolean), fieldDefs: fields, comments, canManage, review_note: review?.note ?? null,
      canEdit: canManage || (access.role === 'member' && Boolean(isParticipant)) };
  });

  app.post('/tasks/:id/review', { preHandler: [app.authenticate] }, async (req) => {
    const id = intParam((req.params as any).id);
    const { task } = await requireTaskAccess(req.user.sub, id, 'edit');
    await requireTaskManager(req.user.sub, task.workspace_id);
    const body = parse(z.object({
      decision: z.enum(['approved', 'changes_requested']), note: z.string().trim().max(2000).optional(),
    }), req.body);
    return tx(async (client) => {
      const { rows: [current] } = await client.query(
        `SELECT t.review_state, s.name FROM tasks t JOIN statuses s ON s.id=t.status_id
         WHERE t.id=$1 AND t.workspace_id=$2 AND t.deleted_at IS NULL FOR UPDATE OF t`,
        [id, task.workspace_id],
      );
      if (current?.name.trim().toLowerCase() !== 'in review') throw badRequest('Move the task to In Review before recording a decision');
      if (current.review_state === body.decision) return { review_state: body.decision };
      await client.query('UPDATE tasks SET review_state=$2, updated_at=now() WHERE id=$1', [id, body.decision]);
      const detail = JSON.stringify({ decision: body.decision, note: body.note || null });
      await client.query(
        `INSERT INTO activity_events (workspace_id, entity_type, entity_id, actor_id, verb, field, new_value)
         VALUES ($1,'task',$2,$3,'task.reviewed','review_state',$4::jsonb)`,
        [task.workspace_id, String(id), req.user.sub, detail],
      );
      await client.query(
        `INSERT INTO audit_logs (workspace_id, actor_id, action, entity_type, entity_id, after)
         VALUES ($1,$2,'task.reviewed','task',$3,$4::jsonb)`,
        [task.workspace_id, req.user.sub, String(id), detail],
      );
      return { review_state: body.decision };
    });
  });

  app.patch('/tasks/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = intParam((req.params as any).id);
    const { task } = await requireTaskAccess(req.user.sub, id, 'edit');
    const body = parse(
      z.object({
        title: z.string().min(1).optional(),
        description: z.record(z.any()).optional(),
        descriptionText: z.string().optional(),
        statusId: z.string().uuid().optional(),
        completed: z.boolean().optional(),
        priority: z.enum(['urgent', 'high', 'normal', 'low', 'none']).optional(),
        taskType: z.enum(['task', 'milestone', 'bug', 'feature', 'client', 'initiative']).optional(),
        startDate: z.string().nullable().optional(),
        dueDate: z.string().nullable().optional(),
        dateAllDay: z.boolean().optional(),
        timeEstimate: z.number().nullable().optional(),
        sprintPoints: z.number().nullable().optional(),
        sprintId: z.string().uuid().nullable().optional(),
        parentTaskId: z.coerce.number().nullable().optional(),
        listId: z.string().uuid().optional(),
        coverImage: z.string().nullable().optional(),
        location: z.record(z.any()).nullable().optional(),
        archived: z.boolean().optional(),
        position: z.number().optional(),
        assignees: z.array(z.string().uuid()).optional(),
        tags: z.array(z.string().uuid()).optional(),
        customFields: z.record(z.any()).optional(),
      }),
      req.body,
    );
    const patch: Record<string, unknown> = {};
    const map: Record<string, string> = {
      title: 'title', description: 'description', descriptionText: 'description_text',
      statusId: 'status_id', priority: 'priority', taskType: 'task_type',
      startDate: 'start_date', dueDate: 'due_date', dateAllDay: 'date_all_day',
      timeEstimate: 'time_estimate', sprintPoints: 'sprint_points', sprintId: 'sprint_id',
      parentTaskId: 'parent_task_id', coverImage: 'cover_image', location: 'location',
      archived: 'archived', position: 'position',
    };
    for (const [key, column] of Object.entries(map)) {
      if ((body as any)[key] !== undefined) patch[column] = (body as any)[key];
    }
    if (body.listId) patch.list_id = body.listId;
    if (body.completed !== undefined) patch.completed = body.completed;
    if (body.assignees) patch.assignees = body.assignees;
    if (body.tags) patch.tags = body.tags;
    if (body.customFields) patch.custom_fields = body.customFields;

    const updated = await applyTaskPatch({
      taskId: id, workspaceId: task.workspace_id, actorId: req.user.sub, patch,
    });

    if (body.assignees?.length) {
      await notify({
        workspaceId: task.workspace_id, userIds: body.assignees, kind: 'assignment',
        title: `Assigned: ${updated.title}`, entityType: 'task', entityId: id, actorId: req.user.sub,
      });
    }
    return updated;
  });

  app.delete('/tasks/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = intParam((req.params as any).id);
    const { task } = await requireTaskAccess(req.user.sub, id, 'edit');
    await softDeleteTask(id, task.workspace_id, req.user.sub);
    return { ok: true };
  });

  app.post('/tasks/:id/duplicate', { preHandler: [app.authenticate] }, async (req) => {
    const id = intParam((req.params as any).id);
    const { task } = await requireTaskAccess(req.user.sub, id, 'edit');
    const body = parse(z.object({ listId: z.string().uuid().optional(), includeSubtasks: z.boolean().optional() }), req.body ?? {});
    const full = await fetchTask(id);
    const copy = await createTask({
      workspaceId: task.workspace_id,
      listId: body.listId ?? task.primary_list_id,
      actorId: req.user.sub,
      fields: {
        title: `${full.title} (copy)`,
        description: full.description,
        priority: full.priority,
        task_type: full.task_type,
        due_date: full.due_date,
        start_date: full.start_date,
        time_estimate: full.time_estimate,
        sprint_points: full.sprint_points,
      },
      assignees: full.assignees.map((a: any) => a.user_id),
      tags: full.tags.map((t: any) => t.id),
    });
    if (body.includeSubtasks) {
      for (const sub of full.subtasks) {
        await createTask({
          workspaceId: task.workspace_id, listId: task.primary_list_id, actorId: req.user.sub,
          parentTaskId: copy.id, fields: { title: sub.title },
        });
      }
    }
    return copy;
  });

  // ── Tasks in Multiple Lists ───────────────────────────────────────────────
  app.post('/tasks/:id/placements', { preHandler: [app.authenticate] }, async (req) => {
    const id = intParam((req.params as any).id);
    const { task } = await requireTaskAccess(req.user.sub, id, 'edit');
    await requireTaskManager(req.user.sub, task.workspace_id);
    const body = parse(
      z.object({ listId: z.string().uuid(), isPrimary: z.boolean().optional(), position: z.number().optional() }),
      req.body,
    );
    const list = await one<any>('SELECT space_id FROM lists WHERE id=$1', [body.listId]);
    if (!list) throw notFound('List not found');
    await requireScopeAccess(req.user.sub, { workspaceId: task.workspace_id, listId: body.listId, spaceId: list.space_id }, 'edit');

    if (body.isPrimary) {
      await q('UPDATE task_list_placements SET is_primary=false WHERE task_id=$1', [id]);
    }
    await q(
      `INSERT INTO task_list_placements (task_id, list_id, is_primary, position, added_by)
       VALUES ($1,$2,$3,coalesce($4,1000),$5)
       ON CONFLICT (task_id, list_id) DO UPDATE SET is_primary=EXCLUDED.is_primary`,
      [id, body.listId, body.isPrimary ?? false, body.position ?? null, req.user.sub],
    );
    if (body.isPrimary) await q('UPDATE tasks SET primary_list_id=$1 WHERE id=$2', [body.listId, id]);
    await logActivity({
      workspaceId: task.workspace_id, entityType: 'task', entityId: id, actorId: req.user.sub,
      verb: 'task.added_to_list', newValue: { listId: body.listId },
    });
    return { ok: true };
  });

  app.delete('/tasks/:id/placements/:listId', { preHandler: [app.authenticate] }, async (req) => {
    const id = intParam((req.params as any).id);
    const listId = uuidParam((req.params as any).listId, 'listId');
    const { task } = await requireTaskAccess(req.user.sub, id, 'edit');
    await requireTaskManager(req.user.sub, task.workspace_id);
    if (task.primary_list_id === listId) throw badRequest('Cannot remove the primary list placement');
    await q('DELETE FROM task_list_placements WHERE task_id=$1 AND list_id=$2', [id, listId]);
    return { ok: true };
  });

  // ── Dependencies ──────────────────────────────────────────────────────────
  app.post('/tasks/:id/dependencies', { preHandler: [app.authenticate] }, async (req) => {
    const id = intParam((req.params as any).id);
    const { task } = await requireTaskAccess(req.user.sub, id, 'edit');
    await requireTaskManager(req.user.sub, task.workspace_id);
    const body = parse(
      z.object({
        relatedTaskId: z.coerce.number(),
        type: z.enum(['blocking', 'waiting_on', 'linked']),
        lagDays: z.number().optional(),
      }),
      req.body,
    );
    const related = await requireTaskAccess(req.user.sub, body.relatedTaskId, 'view');
    if (related.task.workspace_id !== task.workspace_id) throw badRequest('Related task must be in this company');
    try {
      await q(
        `INSERT INTO task_dependencies (workspace_id, task_id, related_task_id, dep_type, lag_days, created_by)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [task.workspace_id, id, body.relatedTaskId, body.type, body.lagDays ?? 0, req.user.sub],
      );
    } catch (err: any) {
      throw badRequest(err.message.includes('cycle') ? 'That dependency would create a cycle' : err.message);
    }
    await logActivity({
      workspaceId: task.workspace_id, entityType: 'task', entityId: id, actorId: req.user.sub,
      verb: 'task.dependency_added', newValue: { relatedTaskId: body.relatedTaskId, type: body.type },
    });
    return { ok: true };
  });

  app.delete('/dependencies/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const dep = await one<any>('SELECT * FROM task_dependencies WHERE id=$1', [id]);
    if (!dep) throw notFound();
    const { task } = await requireTaskAccess(req.user.sub, dep.task_id, 'edit');
    await requireTaskManager(req.user.sub, task.workspace_id);
    await q('DELETE FROM task_dependencies WHERE id=$1', [id]);
    return { ok: true };
  });

  // ── Checklists ────────────────────────────────────────────────────────────
  app.post('/tasks/:id/checklists', { preHandler: [app.authenticate] }, async (req) => {
    const id = intParam((req.params as any).id);
    const { task } = await requireTaskAccess(req.user.sub, id, 'edit');
    const body = parse(z.object({ title: z.string().optional(), items: z.array(z.string()).optional() }), req.body ?? {});
    const checklist = await one<any>(
      `INSERT INTO checklists (task_id, title, position)
       VALUES ($1,$2,(SELECT coalesce(max(position),0)+1 FROM checklists WHERE task_id=$1)) RETURNING *`,
      [id, body.title ?? 'Checklist'],
    );
    for (const [index, item] of (body.items ?? []).entries()) {
      await q('INSERT INTO checklist_items (checklist_id, content, position) VALUES ($1,$2,$3)', [
        checklist!.id, item, index,
      ]);
    }
    await logActivity({ workspaceId: task.workspace_id, entityType: 'task', entityId: id, actorId: req.user.sub, verb: 'checklist.created' });
    return checklist;
  });

  app.post('/checklists/:id/items', { preHandler: [app.authenticate] }, async (req) => {
    const checklistId = uuidParam((req.params as any).id);
    const checklist = await one<any>('SELECT task_id FROM checklists WHERE id=$1', [checklistId]);
    if (!checklist) throw notFound();
    await requireTaskAccess(req.user.sub, checklist.task_id, 'edit');
    const body = parse(z.object({ content: z.string().min(1), assigneeId: z.string().uuid().nullable().optional() }), req.body);
    return one(
      `INSERT INTO checklist_items (checklist_id, content, position, assignee_id)
       VALUES ($1,$2,(SELECT coalesce(max(position),0)+1 FROM checklist_items WHERE checklist_id=$1),$3) RETURNING *`,
      [checklistId, body.content, body.assigneeId ?? null],
    );
  });

  app.patch('/checklist-items/:id', { preHandler: [app.authenticate] }, async (req) => {
    const itemId = uuidParam((req.params as any).id);
    const item = await one<any>(
      `SELECT i.*, c.task_id FROM checklist_items i JOIN checklists c ON c.id=i.checklist_id WHERE i.id=$1`, [itemId],
    );
    if (!item) throw notFound();
    const { task } = await requireTaskAccess(req.user.sub, item.task_id, 'edit');
    const body = parse(
      z.object({
        content: z.string().optional(), resolved: z.boolean().optional(),
        assigneeId: z.string().uuid().nullable().optional(),
      }),
      req.body,
    );
    if (body.content !== undefined) await q('UPDATE checklist_items SET content=$1 WHERE id=$2', [body.content, itemId]);
    if (body.assigneeId !== undefined) await q('UPDATE checklist_items SET assignee_id=$1 WHERE id=$2', [body.assigneeId, itemId]);
    if (body.resolved !== undefined) {
      await q('UPDATE checklist_items SET resolved=$1, resolved_at=$2 WHERE id=$3', [
        body.resolved, body.resolved ? new Date() : null, itemId,
      ]);
      await logActivity({
        workspaceId: task.workspace_id, entityType: 'task', entityId: item.task_id, actorId: req.user.sub,
        verb: body.resolved ? 'checklist.item_resolved' : 'checklist.item_reopened',
        newValue: { content: body.content ?? item.content },
      });
    }
    return one('SELECT * FROM checklist_items WHERE id=$1', [itemId]);
  });

  app.delete('/checklist-items/:id', { preHandler: [app.authenticate] }, async (req) => {
    const itemId = uuidParam((req.params as any).id);
    const item = await one<any>('SELECT task_id FROM checklist_items i JOIN checklists c ON c.id=i.checklist_id WHERE i.id=$1', [itemId]);
    if (!item) throw notFound();
    await requireTaskAccess(req.user.sub, item.task_id, 'edit');
    await q('DELETE FROM checklist_items WHERE id=$1', [itemId]);
    return { ok: true };
  });

  // ── Bulk actions ──────────────────────────────────────────────────────────
  app.post('/tasks/bulk', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({
        ids: z.array(z.coerce.number()).min(1),
        action: z.enum(['update', 'move', 'delete', 'add_to_list', 'duplicate']),
        patch: z.record(z.any()).optional(),
        listId: z.string().uuid().optional(),
      }),
      req.body,
    );
    let affected = 0;
    for (const id of body.ids) {
      const { task } = await requireTaskAccess(req.user.sub, id, 'edit').catch(() => ({ task: null } as any));
      if (!task) continue;
      await requireTaskManager(req.user.sub, task.workspace_id);
      if (body.action === 'delete') {
        await softDeleteTask(id, task.workspace_id, req.user.sub);
      } else if (body.action === 'update' && body.patch) {
        const patch: Record<string, unknown> = {};
        if (body.patch.statusId) patch.status_id = body.patch.statusId;
        if (body.patch.priority) patch.priority = body.patch.priority;
        if (body.patch.dueDate !== undefined) patch.due_date = body.patch.dueDate;
        if (body.patch.startDate !== undefined) patch.start_date = body.patch.startDate;
        if (body.patch.assignees) patch.assignees = body.patch.assignees;
        if (body.patch.tags) patch.tags = body.patch.tags;
        if (body.patch.customFields) patch.custom_fields = body.patch.customFields;
        await applyTaskPatch({ taskId: id, workspaceId: task.workspace_id, actorId: req.user.sub, patch });
      } else if ((body.action === 'move' || body.action === 'add_to_list') && body.listId) {
        await applyTaskPatch({
          taskId: id, workspaceId: task.workspace_id, actorId: req.user.sub,
          patch: body.action === 'move' ? { list_id: body.listId } : {},
        });
        if (body.action === 'add_to_list') {
          await requireScopeAccess(req.user.sub, { workspaceId: task.workspace_id, listId: body.listId }, 'edit');
          await q(
            `INSERT INTO task_list_placements (task_id, list_id, added_by) VALUES ($1,$2,$3)
             ON CONFLICT DO NOTHING`, [id, body.listId, req.user.sub],
          );
        }
      } else if (body.action === 'duplicate') {
        const full = await fetchTask(id);
        await createTask({
          workspaceId: task.workspace_id, listId: task.primary_list_id, actorId: req.user.sub,
          fields: { title: `${full.title} (copy)`, description: full.description },
        });
      }
      affected += 1;
    }
    return { affected };
  });

  // ── Activity, recurrence, time ────────────────────────────────────────────
  app.get('/tasks/:id/activity', { preHandler: [app.authenticate] }, async (req) => {
    const id = intParam((req.params as any).id);
    await requireTaskAccess(req.user.sub, id, 'view');
    return q(
      `SELECT a.*, u.name AS actor_name, u.avatar_url AS actor_avatar
       FROM activity_events a LEFT JOIN users u ON u.id=a.actor_id
       WHERE a.entity_type='task' AND a.entity_id=$1 ORDER BY a.created_at DESC LIMIT 200`,
      [String(id)],
    );
  });

  app.get('/tasks/:id/recurrence', { preHandler: [app.authenticate] }, async (req) => {
    const id = intParam((req.params as any).id);
    await requireTaskAccess(req.user.sub, id, 'view');
    return { rule: await one('SELECT rrule,mode,next_run_at,active FROM recurring_rules WHERE task_id=$1', [id]) ?? null };
  });

  app.post('/tasks/:id/recurrence', { preHandler: [app.authenticate] }, async (req) => {
    const id = intParam((req.params as any).id);
    const { task } = await requireTaskAccess(req.user.sub, id, 'edit');
    await requireTaskManager(req.user.sub, task.workspace_id);
    const body = parse(
      z.object({
        frequency: z.enum(['daily', 'weekly', 'monthly', 'yearly']),
        interval: z.number().int().min(1).max(52).optional(),
        weekdays: z.array(z.number().int().min(0).max(6)).optional(),
        mode: z.enum(['on_schedule', 'on_complete']).optional(),
        timezone: z.string().optional(),
      }),
      req.body,
    );
    const rrule = parseHumanSchedule(body);
    const mode = body.mode ?? 'on_schedule';
    const row = await one(
      `INSERT INTO recurring_rules (task_id, rrule, mode, timezone, next_run_at)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (task_id) DO UPDATE SET rrule=EXCLUDED.rrule, mode=EXCLUDED.mode,
         timezone=EXCLUDED.timezone, next_run_at=EXCLUDED.next_run_at, active=true
       RETURNING *`,
      [id, rrule, mode, body.timezone ?? 'UTC', mode === 'on_schedule' ? nextOccurrence(rrule, new Date()) : null],
    );
    await logActivity({ workspaceId: task.workspace_id, entityType: 'task', entityId: id, actorId: req.user.sub, verb: 'task.recurrence_set', newValue: { rrule } });
    return row;
  });

  app.post('/tasks/:id/recurrence/run', { preHandler: [app.authenticate] }, async (req) => {
    const id = intParam((req.params as any).id);
    const { task } = await requireTaskAccess(req.user.sub, id, 'edit');
    await requireTaskManager(req.user.sub, task.workspace_id);
    const createdId = await spawnOccurrence(id, new Date());
    if (!createdId) throw badRequest('Set an active recurrence first');
    return { id: createdId };
  });

  app.delete('/tasks/:id/recurrence', { preHandler: [app.authenticate] }, async (req) => {
    const id = intParam((req.params as any).id);
    const { task } = await requireTaskAccess(req.user.sub, id, 'edit');
    await requireTaskManager(req.user.sub, task.workspace_id);
    await q('DELETE FROM recurring_rules WHERE task_id=$1', [id]);
    return { ok: true };
  });

  app.get('/tasks/:id/time', { preHandler: [app.authenticate] }, async (req) => {
    const id = intParam((req.params as any).id);
    await requireTaskAccess(req.user.sub, id, 'view');
    return q(
      `SELECT te.*, u.name AS user_name FROM time_entries te
       JOIN users u ON u.id=te.user_id WHERE te.task_id=$1 ORDER BY te.started_at DESC`,
      [id],
    );
  });

  app.post('/tasks/:id/index', { preHandler: [app.authenticate] }, async (req) => {
    const id = intParam((req.params as any).id);
    const { task } = await requireTaskAccess(req.user.sub, id, 'edit');
    const full = await fetchTask(id);
    await addJob(Q.ai, 'index', {
      workspaceId: task.workspace_id, entityType: 'task', entityId: id,
      text: `${full.title}\n${full.description_text ?? ''}`,
    });
    return { queued: true };
  });

  app.get('/mentions', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId } = req.query as { workspaceId: string };
    return q(
      `SELECT * FROM comments WHERE workspace_id=$1 AND assigned_to=$2 AND resolved=false AND deleted_at IS NULL
       ORDER BY created_at DESC`, [workspaceId, req.user.sub],
    );
  });
}
