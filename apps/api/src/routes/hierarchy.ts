import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { one, q, tx } from '../db';
import { badRequest, forbidden, notFound, parse, uuidParam } from '../lib/http';
import { currentWorkspace, requireCompanyAdmin, requireScopeAccess, requireWorkspaceAccess } from '../lib/permissions';
import { logActivity } from '../lib/activity';
import { provisionWorkspace } from '../bootstrap';
import { getIo } from '../realtime/bus';
import { disconnectCollaborator } from '../realtime/yjs';

const scopeEnum = z.enum(['workspace', 'space', 'folder', 'list']);

export default async function hierarchyRoutes(app: FastifyInstance) {
  // ── Workspaces ────────────────────────────────────────────────────────────
  app.get('/workspaces', { preHandler: [app.authenticate] }, async (req) => {
    return q(
      `SELECT w.id, w.name, w.slug, w.logo_url, w.accent_color, w.owner_id, w.settings,
              w.storage_quota_bytes, w.storage_used_bytes, m.role,
              (SELECT count(*) FROM workspace_members wm2 WHERE wm2.workspace_id=w.id) AS member_count
       FROM workspaces w JOIN workspace_members m ON m.workspace_id=w.id
       WHERE m.user_id=$1 AND m.status='active' AND w.deleted_at IS NULL ORDER BY w.created_at`, [req.user.sub],
    );
  });

  app.post('/workspaces', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(z.object({ name: z.string().trim().min(1).max(120), icon: z.string().optional() }), req.body);
    return provisionWorkspace({ ownerId: req.user.sub, name: body.name });
  });

  app.get('/workspaces/current', { preHandler: [app.authenticate] }, async (req) => {
    const ws = await currentWorkspace(req.user.sub, (req.headers['x-ynk-workspace'] as string) || undefined);
    const settings = await one<any>('SELECT * FROM workspaces WHERE id=$1', [ws.id]);
    const access = await requireWorkspaceAccess(req.user.sub, ws.id);
    return { ...settings, role: ws.role, roleKey: access.roleKey, features: access.features };
  });

  app.patch('/workspaces/:workspaceId', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId } = req.params as { workspaceId: string };
    await requireCompanyAdmin(req.user.sub, workspaceId);
    const body = parse(
      z.object({
        name: z.string().optional(), logoUrl: z.string().nullable().optional(),
        accentColor: z.string().optional(), settings: z.record(z.any()).optional(),
        storageQuotaBytes: z.number().optional(),
      }),
      req.body,
    );
    const sets: string[] = [];
    const values: unknown[] = [];
    if (body.name) { values.push(body.name); sets.push(`name=$${values.length}`); }
    if (body.logoUrl !== undefined) { values.push(body.logoUrl); sets.push(`logo_url=$${values.length}`); }
    if (body.accentColor) { values.push(body.accentColor); sets.push(`accent_color=$${values.length}`); }
    if (body.settings) { values.push(JSON.stringify(body.settings)); sets.push(`settings=$${values.length}::jsonb`); }
    if (body.storageQuotaBytes) { values.push(body.storageQuotaBytes); sets.push(`storage_quota_bytes=$${values.length}`); }
    if (sets.length) {
      values.push(workspaceId);
      await q(`UPDATE workspaces SET ${sets.join(', ')} WHERE id=$${values.length}`, values);
    }
    return one('SELECT * FROM workspaces WHERE id=$1', [workspaceId]);
  });

  // ── Sidebar tree (spaces → folders → lists + counts) ──────────────────────
  app.get('/workspaces/:workspaceId/tree', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId } = req.params as { workspaceId: string };
    const { role, features } = await requireWorkspaceAccess(req.user.sub, workspaceId, 'view');
    const spaces = await q<any>(
      `SELECT s.*, sm.perm AS space_perm,
              (SELECT count(*) FROM lists l WHERE l.space_id=s.id AND l.deleted_at IS NULL) AS list_count
       FROM spaces s LEFT JOIN space_members sm ON sm.space_id=s.id AND sm.user_id=$2
       WHERE s.workspace_id=$1 AND s.deleted_at IS NULL
         AND ((s.privacy='public' AND $3::boolean) OR sm.user_id IS NOT NULL
              OR EXISTS (SELECT 1 FROM workspace_members wm WHERE wm.workspace_id=$1 AND wm.user_id=$2 AND wm.role IN ('owner','admin')))
       ORDER BY s.position, s.name`,
      [workspaceId, req.user.sub, role !== 'guest'],
    );
    const folders = await q<any>(
      `SELECT id, space_id, parent_folder_id, name, icon, color, privacy, position, path::text AS path
       FROM folders WHERE workspace_id=$1 AND deleted_at IS NULL ORDER BY position, name`,
      [workspaceId],
    );
    const lists = await q<any>(
      `SELECT l.id, l.space_id, l.folder_id, l.name, l.icon, l.color, l.privacy, l.position,
              l.status_scope, l.settings,
              (SELECT count(*) FROM tasks t WHERE t.primary_list_id=l.id AND t.deleted_at IS NULL
                 AND t.completed_at IS NULL) AS open_tasks,
              (SELECT count(*) FROM tasks t WHERE t.primary_list_id=l.id AND t.deleted_at IS NULL) AS total_tasks,
              (SELECT coalesce(json_agg(json_build_object(
                 'id', s.id, 'name', s.name, 'color', s.color, 'bucket', s.bucket, 'position', s.position
               ) ORDER BY s.position), '[]'::json)
               FROM statuses s WHERE s.workspace_id=$1
                 AND ((s.scope_type='list' AND s.scope_id=l.id)
                   OR (s.scope_type='folder' AND s.scope_id=l.folder_id)
                   OR (s.scope_type='space' AND s.scope_id=l.space_id))) AS statuses
       FROM lists l WHERE l.workspace_id=$1 AND l.deleted_at IS NULL
         AND (l.privacy IS NULL OR l.privacy='public'
              OR EXISTS (SELECT 1 FROM space_members sm WHERE sm.space_id=l.space_id AND sm.user_id=$2))
       ORDER BY l.position, l.name`,
      [workspaceId, req.user.sub],
    );
    const docs = role === 'guest' || features.docs === false ? [] : await q(
      `SELECT id, parent_doc_id, title, icon, verified, is_wiki, updated_at
       FROM docs WHERE workspace_id=$1 AND deleted_at IS NULL AND (space_id IS NULL OR space_id=ANY($2::uuid[])) ORDER BY title`,
      [workspaceId, spaces.map((space) => space.id)],
    );
    const channels = role === 'guest' || features.chat === false ? [] : await q(
      `SELECT c.id, c.name, c.kind, c.is_private, c.space_id
       FROM channels c
       WHERE c.workspace_id=$1 AND ((NOT c.is_private AND c.kind NOT IN ('dm','group_dm')) OR EXISTS (
         SELECT 1 FROM channel_members cm WHERE cm.channel_id=c.id AND cm.user_id=$2))`,
      [workspaceId, req.user.sub],
    );
    return {
      spaces: spaces.map((s) => ({
        ...s,
        folders: folders.filter((f) => f.space_id === s.id),
        lists: lists.filter((l) => l.space_id === s.id),
      })),
      docs,
      channels,
    };
  });

  // ── Spaces ────────────────────────────────────────────────────────────────
  app.post('/spaces', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({
        workspaceId: z.string().uuid(), name: z.string().min(1), key: z.string().min(1).max(12),
        icon: z.string().optional(), color: z.string().optional(),
        privacy: z.enum(['public', 'private']).optional(),
        settings: z.record(z.any()).optional(),
      }),
      req.body,
    );
    await requireCompanyAdmin(req.user.sub, body.workspaceId);
    const space = await one<any>(
      `INSERT INTO spaces (workspace_id, name, key, icon, color, privacy, settings, created_by)
       VALUES ($1,$2,upper($3),$4,$5,$6,$7,$8) RETURNING *`,
      [
        body.workspaceId, body.name, body.key, body.icon ?? 'layers',
        body.color ?? '#0a6a65', body.privacy ?? 'public', JSON.stringify(body.settings ?? {}),
        req.user.sub,
      ],
    );
    await q(
      `INSERT INTO statuses (workspace_id, scope_type, scope_id, name, color, bucket, position, is_default)
       VALUES ($1,'space',$2,'Backlog','#94a3b8','not_started',0,true),
              ($1,'space',$2,'To Do','#60a5fa','not_started',1,false),
              ($1,'space',$2,'In Progress','#f59e0b','active',2,false),
              ($1,'space',$2,'In Review','#16877f','active',3,false),
              ($1,'space',$2,'Complete','#22c55e','done',4,false),
              ($1,'space',$2,'Closed','#475569','closed',5,false)`,
      [body.workspaceId, space!.id],
    );
    await logActivity({
      workspaceId: body.workspaceId, entityType: 'space', entityId: space!.id,
      actorId: req.user.sub, verb: 'space.created', newValue: { name: body.name },
    });
    return space;
  });

  app.patch('/spaces/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const space = await one<any>('SELECT * FROM spaces WHERE id=$1 AND deleted_at IS NULL', [id]);
    if (!space) throw notFound('Space not found');
    await requireCompanyAdmin(req.user.sub, space.workspace_id);
    const body = parse(
      z.object({
        name: z.string().optional(), icon: z.string().optional(), color: z.string().optional(),
        privacy: z.enum(['public', 'private']).optional(), description: z.string().optional(),
        settings: z.record(z.any()).optional(), archived: z.boolean().optional(),
        position: z.number().optional(),
      }),
      req.body,
    );
    const map: Record<string, string> = {
      name: 'name', icon: 'icon', color: 'color', privacy: 'privacy',
      description: 'description', position: 'position',
    };
    const sets: string[] = [];
    const values: unknown[] = [];
    for (const [key, col] of Object.entries(map)) {
      if ((body as any)[key] !== undefined) {
        values.push((body as any)[key]);
        sets.push(`${col}=$${values.length}`);
      }
    }
    if (body.settings) { values.push(JSON.stringify(body.settings)); sets.push(`settings=$${values.length}::jsonb`); }
    if (body.archived !== undefined) {
      sets.push(body.archived ? 'archived_at=now()' : 'archived_at=NULL');
    }
    if (sets.length) {
      values.push(id);
      await q(`UPDATE spaces SET ${sets.join(', ')} WHERE id=$${values.length}`, values);
    }
    return one('SELECT * FROM spaces WHERE id=$1', [id]);
  });

  app.delete('/spaces/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const space = await one<any>('SELECT workspace_id FROM spaces WHERE id=$1', [id]);
    if (!space) throw notFound('Space not found');
    await requireCompanyAdmin(req.user.sub, space.workspace_id);
    await q('UPDATE spaces SET deleted_at=now() WHERE id=$1', [id]);
    return { ok: true };
  });

  // ── Folders ───────────────────────────────────────────────────────────────
  app.post('/folders', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({
        workspaceId: z.string().uuid(), spaceId: z.string().uuid(),
        parentFolderId: z.string().uuid().nullable().optional(),
        name: z.string().min(1), icon: z.string().optional(), color: z.string().optional(),
      }),
      req.body,
    );
    await requireScopeAccess(req.user.sub, { workspaceId: body.workspaceId, spaceId: body.spaceId, folderId: body.parentFolderId ?? null }, 'edit');
    const folder = await one<any>(
      `INSERT INTO folders (workspace_id, space_id, parent_folder_id, name, icon, color, path, created_by)
       VALUES ($1,$2,$3,$4,$5,$6, ''::ltree, $7) RETURNING *`,
      [body.workspaceId, body.spaceId, body.parentFolderId ?? null, body.name, body.icon ?? null, body.color ?? null, req.user.sub],
    );
    return folder;
  });

  app.patch('/folders/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const folder = await one<any>('SELECT * FROM folders WHERE id=$1 AND deleted_at IS NULL', [id]);
    if (!folder) throw notFound('Folder not found');
    await requireScopeAccess(req.user.sub, { workspaceId: folder.workspace_id, spaceId: folder.space_id, folderId: id }, 'edit');
    const body = parse(
      z.object({
        name: z.string().optional(), icon: z.string().optional(), color: z.string().optional(),
        parentFolderId: z.string().uuid().nullable().optional(), position: z.number().optional(),
      }),
      req.body,
    );
    if (body.name) await q('UPDATE folders SET name=$1 WHERE id=$2', [body.name, id]);
    if (body.icon !== undefined) await q('UPDATE folders SET icon=$1 WHERE id=$2', [body.icon, id]);
    if (body.color !== undefined) await q('UPDATE folders SET color=$1 WHERE id=$2', [body.color, id]);
    if (body.parentFolderId !== undefined) {
      if (body.parentFolderId === id) throw badRequest('A folder cannot be its own parent');
      if (body.parentFolderId) {
        const parent = await one<any>('SELECT 1 AS ok FROM folders WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NULL', [body.parentFolderId, folder.workspace_id]);
        if (!parent) throw notFound('Parent folder not found');
      }
      await q('UPDATE folders SET parent_folder_id=$1 WHERE id=$2', [body.parentFolderId, id]);
    }
    if (body.position !== undefined) await q('UPDATE folders SET position=$1 WHERE id=$2', [body.position, id]);
    return one('SELECT * FROM folders WHERE id=$1', [id]);
  });

  app.delete('/folders/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const folder = await one<any>('SELECT * FROM folders WHERE id=$1', [id]);
    if (!folder) throw notFound('Folder not found');
    await requireScopeAccess(req.user.sub, { workspaceId: folder.workspace_id, spaceId: folder.space_id, folderId: id }, 'edit');
    await q('UPDATE folders SET deleted_at=now() WHERE id=$1', [id]);
    return { ok: true };
  });

  // ── Lists ─────────────────────────────────────────────────────────────────
  app.post('/lists', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({
        workspaceId: z.string().uuid(), spaceId: z.string().uuid(),
        folderId: z.string().uuid().nullable().optional(),
        name: z.string().min(1), icon: z.string().optional(), color: z.string().optional(),
        statusScope: z.enum(['space', 'folder', 'list']).optional(),
      }),
      req.body,
    );
    await requireScopeAccess(req.user.sub, { workspaceId: body.workspaceId, spaceId: body.spaceId, folderId: body.folderId ?? null }, 'edit');
    const list = await one<any>(
      `INSERT INTO lists (workspace_id, space_id, folder_id, name, icon, color, status_scope, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [
        body.workspaceId, body.spaceId, body.folderId ?? null, body.name,
        body.icon ?? 'list', body.color ?? null, body.statusScope ?? 'space', req.user.sub,
      ],
    );
    await q(
      `INSERT INTO views (workspace_id, scope_type, scope_id, name, view_type, config, is_default, created_by)
       VALUES ($1,'list',$2,'List','list','{"group_by":"status"}'::jsonb,true,$3),
              ($1,'list',$2,'Board','board','{"group_by":"status"}'::jsonb,false,$3),
              ($1,'list',$2,'Calendar','calendar','{}'::jsonb,false,$3),
              ($1,'list',$2,'Gantt','gantt','{"critical_path":true}'::jsonb,false,$3),
              ($1,'list',$2,'Workload','workload','{"metric":"hours"}'::jsonb,false,$3)`,
      [body.workspaceId, list!.id, req.user.sub],
    );
    return list;
  });

  app.patch('/lists/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const list = await one<any>('SELECT * FROM lists WHERE id=$1 AND deleted_at IS NULL', [id]);
    if (!list) throw notFound('List not found');
    await requireScopeAccess(req.user.sub, { workspaceId: list.workspace_id, spaceId: list.space_id, listId: id }, 'edit');
    const body = parse(
      z.object({
        name: z.string().optional(), description: z.string().optional(), icon: z.string().optional(),
        color: z.string().optional(), folderId: z.string().uuid().nullable().optional(),
        position: z.number().optional(), settings: z.record(z.any()).optional(),
        archived: z.boolean().optional(), privacy: z.enum(['public', 'private']).nullable().optional(),
      }),
      req.body,
    );
    if (body.name !== undefined) await q('UPDATE lists SET name=$1 WHERE id=$2', [body.name, id]);
    if (body.description !== undefined) await q('UPDATE lists SET description=$1 WHERE id=$2', [body.description, id]);
    if (body.icon !== undefined) await q('UPDATE lists SET icon=$1 WHERE id=$2', [body.icon, id]);
    if (body.color !== undefined) await q('UPDATE lists SET color=$1 WHERE id=$2', [body.color, id]);
    if (body.folderId !== undefined) {
      if (body.folderId) {
        const parent = await one<any>('SELECT 1 AS ok FROM folders WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NULL', [body.folderId, list.workspace_id]);
        if (!parent) throw notFound('Folder not found');
      }
      await q('UPDATE lists SET folder_id=$1 WHERE id=$2', [body.folderId, id]);
    }
    if (body.position !== undefined) await q('UPDATE lists SET position=$1 WHERE id=$2', [body.position, id]);
    if (body.privacy !== undefined) await q('UPDATE lists SET privacy=$1 WHERE id=$2', [body.privacy, id]);
    if (body.settings) await q('UPDATE lists SET settings=$1::jsonb WHERE id=$2', [JSON.stringify(body.settings), id]);
    if (body.archived !== undefined) await q(`UPDATE lists SET archived_at=${body.archived ? 'now()' : 'NULL'} WHERE id=$1`, [id]);
    return one('SELECT * FROM lists WHERE id=$1', [id]);
  });

  app.delete('/lists/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const list = await one<any>('SELECT workspace_id, space_id FROM lists WHERE id=$1', [id]);
    if (!list) throw notFound('List not found');
    await requireScopeAccess(req.user.sub, { workspaceId: list.workspace_id, spaceId: list.space_id, listId: id }, 'edit');
    await q('UPDATE lists SET deleted_at=now() WHERE id=$1', [id]);
    return { ok: true };
  });

  // ── Statuses ──────────────────────────────────────────────────────────────
  /** Resolve a (scopeType, scopeId) pair to the workspace and ancestors it really lives in. */
  async function statusScope(scopeType: string, scopeId: string) {
    const id = uuidParam(scopeId, 'scopeId');
    if (scopeType === 'workspace') return { workspaceId: id };
    if (scopeType === 'space') {
      const r = await one<any>('SELECT workspace_id FROM spaces WHERE id=$1', [id]);
      if (!r) throw notFound();
      return { workspaceId: r.workspace_id as string, spaceId: id };
    }
    if (scopeType === 'folder') {
      const r = await one<any>('SELECT workspace_id, space_id FROM folders WHERE id=$1', [id]);
      if (!r) throw notFound();
      return { workspaceId: r.workspace_id as string, spaceId: r.space_id as string, folderId: id };
    }
    if (scopeType === 'list') {
      const r = await one<any>('SELECT workspace_id, space_id FROM lists WHERE id=$1', [id]);
      if (!r) throw notFound();
      return { workspaceId: r.workspace_id as string, spaceId: r.space_id as string, listId: id };
    }
    throw badRequest('Invalid scopeType');
  }

  app.get('/statuses', { preHandler: [app.authenticate] }, async (req) => {
    const { scopeType, scopeId } = req.query as { scopeType?: string; scopeId?: string };
    if (!scopeType || !scopeId) throw badRequest('scopeType and scopeId are required');
    const scope = await statusScope(scopeType, scopeId);
    await requireScopeAccess(req.user.sub, scope, 'view');
    return q('SELECT * FROM ynk_resolve_statuses($1::entity_scope,$2::uuid)', [scopeType, scopeId]);
  });

  app.post('/statuses', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({
        workspaceId: z.string().uuid(), scopeType: scopeEnum, scopeId: z.string().uuid(),
        name: z.string().min(1), color: z.string().optional(),
        bucket: z.enum(['not_started', 'active', 'done', 'closed']), position: z.number().optional(),
      }),
      req.body,
    );
    const scope = await statusScope(body.scopeType, body.scopeId);
    if (scope.workspaceId !== body.workspaceId) throw notFound();
    await requireScopeAccess(req.user.sub, scope, 'edit');
    return one(
      `INSERT INTO statuses (workspace_id, scope_type, scope_id, name, color, bucket, position)
       VALUES ($1,$2,$3,$4,$5,$6,coalesce($7,(SELECT coalesce(max(position),0)+1 FROM statuses WHERE scope_id=$3)))
       RETURNING *`,
      [body.workspaceId, body.scopeType, body.scopeId, body.name, body.color ?? '#94a3b8', body.bucket, body.position ?? null],
    );
  });

  app.patch('/statuses/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const status = await one<any>('SELECT * FROM statuses WHERE id=$1', [id]);
    if (!status) throw notFound('Status not found');
    await requireWorkspaceAccess(req.user.sub, status.workspace_id, 'edit');
    const body = parse(
      z.object({
        name: z.string().optional(), color: z.string().optional(),
        bucket: z.enum(['not_started', 'active', 'done', 'closed']).optional(),
        position: z.number().optional(),
      }),
      req.body,
    );
    if (body.name) await q('UPDATE statuses SET name=$1 WHERE id=$2', [body.name, id]);
    if (body.color) await q('UPDATE statuses SET color=$1 WHERE id=$2', [body.color, id]);
    if (body.bucket) await q('UPDATE statuses SET bucket=$1 WHERE id=$2', [body.bucket, id]);
    if (body.position !== undefined) await q('UPDATE statuses SET position=$1 WHERE id=$2', [body.position, id]);
    return one('SELECT * FROM statuses WHERE id=$1', [id]);
  });

  app.delete('/statuses/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const status = await one<any>('SELECT workspace_id FROM statuses WHERE id=$1', [id]);
    if (!status) throw notFound('Status not found');
    await requireWorkspaceAccess(req.user.sub, status.workspace_id, 'edit');
    await q('DELETE FROM statuses WHERE id=$1', [id]);
    return { ok: true };
  });

  // ── Tags ──────────────────────────────────────────────────────────────────
  app.get('/tags', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId } = req.query as { workspaceId: string };
    await requireWorkspaceAccess(req.user.sub, workspaceId, 'view');
    return q('SELECT * FROM tags WHERE workspace_id=$1 ORDER BY name', [workspaceId]);
  });

  app.post('/tags', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({ workspaceId: z.string().uuid(), name: z.string().min(1), color: z.string().optional() }),
      req.body,
    );
    await requireWorkspaceAccess(req.user.sub, body.workspaceId, 'edit');
    return one(
      `INSERT INTO tags (workspace_id, name, color) VALUES ($1,$2,$3)
       ON CONFLICT (workspace_id, name) DO UPDATE SET color=EXCLUDED.color RETURNING *`,
      [body.workspaceId, body.name, body.color ?? '#64748b'],
    );
  });

  // ── Members & roles ───────────────────────────────────────────────────────
  app.get('/members', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId } = req.query as { workspaceId: string };
    const { role } = await requireWorkspaceAccess(req.user.sub, workspaceId, 'edit');
    return q(
      `SELECT u.id, u.name, u.email, u.avatar_url, u.title, m.role, m.status, m.title AS member_title,
              m.capacity_hours_day, m.points_per_sprint, m.joined_at, m.custom_role_id,
              (SELECT r.id FROM custom_roles r WHERE r.workspace_id=m.workspace_id
                AND (r.id=m.custom_role_id OR (m.custom_role_id IS NULL AND r.builtin_key=m.role::text))) AS assigned_role_id
       FROM workspace_members m JOIN users u ON u.id=m.user_id
       WHERE m.workspace_id=$1 AND u.deleted_at IS NULL AND (m.status='active' OR $2::boolean)
       ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, u.name`,
      [workspaceId, role === 'owner' || role === 'admin'],
    );
  });

  app.patch('/members/:userId', { preHandler: [app.authenticate] }, async (req) => {
    const { userId } = req.params as { userId: string };
    const { workspaceId } = req.query as { workspaceId: string };
    const me = await requireWorkspaceAccess(req.user.sub, workspaceId, 'full');
    if (me.role !== 'owner' && me.role !== 'admin') throw forbidden('Company administrators only');
    const body = parse(
      z.object({
        role: z.enum(['admin', 'manager', 'member', 'guest']).optional(),
        status: z.enum(['active', 'invited', 'suspended']).optional(),
        customRoleId: z.string().uuid().nullable().optional(),
        capacityHoursDay: z.number().min(0).max(24).optional(),
        pointsPerSprint: z.number().min(0).optional(),
        title: z.string().optional(),
      }),
      req.body,
    );
    const target = await one<{ role: string }>(
      'SELECT role FROM workspace_members WHERE workspace_id=$1 AND user_id=$2', [workspaceId, userId],
    );
    if (!target) throw notFound('Member not found');
    if (userId === req.user.sub && (body.role || body.status || body.customRoleId !== undefined)) throw forbidden('You cannot change your own role or status');
    // Admins must not be able to demote, suspend or edit an owner (or fellow admins' roles).
    if (me.role !== 'owner' && (target.role === 'owner' || (target.role === 'admin' && (body.role || body.status || body.customRoleId !== undefined)))) {
      throw forbidden('Only a workspace owner can change an owner or an admin');
    }
    // Never leave a workspace without an active owner.
    if (target.role === 'owner' && (body.role || body.status || body.customRoleId !== undefined)) throw forbidden('The owner role and status are protected');
    if (body.customRoleId !== undefined || body.role) {
      const selector = body.customRoleId ?? body.role;
      if (!selector) throw badRequest('Select a company role');
      await q(`WITH changed AS (
          UPDATE workspace_members m SET role=(CASE WHEN r.builtin_key IN ('admin','manager','guest') THEN r.builtin_key ELSE 'member' END)::workspace_role,
            custom_role_id=r.id FROM custom_roles r
          WHERE m.workspace_id=$2 AND m.user_id=$3 AND m.role=$4::workspace_role AND r.workspace_id=m.workspace_id
            AND (r.id::text=$1 OR r.builtin_key=$1) RETURNING m.user_id,r.name
        ) INSERT INTO audit_logs (workspace_id, actor_id, action, entity_type, entity_id, before, after)
          SELECT $2,$5,'member.role_changed','member',user_id::text,jsonb_build_object('role',$4::workspace_role::text),jsonb_build_object('role',name)
          FROM changed RETURNING id`, [selector, workspaceId, userId, target.role, req.user.sub]).then(rows => {
        if (!rows.length) throw badRequest('Select an existing company role');
      });
    }
    if (body.status) await q('UPDATE workspace_members SET status=$1 WHERE workspace_id=$2 AND user_id=$3', [body.status, workspaceId, userId]);
    if (body.capacityHoursDay !== undefined) await q('UPDATE workspace_members SET capacity_hours_day=$1 WHERE workspace_id=$2 AND user_id=$3', [body.capacityHoursDay, workspaceId, userId]);
    if (body.pointsPerSprint !== undefined) await q('UPDATE workspace_members SET points_per_sprint=$1 WHERE workspace_id=$2 AND user_id=$3', [body.pointsPerSprint, workspaceId, userId]);
    if (body.title !== undefined) await q('UPDATE workspace_members SET title=$1 WHERE workspace_id=$2 AND user_id=$3', [body.title, workspaceId, userId]);
    if (body.status && body.status !== 'active') {
      getIo()?.in(`user:${userId}`).disconnectSockets(true);
      disconnectCollaborator(userId);
    }
    return { ok: true };
  });

  app.post('/members/invite', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({
        workspaceId: z.string().uuid(), email: z.string().trim().email(), role: z.string().min(1),
        name: z.string().optional(),
      }),
      req.body,
    );
    const inviterRole = (await requireWorkspaceAccess(req.user.sub, body.workspaceId, 'full')).role;
    if (inviterRole !== 'owner' && inviterRole !== 'admin') throw forbidden('Company administrators only');
    const existing = await one<any>('SELECT id FROM users WHERE email=$1 AND deleted_at IS NULL', [body.email.toLowerCase()]);
    if (!existing) throw badRequest('No YNK account with that email yet. Ask them to register first.');
    const invited = await one(
      `INSERT INTO workspace_members (workspace_id, user_id, role, status, custom_role_id)
       SELECT $1,$2,(CASE WHEN r.builtin_key IN ('admin','manager','guest') THEN r.builtin_key ELSE 'member' END)::workspace_role,'invited',r.id
       FROM custom_roles r WHERE r.workspace_id=$1 AND (r.id::text=$3 OR r.builtin_key=$3)
       ON CONFLICT (workspace_id, user_id) DO NOTHING RETURNING user_id`,
      [body.workspaceId, existing.id, body.role],
    );
    if (!invited) throw badRequest('Choose an existing role and a user without a membership or invitation');
    await q(`INSERT INTO audit_logs (workspace_id, actor_id, action, entity_type, entity_id, after)
      VALUES ($1,$2,'member.invited','member',$3,jsonb_build_object('role',$4::text))`,
    [body.workspaceId, req.user.sub, existing.id, body.role]);
    return { ok: true };
  });

  app.get('/workspace-invitations', { preHandler: [app.authenticate] }, async (req) => q(
    `SELECT w.id, w.name, m.role FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id
     WHERE m.user_id=$1 AND m.status='invited' AND w.deleted_at IS NULL ORDER BY w.name`,
    [req.user.sub],
  ));

  app.post('/workspace-invitations/:id/accept', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const accepted = await one(
      `UPDATE workspace_members m SET status='active' FROM workspaces w
       WHERE m.workspace_id=w.id AND w.deleted_at IS NULL AND m.workspace_id=$1
         AND m.user_id=$2 AND m.status='invited' RETURNING m.workspace_id`,
      [id, req.user.sub],
    );
    if (!accepted) throw notFound('Invitation not found');
    return { id };
  });

  app.delete('/members/:userId', { preHandler: [app.authenticate] }, async (req) => {
    const userId = uuidParam((req.params as any).userId);
    const workspaceId = uuidParam((req.query as any).workspaceId);
    if (userId === req.user.sub) throw forbidden('You cannot remove your own membership');
    await tx(async (client) => {
      const { rows: [removed] } = await client.query(
        `DELETE FROM workspace_members target USING workspace_members actor
         WHERE target.workspace_id=$1 AND target.user_id=$2 AND target.role<>'owner'
           AND actor.workspace_id=$1 AND actor.user_id=$3 AND actor.status='active'
           AND (actor.role='owner' OR (actor.role='admin' AND target.role<>'admin'))
         RETURNING target.user_id`,
        [workspaceId, userId, req.user.sub],
      );
      if (!removed) throw forbidden('This membership cannot be removed');
      await client.query('DELETE FROM space_members m USING spaces s WHERE m.space_id=s.id AND s.workspace_id=$1 AND m.user_id=$2', [workspaceId, userId]);
      await client.query('DELETE FROM channel_members m USING channels c WHERE m.channel_id=c.id AND c.workspace_id=$1 AND m.user_id=$2', [workspaceId, userId]);
      await client.query('DELETE FROM task_assignees a USING tasks t WHERE a.task_id=t.id AND t.workspace_id=$1 AND a.user_id=$2', [workspaceId, userId]);
      await client.query(`INSERT INTO audit_logs (workspace_id, actor_id, action, entity_type, entity_id)
        VALUES ($1,$2,'member.removed','member',$3)`, [workspaceId, req.user.sub, userId]);
    });
    getIo()?.in(`user:${userId}`).disconnectSockets(true);
    disconnectCollaborator(userId);
    return { ok: true };
  });

  app.post('/space-members', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({
        spaceId: z.string().uuid(), userId: z.string().uuid(),
        perm: z.enum(['view', 'comment', 'edit', 'full']),
      }),
      req.body,
    );
    const space = await one<any>('SELECT workspace_id FROM spaces WHERE id=$1', [body.spaceId]);
    if (!space) throw notFound('Space not found');
    await requireCompanyAdmin(req.user.sub, space.workspace_id);
    await q(
      `INSERT INTO space_members (space_id, user_id, perm) VALUES ($1,$2,$3)
       ON CONFLICT (space_id, user_id) DO UPDATE SET perm=EXCLUDED.perm`,
      [body.spaceId, body.userId, body.perm],
    );
    return { ok: true };
  });

  app.get('/custom-roles', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId } = req.query as { workspaceId: string };
    await requireWorkspaceAccess(req.user.sub, workspaceId, 'full');
    return q('SELECT * FROM custom_roles WHERE workspace_id=$1 ORDER BY name', [workspaceId]);
  });

  const featureFlags = z.object({
    tasks: z.boolean().optional(), docs: z.boolean().optional(), chat: z.boolean().optional(),
    whiteboard: z.boolean().optional(), goals: z.boolean().optional(), time: z.boolean().optional(),
    ai: z.boolean().optional(), dashboard: z.boolean().optional(),
  }).strict();

  app.post('/custom-roles', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({
        workspaceId: z.string().uuid(), name: z.string().trim().min(1).max(80),
        description: z.string().optional(), features: featureFlags.optional(),
      }),
      req.body,
    );
    await requireWorkspaceAccess(req.user.sub, body.workspaceId, 'full');
    const role = await one(
      `INSERT INTO custom_roles (workspace_id, name, description, permissions)
       VALUES ($1,$2,$3,$4) ON CONFLICT (workspace_id,name) DO NOTHING RETURNING *`,
      [body.workspaceId, body.name, body.description ?? null, JSON.stringify({ features: body.features ?? {} })],
    );
    if (!role) throw badRequest('A role with this name already exists');
    return role;
  });

  app.patch('/custom-roles/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const body = parse(z.object({ workspaceId: z.string().uuid(), features: featureFlags }), req.body);
    await requireWorkspaceAccess(req.user.sub, body.workspaceId, 'full');
    const role = await one(
      `UPDATE custom_roles SET permissions=jsonb_set(permissions,'{features}',$3::jsonb)
       WHERE workspace_id=$1 AND id=$2 RETURNING *`, [body.workspaceId, id, JSON.stringify(body.features)],
    );
    if (!role) throw notFound('Role not found');
    return role;
  });

  app.delete('/custom-roles/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const body = parse(z.object({ workspaceId: z.string().uuid(), reassignTo: z.string().uuid() }), req.body);
    const actor = await requireWorkspaceAccess(req.user.sub, body.workspaceId, 'full');
    if (id === body.reassignTo) throw badRequest('Select a different replacement role');
    return tx(async (client) => {
      const { rows } = await client.query(
        'SELECT id,builtin_key FROM custom_roles WHERE workspace_id=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR UPDATE',
        [body.workspaceId, [id, body.reassignTo]],
      );
      const source = rows.find((role) => role.id === id);
      const target = rows.find((role) => role.id === body.reassignTo);
      if (!source || !target) throw notFound('Role or replacement not found');
      if (source.builtin_key === 'admin' && actor.role !== 'owner') throw forbidden('Only the workspace owner can delete Company Admin');
      const replacement = ['admin', 'manager', 'guest'].includes(target.builtin_key) ? target.builtin_key : 'member';
      const updated = await client.query(
        `UPDATE workspace_members SET custom_role_id=$3, role=$4::workspace_role
         WHERE workspace_id=$1 AND role<>'owner' AND
           (custom_role_id=$2 OR (custom_role_id IS NULL AND role::text=$5))`,
        [body.workspaceId, id, target.id, replacement, source.builtin_key],
      );
      await client.query('DELETE FROM custom_roles WHERE id=$1 AND workspace_id=$2', [id, body.workspaceId]);
      return { reassigned: updated.rowCount };
    });
  });
}
