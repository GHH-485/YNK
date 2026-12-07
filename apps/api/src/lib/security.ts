import dns from 'node:dns/promises';
import net from 'node:net';
import { badRequest } from './http';

/** Escape text for safe interpolation into HTML. */
export function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

/** Return the URL only if it is plain http(s); otherwise null (blocks javascript:, data:, file:). */
export function safeHttpUrl(value: unknown): string | null {
  try {
    const u = new URL(String(value));
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Make a user-supplied string safe to use as one segment of a storage key. */
export function keySegment(value: unknown, fallback = 'general'): string {
  const cleaned = String(value ?? '').replace(/[^\w.\-]+/g, '_').replace(/^\.+/, '').slice(0, 80);
  return cleaned || fallback;
}

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 10 || a === 127 || a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    );
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    if (v.startsWith('::ffff:')) return isPrivateIp(v.slice(7));
    return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80');
  }
  return true;
}

/**
 * Guard against server-side request forgery: only public http(s) destinations.
 * Set YNK_ALLOW_PRIVATE_WEBHOOKS=true to deliver webhooks to your own LAN services.
 */
export async function assertPublicHttpUrl(raw: string): Promise<void> {
  if (process.env.YNK_ALLOW_PRIVATE_WEBHOOKS === 'true') return;
  let u: URL;
  try { u = new URL(raw); } catch { throw badRequest('Invalid URL'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw badRequest('Only http(s) URLs are allowed');
  if (u.username || u.password) throw badRequest('URLs with credentials are not allowed');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
    throw badRequest('That address is not allowed');
  }
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true }).catch(() => []);
  if (!addrs.length) throw badRequest('Could not resolve that host');
  if (addrs.some((a) => isPrivateIp(a.address))) throw badRequest('That address is not allowed');
}
