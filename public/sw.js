/* Ludo League service worker: the app shell opens instantly and works offline
   (the free server sleeps when idle, and phones lose signal). Only /api and /ws need the network. */
const CACHE = 'll-shell-v1';

self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['/']).catch(() => {}))); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/ws' || url.pathname === '/healthz' || url.pathname.startsWith('/admin')) return;
  const key = req.mode === 'navigate' ? '/' : req;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const net = fetch(req).then((r) => { if (r.ok) cache.put(key, r.clone()); return r; });
    const cached = await cache.match(key);
    // Fresh when the network answers quickly; otherwise (asleep server / no signal) the saved copy right away.
    const quick = new Promise((res) => setTimeout(() => res(cached || null), 2500));
    try {
      return (await Promise.race([net, quick])) || (await net);
    } catch {
      return cached || Response.error();
    }
  })());
});
