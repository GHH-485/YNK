const CACHE_PREFIX = 'ynk-static-';
const STATIC_CACHE = `${CACHE_PREFIX}v1`;
const HASHED_ASSET = /^\/assets\/[\w-]+-[\w-]{8,}\.[\w]+$/;

self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== STATIC_CACHE)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || request.method !== 'GET') return;
  if (/^\/(api|auth|socket\.io|ws|storage)(\/|$)/.test(url.pathname) || request.headers.has('authorization')) return;

  if (request.mode === 'navigate') {
    event.respondWith(fetch(request, { cache: 'no-store' }).catch(() => new Response(
      'YNK is offline. Reconnect to the server and reload this page.',
      { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } },
    )));
    return;
  }
  if (!HASHED_ASSET.test(url.pathname) || url.search || request.headers.has('range')) return;

  event.respondWith((async () => {
    const cache = await caches.open(STATIC_CACHE).catch(() => null);
    const cached = await cache?.match(request).catch(() => undefined);
    if (cached) return cached;

    const response = await fetch(request);
    if (cache && response.status === 200 && !response.redirected
      && !response.headers.get('content-type')?.includes('text/html')
      && !/\b(no-store|private)\b/i.test(response.headers.get('cache-control') ?? '')) {
      await cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  })());
});
