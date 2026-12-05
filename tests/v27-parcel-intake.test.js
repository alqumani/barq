/* BARQ v27 regression tests — driver parcel intake restoration.
   The live E2E acceptance test on v26 found that a passenger could create a
   parcel but NO driver could ever accept it: the driver home «طلبات جديدة»
   listed bookings only, رحلاتي and القائمة had no parcel section, no driver
   was notified, and the 0.50 parcel commission never accrued (seed parcel p2
   was stuck the same way). Root cause: the v24 driver-shell split dropped
   the intake section from the driver surfaces; the tasks table survived only
   at the bottom of the passenger-framed «أرسل أمانة» screen, with no
   work-area eligibility and no creation notification.
   Y1) driver home «📦 طلبات أمانات جديدة» lists eligible parcels (incl. the
       previously stuck seed parcel p2) with «قبول الأمانة» actions; the
       driver «القائمة» gains a «مهام الأمانات» entry.
   Y2) creating a parcel notifies ELIGIBLE drivers only (work-area rule),
       never the sender.
   Y3) ineligible parcels are hidden and unclaimable: pickup outside the
       driver's work areas / over his size+weight limits / opt-in OFF.
   Y4) full lifecycle from the intake: claim → proof pickup → transit →
       proof delivery → status delivered for the passenger + the 0.50 parcel
       commission accrues and is included in the driver's dues owed.
   Y5) published-trip parcels: parcels on the route of his open
       acceptsParcels trip surface in رحلاتي under «أمانات على رحلاتك
       المنشورة» (the stuck p2 is claimed and delivered this way).
   Y6) a parcel claimed by another driver neither leaks into my lists nor
       can be stolen by a direct claim call.
   Y7) home KPI «عمولات مستحقة للمنصة» shows the REMAINING owed amount
       (driverDuesOwed), consistent with مستحقاتي and the menu badge — after
       settling, it reads 0.00 while total accrued commissions stay > 0.
   Harness mirrors tests/spec-gaps.test.js (one shared app instance,
   sequential tests against accumulating state). */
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
const parcelOf = id => appState().parcels.find(p => p.id === id);
function login(identifier, password) {
  A.login({ preventDefault() {}, target: { identifier: { value: identifier }, password: { value: password } } });
}
function parcelFields(over) {
  return Object.assign({
    fromId: { value: 'mafraq' }, toId: { value: 'amman' },
    pickupZoneId: { value: 'z-mafraq-base' }, deliveryZoneId: { value: 'z-amman-base' },
    size: { value: 'small' }, weightKg: { value: '2' },
    description: { value: 'طرد فحص v27' }, photoName: { value: '' },
    recipientName: { value: 'مستلم فحص' }, recipientPhone: { value: '0793333333' }
  }, over || {});
}
function createParcel(over) {
  A.submitParcel({ preventDefault() {}, target: parcelFields(over) });
  return appState().parcels[0];
}
/* Dues owed computed straight from state (commissions − CONFIRMED transfers),
   the same definition driverDuesOwed() implements in the app.
   v32 (audit C6/F4): an UNCONFIRMED declaration no longer reduces the owed
   balance — the pre-v32 helper here counted 'pending_admin_confirmation'
   too, pinning the audited bug; updated to the corrected definition. */
function owedOf(driverId) {
  const s = appState();
  const comm = s.commissions.filter(c => c.driverId === driverId).reduce((a, c) => a + c.amount, 0);
  const decl = s.payments.filter(p => p.kind === 'dues' && p.refId === driverId && p.direction === 'driver_to_platform' && p.status === 'confirmed').reduce((a, p) => a + p.amount, 0);
  return Math.round((comm - decl) * 100) / 100;
}
/* Read a KPI's numeric value from the rendered driver home (same pattern as
   tests/driver-earnings-today.test.js). */
function kpiValue(label) {
  const h = html();
  const i = h.indexOf(label);
  assert.ok(i >= 0, 'KPI label rendered: ' + label);
  const seg = h.slice(0, i);
  const m = seg.slice(seg.lastIndexOf('<b>')).match(/<b>([\d.]+) د\.أ<\/b>/);
  assert.ok(m, 'KPI value found before label: ' + label);
  return parseFloat(m[1]);
}
function setDriver1Limits(size, weight) {
  A.saveWorkAreas({ preventDefault() {}, target: {
    baseCenterId: { value: 'mafraq' },
    waZone: [{ value: 'z-mgheer', checked: true }, { value: 'z-mafraq-base', checked: true }],
    maxParcelSize: { value: size }, maxParcelWeight: { value: weight } } });
}

let intakeParcelId = null;   // Y2's mafraq→amman parcel, delivered in Y4
let overLimitsParcelId = null; // Y3's medium parcel, cleaned up inside Y3

/* ---------- Y1) Intake section on the driver home + menu entry ---------- */
test('Y1: driver home lists eligible parcels (incl. stuck seed p2) with claim actions; menu has «مهام الأمانات»', () => {
  login('driver@barq.jo', 'driver123'); // u-driver1: base mafraq, zones in mafraq, open trip t1 mafraq→amman
  A.setTab('driver');
  const h = html();
  assert.ok(h.includes('📦 طلبات أمانات جديدة'), 'intake section present on the driver home');
  assert.ok(h.includes("A.parcelClaim('p2')"), 'seed parcel p2 (amman→jerash) is claimable — its pickup centre عمّان is in driver1\'s work areas via open trip t1');
  assert.ok(h.includes('قبول الأمانة'), 'claim action carries the «قبول الأمانة» wording on the intake cards');
  assert.ok(h.includes('منى العمري') && h.includes('0798888888'), 'card shows the recipient name + phone');
  assert.ok(h.includes('8.5 د.أ'), 'card shows the parcel fare');
  assert.ok(h.includes('متوسط') && h.includes('6كغ'), 'card shows size + weight');
  A.setTab('menu');
  assert.ok(html().includes('مهام الأمانات') && html().includes('onclick="A.setTab(\'parcels\')"'), 'driver «القائمة» has a «مهام الأمانات» entry routing to the tasks');
  A.logout();
});

/* ---------- Y2) Creation notifies eligible drivers only ---------- */
test('Y2: creating a parcel notifies eligible drivers (work-area rule), not others, not the sender', () => {
  login('passenger@barq.jo', 'pass123'); // u-pass1
  const d1Before = notifsOf('u-driver1').length;
  const d2Before = notifsOf('u-driver2').length;
  const p = createParcel(); // mafraq→amman, small — pickup mafraq
  intakeParcelId = p.id;
  assert.equal(p.status, 'pending');
  assert.equal(p.driverId, null);
  const d1 = notifsOf('u-driver1');
  assert.equal(d1.length, d1Before + 1, 'driver1 (pickup centre = his base) notified on creation');
  assert.ok(d1[0].text.includes('طلب أمانة جديد'), 'creation notification text present');
  assert.equal(notifsOf('u-driver2').length, d2Before, 'driver2 (work areas عمّان/إربد — pickup المفرق outside) NOT notified');
  assert.ok(!notifsOf('u-pass1').some(n => n.text.includes('طلب أمانة جديد ضمن مناطق عملك')), 'the sender is never notified as a driver');
  A.logout();
});

/* ---------- Y3) Ineligible parcels: hidden + unclaimable ---------- */
test('Y3: route outside work areas / over limits / opt-in off — hidden from intake and claims refused', () => {
  login('passenger@barq.jo', 'pass123');
  const outOfArea = createParcel({ fromId: { value: 'jerash' }, toId: { value: 'amman' },
    pickupZoneId: { value: 'z-jerash-base' }, deliveryZoneId: { value: 'z-amman-base' },
    description: { value: 'طرد من جرش' } }); // pickup jerash — in NO seed driver's work areas
  const med = createParcel({ size: { value: 'medium' }, weightKg: { value: '6' }, description: { value: 'طرد متوسط' } }); // mafraq→amman
  overLimitsParcelId = med.id;
  A.logout();

  login('driver@barq.jo', 'driver123');
  A.setTab('driver');
  assert.ok(!html().includes(`A.parcelClaim('${outOfArea.id}')`), 'out-of-area parcel hidden from the intake list');
  A.parcelClaim(outOfArea.id);
  assert.equal(parcelOf(outOfArea.id).driverId, null, 'direct claim refused — pickup outside work areas');

  // limits gate: cap driver1 at small / 5kg — the medium 6kg parcel disappears and cannot be claimed
  setDriver1Limits('small', '5');
  A.setTab('driver');
  assert.ok(!html().includes(`A.parcelClaim('${med.id}')`), 'over-limits parcel hidden from the intake list');
  A.parcelClaim(med.id);
  assert.equal(parcelOf(med.id).driverId, null, 'direct claim refused — over his size/weight limits');
  setDriver1Limits('large', ''); // restore unlimited for the following tests

  // opt-in gate: toggling parcels off hides the whole intake and blocks claims
  A.toggleParcels();
  A.setTab('driver');
  assert.ok(!html().includes('📦 طلبات أمانات جديدة'), 'intake section hidden while the opt-in is off');
  A.parcelClaim(intakeParcelId);
  assert.equal(parcelOf(intakeParcelId).driverId, null, 'claim refused while opted out');
  A.toggleParcels(); // back on
  A.setTab('driver');
  assert.ok(html().includes(`A.parcelClaim('${med.id}')`), 'restored limits + opt-in on — the medium parcel is claimable again');
  // cleanup: run the medium parcel to delivery so later tests start from a
  // state with no claimable parcels left on driver1's routes
  A.parcelClaim(med.id);
  const medCode = parcelOf(med.id).proofCode;
  el('pp-' + med.id).value = medCode; A.parcelProof(med.id, 'pickup');
  A.parcelAdvance(med.id, 'transit');
  el('pd-' + med.id).value = medCode; A.parcelProof(med.id, 'deliver');
  assert.equal(parcelOf(med.id).status, 'delivered', 'cleanup: medium parcel delivered');
  A.logout();
});

/* ---------- Y4) Full lifecycle → commission accrues into dues ---------- */
test('Y4: claim → proof pickup → transit → proof delivery → delivered; 0.50 commission accrues and counts in dues owed', () => {
  const id = intakeParcelId;
  const owedBefore = owedOf('u-driver1');
  const senderNotifsBefore = notifsOf('u-pass1').length;

  login('driver@barq.jo', 'driver123');
  A.parcelClaim(id);
  assert.equal(parcelOf(id).driverId, 'u-driver1', 'claim assigns the parcel to the driver');
  assert.ok(notifsOf('u-pass1').some(n => n.text.includes('تولّى السائق')), 'passenger notified on claim');
  A.setTab('driver');
  assert.ok(html().includes('أمانات تولّيتها — قيد التنفيذ'), 'claimed parcel shows in his in-flight list on the home');

  const code = parcelOf(id).proofCode;
  const wrong = code === '9999' ? '0000' : '9999';
  el('pp-' + id).value = wrong; A.parcelProof(id, 'pickup');
  assert.equal(parcelOf(id).status, 'pending', 'wrong pickup code changes nothing');
  el('pp-' + id).value = code; A.parcelProof(id, 'pickup');
  assert.equal(parcelOf(id).status, 'picked_up', 'correct pickup code advances to picked_up');
  A.parcelAdvance(id, 'transit');
  assert.equal(parcelOf(id).status, 'in_transit', 'transit advance works');
  el('pd-' + id).value = code; A.parcelProof(id, 'deliver');
  assert.equal(parcelOf(id).status, 'delivered', 'delivery proof code completes the parcel');

  const comm = appState().commissions.find(c => c.kind === 'parcel' && c.refId === id && c.driverId === 'u-driver1');
  assert.ok(comm, 'a parcel commission record exists for this delivery');
  assert.equal(comm.amount, 0.5, 'parcel commission is 0.50 JOD');
  assert.equal(owedOf('u-driver1'), +(owedBefore + 0.5).toFixed(2), 'dues owed include the delivered-parcel commission (+0.50)');
  A.logout();

  login('passenger@barq.jo', 'pass123');
  assert.ok(notifsOf('u-pass1').length > senderNotifsBefore, 'sender accumulated lifecycle notifications');
  assert.ok(notifsOf('u-pass1').some(n => n.text.includes('تم تسليم أمانتك')), 'sender notified of the delivery');
  A.setTab('parcels');
  assert.ok(html().includes('تم التسليم'), 'passenger sees the parcel delivered in أماناتي');
  A.logout();
});

/* ---------- Y5) Parcels on his published trips (رحلاتي) ---------- */
test('Y5: a parcel on the route of his open acceptsParcels trip surfaces in رحلاتي; the stuck p2 completes end-to-end', () => {
  login('driver@barq.jo', 'driver123');
  A.setTab('mytrips');
  assert.ok(!html().includes('📦 أمانات على رحلاتك المنشورة'), 'no trip-parcel section before a matching trip exists');
  A.publishTrip({ preventDefault() {}, target: {
    fromId: { value: 'amman' }, toId: { value: 'jerash' }, datetime: { value: '2026-12-06T07:00' },
    seats: { value: '3' }, acceptsParcels: { checked: true } } });
  A.setTab('mytrips');
  const h = html();
  assert.ok(h.includes('📦 أمانات على رحلاتك المنشورة'), 'trip-parcel section appears once his open trip accepts parcels');
  assert.ok(h.includes("A.parcelClaim('p2')"), 'seed parcel p2 (عمّان←جرش) is offered on his matching published trip');
  // claim it from the trip and run it to delivery — p2 is no longer stuck
  A.parcelClaim('p2');
  assert.equal(parcelOf('p2').driverId, 'u-driver1');
  const code = parcelOf('p2').proofCode;
  el('pp-p2').value = code; A.parcelProof('p2', 'pickup');
  A.parcelAdvance('p2', 'transit');
  el('pd-p2').value = code; A.parcelProof('p2', 'deliver');
  assert.equal(parcelOf('p2').status, 'delivered', 'the formerly stuck seed parcel p2 is delivered');
  assert.ok(appState().commissions.some(c => c.kind === 'parcel' && c.refId === 'p2' && c.amount === 0.5), 'p2 delivery accrued its 0.50 commission');
  A.logout();
});

/* ---------- Y6) Another driver's parcel does not leak / cannot be stolen ---------- */
test('Y6: a parcel claimed by driver2 disappears from driver1\'s lists and a direct claim cannot steal it', () => {
  login('passenger@barq.jo', 'pass123');
  const p = createParcel({ fromId: { value: 'amman' }, toId: { value: 'mafraq' },
    pickupZoneId: { value: 'z-amman-base' }, deliveryZoneId: { value: 'z-mafraq-base' },
    description: { value: 'طرد عمّان المفرق' } }); // pickup عمّان — eligible for driver1 (trip t1) AND driver2 (base)
  A.logout();

  login('driver2@barq.jo', 'driver123');
  A.parcelClaim(p.id);
  assert.equal(parcelOf(p.id).driverId, 'u-driver2', 'driver2 claimed it first');
  A.logout();

  login('driver@barq.jo', 'driver123');
  A.setTab('driver');
  assert.ok(!html().includes(`A.parcelClaim('${p.id}')`), 'not offered to driver1 after driver2 claimed it');
  A.setTab('parcels');
  assert.ok(!html().includes(`'${p.id}'`) || !html().includes(`A.parcelClaim('${p.id}')`), 'not in driver1\'s parcels-tab tasks either');
  A.parcelClaim(p.id);
  assert.equal(parcelOf(p.id).driverId, 'u-driver2', 'direct claim cannot overwrite another driver\'s task');
  A.logout();
});

/* ---------- Y7) Home commissions KPI = remaining owed ---------- */
test('Y7: home KPI «عمولات مستحقة للمنصة» shows the REMAINING owed amount, matching مستحقاتي and the menu badge', () => {
  login('driver@barq.jo', 'driver123');
  A.setTab('driver');
  const owed = owedOf('u-driver1');
  assert.ok(owed > 0, 'there is an outstanding balance to settle in this test');
  assert.equal(kpiValue('عمولات مستحقة للمنصة'), owed, 'home KPI equals the remaining owed (not the accrued total)');
  const totalAccrued = appState().commissions.filter(c => c.driverId === 'u-driver1').reduce((a, c) => a + c.amount, 0);
  assert.ok(totalAccrued > owed || owedOf('u-driver1') === totalAccrued, 'baseline read from state');

  // declare the full transfer from the dues view — v32: a declaration alone
  // settles NOTHING until the admin confirms it (audit C6)
  A.setTab('dues');
  el('dues-amount').value = String(owed);
  A.declareDuesPaid();
  assert.equal(owedOf('u-driver1'), owed, 'v32: an unconfirmed declaration does NOT reduce the owed balance');
  assert.ok(appState().commissions.filter(c => c.driverId === 'u-driver1').reduce((a, c) => a + c.amount, 0) > 0, 'accrued commissions total is still > 0 in the ledger');
  A.setTab('driver');
  assert.equal(kpiValue('عمولات مستحقة للمنصة'), owed, 'home KPI still shows the full owed amount while the declaration is pending');

  // the admin confirms the declaration -> NOW the balance settles
  const decl = appState().payments.find(p => p.kind === 'dues' && p.refId === 'u-driver1' && p.status === 'pending_admin_confirmation');
  assert.ok(decl, 'the declaration is recorded as pending_admin_confirmation');
  A.logout();
  login('admin@barq.jo', 'admin123');
  A.confirmCliqPayment(decl.id);
  assert.equal(owedOf('u-driver1'), 0, 'admin confirmation settles the balance');
  A.logout();
  login('driver@barq.jo', 'driver123');
  A.setTab('driver');
  assert.equal(kpiValue('عمولات مستحقة للمنصة'), 0, 'home KPI now reads 0.00 — the remaining amount, not the total');
  A.setTab('menu');
  assert.ok(html().includes('0.00 د.أ'), 'menu «مستحقاتي» badge agrees (0.00)');
  A.logout();
});
