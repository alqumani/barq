/* BARQ v25 tests (2026-12-05) — the owner's E+D package + fixed items.
   v26 update (owner-approved redesign): the home departure board and the
   «إلى أين؟» pill were removed; published-trip discovery now happens in the
   ranked SEARCH RESULTS, and the الآن/لاحقاً choice is the booking card's
   segmented control. W1/W2/W4 assert the same card content + viability rule
   through the results view; W5 asserts the segmented control.
   W1) RESULTS CARDS: published trips as cards (route, date/time, driver +
       rating, vehicle + plate, price per seat, «متبقٍ X مقاعد», «محجوز A من B»)
       with the viability badge rule at the default minimum (2): t1 (1 booked)
       waits, t3 (2 booked) is «✔ رحلة مؤكدة الانطلاق».
   W2) RANKING: a controlled trip published for tomorrow morning ranks
       «مطابقة تماماً» for the same route+date+time, «قريبة بالوقت» for the
       same date at a distant time, and «نفس المسار — يوم قريب» a day off;
       a route with no trips shows the empty line + the request card.
   W3) SETTING: «إعدادات التسعير والنقاط» carries viabilityMinSeats; saving 0
       is rejected wholesale (settings untouched), a valid save applies.
   W4) VIABILITY EFFECT: at minimum 1 the t1 badge flips to confirmed; at 3
       the t3 badge (2 booked) drops back to waiting; restored to 2 after.
   W5) SEGMENTED CONTROL: the booking card's «📅 لاحقاً» segment reveals the
       date strip (اليوم/غداً chips + datetime field); «⚡ الآن» hides it and
       shows the immediate note — even after switching back and forth.
   W6) HEADER LABELS: neither shell shows «واجهة الراكب» / «واجهة السائق»
       anywhere; the header chip is the user's name only; the driver home
       heading is just his name.
   W7) HISTORY: navigation pushes one deduped state per view; BARQ_NAV.pop()
       (the popstate handler) steps back through the views; the bottom of the
       stack stays on the shell home; logout resets the stack + flags it, and
       pop() while logged out cannot resurrect a session view.
   W8) CHAT (fare path): chips من→إلى→غداً→وقت→مقاعد reach the fare card
       (no matching published trip for mafraq→zarqa tomorrow), and
       A.chatConfirm() creates a REAL booking through the engine (snapshot,
       open dispatch, audit); chatReset restarts the conversation.
   W9) CHAT (matching path): a route+date matching a published trip offers
       the trip's card inside the chat, and the EXISTING inline seat-booking
       actions (bookTrip/confirmTripBooking) complete the booking into it.
   W10) PROFILE: Careem-style screen — «رقم المستخدم» read-only (the phone),
       editable rows with «غير مضاف» for empty dob/gender, NO «رقم موثوق»
       anywhere; inline editors validate (bad email / short phone rejected,
       nothing saved) and persist; the photo store path accepts a small data
       URL and rejects an oversized one; the driver reaches the same screen
       from his «القائمة».
   W11) REBOOK (v26): the home «رحلتك المعتادة»/«رحلتك الأخيرة» cards were
       removed by the v26 redesign — repeat booking lives on the completed
       booking's card in «حجوزاتي» («🔁 كرر الحجز») and still prefills the
       booking card; asserted after 2 completed same-route bookings.
   Harness mirrors tests/v24-nav-favorites.test.js, plus a recording
   history stub (the app's v25 history integration reads window.history).
   Seed trips are dated 2026-12-05 (the seed's "today"), like the rest of
   the suite's date anchoring. */
/* The app reasons about "today/tomorrow" in the USER's local day (Jordan),
   and the seed anchors its trips to 2026-12-05 as that day — so this suite
   runs in the owner's timezone, not the VM's UTC. */
process.env.TZ = 'Asia/Amman';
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
const histCalls = [];
global.history = {
  pushState: s => { histCalls.push(['push', s && s.barq]); },
  replaceState: s => { histCalls.push(['replace', s && s.barq]); }
};
const alerts = [];
global.alert = m => { alerts.push(String(m)); };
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
const NAV = globalThis.BARQ_NAV;
const appState = () => JSON.parse(global.localStorage.getItem('barq_state_v1'));
const html = () => el('app').innerHTML;
const hdr = () => el('hdr-user').innerHTML;
const userOf = id => appState().users.find(u => u.id === id);
function login(identifier, password) {
  A.login({ preventDefault() {}, target: { identifier: { value: identifier }, password: { value: password } } });
}
/* v26: published trips are discovered through the ranked search results.
   Drive the preserved booking state via the bk-* inputs (the harness
   pattern) and run the real search action, then read the results view. */
function searchResults(from, to, dt) {
  el('bk-from').value = from; el('bk-to').value = to;
  el('bk-pzone').value = 'z-' + from + '-base'; el('bk-dzone').value = 'z-' + to + '-base';
  el('bk-addr').value = ''; el('bk-dt').value = dt;
  el('bk-seats').value = '1'; el('bk-pay').value = 'cash';
  A.bookWhenSet('later');
  A.bookSearch();
  return html();
}
function dayStr(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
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
    viabilityMinSeats: { value: String(s.viabilityMinSeats) },
    cliqAlias: { value: s.cliqAlias }, cliqAliasAlt: { value: s.cliqAliasAlt }, cliqAccountName: { value: s.cliqAccountName || '' },
    fSmall: { value: String(s.parcelSizeFactors.small) }, fMedium: { value: String(s.parcelSizeFactors.medium) },
    fLarge: { value: String(s.parcelSizeFactors.large) }, routeOverrides: { value: '' }
  };
  return Object.assign(base, over || {});
}
function bookFormStub(over) {
  return Object.assign({
    fromId: { value: 'mafraq' }, toId: { value: 'amman' },
    pickupZoneId: { value: 'z-mafraq-base' }, dropoffZoneId: { value: 'z-amman-base' },
    pickupAddress: { value: '' }, datetime: { value: '2026-12-08T08:00' },
    seats: { value: '1' }, paymentMethod: { value: 'cash' }
  }, over || {});
}

/* ---------- W1) Results cards + viability at the default minimum ---------- */
test('W1: search results list published trips with seats-left, progress and viability badges', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  // t1: mafraq→amman at 2026-12-05T08:00 — an exact search for it
  let b = searchResults('mafraq', 'amman', '2026-12-05T08:00');
  assert.ok(b.includes('نتائج البحث'), 'results view opened');
  assert.ok(b.includes('المفرق ← عمّان'), 't1 route in the results');
  assert.ok(b.includes('مطابقة تماماً'), 'same route + date + time ranks as an exact match');
  assert.ok(b.includes('أحمد السرحان') && b.includes('★ 4.8'), 'driver name + rating on the card');
  assert.ok(b.includes('هيونداي إلنترا') && b.includes('20-12345'), 'vehicle + plate on the card');
  assert.ok(b.includes('متبقٍ 3 مقاعد'), 'seats left shown for t1');
  assert.ok(b.includes('محجوز 1 من 4'), 'booking progress shown for t1 (1 of 4)');
  assert.ok(b.includes('بانتظار اكتمال الحجز'), 't1 (1 booked < min 2) honestly waits for completion');
  assert.ok(b.includes('5 د.أ') && b.includes('للمقعد الواحد'), 'price per seat on the card');
  assert.ok(b.includes("A.bookTrip('t1')"), 'tapping the card books through the existing inline seat flow');
  // t3: irbid→amman — 2 of 4 booked at the default minimum 2 -> confirmed
  b = searchResults('irbid', 'amman', '2026-12-05T07:15');
  assert.ok(b.includes('محجوز 2 من 4') && b.includes('✔ رحلة مؤكدة الانطلاق'), 't3 (2 booked >= min 2) is confirmed to run');
});

/* ---------- W2) Results ranking (replaces the board filters) ---------- */
test('W2: ranking — exact / near-time / near-day groups; empty route shows the request card', () => {
  // A controlled trip: driver2 publishes عمّان ← الزرقاء TOMORROW at 07:30.
  const tomorrow = dayStr(new Date(Date.now() + 86400000));
  const today = dayStr(new Date());
  A.logout();
  login('driver2@barq.jo', 'driver123');
  A.publishTrip({ preventDefault() {}, target: {
    fromId: { value: 'amman' }, toId: { value: 'zarqa' },
    datetime: { value: tomorrow + 'T07:30' }, seats: { value: '3' },
    acceptsParcels: { checked: false } } });
  const pub = appState().trips[0];
  assert.equal(pub.fromId, 'amman'); assert.equal(pub.toId, 'zarqa');
  A.logout();
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  // Same route + same date + same time -> «مطابقة تماماً», other routes absent
  let b = searchResults('amman', 'zarqa', tomorrow + 'T07:30');
  assert.ok(b.includes(tomorrow + ' 07:30'), 'the controlled trip is in the results');
  assert.ok(b.includes('مطابقة تماماً'), 'exact group label shown');
  assert.ok(!b.includes('أحمد السرحان'), 'other routes\' trips are not in these results');
  // Same date, distant time -> «قريبة بالوقت» (and NOT exact)
  b = searchResults('amman', 'zarqa', tomorrow + 'T18:00');
  assert.ok(b.includes(tomorrow + ' 07:30'), 'the trip still appears the same day');
  assert.ok(b.includes('قريبة بالوقت'), 'near-time group label shown');
  assert.ok(!b.includes('مطابقة تماماً'), 'a distant time is not labelled exact');
  // A day earlier -> «نفس المسار — يوم قريب»
  b = searchResults('amman', 'zarqa', today + 'T07:30');
  assert.ok(b.includes(tomorrow + ' 07:30'), 'the trip appears for an adjacent-day search');
  assert.ok(b.includes('نفس المسار — يوم قريب'), 'near-day group label shown');
  // A route with no published trips at all -> the empty line + request card alone
  b = searchResults('zarqa', 'jerash', tomorrow + 'T09:00');
  assert.ok(b.includes('لا رحلات منشورة حالياً لهذا المسار — أرسل طلباً للسائقين'), 'empty-results line shown');
  assert.ok(b.includes('اطلب رحلة جديدة') && b.includes('A.openConfirmRequest()'), 'the request card is offered with its confirm action (v28: routes to the «أكّد التفاصيل» screen, whose button runs A.confirmRequest)');
});

/* ---------- W3) viabilityMinSeats in the settings panel + validation ---------- */
test('W3: settings panel carries viabilityMinSeats; 0 aborts the whole save', () => {
  A.logout();
  login('admin@barq.jo', 'admin123');
  A.setAdminTab('pricing');
  assert.ok(html().includes('name="viabilityMinSeats"'), 'viability field in «إعدادات التسعير والنقاط»');
  assert.ok(html().includes('رحلة مؤكدة الانطلاق'), 'field labelled by the badge it controls');
  alerts.length = 0;
  A.savePricing({ preventDefault() {}, target: pricingForm({ viabilityMinSeats: { value: '0' } }) });
  assert.equal(appState().settings.viabilityMinSeats, 2, 'invalid 0 rejected — setting unchanged');
  assert.ok(alerts.some(a => a.includes('لم يُحفظ')), 'rejection explains nothing was saved');
  A.logout();
});

/* ---------- W4) Viability threshold effect on the badges ---------- */
test('W4: raising/lowering viabilityMinSeats flips the results badges; restored to 2', () => {
  login('admin@barq.jo', 'admin123');
  A.savePricing({ preventDefault() {}, target: pricingForm({ viabilityMinSeats: { value: '1' } }) });
  assert.equal(appState().settings.viabilityMinSeats, 1, 'valid save applies');
  A.logout();
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  // t1 has exactly 1 booked seat — at minimum 1 its results card is confirmed.
  let b = searchResults('mafraq', 'amman', '2026-12-05T08:00');
  const t1At = b.indexOf('محجوز 1 من 4');
  assert.ok(t1At >= 0, 't1 card in the results');
  assert.ok(b.slice(Math.max(0, t1At - 200), t1At + 300).includes('✔ رحلة مؤكدة الانطلاق'), 't1 confirmed at minimum 1');
  A.logout();
  login('admin@barq.jo', 'admin123');
  A.savePricing({ preventDefault() {}, target: pricingForm({ viabilityMinSeats: { value: '3' } }) });
  A.logout();
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  b = searchResults('irbid', 'amman', '2026-12-05T07:15');
  assert.ok(!b.includes('✔ رحلة مؤكدة الانطلاق'), 'at minimum 3 the t3 card (2 booked) is not confirmed');
  assert.ok(b.includes('بانتظار اكتمال الحجز'), 'the t3 card waits at minimum 3');
  A.logout();
  login('admin@barq.jo', 'admin123');
  A.savePricing({ preventDefault() {}, target: pricingForm({ viabilityMinSeats: { value: '2' } }) });
  assert.equal(appState().settings.viabilityMinSeats, 2, 'restored to the default 2');
  A.logout();
});

/* ---------- W5) Segmented الآن/لاحقاً control on the booking card ---------- */
test('W5: the card segmented control switches immediate/advance modes and reveals the date strip', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  const h = html();
  assert.ok(!h.includes('hero-search') && !h.includes('إلى أين؟'), 'v26: the «إلى أين؟» pill is gone');
  assert.ok(h.includes('book-seg'), 'segmented control at the top of the booking card');
  assert.ok(h.includes('⚡ الآن') && h.includes('📅 لاحقاً'), 'both segments present');
  // Immediate mode: no datetime field, the immediate note shows instead.
  A.bookWhenSet('now');
  let h2 = html();
  assert.ok(h2.includes('طلب فوري'), 'immediate mode shows the immediate note');
  assert.ok(!h2.includes('id="bk-dt"'), 'immediate mode renders no datetime field');
  assert.ok(h2.includes('class="active" onclick="A.bookWhenSet(\'now\')"'), 'the الآن segment is the active one');
  // Advance mode: the date strip (day chips + datetime field) is revealed.
  A.bookWhenSet('later');
  h2 = html();
  assert.ok(h2.includes('id="bk-dt"'), 'advance mode renders the datetime field');
  assert.ok(h2.includes('class="active" onclick="A.bookWhenSet(\'later\')"'), 'the لاحقاً segment is the active one');
  assert.ok(h2.includes('اليوم') && h2.includes('غداً') && h2.includes('بعد غد'), 'quick date chips in the strip');
  // A date chip sets the datetime's DATE part (tomorrow), keeping the flow.
  A.bookDateChip(1);
  const tomorrow = dayStr(new Date(Date.now() + 86400000));
  assert.ok(html().includes(`value="${tomorrow}T`), 'غداً chip moves the booking date to tomorrow');
});

/* ---------- W6) «واجهة الراكب/السائق» labels are gone ---------- */
test('W6: no واجهة labels anywhere; header shows the name only', () => {
  A.setTab('home');
  assert.ok(!html().includes('واجهة الراكب') && !html().includes('واجهة السائق'), 'passenger shell carries no واجهة label');
  assert.ok(hdr().includes('ليان العمري') && !hdr().includes('واجهة'), 'passenger header chip is the name only');
  A.logout();
  login('driver@barq.jo', 'driver123');
  assert.ok(!html().includes('واجهة السائق') && !html().includes('واجهة الراكب'), 'driver shell carries no واجهة label');
  assert.ok(hdr().includes('أحمد السرحان') && !hdr().includes('واجهة'), 'driver header chip is the name only');
  assert.ok(html().includes('<h2>أحمد السرحان</h2>'), 'driver home heading is just his name');
  A.logout();
});

/* ---------- W7) Browser history integration ---------- */
test('W7: navigation pushes deduped states; popstate steps back; logout resets', () => {
  histCalls.length = 0;
  login('passenger@barq.jo', 'pass123');
  assert.deepEqual(NAV.stack(), ['passenger:home'], 'login seeds the stack at the landing view');
  assert.ok(histCalls.some(c => c[0] === 'replace' && c[1] === 'passenger:home'), 'login replaces the browser entry');
  A.setTab('trips');
  A.setTab('mybookings');
  assert.deepEqual(NAV.stack(), ['passenger:home', 'passenger:trips', 'passenger:mybookings'], 'each view pushes one state');
  assert.ok(histCalls.filter(c => c[0] === 'push').length >= 2, 'pushState called for the navigations');
  A.setTab('mybookings'); // re-render of the SAME view
  assert.equal(NAV.stack().length, 3, 'same-view re-render pushes nothing (deduped)');
  NAV.pop(); // browser Back
  assert.deepEqual(NAV.stack(), ['passenger:home', 'passenger:trips'], 'Back pops to the previous view');
  assert.ok(html().includes('الرحلات المنشورة من السائقين'), 'Back re-renders the trips view');
  NAV.pop();
  assert.deepEqual(NAV.stack(), ['passenger:home'], 'Back again reaches home');
  assert.ok(html().includes('ابحث عن رحلات'), 'home (with the v26 booking card) is shown');
  NAV.pop(); // bottom of the stack
  assert.deepEqual(NAV.stack(), ['passenger:home'], 'Back at the bottom stays on the shell home');
  A.logout();
  assert.equal(NAV.isReset(), true, 'logout flags the stack reset');
  assert.deepEqual(NAV.stack(), [], 'logout clears the stack');
  NAV.pop(); // Back after logout
  assert.ok(html().includes('تسجيل الدخول'), 'Back after logout cannot resurrect a session view');
  assert.deepEqual(NAV.stack(), [], 'stack stays empty while logged out');
  login('passenger@barq.jo', 'pass123');
  assert.equal(NAV.isReset(), false, 'next login clears the reset flag');
  assert.deepEqual(NAV.stack(), ['passenger:home'], 'next login seeds a fresh stack');
  A.logout();
});

/* ---------- W8) Chat booking — fare path creates a real booking ---------- */
test('W8: chat chips walk to the fare card; confirm creates a real engine booking', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('chat');
  assert.ok(html().includes('احجز بالمحادثة'), 'chat view opens from the home entry');
  assert.ok(html().includes('من أي مركز تنطلق؟'), 'assistant asks the origin first');
  A.chatAnswer('from', 'mafraq');
  assert.ok(html().includes('إلى أي مركز وجهتك؟'), 'destination question follows');
  A.chatAnswer('to', 'zarqa');
  A.chatAnswer('when', 'tomorrow');
  assert.ok(html().includes('في أي وقت؟'), 'day choice asks for a time');
  A.chatAnswer('time', '08:00');
  A.chatAnswer('seats', 2);
  const h = html();
  assert.ok(h.includes('✔ تأكيد الحجز'), 'fare card with the confirm action (no published trip matches mafraq→zarqa tomorrow)');
  assert.ok(h.includes('الإجمالي: 10 د.أ'), 'fare computed by the engine: 5 × 2 seats, base zones');
  const before = appState().bookings.length;
  A.chatConfirm();
  const st = appState();
  assert.equal(st.bookings.length, before + 1, 'a real booking was created');
  const b = st.bookings[0];
  assert.equal(b.passengerId, 'u-pass1');
  assert.equal(b.fromId, 'mafraq'); assert.equal(b.toId, 'zarqa');
  assert.equal(b.seats, 2);
  assert.equal(b.price_snapshot.total, 10, 'frozen price snapshot from the same engine');
  assert.equal(b.status, 'pending_dispatch', 'open dispatch ran (eligible drivers exist)');
  assert.ok(st.audit.some(a => a.action.includes('بالمحادثة') && a.action.includes(b.id)), 'chat booking audited as such');
  assert.ok(html().includes('تم تأكيد حجزك'), 'the assistant reports success inside the chat');
  A.chatReset();
  assert.ok(html().includes('من أي مركز تنطلق؟'), 'reset restarts the conversation');
  A.setTab('home');
});

/* ---------- W9) Chat booking — matching published trip offered ---------- */
test('W9: chat offers a matching published trip and the existing seat flow books it', () => {
  A.setTab('chat');
  A.chatAnswer('from', 'mafraq');
  A.chatAnswer('to', 'amman');
  A.chatAnswer('when', 'today');
  A.chatAnswer('time', '08:00');
  A.chatAnswer('seats', 1);
  const h = html();
  assert.ok(h.includes('وجدت رحلة منشورة مطابقة'), 'the matching trip is offered inside the chat');
  assert.ok(h.includes("A.bookTrip('t1')"), 'the offer carries the existing inline seat-booking action');
  const t1Before = appState().trips.find(t => t.id === 't1');
  el('ts-t1').value = '1';
  A.bookTrip('t1');
  assert.ok(html().includes("A.confirmTripBooking('t1')"), 'inline price confirmation appears (existing flow)');
  A.confirmTripBooking('t1');
  const st = appState();
  const b = st.bookings.find(x => x.tripId === 't1' && x.passengerId === 'u-pass1' && x.id !== 'b3');
  assert.ok(b, 'booking created into the published trip');
  assert.equal(b.status, 'accepted');
  const t1After = st.trips.find(t => t.id === 't1');
  assert.equal(t1After.bookedSeats, t1Before.bookedSeats + 1, 'the seat was taken on the trip');
  A.chatReset();
});

/* ---------- W10) Profile screen ---------- */
test('W10: profile — read-only user number, validated editable rows, photo, no «رقم موثوق»', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('profile');
  let h = html();
  assert.ok(h.includes('المعلومات الشخصية'), 'profile screen renders');
  assert.ok(h.includes('رقم المستخدم') && h.includes('0785555555'), 'read-only user number = the account phone');
  assert.ok(!h.includes('رقم موثوق'), 'NO «رقم موثوق» concept anywhere on the screen');
  assert.ok((h.match(/غير مضاف/g) || []).length >= 2, 'dob + gender start as «غير مضاف»');
  // dob via the inline editor
  A.profileEdit('dob');
  assert.ok(html().includes('id="pf-dob"'), 'dob editor opens inline');
  el('pf-dob').value = '1995-03-04';
  A.profileSaveField('dob');
  assert.equal(userOf('u-pass1').dob, '1995-03-04', 'dob persisted on the user record');
  assert.ok(html().includes('1995-03-04'), 'dob shown on the row');
  // gender via the inline select
  A.profileEdit('gender');
  el('pf-gender').value = 'أنثى';
  A.profileSaveField('gender');
  assert.equal(userOf('u-pass1').gender, 'أنثى', 'gender persisted');
  // invalid email: rejected, nothing changes
  A.profileEdit('email');
  el('pf-email').value = 'not-an-email';
  alerts.length = 0;
  A.profileSaveField('email');
  assert.equal(userOf('u-pass1').email, 'passenger@barq.jo', 'invalid email rejected');
  assert.ok(alerts.length >= 1, 'rejection explained');
  // duplicate email: rejected too
  A.profileEdit('email');
  el('pf-email').value = 'driver@barq.jo';
  A.profileSaveField('email');
  assert.equal(userOf('u-pass1').email, 'passenger@barq.jo', 'another account\'s email rejected');
  // short phone: rejected
  A.profileEdit('phone');
  el('pf-phone').value = '123';
  A.profileSaveField('phone');
  assert.equal(userOf('u-pass1').phone, '0785555555', 'invalid phone rejected');
  // name saves (and is reverted so later suites keep the seed name)
  A.profileEdit('name');
  el('pf-name').value = 'ليان العمري المعدّلة';
  A.profileSaveField('name');
  assert.equal(userOf('u-pass1').name, 'ليان العمري المعدّلة', 'name persisted');
  A.profileEdit('name');
  el('pf-name').value = 'ليان العمري';
  A.profileSaveField('name');
  assert.equal(userOf('u-pass1').name, 'ليان العمري', 'name reverted');
  // photo: small data URL accepted and rendered; oversized rejected
  assert.equal(A.attachProfilePhoto('data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='), true, 'small photo accepted');
  assert.ok(userOf('u-pass1').photo.startsWith('data:image/png'), 'photo stored on the user record');
  assert.ok(html().includes('<img class="pf-avatar"'), 'avatar renders the photo');
  const big = 'data:image/png;base64,' + 'A'.repeat(300000);
  assert.equal(A.attachProfilePhoto(big), false, 'oversized photo rejected (~200KB cap)');
  assert.ok(userOf('u-pass1').photo.startsWith('data:image/png') && userOf('u-pass1').photo.length < 1000, 'photo unchanged after rejection');
  // the driver reaches the SAME profile screen from his «القائمة»
  A.logout();
  login('driver@barq.jo', 'driver123');
  A.setTab('menu');
  assert.ok(html().includes("A.setTab('profile')"), 'driver menu carries «المعلومات الشخصية»');
  A.setTab('profile');
  h = html();
  assert.ok(h.includes('رقم المستخدم') && h.includes('0771111111'), 'driver profile shows his user number');
  assert.ok(!h.includes('رقم موثوق'), 'driver profile has no «رقم موثوق» either');
  A.logout();
});

/* ---------- W11) Rebook after the v26 home cleanup ---------- */
test('W11: no home rebook cards in v26; repeat lives on the «حجوزاتي» cards and still prefills', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  assert.ok(!html().includes('رحلتك المعتادة') && !html().includes('رحلتك الأخيرة'), 'v26 home carries no last-trip/usual-route cards');
  A.logout();
  // A fresh user completes the SAME route twice through the real flows.
  A.register({ preventDefault() {}, target: {
    name: { value: 'مسافر v25' }, phone: { value: '0795555525' },
    email: { value: 'v25user@barq.jo' }, password: { value: 'v25pass' } } });
  const uidNew = appState().users.find(u => u.email === 'v25user@barq.jo').id;
  for (let i = 0; i < 2; i++) {
    A.setTab('home');
    A.submitBook({ preventDefault() {}, target: bookFormStub() });
    const bk = appState().bookings[0];
    assert.equal(bk.passengerId, uidNew);
    A.logout();
    login('driver@barq.jo', 'driver123');
    A.driverAccept(bk.id);
    A.completeBooking(bk.id);
    assert.equal(appState().bookings.find(x => x.id === bk.id).status, 'completed');
    A.logout();
    login('v25user@barq.jo', 'v25pass');
  }
  A.setTab('home');
  assert.ok(!html().includes('رحلتك المعتادة'), 'even after 2 completed same-route trips the home has no usual-route card (v26)');
  // Repeat booking is on the completed booking's card in «حجوزاتي»…
  A.setTab('mybookings');
  const done = appState().bookings.find(b => b.passengerId === uidNew && b.status === 'completed');
  assert.ok(html().includes(`A.repeatBooking('${done.id}')`), 'completed booking card carries «🔁 كرر الحجز»');
  // …and it still prefills the booking card with the same route.
  A.repeatBooking(done.id);
  const h = html();
  const fromBlock = h.slice(h.indexOf('id="bk-from"'), h.indexOf('</select>', h.indexOf('id="bk-from"')));
  assert.ok(fromBlock.includes('value="mafraq" selected'), 'repeat prefill: من = المفرق on the booking card');
  A.logout();
});
