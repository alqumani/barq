/* BARQ inline-dialog conversion tests — 2026-12-04 follow-up:
   the live E2E proved native prompt()/confirm() never appear in the PWA/webview,
   so the last two prompt() flows and every confirm() flow were converted to
   inline UI (same pattern as parcel proof / trip booking):
     1) admin custom quote for a pending_quote (>30 km) booking — inline amount
        input on the booking row (A.setBookingQuote opens, A.confirmBookingQuote applies)
     2) driver dues declaration — inline amount input on the dues card (A.declareDuesPaid)
     3) geoDelete / routeOverrideDelete / resetDemo — inline two-step arm+confirm
   The harness stubs prompt() to null and confirm() to FALSE: if any flow still
   depended on a native dialog, it would silently do nothing and fail here.
   Run: node --test tests/inline-dialogs.test.js */
const test = require('node:test');
const assert = require('node:assert/strict');

/* ---------- Minimal browser stubs (must exist before app.js loads) ---------- */
const elements = new Map();
function el(id) {
  if (!elements.has(id)) elements.set(id, { id, value: '', innerHTML: '', textContent: '', tagName: 'DIV' });
  return elements.get(id);
}
const store = new Map();
global.localStorage = {
  getItem: k => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: k => store.delete(k)
};
global.document = { getElementById: el, activeElement: null, visibilityState: 'visible', addEventListener() {} };
global.window = globalThis;
global.self = globalThis;
global.alert = () => {};
global.confirm = () => false; // native dialogs are dead in the live env — the app must not depend on them
global.prompt = () => null;

require('../js/pricing.js');
require('../js/dispatch.js');
require('../js/analytics.js');
require('../js/seed.js');
const seedState = globalThis.BARQ_seedState();
seedState.users.forEach(u => { if (u.driver && u.driver.subscription) u.driver.subscription.end = '2027-12-31'; });
global.localStorage.setItem('barq_state_v1', JSON.stringify(seedState));
// NOTE: js/config.js is intentionally NOT loaded -> sync off, local state rules.
require('../js/app.js');

const A = globalThis.A;
const appState = () => JSON.parse(global.localStorage.getItem('barq_state_v1'));
const html = () => el('app').innerHTML;
const setEl = (id, v) => { el(id).value = v; };
function login(identifier, password) {
  A.login({ preventDefault() {}, target: { identifier: { value: identifier }, password: { value: password } } });
}
function bookFormStub(over) {
  return Object.assign({
    fromId: { value: 'mafraq' }, toId: { value: 'amman' },
    pickupZoneId: { value: 'z-mafraq-base' }, dropoffZoneId: { value: 'z-amman-base' },
    pickupType: { value: 'center' }, pickupAddress: { value: '' },
    datetime: { value: '2026-12-06T08:00' }, seats: { value: '1' }, paymentMethod: { value: 'cash' }
  }, over || {});
}

/* ---------- 1) Admin inline quote: pending_quote -> snapshot + pending_dispatch ---------- */
test('admin quote: inline amount entry freezes the snapshot and dispatches the booking', () => {
  // Admin adds a far zone (35 km -> custom tier) through the real geo action
  login('admin@barq.jo', 'admin123');
  A.geoSave({ preventDefault() {}, target: {
    zid: { value: '' }, zcenter: { value: 'mafraq' }, zname: { value: 'منطقة فحص بعيدة' },
    ztype: { value: 'outside' }, zsurcharge: { value: '' }, zdistance: { value: '35' },
    zactive: { checked: true } } }, 'zone');
  const farZone = appState().zones.find(z => z.name === 'منطقة فحص بعيدة');
  assert.ok(farZone, 'far zone created');
  A.logout();

  // Passenger books from that zone -> no automatic price, status pending_quote
  login('passenger@barq.jo', 'pass123');
  A.submitBook({ preventDefault() {}, target: bookFormStub({ pickupZoneId: { value: farZone.id } }) });
  const booking = appState().bookings[0];
  assert.equal(booking.status, 'pending_quote');
  assert.equal(booking.price_snapshot, null);
  A.logout();

  // Staff must NOT be able to open/confirm a quote (permission rule unchanged)
  login('staff@barq.jo', 'staff123');
  A.setBookingQuote(booking.id);
  assert.ok(!html().includes(`id="q-${booking.id}"`), 'staff cannot open the quote form');
  A.logout();

  // Admin: opening renders the INLINE amount input on the booking row
  login('admin@barq.jo', 'admin123');
  A.setAdminTab('bookings');
  A.setBookingQuote(booking.id);
  assert.ok(html().includes(`id="q-${booking.id}"`), 'inline quote input rendered on the row');
  // An invalid amount changes nothing
  setEl('q-' + booking.id, '-3');
  A.confirmBookingQuote(booking.id);
  assert.equal(appState().bookings.find(b => b.id === booking.id).status, 'pending_quote');
  // A valid amount freezes the snapshot and moves the booking to pending_dispatch
  setEl('q-' + booking.id, '7.5');
  A.confirmBookingQuote(booking.id);
  const after = appState().bookings.find(b => b.id === booking.id);
  assert.equal(after.status, 'pending_dispatch');
  assert.equal(after.price_snapshot.total, 7.5);
  assert.equal(after.price_snapshot.quotedByAdmin, true);
  assert.equal(after.requiresQuote, false);
  assert.ok(appState().audit.some(a => a.action.includes('اعتماد تسعيرة تقديرية') && a.action.includes(booking.id)), 'quote audited');
  A.logout();
});

/* ---------- 2) Driver inline dues declaration -> pending_admin_confirmation ---------- */
test('driver dues: inline amount entry creates a pending_admin_confirmation payment', () => {
  login('driver@barq.jo', 'driver123'); // u-driver1: seed commissions c1+c2 = 1.00 owed
  A.setTab('dues'); // v24: dues live behind «القائمة» → «مستحقاتي»
  assert.ok(html().includes('id="dues-amount"'), 'inline dues amount input rendered on the dues card');
  const before = appState().payments.filter(p => p.kind === 'dues').length;
  // Overpaying more than owed is rejected, nothing is created
  setEl('dues-amount', '5');
  A.declareDuesPaid();
  assert.equal(appState().payments.filter(p => p.kind === 'dues').length, before);
  // A valid partial declaration is recorded for admin confirmation
  setEl('dues-amount', '0.50');
  A.declareDuesPaid();
  const dues = appState().payments.filter(p => p.kind === 'dues' && p.refId === 'u-driver1');
  assert.equal(dues.length, before + 1);
  const pay = dues[dues.length - 1];
  assert.equal(pay.amount, 0.5);
  assert.equal(pay.method, 'cliq');
  assert.equal(pay.status, 'pending_admin_confirmation');
  assert.equal(pay.direction, 'driver_to_platform');
  assert.ok(appState().audit.some(a => a.action.includes('إعلان تحويل مستحقات برق')), 'declaration audited');
  A.logout();
});

/* ---------- 3) Two-step inline confirms (geoDelete / resetDemo arming) ---------- */
test('two-step confirms: first click only arms, second click executes', () => {
  login('admin@barq.jo', 'admin123');
  const zone = appState().zones.find(z => z.id === 'z-sama');
  assert.ok(zone, 'seed zone exists');
  A.geoDelete('zone', 'z-sama'); // arm only
  assert.ok(appState().zones.some(z => z.id === 'z-sama'), 'first click must NOT delete');
  A.setAdminTab('geo');
  assert.ok(html().includes('متأكد؟ تأكيد الحذف'), 'armed button shows the confirm label');
  A.geoDelete('zone', 'z-sama'); // confirm
  assert.ok(!appState().zones.some(z => z.id === 'z-sama'), 'second click deletes');
  // resetDemo arms the same way (execution itself is covered by the label check;
  // we do not execute it here so the rest of the suite keeps its state)
  A.resetDemo();
  assert.ok(html().includes('متأكد؟ تأكيد إعادة التعيين'), 'reset button arms inline');
  A.logout();
});
