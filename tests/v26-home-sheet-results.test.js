/* BARQ v26 — home booking card + location sheet + ranked results.
   Owner-approved redesign (2026-12-05): the passenger home is ONE booking
   card (segmented الآن/لاحقاً, من/إلى rows opening a bottom-sheet cascade
   over the OFFICIAL Ministry-of-Interior divisions, seats stepper, «ابحث عن
   رحلات»), two tiles below it (أمانة / محادثة), and NO «إلى أين؟» pill, NO
   departure board, NO last-trip card on home. Search opens a results view
   ranking published trips (مطابقة تماماً / قريبة بالوقت / نفس المسار — يوم
   قريب) with a «اطلب رحلة جديدة» request card below. The map is
   TRACKING-ONLY: no pin/slot anywhere in the booking or parcel paths.
   Harness mirrors tests/geo-hierarchy.test.js (geo-data.js loaded -> geoOn). */
process.env.TZ = 'Asia/Amman';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const store = new Map();
global.localStorage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
const els = new Map();
function el(id) { if (!els.has(id)) els.set(id, { value: '', checked: false, innerHTML: '', textContent: '', style: {}, classList: { add() {}, remove() {} }, focus() {} }); return els.get(id); }
global.document = { getElementById: el, activeElement: null, visibilityState: 'visible', addEventListener() {}, createElement: () => ({ click() {}, setAttribute() {} }), body: { appendChild() {} } };
global.window = globalThis;
global.self = globalThis;
global.location = { reload() {} };
global.alert = () => {};
global.confirm = () => true;
global.prompt = () => null;
global.fetch = () => Promise.reject(new Error('offline in tests'));

require('../js/pricing.js');
require('../js/dispatch.js');
require('../js/analytics.js');
require('../js/seed.js');
require('../js/geo-data.js');
require('../js/maps.js'); // inert: no key configured in this suite
require('../js/app.js');
const A = globalThis.A;
const html = () => el('app').innerHTML;
const appState = () => JSON.parse(store.get('barq_state_v1'));
const tick = (ms) => new Promise(r => setTimeout(r, ms || 20));

const SWEILEH = { gov: 'محافظة العاصمة', liwa: 'لواء الجامعة', area: 'منطقة صويلح', locality: 'الجبيهة الغربية' };
const MUGHEER = { gov: 'محافظة المفرق', liwa: 'لواء البادية الشمالية الغربية', area: 'قضاء سما السرحان', locality: 'مغير السرحان' };

function login(identifier, password) {
  A.login({ preventDefault() {}, target: { identifier: { value: identifier }, password: { value: password } } });
  const s = appState();
  s.users.forEach(u => { if (u.driver && u.driver.subscription) u.driver.subscription.end = '2027-12-31'; });
  store.set('barq_state_v1', JSON.stringify(s));
}
/* Drive the location sheet through a full pickup path (breadcrumb reset ->
   four picks -> confirm) and mirror the confirmed path into the bk-*-p
   stubs the harness capture reads (in a real browser those elements are
   absent while the sheet is open, so capture skips them). */
function driveSheetPickup(p) {
  A.openSheet('pickup');
  A.sheetCrumb('Gov');
  A.sheetPickName(p.gov); A.sheetPickName(p.liwa); A.sheetPickName(p.area); A.sheetPickName(p.locality);
  el('bk-gov-p').value = p.gov; el('bk-liwa-p').value = p.liwa;
  el('bk-area-p').value = p.area; el('bk-loc-p').value = p.locality;
  A.sheetConfirm();
}
function setRoute(from, to, dt) {
  el('bk-from').value = from; A.bookRouteChange('from');
  el('bk-gov-p').value = ''; // route change resets the cascade; stubs follow
  el('bk-to').value = to; A.bookRouteChange('to');
  el('bk-pzone').value = 'z-' + from + '-base'; el('bk-dzone').value = 'z-' + to + '-base';
  el('bk-dt').value = dt; A.bookWhenSet('later');
}

/* ---------- X1) Home composition ---------- */
test('X1: home = hero + points chip + ONE booking card + two tiles; no pill/board/last-trip/map', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  const h = html();
  assert.ok(h.includes('book-card'), 'the booking card is on home');
  assert.ok(h.includes('⭐ نقاطي:'), 'points chip kept');
  assert.ok(h.includes('book-seg') && h.includes('⚡ الآن') && h.includes('📅 لاحقاً'), 'segmented control at the top of the card');
  assert.ok(h.includes('loc-row') && h.includes('>من<') && h.includes('>إلى<'), 'من/إلى rows open the sheet');
  assert.ok(h.includes('step-btn') && h.includes('id="bk-seats-val"'), 'seats stepper present');
  assert.ok(h.includes('ابحث عن رحلات'), 'primary search button');
  assert.ok(h.includes('📦 أرسل أمانة') && h.includes('💬 احجز بالمحادثة'), 'the two tiles below the card');
  assert.ok(!h.includes('إلى أين؟'), 'the «إلى أين؟» pill is GONE');
  assert.ok(!h.includes('hero-search'), 'no hero search pill markup');
  assert.ok(!h.includes('رحلات منشورة قادمة'), 'the v25 departure board is GONE from home');
  assert.ok(!h.includes('رحلتك الأخيرة') && !h.includes('رحلتك المعتادة'), 'last-trip / smart-rebook cards are GONE from home');
  assert.ok(!h.includes('barq-map-slot'), 'no map anywhere on home');
  A.logout();
});

/* ---------- X2) Segmented الآن/لاحقاً reveal ---------- */
test('X2: الآن hides all time fields; لاحقاً reveals date chips + datetime input', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  A.bookWhenSet('now');
  let h = html();
  assert.ok(h.includes('طلب فوري'), 'now mode shows the instant-request notice');
  assert.ok(!h.includes('id="bk-dt"'), 'now mode renders NO datetime input');
  A.bookWhenSet('later');
  h = html();
  assert.ok(h.includes('id="bk-dt"'), 'later mode reveals the datetime input');
  assert.ok(h.includes('اليوم') && h.includes('غداً') && h.includes('بعد غد'), 'date strip chips (اليوم/غداً/بعد غد)');
  assert.ok(h.includes('class="active" onclick="A.bookWhenSet(\'later\')"'), 'the لاحقاً segment is active');
  const before = el('bk-dt').value;
  A.bookDateChip(1);
  assert.ok(el('bk-dt').value > before, 'the غداً chip moves the date one day forward');
  A.logout();
});

/* ---------- X3) Sheet: pickup requires the FULL path; writes booking state ---------- */
test('X3: sheet pickup — full official path (المفرق ← البادية الشمالية الغربية ← سما السرحان ← مغير السرحان) writes the booking state', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  A.openSheet('pickup');
  let h = html();
  assert.ok(h.includes('sheet-list'), 'the sheet renders its level list');
  assert.ok(h.includes('محافظة المفرق'), 'governorate level lists the official governorates');
  // Incomplete pickup cannot be confirmed: pick the governorate only.
  A.sheetPickName(MUGHEER.gov);
  A.sheetConfirm();
  assert.ok(html().includes('sheet-list'), 'sheet stays open — a locality is still required for pickup');
  // Complete the path (the owner's own example).
  A.sheetPickName(MUGHEER.liwa);
  A.sheetPickName(MUGHEER.area);
  A.sheetPickName(MUGHEER.locality);
  h = html();
  assert.ok(h.includes('تأكيد المكان'), 'confirm enabled at the locality level');
  assert.ok(h.includes(MUGHEER.gov) && h.includes(MUGHEER.locality), 'breadcrumb chips show the chosen path');
  el('bk-gov-p').value = MUGHEER.gov; el('bk-liwa-p').value = MUGHEER.liwa;
  el('bk-area-p').value = MUGHEER.area; el('bk-loc-p').value = MUGHEER.locality;
  A.sheetConfirm();
  h = html();
  assert.ok(!h.includes('sheet-list'), 'sheet closed after confirm');
  assert.ok(h.includes('المفرق ← مغير السرحان'), 'the من row shows the path summary «المفرق ← مغير السرحان»');
  A.logout();
});

/* ---------- X4) Sheet: destination may stop at ANY level ---------- */
test('X4: sheet destination — stop at governorate (جرش) and at liwa (الرمثا) both map to the destination model', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  driveSheetPickup(MUGHEER);
  // Destination: governorate only.
  A.openSheet('delivery');
  A.sheetCrumb('Gov');
  A.sheetPickName('محافظة جرش');
  let h = html();
  assert.ok(h.includes('اختيار محافظة جرش كوجهة'), 'stop-at-level button names the chosen governorate');
  el('bk-gov-d').value = 'محافظة جرش'; el('bk-liwa-d').value = ''; el('bk-area-d').value = ''; el('bk-loc-d').value = '';
  A.sheetConfirm();
  el('bk-from').value = 'mafraq'; el('bk-to').value = 'jerash'; // mirror the centres the sheet wrote (harness capture reads the stubs)
  el('bk-dt').value = '2026-12-06T09:00'; A.bookWhenSet('later');
  A.bookSearch();
  h = html();
  assert.ok(h.includes('المفرق ← مغير السرحان ← محافظة جرش'), 'results header: full pickup path ← destination node (official governorate name)');
  assert.ok(h.includes('الإجمالي: 6 د.أ'), 'request fare from the pickup locality: 13 km -> +1 -> 6.00');
  // Destination: liwa level — الرمثا is a liwa inside إربد but a BARQ centre.
  A.setTab('home');
  A.openSheet('delivery');
  A.sheetCrumb('Gov');
  A.sheetPickName('محافظة إربد');
  A.sheetPickName('لواء الرمثا');
  h = html();
  assert.ok(h.includes('اختيار لواء الرمثا كوجهة'), 'stop-at-level button names the chosen liwa');
  el('bk-gov-d').value = 'محافظة إربد'; el('bk-liwa-d').value = 'لواء الرمثا'; el('bk-area-d').value = ''; el('bk-loc-d').value = '';
  A.sheetConfirm();
  el('bk-to').value = 'ramtha';
  A.bookSearch();
  assert.ok(html().includes('مغير السرحان ← لواء الرمثا'), 'لواء الرمثا maps to the Ramtha centre as the destination');
  A.logout();
});

/* ---------- X5) Sheet: search filter + favourite shortcut completes the pickup ---------- */
test('X5: sheet search filters the level list; a favourite shortcut completes the pickup in one tap', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('favorites');
  A.addFavorite({ preventDefault() {}, target: { label: { value: 'البيت' }, address: { value: 'بيتي - المفرق، قرب الدوار' } } });
  A.setTab('home');
  A.openSheet('pickup');
  let h = html();
  assert.ok(h.includes('♥ البيت'), 'favourite shortcut listed at the top of the sheet');
  A.sheetCrumb('Gov'); // search is exercised at the governorate level
  // Search filters the CURRENT level list (governorates here) — it updates
  // #sheet-list in place, so assert on that element's own markup.
  A.sheetSearch('العاصمة');
  const listHtml = el('sheet-list').innerHTML;
  assert.ok(listHtml.includes('محافظة العاصمة'), 'search keeps the matching governorate');
  assert.ok(!listHtml.includes('محافظة إربد'), 'search hides non-matching governorates');
  A.sheetSearch('');
  // One tap on the favourite completes the pickup (centre level + address).
  const favId = appState().users.find(x => x.id === 'u-pass1').favorites[0].id;
  A.sheetFav(favId);
  h = html();
  assert.ok(!h.includes('sheet-list'), 'sheet closed by the favourite tap');
  el('bk-from').value = 'mafraq'; el('bk-to').value = 'amman'; // the favourite keeps the form's default centres
  A.bookSearch();
  el('bk-addr').value = 'بيتي - المفرق، قرب الدوار'; // the results view renders bk-addr pre-filled with the favourite address
  A.confirmRequest();
  const b = appState().bookings[0];
  assert.equal(b.passengerId, 'u-pass1');
  assert.equal(b.pickupAddress, 'بيتي - المفرق، قرب الدوار', 'the favourite address became the pickup address');
  A.logout();
});

/* ---------- X6) Results ranking: exact / near-time / adjacent-day ---------- */
test('X6: results rank مطابقة تماماً, then قريبة بالوقت, then نفس المسار — يوم قريب', () => {
  // Two extra published trips on the seeded route (driver1, mafraq→amman).
  login('driver@barq.jo', 'driver123');
  const pub = (dt) => {
    A.publishTrip({ preventDefault() {}, target: {
      fromId: { value: 'mafraq' }, toId: { value: 'amman' }, datetime: { value: dt },
      seats: { value: '4' }, acceptsParcels: { checked: false } } });
  };
  pub('2026-12-05T14:00'); // same day, later time -> near group
  pub('2026-12-06T08:00'); // next day -> adjacent-day group
  A.logout();
  login('passenger@barq.jo', 'pass123');
  setRoute('mafraq', 'amman', '2026-12-05T08:00'); // exactly t1's slot
  A.bookSearch();
  const h = html();
  const iExact = h.indexOf('مطابقة تماماً'), iNear = h.indexOf('قريبة بالوقت'), iDay = h.indexOf('نفس المسار — يوم قريب');
  assert.ok(iExact >= 0 && iNear > iExact && iDay > iNear, 'groups render in rank order');
  assert.ok(h.indexOf('14:00') > iNear && h.indexOf('14:00') < iDay, 'the 14:00 trip sits in the near-time group');
  assert.ok(h.indexOf('2026-12-06 08:00') > iDay, 'the tomorrow trip sits in the adjacent-day group');
  assert.ok(h.includes('أحمد السرحان'), 'driver shown on the cards');
  assert.ok(h.includes('احجز مقعدك مباشرة'), 'direct seat booking on result cards');
  assert.ok(h.includes('ما لقيت المناسب؟ اطلب رحلة جديدة'), 'the request card sits below the results');
  A.logout();
});

/* ---------- X7) Request from results creates a REAL booking (contract + fare) ---------- */
test('X7: confirmRequest creates a real booking through the submit contract — payment chip + fare + locality pricing', () => {
  login('passenger@barq.jo', 'pass123');
  setRoute('mafraq', 'amman', '2026-12-05T08:00');
  A.bookSearch();
  A.resultPay('cliq');
  el('bk-pay').value = 'cliq'; // mirror: the results view holds the choice in form state (no bk-pay element is rendered there; the harness stub must not clobber it on capture)
  el('bk-addr').value = 'قرب الدوار الرئيسي';
  A.confirmRequest();
  let b = appState().bookings[0];
  assert.equal(b.passengerId, 'u-pass1');
  assert.equal(b.fromId, 'mafraq'); assert.equal(b.toId, 'amman');
  assert.equal(b.paymentMethod, 'cliq', 'the payment chip choice is honoured');
  assert.equal(b.paymentStatus, 'pending_driver_confirmation');
  assert.equal(b.price_snapshot.total, 5, 'base zones: 5.00');
  assert.equal(b.pickupAddress, 'قرب الدوار الرئيسي', 'the optional address field is carried');
  assert.ok(['pending_dispatch', 'pending'].includes(b.status), 'request dispatched through the normal contract');
  assert.ok(html().includes('حجوزاتي'), 'lands on my bookings after confirming');
  // Locality-priced request: pickup from مغير السرحان (13 km division distance).
  A.setTab('home');
  driveSheetPickup(MUGHEER);
  A.openSheet('delivery'); A.sheetCrumb('Gov'); A.sheetPickName('محافظة العاصمة');
  el('bk-gov-d').value = 'محافظة العاصمة'; el('bk-liwa-d').value = ''; el('bk-area-d').value = ''; el('bk-loc-d').value = '';
  A.sheetConfirm();
  el('bk-from').value = 'mafraq'; el('bk-to').value = 'amman';
  el('bk-dt').value = '2026-12-07T09:00'; A.bookWhenSet('later');
  A.bookSearch();
  const h = html();
  assert.ok(h.includes('المسافة من المركز: 13 كم — حسب التقسيم الإداري'), 'request fare names the division distance');
  assert.ok(h.includes('الإجمالي: 6 د.أ'), 'request fare: 13 km -> +1 -> 6.00');
  A.confirmRequest();
  b = appState().bookings[0];
  assert.equal(b.price_snapshot.total, 6, 'the created booking carries the locality fare');
  assert.equal(b.pickupPath.locality, 'مغير السرحان', 'the booking stores the full official path');
  assert.equal(b.pickupLat, null, 'no pin coords on the booking');
  A.logout();
});

/* ---------- X8) Map = tracking only; chat writes the same full path ---------- */
test('X8: no map element in booking/parcel/chat paths; tracking still references the map; chat cascade writes the full path', async () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('parcels');
  let h = html();
  assert.ok(!h.includes('barq-map-slot'), 'parcel form: no map slot');
  assert.ok(!h.includes('حدّد موقع'), 'parcel form: no pin wording');
  A.setTab('chat');
  h = html();
  assert.ok(!h.includes('barq-map-slot'), 'chat booking: no map slot');
  // Chat pickup cascade writes the SAME full-path locality selection.
  A.chatAnswer('from', 'amman');
  A.chatAnswer('to', 'jerash');
  A.chatAnswer('when', 'tomorrow');
  A.chatAnswer('time', '10:00');
  A.chatAnswer('seats', 1);
  el('chat-gov').value = SWEILEH.gov; A.chatCascade();
  el('chat-liwa').value = SWEILEH.liwa; A.chatCascade();
  el('chat-area').value = SWEILEH.area; A.chatCascade();
  el('chat-loc').value = SWEILEH.locality; A.chatCascade();
  A.chatConfirm();
  await tick(30);
  const b = appState().bookings[0];
  assert.equal(b.pickupPath.locality, 'الجبيهة الغربية', 'chat booking stores the full official path');
  assert.equal(b.pickupLat, null, 'chat booking carries no pin coords');
  // The tracking map survives in source: حجوزاتي/driver tracking renders it.
  const appSrc = fs.readFileSync(__dirname + '/../js/app.js', 'utf8');
  assert.ok(appSrc.includes('data-kind="track"'), 'the tracking map slot still exists for active trips');
  assert.ok(appSrc.includes('driverTrackHtml'), 'the tracking renderer is intact');
  const mapsSrc = fs.readFileSync(__dirname + '/../js/maps.js', 'utf8');
  assert.ok(mapsSrc.includes('BARQ_MAPS') && mapsSrc.includes('createViewerMap'), 'the maps module is untouched');
  A.logout();
});

/* ---------- X9) Driver-as-passenger gets the identical flow ---------- */
test('X9: the driver shell book view hosts the same card + sheet + results flow', () => {
  login('driver@barq.jo', 'driver123');
  A.setTab('book');
  let h = html();
  assert.ok(h.includes('<h2>حجز رحلة</h2>'), 'driver book view heading kept');
  assert.ok(h.includes('book-card') && h.includes('ابحث عن رحلات'), 'the same booking card in the driver shell');
  assert.ok(h.includes('loc-row'), 'the same من/إلى sheet rows');
  setRoute('irbid', 'amman', '2026-12-05T07:15'); // t3's exact slot (driver3's trip)
  A.bookSearch();
  h = html();
  assert.ok(h.includes('مطابقة تماماً'), 'results ranking works in the driver shell too');
  assert.ok(h.includes('احجز مقعدك مباشرة'), 'direct booking offered to the driver-as-passenger');
  A.logout();
});
