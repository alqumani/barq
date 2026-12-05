/* BARQ v17 — official administrative hierarchy tests (2026-12-04):
   G1) data integrity: js/geo-data.js (generated from data/geo-hierarchy.json,
       نظام التقسيمات الإدارية 2000) — 6 governorates / 28 liwas / 65 areas /
       702 localities; الرمثا is a liwa inside محافظة إربد; every locality has
       a 4-part path key and a numeric estimated distance
   G2) cascade booking: Amman → لواء الجامعة → منطقة صويلح → الجبيهة الغربية
       (seeded estimate 10 km → tier +1) prices 6.00 end-to-end, stores the
       path + locality name, and renders the locality on the passenger card
   G3) a >30 km locality (الجيزة, 32 km) goes pending_quote with NO price
   G4) admin distance override (state.geoDistances) changes the price of the
       same cascade booking (10 km → 20 km override → 7.00), and reset
       restores the estimate
   G5) legacy zone-based bookings keep working unchanged (submit + render)
   G6) dispatch: a driver who picked the pickup locality in his work areas
       gets the +20 locality-match bonus (same as a zone pick)
   G7) parcels store cascade paths too (pricing stays size/weight-based)
   Harness mirrors tests/ui-cleanup.test.js, plus js/geo-data.js loaded BEFORE
   js/app.js (as index.html does). Run: node --test tests/geo-hierarchy.test.js */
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
require('../js/geo-data.js');
require('../js/maps.js'); // inert while no key is configured (G1–G7); G8–G10 install a fake key + API
const seedState = globalThis.BARQ_seedState();
seedState.users.forEach(u => { if (u.driver && u.driver.subscription) u.driver.subscription.end = '2027-12-31'; });
global.localStorage.setItem('barq_state_v1', JSON.stringify(seedState));
// NOTE: js/config.js is intentionally NOT loaded -> sync off, local state rules.
require('../js/app.js');

const A = globalThis.A;
const D = globalThis.BARQ_DISPATCH;
const GEO = globalThis.BARQ_GEO;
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
const SWEILEH = { gov: 'محافظة العاصمة', liwa: 'لواء الجامعة', area: 'منطقة صويلح', locality: 'الجبيهة الغربية' };
const SWEILEH_KEY = [SWEILEH.gov, SWEILEH.liwa, SWEILEH.area, SWEILEH.locality].join('|');
/* v26: the booking cascade lives in the LOCATION SHEET now. Drive it through
   the real sheet actions, exactly like the UI (open → pick each level →
   confirm). The bk-* stubs are mirrored with the picked values because the
   harness's captureBookForm reads them (in a real browser the sheet's own
   state is what confirm writes from — the stubs stand in for it). */
function driveSheet(gov, liwa, area, locality) {
  A.openSheet('pickup');
  A.sheetCrumb('Gov'); // back to the governorate level regardless of preselection
  A.sheetPickName(gov);
  A.sheetPickName(liwa);
  A.sheetPickName(area);
  A.sheetPickName(locality);
  el('bk-gov-p').value = gov; el('bk-liwa-p').value = liwa;
  el('bk-area-p').value = area; el('bk-loc-p').value = locality;
  A.sheetConfirm();
}
function cascadeSubmitFields(p) {
  return {
    pickupGov: { value: p.gov }, pickupLiwa: { value: p.liwa }, pickupArea: { value: p.area }, pickupLocality: { value: p.locality },
    deliveryGov: { value: 'محافظة جرش' }, deliveryLiwa: { value: 'لواء قصبة جرش' }, deliveryArea: { value: 'منطقة جرش' }, deliveryLocality: { value: 'جرش' }
  };
}

/* ---------- G1) Data integrity ---------- */
test('G1: geo data integrity — counts, Ramtha under Irbid, keys and distances', () => {
  assert.equal(GEO.governorates.length, 6, 'six governorates');
  let liwas = 0, areas = 0, localities = 0;
  for (const g of GEO.governorates) for (const l of g.liwas) { liwas++; for (const a of l.areas) { areas++; localities += a.localities.length; } }
  assert.equal(liwas, 28); assert.equal(areas, 65); assert.equal(localities, 702);
  assert.equal(GEO.flat.length, 702, 'flat list covers every locality');
  const irbid = GEO.governorates.find(g => g.name === 'محافظة إربد');
  assert.ok(irbid.liwas.some(l => l.name === 'لواء الرمثا'), 'الرمثا is a liwa inside محافظة إربد');
  assert.ok(!GEO.governorates.some(g => g.name.includes('الرمثا')), 'الرمثا is NOT a governorate');
  for (const f of GEO.flat) {
    assert.equal(f.key.split('|').length, 4, 'path key has 4 parts: ' + f.key);
    assert.equal(f.key, [f.gov, f.liwa, f.area, f.locality].join('|'));
    assert.ok(typeof f.km === 'number' && f.km >= 0, 'numeric estimated distance for ' + f.key);
  }
  const sweileh = GEO.flat.find(f => f.key === SWEILEH_KEY);
  assert.ok(sweileh, 'Sweileh path exists');
  assert.equal(sweileh.km, 10, 'صويلح area seeded estimate is 10 km (tier +1 band)');
  const jizeh = GEO.flat.find(f => f.locality === 'الجيزة' && f.area === 'منطقة الجيزة');
  assert.ok(jizeh.km > 30, 'الجيزة seeded beyond 30 km (custom tier)');
  const ramtha = GEO.flat.find(f => f.locality === 'الرمثا');
  assert.equal(ramtha.ref, 'الرمثا', 'Ramtha localities measure from Ramtha centre');
});

/* ---------- G2) Sheet cascade booking prices by locality distance ---------- */
test('G2: sheet cascade booking Amman→الجامعة→صويلح→الجبيهة الغربية prices 6.00 and stores the path', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  const h0 = html();
  assert.ok(!h0.includes('id="bk-gov-p"') && !h0.includes('id="bk-pzone"'), 'v26: no cascade/zone selects on the card — locations open in the sheet');
  assert.ok(h0.includes('A.openSheet('), 'the من/إلى rows open the location sheet');
  // Route first (resets the cascade to the origin centre's governorate)
  el('bk-from').value = 'amman'; A.bookRouteChange('from');
  el('bk-gov-p').value = 'محافظة العاصمة'; // mirror the preselection the route change made (harness stubs are read by every capture)
  el('bk-to').value = 'jerash'; A.bookRouteChange('to');
  // The sheet opens with the route centre's governorate pre-chosen (breadcrumb)
  A.openSheet('pickup');
  const hs = html();
  assert.ok(hs.includes('sheet-list') && hs.includes('لواء الجامعة'), 'sheet lists the governorate\'s liwas');
  assert.ok(hs.includes('محافظة العاصمة'), 'breadcrumb shows the pre-chosen governorate');
  A.sheetClose();
  driveSheet(SWEILEH.gov, SWEILEH.liwa, SWEILEH.area, SWEILEH.locality);
  assert.ok(html().includes('عمّان ← الجبيهة الغربية'), 'the card من row shows the chosen path summary (plain names)');
  A.previewBook();
  const hp = html();
  assert.ok(hp.includes('المسافة من المركز: 10 كم'), 'preview summary shows the locality distance');
  assert.ok(hp.includes('الإجمالي: 6 د.أ'), 'preview total = 5 + 1 (tier sub) = 6.00');
  A.submitBook({ preventDefault() {}, target: Object.assign({
    fromId: { value: 'amman' }, toId: { value: 'jerash' },
    pickupAddress: { value: 'الجبيهة الغربية – قرب الجامعة الأردنية' },
    datetime: { value: '2026-12-06T09:00' }, seats: { value: '1' }, paymentMethod: { value: 'cash' } },
    cascadeSubmitFields(SWEILEH)) });
  const b = appState().bookings[0];
  assert.equal(b.pickupPath.locality, 'الجبيهة الغربية');
  assert.equal(b.pickupPath.key, SWEILEH_KEY);
  assert.equal(b.pickupLocality, 'الجبيهة الغربية', 'locality display name stored');
  assert.equal(b.deliveryPath.locality, 'جرش');
  assert.equal(b.pickupZoneId, null, 'path bookings carry no legacy zone id');
  assert.equal(b.price_snapshot.total, 6, 'final price = 6.00 by locality distance (10 km → +1)');
  A.setTab('mybookings');
  const hm = html();
  assert.ok(hm.includes('الجبيهة الغربية'), 'passenger card shows the locality name');
  assert.ok(hm.includes('منطقة صويلح'), 'passenger card shows the area too');
  A.logout();
});

/* ---------- G3) >30 km locality → pending_quote ---------- */
test('G3: cascade booking from الجيزة (>30 km) goes pending_quote with no automatic price', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  el('bk-from').value = 'amman'; A.bookRouteChange('from');
  el('bk-to').value = 'zarqa'; A.bookRouteChange('to');
  driveSheet('محافظة العاصمة', 'لواء الجيزة', 'منطقة الجيزة', 'الجيزة');
  A.submitBook({ preventDefault() {}, target: {
    fromId: { value: 'amman' }, toId: { value: 'zarqa' },
    pickupGov: { value: 'محافظة العاصمة' }, pickupLiwa: { value: 'لواء الجيزة' }, pickupArea: { value: 'منطقة الجيزة' }, pickupLocality: { value: 'الجيزة' },
    pickupAddress: { value: '' }, datetime: { value: '2026-12-06T10:00' }, seats: { value: '1' }, paymentMethod: { value: 'cash' } } });
  const b = appState().bookings[0];
  assert.equal(b.status, 'pending_quote', 'custom tier waits for an admin-approved quote');
  assert.equal(b.price_snapshot, null, 'no automatic price is invented');
  assert.equal(b.pickupPath.locality, 'الجيزة');
  A.logout();
});

/* ---------- G7) Parcels store cascade paths ---------- */
test('G7: parcel submitted via cascade stores pickup/delivery paths', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('parcels');
  assert.ok(html().includes('id="pc-gov-p"'), 'parcel form renders the cascade too');
  A.submitParcel({ preventDefault() {}, target: Object.assign({
    fromId: { value: 'amman' }, toId: { value: 'jerash' },
    size: { value: 'small' }, weightKg: { value: '2' }, description: { value: 'كتب وملابس' }, category: { value: 'طرد عام' },
    recipientName: { value: 'منى العمري' }, recipientPhone: { value: '0798888888' }, ackProhibited: { checked: true } },
    cascadeSubmitFields(SWEILEH)) });
  const p = appState().parcels[0];
  assert.equal(p.pickupPath.locality, 'الجبيهة الغربية');
  assert.equal(p.pickupPath.key, SWEILEH_KEY);
  assert.equal(p.deliveryPath.locality, 'جرش');
  assert.equal(p.pickupZoneId, null);
  assert.equal(p.price_snapshot.total, 5, 'parcel price stays route/size/weight-based (5.00), paths are location data');
  A.logout();
});

/* ---------- G4) Admin override changes the price ---------- */
test('G4: admin distance override (20 km) reprices the same cascade booking to 7.00; reset restores', () => {
  const idx = GEO.flat.findIndex(f => f.key === SWEILEH_KEY);
  assert.ok(idx >= 0);
  login('admin@barq.jo', 'admin123');
  A.setAdminTab('geo');
  const h = html();
  assert.ok(h.includes('التقسيم الإداري الرسمي'), 'admin geo tab has the hierarchy tree browser');
  assert.ok(h.includes('الجبيهة الغربية'), 'tree lists the locality');
  assert.ok(h.includes('تقديرية'), 'seeded distances are badged تقديرية in admin');
  el('gd-in-' + idx).value = '20';
  A.geoDistSave(idx);
  assert.equal(appState().geoDistances[SWEILEH_KEY], 20, 'override stored in the synced state');
  assert.ok(html().includes('معدّلة من الإدارة'), 'overridden locality loses the تقديرية badge');
  A.logout();
  // Same cascade booking as G2 — now priced from the 20 km override (tier outer +2)
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  el('bk-from').value = 'amman'; A.bookRouteChange('from');
  el('bk-to').value = 'jerash'; A.bookRouteChange('to');
  driveSheet(SWEILEH.gov, SWEILEH.liwa, SWEILEH.area, SWEILEH.locality);
  A.submitBook({ preventDefault() {}, target: Object.assign({
    fromId: { value: 'amman' }, toId: { value: 'jerash' }, pickupAddress: { value: '' },
    datetime: { value: '2026-12-06T11:00' }, seats: { value: '1' }, paymentMethod: { value: 'cash' } },
    cascadeSubmitFields(SWEILEH)) });
  const b = appState().bookings[0];
  assert.equal(b.price_snapshot.total, 7, 'override 20 km → tier +2 → total 7.00');
  A.logout();
  // Reset returns the locality to its seeded estimate
  login('admin@barq.jo', 'admin123');
  A.geoDistReset(idx);
  assert.equal(appState().geoDistances[SWEILEH_KEY], undefined, 'reset removes the override');
  A.logout();
});

/* ---------- G5) Legacy zone bookings unchanged ---------- */
test('G5: legacy zone-based booking still submits, prices and renders as before', () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  el('bk-from').value = 'amman'; A.bookRouteChange('from'); // route change clears any stale cascade path
  A.submitBook({ preventDefault() {}, target: {
    fromId: { value: 'amman' }, toId: { value: 'jerash' },
    pickupZoneId: { value: 'z-sweileh' }, dropoffZoneId: { value: 'z-jerash-base' },
    pickupAddress: { value: 'صويلح – الشارع الرئيسي' },
    datetime: { value: '2026-12-06T12:00' }, seats: { value: '1' }, paymentMethod: { value: 'cash' } } });
  const b = appState().bookings[0];
  assert.equal(b.pickupZoneId, 'z-sweileh');
  assert.equal(b.pickupPath, null, 'legacy submissions stay path-less');
  assert.equal(b.price_snapshot.total, 6, 'legacy zone pricing unchanged (5 + 1)');
  A.setTab('mybookings');
  const h = html();
  assert.ok(h.includes('مركز عمّان (المحطة)'), 'seed zone-based booking b1 still renders its zone name');
  assert.ok(h.includes('صويلح'), 'the new legacy booking renders its plain zone name');
  A.logout();
});

/* ---------- G8–G10) Maps vs cascade — v26 reversal ----------
   History: v18–v22 made a booking PIN's measured road distance WIN over the
   division distance (the §18–§28 pin contract, with its latency races).
   v26 (owner's order: the map is for trip TRACKING only) removes the pin
   from booking entirely: G8/G10 now pin the NEW contract — with a live map
   stack measuring a different distance, booking pricing still comes from
   the pickup locality's division distance, and no pin action/slot exists.
   The fake DMS below stays installed to prove booking never consults it. */
class FakeDMS19 {
  // Instance method — js/maps.js calls new DistanceMatrixService().getDistanceMatrix(...)
  getDistanceMatrix(req, cb) {
    const respond = () => cb({ rows: [{ elements: [{ status: 'OK', distance: { value: FakeDMS19.meters } }] }] }, 'OK');
    if (FakeDMS19.delayMs) setTimeout(respond, FakeDMS19.delayMs); else respond();
  }
}
FakeDMS19.meters = 22000; FakeDMS19.delayMs = 0;
function installFakeMaps(meters, delayMs) {
  FakeDMS19.meters = meters; FakeDMS19.delayMs = delayMs || 0;
  globalThis.BARQ_CONFIG = { GOOGLE_MAPS_API_KEY: 'TEST_KEY_1234567890abcdef' };
  globalThis.google = { maps: {
    Map: class { constructor() {} setCenter() {} addListener() {} },
    Marker: class { constructor(o) { this._pos = o.position; } addListener() {}
      getPosition() { const p = this._pos; return { lat: () => p.lat, lng: () => p.lng }; }
      setPosition(p) { this._pos = p; } },
    Geocoder: class { geocode(req, cb) { cb([{ formatted_address: 'عنوان وهمي من الخريطة' }], 'OK'); } },
    DistanceMatrixService: FakeDMS19, TravelMode: { DRIVING: 'DRIVING' } } };
}
const tick = (ms) => new Promise(r => setTimeout(r, ms || 50));

test('G9: cascade (maps on) prices by the locality — «حسب التقسيم الإداري»', async () => {
  installFakeMaps(22000, 0); // maps available — booking must still ignore them (v26: map = tracking only)
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  el('bk-from').value = 'amman'; A.bookRouteChange('from');
  el('bk-to').value = 'jerash'; A.bookRouteChange('to');
  driveSheet(SWEILEH.gov, SWEILEH.liwa, SWEILEH.area, SWEILEH.locality);
  A.previewBook();
  const hp = html();
  assert.ok(hp.includes('المسافة من المركز: 10 كم — حسب التقسيم الإداري'), 'the division distance is the source');
  assert.ok(hp.includes('الإجمالي: 6 د.أ'), 'locality tier: 10 km -> +1 -> 6.00');
  A.logout();
});

test('G8: v26 — no pin path exists in booking; the division distance prices even with a live map measuring differently', async () => {
  installFakeMaps(22000, 0); // a map measurement WOULD say 22 km (tier +2) — booking must never consult it
  assert.equal(A.mapSetPin, undefined, 'the pin-storage action was removed with the booking pin picker');
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  assert.ok(!html().includes('barq-map-slot'), 'no map slot in the booking path even with a key configured');
  assert.ok(!html().includes('حدّد موقع الاستلام على الخريطة'), 'no pin picker wording in the booking path');
  el('bk-from').value = 'amman'; A.bookRouteChange('from');
  el('bk-to').value = 'jerash'; A.bookRouteChange('to');
  driveSheet(SWEILEH.gov, SWEILEH.liwa, SWEILEH.area, SWEILEH.locality);
  A.previewBook();
  const hp = html();
  assert.ok(hp.includes('المسافة من المركز: 10 كم — حسب التقسيم الإداري'), 'preview prices from the division distance');
  assert.ok(!hp.includes('عبر الخريطة'), 'no map source line in booking pricing');
  assert.ok(hp.includes('الإجمالي: 6 د.أ'), 'preview total follows the locality tier: 10 km -> +1 -> 6.00 (not the map 22 km)');
  A.submitBook({ preventDefault() {}, target: Object.assign({
    fromId: { value: 'amman' }, toId: { value: 'jerash' }, pickupAddress: { value: '' },
    datetime: { value: '2026-12-06T13:00' }, seats: { value: '1' }, paymentMethod: { value: 'cash' } },
    cascadeSubmitFields(SWEILEH)) });
  const b = appState().bookings[0];
  assert.equal(b.price_snapshot.total, 6, 'submitted booking priced from the division distance too');
  assert.equal(b.pickupLat, null, 'booking carries no pin coords');
  assert.equal(b.pickupLng, null);
  A.logout();
});

test('G10: v26 — a >30 km locality goes pending_quote; no map measurement can override the division distance', async () => {
  installFakeMaps(5000, 0); // a map measurement WOULD say 5 km — irrelevant: booking never measures
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  el('bk-from').value = 'amman'; A.bookRouteChange('from');
  el('bk-to').value = 'zarqa'; A.bookRouteChange('to');
  driveSheet('محافظة العاصمة', 'لواء الجيزة', 'منطقة الجيزة', 'الجيزة');
  A.submitBook({ preventDefault() {}, target: {
    fromId: { value: 'amman' }, toId: { value: 'zarqa' },
    pickupGov: { value: 'محافظة العاصمة' }, pickupLiwa: { value: 'لواء الجيزة' }, pickupArea: { value: 'منطقة الجيزة' }, pickupLocality: { value: 'الجيزة' },
    pickupAddress: { value: '' }, datetime: { value: '2026-12-06T14:00' }, seats: { value: '1' }, paymentMethod: { value: 'cash' } } });
  const b = appState().bookings[0];
  assert.equal(b.status, 'pending_quote', 'division distance 32 km -> custom tier -> pending_quote');
  assert.equal(b.price_snapshot, null, 'no automatic price for the custom tier');
  A.logout();
});

/* ---------- G6) Dispatch locality bonus ---------- */
test('G6: dispatch gives +20 to a driver who picked the pickup locality (same as a zone pick)', () => {
  const base = { id: 'dx', verification: 'approved', subscriptionActive: true, accepting: true,
    baseCenterId: 'amman', zonesServed: [], routes: [], availableSeats: 4, rating: null };
  const req = { fromId: 'amman', toId: 'jerash', datetime: '2026-12-06T09:00', seats: 1, pickupZoneId: null, pickupPathKey: SWEILEH_KEY };
  const without = D.scoreDriver(Object.assign({}, base, { localitiesServed: [] }), req);
  const withLoc = D.scoreDriver(Object.assign({}, base, { localitiesServed: [SWEILEH_KEY] }), req);
  assert.ok(without.eligible && withLoc.eligible, 'locality picks do not gate eligibility');
  assert.equal(withLoc.score, without.score + 20, 'locality match adds exactly the zone-match bonus');
  assert.ok(withLoc.reasons.some(r => r.includes('يخدم حي/تجمع الاستلام')), 'reason names the locality match');
});
