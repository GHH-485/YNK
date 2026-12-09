import { one, q } from '../db';
import { forbidden, notFound, unauthorized } from './http';
import { env } from '../env';
import { AsyncLocalStorage } from 'node:async_hooks';

export const workspaceFeatures = ['tasks', 'docs', 'chat', 'whiteboard', 'goals', 'time', 'ai', 'dashboard'] as const;
type WorkspaceFeature = typeof workspaceFeatures[number];
export const workspaceFeatureContext = new AsyncLocalStorage<WorkspaceFeature>();

export function featureForRoute(url: string): WorkspaceFeature | undefined {
  if (url === '/api/tasks/:id/time') return 'time';
  const path = url.replace(/^\/api\//, '').split('/')[0];
  if (['tasks', 'dependencies', 'checklists', 'checklist-items', 'lineup', 'task-types'].includes(path)) return 'tasks';
  if (['docs', 'wiki', 'doc-pages'].includes(path)) return 'docs';
  if (['chat', 'channels', 'messages', 'calls'].includes(path)) return 'chat';
  if (['time', 'timesheets'].includes(path)) return 'time';
  if (['reports', 'sprints'].includes(path)) return 'dashboard';
  if (path === 'whiteboards') return 'whiteboard';
  if (path === 'goals' || path === 'ai') return path;
}

export type Access = 'view' | 'comment' | 'edit' | 'full';
export type WorkspaceRole = 'owner' | 'admin' | 'manager' | 'member' | 'guest';

const RANK: Record<Access, number> = { view: 1, comment: 2, edit: 3, full: 4 };
const ROLE_ACCESS: Record<WorkspaceRole, Access> = {
  owner: 'full',
  admin: 'full',
  manager: 'edit',
  member: 'edit',
  guest: 'view',
};

export const atLeast = (have: Access, need: Access) => RANK[have] >= RANK[need];
export const canManageTasks = (role: WorkspaceRole) => role === 'owner' || role === 'admin' || role === 'manager';

export function isDeveloperAccount(user: { id: string; email: string; is_server_admin: boolean }): boolean {
  if (!user.is_server_admin) return false;
  if (env.YNK_DEVELOPER_USER_ID) return user.id === env.YNK_DEVELOPER_USER_ID;
  return user.email.toLowerCase() === env.YNK_BOOTSTRAP_EMAIL.toLowerCase();
}

export async function requireDeveloper(userId: string): Promise<void> {
  const user = await one<{ id: string; email: string; is_server_admin: boolean }>(
    'SELECT id, email, is_server_admin FROM users WHERE id=$1 AND deleted_at IS NULL', [userId],
  );
  if (!user || !isDeveloperAccount(user)) throw forbidden('Developer account only');
}

export interface ScopeRef {
  workspaceId: string;
  spaceId?: string | null;
  folderId?: string | null;
  listId?: string | null;
  listPrivacy?: string | null;
  spacePrivacy?: string | null;
}

export interface AccessResult {
  role: WorkspaceRole;
  access: Access;
  viaCustomRole: boolean;
  isSpaceMember: boolean;
  features: Partial<Record<WorkspaceFeature, boolean>>;
  roleKey: string;
}

/** Resolve a user's effective access at a workspace scope. Throws if not a member. */
export async function resolveWorkspaceAccess(
  userId: string,
  workspaceId: string,
): Promise<AccessResult> {
  const row = await one<any>(
    `SELECT m.role, m.custom_role_id, r.builtin_key, r.permissions AS custom_permissions
     FROM workspace_members m
     JOIN workspaces w ON w.id=m.workspace_id AND w.deleted_at IS NULL
     LEFT JOIN custom_roles r ON r.workspace_id=m.workspace_id AND
       (r.id=m.custom_role_id OR (m.custom_role_id IS NULL AND r.builtin_key=m.role::text))
     WHERE m.workspace_id = $1 AND m.user_id = $2 AND m.status = 'active'`,
    [workspaceId, userId],
  );
  if (!row) throw forbidden('You are not a member of this workspace');

  let access = ROLE_ACCESS[row.role as WorkspaceRole];
  let viaCustomRole = false;
  const perms = row.custom_permissions as { workspace?: string[]; features?: AccessResult['features'] } | null;
  const features = row.role === 'owner' ? {} : (perms?.features ?? {});
  const feature = workspaceFeatureContext.getStore();
  if (feature && features[feature] === false) throw forbidden('This feature is disabled for your role');
  if (row.role !== 'guest' && perms?.workspace?.includes('full')) {
    access = 'full';
    viaCustomRole = true;
  }
  return { role: row.role, access, viaCustomRole, isSpaceMember: false, features, roleKey: row.builtin_key ?? row.role };
}

export async function requireWorkspaceAccess(
  userId: string,
  workspaceId: string,
  need: Access = 'view',
): Promise<AccessResult> {
  const result = await resolveWorkspaceAccess(userId, workspaceId);
  if (need === 'full' && result.role !== 'owner' && result.role !== 'admin') throw forbidden('Company administrators only');
  if (!atLeast(result.access, need)) throw forbidden(`Requires ${need} access to this workspace`);
  return result;
}

export async function requireCompanyAdmin(userId: string, workspaceId: string): Promise<AccessResult> {
  return requireWorkspaceAccess(userId, workspaceId, 'full');
}

export async function requireTaskManager(userId: string, workspaceId: string): Promise<AccessResult> {
  const access = await requireWorkspaceAccess(userId, workspaceId, 'edit');
  if (access.features.tasks === false && workspaceFeatureContext.getStore() !== 'dashboard') throw forbidden('Tasks are disabled for your role');
  if (!canManageTasks(access.role)) throw forbidden('Task management requires a Manager or company administrator');
  return access;
}

export async function requireLeadership(userId: string, workspaceId: string, exportAccess = false) {
  const access = await requireWorkspaceAccess(userId, workspaceId, 'edit');
  if (!canManageTasks(access.role) && access.roleKey !== 'ceo' && !(exportAccess && access.roleKey === 'accountant')) {
    throw forbidden('This action requires workspace leadership access');
  }
  return access;
}

/** Resolve access for a space, list, folder or task scope with inheritance. */
export async function resolveScopeAccess(
  userId: string,
  scope: ScopeRef,
): Promise<AccessResult> {
  const base = await resolveWorkspaceAccess(userId, scope.workspaceId);

  // Every space/folder/list named in the scope must really belong to this workspace.
  // Without this, a user could pair their own workspaceId with another tenant's IDs.
  if (scope.spaceId || scope.folderId || scope.listId) {
    const owner = await one<{ s: string | null; f: string | null; l: string | null }>(
      `SELECT (SELECT workspace_id::text FROM spaces  WHERE id=$1) AS s,
              (SELECT workspace_id::text FROM folders WHERE id=$2) AS f,
              (SELECT workspace_id::text FROM lists   WHERE id=$3) AS l`,
      [scope.spaceId ?? null, scope.folderId ?? null, scope.listId ?? null],
    );
    const bad = (given: string | null | undefined, actual: string | null | undefined) =>
      Boolean(given) && actual !== scope.workspaceId;
    if (bad(scope.spaceId, owner?.s) || bad(scope.folderId, owner?.f) || bad(scope.listId, owner?.l)) {
      throw notFound('Not found');
    }
  }

  // Workspace admins/owners bypass space privacy.
  if (base.role === 'owner' || base.role === 'admin') {
    return { ...base, access: 'full' };
  }

  let spaceId = scope.spaceId ?? null;
  if (!spaceId && scope.listId) {
    const row = await one<{ space_id: string }>('SELECT space_id FROM lists WHERE id=$1', [scope.listId]);
    spaceId = row?.space_id ?? null;
  }
  if (!spaceId && scope.folderId) {
    const row = await one<{ space_id: string }>('SELECT space_id FROM folders WHERE id=$1', [scope.folderId]);
    spaceId = row?.space_id ?? null;
  }

  if (!spaceId) return base;

  const space = await one<{ privacy: string }>('SELECT privacy FROM spaces WHERE id=$1', [spaceId]);
  if (!space) throw notFound('Space not found');

  const member = await one<{ perm: Access }>(
    'SELECT perm FROM space_members WHERE space_id=$1 AND user_id=$2',
    [spaceId, userId],
  );

  if (!member && (space.privacy === 'private' || base.role === 'guest')) {
    throw forbidden('This space is private');
  }

  // Private lists / folders: only the creator or a space member with full access
  // (workspace owners and admins returned earlier).
  for (const [table, id] of [['lists', scope.listId], ['folders', scope.folderId]] as const) {
    if (!id) continue;
    const row = await one<{ privacy: string | null; created_by: string | null }>(
      `SELECT privacy::text AS privacy, created_by FROM ${table} WHERE id=$1`, [id],
    );
    if (row?.privacy === 'private' && row.created_by !== userId && member?.perm !== 'full') {
      throw forbidden('This item is private');
    }
  }

  // Space membership can only grant, never revoke, workspace-level access.
  const access =
    base.role !== 'guest' && member && RANK[member.perm] > RANK[base.access] ? member.perm : base.access;

  return { ...base, access, isSpaceMember: Boolean(member) };
}

export async function requireScopeAccess(
  userId: string,
  scope: ScopeRef,
  need: Access,
): Promise<AccessResult> {
  const result = await resolveScopeAccess(userId, scope);
  if (!atLeast(result.access, need)) throw forbidden(`Requires ${need} access`);
  return result;
}

/** Task-scoped access: resolves the task's space, privacy and list placement. */
export async function requireTaskAccess(userId: string, taskId: number, need: Access) {
  const task = await one<any>(
    `SELECT t.*, l.space_id, l.privacy AS list_privacy, l.folder_id, s.privacy AS space_privacy
     FROM tasks t
     JOIN lists l ON l.id = t.primary_list_id
     JOIN spaces s ON s.id = l.space_id
     WHERE t.id = $1 AND t.deleted_at IS NULL`,
    [taskId],
  );
  if (!task) throw notFound('Task not found');
  const access = await requireScopeAccess(
    userId,
    {
      workspaceId: task.workspace_id,
      spaceId: task.space_id,
      folderId: task.folder_id,
      listId: task.primary_list_id,
      listPrivacy: task.list_privacy,
      spacePrivacy: task.space_privacy,
    },
    need,
  );
  if (access.features.tasks === false) throw forbidden('Tasks are disabled for your role');
  if (need === 'edit' && access.role === 'member' && task.created_by !== userId &&
      !await one('SELECT 1 FROM task_assignees WHERE task_id=$1 AND user_id=$2', [taskId, userId])) {
    throw forbidden('Staff can update tasks assigned to them or tasks they created');
  }
  return { task, access };
}

/** Document-scoped access inherits from the doc's space. */
export async function requireDocAccess(userId: string, docId: string, need: Access) {
  const doc = await one<any>(
    `SELECT d.*, s.privacy AS space_privacy FROM docs d
     LEFT JOIN spaces s ON s.id = d.space_id
     WHERE d.id = $1 AND d.deleted_at IS NULL`,
    [docId],
  );
  if (!doc) throw notFound('Document not found');
  const workspace = await requireWorkspaceAccess(userId, doc.workspace_id, 'edit');
  if (workspace.features.docs === false) throw forbidden('Docs are disabled for your role');
  const access = await requireScopeAccess(
    userId,
    { workspaceId: doc.workspace_id, spaceId: doc.space_id, spacePrivacy: doc.space_privacy },
    need,
  );
  return { doc, access };
}

/** All space ids a user can see within a workspace (used by search / everything view). */
export async function visibleSpaceIds(userId: string, workspaceId: string): Promise<string[]> {
  const rows = await q<{ id: string }>(
    `SELECT s.id FROM spaces s
     WHERE s.workspace_id=$1 AND s.deleted_at IS NULL
       AND ((s.privacy='public' AND EXISTS (
              SELECT 1 FROM workspace_members wm WHERE wm.workspace_id=$1 AND wm.user_id=$2
                AND wm.status='active' AND wm.role<>'guest'))
            OR EXISTS (SELECT 1 FROM space_members sm WHERE sm.space_id=s.id AND sm.user_id=$2)
            OR EXISTS (SELECT 1 FROM workspace_members wm
                       WHERE wm.workspace_id=$1 AND wm.user_id=$2 AND wm.status='active' AND wm.role IN ('owner','admin')))`,
    [workspaceId, userId],
  );
  return rows.map((r) => r.id);
}

export async function visibleListIds(userId: string, workspaceId: string): Promise<string[]> {
  const rows = await q<{ id: string }>(
    `SELECT l.id FROM lists l JOIN spaces s ON s.id=l.space_id
     JOIN workspace_members wm ON wm.workspace_id=l.workspace_id AND wm.user_id=$2 AND wm.status='active'
     LEFT JOIN space_members sm ON sm.space_id=s.id AND sm.user_id=wm.user_id
     LEFT JOIN folders f ON f.id=l.folder_id
     WHERE l.workspace_id=$1 AND l.deleted_at IS NULL AND s.deleted_at IS NULL
       AND (wm.role IN ('owner','admin') OR (
         (sm.user_id IS NOT NULL OR (s.privacy='public' AND wm.role<>'guest'))
         AND (l.privacy IS DISTINCT FROM 'private' OR l.created_by=wm.user_id OR sm.perm='full')
         AND (f.privacy IS DISTINCT FROM 'private' OR f.created_by=wm.user_id OR sm.perm='full')
       ))`, [workspaceId, userId],
  );
  return rows.map((row) => row.id);
}

export async function currentWorkspace(
  userId: string,
  requested?: string,
): Promise<{ id: string; name: string; slug: string; role: WorkspaceRole }> {
  if (requested) {
    const ws = await one<any>(
      `SELECT w.id, w.name, w.slug, m.role FROM workspaces w
       JOIN workspace_members m ON m.workspace_id = w.id
       WHERE (w.id::text = $1 OR w.slug = $1) AND m.user_id = $2 AND m.status='active' AND w.deleted_at IS NULL`,
      [requested, userId],
    );
    if (!ws) throw notFound('Workspace not found');
    return ws;
  }
  const ws = await one<any>(
    `SELECT w.id, w.name, w.slug, m.role FROM workspaces w
     JOIN workspace_members m ON m.workspace_id = w.id
     WHERE m.user_id = $1 AND m.status='active' AND w.deleted_at IS NULL
     ORDER BY (m.role='owner') DESC, w.created_at ASC LIMIT 1`,
    [userId],
  );
  if (!ws) throw unauthorized('No workspace available');
  return ws;
}

/**
 * Channel-scoped access. Private channels and DMs are visible only to their members
 * (workspace owners/admins can still moderate, but not read DMs).
 */
export async function requireChannelAccess(
  userId: string,
  channel: { id: string; workspace_id: string; is_private?: boolean; kind?: string },
  need: Access = 'view',
) {
  const access = await requireWorkspaceAccess(userId, channel.workspace_id, need === 'view' ? 'comment' : need);
  if (access.features.chat === false) throw forbidden('Chat is disabled for your role');
  const restricted = channel.is_private || channel.kind === 'dm' || channel.kind === 'group_dm';
  if (restricted) {
    const member = await one('SELECT 1 AS ok FROM channel_members WHERE channel_id=$1 AND user_id=$2', [channel.id, userId]);
    if (!member) throw forbidden('You are not a member of this channel');
  }
  return access;
}

/** True if the user may read the task/doc an AI search hit came from (private spaces respected). */
export async function canViewIndexed(
  userId: string,
  workspaceRole: WorkspaceRole,
  hit: { entity_type: string; entity_id: string },
): Promise<boolean> {
  try {
    if (hit.entity_type === 'task') {
      await requireTaskAccess(userId, Number(hit.entity_id), 'view');
      return true;
    }
    if (hit.entity_type === 'doc') {
      await requireDocAccess(userId, hit.entity_id, 'view');
      return true;
    }
  } catch {
    return false;
  }
  // Other indexed types cannot be verified individually: only owners/admins see them.
  return workspaceRole === 'owner' || workspaceRole === 'admin';
}

/** Resolve a (scopeType, scopeId) pair to the workspace and ancestors it really lives in. */
export async function scopeRefFor(scopeType: string, scopeId: string): Promise<ScopeRef> {
  const id = String(scopeId);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw notFound('Not found');
  if (scopeType === 'workspace') return { workspaceId: id };
  const table = scopeType === 'space' ? 'spaces' : scopeType === 'folder' ? 'folders' : scopeType === 'list' ? 'lists' : null;
  if (!table) throw notFound('Not found');
  const row = await one<any>(
    table === 'spaces'
      ? 'SELECT workspace_id FROM spaces WHERE id=$1'
      : `SELECT workspace_id, space_id FROM ${table} WHERE id=$1`,
    [id],
  );
  if (!row) throw notFound('Not found');
  if (scopeType === 'space') return { workspaceId: row.workspace_id, spaceId: id };
  if (scopeType === 'folder') return { workspaceId: row.workspace_id, spaceId: row.space_id, folderId: id };
  return { workspaceId: row.workspace_id, spaceId: row.space_id, listId: id };
}
