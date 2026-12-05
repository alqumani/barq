/* BARQ Google Maps integration tests (owner-approved preparation, 2026-12-04):
   M0) the seven centers carry the seeded Jordan coordinates
   M1) key gating — the shipped config carries the owner's key (v18); helpers
       are inert with an empty key and live with the shipped key (against a
       stubbed fake google.maps — no real network calls to Google)
   M2) v26: the booking path has NO pin UI even with the key configured; a
       booking carries null coords and prices from the zone's stored distance
       (the map is tracking-only now — the pre-v26 pin-override contract was
       removed by the owner's v26 order)
   M3) pricing uses the zone's stored distance_km (13 km → +1)
       and the summary names the zone data as the source
   M4) live driver location: honest «لم يشارك السائق موقعه بعد» before sharing;
       after the driver shares + a fix lands, the passenger card carries the
       tracking map slot (driver marker) and the last-update age
   M5) v26: the parcel form has no pin slots either; parcels carry null coords
   M6) key removed again → NO map UI anywhere (zero visible change)
   M8) §26+§28: Google distance + geocoding go through the JS API library
       services (instance methods on google.maps.DistanceMatrixService /
       Geocoder) — NEVER the Google HTTP JSON endpoints, which reject
       referrer-restricted keys. When Google succeeds, fetch is never touched;
       when Google denies, the SAME measurement falls back to the free OSRM /
       Nominatim HTTP services (§28) and resolves THEIR result; when both
       fail it resolves null (Google's status stays recorded)
   M9) §27 (module level, unchanged): a FAILED measurement surfaces its
       status — distanceKm/geocode record BARQ_MAPS.lastDistanceStatus /
       lastGeocodeStatus (service-level REQUEST_DENIED, and element-level
       ZERO_RESULTS when the service says OK). v26 app level: the booking
       path has no pin section and no fallback note — it simply prices from
       the zone/division data, whatever the map providers are doing
   M10) §28 (module level, unchanged): Google denies but OSRM measures
       22.4 km -> distanceKm resolves it with lastDistanceSource === 'osrm'.
       v26 app level: the booking preview does NOT use that measurement —
       booking pricing is the zone/division distance only
   Harness mirrors tests/ux-polish.test.js (one shared app instance, sequential). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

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

/* ---------- Fake google.maps (installed in M1, before any Maps use) ---------- */
class FakeMap { constructor(elm, opts) { this.el = elm; this.opts = opts; } setCenter() {} }
class FakeMarker {
  constructor(opts) { this._pos = opts.position; this.opts = opts; }
  addListener(ev, cb) { (this._l = this._l || {})[ev] = cb; }
  getPosition() { const p = this._pos; return { lat: () => p.lat, lng: () => p.lng }; }
  setPosition(p) { this._pos = (p && typeof p.lat === 'function') ? { lat: p.lat(), lng: p.lng() } : p; }
}
class FakeGeocoder { geocode(req, cb) { cb([{ formatted_address: 'عنوان وهمي من الخريطة — المفرق' }], 'OK'); } }
class FakeDMS {
  getDistanceMatrix(req, cb) {
    const respond = () => cb({ rows: [{ elements: [{ status: 'OK', distance: { value: FakeDMS.meters } }] }] }, 'OK');
    if (FakeDMS.delayMs) setTimeout(respond, FakeDMS.delayMs); else respond();
  }
}
FakeDMS.meters = 12000; // 12.0 km by default
FakeDMS.delayMs = 0;    // v19: optional latency — the real Distance Matrix is never synchronous

require('../js/pricing.js');
require('../js/dispatch.js');
require('../js/analytics.js');
require('../js/seed.js');
require('../js/maps.js');
// Pre-seed with subscriptions pushed far into the future (seed subs end Dec 2026).
const seedState = globalThis.BARQ_seedState();
seedState.users.forEach(u => { if (u.driver && u.driver.subscription) u.driver.subscription.end = '2027-12-31'; });
global.localStorage.setItem('barq_state_v1', JSON.stringify(seedState));
require('../js/app.js');

const A = globalThis.A;
const MAPS = globalThis.BARQ_MAPS;
const appState = () => JSON.parse(global.localStorage.getItem('barq_state_v1'));
const html = () => el('app').innerHTML;
function login(identifier, password) {
  A.login({ preventDefault() {}, target: { identifier: { value: identifier }, password: { value: password } } });
}
function registerUser(email) {
  A.register({ preventDefault() {}, target: {
    name: { value: 'راكب الخرائط' }, phone: { value: '0793333444' },
    email: { value: email }, password: { value: 'maps12345' } } });
}
function bookFields(over) {
  return Object.assign({
    fromId: { value: 'mafraq' }, toId: { value: 'amman' },
    pickupZoneId: { value: 'z-mafraq-base' }, dropoffZoneId: { value: 'z-amman-base' },
    pickupAddress: { value: '' }, datetime: { value: '2026-12-07T09:00' },
    seats: { value: '1' }, paymentMethod: { value: 'cash' }
  }, over || {});
}
function parcelFields(over) {
  return Object.assign({
    fromId: { value: 'mafraq' }, toId: { value: 'amman' },
    pickupZoneId: { value: 'z-mafraq-base' }, deliveryZoneId: { value: 'z-amman-base' },
    size: { value: 'small' }, weightKg: { value: '2' },
    description: { value: 'طرد خرائط' }, category: { value: 'طرد عام' }, photoName: { value: '' },
    recipientName: { value: 'مستلم الخرائط' }, recipientPhone: { value: '0794444555' },
    ackProhibited: { checked: true }
  }, over || {});
}
function setBookFormStubs(pzone) {
  el('bk-from').value = 'mafraq'; el('bk-to').value = 'amman';
  el('bk-pzone').value = pzone; el('bk-dzone').value = 'z-amman-base';
  el('bk-addr').value = ''; el('bk-dt').value = '2026-12-07T09:00';
  el('bk-seats').value = '1'; el('bk-pay').value = 'cash';
}

/* ---------- M0) Seeded center coordinates ---------- */
test('M0: the seven centers carry the seeded Jordan coordinates', () => {
  const cs = appState().centers;
  assert.equal(cs.length, 7);
  const mafraq = cs.find(c => c.id === 'mafraq');
  assert.equal(mafraq.lat, 32.3436); assert.equal(mafraq.lng, 36.2080);
  const amman = cs.find(c => c.id === 'amman');
  assert.equal(amman.lat, 31.9539); assert.equal(amman.lng, 35.9106);
  assert.ok(cs.every(c => typeof c.lat === 'number' && typeof c.lng === 'number'), 'every center has numeric lat/lng');
});

/* ---------- M1) Key gating + helper behaviour against the fake API ---------- */
test('M1: shipped config carries the owner key; helpers inert without a key, live with it', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'config.js'), 'utf8');
  assert.match(src, /GOOGLE_MAPS_API_KEY: '[A-Za-z0-9_-]{20,}'/, 'shipped config carries the owner Maps key (v18)');
  // Explicit empty key -> the gate is closed and every helper stays inert.
  globalThis.BARQ_CONFIG = { GOOGLE_MAPS_API_KEY: '' };
  assert.equal(MAPS.hasKey(), false, 'empty key -> hasKey false');
  assert.equal(await MAPS.load(), false, 'no key -> load resolves false');
  assert.equal(await MAPS.distanceKm({ lat: 32, lng: 36 }, { lat: 31, lng: 35 }), null, 'no key -> distance null');
  assert.equal(await MAPS.reverseGeocode(32, 36), null, 'no key -> geocode null');

  // The SHIPPED config itself (owner key plugged in, v18) + the API present (fake).
  delete require.cache[require.resolve('../js/config.js')];
  require('../js/config.js'); // sets window.BARQ_CONFIG (= globalThis) from the shipped file
  globalThis.google = { maps: { Map: FakeMap, Marker: FakeMarker, Geocoder: FakeGeocoder,
    DistanceMatrixService: FakeDMS, TravelMode: { DRIVING: 'DRIVING' } } };
  assert.equal(MAPS.hasKey(), true, 'shipped key configured -> hasKey true');
  assert.equal(await MAPS.load(), true, 'API present -> load resolves true');
  FakeDMS.meters = 12000;
  assert.equal(await MAPS.distanceKm({ lat: 32.3436, lng: 36.2080 }, { lat: 32.4, lng: 36.3 }), 12, 'Distance Matrix meters -> km');
  assert.equal(await MAPS.reverseGeocode(32.4, 36.3), 'عنوان وهمي من الخريطة — المفرق', 'reverse geocode returns the address');
  const picker = MAPS.createPinPicker({ fakeEl: true }, { center: { lat: 32.3436, lng: 36.2080 }, onChange() {} });
  assert.ok(picker && picker.marker, 'pin picker builds a map + draggable marker');
  picker.setPosition(32.5, 36.5);
  assert.deepEqual(picker.getPosition(), { lat: 32.5, lng: 36.5 }, 'picker tracks its pin position');
});

/* ---------- M2) v26: no pin in booking — null coords, zone pricing ---------- */
test('M2: booking path has no pin UI with the key on; booking carries null coords, zone pricing', async () => {
  login('passenger@barq.jo', 'pass123');
  setBookFormStubs('z-mafraq-base'); // base zone: stored distanceKm 0 -> tier +0
  FakeDMS.meters = 12000; // a map measurement WOULD say 12 km — booking must never consult it
  assert.equal(A.mapSetPin, undefined, 'the pin-storage action was removed (v26)');
  A.setTab('home');
  let h = html();
  assert.ok(!h.includes('barq-map-slot'), 'no map slot in the booking path even with a key');
  assert.ok(!h.includes('حدّد موقع الاستلام على الخريطة'), 'no pin picker wording in the booking path');
  A.previewBook();
  h = html();
  assert.ok(h.includes('المسافة من المركز: 0 كم — حسب بيانات المنطقة'), 'price summary names the zone data as the source');
  assert.ok(!h.includes('عبر الخريطة'), 'no map source line in booking pricing');
  assert.ok(h.includes('الإجمالي: 5 د.أ'), 'tier follows the ZONE distance: 0 km -> +0 -> total 5.00');
  A.submitBook({ preventDefault() {}, target: bookFields() });
  const b = appState().bookings[0];
  assert.equal(b.pickupLat, null, 'booking carries null pickup latitude (no pin exists)');
  assert.equal(b.pickupLng, null, 'booking carries null pickup longitude');
  assert.equal(b.price_snapshot.total, 5, 'the submitted booking is priced from the zone distance');
  global.__m2Booking = b.id;
  A.logout();
});

/* ---------- M3) No pin -> zone stored distance is the fallback ---------- */
test('M3: without a pin, pricing falls back to the zone stored distance_km', () => {
  registerUser('maps3@barq.jo'); // fresh passenger — no pin anywhere
  setBookFormStubs('z-mgheer'); // مغير السرحان: stored distanceKm 13 -> tier +1
  A.previewBook();
  const h = html();
  assert.ok(h.includes('المسافة من المركز: 13 كم — حسب بيانات المنطقة'), 'summary names the zone data as the source');
  assert.ok(h.includes('الإجمالي: 6 د.أ'), 'fallback tier: 13 km -> +1 -> total 6.00');
  A.submitBook({ preventDefault() {}, target: bookFields({ pickupZoneId: { value: 'z-mgheer' } }) });
  const b = appState().bookings[0];
  assert.equal(b.pickupLat, null, 'no pin -> booking carries null coords');
  assert.equal(b.pickupLng, null);
  assert.equal(b.price_snapshot.total, 6, 'fallback price confirmed at submit');
  A.logout();
});

/* ---------- M4) Live driver location ---------- */
test('M4: live location — honest not-shared state, then marker data after sharing', () => {
  const bkId = global.__m2Booking;
  login('driver@barq.jo', 'driver123');
  A.driverAccept(bkId);
  A.setTab('driver');
  assert.ok(html().includes('مشاركة موقعي أثناء الرحلة'), 'driver is offered the share toggle during an active trip');
  A.toggleLocationShare();
  assert.equal(appState().users.find(u => u.id === 'u-driver1').driver.sharingLocation, true, 'toggle persisted');
  A.logout();

  login('passenger@barq.jo', 'pass123');
  A.setTab('mybookings');
  assert.ok(html().includes('لم يشارك السائق موقعه بعد'), 'before any fix: honest not-shared message, no fake map');
  assert.ok(!html().includes('data-kind="track"'), 'no tracking map before sharing');
  A.logout();

  login('driver@barq.jo', 'driver123');
  assert.equal(A.updateMyLocation(32.3500, 36.2100), true, 'a location fix is accepted');
  const drv = appState().users.find(u => u.id === 'u-driver1');
  assert.equal(drv.driver.liveLocation.lat, 32.35, 'liveLocation stored on the driver');
  assert.equal(drv.driver.liveLocation.lng, 36.21);
  A.logout();

  login('passenger@barq.jo', 'pass123');
  A.setTab('mybookings');
  const h = html();
  assert.ok(h.includes('data-kind="track"'), 'tracking map slot rendered for the passenger');
  assert.ok(h.includes('data-driver-lat="32.35"'), 'driver marker carries the shared coords');
  assert.ok(h.includes('data-pickup-lat=""'), 'v26: new bookings carry no pickup pin, so the pickup marker is empty (historical pins still render)');
  assert.ok(h.includes('آخر تحديث'), 'last-update age is shown');
  A.logout();
});

/* ---------- M5) v26: no parcel pins ---------- */
test('M5: parcel form has no pin slots; the parcel carries null coords', async () => {
  login('passenger@barq.jo', 'pass123');
  A.setTab('parcels');
  const h = html();
  assert.ok(!h.includes('barq-map-slot'), 'no map slots in the parcel form even with a key');
  assert.ok(!h.includes('حدّد موقع'), 'no pin picker wording in the parcel form');
  A.submitParcel({ preventDefault() {}, target: parcelFields() });
  const p = appState().parcels[0];
  assert.equal(p.pickupLat, null); assert.equal(p.pickupLng, null);
  assert.equal(p.deliveryLat, null); assert.equal(p.deliveryLng, null);
  A.logout();
});

/* ---------- M6) No key -> zero visible change ---------- */
test('M6: with the key removed, no map UI renders anywhere', () => {
  globalThis.BARQ_CONFIG.GOOGLE_MAPS_API_KEY = '';
  assert.equal(MAPS.hasKey(), false);
  login('passenger@barq.jo', 'pass123');
  A.setTab('home');
  assert.ok(!html().includes('barq-map-slot'), 'booking form: no map slot without a key');
  assert.ok(!html().includes('حدّد موقع الاستلام على الخريطة'), 'booking form: no pin picker without a key');
  A.setTab('parcels');
  assert.ok(!html().includes('barq-map-slot'), 'parcel form: no map slots without a key');
  A.setTab('mybookings');
  assert.ok(!html().includes('data-kind="track"'), 'booking cards: no tracking map without a key');
  assert.ok(!html().includes('لم يشارك السائق موقعه بعد'), 'booking cards: no maps wording without a key');
  A.logout();
  globalThis.BARQ_CONFIG.GOOGLE_MAPS_API_KEY = 'TEST_KEY'; // restore
});

/* ---------- M7) v26: the key is present, a measurement is available — and
   the booking path still never consults it ---------- */
test('M7: booking ignores maps entirely — zone distance prices with a live map stack', async () => {
  login('passenger@barq.jo', 'pass123');
  setBookFormStubs('z-mgheer'); // zone distance 13 km -> tier +1 -> 6.00
  FakeDMS.meters = 30000; FakeDMS.delayMs = 0; // a measurement WOULD say 30 km (tier +2) — never consulted
  A.previewBook();
  const h = html();
  assert.ok(h.includes('المسافة من المركز: 13 كم — حسب بيانات المنطقة'), 'preview names the zone data, not the map');
  assert.ok(!h.includes('عبر الخريطة'), 'no map source line in the booking price');
  assert.ok(h.includes('الإجمالي: 6 د.أ'), 'zone tier: 13 km -> +1 -> 6.00 (not the map 30 km)');
  A.submitBook({ preventDefault() {}, target: bookFields({ pickupZoneId: { value: 'z-mgheer' } }) });
  const b = appState().bookings[0];
  assert.equal(b.price_snapshot.total, 6, 'submitted booking priced from the zone distance too');
  A.logout();
});

/* ---------- M8) §26+§28 — Google goes through the JS services (instance
   methods); fetch is reserved for the FREE fallback providers only.
   The owner's key is referrer-restricted: Google rejects it on ITS HTTP
   endpoints (REQUEST_DENIED, reproduced live), so Google is called ONLY via
   google.maps.DistanceMatrixService / google.maps.Geocoder as INSTANCE
   services (the §25 lesson: static-method fakes silently never invoke, so
   these fakes count constructions AND instance-method calls). §28: when
   Google resolves null, distanceKm falls back to OSRM and reverseGeocode
   to Nominatim over fetch — and ONLY then is fetch used. Both providers
   down -> null, never a throw, and Google's status stays recorded. */
test('M8: Google via JS services; OSRM/Nominatim fallback over fetch only when Google fails', async () => {
  class CountingDMS {
    constructor() { CountingDMS.constructed++; }
    getDistanceMatrix(req, cb) {
      CountingDMS.calls++; CountingDMS.lastReq = req;
      cb({ rows: [{ elements: [{ status: 'OK', distance: { value: 12000 } }] }] }, 'OK');
    }
  }
  CountingDMS.constructed = 0; CountingDMS.calls = 0; CountingDMS.lastReq = null;
  class CountingGeocoder {
    constructor() { CountingGeocoder.constructed++; }
    geocode(req, cb) { CountingGeocoder.calls++; CountingGeocoder.lastReq = req; cb([{ formatted_address: 'عنوان عبر خدمة JS' }], 'OK'); }
  }
  CountingGeocoder.constructed = 0; CountingGeocoder.calls = 0; CountingGeocoder.lastReq = null;

  const prevGoogle = globalThis.google;
  const prevFetch = global.fetch;
  const fetchCalls = [];
  let netDown = false;
  global.fetch = (url) => {
    const u = String(url); fetchCalls.push(u);
    if (netDown) return Promise.reject(new Error('offline in M8'));
    if (u.startsWith('https://router.project-osrm.org/'))
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ code: 'Ok', routes: [{ distance: 8500, duration: 900 }] }) });
    if (u.startsWith('https://nominatim.openstreetmap.org/'))
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ display_name: 'صويلح، عمّان، الأردن' }) });
    return Promise.reject(new Error('unexpected fetch in M8: ' + u));
  };
  globalThis.google = { maps: { Map: FakeMap, Marker: FakeMarker, Geocoder: CountingGeocoder,
    DistanceMatrixService: CountingDMS, TravelMode: { DRIVING: 'DRIVING' } } };
  try {
    assert.equal(MAPS.hasKey(), true, 'key present for the service-path test');
    assert.equal(await MAPS.load(), true, 'JS API present -> load true');

    // --- Google succeeds: results come from the JS services, fetch untouched.
    const km = await MAPS.distanceKm({ lat: 31.9539, lng: 35.9106 }, { lat: 32.0216, lng: 35.8402 });
    assert.equal(km, 12, 'distance resolves from the fake JS DistanceMatrixService');
    assert.ok(CountingDMS.constructed >= 1 && CountingDMS.calls >= 1, 'DistanceMatrixService INSTANCE method was actually invoked');
    assert.equal(CountingDMS.lastReq.travelMode, 'DRIVING', 'driving mode requested');
    assert.deepEqual(CountingDMS.lastReq.origins, [{ lat: 31.9539, lng: 35.9106 }], 'origin passed through');
    assert.deepEqual(CountingDMS.lastReq.destinations, [{ lat: 32.0216, lng: 35.8402 }], 'destination passed through');
    assert.equal(MAPS.lastDistanceSource, 'google', 'winning provider recorded: google');
    assert.equal(MAPS.lastDistanceStatus, 'OK', 'google status recorded');

    const addr = await MAPS.reverseGeocode(32.0216, 35.8402);
    assert.equal(addr, 'عنوان عبر خدمة JS', 'address resolves from the fake JS Geocoder');
    assert.ok(CountingGeocoder.constructed >= 1 && CountingGeocoder.calls >= 1, 'Geocoder INSTANCE method was actually invoked');
    assert.deepEqual(CountingGeocoder.lastReq.location, { lat: 32.0216, lng: 35.8402 }, 'geocode location passed through');
    assert.equal(MAPS.lastGeocodeSource, 'google', 'winning geocode provider recorded: google');

    assert.equal(fetchCalls.length, 0, 'Google-success path makes ZERO fetch calls — no Google HTTP endpoints, no fallback needed');

    // --- Google denies (§28 live state): OSRM takes over for distance.
    class DenyDMS { getDistanceMatrix(req, cb) { cb({}, 'REQUEST_DENIED'); } }
    class ZeroDMS { getDistanceMatrix(req, cb) { cb({ rows: [{ elements: [{ status: 'ZERO_RESULTS' }] }] }, 'OK'); } }
    class DenyGeocoder { geocode(req, cb) { cb([], 'REQUEST_DENIED'); } }
    globalThis.google.maps.DistanceMatrixService = DenyDMS;
    const okm = await MAPS.distanceKm({ lat: 31.9539, lng: 35.9106 }, { lat: 32.0216, lng: 35.8402 });
    assert.equal(okm, 8.5, 'Google denied -> OSRM distance resolves (8500 m -> 8.5 km)');
    assert.equal(fetchCalls.length, 1, 'exactly one fetch — the OSRM fallback');
    assert.ok(fetchCalls[0].startsWith('https://router.project-osrm.org/route/v1/driving/35.9106,31.9539;35.8402,32.0216'),
      'OSRM URL carries lng,lat pairs in order (center;pin)');
    assert.equal(MAPS.lastDistanceSource, 'osrm', 'winning provider recorded: osrm');
    assert.equal(MAPS.lastDistanceStatus, 'OSRM_OK', 'OSRM success status recorded');

    // Element-level Google failure falls back the same way.
    globalThis.google.maps.DistanceMatrixService = ZeroDMS;
    assert.equal(await MAPS.distanceKm({ lat: 31.9539, lng: 35.9106 }, { lat: 32.0216, lng: 35.8402 }), 8.5,
      'element ZERO_RESULTS -> OSRM distance too');
    assert.equal(MAPS.lastDistanceSource, 'osrm');

    // --- Geocoder denies: Nominatim takes over.
    globalThis.google.maps.Geocoder = DenyGeocoder;
    const naddr = await MAPS.reverseGeocode(32.0216, 35.8402);
    assert.equal(naddr, 'صويلح، عمّان، الأردن', 'Google denied -> Nominatim display_name resolves');
    assert.equal(MAPS.lastGeocodeSource, 'nominatim', 'winning geocode provider recorded: nominatim');
    assert.equal(MAPS.lastGeocodeStatus, 'NOMINATIM_OK', 'Nominatim success status recorded');
    assert.ok(fetchCalls.some(u => u.startsWith('https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=32.0216&lon=35.8402')),
      'Nominatim URL carries lat/lon + Arabic preference');

    // --- BOTH providers down: null, no throw, Google's status stays recorded.
    netDown = true;
    globalThis.google.maps.DistanceMatrixService = DenyDMS;
    assert.equal(await MAPS.distanceKm({ lat: 31.9, lng: 35.9 }, { lat: 32.0, lng: 35.8 }), null, 'both down -> distance null, no throw');
    assert.equal(MAPS.lastDistanceSource, null, 'no winning provider recorded');
    assert.equal(MAPS.lastDistanceStatus, 'REQUEST_DENIED', 'Google status kept as the actionable one when both fail');
    assert.equal(await MAPS.reverseGeocode(32.0, 35.8), null, 'both down -> geocode null, no throw');
    assert.equal(MAPS.lastGeocodeSource, null);
    assert.equal(MAPS.lastGeocodeStatus, 'REQUEST_DENIED', 'Google geocode status kept when both fail');
  } finally {
    globalThis.google = prevGoogle;
    global.fetch = prevFetch;
  }
});

/* ---------- M9) §27 — a failed measurement still surfaces its status at
   MODULE level (the maps module is untouched by v26). App level (v26):
   the booking path has no pin section and no fallback note at all — it
   prices from the zone data regardless of provider state. ------- */
test('M9: failed measurement records its status (module); booking has no note/pin section', async () => {
  class DenyDMS { getDistanceMatrix(req, cb) { cb({}, 'REQUEST_DENIED'); } }
  class ZeroDMS { getDistanceMatrix(req, cb) { cb({ rows: [{ elements: [{ status: 'ZERO_RESULTS' }] }] }, 'OK'); } }
  class DenyGeocoder { geocode(req, cb) { cb([], 'REQUEST_DENIED'); } }
  const maps = globalThis.google.maps;
  const prevDMS = maps.DistanceMatrixService, prevGeo = maps.Geocoder;
  try {
    // Helper level: service-level denial is recorded verbatim.
    maps.DistanceMatrixService = DenyDMS;
    assert.equal(await MAPS.distanceKm({ lat: 31.9539, lng: 35.9106 }, { lat: 32.0216, lng: 35.8402 }), null, 'denied distance still resolves null');
    assert.equal(MAPS.lastDistanceStatus, 'REQUEST_DENIED', 'service-level status recorded on BARQ_MAPS');
    // Element level: service OK + element ZERO_RESULTS -> the ELEMENT status is recorded.
    maps.DistanceMatrixService = ZeroDMS;
    assert.equal(await MAPS.distanceKm({ lat: 31.9, lng: 35.9 }, { lat: 32.0, lng: 35.8 }), null, 'element failure still resolves null');
    assert.equal(MAPS.lastDistanceStatus, 'ZERO_RESULTS', 'element-level status recorded when the service returns OK');
    // Geocoder status is recorded the same way.
    maps.Geocoder = DenyGeocoder;
    assert.equal(await MAPS.reverseGeocode(32.0, 35.8), null, 'denied geocode still resolves null');
    assert.equal(MAPS.lastGeocodeStatus, 'REQUEST_DENIED', 'geocode status recorded on BARQ_MAPS');
    maps.Geocoder = prevGeo;

    // App level (v26): providers denying changes NOTHING in the booking path —
    // there is no measurement, no pin section and no fallback note; the price
    // simply comes from the zone data, as it always does now.
    maps.DistanceMatrixService = DenyDMS;
    login('passenger@barq.jo', 'pass123');
    setBookFormStubs('z-mafraq-base'); // stored distanceKm 0 -> total 5.00
    A.previewBook();
    const h = html();
    assert.ok(!h.includes('تعذّر قياس مسافة الطريق'), 'no measurement-fallback note exists in the booking path any more');
    assert.ok(!h.includes('barq-map-slot'), 'no pin section in the booking path');
    assert.ok(h.includes('المسافة من المركز: 0 كم — حسب بيانات المنطقة'), 'zone source named in the summary');
    assert.ok(h.includes('الإجمالي: 5 د.أ'), 'zone price applies: 0 km -> +0 -> 5.00');
    A.logout();
  } finally {
    maps.DistanceMatrixService = prevDMS;
    maps.Geocoder = prevGeo;
  }
});

/* ---------- M10) §28 — the free fallback still works at MODULE level
   (the maps module is untouched: OSRM/Nominatim remain available to the
   tracking-era features). v26 app level: the booking preview does NOT use
   any of it — no OSRM pricing, no Nominatim address fill. */
test('M10: OSRM fallback resolves at module level; the booking preview ignores it', async () => {
  class DenyDMS { getDistanceMatrix(req, cb) { cb({}, 'REQUEST_DENIED'); } }
  class DenyGeocoder { geocode(req, cb) { cb([], 'REQUEST_DENIED'); } }
  const maps = globalThis.google.maps;
  const prevDMS = maps.DistanceMatrixService, prevGeo = maps.Geocoder;
  const prevFetch = global.fetch;
  global.fetch = (url) => {
    const u = String(url);
    if (u.startsWith('https://router.project-osrm.org/'))
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ code: 'Ok', routes: [{ distance: 22400, duration: 1500 }] }) });
    if (u.startsWith('https://nominatim.openstreetmap.org/'))
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ display_name: 'طريق المفرق، الأردن (نوميناتيم)' }) });
    return Promise.reject(new Error('unexpected fetch in M10: ' + u));
  };
  try {
    maps.DistanceMatrixService = DenyDMS;
    maps.Geocoder = DenyGeocoder;
    // Module level: the §28 fallback chain still delivers (tracking-era use).
    assert.equal(await MAPS.distanceKm({ lat: 32.3436, lng: 36.2080 }, { lat: 32.45, lng: 36.35 }), 22.4, 'OSRM distance resolves when Google denies');
    assert.equal(MAPS.lastDistanceSource, 'osrm', 'winning provider recorded: osrm');
    assert.equal(await MAPS.reverseGeocode(32.45, 36.35), 'طريق المفرق، الأردن (نوميناتيم)', 'Nominatim address resolves when Google denies');
    // App level (v26): the booking preview consults NONE of it.
    login('passenger@barq.jo', 'pass123');
    setBookFormStubs('z-mafraq-base'); // stored distanceKm 0 -> +0 (5.00)
    A.previewBook();
    const h = html();
    assert.ok(h.includes('المسافة من المركز: 0 كم — حسب بيانات المنطقة'), 'booking prices from the zone data');
    assert.ok(!h.includes('عبر الخريطة'), 'the OSRM measurement never reaches booking pricing');
    assert.ok(h.includes('الإجمالي: 5 د.أ'), 'zone price applies: 0 km -> +0 -> 5.00');
    assert.equal(el('bk-addr').value, '', 'no Nominatim address fill in the booking path');
    A.logout();
  } finally {
    maps.DistanceMatrixService = prevDMS;
    maps.Geocoder = prevGeo;
    global.fetch = prevFetch;
  }
});
