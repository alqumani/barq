/* BARQ spec-gap tests (owner's product spec, 2026-12-04):
   A) passenger home entry cards navigate to the right tabs/flows
   B) booking form's «رحلات منشورة مطابقة» lists only the chosen route's open trips
   C) NOW toggle creates an immediate booking (trip_at≈now, no datetime input)
   D) in-app notifications: accept/complete/deliver events, unread badge, mark-read
   E) publish-trip parcels checkbox: stored on the trip + «يقبل أمانات» badge
   Harness mirrors tests/features.test.js (require-based, persistent DOM stubs,
   one shared app instance; tests run sequentially against accumulating state). */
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
const notifsOf = uid => appState().notifications.filter(n => n.userId === uid);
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
    description: { value: 'طرد فحص المواصفات' }, photoName: { value: '' },
    recipientName: { value: 'مستلم فحص' }, recipientPhone: { value: '0793333333' }
  }, over || {});
}
/* Drive the booking form's preserved state (captureBookForm reads the bk-* inputs). */
function setBookInputs(o) {
  el('bk-from').value = o.from; el('bk-to').value = o.to;
  el('bk-pzone').value = o.pz; el('bk-dzone').value = o.dz;
  el('bk-addr').value = ''; el('bk-dt').value = '2026-12-06T09:00';
  el('bk-seats').value = '1'; el('bk-pay').value = 'cash';
}

/* ---------- A) Home entry cards ---------- */
test('A: home shows the booking card + tiles and each entry navigates to the right tab/flow', () => {
  login('passenger@barq.jo', 'pass123'); // lands on the home tab
  // v26: the seat entry IS the booking card itself (search action + card)
  assert.ok(html().includes('book-card') && html().includes('ابحث عن رحلات'), 'booking card present (the seat entry)');
  assert.ok(html().includes('أرسل أمانة') && html().includes('أرسل طردك بين المحافظات'), 'parcel tile present');
  assert.ok(html().includes('احجز بالمحادثة'), 'chat tile present');
  assert.ok(!html().includes('أنا سائق'), 'v24: the «أنا سائق» home row was removed by the owner — driving starts from «القائمة»');
  A.goHomeCard('parcel');
  assert.ok(html().includes('id="pc-from"'), 'parcel tile opens the parcel form');
  A.goHomeCard('book');
  assert.ok(html().includes('id="bk-from"'), 'booking entry returns to the booking card');
  A.goHomeCard('driver');
  assert.ok(html().includes('التقديم كسائق'), 'driver card opens the application flow');
  assert.ok(!html().includes('واجهة السائق'), 'not the driver console');
  // apply -> pending -> the card keeps leading to the application/status flow
  A.applyDriver({ preventDefault() {}, target: {
    baseCenterId: { value: 'mafraq' }, idNumber: { value: '9911002233' }, licenseNo: { value: 'L-9' },
    licenseExpiry: { value: '2027-01-01' }, vehicleLicenseExpiry: { value: '2027-01-01' },
    make: { value: 'Kia' }, plate: { value: '22-22222' }, year: { value: '2020' }, capacity: { value: '4' } } });
  assert.equal(appState().users.find(u => u.id === 'u-pass1').driver.verification, 'pending', 'application stored as pending');
  A.goHomeCard('driver');
  assert.ok(html().includes('قيد التحقق'), 'pending applicant sees the under-review status');
  // an approved driver lands in driver mode
  login('driver@barq.jo', 'driver123');
  A.goHomeCard('driver');
  assert.ok(html().includes('أرباحي المحصّلة'), 'approved driver lands in driver mode (v25: driver home is marked by his earnings KPIs — the «واجهة السائق» label was removed)');
  A.logout();
});

/* ---------- B) Matching trips in the search results (v26) ---------- */
test('B: search results list only the chosen route\'s open trips, ranked', () => {
  login('passenger@barq.jo', 'pass123');
  setBookInputs({ from: 'mafraq', to: 'amman', pz: 'z-mafraq-base', dz: 'z-amman-base' });
  A.setTab('home');
  A.bookSearch();
  assert.ok(html().includes('رحلات منشورة مطابقة'), 'results heading present');
  assert.ok(html().includes('أحمد السرحان'), 't1 driver listed for mafraq->amman');
  assert.ok(html().includes("A.bookTrip('t1')"), 't1 offers the shared inline seat-booking action');
  assert.ok(!html().includes('محمد الخالدي'), 'other routes\' drivers are not in the results');
  assert.ok(html().includes('يقبل أمانات'), 'parcels badge shown for a parcels-accepting trip');
  setBookInputs({ from: 'amman', to: 'irbid', pz: 'z-amman-base', dz: 'z-irbid-base' });
  A.bookRouteChange('from');
  A.bookSearch();
  assert.ok(html().includes('محمد الخالدي') && html().includes("A.bookTrip('t2')"), 't2 listed after route change + new search');
  assert.ok(!html().includes('أحمد السرحان'), 't1 gone from the results after the route change');
  setBookInputs({ from: 'zarqa', to: 'jerash', pz: 'z-zarqa-base', dz: 'z-jerash-base' });
  A.bookRouteChange('from');
  A.bookSearch();
  assert.ok(html().includes('لا رحلات منشورة حالياً لهذا المسار — أرسل طلباً للسائقين'), 'no-trips note shown');
  assert.ok(html().includes('اطلب رحلة جديدة'), 'the request card is offered instead');
  A.logout();
});

/* ---------- C) NOW / LATER ---------- */
test('C: NOW toggle creates an immediate booking with trip_at≈now and no datetime input', () => {
  login('passenger@barq.jo', 'pass123');
  setBookInputs({ from: 'mafraq', to: 'amman', pz: 'z-mafraq-base', dz: 'z-amman-base' });
  A.setTab('home');
  A.bookWhenSet('now');
  assert.ok(!html().includes('id="bk-dt"'), 'datetime input hidden in NOW mode');
  assert.ok(html().includes('طلب فوري'), 'immediate note shown');
  const before = Date.now();
  A.submitBook({ preventDefault() {}, target: bookFields() });
  const after = Date.now();
  const b = appState().bookings[0];
  assert.equal(b.passengerId, 'u-pass1', 'newest booking is the passenger\'s');
  assert.equal(b.immediate, true, 'booking marked immediate');
  const t = new Date(b.datetime).getTime();
  // nowISO() keeps minute precision (slice(0,16)) — allow the truncation window
  assert.ok(t >= before - 65000 && t <= after + 5000, `trip_at stamped at now (${b.datetime})`);
  // back to LATER: the datetime input returns and the picked time is kept
  A.setTab('home');
  A.bookWhenSet('later');
  assert.ok(html().includes('id="bk-dt"'), 'datetime input back in LATER mode');
  A.submitBook({ preventDefault() {}, target: bookFields() });
  const b2 = appState().bookings[0];
  assert.ok(!b2.immediate, 'later booking is not immediate');
  assert.equal(b2.datetime, '2026-12-06T09:00', 'later booking keeps the picked datetime');
  A.logout();
});

/* ---------- D) Notifications ---------- */
test('D: notifications on accept/complete/deliver with unread badge + mark-read on open', () => {
  login('passenger@barq.jo', 'pass123');
  const base = notifsOf('u-pass1').length;
  A.submitBook({ preventDefault() {}, target: bookFields() });
  const bk = appState().bookings[0];
  assert.equal(bk.passengerId, 'u-pass1');
  assert.equal(notifsOf('u-pass1').length, base, 'no notification on booking creation');
  login('driver@barq.jo', 'driver123');
  A.driverAccept(bk.id);
  assert.equal(appState().bookings.find(x => x.id === bk.id).status, 'accepted', 'driver accepted');
  login('passenger@barq.jo', 'pass123');
  let mine = notifsOf('u-pass1');
  assert.equal(mine.length, base + 1, 'accept notified the passenger');
  assert.ok(mine[0].text.includes('قُبل حجزك') && mine[0].read === false, 'accept text + unread');
  const unread = mine.filter(n => !n.read).length;
  assert.ok(html().includes(`>${unread}<`), 'unread badge shows the count');
  login('driver@barq.jo', 'driver123');
  A.completeBooking(bk.id);
  login('passenger@barq.jo', 'pass123');
  mine = notifsOf('u-pass1');
  assert.equal(mine.length, base + 2, 'completion notified too');
  A.setTab('notifs');
  assert.ok(notifsOf('u-pass1').every(n => n.read), 'all marked read on open');
  assert.ok(html().includes('اكتملت رحلتك'), 'completion listed in the notifications view');
  // parcel lifecycle -> sender notified on claim, pickup and delivery (not creation)
  A.setTab('parcels');
  A.submitParcel({ preventDefault() {}, target: parcelFields() });
  const p = appState().parcels[0];
  assert.equal(p.senderId, 'u-pass1');
  assert.equal(notifsOf('u-pass1').length, base + 2, 'no notification on parcel creation');
  login('driver@barq.jo', 'driver123');
  A.parcelClaim(p.id);
  el('pp-' + p.id).value = p.proofCode; A.parcelProof(p.id, 'pickup');
  A.parcelAdvance(p.id, 'transit');
  el('pd-' + p.id).value = p.proofCode; A.parcelProof(p.id, 'deliver');
  assert.equal(appState().parcels.find(x => x.id === p.id).status, 'delivered', 'parcel delivered');
  const pn = notifsOf('u-pass1');
  assert.equal(pn.length, base + 5, 'claim + pickup + delivery notified the sender');
  assert.ok(pn.some(n => n.text.includes('تم تسليم أمانتك')), 'delivery notification text present');
  // driver declares a CliQ dues transfer -> admin confirms -> driver notified
  el('dues-amount').value = '0.50';
  A.declareDuesPaid();
  const pay = appState().payments.find(x => x.kind === 'dues' && x.refId === 'u-driver1' && x.status === 'pending_admin_confirmation');
  assert.ok(pay, 'dues transfer declared');
  login('admin@barq.jo', 'admin123');
  A.confirmCliqPayment(pay.id);
  assert.ok(notifsOf('u-driver1').some(n => n.text.includes('استلام تحويل مستحقاتك')), 'dues confirmation notified the driver');
  // admin approving a pending driver notifies that driver
  A.approveDriver('u-driver4', true);
  assert.ok(notifsOf('u-driver4').some(n => n.text.includes('تم اعتمادك سائقاً')), 'approval notified the driver');
  A.logout();
});

/* ---------- E) Publish-trip parcels option ---------- */
test('E: publish-trip parcels checkbox defaults from the global setting, is stored, and renders the badge', () => {
  login('driver@barq.jo', 'driver123'); // lands in the driver shell (identity routing, v24)
  A.setTab('mytrips'); // v24: the publish form lives on the «رحلاتي» tab
  assert.ok(html().includes('أقبل الأمانات على هذه الرحلة'), 'per-trip checkbox present in the publish form');
  assert.ok(/name="acceptsParcels"[^>]*checked/.test(html()), 'defaults to the global setting (on)');
  A.publishTrip({ preventDefault() {}, target: {
    fromId: { value: 'mafraq' }, toId: { value: 'jerash' }, datetime: { value: '2026-12-06T08:00' },
    seats: { value: '3' }, acceptsParcels: { checked: true } } });
  let t = appState().trips.find(x => x.driverId === 'u-driver1' && x.toId === 'jerash');
  assert.ok(t && t.acceptsParcels === true, 'acceptsParcels stored true');
  A.setTab('trips');
  assert.ok(html().includes('يقبل أمانات'), 'badge rendered on the trip card');
  A.publishTrip({ preventDefault() {}, target: {
    fromId: { value: 'mafraq' }, toId: { value: 'zarqa' }, datetime: { value: '2026-12-06T09:00' },
    seats: { value: '2' }, acceptsParcels: { checked: false } } });
  t = appState().trips.find(x => x.driverId === 'u-driver1' && x.toId === 'zarqa');
  assert.ok(t && t.acceptsParcels === false, 'acceptsParcels stored false');
  // turning the global setting off makes the publish checkbox default off
  A.toggleParcels();
  assert.ok(!/name="acceptsParcels"[^>]*checked/.test(html()), 'checkbox follows the global setting');
  A.toggleParcels(); // restore
  A.logout();
});
