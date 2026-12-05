/* BARQ feature-completeness tests — owner checklist audit 2026-12-04.
   New behaviours implemented in this round:
     (6)  post-trip driver rating (inline stars, running average + count, once per booking)
     (8)  driver self-service work areas (base center + served zones) wired into dispatch
     (12) parcel opt-in toggle (hides parcel tasks + blocks claims when off)
     (19) violations: admin suspends/reactivates accounts; suspended users are blocked
   Loads the REAL js/app.js behind the same minimal DOM/localStorage stub as
   bugfix.test.js and drives the actual window.A handlers.
   Run: node --test tests/features.test.js */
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

require('../js/pricing.js');
require('../js/dispatch.js');
require('../js/analytics.js');
require('../js/seed.js');
const D = globalThis.BARQ_DISPATCH;
// Pre-seed with subscriptions pushed far into the future (seed subs end Dec 2026).
const seedState = globalThis.BARQ_seedState();
seedState.users.forEach(u => { if (u.driver && u.driver.subscription) u.driver.subscription.end = '2027-12-31'; });
global.localStorage.setItem('barq_state_v1', JSON.stringify(seedState));
require('../js/app.js');

const A = globalThis.A;
const appState = () => JSON.parse(global.localStorage.getItem('barq_state_v1'));
const html = () => el('app').innerHTML;
const user = id => appState().users.find(u => u.id === id);
function login(identifier, password) {
  A.login({ preventDefault() {}, target: { identifier: { value: identifier }, password: { value: password } } });
}
/* A dispatch-pool entry built from the live user record exactly as app.js dispatchPool() does */
function poolEntry(uid) {
  const st = appState(); const u = st.users.find(x => x.id === uid);
  const trips = st.trips.filter(t => t.driverId === uid && t.status === 'open');
  return { id: u.id, name: u.name, suspended: u.status === 'suspended', verification: u.driver.verification,
    subscriptionActive: true, accepting: u.driver.accepting, baseCenterId: u.driver.baseCenterId,
    zonesServed: u.driver.zonesServed || [], routes: trips.map(t => ({ fromId: t.fromId, toId: t.toId })),
    availableSeats: 4, nextTripTime: null, rating: u.driver.rating };
}
function bookStub(over) {
  return Object.assign({
    fromId: { value: 'mafraq' }, toId: { value: 'amman' },
    pickupZoneId: { value: 'z-mafraq-base' }, dropoffZoneId: { value: 'z-amman-base' },
    pickupAddress: { value: '' }, datetime: { value: '2026-12-06T08:00' },
    seats: { value: '1' }, paymentMethod: { value: 'cash' }
  }, over || {});
}
function parcelStub(over) {
  return Object.assign({
    fromId: { value: 'mafraq' }, toId: { value: 'amman' },
    pickupZoneId: { value: 'z-mafraq-base' }, deliveryZoneId: { value: 'z-amman-base' },
    size: { value: 'small' }, weightKg: { value: '2' },
    description: { value: 'ملابس وكتب' }, photoName: { value: '' },
    recipientName: { value: 'مستلم فحص' }, recipientPhone: { value: '0790000001' }
  }, over || {});
}

/* ---------- (6) Rating: running average + count, once per booking ---------- */
test('rating: passenger rates a completed trip once; driver average + count update; audit logged', () => {
  const d1 = user('u-driver1').driver;
  assert.equal(d1.rating, 4.8);
  // (migration seeds ratingCount=1 in memory for an existing rating — proven below:
  //  the post-rating average (4.8*1 + 5)/2 = 4.9 with count 2 only holds if it did)
  login('passenger@barq.jo', 'pass123'); // u-pass1 — booking b1 is hers, completed, driver1
  A.setTab('mybookings');
  assert.ok(html().includes("A.rateBooking('b1',5)"), 'inline star buttons on the completed booking card');
  A.rateBooking('b1', 5);
  let st = appState();
  assert.equal(st.bookings.find(b => b.id === 'b1').rating, 5, 'rating stored on the booking');
  const after = st.users.find(u => u.id === 'u-driver1').driver;
  assert.equal(after.ratingCount, 2);
  assert.equal(after.rating, 4.9, 'running average: (4.8*1 + 5) / 2 = 4.9');
  assert.ok(st.audit.some(a => a.action.includes('تقييم السائق') && a.action.includes('5/5')), 'rating audit-logged');
  // Once only: a second attempt changes nothing
  A.rateBooking('b1', 1);
  st = appState();
  assert.equal(st.users.find(u => u.id === 'u-driver1').driver.rating, 4.9);
  assert.equal(st.users.find(u => u.id === 'u-driver1').driver.ratingCount, 2);
  assert.equal(st.bookings.find(b => b.id === 'b1').rating, 5);
  A.setTab('mybookings');
  assert.ok(html().includes('تقييمك:'), 'rated booking shows the given stars instead of buttons');
  // Not her booking / not completed: both are no-ops
  A.rateBooking('b2', 5); // b2 belongs to u-pass2
  assert.equal(appState().bookings.find(b => b.id === 'b2').rating, undefined);
  A.rateBooking('b3', 5); // b3 is 'accepted', not completed
  assert.equal(appState().bookings.find(b => b.id === 'b3').rating, undefined);
  A.logout();
});

/* ---------- (6b) Complaints: passenger submits from the support UI, admin resolves ---------- */
test('complaints: passenger complaint flow works end-to-end (submit -> admin resolve)', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('support');
  A.submitComplaint({ preventDefault() {}, target: { text: { value: 'شكوى فحص — تأخر السائق' } } });
  const c = appState().complaints[0];
  assert.equal(c.text, 'شكوى فحص — تأخر السائق'); assert.equal(c.userId, 'u-pass1'); assert.equal(c.status, 'open');
  A.logout();
  login('admin@barq.jo', 'admin123');
  A.resolveComplaint(c.id);
  assert.equal(appState().complaints.find(x => x.id === c.id).status, 'resolved');
  A.logout();
});

/* ---------- (8) Work areas: driver edits base center + served zones -> dispatch wiring ---------- */
test('work areas: save updates base center + zones, audit logged, dispatch score follows the edit', () => {
  const req = { fromId: 'irbid', toId: 'amman', datetime: '2026-12-06T08:00', seats: 1, pickupZoneId: 'z-husun' };
  const before = D.scoreDriver(poolEntry('u-driver2'), req); // base amman, serves z-sweileh only
  assert.ok(before.eligible);
  assert.ok(!before.reasons.some(r => r.includes('يخدم منطقة الاستلام')), 'no zone bonus before the edit');

  login('driver2@barq.jo', 'driver123');
  A.setTab('driverprofile'); // v24: work settings live behind «القائمة» → «ملف السائق وسيارتي»
  assert.ok(html().includes('إعدادات عملي'), 'work-areas settings card rendered for the driver');
  A.saveWorkAreas({ preventDefault() {}, target: {
    baseCenterId: { value: 'irbid' },
    waZone: [ { value: 'z-husun', checked: true }, { value: 'z-irbid-base', checked: true }, { value: 'z-sweileh', checked: false } ]
  } });
  const d2 = user('u-driver2').driver;
  assert.equal(d2.baseCenterId, 'irbid');
  assert.deepEqual(d2.zonesServed, ['z-husun', 'z-irbid-base']);
  assert.ok(appState().audit.some(a => a.action.includes('مناطق عمل السائق')), 'work-area edit audit-logged');
  A.setTab('driverprofile');
  const i = html().indexOf('value="z-husun"');
  assert.ok(i >= 0 && html().slice(i, i + 80).includes('checked'), 'saved zone renders checked in the form');

  const after = D.scoreDriver(poolEntry('u-driver2'), req);
  assert.ok(after.reasons.some(r => r.includes('يخدم منطقة الاستلام')), 'zone bonus applies after the edit');
  assert.ok(after.score > before.score, 'dispatch score follows the work-area edit');
  A.logout();
});

/* ---------- (12) Parcel opt-in: off hides tasks + blocks claim; on restores ---------- */
test('parcel opt-in: toggling off hides parcel tasks and blocks claims until re-enabled', () => {
  login('driver@barq.jo', 'driver123'); // u-driver1, approved; p2 is an unclaimed pending parcel
  A.setTab('parcels');
  assert.ok(html().includes("A.parcelClaim('p2')"), 'parcel task visible while opt-in is on');
  A.toggleParcels();
  assert.equal(user('u-driver1').driver.acceptsParcels, false);
  assert.ok(appState().audit.some(a => a.action.includes('أوقف') && a.action.includes('الأمانات')), 'toggle audit-logged');
  A.setTab('parcels');
  assert.ok(!html().includes('مهام أمانات للسائقين'), 'parcel tasks section hidden while opted out');
  A.parcelClaim('p2'); // direct handler call must also refuse
  assert.equal(appState().parcels.find(p => p.id === 'p2').driverId, null, 'claim blocked while opted out');
  A.toggleParcels();
  assert.equal(user('u-driver1').driver.acceptsParcels, true);
  A.parcelClaim('p2');
  assert.equal(appState().parcels.find(p => p.id === 'p2').driverId, 'u-driver1', 'claim works again after re-enabling');
  A.logout();
});

/* ---------- (19) Suspension: admin suspends/reactivates; blocked actions everywhere ---------- */
test('suspension: suspended passenger cannot book/parcel; suspended driver gets no requests; admin reactivates', () => {
  // Admin suspends the passenger u-pass2 — staff cannot, admin account is protected
  login('admin@barq.jo', 'admin123');
  A.setAdminTab('users');
  assert.ok(html().includes("A.setUserStatus('u-pass2',true)"), 'suspend button rendered for the admin');
  A.setUserStatus('u-admin', true);
  assert.equal(user('u-admin').status, 'active', 'admin accounts are protected from suspension');
  A.setUserStatus('u-pass2', true);
  assert.equal(user('u-pass2').status, 'suspended');
  assert.ok(appState().audit.some(a => a.action.includes('إيقاف حساب') && a.action.includes('عمر النجار')), 'suspension audit-logged');
  A.logout();
  login('staff@barq.jo', 'staff123');
  A.setUserStatus('u-pass1', true);
  assert.equal(user('u-pass1').status, 'active', 'staff cannot suspend accounts');
  A.logout();

  // Suspended passenger: clear banner + bookings/parcels blocked
  login('pass2@barq.jo', 'pass123');
  assert.ok(html().includes('حسابك موقوف'), 'suspension banner shown to the suspended user');
  const nb = appState().bookings.length, np = appState().parcels.length;
  A.submitBook({ preventDefault() {}, target: bookStub() });
  A.submitParcel({ preventDefault() {}, target: parcelStub() });
  assert.equal(appState().bookings.length, nb, 'no booking created while suspended');
  assert.equal(appState().parcels.length, np, 'no parcel created while suspended');
  A.logout();

  // Suspend driver3, then a passenger books his route — he must not see/receive it
  login('admin@barq.jo', 'admin123');
  A.setUserStatus('u-driver3', true);
  A.logout();
  login('passenger@barq.jo', 'pass123');
  A.submitBook({ preventDefault() {}, target: bookStub({
    fromId: { value: 'irbid' }, toId: { value: 'amman' },
    pickupZoneId: { value: 'z-irbid-base' }, dropoffZoneId: { value: 'z-amman-base' },
    datetime: { value: '2026-12-06T09:00' } }) });
  const bk = appState().bookings[0];
  assert.equal(bk.status, 'pending_dispatch');
  A.submitParcel({ preventDefault() {}, target: parcelStub() });
  const pc = appState().parcels[0];
  A.logout();

  login('driver3@barq.jo', 'driver123');
  A.setTab('driver');
  assert.ok(!html().includes(`A.driverAccept('${bk.id}')`), 'suspended driver does not see the open request');
  assert.equal(D.scoreDriver(poolEntry('u-driver3'), { fromId: 'irbid', toId: 'amman', seats: 1, pickupZoneId: 'z-irbid-base' }).eligible, false,
    'dispatch pool marks the suspended driver ineligible');
  A.parcelClaim(pc.id);
  assert.equal(appState().parcels.find(p => p.id === pc.id).driverId, null, 'suspended driver cannot claim parcels');
  A.logout();

  // Admin reactivates both — everything flows again
  login('admin@barq.jo', 'admin123');
  A.setUserStatus('u-driver3', false);
  A.setUserStatus('u-pass2', false);
  assert.equal(user('u-driver3').status, 'active'); assert.equal(user('u-pass2').status, 'active');
  A.logout();
  login('driver3@barq.jo', 'driver123');
  A.setTab('driver');
  assert.ok(html().includes(`A.driverAccept('${bk.id}')`), 'reactivated driver sees the open request again');
  A.logout();
});
