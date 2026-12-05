/* BARQ bug-fix regression tests — live E2E defects fixed 2026-12-04:
     1) price preview re-rendered the form and lost typed values
     2) zone selects unfiltered, wrong default zone
     3) "احجز مقعداً" on a published trip was dead (native prompt/confirm)
     4) parcel proof buttons were dead (native prompt) — now inline code entry
     5) dispatch hard-assigned a booking to ONE driver — now an open request
   These tests load the REAL js/app.js behind a minimal DOM/localStorage stub
   and drive the actual window.A handlers exactly as the browser does
   (element values in, rendered HTML + persisted state out).
   Run: node --test tests/bugfix.test.js */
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
global.prompt = () => null; // native dialogs are dead in the live env — the app must not depend on them

require('../js/pricing.js');
require('../js/dispatch.js');
require('../js/analytics.js');
require('../js/seed.js');
// Pre-seed localStorage with subscriptions pushed far into the future so the
// tests do not depend on the wall-clock date (seed subs end in Dec 2026).
const seedState = globalThis.BARQ_seedState();
seedState.users.forEach(u => { if (u.driver && u.driver.subscription) u.driver.subscription.end = '2027-12-31'; });
global.localStorage.setItem('barq_state_v1', JSON.stringify(seedState));
// NOTE: js/config.js is intentionally NOT loaded -> BARQ_CONFIG undefined -> sync off, local state rules.
require('../js/app.js');

const A = globalThis.A;
const appState = () => JSON.parse(global.localStorage.getItem('barq_state_v1'));
const html = () => el('app').innerHTML;
const setEl = (id, v) => { el(id).value = v; };
function login(identifier, password) {
  A.login({ preventDefault() {}, target: { identifier: { value: identifier }, password: { value: password } } });
}
function selectBlock(id) {
  const h = html(); const i = h.indexOf(`id="${id}"`);
  assert.ok(i >= 0, 'select #' + id + ' rendered');
  return h.slice(i, h.indexOf('</select>', i));
}
function bookFormStub(over) {
  return Object.assign({
    fromId: { value: 'mafraq' }, toId: { value: 'amman' },
    pickupZoneId: { value: 'z-mafraq-base' }, dropoffZoneId: { value: 'z-amman-base' },
    pickupType: { value: 'center' }, pickupAddress: { value: '' },
    datetime: { value: '2026-12-06T08:00' }, seats: { value: '1' }, paymentMethod: { value: 'cash' }
  }, over || {});
}

/* ---------- Defect 2: zone selects filtered by center, base-zone default ---------- */
test('zones: pickup zones are filtered by the from-center and default to its base zone', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  // Default form: from = المفرق -> pickup zones are Mafraq zones only, base zone selected
  let block = selectBlock('bk-pzone');
  assert.ok(block.includes('z-mafraq-base') && block.includes('z-mgheer'));
  assert.ok(!block.includes('z-sweileh') && !block.includes('z-husun'));
  assert.ok(block.includes('value="z-mafraq-base" selected'), 'default pickup zone = from-center base zone');
  // Change the from-center to إربد -> zone list re-filters, default becomes Irbid's base zone
  setEl('bk-from', 'irbid'); A.bookRouteChange('from');
  block = selectBlock('bk-pzone');
  assert.ok(block.includes('z-irbid-base') && block.includes('z-husun'));
  assert.ok(!block.includes('z-mgheer') && !block.includes('z-sweileh'));
  assert.ok(block.includes('value="z-irbid-base" selected'));
  A.logout();
});

/* ---------- Defect 1: preview preserves values; confirm prices from final values ---------- */
test('preview: typed values survive preview; changing a field invalidates it; confirm uses final values', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  setEl('bk-from', 'amman'); A.bookRouteChange('from');      // pickup zone resets to Amman's base zone
  setEl('bk-to', 'jerash'); A.bookRouteChange('to');         // dropoff zone resets to Jerash base zone
  setEl('bk-pzone', 'z-sweileh');                            // subzone pickup (+1)
  setEl('bk-addr', 'عنوان فحص ١٢ — قرب الجامعة');
  setEl('bk-ptype', 'door'); setEl('bk-seats', '1'); setEl('bk-dt', '2026-12-06T08:00'); setEl('bk-pay', 'cash');
  A.previewBook();
  assert.ok(html().includes('الإجمالي: 6 د.أ'), 'preview total = 5 fare + 1 subzone');
  assert.ok(html().includes('عنوان فحص ١٢ — قرب الجامعة'), 'typed address preserved across preview re-render');
  // v26: preview opens the RESULTS view (its request card carries the price +
  // address); the route/zone selects live on the booking card — go back to it
  // and verify the preserved selections render there, exactly as before.
  A.setTab('home');
  assert.ok(selectBlock('bk-pzone').includes('value="z-sweileh" selected'), 'chosen subzone preserved');
  assert.ok(selectBlock('bk-from').includes('value="amman" selected'), 'chosen route preserved');
  // Change the pickup zone AFTER previewing -> the stale preview must be invalidated
  setEl('bk-pzone', 'z-amman-base'); A.bookFieldChange();
  assert.equal(el('bk-pricebox').innerHTML, '', 'preview cleared when a field changes after preview');
  // Change it back to the subzone and confirm WITHOUT previewing again:
  // the booking must be priced from the final form values (6), not the last preview (5).
  setEl('bk-pzone', 'z-sweileh');
  A.submitBook({ preventDefault() {}, target: bookFormStub({
    fromId: { value: 'amman' }, toId: { value: 'jerash' },
    pickupZoneId: { value: 'z-sweileh' }, dropoffZoneId: { value: 'z-jerash-base' },
    pickupType: { value: 'door' }, pickupAddress: { value: 'عنوان فحص ١٢ — قرب الجامعة' } }) });
  const b = appState().bookings[0];
  assert.equal(b.fromId, 'amman'); assert.equal(b.toId, 'jerash');
  assert.equal(b.pickupZoneId, 'z-sweileh');
  assert.equal(b.price_snapshot.total, 6, 'confirm recomputed from final values: 5 + 1 subzone');
  A.logout();
});

/* ---------- Defect 1 (parcel form): preview preserves text fields too ---------- */
test('parcel preview: recipient/description text survives the preview re-render', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('parcels');
  setEl('pc-desc', 'وثائق مهمة'); setEl('pc-rname', 'مستلم الفحص'); setEl('pc-rphone', '0790000099');
  setEl('pc-size', 'medium'); setEl('pc-weight', '2');
  A.previewParcel();
  assert.ok(html().includes('value="وثائق مهمة"'), 'description preserved');
  assert.ok(html().includes('value="مستلم الفحص"'), 'recipient name preserved');
  assert.ok(html().includes('value="0790000099"'), 'recipient phone preserved');
  assert.ok(html().includes('الإجمالي: 7.5 د.أ'), 'medium parcel = 5 x 1.5 = 7.5');
  A.logout();
});

/* ---------- Defect 3: published-trip seat booking (inline, no dialogs) ---------- */
test('trip seats: booking decrements seats, creates the booking, cap enforced', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('trips');
  const before = appState().trips.find(t => t.id === 't2'); // amman->irbid, 4 available
  assert.equal(before.availableSeats, 4);
  setEl('ts-t2', '2');
  A.bookTrip('t2'); // step 1: v28 — opens the «أكّد التفاصيل» confirmation screen with the computed total
  assert.ok(html().includes('أكّد التفاصيل'), 'confirmation screen shown (v28 replaces the old inline confirm)');
  assert.ok(html().includes('تأكيد حجز المقعد'), 'the screen carries the seat-confirm action');
  assert.ok(html().includes('10 د.أ'), 'total = 2 seats x 5');
  A.confirmTripBooking('t2'); // step 2: executes
  const st = appState();
  const t2 = st.trips.find(t => t.id === 't2');
  assert.equal(t2.bookedSeats, 2); assert.equal(t2.availableSeats, 2);
  const bk = st.bookings.find(b => b.tripId === 't2' && b.passengerId === 'u-pass1');
  assert.ok(bk, 'booking linked to the trip exists (appears in حجوزاتي data)');
  assert.equal(bk.seats, 2); assert.equal(bk.status, 'accepted'); assert.equal(bk.price_snapshot.total, 10);
  // Cap: only 2 seats left — asking for 3 must be refused and change nothing
  A.setTab('trips');
  setEl('ts-t2', '3');
  A.bookTrip('t2');
  assert.ok(!html().includes('تأكيد الحجز'), 'no confirmation offered beyond capacity');
  assert.equal(appState().trips.find(t => t.id === 't2').bookedSeats, 2);
  A.logout();
});

/* ---------- Defect 4: parcel proof flow (inline codes + delivery commission) ---------- */
test('parcel proof: wrong code rejected, correct codes advance, delivery creates 0.50 commission', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('parcels');
  A.submitParcel({ preventDefault() {}, target: {
    fromId: { value: 'mafraq' }, toId: { value: 'amman' },
    pickupZoneId: { value: 'z-mafraq-base' }, deliveryZoneId: { value: 'z-amman-base' },
    size: { value: 'small' }, weightKg: { value: '2' },
    description: { value: 'ملابس وكتب' }, photoName: { value: '' },
    recipientName: { value: 'مستلم فحص' }, recipientPhone: { value: '0790000001' } } });
  const created = appState().parcels[0];
  const pid = created.id, code = created.proofCode;
  assert.ok(code, 'parcel carries a proof code');
  assert.equal(created.status, 'pending');
  const wrong = code === '9999' ? '0000' : '9999';
  A.logout();

  login('driver@barq.jo', 'driver123'); // u-driver1, approved
  A.parcelClaim(pid);
  assert.equal(appState().parcels.find(p => p.id === pid).driverId, 'u-driver1');
  // Wrong pickup code -> clear Arabic error, NO state change
  setEl('pp-' + pid, wrong);
  A.parcelProof(pid, 'pickup');
  assert.equal(appState().parcels.find(p => p.id === pid).status, 'pending');
  assert.ok(el('ppe-' + pid).textContent.includes('غير صحيح'), 'inline Arabic error shown');
  // Correct pickup code -> picked_up with a timestamped proof
  setEl('pp-' + pid, code);
  A.parcelProof(pid, 'pickup');
  let p = appState().parcels.find(p => p.id === pid);
  assert.equal(p.status, 'picked_up');
  assert.equal(p.pickupProof.code, code); assert.ok(p.pickupProof.at);
  // Transit, then wrong delivery code -> still in_transit, no commission yet
  A.parcelAdvance(pid, 'transit');
  assert.equal(appState().parcels.find(p => p.id === pid).status, 'in_transit');
  const commBefore = appState().commissions.filter(c => c.refId === pid).length;
  setEl('pd-' + pid, wrong);
  A.parcelProof(pid, 'deliver');
  assert.equal(appState().parcels.find(p => p.id === pid).status, 'in_transit');
  assert.equal(appState().commissions.filter(c => c.refId === pid).length, commBefore);
  // Correct delivery code -> delivered + proof + 0.50 JOD parcel commission for the driver
  setEl('pd-' + pid, code);
  A.parcelProof(pid, 'deliver');
  p = appState().parcels.find(p => p.id === pid);
  assert.equal(p.status, 'delivered');
  assert.equal(p.deliveryProof.code, code); assert.ok(p.deliveryProof.at);
  const comm = appState().commissions.find(c => c.refId === pid && c.kind === 'parcel');
  assert.ok(comm, 'parcel commission generated on delivery');
  assert.equal(comm.amount, 0.5); assert.equal(comm.driverId, 'u-driver1');
  A.logout();
});

/* ---------- Defect 5: open dispatch — visible to all eligible, first accept wins ---------- */
test('open dispatch: two eligible drivers see the request; rejecter excluded; first accept wins', () => {
  login('pass2@barq.jo', 'pass123'); // عمر النجار
  A.submitBook({ preventDefault() {}, target: bookFormStub({ datetime: { value: '2026-12-06T09:00' } }) });
  const b = appState().bookings[0];
  const bid = b.id;
  assert.equal(b.status, 'pending_dispatch', 'new request is open, not pre-assigned');
  assert.equal(b.driverId, null, 'no hard pre-assignment');
  A.logout();

  // Driver 1 sees it, rejects -> excluded for HIM only, request stays open
  login('driver@barq.jo', 'driver123');
  A.setTab('driver');
  assert.ok(html().includes(`A.driverAccept('${bid}')`), 'driver1 sees the open request');
  A.driverReject(bid);
  let cur = appState().bookings.find(x => x.id === bid);
  assert.equal(cur.status, 'pending_dispatch'); assert.equal(cur.driverId, null);
  assert.ok(cur.triedDriverIds.includes('u-driver1'), 'rejecter recorded in triedDriverIds');
  A.setTab('driver');
  assert.ok(!html().includes(`A.driverAccept('${bid}')`), 'rejecter no longer sees it');
  A.logout();

  // Driver 2 still sees it and accepts -> he wins it
  login('driver2@barq.jo', 'driver123');
  A.setTab('driver');
  assert.ok(html().includes(`A.driverAccept('${bid}')`), 'driver2 still sees it after driver1 rejected');
  A.driverAccept(bid);
  cur = appState().bookings.find(x => x.id === bid);
  assert.equal(cur.status, 'accepted'); assert.equal(cur.driverId, 'u-driver2');
  A.logout();

  // Driver 3 can no longer take it — it has left the open pool
  login('driver3@barq.jo', 'driver123');
  A.setTab('driver');
  assert.ok(!html().includes(`A.driverAccept('${bid}')`), 'accepted request disappears from other drivers');
  A.logout();
});
