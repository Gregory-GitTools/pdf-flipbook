// Сначала сеть, без сети — из кэша. PDF-файлы не кэшируем: они бывают огромными.
const CACHE = 'flipbook-v12';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'icons.js', 'symbols.js', 'library.js', 'books.js', 'voices.js', 'i18n.js', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'lib/ort-wasm-simd-threaded.mjs', 'lib/ort.wasm.bundle.min.mjs', 'lib/page-flip.browser.js', 'lib/pdf-lib.min.js', 'lib/pdf.min.mjs', 'lib/pdf.worker.min.mjs', 'lib/piper-phonemize.js', 'voice/bergamot-translator.js', 'voice/guess-lang.js', 'voice/piper.js', 'voice/reading.js', 'voice/speech.js', 'voice/storage.js', 'voice/timing.js', 'voice/translate-worker.js', 'voice/translate.js'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('flipbook-v') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || /\.pdf$/i.test(url.pathname)) return;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
