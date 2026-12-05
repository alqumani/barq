/* BARQ v30 — admin «العملاء» table warning-form fix (§36).
   Live check on v29 found: the inline «⚠️ إضافة إنذار» form in the admin
   «العملاء» (clients) table did NOT submit — the reason typed there was
   never read and the form stayed open — while the identical form in the
   main «المستخدمون» table worked. Root cause: both tables render the same
   user through the shared adminUserRow(), which emitted the warning input
   with the bare id `warn-<userId>` in BOTH tables; the page then held two
   elements with one id and confirmWarn's getElementById always returned
   the FIRST table's (empty) input.
   Pins:
   W1) the open warning dialog renders TWO distinct scoped input ids
       (warn-users-<id> / warn-clients-<id>), never the old bare id, and
       each confirm button passes its own table's scope.
   W2) a reason typed ONLY in the clients-table input submits via
       confirmWarn(id,'clients') — the exact live failure, now fixed.
   W3) scope isolation: text sitting in the users-table input does NOT
       leak into a clients-scope confirm (empty clients input rejects).
   W4) the users-table form still works, incl. the default (no-scope)
       confirmWarn(id) call reading the users input.
   W5) phone consistency: both tables render the user's REAL phone from
       the same record (the v29 live reading of a different number in the
       clients table was a misread — both tables share adminUserRow and
       the single `phone` field; pinned here so it can never drift).
   W6) suspend / reactivate / delete are state-driven (no DOM input), so
       they were never affected — pinned: both tables carry identical
       wiring for them and the actions work end-to-end.
   Harness mirrors tests/v28-confirm-warnings-reports.test.js. */
process.env.TZ = 'Asia/Amman';
const test = require('node:test');
const assert = require('node:assert/strict');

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
const userOf = id => appState().users.find(u => u.id === id);
function login(identifier, password) {
  A.login({ preventDefault() {}, target: { identifier: { value: identifier }, password: { value: password } } });
}
function setEl(id, v) { el(id).value = v; }
function loginAdmin() { login('admin@barq.jo', 'admin123'); A.setAdminTab('users'); }

/* ---------- W1) unique scoped ids, both tables wired ---------- */
test('W1: the warning dialog renders one uniquely-scoped input per table', () => {
  loginAdmin();
  A.warnUser('u-pass1');
  const h = html();
  assert.ok(h.includes('id="warn-users-u-pass1"'), 'users-table input carries the users scope');
  assert.ok(h.includes('id="warn-clients-u-pass1"'), 'clients-table input carries the clients scope');
  assert.ok(!h.includes('id="warn-u-pass1"'), 'the old bare (duplicated) id is gone');
  assert.equal((h.match(/id="warn-/g) || []).length, 2, 'exactly two warning inputs on the page — one per table, no duplicates');
  assert.ok(h.includes(`A.confirmWarn('u-pass1','users')`), 'users-table confirm passes the users scope');
  assert.ok(h.includes(`A.confirmWarn('u-pass1','clients')`), 'clients-table confirm passes the clients scope');
  A.cancelWarn();
  A.logout();
});

/* ---------- W2) the clients-table form submits (the live bug) ---------- */
test('W2: a reason typed in the «العملاء» table submits via the clients scope', () => {
  loginAdmin();
  A.warnUser('u-pass1');
  setEl('warn-users-u-pass1', '');              // users-table copy left empty
  setEl('warn-clients-u-pass1', 'سبب مكتوب في جدول العملاء');
  A.confirmWarn('u-pass1', 'clients');
  const w = userOf('u-pass1').warnings;
  assert.equal(w.length, 1, 'the warning was recorded from the clients table');
  assert.equal(w[0].reason, 'سبب مكتوب في جدول العملاء', 'the reason read is the clients-table one');
  assert.ok(!html().includes('id="warn-clients-u-pass1"'), 'the dialog closed after submit');
  A.logout();
});

/* ---------- W3) scope isolation ---------- */
test('W3: a clients-scope confirm never reads the users-table input', () => {
  loginAdmin();
  A.warnUser('u-pass1');
  setEl('warn-clients-u-pass1', '');            // fresh render: clients input empty
  setEl('warn-users-u-pass1', 'سبب في جدول المستخدمين فقط');
  alerts.length = 0;
  A.confirmWarn('u-pass1', 'clients');
  assert.equal(userOf('u-pass1').warnings.length, 1, 'no warning added — the clients input was empty');
  assert.ok(alerts.length >= 1, 'the empty-reason rejection is explained');
  A.cancelWarn();
  A.logout();
});

/* ---------- W4) users-table form + default scope still work ---------- */
test('W4: the users-table form submits, and confirmWarn(id) defaults to it', () => {
  loginAdmin();
  A.warnUser('u-pass2');
  setEl('warn-clients-u-pass2', '');
  setEl('warn-users-u-pass2', 'سبب من جدول المستخدمين');
  A.confirmWarn('u-pass2'); // no scope — the pre-v30 call shape
  const w = userOf('u-pass2').warnings;
  assert.equal(w.length, 1, 'the warning was recorded from the users table');
  assert.equal(w[0].reason, 'سبب من جدول المستخدمين');
  A.logout();
});

/* ---------- W5) both tables show the user's real phone ---------- */
test('W5: the «العملاء» table renders the same real phone as the users table', () => {
  loginAdmin();
  const h = html();
  const parts = h.split('العملاء (حسابات الركاب والسائقين)');
  assert.equal(parts.length, 2, 'the clients section exists');
  const clients = parts[1];
  assert.ok(clients.includes('0785555555'), 'clients table shows ليان العمري\u2019s real phone (u-pass1)');
  assert.ok(clients.includes('0771111111'), 'clients table shows أحمد السرحان\u2019s real phone (u-driver1)');
  assert.ok(parts[0].includes('0785555555'), 'users table shows the same phone for the same user');
  assert.ok(!clients.includes('0799999999'), 'no placeholder/other number is rendered in the clients table');
  A.logout();
});

/* ---------- W6) suspend / delete wiring in both tables ---------- */
test('W6: suspend/reactivate/delete are wired identically in both tables and work', () => {
  loginAdmin();
  const h = html();
  assert.equal((h.match(/A\.setUserStatus\('u-pass2',true\)/g) || []).length, 2, 'suspend button appears once per table');
  assert.equal((h.match(/A\.deleteUser\('u-pass2'\)/g) || []).length, 2, 'delete button appears once per table');
  // state-driven actions: they never read a DOM input, so the table the
  // admin clicked in is irrelevant — pinned functionally here.
  A.setUserStatus('u-pass2', true);
  assert.equal(userOf('u-pass2').status, 'suspended', 'suspension applies');
  A.setUserStatus('u-pass2', false);
  assert.notEqual(userOf('u-pass2').status, 'suspended', 'reactivation applies');
  A.deleteUser('u-pass2'); // first click arms
  assert.ok(userOf('u-pass2'), 'first delete click only arms the two-step confirm');
  A.deleteUser('u-pass2'); // second click deletes
  assert.equal(userOf('u-pass2'), undefined, 'second delete click removes the account');
  A.logout();
});
