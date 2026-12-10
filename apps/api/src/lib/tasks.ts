import { one, q, tx } from '../db';
import { logActivity, notify } from './activity';
import { enqueueTrigger } from '../queues';
import { badRequest, forbidden, richTextToPlain } from './http';
import { indexEntity } from '../services/ai';
import { canManageTasks, requireScopeAccess, requireTaskAccess, requireTaskManager, requireWorkspaceAccess } from './permissions';

async function validateAssignees(workspaceId: string, listId: string, userIds: string[]) {
  for (const userId of new Set(userIds)) {
    try {
      const access = await requireScopeAccess(userId, { workspaceId, listId }, 'view');
      if (access.role === 'guest') throw forbidden('Guest accounts cannot be assigned work');
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status !== 403 && status !== 404) throw error;
      throw badRequest('Assignees must be active company members with access to the list');
    }
  }
}

export const TASK_WRITE_FIELDS = new Set([
  'title', 'description', 'description_text', 'status_id', 'priority', 'task_type',
  'start_date', 'due_date', 'date_all_day', 'time_estimate', 'sprint_points',
  'sprint_id', 'parent_task_id', 'custom_id', 'position', 'cover_image', 'location',
  'archived',
]);

export async function fetchTask(id: number): Promise<any | null> {
  const task = await one<any>(
    `SELECT t.*, s.name AS status_name, s.color AS status_color, s.bucket AS status_bucket,
            l.name AS list_name, l.space_id, l.folder_id, sp.name AS space_name
     FROM tasks t
     JOIN lists l ON l.id = t.primary_list_id
     JOIN spaces sp ON sp.id = l.space_id
     LEFT JOIN statuses s ON s.id = t.status_id
     WHERE t.id = $1 AND t.deleted_at IS NULL`,
    [id],
  );
  if (!task) return null;

  const [assignees, watchers, tags, checklists, fields, placements, deps, attachments] =
    await Promise.all([
      q(`SELECT u.id AS user_id, u.name, u.email, u.avatar_url FROM task_assignees a
         JOIN users u ON u.id=a.user_id WHERE a.task_id=$1 ORDER BY a.assigned_at`, [id]),
      q(`SELECT u.id AS user_id, u.name FROM task_watchers w JOIN users u ON u.id=w.user_id WHERE w.task_id=$1`, [id]),
      q(`SELECT tg.id, tg.name, tg.color FROM task_tags tt JOIN tags tg ON tg.id=tt.tag_id WHERE tt.task_id=$1`, [id]),
      q(`SELECT c.id, c.title, c.position,
                coalesce((SELECT json_agg(json_build_object(
                   'id', i.id, 'content', i.content, 'resolved', i.resolved,
                   'assigneeId', i.assignee_id, 'position', i.position) ORDER BY i.position)
                  FROM checklist_items i WHERE i.checklist_id=c.id), '[]'::json) AS items
         FROM checklists c WHERE c.task_id=$1 ORDER BY c.position`, [id]),
      q(`SELECT v.field_id, v.value, v.num_value, v.text_value, v.date_value,
                d.name, d.field_type, d.config, d.position
         FROM custom_field_values v JOIN custom_field_defs d ON d.id=v.field_id
         WHERE v.task_id=$1 ORDER BY d.position`, [id]),
      q(`SELECT p.list_id, l.name, l.space_id, p.is_primary, p.position
         FROM task_list_placements p JOIN lists l ON l.id=p.list_id WHERE p.task_id=$1`, [id]),
      q(`SELECT d.id, d.task_id, d.related_task_id, d.dep_type,
                t.title AS related_title, t.due_date AS related_due, t.status_id AS related_status
         FROM task_dependencies d JOIN tasks t ON t.id=d.related_task_id WHERE d.task_id=$1`, [id]),
      q(`SELECT id, filename, mime_type, size_bytes, storage_key, duration_seconds, thumbnail_key
         FROM attachments WHERE entity_type='task' AND entity_id=$1 AND deleted_at IS NULL`, [String(id)]),
    ]);

  const subtasks = await q<any>(
    `SELECT id, title, status_id, priority, due_date, completed_at,
            (SELECT count(*) FROM tasks c2 WHERE c2.parent_task_id=t.id) AS child_count
     FROM tasks t WHERE parent_task_id=$1 AND deleted_at IS NULL ORDER BY position`,
    [id],
  );

  const time = await one<any>(
    `SELECT coalesce(sum(duration_seconds),0)::int AS tracked,
            max(ended_at) AS last_entry
     FROM time_entries WHERE task_id=$1`, [id],
  );

  const commentCount = await one<{ n: string }>(
    `SELECT count(*)::text AS n FROM comments
     WHERE entity_type='task' AND entity_id=$1 AND deleted_at IS NULL`, [String(id)],
  );

  return {
    ...task,
    assignees,
    watchers,
    tags,
    checklists,
    customFields: fields,
    placements,
    dependencies: deps,
    attachments,
    subtasks,
    timeTracked: time?.tracked ?? 0,
    commentCount: Number(commentCount?.n ?? 0),
  };
}

export async function createTask(input: {
  workspaceId: string;
  listId: string;
  actorId: string;
  parentTaskId?: number | null;
  fields?: Record<string, any>;
  assignees?: string[];
  tags?: string[];
  customFields?: Record<string, unknown>;
  position?: number;
}): Promise<any> {
  await requireTaskManager(input.actorId, input.workspaceId);
  const list = await one<any>(
    `SELECT l.id, l.space_id, l.name, s.key AS space_key FROM lists l
     JOIN spaces s ON s.id=l.space_id WHERE l.id=$1 AND l.deleted_at IS NULL`,
    [input.listId],
  );
  if (!list) throw badRequest('List not found');
  // Defence in depth: the list, the parent task and any status must all live in THIS workspace.
  const listOwner = await one<{ workspace_id: string }>('SELECT workspace_id FROM lists WHERE id=$1', [input.listId]);
  if (listOwner?.workspace_id !== input.workspaceId) throw badRequest('List not found');
  await requireScopeAccess(input.actorId, { workspaceId: input.workspaceId, listId: input.listId, spaceId: list.space_id }, 'edit');
  if (input.assignees?.length) await validateAssignees(input.workspaceId, input.listId, input.assignees);
  if (input.parentTaskId) {
    const parent = await one('SELECT 1 AS ok FROM tasks WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NULL', [input.parentTaskId, input.workspaceId]);
    if (!parent) throw badRequest('Parent task not found');
  }
  if (input.fields?.status_id) {
    const okStatus = await one('SELECT 1 AS ok FROM statuses WHERE id=$1 AND workspace_id=$2', [input.fields.status_id, input.workspaceId]);
    if (!okStatus) throw badRequest('Unknown status');
  }

  const fields = input.fields ?? {};
  const statusId =
    fields.status_id ??
    (await one<{ id: string }>(
      `SELECT id FROM statuses WHERE workspace_id=$1 AND bucket='not_started'
       AND scope_id=$2 ORDER BY position LIMIT 1`,
      [input.workspaceId, list.space_id],
    ))?.id ??
    null;

  const description = fields.description ?? { type: 'doc', content: [] };
  const descriptionText =
    fields.description_text ?? richTextToPlain(description);

  const task = await one<any>(
    `INSERT INTO tasks (
       workspace_id, primary_list_id, parent_task_id, title, description, description_text,
       status_id, priority, task_type, start_date, due_date, date_all_day, time_estimate,
       sprint_points, sprint_id, created_by, position, location, cover_image
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
     RETURNING *`,
    [
      input.workspaceId,
      input.listId,
      input.parentTaskId ?? null,
      String(fields.title ?? 'Untitled task').slice(0, 500),
      JSON.stringify(description),
      descriptionText,
      statusId,
      fields.priority ?? 'none',
      fields.task_type ?? 'task',
      fields.start_date ?? null,
      fields.due_date ?? null,
      fields.date_all_day ?? false,
      fields.time_estimate ?? null,
      fields.sprint_points ?? null,
      fields.sprint_id ?? null,
      input.actorId,
      input.position ?? Date.now() / 1000,
      fields.location ? JSON.stringify(fields.location) : null,
      fields.cover_image ?? null,
    ],
  );

  const customId = `${list.space_key}-${task.id}`;
  await q('UPDATE tasks SET custom_id=$1 WHERE id=$2', [customId, task.id]);
  await q(
    `INSERT INTO task_list_placements (task_id, list_id, is_primary, added_by)
     VALUES ($1,$2,true,$3) ON CONFLICT DO NOTHING`,
    [task.id, input.listId, input.actorId],
  );

  if (input.assignees?.length) {
    await q(
      `INSERT INTO task_assignees (task_id, user_id, assigned_by)
       SELECT $1, unnest($2::uuid[]), $3 ON CONFLICT DO NOTHING`,
      [task.id, input.assignees, input.actorId],
    );
  }
  if (input.tags?.length) {
    await q(
      `INSERT INTO task_tags (task_id, tag_id) SELECT $1, unnest($2::uuid[]) ON CONFLICT DO NOTHING`,
      [task.id, input.tags],
    );
  }
  if (input.customFields) {
    await setCustomFields(task.id, input.customFields);
  }

  await logActivity({
    workspaceId: input.workspaceId,
    entityType: 'task',
    entityId: task.id,
    actorId: input.actorId,
    verb: 'task.created',
    newValue: { title: task.title, list: list.name },
  });
  await enqueueTrigger({
    workspaceId: input.workspaceId,
    scopeType: 'space',
    scopeId: list.space_id,
    trigger: 'task_created',
    data: { taskId: task.id, after: { title: task.title, status: statusId }, actorId: input.actorId },
  });
  void indexEntity({
    workspaceId: input.workspaceId,
    entityType: 'task',
    entityId: task.id,
    text: `${task.title}\n${descriptionText}`,
    metadata: { listId: input.listId },
  }).catch(() => undefined);

  return fetchTask(Number(task.id));
}

export async function setCustomFields(taskId: number, values: Record<string, unknown>): Promise<void> {
  for (const [fieldId, value] of Object.entries(values)) {
    const def = await one<any>('SELECT field_type FROM custom_field_defs WHERE id=$1', [fieldId]);
    const numeric =
      def && ['number', 'currency', 'percent', 'rating', 'progress'].includes(def.field_type)
        ? Number(value)
        : null;
    const dateValue =
      def && ['date', 'date_range', 'due_date'].includes(def.field_type) && value
        ? String(value)
        : null;
    await q(
      `INSERT INTO custom_field_values (task_id, field_id, value, num_value, text_value, date_value)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (task_id, field_id) DO UPDATE
       SET value=EXCLUDED.value, num_value=EXCLUDED.num_value,
           text_value=EXCLUDED.text_value, date_value=EXCLUDED.date_value, updated_at=now()`,
      [
        taskId,
        fieldId,
        JSON.stringify(value ?? null),
        Number.isFinite(numeric) ? numeric : null,
        typeof value === 'string' ? value : value == null ? null : JSON.stringify(value),
        dateValue,
      ],
    );
  }
}

export async function applyTaskPatch(input: {
  taskId: number;
  workspaceId: string;
  actorId: string;
  patch: Record<string, any>;
}): Promise<any> {
  const before = await one<any>(
    `SELECT t.*, s.name AS status_name, s.bucket AS status_bucket
     FROM tasks t LEFT JOIN statuses s ON s.id=t.status_id
     WHERE t.id=$1 AND t.deleted_at IS NULL`, [input.taskId],
  );
  if (!before) throw badRequest('Task not found');
  // Never write to a task through another workspace's context.
  if (before.workspace_id !== input.workspaceId) throw badRequest('Task not found');
  const { access } = await requireTaskAccess(input.actorId, input.taskId, 'edit');

  const patch = { ...input.patch };
  const staff = !canManageTasks(access.role);
  if (typeof patch.completed === 'boolean') {
    const done = ['done', 'closed'].includes(before.status_bucket);
    if (done !== patch.completed) {
      const status = await one<{ id: string }>(
        `SELECT s.id FROM lists l JOIN statuses s ON s.workspace_id=l.workspace_id
           AND s.scope_id IN (l.id,l.folder_id,l.space_id)
         WHERE l.id=$1 AND s.bucket::text=ANY($2::text[])
         ORDER BY CASE s.scope_id WHEN l.id THEN 0 WHEN l.folder_id THEN 1 ELSE 2 END,
           array_position($2::text[],s.bucket::text),s.position LIMIT 1`,
        [before.primary_list_id, patch.completed ? ['done','closed'] : ['not_started','active']],
      );
      if (!status) throw badRequest('This list needs a matching task status.');
      patch.status_id = status.id;
    }
    delete patch.completed;
  }
  if (staff && Object.keys(patch).some((field) => !['status_id', 'description', 'description_text'].includes(field))) {
    throw forbidden('Staff can update task status and description');
  }
  if (patch.list_id && patch.list_id !== before.primary_list_id) {
    await requireScopeAccess(input.actorId, { workspaceId: input.workspaceId, listId: patch.list_id }, 'edit');
  }
  if (patch.parent_task_id) {
    const parent = await one('SELECT 1 FROM tasks WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NULL', [patch.parent_task_id, input.workspaceId]);
    if (!parent) throw badRequest('Parent task not found');
  }
  if (Array.isArray(patch.assignees) && patch.assignees.length) {
    await validateAssignees(input.workspaceId, patch.list_id ?? before.primary_list_id, patch.assignees);
  }
  if (patch.status_id) {
    const okStatus = await one('SELECT 1 AS ok FROM statuses WHERE id=$1 AND workspace_id=$2', [patch.status_id, before.workspace_id]);
    if (!okStatus) throw badRequest('Unknown status');
  }
  const changes: Array<[string, unknown, unknown]> = [];

  if (patch.description && !patch.description_text) {
    patch.description_text = richTextToPlain(patch.description);
  }
  if (patch.description_text && !patch.description) {
    patch.description = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: String(patch.description_text) }] }],
    };
  }

  const columns: string[] = [];
  const params: unknown[] = [];
  let completionChanged: boolean | undefined;
  for (const [key, value] of Object.entries(patch)) {
    if (!TASK_WRITE_FIELDS.has(key)) continue;
    if (key === 'description') {
      columns.push(`${key}=$${params.length + 1}::jsonb`);
      params.push(JSON.stringify(value));
    } else if (key === 'location') {
      columns.push(`${key}=$${params.length + 1}::jsonb`);
      params.push(value ? JSON.stringify(value) : null);
    } else {
      columns.push(`${key}=$${params.length + 1}`);
      params.push(value);
    }
    if (before[key] !== value && key !== 'position') changes.push([key, before[key], value]);
  }

  if (patch.status_id && patch.status_id !== before.status_id) {
    const status = await one<any>('SELECT name, bucket FROM statuses WHERE id=$1', [patch.status_id]);
    if (status) {
      const complete = ['done', 'closed'].includes(status.bucket);
      const wasComplete = ['done', 'closed'].includes(before.status_bucket);
      if (complete !== wasComplete) completionChanged = complete;
      if (staff && complete !== wasComplete) {
        if (!await one('SELECT 1 FROM task_assignees WHERE task_id=$1 AND user_id=$2', [input.taskId, input.actorId])) {
          throw forbidden('You are not authorized to complete or reopen this task.');
        }
        if (complete && (before.status_name?.trim().toLowerCase() === 'in review' || before.review_state === 'changes_requested') && before.review_state !== 'approved') {
          throw forbidden('You are not authorized to complete this task before approval.');
        }
      }
      if (status.name.trim().toLowerCase() === 'in review') columns.push('review_state=NULL');
      if (status.bucket === 'done' || status.bucket === 'closed') {
        columns.push(`completed_at=coalesce(completed_at, now())`);
        if (status.bucket === 'closed') columns.push(`closed_at=coalesce(closed_at, now())`);
      } else {
        columns.push('completed_at=NULL', 'closed_at=NULL');
      }
      columns.push(`archived=${status.bucket === 'closed'}`);
    }
  }

  if (columns.length) {
    params.push(input.taskId);
    await q(`UPDATE tasks SET ${columns.join(', ')} WHERE id=$${params.length}`, params);
  }
  if (completionChanged !== undefined) {
    const recipients = await q<{ user_id: string }>('SELECT user_id FROM task_assignees WHERE task_id=$1 AND user_id<>$2', [input.taskId, input.actorId]);
    await notify({ workspaceId: input.workspaceId, userIds: recipients.map(({user_id}) => user_id),
      kind: 'status_change', title: `${completionChanged ? 'Completed' : 'Reopened'}: ${before.title}`,
      entityType: 'task', entityId: input.taskId, actorId: input.actorId });
  }

  if (Array.isArray(patch.assignees)) {
    const current = await q<{ user_id: string }>('SELECT user_id FROM task_assignees WHERE task_id=$1', [input.taskId]);
    const currentIds = new Set(current.map((c) => c.user_id));
    const nextIds = new Set<string>(patch.assignees);
    const added = [...nextIds].filter((id) => !currentIds.has(id));
    const removed = [...currentIds].filter((id) => !nextIds.has(id));
    if (removed.length) {
      await q('DELETE FROM task_assignees WHERE task_id=$1 AND user_id = ANY($2::uuid[])', [input.taskId, removed]);
      await q(
        `INSERT INTO activity_events (workspace_id, entity_type, entity_id, actor_id, verb, field, new_value)
         VALUES ($1,'task',$2,$3,'assignee.removed','assignees',$4)`,
        [input.workspaceId, String(input.taskId), input.actorId, JSON.stringify(removed)],
      );
      await enqueueTrigger({
        workspaceId: input.workspaceId, scopeType: 'space', scopeId: before.space_id ?? '',
        trigger: 'assignee_removed', data: { taskId: input.taskId, actorId: input.actorId, removed },
      });
    }
    if (added.length) {
      await q(
        `INSERT INTO task_assignees (task_id, user_id, assigned_by)
         SELECT $1, unnest($2::uuid[]), $3 ON CONFLICT DO NOTHING`,
        [input.taskId, added, input.actorId],
      );
      await enqueueTrigger({
        workspaceId: input.workspaceId, scopeType: 'space', scopeId: before.space_id ?? '',
        trigger: 'assignee_added', data: { taskId: input.taskId, actorId: input.actorId, added },
      });
    }
  }

  if (Array.isArray(patch.tags)) {
    await q('DELETE FROM task_tags WHERE task_id=$1', [input.taskId]);
    if (patch.tags.length) {
      await q('INSERT INTO task_tags (task_id, tag_id) SELECT $1, unnest($2::uuid[]) ON CONFLICT DO NOTHING', [
        input.taskId, patch.tags,
      ]);
    }
  }

  if (patch.custom_fields && typeof patch.custom_fields === 'object') {
    await setCustomFields(input.taskId, patch.custom_fields);
    await enqueueTrigger({
      workspaceId: input.workspaceId, scopeType: 'space', scopeId: before.space_id ?? '',
      trigger: 'custom_field_changed',
      data: { taskId: input.taskId, actorId: input.actorId, fields: Object.keys(patch.custom_fields) },
    });
  }

  if (patch.list_id && patch.list_id !== before.primary_list_id) {
    await q('UPDATE tasks SET primary_list_id=$1 WHERE id=$2', [patch.list_id, input.taskId]);
    await q(
      `INSERT INTO task_list_placements (task_id, list_id, is_primary, added_by)
       VALUES ($1,$2,true,$3)
       ON CONFLICT (task_id, list_id) DO UPDATE SET is_primary=true`,
      [input.taskId, patch.list_id, input.actorId],
    );
    await q('UPDATE task_list_placements SET is_primary=false WHERE task_id=$1 AND list_id<>$2', [
      input.taskId, patch.list_id,
    ]);
    changes.push(['list', before.primary_list_id, patch.list_id]);
  }

  for (const [field, oldValue, newValue] of changes) {
    await logActivity({
      workspaceId: input.workspaceId,
      entityType: 'task',
      entityId: input.taskId,
      actorId: input.actorId,
      verb: `task.${field}_changed`,
      field,
      oldValue,
      newValue,
    });
  }

  if (patch.status_id && patch.status_id !== before.status_id) {
    const after = await one<any>('SELECT name FROM statuses WHERE id=$1', [patch.status_id]);
    await enqueueTrigger({
      workspaceId: input.workspaceId, scopeType: 'space', scopeId: before.space_id ?? '',
      trigger: 'status_changed',
      data: {
        taskId: input.taskId, actorId: input.actorId,
        before: { status: before.status_id, status_name: before.status_name },
        after: { status: patch.status_id, status_name: after?.name },
      },
    });
  }
  if (patch.priority && patch.priority !== before.priority) {
    await enqueueTrigger({
      workspaceId: input.workspaceId, scopeType: 'space', scopeId: before.space_id ?? '',
      trigger: 'priority_changed',
      data: { taskId: input.taskId, actorId: input.actorId, before: { priority: before.priority }, after: { priority: patch.priority } },
    });
  }
  if (patch.custom_id) {
    await logActivity({ workspaceId: input.workspaceId, entityType: 'task', entityId: input.taskId, actorId: input.actorId, verb: 'task.updated' });
  }

  const updated = await fetchTask(input.taskId);
  void indexEntity({
    workspaceId: input.workspaceId, entityType: 'task', entityId: input.taskId,
    text: `${updated.title}\n${updated.description_text ?? ''}`,
  }).catch(() => undefined);
  return updated;
}

export async function listTasks(params: {
  workspaceId: string;
  viewerId: string;
  listId?: string;
  spaceId?: string;
  folderId?: string;
  everything?: boolean;
  filters?: Array<{ field: string; op: string; value?: unknown }>;
  sorts?: Array<{ field: string; dir: 'asc' | 'desc' }>;
  parentId?: number | null;
  includeSubtasks?: boolean;
  showClosed?: boolean;
  includeArchived?: boolean;
  search?: string;
  limit?: number;
  offset?: number;
}): Promise<any[]> {
  const access = await requireWorkspaceAccess(params.viewerId, params.workspaceId);
  if (access.features.tasks === false) throw forbidden('Tasks are disabled for your role');
  const where: string[] = ['v.workspace_id = $1'];
  if (!params.includeArchived) where.push('v.archived = false');
  const values: unknown[] = [params.workspaceId];

  const add = (sql: string, value: unknown) => {
    values.push(value);
    where.push(sql.split('$?').join(`$${values.length}`));
  };

  add(`EXISTS (
    SELECT 1 FROM lists l JOIN spaces s ON s.id=l.space_id
    JOIN workspace_members wm ON wm.workspace_id=l.workspace_id AND wm.user_id=$? AND wm.status='active'
    LEFT JOIN space_members sm ON sm.space_id=s.id AND sm.user_id=wm.user_id
    LEFT JOIN folders f ON f.id=l.folder_id
    WHERE l.id=v.primary_list_id AND l.workspace_id=v.workspace_id
      AND l.deleted_at IS NULL AND s.deleted_at IS NULL
      AND (wm.role IN ('owner','admin') OR (
        (sm.user_id IS NOT NULL OR (s.privacy='public' AND wm.role<>'guest'))
        AND (l.privacy IS DISTINCT FROM 'private' OR l.created_by=wm.user_id OR sm.perm='full')
        AND (f.privacy IS DISTINCT FROM 'private' OR f.created_by=wm.user_id OR sm.perm='full')
      ))
  )`, params.viewerId);

  if (params.listId) add('v.primary_list_id = $?', params.listId);
  else if (params.folderId) add('v.folder_id = $?', params.folderId);
  else if (params.spaceId) add('v.space_id = $?', params.spaceId);

  if (params.parentId !== undefined && params.parentId !== null) {
    add('v.parent_task_id = $?', params.parentId);
  } else if (!params.includeSubtasks) {
    where.push('v.parent_task_id IS NULL');
  }
  if (!params.showClosed) where.push(`v.status_bucket IS DISTINCT FROM 'closed'`);
  if (params.search) add('(v.title ILIKE $? OR v.custom_id ILIKE $?)', `%${params.search}%`);

  for (const f of params.filters ?? []) {
    const map: Record<string, string> = {
      status: 'v.status_id', status_bucket: 'v.status_bucket', priority: 'v.priority',
      assignee: 'assignee_id', tag: 'tag_id', due_date: 'v.due_date',
      start_date: 'v.start_date', task_type: 'v.task_type', list: 'v.primary_list_id',
      sprint: 'v.sprint_id', title: 'v.title', custom_id: 'v.custom_id',
    };
    if (f.field === 'assignee') {
      values.push(f.value);
      where.push(`EXISTS (SELECT 1 FROM task_assignees ta WHERE ta.task_id=v.id AND ta.user_id=$${values.length}::uuid)`);
      continue;
    }
    if (f.field.startsWith('cf:')) {
      const fieldId = f.field.slice(3);
      values.push(fieldId, String(f.value));
      const n = values.length;
      where.push(`EXISTS (SELECT 1 FROM custom_field_values cv WHERE cv.task_id=v.id
        AND cv.field_id=$${n - 1} AND (cv.text_value ILIKE '%' || $${n} || '%' OR cv.value::text ILIKE '%' || $${n} || '%'))`);
      continue;
    }
    const column = map[f.field];
    if (!column) continue;
    const op = f.op === 'is' ? '=' : f.op === 'is_not' ? '<>' : f.op === 'gte' ? '>=' : f.op === 'lte' ? '<=' : f.op === 'contains' ? 'ILIKE' : '=';
    values.push(op === 'ILIKE' ? `%${f.value}%` : f.value);
    where.push(`${column} ${op} $${values.length}`);
  }

  const sortMap: Record<string, string> = {
    due_date: 'v.due_date', priority: 'v.priority', created_at: 'v.created_at',
    updated_at: 'v.updated_at', title: 'v.title', status: 'v.status_name', position: 'v.position',
  };
  const sorts = (params.sorts?.length ? params.sorts : [{ field: 'position', dir: 'asc' }])
    .map((s) => `${sortMap[s.field] ?? 'v.position'} ${s.dir === 'desc' ? 'DESC' : 'ASC'} NULLS LAST`)
    .join(', ');

  values.push(Math.min(params.limit ?? 500, 2000));
  const limitIdx = values.length;
  values.push(params.offset ?? 0);

  const rows = await q<any>(
    `SELECT v.*,
            (SELECT review_state FROM tasks WHERE id=v.id) AS review_state,
            (SELECT coalesce(json_agg(json_build_object('userId', a.user_id, 'name', u.name, 'avatarUrl', u.avatar_url)), '[]'::json)
               FROM task_assignees a JOIN users u ON u.id=a.user_id WHERE a.task_id=v.id) AS assignees,
            (SELECT coalesce(json_agg(json_build_object('id', tg.id, 'name', tg.name, 'color', tg.color)), '[]'::json)
               FROM task_tags tt JOIN tags tg ON tg.id=tt.tag_id WHERE tt.task_id=v.id) AS tags,
            (SELECT coalesce(json_object_agg(cv.field_id, cv.value), '{}'::json)
               FROM custom_field_values cv WHERE cv.task_id=v.id) AS custom_values,
            (SELECT json_build_object('total', count(*), 'resolved', count(*) FILTER (WHERE i.resolved))
               FROM checklists c JOIN checklist_items i ON i.checklist_id=c.id WHERE c.task_id=v.id) AS checklist
     FROM v_tasks v
     WHERE ${where.join(' AND ')}
     ORDER BY ${sorts}, v.id
     LIMIT $${limitIdx} OFFSET $${values.length}`,
    values,
  );

  return rows.map((r) => ({
    ...r,
    assignees: r.assignees,
    tags: r.tags,
    customValues: r.custom_values,
    checklist: r.checklist,
  }));
}

export async function softDeleteTask(taskId: number, workspaceId: string, actorId: string) {
  await requireTaskManager(actorId, workspaceId);
  await tx(async (client) => {
    await client.query(
      `WITH RECURSIVE subtree AS (
         SELECT id FROM tasks WHERE id=$1
         UNION ALL SELECT t.id FROM tasks t JOIN subtree s ON t.parent_task_id=s.id
       )
       UPDATE tasks SET deleted_at=now() WHERE id IN (SELECT id FROM subtree)`,
      [taskId],
    );
    await client.query(
      `INSERT INTO activity_events (workspace_id, entity_type, entity_id, actor_id, verb)
       VALUES ($1,'task',$2,$3,'task.deleted')`,
      [workspaceId, String(taskId), actorId],
    );
  });
}
