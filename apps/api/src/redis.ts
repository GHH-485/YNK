import Redis from 'ioredis';
import { env } from './env';

function build(): Redis {
  const client = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    lazyConnect: false,
    retryStrategy: (times) => Math.min(times * 200, 5_000),
  });
  client.on('error', (err) => {
    if (!String(err.message).includes('ECONNREFUSED')) console.warn('[redis]', err.message);
  });
  return client;
}

export const redis = build();
/** Separate connection for pub/sub (a subscribed client cannot issue commands). */
export const pubsub = build();

const PREFIX = 'ynk:';

export async function cacheGet<T>(key: string): Promise<T | null> {
  try {
    const raw = await redis.get(PREFIX + key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export async function cacheSet(key: string, value: unknown, ttlSeconds = 60): Promise<void> {
  try {
    await redis.set(PREFIX + key, JSON.stringify(value), 'EX', ttlSeconds);
  } catch {
    /* cache is best-effort */
  }
}

export async function cacheDel(key: string): Promise<void> {
  try {
    await redis.del(PREFIX + key);
  } catch {
    /* ignore */
  }
}

export async function rateLimitHit(key: string, limit: number, windowSeconds: number): Promise<boolean> {
  try {
    const k = `${PREFIX}rl:${key}`;
    const n = await redis.incr(k);
    if (n === 1) await redis.expire(k, windowSeconds);
    return n <= limit;
  } catch {
    return true;
  }
}

export async function publish(channel: string, payload: unknown): Promise<void> {
  try {
    await pubsub.publish(PREFIX + channel, JSON.stringify(payload));
  } catch {
    /* realtime is best-effort */
  }
}
