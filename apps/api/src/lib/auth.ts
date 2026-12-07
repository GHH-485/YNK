import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../env';
import { one, q } from '../db';
import { unauthorized } from './http';

export interface AccessClaims {
  sub: string;
  email: string;
  name: string;
  admin: boolean;
  sid: string;
}

export const hashPassword = (plain: string) => bcrypt.hash(plain, 12);
export const verifyPassword = (plain: string, hash: string) => bcrypt.compare(plain, hash);

export function signAccess(user: { id: string; email: string; name: string; is_server_admin: boolean }, sessionId: string): string {
  const claims: AccessClaims = {
    sub: user.id,
    email: user.email,
    name: user.name,
    admin: user.is_server_admin,
    sid: sessionId,
  };
  return jwt.sign(claims, env.JWT_SECRET, { expiresIn: env.JWT_ACCESS_TTL });
}

export function verifyAccess(token: string): AccessClaims {
  try {
    return jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] }) as AccessClaims;
  } catch {
    throw unauthorized('Session expired');
  }
}

export const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
export const randomToken = (bytes = 48) => crypto.randomBytes(bytes).toString('base64url');

export async function createSession(
  userId: string,
  meta: { userAgent?: string; ip?: string },
): Promise<{ accessToken: string; refreshToken: string; expiresIn: number }> {
  const refreshToken = randomToken();
  const session = await one<{ id: string }>(
    `INSERT INTO sessions (user_id, refresh_token_hash, user_agent, ip, expires_at)
     VALUES ($1,$2,$3,$4, now() + ($5 || ' seconds')::interval) RETURNING id`,
    [userId, sha256(refreshToken), meta.userAgent ?? null, meta.ip ?? null, env.JWT_REFRESH_TTL],
  );
  const user = await one<any>('SELECT id,email,name,is_server_admin FROM users WHERE id=$1', [userId]);
  return {
    accessToken: signAccess(user, session!.id),
    refreshToken,
    expiresIn: env.JWT_ACCESS_TTL,
  };
}

export async function rotateSession(refreshToken: string) {
  const row = await one<any>(
    `SELECT s.id AS session_id, s.user_id, u.email, u.name, u.is_server_admin
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.refresh_token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`,
    [sha256(refreshToken)],
  );
  if (!row) throw unauthorized('Invalid refresh token');
  const next = randomToken();
  await q('UPDATE sessions SET refresh_token_hash=$1 WHERE id=$2', [sha256(next), row.session_id]);
  return {
    accessToken: signAccess(
      { id: row.user_id, email: row.email, name: row.name, is_server_admin: row.is_server_admin },
      row.session_id,
    ),
    refreshToken: next,
    expiresIn: env.JWT_ACCESS_TTL,
  };
}

export async function revokeSession(sessionId: string) {
  await q('UPDATE sessions SET revoked_at = now() WHERE id = $1', [sessionId]);
}

// ── TOTP (RFC 6238) without third-party dependencies ─────────────────────────
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function generateTotpSecret(bytes = 20): string {
  const buf = crypto.randomBytes(bytes);
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(secret: string): Buffer {
  const clean = secret.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of clean) {
    value = (value << 5) | B32.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function totp(secret: string, time = Date.now(), step = 30, digits = 6): string {
  const counter = Math.floor(time / 1000 / step);
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 2 ** 32), 0);
  buf.writeUInt32BE(counter % 2 ** 32, 4);
  const hmac = crypto.createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    (hmac[offset + 1] << 16) |
    (hmac[offset + 2] << 8) |
    hmac[offset + 3];
  return String(code % 10 ** digits).padStart(digits, '0');
}

export function verifyTotp(secret: string, token: string, window = 1): boolean {
  const now = Date.now();
  for (let i = -window; i <= window; i += 1) {
    if (totp(secret, now + i * 30_000) === token.replace(/\s/g, '')) return true;
  }
  return false;
}

export function totpUri(secret: string, email: string): string {
  return `otpauth://totp/${encodeURIComponent('YNK')}:${encodeURIComponent(email)}?secret=${secret}&issuer=YNK&algorithm=SHA1&digits=6&period=30`;
}

/** A signed token is not enough: the session must still exist (logout / password change / admin revoke) and the user must be active. */
export async function assertSessionActive(claims: AccessClaims): Promise<void> {
  const { one } = await import('../db');
  const ok = await one(
    `SELECT 1 AS ok FROM sessions s JOIN users u ON u.id=s.user_id
      WHERE s.id=$1 AND s.user_id=$2 AND s.revoked_at IS NULL AND s.expires_at > now() AND u.deleted_at IS NULL`,
    [claims.sid, claims.sub],
  );
  if (!ok) throw unauthorized('Session expired');
}
