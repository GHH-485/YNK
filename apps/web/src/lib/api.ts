import type {
  ActivityEvent, AiAgent, AiSource, Automation, CallSession, Channel, Comment, CustomFieldDef,
  Doc, Goal, IceServer, List, Message, NotificationItem, SavedView, SearchResults, Space,
  Sprint, Tag, Task, TimeEntry, TreeResponse, User, ViewType, Whiteboard, WorkloadMember,
} from './types';
import {
  CUSTOM_FIELDS, DEMO_ME, DEMO_TAGS, DEMO_WORKSPACE, demoActivity, demoChannels, demoComments,
  demoDocs, demoGoals, demoMessages, demoNotifications, demoSavedViews, demoSprints,
  demoSpaces, demoState, demoTasks, demoUsers, demoWorkload, buildTree,
} from './demo';
import { addDays } from './utils';
import type { FeatureFlags } from './access';

const TOKEN_KEY = 'ynk.token';
const WORKSPACE_KEY = 'ynk.workspaceId';
const refreshKey = 'ynk.refreshToken';
const expiryKey = 'ynk.accessExpiresAt';

export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (token: string | null) => {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(expiryKey);
  }
};

function rememberSession(session: { accessToken: string; refreshToken: string; expiresIn?: number }) {
  if (session.expiresIn && Number.isFinite(session.expiresIn)) {
    localStorage.setItem(expiryKey, String(Date.now() + session.expiresIn * 1000));
  } else {
    localStorage.removeItem(expiryKey);
  }
  setToken(session.accessToken);
  localStorage.setItem(refreshKey, session.refreshToken);
}

let demoMode = true;
let workspaceId = localStorage.getItem(WORKSPACE_KEY) ?? 'ws1';

export const isDemo = () => demoMode;
export const currentWorkspaceId = () => workspaceId;

export const reactToMessage = (id: string, emoji: string) =>
  request(`/messages/${id}/reactions`, { method: 'POST', body: JSON.stringify({ emoji }) });

export const duplicateTask = (id: number) =>
  request<{ id: number }>(`/tasks/${id}/duplicate`, { method: 'POST' });

export const fileAvailability = () => request<{ available: boolean; writable: boolean }>(`/files/availability?${qs({ workspaceId })}`);
export const channelFiles = (entityId: string) => request<Array<{ id: string; filename: string; mime_type: string; url: string }>>(
  `/files?${qs({ workspaceId, entityType: 'channel', entityId })}`,
);
export const addTaskRelationship = (id: number, relatedTaskId: number, type: string) =>
  request(`/tasks/${id}/dependencies`, { method: 'POST', body: JSON.stringify({ relatedTaskId, type }) });
export const removeTaskRelationship = (id: string) => request(`/dependencies/${id}`, { method: 'DELETE' });

export const webPush = {
  key: () => request<{ publicKey: string | null }>('/push/key'),
  status: (endpoint: string) => request<{ subscribed: boolean }>('/push/status', { method: 'POST', body: JSON.stringify({ endpoint }) }),
  save: (subscription: PushSubscription) => request('/push/subscription', { method: 'PUT', body: JSON.stringify(subscription.toJSON()) }),
  remove: (endpoint: string) => request('/push/subscription', { method: 'DELETE', body: JSON.stringify({ endpoint }) }),
  test: (endpoint: string) => request<{ result: 'sent' | 'expired' | 'failed' | 'missing' | 'disabled' }>(
    '/push/test', { method: 'POST', body: JSON.stringify({ endpoint }) },
  ),
};

export async function exportTasksCsv(listId?: string) {
  await downloadCsv(`/export/csv?${qs({ workspaceId, listId, download: '1' })}`, 'ynk-export.csv');
}

export const exportAuditCsv = () => downloadCsv(`/audit-logs/export?${qs({ workspaceId })}`, 'ynk-audit-log.csv');

async function downloadCsv(path: string, filename: string) {
  const csv = await request<Blob>(path, {}, true, true);
  const url = URL.createObjectURL(csv);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export type RecurrenceFrequency = 'daily' | 'weekly' | 'monthly' | 'yearly';
export const taskRecurrence = {
  search: (search: string) => request<Array<{ id: number; title: string; custom_id: string | null; next_run_at: string | null }>>(`/reports/recurring-templates?${qs({ workspaceId, search })}`),
  get: (id: number) => request<{ rule: { rrule: string; next_run_at: string | null; active: boolean } | null }>(`/tasks/${id}/recurrence`),
  save: (id: number, frequency: RecurrenceFrequency, interval: number) =>
    request(`/tasks/${id}/recurrence`, { method: 'POST', body: JSON.stringify({ frequency, interval, mode: 'on_schedule' }) }),
  createNow: (id: number) => request<{ id: number }>(`/tasks/${id}/recurrence/run`, { method: 'POST' }),
  remove: (id: number) => request(`/tasks/${id}/recurrence`, { method: 'DELETE' }),
};

export const deleteAutomation = (id: string) => request(`/automations/${id}`, { method: 'DELETE' });

export type DailyTaskConfig = { listId: string; title: string; description: string; assigneeId?: string; targetRole?: string; runTime: string; dueTime: string; timezone: string };
export type DailyTaskRule = { id: string; list_id: string; title: string; description: string; assignee_id: string | null; target_role: string | null; run_time: string; due_time: string; timezone: string; active: boolean; last_day: string | null };
export const dailyTasks = {
  list: () => request<DailyTaskRule[]>(`/daily-task-rules?workspaceId=${workspaceId}`),
  roles: () => request<{ id: string; name: string }[]>(`/daily-task-rules/roles?workspaceId=${workspaceId}`),
  save: (config: DailyTaskConfig, id?: string) => request(id ? `/daily-task-rules/${id}` : '/daily-task-rules', {
    method: id ? 'PATCH' : 'POST', body: JSON.stringify(id ? { workspaceId, config: { workspaceId, ...config } } : { workspaceId, ...config }),
  }),
  setActive: (id: string, active: boolean) => request(`/daily-task-rules/${id}`, { method: 'PATCH', body: JSON.stringify({ workspaceId, active }) }),
  remove: (id: string) => request(`/daily-task-rules/${id}?workspaceId=${workspaceId}`, { method: 'DELETE' }),
};

export type CompanyRole = { id: string; name: string; builtin_key: string | null; permissions: { features?: FeatureFlags } };
export const companyRoles = {
  list: () => request<CompanyRole[]>(`/custom-roles?workspaceId=${workspaceId}`),
  create: (name: string) => request<CompanyRole>('/custom-roles', { method: 'POST', body: JSON.stringify({ workspaceId, name }) }),
  update: (id: string, features: FeatureFlags) => request<CompanyRole>(`/custom-roles/${id}`, { method: 'PATCH', body: JSON.stringify({ workspaceId, features }) }),
  remove: (id: string, reassignTo: string) => request<{ reassigned: number }>(`/custom-roles/${id}`, { method: 'DELETE', body: JSON.stringify({ workspaceId, reassignTo }) }),
};

export interface AssignedComment {
  id: string;
  body_text: string;
  entity_id: string;
  created_at: string;
  author: string | null;
}

export async function getAssignedComments(): Promise<AssignedComment[]> {
  if (isDemo()) return [];
  const result = await request<{ assignedComments: AssignedComment[] }>(`/inbox/summary?workspaceId=${workspaceId}`);
  return result.assignedComments;
}

type Company = { id: string; name: string; role?: string };

export function selectCompany(id: string) {
  workspaceId = id;
  if (id) localStorage.setItem(WORKSPACE_KEY, id);
  else localStorage.removeItem(WORKSPACE_KEY);
}

export const companies = {
  list: () => request<Company[]>('/workspaces'),
  invitations: () => request<Company[]>('/workspace-invitations'),
  accept: (id: string) => request<{ id: string }>(`/workspace-invitations/${id}/accept`, { method: 'POST' }),
  create: (name: string) => request<Company>('/workspaces', { method: 'POST', body: JSON.stringify({ name }) }),
  removeMember: (userId: string) => request(`/members/${userId}?workspaceId=${workspaceId}`, { method: 'DELETE' }),
  platformList: () => request<Array<Company & { members: number | string; tasks: number | string }>>('/admin/workspaces'),
  platformOverview: () => request<{
    database: { workspaces: number; users: number; tasks: number };
    services: { api: boolean; postgres: boolean; minio: { ok: boolean }; ollama: { ok: boolean } };
    platform: { build: string | null; uptimeSeconds: number; features: Array<keyof FeatureFlags>; workspaceRoles: number };
    recentActivity: Array<{ id: string; company: string | null; action: string; actor: string | null; created_at: string }>;
  }>('/superadmin'),
  platformCompany: (id: string) => request<Company & { owner_id: string; members: User[] }>(`/admin/workspaces/${id}`),
  promoteAdmin: (id: string, email: string, role: 'admin' | 'owner' = 'admin') => request<{ role: string }>(`/admin/workspaces/${id}/admins`, {
    method: 'POST', body: JSON.stringify({ email, role }),
  }),
};

export type ReviewDecision = 'approved' | 'changes_requested';
export const submitTaskReview = (id: number, decision: ReviewDecision, note?: string) =>
  request<{ review_state: ReviewDecision }>(`/tasks/${id}/review`, {
    method: 'POST', body: JSON.stringify({ decision, note }),
  });

export const companyAudit = () => isDemo() ? Promise.resolve([]) :
  request<Array<{ id: number; action: string; actor_name?: string; entity_type?: string; entity_id?: string; created_at: string }>>(
    `/audit-logs?workspaceId=${workspaceId}`,
  );

export async function registerAccount(name: string, email: string, password: string) {
  const session = await request<{ accessToken: string; refreshToken: string; expiresIn: number }>('/auth/register', {
    method: 'POST', body: JSON.stringify({ name, email, password }),
  }, false);
  selectCompany('');
  rememberSession(session);
}

export interface TaskQuery {
  listId?: string;
  spaceId?: string;
  folderId?: string;
  everything?: boolean;
  search?: string;
  includeSubtasks?: boolean;
  showClosed?: boolean;
  limit?: number;
}

export interface YnkApi {
  init: () => Promise<{ demo: boolean; user?: any; workspace?: any }>;
  login: (email: string, password: string, totp?: string) => Promise<any>;
  logout: () => Promise<void>;
  me: () => Promise<User & { timezone?: string | null; isServerAdmin?: boolean }>;
  workspace: () => Promise<typeof DEMO_WORKSPACE & { features?: FeatureFlags; roleKey?: string }>;
  tree: () => Promise<TreeResponse>;
  users: () => Promise<User[]>;
  tasks: {
    list: (query: TaskQuery) => Promise<Task[]>;
    get: (id: number) => Promise<Task | null>;
    create: (input: { listId: string; title: string; fields?: Record<string, any>; statusId?: string }) => Promise<Task>;
    patch: (id: number, patch: Record<string, any>) => Promise<Task>;
    remove: (id: number) => Promise<void>;
    bulk: (ids: number[], action: string, payload?: Record<string, any>) => Promise<void>;
  };
  comments: {
    list: (taskId: number) => Promise<Comment[]>;
    add: (taskId: number, text: string, opts?: { assignedTo?: string }) => Promise<Comment>;
    resolve: (id: string, resolved: boolean) => Promise<void>;
  };
  checklists: {
    toggle: (taskId: number, itemId: string, resolved: boolean) => Promise<void>;
    add: (taskId: number, content: string) => Promise<void>;
  };
  tags: () => Promise<Tag[]>;
  views: (scope: { type: string; id: string }) => Promise<SavedView[]>;
  saveView: (input: { scopeType: string; scopeId: string; name: string; viewType: ViewType; config?: Record<string, any> }) => Promise<SavedView>;
  deleteView: (id: string) => Promise<void>;
  updateProfile: (patch: Record<string, any>) => Promise<void>;
  membersUpdate: (userId: string, patch: Record<string, any>) => Promise<void>;
  membersInvite: (email: string, role: string) => Promise<any>;
  automations: {
    list: () => Promise<Automation[]>;
    update: (id: string, patch: Record<string, any>) => Promise<void>;
    create: (input: Record<string, any>) => Promise<Automation>;
  };
  agents: {
    list: () => Promise<AiAgent[]>;
    run: (id: string) => Promise<any>;
    create: (input: Record<string, any>) => Promise<AiAgent>;
  };
  files: {
    upload: (file: File | Blob, filename: string, entity: { type: string; id: string }) => Promise<any>;
  };
  calls: {
    start: (channelId: string) => Promise<{ call: CallSession; iceServers: IceServer[] }>;
    end: (id: string) => Promise<void>;
    recording: (id: string, attachmentId: string) => Promise<any>;
  };
  apiKeys: {
    list: () => Promise<any[]>;
    create: (name: string) => Promise<{ key: string; prefix: string; note?: string }>;
    revoke: (id: string) => Promise<void>;
  };
  customFields: {
    list: () => Promise<CustomFieldDef[]>;
    create: (input: { name: string; fieldType: string; config?: Record<string, any> }) => Promise<any>;
  };
  createChannel: (input: { name: string; kind?: string; isPrivate?: boolean; topic?: string }) => Promise<Channel>;
  createSpace: (input: { name: string; key: string; color?: string; privacy?: string }) => Promise<Space>;
  createList: (input: { spaceId: string; name: string }) => Promise<Pick<List, 'id'>>;
  sessions: {
    list: () => Promise<any[]>;
    revoke: (id: string) => Promise<void>;
  };
  docs: {
    list: () => Promise<TreeResponse['docs']>;
    get: (id: string) => Promise<Doc | null>;
    update: (id: string, patch: Partial<Doc>) => Promise<void>;
    create: (title: string, parentDocId?: string | null) => Promise<Doc>;
    verify: (id: string, verified: boolean) => Promise<void>;
  };
  channels: () => Promise<Channel[]>;
  messages: {
    list: (channelId: string) => Promise<Message[]>;
    send: (channelId: string, text: string, parentId?: string) => Promise<Message>;
    toTask: (messageId: string, listId: string) => Promise<Task | null>;
  };
  goals: () => Promise<Goal[]>;
  createGoal: (input: { name: string; description?: string; dueDate?: string }) => Promise<Pick<Goal, 'id'>>;
  removeGoal: (id: string) => Promise<void>;
  goalsCheckin: (goalId: string, targetId: string, currentValue: number, note?: string) => Promise<void>;
  sprints: () => Promise<Sprint[]>;
  workload: () => Promise<WorkloadMember[]>;
  notifications: {
    list: () => Promise<NotificationItem[]>;
    patch: (id: string, patch: Record<string, any>) => Promise<void>;
    readAll: () => Promise<void>;
  };
  activity: (limit?: number) => Promise<ActivityEvent[]>;
  search: (term: string) => Promise<SearchResults>;
  ai: {
    chat: (question: string) => Promise<{ answer: string; sources: AiSource[] }>;
    status: () => Promise<any>;
    reindex: () => Promise<any>;
  };
  time: {
    active: () => Promise<{ taskId: number; startedAt: number } | null>;
    start: (taskId: number) => Promise<void>;
    stop: () => Promise<void>;
    entries: (range?: { from?: string; to?: string }) => Promise<TimeEntry[]>;
    taskEntries: (taskId: number) => Promise<TimeEntry[]>;
    log: (input: { taskId: number; minutes: number; notes?: string; billable?: boolean }) => Promise<void>;
    removeEntry: (id: string) => Promise<void>;
  };
  whiteboards: {
    list: () => Promise<Whiteboard[]>;
    create: (title: string) => Promise<Whiteboard>;
    get: (id: string) => Promise<Whiteboard | null>;
    update: (id: string, patch: Record<string, any>) => Promise<void>;
  };
  admin: {
    stats: () => Promise<any>;
    queues: () => Promise<any[]>;
    backups: () => Promise<any[]>;
    users: () => Promise<any[]>;
    runBackup: () => Promise<any>;
    cleanup: () => Promise<any>;
  };
  dashboard: () => Promise<{ totals: any; statusBreakdown: any[]; activity: any[]; velocity: any[] }>;
  members: () => Promise<User[]>;
}

// ── Real backend ────────────────────────────────────────────────────────────
let refreshing: Promise<boolean> | null = null;

function tokenExpiresSoon(token: string): boolean {
  const localExpiry = Number(localStorage.getItem(expiryKey));
  if (localExpiry > 0 && Number.isFinite(localExpiry)) return localExpiry <= Date.now() + 30_000;
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return typeof payload.exp === 'number' && payload.exp * 1000 <= Date.now() + 30_000;
  } catch {
    return false;
  }
}

/** Share a rotation across requests and browser tabs. */
async function refreshSession(previousToken: string | null): Promise<boolean> {
  if (refreshing) return refreshing;
  const observedRefresh = localStorage.getItem(refreshKey);
  const rotate = async () => {
    const current = getToken();
    const refreshToken = localStorage.getItem(refreshKey);
    if (!refreshToken || !current) return false;
    if (refreshToken !== observedRefresh || (current !== previousToken && !tokenExpiresSoon(current))) return true;
    try {
      const res = await fetch('/api/auth/refresh', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refreshToken }),
      });
      if (!res.ok) {
        if ((res.status === 401 || res.status === 403) && localStorage.getItem(refreshKey) === refreshToken) {
          setToken(null);
          localStorage.removeItem(refreshKey);
        }
        return false;
      }
      const data = await res.json();
      if (!data.accessToken || !data.refreshToken || localStorage.getItem(refreshKey) !== refreshToken) return false;
      rememberSession(data);
      return true;
    } catch {
      return false;
    }
  };
  const pending = async () => navigator.locks ? await navigator.locks.request('ynk.session.refresh', rotate) : await rotate();
  refreshing = pending().finally(() => { refreshing = null; });
  return refreshing;
}

function sessionEnded() {
  setToken(null);
  localStorage.removeItem(refreshKey);
  const path = window.location.pathname;
  if (path === '/superadmin' && window.location.search !== '?expired=1') window.location.replace('/superadmin?expired=1');
  else if (path !== '/login' && path !== '/superadmin') window.location.replace('/login?expired=1');
  return new Error('Your session expired. Sign in again to continue.');
}

async function request<T>(path: string, options: RequestInit = {}, retry = true, blob = false): Promise<T> {
  const publicAuth = path === '/auth/login' || path === '/auth/register';
  const previous = publicAuth ? null : getToken();
  if (retry && previous && tokenExpiresSoon(previous)) {
    const restored = await refreshSession(previous);
    if (!restored && !getToken()) throw sessionEnded();
  }
  const token = publicAuth ? null : getToken();
  const res = await fetch(`/api${path}`, {
    ...options,
    headers: {
      ...(options.body != null ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(options.headers ?? {}),
    },
  });
  if (res.status === 401 && retry && token && (await refreshSession(token))) {
    return request<T>(path, options, false, blob);
  }
  if (!publicAuth && res.status === 401 && !localStorage.getItem(refreshKey)) throw sessionEnded();
  if (!res.ok) {
    const text = await res.text();
    let message = text;
    try { message = JSON.parse(text).message ?? text; } catch { /* plain text */ }
    if (res.status === 403 && !publicAuth) throw new Error(`You are not authorized. ${message || 'Contact your workspace administrator for access.'}`);
    throw new Error(message || `Request failed (${res.status})`);
  }
  if (res.status === 204) return undefined as T;
  return (blob ? res.blob() : res.json()) as Promise<T>;
}

async function uploadFile(file: File | Blob, filename: string, entityType: string, entityId: string): Promise<any> {
  const form = new FormData();
  form.append('workspaceId', workspaceId);
  form.append('entityType', entityType);
  form.append('entityId', entityId);
  form.append('file', file, filename);
  const previous = getToken();
  if (previous && tokenExpiresSoon(previous)) await refreshSession(previous);
  const token = getToken();
  const res = await fetch('/api/files', {
    method: 'POST',
    body: form,
    headers: token ? { authorization: `Bearer ${token}` } : undefined,
  });
  if (!res.ok) {
    const failure = await res.json().catch(() => null);
    throw new Error(failure?.message || `Upload failed (${res.status})`);
  }
  return res.json();
}

const qs = (params: Record<string, any>) =>
  Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&');

const PATCH_MAP: Record<string, string> = {
  status_id: 'statusId', due_date: 'dueDate', start_date: 'startDate',
  time_estimate: 'timeEstimate', sprint_points: 'sprintPoints', sprint_id: 'sprintId',
  task_type: 'taskType', parent_task_id: 'parentTaskId', list_id: 'listId',
  cover_image: 'coverImage', description_text: 'descriptionText',
  date_all_day: 'dateAllDay', custom_fields: 'customFields',
};

function toApiPatch(patch: Record<string, any>) {
  const out: Record<string, any> = {};
  for (const [key, value] of Object.entries(patch)) {
    out[PATCH_MAP[key] ?? key] = value;
  }
  return out;
}

export function taskFromServer(raw: any): Task {
  const fields: any[] = raw.customFields ?? raw.custom_fields ?? [];
  const customValues: Record<string, any> = { ...(raw.customValues ?? raw.custom_values ?? {}) };
  for (const field of fields) {
    if (!field?.field_id) continue;
    if (customValues[field.field_id] !== undefined) continue;
    customValues[field.field_id] =
      field.value ?? field.num_value ?? field.text_value ?? field.date_value ?? null;
  }
  return {
    ...raw,
    assignees: (raw.assignees ?? []).map((a: any) => ({
      user_id: a.user_id ?? a.userId, name: a.name, email: a.email, avatar_url: a.avatar_url,
    })),
    customValues,
    customFields: fields,
    checklists: (raw.checklists ?? []).map((c: any) => ({
      ...c,
      items: (c.items ?? []).map((i: any) => ({
        id: i.id, content: i.content, resolved: Boolean(i.resolved),
        assignee_id: i.assigneeId ?? i.assignee_id ?? null, position: i.position,
      })),
    })),
    subtasks: raw.subtasks ?? [],
    tags: raw.tags ?? [],
    fieldDefs: raw.fieldDefs ?? raw.field_defs ?? undefined,
    timeTracked: raw.timeTracked ?? raw.time_tracked ?? raw.time_spent ?? 0,
  };
}

function docFromServer(raw: any): Doc {
  return {
    ...raw,
    parent_doc_id: raw.parent_doc_id ?? raw.parentDocId ?? null,
    content_state: raw.content_state ?? raw.contentState ?? null,
    content_text: raw.content_text ?? raw.contentText ?? '',
    is_wiki: raw.is_wiki ?? raw.isWiki ?? false,
    cover_url: raw.cover_url ?? raw.coverUrl ?? null,
  };
}

function sprintFromServer(raw: any): Sprint {
  return {
    ...raw,
    points_committed: Number(raw.points_committed ?? raw.points ?? 0),
    points_completed: Number(raw.points_completed ?? raw.completed_points ?? 0),
    task_count: Number(raw.task_count ?? 0),
  };
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** i).toFixed(i ? 1 : 0)} ${units[i]}`;
}

function parseStamp(name: string): string | undefined {
  const m = name.match(/^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/);
  return m ? `${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z` : undefined;
}

const realApi: YnkApi = {
  init: async () => {
    const res = await fetch('/api/health', { signal: AbortSignal.timeout(1500) }).catch(() => null);
    if (!res?.ok) throw new Error('The YNK API is unavailable. Try again when the service is online.');
    if (!getToken()) return { demo: false };
    try {
      const me = await request<any>('/auth/me');
      const params = new URLSearchParams(window.location.search);
      const notifiedCompany = window.location.pathname === '/' && params.get('notifications') === '1'
        ? params.get('company') : null;
      const selected = me.workspaces?.find((company: Company) => company.id === notifiedCompany)
        ?? me.workspaces?.find((company: Company) => company.id === workspaceId) ?? me.workspaces?.[0];
      selectCompany(selected?.id ?? '');
      return { demo: false, user: me.user, workspace: selected };
    } catch {
      return { demo: false };
    }
  },
  login: async (email, password, totp) => {
    const res = await request<any>('/auth/login', { method: 'POST', body: JSON.stringify({ email, password, totp }) });
    rememberSession(res);
    selectCompany(res.workspaces?.[0]?.id ?? '');
    return res;
  },
  logout: async () => {
    if ('serviceWorker' in navigator) {
      const subscription = await navigator.serviceWorker.getRegistration()
        .then((registration) => registration?.pushManager?.getSubscription()).catch(() => null);
      if (subscription) {
        await webPush.remove(subscription.endpoint).catch(() => undefined);
        await subscription.unsubscribe().catch(() => undefined);
      }
    }
    await request('/auth/logout', { method: 'POST' }).catch(() => undefined);
    setToken(null);
    selectCompany('');
    localStorage.removeItem(refreshKey);
    const { useApp } = await import('../store/app');
    useApp.setState({ taskTray: [], activeWorkspaceId: null, activeViewByScope: {}, expandedSpaces: [], expandedFolders: [], expandedDocs: [] });
  },
  me: async () => {
    const res = await request<any>('/auth/me');
    return res.user;
  },
  workspace: async () => {
    return request<any>('/workspaces/current', { headers: { 'x-ynk-workspace': workspaceId } });
  },
  tree: async () => {
    const raw = await request<any>(`/workspaces/${workspaceId}/tree`);
    return {
      spaces: (raw.spaces ?? []).map((space: any) => ({
        ...space,
        folders: (raw.spaces ?? []).find((s: any) => s.id === space.id)?.folders ?? [],
        lists: raw.spaces.find((s: any) => s.id === space.id)?.lists ?? [],
      })),
      docs: raw.docs ?? [],
      channels: raw.channels ?? [],
    };
  },
  users: async () => request<User[]>(`/members?workspaceId=${workspaceId}`),
  tasks: {
    list: async (query) => {
      const raw = await request<any>(`/tasks?${qs({ workspaceId, ...query })}`);
      return (raw.tasks ?? []).map(taskFromServer);
    },
    get: async (id) => {
      const raw = await request<any>(`/tasks/${id}`);
      return taskFromServer(raw);
    },
    create: async (input) => taskFromServer(await request<any>('/tasks', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId,
        listId: input.listId,
        title: input.title,
        parentTaskId: input.fields?.parent_task_id ?? input.fields?.parentTaskId ?? null,
        fields: {
          ...(input.fields ?? {}),
          ...(input.statusId ?? input.fields?.status_id ? { status_id: input.statusId ?? input.fields?.status_id } : {}),
        },
        assignees: input.fields?.assignees,
        tags: input.fields?.tags,
        customFields: input.fields?.custom_fields ?? input.fields?.customFields,
      }),
    })),
    patch: async (id, patch) => taskFromServer(await request<any>(`/tasks/${id}`, {
      method: 'PATCH', body: JSON.stringify(toApiPatch(patch)),
    })),
    remove: async (id) => { await request(`/tasks/${id}`, { method: 'DELETE' }); },
    bulk: async (ids, action, payload) => {
      await request('/tasks/bulk', {
        method: 'POST', body: JSON.stringify({ ids, action, patch: payload?.patch, listId: payload?.listId }),
      });
    },
  },
  comments: {
    list: async (taskId) => {
      const raw = await request<any>(`/comments?${qs({ workspaceId, entityType: 'task', entityId: taskId })}`);
      return raw.comments ?? [];
    },
    add: async (taskId, text, opts) => request<Comment>('/comments', {
      method: 'POST',
      body: JSON.stringify({ workspaceId, entityType: 'task', entityId: String(taskId), text, assignedTo: opts?.assignedTo }),
    }),
    resolve: async (id, resolved) => {
      await request(`/comments/${id}`, { method: 'PATCH', body: JSON.stringify({ resolved }) });
    },
  },
  checklists: {
    toggle: async (_taskId, itemId, resolved) => {
      await request(`/checklist-items/${itemId}`, { method: 'PATCH', body: JSON.stringify({ resolved }) });
    },
    add: async (taskId, content) => {
      const task = await request<any>(`/tasks/${taskId}`);
      const existing = (task?.checklists ?? [])[0];
      if (existing?.id) {
        await request(`/checklists/${existing.id}/items`, {
          method: 'POST', body: JSON.stringify({ content }),
        });
      } else {
        await request(`/tasks/${taskId}/checklists`, {
          method: 'POST', body: JSON.stringify({ title: 'Checklist', items: [content] }),
        });
      }
    },
  },
  tags: async () => request<Tag[]>(`/tags?workspaceId=${workspaceId}`),
  docs: {
    list: async () => {
      const raw = await request<any[]>(`/docs?workspaceId=${workspaceId}`);
      return raw.map(docFromServer) as TreeResponse['docs'];
    },
    get: async (id) => docFromServer(await request<any>(`/docs/${id}`)),
    update: async (id, patch) => {
      const body: Record<string, any> = {};
      const map: Record<string, string> = {
        content_text: 'contentText', content_state: 'contentState',
        parent_doc_id: 'parentDocId', space_id: 'spaceId',
        cover_url: 'coverUrl', is_wiki: 'isWiki',
      };
      for (const [key, value] of Object.entries(patch as Record<string, any>)) {
        if (value === undefined) continue;
        body[map[key] ?? key] = value;
      }
      await request(`/docs/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
    },
    create: async (title, parentDocId) => docFromServer(await request<any>('/docs', {
      method: 'POST', body: JSON.stringify({ workspaceId, title, parentDocId }),
    })),
    verify: async (id, verified) => {
      await request(`/docs/${id}/verify`, {
        method: 'POST', body: JSON.stringify({ verified, expiresInDays: 90 }),
      });
    },
  },
  channels: async () => (await request<any>(`/channels?workspaceId=${workspaceId}`)).channels,
  messages: {
    list: async (channelId) => (await request<any>(`/channels/${channelId}/messages`)).messages,
    send: async (channelId, text, parentId) => (await request<any>(`/channels/${channelId}/messages`, {
      method: 'POST', body: JSON.stringify({ text, parentMessageId: parentId }),
    })),
    toTask: async (messageId, listId) => taskFromServer(await request<any>(`/messages/${messageId}/to-task`, {
      method: 'POST', body: JSON.stringify({ listId }),
    })),
  },
  goals: async () => request<Goal[]>(`/goals?workspaceId=${workspaceId}`),
  createGoal: async (input) => request<Pick<Goal, 'id'>>('/goals', {
    method: 'POST', body: JSON.stringify({ workspaceId, ...input }),
  }),
  removeGoal: async (id) => { await request(`/goals/${id}`, { method: 'DELETE' }); },
  goalsCheckin: async (goalId, targetId, currentValue, note) => {
    await request(`/goals/${goalId}/targets/${targetId}`, {
      method: 'PATCH', body: JSON.stringify({ currentValue, note }),
    });
  },
  sprints: async () => (await request<any[]>(`/sprints?workspaceId=${workspaceId}`)).map(sprintFromServer),
  workload: async () => (await request<any>(`/reports/workload?workspaceId=${workspaceId}`)).workload,
  notifications: {
    list: async () => (await request<any>(`/notifications?workspaceId=${workspaceId}`)).notifications,
    patch: async (id, patch) => {
      await request(`/notifications/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });
    },
    readAll: async () => {
      await request('/notifications/read-all', { method: 'POST', body: JSON.stringify({ workspaceId }) });
    },
  },
  activity: async (limit = 100) => request<ActivityEvent[]>(`/activity?workspaceId=${workspaceId}&limit=${limit}`),
  search: async (term) => request<SearchResults>(`/search?${qs({ workspaceId, q: term })}`),
  ai: {
    chat: async (question) => request<any>('/ai/chat', {
      method: 'POST', body: JSON.stringify({ workspaceId, question }),
    }),
    status: async () => request('/ai/status?workspaceId=' + workspaceId),
    reindex: async () => request('/ai/reindex', { method: 'POST', body: JSON.stringify({ workspaceId }) }),
  },
  time: {
    removeEntry: async (id) => { await request(`/time/entries/${id}`, { method: 'DELETE' }); },
    active: async () => {
      const res = await request<any>(`/time/active?workspaceId=${workspaceId}`);
      return res.entry ? { taskId: Number(res.entry.task_id), startedAt: new Date(res.entry.started_at).getTime() } : null;
    },
    start: async (taskId) => { await request('/time/start', { method: 'POST', body: JSON.stringify({ taskId }) }); },
    stop: async () => { await request(`/time/stop?workspaceId=${workspaceId}`, { method: 'POST' }); },
    entries: async (range) => {
      const res = await request<any>(`/timesheets?${qs({
        workspaceId,
        from: range?.from ?? new Date(Date.now() - 7 * 864e5).toISOString(),
        to: range?.to ?? new Date().toISOString(),
      })}`);
      const rows: any[] = res.entries ?? res.rows ?? [];
      return rows.map((row) => ({
        ...row,
        task_title: row.task_title ?? row.title,
        task_custom_id: row.task_custom_id ?? row.custom_id,
        user_name: row.user_name,
      })) as TimeEntry[];
    },
    taskEntries: async (taskId) => {
      const res = await request<any>(`/timesheets?${qs({
        workspaceId, from: new Date(Date.now() - 90 * 864e5).toISOString(), to: new Date().toISOString(),
      })}`);
      return ((res.entries ?? []) as any[])
        .filter((entry) => Number(entry.task_id) === Number(taskId))
        .map((entry) => ({ ...entry, task_title: entry.title, task_custom_id: entry.custom_id })) as TimeEntry[];
    },
    log: async (input) => {
      await request('/time/entries', {
        method: 'POST', body: JSON.stringify({ taskId: input.taskId, minutes: input.minutes, notes: input.notes, billable: input.billable }),
      });
    },
  },
  whiteboards: {
    list: async () => request<Whiteboard[]>(`/whiteboards?workspaceId=${workspaceId}`),
    create: async (title) => request<Whiteboard>('/whiteboards', {
      method: 'POST', body: JSON.stringify({ workspaceId, title }),
    }),
    get: async (id) => request<Whiteboard>(`/whiteboards/${id}`),
    update: async (id, patch) => {
      await request(`/whiteboards/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });
    },
  },
  admin: {
    stats: async () => {
      const [stats, queues] = await Promise.all([
        request<any>('/admin/stats'),
        request<any>('/admin/queues').catch(() => ({ jobs: [] })),
      ]);
      const host = stats.host ?? {};
      const usedMemory = Number(host.totalMemory ?? 0) - Number(host.freeMemory ?? 0);
      return {
        workspace: {
          users: stats.database?.users ?? 0,
          tasks: stats.database?.tasks ?? 0,
          workspaces: stats.database?.workspaces ?? 0,
          docs: 0, spaces: 0, messages: 0,
        },
        system: {
          uptimeSeconds: host.uptimeSeconds ?? 0,
          node: host.node ?? '',
          platform: `${host.platform ?? ''} ${host.arch ?? ''}`.trim(),
          memoryUsedMb: Math.round(usedMemory / 1_048_576),
          memoryTotalMb: Math.round(Number(host.totalMemory ?? 0) / 1_048_576),
          database: { ok: Boolean(stats.services?.postgres), sizePretty: stats.database?.size ?? '', connections: 0 },
          redis: { ok: true, keys: 0 },
          storage: {
            ok: Boolean(stats.services?.minio?.ok),
            objects: 0,
            usedPretty: formatBytes(Number(stats.database?.attachmentBytes ?? 0)),
          },
          ai: {
            ok: Boolean(stats.services?.ollama?.ok),
            chatModel: (stats.services?.ollama?.models?.[0]?.name ?? '').replace(/:latest$/, ''),
            embedModel: '',
          },
          whisper: { ok: Boolean(stats.services?.whisper), model: '' },
        },
        jobs: queues.jobs ?? [],
      };
    },
    queues: async () => (await request<any>('/admin/queues')).jobs ?? [],
    backups: async () => {
      const rows = await request<any[]>('/admin/backups');
      return (rows ?? []).map((row) => ({
        id: row.name, kind: 'db', status: 'completed',
        size_bytes: row.size, storage_key: row.name,
        started_at: parseStamp(row.name),
        finished_at: parseStamp(row.name),
      }));
    },
    users: async () => {
      const rows = await request<any[]>('/admin/users');
      return rows.map((row) => ({
        ...row,
        role: row.is_server_admin ? 'admin' : 'member',
        status: row.suspended ? 'suspended' : 'active',
      }));
    },
    runBackup: async () => request('/admin/backups', { method: 'POST', body: JSON.stringify({ kind: 'manual' }) }),
    cleanup: async () => request('/admin/cleanup', { method: 'POST', body: JSON.stringify({}) }),
  },
  dashboard: async () => request<any>(`/reports/overview?workspaceId=${workspaceId}`),
  members: async () => {
    const rows = await request<any[]>(`/members?workspaceId=${workspaceId}`);
    return rows.map((row) => ({
      ...row,
      title: row.member_title ?? row.title ?? null,
      role: row.role,
      capacity_hours_day: Number(row.capacity_hours_day ?? 8),
    })) as User[];
  },
  membersUpdate: async (userId, patch) => {
    await request(`/members/${userId}?workspaceId=${workspaceId}`, {
      method: 'PATCH', body: JSON.stringify(patch),
    });
  },
  membersInvite: async (email, role) => request('/members/invite', {
    method: 'POST', body: JSON.stringify({ workspaceId, email, role }),
  }),
  updateProfile: async (patch) => {
    await request('/auth/me', { method: 'PATCH', body: JSON.stringify(patch) });
  },
  views: async ({ type, id }) => {
    const res = await request<any>(`/views?${qs({ scopeType: type, scopeId: id })}`);
    return (res.views ?? []).map((view: any) => ({
      ...view,
      config: view.config ?? {},
      view_type: view.view_type,
      is_default: Boolean(view.is_default),
    })) as SavedView[];
  },
  saveView: async (input) => {
    const row = await request<any>('/views', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId, scopeType: input.scopeType, scopeId: input.scopeId,
        name: input.name, viewType: input.viewType, config: input.config ?? {},
      }),
    });
    return row as SavedView;
  },
  deleteView: async (id) => {
    await request(`/views/${id}`, { method: 'DELETE' });
  },
  automations: {
    list: async () => request<Automation[]>(`/automations?workspaceId=${workspaceId}`),
    update: async (id, patch) => {
      await request(`/automations/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });
    },
    create: async (input) => request<Automation>('/automations', {
      method: 'POST', body: JSON.stringify({ workspaceId, ...input }),
    }),
  },
  agents: {
    list: async () => request<AiAgent[]>(`/ai/agents?workspaceId=${workspaceId}`),
    run: async (id) => request(`/ai/agents/${id}/run`, { method: 'POST', body: JSON.stringify({ workspaceId }) }),
    create: async (input) => request<AiAgent>('/ai/agents', {
      method: 'POST', body: JSON.stringify({ workspaceId, ...input }),
    }),
  },
  files: {
    upload: async (file, filename, entity) => uploadFile(file, filename, entity.type, entity.id),
  },
  calls: {
    start: async (channelId) => request<any>('/calls', {
      method: 'POST', body: JSON.stringify({ workspaceId, channelId }),
    }),
    end: async (id) => { await request(`/calls/${id}/end`, { method: 'POST', body: JSON.stringify({}) }); },
    recording: async (id, attachmentId) => request(`/calls/${id}/recording`, {
      method: 'POST', body: JSON.stringify({ attachmentId }),
    }),
  },
  apiKeys: {
    list: async () => request<any[]>(`/api-keys?workspaceId=${workspaceId}`),
    create: async (name) => request<any>('/api-keys', {
      method: 'POST', body: JSON.stringify({ workspaceId, name }),
    }),
    revoke: async (id) => { await request(`/api-keys/${id}`, { method: 'DELETE' }); },
  },
  sessions: {
    list: async () => request<any[]>('/auth/sessions'),
    revoke: async (id) => { await request(`/auth/sessions/${id}`, { method: 'DELETE' }); },
  },
  customFields: {
    list: async () => (await request<any>(`/custom-fields?workspaceId=${workspaceId}`)).fields ?? [],
    create: async (input) => request('/custom-fields', {
      method: 'POST',
      body: JSON.stringify({ workspaceId, scopeType: 'workspace', ...input }),
    }),
  },
  createChannel: async (input) => request<Channel>('/channels', {
    method: 'POST', body: JSON.stringify({ workspaceId, name: input.name, kind: input.kind ?? 'channel', isPrivate: input.isPrivate, topic: input.topic }),
  }),
  createSpace: async (input) => request<Space>('/spaces', {
    method: 'POST',
    body: JSON.stringify({ workspaceId, name: input.name, key: input.key, color: input.color, privacy: input.privacy, icon: 'layers' }),
  }),
  createList: async (input) => request<Pick<List, 'id'>>('/lists', {
    method: 'POST', body: JSON.stringify({ workspaceId, ...input }),
  }),
};

// ── Demo adapter (no server required) ───────────────────────────────────────
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const uid = () => Math.random().toString(36).slice(2, 10);

const DEMO_AUTOMATIONS: Automation[] = [
  {
    id: 'a1', name: 'Move to In Review when PR opens', enabled: true,
    trigger: { event: 'github.pull_request.opened' },
    actions: [{ type: 'set_status', status: 'In Review' }],
    created_at: new Date(Date.now() - 12 * 864e5).toISOString(), total_runs: 48,
  },
  {
    id: 'a2', name: 'Notify reviewers on urgent tasks', enabled: true,
    trigger: { event: 'task.priority.changed', to: 'urgent' },
    actions: [{ type: 'post_message', channel: 'product-updates' }],
    created_at: new Date(Date.now() - 9 * 864e5).toISOString(), total_runs: 17,
  },
  {
    id: 'a3', name: 'Close stale tasks after 30 days', enabled: false,
    trigger: { event: 'schedule.daily' },
    conditions: [{ field: 'inactive_days', op: 'gte', value: 30 }],
    actions: [{ type: 'set_status', status: 'Closed' }],
    created_at: new Date(Date.now() - 30 * 864e5).toISOString(), total_runs: 3,
  },
];

const DEMO_AGENTS: AiAgent[] = [
  { id: 'ag1', name: 'Project pulse', kind: 'summarizer', instructions: 'Summarise workspace health, risks and blockers.', tools: ['tasks', 'docs'], created_at: new Date(Date.now() - 20 * 864e5).toISOString() },
  { id: 'ag2', name: 'Docs librarian', kind: 'custom', instructions: 'Flag stale or unverified wiki pages.', tools: ['docs'], created_at: new Date(Date.now() - 14 * 864e5).toISOString() },
];

let demoBoards: Whiteboard[] = [
  {
    id: 'wb1',
    title: 'Launch brainstorm',
    space_id: 'sp1',
    updated_at: new Date().toISOString(),
    scene: {
      elements: [
        { id: 's1', type: 'sticky', x: 80, y: 90, w: 150, h: 110, color: '#fde68a', text: 'Positioning: ship faster than Linear' },
        { id: 's2', type: 'sticky', x: 270, y: 140, w: 150, h: 110, color: '#bfdbfe', text: 'Launch checklist owner?' },
        { id: 's3', type: 'sticky', x: 470, y: 80, w: 150, h: 110, color: '#bbf7d0', text: 'Pricing page A/B test' },
      ],
    },
  },
];

function demoFilter(query: TaskQuery): Task[] {
  let tasks = demoState.tasks.filter((t) => {
    if (query.listId) return t.primary_list_id === query.listId;
    if (query.folderId) {
      const list = demoState.tasks.find((x) => x.primary_list_id);
      return t.folder_id === query.folderId;
    }
    if (query.spaceId) return t.space_id === query.spaceId;
    return true;
  });
  if (!query.includeSubtasks) tasks = tasks.filter((t) => !t.parent_task_id);
  if (!query.showClosed) tasks = tasks.filter((t) => t.status_bucket !== 'closed');
  if (query.search) {
    const term = query.search.toLowerCase();
    tasks = tasks.filter((t) => t.title.toLowerCase().includes(term) || t.custom_id?.toLowerCase().includes(term));
  }
  return tasks;
}

function pushActivity(task: Task, verb: string, extra?: Partial<ActivityEvent>) {
  demoState.activity.unshift({
    id: Date.now() + Math.random(),
    entity_type: 'task',
    entity_id: String(task.id),
    actor_id: DEMO_ME.id,
    actor_name: DEMO_ME.name,
    verb,
    created_at: new Date().toISOString(),
    ...extra,
  });
}

function demoAnswer(question: string): { answer: string; sources: AiSource[] } {
  const q = question.toLowerCase();
  const terms = q.split(/[^a-z0-9]+/).filter((w) => w.length > 3);
  const scored = demoState.tasks
    .map((task) => {
      const hay = `${task.title} ${task.description_text ?? ''} ${task.list_name ?? ''} ${task.assignees.map((a) => a.name).join(' ')}`.toLowerCase();
      const score = terms.reduce((acc, term) => acc + (hay.includes(term) ? 1 : 0), 0);
      return { task, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4);

  const docs = demoState.docs
    .map((doc) => ({ doc, score: terms.reduce((acc, t) => acc + ((doc.title + ' ' + (doc.content_text ?? '')).toLowerCase().includes(t) ? 1 : 0), 0) }))
    .filter((x) => x.score > 0)
    .slice(0, 2);

  const sources: AiSource[] = [
    ...scored.map(({ task, score }) => ({
      entityType: 'task', entityId: String(task.id), title: `${task.custom_id} · ${task.title}`,
      excerpt: task.description_text ?? task.title, score: score / 4,
    })),
    ...docs.map(({ doc, score }) => ({
      entityType: 'doc', entityId: doc.id, title: doc.title,
      excerpt: (doc.content_text ?? '').slice(0, 200), score: score / 4,
    })),
  ].slice(0, 6);

  const open = demoState.tasks.filter((t) => !t.parent_task_id && t.status_bucket !== 'closed' && t.status_bucket !== 'done');
  const overdue = open.filter((t) => t.due_date && new Date(t.due_date) < new Date());
  const urgent = open.filter((t) => t.priority === 'urgent' || t.priority === 'high');

  if (q.includes('block') || q.includes('risk') || q.includes('status') || q.includes('summary') || q.includes('health')) {
    return {
      answer: `Here’s the workspace picture from ${open.length} open tasks.\n\n• **Health:** launch work is concentrated in Product — 2 of 4 launch tasks are in review or blocked on approvals.\n• **Risk:** ${overdue.length} tasks are overdue and ${urgent.length} are high or urgent priority. "${overdue[0]?.title ?? 'No overdue task'}" is the most time-sensitive.\n• **Owners:** ${demoUsers.slice(0, 4).map((u) => `${u.name} (${demoState.tasks.filter((t) => t.assignees.some((a) => a.user_id === u.id) && t.status_bucket !== 'done').length})`).join(', ')}.\n• **Next action:** unblock pricing copy approval, then run the launch checklist sign-off.\n\nSources: ${sources.slice(0, 3).map((s, i) => `[${i + 1}] ${s.title}`).join(' · ') || 'workspace tasks'}.`,
      sources,
    };
  }

  if (!sources.length) {
    return {
      answer: `I searched tasks, docs and comments for “${question}” but found nothing with a strong match.\n\nTry a broader phrase, or open the Command Bar (⌘K) to search titles directly.`,
      sources: [],
    };
  }

  return {
    answer: `I found ${sources.length} relevant items in this workspace.\n\n${sources.slice(0, 3).map((s, i) => `**[${i + 1}] ${s.title}** — ${s.excerpt.slice(0, 160)}${s.excerpt.length > 160 ? '…' : ''}`).join('\n\n')}\n\nIn short: ${scored[0]?.task.title ?? 'the top result'} is the closest match. ${scored[0]?.task.assignees[0]?.name ? `${scored[0].task.assignees[0].name} owns it` : 'It is currently unassigned'}${scored[0]?.task.due_date ? ` and it is due ${new Date(scored[0].task.due_date).toLocaleDateString()}` : ''}.`,
    sources,
  };
}

const demoApi: YnkApi = {
  init: async () => ({ demo: true, user: DEMO_ME, workspace: DEMO_WORKSPACE }),
  login: async () => ({ user: DEMO_ME, workspaces: [DEMO_WORKSPACE] }),
  logout: async () => undefined,
  me: async () => clone(DEMO_ME),
  workspace: async () => clone(DEMO_WORKSPACE),
  tree: async () => clone(buildTree()),
  users: async () => clone(demoUsers),
  tasks: {
    list: async (query) => clone(demoFilter(query).sort((a, b) => (a.position ?? 0) - (b.position ?? 0))),
    get: async (id) => {
      const task = demoState.tasks.find((t) => t.id === id);
      if (!task) return null;
      return clone({
        ...task,
        fieldDefs: CUSTOM_FIELDS,
        subtasks: demoState.tasks.filter((t) => t.parent_task_id === id),
        comments: demoState.comments.filter((c) => c.entity_type === 'task' && c.entity_id === String(id)),
      });
    },
    create: async (input) => {
      const list = demoState.tasks.find((t) => t.primary_list_id === input.listId);
      const status = input.statusId
        ? { id: input.statusId, name: 'To Do', color: '#60a5fa', bucket: 'not_started' }
        : { id: 'st2', name: 'To Do', color: '#60a5fa', bucket: 'not_started' };
      const id = 8000 + Math.floor(Math.random() * 900);
      const task: Task = {
        id,
        custom_id: `YNK-${id}`,
        title: input.title,
        description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: input.fields?.description ?? '' }] }] },
        description_text: input.fields?.description ?? '',
        status_id: status.id, status_name: status.name, status_color: status.color,
        status_bucket: status.bucket,
        priority: input.fields?.priority ?? 'normal',
        task_type: input.fields?.task_type ?? 'task',
        due_date: input.fields?.due_date ?? addDays(new Date(), 3).toISOString(),
        start_date: new Date().toISOString(),
        time_estimate: input.fields?.time_estimate ?? 120,
        sprint_points: 2,
        primary_list_id: input.listId,
        list_name: list?.list_name ?? 'List',
        space_id: list?.space_id ?? 'sp1',
        space_name: list?.space_name ?? 'Product',
        position: -Date.now(),
        assignees: [{ user_id: DEMO_ME.id, name: DEMO_ME.name }],
        tags: [],
        customValues: {},
        subtasks: [],
        checklists: [],
        comments: [],
        created_at: new Date().toISOString(),
      };
      demoState.tasks.unshift(task);
      pushActivity(task, 'task.created', { new_value: { title: task.title } });
      return clone(task);
    },
    patch: async (id, patch) => {
      const task = demoState.tasks.find((t) => t.id === id);
      if (!task) throw new Error('Task not found');
      const before = { ...task };
      for (const [key, value] of Object.entries(patch)) {
        if (key === 'assignees' && Array.isArray(value)) {
          task.assignees = demoUsers.filter((u) => value.includes(u.id)).map((u) => ({ user_id: u.id, name: u.name, email: u.email }));
          continue;
        }
        if (key === 'tags' && Array.isArray(value)) {
          task.tags = DEMO_TAGS.filter((tag) => value.includes(tag.id));
          continue;
        }
        if (key === 'custom_fields') {
          task.customValues = { ...(task.customValues ?? {}), ...value };
          continue;
        }
        (task as any)[key] = value;
        if (key === 'status_id') {
          const status = ['st1', 'st2', 'st3', 'st4', 'st5', 'st6'].includes(String(value))
            ? demoSpaces[0].lists[0].statuses.find((s) => s.id === value)
            : undefined;
          if (status) {
            task.status_name = status.name;
            task.status_color = status.color;
            task.status_bucket = status.bucket;
            task.completed_at = status.bucket === 'done' || status.bucket === 'closed' ? new Date().toISOString() : null;
          }
        }
        if (key === 'list_id') {
          const list = demoSpaces.flatMap((s) => s.lists).find((l) => l.id === value);
          if (list) {
            task.primary_list_id = list.id;
            task.list_name = list.name;
            task.space_id = list.space_id;
            task.folder_id = list.folder_id ?? null;
          }
        }
      }
      task.updated_at = new Date().toISOString();
      pushActivity(task, 'task.updated', { old_value: before, new_value: patch });
      return clone(task);
    },
    remove: async (id) => {
      demoState.tasks = demoState.tasks.filter((t) => t.id !== id && t.parent_task_id !== id);
    },
    bulk: async (ids, action, payload) => {
      if (action === 'delete') {
        demoState.tasks = demoState.tasks.filter((t) => !ids.includes(t.id));
        return;
      }
      for (const id of ids) {
        const task = demoState.tasks.find((t) => t.id === id);
        if (!task) continue;
        if (payload?.patch?.statusId) {
          const status = demoSpaces[0].lists[0].statuses.find((s) => s.id === payload.patch.statusId);
          if (status) {
            task.status_id = status.id;
            task.status_name = status.name;
            task.status_color = status.color;
            task.status_bucket = status.bucket;
          }
        }
        if (payload?.patch?.priority) task.priority = payload.patch.priority;
        if (payload?.patch?.assignees) {
          task.assignees = demoUsers.filter((u) => payload.patch.assignees.includes(u.id)).map((u) => ({ user_id: u.id, name: u.name }));
        }
      }
    },
  },
  comments: {
    list: async (taskId) => clone(demoState.comments.filter((c) => c.entity_type === 'task' && c.entity_id === String(taskId))),
    add: async (taskId, text, opts) => {
      const comment: Comment = {
        id: uid(), entity_type: 'task', entity_id: String(taskId),
        author_id: DEMO_ME.id, author_name: DEMO_ME.name, body_text: text,
        resolved: false, assigned_to: opts?.assignedTo ?? null,
        created_at: new Date().toISOString(), reactions: [],
      };
      demoState.comments.push(comment);
      const task = demoState.tasks.find((t) => t.id === taskId);
      if (task) {
        task.commentCount = (task.commentCount ?? 0) + 1;
        pushActivity(task, 'comment.created', { new_value: { excerpt: text.slice(0, 120) } });
      }
      return clone(comment);
    },
    resolve: async (id, resolved) => {
      const comment = demoState.comments.find((c) => c.id === id);
      if (comment) comment.resolved = resolved;
    },
  },
  checklists: {
    toggle: async (_taskId, itemId, resolved) => {
      for (const task of demoState.tasks) {
        for (const checklist of task.checklists ?? []) {
          const item = checklist.items.find((i) => i.id === itemId);
          if (item) {
            item.resolved = resolved;
            const total = task.checklists!.reduce((a, c) => a + c.items.length, 0);
            const done = task.checklists!.reduce((a, c) => a + c.items.filter((i) => i.resolved).length, 0);
            task.checklist = { total, resolved: done };
            return;
          }
        }
      }
    },
    add: async (taskId, content) => {
      const task = demoState.tasks.find((t) => t.id === taskId);
      if (!task) return;
      task.checklists ??= [];
      if (!task.checklists.length) task.checklists.push({ id: uid(), title: 'Checklist', items: [] });
      task.checklists[0].items.push({ id: uid(), content, resolved: false });
      task.checklist = {
        total: task.checklists.reduce((a, c) => a + c.items.length, 0),
        resolved: task.checklists.reduce((a, c) => a + c.items.filter((i) => i.resolved).length, 0),
      };
    },
  },
  tags: async () => clone(DEMO_TAGS),
  views: async ({ id }) => clone((demoSavedViews[id] ?? []).map((v) => ({ ...v }))) as SavedView[],
  saveView: async (input) => {
    const view = {
      id: uid(), name: input.name, view_type: input.viewType,
      config: input.config ?? {}, is_default: false,
      scope_type: input.scopeType, scope_id: input.scopeId,
    } as SavedView;
    (demoSavedViews[input.scopeId] ??= []).push(view);
    return clone(view);
  },
  deleteView: async (id) => {
    for (const key of Object.keys(demoSavedViews)) {
      demoSavedViews[key] = demoSavedViews[key].filter((view) => view.id !== id);
    }
  },
  docs: {
    list: async () => clone(demoState.docs),
    get: async (id) => {
      const doc = demoState.docs.find((d) => d.id === id);
      return doc ? clone(doc) : null;
    },
    update: async (id, patch) => {
      const doc = demoState.docs.find((d) => d.id === id);
      if (doc) Object.assign(doc, patch, { updated_at: new Date().toISOString() });
    },
    create: async (title, parentDocId) => {
      const doc: Doc = {
        id: uid(), title, parent_doc_id: parentDocId ?? null, content_text: '',
        icon: 'file-text', updated_at: new Date().toISOString(), space_id: 'sp1',
      };
      demoState.docs.push(doc);
      return clone(doc);
    },
    verify: async (id, verified) => {
      const doc = demoState.docs.find((d) => d.id === id);
      if (doc) {
        doc.verified = verified;
        doc.verify_expires_at = verified ? new Date(Date.now() + 90 * 864e5).toISOString() : null;
      }
    },
  },
  channels: async () => clone(demoState.channels),
  messages: {
    list: async (channelId) => clone(demoState.messages.filter((m) => m.channel_id === channelId)),
    send: async (channelId, text, parentId) => {
      const message: Message = {
        id: uid(), channel_id: channelId, author_id: DEMO_ME.id, author_name: DEMO_ME.name,
        parent_message_id: parentId, body_text: text, created_at: new Date().toISOString(), reactions: [],
      };
      demoState.messages.push(message);
      return clone(message);
    },
    toTask: async (messageId, listId) => {
      const message = demoState.messages.find((m) => m.id === messageId);
      if (!message) return null;
      const task = await demoApi.tasks.create({ listId, title: message.body_text.slice(0, 120) });
      message.task_id = task.id;
      message.task_title = task.title;
      return task;
    },
  },
  goals: async () => clone(demoState.goals),
  createGoal: async ({ name, description, dueDate }) => {
    const goal: Goal = { id: uid(), name, description, due_date: dueDate, owner_name: DEMO_ME.name, color: '#6366f1', progress: 0, targets: [] };
    demoState.goals.unshift(goal);
    return goal;
  },
  removeGoal: async (id) => { demoState.goals = demoState.goals.filter((goal) => goal.id !== id); },
  goalsCheckin: async (goalId, targetId, currentValue) => {
    const goal = demoState.goals.find((g) => g.id === goalId);
    const target = goal?.targets.find((t) => t.id === targetId);
    if (target) target.current_value = currentValue;
    if (goal) {
      goal.progress = goal.targets.length
        ? Math.round(goal.targets.reduce((a, t) => {
            const span = t.target_value - t.start_value;
            return a + (span ? Math.max(0, Math.min(100, ((t.current_value - t.start_value) / span) * 100)) : 0);
          }, 0) / goal.targets.length)
        : 0;
    }
  },
  sprints: async () => clone(demoState.sprints),
  workload: async () => clone(demoWorkload),
  notifications: {
    list: async () => clone(demoState.notifications),
    patch: async (id, patch) => {
      const notification = demoState.notifications.find((n) => n.id === id);
      if (!notification) return;
      if (patch.read) notification.read_at = new Date().toISOString();
      if (patch.important !== undefined) notification.important = patch.important;
    },
    readAll: async () => {
      for (const notification of demoState.notifications) {
        notification.read_at = notification.read_at ?? new Date().toISOString();
      }
    },
  },
  activity: async (limit = 100) => clone(demoState.activity.slice(0, limit)),
  search: async (term) => {
    const t = term.toLowerCase();
    return {
      tasks: demoState.tasks.filter((task) => task.title.toLowerCase().includes(t) || task.custom_id?.toLowerCase().includes(t)).slice(0, 10)
        .map((task) => ({ id: task.id, title: task.title, custom_id: task.custom_id, status_name: task.status_name, status_color: task.status_color, list_name: task.list_name })),
      docs: demoState.docs.filter((d) => d.title.toLowerCase().includes(t) || d.content_text?.toLowerCase().includes(t)).slice(0, 6)
        .map((d) => ({ id: d.id, title: d.title, icon: d.icon, verified: d.verified })),
      people: demoUsers.filter((u) => u.name.toLowerCase().includes(t) || u.email.toLowerCase().includes(t)),
      channels: demoState.channels.filter((c) => c.name.toLowerCase().includes(t)).map((c) => ({ id: c.id, name: c.name, kind: c.kind })),
    };
  },
  ai: {
    chat: async (question) => demoAnswer(question),
    status: async () => ({
      ollama: { ok: true, models: ['llama3.1:8b', 'nomic-embed-text'] },
      whisper: { ok: true, model: 'small' },
      config: { provider: 'ollama', chatModel: 'llama3.1:8b', embedModel: 'nomic-embed-text' },
    }),
    reindex: async () => ({ ok: true, queued: true }),
  },
  time: {
    removeEntry: async (id) => {
      const entry = demoState.timeEntries.find((item) => item.id === id && item.user_id === DEMO_ME.id);
      if (!entry) return;
      demoState.timeEntries = demoState.timeEntries.filter((item) => item.id !== id);
      const task = demoState.tasks.find((item) => item.id === entry.task_id);
      if (task) task.time_tracked = Math.max(0, (task.time_tracked ?? 0) - entry.duration_seconds);
    },
    active: async () => (demoState.timer ? clone(demoState.timer) : null),
    start: async (taskId) => { demoState.timer = { taskId, startedAt: Date.now() }; },
    stop: async () => {
      if (demoState.timer) {
        const seconds = Math.round((Date.now() - demoState.timer.startedAt) / 1000);
        demoState.timeEntries.unshift({
          id: uid(), task_id: demoState.timer.taskId, user_id: DEMO_ME.id,
          duration_seconds: seconds, billable: true, started_at: new Date(demoState.timer.startedAt).toISOString(), notes: '',
        });
        const task = demoState.tasks.find((t) => t.id === demoState.timer!.taskId);
        if (task) task.time_tracked = (task.time_tracked ?? 0) + seconds;
        demoState.timer = null;
      }
    },
    entries: async () => clone(demoState.timeEntries.map((entry) => {
      const task = demoState.tasks.find((t) => t.id === entry.task_id);
      const user = demoUsers.find((u) => u.id === entry.user_id);
      const endedAt = new Date(Date.parse(entry.started_at) + entry.duration_seconds * 1000).toISOString();
      return { ...entry, ended_at: endedAt, task_title: task?.title ?? null, task_custom_id: task?.custom_id ?? null, user_name: user?.name ?? null };
    })),
    taskEntries: async (taskId) => clone(demoState.timeEntries
      .filter((entry) => entry.task_id === taskId)
      .map((entry) => ({ ...entry, task_title: demoState.tasks.find((t) => t.id === taskId)?.title ?? null, user_name: DEMO_ME.name }))),
    log: async (input) => {
      demoState.timeEntries.unshift({
        id: uid(), task_id: input.taskId, user_id: DEMO_ME.id,
        duration_seconds: Math.round(input.minutes * 60), billable: input.billable ?? true,
        started_at: new Date().toISOString(), notes: input.notes ?? '',
      });
      const task = demoState.tasks.find((t) => t.id === input.taskId);
      if (task) task.time_tracked = (task.time_tracked ?? 0) + Math.round(input.minutes * 60);
    },
  },
  whiteboards: {
    list: async () => clone(demoBoards),
    create: async (title) => {
      const board: Whiteboard = { id: uid(), title, scene: { elements: [] }, updated_at: new Date().toISOString() };
      demoBoards.push(board);
      return clone(board);
    },
    get: async (id) => clone(demoBoards.find((b) => b.id === id) ?? null),
    update: async (id, patch) => {
      const board = demoBoards.find((b) => b.id === id);
      if (board) Object.assign(board, patch, { updated_at: new Date().toISOString() });
    },
  },
  admin: {
    stats: async () => {
      const tasks = demoState.tasks;
      return {
        workspace: { users: demoUsers.length, spaces: demoSpaces.length, tasks: tasks.length, docs: demoState.docs.length, messages: demoState.messages.length },
        system: {
          uptimeSeconds: 4 * 86400 + 3600 * 7,
          node: 'v24.22.1', platform: 'linux x64', memoryUsedMb: 412, memoryTotalMb: 8192,
          database: { ok: true, sizePretty: '86 MB', connections: 7 },
          redis: { ok: true, keys: 128 },
          storage: { ok: true, objects: demoState.tasks.filter((t) => t.attachments?.length).length, usedPretty: '1.4 GB' },
          ai: { ok: true, chatModel: 'llama3.1:8b', embedModel: 'nomic-embed-text' },
          whisper: { ok: true, model: 'small' },
        },
        jobs: [
          { queue: 'automations', waiting: 0, active: 0, completed: 312, failed: 2 },
          { queue: 'notifications', waiting: 1, active: 1, completed: 1284, failed: 0 },
          { queue: 'embeddings', waiting: 4, active: 1, completed: 986, failed: 3 },
          { queue: 'transcriptions', waiting: 0, active: 0, completed: 24, failed: 1 },
        ],
      };
    },
    queues: async () => [
      { queue: 'automations', waiting: 0, active: 0, completed: 312, failed: 2 },
      { queue: 'notifications', waiting: 1, active: 1, completed: 1284, failed: 0 },
      { queue: 'embeddings', waiting: 4, active: 1, completed: 986, failed: 3 },
      { queue: 'transcriptions', waiting: 0, active: 0, completed: 24, failed: 1 },
    ],
    backups: async () => ([{
      id: 'bk-1', kind: 'daily', status: 'completed', size_bytes: 42_949_672,
      storage_key: 'backups/ynk-2026-12-04.dump', started_at: new Date(Date.now() - 6 * 3600e3).toISOString(), finished_at: new Date(Date.now() - 5.9 * 3600e3).toISOString(),
    }]),
    users: async () => clone(demoUsers),
    runBackup: async () => ({ ok: true }),
    cleanup: async () => ({ ok: true, removed: 12 }),
  },
  dashboard: async () => {
    const tasks = demoState.tasks.filter((t) => !t.parent_task_id);
    const done = tasks.filter((t) => t.status_bucket === 'done' || t.status_bucket === 'closed');
    const overdue = tasks.filter((t) => t.due_date && !t.completed_at && new Date(t.due_date) < new Date());
    const grouped = Object.entries(
      tasks.reduce<Record<string, number>>((acc, t) => {
        const key = t.status_name ?? 'None';
        acc[key] = (acc[key] ?? 0) + 1;
        return acc;
      }, {}),
    ).map(([label, count]) => ({ label, count, color: tasks.find((t) => t.status_name === label)?.status_color }));
    return {
      totals: {
        total: tasks.length,
        done: done.length,
        overdue: overdue.length,
        completionRate: Math.round((done.length / tasks.length) * 100),
        estimateMinutes: tasks.reduce((a, t) => a + Number(t.time_estimate ?? 0), 0),
        trackedSeconds: demoState.timeEntries.reduce((a, e) => a + Number(e.duration_seconds), 0),
      },
      statusBreakdown: grouped,
      activity: Array.from({ length: 14 }).map((_, i) => ({
        day: addDays(new Date(), -(13 - i)).toISOString().slice(0, 10),
        count: 3 + Math.round(6 * Math.abs(Math.sin(i * 1.3))),
      })),
      velocity: demoSprints.filter((s) => s.status === 'completed').reverse().map((s) => ({
        label: s.name.split(' · ')[0], committed: s.points_committed, completed: s.points_completed,
      })),
    };
  },
  apiKeys: {
    list: async () => [],
    create: async (name) => ({ key: `ynk_${uid()}${uid()}`, prefix: 'ynk_demo', note: `Demo key for ${name}` }),
    revoke: async () => undefined,
  },
  sessions: {
    list: async () => ([{
      id: 'demo-session', user_agent: navigator.userAgent, ip: '127.0.0.1',
      created_at: new Date(Date.now() - 2 * 864e5).toISOString(), current: true,
      expires_at: new Date(Date.now() + 25 * 864e5).toISOString(),
    }]),
    revoke: async () => undefined,
  },
  customFields: {
    list: async () => clone(CUSTOM_FIELDS) as CustomFieldDef[],
    create: async (input) => {
      const field = {
        id: uid(), name: input.name, field_type: input.fieldType,
        config: input.config ?? {}, position: CUSTOM_FIELDS.length, scope_type: 'workspace',
      };
      (CUSTOM_FIELDS as any[]).push(field);
      return field;
    },
  },
  createChannel: async (input) => {
    const channel: Channel = {
      id: uid(), name: input.name, kind: input.kind ?? 'channel',
      topic: input.topic ?? null, is_private: Boolean(input.isPrivate), unread: 0,
    };
    demoState.channels.push(channel);
    return clone(channel);
  },
  createSpace: async (input) => {
    const space: Space = {
      id: uid(), name: input.name, key: input.key, icon: 'layers',
      color: input.color ?? '#6366f1', privacy: input.privacy ?? 'public',
      folders: [], lists: [],
    };
    demoSpaces.push(space);
    return clone(space);
  },
  createList: async ({ spaceId, name }) => {
    const space = demoSpaces.find((item) => item.id === spaceId);
    if (!space) throw new Error('Space not found');
    const list: List = { id: uid(), space_id: spaceId, name, statuses: space.lists[0]?.statuses ?? STATUSES };
    space.lists.push(list);
    return list;
  },
  members: async () => clone(demoUsers),
  membersUpdate: async (userId, patch) => {
    const user = demoUsers.find((u) => u.id === userId);
    if (!user) return;
    if (patch.role) user.role = patch.role;
    if (patch.capacityHoursDay !== undefined) user.capacity_hours_day = patch.capacityHoursDay;
    if (patch.title !== undefined) user.title = patch.title;
  },
  membersInvite: async (email, role) => {
    const user = { id: uid(), name: email.split('@')[0], email, role } as User;
    demoUsers.push(user);
    return { ok: true, user: clone(user) };
  },
  updateProfile: async (patch) => {
    if (patch.name) DEMO_ME.name = patch.name;
    if (patch.email) DEMO_ME.email = patch.email;
  },
  automations: {
    list: async () => clone(DEMO_AUTOMATIONS),
    update: async (id, patch) => {
      const automation = DEMO_AUTOMATIONS.find((a) => a.id === id);
      if (automation && patch.enabled !== undefined) automation.enabled = patch.enabled;
      if (automation && patch.name) automation.name = patch.name;
    },
    create: async (input) => {
      const automation: Automation = {
        id: uid(), name: input.name ?? 'New automation', enabled: true,
        trigger: input.trigger ?? { event: 'task_created' },
        actions: input.actions ?? [{ type: 'notify' }],
        conditions: input.conditions ?? [],
        created_at: new Date().toISOString(),
      };
      DEMO_AUTOMATIONS.push(automation);
      return clone(automation);
    },
  },
  agents: {
    list: async () => clone(DEMO_AGENTS),
    run: async () => ({ ok: true, queued: true }),
    create: async (input) => {
      const agent = { id: uid(), name: input.name ?? 'Agent', kind: input.kind ?? 'custom', instructions: input.instructions ?? '', created_at: new Date().toISOString() } as AiAgent;
      DEMO_AGENTS.push(agent);
      return clone(agent);
    },
  },
  files: {
    upload: async (file, filename, entity) => {
      const attachment = {
        id: uid(), filename, mime_type: (file as File).type ?? 'application/octet-stream',
        size_bytes: (file as Blob).size, entity_type: entity.type, entity_id: entity.id,
        url: URL.createObjectURL(file as Blob), created_at: new Date().toISOString(),
      };
      const task = demoState.tasks.find((t) => String(t.id) === String(entity.id));
      if (task) (task.attachments ??= []).push(attachment as any);
      return clone(attachment);
    },
  },
  calls: {
    start: async (channelId) => ({
      call: {
        id: uid(), channel_id: channelId, started_at: new Date().toISOString(),
        participants: [{ userId: DEMO_ME.id, joinedAt: new Date().toISOString() }],
      } as CallSession,
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] as IceServer[],
    }),
    end: async () => undefined,
    recording: async () => ({ ok: true }),
  },
};

export const api: YnkApi = new Proxy({} as YnkApi, {
  get(_target, prop: string) {
    return (demoMode ? (demoApi as any) : (realApi as any))[prop];
  },
});

export async function initApi(): Promise<{ demo: boolean; user?: any; workspace?: any }> {
  const result = await realApi.init();
  demoMode = result.demo;
  return result;
}

export { demoApi, realApi };
export const USERS = demoUsers;
export const STATUSES = demoSpaces[0].lists[0].statuses;
export const TASKS = demoTasks;
