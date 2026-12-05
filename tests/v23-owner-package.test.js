/* BARQ v23 owner package tests (2026-12-05):
   V1) HOME: royal hero + points chip, the v26 booking card, parcel + chat
       tiles (the v23 «إلى أين؟» pill + last-trip card were superseded by the
       owner's v26 redesign; عكس المسار prefill is still asserted via the
       card's selects in this geo-off harness)
   V2) LOYALTY: +10 welcome points on REGISTER only (seed accounts untouched)
   V3) LOYALTY: +1 per completed passenger booking, exactly once; parcels earn 0
   V4) LOYALTY: «نقاطي» card in حجوزاتي with balance + history
   V5) FLEXIBLE PRICING: one «إعدادات التسعير والنقاط» save — valid values apply
       (incl. points knobs), invalid ones (negative / non-ascending tiers) are
       rejected wholesale, staff cannot save
   V6) PRICE LOCK: settings changes price NEW bookings only; snapshots frozen
   V7) HANDSHAKE (cash): passenger «تم الدفع» → pending → driver «موافق —
       استلمت الدفع» → confirmed + payment record confirmed
   V8) HANDSHAKE (CliQ): pending from submit, ONE payment record throughout,
       the legacy A.confirmDriverCliq alias settles it
   V9) REVENUE REPORT: rows/captain/method/status, totals, per-driver summary,
       driver + period filters; legacy seed trip reads as driver-confirmed
   Harness mirrors tests/ux-polish.test.js (one shared app instance, sequential). */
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
const seedState = globalThis.BARQ_seedState();
seedState.users.forEach(u => { if (u.driver && u.driver.subscription) u.driver.subscription.end = '2027-12-31'; });
global.localStorage.setItem('barq_state_v1', JSON.stringify(seedState));
require('../js/app.js');

const A = globalThis.A;
const appState = () => JSON.parse(global.localStorage.getItem('barq_state_v1'));
const html = () => el('app').innerHTML;
const userOf = id => appState().users.find(u => u.id === id);
const bookingOf = id => appState().bookings.find(b => b.id === id);
function login(identifier, password) {
  A.login({ preventDefault() {}, target: { identifier: { value: identifier }, password: { value: password } } });
}
let regSeq = 0;
function registerUser(name) {
  regSeq += 1;
  const email = 'v23user' + regSeq + '@barq.jo';
  A.register({ preventDefault() {}, target: {
    name: { value: name || 'راكب v23' }, phone: { value: '07955555' + String(10 + regSeq) },
    email: { value: email }, password: { value: 'v23pass' } } });
  return appState().users.find(u => u.email === email);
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
    description: { value: 'طرد نقاط' }, category: { value: 'طرد عام' }, photoName: { value: '' },
    recipientName: { value: 'مستلم نقاط' }, recipientPhone: { value: '0796666666' },
    ackProhibited: { checked: true }
  }, over || {});
}
/* Full settings form (the consolidated «إعدادات التسعير والنقاط» shape). */
function pricingForm(over) {
  const s = appState().settings;
  const base = {
    baseFare: { value: String(s.baseFare) }, subzoneSurcharge: { value: String(s.subzoneSurcharge) },
    outsideSurcharge: { value: String(s.outsideSurcharge) },
    tBaseMax: { value: String(s.distanceTiers.baseMaxKm) }, tSubMax: { value: String(s.distanceTiers.subMaxKm) },
    tOuterMax: { value: String(s.distanceTiers.outerMaxKm) }, tBaseSur: { value: String(s.distanceTiers.baseSurcharge) },
    tSubSur: { value: String(s.distanceTiers.subSurcharge) }, tOuterSur: { value: String(s.distanceTiers.outerSurcharge) },
    geoMode: { value: s.geoMode }, commP: { value: String(s.commissionPerPassenger) },
    commPc: { value: String(s.commissionPerParcel) }, commColl: { value: s.commissionCollection },
    subPrice: { value: String(s.subscriptionPrice) },
    welcomePoints: { value: String(s.welcomePoints) }, pointsPerTrip: { value: String(s.pointsPerTrip) },
    cliqAlias: { value: s.cliqAlias }, cliqAliasAlt: { value: s.cliqAliasAlt }, cliqAccountName: { value: s.cliqAccountName || '' },
    fSmall: { value: String(s.parcelSizeFactors.small) }, fMedium: { value: String(s.parcelSizeFactors.medium) },
    fLarge: { value: String(s.parcelSizeFactors.large) }, routeOverrides: { value: '' }
  };
  return Object.assign(base, over || {});
}
/* Book as the currently logged-in passenger and return the stored booking. */
function bookAndGet(fields) {
  A.submitBook({ preventDefault() {}, target: bookFields(fields) });
  return appState().bookings[0];
}

/* ---------- V1) Home redesign (v26 shape) ---------- */
test('V1: home renders hero + points chip, the ONE booking card, parcel + chat tiles (v26: no pill, no last-trip card)', () => {
  login('passenger@barq.jo', 'pass123'); // u-pass1 owns completed seed trip b1
  A.setTab('home');
  const h = html();
  assert.ok(h.includes('class="hero"'), 'royal hero block rendered');
  assert.ok(h.includes('نقاطي: 0'), 'points chip shows the seed passenger balance (0 — untouched)');
  // v26 booking card: segmented الآن/لاحقاً at the top + the search action
  assert.ok(h.includes('book-card'), 'the ONE booking card is on the home');
  assert.ok(h.includes('⚡ الآن') && h.includes('📅 لاحقاً'), 'segmented control at the top of the card');
  assert.ok(h.includes('A.bookSearch()') && h.includes('ابحث عن رحلات'), 'search action opens the ranked results');
  assert.ok(!h.includes('إلى أين؟'), 'v26: the «إلى أين؟» pill was removed by the owner-approved redesign');
  assert.ok(h.includes('class="tiles"'), 'two-tile row rendered');
  assert.ok(h.includes('أرسل أمانة') && h.includes('احجز بالمحادثة'), 'parcel + chat tiles present below the card');
  assert.ok(!h.includes('أنا سائق'), 'v24: the «أنا سائق» slim row was removed by the owner (application lives in «القائمة»)');
  assert.ok(!h.includes('رحلتك الأخيرة') && !h.includes('رحلات منشورة قادمة'), 'v26: no last-trip card and no departure board on the home');
  // reverse repeat still prefills the booking state with the route swapped
  // (b1: amman -> mafraq becomes mafraq -> amman) — in this geo-off harness
  // the card renders the legacy selects inline, so the prefill is visible.
  A.repeatBookingReverse('b1');
  const h2 = html();
  const fromBlock = h2.slice(h2.indexOf('id="bk-from"'), h2.indexOf('</select>', h2.indexOf('id="bk-from"')));
  const toBlock = h2.slice(h2.indexOf('id="bk-to"'), h2.indexOf('</select>', h2.indexOf('id="bk-to"')));
  assert.ok(fromBlock.includes('value="mafraq" selected'), 'reversed prefill: من = المفرق');
  assert.ok(toBlock.includes('value="amman" selected'), 'reversed prefill: إلى = عمّان');
  A.logout();
  // a brand-new passenger: same card, points chip shows the welcome balance
  const fresh = registerUser('راكب جديد');
  A.setTab('home');
  const h3 = html();
  assert.ok(h3.includes('ابحث عن رحلات'), 'booking card present for a fresh passenger too');
  assert.ok(h3.includes('نقاطي: 10'), 'points chip shows the welcome balance');
  A.logout();
});

/* ---------- V2) Welcome points on register only ---------- */
test('V2: registration awards +10 welcome points once; seed/demo accounts untouched', () => {
  const before = userOf('u-pass1');
  assert.equal(before.pointsBalance, 0, 'seed passenger starts at 0 (no retroactive award)');
  assert.ok(!appState().pointsLog.some(e => e.userId === 'u-pass1'), 'no points history for seed accounts');
  const u = registerUser('راكب النقاط');
  const after = userOf(u.id);
  assert.equal(after.pointsBalance, 10, 'new account balance = +10 welcome points');
  const log = appState().pointsLog.filter(e => e.userId === u.id);
  assert.equal(log.length, 1, 'exactly one points entry');
  assert.equal(log[0].delta, 10);
  assert.equal(log[0].reason, 'نقاط ترحيبية');
  A.logout();
});

/* ---------- V3) Points per completed trip, exactly once; parcels earn nothing ---------- */
test('V3: +1 point per completed passenger booking (exactly once); parcel delivery earns 0', () => {
  const u = registerUser('راكب الرحلات');
  const bk = bookAndGet();
  assert.equal(bk.passengerId, u.id);
  A.logout();
  login('driver@barq.jo', 'driver123');
  A.driverAccept(bk.id);
  A.completeBooking(bk.id);
  assert.equal(userOf(u.id).pointsBalance, 11, '10 welcome + 1 trip point');
  // completing again must not double-award (idempotent completion + refId guard)
  A.completeBooking(bk.id);
  assert.equal(userOf(u.id).pointsBalance, 11, 'still 11 after a duplicate completion attempt');
  assert.equal(appState().commissions.filter(c => c.refId === bk.id).length, 1, 'commission also recorded once');
  const tripEntries = appState().pointsLog.filter(e => e.userId === u.id && e.reason === 'رحلة مكتملة');
  assert.equal(tripEntries.length, 1, 'exactly one trip-points entry');
  assert.equal(tripEntries[0].refId, bk.id, 'trip points entry is keyed to the booking');
  A.logout();
  // parcels do NOT earn points (owner: points are per رحلة)
  login(u.email, 'v23pass');
  A.setTab('parcels');
  A.submitParcel({ preventDefault() {}, target: parcelFields() });
  const p = appState().parcels[0];
  A.logout();
  login('driver@barq.jo', 'driver123');
  A.parcelClaim(p.id);
  el('pp-' + p.id).value = p.proofCode; A.parcelProof(p.id, 'pickup');
  A.parcelAdvance(p.id, 'transit');
  el('pd-' + p.id).value = p.proofCode; A.parcelProof(p.id, 'deliver');
  assert.equal(appState().parcels.find(x => x.id === p.id).status, 'delivered');
  assert.equal(userOf(u.id).pointsBalance, 11, 'parcel delivery awarded no points');
  A.logout();
});

/* ---------- V4) Points card in حجوزاتي ---------- */
test('V4: «نقاطي» card in my-bookings shows balance and history', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('mybookings');
  const h = html();
  assert.ok(h.includes('نقاطي'), 'points card present in the bookings area');
  assert.ok(h.includes('رصيد نقاطك الحالي'), 'balance line present');
  A.logout();
  const u = registerUser('راكب البطاقة');
  A.setTab('mybookings');
  const h2 = html();
  assert.ok(h2.includes('نقاطي') && h2.includes('10 نقطة'), 'new user sees his 10 points');
  assert.ok(h2.includes('نقاط ترحيبية'), 'history lists the welcome entry');
  A.logout();
});

/* ---------- V7) Payment handshake — cash ---------- */
test('V7: cash handshake: mark «تم الدفع» -> pending -> driver approves -> settled', () => {
  const u = registerUser('راكب المصافحة');
  const bk = bookAndGet({ paymentMethod: { value: 'cash' } });
  A.logout();
  login('driver@barq.jo', 'driver123');
  A.driverAccept(bk.id);
  A.logout();
  login(u.email, 'v23pass');
  A.setTab('mybookings');
  assert.ok(html().includes(`A.markBookingPaid('${bk.id}')`), 'passenger sees the «تم الدفع» action');
  A.markBookingPaid(bk.id);
  let b = bookingOf(bk.id);
  assert.ok(b.paymentPassengerMarkedAt, 'passenger mark timestamp stored');
  assert.equal(b.paymentStatus, 'pending_driver_confirmation', 'marked but NOT settled');
  A.setTab('mybookings');
  assert.ok(html().includes('بانتظار تأكيد السائق'), 'passenger card shows awaiting-driver state');
  assert.ok(appState().notifications.some(n => n.userId === 'u-driver1' && n.text.includes('أكّد الراكب')), 'driver notified of the mark');
  A.logout();
  login('driver@barq.jo', 'driver123');
  A.completeBooking(bk.id);
  A.setTab('dues'); // v24: the awaiting-confirmation list lives behind «القائمة» → «مستحقاتي»
  const hd = html();
  assert.ok(hd.includes('دفعات رحلات بانتظار تأكيد استلامك'), 'driver sees the awaiting-confirmation section');
  assert.ok(hd.includes(`A.confirmPaymentReceived('${bk.id}')`), 'driver sees «موافق — استلمت الدفع»');
  A.confirmPaymentReceived(bk.id);
  b = bookingOf(bk.id);
  assert.equal(b.paymentStatus, 'confirmed', 'driver approval settles the fare');
  assert.ok(b.paymentDriverConfirmedAt, 'driver confirmation timestamp stored');
  const recs = appState().payments.filter(p => p.kind === 'booking' && p.refId === bk.id);
  assert.equal(recs.length, 1, 'exactly one payment record for the booking');
  assert.equal(recs[0].status, 'confirmed', 'payment record confirmed');
  assert.ok(recs[0].confirmedBy, 'payment record carries the confirming driver');
  A.setTab('dues'); // v24: the awaiting-confirmation list lives behind «القائمة» → «مستحقاتي»
  assert.ok(!html().includes(`A.confirmPaymentReceived('${bk.id}')`), 'settled booking leaves the awaiting list');
  A.logout();
  global.__v7Booking = bk.id;
});

/* ---------- V8) Payment handshake — CliQ + legacy alias ---------- */
test('V8: CliQ handshake reuses the pending flow; one record; confirmDriverCliq alias settles', () => {
  const u = registerUser('راكب كليك');
  const bk = bookAndGet({ paymentMethod: { value: 'cliq' } });
  let b = bookingOf(bk.id);
  assert.equal(b.paymentStatus, 'pending_driver_confirmation', 'CliQ booking is pending from submit (pre-existing flow)');
  assert.equal(appState().payments.filter(p => p.kind === 'booking' && p.refId === bk.id).length, 1, 'one CliQ payment record at submit');
  A.logout();
  login('driver@barq.jo', 'driver123');
  A.driverAccept(bk.id);
  A.completeBooking(bk.id);
  assert.equal(appState().payments.filter(p => p.kind === 'booking' && p.refId === bk.id).length, 1, 'completion did not duplicate the record');
  A.logout();
  login(u.email, 'v23pass');
  A.markBookingPaid(bk.id);
  A.logout();
  login('driver@barq.jo', 'driver123');
  A.confirmDriverCliq(bk.id); // the pre-v23 driver action — must still settle via the unified handshake
  b = bookingOf(bk.id);
  assert.equal(b.paymentStatus, 'confirmed', 'alias confirmation settles the CliQ fare');
  assert.ok(b.paymentDriverConfirmedAt, 'driver timestamp stored');
  const recs = appState().payments.filter(p => p.kind === 'booking' && p.refId === bk.id);
  assert.equal(recs.length, 1, 'still exactly one payment record');
  assert.equal(recs[0].status, 'confirmed');
  A.logout();
});

/* ---------- V9) Revenue report ---------- */
test('V9: revenue report rows, settlement states, totals, per-driver summary, filters', () => {
  login('admin@barq.jo', 'admin123');
  A.setAdminTab('revenue');
  let h = html();
  assert.ok(h.includes('تقرير الرحلات والإيرادات'), 'report tab renders');
  assert.ok(h.includes('أحمد السرحان'), 'seed captain appears');
  assert.ok(h.includes('كاش'), 'seed trip payment method shown as كاش');
  assert.ok(h.includes('مؤكد من السائق'), 'legacy seed trip (old paid_to_driver record) reads as driver-confirmed');
  assert.ok(h.includes('ملخص الكباتن'), 'per-driver summary rendered');
  assert.ok(h.includes('المستحق عليه للمنصة الآن'), 'summary carries the dues-owed column');
  // the v7 booking was driver-confirmed -> settled; the v8 CliQ one too. Now an UNCONFIRMED completion:
  A.logout();
  const u = registerUser('راكب التقرير');
  const bk = bookAndGet({ paymentMethod: { value: 'cash' } });
  A.logout();
  login('driver@barq.jo', 'driver123');
  A.driverAccept(bk.id);
  A.completeBooking(bk.id); // completed, nobody confirms the payment
  A.logout();
  login('admin@barq.jo', 'admin123');
  A.setAdminTab('revenue');
  h = html();
  assert.ok(h.includes('بانتظار التأكيد'), 'unconfirmed completion shows as awaiting confirmation');
  // driver filter narrows the trip table to that driver only (assert on the
  // seed trip's passenger row — the captain's name also lives in the filter
  // select's options, so it cannot be the assertion target)
  A.revenueFilter('driver', 'u-driver2');
  h = html();
  assert.ok(!h.includes('ليان العمري'), 'driver filter hides other captains trips (seed row gone)');
  assert.ok(h.includes('لا رحلات مكتملة ضمن هذا التصفية بعد'), 'driver2 has no completed trips in this suite');
  A.revenueFilter('driver', '');
  // period filter: today keeps only trips dated today
  const todayStr = new Date().toISOString().slice(0, 10);
  A.revenueFilter('period', 'today');
  h = html();
  const seedB1Visible = h.includes('ليان العمري') && h.includes('2026-12-04');
  assert.ok(!seedB1Visible || todayStr === '2026-12-04', 'today filter excludes the 2026-12-04 seed trip (unless today IS 2026-12-04)');
  A.revenueFilter('period', 'all');
  h = html();
  assert.ok(h.includes('المجموع'), 'totals row rendered');
  A.logout();
});

/* ---------- V5) Flexible pricing — one consolidated settings save ---------- */
test('V5: «إعدادات التسعير والنقاط» — valid save applies (incl. points), invalid saves rejected, staff locked out', () => {
  login('admin@barq.jo', 'admin123');
  A.setAdminTab('pricing');
  assert.ok(html().includes('إعدادات التسعير والنقاط'), 'consolidated settings section title');
  assert.ok(html().includes('name="welcomePoints"') && html().includes('name="pointsPerTrip"'), 'points knobs are in the same form');
  // invalid: negative base fare -> nothing changes
  const fareBefore = appState().settings.baseFare;
  A.savePricing({ preventDefault() {}, target: pricingForm({ baseFare: { value: '-3' } }) });
  assert.equal(appState().settings.baseFare, fareBefore, 'negative fare rejected — settings unchanged');
  // invalid: non-ascending tiers -> nothing changes
  A.savePricing({ preventDefault() {}, target: pricingForm({ tSubMax: { value: '7' } }) }); // base 7 !< sub 7
  assert.equal(appState().settings.distanceTiers.subMaxKm, 15, 'non-ascending tiers rejected — settings unchanged');
  // valid: change the points knobs + commission
  A.savePricing({ preventDefault() {}, target: pricingForm({ welcomePoints: { value: '20' }, pointsPerTrip: { value: '3' }, commP: { value: '0.75' } }) });
  const s = appState().settings;
  assert.equal(s.welcomePoints, 20, 'welcomePoints saved');
  assert.equal(s.pointsPerTrip, 3, 'pointsPerTrip saved');
  assert.equal(s.commissionPerPassenger, 0.75, 'commission saved');
  assert.ok(appState().audit.some(a => a.action.includes('إعدادات التسعير والعمولات والنقاط')), 'save is audit-logged');
  A.logout();
  // the new knobs take effect immediately for NEW accounts/trips
  const u = registerUser('راكب الإعدادات');
  assert.equal(userOf(u.id).pointsBalance, 20, 'registration now awards the edited 20 welcome points');
  A.logout();
  // staff cannot save pricing at all
  login('staff@barq.jo', 'staff123');
  A.savePricing({ preventDefault() {}, target: pricingForm({ welcomePoints: { value: '99' } }) });
  assert.equal(appState().settings.welcomePoints, 20, 'staff save attempt changed nothing');
  A.logout();
  // restore defaults for any later suites
  login('admin@barq.jo', 'admin123');
  A.savePricing({ preventDefault() {}, target: pricingForm({ welcomePoints: { value: '10' }, pointsPerTrip: { value: '1' }, commP: { value: '0.5' } }) });
  A.logout();
});

/* ---------- V6) Price lock ---------- */
test('V6: pricing changes apply to NEW bookings only — confirmed snapshots stay frozen', () => {
  const u = registerUser('راكب القفل');
  const bk1 = bookAndGet();
  assert.equal(bk1.price_snapshot.total, 5, 'booked at the current base fare (5)');
  A.logout();
  login('admin@barq.jo', 'admin123');
  A.savePricing({ preventDefault() {}, target: pricingForm({ baseFare: { value: '9' } }) });
  A.logout();
  login(u.email, 'v23pass');
  const bk2 = bookAndGet();
  assert.equal(bk2.price_snapshot.total, 9, 'new booking prices at the edited base fare (9)');
  assert.equal(bookingOf(bk1.id).price_snapshot.total, 5, 'the earlier booking keeps its locked snapshot (5)');
  A.logout();
  login('admin@barq.jo', 'admin123');
  A.savePricing({ preventDefault() {}, target: pricingForm({ baseFare: { value: '5' } }) });
  A.logout();
});
