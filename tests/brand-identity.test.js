/* BARQ v15 brand-identity tests (§21, 2026-12-04): the owner SET the
   identity himself — primary ROYAL BLUE, secondary WHITE, modern simple
   professional commercial look. Pins:
   B1) css/style.css defines the royal-blue token --royal:#1d4ed8 and the
       header + primary-button rules use it as a SOLID colour; the retired
       cyan→blue gradient (and its hexes / --navy / --cyan tokens) is gone
       from the stylesheet entirely
   B2) the demo-accounts panel is a LIGHT royal-tinted card, not the old
       heavy dark navy block
   B3) passenger/driver shells render the fixed BOTTOM tab bar (same
       A.setTab handlers, icon + label buttons); the ADMIN shell does NOT
       render it and keeps its top .tabs
   B4) the bottom-nav CSS is a white fixed bar, centred at the app
       max-width, with the active tab in royal blue
   Harness mirrors tests/ux-polish.test.js (one shared app instance). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const css = fs.readFileSync(path.join(root, 'css', 'style.css'), 'utf8');

/* Extract the declaration block of the FIRST rule whose selector starts at
   `sel` (e.g. 'header.top{', '.btn{') — enough for token/rule pinning. */
function ruleBlock(sel) {
  const i = css.indexOf(sel);
  assert.ok(i >= 0, `rule ${sel} exists in style.css`);
  const open = css.indexOf('{', i);
  const close = css.indexOf('}', open);
  return css.slice(open + 1, close);
}

test('B1: royal-blue token drives header and primary buttons; gradient chrome retired', () => {
  assert.ok(css.includes('--royal:#1d4ed8'), 'royal-blue primary token --royal:#1d4ed8 defined');
  const header = ruleBlock('header.top{');
  assert.ok(header.includes('background:var(--royal)'), 'header is solid royal blue');
  assert.ok(!header.includes('linear-gradient'), 'header carries no gradient');
  const btn = ruleBlock('\n.btn{');
  assert.ok(btn.includes('background:var(--royal)'), '.btn is solid royal blue');
  const accent = ruleBlock('.btn-accent{');
  assert.ok(accent.includes('background:var(--royal)'), '.btn-accent is solid royal blue');
  assert.ok(!accent.includes('linear-gradient'), '.btn-accent carries no gradient');
  const cyan = ruleBlock('.btn-cyan{');
  assert.ok(cyan.includes('background:var(--royal)'), '.btn-cyan is solid royal blue');
  assert.ok(!css.includes('linear-gradient'), 'no linear-gradient anywhere in the stylesheet');
  assert.ok(!css.includes('#00b7e6') && !css.includes('#0a6cff'), 'old cyan/blue gradient hexes gone');
  assert.ok(!css.includes('accent-grad'), 'old --accent-grad token gone');
  assert.ok(!css.includes('var(--cyan)') && !css.includes('var(--navy)'), 'old --cyan/--navy tokens gone');
});

test('B2: demo-accounts panel is a light royal-tinted card', () => {
  const demo = ruleBlock('.demo-accts{');
  assert.ok(demo.includes('background:var(--royal-soft)'), 'demo panel uses the light royal tint');
  assert.ok(!demo.includes('#0a1f44') && !demo.includes('var(--royal-deep)'),
    'demo panel is not a heavy dark block');
});

test('B4: bottom-nav CSS — white fixed bar, centred, royal active state', () => {
  const nav = ruleBlock('.bottom-nav{');
  assert.ok(nav.includes('position:fixed') && nav.includes('bottom:0'), 'bar is fixed to the bottom');
  assert.ok(nav.includes('background:#fff'), 'bar surface is white (the secondary colour)');
  assert.ok(nav.includes('max-width:1080px'), 'bar is centred within the app max-width on desktop');
  const active = ruleBlock('.bnav-btn.active{');
  assert.ok(active.includes('color:var(--royal)'), 'active tab is royal blue');
});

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
const html = () => el('app').innerHTML;
function login(identifier, password) {
  A.login({ preventDefault() {}, target: { identifier: { value: identifier }, password: { value: password } } });
}

test('B3: passenger shell renders the bottom tab bar; admin shell keeps top tabs', () => {
  login('passenger@barq.jo', 'pass123');
  const p = html();
  assert.ok(p.includes('class="bottom-nav"'), 'passenger shell renders .bottom-nav');
  assert.ok(p.includes('bnav-btn'), 'bottom-nav buttons carry icon+label structure');
  assert.ok(p.includes('<span class="bnav-ic"><svg class="ic"'), 'home tab icon split into .bnav-ic (v25: inline SVG icon set, no emoji in nav)');
  assert.ok(p.includes('<span class="bnav-lb">حجوزاتي</span>'), 'tab label split into .bnav-lb');
  assert.ok(p.includes(`onclick="A.setTab('home')"`), 'same A.setTab handler for home');
  // v24 nav restructure: the bar itself carries EXACTLY the four owner-ordered
  // tabs; the removed destinations (parcels, driver application) keep their
  // A.setTab handlers inside the «القائمة» menu screen.
  const bar = p.slice(p.indexOf('class="bottom-nav"'), p.indexOf('</nav>'));
  assert.equal((bar.match(/bnav-btn/g) || []).length, 4, 'passenger bar has exactly 4 tabs');
  for (const lb of ['الرئيسية', 'الرحلات المنشورة', 'حجوزاتي', 'القائمة'])
    assert.ok(bar.includes(`<span class="bnav-lb">${lb}`), 'bar tab present: ' + lb);
  A.setTab('menu');
  const m = html();
  assert.ok(m.includes(`onclick="A.setTab('parcels')"`), 'same A.setTab handler for parcels (via «القائمة»)');
  assert.ok(m.includes(`onclick="A.setTab('driver')"`), 'same A.setTab handler for driver (via «القائمة»)');
  A.setTab('home');
  A.logout();
  login('admin@barq.jo', 'admin123');
  const a = html();
  assert.ok(!a.includes('bottom-nav'), 'admin shell does NOT render the bottom tab bar');
  assert.ok(a.includes('class="tabs"'), 'admin shell keeps its top .tabs layout');
  A.logout();
});
