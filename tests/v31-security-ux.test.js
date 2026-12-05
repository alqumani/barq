/* BARQ v31 — urgent security/UX patch (§37).
   Three owner/review-driven fixes:
   1) The login screen advertised the demo accounts (emails + passwords,
      one-tap knowledge of the ADMIN credentials) — a reviewer flagged it
      as the single worst exposure. The accounts stay functional for the
      owner's closed testing (typed login), but the login VIEW must carry
      no demo email, no demo password and no demo panel at all.
   2) Proposed departure defaults could be in the past: the booking form
      opened on the hardcoded «2026-12-05T08:00» even after that moment,
      and the chat date+time step prefilled today/08:00 the same way.
      Every proposed default now passes ensureFutureDT (kept if ahead,
      else now + 1h rounded up to the next half-hour). Times the user
      explicitly picks (chat time chips) are untouched — v25 W9 pins that
      a picked «today 08:00» still matches today's published trip.
   3) The driver's request/trip tables overflowed a 390px phone (measured
      ~517px) and pushed the page sideways. Every driver-side table now
      sits in a .tbl-wrap that scrolls horizontally INSIDE its card; the
      v29 body overflow-x clip stays as the outer guard.
   Harness mirrors tests/v30-admin-clients-fix.test.js. */
process.env.TZ = 'Asia/Amman';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

/* ---------- Browser stubs ---------- */
const elements = new Map();
function el(id) {
  if (!elements.has(id)) elements.set(id, { id, value: '', checked: false, innerHTML: '', textContent: '', style: {}, classList: { add() {}, remove() {} }, focus() {}, scrollIntoView() {} });
  return elements.get(id);
}
const store = new Map();
global.localStorage = {
  getItem: k => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: k => store.delete(k)
};
const fakeCtx = {
  fillStyle: '', strokeStyle: '', font: '', textAlign: '', direction: '', lineWidth: 1,
  fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
  fillText() {}, measureText(t) { return { width: String(t).length * 10 }; }
};
function fakeCanvas() {
  return { width: 0, height: 0, getContext: () => fakeCtx,
    toDataURL: () => 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64') };
}
let slotRegistry = [];
global.document = {
  getElementById: el, activeElement: null, visibilityState: 'visible', addEventListener() {},
  createElement: tag => tag === 'canvas' ? fakeCanvas() : { style: {}, setAttribute() {}, click() {}, remove() {} },
  querySelectorAll: () => slotRegistry,
  head: { appendChild() {} }, body: { appendChild() {} }
};
global.window = globalThis;
global.self = globalThis;
const alerts = [];
global.alert = m => { alerts.push(String(m)); };
global.confirm = () => true;
global.prompt = () => null;
global.fetch = () => Promise.reject(new Error('offline in tests'));
class FakeMap { constructor(elm, opts) { this.el = elm; this.opts = opts; } setCenter() {} fitBounds() {} }
class FakeMarker { constructor(opts) { this.opts = opts; } setPosition() {} addListener() {} }
class FakePolyline { constructor(opts) { this.opts = opts; } setMap() {} }
class FakeBounds { extend() {} }
global.google = { maps: { Map: FakeMap, Marker: FakeMarker, Polyline: FakePolyline, LatLngBounds: FakeBounds } };

require('../js/pricing.js');
require('../js/dispatch.js');
require('../js/analytics.js');
require('../js/seed.js');
require('../js/geo-data.js');
require('../js/maps.js');
const seedState = globalThis.BARQ_seedState();
seedState.users.forEach(u => { if (u.driver && u.driver.subscription) u.driver.subscription.end = '2027-12-31'; });
global.localStorage.setItem('barq_state_v1', JSON.stringify(seedState));
require('../js/app.js');
globalThis.BARQ_CONFIG = { GOOGLE_MAPS_API_KEY: '' };

const A = globalThis.A;
const appState = () => JSON.parse(global.localStorage.getItem('barq_state_v1'));
const html = () => el('app').innerHTML;
function login(identifier, password) {
  A.login({ preventDefault() {}, target: { identifier: { value: identifier }, password: { value: password } } });
}
const appSrc = fs.readFileSync(path.join(__dirname, '..', 'js', 'app.js'), 'utf8');
const cssSrc = fs.readFileSync(path.join(__dirname, '..', 'css', 'style.css'), 'utf8');
function dtValue(h, id) {
  const m = h.match(new RegExp('id="' + id + '"[^>]*value="([^"]+)"'));
  return m ? m[1] : null;
}
function assertFuture(dtStr, label) {
  assert.ok(dtStr, label + ': a datetime value is rendered');
  const t = new Date(dtStr).getTime();
  assert.ok(!isNaN(t), label + ': value parses as a datetime — ' + dtStr);
  assert.ok(t > Date.now() - 60000, label + ': proposed departure is not in the past — ' + dtStr);
}

/* ---------- N1) the login view advertises NO demo accounts ---------- */
test('N1: login view contains no demo emails, passwords or demo panel', () => {
  A.logout();
  login('nobody@barq.jo', 'wrong'); // forces a fresh login-view render (with the error notice)
  const h = html();
  assert.ok(h.includes('تسجيل الدخول'), 'the login view itself still renders');
  assert.ok(h.includes('name="identifier"'), 'the typed-login form is intact');
  for (const s of ['admin@barq.jo', 'driver@barq.jo', 'passenger@barq.jo', 'staff@barq.jo',
                   'admin123', 'driver123', 'pass123', 'staff123',
                   'demo-accts', 'حسابات تجريبية', '0790000000']) {
    assert.ok(!h.includes(s), 'login view must not contain: ' + s);
  }
  assert.ok(!appSrc.includes('demo-accts'), 'the demo panel markup is gone from app.js entirely');
  assert.ok(!appSrc.includes('admin@barq.jo') && !appSrc.includes('passenger@barq.jo'),
    'no demo email is hard-coded anywhere in app.js');
});

/* ---------- N2) the accounts themselves still sign in by typing ---------- */
test('N2: typed login still works for admin, driver and passenger', () => {
  login('admin@barq.jo', 'admin123');
  assert.ok(html().includes('لوحة تحكم BARQ'), 'admin reaches the dashboard by typing credentials');
  A.logout();
  login('driver@barq.jo', 'driver123');
  assert.ok(html().includes('طلبات جديدة'), 'driver reaches his home by typing credentials');
  A.logout();
  login('passenger@barq.jo', 'pass123');
  assert.ok(html().includes('احجز'), 'passenger reaches his home by typing credentials');
  A.logout();
});

/* ---------- N3) the booking form's default datetime is never past ---------- */
test('N3: booking form opens on a future default departure', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('book');
  const v = dtValue(html(), 'bk-dt');
  assertFuture(v, 'booking form');
  assert.notEqual(v, '2026-12-05T08:00', 'the old hardcoded default is gone');
  A.logout();
});

/* ---------- N4) the «اليوم» chip cannot propose a past departure ---------- */
test('N4: bookDateChip(0) with a stale time part still lands in the future', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('book');
  const now = new Date();
  const today = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
  el('bk-dt').value = today + 'T00:05'; // a time part that is past for almost the whole day
  A.bookFieldChange();                  // capture the typed value into the preserved form state
  A.bookDateChip(0);                    // «اليوم» — keeps the time part, must not stay in the past
  assertFuture(dtValue(html(), 'bk-dt'), '«اليوم» chip');
  A.logout();
});

/* ---------- N5) the chat date+time step prefills a future default ---------- */
test('N5: chat «تاريخ آخر» inputs default to a future date+time and submit as-is', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('chat');
  A.chatAnswer('from', 'mafraq');
  A.chatAnswer('to', 'amman');
  A.chatAnswer('when', 'date');
  const h = html();
  const dv = dtValue(h, 'chat-date'), tv = dtValue(h, 'chat-time');
  assert.ok(dv && tv, 'both chat date and time inputs render with prefilled values');
  assertFuture(dv + 'T' + tv, 'chat date+time default');
  el('chat-date').value = dv; el('chat-time').value = tv;
  A.chatSetDateTime();
  assert.ok(html().includes('كم مقعداً تحتاج؟'), 'accepting the proposed default advances the chat to seats');
  A.chatReset();
  A.logout();
});

/* ---------- N6) driver tables are wrapped; the page cannot widen ---------- */
test('N6: driver request/trip tables sit in .tbl-wrap scroll containers', () => {
  login('driver@barq.jo', 'driver123');
  const home = html();
  assert.ok(home.includes('طلبات جديدة'), 'driver home renders his requests section');
  assert.ok(home.includes('<div class="tbl-wrap"><table>'), 'driver-home request tables are wrapped');
  A.setTab('mytrips');
  assert.ok(html().includes('<div class="tbl-wrap"><table>'), 'driver trips view tables are wrapped');
  A.logout();
  const wrap = cssSrc.match(/\.tbl-wrap\{([^}]*)\}/);
  assert.ok(wrap && wrap[1].includes('overflow-x:auto') && wrap[1].includes('max-width:100%'),
    '.tbl-wrap scrolls horizontally inside its card');
  assert.ok(/\.tbl-wrap>table\{[^}]*min-width:/.test(cssSrc), 'the wrapped table keeps a readable min-width');
  const body = cssSrc.match(/body\{([^}]*)\}/);
  assert.ok(body && (body[1].includes('overflow-x:clip') || body[1].includes('overflow-x:hidden')),
    'the global body overflow-x guard from v29 is still in place');
});
