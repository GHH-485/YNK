import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { one, q, tx } from '../db';
import {
  createSession, generateTotpSecret, hashPassword, revokeSession, rotateSession,
  signAccess, totpUri, verifyPassword, verifyTotp,
} from '../lib/auth';
import { badRequest, parse, unauthorized, conflict } from '../lib/http';
import { env } from '../env';
import { provisionWorkspace } from '../bootstrap';

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  totp: z.string().optional(),
});

export default async function authRoutes(app: FastifyInstance) {
  app.post('/auth/login', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const body = parse(loginSchema, req.body);
    const user = await one<any>('SELECT * FROM users WHERE email=$1 AND deleted_at IS NULL', [body.email]);
    if (!user || !(await verifyPassword(body.password, user.password_hash))) {
      throw unauthorized('Incorrect email or password');
    }
    if (user.totp_enabled) {
      if (!body.totp) throw badRequest('Two-factor code required', { totpRequired: true });
      if (!verifyTotp(user.totp_secret, body.totp)) throw unauthorized('Invalid two-factor code');
    }
    const tokens = await createSession(user.id, { userAgent: req.headers['user-agent'], ip: req.ip });
    await q('UPDATE users SET last_seen_at=now() WHERE id=$1', [user.id]);
    const workspaces = await q(
      `SELECT w.id, w.name, w.slug, w.logo_url, m.role FROM workspaces w
       JOIN workspace_members m ON m.workspace_id=w.id
       WHERE m.user_id=$1 AND w.deleted_at IS NULL ORDER BY w.created_at`, [user.id],
    );
    return {
      ...tokens,
      user: {
        id: user.id, email: user.email, name: user.name, avatarUrl: user.avatar_url,
        timezone: user.timezone, theme: user.theme, isServerAdmin: user.is_server_admin,
        twoFactorEnabled: user.totp_enabled,
      },
      workspaces,
    };
  });

  app.post('/auth/register', async (req) => {
    const body = parse(
      z.object({
        email: z.string().email(), password: z.string().min(8), name: z.string().min(1),
        workspaceName: z.string().optional(), inviteToken: z.string().optional(),
      }),
      req.body,
    );
    const existing = await one('SELECT id FROM users WHERE email=$1', [body.email]);
    if (existing) throw conflict('An account with that email already exists');

    const userCount = Number((await one<{ n: string }>('SELECT count(*)::text AS n FROM users'))?.n ?? 0);
    const isFirst = userCount === 0;

    const user = await one<any>(
      `INSERT INTO users (email, password_hash, name, is_server_admin, onboarding_done)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [body.email, await hashPassword(body.password), body.name, isFirst, false],
    );

    if (isFirst) {
      await provisionWorkspace({
        ownerId: user.id,
        name: body.workspaceName ?? env.YNK_BOOTSTRAP_WORKSPACE,
        demo: true,
      });
    }
    const tokens = await createSession(user.id, { userAgent: req.headers['user-agent'], ip: req.ip });
    const workspaces = await q(
      `SELECT w.id, w.name, w.slug, m.role FROM workspaces w JOIN workspace_members m ON m.workspace_id=w.id
       WHERE m.user_id=$1`, [user.id],
    );
    return { ...tokens, user: { id: user.id, email: user.email, name: user.name }, workspaces };
  });

  app.post('/auth/refresh', async (req) => {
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
       FROM users WHERE id=$1`, [req.user.sub],
    );
    if (!user) throw unauthorized();
    const workspaces = await q<any>(
      `SELECT w.id, w.name, w.slug, w.logo_url, w.accent_color, m.role
       FROM workspaces w JOIN workspace_members m ON m.workspace_id=w.id
       WHERE m.user_id=$1 AND w.deleted_at IS NULL ORDER BY w.created_at`, [req.user.sub],
    );
    return {
      user: {
        ...user,
        avatarUrl: user.avatar_url,
        twoFactorEnabled: user.totp_enabled,
        isServerAdmin: user.is_server_admin,
      },
      workspaces,
    };
  });

  app.patch('/auth/me', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({
        name: z.string().min(1).optional(), title: z.string().optional(),
        timezone: z.string().optional(), theme: z.enum(['light', 'dark', 'system']).optional(),
        locale: z.string().optional(), avatarUrl: z.string().optional(),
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
      z.object({ currentPassword: z.string(), newPassword: z.string().min(8) }),
      req.body,
    );
    const user = await one<any>('SELECT password_hash FROM users WHERE id=$1', [req.user.sub]);
    if (!user || !(await verifyPassword(body.currentPassword, user.password_hash))) {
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
    if (!verifyTotp(user.totp_secret, body.code)) throw badRequest('Invalid code');
    await q('UPDATE users SET totp_enabled=true WHERE id=$1', [req.user.sub]);
    return { ok: true, enabled: true };
  });

  app.post('/auth/2fa/disable', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(z.object({ password: z.string(), code: z.string().length(6) }), req.body);
    const user = await one<any>('SELECT password_hash, totp_secret FROM users WHERE id=$1', [req.user.sub]);
    if (!user || !(await verifyPassword(body.password, user.password_hash))) throw unauthorized('Wrong password');
    if (!verifyTotp(user.totp_secret ?? '', body.code)) throw badRequest('Invalid code');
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
