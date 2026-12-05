/* BARQ v32 — Foundation Stage-0 P0 patches (audit findings A5/A7/C1-C6/
   D4-D7/D14/F2-F4/F6). Feature freeze: these tests pin ONLY the audited
   fixes:
   1) Role guards INSIDE the admin handlers (approveDriver, extendSub,
      confirmCliqPayment, adminCancelBooking, resolveComplaint,
      resetDemo) — a non-admin calling them changes nothing, and a
      declarer can never confirm his own payment.
   2) completeBooking/cancelBooking actor + ownership + status gates:
      only the assigned driver (or admin) completes, never the booking's
      own passenger; only the owner (or admin) cancels, only from a live
      status; admin-cancel releases the trip's seats.
   3) Commission accrues PER SEAT and is idempotent — completing the same
      booking twice never double-accrues commission or points.
   4) An UNCONFIRMED dues declaration does not reduce the owed balance;
      the admin REJECT path returns the amount to owed and notifies.
   5) renewSub is a DECLARATION — the subscription is applied only when
      the admin confirms the payment (and extends from max(end, today)).
   6) Stored-XSS sinks: imgSrc allowlist for photo src attributes,
      esc() on rendered names, and the location sheet picks by INDEX
      (no user-controlled string inside an inline onclick).
   Harness mirrors tests/v31-security-ux.test.js. */
process.env.TZ = 'Asia/Amman';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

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
seedState.trips.forEach(t => { if (t.status === 'open') t.datetime = '2027-06-01T08:00'; }); // seed trips sit on 2026-12-05 morning — keep them bookable whenever the suite runs
global.localStorage.setItem('barq_state_v1', JSON.stringify(seedState));
require('../js/app.js');
globalThis.BARQ_CONFIG = { GOOGLE_MAPS_API_KEY: '', SUPABASE_URL: '', SUPABASE_ANON_KEY: '' };

const A = globalThis.A;
const appState = () => JSON.parse(global.localStorage.getItem('barq_state_v1'));
const html = () => el('app').innerHTML;
const userOf = id => appState().users.find(u => u.id === id);
const bookingOf = id => appState().bookings.find(b => b.id === id);
const tripOf = id => appState().trips.find(t => t.id === id);
function login(identifier, password) {
  A.login({ preventDefault() {}, target: { identifier: { value: identifier }, password: { value: password } } });
}
const appSrc = fs.readFileSync(path.join(__dirname, '..', 'js', 'app.js'), 'utf8');
/* owed balance straight from state, mirroring driverDuesOwed (v32):
   commissions minus CONFIRMED driver->platform dues payments only. */
function owedOf(driverId) {
  const s = appState();
  const comm = s.commissions.filter(c => c.driverId === driverId).reduce((a, c) => a + c.amount, 0);
  const conf = s.payments.filter(p => p.kind === 'dues' && p.refId === driverId && p.direction === 'driver_to_platform' && p.status === 'confirmed').reduce((a, p) => a + p.amount, 0);
  return Math.round((comm - conf) * 100) / 100;
}

/* ---------- P1) role guards inside the handlers (A5/D4/D7) ---------- */
test('P1: a passenger cannot drive any admin handler', () => {
  login('passenger@barq.jo', 'pass123');
  const subEndBefore = userOf('u-driver2').driver.subscription.end;
  A.approveDriver('u-driver4', true);
  assert.equal(userOf('u-driver4').driver.verification, 'pending', 'approveDriver refused for a passenger');
  A.extendSub('u-driver2');
  assert.equal(userOf('u-driver2').driver.subscription.end, subEndBefore, 'extendSub refused for a passenger');
  A.resolveComplaint('cmp1');
  assert.equal(appState().complaints.find(c => c.id === 'cmp1').status, 'open', 'resolveComplaint refused for a passenger');
  A.adminCancelBooking('b2');
  assert.equal(bookingOf('b2').status, 'accepted', 'adminCancelBooking refused for a passenger');
  const usersBefore = appState().users.length;
  A.resetDemo(); A.resetDemo();
  assert.equal(appState().users.length, usersBefore, 'resetDemo refused for a passenger (state intact after two clicks)');
  assert.equal(bookingOf('b2').status, 'accepted', 'resetDemo did not wipe the state');
  A.logout();
});

test('P2: staff is refused admin-only handlers but CAN resolve complaints (audit matrix)', () => {
  login('staff@barq.jo', 'staff123');
  A.approveDriver('u-driver4', true);
  assert.equal(userOf('u-driver4').driver.verification, 'pending', 'approveDriver is admin-only (staff refused)');
  A.adminCancelBooking('b2');
  assert.equal(bookingOf('b2').status, 'accepted', 'adminCancelBooking is admin-only (staff refused)');
  A.resolveComplaint('cmp1');
  assert.equal(appState().complaints.find(c => c.id === 'cmp1').status, 'resolved', 'staff may resolve complaints');
  A.logout();
  login('admin@barq.jo', 'admin123');
  A.approveDriver('u-driver4', true);
  assert.equal(userOf('u-driver4').driver.verification, 'approved', 'the admin CAN approve the same driver');
  A.logout();
});

/* ---------- P3) completeBooking actor/status gates + per-seat + idempotency (C1/C3/C4/D6) ---------- */
test('P3: only the assigned driver completes; per-seat commission; no double accrual', () => {
  // b2: accepted, seats 2, passenger u-pass2, driver u-driver1
  const pointsBefore = userOf('u-pass2').pointsBalance || 0;
  login('passenger@barq.jo', 'pass123'); // u-pass1 — not the owner, not the driver
  A.completeBooking('b2');
  assert.equal(bookingOf('b2').status, 'accepted', 'an unrelated passenger cannot complete the booking');
  A.logout();
  login('pass2@barq.jo', 'pass123'); // u-pass2 — the booking's OWN passenger
  A.completeBooking('b2');
  assert.equal(bookingOf('b2').status, 'accepted', 'the owner cannot complete his own trip (no self-minted commission/points)');
  assert.ok(!appState().commissions.some(c => c.refId === 'b2'), 'no commission row was minted');
  A.logout();
  login('driver2@barq.jo', 'driver123'); // a driver, but not the assigned one
  A.completeBooking('b2');
  assert.equal(bookingOf('b2').status, 'accepted', 'a non-assigned driver cannot complete it');
  A.logout();
  login('driver@barq.jo', 'driver123'); // the assigned driver
  A.completeBooking('b2');
  assert.equal(bookingOf('b2').status, 'completed', 'the assigned driver completes it');
  const rows = appState().commissions.filter(c => c.kind === 'passenger' && c.refId === 'b2');
  assert.equal(rows.length, 1, 'exactly one commission row');
  assert.equal(rows[0].amount, 1, 'per-SEAT commission: 2 seats x 0.50 = 1.00 (C3)');
  const pointsAfter = userOf('u-pass2').pointsBalance || 0;
  assert.equal(pointsAfter, pointsBefore + 1, 'the passenger earned exactly one trip point');
  A.completeBooking('b2'); // second completion attempt
  assert.equal(appState().commissions.filter(c => c.refId === 'b2').length, 1, 'C4: re-completion adds no second commission');
  assert.equal(userOf('u-pass2').pointsBalance || 0, pointsAfter, 'C4: re-completion adds no second point');
  A.logout();
  login('pass2@barq.jo', 'pass123');
  A.cancelBooking('b2'); // cancelling a COMPLETED booking must be refused
  assert.equal(bookingOf('b2').status, 'completed', 'a completed booking cannot be cancelled away (C2)');
  assert.equal(appState().commissions.filter(c => c.refId === 'b2').length, 1, 'its commission survives the cancel attempt');
  A.logout();
});

/* ---------- P4) cancelBooking ownership + no resurrection (C2/D5) ---------- */
test('P4: only the owner cancels; a cancelled booking can never be completed', () => {
  // b3: accepted, seats 1, on trip t1 (bookedSeats 1), passenger u-pass1, driver u-driver1
  login('pass2@barq.jo', 'pass123');
  A.cancelBooking('b3');
  assert.equal(bookingOf('b3').status, 'accepted', 'a non-owner cannot cancel someone else\u2019s booking');
  A.logout();
  login('passenger@barq.jo', 'pass123');
  A.cancelBooking('b3');
  assert.equal(bookingOf('b3').status, 'cancelled', 'the owner cancels his booking');
  assert.equal(tripOf('t1').bookedSeats, 0, 'the seat went back to the trip');
  assert.equal(tripOf('t1').availableSeats, 4, 'available seats restored');
  A.logout();
  login('driver@barq.jo', 'driver123');
  A.completeBooking('b3');
  assert.equal(bookingOf('b3').status, 'cancelled', 'a cancelled booking is never resurrected into completed');
  assert.ok(!appState().commissions.some(c => c.refId === 'b3'), 'no commission for the cancelled booking');
  A.logout();
});

/* ---------- P5) adminCancelBooking releases seats (C2) ---------- */
test('P5: admin-cancel of a trip booking releases its seats', () => {
  login('passenger@barq.jo', 'pass123');
  el('ts-t2').value = '2';
  A.bookTrip('t2'); // driver2's open trip, 4 free seats
  A.confirmTripBooking('t2');
  const mine = appState().bookings.find(b => b.tripId === 't2' && b.passengerId === 'u-pass1');
  assert.ok(mine, 'the trip booking was created');
  assert.equal(tripOf('t2').bookedSeats, 2, 'two seats are held');
  A.logout();
  login('admin@barq.jo', 'admin123');
  A.adminCancelBooking(mine.id);
  assert.equal(bookingOf(mine.id).status, 'cancelled', 'the admin cancelled it');
  assert.equal(tripOf('t2').bookedSeats, 0, 'admin-cancel released the held seats (pre-v32 leak)');
  assert.equal(tripOf('t2').availableSeats, 4, 'all seats available again');
  A.adminCancelBooking('no-such-id'); // A15 null guard: must not throw
  A.logout();
});

/* ---------- P6) dues: pending declaration settles nothing; reject path (C6/F4) ---------- */
test('P6: unconfirmed dues declarations do not reduce owed; reject restores declarable', () => {
  const owed0 = owedOf('u-driver1');
  assert.ok(owed0 > 0, 'driver1 starts with an owed balance');
  login('driver@barq.jo', 'driver123');
  A.setTab('dues');
  el('dues-amount').value = '0.50';
  A.declareDuesPaid();
  const decl1 = appState().payments.find(p => p.kind === 'dues' && p.refId === 'u-driver1' && p.status === 'pending_admin_confirmation');
  assert.ok(decl1, 'the declaration is recorded as pending');
  assert.equal(owedOf('u-driver1'), owed0, 'C6: the pending declaration did NOT reduce the owed balance');
  el('dues-amount').value = String(owed0); // more than what remains declarable
  const countBefore = appState().payments.filter(p => p.kind === 'dues').length;
  A.declareDuesPaid();
  assert.equal(appState().payments.filter(p => p.kind === 'dues').length, countBefore, 'over-declaring beyond the declarable remainder is refused');
  // the declarer can never confirm his own declaration
  A.confirmCliqPayment(decl1.id);
  assert.equal(appState().payments.find(p => p.id === decl1.id).status, 'pending_admin_confirmation', 'self-confirmation refused');
  A.logout();
  login('staff@barq.jo', 'staff123');
  A.confirmCliqPayment(decl1.id);
  assert.equal(appState().payments.find(p => p.id === decl1.id).status, 'pending_admin_confirmation', 'staff cannot confirm platform payments either');
  A.logout();
  login('admin@barq.jo', 'admin123');
  A.rejectCliqPayment(decl1.id);
  assert.equal(appState().payments.find(p => p.id === decl1.id).status, 'rejected', 'the admin REJECT path marks the declaration rejected');
  assert.equal(owedOf('u-driver1'), owed0, 'after rejection the amount is still fully owed');
  const notif = (appState().notifications || []).some(n => n.userId === 'u-driver1' && n.text.includes('رفضت إدارة برق'));
  assert.ok(notif, 'the driver was notified of the rejection');
  A.setAdminTab('payments');
  assert.ok(html().includes('مرفوض من الإدارة'), 'the admin payments view shows the rejected state');
  A.logout();
  // a fresh declaration for the full amount, confirmed this time, settles it
  login('driver@barq.jo', 'driver123');
  A.setTab('dues');
  el('dues-amount').value = String(owed0);
  A.declareDuesPaid();
  const decl2 = appState().payments.filter(p => p.kind === 'dues' && p.refId === 'u-driver1' && p.status === 'pending_admin_confirmation').pop();
  assert.ok(decl2, 'a new declaration is possible after the rejection freed the amount');
  assert.equal(owedOf('u-driver1'), owed0, 'still owed until confirmation');
  A.logout();
  login('admin@barq.jo', 'admin123');
  A.confirmCliqPayment(decl2.id);
  assert.equal(owedOf('u-driver1'), 0, 'only the admin confirmation settles the balance');
  A.logout();
});

/* ---------- P7) renewSub is a declaration (F2/D14) ---------- */
test('P7: renewSub declares; only admin confirmation applies the month (extending, never shortening)', () => {
  const endBefore = userOf('u-driver2').driver.subscription.end; // 2027-12-31 (harness)
  login('driver2@barq.jo', 'driver123');
  const receivedBefore = appState().payments.filter(p => p.kind === 'subscription' && p.refId === 'u-driver2' && p.status === 'received').length;
  A.renewSub();
  assert.equal(userOf('u-driver2').driver.subscription.end, endBefore, 'F2: renewal alone does NOT touch the subscription');
  assert.equal(appState().payments.filter(p => p.kind === 'subscription' && p.refId === 'u-driver2' && p.status === 'received').length, receivedBefore, 'no payment was recorded as received');
  const decl = appState().payments.find(p => p.kind === 'subscription' && p.refId === 'u-driver2' && p.status === 'pending_admin_confirmation');
  assert.ok(decl, 'a pending subscription declaration exists');
  assert.equal(decl.amount, 10, 'the declaration is for the configured subscription price');
  A.renewSub(); // second declaration while one is pending
  assert.equal(appState().payments.filter(p => p.kind === 'subscription' && p.refId === 'u-driver2' && p.status === 'pending_admin_confirmation').length, 1, 'only one pending declaration at a time');
  A.logout();
  login('admin@barq.jo', 'admin123');
  A.confirmCliqPayment(decl.id);
  assert.equal(appState().payments.find(p => p.id === decl.id).status, 'confirmed', 'the admin confirmed the declaration');
  const endAfter = userOf('u-driver2').driver.subscription.end;
  assert.ok(endAfter > endBefore, 'confirmation extended the subscription');
  assert.equal(endAfter, '2028-01-31', 'extended one month FROM the current end (2027-12-31), not from today (C5)');
  assert.equal(userOf('u-driver2').driver.subscription.status, 'active', 'the subscription is active');
  A.logout();
});

/* ---------- P8) stored-XSS hardening (A7) ---------- */
test('P8: image URLs pass an allowlist; names are escaped; the sheet picks by index', () => {
  // imgSrc: the helper exists, is used by every photo renderer, and its
  // allowlist admits only data:image/*;base64 and clean http(s) URLs.
  assert.ok(appSrc.includes('function imgSrc(url)'), 'the imgSrc helper exists');
  assert.ok(appSrc.includes("data:image\\/(png|jpe?g|gif|webp);base64,"), 'data-image URLs are allowlisted by type');
  assert.ok(appSrc.includes("const src = p && p.photo ? imgSrc(p.photo) : '';"), 'parcelThumb renders photo srcs through imgSrc');
  assert.ok(appSrc.includes('src="${imgSrc(u.photo)}"'), 'profile avatars render through imgSrc');
  assert.ok(appSrc.includes('src="${imgSrc(dv.photo)}"'), 'driver avatars render through imgSrc');
  for (const raw of ['src="${p.photo}"', 'src="${u.photo}"', 'src="${dv.photo}"', 'src="${esc(p.photo)}"']) {
    assert.ok(!appSrc.includes(raw), 'no raw photo src attribute remains: ' + raw);
  }
  // names: the render sinks the audit named now escape
  for (const frag of ['esc(centerName(t.fromId))', 'esc(centerName(b.fromId))', 'esc(PARCEL_SIZE_AR[p.size]||p.size)']) {
    assert.ok(appSrc.includes(frag), 'escaped sink present: ' + frag);
  }
  // the location sheet: inline handlers carry an INDEX, never a raw name
  assert.ok(appSrc.includes('onclick="A.sheetPickIdx(${i})"'), 'sheet list items pick by index');
  assert.ok(appSrc.includes('onclick="A.sheetRecentIdx(${i})"'), 'sheet recents pick by index');
  assert.ok(!appSrc.includes("sheetPick('${"), 'no name string is interpolated into a sheet onclick anymore');
  // functional: picking by index behaves exactly like picking the name
  login('passenger@barq.jo', 'pass123');
  A.openSheet('pickup');
  A.sheetCrumb('Gov');
  const h = html();
  assert.ok(h.includes('A.sheetPickIdx(0)'), 'the rendered sheet uses index picks');
  A.sheetPickIdx(0); // first governorate in cascade order
  assert.ok(html().includes('اختر اللواء'), 'the cascade advanced to the liwa step');
  A.logout();
});

/* ---------- P9) version pins ---------- */
test('P9: v32 stamps', () => {
  const sw = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
  assert.ok(sw.includes("const CACHE = 'barq-v32';"), 'service-worker cache is barq-v32');
  const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(index.includes('برق — الإصدار 32 (تجريبي)'), 'footer stamp is الإصدار 32');
});
