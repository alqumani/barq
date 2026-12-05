/* BARQ UI cleanup tests — owner screenshot review 2026-12-04:
     1) the three explanatory info boxes (distance-pricing explainer, CliQ
        explainer, geo-mode status) are removed from passenger AND driver views
     2) the pickup-method selector («طريقة الاستلام»: من المركز / من المنزل) is
        removed from the booking form — pickup = center + zone + exact address,
        stored bookings keep pickupType 'center' as the internal default
     3) zone labels in passenger/driver UI are PLAIN area names only (no center
        name, no type word, no distance, no surcharge suffix); admin labels
        stay fully detailed
   Loads the REAL js/app.js behind the same minimal DOM/localStorage stub as
   tests/bugfix.test.js and drives the actual window.A handlers.
   Run: node --test tests/ui-cleanup.test.js */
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

require('../js/pricing.js');
require('../js/dispatch.js');
require('../js/analytics.js');
require('../js/seed.js');
const seedState = globalThis.BARQ_seedState();
seedState.users.forEach(u => { if (u.driver && u.driver.subscription) u.driver.subscription.end = '2027-12-31'; });
global.localStorage.setItem('barq_state_v1', JSON.stringify(seedState));
// NOTE: js/config.js is intentionally NOT loaded -> sync off, local state rules.
require('../js/app.js');

const A = globalThis.A;
const appState = () => JSON.parse(global.localStorage.getItem('barq_state_v1'));
const html = () => el('app').innerHTML;
function login(identifier, password) {
  A.login({ preventDefault() {}, target: { identifier: { value: identifier }, password: { value: password } } });
}
function selectBlock(id) {
  const h = html(); const i = h.indexOf(`id="${id}"`);
  assert.ok(i >= 0, 'select #' + id + ' rendered');
  return h.slice(i, h.indexOf('</select>', i));
}

/* Distinctive fragments of the three removed info boxes + the geo-mode value */
const BOX_FRAGMENTS = [
  'تسعيرة المسافات (من مركز المدينة)',          // (a) distance-pricing explainer heading
  'النطاق الفرعي حتى 15 كم',                     // (a) distance-pricing explainer body
  'المنصة لا تستلم أجرة رحلتك منك أبداً',        // (b) passenger CliQ explainer body
  'وضع احتساب رسوم المناطق الحالي',              // (c) geo-mode status box
  'per_pickup_only'                              // internal geo_mode value — never for passengers/drivers
];

/* ---------- 1) Info boxes gone from the passenger booking screen ---------- */
test('passenger UI: the three info boxes and the geo-mode value are not rendered', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  const h = html();
  for (const frag of BOX_FRAGMENTS) assert.ok(!h.includes(frag), 'passenger home must not contain: ' + frag);
  A.setTab('parcels');
  const hp = html();
  for (const frag of BOX_FRAGMENTS) assert.ok(!hp.includes(frag), 'passenger parcels must not contain: ' + frag);
  A.setTab('mybookings');
  assert.ok(!html().includes('per_pickup_only'), 'passenger bookings must not leak geo_mode');
  A.logout();
});

/* ---------- 1b) Info boxes gone from the driver screen too ---------- */
test('driver UI: the CliQ explainer card and the other boxes are not rendered', () => {
  login('driver@barq.jo', 'driver123'); // approved driver
  A.setTab('driver');
  const h = html();
  for (const frag of BOX_FRAGMENTS) assert.ok(!h.includes(frag), 'driver view must not contain: ' + frag);
  assert.ok(!h.includes('الدفع عبر CliQ — كيف يعمل في برق'), 'driver CliQ explainer card removed');
  assert.ok(!h.includes('لا يوجد تكامل CliQ تلقائي في هذه النسخة'), 'driver CliQ explainer body removed');
  A.logout();
});

/* ---------- 2) No pickup-method selector; booking still works end-to-end ---------- */
test('booking form: no pickup-method selector, and a subzone booking still prices 6.00 end-to-end', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  const h = html();
  assert.ok(!h.includes('طريقة الاستلام'), 'pickup-method label removed');
  assert.ok(!h.includes('id="bk-ptype"'), 'pickup-method select removed');
  assert.ok(!h.includes('من المنزل / موقعي'), 'door option removed');
  assert.ok(h.includes('id="bk-addr"'), 'exact-address field kept');
  assert.ok(h.includes('عنوان الاستلام الدقيق'), 'exact-address label kept');
  // Submit exactly as the NEW form does — the submitted form has NO pickupType field at all.
  A.submitBook({ preventDefault() {}, target: {
    fromId: { value: 'amman' }, toId: { value: 'jerash' },
    pickupZoneId: { value: 'z-sweileh' }, dropoffZoneId: { value: 'z-jerash-base' },
    pickupAddress: { value: 'صويلح – الشارع الرئيسي' },
    datetime: { value: '2026-12-06T08:00' }, seats: { value: '1' }, paymentMethod: { value: 'cash' } } });
  const b = appState().bookings[0];
  assert.equal(b.pickupZoneId, 'z-sweileh');
  assert.equal(b.price_snapshot.total, 6, 'subzone pickup still priced 5 + 1 = 6.00');
  assert.equal(b.pickupType, 'center', 'internal default pickup_type stored');
  assert.equal(b.pickupAddress, 'صويلح – الشارع الرئيسي');
  A.logout();
});

/* ---------- 2b) Historical bookings (incl. old 'door' ones) render plainly ---------- */
test('historical bookings render: plain area name + address, no «من المركز»/«من المنزل» wording', () => {
  login('pass2@barq.jo', 'pass123'); // owns seed booking b2: pickupType 'door', zone z-mgheer, with address
  A.setTab('mybookings');
  const h = html();
  assert.ok(h.includes('مغير السرحان'), 'plain pickup area name shown');
  assert.ok(h.includes('مغير السرحان – الشارع الرئيسي، منزل 12'), 'stored exact address still shown');
  assert.ok(!h.includes('من المركز'), 'no «من المركز» wording');
  assert.ok(!h.includes('من المنزل'), 'no «من المنزل» wording');
  A.logout();
  // The same historical booking on the DRIVER incoming/accepted list is plain too
  login('driver@barq.jo', 'driver123'); // b2 is accepted by u-driver1
  A.setTab('driver');
  const hd = html();
  assert.ok(hd.includes('مغير السرحان'), 'driver sees the plain area name');
  assert.ok(!hd.includes('من المركز') && !hd.includes('من المنزل'), 'driver sees no pickup-method wording');
  A.logout();
});

/* ---------- 3) Zone option labels are plain names in passenger forms ---------- */
test('zone selects: passenger/driver option labels are plain area names only', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  for (const id of ['bk-pzone', 'bk-dzone']) {
    const block = selectBlock(id);
    assert.ok(!block.includes('فرعي'), id + ': no type word');
    assert.ok(!block.includes('أساسي'), id + ': no type word');
    assert.ok(!block.includes('خارجي'), id + ': no type word');
    assert.ok(!block.includes('حتى'), id + ': no distance text');
    assert.ok(!block.includes('كم'), id + ': no km text');
    assert.ok(!block.includes('+1') && !block.includes('+2') && !block.includes('+0'), id + ': no surcharge suffix');
    assert.ok(!block.includes(' — '), id + ': no « (center — tier …) » suffix');
    assert.ok(!block.includes('د.أ'), id + ': no currency suffix');
  }
  assert.ok(selectBlock('bk-pzone').includes('>مغير السرحان</option>'), 'pickup option is exactly the plain name');
  assert.ok(selectBlock('bk-pzone').includes('>مركز المفرق</option>'), 'base-zone option is exactly its plain name');
  A.setTab('parcels');
  for (const id of ['pc-pzone', 'pc-dzone']) {
    const block = selectBlock(id);
    assert.ok(!block.includes('فرعي') && !block.includes('حتى') && !block.includes(' — '), id + ': parcel options are plain too');
  }
  assert.ok(selectBlock('pc-pzone').includes('>مغير السرحان</option>'), 'parcel pickup option is exactly the plain name');
  A.logout();
});

/* ---------- 3b) …but the price preview still shows the numeric surcharge line ---------- */
test('price transparency kept: preview breakdown still shows the numeric zone fee in the total', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  const setEl = (id, v) => { el(id).value = v; };
  setEl('bk-from', 'amman'); A.bookRouteChange('from');
  setEl('bk-to', 'jerash'); A.bookRouteChange('to');
  setEl('bk-pzone', 'z-sweileh'); // subzone, +1
  A.previewBook();
  const h = html();
  assert.ok(h.includes('رسوم منطقة الاستلام فقط (1)'), 'breakdown keeps the numeric surcharge line');
  assert.ok(h.includes('الإجمالي: 6 د.أ'), 'preview total = 6.00');
  A.logout();
});

/* ---------- 3c) Admin labels stay fully detailed ---------- */
test('admin UI: zone labels stay detailed (type, km, surcharge) and geo settings remain', () => {
  login('admin@barq.jo', 'admin123');
  A.setAdminTab('geo');
  const h = html();
  assert.ok(h.includes('فرعي (حتى 15 كم — +1)'), 'admin geo keeps the derived tier label with distance + surcharge');
  assert.ok(h.includes('تسعيرة المسافات المعتمدة'), 'admin geo keeps the distance-pricing policy note');
  assert.ok(h.includes('كم'), 'admin geo keeps distances');
  A.setAdminTab('pricing');
  assert.ok(html().includes('per_pickup_only'), 'admin pricing keeps the geo-mode setting');
  A.logout();
});
