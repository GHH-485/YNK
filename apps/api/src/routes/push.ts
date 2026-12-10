import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { one, q } from '../db';
import { badRequest, conflict, parse } from '../lib/http';
import { pushEndpoint, pushPublicKey, sendTestPush, validPushKeys } from '../services/push';

const endpointBody = z.object({ endpoint: z.string().max(4096) });
const subscriptionBody = endpointBody.extend({
  keys: z.object({ p256dh: z.string().max(90), auth: z.string().max(24) }),
});

export default async function pushRoutes(app: FastifyInstance) {
  const auth = { preHandler: [app.authenticate] };
  app.get('/push/key', auth, async () => ({ publicKey: pushPublicKey }));
  app.post('/push/status', auth, async (req) => {
    const { endpoint } = parse(endpointBody, req.body);
    return { subscribed: Boolean(await one('SELECT id FROM user_push_subscriptions WHERE user_id=$1 AND endpoint=$2', [req.user.sub, endpoint])) };
  });
  app.put('/push/subscription', auth, async (req) => {
    if (!pushPublicKey) throw conflict('Web push is unavailable until the server is configured.');
    const { endpoint, keys } = parse(subscriptionBody, req.body);
    if (!pushEndpoint(endpoint) || !validPushKeys(keys)) throw badRequest('Unsupported or invalid browser push subscription.');
    const saved = await one(
      `INSERT INTO user_push_subscriptions (user_id, endpoint, keys) VALUES ($1,$2,$3::jsonb)
       ON CONFLICT (endpoint) DO UPDATE SET user_id=EXCLUDED.user_id, keys=EXCLUDED.keys
       WHERE user_push_subscriptions.user_id=EXCLUDED.user_id OR user_push_subscriptions.keys=EXCLUDED.keys
       RETURNING id`, [req.user.sub, endpoint, JSON.stringify(keys)],
    );
    if (!saved) throw conflict('This browser subscription belongs to another account.');
    return { subscribed: true };
  });
  app.delete('/push/subscription', auth, async (req) => {
    const { endpoint } = parse(endpointBody, req.body);
    await q('DELETE FROM user_push_subscriptions WHERE user_id=$1 AND endpoint=$2', [req.user.sub, endpoint]);
    return { subscribed: false };
  });
  app.post('/push/test', { ...auth, config: { rateLimit: { max: 3, timeWindow: '1 minute' } } }, async (req) => {
    const { endpoint } = parse(endpointBody, req.body);
    return { result: await sendTestPush(req.user.sub, endpoint) };
  });
}
