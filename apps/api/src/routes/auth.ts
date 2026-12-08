import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { one, q, tx } from '../db';
import {
  createSession, generateTotpSecret, hashPassword, revokeSession, rotateSession,
  signAccess, totpUri, verifyPassword, verifyTotp,
} from '../lib/auth';
import { badRequest, parse, unauthorized, conflict } from '../lib/http';
import { env } from '../env';
import { assertNotLocked, clearFailures, firstUse, recordFailure } from '../lib/throttle';
import { forbidden } from '../lib/http';
import { provisionWorkspace } from '../bootstrap';
import { isDeveloperAccount } from '../lib/permissions';

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
  totp: z.string().optional(),
});

// A real bcrypt hash of a random value, used only to equalise login timing for unknown emails.
let dummyHash: Promise<string> | null = null;
const getDummyHash = () => (dummyHash ??= hashPassword(`${Math.random()}-${Date.now()}-dummy`));

export default async function authRoutes(app: FastifyInstance) {
  app.post('/auth/login', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const body = parse(loginSchema, req.body);
    const acct = body.email.toLowerCase();
    // Per-ACCOUNT lockout on top of the per-IP limit: guessing from many IPs still hits this wall.
    await assertNotLocked('login', acct, 8);
    const user = await one<any>('SELECT * FROM users WHERE email=$1 AND deleted_at IS NULL', [acct]);
    // Always run a password hash, even for unknown emails, so response time does not reveal which accounts exist.
    const passwordOk = await verifyPassword(body.password, user?.password_hash ?? (await getDummyHash()));
    if (!user || !passwordOk) {
      await recordFailure('login', acct, 15 * 60);
      throw unauthorized('Incorrect email or password');
    }
    if (user.totp_enabled) {
      if (!body.totp) throw badRequest('Two-factor code required', { totpRequired: true });
      // 6-digit codes are guessable, so only a handful of wrong tries are allowed per account.
      await assertNotLocked('totp', user.id, 5);
      if (!verifyTotp(user.totp_secret, body.totp) || !(await firstUse(`login:${user.id}:${body.totp}`, 120))) {
        await recordFailure('totp', user.id, 10 * 60);
        throw unauthorized('Invalid two-factor code');
      }
      await clearFailures('totp', user.id);
    }
    await clearFailures('login', acct);
    const tokens = await createSession(user.id, { userAgent: req.headers['user-agent'], ip: req.ip });
    await q('UPDATE users SET last_seen_at=now() WHERE id=$1', [user.id]);
    const workspaces = await q(
      `SELECT w.id, w.name, w.slug, w.logo_url, m.role FROM workspaces w
       JOIN workspace_members m ON m.workspace_id=w.id
       WHERE m.user_id=$1 AND m.status='active' AND w.deleted_at IS NULL ORDER BY w.created_at`, [user.id],
    );
    return {
      ...tokens,
      user: {
        id: user.id, email: user.email, name: user.name, avatarUrl: user.avatar_url,
        timezone: user.timezone, theme: user.theme, isServerAdmin: isDeveloperAccount(user),
        twoFactorEnabled: user.totp_enabled,
      },
      workspaces,
    };
  });

  app.post('/auth/register', { config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (req) => {
    const body = parse(
      z.object({
        email: z.string().trim().email().max(254).transform((email) => email.toLowerCase()),
        password: z.string().min(8).max(200), name: z.string().trim().min(1).max(120),
        workspaceName: z.string().trim().min(1).max(120).optional(),
      }),
      req.body,
    );
    const passwordHash = await hashPassword(body.password);
    // One transaction under a lock: two simultaneous sign-ups on an empty server can no longer both become server admin.
    const { user, isFirst } = await tx(async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(727001)');
      const count = Number((await c.query('SELECT count(*)::int AS n FROM users')).rows[0].n);
      if (count > 0 && process.env.YNK_ALLOW_SIGNUP === 'false') throw forbidden('Sign-ups are disabled on this server');
      const dup = await c.query('SELECT 1 FROM users WHERE email=$1', [body.email]);
      if (dup.rowCount) throw conflict('An account with that email already exists');
      const row = await c.query(
        `INSERT INTO users (email, password_hash, name, is_server_admin, onboarding_done)
         VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [body.email, passwordHash, body.name, count === 0, false],
      );
      return { user: row.rows[0], isFirst: count === 0 };
    });

    if (isFirst) {
      await provisionWorkspace({
        ownerId: user.id,
        name: body.workspaceName ?? env.YNK_BOOTSTRAP_WORKSPACE,
        demo: false,
      });
    }
    const tokens = await createSession(user.id, { userAgent: req.headers['user-agent'], ip: req.ip });
    const workspaces = await q(
      `SELECT w.id, w.name, w.slug, m.role FROM workspaces w JOIN workspace_members m ON m.workspace_id=w.id
       WHERE m.user_id=$1 AND m.status='active' AND w.deleted_at IS NULL`, [user.id],
    );
    return { ...tokens, user: { id: user.id, email: user.email, name: user.name }, workspaces };
  });

  app.post('/auth/refresh', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req) => {
    const body = parse(z.object({ refreshToken: z.string() }), req.body);
    return rotateSession(body.refreshToken);
  });

  app.post('/auth/logout', { preHandler: [app.authenticate] }, async (req) => {
    await revokeSession(req.user.sid);
    return { ok: true };
  });

  app.get('/auth/me', { preHandler: [app.authenticate] }, async (req) => {
    const user = await one<any>(
      `SELECT id, email, name, title, avatar_url, timezone, locale, theme,
              totp_enabled, is_server_admin, onboarding_done
       FROM users WHERE id=$1 AND deleted_at IS NULL`, [req.user.sub],
    );
    if (!user) throw unauthorized();
    const workspaces = await q<any>(
      `SELECT w.id, w.name, w.slug, w.logo_url, w.accent_color, m.role
       FROM workspaces w JOIN workspace_members m ON m.workspace_id=w.id
       WHERE m.user_id=$1 AND m.status='active' AND w.deleted_at IS NULL ORDER BY w.created_at`, [req.user.sub],
    );
    return {
      user: {
        ...user,
        avatarUrl: user.avatar_url,
        twoFactorEnabled: user.totp_enabled,
        isServerAdmin: isDeveloperAccount(user),
      },
      workspaces,
    };
  });

  app.patch('/auth/me', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({
        name: z.string().min(1).optional(), title: z.string().optional(),
        timezone: z.string().optional(), theme: z.enum(['light', 'dark', 'system']).optional(),
        locale: z.string().max(20).optional(), avatarUrl: z.string().max(500).refine((v) => v === '' || v.startsWith('/storage/') || /^https:\/\//i.test(v), 'Avatar must be an https:// or /storage/ URL').optional(),
        onboardingDone: z.boolean().optional(),
      }),
      req.body,
    );
    const map: Record<string, string> = {
      name: 'name', title: 'title', timezone: 'timezone', theme: 'theme',
      locale: 'locale', avatarUrl: 'avatar_url', onboardingDone: 'onboarding_done',
    };
    const sets: string[] = [];
    const values: unknown[] = [];
    for (const [key, column] of Object.entries(map)) {
      if (body[key as keyof typeof body] !== undefined) {
        values.push(body[key as keyof typeof body]);
        sets.push(`${column}=$${values.length}`);
      }
    }
    if (sets.length) {
      values.push(req.user.sub);
      await q(`UPDATE users SET ${sets.join(', ')} WHERE id=$${values.length}`, values);
    }
    return { ok: true };
  });

  app.post('/auth/password', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({ currentPassword: z.string().max(200), newPassword: z.string().min(8).max(200) }),
      req.body,
    );
    await assertNotLocked('sensitive', req.user.sub, 5);
    const user = await one<any>('SELECT password_hash FROM users WHERE id=$1', [req.user.sub]);
    if (!user || !(await verifyPassword(body.currentPassword, user.password_hash))) {
      await recordFailure('sensitive', req.user.sub, 15 * 60);
      throw unauthorized('Current password is incorrect');
    }
    const hash = await hashPassword(body.newPassword);
    await q('UPDATE users SET password_hash=$1 WHERE id=$2', [hash, req.user.sub]);
    await q('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND id<>$2', [req.user.sub, req.user.sid]);
    const tokens = await createSession(req.user.sub, { userAgent: req.headers['user-agent'], ip: req.ip });
    return { ok: true, ...tokens };
  });

  app.post('/auth/2fa/setup', { preHandler: [app.authenticate] }, async (req) => {
    const secret = generateTotpSecret();
    await q('UPDATE users SET totp_secret=$1 WHERE id=$2', [secret, req.user.sub]);
    return { secret, uri: totpUri(secret, req.user.email) };
  });

  app.post('/auth/2fa/enable', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(z.object({ code: z.string().length(6) }), req.body);
    const user = await one<any>('SELECT totp_secret FROM users WHERE id=$1', [req.user.sub]);
    if (!user?.totp_secret) throw badRequest('Run 2FA setup first');
    await assertNotLocked('sensitive', req.user.sub, 5);
    if (!verifyTotp(user.totp_secret, body.code)) {
      await recordFailure('sensitive', req.user.sub, 15 * 60);
      throw badRequest('Invalid code');
    }
    await q('UPDATE users SET totp_enabled=true WHERE id=$1', [req.user.sub]);
    return { ok: true, enabled: true };
  });

  app.post('/auth/2fa/disable', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(z.object({ password: z.string(), code: z.string().length(6) }), req.body);
    const user = await one<any>('SELECT password_hash, totp_secret FROM users WHERE id=$1', [req.user.sub]);
    await assertNotLocked('sensitive', req.user.sub, 5);
    if (!user || !(await verifyPassword(body.password, user.password_hash))) {
      await recordFailure('sensitive', req.user.sub, 15 * 60);
      throw unauthorized('Wrong password');
    }
    if (!verifyTotp(user.totp_secret ?? '', body.code)) {
      await recordFailure('sensitive', req.user.sub, 15 * 60);
      throw badRequest('Invalid code');
    }
    await q('UPDATE users SET totp_enabled=false, totp_secret=NULL WHERE id=$1', [req.user.sub]);
    return { ok: true, enabled: false };
  });

  app.get('/auth/sessions', { preHandler: [app.authenticate] }, async (req) => {
    return q(
      `SELECT id, user_agent, ip, created_at, expires_at, (id=$1) AS current
       FROM sessions WHERE user_id=$2 AND revoked_at IS NULL AND expires_at > now()
       ORDER BY created_at DESC`, [req.user.sid, req.user.sub],
    );
  });

  app.delete('/auth/sessions/:id', { preHandler: [app.authenticate] }, async (req) => {
    const { id } = req.params as { id: string };
    await q('UPDATE sessions SET revoked_at=now() WHERE id=$1 AND user_id=$2', [id, req.user.sub]);
    return { ok: true };
  });
}
