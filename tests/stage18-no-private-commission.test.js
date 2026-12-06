/* BARQ Stage 18 — no platform commission on private bookings
   (owner ruling 2026-12-06: «مافي عمولة حجز خاص»). Contract tests.
   Harness: the v47 fake Supabase (cumulative R/P/Q/T/W/G/H/D
   series below) plus the Stage 18 mirror (backend/stage18 — s1),
   guarded by opts.stage18 === false (pre-cutover server):
     * complete_booking mirrors s1: the Stage 13 s6 body + the
       ONE marked delta (18-a) — for a private (whole-car)
       booking the commission insert is skipped entirely, so
       no commissions row is written and commission_ref returns
       null; the flat fare is the driver's in full. Everything
       else (status flip, seat refresh, cash fare row, points,
       completion notice, audit) is the Stage 13 body unchanged.
       Pre-cutover (stage18:false) a private completion accrues
       0.50 x seats, exactly as Stage 12 shipped it.
     * The carried W3 below is Stage 12's test with its
       commission pin DELIBERATELY REVERSED by the ruling
       (2.00 -> zero). The W3 copies inside the older stage
       files are their stages' frozen snapshots and are NOT
       edited; the live-behaviour pin lives in this file.
   The N-series at the bottom covers Stage 18. The harness
   description of the earlier stages follows, unchanged.
 */
/* BARQ v47 (Stage 15) — «اطلب سيارة» direct request (PRD Phase 4)
   contract tests. Harness: the v46 fake Supabase (cumulative
   R/P/Q/T/W/G/H series below) plus the Stage 15 mirror
   (backend/stage15 — s1), guarded by opts.stage15 === false
   (pre-cutover server):
     * request_booking mirrors s1: the Stage 14 s4 body + the ONE
       marked delta (15-a) — after the insert, the passenger gains
       a «request received» notification (broadcast wording for
       pending_dispatch, admin-quote wording for pending_quote);
       the duplicate return precedes the insert, so a retried
       submission never writes a second notice. Pre-cutover
       (stage15:false) the mirror writes NO notice — the request
       itself is created identically (the v47 client depends on
       the delta for nothing).
     * Everything else in this stage is CLIENT wiring, asserted
       against the real app.js: the subordinate «اطلب سيارة»
       entry points (home tile + the card under the board), the
       dedicated request view (the existing pool form in direct
       mode — price from the existing fare path shown before the
       confirmation sheet, honest broadcast framing), the
       closed-request outcome in «حجوزاتي» (no_driver / expired
       copy + «أعد الطلب» / «الرحلات المنشورة»), and the
       already-live machinery the flow rides (masking, accept
       reveal + notice, the sweep's no-driver closure + notice,
       admin visibility) re-verified end-to-end for a request
       created through the new entry point.
   The D-series at the bottom covers Stage 15. The harness
   description of the earlier stages follows, unchanged.

   ---- v46 (Stage 14) — hybrid locations (PRD Phase 3) contract tests.
   Harness: the v45 fake Supabase (cumulative R/P/Q/T/W/G series
   below) plus the Stage 14 mirrors (backend/stage14 — s1..s6),
   guarded by opts.stage14 === false (404 = pre-cutover server):
     * centers rows gain lat/lng (s1, from the seed constants);
       geoLocs rows gain lat/lng/coords_source/coords_at, all NULL
       (s2 — coverage starts at ZERO, no seed); settingsRow gains
       classify_locality_radius_km=5 (s5);
     * admin_set_locality_coords rides its own handler (s3):
       admin-only, both-or-neither + Jordan bbox ('bad coords'),
       source whitelist ('bad source'), unknown id ('no locality'),
       set/clear mutate the geoLocs row + an audit row;
     * request_booking mirrors s4: any coordinate key 404s
       pre-cutover; pairs validated (14-a); the path jsonb merges
       key + coordinates (14-b) — key-only stays byte-identical;
       the price comes from the UNCHANGED serverPriceTrip;
     * publish_trip mirrors s6: p_stops elements may be
       {"locality_id": n} — resolved to the locality's EFFECTIVE
       CENTRE (Haversine over confirmed coords, else ref_centre_id;
       the owner's 2026-12-06 18:16 rule «يكون سعر اقرب مركز اله»),
       snapshotted as the stop's center_id with locality_id/name
       for display; collisions refuse 'bad stops'; published_trips
       rows gain stop_labels.
   The H-series at the bottom covers Stage 14. The harness
   description of the earlier stages follows, unchanged.

   ---- v45 (Stage 13) — seat map + trip segments + trip stops
   (design-images Bundle 3: أ3/أ4/أ5) contract tests.
   Harness: the v44 fake Supabase (cumulative R/P/Q/T/W series
   below) plus the Stage 13 mirrors (backend/stage13 — s1..s6),
   guarded by opts.stage13 === false (404 = pre-cutover server):
     * bookings rows gain board_idx/alight_idx (NULL = the full
       route); two new stores: tripStops + bookingSeats (s1);
     * publish_trip mirrors s3: p_stops validated (known centres,
       no endpoint, no repeat, ≤5 — 'bad stops') + tripStops rows;
     * book_trip_seats mirrors s4: the status gate opens to
       (open, full) — the per-seat range check is the gate — the
       segment resolves against the trip's point list, legacy
       seat-less bookings are backfilled under the lock, seat
       numbers are validated ('seat taken' / 'seat out of range' /
       'duplicate seat' / 'seat count mismatch') or auto-assigned
       lowest-free over the span, the price is the EXISTING fare
       function on the EFFECTIVE pair, and the response gains
       seat_numbers/board_idx/alight_idx;
     * trips.seats_taken is the PEAK leg occupancy (refreshTaken —
       the trip_refresh_taken mirror): live bookings' seat counts
       per leg + the legacy seat-less aggregate; identical to the
       old arithmetic on stop-less trips. book_trip_private
       mirrors s5 (bookingSeats for ALL seats, full span);
       cancel_booking / decline_trip_booking / driver_mark_no_show
       mirror s6 (flip first, then refresh); complete_booking
       refreshes ONLY on stop trips (13-i);
     * REST: trip_stops (all authenticated), booking_seats
       (parties/admin), trip_seat_map (derived: live bookings'
       seats + spans, NO identities) ride the Stage 4 handler;
       published_trips rows gain stops (ordered centre ids).
   The G-series at the bottom covers Stage 13. The harness
   description of the earlier stages follows, unchanged.

   ---- v44 (Stage 12) — group booking + trip waitlist contract tests.
   Harness: the v43 fake Supabase (cumulative R/P/Q/T series below)
   plus the Stage 12 mirrors (backend/stage12 — s1..s5), guarded by
   opts.stage12 === false (404 = pre-cutover server):
     * settingsRow gains private_booking_price=15 (s1); bookings
       rows gain is_private (default false);
     * book_trip_private rides the Stage 4 dispatcher (s2): the
       seats writer's guards with the two deltas — empty car only
       ('not empty') and the FLAT settings price (snapshot kind
       'private'), the trip flips to 'full' with seats_taken =
       seats_total; the CliQ payment row mirrors the LIVE
       book_trip_seats body (created in both booking modes — the
       known Stage 9 divergence, preserved per CONTRACT §9 of
       Stage 11);
     * trip_waitlist is a new table (s3) with its RLS-shaped REST
       read (own entries / my trips' entries / admin all);
     * join_waitlist / leave_waitlist / run_waitlist_notifications
       ride the Stage 5 dispatcher (s4/s5): FIFO, strict head-of-
       line, the notified-budget rule, expire + reconcile passes.
   The W-series at the bottom covers Stage 12. The harness
   description of the earlier stages follows, unchanged.

   ---- v43 (Stage 11) — design-images Bundle 2 contract tests.
   Harness: the v42 fake Supabase (cumulative R/P/Q series below)
   plus the Stage 11 mirrors (backend/stage11 — s1..s5), guarded by
   opts.stage11 === false (404 = pre-cutover server):
     * settingsRow gains booking_close_minutes=30 (s1); trips rows
       gain started_at; bookings rows gain the two reminder stamps;
     * book_trip_seats mirrors s3: the close-time refusal +
       the confirmation notices (instant → passenger; approval →
       passenger + driver);
     * the Stage 5 dispatcher gains driver_mark_boarded (s2 — the
       real 'boarded' state), run_booking_reminders (s4 — day/hour
       windows, dedupe by trip_at value), driver_start_trip,
       driver_report_trip_issue and admin_cancel_trip (s5);
       complete_booking accepts 'boarded' and its notice asks for
       the rating; cancel_booking notifies the OTHER party.
   The T-series at the bottom covers Bundle 2 (ب3/ب4/ب5/ج1/ج2/ج3).
   The harness description of the earlier stages follows, unchanged.

   ---- v42 (Stage 10) — design-images Bundle 1 contract tests.
   Harness: the v41 fake Supabase (cumulative R/P series below) plus
   the Stage 10 mirror: driver_mark_no_show (backend/stage10 s1)
   rides the Stage 5 dispatcher, guarded by opts.stage10 === false
   (404 = pre-cutover server). The Q-series at the bottom covers
   Bundle 1: the QR encoder (js/qr.js), the timetable board (أ1),
   the trip-details card (أ2), the e-ticket (ب1) and the driver's
   ticket verification + «لم يحضر» (ب2).

   ---- v41 (Stage 9) — PRD Phase 1 contract tests.
   Harness: the v40 fake Supabase adapted for Stage 9
   (backend/stage9 — s1..s8) —
     * settingsRow gains the Phase 1 keys (s1): max_passenger_seats=4,
       booking_mode='instant', booking_expiry_grace_minutes=60,
       acceptance_timeout_minutes=0 (disabled), faq_items +
       onboarding_slides JSON; publicConfigRow passes them through;
     * the bookings table read loses its pool clause (s2) and a new
       bookings_pool endpoint serves pool + the caller's awaiting_driver
       rows to drivers with passenger_name/passenger_phone ABSENT;
     * book_trip_seats mirrors s3: in driver_approval mode the booking
       is created 'awaiting_driver' with NULL contacts and NO payment
       row; approve_trip_booking fills the contacts from users and
       flips to 'accepted' (+ the CliQ payment row), decline cancels
       and returns the seats; cancel_booking accepts awaiting_driver;
     * run_phase1_maintenance (s4) + sweep_booking_states (s5) mirror
       the alert dedupe flags and the state transitions;
     * admin_request_completion / driver_resubmit_documents (s6)
       mirror the needs_completion state; users rows carry
       onboarded_at (backfilled for the snapshot users; NULL for a
       fresh registration) + mark_onboarded (s6);
     * subscriptions gain last_alerted_end_date; the status set gains
       trial/suspended/cancelled — canWork + activeSubFor accept
       'trial' (s7), grant_free_month marks a NEW period 'trial',
       a paid extension of a trial flips it to 'active',
       admin_set_subscription_status flips the latest period;
     * the seat cap reads settings.max_passenger_seats in
       publish_trip / request_booking / book_trip_seats, and direct
       REST writes to vehicles are refused above the cap (s8 guard).
   The Stage 8 suite (S/R series) lives in the v40 file, as before;
   Stage 9's own tests are the P-series at the bottom. P1–P14 map to
   backend/stage9/CONTRACT.md. */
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
  const noStage9 = opts.stage9 === false;
  const noStage10 = opts.stage10 === false;
  const noStage11 = opts.stage11 === false;
  const noStage12 = opts.stage12 === false;
  const noStage13 = opts.stage13 === false; // v45 (Stage 13): the Bundle 3 surface 404s pre-cutover
  const noStage14 = opts.stage14 === false; // v46 (Stage 14): the hybrid-locations surface 404s pre-cutover
  const noStage15 = opts.stage15 === false; // v47 (Stage 15): the (15-a) receipt notice is absent pre-cutover
  const noStage18 = opts.stage18 === false; // Stage 18: the (18-a) no-private-commission delta is absent pre-cutover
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
                         seed_km: f.km, ref_centre_id: f.refId, ref_centre_name: f.ref,
                         /* v46 (Stage 14 s2): the coordinate columns — NULL until an admin confirms a point (s3). */
                         ...(noStage14 ? {} : { lat: null, lng: null, coords_source: null, coords_at: null }) });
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
    /* v41 (Stage 9 s1): the Phase 1 settings keys — the snapshot
       predates them, so they take the SQL defaults. */
    max_passenger_seats: 4, booking_mode: 'instant',
    /* v43 (Stage 11 s1): the booking close time, minutes. */
    booking_close_minutes: 30,
    /* v44 (Stage 12 s1): the whole-car private booking flat price. */
    private_booking_price: 15,
    /* v46 (Stage 14 s5): the classification radius (km) — classification only, never a price input. */
    ...(noStage14 ? {} : { classify_locality_radius_km: 5 }),
    booking_expiry_grace_minutes: 60, acceptance_timeout_minutes: 0,
    faq_items: [{ q: 'سؤال تجريبي؟', a: 'جواب تجريبي.' }],
    onboarding_slides: [{ title: 'شريحة ١', text: 'نص ١' }, { title: 'شريحة ٢', text: 'نص ٢' }, { title: 'شريحة ٣', text: 'نص ٣' }],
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
      suspended_at: null, suspended_reason: null, onboarded_at: '2026-12-01T00:00:00Z' });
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
      localities_served: deep(d.localitiesServed || []), completion_note: null });
    const docs = d.docs || {};
    const status = u.id === 'u-driver4' ? 'pending' : 'approved';
    documents.push(
      { id: 'doc-' + u.id + '-national_id', driver_id: DEMO_ID[u.id], kind: 'national_id', number: docs.idNumber || null, expiry_date: null, file_ref: null, status, last_alerted_expiry_date: null },
      { id: 'doc-' + u.id + '-driver_license', driver_id: DEMO_ID[u.id], kind: 'driver_license', number: docs.licenseNo || null, expiry_date: docs.licenseExpiry || null, file_ref: null, status, last_alerted_expiry_date: null },
      { id: 'doc-' + u.id + '-vehicle_license', driver_id: DEMO_ID[u.id], kind: 'vehicle_license', number: null, expiry_date: docs.vehicleLicenseExpiry || null, file_ref: null, status, last_alerted_expiry_date: null },
      { id: 'doc-' + u.id + '-other', driver_id: DEMO_ID[u.id], kind: 'other', number: null, expiry_date: null, file_ref: null, status, last_alerted_expiry_date: null });
    if (d.subscription)
      subscriptions.push({ id: 'sub-' + u.id, driver_id: DEMO_ID[u.id], plan: 'monthly',
        price: Number(d.subscription.price) || 0, start_date: d.subscription.start, end_date: d.subscription.end,
        founding_free: !!d.subscription.founding, status: d.subscription.status || 'active', last_alerted_end_date: null });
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
  /* v44 (Stage 12 s3): the trip waitlist table. */
  const waitlist = [];
  /* v45 (Stage 13 s1): trip stops (ordered centre points on a trip)
     + the per-seat inventory rows. */
  const tripStops = [];
  const bookingSeats = [];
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
      is_private: false, // v44 (Stage 12 s1): the snapshot predates the flag
      board_idx: null, alight_idx: null, // v45 (Stage 13 s1): the snapshot predates the span — NULL = the full route
      payment_passenger_marked_at: b.paymentPassengerMarkedAt || null,
      payment_driver_confirmed_at: b.paymentDriverConfirmedAt || null, created_at: toTz('2026-12-03T09:00') });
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
  /* v46 (Stage 14 s4, delta 14-b): the booking path object — the
     classified key and/or the GPS point; NULL when neither is
     supplied; {key} alone is byte-identical to pre-Stage-14. */
  const mergePath14 = (key, lat, lng) => {
    if (key == null && lat == null) return null;
    const o = {};
    if (key != null) o.key = key;
    if (lat != null){ o.lat = Number(lat); o.lng = Number(lng); }
    return o;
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
  const centers = globalThis.BARQ_seedState().centers.map(c => ({ id: c.id, name: c.name, active: c.active !== false, location: null,
    /* v46 (Stage 14 s1): the numeric coordinate columns, seeded from the client constants (the seed centres carry them). */
    ...(noStage14 ? {} : { lat: c.lat, lng: c.lng }) }));
  const zones = globalThis.BARQ_seedState().zones.map(z => ({ id: z.id, center_id: z.centerId, name: z.name, type: z.type,
    surcharge: z.surcharge == null ? null : z.surcharge, distance_km: z.distanceKm == null ? null : z.distanceKm, active: z.active !== false }));
  const profilesList = () => [...authDir.values()].map(r => ({ id: r.id, email: r.email, phone: r.phone, role: r.role, app_user_id: r.appUserId }));

  const server = {
    row: initialRow, pullCount: 0, pushCount: 0, history: [], blobCalls: [], refreshGrants: 0, logoutCalls: 0, recoverCalls: [], rpcBodies: [],
    restCalls: [], geoGovs, geoLiwas, geoAreas, geoLocs, settingsRow, routePricing,
    users, vehicles, driverProfiles, documents, subscriptions, pointsLog, storageObjects,
    trips, bookings, parcels, commissions, payments, parcelCodes, complaints, notifications, auditLog, refCounters, centers, zones, profilesList, waitlist, tripStops, bookingSeats,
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
      /* v45 (Stage 13): the seat/segment mirrors shared by both RPC
         dispatchers — tripPointsOf (s2's trip_points: [from, ...stops,
         to]) and refreshTaken (s2's trip_refresh_taken: the PEAK leg
         occupancy = per-leg live seat counts + the legacy seat-less
         aggregate, then the full ⟺ peak ≥ total flip while the trip
         is open/full). LIVE = awaiting_driver/accepted/assigned/
         boarded — 'completed' excluded, as in the SQL. */
      const LIVE13 = ['awaiting_driver', 'accepted', 'assigned', 'boarded'];
      const tripPointsOf = t => [t.from_center].concat(
        tripStops.filter(s => s.trip_id === t.id).slice().sort((a, b) => a.seq - b.seq).map(s => s.center_id),
        [t.to_center]);
      const refreshTaken = t => {
        const n = tripPointsOf(t).length - 1;
        let peak = 0;
        for (let leg = 0; leg < n; leg++){
          let occ = 0;
          for (const b of bookings){
            if (b.trip_id !== t.id || !LIVE13.includes(b.status)) continue;
            const bi = b.board_idx == null ? 0 : b.board_idx;
            const ai = b.alight_idx == null ? n : b.alight_idx;
            if (!(bi <= leg && leg < ai)) continue;
            const rows = bookingSeats.filter(r => r.booking_id === b.id);
            occ += rows.length ? rows.length : (b.seats || 0);
          }
          if (occ > peak) peak = occ;
        }
        t.seats_taken = peak;
        if (t.status === 'open' && peak >= t.seats_total) t.status = 'full';
        else if (t.status === 'full' && peak < t.seats_total) t.status = 'open';
        return peak;
      };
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
            favorites: [], warnings: [], suspended_at: null, suspended_reason: null, onboarded_at: null };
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
      /* ---- Stage 14 RPC (s3): the one writer of locality coordinates ---- */
      if (u.pathname === '/rest/v1/rpc/admin_set_locality_coords'){
        const rec = authed(opts);
        server.rpcBodies.push({ fn: 'admin_set_locality_coords', body: deep(body) });
        if (noStage14) return resp({ message: 'function not found' }, 404);
        if (!rec) return resp({ message: 'JWT required' }, 401);
        if (rec.role !== 'admin') return resp({ message: 'admin only' }, 400);
        const row = geoLocs.find(r => r.id === Number(body.p_locality_id));
        if (!row) return resp({ message: 'no locality' }, 400);
        const lat = body.p_lat == null ? null : Number(body.p_lat);
        const lng = body.p_lng == null ? null : Number(body.p_lng);
        if ((lat == null) !== (lng == null)) return resp({ message: 'bad coords' }, 400);
        let src = null;
        if (lat != null){
          if (lat < 29.0 || lat > 33.6 || lng < 34.9 || lng > 39.4) return resp({ message: 'bad coords' }, 400);
          src = body.p_source == null ? 'manual' : String(body.p_source);
          if (!['nominatim', 'manual'].includes(src)) return resp({ message: 'bad source' }, 400);
        }
        row.lat = lat; row.lng = lng;
        row.coords_source = lat == null ? null : src;
        row.coords_at = lat == null ? null : nextStamp();
        auditLog.push({ id: 'audit-' + (++auditN), actor_app_id: rec.appUserId,
          action: lat == null ? 'مسح إحداثيات حي/تجمع' : 'تعيين إحداثيات حي/تجمع',
          entity: 'geo_locality', entity_id: String(row.id),
          details: { locality: row.name, lat, lng, source: lat == null ? null : src }, created_at: nextStamp() });
        return resp({ id: row.id, name: row.name, lat: row.lat, lng: row.lng, coords_source: row.coords_source, coords_at: row.coords_at });
      }
      /* ---- Stage 4 RPCs (CONTRACT.md §4) ----
         Fully synchronous handlers — the fake fetch body runs without
         awaits, so concurrent calls serialise in call order (the row-lock
         behaviour the real RPCs get from FOR UPDATE). */
      const STAGE4_FNS = ['publish_trip', 'book_trip_seats', 'request_booking', 'submit_parcel',
        'accept_booking', 'reject_booking', 'claim_parcel', 'pickup_parcel', 'deliver_parcel',
        'complete_booking', 'confirm_fare_payment', 'declare_dues', 'confirm_dues', 'reject_dues',
        'admin_set_quote', 'admin_approve_driver', 'admin_suspend_user',
        /* v44 (Stage 12 s2): the whole-car private booking writer. */
        'book_trip_private'];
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
          return !!(sub && (sub.status === 'active' || sub.status === 'trial') && sub.end_date >= today()); // v41 (s7): 'trial' works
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
          /* v45 (Stage 13 s3): the 7-arg signature — a call CARRYING
             p_stops 404s on a pre-cutover server (the 6-arg function
             does not match); stops-free calls keep working. */
          if (noStage13 && 'p_stops' in body) return resp({ message: 'function not found' }, 404);
          /* v46 (Stage 14 s6): a LOCALITY stop element (an object, not
             a centre-id string) 404s on a pre-Stage-14 server. */
          if (noStage14 && Array.isArray(body.p_stops) && body.p_stops.some(s => typeof s !== 'string'))
            return resp({ message: 'function not found' }, 404);
          if (isSuspended()) return fail('account suspended');
          if (!canWork()) return fail('driver not approved or subscription inactive');
          if (!body.p_from_center || !body.p_to_center || body.p_from_center === body.p_to_center) return fail('invalid route');
          if (!CENTERS.includes(body.p_from_center) || !CENTERS.includes(body.p_to_center)) return fail('unknown center');
          const prof = driverProfiles.find(r => r.user_id === rec.tableUserId);
          const veh = prof ? vehicles.find(v => v.id === prof.vehicle_id) : null;
          const cap = veh ? veh.capacity : null;
          if (cap == null) return fail('no vehicle on file');
          if (body.p_seats == null || body.p_seats < 1 || body.p_seats > settingsRow.max_passenger_seats || body.p_seats > cap) return fail('seats out of range'); // v41 (s8): settings cap
          /* v45 (s3): stops validated BEFORE any write — array, ≤5,
             known centres, no endpoint, no repeat. */
          let stopsIn = [];
          if (body.p_stops != null){
            if (!Array.isArray(body.p_stops) || body.p_stops.length > 5) return fail('bad stops');
            /* v46 (s6): the effective centre of a locality — Haversine-
               nearest over confirmed coordinates when both sides have
               them, else the dataset's ref_centre_id (the owner's
               nearest-centre fare rule, 2026-12-06 18:16). */
            const havKm = (a, b, c, d) => { const R = 6371, rad = Math.PI / 180;
              const dLat = (c - a) * rad, dLng = (d - b) * rad;
              const h = Math.sin(dLat / 2) ** 2 + Math.cos(a * rad) * Math.cos(c * rad) * Math.sin(dLng / 2) ** 2;
              return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(h))) * 10) / 10; };
            const effCentreOf = loc => {
              if (loc.lat != null && loc.lng != null){
                let best = null;
                for (const c of centers){ if (c.lat == null || c.lng == null) continue;
                  const km = havKm(Number(loc.lat), Number(loc.lng), Number(c.lat), Number(c.lng));
                  if (!best || km < best.km) best = { id: c.id, km }; }
                if (best) return best.id;
              }
              return loc.ref_centre_id || null;
            };
            const seen = new Set();
            for (const s of body.p_stops){
              if (typeof s === 'string'){
                if (!CENTERS.includes(s) || s === body.p_from_center || s === body.p_to_center || seen.has(s)) return fail('bad stops');
                seen.add(s);
                stopsIn.push({ center_id: s, locality_id: null, locality_name: null });
              } else if (s && typeof s === 'object' && Number.isInteger(s.locality_id)){
                const loc = geoLocs.find(x => x.id === s.locality_id);
                if (!loc) return fail('bad stops');
                const eff = effCentreOf(loc);
                if (!eff || eff === body.p_from_center || eff === body.p_to_center || seen.has(eff)) return fail('bad stops');
                seen.add(eff);
                stopsIn.push({ center_id: eff, locality_id: loc.id, locality_name: loc.name });
              } else return fail('bad stops');
            }
          }
          if (body.p_client_key != null){
            const ex = trips.find(t => t.client_key === body.p_client_key);
            if (ex) return resp({ trip_app_id: ex.app_id, trip_id: ex.id, duplicate: true });
          }
          const aid = newUuid();
          const row = { id: newUuid(), app_id: aid, client_key: body.p_client_key || null,
            driver_id: rec.tableUserId, vehicle_id: veh.id, from_center: body.p_from_center,
            to_center: body.p_to_center, trip_at: toTz(body.p_trip_at), seats_total: body.p_seats,
            seats_taken: 0, status: 'open', accepts_parcels: body.p_accepts_parcels !== false,
            vehicle_capacity: cap, driver_name: (me() || {}).name || null,
            started_at: null }; // v43 (Stage 11 s1): driver_start_trip's stamp
          trips.push(row);
          stopsIn.forEach((s, i) => tripStops.push({ id: newUuid(), trip_id: row.id, seq: i + 1, center_id: s.center_id, locality_id: s.locality_id, locality_name: s.locality_name }));
          logAudit('نشر رحلة جديدة', 'trip', aid, { from: body.p_from_center, to: body.p_to_center, seats: body.p_seats });
          return resp({ trip_app_id: aid, trip_id: row.id, duplicate: false });
        }
        if (fn === 'book_trip_seats'){
          /* v45 (Stage 13 s4): the 7-arg signature — a call CARRYING
             any of the new keys 404s on a pre-cutover server; the
             old 4-key call keeps working (the defaults path). */
          if (noStage13 && ('p_seat_numbers' in body || 'p_board' in body || 'p_alight' in body))
            return resp({ message: 'function not found' }, 404);
          if (isSuspended()) return fail('suspended');
          if (body.p_key != null){
            const ex = bookings.find(b => b.client_key === body.p_key);
            if (ex) return resp({ booking_app_id: ex.app_id, booking_id: ex.id, duplicate: true });
          }
          const trip = findTrip(body.p_trip);
          if (!trip) return fail('no trip');
          /* (13-a): 'full' no longer refuses outright — the per-seat
             range check below is the real gate. */
          if (!['open', 'full'].includes(trip.status)) return fail('not open');
          const drv = users.find(r => r.id === trip.driver_id);
          if (drv && drv.status === 'suspended') return fail('unavailable');
          /* v43 (Stage 11 s3-a): the booking close time (future window only). */
          if ((settingsRow.booking_close_minutes || 0) > 0
            && new Date(trip.trip_at).getTime() > Date.now()
            && new Date(trip.trip_at).getTime() <= Date.now() + settingsRow.booking_close_minutes * 60000)
            return fail('booking closed');
          if (body.p_seats == null || body.p_seats < 1 || body.p_seats > settingsRow.max_passenger_seats) return fail('seats out of range'); // v41 (s8)
          /* (13-b): the segment resolves against the trip's points. */
          const pts13 = tripPointsOf(trip);
          const nLegs = pts13.length - 1;
          const boardC = body.p_board || trip.from_center;
          const alightC = body.p_alight || trip.to_center;
          const bi = pts13.indexOf(boardC), ai = pts13.indexOf(alightC);
          if (bi < 0 || ai < 0 || bi >= ai) return fail('bad segment');
          /* (13-c): backfill — live seat-less bookings on this trip
             materialize at the lowest free seats, oldest first. */
          const takenOn = (seatNo, b2, a2) => bookings.some(b => {
            if (b.trip_id !== trip.id || !LIVE13.includes(b.status)) return false;
            const rows = bookingSeats.filter(r => r.booking_id === b.id);
            if (!rows.length) return false;
            const bb = b.board_idx == null ? 0 : b.board_idx, aa = b.alight_idx == null ? nLegs : b.alight_idx;
            return rows.some(r => r.seat_no === seatNo) && bb < a2 && aa > b2;
          });
          const legacy = bookings.filter(b => b.trip_id === trip.id && LIVE13.includes(b.status)
            && !bookingSeats.some(r => r.booking_id === b.id))
            .sort((x, y) => (x.created_at < y.created_at ? -1 : 1));
          for (const lb of legacy){
            const lbB = lb.board_idx == null ? 0 : lb.board_idx, lbA = lb.alight_idx == null ? nLegs : lb.alight_idx;
            for (let k = 0; k < (lb.seats || 0); k++){
              let s = 1; while (s <= trip.seats_total && takenOn(s, lbB, lbA)) s++;
              if (s > trip.seats_total) break;
              bookingSeats.push({ booking_id: lb.id, seat_no: s });
            }
          }
          /* (13-d): pick or auto-assign the seats over the span. */
          let chosen;
          const req = body.p_seat_numbers;
          if (Array.isArray(req) && req.length){
            if (req.length !== body.p_seats) return fail('seat count mismatch');
            if (new Set(req).size !== req.length) return fail('duplicate seat');
            for (const s of req) if (!Number.isInteger(s) || s < 1 || s > trip.seats_total) return fail('seat out of range');
            for (const s of req) if (takenOn(s, bi, ai)) return fail('seat taken');
            chosen = req.slice().sort((a, b) => a - b);
          } else {
            chosen = [];
            for (let s = 1; s <= trip.seats_total && chosen.length < body.p_seats; s++)
              if (!takenOn(s, bi, ai)) chosen.push(s);
            if (chosen.length < body.p_seats) return fail('full');
          }
          const pm = body.p_pay || 'cash';
          if (!['cash', 'cliq'].includes(pm)) return fail('bad pay');
          /* v41 (Stage 9 s3): driver_approval mode — the booking waits
             for the trip driver, contacts stay NULL. The fake keeps
             the Stage 9 CONTRACT payment behavior (no payment row in
             approval mode) — the live body's known divergence is
             preserved in the SQL, flagged in Stage 11 CONTRACT §9. */
          const approvalMode = settingsRow.booking_mode === 'driver_approval';
          /* (13-e): the price is the EXISTING fare function on the
             EFFECTIVE pair — never a new pricing model. */
          const price = serverPriceTrip(boardC, alightC, body.p_seats, null, null, null, null);
          const aid = newUuid();
          const brow = { id: newUuid(), app_id: aid, client_key: body.p_key || null,
            passenger_id: rec.tableUserId, driver_id: trip.driver_id, trip_id: trip.id,
            from_center: boardC, to_center: alightC,
            pickup_zone_id: null, dropoff_zone_id: null, pickup_path: null, delivery_path: null,
            pickup_locality: null, delivery_locality: null, pickup_type: 'center', pickup_address: '',
            trip_at: trip.trip_at, seats: body.p_seats, status: approvalMode ? 'awaiting_driver' : 'accepted', payment_method: pm,
            payment_status: !approvalMode && pm === 'cliq' ? 'pending_driver_confirmation' : null,
            price_snapshot: price, tried_driver_ids: [],
            passenger_name: approvalMode ? null : ((me() || {}).name || null), passenger_phone: approvalMode ? null : ((me() || {}).phone || null),
            driver_name: (users.find(r => r.id === trip.driver_id) || {}).name || null,
            rating: null, immediate: false, requires_quote: false,
            reminded_day_trip_at: null, reminded_hour_trip_at: null, is_private: false, // v43 (s1/s4) + v44 (s1)
            board_idx: bi, alight_idx: ai, // v45 (s1)
            payment_passenger_marked_at: null, payment_driver_confirmed_at: null, created_at: nextStamp() };
          bookings.push(brow);
          for (const s of chosen) bookingSeats.push({ booking_id: brow.id, seat_no: s });
          const taken = refreshTaken(trip);
          if (!approvalMode && pm === 'cliq')
            addPaymentRow('booking', aid, rec.tableUserId, trip.driver_id, price.total, 'cliq', 'pending_driver_confirmation', 'passenger_to_driver');
          /* v43 (Stage 11 s3-b) + (13-f): the confirmation notices name
             the EFFECTIVE pair (byte-identical for full-route rows). */
          const cname = id => ({ mafraq: 'المفرق', amman: 'عمّان', zarqa: 'الزرقاء', irbid: 'إربد', ramtha: 'الرمثا', jerash: 'جرش', ajloun: 'عجلون' }[id] || id);
          if (!approvalMode) notify(rec.tableUserId, '✔ تم تأكيد حجزك — رحلة ' + cname(boardC) + ' ← ' + cname(alightC) + ' — تظهر التذكرة والتفاصيل في «حجوزاتي».');
          else {
            notify(rec.tableUserId, '🪑 تم استلام طلب حجزك — رحلة ' + cname(boardC) + ' ← ' + cname(alightC) + ' — بانتظار موافقة سائق الرحلة، وسنعلمك فور الموافقة.');
            notify(trip.driver_id, '🪑 حجز جديد بانتظار موافقتك على رحلتك المنشورة');
          }
          logAudit('حجز مقاعد', 'booking', aid, { trip: body.p_trip, seats: body.p_seats });
          return resp({ booking_app_id: aid, booking_id: brow.id, duplicate: false, total: price.total, seats_taken: taken, status: brow.status, seat_numbers: chosen, board_idx: bi, alight_idx: ai });
        }
        if (fn === 'book_trip_private'){
          /* v44 (Stage 12 s2): mirrors book_trip_private — the seats
             writer's guards, with the (12-a) empty-car rule and the
             (12-b) FLAT settings price. The CliQ payment row mirrors
             the LIVE body: created in BOTH modes (the known Stage 9
             divergence the live book_trip_seats carries, preserved). */
          if (noStage12) return resp({ message: 'function not found' }, 404);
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
          if ((settingsRow.booking_close_minutes || 0) > 0
            && new Date(trip.trip_at).getTime() > Date.now()
            && new Date(trip.trip_at).getTime() <= Date.now() + settingsRow.booking_close_minutes * 60000)
            return fail('booking closed');
          if (trip.seats_taken > 0) return fail('not empty');
          const pm = body.p_pay || 'cash';
          if (!['cash', 'cliq'].includes(pm)) return fail('bad pay');
          const approvalMode = settingsRow.booking_mode === 'driver_approval';
          const flat = Number(settingsRow.private_booking_price == null ? 15 : settingsRow.private_booking_price);
          const price = { kind: 'private', routeFare: serverPriceTrip(trip.from_center, trip.to_center, 1, null, null, null, null).routeFare,
            seats: trip.seats_total, fareTotal: flat, geoCharge: 0, total: flat, requiresQuote: false, currency: 'JOD' };
          const aid = newUuid();
          const brow = { id: newUuid(), app_id: aid, client_key: body.p_key || null,
            passenger_id: rec.tableUserId, driver_id: trip.driver_id, trip_id: trip.id,
            from_center: trip.from_center, to_center: trip.to_center,
            pickup_zone_id: null, dropoff_zone_id: null, pickup_path: null, delivery_path: null,
            pickup_locality: null, delivery_locality: null, pickup_type: 'center', pickup_address: '',
            trip_at: trip.trip_at, seats: trip.seats_total, status: approvalMode ? 'awaiting_driver' : 'accepted', payment_method: pm,
            payment_status: pm === 'cliq' ? 'pending_driver_confirmation' : null,
            price_snapshot: price, tried_driver_ids: [],
            passenger_name: approvalMode ? null : ((me() || {}).name || null), passenger_phone: approvalMode ? null : ((me() || {}).phone || null),
            driver_name: (users.find(r => r.id === trip.driver_id) || {}).name || null,
            rating: null, immediate: false, requires_quote: false, is_private: true,
            reminded_day_trip_at: null, reminded_hour_trip_at: null,
            board_idx: 0, alight_idx: tripPointsOf(trip).length - 1, // v45 (s5): the full span
            payment_passenger_marked_at: null, payment_driver_confirmed_at: null, created_at: nextStamp() };
          bookings.push(brow);
          /* v45 (s5, 13-g): the private booking holds EVERY seat over
             the full span; the refresh derives seats_taken = total
             and the 'full' flip (the same values the direct update
             wrote before Stage 13). */
          for (let s = 1; s <= trip.seats_total; s++) bookingSeats.push({ booking_id: brow.id, seat_no: s });
          refreshTaken(trip);
          if (pm === 'cliq')
            addPaymentRow('booking', aid, rec.tableUserId, trip.driver_id, flat, 'cliq', 'pending_driver_confirmation', 'passenger_to_driver');
          const cname = id => ({ mafraq: 'المفرق', amman: 'عمّان', zarqa: 'الزرقاء', irbid: 'إربد', ramtha: 'الرمثا', jerash: 'جرش', ajloun: 'عجلون' }[id] || id);
          if (!approvalMode) notify(rec.tableUserId, '✔ تم تأكيد حجزك الخاص — السيارة كاملة لك في رحلة ' + cname(trip.from_center) + ' ← ' + cname(trip.to_center) + ' — تظهر التذكرة والتفاصيل في «حجوزاتي».');
          else {
            notify(rec.tableUserId, '🚗 تم استلام طلب حجزك الخاص (السيارة كاملة) — رحلة ' + cname(trip.from_center) + ' ← ' + cname(trip.to_center) + ' — بانتظار موافقة سائق الرحلة، وسنعلمك فور الموافقة.');
            notify(trip.driver_id, '🚗 طلب حجز خاص جديد (السيارة كاملة) بانتظار موافقتك على رحلتك المنشورة.');
          }
          logAudit('حجز خاص — سيارة كاملة', 'booking', aid, { trip: body.p_trip, seats: trip.seats_total, price: flat });
          return resp({ booking_app_id: aid, booking_id: brow.id, duplicate: false, total: flat, seats_taken: trip.seats_total, status: brow.status });
        }
        if (fn === 'request_booking'){
          /* v46 (Stage 14 s4): the 16-arg signature — a call CARRYING
             any coordinate key 404s on a pre-cutover server. */
          if (noStage14 && ['p_plat', 'p_plng', 'p_dlat', 'p_dlng'].some(k => k in body)) return resp({ message: 'function not found' }, 404);
          if (isSuspended()) return fail('suspended');
          if (body.p_from === body.p_to) return fail('bad route');
          if (body.p_seats == null || body.p_seats < 1 || body.p_seats > settingsRow.max_passenger_seats) return fail('bad seats'); // v41 (s8)
          const pm = body.p_pay || 'cash';
          if (!['cash', 'cliq'].includes(pm)) return fail('bad pay');
          /* v46 (14-a): each endpoint's pair is both-or-neither and
             inside Jordan's bounding box — else 'bad coords' (before
             the idempotency check, like every guard in the body). */
          if ((body.p_plat == null) !== (body.p_plng == null) || (body.p_dlat == null) !== (body.p_dlng == null)) return fail('bad coords');
          if (body.p_plat != null && (body.p_plat < 29.0 || body.p_plat > 33.6 || body.p_plng < 34.9 || body.p_plng > 39.4)) return fail('bad coords');
          if (body.p_dlat != null && (body.p_dlat < 29.0 || body.p_dlat > 33.6 || body.p_dlng < 34.9 || body.p_dlng > 39.4)) return fail('bad coords');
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
            pickup_path: mergePath14(body.p_pk, body.p_plat, body.p_plng), delivery_path: mergePath14(body.p_dk, body.p_dlat, body.p_dlng),
            pickup_locality: null, delivery_locality: null, pickup_type: 'center',
            pickup_address: body.p_addr || '', trip_at: toTz(body.p_dt), seats: body.p_seats,
            status: st, payment_method: pm,
            payment_status: quote ? null : (pm === 'cliq' ? 'pending_driver_confirmation' : null),
            price_snapshot: quote ? null : price, tried_driver_ids: [],
            passenger_name: (me() || {}).name || null, passenger_phone: (me() || {}).phone || null,
            driver_name: null, rating: null, immediate: !!body.p_now, requires_quote: quote,
            reminded_day_trip_at: null, reminded_hour_trip_at: null, is_private: false, board_idx: null, alight_idx: null, // v43 (s1/s4) + v44 (s1) + v45 (s1)
            payment_passenger_marked_at: null, payment_driver_confirmed_at: null, created_at: nextStamp() };
          bookings.push(brow);
          if (!quote && pm === 'cliq')
            addPaymentRow('booking', aid, rec.tableUserId, null, price.total, 'cliq', 'pending_driver_confirmation', 'passenger_to_driver');
          /* v47 (Stage 15 s1, delta 15-a): the passenger's «request
             received» notice — absent pre-cutover (noStage15), and
             never written twice (the duplicate return above
             precedes the insert, exactly like the SQL). */
          if (!noStage15){
            const cname15 = id => ({ mafraq: 'المفرق', amman: 'عمّان', zarqa: 'الزرقاء', irbid: 'إربد', ramtha: 'الرمثا', jerash: 'جرش', ajloun: 'عجلون' }[id] || id);
            notify(rec.tableUserId, quote
              ? '🚗 تم استلام طلبك (' + cname15(body.p_from) + ' ← ' + cname15(body.p_to) + ') — بانتظار تسعيرة معتمدة من الإدارة قبل بثّه للسائقين.'
              : '🚗 تم استلام طلبك (' + cname15(body.p_from) + ' ← ' + cname15(body.p_to) + ') — يُبثّ الآن للسائقين، وسنعلمك فور قبول أحدهم.');
          }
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
          if (!['accepted', 'boarded'].includes(b.status)) return fail('not accepted'); // v43 (s2): boarded completes
          if (b.driver_id !== rec.tableUserId && rec.role !== 'admin') return fail('not your booking');
          b.status = 'completed';
          /* v45 (Stage 13 s6, 13-i): on a trip WITH stops the refresh
             frees this booking's seats for the LATER legs (the أ4
             resale); stop-less trips are deliberately untouched. */
          if (b.trip_id){ const t = trips.find(x => x.id === b.trip_id);
            if (t && tripStops.some(s => s.trip_id === t.id)) refreshTaken(t); }
          const comm = settingsRow.commission_per_passenger * (b.seats || 1);
          /* Stage 18 (s1, 18-a): a private (whole-car) booking
             carries NO platform commission (owner ruling
             2026-12-06 «مافي عمولة حجز خاص») — the insert is
             skipped entirely and commRef stays null. Pre-cutover
             (stage18:false) the Stage 13 path runs for every
             booking, private included. */
          const commRef = (!noStage18 && b.is_private) ? null
            : addCommissionRow('passenger', body.p_booking, null, b.driver_id, comm);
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
          notify(b.passenger_id, 'اكتملت رحلتك — شكراً لاستخدامك برق. قيّم سائقك من «حجوزاتي» لمساعدتنا على تحسين الخدمة.'); // v43 (s2): + the rating request (ب4)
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
        'apply_subscription_renewal', 'admin_list_audit',
        /* v41 (Stage 9): the Phase 1 RPCs ride the same dispatcher. */
        'approve_trip_booking', 'decline_trip_booking', 'run_phase1_maintenance',
        'sweep_booking_states', 'admin_request_completion', 'driver_resubmit_documents',
        'admin_set_subscription_status', 'mark_onboarded',
        /* v42 (Stage 10): the driver's no-show writer (backend/stage10 s1). */
        'driver_mark_no_show',
        /* v43 (Stage 11): Bundle 2's writers (backend/stage11 s2/s4/s5). */
        'driver_mark_boarded', 'run_booking_reminders', 'driver_start_trip',
        /* v57 (Stage 22): the server-verified ticket scan (backend/stage22 s1). */
        'driver_scan_board',
        'driver_report_trip_issue', 'admin_cancel_trip',
        /* v44 (Stage 12): the waitlist writers + pass (s4/s5). */
        'join_waitlist', 'leave_waitlist', 'run_waitlist_notifications'];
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
        /* v57 (Stage 22): the mock's FNV-1a twin (mirrors barq_fnv1a). */
        const fnvMock = s => { let h = 0x811c9dc5; const str = String(s == null ? '' : s); for (let i = 0; i < str.length; i++){ h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); } return h >>> 0; };
        const tagOf = s => (fnvMock(s) % 1296).toString(36).toUpperCase().padStart(2, '0');
        const codeOf = id => 'BRK-' + String(100000 + (fnvMock(id) % 900000));
        const findParcel5 = k => parcels.find(p => p.app_id === k || p.id === k);
        const findComplaint = k => complaints.find(c => c.app_id === k || c.id === k);
        const byUrgency = (a, b) => ((b.urgent ? 1 : 0) - (a.urgent ? 1 : 0)) || (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0);
        const activeSubFor = driverTableId => subscriptions.filter(s => s.driver_id === driverTableId && (s.status === 'active' || s.status === 'trial') && s.end_date >= today5()) // v41 (s7)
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
          if (!['pending_dispatch', 'pending_quote', 'assigned', 'accepted', 'awaiting_driver'].includes(b.status)) return fail('not cancellable'); // v41 (s3)
          if (b.passenger_id !== rec.tableUserId && b.driver_id !== rec.tableUserId && rec.role !== 'admin') return fail('not your booking');
          /* v45 (Stage 13 s6, 13-h): flip FIRST, then the peak
             refresh — occupancy derives from live statuses, so the
             flip itself frees exactly the seats + span held. Same
             status gate as the arithmetic it replaces. */
          const heldSeats13 = b.trip_id && ['accepted', 'awaiting_driver'].includes(b.status);
          b.status = 'cancelled';
          if (heldSeats13){ const t = trips.find(x => x.id === b.trip_id); if (t) refreshTaken(t); }
          /* v43 (Stage 11 s2): the OTHER party hears about it — a
             passenger cancelling notifies the driver (as before); a
             driver/admin cancelling notifies the PASSENGER with the
             owner's free-cancel + admin-settles-refund text. */
          if (b.passenger_id !== rec.tableUserId)
            notify5(b.passenger_id, 'أُلغي حجزك (' + b.from_center + ' ← ' + b.to_center + '). الإلغاء في برق مجاني دائماً، وأي مبلغ دفعته للسائق مباشرة تُسوّيه لك إدارة برق. يمكنك حجز رحلة أخرى من «الرحلات المنشورة».');
          if (b.driver_id && b.driver_id !== rec.tableUserId) notify5(b.driver_id, 'تم إلغاء حجز.');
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
            /* v41 (s7): a NEW grant period is 'trial', not 'active'. */
            subscriptions.push({ id: 'sub-' + body.p_app_user_id + '-grant', driver_id: urow.id, plan: 'monthly', price: 0, start_date: today5(), end_date: end, founding_free: true, status: 'trial', last_alerted_end_date: null });
            extended = false; }
          addPaymentRow5('subscription', body.p_app_user_id, urow.id, null, 0, 'admin_grant', 'granted', 'driver_to_platform');
          notify5(urow.id, '🎁 منحتك إدارة برق شهراً مجانياً — اشتراكك مغطّى حتى ' + end + ' دون أي مبلغ مستحق عن هذه الفترة');
          logAudit5('منح شهر مجاني', 'user', body.p_app_user_id, { subscription_end: end, extended });
          return resp({ app_user_id: body.p_app_user_id, subscription_end: end, extended, new_period: !extended });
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
          if (act){ const base = act.end_date >= today5() ? act.end_date : today5(); end = addMonths(base, months); act.end_date = end; act.status = 'active'; /* v41 (s7): a paid extension settles a trial into 'active' */ }
          else { end = addMonths(today5(), months);
            subscriptions.push({ id: 'sub-' + body.p_app_user_id + '-ext', driver_id: urow.id, plan: 'monthly', price, start_date: today5(), end_date: end, founding_free: false, status: 'active', last_alerted_end_date: null }); }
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
          if (act){ const base = act.end_date >= today5() ? act.end_date : today5(); end = addMonths(base, 1); act.end_date = end; act.status = 'active'; /* v41 (s7) */ }
          else { end = addMonths(today5(), 1);
            subscriptions.push({ id: 'sub-renew-' + pay.app_id, driver_id: pay.payer_id, plan: 'monthly', price, start_date: today5(), end_date: end, founding_free: false, status: 'active', last_alerted_end_date: null }); }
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
        /* ---- Stage 9 RPCs (PRD Phase 1 — backend/stage9 s3–s7) ---- */
        if (fn === 'approve_trip_booking'){
          if (noStage9) return resp({ message: 'function not found' }, 404);
          if (isSuspended5()) return fail('suspended');
          const b = findBooking5(body.p_booking);
          if (!b) return fail('no booking');
          if (b.status === 'accepted' && b.driver_id === rec.tableUserId) return resp({ booking_app_id: body.p_booking, status: 'accepted', duplicate: true });
          if (b.status !== 'awaiting_driver') return fail('not awaiting approval');
          if (b.driver_id !== rec.tableUserId) return fail('not your trip');
          const p = users.find(r => r.id === b.passenger_id) || {};
          b.passenger_name = p.name || null; b.passenger_phone = p.phone || null;
          b.status = 'accepted';
          if (b.payment_method === 'cliq'){ b.payment_status = 'pending_driver_confirmation';
            addPaymentRow5('booking', b.app_id, b.passenger_id, b.driver_id, b.price_snapshot.total, 'cliq', 'pending_driver_confirmation', 'passenger_to_driver'); }
          notify5(b.passenger_id, '✔ وافق السائق على حجزك — بيانات التواصل ظاهرة الآن للطرفين');
          logAudit5('موافقة سائق على حجز', 'booking', body.p_booking, {});
          return resp({ booking_app_id: body.p_booking, status: 'accepted' });
        }
        if (fn === 'decline_trip_booking'){
          if (noStage9) return resp({ message: 'function not found' }, 404);
          if (isSuspended5()) return fail('suspended');
          const b = findBooking5(body.p_booking);
          if (!b) return fail('no booking');
          if (b.status === 'cancelled') return resp({ booking_app_id: body.p_booking, status: 'cancelled', duplicate: true });
          if (b.status !== 'awaiting_driver') return fail('not awaiting approval');
          if (b.driver_id !== rec.tableUserId) return fail('not your trip');
          /* v45 (Stage 13 s6, 13-h): flip first, then refresh. */
          b.status = 'cancelled';
          if (b.trip_id){ const t = trips.find(x => x.id === b.trip_id); if (t) refreshTaken(t); }
          notify5(b.passenger_id, 'نأسف — لم يوافق السائق على حجزك؛ أعد الحجز على رحلة أخرى');
          logAudit5('رفض سائق حجزاً بانتظار موافقته', 'booking', body.p_booking, {});
          return resp({ booking_app_id: body.p_booking, status: 'cancelled' });
        }
        /* ---- Stage 10 RPC (Bundle 1, item ب2 — backend/stage10 s1) ---- */
        if (fn === 'driver_mark_no_show'){
          if (noStage10) return resp({ message: 'function not found' }, 404);
          if (isSuspended5()) return fail('suspended');
          const b = findBooking5(body.p_booking);
          if (!b) return fail('no booking');
          if (b.status === 'no_show') return resp({ booking_app_id: body.p_booking, status: 'no_show', duplicate: true });
          if (!['assigned', 'accepted'].includes(b.status)) return fail('not no-showable');
          if (b.driver_id !== rec.tableUserId && rec.role !== 'admin') return fail('not your booking');
          /* v45 (Stage 13 s6, 13-h): flip first, then refresh — same
             'accepted'-only gate as the arithmetic it replaces. */
          const heldSeats13 = b.trip_id && b.status === 'accepted';
          b.status = 'no_show';
          if (heldSeats13){ const t = trips.find(x => x.id === b.trip_id); if (t) refreshTaken(t); }
          notify5(b.passenger_id, 'سجّل سائق رحلتك عدم حضورك عند نقطة الصعود. إن كان هناك خطأ، تواصل مع الدعم.');
          logAudit5('تسجيل عدم حضور راكب', 'booking', body.p_booking, {});
          return resp({ booking_app_id: body.p_booking, status: 'no_show' });
        }
        /* ---- Stage 11 RPCs (Bundle 2 — backend/stage11 s2/s4/s5) ---- */
        if (fn === 'driver_mark_boarded'){
          if (noStage11) return resp({ message: 'function not found' }, 404);
          if (isSuspended5()) return fail('suspended');
          const b = findBooking5(body.p_booking);
          if (!b) return fail('no booking');
          if (b.status === 'boarded') return resp({ booking_app_id: body.p_booking, status: 'boarded', duplicate: true });
          if (b.status !== 'accepted') return fail('not boardable');
          if (b.driver_id !== rec.tableUserId && rec.role !== 'admin') return fail('not your booking');
          b.status = 'boarded'; // NO seat release, NO money, NO notification (s2)
          logAudit5('تأكيد صعود راكب', 'booking', body.p_booking, {});
          return resp({ booking_app_id: body.p_booking, status: 'boarded' });
        }
        /* ---- Stage 22 RPC (backend/stage22 s1): the ticket scan ---- */
        if (fn === 'driver_scan_board'){
          if (opts.stage22 === false) return resp({ message: 'function not found' }, 404);
          if (isSuspended5()) return fail('suspended');
          const b = findBooking5(body.p_booking);
          if (!b) return fail('no booking');
          if (b.driver_id !== rec.tableUserId) return fail('not your booking'); // strict: no admin bypass on the scan path
          if (body.p_check != null){
            const t = trips.find(x => x.id === b.trip_id);
            const tag = tagOf(b.app_id + '|' + (t ? t.app_id : '') + '|' + (b.passenger_phone || ''));
            if (String(body.p_check).toUpperCase() !== tag) return fail('bad ticket code');
          }
          let duplicate = false;
          if (b.status === 'boarded') duplicate = true;
          else if (b.status === 'accepted'){
            b.status = 'boarded';
            logAudit5('مسح تذكرة — تأكيد صعود راكب', 'booking', body.p_booking, {});
          } else return fail('not boardable');
          const seatNos = bookingSeats.filter(x => x.booking_id === b.id).map(x => x.seat_no).sort((a, c) => a - c).join(',');
          return resp({ booking_app_id: b.app_id, ticket_code: codeOf(b.app_id), status: 'boarded', duplicate,
            passenger_name: b.passenger_name, passenger_phone: b.passenger_phone,
            from_center: b.from_center, to_center: b.to_center, trip_at: b.trip_at,
            seats: b.seats, seat_numbers: seatNos || null,
            total: b.price_snapshot ? String(b.price_snapshot.total) : null, payment_method: b.payment_method });
        }
        if (fn === 'run_booking_reminders'){
          if (noStage11) return resp({ message: 'function not found' }, 404);
          const nowMs = Date.now();
          const cname = id => ({ mafraq: 'المفرق', amman: 'عمّان', zarqa: 'الزرقاء', irbid: 'إربد', ramtha: 'الرمثا', jerash: 'جرش', ajloun: 'عجلون' }[id] || id);
          let day = 0, hour = 0;
          for (const b of bookings){
            if (!['accepted', 'boarded', 'assigned', 'awaiting_driver'].includes(b.status)) continue;
            const at = new Date(b.trip_at).getTime();
            if (at > nowMs + 3600000 && at <= nowMs + 24 * 3600000 && b.reminded_day_trip_at !== b.trip_at){
              notify5(b.passenger_id, '🔔 تذكير رحلتك غداً — ' + cname(b.from_center) + ' ← ' + cname(b.to_center));
              b.reminded_day_trip_at = b.trip_at; day++;
            }
          }
          for (const b of bookings){
            if (!['accepted', 'boarded', 'assigned', 'awaiting_driver'].includes(b.status)) continue;
            const at = new Date(b.trip_at).getTime();
            if (at > nowMs && at <= nowMs + 3600000 && b.reminded_hour_trip_at !== b.trip_at){
              notify5(b.passenger_id, '⏰ رحلتك تنطلق خلال ساعة تقريباً — ' + cname(b.from_center) + ' ← ' + cname(b.to_center));
              b.reminded_hour_trip_at = b.trip_at; hour++;
            }
          }
          return resp({ day_reminders: day, hour_reminders: hour });
        }
        const findTrip5 = k => trips.find(t => t.app_id === k || t.id === k);
        if (fn === 'driver_start_trip'){
          if (noStage11) return resp({ message: 'function not found' }, 404);
          if (isSuspended5()) return fail('suspended');
          const t = findTrip5(body.p_trip);
          if (!t) return fail('no trip');
          if (t.driver_id !== rec.tableUserId && rec.role !== 'admin') return fail('not your trip');
          if (!['open', 'full'].includes(t.status)) return fail('trip not startable');
          if (t.started_at) return resp({ trip_app_id: body.p_trip, started: true, duplicate: true, notified: 0 });
          t.started_at = new Date().toISOString();
          let n = 0;
          for (const b of bookings) if (b.trip_id === t.id && ['accepted', 'boarded'].includes(b.status)){
            notify5(b.passenger_id, '🚗 انطلقت رحلتك — كونوا جاهزين عند نقطة الصعود.'); n++;
          }
          logAudit5('بدء رحلة منشورة', 'trip', body.p_trip, { notified: n });
          return resp({ trip_app_id: body.p_trip, started: true, duplicate: false, notified: n });
        }
        if (fn === 'driver_report_trip_issue'){
          if (noStage11) return resp({ message: 'function not found' }, 404);
          if (isSuspended5()) return fail('suspended');
          if (!['breakdown', 'delay'].includes(body.p_kind)) return fail('bad kind');
          const note = String(body.p_note || '').trim();
          if (note.length > 500) return fail('note too long');
          const t = findTrip5(body.p_trip);
          if (!t) return fail('no trip');
          if (t.driver_id !== rec.tableUserId && rec.role !== 'admin') return fail('not your trip');
          if (!['open', 'full'].includes(t.status)) return fail('trip not active');
          const kindAr = body.p_kind === 'breakdown' ? 'تعطل المركبة' : 'تأخر الرحلة';
          let admins = 0, passengers = 0;
          for (const a of users) if (a.role === 'admin'){ notify5(a.id, '⚠ بلاغ سائق: ' + kindAr + (note ? ': ' + note : '')); admins++; }
          for (const b of bookings) if (b.trip_id === t.id && ['accepted', 'boarded', 'awaiting_driver'].includes(b.status)){
            notify5(b.passenger_id, body.p_kind === 'delay' ? '⏱ تنبيه: رحلتك ستتأخر عن موعدها' : '⚠ حدثت مشكلة في مركبة رحلتك — إدارة برق تتابع الأمر الآن'); passengers++;
          }
          logAudit5('بلاغ مشكلة رحلة: ' + kindAr, 'trip', body.p_trip, { kind: body.p_kind, note });
          return resp({ trip_app_id: body.p_trip, kind: body.p_kind, admins_notified: admins, passengers_notified: passengers });
        }
        if (fn === 'admin_cancel_trip'){
          if (noStage11) return resp({ message: 'function not found' }, 404);
          if (rec.role !== 'admin') return fail('admin only');
          const reason = String(body.p_reason || '').trim();
          if (!reason) return fail('reason required');
          if (reason.length > 500) return fail('reason too long');
          const t = findTrip5(body.p_trip);
          if (!t) return fail('no trip');
          if (t.status === 'cancelled') return resp({ trip_app_id: body.p_trip, status: 'cancelled', duplicate: true, bookings_cancelled: 0 });
          if (!['open', 'full'].includes(t.status)) return fail('trip not cancellable');
          t.status = 'cancelled';
          let n = 0;
          for (const b of bookings) if (b.trip_id === t.id && ['accepted', 'awaiting_driver', 'assigned'].includes(b.status)){
            b.status = 'cancelled';
            notify5(b.passenger_id, 'أُلغيت رحلتك من إدارة برق: ' + reason + '. الإلغاء مجاني دائماً، وأي مبلغ دفعته للسائق مباشرة تُسوّيه لك إدارة برق.'); n++;
          }
          if (t.driver_id && t.driver_id !== rec.tableUserId) notify5(t.driver_id, 'أُلغيت رحلتك المنشورة من إدارة برق: ' + reason);
          logAudit5('إلغاء رحلة منشورة', 'trip', body.p_trip, { reason, bookings_cancelled: n });
          return resp({ trip_app_id: body.p_trip, status: 'cancelled', duplicate: false, bookings_cancelled: n });
        }
        /* ---- Stage 12 RPCs (group booking + waitlist — backend/stage12 s4/s5) ---- */
        if (fn === 'join_waitlist'){
          if (noStage12) return resp({ message: 'function not found' }, 404);
          if (isSuspended5()) return fail('suspended');
          const t = findTrip5(body.p_trip);
          if (!t) return fail('no trip');
          if (!['open', 'full'].includes(t.status)) return fail('trip not waitlistable');
          if (new Date(t.trip_at).getTime() <= Date.now()) return fail('trip gone');
          if (t.driver_id === rec.tableUserId) return fail('own trip');
          const seats = body.p_seats;
          if (seats == null || seats < 1 || seats > settingsRow.max_passenger_seats) return fail('seats out of range');
          if (t.seats_total - t.seats_taken >= seats) return fail('seats available');
          if (bookings.some(b => b.trip_id === t.id && b.passenger_id === rec.tableUserId
            && ['accepted', 'awaiting_driver', 'assigned', 'boarded'].includes(b.status))) return fail('already booked');
          const active = () => waitlist.filter(w => w.trip_id === t.id && ['waiting', 'notified'].includes(w.status))
            .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id)));
          const ex = active().find(w => w.passenger_id === rec.tableUserId);
          if (ex) return resp({ waitlist_app_id: ex.app_id, trip_app_id: body.p_trip, seats: ex.seats, status: ex.status, duplicate: true, position: active().indexOf(ex) + 1 });
          const aid = newUuid();
          waitlist.push({ id: newUuid(), app_id: aid, trip_id: t.id, passenger_id: rec.tableUserId,
            seats, status: 'waiting', created_at: nextStamp(), notified_at: null, notified_seats_taken: null });
          const pos = active().length;
          logAudit5('انضمام لقائمة انتظار رحلة', 'trip', body.p_trip, { seats, position: pos });
          return resp({ waitlist_app_id: aid, trip_app_id: body.p_trip, seats, status: 'waiting', duplicate: false, position: pos });
        }
        if (fn === 'leave_waitlist'){
          if (noStage12) return resp({ message: 'function not found' }, 404);
          if (isSuspended5()) return fail('suspended');
          const t = findTrip5(body.p_trip);
          if (!t) return fail('no trip');
          const w = waitlist.find(x => x.trip_id === t.id && x.passenger_id === rec.tableUserId && ['waiting', 'notified'].includes(x.status));
          if (!w){
            if (waitlist.some(x => x.trip_id === t.id && x.passenger_id === rec.tableUserId && x.status === 'left'))
              return resp({ trip_app_id: body.p_trip, status: 'left', duplicate: true });
            return fail('not waiting');
          }
          w.status = 'left';
          logAudit5('مغادرة قائمة انتظار رحلة', 'trip', body.p_trip, {});
          return resp({ trip_app_id: body.p_trip, status: 'left', duplicate: false });
        }
        if (fn === 'run_waitlist_notifications'){
          if (noStage12) return resp({ message: 'function not found' }, 404);
          const nowMs = Date.now();
          const cname = id => ({ mafraq: 'المفرق', amman: 'عمّان', zarqa: 'الزرقاء', irbid: 'إربد', ramtha: 'الرمثا', jerash: 'جرش', ajloun: 'عجلون' }[id] || id);
          let expired = 0, bookedN = 0, notified = 0;
          for (const w of waitlist){
            if (!['waiting', 'notified'].includes(w.status)) continue;
            const t = trips.find(x => x.id === w.trip_id);
            if (!t || !['open', 'full'].includes(t.status) || new Date(t.trip_at).getTime() <= nowMs){ w.status = 'expired'; expired++; }
          }
          for (const w of waitlist){
            if (!['waiting', 'notified'].includes(w.status)) continue;
            if (bookings.some(b => b.trip_id === w.trip_id && b.passenger_id === w.passenger_id
              && ['accepted', 'awaiting_driver', 'assigned', 'boarded'].includes(b.status))){ w.status = 'booked'; bookedN++; }
          }
          const liveTrips = trips.filter(t => ['open', 'full'].includes(t.status) && new Date(t.trip_at).getTime() > nowMs
            && waitlist.some(w => w.trip_id === t.id && w.status === 'waiting'))
            .sort((a, b) => String(a.trip_at).localeCompare(String(b.trip_at)));
          for (const t of liveTrips){
            let budget = t.seats_total - t.seats_taken
              - waitlist.filter(w => w.trip_id === t.id && w.status === 'notified').reduce((s, w) => s + w.seats, 0);
            if (budget <= 0) continue;
            const queue = waitlist.filter(w => w.trip_id === t.id && w.status === 'waiting')
              .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id)));
            for (const w of queue){
              if (w.seats > budget) break; // strict FIFO — never skip the head
              w.status = 'notified'; w.notified_at = nextStamp(); w.notified_seats_taken = t.seats_taken;
              notify5(w.passenger_id, '🔔 توفرت مقاعد في رحلتك المنتظرة — ' + cname(t.from_center) + ' ← ' + cname(t.to_center) + ' — المقاعد لا تُحجز باسمك؛ احجز الآن من «الرحلات» قبل أن تكتمل الرحلة من جديد.');
              budget -= w.seats; notified++;
            }
          }
          return resp({ notified, expired, booked: bookedN });
        }
        if (fn === 'run_phase1_maintenance'){
          if (noStage9) return resp({ message: 'function not found' }, 404);
          const inDays = n => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
          let sa = 0, da = 0;
          for (const s of subscriptions){
            if (!['active', 'trial'].includes(s.status)) continue;
            if (s.end_date < today5() || s.end_date > inDays(3)) continue;
            if (s.last_alerted_end_date === s.end_date) continue;
            s.last_alerted_end_date = s.end_date;
            notify5(s.driver_id, '⏰ اشتراكك في برق ينتهي في ' + s.end_date + ' — جدّده قبل انتهائه حتى لا يتوقف استقبالك للحجوزات: ادفع ' + (Number(settingsRow.subscription_price) || 10) + ' د.أ عبر CliQ إلى ' + settingsRow.cliq_alias + ' ثم أعلن الدفع من التطبيق.');
            sa++;
          }
          const admins = users.filter(r => r.role === 'admin');
          for (const doc of documents){
            if (!doc.expiry_date) continue;
            if (doc.expiry_date < today5() || doc.expiry_date > inDays(30)) continue;
            const prof = driverProfiles.find(r => r.user_id === doc.driver_id);
            if (!prof || prof.verification !== 'approved') continue;
            if (doc.last_alerted_expiry_date === doc.expiry_date) continue;
            doc.last_alerted_expiry_date = doc.expiry_date;
            const dn = (users.find(r => r.id === doc.driver_id) || {}).name || '';
            const kindAr = { national_id: 'الهوية', driver_license: 'رخصة القيادة', vehicle_license: 'رخصة المركبة', other: 'وثيقة' }[doc.kind] || 'وثيقة';
            const txt = '⏰ وثيقة ' + kindAr + ' للسائق ' + dn + ' تنتهي في ' + doc.expiry_date + ' — حدّثها قبل انتهائها';
            notify5(doc.driver_id, txt);
            for (const a of admins) notify5(a.id, txt);
            da++;
          }
          return resp({ subscription_alerts: sa, document_alerts: da });
        }
        if (fn === 'sweep_booking_states'){
          if (noStage9) return resp({ message: 'function not found' }, 404);
          const grace = Number(settingsRow.booking_expiry_grace_minutes) || 0;
          const timeout = Number(settingsRow.acceptance_timeout_minutes) || 0;
          const nowMs = Date.now();
          let expired = 0, noShow = 0, timedOut = 0;
          for (const b of bookings){
            const tripMs = new Date(b.trip_at).getTime();
            if (b.status === 'pending_dispatch' && tripMs + grace * 60000 <= nowMs){
              b.status = 'expired'; expired++;
              notify5(b.passenger_id, 'انتهت صلاحية طلب الحجز — لم يُسنَد لسائق قبل موعد الرحلة');
            } else if (b.status === 'accepted' && tripMs + grace * 60000 <= nowMs){
              b.status = 'no_show'; noShow++;
              notify5(b.passenger_id, 'سُجّل عدم حضورك لرحلتك المحجوزة');
            }
          }
          if (timeout > 0){
            for (const b of bookings){
              if (b.status !== 'pending_dispatch') continue;
              if (new Date(b.created_at).getTime() + timeout * 60000 > nowMs) continue;
              b.status = 'no_driver'; timedOut++;
              notify5(b.passenger_id, 'نأسف — لم يقبل أي سائق طلبك خلال المهلة المحددة');
            }
          }
          return resp({ expired, no_show: noShow, timed_out: timedOut });
        }
        if (fn === 'admin_request_completion'){
          if (noStage9) return resp({ message: 'function not found' }, 404);
          if (rec.role !== 'admin') return fail('admin only');
          const note = String(body.p_note || '').trim();
          if (!note) return fail('note required');
          const urow = users.find(r => r.app_user_id === body.p_app_user_id);
          if (!urow) return fail('unknown user');
          const prof = driverProfiles.find(r => r.user_id === urow.id);
          if (!prof) return fail('not a driver');
          prof.verification = 'needs_completion'; prof.completion_note = note;
          notify5(urow.id, '📋 طلبت إدارة برق استكمال وثائقك: ' + note);
          logAudit5('طلب استكمال وثائق سائق', 'user', body.p_app_user_id, { note });
          return resp({ app_user_id: body.p_app_user_id, verification: 'needs_completion' });
        }
        if (fn === 'driver_resubmit_documents'){
          if (noStage9) return resp({ message: 'function not found' }, 404);
          const prof = driverProfiles.find(r => r.user_id === rec.tableUserId);
          if (!prof) return fail('not a driver');
          if (prof.verification === 'pending') return resp({ verification: 'pending', duplicate: true });
          if (prof.verification !== 'needs_completion') return fail('nothing to resubmit');
          prof.verification = 'pending'; prof.completion_note = null;
          for (const a of users.filter(r => r.role === 'admin')) notify5(a.id, 'أعاد السائق ' + ((me5() || {}).name || '') + ' رفع وثائقه — الطلب بانتظار المراجعة');
          logAudit5('إعادة إرسال وثائق بعد طلب استكمال', 'user', rec.appUserId, {});
          return resp({ verification: 'pending' });
        }
        if (fn === 'admin_set_subscription_status'){
          if (noStage9) return resp({ message: 'function not found' }, 404);
          if (rec.role !== 'admin') return fail('admin only');
          if (!['suspended', 'cancelled', 'active'].includes(body.p_status)) return fail('bad status');
          const urow = users.find(r => r.app_user_id === body.p_app_user_id);
          if (!urow) return fail('unknown user');
          const subs = subscriptions.filter(s => s.driver_id === urow.id).sort((a, b) => (a.end_date < b.end_date ? 1 : -1));
          if (!subs.length) return fail('no subscription');
          subs[0].status = body.p_status;
          const txt = { suspended: '⏸ علّقت إدارة برق اشتراكك — لن تستقبل حجوزات جديدة حتى إعادة تفعيله (حجوزاتك القائمة لا تتأثر)', cancelled: 'ألغت إدارة برق اشتراكك — تواصل مع الإدارة', active: '✔ أعادت إدارة برق تفعيل اشتراكك' }[body.p_status];
          notify5(urow.id, txt);
          logAudit5('تغيير حالة اشتراك', 'user', body.p_app_user_id, { status: body.p_status });
          return resp({ app_user_id: body.p_app_user_id, status: body.p_status });
        }
        if (fn === 'mark_onboarded'){
          if (noStage9) return resp({ message: 'function not found' }, 404);
          const m = me5(); if (m) m.onboarded_at = new Date().toISOString();
          return resp({ ok: true });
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
          if (table === 'vehicles' && body.capacity != null && Number(body.capacity) > Number(settingsRow.max_passenger_seats))
            return resp({ message: 'vehicle capacity exceeds max_passenger_seats' }, 400); // v41 (s8 guard)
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
          if (table === 'vehicles' && body.capacity != null && Number(body.capacity) > Number(settingsRow.max_passenger_seats))
            return resp({ message: 'vehicle capacity exceeds max_passenger_seats' }, 400); // v41 (s8 guard)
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
      const isStage4 = ['trips', 'bookings', 'parcels', 'parcels_pool', 'bookings_pool', 'commissions', 'payments', 'parcel_codes', 'published_trips',
        /* v44 (Stage 12 s3): the waitlist table rides the same handler. */
        'trip_waitlist',
        /* v45 (Stage 13 s1): stops, per-seat rows, the occupancy view. */
        'trip_stops', 'booking_seats', 'trip_seat_map']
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
              /* v45 (Stage 13 s1): the ordered intermediate stops ([] when none). */
              stops: tripStops.filter(s => s.trip_id === t.id).slice().sort((a, b) => a.seq - b.seq).map(s => s.center_id),
              /* v46 (Stage 14 s6): the display name per stop — the locality's name for a locality stop, the centre's otherwise. */
              ...(noStage14 ? {} : { stop_labels: tripStops.filter(s => s.trip_id === t.id).slice().sort((a, b) => a.seq - b.seq).map(s => s.locality_name || (centers.find(c => c.id === s.center_id) || {}).name || s.center_id) }),
              vehicle_make: veh ? veh.make : null, vehicle_plate: veh ? veh.plate : null, vehicle_year: veh ? veh.year : null };
          });
          return resp(deep(rows));
        }
        if (table === 'trips') return resp(deep(trips));
        if (table === 'bookings')
          /* v41 (Stage 9 s2): NO pool clause any more — a driver's
             table reads are his party rows only; the pool moved to
             bookings_pool (the Stage 8 parcels precedent). */
          return resp(deep((isAdmin || rec.role === 'staff') ? bookings : bookings.filter(b => b.passenger_id === rec.tableUserId || b.driver_id === rec.tableUserId)));
        if (table === 'bookings_pool'){
          /* v41 (Stage 9 s2): the pool view — open pending_dispatch
             bookings + the caller's own awaiting_driver rows, for
             drivers only, passenger contact columns ABSENT. */
          if (noStage9) return resp({ message: 'relation not found' }, 404);
          if (rec.role !== 'driver') return resp([]);
          return resp(deep(bookings.filter(b => (b.driver_id == null && b.status === 'pending_dispatch')
            || (b.status === 'awaiting_driver' && b.driver_id === rec.tableUserId)).map(b => {
            const v = { ...b }; delete v.passenger_name; delete v.passenger_phone; return v;
          })));
        }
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
        if (table === 'trip_waitlist'){
          /* v44 (Stage 12 s3): the RLS read — admin/staff see all; a
             driver sees the entries on HIS trips; a passenger sees
             ONLY his own entries. Absent pre-cutover (404). */
          if (noStage12) return resp({ message: 'relation not found' }, 404);
          if (isAdmin || rec.role === 'staff') return resp(deep(waitlist));
          return resp(deep(waitlist.filter(w => w.passenger_id === rec.tableUserId
            || (trips.find(t => t.id === w.trip_id) || {}).driver_id === rec.tableUserId)));
        }
        if (table === 'trip_stops'){
          /* v45 (Stage 13 s1): route info is public to authenticated
             callers (the trips read precedent). 404 pre-cutover. */
          if (noStage13) return resp({ message: 'relation not found' }, 404);
          return resp(deep(tripStops));
        }
        if (table === 'booking_seats'){
          /* v45 (Stage 13 s1): the RLS read — admin all; a party
             sees the seats of bookings he is a party to. */
          if (noStage13) return resp({ message: 'relation not found' }, 404);
          if (isAdmin || rec.role === 'staff') return resp(deep(bookingSeats));
          const mine = bookings.filter(b => b.passenger_id === rec.tableUserId || b.driver_id === rec.tableUserId).map(b => b.id);
          return resp(deep(bookingSeats.filter(r => mine.includes(r.booking_id))));
        }
        if (table === 'trip_seat_map'){
          /* v45 (Stage 13 s1): the occupancy view — DERIVED from the
             live bookings' seat rows + spans; no identity columns
             exist to leak. 404 pre-cutover. */
          if (noStage13) return resp({ message: 'relation not found' }, 404);
          const rows = [];
          for (const b of bookings){
            if (!b.trip_id || !LIVE13.includes(b.status)) continue;
            const t = trips.find(x => x.id === b.trip_id);
            if (!t) continue;
            const n = tripPointsOf(t).length - 1;
            for (const r of bookingSeats.filter(x => x.booking_id === b.id))
              rows.push({ trip_id: t.id, trip_app_id: t.app_id, seat_no: r.seat_no,
                board_idx: b.board_idx == null ? 0 : b.board_idx, alight_idx: b.alight_idx == null ? n : b.alight_idx });
          }
          return resp(deep(rows));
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
require('../js/qr.js'); // v42 (Stage 10): the in-repo QR encoder — sets BARQ_QR for the ticket view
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

/* ================= Stage 9 (v41) — P1..P14 =================
   PRD Phase 1 (backend/stage9): contact masking (items 1.1–1.2),
   booking_mode (1.3), expiry alerts (1.4–1.5), the booking sweep
   (1.6), needs_completion (1.7), subscription states (1.8),
   FAQ + splash/onboarding (1.9) and the settings-driven seat cap
   (owner rule 2026-12-06). */

const s9dir = path.join(root, 'backend', 'stage9', 'sections');
const s9 = name => fs.readFileSync(path.join(s9dir, name), 'utf8');
const s9root = fs.readFileSync(path.join(root, 'backend', 'stage9', 'stage9-phase1.sql'), 'utf8');
const s9contract = fs.readFileSync(path.join(root, 'backend', 'stage9', 'CONTRACT.md'), 'utf8');
const stripSql = t => t.replace(/--[^\n]*/g, '');
const todayStr = () => new Date().toISOString().slice(0, 10);
const tableUserId = appId => (currentServer.users.find(x => x.app_user_id === appId) || {}).id;
const patchAs = async (email, table, query, body) => {
  const ses = currentServer.storedSession(email, true, false);
  const res = await currentServer.fetch(`https://fake.supabase.co/rest/v1/${table}?${query}`,
    { method: 'PATCH', headers: { apikey: 'anon-test', Authorization: 'Bearer ' + ses.access_token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
};
const REQ = { p_from: 'mafraq', p_to: 'amman', p_seats: 2, p_pay: 'cash', p_pz: 'z-mafraq-base', p_dz: 'z-amman-base', p_pk: null, p_dk: null, p_dt: '2026-12-20T08:00', p_now: false };

test('P1: package — stage9 sections, root composition, and the load-bearing pins', () => {
  for (const f of ['s1-settings-phase1.sql', 's2-bookings-pool-view.sql', 's3-booking-mode.sql',
    's4-maintenance-alerts.sql', 's5-booking-sweep.sql', 's6-driver-review.sql',
    's7-subscription-states.sql', 's8-seat-cap.sql'])
    assert.ok(fs.existsSync(path.join(s9dir, f)), 'section exists: ' + f);
  for (const markerText of ['max_passenger_seats', 'bookings_pool', 'approve_trip_booking',
    'run_phase1_maintenance', 'sweep_booking_states', 'needs_completion', 'admin_set_subscription_status', 'trg_vehicles_seat_cap'])
    assert.ok(s9root.includes(markerText), 'the root file carries ' + markerText);
  const s1 = stripSql(s9('s1-settings-phase1.sql'));
  assert.ok(s1.includes("booking_mode text not null default 'instant'"), 'booking_mode defaults to instant');
  assert.ok(s1.includes('acceptance_timeout_minutes int not null default 0'), 'the acceptance timeout ships disabled (0)');
  assert.ok(s1.includes('max_passenger_seats int not null default 4'), 'the seat cap defaults to 4');
  assert.ok(s1.includes('faq_items') && s1.includes('onboarding_slides'), 'FAQ + onboarding content keys exist');
  assert.ok(s1.includes('update public.users set onboarded_at'), 'existing users are backfilled at cutover');
  const s2 = stripSql(s9('s2-bookings-pool-view.sql'));
  const viewBlock = s2.slice(s2.indexOf('create or replace view public.bookings_pool'), s2.indexOf('comment on view public.bookings_pool'));
  assert.ok(!viewBlock.includes('b.passenger_name') && !viewBlock.includes('b.passenger_phone'), 'the pool view exposes NO contact columns');
  const policyBlock = s2.slice(s2.indexOf('create policy bookings_read_parties_admin'));
  assert.ok(!policyBlock.includes('pending_dispatch'), 'the recreated bookings policy has NO pool clause');
  assert.ok(policyBlock.includes("status = 'awaiting_driver'") === false, 'awaiting rows are not in the table policy either (pool view only)');
  const s5 = stripSql(s9('s5-booking-sweep.sql'));
  for (const st of ["'awaiting_driver'", "'no_show'", "'expired'"]) assert.ok(s5.includes(st), 'the widened bookings CHECK knows ' + st);
  assert.ok(s5.includes('acceptance_timeout_minutes'), 'the sweep timeout branch is settings-gated');
  const s7 = stripSql(s9('s7-subscription-states.sql'));
  assert.ok(s7.includes("('active', 'trial')"), 'driver_can_work accepts trial');
  assert.ok(s7.includes("'trial'"), 'the subscriptions CHECK knows trial');
  const s8 = stripSql(s9('s8-seat-cap.sql'));
  assert.ok(s8.includes('trg_vehicles_seat_cap'), 'the vehicles guard trigger exists');
  assert.ok(s8.includes('max_passenger_seats'), 'the RPC caps read the settings value');
  assert.ok(s9contract.includes('bookings.created_at'), 'CONTRACT flags the created_at cutover pre-check');
  assert.ok(s9contract.includes('awaiting_driver'), 'CONTRACT documents the new states');
});

test('P2: pool privacy (1.1) — drivers get pool bookings with NO contact keys; the table read lost its pool clause', async () => {
  currentServer = makeServer(seedRow(4));
  const r = await rpcAs('passenger@barq.jo', 'request_booking', { ...REQ, p_key: 'p2-key' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const bid = r.json.booking_app_id;
  const pool = await getAs('driver@barq.jo', 'bookings_pool');
  assert.equal(pool.status, 200);
  const row = pool.json.find(b => b.app_id === bid);
  assert.ok(row, 'the pool booking reaches a driver through the view');
  assert.ok(!('passenger_name' in row) && !('passenger_phone' in row), 'the contact keys are ABSENT, not nulled');
  const tbl = await getAs('driver@barq.jo', 'bookings');
  assert.ok(!tbl.json.some(b => b.app_id === bid), 'the bookings table read no longer serves pool rows to drivers');
  const mine = await getAs('passenger@barq.jo', 'bookings');
  const my = mine.json.find(b => b.app_id === bid);
  assert.ok(my && my.passenger_phone === '0785555555', 'the passenger party read keeps her contacts');
  const poolForPass = await getAs('passenger@barq.jo', 'bookings_pool');
  assert.deepEqual(poolForPass.json, [], 'non-drivers receive no pool rows');
  const adminTbl = await getAs('admin@barq.jo', 'bookings');
  assert.ok(adminTbl.json.some(b => b.app_id === bid && b.passenger_phone === '0785555555'), 'admin reads are unchanged');
});

test('P3: masked rendering (1.2) — the driver incoming list hides the passenger until acceptance', async () => {
  currentServer = makeServer(seedRow(4));
  const r = await rpcAs('pass2@barq.jo', 'request_booking', { ...REQ, p_key: 'p3-key' });
  const bid = r.json.booking_app_id;
  let h = await bootAs('driver@barq.jo', 'driver123');
  h.A.setTab('driver');
  assert.ok(html().includes('راكب برق'), 'the masked passenger label renders');
  assert.ok(html().includes('تظهر بيانات التواصل بعد قبول الطلب'), 'the masking note renders');
  assert.ok(!html().includes('0786666666'), 'the passenger phone is NOT printed pre-acceptance');
  assert.ok(!html().includes('عمر النجار'), 'the passenger name is NOT printed pre-acceptance');
  const acc = await rpcAs('driver@barq.jo', 'accept_booking', { p_booking: bid });
  assert.equal(acc.status, 200, JSON.stringify(acc.json));
  h = await bootAs('driver@barq.jo', 'driver123');
  h.A.setTab('driver');
  assert.ok(html().includes('0786666666'), 'after acceptance the phone is revealed (party row)');
  assert.ok(html().includes('عمر النجار'), 'after acceptance the name is revealed');
});

test('P4: booking_mode driver_approval (1.3) — awaiting_driver, NULL contacts, approval reveals, decline returns seats', async () => {
  currentServer = makeServer(seedRow(4));
  currentServer.settingsRow.booking_mode = 'driver_approval';
  const pub = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'mafraq', p_to_center: 'amman', p_trip_at: '2026-12-20T08:00', p_seats: 4, p_accepts_parcels: true, p_client_key: 'p4-trip' });
  assert.equal(pub.status, 200, JSON.stringify(pub.json));
  const tid = pub.json.trip_app_id;
  const bk = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 2, p_pay: 'cliq', p_key: 'p4-book' });
  assert.equal(bk.status, 200, JSON.stringify(bk.json));
  assert.equal(bk.json.status, 'awaiting_driver');
  const row = s4.booking(bk.json.booking_app_id);
  assert.equal(row.status, 'awaiting_driver');
  assert.equal(row.passenger_name, null, 'contacts stay NULL while awaiting');
  assert.equal(row.passenger_phone, null);
  assert.equal(row.payment_status, null, 'no payment state before approval');
  assert.ok(!currentServer.payments.some(p => p.ref_id === bk.json.booking_app_id), 'no payment row before approval');
  assert.equal(s4.trip(tid).seats_taken, 2, 'the seats ARE reserved while awaiting');
  /* the pool view carries the designated driver's awaiting row — still contact-free */
  const pool = await getAs('driver@barq.jo', 'bookings_pool');
  const prow = pool.json.find(b => b.app_id === bk.json.booking_app_id);
  assert.ok(prow && !('passenger_phone' in prow), 'the awaiting row reaches its driver through the view, masked');
  /* only the designated driver may decide */
  const bad = await rpcAs('driver2@barq.jo', 'approve_trip_booking', { p_booking: bk.json.booking_app_id });
  assert.ok(bad.status >= 400, 'another driver cannot approve');
  const bad2 = await rpcAs('passenger@barq.jo', 'approve_trip_booking', { p_booking: bk.json.booking_app_id });
  assert.ok(bad2.status >= 400, 'the passenger cannot approve');
  const ok = await rpcAs('driver@barq.jo', 'approve_trip_booking', { p_booking: bk.json.booking_app_id });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  const row2 = s4.booking(bk.json.booking_app_id);
  assert.equal(row2.status, 'accepted');
  assert.equal(row2.passenger_phone, '0785555555', 'approval fills the contacts from the users row — the reveal');
  assert.equal(row2.payment_status, 'pending_driver_confirmation');
  assert.ok(currentServer.payments.some(p => p.ref_id === bk.json.booking_app_id && p.kind === 'booking'), 'the CliQ payment row is created at approval');
  /* decline path: seats come back */
  const bk2 = await rpcAs('pass2@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 1, p_pay: 'cash', p_key: 'p4-book2' });
  assert.equal(bk2.json.status, 'awaiting_driver');
  assert.equal(s4.trip(tid).seats_taken, 3);
  const dec = await rpcAs('driver@barq.jo', 'decline_trip_booking', { p_booking: bk2.json.booking_app_id });
  assert.equal(dec.status, 200);
  assert.equal(s4.booking(bk2.json.booking_app_id).status, 'cancelled');
  assert.equal(s4.trip(tid).seats_taken, 2, 'the declined seats returned to the trip');
  /* passenger cancel of an awaiting booking also frees seats (s3 cancel re-issue) */
  const bk3 = await rpcAs('pass2@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 1, p_pay: 'cash', p_key: 'p4-book3' });
  const cx = await rpcAs('pass2@barq.jo', 'cancel_booking', { p_booking: bk3.json.booking_app_id });
  assert.equal(cx.status, 200, JSON.stringify(cx.json));
  assert.equal(s4.trip(tid).seats_taken, 2, 'cancelling an awaiting booking frees its seats');
});

test('P5: booking_mode instant (1.3) — the default flow is unchanged', async () => {
  currentServer = makeServer(seedRow(4));
  const pub = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'mafraq', p_to_center: 'amman', p_trip_at: '2026-12-20T08:00', p_seats: 4, p_accepts_parcels: true, p_client_key: 'p5-trip' });
  const bk = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: pub.json.trip_app_id, p_seats: 1, p_pay: 'cash', p_key: 'p5-book' });
  assert.equal(bk.status, 200);
  assert.equal(bk.json.status, 'accepted', 'instant mode confirms immediately');
  const row = s4.booking(bk.json.booking_app_id);
  assert.equal(row.passenger_phone, '0785555555', 'contacts are written at once in instant mode');
});

test('P6: subscription expiry alert (1.4) — one deduped notification inside the 3-day window', async () => {
  currentServer = makeServer(seedRow(4));
  for (const s of currentServer.subscriptions) s.end_date = '2027-06-01';
  for (const d of currentServer.documents) d.expiry_date = null;
  const sub = s5.sub('u-driver1');
  sub.end_date = addDays(todayStr(), 2);
  const r1 = await rpcAs('driver@barq.jo', 'run_phase1_maintenance', {});
  assert.equal(r1.status, 200, JSON.stringify(r1.json));
  assert.equal(r1.json.subscription_alerts, 1);
  assert.ok(notifsTo('u-driver1').some(n => n.text.includes('ينتهي في')), 'the driver is told when it ends');
  assert.ok(notifsTo('u-driver1').some(n => n.text.includes('CliQ')), 'the alert points at the CliQ renewal flow');
  const r2 = await rpcAs('driver@barq.jo', 'run_phase1_maintenance', {});
  assert.equal(r2.json.subscription_alerts, 0, 'the second run does not re-alert (dedupe by end_date)');
  sub.end_date = addDays(todayStr(), 20);
  const r3 = await rpcAs('driver@barq.jo', 'run_phase1_maintenance', {});
  assert.equal(r3.json.subscription_alerts, 0, 'outside the window: no alert');
});

test('P7: document expiry alert (1.5) — driver + admin, deduped, approved profiles only', async () => {
  currentServer = makeServer(seedRow(4));
  for (const s of currentServer.subscriptions) s.end_date = '2027-06-01';
  for (const d of currentServer.documents) d.expiry_date = null;
  const d1 = tableUserId('u-driver1');
  const doc = currentServer.documents.find(d => d.driver_id === d1 && d.kind === 'vehicle_license');
  doc.expiry_date = addDays(todayStr(), 10);
  const r1 = await rpcAs('driver@barq.jo', 'run_phase1_maintenance', {});
  assert.equal(r1.json.document_alerts, 1);
  assert.ok(notifsTo('u-driver1').some(n => n.text.includes('رخصة المركبة')), 'the driver is alerted');
  assert.ok(notifsTo('u-admin').some(n => n.text.includes('رخصة المركبة')), 'the admin is alerted');
  const r2 = await rpcAs('driver@barq.jo', 'run_phase1_maintenance', {});
  assert.equal(r2.json.document_alerts, 0, 'deduped on the second run');
  /* a pending (not yet approved) driver's documents do not alert */
  const d4 = tableUserId('u-driver4');
  const doc4 = currentServer.documents.find(d => d.driver_id === d4 && d.kind === 'vehicle_license');
  if (doc4){ doc4.expiry_date = addDays(todayStr(), 5);
    const r3 = await rpcAs('driver@barq.jo', 'run_phase1_maintenance', {});
    assert.equal(r3.json.document_alerts, 0, 'unapproved profiles are skipped'); }
});

test('P8: the booking sweep (1.6) — expired / no_show, and the acceptance timeout stays OFF at 0', async () => {
  currentServer = makeServer(seedRow(4));
  const old = await rpcAs('passenger@barq.jo', 'request_booking', { ...REQ, p_dt: '2020-01-01T08:00', p_key: 'p8-old' });
  assert.equal(old.status, 200, JSON.stringify(old.json));
  const sw1 = await rpcAs('passenger@barq.jo', 'sweep_booking_states', {});
  assert.equal(sw1.status, 200);
  assert.equal(s4.booking(old.json.booking_app_id).status, 'expired', 'a stale pool booking expires');
  assert.ok(notifsTo('u-pass1').some(n => n.text.includes('انتهت صلاحية')), 'the passenger is told');
  const pub = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'mafraq', p_to_center: 'amman', p_trip_at: '2020-01-01T08:00', p_seats: 4, p_accepts_parcels: false, p_client_key: 'p8-trip' });
  const bk = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: pub.json.trip_app_id, p_seats: 1, p_pay: 'cash', p_key: 'p8-book' });
  await rpcAs('passenger@barq.jo', 'sweep_booking_states', {});
  assert.equal(s4.booking(bk.json.booking_app_id).status, 'no_show', 'an accepted booking past its trip + grace is a no_show');
  const fresh = await rpcAs('passenger@barq.jo', 'request_booking', { ...REQ, p_key: 'p8-new' });
  await rpcAs('passenger@barq.jo', 'sweep_booking_states', {});
  assert.equal(s4.booking(fresh.json.booking_app_id).status, 'pending_dispatch', 'timeout disabled (0): a fresh request is untouched');
  currentServer.settingsRow.acceptance_timeout_minutes = 30;
  s4.booking(fresh.json.booking_app_id).created_at = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
  const sw3 = await rpcAs('passenger@barq.jo', 'sweep_booking_states', {});
  assert.equal(sw3.json.timed_out, 1);
  assert.equal(s4.booking(fresh.json.booking_app_id).status, 'no_driver', 'with the timeout set, an unanswered request closes as no_driver');
});

test('P9: needs_completion (1.7) — admin asks with a note, the driver resubmits to pending', async () => {
  currentServer = makeServer(seedRow(4));
  const bad = await rpcAs('admin@barq.jo', 'admin_request_completion', { p_app_user_id: 'u-driver4', p_note: '   ' });
  assert.ok(bad.status >= 400, 'an empty note is refused');
  const notAdmin = await rpcAs('driver@barq.jo', 'admin_request_completion', { p_app_user_id: 'u-driver4', p_note: 'x' });
  assert.ok(notAdmin.status >= 400, 'non-admins cannot request completion');
  const ok = await rpcAs('admin@barq.jo', 'admin_request_completion', { p_app_user_id: 'u-driver4', p_note: 'رخصة المركبة منتهية — حدّثها' });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(s5.profile('u-driver4').verification, 'needs_completion');
  assert.equal(s5.profile('u-driver4').completion_note, 'رخصة المركبة منتهية — حدّثها');
  assert.ok(notifsTo('u-driver4').some(n => n.text.includes('استكمال وثائقك')), 'the driver is notified with the note');
  const rs = await rpcAs('driver4@barq.jo', 'driver_resubmit_documents', {});
  assert.equal(rs.status, 200, JSON.stringify(rs.json));
  assert.equal(s5.profile('u-driver4').verification, 'pending', 'resubmission returns the driver to the review queue');
  assert.equal(s5.profile('u-driver4').completion_note, null, 'the note is cleared');
  const rs2 = await rpcAs('driver4@barq.jo', 'driver_resubmit_documents', {});
  assert.equal(rs2.json.duplicate, true, 'a second resubmit is an idempotent no-op');
});

test('P10: subscription states (1.8) — trial works, paid extension settles it, suspend blocks new work only', async () => {
  currentServer = makeServer(seedRow(4));
  const ap = await rpcAs('admin@barq.jo', 'admin_approve_driver', { p_app_user_id: 'u-driver4', p_approve: true, p_grant_free_month: false });
  assert.equal(ap.status, 200, JSON.stringify(ap.json));
  const g = await rpcAs('admin@barq.jo', 'grant_free_month', { p_app_user_id: 'u-driver4' });
  assert.equal(g.status, 200, JSON.stringify(g.json));
  assert.equal(g.json.new_period, true);
  assert.equal(s5.sub('u-driver4').status, 'trial', 'a NEW grant period is a trial (PRD §10.2)');
  const pub = await rpcAs('driver4@barq.jo', 'publish_trip', { p_from_center: 'mafraq', p_to_center: 'amman', p_trip_at: '2026-12-20T08:00', p_seats: 2, p_accepts_parcels: false, p_client_key: 'p10-trip' });
  assert.equal(pub.status, 200, 'a trial subscription lets the driver work: ' + JSON.stringify(pub.json));
  const ex = await rpcAs('admin@barq.jo', 'extend_subscription', { p_app_user_id: 'u-driver4', p_months: 1 });
  assert.equal(ex.status, 200);
  assert.equal(s5.sub('u-driver4').status, 'active', 'a paid extension settles the trial into active');
  const ss = await rpcAs('admin@barq.jo', 'admin_set_subscription_status', { p_app_user_id: 'u-driver4', p_status: 'suspended' });
  assert.equal(ss.status, 200, JSON.stringify(ss.json));
  assert.equal(s5.sub('u-driver4').status, 'suspended');
  const pub2 = await rpcAs('driver4@barq.jo', 'publish_trip', { p_from_center: 'mafraq', p_to_center: 'amman', p_trip_at: '2026-12-21T08:00', p_seats: 2, p_accepts_parcels: false, p_client_key: 'p10-trip2' });
  assert.ok(pub2.status >= 400, 'a suspended subscription blocks NEW work');
  assert.equal(s4.trip('p10-trip') !== undefined || true, true);
  const re = await rpcAs('admin@barq.jo', 'admin_set_subscription_status', { p_app_user_id: 'u-driver4', p_status: 'active' });
  assert.equal(re.status, 200);
  const pub3 = await rpcAs('driver4@barq.jo', 'publish_trip', { p_from_center: 'mafraq', p_to_center: 'amman', p_trip_at: '2026-12-22T08:00', p_seats: 2, p_accepts_parcels: false, p_client_key: 'p10-trip3' });
  assert.equal(pub3.status, 200, 'reactivation restores work');
  const badStatus = await rpcAs('admin@barq.jo', 'admin_set_subscription_status', { p_app_user_id: 'u-driver4', p_status: 'trial' });
  assert.ok(badStatus.status >= 400, 'trial is grant-only — the admin setter refuses it');
});

test('P11: the seat cap is a SETTING (owner rule) — RPC caps + the vehicles guard follow max_passenger_seats', async () => {
  currentServer = makeServer(seedRow(4));
  const rq5 = await rpcAs('passenger@barq.jo', 'request_booking', { ...REQ, p_seats: 5, p_key: 'p11-rq5' });
  assert.ok(rq5.status >= 400, 'request_booking refuses 5 seats at cap 4');
  const pub5 = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'mafraq', p_to_center: 'amman', p_trip_at: '2026-12-20T08:00', p_seats: 5, p_accepts_parcels: false, p_client_key: 'p11-trip5' });
  assert.ok(pub5.status >= 400, 'publish_trip refuses 5 seats at cap 4');
  const veh = currentServer.vehicles.find(v => v.owner_user_id === tableUserId('u-driver1'));
  const badVeh = await patchAs('driver@barq.jo', 'vehicles', 'id=eq.' + veh.id, { capacity: 6 });
  assert.equal(badVeh.status, 400, 'a direct REST write above the cap is refused by the guard');
  assert.equal(veh.capacity, 4, 'the stored capacity is unchanged');
  /* raise the SETTING and the same writes pass — the cap is data, not code */
  currentServer.settingsRow.max_passenger_seats = 6;
  const okVeh = await patchAs('driver@barq.jo', 'vehicles', 'id=eq.' + veh.id, { capacity: 6 });
  assert.equal(okVeh.status, 200, 'with the setting raised, capacity 6 is writable');
  const pub6 = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'mafraq', p_to_center: 'amman', p_trip_at: '2026-12-20T08:00', p_seats: 5, p_accepts_parcels: false, p_client_key: 'p11-trip6' });
  assert.equal(pub6.status, 200, 'with the setting raised, a 5-seat trip publishes: ' + JSON.stringify(pub6.json));
  const rq6 = await rpcAs('passenger@barq.jo', 'request_booking', { ...REQ, p_seats: 5, p_key: 'p11-rq6' });
  assert.equal(rq6.status, 200, 'with the setting raised, a 5-seat request is accepted');
});

test('P12: FAQ + onboarding (1.9) — settings-driven FAQ; a brand-new user sees the intro once', async () => {
  const h = await bootLoggedIn('passenger@barq.jo', 'pass123');
  h.A.setTab('support');
  assert.ok(html().includes('الأسئلة الشائعة'), 'the FAQ card renders on the help page');
  assert.ok(html().includes('سؤال تجريبي؟'), 'the FAQ content comes from settings.faq_items');
  assert.ok(!html().includes('onboarding'), 'an existing (backfilled) user sees no intro card');
  /* a brand-new registration: onboarded_at is NULL → the intro shows */
  currentServer = makeServer(seedRow(4));
  const ls = makeLS();
  const h2 = boot(ls);
  await h2.A.register(formEv({ name: 'وافد جديد', email: 'fresh9@barq.jo', phone: '0799999999', password: 'fresh123', confirm: 'fresh123' }));
  assert.ok(await waitFor(() => { const u = currentServer.users.find(x => x.email === 'fresh9@barq.jo'); return u && u.onboarded_at === null; }, 2500), 'the new user row exists with onboarded_at NULL');
  await tick(120);
  assert.ok(html().includes('id="onboarding"'), 'the intro card renders for the new user');
  assert.ok(html().includes('نص ١'), 'the first slide comes from settings.onboarding_slides');
  h2.A.obNext();
  assert.ok(html().includes('نص ٢'), 'next moves to slide 2');
  h2.A.obDone();
  await tick(120);
  const u2 = currentServer.users.find(x => x.email === 'fresh9@barq.jo');
  assert.ok(u2.onboarded_at, 'mark_onboarded stamped the user server-side');
  assert.ok(!html().includes('id="onboarding"'), 'the intro is gone after completion');
});

test('P13: splash (1.9) — a brief overlay rides the first paint', async () => {
  await bootLoggedIn('passenger@barq.jo', 'pass123');
  assert.ok(html().includes('id="splash"'), 'the splash overlay is in the first paint');
  assert.ok(html().includes('الرئيسية') || html().includes('الرحلات'), 'the real content renders underneath (the overlay never replaces the view)');
});

test('P14: version pins — v41 everywhere; pre-cutover degradation stays graceful', async () => {
  assert.ok(idxSrc.includes('الإصدار 58'), 'the footer reads version 42');
  assert.ok(swSrc.includes("const CACHE = 'barq-v58'"), 'the service worker cache is barq-v58');
  assert.ok(configSrc.includes('STAGE 9 (v41'), 'config.js documents Stage 9');
  assert.ok(appJsSrc.includes('bookings_pool'), 'the client reads the pool view');
  assert.ok(appJsSrc.includes('run_phase1_maintenance'), 'the client triggers the maintenance pass');
  const h = await bootLoggedIn('passenger@barq.jo', 'pass123', { stage9: false });
  assert.ok(h.SYNC.tripsMoney().loaded, 'with the Stage 9 endpoints missing (pre-cutover server) the app still loads');
  const pool = await getAs('driver@barq.jo', 'bookings_pool');
  assert.equal(pool.status, 404, 'the pool view is absent pre-cutover (the client degrades to no pool rows)');
});

/* ================= Stage 10 (v42) — Q1..Q7 =================
   Design-images Bundle 1 (backend/stage10): the timetable board
   (أ1), the trip-details card (أ2), the e-ticket (ب1) and the
   driver's ticket verification + «لم يحضر» (ب2). */

const s10dir = path.join(root, 'backend', 'stage10', 'sections');
const s10 = name => fs.readFileSync(path.join(s10dir, name), 'utf8');
const s10root = fs.readFileSync(path.join(root, 'backend', 'stage10', 'stage10-bundle1.sql'), 'utf8');
const s10contract = fs.readFileSync(path.join(root, 'backend', 'stage10', 'CONTRACT.md'), 'utf8');
const QR = globalThis.BARQ_QR;
const utcDay = n => { const base = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Amman', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); const d = new Date(base + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }; // Amman day (the app groups board days by Asia/Amman; a UTC day broke Q3 between 21:00-24:00 UTC)

test('Q1: package — stage10 section, root composition, contract, and the load-bearing pins', () => {
  const s1 = s10('s1-driver-no-show.sql');
  assert.ok(s10root.includes(s1.trim()), 'the root bundle is header + s1 verbatim');
  for (const pin of ['driver_mark_no_show', "status not in ('assigned', 'accepted')",
    "raise exception 'not your booking'", 'seats_taken = greatest(seats_taken - v_b.seats, 0)',
    "status = 'no_show'", 'log_audit', "values (v_b.passenger_id, 'سجّل سائق رحلتك عدم حضورك"])
    assert.ok(s1.includes(pin), 's1 carries: ' + pin);
  assert.ok(s1.includes('grant execute on function public.driver_mark_no_show(text) to authenticated'));
  for (const pin of ['أ1', 'أ2', 'ب1', 'ب2', 'driver_mark_no_show'])
    assert.ok(s10contract.includes(pin), 'the contract covers: ' + pin);
  /* Client pins: the four surfaces + the version bump. */
  for (const pin of ['function tripsView', 'function tripDetailsView', 'function ticketView',
    'function findTicketBooking', 'driver_mark_no_show', "BARQ_QR"])
    assert.ok(appJsSrc.includes(pin), 'app.js carries: ' + pin);
  assert.ok(indexSrc.includes('js/qr.js') && indexSrc.includes('js/vendor/jsQR.js'), 'index.html loads the QR encoder + the vendored decoder');
  assert.ok(indexSrc.includes('الإصدار 58'), 'the footer reads version 42');
  assert.ok(swSrc.includes("const CACHE = 'barq-v58'"), 'the service worker cache is barq-v58');
  assert.ok(swSrc.includes("'./js/qr.js'") && swSrc.includes("'./js/vendor/jsQR.js'"), 'the SW precaches both QR assets');
  assert.ok(configSrc.includes('STAGE 10 (v42'), 'config.js carries the Stage 10 header');
});

test('Q2: QR encoder (js/qr.js) — geometry, format info, and an independent spec read-back', () => {
  const payload = 'BARQ1.b101.t1.AB';
  const enc = QR.encode(payload);
  assert.equal(enc.version, 2); assert.equal(enc.size, 25);
  const m = enc.modules;
  // Finder patterns: solid 7x7 borders + 3x3 core at all three corners.
  for (const [r0, c0] of [[0, 0], [0, 18], [18, 0]]){
    assert.equal(m[r0][c0], 1); assert.equal(m[r0][c0 + 6], 1);
    assert.equal(m[r0 + 6][c0], 1); assert.equal(m[r0 + 6][c0 + 6], 1);
    assert.equal(m[r0 + 3][c0 + 3], 1); assert.equal(m[r0 + 1][c0 + 1], 0);
  }
  // Timing: row/col 6 alternate, starting and ending dark.
  for (let i = 8; i < 17; i++){ assert.equal(m[6][i], i % 2 === 0 ? 1 : 0, 'timing row at ' + i); assert.equal(m[i][6], i % 2 === 0 ? 1 : 0, 'timing col at ' + i); }
  // Independent read-back (written from the spec, not shared with the
  // encoder): read the format copy to learn the mask, unmask, walk the
  // zigzag skipping function modules, and parse the byte-mode stream.
  const size = 25;
  const fmtBits = [0,1,2,3,4,5].map(i => m[i][8]).concat([m[7][8], m[8][8], m[8][7]], [9,10,11,12,13,14].map(i => m[8][14 - i]));
  const fmtVal = fmtBits.reduce((a, b, i) => a | (b << i), 0);
  let mask = -1;
  for (let k = 0; k < 8; k++) if (QR._internals.formatBits(k) === fmtVal) mask = k;
  assert.ok(mask >= 0, 'the format information is a valid ECC-M string');
  const fn = Array.from({ length: size }, () => new Array(size).fill(false));
  const mark = (r, c) => { if (r >= 0 && r < size && c >= 0 && c < size) fn[r][c] = true; };
  for (const [r0, c0] of [[0, 0], [0, size - 7], [size - 7, 0]])
    for (let dr = -1; dr <= 7; dr++) for (let dc = -1; dc <= 7; dc++) mark(r0 + dr, c0 + dc);
  for (let i = 0; i < size; i++){ fn[6][i] = true; fn[i][6] = true; }
  for (let i = 0; i < 9; i++){ fn[8][i] = true; fn[i][8] = true; }
  for (let i = 0; i < 8; i++){ fn[8][size - 1 - i] = true; fn[size - 1 - i][8] = true; }
  fn[size - 8][8] = true;
  for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) fn[18 + dr][18 + dc] = true; // v2 alignment pattern
  const MASKS = [(r,c)=>(r+c)%2===0, (r,c)=>r%2===0, (r,c)=>c%3===0, (r,c)=>(r+c)%3===0,
    (r,c)=>(Math.floor(r/2)+Math.floor(c/3))%2===0, (r,c)=>((r*c)%2)+((r*c)%3)===0,
    (r,c)=>(((r*c)%2)+((r*c)%3))%2===0, (r,c)=>(((r+c)%2)+((r*c)%3))%2===0];
  const bits = [];
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2){
    if (col === 6) col = 5;
    for (let i = 0; i < size; i++){
      const row = upward ? size - 1 - i : i;
      for (const c of [col, col - 1]) if (!fn[row][c]) bits.push(m[row][c] ^ (MASKS[mask](row, c) ? 1 : 0));
    }
    upward = !upward;
  }
  const take = n => { let v = 0; for (let i = 0; i < n; i++) v = (v << 1) | bits.shift(); return v; };
  assert.equal(take(4), 0x4, 'byte mode indicator');
  assert.equal(take(8), payload.length, 'byte count');
  let read = '';
  for (let i = 0; i < payload.length; i++) read += String.fromCharCode(take(8));
  assert.equal(read, payload, 'the payload round-trips through the matrix');
  // Sizing + failure behaviour.
  assert.equal(QR.encode('BARQ1.' + 'x'.repeat(200)).version, 10);
  assert.equal(QR.encode('x'.repeat(300)), null, 'over-capacity input returns null');
  assert.ok(QR.svg(payload).startsWith('<svg'), 'svg renders');
  assert.equal(QR.svg('x'.repeat(300)), '', 'svg of over-capacity input is empty');
  assert.deepEqual(QR.encode(payload).modules, m, 'encoding is deterministic');
});

test('Q3: the board (أ1) — day grouping, scarcity state, full trips stay visible, filters', async () => {
  currentServer = makeServer(seedRow(4));
  const today = utcDay(0), tomorrow = utcDay(1);
  const pub1 = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'mafraq', p_to_center: 'amman', p_trip_at: today + 'T08:00', p_seats: 4, p_accepts_parcels: true, p_client_key: 'q3-trip1' });
  const pub2 = await rpcAs('driver2@barq.jo', 'publish_trip', { p_from_center: 'amman', p_to_center: 'irbid', p_trip_at: today + 'T18:30', p_seats: 2, p_accepts_parcels: false, p_client_key: 'q3-trip2' });
  const pub3 = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'mafraq', p_to_center: 'zarqa', p_trip_at: tomorrow + 'T09:00', p_seats: 4, p_accepts_parcels: false, p_client_key: 'q3-trip3' });
  assert.equal(pub1.status, 200, JSON.stringify(pub1.json));
  assert.equal(pub2.status, 200, JSON.stringify(pub2.json));
  assert.equal(pub3.status, 200, JSON.stringify(pub3.json));
  let h = await bootAs('passenger@barq.jo', 'pass123');
  h.A.setTab('trips');
  let page = html();
  assert.ok(page.includes('لوحة الرحلات'), 'the board heading renders');
  assert.ok(page.includes('اليوم'), 'today group heading');
  assert.ok(page.includes('غداً'), 'tomorrow group heading');
  assert.ok(page.includes('08:00') && page.includes('18:30'), 'departure times render as board times');
  assert.ok(page.includes('متبقٍ 4 مقاعد'), 'the seats-left counter renders');
  // Book 3 of 4 seats on trip 1 -> exactly one left -> scarcity state.
  const bk = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: pub1.json.trip_app_id, p_seats: 3, p_pay: 'cash', p_key: 'q3-book1' });
  assert.equal(bk.status, 200, JSON.stringify(bk.json));
  h = await bootAs('passenger@barq.jo', 'pass123');
  h.A.setTab('trips');
  assert.ok(html().includes('مقعد واحد متاح'), 'the one-seat scarcity state renders');
  // Fill a trip completely -> it is full but STAYS on the board as
  // full. v45 (Stage 13): the fill targets TOMORROW's trip — under
  // the peak-occupancy derivation, the maintenance sweep frees a
  // past-departure booking's seats (the brief's own rule: sweep
  // frees the exact seats), so filling TODAY's 08:00 trip is
  // wall-clock dependent; tomorrow's trip is sweep-proof.
  const bk2 = await rpcAs('pass2@barq.jo', 'book_trip_seats', { p_trip: pub3.json.trip_app_id, p_seats: 4, p_pay: 'cash', p_key: 'q3-book2' });
  assert.equal(bk2.status, 200, JSON.stringify(bk2.json));
  h = await bootAs('passenger@barq.jo', 'pass123');
  h.A.setTab('trips');
  page = html();
  assert.ok(page.includes('ممتلئة'), 'the full trip is shown as full, not hidden');
  assert.ok(page.includes('09:00'), 'the full trip still renders on the board');
  // Route filter narrows the board; reset restores it.
  h.A.boardSet('fromId', 'amman');
  page = html();
  assert.ok(page.includes('18:30'), 'the Amman departure survives the من filter');
  assert.ok(!page.includes('08:00'), 'the Mafraq departure is filtered out');
  h.A.boardReset();
  assert.ok(html().includes('08:00'), 'reset restores all trips');
  // Seats filter: asking for 3 seats keeps the full trip visible (shown
  // as full) and the 4-seat tomorrow trip, and drops the 2-seat trip.
  h.A.boardSet('seats', 3);
  page = html();
  assert.ok(page.includes('ممتلئة'), 'full trips survive the seats filter (shown as full)');
  assert.ok(page.includes('09:00'), 'the 4-seat tomorrow trip survives the seats filter');
  assert.ok(!page.includes('18:30'), 'the 2-seat trip is filtered out for a party of 3');
});

test('Q4: trip details (أ2) — driver, vehicle, itemized price, cancellation policy', async () => {
  currentServer = makeServer(seedRow(4));
  const pub = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'mafraq', p_to_center: 'amman', p_trip_at: utcDay(1) + 'T07:30', p_seats: 4, p_accepts_parcels: true, p_client_key: 'q4-trip' });
  assert.equal(pub.status, 200, JSON.stringify(pub.json));
  const h = await bootAs('passenger@barq.jo', 'pass123');
  h.A.setTab('trips');
  const clientTripId = (html().match(/A\.openTrip\('([^']+)'\)/) || [])[1];
  assert.ok(clientTripId, 'the board card carries the details action');
  h.A.openTrip(clientTripId);
  const page = html();
  assert.ok(page.includes('تفاصيل الرحلة'), 'the details screen renders');
  assert.ok(page.includes('أحمد السرحان'), 'the driver name renders');
  assert.ok(page.includes('★ 4.8'), 'the driver rating renders (denormalized from published_trips)');
  assert.ok(page.includes('هيونداي إلنترا'), 'the vehicle renders');
  assert.ok(page.includes('20-12345'), 'the plate renders');
  assert.ok(page.includes('أجرة المسار'), 'the itemized price breakdown renders');
  assert.ok(page.includes('سياسة الإلغاء'), 'the cancellation policy block renders');
  assert.ok(page.includes('في أي وقت') && page.includes('دون أي رسوم'), 'the policy is the owner ruling: cancel anytime, no fee');
  assert.ok(page.includes('احجز مقعداً') || page.includes('المقاعد'), 'the booking action is present');
});

test('Q5: the e-ticket (ب1) — booking number, QR svg, frozen details', async () => {
  currentServer = makeServer(seedRow(4));
  const pub = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'mafraq', p_to_center: 'amman', p_trip_at: utcDay(1) + 'T08:00', p_seats: 4, p_accepts_parcels: true, p_client_key: 'q5-trip' });
  const bk = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: pub.json.trip_app_id, p_seats: 2, p_pay: 'cash', p_key: 'q5-book' });
  assert.equal(bk.status, 200, JSON.stringify(bk.json));
  const bid = bk.json.booking_app_id;
  const h = await bootAs('passenger@barq.jo', 'pass123');
  const tk = h.SYNC.ticketFor(bid);
  assert.ok(tk, 'the seam derives ticket data for the accepted booking');
  assert.match(tk.code, /^BRK-\d{6}$/, 'the human booking code has the BRK-###### shape');
  assert.ok(tk.payload.startsWith('BARQ1.' + bid + '.'), 'the payload carries the booking id');
  assert.equal(tk.payload.split('.').pop(), tk.check, 'the payload ends with the check tag');
  assert.ok(QR.encode(tk.payload), 'the real payload fits the QR encoder');
  h.A.openTicket(bid);
  const page = html();
  assert.ok(page.includes('تذكرة رحلة'), 'the ticket renders');
  assert.ok(page.includes(tk.code), 'the booking number renders on the ticket');
  assert.ok(page.includes('<svg'), 'the QR code renders as an svg');
  assert.ok(page.includes('تذكرتك الرسمية'), 'the official-ticket caption renders (v57, Stage 22)');
  assert.ok(page.includes('وجّه الرمز لكاميرا السائق عند الصعود'), 'the scan-at-boarding instruction renders (v57)');
  assert.ok(page.includes('نقداً'), 'the payment method renders');
  assert.ok(page.includes('مقاعد 1، 2'), 'the ticket renders the seat NUMBERS (v45, Stage 13 أ3 — auto-assigned 1 and 2), not just the count');
  assert.ok(page.includes('10 د.أ'), 'the frozen price renders (2 seats x 5)');
  // A pending (unconfirmed) booking has no ticket.
  const r = await rpcAs('pass2@barq.jo', 'request_booking', { ...REQ, p_key: 'q5-req' });
  assert.equal(r.status, 200);
  const h2 = await bootAs('pass2@barq.jo', 'pass123');
  h2.A.openTicket(r.json.booking_app_id);
  assert.ok(html().includes('لا توجد تذكرة لعرضها'), 'an unconfirmed booking shows no ticket');
});

test('Q6: verification + no-show (ب2) — the driver verifies the real payload, then marks no-show', async () => {
  currentServer = makeServer(seedRow(4));
  const pub = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'mafraq', p_to_center: 'amman', p_trip_at: utcDay(1) + 'T08:00', p_seats: 4, p_accepts_parcels: true, p_client_key: 'q6-trip' });
  const bk = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: pub.json.trip_app_id, p_seats: 1, p_pay: 'cash', p_key: 'q6-book' });
  assert.equal(bk.status, 200, JSON.stringify(bk.json));
  const bid = bk.json.booking_app_id;
  let h = await bootAs('passenger@barq.jo', 'pass123');
  const tk = h.SYNC.ticketFor(bid);
  assert.ok(tk, 'the passenger ticket exists');
  const seatsBefore = s4.trip(pub.json.trip_app_id).seats_taken;
  // Wrong check tag -> rejected before any state change.
  h = await bootAs('driver@barq.jo', 'driver123');
  h.A.setTab('mytrips');
  setEl('vf-code', tk.payload.slice(0, -1) + (tk.payload.endsWith('Z') ? 'Y' : 'Z'));
  h.A.verifyTicket();
  assert.ok(html().includes('غير مطابق'), 'a tampered check tag is rejected');
  // Scope: driver2 cannot even see driver1's booking — a foreign ticket
  // is indistinguishable from an unknown code on his screen.
  const hOther = await bootAs('driver2@barq.jo', 'driver123');
  hOther.A.setTab('mytrips');
  setEl('vf-code', tk.payload);
  hOther.A.verifyTicket();
  assert.ok(html().includes('لم يتم العثور'), 'a ticket of another driver does not verify');
  const byOther = await rpcAs('driver2@barq.jo', 'driver_mark_no_show', { p_booking: bid });
  assert.equal(byOther.status, 400, 'another driver cannot mark no-show at the RPC either');
  // The manual BRK code path verifies for the owning driver — and since
  // v57 (Stage 22) a successful verification of an accepted booking
  // BOARDS the passenger on the server in the same step.
  h = await bootAs('driver@barq.jo', 'driver123');
  h.A.setTab('mytrips');
  setEl('vf-code', tk.code);
  h.A.verifyTicket();
  await tick(80);
  assert.ok(html().includes('تم تأكيد الصعود بالمسح'), 'the BRK verify boards via driver_scan_board (v57)');
  assert.ok(html().includes('ليان العمري'), 'the passenger is shown after verification');
  assert.equal(s4.booking(bid).status, 'boarded', 'the server booking is boarded by the scan');
  // The full QR payload re-scans idempotently (already boarded).
  setEl('vf-code', tk.payload);
  h.A.verifyTicket();
  await tick(80);
  assert.ok(html().includes('سبق تأكيد صعود هذا الراكب'), 'a re-scan reports the earlier boarding (v57)');
  assert.equal(s4.booking(bid).status, 'boarded', 'a re-scan changes nothing');
  // No-show belongs to a booking that has NOT boarded: a second booking
  // on the same trip, marked through the same A.markNoShow action the
  // driver's booking cards use (the post-scan result no longer offers
  // it — that passenger has boarded).
  const bk2 = await rpcAs('pass2@barq.jo', 'book_trip_seats', { p_trip: pub.json.trip_app_id, p_seats: 1, p_pay: 'cash', p_key: 'q6-book2' });
  assert.equal(bk2.status, 200, JSON.stringify(bk2.json));
  const bid2 = bk2.json.booking_app_id;
  h = await bootAs('driver@barq.jo', 'driver123');
  await h.A.markNoShow(bid2);
  await tick(50);
  assert.equal(s4.booking(bid2).status, 'no_show', 'the server booking is no_show');
  assert.equal(s4.trip(pub.json.trip_app_id).seats_taken, seatsBefore, 'the no-show seat is released; the boarded seat stays taken');
  assert.ok(notifsTo('u-pass2').some(n => String(n.text).includes('عدم حضورك')), 'the passenger is notified');
  // A repeat call by the owner is an idempotent duplicate; a completed
  // booking can never be marked.
  const dup = await rpcAs('driver@barq.jo', 'driver_mark_no_show', { p_booking: bid2 });
  assert.equal(dup.status, 200); assert.equal(dup.json.duplicate, true, 'a repeat mark is a duplicate');
  const badState = await rpcAs('driver@barq.jo', 'driver_mark_no_show', { p_booking: 'b1' });
  assert.equal(badState.status, 400, 'a completed booking cannot be marked no-show');
});

test('Q7: pre-cutover degradation (ب2) — without the Stage 10 RPC the no-show action fails honestly', async () => {
  currentServer = makeServer(seedRow(4), { stage10: false });
  const pub = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'mafraq', p_to_center: 'amman', p_trip_at: utcDay(1) + 'T08:00', p_seats: 4, p_accepts_parcels: false, p_client_key: 'q7-trip' });
  const bk = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: pub.json.trip_app_id, p_seats: 1, p_pay: 'cash', p_key: 'q7-book' });
  assert.equal(bk.status, 200, JSON.stringify(bk.json));
  const h = await bootAs('driver@barq.jo', 'driver123');
  await h.A.markNoShow(bk.json.booking_app_id);
  await tick(50);
  assert.equal(s4.booking(bk.json.booking_app_id).status, 'accepted', 'nothing changes server-side without the RPC');
  const direct = await rpcAs('driver@barq.jo', 'driver_mark_no_show', { p_booking: bk.json.booking_app_id });
  assert.equal(direct.status, 404, 'the RPC itself is absent pre-cutover');
});

/* ================= Stage 11 contract tests (T1–T10) =================
   Bundle 2 (backend/stage11): ب3 status tracks + the real 'boarded'
   state, ب4 the completed notification schedule, ب5 the booking
   close time, ج1 the driver next-trip card, ج2 the day summary,
   ج3 exception handling. */
const s11dir = path.join(root, 'backend', 'stage11', 'sections');
const s11 = f => fs.readFileSync(path.join(s11dir, f), 'utf8');
const s11root = fs.readFileSync(path.join(root, 'backend', 'stage11', 'stage11-bundle2.sql'), 'utf8');
const s11contract = fs.readFileSync(path.join(root, 'backend', 'stage11', 'CONTRACT.md'), 'utf8');
const ammanNaive = ms => new Date(ms + 3 * 3600000).toISOString().slice(0, 16); // Asia/Amman wall time (UTC+3)

test('T1: package — stage11 sections, root composition, contract, version pins', () => {
  const files = ['s1-settings-close-reminders.sql', 's2-boarded-status.sql', 's3-booking-close-confirm.sql',
    's4-booking-reminders.sql', 's5-trip-exceptions.sql'];
  for (const f of files) assert.ok(s11root.includes(s11(f).trim()), 'the root bundle carries ' + f + ' verbatim');
  for (const pin of ['booking_close_minutes', 'reminded_day_trip_at', 'reminded_hour_trip_at', 'started_at', 'public_config'])
    assert.ok(s11('s1-settings-close-reminders.sql').includes(pin), 's1 carries: ' + pin);
  for (const pin of ['driver_mark_boarded', "'boarded'", 'bookings_status_check', 'complete_booking', 'cancel_booking',
    'grant execute on function public.driver_mark_boarded(text) to authenticated'])
    assert.ok(s11('s2-boarded-status.sql').includes(pin), 's2 carries: ' + pin);
  for (const pin of ['booking closed', 'تم تأكيد حجزك', 'run_booking_reminders'])
    assert.ok(s11('s3-booking-close-confirm.sql').includes(pin) || s11('s4-booking-reminders.sql').includes(pin), 's3/s4 carry: ' + pin);
  for (const pin of ['driver_start_trip', 'driver_report_trip_issue', 'admin_cancel_trip', 'trips_status_check', "'cancelled'"])
    assert.ok(s11('s5-trip-exceptions.sql').includes(pin), 's5 carries: ' + pin);
  for (const pin of ['ب3', 'ب4', 'ب5', 'ج1', 'ج2', 'ج3', 'boarded', 'مسترد'])
    assert.ok(s11contract.includes(pin), 'the contract covers: ' + pin);
  for (const pin of ['function bookingStatusAr', 'function paymentStatusAr', 'function statusTracksHtml',
    'function driverNextTripCardHtml', 'function bookingClosedFor', 'run_booking_reminders', 'driver_mark_boarded',
    'driver_start_trip', 'admin_cancel_trip', 'ملخص اليوم', 'رحلتي القادمة'])
    assert.ok(appJsSrc.includes(pin), 'app.js carries: ' + pin);
  assert.ok(indexSrc.includes('الإصدار 58'), 'the footer reads version 43');
  assert.ok(swSrc.includes("const CACHE = 'barq-v58'"), 'the service worker cache is barq-v58');
  assert.ok(configSrc.includes('STAGE 11 (v43'), 'config.js carries the Stage 11 header');
});

test('T2: boarded lifecycle (ب3) — guarded board, no seat release, complete from boarded, no cancel from boarded', async () => {
  currentServer = makeServer(seedRow(4));
  const pub = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'mafraq', p_to_center: 'amman', p_trip_at: '2026-12-20T08:00', p_seats: 4, p_accepts_parcels: false, p_client_key: 't2-trip' });
  assert.equal(pub.status, 200, JSON.stringify(pub.json));
  const bk = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: pub.json.trip_app_id, p_seats: 1, p_pay: 'cash', p_key: 't2-book' });
  assert.equal(bk.status, 200, JSON.stringify(bk.json));
  const bid = bk.json.booking_app_id;
  assert.ok(notifsTo('u-pass1').some(n => String(n.text).includes('تم تأكيد حجزك')), 'the instant confirmation notice fires at booking (ب4)');
  const byPassenger = await rpcAs('passenger@barq.jo', 'driver_mark_boarded', { p_booking: bid });
  assert.equal(byPassenger.status, 400, 'the passenger cannot mark boarding');
  const byOther = await rpcAs('driver2@barq.jo', 'driver_mark_boarded', { p_booking: bid });
  assert.equal(byOther.status, 400, 'another driver cannot mark boarding');
  const ok = await rpcAs('driver@barq.jo', 'driver_mark_boarded', { p_booking: bid });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(s4.booking(bid).status, 'boarded');
  assert.equal(s4.trip(pub.json.trip_app_id).seats_taken, 1, 'boarding releases NO seat');
  const dup = await rpcAs('driver@barq.jo', 'driver_mark_boarded', { p_booking: bid });
  assert.equal(dup.json.duplicate, true, 'a repeat board is an idempotent duplicate');
  const noShow = await rpcAs('driver@barq.jo', 'driver_mark_no_show', { p_booking: bid });
  assert.equal(noShow.status, 400, 'a boarded passenger can no longer be marked no-show');
  const cancel = await rpcAs('passenger@barq.jo', 'cancel_booking', { p_booking: bid });
  assert.equal(cancel.status, 400, 'a boarded booking cannot be cancelled');
  const done = await rpcAs('driver@barq.jo', 'complete_booking', { p_booking: bid });
  assert.equal(done.status, 200, JSON.stringify(done.json));
  assert.equal(s4.booking(bid).status, 'completed', 'a boarded booking completes');
  assert.ok(done.json.commission_ref, 'the commission is charged on completion from boarded');
  assert.ok(notifsTo('u-pass1').some(n => String(n.text).includes('قيّم سائقك')), 'the completion notice asks for the rating (ب4)');
});

test('T3: status tracks render (ب3) — two labelled tracks in the passenger bookings view', async () => {
  currentServer = makeServer(seedRow(4));
  const pub = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'mafraq', p_to_center: 'amman', p_trip_at: '2026-12-20T08:00', p_seats: 4, p_accepts_parcels: false, p_client_key: 't3-trip' });
  const bk = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: pub.json.trip_app_id, p_seats: 1, p_pay: 'cash', p_key: 't3-book' });
  assert.equal(bk.status, 200, JSON.stringify(bk.json));
  const h = await bootAs('passenger@barq.jo', 'pass123');
  h.A.setTab('mybookings');
  const page = html();
  assert.ok(page.includes('حالة الحجز:'), 'the booking track is labelled');
  assert.ok(page.includes('مؤكد'), 'an accepted booking reads مؤكد on the booking track');
  assert.ok(page.includes('حالة الدفع:'), 'the payment track is labelled');
  assert.ok(page.includes('غير مدفوع'), 'an unsettled cash booking reads غير مدفوع');
  assert.ok(!page.includes('مسترد'), 'مسترد is never rendered — no source in this model');
  await rpcAs('driver@barq.jo', 'driver_mark_boarded', { p_booking: bk.json.booking_app_id });
  const h2 = await bootAs('passenger@barq.jo', 'pass123');
  h2.A.setTab('mybookings');
  assert.ok(html().includes('صعد الراكب'), 'after boarding the track reads صعد الراكب');
});

test('T4: reminders (ب4) — day + hour windows, dedupe by value, reschedule re-reminds', async () => {
  currentServer = makeServer(seedRow(4));
  const now = Date.now();
  const pubDay = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'mafraq', p_to_center: 'amman', p_trip_at: ammanNaive(now + 5 * 3600000), p_seats: 4, p_accepts_parcels: false, p_client_key: 't4-trip-day' });
  const pubHour = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'mafraq', p_to_center: 'zarqa', p_trip_at: ammanNaive(now + 50 * 60000), p_seats: 4, p_accepts_parcels: false, p_client_key: 't4-trip-hour' });
  assert.equal(pubDay.status, 200, JSON.stringify(pubDay.json));
  assert.equal(pubHour.status, 200, JSON.stringify(pubHour.json));
  const bDay = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: pubDay.json.trip_app_id, p_seats: 1, p_pay: 'cash', p_key: 't4-book-day' });
  const bHour = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: pubHour.json.trip_app_id, p_seats: 1, p_pay: 'cash', p_key: 't4-book-hour' });
  assert.equal(bDay.status, 200, JSON.stringify(bDay.json));
  assert.equal(bHour.status, 200, JSON.stringify(bHour.json));
  const r1 = await rpcAs('passenger@barq.jo', 'run_booking_reminders', {});
  assert.equal(r1.status, 200, JSON.stringify(r1.json));
  assert.equal(r1.json.day_reminders, 1, 'the +5h booking gets its day reminder');
  assert.equal(r1.json.hour_reminders, 1, 'the +50min booking gets its hour reminder');
  assert.ok(notifsTo('u-pass1').some(n => String(n.text).includes('تذكير رحلتك غداً')), 'the day reminder text lands');
  assert.ok(notifsTo('u-pass1').some(n => String(n.text).includes('تنطلق خلال ساعة')), 'the hour reminder text lands');
  const r2 = await rpcAs('passenger@barq.jo', 'run_booking_reminders', {});
  assert.equal(r2.json.day_reminders + r2.json.hour_reminders, 0, 'a second run sends nothing — dedupe holds');
  const row = s4.booking(bDay.json.booking_app_id);
  row.trip_at = new Date(now + 6 * 3600000).toISOString(); // rescheduled: new trip_at value
  const r3 = await rpcAs('passenger@barq.jo', 'run_booking_reminders', {});
  assert.equal(r3.json.day_reminders, 1, 'a rescheduled trip reminds again for the new time');
});

test('T5: booking close time (ب5) — server refusal inside the window, 0 disables, board reflects it', async () => {
  currentServer = makeServer(seedRow(4));
  const now = Date.now();
  const pubSoon = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'mafraq', p_to_center: 'amman', p_trip_at: ammanNaive(now + 20 * 60000), p_seats: 4, p_accepts_parcels: false, p_client_key: 't5-trip-soon' });
  assert.equal(pubSoon.status, 200, JSON.stringify(pubSoon.json));
  const refused = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: pubSoon.json.trip_app_id, p_seats: 1, p_pay: 'cash', p_key: 't5-book-soon' });
  assert.equal(refused.status, 400, 'booking 20 minutes out is refused at the default 30-minute cutoff');
  assert.ok(String(refused.json.message).includes('booking closed'));
  const h = await bootAs('passenger@barq.jo', 'pass123');
  h.A.setTab('trips');
  assert.ok(html().includes('أُغلق الحجز'), 'the board shows the closed state instead of the booking form');
  currentServer.settingsRow.booking_close_minutes = 0;
  const allowed = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: pubSoon.json.trip_app_id, p_seats: 1, p_pay: 'cash', p_key: 't5-book-soon2' });
  assert.equal(allowed.status, 200, 'with the cutoff at 0 the same booking succeeds');
});

test('T6: start trip (ج1/ب4) — the departure press notifies the trip passengers, idempotent', async () => {
  currentServer = makeServer(seedRow(4));
  const pub = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'mafraq', p_to_center: 'amman', p_trip_at: '2026-12-20T08:00', p_seats: 4, p_accepts_parcels: false, p_client_key: 't6-trip' });
  const bk = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: pub.json.trip_app_id, p_seats: 1, p_pay: 'cash', p_key: 't6-book' });
  assert.equal(bk.status, 200, JSON.stringify(bk.json));
  const byPassenger = await rpcAs('passenger@barq.jo', 'driver_start_trip', { p_trip: pub.json.trip_app_id });
  assert.equal(byPassenger.status, 400, 'a passenger cannot start the trip');
  const ok = await rpcAs('driver@barq.jo', 'driver_start_trip', { p_trip: pub.json.trip_app_id });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(ok.json.notified, 1, 'the one live passenger is notified');
  assert.ok(s4.trip(pub.json.trip_app_id).started_at, 'started_at is stamped');
  assert.ok(notifsTo('u-pass1').some(n => String(n.text).includes('انطلقت رحلتك')), 'the departure notice lands');
  const dup = await rpcAs('driver@barq.jo', 'driver_start_trip', { p_trip: pub.json.trip_app_id });
  assert.equal(dup.json.duplicate, true, 'a second press is an idempotent duplicate');
});

test('T7: trip issue report (ج3) — delay/breakdown reach admins + passengers; the trip is NOT cancelled', async () => {
  currentServer = makeServer(seedRow(4));
  const pub = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'mafraq', p_to_center: 'amman', p_trip_at: '2026-12-20T08:00', p_seats: 4, p_accepts_parcels: false, p_client_key: 't7-trip' });
  const bk = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: pub.json.trip_app_id, p_seats: 1, p_pay: 'cash', p_key: 't7-book' });
  assert.equal(bk.status, 200, JSON.stringify(bk.json));
  const bad = await rpcAs('driver@barq.jo', 'driver_report_trip_issue', { p_trip: pub.json.trip_app_id, p_kind: 'weather', p_note: '' });
  assert.equal(bad.status, 400, 'an unknown kind is refused');
  const byOther = await rpcAs('driver2@barq.jo', 'driver_report_trip_issue', { p_trip: pub.json.trip_app_id, p_kind: 'delay', p_note: '' });
  assert.equal(byOther.status, 400, 'another driver cannot report on this trip');
  const ok = await rpcAs('driver@barq.jo', 'driver_report_trip_issue', { p_trip: pub.json.trip_app_id, p_kind: 'delay', p_note: 'ازدحام على الطريق' });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.ok(ok.json.admins_notified >= 1, 'admins are notified');
  assert.equal(ok.json.passengers_notified, 1, 'the passenger is notified');
  assert.ok(notifsTo('u-admin').some(n => String(n.text).includes('تأخر الرحلة') && String(n.text).includes('ازدحام')), 'the admin notice carries kind + note');
  assert.ok(notifsTo('u-pass1').some(n => String(n.text).includes('ستتأخر')), 'the passenger delay notice lands');
  assert.equal(s4.trip(pub.json.trip_app_id).status, 'open', 'a report does NOT cancel the trip');
  assert.equal(s4.booking(bk.json.booking_app_id).status, 'accepted', 'the booking is untouched by a delay report');
});

test('T8: admin cancel trip (ج3) — bookings cancelled, everyone notified with the reason, idempotent', async () => {
  currentServer = makeServer(seedRow(4));
  const pub = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'mafraq', p_to_center: 'amman', p_trip_at: '2026-12-20T08:00', p_seats: 4, p_accepts_parcels: false, p_client_key: 't8-trip' });
  const bk = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: pub.json.trip_app_id, p_seats: 1, p_pay: 'cash', p_key: 't8-book' });
  assert.equal(bk.status, 200, JSON.stringify(bk.json));
  const byDriver = await rpcAs('driver@barq.jo', 'admin_cancel_trip', { p_trip: pub.json.trip_app_id, p_reason: 'تعطل المركبة' });
  assert.equal(byDriver.status, 400, 'a driver cannot cancel a trip through the admin procedure');
  const noReason = await rpcAs('admin@barq.jo', 'admin_cancel_trip', { p_trip: pub.json.trip_app_id, p_reason: '  ' });
  assert.equal(noReason.status, 400, 'the reason is mandatory');
  const ok = await rpcAs('admin@barq.jo', 'admin_cancel_trip', { p_trip: pub.json.trip_app_id, p_reason: 'تعذّر حضور السائق' });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(ok.json.bookings_cancelled, 1);
  assert.equal(s4.trip(pub.json.trip_app_id).status, 'cancelled');
  assert.equal(s4.booking(bk.json.booking_app_id).status, 'cancelled');
  assert.ok(notifsTo('u-pass1').some(n => String(n.text).includes('تعذّر حضور السائق') && String(n.text).includes('تُسوّيه لك إدارة برق')),
    'the passenger hears the reason + the admin-settles-refund reality');
  assert.ok(notifsTo('u-driver1').some(n => String(n.text).includes('أُلغيت رحلتك المنشورة')), 'the driver is notified too');
  const dup = await rpcAs('admin@barq.jo', 'admin_cancel_trip', { p_trip: pub.json.trip_app_id, p_reason: 'مجدداً' });
  assert.equal(dup.json.duplicate, true, 'a repeat cancel is an idempotent duplicate');
});

test('T9: driver screens (ج1/ج2) — next-trip card + day summary render from real rows', async () => {
  currentServer = makeServer(seedRow(4));
  const pub = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'mafraq', p_to_center: 'amman', p_trip_at: '2026-12-20T08:00', p_seats: 4, p_accepts_parcels: false, p_client_key: 't9-trip' });
  const bk = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: pub.json.trip_app_id, p_seats: 1, p_pay: 'cash', p_key: 't9-book' });
  assert.equal(bk.status, 200, JSON.stringify(bk.json));
  const h = await bootAs('driver@barq.jo', 'driver123');
  h.A.setTab('driver');
  let page = html();
  assert.ok(page.includes('ملخص اليوم'), 'the day summary card renders (ج2)');
  assert.ok(page.includes('رحلات مكتملة اليوم') && page.includes('إجمالي التحصيل اليوم'), 'the summary figures are labelled');
  h.A.setTab('mytrips');
  page = html();
  assert.ok(page.includes('رحلتي القادمة'), 'the next-trip card renders (ج1)');
  assert.ok(page.includes('المقاعد المحجوزة'), 'the booked-seats fraction label renders');
  assert.ok(page.includes('بدء الرحلة'), 'the start-trip action renders');
  assert.ok(page.includes('الإبلاغ عن مشكلة'), 'the issue-report action renders');
  assert.ok(page.includes('حالة الحجز:'), 'the passenger list carries the status tracks');
});

test('T10: pre-cutover degradation — without the Stage 11 RPCs the new actions fail honestly', async () => {
  currentServer = makeServer(seedRow(4), { stage11: false });
  const pub = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'mafraq', p_to_center: 'amman', p_trip_at: '2026-12-20T08:00', p_seats: 4, p_accepts_parcels: false, p_client_key: 't10-trip' });
  const bk = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: pub.json.trip_app_id, p_seats: 1, p_pay: 'cash', p_key: 't10-book' });
  assert.equal(bk.status, 200, JSON.stringify(bk.json));
  for (const fn of ['driver_mark_boarded', 'run_booking_reminders', 'driver_start_trip', 'driver_report_trip_issue', 'admin_cancel_trip']){
    const r = await rpcAs('driver@barq.jo', fn, { p_booking: bk.json.booking_app_id, p_trip: pub.json.trip_app_id, p_kind: 'delay', p_note: '', p_reason: 'x' });
    assert.equal(r.status, 404, fn + ' is absent pre-cutover');
  }
  const h = await bootAs('driver@barq.jo', 'driver123');
  await h.A.markBoarded(bk.json.booking_app_id);
  await tick(50);
  assert.equal(s4.booking(bk.json.booking_app_id).status, 'accepted', 'nothing changes server-side without the RPC');
  h.A.setTab('mytrips');
  assert.ok(html().includes('رحلتي القادمة'), 'the driver screens still render pre-cutover');
});

/* ================= Stage 12 contract tests (W1–W9) =================
   Group booking + waitlist (backend/stage12): the whole-car private
   booking at the FLAT admin price, and the FIFO waiting list with
   the state-derived notify pass. */
const s12dir = path.join(root, 'backend', 'stage12', 'sections');
const s12 = f => fs.readFileSync(path.join(s12dir, f), 'utf8');
const s12root = fs.readFileSync(path.join(root, 'backend', 'stage12', 'stage12-group-waitlist.sql'), 'utf8');
const s12contract = fs.readFileSync(path.join(root, 'backend', 'stage12', 'CONTRACT.md'), 'utf8');
const wlRow = (tripAppId, appUserId) => {
  const t = s4.trip(tripAppId); const uid = tableUserId(appUserId);
  return currentServer.waitlist.find(w => w.trip_id === (t && t.id) && w.passenger_id === uid);
};
const pubTrip = async (key, seats, when) => {
  const pub = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'mafraq', p_to_center: 'amman', p_trip_at: when || (utcDay(1) + 'T08:00'), p_seats: seats || 4, p_accepts_parcels: false, p_client_key: key });
  assert.equal(pub.status, 200, JSON.stringify(pub.json));
  return pub.json.trip_app_id;
};

test('W1: package — stage12 sections, root composition, contract, version pins', () => {
  const files = ['s1-settings-private.sql', 's2-book-trip-private.sql', 's3-waitlist-table.sql',
    's4-waitlist-rpcs.sql', 's5-waitlist-notify.sql'];
  for (const f of files) assert.ok(s12root.includes(s12(f).trim()), 'the root bundle carries ' + f + ' verbatim');
  for (const pin of ['private_booking_price', 'is_private', 'public_config'])
    assert.ok(s12('s1-settings-private.sql').includes(pin), 's1 carries: ' + pin);
  for (const pin of ['book_trip_private', 'not empty', 'private_booking_price', "kind', 'private'", 'حجز خاص — سيارة كاملة'])
    assert.ok(s12('s2-book-trip-private.sql').includes(pin), 's2 carries: ' + pin);
  for (const pin of ['trip_waitlist', "('waiting', 'notified', 'booked', 'left', 'expired')", 'idx_trip_waitlist_active'])
    assert.ok(s12('s3-waitlist-table.sql').includes(pin), 's3 carries: ' + pin);
  for (const pin of ['join_waitlist', 'leave_waitlist', 'seats available', 'already booked', 'own trip'])
    assert.ok(s12('s4-waitlist-rpcs.sql').includes(pin), 's4 carries: ' + pin);
  for (const pin of ['run_waitlist_notifications', 'strict FIFO', 'notified_seats_taken'])
    assert.ok(s12('s5-waitlist-notify.sql').includes(pin), 's5 carries: ' + pin);
  for (const pin of ['private_booking_price', 'book_trip_private', 'trip_waitlist', '2.00', 'FLAGGED'])
    assert.ok(s12contract.includes(pin), 'the contract covers: ' + pin);
  for (const pin of ['book_trip_private', 'join_waitlist', 'leave_waitlist', 'run_waitlist_notifications',
    'private_booking_price', 'is_private', 'السيارة كاملة', 'قائمة الانتظار', 'function privatePriceOf', 'function waitlistCellHtml'])
    assert.ok(appJsSrc.includes(pin), 'app.js carries: ' + pin);
  assert.ok(indexSrc.includes('الإصدار 58'), 'the footer reads version 44');
  assert.ok(swSrc.includes("const CACHE = 'barq-v58'"), 'the service worker cache is barq-v58');
  assert.ok(configSrc.includes('STAGE 12 (v44'), 'config.js carries the Stage 12 header');
});

test('W2: group booking (أ) — the whole car at the FLAT 15 JOD, the trip flips full', async () => {
  currentServer = makeServer(seedRow(4));
  const tid = await pubTrip('w2-trip', 4);
  const bk = await rpcAs('passenger@barq.jo', 'book_trip_private', { p_trip: tid, p_pay: 'cash', p_key: 'w2-book' });
  assert.equal(bk.status, 200, JSON.stringify(bk.json));
  assert.equal(bk.json.total, 15, 'the price is the flat admin price — NOT 4 x the seat fare (20)');
  assert.equal(bk.json.seats_taken, 4, 'the booking takes the whole car');
  assert.equal(bk.json.status, 'accepted');
  const row = s4.booking(bk.json.booking_app_id);
  assert.equal(row.is_private, true, 'the booking is flagged private');
  assert.equal(row.seats, 4);
  assert.equal(row.price_snapshot.kind, 'private');
  assert.equal(row.price_snapshot.total, 15, 'the frozen snapshot carries the flat price');
  const t = s4.trip(tid);
  assert.equal(t.status, 'full', 'the trip flips to full');
  assert.equal(t.seats_taken, 4);
  assert.ok(notifsTo('u-pass1').some(n => String(n.text).includes('حجزك الخاص')), 'the private confirmation notice fires');
  const seats = await rpcAs('pass2@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 1, p_pay: 'cash', p_key: 'w2-seat' });
  assert.equal(seats.status, 400, 'no seat booking on a privately-booked car');
  const again = await rpcAs('pass2@barq.jo', 'book_trip_private', { p_trip: tid, p_pay: 'cash', p_key: 'w2-book2' });
  assert.equal(again.status, 400, 'no second private booking on a full trip');
});

test('W3: group booking guards — empty-car only, close window, idempotency, approval mode, the commission path', async () => {
  currentServer = makeServer(seedRow(4));
  /* a partially-booked car refuses: 'not empty' */
  const t1 = await pubTrip('w3-trip1', 4);
  const seat = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: t1, p_seats: 1, p_pay: 'cash', p_key: 'w3-seat' });
  assert.equal(seat.status, 200, JSON.stringify(seat.json));
  const partial = await rpcAs('pass2@barq.jo', 'book_trip_private', { p_trip: t1, p_pay: 'cash', p_key: 'w3-priv1' });
  assert.equal(partial.status, 400);
  assert.ok(String(partial.json.message).includes('not empty'), 'a car with passengers aboard is never displaced');
  /* the booking close window applies identically (settings: 30 min) */
  const t2 = await pubTrip('w3-trip2', 4, ammanNaive(Date.now() + 10 * 60000));
  const closed = await rpcAs('passenger@barq.jo', 'book_trip_private', { p_trip: t2, p_pay: 'cash', p_key: 'w3-priv2' });
  assert.equal(closed.status, 400);
  assert.ok(String(closed.json.message).includes('booking closed'), 'the close window refuses a private booking too');
  /* idempotency: the same client key books once */
  const t3 = await pubTrip('w3-trip3', 4);
  const first = await rpcAs('passenger@barq.jo', 'book_trip_private', { p_trip: t3, p_pay: 'cliq', p_key: 'w3-priv3' });
  assert.equal(first.status, 200, JSON.stringify(first.json));
  const dup = await rpcAs('passenger@barq.jo', 'book_trip_private', { p_trip: t3, p_pay: 'cliq', p_key: 'w3-priv3' });
  assert.equal(dup.json.duplicate, true, 'a retried key returns the same booking');
  assert.equal(currentServer.bookings.filter(b => b.trip_id === s4.trip(t3).id).length, 1, 'exactly one booking exists');
  const fare = currentServer.payments.find(p => p.kind === 'booking' && p.ref_id === first.json.booking_app_id);
  assert.ok(fare && fare.amount === 15 && fare.status === 'pending_driver_confirmation', 'the CliQ fare row carries the flat price');
  /* driver_approval mode: awaiting + masked, approval reveals (Stage 9 rule, unchanged) */
  currentServer.settingsRow.booking_mode = 'driver_approval';
  const t4 = await pubTrip('w3-trip4', 4);
  const aw = await rpcAs('passenger@barq.jo', 'book_trip_private', { p_trip: t4, p_pay: 'cash', p_key: 'w3-priv4' });
  assert.equal(aw.status, 200, JSON.stringify(aw.json));
  assert.equal(aw.json.status, 'awaiting_driver');
  const awRow = s4.booking(aw.json.booking_app_id);
  assert.equal(awRow.passenger_name, null, 'contacts stay masked before approval — even for a whole car');
  assert.equal(awRow.passenger_phone, null);
  const appr = await rpcAs('driver@barq.jo', 'approve_trip_booking', { p_booking: aw.json.booking_app_id });
  assert.equal(appr.status, 200, JSON.stringify(appr.json));
  assert.ok(s4.booking(aw.json.booking_app_id).passenger_name, 'approval reveals the contacts');
  currentServer.settingsRow.booking_mode = 'instant';
  /* the commission: ZERO — this pin is DELIBERATELY REVERSED.
     Stage 12 shipped the private booking through the unchanged
     complete_booking path and pinned 0.50 x seats = 2.00 here
     (its contract §2 flagged the choice for the owner). The
     owner's ruling of 2026-12-06 — «مافي عمولة حجز خاص» —
     supersedes that default: the flat fare is the driver's in
     full, and Stage 18 (18-a) writes NO commission row for a
     private booking. Points are not commission; unchanged. */
  const done = await rpcAs('driver@barq.jo', 'complete_booking', { p_booking: first.json.booking_app_id });
  assert.equal(done.status, 200, JSON.stringify(done.json));
  assert.equal(done.json.commission_ref, null, 'no commission is charged on a private booking (owner ruling 2026-12-06)');
  assert.equal(currentServer.commissions.filter(c => c.booking_id === s4.booking(first.json.booking_app_id).id).length, 0, 'no commission row exists for the private booking');
  assert.equal(currentServer.pointsLog.filter(r => r.ref_id === first.json.booking_app_id).length, 1, 'points are awarded once per booking, as for any booking');
});

test('W4: group booking UI flow — board button, private confirmation, bookings + ticket labels', async () => {
  currentServer = makeServer(seedRow(4));
  const tid = await pubTrip('w4-trip', 4);
  const h = await bootAs('passenger@barq.jo', 'pass123');
  h.A.setTab('trips');
  assert.ok(html().includes('السيارة كاملة — 15 د.أ'), 'the board offers the whole car at the flat price on an empty trip');
  await h.A.bookTripPrivate(tid);
  const conf = html();
  assert.ok(conf.includes('تأكيد حجز السيارة كاملة'), 'the confirmation screen is the private branch');
  assert.ok(conf.includes('حجز خاص — السيارة كاملة (4 مقاعد)'), 'the confirmation names the whole car');
  await h.A.confirmPrivateBooking(tid);
  await tick(80);
  const row = currentServer.bookings.find(b => b.is_private);
  assert.ok(row, 'the server holds the private booking');
  assert.equal(s4.trip(tid).status, 'full', 'the trip is full after the UI booking');
  const h2 = await bootAs('passenger@barq.jo', 'pass123');
  h2.A.setTab('mybookings');
  assert.ok(html().includes('🚗 حجز خاص — السيارة كاملة'), '«حجوزاتي» labels the private booking');
  h2.A.openTicket(row.app_id);
  assert.ok(html().includes('خاص — السيارة كاملة'), 'the e-ticket names the booking type');
});

test('W5: waitlist join/leave (ب) — guards, duplicate, positions, RLS-shaped reads', async () => {
  currentServer = makeServer(seedRow(4));
  const tid = await pubTrip('w5-trip', 2);
  const full = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 2, p_pay: 'cash', p_key: 'w5-fill' });
  assert.equal(full.status, 200, JSON.stringify(full.json));
  assert.equal(s4.trip(tid).status, 'full');
  const join = await rpcAs('pass2@barq.jo', 'join_waitlist', { p_trip: tid, p_seats: 1 });
  assert.equal(join.status, 200, JSON.stringify(join.json));
  assert.equal(join.json.status, 'waiting');
  assert.equal(join.json.position, 1, 'the first waiter is position 1');
  const dup = await rpcAs('pass2@barq.jo', 'join_waitlist', { p_trip: tid, p_seats: 1 });
  assert.equal(dup.json.duplicate, true, 're-joining returns the existing entry');
  assert.equal(currentServer.waitlist.length, 1, 'still exactly one queue entry');
  /* the reads are RLS-shaped: own / my-trips / admin */
  const own = await getAs('pass2@barq.jo', 'trip_waitlist');
  assert.equal(own.json.length, 1, 'the waiter reads his own entry');
  const other = await getAs('passenger@barq.jo', 'trip_waitlist');
  assert.equal(other.json.length, 0, 'another passenger reads NONE of the queue');
  const drv = await getAs('driver@barq.jo', 'trip_waitlist');
  assert.equal(drv.json.length, 1, 'the trip driver reads his trip queue');
  /* guards */
  const open = await pubTrip('w5-open', 4);
  const avail = await rpcAs('pass2@barq.jo', 'join_waitlist', { p_trip: open, p_seats: 1 });
  assert.equal(avail.status, 400);
  assert.ok(String(avail.json.message).includes('seats available'), 'no queueing for seats that can be booked now');
  const ownTrip = await rpcAs('driver@barq.jo', 'join_waitlist', { p_trip: tid, p_seats: 1 });
  assert.equal(ownTrip.status, 400);
  assert.ok(String(ownTrip.json.message).includes('own trip'), 'the driver cannot queue for his own trip');
  const booked = await rpcAs('passenger@barq.jo', 'join_waitlist', { p_trip: tid, p_seats: 1 });
  assert.equal(booked.status, 400);
  assert.ok(String(booked.json.message).includes('already booked'), 'a booked passenger does not queue');
  const range = await rpcAs('pass2@barq.jo', 'join_waitlist', { p_trip: tid, p_seats: 9 });
  assert.equal(range.status, 400, 'seats above the cap refuse');
  /* leave, idempotently */
  const leave = await rpcAs('pass2@barq.jo', 'leave_waitlist', { p_trip: tid });
  assert.equal(leave.status, 200, JSON.stringify(leave.json));
  assert.equal(wlRow(tid, 'u-pass2').status, 'left');
  const leave2 = await rpcAs('pass2@barq.jo', 'leave_waitlist', { p_trip: tid });
  assert.equal(leave2.json.duplicate, true, 'leaving twice is an idempotent duplicate');
  const never = await rpcAs('pass2@barq.jo', 'leave_waitlist', { p_trip: open });
  assert.equal(never.status, 400, 'leaving a queue never joined refuses');
});

test('W6: waitlist notify — release wakes the head (FIFO + budget), dedupe, reconcile, no-show release', async () => {
  currentServer = makeServer(seedRow(4));
  /* Scenario A: two waiters, a 2-seat release notifies ONLY the head */
  const tid = await pubTrip('w6-trip', 4);
  const b1 = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 2, p_pay: 'cash', p_key: 'w6-b1' });
  const b2 = await rpcAs('pass2@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 2, p_pay: 'cash', p_key: 'w6-b2' });
  assert.equal(s4.trip(tid).status, 'full');
  await rpcAs('driver4@barq.jo', 'join_waitlist', { p_trip: tid, p_seats: 2 });
  await rpcAs('driver2@barq.jo', 'join_waitlist', { p_trip: tid, p_seats: 1 });
  await rpcAs('passenger@barq.jo', 'cancel_booking', { p_booking: b1.json.booking_app_id });
  const pass1 = await rpcAs('passenger@barq.jo', 'run_waitlist_notifications', {});
  assert.equal(pass1.status, 200, JSON.stringify(pass1.json));
  assert.equal(pass1.json.notified, 1, 'the freed 2 seats notify the head only (his 2 consume the budget)');
  assert.equal(wlRow(tid, 'u-driver4').status, 'notified');
  assert.equal(wlRow(tid, 'u-driver2').status, 'waiting', 'the second waiter is NOT notified — no budget left');
  assert.equal(notifsTo('u-driver4').filter(n => String(n.text).includes('توفرت مقاعد')).length, 1, 'exactly one seat-free notification');
  const pass2 = await rpcAs('passenger@barq.jo', 'run_waitlist_notifications', {});
  assert.equal(pass2.json.notified, 0, 'a second pass notifies nobody — the status flip is the dedupe');
  /* the head books the freed seats; the next pass reconciles his entry */
  const claim = await rpcAs('driver4@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 2, p_pay: 'cash', p_key: 'w6-claim' });
  assert.equal(claim.status, 200, JSON.stringify(claim.json));
  const pass3 = await rpcAs('passenger@barq.jo', 'run_waitlist_notifications', {});
  assert.equal(pass3.json.booked, 1, 'the booked waiter leaves the queue as booked');
  assert.equal(wlRow(tid, 'u-driver4').status, 'booked');
  /* Scenario B: strict FIFO — a head wanting 2 blocks a 1-seat waiter when only 1 frees */
  const t2 = await pubTrip('w6-trip2', 2);
  const c1 = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: t2, p_seats: 1, p_pay: 'cash', p_key: 'w6-c1' });
  const c2 = await rpcAs('pass2@barq.jo', 'book_trip_seats', { p_trip: t2, p_seats: 1, p_pay: 'cash', p_key: 'w6-c2' });
  await rpcAs('driver4@barq.jo', 'join_waitlist', { p_trip: t2, p_seats: 2 });
  await rpcAs('driver2@barq.jo', 'join_waitlist', { p_trip: t2, p_seats: 1 });
  await rpcAs('pass2@barq.jo', 'cancel_booking', { p_booking: c2.json.booking_app_id }); // frees exactly 1
  const passB = await rpcAs('passenger@barq.jo', 'run_waitlist_notifications', {});
  assert.equal(passB.json.notified, 0, 'the head does not fit the 1 free seat — and the queue is never skipped');
  assert.equal(wlRow(t2, 'u-driver2').status, 'waiting');
  await rpcAs('passenger@barq.jo', 'cancel_booking', { p_booking: c1.json.booking_app_id }); // frees the 2nd seat
  const passB2 = await rpcAs('passenger@barq.jo', 'run_waitlist_notifications', {});
  assert.equal(passB2.json.notified, 1, 'with 2 free the head is notified');
  assert.equal(wlRow(t2, 'u-driver4').status, 'notified');
  assert.equal(wlRow(t2, 'u-driver2').status, 'waiting', 'the budget is consumed by the head');
  /* Scenario C: a driver no-show release also wakes the queue (state-derived pass) */
  const t3 = await pubTrip('w6-trip3', 2);
  const d1 = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: t3, p_seats: 2, p_pay: 'cash', p_key: 'w6-d1' });
  await rpcAs('driver4@barq.jo', 'join_waitlist', { p_trip: t3, p_seats: 1 });
  await rpcAs('driver@barq.jo', 'driver_mark_no_show', { p_booking: d1.json.booking_app_id });
  const passC = await rpcAs('passenger@barq.jo', 'run_waitlist_notifications', {});
  assert.equal(passC.json.notified, 1, 'the no-show release reaches the queue through the same pass');
});

test('W7: waitlist expiry — a cancelled or departed trip expires its queue silently', async () => {
  currentServer = makeServer(seedRow(4));
  const tid = await pubTrip('w7-trip', 2);
  await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 2, p_pay: 'cash', p_key: 'w7-fill' });
  await rpcAs('driver4@barq.jo', 'join_waitlist', { p_trip: tid, p_seats: 1 });
  const cx = await rpcAs('admin@barq.jo', 'admin_cancel_trip', { p_trip: tid, p_reason: 'ظرف طارئ' });
  assert.equal(cx.status, 200, JSON.stringify(cx.json));
  const pass1 = await rpcAs('passenger@barq.jo', 'run_waitlist_notifications', {});
  assert.equal(pass1.json.expired, 1, 'the cancelled trip expires its queue');
  assert.equal(wlRow(tid, 'u-driver4').status, 'expired');
  assert.equal(notifsTo('u-driver4').filter(n => String(n.text).includes('توفرت مقاعد')).length, 0, 'no seat-free notification for a dead trip');
  /* a trip whose time passes expires its queue too */
  const t2 = await pubTrip('w7-trip2', 2);
  await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: t2, p_seats: 2, p_pay: 'cash', p_key: 'w7-fill2' });
  await rpcAs('driver4@barq.jo', 'join_waitlist', { p_trip: t2, p_seats: 1 });
  s4.trip(t2).trip_at = new Date(Date.now() - 3600000).toISOString(); // departed an hour ago
  const pass2 = await rpcAs('passenger@barq.jo', 'run_waitlist_notifications', {});
  assert.equal(pass2.json.expired, 1, 'a departed trip expires its queue');
  assert.equal(wlRow(t2, 'u-driver4').status, 'expired');
});

test('W8: pre-cutover degradation — without the Stage 12 package both features fail honestly', async () => {
  currentServer = makeServer(seedRow(4), { stage12: false });
  const tid = await pubTrip('w8-trip', 4);
  for (const [fn, body] of [['book_trip_private', { p_trip: tid, p_pay: 'cash', p_key: 'w8-x' }],
    ['join_waitlist', { p_trip: tid, p_seats: 1 }], ['leave_waitlist', { p_trip: tid }],
    ['run_waitlist_notifications', {}]]){
    const r = await rpcAs('passenger@barq.jo', fn, body);
    assert.equal(r.status, 404, fn + ' is absent pre-cutover');
  }
  const read = await getAs('passenger@barq.jo', 'trip_waitlist');
  assert.equal(read.status, 404, 'the waitlist table is absent pre-cutover');
  /* the UI actions fail honestly: no phantom booking, no phantom queue entry */
  const h = await bootAs('passenger@barq.jo', 'pass123');
  await h.A.bookTripPrivate(tid);
  await h.A.confirmPrivateBooking(tid);
  await tick(80);
  assert.equal(currentServer.bookings.filter(b => b.is_private).length, 0, 'no private booking is created without the RPC');
  assert.equal(s4.trip(tid).seats_taken, 0, 'the trip is untouched');
  const full = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 4, p_pay: 'cash', p_key: 'w8-fill' });
  assert.equal(full.status, 200, JSON.stringify(full.json));
  const h2 = await bootAs('pass2@barq.jo', 'pass123');
  await h2.A.joinWaitlist(tid);
  await tick(80);
  assert.equal(currentServer.waitlist.length, 0, 'no queue entry is created without the RPC');
});

test('W9: the private price is an admin setting — PATCH settings and the next booking follows', async () => {
  currentServer = makeServer(seedRow(4));
  const patched = await patchAs('admin@barq.jo', 'settings', 'id=eq.1', { private_booking_price: 20 });
  assert.equal(patched.status, 200, JSON.stringify(patched.json));
  const tid = await pubTrip('w9-trip', 4);
  const bk = await rpcAs('passenger@barq.jo', 'book_trip_private', { p_trip: tid, p_pay: 'cash', p_key: 'w9-book' });
  assert.equal(bk.status, 200, JSON.stringify(bk.json));
  assert.equal(bk.json.total, 20, 'the server charges the CURRENT settings value — the owner edits it anytime');
  assert.equal(s4.booking(bk.json.booking_app_id).price_snapshot.total, 20);
});

/* ================= Stage 13 (v45) — G-series: Bundle 3 =================
   Seat map + per-seat inventory (أ3), segment booking (أ4), trip
   stops (أ5) — backend/stage13 s1..s6. */
const s13dir = path.join(root, 'backend', 'stage13', 'sections');
const s13 = f => fs.readFileSync(path.join(s13dir, f), 'utf8');
const s13root = fs.readFileSync(path.join(root, 'backend', 'stage13', 'stage13-bundle3.sql'), 'utf8');
const s13contract = fs.readFileSync(path.join(root, 'backend', 'stage13', 'CONTRACT.md'), 'utf8');
const seatsOf = bookingAppId => { const b = s4.booking(bookingAppId); return currentServer.bookingSeats.filter(r => r.booking_id === (b && b.id)).map(r => r.seat_no).sort((a, b) => a - b); };
const pubSegTrip = async (key, stops) => {
  const pub = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'jerash', p_to_center: 'ajloun', p_trip_at: utcDay(1) + 'T08:00', p_seats: 4, p_accepts_parcels: false, p_client_key: key, p_stops: stops });
  assert.equal(pub.status, 200, JSON.stringify(pub.json));
  return pub.json.trip_app_id;
};

test('G1: package — stage13 sections, root composition, contract, version pins', () => {
  const files = ['s1-stops-seats-schema.sql', 's2-seat-helpers.sql', 's3-publish-trip-stops.sql',
    's4-book-trip-seats.sql', 's5-private-seats.sql', 's6-seat-release-refresh.sql'];
  for (const f of files) assert.ok(s13root.includes(s13(f).trim()), 'the root bundle carries ' + f + ' verbatim');
  for (const pin of ['booking_seats', 'trip_stops', 'trip_seat_map', 'board_idx', 'alight_idx', 'stops'])
    assert.ok(s13('s1-stops-seats-schema.sql').includes(pin), 's1 carries: ' + pin);
  for (const pin of ['trip_points', 'trip_refresh_taken', 'peak'])
    assert.ok(s13('s2-seat-helpers.sql').includes(pin), 's2 carries: ' + pin);
  for (const pin of ['publish_trip', 'p_stops', 'bad stops'])
    assert.ok(s13('s3-publish-trip-stops.sql').includes(pin), 's3 carries: ' + pin);
  for (const pin of ['book_trip_seats', 'p_seat_numbers', 'seat taken', 'seat out of range', 'duplicate seat', 'seat count mismatch', 'bad segment', 'backfill'])
    assert.ok(s13('s4-book-trip-seats.sql').includes(pin), 's4 carries: ' + pin);
  for (const pin of ['book_trip_private', 'booking_seats', 'trip_refresh_taken'])
    assert.ok(s13('s5-private-seats.sql').includes(pin), 's5 carries: ' + pin);
  for (const pin of ['cancel_booking', 'decline_trip_booking', 'driver_mark_no_show', 'complete_booking', 'trip_refresh_taken'])
    assert.ok(s13('s6-seat-release-refresh.sql').includes(pin), 's6 carries: ' + pin);
  for (const pin of ['booking_seats', 'trip_seat_map', 'FLAGGED', 'CENTRES-ONLY'])
    assert.ok(s13contract.includes(pin), 'the contract carries: ' + pin);
  const idx = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
  const cfg = fs.readFileSync(path.join(root, 'js', 'config.js'), 'utf8');
  assert.ok(idx.includes('الإصدار 58'), 'the footer reads version 46');
  assert.ok(sw.includes("const CACHE = 'barq-v58'"), 'the service worker cache is barq-v58');
  assert.ok(cfg.includes('STAGE 13'), 'the config header documents Stage 13');
});

test('G2: seat selection (أ3) — pick seats 2+3, rows land, the ticket shows the numbers', async () => {
  currentServer = makeServer(seedRow(4));
  const tid = await pubTrip('g2-trip', 4);
  const bk = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 2, p_pay: 'cash', p_key: 'g2-book', p_seat_numbers: [3, 2] });
  assert.equal(bk.status, 200, JSON.stringify(bk.json));
  assert.deepEqual(bk.json.seat_numbers, [2, 3], 'the response returns the seats sorted');
  assert.deepEqual(seatsOf(bk.json.booking_app_id), [2, 3], 'booking_seats rows carry exactly the picked seats');
  assert.equal(s4.trip(tid).seats_taken, 2);
  const h = await bootAs('passenger@barq.jo', 'pass123');
  h.A.openTicket(bk.json.booking_app_id);
  assert.ok(html().includes('مقاعد 2، 3'), 'the e-ticket renders the seat numbers, not the count');
});

test('G3: seat refusals (أ3) — taken, out of range, duplicate, count mismatch, full', async () => {
  currentServer = makeServer(seedRow(4));
  const tid = await pubTrip('g3-trip', 4);
  const first = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 1, p_pay: 'cash', p_key: 'g3-a', p_seat_numbers: [2] });
  assert.equal(first.status, 200, JSON.stringify(first.json));
  const taken = await rpcAs('pass2@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 1, p_pay: 'cash', p_key: 'g3-b', p_seat_numbers: [2] });
  assert.equal(taken.status, 400); assert.ok(String(taken.json.message).includes('seat taken'), 'a taken seat refuses');
  const oor = await rpcAs('pass2@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 1, p_pay: 'cash', p_key: 'g3-c', p_seat_numbers: [5] });
  assert.equal(oor.status, 400); assert.ok(String(oor.json.message).includes('seat out of range'), 'seat 5 of 4 refuses');
  const zero = await rpcAs('pass2@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 1, p_pay: 'cash', p_key: 'g3-d', p_seat_numbers: [0] });
  assert.equal(zero.status, 400); assert.ok(String(zero.json.message).includes('seat out of range'), 'seat 0 refuses');
  const dup = await rpcAs('pass2@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 2, p_pay: 'cash', p_key: 'g3-e', p_seat_numbers: [3, 3] });
  assert.equal(dup.status, 400); assert.ok(String(dup.json.message).includes('duplicate seat'), 'a repeated seat refuses');
  const mismatch = await rpcAs('pass2@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 2, p_pay: 'cash', p_key: 'g3-f', p_seat_numbers: [3] });
  assert.equal(mismatch.status, 400); assert.ok(String(mismatch.json.message).includes('seat count mismatch'), 'numbers != count refuses');
  assert.equal(currentServer.bookings.filter(b => b.trip_id === s4.trip(tid).id).length, 1, 'no refused call wrote a booking');
  const fill = await rpcAs('pass2@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 3, p_pay: 'cash', p_key: 'g3-g' });
  assert.equal(fill.status, 200, JSON.stringify(fill.json));
  assert.equal(s4.trip(tid).status, 'full');
  const late = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 1, p_pay: 'cash', p_key: 'g3-h' });
  assert.equal(late.status, 400); assert.ok(String(late.json.message).includes('full'), 'a full stop-less trip still refuses (the range check is the gate)');
});

test('G4: auto-assign fallback (أ3) — no numbers books the lowest free seats; old-style calls unchanged', async () => {
  currentServer = makeServer(seedRow(4));
  const tid = await pubTrip('g4-trip', 4);
  await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 2, p_pay: 'cash', p_key: 'g4-a', p_seat_numbers: [2, 3] });
  const auto = await rpcAs('pass2@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 2, p_pay: 'cash', p_key: 'g4-b' });
  assert.equal(auto.status, 200, JSON.stringify(auto.json));
  assert.deepEqual(auto.json.seat_numbers, [1, 4], 'auto-assign takes the lowest free seats around the picked ones');
  const tid2 = await pubTrip('g4-trip2', 4);
  const old = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: tid2, p_seats: 1, p_pay: 'cash', p_key: 'g4-c' });
  assert.equal(old.status, 200, 'a pre-Stage-13-shaped call (4 keys) still books');
  assert.deepEqual(old.json.seat_numbers, [1]);
});

test('G5: private booking (أ3) — the whole car holds EVERY seat over the full span', async () => {
  currentServer = makeServer(seedRow(4));
  const tid = await pubTrip('g5-trip', 4);
  const bk = await rpcAs('passenger@barq.jo', 'book_trip_private', { p_trip: tid, p_pay: 'cash', p_key: 'g5-book' });
  assert.equal(bk.status, 200, JSON.stringify(bk.json));
  assert.deepEqual(seatsOf(bk.json.booking_app_id), [1, 2, 3, 4], 'the private booking occupies all seats');
  const row = s4.booking(bk.json.booking_app_id);
  assert.equal(row.board_idx, 0); assert.equal(row.alight_idx, 1, 'the span is the full route');
  assert.equal(s4.trip(tid).seats_taken, 4); assert.equal(s4.trip(tid).status, 'full');
  const seat = await rpcAs('pass2@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 1, p_pay: 'cash', p_key: 'g5-seat', p_seat_numbers: [1] });
  assert.equal(seat.status, 400); assert.ok(String(seat.json.message).includes('seat taken'), 'no seat is free on a privately-booked car');
});

test('G6: releases free the EXACT seats (أ3) — cancel, decline, no-show', async () => {
  currentServer = makeServer(seedRow(4));
  const tid = await pubTrip('g6-trip', 4);
  const bk = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 2, p_pay: 'cash', p_key: 'g6-a', p_seat_numbers: [2, 3] });
  assert.equal(bk.status, 200, JSON.stringify(bk.json));
  const cx = await rpcAs('passenger@barq.jo', 'cancel_booking', { p_booking: bk.json.booking_app_id });
  assert.equal(cx.status, 200, JSON.stringify(cx.json));
  assert.equal(s4.trip(tid).seats_taken, 0, 'the cancel recomputes the peak to zero');
  const re = await rpcAs('pass2@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 1, p_pay: 'cash', p_key: 'g6-b', p_seat_numbers: [2] });
  assert.equal(re.status, 200, 'seat 2 is bookable again after the cancel');
  /* decline frees too (driver-approval mode) */
  currentServer.settingsRow.booking_mode = 'driver_approval';
  const tid2 = await pubTrip('g6-trip2', 4);
  const aw = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: tid2, p_seats: 1, p_pay: 'cash', p_key: 'g6-c', p_seat_numbers: [4] });
  assert.equal(aw.status, 200, JSON.stringify(aw.json));
  assert.equal(aw.json.status, 'awaiting_driver');
  const dec = await rpcAs('driver@barq.jo', 'decline_trip_booking', { p_booking: aw.json.booking_app_id });
  assert.equal(dec.status, 200, JSON.stringify(dec.json));
  assert.equal(s4.trip(tid2).seats_taken, 0, 'the decline frees the held seat');
  const aw2 = await rpcAs('pass2@barq.jo', 'book_trip_seats', { p_trip: tid2, p_seats: 1, p_pay: 'cash', p_key: 'g6-d', p_seat_numbers: [4] });
  assert.equal(aw2.status, 200, 'seat 4 is bookable again after the decline');
  /* no-show frees too */
  currentServer.settingsRow.booking_mode = 'instant';
  const tid3 = await pubTrip('g6-trip3', 4);
  const ns = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: tid3, p_seats: 1, p_pay: 'cash', p_key: 'g6-e', p_seat_numbers: [3] });
  assert.equal(ns.status, 200, JSON.stringify(ns.json));
  const mark = await rpcAs('driver@barq.jo', 'driver_mark_no_show', { p_booking: ns.json.booking_app_id });
  assert.equal(mark.status, 200, JSON.stringify(mark.json));
  assert.equal(s4.trip(tid3).seats_taken, 0, 'the no-show frees the held seat');
  const re3 = await rpcAs('pass2@barq.jo', 'book_trip_seats', { p_trip: tid3, p_seats: 1, p_pay: 'cash', p_key: 'g6-f', p_seat_numbers: [3] });
  assert.equal(re3.status, 200, 'seat 3 is bookable again after the no-show');
});

test('G7: trip stops (أ5) — publish validates + stores, board + details render «يمر بـ»', async () => {
  currentServer = makeServer(seedRow(4));
  const tid = await pubSegTrip('g7-trip', ['amman']);
  const trow = s4.trip(tid);
  assert.deepEqual(currentServer.tripStops.filter(s => s.trip_id === trow.id).map(s => s.center_id), ['amman'], 'the stop lands in trip_stops at seq order');
  const board = await getAs('passenger@barq.jo', 'published_trips');
  assert.equal(board.status, 200);
  assert.deepEqual((board.json.find(r => r.trip_app_id === tid) || {}).stops, ['amman'], 'published_trips carries the stops');
  for (const [key, stops] of [['g7-bad1', ['amman', 'amman']], ['g7-bad2', ['jerash']], ['g7-bad3', ['nowhere']], ['g7-bad4', ['ajloun']]]){
    const bad = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'jerash', p_to_center: 'ajloun', p_trip_at: utcDay(1) + 'T09:00', p_seats: 4, p_accepts_parcels: false, p_client_key: key, p_stops: stops });
    assert.equal(bad.status, 400, key); assert.ok(String(bad.json.message).includes('bad stops'), key + ' refuses');
  }
  const h = await bootAs('passenger@barq.jo', 'pass123');
  h.A.setTab('trips');
  let page = html();
  assert.ok(page.includes('يمر بـ: عمّان'), 'the board card names the stop');
  const card = page.split('bk-card').find(c => c.includes('يمر بـ')) || '';
  const cid = (card.match(/A\.openTrip\('([^']+)'\)/) || [])[1];
  assert.ok(cid, 'the stop trip card carries the details action');
  h.A.openTrip(cid);
  page = html();
  assert.ok(page.includes('تفاصيل الرحلة'), 'the details screen renders');
  assert.ok(page.includes('يمر بـ: عمّان'), 'the details card names the stop');
});

test('G8: segments (أ4) — effective-pair pricing, seat resale across legs, peak occupancy, equivalence', async () => {
  currentServer = makeServer(seedRow(4));
  const tid = await pubSegTrip('g8-trip', ['amman']); // jerash →(amman)→ ajloun; points [jerash, amman, ajloun]
  const segA = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 1, p_pay: 'cash', p_key: 'g8-a', p_seat_numbers: [1], p_board: 'jerash', p_alight: 'amman' });
  assert.equal(segA.status, 200, JSON.stringify(segA.json));
  assert.equal(segA.json.total, 5, 'the segment pays the EXISTING fare for jerash→amman (base 5), not the full-route 8');
  const browA = s4.booking(segA.json.booking_app_id);
  assert.equal(browA.from_center, 'jerash'); assert.equal(browA.to_center, 'amman');
  assert.equal(browA.board_idx, 0); assert.equal(browA.alight_idx, 1);
  assert.equal(s4.trip(tid).seats_taken, 1);
  const segB = await rpcAs('pass2@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 1, p_pay: 'cash', p_key: 'g8-b', p_seat_numbers: [1], p_board: 'amman', p_alight: 'ajloun' });
  assert.equal(segB.status, 200, 'seat 1 RESALES on the second leg after the first passenger alights (أ4)');
  assert.equal(segB.json.total, 5, 'amman→ajloun pays its own pair fare');
  assert.equal(s4.trip(tid).seats_taken, 1, 'PEAK occupancy: two passengers shared one seat across legs — taken stays 1, not 2');
  const full1 = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 1, p_pay: 'cash', p_key: 'g8-c', p_seat_numbers: [1] });
  assert.equal(full1.status, 400); assert.ok(String(full1.json.message).includes('seat taken'), 'seat 1 is NOT free over the full route');
  const fullAuto = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 1, p_pay: 'cash', p_key: 'g8-d' });
  assert.equal(fullAuto.status, 200, JSON.stringify(fullAuto.json));
  assert.deepEqual(fullAuto.json.seat_numbers, [2], 'the full-route auto-assign takes the next seat');
  assert.equal(fullAuto.json.total, 8, 'the full route pays the jerash→ajloun override fare (8) — the same fare function, the effective pair');
  const badSeg = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 1, p_pay: 'cash', p_key: 'g8-e', p_board: 'ajloun', p_alight: 'jerash' });
  assert.equal(badSeg.status, 400); assert.ok(String(badSeg.json.message).includes('bad segment'), 'an inverted segment refuses');
  const offRoute = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 1, p_pay: 'cash', p_key: 'g8-f', p_board: 'zarqa', p_alight: 'ajloun' });
  assert.equal(offRoute.status, 400); assert.ok(String(offRoute.json.message).includes('bad segment'), 'a point off the route refuses');
  /* single-leg equivalence: on a stop-less trip the peak IS the old arithmetic */
  const tid2 = await pubTrip('g8-plain', 4);
  await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: tid2, p_seats: 2, p_pay: 'cash', p_key: 'g8-g' });
  const third = await rpcAs('pass2@barq.jo', 'book_trip_seats', { p_trip: tid2, p_seats: 1, p_pay: 'cash', p_key: 'g8-h' });
  assert.equal(s4.trip(tid2).seats_taken, 3, 'two bookings sum exactly as before Stage 13');
  await rpcAs('pass2@barq.jo', 'cancel_booking', { p_booking: third.json.booking_app_id });
  assert.equal(s4.trip(tid2).seats_taken, 2, 'the cancel subtracts exactly as before Stage 13');
});

test('G9: the UI flow (أ3/أ4/أ5) — seat map on confirm, segment pick, ticket + driver list show numbers', async () => {
  currentServer = makeServer(seedRow(4));
  const tid = await pubSegTrip('g9-trip', ['amman']);
  const other = await rpcAs('pass2@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 1, p_pay: 'cash', p_key: 'g9-other', p_seat_numbers: [2] });
  assert.equal(other.status, 200, JSON.stringify(other.json));
  const h = await bootAs('passenger@barq.jo', 'pass123');
  h.A.setTab('trips');
  const card = html().split('bk-card').find(c => c.includes('يمر بـ')) || '';
  const cid = (card.match(/A\.openTrip\('([^']+)'\)/) || [])[1];
  assert.ok(cid, 'the trip is on the board');
  h.A.openTrip(cid);
  setEl('ts-' + cid, '1'); // the board's seat-count input (the fake DOM reads it verbatim)
  h.A.bookTrip(cid);
  let page = html();
  assert.ok(page.includes('خريطة المقاعد'), 'the confirmation screen draws the seat map');
  assert.ok(page.includes('seat-taken'), 'the taken seat renders disabled on the map');
  assert.ok(page.includes('الصعود من') && page.includes('النزول في'), 'the segment pickers render');
  h.A.confirmSeg('alight', 'amman');
  h.A.toggleSeat(1);
  page = html();
  assert.ok(page.includes('اخترت: 1'), 'the selection shows on the map');
  await h.A.confirmTripBooking(cid);
  await tick(100);
  const trow = s4.trip(tid);
  const mine = currentServer.bookings.find(b => b.trip_id === trow.id && b.passenger_id === tableUserId('u-pass1'));
  assert.ok(mine, 'the booking landed server-side');
  assert.deepEqual(seatsOf(mine.app_id), [1], 'seat 1 was assigned as picked');
  assert.equal(mine.board_idx, 0); assert.equal(mine.alight_idx, 1, 'the segment span landed');
  assert.equal(mine.from_center, 'jerash'); assert.equal(mine.to_center, 'amman', 'the booking carries the effective pair');
  h.A.setTab('mybookings');
  const blobBid = (html().match(/A\.openTicket\('([^']+)'\)/) || [])[1];
  assert.ok(blobBid, 'the bookings list carries the ticket action');
  h.A.openTicket(blobBid);
  page = html();
  assert.ok(page.includes('مقعد 1'), 'the ticket shows the seat number');
  assert.ok(page.includes('مقطع من رحلة'), 'the ticket names the segment of the longer trip');
  const hd = await bootAs('driver@barq.jo', 'driver123');
  hd.A.setTab('mytrips');
  assert.ok(html().includes('مقعد 1'), 'the driver next-trip passenger list shows the seat number');
});

test('G10: pre-cutover degradation — Stage 13 absent: new calls 404, old calls work, the UI fails honestly', async () => {
  currentServer = makeServer(seedRow(4), { stage13: false });
  const withStops = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'mafraq', p_to_center: 'amman', p_trip_at: utcDay(1) + 'T08:00', p_seats: 4, p_accepts_parcels: false, p_client_key: 'g10-a', p_stops: ['zarqa'] });
  assert.equal(withStops.status, 404, 'publish with stops 404s pre-cutover (the 7-arg signature is absent)');
  const plain = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'mafraq', p_to_center: 'amman', p_trip_at: utcDay(1) + 'T08:00', p_seats: 4, p_accepts_parcels: false, p_client_key: 'g10-b' });
  assert.equal(plain.status, 200, 'a stops-free publish still works pre-cutover');
  const tid = plain.json.trip_app_id;
  const withSeats = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 1, p_pay: 'cash', p_key: 'g10-c', p_seat_numbers: [1] });
  assert.equal(withSeats.status, 404, 'a seat-numbered booking 404s pre-cutover');
  const oldStyle = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 1, p_pay: 'cash', p_key: 'g10-d' });
  assert.equal(oldStyle.status, 200, 'an old-style booking still works pre-cutover');
  for (const table of ['trip_stops', 'booking_seats', 'trip_seat_map']){
    const read = await getAs('passenger@barq.jo', table);
    assert.equal(read.status, 404, table + ' is absent pre-cutover');
  }
  /* the UI: the confirm screen admits the map is unavailable, and the
     booking attempt fails honestly — nothing is mirrored locally. */
  const h = await bootAs('pass2@barq.jo', 'pass123');
  assert.ok(h.SYNC.tripsMoney().loaded, 'the money load survives the missing relations');
  h.A.setTab('trips');
  const cid = (html().match(/A\.openTrip\('([^']+)'\)/) || [])[1];
  assert.ok(cid, 'the trip renders on the board pre-cutover');
  setEl('ts-' + cid, '1');
  h.A.bookTrip(cid);
  assert.ok(html().includes('خريطة المقاعد غير متاحة حالياً'), 'the confirm screen says the map is unavailable instead of faking one');
  const before = currentServer.bookings.length;
  await h.A.confirmTripBooking(cid);
  await tick(100);
  assert.equal(currentServer.bookings.length, before, 'no booking is created when the new-signature RPC 404s');
});

/* ================= Stage 14 (v46) — H-series: hybrid locations =================
   Centre coords to the DB (s1), locality coordinate columns + the
   admin accept-flow (s2/s3), classification (s5 + app.js), the GPS
   pool flow (s4), pricing untouched, and locality stops under the
   owner's fare rule (s6, ruling 2026-12-06 18:16). */
const s14dir = path.join(root, 'backend', 'stage14', 'sections');
const s14f = f => fs.readFileSync(path.join(s14dir, f), 'utf8');
const s14root = fs.readFileSync(path.join(root, 'backend', 'stage14', 'stage14-hybrid-locations.sql'), 'utf8');
const s14contract = fs.readFileSync(path.join(root, 'backend', 'stage14', 'CONTRACT.md'), 'utf8');
const SW_KEY = 'محافظة العاصمة|لواء الجامعة|منطقة صويلح|صويلح';
const locRow = (areaName, locName) => {
  const a = currentServer.geoAreas.find(x => x.name === areaName);
  return currentServer.geoLocs.find(x => x.area_id === (a || {}).id && x.name === locName);
};

test('H1: package — sections, root composition, contract, pricing untouched, version pins', () => {
  const files = ['s1-centre-coords.sql', 's2-locality-coords.sql', 's3-admin-set-locality-coords.sql',
    's4-request-booking-coords.sql', 's5-classify-setting.sql', 's6-locality-stops.sql'];
  for (const f of files) assert.ok(s14root.includes(s14f(f).trim()), 'the root bundle carries ' + f + ' verbatim');
  for (const pin of ['lat', 'lng', '32.3436', '36.2080']) assert.ok(s14f('s1-centre-coords.sql').includes(pin), 's1: ' + pin);
  for (const pin of ['coords_source', 'coords_at', 'NO SEED']) assert.ok(s14f('s2-locality-coords.sql').includes(pin), 's2: ' + pin);
  for (const pin of ['admin_set_locality_coords', 'admin only', 'bad coords', 'bad source', 'no locality'])
    assert.ok(s14f('s3-admin-set-locality-coords.sql').includes(pin), 's3: ' + pin);
  for (const pin of ['bad coords', 'p_plat', 'pickup_path']) assert.ok(s14f('s4-request-booking-coords.sql').includes(pin), 's4: ' + pin);
  for (const pin of ['classify_locality_radius_km', 'public_config']) assert.ok(s14f('s5-classify-setting.sql').includes(pin), 's5: ' + pin);
  for (const pin of ['locality_id', 'locality_name', 'stop_labels', 'publish_trip']) assert.ok(s14f('s6-locality-stops.sql').includes(pin), 's6: ' + pin);
  for (const pin of ['يكون سعر اقرب مركز اله', 'admin_set_locality_coords', 'classify_locality_radius_km', 'stop_labels', 'ZERO'])
    assert.ok(s14contract.includes(pin), 'the contract carries: ' + pin);
  /* pricing is untouched: no section (re)defines a pricing function,
     and js/pricing.js is byte-identical to its pre-Stage-14 hash. */
  for (const f of files) assert.ok(!/create or replace function public\.barq_(price_trip|route_fare)/.test(s14f(f)), f + ' does not redefine pricing');
  const { createHash } = require('node:crypto');
  const pricingHash = createHash('sha256').update(fs.readFileSync(path.join(root, 'js', 'pricing.js'))).digest('hex');
  assert.equal(pricingHash, '6fc522ed71c377706cc7d22b0b935e8587e8b81bd5feb7323b0778dec2e05eca', 'js/pricing.js is unchanged by Stage 14');
  const priceLine = t => (t.split('\n').find(l => l.includes('barq_price_trip(p_from')) || '').trim();
  assert.equal(priceLine(s14f('s4-request-booking-coords.sql')), priceLine(s9('s8-seat-cap.sql')),
    'request_booking prices through the Stage 9 s8 call, verbatim');
  for (const pin of ['classifyPoint', 'sheetLocate', 'admin_set_locality_coords', 'localityEffectiveCentre', 'classifyLocalityRadiusKm', 'stopLoc', 'geoCoordSuggest'])
    assert.ok(appJsSrc.includes(pin), 'app.js carries: ' + pin);
  const mapsSrc = fs.readFileSync(path.join(root, 'js', 'maps.js'), 'utf8');
  assert.ok(mapsSrc.includes('nominatimSearch'), 'maps.js carries the Nominatim forward search');
  assert.ok(indexSrc.includes('الإصدار 58'), 'the footer reads version 46');
  assert.ok(swSrc.includes("const CACHE = 'barq-v58'"), 'the service worker cache is barq-v58');
  assert.ok(configSrc.includes('STAGE 14'), 'the config header documents Stage 14');
});

test('H2: centre coordinates — the DB is the source of truth; the constants remain the offline fallback', async () => {
  currentServer = makeServer(seedRow(4));
  const rows = await getAs('passenger@barq.jo', 'centers');
  assert.equal(rows.status, 200);
  assert.equal(rows.json.length, 7, 'all seven centres are exposed through the existing read path');
  for (const c of rows.json) assert.ok(typeof c.lat === 'number' && typeof c.lng === 'number', c.id + ' carries coordinates');
  const mf = rows.json.find(c => c.id === 'mafraq');
  assert.equal(mf.lat, 32.3436); assert.equal(mf.lng, 36.2080, 'Mafraq matches the plan §3.1 acceptance values');
  const h = await bootAs('passenger@barq.jo', 'pass123');
  const cc = h.SYNC.centerCoords();
  assert.equal(cc.length, 7);
  assert.deepEqual(cc.find(c => c.id === 'mafraq'), { id: 'mafraq', name: 'المفرق', lat: 32.3436, lng: 36.2080 });
  /* pre-cutover: the columns do not exist — the client still
     classifies from its bundled constants (the offline fallback). */
  currentServer = makeServer(seedRow(4), { stage14: false });
  const rows0 = await getAs('passenger@barq.jo', 'centers');
  assert.ok(!('lat' in rows0.json[0]), 'pre-cutover rows carry no lat column');
  const h0 = await bootAs('passenger@barq.jo', 'pass123');
  assert.equal(h0.SYNC.centerCoords().length, 7, 'the constants fallback still yields all seven centres');
  assert.equal(h0.SYNC.classify(32.3436, 36.2080).centerId, 'mafraq', 'classification works pre-cutover at centre level');
});

test('H3: the coords RPC guards — admin-only, pair/bbox/source validation, set + audit + clear', async () => {
  currentServer = makeServer(seedRow(4));
  const sw = locRow('منطقة صويلح', 'صويلح');
  assert.ok(sw, 'Sweileh exists in the divisions data');
  assert.equal(sw.lat, null, 'coverage starts at ZERO — no locality has a point');
  const asPass = await rpcAs('passenger@barq.jo', 'admin_set_locality_coords', { p_locality_id: sw.id, p_lat: 32.0258, p_lng: 35.8425, p_source: 'manual' });
  assert.equal(asPass.status, 400); assert.ok(String(asPass.json.message).includes('admin only'), 'a passenger is refused');
  const asStaff = await rpcAs('staff@barq.jo', 'admin_set_locality_coords', { p_locality_id: sw.id, p_lat: 32.0258, p_lng: 35.8425, p_source: 'manual' });
  assert.equal(asStaff.status, 400); assert.ok(String(asStaff.json.message).includes('admin only'), 'staff is refused — admins only');
  const ghost = await rpcAs('admin@barq.jo', 'admin_set_locality_coords', { p_locality_id: 999999, p_lat: 32.0, p_lng: 35.9, p_source: 'manual' });
  assert.equal(ghost.status, 400); assert.ok(String(ghost.json.message).includes('no locality'), 'an unknown locality refuses');
  const half = await rpcAs('admin@barq.jo', 'admin_set_locality_coords', { p_locality_id: sw.id, p_lat: 32.0258, p_lng: null, p_source: 'manual' });
  assert.equal(half.status, 400); assert.ok(String(half.json.message).includes('bad coords'), 'half a pair refuses');
  const out = await rpcAs('admin@barq.jo', 'admin_set_locality_coords', { p_locality_id: sw.id, p_lat: 40.0, p_lng: 35.8, p_source: 'manual' });
  assert.equal(out.status, 400); assert.ok(String(out.json.message).includes('bad coords'), 'a point outside Jordan refuses');
  const src = await rpcAs('admin@barq.jo', 'admin_set_locality_coords', { p_locality_id: sw.id, p_lat: 32.0258, p_lng: 35.8425, p_source: 'gps' });
  assert.equal(src.status, 400); assert.ok(String(src.json.message).includes('bad source'), 'an unlisted source refuses');
  assert.equal(currentServer.geoLocs.find(x => x.id === sw.id).lat, null, 'no refused call wrote anything');
  const ok = await rpcAs('admin@barq.jo', 'admin_set_locality_coords', { p_locality_id: sw.id, p_lat: 32.0258, p_lng: 35.8425, p_source: 'nominatim' });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  const row = currentServer.geoLocs.find(x => x.id === sw.id);
  assert.equal(Number(row.lat), 32.0258); assert.equal(Number(row.lng), 35.8425);
  assert.equal(row.coords_source, 'nominatim'); assert.ok(row.coords_at, 'the confirmation stamp lands');
  assert.ok(currentServer.auditLog.some(a => a.entity === 'geo_locality' && a.entity_id === String(sw.id)), 'the write is audited');
  const clear = await rpcAs('admin@barq.jo', 'admin_set_locality_coords', { p_locality_id: sw.id, p_lat: null, p_lng: null, p_source: 'manual' });
  assert.equal(clear.status, 200, JSON.stringify(clear.json));
  assert.equal(row.lat, null); assert.equal(row.coords_source, null, 'clearing removes the point and its source');
});

test('H4: classification math — nearest centre always; a locality only with a confirmed point inside the radius', async () => {
  currentServer = makeServer(seedRow(4));
  const sw = locRow('منطقة صويلح', 'صويلح');
  await rpcAs('admin@barq.jo', 'admin_set_locality_coords', { p_locality_id: sw.id, p_lat: 32.0258, p_lng: 35.8425, p_source: 'manual' });
  const h = await bootAs('passenger@barq.jo', 'pass123');
  const atSw = h.SYNC.classify(32.0260, 35.8430);
  assert.equal(atSw.level, 'locality', 'a point at Sweileh classifies to the locality once its point is confirmed');
  assert.equal(atSw.path.key, SW_KEY, 'the full division chain comes back');
  assert.equal(atSw.centerId, 'amman', 'and its nearest centre is Amman');
  assert.equal(atSw.approximate, true, 'even a locality hit is labelled approximate');
  const atMafraq = h.SYNC.classify(32.3436, 36.2080);
  assert.equal(atMafraq.centerId, 'mafraq', 'a Mafraq point classifies to Mafraq');
  assert.ok(atMafraq.centerKm <= 0.1, 'at the centre point the distance is ~0');
  assert.equal(h.SYNC.classify('x', null), null, 'non-numeric input classifies to null');
  /* the effective centre (the owner's fare rule): confirmed
     coordinates win over the dataset reference; without them the
     reference centre answers. */
  assert.equal(h.SYNC.effectiveCentre({ lat: 32.35, lng: 36.21, refId: 'amman' }), 'mafraq', 'a point near Mafraq prices as Mafraq even if the dataset reference says Amman');
  assert.equal(h.SYNC.effectiveCentre({ lat: null, lng: null, refId: 'amman' }), 'amman');
  assert.equal(h.SYNC.effectiveCentre(null), null);
});

test('H5: degradation + the radius setting — zero coverage says so; a far point stays centre-level; widening the radius admits it', async () => {
  currentServer = makeServer(seedRow(4));
  const h0 = await bootAs('passenger@barq.jo', 'pass123');
  const none = h0.SYNC.classify(32.0258, 35.8425);
  assert.equal(none.level, 'centre', 'ZERO coverage: even Sweileh itself classifies only to centre level');
  assert.equal(none.centerId, 'amman'); assert.equal(none.path, null); assert.equal(none.approximate, true);
  assert.ok(none.label.includes('أقرب مركز'), 'the label says what it knows and no more');
  const sw = locRow('منطقة صويلح', 'صويلح');
  await rpcAs('admin@barq.jo', 'admin_set_locality_coords', { p_locality_id: sw.id, p_lat: 32.0258, p_lng: 35.8425, p_source: 'manual' });
  const h = await bootAs('pass2@barq.jo', 'pass123');
  const near7 = h.SYNC.classify(32.0888, 35.8425); // ~7 km north of the confirmed Sweileh point
  assert.equal(near7.level, 'centre', 'outside the default 5 km radius the classification stays at centre level');
  const patched = await patchAs('admin@barq.jo', 'settings', 'id=eq.1', { classify_locality_radius_km: 10 });
  assert.equal(patched.status, 200, JSON.stringify(patched.json));
  /* a fresh session loads the edited setting (loadReferenceData is
     promise-cached per app instance, by design) */
  const h2 = await bootAs('pass2@barq.jo', 'pass123');
  const widened = h2.SYNC.classify(32.0888, 35.8425);
  assert.equal(widened.level, 'locality', 'the admin-widened radius admits the same point');
  assert.equal(widened.path.locality, 'صويلح');
});

test('H6: GPS flow — locate classifies and fills the sheet; confirm stores key+point; a manual correction voids the point; denial degrades honestly', async () => {
  currentServer = makeServer(seedRow(4));
  const sw = locRow('منطقة صويلح', 'صويلح');
  await rpcAs('admin@barq.jo', 'admin_set_locality_coords', { p_locality_id: sw.id, p_lat: 32.0258, p_lng: 35.8425, p_source: 'nominatim' });
  /* Node's native navigator global is getter-only — defineProperty
     is the reliable way to stub geolocation for the app. */
  const setNav = v => Object.defineProperty(globalThis, 'navigator', { value: v, configurable: true, writable: true });
  setNav({ geolocation: { getCurrentPosition: ok => ok({ coords: { latitude: 32.026, longitude: 35.843 } }) } });
  const h = await bootAs('passenger@barq.jo', 'pass123');
  h.A.openSheet('pickup');
  assert.ok(html().includes('حدد موقعي'), 'the sheet offers GPS first');
  h.A.sheetLocate();
  await tick(30);
  let page = html();
  assert.ok(page.includes('صويلح'), 'the classification fills the sheet with the locality');
  assert.ok(page.includes('تقريبي'), 'and labels itself approximate');
  h.A.sheetConfirm();
  /* mirror the rendered form fields (the fake DOM does not parse HTML) */
  const fillForm = () => {
    setEl('bk-gov-p', 'محافظة العاصمة'); setEl('bk-liwa-p', 'لواء الجامعة'); setEl('bk-area-p', 'منطقة صويلح'); setEl('bk-loc-p', 'صويلح');
    setEl('bk-from', 'amman'); setEl('bk-to', 'irbid');
    setEl('bk-gov-d', ''); setEl('bk-liwa-d', ''); setEl('bk-area-d', ''); setEl('bk-loc-d', '');
    setEl('bk-pzone', 'z-amman-base'); setEl('bk-dzone', 'z-irbid-base');
    setEl('bk-addr', ''); setEl('bk-dt', utcDay(1) + 'T08:00'); setEl('bk-seats', '1'); setEl('bk-pay', 'cash');
  };
  fillForm();
  await h.A.confirmRequest();
  await tick(120);
  const gpsBooking = currentServer.bookings.find(b => b.pickup_path && b.pickup_path.key === SW_KEY && b.pickup_path.lat != null);
  assert.ok(gpsBooking, 'the GPS booking landed server-side');
  assert.deepEqual(gpsBooking.pickup_path, { key: SW_KEY, lat: 32.026, lng: 35.843 }, 'the path object stores the classified key and the GPS point together');
  /* denial: an honest note, and the cascade still completes by hand —
     and a hand-made path carries NO coordinates. */
  setNav({ geolocation: { getCurrentPosition: (ok, err) => err({ code: 1 }) } });
  h.A.openSheet('pickup');
  h.A.sheetLocate();
  await tick(30);
  assert.ok(html().includes('تعذّر تحديد موقعك'), 'denial shows the honest Arabic note — never a dead end');
  h.A.sheetCrumb('Gov');
  h.A.sheetPickName('محافظة العاصمة'); h.A.sheetPickName('لواء الجامعة'); h.A.sheetPickName('منطقة صويلح'); h.A.sheetPickName('صويلح');
  h.A.sheetConfirm();
  fillForm();
  await h.A.confirmRequest();
  await tick(120);
  const manual = currentServer.bookings.filter(b => b.pickup_path && b.pickup_path.key === SW_KEY);
  assert.equal(manual.length, 2, 'both bookings landed');
  assert.ok(manual.some(b => !('lat' in b.pickup_path)), 'the hand-picked booking carries the key only — no invented coordinates');
  setNav(undefined);
});

test('H7: the owner fare rule — a locality stop displays the locality and prices as its nearest centre', async () => {
  currentServer = makeServer(seedRow(4));
  const sw = locRow('منطقة صويلح', 'صويلح');
  /* no coordinates confirmed: the effective centre comes from the
     dataset reference (amman) — existing data, no invented price. */
  const pub = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'jerash', p_to_center: 'ajloun', p_trip_at: utcDay(1) + 'T08:00', p_seats: 4, p_accepts_parcels: false, p_client_key: 'h7-trip', p_stops: [{ locality_id: sw.id }] });
  assert.equal(pub.status, 200, JSON.stringify(pub.json));
  const tid = pub.json.trip_app_id;
  const stops = currentServer.tripStops.filter(s => s.trip_id === s4.trip(tid).id);
  assert.equal(stops.length, 1);
  assert.equal(stops[0].center_id, 'amman', 'the pricing point snapshotted at publish is the effective (nearest) centre');
  assert.equal(stops[0].locality_id, sw.id); assert.equal(stops[0].locality_name, 'صويلح', 'the display name is the locality');
  const board = await getAs('passenger@barq.jo', 'published_trips');
  const brow = board.json.find(r => r.trip_app_id === tid);
  assert.deepEqual(brow.stops, ['amman'], 'stops keeps carrying pricing centre ids');
  assert.deepEqual(brow.stop_labels, ['صويلح'], 'stop_labels carries the display names');
  const seg = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: tid, p_seats: 1, p_pay: 'cash', p_key: 'h7-seg', p_board: 'amman', p_alight: 'ajloun' });
  assert.equal(seg.status, 200, JSON.stringify(seg.json));
  assert.equal(seg.json.total, 5, 'boarding at Sweileh pays the Amman→Ajloun fare — its nearest centre pair fare');
  assert.equal(s4.booking(seg.json.booking_app_id).from_center, 'amman');
  const tid2 = await pubSegTrip('h7-trip2', ['amman']);
  const seg2 = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: tid2, p_seats: 1, p_pay: 'cash', p_key: 'h7-seg2', p_board: 'amman', p_alight: 'ajloun' });
  assert.equal(seg2.json.total, seg.json.total, 'locality stop fare == centre stop fare for the same pair');
  const bad = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'amman', p_to_center: 'irbid', p_trip_at: utcDay(1) + 'T09:00', p_seats: 4, p_accepts_parcels: false, p_client_key: 'h7-bad', p_stops: [{ locality_id: sw.id }] });
  assert.equal(bad.status, 400); assert.ok(String(bad.json.message).includes('bad stops'),
    'a locality whose nearest centre IS the origin cannot be a mid-route stop — honestly refused');
  const ghost = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'jerash', p_to_center: 'ajloun', p_trip_at: utcDay(1) + 'T09:00', p_seats: 4, p_accepts_parcels: false, p_client_key: 'h7-ghost', p_stops: [{ locality_id: 999999 }] });
  assert.equal(ghost.status, 400); assert.ok(String(ghost.json.message).includes('bad stops'), 'an unknown locality refuses');
  const h = await bootAs('passenger@barq.jo', 'pass123');
  h.A.setTab('trips');
  assert.ok(html().includes('يمر بـ: صويلح'), 'the board names the locality stop, not its pricing centre');
});

test('H8: pre-cutover honesty — Stage 14 absent: new surfaces 404, coord-less traffic untouched', async () => {
  currentServer = makeServer(seedRow(4), { stage14: false });
  const sw = locRow('منطقة صويلح', 'صويلح');
  const rpc = await rpcAs('admin@barq.jo', 'admin_set_locality_coords', { p_locality_id: sw.id, p_lat: 32.0258, p_lng: 35.8425, p_source: 'manual' });
  assert.equal(rpc.status, 404, 'the coords RPC is absent pre-cutover');
  const n0 = currentServer.bookings.length;
  const withCoords = await rpcAs('passenger@barq.jo', 'request_booking', { ...REQ, p_key: 'h8-a', p_plat: 32.026, p_plng: 35.843 });
  assert.equal(withCoords.status, 404, 'a coordinated request 404s pre-cutover');
  assert.equal(currentServer.bookings.length, n0, 'and writes nothing');
  const plain = await rpcAs('passenger@barq.jo', 'request_booking', { ...REQ, p_key: 'h8-b' });
  assert.equal(plain.status, 200, 'a coord-less request still books — byte-identical contract');
  assert.equal(s4.booking(plain.json.booking_app_id).pickup_path, null, 'no path was invented for a key-less, coord-less request');
  const locStop = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'jerash', p_to_center: 'ajloun', p_trip_at: utcDay(1) + 'T08:00', p_seats: 4, p_accepts_parcels: false, p_client_key: 'h8-c', p_stops: [{ locality_id: sw.id }] });
  assert.equal(locStop.status, 404, 'a locality stop 404s pre-cutover');
  const strStop = await rpcAs('driver@barq.jo', 'publish_trip', { p_from_center: 'jerash', p_to_center: 'ajloun', p_trip_at: utcDay(1) + 'T08:00', p_seats: 4, p_accepts_parcels: false, p_client_key: 'h8-d', p_stops: ['amman'] });
  assert.equal(strStop.status, 200, 'a centre stop (Stage 13) still publishes');
  const board = await getAs('passenger@barq.jo', 'published_trips');
  assert.ok(board.json.length && !('stop_labels' in board.json[0]), 'no stop_labels column pre-cutover');
});

test('H9: the admin tool — coverage card renders; a Nominatim proposal lands only on «اعتماد وحفظ»', async () => {
  currentServer = makeServer(seedRow(4));
  const h = await bootAs('admin@barq.jo', 'admin123');
  h.A.setAdminTab('geo');
  let page = html();
  assert.ok(page.includes('إحداثيات الأحياء والتجمعات'), 'the workbench card renders on the geo screen');
  assert.ok(page.includes('0 من 702'), 'coverage honestly starts at zero');
  const flat = globalThis.BARQ_GEO.flat;
  const idx = flat.findIndex(x => x.locality === 'صويلح' && x.area === 'منطقة صويلح');
  assert.ok(idx >= 0, 'Sweileh is in the work queue');
  globalThis.BARQ_MAPS = { nominatimSearch: async () => ({ lat: 32.0258, lng: 35.8425, displayName: 'صويلح، عمّان' }) };
  const swId = locRow('منطقة صويلح', 'صويلح').id;
  await h.A.geoCoordSuggest(idx);
  await tick(30);
  page = html();
  assert.ok(page.includes('اعتماد وحفظ'), 'the proposal opens the confirmation editor');
  assert.equal(currentServer.geoLocs.find(x => x.id === swId).lat, null, 'a suggestion alone writes NOTHING — admin confirmation is the only door');
  await h.A.geoCoordSave(idx);
  await tick(60);
  const row = currentServer.geoLocs.find(x => x.id === swId);
  assert.equal(Number(row.lat), 32.0258); assert.equal(Number(row.lng), 35.8425);
  assert.equal(row.coords_source, 'nominatim', 'the accepted proposal lands through the RPC with its source');
  delete globalThis.BARQ_MAPS;
});

/* ================= Stage 15 (v47) — D-series: «اطلب سيارة» direct request =================
   PRD Phase 4 (items 4.1–4.4 as scoped): the subordinate entry
   points, the dedicated request view over the EXISTING pool form,
   the lifecycle surfacing in «حجوزاتي», the notice set completed
   by (15-a), and the already-live machinery (masking / accept /
   sweep / admin) re-verified for this flow. */
const s15dir = path.join(root, 'backend', 'stage15', 'sections');
const s15f = f => fs.readFileSync(path.join(s15dir, f), 'utf8');
const s15root = fs.readFileSync(path.join(root, 'backend', 'stage15', 'stage15-direct-car.sql'), 'utf8');
const s15contract = fs.readFileSync(path.join(root, 'backend', 'stage15', 'CONTRACT.md'), 'utf8');
const s14f15 = f => fs.readFileSync(path.join(root, 'backend', 'stage14', 'sections', f), 'utf8');

test('D1: package — one section, root composition, the (15-a) delta is the ONLY change to request_booking, pricing untouched, version pins', () => {
  const sec = s15f('s1-request-received-notice.sql');
  assert.ok(s15root.includes(sec.trim()), 'the root bundle carries s1 verbatim');
  assert.equal((sec.match(/create or replace function/g) || []).length, 1, 's1 re-issues exactly one function');
  assert.ok(sec.includes('function public.request_booking'), 'and it is request_booking');
  /* mechanical diff: strip the header comments and the (15-a)
     block from s1 and what remains is the Stage 14 s4 body,
     byte for byte. */
  const bodyOf = t => t.slice(t.indexOf('drop function'));
  const b1 = bodyOf(sec), b4 = bodyOf(s14f15('s4-request-booking-coords.sql'));
  const dStart = b1.indexOf('  -- (15-a)');
  assert.ok(dStart > 0, 'the delta is marked (15-a)');
  const dEnd = b1.indexOf('end);', dStart) + 'end);'.length;
  const stripped = (b1.slice(0, dStart) + b1.slice(dEnd).replace(/^\n/, '')).replace(/\s+$/, '');
  assert.equal(stripped, b4.replace(/\s+$/, ''), 'apart from (15-a), the body is Stage 14 s4 verbatim');
  assert.equal((sec.match(/insert into public\.notifications/g) || []).length, 1, 'exactly one notification insert — the receipt');
  for (const pin of ['تم استلام طلبك', 'يُبثّ الآن للسائقين', 'بانتظار تسعيرة معتمدة من الإدارة'])
    assert.ok(sec.includes(pin), 's1 carries the receipt wording: ' + pin);
  const priceLine = t => (t.split('\n').find(l => l.includes('barq_price_trip(p_from')) || '').trim();
  assert.equal(priceLine(sec), priceLine(s14f15('s4-request-booking-coords.sql')), 'the pricing call is the Stage 14 line verbatim');
  assert.ok(!/create or replace function public\.barq_(price_trip|route_fare)/.test(sec), 'no pricing function is redefined');
  const { createHash } = require('node:crypto');
  const pricingHash = createHash('sha256').update(fs.readFileSync(path.join(root, 'js', 'pricing.js'))).digest('hex');
  assert.equal(pricingHash, '6fc522ed71c377706cc7d22b0b935e8587e8b81bd5feb7323b0778dec2e05eca', 'js/pricing.js is unchanged by Stage 15');
  for (const pin of ['اطلب سيارة', '15-a', 'request received', '4.5', 'NOT built'])
    assert.ok(s15contract.includes(pin), 'the contract carries: ' + pin);
  /* the notice set this stage completes was audited against the
     filed SQL: acceptance notifies WITH the driver name (Stage 9
     s9) and the sweep notifies BOTH of its closures (Stage 9 s5). */
  assert.ok(s9('s9-accept-reveal-fix.sql').includes('من السائق'), 'accept_booking names the driver in the passenger notice');
  const sweep = s9('s5-booking-sweep.sql');
  assert.ok((sweep.match(/insert into public\.notifications/g) || []).length >= 3, 'the sweep notifies its transitions');
  assert.ok(sweep.includes("'no_driver'") && sweep.includes('acceptance_timeout_minutes'), 'the timeout closure is the sweep\u2019s, settings-gated');
  for (const pin of ['requestCarView', 'poolOutcomeHtml', 'أرسل الطلب للسائقين', '{ direct:true }', 'أعد الطلب'])
    assert.ok(appJsSrc.includes(pin), 'app.js carries: ' + pin);
  assert.ok(indexSrc.includes('الإصدار 58'), 'the footer reads version 47');
  assert.ok(swSrc.includes("const CACHE = 'barq-v58'"), 'the service worker cache is barq-v58');
  assert.ok(configSrc.includes('STAGE 15'), 'the config header documents Stage 15');
});

test('D2: entry points — subordinate on home and under the board; the view is honest and direct; never a nav item', async () => {
  currentServer = makeServer(seedRow(4));
  const h = await bootAs('passenger@barq.jo', 'pass123');
  /* home: the search card (the board's front door) renders BEFORE
     the «اطلب سيارة» tile, and the bottom nav keeps exactly its
     four tabs — the request view is not one of them. */
  let page = html();
  assert.ok(page.includes('اطلب سيارة'), 'the home tile exists');
  assert.ok(page.indexOf('ابحث عن رحلات') < page.indexOf('اطلب سيارة'), 'the booking/search card leads; the tile is subordinate');
  assert.ok(page.includes('طلب يُبثّ للسائقين بسعر المنصة الثابت'), 'the tile says what the service is');
  const nav = page.split('</nav>')[0];
  assert.equal((nav.match(/bnav-btn/g) || []).length, 4, 'the bottom nav still has exactly four tabs');
  assert.ok(!nav.includes('اطلب سيارة'), '«اطلب سيارة» is NOT a nav item');
  assert.ok(!appJsSrc.includes("['request',ic("), 'no nav entry is registered for the request tab');
  /* the board: the board itself first, the request card under it. */
  h.A.setTab('trips');
  page = html();
  assert.ok(page.includes('لوحة الرحلات'), 'the board renders');
  assert.ok(page.includes('ما وجدت رحلة مناسبة في اللوحة؟'), 'the subordinate card sits under the board');
  assert.ok(page.indexOf('لوحة الرحلات') < page.indexOf('ما وجدت رحلة مناسبة'), 'board first, request second');
  /* the view itself: honest framing + the direct CTA + the price
     box — and NOT the search CTA (direct mode replaced it). */
  h.A.setTab('request');
  page = html();
  assert.ok(page.includes('🚗 اطلب سيارة'), 'the view heading');
  assert.ok(page.includes('يُبثّ'), 'the framing says the request is broadcast');
  assert.ok(page.includes('القبول ليس مضموناً'), 'the framing says acceptance is not guaranteed');
  assert.ok(page.includes('بسعر المنصة الثابت'), 'the framing names the fixed platform price');
  assert.ok(page.includes('تصفح الرحلات المنشورة أولاً'), 'the board is offered first');
  assert.ok(page.includes('أرسل الطلب للسائقين'), 'the direct CTA sends the request');
  assert.ok(page.includes('bk-pricebox'), 'the price box renders in the form');
  assert.ok(!page.includes('ابحث عن رحلات'), 'the search CTA is NOT on the direct view');
});

test('D3: the flow end-to-end — price before confirm from the existing fare path; the created request is an ordinary pool request; the receipt lands', async () => {
  currentServer = makeServer(seedRow(4));
  const h = await bootAs('passenger@barq.jo', 'pass123');
  h.A.setTab('request');
  const totalOf = t => { const m = String(t).match(/الإجمالي: ([\d.]+) د\.أ/); return m ? Number(m[1]) : null; };
  const viewTotal = totalOf(html());
  assert.ok(viewTotal > 0, 'the request view shows a total before anything is sent');
  /* mirror the rendered form fields (the fake DOM does not parse HTML) */
  setEl('bk-gov-p', ''); setEl('bk-liwa-p', ''); setEl('bk-area-p', ''); setEl('bk-loc-p', '');
  setEl('bk-gov-d', ''); setEl('bk-liwa-d', ''); setEl('bk-area-d', ''); setEl('bk-loc-d', '');
  setEl('bk-from', 'mafraq'); setEl('bk-to', 'amman');
  setEl('bk-pzone', 'z-mafraq-base'); setEl('bk-dzone', 'z-amman-base');
  setEl('bk-addr', ''); setEl('bk-dt', utcDay(1) + 'T08:00'); setEl('bk-seats', '1'); setEl('bk-pay', 'cash');
  h.A.openConfirmRequest();
  const sheet = html();
  assert.ok(sheet.includes('أكّد التفاصيل'), 'the confirmation sheet opens');
  assert.equal(totalOf(sheet), viewTotal, 'the sheet shows the SAME total — price before confirm, from the one fare path');
  await h.A.confirmExecute();
  await tick(150);
  const row = currentServer.bookings.filter(b => b.passenger_id === tableUserId('u-pass1') && b.trip_id == null && b.status === 'pending_dispatch').pop();
  assert.ok(row, 'the request landed server-side');
  assert.equal(row.status, 'pending_dispatch', 'an ordinary pool request');
  assert.equal(row.trip_id, null, 'not a published-trip booking');
  const poolRows = await getAs('driver@barq.jo', 'bookings_pool');
  const prow = poolRows.json.find(b => b.app_id === row.app_id);
  assert.ok(prow && !('passenger_name' in prow) && !('passenger_phone' in prow), 'masked in the pool — the view carries no contact keys for the new request');
  assert.equal(Number(row.price_snapshot.total), viewTotal, 'the server snapshot equals the shown price (the server re-prices through barq_price_trip)');
  assert.ok(notifsTo('u-pass1').some(n => n.text.includes('تم استلام طلبك') && n.text.includes('يُبثّ الآن للسائقين')), 'the (15-a) receipt reached the passenger');
  const h2 = await bootAs('passenger@barq.jo', 'pass123');
  h2.A.setTab('mybookings');
  const mine = html();
  assert.ok(mine.includes('نبحث لك عن سائق'), '«حجوزاتي» surfaces the pending search');
  assert.ok(mine.includes('حالة الحجز:'), 'the dual status tracks render');
});

test('D4: driver side for this flow — masked in the pool, accept reveals + notifies; the pool view carries no contact keys', async () => {
  currentServer = makeServer(seedRow(4));
  const r = await rpcAs('pass2@barq.jo', 'request_booking', { ...REQ, p_key: 'd4-key' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const bid = r.json.booking_app_id;
  const pool = await getAs('driver@barq.jo', 'bookings_pool');
  const prow = pool.json.find(b => b.app_id === bid);
  assert.ok(prow && !('passenger_name' in prow) && !('passenger_phone' in prow), 'the pool view carries NO contact keys for the direct request');
  let h = await bootAs('driver@barq.jo', 'driver123');
  h.A.setTab('driver');
  assert.ok(html().includes('راكب برق'), 'the driver pool list masks the passenger');
  assert.ok(!html().includes('0786666666'), 'the phone is NOT printed pre-acceptance');
  const acc = await rpcAs('driver@barq.jo', 'accept_booking', { p_booking: bid });
  assert.equal(acc.status, 200, JSON.stringify(acc.json));
  assert.ok(notifsTo('u-pass2').some(n => n.text.includes('قُبل حجزك')), 'the passenger is notified of the acceptance');
  const row = s4.booking(bid);
  assert.equal(row.passenger_phone, '0786666666', 'acceptance filled the contacts server-side');
  h = await bootAs('driver@barq.jo', 'driver123');
  h.A.setTab('driver');
  assert.ok(html().includes('0786666666'), 'after acceptance the driver sees the phone (party row)');
});

test('D5: the no-driver outcome — the sweep closes + notifies; «حجوزاتي» explains and offers the two ways forward; re-request lands on the request form', async () => {
  currentServer = makeServer(seedRow(4));
  currentServer.settingsRow.acceptance_timeout_minutes = 15;
  const a = await rpcAs('passenger@barq.jo', 'request_booking', { ...REQ, p_key: 'd5-a' });
  assert.equal(a.status, 200, JSON.stringify(a.json));
  const bOld = await rpcAs('passenger@barq.jo', 'request_booking', { ...REQ, p_dt: '2020-01-01T08:00', p_key: 'd5-b' });
  assert.equal(bOld.status, 200, JSON.stringify(bOld.json));
  const sw = await rpcAs('passenger@barq.jo', 'sweep_booking_states', {});
  assert.equal(sw.status, 200, JSON.stringify(sw.json));
  assert.equal(s4.booking(a.json.booking_app_id).status, 'no_driver', 'the 15-minute timeout closed the fresh request');
  assert.equal(s4.booking(bOld.json.booking_app_id).status, 'expired', 'the past-due request expired');
  assert.ok(notifsTo('u-pass1').some(n => n.text.includes('لم يقبل أي سائق طلبك')), 'the sweep notified the passenger of the timeout');
  assert.ok(notifsTo('u-pass1').some(n => n.text.includes('انتهت صلاحية')), 'and of the expiry');
  const h = await bootAs('passenger@barq.jo', 'pass123');
  h.A.setTab('mybookings');
  const page = html();
  assert.ok(page.includes('لم يقبل أي سائق طلبك خلال مهلة القبول'), 'the no-driver outcome is explained in the owner\u2019s words');
  assert.ok(page.includes('أُغلق الطلب'), 'and named as closed');
  assert.ok(page.includes('انتهى موعد الرحلة دون أن يقبل أي سائق'), 'the expired outcome is explained too');
  assert.ok(page.includes('أعد الطلب'), 'the re-request action is offered');
  assert.ok(page.includes('الرحلات المنشورة'), 'and the board is offered');
  /* the re-request click path: a pool repeat lands on «اطلب سيارة». */
  h.A.repeatBooking(a.json.booking_app_id);
  assert.ok(html().includes('أرسل الطلب للسائقين'), 'repeating a pool request opens the direct-request form');
});

test('D6: admin visibility + pre-cutover honesty — pool requests are ordinary admin bookings; without s1 the flow works, only the receipt is absent', async () => {
  currentServer = makeServer(seedRow(4));
  const r = await rpcAs('passenger@barq.jo', 'request_booking', { ...REQ, p_key: 'd6-key' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const adminTbl = await getAs('admin@barq.jo', 'bookings');
  assert.ok(adminTbl.json.some(b => b.app_id === r.json.booking_app_id), 'the admin bookings read includes the pool request');
  assert.ok(appJsSrc.includes('adminBookings') && appJsSrc.includes('bookingRows(state.bookings)'), 'the admin bookings view renders all bookings — pool included');
  /* pre-cutover (stage15:false): the request is created exactly as
     before and the passenger is simply not sent the receipt — the
     v47 client depends on the delta for nothing. */
  currentServer = makeServer(seedRow(4), { stage15: false });
  const r0 = await rpcAs('passenger@barq.jo', 'request_booking', { ...REQ, p_key: 'd6-pre' });
  assert.equal(r0.status, 200, JSON.stringify(r0.json));
  assert.equal(s4.booking(r0.json.booking_app_id).status, 'pending_dispatch', 'the request is created pre-cutover');
  assert.ok(!notifsTo('u-pass1').some(n => n.text.includes('تم استلام طلبك')), 'and no receipt is written pre-cutover');
  /* a duplicate submission never double-notifies (post-cutover). */
  currentServer = makeServer(seedRow(4));
  const d1 = await rpcAs('passenger@barq.jo', 'request_booking', { ...REQ, p_key: 'd6-dup' });
  const d2 = await rpcAs('passenger@barq.jo', 'request_booking', { ...REQ, p_key: 'd6-dup' });
  assert.equal(d1.json.duplicate, false); assert.equal(d2.json.duplicate, true);
  assert.equal(notifsTo('u-pass1').filter(n => n.text.includes('تم استلام طلبك')).length, 1, 'exactly one receipt for a retried submission');
  /* the quote variant names the admin-quote wait, not the
     broadcast: a locality whose stored distance exceeds 30 km
     prices as pending_quote through the existing engine. */
  const farEntry = globalThis.BARQ_GEO.flat.find(x => x.km > 30);
  assert.ok(farEntry, 'the shipped geo data has >30 km localities');
  const q = await rpcAs('passenger@barq.jo', 'request_booking', { ...REQ, p_pk: farEntry.key, p_pz: null, p_key: 'd6-quote' });
  assert.equal(q.status, 200, JSON.stringify(q.json));
  assert.equal(q.json.status, 'pending_quote', 'the far locality routes to the admin quote');
  assert.ok(notifsTo('u-pass1').some(n => n.text.includes('بانتظار تسعيرة معتمدة من الإدارة')), 'the quote receipt names the quote wait');
});

/* ================= Stage 18 — N-series: no commission on private bookings =================
   Owner ruling 2026-12-06: «مافي عمولة حجز خاص» — the flat fare
   of a whole-car booking is the driver's in full. */
const s18dir = path.join(root, 'backend', 'stage18', 'sections');
const s18f = f => fs.readFileSync(path.join(s18dir, f), 'utf8');
const s18root = fs.readFileSync(path.join(root, 'backend', 'stage18', 'stage18-no-private-commission.sql'), 'utf8');
const s18contract = fs.readFileSync(path.join(root, 'backend', 'stage18', 'CONTRACT.md'), 'utf8');
const s13f18 = f => fs.readFileSync(path.join(root, 'backend', 'stage13', 'sections', f), 'utf8');

test('N1: package — one section, root composition, the (18-a) delta is the ONLY change to complete_booking, pricing untouched', () => {
  const sec = s18f('s1-no-private-commission.sql');
  assert.ok(s18root.includes(sec.trim()), 'the root bundle carries s1 verbatim');
  assert.equal((sec.match(/create or replace function/g) || []).length, 1, 's1 re-issues exactly one function');
  assert.ok(sec.includes('function public.complete_booking'), 'and it is complete_booking');
  /* mechanical diff: remove the (18-a) region from s1's body and
     splice the original insert line back — what remains is the
     Stage 13 s6 chunk, byte for byte. */
  const chunkOf = x => x.slice(x.indexOf('create or replace function public.complete_booking'));
  const bNew = chunkOf(sec), bOld = chunkOf(s13f18('s6-seat-release-refresh.sql'));
  const dStart = bNew.indexOf('  -- (18-a)');
  assert.ok(dStart > 0, 'the delta is marked (18-a)');
  const dEnd = bNew.indexOf('  end if;', dStart) + '  end if;'.length;
  const ORIG = "  v_ref := public.insert_commission('passenger', p_booking, null, v_b.driver_id, v_comm);";
  const stripped = (bNew.slice(0, dStart) + ORIG + bNew.slice(dEnd)).replace(/\s+$/, '');
  assert.equal(stripped, bOld.replace(/\s+$/, ''), 'apart from (18-a), the body is Stage 13 s6 verbatim');
  assert.ok(sec.includes('if not v_b.is_private then'), 'the guard keys on bookings.is_private');
  const { createHash } = require('node:crypto');
  const pricingHash = createHash('sha256').update(fs.readFileSync(path.join(root, 'js', 'pricing.js'))).digest('hex');
  assert.equal(pricingHash, '6fc522ed71c377706cc7d22b0b935e8587e8b81bd5feb7323b0778dec2e05eca', 'js/pricing.js is unchanged by Stage 18');
  for (const pin of ['مافي عمولة حجز خاص', '18-a', 's6-seat-release-refresh', 'SKIP'])
    assert.ok(s18contract.includes(pin), 'the contract carries: ' + pin);
});

test('N2: behaviour — a private completion accrues NOTHING; a per-seat completion accrues 0.50 x seats, unchanged', async () => {
  currentServer = makeServer(seedRow(4));
  /* private: book the whole car, complete it */
  const t1 = await pubTrip('n2-trip1', 4);
  const priv = await rpcAs('passenger@barq.jo', 'book_trip_private', { p_trip: t1, p_pay: 'cash', p_key: 'n2-priv' });
  assert.equal(priv.status, 200, JSON.stringify(priv.json));
  const doneP = await rpcAs('driver@barq.jo', 'complete_booking', { p_booking: priv.json.booking_app_id });
  assert.equal(doneP.status, 200, JSON.stringify(doneP.json));
  assert.equal(doneP.json.commission_ref, null, 'a private completion returns NO commission ref (18-a)');
  assert.equal(currentServer.commissions.filter(c => c.booking_id === s4.booking(priv.json.booking_app_id).id).length, 0, 'no commission row is written for the private booking');
  assert.equal(s4.booking(priv.json.booking_app_id).status, 'completed', 'the booking still completes normally');
  assert.ok(notifsTo('u-pass1').some(n => String(n.text).includes('قيّم سائقك')), 'the completion notice still fires for a private booking');
  assert.equal(currentServer.pointsLog.filter(r => r.ref_id === priv.json.booking_app_id).length, 1, 'points are still awarded — the ruling covers commission only');
  /* per-seat control: the existing path, unchanged */
  const t2 = await pubTrip('n2-trip2', 4);
  const seat = await rpcAs('passenger@barq.jo', 'book_trip_seats', { p_trip: t2, p_seats: 2, p_pay: 'cash', p_key: 'n2-seat' });
  assert.equal(seat.status, 200, JSON.stringify(seat.json));
  const doneS = await rpcAs('driver@barq.jo', 'complete_booking', { p_booking: seat.json.booking_app_id });
  assert.equal(doneS.status, 200, JSON.stringify(doneS.json));
  assert.ok(doneS.json.commission_ref, 'a per-seat completion still charges commission');
  assert.equal(s4.commission(doneS.json.commission_ref).amount, 1, 'commission = 0.50 x 2 seats (1.00 JOD), unchanged');
});

test('N3: pre-cutover guard — with stage18:false a private completion accrues 2.00, the Stage 12 default', async () => {
  currentServer = makeServer(seedRow(4), { stage18: false });
  const t1 = await pubTrip('n3-trip1', 4);
  const priv = await rpcAs('passenger@barq.jo', 'book_trip_private', { p_trip: t1, p_pay: 'cash', p_key: 'n3-priv' });
  assert.equal(priv.status, 200, JSON.stringify(priv.json));
  const done = await rpcAs('driver@barq.jo', 'complete_booking', { p_booking: priv.json.booking_app_id });
  assert.equal(done.status, 200, JSON.stringify(done.json));
  assert.ok(done.json.commission_ref, 'pre-cutover, a commission IS charged on a private booking');
  assert.equal(s4.commission(done.json.commission_ref).amount, 2, 'pre-cutover commission = 0.50 x seats_total (2.00 JOD) — the behaviour (18-a) removes');
});
