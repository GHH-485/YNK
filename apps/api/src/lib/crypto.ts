import crypto from 'node:crypto';
import { env } from '../env';

const key = crypto.createHash('sha256').update(`ynk:${env.JWT_SECRET}`).digest();

export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), enc.toString('base64url'), cipher.getAuthTag().toString('base64url')].join(':');
}

export function decryptSecret(payload: string | null): string | null {
  if (!payload) return null;
  const [version, ivB64, dataB64, tagB64] = payload.split(':');
  if (version !== 'v1' || !ivB64 || !dataB64 || !tagB64) return null;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

export const maskSecret = (value: string | null | undefined) =>
  value ? `${value.slice(0, 3)}••••${value.slice(-2)}` : null;
