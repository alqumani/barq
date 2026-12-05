/* BARQ UX polish round tests (best-of Uber/Careem/Jeeny synthesis, 2026-12-04):
   U1) status TIMELINE renders the correct current stage for representative
       booking statuses (pending → accepted → completed) and parcel statuses
       (pending → delivered); cancelled bookings get NO stepper
   U2) CAPTAIN CARD appears only after acceptance and carries photo/avatar,
       name, ★ rating, vehicle + plate and big contact buttons
   U3) REPEAT BOOKING («🔁 كرر الحجز») prefills the form with the same
       route / zones / seats and the re-submitted booking matches the original
   U4) PRICE SUMMARY card shows الأجرة الأساسية / رسوم المنطقة / الإجمالي
       with the correct total before confirming
   U5) DRIVER REQUEST CARDS: fare is the prominent element, accept/reject are
       big labelled actions, and the driver earnings summary sits up top
   Harness mirrors tests/final-spec.test.js (one shared app instance, sequential). */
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
function registerUser(email) {
  A.register({ preventDefault() {}, target: {
    name: { value: 'راكب التلميع' }, phone: { value: '0793333333' },
    email: { value: email }, password: { value: 'ux12345' } } });
}
function bookFields(over) {
  return Object.assign({
    fromId: { value: 'mafraq' }, toId: { value: 'amman' },
    pickupZoneId: { value: 'z-mafraq-base' }, dropoffZoneId: { value: 'z-amman-base' },
    pickupAddress: { value: '' }, datetime: { value: '2026-12-07T09:00' },
    seats: { value: '1' }, paymentMethod: { value: 'cash' }
  }, over || {});
}
function parcelFields(over) {
  return Object.assign({
    fromId: { value: 'mafraq' }, toId: { value: 'amman' },
    pickupZoneId: { value: 'z-mafraq-base' }, deliveryZoneId: { value: 'z-amman-base' },
    size: { value: 'small' }, weightKg: { value: '2' },
    description: { value: 'طرد تلميع' }, category: { value: 'طرد عام' }, photoName: { value: '' },
    recipientName: { value: 'مستلم التلميع' }, recipientPhone: { value: '0794444444' },
    ackProhibited: { checked: true }
  }, over || {});
}

/* ---------- U1a) Booking timeline stages ---------- */
test('U1a: booking timeline highlights the right stage at pending / accepted / completed', () => {
  registerUser('ux1@barq.jo'); // fresh passenger — no seed bookings polluting the list
  A.submitBook({ preventDefault() {}, target: bookFields() });
  const bk = appState().bookings[0];
  A.setTab('mybookings');
  let h = html();
  assert.ok(h.includes('class="steps"'), 'stepper rendered on the booking card');
  assert.ok(h.includes('<li class="current"><i>1</i><span>تم إرسال الطلب</span>'), 'pending: stage 1 (تم إرسال الطلب) is current');
  assert.ok(h.includes('<li class=""><i>2</i><span>تم القبول</span>'), 'pending: acceptance stage still upcoming');
  A.logout();

  login('driver@barq.jo', 'driver123');
  A.driverAccept(bk.id);
  A.logout();

  login('ux1@barq.jo', 'ux12345');
  A.setTab('mybookings');
  h = html();
  assert.ok(h.includes('<li class="done"><i>✓</i><span>تم القبول</span>'), 'accepted: acceptance stage done');
  assert.ok(h.includes('<li class="current"><i>3</i><span>الرحلة جارية</span>'), 'accepted: trip stage is current');
  A.logout();

  login('driver@barq.jo', 'driver123');
  A.completeBooking(bk.id);
  A.logout();

  login('ux1@barq.jo', 'ux12345');
  A.setTab('mybookings');
  h = html();
  assert.ok(h.includes('<li class="done"><i>✓</i><span>اكتملت</span>'), 'completed: final stage done');
  assert.ok(!h.includes('<li class="current">'), 'completed: no stage left current — all done');
  global.__uxBookingId = bk.id;
  A.logout();
});

test('U1b: a cancelled booking renders NO timeline stepper', () => {
  registerUser('ux2@barq.jo');
  A.submitBook({ preventDefault() {}, target: bookFields() });
  const bk = appState().bookings[0];
  A.cancelBooking(bk.id);
  A.setTab('mybookings');
  assert.ok(!html().includes('class="steps"'), 'cancelled: badge only, no stepper');
  A.logout();
});

/* ---------- U1c) Parcel timeline stages ---------- */
test('U1c: parcel timeline tracks pending → picked up → in transit → delivered', () => {
  login('passenger@barq.jo', 'pass123');
  A.submitParcel({ preventDefault() {}, target: parcelFields() });
  const p = appState().parcels[0];
  A.setTab('parcels');
  assert.ok(html().includes('<li class="current"><i>1</i><span>بانتظار الاستلام</span>'), 'pending: pickup stage current');
  A.logout();

  login('driver@barq.jo', 'driver123');
  A.parcelClaim(p.id);
  el('pp-' + p.id).value = p.proofCode;
  A.parcelProof(p.id, 'pickup');
  A.parcelAdvance(p.id, 'transit');
  el('pd-' + p.id).value = p.proofCode;
  A.parcelProof(p.id, 'deliver');
  assert.equal(appState().parcels.find(x => x.id === p.id).status, 'delivered');
  A.logout();

  login('passenger@barq.jo', 'pass123');
  A.setTab('parcels');
  const h = html();
  assert.ok(h.includes('<li class="done"><i>✓</i><span>تم الاستلام</span>'), 'delivered: pickup stage done');
  assert.ok(h.includes('<li class="done"><i>✓</i><span>في الطريق</span>'), 'delivered: transit stage done');
  assert.ok(h.includes('<li class="done"><i>✓</i><span>تم التسليم</span>'), 'delivered: final stage done');
  A.logout();
});

/* ---------- U2) Captain card only after acceptance ---------- */
test('U2: captain card appears only after acceptance, with rating, vehicle, plate, contact', () => {
  registerUser('ux3@barq.jo');
  A.submitBook({ preventDefault() {}, target: bookFields() });
  const bk = appState().bookings[0];
  A.setTab('mybookings');
  assert.ok(!html().includes('class="captain"'), 'no captain card while the request is still open');
  A.logout();

  login('driver@barq.jo', 'driver123');
  A.driverAccept(bk.id);
  A.logout();

  login('ux3@barq.jo', 'ux12345');
  A.setTab('mybookings');
  const h = html();
  assert.ok(h.includes('class="captain"'), 'captain card rendered after acceptance');
  assert.ok(h.includes('أحمد السرحان'), 'captain name shown');
  assert.ok(h.includes('★'), 'captain ★ rating shown');
  assert.ok(h.includes('هيونداي إلنترا'), 'vehicle shown');
  assert.ok(h.includes('20-12345'), 'plate shown');
  assert.ok(h.includes('tel:+962771111111'), 'big call button reaches the captain');
  assert.ok(h.includes('wa.me/962771111111'), 'big WhatsApp button reaches the captain');
  assert.ok(h.includes('<span class="avatar">أ</span>'), 'initials avatar when the driver has no photo');
  A.logout();
});

/* ---------- U3) Repeat booking prefill ---------- */
test('U3: repeat booking prefills route/zones/seats and the re-booking matches the original', () => {
  login('ux1@barq.jo', 'ux12345'); // owns the completed booking from U1a
  const orig = appState().bookings.find(b => b.id === global.__uxBookingId);
  A.setTab('mybookings');
  assert.ok(html().includes(`A.repeatBooking('${orig.id}')`), 'repeat button on the completed booking card');
  A.repeatBooking(orig.id);
  assert.equal(appState().bookings.length > 0, true);
  const h = html(); // lands on the home tab with the booking form prefilled
  assert.ok(h.includes('<option value="mafraq" selected>'), 'origin prefilled');
  assert.ok(h.includes('<option value="amman" selected>'), 'destination prefilled');
  assert.ok(h.includes('<option value="z-mafraq-base" selected>'), 'pickup zone prefilled');
  assert.ok(h.includes(`<b class="step-val" id="bk-seats-val">${orig.seats}</b>`), 'seats prefilled (v26 stepper shows the repeated count)');
  // submitting the prefilled form reproduces the same route/seats
  const before = appState().bookings.length;
  A.submitBook({ preventDefault() {}, target: bookFields({ seats: { value: String(orig.seats) } }) });
  const nb = appState().bookings[0];
  assert.equal(appState().bookings.length, before + 1, 'a new booking was created');
  assert.equal(nb.fromId, orig.fromId); assert.equal(nb.toId, orig.toId);
  assert.equal(nb.pickupZoneId, orig.pickupZoneId); assert.equal(nb.seats, orig.seats);
  A.logout();
});

/* ---------- U4) Upfront price summary card ---------- */
test('U4: price summary shows base fare / zone fees / total with the correct total', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  el('bk-from').value = 'amman'; A.bookRouteChange('from');
  el('bk-to').value = 'jerash'; A.bookRouteChange('to');
  el('bk-pzone').value = 'z-sweileh'; // subzone pickup, +1
  A.previewBook();
  const h = html();
  assert.ok(h.includes('class="price-sum"'), 'structured summary table rendered');
  assert.ok(h.includes('الأجرة الأساسية</td><td>5 د.أ</td>'), 'base fare row = 5.00');
  assert.ok(h.includes('رسوم المنطقة</td><td>1 د.أ</td>'), 'zone fees row = 1.00');
  assert.ok(h.includes('الإجمالي: 6 د.أ'), 'total row = 6.00');
  assert.ok(h.includes('السعر نهائي عند التأكيد'), 'calm one-line price promise');
  A.logout();
});

/* ---------- U5) Driver request cards + earnings up top ---------- */
test('U5: driver sees the fare big, large accept/reject, and his earnings summary up top', () => {
  login('passenger@barq.jo', 'pass123');
  A.submitBook({ preventDefault() {}, target: bookFields() });
  A.logout();

  login('driver@barq.jo', 'driver123');
  A.setTab('driver');
  const h = html();
  assert.ok(h.includes('أرباحي المحصّلة'), 'earnings summary KPI at the top of the driver console');
  assert.ok(h.includes('<span class="fare-big">5 د.أ</span>'), 'fare is the prominent element on the request');
  assert.ok(h.includes('class="req-actions"'), 'request actions grouped for thumbs');
  assert.ok(h.includes('✔ قبول الطلب'), 'big labelled accept action');
  assert.ok(h.includes('✖ رفض'), 'big labelled reject action');
  A.logout();
});
