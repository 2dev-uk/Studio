const CACHE = '2dev-studio-v3';
const ASSETS = ['./', './index.html', './legacy.html', './styles.css', './manifest.json', './icons/icon.svg',
  './js/app.js', './js/lineage-engine.js', './js/storage-driver.js', './js/task-driver.js', './js/model-adapter.js',
  './js/studio.js', './js/connectors.js', './js/securevault.js', './js/icons.js', './js/models.js', './js/sigv4.js'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// Network-first for same-origin assets (fresh deploys win), cache fallback offline. API calls pass through.
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => {
    const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r;
  }).catch(() => caches.match(e.request)));
});
