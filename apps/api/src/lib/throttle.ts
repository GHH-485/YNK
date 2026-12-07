import { redis } from '../redis';
import { HttpError } from './http';

/**
 * Per-account brute-force protection, independent of the per-IP rate limit.
 * Fails open if Redis is unavailable so a cache outage cannot lock everyone out.
 */
async function count(key: string): Promise<number> {
  try { return Number((await redis.get(`ynk:throttle:${key}`)) ?? 0); } catch { return 0; }
}

export async function assertNotLocked(scope: string, id: string, max: number): Promise<void> {
  if ((await count(`${scope}:${id}`)) >= max) {
    throw new HttpError(429, 'Too many failed attempts. Try again in a few minutes.', 'locked');
  }
}

export async function recordFailure(scope: string, id: string, windowSeconds: number): Promise<void> {
  try {
    const key = `ynk:throttle:${scope}:${id}`;
    const n = await redis.incr(key);
    if (n === 1) await redis.expire(key, windowSeconds);
  } catch { /* fail open */ }
}

export async function clearFailures(scope: string, id: string): Promise<void> {
  try { await redis.del(`ynk:throttle:${scope}:${id}`); } catch { /* ignore */ }
}

/** Returns true the first time a one-time value is seen inside the window (replay protection). */
export async function firstUse(key: string, windowSeconds: number): Promise<boolean> {
  try { return (await redis.set(`ynk:once:${key}`, '1', 'EX', windowSeconds, 'NX')) === 'OK'; } catch { return true; }
}
