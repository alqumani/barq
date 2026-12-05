/* BARQ v24 tests (2026-12-05) — the owner's nav restructure + add-ons:
   N1) PASSENGER BAR: exactly 4 tabs — الرئيسية / الرحلات المنشورة / حجوزاتي /
       القائمة — in that order, and nothing else.
   N2) NO TOGGLE: the راكب/سائق switch is gone from both shells and A.setMode
       no longer exists; the shell is chosen by the logged-in account.
   N3) PASSENGER MENU: «القائمة» holds حسابي (المعلومات الشخصية، نقاطي with the
       live balance, العناوين المفضلة, أماناتي, الإشعارات), خدمات (التقديم
       كسائق), الدعم (الدعم والمساعدة) and a final تسجيل الخروج row.
   N4) MENU ROUTING: every menu row's target renders its real view, and a
       menu-owned view highlights the «القائمة» tab.
   N5) BADGE: an unread notification puts the count badge on the «القائمة»
       tab AND on the menu's الإشعارات row; opening الإشعارات clears it.
   N6) DRIVER SHELL: bar of 4 (الرئيسية / الرحلات المنشورة / رحلاتي / القائمة),
       driver home keeps «احجز مقعداً» + «أرسل أمانة» entries that open the
       standard booking/parcel forms for his own account.
   N7) DRIVER MENU: مستحقاتي (dues view), ملف السائق وسيارتي (profile/vehicle/
       work settings), العناوين المفضلة, الإشعارات, الدعم, تسجيل الخروج.
   N8) IDENTITY ROUTING: a passenger applies from «القائمة», the admin
       approves, and the SAME account then lands in the driver shell.
   N9) FAVOURITES: add → persisted in synced state + listed; empty label or
       address rejected; delete removes.
   N10) FAVOURITES CAP: the 11th favourite is rejected (max 10 per user).
   N11) FAVOURITE USE: «استخدام كعنوان استلام» opens the booking form with
       the pickup ADDRESS TEXT prefilled (passenger shell and driver shell).
   Harness mirrors tests/v23-owner-package.test.js (one shared app instance,
   sequential tests; alerts are captured instead of shown). */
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
const appState = () => JSON.parse(global.localStorage.getItem('barq_state_v1'));
const html = () => el('app').innerHTML;
const userOf = id => appState().users.find(u => u.id === id);
function login(identifier, password) {
  A.login({ preventDefault() {}, target: { identifier: { value: identifier }, password: { value: password } } });
}
function barHtml() {
  const h = html();
  return h.slice(h.indexOf('class="bottom-nav"'), h.indexOf('</nav>'));
}
function barLabels() {
  return [...barHtml().matchAll(/<span class="bnav-lb">(.*?)<\/span>/g)]
    .map(m => m[1].replace(/<[^>]*>/g, '').trim());
}
function favForm(label, address) {
  return { preventDefault() {}, target: { label: { value: label }, address: { value: address } } };
}

/* ---------- N1) Passenger bar: exactly the four owner tabs, in order ---------- */
test('N1: passenger bottom bar renders exactly الرئيسية / الرحلات المنشورة / حجوزاتي / القائمة', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  assert.equal((barHtml().match(/bnav-btn/g) || []).length, 4, 'exactly 4 tab buttons');
  assert.deepEqual(barLabels(), ['الرئيسية', 'الرحلات المنشورة', 'حجوزاتي', 'القائمة'], 'the four labels in the owner order');
  assert.ok(!barHtml().includes('الأمانات') && !barHtml().includes('الإشعارات') && !barHtml().includes('الدعم'),
    'removed destinations are no longer on the bar');
});

/* ---------- N2) The manual راكب/سائق toggle is gone ---------- */
test('N2: no راكب/سائق toggle in either shell; A.setMode no longer exists', () => {
  assert.equal(typeof A.setMode, 'undefined', 'the manual shell-switch action was deleted');
  assert.ok(!html().includes('A.setMode'), 'no setMode handler anywhere in the passenger shell');
  assert.ok(!html().includes('>راكب</button>') && !html().includes('>سائق</button>'), 'no راكب/سائق toggle buttons');
  A.logout();
  login('driver@barq.jo', 'driver123');
  assert.ok(!html().includes('A.setMode'), 'no setMode handler anywhere in the driver shell');
  A.logout();
});

/* ---------- N3) Passenger menu contents ---------- */
test('N3: «القائمة» holds account/services/support sections + live points + logout', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('menu');
  const m = html();
  for (const sec of ['حسابي', 'خدمات', 'الدعم'])
    assert.ok(m.includes(sec), 'section heading present: ' + sec);
  const rows = [
    ['المعلومات الشخصية', "A.setTab('profile')"], ['نقاطي', "A.setTab('points')"],
    ['العناوين المفضلة', "A.setTab('favorites')"], ['أماناتي', "A.setTab('parcels')"],
    ['الإشعارات', "A.setTab('notifs')"], ['التقديم كسائق', "A.setTab('driver')"],
    ['الدعم والمساعدة', "A.setTab('support')"], ['تسجيل الخروج', 'A.logout()']
  ];
  for (const [label, handler] of rows) {
    assert.ok(m.includes(label), 'menu row present: ' + label);
    assert.ok(m.includes(`onclick="${handler}"`), 'menu row routes via ' + handler);
  }
  assert.ok(m.includes('0 نقطة'), 'points row shows the live balance (seed passenger = 0)');
});

/* ---------- N4) Menu routing + «القائمة» stays highlighted ---------- */
test('N4: every menu destination renders its view and highlights «القائمة»', () => {
  const menuActive = `<button class="bnav-btn active" onclick="A.setTab('menu')">`;
  A.setTab('profile');
  assert.ok(html().includes('المعلومات الشخصية') && html().includes('ليان العمري'), 'profile view renders (v25: SVG icon instead of the 👤 emoji)');
  assert.ok(html().includes(menuActive), 'profile view highlights «القائمة»');
  A.setTab('points');
  assert.ok(html().includes('⭐ نقاطي'), 'points view renders');
  assert.ok(html().includes(menuActive), 'points view highlights «القائمة»');
  A.setTab('favorites');
  assert.ok(html().includes('♥ العناوين المفضلة'), 'favourites view renders');
  A.setTab('parcels');
  assert.ok(html().includes('id="pc-from"'), 'parcels view renders (أماناتي)');
  assert.ok(html().includes(menuActive), 'parcels view highlights «القائمة»');
  A.setTab('driver');
  assert.ok(html().includes('التقديم كسائق'), 'driver application view renders');
  A.setTab('support');
  assert.ok(html().includes('الدعم والشكاوى'), 'support view renders');
  A.setTab('notifs');
  assert.ok(html().includes('🔔 إشعاراتي'), 'notifications view renders');
  A.setTab('home');
  assert.ok(!html().includes(menuActive), 'home highlights الرئيسية, not «القائمة»');
});

/* ---------- N5) Unread badge on the «القائمة» tab + menu row ---------- */
test('N5: unread notification badges the «القائمة» tab and the menu row; opening clears it', () => {
  // Passenger books; the seed driver accepts -> passenger gets a notification.
  A.setTab('home');
  A.submitBook({ preventDefault() {}, target: {
    fromId: { value: 'mafraq' }, toId: { value: 'amman' },
    pickupZoneId: { value: 'z-mafraq-base' }, dropoffZoneId: { value: 'z-amman-base' },
    pickupAddress: { value: '' }, datetime: { value: '2026-12-07T09:00' },
    seats: { value: '1' }, paymentMethod: { value: 'cash' } } });
  const bk = appState().bookings[0];
  A.logout();
  login('driver@barq.jo', 'driver123');
  A.driverAccept(bk.id);
  A.logout();
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  assert.ok(barHtml().includes('<span class="badge bad">1</span>'), 'unread count badge on the «القائمة» tab');
  A.setTab('menu');
  const m = html();
  const row = m.slice(m.indexOf('الإشعارات'));
  assert.ok(row.includes('<span class="badge bad">1</span>'), 'unread count badge on the menu الإشعارات row');
  A.setTab('notifs'); // opening marks all read (existing behaviour)
  assert.ok(html().includes('قُبل حجزك'), 'the notification itself is listed');
  A.setTab('home');
  assert.ok(!barHtml().includes('badge bad'), 'badge cleared after opening الإشعارات');
  A.logout();
});

/* ---------- N6) Driver shell: 4 tabs + book-as-passenger entries ---------- */
test('N6: driver bar has the 4 tabs; driver home books as a passenger', () => {
  login('driver@barq.jo', 'driver123');
  A.setTab('driver');
  assert.deepEqual(barLabels(), ['الرئيسية', 'الرحلات المنشورة', 'رحلاتي', 'القائمة'], 'driver bar labels in order');
  assert.ok(html().includes('أرباحي المحصّلة'), 'driver shell home (identity routing; v25 removed the «واجهة السائق» heading label)');
  assert.ok(html().includes('احجز مقعداً') && html().includes('أرسل أمانة'), 'driver home keeps the booking + parcel entries');
  A.setTab('book');
  assert.ok(html().includes('id="bk-from"') && html().includes('<h2>حجز رحلة</h2>'), 'standard booking form opens from the driver shell');
  A.setTab('parcels');
  assert.ok(html().includes('id="pc-from"'), 'standard parcel form opens from the driver shell');
  A.setTab('mytrips');
  assert.ok(html().includes('نشر رحلة جديدة'), '«رحلاتي» carries the publish form');
  assert.ok(html().includes('<h3>رحلاتي</h3>'), '«رحلاتي» lists his published trips');
});

/* ---------- N7) Driver menu: dues + profile reachable ---------- */
test('N7: driver «القائمة» reaches dues, driver profile, favourites, support, logout', () => {
  A.setTab('menu');
  const m = html();
  for (const [label, handler] of [
    ['ملف السائق وسيارتي', "A.setTab('driverprofile')"], ['مستحقاتي', "A.setTab('dues')"],
    ['العناوين المفضلة', "A.setTab('favorites')"], ['الإشعارات', "A.setTab('notifs')"],
    ['الدعم والمساعدة', "A.setTab('support')"], ['تسجيل الخروج', 'A.logout()']
  ]) {
    assert.ok(m.includes(label), 'driver menu row present: ' + label);
    assert.ok(m.includes(`onclick="${handler}"`), 'driver menu row routes via ' + handler);
  }
  A.setTab('dues');
  assert.ok(html().includes('id="dues-amount"'), 'dues view reachable via «القائمة» → «مستحقاتي»');
  assert.ok(html().includes(`<button class="bnav-btn active" onclick="A.setTab('menu')">`), 'dues view highlights «القائمة»');
  A.setTab('driverprofile');
  assert.ok(html().includes('ملف السائق وسيارتي') && html().includes('إعدادات عملي'), 'driver profile/vehicle/work view renders');
  A.logout();
});

/* ---------- N8) Identity routing after approval ---------- */
test('N8: passenger applies via «القائمة»; once approved, the same account lands in the driver shell', () => {
  const email = 'v24driver@barq.jo';
  A.register({ preventDefault() {}, target: {
    name: { value: 'سائق v24' }, phone: { value: '0795555524' },
    email: { value: email }, password: { value: 'v24pass' } } });
  const nu = appState().users.find(u => u.email === email);
  assert.ok(nu, 'registered');
  assert.deepEqual(barLabels(), ['الرئيسية', 'الرحلات المنشورة', 'حجوزاتي', 'القائمة'], 'new account starts in the passenger shell');
  A.setTab('menu');
  assert.ok(html().includes('التقديم كسائق'), 'application entry is in «القائمة»');
  A.setTab('driver');
  A.applyDriver({ preventDefault() {}, target: {
    baseCenterId: { value: 'mafraq' }, make: { value: 'هيونداي إلنترا' }, plate: { value: '20-77777' },
    year: { value: '2022' }, capacity: { value: '4' }, idNumber: { value: '9901020304' },
    licenseNo: { value: 'L24' }, licenseExpiry: { value: '2028-01-01' }, vehicleLicenseExpiry: { value: '2027-06-01' } } });
  assert.equal(userOf(nu.id).driver.verification, 'pending', 'application stored as pending');
  A.setTab('home');
  assert.ok(!html().includes('أرباحي المحصّلة'), 'pending applicant still sees the passenger shell (no driver home)');
  A.logout();
  login('admin@barq.jo', 'admin123');
  A.approveDriver(nu.id, true);
  A.logout();
  login(email, 'v24pass');
  assert.ok(html().includes('أرباحي المحصّلة'), 'approved account lands in the driver shell on login (driver-home KPIs)');
  const lbl = barLabels();
  assert.deepEqual(lbl.slice(0, 3), ['الرئيسية', 'الرحلات المنشورة', 'رحلاتي'], 'driver bar after approval');
  assert.ok(lbl[3].startsWith('القائمة'), 'fourth tab is «القائمة» (an approval-notice badge count may ride on it)');
  A.logout();
});

/* ---------- N9) Favourites: add / persist / validate / delete ---------- */
test('N9: favourites add persists in state, empty fields rejected, delete removes', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('favorites');
  const before = (userOf('u-pass1').favorites || []).length;
  A.addFavorite(favForm('البيت', 'المفرق – حي الحسين، شارع 12'));
  const favs = userOf('u-pass1').favorites;
  assert.equal(favs.length, before + 1, 'favourite persisted in the synced state');
  assert.equal(favs[favs.length - 1].label, 'البيت');
  assert.equal(favs[favs.length - 1].address, 'المفرق – حي الحسين، شارع 12');
  assert.ok(html().includes('البيت') && html().includes('استخدام كعنوان استلام'), 'favourite listed with its use action');
  alerts.length = 0;
  A.addFavorite(favForm('   ', 'عنوان ما'));
  A.addFavorite(favForm('الشغل', '   '));
  assert.equal(userOf('u-pass1').favorites.length, before + 1, 'empty label/address rejected');
  assert.equal(alerts.length, 2, 'both rejections explained to the user');
  const id = userOf('u-pass1').favorites[userOf('u-pass1').favorites.length - 1].id;
  A.deleteFavorite(id);
  assert.equal(userOf('u-pass1').favorites.length, before, 'delete removes the favourite');
  assert.ok(!html().includes('المفرق – حي الحسين، شارع 12'), 'deleted favourite no longer listed');
});

/* ---------- N10) Favourites cap of 10 ---------- */
test('N10: the 11th favourite is rejected (cap 10 per user)', () => {
  for (let i = 1; i <= 10; i++) A.addFavorite(favForm('عنوان ' + i, 'مكان ' + i));
  assert.equal(userOf('u-pass1').favorites.length, 10, 'ten favourites stored');
  alerts.length = 0;
  A.addFavorite(favForm('الحادي عشر', 'مكان إضافي'));
  assert.equal(userOf('u-pass1').favorites.length, 10, 'cap enforced at 10');
  assert.ok(alerts.some(a => a.includes('10')), 'cap rejection mentions the limit');
  for (const f of [...userOf('u-pass1').favorites]) A.deleteFavorite(f.id);
  assert.equal(userOf('u-pass1').favorites.length, 0, 'cleanup: all favourites deleted');
});

/* ---------- N11) Favourite use prefills the booking pickup address ---------- */
test('N11: «استخدام كعنوان استلام» prefills the booking pickup address (both shells)', () => {
  A.addFavorite(favForm('البيت', 'المفرق – حي الحسين، شارع 12'));
  const fav = userOf('u-pass1').favorites[0];
  A.useFavorite(fav.id);
  assert.ok(html().includes('id="bk-addr"'), 'booking form is open');
  assert.ok(html().includes('value="المفرق – حي الحسين، شارع 12"'), 'pickup address text prefilled (passenger shell)');
  A.logout();
  login('driver@barq.jo', 'driver123');
  A.setTab('favorites');
  A.addFavorite(favForm('الموقف', 'الزرقاء – المجمع القديم'));
  const dfav = appState().users.find(u => u.email === 'driver@barq.jo').favorites[0];
  A.useFavorite(dfav.id);
  assert.ok(html().includes('id="bk-addr"') && html().includes('value="الزرقاء – المجمع القديم"'),
    'pickup address text prefilled (driver shell booking form)');
  A.logout();
});
