import { FastifyInstance, FastifyRequest } from 'fastify';
import os from 'node:os';
import path from 'node:path';
import { mkdir, readFile, readdir, stat, statfs, unlink } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import { one, q, scalar, tx } from '../db';
import { env } from '../env';
import { forbidden, notFound, parse, uuidParam } from '../lib/http';
import { requireDeveloper as requireServerAdmin, requireWorkspaceAccess, workspaceFeatures } from '../lib/permissions';

const exec = promisify(execFile);

async function dirSize(dir: string): Promise<number> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    let total = 0;
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) total += await dirSize(full);
      else total += (await stat(full)).size;
    }
    return total;
  } catch {
    return 0;
  }
}

export default async function adminRoutes(app: FastifyInstance) {
  app.route({
    method: 'GET',
    url: '/superadmin',
    preHandler: [app.authenticate],
    handler: platformStats,
  });
  app.get('/admin/stats', { preHandler: [app.authenticate] }, platformStats);

  async function platformStats(req: FastifyRequest) {
    await requireServerAdmin(req.user.sub);
    const [dbSize, workspaceCount, userCount, taskCount, attachmentBytes, recentActivity, roleCount, build] = await Promise.all([
      scalar<string>(`SELECT pg_size_pretty(pg_database_size(current_database()))`),
      scalar<string>('SELECT count(*)::text FROM workspaces WHERE deleted_at IS NULL'),
      scalar<string>('SELECT count(*)::text FROM users WHERE deleted_at IS NULL'),
      scalar<string>('SELECT count(*)::text FROM tasks WHERE deleted_at IS NULL'),
      scalar<string>('SELECT coalesce(sum(size_bytes),0)::text FROM attachments WHERE deleted_at IS NULL'),
      q(`SELECT e.id, w.name AS company, e.action, u.name AS actor, e.created_at
         FROM (
           SELECT 'activity:' || id AS id, workspace_id, actor_id, verb AS action, created_at FROM activity_events
           UNION ALL
           SELECT 'audit:' || id AS id, workspace_id, actor_id, action, created_at FROM audit_logs
         ) e LEFT JOIN workspaces w ON w.id=e.workspace_id LEFT JOIN users u ON u.id=e.actor_id
         WHERE e.workspace_id IS NULL OR (w.id IS NOT NULL AND w.deleted_at IS NULL)
         ORDER BY e.created_at DESC, e.id DESC LIMIT 20`),
      scalar<string>('SELECT count(*)::text FROM custom_roles r JOIN workspaces w ON w.id=r.workspace_id WHERE w.deleted_at IS NULL'),
      readFile(path.join(__dirname, '../../package.json'), 'utf8')
        .then((file) => JSON.parse(file).version as string).catch(() => null),
    ]);

    let disk: any = null;
    try {
      const fsStat = await statfs(env.BACKUP_DIR);
      disk = {
        total: fsStat.blocks * fsStat.bsize,
        free: fsStat.bavail * fsStat.bsize,
        used: (fsStat.blocks - fsStat.bavail) * fsStat.bsize,
      };
    } catch {
      disk = null;
    }

    let ollama: any = { ok: false, models: [] };
    try {
      const res = await fetch(`${env.OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(2500) });
      if (res.ok) {
        const data: any = await res.json();
        ollama = { ok: true, models: (data.models ?? []).map((m: any) => ({ name: m.name, size: m.size })) };
      }
    } catch { /* offline */ }

    let minio: any = { ok: false };
    try {
      const res = await fetch(`${env.S3_ENDPOINT}/minio/health/live`, { signal: AbortSignal.timeout(2500) });
      minio = { ok: res.ok };
    } catch { /* offline */ }

    const cpus = os.cpus();
    return {
      host: {
        platform: os.platform(),
        arch: os.arch(),
        hostname: os.hostname(),
        uptimeSeconds: os.uptime(),
        cpuModel: cpus[0]?.model ?? 'unknown',
        cpuCores: cpus.length,
        loadAverage: os.loadavg(),
        totalMemory: os.totalmem(),
        freeMemory: os.freemem(),
        node: process.version,
      },
      services: { api: true, postgres: true, ollama, minio, whisper: env.WHISPER_URL },
      platform: { build, uptimeSeconds: Math.floor(process.uptime()), features: workspaceFeatures, workspaceRoles: Number(roleCount ?? 0) },
      database: {
        size: dbSize,
        workspaces: Number(workspaceCount ?? 0),
        users: Number(userCount ?? 0),
        tasks: Number(taskCount ?? 0),
        attachmentBytes: Number(attachmentBytes ?? 0),
      },
      disk,
      recentActivity,
      backups: await dirSize(env.BACKUP_DIR),
    };
  }

  /** BullMQ queue health for the admin dashboard. */
  app.get('/admin/queues', { preHandler: [app.authenticate] }, async (req) => {
    await requireServerAdmin(req.user.sub);
    const { Q, getQueue } = await import('../queues');
    const groups: Array<[string, any[]]> = [
      ['automations', [Q.automation]],
      ['notifications', [Q.notifications]],
      ['embeddings', [Q.ai]],
      ['transcriptions', [Q.transcription]],
      ['recurring', [Q.recurring]],
      ['webhooks', [Q.webhooks]],
      ['email', [Q.email]],
    ];
    const jobs = await Promise.all(
      groups.map(async ([label, names]) => {
        let waiting = 0; let active = 0; let completed = 0; let failed = 0;
        for (const name of names) {
          try {
            const counts = await getQueue(name).getJobCounts('waiting', 'active', 'completed', 'failed');
            waiting += counts.waiting ?? 0;
            active += counts.active ?? 0;
            completed += counts.completed ?? 0;
            failed += counts.failed ?? 0;
          } catch { /* redis offline */ }
        }
        return { queue: label, waiting, active, completed, failed };
      }),
    );
    return { jobs };
  });

  app.get('/admin/backups', { preHandler: [app.authenticate] }, async (req) => {
    await requireServerAdmin(req.user.sub);
    await mkdir(env.BACKUP_DIR, { recursive: true });
    const entries = await readdir(env.BACKUP_DIR, { withFileTypes: true });
    const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort().reverse();
    return Promise.all(
      dirs.slice(0, 50).map(async (name) => {
        const full = path.join(env.BACKUP_DIR, name);
        return { name, size: await dirSize(full), hasDatabase: true };
      }),
    );
  });

  app.post('/admin/backups', { preHandler: [app.authenticate] }, async (req) => {
    await requireServerAdmin(req.user.sub);
    await mkdir(env.BACKUP_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dest = path.join(env.BACKUP_DIR, stamp);
    await mkdir(dest, { recursive: true });
    const dbUrl = new URL(env.DATABASE_URL);
    const filename = path.join(dest, 'ynk-db.dump');
    const job = await one<any>(
      `INSERT INTO backup_jobs (kind, status, path, created_by) VALUES ('db','running',$1,$2) RETURNING id`,
      [dest, req.user.sub],
    );
    try {
      await exec('pg_dump', [
        '--format=custom', '--compress=9',
        '--no-owner', '--dbname', env.DATABASE_URL,
        '--file', filename,
      ], { env: { ...process.env, PGPASSWORD: decodeURIComponent(dbUrl.password) } });
      const size = (await stat(filename)).size;
      await q(`UPDATE backup_jobs SET status='success', size_bytes=$1, finished_at=now() WHERE id=$2`, [size, job!.id]);
      return { ok: true, path: dest, size };
    } catch (err) {
      await q(`UPDATE backup_jobs SET status='failed', error=$1, finished_at=now() WHERE id=$2`, [
        (err as Error).message, job!.id,
      ]);
      throw Object.assign(new Error(`Backup failed: ${(err as Error).message}`), { statusCode: 500 });
    }
  });

  app.get('/admin/backup-jobs', { preHandler: [app.authenticate] }, async (req) => {
    await requireServerAdmin(req.user.sub);
    return q('SELECT * FROM backup_jobs ORDER BY started_at DESC LIMIT 30');
  });

  app.get('/admin/settings', { preHandler: [app.authenticate] }, async (req) => {
    await requireServerAdmin(req.user.sub);
    const rows = await q('SELECT key, value, updated_at FROM server_settings ORDER BY key');
    return {
      settings: Object.fromEntries(rows.map((r: any) => [r.key, r.value])),
      env: {
        appOrigin: env.APP_ORIGIN,
        smtpConfigured: Boolean(env.SMTP_HOST),
        ollamaUrl: env.OLLAMA_URL,
        whisperUrl: env.WHISPER_URL,
        s3Bucket: env.S3_BUCKET,
        backupDir: env.BACKUP_DIR,
        turnUrl: env.TURN_URL,
      },
    };
  });

  app.put('/admin/settings', { preHandler: [app.authenticate] }, async (req) => {
    await requireServerAdmin(req.user.sub);
    const body = parse(z.object({ key: z.string().min(1), value: z.any() }), req.body);
    await q(
      `INSERT INTO server_settings (key, value) VALUES ($1,$2)
       ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`,
      [body.key, JSON.stringify(body.value)],
    );
    return { ok: true };
  });

  app.get('/admin/users', { preHandler: [app.authenticate] }, async (req) => {
    await requireServerAdmin(req.user.sub);
    return q(
      `SELECT id, email, name, is_server_admin, totp_enabled, created_at, last_seen_at
       FROM users WHERE deleted_at IS NULL ORDER BY created_at DESC`,
    );
  });

  app.patch('/admin/users/:id', { preHandler: [app.authenticate] }, async (req) => {
    await requireServerAdmin(req.user.sub);
    const body = parse(z.object({ isServerAdmin: z.boolean().optional(), suspended: z.boolean().optional() }), req.body);
    const id = (req.params as any).id;
    if (id === req.user.sub && body.isServerAdmin === false) throw forbidden('Developer access is protected');
    if (body.isServerAdmin !== undefined) {
      await q('UPDATE users SET is_server_admin=$1 WHERE id=$2', [body.isServerAdmin, id]);
    }
    return { ok: true };
  });

  app.get('/admin/workspaces', { preHandler: [app.authenticate] }, async (req) => {
    await requireServerAdmin(req.user.sub);
    return q(
      `SELECT w.id, w.name, w.slug, w.created_at, w.storage_used_bytes, w.storage_quota_bytes,
              (SELECT count(*) FROM workspace_members m WHERE m.workspace_id=w.id) AS members,
              (SELECT count(*) FROM tasks t WHERE t.workspace_id=w.id AND t.deleted_at IS NULL) AS tasks
       FROM workspaces w WHERE w.deleted_at IS NULL ORDER BY w.created_at`,
    );
  });

  app.get('/admin/workspaces/:id', { preHandler: [app.authenticate] }, async (req) => {
    await requireServerAdmin(req.user.sub);
    const id = uuidParam((req.params as any).id);
    const company = await one('SELECT id, name, owner_id FROM workspaces WHERE id=$1 AND deleted_at IS NULL', [id]);
    if (!company) throw notFound('Company not found');
    const members = await q(
      `SELECT u.id, u.name, u.email, m.role, m.status FROM workspace_members m
       JOIN users u ON u.id=m.user_id WHERE m.workspace_id=$1 AND u.deleted_at IS NULL ORDER BY u.name`,
      [id],
    );
    return { ...company, members };
  });

  app.post('/admin/workspaces/:id/admins', { preHandler: [app.authenticate] }, async (req) => {
    await requireServerAdmin(req.user.sub);
    const id = uuidParam((req.params as any).id);
    const { email, role } = parse(z.object({
      email: z.string().trim().email(), role: z.enum(['admin', 'owner']).default('admin'),
    }), req.body);
    return tx(async (client) => {
      const { rows: [company] } = await client.query('SELECT id, owner_id FROM workspaces WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [id]);
      const { rows: [user] } = await client.query('SELECT id FROM users WHERE email=$1 AND deleted_at IS NULL', [email.toLowerCase()]);
      if (!company || !user) throw notFound('Company or registered account not found');
      await client.query(
        `INSERT INTO custom_roles (workspace_id,name,builtin_key,permissions)
         VALUES ($1,'Company Admin','admin','{}') ON CONFLICT (workspace_id,name)
         DO UPDATE SET builtin_key='admin'`, [id],
      );
      if (role === 'owner') {
        await client.query("UPDATE workspace_members SET role='admin' WHERE workspace_id=$1 AND user_id<>$2 AND role='owner'", [id, user.id]);
        await client.query('UPDATE workspaces SET owner_id=$2 WHERE id=$1', [id, user.id]);
      }
      const { rows: [member] } = await client.query(
        `INSERT INTO workspace_members (workspace_id, user_id, role, status)
         VALUES ($1,$2,$3,'active')
         ON CONFLICT (workspace_id,user_id) DO UPDATE SET
           role=CASE WHEN workspace_members.role='owner' THEN workspace_members.role ELSE EXCLUDED.role END,
           custom_role_id=NULL, status='active' RETURNING role, status`,
        [id, user.id, role],
      );
      await client.query(
        `INSERT INTO audit_logs (workspace_id, actor_id, action, entity_type, entity_id, after)
         VALUES ($1,$2,$3,'member',$4,$5::jsonb)`,
        [id, req.user.sub, role === 'owner' ? 'company.owner_transferred' : 'member.admin_granted', user.id, JSON.stringify({ role: member.role })],
      );
      return member;
    });
  });

  app.post('/admin/cleanup', { preHandler: [app.authenticate] }, async (req) => {
    await requireServerAdmin(req.user.sub);
    const body = parse(z.object({ olderThanDays: z.number().min(1).default(30) }), req.body ?? {});
    const files = await q<any>(
      `SELECT id, storage_key FROM attachments
       WHERE deleted_at IS NOT NULL AND deleted_at < now() - ($1 || ' days')::interval`,
      [body.olderThanDays],
    );
    const { deleteObject } = await import('../services/storage');
    for (const file of files) await deleteObject(file.storage_key).catch(() => undefined);
    await q(
      `DELETE FROM attachments WHERE deleted_at IS NOT NULL AND deleted_at < now() - ($1 || ' days')::interval`,
      [body.olderThanDays],
    );
    return { removed: files.length };
  });
}
