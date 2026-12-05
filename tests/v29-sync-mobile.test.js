'use strict';
/* BARQ v29 tests — §35 (TEST_RESULTS.md).
   S1) BOOT GATE + STALE-CLIENT PROTECTION: a client booting with a stale
       local state ADOPTS the remote and performs NO write; its first real
       change pushes ON TOP of the remote revision (rev+1), losing nothing.
   S2) REVISION-GUARDED WRITES: a PATCH based on a stale revision is
       rejected by the conditional filter (0 rows) — the newer remote
       survives untouched and the stale client adopts it (+ sync toast).
   S3) OFFLINE BOOT = LOCAL-ONLY: the session never PATCHes, even after
       connectivity returns once it changed something locally (taint); a
       CLEAN tainted session recovers only by re-GET + adopt.
   S4) SEED PROTECTION: the local state is written up ONLY when the remote
       row's state is genuinely NULL — never over an existing remote.
   S5) TWO CLIENTS ALTERNATE: revision increments on every committed save
       and neither client's committed change is ever lost.
   V1) §7: no «محفظة برق» payment option anywhere — cash / CliQ to the
       driver are the only payment chips.
   V2) §8: header pill is name-only for admin AND staff; the admin landing
       heading is exactly «لوحة تحكم BARQ».
   V3) §9: explicit tracking — «🗺 تتبع الرحلة» on the passenger's accepted
       booking opens the tracking view; «🗺 خريطة الرحلة» on the driver's
       accepted booking opens the same view, driver side.
   V4) §6: BARQ_MAPS.refreshRouteMap fires the Google 'resize' event and
       re-fits the route (the visible-half of the blank-map fix).
   V5) §6: when the Maps script fails to load, a route slot degrades to the
       visible route-summary card — never a blank void.
   V6) §10–14: mobile-fit + PWA pins (viewport-fit, safe-area insets,
       100dvh, 16px form controls, tap-highlight/touch-action, ≥44px tab
       targets, manifest 192/512/maskable icons with real PNG dimensions).

   Harness: the sync suites boot the REAL app (js/app.js) against a fake
   in-memory Supabase REST server (global fetch) implementing the exact
   contract the bridge relies on: GET returns the row; PATCH honours the
   `updated_at=eq.<base>` conditional filter and bumps updated_at on every
   write (the DB trigger's behaviour), returning [] when the filter matches
   0 rows; POST 409s when the row exists. Clients are (re)booted by
   re-requiring app.js against a chosen localStorage — two "devices" can
   share one fake server, which is what makes S5 a genuine two-client test. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
process.env.TZ = 'Asia/Amman';
const root = path.join(__dirname, '..');

/* ---------------- fake DOM (mirrors the v28 harness) ---------------- */
const elements = new Map();
function el(id){
  if (!elements.has(id)) elements.set(id, { id, innerHTML: '', textContent: '', style: {}, value: '', files: [], removed: false,
    setAttribute(){}, getAttribute(){ return null; }, appendChild(){}, click(){}, remove(){ this.removed = true; },
    getContext(){ return null; }, insertAdjacentHTML(){}, querySelector(){ return null; }, closest(){ return null; } });
  return elements.get(id);
}
let slotRegistry = [];
globalThis.document = {
  getElementById: id => el(id),
  querySelectorAll: sel => (sel === '.barq-map-slot' ? slotRegistry : []),
  createElement: tag => tag === 'canvas'
    ? { width: 0, height: 0, style: {}, getContext: () => null, toBlob(cb){ cb && cb(null); } }
    : { style: {}, setAttribute(){}, click(){}, remove(){}, appendChild(){} },
  body: { appendChild(){} },
  /* A <script> appended to <head> fails to load (offline test CDN) — this is
     what drives BARQ_MAPS.load() to resolve(false) in V5. */
  head: { appendChild(s){ if (s && typeof s.onerror === 'function') setTimeout(() => { try { s.onerror(); } catch(e){} }, 0); } },
  addEventListener(){}, visibilityState: 'visible', activeElement: null, documentElement: el('html'),
};
globalThis.window = globalThis;
globalThis.self = globalThis; // the js modules attach to `self` (UMD root)
globalThis.addEventListener = () => {};
globalThis.alert = () => {};
globalThis.location = { reload(){} };
globalThis.URL.createObjectURL = () => 'blob:fake';
globalThis.URL.revokeObjectURL = () => {};

/* ---------------- fake localStorage (one per "device") ---------------- */
function makeLS(initial){
  const store = new Map(Object.entries(initial || {}));
  return { _store: store,
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: k => { store.delete(k); } };
}

/* ---------------- fake Supabase REST server ---------------- */
const deep = x => (x == null ? x : JSON.parse(JSON.stringify(x)));
const resp = rows => ({ ok: true, status: 200, json: async () => rows });
function makeServer(initialRow){
  let stampN = 0;
  const nextStamp = () => new Date(1780000000000 + (++stampN) * 1000).toISOString(); // monotonic ISO stamps
  const server = {
    online: true, row: initialRow, getCount: 0, patchCount: 0, postCount: 0,
    async fetch(url, opts = {}){
      if (!server.online) throw new Error('network offline');
      const method = (opts.method || 'GET').toUpperCase();
      const u = new URL(url);
      if (!u.pathname.endsWith('/app_state')) throw new Error('unexpected url ' + url);
      if (method === 'GET'){
        server.getCount++;
        if (!server.row) return resp([]);
        return resp([{ state: deep(server.row.state), updated_at: server.row.updated_at }]);
      }
      if (method === 'PATCH'){
        server.patchCount++;
        const body = JSON.parse(opts.body);
        const guard = u.searchParams.get('updated_at');
        const guardVal = guard && guard.startsWith('eq.') ? guard.slice(3) : null;
        if (!server.row) return resp([]);
        if (guardVal && server.row.updated_at !== guardVal) return resp([]); // 0 rows — the revision guard rejects
        server.row.state = deep(body.state);
        server.row.updated_at = nextStamp(); // the DB trigger bumps updated_at on EVERY write
        return resp([{ updated_at: server.row.updated_at }]);
      }
      if (method === 'POST'){
        server.postCount++;
        if (server.row) return { ok: false, status: 409, json: async () => ({}) };
        const body = JSON.parse(opts.body);
        server.row = { state: deep(body.state), updated_at: nextStamp() };
        return resp([{ updated_at: server.row.updated_at }]);
      }
      throw new Error('unexpected method ' + method);
    },
    /* Another honest client committing on the CURRENT base (read base →
       conditional write) — the write S2 races against. */
    async writeAsOtherClient(mutator){
      const cur = server.row;
      const st = deep(cur.state); mutator(st);
      st.rev = (typeof st.rev === 'number' ? st.rev : 0) + 1;
      const res = await server.fetch('https://fake.supabase.co/rest/v1/app_state?id=eq.1&updated_at=eq.' + encodeURIComponent(cur.updated_at),
        { method: 'PATCH', body: JSON.stringify({ state: st, updated_at: new Date().toISOString() }) });
      const rows = await res.json();
      assert.equal(rows.length, 1, 'the other client\u2019s conditional write should land');
    },
  };
  return server;
}

/* ---------------- app boot plumbing ---------------- */
let currentServer = null;
globalThis.BARQ_CONFIG = { supabaseUrl: 'https://fake.supabase.co', supabaseAnonKey: 'anon-test', appStateId: 1, pollSeconds: 3600 };
globalThis.fetch = (url, opts) => currentServer.fetch(url, opts);
require('../js/pricing.js'); require('../js/dispatch.js'); require('../js/analytics.js');
require('../js/seed.js'); require('../js/geo-data.js'); require('../js/maps.js');

const tick = ms => new Promise(r => setTimeout(r, ms));
const seedState = () => globalThis.BARQ_seedState();
function bootClient(ls){
  globalThis.localStorage = ls;
  delete require.cache[require.resolve('../js/app.js')];
  require('../js/app.js');
  return { A: globalThis.A, SYNC: globalThis.BARQ_SYNC };
}
const appStateOf = ls => JSON.parse(ls.getItem('barq_state_v1'));
const formEv = fields => ({ preventDefault(){}, target: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, { value: v }])) });
let phoneN = 3000000;
function registerUser(A, name, email){
  A.register(formEv({ name, email, password: 'Pass#1234', phone: '079' + (phoneN++) }));
}
const markerUser = (id, email) => ({ id, name: 'MARKER ' + id, email, password: 'x', phone: '0790000099', role: 'user', driver: null });

/* ================= S1 ================= */
test('S1: boot adopts the remote — a stale local NEVER overwrites it; the first real change pushes on top (rev+1)', async () => {
  const remote = seedState(); remote.rev = 7;
  remote.users.push(markerUser('u-remote-marker', 'remote-marker@barq.jo'));
  currentServer = makeServer({ state: remote, updated_at: '2026-01-01T00:00:00.000Z' });
  const stale = seedState();
  stale.users.push(markerUser('u-stale-marker', 'stale@barq.jo'));
  const ls = makeLS({ barq_state_v1: JSON.stringify(stale) });
  const { A, SYNC } = bootClient(ls);
  await tick(40);
  assert.equal(SYNC.mode(), 'live');
  assert.equal(SYNC.rev(), 7, 'client based itself on the remote revision');
  const local = appStateOf(ls);
  assert.ok(local.users.some(u => u.id === 'u-remote-marker'), 'boot adopted the remote state');
  assert.ok(!local.users.some(u => u.id === 'u-stale-marker'), 'the stale local snapshot is gone — remote won');
  assert.equal(currentServer.patchCount, 0, 'boot performed NO write against an existing remote');
  assert.equal(currentServer.row.state.rev, 7, 'server state untouched by the stale client');
  registerUser(A, 'عميل جديد', 'new-client@barq.jo');
  await SYNC.flush();
  assert.equal(currentServer.patchCount, 1, 'the first real change pushed exactly once');
  assert.equal(currentServer.row.state.rev, 8, 'the push incremented the revision');
  assert.ok(currentServer.row.state.users.some(u => u.email === 'remote-marker@barq.jo'), 'remote data survived the push');
  assert.ok(currentServer.row.state.users.some(u => u.email === 'new-client@barq.jo'), 'the new change landed on top');
});

/* ================= S2 ================= */
test('S2: a PATCH based on a stale revision is rejected (0 rows) — the newer remote survives and the stale client adopts it', async () => {
  const base = seedState(); base.rev = 3;
  currentServer = makeServer({ state: base, updated_at: '2026-01-01T00:00:00.000Z' });
  const ls = makeLS({});
  const { A, SYNC } = bootClient(ls);
  await tick(40);
  assert.equal(SYNC.rev(), 3);
  await currentServer.writeAsOtherClient(st => { st.users.push(markerUser('u-b-marker', 'client-b@barq.jo')); });
  assert.equal(currentServer.row.state.rev, 4, 'client B committed rev 4');
  registerUser(A, 'عميل أ', 'client-a@barq.jo'); // our client is still based on rev 3
  await SYNC.flush();
  await tick(20);
  assert.equal(currentServer.row.state.rev, 4, 'server revision unchanged — the stale write was rejected');
  assert.ok(!currentServer.row.state.users.some(u => u.email === 'client-a@barq.jo'), 'the stale change never landed on the server');
  assert.ok(currentServer.row.state.users.some(u => u.email === 'client-b@barq.jo'), 'client B data intact');
  assert.ok(appStateOf(ls).users.some(u => u.email === 'client-b@barq.jo'), 'the stale client adopted the newer remote');
  assert.equal(SYNC.rev(), 4, 'the client re-based itself on rev 4');
  assert.equal(el('barq-sync-toast').textContent, 'تمت مزامنة بيانات أحدث', 'the subtle sync toast surfaced');
});

/* ================= S3 ================= */
test('S3: offline boot = LOCAL-ONLY session — never PATCHes (dirty taint); a clean tainted session recovers by re-GET + adopt', async () => {
  const remote = seedState(); remote.rev = 5;
  remote.users.push(markerUser('u-r5', 'remote5@barq.jo'));
  currentServer = makeServer({ state: remote, updated_at: '2026-01-01T00:00:00.000Z' });
  currentServer.online = false;
  const ls = makeLS({});
  const c1 = bootClient(ls);
  await tick(40);
  assert.equal(c1.SYNC.mode(), 'local', 'failed boot GET → local-only mode');
  registerUser(c1.A, 'غير متصل', 'offline-user@barq.jo');
  await tick(60);
  assert.equal(c1.SYNC.dirtyOffline(), true, 'the offline change latched the taint');
  assert.equal(currentServer.patchCount, 0, 'no PATCH was attempted from the offline session');
  currentServer.online = true; // connectivity returns mid-session
  c1.SYNC.pollNow();
  await tick(40);
  assert.equal(c1.SYNC.mode(), 'local', 'a dirty tainted session stays local-only for the whole session');
  assert.equal(currentServer.patchCount, 0, 'still no PATCH after reconnect');
  assert.equal(currentServer.row.state.rev, 5, 'server untouched by the tainted session');
  assert.ok(!appStateOf(ls).users.some(u => u.email === 'remote5@barq.jo'), 'the dirty session\u2019s local work was not yanked away');
  // A CLEAN tainted session (no local change) recovers by re-GET + adopt only.
  currentServer.online = false;
  const ls2 = makeLS({});
  const c2 = bootClient(ls2);
  await tick(40);
  assert.equal(c2.SYNC.mode(), 'local');
  currentServer.online = true;
  c2.SYNC.pollNow();
  await tick(40);
  assert.equal(c2.SYNC.mode(), 'live', 'clean tainted session recovered via re-GET + adopt');
  assert.equal(c2.SYNC.rev(), 5);
  assert.ok(appStateOf(ls2).users.some(u => u.email === 'remote5@barq.jo'), 'recovered session adopted the remote');
  registerUser(c2.A, 'بعد التعافي', 'recovered@barq.jo');
  await c2.SYNC.flush();
  assert.equal(currentServer.row.state.rev, 6, 'after recovery the session pushes normally on the adopted base');
  assert.ok(currentServer.row.state.users.some(u => u.email === 'recovered@barq.jo'));
});

/* ================= S4 ================= */
test('S4: the seed is written ONLY into a genuinely empty remote row — never over an existing state', async () => {
  currentServer = makeServer({ state: null, updated_at: '2026-01-01T00:00:00.000Z' }); // row exists, state NULL
  const ls = makeLS({});
  const c = bootClient(ls);
  await tick(40);
  assert.equal(c.SYNC.mode(), 'live');
  assert.equal(currentServer.patchCount, 1, 'exactly one guarded seed write');
  assert.ok(currentServer.row.state && currentServer.row.state.users.some(u => u.email === 'admin@barq.jo'), 'the seed landed in the empty row');
  assert.equal(currentServer.row.state.rev, 1, 'the first write creates rev 1');
  const existing = seedState(); existing.rev = 2;
  existing.users.push(markerUser('u-keep', 'keep@barq.jo'));
  currentServer = makeServer({ state: existing, updated_at: '2026-01-01T00:00:00.000Z' });
  const ls2 = makeLS({});
  bootClient(ls2);
  await tick(40);
  assert.equal(currentServer.patchCount, 0, 'no seed write against an existing remote');
  assert.ok(currentServer.row.state.users.some(u => u.email === 'keep@barq.jo'), 'existing remote preserved');
  assert.ok(appStateOf(ls2).users.some(u => u.email === 'keep@barq.jo'), 'the fresh device adopted the existing remote');
});

/* ================= S5 ================= */
test('S5: two clients alternate saves — revision increments each time and neither committed change is lost', async () => {
  currentServer = makeServer({ state: null, updated_at: '2026-01-01T00:00:00.000Z' });
  const lsA = makeLS({});
  const a = bootClient(lsA);
  await tick(40);
  registerUser(a.A, 'عميل أ١', 'a1@barq.jo');
  await a.SYNC.flush();
  assert.equal(currentServer.row.state.rev, 2, 'A: seed (rev 1) + its change (rev 2)');
  const lsB = makeLS({});
  const b = bootClient(lsB);
  await tick(40);
  assert.ok(appStateOf(lsB).users.some(u => u.email === 'a1@barq.jo'), 'B adopted A\u2019s committed change at boot');
  registerUser(b.A, 'عميل ب١', 'b1@barq.jo');
  await b.SYNC.flush();
  assert.equal(currentServer.row.state.rev, 3, 'B pushed rev 3 on A\u2019s base');
  const a2 = bootClient(lsA); // A returns on its original device, local base still rev 2
  await tick(40);
  assert.ok(appStateOf(lsA).users.some(u => u.email === 'b1@barq.jo'), 'A adopted B\u2019s committed change at boot');
  registerUser(a2.A, 'عميل أ٢', 'a2@barq.jo');
  await a2.SYNC.flush();
  assert.equal(currentServer.row.state.rev, 4, 'A pushed rev 4 on B\u2019s base');
  const emails = currentServer.row.state.users.map(u => u.email);
  for (const e of ['a1@barq.jo', 'b1@barq.jo', 'a2@barq.jo']) assert.ok(emails.includes(e), 'no committed change lost: ' + e);
});

/* ================= V1 ================= */
test('V1 (§7): no «محفظة برق» payment option exists anywhere — cash / CliQ to the driver only', () => {
  const appSrc = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
  assert.ok(!appSrc.includes('محفظة برق'), 'no platform-wallet payment option in the app source');
  assert.ok(appSrc.includes('نقداً للسائق') && appSrc.includes('CliQ للسائق'), 'the only payment chips are cash / CliQ to the driver');
});

/* ================= V2 ================= */
test('V2 (§8): header pill is name-only for admin and staff; admin landing heading is exactly «لوحة تحكم BARQ»', async () => {
  currentServer = makeServer({ state: seedState(), updated_at: '2026-01-01T00:00:00.000Z' });
  const ls = makeLS({});
  const { A } = bootClient(ls);
  await tick(40);
  A.login(formEv({ identifier: 'admin@barq.jo', password: 'admin123' }));
  const pill = el('hdr-user').innerHTML;
  assert.ok(pill.includes('مدير النظام'), 'admin name shows in the pill');
  assert.ok(!pill.includes('— مدير'), 'no « — مدير» role suffix in the pill');
  const h = el('app').innerHTML;
  assert.ok(h.includes('<h2>لوحة تحكم BARQ</h2>'), 'admin landing heading is exactly «لوحة تحكم BARQ»');
  assert.ok(!h.includes('لوحة تحكم BARQ —'), 'no role caption trails the heading');
  A.logout();
  A.login(formEv({ identifier: 'staff@barq.jo', password: 'staff123' }));
  assert.ok(!el('hdr-user').innerHTML.includes('— موظف'), 'no « — موظف» role suffix in the staff pill');
});

/* ================= V3 ================= */
test('V3 (§9): explicit tracking buttons on BOTH sides open the dedicated tracking view', async () => {
  currentServer = makeServer({ state: seedState(), updated_at: '2026-01-01T00:00:00.000Z' });
  const ls = makeLS({});
  const { A } = bootClient(ls);
  await tick(40);
  const html = () => el('app').innerHTML;
  // Passenger ليان — seed booking b3 is accepted with driver أحمد السرحان.
  A.login(formEv({ identifier: 'passenger@barq.jo', password: 'pass123' }));
  A.setTab('mybookings');
  assert.ok(html().includes('🗺 تتبع الرحلة'), 'passenger card carries the «🗺 تتبع الرحلة» button');
  assert.ok(html().includes("A.openTrack('b3')"), 'the button is wired to the tracking view for b3');
  A.openTrack('b3');
  assert.ok(html().includes('تتبع الرحلة'), 'tracking view heading renders');
  assert.ok(html().includes('لم يشارك السائق موقعه بعد'), 'honest not-sharing status text (no fake position)');
  assert.ok(html().includes('أحمد السرحان'), 'captain card inside the tracking view');
  A.logout();
  // Driver أحمد — his accepted bookings live in رحلاتي.
  A.login(formEv({ identifier: 'driver@barq.jo', password: 'driver123' }));
  A.setTab('mytrips');
  assert.ok(html().includes('🗺 خريطة الرحلة'), 'driver booking rows carry the «🗺 خريطة الرحلة» button');
  assert.ok(html().includes("A.openTrack('b3')"), 'the driver button is wired to the tracking view for b3');
  A.openTrack('b3');
  assert.ok(html().includes('خريطة الرحلة'), 'driver tracking view heading renders');
  assert.ok(html().includes('نقطة الاستلام'), 'driver view shows the pickup point');
  assert.ok(html().includes('مشاركة موقعي'), 'driver view carries his location-sharing control');
});

/* ================= V4 ================= */
test('V4 (§6): refreshRouteMap fires the Google resize event and re-fits the route', () => {
  const fitCalls = { n: 0 }; const resizeCalls = [];
  class FakeMap { constructor(elm, opts){ this.el = elm; this.opts = opts; } fitBounds(){ fitCalls.n++; } setCenter(){} }
  class FakeMarker { constructor(o){ this.o = o; } }
  class FakePolyline { constructor(o){ this.opts = o; } setMap(){} }
  class FakeBounds { extend(){} }
  globalThis.google = { maps: { Map: FakeMap, Marker: FakeMarker, Polyline: FakePolyline, LatLngBounds: FakeBounds,
    event: { trigger: (map, ev) => resizeCalls.push(ev) } } };
  delete require.cache[require.resolve('../js/maps.js')];
  require('../js/maps.js');
  const M = globalThis.BARQ_MAPS;
  globalThis.BARQ_CONFIG.GOOGLE_MAPS_API_KEY = 'TESTKEY';
  try {
    const ctl = M.createRouteMap({ style: {} }, { from: { lat: 32.3436, lng: 36.208 }, to: { lat: 31.9539, lng: 35.9106 } });
    assert.ok(ctl && typeof ctl.refit === 'function', 'the route controller exposes refit()');
    const before = fitCalls.n;
    assert.equal(M.refreshRouteMap(ctl), true, 'refresh succeeds with a full Maps API');
    assert.ok(resizeCalls.includes('resize'), 'the google.maps resize event was triggered');
    assert.ok(fitCalls.n > before, 'the route was re-fitted after the resize');
  } finally {
    delete globalThis.BARQ_CONFIG.GOOGLE_MAPS_API_KEY;
    delete globalThis.google;
  }
});

/* ================= V5 ================= */
test('V5 (§6): when the Maps script fails to load, a route slot degrades to the visible route-summary card', async () => {
  delete globalThis.google;
  delete require.cache[require.resolve('../js/maps.js')];
  require('../js/maps.js'); // fresh module — loadFailed reset
  globalThis.BARQ_CONFIG.GOOGLE_MAPS_API_KEY = 'TESTKEY';
  try {
    currentServer = makeServer({ state: seedState(), updated_at: '2026-01-01T00:00:00.000Z' });
    const ls = makeLS({});
    const { A } = bootClient(ls);
    await tick(40);
    const slot = { _attrs: { 'data-kind': 'route', 'data-from-name': 'المفرق', 'data-to-name': 'عمّان' },
      style: {}, innerHTML: '', isConnected: true, clientHeight: 300, clientWidth: 360,
      getAttribute(k){ return this._attrs[k] ?? null; }, setAttribute(){}, classList: { add(){} } };
    slotRegistry = [slot];
    A.login(formEv({ identifier: 'passenger@barq.jo', password: 'pass123' })); // any render triggers initMapSlots
    await tick(60);
    assert.ok(slot.innerHTML.includes('تعذّر تحميل الخريطة'), 'the fallback card rendered in the map area');
    assert.ok(slot.innerHTML.includes('المفرق') && slot.innerHTML.includes('عمّان'), 'the fallback shows the route endpoints');
    assert.notEqual(slot.style.display, 'none', 'the slot is NOT hidden — no blank void');
  } finally {
    slotRegistry = [];
    delete globalThis.BARQ_CONFIG.GOOGLE_MAPS_API_KEY;
  }
});

/* ================= V6 ================= */
test('V6 (§10–14): mobile-fit + PWA pins — viewport-fit, safe areas, 100dvh, 16px inputs, tap/touch rules, manifest icons', () => {
  const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'css/style.css'), 'utf8');
  const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
  assert.ok(index.includes('viewport-fit=cover'), 'viewport-fit=cover for notch devices');
  assert.ok(index.includes('<meta name="theme-color" content="#1d4ed8">'), 'theme-color is royal blue');
  assert.ok(index.includes('rel="apple-touch-icon"'), 'apple-touch-icon linked');
  assert.ok(index.includes('rel="manifest"'), 'manifest linked');
  assert.ok(/header\.top\{[^}]*env\(safe-area-inset-top\)/.test(css), 'header clears the notch (safe-area top inset)');
  assert.ok(/\.bottom-nav\{[^}]*env\(safe-area-inset-bottom\)/.test(css), 'bottom tab bar clears the home indicator (safe-area bottom inset)');
  assert.ok(css.includes('min-height:100vh;min-height:100dvh'), 'shell height: 100vh fallback then 100dvh');
  assert.ok(/input,select,textarea\{[^}]*font-size:16px/.test(css), 'form controls at 16px — no iOS focus auto-zoom');
  assert.ok(css.includes('-webkit-tap-highlight-color:transparent'), 'tap highlight transparent');
  assert.ok(/button\{[^}]*touch-action:manipulation/.test(css), 'buttons: touch-action manipulation');
  assert.ok(/\.bnav-btn\{[^}]*min-height:54px/.test(css), 'tab-bar touch targets ≥44px');
  assert.ok(/button\{[^}]*min-height:44px/.test(css), 'primary buttons ≥44px touch targets');
  assert.ok(sw.includes("'./icon-192.png'") && sw.includes("'./icon-512.png'"), 'PWA icons are in the offline cache list');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  assert.equal(manifest.theme_color, '#1d4ed8', 'manifest theme_color is royal blue');
  const has = (sizes, purpose) => manifest.icons.some(i => i.sizes === sizes && i.purpose === purpose && i.type === 'image/png');
  assert.ok(has('192x192', 'any'), 'manifest has a 192 PNG icon');
  assert.ok(has('512x512', 'any'), 'manifest has a 512 PNG icon');
  assert.ok(has('512x512', 'maskable'), 'manifest has a maskable 512 icon');
  for (const [file, dim] of [['icon-192.png', 192], ['icon-512.png', 512]]){
    const buf = fs.readFileSync(path.join(root, file));
    assert.equal(buf.readUInt32BE(16), dim, file + ' is really ' + dim + 'px wide');
    assert.equal(buf.readUInt32BE(20), dim, file + ' is really ' + dim + 'px high');
  }
});
