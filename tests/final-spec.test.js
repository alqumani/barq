/* BARQ final spec batch tests (owner «section 6» + advance booking, 2026-12-04):
   P1) advance booking explicit: «📅 حجز مسبق» badge + driver «📅 طلبات الحجز المسبق
       القادمة» section (future scheduled, sorted ascending), immediate stays near
   P2) parcels: category/photo/ack, driver size+weight limits, prohibited list,
       suspicious rejection (driver + admin) with notification
   P3) driver account: personal photo + document uploads stored + admin thumbnails
   P4) safety: SOS urgent admin alert (two-step), WhatsApp share-trip after acceptance
   P5) phone visibility UNCHANGED (owner cancelled number-hiding 2026-12-04):
       numbers remain visible exactly as before the batch
   P6) passenger-service rules verified: max 4/car, licensed-seat cap, multi-seat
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

const P = require('../js/pricing.js');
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
const user = id => appState().users.find(u => u.id === id);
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
    description: { value: 'طرد فحص نهائي' }, category: { value: 'طرد عام' }, photoName: { value: '' },
    recipientName: { value: 'مستلم نهائي' }, recipientPhone: { value: '0794444444' },
    ackProhibited: { checked: true }
  }, over || {});
}
function setBookInputs(o) {
  el('bk-from').value = o.from; el('bk-to').value = o.to;
  el('bk-pzone').value = o.pz; el('bk-dzone').value = o.dz;
  el('bk-addr').value = ''; el('bk-dt').value = '2026-12-06T09:00';
  el('bk-seats').value = '1'; el('bk-pay').value = 'cash';
}

/* ---------- P6) Passenger-service rules (verify — no new work expected) ---------- */
test('P6: seat rules — hard max 4 per car, never above licensed vehicle seats, no over-booking', () => {
  assert.equal(P.canBookSeats({ vehicleCapacity: 4, bookedSeats: 0, availableSeats: 4 }, 5).ok, false, 'more than 4 in one car refused');
  assert.equal(P.canBookSeats({ vehicleCapacity: 4, bookedSeats: 0, availableSeats: 4 }, 4).ok, true, '4 allowed');
  assert.equal(P.canBookSeats({ vehicleCapacity: 3, bookedSeats: 0, availableSeats: 3 }, 4).ok, false, 'licensed capacity 3 caps at 3');
  assert.equal(P.canBookSeats({ vehicleCapacity: 4, bookedSeats: 3, availableSeats: 1 }, 2).ok, false, 'cannot exceed remaining seats (no double-booking)');
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  // v26: seats are a −/+ stepper on the booking card — it caps at 4 the same way
  assert.ok(html().includes('id="bk-seats-val"'), 'booking card carries the seats stepper');
  for (let i = 0; i < 6; i++) A.bookSeatsStep(1);
  assert.ok(html().includes('<b class="step-val" id="bk-seats-val">4</b>'), 'stepper stops at the 4-seat cap');
  for (let i = 0; i < 6; i++) A.bookSeatsStep(-1);
  assert.ok(html().includes('<b class="step-val" id="bk-seats-val">1</b>'), 'stepper stops at the 1-seat floor');
  // multiple seats inside ONE request are allowed
  A.submitBook({ preventDefault() {}, target: bookFields({ seats: { value: '3' } }) });
  assert.equal(appState().bookings[0].seats, 3, 'one request may hold several seats');
  A.logout();
});

/* ---------- P1) Advance booking made explicit ---------- */
test('P1: advance bookings carry the badge and land in the driver\'s sorted advance section', () => {
  login('passenger@barq.jo', 'pass123');
  setBookInputs({ from: 'mafraq', to: 'amman', pz: 'z-mafraq-base', dz: 'z-amman-base' });
  A.bookWhenSet('later');
  A.submitBook({ preventDefault() {}, target: bookFields({ datetime: { value: '2027-01-16T09:00' } }) });
  const advLate = appState().bookings[0];
  A.submitBook({ preventDefault() {}, target: bookFields({ datetime: { value: '2027-01-15T09:00' } }) });
  const advEarly = appState().bookings[0];
  A.bookWhenSet('now');
  A.submitBook({ preventDefault() {}, target: bookFields() });
  const imm = appState().bookings[0];
  assert.equal(imm.immediate, true);
  A.bookWhenSet('later'); // restore for later tests
  A.setTab('mybookings');
  assert.ok(html().includes('📅 حجز مسبق'), 'passenger sees the advance-booking badge');
  assert.ok(html().includes('⚡ طلب فوري'), 'immediate booking keeps its own badge');
  A.logout();

  login('driver@barq.jo', 'driver123'); // lands in driver mode
  const h = html();
  const sec = h.indexOf('📅 طلبات الحجز المسبق القادمة');
  assert.ok(sec > -1, 'advance section rendered for the driver');
  const i15 = h.indexOf('2027-01-15 09:00'), i16 = h.indexOf('2027-01-16 09:00');
  assert.ok(i15 > sec && i16 > i15, 'advance requests sorted by time ascending inside the section');
  assert.ok(h.indexOf(`A.driverAccept('${imm.id}')`) > -1 && h.indexOf(`A.driverAccept('${imm.id}')`) < sec,
    'immediate request stays in the near/immediate list, before the advance section');
  // acceptance mechanics unchanged from the advance section
  A.driverAccept(advEarly.id);
  assert.equal(appState().bookings.find(b => b.id === advEarly.id).status, 'accepted', 'driver can accept an advance booking ahead of time');
  assert.equal(appState().bookings.find(b => b.id === advLate.id).status, 'pending_dispatch');
  A.logout();
});

/* ---------- P5) Phone visibility unchanged (owner cancelled hiding) ---------- */
test('P5: phone numbers remain visible exactly as before (no masking)', () => {
  login('passenger@barq.jo', 'pass123');
  A.submitBook({ preventDefault() {}, target: bookFields() });
  const bk = appState().bookings[0];
  A.logout();
  login('driver@barq.jo', 'driver123');
  A.setTab('driver');
  assert.ok(html().includes('0785555555'), 'driver sees the customer number on the request, as before');
  assert.ok(html().includes(`A.driverAccept('${bk.id}')`), 'request actionable');
  A.driverAccept(bk.id);
  A.logout();
  login('passenger@barq.jo', 'pass123');
  A.setTab('mybookings');
  assert.ok(html().includes('wa.me/962771111111'), 'passenger reaches the driver (WhatsApp) after acceptance, as before');
  assert.ok(html().includes('tel:+962771111111'), 'passenger can call the driver after acceptance, as before');
  A.logout();
});

/* ---------- P4) SOS + share trip ---------- */
test('P4: SOS files an urgent admin alert (two-step) and share-trip appears after acceptance', () => {
  const count = s => html().split(s).length - 1;
  login('passenger@barq.jo', 'pass123');
  A.submitBook({ preventDefault() {}, target: bookFields() });
  const bk = appState().bookings[0];
  A.setTab('mybookings');
  const shareBefore = count('مشاركة الرحلة'), sosBefore = count('🚨 طوارئ');
  A.logout();
  login('driver@barq.jo', 'driver123');
  A.driverAccept(bk.id);
  A.setTab('driver');
  assert.ok(html().includes('🚨 طوارئ'), 'driver also gets the SOS button on his active booking');
  A.logout();
  login('passenger@barq.jo', 'pass123');
  A.setTab('mybookings');
  assert.equal(count('مشاركة الرحلة'), shareBefore + 1, 'share-trip appears for this booking only after acceptance');
  assert.equal(count('🚨 طوارئ'), sosBefore + 1, 'SOS appears for this booking only after acceptance');
  assert.ok(html().includes('wa.me/?text='), 'WhatsApp share-trip link after acceptance');
  assert.ok(decodeURIComponent(html()).includes('أحمد السرحان'), 'share text carries the driver name');
  assert.ok(html().includes('🚨 طوارئ') && html().includes('tel:911'), 'SOS button + 911 link on the active booking');
  const nc = appState().complaints.length;
  A.sos(bk.id); // first click only arms
  assert.equal(appState().complaints.length, nc, 'first click arms only — nothing filed yet');
  assert.ok(html().includes('متأكد؟ إرسال بلاغ الطوارئ الآن'), 'inline confirm state shown');
  A.sos(bk.id); // second click fires
  const st = appState();
  assert.equal(st.complaints.length, nc + 1, 'urgent alert filed');
  const alertEntry = st.complaints[0];
  assert.equal(alertEntry.urgent, true); assert.equal(alertEntry.bookingId, bk.id);
  assert.ok(notifsOf('u-admin').some(n => n.text.includes('بلاغ طوارئ')), 'admin notified in-app');
  assert.ok(notifsOf('u-staff').some(n => n.text.includes('بلاغ طوارئ')), 'staff notified in-app');
  assert.ok(st.audit.some(a => a.action.includes('بلاغ طوارئ')), 'SOS audit-logged');
  A.logout();
  login('admin@barq.jo', 'admin123');
  A.setAdminTab('complaints');
  assert.ok(html().includes('🚨 بلاغ طوارئ عاجل'), 'admin complaints area flags the SOS alert');
  A.logout();
});

/* ---------- P2a) Parcel fields: category, photo, acknowledgment ---------- */
test('P2a: parcel form shows prohibited list + ack; category/photo/recipient persist; ack is required', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('parcels');
  const h = html();
  assert.ok(h.includes('أسلحة وذخائر') && h.includes('كائنات حية'), 'prohibited-items list shown on the form');
  assert.ok(h.includes('أقرّ أن الأمانة لا تحتوي أي مواد ممنوعة'), 'acknowledgment checkbox shown');
  assert.ok(h.includes('id="pc-category"') && h.includes('نوع الأمانة'), 'category select shown');
  assert.ok(h.includes('accept="image/*"'), 'photo file input accepts images');
  assert.ok(h.includes('المرسل: ليان العمري'), 'sender name/phone come from the account');
  // storage path rejects non-images, accepts an image data URL
  assert.equal(A.attachParcelPhoto('data:text/plain;base64,QUJD', 'x.txt'), false, 'non-image data rejected');
  assert.equal(A.attachParcelPhoto('https://example.com/x.png', 'x.png'), false, 'remote URL rejected — data URL only');
  assert.equal(A.attachParcelPhoto('data:image/jpeg;base64,QUJD', 'box.jpg'), true, 'image data URL stored');
  const n0 = appState().parcels.length;
  A.submitParcel({ preventDefault() {}, target: parcelFields({ ackProhibited: { checked: false } }) });
  assert.equal(appState().parcels.length, n0, 'submission blocked without the acknowledgment');
  A.submitParcel({ preventDefault() {}, target: parcelFields({ category: { value: 'إلكترونيات' } }) });
  const p = appState().parcels[0];
  assert.equal(p.category, 'إلكترونيات', 'category persisted');
  assert.equal(p.photo, 'data:image/jpeg;base64,QUJD', 'uploaded photo stored on the parcel');
  assert.equal(p.photoName, 'box.jpg');
  assert.equal(p.recipientName, 'مستلم نهائي'); assert.equal(p.recipientPhone, '0794444444');
  assert.equal(p.senderId, 'u-pass1'); assert.equal(p.senderName, 'ليان العمري');
  // the stored photo does not leak into the next parcel
  A.submitParcel({ preventDefault() {}, target: parcelFields() });
  assert.equal(appState().parcels[0].photo, '', 'photo cleared after submit');
  A.setTab('parcels');
  assert.ok(html().includes('data:image/jpeg;base64,QUJD'), 'photo thumbnail rendered on the sender\'s parcel card');
  A.logout();
});

/* ---------- P2b) Driver parcel limits ---------- */
test('P2b: driver size/weight limits filter the task list and block claims', () => {
  login('passenger@barq.jo', 'pass123');
  A.submitParcel({ preventDefault() {}, target: parcelFields({ size: { value: 'medium' }, weightKg: { value: '6' }, description: { value: 'طرد متوسط فحص' } }) });
  const med = appState().parcels[0];
  A.submitParcel({ preventDefault() {}, target: parcelFields({ description: { value: 'طرد صغير فحص' } }) });
  const small = appState().parcels[0];
  A.logout();

  login('driver@barq.jo', 'driver123');
  A.saveWorkAreas({ preventDefault() {}, target: {
    baseCenterId: { value: 'mafraq' },
    waZone: [{ value: 'z-mgheer', checked: true }, { value: 'z-mafraq-base', checked: true }],
    maxParcelSize: { value: 'small' }, maxParcelWeight: { value: '5' } } });
  assert.equal(user('u-driver1').driver.maxParcelSize, 'small');
  assert.equal(user('u-driver1').driver.maxParcelWeightKg, 5);
  A.setTab('parcels');
  assert.ok(html().includes(`A.parcelClaim('${small.id}')`), 'within-limits task visible');
  assert.ok(!html().includes(`A.parcelClaim('${med.id}')`), 'over-limits task filtered out of the list');
  A.parcelClaim(med.id);
  assert.equal(appState().parcels.find(p => p.id === med.id).driverId, null, 'claim blocked over the limits');
  A.parcelClaim(small.id);
  assert.equal(appState().parcels.find(p => p.id === small.id).driverId, 'u-driver1', 'within-limits claim works');
  // restore unlimited for the following tests
  A.saveWorkAreas({ preventDefault() {}, target: {
    baseCenterId: { value: 'mafraq' },
    waZone: [{ value: 'z-mgheer', checked: true }, { value: 'z-mafraq-base', checked: true }],
    maxParcelSize: { value: 'large' }, maxParcelWeight: { value: '' } } });
  assert.equal(user('u-driver1').driver.maxParcelWeightKg, null, 'empty weight = no cap');
  A.logout();
  global.__smallParcelId = small.id;
});

/* ---------- P2c) Suspicious-parcel rejection ---------- */
test('P2c: driver and admin can reject a suspicious parcel with a mandatory reason; sender is notified', () => {
  const pid = global.__smallParcelId; // claimed by driver1, still pending (before pickup)
  login('driver@barq.jo', 'driver123');
  A.setTab('parcels');
  assert.ok(html().includes(`A.rejectParcel('${pid}')`), 'reject action on the driver\'s claimed parcel');
  assert.ok(html().includes('المستلم: مستلم نهائي'), 'recipient details shown to the assigned driver');
  A.rejectParcel(pid);
  el('pr-' + pid).value = '   ';
  A.confirmRejectParcel(pid);
  assert.equal(appState().parcels.find(p => p.id === pid).status, 'pending', 'empty reason blocks the rejection');
  el('pr-' + pid).value = 'محتويات غير معلنة ومشبوهة';
  A.confirmRejectParcel(pid);
  const rp = appState().parcels.find(p => p.id === pid);
  assert.equal(rp.status, 'rejected_suspicious');
  assert.equal(rp.rejectReason, 'محتويات غير معلنة ومشبوهة');
  assert.ok(notifsOf('u-pass1').some(n => n.text.includes('أمانة مشبوهة') && n.text.includes('محتويات غير معلنة')),
    'sender notified in-app with the reason');
  assert.ok(appState().audit.some(a => a.action.includes('أمانة مشبوهة')), 'rejection audit-logged');
  A.logout();
  login('passenger@barq.jo', 'pass123');
  A.setTab('parcels');
  assert.ok(html().includes('مرفوضة — أمانة مشبوهة') && html().includes('سبب الرفض'), 'sender sees the rejection + reason');
  // admin path: a fresh parcel rejected from the admin panel
  A.submitParcel({ preventDefault() {}, target: parcelFields({ description: { value: 'طرد فحص إداري' } }) });
  const pa = appState().parcels[0];
  A.logout();
  login('admin@barq.jo', 'admin123');
  A.setAdminTab('parcels');
  assert.ok(html().includes(`A.rejectParcel('${pa.id}')`), 'admin can reject from the parcels panel');
  A.rejectParcel(pa.id);
  el('pr-' + pa.id).value = 'اشتباه بمواد ممنوعة';
  A.confirmRejectParcel(pa.id);
  assert.equal(appState().parcels.find(p => p.id === pa.id).status, 'rejected_suspicious', 'admin rejection applied');
  A.logout();
});

/* ---------- P3) Driver photo + document uploads ---------- */
test('P3: driver application stores personal photo + document scans; admin reviews thumbnails', () => {
  login('pass2@barq.jo', 'pass123'); // u-pass2 — no driver profile yet
  assert.equal(A.attachDriverDoc('photo', 'data:image/png;base64,UEhPVE8='), true);
  assert.equal(A.attachDriverDoc('license', 'data:image/jpeg;base64,TElDRU5DRQ=='), true);
  assert.equal(A.attachDriverDoc('insurance', 'data:image/jpeg;base64,SU5TVVJBTkNF'), true);
  assert.equal(A.attachDriverDoc('bogus', 'data:image/png;base64,WA=='), false, 'unknown document kind rejected');
  assert.equal(A.attachDriverDoc('photo', 'not-a-data-url'), false, 'non-image rejected — earlier photo kept');
  A.applyDriver({ preventDefault() {}, target: {
    baseCenterId: { value: 'zarqa' }, idNumber: { value: '9905551234' }, licenseNo: { value: 'L-55' },
    licenseExpiry: { value: '2027-06-01' }, vehicleLicenseExpiry: { value: '2027-06-01' },
    make: { value: 'تويوتا كامري' }, plate: { value: '30-55555' }, year: { value: '2021' }, capacity: { value: '4' } } });
  const d = user('u-pass2').driver;
  assert.equal(d.photo, 'data:image/png;base64,UEhPVE8=', 'personal photo stored on the driver profile');
  assert.equal(d.docs.images.license, 'data:image/jpeg;base64,TElDRU5DRQ==', 'driving-license scan stored');
  assert.equal(d.docs.images.insurance, 'data:image/jpeg;base64,SU5TVVJBTkNF', 'insurance scan stored');
  assert.equal(d.docs.images.vehicleLicense, '', 'missing scan stays empty');
  A.logout();
  login('admin@barq.jo', 'admin123');
  A.setAdminTab('approvals');
  assert.ok(html().includes('data:image/png;base64,UEhPVE8='), 'admin sees the personal-photo thumbnail');
  assert.ok(html().includes('data:image/jpeg;base64,TElDRU5DRQ=='), 'admin sees the license thumbnail');
  A.logout();
});
