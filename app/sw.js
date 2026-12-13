// Офлайн-копия веб-версии (GitHub Pages): оболочка приложения кэшируется сразу, шрифты и карты
// кодировок — когда понадобятся. Новая версия (VERSION) заменяет кэш целиком.
const VERSION = '1.0.0';
const CACHE = 'octo-pdf-' + VERSION;
const CORE = [
  './', 'index.html', 'css/app.css', 'manifest.webmanifest', 'img/icon.svg',
  'js/app.js', 'js/util.js', 'js/state.js', 'js/fonts.js', 'js/pdfjs.js', 'js/pdftext.js', 'js/textedit.js',
  'js/export.js', 'js/sidebar.js', 'js/search.js', 'js/signature.js', 'js/platform.js', 'js/version.js',
  'vendor/pdfjs/pdf.min.mjs', 'vendor/pdfjs/pdf.worker.min.mjs', 'vendor/pdf-lib/pdf-lib.min.js',
  'vendor/fontkit/fontkit.umd.min.js', 'vendor/fonts/sans/400Regular.ttf',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('octo-pdf-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then(async c => {
    const hit = await c.match(e.request, { ignoreSearch: true });
    if (hit) return hit;
    const r = await fetch(e.request);
    if (r.ok) c.put(e.request, r.clone());
    return r;
  }));
});
