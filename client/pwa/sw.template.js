/*
 * Service worker for the Daily Workout Tracker (hand-written, no library).
 *
 * Caching per kind of resource:
 *   - App shell (index.html, offline.html, manifest, icons, boot.js): precached at install.
 *   - Built assets (/assets/*, content-hashed file names): precached at install, then cache-first —
 *     a hashed file never changes, a new build has new names.
 *   - Page navigations: cache-first. The precached index.html of this version is served at once, so the
 *     app opens instantly whether the home server is up, stopped, or unreachable (another network, PC
 *     off: a connection that hangs instead of failing). The shell is static, and a new version arrives
 *     as a new service worker (see Updates), so cache-first never serves a stale build for long. Only
 *     when no shell is cached does the page come from the network (with a timeout), else offline.html.
 *   - /api/*: never cached and never touched here. Data offline comes from IndexedDB, not from cached
 *     responses, so no account or admin data ever lands in the Cache Storage.
 *
 * Updates: a new build changes this file (its precache list and VERSION are injected at build time).
 * The new worker installs next to the old one and waits; the page shows "Update", which sends
 * SKIP_WAITING. The offline queue is in IndexedDB and is not affected by the switch.
 */
const VERSION = '__SW_VERSION__';
const PRECACHE = /** @type {string[]} */ (__SW_PRECACHE__);
const CACHE = `wt-shell-${VERSION}`;
const NAV_TIMEOUT_MS = 3500;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) =>
      // `cache: 'reload'` bypasses the HTTP cache so the precache is exactly this build.
      cache.addAll(PRECACHE.map((url) => new Request(url, { cache: 'reload' }))),
    ),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith('wt-shell-') && k !== CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

async function fromNetworkWithTimeout(request) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), NAV_TIMEOUT_MS);
  try {
    return await fetch(request, { signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function navigate(request) {
  const cache = await caches.open(CACHE);
  const shell = await cache.match('/index.html');
  if (shell) return shell;
  try {
    const res = await fromNetworkWithTimeout(request);
    // A server error page is not better than the offline page.
    if (res.ok) return res;
    throw new Error(`HTTP ${res.status}`);
  } catch {
    return (await cache.match('/offline.html')) || Response.error();
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok && res.type === 'basic') cache.put(request, res.clone());
  return res;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Never intercept the API: no caching of account, admin or sync responses.
  if (url.pathname.startsWith('/api/')) return;
  if (request.mode === 'navigate') {
    event.respondWith(navigate(request));
    return;
  }
  if (url.pathname.startsWith('/assets/') || PRECACHE.includes(url.pathname)) {
    event.respondWith(cacheFirst(request));
  }
  // Anything else: the browser's normal handling.
});
