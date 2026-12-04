import { Queue, JobsOptions } from 'bullmq';
import { env } from './env';

export const Q = {
  automation: 'ynk:automation',
  recurring: 'ynk:recurring',
  ai: 'ynk:ai',
  transcription: 'ynk:transcription',
  notifications: 'ynk:notifications',
  webhooks: 'ynk:webhooks',
  email: 'ynk:email',
} as const;

export type QueueName = (typeof Q)[keyof typeof Q];

function parseRedis() {
  const url = new URL(env.REDIS_URL);
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    password: url.password || undefined,
    db: url.pathname ? Number(url.pathname.replace('/', '') || 0) : 0,
    maxRetriesPerRequest: null as null,
  };
}

const registry = new Map<string, Queue>();

export function getQueue(name: QueueName): Queue {
  let q = registry.get(name);
  if (!q) {
    q = new Queue(name, { connection: parseRedis(), defaultJobOptions: { removeOnKeep: 500 } as any });
    registry.set(name, q);
  }
  return q;
}

export async function addJob(
  queue: QueueName,
  name: string,
  data: Record<string, unknown>,
  opts: JobsOptions = {},
): Promise<void> {
  try {
    await getQueue(queue).add(name as any, data, {
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: 200,
      removeOnFail: 500,
      ...opts,
    });
  } catch (err) {
    console.warn(`[queue:${queue}] enqueue failed:`, (err as Error).message);
  }
}

/** Fan out a domain trigger to every enabled automation in scope. */
export async function enqueueTrigger(payload: {
  workspaceId: string;
  scopeType: 'space' | 'folder' | 'list';
  scopeId: string;
  trigger: string;
  data: Record<string, unknown>;
}): Promise<void> {
  await addJob(Q.automation, 'dispatch', payload as unknown as Record<string, unknown>);
}

export async function closeQueues(): Promise<void> {
  await Promise.all([...registry.values()].map((q) => q.close().catch(() => undefined)));
}
