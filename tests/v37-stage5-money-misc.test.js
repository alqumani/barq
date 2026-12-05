'use strict';
/* BARQ v37 — Foundation Stage 5 contract tests (backend/stage5/CONTRACT.md).
   Stage 5 (audit §14) adds the three remaining reads/writes on top of the
   Stage 4 tables: complaints + notifications tables with REST/RLS reads and
   RPC writes, the missing lifecycle RPCs (cancel/rate/reject/transit/
   reissue), the three atomic subscription RPCs, and the admin audit read
   (admin_list_audit). The blob stays the offline fallback mirror.
   These tests boot the real app against a fake server implementing that
   contract, built by COPYING the v36 Stage 4 file's harness + makeServer
   verbatim (timer-isolation harness, fake DOM, seedRow/boot plumbing,
   Stage 2/3/4 tables + RPCs + RLS) and extending it in place — the v36
   file is untouched and this file is self-contained. Stage 5 additions:
   complaints/notifications seed rows (CONTRACT §5), full notification rows
   from the Stage 4 notify() helper, audit rows with id/created_at, the
   15 Stage 5 RPCs, the complaints/notifications/audit_log REST handler,
   and staff reads on the Stage 4 money tables. The Stage 5 block lives
   next to the Stage 4 block in makeServer (same synchronous style).
     R1  Complaints/notifications load from tables + overlay (cmp1 + n101
         present with CONTRACT §5 UUIDs; staff reads tables).
     R2  submit_complaint — empty text rejected, >2000 chars rejected,
         urgent + category + ref recorded, resolve by admin/staff works,
         resolve by a plain passenger rejected, blob mirror carries
         tableAppId.
     R3  Notifications — RLS own-rows only; mark_notification_read
         idempotent (already:true second time); mark_all_notifications_read
         counts; marking another user's notification raises and changes
         nothing.
     R4  cancel_booking — passenger cancels an accepted seat booking and
         seats are released (t1 seats_taken drops, trip re-opens);
         wrong-owner cancel rejected; duplicate cancel returns
         duplicate:true; no payment row is created or reversed by a cancel.
     R5  rate_booking — completed booking rated once, driver average +
         rating_count move server-side; second rating rejected; rating a
         non-completed booking rejected.
     R6  Parcel lifecycle — reject_parcel_suspicious with mandatory reason
         (empty reason rejected); mark_parcel_in_transit picked_up →
         in_transit; 5 wrong delivery codes exhaust the stage, then
         reissue_parcel_codes (admin only) resets attempts and returns two
         new distinct codes, and the correct new code then delivers.
     R7  Subscription RPCs — grant_free_month extends an active
         subscription by 1 calendar month (driver1 active to 2027-01-01 →
         2027-02-01) + zero-amount admin_grant/granted ledger row;
         extend_subscription (admin, cash) extends by the requested months
         + received ledger row; apply_subscription_renewal confirms a
         pending renewal declaration AND extends the subscription in one
         call.
     R8  Dues honesty preserved — confirm_dues still settles FIFO (oldest
         first); a renewal confirmed via apply_subscription_renewal settles
         NO commissions (owed unchanged).
     R9  RLS in the fake — anon 401 on complaints/notifications/audit;
         passenger reads only own complaints; staff reads
         bookings/parcels/commissions/payments + complaints but gets an
         empty set from admin_list_audit; direct writes 403 everywhere; a
         driver cannot cancel another passenger's booking.
     R10 Source pins — footer 37, sw barq-v37, config Stage 5 text, the 12
         Stage 5 RPC call sites the app actually has, no direct REST writes
         to complaints/notifications/audit_log/commissions/payments,
         privacy + terms screens exist in the account menu with the
         «بانتظار قرار المالك — مسودة» placeholder marker and NO
         licensing/registration claim in their text. NOTE (clash, reported
         in the test): the brief asks for all 15 RPC call sites, but
         list_my_complaints / admin_list_complaints / reissue_parcel_codes
         have none — the CONTRACT itself says the lists are REST/RLS reads
         (§6) and reissue has no in-app channel (§7 limit 5, admin relays
         the codes out of band). R10 pins that absence instead of faking it.
     R11 Pre-cutover fallback — a server WITHOUT the Stage 5 endpoints
         (stage5:false flag, same pattern as the v36 file's stage4:false)
         leaves cancel/rate/reject/grant/renew/complaints/notifications
         working from the blob exactly as v36 did. NOTE the difference from
         the v36 pattern: tmLoaded() is gated on tripsMoney (Stage 4,
         present here), so the Stage 5 RPCs ARE attempted and fall back on
         404 — the blob outcome is the same, but the attempt happens first.
         The Stage 3 identity dual-write (idUpsertSubscription) also still
         fires from the blob grant/renew fallbacks; R11 pins that instead
         of claiming the subscriptions table is untouched.
     R12 Seed cross-check — cmp1/n101 UUIDs + fields from CONTRACT.md §5,
         all 15 RPCs + is_staff in the root SQL, complaints/notifications
         counts.
   Known fake-vs-SQL notes (both follow the SQL, flagged here because the
   seed data makes them visible): s1 backfills driver_profiles.rating_count
   to 1 for drivers WITH a seeded rating (blob ratingCount=1), so a first
   5-star rating BLENDS with the seeded average (4.8 → 4.9, count 1 → 2)
   instead of replacing it; grant_free_month extends by 1 calendar month,
   not +30 days (CONTRACT §7 deviation 3). */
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
  const noStage5 = opts.stage5 === false;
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
    trips, bookings, parcels, commissions, payments, parcelCodes, complaints, notifications, auditLog, refCounters,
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
          p.delivery_code = del;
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
          return resp(deep((isAdmin || rec.role === 'staff') ? bookings : bookings.filter(b => b.passenger_id === rec.tableUserId || b.driver_id === rec.tableUserId)));
        if (table === 'parcels')
          return resp(deep((isAdmin || rec.role === 'staff') ? parcels : parcels.filter(p =>
            p.sender_id === rec.tableUserId || p.driver_id === rec.tableUserId
            || (p.status === 'pending' && !p.driver_id && rec.role === 'driver'))));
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

/* s5 helpers (Stage 5 rows the v36 s4 helper does not cover). */
const s5 = {
  complaint: id => currentServer.complaints.find(r => r.app_id === id),
  notif: id => currentServer.notifications.find(r => r.app_id === id),
  sub: appId => { const u = currentServer.users.find(x => x.app_user_id === appId); return currentServer.subscriptions.find(r => r.driver_id === (u && u.id)); },
  profile: appId => { const u = currentServer.users.find(x => x.app_user_id === appId); return currentServer.driverProfiles.find(r => r.user_id === (u && u.id)); },
  owed: appId => { const u = currentServer.users.find(x => x.app_user_id === appId); return currentServer.commissions.filter(c => c.driver_id === (u && u.id) && c.status === 'owed').reduce((s, c) => s + Number(c.amount), 0); },
};
const blobComplaint = (ls, id) => stateOf(ls).complaints.find(x => x.id === id);
const blobNotif = (ls, id) => stateOf(ls).notifications.find(x => x.id === id);
const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

test('R1: complaints/notifications load from tables + overlay (cmp1 + n101 present with CONTRACT §5 UUIDs; staff reads tables)', async () => {
  const h = await bootLoggedIn('passenger@barq.jo', 'pass123');
  assert.equal(await h.SYNC.loadComplaints(), true, 'complaints load');
  assert.equal(await h.SYNC.loadNotifications(), true, 'notifications load (pass1 has no seeded notification of his own)');
  assert.equal(h.SYNC.complaints().count, 1, 'one complaint row for pass1');
  assert.equal(h.SYNC.complaints().rows[0].app_id, 'cmp1', 'the seeded complaint is cmp1');
  assert.equal(h.SYNC.complaints().rows[0].id, '3055734e-b969-5b5d-8ed5-52f8f87337c1', 'cmp1 carries the CONTRACT §5 UUID');
  assert.equal(blobComplaint(h.ls, 'cmp1').text, 'تأخر السائق 10 دقائق عن الموعد (شكوى تجريبية)', 'the overlay merges cmp1 over the blob complaint');
  assert.equal(blobComplaint(h.ls, 'cmp1').status, 'open', 'cmp1 is open');
  assert.equal(h.SYNC.notifs().count, 0, 'pass1 has no notifications of his own');
  // n101 belongs to driver4 (u-driver4): his inbox carries it, unread.
  const d4 = await bootAs('driver4@barq.jo', 'driver123');
  assert.equal(await d4.SYNC.loadNotifications(), true, 'driver4 notifications load');
  assert.equal(d4.SYNC.notifs().count, 1, 'driver4 has one notification');
  assert.equal(d4.SYNC.notifs().rows[0].app_id, 'n101', 'the seeded notification is n101');
  assert.equal(d4.SYNC.notifs().rows[0].id, '846768c4-aa24-5db6-8c4c-373366f2e09b', 'n101 carries the CONTRACT §5 UUID');
  assert.equal(d4.SYNC.notifs().rows[0].read, false, 'n101 is unread');
  assert.ok(d4.SYNC.notifs().rows[0].text.startsWith('🎉 تم اعتمادك سائقاً'), 'n101 is the approval notification');
  const bn = blobNotif(d4.ls, 'n101');
  assert.ok(bn, 'the overlay adds n101 to driver4’s blob inbox');
  assert.equal(bn.userId, 'u-driver4', 'the blob copy belongs to driver4');
  assert.equal(bn.read, false, 'the blob copy is unread');
  // Staff reads the Stage 4 tables + the complaints queue (CONTRACT §4).
  assert.equal((await getAs('staff@barq.jo', 'bookings')).json.length, 3, 'staff reads all bookings');
  assert.equal((await getAs('staff@barq.jo', 'parcels')).json.length, 2, 'staff reads all parcels');
  assert.equal((await getAs('staff@barq.jo', 'commissions')).json.length, 2, 'staff reads all commissions');
  assert.equal((await getAs('staff@barq.jo', 'payments')).json.length, 3, 'staff reads all payments');
  assert.equal((await getAs('staff@barq.jo', 'complaints')).json.length, 1, 'staff reads the complaints queue');
});

test('R2: submit_complaint — empty/>2000 rejected, urgent+category+ref recorded, resolve by admin/staff works, resolve by a plain passenger rejected, blob mirror carries tableAppId', async () => {
  const h = await bootLoggedIn('passenger@barq.jo', 'pass123');
  const before = stateOf(h.ls).complaints.length;
  h.A.submitComplaint(formEv({ text: '   ' }));
  await tick(80);
  assert.equal(stateOf(h.ls).complaints.length, before, 'an empty complaint creates nothing');
  assert.ok(!currentServer.rpcBodies.some(r => r.fn === 'submit_complaint'), 'no submit RPC was attempted for empty text');
  h.A.submitComplaint(formEv({ text: 'x'.repeat(2001) }));
  await tick(80);
  assert.equal(stateOf(h.ls).complaints.length, before, 'a >2000-char complaint creates nothing');
  assert.ok(!currentServer.rpcBodies.some(r => r.fn === 'submit_complaint'), 'no submit RPC was attempted for over-long text');
  // App submit: the blob mirror carries the server app id.
  h.A.submitComplaint(formEv({ text: 'السائق تأخر عن الموعد' }));
  assert.ok(await waitFor(() => stateOf(h.ls).complaints.length === before + 1, 3000), 'the complaint lands in the blob');
  const mine = stateOf(h.ls).complaints[0];
  assert.equal(mine.text, 'السائق تأخر عن الموعد', 'the blob carries the text');
  assert.ok(mine.tableAppId, 'the blob mirror carries the server app id');
  assert.equal(mine.status, 'open', 'the new complaint is open');
  const serverRow = s5.complaint(mine.tableAppId);
  assert.ok(serverRow, 'the server row exists');
  assert.equal(serverRow.user_name, 'ليان العمري', 'the server records the caller’s name');
  // Server-side: urgent + category + ref are recorded (the app form sends nulls — the RPC carries them).
  const urg = await rpcAs('passenger@barq.jo', 'submit_complaint', { p_text: 'أمانة مفقودة', p_category: 'parcel', p_urgent: true, p_ref_type: 'parcel', p_ref_id: 'p2' });
  assert.equal(urg.status, 200, 'the urgent RPC submit answers');
  const urow = s5.complaint(urg.json.complaint_app_id);
  assert.equal(urow.urgent, true, 'urgent is recorded');
  assert.equal(urow.category, 'parcel', 'the category is recorded');
  assert.equal(urow.ref_type, 'parcel', 'the ref type is recorded');
  assert.equal(urow.ref_id, 'p2', 'the ref id is recorded');
  assert.equal(urg.json.status, 'open', 'the RPC returns open');
  const badRef = await rpcAs('passenger@barq.jo', 'submit_complaint', { p_text: 'x', p_category: null, p_urgent: false, p_ref_type: 'user', p_ref_id: null });
  assert.equal(badRef.status, 400, 'a bad ref_type is refused');
  const tooLong = await rpcAs('passenger@barq.jo', 'submit_complaint', { p_text: 'y'.repeat(2001), p_category: null, p_urgent: false, p_ref_type: null, p_ref_id: null });
  assert.equal(tooLong.status, 400, 'the server caps text at 2000 chars too');
  // Resolve: a plain passenger is refused (RPC) and nothing changes...
  const rej = await rpcAs('pass2@barq.jo', 'resolve_complaint', { p_complaint: urg.json.complaint_app_id, p_note: 'x' });
  assert.equal(rej.status, 400, 'a plain passenger cannot resolve');
  assert.equal(s5.complaint(urg.json.complaint_app_id).status, 'open', 'the complaint stays open');
  // ...staff resolves, then the admin resolves the app-submitted one.
  const st = await rpcAs('staff@barq.jo', 'resolve_complaint', { p_complaint: urg.json.complaint_app_id, p_note: 'تم التواصل مع السائق' });
  assert.equal(st.status, 200, 'staff resolves');
  assert.equal(st.json.status, 'resolved', 'the resolve returns resolved');
  const resolved = s5.complaint(urg.json.complaint_app_id);
  assert.equal(resolved.resolved_by, '22222222-2222-2222-2222-222222222222', 'the resolver is recorded (staff table UUID)');
  assert.ok(resolved.resolved_at, 'the resolution time is recorded');
  assert.equal(resolved.resolution_note, 'تم التواصل مع السائق', 'the resolution note is recorded');
  assert.ok(currentServer.notifications.some(n => n.user_id === '77777777-7777-7777-7777-777777777777' && n.text.includes('تم حل شكواك')), 'the complainant is notified in-app');
  const adm = await rpcAs('admin@barq.jo', 'resolve_complaint', { p_complaint: mine.tableAppId, p_note: null });
  assert.equal(adm.status, 200, 'the admin resolves the app-submitted complaint');
  assert.equal(s5.complaint(mine.tableAppId).status, 'resolved', 'it is resolved server-side');
  const again = await rpcAs('admin@barq.jo', 'resolve_complaint', { p_complaint: mine.tableAppId, p_note: null });
  assert.equal(again.status, 400, 'an already-resolved complaint cannot resolve again');
});

test('R3: notifications — RLS own-rows only; mark_notification_read idempotent (already:true second time); mark_all_notifications_read counts; marking another user’s notification raises and changes nothing', async () => {
  currentServer = makeServer(seedRow(4));
  // Two resolve notifications for pass1 (each resolve notifies the complainant).
  const ids = [];
  for (const text of ['شكوى أولى', 'شكوى ثانية']){
    const sub = await rpcAs('passenger@barq.jo', 'submit_complaint', { p_text: text, p_category: null, p_urgent: false, p_ref_type: null, p_ref_id: null });
    assert.equal(sub.status, 200, 'the complaint submits');
    const res = await rpcAs('admin@barq.jo', 'resolve_complaint', { p_complaint: sub.json.complaint_app_id, p_note: null });
    assert.equal(res.status, 200, 'the admin resolves');
    ids.push(sub.json.complaint_app_id);
  }
  const mine = (await getAs('passenger@barq.jo', 'notifications')).json;
  assert.equal(mine.length, 2, 'pass1 owns exactly the two resolve notifications');
  assert.ok(mine.every(n => n.read === false), 'both start unread');
  assert.deepEqual((await getAs('pass2@barq.jo', 'notifications')).json, [], 'another passenger sees none of them (RLS own-rows only)');
  const [n1, n2] = mine.map(n => n.app_id);
  // App-level single mark: the blob flips read and the RPC is called.
  const h = await bootAs('passenger@barq.jo', 'pass123');
  assert.equal(await h.SYNC.loadNotifications(), true, 'notifications load in-app');
  assert.equal(h.SYNC.notifs().count, 2, 'the app sees both notifications');
  assert.equal(blobNotif(h.ls, n1).read, false, 'the blob copy starts unread');
  h.A.markNotifRead(n1);
  await tick(80);
  assert.equal(blobNotif(h.ls, n1).read, true, 'the app mark flips the blob copy read');
  assert.ok(currentServer.rpcBodies.some(r => r.fn === 'mark_notification_read' && r.body.p_notification === n1), 'the mark RPC was called');
  assert.equal(s5.notif(n1).read, true, 'the server row is read');
  // Idempotent: the second mark returns already:true and changes nothing.
  const again = await rpcAs('passenger@barq.jo', 'mark_notification_read', { p_notification: n1 });
  assert.equal(again.status, 200, 'the repeat mark answers');
  assert.deepEqual(again.json, { notification_app_id: n1, read: true, already: true }, 'the repeat mark reports already:true');
  // Another user's notification: refused, and the row stays unread.
  const wrong = await rpcAs('pass2@barq.jo', 'mark_notification_read', { p_notification: n2 });
  assert.equal(wrong.status, 400, 'marking another user’s notification raises');
  assert.equal(s5.notif(n2).read, false, 'the other user’s row is untouched');
  // Mark-all counts only the still-unread own rows, then reports zero.
  const all1 = await rpcAs('passenger@barq.jo', 'mark_all_notifications_read', {});
  assert.deepEqual(all1.json, { marked: 1 }, 'mark-all marks the one remaining unread notification');
  assert.equal(s5.notif(n2).read, true, 'the second notification is read now');
  const all2 = await rpcAs('passenger@barq.jo', 'mark_all_notifications_read', {});
  assert.deepEqual(all2.json, { marked: 0 }, 'a second mark-all marks nothing');
  const missing = await rpcAs('passenger@barq.jo', 'mark_notification_read', { p_notification: 'no-such-notification' });
  assert.equal(missing.status, 400, 'marking a missing notification raises');
});

test('R4: cancel_booking — passenger cancels an accepted seat booking and seats are released (t1 seats_taken drops, trip re-opens); wrong-owner cancel rejected; duplicate cancel returns duplicate:true; no payment row is created or reversed by a cancel', async () => {
  currentServer = makeServer(seedRow(4));
  // Fill t1 first (1/4 taken + 3 more seats = full), so the cancel visibly re-opens it.
  const fill = await rpcAs('pass2@barq.jo', 'book_trip_seats', { p_trip: 't1', p_seats: 3, p_pay: 'cash', p_key: 'r4-fill' });
  assert.equal(fill.status, 200, 'the fill booking lands');
  assert.equal(s4.trip('t1').seats_taken, 4, 't1 is full before the cancel');
  assert.equal(s4.trip('t1').status, 'full', 't1 flips to full');
  // Wrong owner: pass2 (who booked the fill, not b3) cannot cancel b3.
  const wrong = await rpcAs('pass2@barq.jo', 'cancel_booking', { p_booking: 'b3' });
  assert.equal(wrong.status, 400, 'a wrong-owner cancel is refused');
  assert.equal(s4.booking('b3').status, 'accepted', 'b3 is untouched by the refusal');
  const h = await bootAs('passenger@barq.jo', 'pass123'); // bootAs, NOT bootLoggedIn: bootLoggedIn builds a fresh server and would discard the fill booking above
  const paysBefore = currentServer.payments.length;
  h.A.cancelBooking('b3');
  assert.ok(await waitFor(() => s4.booking('b3').status === 'cancelled', 3000), 'the cancel lands server-side');
  assert.equal(s4.trip('t1').seats_taken, 3, 'the released seat drops seats_taken to 3');
  assert.equal(s4.trip('t1').status, 'open', 'the trip re-opens');
  assert.equal(blobBooking(h.ls, 'b3').status, 'cancelled', 'the blob mirrors the cancel');
  assert.equal(blobTrip(h.ls, 't1').bookedSeats, 3, 'the blob trip seats follow the table');
  assert.equal(currentServer.payments.length, paysBefore, 'a cancel creates no payment row');
  assert.ok(!currentServer.payments.some(p => p.ref_id === 'b3'), 'no payment row references the cancelled booking');
  // Duplicate cancel returns duplicate:true instead of raising.
  const dup = await rpcAs('passenger@barq.jo', 'cancel_booking', { p_booking: 'b3' });
  assert.equal(dup.status, 200, 'the duplicate cancel answers');
  assert.deepEqual(dup.json, { booking_app_id: 'b3', status: 'cancelled', duplicate: true }, 'the duplicate is flagged');
  assert.equal(s4.trip('t1').seats_taken, 3, 'the duplicate releases no seats twice');
  // The assigned driver may cancel too (server-side); a non-party driver may not.
  const drv = await rpcAs('driver@barq.jo', 'cancel_booking', { p_booking: 'b2' });
  assert.equal(drv.status, 200, 'the assigned driver cancels b2');
  assert.equal(s4.booking('b2').status, 'cancelled', 'b2 is cancelled by its driver');
  const other = await rpcAs('driver2@barq.jo', 'cancel_booking', { p_booking: 'b1' });
  assert.equal(other.status, 400, 'a non-party driver cannot cancel');
  assert.equal(s4.booking('b1').status, 'completed', 'b1 (completed) is untouched — completed bookings never cancel');
});

test('R5: rate_booking — completed booking rated once, driver average + rating_count move server-side; second rating rejected; rating a non-completed booking rejected', async () => {
  const h = await bootLoggedIn('passenger@barq.jo', 'pass123');
  assert.equal(s5.profile('u-driver1').rating_count, 1, 'the seed driver has rating_count 1 (s1 backfill — the blob seed carries ratingCount=1)');
  assert.equal(s5.profile('u-driver1').rating, 4.8, 'the seed driver rating is 4.8');
  // Wrong owner first, then a non-completed booking: both refused, nothing moves.
  const wrong = await rpcAs('pass2@barq.jo', 'rate_booking', { p_booking: 'b1', p_stars: 5 });
  assert.equal(wrong.status, 400, 'rating another passenger’s booking is refused');
  const early = await rpcAs('pass2@barq.jo', 'rate_booking', { p_booking: 'b2', p_stars: 5 });
  assert.equal(early.status, 400, 'rating a non-completed booking is refused');
  assert.equal(s5.profile('u-driver1').rating_count, 1, 'the refusals move nothing');
  h.A.rateBooking('b1', 5);
  assert.ok(await waitFor(() => s4.booking('b1').rating === 5, 3000), 'the rating lands server-side');
  assert.equal(s5.profile('u-driver1').rating, 4.9, 'the driver average BLENDS with the seeded 4.8 ((4.8×1+5)/2 = 4.9, count was 1)');
  assert.equal(s5.profile('u-driver1').rating_count, 2, 'the rating count moves to 2 server-side');
  assert.equal(blobBooking(h.ls, 'b1').rating, 5, 'the blob booking carries the rating');
  const drv = blobUser(h.ls, 'u-driver1');
  assert.equal(drv.driver.rating, 4.9, 'the blob driver average follows the server');
  assert.equal(drv.driver.ratingCount, 2, 'the blob driver rating count follows the server');
  // Second rating: the app refuses before any RPC, and the RPC refuses too.
  const callsBefore = currentServer.rpcBodies.filter(r => r.fn === 'rate_booking').length;
  h.A.rateBooking('b1', 4);
  await tick(80);
  assert.equal(currentServer.rpcBodies.filter(r => r.fn === 'rate_booking').length, callsBefore, 'the app sends no second rating RPC');
  const dup = await rpcAs('passenger@barq.jo', 'rate_booking', { p_booking: 'b1', p_stars: 4 });
  assert.equal(dup.status, 400, 'a second rating is refused server-side');
  assert.equal(s5.profile('u-driver1').rating, 4.9, 'the average is untouched by the duplicate');
  assert.equal(s5.profile('u-driver1').rating_count, 2, 'the count is untouched by the duplicate');
  const badStars = await rpcAs('passenger@barq.jo', 'rate_booking', { p_booking: 'b1', p_stars: 6 });
  assert.equal(badStars.status, 400, 'stars outside 1–5 are refused');
});

test('R6: parcel lifecycle — reject_parcel_suspicious with mandatory reason (empty reason rejected); mark_parcel_in_transit picked_up→in_transit; 5 wrong delivery codes exhaust the stage, then reissue_parcel_codes (admin only) resets attempts and returns two new distinct codes, and the correct new code then delivers', async () => {
  currentServer = makeServer(seedRow(4));
  const adm = await bootLoggedIn('admin@barq.jo', 'admin123');
  // Empty reason: the app refuses before any RPC; the RPC refuses too.
  setEl('pr-p2', '');
  adm.A.confirmRejectParcel('p2');
  await tick(80);
  assert.equal(s4.parcel('p2').status, 'pending', 'an empty reason rejects nothing');
  assert.ok(!currentServer.rpcBodies.some(r => r.fn === 'reject_parcel_suspicious'), 'no reject RPC was attempted for an empty reason');
  const emptyRpc = await rpcAs('admin@barq.jo', 'reject_parcel_suspicious', { p_parcel: 'p2', p_reason: '   ' });
  assert.equal(emptyRpc.status, 400, 'the server refuses an empty reason');
  const wrongDriver = await rpcAs('driver2@barq.jo', 'reject_parcel_suspicious', { p_parcel: 'p2', p_reason: 'مشبوه' });
  assert.equal(wrongDriver.status, 400, 'an unassigned driver cannot reject');
  // Admin reject via the app: status + reason recorded, sender notified WITH the reason.
  setEl('pr-p2', 'محتوى غير مصرّح به');
  adm.A.confirmRejectParcel('p2');
  assert.ok(await waitFor(() => s4.parcel('p2').status === 'rejected_suspicious', 3000), 'the rejection lands server-side');
  assert.equal(s4.parcel('p2').reject_reason, 'محتوى غير مصرّح به', 'the reason is recorded');
  assert.equal(s4.parcel('p2').rejected_by, 'مدير النظام', 'the rejecter name is recorded');
  assert.equal(blobParcel(adm.ls, 'p2').status, 'rejected_suspicious', 'the blob mirrors the rejection');
  assert.ok(currentServer.notifications.some(n => n.user_id === '77777777-7777-7777-7777-777777777777' && n.text.includes('محتوى غير مصرّح به')), 'the sender is notified with the reason');
  const dup = await rpcAs('admin@barq.jo', 'reject_parcel_suspicious', { p_parcel: 'p2', p_reason: 'مرة أخرى' });
  assert.equal(dup.status, 200, 'a repeat reject answers');
  assert.equal(dup.json.duplicate, true, 'the repeat reject is flagged duplicate');
  // Fresh parcel end-to-end: claim, pickup, then the transit step.
  const p = await bootAs('passenger@barq.jo', 'pass123');
  p.A.submitParcel({ preventDefault(){}, target: parcelStub() });
  assert.ok(await waitFor(() => currentServer.parcels.length === 3, 3000), 'the fresh parcel lands');
  const fresh = currentServer.parcels[2];
  const codes = s4.codes(fresh.app_id);
  const oldPick = codes.pickup_code, oldDel = codes.delivery_code; // snapshot: s4.codes returns the live row, which reissue mutates in place
  await p.SYNC.flush(); // push the fresh parcel into the shared blob before the driver boots
  const d = await bootAs('driver@barq.jo', 'driver123');
  const blobFresh = stateOf(d.ls).parcels.find(x => x.tableAppId === fresh.app_id);
  d.A.parcelClaim(blobFresh.id);
  assert.ok(await waitFor(() => s4.parcel(fresh.app_id).status === 'assigned', 3000), 'the fresh parcel is claimed');
  setEl('pp-' + blobFresh.id, codes.pickup_code);
  d.A.parcelProof(blobFresh.id, 'pickup');
  assert.ok(await waitFor(() => s4.parcel(fresh.app_id).status === 'picked_up', 3000), 'the fresh parcel is picked up');
  /* The transit step is exercised on a SECOND fresh parcel below, not this
     one — this parcel still has to complete (reissue + deliver from
     picked_up), and the second parcel proves the full lifecycle
     picked_up → in_transit → delivered (Stage 5 s5b fix). */
  // Five wrong delivery codes exhaust the stage — even the correct old code then refuses.
  for (let i = 0; i < 5; i++){
    setEl('pd-' + blobFresh.id, '000' + i);
    d.A.parcelProof(blobFresh.id, 'deliver');
    await tick(80);
    assert.ok(el('pde-' + blobFresh.id).textContent.includes('المحاولات المتبقية: ' + (4 - i)), 'wrong delivery code ' + (i + 1) + ' leaves ' + (4 - i) + ' attempts');
  }
  assert.equal(s4.codes(fresh.app_id).delivery_attempts, 5, 'five delivery attempts spent');
  setEl('pd-' + blobFresh.id, codes.delivery_code); // the CORRECT old code — but the stage is exhausted
  d.A.parcelProof(blobFresh.id, 'deliver');
  await tick(80);
  assert.equal(s4.parcel(fresh.app_id).status, 'picked_up', 'an exhausted stage refuses even the correct code');
  assert.equal(currentServer.commissions.filter(c => c.kind === 'parcel').length, 1, 'no parcel commission for the undelivered parcel');
  // Reissue is admin-only; the admin gets two NEW distinct codes and the counters reset.
  const notAdmin = await rpcAs('driver@barq.jo', 'reissue_parcel_codes', { p_parcel: fresh.app_id });
  assert.equal(notAdmin.status, 400, 'a driver cannot reissue codes');
  const re = await rpcAs('admin@barq.jo', 'reissue_parcel_codes', { p_parcel: fresh.app_id });
  assert.equal(re.status, 200, 'the admin reissue answers');
  assert.ok(/^[0-9]{4}$/.test(re.json.pickup_code) && /^[0-9]{4}$/.test(re.json.delivery_code), 'both new codes are 4-digit');
  assert.notEqual(re.json.pickup_code, re.json.delivery_code, 'the two new codes differ');
  assert.notEqual(re.json.pickup_code, oldPick, 'the new pickup code differs from the old one');
  assert.notEqual(re.json.delivery_code, oldDel, 'the new delivery code differs from the old one');
  assert.deepEqual([s4.codes(fresh.app_id).pickup_attempts, s4.codes(fresh.app_id).delivery_attempts], [0, 0], 'both attempt counters reset to 0');
  assert.equal(s4.parcel(fresh.app_id).delivery_code, re.json.delivery_code, 'the parcels delivery-code mirror follows the reissue');
  assert.ok(!JSON.stringify(currentServer.auditLog).includes(re.json.pickup_code) && !JSON.stringify(currentServer.auditLog).includes(re.json.delivery_code), 'the code values are NEVER written to audit_log');
  // The correct NEW delivery code now delivers, with the 0.50 commission + cash fare.
  setEl('pd-' + blobFresh.id, re.json.delivery_code);
  d.A.parcelProof(blobFresh.id, 'deliver');
  assert.ok(await waitFor(() => s4.parcel(fresh.app_id).status === 'delivered', 3000), 'the new code delivers');
  const comm = currentServer.commissions.find(c => c.kind === 'parcel' && c.parcel_id === fresh.id);
  assert.ok(comm, 'a parcel commission exists');
  assert.equal(comm.amount, 0.5, 'the parcel commission is 0.50');
  assert.equal(comm.ref_code, 'C-000003', 'the commission takes the next C- ref');
  const fare = currentServer.payments.find(pay => pay.kind === 'parcel' && pay.ref_id === fresh.app_id);
  assert.ok(fare, 'a cash fare record exists');
  assert.equal(fare.amount, 8.5, 'the fare is the parcel total');
  assert.equal(fare.status, 'paid_to_driver', 'the fare is paid to the driver');
  // Second fresh parcel: the transit step itself (picked_up → in_transit, duplicate flagged).
  const sub2 = await rpcAs('passenger@barq.jo', 'submit_parcel', { p_from: 'amman', p_to: 'jerash', p_pz: 'z-sweileh', p_dz: 'z-jerash-base', p_size: 'medium', p_weight: 6, p_desc: 'علبة هدايا وملابس', p_cat: 'طرد عام', p_rname: 'منى العمري', p_rphone: '0798888888', p_key: 'r6-second' });
  assert.equal(sub2.status, 200, 'the second fresh parcel submits');
  const fresh2 = currentServer.parcels.find(x => x.app_id === sub2.json.parcel_app_id);
  const codes2 = s4.codes(fresh2.app_id);
  /* loadTripsMoney() returns the CACHED promise when one exists, so it
     cannot pull a just-created row — re-boot the driver (the v36 pattern)
     and the overlay adds the new table row to his blob. */
  const d2 = await bootAs('driver@barq.jo', 'driver123');
  const blobFresh2 = stateOf(d2.ls).parcels.find(x => x.tableAppId === fresh2.app_id);
  assert.ok(blobFresh2, 'the driver sees the second parcel after the refresh');
  d2.A.parcelClaim(blobFresh2.id);
  assert.ok(await waitFor(() => s4.parcel(fresh2.app_id).status === 'assigned', 3000), 'the second parcel is claimed');
  setEl('pp-' + blobFresh2.id, codes2.pickup_code);
  d2.A.parcelProof(blobFresh2.id, 'pickup');
  assert.ok(await waitFor(() => s4.parcel(fresh2.app_id).status === 'picked_up', 3000), 'the second parcel is picked up');
  d2.A.parcelAdvance(blobFresh2.id, 'transit');
  assert.ok(await waitFor(() => s4.parcel(fresh2.app_id).status === 'in_transit', 3000), 'mark_parcel_in_transit moves picked_up → in_transit');
  assert.equal(blobParcel(d2.ls, blobFresh2.id).status, 'in_transit', 'the blob mirrors the transit step');
  const dupTransit = await rpcAs('driver@barq.jo', 'mark_parcel_in_transit', { p_parcel: fresh2.app_id });
  assert.equal(dupTransit.status, 200, 'a repeat transit call answers');
  assert.equal(dupTransit.json.duplicate, true, 'the repeat transit is flagged duplicate');
  /* Stage 5 s5b FIX (was a CLASH in the first draft of this test): the
     Stage 4 deliver_parcel gate raised unless status was exactly
     'picked_up', so a parcel moved to 'in_transit' could never be
     delivered. s5b widens the gate to ('picked_up', 'in_transit') —
     the full lifecycle now completes: transit → deliver with the
     correct code lands the 0.50 commission + the cash fare. */
  setEl('pd-' + blobFresh2.id, codes2.delivery_code);
  d2.A.parcelProof(blobFresh2.id, 'deliver');
  assert.ok(await waitFor(() => s4.parcel(fresh2.app_id).status === 'delivered', 3000), 'the transited parcel delivers with the correct code');
  assert.equal(blobParcel(d2.ls, blobFresh2.id).status, 'delivered', 'the blob mirrors the delivery');
  const comm2 = currentServer.commissions.find(c => c.kind === 'parcel' && c.parcel_id === fresh2.id);
  assert.ok(comm2, 'a parcel commission exists for the transited parcel');
  assert.equal(comm2.amount, 0.5, 'the transited parcel commission is 0.50');
  assert.equal(comm2.ref_code, 'C-000004', 'the commission takes the next C- ref');
  const fare2 = currentServer.payments.find(pay => pay.kind === 'parcel' && pay.ref_id === fresh2.app_id);
  assert.ok(fare2, 'a cash fare record exists for the transited parcel');
  assert.equal(fare2.amount, 8.5, 'the fare is the parcel total');
  assert.equal(fare2.status, 'paid_to_driver', 'the fare is paid to the driver');
  assert.equal(currentServer.commissions.filter(c => c.kind === 'parcel').length, 3, 'three parcel commissions in total (seed p1 + two fresh parcels)');
});

test('R7: subscription RPCs — grant_free_month extends an active subscription by 1 calendar month (driver1 active to 2027-01-01 → 2027-02-01) + zero-amount admin_grant/granted ledger row; extend_subscription (admin, cash) extends by the requested months + received ledger row; apply_subscription_renewal confirms a pending renewal declaration AND extends the subscription in one call', async () => {
  // grant_free_month via the app (driver1: active to 2027-01-01).
  let adm = await bootLoggedIn('admin@barq.jo', 'admin123');
  adm.A.grantFreeMonth('u-driver1');
  assert.ok(await waitFor(() => blobUser(adm.ls, 'u-driver1').driver.subscription.end === '2027-02-01', 3000), 'the blob mirror extends to 2027-02-01');
  assert.equal(s5.sub('u-driver1').end_date, '2027-02-01', 'the server extends by 1 calendar month (2027-01-01 → 2027-02-01)');
  const grantRow = currentServer.payments.find(pay => pay.kind === 'subscription' && pay.method === 'admin_grant');
  assert.ok(grantRow, 'a zero-amount ledger row exists');
  assert.equal(grantRow.amount, 0, 'the grant ledger row is zero-amount');
  assert.equal(grantRow.status, 'granted', 'the grant ledger row is granted');
  assert.equal(grantRow.direction, 'driver_to_platform', 'the grant ledger row is driver_to_platform');
  assert.ok(await waitFor(() => stateOf(adm.ls).payments.some(pay => pay.method === 'admin_grant' && pay.amount === 0), 3000), 'the blob ledger mirrors the grant row after refresh');
  const grantRpc = currentServer.rpcBodies.find(r => r.fn === 'grant_free_month');
  assert.ok(grantRpc, 'grant_free_month was called');
  assert.equal(grantRpc.body.p_app_user_id, 'u-driver1', 'the grant names driver1');
  // extend_subscription via the app, 1 month, cash (driver2: active to 2026-12-20).
  adm = await bootLoggedIn('admin@barq.jo', 'admin123');
  adm.A.extendSub('u-driver2');
  assert.ok(await waitFor(() => blobUser(adm.ls, 'u-driver2').driver.subscription.end === '2027-01-20', 3000), 'the blob mirror extends to 2027-01-20');
  assert.equal(s5.sub('u-driver2').end_date, '2027-01-20', 'the server extends from the current end by 1 month');
  const extRow = currentServer.payments.find(pay => pay.kind === 'subscription' && pay.method === 'cash' && pay.status === 'received' && pay.amount === 10);
  assert.ok(extRow, 'a cash received ledger row of 10 exists for the extension');
  // extend_subscription direct RPC, 2 months (driver3: active to 2027-01-02).
  const ext2 = await rpcAs('admin@barq.jo', 'extend_subscription', { p_app_user_id: 'u-driver3', p_months: 2 });
  assert.equal(ext2.status, 200, 'the 2-month extend answers');
  assert.deepEqual([ext2.json.subscription_end, ext2.json.amount], ['2027-03-02', 20], '2 months extend to 2027-03-02 for 20');
  assert.equal(s5.sub('u-driver3').end_date, '2027-03-02', 'the server subscription follows');
  assert.equal((await rpcAs('admin@barq.jo', 'extend_subscription', { p_app_user_id: 'u-driver3', p_months: 0 })).status, 400, '0 months is refused');
  assert.equal((await rpcAs('driver@barq.jo', 'extend_subscription', { p_app_user_id: 'u-driver3', p_months: 1 })).status, 400, 'a driver cannot extend a subscription');
  // apply_subscription_renewal via the app: driver declares a renewal, admin confirms it.
  adm = await bootLoggedIn('admin@barq.jo', 'admin123'); // fresh server state for the renewal leg (grant/extend above ran on their own boots)
  const drv = await bootAs('driver@barq.jo', 'driver123');
  drv.A.renewSub(); // sets ui.duesMode='renew' — the dues card now declares a renewal
  setEl('dues-amount', '10');
  setEl('dues-ref', 'CLIQ-RENEW-7');
  drv.A.declareDuesPaid();
  assert.ok(await waitFor(() => currentServer.payments.some(pay => pay.kind === 'dues' && pay.provider_ref === 'CLIQ-RENEW-7'), 3000), 'the renewal declaration lands');
  const dec = currentServer.payments.find(pay => pay.kind === 'dues' && pay.provider_ref === 'CLIQ-RENEW-7');
  assert.equal(dec.status, 'pending_admin_confirmation', 'the renewal declaration is pending');
  assert.equal(s5.sub('u-driver1').end_date, '2027-01-01', 'the declaration alone extends nothing');
  await drv.SYNC.flush(); // push the declaration into the shared blob before the admin boots
  adm = await bootAs('admin@barq.jo', 'admin123');
  const blobDec = stateOf(adm.ls).payments.find(pay => pay.providerRef === 'CLIQ-RENEW-7');
  assert.ok(blobDec, 'the admin sees the pending renewal declaration');
  assert.equal(blobDec.forSubscription, true, 'the blob declaration is flagged as a renewal');
  adm.A.confirmCliqPayment(blobDec.id);
  assert.ok(await waitFor(() => s5.sub('u-driver1').end_date === '2027-02-01', 3000), 'confirming the renewal extends the subscription to 2027-02-01');
  assert.equal(dec.status, 'confirmed', 'the renewal payment is confirmed');
  assert.ok(currentServer.rpcBodies.some(r => r.fn === 'apply_subscription_renewal' && r.body.p_payment === dec.app_id), 'the renewal went through apply_subscription_renewal, not confirm_dues');
  assert.ok(!currentServer.rpcBodies.some(r => r.fn === 'confirm_dues' && r.body.p_payment === dec.app_id), 'confirm_dues was never called for the renewal');
  assert.equal(blobUser(adm.ls, 'u-driver1').driver.subscription.end, '2027-02-01', 'the blob mirror follows the renewal');
  assert.equal(s5.owed('u-driver1'), 1.00, 'the renewal settles no commissions (owed unchanged — see R8)');
});

test('R8: dues honesty preserved — confirm_dues still settles FIFO (oldest first); a renewal confirmed via apply_subscription_renewal settles NO commissions (owed unchanged)', async () => {
  currentServer = makeServer(seedRow(4));
  assert.equal(s5.owed('u-driver1'), 1.00, 'driver1 owes 1.00 (two seed commissions)');
  // Renewal first: declare 10, confirm via apply_subscription_renewal — owed must not move.
  const ren = await rpcAs('driver@barq.jo', 'declare_dues', { p_amount: 10, p_provider_ref: 'CLIQ-R8-RENEW' });
  assert.equal(ren.status, 200, 'the renewal declaration lands');
  const renPay = currentServer.payments.find(pay => pay.provider_ref === 'CLIQ-R8-RENEW');
  const applied = await rpcAs('admin@barq.jo', 'apply_subscription_renewal', { p_payment: renPay.app_id });
  assert.equal(applied.status, 200, 'the renewal confirms');
  assert.deepEqual([applied.json.status, applied.json.subscription_end], ['confirmed', '2027-02-01'], 'the renewal confirms and extends to 2027-02-01');
  assert.equal(s5.owed('u-driver1'), 1.00, 'the renewal settles NO commissions');
  assert.deepEqual(currentServer.commissions.filter(c => c.status === 'settled').map(c => c.ref_code), [], 'no commission settled by the renewal');
  // Plain dues: declare 0.50, confirm via confirm_dues — FIFO settles the OLDEST owed commission.
  const dec = await rpcAs('driver@barq.jo', 'declare_dues', { p_amount: 0.5, p_provider_ref: 'CLIQ-R8-DUES' });
  assert.equal(dec.status, 200, 'the dues declaration lands');
  const decPay = currentServer.payments.find(pay => pay.provider_ref === 'CLIQ-R8-DUES');
  assert.equal(s5.owed('u-driver1'), 1.00, 'a pending dues declaration never reduces what is owed');
  const conf = await rpcAs('admin@barq.jo', 'confirm_dues', { p_payment: decPay.app_id });
  assert.equal(conf.status, 200, 'the dues confirm answers');
  assert.deepEqual(conf.json.settled_commissions, ['C-000002'], 'the 0.50 settles the oldest commission only (C-000002, 2026-12-03)');
  assert.equal(s5.owed('u-driver1'), 0.50, 'owed drops to 0.50 after the FIFO settlement');
  // CONTRACT §7 deviation 4, pinned: confirming a renewal declaration through PLAIN
  // confirm_dues by mistake settles commissions FIFO and does NOT extend the subscription.
  const mis = await rpcAs('driver@barq.jo', 'declare_dues', { p_amount: 10, p_provider_ref: 'CLIQ-R8-MISTAKE' });
  assert.equal(mis.status, 200, 'the mistaken renewal declaration lands');
  const misPay = currentServer.payments.find(pay => pay.provider_ref === 'CLIQ-R8-MISTAKE');
  const misConf = await rpcAs('admin@barq.jo', 'confirm_dues', { p_payment: misPay.app_id });
  assert.equal(misConf.status, 200, 'the mistaken confirm answers');
  assert.deepEqual(misConf.json.settled_commissions, ['C-000001'], 'plain confirm_dues settles the remaining commission FIFO');
  assert.equal(s5.owed('u-driver1'), 0, 'owed is now 0');
  assert.equal(s5.sub('u-driver1').end_date, '2027-02-01', 'but the subscription did NOT extend a second month — the renewal path must be apply_subscription_renewal');
});

test('R9: RLS in the fake — anon 401 on complaints/notifications/audit; passenger reads only own complaints; staff reads bookings/parcels/commissions/payments + complaints but gets an empty set from admin_list_audit; direct writes 403 everywhere; a driver cannot cancel another passenger’s booking', async () => {
  currentServer = makeServer(seedRow(4));
  const anon = { apikey: 'anon-test', 'Content-Type': 'application/json' };
  for (const t of ['complaints', 'notifications', 'audit_log']){
    const r = await currentServer.fetch(`https://fake.supabase.co/rest/v1/${t}?select=*`, { method: 'GET', headers: anon });
    assert.equal(r.status, 401, 'anon cannot read ' + t);
  }
  const p1c = await getAs('passenger@barq.jo', 'complaints');
  assert.deepEqual(p1c.json.map(c => c.app_id), ['cmp1'], 'a passenger reads only his own complaints');
  const p2c = await getAs('pass2@barq.jo', 'complaints');
  assert.deepEqual(p2c.json, [], 'the other passenger sees no complaints');
  const d4n = await getAs('driver4@barq.jo', 'notifications');
  assert.deepEqual(d4n.json.map(n => n.app_id), ['n101'], 'driver4 reads only his own notification');
  const p1n = await getAs('passenger@barq.jo', 'notifications');
  assert.deepEqual(p1n.json, [], 'a passenger with no notifications sees none');
  const staffB = await getAs('staff@barq.jo', 'bookings');
  assert.equal(staffB.json.length, 3, 'staff reads all bookings');
  const staffP = await getAs('staff@barq.jo', 'parcels');
  assert.equal(staffP.json.length, 2, 'staff reads all parcels');
  const staffC = await getAs('staff@barq.jo', 'commissions');
  assert.equal(staffC.json.length, 2, 'staff reads all commissions');
  const staffPay = await getAs('staff@barq.jo', 'payments');
  assert.equal(staffPay.json.length, 3, 'staff reads all payments');
  const staffCmp = await getAs('staff@barq.jo', 'complaints');
  assert.equal(staffCmp.json.length, 1, 'staff reads the complaints queue');
  const staffCodes = await getAs('staff@barq.jo', 'parcel_codes');
  assert.deepEqual(staffCodes.json, [], 'staff still cannot read parcel_codes');
  const staffAuditRest = await getAs('staff@barq.jo', 'audit_log');
  assert.deepEqual(staffAuditRest.json, [], 'staff sees an empty audit_log via REST (admin-SELECT-only)');
  // admin_list_audit: admin sees rows, everyone else gets an EMPTY set (not an error).
  const sub = await rpcAs('passenger@barq.jo', 'submit_complaint', { p_text: 'شكوى للتدقيق', p_category: null, p_urgent: false, p_ref_type: null, p_ref_id: null });
  assert.equal(sub.status, 200, 'a complaint submits (creating an audit row)');
  const admAudit = await rpcAs('admin@barq.jo', 'admin_list_audit', { p_limit: 50, p_offset: 0, p_entity: null });
  assert.equal(admAudit.status, 200, 'the admin audit read answers');
  assert.ok(admAudit.json.length >= 1, 'the admin sees audit rows');
  assert.ok(admAudit.json.some(r => r.entity === 'complaint'), 'the complaint audit row is listed');
  const staffAudit = await rpcAs('staff@barq.jo', 'admin_list_audit', { p_limit: 50, p_offset: 0, p_entity: null });
  assert.deepEqual(staffAudit.json, [], 'staff gets an empty set from admin_list_audit');
  const passAudit = await rpcAs('passenger@barq.jo', 'admin_list_audit', { p_limit: 50, p_offset: 0, p_entity: null });
  assert.deepEqual(passAudit.json, [], 'a passenger gets an empty set from admin_list_audit');
  const filtered = await rpcAs('admin@barq.jo', 'admin_list_audit', { p_limit: 50, p_offset: 0, p_entity: 'trip' });
  assert.deepEqual(filtered.json, [], 'the entity filter returns nothing when no trip audit rows exist');
  // Direct writes are refused for everyone (RPCs only).
  const drv = currentServer.storedSession('driver@barq.jo', true, false);
  const dH = { apikey: 'anon-test', Authorization: 'Bearer ' + drv.access_token, 'Content-Type': 'application/json' };
  const w1 = await currentServer.fetch('https://fake.supabase.co/rest/v1/complaints',
    { method: 'POST', headers: dH, body: JSON.stringify({ text: 'x', status: 'open' }) });
  assert.equal(w1.status, 403, 'a direct complaint insert is refused');
  const w2 = await currentServer.fetch('https://fake.supabase.co/rest/v1/notifications?id=eq.846768c4-aa24-5db6-8c4c-373366f2e09b',
    { method: 'PATCH', headers: dH, body: JSON.stringify({ read: true }) });
  assert.equal(w2.status, 403, 'a direct notification PATCH is refused');
  const w3 = await currentServer.fetch('https://fake.supabase.co/rest/v1/payments',
    { method: 'POST', headers: dH, body: JSON.stringify({ kind: 'dues', amount: 99, status: 'confirmed' }) });
  assert.equal(w3.status, 403, 'a direct payment insert is refused');
  const w4 = await currentServer.fetch('https://fake.supabase.co/rest/v1/audit_log',
    { method: 'POST', headers: dH, body: JSON.stringify({ action: 'forged', entity: 'trip' }) });
  assert.equal(w4.status, 403, 'a direct audit insert is refused (append-only)');
  // A driver cannot cancel another passenger’s booking, even through the RPC.
  const other = await rpcAs('driver2@barq.jo', 'cancel_booking', { p_booking: 'b3' });
  assert.equal(other.status, 400, 'cancelling another passenger’s booking is refused');
  assert.equal(s4.booking('b3').status, 'accepted', 'the booking is untouched');
});

test('R10: source pins — footer 37, sw barq-v37, config Stage 5 text, the 12 app-called Stage 5 RPC sites, no direct REST writes to complaints/notifications/audit_log/commissions/payments, privacy + terms screens exist in the account menu with the «بانتظار قرار المالك — مسودة» placeholder marker and NO licensing/registration claim in their text', () => {
  const src = fs.readFileSync(path.join(root, 'js', 'app.js'), 'utf8');
  assert.ok(fs.readFileSync(path.join(root, 'sw.js'), 'utf8').includes('barq-v37'), 'service-worker cache is barq-v37');
  assert.ok(fs.readFileSync(path.join(root, 'index.html'), 'utf8').includes('الإصدار 37'), 'the footer shows الإصدار 37');
  assert.ok(fs.readFileSync(path.join(root, 'js', 'config.js'), 'utf8').includes('FOUNDATION STAGE 5 (v37'), 'config carries the Stage 5 paragraph');
  assert.ok(src.includes('loadComplaints'), 'the complaints loader exists');
  assert.ok(src.includes('loadNotifications'), 'the notifications loader exists');
  assert.ok(src.includes('loadAuditRows'), 'the audit loader exists');
  // The 12 Stage 5 RPCs the app actually calls (11 via tmCall, admin_list_audit via sbRpc).
  for (const fn of ['submit_complaint', 'resolve_complaint', 'mark_notification_read',
    'mark_all_notifications_read', 'cancel_booking', 'rate_booking', 'reject_parcel_suspicious',
    'mark_parcel_in_transit', 'grant_free_month', 'extend_subscription', 'apply_subscription_renewal'])
    assert.ok(src.includes(`tmCall('${fn}'`), 'the ' + fn + ' RPC call site exists');
  assert.ok(src.includes("sbRpc('admin_list_audit'"), 'the admin_list_audit RPC call site exists');
  /* CLASH (reported, not worked around): the task brief asks for all 15 Stage 5
     RPC call sites in app.js, but 3 have none — and the CONTRACT itself explains
     why. list_my_complaints / admin_list_complaints are never called because
     the lists are plain REST/RLS reads (CONTRACT §6: "Reads stay REST/RLS for
     the list views"); reissue_parcel_codes has no in-app channel at all
     (CONTRACT §7 limit 5: the admin passes the reissued codes "out of band").
     These assertions pin that absence so a future rewire shows up here. */
  for (const fn of ['list_my_complaints', 'admin_list_complaints', 'reissue_parcel_codes'])
    assert.ok(!src.includes(fn), fn + ' has NO call site in app.js (contract-consistent: REST lists / out-of-band reissue)');
  for (const t of ['complaints', 'notifications', 'audit_log', 'commissions', 'payments'])
    assert.ok(!src.includes(`sbRest('POST', '${t}`) && !src.includes(`sbRest('PATCH', '${t}`) && !src.includes(`sbRest('DELETE', '${t}`),
      'no direct client write to ' + t);
  // Privacy + Terms: reachable from the account menu, drafts with the owner placeholder.
  assert.ok(src.includes("A.setTab('privacy')") && src.includes("A.setTab('terms')"), 'privacy + terms are reachable from the account menu');
  assert.ok(src.includes('سياسة الخصوصية') && src.includes('الشروط والأحكام'), 'the menu labels exist');
  assert.ok(src.includes("ui.tab==='privacy'") && src.includes('privacyView()'), 'the privacy screen renders');
  assert.ok(src.includes("ui.tab==='terms'") && src.includes('termsView()'), 'the terms screen renders');
  assert.ok(src.includes('بانتظار قرار المالك — مسودة'), 'the owner-placeholder marker exists');
  const legal = src.slice(src.indexOf('function privacyView()'), src.indexOf('/* ================= ADMIN'));
  assert.ok(legal.length > 1000, 'the privacy/terms slice is found');
  assert.ok(legal.includes('legalPlaceholder('), 'the privacy/terms pages use the owner-placeholder blocks');
  assert.ok(legal.includes('legalDraftBanner()'), 'the pages carry the draft banner');
  assert.ok(src.includes('مسودة للمراجعة'), 'the draft banner text exists');
  /* 'مرخصة' alone is too broad a ban: the terms placeholder legitimately asks
     when a licensed payment gateway would be needed ("بوابة دفع مرخصة") — an
     open question, not a claim about BARQ. Ban claims about BARQ itself. */
  for (const claim of ['برق مرخصة', 'شركة مرخصة', 'مسجلة رسمياً', 'شركة مسجلة', 'حاصلة على ترخيص', 'ترخيص ساري'])
    assert.ok(!legal.includes(claim), 'no licensing/registration claim in the privacy/terms text: ' + claim);
  assert.ok(src.includes('ولا تعني أي وضع ترخيص أو تسجيل لبرق'), 'the pages explicitly disclaim any licensing/registration status (banner text lives in legalDraftBanner, before the slice)');
});

test('R11: pre-cutover fallback — a server WITHOUT the Stage 5 endpoints leaves cancel/rate/reject/grant/renew/complaints/notifications working from the blob exactly as v36 did', async () => {
  // bootLoggedIn builds the server itself — pass the flag through it (a manual
  // makeServer here would be discarded by bootLoggedIn, as R4 first showed).
  const h = await bootLoggedIn('passenger@barq.jo', 'pass123', { stage5: false });
  assert.equal(h.SYNC.mode(), 'live', 'sync still goes live without the Stage 5 tables');
  assert.equal(await h.SYNC.loadComplaints(), false, 'complaints load fails cleanly pre-cutover');
  assert.equal(h.SYNC.complaints().loaded, false, 'complaints stay unloaded');
  assert.equal(await h.SYNC.loadNotifications(), false, 'notifications load fails cleanly pre-cutover');
  assert.equal(h.SYNC.notifs().loaded, false, 'notifications stay unloaded');
  assert.equal(stateOf(h.ls).complaints.length, 1, 'the blob still holds only the seed complaint');
  assert.equal(stateOf(h.ls).notifications.length, 0, 'the blob inbox stays blob-only');
  /* NOTE the difference from the v36 stage4:false pattern: tmLoaded() is gated
     on tripsMoney (Stage 4, present here), so the Stage 5 RPCs ARE attempted
     and fall back on 404 — the blob outcome is the same as v36, but the RPC
     attempt happens first. The server tables stay untouched throughout. */
  h.A.cancelBooking('b3');
  await tick(80);
  assert.equal(blobBooking(h.ls, 'b3').status, 'cancelled', 'the blob cancel still lands pre-cutover');
  assert.equal(blobTrip(h.ls, 't1').bookedSeats, 0, 'the blob seat release still lands');
  assert.equal(s4.booking('b3').status, 'accepted', 'the server booking is untouched by the blob cancel');
  assert.equal(s4.trip('t1').seats_taken, 1, 'the server trip is untouched by the blob cancel');
  assert.ok(currentServer.rpcBodies.some(r => r.fn === 'cancel_booking'), 'the cancel RPC was attempted first and fell back on 404');
  h.A.rateBooking('b1', 5);
  await tick(80);
  assert.equal(blobBooking(h.ls, 'b1').rating, 5, 'the blob rating still lands pre-cutover');
  /* The blob seeds ratingCount at 1 when a demo rating already exists
     (app.js migration: "ratingCount seeds at 1 ... so the stored average
     is treated as one rating's worth") — so the blob fallback blends
     (4.8×1+5)/2 = 4.9. The s1 backfill makes the server do the SAME
     (rating_count seeds 1 for rated drivers), so the two paths now
     AGREE — the earlier divergence (server replacing the average from a
     seeded count of 0) is closed by the backfill, before Stage 6. */
  assert.equal(blobUser(h.ls, 'u-driver1').driver.rating, 4.9, 'the blob driver average blends the seeded 4.8 with the new 5');
  assert.equal(blobUser(h.ls, 'u-driver1').driver.ratingCount, 2, 'the blob rating count moves 1 → 2');
  assert.equal(s5.profile('u-driver1').rating, 4.8, 'the server driver rating is untouched');
  assert.equal(s5.profile('u-driver1').rating_count, 1, 'the server rating count stays at its seeded 1');
  // Complaint submit falls back to the blob mirror with no server app id.
  h.A.submitComplaint(formEv({ text: 'شكوى قبل الترحيل' }));
  assert.ok(await waitFor(() => stateOf(h.ls).complaints.length === 2, 3000), 'the blob complaint still lands pre-cutover');
  const mine = stateOf(h.ls).complaints[0];
  assert.equal(mine.text, 'شكوى قبل الترحيل', 'the blob carries the text');
  assert.equal(mine.tableAppId, undefined, 'no server app id pre-cutover');
  assert.equal(currentServer.complaints.length, 1, 'the server complaints table is untouched');
  // Suspicious-reject falls back to the blob too (admin boot on the same server).
  const adm = await bootAs('admin@barq.jo', 'admin123');
  setEl('pr-p2', 'محتوى مريب');
  adm.A.confirmRejectParcel('p2');
  await tick(80);
  assert.equal(blobParcel(adm.ls, 'p2').status, 'rejected_suspicious', 'the blob rejection still lands pre-cutover');
  assert.equal(s4.parcel('p2').status, 'pending', 'the server parcel is untouched by the blob rejection');
  // Renewal: the declaration itself is Stage 4 (present), but the Stage 5 confirm
  // falls back to the blob applyPaidSubscription — the server payment stays pending.
  const drv = await bootAs('driver@barq.jo', 'driver123');
  drv.A.renewSub();
  setEl('dues-amount', '10');
  setEl('dues-ref', 'CLIQ-R11-RENEW');
  drv.A.declareDuesPaid();
  assert.ok(await waitFor(() => currentServer.payments.some(pay => pay.provider_ref === 'CLIQ-R11-RENEW'), 3000), 'the renewal declaration lands (Stage 4)');
  await drv.SYNC.flush();
  const adm2 = await bootAs('admin@barq.jo', 'admin123');
  const blobDec = stateOf(adm2.ls).payments.find(pay => pay.providerRef === 'CLIQ-R11-RENEW');
  assert.ok(blobDec, 'the admin sees the pending renewal declaration');
  await adm2.SYNC.loadIdentity();
  assert.ok(adm2.SYNC.identity().loaded, 'identity loaded for the admin (the fallback dual-write below needs it)');
  adm2.A.confirmCliqPayment(blobDec.id);
  await tick(80);
  assert.equal(blobUser(adm2.ls, 'u-driver1').driver.subscription.end, '2027-02-01', 'the blob subscription still extends pre-cutover');
  // blobDec is a stateOf() snapshot — re-read the blob after the confirm lands.
  assert.equal(stateOf(adm2.ls).payments.find(pay => pay.providerRef === 'CLIQ-R11-RENEW').status, 'confirmed', 'the blob payment still confirms pre-cutover');
  const serverDec = currentServer.payments.find(pay => pay.provider_ref === 'CLIQ-R11-RENEW');
  assert.equal(serverDec.status, 'pending_admin_confirmation', 'the server payment stays pending (the Stage 5 confirm never landed)');
  assert.ok(currentServer.rpcBodies.some(r => r.fn === 'apply_subscription_renewal'), 'the renewal RPC was attempted first and fell back on 404');
  /* The Stage 3 identity dual-write (v35 idUpsertSubscription) still fires from
     the blob fallback and mirrors the new end into the subscriptions table —
     that is pre-existing Stage 3 behaviour, NOT the Stage 5 RPC: the payment
     above stays pending and no renewal ledger/confirm ran server-side. */
  assert.ok(await waitFor(() => s5.sub('u-driver1') && s5.sub('u-driver1').end_date === '2027-02-01', 3000), 'the Stage 3 dual-write mirrors the blob end (the Stage 5 payment itself never confirmed)');
  // Grant falls back to the blob +30-day path (driver2: end 2026-12-20 + 30 days).
  adm2.A.grantFreeMonth('u-driver2');
  await tick(80);
  assert.equal(blobUser(adm2.ls, 'u-driver2').driver.subscription.end, addDays('2026-12-20', 30), 'the blob grant still lands pre-cutover (+30 days, the v36 path)');
  assert.ok(currentServer.rpcBodies.some(r => r.fn === 'grant_free_month'), 'the grant RPC was attempted first and fell back on 404');
  assert.equal(currentServer.payments.filter(pay => pay.kind === 'subscription' && pay.method === 'admin_grant').length, 0, 'no server grant ledger row pre-cutover');
  assert.ok(await waitFor(() => s5.sub('u-driver2') && s5.sub('u-driver2').end_date === addDays('2026-12-20', 30), 3000), 'the Stage 3 dual-write mirrors the blob grant end (no Stage 5 grant ran)');
});

test('R12: seed cross-check — cmp1/n101 UUIDs + fields from CONTRACT.md §5, all 15 RPCs + is_staff in the root SQL, complaints/notifications counts', () => {
  const s8 = fs.readFileSync(path.join(root, 'backend', 'stage5', 'sections', 's8-seed.sql'), 'utf8');
  assert.ok(s8.includes('3055734e-b969-5b5d-8ed5-52f8f87337c1'), 's8 seeds cmp1 with the CONTRACT §5 UUID');
  assert.ok(s8.includes('846768c4-aa24-5db6-8c4c-373366f2e09b'), 's8 seeds n101 with the CONTRACT §5 UUID');
  assert.ok(s8.includes("'cmp1'"), 's8 seeds the cmp1 blob id');
  assert.ok(s8.includes("'n101'"), 's8 seeds the n101 blob id');
  assert.ok(s8.includes('تأخر السائق 10 دقائق عن الموعد (شكوى تجريبية)'), 's8 seeds the cmp1 text');
  assert.ok(s8.includes('2026-12-04T08:00'), 's8 seeds the cmp1 time');
  assert.ok(s8.includes('2026-12-05T09:18'), 's8 seeds the n101 time');
  // The root SQL carries all 15 Stage 5 RPCs + is_staff + the rating counter.
  const rootSql = fs.readFileSync(path.join(root, 'backend', 'stage5', 'stage5-money-misc.sql'), 'utf8');
  for (const fn of ['submit_complaint', 'list_my_complaints', 'admin_list_complaints',
    'resolve_complaint', 'mark_notification_read', 'mark_all_notifications_read',
    'cancel_booking', 'rate_booking', 'reject_parcel_suspicious', 'mark_parcel_in_transit',
    'reissue_parcel_codes', 'grant_free_month', 'extend_subscription',
    'apply_subscription_renewal', 'admin_list_audit'])
    assert.ok(rootSql.includes('function public.' + fn + '('), 'the root SQL defines ' + fn);
  assert.ok(rootSql.includes('function public.is_staff()'), 'the root SQL defines is_staff');
  assert.ok(rootSql.includes('rating_count'), 'the root SQL adds driver_profiles.rating_count');
  assert.ok(rootSql.includes('idx_complaints_app_id') && rootSql.includes('idx_notifications_app_id'), 'the root SQL indexes the app_id columns');
  // The fake's seed matches the same mapping, fields and counts; Stage 4 state is intact.
  currentServer = makeServer(seedRow(4));
  assert.deepEqual([currentServer.trips.length, currentServer.bookings.length, currentServer.parcels.length,
    currentServer.commissions.length, currentServer.payments.length, currentServer.complaints.length,
    currentServer.notifications.length],
    [4, 3, 2, 2, 3, 1, 1], 'the fake seeds 4/3/2/2/3 + 1 complaint + 1 notification');
  const cmp1 = s5.complaint('cmp1');
  assert.equal(cmp1.id, '3055734e-b969-5b5d-8ed5-52f8f87337c1', 'cmp1 has the contract UUID');
  assert.equal(cmp1.user_id, '77777777-7777-7777-7777-777777777777', 'cmp1 belongs to pass1 (table UUID)');
  assert.equal(cmp1.user_name, 'ليان العمري', 'cmp1 carries the complainant name');
  assert.equal(cmp1.text, 'تأخر السائق 10 دقائق عن الموعد (شكوى تجريبية)', 'cmp1 text');
  assert.equal(cmp1.status, 'open', 'cmp1 is open');
  assert.equal(cmp1.urgent, false, 'cmp1 is not urgent');
  assert.equal(cmp1.created_at, '2026-12-04T05:00:00.000Z', 'cmp1 created_at is 2026-12-04 08:00 Asia/Amman in UTC');
  const n101 = s5.notif('n101');
  assert.equal(n101.id, '846768c4-aa24-5db6-8c4c-373366f2e09b', 'n101 has the contract UUID');
  assert.equal(n101.user_id, '66666666-6666-6666-6666-666666666666', 'n101 belongs to driver4 (table UUID)');
  assert.equal(n101.read, false, 'n101 is unread');
  assert.ok(n101.text.includes('اشتراكك الشهري (10 د.أ)'), 'n101 text mentions the 10 JOD subscription');
  assert.equal(n101.created_at, '2026-12-05T06:18:00.000Z', 'n101 created_at is 2026-12-05 09:18 Asia/Amman in UTC');
  assert.ok(currentServer.driverProfiles.filter(p => p.rating != null).every(p => p.rating_count === 1), 'every rated driver seeds rating_count 1 (s1 backfill)');
  assert.ok(currentServer.driverProfiles.filter(p => p.rating == null).every(p => p.rating_count === 0), 'every unrated driver seeds rating_count 0');
  assert.deepEqual(currentServer.refCounters, { C: 2, PAY: 3 }, 'ref counters still C=2, PAY=3 (Stage 5 touches no counter)');
  assert.equal(currentServer.auditLog.length, 0, 'audit_log seeds nothing (the blob auditLog was empty)');
});
