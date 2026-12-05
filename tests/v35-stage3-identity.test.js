'use strict';
/* BARQ v35 — Foundation Stage 3 contract tests (§41, TEST_RESULTS.md).
   Stage 3 (audit §14) moves identity out of the blob: users,
   driver_profiles, vehicles, documents and subscriptions to their own
   tables (backend/stage3-identity.sql), profile photos + document scans
   to the private barq-identity Storage bucket (signed URLs), and a new
   points_log ledger with a unique index that makes a duplicate award
   impossible. These tests boot the real app against a fake server
   implementing that contract on top of the v34 Stage 2 fake:
     R1  Identity load: counts 8/4/4/16/3/0 + the overlay merges driver1
         (vehicle هيونداي إلنترا / plate 20-12345, subscription end
         2027-01-01, licenseNo L-1001); driver4 stays pending + not
         accepting with no subscription and a passenger table role.
     R2  Points dual-write: completeBooking awards the trip points to the
         table (points_log row + users.points_balance) AND the blob; a
         second award RPC for the same ref returns awarded:false and
         adds nothing; the welcome award lands with ref
         'welcome:<app_user_id>' and the new account gains his table row.
     R3  RLS in the fake: anon 401 on all six tables + the view; a
         passenger reads only his own users row (+ the public view, with
         no phone/email); cross-user PATCH 403; a passenger cannot read
         another driver's documents or insert subscriptions; a driver can
         PATCH his own driver_profiles and read his own documents; a
         non-admin PATCH carrying a privileged column (role/points) 403s;
         the admin is unrestricted.
     R4  profileSaveField dual-writes the users table; attachProfilePhoto
         uploads to Storage and stores a 'storage:' marker (no data:image
         in the blob photo or the table photo_path); imgSrc resolves the
         marker to a signed URL on render.
     R5  applyDriver inserts the vehicle + profile + 4 document rows;
         approveDriver PATCHes verification; grantFreeMonth upserts the
         subscription row (plan 'admin_grant', price 0).
     R6  saveDriverCliq PATCHes the driver's own driver_profiles row and
         the passenger-facing alias still comes from the blob mirror.
     R7  setUserStatus / confirmWarn / deleteUser dual-write the tables
         (suspend writes status + suspended_at; warnings land in
         users.warnings; delete removes the identity rows, children first).
     R8  SQL seed cross-check: 8 users / 4 vehicles / 4 profiles /
         16 documents / 3 subscriptions, driver4 'pending', the
         points_log unique index, the bucket + storage policies, anon
         revoked everywhere, and NO plaintext password value anywhere.
     R9  The public_identity view lists no phone/email/dob/CliQ column,
         and a passenger's read of it returns no phone.
     R10 Source pins: footer 35, sw barq-v35, loadIdentityData exists,
         imgSrc handles 'storage:', the award + ensure RPC calls exist.
     R11 Pre-cutover fallback: a server WITHOUT the Stage 3 endpoints
         leaves identity unloaded and login / profile / points work from
         the blob exactly as v34 did.
     R12 Overlay integrity: blob-only fields (warnings, favorites,
         liveLocation, ratingCount) survive the overlay untouched, and all
         8 users are still present. */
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
function setEl(id, v){ el(id).value = v; }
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

/* Timer isolation: every boot() re-requires app.js, which starts a new sync
   poll interval + a debounced push timer — but the PREVIOUS instance's
   timers keep running and would push/adopt against the NEW test's server
   and localStorage (a stale instance's push can overwrite the new
   server's row, and its conflict-adopt then clobbers the new test's
   localStorage with another test's state). Track every timer the app
   creates and clear them all on the next boot. */
const _setTimeout = globalThis.setTimeout, _setInterval = globalThis.setInterval;
const _clearTimeout = globalThis.clearTimeout, _clearInterval = globalThis.clearInterval;
const liveTimers = new Set();
globalThis.setTimeout = (fn, ms, ...a) => { const h = _setTimeout(fn, ms, ...a); liveTimers.add(h); return h; };
globalThis.setInterval = (fn, ms, ...a) => { const h = _setInterval(fn, ms, ...a); liveTimers.add(h); return h; };
globalThis.clearTimeout = h => { liveTimers.delete(h); return _clearTimeout(h); };
globalThis.clearInterval = h => { liveTimers.delete(h); return _clearInterval(h); };
function clearAppTimers(){ for (const h of [...liveTimers]){ try { _clearTimeout(h); } catch(e){} try { _clearInterval(h); } catch(e){} } liveTimers.clear(); }

/* ---------------- fake Supabase: v33 Auth+RPC + Stage 2 + Stage 3 ---------------- */
const deep = x => (x == null ? x : JSON.parse(JSON.stringify(x)));
const resp = (body, status) => ({ ok: !status || status < 300, status: status || 200, json: async () => body });
const SNAP = JSON.parse(fs.readFileSync(path.join(root, 'backups', 'app_state_snapshot_2026-12-05.json'), 'utf8'))[0];
const SNAP_SETTINGS = SNAP.state.settings;
/* Fixed demo UUIDs from backend/seed.sql — the live identity rows' PKs. */
const DEMO_ID = { 'u-admin': '11111111-1111-1111-1111-111111111111', 'u-staff': '22222222-2222-2222-2222-222222222222',
  'u-driver1': '33333333-3333-3333-3333-333333333333', 'u-driver2': '44444444-4444-4444-4444-444444444444',
  'u-driver3': '55555555-5555-5555-5555-555555555555', 'u-driver4': '66666666-6666-6666-6666-666666666666',
  'u-pass1': '77777777-7777-7777-7777-777777777777', 'u-pass2': '88888888-8888-8888-8888-888888888888' };
const VEHICLE_ID = { 'u-driver1': 'aaaaaaaa-0000-0000-0000-000000000001', 'u-driver2': 'aaaaaaaa-0000-0000-0000-000000000002',
  'u-driver3': 'aaaaaaaa-0000-0000-0000-000000000003', 'u-driver4': 'aaaaaaaa-0000-0000-0000-000000000004' };
/* Stage 1 profiles.role — the server-side role source. The pending
   applicant (u-driver4) is 'passenger' until approved; the blob's
   driver.verification ('approved') is NOT trusted for him. */
const TABLE_ROLE = { 'u-admin': 'admin', 'u-staff': 'staff', 'u-driver1': 'driver', 'u-driver2': 'driver',
  'u-driver3': 'driver', 'u-driver4': 'passenger', 'u-pass1': 'passenger', 'u-pass2': 'passenger' };

function makeServer(initialRow, opts){
  opts = opts || {};
  let stampN = 0, tokN = 0, plN = 0, genN = 0;
  const nextStamp = () => new Date(1780000000000 + (++stampN) * 1000).toISOString();
  const authDir = new Map(); const tokens = new Map(); const refresh = new Map();
  for (const u of globalThis.BARQ_seedState().users)
    authDir.set(u.email.toLowerCase(), { id: 'auth-' + u.id, email: u.email, password: u.password, phone: u.phone, name: u.name,
      role: TABLE_ROLE[u.id], appUserId: u.id, tableUserId: DEMO_ID[u.id] });
  function issue(rec){
    const s = { access_token: 'tok-' + (++tokN), refresh_token: 'ref-' + tokN };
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
  const routePricing = [{ from_center: 'jerash', to_center: 'ajloun', base_fare: 8.00, set_by: 'test-seed', set_at: SNAP.updated_at }];

  /* ---- Stage 3 tables, built from the REAL snapshot (rev 32) ---- */
  const users = [], vehicles = [], driverProfiles = [], documents = [], subscriptions = [];
  const pointsLog = [];
  for (const u of SNAP.state.users){
    users.push({ id: DEMO_ID[u.id], app_user_id: u.id, name: u.name, email: u.email, phone: u.phone,
      role: TABLE_ROLE[u.id], status: 'active', password_hash: null,
      dob: u.dob || null, gender: u.gender || null, photo_path: null,
      points_balance: Number(u.pointsBalance) || 0, favorites: deep(u.favorites || []), warnings: deep(u.warnings || []),
      suspended_at: null, suspended_reason: null });
    if (!u.driver) continue;
    const d = u.driver;
    vehicles.push({ id: VEHICLE_ID[u.id], owner_user_id: DEMO_ID[u.id], make: d.vehicle.make,
      plate: d.vehicle.plate, year: d.vehicle.year, capacity: d.vehicle.capacity });
    driverProfiles.push({ user_id: DEMO_ID[u.id],
      verification: u.id === 'u-driver4' ? 'pending' : d.verification,
      base_center_id: d.baseCenterId, vehicle_id: VEHICLE_ID[u.id],
      zones_served: deep(d.zonesServed || []),
      accepting: u.id === 'u-driver4' ? false : !!d.accepting,
      rating: d.rating == null ? null : d.rating,
      cliq_alias: d.driverCliqAlias ? d.driverCliqAlias : null,
      photo_path: null, accepts_parcels: d.acceptsParcels !== false,
      max_parcel_size: d.maxParcelSize || 'large',
      max_parcel_weight_kg: d.maxParcelWeightKg == null ? null : d.maxParcelWeightKg,
      localities_served: deep(d.localitiesServed || []) });
    const docs = d.docs || {};
    const status = u.id === 'u-driver4' ? 'pending' : 'approved';
    documents.push(
      { id: 'doc-' + u.id + '-national_id', driver_id: DEMO_ID[u.id], kind: 'national_id', number: docs.idNumber || null, expiry_date: null, file_ref: null, status },
      { id: 'doc-' + u.id + '-driver_license', driver_id: DEMO_ID[u.id], kind: 'driver_license', number: docs.licenseNo || null, expiry_date: docs.licenseExpiry || null, file_ref: null, status },
      { id: 'doc-' + u.id + '-vehicle_license', driver_id: DEMO_ID[u.id], kind: 'vehicle_license', number: null, expiry_date: docs.vehicleLicenseExpiry || null, file_ref: null, status },
      { id: 'doc-' + u.id + '-other', driver_id: DEMO_ID[u.id], kind: 'other', number: null, expiry_date: null, file_ref: null, status });
    if (d.subscription)
      subscriptions.push({ id: 'sub-' + u.id, driver_id: DEMO_ID[u.id], plan: 'monthly',
        price: Number(d.subscription.price) || 0, start_date: d.subscription.start, end_date: d.subscription.end,
        founding_free: !!d.subscription.founding, status: d.subscription.status || 'active' });
  }
  const publicIdentityRow = u => {
    const p = driverProfiles.find(x => x.user_id === u.id);
    const v = p ? vehicles.find(x => x.id === p.vehicle_id) : null;
    return { app_user_id: u.app_user_id, name: u.name, role: u.role, status: u.status, photo_path: u.photo_path,
      driver_verification: p ? p.verification : null, driver_rating: p ? p.rating : null,
      vehicle_make: v ? v.make : null, vehicle_plate: v ? v.plate : null };
  };
  const storageObjects = [];

  const server = {
    row: initialRow, pullCount: 0, pushCount: 0, history: [], refreshGrants: 0, logoutCalls: 0, recoverCalls: [], rpcBodies: [],
    restCalls: [], geoGovs, geoLiwas, geoAreas, geoLocs, settingsRow, routePricing,
    users, vehicles, driverProfiles, documents, subscriptions, pointsLog, storageObjects,
    storedSession(email, validRefresh, expired){
      const rec = authDir.get(email.toLowerCase());
      const s = issue(rec);
      if (!validRefresh) refresh.delete(s.refresh_token);
      return { access_token: s.access_token, refresh_token: s.refresh_token, expires_in: 3600,
               expires_at: expired ? Date.now() - 5000 : Date.now() + 3600e3,
               user: { id: rec.id, email: rec.email } };
    },
    async fetch(url, opts = {}){
      const u = new URL(url);
      /* The Storage upload body is a Blob, not JSON — never JSON.parse it. */
      let body = {};
      if (opts.body && typeof opts.body === 'string'){ try { body = JSON.parse(opts.body); } catch(e){ body = {}; } }
      const isStage2 = u.pathname.startsWith('/rest/v1/geo_') || u.pathname === '/rest/v1/public_config'
        || u.pathname === '/rest/v1/settings' || u.pathname === '/rest/v1/route_pricing';
      const isStage3 = ['users', 'driver_profiles', 'vehicles', 'documents', 'subscriptions', 'points_log', 'public_identity']
        .includes(u.pathname.split('/').pop()) && u.pathname.startsWith('/rest/v1/');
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
        const rec = { id: 'auth-new-' + (++tokN), email: body.email, password: body.password, phone: (body.data || {}).phone || '', name: (body.data || {}).name || '', role: 'passenger', appUserId: null, tableUserId: null };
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
      /* ---- Stage 3 RPCs ---- */
      if (u.pathname === '/rest/v1/rpc/award_points'){
        const rec = authed(opts);
        if (!rec) return resp({ message: 'JWT required' }, 401);
        server.rpcBodies.push({ fn: 'award_points', body: deep(body) });
        const { p_app_user_id, p_delta, p_reason, p_ref_type, p_ref_id } = body;
        let ok = rec.role === 'admin' || rec.appUserId === p_app_user_id;
        if (!ok && p_ref_type === 'trip' && p_ref_id){
          const b = (server.row.state.bookings || []).find(x => x.id === p_ref_id);
          ok = !!b && b.driverId === rec.appUserId;
        }
        if (!ok) return resp({ message: 'not authorised to award points' }, 403);
        const target = users.find(r => r.app_user_id === p_app_user_id);
        if (!target) return resp({ message: 'unknown app_user_id' }, 400);
        const dup = pointsLog.find(r => r.user_id === target.id && r.ref_type === p_ref_type && r.ref_id === p_ref_id && p_ref_id != null);
        if (dup) return resp({ balance: target.points_balance, awarded: false });
        pointsLog.unshift({ id: 'pl-' + (++plN), user_id: target.id, delta: p_delta, reason: p_reason,
          ref_type: p_ref_type, ref_id: p_ref_id, created_at: new Date().toISOString() });
        target.points_balance += p_delta;
        return resp({ balance: target.points_balance, awarded: true });
      }
      if (u.pathname === '/rest/v1/rpc/ensure_my_identity_row'){
        const rec = authed(opts);
        if (!rec) return resp({ message: 'JWT required' }, 401);
        server.rpcBodies.push({ fn: 'ensure_my_identity_row', body: deep(body) });
        const pApp = body.p_app_user_id;
        const blobUser = (server.row.state.users || []).find(x => x.id === pApp);
        /* The SQL verifies the blob email only when the blob holds the
           user; a registration whose push has not landed falls back to
           the passed name/phone + the Auth email. */
        if (blobUser && String(blobUser.email || '').toLowerCase() !== String(rec.email || '').toLowerCase())
          return resp({ message: 'email mismatch' }, 403);
        rec.appUserId = pApp;
        let row = users.find(r => r.app_user_id === pApp);
        if (!row){
          row = { id: rec.id, app_user_id: pApp,
            name: (blobUser && blobUser.name) || body.p_name || String(rec.email || '').split('@')[0],
            email: rec.email, phone: (blobUser && blobUser.phone) || body.p_phone || '',
            role: 'passenger', status: 'active', password_hash: null,
            dob: (blobUser && blobUser.dob) || null, gender: (blobUser && blobUser.gender) || null,
            photo_path: null, points_balance: blobUser ? (Number(blobUser.pointsBalance) || 0) : 0,
            favorites: deep((blobUser && blobUser.favorites) || []), warnings: deep((blobUser && blobUser.warnings) || []),
            suspended_at: null, suspended_reason: null };
          users.push(row);
          rec.tableUserId = rec.id;
        }
        return resp(row.id);
      }
      /* ---- Stage 3 Storage (private barq-identity bucket) ---- */
      if (u.pathname.startsWith('/storage/v1/object/sign/barq-identity/')){
        const rec = authed(opts);
        if (!rec) return resp({ message: 'JWT required' }, 401);
        const objPath = decodeURIComponent(u.pathname.slice('/storage/v1/object/sign/barq-identity/'.length));
        const prefix = objPath.split('/')[0];
        if (prefix !== rec.id && rec.role !== 'admin') return resp({ message: 'forbidden' }, 403);
        return resp({ signedURL: '/storage/v1/object/sign/barq-identity/' + objPath + '?token=fake-sign-' + (++tokN) });
      }
      if (u.pathname.startsWith('/storage/v1/object/barq-identity/')){
        const rec = authed(opts);
        if (!rec) return resp({ message: 'JWT required' }, 401);
        const objPath = u.pathname.slice('/storage/v1/object/barq-identity/'.length);
        const prefix = objPath.split('/')[0];
        if (prefix !== rec.id && rec.role !== 'admin') return resp({ message: 'forbidden' }, 403);
        storageObjects.push({ path: objPath, size: (opts.body && opts.body.size) || 0 });
        return resp({});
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
      /* ---- Stage 3 REST: the fake enforces the SQL's RLS matrix ----
         Ownership resolves through the profiles join (app_user_id), exactly
         as the SQL policies do — the table PKs are seed-era surrogates,
         NOT the Auth UUIDs. */
      if (isStage3){
        const method = (opts.method || 'GET').toUpperCase();
        const rec = authed(opts);
        server.restCalls.push({ method, path: u.pathname, query: u.search, body: deep(body) });
        if (!rec) return resp({ message: 'JWT required' }, 401);
        const isAdmin = rec.role === 'admin';
        const table = u.pathname.split('/').pop();
        const eq = k => { const v = u.searchParams.get(k); return v && v.startsWith('eq.') ? decodeURIComponent(v.slice(3)) : null; };
        const ownUserRow = r => r.app_user_id === rec.appUserId;
        const ownDriverRow = r => r.user_id === rec.tableUserId || r.driver_id === rec.tableUserId || r.owner_user_id === rec.tableUserId;
        const pick = rows => (isAdmin ? rows : rows.filter(r => table === 'users' ? ownUserRow(r) : ownDriverRow(r)));
        if (table === 'public_identity'){
          if (method !== 'GET') return resp({ message: 'view is read-only' }, 405);
          return resp(users.map(publicIdentityRow));
        }
        const rows = { users, driver_profiles: driverProfiles, vehicles, documents, subscriptions, points_log: pointsLog }[table];
        if (method === 'GET') return resp(deep(pick(rows)));
        if (table === 'subscriptions' && !isAdmin) return resp({ message: 'admin only' }, 403);
        if (method === 'POST'){
          if (table === 'users' && !isAdmin) return resp({ message: 'admin only' }, 403);
          if ((table === 'driver_profiles' || table === 'vehicles' || table === 'documents') && !isAdmin && !ownDriverRow(body))
            return resp({ message: 'own rows only' }, 403);
          if (table === 'points_log' && !isAdmin && body.user_id !== rec.tableUserId)
            return resp({ message: 'own rows only' }, 403);
          const row = deep(body);
          if (!row.id) row.id = 'gen-' + table + '-' + (++genN);
          rows.push(row);
          return resp([deep(row)], 201);
        }
        if (method === 'PATCH'){
          const id = eq('id') || eq('user_id') || eq('driver_id') || eq('owner_user_id');
          const row = rows.find(r => r.id === id || r.user_id === id || r.driver_id === id || r.owner_user_id === id);
          if (!row) return resp({ message: 'not found' }, 404);
          if (!isAdmin){
            if (table === 'users' && !ownUserRow(row)) return resp({ message: 'own rows only' }, 403);
            if (table !== 'users' && !ownDriverRow(row)) return resp({ message: 'own rows only' }, 403);
            /* The users_protect_privileged_columns trigger, simulated: a
               non-admin may not touch role/status/points/email/etc. */
            if (table === 'users' && ['role', 'status', 'points_balance', 'app_user_id', 'email', 'password_hash', 'suspended_at', 'suspended_reason'].some(k => k in body))
              return resp({ message: 'privileged user columns are admin-only' }, 403);
          }
          Object.assign(row, body);
          return resp([deep(row)]);
        }
        if (method === 'DELETE'){
          if (!isAdmin) return resp({ message: 'admin only' }, 403);
          const id = eq('id') || eq('user_id') || eq('driver_id') || eq('owner_user_id');
          const n0 = rows.length;
          for (let i = rows.length - 1; i >= 0; i--){
            const r = rows[i];
            if (r.id === id || r.user_id === id || r.driver_id === id || r.owner_user_id === id) rows.splice(i, 1);
          }
          return resp(n0 === rows.length ? [] : [{}]);
        }
        return resp({ message: 'unsupported' }, 405);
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
async function waitFor(fn, ms){
  const end = Date.now() + (ms || 2000);
  for (;;){ try { if (fn()) return true; } catch(e){} if (Date.now() > end) return false; await tick(25); }
}
const seedRow = rev => { const st = globalThis.BARQ_seedState(); st.rev = rev; return { state: st, updated_at: '2026-01-01T00:00:00.000Z' }; };
function boot(ls){
  clearAppTimers(); // tear down the previous instance's sync timers (see above)
  globalThis.localStorage = ls;
  delete require.cache[require.resolve('../js/app.js')];
  require('../js/app.js');
  return { A: globalThis.A, SYNC: globalThis.BARQ_SYNC };
}
const formEv = fields => ({ preventDefault(){}, target: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, { value: v }])) });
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
  await h.SYNC.loadIdentity();
  assert.ok(h.SYNC.identity().loaded, 'identity loaded');
  await h.A.login(formEv({ identifier: email, password }));
  await tick(50);
  return { ...h, ls };
}
const blobUser = (ls, id) => stateOf(ls).users.find(x => x.id === id);
const SMALL_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('R1: identity load — counts 8/4/4/16/3/0 and the driver1 overlay merges', async () => {
  const { SYNC, ls } = await bootLoggedIn('admin@barq.jo', 'admin123');
  const id = SYNC.identity();
  assert.deepEqual(id.counts, { users: 8, driverProfiles: 4, vehicles: 4, documents: 16, subscriptions: 3, pointsLog: 0, publicIdentity: 8 },
    'identity tables load with the seed counts');
  const d1 = blobUser(ls, 'u-driver1');
  assert.equal(d1.driver.vehicle.make, 'هيونداي إلنترا', 'vehicle make merged from the vehicles table');
  assert.equal(d1.driver.vehicle.plate, '20-12345', 'vehicle plate merged');
  assert.equal(d1.driver.subscription.end, '2027-01-01', 'subscription merged from the subscriptions table');
  assert.equal(d1.driver.docs.licenseNo, 'L-1001', 'licence number merged from the documents table');
  assert.equal(d1.driver.verification, 'approved', 'driver1 stays approved');
  assert.equal(d1.driver.driverCliqAlias, 'DRIVER1', "the driver's own CliQ alias merged");
  const d4 = blobUser(ls, 'u-driver4');
  assert.equal(d4.driver.verification, 'pending', 'the pending applicant stays pending after the overlay (the blob said approved — the table wins)');
  assert.equal(d4.driver.accepting, false, 'a pending driver accepts no trips');
  assert.equal(d4.driver.subscription, null, 'the pending applicant has no subscription');
  assert.equal(id.byAppId['u-driver4'].role, 'passenger', 'the table role for the pending applicant is passenger');
  assert.equal(d4.driver.docs.idNumber, '9904045678', 'driver4 documents still merge');
});

test('R2: points dual-write — trip award lands in the table and the blob; a duplicate RPC awards nothing; welcome uses welcome:<id>', async () => {
  const h = await bootLoggedIn('driver@barq.jo', 'driver123');
  h.A.completeBooking('b2');
  assert.ok(await waitFor(() => currentServer.pointsLog.length === 1, 3000), 'the trip award reached points_log');
  const row = currentServer.pointsLog[0];
  assert.equal(row.ref_type, 'trip', 'the ledger row is a trip award');
  assert.equal(row.ref_id, 'b2', 'the ledger row references the booking');
  assert.equal(row.delta, 1, 'one point per completed trip');
  assert.equal(currentServer.users.find(r => r.app_user_id === 'u-pass2').points_balance, 1, 'the table balance moved');
  assert.equal(blobUser(h.ls, 'u-pass2').pointsBalance, 1, 'the blob balance moved too');
  assert.ok((stateOf(h.ls).pointsLog || []).some(e => e.refId === 'b2' && e.reason === 'رحلة مكتملة'), 'the blob log mirrors the award');
  /* A second award RPC for the same ref is a duplicate: the unique index
     refuses it and the balance does not move. */
  const drv = currentServer.storedSession('driver@barq.jo', true, false);
  const dH = { apikey: 'anon-test', Authorization: 'Bearer ' + drv.access_token, 'Content-Type': 'application/json' };
  const dup = await currentServer.fetch('https://fake.supabase.co/rest/v1/rpc/award_points',
    { method: 'POST', headers: dH, body: JSON.stringify({ p_app_user_id: 'u-pass2', p_delta: 1, p_reason: 'رحلة مكتملة', p_ref_type: 'trip', p_ref_id: 'b2' }) });
  assert.equal(dup.status, 200, 'the duplicate RPC answers (it does not error)');
  const dupJ = await dup.json();
  assert.equal(dupJ.awarded, false, 'the duplicate award is refused');
  assert.equal(dupJ.balance, 1, 'the balance is unchanged by the duplicate');
  assert.equal(currentServer.pointsLog.length, 1, 'still exactly one ledger row');
  h.A.completeBooking('b2'); // already completed — the handler must not award again
  await tick(60);
  assert.equal(currentServer.pointsLog.length, 1, 're-completing the booking awards nothing');
  /* Welcome award: a brand-new registration gains his table row (ensure
     RPC) and the welcome row lands with ref 'welcome:<app_user_id>'. */
  currentServer = makeServer(seedRow(4));
  const ls2 = makeLS({});
  const h2 = boot(ls2);
  await tick(50);
  await h2.A.register(formEv({ name: 'مستخدم جديد', phone: '0799999999', email: 'new@barq.jo', password: 'newpass123' }));
  assert.ok(await waitFor(() => currentServer.pointsLog.some(r => r.ref_type === 'welcome'), 3000), 'the welcome award reached points_log');
  const newBlob = stateOf(ls2).users.find(x => x.email === 'new@barq.jo');
  assert.ok(newBlob, 'the new blob user exists');
  const wRow = currentServer.pointsLog.find(r => r.ref_type === 'welcome');
  assert.equal(wRow.ref_id, 'welcome:' + newBlob.id, 'the welcome ref is welcome:<app_user_id>');
  assert.equal(wRow.delta, 10, 'the welcome award is +10');
  const newTableRow = currentServer.users.find(r => r.app_user_id === newBlob.id);
  assert.ok(newTableRow, 'the new account gained his users-table row');
  assert.equal(newTableRow.points_balance, 10, 'the table balance holds the welcome points');
  assert.equal(newBlob.pointsBalance, 10, 'the blob balance holds the welcome points');
});

test('R3: RLS in the fake — anon 401, passenger own-row only, cross-user 403, driver own-profile, admin free', async () => {
  currentServer = makeServer(seedRow(4));
  const anon = { apikey: 'anon-test', 'Content-Type': 'application/json' };
  for (const t of ['users', 'driver_profiles', 'vehicles', 'documents', 'subscriptions', 'points_log', 'public_identity']){
    const r = await currentServer.fetch(`https://fake.supabase.co/rest/v1/${t}?select=*`, { method: 'GET', headers: anon });
    assert.equal(r.status, 401, 'anon cannot read ' + t);
  }
  const pass = currentServer.storedSession('passenger@barq.jo', true, false);
  const pH = { apikey: 'anon-test', Authorization: 'Bearer ' + pass.access_token, 'Content-Type': 'application/json' };
  const rPassUsers = await currentServer.fetch('https://fake.supabase.co/rest/v1/users?select=*', { method: 'GET', headers: pH });
  assert.equal(rPassUsers.status, 200, 'a passenger can read users');
  const passRows = await rPassUsers.json();
  assert.equal(passRows.length, 1, 'a passenger sees exactly one users row');
  assert.equal(passRows[0].app_user_id, 'u-pass1', 'and it is his own row');
  const rPassDocs = await currentServer.fetch('https://fake.supabase.co/rest/v1/documents?select=*', { method: 'GET', headers: pH });
  assert.deepEqual(await rPassDocs.json(), [], 'a passenger sees no driver documents');
  const rPassCross = await currentServer.fetch('https://fake.supabase.co/rest/v1/users?id=eq.88888888-8888-8888-8888-888888888888',
    { method: 'PATCH', headers: pH, body: JSON.stringify({ name: 'مخترق' }) });
  assert.equal(rPassCross.status, 403, 'a passenger cannot PATCH another user');
  const rPassPriv = await currentServer.fetch('https://fake.supabase.co/rest/v1/users?id=eq.77777777-7777-7777-7777-777777777777',
    { method: 'PATCH', headers: pH, body: JSON.stringify({ points_balance: 999 }) });
  assert.equal(rPassPriv.status, 403, 'a non-admin cannot PATCH a privileged column (trigger)');
  const rPassSub = await currentServer.fetch('https://fake.supabase.co/rest/v1/subscriptions',
    { method: 'POST', headers: pH, body: JSON.stringify({ driver_id: '77777777-7777-7777-7777-777777777777', plan: 'monthly', price: 0, start_date: '2026-12-05', end_date: '2027-01-05', founding_free: false, status: 'active' }) });
  assert.equal(rPassSub.status, 403, 'a passenger cannot insert a subscription');
  const drv = currentServer.storedSession('driver@barq.jo', true, false);
  const dH = { apikey: 'anon-test', Authorization: 'Bearer ' + drv.access_token, 'Content-Type': 'application/json' };
  const rDrvPatch = await currentServer.fetch('https://fake.supabase.co/rest/v1/driver_profiles?user_id=eq.33333333-3333-3333-3333-333333333333',
    { method: 'PATCH', headers: dH, body: JSON.stringify({ accepting: false }) });
  assert.equal(rDrvPatch.status, 200, 'a driver can PATCH his own profile');
  const rDrvDocs = await currentServer.fetch('https://fake.supabase.co/rest/v1/documents?select=*', { method: 'GET', headers: dH });
  assert.equal((await rDrvDocs.json()).length, 4, 'a driver reads his own 4 documents');
  const rDrvOther = await currentServer.fetch('https://fake.supabase.co/rest/v1/documents?select=*', { method: 'GET', headers: dH });
  assert.ok((await rDrvOther.json()).every(r => r.driver_id === '33333333-3333-3333-3333-333333333333'), 'and no other driver’s documents');
  const pend = currentServer.storedSession('driver4@barq.jo', true, false);
  const pendH = { apikey: 'anon-test', Authorization: 'Bearer ' + pend.access_token, 'Content-Type': 'application/json' };
  const rPendProf = await currentServer.fetch('https://fake.supabase.co/rest/v1/driver_profiles?select=*', { method: 'GET', headers: pendH });
  const pendRows = await rPendProf.json();
  assert.equal(pendRows.length, 1, 'the pending applicant sees his own profile row');
  assert.equal(pendRows[0].verification, 'pending', 'and it is pending');
  const admin = currentServer.storedSession('admin@barq.jo', true, false);
  const aH = { apikey: 'anon-test', Authorization: 'Bearer ' + admin.access_token, 'Content-Type': 'application/json' };
  const rAdminUsers = await currentServer.fetch('https://fake.supabase.co/rest/v1/users?select=*', { method: 'GET', headers: aH });
  assert.equal((await rAdminUsers.json()).length, 8, 'the admin reads all 8 users');
  const rAdminPatch = await currentServer.fetch('https://fake.supabase.co/rest/v1/users?id=eq.88888888-8888-8888-8888-888888888888',
    { method: 'PATCH', headers: aH, body: JSON.stringify({ status: 'suspended' }) });
  assert.equal(rAdminPatch.status, 200, 'the admin can PATCH any user (incl. privileged columns)');
});

test('R4: profileSaveField dual-writes; attachProfilePhoto goes to Storage and imgSrc resolves the signed URL', async () => {
  const { A, ls } = await bootLoggedIn('passenger@barq.jo', 'pass123');
  setEl('pf-name', 'ليان الجديدة');
  A.profileSaveField('name');
  await tick(80);
  assert.equal(currentServer.users.find(r => r.app_user_id === 'u-pass1').name, 'ليان الجديدة', 'the name reached the users table');
  assert.equal(blobUser(ls, 'u-pass1').name, 'ليان الجديدة', 'the blob mirror kept the name');
  assert.ok(currentServer.restCalls.some(c => c.method === 'PATCH' && c.path === '/rest/v1/users' && c.body.name === 'ليان الجديدة'), 'a PATCH to users was issued');
  assert.equal(A.attachProfilePhoto(SMALL_PNG), true, 'a small photo is accepted');
  assert.ok(await waitFor(() => currentServer.storageObjects.length > 0, 2000), 'the photo was uploaded to Storage');
  const obj = currentServer.storageObjects[0];
  assert.ok(obj.path.startsWith('auth-u-pass1/profile-'), 'the object lives under the caller’s Auth prefix');
  assert.ok(obj.path.endsWith('.jpg'), 'the object is a jpg');
  const photo = blobUser(ls, 'u-pass1').photo;
  assert.ok(photo.startsWith('storage:barq-identity/'), 'the blob photo is a storage marker, not base64');
  assert.ok(!photo.includes('data:image'), 'no base64 in the blob photo');
  const tablePhoto = currentServer.users.find(r => r.app_user_id === 'u-pass1').photo_path;
  assert.equal(tablePhoto, obj.path, 'the table stores the object path');
  assert.ok(!String(tablePhoto).includes('data:image'), 'no base64 in the table photo_path');
  A.setTab('profile');
  await tick(150);
  assert.ok(el('app').innerHTML.includes('sign/barq-identity/'), 'the profile view renders the signed Storage URL');
});

test('R5: applyDriver inserts vehicle + profile + documents; approveDriver PATCHes; grantFreeMonth upserts the subscription', async () => {
  let h = await bootLoggedIn('pass2@barq.jo', 'pass123');
  await h.A.applyDriver(formEv({ baseCenterId: 'amman', make: 'هوندا سيفيك', plate: '33-77777', year: '2021', capacity: '4',
    idNumber: '9905056789', licenseNo: 'L-2001', licenseExpiry: '2027-09-01', vehicleLicenseExpiry: '2027-05-01' }));
  assert.ok(await waitFor(() => currentServer.vehicles.some(v => v.plate === '33-77777'), 2000), 'the vehicle row was inserted');
  const veh = currentServer.vehicles.find(v => v.plate === '33-77777');
  assert.equal(veh.owner_user_id, '88888888-8888-8888-8888-888888888888', 'the vehicle belongs to the applicant');
  /* The profile + documents are chained AFTER the vehicle insert — wait
     for them, not just for the vehicle. */
  assert.ok(await waitFor(() => currentServer.driverProfiles.some(p => p.user_id === '88888888-8888-8888-8888-888888888888'), 2000), 'the driver_profiles row was inserted');
  const prof = currentServer.driverProfiles.find(p => p.user_id === '88888888-8888-8888-8888-888888888888');
  assert.equal(prof.verification, 'pending', 'the application is pending');
  assert.equal(prof.vehicle_id, veh.id, 'the profile points at the new vehicle');
  assert.ok(await waitFor(() => currentServer.documents.filter(d => d.driver_id === '88888888-8888-8888-8888-888888888888').length === 4, 2000), 'the 4 document rows were inserted');
  assert.equal(blobUser(h.ls, 'u-pass2').driver.verification, 'pending', 'the blob application is pending too');
  /* Approval + free month, as the admin, on the seeded pending applicant. */
  h = await bootLoggedIn('admin@barq.jo', 'admin123');
  h.A.approveDriver('u-driver4', true);
  await tick(80);
  const prof4 = currentServer.driverProfiles.find(p => p.user_id === '66666666-6666-6666-6666-666666666666');
  assert.equal(prof4.verification, 'approved', 'approval PATCHed the table');
  assert.equal(prof4.accepting, true, 'approval sets accepting in the table');
  assert.equal(blobUser(h.ls, 'u-driver4').driver.verification, 'approved', 'the blob mirrors the approval');
  h.A.grantFreeMonth('u-driver4');
  assert.ok(await waitFor(() => currentServer.subscriptions.some(s => s.driver_id === '66666666-6666-6666-6666-666666666666'), 2000), 'the subscription row was upserted');
  const sub = currentServer.subscriptions.find(s => s.driver_id === '66666666-6666-6666-6666-666666666666');
  assert.equal(sub.plan, 'admin_grant', 'the grant keeps its flag in the table (plan admin_grant)');
  assert.equal(sub.price, 0, 'the granted month costs 0');
  assert.equal(blobUser(h.ls, 'u-driver4').driver.subscription.price, 0, 'the blob subscription is the free month');
});

test('R6: saveDriverCliq PATCHes the driver’s own profile row; passengers still read the blob mirror', async () => {
  const { A, ls } = await bootLoggedIn('driver@barq.jo', 'driver123');
  A.saveDriverCliq(formEv({ driverCliq: 'NEWALIAS' }));
  await tick(80);
  assert.equal(currentServer.driverProfiles.find(p => p.user_id === '33333333-3333-3333-3333-333333333333').cliq_alias, 'NEWALIAS',
    'the alias reached the driver_profiles table');
  assert.equal(blobUser(ls, 'u-driver1').driver.driverCliqAlias, 'NEWALIAS', 'the blob mirror kept the alias (passenger screens read it until Stage 4)');
  assert.ok(currentServer.restCalls.some(c => c.method === 'PATCH' && c.path === '/rest/v1/driver_profiles' && c.body.cliq_alias === 'NEWALIAS'),
    'a PATCH to driver_profiles was issued');
});

test('R7: suspend / warn / delete dual-write the identity tables', async () => {
  const { A, ls } = await bootLoggedIn('admin@barq.jo', 'admin123');
  A.setUserStatus('u-pass2', true);
  await tick(80);
  const row2 = currentServer.users.find(r => r.app_user_id === 'u-pass2');
  assert.equal(row2.status, 'suspended', 'suspension reached the users table');
  assert.ok(row2.suspended_at, 'suspended_at was written');
  assert.equal(blobUser(ls, 'u-pass2').status, 'suspended', 'the blob mirrors the suspension');
  A.setUserStatus('u-pass2', false);
  await tick(80);
  assert.equal(currentServer.users.find(r => r.app_user_id === 'u-pass2').status, 'active', 'reactivation reached the table');
  A.warnUser('u-pass1');
  setEl('warn-users-u-pass1', 'تأخر متكرر عن مواعيد الاستلام');
  A.confirmWarn('u-pass1');
  await tick(80);
  const row1 = currentServer.users.find(r => r.app_user_id === 'u-pass1');
  assert.equal(row1.warnings.length, 1, 'the warning reached users.warnings');
  assert.equal(row1.warnings[0].reason, 'تأخر متكرر عن مواعيد الاستلام', 'the warning reason travelled');
  assert.equal(blobUser(ls, 'u-pass1').warnings.length, 1, 'the blob mirrors the warning');
  A.deleteUser('u-pass2'); // first click arms
  A.deleteUser('u-pass2'); // second click deletes
  assert.ok(await waitFor(() => !currentServer.users.some(r => r.app_user_id === 'u-pass2'), 2000), 'the users row was deleted');
  assert.equal(blobUser(ls, 'u-pass2'), undefined, 'the blob user is gone too');
  assert.equal(stateOf(ls).users.length, 7, 'seven users remain in the blob');
});

test('R8: SQL seed cross-check — 8/4/4/16/3, driver4 pending, unique award index, bucket, anon revoked, no passwords', () => {
  const sql = fs.readFileSync(path.join(root, 'backend', 'stage3-identity.sql'), 'utf8');
  const count = re => (sql.match(re) || []).length;
  assert.equal(count(/^update public\.users set /gm), 8, '8 users seed updates');
  assert.equal(count(/^update public\.vehicles set /gm), 4, '4 vehicles seed updates');
  assert.equal(count(/^update public\.driver_profiles set /gm), 4, '4 driver_profiles seed updates');
  assert.equal(count(/^update public\.documents set /gm), 12, '12 document seed updates');
  assert.equal(count(/^insert into public\.documents /gm), 4, '4 insurance document seed inserts');
  assert.equal(count(/^update public\.subscriptions set /gm), 3, '3 subscriptions seed updates');
  assert.ok(sql.includes("update public.users set app_user_id = 'u-driver4', role = 'passenger'"), 'driver4’s table role is passenger');
  assert.ok(sql.includes("update public.driver_profiles set verification = 'pending'") && sql.includes("where user_id = '66666666-6666-6666-6666-666666666666'"), 'driver4’s verification is pending');
  assert.ok(sql.includes('create unique index if not exists idx_points_log_unique_award'), 'the points_log unique index exists');
  assert.ok(sql.includes('on public.points_log (user_id, ref_type, ref_id) where ref_id is not null'), 'the unique index covers (user, type, ref)');
  assert.ok(sql.includes("insert into storage.buckets (id, name, public)") && sql.includes("'barq-identity', 'barq-identity', false"), 'the private barq-identity bucket is created');
  assert.equal(count(/create policy identity_objects_\w+ on storage\.objects/g), 4, 'four storage.objects policies (each name also appears once in its drop)');
  for (const t of ['users', 'vehicles', 'driver_profiles', 'documents', 'subscriptions', 'points_log'])
    assert.ok(sql.includes(`revoke all on table public.${t} from anon`), 'anon revoked on ' + t);
  assert.ok(!/admin123|driver123|pass123|staff123/.test(sql), 'no plaintext password value anywhere in the file');
  assert.ok(sql.includes('password_hash = null'), 'the demo password markers are nulled');
  assert.ok(sql.includes('function public.award_points'), 'the award_points RPC exists');
  assert.ok(sql.includes('function public.ensure_my_identity_row'), 'the ensure_my_identity_row RPC exists');
  assert.ok(sql.includes('trg_users_protect_privileged'), 'the privileged-columns trigger exists');
  assert.ok(sql.includes('create or replace view public.public_identity'), 'the public_identity view exists');
});

test('R9: the public_identity view lists no phone/email/dob/CliQ — in SQL and over the wire', async () => {
  const sql = fs.readFileSync(path.join(root, 'backend', 'stage3-identity.sql'), 'utf8');
  const view = sql.slice(sql.indexOf('create or replace view public.public_identity'), sql.indexOf('revoke all on table public.public_identity'));
  assert.ok(!/phone|email|dob|cliq/i.test(view), 'the view definition carries no phone, email, dob or CliQ');
  currentServer = makeServer(seedRow(4));
  const pass = currentServer.storedSession('passenger@barq.jo', true, false);
  const pH = { apikey: 'anon-test', Authorization: 'Bearer ' + pass.access_token, 'Content-Type': 'application/json' };
  const res = await currentServer.fetch('https://fake.supabase.co/rest/v1/public_identity?select=*', { method: 'GET', headers: pH });
  assert.equal(res.status, 200, 'a passenger can read the public view');
  const rows = await res.json();
  assert.equal(rows.length, 8, 'the view lists all 8 accounts');
  assert.ok(rows.every(r => !('phone' in r) && !('email' in r) && !('dob' in r) && !Object.keys(r).some(k => /cliq/i.test(k))),
    'no view row carries a phone, email, dob or CliQ key');
  assert.equal(rows.find(r => r.app_user_id === 'u-driver1').vehicle_plate, '20-12345', 'the view does carry the public vehicle plate');
});

test('R10: source pins — footer 35, sw barq-v35, identity loader + storage markers + RPC calls exist', () => {
  const src = fs.readFileSync(path.join(root, 'js', 'app.js'), 'utf8');
  assert.ok(src.includes('loadIdentityData'), 'the identity loader exists');
  assert.ok(src.includes('applyIdentityOverlay'), 'the overlay exists');
  assert.ok(src.includes('storage:barq-identity/'), 'storage markers are used');
  assert.ok(src.includes("sbRest('POST', 'rpc/award_points'"), 'awards go through the award_points RPC');
  assert.ok(src.includes("sbRest('POST', 'rpc/ensure_my_identity_row'"), 'the ensure RPC is called');
  assert.ok(src.includes('uploadIdentityImage'), 'image uploads go through the Storage uploader');
  assert.ok(!src.includes('state.users.find(x=>x.password'), 'no blob password lookup was added');
  assert.ok(!src.includes('password_hash:'), 'the app never sends password_hash in a PATCH body (the string appears only in a comment about the trigger)');
  assert.ok(fs.readFileSync(path.join(root, 'sw.js'), 'utf8').includes('barq-v35'), 'service-worker cache is barq-v35');
  assert.ok(fs.readFileSync(path.join(root, 'index.html'), 'utf8').includes('الإصدار 35'), 'the footer shows الإصدار 35');
});

test('R11: pre-cutover fallback — no Stage 3 endpoints leaves identity unloaded and the blob still runs the app', async () => {
  currentServer = makeServer(seedRow(4));
  const realFetch = currentServer.fetch.bind(currentServer);
  currentServer.fetch = (url, opts = {}) => {
    if (String(url).includes('/rest/v1/users') || String(url).includes('/rest/v1/driver_profiles')
      || String(url).includes('/rest/v1/vehicles') || String(url).includes('/rest/v1/documents')
      || String(url).includes('/rest/v1/subscriptions') || String(url).includes('/rest/v1/points_log')
      || String(url).includes('/rest/v1/public_identity') || String(url).includes('/storage/v1/object')
      || String(url).includes('/rpc/award_points') || String(url).includes('/rpc/ensure_my_identity_row'))
      return Promise.reject(new Error('PGRST205 table not found'));
    return realFetch(url, opts);
  };
  const ls = makeLS({ barq_auth_v1: JSON.stringify(currentServer.storedSession('driver@barq.jo', true, false)) });
  const { A, SYNC } = boot(ls);
  await tick(50);
  assert.equal(SYNC.mode(), 'live', 'sync still goes live without the Stage 3 tables');
  assert.equal(await SYNC.loadIdentity(), false, 'identity load fails cleanly');
  assert.equal(SYNC.identity().loaded, false, 'identity stays unloaded');
  await A.login(formEv({ identifier: 'driver@barq.jo', password: 'driver123' }));
  await tick(50);
  assert.equal(sesOf(ls).userId, 'u-driver1', 'login still works pre-cutover');
  A.completeBooking('b2');
  await tick(80);
  assert.equal(blobUser(ls, 'u-pass2').pointsBalance, 1, 'the blob trip award still lands pre-cutover');
  assert.ok(!currentServer.rpcBodies.some(r => r.fn === 'award_points'), 'no award RPC was attempted pre-cutover');
  setEl('pf-name', 'أحمد المحدّث');
  A.profileSaveField('name');
  await tick(60);
  assert.equal(blobUser(ls, 'u-driver1').name, 'أحمد المحدّث', 'profile edits still work from the blob pre-cutover');
  assert.ok(!currentServer.restCalls.some(c => c.path === '/rest/v1/users'), 'no users-table PATCH was attempted pre-cutover');
});

test('R12: overlay integrity — blob-only fields survive the overlay untouched, all 8 users present', async () => {
  const row = seedRow(4);
  const d1 = row.state.users.find(u => u.id === 'u-driver1');
  d1.favorites = [{ id: 'fav1', label: 'البيت', address: 'المفرق — الحي' }];
  d1.warnings = [{ id: 'w1', reason: 'تنبيه تجريبي', at: '2026-12-01T10:00', byAdmin: 'مدير النظام' }];
  d1.driver.liveLocation = { lat: 32.1, lng: 36.2, at: '2026-12-05T10:00' };
  d1.driver.ratingCount = 5;
  d1.driver.sharingLocation = true;
  d1.suspended = { at: '2026-12-01T09:00', reason: 'اختبار' };
  currentServer = makeServer(row);
  const ls = makeLS({ barq_auth_v1: JSON.stringify(currentServer.storedSession('admin@barq.jo', true, false)) });
  const h = boot(ls);
  await tick(50);
  await h.SYNC.loadRef();
  await h.SYNC.loadIdentity();
  assert.ok(h.SYNC.identity().loaded, 'identity loaded');
  await h.A.login(formEv({ identifier: 'admin@barq.jo', password: 'admin123' }));
  await tick(50);
  const after = blobUser(ls, 'u-driver1');
  assert.deepEqual(after.favorites, [{ id: 'fav1', label: 'البيت', address: 'المفرق — الحي' }], 'favorites untouched by the overlay');
  assert.deepEqual(after.warnings, [{ id: 'w1', reason: 'تنبيه تجريبي', at: '2026-12-01T10:00', byAdmin: 'مدير النظام' }], 'warnings untouched by the overlay');
  assert.deepEqual(after.driver.liveLocation, { lat: 32.1, lng: 36.2, at: '2026-12-05T10:00' }, 'liveLocation untouched by the overlay');
  assert.equal(after.driver.ratingCount, 5, 'ratingCount untouched by the overlay');
  assert.equal(after.driver.sharingLocation, true, 'sharingLocation untouched by the overlay');
  assert.deepEqual(after.suspended, { at: '2026-12-01T09:00', reason: 'اختبار' }, 'the structured suspended record untouched by the overlay');
  assert.equal(after.driver.vehicle.plate, '20-12345', 'table fields still merged alongside');
  assert.equal(stateOf(ls).users.length, 8, 'all 8 users still present');
  assert.equal(h.SYNC.identity().counts.users, 8, 'the identity seam reports 8 users');
});
