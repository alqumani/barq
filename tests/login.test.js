/* BARQ login identifier check — owner request 2026-12-04: login accepts the
   account EMAIL or its PHONE number with the same password.
   Drives the exact lookup the app uses (P.findUserByIdentifier in js/pricing.js,
   called from A.login in js/app.js) against the real seeded users, and mirrors
   A.login's accept/reject rule: user found AND password matches.
   Run: node --test tests/login.test.js */
const test = require('node:test');
const assert = require('node:assert/strict');

global.self = globalThis; // seed.js attaches BARQ_seedState to its root (self in browser)
const P = require('../js/pricing.js');
require('../js/seed.js');

const users = globalThis.BARQ_seedState().users;
// Exactly A.login's rule: lookup by identifier, then compare the password.
function tryLogin(identifier, password) {
  const u = P.findUserByIdentifier(users, identifier);
  return (u && u.password === password) ? u : null;
}

test('login by email works (admin demo account)', () => {
  const u = tryLogin('admin@barq.jo', 'admin123');
  assert.ok(u);
  assert.equal(u.id, 'u-admin');
  assert.equal(u.role, 'admin');
});

test('login by email is trimmed and case-insensitive', () => {
  const u = tryLogin('  Admin@BARQ.jo ', 'admin123');
  assert.ok(u);
  assert.equal(u.id, 'u-admin');
});

test('login by seeded phone works (admin 0790000000)', () => {
  const u = tryLogin('0790000000', 'admin123');
  assert.ok(u);
  assert.equal(u.id, 'u-admin');
});

test('login by phone works in international 962-prefixed forms', () => {
  for (const form of ['962790000000', '+962790000000', '+962 79 000 0000', '00962790000000', '0790-000-000']) {
    const u = tryLogin(form, 'admin123');
    assert.ok(u, 'expected login to succeed for phone form: ' + form);
    assert.equal(u.id, 'u-admin');
  }
});

test('login by phone works for a seeded driver account', () => {
  const u = tryLogin('0771111111', 'driver123');
  assert.ok(u);
  assert.equal(u.id, 'u-driver1');
  const u2 = tryLogin('962771111111', 'driver123');
  assert.ok(u2);
  assert.equal(u2.id, 'u-driver1');
});

test('wrong password is rejected (email and phone alike)', () => {
  assert.equal(tryLogin('admin@barq.jo', 'wrong-pass'), null);
  assert.equal(tryLogin('0790000000', 'admin124'), null);
  assert.equal(tryLogin('962790000000', ''), null);
});

test('unknown identifier is rejected without a match', () => {
  assert.equal(tryLogin('nobody@barq.jo', 'admin123'), null);
  assert.equal(tryLogin('0799999999', 'admin123'), null);
  assert.equal(tryLogin('', 'admin123'), null);
  assert.equal(P.findUserByIdentifier(users, 'admin@other.jo'), null);
});

/* ---------- App-level login flow (real js/app.js behind a DOM stub) ----------
   Live re-test findings fixed 2026-12-04:
     a) a failed login reported via alert(), which never surfaces in the
        PWA/webview — the failure looked silent. Now an INLINE error stored
        in ui.loginError and painted into #login-error on the login card.
     b) after login the app restored whatever tab a previous session/login
        had left open. Now login (and registration auto-login) always lands
        on the role's home/default tab. */
const elements2 = new Map();
function el2(id) {
  if (!elements2.has(id)) elements2.set(id, { id, value: '', innerHTML: '', textContent: '', style: {}, tagName: 'DIV' });
  return elements2.get(id);
}
const store2 = new Map();
global.localStorage = {
  getItem: k => (store2.has(k) ? store2.get(k) : null),
  setItem: (k, v) => store2.set(k, String(v)),
  removeItem: k => store2.delete(k)
};
global.document = { getElementById: el2, activeElement: null, visibilityState: 'visible', addEventListener() {} };
global.window = globalThis;
let alertCalls = 0;
global.alert = () => { alertCalls++; };
global.confirm = () => true;
global.prompt = () => null;

require('../js/dispatch.js');
require('../js/analytics.js');
const seed2 = globalThis.BARQ_seedState();
seed2.users.forEach(u => { if (u.driver && u.driver.subscription) u.driver.subscription.end = '2027-12-31'; });
global.localStorage.setItem('barq_state_v1', JSON.stringify(seed2));
// NOTE: js/config.js intentionally NOT loaded -> sync off, local state rules.
require('../js/app.js');

const A2 = globalThis.A;
const html2 = () => el2('app').innerHTML;
const LOGIN_MSG = 'بيانات الدخول غير صحيحة — تحقق من البريد الإلكتروني أو رقم الهاتف وكلمة المرور وحاول مجدداً';
function login2(identifier, password) {
  A2.login({ preventDefault() {}, target: { identifier: { value: identifier }, password: { value: password } } });
}

test('failed login: inline error is set and rendered — no alert()', () => {
  alertCalls = 0;
  login2('passenger@barq.jo', 'wrong-pass');
  assert.equal(alertCalls, 0, 'login failure must not use alert()');
  // Painted inline immediately (no re-render needed, typed values survive)
  assert.equal(el2('login-error').textContent, LOGIN_MSG);
  assert.equal(el2('login-error').style.display, '');
  // And the state survives a re-render: the login view HTML contains the message
  globalThis.BARQ_render();
  assert.ok(html2().includes('id="login-error"'), 'login card renders the inline error container');
  assert.ok(html2().includes(LOGIN_MSG), 'login view HTML contains the inline error message');
  assert.ok(!html2().includes('حجز رحلة'), 'still logged out on the login screen');
});

test('editing a login field clears the inline error', () => {
  login2('passenger@barq.jo', 'wrong-pass');
  assert.equal(el2('login-error').textContent, LOGIN_MSG);
  A2.loginFieldEdit();
  assert.equal(el2('login-error').textContent, '');
  assert.equal(el2('login-error').style.display, 'none');
  globalThis.BARQ_render();
  assert.ok(!html2().includes(LOGIN_MSG), 'error state cleared — re-rendered login has no message');
});

test('successful passenger login clears the error and lands on the home/booking tab', () => {
  login2('passenger@barq.jo', 'wrong-pass');
  assert.equal(el2('login-error').textContent, LOGIN_MSG);
  login2('passenger@barq.jo', 'pass123');
  assert.ok(html2().includes('ابحث عن رحلات'), 'passenger lands on the booking/home tab (v26: the home IS the booking card)');
  assert.ok(html2().includes('class="bnav-btn active" onclick="A.setTab(\'home\')"'), 'home tab is the active tab');
  assert.ok(!html2().includes(LOGIN_MSG), 'error cleared on successful login');
  A2.logout();
});

test('driver login lands on the driver home — not the tab a previous login left open', () => {
  login2('passenger@barq.jo', 'pass123');
  A2.setTab('parcels'); // leave a non-default tab open, then log out
  A2.logout();
  login2('driver@barq.jo', 'driver123');
  assert.ok(html2().includes('أرباحي المحصّلة'), 'approved driver lands on his driver home (v25: the «واجهة السائق» heading label was removed — the driver KPIs mark his home)');
  assert.ok(html2().includes('class="bnav-btn active" onclick="A.setTab(\'driver\')"'), 'driver tab is the active tab');
  assert.ok(!html2().includes('طلب أمانة جديد'), 'the previously open parcels tab was NOT restored');
  A2.logout();
});

test('admin login lands on the admin dashboard — not a previously open admin tab', () => {
  login2('admin@barq.jo', 'admin123');
  A2.setAdminTab('users');
  assert.ok(!html2().includes('<div class="grid g4">'), 'users tab is not the dashboard');
  A2.logout();
  login2('admin@barq.jo', 'admin123');
  assert.ok(html2().includes('لوحة تحكم BARQ'), 'admin shell renders');
  assert.ok(html2().includes('<div class="grid g4">'), 'admin lands on the dashboard KPIs, not the users tab');
  A2.logout();
});

test('registration auto-login lands on the passenger home tab', () => {
  login2('passenger@barq.jo', 'pass123');
  A2.setTab('support'); // stray tab left open by an earlier session in this page
  A2.logout();
  A2.register({ preventDefault() {}, target: {
    name: { value: 'مستخدم فحص الهبوط' }, phone: { value: '0791234567' },
    email: { value: 'landing-check@test.jo' }, password: { value: 'test1234' } } });
  assert.ok(html2().includes('ابحث عن رحلات'), 'new account lands on the booking/home tab (v26: the home IS the booking card)');
  assert.ok(html2().includes('class="bnav-btn active" onclick="A.setTab(\'home\')"'), 'home tab is the active tab');
  A2.logout();
});
