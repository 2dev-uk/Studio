// Offline shell: same-origin files are network-first (so updates always win) with a cached fallback;
// the styling/font/logo CDNs are served from cache and refreshed in the background. API calls are never cached.
const CACHE = '2dev-shell-v3';
const CDN = ['cdn.tailwindcss.com', 'fonts.googleapis.com', 'fonts.gstatic.com', 'cdn.simpleicons.org'];
const SHELL = ['./', './index.html', './chat.html', './manifest.json', './icons/icon.svg',
  ...['studio', 'securevault', 'icons', 'connectors', 'storage-driver', 'offline', 'model-adapter', 'highlight', 'models', 'sigv4', 'markdown', 'docx', 'attachments', 'sheets', 'preview', 'http-guard', 'email', 'mock-data', 'backup', 'platform-format', 'markup', 'diff', 'chat-store', 'file-tree', 'file-browser', 'app', 'lineage-engine', 'task-driver', 'mock-services', 'chat', 'chat-connectors'].map((m) => `./js/${m}.js`)];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => Promise.allSettled(SHELL.map((u) => c.add(u)))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
const store = (req, res) => caches.open(CACHE).then((c) => c.put(req, res)).catch(() => {});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === location.origin) {
    e.respondWith(fetch(req).then((res) => { if (res.ok) e.waitUntil(store(req, res.clone())); return res; })
      .catch(async () => (await caches.match(req, { ignoreSearch: true })) || (req.mode === 'navigate' && await caches.match('./index.html')) || Response.error()));
  } else if (CDN.includes(url.hostname)) {
    e.respondWith(caches.match(req).then((hit) => {
      const net = fetch(req).then((res) => { e.waitUntil(store(req, res.clone())); return res; }).catch(() => hit || Response.error());
      return hit || net;
    }));
  }
});
