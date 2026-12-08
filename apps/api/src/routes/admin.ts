import { FastifyInstance } from 'fastify';
import os from 'node:os';
import path from 'node:path';
import { mkdir, readdir, stat, statfs, unlink } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import { one, q, scalar } from '../db';
import { env } from '../env';
import { notFound, parse, uuidParam } from '../lib/http';
import { requireWorkspaceAccess } from '../lib/permissions';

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
  const requireServerAdmin = async (userId: string) => {
    const user = await one<{ is_server_admin: boolean }>('SELECT is_server_admin FROM users WHERE id=$1', [userId]);
    if (!user?.is_server_admin) throw Object.assign(new Error('Server admin only'), { statusCode: 403 });
  };

  app.get('/admin/stats', { preHandler: [app.authenticate] }, async (req) => {
    await requireServerAdmin(req.user.sub);
    const [dbSize, workspaceCount, userCount, taskCount, attachmentBytes] = await Promise.all([
      scalar<string>(`SELECT pg_size_pretty(pg_database_size(current_database()))`),
      scalar<string>('SELECT count(*)::text FROM workspaces WHERE deleted_at IS NULL'),
      scalar<string>('SELECT count(*)::text FROM users WHERE deleted_at IS NULL'),
      scalar<string>('SELECT count(*)::text FROM tasks WHERE deleted_at IS NULL'),
      scalar<string>('SELECT coalesce(sum(size_bytes),0)::text FROM attachments WHERE deleted_at IS NULL'),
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
      services: { postgres: true, ollama, minio, whisper: env.WHISPER_URL },
      database: {
        size: dbSize,
        workspaces: Number(workspaceCount ?? 0),
        users: Number(userCount ?? 0),
        tasks: Number(taskCount ?? 0),
        attachmentBytes: Number(attachmentBytes ?? 0),
      },
      disk,
      backups: await dirSize(env.BACKUP_DIR),
    };
  });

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
              (SELECT count(*) FROM tasks t WHERE t.workspace_id=w.id) AS tasks
       FROM workspaces w WHERE w.deleted_at IS NULL ORDER BY w.created_at`,
    );
  });

  app.post('/admin/workspaces/:id/admins', { preHandler: [app.authenticate] }, async (req) => {
    await requireServerAdmin(req.user.sub);
    const id = uuidParam((req.params as any).id);
    const { email } = parse(z.object({ email: z.string().trim().email() }), req.body);
    const member = await one(
      `INSERT INTO workspace_members (workspace_id, user_id, role, status)
       SELECT w.id, u.id, 'admin', 'active' FROM workspaces w CROSS JOIN users u
       WHERE w.id=$1 AND w.deleted_at IS NULL AND u.email=$2 AND u.deleted_at IS NULL
       ON CONFLICT (workspace_id, user_id) DO UPDATE
       SET role=CASE WHEN workspace_members.role='owner' THEN workspace_members.role ELSE EXCLUDED.role END,
           status='active'
       RETURNING role, status`,
      [id, email.toLowerCase()],
    );
    if (!member) throw notFound('Company or registered account not found');
    return member;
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
