/* BARQ service worker — simple offline cache for the static shell.
   Update hardening (v13): skipWaiting + clients.claim so a new worker takes
   control immediately, and on activate ALL older caches are deleted so no
   stale build can be served again. index.html reloads once on
   controllerchange, so updates land automatically on users' phones. */
const CACHE = 'barq-v81';
const ASSETS = ['./', './index.html', './css/style.css', './js/config.js', './js/pricing.js', './js/dispatch.js', './js/analytics.js', './js/geo-data.js', './js/maps.js', './js/qr.js', './js/vendor/jsQR.js', './js/ui-feedback.js', './js/app.js', './manifest.json', './icon.svg', './assets/logo-symbol.svg', './assets/logo-symbol-dark.svg', './logo-original.png', './icon-192.png', './icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => { e.respondWith(caches.match(e.request).then(r => r || fetch(e.request))); });
