/* BARQ v40 (Stage 8) — the remaining audit fixes batch contract tests.
   Harness: the v39 fake Supabase adapted for Stage 8 —
     * reject_booking mirrors backend/stage8 s1: the no_driver outcome
       is computed SERVER-side from driver_can_work + accepting +
       tried_driver_ids; the client's p_no_driver flag is ignored;
     * the privileged-column guards mirror s2/s3 as they apply to
       DIRECT REST writes (the only path this handler serves): users
       gains warnings; driver_profiles guards verification/rating/
       rating_count; documents guards status. RPC writes never pass
       through the REST handler — in the SQL they are definer-owner
       writes, which the invoker trigger's executor gate passes by
       construction (the M8 resolution);
     * points_log direct INSERT is refused for every caller (s4);
     * the parcels table read loses its pool clause and a new
       parcels_pool endpoint serves pool rows to drivers with the
       recipient columns ABSENT (s6);
     * submit_parcel mirrors s7: a description matching the banned
       list (the settings.prohibited_terms seed = the client's
       PROHIBITED_KEYWORDS) is refused server-side.
   The Stage 7 suite (R1–R8) is carried over from the v39 file
   (the Stage 6 suite lives in the v38 file, as before); Stage 8's
   own tests are the S-series at the bottom.
   Assertions run against SERVER state (currentServer.*), the
   rendered HTML and the app seams. S1–S12 map to
   backend/stage8/CONTRACT.md. */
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

/* ---------------- fake Supabase: Auth + Stages 2-5 + Stage 6 (NO blob RPCs) ---------------- */
const deep = x => (x == null ? x : JSON.parse(JSON.stringify(x)));
const resp = (body, status) => ({ ok: !status || status < 300, status: status || 200, json: async () => body });
const SNAP = JSON.parse(fs.readFileSync(path.join(root, 'tests', 'fixtures', 'app_state_snapshot_2026-12-05.json'), 'utf8'))[0];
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
  const noStage5 = opts.stage5 === false;
  const failRpc = opts.failRpc || []; // Stage 8: named RPCs answer 404 (network-class failure for tmCall)
  let stampN = 0, tokN = 0, plN = 0, genN = 0, auditN = 0, reissueN = 0;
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
      // s1 backfill: a driver WITH a seeded rating carries count 1 (the
      // blob seed has ratingCount=1), so a first table rating BLENDS.
      rating_count: d.rating == null ? 0 : 1,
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
  /* ---- Stage 5 seed (CONTRACT.md §5, backend/stage5/sections/s8-seed.sql):
     cmp1 (pass1, open) + n101 (driver4, unread). UUIDs are uuid5(namespace
     4d8c7548-bd26-5438-b7a3-9a446b2b3a61, blob_id). */
  const S5_ID = { cmp1: '3055734e-b969-5b5d-8ed5-52f8f87337c1', n101: '846768c4-aa24-5db6-8c4c-373366f2e09b' };
  const complaints = [{ id: S5_ID.cmp1, app_id: 'cmp1', client_key: null,
    user_id: DEMO_ID['u-pass1'], user_name: 'ليان العمري',
    text: 'تأخر السائق 10 دقائق عن الموعد (شكوى تجريبية)', status: 'open',
    category: null, urgent: false, ref_type: null, ref_id: null,
    resolved_by: null, resolved_at: null, resolution_note: null, created_at: toTz('2026-12-04T08:00') }];
  const notifications = [{ id: S5_ID.n101, app_id: 'n101', user_id: DEMO_ID['u-driver4'],
    text: '🎉 تم اعتمادك سائقاً في برق — يمكنك الآن استقبال الحجوزات ونشر الرحلات. اشتراكك الشهري (10 د.أ) مستحق وفق القاعدة العادية — فعّله من شاشتك لبدء استقبال الطلبات',
    read: false, created_at: toTz('2026-12-05T09:18') }];
  const auditLog = [];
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

  /* ---- Stage 6 tables: centers/zones (canonical lists) + profiles ---- */
  const centers = globalThis.BARQ_seedState().centers.map(c => ({ id: c.id, name: c.name, active: c.active !== false, location: null }));
  const zones = globalThis.BARQ_seedState().zones.map(z => ({ id: z.id, center_id: z.centerId, name: z.name, type: z.type,
    surcharge: z.surcharge == null ? null : z.surcharge, distance_km: z.distanceKm == null ? null : z.distanceKm, active: z.active !== false }));
  const profilesList = () => [...authDir.values()].map(r => ({ id: r.id, email: r.email, phone: r.phone, role: r.role, app_user_id: r.appUserId }));

  const server = {
    row: initialRow, pullCount: 0, pushCount: 0, history: [], blobCalls: [], refreshGrants: 0, logoutCalls: 0, recoverCalls: [], rpcBodies: [],
    restCalls: [], geoGovs, geoLiwas, geoAreas, geoLocs, settingsRow, routePricing,
    users, vehicles, driverProfiles, documents, subscriptions, pointsLog, storageObjects,
    trips, bookings, parcels, commissions, payments, parcelCodes, complaints, notifications, auditLog, refCounters, centers, zones, profilesList,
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
      if (u.pathname === '/rest/v1/rpc/pull_state' || u.pathname === '/rest/v1/rpc/push_state'){
        /* v38 (Stage 6): the sync RPCs are DROPPED server-side (s5) — any
           call is a blob violation: recorded, answered 404. */
        server.blobCalls.push(u.pathname.split('/').pop());
        return resp({ message: 'function not found' }, 404);
      }
      /* ---- Stage 3 RPCs ---- */
      if (u.pathname === '/rest/v1/rpc/award_points'){
        const rec = authed(opts);
        if (!rec) return resp({ message: 'JWT required' }, 401);
        server.rpcBodies.push({ fn: 'award_points', body: deep(body) });
        const { p_app_user_id, p_delta, p_reason, p_ref_type, p_ref_id } = body;
        /* Stage 7 s3 mirror (see the header): admin = full Stage 6
           ability; non-admin = own welcome award only, amount forced
           to settings.welcome_points, reference forced to the target
           row's own id — the dup guard below is the points_log unique
           index (user_id, ref_type, ref_id) WHERE ref_id IS NOT NULL. */
        if (!['welcome', 'trip'].includes(p_ref_type)) return resp({ message: 'unknown ref_type' }, 400);
        const target = users.find(r => r.app_user_id === p_app_user_id);
        if (!target) return resp({ message: 'unknown app_user_id' }, 400);
        let delta = p_delta, refId = p_ref_id;
        if (rec.role !== 'admin'){
          if (rec.appUserId !== p_app_user_id) return resp({ message: 'not authorised to award points to another user' }, 403);
          if (p_ref_type !== 'welcome') return resp({ message: 'only the welcome award is self-service' }, 403);
          delta = settingsRow.welcome_points;
          refId = target.id;
          if (!(delta > 0)) return resp({ balance: target.points_balance, awarded: false });
        } else if (p_delta == null || p_delta === 0){
          return resp({ message: 'delta must be non-zero' }, 400);
        }
        const dup = pointsLog.find(r => r.user_id === target.id && r.ref_type === p_ref_type && r.ref_id === refId && refId != null);
        if (dup) return resp({ balance: target.points_balance, awarded: false });
        pointsLog.unshift({ id: 'pl-' + (++plN), user_id: target.id, delta, reason: p_reason,
          ref_type: p_ref_type, ref_id: refId, created_at: new Date().toISOString() });
        target.points_balance += delta;
        return resp({ balance: target.points_balance, awarded: true });
      }
      if (u.pathname === '/rest/v1/rpc/ensure_my_identity_row'){
        const rec = authed(opts);
        if (!rec) return resp({ message: 'JWT required' }, 401);
        server.rpcBodies.push({ fn: 'ensure_my_identity_row', body: deep(body) });
        const pApp = body.p_app_user_id;
        /* Stage 6 s2: NO blob read — name/phone come from the parameters,
           the email from the Auth record; no email-mismatch check exists. */
        rec.appUserId = pApp;
        let row = users.find(r => r.app_user_id === pApp);
        if (!row){
          row = { id: rec.id, app_user_id: pApp,
            name: body.p_name || String(rec.email || '').split('@')[0],
            email: rec.email, phone: body.p_phone || '',
            role: 'passenger', status: 'active', password_hash: null,
            dob: null, gender: null, photo_path: null, points_balance: 0,
            favorites: [], warnings: [], suspended_at: null, suspended_reason: null };
          users.push(row);
          rec.tableUserId = rec.id;
        }
        return resp(row.id);
      }
      if (u.pathname === '/rest/v1/rpc/notify_user'){
        const rec = authed(opts);
        if (!rec) return resp({ message: 'JWT required' }, 401);
        server.rpcBodies.push({ fn: 'notify_user', body: deep(body) });
        if (rec.role !== 'admin' && rec.role !== 'staff') return resp({ message: 'admin or staff only' }, 403);
        const t = String(body.p_text || '').trim();
        if (!t) return resp({ message: 'notification text required' }, 400);
        const target = users.find(r => r.app_user_id === body.p_app_user_id);
        if (!target) return resp({ message: 'unknown user' }, 400);
        notifications.push({ id: 'n6-' + (++genN), app_id: 'n6-' + genN, user_id: target.id, text: t, read: false, created_at: nextStamp() });
        return resp({ notified: body.p_app_user_id });
      }
      if (u.pathname === '/rest/v1/rpc/log_client_action'){
        const rec = authed(opts);
        if (!rec) return resp({ message: 'JWT required' }, 401);
        server.rpcBodies.push({ fn: 'log_client_action', body: deep(body) });
        const t = String(body.p_action || '').trim();
        if (!t) return resp({ message: 'action required' }, 400);
        const meRow = users.find(r => r.id === rec.tableUserId);
        auditLog.push({ id: 'audit-' + (++auditN), actor_id: rec.tableUserId, actor_name: (meRow && meRow.name) || rec.appUserId,
          actor_app_id: rec.appUserId, action: t.slice(0, 500), entity: 'client', entity_id: null, details: {}, created_at: nextStamp() });
        return resp({ logged: true });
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
        if (failRpc.includes(fn)) return resp({ message: 'function not found' }, 404);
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
          const ts = nextStamp();
          auditLog.push({ id: 'audit-' + (++auditN), actor_app_id: rec.appUserId, action, entity, entity_id: entityId, details: details || {}, at: ts, created_at: ts });
        };
        const notify = (tableUserId, text) => { if (tableUserId) notifications.push({ id: newUuid(), app_id: newUuid(), user_id: tableUserId, text, read: false, created_at: nextStamp() }); };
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
          /* Stage 8 (audit L7, s7): the server-side prohibited-items
             screen — the settings.prohibited_terms seed, identical to
             the client's PROHIBITED_KEYWORDS (pricing.js). */
          const BANNED_TERMS = ['أسلحة','سلاح','مخدرات','متفجرات','مواد قابلة للاشتعال','قابلة للاشتعال','ذخيرة','كحول مهرب','أعضاء بشرية'];
          const hitTerm = BANNED_TERMS.find(t => String(body.p_desc).includes(t));
          if (hitTerm) return fail('prohibited item: ' + hitTerm);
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
            pickup_proof: null, delivery_proof: null, price_snapshot: price,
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
            notify(b.passenger_id, '✔ قُبل حجزك ' + body.p_booking);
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
          notify(b.passenger_id, '✔ قُبل حجزك ' + body.p_booking);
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
          /* Stage 8 (audit M1, s1): the outcome is computed HERE —
             body.p_no_driver is deliberately ignored. no_driver only
             when no other work-eligible, accepting, untried driver
             remains (the passenger never counts). */
          if (!(b.tried_driver_ids || []).includes(rec.tableUserId)) b.tried_driver_ids = [...(b.tried_driver_ids || []), rec.tableUserId];
          const tried = b.tried_driver_ids;
          const remaining = users.some(u => u.id !== rec.tableUserId && u.id !== b.passenger_id
            && !tried.includes(u.id) && canWork(u)
            && (driverProfiles.find(dp => dp.user_id === u.id) || {}).accepting === true);
          const st = remaining ? 'pending_dispatch' : 'no_driver';
          b.driver_id = null; b.status = st;
          if (st === 'no_driver') notify(b.passenger_id, '⚠️ للأسف لا يوجد سائق متاح حالياً لحجزك ' + body.p_booking);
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
          // Stage 5 s5b amendment: delivery accepts 'in_transit' too —
          // the Stage 4 gate ('picked_up' only) stranded every parcel
          // moved to in_transit by mark_parcel_in_transit.
          if (p.status !== 'picked_up' && p.status !== 'in_transit') return fail('not awaiting delivery');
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
            if (b.driver_id) notify(b.driver_id, '💰 أكّد الراكب دفع أجرة حجز ' + body.p_booking);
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
            notify(b.passenger_id, '✔ أكّد السائق استلام دفعتك لحجز ' + body.p_booking);
            logAudit('سائق أكد استلام الأجرة', 'booking', body.p_booking, {});
            return resp({ booking_app_id: body.p_booking, step: 'confirm', cash: true });
          }
          const fare = payments.find(pay => pay.kind === 'booking' && pay.ref_id === body.p_booking && pay.status === 'pending_driver_confirmation');
          if (!fare) return fail('no pending fare record');
          fare.status = 'confirmed'; fare.confirmed_at = nextStamp(); fare.confirmed_by = rec.tableUserId;
          if (!fare.payee_id) fare.payee_id = rec.tableUserId;
          b.payment_status = 'confirmed'; b.payment_driver_confirmed_at = nextStamp();
          notify(b.passenger_id, '✔ أكّد السائق استلام دفعتك لحجز ' + body.p_booking);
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
            notify(pay.payer_id, '✔ أكدت إدارة برق استلام تحويل مستحقاتك (' + pay.amount + ' د.أ) عبر CliQ — تمت تسويته في حسابك');
            logAudit('تأكيد مستحقات', 'payment', body.p_payment, { amount: pay.amount, settled_commissions: settled });
            return resp({ payment_app_id: body.p_payment, status: 'confirmed', settled_commissions: settled });
          }
          pay.status = 'rejected'; pay.rejected_at = nextStamp(); pay.rejected_by = rec.tableUserId;
          notify(pay.payer_id, '⛔ رفضت إدارة برق إعلان تحويلك (' + pay.amount + ' د.أ) عبر CliQ');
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

      /* ---- Stage 5 RPCs (CONTRACT.md §3) ----
         Same synchronous style as the Stage 4 block above (the row-lock
         behaviour the real RPCs get from FOR UPDATE). Suspended users are
         refused everywhere a mutation runs. Every mutating RPC writes an
         audit_log row; reissue_parcel_codes never writes the code values
         to the audit log (details '{}'). The two list RPCs return an EMPTY
         set to a non-authorised caller instead of raising (CONTRACT §7.2).
         grant/extend/renew share the max(current end, today) rule; the
         grant extends by 1 CALENDAR month (CONTRACT §7.3), not +30 days. */
      const STAGE5_FNS = ['submit_complaint', 'list_my_complaints', 'admin_list_complaints',
        'resolve_complaint', 'mark_notification_read', 'mark_all_notifications_read',
        'cancel_booking', 'rate_booking', 'reject_parcel_suspicious', 'mark_parcel_in_transit',
        'reissue_parcel_codes', 'grant_free_month', 'extend_subscription',
        'apply_subscription_renewal', 'admin_list_audit'];
      const isStage5Rpc = u.pathname.startsWith('/rest/v1/rpc/') && STAGE5_FNS.includes(u.pathname.split('/').pop());
      if (isStage5Rpc){
        const fn = u.pathname.split('/').pop();
        server.rpcBodies.push({ fn, body: deep(body) });
        if (noStage5) return resp({ message: 'function not found' }, 404);
        const rec = authed(opts);
        if (!rec) return resp({ message: 'JWT required' }, 401);
        const fail = msg => resp({ message: msg }, 400);
        const me5 = () => users.find(r => r.app_user_id === rec.appUserId);
        const today5 = () => new Date().toISOString().slice(0, 10);
        const isSuspended5 = () => { const m = me5(); return !!(m && m.status === 'suspended'); };
        const logAudit5 = (action, entity, entityId, details) => {
          const ts = nextStamp();
          auditLog.push({ id: 'audit-' + (++auditN), actor_app_id: rec.appUserId, action, entity, entity_id: entityId, details: details || {}, at: ts, created_at: ts });
        };
        const notify5 = (tableUserId, text) => { if (tableUserId) notifications.push({ id: newUuid(), app_id: newUuid(), user_id: tableUserId, text, read: false, created_at: nextStamp() }); };
        const addPaymentRow5 = (kind, refAppId, payerId, payeeId, amount, method, status, direction) => {
          const row = { id: newUuid(), app_id: newUuid(), ref_code: nextRef('PAY'), kind, ref_id: refAppId,
            payer_id: payerId || null, payee_id: payeeId || null, amount: Math.round(Number(amount) * 100) / 100,
            method, status, direction, provider_ref: null, created_at: nextStamp(),
            confirmed_at: null, confirmed_by: null, rejected_at: null, rejected_by: null };
          payments.push(row); return row;
        };
        const addMonths = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); };
        const findBooking5 = k => bookings.find(b => b.app_id === k || b.id === k);
        const findParcel5 = k => parcels.find(p => p.app_id === k || p.id === k);
        const findComplaint = k => complaints.find(c => c.app_id === k || c.id === k);
        const byUrgency = (a, b) => ((b.urgent ? 1 : 0) - (a.urgent ? 1 : 0)) || (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0);
        const activeSubFor = driverTableId => subscriptions.filter(s => s.driver_id === driverTableId && s.status === 'active' && s.end_date >= today5())
          .sort((a, b) => (a.end_date < b.end_date ? 1 : -1))[0] || null;
        if (fn === 'submit_complaint'){
          if (isSuspended5()) return fail('suspended');
          const t = String(body.p_text || '').trim();
          if (!t) return fail('complaint text required');
          if (t.length > 2000) return fail('complaint too long');
          if (body.p_ref_type != null && !['booking', 'parcel', 'trip'].includes(body.p_ref_type)) return fail('bad ref_type');
          const aid = newUuid();
          const row = { id: newUuid(), app_id: aid, client_key: null, user_id: rec.tableUserId,
            user_name: (me5() || {}).name || null, text: t, status: 'open',
            category: (body.p_category && String(body.p_category).trim()) || null,
            urgent: !!body.p_urgent,
            ref_type: body.p_ref_type || null,
            ref_id: (body.p_ref_id && String(body.p_ref_id).trim()) || null,
            resolved_by: null, resolved_at: null, resolution_note: null, created_at: nextStamp() };
          complaints.push(row);
          if (row.urgent) users.filter(x => x.role === 'admin' || x.role === 'staff').forEach(x => notify5(x.id, t));
          logAudit5('شكوى جديدة', 'complaint', aid, { category: row.category, urgent: row.urgent });
          return resp({ complaint_app_id: aid, complaint_id: row.id, status: 'open' });
        }
        if (fn === 'list_my_complaints'){
          return resp(deep(complaints.filter(c => c.user_id === rec.tableUserId).sort(byUrgency)));
        }
        if (fn === 'admin_list_complaints'){
          if (rec.role !== 'admin' && rec.role !== 'staff') return resp([]);
          let rows = complaints.slice();
          if (body.p_status != null) rows = rows.filter(c => c.status === body.p_status);
          return resp(deep(rows.sort(byUrgency)));
        }
        if (fn === 'resolve_complaint'){
          if (rec.role !== 'admin' && rec.role !== 'staff') return fail('admin or staff only');
          const c = findComplaint(body.p_complaint);
          if (!c) return fail('no complaint');
          if (c.status !== 'open') return fail('not open');
          c.status = 'resolved'; c.resolved_by = rec.tableUserId; c.resolved_at = nextStamp();
          c.resolution_note = (body.p_note && String(body.p_note).trim()) || null;
          notify5(c.user_id, 'تم حل شكواك — شكراً لتواصلك مع برق.');
          logAudit5('حل شكوى', 'complaint', body.p_complaint, { note: body.p_note || '' });
          return resp({ complaint_app_id: body.p_complaint, status: 'resolved' });
        }
        if (fn === 'mark_notification_read'){
          const n = notifications.find(x => x.app_id === body.p_notification);
          if (!n || n.user_id !== rec.tableUserId) return fail('not found');
          if (n.read) return resp({ notification_app_id: body.p_notification, read: true, already: true });
          n.read = true;
          return resp({ notification_app_id: body.p_notification, read: true, already: false });
        }
        if (fn === 'mark_all_notifications_read'){
          let n = 0;
          for (const x of notifications) if (x.user_id === rec.tableUserId && !x.read){ x.read = true; n++; }
          return resp({ marked: n });
        }
        if (fn === 'cancel_booking'){
          if (isSuspended5()) return fail('suspended');
          const b = findBooking5(body.p_booking);
          if (!b) return fail('no booking');
          if (b.status === 'cancelled') return resp({ booking_app_id: body.p_booking, status: 'cancelled', duplicate: true });
          if (!['pending_dispatch', 'pending_quote', 'assigned', 'accepted'].includes(b.status)) return fail('not cancellable');
          if (b.passenger_id !== rec.tableUserId && b.driver_id !== rec.tableUserId && rec.role !== 'admin') return fail('not your booking');
          if (b.trip_id && b.status === 'accepted'){
            const t = trips.find(x => x.id === b.trip_id);
            if (t){ t.seats_taken = Math.max(0, (t.seats_taken || 0) - (b.seats || 0)); if (t.status === 'full') t.status = 'open'; }
          }
          b.status = 'cancelled';
          if (b.driver_id) notify5(b.driver_id, 'تم إلغاء حجز.');
          logAudit5('إلغاء حجز', 'booking', body.p_booking, {});
          return resp({ booking_app_id: body.p_booking, status: 'cancelled' });
        }
        if (fn === 'rate_booking'){
          if (isSuspended5()) return fail('suspended');
          const stars = body.p_stars;
          if (stars == null || stars < 1 || stars > 5) return fail('stars out of range');
          const b = findBooking5(body.p_booking);
          if (!b) return fail('no booking');
          if (b.passenger_id !== rec.tableUserId) return fail('not your booking');
          if (b.status !== 'completed') return fail('not completed');
          if (b.rating != null) return fail('already rated');
          if (!b.driver_id) return fail('no driver');
          b.rating = stars;
          const prof = driverProfiles.find(r => r.user_id === b.driver_id);
          const old = prof ? (prof.rating == null ? 0 : Number(prof.rating)) : 0;
          const cnt = (prof ? (prof.rating_count || 0) : 0) + 1;
          const nw = Math.round((((old * (cnt - 1)) + stars) / cnt) * 100) / 100;
          if (prof){ prof.rating = nw; prof.rating_count = cnt; }
          logAudit5('تقييم سائق', 'booking', body.p_booking, { stars });
          return resp({ booking_app_id: body.p_booking, rating: stars, driver_rating: nw, driver_rating_count: cnt });
        }
        if (fn === 'reject_parcel_suspicious'){
          if (isSuspended5()) return fail('suspended');
          const reason = String(body.p_reason || '').trim();
          if (!reason) return fail('reason required');
          if (reason.length > 500) return fail('reason too long');
          const p = findParcel5(body.p_parcel);
          if (!p) return fail('no parcel');
          if (p.status === 'rejected_suspicious') return resp({ parcel_app_id: body.p_parcel, status: 'rejected_suspicious', duplicate: true });
          if (rec.role !== 'admin' && (p.driver_id !== rec.tableUserId || !['pending', 'assigned'].includes(p.status))) return fail('not yours or too late');
          p.status = 'rejected_suspicious'; p.reject_reason = reason;
          p.rejected_by = (me5() || {}).name || rec.appUserId; p.rejected_at = nextStamp();
          notify5(p.sender_id, 'تم رفض أمانتك كأمانة مشبوهة: ' + reason);
          logAudit5('رفض أمانة مشبوهة', 'parcel', body.p_parcel, { reason });
          return resp({ parcel_app_id: body.p_parcel, status: 'rejected_suspicious' });
        }
        if (fn === 'mark_parcel_in_transit'){
          if (isSuspended5()) return fail('suspended');
          const p = findParcel5(body.p_parcel);
          if (!p) return fail('no parcel');
          if (p.driver_id !== rec.tableUserId) return fail('not your parcel');
          if (p.status === 'in_transit') return resp({ parcel_app_id: body.p_parcel, status: 'in_transit', duplicate: true });
          if (p.status !== 'picked_up') return fail('not picked up');
          p.status = 'in_transit';
          logAudit5('أمانة قيد النقل', 'parcel', body.p_parcel, {});
          return resp({ parcel_app_id: body.p_parcel, status: 'in_transit' });
        }
        if (fn === 'reissue_parcel_codes'){
          if (rec.role !== 'admin') return fail('admin only');
          const p = findParcel5(body.p_parcel);
          if (!p) return fail('no parcel');
          if (!['pending', 'assigned', 'picked_up', 'in_transit'].includes(p.status)) return fail('parcel closed');
          reissueN++;
          const pick = String(1000 + ((reissueN * 1234) % 9000));
          let del = String(1000 + ((reissueN * 5678) % 9000));
          if (pick === del) del = String(1000 + ((Number(del) - 1000 + 1) % 9000));
          const codes = parcelCodes.find(c => c.parcel_id === p.id);
          if (codes){ codes.pickup_code = pick; codes.delivery_code = del; codes.pickup_attempts = 0; codes.delivery_attempts = 0; }
          logAudit5('إعادة إصدار رموز أمانة', 'parcel', body.p_parcel, {});
          return resp({ parcel_app_id: body.p_parcel, pickup_code: pick, delivery_code: del });
        }
        if (fn === 'grant_free_month'){
          if (rec.role !== 'admin') return fail('admin only');
          const urow = users.find(r => r.app_user_id === body.p_app_user_id);
          if (!urow) return fail('unknown user');
          if (!driverProfiles.some(r => r.user_id === urow.id)) return fail('not a driver');
          const act = activeSubFor(urow.id);
          let end, extended;
          if (act){ end = addMonths(act.end_date, 1); act.end_date = end; extended = true; }
          else { end = addMonths(today5(), 1);
            subscriptions.push({ id: 'sub-' + body.p_app_user_id + '-grant', driver_id: urow.id, plan: 'monthly', price: 0, start_date: today5(), end_date: end, founding_free: true, status: 'active' });
            extended = false; }
          addPaymentRow5('subscription', body.p_app_user_id, urow.id, null, 0, 'admin_grant', 'granted', 'driver_to_platform');
          notify5(urow.id, '🎁 منحتك إدارة برق شهراً مجانياً — اشتراكك مغطّى حتى ' + end + ' دون أي مبلغ مستحق عن هذه الفترة');
          logAudit5('منح شهر مجاني', 'user', body.p_app_user_id, { subscription_end: end, extended });
          return resp({ app_user_id: body.p_app_user_id, subscription_end: end, extended });
        }
        if (fn === 'extend_subscription'){
          if (rec.role !== 'admin') return fail('admin only');
          const months = body.p_months == null ? 1 : body.p_months;
          if (months < 1 || months > 12) return fail('months out of range');
          const urow = users.find(r => r.app_user_id === body.p_app_user_id);
          if (!urow) return fail('unknown user');
          if (!driverProfiles.some(r => r.user_id === urow.id)) return fail('not a driver');
          const price = Math.round((Number(settingsRow.subscription_price) || 10) * months * 100) / 100;
          const act = activeSubFor(urow.id);
          let end;
          if (act){ const base = act.end_date >= today5() ? act.end_date : today5(); end = addMonths(base, months); act.end_date = end; }
          else { end = addMonths(today5(), months);
            subscriptions.push({ id: 'sub-' + body.p_app_user_id + '-ext', driver_id: urow.id, plan: 'monthly', price, start_date: today5(), end_date: end, founding_free: false, status: 'active' }); }
          addPaymentRow5('subscription', body.p_app_user_id, urow.id, null, price, 'cash', 'received', 'driver_to_platform');
          notify5(urow.id, 'تم تمديد اشتراكك في برق حتى ' + end + ' — شكراً لك');
          logAudit5('تمديد اشتراك', 'user', body.p_app_user_id, { months, amount: price, subscription_end: end });
          return resp({ app_user_id: body.p_app_user_id, subscription_end: end, amount: price });
        }
        if (fn === 'apply_subscription_renewal'){
          if (rec.role !== 'admin') return fail('admin only');
          const pay = payments.find(p => p.app_id === body.p_payment);
          if (!pay) return fail('no payment');
          if (!['dues', 'subscription'].includes(pay.kind) || pay.status !== 'pending_admin_confirmation' || pay.direction !== 'driver_to_platform')
            return fail('not a pending renewal declaration');
          if (!driverProfiles.some(r => r.user_id === pay.payer_id)) return fail('payer is not a driver');
          pay.status = 'confirmed'; pay.confirmed_at = nextStamp(); pay.confirmed_by = rec.tableUserId;
          const price = Number(settingsRow.subscription_price) || 10;
          const act = activeSubFor(pay.payer_id);
          let end;
          if (act){ const base = act.end_date >= today5() ? act.end_date : today5(); end = addMonths(base, 1); act.end_date = end; }
          else { end = addMonths(today5(), 1);
            subscriptions.push({ id: 'sub-renew-' + pay.app_id, driver_id: pay.payer_id, plan: 'monthly', price, start_date: today5(), end_date: end, founding_free: false, status: 'active' }); }
          notify5(pay.payer_id, '✔ أكدت إدارة برق استلام تحويل اشتراكك (' + pay.amount + ' د.أ) عبر CliQ — تم تفعيل/تمديد اشتراكك');
          logAudit5('تأكيد تجديد اشتراك', 'payment', body.p_payment, { amount: pay.amount, subscription_end: end });
          return resp({ payment_app_id: body.p_payment, status: 'confirmed', subscription_end: end });
        }
        if (fn === 'admin_list_audit'){
          if (rec.role !== 'admin') return resp([]);
          const limit = Math.min(Math.max(body.p_limit == null ? 50 : body.p_limit, 1), 200);
          const offset = Math.max(body.p_offset == null ? 0 : body.p_offset, 0);
          let rows = auditLog.slice();
          if (body.p_entity != null) rows = rows.filter(r => r.entity === body.p_entity);
          rows.sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : (a.id < b.id ? 1 : -1)));
          return resp(deep(rows.slice(offset, offset + limit)));
        }
        return resp({ message: 'unhandled stage5 rpc ' + fn }, 500);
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
      /* ---- Stage 6 REST: profiles (own row, or all for admin) +
         centers/zones (read: any signed-in user; write: admin only) ---- */
      if (u.pathname === '/rest/v1/profiles' || u.pathname === '/rest/v1/centers' || u.pathname === '/rest/v1/zones'){
        const method = (opts.method || 'GET').toUpperCase();
        const rec = authed(opts);
        server.restCalls.push({ method, path: u.pathname, query: u.search, body: deep(body) });
        if (!rec) return resp({ message: 'JWT required' }, 401);
        const table = u.pathname.split('/').pop();
        const eq = k => { const v = u.searchParams.get(k); return v && v.startsWith('eq.') ? decodeURIComponent(v.slice(3)) : null; };
        if (table === 'profiles'){
          if (method !== 'GET') return resp({ message: 'read-only' }, 405);
          const all = profilesList();
          return resp(deep(rec.role === 'admin' ? all : all.filter(r => r.id === rec.id)));
        }
        const rows = table === 'centers' ? centers : zones;
        if (method === 'GET') return resp(deep(rows));
        if (rec.role !== 'admin') return resp({ message: 'admin only' }, 403);
        if (method === 'POST'){ const row = deep(body); rows.push(row); return resp([deep(row)], 201); }
        if (method === 'PATCH'){ const row = rows.find(r => r.id === eq('id')); if (!row) return resp({ message: 'not found' }, 404); Object.assign(row, body); return resp([deep(row)]); }
        if (method === 'DELETE'){
          if (table === 'zones' && eq('center_id')){ for (let i = rows.length - 1; i >= 0; i--) if (rows[i].center_id === eq('center_id')) rows.splice(i, 1); return resp([]); }
          const i = rows.findIndex(r => r.id === eq('id')); if (i >= 0) rows.splice(i, 1); return resp([]);
        }
        return resp({ message: 'unsupported' }, 405);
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
          if (table === 'points_log')
            return resp({ message: 'no direct inserts — RPC only' }, 403); // Stage 8 (L3, s4): the policy + grant are gone for every caller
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
            /* The privileged-column triggers, simulated for DIRECT
               REST writes (the only writes this handler serves — RPC
               writes are definer-owner writes and never arrive here;
               Stage 8 s2/s3, the M8 executor-gate resolution):
               users (Stage 8 adds warnings — M3), driver_profiles
               verification/rating/rating_count and documents status
               (M2) are admin-only. */
            if (table === 'users' && ['role', 'status', 'points_balance', 'app_user_id', 'email', 'password_hash', 'suspended_at', 'suspended_reason', 'warnings'].some(k => k in body))
              return resp({ message: 'privileged user columns are admin-only' }, 403);
            if (table === 'driver_profiles' && ['verification', 'rating', 'rating_count'].some(k => k in body))
              return resp({ message: 'privileged driver profile columns are admin-only' }, 403);
            if (table === 'documents' && 'status' in body)
              return resp({ message: 'privileged document columns are admin-only' }, 403);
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
      /* ---- Stage 5 REST: complaints / notifications / audit_log ----
         Reads per role (CONTRACT.md §4); NO direct writes for authenticated
         users (RPCs only); anon revoked everywhere. Staff reads the whole
         complaints queue; audit_log is admin-SELECT-only (others see an
         empty set, as PostgREST RLS would return). */
      const isStage5 = ['complaints', 'notifications', 'audit_log'].includes(u.pathname.split('/').pop()) && u.pathname.startsWith('/rest/v1/');
      if (isStage5){
        const method = (opts.method || 'GET').toUpperCase();
        const rec = authed(opts);
        server.restCalls.push({ method, path: u.pathname, query: u.search, body: deep(body) });
        if (!rec) return resp({ message: 'JWT required' }, 401);
        const table = u.pathname.split('/').pop();
        if (table !== 'audit_log' && noStage5) return resp({ message: 'table not found' }, 404);
        if (method !== 'GET') return resp({ message: 'no direct writes — use the RPCs' }, 403);
        if (table === 'complaints')
          return resp(deep(rec.role === 'admin' || rec.role === 'staff' ? complaints : complaints.filter(c => c.user_id === rec.tableUserId)));
        if (table === 'notifications')
          return resp(deep(notifications.filter(n => n.user_id === rec.tableUserId)));
        if (table === 'audit_log')
          return resp(deep(rec.role === 'admin' ? auditLog : []));
        return resp({ message: 'unsupported' }, 405);
      }

      /* ---- Stage 4 REST: the fake enforces the SQL's RLS matrix ----
         Reads per role; NO direct writes for authenticated users (RPCs
         only); anon revoked everywhere. */
      const isStage4 = ['trips', 'bookings', 'parcels', 'parcels_pool', 'commissions', 'payments', 'parcel_codes', 'published_trips']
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
          return resp(deep((isAdmin || rec.role === 'staff') ? bookings : bookings.filter(b => b.passenger_id === rec.tableUserId || b.driver_id === rec.tableUserId
            || (b.driver_id == null && b.status === 'pending_dispatch' && rec.role === 'driver'))));
        if (table === 'parcels')
          /* Stage 8 (L4, s6): NO pool clause any more — a driver's
             table reads are his party rows only. */
          return resp(deep((isAdmin || rec.role === 'staff') ? parcels : parcels.filter(p =>
            p.sender_id === rec.tableUserId || p.driver_id === rec.tableUserId)));
        if (table === 'parcels_pool'){
          /* Stage 8 (L4, s6): the pool view — unassigned pending
             parcels for approved drivers, recipient columns ABSENT. */
          if (rec.role !== 'driver') return resp([]);
          return resp(deep(parcels.filter(p => p.status === 'pending' && !p.driver_id).map(p => {
            const v = { ...p }; delete v.recipient_name; delete v.recipient_phone; return v;
          })));
        }
        if (table === 'commissions')
          return resp(deep((isAdmin || rec.role === 'staff') ? commissions : commissions.filter(c => c.driver_id === rec.tableUserId)));
        if (table === 'payments')
          return resp(deep((isAdmin || rec.role === 'staff') ? payments : payments.filter(p => p.payer_id === rec.tableUserId || p.payee_id === rec.tableUserId)));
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
globalThis.__BARQ_TEST_SEAMS__ = true; // Stage 8 (audit L5): the app installs BARQ_SYNC/BARQ_EXPORT only behind this explicit test opt-in
globalThis.fetch = (url, opts) => currentServer.fetch(url, opts);
require('../js/pricing.js'); require('../js/dispatch.js'); require('../js/analytics.js');
/* Stage 8 (owner-directed dead-code completion): the seed fixture
   FILE (tests/fixtures/seed.js) is deleted — the harness builds
   the demo seed state INLINE here (the former fixture content,
   unchanged). No seed.js exists anywhere in the repo. */
/* BARQ seed data — clearly marked demo (تجريبية). Browser: window.BARQ_seedState() */
(function (root) {
  'use strict';
  function sub(startISO, months, price, founding) {
    const start = new Date(startISO); const end = new Date(start); end.setMonth(end.getMonth()+months);
    return { start: start.toISOString().slice(0,10), end: end.toISOString().slice(0,10),
             price: founding ? 0 : price, founding: !!founding, status:'active' };
  }
  root.BARQ_seedState = function () {
    const P = root.BARQ_PRICING;
    return {
      v: 1,
      settings: JSON.parse(JSON.stringify(P.DEFAULT_SETTINGS)),
      // lat/lng: governorate-center coordinates (Google Maps integration, 2026-12-04) —
      // used to centre pin pickers and to measure road distance from the center.
      centers: [
        { id:'mafraq', name:'المفرق', active:true, lat:32.3436, lng:36.2080 },
        { id:'amman', name:'عمّان', active:true, lat:31.9539, lng:35.9106 },
        { id:'zarqa', name:'الزرقاء', active:true, lat:32.0728, lng:36.0880 },
        { id:'irbid', name:'إربد', active:true, lat:32.5556, lng:35.8500 },
        { id:'ramtha', name:'الرمثا', active:true, lat:32.5594, lng:36.0069 },
        { id:'jerash', name:'جرش', active:true, lat:32.2728, lng:35.8964 },
        { id:'ajloun', name:'عجلون', active:true, lat:32.3326, lng:35.7517 }
      ],
      // distanceKm = approximate km from the zone's own center (demo/provisional values).
      // Tier derived from distance (owner policy 2026-12-04): <=7 base +0, <=15 sub +1, <=30 outer +2, >30 custom quote.
      zones: [
        { id:'z-mafraq-base', centerId:'mafraq', name:'مركز المفرق', type:'base', surcharge:null, distanceKm:0, active:true },
        { id:'z-mgheer', centerId:'mafraq', name:'مغير السرحان', type:'subzone', surcharge:null, distanceKm:13, active:true },
        { id:'z-manshieh', centerId:'mafraq', name:'المنشية', type:'subzone', surcharge:null, distanceKm:10, active:true },
        { id:'z-sama', centerId:'mafraq', name:'سما السرحان', type:'outside', surcharge:null, distanceKm:27, active:true },
        { id:'z-amman-base', centerId:'amman', name:'مركز عمّان (المحطة)', type:'base', surcharge:null, distanceKm:0, active:true },
        { id:'z-sweileh', centerId:'amman', name:'صويلح', type:'subzone', surcharge:null, distanceKm:9, active:true },
        { id:'z-markah', centerId:'amman', name:'ماركا', type:'subzone', surcharge:null, distanceKm:8, active:true },
        { id:'z-zarqa-base', centerId:'zarqa', name:'مركز الزرقاء', type:'base', surcharge:null, distanceKm:0, active:true },
        { id:'z-russeifa', centerId:'zarqa', name:'الرصيفة', type:'subzone', surcharge:null, distanceKm:12, active:true },
        { id:'z-irbid-base', centerId:'irbid', name:'مركز إربد', type:'base', surcharge:null, distanceKm:0, active:true },
        { id:'z-husun', centerId:'irbid', name:'الحصن', type:'subzone', surcharge:null, distanceKm:8, active:true },
        { id:'z-ramtha-base', centerId:'ramtha', name:'مركز الرمثا', type:'base', surcharge:null, distanceKm:0, active:true },
        { id:'z-jerash-base', centerId:'jerash', name:'مركز جرش', type:'base', surcharge:null, distanceKm:0, active:true },
        { id:'z-ajloun-base', centerId:'ajloun', name:'مركز عجلون', type:'base', surcharge:null, distanceKm:0, active:true },
        { id:'z-kufranja', centerId:'ajloun', name:'كفرنجة', type:'subzone', surcharge:null, distanceKm:14, active:true }
      ],
      users: [
        { id:'u-admin', name:'مدير النظام', email:'admin@barq.jo', password:'admin123', phone:'0790000000', role:'admin', driver:null },
        { id:'u-staff', name:'موظفة الدعم (صلاحيات محدودة)', email:'staff@barq.jo', password:'staff123', phone:'0790000010', role:'staff', driver:null },
        { id:'u-driver1', name:'أحمد السرحان', email:'driver@barq.jo', password:'driver123', phone:'0771111111', role:'user',
          driver:{ verification:'approved', baseCenterId:'mafraq', zonesServed:['z-mgheer','z-manshieh'], accepting:true, rating:4.8, driverCliqAlias:'DRIVER1', // demo alias — the driver's OWN CliQ, shown to HIS passengers after assignment (demo data)
            vehicle:{ make:'هيونداي إلنترا', plate:'20-12345', year:2019, capacity:4 },
            docs:{ idNumber:'9901012345', licenseNo:'L-1001', licenseExpiry:'2027-05-01', vehicleLicenseExpiry:'2027-03-01' },
            subscription: sub('2026-12-01', 1, 10, true) } },
        { id:'u-driver2', name:'محمد الخالدي', email:'driver2@barq.jo', password:'driver123', phone:'0772222222', role:'user',
          driver:{ verification:'approved', baseCenterId:'amman', zonesServed:['z-sweileh'], accepting:true, rating:4.5, driverCliqAlias:'MKHALDI', // demo alias
            vehicle:{ make:'كيا سيراتو', plate:'18-54321', year:2018, capacity:4 },
            docs:{ idNumber:'9902023456', licenseNo:'L-1002', licenseExpiry:'2026-12-20', vehicleLicenseExpiry:'2027-01-15' },
            subscription: sub('2026-11-20', 1, 10, false) } },
        { id:'u-driver3', name:'سامر حداد', email:'driver3@barq.jo', password:'driver123', phone:'0773333333', role:'user',
          driver:{ verification:'approved', baseCenterId:'irbid', zonesServed:['z-husun'], accepting:true, rating:4.2, driverCliqAlias:'SAMERH', // demo alias
            vehicle:{ make:'تويوتا كورولا', plate:'22-98765', year:2020, capacity:4 },
            docs:{ idNumber:'9903034567', licenseNo:'L-1003', licenseExpiry:'2027-08-01', vehicleLicenseExpiry:'2027-06-01' },
            subscription: sub('2026-12-02', 1, 10, true) } },
        { id:'u-driver4', name:'خالد العزام (قيد الاعتماد)', email:'driver4@barq.jo', password:'driver123', phone:'0774444444', role:'user',
          driver:{ verification:'pending', baseCenterId:'zarqa', zonesServed:[], accepting:false, rating:null, driverCliqAlias:'',
            vehicle:{ make:'نيسان صني', plate:'15-11111', year:2017, capacity:4 },
            docs:{ idNumber:'9904045678', licenseNo:'L-1004', licenseExpiry:'2027-02-01', vehicleLicenseExpiry:'2026-12-30' },
            subscription: null } },
        { id:'u-pass1', name:'ليان العمري', email:'passenger@barq.jo', password:'pass123', phone:'0785555555', role:'user', driver:null },
        { id:'u-pass2', name:'عمر النجار', email:'pass2@barq.jo', password:'pass123', phone:'0786666666', role:'user', driver:null }
      ],
      trips: [
        { id:'t1', driverId:'u-driver1', fromId:'mafraq', toId:'amman', datetime:'2026-12-05T08:00', vehicleCapacity:4, bookedSeats:1, availableSeats:3, status:'open', acceptsParcels:true, demo:true },
        { id:'t2', driverId:'u-driver2', fromId:'amman', toId:'irbid', datetime:'2026-12-05T09:30', vehicleCapacity:4, bookedSeats:0, availableSeats:4, status:'open', acceptsParcels:true, demo:true },
        { id:'t3', driverId:'u-driver3', fromId:'irbid', toId:'amman', datetime:'2026-12-05T07:15', vehicleCapacity:4, bookedSeats:2, availableSeats:2, status:'open', acceptsParcels:false, demo:true },
        { id:'t4', driverId:'u-driver1', fromId:'amman', toId:'mafraq', datetime:'2026-12-04T06:30', vehicleCapacity:4, bookedSeats:4, availableSeats:0, status:'done', acceptsParcels:true, demo:true }
      ],
      bookings: [
        { id:'b1', passengerId:'u-pass1', passengerName:'ليان العمري', passengerPhone:'0785555555', tripId:'t4', driverId:'u-driver1',
          fromId:'amman', toId:'mafraq', pickupZoneId:'z-amman-base', dropoffZoneId:'z-mafraq-base', pickupType:'center', pickupAddress:'',
          datetime:'2026-12-04T06:30', seats:1, status:'completed', paymentMethod:'cash', triedDriverIds:[],
          price_snapshot:{ total:5, routeFare:5, geoCharge:0 }, demo:true },
        { id:'b2', passengerId:'u-pass2', passengerName:'عمر النجار', passengerPhone:'0786666666', tripId:null, driverId:'u-driver1',
          fromId:'mafraq', toId:'amman', pickupZoneId:'z-mgheer', dropoffZoneId:'z-amman-base', pickupType:'door', pickupAddress:'مغير السرحان – الشارع الرئيسي، منزل 12',
          datetime:'2026-12-05T08:00', seats:2, status:'accepted', paymentMethod:'cash', triedDriverIds:[],
          price_snapshot:{ total:11, routeFare:5, geoCharge:1 }, demo:true },
        { id:'b3', passengerId:'u-pass1', passengerName:'ليان العمري', passengerPhone:'0785555555', tripId:'t1', driverId:'u-driver1',
          fromId:'mafraq', toId:'amman', pickupZoneId:'z-mafraq-base', dropoffZoneId:'z-amman-base', pickupType:'center', pickupAddress:'',
          datetime:'2026-12-05T08:00', seats:1, status:'accepted', paymentMethod:'cash', triedDriverIds:[],
          price_snapshot:{ total:5, routeFare:5, geoCharge:0 }, demo:true }
      ],
      parcels: [
        { id:'p1', senderId:'u-pass2', senderName:'عمر النجار', driverId:'u-driver1', fromId:'mafraq', toId:'amman',
          pickupZoneId:'z-mafraq-base', deliveryZoneId:'z-amman-base', size:'small', weightKg:2, description:'وثائق وأوراق رسمية', category:'وثائق', photoName:'', photo:'',
          recipientName:'سارة النجار', recipientPhone:'0797777777', status:'delivered',
          pickupProof:{ code:'4831', at:'2026-12-03T09:05' }, deliveryProof:{ code:'4831', at:'2026-12-03T11:20' },
          price_snapshot:{ total:5 }, demo:true },
        { id:'p2', senderId:'u-pass1', senderName:'ليان العمري', driverId:null, fromId:'amman', toId:'jerash',
          pickupZoneId:'z-sweileh', deliveryZoneId:'z-jerash-base', size:'medium', weightKg:6, description:'علبة هدايا وملابس', category:'طرد عام', photoName:'parcel.jpg', photo:'',
          recipientName:'منى العمري', recipientPhone:'0798888888', status:'pending', pickupProof:null, deliveryProof:null,
          price_snapshot:{ total:8.5 }, demo:true }
      ],
      commissions: [
        { id:'c1', kind:'passenger', refId:'b1', driverId:'u-driver1', amount:0.5, collection:'subscription_deduction', at:'2026-12-04T07:45', demo:true },
        { id:'c2', kind:'parcel', refId:'p1', driverId:'u-driver1', amount:0.5, collection:'subscription_deduction', at:'2026-12-03T11:20', demo:true }
      ],
      payments: [
        { id:'pay1', kind:'booking', refId:'b1', amount:5, method:'cash', status:'paid_to_driver', direction:'passenger_to_driver', at:'2026-12-04T07:45', demo:true },
        { id:'pay2', kind:'parcel', refId:'p1', amount:5, method:'cash', status:'paid_to_driver', direction:'passenger_to_driver', at:'2026-12-03T11:20', demo:true },
        { id:'pay3', kind:'subscription', refId:'u-driver2', amount:10, method:'cash', status:'received', direction:'driver_to_platform', at:'2026-11-20T10:00', demo:true }
      ],
      complaints: [
        { id:'cmp1', userId:'u-pass1', userName:'ليان العمري', text:'تأخر السائق 10 دقائق عن الموعد (شكوى تجريبية)', status:'open', at:'2026-12-04T08:00', demo:true }
      ],
      audit: [
        { id:'a1', at:'2026-12-04T09:00', actor:'النظام', action:'تهيئة البيانات التجريبية (Seed) — بيانات تجريبية ليست حجوزات حقيقية' }
      ],
      // In-app notifications (spec round 2026-12-04) — empty at seed; actions create them
      notifications: [],
      seq: { booking:100, parcel:100, trip:100, complaint:100, audit:100, commission:100, payment:100, zone:100, user:100, notification:100 }
    };
  };
})(typeof self !== 'undefined' ? self : this); require('../js/geo-data.js'); require('../js/maps.js');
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
const P = globalThis.BARQ_PRICING;
async function bootLoggedIn(email, password, serverOpts){
  currentServer = makeServer(seedRow(4), serverOpts);
  const ls = makeLS({ barq_auth_v1: JSON.stringify(currentServer.storedSession(email, true, false)) });
  const h = boot(ls);
  await h.A.login(formEv({ identifier: email, password }));
  await tick(50);
  assert.equal(h.SYNC.bootError(), false, 'no boot error for ' + email);
  assert.ok(h.SYNC.identity().loaded, 'identity loaded');
  assert.ok(h.SYNC.tripsMoney().loaded, 'tripsMoney loaded');
  return { ...h, ls };
}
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

const SMALL_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/* s5 helpers (Stage 5 rows the v36 s4 helper does not cover). */
const s5 = {
  complaint: id => currentServer.complaints.find(r => r.app_id === id),
  notif: id => currentServer.notifications.find(r => r.app_id === id),
  sub: appId => { const u = currentServer.users.find(x => x.app_user_id === appId); return currentServer.subscriptions.find(r => r.driver_id === (u && u.id)); },
  profile: appId => { const u = currentServer.users.find(x => x.app_user_id === appId); return currentServer.driverProfiles.find(r => r.user_id === (u && u.id)); },
  owed: appId => { const u = currentServer.users.find(x => x.app_user_id === appId); return currentServer.commissions.filter(c => c.driver_id === (u && u.id) && c.status === 'owed').reduce((s, c) => s + Number(c.amount), 0); },
};
const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/* ================= Stage 6 contract tests (R1–R12) ================= */
const html = () => el('app').innerHTML;
const appJsSrc = fs.readFileSync(path.join(root, 'js', 'app.js'), 'utf8');
const indexSrc = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const swSrc = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
const configSrc = fs.readFileSync(path.join(root, 'js', 'config.js'), 'utf8');
const s7dir = path.join(root, 'backend', 'stage7', 'sections');
const s7 = name => fs.readFileSync(path.join(s7dir, name), 'utf8');
const s7root = fs.readFileSync(path.join(root, 'backend', 'stage7', 'stage7-audit-fixes.sql'), 'utf8');
const contractSrc = fs.readFileSync(path.join(root, 'backend', 'stage7', 'CONTRACT.md'), 'utf8');
const notifsTo = appUserId => { const u = currentServer.users.find(x => x.app_user_id === appUserId); return u ? currentServer.notifications.filter(n => n.user_id === u.id) : []; };

/* ================= Stage 7 (v39) — R1..R8 ================= */

const appSrc = fs.readFileSync(path.join(root, 'js', 'app.js'), 'utf8');
const idxSrc = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
/* swSrc + configSrc are already defined with the helpers above. */

test('R1: H1 package — the RPC replacements never write the parcels mirror; the column drops AFTER them', () => {
  const s1 = s7('s1-rpc-submit-parcel.sql');
  const s2 = s7('s2-rpc-reissue-codes.sql');
  const s4 = s7('s4-drop-delivery-code.sql');
  const strip = t => t.replace(/--[^\n]*/g, '');
  /* submit_parcel: the parcels INSERT carries no delivery_code; the
     codes go to parcel_codes only; the legacy NOT NULL is relaxed so
     the new body runs against the not-yet-dropped column. */
  const ins = strip(s1).slice(strip(s1).indexOf('insert into public.parcels'), strip(s1).indexOf('returning id, app_id'));
  assert.ok(!ins.includes('delivery_code'), 'the parcels INSERT writes no delivery_code mirror');
  assert.ok(strip(s1).includes('insert into public.parcel_codes'), 'the codes are written to parcel_codes');
  assert.ok(strip(s1).includes('alter column delivery_code drop not null'), 's1 relaxes the legacy NOT NULL as a sequencing guard');
  /* reissue: no parcels mirror update; the parcel_codes row is rotated. */
  assert.ok(!/update\s+public\.parcels\s+set[^;]*delivery_code/.test(strip(s2)), 'reissue writes no parcels mirror');
  assert.ok(strip(s2).includes('update public.parcel_codes'), 'reissue rotates the parcel_codes row');
  /* the drop itself */
  assert.ok(strip(s4).includes('alter table public.parcels drop column if exists delivery_code'), 's4 drops the mirror column');
  /* the combined package: replacements first, drop last */
  const iSubmit = s7root.indexOf('create or replace function public.submit_parcel');
  const iReissue = s7root.indexOf('create or replace function public.reissue_parcel_codes');
  const iAward = s7root.indexOf('create or replace function public.award_points');
  const iDrop = s7root.indexOf('drop column if exists delivery_code');
  assert.ok(iSubmit > -1 && iReissue > iSubmit && iAward > iReissue && iDrop > iAward, 'package order: submit -> reissue -> award -> drop');
  for (const f of ['s1-rpc-submit-parcel.sql', 's2-rpc-reissue-codes.sql', 's3-rpc-award-points.sql', 's4-drop-delivery-code.sql'])
    assert.ok(s7root.includes(s7(f).slice(0, 80)), 'the root file embeds ' + f);
  assert.ok(contractSrc.includes('delivery_code') && contractSrc.includes('award_points'), 'the contract documents both fixes');
});

test('R2: H2 package — award_points forces the welcome amount + reference server-side; non-admin trip awards are gone', () => {
  const s3 = s7('s3-rpc-award-points.sql');
  const code = s3.replace(/--[^\n]*/g, '');
  assert.ok(code.includes('create or replace function public.award_points'), 'the function is replaced');
  assert.ok(code.includes('public.is_admin()'), 'the admin branch keeps the full Stage 6 ability');
  assert.ok(code.includes('from public.settings') && code.includes('welcome_points into v_delta'), 'the welcome amount is read from settings.welcome_points straight into the delta');
  assert.ok(code.includes('v_ref_id := v_user_id::text'), 'the server FORCES the reference to the target row\u2019s own users.id');
  assert.ok(code.includes("p_ref_type <> 'welcome'"), 'a non-admin non-welcome call is refused');
  assert.ok(!code.includes('from public.bookings b'), 'the Stage 6 driver trip-via-booking-lookup path is removed');
  assert.ok(code.includes("'awarded', false"), 'an already-awarded welcome returns awarded=false, not an error');
});

test('R3: award_points behaviour — self welcome is forced + once-ever; trip/other/negative self-awards are refused; admin keeps full ability', async () => {
  currentServer = makeServer(seedRow(4));
  const row = appId => currentServer.users.find(r => r.app_user_id === appId);
  /* a fresh user claims his welcome with an INFLATED delta and a
     custom reference: the server forces +10 and its own reference */
  let r = await rpcAs('pass2@barq.jo', 'award_points', { p_app_user_id: 'u-pass2', p_delta: 9999, p_reason: 'نقاط ترحيبية', p_ref_type: 'welcome', p_ref_id: 'whatever-i-want' });
  assert.equal(r.status, 200);
  assert.equal(r.json.awarded, true);
  assert.equal(r.json.balance, 10, 'exactly the configured welcome_points (10), not 9999');
  assert.equal(row('u-pass2').points_balance, 10);
  const log = currentServer.pointsLog.find(l => l.user_id === row('u-pass2').id && l.ref_type === 'welcome');
  assert.ok(log, 'a welcome points_log row exists');
  assert.equal(log.delta, 10);
  assert.equal(log.ref_id, row('u-pass2').id, 'the reference is the forced users.id, not the client-supplied one');
  /* repeat claim — different reference, still refused (awarded=false) */
  r = await rpcAs('pass2@barq.jo', 'award_points', { p_app_user_id: 'u-pass2', p_delta: 500, p_reason: 'again', p_ref_type: 'welcome', p_ref_id: 'another-ref' });
  assert.equal(r.status, 200);
  assert.equal(r.json.awarded, false, 'the welcome award is once-ever');
  assert.equal(row('u-pass2').points_balance, 10, 'no second mint');
  /* trip self-award — the unlimited-mint hole — is refused */
  r = await rpcAs('pass2@barq.jo', 'award_points', { p_app_user_id: 'u-pass2', p_delta: 5, p_reason: 'x', p_ref_type: 'trip', p_ref_id: 'fake-trip' });
  assert.ok(r.status >= 400, 'a passenger cannot mint trip points, got ' + r.status);
  /* the Stage 6 driver path (trip via own booking) is refused too */
  r = await rpcAs('driver@barq.jo', 'award_points', { p_app_user_id: 'u-driver1', p_delta: 1, p_reason: 'x', p_ref_type: 'trip', p_ref_id: 't-own' });
  assert.ok(r.status >= 400, 'a driver cannot self-award trip points any more, got ' + r.status);
  /* awarding ANOTHER user is refused */
  r = await rpcAs('pass2@barq.jo', 'award_points', { p_app_user_id: 'u-pass1', p_delta: 10, p_reason: 'x', p_ref_type: 'welcome', p_ref_id: null });
  assert.ok(r.status >= 400, 'cannot award another user, got ' + r.status);
  /* a negative "welcome" is not an error and not a theft: the server
     forces the configured positive amount */
  r = await rpcAs('passenger@barq.jo', 'award_points', { p_app_user_id: 'u-pass1', p_delta: -50, p_reason: 'x', p_ref_type: 'welcome', p_ref_id: null });
  assert.equal(r.status, 200);
  assert.equal(r.json.awarded, true);
  assert.equal(row('u-pass1').points_balance, 10, 'forced to +10, the -50 was ignored');
  /* admin keeps the full Stage 6 ability: custom delta, custom ref,
     trip type, and negative adjustments */
  r = await rpcAs('admin@barq.jo', 'award_points', { p_app_user_id: 'u-pass1', p_delta: 7, p_reason: 'مكافأة يدوية', p_ref_type: 'trip', p_ref_id: 'manual-1' });
  assert.equal(r.status, 200); assert.equal(r.json.awarded, true);
  assert.equal(row('u-pass1').points_balance, 17);
  r = await rpcAs('admin@barq.jo', 'award_points', { p_app_user_id: 'u-pass1', p_delta: -3, p_reason: 'تصحيح', p_ref_type: 'welcome', p_ref_id: 'manual-2' });
  assert.equal(r.status, 200); assert.equal(r.json.awarded, true);
  assert.equal(row('u-pass1').points_balance, 14, 'an admin negative adjustment still works');
  r = await rpcAs('admin@barq.jo', 'award_points', { p_app_user_id: 'u-pass1', p_delta: 0, p_reason: 'x', p_ref_type: 'trip', p_ref_id: 'manual-3' });
  assert.ok(r.status >= 400, 'a zero admin award is still refused');
});

test('R4: registration welcome — the unchanged client call lands exactly the configured points, once, with the server-forced reference', async () => {
  currentServer = makeServer(seedRow(4));
  const ls = makeLS();
  const h = boot(ls);
  await h.A.register(formEv({ name: 'وافد تجريبي', email: 'fresh7@barq.jo', phone: '0797777777', password: 'fresh123', confirm: 'fresh123' }));
  assert.ok(await waitFor(() => { const u = currentServer.users.find(x => x.app_user_id && x.name === 'وافد تجريبي'); return u && u.points_balance === 10; }, 2500),
    'the welcome award landed at exactly the configured 10 points');
  const u = currentServer.users.find(x => x.name === 'وافد تجريبي');
  const log = currentServer.pointsLog.find(l => l.user_id === u.id && l.ref_type === 'welcome');
  assert.ok(log, 'the welcome log row exists');
  assert.equal(log.ref_id, u.id, 'the stored reference is the forced users.id');
  const sent = currentServer.rpcBodies.filter(b => b.fn === 'award_points');
  assert.ok(sent.length >= 1 && sent[0].body.p_ref_type === 'welcome' && sent[0].body.p_ref_id === 'welcome', 'the client still sends the legacy call (welcome type, literal "welcome" ref) — the FORCING is server-side');
});

test('R5: parcels — no mirror on the row; the sender sees both codes after a fresh load (from parcel_codes); the assigned driver sees none', async () => {
  const h = await bootLoggedIn('passenger@barq.jo', 'pass123'); // pass1 = sender of seeded p2
  /* post-reload visibility: this boot loaded everything from the
     tables; p2's codes (pickup 7118 / delivery 7060) live ONLY in
     parcel_codes — the parcels row carries no mirror any more */
  const p2row = s4.parcel('p2');
  assert.ok(p2row && !('delivery_code' in p2row), 'the seeded parcels row has no delivery_code key');
  h.A.setTab('parcels');
  assert.ok(html().includes('7118'), 'the sender sees the pickup code after reload');
  assert.ok(html().includes('7060'), 'the sender sees the delivery code after reload (from parcel_codes)');
  /* creation: the RPC response still hands the sender both codes,
     and the stored row has no mirror while parcel_codes holds them */
  const alerts = [];
  const prevAlert = globalThis.alert;
  globalThis.alert = m => alerts.push(String(m));
  const before = currentServer.parcels.length;
  try {
    await h.A.submitParcel({ preventDefault(){}, target: parcelStub() });
    await tick(40);
  } finally { globalThis.alert = prevAlert; }
  assert.equal(currentServer.parcels.length, before + 1, 'the parcel reached the server');
  const prow = currentServer.parcels[currentServer.parcels.length - 1];
  assert.ok(!('delivery_code' in prow), 'submit_parcel stores NO delivery_code mirror on the parcels row');
  const codes = s4.codes(prow.app_id);
  assert.ok(codes && codes.pickup_code && codes.delivery_code && codes.pickup_code !== codes.delivery_code, 'both codes live in parcel_codes');
  assert.ok(alerts.some(m => m.includes(codes.pickup_code) && m.includes(codes.delivery_code)), 'the creation alert still shows the sender both codes');
  /* the SENDER of p1 (pass2) sees p1's codes after a fresh load */
  const h2 = await bootAs('pass2@barq.jo', 'pass123');
  h2.A.setTab('parcels');
  assert.ok(html().includes('9735') && html().includes('7379'), 'p1\u2019s sender sees both codes post-reload');
  /* the ASSIGNED DRIVER of p1 (driver1) sees NO codes — neither in
     his rendered parcels view nor through the parcel_codes endpoint */
  const hd = await bootAs('driver@barq.jo', 'driver123');
  hd.A.setTab('parcels');
  assert.ok(!html().includes('7379'), 'the driver\u2019s view contains no delivery code');
  assert.ok(!html().includes('9735'), 'the driver\u2019s view contains no pickup code');
  const p1uuid = s4.parcel('p1').id;
  const dc = await getAs('driver@barq.jo', 'parcel_codes');
  assert.ok(!(dc.json || []).some(r => r.parcel_id === p1uuid), 'parcel_codes RLS gives the driver no row for his assigned parcel');
});

test('R6: delivery still validates against parcel_codes — claim, wrong codes refused, right codes deliver (no mirror anywhere)', async () => {
  currentServer = makeServer(seedRow(4));
  let r = await rpcAs('driver@barq.jo', 'claim_parcel', { p_parcel: 'p2' });
  assert.equal(r.status, 200, 'the driver claims the pending parcel: ' + JSON.stringify(r.json));
  r = await rpcAs('driver@barq.jo', 'pickup_parcel', { p_parcel: 'p2', p_code: '0000' });
  assert.equal(r.json && r.json.ok, false, 'a wrong pickup code is refused');
  assert.equal(s4.parcel('p2').status, 'assigned', 'nothing moved on a wrong code');
  r = await rpcAs('driver@barq.jo', 'pickup_parcel', { p_parcel: 'p2', p_code: '7118' });
  assert.equal(r.json && r.json.ok, true, 'the parcel_codes pickup code works');
  r = await rpcAs('driver@barq.jo', 'deliver_parcel', { p_parcel: 'p2', p_code: '9999' });
  assert.equal(r.json && r.json.ok, false, 'a wrong delivery code is refused');
  r = await rpcAs('driver@barq.jo', 'deliver_parcel', { p_parcel: 'p2', p_code: '7060' });
  assert.equal(r.json && r.json.ok, true, 'the parcel_codes delivery code delivers');
  assert.equal(s4.parcel('p2').status, 'delivered');
  assert.ok(!('delivery_code' in s4.parcel('p2')), 'the delivered row still carries no mirror column value');
  assert.ok(currentServer.commissions.some(c => c.kind === 'parcel' && c.parcel_id === s4.parcel('p2').id), 'the parcel commission was recorded on delivery');
});

test('R7: connFail alignment — with the stage-4 tables unreachable, submitComplaint and resolveComplaint fail honestly instead of mutating local memory', async () => {
  /* passenger: submitComplaint */
  currentServer = makeServer(seedRow(4), { stage4: false });
  let ls = makeLS({ barq_auth_v1: JSON.stringify(currentServer.storedSession('passenger@barq.jo', true, false)) });
  let h = boot(ls);
  await h.A.login(formEv({ identifier: 'passenger@barq.jo', password: 'pass123' }));
  await tick(80);
  assert.equal(h.SYNC.identity().loaded, true, 'identity loaded (stage 3 tables up)');
  assert.equal(h.SYNC.tripsMoney().loaded, false, 'trips/money tables unreachable in this scenario');
  const complaintsBefore = currentServer.complaints.length;
  let alerts = [];
  let prevAlert = globalThis.alert;
  globalThis.alert = m => alerts.push(String(m));
  try { await h.A.submitComplaint(formEv({ text: 'شكوى اختبار مرحلة ٧' })); await tick(30); }
  finally { globalThis.alert = prevAlert; }
  assert.ok(alerts.some(m => m.includes('تعذّر الاتصال بخادم برق')), 'submitComplaint shows the honest connFail alert: ' + alerts.join(' | '));
  assert.ok(!alerts.some(m => m.includes('تم إرسال الشكوى')), 'no fake success message');
  assert.equal(currentServer.complaints.length, complaintsBefore, 'nothing was written server-side');
  assert.ok(!currentServer.rpcBodies.some(b => b.fn === 'submit_complaint'), 'no RPC was attempted on the local-only path');
  /* admin: resolveComplaint on the seeded open complaint */
  ls = makeLS({ barq_auth_v1: JSON.stringify(currentServer.storedSession('admin@barq.jo', true, false)) });
  h = boot(ls);
  await h.A.login(formEv({ identifier: 'admin@barq.jo', password: 'admin123' }));
  await tick(80);
  const cmp = currentServer.complaints.find(c => c.app_id === 'cmp1');
  assert.ok(cmp && cmp.status === 'open', 'the seeded complaint is open');
  alerts = [];
  globalThis.alert = m => alerts.push(String(m));
  try { await h.A.resolveComplaint('cmp1'); await tick(30); }
  finally { globalThis.alert = prevAlert; }
  assert.ok(alerts.some(m => m.includes('تعذّر الاتصال بخادم برق')), 'resolveComplaint shows the honest connFail alert: ' + alerts.join(' | '));
  assert.equal(currentServer.complaints.find(c => c.app_id === 'cmp1').status, 'open', 'the complaint stays open server-side');
  assert.ok(!currentServer.rpcBodies.some(b => b.fn === 'resolve_complaint'), 'no resolve RPC was recorded');
  /* declareDuesPaid carries the same alignment (source pin — its
     behavioural path needs the dues tables themselves, see CONTRACT) */
  const tail = appSrc.slice(appSrc.indexOf('declareDuesPaid(){'), appSrc.indexOf('declareDuesPaid(){') + 3000);
  assert.ok(tail.includes('fallback: connFail'), 'declareDuesPaid routes RPC failure to connFail');
  assert.ok(tail.includes('connFail(); }'), 'declareDuesPaid ends in the honest connFail tail when tables are absent');
  assert.ok(!tail.includes('if (!tmLoaded()){ finish(null); return; }'), 'declareDuesPaid no longer falls through to a local-only finish');
});

test('R8: dead code is gone — seed fixture moved, legacy schema + API plan deleted, appStateId removed, version 39 everywhere', () => {
  assert.ok(!fs.existsSync(path.join(root, 'js', 'seed.js')), 'js/seed.js no longer sits in the app payload');
  /* Stage 8 (owner-directed completion of this very cleanup): the
     fixture file is deleted too — the harness above builds the seed
     state inline, the state snapshot moved into tests/fixtures, and
     no seed.js exists anywhere in the working copy. */
  assert.ok(!fs.existsSync(path.join(root, 'tests', 'fixtures', 'seed.js')), 'tests/fixtures/seed.js is deleted (Stage 8)');
  assert.equal(typeof globalThis.BARQ_seedState, 'function', 'the harness builds the seed state inline');
  assert.ok(fs.existsSync(path.join(root, 'tests', 'fixtures', 'app_state_snapshot_2026-12-05.json')), 'the snapshot fixture lives in tests/fixtures (repo self-contained)');
  assert.ok(!idxSrc.includes('seed.js') && !swSrc.includes('seed.js'), 'neither index.html nor the service worker references the fixture');
  assert.ok(!fs.existsSync(path.join(root, 'backend', 'schema.sql')), 'backend/schema.sql (legacy anon-grants demo schema) is deleted');
  assert.ok(!fs.existsSync(path.join(root, 'backend', 'API.md')), 'backend/API.md (never-implemented REST plan) is deleted');
  assert.ok(!configSrc.includes('appStateId'), 'js/config.js no longer carries appStateId');
  assert.ok(!appSrc.includes('appStateId'), 'js/app.js carries no appStateId reference');
  assert.ok(!appSrc.includes('backend/schema.sql'), 'no stale comment points at the deleted legacy schema');
  assert.ok(idxSrc.includes('الإصدار 47'), 'the footer reads version 40');
  assert.ok(swSrc.includes("const CACHE = 'barq-v47'"), 'the service worker cache is barq-v47');
  assert.ok(configSrc.includes('STAGE 7'), 'the config header records the Stage 7 change');
  assert.ok(contractSrc.includes('Rollback'), 'the contract spells out the rollback');
});

/* ================= Stage 8 (v40) — S1..S12 ================= */
const s8dir = path.join(root, 'backend', 'stage8', 'sections');
const s8 = name => fs.readFileSync(path.join(s8dir, name), 'utf8');
const s8root = fs.readFileSync(path.join(root, 'backend', 'stage8', 'stage8-audit-fixes-batch.sql'), 'utf8');
const s8contract = fs.readFileSync(path.join(root, 'backend', 'stage8', 'CONTRACT.md'), 'utf8');
const patchAs = async (email, table, query, body) => {
  const ses = currentServer.storedSession(email, true, false);
  const res = await currentServer.fetch(`https://fake.supabase.co/rest/v1/${table}?${query}`,
    { method: 'PATCH', headers: { apikey: 'anon-test', Authorization: 'Bearer ' + ses.access_token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
};
const postAs = async (email, table, body) => {
  const ses = currentServer.storedSession(email, true, false);
  const res = await currentServer.fetch(`https://fake.supabase.co/rest/v1/${table}`,
    { method: 'POST', headers: { apikey: 'anon-test', Authorization: 'Bearer ' + ses.access_token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
};
const tableUserId = appId => (currentServer.users.find(u => u.app_user_id === appId) || {}).id;

test('S1: M1 package — reject_booking computes the outcome server-side; the client flag is never read', () => {
  const s1 = s8('s1-rpc-reject-booking.sql');
  assert.ok(s1.includes('v_remaining'), 'the outcome is a computed server variable');
  assert.ok(s1.includes('public.driver_can_work(dp.user_id)'), 'remaining-driver eligibility uses the server work gate');
  assert.ok(s1.includes('dp.accepting is true'), 'the accepting toggle is part of remaining eligibility');
  assert.ok(s1.includes('dp.user_id <> v_b.passenger_id'), 'the passenger never counts as a remaining driver');
  assert.ok(!/coalesce\(p_no_driver/.test(s1) && !/p_no_driver\s*\)\s*then/.test(s1), 'p_no_driver never decides the status');
  assert.ok(s1.includes("case when v_remaining then 'pending_dispatch' else 'no_driver' end"), 'status derives from v_remaining only');
  /* the root file is the sections concatenated in filename order */
  const names = ['s1-rpc-reject-booking.sql', 's2-trigger-users.sql', 's3-triggers-driver-docs.sql', 's4-points-log-insert.sql', 's5-storage-limits.sql', 's6-parcels-pool-view.sql', 's7-rpc-submit-parcel-prohibited.sql'];
  let last = -1;
  for (const n of names){ const i = s8root.indexOf(s8(n).slice(0, 120)); assert.ok(i > last, 'root contains ' + n + ' in order'); last = i; }
});

test('S2: M1 behaviour — a driver flag of true cannot kill a booking while eligible drivers remain; the last rejection closes it', async () => {
  currentServer = makeServer(seedRow(4));
  const req = await rpcAs('passenger@barq.jo', 'request_booking', { p_from: 'mafraq', p_to: 'amman', p_seats: 1, p_pay: 'cash', p_pz: 'z-mafraq-base', p_dz: 'z-amman-base', p_pk: null, p_dk: null, p_dt: '2026-12-06T08:00', p_now: true, p_key: 's8-m1-booking' });
  assert.equal(req.status, 200, 'booking created: ' + JSON.stringify(req.json));
  const bid = req.json.booking_app_id;
  const passTableId = tableUserId('u-pass1');
  const notifCount = () => currentServer.notifications.filter(n => n.user_id === passTableId && String(n.text).includes('لا يوجد سائق')).length;
  /* driver1 claims "no driver" — a lie: driver2 + driver3 remain */
  const r1 = await rpcAs('driver@barq.jo', 'reject_booking', { p_booking: bid, p_no_driver: true });
  assert.equal(r1.status, 200);
  assert.equal(r1.json.status, 'pending_dispatch', 'the flag is ignored — the booking stays open');
  assert.equal(s4.booking(bid).status, 'pending_dispatch');
  assert.equal(notifCount(), 0, 'the passenger is NOT told there is no driver');
  /* driver2 repeats the lie — driver3 still remains */
  const r2 = await rpcAs('driver2@barq.jo', 'reject_booking', { p_booking: bid, p_no_driver: true });
  assert.equal(r2.json.status, 'pending_dispatch', 'still open with one eligible driver left');
  assert.equal(notifCount(), 0);
  /* driver3 rejects with flag FALSE — the server still closes it:
     the flag is ignored in both directions */
  const r3 = await rpcAs('driver3@barq.jo', 'reject_booking', { p_booking: bid, p_no_driver: false });
  assert.equal(r3.json.status, 'no_driver', 'exhaustion is a server fact, not a client claim');
  assert.equal(s4.booking(bid).status, 'no_driver');
  assert.equal(notifCount(), 1, 'the passenger is notified exactly once, at true exhaustion');
});

test('S3: M2/M3/M8 + L3/L8 package pins — invoker guards with the executor gate; points_log insert dropped; bucket limits set', () => {
  const s2 = s8('s2-trigger-users.sql'), s3 = s8('s3-triggers-driver-docs.sql');
  for (const [name, txt] of [['s2', s2], ['s3', s3]]){
    assert.ok(txt.includes('security invoker'), name + ': the guard is SECURITY INVOKER (the M8 mechanism)');
    assert.ok(txt.includes("current_user not in ('authenticated', 'anon')"), name + ': the executor gate passes definer-RPC and DB sessions');
    assert.ok(txt.includes('auth.uid() is null'), name + ': the historical no-JWT bypass is kept');
    assert.ok(txt.includes('public.is_admin()'), name + ': admins pass');
  }
  assert.ok(s2.includes('new.warnings is distinct from old.warnings'), 'M3: warnings joined the protected set');
  assert.ok(s3.includes('new.verification is distinct from old.verification'), 'M2: verification protected');
  assert.ok(s3.includes('new.rating is distinct from old.rating'), 'M2: rating protected');
  assert.ok(s3.includes('new.rating_count is distinct from old.rating_count'), 'M2: rating_count protected');
  assert.ok(s3.includes('documents_protect_privileged_columns') && s3.includes('new.status is distinct from old.status'), 'M2: document status protected');
  const s4t = s8('s4-points-log-insert.sql');
  assert.ok(s4t.includes('drop policy if exists points_log_insert_own'), 'L3: the insert policy is dropped');
  assert.ok(s4t.includes('revoke insert on table public.points_log from authenticated'), 'L3: the insert grant is revoked');
  const s5 = s8('s5-storage-limits.sql');
  assert.ok(s5.includes("where id = 'barq-identity'") && s5.includes('file_size_limit = 5242880'), 'L8: 5 MiB bucket limit');
  assert.ok(s5.includes("'image/jpeg'") && s5.includes("'application/pdf'"), 'L8: image + PDF mime allowlist');
  assert.ok(s8contract.includes('M8'), 'the contract records the M8 trace and verdict');
});

test('S4: M2/M3 behaviour — direct REST writes to protected columns are refused; the same users keep their legitimate writes; definer RPC writes (M8) still land', async () => {
  currentServer = makeServer(seedRow(4));
  const d1 = tableUserId('u-driver1'), d4 = tableUserId('u-driver4');
  /* M2: a pending driver cannot approve himself or inflate his rating */
  let r = await patchAs('driver4@barq.jo', 'driver_profiles', 'user_id=eq.' + d4, { verification: 'approved' });
  assert.equal(r.status, 403, 'self-approval via REST is refused');
  assert.equal(s5.profile('u-driver4').verification, 'pending', 'verification unchanged server-side');
  r = await patchAs('driver@barq.jo', 'driver_profiles', 'user_id=eq.' + d1, { rating: 5 });
  assert.equal(r.status, 403, 'rating inflation via REST is refused');
  r = await patchAs('driver@barq.jo', 'driver_profiles', 'user_id=eq.' + d1, { rating_count: 99 });
  assert.equal(r.status, 403, 'rating_count via REST is refused');
  /* M2: a driver cannot approve his own document */
  const doc = currentServer.documents.find(d => d.driver_id === d1);
  assert.ok(doc, 'driver1 has a document row');
  r = await patchAs('driver@barq.jo', 'documents', 'id=eq.' + doc.id, { status: 'approved' });
  assert.equal(r.status, 403, 'document self-approval via REST is refused');
  /* legitimate self-writes still work (not in the protected set) */
  r = await patchAs('driver@barq.jo', 'driver_profiles', 'user_id=eq.' + d1, { accepting: false });
  assert.equal(r.status, 200, 'the accepting toggle stays driver-writable');
  assert.equal(s5.profile('u-driver1').accepting, false);
  await patchAs('driver@barq.jo', 'driver_profiles', 'user_id=eq.' + d1, { accepting: true });
  /* M3: a user cannot clear his own warnings; an admin can write them */
  const p1 = tableUserId('u-pass1');
  r = await patchAs('passenger@barq.jo', 'users', 'id=eq.' + p1, { warnings: [] });
  assert.equal(r.status, 403, 'self-clearing warnings via REST is refused');
  r = await patchAs('admin@barq.jo', 'users', 'id=eq.' + p1, { warnings: [{ id: 'w-test', reason: 'اختبار', at: '2026-12-06T00:00:00Z', byAdmin: 'مدير النظام' }] });
  assert.equal(r.status, 200, 'the admin warnings write (confirmWarn path) still works');
  /* M8, positive side: definer RPC writes to protected columns land.
     award_points writes users.points_balance for a non-admin caller… */
  const before = (currentServer.users.find(u => u.id === p1) || {}).points_balance || 0;
  const aw = await rpcAs('passenger@barq.jo', 'award_points', { p_app_user_id: 'u-pass1', p_delta: 9999, p_reason: 'x', p_ref_type: 'welcome', p_ref_id: null });
  assert.equal(aw.status, 200, 'the welcome RPC still executes for a non-admin');
  assert.equal(aw.json.awarded, true);
  assert.equal((currentServer.users.find(u => u.id === p1) || {}).points_balance, before + 10, 'the RPC wrote the protected balance column');
  /* …and complete_booking (driver caller) writes the passenger's
     balance + rating aggregates on driver_profiles. */
  const req = await rpcAs('passenger@barq.jo', 'request_booking', { p_from: 'mafraq', p_to: 'amman', p_seats: 1, p_pay: 'cash', p_pz: 'z-mafraq-base', p_dz: 'z-amman-base', p_pk: null, p_dk: null, p_dt: '2026-12-06T09:00', p_now: true, p_key: 's8-m8-booking' });
  const bid = req.json.booking_app_id;
  await rpcAs('driver@barq.jo', 'accept_booking', { p_booking: bid });
  const balBefore = (currentServer.users.find(u => u.id === p1) || {}).points_balance;
  const comp = await rpcAs('driver@barq.jo', 'complete_booking', { p_booking: bid });
  assert.equal(comp.status, 200, 'completion executes: ' + JSON.stringify(comp.json));
  assert.ok((currentServer.users.find(u => u.id === p1) || {}).points_balance > balBefore, 'trip points landed via the definer RPC');
  assert.ok(currentServer.pointsLog.some(l => l.user_id === p1 && l.ref_type === 'trip'), 'the trip ledger row exists');
});

test('S5: L3 behaviour — points_log refuses every direct insert; reads still work', async () => {
  currentServer = makeServer(seedRow(4));
  const p1 = tableUserId('u-pass1');
  const n0 = currentServer.pointsLog.length;
  const r = await postAs('passenger@barq.jo', 'points_log', { user_id: p1, delta: 500, reason: 'سجل مزيّف', ref_type: 'trip', ref_id: 'forged-1' });
  assert.equal(r.status, 403, 'a forged self-award ledger row is refused');
  assert.equal(currentServer.pointsLog.length, n0, 'the ledger is untouched');
  const g = await getAs('passenger@barq.jo', 'points_log');
  assert.equal(g.status, 200, 'the owner read still works');
  assert.ok(Array.isArray(g.json), 'the read returns rows');
});

test('S6: L4 package pins — the pool view exists without recipient columns; the parcels policy loses its pool clause', () => {
  const s6 = s8('s6-parcels-pool-view.sql');
  assert.ok(s6.includes('create or replace view public.parcels_pool'), 'the pool view is created');
  assert.ok(s6.includes('public.is_driver()'), 'the view gates on approved drivers');
  const viewPart = s6.slice(0, s6.indexOf('comment on view'));
  assert.ok(!/recipient_name|recipient_phone/.test(viewPart.replace(/--.*$/gm, '')), 'the view SELECT carries no recipient columns');
  assert.ok(s6.includes('grant select on public.parcels_pool to authenticated'), 'the view is granted to authenticated only');
  const policyPart = s6.slice(s6.indexOf('create policy parcels_read_parties_admin'));
  assert.ok(!policyPart.includes("status = 'pending'"), 'the recreated parcels policy has no pool clause');
  assert.ok(policyPart.includes('public.is_staff()'), 'the staff widening is kept');
});

test('S7: L7 — the server refuses a banned description even when the client check is bypassed; the SQL list equals the client list', async () => {
  const s7 = s8('s7-rpc-submit-parcel-prohibited.sql');
  assert.ok(s7.includes('prohibited_terms'), 'the list lives in settings');
  assert.ok(s7.includes('position(v_term in p_desc) > 0'), 'the screen is a substring match, like the client');
  const pricingSrc = fs.readFileSync(path.join(root, 'js', 'pricing.js'), 'utf8');
  const clientList = JSON.parse('[' + pricingSrc.match(/PROHIBITED_KEYWORDS = \[(.*?)\];/)[1].replace(/'/g, '"') + ']');
  const sqlList = JSON.parse(s7.match(/default '(\[.*?\])'::jsonb/)[1]);
  assert.deepEqual(sqlList, clientList, 'the seeded server list is exactly the client list');
  currentServer = makeServer(seedRow(4));
  const n0 = currentServer.parcels.length;
  const bad = await rpcAs('passenger@barq.jo', 'submit_parcel', { p_from: 'amman', p_to: 'jerash', p_pz: 'z-sweileh', p_dz: 'z-jerash-base', p_pk: null, p_dk: null, p_size: 'small', p_weight: 2, p_desc: 'صندوق فيه مخدرات قديمة', p_cat: 'طرد عام', p_rname: 'منى', p_rphone: '0798888888', p_key: 's8-l7-bad' });
  assert.equal(bad.status, 400, 'the direct-RPC banned submission is refused: ' + JSON.stringify(bad.json));
  assert.equal(currentServer.parcels.length, n0, 'nothing was written');
  const good = await rpcAs('passenger@barq.jo', 'submit_parcel', { p_from: 'amman', p_to: 'jerash', p_pz: 'z-sweileh', p_dz: 'z-jerash-base', p_pk: null, p_dk: null, p_size: 'small', p_weight: 2, p_desc: 'علبة هدايا وملابس', p_cat: 'طرد عام', p_rname: 'منى', p_rphone: '0798888888', p_key: 's8-l7-good' });
  assert.equal(good.status, 200, 'a clean description still submits');
  assert.equal(currentServer.parcels.length, n0 + 1);
});

test('S8: L4 behaviour — pool parcels reach drivers without recipient contacts; assignment reveals them; non-drivers get no pool', async () => {
  /* REST level: the view answers drivers only, minus the columns */
  currentServer = makeServer(seedRow(4));
  const pool = await getAs('driver@barq.jo', 'parcels_pool');
  assert.equal(pool.status, 200);
  assert.ok(pool.json.length >= 1, 'the seeded pending parcel is in the pool');
  for (const row of pool.json){
    assert.ok(!('recipient_name' in row) && !('recipient_phone' in row), 'pool rows carry NO recipient keys at all');
  }
  const poolForPassenger = await getAs('passenger@barq.jo', 'parcels_pool');
  assert.deepEqual(poolForPassenger.json, [], 'passengers get no pool rows');
  const tableForDriver = await getAs('driver2@barq.jo', 'parcels');
  assert.ok(!tableForDriver.json.some(p => p.app_id === 'p2'), 'the pool parcel is NOT in the driver table read any more');
  /* App level: a fresh parcel from pass2 shows in driver1's intake
     with its description — and nowhere his recipient's phone */
  const sender = await bootAs('pass2@barq.jo', 'pass123');
  await sender.A.submitParcel({ preventDefault(){}, target: parcelStub() });
  await tick(60);
  const created = currentServer.parcels.find(p => p.recipient_phone === '0798888888' && p.status === 'pending');
  assert.ok(created, 'the parcel exists server-side');
  const drv = await bootAs('driver2@barq.jo', 'driver123');
  assert.ok(drv.SYNC.tripsMoney().counts.poolParcels >= 1, 'the pool view fed the driver load');
  await drv.A.setTab('home'); await tick(30);
  const homeHtml = html();
  assert.ok(homeHtml.includes('علبة هدايا وملابس'), 'the pool parcel is visible in the driver intake');
  assert.ok(!homeHtml.includes('0798888888'), 'the recipient phone is NOWHERE in the driver UI before assignment');
  /* after the claim, the same driver is a party: contacts appear */
  await drv.A.parcelClaim(created.app_id);
  await tick(60);
  assert.equal(s4.parcel(created.app_id).driver_id, tableUserId('u-driver2'), 'the claim landed server-side');
  /* a FRESH load (new app instance, the suite's reload pattern): the
     parcel now arrives via the table as an assigned party row */
  const drv2 = await bootAs('driver2@barq.jo', 'driver123');
  await drv2.A.setTab('home'); await tick(30);
  assert.ok(html().includes('0798888888'), 'after assignment the driver sees the recipient contact (the parties model)');
});

test('S9: L1 + handler tails — no patchUsersRow anywhere; submitParcel / grantFreeMonth / extendSub / setUserStatus fail honestly and change nothing', async () => {
  assert.ok(!appSrc.includes('patchUsersRow'), 'the undefined function is gone from the app entirely');
  const susTail = appSrc.slice(appSrc.indexOf('setUserStatus(id, suspend)'), appSrc.indexOf('setUserStatus(id, suspend)') + 2600);
  assert.ok(susTail.includes('fallback: connFail'), 'setUserStatus routes RPC network failure to connFail');
  /* tables unreachable: the three Stage-7-flagged handlers */
  currentServer = makeServer(seedRow(4), { stage4: false });
  let ls = makeLS({ barq_auth_v1: JSON.stringify(currentServer.storedSession('passenger@barq.jo', true, false)) });
  let h = boot(ls);
  await h.A.login(formEv({ identifier: 'passenger@barq.jo', password: 'pass123' }));
  await tick(80);
  assert.equal(h.SYNC.tripsMoney().loaded, false, 'trips/money tables unreachable in this scenario');
  const parcelsBefore = currentServer.parcels.length;
  let alerts = []; const prevAlert = globalThis.alert;
  globalThis.alert = m => alerts.push(String(m));
  let threw = null;
  try { await h.A.submitParcel({ preventDefault(){}, target: parcelStub() }); await tick(30); } catch (e) { threw = e; }
  finally { globalThis.alert = prevAlert; }
  assert.equal(threw, null, 'submitParcel no longer throws mid-finish (the unguarded serverRes read is fixed)');
  assert.ok(alerts.some(m => m.includes('تعذّر الاتصال بخادم برق')), 'submitParcel shows the honest connFail alert');
  assert.equal(currentServer.parcels.length, parcelsBefore, 'no parcel was created anywhere');
  /* admin: grant + extend with tables down */
  ls = makeLS({ barq_auth_v1: JSON.stringify(currentServer.storedSession('admin@barq.jo', true, false)) });
  h = boot(ls);
  await h.A.login(formEv({ identifier: 'admin@barq.jo', password: 'admin123' }));
  await tick(80);
  const subBefore = s5.sub('u-driver1') && s5.sub('u-driver1').end_date;
  alerts = []; globalThis.alert = m => alerts.push(String(m));
  try {
    await h.A.grantFreeMonth('u-driver1'); await tick(20);
    await h.A.extendSub('u-driver1'); await tick(20);
  } finally { globalThis.alert = prevAlert; }
  assert.equal(alerts.filter(m => m.includes('تعذّر الاتصال بخادم برق')).length, 2, 'both grant and extend fail honestly: ' + alerts.join(' | '));
  assert.equal(s5.sub('u-driver1') && s5.sub('u-driver1').end_date, subBefore, 'the subscription is unchanged server-side');
  /* setUserStatus: tables loaded, the RPC itself unreachable (404) */
  const h2 = await bootLoggedIn('admin@barq.jo', 'admin123', { failRpc: ['admin_suspend_user'] });
  alerts = []; globalThis.alert = m => alerts.push(String(m));
  try { await h2.A.setUserStatus('u-pass1', true); await tick(30); }
  finally { globalThis.alert = prevAlert; }
  assert.ok(alerts.some(m => m.includes('تعذّر الاتصال بخادم برق')), 'setUserStatus shows connFail on RPC network failure (no silent local flip, no ReferenceError)');
  assert.equal((currentServer.users.find(u => u.app_user_id === 'u-pass1') || {}).status, 'active', 'the user is NOT suspended anywhere');
});

test('S10: L5 — the test seams exist only behind the explicit opt-in', async () => {
  assert.ok(appSrc.includes('__BARQ_TEST_SEAMS__'), 'the gate exists in the app source');
  assert.ok(/if \(BARQ_TEST_SEAMS\) window\.BARQ_SYNC/.test(appSrc), 'BARQ_SYNC installs conditionally');
  assert.ok(/if \(BARQ_TEST_SEAMS\) window\.BARQ_EXPORT/.test(appSrc), 'BARQ_EXPORT installs conditionally');
  assert.equal(typeof globalThis.BARQ_SYNC, 'object', 'under the harness opt-in the seams exist (the whole suite runs on them)');
  delete globalThis.__BARQ_TEST_SEAMS__;
  try {
    delete globalThis.BARQ_SYNC; delete globalThis.BARQ_EXPORT;
    clearAppTimers();
    delete require.cache[require.resolve('../js/app.js')];
    require('../js/app.js');
    assert.equal(globalThis.BARQ_SYNC, undefined, 'production load: no BARQ_SYNC');
    assert.equal(globalThis.BARQ_EXPORT, undefined, 'production load: no BARQ_EXPORT');
  } finally {
    globalThis.__BARQ_TEST_SEAMS__ = true;
    delete require.cache[require.resolve('../js/app.js')];
    require('../js/app.js');
  }
});

test('S11: L10 — the passenger sees the same complaint label as the admin: open is «مفتوحة» in both', async () => {
  assert.ok(!appSrc.includes('قيد المعالجة'), 'the divergent passenger label is gone from the app');
  currentServer = makeServer(seedRow(4));
  const h = await bootAs('passenger@barq.jo', 'pass123');
  await h.A.setTab('support'); await tick(30);
  const v = html();
  assert.ok(v.includes('تأخر السائق 10 دقائق'), 'the seeded open complaint renders in the passenger support view');
  assert.ok(v.includes('مفتوحة'), 'it is labelled «مفتوحة» — the admin queue label');
  assert.ok(!v.includes('قيد المعالجة'), 'and never «قيد المعالجة»');
});

test('S12: geo cleanup + repo self-containment (M5/T1) + version 40 pins', () => {
  assert.ok(!appSrc.includes('geoDistances:{}'), 'the empty override map is out of the state init');
  assert.ok(!appSrc.includes('state.geoDistances ?') && !appSrc.includes('state.geoDistances &&'), 'no code reads state.geoDistances any more');
  assert.ok(appSrc.includes('return geoDefaultKm(key);'), 'the not-loaded distance path is the geo data default, as it always effectively was');
  /* M5/T1: everything the suite and the backend need is in the repo */
  assert.ok(fs.existsSync(path.join(root, 'backend', 'stage1-auth-rls.sql')), 'backend/stage1-auth-rls.sql is present for the publish list (M5)');
  const s6sec = fs.readdirSync(path.join(root, 'backend', 'stage6', 'sections')).filter(f => f.endsWith('.sql'));
  assert.equal(s6sec.length, 9, 'backend/stage6/sections is present with its 9 sections (T1)');
  assert.ok(fs.existsSync(path.join(root, 'tests', 'fixtures', 'app_state_snapshot_2026-12-05.json')), 'the snapshot fixture lives in tests/fixtures (T1)');
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  assert.ok(!walk(root).some(f => path.basename(f) === 'seed.js'), 'no seed.js exists anywhere in the working copy (owner-directed deletion, completed)');
  assert.ok(idxSrc.includes('الإصدار 47'), 'the footer reads version 40');
  assert.ok(swSrc.includes("const CACHE = 'barq-v47'"), 'the service worker cache is barq-v47');
  assert.ok(configSrc.includes('STAGE 8'), 'the config header records the Stage 8 change');
  assert.ok(s8contract.includes('Rollback'), 'the contract spells out the rollback');
});
