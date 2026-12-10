import { createCipheriv, createECDH, createPrivateKey, ECDH, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { q } from '../db';
import { env } from '../env';

const curve = 'prime256v1';
const encode = (value: Buffer) => value.toString('base64url');
function decode(value: string, length: number): Buffer {
  const key = Buffer.from(value, 'base64url');
  if (key.length !== length || encode(key) !== value) throw new Error('Invalid push key');
  return key;
}

function vapidConfig() {
  const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT } = env;
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY || !VAPID_SUBJECT) return null;
  try {
    const publicKey = decode(VAPID_PUBLIC_KEY, 65);
    const privateKey = decode(VAPID_PRIVATE_KEY, 32);
    const subject = new URL(VAPID_SUBJECT);
    if (!((subject.protocol === 'mailto:' && subject.pathname.includes('@'))
      || (subject.protocol === 'https:' && subject.hostname !== 'localhost'))) return null;
    const pair = createECDH(curve);
    pair.setPrivateKey(privateKey);
    if (!timingSafeEqual(pair.getPublicKey(), publicKey)) return null;
    const signer = createPrivateKey({
      format: 'jwk',
      key: { kty: 'EC', crv: 'P-256', x: encode(publicKey.subarray(1, 33)), y: encode(publicKey.subarray(33)), d: VAPID_PRIVATE_KEY },
    });
    return { publicKey: VAPID_PUBLIC_KEY, subject: subject.href, signer };
  } catch {
    return null;
  }
}

const vapid = vapidConfig();
export const pushPublicKey = vapid?.publicKey ?? null;
type SubscriptionKeys = { p256dh: string; auth: string };

export function pushEndpoint(value: string): URL | null {
  try {
    const url = new URL(value);
    // Only contact established browser push providers. Redirects are disabled below.
    const provider = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.push\.apple\.com|[a-z0-9-]+\.(notify|wns)\.windows\.com)$/i;
    if (url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash
      && provider.test(url.hostname) && url.pathname !== '/') return url;
  } catch { /* invalid URL */ }
  return null;
}

export function validPushKeys(keys: SubscriptionKeys): boolean {
  try {
    const key = decode(keys.p256dh, 65);
    decode(keys.auth, 16);
    return key[0] === 4 && Boolean(ECDH.convertKey(key, curve));
  } catch {
    return false;
  }
}

// RFC 8291 single-record aes128gcm encoding. Payloads originate on the server.
function encryptPush(keys: SubscriptionKeys, payload: string): Buffer {
  const ephemeral = createECDH(curve);
  const publicKey = ephemeral.generateKeys();
  const clientKey = decode(keys.p256dh, 65);
  const secret = ephemeral.computeSecret(clientKey);
  const auth = decode(keys.auth, 16);
  const salt = randomBytes(16);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), clientKey, publicKey]);
  const ikm = Buffer.from(hkdfSync('sha256', secret, auth, info, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12));
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const record = Buffer.concat([Buffer.from(payload), Buffer.from([2])]);
  const header = Buffer.alloc(5);
  header.writeUInt32BE(4096);
  header[4] = publicKey.length;
  return Buffer.concat([salt, header, publicKey, cipher.update(record), cipher.final(), cipher.getAuthTag()]);
}

type Subscription = { id: string; endpoint: string; keys: SubscriptionKeys; user_id: string };
type Result = 'sent' | 'expired' | 'failed' | 'missing' | 'disabled';
export const pushTestPath = '/settings?tab=notifications';

async function deliver(sub: Subscription, url: string, test: boolean): Promise<Result> {
  if (!vapid) return 'disabled';
  const endpoint = pushEndpoint(sub.endpoint);
  if (!endpoint) return 'failed';
  let status: number;
  try {
    const token = jwt.sign({ sub: vapid.subject }, vapid.signer, {
      algorithm: 'ES256', audience: endpoint.origin, expiresIn: '12h', noTimestamp: true,
    });
    const payload = JSON.stringify({
      title: 'YNK',
      body: test ? 'Web push notifications are working on this device.' : 'You have a new workspace notification.',
      url,
    });
    const response = await fetch(endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { Authorization: `vapid t=${token}, k=${vapid.publicKey}`, TTL: test ? '60' : '3600', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream' },
      body: new Uint8Array(encryptPush(sub.keys, payload)),
    });
    status = response.status;
    await response.body?.cancel().catch(() => {});
  } catch {
    return 'failed';
  }
  if (status === 404 || status === 410) {
    await q('DELETE FROM user_push_subscriptions WHERE id=$1 AND user_id=$2 AND keys=$3::jsonb', [sub.id, sub.user_id, JSON.stringify(sub.keys)]);
    return 'expired';
  }
  return status >= 200 && status < 300 ? 'sent' : 'failed';
}

export async function sendTestPush(userId: string, endpoint: string): Promise<Result> {
  if (!vapid) return 'disabled';
  const [sub] = await q<Subscription>('SELECT * FROM user_push_subscriptions WHERE user_id=$1 AND endpoint=$2', [userId, endpoint]);
  return sub ? deliver(sub, pushTestPath, true) : 'missing';
}

export async function sendWorkspacePush(workspaceId: string, targets: string[]): Promise<void> {
  if (!vapid || !targets.length) return;
  const subs = await q<Subscription>(
    `SELECT s.* FROM user_push_subscriptions s JOIN users u ON u.id=s.user_id AND u.deleted_at IS NULL
     JOIN workspace_members m ON m.user_id=s.user_id AND m.workspace_id=$1 AND m.status='active'
     JOIN workspaces w ON w.id=m.workspace_id AND w.deleted_at IS NULL
     WHERE s.user_id=ANY($2::uuid[])`, [workspaceId, targets],
  );
  const path = `/?notifications=1&company=${encodeURIComponent(workspaceId)}`;
  for (let i = 0; i < subs.length; i += 8) {
    await Promise.all(subs.slice(i, i + 8).map((sub) => deliver(sub, path, false)));
  }
}
