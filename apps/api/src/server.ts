import Fastify, { type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { allowedOrigins, env, isProd } from './env';
import './types';
import { HttpError } from './lib/http';
import { featureForRoute, workspaceFeatureContext } from './lib/permissions';
import { assertSessionActive, sha256, verifyAccess } from './lib/auth';
import { one, q, healthy } from './db';
import { bootstrapSystem } from './bootstrap';
import { ensureBucket } from './services/storage';
import { attachSocket } from './realtime/socket';
import { attachYjs } from './realtime/yjs';
import { startWorkers, stopWorkers } from './workers';
import { closeQueues } from './queues';
import { pool } from './db';

import authRoutes from './routes/auth';
import pushRoutes from './routes/push';
import dailyTaskRoutes from './routes/dailyTasks';
import hierarchyRoutes from './routes/hierarchy';
import taskRoutes from './routes/tasks';
import fieldRoutes from './routes/fields';
import viewRoutes from './routes/views';
import collabRoutes from './routes/collab';
import chatRoutes from './routes/chat';
import planningRoutes from './routes/planning';
import aiRoutes from './routes/ai';
import automationRoutes from './routes/automation';
import fileRoutes from './routes/files';
import apiRoutes from './routes/api';
import adminRoutes from './routes/admin';

const app = Fastify({
  logger: {
    level: env.LOG_LEVEL,
    transport: env.NODE_ENV === 'development' ? { target: 'pino-pretty' } : undefined,
  },
  bodyLimit: 8 * 1024 * 1024,
  // Trust only the reverse proxy in front of us (Caddy), never a client-supplied X-Forwarded-For.
  trustProxy: env.TRUST_PROXY_HOPS as any,
});

async function main() {
  await app.register(cors, {
    delegator: async (req: FastifyRequest) => {
      const origin = req.headers.origin;
      const host = req.headers.host?.toLowerCase();
      const sameOrigin = host && origin === `${req.protocol}://${host}`;
      // Quick Tunnels terminate HTTPS before Caddy. Match the actual authority,
      // so an origin on a different tunnel cannot access this one.
      const sameTunnel = host && /^[a-z0-9-]+\.trycloudflare\.com$/.test(host)
        && origin === `https://${host}`;
      const allowed = !origin || sameOrigin || sameTunnel || allowedOrigins.includes(origin)
        || !isProd || /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin);
      if (!allowed) throw new HttpError(403, 'Origin not allowed', 'origin_not_allowed');
      return { origin: true, credentials: true, exposedHeaders: ['x-ynk-request-id'] };
    },
  });
  await app.register(helmet, { crossOriginResourcePolicy: false, contentSecurityPolicy: false });
  await app.register(rateLimit, {
    max: env.RATE_LIMIT_PER_MINUTE,
    timeWindow: '1 minute',
    allowList: ['127.0.0.1'],
    keyGenerator: (req) => (req.user ? req.user.sub : req.ip),
  });
  await app.register(multipart, {
    limits: { fileSize: Number(process.env.MAX_UPLOAD_MB ?? 100) * 1024 * 1024, files: 5 },
  });

  await app.register(swagger, {
    openapi: {
      info: {
        title: 'YNK API',
        description: 'Self-hosted work OS: tasks, docs, chat, automations and local AI.',
        version: '1.0.0',
      },
      servers: [{ url: '/api' }],
      components: {
        securitySchemes: {
          bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
        },
      },
      security: [{ bearer: [] }],
    },
  });
  // The interactive docs page is useful while developing but advertises every endpoint, so it is
  // off in production unless you opt in with ENABLE_API_DOCS=true.
  const docsEnabled = !isProd || process.env.ENABLE_API_DOCS === 'true';
  if (docsEnabled) await app.register(swaggerUi, { routePrefix: '/api/swagger', uiConfig: { docExpansion: 'list' } });

  // ── Auth guard: JWT access token or YNK API key ──────────────────────────
  app.decorate('authenticate', async (req: any) => {
    const header = req.headers.authorization as string | undefined;
    // Header only: tokens in URLs end up in logs, browser history and Referer headers.
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
    if (!token) throw Object.assign(new HttpError(401, 'Authentication required', 'unauthorized'), { statusCode: 401 });

    if (token.startsWith('ynk_')) {
      const key = await one<any>(
        `SELECT k.*, u.id AS user_id FROM api_keys k JOIN users u ON u.id=k.user_id
         WHERE k.prefix=$1 AND k.key_hash=$2 AND k.revoked_at IS NULL AND u.deleted_at IS NULL
           AND (k.expires_at IS NULL OR k.expires_at > now())`,
        [token.slice(0, 12), sha256(token)],
      );
      if (!key) throw Object.assign(new HttpError(401, 'Invalid API key', 'unauthorized'), { statusCode: 401 });
      req.user = { sub: key.user_id, email: '', name: 'API key', admin: false, sid: key.id };
      await q('UPDATE api_keys SET last_used_at=now() WHERE id=$1', [key.id]).catch(() => undefined);
      return;
    }
    const claims = verifyAccess(token);
    await assertSessionActive(claims);
    req.user = claims;
  });

  app.setErrorHandler((error: any, req, reply) => {
    const status = error.statusCode ?? (error.name === 'ZodError' ? 400 : 500);
    if (status >= 500) req.log.error({ err: error }, 'request failed');
    if (status === 429) {
      return reply.code(429).send({ error: 'rate_limited', message: 'Too many requests. Slow down.' });
    }
    return reply.code(status).send({
      error: error.code ?? (status < 500 ? 'request_error' : 'internal_error'),
      message: status >= 500 && env.NODE_ENV === 'production' ? 'Internal server error' : error.message,
      details: error.details,
    });
  });

  app.get('/api/health', async () => {
    const db = await healthy();
    return {
      ok: db,
      name: 'YNK',
      version: '1.0.0',
      database: db ? 'up' : 'down',
      uptime: Math.round(process.uptime()),
      time: new Date().toISOString(),
    };
  });

  app.get('/api/version', async () => ({
    name: 'YNK',
    version: '1.0.0',
    api: 'rest+graphql+websocket',
    ai: { provider: 'ollama', url: env.OLLAMA_URL, model: env.OLLAMA_CHAT_MODEL },
  }));

  app.get('/api/config/public', async () => ({
    appName: env.APP_NAME,
    turn: { url: env.TURN_URL, username: env.TURN_USERNAME },
    features: {
      ai: true, docs: true, chat: true, automations: true, video: true,
      whiteboards: true, forms: true, goals: true, timeTracking: true,
    },
  }));

  app.addHook('onRequest', (req, _reply, done) => {
    const feature = featureForRoute(req.routeOptions.url ?? '');
    if (feature) workspaceFeatureContext.run(feature, done);
    else done();
  });
  await app.register(authRoutes, { prefix: '/api' });
  await app.register(hierarchyRoutes, { prefix: '/api' });
  await app.register(taskRoutes, { prefix: '/api' });
  await app.register(fieldRoutes, { prefix: '/api' });
  await app.register(viewRoutes, { prefix: '/api' });
  await app.register(collabRoutes, { prefix: '/api' });
  await app.register(chatRoutes, { prefix: '/api' });
  await app.register(planningRoutes, { prefix: '/api' });
  await app.register(aiRoutes, { prefix: '/api' });
  await app.register(automationRoutes, { prefix: '/api' });
  await app.register(fileRoutes, { prefix: '/api' });
  await app.register(apiRoutes, { prefix: '/api' });
  await app.register(adminRoutes, { prefix: '/api' });
  await app.register(pushRoutes, { prefix: '/api' });
  await app.register(dailyTaskRoutes, { prefix: '/api' });

  await app.listen({ port: env.PORT, host: '0.0.0.0' });
  attachSocket(app.server);
  attachYjs(app.server);

  // Each startup step is isolated so one failure (e.g. MinIO not ready yet)
  // cannot stop the others, in particular the background workers.
  try {
    await ensureBucket();
  } catch (err) {
    console.warn('[storage] bucket setup deferred:', (err as Error).message);
  }
  try {
    await bootstrapSystem();
  } catch (err) {
    console.warn('[bootstrap] failed:', (err as Error).message);
  }
  try {
    startWorkers();
  } catch (err) {
    console.warn('[workers] failed to start:', (err as Error).message);
  }

  console.log(`\n  YNK API ready → http://localhost:${env.PORT}/api${docsEnabled ? `\n  API docs     → http://localhost:${env.PORT}/api/swagger` : ''}\n`);

  const shutdown = async (signal: string) => {
    console.log(`\n[shutdown] ${signal}`);
    await stopWorkers().catch(() => undefined);
    await closeQueues().catch(() => undefined);
    await app.close().catch(() => undefined);
    await pool.end().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Fatal startup error', err);
  process.exit(1);
});
