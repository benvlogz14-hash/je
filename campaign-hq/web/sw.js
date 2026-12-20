// Campaign HQ's service worker: lets the app open when the connection drops, without ever getting in the way of
// fresh data. It never touches /api, /hooks, /oauth, /l, /files, /dev, /auth or /legal (and nothing from other sites).
// Pages, scripts and styles: network first (so an update shows on the next load), the cached copy when offline.
// Fonts and icons: cache first. Old caches are deleted on activate. Offline with nothing cached: a small offline page.

const VERSION = 'v1';
const SHELL = `hq-shell-${VERSION}`;   // pages, scripts, styles, manifest
const ASSETS = `hq-assets-${VERSION}`; // fonts and icons
const KEEP = [SHELL, ASSETS];
const NEVER = ['/api', '/hooks', '/oauth', '/l', '/files', '/dev', '/auth', '/legal', '/sw.js'];
const PRECACHE = ['/', '/css/tokens.css', '/css/kit.css', '/manifest.webmanifest'];

const OFFLINE_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>Offline - Campaign HQ</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f5f5f7; color: #1d1d1f;
    font: 17px/1.45 -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", system-ui, sans-serif; }
  main { max-width: 420px; margin: 24px; padding: 32px 28px; background: #fff; border-radius: 24px; text-align: center;
    box-shadow: 0 1px 2px rgba(0,0,0,.06), 0 8px 24px rgba(0,0,0,.06); }
  h1 { font-size: 22px; margin: 0 0 8px; }
  p { margin: 0 0 20px; color: #515154; }
  button { font: inherit; font-weight: 600; border: 0; border-radius: 999px; padding: 12px 22px; min-height: 44px;
    background: #cdeedd; color: #0f4a2f; cursor: pointer; }
  button:focus-visible { outline: 3px solid #0a66c2; outline-offset: 2px; }
  @media (prefers-color-scheme: dark) { body { background: #000; color: #f5f5f7; } main { background: #1c1c1e; } p { color: #aeaeb2; }
    button { background: #1f4d36; color: #d8f5e6; } }
</style></head><body><main>
<h1>You are offline</h1>
<p>Campaign HQ could not reach the internet. Your work is safe on the server. Try again when you are connected.</p>
<button type="button" onclick="location.reload()">Try again</button>
</main></body></html>`;

function skip(url) {
  return NEVER.some((p) => url.pathname === p || url.pathname.startsWith(p + '/'));
}
const isAsset = (url, req) => req.destination === 'font' || req.destination === 'image' || url.pathname.startsWith('/fonts/') || url.pathname.startsWith('/icons/');
const isShell = (url, req) => req.mode === 'navigate' || ['script', 'style', 'manifest', 'worker'].includes(req.destination)
  || /\.(m?js|css|webmanifest|html)$/.test(url.pathname);

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    // Best effort: a missing file must not stop the worker from installing.
    await Promise.all(PRECACHE.map((u) => fetch(u, { cache: 'no-cache' }).then((r) => (r.ok ? cache.put(u, r) : null)).catch(() => null)));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (!KEEP.includes(name)) await caches.delete(name);
    await self.clients.claim();
  })());
});

function cacheable(res) { return res && res.ok && res.status === 200 && res.type === 'basic'; }

async function networkFirst(req, isPage) {
  const cache = await caches.open(SHELL);
  try {
    const res = await fetch(req);
    if (cacheable(res) && !(res.headers.get('cache-control') || '').includes('no-store')) cache.put(req, res.clone());
    return res;
  } catch (e) {
    const hit = await cache.match(req, { ignoreSearch: !isPage });
    if (hit) return hit;
    if (isPage) {
      return new Response(OFFLINE_HTML, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }
    return Response.error();
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(ASSETS);
  const hit = await cache.match(req);
  if (hit) return hit;
  try {
    const res = await fetch(req);
    if (cacheable(res)) cache.put(req, res.clone());
    return res;
  } catch (e) {
    return Response.error();
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (skip(url)) return;
  if ((req.headers.get('accept') || '').includes('text/event-stream')) return;
  if (isAsset(url, req)) { event.respondWith(cacheFirst(req)); return; }
  if (isShell(url, req)) { event.respondWith(networkFirst(req, req.mode === 'navigate')); }
});

// Exposed for the test page (the worker scope only).
self.__hq = { skip, NEVER, VERSION };
