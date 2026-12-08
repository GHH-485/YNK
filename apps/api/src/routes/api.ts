import { FastifyInstance } from 'fastify';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { buildSchema, graphql, parse as parseGql, validate, specifiedRules, NoSchemaIntrospectionCustomRule, Kind } from 'graphql';
import { one, q } from '../db';
import { badRequest, notFound, parse, uuidParam } from '../lib/http';
import { requireDocAccess, requireLeadership, requireScopeAccess, requireTaskAccess, requireWorkspaceAccess, visibleSpaceIds } from '../lib/permissions';
import { applyTaskPatch, createTask, fetchTask, listTasks } from '../lib/tasks';
import { logActivity } from '../lib/activity';

export default async function apiRoutes(app: FastifyInstance) {
  // ── Intake forms ──────────────────────────────────────────────────────────
  app.get('/forms', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId } = req.query as { workspaceId: string };
    await requireWorkspaceAccess(req.user.sub, workspaceId, 'view');
    return q(
      `SELECT f.*, l.name AS list_name FROM forms f JOIN lists l ON l.id=f.list_id
       WHERE f.workspace_id=$1 ORDER BY f.created_at DESC`, [workspaceId],
    );
  });

  app.post('/forms', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({
        workspaceId: z.string().uuid(), listId: z.string().uuid(), name: z.string().min(1),
        description: z.string().optional(), schema: z.record(z.any()).optional(),
      }),
      req.body,
    );
    const list = await one<any>('SELECT space_id FROM lists WHERE id=$1', [body.listId]);
    if (!list) throw notFound();
    await requireScopeAccess(req.user.sub, { workspaceId: body.workspaceId, listId: body.listId, spaceId: list.space_id }, 'edit');
    return one(
      `INSERT INTO forms (workspace_id, list_id, name, description, schema, slug, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [
        body.workspaceId, body.listId, body.name, body.description ?? null,
        JSON.stringify(body.schema ?? { fields: [], logic: [] }),
        crypto.randomBytes(8).toString('hex'), req.user.sub,
      ],
    );
  });

  app.get('/forms/public/:slug', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req) => {
    const { slug } = req.params as { slug: string };
    const form = await one<any>(
      `SELECT f.id, f.name, f.description, f.schema, f.settings, f.active, w.name AS workspace_name
       FROM forms f JOIN workspaces w ON w.id=f.workspace_id WHERE f.slug=$1`, [slug],
    );
    if (!form || !form.active) throw notFound('Form not found');
    return form;
  });

  app.post('/forms/public/:slug/submit', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } }, bodyLimit: 64 * 1024 }, async (req) => {
    const { slug } = req.params as { slug: string };
    const form = await one<any>('SELECT * FROM forms WHERE slug=$1 AND active', [slug]);
    if (!form) throw notFound('Form not found');
    const payload = parse(z.record(z.any()), req.body);
    const titleField = (form.schema?.fields ?? []).find((f: any) => f.mappedTo === 'title');
    const title = String(payload[titleField?.key ?? 'title'] ?? `Form submission ${new Date().toISOString()}`).slice(0, 300);
    const task = await createTask({
      workspaceId: form.workspace_id, listId: form.list_id,
      actorId: form.created_by ?? (await one<any>('SELECT owner_id FROM workspaces WHERE id=$1', [form.workspace_id]))?.owner_id,
      fields: {
        title,
        description: {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] }],
        },
      },
    });
    await q(
      `INSERT INTO form_submissions (form_id, payload, task_id) VALUES ($1,$2,$3)`,
      [form.id, JSON.stringify(payload), task.id],
    );
    await q('UPDATE forms SET submissions_count=submissions_count+1 WHERE id=$1', [form.id]);
    return { ok: true, taskId: task.id };
  });

  // ── Templates ─────────────────────────────────────────────────────────────
  app.get('/templates', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId, type } = req.query as Record<string, string>;
    await requireWorkspaceAccess(req.user.sub, workspaceId, 'view');
    return q(
      `SELECT * FROM templates WHERE workspace_id=$1 AND ($2::text IS NULL OR template_type=$2)
       ORDER BY created_at DESC`,
      [workspaceId, type ?? null],
    );
  });

  app.post('/templates', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({
        workspaceId: z.string().uuid(),
        templateType: z.enum(['space', 'folder', 'list', 'task', 'doc', 'checklist', 'whiteboard', 'dashboard']),
        name: z.string().min(1), description: z.string().optional(), payload: z.record(z.any()),
        sourceId: z.string().optional(),
      }),
      req.body,
    );
    await requireWorkspaceAccess(req.user.sub, body.workspaceId, 'edit');
    let payload = body.payload;
    if (body.sourceId && body.templateType === 'task') {
      const task = await fetchTask(Number(body.sourceId));
      payload = {
        title: task.title, description: task.description, priority: task.priority,
        time_estimate: task.time_estimate, checklists: task.checklists, custom_fields: task.customFields,
      };
    }
    return one(
      `INSERT INTO templates (workspace_id, template_type, name, description, payload, created_by)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [body.workspaceId, body.templateType, body.name, body.description ?? null, JSON.stringify(payload), req.user.sub],
    );
  });

  app.post('/templates/:id/instantiate', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const template = await one<any>('SELECT * FROM templates WHERE id=$1', [id]);
    if (!template) throw notFound();
    await requireWorkspaceAccess(req.user.sub, template.workspace_id, 'edit');
    const body = parse(
      z.object({
        listId: z.string().uuid().optional(), spaceId: z.string().uuid().optional(),
        name: z.string().optional(), dateAnchor: z.string().optional(),
      }),
      req.body ?? {},
    );
    const payload = template.payload ?? {};
    if (template.template_type === 'task' && body.listId) {
      const task = await createTask({
        workspaceId: template.workspace_id, listId: body.listId, actorId: req.user.sub,
        fields: {
          title: body.name ?? payload.title ?? template.name,
          description: payload.description,
          priority: payload.priority,
          time_estimate: payload.time_estimate,
          due_date: body.dateAnchor ?? null,
        },
      });
      for (const cl of payload.checklists ?? []) {
        const checklist = await one<any>('INSERT INTO checklists (task_id, title) VALUES ($1,$2) RETURNING id', [task.id, cl.title]);
        for (const [i, item] of (cl.items ?? []).entries()) {
          await q('INSERT INTO checklist_items (checklist_id, content, position) VALUES ($1,$2,$3)', [
            checklist!.id, item.content ?? item, i,
          ]);
        }
      }
      return task;
    }
    if (template.template_type === 'list' && body.spaceId) {
      const list = await one<any>(
        `INSERT INTO lists (workspace_id, space_id, name, created_by) VALUES ($1,$2,$3,$4) RETURNING *`,
        [template.workspace_id, body.spaceId, body.name ?? template.name, req.user.sub],
      );
      for (const [i, t] of (payload.tasks ?? []).entries()) {
        await createTask({
          workspaceId: template.workspace_id, listId: list!.id, actorId: req.user.sub,
          fields: { ...t, position: i },
        });
      }
      return list;
    }
    if (template.template_type === 'doc') {
      return one(
        `INSERT INTO docs (workspace_id, space_id, title, content_text, path, created_by, updated_by)
         VALUES ($1,$2,$3,$4,''::ltree,$5,$5) RETURNING *`,
        [template.workspace_id, body.spaceId ?? null, body.name ?? template.name, payload.content_text ?? '', req.user.sub],
      );
    }
    throw badRequest('Unsupported template instantiation for this type');
  });

  // ── Import / export ───────────────────────────────────────────────────────
  app.post('/import/csv', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({
        workspaceId: z.string().uuid(), listId: z.string().uuid(),
        csv: z.string().min(1),
        mapping: z.record(z.string()).optional(),
        hasHeader: z.boolean().optional(),
      }),
      req.body,
    );
    const list = await one<any>('SELECT space_id FROM spaces s JOIN lists l ON l.space_id=s.id WHERE l.id=$1', [body.listId]);
    if (!list) throw notFound('List not found');
    await requireScopeAccess(req.user.sub, { workspaceId: body.workspaceId, listId: body.listId }, 'edit');

    const lines = body.csv.split(/\r?\n/).filter((l) => l.trim());
    const parseLine = (line: string): string[] => {
      const cells: string[] = [];
      let cur = '';
      let quoted = false;
      for (let i = 0; i < line.length; i += 1) {
        const ch = line[i];
        if (ch === '"') {
          if (quoted && line[i + 1] === '"') { cur += '"'; i += 1; }
          else quoted = !quoted;
        } else if (ch === ',' && !quoted) { cells.push(cur); cur = ''; }
        else cur += ch;
      }
      cells.push(cur);
      return cells;
    };
    const headers = body.hasHeader === false ? [] : parseLine(lines[0]).map((h) => h.trim());
    const rows = (body.hasHeader === false ? lines : lines.slice(1)).map(parseLine);
    const mapping = body.mapping ?? { title: headers[0] ?? '0', status: headers[1], priority: headers[2], due_date: headers[3] };

    let imported = 0;
    for (const row of rows) {
      const get = (key: string) => {
        const col = mapping[key];
        if (!col) return undefined;
        if (headers.length && headers.includes(col)) return row[headers.indexOf(col)];
        const index = Number(col);
        return Number.isFinite(index) ? row[index] : undefined;
      };
      const title = get('title')?.trim();
      if (!title) continue;
      const task = await createTask({
        workspaceId: body.workspaceId, listId: body.listId, actorId: req.user.sub,
        fields: {
          title,
          description_text: get('description') ?? '',
          priority: ['urgent', 'high', 'normal', 'low', 'none'].includes(String(get('priority')))
            ? String(get('priority')).toLowerCase() : 'normal',
          due_date: get('due_date') ? new Date(String(get('due_date'))).toISOString() : null,
        },
      });
      if (get('status')) {
        const status = await one<any>(
          `SELECT id FROM statuses WHERE workspace_id=$1 AND lower(name)=lower($2) LIMIT 1`,
          [body.workspaceId, String(get('status'))],
        );
        if (status) await applyTaskPatch({ taskId: task.id, workspaceId: body.workspaceId, actorId: req.user.sub, patch: { status_id: status.id } });
      }
      imported += 1;
    }
    return { imported, rows: rows.length };
  });

  app.post('/import/json', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({
        workspaceId: z.string().uuid(), listId: z.string().uuid(),
        provider: z.enum(['jira', 'asana', 'trello', 'monday', 'clickup', 'notion', 'ynk']),
        data: z.any(),
      }),
      req.body,
    );
    const importList = await one<any>('SELECT space_id FROM lists WHERE id=$1', [body.listId]);
    if (!importList) throw notFound('List not found');
    await requireScopeAccess(req.user.sub, { workspaceId: body.workspaceId, listId: body.listId, spaceId: importList.space_id }, 'edit');
    const raw = body.data;
    const items: any[] =
      Array.isArray(raw) ? raw :
      Array.isArray(raw?.issues) ? raw.issues :
      Array.isArray(raw?.tasks) ? raw.tasks :
      Array.isArray(raw?.cards) ? raw.cards :
      Array.isArray(raw?.data) ? raw.data :
      Array.isArray(raw?.results) ? raw.results : [];
    if (!items.length) throw badRequest('No importable items found in payload');
    let imported = 0;
    for (const item of items.slice(0, 5000)) {
      const title =
        item.title ?? item.name ?? item.summary ?? item.fields?.summary ??
        item.card?.name ?? item.properties?.Name?.title?.[0]?.plain_text;
      if (!title) continue;
      await createTask({
        workspaceId: body.workspaceId, listId: body.listId, actorId: req.user.sub,
        fields: {
          title: String(title).slice(0, 500),
          description_text: String(item.description ?? item.notes ?? item.desc ?? item.fields?.description ?? ''),
          priority: 'normal',
          due_date: item.due_date ?? item.due ?? item.dueDate ?? null,
        },
      });
      imported += 1;
    }
    return { imported, provider: body.provider };
  });

  app.get('/export/csv', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { workspaceId, listId, download } = parse(z.object({
      workspaceId: z.string().uuid(), listId: z.string().uuid().optional(), download: z.literal('1').optional(),
    }), req.query);
    await requireLeadership(req.user.sub, workspaceId, true);
    await requireScopeAccess(req.user.sub, { workspaceId, listId }, 'view');
    const encode = (value: unknown) => {
      const text = String(value ?? '');
      const safe = /^[\t\r\n]|^\s*[=+\-@]/.test(text) ? "'" + text : text;
      return '"' + safe.replace(/"/g, '""') + '"';
    };
    const options = { workspaceId, viewerId: req.user.sub, listId, includeSubtasks: true, showClosed: true, includeArchived: true, limit: 500 };
    const initial = await listTasks(options);
    async function* rows() {
      yield 'id,title,status,priority,assignees,due_date,points,estimate_minutes,tags\r\n';
      let batch = initial;
      for (let offset = 0; batch.length; offset += options.limit) {
        for (const task of batch) {
          yield [task.custom_id, task.title, task.status_name, task.priority, task.assignees.map((a: any) => a.name).join('; '),
            task.due_date, task.sprint_points, task.time_estimate, task.tags.map((tag: any) => tag.name).join('; ')].map(encode).join(',') + '\r\n';
        }
        if (batch.length < options.limit) break;
        batch = await listTasks({ ...options, offset: offset + options.limit });
      }
    }
    const filename = 'ynk-export.csv';
    if (download) return reply.type('text/csv; charset=utf-8').header('Content-Disposition', `attachment; filename="${filename}"`).send(Readable.from(rows()));
    const chunks: string[] = [];
    for await (const row of rows()) chunks.push(row);
    return { filename, content: chunks.join(''), mime: 'text/csv' };
  });

  // ── Universal search (Cmd+K) ──────────────────────────────────────────────
  app.get('/search', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId, q: term } = req.query as { workspaceId: string; q: string };
    const { role, features } = await requireWorkspaceAccess(req.user.sub, workspaceId, 'view');
    if (!term?.trim()) return { tasks: [], docs: [], people: [], channels: [] };
    const spaces = await visibleSpaceIds(req.user.sub, workspaceId);
    const like = `%${term}%`;
    const [tasks, docs, people, channels] = await Promise.all([
      features.tasks === false ? [] : q<{ id: number }>(
        `SELECT t.id, t.custom_id, t.title, t.due_date, t.status_id, s.name AS status_name, s.color AS status_color,
                l.name AS list_name, sp.name AS space_name
         FROM tasks t JOIN lists l ON l.id=t.primary_list_id JOIN spaces sp ON sp.id=l.space_id
         LEFT JOIN statuses s ON s.id=t.status_id
         WHERE t.workspace_id=$1 AND t.deleted_at IS NULL AND l.space_id = ANY($2::uuid[])
           AND (t.title ILIKE $3 OR t.custom_id ILIKE $3 OR t.description_text ILIKE $3)
         ORDER BY ts_rank(t.search, plainto_tsquery('simple',$4)) DESC, t.updated_at DESC LIMIT 12`,
        [workspaceId, spaces, like, term],
      ),
      role === 'guest' || features.docs === false ? [] : q(
        `SELECT id, title, icon, verified, updated_at FROM docs
         WHERE workspace_id=$1 AND deleted_at IS NULL AND (title ILIKE $2 OR content_text ILIKE $2)
           AND (space_id IS NULL OR space_id=ANY($3::uuid[]))
         ORDER BY updated_at DESC LIMIT 8`,
        [workspaceId, like, spaces],
      ),
      (role === 'owner' || role === 'admin') ? q(
        `SELECT u.id, u.name, u.email, u.avatar_url FROM users u
         JOIN workspace_members m ON m.user_id=u.id
         WHERE m.workspace_id=$1 AND m.status='active' AND u.deleted_at IS NULL AND (u.name ILIKE $2 OR u.email ILIKE $2) LIMIT 6`,
        [workspaceId, like],
      ) : [],
      role === 'guest' || features.chat === false ? [] : q(
        `SELECT c.id, c.name, c.kind FROM channels c WHERE c.workspace_id=$1 AND c.name ILIKE $2
           AND ((NOT c.is_private AND c.kind NOT IN ('dm','group_dm')) OR EXISTS
             (SELECT 1 FROM channel_members m WHERE m.channel_id=c.id AND m.user_id=$3)) LIMIT 6`,
        [workspaceId, like, req.user.sub],
      ),
    ]);
    const visibleTasks = await Promise.all(tasks.map(async (task) => {
      try {
        await requireTaskAccess(req.user.sub, Number(task.id), 'view');
        return task;
      } catch (error) {
        if ([403, 404].includes((error as { statusCode?: number }).statusCode ?? 0)) return null;
        throw error;
      }
    }));
    return { tasks: visibleTasks.filter(Boolean), docs, people, channels };
  });

  // ── Share links ───────────────────────────────────────────────────────────
  app.post('/share', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({
        workspaceId: z.string().uuid(),
        entityType: z.enum(['doc', 'task', 'whiteboard', 'form']),
        entityId: z.string(),
        permission: z.enum(['view', 'comment', 'edit']).optional(),
        expiresInDays: z.number().max(365).optional(),
      }),
      req.body,
    );
    await requireWorkspaceAccess(req.user.sub, body.workspaceId, 'edit');
    if (body.entityType === 'task') {
      const { task } = await requireTaskAccess(req.user.sub, Number(body.entityId), 'edit');
      if (task.workspace_id !== body.workspaceId) throw notFound('Task not found');
    } else if (body.entityType === 'doc') {
      const { doc } = await requireDocAccess(req.user.sub, body.entityId, 'edit');
      if (doc.workspace_id !== body.workspaceId) throw notFound('Document not found');
    } else if (body.entityType === 'whiteboard') {
      const board = await one<any>('SELECT workspace_id FROM whiteboards WHERE id::text=$1', [body.entityId]);
      if (!board || board.workspace_id !== body.workspaceId) throw notFound('Whiteboard not found');
    } else {
      const form = await one<any>('SELECT workspace_id FROM forms WHERE id::text=$1', [body.entityId]);
      if (!form || form.workspace_id !== body.workspaceId) throw notFound('Form not found');
    }
    const token = crypto.randomBytes(24).toString('base64url');
    const row = await one<any>(
      `INSERT INTO share_links (workspace_id, entity_type, entity_id, token, permission, expires_at, created_by)
       VALUES ($1,$2,$3,$4,$5,now() + ($6 || ' days')::interval,$7) RETURNING *`,
      [body.workspaceId, body.entityType, body.entityId, token, body.permission ?? 'view', body.expiresInDays ?? 30, req.user.sub],
    );
    return { ...row, url: `/share/${token}` };
  });

  app.get('/share/:token', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req) => {
    const { token } = req.params as { token: string };
    const link = await one<any>(
      `SELECT * FROM share_links WHERE token=$1 AND (expires_at IS NULL OR expires_at > now())`, [token],
    );
    if (!link) throw notFound('Share link expired or invalid');
    if (link.entity_type === 'doc') {
      const doc = await one<any>('SELECT title, icon, content_text, updated_at FROM docs WHERE id=$1', [link.entity_id]);
      return { permission: link.permission, doc };
    }
    if (link.entity_type === 'task') {
      return { permission: link.permission, task: await fetchTask(Number(link.entity_id)) };
    }
    const board = await one<any>('SELECT title, scene FROM whiteboards WHERE id=$1', [link.entity_id]);
    return { permission: link.permission, board };
  });

  // ── Trash ─────────────────────────────────────────────────────────────────
  app.get('/trash', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId } = req.query as { workspaceId: string };
    await requireWorkspaceAccess(req.user.sub, workspaceId, 'view');
    const [tasks, docs, lists] = await Promise.all([
      q(`SELECT id, title, deleted_at FROM tasks WHERE workspace_id=$1 AND deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 100`, [workspaceId]),
      q(`SELECT id, title, deleted_at FROM docs WHERE workspace_id=$1 AND deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 100`, [workspaceId]),
      q(`SELECT id, name AS title, deleted_at FROM lists WHERE workspace_id=$1 AND deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 100`, [workspaceId]),
    ]);
    return { tasks, docs, lists };
  });

  app.post('/trash/restore', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({
        workspaceId: z.string().uuid(),
        entityType: z.enum(['task', 'doc', 'list']),
        entityId: z.string(),
      }),
      req.body,
    );
    await requireWorkspaceAccess(req.user.sub, body.workspaceId, 'edit');
    const table = body.entityType === 'task' ? 'tasks' : body.entityType === 'doc' ? 'docs' : 'lists';
    const restored = await q(
      `UPDATE ${table} SET deleted_at=NULL WHERE id::text=$1 AND workspace_id=$2 AND deleted_at IS NOT NULL RETURNING id`,
      [body.entityId, body.workspaceId],
    );
    if (!restored.length) throw notFound('Item not found in this workspace\'s trash');
    await logActivity({
      workspaceId: body.workspaceId, entityType: body.entityType, entityId: body.entityId,
      actorId: req.user.sub, verb: `${body.entityType}.restored`,
    });
    return { ok: true };
  });

  // ── GraphQL ───────────────────────────────────────────────────────────────
  const schema = buildSchema(`
    type User { id: ID!, name: String!, email: String!, avatarUrl: String }
    type Status { id: ID!, name: String!, color: String!, bucket: String! }
    type Task {
      id: ID!, customId: String, title: String!, priority: String!, taskType: String!
      dueDate: String, startDate: String, timeEstimate: Int, sprintPoints: Float
      completed: Boolean!, status: Status, assignees: [User!]!
      subtaskCount: Int!, timeTracked: Int!
    }
    type List { id: ID!, name: String!, taskCount: Int! }
    type Space { id: ID!, name: String!, key: String!, lists: [List!]! }
    type Workspace { id: ID!, name: String!, slug: String!, spaces: [Space!]!, tasks(limit: Int): [Task!]! }
    type Query {
      me: User
      workspace(slug: String): Workspace
      task(id: ID!): Task
      search(term: String!): [Task!]!
    }
    type Mutation {
      updateTaskStatus(id: ID!, statusId: ID!): Task
      createTask(listId: ID!, title: String!): Task
    }
  `);

  const root = {
    me: async (_args: any, ctx: any) => {
      const u = await one<any>('SELECT id,name,email,avatar_url FROM users WHERE id=$1', [ctx.user.sub]);
      return u ? { ...u, avatarUrl: u.avatar_url } : null;
    },
    workspace: async (args: any, ctx: any) => {
      const ws = await one<any>(
        `SELECT w.* FROM workspaces w JOIN workspace_members m ON m.workspace_id=w.id
         WHERE m.user_id=$1 AND m.status='active' AND ($2::text IS NULL OR w.slug=$2) ORDER BY w.created_at LIMIT 1`,
        [ctx.user.sub, args.slug ?? null],
      );
      if (!ws) return null;
      await requireWorkspaceAccess(ctx.user.sub, ws.id, 'view');
      // Private spaces are hidden from people who are not in them.
      const visible = await visibleSpaceIds(ctx.user.sub, ws.id);
      const spaces = await q<any>('SELECT id,name,key FROM spaces WHERE workspace_id=$1 AND deleted_at IS NULL AND id = ANY($2::uuid[])', [ws.id, visible]);
      return {
        id: ws.id, name: ws.name, slug: ws.slug,
        spaces: await Promise.all(spaces.map(async (s) => ({
          ...s,
          lists: await q(
            `SELECT l.id, l.name, (SELECT count(*) FROM tasks t WHERE t.primary_list_id=l.id AND t.deleted_at IS NULL) AS "taskCount"
             FROM lists l WHERE l.space_id=$1 AND l.deleted_at IS NULL`, [s.id],
          ),
        }))),
        tasks: async (a: any) => {
          const rows = await listTasks({ workspaceId: ws.id, viewerId: ctx.user.sub, includeSubtasks: true, limit: Math.min(Math.max(Number(a.limit ?? 100), 1), 500) });
          return rows.filter((t: any) => visible.includes(t.space_id)).map(shapeTask);
        },
      };
    },
    task: async (args: any, ctx: any) => {
      await requireTaskAccess(ctx.user.sub, Number(args.id), 'view');
      const t = await fetchTask(Number(args.id));
      return t ? shapeTask(t) : null;
    },
    search: async (args: any, ctx: any) => {
      const ws = await one<any>(
        `SELECT workspace_id FROM workspace_members WHERE user_id=$1 AND status='active' ORDER BY (role='owner') DESC LIMIT 1`, [ctx.user.sub],
      );
      if (!ws) return [];
      const visible = await visibleSpaceIds(ctx.user.sub, ws.workspace_id);
      const rows = await listTasks({ workspaceId: ws.workspace_id, viewerId: ctx.user.sub, search: String(args.term).slice(0, 200), limit: 50 });
      return rows.filter((t: any) => visible.includes(t.space_id)).slice(0, 20).map(shapeTask);
    },
    updateTaskStatus: async (args: any, ctx: any) => {
      const { task: t } = await requireTaskAccess(ctx.user.sub, Number(args.id), 'edit');
      await applyTaskPatch({ taskId: Number(args.id), workspaceId: t.workspace_id, actorId: ctx.user.sub, patch: { status_id: args.statusId } });
      return shapeTask(await fetchTask(Number(args.id)));
    },
    createTask: async (args: any, ctx: any) => {
      const list = await one<any>('SELECT workspace_id, space_id FROM lists WHERE id=$1', [args.listId]);
      if (!list) return null;
      await requireScopeAccess(ctx.user.sub, { workspaceId: list.workspace_id, listId: args.listId, spaceId: list.space_id }, 'edit');
      if (String(args.title).length > 500) throw badRequest('Title is too long');
      const task = await createTask({
        workspaceId: list.workspace_id, listId: args.listId, actorId: ctx.user.sub,
        fields: { title: args.title },
      });
      return shapeTask(task);
    },
  };

  function shapeTask(t: any) {
    return {
      id: String(t.id), customId: t.custom_id, title: t.title, priority: t.priority,
      taskType: t.task_type, dueDate: t.due_date, startDate: t.start_date,
      timeEstimate: t.time_estimate, sprintPoints: t.sprint_points,
      completed: Boolean(t.completed_at),
      status: t.status_id ? { id: t.status_id, name: t.status_name, color: t.status_color, bucket: t.status_bucket } : null,
      assignees: (t.assignees ?? []).map((a: any) => ({
        id: a.user_id ?? a.userId, name: a.name ?? '', email: a.email ?? '', avatarUrl: a.avatar_url ?? a.avatarUrl ?? null,
      })),
      subtaskCount: Number(t.subtask_count ?? t.subtasks?.length ?? 0),
      timeTracked: Number(t.time_tracked ?? t.timeTracked ?? 0),
    };
  }

  app.post('/graphql', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } }, preHandler: [app.authenticate] }, async (req) => {
    const body = parse(z.object({ query: z.string(), variables: z.record(z.any()).optional(), operationName: z.string().optional() }), req.body);
    // Reject abusive queries before executing anything.
    if (body.query.length > 20_000) throw badRequest('Query too large');
    let doc;
    try { doc = parseGql(body.query); } catch (err) { return { errors: [{ message: (err as Error).message }] }; }
    const depthOf = (node: any, d = 0): number => {
      if (!node?.selectionSet) return d;
      return Math.max(...node.selectionSet.selections.map((sel: any) =>
        sel.kind === Kind.FIELD ? depthOf(sel, d + 1) : depthOf(sel, d)), d);
    };
    let fieldCount = 0;
    const countFields = (node: any): void => {
      for (const sel of node?.selectionSet?.selections ?? []) {
        if (sel.kind === Kind.FIELD) fieldCount += 1;
        countFields(sel);
      }
    };
    for (const def of doc.definitions) {
      if (def.kind === Kind.OPERATION_DEFINITION || def.kind === Kind.FRAGMENT_DEFINITION) {
        if (depthOf(def) > 7) throw badRequest('Query is nested too deeply');
        countFields(def);
      }
    }
    if (fieldCount > 150) throw badRequest('Query asks for too many fields');
    const rules = process.env.NODE_ENV === 'production' ? [...specifiedRules, NoSchemaIntrospectionCustomRule] : specifiedRules;
    const problems = validate(schema, doc, rules);
    if (problems.length) return { errors: problems.map((e) => ({ message: e.message })) };
    const result = await graphql({
      schema, source: body.query, rootValue: root,
      variableValues: body.variables ?? {},
      operationName: body.operationName,
      contextValue: { user: req.user },
    });
    return result;
  });
}
