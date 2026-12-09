import { FastifyInstance } from 'fastify';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { csvCell } from '../lib/csv';
import { z } from 'zod';
import { one, q } from '../db';
import { badRequest, notFound, parse, uuidParam } from '../lib/http';
import { requireCompanyAdmin, requireTaskAccess } from '../lib/permissions';
import { assertPublicHttpUrl } from '../lib/security';
import { canonicalEvent, runAutomation } from '../lib/automation';
import { sha256 } from '../lib/auth';


/** Verify a Git provider webhook: GitHub/Gitea HMAC-SHA256 of the raw body, or GitLab's shared token. */
function verifyGitSignature(req: any, secret: string): boolean {
  if (!secret) return false;
  const safeEqual = (a: string, b: string) => {
    const x = Buffer.from(a); const y = Buffer.from(b);
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  };
  const github = req.headers['x-hub-signature-256'] as string | undefined;
  const gitea = req.headers['x-gitea-signature'] as string | undefined;
  const gitlab = req.headers['x-gitlab-token'] as string | undefined;
  const raw: string = typeof req.rawBody === 'string' ? req.rawBody : '';
  const expected = crypto.createHmac('sha256', secret).update(raw).digest('hex');
  if (github) return safeEqual(github.replace(/^sha256=/, ''), expected);
  if (gitea) return safeEqual(gitea, expected);
  if (gitlab) return safeEqual(gitlab, secret);
  return false;
}

export default async function automationRoutes(app: FastifyInstance) {
  app.get('/automations', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId } = req.query as { workspaceId: string };
    await requireCompanyAdmin(req.user.sub, workspaceId);
    return q(
      `SELECT a.*, u.name AS created_by_name,
              (SELECT count(*) FROM automation_runs r WHERE r.automation_id=a.id) AS total_runs
       FROM automations a LEFT JOIN users u ON u.id=a.created_by
       WHERE a.workspace_id=$1 ORDER BY a.created_at DESC`, [workspaceId],
    );
  });

  app.post('/automations', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({
        workspaceId: z.string().uuid(), name: z.string().min(1),
        scopeType: z.enum(['workspace', 'space', 'folder', 'list']).optional(),
        scopeId: z.string().uuid().nullable().optional(),
        trigger: z.object({ event: z.string() }).passthrough(),
        conditions: z.array(z.object({ field: z.string(), op: z.string(), value: z.unknown().optional() })).optional(),
        actions: z.array(z.object({ type: z.string() }).passthrough()).min(1),
      }),
      req.body,
    );
    await requireCompanyAdmin(req.user.sub, body.workspaceId);
    return one(
      `INSERT INTO automations (workspace_id, scope_type, scope_id, name, trigger, conditions, actions, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [
        body.workspaceId, body.scopeType ?? 'space', body.scopeId ?? null, body.name,
        JSON.stringify({ ...body.trigger, event: canonicalEvent(body.trigger.event) }), JSON.stringify(body.conditions ?? []),
        JSON.stringify(body.actions), req.user.sub,
      ],
    );
  });

  app.patch('/automations/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const automation = await one<any>('SELECT * FROM automations WHERE id=$1', [id]);
    if (!automation) throw notFound();
    await requireCompanyAdmin(req.user.sub, automation.workspace_id);
    const body = parse(
      z.object({
        name: z.string().optional(), enabled: z.boolean().optional(),
        trigger: z.record(z.any()).optional(), conditions: z.array(z.record(z.any())).optional(),
        actions: z.array(z.record(z.any())).optional(),
      }),
      req.body,
    );
    if (body.name) await q('UPDATE automations SET name=$1 WHERE id=$2', [body.name, id]);
    if (body.enabled !== undefined) await q('UPDATE automations SET enabled=$1 WHERE id=$2', [body.enabled, id]);
    if (body.trigger) {
      const trigger = typeof body.trigger.event === 'string'
        ? { ...body.trigger, event: canonicalEvent(body.trigger.event) }
        : body.trigger;
      await q('UPDATE automations SET trigger=$1::jsonb WHERE id=$2', [JSON.stringify(trigger), id]);
    }
    if (body.conditions) await q('UPDATE automations SET conditions=$1::jsonb WHERE id=$2', [JSON.stringify(body.conditions), id]);
    if (body.actions) await q('UPDATE automations SET actions=$1::jsonb WHERE id=$2', [JSON.stringify(body.actions), id]);
    return one('SELECT * FROM automations WHERE id=$1', [id]);
  });

  app.delete('/automations/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const automation = await one<any>('SELECT workspace_id FROM automations WHERE id=$1', [id]);
    if (!automation) throw notFound();
    await requireCompanyAdmin(req.user.sub, automation.workspace_id);
    await q('DELETE FROM automations WHERE id=$1', [id]);
    return { ok: true };
  });

  app.get('/automations/:id/runs', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const automation = await one<any>('SELECT workspace_id FROM automations WHERE id=$1', [id]);
    if (!automation) throw notFound();
    await requireCompanyAdmin(req.user.sub, automation.workspace_id);
    return q('SELECT * FROM automation_runs WHERE automation_id=$1 ORDER BY created_at DESC LIMIT 100', [id]);
  });

  app.post('/automations/:id/test', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const automation = await one<any>('SELECT * FROM automations WHERE id=$1', [id]);
    if (!automation) throw notFound();
    await requireCompanyAdmin(req.user.sub, automation.workspace_id);
    const body = parse(z.object({ taskId: z.coerce.number() }), req.body);
    const task = await one<any>(
      `SELECT t.*, s.name AS status_name, s.bucket AS status_bucket,
              (SELECT coalesce(json_agg(json_build_object('userId', a.user_id)), '[]'::json)
                 FROM task_assignees a WHERE a.task_id=t.id) AS assignees
       FROM tasks t LEFT JOIN statuses s ON s.id=t.status_id WHERE t.id=$1`, [body.taskId],
    );
    if (!task) throw badRequest('Task not found');
    return runAutomation(id, {
      workspaceId: automation.workspace_id,
      task, taskId: body.taskId, actorId: req.user.sub,
    });
  });

  // ── Outbound webhooks ─────────────────────────────────────────────────────
  app.get('/webhooks', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId } = req.query as { workspaceId: string };
    await requireCompanyAdmin(req.user.sub, workspaceId);
    return q('SELECT id, workspace_id, name, url, events, active, last_status, last_fired_at, created_at FROM webhooks WHERE workspace_id=$1 ORDER BY created_at DESC', [workspaceId]);
  });

  app.post('/webhooks', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({ workspaceId: z.string().uuid(), name: z.string(), url: z.string().url(), events: z.array(z.string()).optional() }),
      req.body,
    );
    await requireCompanyAdmin(req.user.sub, body.workspaceId);
    await assertPublicHttpUrl(body.url);
    const secret = crypto.randomBytes(24).toString('hex');
    return one(
      `INSERT INTO webhooks (workspace_id, name, url, secret, events) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [body.workspaceId, body.name, body.url, secret, body.events ?? ['task.created', 'task.status_changed']],
    );
  });

  app.delete('/webhooks/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    await requireCompanyAdmin(req.user.sub, (await one<any>('SELECT workspace_id FROM webhooks WHERE id=$1', [id]))?.workspace_id);
    await q('DELETE FROM webhooks WHERE id=$1', [id]);
    return { ok: true };
  });

  // ── API keys ──────────────────────────────────────────────────────────────
  app.get('/api-keys', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId } = req.query as { workspaceId: string };
    await requireCompanyAdmin(req.user.sub, workspaceId);
    return q(
      `SELECT id, name, prefix, scopes, last_used_at, expires_at, revoked_at, created_at
       FROM api_keys WHERE workspace_id=$1 ORDER BY created_at DESC`, [workspaceId],
    );
  });

  app.post('/api-keys', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({ workspaceId: z.string().uuid(), name: z.string(), scopes: z.array(z.string()).optional() }),
      req.body,
    );
    await requireCompanyAdmin(req.user.sub, body.workspaceId);
    const raw = `ynk_${crypto.randomBytes(24).toString('base64url')}`;
    const prefix = raw.slice(0, 12);
    await q(
      `INSERT INTO api_keys (workspace_id, user_id, name, prefix, key_hash, scopes)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [body.workspaceId, req.user.sub, body.name, prefix, sha256(raw), body.scopes ?? ['read', 'write']],
    );
    return { key: raw, prefix, note: 'Copy this key now — it is stored hashed and cannot be shown again.' };
  });

  app.delete('/api-keys/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const key = await one<any>('SELECT workspace_id FROM api_keys WHERE id=$1', [id]);
    if (!key) throw notFound();
    await requireCompanyAdmin(req.user.sub, key.workspace_id);
    await q('UPDATE api_keys SET revoked_at=now() WHERE id=$1', [id]);
    return { ok: true };
  });

  // ── Git integration webhooks (GitHub / GitLab / Bitbucket / Gitea) ───────
  app.post('/git/integrations', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({
        workspaceId: z.string().uuid(), provider: z.enum(['github', 'gitlab', 'bitbucket', 'gitea']),
        repository: z.string(), accessToken: z.string().optional(),
      }),
      req.body,
    );
    await requireCompanyAdmin(req.user.sub, body.workspaceId);
    const secret = crypto.randomBytes(24).toString('hex');
    const row = await one<any>(
      `INSERT INTO git_integrations (workspace_id, provider, repository, webhook_secret)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (workspace_id, provider, repository)
       DO UPDATE SET webhook_secret=EXCLUDED.webhook_secret RETURNING *`,
      [body.workspaceId, body.provider, body.repository, secret],
    );
    return {
      integration: { ...row, webhook_secret: undefined },
      webhookUrl: `/api/integrations/git/${body.provider}/webhook`,
      webhookSecret: secret,
    };
  });

  // Public, signature-verified receiver.
  // The Git webhook is public by nature, so it must prove who is calling. It lives in its own
  // encapsulated scope so we can keep the RAW request body (a signature is over exact bytes).
  await app.register(async (hook) => {
    hook.addContentTypeParser('application/json', { parseAs: 'string' }, (req: any, body: string, done) => {
      req.rawBody = body;
      try { done(null, JSON.parse(body)); } catch (err) { done(err as Error, undefined); }
    });
    hook.post('/integrations/git/:provider/webhook', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req: any, reply) => {
    const { provider } = req.params as { provider: string };
    const payload = req.body as any;
    const repository = payload?.repository?.full_name ?? payload?.repository?.name ?? payload?.project?.path_with_namespace ?? '';
    const integration = await one<any>(
      `SELECT * FROM git_integrations WHERE provider=$1 AND repository=$2 AND active`,
      [provider, repository],
    );
    if (!integration) return reply.code(202).send({ ok: true, ignored: 'no integration for repository' });
    if (!verifyGitSignature(req, integration.webhook_secret)) {
      return reply.code(401).send({ ok: false, error: 'invalid signature' });
    }

    const text = JSON.stringify(payload);
    const taskIds = [...text.matchAll(/YNK-(\d+)/gi)].map((m) => Number(m[1]));
    // Only tasks that belong to the integration's own workspace may be linked or moved.
    const candidateIds = [...new Set(taskIds)].filter((n) => Number.isSafeInteger(n)).slice(0, 50);
    const uniqueTaskIds = candidateIds.length
      ? (await q<{ id: string }>('SELECT id FROM tasks WHERE id = ANY($1::bigint[]) AND workspace_id=$2', [candidateIds, integration.workspace_id])).map((r) => Number(r.id))
      : [];
    const pr = payload?.pull_request ?? payload?.object_attributes ?? payload?.merge_request ?? null;
    const kind = pr ? 'pr' : payload?.commits ? 'commit' : 'branch';
    const state = String(pr?.state ?? (pr?.merged ? 'merged' : 'open'));

    for (const taskId of uniqueTaskIds.slice(0, 20)) {
      await q(
        `INSERT INTO git_links (workspace_id, provider, repository, task_id, kind, external_id, title, url, state, payload)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (provider, repository, kind, external_id)
         DO UPDATE SET state=EXCLUDED.state, payload=EXCLUDED.payload, updated_at=now()`,
        [
          integration.workspace_id, provider, repository, taskId, kind,
          String(pr?.number ?? payload?.after ?? payload?.ref ?? 'unknown'),
          pr?.title ?? payload?.head_commit?.message?.slice(0, 200) ?? null,
          pr?.html_url ?? pr?.url ?? null, state, JSON.stringify(payload).slice(0, 20_000),
        ],
      );
      if (pr && (state === 'merged' || state === 'closed')) {
        const doneStatus = await one<{ id: string }>(
          `SELECT s.id FROM statuses s JOIN tasks t ON t.workspace_id=s.workspace_id
           WHERE t.id=$1 AND s.bucket='done' ORDER BY s.position LIMIT 1`, [taskId],
        );
        if (doneStatus) await q('UPDATE tasks SET status_id=$1, completed_at=now() WHERE id=$2', [doneStatus.id, taskId]);
      }
    }
    return { ok: true, linkedTasks: uniqueTaskIds };
  });
  });

  app.get('/tasks/:id/git', { preHandler: [app.authenticate] }, async (req) => {
    const id = Number((req.params as any).id);
    if (!Number.isInteger(id)) throw badRequest('Invalid task id');
    await requireTaskAccess(req.user.sub, id, 'view');
    return q('SELECT * FROM git_links WHERE task_id=$1 ORDER BY created_at DESC', [id]);
  });

  // ── Audit log ─────────────────────────────────────────────────────────────
  app.get('/audit-logs/export', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { workspaceId } = parse(z.object({ workspaceId: z.string().uuid() }), req.query);
    await requireCompanyAdmin(req.user.sub, workspaceId);
    const snapshot = await one<{ id: string }>('SELECT coalesce(max(id),0)::text AS id FROM audit_logs WHERE workspace_id=$1', [workspaceId]);
    async function* rows() {
      yield 'timestamp,actor,action,entity_type,entity_id\r\n';
      let cursor = snapshot?.id ?? '0';
      while (true) {
        const events = await q<{ id: string; created_at: Date; actor: string | null; action: string; entity_type: string; entity_id: string }>(
          `SELECT a.id::text,a.created_at,u.name AS actor,a.action,a.entity_type,a.entity_id
           FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_id
           WHERE a.workspace_id=$1 AND a.id<=$2::bigint ORDER BY a.id DESC LIMIT 500`, [workspaceId, cursor],
        );
        for (const e of events) yield [e.created_at.toISOString(), e.actor ?? 'System', e.action, e.entity_type, e.entity_id].map(csvCell).join(',') + '\r\n';
        if (events.length < 500) return;
        cursor = (BigInt(events[events.length - 1].id) - 1n).toString();
      }
    }
    return reply.type('text/csv; charset=utf-8').header('Content-Disposition', 'attachment; filename="ynk-audit-log.csv"').send(Readable.from(rows()));
  });

  app.get('/audit-logs', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId, limit } = req.query as Record<string, string>;
    await requireCompanyAdmin(req.user.sub, workspaceId);
    return q(
      `SELECT a.*, u.name AS actor_name FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_id
       WHERE a.workspace_id=$1 ORDER BY a.created_at DESC LIMIT $2`,
      [workspaceId, Math.min(Number(limit ?? 200), 1000)],
    );
  });
}
