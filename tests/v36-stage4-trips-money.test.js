'use strict';
/* BARQ v36 — Foundation Stage 4 contract tests (§42, TEST_RESULTS.md).
   Stage 4 (audit §14) moves trips/bookings/parcels/commissions/payments
   to their own tables (backend/stage4/stage4-trips-money.sql), with the
   proof codes in a separate parcel_codes table the app never reads, and
   every money effect through one of the 17 SECURITY DEFINER RPCs — the
   server price is authoritative, the blob stays the offline fallback
   mirror. These tests boot the real app against a fake server
   implementing that contract on top of the v35 Stage 3 fake:
     R1  Trips/bookings/parcels load from tables + overlay over the blob
         (counts 4/3/2/2/3, board 3, no phone/email/CliQ on the board);
         the table wins over a tampered blob (b2 total 11 not 999,
         t1 bookedSeats 1 not 0); commissions merge as owed with refs.
     R2  book_trip_seats atomicity — two concurrent 3-seat claims on the
         last seats of t1, only one wins (seats_taken 4, trip full, one
         new booking); the stale app-level loser fails cleanly, no blob
         record, no blob change.
     R3  Server price wins — P.computeTripPrice stubbed to 999, the RPC
         body carries no price, the blob snapshot total becomes the
         server total (10 for 2 seats on t1), seats_taken 3.
     R4  claim_parcel atomic — first claim wins; a direct-RPC race on a
         fresh parcel lets exactly one driver through; the losing
         app-level claim changes nothing server-side or in the blob.
     R5  deliver_parcel — wrong pickup codes count attempts_left down
         (4, 3), the correct code picks up; five wrong delivery codes
         exhaust the stage (even the correct code then refuses, no
         commission); a fresh parcel completes end-to-end (commission
         0.50 C-000003 + cash fare 8.5) and awards NO points.
     R6  complete_booking — 2 seats = 1.00 commission, cash fare record
         11 paid_to_driver, points awarded once (balance +1, one ledger
         row); a duplicate RPC returns duplicate:true and moves nothing.
     R7  Fare handshake — driver confirm before the passenger mark is
         refused; cash settles via the completion-created record; a
         CliQ request starts with payee NULL and the driver confirm
         fills it in and confirms the fare.
     R8  Dues — declare without provider_ref refused (no RPC); with a
         ref the declaration stays pending and owed does NOT move;
         admin confirm settles the OLDEST owed commission FIFO (C-000002,
         the 2026-12-03 one); admin reject settles nothing, owed stays.
     R9  RLS in the fake — anon 401 on all seven Stage 4 reads; a
         passenger reads only his own bookings/parcels; a driver reads
         only his own commissions; the board carries no phone/email/
         CliQ; the assigned driver cannot read parcel_codes; direct
         writes 403; a driver cannot complete another driver’s booking.
     R10 Source pins — footer 36, sw barq-v36, config Stage 4 text,
         all 17 RPC call sites, no 'parcel_codes' string in app.js,
         no direct REST writes to the Stage 4 tables.
     R11 Pre-cutover fallback — a server WITHOUT the Stage 4 endpoints
         leaves tripsMoney unloaded and trips/bookings/parcels/money
         work from the blob exactly as v35 did (legacy single-code
         parcel proof included).
     R12 Seed cross-check — s9b–s9e row counts, the CONTRACT.md
         blob→UUID mapping, split pickup/delivery codes + the
         derivation formula, commissions owed, ref counters C=2/PAY=3,
         all 17 RPCs + the board view in the root SQL. */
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
  /* The fetch handler below has its own `opts` parameter (the request
     options) which shadows this one — capture the pre-cutover flag here. */
  const noStage4 = opts.stage4 === false;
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
  /* ---- Stage 4 tables, built from the REAL snapshot (rev 32) ----
     Blob-id -> UUID mapping from backend/stage4/CONTRACT.md §7
     (uuid5 namespace 7ec1eeca-8c1d-5939-9b32-73a43ea36004). */
  const S4_ID = {
    t1: 'be0b3887-cd22-5fe3-9634-676a564cf563', t2: '1c183cb5-1eec-5f8c-9e32-2f42e0ec9dd9',
    t3: 'b0f78afd-fcd4-5d79-b567-043de536e6d7', t4: 'd6080b64-4826-59c7-be45-635bc39d1b82',
    b1: '8541e38c-d899-53c3-bde0-847559d82e3d', b2: '91fb833c-5959-5665-8c6b-b6a4b4f97442',
    b3: '32809b89-e494-55f8-ae7e-9cbbb6b45dc1',
    p1: '5425aa27-d153-58c4-b513-f5f1348de8f2', p2: 'd288aee3-cc76-5dce-8309-285da65b2fc3',
    c1: 'f4cdf5a4-daec-5e70-8096-af72f48d39f0', c2: '4b9d7a7a-329f-5279-b147-bc89a9ca9dd1',
    pay1: '71725653-06c4-5a08-99e0-b1a22ac48ec3', pay2: '76ed7b36-a8fa-52c6-a030-578eae302c90',
    pay3: '0fcfa76a-3f86-5ab4-b37b-2ca509cd5bb6' };
  const toTz = naive => { // blob naive Asia/Amman wall time -> UTC ISO (the SQL stores timestamptz)
    const [d, t] = String(naive).split('T'); const [y, m, dd] = d.split('-').map(Number);
    const [hh, mm] = (t || '00:00').split(':').map(Number);
    return new Date(Date.UTC(y, m - 1, dd, hh - 3, mm)).toISOString();
  };
  const trips = [], bookings = [], parcels = [], commissions = [], payments = [], parcelCodes = [];
  const notifications = [], auditLog = [];
  const refCounters = { C: 2, PAY: 3 };
  const nextRef = p => { refCounters[p]++; return p + '-' + String(refCounters[p]).padStart(6, '0'); };
  const newUuid = () => '10000000-0000-4000-8000-' + String(++genN).padStart(12, '0');
  const userUuid = appId => (users.find(r => r.app_user_id === appId) || {}).id || null;
  const userName = appId => (users.find(r => r.app_user_id === appId) || {}).name || null;
  const userPhone = appId => (users.find(r => r.app_user_id === appId) || {}).phone || null;
  for (const t of SNAP.state.trips)
    trips.push({ id: S4_ID[t.id], app_id: t.id, client_key: null, driver_id: userUuid(t.driverId),
      vehicle_id: VEHICLE_ID[t.driverId] || null, from_center: t.fromId, to_center: t.toId,
      trip_at: toTz(t.datetime), seats_total: t.vehicleCapacity, seats_taken: t.bookedSeats,
      status: t.status, accepts_parcels: t.acceptsParcels !== false, vehicle_capacity: t.vehicleCapacity,
      driver_name: userName(t.driverId) });
  for (const b of SNAP.state.bookings)
    bookings.push({ id: S4_ID[b.id], app_id: b.id, client_key: null,
      passenger_id: userUuid(b.passengerId), driver_id: b.driverId ? userUuid(b.driverId) : null,
      trip_id: b.tripId ? S4_ID[b.tripId] : null, from_center: b.fromId, to_center: b.toId,
      pickup_zone_id: b.pickupZoneId || null, dropoff_zone_id: b.dropoffZoneId || null,
      pickup_path: b.pickupPath || null, delivery_path: b.deliveryPath || null,
      pickup_locality: b.pickupLocality || null, delivery_locality: b.deliveryLocality || null,
      pickup_type: b.pickupType || 'center', pickup_address: b.pickupAddress || '',
      trip_at: toTz(b.datetime), seats: b.seats, status: b.status,
      payment_method: b.paymentMethod, payment_status: b.paymentStatus || null,
      price_snapshot: deep(b.price_snapshot || null),
      tried_driver_ids: (b.triedDriverIds || []).map(userUuid).filter(Boolean),
      passenger_name: b.passengerName || null, passenger_phone: b.passengerPhone || null,
      driver_name: b.driverId ? userName(b.driverId) : null, rating: b.rating || null,
      immediate: !!b.immediate, requires_quote: !!b.requiresQuote,
      payment_passenger_marked_at: b.paymentPassengerMarkedAt || null,
      payment_driver_confirmed_at: b.paymentDriverConfirmedAt || null });
  for (const p of SNAP.state.parcels)
    parcels.push({ id: S4_ID[p.id], app_id: p.id, client_key: null,
      sender_id: userUuid(p.senderId), driver_id: p.driverId ? userUuid(p.driverId) : null,
      from_center: p.fromId, to_center: p.toId,
      pickup_zone_id: p.pickupZoneId || null, delivery_zone_id: p.deliveryZoneId || null,
      pickup_path: p.pickupPath || null, delivery_path: p.deliveryPath || null,
      pickup_locality: p.pickupLocality || null, delivery_locality: p.deliveryLocality || null,
      size: p.size, weight_kg: p.weightKg, description: p.description, category: p.category || 'طرد عام',
      recipient_name: p.recipientName, recipient_phone: p.recipientPhone, status: p.status,
      delivery_code: p.id === 'p1' ? '7379' : p.id === 'p2' ? '7060' : null,
      pickup_proof: deep(p.pickupProof || null), delivery_proof: deep(p.deliveryProof || null),
      price_snapshot: deep(p.price_snapshot || null), sender_name: p.senderName || null,
      reject_reason: p.rejectReason || null, rejected_by: p.rejectedBy || null, rejected_at: p.rejectedAt || null,
      photo_name: p.photoName || '' });
  parcelCodes.push(
    { parcel_id: S4_ID.p1, pickup_code: '9735', delivery_code: '7379', pickup_attempts: 0, delivery_attempts: 0, created_at: toTz('2026-12-03T09:05') },
    { parcel_id: S4_ID.p2, pickup_code: '7118', delivery_code: '7060', pickup_attempts: 0, delivery_attempts: 0, created_at: toTz('2026-12-03T09:05') });
  for (const c of SNAP.state.commissions)
    commissions.push({ id: S4_ID[c.id], app_id: c.id, ref_code: c.id === 'c1' ? 'C-000001' : 'C-000002',
      kind: c.kind, booking_id: c.kind === 'passenger' ? S4_ID[c.refId] : null,
      parcel_id: c.kind === 'parcel' ? S4_ID[c.refId] : null,
      driver_id: userUuid(c.driverId), amount: c.amount, status: 'owed',
      collection: c.collection || 'subscription_deduction', driver_name: userName(c.driverId),
      created_at: toTz(c.at) });
  for (const p of SNAP.state.payments){
    let payerId = null, payeeId = null;
    if (p.kind === 'booking'){ const b = SNAP.state.bookings.find(x => x.id === p.refId);
      payerId = b ? userUuid(b.passengerId) : null; payeeId = b && b.driverId ? userUuid(b.driverId) : null; }
    else if (p.kind === 'parcel'){ const pc = SNAP.state.parcels.find(x => x.id === p.refId);
      payerId = pc ? userUuid(pc.senderId) : null; payeeId = pc && pc.driverId ? userUuid(pc.driverId) : null; }
    else { payerId = userUuid(p.refId); payeeId = null; }
    payments.push({ id: S4_ID[p.id], app_id: p.id,
      ref_code: p.id === 'pay1' ? 'PAY-000001' : p.id === 'pay2' ? 'PAY-000002' : 'PAY-000003',
      kind: p.kind, ref_id: p.refId, payer_id: payerId, payee_id: payeeId, amount: p.amount,
      method: p.method, direction: p.direction, status: p.status, provider_ref: null,
      created_at: toTz(p.at), confirmed_at: null, confirmed_by: null, rejected_at: null, rejected_by: null });
  }
  /* ---- Stage 4 server pricing (the SQL barq_price_* helpers, in JS) ----
     Built from the same pricing module the client uses, but NEVER through
     P.computeTripPrice — R3 stubs that entry point to prove the server
     price wins over a tampered client price. */
  const s4Settings = () => {
    const s = publicConfigRow(); // snake_case, no CliQ
    const settings = { baseFare: s.base_fare, subzoneSurcharge: s.subzone_surcharge,
      outsideSurcharge: s.outside_surcharge, geoMode: s.geo_mode,
      commissionPerPassenger: s.commission_per_passenger, commissionPerParcel: s.commission_per_parcel,
      subscriptionPrice: s.subscription_price, welcomePoints: s.welcome_points,
      pointsPerTrip: s.points_per_trip, viabilityMinSeats: s.viability_min_seats,
      parcelSizeFactors: s.parcel_size_factors, distanceTiers: s.distance_tiers, routeOverrides: {} };
    for (const r of routePricing) settings.routeOverrides[r.from_center + '|' + r.to_center] = r.base_fare;
    return settings;
  };
  const zoneKm = zid => {
    if (!zid) return null;
    if (/base$/.test(zid)) return 0;
    if (zid === 'z-mgheer') return 10;
    if (zid === 'z-sweileh') return 12;
    return 0;
  };
  const localityKm = key => {
    if (!key) return null;
    const f = (globalThis.BARQ_GEO.flat || []).find(x => x.key === key);
    return f ? f.km : null;
  };
  const serverPriceTrip = (from, to, seats, pz, pk, dz, dk) => {
    const s = s4Settings();
    const pkKm = pk != null ? localityKm(pk) : zoneKm(pz);
    const dkKm = dk != null ? localityKm(dk) : zoneKm(dz);
    const pc = globalThis.BARQ_PRICING.zoneCharge({ distanceKm: pkKm }, s);
    const dc = globalThis.BARQ_PRICING.zoneCharge({ distanceKm: dkKm }, s);
    const routeFare = globalThis.BARQ_PRICING.getRouteFare(from, to, s);
    const fareTotal = globalThis.BARQ_PRICING.round2(routeFare * seats);
    const requiresQuote = !!(pc.requiresQuote || dc.requiresQuote);
    const geoCharge = requiresQuote ? null : (s.geoMode === 'per_endpoint' ? pc.amount + dc.amount
      : s.geoMode === 'once_per_trip' ? Math.max(pc.amount, dc.amount) : pc.amount);
    return { kind: 'trip', routeFare, seats, fareTotal, geoCharge,
      geoMode: s.geo_mode, pickupSurcharge: pc.amount, dropoffSurcharge: dc.amount,
      total: requiresQuote ? null : globalThis.BARQ_PRICING.round2(fareTotal + geoCharge),
      requiresQuote, currency: 'JOD' };
  };

  const server = {
    row: initialRow, pullCount: 0, pushCount: 0, history: [], refreshGrants: 0, logoutCalls: 0, recoverCalls: [], rpcBodies: [],
    restCalls: [], geoGovs, geoLiwas, geoAreas, geoLocs, settingsRow, routePricing,
    users, vehicles, driverProfiles, documents, subscriptions, pointsLog, storageObjects,
    trips, bookings, parcels, commissions, payments, parcelCodes, notifications, auditLog, refCounters,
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
      /* ---- Stage 4 RPCs (CONTRACT.md §4) ----
         Fully synchronous handlers — the fake fetch body runs without
         awaits, so concurrent calls serialise in call order (the row-lock
         behaviour the real RPCs get from FOR UPDATE). */
      const STAGE4_FNS = ['publish_trip', 'book_trip_seats', 'request_booking', 'submit_parcel',
        'accept_booking', 'reject_booking', 'claim_parcel', 'pickup_parcel', 'deliver_parcel',
        'complete_booking', 'confirm_fare_payment', 'declare_dues', 'confirm_dues', 'reject_dues',
        'admin_set_quote', 'admin_approve_driver', 'admin_suspend_user'];
      const isStage4Rpc = u.pathname.startsWith('/rest/v1/rpc/') && STAGE4_FNS.includes(u.pathname.split('/').pop());
      if (isStage4Rpc){
        const fn = u.pathname.split('/').pop();
        server.rpcBodies.push({ fn, body: deep(body) });
        if (noStage4) return resp({ message: 'function not found' }, 404);
        const rec = authed(opts);
        if (!rec) return resp({ message: 'JWT required' }, 401);
        const fail = msg => resp({ message: msg }, 400);
        const me = () => users.find(r => r.app_user_id === rec.appUserId);
        const today = () => new Date().toISOString().slice(0, 10);
        const isSuspended = () => { const m = me(); return !!(m && m.status === 'suspended'); };
        const canWork = row => { // driver_can_work: approved + active + active subscription
          const u = row || me(); if (!u || u.role !== 'driver') return false;
          const prof = driverProfiles.find(r => r.user_id === u.id);
          if (!prof || prof.verification !== 'approved') return false;
          const sub = subscriptions.find(r => r.driver_id === u.id);
          return !!(sub && sub.status === 'active' && sub.end_date >= today());
        };
        const logAudit = (action, entity, entityId, details) => {
          auditLog.push({ actor_app_id: rec.appUserId, action, entity, entity_id: entityId, details: details || {}, at: nextStamp() });
        };
        const notify = (tableUserId, text) => { if (tableUserId) notifications.push({ user_id: tableUserId, text }); };
        const addPaymentRow = (kind, refAppId, payerId, payeeId, amount, method, status, direction) => {
          const row = { id: newUuid(), app_id: newUuid(), ref_code: nextRef('PAY'), kind, ref_id: refAppId,
            payer_id: payerId || null, payee_id: payeeId || null, amount: Math.round(Number(amount) * 100) / 100,
            method, status, direction, provider_ref: null, created_at: nextStamp(),
            confirmed_at: null, confirmed_by: null, rejected_at: null, rejected_by: null };
          payments.push(row); return row;
        };
        const addCommissionRow = (kind, bookingAppId, parcelAppId, driverTableId, amount) => {
          const bookingUuid = bookingAppId ? (bookings.find(b => b.app_id === bookingAppId) || {}).id || null : null;
          const parcelUuid = parcelAppId ? (parcels.find(p => p.app_id === parcelAppId) || {}).id || null : null;
          const existing = commissions.find(c => (kind === 'passenger' && bookingUuid && c.booking_id === bookingUuid)
            || (kind === 'parcel' && parcelUuid && c.parcel_id === parcelUuid));
          if (existing) return null; // the partial unique index — a duplicate commission is impossible
          const row = { id: newUuid(), app_id: newUuid(), ref_code: nextRef('C'), kind,
            booking_id: bookingUuid, parcel_id: parcelUuid, driver_id: driverTableId,
            amount: Math.round(Number(amount) * 100) / 100, status: 'owed',
            collection: settingsRow.commission_collection,
            driver_name: (users.find(r => r.id === driverTableId) || {}).name || null, created_at: nextStamp() };
          commissions.push(row); return row.ref_code;
        };
        const findTrip = k => trips.find(t => t.app_id === k || t.id === k);
        const findBooking = k => bookings.find(b => b.app_id === k || b.id === k);
        const findParcel = k => parcels.find(p => p.app_id === k || p.id === k);
        const CENTERS = globalThis.BARQ_seedState().centers.map(c => c.id);
        if (fn === 'publish_trip'){
          if (isSuspended()) return fail('account suspended');
          if (!canWork()) return fail('driver not approved or subscription inactive');
          if (!body.p_from_center || !body.p_to_center || body.p_from_center === body.p_to_center) return fail('invalid route');
          if (!CENTERS.includes(body.p_from_center) || !CENTERS.includes(body.p_to_center)) return fail('unknown center');
          const prof = driverProfiles.find(r => r.user_id === rec.tableUserId);
          const veh = prof ? vehicles.find(v => v.id === prof.vehicle_id) : null;
          const cap = veh ? veh.capacity : null;
          if (cap == null) return fail('no vehicle on file');
          if (body.p_seats == null || body.p_seats < 1 || body.p_seats > 4 || body.p_seats > cap) return fail('seats out of range');
          if (body.p_client_key != null){
            const ex = trips.find(t => t.client_key === body.p_client_key);
            if (ex) return resp({ trip_app_id: ex.app_id, trip_id: ex.id, duplicate: true });
          }
          const aid = newUuid();
          const row = { id: newUuid(), app_id: aid, client_key: body.p_client_key || null,
            driver_id: rec.tableUserId, vehicle_id: veh.id, from_center: body.p_from_center,
            to_center: body.p_to_center, trip_at: toTz(body.p_trip_at), seats_total: body.p_seats,
            seats_taken: 0, status: 'open', accepts_parcels: body.p_accepts_parcels !== false,
            vehicle_capacity: cap, driver_name: (me() || {}).name || null };
          trips.push(row);
          logAudit('نشر رحلة جديدة', 'trip', aid, { from: body.p_from_center, to: body.p_to_center, seats: body.p_seats });
          return resp({ trip_app_id: aid, trip_id: row.id, duplicate: false });
        }
        if (fn === 'book_trip_seats'){
          if (isSuspended()) return fail('suspended');
          if (body.p_key != null){
            const ex = bookings.find(b => b.client_key === body.p_key);
            if (ex) return resp({ booking_app_id: ex.app_id, booking_id: ex.id, duplicate: true });
          }
          const trip = findTrip(body.p_trip);
          if (!trip) return fail('no trip');
          if (trip.status !== 'open') return fail('not open');
          const drv = users.find(r => r.id === trip.driver_id);
          if (drv && drv.status === 'suspended') return fail('unavailable');
          if (body.p_seats == null || body.p_seats < 1 || body.p_seats > 4) return fail('seats out of range');
          if (trip.seats_taken + body.p_seats > trip.seats_total) return fail('full');
          const pm = body.p_pay || 'cash';
          if (!['cash', 'cliq'].includes(pm)) return fail('bad pay');
          const price = serverPriceTrip(trip.from_center, trip.to_center, body.p_seats, null, null, null, null);
          const taken = trip.seats_taken + body.p_seats;
          trip.seats_taken = taken;
          if (taken >= trip.seats_total) trip.status = 'full';
          const aid = newUuid();
          const brow = { id: newUuid(), app_id: aid, client_key: body.p_key || null,
            passenger_id: rec.tableUserId, driver_id: trip.driver_id, trip_id: trip.id,
            from_center: trip.from_center, to_center: trip.to_center,
            pickup_zone_id: null, dropoff_zone_id: null, pickup_path: null, delivery_path: null,
            pickup_locality: null, delivery_locality: null, pickup_type: 'center', pickup_address: '',
            trip_at: trip.trip_at, seats: body.p_seats, status: 'accepted', payment_method: pm,
            payment_status: pm === 'cliq' ? 'pending_driver_confirmation' : null,
            price_snapshot: price, tried_driver_ids: [],
            passenger_name: (me() || {}).name || null, passenger_phone: (me() || {}).phone || null,
            driver_name: (users.find(r => r.id === trip.driver_id) || {}).name || null,
            rating: null, immediate: false, requires_quote: false,
            payment_passenger_marked_at: null, payment_driver_confirmed_at: null };
          bookings.push(brow);
          if (pm === 'cliq')
            addPaymentRow('booking', aid, rec.tableUserId, trip.driver_id, price.total, 'cliq', 'pending_driver_confirmation', 'passenger_to_driver');
          logAudit('حجز مقاعد', 'booking', aid, { trip: body.p_trip, seats: body.p_seats });
          return resp({ booking_app_id: aid, booking_id: brow.id, duplicate: false, total: price.total, seats_taken: taken });
        }
        if (fn === 'request_booking'){
          if (isSuspended()) return fail('suspended');
          if (body.p_from === body.p_to) return fail('bad route');
          if (body.p_seats == null || body.p_seats < 1 || body.p_seats > 4) return fail('bad seats');
          const pm = body.p_pay || 'cash';
          if (!['cash', 'cliq'].includes(pm)) return fail('bad pay');
          if (body.p_key != null){
            const ex = bookings.find(b => b.client_key === body.p_key);
            if (ex) return resp({ booking_app_id: ex.app_id, booking_id: ex.id, duplicate: true });
          }
          const price = serverPriceTrip(body.p_from, body.p_to, body.p_seats, body.p_pz, body.p_pk, body.p_dz, body.p_dk);
          const quote = !!price.requiresQuote;
          const st = quote ? 'pending_quote' : 'pending_dispatch';
          const aid = newUuid();
          const brow = { id: newUuid(), app_id: aid, client_key: body.p_key || null,
            passenger_id: rec.tableUserId, driver_id: null, trip_id: null,
            from_center: body.p_from, to_center: body.p_to,
            pickup_zone_id: body.p_pz || null, dropoff_zone_id: body.p_dz || null,
            pickup_path: body.p_pk ? { key: body.p_pk } : null, delivery_path: body.p_dk ? { key: body.p_dk } : null,
            pickup_locality: null, delivery_locality: null, pickup_type: 'center',
            pickup_address: body.p_addr || '', trip_at: toTz(body.p_dt), seats: body.p_seats,
            status: st, payment_method: pm,
            payment_status: quote ? null : (pm === 'cliq' ? 'pending_driver_confirmation' : null),
            price_snapshot: quote ? null : price, tried_driver_ids: [],
            passenger_name: (me() || {}).name || null, passenger_phone: (me() || {}).phone || null,
            driver_name: null, rating: null, immediate: !!body.p_now, requires_quote: quote,
            payment_passenger_marked_at: null, payment_driver_confirmed_at: null };
          bookings.push(brow);
          if (!quote && pm === 'cliq')
            addPaymentRow('booking', aid, rec.tableUserId, null, price.total, 'cliq', 'pending_driver_confirmation', 'passenger_to_driver');
          logAudit('حجز جديد', 'booking', aid, {});
          return resp({ booking_app_id: aid, booking_id: brow.id, duplicate: false, status: st });
        }
        if (fn === 'submit_parcel'){
          if (isSuspended()) return fail('suspended');
          if (!body.p_from || !body.p_to || body.p_from === body.p_to) return fail('bad route');
          if (!['small', 'medium', 'large'].includes(body.p_size || 'small')) return fail('bad size');
          if (!body.p_desc || !String(body.p_desc).trim()) return fail('description required');
          if (!body.p_rname || !String(body.p_rname).trim() || !body.p_rphone || !String(body.p_rphone).trim()) return fail('recipient required');
          if (body.p_weight != null && body.p_weight <= 0) return fail('bad weight');
          if (body.p_key != null){
            const ex = parcels.find(p => p.client_key === body.p_key);
            if (ex) return resp({ parcel_app_id: ex.app_id, parcel_id: ex.id, duplicate: true });
          }
          const price = globalThis.BARQ_PRICING.computeParcelPrice({ fromId: body.p_from, toId: body.p_to,
            size: body.p_size, weightKg: body.p_weight, settings: s4Settings() });
          let pick, del;
          do { pick = String(1000 + Math.floor(Math.random() * 9000)); del = String(1000 + Math.floor(Math.random() * 9000)); } while (pick === del);
          const aid = newUuid();
          const prow = { id: newUuid(), app_id: aid, client_key: body.p_key || null,
            sender_id: rec.tableUserId, driver_id: null, from_center: body.p_from, to_center: body.p_to,
            pickup_zone_id: body.p_pz || null, delivery_zone_id: body.p_dz || null,
            pickup_path: body.p_pk ? { key: body.p_pk } : null, delivery_path: body.p_dk ? { key: body.p_dk } : null,
            pickup_locality: null, delivery_locality: null, size: body.p_size || 'small',
            weight_kg: body.p_weight, description: body.p_desc, category: body.p_cat || 'طرد عام',
            recipient_name: body.p_rname, recipient_phone: body.p_rphone, status: 'pending',
            delivery_code: del, pickup_proof: null, delivery_proof: null, price_snapshot: price,
            sender_name: (me() || {}).name || null, reject_reason: null, rejected_by: null,
            rejected_at: null, photo_name: '' };
          parcels.push(prow);
          parcelCodes.push({ parcel_id: prow.id, pickup_code: pick, delivery_code: del, pickup_attempts: 0, delivery_attempts: 0, created_at: nextStamp() });
          logAudit('إرسال أمانة', 'parcel', aid, {});
          return resp({ parcel_app_id: aid, parcel_id: prow.id, duplicate: false, total: price.total, pickup_code: pick, delivery_code: del });
        }
        if (fn === 'accept_booking'){
          if (isSuspended()) return fail('suspended');
          if (!canWork()) return fail('driver not eligible');
          const b = findBooking(body.p_booking);
          if (!b) return fail('no booking');
          if (b.status === 'assigned' && b.driver_id === rec.tableUserId){
            b.status = 'accepted';
            logAudit('قبول حجز مسند', 'booking', body.p_booking, {});
            return resp({ booking_app_id: body.p_booking, status: 'accepted', duplicate: false });
          }
          if (b.status === 'accepted' && b.driver_id === rec.tableUserId)
            return resp({ booking_app_id: body.p_booking, status: 'accepted', duplicate: true });
          if (b.status !== 'pending_dispatch' || b.driver_id != null) return fail('no longer available');
          if ((b.tried_driver_ids || []).includes(rec.tableUserId)) return fail('already rejected');
          const prof = driverProfiles.find(r => r.user_id === rec.tableUserId);
          if (!prof || prof.accepting !== true) return fail('not accepting');
          b.driver_id = rec.tableUserId; b.status = 'accepted';
          logAudit('قبول حجز', 'booking', body.p_booking, {});
          return resp({ booking_app_id: body.p_booking, status: 'accepted', duplicate: false });
        }
        if (fn === 'reject_booking'){
          if (isSuspended()) return fail('suspended');
          if (!canWork()) return fail('driver not eligible');
          const b = findBooking(body.p_booking);
          if (!b) return fail('no booking');
          if (!['pending_dispatch', 'assigned'].includes(b.status)) return fail('not open');
          if (b.status === 'assigned' && b.driver_id !== rec.tableUserId) return fail('not yours');
          const st = body.p_no_driver ? 'no_driver' : 'pending_dispatch';
          if (!(b.tried_driver_ids || []).includes(rec.tableUserId)) b.tried_driver_ids = [...(b.tried_driver_ids || []), rec.tableUserId];
          b.driver_id = null; b.status = st;
          logAudit('رفض حجز', 'booking', body.p_booking, { status: st });
          return resp({ booking_app_id: body.p_booking, status: st });
        }
        if (fn === 'claim_parcel'){
          if (isSuspended()) return fail('suspended');
          if (!canWork()) return fail('driver not eligible');
          const prof = driverProfiles.find(r => r.user_id === rec.tableUserId);
          if (!prof || prof.accepts_parcels !== true) return fail('driver does not accept parcels');
          const p = findParcel(body.p_parcel);
          if (!p) return fail('no parcel');
          if (p.status !== 'pending' || p.driver_id != null) return fail('already claimed');
          const rank = { small: 1, medium: 2, large: 3 }[p.size] || 1;
          const maxRank = { small: 1, medium: 2, large: 3 }[prof.max_parcel_size || 'large'] || 3;
          if (rank > maxRank) return fail('parcel exceeds driver max size');
          if (prof.max_parcel_weight_kg != null && p.weight_kg != null && p.weight_kg > prof.max_parcel_weight_kg)
            return fail('parcel exceeds driver max weight');
          p.driver_id = rec.tableUserId; p.status = 'assigned'; // the conditional UPDATE … WHERE driver_id IS NULL, serialised here
          notify(p.sender_id, 'تم تولّي أمانتك من قبل السائق.');
          logAudit('تولّي أمانة', 'parcel', body.p_parcel, {});
          return resp({ parcel_app_id: body.p_parcel, status: 'assigned' });
        }
        if (fn === 'pickup_parcel' || fn === 'deliver_parcel'){
          if (isSuspended()) return fail('suspended');
          const p = findParcel(body.p_parcel);
          if (!p) return fail('no parcel');
          if (p.driver_id !== rec.tableUserId) return fail('not your parcel');
          const codes = parcelCodes.find(c => c.parcel_id === p.id);
          if (!codes) return fail('no codes');
          if (fn === 'pickup_parcel'){
            if (p.status !== 'assigned') return fail('not awaiting pickup');
            if (codes.pickup_attempts >= 5) return fail('pickup attempts exhausted');
            if (body.p_code == null || body.p_code !== codes.pickup_code){
              codes.pickup_attempts++;
              return resp({ ok: false, error: 'wrong_code', attempts_left: 4 - (codes.pickup_attempts - 1) });
            }
            p.status = 'picked_up'; p.pickup_proof = { at: nextStamp(), code_ok: true };
            notify(p.sender_id, 'تم استلام أمانتك من قبل السائق.');
            logAudit('استلام أمانة', 'parcel', body.p_parcel, {});
            return resp({ ok: true, status: 'picked_up' });
          }
          if (p.status === 'delivered')
            return resp({ ok: true, status: 'delivered', duplicate: true });
          if (p.status !== 'picked_up') return fail('not awaiting delivery');
          if (codes.delivery_attempts >= 5) return fail('delivery attempts exhausted');
          if (body.p_code == null || body.p_code !== codes.delivery_code){
            codes.delivery_attempts++;
            return resp({ ok: false, error: 'wrong_code', attempts_left: 4 - (codes.delivery_attempts - 1) });
          }
          p.status = 'delivered'; p.delivery_proof = { at: nextStamp(), code_ok: true };
          const commRef = addCommissionRow('parcel', null, body.p_parcel, rec.tableUserId, settingsRow.commission_per_parcel);
          addPaymentRow('parcel', body.p_parcel, p.sender_id, rec.tableUserId,
            (p.price_snapshot || {}).total, 'cash', 'paid_to_driver', 'passenger_to_driver');
          notify(p.sender_id, 'تم تسليم أمانتك إلى المستلم.');
          logAudit('تسليم أمانة', 'parcel', body.p_parcel, { commission_ref: commRef });
          return resp({ ok: true, status: 'delivered', commission_ref: commRef });
        }
        if (fn === 'complete_booking'){
          if (isSuspended()) return fail('suspended');
          const b = findBooking(body.p_booking);
          if (!b) return fail('no booking');
          if (b.status === 'completed')
            return resp({ booking_app_id: body.p_booking, status: 'completed', duplicate: true });
          if (b.status !== 'accepted') return fail('not accepted');
          if (b.driver_id !== rec.tableUserId && rec.role !== 'admin') return fail('not your booking');
          b.status = 'completed';
          const comm = settingsRow.commission_per_passenger * (b.seats || 1);
          const commRef = addCommissionRow('passenger', body.p_booking, null, b.driver_id, comm);
          const total = (b.price_snapshot || {}).total;
          if (b.payment_method === 'cash' && total != null
            && !payments.some(pay => pay.kind === 'booking' && pay.ref_id === body.p_booking))
            addPaymentRow('booking', body.p_booking, b.passenger_id, b.driver_id, total, 'cash', 'paid_to_driver', 'passenger_to_driver');
          let awarded = false;
          const pts = Number(settingsRow.points_per_trip) || 0;
          if (pts > 0){
            const dup = pointsLog.find(r => r.user_id === b.passenger_id && r.ref_type === 'trip' && r.ref_id === body.p_booking);
            if (!dup){
              pointsLog.unshift({ id: 'pl-' + (++plN), user_id: b.passenger_id, delta: pts, reason: 'رحلة مكتملة',
                ref_type: 'trip', ref_id: body.p_booking, created_at: nextStamp() });
              const urow = users.find(r => r.id === b.passenger_id);
              if (urow) urow.points_balance += pts;
              awarded = true;
            }
          }
          notify(b.passenger_id, 'اكتملت رحلتك — شكراً لاستخدامك برق.');
          logAudit('إكمال حجز', 'booking', body.p_booking, { commission_ref: commRef, points_awarded: awarded });
          return resp({ booking_app_id: body.p_booking, status: 'completed', commission_ref: commRef, points_awarded: awarded });
        }
        if (fn === 'confirm_fare_payment'){
          if (isSuspended()) return fail('suspended');
          if (!['mark_paid', 'confirm'].includes(body.p_step)) return fail('bad step');
          const b = findBooking(body.p_booking);
          if (!b) return fail('no booking');
          if (body.p_step === 'mark_paid'){
            if (b.passenger_id !== rec.tableUserId) return fail('not your booking');
            if (!['accepted', 'completed'].includes(b.status)) return fail('not payable yet');
            b.payment_passenger_marked_at = nextStamp();
            logAudit('راكب علّم الدفع', 'booking', body.p_booking, {});
            return resp({ booking_app_id: body.p_booking, step: 'mark_paid' });
          }
          if (b.driver_id !== rec.tableUserId) return fail('driver only');
          if (!b.payment_passenger_marked_at) return fail('passenger has not marked paid');
          if (b.payment_status === 'confirmed')
            return resp({ booking_app_id: body.p_booking, step: 'confirm', duplicate: true });
          if (b.payment_method === 'cash'){
            if (!payments.some(pay => pay.kind === 'booking' && pay.ref_id === body.p_booking && pay.status === 'paid_to_driver'))
              return fail('no fare record');
            b.payment_status = 'confirmed'; b.payment_driver_confirmed_at = nextStamp();
            logAudit('سائق أكد استلام الأجرة', 'booking', body.p_booking, {});
            return resp({ booking_app_id: body.p_booking, step: 'confirm', cash: true });
          }
          const fare = payments.find(pay => pay.kind === 'booking' && pay.ref_id === body.p_booking && pay.status === 'pending_driver_confirmation');
          if (!fare) return fail('no pending fare record');
          fare.status = 'confirmed'; fare.confirmed_at = nextStamp(); fare.confirmed_by = rec.tableUserId;
          if (!fare.payee_id) fare.payee_id = rec.tableUserId;
          b.payment_status = 'confirmed'; b.payment_driver_confirmed_at = nextStamp();
          logAudit('سائق أكد استلام الأجرة', 'booking', body.p_booking, {});
          return resp({ booking_app_id: body.p_booking, step: 'confirm' });
        }
        if (fn === 'declare_dues'){
          if (isSuspended()) return fail('suspended');
          if (rec.role !== 'driver' && !canWork()) return fail('driver only');
          if (body.p_amount == null || body.p_amount <= 0) return fail('amount must be positive');
          if (body.p_provider_ref == null || !String(body.p_provider_ref).trim()) return fail('provider_ref is mandatory');
          const row = addPaymentRow('dues', null, rec.tableUserId, null, body.p_amount, 'cliq', 'pending_admin_confirmation', 'driver_to_platform');
          row.provider_ref = String(body.p_provider_ref).trim();
          logAudit('إعلان تحويل مستحقات', 'payment', row.app_id, { amount: body.p_amount });
          return resp({ payment_app_id: row.app_id, status: 'pending_admin_confirmation' });
        }
        if (fn === 'confirm_dues' || fn === 'reject_dues'){
          if (rec.role !== 'admin') return fail('admin only');
          const pay = payments.find(p => p.app_id === body.p_payment);
          if (!pay) return fail('no payment');
          if (pay.kind !== 'dues' || pay.status !== 'pending_admin_confirmation') return fail('not a pending dues declaration');
          if (fn === 'confirm_dues'){
            pay.status = 'confirmed'; pay.confirmed_at = nextStamp(); pay.confirmed_by = rec.tableUserId;
            const owed = commissions.filter(c => c.driver_id === pay.payer_id && c.status === 'owed')
              .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));
            let running = 0; const settled = [];
            for (const c of owed){ running = Math.round((running + Number(c.amount)) * 100) / 100;
              if (running <= Number(pay.amount)){ c.status = 'settled'; settled.push(c.ref_code); } else break; }
            logAudit('تأكيد مستحقات', 'payment', body.p_payment, { amount: pay.amount, settled_commissions: settled });
            return resp({ payment_app_id: body.p_payment, status: 'confirmed', settled_commissions: settled });
          }
          pay.status = 'rejected'; pay.rejected_at = nextStamp(); pay.rejected_by = rec.tableUserId;
          logAudit('رفض إعلان مستحقات', 'payment', body.p_payment, { reason: body.p_reason || '' });
          return resp({ payment_app_id: body.p_payment, status: 'rejected' });
        }
        if (fn === 'admin_set_quote'){
          if (rec.role !== 'admin') return fail('admin only');
          if (body.p_total == null || body.p_total <= 0) return fail('total must be positive');
          const b = findBooking(body.p_booking);
          if (!b) return fail('no booking');
          if (b.status !== 'pending_quote') return fail('not awaiting quote');
          const routeFare = globalThis.BARQ_PRICING.getRouteFare(b.from_center, b.to_center, s4Settings());
          const geo = Math.max(Math.round((Number(body.p_total) - routeFare) * 100) / 100, 0);
          b.status = 'pending_dispatch'; b.requires_quote = false;
          b.price_snapshot = { kind: 'trip', routeFare, seats: b.seats,
            fareTotal: Math.round(routeFare * (b.seats || 1) * 100) / 100, geoCharge: geo,
            total: Math.round(Number(body.p_total) * 100) / 100, requiresQuote: false,
            currency: 'JOD', quotedByAdmin: true };
          logAudit('اعتماد تسعيرة تقديرية', 'booking', body.p_booking, { total: body.p_total });
          return resp({ booking_app_id: body.p_booking, status: 'pending_dispatch', total: Math.round(Number(body.p_total) * 100) / 100 });
        }
        if (fn === 'admin_approve_driver'){
          if (rec.role !== 'admin') return fail('admin only');
          const urow = users.find(r => r.app_user_id === body.p_app_user_id);
          if (!urow) return fail('unknown user');
          const prof = driverProfiles.find(r => r.user_id === urow.id);
          if (body.p_approve){
            if (prof) prof.verification = 'approved';
            urow.role = 'driver';
            if (body.p_grant_free_month && !subscriptions.some(s => s.driver_id === urow.id && s.status === 'active' && s.end_date >= today())){
              const start = today();
              const end = new Date(start + 'T00:00:00Z'); end.setMonth(end.getMonth() + 1);
              subscriptions.push({ id: 'sub-' + urow.app_user_id, driver_id: urow.id, plan: 'monthly',
                price: 0, start_date: start, end_date: end.toISOString().slice(0, 10), founding_free: true, status: 'active' });
            }
            notify(urow.id, 'تم اعتمادك سائقاً في برق — يمكنك الآن استقبال الحجوزات ونشر الرحلات.');
          } else {
            if (prof) prof.verification = 'rejected';
            urow.role = 'passenger';
            notify(urow.id, 'تم رفض طلبك كسائق في برق.');
          }
          logAudit(body.p_approve ? 'اعتماد سائق' : 'رفض سائق', 'user', body.p_app_user_id, { free_month: !!body.p_grant_free_month });
          return resp({ app_user_id: body.p_app_user_id, approved: !!body.p_approve });
        }
        if (fn === 'admin_suspend_user'){
          if (rec.role !== 'admin') return fail('admin only');
          if (body.p_app_user_id === rec.appUserId) return fail('cannot suspend yourself');
          const urow = users.find(r => r.app_user_id === body.p_app_user_id);
          if (!urow) return fail('unknown user');
          if (urow.role === 'admin') return fail('cannot suspend an admin');
          if (body.p_suspend){
            urow.status = 'suspended'; urow.suspended_at = nextStamp(); urow.suspended_reason = body.p_reason || '';
          } else {
            urow.status = 'active'; urow.suspended_at = null; urow.suspended_reason = null;
          }
          notify(urow.id, body.p_suspend ? 'تم إيقاف حسابك في برق.' : 'تمت إعادة تفعيل حسابك في برق.');
          logAudit(body.p_suspend ? 'إيقاف مستخدم' : 'إعادة تفعيل مستخدم', 'user', body.p_app_user_id, { reason: body.p_reason || '' });
          return resp({ app_user_id: body.p_app_user_id, suspended: !!body.p_suspend });
        }
        return resp({ message: 'unhandled stage4 rpc ' + fn }, 500);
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
      /* ---- Stage 4 REST: the fake enforces the SQL's RLS matrix ----
         Reads per role; NO direct writes for authenticated users (RPCs
         only); anon revoked everywhere. */
      const isStage4 = ['trips', 'bookings', 'parcels', 'commissions', 'payments', 'parcel_codes', 'published_trips']
        .includes(u.pathname.split('/').pop()) && u.pathname.startsWith('/rest/v1/');
      if (isStage4){
        const method = (opts.method || 'GET').toUpperCase();
        const rec = authed(opts);
        server.restCalls.push({ method, path: u.pathname, query: u.search, body: deep(body) });
        if (noStage4) return resp({ message: 'table not found' }, 404);
        if (!rec) return resp({ message: 'JWT required' }, 401);
        const isAdmin = rec.role === 'admin';
        const table = u.pathname.split('/').pop();
        if (method !== 'GET') return resp({ message: 'no direct writes — use the RPCs' }, 403);
        if (table === 'published_trips'){
          const rows = trips.filter(t => ['open', 'full'].includes(t.status)).map(t => {
            const drv = users.find(r => r.id === t.driver_id) || {};
            const prof = driverProfiles.find(r => r.user_id === t.driver_id) || {};
            const veh = prof.vehicle_id ? vehicles.find(v => v.id === prof.vehicle_id) : null;
            return { trip_app_id: t.app_id, from_center: t.from_center, to_center: t.to_center,
              trip_at: t.trip_at, seats_total: t.seats_total, seats_taken: t.seats_taken,
              accepts_parcels: t.accepts_parcels, status: t.status, driver_name: drv.name || t.driver_name || null,
              driver_rating: prof.rating == null ? null : prof.rating,
              vehicle_make: veh ? veh.make : null, vehicle_plate: veh ? veh.plate : null, vehicle_year: veh ? veh.year : null };
          });
          return resp(deep(rows));
        }
        if (table === 'trips') return resp(deep(trips));
        if (table === 'bookings')
          return resp(deep(isAdmin ? bookings : bookings.filter(b => b.passenger_id === rec.tableUserId || b.driver_id === rec.tableUserId)));
        if (table === 'parcels')
          return resp(deep(isAdmin ? parcels : parcels.filter(p =>
            p.sender_id === rec.tableUserId || p.driver_id === rec.tableUserId
            || (p.status === 'pending' && !p.driver_id && rec.role === 'driver'))));
        if (table === 'commissions')
          return resp(deep(isAdmin ? commissions : commissions.filter(c => c.driver_id === rec.tableUserId)));
        if (table === 'payments')
          return resp(deep(isAdmin ? payments : payments.filter(p => p.payer_id === rec.tableUserId || p.payee_id === rec.tableUserId)));
        if (table === 'parcel_codes'){
          if (isAdmin) return resp(deep(parcelCodes));
          const mine = parcels.filter(p => p.sender_id === rec.tableUserId).map(p => p.id);
          return resp(deep(parcelCodes.filter(c => mine.includes(c.parcel_id))));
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
async function bootLoggedIn(email, password, serverOpts){
  currentServer = makeServer(seedRow(4), serverOpts);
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
  if (!serverOpts || serverOpts.stage4 !== false){
    await h.SYNC.loadTripsMoney();
    assert.ok(h.SYNC.tripsMoney().loaded, 'tripsMoney loaded');
  }
  return { ...h, ls };
}
const blobTrip = (ls, id) => stateOf(ls).trips.find(x => x.id === id);
const blobBooking = (ls, id) => stateOf(ls).bookings.find(x => x.id === id);
const blobParcel = (ls, id) => stateOf(ls).parcels.find(x => x.id === id);
const blobCommission = (ls, id) => stateOf(ls).commissions.find(x => x.id === id);
const blobPayment = (ls, id) => stateOf(ls).payments.find(x => x.id === id);
const s4 = {
  trip: id => currentServer.trips.find(r => r.app_id === id),
  booking: id => currentServer.bookings.find(r => r.app_id === id),
  parcel: id => currentServer.parcels.find(r => r.app_id === id),
  commission: ref => currentServer.commissions.find(r => r.ref_code === ref),
  payment: ref => currentServer.payments.find(r => r.ref_code === ref),
  codes: appId => { const p = currentServer.parcels.find(r => r.app_id === appId); return currentServer.parcelCodes.find(c => c.parcel_id === (p && p.id)); },
};
const rpcAs = async (email, fn, body) => {
  const ses = currentServer.storedSession(email, true, false);
  const res = await currentServer.fetch('https://fake.supabase.co/rest/v1/rpc/' + fn,
    { method: 'POST', headers: { apikey: 'anon-test', Authorization: 'Bearer ' + ses.access_token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
};
const getAs = async (email, table) => {
  const ses = currentServer.storedSession(email, true, false);
  const res = await currentServer.fetch(`https://fake.supabase.co/rest/v1/${table}?select=*`,
    { method: 'GET', headers: { apikey: 'anon-test', Authorization: 'Bearer ' + ses.access_token, 'Content-Type': 'application/json' } });
  return { status: res.status, json: await res.json().catch(() => null) };
};
async function bootAs(email, password){
  const ls = makeLS({ barq_auth_v1: JSON.stringify(currentServer.storedSession(email, true, false)) });
  const h = boot(ls);
  await tick(50);
  await h.A.login(formEv({ identifier: email, password }));
  await tick(50);
  await h.SYNC.loadTripsMoney();
  assert.ok(h.SYNC.tripsMoney().loaded, 'tripsMoney loaded for ' + email);
  return { ...h, ls };
}
const bookStub = over => Object.assign({
  fromId: { value: 'mafraq' }, toId: { value: 'amman' },
  pickupZoneId: { value: 'z-mafraq-base' }, dropoffZoneId: { value: 'z-amman-base' },
  pickupAddress: { value: '' }, datetime: { value: '2026-12-06T08:00' },
  seats: { value: '1' }, paymentMethod: { value: 'cash' }
}, over || {});
const parcelStub = over => Object.assign({
  fromId: { value: 'amman' }, toId: { value: 'jerash' },
  pickupZoneId: { value: 'z-sweileh' }, deliveryZoneId: { value: 'z-jerash-base' },
  size: { value: 'medium' }, weightKg: { value: '6' },
  description: { value: 'علبة هدايا وملابس' }, photoName: { value: '' },
  recipientName: { value: 'منى العمري' }, recipientPhone: { value: '0798888888' }
}, over || {});

const blobUser = (ls, id) => stateOf(ls).users.find(x => x.id === id);
const SMALL_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('R1: trips/bookings/parcels load from tables + overlay over the blob; counts 4/3/2/2/3, board 3', async () => {
  const row = seedRow(4);
  row.state.bookings.find(b => b.id === 'b2').price_snapshot.total = 999; // the table must win over a tampered blob
  row.state.trips.find(t => t.id === 't1').bookedSeats = 0;
  currentServer = makeServer(row);
  const ls = makeLS({ barq_auth_v1: JSON.stringify(currentServer.storedSession('admin@barq.jo', true, false)) });
  const h = boot(ls);
  await tick(50);
  await h.SYNC.loadRef();
  await h.SYNC.loadIdentity();
  await h.SYNC.loadTripsMoney();
  assert.ok(h.SYNC.tripsMoney().loaded, 'tripsMoney loaded');
  assert.deepEqual(h.SYNC.tripsMoney().counts, { trips: 4, bookings: 3, parcels: 2, commissions: 2, payments: 3, board: 3 },
    'the tables load with the seed counts and the board lists the 3 open trips');
  assert.ok(h.SYNC.tripsMoney().board.every(r => !('phone' in r) && !('email' in r) && !Object.keys(r).some(k => /cliq/i.test(k))),
    'no board row carries a phone, email or CliQ key');
  await h.A.login(formEv({ identifier: 'admin@barq.jo', password: 'admin123' }));
  await tick(50);
  assert.equal(blobBooking(ls, 'b2').price_snapshot.total, 11, 'the table snapshot (11) wins over the tampered blob (999)');
  assert.equal(blobTrip(ls, 't1').bookedSeats, 1, 'the table seats_taken (1) wins over the blob (0)');
  assert.equal(blobTrip(ls, 't3').acceptsParcels, false, 't3 does not accept parcels (table)');
  assert.equal(blobParcel(ls, 'p1').status, 'delivered', 'p1 is delivered (table)');
  assert.equal(blobParcel(ls, 'p1').deliveryCode, '7379', 'the delivery code mirrors from the parcels row');
  /* The seed parcels carry no proofCode, so the boot migration assigns a
     random 4-digit one — and re-randomizes it when the sync pull replaces
     state (the server blob carries no code). Judge the overlay by a second
     load after the state has settled: the overlay itself must not move it. */
  const settledCode = blobParcel(ls, 'p1').proofCode;
  assert.ok(/^[0-9]{4}$/.test(settledCode), 'the blob carries a 4-digit pickup code after the load');
  await h.SYNC.loadTripsMoney();
  await tick(50);
  assert.equal(blobParcel(ls, 'p1').proofCode, settledCode, 'the blob pickup code is never overwritten by the overlay');
  assert.equal(blobCommission(ls, 'c1').status, 'owed', 'seed commissions are owed (the blob carries no status)');
  assert.equal(blobCommission(ls, 'c1').refCode, 'C-000001', 'the ref code merges from the table');
  assert.equal(blobPayment(ls, 'pay3').refCode, 'PAY-000003', 'the payment ref merges from the table');
});

test('R2: book_trip_seats atomicity — two concurrent claims for the last seats, only one wins; the app-level loser fails cleanly', async () => {
  currentServer = makeServer(seedRow(4));
  const a = await bootAs('passenger@barq.jo', 'pass123'); // u-pass1
  const b = await bootAs('pass2@barq.jo', 'pass123');     // u-pass2 — his blob goes stale after the race
  // t1 has 3 seats left (1/4 taken). Two concurrent 3-seat claims: exactly one wins.
  const [r1, r2] = await Promise.all([
    rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: 't1', p_seats: 3, p_pay: 'cash', p_key: 'race-1' }),
    rpcAs('pass2@barq.jo', 'book_trip_seats', { p_trip: 't1', p_seats: 3, p_pay: 'cash', p_key: 'race-2' }),
  ]);
  assert.deepEqual([r1.status, r2.status].sort(), [200, 400], 'exactly one of the two concurrent claims succeeds');
  const winner = r1.status === 200 ? r1.json : r2.json;
  assert.equal(winner.seats_taken, 4, 'the winner takes the last seats');
  assert.equal(s4.trip('t1').seats_taken, 4, 'the trip is full server-side');
  assert.equal(s4.trip('t1').status, 'full', 'the trip flips to full');
  assert.equal(currentServer.bookings.filter(x => x.trip_id === s4.trip('t1').id && x.seats === 3).length, 1, 'exactly one 3-seat booking references t1 (the race winner; seed b3 holds the other seat)');
  // App level: the stale instance still thinks 3 seats are free — the RPC refuses and nothing is mirrored.
  const before = stateOf(b.ls).bookings.length;
  setEl('ts-t1', '1');
  b.A.bookTrip('t1');
  b.A.confirmTripBooking('t1');
  await tick(80);
  assert.equal(stateOf(b.ls).bookings.length, before, 'the losing app-level booking creates no blob record');
  assert.equal(blobTrip(b.ls, 't1').bookedSeats, 1, 'the stale blob trip is untouched by the rejection');
  const winIsA = winner.passenger_id === '77777777-7777-7777-7777-777777777777'; // pass1's table uuid
  await a.SYNC.loadTripsMoney();
  assert.equal(a.SYNC.tripsMoney().counts.bookings, winIsA ? 3 : 2, 'a refresh shows the winner’s new booking in his own RLS view and nothing in the loser’s');
});

test('R3: server price wins — a tampered client price is ignored, the RPC total is stored', async () => {
  const h = await bootLoggedIn('passenger@barq.jo', 'pass123');
  const P = globalThis.BARQ_PRICING;
  const orig = P.computeTripPrice;
  try {
    P.computeTripPrice = () => ({ kind: 'trip', routeFare: 999, seats: 2, fareTotal: 1998, geoCharge: 0, geoMode: 'per_pickup_only', geoDetail: '', pickupSurcharge: 0, dropoffSurcharge: 0, total: 999, requiresQuote: false, currency: 'JOD', breakdown: ['أجرة المسار: 999 × 2 مقعد = 1998 د.أ'] });
    setEl('ts-t1', '2');
    h.A.bookTrip('t1');
    h.A.confirmTripBooking('t1');
    assert.ok(await waitFor(() => stateOf(h.ls).bookings.length === 4, 3000), 'the booking lands in the blob');
    const bk = stateOf(h.ls).bookings[0];
    assert.equal(bk.price_snapshot.total, 10, 'the blob snapshot carries the SERVER total (2 × 5), not the tampered 999');
    assert.equal(bk.seats, 2, 'two seats booked');
    const call = currentServer.rpcBodies.find(r => r.fn === 'book_trip_seats');
    assert.ok(call, 'book_trip_seats was called');
    assert.deepEqual(Object.keys(call.body).sort(), ['p_key', 'p_pay', 'p_seats', 'p_trip'], 'the RPC body carries no price field');
    assert.equal(s4.trip('t1').seats_taken, 3, 'server seats_taken is 1 + 2');
    assert.equal(s4.booking(bk.tableAppId).price_snapshot.total, 10, 'the table snapshot is the server price');
  } finally { P.computeTripPrice = orig; }
});

test('R4: claim_parcel atomic — the first claim wins; the second fails and the blob is untouched', async () => {
  currentServer = makeServer(seedRow(4));
  const d1 = await bootAs('driver@barq.jo', 'driver123');
  d1.A.parcelClaim('p2');
  assert.ok(await waitFor(() => s4.parcel('p2').status === 'assigned', 3000), 'the claim lands server-side');
  assert.equal(s4.parcel('p2').driver_id, '33333333-3333-3333-3333-333333333333', 'driver1 owns p2');
  assert.equal(blobParcel(d1.ls, 'p2').status, 'assigned', 'the blob mirrors the assignment');
  assert.equal(blobParcel(d1.ls, 'p2').driverId, 'u-driver1', 'the blob names driver1');
  // A second claim for the same parcel — direct RPC race on a fresh parcel.
  const p = await bootAs('passenger@barq.jo', 'pass123');
  p.A.submitParcel({ preventDefault(){}, target: parcelStub() });
  assert.ok(await waitFor(() => currentServer.parcels.length === 3, 3000), 'the fresh parcel lands');
  const fresh = currentServer.parcels[2];
  const [c1, c2] = await Promise.all([
    rpcAs('driver@barq.jo', 'claim_parcel', { p_parcel: fresh.app_id }),
    rpcAs('driver2@barq.jo', 'claim_parcel', { p_parcel: fresh.app_id }),
  ]);
  assert.deepEqual([c1.status, c2.status].sort(), [200, 400], 'exactly one of the two concurrent claims wins');
  const winner = c1.status === 200 ? '33333333-3333-3333-3333-333333333333' : '44444444-4444-4444-4444-444444444444';
  assert.equal(fresh.driver_id, winner, 'the winner owns the fresh parcel');
  assert.equal(fresh.status, 'assigned', 'the fresh parcel is assigned once');
  // App level: the winner's own instance sees the parcel as his; the
  // loser's instance sees it as taken (shared blob push) and his claim
  // changes nothing server-side or in the blob.
  await p.SYNC.flush(); // push the fresh parcel into the shared blob first
  const win = await bootAs(c1.status === 200 ? 'driver@barq.jo' : 'driver2@barq.jo', 'driver123');
  const winBlob = stateOf(win.ls).parcels.find(x => x.tableAppId === fresh.app_id);
  assert.ok(winBlob, 'the winner sees the parcel');
  assert.equal(winBlob.status, 'assigned', 'the winner’s blob shows the assignment');
  assert.equal(winBlob.driverId, winner === '33333333-3333-3333-3333-333333333333' ? 'u-driver1' : 'u-driver2', 'the winner’s blob names him');
  const loser = await bootAs(c1.status === 200 ? 'driver2@barq.jo' : 'driver@barq.jo', 'driver123');
  const loserBlob = stateOf(loser.ls).parcels.find(x => x.tableAppId === fresh.app_id);
  assert.ok(loserBlob, 'the loser sees the parcel (from the shared blob)');
  assert.equal(loserBlob.status, 'pending', 'the loser’s blob is stale-pending — his table read hides the assigned parcel (RLS)');
  assert.equal(loserBlob.driverId, null, 'the loser’s blob names no driver yet');
  const before = JSON.stringify(s4.parcel(fresh.app_id));
  const claimsBefore = currentServer.rpcBodies.filter(r => r.fn === 'claim_parcel' && r.body.p_parcel === fresh.app_id).length;
  loser.A.parcelClaim(loserBlob.id);
  await tick(80);
  assert.equal(currentServer.rpcBodies.filter(r => r.fn === 'claim_parcel' && r.body.p_parcel === fresh.app_id).length, claimsBefore + 1, 'the losing app-level claim reaches the RPC and is refused there');
  assert.equal(JSON.stringify(s4.parcel(fresh.app_id)), before, 'the refused claim changes nothing server-side');
  assert.equal(stateOf(loser.ls).parcels.find(x => x.tableAppId === fresh.app_id).status, 'pending', 'the loser’s blob is untouched by the refusal');
});

test('R5: deliver_parcel — wrong codes rejected with attempts_left, 5 tries exhaust the stage, the correct code completes + commission + fare, NO points', async () => {
  currentServer = makeServer(seedRow(4));
  const d1 = await bootAs('driver@barq.jo', 'driver123');
  d1.A.parcelClaim('p2');
  assert.ok(await waitFor(() => s4.parcel('p2').status === 'assigned', 3000), 'p2 claimed');
  // Wrong pickup codes: the attempt counter survives, attempts_left counts down.
  setEl('pp-p2', '0000');
  d1.A.parcelProof('p2', 'pickup');
  await tick(80);
  assert.ok(el('ppe-p2').textContent.includes('المحاولات المتبقية: 4'), 'first wrong pickup code leaves 4 attempts');
  assert.equal(s4.codes('p2').pickup_attempts, 1, 'one pickup attempt spent');
  setEl('pp-p2', '1111');
  d1.A.parcelProof('p2', 'pickup');
  await tick(80);
  assert.ok(el('ppe-p2').textContent.includes('المحاولات المتبقية: 3'), 'second wrong pickup code leaves 3 attempts');
  assert.equal(blobParcel(d1.ls, 'p2').status, 'assigned', 'wrong codes change nothing');
  setEl('pp-p2', '7118');
  d1.A.parcelProof('p2', 'pickup');
  assert.ok(await waitFor(() => blobParcel(d1.ls, 'p2').status === 'picked_up', 3000), 'the correct pickup code picks the parcel up');
  assert.equal(s4.parcel('p2').status, 'picked_up', 'the table agrees');
  // Wrong delivery codes: five wrong tries exhaust the stage.
  for (let i = 0; i < 5; i++){
    setEl('pd-p2', '000' + i);
    d1.A.parcelProof('p2', 'deliver');
    await tick(80);
    assert.ok(el('pde-p2').textContent.includes('المحاولات المتبقية: ' + (4 - i)), 'wrong delivery code ' + (i + 1) + ' leaves ' + (4 - i) + ' attempts');
  }
  assert.equal(s4.codes('p2').delivery_attempts, 5, 'five delivery attempts spent');
  setEl('pd-p2', '7060'); // the CORRECT code — but the stage is exhausted
  d1.A.parcelProof('p2', 'deliver');
  await tick(80);
  assert.equal(s4.parcel('p2').status, 'picked_up', 'an exhausted stage refuses even the correct code');
  assert.equal(currentServer.commissions.filter(c => c.kind === 'parcel').length, 1, 'no parcel commission for the undelivered parcel');
  // Happy path on a fresh parcel: the correct codes complete it in one transaction.
  const p = await bootAs('passenger@barq.jo', 'pass123');
  p.A.submitParcel({ preventDefault(){}, target: parcelStub() });
  assert.ok(await waitFor(() => currentServer.parcels.length === 3, 3000), 'the fresh parcel lands');
  const fresh = currentServer.parcels[2];
  const codes = s4.codes(fresh.app_id);
  await p.SYNC.flush(); // push the fresh parcel into the shared blob before the driver boots
  const d2 = await bootAs('driver@barq.jo', 'driver123');
  const blobFresh = stateOf(d2.ls).parcels.find(x => x.tableAppId === fresh.app_id);
  d2.A.parcelClaim(blobFresh.id);
  assert.ok(await waitFor(() => s4.parcel(fresh.app_id).status === 'assigned', 3000), 'the fresh parcel is claimed');
  setEl('pp-' + blobFresh.id, codes.pickup_code);
  d2.A.parcelProof(blobFresh.id, 'pickup');
  assert.ok(await waitFor(() => s4.parcel(fresh.app_id).status === 'picked_up', 3000), 'the fresh parcel is picked up');
  const ptsBefore = currentServer.pointsLog.length;
  setEl('pd-' + blobFresh.id, codes.delivery_code);
  d2.A.parcelProof(blobFresh.id, 'deliver');
  assert.ok(await waitFor(() => s4.parcel(fresh.app_id).status === 'delivered', 3000), 'the fresh parcel is delivered');
  const comm = currentServer.commissions.find(c => c.kind === 'parcel' && c.parcel_id === fresh.id);
  assert.ok(comm, 'a parcel commission exists');
  assert.equal(comm.amount, 0.5, 'the parcel commission is 0.50');
  assert.equal(comm.ref_code, 'C-000003', 'the commission takes the next C- ref');
  const fare = currentServer.payments.find(pay => pay.kind === 'parcel' && pay.ref_id === fresh.app_id);
  assert.ok(fare, 'a cash fare record exists');
  assert.equal(fare.amount, 8.5, 'the fare is the parcel total (5 × 1.5 + 1)');
  assert.equal(fare.status, 'paid_to_driver', 'the fare is paid to the driver');
  assert.equal(currentServer.pointsLog.length, ptsBefore, 'delivering a parcel awards NO points (contract, not the task text)');
  assert.equal(blobParcel(d2.ls, blobFresh.id).status, 'delivered', 'the blob mirrors the delivery');
});

test('R6: complete_booking — 2 seats = 1.00 commission, fare record, points once; a duplicate call awards nothing', async () => {
  const h = await bootLoggedIn('driver@barq.jo', 'driver123');
  h.A.completeBooking('b2');
  assert.ok(await waitFor(() => s4.booking('b2').status === 'completed', 3000), 'the booking completes server-side');
  const comm = s4.commission('C-000003');
  assert.ok(comm, 'a commission row exists');
  assert.equal(comm.amount, 1.00, 'two seats × 0.50 = 1.00');
  assert.equal(comm.kind, 'passenger', 'a passenger commission');
  const fare = s4.payment('PAY-000004');
  assert.ok(fare, 'a fare record exists');
  assert.equal(fare.kind, 'booking', 'a booking fare');
  assert.equal(fare.ref_id, 'b2', 'the fare references the booking');
  assert.equal(fare.amount, 11, 'the fare is the booking total');
  assert.equal(fare.status, 'paid_to_driver', 'cash fare is paid to the driver');
  assert.equal(currentServer.pointsLog.filter(r => r.ref_type === 'trip' && r.ref_id === 'b2').length, 1, 'exactly one points row');
  assert.equal(currentServer.users.find(r => r.app_user_id === 'u-pass2').points_balance, 1, 'the passenger balance is +1');
  assert.equal(blobUser(h.ls, 'u-pass2').pointsBalance, 1, 'the blob balance mirrors the award');
  assert.equal(blobCommission(h.ls, 'c1').status, 'owed', 'the seed commission stays owed');
  // Duplicate completion: the RPC answers duplicate:true and nothing moves.
  const dup = await rpcAs('driver@barq.jo', 'complete_booking', { p_booking: 'b2' });
  assert.equal(dup.status, 200, 'the duplicate call answers');
  assert.equal(dup.json.duplicate, true, 'the duplicate is flagged');
  assert.equal(currentServer.commissions.length, 3, 'no second commission');
  assert.equal(currentServer.payments.length, 4, 'no second fare record');
  assert.equal(currentServer.pointsLog.filter(r => r.ref_type === 'trip' && r.ref_id === 'b2').length, 1, 'no second points row');
  h.A.completeBooking('b2'); // already completed — the handler refuses before any RPC
  await tick(80);
  assert.equal(currentServer.commissions.length, 3, 're-completing awards nothing');
});

test('R7: fare handshake — confirm before mark_paid raises; cash via the completion-created record; CliQ payee filled on confirm', async () => {
  currentServer = makeServer(seedRow(4));
  // Cash: the driver cannot confirm before the passenger marks paid.
  let d = await bootAs('driver@barq.jo', 'driver123');
  d.A.confirmPaymentReceived('b2');
  await tick(80);
  assert.equal(s4.booking('b2').payment_status, null, 'no confirm without the passenger mark');
  assert.equal(blobBooking(d.ls, 'b2').paymentStatus, null, 'the blob is untouched by the refusal');
  d.A.completeBooking('b2');
  assert.ok(await waitFor(() => s4.booking('b2').status === 'completed', 3000), 'b2 completes (the cash fare record is created)');
  await d.SYNC.flush(); // the next instance boots from the pushed blob
  const fare = currentServer.payments.find(pay => pay.kind === 'booking' && pay.ref_id === 'b2');
  assert.ok(fare, 'completion created the cash fare record');
  assert.equal(fare.status, 'paid_to_driver', 'the cash fare is paid_to_driver');
  let p = await bootAs('pass2@barq.jo', 'pass123');
  p.A.markBookingPaid('b2');
  assert.ok(await waitFor(() => s4.booking('b2').payment_passenger_marked_at != null, 3000), 'the passenger mark lands');
  await p.SYNC.flush(); // the next instance boots from the pushed blob
  d = await bootAs('driver@barq.jo', 'driver123');
  d.A.confirmPaymentReceived('b2');
  assert.ok(await waitFor(() => s4.booking('b2').payment_status === 'confirmed', 3000), 'the driver confirm settles the cash fare');
  assert.equal(blobBooking(d.ls, 'b2').paymentStatus, 'confirmed', 'the blob mirrors the settlement');
  assert.equal(currentServer.payments.find(pay => pay.kind === 'booking' && pay.ref_id === 'b2').status, 'paid_to_driver', 'the cash fare row itself stays paid_to_driver');
  // CliQ: the fare row starts with payee NULL; the driver confirm fills it in.
  p = await bootAs('passenger@barq.jo', 'pass123');
  p.A.submitBook({ preventDefault(){}, target: bookStub({ paymentMethod: { value: 'cliq' } }) });
  assert.ok(await waitFor(() => currentServer.bookings.length === 4, 3000), 'the CliQ request lands');
  await p.SYNC.flush(); // push the CliQ request into the shared blob before the driver boots
  const nb = currentServer.bookings[3];
  assert.equal(nb.payment_method, 'cliq', 'the request is CliQ');
  assert.equal(nb.status, 'pending_dispatch', 'the request is dispatched');
  assert.equal(nb.price_snapshot.total, 5, 'the server priced the request (5 + 0)');
  const cliqFare = currentServer.payments.find(pay => pay.kind === 'booking' && pay.ref_id === nb.app_id);
  assert.ok(cliqFare, 'the CliQ fare row exists');
  assert.equal(cliqFare.payee_id, null, 'the CliQ fare payee is NULL while the driver is unknown');
  assert.equal(cliqFare.status, 'pending_driver_confirmation', 'the CliQ fare is pending');
  d = await bootAs('driver@barq.jo', 'driver123');
  const dBlobId = stateOf(d.ls).bookings.find(x => x.tableAppId === nb.app_id).id;
  d.A.driverAccept(dBlobId);
  assert.ok(await waitFor(() => s4.booking(nb.app_id).status === 'accepted', 3000), 'the driver accepts');
  await d.SYNC.flush(); // the accept must reach the shared blob before the passenger re-boots
  d.A.completeBooking(dBlobId);
  assert.ok(await waitFor(() => s4.booking(nb.app_id).status === 'completed', 3000), 'the CliQ booking completes');
  await d.SYNC.flush(); // the completion must reach the shared blob before the passenger re-boots
  p = await bootAs('passenger@barq.jo', 'pass123');
  const pBlobId = stateOf(p.ls).bookings.find(x => x.tableAppId === nb.app_id).id;
  p.A.markBookingPaid(pBlobId);
  assert.ok(await waitFor(() => s4.booking(nb.app_id).payment_passenger_marked_at != null, 3000), 'the passenger marks the CliQ fare paid');
  await p.SYNC.flush(); // the mark must reach the shared blob before the driver re-boots
  d = await bootAs('driver@barq.jo', 'driver123');
  const dBlobId2 = stateOf(d.ls).bookings.find(x => x.tableAppId === nb.app_id).id;
  d.A.confirmPaymentReceived(dBlobId2);
  assert.ok(await waitFor(() => s4.booking(nb.app_id).payment_status === 'confirmed', 3000), 'the driver confirm settles the CliQ fare');
  const settled = currentServer.payments.find(pay => pay.kind === 'booking' && pay.ref_id === nb.app_id);
  assert.equal(settled.status, 'confirmed', 'the CliQ fare row is confirmed');
  assert.equal(settled.payee_id, '33333333-3333-3333-3333-333333333333', 'the confirm fills in the driver payee');
});

test('R8: dues — no provider_ref rejected, with ref stays pending and does NOT reduce owed, confirm settles FIFO, reject restores owed', async () => {
  const h = await bootLoggedIn('driver@barq.jo', 'driver123');
  const owedOf = () => currentServer.commissions.filter(c => c.driver_id === '33333333-3333-3333-3333-333333333333' && c.status === 'owed')
    .reduce((s, c) => s + Number(c.amount), 0);
  assert.equal(owedOf(), 1.00, 'driver1 owes 1.00 (two seed commissions)');
  // No provider_ref → refused before any RPC, nothing declared.
  setEl('dues-amount', '0.5');
  setEl('dues-ref', '');
  h.A.declareDuesPaid();
  await tick(80);
  assert.equal(currentServer.payments.filter(pay => pay.kind === 'dues').length, 0, 'no declaration without a provider ref');
  assert.ok(!currentServer.rpcBodies.some(r => r.fn === 'declare_dues'), 'no declare RPC was attempted');
  // With a ref → pending, and the owed balance does NOT move.
  setEl('dues-ref', 'CLIQ-REF-1');
  h.A.declareDuesPaid();
  assert.ok(await waitFor(() => currentServer.payments.some(pay => pay.kind === 'dues'), 3000), 'the declaration lands');
  const dec = currentServer.payments.find(pay => pay.kind === 'dues');
  assert.equal(dec.status, 'pending_admin_confirmation', 'the declaration is pending');
  assert.equal(dec.provider_ref, 'CLIQ-REF-1', 'the provider ref travels');
  assert.equal(dec.amount, 0.5, 'the declared amount');
  assert.equal(owedOf(), 1.00, 'a pending declaration never reduces what is owed');
  const blobDec = stateOf(h.ls).payments.find(pay => pay.kind === 'dues');
  assert.ok(blobDec, 'the blob mirrors the declaration');
  assert.equal(blobDec.id, dec.app_id, 'the blob payment carries the server app id');
  // Admin confirm settles the OLDEST owed commissions FIFO up to the amount.
  await h.SYNC.flush(); // push the declaration into the shared blob before the admin boots
  const adm = await bootAs('admin@barq.jo', 'admin123');
  const admDec = stateOf(adm.ls).payments.find(pay => pay.kind === 'dues');
  assert.ok(admDec, 'the admin sees the pending declaration');
  adm.A.confirmCliqPayment(admDec.id);
  assert.ok(await waitFor(() => s4.payment(dec.ref_code).status === 'confirmed', 3000), 'the declaration confirms');
  // FIFO by created_at: c2 (2026-12-03) settles before c1 (2026-12-04).
  assert.deepEqual(currentServer.commissions.filter(c => c.status === 'settled').map(c => c.ref_code), ['C-000002'], 'the 0.50 settles the oldest commission only');
  assert.equal(blobCommission(adm.ls, 'c2').status, 'settled', 'the blob commission settles too');
  assert.equal(blobCommission(adm.ls, 'c1').status, 'owed', 'the other commission stays owed');
  // Admin reject restores owed: a second declaration, rejected, settles nothing.
  await adm.SYNC.flush(); // push the settlement into the shared blob before the driver re-boots
  const d2 = await bootAs('driver@barq.jo', 'driver123');
  setEl('dues-amount', '0.5');
  setEl('dues-ref', 'CLIQ-REF-2');
  d2.A.declareDuesPaid();
  assert.ok(await waitFor(() => currentServer.payments.filter(pay => pay.kind === 'dues').length === 2, 3000), 'the second declaration lands');
  const dec2 = currentServer.payments.find(pay => pay.kind === 'dues' && pay.provider_ref === 'CLIQ-REF-2');
  await d2.SYNC.flush(); // push the second declaration into the shared blob before the admin boots
  const adm2 = await bootAs('admin@barq.jo', 'admin123');
  const admDec2 = stateOf(adm2.ls).payments.find(pay => pay.providerRef === 'CLIQ-REF-2');
  assert.ok(admDec2, 'the admin sees the second declaration');
  adm2.A.rejectCliqPayment(admDec2.id);
  assert.ok(await waitFor(() => dec2.status === 'rejected', 3000), 'the declaration is rejected');
  assert.deepEqual(currentServer.commissions.filter(c => c.status === 'settled').map(c => c.ref_code), ['C-000002'], 'the rejection settles nothing new');
  assert.equal(owedOf(), 0.50, 'the rejected amount stays owed');
});

test('R9: RLS in the fake — anon 401 everywhere, party-only reads, no direct writes, no cross-driver completion', async () => {
  currentServer = makeServer(seedRow(4));
  const anon = { apikey: 'anon-test', 'Content-Type': 'application/json' };
  for (const t of ['trips', 'bookings', 'parcels', 'commissions', 'payments', 'published_trips', 'parcel_codes']){
    const r = await currentServer.fetch(`https://fake.supabase.co/rest/v1/${t}?select=*`, { method: 'GET', headers: anon });
    assert.equal(r.status, 401, 'anon cannot read ' + t);
  }
  const p1 = await getAs('passenger@barq.jo', 'bookings');
  assert.equal(p1.status, 200, 'a passenger can read bookings');
  assert.deepEqual(p1.json.map(b => b.app_id).sort(), ['b1', 'b3'], 'a passenger sees only his own bookings');
  const p2 = await getAs('pass2@barq.jo', 'bookings');
  assert.deepEqual(p2.json.map(b => b.app_id), ['b2'], 'the other passenger sees only hers');
  const p1p = await getAs('passenger@barq.jo', 'parcels');
  assert.deepEqual(p1p.json.map(p => p.app_id), ['p2'], 'a passenger sees only parcels he sent');
  const d1c = await getAs('driver@barq.jo', 'commissions');
  assert.equal(d1c.json.length, 2, 'a driver reads his own commissions');
  assert.ok(d1c.json.every(c => c.driver_id === '33333333-3333-3333-3333-333333333333'), 'and no other driver’s');
  const d2c = await getAs('driver2@barq.jo', 'commissions');
  assert.deepEqual(d2c.json, [], 'a driver with no commissions sees none');
  const board = await getAs('passenger@barq.jo', 'published_trips');
  assert.equal(board.json.length, 3, 'the board lists the 3 open trips');
  assert.ok(board.json.every(r => !('phone' in r) && !('email' in r) && !Object.keys(r).some(k => /cliq/i.test(k))), 'no board row carries a phone, email or CliQ key');
  const codesD = await getAs('driver@barq.jo', 'parcel_codes');
  assert.deepEqual(codesD.json, [], 'the assigned driver cannot read the proof-code table');
  const codesP = await getAs('pass2@barq.jo', 'parcel_codes');
  assert.equal(codesP.json.length, 1, 'the sender reads his own parcel’s codes');
  assert.equal(codesP.json[0].pickup_code, '9735', 'the sender sees the pickup code');
  // Direct writes are refused for everyone (RPCs only).
  const drv = currentServer.storedSession('driver@barq.jo', true, false);
  const dH = { apikey: 'anon-test', Authorization: 'Bearer ' + drv.access_token, 'Content-Type': 'application/json' };
  const w1 = await currentServer.fetch('https://fake.supabase.co/rest/v1/commissions',
    { method: 'POST', headers: dH, body: JSON.stringify({ kind: 'passenger', ref_id: 'b2', driver_id: '33333333-3333-3333-3333-333333333333', amount: 99, status: 'owed' }) });
  assert.equal(w1.status, 403, 'a direct commission insert is refused');
  const w2 = await currentServer.fetch('https://fake.supabase.co/rest/v1/bookings?id=eq.8541e38c-d899-53c3-bde0-847559d82e3d',
    { method: 'PATCH', headers: dH, body: JSON.stringify({ status: 'completed' }) });
  assert.equal(w2.status, 403, 'a direct booking PATCH is refused');
  // A driver cannot complete another driver's booking, even through the RPC.
  const other = await rpcAs('driver2@barq.jo', 'complete_booking', { p_booking: 'b2' });
  assert.equal(other.status, 400, 'completing another driver’s booking is refused');
  assert.equal(s4.booking('b2').status, 'accepted', 'the booking is untouched');
});

test('R10: source pins — footer 36, sw barq-v36, config Stage 4, all 17 RPC call sites, no parcel-code reads, no direct table writes', () => {
  const src = fs.readFileSync(path.join(root, 'js', 'app.js'), 'utf8');
  assert.ok(fs.readFileSync(path.join(root, 'sw.js'), 'utf8').includes('barq-v36'), 'service-worker cache is barq-v36');
  assert.ok(fs.readFileSync(path.join(root, 'index.html'), 'utf8').includes('الإصدار 36'), 'the footer shows الإصدار 36');
  assert.ok(fs.readFileSync(path.join(root, 'js', 'config.js'), 'utf8').includes('FOUNDATION STAGE 4 (v36'), 'config carries the Stage 4 paragraph');
  assert.ok(src.includes('loadTripsMoney'), 'the trips/money loader exists');
  assert.ok(src.includes('applyTripsMoneyOverlay'), 'the overlay exists');
  for (const fn of ['publish_trip', 'book_trip_seats', 'request_booking', 'submit_parcel', 'accept_booking',
    'reject_booking', 'claim_parcel', 'complete_booking', 'confirm_fare_payment', 'declare_dues',
    'confirm_dues', 'reject_dues', 'admin_set_quote', 'admin_approve_driver', 'admin_suspend_user'])
    assert.ok(src.includes(`tmCall('${fn}'`), 'the ' + fn + ' RPC call site exists');
  // pickup/deliver share one call site through a computed RPC name.
  assert.ok(src.includes("'pickup_parcel'") && src.includes("'deliver_parcel'"), 'the pickup/deliver RPC names exist');
  assert.ok(!src.includes('parcel_codes'), 'the app never reads the proof-code table (no parcel_codes string anywhere)');
  for (const t of ['trips', 'bookings', 'parcels', 'commissions', 'payments', 'published_trips'])
    assert.ok(!src.includes(`sbRest('POST', '${t}`) && !src.includes(`sbRest('PATCH', '${t}`) && !src.includes(`sbRest('DELETE', '${t}`),
      'no direct client write to ' + t);
  assert.ok(src.includes("sbRest('GET', 'published_trips?select=*'"), 'the board is read through the published_trips view');
});

test('R11: pre-cutover fallback — no Stage 4 endpoints leaves trips/bookings/parcels/money working from the blob exactly as v35 did', async () => {
  currentServer = makeServer(seedRow(4), { stage4: false });
  const ls = makeLS({ barq_auth_v1: JSON.stringify(currentServer.storedSession('driver@barq.jo', true, false)) });
  const h = boot(ls);
  await tick(50);
  assert.equal(h.SYNC.mode(), 'live', 'sync still goes live without the Stage 4 tables');
  assert.equal(await h.SYNC.loadTripsMoney(), false, 'tripsMoney load fails cleanly');
  assert.equal(h.SYNC.tripsMoney().loaded, false, 'tripsMoney stays unloaded');
  await h.A.login(formEv({ identifier: 'driver@barq.jo', password: 'driver123' }));
  await tick(50);
  assert.equal(sesOf(ls).userId, 'u-driver1', 'login still works pre-cutover');
  h.A.completeBooking('b2');
  await tick(80);
  assert.equal(blobUser(ls, 'u-pass2').pointsBalance, 1, 'the blob trip award still lands pre-cutover');
  assert.ok(!currentServer.rpcBodies.some(r => r.fn === 'complete_booking'), 'no complete_booking RPC was attempted pre-cutover');
  assert.equal(blobBooking(ls, 'b2').status, 'completed', 'the blob booking completes');
  // Parcel proof falls back to the legacy single-code compare.
  h.A.parcelClaim('p2');
  assert.equal(blobParcel(ls, 'p2').driverId, 'u-driver1', 'the blob claim still lands pre-cutover');
  assert.equal(blobParcel(ls, 'p2').status, 'pending', 'the legacy claim keeps the blob status pending (no assigned step)');
  const liveCode = blobParcel(ls, 'p2').proofCode; // the boot migration's random code — the legacy path compares against the blob, not the server table
  setEl('pp-p2', liveCode);
  h.A.parcelProof('p2', 'pickup');
  assert.equal(blobParcel(ls, 'p2').status, 'picked_up', 'the legacy pickup proof works from the blob code');
  h.A.parcelAdvance('p2', 'transit');
  assert.equal(blobParcel(ls, 'p2').status, 'in_transit', 'the blob transit step still works');
  setEl('pd-p2', liveCode);
  h.A.parcelProof('p2', 'deliver');
  assert.equal(blobParcel(ls, 'p2').status, 'delivered', 'the legacy delivery proof works from the same blob code');
  assert.equal(blobCommission(ls, 'c1').status, undefined, 'no table status merges pre-cutover');
  // Publishing also stays blob-only.
  h.A.publishTrip({ preventDefault(){}, target: { fromId: { value: 'mafraq' }, toId: { value: 'amman' }, datetime: { value: '2026-12-07T08:00' }, seats: { value: '2' }, acceptsParcels: { checked: true } } });
  assert.equal(stateOf(ls).trips.length, 5, 'the trip is published into the blob');
  assert.ok(!currentServer.rpcBodies.some(r => r.fn === 'publish_trip'), 'no publish_trip RPC was attempted pre-cutover');
});

test('R12: seed cross-check — 4/3/2/2/3 with the CONTRACT.md blob→UUID mapping, split codes, commissions owed, ref counters advanced', () => {
  const S4 = { t1: 'be0b3887-cd22-5fe3-9634-676a564cf563', t2: '1c183cb5-1eec-5f8c-9e32-2f42e0ec9dd9',
    t3: 'b0f78afd-fcd4-5d79-b567-043de536e6d7', t4: 'd6080b64-4826-59c7-be45-635bc39d1b82',
    b1: '8541e38c-d899-53c3-bde0-847559d82e3d', b2: '91fb833c-5959-5665-8c6b-b6a4b4f97442',
    b3: '32809b89-e494-55f8-ae7e-9cbbb6b45dc1',
    p1: '5425aa27-d153-58c4-b513-f5f1348de8f2', p2: 'd288aee3-cc76-5dce-8309-285da65b2fc3',
    c1: 'f4cdf5a4-daec-5e70-8096-af72f48d39f0', c2: '4b9d7a7a-329f-5279-b147-bc89a9ca9dd1',
    pay1: '71725653-06c4-5a08-99e0-b1a22ac48ec3', pay2: '76ed7b36-a8fa-52c6-a030-578eae302c90',
    pay3: '0fcfa76a-3f86-5ab4-b37b-2ca509cd5bb6' };
  const seedSql = ['s9b-seed-trips.sql', 's9c-seed-bookings.sql', 's9d-seed-parcels.sql', 's9e-seed-money.sql']
    .map(f => fs.readFileSync(path.join(root, 'backend', 'stage4', 'sections', f), 'utf8')).join('\n');
  for (const [blob, uuid] of Object.entries(S4))
    assert.ok(seedSql.includes(uuid), blob + ' maps to ' + uuid + ' in the s9 seed');
  const tripsSql = fs.readFileSync(path.join(root, 'backend', 'stage4', 'sections', 's9b-seed-trips.sql'), 'utf8');
  assert.equal((tripsSql.match(/^\(['"]/gm) || []).length, 4, '4 trip seed rows');
  const bookingsSql = fs.readFileSync(path.join(root, 'backend', 'stage4', 'sections', 's9c-seed-bookings.sql'), 'utf8');
  assert.equal((bookingsSql.match(/^\(['"]/gm) || []).length, 3, '3 booking seed rows');
  const parcelsSql = fs.readFileSync(path.join(root, 'backend', 'stage4', 'sections', 's9d-seed-parcels.sql'), 'utf8');
  assert.equal((parcelsSql.match(/^\(['"]/gm) || []).length, 4, '2 parcel rows + 2 parcel_codes rows');
  const moneySql = fs.readFileSync(path.join(root, 'backend', 'stage4', 'sections', 's9e-seed-money.sql'), 'utf8');
  assert.ok(moneySql.includes("insert into public.ref_counters (prefix, last) values ('C', 2), ('PAY', 3)"), 'ref counters advanced to C=2, PAY=3');
  assert.ok(moneySql.includes("'owed'"), 'seed commissions are owed');
  // The fake's seed matches the same mapping, counts and codes.
  currentServer = makeServer(seedRow(4));
  assert.deepEqual([currentServer.trips.length, currentServer.bookings.length, currentServer.parcels.length,
    currentServer.commissions.length, currentServer.payments.length, currentServer.parcelCodes.length],
    [4, 3, 2, 2, 3, 2], 'the fake seeds 4/3/2/2/3 + 2 code rows');
  const rows = { trips: currentServer.trips, bookings: currentServer.bookings, parcels: currentServer.parcels,
    commissions: currentServer.commissions, payments: currentServer.payments };
  const which = id => id[0] === 't' ? 'trips' : id[0] === 'b' ? 'bookings'
    : id.startsWith('pay') ? 'payments' : id[0] === 'p' ? 'parcels' : 'commissions';
  for (const [blob, uuid] of Object.entries(S4)){
    const row = rows[which(blob)].find(r => r.app_id === blob);
    assert.ok(row, blob + ' seeded');
    assert.equal(row.id, uuid, blob + ' has the contract UUID');
  }
  // Split codes: the blob's single proofCode becomes the pickup code; the delivery code is derived.
  const p1codes = currentServer.parcelCodes.find(c => c.parcel_id === S4.p1);
  assert.deepEqual([p1codes.pickup_code, p1codes.delivery_code], ['9735', '7379'], 'p1 split codes');
  const p2codes = currentServer.parcelCodes.find(c => c.parcel_id === S4.p2);
  assert.deepEqual([p2codes.pickup_code, p2codes.delivery_code], ['7118', '7060'], 'p2 split codes');
  assert.equal(((9735 * 7 + 1234) % 9000) + 1000, 7379, 'the delivery-code formula holds for p1');
  assert.equal(((7118 * 7 + 1234) % 9000) + 1000, 7060, 'the delivery-code formula holds for p2');
  assert.equal(currentServer.parcels.find(p => p.app_id === 'p1').delivery_code, '7379', 'the parcels row mirrors the delivery code only');
  assert.deepEqual(currentServer.parcels.find(p => p.app_id === 'p1').pickup_proof, { at: '2026-12-03T09:05', code: '4831' }, 'the old single-code proof is kept verbatim as history');
  assert.ok(currentServer.commissions.every(c => c.status === 'owed'), 'both seed commissions are owed');
  assert.deepEqual(currentServer.refCounters, { C: 2, PAY: 3 }, 'ref counters advanced past the seed');
  // The root SQL carries all 17 RPCs + the board view.
  const rootSql = fs.readFileSync(path.join(root, 'backend', 'stage4', 'stage4-trips-money.sql'), 'utf8');
  for (const fn of ['publish_trip', 'book_trip_seats', 'request_booking', 'submit_parcel', 'accept_booking',
    'reject_booking', 'claim_parcel', 'pickup_parcel', 'deliver_parcel', 'complete_booking',
    'confirm_fare_payment', 'declare_dues', 'confirm_dues', 'reject_dues', 'admin_set_quote',
    'admin_approve_driver', 'admin_suspend_user'])
    assert.ok(rootSql.includes('function public.' + fn + '('), 'the root SQL defines ' + fn);
  assert.ok(rootSql.includes('create or replace view public.published_trips'), 'the root SQL defines the board view');
});
