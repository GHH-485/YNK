import { q } from '../db';
import { publish } from '../redis';
import { addJob, Q } from '../queues';
import { pushPublicKey } from '../services/push';

export interface ActivityInput {
  workspaceId: string;
  entityType: string;
  entityId: string | number;
  actorId?: string | null;
  verb: string;
  field?: string | null;
  oldValue?: unknown;
  newValue?: unknown;
  meta?: Record<string, unknown>;
}

export async function logActivity(input: ActivityInput): Promise<void> {
  await q(
    `INSERT INTO activity_events
      (workspace_id, entity_type, entity_id, actor_id, verb, field, old_value, new_value, meta)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      input.workspaceId,
      input.entityType,
      String(input.entityId),
      input.actorId ?? null,
      input.verb,
      input.field ?? null,
      input.oldValue === undefined ? null : JSON.stringify(input.oldValue),
      input.newValue === undefined ? null : JSON.stringify(input.newValue),
      JSON.stringify(input.meta ?? {}),
    ],
  );
  await publish(`activity:${input.workspaceId}`, {
    type: 'activity',
    entityType: input.entityType,
    entityId: input.entityId,
    verb: input.verb,
    actorId: input.actorId,
    at: new Date().toISOString(),
  });
}

export interface NotifyInput {
  workspaceId: string;
  userIds: string[];
  kind: string;
  title: string;
  body?: string;
  entityType?: string;
  entityId?: string | number;
  actorId?: string | null;
  important?: boolean;
}

export async function notify(input: NotifyInput): Promise<void> {
  const targets = [...new Set(input.userIds.filter(Boolean))];
  if (!targets.length) return;
  const values: unknown[] = [];
  const tuples = targets.map((userId, i) => {
    const base = i * 8;
    values.push(
      input.workspaceId,
      userId,
      input.kind,
      input.title,
      input.body ?? null,
      input.entityType ?? null,
      input.entityId != null ? String(input.entityId) : null,
      input.actorId ?? null,
    );
    return `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7},$${base + 8},${
      input.important ? 'true' : 'false'
    })`;
  });
  await q(
    `INSERT INTO notifications
      (workspace_id, user_id, kind, title, body, entity_type, entity_id, actor_id, important)
     VALUES ${tuples.join(',')}`,
    values,
  );
  for (const userId of targets) {
    await publish(`user:${userId}`, {
      type: 'notification',
      title: input.title,
      body: input.body,
      kind: input.kind,
      entityType: input.entityType,
      entityId: input.entityId,
    });
  }
  if (pushPublicKey) await addJob(Q.notifications, 'web-push', { workspaceId: input.workspaceId, targets });
}

export async function mentionTargets(workspaceId: string, text: string): Promise<string[]> {
  const emails = [...text.matchAll(/@([\w.+-]+@[\w.-]+)/g)].map((m) => m[1]);
  const names = [...text.matchAll(/(?:^|\s)@([a-zA-Z][\w.-]{1,40})/g)]
    .map((m) => m[1])
    .filter((n) => !n.includes('@'));
  if (!emails.length && !names.length) return [];
  const rows = await q<{ id: string }>(
    `SELECT u.id FROM users u
     JOIN workspace_members m ON m.user_id = u.id
     WHERE m.workspace_id = $1
       AND (u.email = ANY($2) OR u.name = ANY($3))`,
    [workspaceId, emails, names],
  );
  return rows.map((r) => r.id);
}
