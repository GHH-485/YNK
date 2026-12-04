#!/usr/bin/env node
// Smoke test for the YNK Fastify API. Requires a running API (and Postgres/Redis).
// Usage: YNK_API_URL=http://localhost:54000 YNK_EMAIL=owner@ynk.local YNK_PASSWORD=ChangeMe123! node scripts/smoke-api.mjs
import process from 'node:process';

const BASE = (process.env.YNK_API_URL || 'http://localhost:54000').replace(/\/$/, '');
const EMAIL = process.env.YNK_EMAIL || 'owner@ynk.local';
const PASSWORD = process.env.YNK_PASSWORD || 'ChangeMe123!';

let token = '';
let workspaceId = '';
const results = [];

async function step(name, fn) {
  const start = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - start });
    console.log(`PASS  ${name} (${Date.now() - start}ms)`);
  } catch (err) {
    results.push({ name, ok: false, ms: Date.now() - start, error: err?.message || String(err) });
    console.log(`FAIL  ${name}: ${err?.message || err}`);
  }
}

async function request(path, init = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  if (!res.ok) throw new Error(`${res.status} ${path}: ${typeof body === 'string' ? body : JSON.stringify(body)}`);
  return body;
}

await step('health', async () => {
  const body = await request('/api/health');
  if (!body?.ok && body?.status !== 'ok') throw new Error('health did not report ok');
});

await step('login', async () => {
  const body = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  token = body?.accessToken || body?.token || body?.access_token;
  if (!token) throw new Error('no access token in login response');
});

await step('current workspace', async () => {
  const body = await request('/api/workspaces/current');
  workspaceId = body?.id || body?.workspace?.id;
  if (!workspaceId) throw new Error('no workspace id');
});

await step('tree', async () => {
  await request(`/api/workspaces/${workspaceId}/tree`);
});

await step('tasks', async () => {
  const body = await request(`/api/tasks?workspaceId=${workspaceId}&everything=true&limit=5`);
  if (!Array.isArray(body?.tasks)) throw new Error('tasks is not an array');
});

await step('channels', async () => {
  const body = await request(`/api/channels?workspaceId=${workspaceId}`);
  if (!Array.isArray(body?.channels ?? body)) throw new Error('channels is not an array');
});

await step('docs', async () => {
  await request(`/api/docs?workspaceId=${workspaceId}`);
});

await step('goals', async () => {
  await request(`/api/goals?workspaceId=${workspaceId}`);
});

await step('time entries', async () => {
  await request('/api/timesheets?workspaceId=' + workspaceId);
});

await step('notifications', async () => {
  await request(`/api/notifications?workspaceId=${workspaceId}`);
});

// Optional: only server admins can read queues.
try {
  await request('/api/admin/queues');
  console.log('PASS  admin queues (optional)');
} catch (err) {
  console.log(`SKIP  admin queues (optional): ${err?.message || err}`);
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) {
  for (const f of failed) console.log(`  - ${f.name}: ${f.error}`);
  process.exit(1);
}
