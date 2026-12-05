/* BARQ v16 tests — driver «أرباحي اليوم» KPI (same-day earnings):
   T1) the driver home renders BOTH KPIs at the top, side by side in the same
       grid: «أرباحي المحصّلة» (cumulative) immediately followed by «أرباحي اليوم»
   T2) the today-sum DATE FILTER for bookings: a booking completed for a trip
       dated TODAY raises both KPIs; a booking completed for a trip dated
       YESTERDAY raises only the cumulative KPI (bookings carry no completion
       timestamp, so the trip date — datetime — is the attribution date)
   T3) the today-sum for parcels: a parcel delivered today (real delivery
       timestamp deliveryProof.at) raises both KPIs by its fare
   All assertions are delta-based against baselines read at runtime, so the
   suite is independent of the calendar date it runs on.
   Harness mirrors tests/spec-gaps.test.js (one shared app instance, sequential). */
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
global.confirm = () => true;
global.prompt = () => null;
global.fetch = () => Promise.reject(new Error('offline in tests'));

require('../js/pricing.js');
require('../js/dispatch.js');
require('../js/analytics.js');
require('../js/seed.js');
// Pre-seed with subscriptions pushed far into the future (seed subs end Dec 2026).
const seedState = globalThis.BARQ_seedState();
seedState.users.forEach(u => { if (u.driver && u.driver.subscription) u.driver.subscription.end = '2027-12-31'; });
global.localStorage.setItem('barq_state_v1', JSON.stringify(seedState));
require('../js/app.js');

const A = globalThis.A;
const appState = () => JSON.parse(global.localStorage.getItem('barq_state_v1'));
const html = () => el('app').innerHTML;
function login(identifier, password) {
  A.login({ preventDefault() {}, target: { identifier: { value: identifier }, password: { value: password } } });
}
function bookFields(over) {
  return Object.assign({
    fromId: { value: 'mafraq' }, toId: { value: 'amman' },
    pickupZoneId: { value: 'z-mafraq-base' }, dropoffZoneId: { value: 'z-amman-base' },
    pickupAddress: { value: '' }, datetime: { value: '2026-12-06T09:00' },
    seats: { value: '1' }, paymentMethod: { value: 'cash' }
  }, over || {});
}
function parcelFields(over) {
  return Object.assign({
    fromId: { value: 'mafraq' }, toId: { value: 'amman' },
    pickupZoneId: { value: 'z-mafraq-base' }, deliveryZoneId: { value: 'z-amman-base' },
    size: { value: 'small' }, weightKg: { value: '2' },
    description: { value: 'طرد فحص أرباح اليوم' }, photoName: { value: '' },
    recipientName: { value: 'مستلم فحص' }, recipientPhone: { value: '0793333333' }
  }, over || {});
}
/* Drive the booking form's preserved state (captureBookForm reads the bk-* inputs). */
function setBookInputs() {
  el('bk-from').value = 'mafraq'; el('bk-to').value = 'amman';
  el('bk-pzone').value = 'z-mafraq-base'; el('bk-dzone').value = 'z-amman-base';
  el('bk-addr').value = ''; el('bk-dt').value = '2026-12-06T09:00';
  el('bk-seats').value = '1'; el('bk-pay').value = 'cash';
}
/* Local calendar-date helpers (the same convention driverEarningsToday uses). */
function dstr(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
const nowD = new Date();
const todayStr = dstr(nowD);
const yD = new Date(nowD); yD.setDate(yD.getDate() - 1);
const yStr = dstr(yD);
/* Read a KPI's numeric value from the rendered driver home: the <b>value</b>
   immediately preceding the KPI's label. */
function kpiValue(label) {
  const h = html();
  const i = h.indexOf(label);
  assert.ok(i >= 0, 'KPI label rendered: ' + label);
  const seg = h.slice(0, i);
  const m = seg.slice(seg.lastIndexOf('<b>')).match(/<b>([\d.]+) د\.أ<\/b>/);
  assert.ok(m, 'KPI value found before label: ' + label);
  return parseFloat(m[1]);
}
function driverKpis() {
  login('driver@barq.jo', 'driver123');
  A.setTab('driver');
  return { today: kpiValue('أرباحي اليوم'), total: kpiValue('أرباحي المحصّلة') };
}

/* ---------- T1) Both KPIs at the top, side by side ---------- */
test('T1: driver home shows «أرباحي المحصّلة» and «أرباحي اليوم» side by side at the top', () => {
  login('driver@barq.jo', 'driver123');
  A.setTab('driver');
  const h = html();
  const iTotal = h.indexOf('أرباحي المحصّلة');
  const iToday = h.indexOf('أرباحي اليوم');
  assert.ok(iTotal >= 0, 'cumulative KPI «أرباحي المحصّلة» rendered');
  assert.ok(iToday > iTotal, 'today KPI «أرباحي اليوم» rendered right after the cumulative one');
  const between = h.slice(iTotal, iToday);
  assert.equal((between.match(/class="kpi"/g) || []).length, 1, 'the two KPIs are adjacent cards in the same top grid (no other KPI between them)');
  assert.ok(h.indexOf('class="grid g4"') >= 0 && h.indexOf('class="grid g4"') < iTotal, 'both KPIs live in the top KPI grid');
  // Seed sanity: driver1's cumulative = completed booking b1 (5.00) + delivered parcel p1 (5.00).
  assert.equal(kpiValue('أرباحي المحصّلة'), 10, 'seed cumulative earnings = 10.00');
  assert.ok(kpiValue('أرباحي اليوم') <= 10, 'today earnings never exceed the cumulative total');
  A.logout();
});

/* ---------- T2) Date filter — bookings (trip-date attribution) ---------- */
test('T2: completing a booking dated today raises «أرباحي اليوم»; one dated yesterday does not', () => {
  const base = driverKpis();
  A.logout();

  // Booking dated TODAY -> accepted + completed by driver1.
  login('passenger@barq.jo', 'pass123');
  A.setTab('home'); setBookInputs(); A.bookWhenSet('later');
  A.submitBook({ preventDefault() {}, target: bookFields({ datetime: { value: todayStr + 'T09:00' } }) });
  const bkToday = appState().bookings[0];
  assert.equal(bkToday.datetime.slice(0, 10), todayStr, 'booking stored with today\'s trip date');
  assert.equal(bkToday.price_snapshot.total, 5, 'base-zone fare = 5.00');
  A.logout();
  login('driver@barq.jo', 'driver123');
  A.driverAccept(bkToday.id);
  A.completeBooking(bkToday.id);
  assert.equal(appState().bookings.find(x => x.id === bkToday.id).status, 'completed');
  A.setTab('driver');
  assert.equal(kpiValue('أرباحي اليوم'), +(base.today + 5).toFixed(2), 'today KPI +5.00 after completing today\'s booking');
  assert.equal(kpiValue('أرباحي المحصّلة'), +(base.total + 5).toFixed(2), 'cumulative KPI +5.00');
  A.logout();

  // Booking dated YESTERDAY -> accepted + completed: cumulative only.
  login('passenger@barq.jo', 'pass123');
  A.setTab('home'); setBookInputs(); A.bookWhenSet('later');
  A.submitBook({ preventDefault() {}, target: bookFields({ datetime: { value: yStr + 'T09:00' } }) });
  const bkY = appState().bookings[0];
  assert.equal(bkY.datetime.slice(0, 10), yStr, 'booking stored with yesterday\'s trip date');
  A.logout();
  login('driver@barq.jo', 'driver123');
  A.driverAccept(bkY.id);
  A.completeBooking(bkY.id);
  assert.equal(appState().bookings.find(x => x.id === bkY.id).status, 'completed');
  A.setTab('driver');
  assert.equal(kpiValue('أرباحي اليوم'), +(base.today + 5).toFixed(2), 'today KPI UNCHANGED by yesterday\'s completed booking (date filter works)');
  assert.equal(kpiValue('أرباحي المحصّلة'), +(base.total + 10).toFixed(2), 'cumulative KPI counts both completed bookings');
  A.logout();
});

/* ---------- T3) Date filter — parcels (real delivery timestamp) ---------- */
test('T3: a parcel delivered today raises «أرباحي اليوم» by its fare', () => {
  const base = driverKpis();
  A.logout();

  login('passenger@barq.jo', 'pass123');
  A.setTab('parcels');
  A.submitParcel({ preventDefault() {}, target: parcelFields() });
  const p = appState().parcels[0];
  const fare = p.price_snapshot.total;
  assert.ok(fare > 0, 'parcel fare recorded: ' + fare);
  A.logout();

  login('driver@barq.jo', 'driver123');
  A.parcelClaim(p.id);
  el('pp-' + p.id).value = p.proofCode; A.parcelProof(p.id, 'pickup');
  A.parcelAdvance(p.id, 'transit');
  el('pd-' + p.id).value = p.proofCode; A.parcelProof(p.id, 'deliver');
  const done = appState().parcels.find(x => x.id === p.id);
  assert.equal(done.status, 'delivered', 'parcel delivered');
  assert.equal(dstr(new Date(done.deliveryProof.at)), todayStr, 'delivery timestamp falls on today');
  A.setTab('driver');
  assert.equal(kpiValue('أرباحي اليوم'), +(base.today + fare).toFixed(2), 'today KPI +' + fare.toFixed(2) + ' after today\'s delivery');
  assert.equal(kpiValue('أرباحي المحصّلة'), +(base.total + fare).toFixed(2), 'cumulative KPI +' + fare.toFixed(2));
  A.logout();
});
