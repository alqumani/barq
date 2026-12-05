/* BARQ v28 — booking confirmation screen, back buttons, stepper fix, admin
   header cleanup, admin-granted free month, warnings + suspension, reports.
   Owner orders 2026-12-05 (from his Uber/Careem screenshots + his own
   حجوزاتي screenshot):
   Z1) published-trip seat booking opens the full-screen «أكّد التفاصيل»
       screen (fare breakdown + driver card + كاش default) and confirming
       creates the IDENTICAL booking record the old inline confirm created.
   Z2) a new request routes results → confirmation screen (exact locality
       names + full path on the sheet, fare from the locality distance);
       confirming runs the same submitBook contract (CliQ choice honoured).
       With a Maps key the screen renders the route slot with the two
       CENTRES' coordinates (geo data has NO locality coordinates — the
       fallback the owner specified), the app wires it to createRouteMap,
       and OSRM geometry replaces the straight line.
   Z3) the circular back button is present on the listed sub-screens and
       A.goBack steps the v25 history stack; on the location sheet it
       closes the sheet.
   Z4) stepper CSS: the track is anchored so it cannot overflow the card.
   Z5) the admin shell header carries NO role caption any more.
   Z6) approval grants NO free month (subscription stays due); the admin
       «🎁 منح شهر مجاني» action sets a 30-day adminGrant period, records a
       «منحة إدارة» ledger entry the driver sees in مستحقاتي, is
       repeatable, and is admin-only. Seed founder periods stay untouched.
   Z7) warnings: inline reason dialog (reason mandatory), count + badges,
       the 3rd warning only HIGHLIGHTS the row («وصل للحد — بانتظار قرارك»)
       — NO automatic suspension; explicit suspension blocks booking /
       publishing / claiming, a suspended driver's trips refuse bookings,
       and reactivation restores everything.
   Z8) deletion: two-step, admin-only, hard-removes the account while the
       historical records stay attributed by name snapshot.
   Z9) reports: presets (اليوم/الأسبوع/الشهر) + custom من–إلى + per-driver
       filters compute correct totals incl. parcels and subscriptions.
   Z10) export builders: the CSV carries a UTF-8 BOM + the report header
       (title/period/generated-at); the PDF builder returns a real PDF blob
       whose drawn pages carry the same header.
   Harness mirrors tests/v27-parcel-intake.test.js + a fake canvas (for the
   drawn-PDF builder) + a fake google.maps (for the route-map wiring). */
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
/* Fake canvas: the 2d context records every fillText so the PDF test can
   prove the report header is actually drawn on the pages. */
const drawnTexts = [];
const fakeCtx = {
  fillStyle: '', strokeStyle: '', font: '', textAlign: '', direction: '', lineWidth: 1,
  fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
  fillText(t) { drawnTexts.push(String(t)); },
  measureText(t) { return { width: String(t).length * 10 }; }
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
/* OSRM stub: the route-geometry endpoint answers a 3-point geojson route;
   everything else is offline. */
const OSRM_ROUTE = { code: 'Ok', routes: [{ distance: 105000, geometry: { coordinates: [[36.2080, 32.3436], [35.9900, 32.1500], [35.9106, 31.9539]] } }] };
global.fetch = url => String(url).includes('router.project-osrm.org')
  ? Promise.resolve({ ok: true, json: () => Promise.resolve(OSRM_ROUTE) })
  : Promise.reject(new Error('offline in tests'));
/* Fake google.maps (route-map wiring) */
const polylines = [];
class FakeMap { constructor(elm, opts) { this.el = elm; this.opts = opts; } setCenter() {} fitBounds() {} }
class FakeMarker { constructor(opts) { this.opts = opts; } setPosition() {} addListener() {} }
class FakePolyline { constructor(opts) { this.opts = opts; polylines.push(this); } setMap() {} }
class FakeBounds { extend() {} }
global.google = { maps: { Map: FakeMap, Marker: FakeMarker, Polyline: FakePolyline, LatLngBounds: FakeBounds } };

require('../js/pricing.js');
require('../js/dispatch.js');
require('../js/analytics.js');
require('../js/seed.js');
require('../js/geo-data.js');
require('../js/maps.js');
// Pre-seed with subscriptions pushed far into the future (seed subs end Dec 2026).
const seedState = globalThis.BARQ_seedState();
seedState.users.forEach(u => { if (u.driver && u.driver.subscription) u.driver.subscription.end = '2027-12-31'; });
global.localStorage.setItem('barq_state_v1', JSON.stringify(seedState));
require('../js/app.js');
// Maps key OFF by default in this suite; individual tests flip it live
// (maps.js reads BARQ_CONFIG at call time; the app sync stays off because
// BARQ_CONFIG did not exist when app.js captured it).
globalThis.BARQ_CONFIG = { GOOGLE_MAPS_API_KEY: '' };

const A = globalThis.A;
const MAPS = globalThis.BARQ_MAPS;
const appState = () => JSON.parse(global.localStorage.getItem('barq_state_v1'));
const html = () => el('app').innerHTML;
const userOf = id => appState().users.find(u => u.id === id);
const notifsOf = uid => appState().notifications.filter(n => n.userId === uid);
const tick = (ms) => new Promise(r => setTimeout(r, ms || 30));
function login(identifier, password) {
  A.login({ preventDefault() {}, target: { identifier: { value: identifier }, password: { value: password } } });
}
function setEl(id, v) { el(id).value = v; }
const MUGHEER = { gov: 'محافظة المفرق', liwa: 'لواء البادية الشمالية الغربية', area: 'قضاء سما السرحان', locality: 'مغير السرحان' };
function driveSheetPickup(p) {
  A.openSheet('pickup');
  A.sheetCrumb('Gov');
  A.sheetPickName(p.gov); A.sheetPickName(p.liwa); A.sheetPickName(p.area); A.sheetPickName(p.locality);
  el('bk-gov-p').value = p.gov; el('bk-liwa-p').value = p.liwa;
  el('bk-area-p').value = p.area; el('bk-loc-p').value = p.locality;
  A.sheetConfirm();
}
function bookStub(over) {
  return Object.assign({
    fromId: { value: 'mafraq' }, toId: { value: 'amman' },
    pickupZoneId: { value: 'z-mafraq-base' }, dropoffZoneId: { value: 'z-amman-base' },
    pickupAddress: { value: '' }, datetime: { value: '2026-12-07T09:00' },
    seats: { value: '1' }, paymentMethod: { value: 'cash' }
  }, over || {});
}

/* ---------- Z1) Confirmation screen for a published trip ---------- */
test('Z1: trip seat booking opens «أكّد التفاصيل» (fare + driver card + كاش default); confirming creates the identical record', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('trips');
  setEl('ts-t2', '2');
  A.bookTrip('t2'); // amman→irbid, driver2 محمد الخالدي, 5/seat
  const h = html();
  assert.ok(h.includes('أكّد التفاصيل'), 'confirmation screen title');
  assert.ok(h.includes('تأكيد حجز المقعد'), 'trip primary button wording');
  assert.ok(h.includes('محمد الخالدي'), 'driver card shows the captain name');
  assert.ok(h.includes('★ 4.5'), 'driver card shows the rating');
  assert.ok(h.includes('كيا سيراتو') && h.includes('18-54321'), 'driver card shows vehicle + plate');
  assert.ok(h.includes('الأجرة الأساسية') && h.includes('الإجمالي: 10 د.أ'), 'fare breakdown with the total largest (2 x 5)');
  assert.ok(h.includes('نقداً للسائق') && h.includes('CliQ للسائق'), 'payment chips present (كاش default)');
  assert.ok(h.includes('class="back-btn map-back"') && h.includes('A.goBack()'), 'circular floating back button at the map top-right');
  assert.ok(h.includes('confirm-map-plain'), 'no Maps key in this suite -> the plain header area carries the route');
  const t2Before = appState().trips.find(t => t.id === 't2');
  A.confirmTripBooking('t2');
  const st = appState();
  const bk = st.bookings.find(b => b.tripId === 't2' && b.passengerId === 'u-pass1');
  assert.ok(bk, 'booking created');
  assert.deepEqual(Object.keys(bk).sort(),
    ['datetime', 'driverId', 'dropoffZoneId', 'fromId', 'id', 'passengerId', 'passengerName', 'passengerPhone', 'paymentMethod', 'pickupAddress', 'pickupType', 'pickupZoneId', 'price_snapshot', 'seats', 'status', 'toId', 'tripId', 'triedDriverIds'].sort(),
    'the record shape is IDENTICAL to the pre-v28 inline confirm (cash default)');
  assert.equal(bk.seats, 2); assert.equal(bk.status, 'accepted');
  assert.equal(bk.paymentMethod, 'cash'); assert.equal(bk.price_snapshot.total, 10);
  const t2 = st.trips.find(t => t.id === 't2');
  assert.equal(t2.bookedSeats, t2Before.bookedSeats + 2);
  assert.equal(t2.availableSeats, t2Before.availableSeats - 2);
  assert.equal(st.payments.filter(p => p.kind === 'booking' && p.refId === bk.id).length, 0, 'cash trip booking creates no payment record (as before)');
  A.logout();
});

/* ---------- Z2) Confirmation screen for a new request + route map ---------- */
test('Z2: request confirmation screen shows exact locality names; confirming runs the submit contract; route map uses centre coordinates', async () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  setEl('bk-from', 'mafraq'); setEl('bk-to', 'amman'); setEl('bk-dt', '2026-12-06T08:00');
  driveSheetPickup(MUGHEER); // المفرق ← … ← مغير السرحان (13 km -> 6 د.أ)
  A.bookSearch();
  assert.ok(html().includes('نتائج البحث'), 'results view first');
  A.openConfirmRequest();
  let h = html();
  assert.ok(h.includes('أكّد التفاصيل'), 'confirmation screen opens from results «تأكيد الطلب»');
  assert.ok(h.includes('مغير السرحان'), 'sheet shows the exact chosen locality name');
  assert.ok(h.includes('محافظة المفرق') && h.includes('قضاء سما السرحان'), 'sheet shows the full locality path');
  assert.ok(h.includes('الإجمالي: 6 د.أ'), 'fare from the locality division distance (13 km -> +1)');
  assert.ok(h.includes('A.confirmExecute()'), 'primary button runs the request executor');
  assert.ok(!h.includes('data-kind="route"'), 'no Maps key -> no route slot');
  A.confirmPay('cliq');
  A.confirmExecute();
  const bk = appState().bookings.find(b => b.passengerId === 'u-pass1' && b.pickupLocality === 'مغير السرحان');
  assert.ok(bk, 'booking created through the same submitBook contract');
  assert.equal(bk.price_snapshot.total, 6);
  assert.equal(bk.paymentMethod, 'cliq', 'the sheet payment choice is honoured');
  assert.equal(bk.paymentStatus, 'pending_driver_confirmation');
  assert.equal(appState().payments.filter(p => p.kind === 'booking' && p.refId === bk.id).length, 1, 'exactly one CliQ payment record');

  /* Maps ON: the slot carries the two CENTRES' coordinates — the geo data
     has no locality coordinates, so the centre is the documented fallback. */
  globalThis.BARQ_CONFIG.GOOGLE_MAPS_API_KEY = 'TEST_KEY';
  A.openConfirmRequest();
  h = html();
  assert.ok(h.includes('data-kind="route"'), 'route slot rendered with a Maps key');
  assert.ok(h.includes('data-from-lat="32.3436"') && h.includes('data-from-lng="36.208"'), 'origin = Mafraq centre coordinates (36.2080 in the seed data)');
  assert.ok(h.includes('data-to-lat="31.9539"') && h.includes('data-to-lng="35.9106"'), 'destination = Amman centre coordinates');
  /* The app-side wiring: a fabricated slot is initialised by render()'s map
     bootstrap — straight line first, OSRM geometry when it lands. */
  const fakeSlot = { _attrs: { 'data-kind': 'route', 'data-from-lat': '32.3436', 'data-from-lng': '36.2080', 'data-to-lat': '31.9539', 'data-to-lng': '35.9106' },
    style: {}, getAttribute(k) { return this._attrs[k] ?? null; }, setAttribute() {} };
  slotRegistry = [fakeSlot];
  polylines.length = 0;
  A.setTab('confirm');
  await tick(40);
  assert.ok(polylines.length >= 1, 'createRouteMap drew the straight centre-to-centre line');
  assert.equal(polylines[0].opts.path.length, 2, 'straight line has the two endpoints');
  assert.ok(polylines.some(p => p.opts.path.length === 3), 'OSRM geometry replaced the straight line');
  const route = await MAPS.osrmRoute({ lat: 32.3436, lng: 36.2080 }, { lat: 31.9539, lng: 35.9106 });
  assert.equal(route.geometry[0].lat, 32.3436); assert.equal(route.geometry[0].lng, 36.2080);
  assert.equal(route.distanceKm, 105, 'OSRM route distance parsed (105.0 km)');
  slotRegistry = [];
  globalThis.BARQ_CONFIG.GOOGLE_MAPS_API_KEY = '';
  A.logout();
});

/* ---------- Z3) Back buttons ---------- */
test('Z3: circular back button on the listed sub-screens; goBack steps history; the sheet closes in place', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  A.bookSearch();
  assert.ok(html().includes('class="back-btn"') && html().includes('A.goBack()'), 'back button on the results view');
  A.setTab('chat');
  assert.ok(html().includes('class="back-btn"'), 'back button on chat booking');
  A.setTab('profile');
  assert.ok(html().includes('class="back-btn"'), 'back button on profile');
  A.setTab('favorites');
  assert.ok(html().includes('class="back-btn"'), 'back button on favourites');
  A.setTab('parcels');
  assert.ok(html().includes('class="back-btn"'), 'back button on the parcels form');
  A.openSheet('pickup');
  assert.ok(html().includes('sheet-overlay') && html().includes('class="back-btn"'), 'back button inside the location sheet');
  A.goBack();
  assert.ok(!html().includes('sheet-overlay'), 'goBack closes the sheet in place');
  A.logout();
  login('driver@barq.jo', 'driver123');
  A.setTab('dues');
  assert.ok(html().includes('class="back-btn"'), 'back button on driver dues');
  A.setTab('driverprofile');
  assert.ok(html().includes('class="back-btn"'), 'back button on driver profile');
  A.setTab('mytrips');
  assert.ok(html().includes('class="back-btn"'), 'back button on driver trips');
  A.logout();
  /* Behaviour: the button steps the v25 view stack */
  login('passenger@barq.jo', 'pass123');
  A.setTab('trips');
  assert.ok(globalThis.BARQ_NAV.stack().length >= 2, 'navigation stacked home -> trips');
  A.goBack();
  assert.ok(html().includes('ابحث عن رحلات'), 'goBack returned to the previous view (home)');
  A.logout();
});

/* ---------- Z4) Stepper CSS constraint ---------- */
test('Z4: stepper track is anchored inside the card (RTL-correct, no overflow)', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'css', 'style.css'), 'utf8');
  const before = css.match(/\.steps li::before\{[^}]*\}/)[0];
  assert.ok(before.includes('left:50%'), 'segment anchored left:50% (toward the previous step in RTL)');
  assert.ok(!before.includes('right:50%'), 'the overflowing right:50% anchor is gone');
  assert.ok(/\.steps\{[^}]*max-width:100%/.test(css), 'the stepper is constrained to the card inner width');
  assert.ok(/\.steps li\{[^}]*min-width:0/.test(css), 'steps can shrink evenly instead of overflowing');
});

/* ---------- Z5) Admin header cleanup ---------- */
test('Z5: admin shell header has no role caption', () => {
  login('admin@barq.jo', 'admin123');
  let h = html();
  assert.ok(h.includes('لوحة تحكم BARQ'), 'dashboard title renders');
  assert.ok(!h.includes('مدير نظام (صلاحيات كاملة)'), '«مدير نظام — صلاحيات كاملة» caption removed');
  assert.ok(!h.includes('موظف (صلاحيات محدودة: لا تعديل أسعار)'), 'staff caption removed too');
  A.logout();
  login('staff@barq.jo', 'staff123');
  h = html();
  assert.ok(!h.includes('مدير نظام (صلاحيات كاملة)') && !h.includes('موظف (صلاحيات محدودة: لا تعديل أسعار)'), 'no caption for staff either');
  A.logout();
});

/* ---------- Z9) Reports: filters + totals (run before state-changing suites) ---------- */
test('Z9: report filters (presets + custom range + per-driver) compute correct totals incl. parcels + subscriptions', () => {
  login('admin@barq.jo', 'admin123');
  A.setAdminTab('revenue');
  let h = html();
  assert.ok(h.includes('بَرق | BARQ — تقرير الرحلات والإيرادات'), 'report header with brand + title');
  assert.ok(h.includes('أُنشئ بتاريخ:'), 'report header carries the generation date+time');
  assert.ok(h.includes('A.exportReportPdf()') && h.includes('A.exportReportExcel()'), 'export buttons present');
  assert.ok(h.includes('الأمانات المسلّمة'), 'parcels table present');
  const X = globalThis.BARQ_EXPORT;
  let m = X.model(); // all periods, all drivers — seed world: b1 (trip) + p1 (parcel) + pay3 (subscription)
  assert.equal(m.kpis.trips, 1, 'one completed seed trip');
  assert.equal(m.kpis.parcels, 1, 'one delivered seed parcel');
  assert.equal(m.kpis.fares, 10, 'fares = 5 (trip) + 5 (parcel)');
  assert.equal(m.kpis.cash, 10); assert.equal(m.kpis.cliq, 0);
  assert.equal(m.kpis.commissions, 1, 'commissions = 0.50 trip + 0.50 parcel');
  assert.equal(m.kpis.subscriptions, 10, 'the received seed subscription counts');
  assert.ok(m.byDriver.length >= 1 && m.byDriver[0].owed !== undefined, 'per-driver summary when «الكل»');
  // custom range: 2026-12-03 only -> the parcel (delivered that day), no trip, no subscription
  A.revenueFilter('from', '2026-12-03'); A.revenueFilter('to', '2026-12-03');
  m = X.model();
  assert.equal(m.kpis.trips, 0); assert.equal(m.kpis.parcels, 1); assert.equal(m.kpis.subscriptions, 0);
  assert.ok(m.periodLabel.includes('2026-12-03'), 'custom period label carries the range');
  // custom range: November -> only the subscription
  A.revenueFilter('from', '2026-11-01'); A.revenueFilter('to', '2026-11-30');
  m = X.model();
  assert.equal(m.kpis.subscriptions, 10); assert.equal(m.kpis.trips, 0); assert.equal(m.kpis.parcels, 0);
  // per-driver: driver1 has the trip + the parcel; driver2 has neither but owns the subscription payment
  A.revenueFilter('period', 'all'); A.revenueFilter('driver', 'u-driver1');
  m = X.model();
  assert.equal(m.kpis.trips, 1); assert.equal(m.kpis.parcels, 1); assert.equal(m.kpis.subscriptions, 0);
  assert.equal(m.byDriver.length, 0, 'no per-driver summary when one driver is selected');
  A.revenueFilter('driver', 'u-driver2');
  m = X.model();
  assert.equal(m.kpis.trips, 0); assert.equal(m.kpis.parcels, 0); assert.equal(m.kpis.subscriptions, 10);
  A.revenueFilter('driver', '');
  // presets produce sane ranges
  A.revenueFilter('period', 'today');
  assert.ok(X.range().label.startsWith('اليوم'), 'today preset');
  assert.equal(X.model().kpis.trips, 0, 'no seed trip is dated today');
  A.revenueFilter('period', 'week');
  assert.ok(X.range().label.includes('هذا الأسبوع'), 'week preset');
  A.revenueFilter('period', 'month');
  assert.ok(X.range().label.includes('هذا الشهر'), 'month preset');
  assert.equal(X.model().kpis.trips, 1, 'the seed trip is in December (this month)');
  A.revenueFilter('period', 'all');
  A.logout();
});

/* ---------- Z10) Export builders ---------- */
test('Z10: CSV carries BOM + header; the drawn PDF blob carries the same header', async () => {
  login('admin@barq.jo', 'admin123');
  A.setAdminTab('revenue');
  const X = globalThis.BARQ_EXPORT;
  const m = X.model();
  const csv = X.csv(m);
  assert.equal(csv.charCodeAt(0), 0xFEFF, 'CSV starts with the UTF-8 BOM');
  assert.ok(csv.includes('بَرق | BARQ'), 'CSV header: brand');
  assert.ok(csv.includes('تقرير الرحلات والإيرادات'), 'CSV header: title');
  assert.ok(csv.includes('الفترة') && csv.includes(m.periodLabel), 'CSV header: period');
  assert.ok(csv.includes('تاريخ الإنشاء') && csv.includes(m.generatedText), 'CSV header: generated-at');
  assert.ok(csv.includes('الأمانات المسلّمة') && csv.includes('عمر النجار'), 'CSV carries the parcels table');
  assert.ok(csv.includes('ملخص الكباتن'), 'CSV carries the per-driver summary');
  drawnTexts.length = 0;
  const blob = X.pdf(m);
  assert.ok(blob, 'PDF blob produced');
  assert.equal(blob.type, 'application/pdf');
  assert.ok(blob.size > 500, 'PDF has real content');
  const buf = Buffer.from(await blob.arrayBuffer());
  assert.equal(buf.slice(0, 4).toString('latin1'), '%PDF', 'PDF magic bytes');
  assert.ok(buf.toString('latin1').includes('%%EOF'), 'PDF trailer present');
  assert.ok(drawnTexts.some(t => t.includes('بَرق | BARQ')), 'PDF pages draw the brand header');
  assert.ok(drawnTexts.some(t => t.includes('تقرير الرحلات والإيرادات')), 'PDF pages draw the report title');
  assert.ok(drawnTexts.some(t => t.includes(m.generatedText)), 'PDF pages draw the generated-at line');
  assert.ok(drawnTexts.some(t => t.includes('الفترة:')), 'PDF pages draw the period line');
  A.logout();
});

/* ---------- Z6) Free month: admin-granted only ---------- */
test('Z6: approval grants NO free month; «🎁 منح شهر مجاني» grants 30 days, visible to the driver, repeatable, admin-only', () => {
  const email = 'v28driver@barq.jo';
  A.register({ preventDefault() {}, target: { name: { value: 'سائق فحص v28' }, phone: { value: '0795554444' }, email: { value: email }, password: { value: 'v28pass' } } });
  const nu = appState().users.find(u => u.email === email);
  A.setTab('driver');
  A.applyDriver({ preventDefault() {}, target: {
    baseCenterId: { value: 'mafraq' }, make: { value: 'هيونداي إلنترا' }, plate: { value: '20-88888' },
    year: { value: '2022' }, capacity: { value: '4' }, idNumber: { value: '9901020305' },
    licenseNo: { value: 'L28' }, licenseExpiry: { value: '2028-01-01' }, vehicleLicenseExpiry: { value: '2027-06-01' } } });
  A.logout();
  login('admin@barq.jo', 'admin123');
  A.setAdminTab('approvals');
  assert.ok(html().includes('اعتماد') && !html().includes('شهر مؤسس مجاني'), 'approval button no longer promises a founding free month');
  A.approveDriver(nu.id, true);
  let d = userOf(nu.id).driver;
  assert.equal(d.verification, 'approved');
  assert.ok(!d.subscription, 'NO subscription is created at approval — it starts unpaid/due under the normal rule');
  assert.ok(notifsOf(nu.id).some(n => n.text.includes('تم اعتمادك سائقاً')), 'approval notified');
  assert.ok(!notifsOf(nu.id).some(n => n.text.includes('مجاني كمؤسس')), 'no founding-free-month promise in the notification');
  // the grant
  A.grantFreeMonth(nu.id);
  d = userOf(nu.id).driver;
  assert.ok(d.subscription && d.subscription.adminGrant === true && d.subscription.price === 0, 'grant sets an adminGrant free period');
  assert.equal((new Date(d.subscription.end) - new Date(d.subscription.start)) / 86400000, 30, 'the grant is exactly 30 days');
  const grants = appState().payments.filter(p => p.kind === 'subscription' && p.refId === nu.id && p.status === 'granted');
  assert.equal(grants.length, 1, 'a «منحة إدارة» ledger entry exists');
  assert.equal(grants[0].amount, 0, 'the grant entry is zero-amount (never collected revenue)');
  assert.ok(appState().audit.some(a => a.action.includes('منحة إدارة') && a.action.includes('سائق فحص v28')), 'grant audit-logged');
  assert.ok(notifsOf(nu.id).some(n => n.text.includes('شهراً مجانياً')), 'driver notified of the grant');
  const firstEnd = d.subscription.end;
  A.grantFreeMonth(nu.id); // repeatable: extends the active free period by 30 more days
  d = userOf(nu.id).driver;
  assert.equal((new Date(d.subscription.end) - new Date(firstEnd)) / 86400000, 30, 'a second grant extends the running period');
  A.logout();
  // the driver sees the grant in مستحقاتي
  login(email, 'v28pass');
  A.setTab('dues');
  assert.ok(html().includes('منحة إدارة'), '«منحة إدارة» visible to the driver in مستحقاتي');
  A.logout();
  // staff cannot grant
  login('staff@barq.jo', 'staff123');
  const endBefore = userOf(nu.id).driver.subscription.end;
  A.grantFreeMonth(nu.id);
  assert.equal(userOf(nu.id).driver.subscription.end, endBefore, 'staff grant attempt changes nothing');
  A.logout();
  // historical founder periods are untouched
  assert.equal(userOf('u-driver1').driver.subscription.founding, true, 'seed founding subscription stays a historical record');
});

/* ---------- Z7) Warnings + suspension ---------- */
test('Z7: warnings accumulate without auto-suspension; explicit suspension blocks actions; reactivation restores', () => {
  login('admin@barq.jo', 'admin123');
  A.setAdminTab('users');
  // warning dialog: reason is mandatory
  A.warnUser('u-pass1');
  assert.ok(html().includes('id="warn-users-u-pass1"'), 'inline warning dialog opens on the row (v30: per-table scoped input id)');
  alerts.length = 0;
  setEl('warn-users-u-pass1', '   ');
  A.confirmWarn('u-pass1');
  assert.equal((userOf('u-pass1').warnings || []).length, 0, 'an empty reason adds no warning');
  assert.ok(alerts.length >= 1, 'the rejection is explained');
  A.warnUser('u-pass1'); setEl('warn-users-u-pass1', 'تأخر متكرر عن مواعيد الاستلام'); A.confirmWarn('u-pass1');
  A.warnUser('u-pass1'); setEl('warn-users-u-pass1', 'إلغاء متكرر في آخر لحظة'); A.confirmWarn('u-pass1');
  A.warnUser('u-pass1'); setEl('warn-users-u-pass1', 'شكوى موثقة من سائق'); A.confirmWarn('u-pass1');
  const w = userOf('u-pass1').warnings;
  assert.equal(w.length, 3, 'three warnings recorded');
  assert.equal(w[0].reason, 'تأخر متكرر عن مواعيد الاستلام');
  assert.equal(w[0].byAdmin, 'مدير النظام', 'the warning carries the admin name');
  assert.ok(notifsOf('u-pass1').some(n => n.text.includes('إنذار رقم 3')), 'the user is notified per warning');
  A.setAdminTab('users');
  const uh = html();
  assert.ok(uh.includes('إنذار 1') && uh.includes('إنذار 3'), 'warning badges render with counts');
  assert.ok(uh.includes('وصل للحد — بانتظار قرارك'), 'the 3-warning row is highlighted as decision-pending');
  assert.ok(uh.includes('warn-limit'), 'the row carries the highlight class');
  assert.ok(uh.includes('العملاء'), 'the customers section exists');
  assert.equal(userOf('u-pass1').status, 'active', 'NO automatic suspension at 3 warnings — the decision is the admin\u2019s');
  A.logout();
  // still fully usable at 3 warnings
  login('passenger@barq.jo', 'pass123');
  const nb = appState().bookings.length;
  A.submitBook({ preventDefault() {}, target: bookStub() });
  assert.equal(appState().bookings.length, nb + 1, 'a 3-warning passenger can still book (no auto-suspension)');
  A.logout();
  // explicit suspension of the passenger
  login('admin@barq.jo', 'admin123');
  A.setUserStatus('u-pass1', true);
  assert.equal(userOf('u-pass1').status, 'suspended');
  assert.ok(userOf('u-pass1').suspended && userOf('u-pass1').suspended.at, 'the structured suspension record is set');
  assert.ok(notifsOf('u-pass1').some(n => n.text.includes('حسابك موقوف من الإدارة')), 'suspension notified');
  A.logout();
  login('passenger@barq.jo', 'pass123');
  assert.ok(html().includes('حسابك موقوف من الإدارة — للاستفسار تواصل مع الدعم'), 'the blocking notice uses the owner\u2019s exact wording');
  const nb2 = appState().bookings.length, np2 = appState().parcels.length;
  A.submitBook({ preventDefault() {}, target: bookStub() });
  A.submitParcel({ preventDefault() {}, target: { description: { value: 'كتب' } } });
  assert.equal(appState().bookings.length, nb2, 'suspended passenger cannot book');
  assert.equal(appState().parcels.length, np2, 'suspended passenger cannot create parcels');
  A.logout();
  // suspended DRIVER: his open trips refuse new bookings + he cannot publish/claim
  login('admin@barq.jo', 'admin123');
  A.setUserStatus('u-driver2', true);
  A.setUserStatus('u-driver3', true);
  A.setUserStatus('u-pass1', false); // reactivate the passenger for the trip attempt below
  A.logout();
  login('pass2@barq.jo', 'pass123');
  A.setTab('trips');
  assert.ok(html().includes('غير متاحة حالياً'), 'the suspended driver\u2019s trip shows as unavailable');
  setEl('ts-t2', '1');
  A.bookTrip('t2');
  assert.ok(!html().includes('أكّد التفاصيل'), 'booking a suspended driver\u2019s trip is refused before the confirmation screen');
  A.logout();
  login('driver3@barq.jo', 'driver123');
  const nt = appState().trips.length;
  A.publishTrip({ preventDefault() {}, target: { fromId: { value: 'irbid' }, toId: { value: 'amman' }, datetime: { value: '2026-12-08T08:00' }, seats: { value: '2' }, acceptsParcels: { checked: false } } });
  assert.equal(appState().trips.length, nt, 'suspended driver cannot publish trips');
  A.parcelClaim('p2');
  assert.equal(appState().parcels.find(p => p.id === 'p2').driverId, null, 'suspended driver cannot claim parcels');
  A.logout();
  // reactivation restores everything
  login('admin@barq.jo', 'admin123');
  A.setUserStatus('u-driver2', false);
  A.setUserStatus('u-driver3', false);
  assert.equal(userOf('u-driver2').suspended, null, 'reactivation clears the suspension record');
  A.logout();
  login('pass2@barq.jo', 'pass123');
  A.setTab('trips');
  setEl('ts-t2', '1');
  A.bookTrip('t2');
  assert.ok(html().includes('أكّد التفاصيل'), 'after reactivation the trip books again');
  A.cancelTripBooking('t2');
  A.logout();
});

/* ---------- Z8) Account deletion ---------- */
test('Z8: deletion is two-step and admin-only; history stays attributed by name snapshot', () => {
  login('staff@barq.jo', 'staff123');
  A.deleteUser('u-pass1'); A.deleteUser('u-pass1');
  assert.ok(userOf('u-pass1'), 'staff cannot delete accounts');
  A.logout();
  login('admin@barq.jo', 'admin123');
  A.setAdminTab('users');
  A.deleteUser('u-admin');
  assert.ok(userOf('u-admin'), 'admin accounts are protected from deletion');
  A.deleteUser('u-pass2'); // first click arms only
  assert.ok(userOf('u-pass2'), 'first click only arms the delete');
  assert.ok(html().includes('تأكيد الحذف النهائي'), 'the armed button asks for the confirming click');
  A.deleteUser('u-pass2'); // second click deletes
  assert.ok(!userOf('u-pass2'), 'the account record is hard-removed');
  const p1 = appState().parcels.find(p => p.id === 'p1');
  assert.equal(p1.senderName, 'عمر النجار', 'his historical parcel stays attributed by its name snapshot');
  assert.ok(appState().audit.some(a => a.action.includes('حذف حساب') && a.action.includes('عمر النجار')), 'deletion audit-logged');
  // driver deletion stamps the name onto his trips first
  A.deleteUser('u-driver3'); A.deleteUser('u-driver3');
  assert.ok(!userOf('u-driver3'), 'driver account removed');
  const t3 = appState().trips.find(t => t.id === 't3');
  assert.equal(t3.driverName, 'سامر حداد', 'his trips carry his name snapshot after deletion');
  A.setAdminTab('trips');
  assert.ok(html().includes('سامر حداد'), 'admin trips still attribute the deleted driver by name');
  A.logout();
});
