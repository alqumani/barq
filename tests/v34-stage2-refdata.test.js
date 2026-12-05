'use strict';
/* BARQ v34 — Foundation Stage 2 contract tests (§40, TEST_RESULTS.md).
   Stage 2 (audit §14) moves the reference data out of the blob: geo tables,
   route_pricing and settings + a public_config view WITHOUT the CliQ
   columns (backend/stage2-reference-data.sql). These tests boot the real
   app against a fake server implementing that contract on top of the v33
   Auth+RPC fake:
     R1  REF loads: geo counts 6/28/65/702, settings match the snapshot,
         route override from route_pricing is read.
     R2  Pricing identity: the SAME tier math on table data gives the known
         outputs — Sweileh 10 km -> 6.00, Al-Jizah 32 km -> custom quote,
         Ramtha centre 1 km / Al-Buwayda 6 km -> 5.00, and the seeded route
         override applies both directions; blob-sourced pricing agrees.
     R3  public_config carries NO CliQ column (view projection + REF.settings).
     R4  RLS in the fake: anon reads denied (401); passenger writes denied
         (403) on settings / geo_localities / route_pricing; admin writes OK.
     R5  geoDistSave writes the geo_localities TABLE (estimated=false) and
         the blob's geoDistances stays untouched; geoDistReset restores seed_km.
     R6  routeOverrideSave upserts route_pricing and REF; delete removes it;
         the blob's routeOverrides stays untouched.
     R7  savePricing PATCHes the settings table (incl. CliQ, admin-only)
         and reloads REF; the blob's settings stay untouched.
     R8  The platform CliQ alias never appears on a passenger screen, but
         DOES appear on the driver dues screen and the admin payments screen
         (via the admin-only settings row).
     R9  SQL seed cross-check: the generated file holds 6/28/65/702 rows,
         zero route_pricing INSERTs (empty blob overrides), settings seeded
         from the snapshot, and the public_config view lists no CliQ column.
     R10 Source pins: no state.settings CliQ reads; pricing reads go through
         S(); version stamps at v34.
     R11 Pre-cutover fallback: a server WITHOUT the Stage 2 endpoints leaves
         REF unloaded and the app prices from the blob exactly as v33 did.
     R12 REF.geo.flat order matches the bundled BARQ_GEO.flat order, so the
         index-based admin distance editor addresses the same locality. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
process.env.TZ = 'Asia/Amman';
const root = path.join(__dirname, '..');

/* ---------------- fake DOM (v33 harness shape) ---------------- */
const elements = new Map();
function el(id){
  if (!elements.has(id)) elements.set(id, { id, innerHTML: '', textContent: '', style: {}, value: '', files: [], removed: false,
    setAttribute(){}, getAttribute(){ return null; }, appendChild(){}, click(){}, remove(){ this.removed = true; },
    getContext(){ return null; }, insertAdjacentHTML(){}, querySelector(){ return null; }, closest(){ return null; } });
  return elements.get(id);
}
globalThis.document = {
  getElementById: id => el(id),
  querySelectorAll: () => [],
  createElement: tag => tag === 'canvas'
    ? { width: 0, height: 0, style: {}, getContext: () => null, toBlob(cb){ cb && cb(null); } }
    : { style: {}, setAttribute(){}, click(){}, remove(){}, appendChild(){} },
  body: { appendChild(){} },
  head: { appendChild(s){ if (s && typeof s.onerror === 'function') setTimeout(() => { try { s.onerror(); } catch(e){} }, 0); } },
  addEventListener(){}, visibilityState: 'visible', activeElement: null, documentElement: el('html'),
};
globalThis.window = globalThis;
globalThis.self = globalThis;
globalThis.addEventListener = () => {};
globalThis.alert = () => {};
globalThis.location = { reload(){} };
globalThis.URL.createObjectURL = () => 'blob:fake';
globalThis.URL.revokeObjectURL = () => {};
function makeLS(initial){
  const store = new Map(Object.entries(initial || {}));
  return { _store: store,
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: k => { store.delete(k); } };
}

/* ---------------- fake Supabase: v33 Auth+RPC + Stage 2 tables ---------------- */
const deep = x => (x == null ? x : JSON.parse(JSON.stringify(x)));
const resp = (body, status) => ({ ok: !status || status < 300, status: status || 200, json: async () => body });
const SNAP = JSON.parse(fs.readFileSync(path.join(root, 'backups', 'app_state_snapshot_2026-12-05.json'), 'utf8'))[0];
const SNAP_SETTINGS = SNAP.state.settings;

function makeServer(initialRow, opts){
  opts = opts || {};
  let stampN = 0, tokN = 0;
  const nextStamp = () => new Date(1780000000000 + (++stampN) * 1000).toISOString();
  const authDir = new Map(); const tokens = new Map(); const refresh = new Map();
  for (const u of globalThis.BARQ_seedState().users)
    authDir.set(u.email.toLowerCase(), { id: 'auth-' + u.id, email: u.email, password: u.password, phone: u.phone, name: u.name,
      /* Stage 1 profiles mapping: approved drivers are role 'driver'; the
         pending applicant (u-driver4) is 'passenger' until approved. */
      role: u.role === 'admin' ? 'admin' : (u.role === 'staff' ? 'staff' : (u.driver && u.driver.verification === 'approved' ? 'driver' : 'passenger')) });
  function issue(rec){
    const s = { access_token: 'tok-' + (++tokN), refresh_token: 'ref-' + tokN, expires_in: 3600 };
    tokens.set(s.access_token, rec); refresh.set(s.refresh_token, rec);
    return { ...s, user: { id: rec.id, email: rec.email, user_metadata: { name: rec.name || '', phone: rec.phone || '' } } };
  }
  const phoneKey = p => { let d = String(p == null ? '' : p).replace(/\D/g, ''); if (d.startsWith('00')) d = d.slice(2); if (d.startsWith('962')) return d; if (d.startsWith('0')) return '962' + d.slice(1); if (d.length === 9 && d.startsWith('7')) return '962' + d; return d; };
  const authed = o => tokens.get(((o.headers || {}).Authorization || '').replace(/^Bearer\s+/i, '')) || null;
  const roleOf = o => { const r = authed(o); return r ? r.role : null; };

  /* ---- Stage 2 tables, built from the REAL shipped data (not hand-made) ---- */
  const G = globalThis.BARQ_GEO;
  const geoGovs = [], geoLiwas = [], geoAreas = [], geoLocs = [];
  let gid = 0, lid = 0, aid = 0, xid = 0;
  for (const g of G.governorates){
    const gv = { id: ++gid, name: g.name, center_id: G.centreByGov[g.name].id, center_name: G.centreByGov[g.name].name };
    geoGovs.push(gv);
    for (const l of g.liwas){
      const lv = { id: ++lid, gov_id: gv.id, name: l.name }; geoLiwas.push(lv);
      for (const a of l.areas){
        const av = { id: ++aid, liwa_id: lv.id, name: a.name }; geoAreas.push(av);
        for (const loc of a.localities){
          const f = G.flat.find(x => x.key === [g.name, l.name, a.name, loc].join('|'));
          geoLocs.push({ id: ++xid, area_id: av.id, name: loc, distance_km: f.km, distance_estimated: true,
                         seed_km: f.km, ref_centre_id: f.refId, ref_centre_name: f.ref });
        }
      }
    }
  }
  const settingsRow = {
    id: 1, base_fare: SNAP_SETTINGS.baseFare, subzone_surcharge: SNAP_SETTINGS.subzoneSurcharge,
    outside_surcharge: SNAP_SETTINGS.outsideSurcharge, geo_mode: SNAP_SETTINGS.geoMode,
    commission_per_passenger: SNAP_SETTINGS.commissionPerPassenger,
    commission_per_parcel: SNAP_SETTINGS.commissionPerParcel,
    commission_collection: SNAP_SETTINGS.commissionCollection,
    subscription_price: SNAP_SETTINGS.subscriptionPrice,
    cliq_alias: SNAP_SETTINGS.cliqAlias, cliq_alias_alt: SNAP_SETTINGS.cliqAliasAlt,
    cliq_account_name: SNAP_SETTINGS.cliqAccountName,
    parcel_size_factors: deep(SNAP_SETTINGS.parcelSizeFactors),
    distance_tiers: deep(SNAP_SETTINGS.distanceTiers),
    welcome_points: SNAP_SETTINGS.welcomePoints, points_per_trip: SNAP_SETTINGS.pointsPerTrip,
    viability_min_seats: SNAP_SETTINGS.viabilityMinSeats,
    updated_at: SNAP.updated_at };
  const publicConfigRow = () => { const r = deep(settingsRow); delete r.cliq_alias; delete r.cliq_alias_alt; delete r.cliq_account_name; return r; };
  /* One seeded override (NOT in the empty blob — it proves the read path):
     Jerash <-> Ajloun at 8.00 JOD. */
  const routePricing = [{ from_center: 'jerash', to_center: 'ajloun', base_fare: 8.00, set_by: 'test-seed', set_at: SNAP.updated_at }];

  const server = {
    row: initialRow, pullCount: 0, pushCount: 0, history: [], refreshGrants: 0, logoutCalls: 0, recoverCalls: [], rpcBodies: [],
    restCalls: [], geoGovs, geoLiwas, geoAreas, geoLocs, settingsRow, routePricing,
    storedSession(email, validRefresh, expired){
      const rec = authDir.get(email.toLowerCase());
      const s = issue(rec);
      if (!validRefresh) refresh.delete(s.refresh_token);
      return { access_token: s.access_token, refresh_token: s.refresh_token, expires_in: 3600,
               expires_at: expired ? Date.now() - 5000 : Date.now() + 3600e3,
               user: { id: rec.id, email: rec.email } };
    },
    async fetch(url, opts = {}){
      const u = new URL(url); const body = opts.body ? JSON.parse(opts.body) : {};
      const isStage2 = u.pathname.startsWith('/rest/v1/geo_') || u.pathname === '/rest/v1/public_config'
        || u.pathname === '/rest/v1/settings' || u.pathname === '/rest/v1/route_pricing';
      if (u.pathname === '/auth/v1/token' && u.searchParams.get('grant_type') === 'password'){
        const rec = authDir.get(String(body.email || '').toLowerCase());
        if (!rec || rec.password !== body.password) return resp({ error: 'invalid_grant', error_description: 'Invalid login credentials' }, 400);
        const s = issue(rec);
        return resp({ access_token: s.access_token, refresh_token: s.refresh_token, expires_in: 3600, token_type: 'bearer', user: s.user });
      }
      if (u.pathname === '/auth/v1/token' && u.searchParams.get('grant_type') === 'refresh_token'){
        const rec = refresh.get(body.refresh_token);
        if (!rec) return resp({ error: 'invalid_grant' }, 400);
        server.refreshGrants++;
        const s = issue(rec);
        return resp({ access_token: s.access_token, refresh_token: s.refresh_token, expires_in: 3600, token_type: 'bearer', user: s.user });
      }
      if (u.pathname === '/auth/v1/signup'){
        const key = String(body.email || '').toLowerCase();
        if (authDir.has(key)) return resp({ error: 'user_already_exists', error_description: 'User already registered' }, 422);
        const rec = { id: 'auth-new-' + (++tokN), email: body.email, password: body.password, phone: (body.data || {}).phone || '', name: (body.data || {}).name || '', role: 'passenger' };
        authDir.set(key, rec);
        const s = issue(rec);
        return resp({ access_token: s.access_token, refresh_token: s.refresh_token, expires_in: 3600, token_type: 'bearer', user: s.user });
      }
      if (u.pathname === '/auth/v1/logout'){ server.logoutCalls++; return resp({}, 204); }
      if (u.pathname === '/auth/v1/recover'){ server.recoverCalls.push(body.email); return resp({}); }
      if (u.pathname === '/rest/v1/rpc/email_for_phone'){
        server.rpcBodies.push({ fn: 'email_for_phone', body: deep(body) });
        const k = phoneKey(body.p_phone);
        const rec = [...authDir.values()].find(r => r.phone && k && phoneKey(r.phone) === k);
        return resp(rec ? rec.email : null);
      }
      if (u.pathname === '/rest/v1/rpc/pull_state'){
        if (!authed(opts)) return resp({ message: 'JWT required' }, 401);
        server.pullCount++;
        if (!server.row) return resp([]);
        return resp([{ state: deep(server.row.state), rev: server.row.state ? (server.row.state.rev || 0) : 0, updated_at: server.row.updated_at }]);
      }
      if (u.pathname === '/rest/v1/rpc/push_state'){
        if (!authed(opts)) return resp({ message: 'JWT required' }, 401);
        server.pushCount++;
        server.rpcBodies.push({ fn: 'push_state', body: deep(body) });
        const { p_state, p_rev, p_updated_at } = body;
        if (!server.row || server.row.state == null){
          const st = deep(p_state); st.rev = p_rev + 1;
          server.row = { state: st, updated_at: nextStamp() };
          return resp([{ state: deep(st), rev: st.rev, updated_at: server.row.updated_at, conflict: false }]);
        }
        const curRev = server.row.state.rev || 0;
        if (curRev !== p_rev || server.row.updated_at !== p_updated_at)
          return resp([{ state: deep(server.row.state), rev: curRev, updated_at: server.row.updated_at, conflict: true }]);
        server.history.push({ state: deep(server.row.state), rev: curRev, updated_at: server.row.updated_at });
        const st = deep(p_state); st.rev = p_rev + 1;
        server.row = { state: st, updated_at: nextStamp() };
        return resp([{ state: deep(st), rev: st.rev, updated_at: server.row.updated_at, conflict: false }]);
      }
      /* ---- Stage 2 REST: the fake enforces the SQL's RLS matrix ---- */
      if (isStage2){
        const method = (opts.method || 'GET').toUpperCase();
        const role = roleOf(opts);
        server.restCalls.push({ method, path: u.pathname, query: u.search, body: deep(body) });
        if (!role) return resp({ message: 'JWT required' }, 401);
        const isAdmin = role === 'admin';
        const isAdminOrDriver = isAdmin || role === 'driver';
        const table = u.pathname.split('/').pop();
        const eq = k => u.searchParams.get(k) && u.searchParams.get(k).startsWith('eq.') ? u.searchParams.get(k).slice(3) : null;
        if (table === 'public_config'){
          if (method !== 'GET') return resp({ message: 'view is read-only' }, 405);
          return resp([publicConfigRow()]);
        }
        if (table === 'settings'){
          /* SQL: SELECT admin + approved drivers; writes admin only. */
          if (method === 'GET'){
            if (!isAdminOrDriver) return resp({ message: 'admin or approved driver only' }, 403);
            return resp([deep(settingsRow)]);
          }
          if (!isAdmin) return resp({ message: 'admin only' }, 403);
          if (method === 'PATCH'){ Object.assign(settingsRow, body); settingsRow.updated_at = nextStamp(); return resp([deep(settingsRow)]); }
          return resp({ message: 'unsupported' }, 405);
        }
        if (table === 'route_pricing'){
          if (method === 'GET') return resp(deep(routePricing));
          if (!isAdmin) return resp({ message: 'admin only' }, 403);
          if (method === 'POST'){
            const ex = routePricing.find(r => r.from_center === body.from_center && r.to_center === body.to_center);
            if (ex) Object.assign(ex, body); else routePricing.push(deep(body));
            return resp([deep(body)], 201);
          }
          if (method === 'DELETE'){
            const fc = eq('from_center'), tc = eq('to_center');
            const n0 = routePricing.length;
            for (let i = routePricing.length - 1; i >= 0; i--)
              if (routePricing[i].from_center === fc && routePricing[i].to_center === tc) routePricing.splice(i, 1);
            return resp(n0 === routePricing.length ? [] : [{}]);
          }
          return resp({ message: 'unsupported' }, 405);
        }
        if (table.startsWith('geo_')){
          const rows = { geo_govs: geoGovs, geo_liwas: geoLiwas, geo_areas: geoAreas, geo_localities: geoLocs }[table];
          if (method === 'GET'){
            const limit = parseInt(u.searchParams.get('limit') || '1000', 10);
            return resp(deep(rows.slice(0, limit)));
          }
          if (!isAdmin) return resp({ message: 'admin only' }, 403);
          if (method === 'PATCH'){
            const id = parseInt(eq('id'), 10);
            const row = rows.find(r => r.id === id);
            if (!row) return resp({ message: 'not found' }, 404);
            Object.assign(row, body);
            return resp([deep(row)]);
          }
          return resp({ message: 'unsupported' }, 405);
        }
      }
      throw new Error('unexpected url ' + url);
    },
  };
  return server;
}

/* ---------------- boot plumbing ---------------- */
let currentServer = null;
globalThis.BARQ_CONFIG = { supabaseUrl: 'https://fake.supabase.co', supabaseAnonKey: 'anon-test', appStateId: 1, pollSeconds: 3600 };
globalThis.fetch = (url, opts) => currentServer.fetch(url, opts);
require('../js/pricing.js'); require('../js/dispatch.js'); require('../js/analytics.js');
require('../js/seed.js'); require('../js/geo-data.js'); require('../js/maps.js');
const tick = ms => new Promise(r => setTimeout(r, ms));
const seedRow = rev => { const st = globalThis.BARQ_seedState(); st.rev = rev; return { state: st, updated_at: '2026-01-01T00:00:00.000Z' }; };
function boot(ls){
  globalThis.localStorage = ls;
  delete require.cache[require.resolve('../js/app.js')];
  require('../js/app.js');
  return { A: globalThis.A, SYNC: globalThis.BARQ_SYNC };
}
const formEv = fields => ({ preventDefault(){}, target: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, { value: v }])) });
const authOf = ls => { const s = ls.getItem('barq_auth_v1'); return s ? JSON.parse(s) : null; };
const sesOf = ls => { const s = ls.getItem('barq_session_v1'); return s ? JSON.parse(s) : null; };
const stateOf = ls => JSON.parse(ls.getItem('barq_state_v1'));
const P = globalThis.BARQ_PRICING;
async function bootLoggedIn(email, password){
  currentServer = makeServer(seedRow(4));
  const ls = makeLS({ barq_auth_v1: JSON.stringify(currentServer.storedSession(email, true, false)) });
  const h = boot(ls);
  await tick(50);
  assert.equal(h.SYNC.mode(), 'live', 'sync live after boot pull');
  await h.SYNC.loadRef();
  assert.ok(h.SYNC.ref().loaded, 'REF loaded');
  await h.A.login(formEv({ identifier: email, password }));
  await tick(50);
  return { ...h, ls };
}
const flatIdx = name => globalThis.BARQ_GEO.flat.findIndex(x => x.locality === name);
const flatItem = name => globalThis.BARQ_GEO.flat.find(x => x.locality === name);

test('R1: REF loads — geo counts 6/28/65/702, settings match the snapshot, route override read', async () => {
  const { SYNC } = await bootLoggedIn('passenger@barq.jo', 'pass123');
  const ref = SYNC.ref();
  assert.deepEqual(ref.geoCounts, { govs: 6, liwas: 28, areas: 65, localities: 702 }, 'geo counts from the tables');
  assert.equal(ref.settings.baseFare, 5);
  assert.equal(ref.settings.commissionPerPassenger, 0.5);
  assert.equal(ref.settings.commissionPerParcel, 0.5);
  assert.equal(ref.settings.subscriptionPrice, 10);
  assert.equal(ref.settings.welcomePoints, 10);
  assert.equal(ref.settings.pointsPerTrip, 1);
  assert.equal(ref.settings.viabilityMinSeats, 2);
  assert.equal(ref.settings.geoMode, 'per_pickup_only');
  assert.deepEqual(ref.settings.distanceTiers, { baseMaxKm: 7, subMaxKm: 15, outerMaxKm: 30, baseSurcharge: 0, subSurcharge: 1, outerSurcharge: 2 });
  assert.deepEqual(ref.settings.parcelSizeFactors, { small: 1, medium: 1.5, large: 2.25 });
  assert.equal(ref.routeOverrides['jerash|ajloun'], 8, 'the seeded route_pricing row is read as an override');
  assert.equal(ref.settings.routeOverrides['jerash|ajloun'], 8);
});

test('R2: pricing identity — table data gives the known outputs, identical to blob pricing', async () => {
  const { SYNC } = await bootLoggedIn('passenger@barq.jo', 'pass123');
  const ref = SYNC.ref();
  const s = ref.settings;
  const trip = (km, from, to) => P.computeTripPrice({ fromId: from, toId: to, seats: 1,
    pickupZone: { distanceKm: km, surcharge: null }, dropoffZone: { distanceKm: 0, surcharge: null }, settings: s });
  assert.equal(flatItem('صويلح').km, 10, 'Sweileh is 10 km in the table data');
  assert.equal(trip(10, 'amman', 'mafraq').total, 6.00, 'Sweileh 10 km -> 6.00 JOD (5 base + 1 sub)');
  assert.equal(flatItem('الجيزة').km, 32, 'Al-Jizah is 32 km in the table data');
  const jizah = trip(32, 'amman', 'mafraq');
  assert.equal(jizah.requiresQuote, true, 'Al-Jizah 32 km requires a custom quote');
  assert.equal(jizah.total, null, 'no automatic total past 30 km');
  assert.equal(flatItem('الرمثا').km, 1, 'Ramtha centre is 1 km from Ramtha');
  assert.equal(flatItem('الرمثا').refId, 'ramtha', 'Ramtha measures from Ramtha, not Irbid');
  assert.equal(trip(1, 'ramtha', 'amman').total, 5.00, 'Ramtha centre pricing is the base 5.00');
  assert.equal(flatItem('البويضة').km, 6, 'Al-Buwayda override is 6 km');
  assert.equal(trip(6, 'ramtha', 'amman').total, 5.00, 'Al-Buwayda 6 km stays in the base tier');
  assert.equal(P.getRouteFare('jerash', 'ajloun', s), 8, 'route override applies');
  assert.equal(P.getRouteFare('ajloun', 'jerash', s), 8, 'route override applies in reverse too');
  assert.equal(P.getRouteFare('amman', 'mafraq', s), 5, 'no override on amman<->mafraq: base fare');
  /* Byte-identical to the blob path: the same engine on the seed blob's
     settings (which equal the snapshot) must give the same totals. */
  const blobSettings = globalThis.BARQ_seedState().settings;
  const blobTrip = P.computeTripPrice({ fromId: 'amman', toId: 'mafraq', seats: 1,
    pickupZone: { distanceKm: 10, surcharge: null }, dropoffZone: { distanceKm: 0, surcharge: null }, settings: blobSettings });
  assert.equal(blobTrip.total, 6.00, 'blob-sourced pricing agrees on Sweileh');
  assert.deepEqual(Object.keys(s).sort(), Object.keys(blobSettings).sort().filter(k => k !== 'cliqAlias' && k !== 'cliqAliasAlt' && k !== 'cliqAccountName'),
    'REF settings are the blob settings minus exactly the three CliQ keys');
});

test('R3: public_config carries NO CliQ column (view projection + REF.settings)', async () => {
  const { SYNC, ls } = await bootLoggedIn('passenger@barq.jo', 'pass123');
  const ref = SYNC.ref();
  assert.ok(!('cliqAlias' in ref.settings) && !('cliqAliasAlt' in ref.settings) && !('cliqAccountName' in ref.settings),
    'REF.settings has no CliQ keys');
  /* Direct read of the view as the same passenger: the fake returns the
     SQL view's projection (settings minus the three CliQ columns). */
  const token = JSON.parse(ls.getItem('barq_auth_v1')).access_token;
  const res = await currentServer.fetch('https://fake.supabase.co/rest/v1/public_config?select=*',
    { method: 'GET', headers: { apikey: 'anon-test', Authorization: 'Bearer ' + token } });
  assert.equal(res.status, 200, 'a passenger can read public_config');
  const rows = await res.json();
  assert.equal(rows.length, 1, 'one public config row');
  assert.ok(!Object.keys(rows[0]).some(k => /cliq/i.test(k)), 'the view row has no CliQ key');
  assert.equal(rows[0].base_fare, 5, 'the view row carries the public knobs');
  const calls = currentServer.restCalls.filter(c => c.path === '/rest/v1/public_config');
  assert.ok(calls.length >= 1, 'the app read public_config during boot');
});

test('R4: RLS in the fake — anon reads denied, passenger writes denied, admin writes OK', async () => {
  currentServer = makeServer(seedRow(4));
  const anon = { apikey: 'anon-test', 'Content-Type': 'application/json' };
  const rAnon = await currentServer.fetch('https://fake.supabase.co/rest/v1/geo_localities?select=*&limit=1', { method: 'GET', headers: anon });
  assert.equal(rAnon.status, 401, 'anon cannot read geo_localities');
  const rAnonCfg = await currentServer.fetch('https://fake.supabase.co/rest/v1/public_config?select=*', { method: 'GET', headers: anon });
  assert.equal(rAnonCfg.status, 401, 'anon cannot read public_config');
  const pass = currentServer.storedSession('passenger@barq.jo', true, false);
  const pH = { apikey: 'anon-test', Authorization: 'Bearer ' + pass.access_token, 'Content-Type': 'application/json' };
  const rPassGet = await currentServer.fetch('https://fake.supabase.co/rest/v1/geo_govs?select=*', { method: 'GET', headers: pH });
  assert.equal(rPassGet.status, 200, 'a signed-in passenger CAN read geo tables');
  const rPassSet = await currentServer.fetch('https://fake.supabase.co/rest/v1/settings?select=*&id=eq.1', { method: 'GET', headers: pH });
  assert.equal(rPassSet.status, 403, 'a passenger cannot read the full settings row');
  const drv = currentServer.storedSession('driver@barq.jo', true, false);
  const dH = { apikey: 'anon-test', Authorization: 'Bearer ' + drv.access_token, 'Content-Type': 'application/json' };
  const rDrvSet = await currentServer.fetch('https://fake.supabase.co/rest/v1/settings?select=*&id=eq.1', { method: 'GET', headers: dH });
  assert.equal(rDrvSet.status, 200, 'an APPROVED driver CAN read the settings row (dues screen needs the aliases)');
  const rDrvPatch = await currentServer.fetch('https://fake.supabase.co/rest/v1/settings?id=eq.1',
    { method: 'PATCH', headers: dH, body: JSON.stringify({ base_fare: 99 }) });
  assert.equal(rDrvPatch.status, 403, 'a driver cannot WRITE settings');
  const pend = currentServer.storedSession('driver4@barq.jo', true, false);
  const pendH = { apikey: 'anon-test', Authorization: 'Bearer ' + pend.access_token, 'Content-Type': 'application/json' };
  const rPendSet = await currentServer.fetch('https://fake.supabase.co/rest/v1/settings?select=*&id=eq.1', { method: 'GET', headers: pendH });
  assert.equal(rPendSet.status, 403, 'a PENDING driver applicant cannot read the settings row');
  const rPassPatch = await currentServer.fetch('https://fake.supabase.co/rest/v1/settings?id=eq.1',
    { method: 'PATCH', headers: pH, body: JSON.stringify({ base_fare: 99 }) });
  assert.equal(rPassPatch.status, 403, 'a passenger cannot PATCH settings');
  const rPassGeo = await currentServer.fetch('https://fake.supabase.co/rest/v1/geo_localities?id=eq.1',
    { method: 'PATCH', headers: pH, body: JSON.stringify({ distance_km: 99 }) });
  assert.equal(rPassGeo.status, 403, 'a passenger cannot PATCH a locality distance');
  const rPassRoute = await currentServer.fetch('https://fake.supabase.co/rest/v1/route_pricing?on_conflict=from_center,to_center',
    { method: 'POST', headers: pH, body: JSON.stringify({ from_center: 'amman', to_center: 'mafraq', base_fare: 99 }) });
  assert.equal(rPassRoute.status, 403, 'a passenger cannot upsert route_pricing');
  const admin = currentServer.storedSession('admin@barq.jo', true, false);
  const aH = { apikey: 'anon-test', Authorization: 'Bearer ' + admin.access_token, 'Content-Type': 'application/json' };
  const rAdminPatch = await currentServer.fetch('https://fake.supabase.co/rest/v1/settings?id=eq.1',
    { method: 'PATCH', headers: aH, body: JSON.stringify({ base_fare: 5 }) });
  assert.equal(rAdminPatch.status, 200, 'the admin CAN write settings');
});

test('R5: geoDistSave writes the TABLE and the blob geoDistances stays untouched; reset restores seed_km', async () => {
  const { A, SYNC, ls } = await bootLoggedIn('admin@barq.jo', 'admin123');
  const idx = flatIdx('صويلح');
  assert.ok(idx >= 0, 'Sweileh is in flat[]');
  el('gd-in-' + idx).value = '12';
  A.geoDistSave(idx);
  await tick(60);
  const patch = currentServer.restCalls.find(c => c.method === 'PATCH' && c.path === '/rest/v1/geo_localities');
  assert.ok(patch, 'a PATCH to geo_localities was issued');
  assert.equal(patch.body.distance_km, 12, 'the new distance went to the table');
  assert.equal(patch.body.distance_estimated, false, 'an admin-set distance is not an estimate');
  const ref = SYNC.ref();
  const item = globalThis.BARQ_GEO.flat[idx];
  assert.equal(item.km, 12, 'REF flat row updated in memory');
  assert.equal(item.estimated, false, 'REF flat row marked admin-set');
  assert.deepEqual(stateOf(ls).geoDistances, {}, 'the blob geoDistances was NOT written');
  await SYNC.flush(); await tick(40);
  assert.deepEqual(currentServer.row.state.geoDistances, {}, 'even after the blob push, geoDistances stays untouched');
  A.geoDistReset(idx);
  await tick(60);
  const reset = currentServer.restCalls.filter(c => c.method === 'PATCH' && c.path === '/rest/v1/geo_localities').pop();
  assert.equal(reset.body.distance_km, 10, 'reset restores the seeded estimate (seed_km)');
  assert.equal(reset.body.distance_estimated, true, 'reset restores the estimated flag');
  assert.equal(globalThis.BARQ_GEO.flat[idx].km, 10, 'REF flat row back to 10 km');
});

test('R6: routeOverrideSave upserts route_pricing and REF; delete removes it; blob routeOverrides untouched', async () => {
  const { A, SYNC, ls } = await bootLoggedIn('admin@barq.jo', 'admin123');
  await A.routeOverrideSave(formEv({ rFrom: 'mafraq', rTo: 'amman', rFare: '7.5' }));
  await tick(60);
  const post = currentServer.restCalls.find(c => c.method === 'POST' && c.path === '/rest/v1/route_pricing');
  assert.ok(post, 'an upsert POST to route_pricing was issued');
  assert.equal(post.body.from_center, 'mafraq');
  assert.equal(post.body.to_center, 'amman');
  assert.equal(post.body.base_fare, 7.5);
  assert.equal(SYNC.ref().routeOverrides['mafraq|amman'], 7.5, 'REF picked up the override');
  assert.equal(P.getRouteFare('amman', 'mafraq', SYNC.ref().settings), 7.5, 'pricing sees the new override');
  assert.deepEqual(stateOf(ls).settings.routeOverrides, {}, 'the blob routeOverrides was NOT written');
  A.routeOverrideDelete('mafraq|amman'); // first click arms
  A.routeOverrideDelete('mafraq|amman'); // second click deletes
  await tick(60);
  const del = currentServer.restCalls.find(c => c.method === 'DELETE' && c.path === '/rest/v1/route_pricing');
  assert.ok(del, 'a DELETE to route_pricing was issued');
  assert.ok(del.query.includes('from_center=eq.mafraq') && del.query.includes('to_center=eq.amman'), 'the delete targets the pair');
  assert.equal(SYNC.ref().routeOverrides['mafraq|amman'], undefined, 'REF dropped the override');
  assert.equal(currentServer.routePricing.find(r => r.from_center === 'mafraq'), undefined, 'the fake table dropped the row');
});

test('R7: savePricing PATCHes the settings table (incl. CliQ, admin-only) and reloads REF; blob settings untouched', async () => {
  const { A, SYNC, ls } = await bootLoggedIn('admin@barq.jo', 'admin123');
  const form = { baseFare: '6', subzoneSurcharge: '1', outsideSurcharge: '2', commP: '0.5', commPc: '0.5',
    subPrice: '10', fSmall: '1', fMedium: '1.5', fLarge: '2.25',
    tBaseMax: '7', tSubMax: '15', tOuterMax: '30', tBaseSur: '0', tSubSur: '1', tOuterSur: '2',
    welcomePoints: '10', pointsPerTrip: '1', viabilityMinSeats: '2',
    geoMode: 'per_pickup_only', commColl: 'subscription_deduction',
    cliqAlias: 'ALQUMANI', cliqAliasAlt: 'ALQUMANI1', cliqAccountName: '', routeOverrides: 'jerash|ajloun = 8' };
  A.savePricing(formEv(form));
  await tick(120);
  const patch = currentServer.restCalls.find(c => c.method === 'PATCH' && c.path === '/rest/v1/settings');
  assert.ok(patch, 'a PATCH to settings was issued');
  assert.equal(patch.body.base_fare, 6, 'the new base fare went to the table');
  assert.equal(patch.body.cliq_alias, 'ALQUMANI', 'the CliQ alias travels in the admin-only PATCH, never to a public path');
  assert.equal(patch.body.welcome_points, 10);
  assert.equal(currentServer.settingsRow.base_fare, 6, 'the fake settings row updated');
  assert.equal(SYNC.ref().settings.baseFare, 6, 'REF reloaded from the table');
  assert.equal(stateOf(ls).settings.baseFare, 5, 'the blob settings were NOT written');
});

test('R8: the platform CliQ alias never appears on a passenger screen, but DOES on driver dues + admin payments', async () => {
  let h = await bootLoggedIn('passenger@barq.jo', 'pass123');
  await tick(40);
  assert.ok(!el('app').innerHTML.includes('ALQUMANI'), 'passenger home shows no platform alias');
  h.A.setTab('mybookings'); await tick(30);
  assert.ok(!el('app').innerHTML.includes('ALQUMANI'), 'passenger bookings show no platform alias');
  h = await bootLoggedIn('driver@barq.jo', 'driver123');
  h.A.setTab('dues');
  await tick(80);
  assert.ok(el('app').innerHTML.includes('ALQUMANI'), 'driver dues screen shows the platform alias (admin-only row)');
  h = await bootLoggedIn('admin@barq.jo', 'admin123');
  h.A.setAdminTab('payments');
  await tick(80);
  assert.ok(el('app').innerHTML.includes('ALQUMANI'), 'admin payments screen shows the platform alias');
});

test('R9: SQL seed cross-check — 6/28/65/702 rows, zero route_pricing INSERTs, settings from the snapshot, view has no CliQ', () => {
  const sql = fs.readFileSync(path.join(root, 'backend', 'stage2-reference-data.sql'), 'utf8');
  const block = (start, end) => sql.slice(sql.indexOf(start), sql.indexOf(end));
  assert.equal(block('insert into public.geo_govs', 'on conflict (name)').split('\n').filter(l => l.trim().startsWith("('")).length, 6, 'geo_govs seed rows');
  assert.equal(block('insert into public.geo_liwas', 'on conflict (gov_id, name)').split('\n').filter(l => l.trim().startsWith('((')).length, 28, 'geo_liwas seed rows');
  assert.equal(block('insert into public.geo_areas', 'on conflict (liwa_id, name)').split('\n').filter(l => l.trim().startsWith('((')).length, 65, 'geo_areas seed rows');
  assert.equal(block('insert into public.geo_localities', 'on conflict (area_id, name)').split('\n').filter(l => l.trim().startsWith('((')).length, 702, 'geo_localities seed rows');
  assert.ok(!sql.includes('insert into public.route_pricing'), 'no route_pricing seed rows — the blob overrides are empty');
  assert.ok(sql.includes("insert into public.settings (id, base_fare"), 'settings seed present');
  assert.ok(sql.includes("'ALQUMANI', 'ALQUMANI1'"), 'settings seed carries the snapshot CliQ aliases');
  const view = block('create or replace view public.public_config', 'from public.settings;');
  assert.ok(!/cliq/i.test(view), 'the public_config view lists no CliQ column');
  assert.ok(sql.includes('security_invoker = false'), 'the view runs as owner so admin-only RLS does not block it');
  assert.ok(sql.includes('drop policy if exists demo_anon_all on public.route_pricing'), 'the route_pricing demo policy is dropped');
  assert.ok(sql.includes('drop policy if exists demo_anon_all on public.settings'), 'the settings demo policy is dropped');
  assert.ok(sql.includes('settings_read_admin_driver'), 'settings has an admin+approved-driver read policy');
  assert.ok(sql.includes('settings_write_admin'), 'settings writes are admin-only');
});

test('R10: source pins — no blob CliQ reads, pricing reads go through S(), stamps at v34', () => {
  const src = fs.readFileSync(path.join(root, 'js', 'app.js'), 'utf8');
  assert.ok(!src.includes('state.settings.cliqAlias'), 'no state.settings.cliqAlias read remains');
  assert.ok(!src.includes('state.settings.cliqAliasAlt'), 'no state.settings.cliqAliasAlt read remains');
  assert.ok(!src.includes('state.settings.cliqAccountName'), 'no state.settings.cliqAccountName read remains');
  assert.ok(src.includes('function S(){ return (REF.loaded && REF.settings) ? REF.settings : state.settings; }'), 'the S() accessor exists');
  assert.ok((src.match(/settings:S\(\)/g) || []).length >= 5, 'pricing call sites read through S()');
  assert.ok(src.includes("sbRest('GET', 'public_config?select=*')"), 'settings are read from the public_config view');
  assert.ok(src.includes("sbRest('GET', 'geo_localities?select=*&order=id&limit=1000')"), 'localities are read from the geo table');
  assert.ok(src.includes('loadReferenceData'), 'the reference loader exists');
  assert.ok(fs.readFileSync(path.join(root, 'sw.js'), 'utf8').includes("barq-v34"), 'service-worker cache is barq-v34');
  assert.ok(fs.readFileSync(path.join(root, 'index.html'), 'utf8').includes('الإصدار 34'), 'the footer shows الإصدار 34');
});

test('R11: pre-cutover fallback — no Stage 2 endpoints leaves REF unloaded and blob pricing works as v33', async () => {
  currentServer = makeServer(seedRow(4));
  /* A pre-cutover server: every Stage 2 path throws (tables do not exist yet). */
  const realFetch = currentServer.fetch.bind(currentServer);
  currentServer.fetch = (url, opts = {}) => {
    if (String(url).includes('/rest/v1/geo_') || String(url).includes('/rest/v1/public_config')
      || String(url).includes('/rest/v1/settings') || String(url).includes('/rest/v1/route_pricing'))
      return Promise.reject(new Error('PGRST205 table not found'));
    return realFetch(url, opts);
  };
  const ls = makeLS({ barq_auth_v1: JSON.stringify(currentServer.storedSession('passenger@barq.jo', true, false)) });
  const { A, SYNC } = boot(ls);
  await tick(50);
  assert.equal(SYNC.mode(), 'live', 'sync still goes live without the Stage 2 tables');
  const loaded = await SYNC.loadRef();
  assert.equal(loaded, false, 'REF load fails cleanly');
  assert.equal(SYNC.ref().loaded, false, 'REF stays unloaded');
  await A.login(formEv({ identifier: 'passenger@barq.jo', password: 'pass123' }));
  await tick(40);
  assert.equal(sesOf(ls).userId, 'u-pass1', 'login still works pre-cutover');
  const blobSettings = stateOf(ls).settings;
  const price = P.computeTripPrice({ fromId: 'amman', toId: 'mafraq', seats: 1,
    pickupZone: { distanceKm: 10, surcharge: null }, dropoffZone: { distanceKm: 0, surcharge: null }, settings: blobSettings });
  assert.equal(price.total, 6.00, 'blob fallback still prices Sweileh at 6.00');
});

test('R12: REF.geo.flat order matches the bundled BARQ_GEO.flat order', async () => {
  const bundledKeys = globalThis.BARQ_GEO.flat.map(x => x.key);
  const { SYNC } = await bootLoggedIn('passenger@barq.jo', 'pass123');
  /* The app replaced window.BARQ_GEO with the table-built tree; rebuild the
     key list from the fake's tables in id order and compare. */
  const tableKeys = [];
  for (const x of currentServer.geoLocs){
    const a = currentServer.geoAreas.find(v => v.id === x.area_id);
    const l = currentServer.geoLiwas.find(v => v.id === a.liwa_id);
    const g = currentServer.geoGovs.find(v => v.id === l.gov_id);
    tableKeys.push([g.name, l.name, a.name, x.name].join('|'));
  }
  assert.deepEqual(tableKeys, bundledKeys, 'table order == bundled order, so flat-index addressing is stable');
  assert.equal(SYNC.ref().geoCounts.localities, 702);
});
