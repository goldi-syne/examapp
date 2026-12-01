/* ExamPortal service worker – makes the app installable and usable offline.
   - App files: network first (so a new deploy shows up at once), cache as fallback offline.
   - Big libraries (lib/) and the OCR engine/language data from the CDN: cache first.
   Question papers are never fetched or stored here: they are read straight from the user's file. */
const VERSION = 'v1';
const APP = 'examportal-app-' + VERSION;
const LIBS = 'examportal-libs-' + VERSION;
const SHELL = [
  './', 'index.html', 'styles.css', 'app.js', 'parser.js', 'legacy-marathi.js', 'analytics.js',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png',
];
const LIB_FILES = ['lib/pdf.min.js', 'lib/pdf.worker.js', 'lib/mammoth.browser.min.js'];

self.addEventListener('install', (e) => {
  e.waitUntil(Promise.all([
    caches.open(APP).then((c) => c.addAll(SHELL)),
    caches.open(LIBS).then((c) => c.addAll(LIB_FILES)),
  ]).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('examportal-') && k !== APP && k !== LIBS).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

const isCdn = (url) => url.hostname === 'cdn.jsdelivr.net' || url.hostname === 'unpkg.com';

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (isCdn(url) || (url.origin === location.origin && url.pathname.includes('/lib/'))) {
    // cache first: versioned files that never change
    e.respondWith(caches.open(LIBS).then(async (c) => {
      const hit = await c.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok || res.type === 'opaque') c.put(req, res.clone());
      return res;
    }));
    return;
  }

  if (url.origin !== location.origin) return;
  // network first for the app itself
  e.respondWith(fetch(req).then((res) => {
    if (res.ok) caches.open(APP).then((c) => c.put(req, res.clone()));
    return res;
  }).catch(() => caches.match(req, { ignoreSearch: true })
    .then((hit) => hit || (req.mode === 'navigate' ? caches.match('index.html') : Response.error()))));
});
