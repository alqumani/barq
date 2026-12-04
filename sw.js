/* BARQ service worker — simple offline cache for the static shell */
const CACHE = 'barq-v12';
const ASSETS = ['./', './index.html', './css/style.css', './js/config.js', './js/pricing.js', './js/dispatch.js', './js/analytics.js', './js/seed.js', './js/maps.js', './js/app.js', './manifest.json', './icon.svg', './logo-original.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', e => { e.respondWith(caches.match(e.request).then(r => r || fetch(e.request))); });
