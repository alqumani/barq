/* BARQ update-hardening tests (§19, 2026-12-04): a phone stuck on an old
   cached build must self-update. Pins:
   U1) sw.js cache name is barq-v27, keeps skipWaiting + clients.claim, and
       deletes every non-current cache on activate
   U2) index.html carries the controllerchange → reload-once guard
       (sessionStorage flag, no loop) and proactively calls
       registration.update() on load + visibilitychange
   U3) the footer shows the visible version stamp «برق — الإصدار 23» and the
       old «نسخة MVP v1 تجريبية» text is gone
   U4) the booking-form heading is exactly «حجز رحلة» (owner asked to delete
       the «— طلب راكب» / «توزيع ذكي» phrasing entirely) */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(root, 'js', 'app.js'), 'utf8');

test('U1: sw.js is barq-v78, takes control fast, and purges old caches on activate', () => {
  assert.match(sw, /const CACHE = 'barq-v78';/, 'cache name bumped to barq-v78');
  assert.ok(sw.includes('skipWaiting()'), 'skipWaiting kept');
  assert.ok(sw.includes('clients.claim()'), 'clients.claim kept');
  assert.ok(sw.includes('caches.keys()') && sw.includes('k !== CACHE') && sw.includes('caches.delete(k)'),
    'activate deletes every cache whose name !== current');
});

test('U2: index.html reloads once on controllerchange and checks for SW updates', () => {
  assert.ok(index.includes("addEventListener('controllerchange'"), 'controllerchange listener present');
  assert.ok(index.includes("sessionStorage.getItem('barq-sw-reloaded')"), 'reload-once guard reads the flag');
  assert.ok(index.includes("sessionStorage.setItem('barq-sw-reloaded', '1')"), 'reload-once guard sets the flag');
  assert.ok(index.includes('location.reload()'), 'guarded reload present');
  assert.ok(index.includes('reg.update()'), 'registration.update() called proactively');
  assert.ok(index.includes('visibilitychange'), 'update check repeats when the app becomes visible');
  assert.ok(index.indexOf('controllerchange') < index.indexOf('js/config.js'),
    'auto-update script runs before the app scripts');
});

test('U3: footer shows the v39 version stamp, old MVP text gone', () => {
  assert.ok(index.includes('برق — الإصدار 78'), 'visible version stamp «برق — الإصدار 78» in the footer');
  assert.ok(!index.includes('نسخة MVP v1 تجريبية'), 'old «نسخة MVP v1 تجريبية» text removed');
});

test('U4: booking-form heading is exactly «حجز رحلة»', () => {
  assert.ok(app.includes('<h2>حجز رحلة</h2>'), 'shortened heading present');
  assert.ok(!app.includes('حجز رحلة — طلب راكب'), 'old «— طلب راكب» heading removed');
  assert.ok(!app.includes('توزيع ذكي'), '«توزيع ذكي» phrasing stays deleted');
});
