/* BARQ app — unified Passenger/Driver PWA + Admin.
   v39 (Stage 7 — audit H1 + H2): the parcel codes no longer ride the
   parcels row. The legacy delivery_code mirror column is dropped
   server-side (backend/stage7 s4); both codes are read from the
   parcel_codes table (sender + admin RLS), so a driver-side parcel
   never carries a code, while the sender keeps both codes after a
   reload. award_points is no longer a mint: the only self-service
   award is the caller's own welcome award, with amount and reference
   forced server-side (Stage 7 s3). Three blob-era handler tails
   (submitComplaint / declareDuesPaid / resolveComplaint) now end in
   connFail() like every other handler.
   v38 (Foundation Stage 6 — audit §14): THE BLOB IS RETIRED. There is
   no app_state sync, no localStorage state and no seed-on-boot: every
   read comes from the relational tables (reference data — Stage 2,
   identity — Stage 3, trips/bookings/parcels/money — Stage 4,
   complaints/notifications/audit — Stage 5, centers/zones — Stage 6)
   and every write goes through their REST endpoints or SECURITY
   DEFINER RPCs. The in-memory `state` is a per-session view assembled
   by the loaders' overlays; it is never persisted. Where a core table
   cannot be loaded the app shows an honest connection-error state
   (bootError) instead of resurrecting stale data. */
(function () {
  'use strict';
  const P = window.BARQ_PRICING, D = window.BARQ_DISPATCH, AI = window.BARQ_AI;
  const SES = 'barq_session_v1';
  /* v33 (Foundation Stage 1 — audit §14), kept in v38: Supabase Auth is
     the ONLY authority for sign-in — there is no local password
     comparison anywhere in this file (the blob-era fallback branch and
     its kill-switch were deleted in Stage 6). The Auth session (access/
     refresh tokens + expiry + the Auth user) lives under its OWN key,
     separate from the UI session pointer (SES, which merely names the
     app user whose shell is shown). */
  const AUTH_LS = 'barq_auth_v1';
  let state, session = JSON.parse(localStorage.getItem(SES) || 'null');
  let authSession = loadAuthSession();
  function loadAuthSession(){
    try { const s = JSON.parse(localStorage.getItem(AUTH_LS) || 'null');
      return (s && s.access_token && s.user && s.user.id) ? s : null;
    } catch(e){ return null; }
  }
  function storeAuthSession(s){
    authSession = s || null;
    try { if (authSession) localStorage.setItem(AUTH_LS, JSON.stringify(authSession)); else localStorage.removeItem(AUTH_LS); } catch(e){}
  }
  let ui = { tab:'home', adminTab:'dashboard', mode:'passenger', parcelPrice:null, bookPrice:null,
             bookForm:null, parcelForm:null, tripConfirm:{}, quoteEdit:null, armed:{}, loginError:null, rejectParcelId:null,
             revDriver:'', revPeriod:'all', revFrom:'', revTo:'', // revenue report filters (v23; v28 adds week/custom range)
             repDrill:null, acctPeriod:'month', acctFrom:'', acctTo:'', directFilter:'all', // v61 (Stage 24 Part B): reports drill-down target; per-driver accounting period (shared with the expenses screen); direct-requests bucket filter (session-only)
             sheet:null, chat:null, profileEdit:null,
             resetOpen:false, resetMsg:null, // v33: «نسيت كلمة المرور؟» inline recovery form on the login card (session-only)
             authTab:'login', // v48 (Stage 16): auth card tab — 'login' | 'register' (session-only)
             confirm:null, // v28: booking-confirmation screen draft (session-only) — {kind:'trip'|'request', ...}
             completionFor:null, obSlide:0, splash:true, // v41 (Stage 9): admin completion-request target (session-only); onboarding slide index; splash overlay flag
             trackId:null, // v29: booking id open in the trip-tracking view (session-only)
             board:null, tripDetailId:null, ticketId:null, verify:null, verifyArm:null, scanStream:null, // v42 (Stage 10): timetable-board filters; open trip-details / ticket ids; driver ticket-verification result + no-show arm; camera scan stream (session-only)
             tripIssueFor:null, cancelTripFor:null, // v43 (Stage 11): the driver's open trip-issue form (trip id) / the admin's armed trip-cancel (trip id) — session-only UI state
             warnFor:null, duesMode:null, bootError:false, welcome:true, manualBoardFor:null, reportFrom:'', reportTo:'' }; // v38: bootError = signed in but the core tables failed to load (honest error state, no stale fallback) // v28: admin warning inline-dialog target user id (session-only) — v36: duesMode 'renew' = the dues card declares a subscription renewal

  /* v38 (Stage 6): the in-memory state starts EMPTY — no localStorage
     read, no demo seed. The loaders (bootSync → loadAllTables) fill it
     from the tables; settings start as the pricing module's built-in
     defaults purely so pre-load renders never crash (they are display
     defaults, replaced by public_config the moment it lands — the
     server re-prices every mutation anyway). seq is an in-memory id
     counter for app ids (bookings/parcels/complaints still carry
     client-generated app ids — the tables' client_key/app_id columns
     were designed for exactly that in Stages 4–5). */
  function emptyState(){
    return { v:1, settings: JSON.parse(JSON.stringify(P.DEFAULT_SETTINGS)), centers:[], zones:[],
      users:[], trips:[], bookings:[], parcels:[], commissions:[], payments:[], complaints:[],
      notifications:[], audit:[], pointsLog:[], seq:{} };
  }
  function load() { state = emptyState(); }
  /* Governorate-center coordinates (Google Maps integration, 2026-12-04) — used ONLY
     to fill centers that predate the lat/lng fields; admin edits are preserved. */
  const CENTER_COORDS = { mafraq:[32.3436,36.2080], amman:[31.9539,35.9106], zarqa:[32.0728,36.0880],
    irbid:[32.5556,35.8500], ramtha:[32.5594,36.0069], jerash:[32.2728,35.8964], ajloun:[32.3326,35.7517] };
  function platformCliqText(){
    const a = REF.adminSettings;
    if (!a){
      /* Admin-only row, not loaded yet: kick off a lazy load (the dues /
         admin screens re-render when it arrives). Never fall back to the
         blob — the aliases do not live there any more. */
      if (authSession && (isAdmin() || (me() && me().driver))) loadAdminSettings();
      return 'CliQ الإدارة / المنصة — لتحويل مستحقات السائقين: (لم يُدخل بعد — تواصل مع الإدارة)';
    }
    const alias = String(a.cliq_alias || '').trim(), alt = String(a.cliq_alias_alt || '').trim(), name = String(a.cliq_account_name || '').trim();
    if (!alias && !alt) return 'CliQ الإدارة / المنصة — لتحويل مستحقات السائقين: (لم يُدخل بعد — تواصل مع الإدارة)';
    const targets = [alias, alt].filter(Boolean).join(' أو ');
    return `CliQ الإدارة / المنصة — لتحويل مستحقات السائقين: ${targets}${name ? ' (اسم الحساب: '+name+')' : ''}`;
  }
  function driverOf(b){ return b && b.driverId ? state.users.find(x=>x.id===b.driverId) : null; }
  function driverCliqInstructions(b){
    const drv = driverOf(b);
    const amount = b && b.price_snapshot ? b.price_snapshot.total : '';
    if (!drv) return 'سيظهر لك اسم CliQ الخاص بسائقك بعد قبول الطلب — عندها حوّل له الأجرة مباشرة.';
    const alias = ((drv.driver && drv.driver.driverCliqAlias) || '').trim();
    if (!alias) return `السائق ${drv.name} لم يدخل اسم CliQ — الدفع نقداً له مباشرة.`;
    return `حوّل الأجرة (${amount} د.أ) عبر CliQ مباشرة إلى سائقك ${drv.name} — اسم CliQ الخاص به: ${alias}. يؤكد السائق الاستلام من شاشته؛ الأجرة لا تصل إلى المنصة.`;
  }
  const waNumber = P.waNumber;
  function waLink(phone, text){ return 'https://wa.me/'+waNumber(phone)+(text ? ('?text='+encodeURIComponent(text)) : ''); }
  function telLink(phone){ return 'tel:+'+waNumber(phone); }
  function contactBtns(phone, waText){
    return `<a class="btn-sm btn-ghost" style="text-decoration:none" href="${telLink(phone)}"> اتصال</a> <a class="btn-sm btn-cyan" style="text-decoration:none" target="_blank" rel="noopener" href="${waLink(phone, waText)}"> واتساب</a>`;
  }
  /* Owner's exact blocking notice (v28): shown to a suspended user in the
     shell banner and by every guarded action. */
  const SUSP_MSG = 'حسابك موقوف من الإدارة — للاستفسار تواصل مع الدعم';
  function iAmSuspended(){ const u=me(); return !!u && u.status==='suspended'; }
  /* Driver's collected fares (his earnings): completed bookings + delivered parcels,
     paid to him directly by passengers/senders — shown on his earnings/dues card. */
  function driverEarningsTotal(driverId){
    const b = state.bookings.filter(x=>x.driverId===driverId && x.status==='completed').reduce((a,x)=>a+((x.price_snapshot&&x.price_snapshot.total)||0),0);
    const p = state.parcels.filter(x=>x.driverId===driverId && x.status==='delivered').reduce((a,x)=>a+((x.price_snapshot&&x.price_snapshot.total)||0),0);
    return P.round2(b+p);
  }
  /* Same-day variant for the «أرباحي اليوم» KPI: same fares as driverEarningsTotal,
     restricted to completions on the current LOCAL calendar day. Completion
     timestamps in the data model: parcels carry a real delivery timestamp
     (deliveryProof.at, stamped by nowISO() at delivery); bookings record NO
     completion timestamp (completeBooking only flips the status), so a completed
     booking is attributed to its trip date (datetime). Stored naive datetime
     strings are parsed as local wall-clock, matching how datetimes are entered. */
  function sameLocalDay(ts, ref){
    if (!ts) return false;
    const d = new Date(ts);
    return !isNaN(d) && d.getFullYear()===ref.getFullYear() && d.getMonth()===ref.getMonth() && d.getDate()===ref.getDate();
  }
  function driverEarningsToday(driverId){
    const now = new Date();
    const b = state.bookings.filter(x=>x.driverId===driverId && x.status==='completed' && sameLocalDay(x.datetime, now)).reduce((a,x)=>a+((x.price_snapshot&&x.price_snapshot.total)||0),0);
    const p = state.parcels.filter(x=>x.driverId===driverId && x.status==='delivered' && x.deliveryProof && sameLocalDay(x.deliveryProof.at, now)).reduce((a,x)=>a+((x.price_snapshot&&x.price_snapshot.total)||0),0);
    return P.round2(b+p);
  }
  function driverCommissionsTotal(driverId){ return state.commissions.filter(c=>c.driverId===driverId).reduce((a,c)=>a+c.amount,0); }
  /* v32 (audit C6/F4): ONLY admin-CONFIRMED dues transfers reduce what the
     driver owes. A declaration sitting in 'pending_admin_confirmation' is a
     claim, not a settlement — counting it (the pre-v32 behaviour) let a
     driver zero his displayed balance and the admin report totals with an
     unverified «حوّلت» click, and there was no rejection path at all.
     driverDuesDeclared is therefore CONFIRMED-only now; pending amounts are
     tracked separately (driverDuesPending) and only cap NEW declarations
     (driverDuesDeclarable) so a driver cannot stack declarations past his
     real balance while one awaits review. Rejected declarations count
     nowhere — the amount simply stays owed. */
  function driverDuesDeclared(driverId){ return state.payments.filter(p=>p.kind==='dues' && p.refId===driverId && p.direction==='driver_to_platform' && p.status==='confirmed').reduce((a,p)=>a+p.amount,0); }
  function driverDuesPending(driverId){ return state.payments.filter(p=>p.kind==='dues' && p.refId===driverId && p.direction==='driver_to_platform' && p.status==='pending_admin_confirmation').reduce((a,p)=>a+p.amount,0); }
  function driverDuesOwed(driverId){ return Math.max(0, P.round2(driverCommissionsTotal(driverId) - driverDuesDeclared(driverId))); }
  function driverDuesDeclarable(driverId){ return Math.max(0, P.round2(driverCommissionsTotal(driverId) - driverDuesDeclared(driverId) - driverDuesPending(driverId))); }
  /* ---------- Loyalty points (owner v23 package, 2026-12-05) ----------
     Earn-and-display only: +welcomePoints once at registration, +pointsPerTrip
     once per COMPLETED passenger booking (parcels never earn — the owner said
     رحلة). NO redemption/spending exists yet by design. awardPoints is the
     single award path; the per-booking award is guarded by refId in the log so
     a booking can never earn twice, however completion is reached. */
  /* v38 (Stage 6): points are awarded ONLY through the award_points RPC
     (Stage 3, redefined blob-free in Stage 6 s2) and the balance is
     reconciled from its return — the pre-Stage-6 optimistic local award
     and the state.pointsLog mirror are gone (points history reads
     REF.identity.pointsLog, loaded from the points_log table). Callers
     that run inside a money RPC (complete_booking writes points_log
     itself) pass {skipRpc:true} and only the in-memory balance moves;
     the next identity reload reconciles it. */
  function awardPoints(userId, delta, reason, refId, opts){
    const u = state.users.find(x=>x.id===userId); if (!u) return;
    if (opts && opts.skipRpc){ u.pointsBalance = (u.pointsBalance||0) + delta; return; }
    sbRpc('award_points', { p_app_user_id: userId, p_delta: delta, p_reason: reason,
      p_ref_type: refId ? 'trip' : 'welcome', p_ref_id: refId || 'welcome' }).then(res => {
      const r = Array.isArray(res) ? res[0] : res;
      if (r && typeof r.balance === 'number') u.pointsBalance = r.balance;
      REF.identity._promise = null; loadIdentityData();
      /* v63 (Stage 26): a welcome award now also writes the welcome
         NOTIFICATION server-side (stage26 s1) — pull the notifications
         in right away so the new member sees it without waiting for
         the next poll. */
      REF.notifs._promise = null; loadNotifications();
      try { render(); } catch(e){}
    }).catch(()=>{});
  }
  function pointsOf(u){ if (!u) return 0;
    if (REF.identity && REF.identity.loaded){ const row = REF.identity.byAppId[u.id]; if (row && row.points_balance != null) return row.points_balance; }
    return u.pointsBalance||0; }
  function pointsHistory(userId){
    if (REF.identity && REF.identity.loaded) return (REF.identity.pointsLog||[]).filter(e=>e.userId===userId);
    return []; }
  /* ---------- Payment handshake (owner v23 package, 2026-12-05) ----------
     ONE state machine on the booking for BOTH methods (cash + CliQ):
       paymentStatus: null → 'pending_driver_confirmation' → 'confirmed'
     The passenger marks «تم الدفع» (paymentPassengerMarkedAt); the driver
     approves «موافق — استلمت الدفع» (paymentDriverConfirmedAt). This MERGES
     the pre-existing CliQ flow rather than duplicating it: CliQ bookings
     already entered 'pending_driver_confirmation' at submit (with their
     payment record) — the handshake extends the identical states to cash and
     adds the two timestamps + the passenger mark. Exactly ONE payment record
     (kind 'booking') exists per booking and mirrors booking.paymentStatus.
     'Settled' (for earnings splits + the revenue report) = paymentStatus
     'confirmed'; legacy records settled under the old 'paid_to_driver' cash
     flow were renamed by the Stage 4 server seed (the client migrates
     nothing at load from v38 — there is no local state to migrate). */
  function bookingPaymentRecord(b){ return b ? (state.payments||[]).find(p=>p.kind==='booking' && p.refId===b.id && p.direction!=='driver_to_platform') || null : null; }
  function paymentSettled(b){
    if (!b) return false;
    if (b.paymentStatus==='confirmed') return true;
    if (b.paymentStatus) return false;
    const p = bookingPaymentRecord(b); // legacy safety net for un-migrated blobs
    return !!p && (p.status==='paid_to_driver' || p.status==='confirmed');
  }
  /* Sync the booking's single payment record to its paymentStatus, creating it
     when missing (cash bookings get their record at completion/confirm time;
     CliQ bookings already have one from submit). Never duplicates. */
  function syncBookingPaymentRecord(b){
    if (!b || !b.price_snapshot) return;
    let p = bookingPaymentRecord(b);
    const target = b.paymentStatus==='confirmed' ? 'confirmed' : 'pending_driver_confirmation';
    if (!p){ addPayment('booking', b.id, b.price_snapshot.total, b.paymentMethod, target, 'passenger_to_driver'); p = bookingPaymentRecord(b); }
    else if (p.status!==target && !(p.status==='paid_to_driver' && target==='confirmed')) p.status = target;
    if (p && target==='confirmed' && !p.confirmedAt){ p.confirmedAt = b.paymentDriverConfirmedAt || nowISO(); p.confirmedBy = b.driverId ? userName(b.driverId) : ''; }
  }

  /* ----- Supabase data layer (v38, Stage 6) -----
     Plain fetch only (no supabase-js). The blob bridge that used to
     live here (the blob sync RPCs, revision guard, conflict
     adoption) is DELETED: the functions are dropped server-side in
     backend/stage6 s5 and nothing in this file calls them. What
     remains is the Auth session (below) plus the table loaders and
     RPC seams the handlers use. */
  const CFG = window.BARQ_CONFIG || null;
  let pollTimer = null; // table-refresh interval (bootSync)

  /* ----- Supabase Auth (Stage 1) — plain fetch against the Auth REST API.
     The Auth session is the sign-in authority AND the sync credential:
     every RPC below carries the user's access token, refreshed via the
     refresh token when it nears expiry. ----- */
  function sbHeaders(extra){ return Object.assign({ apikey: CFG.supabaseAnonKey, Authorization: 'Bearer ' + (authSession ? authSession.access_token : CFG.supabaseAnonKey), 'Content-Type': 'application/json' }, extra || {}); }
  function sbAnonHeaders(extra){ return Object.assign({ apikey: CFG.supabaseAnonKey, Authorization: 'Bearer ' + CFG.supabaseAnonKey, 'Content-Type': 'application/json' }, extra || {}); }
  function authUrl(path){ return CFG.supabaseUrl + '/auth/v1' + path; }
  function sessionFromAuthResponse(j){
    if (!j || !j.access_token || !j.user) return null;
    return { access_token: j.access_token, refresh_token: j.refresh_token || '',
             expires_at: Date.now() + (Number(j.expires_in) || 3600) * 1000,
             user: { id: j.user.id, email: j.user.email || '', user_metadata: j.user.user_metadata || {} } };
  }
  function authSignIn(email, password){
    return fetch(authUrl('/token?grant_type=password'), { method: 'POST', headers: sbAnonHeaders(), body: JSON.stringify({ email, password }) })
      .then(async r => { const j = await r.json().catch(() => null);
        if (!r.ok) throw new Error((j && (j.error_description || j.msg || j.error)) || ('Auth sign-in ' + r.status));
        const s = sessionFromAuthResponse(j); if (!s) throw new Error('Auth sign-in: malformed response'); return s; });
  }
  /* Signup returns { session, user }: session is null when the project
     requires email confirmation (the runbook for the closed test sets
     confirmations OFF, so a session is returned and sign-in is immediate). */
  function authSignUp(email, password, data){
    return fetch(authUrl('/signup'), { method: 'POST', headers: sbAnonHeaders(), body: JSON.stringify({ email, password, data: data || {} }) })
      .then(async r => { const j = await r.json().catch(() => null);
        if (!r.ok) throw new Error((j && (j.error_description || j.msg || j.error)) || ('Auth signup ' + r.status));
        /* Confirmations OFF: the response is a session object (user nested
           under .user). Confirmations ON: the response is the bare user. */
        const usr = j && (j.user || j);
        if (!usr || !usr.id) throw new Error('Auth signup: malformed response');
        return { session: sessionFromAuthResponse(j), user: { id: usr.id, email: usr.email || email, user_metadata: usr.user_metadata || data || {} } };
      });
  }
  function authRecover(email){
    return fetch(authUrl('/recover'), { method: 'POST', headers: sbAnonHeaders(), body: JSON.stringify({ email }) })
      .then(r => { if (!r.ok) throw new Error('Auth recover ' + r.status); return true; });
  }
  /* Refresh the access token. A server rejection (revoked/expired refresh
     token) clears the stored session; a network failure keeps it (the
     device may simply be offline — the cached session is retried later).
     v34: SINGLE-FLIGHT — parallel callers (the boot pull + the six
     reference-data loads) share one refresh grant instead of racing six. */
  let authRefreshPromise = null;
  function authRefresh(){
    if (authRefreshPromise) return authRefreshPromise;
    if (!authSession || !authSession.refresh_token) return Promise.resolve(false);
    authRefreshPromise = fetch(authUrl('/token?grant_type=refresh_token'), { method: 'POST', headers: sbAnonHeaders(), body: JSON.stringify({ refresh_token: authSession.refresh_token }) })
      .then(async r => { if (!r.ok){ storeAuthSession(null); return false; }
        const s = sessionFromAuthResponse(await r.json().catch(() => null));
        if (!s){ storeAuthSession(null); return false; }
        storeAuthSession(s); return true; })
      .catch(() => false);
    authRefreshPromise.finally(() => { authRefreshPromise = null; });
    return authRefreshPromise;
  }
  function authEnsureFresh(){
    if (!authSession) return Promise.resolve(false);
    if (authSession.expires_at && authSession.expires_at - Date.now() > 60000) return Promise.resolve(true);
    return authRefresh();
  }
  function authSignOutRemote(){
    if (!CFG || !authSession) return;
    const token = authSession.access_token;
    try { fetch(authUrl('/logout'), { method: 'POST', headers: { apikey: CFG.supabaseAnonKey, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } }).catch(() => {}); } catch(e){}
  }
  /* Phone sign-in runs entirely on the server (phone-login Edge
     Function): the client sends phone + password and receives the Auth
     session. No phone -> email resolution exists on the client. */
  function phoneLogin(phone, password){
    if (!CFG) return Promise.reject(new Error('no config'));
    return fetch(CFG.supabaseUrl + '/functions/v1/phone-login', {
      method: 'POST',
      headers: { apikey: CFG.supabaseAnonKey, Authorization: 'Bearer ' + CFG.supabaseAnonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: String(phone || ''), password: String(password || '') }),
    }).then(async r => { const j = await r.json().catch(() => null); if (!r.ok || !j || !j.access_token) throw new Error('phone-login ' + r.status); return j; });
  }
  /* One RPC round-trip with the user's JWT; on a 401 (token rejected
     despite the freshness check) refresh once and retry once. */
  function sbRpc(name, body){
    if (!CFG || !authSession) return Promise.reject(new Error('no auth session'));
    const call = () => fetch(CFG.supabaseUrl + '/rest/v1/rpc/' + name, { method: 'POST', headers: sbHeaders(), body: JSON.stringify(body || {}) });
    return authEnsureFresh().then(ok => { if (!ok && !authSession) throw new Error('no auth session'); return call(); })
      .then(r => { if (r.status === 401) return authRefresh().then(ok2 => { if (!ok2) throw new Error('RPC ' + name + ' 401'); return call(); }); return r; })
      .then(r => { if (!r.ok) throw new Error('RPC ' + name + ' ' + r.status); return r.json(); });
  }
  /* ----- Foundation Stage 2 (v34 — audit §14): reference data out of the blob -----
     Geography (geo_govs/liwas/areas/localities), route_pricing and settings
     now live in relational tables (backend/stage2-reference-data.sql). The
     blob's geo/settings sections are READ-IGNORED after cutover: pricing and
     display read REF (below), and the admin editors write the tables via
     authenticated REST — the blob's settings/geoDistances are never read or
     written by v34, so a rollback to the v33 build still works from them.
     Settings reach the app through TWO channels, by design (audit B4):
       public_config VIEW — every non-CliQ knob, readable by any signed-in
         user; S() returns it and it is what all pricing/display code uses.
       settings TABLE — the FULL row incl. the platform CliQ aliases, RLS
         readable by admin + approved drivers (the dues screen needs them)
         and writable by admin only; loaded lazily (loadAdminSettings) and
         used ONLY by platformCliqText() (driver dues + admin payments
         screens) and the admin settings form. No other code path reads a
         CliQ alias.
     A failed load (Stage 2 SQL not run yet, offline) leaves REF unloaded
     and the app falls back to the bundled BARQ_GEO + blob settings EXACTLY
     as v33 behaved — never a crash, never a half load; the admin editors
     then keep their legacy blob write as a pre-cutover fallback. */
  /* v38 (Stage 6) SUPERSESSION NOTE for the Stage 2–5 comments in this
     section: the "load-or-fallback" contract they describe is RETIRED.
     A failed load no longer falls back to any local copy — the store
     stays unloaded, boot shows the honest error state when a core store
     (identity / tripsMoney) is missing, and failed writes route to
     connFail(). The overlays merge table rows into the in-memory view
     (creating records the tables carry), never into a persisted blob. */
  let REF = { loaded:false, settings:null, geo:null, routeOverrides:{}, adminSettings:null, adminLoaded:false, _promise:null, _adminPromise:null,
    /* v35 (Stage 3): identity tables (users / driver_profiles / vehicles /
       documents / subscriptions / points_log + the public_identity view).
       Same load-or-fallback contract as REF itself: on ANY failure
       identity stays unloaded and the app behaves exactly as v34 (blob
       identity). byAppId/byTableId map the table rows to the blob user
       ids (users.app_user_id) — the table PKs are seed-era surrogates,
       NOT the Auth UUIDs (see backend/stage3-identity.sql §1). */
    identity:{ loaded:false, users:[], byAppId:{}, byTableId:{}, driverProfiles:{}, vehicles:{}, documents:{}, subscriptions:{}, pointsLog:[], publicIdentity:[], authProfiles:[], byAuthId:{}, _promise:null },
    /* v36 (Stage 4): trips / bookings / parcels / commissions / payments
       + the published_trips view. Same load-or-fallback contract as REF
       itself: on ANY failure tripsMoney stays unloaded and the app behaves
       exactly as v35 (blob trips/money). byUuid maps the table PKs to rows
       so the overlay can resolve server-side references. */
    tripsMoney:{ loaded:false, trips:[], bookings:[], poolBookings:[], parcels:[], poolParcels:[], commissions:[], payments:[], board:[], byUuid:{trips:{},bookings:{},parcels:{}}, parcelCodes:[], codesByParcel:{}, waitlist:[], tripStops:[], bookingSeats:[], seatMap:[], seatMapOk:false, seatNosByBooking:{}, _promise:null },
    /* v37 (Stage 5): complaints / notifications / audit rows. Same
       load-or-fallback contract as tripsMoney: on ANY failure the store
       stays unloaded and the app behaves exactly as v36 (blob-only
       complaints/notifications/audit). Rows are the raw table rows;
       the overlays below merge them over the blob in memory only. */
    complaints:{ loaded:false, rows:[], _promise:null },
    notifs:{ loaded:false, rows:[], _promise:null },
    auditRows:{ loaded:false, rows:[], _promise:null },
    /* v61 (Stage 24 Part B): the expense ledger (backend/stage24 s2) —
       an admin-only table read like the audit rows: lazy, gated on
       isAdmin(), rows are the raw table rows. Writes go ONLY through
       the admin_add_expense / admin_delete_expense RPCs (tmCall). */
    expenses:{ loaded:false, rows:[], _promise:null },
    /* v38 (Stage 6): centers/zones — the last lists that lived only in
       the blob; loaded from their tables (backend/stage6 s3). */
    centersZones:{ loaded:false, _promise:null } };
  /* Public settings accessor — every pricing/display read goes through S(),
     never through state.settings directly. (v38: state.settings is only
     the pre-load display default; REF.settings replaces it on load.) */
  function S(){ return (REF.loaded && REF.settings) ? REF.settings : state.settings; }
  /* Authenticated REST call with the v33 401-refresh-and-retry behaviour.
     path is the PostgREST path after /rest/v1/ (query string included). */
  function sbRest(method, path, body, extra){
    if (!CFG || !authSession) return Promise.reject(new Error('no auth session'));
    const call = () => fetch(CFG.supabaseUrl + '/rest/v1/' + path, { method, headers: sbHeaders(extra), body: body === undefined ? undefined : JSON.stringify(body) });
    return authEnsureFresh().then(ok => { if (!ok && !authSession) throw new Error('no auth session'); return call(); })
      .then(r => { if (r.status === 401) return authRefresh().then(ok2 => { if (!ok2) throw new Error('REST ' + path + ' 401'); return call(); }); return r; })
      .then(async r => { if (!r.ok) throw new Error('REST ' + path + ' ' + r.status); const j = await r.json().catch(() => null); return j; });
  }
  /* One public_config row (snake_case, no CliQ columns by construction of
     the view) -> the camelCase settings shape pricing.js expects. */
  function publicConfigToSettings(row){
    if (!row) return null;
    return {
      baseFare: Number(row.base_fare), subzoneSurcharge: Number(row.subzone_surcharge),
      outsideSurcharge: Number(row.outside_surcharge), geoMode: row.geo_mode,
      commissionPerPassenger: Number(row.commission_per_passenger),
      commissionPerParcel: Number(row.commission_per_parcel),
      commissionCollection: row.commission_collection,
      subscriptionPrice: Number(row.subscription_price),
      welcomePoints: Number(row.welcome_points), pointsPerTrip: Number(row.points_per_trip),
      viabilityMinSeats: Number(row.viability_min_seats),
      /* v41 (Stage 9, PRD Phase 1): the Phase 1 settings keys — a
         pre-cutover public_config without them yields NaN/null and
         every consumer below falls back to the pricing defaults. */
      maxPassengerSeats: Number(row.max_passenger_seats) || 4,
      bookingMode: row.booking_mode || 'instant',
      /* v43 (Stage 11, ب5): the booking close time — a pre-cutover
         public_config has no such key, which reads as 0 = the cutoff
         is OFF (the pre-Stage-11 behaviour), never as a wrong number. */
      bookingCloseMinutes: Number(row.booking_close_minutes) || 0,
      /* v44 (Stage 12): the whole-car private booking price — a
         pre-cutover public_config has no such key, which reads as
         the SQL default 15 (display only; book_trip_private does
         not exist pre-cutover and the action fails honestly). */
      privateBookingPrice: row.private_booking_price == null ? 15 : Number(row.private_booking_price),
      /* v46 (Stage 14, s5): the GPS classification radius (km) — a
         pre-cutover public_config has no such key, which reads as
         the SQL default 5 (classification is new in v46 anyway; the
         value steers classification only, never pricing). */
      classifyLocalityRadiusKm: Number(row.classify_locality_radius_km) > 0 ? Number(row.classify_locality_radius_km) : 5,
      bookingExpiryGraceMinutes: Number(row.booking_expiry_grace_minutes) || 0,
      acceptanceTimeoutMinutes: Number(row.acceptance_timeout_minutes) || 0,
      faqItems: Array.isArray(row.faq_items) ? row.faq_items : [],
      onboardingSlides: Array.isArray(row.onboarding_slides) ? row.onboarding_slides : [],
      parcelSizeFactors: row.parcel_size_factors || { small:1, medium:1.5, large:2.25 },
      distanceTiers: row.distance_tiers || {},
      routeOverrides: {}
    };
  }
  /* Rebuild the BARQ_GEO shape (governorates tree + flat[] + areaKm /
     localityKm + centreByGov) from the four geo tables, in hierarchy order
     (gov -> liwa -> area -> locality, by id). Flat items carry the v34
     extras the admin distance editor needs: the locality row id, seedKm
     (the original estimate) and estimated (false = admin-set distance). */
  function buildGeoFromTables(govs, liwas, areas, localities){
    const liwasByGov = {}, areasByLiwa = {}, locsByArea = {};
    liwas.forEach(l => { (liwasByGov[l.gov_id] = liwasByGov[l.gov_id] || []).push(l); });
    areas.forEach(a => { (areasByLiwa[a.liwa_id] = areasByLiwa[a.liwa_id] || []).push(a); });
    localities.forEach(x => { (locsByArea[x.area_id] = locsByArea[x.area_id] || []).push(x); });
    const govById = {}; govs.forEach(g => { govById[g.id] = g; });
    const liwaById = {}; liwas.forEach(l => { liwaById[l.id] = l; });
    const areaById = {}; areas.forEach(a => { areaById[a.id] = a; });
    const centreByGov = {};
    govs.forEach(g => { centreByGov[g.name] = { id: g.center_id, name: g.center_name }; });
    const governorates = govs.map(g => ({
      name: g.name, center: g.center_name,
      liwas: (liwasByGov[g.id] || []).map(l => ({
        name: l.name,
        areas: (areasByLiwa[l.id] || []).map(a => ({
          name: a.name,
          localities: (locsByArea[a.id] || []).map(x => x.name)
        }))
      }))
    }));
    const flat = [], areaKm = {}, localityKm = {};
    localities.forEach(x => {
      const a = areaById[x.area_id], l = a && liwaById[a.liwa_id], g = l && govById[l.gov_id];
      if (!a || !l || !g) return;
      const key = [g.name, l.name, a.name, x.name].join('|');
      const km = Number(x.distance_km);
      flat.push({ key, gov: g.name, liwa: l.name, area: a.name, locality: x.name,
                  km, ref: x.ref_centre_name, refId: x.ref_centre_id,
                  id: x.id, seedKm: Number(x.seed_km), estimated: !!x.distance_estimated,
                  /* v46 (Stage 14, s2): the admin-confirmed point, when
                     one exists — NULL/absent pre-cutover and for every
                     not-yet-located locality. Classification (below)
                     reads ONLY these; it never invents a point. */
                  lat: x.lat != null ? Number(x.lat) : null,
                  lng: x.lng != null ? Number(x.lng) : null,
                  coordsSource: x.coords_source || null });
      localityKm[key] = km;
      const areaKey = [g.name, l.name, a.name].join('|');
      if (areaKm[areaKey] == null) areaKm[areaKey] = km;
    });
    return { governorates, centreByGov, ramthaRef: { id: 'ramtha', name: 'الرمثا' },
             areaKm, localityKm, flat };
  }
  /* Load the reference tables (public config + geo + route overrides) with
     the signed-in user's JWT. On success window.BARQ_GEO is REPLACED by the
     table-built hierarchy, so every geo helper below reads table data
     without further changes. On ANY failure the promise resolves false and
     REF stays unloaded (v33 fallback) — the caller never awaits a rejection. */
  function loadReferenceData(){
    if (!CFG || !authSession) return Promise.resolve(false);
    if (REF._promise) return REF._promise;
    REF._promise = Promise.all([
      sbRest('GET', 'public_config?select=*&limit=1000'),
      sbRest('GET', 'geo_govs?select=*&order=id'),
      sbRest('GET', 'geo_liwas?select=*&order=id'),
      sbRest('GET', 'geo_areas?select=*&order=id'),
      sbRest('GET', 'geo_localities?select=*&order=id&limit=1000'),
      sbRest('GET', 'route_pricing?select=from_center,to_center,base_fare&order=from_center&order=to_center')
    ]).then(([cfgRows, govs, liwas, areas, locs, routes]) => {
      const cfg = Array.isArray(cfgRows) ? cfgRows[0] : null;
      if (!cfg || !Array.isArray(govs) || !govs.length || !Array.isArray(locs) || !locs.length)
        throw new Error('reference data empty');
      const settings = publicConfigToSettings(cfg);
      const overrides = {};
      (routes || []).forEach(r => { overrides[r.from_center + '|' + r.to_center] = Number(r.base_fare); });
      settings.routeOverrides = overrides;
      REF.settings = settings;
      REF.routeOverrides = overrides;
      REF.geo = buildGeoFromTables(govs, liwas, areas, locs);
      window.BARQ_GEO = REF.geo;
      REF.loaded = true;
      try { render(); } catch(e){}
      return true;
    }).catch(() => { REF._promise = null; return false; });
    return REF._promise;
  }
  /* Lazy load of the FULL settings row (RLS: admin + approved drivers) — the
     only read of the CliQ aliases anywhere in the app. Re-renders on arrival
     so the dues / admin screens that triggered it show the aliases. */
  function loadAdminSettings(){
    if (!CFG || !authSession) return Promise.resolve(null);
    if (REF.adminLoaded) return Promise.resolve(REF.adminSettings);
    if (REF._adminPromise) return REF._adminPromise;
    REF._adminPromise = sbRest('GET', 'settings?select=*&id=eq.1').then(rows => {
      const row = Array.isArray(rows) ? rows[0] : null;
      REF.adminSettings = row || null; REF.adminLoaded = true; REF._adminPromise = null;
      try { render(); } catch(e){}
      return REF.adminSettings;
    }).catch(() => { REF._adminPromise = null; return null; });
    return REF._adminPromise;
  }
  /* ---------- Identity tables (v35, Stage 3) ----------
     loadIdentityData() fetches users / driver_profiles / vehicles /
     documents / subscriptions / points_log / public_identity with the
     signed-in user's JWT. RLS shapes each response: a passenger sees
     only his own users row (+ the public view); an admin sees all eight.
     applyIdentityOverlay() then merges the table fields onto the blob
     user records IN MEMORY ONLY — the blob is never rewritten by the
     overlay (v38: into the in-memory view only — nothing is persisted), and
     blob-only fields (warnings, favorites, liveLocation, ratingCount,
     sharingLocation, the structured suspended record) are NEVER touched
     by it. On ANY failure the promise resolves false and REF.identity
     stays unloaded — the app behaves exactly as v34. */
  function loadIdentityData(){
    if (!CFG || !authSession) return Promise.resolve(false);
    if (REF.identity._promise) return REF.identity._promise;
    REF.identity._promise = Promise.all([
      sbRest('GET', 'profiles?select=id,app_user_id,role,email&limit=1000'),
      sbRest('GET', 'users?select=*&limit=1000'),
      sbRest('GET', 'driver_profiles?select=*&limit=1000'),
      sbRest('GET', 'vehicles?select=*&limit=1000'),
      sbRest('GET', 'documents?select=*&limit=1000'),
      sbRest('GET', 'subscriptions?select=*&limit=1000'),
      sbRest('GET', 'points_log?select=*&order=created_at.desc&limit=500'),
      sbRest('GET', 'public_identity?select=*&limit=1000')
    ]).then(([authProfiles, users, profiles, vehicles, documents, subs, points, pub]) => {
      if (!Array.isArray(users)) throw new Error('identity empty');
      REF.identity.users = users || [];
      REF.identity.byAppId = {}; REF.identity.byTableId = {};
      REF.identity.users.forEach(r => { if (r.app_user_id) REF.identity.byAppId[r.app_user_id] = r; if (r.id) REF.identity.byTableId[r.id] = r; });
      REF.identity.driverProfiles = {}; (profiles||[]).forEach(r => { REF.identity.driverProfiles[r.user_id] = r; });
      REF.identity.vehicles = {}; (vehicles||[]).forEach(r => { REF.identity.vehicles[r.id] = r; });
      REF.identity.documents = {}; (documents||[]).forEach(r => { (REF.identity.documents[r.driver_id] = REF.identity.documents[r.driver_id] || []).push(r); });
      REF.identity.subscriptions = {}; (subs||[]).forEach(r => { REF.identity.subscriptions[r.driver_id] = r; });
      REF.identity.pointsLog = (points||[]).map(r => ({ id:r.id, userId:(REF.identity.byTableId[r.user_id]||{}).app_user_id || null, delta:r.delta, reason:r.reason, refType:r.ref_type, refId:r.ref_id, at:tzNaive(r.created_at) })); // v63: was raw created_at — the points history showed UTC
      REF.identity.publicIdentity = pub || [];
      REF.identity.authProfiles = authProfiles || [];
      REF.identity.byAuthId = {}; (authProfiles || []).forEach(p => { if (p.id) REF.identity.byAuthId[p.id] = p; });
      REF.identity.loaded = true;
      applyIdentityOverlay();
      applyComplaintsOverlay(); // v37: the identity maps just landed — re-resolve any complaint/notif user UUIDs merged earlier
      applyNotificationsOverlay();
      ensureIdentityRowForMe(); // a signed-in user with no table row yet gains one (see below)
      try { render(); } catch(e){}
      return true;
    }).catch(() => { REF.identity._promise = null; return false; });
    return REF.identity._promise;
  }
  /* A signed-in user with no users-table row yet gains both rows via
     the ensure RPC, then the load repeats so the overlay sees them.
     Fire-and-forget and idempotent. (v38: login/register create the
     rows explicitly through ensureServerIdentity; this stays as the
     safety net for sessions restored at boot.) */
  function ensureIdentityRowForMe(){
    const mine = (typeof me === 'function') ? me() : null;
    if (!mine || !REF.identity.loaded || REF.identity.byAppId[mine.id]) return;
    sbRest('POST', 'rpc/ensure_my_identity_row', { p_app_user_id: mine.id, p_name: mine.name || '', p_phone: mine.phone || '' })
      .then(() => { REF.identity._promise = null; return loadIdentityData(); }).catch(()=>{});
  }
  /* v38 (Stage 6): build a full in-memory user record from a users-table
     row (+ its driver_profiles/vehicle/documents/subscriptions maps).
     v35–v37 never needed this — the blob always carried every user and
     the overlay only merged onto it. With the blob retired the tables
     are the only user store, so a row with no record CREATES it. */
  function userRecordFromTables(row){
    const prof = REF.identity.driverProfiles[row.id] || null;
    const u = { id: row.app_user_id, name: row.name || '', email: row.email || '', password: '', phone: row.phone || '',
      role: row.role === 'admin' ? 'admin' : (row.role === 'staff' ? 'staff' : 'user'),
      status: row.status || 'active', driver: null,
      pointsBalance: row.points_balance || 0,
      favorites: Array.isArray(row.favorites) ? row.favorites : [],
      warnings: Array.isArray(row.warnings) ? row.warnings : [],
      photo: row.photo_path ? 'storage:barq-identity/' + row.photo_path : '',
      dob: row.dob || '', gender: row.gender || '',
      suspended: row.suspended_at ? { at: row.suspended_at, reason: row.suspended_reason || '' } : null,
      authId: null };
    if (row.role === 'driver' || prof){
      u.driver = { verification: prof ? (prof.verification || 'pending') : 'pending',
        rating: prof && prof.rating != null ? Number(prof.rating) : null,
        ratingCount: prof ? (prof.rating_count || 0) : 0,
        accepting: prof ? !!prof.accepting : true,
        baseCenterId: prof ? (prof.base_center_id || '') : '',
        zonesServed: prof && Array.isArray(prof.zones_served) ? prof.zones_served : [],
        localitiesServed: prof && Array.isArray(prof.localities_served) ? prof.localities_served : [],
        acceptsParcels: prof ? (prof.accepts_parcels !== false) : true,
        maxParcelSize: prof ? (prof.max_parcel_size || '') : '',
        maxParcelWeightKg: prof ? prof.max_parcel_weight_kg : null,
        driverCliqAlias: prof ? (prof.cliq_alias || '') : '',
        /* Stage 24 (v60): commission exemption granted by the admin as a
           reward — the date until which this driver accrues NO platform
           commission (complete_booking / deliver_parcel skip the ledger
           row while it is active). Empty = no exemption. */
        commissionExemptUntil: prof ? (prof.commission_exempt_until || '') : '',
        photo: prof && prof.photo_path ? 'storage:barq-identity/' + prof.photo_path : '',
        vehicle: null, docs: {}, subscription: null, sharingLocation: false, liveLocation: null };
    }
    return u;
  }
  /* A public_identity row (the ONLY view a non-admin has of other users):
     name/status/photo + the public driver card — no phone, email, dob or
     CliQ alias, by the view's design (Stage 3 s7). Enough for the
     departure board, trip cards and parcel screens. */
  function publicRecordFromTables(pr){
    const u = { id: pr.app_user_id, name: pr.name || '', email: '', password: '', phone: '',
      role: 'user', status: pr.status || 'active', driver: null, pointsBalance: 0,
      favorites: [], warnings: [], photo: pr.photo_path ? 'storage:barq-identity/' + pr.photo_path : '',
      dob: '', gender: '', suspended: null, authId: null };
    if (pr.driver_verification){
      u.driver = { verification: pr.driver_verification,
        rating: pr.driver_rating != null ? Number(pr.driver_rating) : null, ratingCount: 0,
        accepting: true, baseCenterId: '', zonesServed: [], localitiesServed: [],
        acceptsParcels: true, maxParcelSize: '', maxParcelWeightKg: null,
        driverCliqAlias: '', photo: '',
        vehicle: pr.vehicle_make ? { make: pr.vehicle_make, plate: pr.vehicle_plate || '', year: null, capacity: null } : null,
        docs: {}, subscription: null, sharingLocation: false, liveLocation: null };
    }
    return u;
  }
  function applyIdentityOverlay(){
    if (!REF.identity.loaded) return;
    /* v38 creation pass: users rows first (full data), then
       public_identity rows for app ids the users table did not cover. */
    (REF.identity.users || []).forEach(row => {
      if (row.app_user_id && !state.users.some(u => u.id === row.app_user_id)) state.users.push(userRecordFromTables(row));
    });
    (REF.identity.publicIdentity || []).forEach(pr => {
      if (pr.app_user_id && !state.users.some(u => u.id === pr.app_user_id)) state.users.push(publicRecordFromTables(pr));
    });
    state.users.forEach(u => {
      const row = REF.identity.byAppId[u.id];
      if (!row) return; // no table row (new registration, or a limited RLS view) — blob values stand
      if (row.name != null) u.name = row.name;
      if (row.phone != null) u.phone = row.phone;
      if (row.dob !== undefined) u.dob = row.dob || '';
      if (row.gender !== undefined) u.gender = row.gender || '';
      if (row.status) u.status = row.status;
      /* Points merge as MAX, not overwrite: an award can land in the blob
         first (optimistic award / offline) and reach the table a moment
         later — overwriting with the table value would silently eat it.
         Balances only grow (no redemption exists yet), so MAX loses
         nothing either way; Stage 4 revisits this when spending lands. */
      if (row.points_balance != null) u.pointsBalance = Math.max(row.points_balance, u.pointsBalance||0);
      /* v41 (Stage 9): the onboarding flag (users.onboarded_at) — null
         only for accounts created after the Stage 9 cutover that have
         not seen/dismissed the intro yet (s1 backfilled the rest). */
      if (row.onboarded_at !== undefined) u.onboardedAt = row.onboarded_at || null;
      if (row.photo_path) u.photo = 'storage:barq-identity/' + row.photo_path;
      const prof = REF.identity.driverProfiles[row.id];
      if (prof && u.driver){
        const d = u.driver;
        d.verification = prof.verification || d.verification;
        /* v41 (Stage 9, PRD §12.2): the admin's completion note rides
           the profile row so the driver sees exactly what is missing. */
        if (prof.completion_note !== undefined) d.completionNote = prof.completion_note || null;
        if (prof.rating != null) d.rating = prof.rating;
        d.accepting = !!prof.accepting;
        if (prof.base_center_id) d.baseCenterId = prof.base_center_id;
        if (Array.isArray(prof.zones_served)) d.zonesServed = prof.zones_served;
        if (Array.isArray(prof.localities_served)) d.localitiesServed = prof.localities_served;
        if (prof.accepts_parcels != null) d.acceptsParcels = prof.accepts_parcels;
        if (prof.max_parcel_size) d.maxParcelSize = prof.max_parcel_size;
        if (prof.max_parcel_weight_kg != null) d.maxParcelWeightKg = prof.max_parcel_weight_kg;
        if (prof.cliq_alias !== undefined) d.driverCliqAlias = prof.cliq_alias || '';
        if (prof.photo_path) d.photo = 'storage:barq-identity/' + prof.photo_path;
        const veh = prof.vehicle_id ? REF.identity.vehicles[prof.vehicle_id] : null;
        if (veh) d.vehicle = { make: veh.make, plate: veh.plate, year: veh.year, capacity: veh.capacity };
        const byKind = {};
        (REF.identity.documents[row.id] || []).forEach(x => { byKind[x.kind] = x; });
        if (!d.docs) d.docs = {};
        if (byKind.national_id && byKind.national_id.number != null) d.docs.idNumber = byKind.national_id.number || '';
        if (byKind.driver_license){ if (byKind.driver_license.number != null) d.docs.licenseNo = byKind.driver_license.number || ''; if (byKind.driver_license.expiry_date) d.docs.licenseExpiry = byKind.driver_license.expiry_date; }
        if (byKind.vehicle_license && byKind.vehicle_license.expiry_date) d.docs.vehicleLicenseExpiry = byKind.vehicle_license.expiry_date;
        const sub = REF.identity.subscriptions[row.id];
        d.subscription = sub ? { start: sub.start_date, end: sub.end_date, price: Number(sub.price), founding: !!sub.founding_free, adminGrant: sub.plan === 'admin_grant', status: sub.status } : null;
      }
    });
  }
  /* ---------- Trips / bookings / parcels / money (v36, Stage 4) ----------
     Trips, bookings, parcels, commissions and payments move to relational
     tables (backend/stage4-trips-money.sql) with per-role RLS and NO
     direct writes for authenticated users — every mutation goes through
     one of the 17 SECURITY DEFINER RPCs (sbRpc, the user's JWT), and the
     server price is authoritative: the mutation RPCs re-price server-side
     and return the total; the client's pricing.js math stays only as the
     display hint (and as the provisional snapshot for request_booking,
     whose RPC returns no total — the next table read corrects it).
     There is NO standalone pricing RPC to call: barq_price_trip /
     barq_price_parcel are internal helpers (no grant), so the server
     price reaches the client only through the mutation RPCs' returns
     and the table rows themselves.
     loadTripsMoney() reads the five tables + the published_trips view in
     parallel (RLS shapes each response: a passenger sees only his own
     bookings, a driver his own trips/bookings/parcels/commissions, an
     admin everything) and applyTripsMoneyOverlay() merges the rows over
     the blob records IN MEMORY ONLY — the blob is never rewritten by the
     overlay (v38: into the in-memory view only — nothing is persisted), and
     blob-only fields (proof codes, dispatch hints, warnings/favorites)
     are NEVER touched by it. Rows are matched by app_id first, then by
     client_key (the RPC idempotency key the app stamps on every create);
     a table row with no blob match is CREATED in the blob so work done
     on another device appears. On ANY load failure tripsMoney stays
     unloaded and the app behaves exactly as v35 (blob-only handlers).
     tmCall() is the mutation seam: table-first via the RPC, blob mirror
     only on success; a server rejection (400/403/409/422) changes
     NOTHING in the blob and shows an alert, while a network/404 failure
     falls back to the v35 blob write (offline discipline). Staff screens
     keep working off the blob mirror — Stage 4 gives staff no dedicated
     table read policy (CONTRACT.md known limit 10). Proof codes: the app
     NEVER reads the proof-code table (no fetch of it anywhere in this
     file) — the driver types the code the customer gives him and the
     pickup/deliver RPCs verify it server-side; the codes reach the
     SENDER only as the submit_parcel RPC return. Cancel / suspicious-
     reject / rating / transit-step / free-month grant / cash subscription
     receipt have NO Stage 4 RPC and stay blob-only (see TEST_RESULTS
     §42); the overlay therefore never overwrites a blob 'cancelled'
     booking or a blob 'rejected_suspicious' parcel with a live table
     status, and never clears a blob rating the table does not carry.
     v37 (Stage 5): the missing RPCs now exist — cancel_booking,
     rate_booking, reject_parcel_suspicious, mark_parcel_in_transit,
     grant_free_month, extend_subscription, apply_subscription_renewal,
     submit_complaint, resolve_complaint, mark_notification_read,
     mark_all_notifications_read, admin_list_audit — so the table IS
     authoritative for cancel / suspicious-reject and BOTH overlay guards
     above are REMOVED (the table status now wins). Staff screens read the
     same tables now (Stage 5 staff RLS) through the same loadTripsMoney
     + overlay path — no staff screen reads blob-only money any more.
     Complaints/notifications load through REF.complaints / REF.notifs
     (REST/RLS reads, in-memory merge over the blob, same fallback
     contract); the audit screen reads admin_list_audit into
     REF.auditRows when the caller is the admin (v38: the ONLY audit source).
     Server notifications now exist for claim/pickup/deliver/complete/
     approve/suspend/grant/renew/resolve/cancel, so the client's local
     notify() for THOSE events is skipped on RPC success — otherwise the
     same event would show twice (blob copy + table copy). The blob copies
     v36 clients already wrote for such events have no server id to match
     against and may still show twice until the blob retires (Stage 6). */
  function tmLoaded(){ return !!(REF.tripsMoney && REF.tripsMoney.loaded); }
  function tmUserAppId(tableUuid){ if (!tableUuid) return null; const row = (REF.identity && REF.identity.loaded) ? REF.identity.byTableId[tableUuid] : null; return row ? row.app_user_id : null; }
  function isServerPayment(p){ return !!p && (!!p.tableAppId || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(p.id||''))); }
  /* v63 (Stage 26, owner queue item 5أ): THE one Asia/Amman parts
     source. Every wall-clock the app shows or compares is an Amman
     wall-clock: the server contract already reads naive strings as
     Asia/Amman (Stage 4 s1b), and tzNaive converts server instants
     into that shape at load. ammanParts is the single Intl call site
     behind tzNaive / chatDateStr / nowISO / the report stamp, so the
     timezone is pinned in exactly one place — a device outside Jordan
     can no longer shift a displayed time or a day boundary. */
  function ammanParts(d){
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone:'Asia/Amman', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23' }).formatToParts(d);
    const g = k => { const f = parts.find(x=>x.type===k); return f ? f.value : ''; };
    return { y:g('year'), mo:g('month'), d:g('day'), h:g('hour'), mi:g('minute') };
  }
  /* timestamptz (ISO, UTC/Z or offset) -> the blob's naive Asia/Amman
     'YYYY-MM-DDTHH:MM' wall-clock shape. */
  function tzNaive(iso){
    if (!iso) return iso;
    const d = new Date(iso);
    if (isNaN(d.getTime())) return iso;
    try {
      const p = ammanParts(d);
      return p.y+'-'+p.mo+'-'+p.d+'T'+p.h+':'+p.mi;
    } catch(e){ return String(iso).slice(0,16); }
  }
  /* v63 (Stage 26): a parcel proof jsonb ({code_ok, at}) — its `at` is
     a server-stamped instant; carry it in the same Amman-naive shape
     as every other timestamp the client holds, so the parcel screens
     and the revenue report never show a UTC proof time. */
  function proofNaive(proof){
    if (!proof || typeof proof !== 'object') return proof || null;
    const out = Object.assign({}, proof);
    if (out.at) out.at = tzNaive(out.at);
    return out;
  }
  /* One Stage 4 RPC round-trip. handlers: { ok(res), reject(err), fallback() }.
     A server rejection (400/403/409/422) changes NOTHING locally — the
     caller shows an alert; any other failure (offline, token trouble)
     runs the caller's fallback, which from v38 is connFail() — an honest
     alert and no local write (the v35-era blob fallback is deleted). */
  function tmCall(name, body, handlers){
    if (!tmLoaded()){ /* v38: no tables loaded = no silent skip — the
         fallback reports the connection failure (connFail) and nothing
         is written anywhere. */
      if (handlers && handlers.fallback) handlers.fallback();
      return Promise.resolve('fallback'); }
    return sbRpc(name, body).then(res => { if (handlers && handlers.ok) handlers.ok(res); return true; })
      .catch(e => { const m = String((e && e.message) || '');
        if (/\b(400|403|409|422)\b/.test(m)){ if (handlers && handlers.reject) handlers.reject(e); return false; }
        if (handlers && handlers.fallback) handlers.fallback(); return 'fallback'; });
  }
  /* Re-read the tables after a successful money RPC, so server-created rows
     (commissions, fare records, settled statuses, server snapshots) land in
     the blob mirror instead of waiting for the next poll. */
  function tmRefresh(){ if (!tmLoaded()) return; REF.tripsMoney._promise = null; loadTripsMoney(); }
  /* v38 (Stage 6): the ONE answer to a failed table/RPC write — an honest
     alert and NO local change. Every tmCall fallback and every
     tables-not-loaded fallthrough routes here; the pre-Stage-6 local
     write that used to stand in these spots is deleted, so a failed
     write can never resurrect stale state. */
  function connFail(){ alert('تعذّر الاتصال بخادم برق — لم يُحفظ أي تغيير. تحقق من الاتصال وحاول مجدداً.'); try { render(); } catch(e){} }
  /* v36: the idempotency clientKey must stay readable for table matching
     but must NOT change the blob record shape (Z1 pins the booking keys
     exactly) and must NOT persist into the saved blob — so it lives as a
     non-enumerable property, invisible to Object.keys and JSON.stringify.
     The durable link after a successful RPC is tableAppId, which IS saved. */
  function hideClientKey(o, v){ if (v==null) return; Object.defineProperty(o, 'clientKey', { value:v, enumerable:false, configurable:true, writable:true }); }
  function tmTripAppId(uuid){ const r = uuid && REF.tripsMoney.byUuid.trips[uuid]; return r ? r.app_id : null; }
  function tmBookingAppId(uuid){ const r = uuid && REF.tripsMoney.byUuid.bookings[uuid]; return r ? r.app_id : null; }
  function tmParcelAppId(uuid){ const r = uuid && REF.tripsMoney.byUuid.parcels[uuid]; return r ? r.app_id : null; }
  function tmBlobBookingId(appId){ const b = state.bookings.find(x=>x.id===appId||x.tableAppId===appId); return b ? b.id : appId; }
  function tmBlobParcelId(appId){ const p = state.parcels.find(x=>x.id===appId||x.tableAppId===appId); return p ? p.id : appId; }
  /* ----- Table row -> blob record (converters; overlay + creation share them) ----- */
  function tmRowToTrip(row){
    const o = { id:row.app_id, tableId:row.id, tableAppId:row.app_id,
      driverId:tmUserAppId(row.driver_id), fromId:row.from_center, toId:row.to_center,
      datetime:tzNaive(row.trip_at), vehicleCapacity:row.vehicle_capacity, bookedSeats:row.seats_taken||0,
      availableSeats:Math.max(0,(row.seats_total||0)-(row.seats_taken||0)), status:row.status,
      acceptsParcels:row.accepts_parcels!==false, parcelLimit:(row.parcel_limit==null?null:row.parcel_limit), driverName:row.driver_name||null,
      /* v43 (Stage 11, ج1): the trip's start stamp (trips.started_at,
         s1/s5) — absent on a pre-cutover server, reads as null. */
      startedAt:row.started_at||null,
      /* v42 (Stage 10, أ2): the published_trips view's denormalized
         driver/vehicle facts, when the row carries them (board rows) —
         the details screen shows them even when the driver's full
         record is not in the caller's RLS reach. */
      driverRating:row.driver_rating!=null?Number(row.driver_rating):null,
      vehicleMake:row.vehicle_make||null, vehiclePlate:row.vehicle_plate||null, vehicleYear:row.vehicle_year||null,
      /* v45 (Stage 13, أ5): the trip's ordered intermediate stops
         (published_trips.stops on board rows; the trip_stops table
         read merges onto table rows in the overlay). null = the row
         carries no stops information (pre-cutover server). */
      stops: Array.isArray(row.stops) ? row.stops.filter(x=>typeof x==='string') : null,
      /* v46 (Stage 14, s6): the display name per stop, parallel to
         stops — a locality stop shows the LOCALITY's name while its
         stops entry stays the effective (pricing) centre id.
         Absent pre-cutover (null) → labels fall back to centre
         names, exactly the Stage 13 rendering. */
      stopLabels: Array.isArray(row.stop_labels) ? row.stop_labels.filter(x=>typeof x==='string') : null }; hideClientKey(o, row.client_key); return o;
  }
  function tmRowToBooking(row){
    const o = { id:row.app_id, tableId:row.id, tableAppId:row.app_id,
      passengerId:tmUserAppId(row.passenger_id), driverId:tmUserAppId(row.driver_id),
      tripId:row.trip_id ? (tmTripAppId(row.trip_id) || row.trip_id) : null,
      fromId:row.from_center, toId:row.to_center, pickupZoneId:row.pickup_zone_id||null, dropoffZoneId:row.dropoff_zone_id||null,
      pickupPath:row.pickup_path||null, deliveryPath:row.delivery_path||null,
      pickupLocality:row.pickup_locality||null, deliveryLocality:row.delivery_locality||null,
      pickupAddress:row.pickup_address||'', pickupType:row.pickup_type||'center',
      /* v46 (Stage 14, s4): the GPS point stored inside the path
         object — absent on every pre-Stage-14 row and on manual
         bookings. Record/display only (the tracking slot already
         reads pickupLat/pickupLng); never a pricing input. */
      pickupLat: row.pickup_path && row.pickup_path.lat != null ? Number(row.pickup_path.lat) : null,
      pickupLng: row.pickup_path && row.pickup_path.lng != null ? Number(row.pickup_path.lng) : null,
      deliveryLat: row.delivery_path && row.delivery_path.lat != null ? Number(row.delivery_path.lat) : null,
      deliveryLng: row.delivery_path && row.delivery_path.lng != null ? Number(row.delivery_path.lng) : null,
      datetime:tzNaive(row.trip_at), seats:row.seats, status:row.status,
      paymentMethod:row.payment_method, paymentStatus:row.payment_status||null,
      price_snapshot:row.price_snapshot||null,
      triedDriverIds:(row.tried_driver_ids||[]).map(tmUserAppId).filter(Boolean),
      passengerName:row.passenger_name||null, passengerPhone:row.passenger_phone||null,
      driverName:row.driver_name||null, rating:(row.rating==null?null:row.rating),
      immediate:!!row.immediate, requiresQuote:!!row.requires_quote,
      /* v44 (Stage 12): the whole-car private booking flag
         (bookings.is_private, s1) — absent pre-cutover, reads false. */
      isPrivate:!!row.is_private,
      /* v45 (Stage 13, أ3/أ4): the booking's span on its trip's point
         list + its numbered seats. board_idx/alight_idx ride the
         bookings row (NULL pre-Stage-13 = the full route); the seat
         numbers come from the booking_seats read, indexed in
         loadTripsMoney (a party read — the passenger's own and the
         trip driver's bookings only, per RLS). */
      boardIdx:row.board_idx!=null?row.board_idx:null, alightIdx:row.alight_idx!=null?row.alight_idx:null,
      seatNumbers:(REF.tripsMoney && REF.tripsMoney.seatNosByBooking && row.id && REF.tripsMoney.seatNosByBooking[row.id]) || [],
      paymentPassengerMarkedAt:tzNaive(row.payment_passenger_marked_at), paymentDriverConfirmedAt:tzNaive(row.payment_driver_confirmed_at) }; hideClientKey(o, row.client_key); return o; // v63: the payment-handshake stamps join the Amman-naive shape (were raw timestamptz)
  }
  function tmRowToParcel(row){
    /* v39 (Stage 7, audit H1): both proof codes come ONLY from the
       parcel_codes rows this caller may read (sender + admin per RLS),
       indexed by parcel uuid — never from the parcels row, whose
       delivery_code mirror column is dropped server-side. A driver
       loading his assigned parcels gets no codes rows for them, so his
       parcel objects carry no codes at all. */
    const codes = (REF.tripsMoney && REF.tripsMoney.codesByParcel) ? REF.tripsMoney.codesByParcel[row.id] : null;
    const o = { id:row.app_id, tableId:row.id, tableAppId:row.app_id,
      senderId:tmUserAppId(row.sender_id), driverId:tmUserAppId(row.driver_id),
      fromId:row.from_center, toId:row.to_center, pickupZoneId:row.pickup_zone_id||null, deliveryZoneId:row.delivery_zone_id||null,
      pickupPath:row.pickup_path||null, deliveryPath:row.delivery_path||null,
      pickupLocality:row.pickup_locality||null, deliveryLocality:row.delivery_locality||null,
      size:row.size, weightKg:row.weight_kg, description:row.description, category:row.category||'طرد عام',
      /* v40 (Stage 8, audit L4): pool rows arrive via the parcels_pool
         view, which has NO recipient columns at all — the fields are
         absent (undefined), and the converter normalises them to
         null so a pool parcel object never carries recipient contact
         data. Table rows (sender / assigned driver / admin) carry
         the real values, as before. */
      recipientName:row.recipient_name||null, recipientPhone:row.recipient_phone||null, status:row.status,
      deliveryCode: codes ? (codes.delivery_code||null) : null, proofCode: codes ? (codes.pickup_code||null) : null,
      pickupProof:proofNaive(row.pickup_proof), deliveryProof:proofNaive(row.delivery_proof), // v63: proof «at» instants become Amman-naive
      price_snapshot:row.price_snapshot||null, senderName:row.sender_name||null,
      rejectReason:row.reject_reason||null, rejectedBy:row.rejected_by||null, rejectedAt:tzNaive(row.rejected_at),
      photoName:row.photo_name||'' }; hideClientKey(o, row.client_key); return o;
  }
  function tmRowToCommission(row){
    const refAppId = row.booking_id ? tmBookingAppId(row.booking_id) : row.parcel_id ? tmParcelAppId(row.parcel_id) : null;
    const refId = refAppId ? (row.booking_id ? tmBlobBookingId(refAppId) : tmBlobParcelId(refAppId)) : null;
    return { id:row.app_id, tableId:row.id, tableAppId:row.app_id, refCode:row.ref_code||null, kind:row.kind,
      refId, driverId:tmUserAppId(row.driver_id), amount:Number(row.amount)||0, status:row.status||'owed',
      collection:row.collection||null, driverName:row.driver_name||null, at:tzNaive(row.created_at) }; // v63: was raw — the commissions tables showed the full UTC ISO string
  }
  function tmRowToPayment(row){
    let refId = row.ref_id || null;
    if (row.kind==='booking' || row.kind==='parcel'){
      const ent = row.kind==='booking'
        ? state.bookings.find(b=>b.id===refId||b.tableAppId===refId)
        : state.parcels.find(p=>p.id===refId||p.tableAppId===refId);
      refId = ent ? ent.id : refId;
    } else if (row.kind==='dues' || row.kind==='subscription'){
      refId = row.ref_id || tmUserAppId(row.payer_id);
    }
    return { id:row.app_id, tableId:row.id, tableAppId:row.app_id, refCode:row.ref_code||null, kind:row.kind,
      refId, amount:Number(row.amount)||0, method:row.method, status:row.status, direction:row.direction,
      providerRef:row.provider_ref||null, at:tzNaive(row.created_at),
      confirmedAt:tzNaive(row.confirmed_at), confirmedBy:tmUserAppId(row.confirmed_by)||row.confirmed_by||null,
      rejectedAt:tzNaive(row.rejected_at), rejectedBy:tmUserAppId(row.rejected_by)||row.rejected_by||null }; // v63: payment stamps were raw timestamptz (UTC on screen)
  }
  /* Merge the loaded table rows over the blob records, in memory only.
     Order matters: trips -> bookings -> parcels -> commissions -> payments,
     so the ledger converters can resolve their references to blob ids. */
  /* v40 (Stage 8, audit L4): one parcel-row merge, two sources.
     Table rows merge WITH recipient contacts (the caller is a party:
     sender, assigned driver, admin/staff). Pool-view rows merge
     WITHOUT them: the view carries no recipient columns, and the
     merge must never let a pool row write contacts — nor erase
     contacts a party read already supplied for the same parcel. */
  function applyParcelRow(row, withContacts){
    const conv = tmRowToParcel(row);
    let p = state.parcels.find(x=>x.id===row.app_id || (row.client_key && x.clientKey===row.client_key) || x.tableAppId===row.app_id);
    if (!p){ state.parcels.unshift(conv); return; }
    p.tableId = row.id; p.tableAppId = row.app_id; hideClientKey(p, row.client_key);
    if (conv.senderId) p.senderId = conv.senderId;
    if (conv.driverId) p.driverId = conv.driverId;
    p.fromId = conv.fromId; p.toId = conv.toId; p.pickupZoneId = conv.pickupZoneId; p.deliveryZoneId = conv.deliveryZoneId;
    p.pickupPath = conv.pickupPath; p.deliveryPath = conv.deliveryPath; p.pickupLocality = conv.pickupLocality; p.deliveryLocality = conv.deliveryLocality;
    p.size = conv.size; p.weightKg = conv.weightKg; p.description = conv.description; p.category = conv.category;
    if (withContacts){ p.recipientName = conv.recipientName; p.recipientPhone = conv.recipientPhone; }
    /* v37 (Stage 5): reject_parcel_suspicious exists now, so the table
       IS authoritative for suspicious rejections — the Stage 4 guard
       that kept a blob 'rejected_suspicious' parcel from being
       overwritten is REMOVED and the table status wins (same
       offline/partial-cutover edge as the cancel guard above). */
    p.status = conv.status; p.rejectReason = conv.rejectReason; p.rejectedBy = conv.rejectedBy; p.rejectedAt = conv.rejectedAt;
    /* v39 (Stage 7, audit H1): both codes are copied from the
       converted row, which took them from parcel_codes — the codes
       table is authoritative (an admin reissue replaces both on the
       next load), and a caller with no codes row for this parcel
       (the assigned driver) converts with null codes, so the merge
       can never hand him one. */
    if (conv.deliveryCode) p.deliveryCode = conv.deliveryCode;
    if (conv.proofCode) p.proofCode = conv.proofCode;
    if (conv.pickupProof) p.pickupProof = conv.pickupProof;
    if (conv.deliveryProof) p.deliveryProof = conv.deliveryProof;
    if (conv.price_snapshot) p.price_snapshot = conv.price_snapshot;
    if (conv.senderName) p.senderName = conv.senderName;
    p.photoName = conv.photoName;
  }
  /* v41 (Stage 9, PRD §5.6): one booking-row merge, two sources —
     the bookings_pool twin of applyParcelRow. Table rows merge WITH
     passenger contacts (the caller is a party: the passenger, the
     assigned driver, admin/staff). Pool-view rows merge WITHOUT
     them: the view carries no passenger_name/passenger_phone
     columns, and the merge must never let a pool row write contacts
     — nor erase contacts a party read already supplied for the same
     booking (an accepted booking the driver also sees in the pool
     channel keeps the values its table row delivered). */
  function applyBookingRow(row, withContacts){
    const conv = tmRowToBooking(row);
    let b = state.bookings.find(x=>x.id===row.app_id || (row.client_key && x.clientKey===row.client_key) || x.tableAppId===row.app_id);
    if (!b){ state.bookings.unshift(conv); return; }
    b.tableId = row.id; b.tableAppId = row.app_id; hideClientKey(b, row.client_key);
    if (conv.passengerId) b.passengerId = conv.passengerId;
    if (conv.driverId) b.driverId = conv.driverId;
    if (conv.tripId) b.tripId = conv.tripId;
    b.fromId = conv.fromId; b.toId = conv.toId; b.pickupZoneId = conv.pickupZoneId; b.dropoffZoneId = conv.dropoffZoneId;
    b.pickupPath = conv.pickupPath; b.deliveryPath = conv.deliveryPath; b.pickupLocality = conv.pickupLocality; b.deliveryLocality = conv.deliveryLocality;
    b.pickupAddress = conv.pickupAddress; b.pickupType = conv.pickupType; b.datetime = conv.datetime; b.seats = conv.seats;
    /* v37 (Stage 5): cancel_booking exists now, so the table IS
       authoritative for cancellations — the Stage 4 guard that kept a
       blob 'cancelled' booking from being overwritten is REMOVED and
       the table status wins. (Edge: a cancel that only reached the
       blob — offline / RPC 404 during a partial cutover — is revived
       by the next table load until the RPC succeeds; see §42 notes.) */
    b.status = conv.status;
    b.paymentMethod = conv.paymentMethod; b.paymentStatus = conv.paymentStatus;
    if (conv.price_snapshot) b.price_snapshot = conv.price_snapshot;
    if (!(row.tried_driver_ids||[]).length || conv.triedDriverIds.length) b.triedDriverIds = conv.triedDriverIds;
    if (withContacts){
      if (conv.passengerName) b.passengerName = conv.passengerName;
      if (conv.passengerPhone) b.passengerPhone = conv.passengerPhone;
    }
    if (conv.driverName) b.driverName = conv.driverName;
    if (conv.rating!=null) b.rating = conv.rating;
    /* v45 (Stage 13): the span + numbered seats ride along (the
       converter resolved the seat numbers from the booking_seats
       index; an empty list pre-cutover leaves any known numbers). */
    if (conv.boardIdx!=null) b.boardIdx = conv.boardIdx;
    if (conv.alightIdx!=null) b.alightIdx = conv.alightIdx;
    if (conv.seatNumbers && conv.seatNumbers.length) b.seatNumbers = conv.seatNumbers;
    b.immediate = conv.immediate; b.requiresQuote = conv.requiresQuote;
    b.paymentPassengerMarkedAt = conv.paymentPassengerMarkedAt; b.paymentDriverConfirmedAt = conv.paymentDriverConfirmedAt;
  }
  function applyTripsMoneyOverlay(){
    if (!tmLoaded()) return;
    const TM = REF.tripsMoney;
    (TM.trips||[]).forEach(row => {
      const conv = tmRowToTrip(row);
      let t = state.trips.find(x=>x.id===row.app_id || (row.client_key && x.clientKey===row.client_key) || x.tableAppId===row.app_id);
      if (!t){ state.trips.unshift(conv); return; }
      t.tableId = row.id; t.tableAppId = row.app_id; hideClientKey(t, row.client_key);
      if (conv.driverId) t.driverId = conv.driverId;
      t.fromId = conv.fromId; t.toId = conv.toId; t.datetime = conv.datetime;
      t.vehicleCapacity = conv.vehicleCapacity; t.bookedSeats = conv.bookedSeats; t.availableSeats = conv.availableSeats;
      t.status = conv.status; t.acceptsParcels = conv.acceptsParcels; if (conv.driverName) t.driverName = conv.driverName;
      if (conv.stops) t.stops = conv.stops;
    });
    /* v45 (Stage 13, أ5): merge the trip_stops table rows onto their
       trips (ordered by seq) — this read covers ALL of the caller's
       trips (any status), where the board view below only carries
       the published ones. */
    const stopsByTripUuid = {};
    (TM.tripStops||[]).forEach(r => { if (r && r.trip_id) (stopsByTripUuid[r.trip_id] = stopsByTripUuid[r.trip_id] || []).push(r); });
    Object.keys(stopsByTripUuid).forEach(uuid => {
      const t = state.trips.find(x=>x.tableId===uuid || x.id===tmTripAppId(uuid));
      if (t){ const rows = stopsByTripUuid[uuid].slice().sort((a,b)=>a.seq-b.seq);
        t.stops = rows.map(r=>r.center_id);
        /* v46 (Stage 14, s6): a locality stop displays its locality
           name (snapshotted on the row); its center_id remains the
           pricing point everywhere. */
        t.stopLabels = rows.map(r=>r.locality_name || centerName(r.center_id)); }
    });
    /* v42 (Stage 10, أ2): merge the published_trips (board) rows'
       denormalized driver facts onto their trips — name, rating and
       vehicle — so the board and the details screen can show them for
       drivers outside the caller's identity RLS reach. */
    (TM.board||[]).forEach(row => {
      if (!row || !row.trip_app_id) return;
      const t = state.trips.find(x=>x.id===row.trip_app_id || x.tableAppId===row.trip_app_id);
      if (!t) return;
      if (row.driver_name) t.driverName = row.driver_name;
      if (row.driver_rating != null) t.driverRating = Number(row.driver_rating);
      if (row.vehicle_make){ t.vehicleMake = row.vehicle_make; t.vehiclePlate = row.vehicle_plate || ''; t.vehicleYear = row.vehicle_year || null; }
      if (Array.isArray(row.stops)) t.stops = row.stops.slice(); // v45 (Stage 13, أ5): published_trips.stops
      if (Array.isArray(row.stop_labels)) t.stopLabels = row.stop_labels.slice(); // v46 (Stage 14, s6): published_trips.stop_labels
    });
    (TM.bookings||[]).forEach(row => applyBookingRow(row, true));
    (TM.poolBookings||[]).forEach(row => applyBookingRow(row, false));
    (TM.parcels||[]).forEach(row => applyParcelRow(row, true));
    (TM.poolParcels||[]).forEach(row => applyParcelRow(row, false));
    (TM.commissions||[]).forEach(row => {
      const conv = tmRowToCommission(row);
      let c = state.commissions.find(x=>x.id===row.app_id || (x.kind===row.kind && conv.refId && x.refId===conv.refId));
      if (!c){ if (conv.refId) state.commissions.unshift(conv); return; }
      c.tableId = row.id; c.tableAppId = row.app_id; c.refCode = conv.refCode; c.amount = conv.amount; c.status = conv.status;
      if (conv.driverId) c.driverId = conv.driverId; if (conv.driverName) c.driverName = conv.driverName;
    });
    (TM.payments||[]).forEach(row => {
      const conv = tmRowToPayment(row);
      let p = state.payments.find(x=>x.id===row.app_id || (x.kind===row.kind && conv.refId && x.refId===conv.refId && Number(x.amount)===Number(conv.amount)));
      if (!p){ state.payments.unshift(conv); return; }
      p.tableId = row.id; p.tableAppId = row.app_id; p.refCode = conv.refCode; p.amount = conv.amount; p.method = conv.method;
      p.status = conv.status; p.direction = conv.direction; p.providerRef = conv.providerRef; p.at = conv.at;
      p.confirmedAt = conv.confirmedAt; p.confirmedBy = conv.confirmedBy; p.rejectedAt = conv.rejectedAt; p.rejectedBy = conv.rejectedBy;
      if (conv.refId) p.refId = conv.refId;
    });
  }
  /* Load the Stage 4 tables + the departure-board view with the signed-in
     user's JWT. On success the overlay merges them over the blob; on ANY
     failure the promise resolves false and tripsMoney stays unloaded — the
     caller never awaits a rejection (same contract as loadReferenceData /
     loadIdentityData). */
  function loadTripsMoney(){
    if (!CFG || !authSession) return Promise.resolve(false);
    if (REF.tripsMoney._promise) return REF.tripsMoney._promise;
    REF.tripsMoney._promise = Promise.all([
      sbRest('GET', 'trips?select=*&limit=1000'),
      sbRest('GET', 'bookings?select=*&limit=1000'),
      sbRest('GET', 'parcels?select=*&limit=1000'),
      sbRest('GET', 'commissions?select=*&limit=1000'),
      sbRest('GET', 'payments?select=*&limit=1000'),
      sbRest('GET', 'published_trips?select=*&limit=1000'),
      sbRest('GET', 'parcel_codes?select=*&limit=1000').catch(() => null),
      /* v40 (Stage 8, audit L4): the pool view — unassigned pending
         parcels WITHOUT recipient columns, for the driver claim list.
         Failure-tolerant like parcel_codes: a missing view (pre-
         cutover server) degrades to "no pool rows", never a failed
         load. */
      sbRest('GET', 'parcels_pool?select=*&limit=1000').catch(() => null),
      /* v41 (Stage 9, PRD §5.6): the bookings pool view — unassigned
         pending_dispatch bookings (plus the caller's own
         awaiting_driver rows) WITHOUT passenger contact columns, for
         the driver incoming list. Failure-tolerant like parcels_pool:
         a missing view (pre-cutover server) degrades to "no pool
         rows", never a failed load. */
      sbRest('GET', 'bookings_pool?select=*&limit=1000').catch(() => null),
      /* v44 (Stage 12): the trip waitlist (trip_waitlist, s3) — RLS
         shapes it per caller: a passenger gets ONLY his own entries,
         a driver the entries on HIS trips, an admin all. Failure-
         tolerant like the pool views: a missing table (pre-cutover
         server) degrades to "no entries", never a failed load. */
      sbRest('GET', 'trip_waitlist?select=*&limit=1000').catch(() => null),
      /* v45 (Stage 13): the Bundle 3 reads — trip stops (أ5), the
         numbered seats of bookings the caller is a party to
         (booking_seats, أ3) and the PUBLIC seat occupancy for the
         seat map (trip_seat_map view — seat numbers + spans, no
         identities). All three failure-tolerant like the pool
         views: a missing relation (pre-cutover server) degrades
         to "no stops / no seat numbers / no map", never a failed
         load; seatMapOk records whether the occupancy read really
         answered, so the confirm screen only draws a map it can
         stand behind. */
      sbRest('GET', 'trip_stops?select=*&limit=1000').catch(() => null),
      sbRest('GET', 'booking_seats?select=*&limit=1000').catch(() => null),
      sbRest('GET', 'trip_seat_map?select=*&limit=1000').catch(() => null)
    ]).then(([trips, bookings, parcels, commissions, payments, board, parcelCodes, poolParcels, poolBookings, waitlist, tripStops, bookingSeats, seatMap]) => {
      if (!Array.isArray(trips) || !Array.isArray(bookings) || !Array.isArray(parcels) || !Array.isArray(commissions) || !Array.isArray(payments))
        throw new Error('trips-money empty');
      REF.tripsMoney.trips = trips || []; REF.tripsMoney.bookings = bookings || [];
      REF.tripsMoney.poolBookings = Array.isArray(poolBookings) ? poolBookings : [];
      REF.tripsMoney.parcels = parcels || []; REF.tripsMoney.poolParcels = Array.isArray(poolParcels) ? poolParcels : [];
      REF.tripsMoney.commissions = commissions || [];
      REF.tripsMoney.payments = payments || []; REF.tripsMoney.board = board || [];
      REF.tripsMoney.waitlist = Array.isArray(waitlist) ? waitlist : [];
      /* v39 (Stage 7): the codes rows the caller may read (sender +
         admin per RLS), indexed by parcel uuid for tmRowToParcel. A
         non-array answer degrades to "no codes visible", never to a
         failed load — the codes are a display overlay on the parcels. */
      REF.tripsMoney.parcelCodes = Array.isArray(parcelCodes) ? parcelCodes : [];
      REF.tripsMoney.codesByParcel = {};
      REF.tripsMoney.parcelCodes.forEach(c => { if (c && c.parcel_id) REF.tripsMoney.codesByParcel[c.parcel_id] = c; });
      /* v45 (Stage 13): the Bundle 3 stores + the seat-number index
         (booking uuid → sorted seat numbers) the booking converter
         reads. */
      REF.tripsMoney.tripStops = Array.isArray(tripStops) ? tripStops : [];
      REF.tripsMoney.bookingSeats = Array.isArray(bookingSeats) ? bookingSeats : [];
      REF.tripsMoney.seatMap = Array.isArray(seatMap) ? seatMap : [];
      REF.tripsMoney.seatMapOk = Array.isArray(seatMap);
      REF.tripsMoney.seatNosByBooking = {};
      REF.tripsMoney.bookingSeats.forEach(r => { if (r && r.booking_id) (REF.tripsMoney.seatNosByBooking[r.booking_id] = REF.tripsMoney.seatNosByBooking[r.booking_id] || []).push(r.seat_no); });
      Object.keys(REF.tripsMoney.seatNosByBooking).forEach(k => REF.tripsMoney.seatNosByBooking[k].sort((a, b) => a - b));
      REF.tripsMoney.byUuid = { trips:{}, bookings:{}, parcels:{} };
      trips.forEach(r => { if (r.id) REF.tripsMoney.byUuid.trips[r.id] = r; });
      bookings.forEach(r => { if (r.id) REF.tripsMoney.byUuid.bookings[r.id] = r; });
      parcels.forEach(r => { if (r.id) REF.tripsMoney.byUuid.parcels[r.id] = r; });
      REF.tripsMoney.loaded = true;
      applyTripsMoneyOverlay();
      try { render(); } catch(e){}
      return true;
    }).catch(() => { REF.tripsMoney._promise = null; return false; });
    return REF.tripsMoney._promise;
  }
  /* v44 (Stage 12): the waitlist rows in the client's shape. RLS
     already scoped them (own entries / my trips' entries / all for
     admin) — the helpers only translate ids and read own state. */
  function waitlistRows(){
    return (REF.tripsMoney.waitlist || []).map(w => ({
      id: w.app_id, tripId: tmTripAppId(w.trip_id), passengerId: tmUserAppId(w.passenger_id),
      seats: w.seats, status: w.status, createdAt: w.created_at, notifiedAt: w.notified_at || null
    }));
  }
  function myWaitlistEntry(tripId){
    const u = me(); if (!u) return null;
    return waitlistRows().find(w => w.tripId === tripId && w.passengerId === u.id && (w.status === 'waiting' || w.status === 'notified')) || null;
  }
  function tripWaitlistCount(tripId){
    return waitlistRows().filter(w => w.tripId === tripId && (w.status === 'waiting' || w.status === 'notified')).length;
  }
  /* ----- v45 (Stage 13, Bundle 3): points, segments, the seat map -----
     A trip's POINT LIST is [from, ...stops, to] (أ5); a booking
     occupies its numbered seats only over its span of that list
     (board_idx..alight_idx, أ4). The occupancy the seat map draws
     comes from the trip_seat_map view (REF.tripsMoney.seatMap):
     seat numbers + spans for LIVE bookings, no identities. */
  function tripPoints(t){ if (!t) return []; return [t.fromId].concat(t.stops || [], [t.toId]); }
  function tripStopsLabel(t){ const st = (t && t.stops) || []; if (!st.length) return ''; const lb = (t && t.stopLabels) || []; return st.map((id, i) => lb[i] || centerName(id)).join(' ← '); }
  /* v46 (Stage 14, s6): the label of point idx on a trip's point
     list — endpoints are centres; a stop shows its locality name
     when it is one, with its pricing centre named beside it so the
     passenger sees BOTH where he boards and what he pays by (the
     owner's rule: the locality is priced as its nearest centre). */
  function tripPointLabel(t, idx){
    const pts = tripPoints(t);
    if (idx <= 0) return centerName(t.fromId);
    if (idx >= pts.length - 1) return centerName(t.toId);
    const lb = ((t && t.stopLabels) || [])[idx - 1];
    const cid = pts[idx];
    if (lb && lb !== centerName(cid)) return `${lb} (يُسعَّر كمركز ${centerName(cid)})`;
    return centerName(cid);
  }
  function seatMapRows(tripId){ return (REF.tripsMoney.seatMap || []).filter(r => r.trip_app_id === tripId); }
  function seatTakenOn(rows, seatNo, bi, ai){ return rows.some(r => r.seat_no === seatNo && r.board_idx < ai && r.alight_idx > bi); }
  /* The seat numbers free over the span [bi, ai) of trip t — the
     map's own arithmetic; trips.seatsTotal is booked+available (the
     blob trip carries no separate seats_total field). */
  function freeSeatsFor(t, bi, ai){
    const rows = seatMapRows(t.id);
    const total = (t.bookedSeats || 0) + (t.availableSeats || 0);
    const out = [];
    for (let s = 1; s <= total; s++) if (!seatTakenOn(rows, s, bi, ai)) out.push(s);
    return out;
  }
  /* «مقعد 2» / «مقاعد 1، 3» — the numbered-seat label the ticket,
     the bookings list and the driver's passenger list render when
     the booking holds concrete seats (Stage 13); '' otherwise
     (pre-Stage-13 bookings keep the plain count). */
  function seatNumbersLabel(b){
    const ns = (b && b.seatNumbers) || [];
    if (!ns.length) return '';
    return ns.length === 1 ? 'مقعد ' + ns[0] : 'مقاعد ' + ns.join('، ');
  }
  /* ----- Foundation Stage 5 (v37): complaints / notifications / audit -----
     The Stage 4 tables are the money record; Stage 5 adds the three
     remaining reads. Complaints and notifications are read with the
     signed-in user's JWT through REST/RLS (a passenger sees only his own
     rows, admin/staff see the whole queue; notifications are owner-only)
     and merged over the blob IN MEMORY ONLY, exactly like
     applyTripsMoneyOverlay — the blob is never rewritten by the overlay.
     Every write goes through a Stage 5 RPC via tmCall (same seam as
     Stage 4: server rejection = alert + NO blob change; network/404 =
     v36 blob fallback; store unloaded = the old path untouched). There is
     NO direct client write (POST/PATCH/DELETE) to the complaints,
     notifications or audit tables anywhere in this file — the audit table
     has no write path at all (append-only, RPCs only). */
  function complaintsLoaded(){ return !!(REF.complaints && REF.complaints.loaded); }
  function notifsLoaded(){ return !!(REF.notifs && REF.notifs.loaded); }
  function auditRowsLoaded(){ return !!(REF.auditRows && REF.auditRows.loaded); }
  function expensesLoaded(){ return !!(REF.expenses && REF.expenses.loaded); }
  /* Table row -> blob record (converters; overlay + creation share them).
     The blob complaint keeps its blob id; the durable link to the table
     row is tableAppId (set from the submit_complaint return). */
  function tmComplaintRowToBlob(row){
    const o = { id:row.app_id, tableId:row.id, tableAppId:row.app_id,
      userId:tmUserAppId(row.user_id), userName:row.user_name||null,
      text:row.text||'', status:row.status||'open', urgent:!!row.urgent,
      category:row.category||null, refType:row.ref_type||null, refId:row.ref_id||null,
      resolvedBy:row.resolved_by ? tmUserAppId(row.resolved_by) : null,
      resolvedAt:tzNaive(row.resolved_at), resolutionNote:row.resolution_note||null,
      at:tzNaive(row.created_at) }; hideClientKey(o, row.client_key); return o;
  }
  function applyComplaintsOverlay(){
    if (!complaintsLoaded()) return;
    (REF.complaints.rows||[]).forEach(row => {
      const conv = tmComplaintRowToBlob(row);
      let c = state.complaints.find(x=>x.id===row.app_id || (row.client_key && x.clientKey===row.client_key) || x.tableAppId===row.app_id);
      if (!c){ state.complaints.unshift(conv); return; }
      c.tableId = row.id; c.tableAppId = row.app_id; hideClientKey(c, row.client_key);
      if (conv.userId) c.userId = conv.userId;
      if (conv.userName) c.userName = conv.userName;
      c.text = conv.text; c.status = conv.status; c.urgent = conv.urgent;
      c.category = conv.category; c.refType = conv.refType; c.refId = conv.refId;
      c.resolvedBy = conv.resolvedBy; c.resolvedAt = conv.resolvedAt; c.resolutionNote = conv.resolutionNote;
      if (conv.at) c.at = conv.at;
    });
  }
  /* Load the complaints table. The identity load is awaited first (when it
     is running) so the table user UUIDs resolve to blob user ids for the
     merge; if identity failed, rows still merge with a null userId and the
     next overlay re-run (after identity loads, or on remote adoption)
     fills it in. */
  function loadComplaints(){
    if (!CFG || !authSession) return Promise.resolve(false);
    if (REF.complaints._promise) return REF.complaints._promise;
    REF.complaints._promise = Promise.all([
      sbRest('GET', 'complaints?select=*&limit=1000'),
      REF.identity._promise || Promise.resolve(null)
    ]).then(([rows]) => {
      if (!Array.isArray(rows)) throw new Error('complaints empty');
      REF.complaints.rows = rows || [];
      REF.complaints.loaded = true;
      applyComplaintsOverlay();
      try { render(); } catch(e){}
      return true;
    }).catch(() => { REF.complaints._promise = null; return false; });
    return REF.complaints._promise;
  }
  function tmNotifRowToBlob(row){
    /* RLS returns ONLY the caller's own rows, so a row whose user UUID
       cannot be mapped yet (identity still loading) still belongs to the
       signed-in user. */
    return { id:row.app_id, tableId:row.id, tableAppId:row.app_id,
      userId:tmUserAppId(row.user_id) || (me() ? me().id : null),
      text:row.text||'', at:tzNaive(row.created_at), read:!!row.read };
  }
  function applyNotificationsOverlay(){
    if (!notifsLoaded()) return;
    (REF.notifs.rows||[]).forEach(row => {
      const conv = tmNotifRowToBlob(row);
      let n = state.notifications.find(x=>x.id===row.app_id || x.tableAppId===row.app_id);
      if (!n){ state.notifications.unshift(conv); return; }
      n.tableId = row.id; n.tableAppId = row.app_id;
      if (conv.text) n.text = conv.text;
      if (conv.at) n.at = conv.at;
      /* Read is sticky: once the user has seen a notification (the blob
         already records it read), a later table read must never un-read
         it — the mark-read RPC may have failed while the blob already
         recorded the read. */
      n.read = !!(n.read || conv.read);
    });
  }
  function loadNotifications(){
    if (!CFG || !authSession) return Promise.resolve(false);
    if (REF.notifs._promise) return REF.notifs._promise;
    REF.notifs._promise = Promise.all([
      sbRest('GET', 'notifications?select=*&limit=1000'),
      REF.identity._promise || Promise.resolve(null)
    ]).then(([rows]) => {
      if (!Array.isArray(rows)) throw new Error('notifications empty');
      REF.notifs.rows = rows || [];
      REF.notifs.loaded = true;
      applyNotificationsOverlay();
      try { render(); } catch(e){}
      return true;
    }).catch(() => { REF.notifs._promise = null; return false; });
    return REF.notifs._promise;
  }
  /* Paged server audit read (admin only — the RPC returns an EMPTY set to
     anyone else, so the caller is gated here too and staff keep the blob
     audit view). Lazy like loadAdminSettings: the audit tab triggers it.
     Rows are the raw audit_log rows; adminAudit() renders from them. */
  function loadAuditRows(limit, offset, entity){
    if (!CFG || !authSession || !isAdmin()) return Promise.resolve(false);
    if (REF.auditRows._promise) return REF.auditRows._promise;
    REF.auditRows._promise = sbRpc('admin_list_audit', { p_limit: limit||50, p_offset: offset||0, p_entity: entity||null })
      .then(rows => {
        if (!Array.isArray(rows)) throw new Error('audit empty');
        /* v63 (Stage 26): the audit screen prints created_at — carry
           it Amman-naive like every other timestamp (was raw UTC). */
        REF.auditRows.rows = rows.map(r => Object.assign({}, r, { created_at: tzNaive(r.created_at) }));
        REF.auditRows.loaded = true;
        try { render(); } catch(e){}
        return true;
      }).catch(() => { REF.auditRows._promise = null; return false; });
    return REF.auditRows._promise;
  }
  /* v61 (Stage 24 Part B): the expense ledger read — a plain table read
     (RLS: admin-only select), lazy like loadAuditRows and gated on
     isAdmin() here too, so staff never even issue the request. Rows are
     the raw expenses rows, newest spend first. A failed load leaves the
     store unloaded and the screens show their honest loading state. */
  function loadExpenses(){
    if (!CFG || !authSession || !isAdmin()) return Promise.resolve(false);
    if (REF.expenses._promise) return REF.expenses._promise;
    REF.expenses.failed = false;
    REF.expenses._promise = sbRest('GET', 'expenses?select=*&order=spent_on.desc&order=created_at.desc')
      .then(rows => {
        if (!Array.isArray(rows)) throw new Error('expenses empty');
        REF.expenses.rows = rows;
        REF.expenses.loaded = true;
        REF.expenses._promise = null;
        try { render(); } catch(e){}
        return true;
      }).catch(() => { REF.expenses._promise = null; REF.expenses.failed = true; return false; });
    return REF.expenses._promise;
  }
  /* After a successful expense write the ledger is re-read from the
     server (never patched locally), so the screens and the reports can
     never disagree with the table. */
  function reloadExpenses(){ REF.expenses._promise = null; REF.expenses.loaded = false; REF.expenses.failed = false; REF.expenses.rows = []; loadExpenses(); }
  /* Mirror a server-side subscription end into the in-memory record
     WITHOUT a client table write: the Stage 5 subscription RPCs already
     wrote the subscriptions table (and their ledger row) atomically —
     a client PATCH here would be a second, direct write to the same
     table. endStr is a 'YYYY-MM-DD' date. */
  function setSubscriptionMirror(userId, endStr, price, extra){
    const u = state.users.find(x=>x.id===userId); if (!u || !u.driver) return;
    const cur = u.driver.subscription;
    u.driver.subscription = Object.assign({ start: cur ? cur.start : chatDateStr(new Date()), // v63: the Amman day (was the UTC day via toISOString)
      end: String(endStr||'').slice(0,10), price: price, founding: false, status: 'active' }, extra||{});
  }
  /* ---------- Supabase Storage for identity images (v35, Stage 3) ----------
     Uploads go to the PRIVATE barq-identity bucket under
     <auth-uuid>/<kind>-<ts>.jpg; the table stores the object name
     (photo_path / file_ref) and the blob stores only the marker
     'storage:barq-identity/<name>' — base64 NEVER enters the blob for
     identity images again. Display resolves the marker through a signed
     URL (cached ~55 min, lazy like loadAdminSettings). */
  const STORAGE_BUCKET = 'barq-identity';
  let signedUrlCache = {}; // 'barq-identity/<object>' -> { url, exp }
  function storagePathFor(kind){
    const au = authSession && authSession.user ? authSession.user.id : 'anon';
    return au + '/' + kind + '-' + Date.now() + '.jpg';
  }
  function uploadIdentityImage(kind, dataUrl){
    if (!CFG || !authSession || !validImageData(dataUrl)) return Promise.reject(new Error('bad image'));
    const m = String(dataUrl).match(/^data:image\/(\w+);base64,(.*)$/);
    if (!m) return Promise.reject(new Error('bad image'));
    const bin = atob(m[2]); const bytes = new Uint8Array(bin.length);
    for (let i=0;i<bin.length;i++) bytes[i] = bin.charCodeAt(i);
    const blob = new Blob([bytes], { type:'image/' + m[1] });
    const path = storagePathFor(kind);
    return authEnsureFresh().then(() => fetch(CFG.supabaseUrl + '/storage/v1/object/' + STORAGE_BUCKET + '/' + path, {
      method:'POST', headers: { apikey: CFG.supabaseAnonKey, Authorization:'Bearer ' + authSession.access_token, 'Content-Type': blob.type, 'x-upsert':'true' }, body: blob
    })).then(r => { if (!r.ok) throw new Error('storage upload ' + r.status); return path; });
  }
  function signedUrlFor(marker){
    const m = String(marker||'').match(/^storage:barq-identity\/(.+)$/);
    if (!m) return Promise.resolve('');
    const key = 'barq-identity/' + m[1];
    const hit = signedUrlCache[key];
    if (hit && hit.exp > Date.now()) return Promise.resolve(hit.url);
    if (!CFG || !authSession) return Promise.resolve('');
    return authEnsureFresh().then(() => fetch(CFG.supabaseUrl + '/storage/v1/object/sign/' + STORAGE_BUCKET + '/' + m[1], {
      method:'POST', headers: sbHeaders(), body: JSON.stringify({ expiresIn: 3600 })
    })).then(r => { if (!r.ok) throw new Error('sign ' + r.status); return r.json(); })
      .then(j => { const url = j && j.signedURL ? (CFG.supabaseUrl + j.signedURL) : ''; if (url) signedUrlCache[key] = { url, exp: Date.now() + 3300*1000 }; return url; })
      .catch(() => '');
  }
  /* ---------- Identity dual-writes (v35, Stage 3) ----------
     The blob mirror is ALWAYS written first (the existing code paths do
     that); these helpers fire the table write after it, fire-and-forget
     — a table failure never blocks the UI and the blob keeps the value
     until the next successful load. The users PATCH body is WHITELISTED:
     role/status/points_balance/app_user_id/email and the password
     hash column are admin-only per the users_protect_privileged_columns
     trigger, so the
     app never sends them (email edits keep the blob mirror only until
     the Auth-email flow lands in Stage 4/6). */
  const USER_PATCH_FIELDS = ['name','phone','dob','gender','photo_path','favorites','warnings'];
  function identityRowFor(appUserId){ return (REF.identity && REF.identity.loaded) ? (REF.identity.byAppId[appUserId] || null) : null; }
  function idPatchUserFields(appUserId, patch){
    const row = identityRowFor(appUserId); if (!row) return;
    const body = {};
    USER_PATCH_FIELDS.forEach(f => { if (patch[f] !== undefined) body[f] = patch[f]; });
    if (!Object.keys(body).length) return;
    sbRest('PATCH', 'users?id=eq.' + row.id, body).catch(()=>{});
  }
  function idPatchDriverProfile(appUserId, patch){
    const row = identityRowFor(appUserId); if (!row) return;
    sbRest('PATCH', 'driver_profiles?user_id=eq.' + row.id, patch).catch(()=>{});
  }
  /* One current subscription row per driver (the app model holds a single
     subscription object): delete the old row, then insert the new one.
     Admin-only RLS allows both; NOT atomic — if the insert fails the blob
     still holds the subscription and the next load re-syncs it. Stage 4's
     subscription RPC makes this atomic. */
  /* ---------- v38 (Stage 6): boot + refresh — the blob bridge is gone ----------
     loadAllTables() is the single "make the in-memory view current"
     operation: reference data (Stage 2), identity (Stage 3), trips/
     money (Stage 4), complaints + notifications (Stage 5) and
     centers/zones (Stage 6). bootSync() runs it once at boot for a
     restored Auth session and then on an interval/focus poll. The core
     stores (identity + tripsMoney) decide ui.bootError: signed in with
     no core data = the honest error card, never a stale local copy. */
  function loadCentersZones(){
    if (!CFG || !authSession) return Promise.resolve(false);
    if (REF.centersZones._promise) return REF.centersZones._promise;
    REF.centersZones._promise = Promise.all([
      sbRest('GET', 'centers?select=*&order=id'),
      sbRest('GET', 'zones?select=*&order=id')
    ]).then(([centers, zones]) => {
      if (!Array.isArray(centers) || !centers.length || !Array.isArray(zones)) throw new Error('centers/zones empty');
      /* v46 (Stage 14, s1): the centre coordinates' source of truth is
         now the centers TABLE (lat/lng columns, seeded from the client
         constants). Resolution order: (1) the table columns, (2) the
         legacy GeoJSON `location`, (3) the bundled CENTER_COORDS —
         the constants remain the offline/pre-cutover fallback, so a
         centre's point never changes across the cutover. */
      state.centers = centers.map(c => ({ id: c.id, name: c.name, active: c.active !== false,
        lat: c.lat != null ? Number(c.lat) : (c.location && Array.isArray(c.location.coordinates)) ? c.location.coordinates[1] : (CENTER_COORDS[c.id] ? CENTER_COORDS[c.id][0] : null),
        lng: c.lng != null ? Number(c.lng) : (c.location && Array.isArray(c.location.coordinates)) ? c.location.coordinates[0] : (CENTER_COORDS[c.id] ? CENTER_COORDS[c.id][1] : null) }));
      state.zones = zones.map(z => ({ id: z.id, centerId: z.center_id, name: z.name, type: z.type,
        surcharge: z.surcharge == null ? null : Number(z.surcharge),
        distanceKm: z.distance_km == null ? null : Number(z.distance_km), active: z.active !== false }));
      REF.centersZones.loaded = true;
      try { render(); } catch(e){}
      return true;
    }).catch(() => { REF.centersZones._promise = null; return false; });
    return REF.centersZones._promise;
  }
  function loadAllTables(){
    return Promise.all([ loadReferenceData(), loadIdentityData(), loadTripsMoney(),
      loadComplaints(), loadNotifications(), loadCentersZones() ]).then(() => {
      const core = !!(REF.identity.loaded && tmLoaded());
      ui.bootError = !core;
      runPhase1Maintenance();
      return core;
    });
  }
  /* v41 (Stage 9, PRD Phase 1 items 1.4–1.6): the server maintenance
     pass — subscription/document expiry alerts and the booking-state
     sweep — is triggered from the client on load, throttled to once
     per 10 minutes per session. All the RPCs are idempotent and
     dedupe server-side (alert flags keyed by the alerted date; sweep
     transitions are one-way), and a missing RPC (pre-cutover server)
     is a silent no-op. When the pass changed anything, the affected
     stores reload so the new notifications and states show at once.
     v43 (Stage 11, ب4): run_booking_reminders rides the same pass. */
  let lastPhase1MaintAt = 0;
  function runPhase1Maintenance(){
    if (!CFG || !authSession || !tmLoaded()) return;
    const now = Date.now();
    if (now - lastPhase1MaintAt < 10 * 60 * 1000) return;
    lastPhase1MaintAt = now;
    Promise.all([
      sbRpc('run_phase1_maintenance', {}).catch(() => null),
      sbRpc('sweep_booking_states', {}).catch(() => null),
      /* v43 (Stage 11, ب4): the day/hour trip reminders ride the same
         throttled pass; a pre-cutover server 404s and this is a
         silent no-op, exactly like the two calls above. */
      sbRpc('run_booking_reminders', {}).catch(() => null),
      /* v44 (Stage 12): the waitlist pass (s5) rides the same
         throttled maintenance — state-derived, so a seat release
         is delayed at most one window, never missed. */
      sbRpc('run_waitlist_notifications', {}).catch(() => null)
    ]).then(([maint, sweep, rem, wl]) => {
      const changed = (maint && (Number(maint.subscription_alerts) > 0 || Number(maint.document_alerts) > 0))
        || (sweep && (Number(sweep.expired) > 0 || Number(sweep.no_show) > 0 || Number(sweep.timed_out) > 0))
        || (rem && (Number(rem.day_reminders) > 0 || Number(rem.hour_reminders) > 0))
        || (wl && (Number(wl.notified) > 0 || Number(wl.expired) > 0 || Number(wl.booked) > 0));
      if (changed){ REF.notifs._promise = null; loadNotifications(); tmRefresh(); }
    }).catch(() => {});
  }
  function userIsTyping(){
    const a = document.activeElement;
    return !!(a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT') && document.getElementById('app').contains(a));
  }
  function pollTables(){
    if (!CFG || !authSession || !session) return;
    if (typeof document !== 'undefined' && document.hidden) return; // v75: no polling while hidden
    if (userIsTyping()) return; // never yank a form out from under the user
    /* v76 (stage 1): narrow polling — trips/money + notifications every
       cycle; identity/complaints/centers/reference only every 4th cycle
       (~100s). Cuts steady-state load by roughly two thirds. */
    REF._pollCycle = (REF._pollCycle || 0) + 1;
    REF.tripsMoney._promise = null; REF.notifs._promise = null;
    if (REF._pollCycle % 4 === 0){
      REF._promise = null; REF.identity._promise = null;
      REF.complaints._promise = null; REF.centersZones._promise = null;
    }
    loadAllTables().then(() => { try { render(); } catch(e){ logError('poll-render', e); } });
  }
  /* v81: toast/logError/delegation live in js/ui-feedback.js */
  const toast = (window.BARQ_UI||{}).toast || function(){};
  const logError = (window.BARQ_UI||{}).logError || function(){};
  function bootSync(){
    /* v41 (Stage 9): splash lifetime — ~1.2s over the first paint. */
    if (ui.splash && typeof setTimeout === 'function'){
      const tSplash = setTimeout(() => { ui.splash = false; try { render(); } catch(e){} }, 350);
      if (tSplash && typeof tSplash.unref === 'function') tSplash.unref(); // Node test runners: never hold the process open
    }
    if (CFG && authSession){
      authEnsureFresh()
        .then(ok => (ok === false ? false : loadAllTables()))
        .then(() => { try { render(); } catch(e){} })
        .catch(() => {});
    }
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(pollTables, Math.max(10, (CFG && CFG.pollSeconds) || 25) * 1000);
    if (pollTimer && typeof pollTimer.unref === 'function') pollTimer.unref(); // Node test runners: never hold the process open
    if (typeof document !== 'undefined' && document.addEventListener){
      document.addEventListener('visibilitychange', () => { if (!document.hidden) pollTables(); });
      /* Security (owner 2026-12-12): idle session ends after 30 minutes. */
      let lastAct = Date.now();
      ['pointerdown','keydown','touchstart'].forEach(ev => document.addEventListener(ev, () => { lastAct = Date.now(); }, {passive:true}));
      setInterval(() => { if (authSession && Date.now() - lastAct > 30*60*1000){ lastAct = Date.now(); A.logout(); alert('انتهت جلستك بعد 30 دقيقة دون نشاط — سجّل دخولك من جديد'); } }, 60000);
      window.addEventListener('focus', pollTables);
    }
  }
  function uid(p){ state.seq[p]=(state.seq[p]||100)+1; return p[0]+state.seq[p]; }
  /* v63 (Stage 26): the name is historical — the value is NOT a UTC
     ISO stamp any more. nowISO() is the client's «now» in the app's
     one wall-clock shape (Asia/Amman naive, via tzNaive): every local
     stamp it writes (notifications, proofs, warnings, live location,
     payment marks) and every comparison it feeds (advanceOf against
     Amman-naive trip datetimes, the board's «today») was
     silently 2–3 hours off while it returned UTC. */
  function nowISO(){ return tzNaive(new Date().toISOString()); }
  /* v31: a PROPOSED departure time must never be in the past. Every default
     the booking form / chat booking offers — the form's initial datetime,
     the «اليوم» date chip, the chat date+time inputs' prefilled values —
     passes through ensureFutureDT: a moment still ahead is kept as-is; a
     moment already passed becomes now + 1 hour, rounded up to the next
     half-hour slot. (Times the user explicitly picks, e.g. the chat time
     chips, are left exactly as chosen.) Local wall-clock strings, matching
     chatDateStr and the datetime-local inputs. */
  function dtStrOf(d){ return chatDateStr(d)+'T'+String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0'); }
  function futureSoonDT(){ const t = new Date(Date.now() + 60*60000); t.setSeconds(0,0);
    const rem = t.getMinutes() % 30; if (rem) t.setMinutes(t.getMinutes() + (30 - rem)); return dtStrOf(t); }
  function ensureFutureDT(dt){ const s = String(dt || '');
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
    if (!m) return futureSoonDT();
    const when = new Date(+m[1], +m[2]-1, +m[3], +m[4], +m[5]);
    if (isNaN(when.getTime()) || when.getTime() <= Date.now()) return futureSoonDT();
    return s.slice(0,16); }
  function defaultDepartureDT(){ const d = new Date(); d.setHours(8,0,0,0); return ensureFutureDT(dtStrOf(d)); }
  function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  /* Batch A (2026-12-11): dates/times render inside RTL Arabic text; without bidi isolation the chunks visually reorder (2026-12-09 read as 2016-12-09 in review screenshots). fmtDT isolates every displayed datetime LTR, unified YYYY-MM-DD HH:mm. */
  function fmtDT(v){ return '<bdi dir="ltr">'+esc(String(v==null?'':v).replace('T',' ').slice(0,16))+'</bdi>'; }
  /* v32 (audit A7): attribute-safe image URL. Photo fields (driver photo,
     document scans, parcel photo, profile photo) are user-controlled and
     were interpolated RAW into <img src="..."> — a value like
     `x" onerror="alert(1)` broke out of the attribute (stored XSS in every
     synced browser). imgSrc returns an esc()'d URL only for data:image
     uploads (the app's own readImageFile output) or plain http(s) URLs with
     no quotes/spaces/angle brackets; anything else renders as no image. */
  function imgSrc(url){ const s = String(url==null?'':url).trim();
    if (/^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(s)) return esc(s);
    if (/^https?:\/\/[^\s"'<>]+$/i.test(s)) return esc(s);
    /* v35 (Stage 3): a Storage marker — 'storage:barq-identity/<object>'.
       The object name is validated (uuid path + jpg name only) and the
       display URL comes from the signed-URL cache, filled lazily by
       signedUrlFor (same lazy pattern as loadAdminSettings: the render
       re-runs when the URL arrives). Until then the image renders as
       nothing — never a raw marker in an attribute. */
    if (/^storage:barq-identity\/[A-Za-z0-9\-]+\/[A-Za-z0-9\-]+\.jpg$/.test(s)){
      const key = s.slice('storage:'.length);
      const hit = signedUrlCache[key];
      if (hit && hit.exp > Date.now()) return esc(hit.url);
      signedUrlFor(s).then(u => { if (u) { try { render(); } catch(e){} } });
      return '';
    }
    return ''; }
  function me(){ return session ? state.users.find(u=>u.id===session.userId) : null; }
  /* v32 (audit A5/D7): in-handler role gates. Until the relational rebuild
     lands real server-side enforcement (RLS/RPC), every privileged handler
     verifies the ACTING user's role itself — a hidden button is not a
     guard, and window.A is callable from any console. Same alert pattern
     the already-guarded handlers (grantFreeMonth, geoSave, warnUser…) use. */
  function isAdmin(){ const u=me(); return !!u && u.role==='admin'; }
  function isStaffOrAdmin(){ const u=me(); return !!u && (u.role==='admin' || u.role==='staff'); }
  function centerName(id){ const c=state.centers.find(x=>x.id===id); return c?c.name:id; }
  function centerById(id){ return state.centers.find(c=>c.id===id) || null; }
  /* Google Maps master gate: true ONLY when a Maps API key is configured
     (js/config.js GOOGLE_MAPS_API_KEY). Every map UI block in this file is
     behind mapsOn() — with no key the rendered HTML is byte-identical to the
     pre-maps app, and every maps helper call is skipped. */
  function mapsOn(){ try { return !!(window.BARQ_MAPS && window.BARQ_MAPS.hasKey()); } catch(e){ return false; } }
  /* Driver live-location watch (Google Maps integration): started/stopped by
     A.toggleLocationShare. The watch itself throttles to ~15s (js/maps.js);
     each accepted fix updates driver.liveLocation and saves — which is what
     syncs it to the passenger's device through the existing state bridge. */
  let locStop = null;
  function applyMyLocation(lat, lng){
    lat = Number(lat); lng = Number(lng);
    if (!isFinite(lat) || !isFinite(lng)) return false;
    const u = me(); if (!u || !u.driver) return false;
    u.driver.liveLocation = { lat, lng, at: nowISO() };
    return true;
  }
  function startLocationWatch(){
    if (locStop) return;
    const M = window.BARQ_MAPS; if (!M || !M.watchLocation) return;
    locStop = M.watchLocation((lat, lng) => { applyMyLocation(lat, lng); });
  }
  function stopLocationWatch(){ if (locStop){ try { locStop(); } catch(e){} locStop = null; } }
  function minsAgoText(iso){
    if (!iso) return '';
    const then = new Date(String(iso).replace(' ', 'T')).getTime();
    if (isNaN(then)) return '';
    const m = Math.max(0, Math.round((Date.now() - then) / 60000));
    if (m < 1) return 'الآن';
    if (m === 1) return 'قبل دقيقة';
    if (m === 2) return 'قبل دقيقتين';
    if (m <= 10) return `قبل ${m} دقائق`;
    return `قبل ${m} دقيقة`;
  }
  function zoneById(id){ return state.zones.find(z=>z.id===id); }
  function zoneName(id){ const z=zoneById(id); return z?z.name:'—'; }
  /* ---------- Official administrative hierarchy (v17, 2026-12-04; tables in v34) ----------
     js/geo-data.js (window.BARQ_GEO, generated from data/geo-hierarchy.json —
     نظام التقسيمات الإدارية 2000) ships the tree: محافظة ← لواء ← منطقة ←
     حي/تجمع سكني. A locality's identity is its PATH KEY "gov|liwa|area|locality".
     v34 (Stage 2): after loadReferenceData() succeeds, window.BARQ_GEO is the
     SAME shape rebuilt from the geo_* tables (distance_km per locality, with
     the blob's old geoDistances overrides absorbed at seed time) — every
     helper below then reads table data unchanged. When BARQ_GEO is absent (e.g. a test harness that never loaded the data
     file, or a failed asset load), geoOn() is false and the booking/parcel
     forms fall back to the legacy flat zone selects — pricing and storage then
     behave exactly as before v17. */
  function geoOn(){ try { const G = window.BARQ_GEO; return !!(G && Array.isArray(G.governorates) && G.governorates.length && Array.isArray(G.flat)); } catch(e){ return false; } }
  function geoGov(name){ if (!geoOn()) return null; return window.BARQ_GEO.governorates.find(g=>g.name===name) || null; }
  function geoLiwa(govName, liwaName){ const g = geoGov(govName); return g ? (g.liwas.find(l=>l.name===liwaName) || null) : null; }
  function geoArea(govName, liwaName, areaName){ const l = geoLiwa(govName, liwaName); return l ? (l.areas.find(a=>a.name===areaName) || null) : null; }
  function geoPathKey(gov, liwa, area, locality){ return [gov, liwa, area, locality].join('|'); }
  /* Which governorate (and, for Ramtha, which liwa) a BARQ centre belongs to —
     used to pre-select the cascade when the route centre changes. */
  function govNameForCenter(centerId){
    if (!geoOn()) return '';
    const byGov = window.BARQ_GEO.centreByGov || {};
    for (const name of Object.keys(byGov)) if (byGov[name] && byGov[name].id===centerId) return name;
    return '';
  }
  /* Seeded ESTIMATE (تقديرية) for a locality path: per-locality override in the
     generated data, else its area's default, else null. */
  function geoDefaultKm(key){
    if (!key || !geoOn()) return null;
    const G = window.BARQ_GEO;
    if (G.localityKm && G.localityKm[key]!=null) return Number(G.localityKm[key]);
    const areaKey = String(key).split('|').slice(0,3).join('|');
    if (G.areaKm && G.areaKm[areaKey]!=null) return Number(G.areaKm[areaKey]);
    const f = (G.flat||[]).find(x=>x.key===key);
    return f && f.km!=null ? Number(f.km) : null;
  }
  /* Effective distance for pricing/display. v34 (Stage 2): after cutover
     the distance comes from the geo_localities TABLE (REF.geo.flat — the
     blob's geoDistances overrides were absorbed into distance_km at seed
     time, and later admin edits write the table, not the blob). Before
     cutover (REF not loaded) the legacy path applies unchanged. */
  function geoDistanceKm(key){
    if (!key) return null;
    if (REF.loaded){
      const f = (REF.geo.flat || []).find(x => x.key === key);
      return f && f.km != null ? Number(f.km) : null;
    }
    /* v40 (Stage 8, owner-directed cleanup): the blob-era
       state.geoDistances override branch is GONE — the map was
       initialised empty and never written by any code path since
       v34 (admin distance edits write the geo_localities table), so
       the branch could only ever fall through to geoDefaultKm,
       which is what the not-loaded path still does, unchanged. */
    return geoDefaultKm(key);
  }
  /* v34: «معدّلة من الإدارة» means the table row is NOT an estimate
     (distance_estimated = false). v40 (Stage 8): the pre-cutover
     blob-override branch is gone with state.geoDistances itself —
     with the map always empty it always answered false, which is
     what the not-loaded path still answers. */
  function geoIsOverridden(key){
    if (REF.loaded){
      const f = (REF.geo.flat || []).find(x => x.key === key);
      return !!(f && f.estimated === false);
    }
    return false;
  }
  /* A pricing "zone" built from a locality path: distance only, no explicit
     surcharge — the EXISTING distance-tier engine (pricing.js zoneCharge)
     derives +0/+1/+2/custom from it, exactly like a stored zone distance. */
  function localityZone(key){ return key ? { distanceKm: geoDistanceKm(key), surcharge: null } : null; }
  /* ---------- Hybrid locations (v46, Stage 14 — PRD Phase 3) ----------
     Owner ruling 2026-12-06 #5: GPS/map FIRST — the system detects
     the point and classifies it against the official divisions; the
     manual cascade stays as fallback/correction. classifyPoint is
     the whole engine, and it is deliberately honest about its
     limits:
       * the CENTRES' coordinates always exist (the Stage 14 table
         columns, else the bundled constants), so a nearest-centre
         answer always exists;
       * a LOCALITY answer exists only when an admin has confirmed
         that locality's point (geo_localities.lat/lng, Stage 14
         s2/s3) AND the point falls within the settings radius of
         it. Coverage starts at ZERO — until the admin confirms
         points, every classification lands at centre level and
         SAYS so (level 'centre', approximate true);
       * a locality's point is ONE point standing for a whole
         neighbourhood, so even a locality hit is labelled
         approximate («تقريبي») — the user reviews and corrects in
         the cascade, which is exactly the owner's hybrid model;
       * classification NEVER prices: the classified path key is
         fed to the same barq_locality_km / tier path a manual
         choice feeds (server-side), so a GPS booking costs exactly
         what the same hand-picked locality costs. */
  function haversineKm(lat1, lng1, lat2, lng2){
    const R = 6371, rad = Math.PI / 180;
    const dLat = (lat2 - lat1) * rad, dLng = (lng2 - lng1) * rad;
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(a))) * 10) / 10;
  }
  /* The seven centres with usable coordinates: the loaded table
     rows first (their lat/lng already resolved DB → GeoJSON →
     constants in loadCentersZones), else the raw constants. */
  function centerCoordsList(){
    const fromState = (state.centers || []).filter(c => c.lat != null && c.lng != null)
      .map(c => ({ id: c.id, name: c.name, lat: Number(c.lat), lng: Number(c.lng) }));
    if (fromState.length) return fromState;
    return Object.keys(CENTER_COORDS).map(id => ({ id, name: centerName(id), lat: CENTER_COORDS[id][0], lng: CENTER_COORDS[id][1] }));
  }
  function classifyRadiusKm(){ const r = Number(S().classifyLocalityRadiusKm); return (isFinite(r) && r > 0) ? r : 5; }
  /* classifyPoint(lat, lng) -> {
       lat, lng,
       centerId, centerName, centerKm,          // nearest centre, always
       level: 'locality' | 'centre',
       approximate: true,                        // GPS classification is never exact
       path: { gov, liwa, area, locality, key } | null,  // full path at locality level
       localityKm: number | null,                // distance to the matched locality point
       label: string                             // the honest Arabic summary shown to the user
     } — or null for non-numeric input. */
  function classifyPoint(lat, lng){
    lat = Number(lat); lng = Number(lng);
    if (!isFinite(lat) || !isFinite(lng)) return null;
    let centre = null;
    centerCoordsList().forEach(c => {
      const km = haversineKm(lat, lng, c.lat, c.lng);
      if (!centre || km < centre.km) centre = { id: c.id, name: c.name, km };
    });
    if (!centre) return null;
    let best = null;
    if (geoOn()){
      (window.BARQ_GEO.flat || []).forEach(it => {
        if (it.lat == null || it.lng == null) return; // unlocated — classification cannot use it
        const km = haversineKm(lat, lng, it.lat, it.lng);
        if (!best || km < best.km) best = { item: it, km };
      });
    }
    const radius = classifyRadiusKm();
    if (best && best.km <= radius){
      const it = best.item;
      return { lat, lng, centerId: centre.id, centerName: centre.name, centerKm: centre.km,
        level: 'locality', approximate: true, localityKm: best.km,
        path: { gov: it.gov, liwa: it.liwa, area: it.area, locality: it.locality, key: it.key },
        label: `أنت في: ${it.locality} — ${it.area} — ${it.liwa} — ${it.gov} (تصنيف تقريبي من موقعك — راجعه وصححه إن لزم)` };
    }
    return { lat, lng, centerId: centre.id, centerName: centre.name, centerKm: centre.km,
      level: 'centre', approximate: true, localityKm: best ? best.km : null, path: null,
      label: `أقرب مركز إليك: ${centre.name} (على بُعد ${centre.km} كم تقريباً) — أكمل اختيار الحي يدوياً من القائمة` };
  }
  /* The EFFECTIVE CENTRE of a locality (owner ruling 2026-12-06
     18:16: «يكون سعر اقرب مركز اله»): for any centre-pair purpose
     a locality point is priced as its NEAREST CENTRE — the centre
     classification assigns it. With admin-confirmed coordinates
     that is the Haversine-nearest centre (the same answer
     classifyPoint gives for the locality's own point); without
     coordinates it is the locality's reference centre from the
     official divisions dataset (refId — the centre its stored
     distance is measured from). publish_trip (Stage 14 s6)
     computes the identical value server-side and snapshots it
     into the stop's pricing point; this client twin drives the
     publish form's pre-check and the local mirror. Returns a
     centre id or null. */
  function localityEffectiveCentre(item){
    if (!item) return null;
    if (item.lat != null && item.lng != null){
      const r = classifyPoint(item.lat, item.lng);
      if (r) return r.centerId;
    }
    return item.refId || null;
  }
  /* Read a complete cascade path for one endpoint ('pickup'|'delivery') from a
     submitted form's fields (pickupGov/pickupLiwa/pickupArea/pickupLocality),
     falling back to the preserved form state. Returns null when incomplete —
     the caller then falls back to the legacy zone fields. */
  function formPath(f, v, which){
    const get = suf => { const fn = which + suf;
      // A form that CARRIES the cascade field (even left empty) is authoritative
      // for that level; only a form without the field at all falls back to the
      // preserved form state (legacy zone submissions carry no cascade fields).
      if (f && (fn in f)) { const fv = f[fn]; return fv && fv.value ? String(fv.value) : ''; }
      return v ? String(v[fn]||'') : ''; };
    const gov = get('Gov'), liwa = get('Liwa'), area = get('Area'), locality = get('Locality');
    if (gov && liwa && area && locality) return { gov, liwa, area, locality, key: geoPathKey(gov, liwa, area, locality) };
    return null;
  }
  function statePath(v, which){ return formPath(null, v, which); }
  /* Reset the cascade levels below `level` for one endpoint in a form-state object. */
  function cascadeResetBelow(cur, which, level){
    if (level==='Gov'){ cur[which+'Liwa']=''; cur[which+'Area']=''; cur[which+'Locality']=''; }
    else if (level==='Liwa'){ cur[which+'Area']=''; cur[which+'Locality']=''; }
    else if (level==='Area'){ cur[which+'Locality']=''; }
  }
  /* Pre-select an endpoint's cascade from a route centre (governorate of that
     centre; الرمثا pre-selects لواء الرمثا inside محافظة إربد). */
  function cascadePreselect(cur, which, centerId){
    cur[which+'Gov'] = govNameForCenter(centerId);
    cur[which+'Liwa'] = centerId==='ramtha' ? 'لواء الرمثا' : '';
    cur[which+'Area']=''; cur[which+'Locality']='';
  }
  function userName(id){ const u=state.users.find(x=>x.id===id); return u?u.name:'—'; }
  /* A trip's driver display name: the name SNAPSHOT stamped at account
     deletion (v28) wins, so a deleted driver's trips stay attributed to him;
     live drivers resolve through their account as before. */
  function tripDriverName(t){ return (t && t.driverName) || userName(t ? t.driverId : null); }
  /* v38 (Stage 6): the audit trail lives ONLY in the server's audit_log.
     audit() is now a fire-and-forget call to the log_client_action RPC
     (Stage 6 s4): the server stamps the actor from the caller's Auth
     identity (never a client-sent name) into the same append-only log
     the money RPCs write. The actor argument is kept for call-site
     compatibility and ignored. state.audit is never written or read. */
  function audit(actor, action){
    if (!CFG || !authSession || !action) return;
    sbRpc('log_client_action', { p_action: String(action).slice(0, 500) }).catch(() => {});
  }
  /* In-app notifications (spec round 2026-12-04): generated by existing actions —
     booking accepted / completed / no-driver (→ passenger), parcel claimed /
     picked up / delivered (→ sender), driver approved or rejected (→ driver),
     dues confirmed by admin (→ driver). Stored newest-first in state.notifications
     and mirrored by the `notifications` table (Stage 5). */
  function notify(userId, text){ if (!userId) return; if (!Array.isArray(state.notifications)) state.notifications = [];
    state.notifications.unshift({ id:uid('notification'), userId, text, at:nowISO(), read:false }); }
  function unreadNotifs(u){ return u ? (state.notifications||[]).filter(n=>n.userId===u.id && !n.read).length : 0; }
  function statusAr(s){ return ({pending_dispatch:'بانتظار التوزيع',pending_quote:'بانتظار تسعيرة تقديرية',assigned:'بانتظار قبول السائق',awaiting_driver:'بانتظار موافقة السائق',accepted:'مقبول',boarded:'صعد الراكب',completed:'مكتمل',cancelled:'ملغي',no_driver:'لا سائق متاح',no_show:'لم يحضر الراكب',open:'مفتوحة',full:'ممتلئة',done:'منتهية',pending:'قيد الانتظار',picked_up:'تم الاستلام',in_transit:'قيد النقل',delivered:'تم التسليم',active:'فعّال',trial:'تجريبي (منحة إدارة)',suspended:'موقوف',expired:'منتهٍ',rejected_suspicious:'مرفوضة — أمانة مشبوهة'}[s]||s); }
  /* v43 (Stage 11, ب3 — IMG_0660): booking status and payment status
     are TWO separate tracks and are labelled as such wherever a
     booking is shown. bookingStatusAr is the BOOKING track's display
     vocabulary — the images' table (بانتظار التأكيد / مؤكد / صعد
     الراكب / مكتمل / ملغي / لم يحضر) mapped onto our internal
     states; the internal statusAr above keeps its operational
     wording for tables and timelines. paymentStatusAr is the
     PAYMENT track, derived from the v23 handshake: settled by the
     driver's confirmation reads «مدفوع نقدياً» / «مدفوع كليك» by
     method; anything else with a price snapshot is «غير مدفوع».
     «مسترد» from the images has NO source in this model — the
     owner's ruling (plan §8.1) settles refunds through the
     administration with the captain, with no in-app refund state —
     so it is never rendered. */
  function bookingStatusAr(s){ return ({pending_quote:'بانتظار التأكيد',pending_dispatch:'بانتظار التأكيد',assigned:'بانتظار التأكيد',awaiting_driver:'بانتظار التأكيد',accepted:'مؤكد',boarded:'صعد الراكب',completed:'مكتمل',cancelled:'ملغي',no_show:'لم يحضر',no_driver:'ملغي — لا سائق متاح',expired:'ملغي — انتهت المهلة'}[s]||statusAr(s)); }
  function paymentStatusAr(b){ if (!b) return ''; if (paymentSettled(b)) return b.paymentMethod==='cliq' ? 'مدفوع كليك' : 'مدفوع نقدياً'; return 'غير مدفوع'; }
  function statusTracksHtml(b){
    if (!b) return '';
    const cls = (b.status==='completed' || b.status==='boarded') ? 'ok'
      : ['cancelled','no_show','no_driver','expired'].includes(b.status) ? 'bad' : 'warn';
    const pay = b.price_snapshot ? ` <span class="muted">حالة الدفع:</span> <span class="badge ${paymentSettled(b)?'ok':'warn'}">${paymentStatusAr(b)}</span>` : '';
    return `<span class="muted">حالة الحجز:</span> <span class="badge ${cls}">${bookingStatusAr(b.status)}</span>${pay}`;
  }
  /* v43 (Stage 11, ب5): the booking close time, reflected in the UI.
     The server enforces the same cutoff in book_trip_seats (s3) —
     this helper only decides what the board/details SHOW. 0 (or a
     pre-cutover server without the key) = no cutoff. */
  function bookingCloseMinutes(){ const m = Number(S().bookingCloseMinutes); return (isFinite(m) && m > 0) ? Math.floor(m) : 0; }
  function bookingClosedFor(t){
    const m = bookingCloseMinutes(); if (!m || !t || !t.datetime) return false;
    const dep = new Date(String(t.datetime).replace(' ', 'T')).getTime();
    if (!isFinite(dep)) return false;
    const delta = dep - Date.now();
    return delta > 0 && delta <= m * 60000; // the future window only — a departed trip is not "closed", it is gone
  }
  /* v44 (Stage 12): the whole-car private booking — the owner's
     flat price (ruling 2026-12-06: 15 JOD, NOT seats × fare),
     read from the settings exactly like every other price; the
     server (book_trip_private, s2) charges the settings value,
     this only drives display. */
  function privateBookingPrice(){ const p = Number(S().privateBookingPrice); return (isFinite(p) && p >= 0) ? p : 15; }
  function privatePriceOf(t){
    const price = privateBookingPrice();
    const per = tripPricePerSeat(t);
    return { kind: 'private', routeFare: per ? per.routeFare : null, seats: t.vehicleCapacity,
      fareTotal: price, geoCharge: 0, total: price, requiresQuote: false, currency: 'JOD',
      breakdown: ['حجز خاص — السيارة كاملة (' + t.vehicleCapacity + ' مقاعد): ' + price + ' د.أ — سعر ثابت من إدارة برق، لا يُحتسب بعدد المقاعد'] };
  }
  /* v41 (Stage 9, PRD §12.2): driver verification states, incl. the new
     needs_completion — an admin request for missing documents, NOT a
     rejection. */
  function verificationAr(v){ return ({approved:'معتمد',pending:'قيد التحقق',rejected:'مرفوض',needs_completion:'يحتاج استكمال وثائق',none:'لم يقدّم بعد'}[v]||v); }
  const QUOTE_MSG = 'هذه المنطقة أبعد من 30 كم — التسعيرة تقديرية، ستتواصل معك الإدارة بسعر معتمد قبل التأكيد';
  /* ---------- Final spec batch (owner «section 6» details + advance booking, 2026-12-04) ---------- */
  const PARCEL_CATEGORIES = ['وثائق','طرد عام','إلكترونيات','مواد غذائية','أخرى'];
  /* v61 (Stage 24 Part B): the expense ledger's fixed category list —
     stored as Arabic text in expenses.category, exactly like the parcel
     categories above; admin_add_expense validates against the SAME
     list server-side (backend/stage24 s2), so the two can never drift
     apart silently — a category the server refuses is rejected there. */
  const EXPENSE_CATEGORIES = ['تسويق وإعلانات','اشتراكات وخدمات تقنية','تصميم وهوية','اتصالات وانترنت','مواصلات وتنقل','قرطاسية ومستلزمات','رواتب ومكافآت','أخرى'];
  const PARCEL_SIZE_AR = { small:'صغير', medium:'متوسط', large:'كبير' };
  const PARCEL_SIZE_ORDER = ['small','medium','large'];
  const PROHIBITED_ITEMS = ['أسلحة وذخائر','مواد مخدرة','مواد قابلة للاشتعال أو متفجرة','مواد كيميائية خطرة','أموال ومجوهرات ثمينة','كائنات حية'];
  function parcelSizeRank(s){ const i = PARCEL_SIZE_ORDER.indexOf(s); return i<0 ? 0 : i; }
  /* Does this parcel exceed the driver's self-set parcel limits (max size / max weight)?
     Defaults (see migration): largest size + no weight cap — unlimited drivers unaffected. */
  function parcelExceedsDriverLimits(p, drv){
    if (!p || !drv) return false;
    if (drv.maxParcelSize && parcelSizeRank(p.size) > parcelSizeRank(drv.maxParcelSize)) return true;
    if (drv.maxParcelWeightKg && Number(p.weightKg||0) > Number(drv.maxParcelWeightKg)) return true;
    return false;
  }
  /* ---------- Driver parcel intake eligibility (v27 restoration) ----------
     ROOT CAUSE of the v26 E2E failure: the pre-v24 driver console carried the
     «مهام أمانات للسائقين» intake on the driver's own page; the v24 shell split
     left the tasks table only at the bottom of the passenger-framed «أرسل
     أمانة» screen, and the driver home / رحلاتي / القائمة got NO parcel
     section at all — so a pending parcel could never be discovered or claimed
     by any driver and its 0.50 commission never accrued. The helpers below are
     the single eligibility rule used by every intake surface (driver home,
     رحلاتي trip parcels, the parcels-tab tasks table, the creation-time
     driver notification and the parcelClaim gate itself).
     A driver's work-area centres = his base centre + the centres of the zones
     he serves + the endpoints of his OPEN published trips (a driver who
     publishes a route to/from a centre demonstrably works that centre).
     A pending parcel is claimable by him when he is approved + not suspended
     + his parcel opt-in is ON + the parcel is within his size/weight limits
     + the parcel's PICKUP centre is one of his work-area centres (pickup is
     where his coverage binds; the destination is the intercity leg itself). */
  function driverWorkCenters(u){
    const set = new Set();
    if (!u || !u.driver) return set;
    if (u.driver.baseCenterId) set.add(u.driver.baseCenterId);
    (u.driver.zonesServed||[]).forEach(zid=>{ const z=(state.zones||[]).find(z=>z.id===zid); if (z) set.add(z.centerId); });
    (state.trips||[]).filter(t=>t.driverId===u.id && t.status==='open').forEach(t=>{ set.add(t.fromId); set.add(t.toId); });
    return set;
  }
  function parcelPickupInWorkAreas(u, p){ return !!p && driverWorkCenters(u).has(p.fromId); }
  function driverCanClaimParcel(u, p){
    if (!u || !u.driver || u.driver.verification!=='approved') return false;
    if (u.status==='suspended') return false; // suspended drivers claim nothing
    if (u.driver.acceptsParcels===false) return false; // parcel opt-in OFF
    if (!p || p.status!=='pending' || p.driverId) return false; // only unclaimed pending parcels
    if (parcelExceedsDriverLimits(p, u.driver)) return false;
    return parcelPickupInWorkAreas(u, p);
  }
  /* Unclaimed pending parcels this driver may take right now. */
  function claimableParcels(u){ return (state.parcels||[]).filter(p=>driverCanClaimParcel(u, p)); }
  /* Parcels this driver already claimed and has not finished (his lifecycle queue). */
  function myActiveParcels(u){ return (state.parcels||[]).filter(p=>p.driverId===u.id && ['pending','assigned','picked_up','in_transit'].includes(p.status)); } // v36: 'assigned' is the table status of a claimed parcel (claim_parcel)
  function parcelThumb(p){ const src = p && p.photo ? imgSrc(p.photo) : ''; return src ? `<img src="${src}" alt="صورة" style="max-width:72px;max-height:72px;border-radius:8px;vertical-align:middle">` : (p && p.photoName ? ' '+esc(p.photoName) : ''); }
  /* Image uploads (parcel photo + driver personal photo / document scans): the browser
     path reads the file, downscales it on a canvas to max ~800px JPEG and hands the data
     URL to the store* functions below. Those store* functions are the testable storage
     path: they validate an image data URL of a sane size, then store it. */
  const MAX_IMAGE_DATA_LEN = 2000000; // ~1.5MB of base64 — keeps the synced state blob sane
  const PROFILE_PHOTO_MAX_LEN = 270000; // ~200KB of image stored as base64 (v25 profile photo cap)
  const FAVORITES_MAX = 10; // v24 cap for favourite addresses — the declaration was lost in a later shell rewrite, which made favoritesView throw and the «العناوين المفضلة» screen dead (Stage 21 campaign finding F7, restored v56)
  function validImageData(v){ return typeof v==='string' && v.startsWith('data:image/') && v.length<=MAX_IMAGE_DATA_LEN; }
  let pendingUploads = {}; // driver-application uploads, consumed by applyDriver
  function storeParcelPhoto(url, name){
    if (!validImageData(url)) return false;
    const v = parcelFormValues(); v.photoData = url; v.photoName = name || 'صورة الأمانة'; return true;
  }
  function storeDriverDoc(kind, url){
    if (!['photo','license','vehicleLicense','insurance'].includes(kind)) return false;
    if (!validImageData(url)) return false;
    pendingUploads[kind] = url; return true;
  }
  function readImageFile(file, cb, maxDim){
    if (!file) return;
    if (!/^image\/(jpeg|png|webp)$/.test(file.type||'')){ alert('اختر صورة jpg أو png أو webp فقط'); return; }
    if (file.size > 8*1024*1024){ alert('الصورة أكبر من 8 ميغابايت — اختر صورة أصغر'); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const fallback = () => cb(String(reader.result||''), file.name||'');
      try {
        const img = new Image();
        img.onload = () => { try {
          const max = maxDim || 800, scale = Math.min(1, max/Math.max(img.width||max, img.height||max));
          const cv = document.createElement('canvas');
          cv.width = Math.max(1, Math.round((img.width||max)*scale)); cv.height = Math.max(1, Math.round((img.height||max)*scale));
          cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
          cb(cv.toDataURL('image/jpeg', 0.82), file.name||'');
        } catch(e){ fallback(); } };
        img.onerror = fallback;
        img.src = String(reader.result||'');
      } catch(e){ fallback(); }
    };
    reader.readAsDataURL(file);
  }
  /* Emergency SOS buttons (final spec batch): shown on ACTIVE (accepted/assigned)
     bookings to BOTH sides — a tel:911 link plus the in-app urgent alert button
     (A.sos, inline two-step confirm via ui.armed). */
  function sosBtns(b){
    if (!b || !['assigned','accepted'].includes(b.status)) return '';
    return `<a class="btn-sm btn-bad" style="text-decoration:none" href="tel:911"> 911</a> <button class="btn-sm btn-bad" onclick="A.sos('${b.id}')">${ui.armed['sos:'+b.id]?'متأكد؟ إرسال بلاغ الطوارئ الآن':'طوارئ'}</button>`;
  }
  /* Share trip (final spec batch): a WhatsApp share link with the trip details text.
     This shares the trip DETAILS — live GPS location sharing stays an external
     integration and is not faked here. */
  function shareTripHtml(b){
    if (!b || !b.driverId || !['assigned','accepted','completed'].includes(b.status)) return '';
    const drv = driverOf(b); if (!drv) return '';
    const dv = drv.driver||{};
    const text = `رحلتي مع برق\nالمسار: ${centerName(b.fromId)} ← ${centerName(b.toId)}\nالموعد: ${String(b.datetime).replace('T',' ')}\nالسائق: ${drv.name}${dv.vehicle?`\nالسيارة: ${dv.vehicle.make} — لوحة ${dv.vehicle.plate}`:''}\nعدد المقاعد: ${b.seats}`;
    return `<a class="btn-sm btn-cyan" style="text-decoration:none" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(text)}"> مشاركة الرحلة</a>`;
  }
  /* ---------- UX polish round (best-of Uber/Careem/Jeeny synthesis, 2026-12-04) ----------
     Status TIMELINE: a plain-Arabic stepper replaces raw status text on passenger
     booking/parcel cards and driver active cards (Uber/Careem trip-status tracking).
     Steps before the current one render done (✓), the current one is highlighted,
     later ones stay muted. Cancelled / no-driver / rejected items get NO stepper —
     their badge + explanation already say everything. */
  const BOOKING_STEPS = ['تم إرسال الطلب','تم القبول','الرحلة جارية','اكتملت'];
  const PARCEL_STEPS = ['بانتظار الاستلام','تم الاستلام','في الطريق','تم التسليم'];
  /* v43 (Stage 11, ب3): with the real 'boarded' state, the stepper is
     honest — an accepted booking sits at «تم القبول» and only a
     boarded one is «الرحلة جارية» (pre-v43 'accepted' borrowed step 2
     because no boarded state existed). */
  function bookingStepIndex(s){ return ({ pending_quote:0, pending_dispatch:0, assigned:1, awaiting_driver:1, accepted:1, boarded:2, completed:3 }[s]); }
  function parcelStepIndex(s){ return ({ pending:0, picked_up:1, in_transit:2, delivered:3 }[s]); }
  function stepsHtml(labels, current, allDone, sm){
    if (current===undefined || current===null) return '';
    return `<ol class="steps${sm?' sm':''}">${labels.map((l,i)=>{
      const cls = allDone || i<current ? 'done' : (i===current ? 'current' : '');
      const mark = allDone || i<current ? '✓' : String(i+1);
      return `<li class="${cls}"><i>${mark}</i><span>${l}</span></li>`; }).join('')}</ol>`;
  }
  function bookingTimeline(b, sm){ if (!b) return ''; const i = bookingStepIndex(b.status); return i===undefined ? '' : stepsHtml(BOOKING_STEPS, i, b.status==='completed', sm); }
  function parcelTimeline(p, sm){ if (!p) return ''; const i = parcelStepIndex(p.status); return i===undefined ? '' : stepsHtml(PARCEL_STEPS, i, p.status==='delivered', sm); }
  /* CAPTAIN CARD (Uber/Careem pattern): after a driver is assigned, the passenger's
     booking card shows a proper driver card — photo (or initials avatar), name,
     ★ rating, vehicle + plate, and big call / WhatsApp buttons. Contact buttons
     appear only while the trip is live (assigned/accepted) — the same rule the
     old driver cell used; the card itself also shows on completed bookings. */
  function captainCard(b){
    if (!b || !b.driverId || !['assigned','accepted','completed'].includes(b.status)) return '';
    const drv = driverOf(b); if (!drv) return '';
    const dv = drv.driver || {};
    const avatar = imgSrc(dv.photo) ? `<img class="avatar" src="${imgSrc(dv.photo)}" alt="">` : `<span class="avatar">${esc((drv.name||'؟').trim().charAt(0))}</span>`;
    const contact = ['assigned','accepted'].includes(b.status)
      ? `<div class="cactions">${contactBtns(drv.phone, `مرحباً ${drv.name}، أنا ${b.passengerName} — راكبك في برق لرحلة ${centerName(b.fromId)} ← ${centerName(b.toId)}.`)} </div>` : '';
    return `<div class="captain">${avatar}<div class="cinfo"><div class="cname">${esc(drv.name)} <span class="badge ok">سائقك</span></div>
    <div class="cmeta">${dv.rating?`★ ${dv.rating} (من ${dv.ratingCount||0} تقييم)`:'سائق جديد — لا تقييمات بعد'}${dv.vehicle?` —  ${esc(dv.vehicle.make)} — لوحة ${esc(dv.vehicle.plate)}`:''}</div></div>${contact}</div>`;
  }
  /* Payment handshake block on the PASSENGER's booking card (v23): the fare's
     settlement state for BOTH methods + the «تم الدفع» action while unsettled.
     CliQ keeps its long-standing badge wording; cash gets the parallel wording.
     The fare is settled only when paymentSettled(b) — i.e. the DRIVER approved
     receipt; the passenger's mark alone shows «بانتظار تأكيد السائق». */
  function bookingPayHtml(b){
    if (!b || !b.price_snapshot) return '';
    if (['cancelled','no_show','expired','rejected'].includes(b.status)) return '';
    const settled = paymentSettled(b);
    let badge;
    if (settled) badge = b.paymentMethod==='cliq'
      ? `<span class="badge ok">CliQ: أكد السائق الاستلام ✔</span>`
      : `<span class="badge ok">الدفع: أكد السائق الاستلام ✔</span>`;
    else if (b.paymentPassengerMarkedAt) badge = `<span class="badge warn">${b.paymentMethod==='cliq'?'CliQ: ':''}بانتظار تأكيد السائق</span>`;
    else badge = `<span class="badge warn">الدفع (${b.paymentMethod==='cliq'?'CliQ':'نقداً'}): لم تُسوَّ بعد</span>`;
    const canMark = ['assigned','accepted','completed'].includes(b.status) && !settled && !b.paymentPassengerMarkedAt;
    return `<p style="margin:8px 0 0">${badge}${canMark?` <button class="btn-sm btn-ok" onclick="A.markBookingPaid('${b.id}')">✔ تم الدفع</button> <span class="muted">اضغط بعد دفعك للسائق — يُسوّى الدفع عند موافقة السائق على الاستلام</span>`:''}</p>`;
  }
  /* One incoming-request row for the driver console — shared by the «فورية / قريبة»
     list and the « طلبات الحجز المسبق القادمة» section (Part 1).
     v41 (Stage 9 — owner ruling 2026-12-06 #3, adopting PRD §5.6;
     SUPERSEDES the pre-v41 comment that documented the old
     always-visible rule): the passenger's contact data is HIDDEN from
     the driver until he accepts the request — pool rows (and a
     designated driver's awaiting_driver rows) render a masked
     passenger cell, and the server enforces the same rule through
     the bookings_pool view (no contact columns at all). After
     acceptance the row is the driver's own party row and name, phone
     and the call/WhatsApp buttons appear, as before. */
  function driverIncomingRow(b, u){
    const masked = (!b.driverId && b.status==='pending_dispatch') || b.status==='awaiting_driver';
    const passengerCell = masked
      ? `راكب برق<br><span class="muted">تظهر بيانات التواصل بعد قبول الطلب</span>`
      : `${esc(b.passengerName)}<br><span class="muted">${esc(b.passengerPhone)}</span>`;
    return `<tr><td data-label="المسار">${esc(centerName(b.fromId))} ← ${esc(centerName(b.toId))}${b.immediate?'<br><span class="badge warn"> طلب فوري (الآن)</span>':''}${b.status==='pending_dispatch'&&b.dispatchHintDriverId===u.id?'<br><span class="badge ok"> الأفضل تطابقاً لك</span>':''}${b.status==='awaiting_driver'?'<br><span class="badge warn">بانتظار موافقتك على الحجز</span>':''}</td><td data-label="الراكب">${passengerCell}</td>
    <td data-label="الاستلام الدقيق">${pickupLabel(b)}</td><td data-label="الموعد">${fmtDT(b.datetime)}</td><td data-label="مقاعد">${seatNumbersLabel(b) || b.seats}</td><td data-label="الأجرة"><span class="fare-big">${b.price_snapshot.total} د.أ</span><br><span class="muted">${b.paymentMethod==='cliq'?'CliQ — إلى اسم CliQ الخاص بك':'نقداً من الراكب'}</span><br>${statusTracksHtml(b)}</td>
    <td class="row" data-label="إجراء">${(b.status==='pending_dispatch'||b.status==='assigned')?`<span class="req-actions"><button class="btn-ok" onclick="A.driverAccept('${b.id}')">✔ قبول الطلب</button><button class="btn-bad" onclick="A.driverReject('${b.id}')">✖ رفض</button></span>`:''}
    ${b.status==='awaiting_driver'&&b.driverId===u.id?`<span class="req-actions"><button class="btn-ok" onclick="A.approveTripBooking('${b.id}')">✔ موافقة على الحجز</button><button class="btn-bad" onclick="A.declineTripBooking('${b.id}')">✖ رفض الحجز</button></span>`:''}
    ${['accepted','boarded'].includes(b.status)&&b.driverId===u.id?bookingTimeline(b, true):''}
    ${b.driverId===u.id&&b.status==='accepted'?`<button class="btn-sm btn-ok" onclick="A.markBoarded('${b.id}')">✔ تأكيد صعود الراكب</button>`:''}
    ${b.driverId===u.id&&b.status==='accepted'?(ui.manualBoardFor===b.id?`<span class="row"><input id="mb-reason-${b.id}" placeholder="سبب تعذر المسح (إلزامي) — طابق الاسم ورقم تلفون ${esc(b.passengerPhone||'')}" size="30"><button class="btn-sm btn-accent" onclick="A.manualBoardConfirm('${b.id}')">تأكيد صعود يدوي</button><button class="btn-sm btn-ghost" onclick="A.manualBoardArm(null)">تراجع</button></span>`:`<button class="btn-sm btn-ghost" onclick="A.manualBoardArm('${b.id}')">تعذر المسح؟ تأكيد يدوي</button>`):''}
    ${b.driverId===u.id&&b.status==='boarded'?'<span class="badge ok">صعد الراكب ✔</span>':''}
    ${['accepted','boarded'].includes(b.status)?`<button class="btn-sm btn-cyan" onclick="A.completeBooking('${b.id}')">${b.isPrivate?'إكمال الرحلة':'إكمال الرحلة + عمولة'}</button>`:''}
    ${b.driverId===u.id&&b.status==='accepted'?(ui.verifyArm===b.id?`<span class="row"><span>تسجيل «لم يحضر»؟</span><button class="btn-sm btn-bad" onclick="A.markNoShow('${b.id}')">تأكيد — لم يحضر</button><button class="btn-sm btn-ghost" onclick="A.verifyArm(null)">تراجع</button></span>`:`<button class="btn-sm btn-bad" onclick="A.verifyArm('${b.id}')"> لم يحضر</button>`):''}
    ${b.driverId===u.id&&(b.status==='accepted'||b.status==='assigned')?`<button class="btn-sm" onclick="A.openTrack('${b.id}')"> خريطة الرحلة</button>`:''}
    ${b.driverId===u.id&&(b.status==='accepted'||b.status==='assigned')?contactBtns(b.passengerPhone, `مرحباً ${b.passengerName}، أنا ${u.name} سائقك في برق — رحلتك ${centerName(b.fromId)} ← ${centerName(b.toId)} مؤكدة وأنا في الطريق إليك.`):''}
    ${b.status==='accepted'&&b.price_snapshot?(paymentSettled(b)?`<span class="badge ok">${b.paymentMethod==='cliq'?'CliQ':'الدفع'}: أكدتَ الاستلام ✔</span>`:`<button class="btn-sm btn-ok" onclick="A.confirmPaymentReceived('${b.id}')">موافق — استلمت الدفع</button> <span class="muted">${b.paymentPassengerMarkedAt?'الراكب أكّد أنه دفع — وافق فقط إن وصلك المبلغ فعلاً':'لم يؤكد الراكب الدفع بعد — وافق فقط إن وصلك المبلغ فعلاً'}</span>`):''}
    ${sosBtns(b)}</td></tr>`;
  }
  function tierLabel(t){ return ({base:'أساسي (حتى 7 كم — +0)',sub:'فرعي (حتى 15 كم — +1)',outer:'خارجي (حتى 30 كم — +2)',custom:'تقديري (أكثر من 30 كم — عرض سعر من الإدارة)'}[t]||'—'); }
  function zoneTier(z){ if(!z) return null; const c=P.zoneCharge(z, S()); return c.source==='distance' ? c.tier : (z.type==='subzone'?'sub':z.type==='outside'?'outer':'base'); }
  function subDaysLeft(sub){ if(!sub) return null; return Math.ceil((new Date(sub.end)-new Date())/86400000); }
  /* v41 (Stage 9 — owner rule 2026-12-06): the passenger-seat cap is
     the admin-editable settings.max_passenger_seats (4 until the owner
     changes it), read through S() like every other knob; the server
     enforces the same value in publish_trip / request_booking /
     book_trip_seats and in the vehicles capacity guard. */
  function seatCap(){ const c = Number(S().maxPassengerSeats); return (isFinite(c) && c >= 1) ? Math.floor(c) : 4; }
  /* v41 (Stage 9, PRD §10.2): a 'trial' period is an admin-granted free
     month — a WORKING period, exactly like 'active' (the server's
     driver_can_work accepts both). suspended/cancelled/expired are not. */
  function subActive(sub){ return !!sub && subDaysLeft(sub) >= 0 && (sub.status==='active' || sub.status==='trial'); }

  /* ---------- Smart Dispatch integration ---------- */
  function dispatchPool() {
    return state.users.filter(u=>u.driver).map(u=>{
      const myTrips = state.trips.filter(t=>t.driverId===u.id && t.status==='open');
      return { id:u.id, name:u.name, suspended:u.status==='suspended', verification:u.driver.verification, subscriptionActive:subActive(u.driver.subscription),
        accepting:u.driver.accepting, baseCenterId:u.driver.baseCenterId, zonesServed:u.driver.zonesServed||[], localitiesServed:u.driver.localitiesServed||[],
        routes: myTrips.map(t=>({fromId:t.fromId,toId:t.toId})),
        availableSeats: myTrips.length ? Math.max(...myTrips.map(t=>t.availableSeats)) : 4,
        nextTripTime: myTrips.length ? myTrips.map(t=>t.datetime).sort()[0] : null, rating:u.driver.rating };
    });
  }
  /* OPEN dispatch model: a pending_dispatch booking is NOT pre-assigned to anyone.
     It stays driverId=null and is VISIBLE to every eligible driver (approved +
     active subscription + accepting + enough seats + not in triedDriverIds).
     The dispatch score is kept only as a sort/highlight hint (dispatchScore /
     dispatchReasons / dispatchHintDriverId = currently best-matching driver).
     The FIRST driver to accept wins; rejecting only excludes the rejecter. */
  function dispatchRequest(booking) {
    // v17: path-based bookings also carry their pickup locality path key, so a
    // driver who picked that locality in «إعدادات عملي» gets the same +20 match
    // bonus a zone pick gives (see dispatch.js scoreDriver). Hard eligibility
    // is unchanged — locality/zone picks are scoring signals, not gates.
    const p = booking.pickupPath;
    return { fromId:booking.fromId, toId:booking.toId, datetime:booking.datetime, seats:booking.seats, pickupZoneId:booking.pickupZoneId,
      pickupPathKey: p ? (p.key || geoPathKey(p.gov, p.liwa, p.area, p.locality)) : null };
  }
  function runDispatch(booking) {
    const ranked = D.rankDrivers(dispatchPool(), dispatchRequest(booking), booking.triedDriverIds||[]);
    booking.driverId = null;
    if (ranked.length) { booking.status='pending_dispatch'; booking.dispatchScore = ranked[0].score; booking.dispatchReasons = ranked[0].reasons; booking.dispatchHintDriverId = ranked[0].driver.id; }
    else { booking.status='no_driver'; booking.dispatchScore = null; booking.dispatchReasons = null; booking.dispatchHintDriverId = null; }
    return booking;
  }
  /* Can this driver currently see (and act on) this booking as an open request? */
  function driverSeesRequest(u, booking) {
    if (!u || u.status==='suspended') return false; // suspended drivers receive NO new requests
    if (!u.driver || u.driver.verification!=='approved') return false;
    if (!booking || booking.status!=='pending_dispatch' || booking.driverId) return false;
    if ((booking.triedDriverIds||[]).includes(u.id)) return false;
    const entry = dispatchPool().find(p=>p.id===u.id);
    return D.scoreDriver(entry, dispatchRequest(booking)).eligible;
  }
  /* v32 (audit C3/C4/F3): the commission is PER PASSENGER SEAT for bookings
     (count = booking seats — the pre-v32 code always charged for ONE, so a
     4-seat booking leaked 75% of the platform's commission) and exactly ONE
     row may ever exist per (kind, refId): the guard below makes accrual
     idempotent, so no completion path — including any complete→cancel→
     complete sequence that remains legal — can double-accrue. Points were
     already refId-guarded (awardPoints); commissions now are too. */
  function addCommission(kind, refId, driverId, count) {
    const existing = state.commissions.find(c=>c.kind===kind && c.refId===refId);
    if (existing) return existing.amount; // already accrued for this ref — never twice
    const n = kind==='parcel' ? 1 : Math.max(1, parseInt(count, 10) || 1);
    const amount = P.commissionFor(kind==='parcel'?'parcel':'passenger', n, S());
    state.commissions.unshift({ id:uid('commission'), kind, refId, driverId, amount, collection:S().commissionCollection, at:nowISO() });
    return amount;
  }
  /* Return a booking's seats to its published trip (shared by cancelBooking
     and adminCancelBooking — v32: the admin path previously skipped this,
     leaking seats: trips stayed 'full' with phantom bookings, audit C2). */
  function releaseTripSeats(b){
    if (!b || !b.tripId) return;
    const t = state.trips.find(x=>x.id===b.tripId); if (!t) return;
    t.bookedSeats = Math.max(0, (t.bookedSeats||0) - (b.seats||0));
    t.availableSeats = Math.min(t.vehicleCapacity, (t.availableSeats||0) + (b.seats||0));
    if (t.status==='full') t.status='open';
  }
  function addPayment(kind, refId, amount, method, status, direction) {
    state.payments.unshift({ id:uid('payment'), kind, refId, amount, method, status,
      direction: direction || ((kind==='subscription'||kind==='dues') ? 'driver_to_platform' : 'passenger_to_driver'), at:nowISO() });
  }

  /* ---------- Form-state preservation (bugfix: price preview must never lose typed values) ----------
     render() rebuilds the whole view from scratch, so the booking/parcel forms keep
     their current values in ui.bookForm / ui.parcelForm. Every field change captures
     the live DOM values; preview captures first, then re-renders with them restored.
     The price shown by preview is ADVISORY ONLY — submit handlers always recompute
     the final price from the actual submitted form values. */
  function baseZoneIdOf(centerId){ const z=state.zones.find(z=>z.centerId===centerId && z.type==='base' && z.active); return z?z.id:baseZoneId(centerId); }
  function defaultBookForm(){
    const v = { fromId:'mafraq', toId:'amman', pickupZoneId:baseZoneIdOf('mafraq'), dropoffZoneId:baseZoneIdOf('amman'),
             pickupType:'center', pickupAddress:'', when:'later', datetime:defaultDepartureDT(), seats:1, paymentMethod:'cash',
             // v17 cascade state (محافظة/لواء/منطقة/حي لكل طرف) + resolved path keys
             pickupGov:'', pickupLiwa:'', pickupArea:'', pickupLocality:'',
             deliveryGov:'', deliveryLiwa:'', deliveryArea:'', deliveryLocality:'',
             pickupPathKey:null, deliveryPathKey:null,
             // v46 (Stage 14): the GPS-classified point per endpoint —
             // set ONLY by an untouched GPS classification confirmed
             // in the location sheet; any manual cascade change
             // clears them (the point must describe the FINAL path).
             pickupLat:null, pickupLng:null, deliveryLat:null, deliveryLng:null }; // v26: no map pin in booking — pricing is the pickup locality's division distance
    if (geoOn()){ cascadePreselect(v, 'pickup', v.fromId); cascadePreselect(v, 'delivery', v.toId); }
    return v;
  }
  function bookFormValues(){ if(!ui.bookForm) ui.bookForm=defaultBookForm(); return ui.bookForm; }
  function captureBookForm(){
    const cur = bookFormValues();
    const map = { 'bk-from':'fromId', 'bk-to':'toId', 'bk-pzone':'pickupZoneId', 'bk-dzone':'dropoffZoneId',
                  'bk-addr':'pickupAddress', 'bk-dt':'datetime', 'bk-seats':'seats', 'bk-pay':'paymentMethod',
                  'bk-gov-p':'pickupGov', 'bk-liwa-p':'pickupLiwa', 'bk-area-p':'pickupArea', 'bk-loc-p':'pickupLocality',
                  'bk-gov-d':'deliveryGov', 'bk-liwa-d':'deliveryLiwa', 'bk-area-d':'deliveryArea', 'bk-loc-d':'deliveryLocality' };
    Object.keys(map).forEach(id=>{ const el=document.getElementById(id); if(el) cur[map[id]]=el.value; });
    return cur;
  }
  function defaultParcelForm(){
    const v = { fromId:'mafraq', toId:'amman', pickupZoneId:baseZoneIdOf('mafraq'), deliveryZoneId:baseZoneIdOf('amman'),
             size:'small', weightKg:2, description:'', category:'طرد عام', photoName:'', photoData:'', ack:false,
             recipientName:'', recipientPhone:'',
             pickupGov:'', pickupLiwa:'', pickupArea:'', pickupLocality:'',
             deliveryGov:'', deliveryLiwa:'', deliveryArea:'', deliveryLocality:'',
             pickupPathKey:null, deliveryPathKey:null }; // v26: no map pins in the parcel form either — cascade + address text only
    if (geoOn()){ cascadePreselect(v, 'pickup', v.fromId); cascadePreselect(v, 'delivery', v.toId); }
    return v;
  }
  function parcelFormValues(){ if(!ui.parcelForm) ui.parcelForm=defaultParcelForm(); return ui.parcelForm; }
  function captureParcelForm(){
    const cur = parcelFormValues();
    const map = { 'pc-from':'fromId', 'pc-to':'toId', 'pc-pzone':'pickupZoneId', 'pc-dzone':'deliveryZoneId',
                  'pc-size':'size', 'pc-weight':'weightKg', 'pc-desc':'description', 'pc-category':'category',
                  'pc-rname':'recipientName', 'pc-rphone':'recipientPhone',
                  'pc-gov-p':'pickupGov', 'pc-liwa-p':'pickupLiwa', 'pc-area-p':'pickupArea', 'pc-loc-p':'pickupLocality',
                  'pc-gov-d':'deliveryGov', 'pc-liwa-d':'deliveryLiwa', 'pc-area-d':'deliveryArea', 'pc-loc-d':'deliveryLocality' };
    Object.keys(map).forEach(id=>{ const el=document.getElementById(id); if(el) cur[map[id]]=el.value; });
    const ack = document.getElementById('pc-ack'); if (ack) cur.ack = !!ack.checked; // prohibited-items acknowledgment survives re-renders too
    return cur;
  }
  /* After a center changes, its zone list must be re-filtered to that center; a zone
     that belongs to another center falls back to the new center's BASE zone. */
  function fixZoneForCenter(cur, zoneKey, centerId){
    const z = zoneById(cur[zoneKey]);
    if (!z || z.centerId!==centerId) cur[zoneKey]=baseZoneIdOf(centerId);
  }

  /* ---------- Booking pricing (v26: division distance is THE method) ----------
     The map is for trip TRACKING only (owner's v26 order): booking pricing
     never measures anything. A complete cascade path prices from the pickup
     LOCALITY's distance (geo_localities.distance_km — an admin override in
     the table, else the seeded تقديرية estimate) through the same tier
     engine; the legacy zone objects are the fallback for path-less
     submissions. The summary gains ONE detail line naming the distance source. */
  function priceForBooking(values, route, pz, dz){
    let zone = pz, dzone = dz, usedPathKm = null;
    // v17/v34: a complete cascade path prices from the LOCALITY's distance
    // (geo_localities table, else the seeded تقديرية estimate) through
    // the same tier engine — the legacy zone objects are only the fallback.
    if (values && values.pickupPathKey){ zone = localityZone(values.pickupPathKey); usedPathKm = zone ? zone.distanceKm : null; }
    if (values && values.deliveryPathKey){ dzone = localityZone(values.deliveryPathKey); }
    const price = P.computeTripPrice({ fromId:route.fromId, toId:route.toId, seats:route.seats,
      pickupZone:zone, dropoffZone:dzone, settings:S() });
    if (Array.isArray(price.breakdown)){
      if (usedPathKm!=null){
        price.breakdown = price.breakdown.concat([`المسافة من المركز: ${usedPathKm} كم — حسب التقسيم الإداري`]);
      } else if (mapsOn() && pz && pz.distanceKm!=null){
        price.breakdown = price.breakdown.concat([`المسافة من المركز: ${pz.distanceKm} كم — حسب بيانات المنطقة`]);
      }
    }
    return price;
  }
  /* Inverse of govNameForCenter for the v26 location sheet: the BARQ centre a
     chosen cascade node belongs to. لواء الرمثا (inside محافظة إربد) maps to
     the Ramtha centre; every other node maps by its governorate. */
  function centerIdForPath(d){
    if (!d) return null;
    if (d.liwa==='لواء الرمثا') return 'ramtha';
    const byGov = (window.BARQ_GEO && window.BARQ_GEO.centreByGov) || {};
    const c = d.gov ? byGov[d.gov] : null;
    return c ? c.id : null;
  }

  /* ---------- Auth ---------- */
  const LOGIN_ERROR_MSG = 'بيانات الدخول غير صحيحة — تحقق من البريد الإلكتروني أو رقم الهاتف وكلمة المرور وحاول مجدداً';
  /* Post-login landing: always the role's home/default tab — never whatever tab a
     previous session (or an earlier login in this page) happened to leave open. */
  function landOnDefaultTab(u){
    ui.loginError = null;
    if (u.role==='admin'||u.role==='staff'){ ui.mode='admin'; ui.adminTab='dashboard'; }
    else if (u.driver && u.driver.verification==='approved'){ ui.mode='driver'; ui.tab='driver'; }
    else { ui.mode='passenger'; ui.tab='home'; }
  }
  /* v33 (Stage 1): the blob user an Auth identity maps to — by the stamped
     authId first (the durable link), else by email (first sign-in of a
     dashboard-created account), else null (the caller creates the record). */
  /* v38 (Stage 6): resolve the signed-in Auth user to his in-memory
     record. Order: the profiles map (Auth uid -> app_user_id, loaded
     with the identity tables), then an authId stamped this session,
     then the email. The record itself was built by the identity
     overlay from the tables — there is no other user store. */
  function userForAuth(sess){
    if (!sess || !sess.user) return null;
    const prof = (REF.identity && REF.identity.byAuthId) ? REF.identity.byAuthId[sess.user.id] : null;
    if (prof && prof.app_user_id){ const u = state.users.find(x => x.id === prof.app_user_id); if (u) return u; }
    const byAuth = state.users.find(u => u.authId && u.authId === sess.user.id);
    if (byAuth) return byAuth;
    const em = String(sess.user.email || '').trim().toLowerCase();
    if (!em) return null;
    return state.users.find(u => u.email && u.email.trim().toLowerCase() === em) || null;
  }
  /* A signed-in Auth identity with no table rows yet (a fresh
     registration, or an account the admin created in the Supabase
     dashboard only) gains its profiles + users rows via the Stage 6
     blob-free ensure_my_identity_row RPC, then the identity load
     repeats so the overlay builds his record. Returns the record, or
     null when the server could not create/load it. */
  async function ensureServerIdentity(sess){
    const md = (sess.user && sess.user.user_metadata) || {};
    const appId = uid('user');
    try {
      await sbRest('POST', 'rpc/ensure_my_identity_row', { p_app_user_id: appId, p_name: String(md.name || ''), p_phone: String(md.phone || '') });
    } catch(e){ /* the reload below decides */ }
    REF.identity._promise = null;
    await loadIdentityData();
    return userForAuth(sess) || state.users.find(u => u.id === appId) || null;
  }
  window.A = {
    /* v38 (Stage 6): the boot-error card's retry — refresh the Auth
       session if needed and reload every table. */
    retryBoot(){ ui.bootError = false; render(); bootSync(); },
    /* v33 (Stage 1): sign-in is decided by SUPABASE AUTH alone. The
       identifier may be the email OR the phone number (a phone sign-in
       runs server-side through the phone-login function, which returns
       the Auth session). One generic error for unknown
       identifier and wrong password alike — no account enumeration. The
       error is INLINE on the form (alert() does not surface in the
       PWA/webview): stored in ui.loginError, painted into #login-error
       without a re-render (so what the user typed survives), and cleared
       on edit or successful login.
       On success the client loads EVERY table (loadAllTables — the
       shell's data is the tables, there is no local world to re-base),
       resolves the account's record, and only then opens the shell. */
    async login(ev){ ev.preventDefault(); const f=ev.target;
      const ident = String(f.identifier.value || '').trim();
      const pw = f.password.value;
      const fail = () => {
        ui.loginError = LOGIN_ERROR_MSG;
        const e = document.getElementById('login-error');
        if (e){ e.textContent = LOGIN_ERROR_MSG; e.style.display=''; } else render();
      };
      try {
        let sess;
        if (!/@/.test(ident)) { sess = await phoneLogin(ident, pw); }
        else { sess = await authSignIn(ident, pw); }
        storeAuthSession(sess);
        /* v38 (Stage 6): the shell's data IS the tables — load them all
           before opening the shell; if the core stores fail, the
           boot-error card explains (no stale local world to open). */
        await loadAllTables();
        if (!REF.identity.loaded){ render(); return; }
        let u = userForAuth(sess);
        if (!u) u = await ensureServerIdentity(sess); // Auth-only account: create his table rows now
        if (!u) { alert('تم تسجيل الدخول لكن تعذّر تحميل بيانات حسابك من الخادم — حاول مجدداً.'); render(); return; }
        if (u.authId !== sess.user.id) u.authId = sess.user.id; // session link (the tables join on profiles.app_user_id)
        session = { userId:u.id }; localStorage.setItem(SES, JSON.stringify(session));
        landOnDefaultTab(u); navSeed(); render();
      } catch(e){
        /* v38 (Stage 6): Auth is the only sign-in authority and there is
           no local password comparison anywhere — a rejected Auth
           sign-in is a failed sign-in, full stop. */
        fail();
      }
    },
    /* Typing in either login field dismisses the inline error. */
    loginFieldEdit(){
      if (!ui.loginError) return;
      ui.loginError = null;
      const e = document.getElementById('login-error');
      if (e){ e.textContent=''; e.style.display='none'; }
    },
    /* v48 (Stage 16): auth-card presentation helpers — tab switching and
       password visibility. They touch ONLY ui/DOM state; the four auth
       actions (login / register / forgotPassword / resetPassword) are
       byte-identical to v47. */
    setAuthTab(t){ ui.authTab = (t === 'register') ? 'register' : 'login'; render(); },
    startWelcome(tab){ ui.welcome=false; ui.splash=false; ui.authTab = tab==='register'?'register':'login'; render(); },
    manualBoardArm(id){ ui.manualBoardFor=id; render(); },
    manualBoardConfirm(id){ const u=me(); const b=state.bookings.find(x=>x.id===id);
      const el=document.getElementById('mb-reason-'+id); const reason=el?String(el.value||'').trim():'';
      if(!reason){ alert('اذكر سبب تعذر المسح أولاً'); return; }
      if(!b||!u||b.driverId!==u.id||b.status!=='accepted') return;
      audit(u.name, `تأكيد صعود يدوي عند تعذر المسح — حجز ${id} — الراكب ${b.passengerName} — السبب: ${reason}`);
      ui.manualBoardFor=null; A.markBoarded(id); },
    republishTrip(tripId){ const t=state.trips.find(x=>x.id===tripId); if(!t) return;
      ui.tab='mytrips'; render();
      setTimeout(()=>{ const f=document.querySelector('form[onsubmit*="publishTrip"]'); if(!f) return;
        if(f.fromId) f.fromId.value=t.fromId; if(f.toId) f.toId.value=t.toId;
        if(f.seats) f.seats.value=Math.min(seatCap(),(t.bookedSeats||0)+(t.availableSeats||0)||1);
        if(f.parcelLimit) f.parcelLimit.value=String(t.parcelLimit==null?(t.acceptsParcels?4:0):t.parcelLimit);
        f.scrollIntoView({behavior:'smooth'}); },50); },
    printReport(){ if(typeof window!=='undefined' && window.print) window.print(); },
    togglePw(btn){ const wrap = btn && btn.closest ? btn.closest('.pw-wrap') : null;
      const inp = wrap ? wrap.querySelector('input') : null; if (!inp) return;
      const show = inp.type === 'password'; inp.type = show ? 'text' : 'password';
      btn.textContent = show ? 'إخفاء' : 'إظهار';
      btn.setAttribute('aria-label', show ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'); },
    /* v33 (Stage 1): «نسيت كلمة المرور؟» — asks Supabase Auth to email a
       recovery link (POST /auth/v1/recover). The reset itself lands on
       Supabase's hosted recovery flow (the email link opens the project's
       hosted page, where the user sets a new password) — the app only
       confirms that the request was sent. Auth answers identically for
       unknown emails, so the note never reveals whether an account
       exists. */
    forgotPassword(ev){ if (ev) ev.preventDefault(); ui.resetOpen = true; ui.resetMsg = null; render(); },
    closeReset(){ ui.resetOpen = false; ui.resetMsg = null; render(); },
    async resetPassword(ev){ ev.preventDefault(); const f=ev.target;
      const email = String(f.email.value || '').trim();
      try { await authRecover(email); ui.resetMsg = 'تم إرسال رابط إعادة تعيين كلمة المرور إلى بريدك الإلكتروني — افتح الرابط من الرسالة لتعيين كلمة مرور جديدة.'; }
      catch(e){ ui.resetMsg = 'تعذّر إرسال رابط إعادة التعيين — تحقق من الاتصال وحاول مجدداً.'; }
      render();
    },
    /* v33 (Stage 1): registration creates the SUPABASE AUTH account first
       (name + phone ride in the Auth user metadata); only with an Auth
       session in hand does the app re-base on the remote blob and create
       (or link) the in-blob user record, stamped with the Auth user id as
       `authId`. The blob record carries NO password any more.
       If the project still requires email confirmation, signup returns no
       session: the user is told to confirm via the email link and sign in
       (his blob record is then created at first sign-in). The closed-test
       runbook sets confirmations OFF, so the normal path is immediate. */
    async register(ev){ ev.preventDefault(); const f=ev.target;
      const name = f.name.value.trim(), phone = f.phone.value.trim(), email = f.email.value.trim(), pw = f.password.value;
      /* v38: no local duplicate pre-check (the pre-login in-memory state is empty by design) — Supabase Auth is the duplicate authority; its error surfaces in the catch below. */
      let res;
      try { res = await authSignUp(email, pw, { name, phone }); }
      catch(e){ alert('تعذّر إنشاء الحساب — تحقق من البريد وكلمة المرور وحاول مجدداً'); return; }
      if (!res.session) {
        alert('تم إنشاء الحساب. إذا وصلتك رسالة تأكيد البريد الإلكتروني، فعّله منها ثم سجّل الدخول.');
        render(); return;
      }
      storeAuthSession(res.session);
      /* v38 (Stage 6): load the tables, then create the new account's
         identity rows server-side (the blob-free ensure RPC) so the
         welcome award below lands in points_log on the first try. */
      await loadAllTables();
      if (!REF.identity.loaded){ render(); return; } // boot-error card explains
      let u = userForAuth(res.session);
      const isNew = !u;
      if (!u) u = await ensureServerIdentity(res.session);
      if (!u) { alert('تم إنشاء الحساب لكن تعذّر تحميل بياناته — سجّل الدخول للمتابعة.'); render(); return; }
      if (u.authId !== res.session.user.id) u.authId = res.session.user.id;
      session={userId:u.id}; localStorage.setItem(SES, JSON.stringify(session));
      if (isNew) {
        // Loyalty (v23): the welcome award happens ONLY here — the register flow.
        // Seed/demo/pre-existing accounts never receive it retroactively.
        const wp = Number(S().welcomePoints)||0;
        if (wp>0) awardPoints(u.id, wp, 'نقاط ترحيبية', null);
        audit(u.name,'تسجيل حساب جديد'+(wp>0?` — نقاط ترحيبية +${wp}`:''));
      }
      landOnDefaultTab(u); navSeed(); render();
    },
    logout(){ stopLocationWatch();
      /* v33/v38: sign out of Supabase Auth too (best-effort remote call)
         and clear the stored Auth session — a logged-out client loads
         nothing (every loader guards on the Auth session). */
      authSignOutRemote(); storeAuthSession(null);
      ui.bootError = false;
      session=null; localStorage.removeItem(SES);
      // v25 history: logout clears the view stack and flags it reset — the
      // browser entry is replaced with a login marker and popstate is inert
      // until the next login seeds a fresh stack.
      navStack = []; navReset = true;
      const H = navHistory(); if (H && H.replaceState){ try { H.replaceState({ barq:'login' }, ''); } catch(e){} }
      render(); },
    /* Favourite addresses (v24): saved per user in the synced state
       (user.favorites: [{id, label, address}]), managed from «القائمة» →
       «العناوين المفضلة». «استخدام كعنوان استلام» prefills the booking
       form's pickup-address TEXT field only — cascade/pin are untouched. */
    addFavorite(ev){ ev.preventDefault(); const f=ev.target, u=me(); if(!u) return;
      const label=f.label.value.trim(), address=f.address.value.trim();
      if (!label || !address){ alert('أدخل اسم العنوان ونص العنوان'); return; }
      if (!Array.isArray(u.favorites)) u.favorites=[];
      if (u.favorites.length>=FAVORITES_MAX){ alert(`وصلت للحد الأقصى (${FAVORITES_MAX} عناوين مفضلة)`); return; }
      u.favorites.push({ id:uid('fav'), label, address });
      idPatchUserFields(u.id, { favorites: u.favorites }); // v35: dual-write
      audit(u.name, `إضافة عنوان مفضل «${label}»`); render(); },
    deleteFavorite(id){ const u=me(); if(!u || !Array.isArray(u.favorites)) return;
      const i=u.favorites.findIndex(x=>x.id===id); if (i<0) return;
      const gone=u.favorites.splice(i,1)[0];
      idPatchUserFields(u.id, { favorites: u.favorites }); // v35: dual-write
      audit(u.name, `حذف عنوان مفضل «${gone.label}»`); render(); },
    useFavorite(id){ const u=me(); if(!u) return;
      const fav=(u.favorites||[]).find(x=>x.id===id); if(!fav) return;
      const v=bookFormValues(); v.pickupAddress=fav.address; ui.bookPrice=null;
      ui.tab = ui.mode==='driver' ? 'book' : 'home'; render();
      const el=document.getElementById('bk-addr'); if (el && el.focus) el.focus(); if (el && el.scrollIntoView) el.scrollIntoView(); },
    /* ---------- Profile screen actions (v25) ----------
       Row editors follow the app's inline-dialog pattern (open → input under
       the row → confirm reads the input, validates, applies). Validation:
       name non-empty; email well-formed AND not another account's; phone
       normalises (P.waNumber) to 9–15 digits AND not another account's;
       dob is a date-input value ('' clears back to «غير مضاف»); gender is
       ذكر/أنثى or ''. Any failure alerts and changes NOTHING. */
    profileEdit(field){ if (!me()) return; ui.profileEdit = field; render(); },
    profileCancelEdit(){ ui.profileEdit = null; render(); },
    profileSaveField(field){ const u=me(); if(!u) return;
      const el = document.getElementById('pf-'+field);
      const v = el ? String(el.value).trim() : '';
      if (field==='name'){ if (!v){ alert('أدخل الاسم الكامل'); return; } u.name = v; }
      else if (field==='email'){
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)){ alert('أدخل بريداً إلكترونياً صحيحاً'); return; }
        if (state.users.some(x=>x.id!==u.id && String(x.email||'').toLowerCase()===v.toLowerCase())){ alert('هذا البريد مسجل لحساب آخر'); return; }
        u.email = v; }
      else if (field==='phone'){
        const norm = P.waNumber(v);
        if (!v || !/^[0-9]{9,15}$/.test(norm)){ alert('أدخل رقم هاتف صحيحاً'); return; }
        if (state.users.some(x=>x.id!==u.id && x.phone && P.waNumber(x.phone)===norm)){ alert('هذا الرقم مسجل لحساب آخر'); return; }
        u.phone = v; }
      else if (field==='dob'){ u.dob = v; }
      else if (field==='gender'){ if (v && v!=='ذكر' && v!=='أنثى'){ alert('اختر الجنس من القائمة'); return; } u.gender = v; }
      else return;
      /* v35 (Stage 3): dual-write the whitelisted fields to the users
         table. Email is NOT dual-written — the trigger makes it
         admin-only (the Auth email is the identity; changing it needs
         the Auth flow) — so an email edit keeps its blob mirror only. */
      if (field!=='email') idPatchUserFields(u.id, { [field]: field==='dob' ? (v || null) : v });
      ui.profileEdit = null;
      audit(u.name, `تعديل المعلومات الشخصية (${field}) من شاشة الملف الشخصي`);
      render(); },
    /* Profile photo (v25): same storage pattern as the driver photo — an
       image data URL validated for type and size — but on the USER record
       (u.photo) and capped at ~200KB; the file input downscales to 256px on
       a canvas first (readImageFile's maxDim), so real photos land small.
       v35 (Stage 3): the photo is uploaded to the private barq-identity
       Storage bucket; the blob stores only the 'storage:' marker and the
       users table stores the object path (photo_path). Base64 in the blob
       is the same value the identity overlay rebuilds from the table. */
    attachProfilePhoto(url){ const u=me(); if(!u) return false;
      if (!validImageData(url) || String(url).length>PROFILE_PHOTO_MAX_LEN){ alert('تعذّر حفظ الصورة — تأكد أنها صورة (jpg/png) وبحجم صغير (حتى ~200KB تقريباً)'); return false; }
      if (REF.identity && REF.identity.loaded){
        uploadIdentityImage('profile', url).then(path => {
          u.photo = 'storage:barq-identity/' + path;
          idPatchUserFields(u.id, { photo_path: path });
          audit(u.name, 'تحديث الصورة الشخصية'); render();
        }).catch(() => { alert('تعذّر رفع الصورة إلى التخزين — تحقق من الاتصال وحاول مجدداً'); });
        return true;
      }
      u.photo = url; audit(u.name, 'تحديث الصورة الشخصية'); render(); return true; },
    profilePhotoInput(ev){ const file = ev.target && ev.target.files && ev.target.files[0];
      readImageFile(file, (url) => { A.attachProfilePhoto(url); }, 256); },
    /* Opening the notifications tab marks all of the user's notifications read
       (mark-all-read on open) and persists that through the normal save/sync. */
    setTab(t){ ui.tab=t;
      if (t==='notifs'){ const u=me(); let changed=false;
        (state.notifications||[]).forEach(n=>{ if (u && n.userId===u.id && !n.read){ n.read=true; changed=true; } });
        /* v37 (Stage 5): the read state also lands server-side through
           mark_all_notifications_read when the notifications table is
           loaded. The blob mark above already happened, so a failed RPC
           changes nothing locally — and the sticky merge in
           applyNotificationsOverlay never un-reads the blob copy. */
        if (notifsLoaded()) tmCall('mark_all_notifications_read', {}, { ok: ()=>{}, reject: ()=>{}, fallback: ()=>{} });
      }
      render(); },
    /* v37 (Stage 5): mark ONE notification read server-side (the tab-open
       path above uses mark-all). The blob mark happens first and stays
       whatever the RPC does — same sticky-merge reasoning as setTab. */
    markNotifRead(appId){ const u=me(); if (!u) return;
      const n=(state.notifications||[]).find(x=>x.tableAppId===appId || x.id===appId); if(!n || n.userId!==u.id || n.read) return;
      n.read = true; render();
      if (notifsLoaded() && n.tableAppId)
        tmCall('mark_notification_read', { p_notification: n.tableAppId }, { ok: ()=>{}, reject: ()=>{}, fallback: ()=>{} });
    },
    setAdminTab(t){ ui.adminTab=t; render(); },
    /* v49 (Stage 17): admin-dashboard drawer open/close — presentation-only
       (the Stage 16 A.togglePw pattern): toggles the mockup's menu-open
       class + aria attributes on the live shell DOM. No state, no render. */
    dashMenu(open){ const root = document.getElementById('bqdash'); if (!root || !root.classList) return;
      root.classList.toggle('menu-open', !!open);
      if (root.querySelectorAll) root.querySelectorAll('.bq-menu-btn').forEach(b => b.setAttribute('aria-expanded', String(!!open)));
      const dr = root.querySelector ? root.querySelector('.drawer') : null;
      if (dr) dr.setAttribute('aria-hidden', String(!open));
      if (open){ const c = root.querySelector ? root.querySelector('.bq-close-btn') : null; if (c && c.focus) c.focus(); } },
    /* v29: open the dedicated trip-tracking view for one booking (passenger:
       « تتبع الرحلة»; driver: « خريطة الرحلة» — same view, side-aware). */
    openTrack(id){ ui.trackId = id; ui.tab = 'track'; render(); },
    /* v42 (Stage 10, أ1/أ2): board filters + the trip-details screen. */
    boardSet(field, value){ const f = boardFilters(); f[field] = field === 'seats' ? (parseInt(value, 10) || 1) : value; render(); },
    boardReset(){ ui.board = null; render(); },
    openTrip(id){ ui.tripDetailId = id; ui.tab = 'tripdetails'; render(); },
    /* v42 (Stage 10, ب1): open one booking's e-ticket. */
    openTicket(id){ ui.ticketId = id; ui.tab = 'ticket'; render(); },
    async assistantSend(){
      const st = assistantState(); if (st.busy) return;
      const inp = document.getElementById('as-input');
      const text = String((inp && inp.value) || '').trim(); if (!text) return;
      st.msgs.push({ role: 'user', content: text }); st.busy = true; render();
      const fail = msg => { st.msgs.push({ role: 'assistant', content: msg }); st.busy = false; render(); };
      try {
        await authEnsureFresh();
        const r = await fetch(CFG.supabaseUrl + '/functions/v1/barq-assistant', { method: 'POST', headers: sbHeaders(), body: JSON.stringify({ messages: st.msgs.slice(-10) }) });
        const data = await r.json().catch(() => ({}));
        if (r.ok && data.reply) { st.msgs.push({ role: 'assistant', content: String(data.reply) }); st.busy = false; render(); }
        else if (data.error === 'assistant_disabled') fail('المساعد الذكي غير مفعّل بعد — سيتوفر قريباً. حتى ذلك الحين جرّب لوحة الرحلات أو «احجز بالمحادثة».');
        else if (data.error === 'rate_limited') fail('وصلت حد استخدام المساعد لهذا اليوم — جرّب غداً، أو أكمل من لوحة الرحلات مباشرة.');
        else fail('صارت مشكلة مؤقتة عند المساعد. جرّب مرة أخرى بعد لحظات.');
      } catch(e){ fail('تعذر الاتصال بالمساعد. تحقق من الإنترنت وجرّب مجدداً.'); }
    },
    /* v42 (Stage 10, ب2): ticket verification (manual entry path — the
       camera path in scanTicket lands here too, with the decoded text). */
    verifyArm(id){ ui.verifyArm = id; render(); },
    verifyTicket(text){
      const u = me(); if (!u) return;
      if (text == null){ const inp = document.getElementById('vf-code'); text = inp ? inp.value : ''; }
      ui.verifyInput = String(text || '');
      const r = findTicketBooking(u, text);
      ui.verifyArm = null;
      if (!r.booking){ ui.verify = { error: r.error }; render(); return; }
      const b = r.booking;
      /* v57 (Stage 22): for a boardable ticket the SERVER is the
         authority — driver_scan_board re-checks the ticket tag and
         that the caller is THIS booking's driver, boards the
         passenger atomically and returns the confirmed details.
         Other states (assigned / completed) stay view-only, exactly
         as the pre-v57 local verification behaved. */
      if (!['accepted', 'boarded'].includes(b.status)){ ui.verify = { booking: b }; render(); return; }
      if (!tmLoaded()){ connFail(); return; }
      const p = parseTicketPayload(text);
      ui.verify = { scanning: true };
      render();
      tmCall('driver_scan_board', { p_booking: b.tableAppId || b.id, p_check: p && p.check ? p.check : null }, {
        ok: res => {
          b.status = 'boarded';
          ui.verify = { booking: b, server: res, scanned: true };
          audit(u.name, `مسح تذكرة وصعود راكب الحجز ${b.id}`);
          render();
          tmRefresh();
        },
        reject: (e) => {
          const m = String((e && e.message) || '');
          ui.verify = { error: m.includes('not your booking') ? 'هذه التذكرة ليست من حجوزاتك — لا يمكن التحقق منها'
            : m.includes('bad ticket code') ? 'رمز التحقق غير مطابق — التذكرة غير صالحة لهذا الحجز'
            : m.includes('not boardable') ? 'حالة هذا الحجز لا تسمح بتأكيد الصعود — حدّث القائمة وحاول مجدداً'
            : 'تعذّر التحقق من التذكرة — حاول مجدداً' };
          render(); tmRefresh();
        },
        fallback: connFail });
    },
    /* v42 (Stage 10, ب2): camera QR scan — vendored jsQR (Apache-2.0)
       over getUserMedia frames. Fully guarded: no camera, no library
       or a denied permission leaves the manual-entry path untouched
       and says so. The scan loop is session machinery, not state. */
    scanTicket(){
      const slot = document.getElementById('vf-scan');
      const hasCam = typeof navigator !== 'undefined' && navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function';
      if (!hasCam){ alert('المسح بالكاميرا غير متاح على هذا الجهاز — أدخل رمز التذكرة أو رقم الحجز يدوياً'); return; }
      /* v79 (stage 4): jsQR (257KB) loads lazily on first scan only. */
      if (typeof window.jsQR !== 'function'){
        const sc = document.createElement('script'); sc.src = 'js/vendor/jsQR.js';
        sc.onload = () => A.scanTicket();
        sc.onerror = () => alert('تعذّر تحميل مكتبة المسح — أدخل رمز التذكرة أو رقم الحجز يدوياً');
        document.head.appendChild(sc); return;
      }
      if (!slot) return;
      A.stopTicketScan();
      slot.innerHTML = `<video id="vf-video" playsinline style="width:100%;max-width:360px;border-radius:12px;background:#000"></video>
      <p class="row"><button class="btn-sm btn-ghost" data-act="stopTicketScan">إيقاف الكاميرا</button></p>`;
      const video = document.getElementById('vf-video');
      navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then(stream => {
        ui.scanStream = stream; video.srcObject = stream;
        return video.play();
      }).then(() => {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext ? canvas.getContext('2d') : null;
        if (!ctx) return;
        const step = () => {
          if (!ui.scanStream) return; // stopped
          try {
            if (video.readyState === video.HAVE_ENOUGH_DATA && video.videoWidth){
              canvas.width = video.videoWidth; canvas.height = video.videoHeight;
              ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
              const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
              const code = window.jsQR(img.data, img.width, img.height);
              if (code && code.data){ A.stopTicketScan(); A.verifyTicket(code.data); return; }
            }
          } catch (e) { /* one bad frame must not kill the loop */ }
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(step);
        };
        step();
      }).catch(() => { A.stopTicketScan(); alert('تعذّر تشغيل الكاميرا — أدخل رمز التذكرة أو رقم الحجز يدوياً'); });
    },
    stopTicketScan(){
      if (ui.scanStream){ try { ui.scanStream.getTracks().forEach(t => t.stop()); } catch (e) {} ui.scanStream = null; }
      const slot = document.getElementById('vf-scan'); if (slot) slot.innerHTML = '';
    },
    /* v42 (Stage 10, ب2): the driver's «لم يحضر» — driver_mark_no_show
       (Stage 10 s1) flips the booking server-side (seat release,
       passenger notification and audit all happen there); the local
       mirror matches cancel_booking's: release the trip seats, flip
       the status, refresh from the tables. Pre-cutover (RPC missing)
       tmCall's fallback reports the connection failure honestly. */
    markNoShow(id){ const u = me(); const b = state.bookings.find(x => x.id === id);
      if (!b || !u || b.driverId !== u.id) return;
      if (!['assigned', 'accepted'].includes(b.status)) return;
      ui.verifyArm = null;
      const finish = (serverRes) => {
        releaseTripSeats(b);
        b.status = 'no_show';
        audit(u.name, `تسجيل عدم حضور راكب الحجز ${id}`);
        render();
        if (serverRes){ tmRefresh();
          /* v44 (Stage 12): freed seats may wake the waitlist. */
          sbRpc('run_waitlist_notifications', {}).catch(() => null);
        }
      };
      if (tmLoaded()){
        tmCall('driver_mark_no_show', { p_booking: b.tableAppId || b.id }, {
          ok: res => finish(res),
          reject: () => alert('تعذّر تسجيل عدم الحضور — تحقق من حالة الحجز وحاول مجدداً'),
          fallback: connFail });
        return;
      }
      connFail();
    },
    /* v43 (Stage 11, ب3): «تأكيد صعود الراكب» — the driver's boarding
       confirmation (IMG_0652's function list), the write Stage 10's
       verification deliberately deferred to this bundle. Mirrors
       markNoShow: only the assigned driver, only from 'accepted',
       and the server (driver_mark_boarded, s2) is the authority. */
    markBoarded(id){ const u = me(); const b = state.bookings.find(x => x.id === id);
      if (!b || !u || b.driverId !== u.id) return;
      if (b.status !== 'accepted') return;
      const finish = (serverRes) => {
        b.status = 'boarded';
        if (ui.verify && ui.verify.booking && ui.verify.booking.id === id) ui.verify.booking = b;
        audit(u.name, `تأكيد صعود راكب الحجز ${id}`);
        render();
        if (serverRes) tmRefresh();
      };
      if (tmLoaded()){
        tmCall('driver_mark_boarded', { p_booking: b.tableAppId || b.id }, {
          ok: res => finish(res),
          reject: () => alert('تعذّر تأكيد الصعود — تحقق من حالة الحجز وحاول مجدداً'),
          fallback: connFail });
        return;
      }
      connFail();
    },
    /* v43 (Stage 11, ج1/ج3): the driver's published-trip operations —
       start the trip (ب4's departure notice rides it, s5), report a
       problem (breakdown/delay → admins + passengers, s5), and the
       issue-form arm state. All server-authoritative via tmCall. */
    startTrip(tripId){ const u = me(); const t = state.trips.find(x => x.id === tripId);
      if (!t || !u || t.driverId !== u.id) return;
      if (t.startedAt) return;
      const finish = (serverRes) => {
        t.startedAt = new Date().toISOString();
        audit(u.name, `بدء الرحلة المنشورة ${tripId}`);
        render();
        if (serverRes) tmRefresh();
      };
      if (tmLoaded()){
        tmCall('driver_start_trip', { p_trip: t.tableAppId || t.id }, {
          ok: res => finish(res),
          reject: () => alert('تعذّر بدء الرحلة — حاول مجدداً'),
          fallback: connFail });
        return;
      }
      connFail();
    },
    tripIssueArm(tripId){ ui.tripIssueFor = tripId || null; render(); },
    reportTripIssue(tripId){ const u = me(); const t = state.trips.find(x => x.id === tripId);
      if (!t || !u || t.driverId !== u.id) return;
      const kindEl = document.getElementById('ti-kind-' + tripId);
      const noteEl = document.getElementById('ti-note-' + tripId);
      const kind = kindEl ? kindEl.value : 'delay';
      const note = noteEl ? noteEl.value.trim() : '';
      const finish = (serverRes) => {
        ui.tripIssueFor = null;
        audit(u.name, `بلاغ مشكلة (${kind}) على الرحلة ${tripId}`);
        render();
        alert('تم إرسال البلاغ — أُعلمت الإدارة وركاب الرحلة.');
        if (serverRes) tmRefresh();
      };
      if (tmLoaded()){
        tmCall('driver_report_trip_issue', { p_trip: t.tableAppId || t.id, p_kind: kind, p_note: note }, {
          ok: res => finish(res),
          reject: () => alert('تعذّر إرسال البلاغ — حاول مجدداً'),
          fallback: connFail });
        return;
      }
      connFail();
    },
    /* v43 (Stage 11, ج3): admin cancels a whole published trip —
       the bookings on it are cancelled server-side and every
       passenger is notified with the reason (admin_cancel_trip, s5).
       Two-step: the arm reveals the mandatory reason field. */
    adminCancelTripArm(tripId){ ui.cancelTripFor = tripId || null; render(); },
    adminCancelTrip(tripId){ const u = me(); if (!u || !isAdmin()) return;
      const t = state.trips.find(x => x.id === tripId); if (!t) return;
      const reasonEl = document.getElementById('ct-reason-' + tripId);
      const reason = reasonEl ? reasonEl.value.trim() : '';
      if (!reason){ alert('سبب الإلغاء إلزامي — يصل الركاب كما هو'); return; }
      const finish = (serverRes) => {
        t.status = 'cancelled';
        state.bookings.forEach(b => { if (b.tripId === tripId && ['accepted', 'awaiting_driver', 'assigned'].includes(b.status)) b.status = 'cancelled'; });
        ui.cancelTripFor = null;
        audit(u.name, `إلغاء الرحلة المنشورة ${tripId}: ${reason}`);
        render();
        if (serverRes) tmRefresh();
      };
      if (tmLoaded()){
        tmCall('admin_cancel_trip', { p_trip: t.tableAppId || t.id, p_reason: reason }, {
          ok: res => finish(res),
          reject: () => alert('تعذّر إلغاء الرحلة — حاول مجدداً'),
          fallback: connFail });
        return;
      }
      connFail();
    },
    /* Visible back affordance (v28): the circular back button on the
       confirmation map and on sub-screen headers. It drives the SAME v25
       history mechanism as the browser Back button (history.back() → the
       popstate handler steps the view stack). Two local exceptions: an open
       location sheet closes in place (it is an overlay, not a history view),
       and when no browser history object exists (embedded/test contexts) the
       popstate handler is invoked directly. */
    goBack(){
      if (ui.sheet){ ui.sheet = null; render(); return; }
      const H = navHistory();
      if (H && H.back){ try { H.back(); return; } catch(e){} }
      onPopState();
    },
    /* Revenue report filters (v23): driver select + period select in the
       «تقرير الرحلات والإيرادات» tab. Stored on ui so they survive re-renders. */
    revenueFilter(kind, value){ if (kind==='driver') ui.revDriver = value || '';
      else if (kind==='period') ui.revPeriod = value || 'all';
      else if (kind==='from'){ ui.revFrom = value || ''; ui.revPeriod = 'custom'; } // v28: custom من–إلى range
      else if (kind==='to'){ ui.revTo = value || ''; ui.revPeriod = 'custom'; }
      render(); },
    /* Report exports (v28): PDF (drawn-canvas, built-in writer) and Excel
       (CSV with UTF-8 BOM — opens natively in Excel). Both respect the
       CURRENT filters because both are built from reportModel(). */
    exportReportPdf(){ const model = reportModel(); const blob = buildReportPdfBlob(model);
      if (!blob){ alert('تعذّر إنشاء ملف PDF على هذا الجهاز'); return; }
      audit(me().name, `تصدير تقرير الرحلات والإيرادات (PDF) — الفترة: ${model.periodLabel} — الكابتن: ${model.driverLabel}`);
      shareFileBlob(blob, 'barq-report-' + chatDateStr(new Date()) + '.pdf'); },
    exportReportExcel(){ const model = reportModel(); const csv = buildReportCsv(model);
      audit(me().name, `تصدير تقرير الرحلات والإيرادات (Excel/CSV) — الفترة: ${model.periodLabel} — الكابتن: ${model.driverLabel}`);
      shareFileBlob(new Blob([csv], { type:'text/csv;charset=utf-8' }), 'barq-report-' + chatDateStr(new Date()) + '.csv'); },

    /* ---------- Passenger booking (method 1) ---------- */
    /* Any field change: capture the live values and invalidate the advisory preview
       (the stale price box is cleared in place — no re-render, no focus loss). */
    bookFieldChange(){ captureBookForm(); ui.bookPrice=null; const el=document.getElementById('bk-pricebox'); if(el) el.innerHTML=''; },
    /* A center changed: capture everything, re-filter its zone list to that center
       (foreign zone -> that center's base zone), invalidate the preview, re-render
       with ALL other typed values preserved. */
    bookRouteChange(which){ const cur=captureBookForm();
      if (which==='from') fixZoneForCenter(cur, 'pickupZoneId', cur.fromId);
      else fixZoneForCenter(cur, 'dropoffZoneId', cur.toId);
      // v17: the cascade follows the route centre — pre-select its governorate
      // (and لواء الرمثا for Ramtha) and clear the deeper levels.
      if (geoOn()){
        if (which==='from') cascadePreselect(cur, 'pickup', cur.fromId);
        else cascadePreselect(cur, 'delivery', cur.toId);
        cur.pickupPathKey=null; cur.deliveryPathKey=null;
      }
      // v46 (Stage 14): a manual route change voids any GPS point —
      // coordinates are stored only for the path they classified.
      if (which==='from'){ cur.pickupLat=null; cur.pickupLng=null; }
      else { cur.deliveryLat=null; cur.deliveryLng=null; }
      ui.bookPrice=null;
      render(); },
    /* v17 cascade: choosing a level captures the form, clears the deeper
       levels of that endpoint (they belong to the old parent), invalidates the
       advisory preview and re-renders so the next select fills/enables. */
    bookCascade(which, level){ const cur=captureBookForm();
      cascadeResetBelow(cur, which, level);
      const pp = statePath(cur, 'pickup'), dp = statePath(cur, 'delivery');
      cur.pickupPathKey = pp ? pp.key : null; cur.deliveryPathKey = dp ? dp.key : null;
      // v46 (Stage 14): a manual cascade edit voids that endpoint's
      // GPS point (see defaultBookForm).
      if (which==='pickup'){ cur.pickupLat=null; cur.pickupLng=null; }
      else { cur.deliveryLat=null; cur.deliveryLng=null; }
      ui.bookPrice=null; render(); },
    /* NOW / LATER toggle (spec scenario 1, step 4): «الآن» hides the datetime
       field and stamps the request as immediate at submit time; «موعد لاحقاً»
       shows the datetime picker (the previous behaviour, and the default).
       The choice lives in ui.bookForm.when (form state), so it survives the
       preview/route re-renders exactly like every other field. */
    bookWhenSet(mode){ const cur=captureBookForm(); cur.when = mode==='now' ? 'now' : 'later'; ui.bookPrice=null; render(); },
    /* Passenger home entry cards (spec home screen): «احجز مقعداً» lands on the
       home tab's booking form (and focuses its first field), «أرسل أمانة» opens
       the parcels tab. (The 'driver' destination remains for compatibility —
       since v24 the driver application is reached from «القائمة», and the
       shell itself is identity-routed, so it simply opens the driver tab.) */
    /* Empty-state actions (v25): focus the first field of the form that
       lives on the same view (parcel form / favourite add form). */
    focusParcelForm(){ const el=document.getElementById('pc-from'); if (el && el.focus) el.focus(); if (el && el.scrollIntoView) el.scrollIntoView(); },
    focusFavForm(){ const el=document.getElementById('fav-label'); if (el && el.focus) el.focus(); if (el && el.scrollIntoView) el.scrollIntoView(); },
    goHomeCard(dest){ const u=me(); if(!u) return;
      if (dest==='parcel'){ ui.tab='parcels'; render(); return; }
      if (dest==='driver'){ ui.tab='driver'; render(); return; }
      ui.tab = ui.mode==='driver' ? 'book' : 'home'; render();
      const el=document.getElementById('bk-from'); if (el && el.focus) el.focus(); if (el && el.scrollIntoView) el.scrollIntoView();
    },
    /* ---------- v26: booking card + location sheet + ranked results ----------
       The card's من/إلى rows open the location sheet; the sheet walks the
       OFFICIAL cascade (محافظة ← لواء ← منطقة ← حي/تجمع سكني, js/geo-data.js)
       and writes into the SAME ui.bookForm state the legacy cascade selects
       fed, so pricing/matching/submit reuse is unchanged. */
    /* Seats stepper on the booking card (1–4, the per-car cap). The value
       also syncs into the legacy bk-seats field when one exists, so
       captureBookForm can never clobber a stepped value with a stale field. */
    bookSeatsStep(delta){ const v = bookFormValues();
      const cur = parseInt(v.seats, 10) || 1;
      v.seats = Math.min(seatCap(), Math.max(1, cur + (parseInt(delta, 10) || 0)));
      const el = document.getElementById('bk-seats'); if (el) el.value = String(v.seats);
      ui.bookPrice = null; render(); },
    /* Later-mode quick date chips (اليوم / غداً / بعد غد): set the DATE part of
       the booking datetime, keeping the chosen time part. */
    bookDateChip(days){ const v = bookFormValues();
      const d = new Date(); d.setDate(d.getDate() + (parseInt(days, 10) || 0));
      const time = String(v.datetime || '').includes('T') ? String(v.datetime).split('T')[1] : '08:00';
      v.datetime = ensureFutureDT(chatDateStr(d) + 'T' + (time || '08:00')); // v31: «اليوم» + an already-passed time must not propose a past departure
      const el = document.getElementById('bk-dt'); if (el) el.value = v.datetime;
      ui.bookPrice = null; render(); },
    /* «ابحث عن رحلات»: capture the card state and open the ranked results. */
    bookSearch(){ captureBookForm();
      const v = bookFormValues();
      const pp = statePath(v, 'pickup'), dp = statePath(v, 'delivery');
      v.pickupPathKey = pp ? pp.key : null; v.deliveryPathKey = dp ? dp.key : null;
      ui.bookPrice = null; ui.tab = 'results'; render(); },
    /* Payment chips on the results request card (كاش default). */
    resultPay(method){ const v = bookFormValues(); v.paymentMethod = method === 'cliq' ? 'cliq' : 'cash'; render(); },
    /* «تأكيد الطلب» on the results request card: builds a synthetic submit
       event from the preserved form state (cascade fields included, so
       formPath stays authoritative) and runs the EXISTING submitBook
       contract — same states incl. pending_quote, points, notifications,
       dispatch. */
    confirmRequest(){ const u = me(); if (!u) return;
      captureBookForm(); // picks up the request card's bk-addr text
      const v = bookFormValues();
      const F = x => ({ value: x == null ? '' : String(x) });
      A.submitBook({ preventDefault(){}, target: {
        fromId: F(v.fromId), toId: F(v.toId),
        pickupZoneId: F(v.pickupZoneId), dropoffZoneId: F(v.dropoffZoneId),
        pickupAddress: F(v.pickupAddress || ''), datetime: F(v.datetime || ''),
        seats: F(parseInt(v.seats, 10) || 1), paymentMethod: F(v.paymentMethod || 'cash'),
        pickupGov: F(v.pickupGov || ''), pickupLiwa: F(v.pickupLiwa || ''), pickupArea: F(v.pickupArea || ''), pickupLocality: F(v.pickupLocality || ''),
        deliveryGov: F(v.deliveryGov || ''), deliveryLiwa: F(v.deliveryLiwa || ''), deliveryArea: F(v.deliveryArea || ''), deliveryLocality: F(v.deliveryLocality || '') } });
    },
    /* ---------- Location sheet actions (v26) ---------- */
    openSheet(which){ const v = bookFormValues();
      ui.sheet = { which: which === 'delivery' ? 'delivery' : 'pickup',
        gov: v[which + 'Gov'] || '', liwa: v[which + 'Liwa'] || '', area: v[which + 'Area'] || '', locality: v[which + 'Locality'] || '',
        level: 'Gov', search: '',
        /* v46 (Stage 14): the GPS classification draft — gps holds
           the classifyPoint result while it still describes the
           draft's path; ANY manual pick clears it (sheetPickName /
           sheetCrumb), so coordinates reach a booking only for an
           untouched classification. */
        gps: null, gpsBusy: false, gpsNote: '' };
      const d = ui.sheet;
      d.level = !d.gov ? 'Gov' : !d.liwa ? 'Liwa' : !d.area ? 'Area' : 'Locality';
      render(); },
    sheetClose(){ ui.sheet = null; render(); },
    /* Pick one name at the current level: deeper levels clear (the cascade
       rule) and the sheet advances to the next level. */
    /* v32: index-based entry point used by the rendered sheet list (the
       name itself is never embedded in an onclick JS string — see
       sheetListHtml). sheetPickName stays as the validated worker. */
    sheetPickIdx(i){ const d = ui.sheet; if (!d || !Array.isArray(d._list)) return;
      const n = d._list[i]; if (n) A.sheetPickName(n); },
    sheetPickName(name){ const d = ui.sheet; if (!d || !name) return;
      const kids = sheetChildren(d, d.level);
      if (!kids.includes(name)) return;
      d.gps = null; // v46: a manual pick voids the GPS classification
      d[d.level.toLowerCase()] = name;
      sheetResetBelow(d, d.level);
      d.level = d.level === 'Gov' ? 'Liwa' : d.level === 'Liwa' ? 'Area' : 'Locality';
      d.search = ''; render(); },
    /* Breadcrumb chip: jump back to a level, clearing it and everything below. */
    sheetCrumb(level){ const d = ui.sheet; if (!d) return;
      d.gps = null; // v46: a manual jump voids the GPS classification
      d[level.toLowerCase()] = '';
      sheetResetBelow(d, level);
      d.level = level; d.search = ''; render(); },
    /* v46 (Stage 14): « حدد موقعي» — GPS first, cascade as the
       correction. Geolocation success classifies the point and fills
       the draft (full path at locality level; governorate + centre
       hint at centre level); the pin on the sheet map can then be
       dragged to correct the point (onSheetPinMoved re-classifies).
       ANY failure — no API, denial, timeout, unclassifiable —
       leaves the cascade fully usable with an honest Arabic note:
       never a dead end. */
    sheetLocate(){ const d = ui.sheet; if (!d || d.gpsBusy) return;
      if (typeof navigator === 'undefined' || !navigator.geolocation || !navigator.geolocation.getCurrentPosition){
        d.gpsNote = 'تحديد الموقع غير متاح على هذا الجهاز/المتصفح — أكمل الاختيار يدوياً من القائمة.';
        render(); return; }
      d.gpsBusy = true; d.gpsNote = ''; render();
      const fail = () => { const dd = ui.sheet; if (!dd) return;
        dd.gpsBusy = false;
        dd.gpsNote = 'تعذّر تحديد موقعك (رفض الإذن أو لا إشارة) — أكمل الاختيار يدوياً من القائمة، أو حاول مجدداً.';
        render(); };
      try {
        navigator.geolocation.getCurrentPosition(pos => {
          const dd = ui.sheet; if (!dd) return;
          dd.gpsBusy = false;
          const lat = pos && pos.coords ? Number(pos.coords.latitude) : NaN;
          const lng = pos && pos.coords ? Number(pos.coords.longitude) : NaN;
          const res = classifyPoint(lat, lng);
          if (!res){ dd.gpsNote = 'وصلت إحداثيات غير صالحة من الجهاز — أكمل الاختيار يدوياً من القائمة.'; render(); return; }
          applyClassificationToSheet(dd, res);
          render();
        }, fail, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
      } catch(e){ fail(); } },
    /* Search filters the CURRENT level's list in place (no full re-render, so
       the input keeps focus while typing). */
    sheetSearch(val){ const d = ui.sheet; if (!d) return;
      d.search = String(val || '');
      const el = document.getElementById('sheet-list');
      if (el) el.innerHTML = sheetListHtml(d); else render(); },
    /* Favourite shortcut (pickup): completes the pickup in one tap with the
       saved address TEXT — favourites carry no cascade path, so the pickup
       stays at centre level and the address is what the driver sees. */
    sheetFav(id){ const u = me(); if (!u) return;
      const fav = (u.favorites || []).find(x => x.id === id); if (!fav) return;
      const v = bookFormValues(); v.pickupAddress = fav.address;
      ui.sheet = null; ui.bookPrice = null; render(); },
    /* Recent-locality shortcut (pickup): one tap completes the FULL path. */
    /* v32: index-based entry point for the recent-locality chips (see
       sheetViewHtml — the path key is never embedded in an onclick string). */
    sheetRecentIdx(i){ const d = ui.sheet; if (!d || !Array.isArray(d._rec)) return;
      const p = d._rec[i]; if (p) A.sheetRecent(p.key); },
    sheetRecent(key){ const d = ui.sheet; if (!d) return;
      const item = geoOn() ? (window.BARQ_GEO.flat || []).find(x => x.key === key) : null;
      if (!item) return;
      d.gov = item.gov; d.liwa = item.liwa; d.area = item.area; d.locality = item.locality; d.level = 'Locality';
      d.gps = null; // v46: a manual shortcut voids the GPS classification
      A.sheetConfirm(); },
    /* Confirm writes the draft into the booking form state. Pickup REQUIRES
       the full path down to the locality; the destination may stop at ANY
       level — its centre resolves from the governorate (or لواء الرمثا) and
       only a full path sets deliveryPathKey. */
    sheetConfirm(){ const d = ui.sheet; if (!d) return;
      const v = bookFormValues(), which = d.which;
      const full = !!(d.gov && d.liwa && d.area && d.locality);
      if (which === 'pickup' && !full) return; // pickup needs the locality
      if (!d.gov) return;
      /* v46 (Stage 14): the GPS point reaches the form state ONLY
         when an untouched classification is confirmed with a FULL
         path (the server stores it inside that path's object);
         every other confirm clears the endpoint's point. */
      if (d.gps && full){ v[which + 'Lat'] = d.gps.lat; v[which + 'Lng'] = d.gps.lng; }
      else { v[which + 'Lat'] = null; v[which + 'Lng'] = null; }
      v[which + 'Gov'] = d.gov || ''; v[which + 'Liwa'] = d.liwa || '';
      v[which + 'Area'] = d.area || ''; v[which + 'Locality'] = d.locality || '';
      const centerId = centerIdForPath(d);
      if (which === 'pickup'){
        v.fromId = centerId || v.fromId;
        v.pickupPathKey = full ? geoPathKey(d.gov, d.liwa, d.area, d.locality) : null;
        fixZoneForCenter(v, 'pickupZoneId', v.fromId);
      } else {
        v.toId = centerId || v.toId;
        v.deliveryPathKey = full ? geoPathKey(d.gov, d.liwa, d.area, d.locality) : null;
        fixZoneForCenter(v, 'dropoffZoneId', v.toId);
      }
      ui.sheet = null; ui.bookPrice = null; render(); },
    /* ---------- Chat-style booking actions (v25, option D) ----------
       Chip answers advance the ui.chat state machine; every answer is echoed
       into the transcript as the passenger's own message. NO free text is
       parsed — the only typed inputs are the date/time pair for «تاريخ آخر»
       and the compact pickup cascade selects. */
    chatAnswer(kind, value){ const u=me(); if(!u) return; const c = chatState();
      if (kind==='from'){ c.fromId = value; chatPush(c,'me',centerName(value)); chatPush(c,'bot','تمام. إلى أي مركز وجهتك؟'); c.step='to'; }
      else if (kind==='to'){ c.toId = value; chatPush(c,'me',centerName(value)); chatPush(c,'bot','متى تريد السفر؟'); c.step='when'; }
      else if (kind==='when'){
        if (value==='now'){ c.whenKind='now'; c.immediate=true; c.datetime=nowISO(); chatPush(c,'me','الآن'); chatPush(c,'bot','طلب فوري  — كم مقعداً تحتاج؟'); c.step='seats'; }
        else if (value==='today' || value==='tomorrow'){ c.whenKind=value; chatPush(c,'me', value==='today'?'اليوم لاحقاً':'غداً'); chatPush(c,'bot','في أي وقت؟'); c.step='time'; }
        else if (value==='date'){ c.whenKind='date'; chatPush(c,'me','تاريخ آخر'); chatPush(c,'bot','اختر التاريخ والوقت:'); c.step='datetime'; }
        else return; }
      else if (kind==='time'){ const base = new Date(); if (c.whenKind==='tomorrow') base.setDate(base.getDate()+1);
        c.datetime = chatDateStr(base)+'T'+value; c.immediate=false;
        chatPush(c,'me',String(value)); chatPush(c,'bot','كم مقعداً تحتاج؟'); c.step='seats'; }
      else if (kind==='seats'){ c.seats = parseInt(value,10)||1; chatPush(c,'me', c.seats + (c.seats===1?' مقعد':' مقاعد'));
        if (geoOn()){ chatPush(c,'bot','من أين نستلمك؟ اختر حي الاستلام من القوائم — أو تخطَّ الخطوة وحدّدها لاحقاً بالاتصال مع السائق.'); c.step='pickup'; }
        else { chatEnterResult(c); c.step='result'; } }
      else if (kind==='pay'){ c.paymentMethod = value==='cliq' ? 'cliq' : 'cash'; }
      else return;
      render(); },
    chatSetDateTime(){ const c = chatState();
      const dEl = document.getElementById('chat-date'), tEl = document.getElementById('chat-time');
      const dv = dEl ? String(dEl.value||'') : '', tv = tEl ? String(tEl.value||'') : '';
      if (!dv || !tv){ alert('اختر التاريخ والوقت أولاً'); return; }
      c.datetime = dv+'T'+tv; c.immediate = false;
      chatPush(c,'me', dv+' — '+tv); chatPush(c,'bot','كم مقعداً تحتاج؟'); c.step='seats'; render(); },
    /* The chat's compact pickup cascade: one handler reads all four selects;
       a changed parent clears its children (the booking form's rule), and a
       complete path moves the conversation to the result step. */
    chatCascade(){ const c = chatState();
      const get = id => { const el = document.getElementById(id); return el ? String(el.value||'') : ''; };
      const prev = c.pickupSel;
      const next = { gov:get('chat-gov'), liwa:get('chat-liwa'), area:get('chat-area'), locality:get('chat-loc') };
      if (next.gov!==prev.gov){ next.liwa=''; next.area=''; next.locality=''; }
      else if (next.liwa!==prev.liwa){ next.area=''; next.locality=''; }
      else if (next.area!==prev.area){ next.locality=''; }
      c.pickupSel = next;
      if (next.gov && next.liwa && next.area && next.locality){
        c.pickupPath = { gov:next.gov, liwa:next.liwa, area:next.area, locality:next.locality, key:geoPathKey(next.gov, next.liwa, next.area, next.locality) };
        chatPush(c,'me','حي الاستلام: '+next.locality);
        chatEnterResult(c); c.step='result';
      }
      render(); },
    chatSkipPickup(){ const c = chatState(); c.pickupPath = null;
      chatPush(c,'me','تخطي — أحدد نقطة الاستلام لاحقاً بالاتصال'); chatEnterResult(c); c.step='result'; render(); },
    chatReset(){ ui.chat = null; render(); },
    /* The chat's confirm: builds the booking EXACTLY like submitBook's
       finish() — same fields, same price snapshot, the >30 km quote path
       (pending_quote, no snapshot, no dispatch), the single CliQ payment
       record, open dispatch, audit — then reports inside the conversation. */
    chatConfirm(){ const u=me(); const c = chatState(); if(!u || c.step!=='result') return;
      if (iAmSuspended()){ alert(SUSP_MSG); return; }
      if (!c.fromId || !c.toId || c.fromId===c.toId){ alert('اختر مركز وصول مختلفاً عن مركز الانطلاق'); return; }
      const price = chatPrice(c);
      const pp = c.pickupPath;
      const b = { id:uid('booking'), clientKey:'ck-booking-'+crypto.randomUUID(), passengerId:u.id, passengerName:u.name, passengerPhone:u.phone, tripId:null, driverId:null,
        fromId:c.fromId, toId:c.toId, pickupZoneId: pp ? null : baseZoneId(c.fromId), dropoffZoneId: baseZoneId(c.toId),
        pickupPath: pp || null, deliveryPath:null, pickupLocality: pp ? pp.locality : null, deliveryLocality:null,
        pickupType:'center', pickupAddress:'', pickupLat:null, pickupLng:null,
        datetime:c.datetime, immediate:!!c.immediate, seats:c.seats,
        status:'pending_dispatch', paymentMethod:c.paymentMethod, paymentStatus:null, triedDriverIds:[],
        price_snapshot:P.createPriceSnapshot(price) };
      hideClientKey(b, b.clientKey);
      /* v36 (Stage 4): same request_booking contract as submitBook — the
         server prices from the geo path key and returns the status; the
         blob keeps the client price provisionally until the table read. */
      const finishQuote = () => {
        b.status='pending_quote'; b.price_snapshot=null; b.requiresQuote=true;
        state.bookings.unshift(b);
        audit(u.name, `حجز جديد ${b.id} (بالمحادثة): ${centerName(c.fromId)} ← ${centerName(c.toId)} — منطقة أبعد من 30 كم — الحالة pending_quote (تسعيرة تقديرية بانتظار اعتماد الإدارة)`);
        c.step='done'; c.doneBookingId=b.id;
        chatPush(c,'bot','تم استلام طلبك ✔ منطقتك أبعد من 30 كم — ستتواصل معك الإدارة بسعر معتمد قبل التأكيد. تجد حجزك في «حجوزاتي».');
        render(); alert(QUOTE_MSG);
      };
      const finishNormal = (serverRes) => {
        if (serverRes && serverRes.booking_app_id) b.tableAppId = serverRes.booking_app_id;
        if (b.paymentMethod==='cliq') b.paymentStatus='pending_driver_confirmation';
        runDispatch(b); state.bookings.unshift(b);
        if (b.paymentMethod==='cliq') addPayment('booking', b.id, price.total, 'cliq', 'pending_driver_confirmation', 'passenger_to_driver');
        audit(u.name, `حجز جديد ${b.id} (بالمحادثة): ${centerName(c.fromId)} ← ${centerName(c.toId)} — ${price.total} د.أ — الحالة ${b.status}${b.immediate?' —  طلب فوري (الآن)':''}`);
        c.step='done'; c.doneBookingId=b.id;
        chatPush(c,'bot', b.status==='no_driver'
          ? 'تم استلام طلبك ✔ لكن لا يوجد سائق متاح حالياً لهذا المسار/الموعد — سيبقى ظاهراً في «حجوزاتي».'
          : 'تم تأكيد حجزك ✔ تجد تفاصيله في «حجوزاتي» — سنعلمك فور قبول سائق لطلبك.');
        render();
      };
      if (tmLoaded()){
        tmCall('request_booking', { p_from:c.fromId, p_to:c.toId, p_pz: pp ? null : baseZoneId(c.fromId), p_dz: baseZoneId(c.toId), p_pk: pp ? pp.key : null, p_dk: null, p_addr: '', p_seats: c.seats, p_pay: c.paymentMethod, p_dt: c.datetime, p_now: !!c.immediate, p_key: b.clientKey }, {
          ok: res => { if (res && res.status==='pending_quote') finishQuote(); else finishNormal(res); tmRefresh(); },
          reject: () => alert('تعذّر إرسال الطلب — تحقق من البيانات وحاول مجدداً'),
          fallback: connFail });
        return;
      }
      connFail(); },
    submitBook(ev){ ev.preventDefault(); const f=ev.target, u=me();
      if (iAmSuspended()){ alert(SUSP_MSG); return; } // suspended passengers cannot create bookings
      const from=f.fromId.value, to=f.toId.value;
      if (from===to){ alert('اختر مركز وصول مختلفاً عن مركز الانطلاق'); return; }
      // v17: a complete cascade path (محافظة ← لواء ← منطقة ← حي) wins over the
      // legacy zone fields; the zone ids stay as the fallback for path-less
      // submissions (older clients/tests) and for repeat-booking of old records.
      const bv0 = bookFormValues();
      const pickPath = formPath(f, bv0, 'pickup'), delPath = formPath(f, bv0, 'delivery');
      const pz = pickPath ? null : zoneById(f.pickupZoneId ? f.pickupZoneId.value : bv0.pickupZoneId);
      const dz = delPath ? null : zoneById(f.dropoffZoneId ? f.dropoffZoneId.value : bv0.dropoffZoneId);
      // The FINAL price is ALWAYS computed here, from the actual submitted form values —
      // the preview (ui.bookPrice) is advisory only and is never used for a booking.
      // Form state contributes the resolved cascade path keys.
      const bv = bookFormValues();
      bv.pickupPathKey = pickPath ? pickPath.key : null;
      bv.deliveryPathKey = delPath ? delPath.key : null;
      // v26: the price is computed synchronously from the submitted values —
      // the pickup locality's division distance is the only input (no map
      // measurement exists in the booking path any more).
      const price = priceForBooking(bv, { fromId:from, toId:to, seats:parseInt(f.seats.value,10) }, pz, dz);
      ui.bookPrice=null;
      // NOW / LATER: with «الآن» the datetime input is not rendered at all — the
      // request is stamped immediate (trip time = right now, immediate:true).
      const isNow = bookFormValues().when==='now';
      const b = { id:uid('booking'), clientKey:'ck-booking-'+crypto.randomUUID(), passengerId:u.id, passengerName:u.name, passengerPhone:u.phone, tripId:null, driverId:null,
        fromId:from, toId:to, pickupZoneId:pz?pz.id:null, dropoffZoneId:dz?dz.id:null,
        pickupPath:pickPath, deliveryPath:delPath, pickupLocality:pickPath?pickPath.locality:null, deliveryLocality:delPath?delPath.locality:null,
        pickupType:'center', // no pickup-method selector anymore (owner 2026-12-04): pickup = center + zone + exact address; 'center' is the internal default so stored data/pricing stay unchanged
        pickupAddress:f.pickupAddress.value.trim(),
        /* v46 (Stage 14): the GPS-classified points from the form
           state (null unless an untouched classification was
           confirmed in the sheet) — stored with the booking for
           the driver/support record; NEVER a pricing input. */
        pickupLat:bv.pickupLat!=null?bv.pickupLat:null, pickupLng:bv.pickupLng!=null?bv.pickupLng:null,
        deliveryLat:bv.deliveryLat!=null?bv.deliveryLat:null, deliveryLng:bv.deliveryLng!=null?bv.deliveryLng:null,
        datetime: isNow ? nowISO() : f.datetime.value, immediate: isNow, seats:parseInt(f.seats.value,10),
        status:'pending_dispatch', paymentMethod:f.paymentMethod.value, paymentStatus:null, triedDriverIds:[],
        price_snapshot:P.createPriceSnapshot(price) };
      hideClientKey(b, b.clientKey);
      /* v36 (Stage 4): request_booking prices server-side from the geo path
         keys. >30 km → pending_quote with NO snapshot and NO dispatch (the
         server returns that status); otherwise the server snapshot is the
         truth — but this RPC returns no total, so the blob keeps the client
         price provisionally and tmRefresh() pulls the server snapshot. */
      const finishQuote = () => {
        // Custom tier (>30 km): NO automatic total and NO dispatch until admin approves a quote.
        b.status='pending_quote'; b.price_snapshot=null; b.requiresQuote=true;
        state.bookings.unshift(b);
        audit(u.name, `حجز جديد ${b.id}: ${centerName(from)} ← ${centerName(to)} — منطقة أبعد من 30 كم — الحالة pending_quote (تسعيرة تقديرية بانتظار اعتماد الإدارة — لا سعر تلقائي، لا توزيع بعد)`);
        ui.tab='mybookings'; render();
        alert(QUOTE_MSG);
      };
      const finishNormal = (serverRes) => {
        if (serverRes && serverRes.booking_app_id) b.tableAppId = serverRes.booking_app_id;
        if (b.paymentMethod==='cliq'){ b.paymentStatus='pending_driver_confirmation'; }
        runDispatch(b); state.bookings.unshift(b);
        if (b.paymentMethod==='cliq'){ addPayment('booking', b.id, price.total, 'cliq', 'pending_driver_confirmation', 'passenger_to_driver'); }
        audit(u.name, `حجز جديد ${b.id}: ${centerName(from)} ← ${centerName(to)} — ${price.total} د.أ — الحالة ${b.status}${isNow?' —  طلب فوري (الآن)':''}${b.paymentMethod==='cliq'?' — دفع CliQ إلى السائق مباشرة: pending_driver_confirmation (بانتظار تأكيد السائق)':''}`);
        ui.tab='mybookings'; render();
        if (b.paymentMethod==='cliq') alert('تم حفظ حجزك بدفع CliQ — الأجرة تُحوَّل مباشرة إلى سائقك (لا تصل إلى المنصة) وحالتها: بانتظار تأكيد السائق.\n'+driverCliqInstructions(b));
        if (b.status==='no_driver') alert('تم استلام طلبك لكن لا يوجد سائق متاح حالياً لهذا المسار/الموعد — سيبقى ظاهراً في حجوزاتك.');
      };
      if (tmLoaded()){
        const reqBody = { p_from:from, p_to:to, p_pz:pz?pz.id:null, p_dz:dz?dz.id:null, p_pk:bv.pickupPathKey, p_dk:bv.deliveryPathKey, p_addr:b.pickupAddress, p_seats:b.seats, p_pay:b.paymentMethod, p_dt:b.datetime, p_now:isNow, p_key:b.clientKey };
        /* v46 (Stage 14, s4): the GPS coordinates are added ONLY
           when a classification actually produced them — a
           coord-less call stays byte-identical to the pre-Stage-14
           contract (and keeps working against a pre-cutover
           server); a call WITH coordinates against one 404s and
           fails honestly through the handlers below. */
        if (bv.pickupLat != null && bv.pickupLng != null){ reqBody.p_plat = bv.pickupLat; reqBody.p_plng = bv.pickupLng; }
        if (bv.deliveryLat != null && bv.deliveryLng != null){ reqBody.p_dlat = bv.deliveryLat; reqBody.p_dlng = bv.deliveryLng; }
        tmCall('request_booking', reqBody, {
          ok: res => { if (res && res.status==='pending_quote') finishQuote(); else finishNormal(res); tmRefresh(); },
          reject: () => alert('تعذّر إرسال الطلب — تحقق من البيانات (المسار/المقاعد/الدفع) وحاول مجدداً'),
          fallback: connFail });
        return;
      }
      connFail();
    },
    /* Admin: approve a manual estimate quote for a pending_quote (>30 km) booking.
       Sets the frozen price_snapshot, then moves the booking to pending_dispatch (and runs dispatch). */
    /* INLINE quote entry (same fix pattern as parcel proof / trip booking: the
       old version used native prompt(), which never appears in the live
       PWA/webview environment, so the button looked dead). setBookingQuote only
       OPENS the inline amount form on the booking row; confirmBookingQuote reads
       the amount from that input, validates it and applies the quote. */
    setBookingQuote(id){ if (me().role!=='admin'){ alert('صلاحية غير كافية: اعتماد التسعيرة التقديرية للمدير فقط'); return; }
      const b=state.bookings.find(x=>x.id===id); if(!b || b.status!=='pending_quote') return;
      ui.quoteEdit=id; render();
    },
    cancelBookingQuote(){ ui.quoteEdit=null; render(); },
    confirmBookingQuote(id){ if (me().role!=='admin'){ alert('صلاحية غير كافية: اعتماد التسعيرة التقديرية للمدير فقط'); return; }
      const b=state.bookings.find(x=>x.id===id); if(!b || b.status!=='pending_quote') return;
      const input=document.getElementById('q-'+id);
      const amount=parseFloat(input?input.value:'');
      if (isNaN(amount) || amount<=0){ alert('أدخل مبلغاً صحيحاً أكبر من صفر'); return; }
      /* v36 (Stage 4): admin_set_quote freezes the server snapshot
         (geoCharge = max(total − routeFare, 0)) and moves the booking to
         pending_dispatch. The snapshot below mirrors that server shape. */
      const prevStatus = b.status;
      const finish = () => {
        ui.quoteEdit=null;
        const routeFare = P.getRouteFare(b.fromId, b.toId, S());
        b.price_snapshot=P.createPriceSnapshot({ kind:'trip', routeFare, seats:b.seats, fareTotal:P.round2(routeFare*(b.seats||1)), geoCharge:Math.max(0, P.round2(amount)-routeFare), total:P.round2(amount), requiresQuote:false, currency:'JOD', quotedByAdmin:true,
          breakdown:[`تسعيرة تقديرية معتمدة من الإدارة (منطقة أبعد من 30 كم): ${P.round2(amount)} د.أ`] });
        b.requiresQuote=false; b.status='pending_dispatch';
        if (b.paymentMethod==='cliq'){ b.paymentStatus='pending_driver_confirmation'; addPayment('booking', b.id, P.round2(amount), 'cliq', 'pending_driver_confirmation', 'passenger_to_driver'); }
        runDispatch(b);
        audit(me().name, `اعتماد تسعيرة تقديرية لحجز ${id}: ${P.round2(amount)} د.أ — لقطة سعر مجمّدة — الحالة: pending_dispatch ← ${prevStatus}`); render();
      };
      if (tmLoaded()){
        tmCall('admin_set_quote', { p_booking: b.tableAppId || b.id, p_total: P.round2(amount) }, {
          ok: () => { finish(); tmRefresh(); },
          reject: () => alert('تعذّر اعتماد التسعيرة — تحقق من حالة الحجز'),
          fallback: connFail });
        return;
      }
      connFail(); },
    /* Post-trip driver rating (feature audit item 6): the passenger rates a COMPLETED
       booking 1–5 stars, inline on the booking card. ONE rating per booking (b.rating
       is set once and the stars are replaced by the given rating). The driver's stored
       rating is a running average over ratingCount ratings; audit-logged. */
    rateBooking(id, stars){ const u=me(); const b=state.bookings.find(x=>x.id===id); stars=parseInt(stars,10);
      if (!b || b.passengerId!==u.id || b.status!=='completed' || !b.driverId) return;
      if (b.rating){ alert('سبق أن قيّمت هذه الرحلة — التقييم مرة واحدة لكل حجز'); return; }
      if (!(stars>=1 && stars<=5)) return;
      const drv = state.users.find(x=>x.id===b.driverId); if (!drv || !drv.driver) return;
      /* v37 (Stage 5): rate_booking sets bookings.rating and moves the
         driver's running average server-side; the mirror takes the
         server's average + count when the RPC succeeds (the server keeps
         two decimals; the blob math below is the v36 fallback only). */
      const finish = (serverRes) => {
        b.rating = stars;
        const d = drv.driver;
        if (serverRes && serverRes.driver_rating!=null){ d.rating = Number(serverRes.driver_rating); if (serverRes.driver_rating_count!=null) d.ratingCount = Number(serverRes.driver_rating_count); }
        else { const count = d.ratingCount||0, newCount = count+1;
          d.rating = Math.round((((d.rating||0)*count + stars)/newCount)*10)/10; d.ratingCount = newCount; }
        audit(u.name, `تقييم السائق ${drv.name} بـ ${stars}/5 عن حجز ${id} — متوسط تقييمه الآن ${d.rating} (من ${d.ratingCount} تقييم)`);
        render();
        if (serverRes) tmRefresh();
      };
      if (tmLoaded()){
        tmCall('rate_booking', { p_booking: b.tableAppId || b.id, p_stars: stars }, {
          ok: res => finish(res),
          reject: () => alert('تعذّر تسجيل التقييم — تحقق من حالة الحجز'),
          fallback: connFail });
        return;
      }
      connFail();
    },
    /* Repeat booking (UX polish round — Uber/Careem "book again"): one tap on a
       completed/cancelled booking prefills the booking form with the same route,
       zones, address and seats, so a regular passenger re-books in seconds. The
       form state (ui.bookForm) is the prefill — the home form renders from it. */
    repeatBooking(id){ const b=state.bookings.find(x=>x.id===id); const u=me();
      if (!b || !u || b.passengerId!==u.id) return;
      ui.bookForm = Object.assign(defaultBookForm(), { fromId:b.fromId, toId:b.toId,
        pickupZoneId:b.pickupZoneId, dropoffZoneId:b.dropoffZoneId, pickupAddress:b.pickupAddress||'',
        // v17: path-based bookings prefill the cascade too (legacy zone bookings
        // simply leave the cascade at its route-centre preselection)
        pickupGov:b.pickupPath?b.pickupPath.gov:'', pickupLiwa:b.pickupPath?b.pickupPath.liwa:'',
        pickupArea:b.pickupPath?b.pickupPath.area:'', pickupLocality:b.pickupPath?b.pickupPath.locality:'',
        deliveryGov:b.deliveryPath?b.deliveryPath.gov:'', deliveryLiwa:b.deliveryPath?b.deliveryPath.liwa:'',
        deliveryArea:b.deliveryPath?b.deliveryPath.area:'', deliveryLocality:b.deliveryPath?b.deliveryPath.locality:'',
        pickupPathKey:b.pickupPath?(b.pickupPath.key||null):null, deliveryPathKey:b.deliveryPath?(b.deliveryPath.key||null):null,
        seats:b.seats, paymentMethod:b.paymentMethod||'cash', when:'later' });
      /* v47 (Stage 15): repeating a POOL request (no published trip —
         the «أعد الطلب» path on a closed request, or a repeat of a
         completed pool ride) lands on the «اطلب سيارة» form it will
         be re-sent from; repeating a published-trip booking keeps
         landing on the search form, exactly as before. */
      ui.bookPrice = null; ui.tab = !b.tripId ? 'request' : (ui.mode==='driver' ? 'book' : 'home'); render();
      const el = document.getElementById('bk-from'); if (el && el.scrollIntoView) el.scrollIntoView();
    },
    /* v32 (audit C2/D5): ownership + status gate. Only the booking's OWNER
       (its passenger) or an admin may cancel, and only from a live status —
       pre-v32 any signed-in user could cancel ANY booking from the console,
       and cancelling a COMPLETED booking silently kept its commission and
       points while dropping the fare from reports. Seat release is shared
       with adminCancelBooking (releaseTripSeats). */
    cancelBooking(id){ const b=state.bookings.find(x=>x.id===id); const u=me(); if(!b || !u) return;
      if (!(u.role==='admin' || b.passengerId===u.id)) return;
      if (!['pending_dispatch','pending_quote','assigned','accepted'].includes(b.status)) return;
      /* v37 (Stage 5): cancel_booking cancels + releases the seats
         server-side (the driver is notified there). The local seat release
         is the optimistic mirror — the overlay overwrites the absolute
         seat counts from the table on the refresh below. */
      const finish = (serverRes) => {
        releaseTripSeats(b);
        b.status='cancelled'; audit(u.name, `إلغاء حجز ${id}`); render();
        if (serverRes){ tmRefresh();
          /* v44 (Stage 12): the freed seats may wake the trip's
             waitlist — fire the pass now instead of waiting for the
             next maintenance window (best-effort, state-derived). */
          sbRpc('run_waitlist_notifications', {}).catch(() => null);
        }
      };
      if (tmLoaded()){
        tmCall('cancel_booking', { p_booking: b.tableAppId || b.id }, {
          ok: res => finish(res),
          reject: () => alert('تعذّر إلغاء الحجز — تحقق من حالته'),
          fallback: connFail });
        return;
      }
      connFail();
    },
    /* Book seats on a published trip (method 2, passenger side).
       INLINE two-step flow — the old version relied on native prompt()/confirm()
       dialogs, which never appear in the live PWA/webview environment, so the
       button looked completely dead. Step 1 (bookTrip): read the seat count from
       the inline input on the trip row, validate, compute the price and show an
       inline confirmation on the row. Step 2 (confirmTripBooking): re-validate
       against the trip's CURRENT seats, then create the booking. */
    bookTrip(tripId){ const t=state.trips.find(x=>x.id===tripId); if(!t) return;
      if (iAmSuspended()){ alert(SUSP_MSG); return; } // suspended passengers cannot book seats either
      // v28: a SUSPENDED driver's open trips stop accepting new bookings.
      const drv = state.users.find(x=>x.id===t.driverId);
      if (drv && drv.status==='suspended'){ alert('هذه الرحلة غير متاحة للحجز حالياً'); return; }
      const input=document.getElementById('ts-'+tripId);
      const seats=parseInt(input?input.value:'1',10);
      const check=P.canBookSeats(t, seats);
      /* v45 (Stage 13, أ4): on a trip WITH stops the count check is
         about the FULL route — a segment rider may still fit when
         it fails, so the flow proceeds and the confirm screen's
         seat map (backed by the server's per-seat check) decides.
         A stop-less trip keeps the exact pre-Stage-13 refusal. */
      if (!check.ok && !((t.stops && t.stops.length) && seats >= 1 && seats <= seatCap())){ alert('لا يمكن إتمام الحجز: '+check.reason); return; }
      const price=P.computeTripPrice({ fromId:t.fromId, toId:t.toId, seats, pickupZone:zoneById(baseZoneId(t.fromId)), dropoffZone:zoneById(baseZoneId(t.toId)), settings:S() });
      ui.tripConfirm[tripId]={ seats, total:price.total };
      // v28: step 2 moved to the full-screen «أكّد التفاصيل» confirmation
      // screen (map + bottom sheet) — the draft carries the SAME computed
      // price; executing there (confirmTripBooking) creates the identical
      // booking record the old inline confirm created.
      // v45 (Stage 13): the draft also carries the segment (default:
      // the full route) and the seat-map selection (empty = the
      // server auto-assigns the lowest free seats).
      ui.confirm = { kind:'trip', tripId, seats, total:price.total, price, paymentMethod:'cash', board:t.fromId, alight:t.toId, seatNumbers:[], holdUntil:Date.now()+5*60*1000 };
      try{ if (t.tableId) sbRest('POST','rpc/hold_seats',{p_trip:t.tableId,p_seats:seats}).catch(()=>{}); }catch(e){}
      ui.tab = 'confirm';
      render();
    },
    /* v45 (Stage 13, أ4): change the segment on the confirmation
       screen — the price follows the EFFECTIVE pair (the existing
       fare function), the seat selection resets (the map's taken
       seats are span-relative), and the trip draft stays in sync
       for confirmTripBooking. An inverted pair is refused and the
       segment falls back to the full route. */
    confirmSeg(which, value){ const c=ui.confirm; if (!c || c.kind!=='trip') return;
      const t=state.trips.find(x=>x.id===c.tripId); if (!t) return;
      if (which==='board') c.board=value; else c.alight=value;
      const pts=tripPoints(t);
      const bi=pts.indexOf(c.board||t.fromId), ai=pts.indexOf(c.alight||t.toId);
      if (bi<0 || ai<0 || bi>=ai){ alert('اختر نقطة نزول تقع بعد نقطة الصعود على مسار الرحلة'); c.board=t.fromId; c.alight=t.toId; }
      c.seatNumbers=[];
      c.price=P.computeTripPrice({ fromId:c.board, toId:c.alight, seats:c.seats, pickupZone:zoneById(baseZoneId(c.board)), dropoffZone:zoneById(baseZoneId(c.alight)), settings:S() });
      c.total=c.price.total;
      if (ui.tripConfirm[c.tripId]) ui.tripConfirm[c.tripId]={ seats:c.seats, total:c.total };
      render();
    },
    /* v45 (Stage 13, أ3): tap a seat on the confirmation screen's
       map — taken seats (over the chosen span) ignore the tap; the
       selection IS the booking's seat count while it is non-empty
       (the price + the trip draft follow it). Emptying the
       selection returns the booking to the count chosen on the
       board, auto-assigned by the server at execution. */
    toggleSeat(n){ const c=ui.confirm; if (!c || c.kind!=='trip') return;
      const t=state.trips.find(x=>x.id===c.tripId); if (!t) return;
      const pts=tripPoints(t);
      const bi=pts.indexOf(c.board||t.fromId), ai=pts.indexOf(c.alight||t.toId);
      if (bi<0 || ai<0 || bi>=ai) return;
      if (seatTakenOn(seatMapRows(t.id), n, bi, ai)) return;
      const sel=(c.seatNumbers||[]).slice();
      const i=sel.indexOf(n);
      if (i>=0) sel.splice(i,1);
      else { if (sel.length>=seatCap()){ alert('بلغت الحد الأقصى للمقاعد في حجز واحد'); return; } sel.push(n); }
      sel.sort((a,b)=>a-b);
      c.seatNumbers=sel;
      if (sel.length){
        c.seats=sel.length;
        c.price=P.computeTripPrice({ fromId:c.board, toId:c.alight, seats:sel.length, pickupZone:zoneById(baseZoneId(c.board)), dropoffZone:zoneById(baseZoneId(c.alight)), settings:S() });
        c.total=c.price.total;
        if (ui.tripConfirm[c.tripId]) ui.tripConfirm[c.tripId]={ seats:sel.length, total:c.total };
      }
      render();
    },
    confirmTripBooking(tripId){ const t=state.trips.find(x=>x.id===tripId); const u=me(); const conf=ui.tripConfirm[tripId];
      if (!t || !conf) return;
      if (iAmSuspended()){ delete ui.tripConfirm[tripId]; ui.confirm=null; alert(SUSP_MSG); render(); return; }
      // v28: the driver may have been suspended after the confirm screen opened
      const drv = state.users.find(x=>x.id===t.driverId);
      if (drv && drv.status==='suspended'){ delete ui.tripConfirm[tripId]; ui.confirm=null; alert('هذه الرحلة غير متاحة للحجز حالياً'); render(); return; }
      /* v45 (Stage 13, أ3/أ4): the segment + seat selection the
         passenger settled on the confirmation screen. Defaults are
         the pre-Stage-13 booking exactly: the full route, no seat
         numbers (the server auto-assigns the lowest free seats). */
      const cTrip = (ui.confirm && ui.confirm.kind==='trip' && ui.confirm.tripId===tripId) ? ui.confirm : null;
      const segBoard = (cTrip && cTrip.board) || t.fromId;
      const segAlight = (cTrip && cTrip.alight) || t.toId;
      const selSeats = (cTrip && Array.isArray(cTrip.seatNumbers)) ? cTrip.seatNumbers.slice() : [];
      const seats = selSeats.length ? selSeats.length : conf.seats;
      const pts = tripPoints(t);
      const bi = pts.indexOf(segBoard), ai = pts.indexOf(segAlight);
      if (bi < 0 || ai <= bi){ delete ui.tripConfirm[tripId]; ui.confirm=null; alert('لا يمكن إتمام الحجز: مقطع غير صالح على مسار الرحلة'); render(); return; }
      if (selSeats.length){
        // a chosen seat that was taken since the map rendered: keep
        // the screen open, drop the selection, let him re-pick.
        if (REF.tripsMoney.seatMapOk && selSeats.some(s => seatTakenOn(seatMapRows(t.id), s, bi, ai))){
          cTrip.seatNumbers = []; alert('أحد المقاعد المختارة لم يعد متاحاً على هذا المقطع — أعد الاختيار من خريطة المقاعد'); render(); return;
        }
      } else if (segBoard===t.fromId && segAlight===t.toId){
        const check=P.canBookSeats(t, seats); // re-validate: seats may have been taken since step 1
        if (!check.ok){ delete ui.tripConfirm[tripId]; ui.confirm=null; alert('لا يمكن إتمام الحجز: '+check.reason); render(); return; }
      } else if (REF.tripsMoney.seatMapOk && freeSeatsFor(t, bi, ai).length < seats){
        delete ui.tripConfirm[tripId]; ui.confirm=null; alert('لا يمكن إتمام الحجز: المقاعد غير متاحة على هذا المقطع'); render(); return;
      }
      const seatsTotal=(t.bookedSeats||0)+(t.availableSeats||0);
      const price=P.computeTripPrice({ fromId:segBoard, toId:segAlight, seats, pickupZone:zoneById(baseZoneId(segBoard)), dropoffZone:zoneById(baseZoneId(segAlight)), settings:S() });
      // v28: the payment method chosen on the confirmation screen. كاش (the
      // default) creates EXACTLY the historical record; كليك mirrors the
      // submitBook CliQ handling (pending_driver_confirmation + ONE payment
      // record) — the fare still flows passenger → driver directly.
      const payM = (ui.confirm && ui.confirm.kind==='trip' && ui.confirm.tripId===tripId && ui.confirm.paymentMethod==='cliq') ? 'cliq' : 'cash';
      const bk = { id:uid('booking'), clientKey:'ck-booking-'+crypto.randomUUID(), passengerId:u.id, passengerName:u.name, passengerPhone:u.phone, tripId:t.id, driverId:t.driverId,
        fromId:segBoard, toId:segAlight, pickupZoneId:baseZoneId(segBoard), dropoffZoneId:baseZoneId(segAlight), pickupType:'center', pickupAddress:'',
        datetime:t.datetime, seats, status:'accepted', paymentMethod:payM, triedDriverIds:[], price_snapshot:P.createPriceSnapshot(price),
        boardIdx:bi, alightIdx:ai, seatNumbers:selSeats.slice() };
      hideClientKey(bk, bk.clientKey);
      if (payM==='cliq') bk.paymentStatus='pending_driver_confirmation';
      /* v36 (Stage 4): the server price is authoritative — book_trip_seats
         re-prices from the centres (geoCharge 0, audit C8 preserved) and
         returns the total + the atomic seats_taken; the blob snapshot keeps
         the client price as the provisional hint until the RPC total lands.
         Two concurrent bookings for the last seat serialise server-side
         (row lock): the loser is rejected and nothing is mirrored.
         v45 (Stage 13): the RPC also re-validates the segment + the
         seat numbers under the same lock and returns the seats it
         actually assigned (seat_numbers) — the server's word wins
         over the map the passenger saw. */
      const finish = (serverRes) => {
        if (serverRes){
          bk.tableAppId = serverRes.booking_app_id;
          bk.price_snapshot = Object.assign({}, bk.price_snapshot, { total: serverRes.total });
          if (Array.isArray(serverRes.seat_numbers)) bk.seatNumbers = serverRes.seat_numbers.slice();
          if (serverRes.board_idx!=null) bk.boardIdx = serverRes.board_idx;
          if (serverRes.alight_idx!=null) bk.alightIdx = serverRes.alight_idx;
          t.bookedSeats = serverRes.seats_taken; t.availableSeats = Math.max(0, seatsTotal - serverRes.seats_taken);
          if (t.availableSeats<=0) t.status='full';
        } else { t.bookedSeats += seats; t.availableSeats -= seats; if (t.availableSeats<=0) t.status='full'; }
        state.bookings.unshift(bk);
        if (payM==='cliq') addPayment('booking', bk.id, bk.price_snapshot.total, 'cliq', 'pending_driver_confirmation', 'passenger_to_driver');
        delete ui.tripConfirm[tripId];
        ui.confirm = null;
        audit(u.name, `حجز ${seats} مقعد في رحلة منشورة ${t.id}`); ui.tab='mybookings'; render();
      };
      if (tmLoaded()){
        tmCall('book_trip_seats', { p_trip: t.tableAppId || t.id, p_seats: seats, p_pay: payM, p_key: bk.clientKey, p_seat_numbers: selSeats.length ? selSeats : null, p_board: segBoard, p_alight: segAlight }, {
          ok: res => { finish(res); tmRefresh(); },
          reject: () => { delete ui.tripConfirm[tripId]; ui.confirm = null; alert('لا يمكن إتمام الحجز: المقاعد غير متاحة أو الرحلة مغلقة'); render(); },
          fallback: connFail });
        return;
      }
      connFail();
    },
    /* ---------- v44 (Stage 12): whole-car private booking + waitlist ----------
       The two owner-approved additions (backend/stage12). The private
       booking books the trip's ENTIRE car at the flat admin price
       (settings.private_booking_price) — never seats × fare — and the
       waitlist queues a passenger for a full trip; both execute ONLY
       through their guarded RPCs via tmCall (server rejection = alert +
       NO local write; pre-cutover 404 = connFail, exactly like every
       Stage 4+ write — there is no legacy path for either). */
    bookTripPrivate(tripId){ const t=state.trips.find(x=>x.id===tripId); if(!t) return;
      if (iAmSuspended()){ alert(SUSP_MSG); return; }
      const drv = state.users.find(x=>x.id===t.driverId);
      if (drv && drv.status==='suspended'){ alert('هذه الرحلة غير متاحة للحجز حالياً'); return; }
      if ((t.bookedSeats||0) > 0){ alert('الحجز الخاص متاح فقط عندما تكون السيارة شاغرة بالكامل — هذه الرحلة عليها حجوزات بالفعل'); return; }
      if (bookingClosedFor(t)){ alert('أُغلق الحجز على هذه الرحلة — الانطلاق قريب'); return; }
      const price = privatePriceOf(t);
      ui.confirm = { kind:'private', tripId, seats: t.vehicleCapacity, total: price.total, price, paymentMethod:'cash', holdUntil:Date.now()+5*60*1000 };
      ui.tab = 'confirm';
      render();
    },
    confirmPrivateBooking(tripId){ const t=state.trips.find(x=>x.id===tripId); const u=me();
      if (!t || !u) return;
      if (iAmSuspended()){ ui.confirm=null; alert(SUSP_MSG); render(); return; }
      const drv = state.users.find(x=>x.id===t.driverId);
      if (drv && drv.status==='suspended'){ ui.confirm=null; alert('هذه الرحلة غير متاحة للحجز حالياً'); render(); return; }
      if (t.status !== 'open' || (t.bookedSeats||0) > 0){ ui.confirm=null; alert('تعذّر إتمام الحجز الخاص: السيارة لم تعد شاغرة بالكامل أو الرحلة مغلقة'); render(); return; }
      const payM = (ui.confirm && ui.confirm.kind==='private' && ui.confirm.tripId===tripId && ui.confirm.paymentMethod==='cliq') ? 'cliq' : 'cash';
      const price = privatePriceOf(t);
      const bk = { id:uid('booking'), clientKey:'ck-booking-'+crypto.randomUUID(), passengerId:u.id, passengerName:u.name, passengerPhone:u.phone, tripId:t.id, driverId:t.driverId,
        fromId:t.fromId, toId:t.toId, pickupZoneId:baseZoneId(t.fromId), dropoffZoneId:baseZoneId(t.toId), pickupType:'center', pickupAddress:'',
        datetime:t.datetime, seats:t.vehicleCapacity, status:'accepted', paymentMethod:payM, triedDriverIds:[], price_snapshot:P.createPriceSnapshot(price), isPrivate:true };
      hideClientKey(bk, bk.clientKey);
      if (payM==='cliq') bk.paymentStatus='pending_driver_confirmation';
      /* The server is authoritative: book_trip_private (s2) re-checks the
         empty car under the trip row lock, charges the settings flat
         price and flips the trip full atomically. A rejection (car no
         longer empty, close window, mode) writes NOTHING locally. */
      const finish = (serverRes) => {
        bk.tableAppId = serverRes.booking_app_id;
        bk.price_snapshot = Object.assign({}, bk.price_snapshot, { total: serverRes.total });
        t.bookedSeats = serverRes.seats_taken; t.availableSeats = 0; t.status = 'full';
        state.bookings.unshift(bk);
        if (payM==='cliq') addPayment('booking', bk.id, bk.price_snapshot.total, 'cliq', 'pending_driver_confirmation', 'passenger_to_driver');
        ui.confirm = null;
        audit(u.name, `حجز خاص (سيارة كاملة) في رحلة منشورة ${t.id}`); ui.tab='mybookings'; render();
      };
      if (tmLoaded()){
        tmCall('book_trip_private', { p_trip: t.tableAppId || t.id, p_pay: payM, p_key: bk.clientKey }, {
          ok: res => { finish(res); tmRefresh(); },
          reject: () => { ui.confirm = null; alert('تعذّر إتمام الحجز الخاص: السيارة لم تعد شاغرة بالكامل أو الرحلة مغلقة'); render(); },
          fallback: connFail });
        return;
      }
      connFail();
    },
    joinWaitlist(tripId){ const t=state.trips.find(x=>x.id===tripId); if(!t) return;
      if (iAmSuspended()){ alert(SUSP_MSG); return; }
      const input=document.getElementById('wl-'+tripId);
      const seats=parseInt(input?input.value:'1',10) || 1;
      if (tmLoaded()){
        tmCall('join_waitlist', { p_trip: t.tableAppId || t.id, p_seats: seats }, {
          ok: res => { alert(res && res.duplicate ? 'أنت مسجّل في قائمة انتظار هذه الرحلة أصلاً' : 'تم تسجيلك في قائمة الانتظار — سنعلمك فور توفر مقعد'); tmRefresh(); },
          reject: (err) => {
            const m = String((err && err.message) || err || '');
            if (m.indexOf('seats available') >= 0) alert('توجد مقاعد متاحة الآن في هذه الرحلة — احجزها مباشرة من بطاقة الرحلة');
            else if (m.indexOf('already booked') >= 0) alert('لديك حجز قائم على هذه الرحلة أصلاً');
            else if (m.indexOf('own trip') >= 0) alert('لا يمكنك الانضمام لقائمة انتظار رحلتك أنت');
            else if (m.indexOf('trip gone') >= 0 || m.indexOf('not waitlistable') >= 0) alert('هذه الرحلة لم تعد متاحة لقائمة الانتظار');
            else alert('تعذّر الانضمام لقائمة الانتظار — حاول مجدداً');
          },
          fallback: connFail });
        return;
      }
      connFail();
    },
    leaveWaitlist(tripId){ const t=state.trips.find(x=>x.id===tripId); if(!t) return;
      if (tmLoaded()){
        tmCall('leave_waitlist', { p_trip: t.tableAppId || t.id }, {
          ok: () => { tmRefresh(); },
          reject: () => alert('تعذّر إلغاء الانتظار — حاول مجدداً'),
          fallback: connFail });
        return;
      }
      connFail();
    },
    /* ---------- Booking confirmation screen (v28, owner's Uber/Careem order) ----------
       The results «تأكيد الطلب» button no longer creates the booking inline:
       it opens the full-screen «أكّد التفاصيل» view (route map + bottom
       sheet). The screen's payment chips write into the draft; its primary
       button runs the EXISTING executor (A.confirmRequest → A.submitBook),
       so the created record is byte-identical to the old inline confirm. */
    openConfirmRequest(){ const u = me(); if (!u) return;
      if (iAmSuspended()){ alert(SUSP_MSG); return; }
      captureBookForm();
      const v = bookFormValues();
      ui.confirm = { kind:'request', paymentMethod: v.paymentMethod==='cliq' ? 'cliq' : 'cash' };
      ui.tab = 'confirm';
      render(); },
    /* Payment chips on the confirmation sheet (كاش default). For a request
       the choice is written back into the booking form state at execute time
       (confirmExecute); for a trip it rides the draft into confirmTripBooking. */
    confirmPay(method){ const c = ui.confirm; if (!c) return;
      c.paymentMethod = method === 'cliq' ? 'cliq' : 'cash'; render(); },
    /* The request branch of the confirmation screen's primary button: apply
       the sheet's payment choice to the form state, then run the unchanged
       executor. (The trip branch calls A.confirmTripBooking directly.) */
    confirmExecute(){ const c = ui.confirm; if (!c || c.kind!=='request') return;
      const v = bookFormValues(); v.paymentMethod = c.paymentMethod;
      // The sheet's choice is authoritative: mirror it into any live bk-pay
      // field too, so confirmRequest's form capture can never resurrect a
      // stale payment method over it.
      const payEl = document.getElementById('bk-pay'); if (payEl) payEl.value = c.paymentMethod;
      ui.confirm = null;
      A.confirmRequest(); },

    /* ---------- Driver ---------- */
    applyDriver(ev){ ev.preventDefault(); const f=ev.target, u=me();
      u.driver = { verification:'pending', baseCenterId:f.baseCenterId.value, zonesServed:[], accepting:false, rating:null, ratingCount:0, acceptsParcels:true,
        vehicle:{ make:f.make.value.trim(), plate:f.plate.value.trim(), year:parseInt(f.year.value,10)||2020, capacity:Math.min(seatCap(), parseInt(f.capacity.value,10)||seatCap()) },
        docs:{ idNumber:f.idNumber.value.trim(), licenseNo:f.licenseNo.value.trim(), licenseExpiry:f.licenseExpiry.value, vehicleLicenseExpiry:f.vehicleLicenseExpiry.value },
        subscription:null };
      // Uploaded images (final spec batch): personal photo + document scans, attached
      // beforehand via A.attachDriverDoc / the form's file inputs (pendingUploads).
      const uploads = pendingUploads; pendingUploads = {};
      /* v35 (Stage 3): driver images go to the private Storage bucket —
         the blob keeps only 'storage:' markers and the tables keep the
         object paths (driver_profiles.photo_path / documents.file_ref);
         the vehicle + profile + 4 document rows are inserted alongside
         (the blob application is the fallback when the identity tables
         are not loaded, in which case images stay base64 in the blob). */
      if (REF.identity && REF.identity.loaded){
        const paths = {};
        const jobs = ['photo','license','vehicleLicense','insurance'].map(k => {
          if (!uploads[k]) return Promise.resolve();
          return uploadIdentityImage(k==='photo' ? 'driver-photo' : 'doc-' + k, uploads[k]).then(p => { paths[k] = p; }).catch(()=>{});
        });
        Promise.all(jobs).then(() => {
          if (paths.photo) u.driver.photo = 'storage:barq-identity/' + paths.photo;
          u.driver.docs.images = { license: paths.license ? 'storage:barq-identity/' + paths.license : '', vehicleLicense: paths.vehicleLicense ? 'storage:barq-identity/' + paths.vehicleLicense : '', insurance: paths.insurance ? 'storage:barq-identity/' + paths.insurance : '' };
          const row = identityRowFor(u.id);
          if (row){
            sbRest('POST', 'vehicles', { owner_user_id: row.id, make: u.driver.vehicle.make, plate: u.driver.vehicle.plate, year: u.driver.vehicle.year, capacity: u.driver.vehicle.capacity }, { Prefer: 'return=representation' })
              .then(vRows => {
                const veh = Array.isArray(vRows) ? vRows[0] : null;
                return sbRest('POST', 'driver_profiles', { user_id: row.id, verification: 'pending', base_center_id: u.driver.baseCenterId, vehicle_id: veh ? veh.id : null, zones_served: [], accepting: false, rating: null, cliq_alias: '', photo_path: paths.photo || null, accepts_parcels: true, max_parcel_size: 'large', max_parcel_weight_kg: null, localities_served: [] });
              })
              .then(() => Promise.all([
                { driver_id: row.id, kind: 'national_id', number: u.driver.docs.idNumber || null, expiry_date: null, file_ref: null, status: 'pending' },
                { driver_id: row.id, kind: 'driver_license', number: u.driver.docs.licenseNo || null, expiry_date: u.driver.docs.licenseExpiry || null, file_ref: paths.license || null, status: 'pending' },
                { driver_id: row.id, kind: 'vehicle_license', number: null, expiry_date: u.driver.docs.vehicleLicenseExpiry || null, file_ref: paths.vehicleLicense || null, status: 'pending' },
                { driver_id: row.id, kind: 'other', number: null, expiry_date: null, file_ref: paths.insurance || null, status: 'pending' }
              ].map(d => sbRest('POST', 'documents', d).catch(()=>null)))).catch(()=>{});
          }
          audit(u.name,'تقديم طلب تسجيل سائق (قيد التحقق)'); render();
        });
        return;
      }
      if (uploads.photo) u.driver.photo = uploads.photo;
      u.driver.docs.images = { license: uploads.license||'', vehicleLicense: uploads.vehicleLicense||'', insurance: uploads.insurance||'' };
      audit(u.name,'تقديم طلب تسجيل سائق (قيد التحقق)'); render();
    },
    publishTrip(ev){ ev.preventDefault(); const f=ev.target, u=me();
      if (iAmSuspended()){ alert(SUSP_MSG); return; } // suspended drivers cannot publish trips
      const cap = Math.min(seatCap(), u.driver.vehicle.capacity);
      const seats = parseInt(f.seats.value,10);
      if (seats>cap){ alert(`لا يمكن تجاوز سعة المركبة (${cap}) والحد الأعلى ${seatCap()}`); return; }
      if (f.fromId.value===f.toId.value){ alert('اختر وجهة مختلفة'); return; }
      /* v45 (Stage 13, أ5): the optional intermediate stops, in the
         form's field order — de-duplicated and stripped of the
         endpoints here; publish_trip re-validates them server-side
         (known centres only, no endpoint, no repeat) and writes
         them in the same transaction as the trip. */
      const stops = [f.stop1, f.stop2, f.stop3].map(x => (x && x.value) ? x.value : '').filter(Boolean)
        .filter((s, i, a) => a.indexOf(s) === i && s !== f.fromId.value && s !== f.toId.value);
      /* v46 (Stage 14, s6): the optional LOCALITY stop. The form
         sends {"locality_id": n}; publish_trip resolves the
         locality's effective centre server-side (the owner's
         nearest-centre fare rule) and snapshots it as the stop's
         pricing point — the local mirror computes the same value
         here for its point list, and pre-checks the collision the
         server would reject (effective centre = an endpoint or a
         chosen centre stop) with a plain explanation. */
      let locStop = null, locEff = null, locName = null;
      if (f.stopLoc && f.stopLoc.value !== '' && geoOn()){
        const it = (window.BARQ_GEO.flat || [])[parseInt(f.stopLoc.value, 10)];
        if (it){
          locEff = localityEffectiveCentre(it); locName = it.locality;
          if (!locEff){ alert('تعذّر تحديد أقرب مركز لهذا الحي — لا يمكن إضافته محطةً الآن'); return; }
          if (locEff === f.fromId.value || locEff === f.toId.value || stops.includes(locEff)){
            alert(`لا يمكن إضافة «${locName}» محطةً على هذه الرحلة: أقرب مركز إليها (${centerName(locEff)}) هو نفسه نقطة على المسار — الصعود منها يكون من نقطة ذلك المركز نفسها`); return; }
          locStop = { locality_id: it.id };
        }
      }
      const rpcStops = locStop ? stops.concat([locStop]) : stops;
      /* v36 (Stage 4): clientKey is the publish_trip idempotency key — a
         retried submit returns the existing trip instead of publishing
         twice. The table row is created first (RPC); the blob trip is the
         mirror and keeps the server app id for the overlay. */
      const trip = { id:uid('trip'), clientKey:'ck-trip-'+crypto.randomUUID(), driverId:u.id, fromId:f.fromId.value, toId:f.toId.value, datetime:f.datetime.value,
        vehicleCapacity:cap, bookedSeats:0, availableSeats:seats, status:'open',
        stops: locEff ? stops.concat([locEff]) : stops,
        stopLabels: stops.map(id => centerName(id)).concat(locName ? [locName] : []),
        parcelLimit: Math.max(0, Math.min(4, parseInt(f.parcelLimit && f.parcelLimit.value, 10) || 0)), acceptsParcels: (parseInt(f.parcelLimit && f.parcelLimit.value, 10) || 0) > 0 }; // per-trip parcels choice (spec scenario 2, step 6) — the form checkbox defaults to the driver's global acceptsParcels setting
      hideClientKey(trip, trip.clientKey);
      const finish = () => { state.trips.unshift(trip); audit(u.name,'نشر رحلة جديدة'); ui.tab='mytrips'; render(); };
      if (tmLoaded()){
        tmCall('publish_trip', { p_from_center:trip.fromId, p_to_center:trip.toId, p_trip_at:trip.datetime, p_seats:seats, p_accepts_parcels:trip.acceptsParcels, p_client_key:trip.clientKey, p_stops: rpcStops.length ? rpcStops : null }, {
          ok: res => { trip.tableAppId = res.trip_app_id; try{ sbRest('PATCH','trips?app_id=eq.'+encodeURIComponent(res.trip_app_id),{parcel_limit:trip.parcelLimit}).catch(()=>{}); }catch(e){} finish(); },
          reject: () => alert('تعذّر نشر الرحلة — تحقق من البيانات (المسار/المقاعد/الاشتراك) وحاول مجدداً'),
          fallback: connFail });
        return;
      }
      connFail();
    },
    /* OPEN dispatch: the first eligible driver to accept wins the request. */
    driverAccept(id){ const b=state.bookings.find(x=>x.id===id); const u=me(); if(!b) return;
      if (iAmSuspended()){ alert(SUSP_MSG); return; } // suspended drivers receive/accept NO new requests
      if (b.status==='accepted' && b.driverId===u.id) return; // already mine
      const isAssignedMine = b.status==='assigned' && b.driverId===u.id;
      if (isAssignedMine && !tmLoaded()){ connFail(); return; } // v38: tables not loaded — no local accept exists
      if (!isAssignedMine){
        if (b.status!=='pending_dispatch' || b.driverId){ alert('عذراً — هذا الطلب لم يعد متاحاً (قبله سائق آخر أو تغيّرت حالته)'); render(); return; }
        if (!driverSeesRequest(u, b)){ alert('هذا الطلب غير متاح لك حالياً (غير مطابق لشروط التوزيع أو سبق أن رفضته)'); return; }
      }
      /* v36 (Stage 4): accept_booking is the atomic open-dispatch claim —
         the first eligible driver wins; the loser is rejected server-side
         and the blob is untouched. */
      const finish = () => { b.driverId=u.id; b.status='accepted';
        audit(u.name, `قبول حجز ${id} — أول قبول في التوزيع المفتوح (أصبح الحجز لهذا السائق واختفى من قوائم البقية)`); render(); };
      if (tmLoaded()){
        tmCall('accept_booking', { p_booking: b.tableAppId || b.id }, {
          ok: finish,
          reject: () => alert('عذراً — هذا الطلب لم يعد متاحاً (قبله سائق آخر أو تغيّرت حالته)'),
          fallback: connFail });
        return;
      }
      connFail(); },
    /* v41 (Stage 9, PRD §6.6 driver_approval mode): the trip driver
       approves a seat booking that book_trip_seats created for him in
       'awaiting_driver'. The approval is the reveal moment — the RPC
       fills the passenger contact columns server-side; the mirror
       flips the status and tmRefresh brings the full party row (with
       contacts) from the table. */
    approveTripBooking(id){ const b=state.bookings.find(x=>x.id===id); const u=me(); if(!b||!u) return;
      if (iAmSuspended()){ alert(SUSP_MSG); return; }
      if (b.status!=='awaiting_driver' || b.driverId!==u.id){ alert('هذا الحجز ليس بانتظار موافقتك'); render(); return; }
      const finish = () => { b.status='accepted'; audit(u.name, `موافقة على حجز رحلة منشورة ${id}`); render(); tmRefresh(); };
      if (tmLoaded()){
        tmCall('approve_trip_booking', { p_booking: b.tableAppId || b.id }, {
          ok: finish,
          reject: () => alert('تعذّرت الموافقة على الحجز — حاول مجدداً'),
          fallback: connFail });
        return;
      }
      connFail(); },
    /* v41 (Stage 9): declining an awaiting booking cancels it and the
       RPC returns the reserved seats to the trip in the same
       transaction; the mirror frees them locally like cancel does. */
    declineTripBooking(id){ const b=state.bookings.find(x=>x.id===id); const u=me(); if(!b||!u) return;
      if (b.status!=='awaiting_driver' || b.driverId!==u.id){ alert('هذا الحجز ليس بانتظار موافقتك'); render(); return; }
      const finish = () => { b.status='cancelled'; releaseTripSeats(b); audit(u.name, `رفض حجز رحلة منشورة ${id} — عادت المقاعد إلى الرحلة`); render(); tmRefresh(); };
      if (tmLoaded()){
        tmCall('decline_trip_booking', { p_booking: b.tableAppId || b.id }, {
          ok: finish,
          reject: () => alert('تعذّر رفض الحجز — حاول مجدداً'),
          fallback: connFail });
        return;
      }
      connFail(); },
    /* Rejecting excludes ONLY the rejecter (triedDriverIds) — the request stays
       open for every other eligible driver; it becomes no_driver only when no
       eligible driver remains. */
    driverReject(id){ const b=state.bookings.find(x=>x.id===id); if(!b) return;
      /* v36 (Stage 4): reject_booking appends the caller to tried_driver_ids
         and clears the driver; p_no_driver is the client's dispatch outcome
         (no eligible driver remains once the rejecter is excluded). */
      const finish = (serverStatus) => {
        b.triedDriverIds=[...(b.triedDriverIds||[]), me().id];
        if (b.status==='pending_dispatch' || b.status==='assigned'){ b.driverId=null; if (serverStatus) b.status=serverStatus; else runDispatch(b); }
        // Rejected by ALL eligible drivers -> the passenger is told in-app.
        audit(me().name, `رفض حجز ${id} — استُبعد الرافض فقط وبقي الطلب مفتوحاً للبقية: ${b.status}`); render();
      };
      if (tmLoaded()){
        const ranked = D.rankDrivers(dispatchPool(), dispatchRequest(b), [...(b.triedDriverIds||[]), me().id]);
        tmCall('reject_booking', { p_booking: b.tableAppId || b.id, p_no_driver: !ranked.length }, {
          ok: res => finish(res && res.status),
          reject: () => alert('تعذّر تسجيل الرفض — حاول مجدداً'),
          fallback: connFail });
        return;
      }
      connFail(); },
    /* v32 (audit C1/D6/F6): actor + status gate. ONLY the assigned driver
       (or an admin) may complete, ONLY from accepted/assigned, and NEVER
       when the actor is the booking's own passenger — pre-v32 a passenger
       could complete his own trip from the console and mint the driver's
       commission + his own trip points for a ride that never happened, and
       a CANCELLED booking could be resurrected into 'completed'. */
    completeBooking(id){ const b=state.bookings.find(x=>x.id===id); const u=me(); if(!b || !u) return;
      if (b.status==='completed') return; // idempotent — a second completion must not double the commission or the trip points
      if (!['accepted','assigned','boarded'].includes(b.status)) return; // no resurrection of cancelled/pending bookings (v43: 'boarded' completes too — s2)
      if (b.passengerId===u.id) return; // never complete your own passenger trip
      if (!(u.role==='admin' || b.driverId===u.id)) return; // assigned driver or admin only
      /* v36 (Stage 4): complete_booking does it all in ONE server
         transaction — per-seat commission + cash fare record + points +
         notification. The points are written by the RPC itself (it cannot
         go through award_points, which authorises a driver only via the
         BLOB booking), so the client awards them ONLY as the blob mirror,
         with {skipRpc:true}, and only when the RPC says points_awarded. */
      const applyMirror = (serverRes) => {
        b.status='completed';
        /* v37: complete_booking notifies the passenger server-side — the
           local notify() runs ONLY on the blob fallback (serverRes null),
           or the passenger would get the same event twice. */
        const commAmt = b.isPrivate ? 0 : addCommission('passenger', id, b.driverId, b.seats||1); // v32: per-SEAT commission (C3), idempotent (C4); v50 (Stage 18): private (whole-car) bookings carry NO commission — owner ruling 2026-12-06, the mirror must not mint one either
        if (serverRes && serverRes.commission_ref){ const crow = state.commissions.find(c=>c.kind==='passenger'&&c.refId===id); if (crow) crow.refCode = serverRes.commission_ref; }
        // Payment handshake (v23): completion alone does NOT settle the fare. The
        // booking enters/stays 'pending_driver_confirmation' (unless the driver
        // already approved receipt) and its ONE payment record mirrors that —
        // for cash this replaces the old instant 'paid_to_driver' record; for CliQ
        // it is the same pending record the submit already created (no duplicate).
        if (b.paymentStatus!=='confirmed') b.paymentStatus='pending_driver_confirmation';
        syncBookingPaymentRecord(b);
        // Loyalty (v23): +pointsPerTrip to the PASSENGER, exactly once per booking
        // (awardPoints guards by refId). Parcels never earn trip points.
        const tp = Number(S().pointsPerTrip)||0;
        if (serverRes && serverRes.points_awarded && tp>0) awardPoints(b.passengerId, tp, 'رحلة مكتملة', b.id, { skipRpc:true });
        audit(u.name, b.isPrivate ? `إكمال حجز خاص ${id} (السيارة كاملة — بدون عمولة)` : `إكمال حجز ${id} وتسجيل عمولة ${commAmt} د.أ (${b.seats||1} راكب × ${S().commissionPerPassenger} د.أ)`); render();
        if (serverRes) tmRefresh();
      };
      if (tmLoaded()){
        tmCall('complete_booking', { p_booking: b.tableAppId || b.id }, {
          ok: res => applyMirror(res),
          reject: () => alert('تعذّر إكمال الحجز — تحقق من الحالة وحاول مجدداً'),
          fallback: connFail });
        return;
      }
      connFail(); },
    /* Payment handshake — PASSENGER side (v23): «تم الدفع». The passenger states
       he handed/transferred the fare (cash in hand, or CliQ to the driver's own
       alias). Sets paymentPassengerMarkedAt and moves the booking to
       'pending_driver_confirmation' — the fare counts as settled ONLY when the
       driver approves it (confirmPaymentReceived). Works for both methods. */
    markBookingPaid(id){ const u=me(); const b=state.bookings.find(x=>x.id===id);
      if (!b || !u || b.passengerId!==u.id || !b.price_snapshot) return;
      if (!['assigned','accepted','completed'].includes(b.status)) return;
      if (b.paymentStatus==='confirmed' || b.paymentPassengerMarkedAt) return; // already marked/settled — idempotent
      /* v36 (Stage 4): confirm_fare_payment 'mark_paid' stamps the passenger
         mark server-side; the fare settles ONLY when the driver confirms. */
      const finish = () => {
        b.paymentPassengerMarkedAt = nowISO();
        b.paymentStatus = 'pending_driver_confirmation';
        audit(u.name, `الراكب أكّد دفع أجرة حجز ${id} (${b.price_snapshot.total} د.أ — ${b.paymentMethod==='cliq'?'CliQ':'نقداً'}) — الحالة: بانتظار تأكيد السائق`);
        render();
      };
      if (tmLoaded()){
        tmCall('confirm_fare_payment', { p_booking: b.tableAppId || b.id, p_step: 'mark_paid' }, {
          ok: finish,
          reject: () => alert('تعذّر تأكيد الدفع — تحقق من حالة الحجز وحاول مجدداً'),
          fallback: connFail });
        return;
      }
      connFail(); },
    /* Payment handshake — DRIVER side (v23): «موافق — استلمت الدفع». The driver
       approves ONLY what he actually received (cash in hand or the CliQ transfer
       to his own alias). Sets paymentDriverConfirmedAt + paymentStatus
       'confirmed' and flips the booking's single payment record to 'confirmed'
       (confirmedAt/confirmedBy — the same fields the old CliQ confirm wrote).
       This is the generalized form of the old CliQ-only confirmation. */
    confirmPaymentReceived(id){ const u=me(); const b=state.bookings.find(x=>x.id===id);
      if (!b || !u || b.driverId!==u.id || !b.price_snapshot) return;
      if (b.paymentStatus==='confirmed') return; // already settled — idempotent
      /* v36 (Stage 4): confirm_fare_payment 'confirm' — the driver approves
         ONLY what he actually received. The server refuses the confirm when
         the passenger has not marked paid first, and for cash it confirms
         against the fare record complete_booking created. */
      const finish = () => {
        b.paymentDriverConfirmedAt = nowISO();
        b.paymentStatus = 'confirmed';
        syncBookingPaymentRecord(b);
        audit(u.name, `تأكيد استلام دفع الراكب لحجز ${id} (${b.price_snapshot.total} د.أ — ${b.paymentMethod==='cliq'?'CliQ إلى اسم CliQ الخاص بالسائق':'نقداً'}) — دفع راكب ← سائق مُسوّى`);
        render();
      };
      if (tmLoaded()){
        tmCall('confirm_fare_payment', { p_booking: b.tableAppId || b.id, p_step: 'confirm' }, {
          ok: () => { finish(); tmRefresh(); },
          reject: () => alert('تعذّر تأكيد الاستلام — يجب أن يؤكد الراكب الدفع أولاً'),
          fallback: connFail });
        return;
      }
      connFail(); },
    /* Driver enters/edits HIS OWN CliQ alias — this is what his passengers see after assignment */
    saveDriverCliq(ev){ ev.preventDefault(); const u=me(); const v=ev.target.driverCliq.value.trim();
      u.driver.driverCliqAlias=v;
      idPatchDriverProfile(u.id, { cliq_alias: v }); // v35: dual-write (the driver's own row; passenger reads keep the blob mirror until Stage 4)
      audit(u.name, `تحديث اسم CliQ الخاص بالسائق ${u.name}: ${v||'(حُذف)'}`); render();
      alert('تم حفظ اسم CliQ الخاص بك — سيظهر لركّابك بعد قبول طلباتهم ليحوّلوا لك الأجرة مباشرة.'); },
    /* Driver declares he transferred his platform dues (commissions) to the platform CliQ.
       INLINE amount entry on the dues card (the old version used native prompt(),
       which never appears in the live PWA/webview environment — the button looked
       dead). The amount is read from the #dues-amount input rendered on the card. */
    declareDuesPaid(){ const u=me(); const forSubscription = ui.duesMode==='renew';
      const owed=driverDuesOwed(u.id);
      if (!forSubscription && owed<=0){ alert('لا توجد مستحقات برق عليك حالياً'); return; }
      /* v32 (C6): the declaration cap is what remains DECLARABLE — confirmed
         and already-pending amounts are spoken for. The pending declaration
         itself does NOT reduce the owed balance (see driverDuesDeclared). */
      const declarable=driverDuesDeclarable(u.id);
      if (!forSubscription && declarable<=0){ alert('لديك إعلان تحويل سابق بانتظار تأكيد الإدارة — لا يمكنك إعلان مبلغ جديد حتى تُحسم الإعلانات المعلّقة'); return; }
      const input=document.getElementById('dues-amount');
      const amount=parseFloat(input?input.value:'');
      const refEl=document.getElementById('dues-ref');
      const providerRef=refEl?String(refEl.value||'').trim():'';
      const cap = forSubscription ? Number(S().subscriptionPrice) : declarable;
      if (isNaN(amount)||amount<=0||amount>cap){ alert('أدخل مبلغاً صحيحاً لا يتجاوز المبلغ المستحق'); return; }
      /* v36 (Stage 4): declare_dues REQUIRES the CliQ provider reference —
         an empty/missing reference is refused server-side, so the client
         refuses it first. The declaration does NOT reduce what is owed
         (v32 honest-dues rule); only an admin confirm settles it, FIFO. */
      if (tmLoaded() && !providerRef){ alert('أدخل مرجع تحويل CliQ (رقم العملية) — الإعلان بلا مرجع يُرفض'); return; }
      const finish = (serverRes) => {
        addPayment('dues', u.id, P.round2(amount), 'cliq', 'pending_admin_confirmation', 'driver_to_platform');
        const p = state.payments[0];
        if (p){ p.providerRef = providerRef || null; p.forSubscription = forSubscription; if (serverRes){ p.id = serverRes.payment_app_id; p.tableAppId = serverRes.payment_app_id; } }
        ui.duesMode = null;
        audit(u.name, `إعلان تحويل مستحقات برق عبر CliQ: ${P.round2(amount)} د.أ إلى CliQ الإدارة/المنصة — الحالة pending_admin_confirmation (بانتظار تأكيد الإدارة)`); render();
        alert('تم تسجيل إعلان التحويل — سيظهر «مؤكداً» بعد أن تؤكد الإدارة استلامه.');
      };
      if (tmLoaded()){
        tmCall('declare_dues', { p_amount: P.round2(amount), p_provider_ref: providerRef }, {
          ok: res => { finish(res); tmRefresh(); },
          reject: () => alert('تعذّر تسجيل الإعلان — تحقق من المبلغ ومرجع التحويل'),
          fallback: connFail });
        return;
      }
      /* v39 (Stage 7): was finish(null) — a blob-era local-only write.
         Tables-not-loaded now fails honestly via connFail(), like
         every other handler. */
      connFail(); },
    toggleAccepting(){ const u=me(); u.driver.accepting=!u.driver.accepting; idPatchDriverProfile(u.id, { accepting: u.driver.accepting }); render(); },
    /* v32 (audit F2/D14): renewal is a DECLARATION, not a self-grant.
       Pre-v32 one click recorded a paid month as 'received' — no money, no
       proof, no admin step — and it also SHORTENED an active subscription
       (C5). Now the driver declares a CliQ transfer of the subscription
       price; the subscription itself changes ONLY when the admin confirms
       the payment (A.confirmCliqPayment → applyPaidSubscription, which
       extends from max(current end, today), so paid days are never lost).
       One pending declaration at a time. */
    renewSub(){ const u=me(); if(!u || !u.driver) return;
      if (iAmSuspended()){ alert(SUSP_MSG); return; }
      const s=S();
      const pending = state.payments.find(p=>((p.kind==='subscription') || (p.kind==='dues' && p.forSubscription)) && p.refId===u.id && p.status==='pending_admin_confirmation');
      if (pending){ alert('لديك إعلان تجديد اشتراك بانتظار تأكيد الإدارة — لن يُفعَّل التجديد حتى تؤكد الإدارة استلام التحويل'); return; }
      /* v36 (Stage 4): Stage 4 has NO subscription-declare RPC — a renewal
         is declared through declare_dues, which REQUIRES the CliQ provider
         reference. There is no reference field on this home-screen button,
         so the renewal is declared from the dues card instead (it carries
         the amount + reference inputs and the renewal mode). */
      if (tmLoaded()){
        ui.duesMode = 'renew'; ui.tab = 'dues'; render();
        alert('لتجديد الاشتراك: حوّل '+s.subscriptionPrice+' د.أ عبر CliQ إلى إدارة برق، ثم أعلن التحويل مع مرجع العملية من شاشة «مستحقاتي».');
        return;
      }
      connFail(); },

    /* ---------- Parcels ---------- */
    parcelFieldChange(){ captureParcelForm(); ui.parcelPrice=null; const el=document.getElementById('pc-pricebox'); if(el) el.innerHTML=''; },
    parcelRouteChange(which){ const cur=captureParcelForm();
      if (which==='from') fixZoneForCenter(cur, 'pickupZoneId', cur.fromId);
      else fixZoneForCenter(cur, 'deliveryZoneId', cur.toId);
      if (geoOn()){
        if (which==='from') cascadePreselect(cur, 'pickup', cur.fromId);
        else cascadePreselect(cur, 'delivery', cur.toId);
      }
      ui.parcelPrice=null; render(); },
    /* v17 cascade for the parcel form — same contract as bookCascade. */
    parcelCascade(which, level){ const cur=captureParcelForm();
      cascadeResetBelow(cur, which, level);
      ui.parcelPrice=null; render(); },
    previewParcel(){
      const cur = captureParcelForm(); // capture FIRST — render() restores from ui.parcelForm, text fields included
      ui.parcelPrice = P.computeParcelPrice({ fromId:cur.fromId, toId:cur.toId, size:cur.size,
        weightKg:parseFloat(cur.weightKg)||0, settings:S() });
      render();
    },
    submitParcel(ev){ ev.preventDefault(); const f=ev.target, u=me();
      if (iAmSuspended()){ alert(SUSP_MSG); return; } // suspended passengers cannot create parcels
      const v = P.validateParcelDescription(f.description.value);
      if (!v.ok){ alert('تم رفض الطلب: الوصف يحتوي على مواد محظورة ('+v.matched.join('، ')+'). يمنع نقل المواد المحظورة أو غير المسموح بها.'); return; }
      // Prohibited-items acknowledgment (final spec batch): the real form always renders
      // the checkbox and submission is blocked while it is unticked. (Submissions built
      // without the field — legacy stubs — skip this gate.)
      if (f.ackProhibited && !f.ackProhibited.checked){ alert('يجب الإقرار بأن الأمانة لا تحتوي أي مواد ممنوعة قبل إرسال الطلب'); return; }
      if (f.fromId.value===f.toId.value){ alert('اختر وجهة مختلفة'); return; }
      // Final price ALWAYS computed here from the actual submitted values — preview is advisory only.
      const price = P.computeParcelPrice({ fromId:f.fromId.value, toId:f.toId.value, size:f.size.value, weightKg:parseFloat(f.weightKg.value)||0, settings:S() });
      ui.parcelPrice=null;
      const pf = parcelFormValues(); // uploaded photo lives in the preserved form state (parcelPhotoInput)
      // v17: cascade paths are stored on the parcel like on bookings (parcel
      // PRICING itself stays size/weight-based, as before — zones/paths are
      // location data for dispatch and display, not price inputs, for parcels).
      const pickPath = formPath(f, pf, 'pickup'), delPath = formPath(f, pf, 'delivery');
      const created = { id:uid('parcel'), clientKey:'ck-parcel-'+crypto.randomUUID(), senderId:u.id, senderName:u.name, driverId:null, fromId:f.fromId.value, toId:f.toId.value,
        pickupZoneId: pickPath ? null : (f.pickupZoneId ? f.pickupZoneId.value : (pf.pickupZoneId||null)),
        deliveryZoneId: delPath ? null : (f.deliveryZoneId ? f.deliveryZoneId.value : (pf.deliveryZoneId||null)),
        pickupPath:pickPath, deliveryPath:delPath, pickupLocality:pickPath?pickPath.locality:null, deliveryLocality:delPath?delPath.locality:null,
        size:f.size.value, weightKg:parseFloat(f.weightKg.value)||0,
        description:f.description.value.trim(), category: f.category ? f.category.value : 'طرد عام',
        pickupLat:null, pickupLng:null, deliveryLat:null, deliveryLng:null, // v26: no map pins — cascade path + address text are the location data
        photoName: pf.photoName || (f.photoName ? (f.photoName.value||'').trim() : ''), photo: pf.photoData || '',
        recipientName:f.recipientName.value.trim(),
        recipientPhone:f.recipientPhone.value.trim(), status:'pending', pickupProof:null, deliveryProof:null, proofCode:null,
        price_snapshot:P.createPriceSnapshot(price) };
      hideClientKey(created, created.clientKey);
      /* v36 (Stage 4): submit_parcel prices server-side and generates TWO
         distinct codes — the pickup code and the delivery code — returned
         ONLY to the sender (this RPC response). The provisional client code
         above is never shown when the tables are loaded; the server codes
         replace it in the mirror, and the server total replaces the client
         price. Proof-code VALUES are never written to the audit log. */
      const finish = (serverRes) => {
        if (serverRes){
          created.tableAppId = serverRes.parcel_app_id;
          created.proofCode = serverRes.pickup_code; created.deliveryCode = serverRes.delivery_code;
          created.price_snapshot = Object.assign({}, created.price_snapshot, { total: serverRes.total });
        }
        state.parcels.unshift(created);
        pf.photoData=''; pf.photoName=''; pf.ack=false; // the photo/ack belong to THIS parcel only — never leak into the next one
        // v27 restoration: eligible drivers are notified the moment a parcel is
        // created (the E2E found NO notification was sent, so no driver ever
        // learned a parcel existed). Eligibility = the same driverCanClaimParcel
        // rule the intake lists use; the sender himself is never notified.
        state.users.filter(x=>x.id!==u.id && driverCanClaimParcel(x, created)).forEach(d=>
          notify(d.id, ` طلب أمانة جديد ضمن مناطق عملك: ${centerName(created.fromId)} ← ${centerName(created.toId)} — الأجرة ${created.price_snapshot.total} د.أ — تولَّه من «طلبات أمانات جديدة» في رئيسية السائق`));
        audit(u.name, 'طلب أمانة جديد'); ui.tab='parcels'; render();
        /* v40 (Stage 8): the codes alert reads serverRes — it is only
           reachable with a real server response (the tables-not-loaded
           tail below is connFail now), and it stays guarded so a null
           response can never throw mid-finish again. */
        if (serverRes) alert('تم إنشاء طلب الأمانة. رمز الاستلام: '+serverRes.pickup_code+' — سلّمه للسائق عند الاستلام؛ ورمز التسليم: '+serverRes.delivery_code+' — سلّمه للمستلم عند التسليم.');
      };
      if (tmLoaded()){
        tmCall('submit_parcel', { p_from:created.fromId, p_to:created.toId, p_pz:created.pickupZoneId, p_dz:created.deliveryZoneId, p_pk: pickPath ? pickPath.key : null, p_dk: delPath ? delPath.key : null, p_size:created.size, p_weight:created.weightKg, p_desc:created.description, p_cat:created.category, p_rname:created.recipientName, p_rphone:created.recipientPhone, p_key:created.clientKey }, {
          ok: res => { finish(res); tmRefresh(); },
          reject: () => alert('تعذّر إرسال الأمانة — تحقق من البيانات (المسار/الحجم/الوصف/المستلم) وحاول مجدداً'),
          fallback: connFail });
        return;
      }
      /* v40 (Stage 8): was finish(null) — a blob-era local-only write
         (and its codes alert then threw on the null response, AFTER
         the parcel had been added locally). Tables-not-loaded now
         fails honestly via connFail(), like every other handler. */
      connFail();
    },
    /* INLINE proof-code entry (bugfix: the old flow used native prompt(), which
       never appears in the live PWA/webview environment — the buttons looked dead).
       The code is typed into an input on the parcel card itself. A wrong code shows
       a clear Arabic error next to the input and changes NOTHING. A correct pickup
       code advances pending -> picked_up; a correct delivery code advances
       in_transit -> delivered, records the proof with a timestamp and generates
       the driver's 0.50 JOD parcel commission (+ the fare payment record). */
    parcelProof(id, stage){ const p=state.parcels.find(x=>x.id===id); const u=me();
      if (!p || p.driverId!==u.id) return;
      const input=document.getElementById((stage==='pickup'?'pp-':'pd-')+id);
      const errEl=document.getElementById((stage==='pickup'?'ppe-':'pde-')+id);
      const code=input?String(input.value).trim():'';
      /* (the legacyProof local code check that stood here pre-Stage 6 is
         deleted: codes are verified server-side only, never client-side.) */
      /* v36 (Stage 4): the typed code is NEVER compared client-side — it
         goes straight to the pickup/deliver RPC, which verifies it against
         the proof-code table server-side. A wrong code returns
         {ok:false, error:'wrong_code', attempts_left} and changes NOTHING
         (the attempt counter survives because the RPC returns instead of
         raising); 5 wrong tries exhaust the stage. The delivery code is a
         DIFFERENT code from the pickup code, and delivery also lands the
         0.50 commission + the cash fare record in the same transaction. */
      if (tmLoaded()){
        const rpc = stage==='pickup' ? 'pickup_parcel' : stage==='deliver' ? 'deliver_parcel' : null;
        if (!rpc) return;
        if (stage==='pickup' && !['pending','assigned'].includes(p.status)) return;
        if (stage==='deliver' && !['picked_up','in_transit'].includes(p.status)) return;
        tmCall(rpc, { p_parcel: p.tableAppId || p.id, p_code: code }, {
          ok: res => {
            if (!res || res.ok === false){
              if (errEl) errEl.textContent = 'رمز غير صحيح — تحقق من الرمز وحاول مجدداً (لم يتغيّر شيء)' + (res && res.attempts_left != null ? ` — المحاولات المتبقية: ${res.attempts_left}` : '');
              return;
            }
            if (stage==='pickup'){ p.status='picked_up'; p.pickupProof={ code_ok:true, at:nowISO() };
              /* v37: pickup_parcel notifies the sender server-side — no
                 local duplicate (see parcelClaim). */
            }
            else { p.status='delivered'; p.deliveryProof={ code_ok:true, at:nowISO() };
              addCommission('parcel', id, p.driverId);
              const crow = state.commissions.find(c=>c.kind==='parcel'&&c.refId===id); if (crow && res.commission_ref) crow.refCode = res.commission_ref;
              addPayment('parcel', id, p.price_snapshot.total, 'cash', 'paid_to_driver');
              /* v37: deliver_parcel notifies the sender server-side — no
                 local duplicate (see parcelClaim). */
            }
            audit(u.name, `تحديث أمانة ${id} ← ${p.status}`); render(); tmRefresh();
          },
          reject: () => { if (errEl) errEl.textContent='تعذّر التحقق من الرمز — تحقق من حالة الأمانة وحاول مجدداً'; },
          fallback: connFail });
        return;
      }
      connFail();
    },
    parcelAdvance(id, stage){ const p=state.parcels.find(x=>x.id===id); const u=me();
      if (!p || p.driverId!==u.id) return;
      if (stage==='transit'){ if (p.status!=='picked_up') return;
        /* v37 (Stage 5): mark_parcel_in_transit moves picked_up ->
           in_transit server-side; the refresh brings the table status
           back (the overlay no longer has a transit exception). */
        const finish = (serverRes) => { p.status='in_transit'; audit(u.name, `تحديث أمانة ${id} ← ${p.status}`); render(); if (serverRes) tmRefresh(); };
        if (tmLoaded()){
          tmCall('mark_parcel_in_transit', { p_parcel: p.tableAppId || p.id }, {
            ok: res => finish(res),
            reject: () => alert('تعذّر بدء النقل — تحقق من حالة الأمانة'),
            fallback: connFail });
          return;
        }
        connFail();
      }
      else return; // pickup/deliver go through parcelProof (inline code entry)
    },
    parcelClaim(id){ const p=state.parcels.find(x=>x.id===id); const u=me(); if(!p || !u.driver) return;
      if (iAmSuspended()){ alert(SUSP_MSG); return; } // suspended drivers claim nothing
      if (u.driver.acceptsParcels===false){ alert('لقد أوقفتَ استقبال الأمانات في إعدادات عملك — فعّل «أقبل نقل الأمانات» أولاً لتولّي مهام الأمانات'); return; } // parcel opt-in enforced at claim time too
      if (parcelExceedsDriverLimits(p, u.driver)){ alert('هذه الأمانة تتجاوز حدود الحجم/الوزن التي حددتها في «إعدادات عملي» — عدّل حدودك أو اترك المهمة لسائق آخر'); return; } // driver parcel limits enforced at claim time too
      if (p.driverId){ if (p.driverId!==u.id) alert('تولّى سائق آخر هذه الأمانة قبلك'); return; } // first claim wins — never overwrite another driver's task
      if (p.status!=='pending') return; // only a pending (not yet picked up) parcel can be claimed
      if (!parcelPickupInWorkAreas(u, p)){ alert('نقطة استلام هذه الأمانة خارج مناطق عملك (مركزك الأساسي / مناطقك / رحلاتك المنشورة) — وسّع مناطق عملك من «إعدادات عملي» إن أردت تولّيها'); return; } // v27: work-area eligibility enforced at claim time too
      /* v36 (Stage 4): claim_parcel is the atomic first-come claim (the
         conditional UPDATE … WHERE driver_id IS NULL) — exactly one driver
         wins; the loser is rejected and the blob is untouched. The table
         status becomes 'assigned' (the blob-only path keeps 'pending'). */
      const finish = (serverOk) => { p.driverId=u.id; if (serverOk) p.status='assigned';
        /* v37/v38: claim_parcel notifies the sender server-side — no
           local duplicate. */
        audit(u.name,`استلام مهمة أمانة ${id}`); render(); };
      if (tmLoaded()){
        tmCall('claim_parcel', { p_parcel: p.tableAppId || p.id }, {
          ok: () => finish(true),
          reject: () => alert('تولّى سائق آخر هذه الأمانة قبلك أو لم تعد متاحة'),
          fallback: connFail });
        return;
      }
      connFail(); },
    /* Image upload attach points (final spec batch) — the testable storage path:
       the file inputs feed readImageFile (canvas downscale to ~800px JPEG) and call
       these with the resulting data URL; anything that is not an image data URL of a
       sane size is rejected and nothing is stored. */
    parcelPhotoInput(ev){ const file = ev.target && ev.target.files && ev.target.files[0];
      readImageFile(file, (url, name) => { if (storeParcelPhoto(url, name)) render(); else alert('تعذّر حفظ الصورة — تأكد أنها صورة (jpg/png) وبحجم معقول'); }); },
    clearParcelPhoto(){ const v = parcelFormValues(); v.photoData=''; v.photoName=''; render(); },
    /* v26: the pin-picker actions (mapSetPin / mapUseMyLocation) are GONE —
       the map is tracking-only now; booking/parcel locations come from the
       administrative cascade + address text. Live location sharing stays. */
    /* Live location sharing (driver, during an active trip): the toggle flips
       driver.sharingLocation and starts/stops the ~15s-throttled watch. */
    toggleLocationShare(){ const u=me(); if(!u || !u.driver) return;
      u.driver.sharingLocation = !u.driver.sharingLocation;
      if (u.driver.sharingLocation) startLocationWatch(); else stopLocationWatch();
      audit(u.name, u.driver.sharingLocation ? ' تفعيل مشاركة الموقع الحي أثناء الرحلة' : 'إيقاف مشاركة الموقع الحي');
      render(); },
    attachDriverDoc(kind, url){ if (!storeDriverDoc(kind, url)){ alert('تعذّر حفظ الصورة — تأكد أنها صورة (jpg/png) وبحجم معقول'); return false; } return true; },
    driverDocInput(kind, ev){ const file = ev.target && ev.target.files && ev.target.files[0];
      readImageFile(file, (url) => { if (storeDriverDoc(kind, url)) render(); else alert('تعذّر حفظ الصورة — تأكد أنها صورة (jpg/png) وبحجم معقول'); }); },
    /* Suspicious-parcel rejection (final spec batch): the assigned driver (before
       pickup) or an admin flags the parcel «رفض — أمانة مشبوهة» with a MANDATORY
       reason. INLINE two-step (native prompt() never appears live): rejectParcel
       opens the reason input on the row; confirmRejectParcel reads and applies it.
       The sender is notified in-app with the reason; the action is audit-logged. */
    rejectParcel(id){ ui.rejectParcelId=id; render(); },
    cancelRejectParcel(){ ui.rejectParcelId=null; render(); },
    confirmRejectParcel(id){ const p=state.parcels.find(x=>x.id===id); const u=me(); if(!p||!u) return;
      const isAdmin = u.role==='admin' || u.role==='staff';
      if (!isAdmin && !(p.driverId===u.id && p.status==='pending')) return; // driver: only his own parcel, only before pickup
      if (['delivered','rejected_suspicious'].includes(p.status)) return;
      const input=document.getElementById('pr-'+id);
      const reason=(input?String(input.value):'').trim();
      if (!reason){ alert('اكتب سبب الرفض أولاً — السبب إلزامي ويصل إلى المُرسل'); return; }
      ui.rejectParcelId=null;
      /* v37 (Stage 5): reject_parcel_suspicious sets the status + reason
         server-side and notifies the sender WITH the reason — the local
         notify() runs ONLY on the blob fallback, or the sender would get
         the same rejection twice. */
      const finish = (serverRes) => {
        p.status='rejected_suspicious'; p.rejectReason=reason; p.rejectedBy=u.name; p.rejectedAt=nowISO();
        audit(u.name, `رفض أمانة ${id} — أمانة مشبوهة: ${reason}`); render();
        if (serverRes) tmRefresh();
      };
      if (tmLoaded()){
        tmCall('reject_parcel_suspicious', { p_parcel: p.tableAppId || p.id, p_reason: reason }, {
          ok: res => finish(res),
          reject: () => alert('تعذّر رفض الأمانة — تحقق من حالتها'),
          fallback: connFail });
        return;
      }
      connFail();
    },
    /* Emergency SOS (final spec batch): on an ACTIVE (accepted/assigned) booking,
       passenger and driver both see « طوارئ» + a tel:911 link (sosBtns). INLINE
       two-step confirm (ui.armed, same pattern as deletes): the second click files
       an URGENT complaint entry, notifies every admin/staff user in-app and
       audit-logs it. */
    sos(id){ const u=me(); const b=state.bookings.find(x=>x.id===id); if(!u||!b) return;
      if (b.passengerId!==u.id && b.driverId!==u.id) return;
      if (!['assigned','accepted'].includes(b.status)) return;
      const key='sos:'+id;
      if (!ui.armed[key]){ ui.armed[key]=true; render(); return; }
      delete ui.armed[key];
      const text=`بلاغ طوارئ من ${u.name} (${u.phone}) — حجز ${id}: ${centerName(b.fromId)} ← ${centerName(b.toId)} — الموعد ${String(b.datetime).replace('T',' ')} — السائق: ${b.driverId?userName(b.driverId):'غير مُسند بعد'}`;
      /* v37 (Stage 5): an SOS alert IS a complaint (urgent, linked to the
         booking) — it goes through submit_complaint RPC-first so it lands
         in the admin/staff queue server-side. The admin/staff in-app
         notices below stay local in both paths: the RPC notifies nobody
         itself. */
      const finish = (serverRes) => {
        const c = { id:uid('complaint'), userId:u.id, userName:u.name, text, status:'open', urgent:true, bookingId:id, at:nowISO() };
        if (serverRes && serverRes.complaint_app_id) c.tableAppId = serverRes.complaint_app_id;
        state.complaints.unshift(c);
        audit(u.name, ` إرسال بلاغ طوارئ عن حجز ${id} — أُشعرت الإدارة فوراً داخل التطبيق`);
        render(); alert('تم إرسال بلاغ الطوارئ إلى إدارة برق. في الحالات الخطرة اتصل فوراً بالطوارئ: 911');
        if (serverRes) loadComplaints();
      };
      if (tmLoaded()){
        tmCall('submit_complaint', { p_text: text, p_category: 'emergency', p_urgent: true, p_ref_type: 'booking', p_ref_id: id }, {
          ok: res => finish(res),
          reject: () => alert('تعذّر إرسال بلاغ الطوارئ — اتصل بالطوارئ: 911'),
          fallback: connFail });
        return;
      }
      connFail();
    },
    /* Driver self-service work areas (feature audit items 8+9+12): the driver edits
       his base center + the zones he serves (grouped by center in the form). These
       feed dispatchPool() directly (base center + zonesServed drive route/zone
       scoring and eligibility), so the choices take effect on the very next request.
       Destinations themselves are chosen per published trip (نشر رحلة: من/إلى). */
    saveWorkAreas(ev){ ev.preventDefault(); const u=me(); if(!u.driver) return; const f=ev.target;
      const boxes = f.waZone; let list = [];
      if (boxes){ list = (boxes.length!==undefined && boxes.tagName!=='INPUT') ? Array.from(boxes) : [boxes]; }
      const zones = list.filter(b=>b && b.checked).map(b=>String(b.value));
      u.driver.baseCenterId = f.baseCenterId.value;
      u.driver.zonesServed = zones;
      // v17: hierarchy locality picks (waLoc checkboxes, value = path key). Only
      // applied when the field exists in the submitted form — with the geo data
      // absent no checkboxes render and previous picks are preserved untouched.
      let locsNote = '';
      if (f.waLoc){
        const lb = f.waLoc; let llist = (lb.length!==undefined && lb.tagName!=='INPUT') ? Array.from(lb) : [lb];
        u.driver.localitiesServed = llist.filter(b=>b && b.checked).map(b=>String(b.value));
        locsNote = ` — أحياء/تجمعات مختارة: ${u.driver.localitiesServed.length}`;
      }
      // Parcel limits (final spec batch): read only when the fields are present in the submitted form
      if (f.maxParcelSize) u.driver.maxParcelSize = f.maxParcelSize.value;
      if (f.maxParcelWeight) { const w = parseFloat(f.maxParcelWeight.value); u.driver.maxParcelWeightKg = (isNaN(w) || w<=0) ? null : w; }
      idPatchDriverProfile(u.id, { base_center_id: u.driver.baseCenterId, zones_served: u.driver.zonesServed, localities_served: u.driver.localitiesServed, max_parcel_size: u.driver.maxParcelSize, max_parcel_weight_kg: u.driver.maxParcelWeightKg }); // v35: dual-write
      audit(u.name, `تحديث مناطق عمل السائق ${u.name}: المركز الأساسي ${centerName(u.driver.baseCenterId)} — المناطق المخدومة: ${zones.length?zones.map(zoneName).join('، '):'لا شيء'}${locsNote} — حدود الأمانات: حتى حجم ${PARCEL_SIZE_AR[u.driver.maxParcelSize]||'كبير'}${u.driver.maxParcelWeightKg?(' ووزن '+u.driver.maxParcelWeightKg+'كغ'):''}`);
      render(); alert('تم حفظ مناطق عملك — تُستخدم فوراً في توزيع الطلبات عليك.');
    },
    /* Parcel opt-in toggle (item 12): when off, parcel tasks disappear from the
       driver's lists and parcelClaim refuses — bookings are unaffected. */
    toggleParcels(){ const u=me(); if(!u.driver) return;
      u.driver.acceptsParcels = u.driver.acceptsParcels===false ? true : false;
      idPatchDriverProfile(u.id, { accepts_parcels: u.driver.acceptsParcels }); // v35: dual-write
      audit(u.name, `السائق ${u.name} ${u.driver.acceptsParcels?'فعّل':'أوقف'} استقبال الأمانات`);
      render(); },

    /* ---------- Complaints ---------- */
    submitComplaint(ev){ ev.preventDefault(); const u=me();
      const text = ev.target.text.value.trim();
      if (!text) return; // the form's required field covers this in the browser
      if (text.length > 2000){ alert('نص الشكوى طويل جداً — الحد الأقصى 2000 حرف'); return; }
      /* v37 (Stage 5): submit_complaint RPC-first (the server caps the
         text at 2000 chars, as checked above); the blob mirror carries
         the server's app id so the next table load merges onto it. */
      const finish = (serverRes) => {
        const c = { id:uid('complaint'), userId:u.id, userName:u.name, text, status:'open', at:nowISO() };
        if (serverRes && serverRes.complaint_app_id) c.tableAppId = serverRes.complaint_app_id;
        state.complaints.unshift(c);
        render(); alert('تم إرسال الشكوى — شكراً لك');
        if (serverRes) loadComplaints();
      };
      if (tmLoaded()){
        tmCall('submit_complaint', { p_text: text, p_category: null, p_urgent: false, p_ref_type: null, p_ref_id: null }, {
          ok: res => finish(res),
          reject: () => alert('تعذّر إرسال الشكوى — حاول مجدداً'),
          fallback: connFail });
        return;
      }
      /* v39 (Stage 7): was finish(null) — a blob-era local-only write.
         Tables-not-loaded now fails honestly via connFail(), like
         every other handler. */
      connFail();
    },

    /* ---------- Admin ---------- */
    approveDriver(id, ok){ if (!isAdmin()){ alert('صلاحية غير كافية: اعتماد السائقين لمدير النظام فقط'); return; }
      const u=state.users.find(x=>x.id===id); if(!u||!u.driver) return;
      /* v36 (Stage 4): admin_approve_driver flips verification + the role
         in users AND profiles together server-side (no free month — the
         v28 rule stands; p_grant_free_month stays false). */
      const finish = (serverOk) => {
        u.driver.verification = ok?'approved':'rejected';
        /* v28 (owner order): NO automatic free month at approval any more. A
           newly approved driver's subscription stays exactly as it is — null
           for a fresh applicant, i.e. unpaid/due under the normal
           subscriptionPrice/month rule — until he renews it himself or the
           admin grants him a free month explicitly (A.grantFreeMonth).
           Founder periods granted BEFORE this change (seed/test data) are
           historical records and are never rewritten. */
        if (ok) u.driver.accepting = true;
        /* v37: admin_approve_driver notifies the user server-side — the
           local notify() runs ONLY on the blob fallback (see parcelClaim). */
        audit(me().name, `${ok?'اعتماد':'رفض'} سائق: ${u.name}${ok?' — بلا شهر مجاني تلقائي: الاشتراك مستحق وفق القاعدة العادية (قرار المالك v28)':''}`); render();
      };
      if (tmLoaded()){
        tmCall('admin_approve_driver', { p_app_user_id: id, p_approve: !!ok, p_grant_free_month: false }, {
          ok: () => finish(true),
          reject: () => alert('تعذّر اعتماد/رفض السائق — حاول مجدداً'),
          fallback: connFail });
        return;
      }
      connFail();
    },
    /* v41 (Stage 9, PRD §12.2): «يحتاج استكمال وثائق» — the admin names
       what is missing; admin_request_completion stores the state + the
       note server-side and notifies the driver with the note verbatim.
       The driver updates his documents (existing paths) and resubmits
       (A.resubmitDocs), which returns him to 'pending'. */
    toggleCompletion(id){ ui.completionFor = ui.completionFor===id ? null : id; render(); },
    requestCompletion(id){ if (!isAdmin()){ alert('صلاحية غير كافية: مراجعة السائقين لمدير النظام فقط'); return; }
      const u=state.users.find(x=>x.id===id); if(!u||!u.driver) return;
      const el=document.getElementById('comp-note-'+id);
      const note=el ? el.value.trim() : '';
      if (!note){ alert('اكتب ما الذي ينقص السائق أولاً — الملاحظة إلزامية وتصله كما هي'); return; }
      const finish = () => { u.driver.verification='needs_completion'; u.driver.completionNote=note; ui.completionFor=null;
        audit(me().name, `طلب استكمال وثائق سائق: ${u.name} — ${note}`); render(); };
      if (tmLoaded()){
        tmCall('admin_request_completion', { p_app_user_id: id, p_note: note }, {
          ok: finish,
          reject: () => alert('تعذّر إرسال طلب الاستكمال — حاول مجدداً'),
          fallback: connFail });
        return;
      }
      connFail(); },
    resubmitDocs(){ const u=me(); if(!u||!u.driver) return;
      if (u.driver.verification!=='needs_completion'){ alert('حالتك الحالية لا تنتظر استكمالاً'); return; }
      const finish = () => { u.driver.verification='pending'; u.driver.completionNote=null;
        audit(u.name, 'إعادة رفع الوثائق بعد طلب الاستكمال'); render(); alert('تمت إعادة الإرسال — طلبك بانتظار مراجعة الإدارة من جديد.'); };
      if (tmLoaded()){
        tmCall('driver_resubmit_documents', {}, {
          ok: finish,
          reject: () => alert('تعذّرت إعادة الإرسال — حاول مجدداً'),
          fallback: connFail });
        return;
      }
      connFail(); },
    /* v41 (Stage 9, PRD §11.1): onboarding navigation + completion.
       Completion stamps users.onboarded_at through mark_onboarded and
       mirrors it locally at once (a failed RPC — pre-cutover server —
       still dismisses for this session; the server stamp is what
       makes it permanent). */
    obNext(){ ui.obSlide = (ui.obSlide || 0) + 1; render(); },
    obDone(){ const u=me(); ui.obSlide = 0;
      if (u){ u.onboardedAt = new Date().toISOString(); }
      if (CFG && authSession) sbRpc('mark_onboarded', {}).catch(() => null);
      render(); },
    /* Admin-granted free month (v28, owner order): the ONLY way a free month
       exists now. Grants 30 free days starting today — or extending the
       current ACTIVE subscription's end by 30 days when one is running, so a
       grant never shortens a paid period. Recorded three ways: the
       subscription itself (price 0, adminGrant flag), a zero-amount
       «منحة إدارة» subscription entry in the payments ledger (visible to
       the driver in «مستحقاتي»), an in-app notification, and the audit log.
       Repeatable at admin discretion. Admin only.
       v37 (Stage 5): grant_free_month does it server-side in ONE
       transaction — and extends an active period by 1 CALENDAR month, not
       +30 days (the admin_approve_driver precedent; CONTRACT.md §7
       deviation 3 — flagged for the owner's review, a day at most either
       way). The mirror therefore takes the server's subscription_end and
       skips the local ledger row + notification (the RPC writes the
       zero-amount ledger row and notifies the driver itself); the
       +30-day path below is the blob fallback only. */
    grantFreeMonth(userId){ if (me().role!=='admin'){ alert('صلاحية غير كافية: منح الشهر المجاني لمدير النظام فقط'); return; }
      const u=state.users.find(x=>x.id===userId); if(!u||!u.driver) return;
      const finish = (serverRes) => {
        if (serverRes && serverRes.subscription_end){
          /* v41 (Stage 9): a grant that OPENS a new period marks it
             'trial' server-side (PRD §10.2); an extension of a live
             period keeps its status. Mirror the same distinction. */
          setSubscriptionMirror(userId, serverRes.subscription_end, 0, { adminGrant:true, ...(serverRes.new_period ? { status:'trial' } : {}) });
          audit(me().name, ` منح شهر مجاني للسائق ${u.name} — منحة إدارة: الاشتراك مجاني حتى ${String(serverRes.subscription_end).slice(0,10)}`);
          render(); tmRefresh();
        }
      };
      if (tmLoaded()){
        tmCall('grant_free_month', { p_app_user_id: userId }, {
          ok: res => finish(res),
          reject: () => alert('تعذّر منح الشهر المجاني — حاول مجدداً'),
          fallback: connFail });
        return;
      }
      /* v40 (Stage 8): was finish(null) — a blob-era local-only tail
         that silently did nothing. connFail(), like every handler. */
      connFail();
    },
    /* ---------- Stage 24 (v60) — driver-board actions ----------
       notifyDriver: the board's «إشعار» — an admin-only text (max 500
       chars, the notify_user limit) sent through the existing
       notify_user RPC (Stage 6 s4), exactly like the warning notice.
       setCommissionExemption: the board's reward — «إعفاء من العمولة
       حتى تاريخ» through the new admin_set_commission_exemption RPC
       (Stage 24 s1). The mirror takes the server's exempt_until so
       the board and the server can never disagree; clearing passes
       null and the driver accrues commission again from that moment
       (past completions are never rewritten). */
    openDriverNotify(id){ if (me().role!=='admin'){ alert('صلاحية غير كافية: إشعار السائقين للمدير فقط'); return; } ui.notifyFor = id; render(); },
    cancelDriverNotify(){ ui.notifyFor = null; render(); },
    notifyDriver(id){ if (me().role!=='admin'){ alert('صلاحية غير كافية: إشعار السائقين للمدير فقط'); return; }
      const x=state.users.find(u=>u.id===id); if(!x) return;
      const input=document.getElementById('notify-text-'+id);
      const text=(input?String(input.value):'').trim();
      if (!text){ alert('اكتب نص الإشعار أولاً'); return; }
      if (text.length > 500){ alert('نص الإشعار طويل جداً — الحد الأقصى 500 حرف'); return; }
      ui.notifyFor = null;
      sbRpc('notify_user', { p_app_user_id: id, p_text: text }).catch(()=>{});
      notify(id, text);
      audit(me().name, ` إشعار إداري للسائق ${x.name}: ${text}`);
      render();
    },
    setCommissionExemption(userId){ if (me().role!=='admin'){ alert('صلاحية غير كافية: الإعفاء من العمولة للمدير فقط'); return; }
      const u=state.users.find(x=>x.id===userId); if(!u||!u.driver) return;
      const input=document.getElementById('exempt-until-'+userId);
      const until=(input?String(input.value):'').trim();
      if (!until){ alert('اختر تاريخ انتهاء الإعفاء أولاً'); return; }
      const today=new Date(); today.setHours(0,0,0,0);
      if (new Date(until+'T00:00') < today){ alert('تاريخ الإعفاء يجب أن يكون اليوم أو بعده'); return; }
      const finish = (serverRes) => {
        if (serverRes && serverRes.exempt_until){ u.driver.commissionExemptUntil = serverRes.exempt_until; }
        audit(me().name, ` إعفاء السائق ${u.name} من عمولات المنصة حتى ${until} — مكافأة إدارة`);
        render(); tmRefresh();
      };
      if (tmLoaded()){
        tmCall('admin_set_commission_exemption', { p_app_user_id: userId, p_until: until }, {
          ok: res => finish(res),
          reject: () => alert('تعذّر حفظ الإعفاء — حاول مجدداً'),
          fallback: connFail });
        return;
      }
      connFail();
    },
    clearCommissionExemption(userId){ if (me().role!=='admin'){ alert('صلاحية غير كافية: الإعفاء من العمولة للمدير فقط'); return; }
      const u=state.users.find(x=>x.id===userId); if(!u||!u.driver) return;
      const finish = () => {
        u.driver.commissionExemptUntil = '';
        audit(me().name, ` إلغاء إعفاء السائق ${u.name} من العمولات — يعود لاستحقاق العمولة من الآن`);
        render(); tmRefresh();
      };
      if (tmLoaded()){
        tmCall('admin_set_commission_exemption', { p_app_user_id: userId, p_until: null }, {
          ok: () => finish(),
          reject: () => alert('تعذّر إلغاء الإعفاء — حاول مجدداً'),
          fallback: connFail });
        return;
      }
      connFail();
    },
    /* ---------- Stage 24 (v60) — BRK reference search ---------- */
    refSearch(){ const el=document.getElementById('ref-q'); ui.refQuery = el ? el.value : ''; ui.refSearched = true; render(); },
    refClear(){ ui.refQuery = ''; ui.refSearched = false; render(); },
    /* ---------- Stage 24 Part B (v61) — reports / accounting / direct /
       expenses actions ----------
       repDrill: tapping a «التقارير» KPI card opens its detail view
       (tapping the same card again closes it).
       acctFilter: the shared period filter of «حسابات السائقين» and
       «المصروفات» — picking a date switches the preset to «مخصصة»,
       exactly like the revenue filter (v28).
       addExpense / deleteExpense: the ledger's ONLY client writes, via
       the s2 admin RPCs through tmCall; on success the ledger is
       re-read from the server (reloadExpenses) — never patched
       locally. Deleting is two-step armed, like حذف الحساب. */
    repDrill(kind){ ui.repDrill = (ui.repDrill === kind) ? null : kind; render(); },
    acctFilter(kind, value){ if (kind==='period') ui.acctPeriod = value || 'month';
      else if (kind==='from'){ ui.acctFrom = value || ''; ui.acctPeriod = 'custom'; }
      else if (kind==='to'){ ui.acctTo = value || ''; ui.acctPeriod = 'custom'; }
      render(); },
    directFilter(bucket){ ui.directFilter = bucket || 'all'; render(); },
    addExpense(ev){ if (ev) ev.preventDefault();
      if (me().role!=='admin'){ alert('صلاحية غير كافية: سجل المصروفات للمدير فقط'); return; }
      const amtEl = document.getElementById('exp-amount'), catEl = document.getElementById('exp-category'),
        dateEl = document.getElementById('exp-date'), noteEl = document.getElementById('exp-note');
      const amount = amtEl ? parseFloat(amtEl.value) : NaN;
      const category = catEl ? catEl.value : '';
      const spentOn = dateEl && dateEl.value ? dateEl.value : chatDateStr(new Date());
      const note = noteEl ? noteEl.value.trim() : '';
      if (!(amount > 0)){ alert('أدخل مبلغاً صحيحاً أكبر من صفر'); return; }
      if (!EXPENSE_CATEGORIES.includes(category)){ alert('اختر فئة مصروف صحيحة'); return; }
      if (tmLoaded()){
        tmCall('admin_add_expense', { p_amount: P.round2(amount), p_category: category, p_spent_on: spentOn, p_note: note || null }, {
          ok: () => { audit(me().name, ` مصروف جديد: ${P.round2(amount)} د.أ — ${category} — ${spentOn}`); reloadExpenses(); },
          reject: () => alert('تعذّر حفظ المصروف — حاول مجدداً'),
          fallback: connFail });
        return;
      }
      connFail();
    },
    deleteExpense(appId){ if (me().role!=='admin'){ alert('صلاحية غير كافية: سجل المصروفات للمدير فقط'); return; }
      if (!ui.armed['delexp:' + appId]){ ui.armed['delexp:' + appId] = true; render(); return; }
      ui.armed['delexp:' + appId] = false;
      if (tmLoaded()){
        tmCall('admin_delete_expense', { p_app_id: appId }, {
          ok: () => { audit(me().name, ` حذف مصروف ${appId}`); reloadExpenses(); },
          reject: () => alert('تعذّر حذف المصروف — حاول مجدداً'),
          fallback: connFail });
        return;
      }
      connFail();
    },
    /* v38 (Stage 6): centers/zones live in their TABLES (backend/stage6
       s3) — admin edits write them via REST (admin-only RLS) and the
       in-memory lists refresh from the server on success; a failed
       write changes nothing anywhere. A center's coordinates go into
       the geography column as a WKT point when both are given (clearing
       both on an edit clears the point). */
    geoSave(ev, kind){ ev.preventDefault(); if (me().role!=='admin'){ alert('صلاحية غير كافية: تعديل الجغرافيا للمدير فقط'); return; } const f=ev.target;
      if (kind==='center'){ const id=f.cid.value||('c'+Date.now());
        const clat = (f.clat && f.clat.value!=='') ? parseFloat(f.clat.value) : null;
        const clng = (f.clng && f.clng.value!=='') ? parseFloat(f.clng.value) : null;
        const row = { id, name: f.cname.value, active: f.cid.value ? f.cactive.checked : true };
        if (clat!=null && clng!=null) row.location = 'POINT(' + clng + ' ' + clat + ')';
        else if (f.cid.value) row.location = null;
        /* v46 (Stage 14, s1): the numeric lat/lng columns are the
           source of truth the client classifies from — dual-write
           them with the legacy geography point under the same
           condition (both given → set; edit with both cleared →
           clear). Pre-cutover (columns absent) a save WITH
           coordinates fails honestly at REST; a coordinate-less
           save is unaffected. */
        if (clat!=null && clng!=null){ row.lat = clat; row.lng = clng; }
        else if (f.cid.value){ row.lat = null; row.lng = null; }
        const done = () => { REF.centersZones._promise = null; loadCentersZones(); audit(me().name,'حفظ مركز: '+f.cname.value+(clat!=null&&clng!=null?` — الإحداثيات: ${clat}، ${clng}`:'')); render(); };
        const fail = () => alert('تعذّر حفظ المركز في قاعدة البيانات — تحقق من الاتصال');
        if (f.cid.value) sbRest('PATCH', 'centers?id=eq.' + encodeURIComponent(id), row).then(done).catch(fail);
        else sbRest('POST', 'centers', row).then(done).catch(fail);
      } else { const id=f.zid.value;
        const data={ center_id:f.zcenter.value, name:f.zname.value, type:f.ztype.value, surcharge:f.zsurcharge.value===''?null:parseFloat(f.zsurcharge.value), distance_km:(f.zdistance && f.zdistance.value!=='')?parseFloat(f.zdistance.value):null, active:f.zactive.checked };
        const done = () => { REF.centersZones._promise = null; loadCentersZones(); audit(me().name,'حفظ منطقة: '+f.zname.value); render(); };
        const fail = () => alert('تعذّر حفظ المنطقة في قاعدة البيانات — تحقق من الاتصال');
        if (id) sbRest('PATCH', 'zones?id=eq.' + encodeURIComponent(id), data).then(done).catch(fail);
        else sbRest('POST', 'zones', Object.assign({ id: uid('zone') }, data)).then(done).catch(fail);
      }
    },
    /* INLINE two-step delete (the old version used native confirm(), which never
       appears in the live PWA/webview): first click arms the button («متأكد؟
       تأكيد الحذف»), second click on the armed button performs the delete. */
    geoDelete(kind, id){ if (me().role!=='admin'){ alert('صلاحية غير كافية: تعديل الجغرافيا للمدير فقط'); return; }
      const armKey='geo:'+kind+':'+id;
      if (!ui.armed[armKey]){ ui.armed[armKey]=true; render(); return; }
      delete ui.armed[armKey];
      const done = () => { REF.centersZones._promise = null; loadCentersZones(); audit(me().name,`حذف ${kind} ${id}`); render(); };
      const fail = () => alert('تعذّر الحذف من قاعدة البيانات — تحقق من الاتصال');
      if (kind==='center'){
        sbRest('DELETE', 'zones?center_id=eq.' + encodeURIComponent(id))
          .then(() => sbRest('DELETE', 'centers?id=eq.' + encodeURIComponent(id))).then(done).catch(fail);
      } else sbRest('DELETE', 'zones?id=eq.' + encodeURIComponent(id)).then(done).catch(fail);
    },
    geoEditZone(id){ if (me().role!=='admin') return; ui.editZone=id; render(); },
    geoEditCenter(id){ if (me().role!=='admin') return; ui.editCenter=id; render(); },
    /* v46 (Stage 14): the locality-coordinates workbench actions.
       Every write goes through admin_set_locality_coords (s3) —
       admin-only server-side, validated, audited. A pre-cutover
       server (RPC absent → 404) fails honestly and the local flat
       item is left untouched. */
    geoCoordSearch(el){ ui.geoCoordQuery = el ? el.value : ''; render(); },
    geoCoordSuggest(idx){ if (me().role!=='admin'){ alert('صلاحية غير كافية: إحداثيات الأحياء للمدير فقط'); return; }
      const it = geoOn() ? (window.BARQ_GEO.flat || [])[idx] : null; if (!it) return;
      const M = window.BARQ_MAPS;
      if (!M || !M.nominatimSearch){ alert('خدمة الاقتراح غير متاحة حالياً — استخدم الإدخال اليدوي'); return; }
      const clean = s => String(s || '').replace(/^(محافظة|لواء|منطقة)\s+/, '');
      const query = `${it.locality}، ${clean(it.area)}، ${clean(it.liwa)}، ${clean(it.gov)}، الأردن`;
      M.nominatimSearch(query).then(hit => {
        if (!hit){ alert('لم يعثر Nominatim على نقطة لهذا الحي — جرّب الإدخال اليدوي أو اسحب الدبوس على الخريطة من نقطة معروفة قريبة'); return; }
        ui.geoCoordEdit = { idx, lat: Math.round(Number(hit.lat) * 1e6) / 1e6, lng: Math.round(Number(hit.lng) * 1e6) / 1e6, source: 'nominatim' };
        render();
      }).catch(() => alert('تعذّر جلب الاقتراح — تحقق من الاتصال أو استخدم الإدخال اليدوي'));
    },
    geoCoordManual(idx){ if (me().role!=='admin'){ alert('صلاحية غير كافية: إحداثيات الأحياء للمدير فقط'); return; }
      const it = geoOn() ? (window.BARQ_GEO.flat || [])[idx] : null; if (!it) return;
      ui.geoCoordEdit = { idx, lat: it.lat != null ? Number(it.lat) : null, lng: it.lng != null ? Number(it.lng) : null, source: it.coordsSource === 'nominatim' ? 'nominatim' : 'manual' };
      render();
    },
    geoCoordSave(idx){ if (me().role!=='admin'){ alert('صلاحية غير كافية: إحداثيات الأحياء للمدير فقط'); return; }
      const it = geoOn() ? (window.BARQ_GEO.flat || [])[idx] : null; const ed = ui.geoCoordEdit;
      if (!it || !ed || ed.idx !== idx) return;
      const latEl = document.getElementById('gc-lat'), lngEl = document.getElementById('gc-lng');
      const lat = latEl && latEl.value !== '' ? parseFloat(latEl.value) : ed.lat;
      const lng = lngEl && lngEl.value !== '' ? parseFloat(lngEl.value) : ed.lng;
      if (lat == null || lng == null || isNaN(lat) || isNaN(lng) || lat < 29.0 || lat > 33.6 || lng < 34.9 || lng > 39.4){
        alert('أدخل إحداثيات صحيحة داخل الأردن (خط عرض 29–33.6 وخط طول 34.9–39.4) — لم يُحفظ شيء'); return; }
      sbRpc('admin_set_locality_coords', { p_locality_id: it.id, p_lat: lat, p_lng: lng, p_source: ed.source === 'nominatim' ? 'nominatim' : 'manual' })
        .then(() => { it.lat = lat; it.lng = lng; it.coordsSource = ed.source === 'nominatim' ? 'nominatim' : 'manual'; ui.geoCoordEdit = null; render(); })
        .catch(err => { const m = String((err && err.message) || '');
          alert(m.includes('404') ? 'تعذّر الحفظ: طبّق حزمة المرحلة 14 (Stage 14) على قاعدة البيانات أولاً — لم يتغيّر شيء' : 'تعذّر حفظ الإحداثيات في قاعدة البيانات — لم يتغيّر شيء'); });
    },
    geoCoordClear(idx){ if (me().role!=='admin'){ alert('صلاحية غير كافية: إحداثيات الأحياء للمدير فقط'); return; }
      const it = geoOn() ? (window.BARQ_GEO.flat || [])[idx] : null; if (!it) return;
      const armKey = 'geocoord:' + idx;
      if (!ui.armed[armKey]){ ui.armed[armKey] = true; render(); return; }
      delete ui.armed[armKey];
      sbRpc('admin_set_locality_coords', { p_locality_id: it.id, p_lat: null, p_lng: null, p_source: 'manual' })
        .then(() => { it.lat = null; it.lng = null; it.coordsSource = null; if (ui.geoCoordEdit && ui.geoCoordEdit.idx === idx) ui.geoCoordEdit = null; render(); })
        .catch(() => alert('تعذّر حذف الإحداثيات من قاعدة البيانات — لم يتغيّر شيء'));
    },
    geoCoordCancel(){ ui.geoCoordEdit = null; render(); },
    /* v17 hierarchy distances: admin overrides ONE locality's distance (km from
       its reference centre). v34 (Stage 2): the override writes the
       geo_localities TABLE (distance_km + distance_estimated=false) and the
       in-memory REF row — the blob's state.geoDistances is never touched
       after cutover; clearing it restores the seeded estimate (seed_km).
       The locality is addressed by its index in BARQ_GEO.flat (render order). */
    geoDistSave(idx){ if (me().role!=='admin'){ alert('صلاحية غير كافية: تعديل مسافات التقسيم الإداري للمدير فقط'); return; }
      const item = geoOn() ? (window.BARQ_GEO.flat||[])[idx] : null; if (!item) return;
      const input = document.getElementById('gd-in-'+idx);
      const v = parseFloat(input ? input.value : '');
      if (isNaN(v) || v<0){ alert('أدخل مسافة صحيحة (كم) — صفر أو أكثر'); return; }
      const auditText = `تعديل مسافة محلية (التقسيم الإداري): ${item.locality} — ${item.area} ← ${item.liwa} ← ${item.gov} = ${v} كم من ${item.ref} (كانت تقديرية: ${item.km} كم)`;
      if (REF.loaded && item.id != null){
        sbRest('PATCH', 'geo_localities?id=eq.' + item.id, { distance_km: v, distance_estimated: false })
          .then(() => { item.km = v; item.estimated = false;
            if (REF.geo && REF.geo.localityKm) REF.geo.localityKm[item.key] = v;
            audit(me().name, auditText); render(); })
          .catch(() => { alert('تعذّر حفظ المسافة في قاعدة البيانات — تحقق من الاتصال وإعدادات المرحلة 2'); });
        return;
      }
      connFail(); },
    geoDistReset(idx){ if (me().role!=='admin'){ alert('صلاحية غير كافية: تعديل مسافات التقسيم الإداري للمدير فقط'); return; }
      const item = geoOn() ? (window.BARQ_GEO.flat||[])[idx] : null; if (!item) return;
      const auditText = `إعادة مسافة محلية للتقديرية: ${item.locality} — ${item.gov} (${item.km} كم)`;
      if (REF.loaded && item.id != null){
        const seedKm = (item.seedKm != null) ? item.seedKm : item.km;
        sbRest('PATCH', 'geo_localities?id=eq.' + item.id, { distance_km: seedKm, distance_estimated: true })
          .then(() => { item.km = seedKm; item.estimated = true;
            if (REF.geo && REF.geo.localityKm) REF.geo.localityKm[item.key] = seedKm;
            audit(me().name, auditText); render(); })
          .catch(() => { alert('تعذّر إعادة المسافة للتقديرية في قاعدة البيانات — تحقق من الاتصال وإعدادات المرحلة 2'); });
        return;
      }
      connFail(); },
    /* One-click activate/deactivate for centers and zones (admin only, audit-logged, synced) */
    geoToggleActive(kind, id){ if (me().role!=='admin'){ alert('صلاحية غير كافية: تعديل الجغرافيا للمدير فقط'); return; }
      const item = kind==='center' ? state.centers.find(x=>x.id===id) : state.zones.find(z=>z.id===id); if (!item) return;
      const next = !item.active;
      sbRest('PATCH', (kind==='center' ? 'centers' : 'zones') + '?id=eq.' + encodeURIComponent(id), { active: next })
        .then(() => { item.active = next; audit(me().name, `${next?'تفعيل':'تعطيل'} ${kind==='center'?'مركز':'منطقة'}: ${item.name}`); render(); })
        .catch(() => alert('تعذّر تحديث الحالة في قاعدة البيانات — تحقق من الاتصال'));
    },
    /* Route pricing editor: per-pair base-fare override. v34 (Stage 2): the
       override lives in the route_pricing TABLE (the map pricing.js
       getRouteFare consults is REF.settings.routeOverrides, built from that
       table; direction-insensitive as before). The blob's
       settings.routeOverrides is never touched after cutover. */
    routeOverrideSave(ev){ ev.preventDefault(); if (me().role!=='admin'){ alert('صلاحية غير كافية: تعديل الأسعار للمدير فقط'); return; }
      const f=ev.target, from=f.rFrom.value, to=f.rTo.value, fare=parseFloat(f.rFare.value);
      if (from===to){ alert('اختر مركز وصول مختلفاً عن مركز الانطلاق'); return; }
      if (isNaN(fare) || fare<0){ alert('أدخل أجرة صحيحة'); return; }
      const auditText = `حفظ تجاوز أجرة مسار: ${centerName(from)} ← ${centerName(to)} = ${P.round2(fare)} د.أ`;
      if (REF.loaded){
        sbRest('POST', 'route_pricing?on_conflict=from_center,to_center',
          { from_center: from, to_center: to, base_fare: P.round2(fare), set_by: (me() && me().name) || 'admin', set_at: new Date().toISOString() },
          { Prefer: 'resolution=merge-duplicates, return=representation' })
          .then(() => { REF.routeOverrides[from + '|' + to] = P.round2(fare);
            if (REF.settings) REF.settings.routeOverrides = Object.assign({}, REF.routeOverrides);
            audit(me().name, auditText); render(); alert('تم حفظ تجاوز المسار. يطبق على الحجوزات الجديدة فقط — الحجوزات المؤكدة تحتفظ بلقطة سعرها.'); })
          .catch(() => { alert('تعذّر حفظ تجاوز المسار في قاعدة البيانات — تحقق من الاتصال وإعدادات المرحلة 2'); });
        return;
      }
      connFail();
    },
    routeOverrideDelete(key){ if (me().role!=='admin'){ alert('صلاحية غير كافية: تعديل الأسعار للمدير فقط'); return; }
      /* INLINE two-step confirm (native confirm() never appears live): first
         click arms the button, second click deletes — the fare falls back to
         the general base fare. */
      const armKey='route:'+key;
      if (!ui.armed[armKey]){ ui.armed[armKey]=true; render(); return; }
      delete ui.armed[armKey];
      if (REF.loaded){
        const ab = key.split('|');
        sbRest('DELETE', 'route_pricing?from_center=eq.' + encodeURIComponent(ab[0]) + '&to_center=eq.' + encodeURIComponent(ab[1]))
          .then(() => { delete REF.routeOverrides[key];
            if (REF.settings) delete REF.settings.routeOverrides[key];
            audit(me().name, 'حذف تجاوز أجرة مسار: ' + key); render(); })
          .catch(() => { alert('تعذّر حذف تجاوز المسار من قاعدة البيانات — تحقق من الاتصال وإعدادات المرحلة 2'); });
        return;
      }
      connFail();
    },
    /* Audit batch 4: pricing-form validation extracted from savePricing —
       returns the parsed values, or null after alerting on the first
       invalid field (any invalid field aborts the whole save). */
    pricingFormValues(f){
      // Validation (v23 «إعدادات التسعير والنقاط»): every money/points value must
      // be a non-negative number and the distance-tier boundaries strictly
      // ascending. ANY invalid field aborts the whole save — settings stay as-is.
      const num = (name) => { const el=f[name]; if (!el) return null; const v=parseFloat(el.value); return isNaN(v) ? null : v; };
      const vals = {};
      for (const k of ['baseFare','subzoneSurcharge','outsideSurcharge','commP','commPc','subPrice','fSmall','fMedium','fLarge']){
        const v=num(k); if (v===null || v<0){ alert('تحقق من القيم: كل المبالغ يجب أن تكون أرقاماً غير سالبة — لم يُحفظ أي تعديل'); return null; } vals[k]=v; }
      let tiers=null;
      if (f.tBaseMax){ const tv={};
        for (const k of ['tBaseMax','tSubMax','tOuterMax','tBaseSur','tSubSur','tOuterSur']){
          const v=num(k); if (v===null || v<0){ alert('تحقق من فئات المسافة: الحدود والإضافات يجب أن تكون أرقاماً غير سالبة — لم يُحفظ أي تعديل'); return null; } tv[k]=v; }
        if (!(tv.tBaseMax < tv.tSubMax && tv.tSubMax < tv.tOuterMax)){ alert('حدود فئات المسافة يجب أن تكون تصاعدية: حد الأساسي < حد الفرعي < حد الخارجي — لم يُحفظ أي تعديل'); return null; }
        tiers={ baseMaxKm:tv.tBaseMax, subMaxKm:tv.tSubMax, outerMaxKm:tv.tOuterMax, baseSurcharge:tv.tBaseSur, subSurcharge:tv.tSubSur, outerSurcharge:tv.tOuterSur }; }
      let wp=null, ptp=null;
      if (f.welcomePoints){ wp=num('welcomePoints'); if (wp===null || wp<0){ alert('النقاط الترحيبية يجب أن تكون رقماً غير سالب — لم يُحفظ أي تعديل'); return null; } }
      if (f.pointsPerTrip){ ptp=num('pointsPerTrip'); if (ptp===null || ptp<0){ alert('نقاط الرحلة يجب أن تكون رقماً غير سالب — لم يُحفظ أي تعديل'); return null; } }
      // Viability threshold (v25): an integer >= 1 — anything else aborts the
      // whole save like every other invalid field above.
      let vm=null;
      if (f.viabilityMinSeats){ vm=num('viabilityMinSeats'); if (vm===null || vm<1){ alert('الحد الأدنى لمقاعد تأكيد انطلاق الرحلة يجب أن يكون رقماً 1 أو أكثر — لم يُحفظ أي تعديل'); return null; } }
      /* v41 (Stage 9, PRD Phase 1): the Phase 1 knobs — seat cap
         (owner rule: an integer >= 1), the two sweep timers (integers
         >= 0), and the two content JSONs (FAQ / onboarding). Same
         discipline as every field above: ANY invalid value aborts
         the whole save. */
      let mps=null, bgm=null, atm=null, faqJson=null, obJson=null, bcm=null;
      if (f.maxPassengerSeats){ mps=num('maxPassengerSeats'); if (mps===null || mps<1){ alert('الحد الأقصى لمقاعد الركاب يجب أن يكون رقماً 1 أو أكثر — لم يُحفظ أي تعديل'); return null; } }
      /* v43 (Stage 11, ب5): the booking close time — an integer >= 0;
         0 disables the cutoff. */
      if (f.bookingCloseMinutes){ bcm=num('bookingCloseMinutes'); if (bcm===null || bcm<0){ alert('وقت إغلاق الحجز يجب أن يكون رقماً غير سالب — لم يُحفظ أي تعديل'); return null; } }
      /* v44 (Stage 12): the whole-car private booking price — a
         non-negative money value like every other; invalid aborts
         the whole save. */
      let pbp=null;
      if (f.privateBookingPrice){ pbp=num('privateBookingPrice'); if (pbp===null || pbp<0){ alert('سعر حجز السيارة كاملة يجب أن يكون رقماً غير سالب — لم يُحفظ أي تعديل'); return null; } }
      /* v46 (Stage 14, s5): the classification radius — a positive
         number of kilometres; it steers classification ONLY, never
         pricing (the owner's fixed-pricing ruling). */
      let crk=null;
      if (f.classifyRadiusKm){ crk=num('classifyRadiusKm'); if (crk===null || crk<=0){ alert('نصف قطر تصنيف الحي يجب أن يكون رقماً أكبر من صفر — لم يُحفظ أي تعديل'); return null; } }
      if (f.bookingExpiryGraceMinutes){ bgm=num('bookingExpiryGraceMinutes'); if (bgm===null || bgm<0){ alert('مهلة سماح انتهاء الحجز يجب أن تكون رقماً غير سالب — لم يُحفظ أي تعديل'); return null; } }
      if (f.acceptanceTimeoutMinutes){ atm=num('acceptanceTimeoutMinutes'); if (atm===null || atm<0){ alert('مهلة قبول السائق يجب أن تكون رقماً غير سالب — لم يُحفظ أي تعديل'); return null; } }
      const parseJsonList = (el, keys, label) => {
        if (!el) return null;
        try {
          const v = JSON.parse(el.value || '[]');
          if (!Array.isArray(v) || v.some(x => !x || typeof x !== 'object' || keys.some(k => typeof x[k] !== 'string'))) throw new Error('shape');
          return v;
        } catch(e){ alert(label + ' ليست JSON صالحاً بالشكل المطلوب — لم يُحفظ أي تعديل'); return undefined; }
      };
      faqJson = parseJsonList(f.faqItems, ['q','a'], 'الأسئلة الشائعة'); if (faqJson === undefined) return null;
      obJson = parseJsonList(f.onboardingSlides, ['title','text'], 'شرائح التعريف'); if (obJson === undefined) return null;
      return { vals, tiers, wp, ptp, vm, mps, bgm, atm, bcm, pbp, crk, faqJson, obJson };
    },
    savePricing(ev){ ev.preventDefault(); if (me().role!=='admin'){ alert('صلاحية غير كافية: تعديل الأسعار للمدير فقط'); return; }
      const f=ev.target;
      const parsed=this.pricingFormValues(f); if (!parsed) return;
      const { vals, tiers, wp, ptp, vm, mps, bgm, atm, bcm, pbp, crk, faqJson, obJson }=parsed;
      /* v34 (Stage 2): after cutover the form writes the TABLES, not the
         blob — the settings row (PATCH /settings?id=eq.1, CliQ columns
         included: the table is admin-only) and route_pricing (upsert the
         listed pairs, delete the ones removed from the textarea). The
         in-memory REF is then re-loaded from the tables so the screen
         shows exactly what the server holds. ANY REST failure aborts the
         whole save — nothing is written to the blob any more. */
      if (REF.loaded){
        const payload = { base_fare: vals.baseFare, subzone_surcharge: vals.subzoneSurcharge,
          outside_surcharge: vals.outsideSurcharge, geo_mode: f.geoMode.value,
          commission_per_passenger: vals.commP, commission_per_parcel: vals.commPc,
          commission_collection: f.commColl.value, subscription_price: vals.subPrice,
          parcel_size_factors: { small: vals.fSmall, medium: vals.fMedium, large: vals.fLarge } };
        if (tiers) payload.distance_tiers = tiers;
        if (wp !== null) payload.welcome_points = Math.round(wp);
        if (ptp !== null) payload.points_per_trip = Math.round(ptp);
        if (vm !== null) payload.viability_min_seats = Math.round(vm);
        if (mps !== null) payload.max_passenger_seats = Math.round(mps);
        if (bgm !== null) payload.booking_expiry_grace_minutes = Math.round(bgm);
        if (atm !== null) payload.acceptance_timeout_minutes = Math.round(atm);
        if (f.bookingMode) payload.booking_mode = f.bookingMode.value === 'driver_approval' ? 'driver_approval' : 'instant';
        if (bcm !== null) payload.booking_close_minutes = Math.round(bcm);
        if (pbp !== null) payload.private_booking_price = pbp;
        if (crk !== null) payload.classify_locality_radius_km = crk;
        if (faqJson !== null) payload.faq_items = faqJson;
        if (obJson !== null) payload.onboarding_slides = obJson;
        if (f.cliqAlias) payload.cliq_alias = f.cliqAlias.value.trim();
        if (f.cliqAliasAlt) payload.cliq_alias_alt = f.cliqAliasAlt.value.trim();
        if (f.cliqAccountName) payload.cliq_account_name = f.cliqAccountName.value.trim();
        const wanted = {};
        (f.routeOverrides ? f.routeOverrides.value : '').split('\n').map(x => x.trim()).filter(Boolean)
          .forEach(line => { const kv = line.split('='); if (kv[0] && kv[1]) wanted[kv[0].trim()] = parseFloat(kv[1]); });
        const stale = Object.keys(REF.routeOverrides).filter(k => !(k in wanted));
        const upserts = Object.entries(wanted).map(([k, v]) => { const ab = k.split('|');
          return { from_center: ab[0], to_center: ab[1], base_fare: P.round2(v),
                   set_by: (me() && me().name) || 'admin', set_at: new Date().toISOString() }; });
        const auditText = 'تعديل إعدادات التسعير والعمولات والنقاط' +
          (f.cliqAlias ? ' وبيانات CliQ (الأساسي: ' + (payload.cliq_alias || 'فارغ') + '، البديل: ' + (payload.cliq_alias_alt || 'فارغ') + ')' : '');
        sbRest('PATCH', 'settings?id=eq.1', payload)
          .then(() => Promise.all(upserts.map(r => sbRest('POST', 'route_pricing?on_conflict=from_center,to_center', r,
            { Prefer: 'resolution=merge-duplicates, return=representation' }))))
          .then(() => Promise.all(stale.map(k => { const ab = k.split('|');
            return sbRest('DELETE', 'route_pricing?from_center=eq.' + encodeURIComponent(ab[0]) + '&to_center=eq.' + encodeURIComponent(ab[1])); })))
          .then(() => { REF._promise = null; REF.loaded = false; return loadReferenceData(); })
          .then(() => { REF.adminLoaded = false; REF.adminSettings = null; return loadAdminSettings(); })
          .then(() => { audit(me().name, auditText); render(); alert('تم حفظ الإعدادات. الأسعار الجديدة تطبق على الحجوزات الجديدة فقط — الحجوزات المؤكدة تحتفظ بلقطة سعرها.'); })
          .catch(() => { alert('تعذّر إتمام حفظ الإعدادات في قاعدة البيانات — تحقق مما حُفظ من لوحة الإعدادات وأعد المحاولة.'); });
        return;
      }
      connFail();
    },
    /* v41 (Stage 9, PRD §10.2/§10.3): admin sets the subscription state
       (suspend / cancel / reactivate) through admin_set_subscription_status
       — the RPC flips the LATEST period's status and notifies the
       driver; it never touches bookings (an existing booking completes
       normally; driver_can_work stops NEW work while suspended). */
    setSubStatus(userId, status){ if (!isAdmin()){ alert('صلاحية غير كافية: إدارة الاشتراكات لمدير النظام فقط'); return; }
      const u=state.users.find(x=>x.id===userId); if(!u||!u.driver||!u.driver.subscription) return;
      const finish = () => { u.driver.subscription.status = status;
        audit(me().name, `حالة اشتراك ${u.name}: ${statusAr(status)}`); render(); tmRefresh(); };
      if (tmLoaded()){
        tmCall('admin_set_subscription_status', { p_app_user_id: userId, p_status: status }, {
          ok: finish,
          reject: () => alert('تعذّرت تغيير حالة الاشتراك — حاول مجدداً'),
          fallback: connFail });
        return;
      }
      connFail(); },
    extendSub(userId){ if (!isAdmin()){ alert('صلاحية غير كافية: إدارة الاشتراكات لمدير النظام فقط'); return; }
      const u=state.users.find(x=>x.id===userId); if(!u||!u.driver) return;
      /* v37 (Stage 5): extend_subscription extends from max(current end,
         today) by the months and writes the cash ledger row server-side
         (and notifies the driver) — the mirror takes the server's
         subscription_end and skips the local ledger row, which tmRefresh
         brings from the table. The blob path below is unchanged. */
      const finish = (serverRes) => {
        if (serverRes && serverRes.subscription_end){
          setSubscriptionMirror(userId, serverRes.subscription_end, (serverRes.amount!=null ? Number(serverRes.amount) : S().subscriptionPrice));
        }
        audit(me().name,'تمديد اشتراك: '+u.name); render();
        if (serverRes) tmRefresh();
      };
      if (tmLoaded()){
        tmCall('extend_subscription', { p_app_user_id: userId, p_months: 1 }, {
          ok: res => finish(res),
          reject: () => alert('تعذّر تمديد الاشتراك — حاول مجدداً'),
          fallback: connFail });
        return;
      }
      /* v40 (Stage 8): was finish(null) — a blob-era tail that wrote a
         lying audit line with no server change behind it. connFail(). */
      connFail();
    },
    /* Admin confirms a DRIVER's dues CliQ transfer to the platform (driver -> platform flow only).
       Passenger->driver CliQ fares are confirmed by the driver himself, never here.
       v32 (audit A5/D7): admin-only, and NEVER confirmable by the user who
       declared the payment (pre-v32 the declaring driver could confirm his
       own transfer from the console). Confirming a SUBSCRIPTION declaration
       is what actually applies the paid month (applyPaidSubscription). */
    confirmCliqPayment(paymentId){ if (!isAdmin()){ alert('صلاحية غير كافية: تأكيد مدفوعات المنصة لمدير النظام فقط'); return; }
      const p=state.payments.find(x=>x.id===paymentId); if(!p || p.status!=='pending_admin_confirmation' || p.direction!=='driver_to_platform') return;
      if (p.refId===me().id) return; // the declarer can never confirm his own declaration
      /* v36 (Stage 4): a server dues declaration is confirmed through
         confirm_dues, which settles the driver's OLDEST owed commissions
         FIFO up to the amount; the blob commissions named in the returned
         refs are marked settled to match. A renewal declaration (flagged
         forSubscription when the driver declared it from the dues card)
         also applies the paid month. Legacy subscription-kind rows have no
         Stage 4 RPC and keep the blob confirm path.
         v37 (Stage 5): a renewal declaration goes through
         apply_subscription_renewal instead of confirm_dues — it confirms
         the payment AND applies the paid month in ONE transaction, and
         settles NO commissions (CONTRACT.md §7 deviation 4: confirming a
         renewal through plain confirm_dues by mistake would settle
         commissions FIFO and NOT extend the subscription). The RPC also
         notifies the driver, so the local notify() is skipped on that
         path; the mirror takes the server's subscription_end with NO
         client-side subscription write. */
      const finish = (serverRes, renewalRpc) => {
        p.status='confirmed'; p.confirmedAt=nowISO(); p.confirmedBy=me().name;
        if (serverRes && Array.isArray(serverRes.settled_commissions))
          serverRes.settled_commissions.forEach(ref => { const c = state.commissions.find(x=>x.refCode===ref); if (c) c.status='settled'; });
        if (p.kind==='subscription' || p.forSubscription){
          if (renewalRpc && serverRes && serverRes.subscription_end){
            setSubscriptionMirror(p.refId, serverRes.subscription_end, p.amount);
          }
          audit(me().name, `تأكيد استلام اشتراك CliQ من السائق ${userName(p.refId)} — دفعة ${p.id} (${p.amount} د.أ) وتفعيل اشتراكه`); }
        else {
          audit(me().name, `تأكيد استلام مستحقات CliQ من السائق ${userName(p.refId)} — دفعة ${p.id} (${p.amount} د.أ) بعد التحقق من التحويل إلى CliQ الإدارة/المنصة`); }
        render();
        if (serverRes) tmRefresh();
      };
      if (tmLoaded() && isServerPayment(p)){
        if (p.kind==='subscription' || p.forSubscription){
          tmCall('apply_subscription_renewal', { p_payment: p.tableAppId || p.id }, {
            ok: res => finish(res, true),
            reject: () => alert('تعذّر تأكيد الدفعة — تحقق من حالتها'),
            fallback: connFail });
        } else {
          tmCall('confirm_dues', { p_payment: p.tableAppId || p.id }, {
            ok: res => finish(res, false),
            reject: () => alert('تعذّر تأكيد الدفعة — تحقق من حالتها'),
            fallback: connFail });
        }
        return;
      }
      connFail(); },
    /* v32 (audit C6/F4): the missing REJECT path for driver→platform
       declarations. A rejected declaration settles nothing: the payment is
       marked 'rejected' (counted nowhere), the amount stays in the
       driver's owed balance, and the driver is notified in-app. */
    rejectCliqPayment(paymentId){ if (!isAdmin()){ alert('صلاحية غير كافية: رفض مدفوعات المنصة لمدير النظام فقط'); return; }
      const p=state.payments.find(x=>x.id===paymentId); if(!p || p.status!=='pending_admin_confirmation' || p.direction!=='driver_to_platform') return;
      /* v36 (Stage 4): reject_dues marks the declaration rejected server-side
         and every commission stays owed — the blob mirror is the same. */
      const finish = () => {
        p.status='rejected'; p.rejectedAt=nowISO(); p.rejectedBy=me().name;
        audit(me().name, `رفض إعلان تحويل من السائق ${userName(p.refId)} — دفعة ${p.id} (${p.amount} د.أ): بقي المبلغ ضمن مستحقاته المستحقة`); render();
      };
      if (tmLoaded() && p.kind==='dues' && isServerPayment(p)){
        tmCall('reject_dues', { p_payment: p.tableAppId || p.id, p_reason: '' }, {
          ok: finish,
          reject: () => alert('تعذّر رفض الدفعة — تحقق من حالتها'),
          fallback: connFail });
        return;
      }
      connFail(); },
    resolveComplaint(id){ if (!isStaffOrAdmin()){ alert('صلاحية غير كافية: حل الشكاوى للإدارة وفريق الدعم فقط'); return; }
      const c=state.complaints.find(x=>x.id===id); if(!c) return;
      /* v37 (Stage 5): resolve_complaint resolves open -> resolved
         server-side (recording who resolved it and when, and notifying the
         complainant) — the mirror only flips the blob status. A complaint
         that exists only in the blob (never reached the table) is rejected
         server-side ('no complaint'): alert, no blob change — the seam's
         rule. The refresh re-reads the queue. */
      const finish = (serverRes) => { c.status='resolved'; audit(me().name,'حل شكوى '+id); render(); if (serverRes) loadComplaints(); };
      if (tmLoaded()){
        tmCall('resolve_complaint', { p_complaint: c.tableAppId || c.id, p_note: null }, {
          ok: res => finish(res),
          reject: () => alert('تعذّر حل الشكوى — تحقق من حالتها'),
          fallback: connFail });
        return;
      }
      /* v39 (Stage 7): was finish(null) — a blob-era local-only write.
         Tables-not-loaded now fails honestly via connFail(), like
         every other handler. */
      connFail();
    },
    /* Violations handling (feature audit item 19): admin suspends / reactivates any
       non-admin account. A suspended driver receives NO new requests (dispatch pool
       marks him ineligible + driverSeesRequest hides everything) and cannot accept,
       claim or publish; a suspended passenger cannot create bookings or parcels
       (submitBook/submitParcel/bookTrip guards) — each blocked action shows SUSP_MSG.
       Admin accounts and the admin's own account are protected from suspension. */
    setUserStatus(id, suspend){ if (me().role!=='admin'){ alert('صلاحية غير كافية: إدارة حالة الحسابات (إيقاف/تفعيل) للمدير فقط'); return; }
      const x=state.users.find(u=>u.id===id); if(!x || x.id===me().id || x.role==='admin') return;
      /* v36 (Stage 4): admin_suspend_user sets users.status + suspended_at/
         reason server-side (and refuses self/admin targets, as the client
         guards above already do). */
      const finish = (serverOk) => {
        x.status = suspend ? 'suspended' : 'active';
        // v28: the structured suspension record rides alongside the legacy
        // status flag (both are maintained by every admin action), and the
        // user is notified in-app either way.
        /* v37/v38: admin_suspend_user notifies the user server-side — no
           local duplicate. */
        if (suspend){ x.suspended = { at:nowISO(), reason:(x.suspended&&x.suspended.reason)||'' }; }
        else { x.suspended = null; }
        audit(me().name, `${suspend?' إيقاف حساب (مخالفة)':'✔ إعادة تفعيل حساب'}: ${x.name} (${x.email})`);
        render();
      };
      /* v35 (Stage 3): status/suspended_* are admin-only columns (the
         privileged-columns trigger) — written here by the admin directly,
         not through the whitelisted idPatchUserFields. */
      if (tmLoaded()){
        tmCall('admin_suspend_user', { p_app_user_id: id, p_suspend: !!suspend, p_reason: (x.suspended&&x.suspended.reason)||'' }, {
          ok: () => finish(true),
          reject: () => alert('تعذّر تغيير حالة الحساب — لا يمكن إيقاف نفسك أو مديراً آخر'),
          fallback: connFail });
        return;
      }
      connFail(); },
    /* ---------- Warnings (v28, owner order) ----------
       « إضافة إنذار» opens the INLINE reason dialog on the user's row
       (the app's established pattern — native prompt() never appears live);
       the reason is mandatory. Warnings NEVER suspend anyone by themselves:
       at 3 the row is only HIGHLIGHTED «وصل للحد — بانتظار قرارك» — the
       suspension decision is the admin's explicit action alone (owner). */
    warnUser(id){ if (me().role!=='admin'){ alert('صلاحية غير كافية: إدارة الإنذارات للمدير فقط'); return; }
      const x=state.users.find(u=>u.id===id); if(!x || x.id===me().id || x.role==='admin') return;
      ui.warnFor = id; render(); },
    cancelWarn(){ ui.warnFor = null; render(); },
    confirmWarn(id, scope){ if (me().role!=='admin'){ alert('صلاحية غير كافية: إدارة الإنذارات للمدير فقط'); return; }
      const x=state.users.find(u=>u.id===id); if(!x) return;
      const input=warnInputEl(id, scope);
      const reason=(input?String(input.value):'').trim();
      if (!reason){ alert('اكتب سبب الإنذار أولاً — السبب إلزامي ويصل إلى المستخدم'); return; }
      if (!Array.isArray(x.warnings)) x.warnings=[];
      x.warnings.push({ id:uid('warning'), reason, at:nowISO(), byAdmin:me().name });
      idPatchUserFields(id, { warnings: x.warnings }); // v35/v38: the warnings column write (users table)
      ui.warnFor = null;
      /* v38 (Stage 6): the warning notice goes through the notify_user
         RPC (s4) so it lands in the user's server inbox — the local
         notify() below only mirrors it into this session's list. */
      sbRpc('notify_user', { p_app_user_id: id, p_text: ` أنذرتك إدارة برق (إنذار رقم ${x.warnings.length}): ${reason}` }).catch(()=>{});
      notify(id, ` أنذرتك إدارة برق (إنذار رقم ${x.warnings.length}): ${reason}`);
      audit(me().name, ` إضافة إنذار رقم ${x.warnings.length} للمستخدم ${x.name} (${x.email}): ${reason}${x.warnings.length>=3?' — وصل للحد (3 إنذارات) — بانتظار قرار الإدارة، لا إيقاف تلقائياً':''}`);
      render(); },
    /* Account deletion (v28): HARD removal of the user record, admin only,
       protected for admin accounts and self, with the app's inline two-step
       arm/confirm (no native dialogs). There is NO anonymise pattern in this
       codebase — historical attribution is by NAME SNAPSHOT: bookings and
       parcels already carry passengerName/senderName; before removal, the
       deleted user's name is stamped onto the records that only referenced
       him by id (his trips, his bookings as driver, his commission rows) so
       history keeps his name after the account is gone. */
    deleteUser(id){ if (me().role!=='admin'){ alert('صلاحية غير كافية: حذف الحسابات للمدير فقط'); return; }
      const x=state.users.find(u=>u.id===id); if(!x || x.id===me().id || x.role==='admin') return;
      const key='deluser:'+id;
      if (!ui.armed[key]){ ui.armed[key]=true; render(); return; }
      delete ui.armed[key];
      state.trips.forEach(t=>{ if (t.driverId===id && !t.driverName) t.driverName = x.name; });
      state.bookings.forEach(b=>{ if (b.driverId===id && !b.driverName) b.driverName = x.name; });
      state.commissions.forEach(c=>{ if (c.driverId===id && !c.driverName) c.driverName = x.name; });
      /* v35 (Stage 3): delete the identity rows too — children first
         (subscriptions → documents → profile → vehicles), because the
         FKs are RESTRICT; the users row goes last (points_log cascades). */
      const dRow = identityRowFor(id);
      if (dRow){
        const tid = dRow.id;
        sbRest('DELETE', 'subscriptions?driver_id=eq.' + tid)
          .then(() => sbRest('DELETE', 'documents?driver_id=eq.' + tid))
          .then(() => sbRest('DELETE', 'driver_profiles?user_id=eq.' + tid))
          .then(() => sbRest('DELETE', 'vehicles?owner_user_id=eq.' + tid))
          .then(() => sbRest('DELETE', 'users?id=eq.' + tid)).catch(()=>{});
      }
      state.users = state.users.filter(u=>u.id!==id);
      audit(me().name, ` حذف حساب المستخدم ${x.name} (${x.email}) نهائياً — تبقى سجلاته التاريخية (رحلات/حجوزات/أمانات/عمولات) منسوبة لاسمه كما هي`);
      render(); },
    /* v32 (audit A5/C2/D7): admin-only + null guard (A15) + the seat release
       the passenger path always did — pre-v32 this leaked the trip's seats
       and crashed on an unknown id. Same live-status gate as cancelBooking:
       a completed booking is a money record and is never cancelled away. */
    adminCancelBooking(id){ if (!isAdmin()){ alert('صلاحية غير كافية: الإلغاء الإداري لمدير النظام فقط'); return; }
      const b=state.bookings.find(x=>x.id===id); if(!b) return;
      if (!['pending_dispatch','pending_quote','assigned','accepted'].includes(b.status)) return;
      /* v37 (Stage 5): cancel_booking admits the admin too — the admin
         cancel goes through the SAME RPC as the passenger cancel (CONTRACT
         §6 lists cancelBooking, but a blob-only admin cancel would be
         revived by the overlay now that the cancelled guard is removed,
         so the admin path must use the RPC as well). */
      const finish = (serverRes) => {
        releaseTripSeats(b);
        b.status='cancelled'; audit(me().name,'إلغاء إداري لحجز '+id); render();
        if (serverRes) tmRefresh();
      };
      if (tmLoaded()){
        tmCall('cancel_booking', { p_booking: b.tableAppId || b.id }, {
          ok: res => finish(res),
          reject: () => alert('تعذّر إلغاء الحجز — تحقق من حالته'),
          fallback: connFail });
        return;
      }
      connFail();
    }
  };
  function baseZoneId(centerId){ const z=state.zones.find(z=>z.centerId===centerId && z.type==='base'); return z?z.id:null; }

  /* ---------- Browser history integration (v25, owner's «زر الرجوع») ----------
     Every view change pushes ONE history entry (keyed 'shell:tab'); the
     browser Back button then steps back through the app's own views instead
     of leaving the app. render() is the single funnel every navigation goes
     through, so navPush() hooks there and dedupes by key (data re-renders of
     the SAME view push nothing). popstate pops the in-memory mirror stack
     and re-renders the previous view under navGuard (no re-push, no loops).
     Logout kills the stack (navReset): Back afterwards can never resurrect
     a session view — the handler refuses to run while logged out. */
  let navStack = [];
  let navGuard = false;
  let navReset = false;
  function navHistory(){ try { return (typeof window!=='undefined' && window.history) ? window.history : null; } catch(e){ return null; } }
  function navKey(){
    const u = me(); if (!u) return null;
    if (u.role==='admin' || u.role==='staff') return 'admin:' + ui.adminTab;
    return (ui.mode==='driver' ? 'driver:' : 'passenger:') + ui.tab;
  }
  function navPush(){
    if (navGuard || navReset) return;
    const key = navKey(); if (!key) return;
    if (navStack[navStack.length-1]===key) return; // same view re-rendered — no duplicate entry
    navStack.push(key);
    const H = navHistory();
    if (H && H.pushState){ try { H.pushState({ barq:key }, ''); } catch(e){} }
  }
  function navSeed(){
    // Login/register: the stack starts at the landing view and the browser
    // entry is REPLACED, so Back from the first screen never lands pre-login.
    navReset = false; navStack = [];
    const key = navKey(); if (key) navStack.push(key);
    const H = navHistory();
    if (H && H.replaceState){ try { H.replaceState({ barq:key }, ''); } catch(e){} }
  }
  function navApplyKey(key){
    const parts = String(key||'').split(':'); const shell = parts[0], tab = parts.slice(1).join(':');
    if (shell==='admin'){ ui.adminTab = tab || 'dashboard'; return; }
    ui.tab = tab || (shell==='driver' ? 'driver' : 'home');
  }
  function onPopState(){
    if (navReset || !session || !me()) return; // logged out — Back must never resurrect a session view
    navStack.pop(); // drop the view being left
    let target = navStack[navStack.length-1];
    if (!target){ target = navKey() || 'passenger:home'; navStack = [target]; } // bottom of the stack: stay on the shell home
    navGuard = true;
    navApplyKey(target);
    render();
    navGuard = false;
  }
  if (typeof window!=='undefined' && window.addEventListener){ try { window.addEventListener('popstate', onPopState); } catch(e){} }
  window.BARQ_NAV = { stack: () => navStack.slice(), pop: () => onPopState(), isReset: () => navReset };
  /* v29 test hook (same spirit as BARQ_NAV): inspect/drive the sync bridge —
     flush() forces the pending debounced push NOW (still revision-guarded),
     pollNow() runs one poll/recovery cycle.
     v40 (Stage 8, audit L5): the BARQ_SYNC / BARQ_EXPORT seams are
     TEST-ONLY and are no longer installed in the shipped app — they
     exist only when the host page has explicitly opted in by setting
     window.__BARQ_TEST_SEAMS__ === true BEFORE this file loads (the
     test harnesses do; production never does). The seams hand out a
     full copy of the loaded state — in an admin session that includes
     platform settings — so they must not ride along in production,
     where any injected script could read them. */
  const BARQ_TEST_SEAMS = (() => { try { return typeof window !== 'undefined' && window.__BARQ_TEST_SEAMS__ === true; } catch(e){ return false; } })();
  if (BARQ_TEST_SEAMS) window.BARQ_SYNC = {
    /* v38 (Stage 6): the blob bridge is GONE — no mode/rev/flush/poll.
       The seam now exposes a full table refresh, the boot state, the
       Auth session, and the per-store loaders. */
    refresh: () => loadAllTables(),
    bootError: () => !!ui.bootError,
    auth: () => authSession ? { userId: authSession.user.id, email: authSession.user.email, expires_at: authSession.expires_at } : null,
    start: () => bootSync(),
    /* v34 (Stage 2): reference-data seam for tests — a deep copy of the
       loaded public config / geo counts / route overrides, and the loaders. */
    ref: () => ({
      loaded: REF.loaded,
      settings: REF.settings ? JSON.parse(JSON.stringify(REF.settings)) : null,
      routeOverrides: Object.assign({}, REF.routeOverrides),
      geoCounts: REF.geo ? { govs: REF.geo.governorates.length,
        liwas: REF.geo.governorates.reduce((a,g)=>a+g.liwas.length,0),
        areas: REF.geo.governorates.reduce((a,g)=>a+g.liwas.reduce((b,l)=>b+l.areas.length,0),0),
        localities: (REF.geo.flat||[]).length } : null,
      adminLoaded: REF.adminLoaded,
      adminSettings: REF.adminSettings ? JSON.parse(JSON.stringify(REF.adminSettings)) : null
    }),
    loadRef: () => loadReferenceData(),
    loadAdmin: () => loadAdminSettings(),
    /* v35 (Stage 3): identity seam for tests — a deep copy of the loaded
       identity tables (counts + maps), and the loader. */
    identity: () => ({
      loaded: REF.identity.loaded,
      counts: { users: REF.identity.users.length,
        driverProfiles: Object.keys(REF.identity.driverProfiles).length,
        vehicles: Object.keys(REF.identity.vehicles).length,
        documents: Object.values(REF.identity.documents).reduce((a,v)=>a+v.length,0),
        subscriptions: Object.keys(REF.identity.subscriptions).length,
        pointsLog: REF.identity.pointsLog.length,
        publicIdentity: REF.identity.publicIdentity.length },
      byAppId: JSON.parse(JSON.stringify(REF.identity.byAppId)),
      driverProfiles: JSON.parse(JSON.stringify(REF.identity.driverProfiles)),
      vehicles: JSON.parse(JSON.stringify(REF.identity.vehicles)),
      documents: JSON.parse(JSON.stringify(REF.identity.documents)),
      subscriptions: JSON.parse(JSON.stringify(REF.identity.subscriptions)),
      pointsLog: JSON.parse(JSON.stringify(REF.identity.pointsLog)),
      publicIdentity: JSON.parse(JSON.stringify(REF.identity.publicIdentity))
    }),
    loadIdentity: () => loadIdentityData(),
    /* v36 (Stage 4): trips/money seam for tests — a deep copy of the
       loaded table rows (counts + board), and the loader. */
    tripsMoney: () => ({
      loaded: REF.tripsMoney.loaded,
      counts: { trips: REF.tripsMoney.trips.length, bookings: REF.tripsMoney.bookings.length,
        parcels: REF.tripsMoney.parcels.length, poolParcels: REF.tripsMoney.poolParcels.length, poolBookings: REF.tripsMoney.poolBookings.length, commissions: REF.tripsMoney.commissions.length,
        payments: REF.tripsMoney.payments.length, board: REF.tripsMoney.board.length },
      board: JSON.parse(JSON.stringify(REF.tripsMoney.board))
    }),
    loadTripsMoney: () => loadTripsMoney(),
    /* v42 (Stage 10): ticket seam for tests — the e-ticket derivations
       for a booking in state (code / payload / check tag), so the
       suite can drive the driver's verification with the REAL payload
       the passenger's ticket renders. */
    ticketFor: (id) => { const b = state.bookings.find(x => x.id === id); return b ? { code: ticketCodeOf(b), payload: ticketPayload(b), check: ticketCheckOf(b) } : null; },
    /* v37 (Stage 5): complaints / notifications / audit seams for tests —
       loaded flags + row counts (+ the audit rows), and the loaders. */
    complaints: () => ({
      loaded: REF.complaints.loaded,
      count: REF.complaints.rows.length,
      rows: JSON.parse(JSON.stringify(REF.complaints.rows))
    }),
    loadComplaints: () => loadComplaints(),
    notifs: () => ({
      loaded: REF.notifs.loaded,
      count: REF.notifs.rows.length,
      rows: JSON.parse(JSON.stringify(REF.notifs.rows))
    }),
    loadNotifications: () => loadNotifications(),
    auditRows: () => ({
      loaded: REF.auditRows.loaded,
      count: REF.auditRows.rows.length,
      rows: JSON.parse(JSON.stringify(REF.auditRows.rows))
    }),
    loadAudit: (limit, offset, entity) => loadAuditRows(limit, offset, entity),
    /* v46 (Stage 14): the hybrid-location engine for tests — the
       classifier itself, the centre coordinates it resolved
       (DB rows or the constants fallback), and a locality's
       effective (pricing) centre under the owner's nearest-centre
       fare rule. */
    classify: (lat, lng) => classifyPoint(lat, lng),
    centerCoords: () => centerCoordsList(),
    effectiveCentre: (item) => localityEffectiveCentre(item),
  };
  /* v28 test/inspection handle for the report builders (same spirit as
     BARQ_NAV): the model + the two export builders, so the PDF/Excel outputs
     can be verified without a browser. */
  if (BARQ_TEST_SEAMS) window.BARQ_EXPORT = { model: () => reportModel(), csv: buildReportCsv, pdf: buildReportPdfBlob, drawPages: drawReportPages, range: () => revRange() };

  /* ================= RENDER ================= */
  function centerOptions(sel){ return state.centers.filter(c=>c.active).map(c=>`<option value="${c.id}" ${c.id===sel?'selected':''}>${esc(c.name)}</option>`).join(''); }
  function centerOptionsAll(sel){ return state.centers.map(c=>`<option value="${c.id}" ${c.id===sel?'selected':''}>${esc(c.name)}${c.active?'':' (معطّل)'}</option>`).join(''); }
  /* Passenger/driver-facing zone options show the PLAIN area name only (owner
     request 2026-12-04): no center name, no type word, no distance, no surcharge
     suffix. The surcharge still appears numerically in the price preview/breakdown.
     Admin views do NOT use this helper — they render their own detailed labels. */
  function zoneOptions(centerId, sel){ return state.zones.filter(z=>z.active && (!centerId || z.centerId===centerId)).map(z=>`<option value="${z.id}" ${z.id===sel?'selected':''}>${esc(z.name)}</option>`).join(''); }
  /* Pickup label for passenger/driver booking cards: the plain pickup AREA name,
     plus the exact address when the passenger typed one. No «من المركز» wording —
     pickup is expressed by governorate/center + area + address only. Historical
     bookings (incl. old pickupType 'door' ones) render fine through this. */
  function pickupLabel(b){
    // v17: path-based bookings show the locality name + its area, plainly.
    if (b && b.pickupPath) return esc(b.pickupPath.locality) + (b.pickupPath.area ? `<br><span class="muted">${esc(b.pickupPath.area)} — ${esc(b.pickupPath.liwa)}</span>` : '') + (b.pickupAddress ? `<br> ${esc(b.pickupAddress)}` : '');
    return esc(zoneName(b.pickupZoneId)) + (b.pickupAddress ? `<br> ${esc(b.pickupAddress)}` : '');
  }
  /* Plain endpoint text (locality — area) for admin tables and parcel cards;
     legacy records fall back to the zone name. */
  function endpointText(rec, which){
    const p = rec ? (which==='pickup' ? rec.pickupPath : rec.deliveryPath) : null;
    if (p) return esc(p.locality) + ' — ' + esc(p.area);
    return esc(zoneName(which==='pickup' ? (rec?rec.pickupZoneId:null) : (rec?rec.deliveryZoneId:null)));
  }
  /* Upfront price summary (Uber/Careem pattern): ONE calm card before confirming —
     base fare / zone fees / total as clean rows, so the passenger knows the full
     price before sending. The engine's own breakdown lines stay as small detail
     text underneath (full transparency, incl. the numeric zone-fee line). */
  function priceBox(price){ if(!price) return '';
    if (price.requiresQuote) return `<div class="price-box">${price.breakdown.map(l=>esc(l)).join('<br>')}<div class="notice warn"> ${QUOTE_MSG}</div></div>`;
    let rows = '';
    if (price.kind==='trip') rows = `<tr><td>الأجرة الأساسية</td><td>${price.fareTotal} د.أ</td></tr><tr><td>رسوم المنطقة</td><td>${price.geoCharge} د.أ</td></tr>`;
    else if (price.kind==='parcel') rows = `<tr><td>أجرة الأمانة الأساسية</td><td>${price.base} د.أ</td></tr><tr><td>إضافة الوزن</td><td>${price.weightSurcharge} د.أ</td></tr>`;
    if (rows) return `<div class="price-box"><table class="price-sum">${rows}<tr class="sum-total"><td>الإجمالي</td><td>الإجمالي: ${price.total} د.أ</td></tr></table><div class="price-detail">${price.breakdown.map(l=>esc(l)).join('<br>')}</div><div class="muted">السعر نهائي عند التأكيد — لا يتغيّر بعدها.</div></div>`;
    return `<div class="price-box">${price.breakdown.map(l=>esc(l)).join('<br>')}<div class="total">الإجمالي: ${price.total} د.أ</div><div class="muted">السعر نهائي عند التأكيد — لا يتغيّر بعدها.</div></div>`; }

  /* v38 (Stage 6): the honest failure state — signed in, but the core
     tables (identity / trips-money) could not be loaded, so there is
     NO data to show and NO stale copy to fall back to. */
  function bootErrorView(){
    return `<div class="card" style="max-width:520px;margin:40px auto;text-align:center">
      <h2>تعذّر الاتصال بخادم برق</h2>
      <p class="muted">لم تصل بيانات حسابك من الخادم، ولا توجد نسخة محلية تُعرض بدلاً عنها. تحقق من اتصالك بالإنترنت ثم حاول مجدداً.</p>
      <p><button class="btn" data-act="retryBoot">إعادة المحاولة</button>
      <button class="btn btn-ghost" data-act="logout">تسجيل الخروج</button></p></div>`;
  }
  function render(){
    const app=document.getElementById('app'); const u=me();
    /* v49 (Stage 17): admin mode hides the app's global header/footer —
       the dashboard shell carries its own chrome (body.bq-admin-mode CSS).
       The class is removed on every non-admin render (login / passenger /
       driver / boot error), so the other shells are untouched. */
    if (document.body && document.body.classList)
      document.body.classList.toggle('bq-admin-mode', !!(u && (u.role==='admin'||u.role==='staff') && !(ui.bootError && authSession)));
    /* v24 identity routing: NO manual راكب/سائق toggle — the shell follows the
       logged-in ACCOUNT on every render (approved driver → driver shell,
       everyone else → passenger shell). No stored manual override exists. */
    if (u && u.role!=='admin' && u.role!=='staff') ui.mode = (u.driver && u.driver.verification==='approved') ? 'driver' : 'passenger';
    /* v25: the header shows the user's NAME only — the «— واجهة الراكب /
       واجهة السائق» role labels were removed at the owner's order (admin and
       staff keep their functional مدير/موظف word, which is not a shell label). */
    /* v29 (owner order): the header pill shows the user's NAME ONLY — the role
       suffixes (« — مدير» / « — موظف») are gone for every role. */
    /* v63 (Stage 26, owner queue item 5ج): NO «خروج» button in the
       header any more — the header carries the name chip only, and
       logout lives solely inside the ☰ menu («تسجيل الخروج») and the
       admin drawer footer. */
    document.getElementById('hdr-user').innerHTML = u ? `<span class="chip">${esc(u.name)}</span>` : '';
    /* Stage 24 (v60): the unified ☰ button in the global header is
       visible only while a passenger/driver is logged in — the admin
       shell hides this header entirely and keeps its own menu button,
       and logged-out screens have no menu to open. */
    const hdrMenu = document.getElementById('hdr-menu');
    if (hdrMenu) hdrMenu.style.display = (u && u.role !== 'admin' && u.role !== 'staff') ? '' : 'none';
    /* Identity plan (2026-12-11): the top notifications bell — passenger
       and captain alike, all of their notifications, unread count on the
       badge. Same visibility rule as the menu button. */
    const hdrBell = document.getElementById('hdr-bell');
    if (hdrBell){
      const showBell = !!(u && u.role !== 'admin' && u.role !== 'staff');
      hdrBell.style.display = showBell ? '' : 'none';
      const unread = showBell ? unreadNotifs(u) : 0;
      const bellBadge = document.getElementById('hdr-bell-badge');
      if (bellBadge){ bellBadge.textContent = unread ? String(unread) : ''; bellBadge.style.display = unread ? '' : 'none'; }
      hdrBell.setAttribute('aria-label', unread ? ('الإشعارات — ' + unread + ' غير مقروءة') : 'الإشعارات');
    }
    if (ui.bootError && authSession){ app.innerHTML = bootErrorView(); }
    else if (!u){ app.innerHTML = ui.welcome ? welcomeView() : loginView(); }
    else if (u.role==='admin'||u.role==='staff'){ app.innerHTML = adminView(u); }
    else app.innerHTML = userShell(u);
    /* v41 (Stage 9, PRD §11.1): the splash is a brief overlay ON TOP of
       the normal first paint (never a replacement view) — the content
       renders underneath exactly as before and the overlay fades via
       the timer in bootSync(). v51 (Stage 19): the splash now carries
       the approved identity (owner guidelines 2026-12-06 §7): the
       lightning-road symbol, the name برق and the approved tagline
       «وجهتك أقرب» on the black identity surface. */
    if (ui.splash && u) app.innerHTML += `<div id="splash" style="position:fixed;inset:0;z-index:60;display:flex;flex-direction:column;gap:12px;align-items:center;justify-content:center;background:#111111;color:#fff"><img src="logo-original.png" alt="برق" style="width:104px;height:104px;border-radius:26px"><div style="font-size:32px;font-weight:900;line-height:1.2;font-family:'Cairo','IBM Plex Sans Arabic',sans-serif">برق</div><div style="font-size:16px;font-weight:700;color:#F4C430">وجهتك أقرب</div></div>`;
    initMapSlots();
    navPush(); // v25 history: one entry per distinct view (deduped inside)
  }

  /* Map slot bootstrap (Google Maps integration): after each render, any
     .barq-map-slot placeholder is turned into a real map once the API has
     loaded. Slots only exist in the DOM when mapsOn() — with no key this is a
     no-op and the page is exactly the pre-maps app. Fully guarded: a maps
     failure can never break rendering. */
  function initMapSlots(){
    try {
      if (!mapsOn() || !document.querySelectorAll) return;
      if (!document.querySelectorAll('.barq-map-slot').length) return;
      window.BARQ_MAPS.load().then(ok => {
        /* v29: RE-QUERY after the API lands — render() may have replaced the
           DOM while the script loaded, and initialising a DETACHED node was
           one half of the v28 blank-confirm-map bug (the map lived on an
           element no longer on screen). Detached slots are skipped inside
           initOneMapSlot; the live ones initialise. On load failure, route
           slots degrade to a visible route-summary card, never a blank void. */
        const slots = document.querySelectorAll('.barq-map-slot');
        if (!slots || !slots.length) return;
        slots.forEach(el => { if (ok) initOneMapSlot(el); else routeSlotFallback(el); });
      }).catch(() => { const s = document.querySelectorAll('.barq-map-slot'); if (s) s.forEach(routeSlotFallback); });
    } catch(e) { /* maps are an enhancement — never break the app over them */ }
  }
  /* A slot counts as visible when it is connected AND has a real size. Test
     stubs without layout metrics (undefined clientHeight) count as visible. */
  function slotVisible(el){
    try {
      if (el.isConnected === false) return false;
      const h = el.clientHeight, w = el.clientWidth;
      if (typeof h === 'number' && typeof w === 'number') return h > 0 && w > 0;
      return true;
    } catch(e){ return true; }
  }
  /* Defer initialisation until the slot is actually laid out (the other half
     of the v28 bug: a map created inside a hidden/zero-size container renders
     as an empty pale panel — Google tiles never paint until a resize). */
  function deferSlotInit(el){
    if (el._barqDefer) return;
    el._barqDefer = true;
    let frames = 0;
    const step = () => {
      el._barqDefer = false;
      if (el._barqInit) return;
      if (slotVisible(el) || frames >= 30){ initOneMapSlot(el); return; }
      frames++;
      el._barqDefer = true;
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(step);
      else setTimeout(step, 50);
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(step);
    else setTimeout(step, 50);
  }
  /* Visible degradation for a route slot whose map could not be created:
     a route-summary card in the map area — never a blank void, never hidden. */
  function routeSlotFallback(el){
    if (!el || el._barqInit) return;
    if (!el.getAttribute || el.getAttribute('data-kind') !== 'route'){ if (el.style) el.style.display = 'none'; return; }
    el._barqInit = true;
    const from = el.getAttribute('data-from-name') || 'نقطة الانطلاق';
    const to = el.getAttribute('data-to-name') || 'الوجهة';
    el.innerHTML = `<div class="confirm-map-fallback"><b>${esc(from)} ← ${esc(to)}</b><span>تعذّر تحميل الخريطة — تفاصيل المسار والسعر في الورقة أدناه</span></div>`;
    if (el.classList && el.classList.add) el.classList.add('confirm-map-failed');
  }
  /* After a route map exists, force a resize + re-fit once the confirm view
     is fully laid out (and again after fonts settle): tiles painted while
     the container was zero-size never appear otherwise. */
  function scheduleRouteMapRefresh(ctl){
    const M = window.BARQ_MAPS;
    if (!M || !M.refreshRouteMap) return;
    const fix = () => { try { M.refreshRouteMap(ctl); } catch(e){} };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(fix, 60));
    else setTimeout(fix, 60);
    setTimeout(fix, 350);
  }
  /* v26: the ONLY map slots left are TRACKING slots (data-kind="track") —
     the pin-picker branch, mapPinBlock and the measurement-fallback note
     were removed with the booking/parcel pin pickers (map = tracking only). */
  function initOneMapSlot(el){
    if (!el || el._barqInit) return;
    if (el.isConnected === false) return; // detached by a re-render — the live twin initialises instead
    if (!slotVisible(el)){ deferSlotInit(el); return; }
    el._barqInit = true;
    const kind = el.getAttribute('data-kind');
    if (kind==='route'){
      /* v28 confirmation-screen route map: straight centre-to-centre line
         first (instant), then the OSRM road geometry replaces it when it
         lands. v29: created only once the container is visible; a resize +
         re-fit is forced after layout; any failure degrades to the visible
         route-summary card (routeSlotFallback) — never a blank panel. */
      const M = window.BARQ_MAPS;
      const from = { lat:parseFloat(el.getAttribute('data-from-lat')), lng:parseFloat(el.getAttribute('data-from-lng')) };
      const to = { lat:parseFloat(el.getAttribute('data-to-lat')), lng:parseFloat(el.getAttribute('data-to-lng')) };
      if (!M.createRouteMap){ routeSlotFallback(el); return; }
      const ctl = M.createRouteMap(el, { from, to, fromTitle:'نقطة الانطلاق', toTitle:'الوجهة' });
      if (!ctl){ routeSlotFallback(el); return; }
      if (M.osrmRoute) M.osrmRoute(from, to).then(r => { if (r && r.geometry && ctl.setPath) ctl.setPath(r.geometry); }).catch(() => {});
      scheduleRouteMapRefresh(ctl);
      return;
    }
    if (kind==='pin'){
      /* v46 (Stage 14): the location-picker pins — the booking
         sheet's correction pin and the admin locality-coords pin.
         Created at the slot's data-lat/lng; drag-end routes by
         data-pin-for. When Maps is unavailable the slot hides and
         the surrounding flow (the cascade / the typed inputs)
         carries on — the map is an aid, never a gate. */
      const M = window.BARQ_MAPS;
      const lat = parseFloat(el.getAttribute('data-lat')), lng = parseFloat(el.getAttribute('data-lng'));
      if (!M || !M.createPinPicker || !isFinite(lat) || !isFinite(lng)){ el.style.display = 'none'; return; }
      const target = el.getAttribute('data-pin-for');
      const ctl = M.createPinPicker(el, { center: { lat, lng }, zoom: 14,
        onChange: (la, ln) => { if (target === 'sheet') onSheetPinMoved(la, ln); else if (target === 'geocoord') onGeoCoordPinMoved(la, ln); } });
      if (!ctl) el.style.display = 'none';
      return;
    }
    if (kind==='track'){
      const markers = [{ lat:parseFloat(el.getAttribute('data-driver-lat')), lng:parseFloat(el.getAttribute('data-driver-lng')), title:'السائق' }];
      const pLat = el.getAttribute('data-pickup-lat'), pLng = el.getAttribute('data-pickup-lng');
      if (pLat!==null && pLat!=='' && pLng!==null && pLng!=='') markers.push({ lat:parseFloat(pLat), lng:parseFloat(pLng), title:'نقطة الاستلام' });
      /* v29 tracking view: optional route-endpoint markers (pickup centre /
         destination centre) so the map is useful even before live sharing. */
      const fLat = el.getAttribute('data-from-lat'), fLng = el.getAttribute('data-from-lng');
      if (fLat!==null && fLat!=='' && fLng!==null && fLng!=='') markers.push({ lat:parseFloat(fLat), lng:parseFloat(fLng), title:'نقطة الانطلاق' });
      const tLat = el.getAttribute('data-to-lat'), tLng = el.getAttribute('data-to-lng');
      if (tLat!==null && tLat!=='' && tLng!==null && tLng!=='') markers.push({ lat:parseFloat(tLat), lng:parseFloat(tLng), title:'الوجهة' });
      if (!window.BARQ_MAPS.createViewerMap(el, { markers })) el.style.display = 'none';
    }
  }
  /* Passenger-side live driver tracking (maps mode only): on an assigned/
     accepted booking, a small map with the driver's marker (+ the pickup pin
     when the passenger set one) and the last-update age. NO fake movement:
     when the driver has not shared, an honest «لم يشارك السائق موقعه بعد». */
  function driverTrackHtml(b){
    if (!mapsOn()) return '';
    if (!b || !b.driverId || !['assigned','accepted'].includes(b.status)) return '';
    const drv = driverOf(b); if (!drv || !drv.driver) return '';
    const loc = drv.driver.liveLocation;
    if (!loc || loc.lat==null || loc.lng==null)
      return `<p class="muted"> لم يشارك السائق موقعه بعد — سيظهر موقعه هنا أثناء الرحلة فور تفعيله المشاركة من شاشته</p>`;
    return `<div class="map-block"><label> موقع سائقك الآن</label>
    <div class="barq-map-slot barq-map" data-kind="track" data-driver-lat="${loc.lat}" data-driver-lng="${loc.lng}" data-pickup-lat="${b.pickupLat!=null ? b.pickupLat : ''}" data-pickup-lng="${b.pickupLng!=null ? b.pickupLng : ''}"></div>
    <p class="muted">آخر تحديث ${esc(minsAgoText(loc.at))}</p></div>`;
  }

  /* v29 EXPLICIT TRIP TRACKING (owner order — the v28 inline snippet was too
     easy to miss): BOTH sides get a named button into a dedicated tracking
     view. Passenger: « تتبع الرحلة» on accepted/in-progress cards in
     حجوزاتي. Driver: « خريطة الرحلة» on his active bookings. The view
     reuses the existing maps module + the driver's location-sharing data:
       - driver sharing → viewer map with his live marker (+ pickup pin when
         set, + the two route centres), last-update age, status timeline.
       - driver not sharing yet → the route map between the two centres plus
         an honest status text (never a fake position).
       - no Maps key → status text + timeline only (the app is unchanged). */
  function trackMapSlotHtml(b, drv){
    if (!mapsOn()) return '';
    const fc = centerById(b.fromId), tc = centerById(b.toId);
    const loc = drv && drv.driver ? drv.driver.liveLocation : null;
    if (loc && loc.lat != null && loc.lng != null){
      return `<div class="map-block"><div class="barq-map-slot barq-map track-map" data-kind="track" data-driver-lat="${loc.lat}" data-driver-lng="${loc.lng}" data-pickup-lat="${b.pickupLat!=null ? b.pickupLat : ''}" data-pickup-lng="${b.pickupLng!=null ? b.pickupLng : ''}" data-from-lat="${fc && fc.lat!=null ? fc.lat : ''}" data-from-lng="${fc && fc.lng!=null ? fc.lng : ''}" data-to-lat="${tc && tc.lat!=null ? tc.lat : ''}" data-to-lng="${tc && tc.lng!=null ? tc.lng : ''}"></div>
      <p class="muted">آخر تحديث لموقع السائق ${esc(minsAgoText(loc.at))}</p></div>`;
    }
    if (fc && tc && fc.lat != null && fc.lng != null && tc.lat != null && tc.lng != null){
      return `<div class="map-block"><div class="barq-map-slot barq-map track-map" data-kind="route" data-from-lat="${fc.lat}" data-from-lng="${fc.lng}" data-to-lat="${tc.lat}" data-to-lng="${tc.lng}" data-from-name="${esc(centerName(b.fromId))}" data-to-name="${esc(centerName(b.toId))}"></div></div>`;
    }
    return '';
  }
  function trackView(u){
    const b = state.bookings.find(x => x.id === ui.trackId);
    if (!b) return `<div class="card">${viewHeadHtml(' تتبع الرحلة')}<p class="muted">هذا الحجز لم يعد متاحاً.</p></div>`;
    const isDriverSide = b.driverId === u.id;
    const drv = driverOf(b);
    const sharing = !!(drv && drv.driver && drv.driver.sharingLocation);
    const loc = drv && drv.driver ? drv.driver.liveLocation : null;
    const hasLoc = !!(loc && loc.lat != null && loc.lng != null);
    let panel = '';
    if (isDriverSide){
      panel = `<p><b>نقطة الاستلام:</b> ${pickupLabel(b)}<br><b>الوجهة:</b> ${esc(centerName(b.toId))}</p>
      ${sharing
        ? `<p class="notice ok"> مشاركة موقعك مفعّلة — يراك الراكب على الخريطة الآن.${hasLoc ? ` آخر موقع مسجّل ${esc(minsAgoText(loc.at))}.` : ''}</p>`
        : `<p class="notice warn"> مشاركة موقعك متوقفة — فعّلها ليتمكّن الراكب من تتبّعك أثناء الرحلة.</p>`}
      <p><button class="btn-sm ${sharing ? 'btn-ghost' : ''}" data-act="toggleLocationShare">${sharing ? 'إيقاف مشاركة موقعي' : ' تفعيل مشاركة موقعي'}</button></p>`;
    } else if (!b.driverId || !drv){
      panel = `<p class="notice warn">بانتظار قبول سائق لهذا الطلب — ستظهر خريطة التتبّع هنا فور قبول سائق.</p>`;
    } else {
      panel = `${captainCard(b)}
      ${sharing && hasLoc
        ? `<p class="notice ok"> السائق يشارك موقعه الآن — موقعه الحي ظاهر على الخريطة أعلاه.</p>`
        : `<p class="notice warn"> لم يشارك السائق موقعه بعد — سيظهر موقعه الحي على هذه الخريطة فور تفعيله المشاركة من شاشته.</p>`}`;
    }
    return `<div class="card">${viewHeadHtml(isDriverSide ? ' خريطة الرحلة' : ' تتبع الرحلة')}
    <p class="confirm-route"><b>${esc(centerName(b.fromId))} ← ${esc(centerName(b.toId))}</b><br><span class="muted"> ${fmtDT(b.datetime)} — الاستلام: ${pickupLabel(b)}</span></p>
    ${bookingTimeline(b)}
    ${trackMapSlotHtml(b, drv)}
    ${panel}
    </div>`;
  }

  /* v48 (Stage 16): the owner's 8-point auth UX review — the card opens
     with «تسجيل الدخول | حساب جديد» tabs (ui.authTab, default login) and
     each tab shows only its own form; the duplicated in-card brand hero
     is gone (the top bar already carries logo + tagline); «نسيت كلمة
     المرور؟» sits directly under the login password field; every
     password field has a show/hide toggle (A.togglePw); every input has
     a placeholder and the right type/inputmode/autocomplete. The reset
     form renders NO password input (it emails a recovery link — the new
     password is set on Supabase's hosted page), so it needs no toggle.
     Field names and the four A.* handlers are unchanged. */
  function welcomeView(){ return `<div id="splash" class="welcome-screen">
    <img src="logo-original.png" alt="برق" class="welcome-logo">
    <div class="welcome-name">برق</div><div class="welcome-tag">وجهتك أقرب</div>
    <div class="welcome-road" aria-hidden="true"></div>
    <button type="button" class="welcome-start" onclick="A.startWelcome('register')">ابدأ الآن</button>
    <button type="button" class="welcome-login" onclick="A.startWelcome('login')">تسجيل الدخول</button></div>`; }
  function loginView(){ return `<div class="login-wrap"><div class="card auth-card">
    <div class="auth-brand"><img src="logo-original.png" alt="" class="auth-logo"><div class="auth-tag">وجهتك أقرب</div></div>
    <div class="tabs auth-tabs" role="tablist" aria-label="تسجيل الدخول أو إنشاء حساب جديد"><button type="button" role="tab" aria-selected="${ui.authTab!=='register'}" class="auth-tab${ui.authTab!=='register'?' active':''}" data-act="setAuthTab" data-arg="login">تسجيل الدخول</button><button type="button" role="tab" aria-selected="${ui.authTab==='register'}" class="auth-tab${ui.authTab==='register'?' active':''}" data-act="setAuthTab" data-arg="register">حساب جديد</button></div>
    ${ui.authTab==='register' ? `<h3>إنشاء حساب جديد (راكب — ويمكنك التقديم كسائق لاحقاً)</h3>
    <form onsubmit="A.register(event)"><label>الاسم</label><input name="name" placeholder="الاسم الكامل" autocomplete="name" required>
    <label>الهاتف</label><input name="phone" type="tel" inputmode="tel" placeholder="رقم الهاتف" autocomplete="tel" required><label>البريد</label><input name="email" type="email" placeholder="البريد الإلكتروني" autocomplete="email" required>
    <label>كلمة المرور</label><div class="pw-wrap"><input name="password" type="password" placeholder="كلمة المرور" autocomplete="new-password" required><button type="button" class="pw-eye" onclick="A.togglePw(this)" aria-label="إظهار كلمة المرور">إظهار</button></div>
    <p><button class="btn-cyan" style="width:100%">إنشاء حساب</button></p></form>`
    : `<h2>تسجيل الدخول</h2>
    <form onsubmit="A.login(event)"><label>البريد الإلكتروني أو رقم الهاتف</label><input name="identifier" type="text" placeholder="البريد الإلكتروني أو رقم الهاتف" autocomplete="username" required oninput="A.loginFieldEdit()">
    <label>كلمة المرور</label><div class="pw-wrap"><input name="password" type="password" placeholder="كلمة المرور" autocomplete="current-password" required oninput="A.loginFieldEdit()"><button type="button" class="pw-eye" onclick="A.togglePw(this)" aria-label="إظهار كلمة المرور">إظهار</button></div>
    <p class="forgot-row"><a href="#" class="forgot-link" onclick="A.forgotPassword(event)">نسيت كلمة المرور؟</a></p>
    <div id="login-error" class="notice err" role="alert" style="${ui.loginError?'':'display:none'}">${ui.loginError?esc(ui.loginError):''}</div>
    <p><button class="btn" style="width:100%">دخول</button></p></form>
    ${ui.resetOpen?`<form onsubmit="A.resetPassword(event)"><label>البريد الإلكتروني</label><input name="email" type="email" placeholder="البريد الإلكتروني" autocomplete="email" required>
    ${ui.resetMsg?`<div class="notice ok" role="status">${esc(ui.resetMsg)}</div>`:''}
    <p><button class="btn-sm btn" style="width:100%">إرسال رابط إعادة التعيين</button></p>
    <p style="margin:0"><a href="#" onclick="A.closeReset();return false">إلغاء</a></p></form>`:''}`}
    </div></div>`;
  }

  /* ---------- Inline SVG icons (v25 design package) ----------
     ONE stroke style (24 viewBox, stroke=currentColor, no fill) for all
     NAVIGATION and MENU icons — the bottom bar and «القائمة» rows no longer
     use emoji. Stage 27 (v64, queue item 6) extends the same rule to the
     CONTENT areas: decorative emoji are gone from screens, titles and
     buttons, and the text alone carries the meaning. What survives is
     listed in TEST_RESULTS §69: the four home tile-visuals + two driver
     tile-visuals (the service's ONE icon each), the typographic symbols
     ★ ☆ ✓ ✔ ✖ ✕ ♥ → ← ↺ ↩ ☰ ▴ ▾, and the seat-map driver's seat, which
     now uses this same SVG set (ic('car')) instead of an emoji. */
  const ICON_PATHS = {
    home: '<path d="M4 11l8-7 8 7"/><path d="M6 9.5V20h12V9.5"/><path d="M10 20v-5h4v5"/>',
    bus: '<rect x="4" y="3.5" width="16" height="13.5" rx="2.5"/><path d="M4 10.5h16"/><circle cx="8.2" cy="19.5" r="1.3"/><circle cx="15.8" cy="19.5" r="1.3"/><path d="M8 13.8h.01M16 13.8h.01"/>',
    ticket: '<path d="M4 8a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v2.3a2.7 2.7 0 0 0 0 5.4V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-2.3a2.7 2.7 0 0 0 0-5.4z"/><path d="M13.5 7v2M13.5 11v2M13.5 15v2"/>',
    menu: '<path d="M9.5 6.5H20M9.5 12H20M9.5 17.5H20"/><circle cx="5" cy="6.5" r="1.1"/><circle cx="5" cy="12" r="1.1"/><circle cx="5" cy="17.5" r="1.1"/>',
    user: '<circle cx="12" cy="8" r="3.6"/><path d="M5 20c.8-3.4 3.6-5 7-5s6.2 1.6 7 5"/>',
    star: '<path d="M12 4l2.5 5.1 5.6.7-4.1 3.9 1.1 5.5L12 16.5l-5.1 2.7L8 13.7 3.9 9.8l5.6-.7z"/>',
    heart: '<path d="M12 20.3C7.2 16.4 3.8 13.2 3.8 9.7 3.8 7.1 5.7 5.2 8 5.2c1.6 0 3.1.8 4 2.1.9-1.3 2.4-2.1 4-2.1 2.3 0 4.2 1.9 4.2 4.5 0 3.5-3.4 6.7-8.2 10.6z"/>',
    box: '<path d="M4 8l8-4.5L20 8v8l-8 4.5L4 16z"/><path d="M4 8l8 4.5L20 8"/><path d="M12 12.5V20"/>',
    bell: '<path d="M6 16v-5.5C6 7 8.6 4.5 12 4.5s6 2.5 6 6V16l1.5 3h-15z"/><path d="M10.2 21a2 2 0 0 0 3.6 0"/>',
    car: '<path d="M5.5 15.5L7 9.9A2 2 0 0 1 8.9 8.4h6.2A2 2 0 0 1 17 9.9l1.5 5.6"/><rect x="4" y="15.5" width="16" height="4" rx="1"/><circle cx="8" cy="17.5" r=".9"/><circle cx="16" cy="17.5" r=".9"/>',
    receipt: '<path d="M6 3.5h12V20l-2-1.4L14 20l-2-1.4L10 20l-2-1.4L6 20z"/><path d="M9 8h6M9 12h6"/>',
    help: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.5"/><path d="M6.6 6.6l3.9 3.9M13.5 13.5l3.9 3.9M17.4 6.6l-3.9 3.9M10.5 13.5l-3.9 3.9"/>',
    logout: '<path d="M14 4h3.5A1.5 1.5 0 0 1 19 5.5v13A1.5 1.5 0 0 1 17.5 20H14"/><path d="M3.5 12H15M11 6.5L16.5 12 11 17.5"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
    chat: '<path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7a2.5 2.5 0 0 1-2.5 2.5H12l-4.5 4.2V16H6.5A2.5 2.5 0 0 1 4 13.5z"/>',
    calendar: '<rect x="4" y="6" width="16" height="14" rx="2"/><path d="M4 10.5h16M8.5 4v4M15.5 4v4"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    /* v28: the back arrow — in RTL «back» points RIGHT (toward the reading start) */
    back: '<path d="M4 12h15"/><path d="M13.5 6L19.5 12l-6 6"/>'
  };
  function ic(name){ return `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name]||''}</svg>`; }
  /* Designed empty state (v25): icon + one line + one action — used by the
     departure board, حجوزاتي, أماناتي, الإشعارات and favourites instead of
     bare muted text. */
  function emptyStateHtml(icon, text, btnLabel, onclick){
    return `<div class="empty-state"><div class="es-ic">${ic(icon)}</div><p>${text}</p>${btnLabel?`<button type="button" class="btn" onclick="${onclick}">${btnLabel}</button>`:''}</div>`;
  }
  /* Circular back button (v28, owner's Uber/Careem screenshots): ONE component
     used everywhere a visible in-app back affordance is needed — floating over
     the confirmation map (variant 'map', positioned by CSS at the top-right)
     or in-flow at the head of a sub-screen (default variant). It always runs
     A.goBack, i.e. the v25 history mechanism (browser Back parity). */
  function backBtnHtml(variant){
    return `<button type="button" class="back-btn${variant==='map'?' map-back':''}" data-act="goBack" aria-label="رجوع">${ic('back')}</button>`;
  }
  /* In-flow header row for sub-screens: back button + heading (RTL: the first
     child renders at the RIGHT — the owner's top-right placement). */
  function viewHeadHtml(headingHtml){
    return `<div class="view-head">${backBtnHtml()}<h2>${headingHtml}</h2></div>`;
  }

  /* v24 shells (owner's order): the bottom bar has EXACTLY four tabs per
     shell; everything else moved into the «القائمة» menu screen. There is NO
     manual راكب/سائق toggle any more — render() derives ui.mode from the
     logged-in account (approved driver → driver shell, otherwise passenger
     shell). Views opened from «القائمة» highlight the «القائمة» tab. */
  const PASS_MENU_TABS = ['menu','profile','points','favorites','parcels','notifs','assistant','driver','support','privacy','terms'];
  const PASS_TABS = ['home','trips','mybookings','chat','results','confirm','request','track','tripdetails','ticket'].concat(PASS_MENU_TABS);
  const DRV_MENU_TABS = ['menu','profile','dues','driverprofile','favorites','notifs','assistant','support','privacy','terms'];
  const DRV_TABS = ['driver','trips','mytrips','book','parcels','mybookings','results','confirm','request','track','tripdetails','ticket'].concat(DRV_MENU_TABS);

  function userShell(u){
    const shell = ui.mode==='driver' ? 'driver' : 'passenger';
    // A tab that does not belong to this shell (e.g. the account was approved
    // as a driver mid-session) falls back to the shell's home on this render.
    if (shell==='driver' && !DRV_TABS.includes(ui.tab)) ui.tab='driver';
    if (shell==='passenger' && !PASS_TABS.includes(ui.tab)) ui.tab='home';
    const unread = unreadNotifs(u);
    const badge = unread ? ` <span class="badge bad">${unread}</span>` : '';
    const tabs = shell==='driver'
      ? [['driver',ic('home'),'الرئيسية'],['dues',ic('receipt'),'التقارير']] 
      : [['home',ic('home'),'الرئيسية'],['mybookings',ic('ticket'),'رحلاتي'],['menu',ic('menu'),'القائمة'+badge]];
    const activeTab = shell==='driver'
      ? (ui.tab==='dues' ? 'dues' : 'driver')
      : (PASS_MENU_TABS.includes(ui.tab) ? 'menu' : (['chat','results','confirm','request'].includes(ui.tab) ? 'home' : (ui.tab==='track' || ui.tab==='ticket' ? 'mybookings' : (ui.tab==='tripdetails' ? 'trips' : ui.tab))));
    let body='';
    /* v41 (Stage 9, PRD §11.1): a brand-new user (users.onboarded_at
       still null — the Stage 9 backfill stamped everyone who existed
       at cutover) gets the intro card on top of his home until he
       finishes or skips it; mark_onboarded stamps him server-side so
       it never returns, on any device. */
    const obCard = (REF.identity.loaded && 'onboardedAt' in u && !u.onboardedAt) ? onboardingCard(u) : '';
    if (ui.tab==='home') body = obCard + homeView(u);
    else if (ui.tab==='results') body=resultsView(u);
    else if (ui.tab==='confirm') body=confirmView(u);
    else if (ui.tab==='request') body=requestCarView(u);
    else if (ui.tab==='chat') body=chatView(u);
    else if (ui.tab==='trips') body=tripsView(u);
    else if (ui.tab==='tripdetails') body=tripDetailsView(u);
    else if (ui.tab==='ticket') body=ticketView(u);
    else if (ui.tab==='mybookings') body=myBookings(u);
    else if (ui.tab==='track') body=trackView(u);
    else if (ui.tab==='parcels') body=parcelsView(u);
    else if (ui.tab==='notifs') body=notifView(u);
    else if (ui.tab==='driver') body=driverView(u);
    else if (ui.tab==='support') body=supportView(u);
    else if (ui.tab==='privacy') body=privacyView();
    else if (ui.tab==='terms') body=termsView();
    else if (ui.tab==='menu') body=menuView(u);
    else if (ui.tab==='profile') body=profileView(u);
    else if (ui.tab==='points') body=pointsView(u);
    else if (ui.tab==='assistant') body=assistantView(u);
    else if (ui.tab==='favorites') body=favoritesView(u);
    else if (ui.tab==='book') body=bookView(u);
    else if (ui.tab==='dues') body=driverDuesView(u);
    else if (ui.tab==='driverprofile') body=driverProfileView(u);
    else if (ui.tab==='mytrips') body=driverTripsView(u);
    return `${u.status==='suspended'?`<div class="notice err"> ${SUSP_MSG} — لا يمكنك إنشاء حجوزات أو أمانات أو استقبال طلبات جديدة حتى إعادة التفعيل.</div>`:''}${u.driver?`<div class="row" style="justify-content:flex-end"><span class="badge ${u.driver.verification==='approved'?'ok':u.driver.verification==='rejected'?'bad':'warn'}">حالة السائق: ${verificationAr(u.driver.verification)}</span></div><p></p>`:''}<nav class="bottom-nav">${tabs.map(t=>`<button class="bnav-btn${activeTab===t[0]?' active':''}" onclick="A.setTab('${t[0]}')"><span class="bnav-ic">${t[1]}</span><span class="bnav-lb">${t[2]}</span></button>`).join('')}</nav>${body}${ui.sheet ? sheetViewHtml(u) : ''}`;
  }

  /* «القائمة» menu screen (v24): sectioned list in the style of the owner's
     reference account menus — icon + label + optional value/badge + chevron.
     Every row routes to an existing view/action; nothing here is decorative. */
  function menuRow(icon, label, onclick, tail){
    return `<button type="button" class="menu-row" onclick="${onclick}"><span class="menu-ic">${icon}</span><span class="menu-lb">${label}</span>${tail||''}<span class="menu-chv">‹</span></button>`;
  }
  function menuView(u){
    const unread = unreadNotifs(u);
    const notifTail = unread ? `<span class="badge bad">${unread}</span>` : '';
    if (ui.mode==='driver'){
      return `<div class="card menu-card"><div class="cmp-profile"><span class="pf-avatar pf-initials">${esc((u.name||'؟').trim().charAt(0))}</span><div class="pf-name">${esc(u.name)}</div></div><h2>${ic('menu')} القائمة</h2>
      <h3 class="menu-sec">حسابي</h3>
      ${menuRow(ic('user'),'المعلومات الشخصية',"A.setTab('profile')")}
      ${menuRow(ic('car'),'ملف السائق وسيارتي',"A.setTab('driverprofile')")}
      ${menuRow(ic('receipt'),'مستحقاتي',"A.setTab('dues')",`<span class="menu-val">${driverDuesOwed(u.id).toFixed(2)} د.أ</span>`)}
      ${menuRow(ic('box'),'مهام الأمانات',"A.setTab('parcels')",(()=>{ const n=claimableParcels(u).length; return n?`<span class="badge bad">${n}</span>`:''; })())}
      ${menuRow(ic('heart'),'العناوين المفضلة',"A.setTab('favorites')")}
      ${menuRow(ic('bell'),'الإشعارات',"A.setTab('notifs')",notifTail)}
      <h3 class="menu-sec">الدعم</h3>
      ${menuRow(ic('help'),'الدعم والمساعدة',"A.setTab('support')")}
      <h3 class="menu-sec">قانوني</h3>
      ${menuRow(ic('receipt'),'سياسة الخصوصية',"A.setTab('privacy')")}
      ${menuRow(ic('receipt'),'الشروط والأحكام',"A.setTab('terms')")}
      <p></p>
      ${menuRow(ic('logout'),'تسجيل الخروج',"A.logout()")}
      </div>`;
    }
    return `<div class="card menu-card"><div class="cmp-profile"><span class="pf-avatar pf-initials">${esc((u.name||'؟').trim().charAt(0))}</span><div class="pf-name">${esc(u.name)}</div></div><h2>${ic('menu')} القائمة</h2>
    <h3 class="menu-sec">حسابي</h3>
    ${menuRow(ic('user'),'المعلومات الشخصية',"A.setTab('profile')")}
    ${menuRow(ic('star'),'نقاطي',"A.setTab('points')",`<span class="menu-val">${pointsOf(u)} نقطة</span>`)}
    ${menuRow(ic('heart'),'العناوين المفضلة',"A.setTab('favorites')")}
    ${menuRow(ic('box'),'أماناتي',"A.setTab('parcels')")}
    ${menuRow(ic('bell'),'الإشعارات',"A.setTab('notifs')",notifTail)}
    <h3 class="menu-sec">خدمات</h3>
    ${menuRow(ic('chat'),'مساعد برق الذكي',"A.setTab('assistant')")}
    ${menuRow(ic('car'),'التقديم كسائق',"A.setTab('driver')")}
    <h3 class="menu-sec">الدعم</h3>
    ${menuRow(ic('help'),'الدعم والمساعدة',"A.setTab('support')")}
    <h3 class="menu-sec">قانوني</h3>
    ${menuRow(ic('receipt'),'سياسة الخصوصية',"A.setTab('privacy')")}
    ${menuRow(ic('receipt'),'الشروط والأحكام',"A.setTab('terms')")}
    <p></p>
    ${menuRow(ic('logout'),'تسجيل الخروج',"A.logout()")}
    </div>`;
  }

  /* Personal info (v25 rebuild — the owner's Careem-style reference): a large
     avatar (the user's own photo, or his initial) with a photo-upload
     affordance, a READ-ONLY «رقم المستخدم» row (the account's phone — a
     stable identifier, deliberately NOT any "verified number" concept), and
     tappable rows (label + value or «غير مضاف» + chevron) for الاسم الكامل /
     البريد الإلكتروني / رقم الهاتف / تاريخ الميلاد / الجنس. Tapping a row
     opens its INLINE editor (the app's quote/dues pattern: ui.profileEdit +
     an input under the row + حفظ/إلغاء) — saving validates and syncs to the server. The driver sees this same screen from his «القائمة»;
     his vehicle/work editing stays in «ملف السائق وسيارتي». */
  function profileEditorHtml(field, u){
    let input = '';
    if (field==='name') input = `<input id="pf-name" value="${esc(u.name||'')}" placeholder="الاسم الكامل">`;
    else if (field==='email') input = `<input id="pf-email" type="email" value="${esc(u.email||'')}" placeholder="البريد الإلكتروني">`;
    else if (field==='phone') input = `<input id="pf-phone" value="${esc(u.phone||'')}" placeholder="رقم الهاتف">`;
    else if (field==='dob') input = `<input id="pf-dob" type="date" value="${esc(u.dob||'')}">`;
    else if (field==='gender') input = `<select id="pf-gender"><option value="" ${!u.gender?'selected':''}>غير مضاف</option><option value="ذكر" ${u.gender==='ذكر'?'selected':''}>ذكر</option><option value="أنثى" ${u.gender==='أنثى'?'selected':''}>أنثى</option></select>`;
    return `<div class="pf-editor">${input}<p class="row" style="margin-bottom:0"><button type="button" class="btn-sm btn-ok" onclick="A.profileSaveField('${field}')">حفظ</button><button type="button" class="btn-sm btn-ghost" data-act="profileCancelEdit">إلغاء</button></p></div>`;
  }
  function profileView(u){
    const avatar = imgSrc(u.photo)
      ? `<img class="pf-avatar" src="${imgSrc(u.photo)}" alt="الصورة الشخصية">`
      : `<span class="pf-avatar pf-initials">${esc((u.name||'؟').trim().charAt(0))}</span>`;
    const editRow = (field, label, value) => `<div class="pf-rowwrap"><button type="button" class="menu-row pf-row" onclick="A.profileEdit('${field}')"><span class="menu-lb">${label}</span><span class="menu-val">${value?esc(value):'غير مضاف'}</span><span class="menu-chv">‹</span></button>${ui.profileEdit===field?profileEditorHtml(field, u):''}</div>`;
    return `<div class="card profile-card">${viewHeadHtml(ic('user') + ' المعلومات الشخصية')}
    <div class="pf-head">${avatar}
    <label class="btn-sm btn-ghost pf-photo-btn"> ${u.photo?'تغيير الصورة':'إضافة صورة شخصية'}<input type="file" accept="image/*" style="display:none" onchange="A.profilePhotoInput(event)"></label>
    <div class="pf-name">${esc(u.name)}</div></div>
    <div class="pf-rowwrap"><div class="menu-row pf-row"><span class="menu-lb">رقم المستخدم</span><span class="menu-val">${esc(u.phone)}</span></div></div>
    ${editRow('name','الاسم الكامل',u.name)}
    ${editRow('email','البريد الإلكتروني',u.email)}
    ${editRow('phone','رقم الهاتف',u.phone)}
    ${editRow('dob','تاريخ الميلاد',u.dob)}
    ${editRow('gender','الجنس',u.gender)}
    ${u.driver?`<p class="muted" style="margin-top:12px">حالة السائق: ${verificationAr(u.driver.verification)} — تعديل بيانات السائق والمركبة من «القائمة» ← «ملف السائق وسيارتي»</p>`:''}
    </div>`;
  }

  /* Points screen (v24): the v23 points card, reachable on its own from
     «القائمة» → «نقاطي» (it also still tops «حجوزاتي» as before). */
  function pointsView(u){ return pointsCardHtml(u); }

  /* ---------- Stage 23: BARQ assistant (Gemini via Edge Function) ----------
     The browser holds NO model key: it posts the conversation turns with
     the user's own JWT to the barq-assistant Edge Function, which alone
     holds the secret. The assistant never books or quotes from itself —
     the function enforces that server-side. */
  function assistantState(){ if (!ui.assistant) ui.assistant = { msgs: [], busy: false }; return ui.assistant; }
  function assistantView(u){
    const st = assistantState();
    const bubbles = st.msgs.length ? st.msgs.map(m => m.role === 'user'
      ? `<div class="as-row me"><div class="as-bubble me">${esc(m.content)}</div></div>`
      : `<div class="as-row"><div class="as-bubble bot">${esc(m.content)}</div></div>`).join('')
      : `<div class="as-row"><div class="as-bubble bot">أهلاً ${esc(u.name)}  أنا مساعد برق. اسألني مثلاً: «شو في رحلات من المفرق لعمّان بكرة؟» أو «شو حالة حجوزاتي؟» أو «كيف بدفع للسائق؟»</div></div>`;
    return `<div class="card"><h2> مساعد برق</h2>
    <p class="muted">أجيبك من بيانات برق الحقيقية (الرحلات المنشورة والأسعار الثابتة وحجوزاتك). لا أستطيع إنشاء حجز بنفسي — أرشدك للخطوات داخل التطبيق.</p>
    <div class="as-msgs">${bubbles}${st.busy ? '<div class="as-row"><div class="as-bubble bot">…جارٍ التفكير</div></div>' : ''}</div>
    <div class="as-compose"><input id="as-input" placeholder="اكتب سؤالك هنا…" ${st.busy ? 'disabled' : ''}><button class="btn" data-act="assistantSend" ${st.busy ? 'disabled' : ''}>إرسال</button></div>
    </div>`;
  }

  /* Favourite addresses (v24): add form + saved list. Each favourite can be
     used as the booking pickup address (A.useFavorite — text field only) or
     deleted. Storage: user.favorites in the synced state, cap FAVORITES_MAX. */
  function favoritesView(u){
    const favs = u.favorites||[];
    return `<div class="card">${viewHeadHtml('♥ العناوين المفضلة')}
    <form onsubmit="A.addFavorite(event)"><div class="grid g2">
    <div><label>اسم العنوان (مثال: البيت، الشغل)</label><input name="label" id="fav-label" required placeholder="البيت"></div>
    <div><label>العنوان</label><input name="address" required placeholder="مثال: مغير السرحان – الشارع الرئيسي، منزل 12"></div></div>
    <p><button class="btn"> إضافة عنوان</button> <span class="muted">حتى ${FAVORITES_MAX} عناوين — استخدم أي عنوان كعنوان استلام بضغطة واحدة</span></p></form>
    ${favs.length?favs.map(f=>`<div class="bk-card cmp-item"><div class="bk-head cmp-item-top"><div><b>♥ ${esc(f.label)}</b><br><span class="muted"> ${esc(f.address)}</span></div></div>
    <p class="row" style="margin-bottom:0"><button class="btn-sm btn" onclick="A.useFavorite('${f.id}')">استخدام كعنوان استلام</button>
    <button class="btn-sm btn-bad" onclick="A.deleteFavorite('${f.id}')">حذف</button></p></div>`).join(''):emptyStateHtml('heart','لا عناوين مفضلة بعد — أضف عنوانك الأول من النموذج أعلاه','أضف عنواناً',"A.focusFavForm()")}
    </div>`;
  }

  /* ---------- Published-trip card helpers (v25 board, kept in v26) ----------
     Per-seat price + the viability rule: a published trip is honestly
     «✔ رحلة مؤكدة الانطلاق» only once booked seats reach the admin's
     settings.viabilityMinSeats (default 2) — below it the card says
     «بانتظار اكتمال الحجز» instead of pretending certainty. Shared by the
     chat's matching-trip offer and the v26 results view. */
  function tripPricePerSeat(t){ return P.computeTripPrice({ fromId:t.fromId, toId:t.toId, seats:1, pickupZone:zoneById(baseZoneId(t.fromId)), dropoffZone:zoneById(baseZoneId(t.toId)), settings:S() }); }
  function tripViable(t){ const min = Math.max(1, parseInt(S().viabilityMinSeats, 10) || 2); return (t.bookedSeats||0) >= min; }
  /* ================= v42 (Stage 10, Bundle 1 — أ1): the trips screen as
     a TIMETABLE BOARD (the design images IMG_0626/0627/0630: an airport
     departures board — the owner's flight-app vision). Published trips
     (open AND full) from today on, grouped by day, sorted by departure
     time; filters for من/إلى/التاريخ/عدد المقاعد; a prominent
     seats-left counter with the «مقعد واحد متاح» scarcity state; full
     trips stay VISIBLE as «ممتلئة» (IMG_0630: «إظهار الرحلات
     الممتلئة») instead of disappearing. The seats filter never hides
     a full trip; a trip that cannot fit the requested party is badged
     as such. The old viability badge («بانتظار اكتمال الحجز») is NOT
     carried into the rebuilt card: the owner ruled (2026-12-06) that
     there is NO minimum-passenger rule — trips depart on schedule.
     The settings key itself is untouched (Bundle 2+ may retire it). */
  function boardFilters(){ if (!ui.board) ui.board = { fromId:'', toId:'', date:'', seats:1 }; return ui.board; }
  function seatsLeftBadge(t){
    const left = Math.max(0, t.availableSeats || 0);
    if (left <= 0) return '<span class="badge bad">ممتلئة</span>';
    if (left === 1) return '<span class="badge warn">مقعد واحد متاح</span>';
    return `<span class="badge ok">متبقٍ ${left} مقاعد</span>`;
  }
  function boardDayLabel(dayStr){
    const today = chatDateStr(new Date()); // local day — was nowISO() (UTC), which disagreed with the local tomorrow below between 21:00-24:00 UTC
    const tmr = new Date(); tmr.setDate(tmr.getDate() + 1);
    const tmrStr = chatDateStr(tmr);
    const wd = ['الأحد','الاثنين','الثلاثاء','الأربعاء','الخميس','الجمعة','السبت'][new Date(dayStr + 'T12:00:00').getDay()];
    if (dayStr === today) return `اليوم — ${wd} ${dayStr}`;
    if (dayStr === tmrStr) return `غداً — ${wd} ${dayStr}`;
    return `${wd} ${dayStr}`;
  }
  function boardTrips(){
    const f = boardFilters();
    const today = chatDateStr(new Date()); // local day, matching t.datetime wall times
    const want = Math.max(1, parseInt(f.seats, 10) || 1);
    return state.trips
      .filter(t => (t.status === 'open' || t.status === 'full') && String(t.datetime).slice(0, 10) >= today)
      .filter(t => (!f.fromId || t.fromId === f.fromId) && (!f.toId || t.toId === f.toId) && (!f.date || String(t.datetime).slice(0, 10) === f.date))
      .filter(t => { const left = Math.max(0, t.availableSeats || 0); return left === 0 || left >= want; })
      .sort((a, b) => String(a.datetime).localeCompare(String(b.datetime)));
  }
  /* The board trip card (flight style): big departure time, route,
     driver + rating, vehicle + plate, the fixed per-seat price, the
     seats-left state, and the two actions — «تفاصيل الرحلة» (أ2) and
     the existing inline seat-booking action. Used by the board and by
     the chat's matching-trip offer. */
  /* v68 (Stage 31): the board card rebuilt to the prototype's
     flight-card composition — route + black time pill on top, one
     chip row for the meta badges, a dashed footer with the price
     block and the actions. Every dynamic string, badge and action
     is the one the old card carried; only the grouping changed. */
  function boardCardHtml(u, t){
    const drv = state.users.find(x=>x.id===t.driverId); const dv = (drv&&drv.driver)||{};
    const price = tripPricePerSeat(t);
    const left = Math.max(0, t.availableSeats);
    const dt = String(t.datetime).replace('T', ' ');
    return `<div class="bk-card board-trip cmp-trip${left <= 0 ? ' board-full' : ''}">
    <div class="cmp-trip-top"><div><span class="bk-route">${esc(centerName(t.fromId))} ← ${esc(centerName(t.toId))}</span><br>
    <span class="muted"> ${fmtDT(dt.slice(0, 10))}${(t.stops&&t.stops.length)?`<br> يمر بـ: ${esc(tripStopsLabel(t))}`:''}</span></div>
    <span class="cmp-time-pill"><span class="board-time">${fmtDT(dt.slice(11, 16))}</span></span></div>
    <div class="cmp-chips">${seatsLeftBadge(t)} <span class="seat-dots" aria-label="المقاعد">${Array.from({length:(t.bookedSeats||0)+(t.availableSeats||0)},(_,i)=>`<i class="${i<(t.availableSeats||0)?'on':''}"></i>`).join('')}</span> <span class="badge">متاح ${t.availableSeats||0} من ${(t.bookedSeats||0)+(t.availableSeats||0)}</span>${t.acceptsParcels?`<span class="badge ok">أمانات: متبقٍ ${Math.max(0,(t.parcelLimit==null?4:t.parcelLimit)-(state.parcels||[]).filter(p=>p.driverId===t.driverId&&p.fromId===t.fromId&&p.toId===t.toId&&!['delivered','cancelled','rejected'].includes(p.status)).length)} من ${t.parcelLimit==null?4:t.parcelLimit}</span>`:'<span class="badge">لا أمانات</span>'}</div>
    <div class="cmp-trip-foot"><div class="cmp-price"><span class="bk-price">${price.total} د.أ</span><span class="muted">للمقعد الواحد</span></div>
    <div class="cmp-trip-actions"><button type="button" class="btn-sm btn-ghost" onclick="A.openTrip('${t.id}')">تفاصيل الرحلة</button>${t.driverId!==u.id?tripActionCell(t):'<span class="badge">رحلتك</span>'}</div></div></div>`;
  }
  /* ================= v26: booking card + location sheet + results =================
     The owner's approved redesign: ONE booking card on the passenger home
     (segmented الآن/لاحقاً, من/إلى rows opening the location sheet, seats
     stepper, «ابحث عن رحلات»), a bottom-sheet location picker over the
     OFFICIAL administrative cascade, and a results view ranking published
     trips (exact → near-time → near-day) above a new-request card. The v25
     home departure board and the last-trip/usual cards are gone from home;
     published trips live on their own tab (unchanged) and in these results. */

  /* Path summary for a card row: «{centre} ← {locality}» for a full path,
     the deepest chosen level's name for a partial destination, the saved
     pickup address when a favourite was used, else the centre name. */
  function pathSummary(v, which){
    const centerId = which==='pickup' ? v.fromId : v.toId;
    const loc = v[which+'Locality'], area = v[which+'Area'], liwa = v[which+'Liwa'], gov = v[which+'Gov'];
    if (loc) return `${centerName(centerId)} ← ${loc}`;
    const deep = area || liwa || gov;
    if (deep) return deep;
    if (which==='pickup' && v.pickupAddress) return ` ${v.pickupAddress}`;
    return centerName(centerId);
  }
  function locRow(which, label, v){
    return `<button type="button" class="loc-row" onclick="A.openSheet('${which}')"><span class="loc-dot ${which}"></span><span class="loc-tx"><span class="loc-lb">${label}</span><span class="loc-val">${esc(pathSummary(v, which))}</span></span><span class="menu-chv">‹</span></button>`;
  }
  /* The booking card's inner content (shared by the passenger home and the
     driver shell's «احجز مقعداً» view — identical experience). With the geo
     data present, من/إلى are sheet rows; without it (asset failed to load)
     the card falls back to the legacy centre+zone selects inline, so the
     booking flow never breaks. */
  /* v47 (Stage 15): opts.direct renders the SAME card for the
     «اطلب سيارة» view — identical fields and state (the Stage 14
     hybrid location rows, seats, الآن/لاحقاً), but the closing CTA
     sends the request straight to the confirmation sheet (the
     platform price from the existing fare path is shown in the
     price box first) instead of searching the board. Every other
     caller (home, «حجز رحلة») gets the search CTA, unchanged. */
  function bookingCardInner(u, opts){
    const v = bookFormValues();
    const seats = Math.min(seatCap(), Math.max(1, parseInt(v.seats, 10) || 1));
    const later = v.when !== 'now';
    const dayChip = (days, label) => {
      const d = new Date(); d.setDate(d.getDate() + days);
      const active = later && String(v.datetime || '').slice(0, 10) === chatDateStr(d);
      return `<button type="button" class="fchip${active ? ' active' : ''}" onclick="A.bookDateChip(${days})">${label}</button>`;
    };
    return `<div class="switch book-seg">
    <button type="button" class="${!later ? 'active' : ''}" data-act="bookWhenSet" data-arg="now">الآن</button>
    <button type="button" class="${later ? 'active' : ''}" data-act="bookWhenSet" data-arg="later">لاحقاً</button></div>
    ${later ? `<div class="chiprow date-chips">${dayChip(0, 'اليوم')}${dayChip(1, 'غداً')}${dayChip(2, 'بعد غد')}</div>
    <div><label>التاريخ والوقت</label><input name="datetime" id="bk-dt" type="datetime-local" value="${esc(v.datetime || '')}" onchange="A.bookFieldChange()"></div>`
    : `<div class="notice info"> طلب فوري — سيُرسل للسائقين الآن ويُختم بوقت الانطلاق الحالي عند التأكيد</div>`}
    ${geoOn() ? `${locRow('pickup', 'من', v)}${locRow('delivery', 'إلى', v)}`
    : `<div class="grid g2">
    <div><label>من</label><select name="fromId" id="bk-from" onchange="A.bookRouteChange('from')">${centerOptions(v.fromId)}</select></div>
    <div><label>إلى</label><select name="toId" id="bk-to" onchange="A.bookRouteChange('to')">${centerOptions(v.toId)}</select></div>
    <div><label>منطقة الاستلام</label><select name="pickupZoneId" id="bk-pzone" onchange="A.bookFieldChange()">${zoneOptions(v.fromId, v.pickupZoneId)}</select></div>
    <div><label>منطقة التسليم</label><select name="dropoffZoneId" id="bk-dzone" onchange="A.bookFieldChange()">${zoneOptions(v.toId, v.dropoffZoneId)}</select></div>
    <div><label>عنوان الاستلام الدقيق (يظهر للسائق قبل القبول)</label><input name="pickupAddress" id="bk-addr" onchange="A.bookFieldChange()" value="${esc(v.pickupAddress || '')}" placeholder="مثال: مغير السرحان – الشارع الرئيسي، منزل 12"></div>
    <div><label>الدفع</label><select name="paymentMethod" id="bk-pay" onchange="A.bookFieldChange()"><option value="cash" ${v.paymentMethod === 'cash' ? 'selected' : ''}>نقداً للسائق</option><option value="cliq" ${v.paymentMethod === 'cliq' ? 'selected' : ''}>CliQ — تحويل لسائقك</option></select></div>
    </div>`}
    <div class="loc-row static"><span class="loc-lb">المقاعد</span><span class="stepper"><button type="button" class="step-btn" aria-label="إنقاص مقعد" onclick="A.bookSeatsStep(-1)" ${seats <= 1 ? 'disabled' : ''}>−</button><b class="step-val" id="bk-seats-val">${seats}</b><button type="button" class="step-btn" aria-label="زيادة مقعد" onclick="A.bookSeatsStep(1)" ${seats >= seatCap() ? 'disabled' : ''}>+</button></span></div>
    ${opts && opts.direct ? `<div id="bk-pricebox">${priceBox(resultsPrice(v))}</div>
    <p style="margin-bottom:0"><button type="button" class="btn-accent btn-cta" data-act="openConfirmRequest"> أرسل الطلب للسائقين</button></p>`
    : `<p style="margin-bottom:0"><button type="button" class="btn-accent btn-cta book-search" data-act="bookSearch"> ابحث عن رحلات</button></p>`}`;
  }
  /* v68 (Stage 31): the home booking card is the HERO ROUTE CARD —
     the prototype's map-card composition translated: a black route
     band (an honest route line in identity colours + the chosen
     route as its label) over the booking body. The body itself is
     the shared bookingCardInner, byte-untouched. */
  function bookingCardHtml(u){
    const v = bookFormValues();
    return `<div class="card book-card cmp-route-card"><div class="cmp-route-band"><svg class="cmp-route-svg" viewBox="0 0 120 24" fill="none" aria-hidden="true"><path d="M6 18 C 40 4, 80 20, 114 6" stroke="#F4C430" stroke-width="2.5" stroke-dasharray="5 4" stroke-linecap="round"/><circle cx="6" cy="18" r="4.5" fill="#F4C430"/><circle cx="114" cy="6" r="4.5" fill="#ffffff"/></svg><div class="cmp-route-tx"><b>${esc(pathSummary(v, 'pickup'))} ← ${esc(pathSummary(v, 'delivery'))}</b></div></div><div class="cmp-route-body">${bookingCardInner(u)}</div></div>`;
  }
  /* Driver shell «احجز مقعداً» view: the SAME card under the «حجز رحلة»
     heading, plus the existing link to his bookings. */
  function bookView(u){
    return `<div class="card book-card"><h2>حجز رحلة</h2>${bookingCardInner(u)}</div>
    <p class="row"><button class="btn-ghost" data-act="setTab" data-arg="mybookings"> حجوزاتي</button></p>`;
  }
  /* v47 (Stage 15 — PRD Phase 4, item 4.1): «اطلب سيارة» — the direct
     vehicle request as a first-class SECONDARY flow. The scheduled
     board stays the app's hero: the passenger home leads with the
     search card and «الرحلات المنشورة» is a main tab, while this view
     is reachable only from the subordinate home tile and the card
     under the board — never a nav item, never the landing focus.
     The view reuses the EXISTING pool form (bookingCardInner in
     direct mode) and the EXISTING creation chain (openConfirmRequest
     → the confirmation sheet with the platform price → confirmRequest
     → submitBook → request_booking), so a request sent from here is
     an ordinary pool request, indistinguishable in kind from one
     sent from the search results: same broadcast, same masking, same
     15-minute acceptance timeout, same cash/CliQ-to-driver payment.
     No new pricing, no new state machine, no realtime layer (plan
     item 4.5 stays unbuilt — it needs its own owner decision). */
  function requestCarView(u){
    const atm = Number(S().acceptanceTimeoutMinutes) || 0;
    return `<div class="card"><h2> اطلب مباشرة</h2>
    <div class="notice info">طلب سيارة بديل ثانوي يُبثّ للسائقين بسعر المنصة الثابت، والدفع للسائق مباشرة. القبول ليس مضموناً${atm ? ` ويُغلق الطلب بعد ${atm} دقيقة دون قبول` : ''}.</div>
    <p class="row" style="margin-bottom:0"><button type="button" class="btn-ghost" data-act="setTab" data-arg="trips"> تصفح الرحلات المنشورة أولاً</button></p></div>
    <div class="card book-card">${bookingCardInner(u, { direct:true })}</div>`;
  }
  /* Passenger home (v26): greeting hero + points chip, the ONE booking card,
     then the parcel and chat tiles. Nothing else — no search pill, no board,
     no last-trip card (repeat booking lives on the booking cards in
     «حجوزاتي», unchanged). */
  function homeView(u){
    return `<div class="hero">
    <div class="hero-greet"> مرحباً ${esc(u.name)}</div>
    <p class="hero-sub">شو حابب تعمل اليوم؟</p>
    <div class="chiprow" style="margin:0"><span class="info-chip"> نقاطي: ${pointsOf(u)}</span></div>
    </div>
    ${bookingCardHtml(u)}
    <h2 class="muted" style="margin:16px 4px 8px">خدمات أخرى</h2><div class="tiles cmp-svcs">
    <div class="tile cmp-svc" role="button" tabindex="0" data-act="goHomeCard" data-arg="parcel"><span class="tile-visual">🛵</span><b>أرسل أمانة</b><span>أرسل طردك بين المحافظات</span></div>
    <div class="tile cmp-svc" role="button" tabindex="0" data-act="setTab" data-arg="chat"><span class="tile-visual">💬</span><b>احجز بالمحادثة</b><span>أسئلة قصيرة وإجابات بضغطة واحدة — بدون نماذج</span></div>
    <div class="tile cmp-svc" role="button" tabindex="0" data-act="setTab" data-arg="request"><span class="tile-visual">🚗</span><b>اطلب مباشرة</b><span>طلب يُبثّ للسائقين بسعر المنصة الثابت</span></div>
    <div class="tile cmp-svc" role="button" tabindex="0" data-act="setTab" data-arg="trips"><span class="tile-visual">📅</span><b>احجز لاحقاً</b><span>سيارة كاملة بموعد وتاريخ تختارهما من الرحلات المنشورة</span></div>
    <div class="tile cmp-svc" role="button" tabindex="0" data-act="setTab" data-arg="assistant"><span class="tile-visual">🤖</span><b>مساعد برق</b><span>اسألني عن الرحلات والأسعار وحجوزاتك — أجيبك من بيانات برق الحقيقية</span></div>
    </div>`;
  }

  /* ---------- Location sheet (v26) ----------
     Bottom-sheet picker over the official cascade. Draft state in ui.sheet:
     { which, gov, liwa, area, locality, level, search }. Levels are walked
     one at a time (breadcrumb chips above, searchable list below); pickup
     also offers one-tap shortcuts (favourites + recently used localities). */
  const SHEET_LEVELS = [['Gov', 'المحافظة'], ['Liwa', 'اللواء'], ['Area', 'المنطقة'], ['Locality', 'الحي / التجمع السكني']];
  function sheetResetBelow(d, level){
    if (level === 'Gov'){ d.liwa = ''; d.area = ''; d.locality = ''; }
    else if (level === 'Liwa'){ d.area = ''; d.locality = ''; }
    else if (level === 'Area'){ d.locality = ''; }
  }
  function sheetChildren(d, level){
    if (!geoOn()) return [];
    if (level === 'Gov') return window.BARQ_GEO.governorates.map(g => g.name);
    if (level === 'Liwa') return ((geoGov(d.gov) || {}).liwas || []).map(l => l.name);
    if (level === 'Area') return ((geoLiwa(d.gov, d.liwa) || {}).areas || []).map(a => a.name);
    return ((geoArea(d.gov, d.liwa, d.area) || {}).localities || []);
  }
  /* v46 (Stage 14): write a classifyPoint result into the sheet
     draft. Locality level fills the WHOLE path (the sheet lands on
     the confirm step); centre level pre-fills only the governorate
     (plus لواء الرمثا for Ramtha, the cascadePreselect rule) and
     leaves the deeper levels to the user — the classification says
     what it knows and no more. */
  function applyClassificationToSheet(d, res){
    d.gps = res; d.gpsNote = '';
    if (res.path){
      d.gov = res.path.gov; d.liwa = res.path.liwa; d.area = res.path.area; d.locality = res.path.locality;
      d.level = 'Locality';
    } else {
      d.gov = govNameForCenter(res.centerId);
      d.liwa = res.centerId === 'ramtha' ? 'لواء الرمثا' : '';
      d.area = ''; d.locality = '';
      d.level = d.liwa ? 'Area' : 'Liwa';
    }
    d.search = '';
  }
  /* v46 (Stage 14): a pin drag on the sheet map re-classifies the
     corrected point. Fires on drag-end / map click only (maps.js),
     so the re-render below never fights an active drag; the slot
     system re-creates the picker at the dropped position. */
  function onSheetPinMoved(lat, lng){
    const d = ui.sheet; if (!d) return;
    const res = classifyPoint(lat, lng);
    if (!res) return;
    applyClassificationToSheet(d, res);
    render();
  }
  /* v46 (Stage 14): a pin drag in the admin locality-coords editor
     moves the PROPOSED point — the inputs re-render with the pin's
     values; nothing is saved until the admin presses «اعتماد
     وحفظ» (the s3 RPC is the only writer). */
  function onGeoCoordPinMoved(lat, lng){
    const ed = ui.geoCoordEdit; if (!ed) return;
    ed.lat = Math.round(Number(lat) * 1e6) / 1e6;
    ed.lng = Math.round(Number(lng) * 1e6) / 1e6;
    render();
  }
  function sheetListHtml(d){
    const q = String(d.search || '').trim();
    const names = sheetChildren(d, d.level).filter(n => !q || n.includes(q));
    if (!names.length) return `<p class="muted" style="padding:10px 4px">لا نتائج مطابقة لبحثك في هذا المستوى</p>`;
    /* v32 (audit A7): the buttons carry an INDEX into this exact filtered
       list (kept on the draft as d._list), never the name itself — the old
       code interpolated the name into a JS string inside onclick with
       esc(), which is an HTML escaper, not a JS-string escaper: the
       browser entity-decodes the attribute before the JS runs, so a name
       containing a quote broke out of the string. */
    d._list = names;
    return names.map((n, i) => `<button type="button" class="sheet-item" onclick="A.sheetPickIdx(${i})"><span>${esc(n)}</span><span class="menu-chv">‹</span></button>`).join('');
  }
  function sheetViewHtml(u){
    const d = ui.sheet; if (!d) return '';
    const levelAr = (SHEET_LEVELS.find(x => x[0] === d.level) || [])[1] || '';
    const crumbs = SHEET_LEVELS.map(([lv, ar]) => {
      const val = d[lv.toLowerCase()];
      return val
        ? `<button type="button" class="fchip active" onclick="A.sheetCrumb('${lv}')">${esc(val)} ✓</button>`
        : `<span class="fchip${lv === d.level ? ' sheet-next' : ''}">${ar}</span>`;
    }).join('');
    const full = !!(d.gov && d.liwa && d.area && d.locality);
    const deepest = d.locality || d.area || d.liwa || d.gov;
    const shortcuts = d.which === 'pickup' ? (() => {
      const favs = (u.favorites || []).map(f => `<button type="button" class="fchip" onclick="A.sheetFav('${f.id}')">♥ ${esc(f.label)} — ${esc(f.address)}</button>`).join('');
      const seen = new Set(), rec = [];
      (state.bookings || []).filter(b => b.passengerId === u.id && b.pickupPath && b.pickupPath.key).forEach(b => {
        if (!seen.has(b.pickupPath.key)){ seen.add(b.pickupPath.key); rec.push(b.pickupPath); } });
      d._rec = rec.slice(0, 3); // v32: index-based pick — the path key (names joined by |) is never interpolated into an onclick JS string
      const recHtml = d._rec.map((p, i) => `<button type="button" class="fchip" onclick="A.sheetRecentIdx(${i})"> ${esc(p.locality)} — ${esc(p.area)}</button>`).join('');
      return (favs || recHtml) ? `<div class="chiprow sheet-shortcuts">${favs}${recHtml}</div>` : '';
    })() : '';
    return `<div class="sheet-overlay" onclick="if(event.target===this)A.sheetClose()">
    <div class="sheet" role="dialog" aria-label="اختيار الموقع">
    <div class="cmp-grab"></div>
    <div class="sheet-head"><span class="row">${backBtnHtml()}<b>${d.which === 'pickup' ? 'نقطة الاستلام' : 'الوجهة'}</b></span><button type="button" class="btn-sm btn-ghost" data-act="sheetClose">✕ إغلاق</button></div>
    ${shortcuts}
    <div class="sheet-gps">
    <button type="button" class="btn" data-act="sheetLocate" ${d.gpsBusy ? 'disabled' : ''}> ${d.gpsBusy ? 'جارٍ تحديد موقعك…' : 'حدد موقعي'}</button>
    ${d.gpsNote ? `<div class="notice warn" style="margin:6px 0 0">${esc(d.gpsNote)}</div>` : ''}
    ${d.gps ? `<div class="notice info" id="sheet-gps-label" style="margin:6px 0 0">${esc(d.gps.label)}</div>
    <div class="barq-map-slot barq-map sheet-map" data-kind="pin" data-pin-for="sheet" data-lat="${d.gps.lat}" data-lng="${d.gps.lng}"></div>
    <p class="muted" style="margin:4px 0 0">يمكنك سحب الدبوس على الخريطة لتصحيح الموقع، أو تصحيح الاختيار يدوياً من القائمة بالأسفل.</p>` : ''}
    </div>
    <div class="chiprow sheet-crumbs">${crumbs}</div>
    <p class="muted" style="margin:4px 0">اختر ${levelAr}:</p>
    <input id="sheet-search" type="search" placeholder="ابحث بالاسم…" value="${esc(d.search || '')}" oninput="A.sheetSearch(this.value)">
    <div class="sheet-list" id="sheet-list">${sheetListHtml(d)}</div>
    ${d.which === 'pickup'
      ? `<p style="margin-bottom:0"><button type="button" class="btn-accent btn-cta" data-act="sheetConfirm" ${full ? '' : 'disabled'}>تأكيد المكان</button></p>${full ? '' : '<p class="muted" style="margin-bottom:0">أكمل الاختيار حتى الحي / التجمع السكني لتأكيد نقطة الاستلام</p>'}`
      : `<p style="margin-bottom:0"><button type="button" class="btn-accent btn-cta" data-act="sheetConfirm" ${d.gov ? '' : 'disabled'}>اختيار ${esc(deepest || 'المحافظة')} كوجهة</button></p><p class="muted" style="margin-bottom:0">يمكنك التوقف عند أي مستوى — أو أكمل حتى الحي لتحديد أدق</p>`}
    </div></div>`;
  }

  /* ---------- Search results (v26) ----------
     Published trips for the requested route, ranked: (1) «مطابقة تماماً» —
     same route AND same date (within the hour for لاحقاً; the next departures
     for الآن); (2) «قريبة بالوقت» — same route + date, further from the
     requested time; (3) «نفس المسار — يوم قريب» — adjacent dates (±1, then
     ±2). Below the list, the new-request card carries the computed fare. */
  function dayDiffOf(aDay, bDay){
    const pa = String(aDay).slice(0, 10).split('-').map(Number), pb = String(bDay).slice(0, 10).split('-').map(Number);
    if (pa.length < 3 || pb.length < 3 || pa.some(isNaN) || pb.some(isNaN)) return 99;
    return Math.round((Date.UTC(pa[0], pa[1] - 1, pa[2]) - Date.UTC(pb[0], pb[1] - 1, pb[2])) / 86400000);
  }
  function rankedResults(u, v){
    const isNow = v.when === 'now';
    const reqDt = isNow ? nowISO() : (v.datetime || nowISO());
    const reqDay = reqDt.slice(0, 10);
    const reqMs = new Date(String(reqDt).replace(' ', 'T')).getTime();
    const groups = { exact: [], near: [], day: [] };
    state.trips.filter(t => t.status === 'open' && t.availableSeats > 0 && t.fromId === v.fromId && t.toId === v.toId && t.driverId !== u.id)
      .forEach(t => {
        const dd = dayDiffOf(t.datetime, reqDay);
        const tMs = new Date(String(t.datetime).replace(' ', 'T')).getTime();
        const diffMin = isFinite(tMs) && isFinite(reqMs) ? Math.abs(tMs - reqMs) / 60000 : 1e9;
        if (dd === 0){
          if (isNow && tMs < reqMs) return; // already departed — an immediate request can't catch it
          (diffMin <= 60 ? groups.exact : groups.near).push({ t, diffMin, dd });
        } else if (Math.abs(dd) <= 2) groups.day.push({ t, diffMin, dd });
      });
    groups.exact.sort((a, b) => a.diffMin - b.diffMin);
    groups.near.sort((a, b) => a.diffMin - b.diffMin);
    groups.day.sort((a, b) => (Math.abs(a.dd) - Math.abs(b.dd)) || (a.diffMin - b.diffMin));
    return groups;
  }
  function resultsPrice(v){
    const pp = statePath(v, 'pickup'), dp = statePath(v, 'delivery');
    const vals = { pickupPathKey: pp ? pp.key : null, deliveryPathKey: dp ? dp.key : null };
    return priceForBooking(vals, { fromId: v.fromId, toId: v.toId, seats: parseInt(v.seats, 10) || 1 },
      pp ? null : zoneById(v.pickupZoneId), dp ? null : zoneById(v.dropoffZoneId));
  }
  function resultsCardHtml(u, t, label){
    const drv = state.users.find(x => x.id === t.driverId); const dv = (drv && drv.driver) || {};
    const price = tripPricePerSeat(t);
    const left = Math.max(0, t.availableSeats);
    return `<div class="bk-card board-trip cmp-trip">
    <div class="cmp-trip-top"><div><span class="bk-route">${esc(centerName(t.fromId))} ← ${esc(centerName(t.toId))}</span> <span class="badge ${label === 'مطابقة تماماً' ? 'ok' : 'warn'}">${label}</span><br>
    <span class="muted"> ${fmtDT(t.datetime)} — ${esc(tripDriverName(t))}${dv.rating ? ` — ★ ${dv.rating}` : ''}${dv.vehicle ? `<br> ${esc(dv.vehicle.make)} — لوحة <span class="plate">${esc(dv.vehicle.plate)}</span>` : ''}</span></div></div>
    <div class="cmp-chips"><span class="badge ${left > 0 ? 'ok' : 'bad'}">متبقٍ ${left} مقاعد</span> <span class="badge">محجوز ${t.bookedSeats || 0} من ${(t.bookedSeats || 0) + (t.availableSeats || 0)}</span> ${tripViable(t) ? '<span class="badge ok">✔ رحلة مؤكدة الانطلاق</span>' : '<span class="badge warn">بانتظار اكتمال الحجز</span>'}${t.acceptsParcels ? '<span class="badge ok"> يقبل أمانات</span>' : ''}</div>
    <div class="cmp-trip-foot"><div class="cmp-price"><span class="bk-price">${price.total} د.أ</span><span class="muted">للمقعد الواحد</span></div>
    <div class="cmp-trip-actions">${tripActionCell(t)}</div></div></div>`;
  }
  function resultsView(u){
    const v = bookFormValues();
    const groups = rankedResults(u, v);
    const price = ui.bookPrice || resultsPrice(v);
    const total = groups.exact.length + groups.near.length + groups.day.length;
    const backTab = ui.mode === 'driver' ? 'book' : 'home';
    const groupHtml = (items, label) => items.length
      ? `<h3 class="res-group">${label}</h3>${items.slice(0, 10).map(x => resultsCardHtml(u, x.t, label)).join('')}` : '';
    return `<div class="card">${viewHeadHtml(' نتائج البحث')}
    <div class="cmp-route-line"><span class="bk-route">${esc(pathSummary(v, 'pickup'))} ← ${esc(pathSummary(v, 'delivery'))}</span><br>
    <span class="muted">${v.when === 'now' ? 'الآن (طلب فوري)' : ' ' + fmtDT(v.datetime || '')} — ${parseInt(v.seats, 10) || 1} مقعد</span>
    <button type="button" class="btn-sm btn-ghost" onclick="A.setTab('${backTab}')">تعديل البحث</button></div>
    ${total ? `<h3> رحلات منشورة مطابقة لهذا المسار — احجز مقعدك مباشرة</h3>
    ${groupHtml(groups.exact, 'مطابقة تماماً')}${groupHtml(groups.near, 'قريبة بالوقت')}${groupHtml(groups.day, 'نفس المسار — يوم قريب')}`
    : `<div class="notice info"> لا رحلات منشورة حالياً لهذا المسار — أرسل طلباً للسائقين</div>`}
    </div>
    <div class="card"><h3 style="margin-top:0">ما لقيت المناسب؟ اطلب رحلة جديدة</h3>
    <div id="bk-pricebox">${priceBox(price)}</div>
    <label>طريقة الدفع</label>
    <div class="chat-chips"><button type="button" class="fchip${v.paymentMethod !== 'cliq' ? ' active' : ''}" data-act="resultPay" data-arg="cash">نقداً للسائق</button><button type="button" class="fchip${v.paymentMethod === 'cliq' ? ' active' : ''}" data-act="resultPay" data-arg="cliq">CliQ للسائق</button></div>
    <label>عنوان الاستلام الدقيق / ملاحظات (اختياري)</label>
    <input id="bk-addr" value="${esc(v.pickupAddress || '')}" onchange="A.bookFieldChange()" placeholder="مثال: مغير السرحان – الشارع الرئيسي، منزل 12">
    <p style="margin-bottom:0"><button type="button" class="btn-accent btn-cta" data-act="openConfirmRequest">✔ تأكيد الطلب</button></p></div>`;
  }

  /* ---------- Booking confirmation screen (v28 — owner's Uber/Careem order) ----------
     A full-screen step between choosing and creating: the top ~55% is a REAL
     map (Google tiles via the existing maps module) with the route drawn
     between the pickup and destination CENTRES; a circular floating back
     button sits at the map's top-right; below, a white rounded sheet
     («أكّد التفاصيل») carries the route line with the exact chosen locality
     names, date/time, seats, the fare breakdown, the trip's driver card
     (published trips) and the payment chips, ending in ONE primary button.
     COORDINATES: the geo dataset carries NO per-locality coordinates (only
     km estimates), so the route endpoints are the two centres' coordinates
     (state.centers lat/lng — every centre has them); the sheet TEXT always
     shows the exact locality names the passenger picked. If Maps is off or
     the route fetch fails, the map area degrades to a plain royal header
     with the route text — confirmation NEVER blocks on the map. Selection
     stays cascade-based (v26): this map is display/route only, no pin. */
  function pathFullText(v, which){
    const parts = [v[which+'Gov'], v[which+'Liwa'], v[which+'Area'], v[which+'Locality']].filter(Boolean);
    return parts.length ? parts.join(' ← ') : '';
  }
  function tripDriverCard(t){
    const drv = state.users.find(x=>x.id===t.driverId); if (!drv) return '';
    const dv = drv.driver || {};
    const avatar = imgSrc(dv.photo) ? `<img class="avatar" src="${imgSrc(dv.photo)}" alt="">` : `<span class="avatar">${esc((drv.name||'؟').trim().charAt(0))}</span>`;
    return `<div class="captain">${avatar}<div class="cinfo"><div class="cname">${esc(drv.name)} <span class="badge ok">سائق الرحلة</span></div>
    <div class="cmeta">${dv.rating?`★ ${dv.rating} (من ${dv.ratingCount||0} تقييم)`:'سائق جديد — لا تقييمات بعد'}${dv.vehicle?` —  ${esc(dv.vehicle.make)} — لوحة ${esc(dv.vehicle.plate)}`:''}</div></div></div>`;
  }
  /* v45 (Stage 13, أ4): the segment picker on the trip confirmation
     screen — boarding/alighting over the trip's point list (أ5).
     Only a trip WITH stops has a choice to offer; a stop-less trip
     is the full route, exactly as before. */
  function segmentPickerHtml(t, c){
    const pts = tripPoints(t);
    if (pts.length <= 2) return '';
    const board = c.board || t.fromId, alight = c.alight || t.toId;
    const opts = sel => pts.map((p, i) => `<option value="${p}" ${p === sel ? 'selected' : ''}>${esc(tripPointLabel(t, i))}</option>`).join('');
    return `<div class="grid g2">
    <div><label>الصعود من</label><select id="cf-board" onchange="A.confirmSeg('board', this.value)">${opts(board)}</select></div>
    <div><label>النزول في</label><select id="cf-alight" onchange="A.confirmSeg('alight', this.value)">${opts(alight)}</select></div></div>
    <p class="muted" style="margin:4px 0 0">رحلتك على مقطع من مسار هذه الرحلة — مقعدك محجوز على مقطعك فقط، ويُباع من جديد بعد نزولك.</p>`;
  }
  /* v45 (Stage 13, أ3): the seat map (IMG_0647's colours: green =
     available, red = booked on YOUR span, blue = your selection,
     grey = not bookable — the driver's seat). Drawn only when the
     occupancy read really answered (seatMapOk): pre-cutover the
     screen says so plainly and the booking auto-assigns instead of
     pretending a map it cannot stand behind. */
  function seatMapHtml(t, c){
    if (!REF.tripsMoney.seatMapOk)
      return `<label>خريطة المقاعد</label><p class="muted" style="margin:4px 0 0">خريطة المقاعد غير متاحة حالياً — سيُسند لك أدنى مقعد متاح تلقائياً عند التأكيد.</p>`;
    const pts = tripPoints(t);
    const bi = Math.max(0, pts.indexOf(c.board || t.fromId));
    const aiRaw = pts.indexOf(c.alight || t.toId);
    const ai = aiRaw < 0 ? pts.length - 1 : aiRaw;
    const rows = seatMapRows(t.id);
    const sel = c.seatNumbers || [];
    const total = (t.bookedSeats || 0) + (t.availableSeats || 0);
    let cells = '';
    for (let s = 1; s <= total; s++){
      if (seatTakenOn(rows, s, bi, ai)) cells += `<button type="button" class="seat seat-taken" disabled title="محجوز على مقطعك">${s}</button>`;
      else if (sel.includes(s)) cells += `<button type="button" class="seat seat-sel" onclick="A.toggleSeat(${s})" title="مقعدك المختار">${s}</button>`;
      else cells += `<button type="button" class="seat seat-free" onclick="A.toggleSeat(${s})" title="متاح">${s}</button>`;
    }
    return `<label>خريطة المقاعد — اختر مقعدك بنفسك، أو اترك الاختيار فارغاً ونُسند لك الأدنى رقماً</label>
    <div class="seatmap"><span class="seat seat-driver" title="مقعد السائق">${ic('car')}</span>${cells}</div>
    <p class="muted" style="margin:4px 0 0"><span class="seat-key k-free"></span> متاح · <span class="seat-key k-taken"></span> محجوز على مقطعك · <span class="seat-key k-sel"></span> اختيارك${sel.length ? ` — اخترت: ${sel.join('، ')}` : ''}</p>`;
  }
  function confirmView(u){
    const c = ui.confirm;
    if (!c) return `<div class="card">${viewHeadHtml('أكّد التفاصيل')}<p class="muted">لا توجد عملية تأكيد قيد الانتظار — ارجع واختر رحلتك من النتائج أو الرحلات المنشورة.</p></div>`;
    let fromId, toId, fromText, toText, fromPath = '', toPath = '', dtText, seats, price, driverHtml = '', btnLabel, btnAction;
    if (c.kind === 'trip'){
      const t = state.trips.find(x=>x.id===c.tripId);
      if (!t) return `<div class="card">${viewHeadHtml('أكّد التفاصيل')}<p class="muted">هذه الرحلة لم تعد متاحة — ارجع واختر رحلة أخرى.</p></div>`;
      /* v45 (Stage 13): the route shown (and mapped) is the chosen
         SEGMENT; the seat count follows the seat-map selection
         while one exists. */
      fromId = c.board || t.fromId; toId = c.alight || t.toId;
      fromText = centerName(fromId); toText = centerName(toId);
      dtText = fmtDT(t.datetime);
      seats = (c.seatNumbers && c.seatNumbers.length) ? c.seatNumbers.length : c.seats; price = c.price;
      driverHtml = tripDriverCard(t) + segmentPickerHtml(t, c) + seatMapHtml(t, c);
      btnLabel = 'تأكيد حجز المقعد'; btnAction = `A.confirmTripBooking('${t.id}')`;
    } else if (c.kind === 'private'){
      /* v44 (Stage 12): the whole-car confirmation — same sheet, the
         seats line names the private booking, the price is the flat
         admin price (priceBox renders the 'private' breakdown). */
      const t = state.trips.find(x=>x.id===c.tripId);
      if (!t) return `<div class="card">${viewHeadHtml('أكّد التفاصيل')}<p class="muted">هذه الرحلة لم تعد متاحة — ارجع واختر رحلة أخرى.</p></div>`;
      fromId = t.fromId; toId = t.toId;
      fromText = centerName(t.fromId); toText = centerName(t.toId);
      dtText = fmtDT(t.datetime);
      seats = c.seats; price = c.price;
      driverHtml = tripDriverCard(t);
      btnLabel = 'تأكيد حجز السيارة كاملة'; btnAction = `A.confirmPrivateBooking('${t.id}')`;
    } else {
      const v = bookFormValues();
      fromId = v.fromId; toId = v.toId;
      fromText = pathSummary(v, 'pickup'); toText = pathSummary(v, 'delivery');
      fromPath = pathFullText(v, 'pickup'); toPath = pathFullText(v, 'delivery');
      dtText = v.when === 'now' ? 'الآن (طلب فوري)' : fmtDT(v.datetime || '');
      seats = parseInt(v.seats, 10) || 1;
      price = resultsPrice(v);
      btnLabel = 'تأكيد الحجز'; btnAction = 'A.confirmExecute()';
    }
    const fc = centerById(fromId), tc = centerById(toId);
    const mapHtml = (mapsOn() && fc && tc && fc.lat != null && fc.lng != null && tc.lat != null && tc.lng != null)
      ? `<div class="barq-map-slot confirm-map" data-kind="route" data-from-lat="${fc.lat}" data-from-lng="${fc.lng}" data-to-lat="${tc.lat}" data-to-lng="${tc.lng}" data-from-name="${esc(fromText)}" data-to-name="${esc(toText)}"></div>`
      : `<div class="confirm-map confirm-map-plain"><span>${esc(fromText)} ← ${esc(toText)}</span></div>`;
    return `<div class="confirm-wrap">
    <div class="confirm-mapwrap">${mapHtml}${backBtnHtml('map')}</div>
    <div class="card confirm-sheet"><h2>أكّد التفاصيل</h2>${c.holdUntil?`<div class="notice info">مقاعدك محجوزة مؤقتاً لك حتى ${new Date(c.holdUntil).toLocaleTimeString('ar-JO-u-nu-latn',{hour:'2-digit',minute:'2-digit',hour12:false})} (٥ دقائق) — أكّد قبل انتهائها وإلا عادت متاحة لغيرك.</div>`:''}
    <div class="cmp-route-lines"><div class="cmp-rl"><span class="loc-dot pickup"></span><p class="confirm-route"><b>من:</b> ${esc(fromText)}${fromPath ? `<br><span class="muted">${esc(fromPath)}</span>` : ''}</p></div>
    <div class="cmp-rl"><span class="loc-dot delivery"></span><p class="confirm-route"><b>إلى:</b> ${esc(toText)}${toPath ? `<br><span class="muted">${esc(toPath)}</span>` : ''}</p></div></div>
    <p class="muted" style="margin-top:0">${dtText} — ${c.kind === 'private' ? ` حجز خاص — السيارة كاملة (${seats} مقاعد)` : `${seats} ${seats === 1 ? 'مقعد' : 'مقاعد'}`}</p>
    ${driverHtml}
    <div id="bk-pricebox">${priceBox(price)}</div>
    <label>طريقة الدفع</label>
    <div class="chat-chips"><button type="button" class="fchip${c.paymentMethod !== 'cliq' ? ' active' : ''}" data-act="confirmPay" data-arg="cash">نقداً للسائق</button><button type="button" class="fchip${c.paymentMethod === 'cliq' ? ' active' : ''}" data-act="confirmPay" data-arg="cliq">CliQ للسائق</button></div>
    <p style="margin-bottom:0"><button type="button" class="btn-accent btn-cta confirm-cta" onclick="${btnAction}">${btnLabel}</button></p>
    </div></div>`;
  }

  /* ---------- Chat-style booking (v25, option D — phase 1, in-app) ----------
     A conversation with the BARQ assistant: short questions, TAPPABLE CHIP
     answers — no free-text parsing anywhere. The transcript and answers live
     in ui.chat for the SESSION only (never synced state). The final confirm
     creates the booking through the same engine contract as the form
     (identical record shape, pricing incl. the >30 km quote path, open
     dispatch, the single CliQ payment record, audit) — only the data
     collection differs. When a published trip matches route+date, its board
     card (with the existing inline seat-booking action) is offered inside
     the chat first. */
  function chatState(){
    if (!ui.chat) ui.chat = { step:'from', msgs:[{ from:'bot', text:'أهلاً بك في برق  سأساعدك على حجز رحلتك بخطوات سريعة. من أي مركز تنطلق؟' }],
      fromId:null, toId:null, whenKind:null, datetime:null, immediate:false, seats:null,
      pickupPath:null, pickupSel:{ gov:'', liwa:'', area:'', locality:'' }, paymentMethod:'cash', doneBookingId:null };
    return ui.chat;
  }
  function chatPush(c, from, text){ c.msgs.push({ from, text }); }
  /* v63 (Stage 26): the day-string helper is pinned to Asia/Amman
     (ammanParts) — the board's «today» (v58), the report-range labels,
     the expense form's default date and the export filenames all read
     the AMMAN day, whatever timezone the device itself is set to. On
     a Jordanian device the output is unchanged. */
  function chatDateStr(d){ try { const p = ammanParts(d); if (p.y) return p.y+'-'+p.mo+'-'+p.d; } catch(e){}
    return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'); }
  function chatMatchTrip(c){
    if (!c.fromId || !c.toId || !c.datetime || !c.seats) return null;
    const day = String(c.datetime).slice(0,10);
    return state.trips.find(t=>t.status==='open' && t.fromId===c.fromId && t.toId===c.toId
      && String(t.datetime).slice(0,10)===day && t.availableSeats>=c.seats) || null;
  }
  function chatPrice(c){
    const pp = c.pickupPath;
    const values = { pickupPathKey: pp ? pp.key : null, deliveryPathKey:null };
    return priceForBooking(values, { fromId:c.fromId, toId:c.toId, seats:c.seats },
      pp ? null : zoneById(baseZoneIdOf(c.fromId)), zoneById(baseZoneIdOf(c.toId)));
  }
  function chatEnterResult(c){
    chatPush(c, 'bot', chatMatchTrip(c)
      ? 'وجدت رحلة منشورة مطابقة لمسارك وموعدك — احجز فيها مباشرة، أو أكمل كطلب جديد للسائقين:'
      : 'إليك ملخص طلبك — راجع السعر وأكّد الحجز:');
  }
  function chatPickupHtml(c){
    const G = window.BARQ_GEO, s = c.pickupSel;
    const liwas = s.gov ? ((geoGov(s.gov)||{}).liwas||[]) : [];
    const areas = s.liwa ? ((geoLiwa(s.gov, s.liwa)||{}).areas||[]) : [];
    const locs = s.area ? ((geoArea(s.gov, s.liwa, s.area)||{}).localities||[]) : [];
    const sel = (id, label, val, names, disabled, ph) => `<div><label>${label}</label><select id="${id}" ${disabled?'disabled':''} onchange="A.chatCascade()"><option value="">${ph}</option>${names.map(n=>`<option value="${esc(n)}" ${n===val?'selected':''}>${esc(n)}</option>`).join('')}</select></div>`;
    return `<div class="grid g2 chat-inputs">
    ${sel('chat-gov','محافظة الاستلام', s.gov, G.governorates.map(g=>g.name), false, 'اختر المحافظة')}
    ${sel('chat-liwa','لواء الاستلام', s.liwa, liwas.map(l=>l.name), !s.gov, 'اختر اللواء')}
    ${sel('chat-area','منطقة الاستلام', s.area, areas.map(a=>a.name), !s.liwa, 'اختر المنطقة')}
    ${sel('chat-loc','حي الاستلام', s.locality, locs, !s.area, 'اختر الحي / التجمع')}
    </div><p class="row" style="margin-bottom:0"><button type="button" class="btn-ghost" data-act="chatSkipPickup">تخطي — أحدد نقطة الاستلام لاحقاً بالاتصال</button></p>`;
  }
  function chatFareHtml(c){
    const price = chatPrice(c);
    if (price.requiresQuote) return `<div class="notice warn"> ${QUOTE_MSG}</div><p class="row" style="margin-bottom:0"><button type="button" class="btn-accent" data-act="chatConfirm">إرسال الطلب للإدارة</button></p>`;
    return `${priceBox(price)}
    <div class="chat-chips"><button type="button" class="fchip${c.paymentMethod==='cash'?' active':''}" onclick="A.chatAnswer('pay','cash')">نقداً للسائق</button><button type="button" class="fchip${c.paymentMethod==='cliq'?' active':''}" onclick="A.chatAnswer('pay','cliq')">CliQ للسائق</button></div>
    <p class="row" style="margin-bottom:0"><button type="button" class="btn-accent btn-cta" data-act="chatConfirm">✔ تأكيد الحجز</button></p>`;
  }
  function chatResultHtml(u, c){
    const t = chatMatchTrip(c);
    if (t) return `${boardCardHtml(u, t)}<p class="muted">أو أكمل كطلب جديد للسائقين بنفس التفاصيل:</p>${chatFareHtml(c)}`;
    return chatFareHtml(c);
  }
  function chatView(u){
    const c = chatState();
    const defDT = defaultDepartureDT(); // v31: the date+time step's prefilled values are a proposed default — never in the past
    const chips = items => `<div class="chat-chips">${items.map(([label, onclick])=>`<button type="button" class="fchip chat-chip" onclick="${onclick}">${label}</button>`).join('')}</div>`;
    let input = '';
    if (c.step==='from') input = chips(state.centers.filter(x=>x.active).map(x=>[esc(x.name), `A.chatAnswer('from','${x.id}')`]));
    else if (c.step==='to') input = chips(state.centers.filter(x=>x.active && x.id!==c.fromId).map(x=>[esc(x.name), `A.chatAnswer('to','${x.id}')`]));
    else if (c.step==='when') input = chips([['الآن', "A.chatAnswer('when','now')"], ['اليوم لاحقاً', "A.chatAnswer('when','today')"], ['غداً', "A.chatAnswer('when','tomorrow')"], ['تاريخ آخر', "A.chatAnswer('when','date')"]]);
    else if (c.step==='time') input = chips(['06:00','07:00','08:00','09:00','12:00','15:00','18:00','20:00'].map(t=>[t, `A.chatAnswer('time','${t}')`]));
    else if (c.step==='datetime') input = `<div class="chat-inputs"><div class="grid g2"><div><label>التاريخ</label><input type="date" id="chat-date" value="${defDT.slice(0,10)}"></div><div><label>الوقت</label><input type="time" id="chat-time" value="${defDT.slice(11,16)}"></div></div><p style="margin-bottom:0"><button type="button" class="btn" data-act="chatSetDateTime">متابعة</button></p></div>`;
    else if (c.step==='seats') input = chips(Array.from({length: seatCap()}, (_,i)=>i+1).map(n=>[n + (n===1?' مقعد':' مقاعد'), `A.chatAnswer('seats',${n})`]));
    else if (c.step==='pickup') input = chatPickupHtml(c);
    else if (c.step==='result') input = chatResultHtml(u, c);
    return `<div class="card chat-card cmp-chat">${viewHeadHtml(' احجز بالمحادثة')}
    <div class="chat-log">${c.msgs.map(m=>`<div class="chat-msg ${m.from}">${esc(m.text)}</div>`).join('')}</div>
    ${input}
    ${c.step==='done'?`<p class="row"><button type="button" class="btn" data-act="setTab" data-arg="mybookings"> عرض حجوزاتي</button></p>`:''}
    <p style="margin-bottom:0"><button type="button" class="btn-ghost" data-act="chatReset">↺ البدء من جديد</button></p></div>`;
  }

  /* In-app notifications list (newest first — state.notifications is unshift-ordered).
     Opening this tab already marked everything read (A.setTab), so rows render in
     their read style; the unread badge lives on the tab itself. */
  /* v68 (Stage 31): notifications render as list items — an
     unread dot, the text, then time + the mark-read action. The
     badge, the text, the time and the action are unchanged. */
  function notifView(u){
    const seen=new Set(); const mine = (state.notifications||[]).filter(n=>n.userId===u.id).filter(n=>{const k=String(n.text)+'|'+String(n.at).slice(0,16); if(seen.has(k))return false; seen.add(k); return true;});
    return `<div class="card"><h2> إشعاراتي</h2>
    ${mine.length? mine.map(n=>`<div class="cmp-notif">${n.read?'':'<span class="cmp-notif-dot"></span>'}<div class="cmp-notif-tx">${n.read?'':'<span class="badge warn">جديد</span> '}${esc(String(n.text).replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi,'').trim())}<br><span class="muted">${fmtDT(n.at)}</span>${n.read?'':` <button type="button" class="btn-sm btn-ghost" onclick="A.markNotifRead('${n.tableAppId||n.id}')">تحديد كمقروء</button>`}</div></div>`).join('') : emptyStateHtml('bell','لا إشعارات بعد — ستظهر هنا تحديثات حجوزاتك وأماناتك واعتماد حسابك','تصفح الرحلات المنشورة',"A.setTab('trips')")}</div>`;
  }

  /* v17 cascading location selects (محافظة ← لواء ← منطقة ← حي/تجمع سكني):
     four selects per endpoint; each level enables the next and choosing a level
     clears the deeper ones (A.bookCascade / A.parcelCascade). Option labels are
     the PLAIN official names only — no suffixes (same owner rule as zones). */
  function cascadeHtml(kind, which, v){
    const G = window.BARQ_GEO;
    const suf = which==='pickup' ? 'p' : 'd';
    const handler = kind==='bk' ? 'A.bookCascade' : 'A.parcelCascade';
    const endAr = which==='pickup' ? 'الاستلام' : 'التسليم';
    const gov = v[which+'Gov']||'', liwa = v[which+'Liwa']||'', area = v[which+'Area']||'', loc = v[which+'Locality']||'';
    const liwas = gov ? ((geoGov(gov)||{}).liwas||[]) : [];
    const areas = liwa ? ((geoLiwa(gov, liwa)||{}).areas||[]) : [];
    const locs = area ? ((geoArea(gov, liwa, area)||{}).localities||[]) : [];
    const sel = (level, short, label, val, names, disabled, placeholder) =>
      `<div><label>${label}</label><select name="${which}${level}" id="${kind}-${short}-${suf}" ${disabled?'disabled':''} onchange="${handler}('${which}','${level}')"><option value="">${placeholder}</option>${names.map(n=>`<option value="${esc(n)}" ${n===val?'selected':''}>${esc(n)}</option>`).join('')}</select></div>`;
    return sel('Gov','gov',`محافظة ${endAr}`, gov, G.governorates.map(g=>g.name), false, 'اختر المحافظة')
         + sel('Liwa','liwa',`لواء ${endAr}`, liwa, liwas.map(l=>l.name), !gov, 'اختر اللواء')
         + sel('Area','area',`منطقة ${endAr}`, area, areas.map(a=>a.name), !liwa, 'اختر المنطقة')
         + sel('Locality','loc',`حي ${endAr} أو التجمع السكني`, loc, locs, !area, 'اختر الحي / التجمع');
  }

  /* v26: the old standalone booking form is GONE — the booking card +
     location sheet + results view (above) fully replace it for passengers
     and driver-as-passenger. A.submitBook remains the single creation
     contract (the results request card calls it via A.confirmRequest). */

  /* Inline seat booking for a published trip: seat-count input + book button,
     then an inline price confirmation on the same row (no native dialogs).
     Buttons carry type="button" because this cell is ALSO rendered inside the
     booking <form> (matching-trips section) where a default-type button would
     submit the request form instead of booking the seat. */
  /* v44 (Stage 12): the full trip's action cell becomes the WAITLIST
     cell (backend/stage12 s4) — the queue is the only honest action
     left on a full trip. The queued passenger sees his place + the
     leave button; everyone else gets the seats input + join button.
     The trip's own driver and anonymous viewers keep the plain
     «ممتلئة» badge (the server refuses them anyway). */
  function waitlistCellHtml(t){
    const u = me();
    if (!u || u.id === t.driverId) return '<span class="badge bad">ممتلئة</span>';
    const mine = myWaitlistEntry(t.id);
    if (mine) return `<span class="row"><span class="badge info"> أنت في قائمة الانتظار (${mine.seats} ${mine.seats === 1 ? 'مقعد' : 'مقاعد'})</span>
    <button type="button" class="btn-sm btn-ghost" onclick="A.leaveWaitlist('${t.id}')">إلغاء الانتظار</button></span>`;
    return `<span class="row"><span class="badge bad">ممتلئة</span><label>المقاعد <input id="wl-${t.id}" type="number" min="1" max="${seatCap()}" value="1" style="width:64px"></label>
    <button type="button" class="btn-sm btn" onclick="A.joinWaitlist('${t.id}')"> نبّهني عند توفر مقعد</button></span>`;
  }
  function tripActionCell(t){
    /* v45 (Stage 13, أ4): a «full» trip WITH stops may still sell
       its later segments — its action cell keeps the booking entry
       (the confirm screen's seat map is the authority) with the
       waitlist cell above it for full-route hopefuls. A full trip
       WITHOUT stops is the Stage 12 waitlist cell, unchanged. */
    if (t.availableSeats<=0 && !(t.stops && t.stops.length)) return waitlistCellHtml(t);
    // v28: a suspended driver's trips refuse new bookings (guarded again in
    // bookTrip/confirmTripBooking — this is the visible state of that rule).
    const drv = state.users.find(x=>x.id===t.driverId);
    if (drv && drv.status==='suspended') return '<span class="badge bad">غير متاحة حالياً</span>';
    /* v43 (Stage 11, ب5): inside the booking close window the action
       cell becomes the honest closed state — the server refuses the
       booking anyway (book_trip_seats, s3); this is its reflection. */
    if (bookingClosedFor(t)) return `<span class="badge warn"> أُغلق الحجز — يُغلق الحجز قبل الانطلاق بـ ${bookingCloseMinutes()} دقيقة</span>`;
    /* v28: step 1 only — seat count + «احجز مقعداً». bookTrip validates and
       opens the full-screen «أكّد التفاصيل» confirmation screen; the old
       inline price-confirm branch on the row is gone (the screen replaced
       it — same executor, same record).
       v44 (Stage 12): on a COMPLETELY EMPTY car the whole-car private
       booking joins the cell (the flat admin price; the server refuses
       it the moment any seat is taken — book_trip_private, s2). */
    const privateBtn = (t.bookedSeats||0) === 0
      ? `<button type="button" class="btn-sm btn-ghost" onclick="A.bookTripPrivate('${t.id}')"> السيارة كاملة — ${privateBookingPrice()} د.أ</button>` : '';
    /* v45 (Stage 13): on a full-with-stops trip the waitlist cell
       rides above the booking cell (both honest: the queue is for
       the full route, the cell books a segment). */
    const wl = (t.availableSeats<=0) ? waitlistCellHtml(t) : '';
    return `${wl}<span class="row"><label>المقاعد <input id="ts-${t.id}" type="number" min="1" max="${Math.min(seatCap(), Math.max(1, t.availableSeats))}" value="1" style="width:64px"></label>
    <button type="button" class="btn-sm btn" onclick="A.bookTrip('${t.id}')">احجز مقعداً</button>${privateBtn}</span>`;
  }
  /* v42 (Stage 10, أ1): the trips tab IS the timetable board now —
     filters on top, then one section per day with its trips in
     departure order. The old plain table is gone. */
  function tripsView(u){
    const f = boardFilters();
    const list = boardTrips();
    const days = [];
    for (const t of list){ const d = String(t.datetime).slice(0, 10); if (!days.length || days[days.length - 1].day !== d) days.push({ day: d, trips: [] }); days[days.length - 1].trips.push(t); }
    const centerOpts = sel => `<option value="">كل المراكز</option>` + state.centers.filter(c => c.active).map(c => `<option value="${c.id}" ${c.id === sel ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
    return `<div class="card"><h2> لوحة الرحلات ${list.length ? `<span class="badge ok">${list.length} ${list.length === 1 ? 'رحلة' : 'رحلات'}</span>` : ''}</h2>
    <div class="board-filters">
    <div class="bf-field"><label>من</label><select id="bd-from" onchange="A.boardSet('fromId', this.value)">${centerOpts(f.fromId)}</select></div>
    <div class="bf-field"><label>إلى</label><select id="bd-to" onchange="A.boardSet('toId', this.value)">${centerOpts(f.toId)}</select></div>
    <div class="bf-field"><label>التاريخ</label><input id="bd-date" type="date" value="${esc(f.date || '')}" onchange="A.boardSet('date', this.value)"></div>
    <div class="bf-field"><label>عدد المقاعد</label><select id="bd-seats" onchange="A.boardSet('seats', this.value)">${Array.from({ length: seatCap() }, (_, i) => i + 1).map(n => `<option value="${n}" ${n === (parseInt(f.seats, 10) || 1) ? 'selected' : ''}>${n} ${n === 1 ? 'مقعد' : 'مقاعد'}</option>`).join('')}</select></div>
    <button type="button" class="btn bf-reset" data-act="boardReset">إعادة تعيين الفلاتر</button>
    </div>
    ${list.length ? days.map(g => `<h3 class="board-day">${esc(boardDayLabel(g.day))}</h3><div class="cmp-trips">${g.trips.map(t => boardCardHtml(u, t)).join('')}</div>`).join('')
      : emptyStateHtml('bus', 'لا رحلات منشورة مطابقة — جرّب تعديل الفلاتر أو تصفح كل الرحلات', 'عرض كل الرحلات', "A.boardReset()")}
    </div>
    <div class="card"><h3 style="margin-top:0">ما وجدت رحلة مناسبة في اللوحة؟</h3>
    <p class="muted">الرحلات المنشورة هي الأساس. «طلب سيارة» بديل عند الحاجة، وقبوله غير مضمون.</p>
    <p style="margin-bottom:0"><button type="button" class="btn-ghost" data-act="setTab" data-arg="request"> اطلب مباشرة</button></p></div>`;
  }

  /* ================= v42 (Stage 10, Bundle 1 — أ2): trip details =================
     The full pre-booking card for ONE published trip: route + date/time,
     the driver card (photo, name, rating), the vehicle, the seat state,
     the ITEMIZED price (the existing priceBox over the per-seat price —
     display only; the server re-prices at booking, unchanged), the
     owner's cancellation policy (2026-12-06: cancel at any time, no
     fee; payment to the driver directly), and the booking action. */
  function tripDetailsView(u){
    const t = state.trips.find(x => x.id === ui.tripDetailId);
    if (!t) return `<div class="card">${viewHeadHtml('تفاصيل الرحلة')}<p class="muted">هذه الرحلة لم تعد متاحة — ارجع إلى لوحة الرحلات واختر رحلة أخرى.</p><p><button class="btn-ghost" data-act="setTab" data-arg="trips"> لوحة الرحلات</button></p></div>`;
    const drv = state.users.find(x => x.id === t.driverId); const dv = (drv && drv.driver) || {};
    const price = tripPricePerSeat(t);
    const dt = String(t.datetime).replace('T', ' ');
    return `<div class="card">${viewHeadHtml(' تفاصيل الرحلة')}
    <p style="margin-top:0"><span class="board-time">${fmtDT(dt.slice(11, 16))}</span> <span class="bk-route">${esc(centerName(t.fromId))} ← ${esc(centerName(t.toId))}</span><br>
    <span class="muted"> ${esc(boardDayLabel(dt.slice(0, 10)))} — ${fmtDT(dt.slice(0, 10))}</span>${(t.stops&&t.stops.length)?`<br><span class="muted"> يمر بـ: ${esc(tripStopsLabel(t))} — يمكنك الصعود أو النزول عند أي محطة على المسار، ومقعدك يُحجز على مقطعك فقط.</span>`:''}</p>
    ${tripDriverCard(t) || (t.driverName ? `<div class="captain"><span class="avatar">${esc((t.driverName || '؟').trim().charAt(0))}</span><div class="cinfo"><div class="cname">${esc(t.driverName)} <span class="badge ok">سائق الرحلة</span></div>
    <div class="cmeta">${t.driverRating != null ? `★ ${t.driverRating}` : 'سائق جديد — لا تقييمات بعد'}${t.vehicleMake ? ` —  ${esc(t.vehicleMake)} — لوحة ${esc(t.vehiclePlate || '')}` : ''}</div></div></div>` : '')}
    ${dv.vehicle ? `<p> <b>المركبة:</b> ${esc(dv.vehicle.make)} — لوحة <span class="plate">${esc(dv.vehicle.plate)}</span>${dv.vehicle.year ? ` — موديل ${esc(dv.vehicle.year)}` : ''} — سعة ${esc(dv.vehicle.capacity)} مقاعد ركاب</p>` : (t.vehicleMake ? `<p> <b>المركبة:</b> ${esc(t.vehicleMake)} — لوحة <span class="plate">${esc(t.vehiclePlate || '')}</span>${t.vehicleYear ? ` — موديل ${esc(t.vehicleYear)}` : ''} — سعة ${esc(t.vehicleCapacity)} مقاعد ركاب</p>` : '')}
    <p>${seatsLeftBadge(t)} <span class="badge">محجوز ${t.bookedSeats || 0} من ${(t.bookedSeats || 0) + (t.availableSeats || 0)}</span>${t.acceptsParcels ? ' <span class="badge ok"> يقبل أمانات</span>' : ''}</p>
    <h3>السعر للمقعد الواحد — مفصّلاً</h3>
    <div id="bk-pricebox">${priceBox(price)}</div>
    <p class="muted">السعر ثابت من إدارة برق ولا يتغير بعد تأكيد الحجز. عند حجز أكثر من مقعد يُحتسب الإجمالي على شاشة التأكيد قبل الإتمام.</p>
    <div class="notice info">↩ <b>سياسة الإلغاء:</b> يمكنك إلغاء حجزك في أي وقت من «حجوزاتي» دون أي رسوم. الدفع للسائق مباشرة عند الصعود — نقداً أو عبر CliQ إلى حساب السائق نفسه.</div>
    <p class="row" style="margin-bottom:0">${t.driverId !== u.id ? tripActionCell(t) : '<span class="badge">رحلتك</span>'} <button type="button" class="btn-sm btn-ghost" data-act="setTab" data-arg="trips"> كل الرحلات</button></p>
    </div>`;
  }

  /* ================= v42 (Stage 10, Bundle 1 — ب1): the e-ticket =================
     One ticket per booking (IMG_0662 layout): brand + status badge,
     route with the departure time, booking number, seats, pickup
     point, payment method, the frozen price — and a QR code encoding
     the ticket payload. The payload is `BARQ1.<bookingId>.<tripId>.<check>`
     where <check> is a 2-char base-36 FNV-1a tag over
     bookingId|tripId|passengerPhone: the driver's copy of the booking
     (a party row, contacts revealed after acceptance) recomputes the
     same tag, so a screenshot of SOMEONE ELSE'S ticket or a retyped
     number does not verify. The human code (BRK-XXXXXX) is a stable
     FNV-1a derivation of the booking id, printed beside the QR for
     the manual-entry path. A ticket is bound to its booking only —
     it cannot be re-used on another trip (IMG_0663). */
  function fnv1a(str){ let h = 0x811c9dc5; const s = String(str == null ? '' : str); for (let i = 0; i < s.length; i++){ h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return h >>> 0; }
  function ticketCodeOf(b){ return 'BRK-' + String(100000 + (fnv1a(b && b.id) % 900000)); }
  /* v67 (Stage 30): short human references for trips and parcels, in
     the same FNV-1a style as ticketCodeOf — the admin tables show
     THESE, never the raw (UUID-length) entity id. A parcel's own
     human codes are its proof codes, displayed exactly as the
     sender's «أماناتي» view displays them («رمز الاستلام: … — رمز
     التسليم: …», from the parcel_codes rows the admin may read);
     the PRC- derivation is only the fallback for a parcel whose
     codes are not loaded. Display-only derivations — the ids
     themselves stay in the data and in every internal lookup. */
  function tripCodeOf(t){ return 'TRP-' + String(100000 + (fnv1a(t && t.id) % 900000)); }
  function parcelCodeOf(p){ return 'PRC-' + String(100000 + (fnv1a(p && p.id) % 900000)); }
  function parcelCodeText(p){
    if (!p) return '';
    if (p.proofCode || p.deliveryCode){
      let s = 'رمز الاستلام: ' + (p.proofCode || '—');
      if (p.deliveryCode) s += ' — رمز التسليم: ' + p.deliveryCode;
      return s;
    }
    return parcelCodeOf(p);
  }
  function ticketCheckOf(b){ return (fnv1a((b && b.id) + '|' + ((b && b.tripId) || '') + '|' + ((b && b.passengerPhone) || '')) % 1296).toString(36).toUpperCase().padStart(2, '0'); }
  function ticketPayload(b){ return 'BARQ1.' + b.id + '.' + (b.tripId || '-') + '.' + ticketCheckOf(b); }
  function parseTicketPayload(text){
    const s = String(text || '').trim();
    if (!s) return null;
    if (s.startsWith('BARQ1.')){
      const parts = s.split('.');
      /* booking/trip ids may themselves contain dots in theory; the
         check tag is always the LAST segment and the trip id the
         second-to-last. */
      if (parts.length < 4) return null;
      return { bookingId: parts.slice(1, -2).join('.'), tripId: parts[parts.length - 2], check: parts[parts.length - 1] };
    }
    return { raw: s };
  }
  function ticketEligible(b){ return !!b && !!b.price_snapshot && ['assigned', 'awaiting_driver', 'accepted', 'boarded', 'completed'].includes(b.status); }
  /* v45 (Stage 13, أ4): when the booking rides only PART of its
     trip's route, the ticket says so — the trip's full route plus
     its stops — while the route header above keeps the passenger's
     own boarding → alighting pair. */
  function ticketSegmentRow(b){
    if (!b || !b.tripId) return '';
    const t = state.trips.find(x => x.id === b.tripId);
    if (!t) return '';
    const pts = tripPoints(t);
    if (pts.length <= 2) return '';
    const bi = b.boardIdx != null ? b.boardIdx : 0;
    const ai = b.alightIdx != null ? b.alightIdx : pts.length - 1;
    if (bi <= 0 && ai >= pts.length - 1) return '';
    return `<tr><td>مقطع من رحلة</td><td>${esc(centerName(t.fromId))} ← ${esc(centerName(t.toId))} (يمر بـ: ${esc(tripStopsLabel(t))})</td></tr>`;
  }
  function functionalNo(u){ if(!u) return ''; const base=u.driver?1000:100; let h=0; for(const c of String(u.id)) h=(h*31+c.charCodeAt(0))%900; return String(base+h); }
  function captainVerifyHtml(driverId){
    const drv=state.users.find(x=>x.id===driverId && x.driver);
    if(!drv) return `<div class="card captain-verify"><h2>التحقق من الكابتن</h2><p class="bad">✗ غير معتمد</p></div>`;
    const active=drv.driver.verification==='approved' && drv.status!=='suspended';
    const dv=drv.driver;
    return `<div class="card captain-verify"><h2>امسح للتعرف على الكابتن</h2><p class="${active?'ok':'bad'}">${active?'✓ معتمد':'✗ غير معتمد'}</p><p><b>${esc(drv.name)}</b> — الرقم الوظيفي ${functionalNo(drv)}</p>${dv.photo?parcelThumb({photo:dv.photo}):''}<p>الهاتف: ${esc(drv.phone||'')}</p><p>السيارة: ${esc((dv.vehicle&&dv.vehicle.make)||'')} — لوحة ${esc((dv.vehicle&&dv.vehicle.plate)||'')}</p></div>`;
  }
  function ticketView(u){
    const b = state.bookings.find(x => x.id === ui.ticketId);
    if (!b || b.passengerId !== u.id || !ticketEligible(b))
      return `<div class="card">${viewHeadHtml(' تذكرة الرحلة')}<p class="muted">لا توجد تذكرة لعرضها — التذاكر تظهر لحجوزاتك المؤكدة من «حجوزاتي».</p><p><button class="btn-ghost" data-act="setTab" data-arg="mybookings"> حجوزاتي</button></p></div>`;
    const dt = String(b.datetime).replace('T', ' ');
    const qr = (typeof window !== 'undefined' && window.BARQ_QR) ? window.BARQ_QR.svg(ticketPayload(b), 9) : '';
    return `<div class="card ticket-card">${viewHeadHtml(' تذكرة رحلة')}
    <div class="ticket-head"><span class="ticket-brand">برق</span><span class="badge ${b.status === 'completed' || b.status === 'boarded' ? 'ok' : b.status === 'accepted' || b.status === 'assigned' ? 'ok' : 'warn'}">${bookingStatusAr(b.status)}</span></div>
    <div class="ticket-route"><div><div class="ticket-time">${fmtDT(dt.slice(11, 16))}</div><div>${esc(centerName(b.fromId))}</div></div><div class="ticket-arrow"> ←</div><div><div class="ticket-time">${fmtDT(dt.slice(0, 10))}</div><div>${esc(centerName(b.toId))}</div></div></div>
    <table class="price-sum ticket-rows">
    <tr><td>رقم الحجز</td><td><b>${esc(ticketCodeOf(b))}</b></td></tr>
    <tr><td>الراكب</td><td>${esc(u.name || '')}</td></tr>
    <tr><td>المقاعد</td><td>${seatNumbersLabel(b) || `${b.seats} ${b.seats === 1 ? 'مقعد' : 'مقاعد'}`}</td></tr>
    ${ticketSegmentRow(b)}
    ${b.isPrivate ? '<tr><td>نوع الحجز</td><td> خاص — السيارة كاملة</td></tr>' : ''}
    <tr><td>نقطة الصعود</td><td>${pickupLabel(b)}</td></tr>
    <tr><td>طريقة الدفع</td><td>${b.paymentMethod === 'cliq' ? 'CliQ — للسائق' : 'نقداً — للسائق'}</td></tr>
    <tr><td>السعر</td><td>${b.price_snapshot.total} د.أ</td></tr>
    ${b.driverId ? `<tr><td>السائق</td><td>${esc(tripDriverName({ driverId: b.driverId, driverName: b.driverName }))}</td></tr>` : ''}
    </table>
    <div class="ticket-total-strip">المجموع: ${b.price_snapshot.total} د.أ — حجز مؤكد</div><div class="ticket-qr ticket-stub"><div class="cmp-qrbox">${qr || '<p class="muted">تعذّر رسم رمز QR — أظهر رقم الحجز للسائق عند الصعود.</p>'}</div><p style="margin:10px 0 0">امسح عند الركوب — وجّه الرمز لكاميرا الكابتن، وارفع إضاءة الشاشة.</p><p style="margin:4px 0 0">أو أعطِ السائق رقم الحجز <b style="font-size:22px;letter-spacing:1px">${esc(ticketCodeOf(b))}</b></p></div>
    <p class="muted">هذه التذكرة مرتبطة بهذا الحجز فقط ولا تصلح لرحلة أخرى. الإلغاء مجاني في أي وقت من «حجوزاتي».</p>
    <p class="row" style="margin-bottom:0"><button class="btn-ghost" data-act="setTab" data-arg="mybookings"> حجوزاتي</button></p>
    </div>`;
  }

  /* ================= v42 (Stage 10, Bundle 1 — ب2): driver ticket verification =================
     At boarding the driver verifies a ticket two ways, checking the
     SAME payload: (a) camera scan of the QR (vendored jsQR,
     Apache-2.0 — js/vendor/jsQR.js; loaded by index.html, used only
     when present and the camera is granted), or (b) manual entry of
     the payload / BRK code / booking id. Verification is LOCAL to the
     driver's own party rows: the booking must be HIS (driverId ===
     me), the check tag must recompute, and the result shows the
     passenger (contacts are revealed post-acceptance by design), the
     seats, the fare + settlement state and the booking status — plus
     the «لم يحضر» action (driver_mark_no_show, Stage 10 s1). */
  function findTicketBooking(u, text){
    const p = parseTicketPayload(text);
    if (!p) return { error: 'أدخل رمز التذكرة أو رقم الحجز أولاً' };
    let b = null;
    if (p.bookingId) b = state.bookings.find(x => x.id === p.bookingId || x.tableAppId === p.bookingId) || null;
    if (!b && p.raw) b = state.bookings.find(x => x.id === p.raw || x.tableAppId === p.raw || ticketCodeOf(x) === String(p.raw).trim().toUpperCase()) || null;
    if (!b) return { error: 'لم يتم العثور على حجز مطابق لهذا الرمز في حجوزاتك' };
    if (b.driverId !== u.id) return { error: 'هذه التذكرة ليست من حجوزاتك — لا يمكن التحقق منها' };
    if (p.check && p.check !== ticketCheckOf(b)) return { error: 'رمز التحقق غير مطابق — التذكرة غير صالحة لهذا الحجز' };
    if (p.tripId && p.tripId !== '-' && b.tripId && p.tripId !== b.tripId) return { error: 'التذكرة مرتبطة برحلة مختلفة عن هذا الحجز' };
    return { booking: b };
  }
  function verifyResultHtml(u){
    const v = ui.verify; if (!v) return '';
    if (v.scanning) return `<div class="notice info"> جارٍ التحقق من التذكرة على النظام…</div>`;
    if (v.error) return `<div class="notice err"> ${esc(v.error)}</div>`;
    const b = v.booking; if (!b) return '';
    const settled = paymentSettled(b);
    return `${v.scanned ? `<div class="notice ok">✔ <b>${v.server && v.server.duplicate ? 'سبق تأكيد صعود هذا الراكب بالمسح' : 'تم تأكيد الصعود بالمسح — سُجّل رسمياً في النظام'}</b> — ${esc(ticketCodeOf(b))}</div>` : `<div class="notice ok">✔ <b>تذكرة صالحة</b> — ${esc(ticketCodeOf(b))}</div>`}
    <div class="bk-card cmp-item"><div class="bk-head cmp-item-top"><div><span class="bk-route">${esc(centerName(b.fromId))} ← ${esc(centerName(b.toId))}</span><br>
    <span class="muted"> ${fmtDT(b.datetime)} — ${seatNumbersLabel(b) || `${b.seats} ${b.seats === 1 ? 'مقعد' : 'مقاعد'}`}${b.isPrivate ? ' —  حجز خاص (السيارة كاملة)' : ''} — الاستلام: ${pickupLabel(b)}</span><br>
    <span>الراكب: <b>${esc(b.passengerName || '—')}</b>${b.passengerPhone ? ` — ${esc(b.passengerPhone)}` : ''}</span></div>
    <div><span class="bk-price">${b.price_snapshot ? b.price_snapshot.total : '—'} د.أ</span><br>${statusTracksHtml(b)}</div></div>
    <p style="margin:8px 0 0">${b.price_snapshot ? (settled ? `<span class="badge ok">الدفع: أكدتَ الاستلام ✔</span>` : `<span class="badge warn">الدفع (${b.paymentMethod === 'cliq' ? 'CliQ' : 'نقداً'}): لم تُسوَّ بعد</span>`) : ''}</p>
    ${b.status === 'boarded' ? `<p style="margin:8px 0 0"><span class="badge ok">صعد الراكب ✔</span></p>` : ''}
    ${['assigned', 'accepted'].includes(b.status) ? `<p class="row" style="margin:8px 0 0">${b.status === 'accepted' ? `<button class="btn-sm btn-ok" onclick="A.markBoarded('${b.id}')">✔ تأكيد صعود الراكب</button>` : ''}${ui.verifyArm === b.id
      ? `<span>تسجيل «لم يحضر» لهذا الراكب؟</span><button class="btn-sm btn-bad" onclick="A.markNoShow('${b.id}')">تأكيد — لم يحضر</button><button class="btn-sm btn-ghost" onclick="A.verifyArm(null)">تراجع</button>`
      : `<button class="btn-sm btn-bad" onclick="A.verifyArm('${b.id}')"> لم يحضر</button>`}</p>` : ''}
    </div>`;
  }
  function ticketVerifyCardHtml(u){
    return `<div class="card"><h2> التحقق من تذكرة عند الصعود</h2>
    <p class="muted">امسح رمز QR على تذكرة الراكب بالكاميرا — بمجرد المسح يُسجَّل صعود الراكب رسمياً في النظام. أو أدخل رقم الحجز (BRK-…) يدوياً — التحقق يتم على حجوزاتك أنت فقط، ومن السيرفر مباشرة.</p>
    <div class="row"><input id="vf-code" type="text" placeholder="رمز التذكرة أو رقم الحجز" value="${esc(ui.verifyInput || '')}" style="flex:1">
    <button class="btn" data-act="verifyTicket">تحقق</button>
    <button class="btn-ghost" data-act="scanTicket"> مسح بالكاميرا</button></div>
    <div id="vf-scan"></div>
    <div id="vf-result">${verifyResultHtml(u)}</div></div>`;
  }

  /* Passenger bookings as calm CARDS (UX polish round): route + price up top,
     the status TIMELINE under the badge, the CAPTAIN CARD once a driver is
     assigned, then the actions. Every string/action the old table carried is
     kept (cancel, rating, CliQ state, SOS, share) — plus « كرر الحجز». */
  /* Loyalty points card (v23): balance + full history for this user. Shown at
     the top of «حجوزاتي» (the passenger's profile/bookings area); the home
     screen carries the compact balance chip. Earn-only — no redemption yet.
     v63 (Stage 26, owner queue item 5ب): the dry rule sentence that sat
     beside the balance (the «تُمنح …» parenthetical) is DELETED at the
     owner's order; in its place the friendly line «كل رحلة
     تكملها تربح معنا نقطة». The rule itself is unchanged (10 welcome +
     1 per completed trip, admin-configurable) and still stated in the
     terms and the admin pricing summary, where it belongs. */
  /* v68 (Stage 31): the points card takes the prototype's points-box
     composition — the balance on a black strip (number in brand
     yellow), the friendly line under it, the history as rows. The
     two pinned lines (the balance line and «كل رحلة تكملها تربح
     معنا نقطة») stand verbatim inside the strip. */
  function pointsCardHtml(u){
    const hist = pointsHistory(u.id);
    return `<div class="card"><h2> نقاطي</h2>
    <div class="cmp-points-strip"><p>رصيد نقاطك الحالي: <b style="font-size:19px;color:var(--royal)">${pointsOf(u)} نقطة</b></p>
    <p class="muted">كل رحلة تكملها تربح معنا نقطة</p></div>
    ${hist.length?hist.map(e=>`<p class="cmp-hist-row"><span class="badge ${e.delta>=0?'ok':'warn'}">${e.delta>=0?'+':''}${e.delta}</span> ${esc(e.reason)} <span class="muted">${fmtDT(e.at)}</span></p>`).join(''):'<p class="muted">لا حركات نقاط بعد — أكمل رحلتك الأولى لتبدأ الجمع</p>'}</div>`;
  }
  /* v44 (Stage 12): the passenger's own waitlist entries in «حجوزاتي» —
     the queue places he holds (RLS gives him only his own rows). A
     'notified' entry whose trip has seats open again gets the direct
     booking jump; the notification itself never reserved anything. */
  function myWaitlistHtml(u){
    const mine = waitlistRows().filter(w => w.passengerId === u.id && (w.status === 'waiting' || w.status === 'notified'));
    if (!mine.length) return '';
    return `<div class="card"><h2> قائمة الانتظار</h2>${mine.map(w => {
      const t = state.trips.find(x => x.id === w.tripId);
      if (!t) return '';
      const canBook = w.status === 'notified' && t.status === 'open' && (t.availableSeats || 0) >= w.seats;
      return `<div class="bk-card cmp-item"><div class="bk-head cmp-item-top"><div><span class="bk-route">${esc(centerName(t.fromId))} ← ${esc(centerName(t.toId))}</span><br>
      <span class="muted"> ${fmtDT(t.datetime)} — ${w.seats} ${w.seats === 1 ? 'مقعد' : 'مقاعد'}</span></div>
      <div><span class="badge ${w.status === 'notified' ? 'ok' : 'info'}">${w.status === 'notified' ? ' توفرت مقاعد' : 'في الانتظار'}</span></div></div>
      <p class="row" style="margin:8px 0 0">${canBook ? `<button class="btn-sm btn" onclick="A.openTrip('${t.id}')">احجز الآن</button>` : ''}<button class="btn-sm btn-ghost" onclick="A.leaveWaitlist('${t.id}')">إلغاء الانتظار</button></p></div>`;
    }).join('')}</div>`;
  }
  /* v47 (Stage 15): the closed pool request's outcome line — WHY the
     request ended (the sweep's two closures) in the owner's words.
     The actions row below it carries the two one-tap ways forward:
     «أعد الطلب» (repeatBooking — a pool repeat now lands on the
     «اطلب سيارة» form) and the published board. Surfacing only —
     the state machine is untouched. */
  function poolOutcomeHtml(b){
    if (b.status !== 'no_driver' && b.status !== 'expired') return '';
    const atm = Number(S().acceptanceTimeoutMinutes) || 0;
    const why = b.status === 'no_driver'
      ? ` لم يقبل أي سائق طلبك خلال مهلة القبول${atm ? ` (${atm} دقيقة)` : ''} — أُغلق الطلب.`
      : ' انتهى موعد الرحلة دون أن يقبل أي سائق طلبك — أُغلق الطلب.';
    return `<p class="muted">${why} أعد الطلب بنفس التفاصيل، أو احجز مقعداً في رحلة مجدولة منشورة.</p>`;
  }
  function myBookings(u){
    const mine = state.bookings.filter(b=>b.passengerId===u.id);
    if (!mine.length) return pointsCardHtml(u)+`<div class="card"><h2>حجوزاتي</h2>${emptyStateHtml('ticket','لا حجوزات بعد — احجز رحلتك الأولى وستظهر هنا بكل تفاصيلها','احجز رحلتك الأولى',"A.goHomeCard('book')")}</div>`+myWaitlistHtml(u);
    const card=b=>`<div class="bk-card cmp-item">
    <div class="bk-head cmp-item-top"><div><span class="bk-route">${esc(centerName(b.fromId))} ← ${esc(centerName(b.toId))}</span><br>
    <span class="muted"> ${b.immediate?fmtDT(b.datetime):`<b>${fmtDT(b.datetime)}</b>`} — ${seatNumbersLabel(b) || (b.seats + ' مقعد')} — الاستلام: ${pickupLabel(b)}</span></div>
    <div class="cmp-item-side">${b.price_snapshot?`<span class="bk-price">${b.price_snapshot.total} د.أ</span>`:`<span class="badge warn">تسعيرة تقديرية</span>`}<span class="cmp-ref">${esc(ticketCodeOf(b))}</span></div></div>
    <p style="margin:8px 0 0">${statusTracksHtml(b)} ${b.immediate?'<span class="badge warn"> طلب فوري</span>':'<span class="badge"> حجز مسبق</span>'}${b.isPrivate?'<span class="badge info"> حجز خاص — السيارة كاملة</span>':''}</p>
    ${bookingTimeline(b)}
    ${bookingPayHtml(b)}
    ${!b.price_snapshot?`<p class="muted">${QUOTE_MSG}</p>`:''}
    ${b.paymentMethod==='cliq'&&b.price_snapshot?`<p class="muted">${esc(driverCliqInstructions(b))}</p>`:''}
    ${captainCard(b)}
    ${driverTrackHtml(b)}
    ${b.status==='pending_dispatch'?'<p class="muted"> نبحث لك عن سائق — سيظهر هنا فور قبول أحدهم طلبك</p>':''}
    ${poolOutcomeHtml(b)}
    ${ticketEligible(b)?`<p style="margin:0 0 8px"><button class="btn ticket-open-btn" onclick="A.openTicket('${b.id}')">إظهار التذكرة — امسح الـ QR عند الصعود</button></p>`:''}
    <p class="row" style="margin-bottom:0">${['pending_dispatch','pending_quote','assigned','accepted'].includes(b.status)?`<button class="btn-sm btn-bad" onclick="A.cancelBooking('${b.id}')">إلغاء</button>`:''}${b.driverId&&['assigned','accepted'].includes(b.status)?`<button class="btn-sm" onclick="A.openTrack('${b.id}')"> تتبع الرحلة</button>`:''}${b.status==='completed'&&b.driverId?(b.rating?`<span class="badge ok">تقييمك: ${'★'.repeat(b.rating)}${'☆'.repeat(5-b.rating)}</span>`:`<span class="row">قيّم السائق: ${[1,2,3,4,5].map(n=>`<button class="btn-sm btn-ghost" title="${n}/5" onclick="A.rateBooking('${b.id}',${n})">★${n}</button>`).join('')}</span>`):''} ${sosBtns(b)} ${shareTripHtml(b)} ${['completed','cancelled'].includes(b.status)?`<button class="btn-sm btn-ghost" onclick="A.repeatBooking('${b.id}')"> كرر الحجز</button>`:''}${['no_driver','expired'].includes(b.status)?`<button class="btn-sm btn" onclick="A.repeatBooking('${b.id}')"> أعد الطلب</button><button class="btn-sm btn-ghost" data-act="setTab" data-arg="trips"> الرحلات المنشورة</button>`:''}</p></div>`;
    const active=mine.filter(b=>!['cancelled','no_driver','expired','no_show','completed'].includes(b.status));
    const archive=mine.filter(b=>['cancelled','no_driver','expired','no_show','completed'].includes(b.status));
    return pointsCardHtml(u)+`<div class="card"><h2>حجوزاتي</h2>${active.length?active.map(card).join(''):'<p class="muted">لا حجوزات نشطة حالياً.</p>'}${archive.length?`<details><summary>السجل السابق (${archive.length})</summary>${archive.map(card).join('')}</details>`:''}</div>`+myWaitlistHtml(u);
  }

  /* The driver's action controls for ONE parcel task (v27: extracted from the
     parcels-tab table so the driver home intake cards and the رحلاتي trip
     parcels render the IDENTICAL controls — claim / suspicious-reject /
     proof-code pickup / start transit / proof-code delivery, same input ids). */
  function parcelTaskActionsHtml(p, u, claimLabel){
    return `${!p.driverId?`<button class="btn-sm btn" onclick="A.parcelClaim('${p.id}')">${claimLabel||'تولّي المهمة'}</button>`:''}
    ${['pending','assigned'].includes(p.status)&&p.driverId===u.id?(ui.rejectParcelId===p.id?`<span class="row"><input id="pr-${p.id}" placeholder="سبب الرفض (إلزامي)" size="14">
    <button class="btn-sm btn-bad" onclick="A.confirmRejectParcel('${p.id}')">تأكيد الرفض</button><button class="btn-sm btn-ghost" data-act="cancelRejectParcel">تراجع</button></span>`:`<button class="btn-sm btn-bad" onclick="A.rejectParcel('${p.id}')"> رفض — أمانة مشبوهة</button>`):''}
    ${['pending','assigned'].includes(p.status)&&p.driverId===u.id?`<span class="row"><input id="pp-${p.id}" placeholder="رمز إثبات الاستلام" size="10" inputmode="numeric">
    <button class="btn-sm btn-cyan" onclick="A.parcelProof('${p.id}','pickup')">تأكيد الاستلام</button></span>
    <div id="ppe-${p.id}" style="color:#c0392b;font-weight:600"></div>`:''}
    ${p.status==='picked_up'&&p.driverId===u.id?`<button class="btn-sm btn-cyan" onclick="A.parcelAdvance('${p.id}','transit')">بدء النقل</button>`:''}
    ${['picked_up','in_transit'].includes(p.status)&&p.driverId===u.id?`<span class="row"><input id="pd-${p.id}" placeholder="رمز التسليم من المستلم" size="10" inputmode="numeric">
    <button class="btn-sm btn-ok" onclick="A.parcelProof('${p.id}','deliver')">تأكيد التسليم</button></span>
    <div id="pde-${p.id}" style="color:#c0392b;font-weight:600"></div>`:''}`;
  }
  /* One parcel task as a driver card (v27 intake surfaces): route, pickup
     locality path, category/size/weight, fare, recipient + sender contacts,
     status (+ timeline once claimed) and the shared action controls. The
     claim button carries the owner's «قبول الأمانة» wording on card surfaces. */
  function parcelTaskCardHtml(p, u){
    return `<div class="bk-card cmp-item">
    <div class="bk-head cmp-item-top"><div><span class="bk-route">${esc(centerName(p.fromId))} ← ${esc(centerName(p.toId))}</span><br>
    <span class="muted">استلام: ${endpointText(p,'pickup')} — تسليم: ${endpointText(p,'delivery')}</span><br>
    <span class="muted">${esc(p.category||'طرد عام')} — ${esc(PARCEL_SIZE_AR[p.size]||p.size)} / ${p.weightKg}كغ — ${esc(p.description||'')}</span><br>
    <span class="muted">المستلم: ${esc(p.recipientName)} — ${esc(p.recipientPhone)} · المرسل: ${esc(p.senderName)}${p.senderPhone?' — '+esc(p.senderPhone):''}</span>${p.photo?'<br>'+parcelThumb(p):''}</div>
    <div><span class="bk-price">${p.price_snapshot.total} د.أ</span></div></div>
    <p style="margin:8px 0 0"><span class="badge ${p.status==='delivered'?'ok':'warn'}">${statusAr(p.status)}</span></p>
    ${p.driverId===u.id?parcelTimeline(p):''}
    <p class="row" style="margin:8px 0 0">${parcelTaskActionsHtml(p, u, 'قبول الأمانة')}</p></div>`;
  }
  /* Driver-home parcel intake (v27 restoration): « طلبات أمانات جديدة» —
     the eligible unclaimed parcels with a «قبول الأمانة» action per card —
     plus his in-flight claimed parcels with the lifecycle controls. Hidden
     entirely while his parcel opt-in is OFF (parity with the tasks table:
     «عند الإيقاف تختفي مهام الأمانات من قوائمك»). */
  function driverParcelIntakeHtml(u){
    if (!u.driver || u.driver.verification!=='approved' || u.driver.acceptsParcels===false) return '';
    const fresh = claimableParcels(u);
    const mine = myActiveParcels(u);
    return `<div class="card"><h2> طلبات أمانات جديدة</h2>
    <p class="muted">أمانات بانتظار الاستلام ضمن مناطق عملك وحدود الحجم/الوزن التي حددتها — أول سائق يقبلها يتولّاها، وعمولة الأمانة (0.50 د.أ) تُحتسب لك عند التسليم.</p>
    ${fresh.length?fresh.map(p=>parcelTaskCardHtml(p, u)).join(''):'<p class="muted">لا أمانات جديدة ضمن مناطق عملك حالياً</p>'}</div>
    ${mine.length?`<div class="card"><h2> أمانات تولّيتها — قيد التنفيذ</h2>
    ${mine.map(p=>parcelTaskCardHtml(p, u)).join('')}</div>`:''}`;
  }

  function parcelsView(u){
    const mine = state.parcels.filter(p=>p.senderId===u.id);
    /* Driver parcel tasks: delivered/rejected parcels are out; unclaimed tasks
       show only when THIS driver is eligible for them (v27: the single
       driverCanClaimParcel rule — opt-in + limits + pickup centre within his
       work areas; parcels claimed by OTHER drivers no longer leak into his
       list). His own claimed tasks always stay visible so he can finish them. */
    const tasks = u.driver && u.driver.verification==='approved' && u.driver.acceptsParcels!==false
      ? state.parcels.filter(p=>!['delivered','rejected_suspicious'].includes(p.status) && (p.driverId===u.id || driverCanClaimParcel(u, p))) : [];
    const v = parcelFormValues(); // preserved form state — survives preview re-renders
    return `<div class="card">${viewHeadHtml('إرسال أمانة / طرد')}
    <form onsubmit="A.submitParcel(event)"><h3>١) المسار والاستلام والتسليم</h3><div class="grid g2">
    <div><label>من مركز</label><select name="fromId" id="pc-from" onchange="A.parcelRouteChange('from')">${centerOptions(v.fromId)}</select></div>
    <div><label>إلى مركز</label><select name="toId" id="pc-to" onchange="A.parcelRouteChange('to')">${centerOptions(v.toId)}</select></div>
    ${geoOn() ? cascadeHtml('pc','pickup',v) + cascadeHtml('pc','delivery',v) : `<div><label>منطقة الاستلام</label><select name="pickupZoneId" id="pc-pzone" onchange="A.parcelFieldChange()">${zoneOptions(v.fromId, v.pickupZoneId)}</select></div>
    <div><label>منطقة التسليم</label><select name="deliveryZoneId" id="pc-dzone" onchange="A.parcelFieldChange()">${zoneOptions(v.toId, v.deliveryZoneId)}</select></div>`}
    </div><h3>٢) تفاصيل الطرد</h3><div class="grid g2"><div><label>الحجم</label><select name="size" id="pc-size" onchange="A.parcelFieldChange()"><option value="small" ${v.size==='small'?'selected':''}>صغير (×1)</option><option value="medium" ${v.size==='medium'?'selected':''}>متوسط (×1.5)</option><option value="large" ${v.size==='large'?'selected':''}>كبير (×2.25)</option></select></div>
    <div><label>الوزن التقريبي (كغ)</label><input name="weightKg" id="pc-weight" type="number" step="0.5" min="0" value="${esc(v.weightKg)}" onchange="A.parcelFieldChange()"></div>
    <div><label>وصف المحتويات (تُرفض المواد المحظورة تلقائياً)</label><input name="description" id="pc-desc" required value="${esc(v.description||'')}" onchange="A.parcelFieldChange()" placeholder="مثال: ملابس وكتب"></div>
    <div><label>نوع الأمانة</label><select name="category" id="pc-category" onchange="A.parcelFieldChange()">${PARCEL_CATEGORIES.map(c=>`<option value="${c}" ${v.category===c?'selected':''}>${c}</option>`).join('')}</select></div>
    <div><label>صورة الأمانة (تُصغَّر وتُرفع مع الطلب)</label><input type="file" name="photoFile" accept="image/*" onchange="A.parcelPhotoInput(event)">${v.photoData?`<br>${parcelThumb({photo:v.photoData})} <button type="button" class="btn-sm btn-ghost" data-act="clearParcelPhoto">إزالة الصورة</button>`:''}</div>
    </div><h3>٣) المستلم والإقرار</h3><div class="grid g2"><div><label>اسم المستلم</label><input name="recipientName" id="pc-rname" required value="${esc(v.recipientName||'')}" onchange="A.parcelFieldChange()"></div>
    <div><label>هاتف المستلم</label><input name="recipientPhone" id="pc-rphone" required value="${esc(v.recipientPhone||'')}" onchange="A.parcelFieldChange()"></div></div>
    <p class="muted">المرسل: ${esc(u.name)} — ${esc(u.phone)} (بيانات حسابك — تظهر للسائق الذي يتولّى أمانتك)</p>
    <div class="notice warn"> <b>مواد ممنوعة من النقل:</b> ${PROHIBITED_ITEMS.join('، ')}. أي أمانة مشبوهة تُرفض من السائق أو الإدارة مع بيان السبب للمرسل.</div>
    <p><label><input type="checkbox" name="ackProhibited" id="pc-ack" style="width:auto" ${v.ack?'checked':''} onchange="A.parcelFieldChange()"> أقرّ أن الأمانة لا تحتوي أي مواد ممنوعة *</label></p>
    <p class="row"><button type="button" class="btn-ghost" data-act="previewParcel"> معاينة السعر</button><button class="btn-accent">تأكيد طلب الأمانة</button></p></form>
    <div id="pc-pricebox">${priceBox(ui.parcelPrice)}</div></div>
    <div class="card"><h2>أماناتي</h2>${mine.length?mine.map(p=>`<div class="bk-card cmp-item">
    <div class="bk-head cmp-item-top"><div><span class="bk-route">${esc(centerName(p.fromId))} ← ${esc(centerName(p.toId))}</span><br>
    <span class="muted">المستلم: ${esc(p.recipientName)} — ${esc(p.recipientPhone)} — ${esc(PARCEL_SIZE_AR[p.size]||p.size)} / ${p.weightKg}كغ — ${esc(p.category||'طرد عام')}</span>${(p.pickupPath||p.deliveryPath)?`<br><span class="muted">استلام: ${endpointText(p,'pickup')} — تسليم: ${endpointText(p,'delivery')}</span>`:''}${p.photo?'<br>'+parcelThumb(p):''}</div>
    <div class="cmp-item-side"><span class="bk-price">${p.price_snapshot.total} د.أ</span></div></div>
    <p style="margin:8px 0 0"><span class="badge ${p.status==='delivered'?'ok':p.status==='rejected_suspicious'?'bad':'warn'}">${statusAr(p.status)}</span></p>
    ${parcelTimeline(p)}
    ${p.status==='rejected_suspicious'?`<p style="color:#c0392b;font-weight:600">سبب الرفض: ${esc(p.rejectReason||'')}</p>`:''}
    <p class="muted" style="margin-bottom:0">استلام: ${p.pickupProof?('✔ '+p.pickupProof.at):'—'} — تسليم: ${p.deliveryProof?('✔ '+p.deliveryProof.at):'—'} — رمز الاستلام: ${esc(p.proofCode||'')}${p.deliveryCode?` — رمز التسليم: ${esc(p.deliveryCode)}`:''}</p></div>`).join(''):emptyStateHtml('box','لا أمانات بعد — أرسل أمانتك الأولى من النموذج أعلاه وستظهر هنا','أرسل أمانة',"A.focusParcelForm()")}</div>
    ${tasks.length?`<div class="card"><h2>مهام أمانات للسائقين</h2><div class="tbl-wrap"><table><tr><th>المسار</th><th>الوصف</th><th>الحالة</th><th>إجراءات</th></tr>
    ${tasks.map(p=>`<tr><td>${esc(centerName(p.fromId))} ← ${esc(centerName(p.toId))}${(p.pickupPath||p.deliveryPath)?`<br><span class="muted">استلام: ${endpointText(p,'pickup')}<br>تسليم: ${endpointText(p,'delivery')}</span>`:''}</td><td>${esc(p.description)}<br><span class="muted">${esc(p.category||'طرد عام')} — ${esc(PARCEL_SIZE_AR[p.size]||p.size)} — ${p.weightKg}كغ — المرسل: ${esc(p.senderName)}</span>${p.photo?'<br>'+parcelThumb(p):''}${p.driverId===u.id?`<br><span class="muted">المستلم: ${esc(p.recipientName)} — ${esc(p.recipientPhone)}</span>`:''}</td><td>${statusAr(p.status)}${p.driverId===u.id?parcelTimeline(p, true):''}</td><td>
    ${parcelTaskActionsHtml(p, u)}
    </td></tr>`).join('')}</table></div></div>`:''}`;
  }

  function driverView(u){
    if (!u.driver || u.driver.verification==='none'){
      return `<div class="card"><h2>التقديم كسائق — التحقق من الهوية والوثائق والمركبة إلزامي قبل استقبال الحجوزات</h2>
      <form onsubmit="A.applyDriver(event)"><div class="grid g2">
      <div><label>المركز الأساسي</label><select name="baseCenterId">${centerOptions('mafraq')}</select></div>
      <div><label>الرقم الوطني</label><input name="idNumber" required></div>
      <div><label>رقم رخصة القيادة</label><input name="licenseNo" required></div>
      <div><label>انتهاء رخصة القيادة</label><input name="licenseExpiry" type="date" required></div>
      <div><label>انتهاء ترخيص المركبة</label><input name="vehicleLicenseExpiry" type="date" required></div>
      <div><label>المركبة (النوع والموديل)</label><input name="make" required placeholder="هيونداي إلنترا"></div>
      <div><label>رقم اللوحة</label><input name="plate" required></div>
      <div><label>سنة الصنع</label><input name="year" type="number" value="2019"></div>
      <div><label>سعة المركبة — مقاعد ركاب (الحد الأعلى ${seatCap()})</label><input name="capacity" type="number" min="1" max="${seatCap()}" value="${seatCap()}"></div>
      <div><label>صورة شخصية</label><input type="file" accept="image/*" onchange="A.driverDocInput('photo',event)">${pendingUploads.photo?'<br>'+parcelThumb({photo:pendingUploads.photo}):''}</div>
      <div><label>صورة رخصة القيادة</label><input type="file" accept="image/*" onchange="A.driverDocInput('license',event)">${pendingUploads.license?'<br>'+parcelThumb({photo:pendingUploads.license}):''}</div>
      <div><label>صورة رخصة المركبة</label><input type="file" accept="image/*" onchange="A.driverDocInput('vehicleLicense',event)">${pendingUploads.vehicleLicense?'<br>'+parcelThumb({photo:pendingUploads.vehicleLicense}):''}</div>
      <div><label>صورة التأمين</label><input type="file" accept="image/*" onchange="A.driverDocInput('insurance',event)">${pendingUploads.insurance?'<br>'+parcelThumb({photo:pendingUploads.insurance}):''}</div></div>
      <p><button class="btn-accent">إرسال الطلب للاعتماد</button></p></form></div>`;
    }
    if (u.driver.verification==='pending') return `<div class="card"><div class="notice warn"> طلبك كسائق قيد التحقق من الإدارة. لن تستقبل حجوزات قبل الاعتماد.</div></div>`;
    if (u.driver.verification==='needs_completion') return `<div class="card"><div class="notice warn"> طلبت الإدارة استكمال وثائقك قبل الاعتماد${u.driver.completionNote?`: <b>${esc(u.driver.completionNote)}</b>`:''}. حدّث وثائقك من «القائمة» ← «ملف السائق وسيارتي» ثم أعد الإرسال.</div><p><button class="btn-accent" data-act="resubmitDocs">أعدت رفع الوثائق — إعادة الإرسال للمراجعة</button></p></div>`;
    if (u.driver.verification==='rejected') return `<div class="card"><div class="notice err"> تم رفض طلب السائق. تواصل مع الدعم.</div></div>`;
    return driverHomeView(u);
  }

  /* Driver home (v24): identity-routed driver shell, tab 'driver' — the KPI
     header, live-location sharing, the «book as a passenger» entries and the
     incoming-request queues. Dues, profile/vehicle and publishing moved to
     their own tabs behind «القائمة» / «رحلاتي» (owner's v24 nav order). */
  function driverHomeView(u){
    const d=u.driver, days=subDaysLeft(d.subscription);
    /* Incoming = my accepted/assigned bookings + OPEN requests visible to me
       (pending_dispatch, unassigned, eligible for me, not rejected by me).
       Best-match hint first (dispatchHintDriverId === me), then by datetime. */
    const incoming = state.bookings.filter(b=>
      (b.driverId===u.id && ['assigned','accepted'].includes(b.status)) || driverSeesRequest(u, b)
    ).sort((a,b)=> ((b.dispatchHintDriverId===u.id)-(a.dispatchHintDriverId===u.id)) || String(a.datetime).localeCompare(String(b.datetime)));
    /* Advance bookings (Part 1): future SCHEDULED open requests are split into their
       own section, sorted by time ascending, so the driver can plan his day and
       accept ahead; immediate + near + my accepted requests stay in the main list.
       Acceptance mechanics are identical for both lists. */
    const advanceOf = b => b.status==='pending_dispatch' && !b.immediate && String(b.datetime) > nowISO();
    const incomingNear = incoming.filter(b=>!advanceOf(b));
    const incomingAdvance = incoming.filter(advanceOf).sort((a,b)=>String(a.datetime).localeCompare(String(b.datetime)));
    /* v27 fix: this KPI showed TOTAL accrued commissions (driverCommissionsTotal)
       even after the driver settled — the E2E saw 1.50 here while his remaining
       was 0.00. It now shows the REMAINING owed amount via the same
       driverDuesOwed() as «مستحقاتي» and the القائمة badge. */
    const myComm = driverDuesOwed(u.id);
    const hasActiveTrip = state.bookings.some(b=>b.driverId===u.id && ['assigned','accepted'].includes(b.status));
    return `<div class="card"><div class="cmp-profile"><span class="pf-avatar pf-initials">${esc((u.name||'؟').trim().charAt(0))}</span><div><div class="pf-name">${esc(u.name)}</div>
    <p class="muted" style="margin:0">${d.photo?parcelThumb({photo:d.photo})+' ':''}المركبة: ${esc(d.vehicle.make)} — لوحة ${esc(d.vehicle.plate)} — سعة ${d.vehicle.capacity} | المركز: ${esc(centerName(d.baseCenterId))}</p></div></div>
    <div class="grid g4 cmp-kpis">
    <div class="kpi"><b>${driverEarningsTotal(u.id).toFixed(2)} د.أ</b><span> أرباحي المحصّلة (وصلتني مباشرة من الركاب والمرسلين)</span></div>
    <div class="kpi"><b>${driverEarningsToday(u.id).toFixed(2)} د.أ</b><span> أرباحي اليوم (رحلات وأمانات اكتملت اليوم)</span></div>
    <div class="kpi"><b>${d.subscription?days+' يوم':'—'}</b><span>متبقٍ على الاشتراك ${d.subscription?('('+d.subscription.start+' ← '+d.subscription.end+')'+(d.subscription.founding?' — شهر مؤسس مجاني ':'')+(d.subscription.adminGrant?' —  شهر مجاني (منحة إدارة)':'')):''}</span></div>
    <div class="kpi"><b>${myComm.toFixed(2)} د.أ</b><span>عمولات مستحقة للمنصة (0.50/راكب أو أمانة مكتملة)</span></div>
    <div class="kpi"><b>${d.accepting?' يستقبل':' متوقف'}</b><span>قبول الطلبات <button class="btn-sm btn-ghost" data-act="toggleAccepting">تبديل</button></span></div></div>
    ${hasActiveTrip?`<p><button class="btn-accent btn-cta" data-act="setTab" data-arg="mytrips">مسح تذكرة الراكب عند الصعود</button></p>`:''}
    ${days!==null && days<=5?`<div class="notice warn"> اشتراكك ينتهي خلال ${days} أيام — جدّد لتجنب الإيقاف. <button class="btn-sm btn-accent" data-act="renewSub">تجديد الاشتراك (إعلان تحويل CliQ — يُفعَّل بتأكيد الإدارة)</button></div>`:''}
    ${!subActive(d.subscription)?`<div class="notice err"> الاشتراك غير فعّال — لا يمكنك استقبال حجوزات. <button class="btn-sm btn-accent" data-act="renewSub">تفعيل/تجديد الاشتراك (إعلان تحويل CliQ)</button></div>`:''}
    </div>
    ${(() => { /* v43 (Stage 11, ج2 — IMG_0683): the driver's day summary,
       every number from real rows: trips completed TODAY (my completed
       bookings dated today), the requests currently open to me (the
       pool I can see + bookings awaiting my approval), and what I
       collected today (the same driverEarningsToday the KPI uses). */
      const doneToday = state.bookings.filter(b => b.driverId === u.id && b.status === 'completed' && sameLocalDay(b.datetime, new Date())).length;
      const newReq = state.bookings.filter(b => driverSeesRequest(u, b) || (b.driverId === u.id && b.status === 'awaiting_driver')).length;
      return `<div class="card"><h2> ملخص اليوم</h2><div class="grid g3 cmp-kpis">
      <div class="kpi"><b>${doneToday}</b><span>رحلات مكتملة اليوم</span></div>
      <div class="kpi"><b>${newReq}</b><span>طلبات جديدة متاحة الآن</span></div>
      <div class="kpi"><b>${driverEarningsToday(u.id).toFixed(2)} د.أ</b><span>إجمالي التحصيل اليوم</span></div>
      </div></div>`; })()}
    ${mapsOn() && hasActiveTrip ? `<div class="card"><h2> مشاركة موقعي أثناء الرحلة</h2>
    <p class="muted">عند التفعيل يظهر موقعك الحي لراكب الحجز النشط فقط على خريطته، ويتحدّث تلقائياً كل ~15 ثانية. أوقفه في أي وقت.</p>
    <p class="row"><span class="badge ${d.sharingLocation?'ok':'warn'}">${d.sharingLocation?'المشاركة مفعّلة ':'المشاركة متوقفة '}</span>
    <button class="btn-sm ${d.sharingLocation?'btn-bad':'btn-ok'}" data-act="toggleLocationShare">${d.sharingLocation?'إيقاف مشاركة موقعي':' مشاركة موقعي أثناء الرحلة'}</button>
    ${d.liveLocation?`<span class="muted">آخر موقع مسجل: ${Number(d.liveLocation.lat).toFixed(5)}، ${Number(d.liveLocation.lng).toFixed(5)} — ${fmtDT(d.liveLocation.at||'')}</span>`:'<span class="muted">لا موقع مسجل بعد</span>'}</p></div>` : ''}
    <div class="tiles cmp-svcs">
    <div class="tile cmp-svc" role="button" tabindex="0" data-act="setTab" data-arg="book"><span class="tile-visual">🚗</span><b>احجز مقعداً</b><span>احجز رحلتك كراكب بنفس حسابك</span></div>
    <div class="tile cmp-svc" role="button" tabindex="0" data-act="setTab" data-arg="parcels"><span class="tile-visual">🛵</span><b>أرسل أمانة</b><span>أرسل طردك بين المحافظات</span></div>
    </div>
    <div class="card"><h2>طلبات جديدة</h2>
    <p class="muted">الأجرة ظاهرة قبل القبول — أول سائق يقبل يأخذ الطلب، ورفضك يبقيه متاحاً للسائقين الآخرين.</p>
    ${incomingNear.length?`<div class="tbl-wrap"><table class="req-cards"><tr><th>المسار</th><th>الراكب</th><th>الاستلام الدقيق</th><th>الموعد</th><th>مقاعد</th><th>الأجرة</th><th>إجراء</th></tr>
    ${incomingNear.map(b=>driverIncomingRow(b, u)).join('')}</table></div>`:'<p class="muted">لا طلبات فورية أو قريبة حالياً</p>'}</div>
    ${incomingAdvance.length?`<div class="card"><h2> طلبات الحجز المسبق القادمة</h2>
    <p class="muted">حجوزات مجدولة لمواعيد قادمة (مرتبة حسب الموعد) — خطط يومك واقبل من الآن ما يناسبك؛ القبول يثبّت الحجز لك فوراً كأي طلب آخر.</p>
    <div class="tbl-wrap"><table class="req-cards"><tr><th>المسار</th><th>الراكب</th><th>الاستلام الدقيق</th><th>الموعد</th><th>مقاعد</th><th>الأجرة</th><th>إجراء</th></tr>
    ${incomingAdvance.map(b=>driverIncomingRow(b, u)).join('')}</table></div></div>`:''}
    ${driverParcelIntakeHtml(u)}`;
  }

  /* Driver dues (v24): tab 'dues', reached from «القائمة» → «مستحقاتي» — the
     platform-dues card plus the v23 awaiting-confirmation payment list,
     extracted verbatim from the old single-page driver console. */
  function driverDuesView(u){
    const d=u.driver;
    /* Payment handshake (v23): my completed passenger bookings split into
       SETTLED fares (I approved receipt — cash or CliQ) vs fares still
       AWAITING my confirmation. Only the settled ones count as settled money;
       the awaiting list below is where I approve them. */
    const myCompleted = state.bookings.filter(b=>b.driverId===u.id && b.status==='completed' && b.price_snapshot);
    const settledSum = P.round2(myCompleted.filter(paymentSettled).reduce((a,b)=>a+b.price_snapshot.total,0));
    const awaitingConfirm = myCompleted.filter(b=>!paymentSettled(b));
    const pendingSum = P.round2(awaitingConfirm.reduce((a,b)=>a+b.price_snapshot.total,0));
    return `    <div class="card">${viewHeadHtml(' مستحقات برق — تدفعها أنت للإدارة (لا يدفعها الراكب)')}
    <div class="notice warn"><b>المطلوب منك الآن: ${driverDuesOwed(u.id).toFixed(2)} د.أ</b> — حوّله CliQ للإدارة ثم أعلن التحويل بالأسفل.</div>
    <div class="notice info">قاعدة التسوية: تسوية أسبوعية أو فوراً عند بلوغ 15 د.أ، أيهما أسبق، مع مهلة يومين بعد الاستحقاق. ${driverDuesOwed(u.id)>=15?'<b>بلغت حد 15 د.أ — التسوية مستحقة الآن.</b>':'لم تبلغ حد 15 د.أ بعد.'} <button class="btn-sm btn-ghost" onclick="A.printReport()">طباعة / حفظ التقرير</button></div><div class="cmp-dues-summary"><p> إجمالي أجورك المحصّلة (رحلات مكتملة + أمانات مسلّمة — دُفعت لك مباشرة من الركاب/المرسلين): <b>${driverEarningsTotal(u.id).toFixed(2)} د.أ</b></p>
    <p>تسوية دفعات الرحلات المكتملة: مُسوّاة (أكّدتَ استلامها): <b>${settledSum.toFixed(2)} د.أ</b> — بانتظار تأكيد استلامك: <b>${pendingSum.toFixed(2)} د.أ</b> <span class="muted">(لا تُحتسب الدفعة مُسوّاة إلا بعد موافقتك على الاستلام)</span></p>
    <p>عمولات متراكمة عليك: <b>${driverCommissionsTotal(u.id).toFixed(2)} د.أ</b> (0.50 عن كل راكب مكتمل / أمانة مسلّمة) — سُوّي فعلاً (حوّلتَ وأكّدت الإدارة): ${driverDuesDeclared(u.id).toFixed(2)} د.أ${driverDuesPending(u.id)>0?` — بانتظار تأكيد الإدارة: ${driverDuesPending(u.id).toFixed(2)} د.أ (لا تُخصم من مستحقاتك حتى تُؤكَّد)`:''} — <b>المتبقي عليك الآن: ${driverDuesOwed(u.id).toFixed(2)} د.أ</b></p>
    <p>حالة الاشتراك: ${d.subscription?('حتى '+d.subscription.end+(subActive(d.subscription)?' — فعّال':' — منتهٍ')+(d.subscription.adminGrant?' —  هذه الفترة منحة إدارة مجانية':'')):'لا اشتراك بعد'} (الاشتراك ${S().subscriptionPrice} د.أ/شهر — يُسوّى للإدارة أيضاً)</p></div>
    ${state.payments.filter(p=>p.kind==='subscription'&&p.refId===u.id).slice(0,6).map(p=>p.status==='granted'
      ? `<p><span class="badge ok"> منحة إدارة</span> شهر مجاني من الإدارة — ${fmtDT(p.at)} — بلا أي مبلغ مستحق</p>`
      : `<p><span class="badge">اشتراك</span> ${p.amount} د.أ — ${fmtDT(p.at)}${p.status==='pending_admin_confirmation'?' — <span class="badge warn">بانتظار تأكيد الإدارة (لم يُفعَّل بعد)</span>':p.status==='rejected'?' — <span class="badge bad">رُفض من الإدارة</span>':p.status==='confirmed'?' — <span class="badge ok">مؤكد من الإدارة</span>':''}</p>`).join('')}
    <div class="notice info">حوّل مستحقاتك عبر CliQ إلى <b>${esc(platformCliqText())}</b> ثم أعلن التحويل هنا — تؤكد الإدارة الاستلام من لوحتها، ولا يُحتسب مؤكداً قبل ذلك.</div>
    ${ui.duesMode==='renew'?`<div class="notice info">تجديد اشتراك: حوّل ${S().subscriptionPrice} د.أ عبر CliQ إلى الإدارة ثم أعلن التحويل هنا مع مرجع العملية — يُفعَّل اشتراكك بعد تأكيد الإدارة.</div>`:''}
    <div class="row"><label>المبلغ الذي حوّلته فعلاً عبر CliQ (د.أ)</label><input id="dues-amount" type="number" step="0.01" min="0" max="${ui.duesMode==='renew'?S().subscriptionPrice:driverDuesDeclarable(u.id)}" value="${(ui.duesMode==='renew'?S().subscriptionPrice:driverDuesDeclarable(u.id)).toFixed(2)}" style="width:130px" ${(ui.duesMode==='renew'?false:driverDuesDeclarable(u.id)<=0)?'disabled':''}><label>مرجع تحويل CliQ</label><input id="dues-ref" placeholder="رقم العملية (إلزامي)" style="width:150px"><button class="btn-accent" data-act="declareDuesPaid" ${(ui.duesMode==='renew'?false:driverDuesDeclarable(u.id)<=0)?'disabled':''}>أعلن أني حوّلت</button></div>
    ${state.payments.filter(p=>p.kind==='dues'&&p.refId===u.id).map(p=>`<p><span class="badge ${p.status==='confirmed'?'ok':p.status==='rejected'?'bad':'warn'}">${p.status==='confirmed'?'مؤكد من الإدارة':p.status==='rejected'?'رُفض من الإدارة — المبلغ ما زال مستحقاً عليك':'بانتظار تأكيد الإدارة'}</span> تحويل مستحقات ${p.amount} د.أ — ${esc(p.at)}</p>`).join('')}</div>
    ${awaitingConfirm.length?`<div class="card"><h2> دفعات رحلات بانتظار تأكيد استلامك</h2>
    <p class="muted">رحلات مكتملة لم تُسوَّ دفعاتها بعد — اضغط «موافق — استلمت الدفع» فقط عندما يصلك المبلغ فعلاً من الراكب (نقداً، أو تحويل CliQ إلى اسم CliQ الخاص بك).</p>
    <div class="tbl-wrap"><table><tr><th>المسار</th><th>الراكب</th><th>الأجرة</th><th>الدفع</th><th>إجراء</th></tr>
    ${awaitingConfirm.map(b=>`<tr><td>${esc(centerName(b.fromId))} ← ${esc(centerName(b.toId))}<br><span class="muted">${fmtDT(b.datetime)}</span></td><td>${esc(b.passengerName)}</td><td><span class="fare-big">${b.price_snapshot.total} د.أ</span></td><td>${b.paymentMethod==='cliq'?'CliQ':'نقداً'}<br><span class="muted">${b.paymentPassengerMarkedAt?'الراكب أكّد أنه دفع ✔':'لم يؤكد الراكب الدفع بعد'}</span></td><td><button class="btn-sm btn-ok" onclick="A.confirmPaymentReceived('${b.id}')">موافق — استلمت الدفع</button></td></tr>`).join('')}</table></div></div>`:''}`;
  }

  /* Driver profile & vehicle (v24): tab 'driverprofile', reached from
     «القائمة» → «ملف السائق وسيارتي» — a summary card over the existing
     driver data, then the CliQ card and the work-settings card, verbatim. */
  function driverProfileView(u){
    const d=u.driver;
    return `    <div class="card">${viewHeadHtml(' ملف السائق وسيارتي')}
    <p class="muted">${d.photo?parcelThumb({photo:d.photo})+' ':''}المركبة: ${esc(d.vehicle.make)} — لوحة ${esc(d.vehicle.plate)} — سنة ${esc(d.vehicle.year||'—')} — سعة ${d.vehicle.capacity} | المركز الأساسي: ${esc(centerName(d.baseCenterId))}</p>
    <p>التقييم: ${d.rating?`★ ${d.rating} (من ${d.ratingCount||0} تقييم)`:'لا تقييمات بعد'} — حالة الاشتراك: ${d.subscription?('حتى '+d.subscription.end+(subActive(d.subscription)?' — فعّال':' — منتهٍ')):'لا اشتراك بعد'}</p></div>
    <div class="card"><h2> CliQ الخاص بي</h2>
    <form onsubmit="A.saveDriverCliq(event)"><label>اسم CliQ المستعار الخاص بك — يظهر لركّابك بعد قبول طلبهم ليحوّلوا لك الأجرة مباشرة (المنصة لا تستلم أجرتك)</label>
    <div class="row"><input name="driverCliq" value="${esc(d.driverCliqAlias||'')}" placeholder="مثال: DRIVER1"><button class="btn-sm btn">حفظ اسم CliQ</button></div></form>
    ${d.driverCliqAlias?`<p class="muted">المعروض حالياً لركّابك: <b>${esc(d.driverCliqAlias)}</b></p>`:`<div class="notice warn">لم تدخل اسم CliQ بعد — الركاب الذين يختارون CliQ سيرون «الدفع نقداً» حتى تدخله.</div>`}</div>
    <div class="card"><h2> إعدادات عملي — مناطق التغطية والأمانات</h2>
    <p class="muted">تقييمك الحالي: ${d.rating?`★ ${d.rating} (من ${d.ratingCount||0} تقييم)`:'لا تقييمات بعد'} — يحدّثه الركاب بعد إكمال رحلاتهم.</p>
    <form onsubmit="A.saveWorkAreas(event)"><label>المركز الأساسي الذي تعمل منه</label>
    <select name="baseCenterId">${centerOptions(d.baseCenterId)}</select>
    <label>المناطق التي تخدمها (تُستخدم في توزيع الطلبات عليك — طابِق منطقة الاستلام يرفع أولويتك)</label>
    ${state.centers.filter(c=>c.active).map(c=>`<div><b>${esc(c.name)}</b><br>${state.zones.filter(z=>z.active&&z.centerId===c.id).map(z=>`<label style="display:inline-block;margin:2px 8px"><input type="checkbox" name="waZone" value="${z.id}" style="width:auto" ${(d.zonesServed||[]).includes(z.id)?'checked':''}> ${esc(z.name)}</label>`).join('')||'<span class="muted">لا مناطق</span>'}</div>`).join('')}
    ${geoOn()?`<label>الأحياء / التجمعات السكنية التي تخدمها — من التقسيم الإداري الرسمي (اختيار حي الاستلام يرفع أولويتك في توزيع طلبه، مثل المناطق أعلاه)</label>
    ${window.BARQ_GEO.governorates.map(g=>`<details><summary><b>${esc(g.name)}</b></summary>${g.liwas.map(l=>`<details style="margin-inline-start:12px"><summary>${esc(l.name)}</summary>${l.areas.map(a=>`<div style="margin:4px 0"><b>${esc(a.name)}</b><br>${a.localities.map(loc=>{ const key=geoPathKey(g.name,l.name,a.name,loc); return `<label style="display:inline-block;margin:2px 8px"><input type="checkbox" name="waLoc" value="${esc(key)}" style="width:auto" ${(d.localitiesServed||[]).includes(key)?'checked':''}> ${esc(loc)}</label>`; }).join('')}</div>`).join('')}</details>`).join('')}</details>`).join('')}`:''}
    <label>أكبر حجم أمانة تقبله (المهام الأكبر من حدّك لا تظهر لك ولا يمكنك تولّيها)</label>
    <select name="maxParcelSize">${PARCEL_SIZE_ORDER.map(s=>`<option value="${s}" ${(d.maxParcelSize||'large')===s?'selected':''}>${PARCEL_SIZE_AR[s]}</option>`).join('')}</select>
    <label>أكبر وزن أمانة تقبله (كغ) — فارغ = بلا حدّ وزن</label>
    <input name="maxParcelWeight" type="number" step="0.5" min="0" value="${d.maxParcelWeightKg||''}" placeholder="مثال: 10">
    <p><button class="btn-sm btn">حفظ مناطق عملي</button></p></form>
    <p class="row">نقل الأمانات: <span class="badge ${d.acceptsParcels!==false?'ok':'bad'}">${d.acceptsParcels!==false?'أقبل نقل الأمانات ✔':'لا أقبل الأمانات'}</span>
    <button class="btn-sm btn-ghost" data-act="toggleParcels">${d.acceptsParcels!==false?'إيقاف استقبال الأمانات':'تفعيل استقبال الأمانات'}</button>
    <span class="muted">عند الإيقاف تختفي مهام الأمانات من قوائمك ولا يمكنك تولّي مهام جديدة (الحجوزات لا تتأثر).</span></p>
    <p class="muted">وجهاتك المتاحة: تختارها لكل رحلة تنشرها بنفسك من نموذج «نشر رحلة جديدة» في تبويب «رحلاتي» (من ← إلى)، وتظهر للركاب في «الرحلات المنشورة».</p></div>`;
  }

  /* Driver trips (v24): tab 'mytrips', the «رحلاتي» bar tab — the publish
     form + his published trips (verbatim from the old console) plus the
     bookings he took on, rendered with the same incoming-row renderer. */
  /* v43 (Stage 11, ج1 — IMG_0651/0652): the driver's next-trip card —
     his nearest upcoming published trip with its status badge,
     departure, route, the booked-seats fraction, the passenger list
     with each passenger's pickup point (masked «راكب برق» while a
     booking still awaits his approval — the Stage 9 rule), and the
     trip actions: route view, «بدء الرحلة» (the s5 start press) and
     the problem report (ج3). Seat verification stays in its own
     section of the trips view, untouched. */
  function driverNextTripCardHtml(u){
    const nd = new Date();
    const todayStr = nd.getFullYear() + '-' + String(nd.getMonth() + 1).padStart(2, '0') + '-' + String(nd.getDate()).padStart(2, '0');
    const t = state.trips.filter(x => x.driverId === u.id && ['open', 'full'].includes(x.status) && String(x.datetime).slice(0, 10) >= todayStr)
      .sort((a, b) => String(a.datetime).localeCompare(String(b.datetime)))[0];
    if (!t) return '';
    const live = state.bookings.filter(b => b.tripId === t.id && ['accepted', 'boarded', 'awaiting_driver'].includes(b.status));
    const started = !!t.startedAt;
    const rows = live.length ? live.map(b => `<tr><td>${b.status === 'awaiting_driver' ? 'راكب برق' : esc(b.passengerName || userName(b.passengerId))}</td><td>${pickupLabel(b)}</td><td>${seatNumbersLabel(b) || b.seats}</td><td>${statusTracksHtml(b)}</td></tr>`).join('')
      : '<tr><td colspan="4" class="muted">لا حجوزات بعد — الرحلة منشورة وبانتظار الركاب.</td></tr>';
    const firstLive = live.find(b => b.status === 'accepted' || b.status === 'boarded');
    const issueOpen = ui.tripIssueFor === t.id;
    return `<section class="card">
      <h3> رحلتي القادمة <span class="badge ${started ? 'ok' : t.status === 'full' ? 'warn' : 'info'}">${started ? 'انطلقت' : statusAr(t.status)}</span></h3>
      <p style="margin:6px 0"><b>${esc(centerName(t.fromId))}</b> ← <b>${esc(centerName(t.toId))}</b> ·  الانطلاق: ${fmtDT(t.datetime)}<br>
      <span class="muted">المقاعد المحجوزة:</span> <b>${t.bookedSeats || 0}/${t.vehicleCapacity}</b>${tripWaitlistCount(t.id) ? `<br><span class="muted"> في قائمة الانتظار:</span> <b>${tripWaitlistCount(t.id)}</b> بانتظار توفر مقعد` : ''}</p>
      <div class="tbl-wrap"><table><tr><th>الراكب</th><th>نقطة الصعود</th><th>مقاعد</th><th>الحالة</th></tr>${rows}</table></div>
      <p class="row" style="margin:10px 0 0">
        <button class="btn-ghost" onclick="A.openTripDetails('${t.id}')">تفاصيل الرحلة</button>
        ${firstLive ? `<button class="btn-ghost" onclick="A.openTrack('${firstLive.id}')"> عرض مسار الرحلة</button>` : ''}
        ${started ? '<span class="badge ok">بدأت الرحلة ✔</span>' : `<button class="btn-ok" onclick="A.startTrip('${t.id}')"> بدء الرحلة</button>`}
        ${issueOpen ? '' : `<button class="btn-ghost" onclick="A.tripIssueArm('${t.id}')"> الإبلاغ عن مشكلة</button>`}
      </p>
      ${issueOpen ? `<div class="card" style="margin-top:10px"><b>الإبلاغ عن مشكلة في هذه الرحلة</b>
        <label>نوع المشكلة<select id="ti-kind-${t.id}"><option value="delay">تأخر الرحلة</option><option value="breakdown">تعطل المركبة</option></select></label>
        <label>تفاصيل (اختياري — تصل الإدارة وركاب الرحلة)<input id="ti-note-${t.id}" maxlength="500" placeholder="مثال: تأخير متوقع ٢٠ دقيقة"></label>
        <p class="row"><button class="btn-bad" onclick="A.reportTripIssue('${t.id}')">إرسال البلاغ</button><button class="btn-ghost" onclick="A.tripIssueArm(null)">إلغاء</button></p></div>` : ''}
    </section>`;
  }
  function driverTripsView(u){
    const d=u.driver;
    const myTrips = state.trips.filter(t=>t.driverId===u.id);
    const myBookings = state.bookings.filter(b=>b.driverId===u.id && ['assigned','accepted','completed'].includes(b.status))
      .sort((a,b)=>String(b.datetime).localeCompare(String(a.datetime)));
    return `${driverNextTripCardHtml(u)}
    <div class="card">${viewHeadHtml('نشر رحلة جديدة')}<form onsubmit="A.publishTrip(event)"><div class="grid g2">
    <div><label>من</label><select name="fromId">${centerOptions(d.baseCenterId)}</select></div>
    <div><label>إلى</label><select name="toId">${centerOptions('amman')}</select></div>
    <div><label>التاريخ والوقت</label><input name="datetime" type="datetime-local" required></div>
    <div><label>المقاعد المتاحة (≤ سعة المركبة ${Math.min(seatCap(),d.vehicle.capacity)})</label><input name="seats" type="number" min="1" max="${Math.min(seatCap(),d.vehicle.capacity)}" value="${Math.min(seatCap(),d.vehicle.capacity)}"></div>
    <div><label>عدد الأمانات التي أستقبلها على هذه الرحلة (٠–٤)</label><select name="parcelLimit">${[0,1,2,3,4].map(n=>`<option value="${n}" ${n===(d.acceptsParcels!==false?4:0)?'selected':''}>${n}</option>`).join('')}</select><label><input type="checkbox" name="acceptsParcels" style="width:auto" ${d.acceptsParcels!==false?'checked':''}> أقبل الأمانات على هذه الرحلة</label><span class="muted">يأتي افتراضياً من إعداد «أقبل نقل الأمانات» في إعدادات عملك، ويمكنك تغييره لهذه الرحلة فقط — تظهر شارة «يقبل أمانات» على بطاقة الرحلة.</span></div>
    </div><details><summary>خيارات إضافية: محطات توقف</summary><div class="grid g2"><div><label>محطة توقف ١ (اختياري)</label><select name="stop1"><option value="">— بدون توقف —</option>${centerOptions('')}</select></div>
    <div><label>محطة توقف ٢ (اختياري)</label><select name="stop2"><option value="">— بدون توقف —</option>${centerOptions('')}</select></div>
    <div><label>محطة توقف ٣ (اختياري)</label><select name="stop3"><option value="">— بدون توقف —</option>${centerOptions('')}</select><span class="muted">محطات تمر بها الرحلة بالترتيب بين الانطلاق والوجهة — يستطيع الراكب الصعود/النزول عندها، ويُحجز مقعده على مقطعه فقط.</span></div>
    <div><label>محطة حي/تجمع سكني (اختياري)</label><select name="stopLoc"><option value="">— بدون محطة حي —</option>${geoOn() ? (window.BARQ_GEO.flat || []).map((it, i) => `<option value="${i}">${esc(it.locality)} — ${esc(it.area)} (${esc(it.gov)})</option>`).join('') : ''}</select><span class="muted">محطة عند حي بعينه: تظهر للراكب باسم الحي، وتُسعَّر بأجرة أقرب مركز إليه — تُضاف بعد محطات المراكز في ترتيب المسار. لا يمكن أن يكون أقرب مركز للحي هو نقطة الانطلاق أو الوجهة نفسها.</span></div></div>
    </div></details><p><button class="btn">نشر الرحلة</button></p></form>
    <h3>رحلاتي</h3>${myTrips.length?`<div class="tbl-wrap"><table><tr><th>المسار</th><th>الموعد</th><th>محجوز/متاح</th><th>الحالة</th></tr>${myTrips.map(t=>`<tr><td>${esc(centerName(t.fromId))} ← ${esc(centerName(t.toId))}</td><td>${fmtDT(t.datetime)}</td><td>${t.bookedSeats} / ${t.availableSeats}</td><td>${statusAr(t.status)}${t.acceptsParcels?'<br><span class="badge ok"> يقبل أمانات</span>':''}</td></tr>`).join('')}</table></div>`:'<p class="muted">لا رحلات بعد</p>'}</div>
    <div class="card"><h2>حجوزاتي كسائق (طلبات تولّيتها)</h2>
    ${myBookings.length?`<div class="tbl-wrap"><table class="req-cards"><tr><th>المسار</th><th>الراكب</th><th>الاستلام الدقيق</th><th>الموعد</th><th>مقاعد</th><th>الأجرة</th><th>إجراء</th></tr>
    ${myBookings.map(b=>driverIncomingRow(b, u)).join('')}</table></div>`:'<p class="muted">لا حجوزات تولّيتها بعد — الطلبات التي تقبلها تظهر هنا وفي رئيسية السائق</p>'}</div>
    <div class="card"><h2>رحلاتي المكتملة</h2>${myBookings.filter(b=>b.status==='completed').length?myBookings.filter(b=>b.status==='completed').map(b=>`<div class="bk-card"><span class="badge ok">✓ مكتملة</span> ${esc(centerName(b.fromId))} ← ${esc(centerName(b.toId))} — ${fmtDT(b.datetime)}<br><span class="muted">قبضت: ${b.price_snapshot?b.price_snapshot.total:0} د.أ — عمولة المنصة: ${b.isPrivate?0:((b.seats||1)*S().commissionPerPassenger).toFixed(2)} د.أ — صافيك: ${b.price_snapshot?(b.price_snapshot.total-(b.isPrivate?0:(b.seats||1)*S().commissionPerPassenger)).toFixed(2):0} د.أ — الراكب: ${esc(b.passengerName||'')} ${b.status==='completed'?'— صعد':'— لم يصعد'}</span><p class="row"><button class="btn-sm btn-ghost" onclick="A.setTab('mytrips')">التفاصيل</button>${b.tripId?`<button class="btn-sm btn-accent" onclick="A.republishTrip('${b.tripId}')">انشر مثلها</button>`:''}</p></div>`).join(''):'<p class="muted">لا رحلات مكتملة بعد</p>'}</div>
    ${ticketVerifyCardHtml(u)}
    ${driverTripParcelsHtml(u)}`;
  }

  /* Parcels on MY published trips (v27 restoration, spec item 3): for each of
     the driver's OPEN trips that accept parcels, the claimable parcels running
     on that trip's exact route (same direction) are listed under the trip so
     he can take them for the run he is already making. Parcels carry no
     tripId in the data model — the trip↔parcel link was always route-based,
     gated by the trip's per-trip acceptsParcels flag. */
  function driverTripParcelsHtml(u){
    if (!u.driver || u.driver.verification!=='approved' || u.driver.acceptsParcels===false) return '';
    const openTrips = (state.trips||[]).filter(t=>t.driverId===u.id && t.status==='open' && t.acceptsParcels);
    if (!openTrips.length) return '';
    const blocks = openTrips.map(t=>{
      const ps = claimableParcels(u).filter(p=>p.fromId===t.fromId && p.toId===t.toId);
      return ps.length?`<h3> ${esc(centerName(t.fromId))} ← ${esc(centerName(t.toId))} — ${fmtDT(t.datetime)}</h3>${ps.map(p=>parcelTaskCardHtml(p, u)).join('')}`:'';
    }).join('');
    return blocks?`<div class="card"><h2> أمانات على رحلاتك المنشورة</h2>
    <p class="muted">أمانات متاحة على مسارات رحلاتك المنشورة التي تقبل الأمانات — تولَّها لتنقلها مع رحلتك.</p>
    ${blocks}</div>`:'';
  }

  function supportView(u){
    const mine=state.complaints.filter(c=>c.userId===u.id);
    return `<div class="card"><h2>الدعم والشكاوى</h2><form onsubmit="A.submitComplaint(event)"><label>نص الشكوى / طلب الدعم</label>
    <textarea name="text" required rows="3"></textarea><p><button class="btn">إرسال</button></p></form>
    ${mine.map(c=>`<p><span class="badge ${c.status==='resolved'?'ok':'warn'}">${c.status==='resolved'?'تم الحل':'مفتوحة'}</span> ${esc(c.text)} <span class="muted">${esc(c.at)}</span></p>`).join('')}</div>
    ${faqCard()}`;
  }
  /* v41 (Stage 9, PRD §11.8): the help FAQ — content is the
     admin-editable settings.faq_items (public_config), seeded with
     the PRD §11.8 defaults; an empty/absent list falls back to the
     same built-in defaults so the help page is never blank. */
  function faqItems(){
    const fromSettings = S().faqItems;
    if (Array.isArray(fromSettings) && fromSettings.length) return fromSettings;
    return [
      { q:'كيف أحجز رحلة؟', a:'من «الرحلات المنشورة» اختر الرحلة المناسبة وعدد المقاعد ثم أكّد الحجز — السعر ثابت ومعلن قبل التأكيد.' },
      { q:'كيف ألغي حجزي؟', a:'من «حجوزاتي» اختر الحجز ثم «إلغاء الحجز» — يعود المقعد متاحاً فوراً.' },
      { q:'كيف أدفع؟', a:'تدفع للسائق مباشرة: نقداً، أو CliQ إلى اسم CliQ الخاص بالسائق الذي يظهر لك بعد إسناد رحلتك — برق لا يستلم أموال الركاب.' },
      { q:'كيف أرسل أمانة (طرداً)؟', a:'من تبويب «الأمانات» أنشئ طلب الإرسال؛ تستلم رمزي استلام وتسليم — لا يُسلَّم الطرد إلا برمز التسليم.' },
      { q:'كيف أصبح سائقاً في برق؟', a:'قدّم طلب الانضمام من حسابك وارفع وثائقك؛ بعد اعتماد الإدارة وتفعيل اشتراكك الشهري تستقبل الحجوزات.' }
    ];
  }
  function faqCard(){
    return `<div class="card"><h3> الأسئلة الشائعة</h3>
    ${faqItems().map(f=>`<p><b>${esc(f.q)}</b><br><span class="muted">${esc(f.a)}</span></p>`).join('')}</div>`;
  }
  /* v41 (Stage 9, PRD §11.1): the new-user intro — 3 slides from the
     admin-editable settings.onboarding_slides (seeded identity-neutral:
     NO tagline/branding, the identity is ON HOLD). An empty list falls
     back to the same built-in defaults. */
  function onboardingSlides(){
    const fromSettings = S().onboardingSlides;
    if (Array.isArray(fromSettings) && fromSettings.length) return fromSettings;
    return [
      { title:'رحلات مجدولة بسعر ثابت', text:'تصفّح الرحلات المنشورة بين المحافظات، شاهد المقاعد المتاحة، واحجز بسعر ثابت معلن قبل التأكيد — بلا مفاوضة وبلا مفاجآت.' },
      { title:'أمانات بأمان', text:'أرسل الطرود بين المدن برمزي استلام وتسليم — لا يُسلَّم الطرد إلا لمن يملك رمز التسليم.' },
      { title:'ادفع للسائق مباشرة', text:'الدفع نقداً أو CliQ إلى السائق نفسه بعد إسناد رحلتك — برق لا يستلم أموال الركاب أبداً.' }
    ];
  }
  function onboardingCard(u){
    const slides = onboardingSlides();
    const i = Math.min(ui.obSlide || 0, slides.length - 1);
    const s = slides[i];
    const last = i >= slides.length - 1;
    return `<div class="card" id="onboarding"><h3>${esc(s.title)}</h3><p>${esc(s.text)}</p>
    <p class="muted">شريحة ${i + 1} من ${slides.length}</p>
    <p class="row">${last ? `<button class="btn-accent" data-act="obDone">ابدأ الاستخدام</button>` : `<button class="btn-accent" data-act="obNext">التالي</button>`}
    <button class="btn-ghost" data-act="obDone">تخطي</button></p></div>`;
  }

  /* ---------- Privacy + Terms (v37, Stage 5 — DRAFTS for the owner) ----------
     Both pages are written ONLY from what the app ACTUALLY does today
     (phones visible to the trip's parties, CliQ aliases, documents in a
     private bucket, the money flows, the audit log) plus the audit §13
     open questions. Anything the owner has NOT decided is a plainly
     marked placeholder block («بانتظار قرار المالك — مسودة»), NEVER
     stated as fact. Neither page claims any licensing or registration
     status. The owner reviews and decides every placeholder before
     these pages become the app's settled position. */
  function legalDraftBanner(){
    return `<div class="notice warn"><b>مسودة للمراجعة:</b> هذه الصفحة مسودة بانتظار قرارات المالك — ليست نصاً قانونياً نهائياً، ولا تعني أي وضع ترخيص أو تسجيل لبرق.</div>`;
  }
  function legalPlaceholder(text){
    return `<div class="notice warn"><b>بانتظار قرار المالك — مسودة:</b> ${text}</div>`;
  }
  function privacyView(){
    return `<div class="card"><h2> سياسة الخصوصية</h2>
    ${legalDraftBanner()}
    <h3>١. ما البيانات التي نجمعها ولماذا</h3>
    <p>نطلب منك عند التسجيل: الاسم الكامل، رقم الهاتف، والبريد الإلكتروني — الهاتف هو معرّف حسابك لتسجيل الدخول. تاريخ الميلاد والجنس والصورة الشخصية اختيارية وتُعدَّل من «المعلومات الشخصية». إن تقدمت كسائق نطلب أيضاً: صورة الهوية ورخصة القيادة وصورة المركبة وبياناتها، ومركز عملك الأساسي والمناطق التي تخدمها وحدود الأمانات التي تقبلها.</p>
    <p>عند استخدام الخدمة نحفظ: تفاصيل حجوزاتك وأماناتك (المسار، المحافظة/اللواء/المنطقة/الحي، العنوان الذي كتبته، اسم المستلم ورقمه للأمانات)، ونقاط الولاء، وإشعاراتك داخل التطبيق، ومراجع تحويلات CliQ التي يعلنها السائقون (رقم العملية فقط). موقعك الحي يُشارك فقط عندما يفعّل السائق مشاركته بنفسه أثناء رحلة نشطة، ويتوقف بإيقافه لها.</p>
    <h3>٢. من يرى بياناتك</h3>
    <p>رقم هاتفك يظهر للطرف الآخر في حجزك أو أمانتك فقط: الراكب يرى هاتف سائقه، والسائق يرى هاتف راكبه، والسائق الذي يتولّى أمانتك يرى هاتفك وهاتف المستلم — ولا يظهر رقمك في لوحة الرحلات المنشورة، التي تعرض اسم السائق وتقييمه ومركبته فقط، بلا هاتف أو بريد أو اسم CliQ. الإدارة وفريق الدعم يرون بيانات الحسابات لأغراض الاعتماد والدعم وحل الشكاوى فقط.</p>
    <p>الدفع: اسم CliQ الخاص بالسائق يظهر للراكب بعد إسناد الحجز إليه ليدفع له مباشرة؛ وأسماء CliQ الخاصة بالمنصة تظهر للسائقين فقط في شاشة «مستحقاتي» وللإدارة، ولا تظهر للركاب. المنصة لا تحتفظ بأموال العملاء ولا تدير محفظة.</p>
    <h3>٣. أين تُحفظ بياناتك</h3>
    <p>تُحفظ البيانات في قاعدة بيانات التطبيق (Supabase) مع نسخة محلية على جهازك للمزامنة والعمل دون اتصال. وثائق السائق وصوره تُحفظ في تخزين خاص (روابط موقعة مؤقتة) ولا تُعرض إلا للإدارة — ولا تُحفظ كصور مضمّنة في بيانات التطبيق. الخرائط تُحمَّل من Google (بلاطات الخريطة وخدمة قياس المسافات عند توفرها).</p>
    <h3>٤. سجل العمليات</h3>
    <p>كل عملية مالية أو إدارية (حجز، إكمال، دفع، اعتماد، إيقاف، حل شكوى…) تُسجَّل في سجل تدقيق مع اسم الفاعل ووقتها، ولا يمكن تعديل السجل أو حذفه — ويراه المدير فقط.</p>
    <h3>٥. ما تتحكم فيه</h3>
    <p>تعدّل اسمك وبريدك وهاتفك وتاريخ ميلادك وجنسك وصورتك من «المعلومات الشخصية»، وتوقف مشاركة موقعك الحي في أي وقت، وتوقف استقبال الأمانات من «إعدادات عملي» إن كنت سائقاً. التحليلات الظاهرة للإدارة تُحسب داخل التطبيق من بياناته نفسها، ولا تُرسل بياناتك إلى جهات تحليلات خارجية.</p>
    <h3>٦. أمور لم تُحسم بعد</h3>
    ${legalPlaceholder('مدة الاحتفاظ ببياناتك بعد حذف الحساب أو انتهاء العلاقة، وحقوق الحذف والتصحيح والاطلاع بموجب قانون حماية البيانات الشخصية الأردني، وآلية تقديم طلب حذف أو تصحيح — لم يحددها المالك بعد.')}
    ${legalPlaceholder('مشاركة البيانات مع أي جهة خارج مزودي الخدمة التقنية (الاستضافة والخرائط) — لا مشاركة حالياً خارجهم، وأي مشاركة مستقبلية تحتاج قراراً صريحاً من المالك.')}
    ${legalPlaceholder('الحد الأدنى لعمر مستخدم الخدمة — لم يحدده المالك بعد.')}
    ${legalPlaceholder('موافقات التتبع: هل يتطلب تشغيل GPS وتتبع السائقين موافقات أو إفصاحات خاصة تتجاوز الموافقة داخل التطبيق — سؤال مفتوح من التدقيق (§13 بند 15).')}
    </div>`;
  }
  function termsView(){
    return `<div class="card"><h2> الشروط والأحكام</h2>
    ${legalDraftBanner()}
    <h3>١. ما خدمة برق</h3>
    <p>برق تطبيق يربط بين الركاب والسائقين لنقل الركاب والأمانات بين محافظات الأردن (المفرق، عمّان، الزرقاء، إربد، الرمثا، جرش، عجلون). الراكب يحجز مقعداً في رحلة منشورة أو يطلب رحلة، والسائق ينشر رحلاته ويقبل الطلبات ويتولّى الأمانات المعلنة.</p>
    ${legalPlaceholder('الطبيعة القانونية للعلاقة: هل برق وسيط حجز فقط أم ناقل، وما مسؤوليتها القانونية عن أفعال السائقين (حوادث، فقدان أمانات) — لم يقررها المالك بعد، وهي من أسئلة التدقيق (§13 بنود 1–3).')}
    <h3>٢. الأسعار والدفع</h3>
    <p>الأجرة الأساسية 5 د.أ للمقعد، ويُضاف رسم مسافة حسب بُعد نقطة الاستلام/التسليم عن المركز: حتى 7 كم بلا إضافة، حتى 15 كم +1 د.أ، حتى 30 كم +2 د.أ، وفوق 30 كم يكون السعر عرض سعر مخصصاً يوافق عليه المدير قبل تأكيد الحجز. أجرة الأمانة = أجرة المسار × معامل الحجم + رسم الوزن. عمولة المنصة 0.50 د.أ عن كل مقعد مكتمل وكل أمانة مسلّمة — أما الحجز الخاص (السيارة كاملة) فبدون عمولة، واشتراك السائق الشهري 10 د.أ.</p>
    <p>الراكب يدفع أجرته للسائق مباشرة — نقداً، أو عبر CliQ إلى اسم CliQ الخاص بالسائق نفسه الذي يظهر له بعد الإسناد — ويؤكد السائق استلامه بـ«موافق — استلمت الدفع». لا تُحتسب الأجرة مُسوّاة إلا بعد موافقة السائق، مهما أكّد الراكب الدفع من جهته. مستحقات المنصة (العمولات والاشتراكات) يحوّلها السائق إلى إدارة برق عبر CliQ، وتؤكد الإدارة استلامها؛ ولا يوجد تكامل CliQ تلقائي ولا محفظة منصة.</p>
    <h3>٣. الحجز والإلغاء والتقييم</h3>
    <p>يمكن إلغاء الحجز من الحالات الحية فقط (بانتظار التوزيع، بانتظار التسعيرة، مُسند، مقبول) — ويُعاد المقعد إلى الرحلة المنشورة فور الإلغاء. بعد إكمال الرحلة يقيّم الراكب سائقه مرة واحدة من 1 إلى 5. نقاط الولاء: +10 نقاط ترحيبية عند التسجيل و+1 عن كل رحلة مكتملة؛ واستبدال النقاط برحلة مجانية فكرة مستقبلية غير مفعّلة حالياً.</p>
    ${legalPlaceholder('سياسة الاسترداد والتعويض عند الإلغاء أو عدم الحضور، وأي رسوم إلغاء — لم يقررها المالك بعد (التدقيق F8/G-07). حالياً: الإلغاء لا ينشئ أي دفعة ولا يسترد أي مبلغ تلقائياً.')}
    <h3>٤. الأمانات</h3>
    <p>للأمانة رمزان منفصلان من 4 أرقام: رمز استلام ورمز تسليم، يصلان إلى المُرسل فقط، ولكل رمز 5 محاولات تحقق. السائق يتولّى الأمانات المعلنة ضمن مناطق عمله وحدوده، ويمكنه أو للإدارة رفض أمانة مشبوهة مع ذكر السبب إلزاماً، ويُشعر المُرسل بالسبب.</p>
    ${legalPlaceholder('المواد المحظور نقلها، ومسؤولية المحتوى المجهول، وواجب المنصة في الفحص أو الإقرار — لم يقررها المالك بعد (التدقيق §13 بند 13).')}
    <h3>٥. السائقون</h3>
    <p>العمل كسائق يتطلب اعتماد الإدارة بعد تقديم الوثائق، واشتراكاً شهرياً فعّالاً. الشهر المجاني لا يُمنح تلقائياً عند الاعتماد — يمنحه المدير صراحة فقط. الإنذارات لا توقف أي حساب تلقائياً مهما بلغ عددها؛ قرار الإيقاف أو إعادة التفعيل للمدير وحده. عند حذف حساب تبقى سجلاته التاريخية (رحلات/حجوزات/أمانات/عمولات) منسوبة لاسمه.</p>
    ${legalPlaceholder('تصنيف علاقة السائق (مستقل أم عامل) وآثارها على الضمان الاجتماعي والمسؤولية — لم يقررها المالك بعد (التدقيق §13 بند 9).')}
    <h3>٦. السلامة</h3>
    <p>في الحجز النشط يظهر للراكب والسائق زر طوارئ (اتصال 911) وزر بلاغ طوارئ داخل التطبيق يُشعر الإدارة فوراً. مشاركة الموقع الحي أثناء الرحلة اختيارية ويفعّلها السائق بنفسه.</p>
    <h3>٧. أمور لم تُحسم بعد</h3>
    ${legalPlaceholder('الترخيص: ما الترخيص المطلوب من هيئة تنظيم النقل البري لتشغيل منصة حجز، وهل تستطيع سيارات خاصة بملكية فردية نقل ركاب بأجر، والشكل القانوني للشركة والتزامات ضريبة الدخل/المبيعات والفوترة الإلكترونية (JoFotara) — كلها أسئلة مفتوحة (التدقيق §13 بنود 1–2، 4).')}
    ${legalPlaceholder('تدفقات CliQ: هل يثير قبض العمولات والاشتراكات عبر أسماء مستعارة شخصية أسئلة ترخيص نشاط مالي لدى البنك المركزي، ومتى يلزم حساب تجاري أو بوابة دفع مرخصة (التدقيق §13 بند 5).')}
    ${legalPlaceholder('التأمين: ما التغطيات الإلزامية (مسؤولية ركاب، بضائع) وعلى من تقع — لم يقررها المالك بعد (التدقيق §13 بند 8).')}
    ${legalPlaceholder('حماية المستهلك: التزامات الاسترداد والتعويض والإفصاح السعري المسبق للخدمات المحجوزة إلكترونياً (التدقيق §13 بند 6).')}
    ${legalPlaceholder('العلامة التجارية: اسم «BARQ/برق» ونطاق barq.jo محجوز لشركة أخرى — مخاطر التعدي وخيارات الاسم/النطاق (التدقيق §13 بند 10).')}
    ${legalPlaceholder('الاحتفاظ بالسجلات المالية ومدده لأغراض ضريبية/رقابية (التدقيق §13 بند 14)، وصحة العقود الإلكترونية وإثباتها (بند 12)، وآلية قبول هذه الشروط بشكل ملزم داخل التطبيق (بند 11).')}
    <p class="muted">هذه الصفحة مسودة أُعدّت من سلوك التطبيق الفعلي وأسئلة التدقيق المفتوحة (§13) — لا تُقرأ استشارة قانونية ولا موقفاً نهائياً للشركة.</p>
    </div>`;
  }

  /* ================= ADMIN ================= */
  /* v49 (Stage 17): the admin shell is the owner's dashboard mockup
     (design/dashboard-mockup.html) — sticky header, side drawer with the
     16 sections in 4 groups, mobile bottom bar — wrapped around the SAME
     section bodies and the SAME A.setAdminTab navigation (tab ids and
     history keys unchanged). The sprite below is the mockup's SVG symbol
     set, paths verbatim. */
  const BQ_SPRITE = "<svg width=\"0\" height=\"0\" style=\"position:absolute\" aria-hidden=\"true\">\n  <defs>\n    <symbol id=\"i-bolt\" viewBox=\"0 0 24 24\"><path d=\"M13 2 4 14h7l-1 8 9-12h-7z\"/></symbol>\n    <symbol id=\"i-menu\" viewBox=\"0 0 24 24\"><path d=\"M4 7h16M4 12h16M4 17h16\"/></symbol>\n    <symbol id=\"i-close\" viewBox=\"0 0 24 24\"><path d=\"m6 6 12 12M18 6 6 18\"/></symbol>\n    <symbol id=\"i-logout\" viewBox=\"0 0 24 24\"><path d=\"M10 4H5v16h5M15 8l4 4-4 4M19 12H9\"/></symbol>\n    <symbol id=\"i-chart\" viewBox=\"0 0 24 24\"><path d=\"M4 20v-9M10 20V4M16 20v-6M2 20h20\"/></symbol>\n    <symbol id=\"i-ticket\" viewBox=\"0 0 24 24\"><rect x=\"3\" y=\"6\" width=\"18\" height=\"12\" rx=\"2\"/><path d=\"M9 6v12\"/></symbol>\n    <symbol id=\"i-bus\" viewBox=\"0 0 24 24\"><rect x=\"4\" y=\"4\" width=\"16\" height=\"13\" rx=\"2\"/><path d=\"M4 11h16\"/><circle cx=\"8\" cy=\"19.5\" r=\"1\"/><circle cx=\"16\" cy=\"19.5\" r=\"1\"/></symbol>\n    <symbol id=\"i-box\" viewBox=\"0 0 24 24\"><path d=\"m12 3 8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9\"/></symbol>\n    <symbol id=\"i-map\" viewBox=\"0 0 24 24\"><path d=\"m9 4-6 2v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14\"/></symbol>\n    <symbol id=\"i-tag\" viewBox=\"0 0 24 24\"><path d=\"M5 19 19 5\"/><circle cx=\"7\" cy=\"7\" r=\"2\"/><circle cx=\"17\" cy=\"17\" r=\"2\"/></symbol>\n    <symbol id=\"i-receipt\" viewBox=\"0 0 24 24\"><path d=\"M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6\"/></symbol>\n    <symbol id=\"i-cal\" viewBox=\"0 0 24 24\"><rect x=\"3\" y=\"5\" width=\"18\" height=\"16\" rx=\"2\"/><path d=\"M3 10h18M8 3v4M16 3v4\"/></symbol>\n    <symbol id=\"i-card\" viewBox=\"0 0 24 24\"><rect x=\"2\" y=\"5\" width=\"20\" height=\"14\" rx=\"2\"/><path d=\"M2 10h20M6 15h4\"/></symbol>\n    <symbol id=\"i-wallet\" viewBox=\"0 0 24 24\"><rect x=\"3\" y=\"6\" width=\"18\" height=\"13\" rx=\"2\"/><path d=\"M3 10h18\"/><circle cx=\"16\" cy=\"14.5\" r=\"1\"/></symbol>\n    <symbol id=\"i-users\" viewBox=\"0 0 24 24\"><circle cx=\"9\" cy=\"8\" r=\"3.2\"/><path d=\"M3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5M16 5.2a3 3 0 0 1 0 5.6M18 14.8c1.8.7 3 2.4 3 5.2\"/></symbol>\n    <symbol id=\"i-check\" viewBox=\"0 0 24 24\"><circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"m8 12.5 2.7 2.7L16 9.5\"/></symbol>\n    <symbol id=\"i-buoy\" viewBox=\"0 0 24 24\"><circle cx=\"12\" cy=\"12\" r=\"9\"/><circle cx=\"12\" cy=\"12\" r=\"3.5\"/><path d=\"m5.6 5.6 3.9 3.9M14.5 14.5l3.9 3.9M18.4 5.6l-3.9 3.9M9.5 14.5l-3.9 3.9\"/></symbol>\n    <symbol id=\"i-trend\" viewBox=\"0 0 24 24\"><path d=\"m3 17 6-6 4 4 8-8M15 7h6v6\"/></symbol>\n    <symbol id=\"i-spark\" viewBox=\"0 0 24 24\"><path d=\"m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z\"/></symbol>\n    <symbol id=\"i-list\" viewBox=\"0 0 24 24\"><path d=\"M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01\"/></symbol>\n    <symbol id=\"i-bell\" viewBox=\"0 0 24 24\"><path d=\"M6 16v-5.5C6 7 8.6 4.5 12 4.5s6 2.5 6 6V16l1.5 3h-15z\"/><path d=\"M10.2 21a2 2 0 0 0 3.6 0\"/></symbol>\n    <symbol id=\"i-search\" viewBox=\"0 0 24 24\"><circle cx=\"11\" cy=\"11\" r=\"6.5\"/><path d=\"m16 16 5 5\"/></symbol>\n  </defs>\n</svg>";
  const ADMIN_GROUPS = [
    ['التحليل', [['dashboard','المؤشرات','i-chart'],['reports','التقارير','i-trend'],['ai','تحليلات ذكية','i-spark'],['audit','سجل العمليات','i-list']]],
    ['العمليات', [['bookings','الحجوزات','i-ticket'],['direct','طلبات مباشرة','i-bolt'],['trips','الرحلات','i-bus'],['livestatus','حالة السائقين','i-users'],['parcels','الأمانات','i-box'],['refsearch','بحث برقم مرجعي','i-search'],['geo','المناطق','i-map']]],
    ['المالية', [['pricing','الأسعار والعمولات','i-tag'],['commissions','سجل العمولات','i-receipt'],['subscriptions','الاشتراكات','i-cal'],['payments','المدفوعات','i-card'],['revenue','تقرير الرحلات والإيرادات','i-wallet'],['accounting','حسابات السائقين','i-wallet'],['expenses','المصروفات','i-receipt']]],
    ['الإدارة', [['users','المستخدمون','i-users'],['drivers','لوحة السائق','i-users'],['approvals','اعتماد السائقين','i-check'],['complaints','الشكاوى','i-buoy']]],
  ];
  const ADMIN_TITLES = {};
  ADMIN_GROUPS.forEach(g => g[1].forEach(x => { ADMIN_TITLES[x[0]] = x[1]; }));
  let dashEscBound = false;
  function adminView(u){
    /* Escape closes the drawer — one guarded, presentation-only listener. */
    if (!dashEscBound){ dashEscBound = true; document.addEventListener('keydown', e => { if (e.key === 'Escape') A.dashMenu(false); }); }
    let body='';
    const t=ui.adminTab;
    if (t==='dashboard') body=adminDashboard();
    else if (t==='approvals') body=adminApprovals();
    else if (t==='users') body=adminUsers();
    else if (t==='bookings') body=adminBookings();
    else if (t==='direct') body=adminDirectRequests();
    else if (t==='trips') body=adminTrips();
    else if (t==='livestatus') body=adminLiveStatus();
    else if (t==='parcels') body=adminParcels();
    else if (t==='refsearch') body=adminRefSearch();
    else if (t==='drivers') body=adminDriverBoard();
    else if (t==='geo') body=adminGeo(u);
    else if (t==='pricing') body=adminPricing(u);
    else if (t==='commissions') body=adminCommissions();
    else if (t==='subscriptions') body=adminSubs();
    else if (t==='payments') body=adminPayments();
    else if (t==='complaints') body=adminComplaints();
    else if (t==='reports') body=adminReports();
    else if (t==='revenue') body=adminRevenue();
    else if (t==='accounting') body=adminAccounting();
    else if (t==='expenses') body=adminExpenses();
    else if (t==='ai') body=adminAI();
    else if (t==='audit') body=adminAudit();
    const title = ADMIN_TITLES[t] || 'المؤشرات';
    const today = new Date().toLocaleDateString('ar-JO-u-nu-latn',{timeZone:'Asia/Amman',weekday:'long',day:'numeric',month:'long',year:'numeric'}); // v63: pinned to Asia/Amman (was the device timezone)
    const initial = esc(String(u.name || '').trim().slice(0, 1) || '؟');
    const cur = id => t===id ? ' aria-current="page"' : '';
    return `<div class="bqdash" id="bqdash">
    ${BQ_SPRITE}
    <header class="top"><div class="wrap">
      <div class="brand"><div class="logo"><img src="assets/logo-symbol.svg" alt="برق"></div><span>برق</span><span class="tag">وجهتك أقرب</span></div>
      <div class="spacer"></div>
      <button class="iconbtn" onclick="A.setAdminTab('complaints')" aria-label="الإشعارات"><svg class="i"><use href="#i-bell"/></svg></button><div class="user"><span class="uname">${esc(u.name)}</span><div class="avatar" aria-hidden="true">${initial}</div></div>
      <button class="iconbtn bq-menu-btn" onclick="A.dashMenu(true)" aria-label="فتح القائمة" aria-expanded="false" aria-controls="bqdrawer"><svg class="i"><use href="#i-menu"/></svg></button>
    </div></header>
    <main class="wrap">
      <div class="pagehead"><h1>${title}</h1><p>${today}</p></div>
      ${body}
    </main>
    <nav class="bnav" aria-label="التنقل السريع"><div class="wrap">
      <button data-target="dashboard" data-act="setAdminTab" data-arg="dashboard"${cur('dashboard')}><svg class="i"><use href="#i-chart"/></svg>الرئيسية</button>
      <button data-target="drivers" data-act="setAdminTab" data-arg="drivers"${cur('drivers')}><svg class="i"><use href="#i-users"/></svg>الكباتن</button>
      <button data-target="commissions" data-act="setAdminTab" data-arg="commissions"${cur('commissions')}><svg class="i"><use href="#i-wallet"/></svg>المالية</button>
      <button class="bq-menu-btn" onclick="A.dashMenu(true)" aria-expanded="false" aria-controls="bqdrawer"><svg class="i"><use href="#i-menu"/></svg>القائمة</button>
    </div></nav>
    <div class="scrim" onclick="A.dashMenu(false)"></div>
    <aside class="drawer" id="bqdrawer" aria-label="القائمة الرئيسية" aria-hidden="true">
      <div class="dhead"><strong>الأقسام</strong><button class="iconbtn bq-close-btn" onclick="A.dashMenu(false)" aria-label="إغلاق القائمة"><svg class="i"><use href="#i-close"/></svg></button></div>
      <div class="dbody">${ADMIN_GROUPS.map(g => `<div class="grp"><h2>${g[0]}</h2>${g[1].map(x => `<button class="item" data-target="${x[0]}" onclick="A.setAdminTab('${x[0]}')"${cur(x[0])}><svg class="i"><use href="#${x[2]}"/></svg>${x[1]}</button>`).join('')}</div>`).join('')}</div>
      <div class="dfoot"><button class="item" data-act="logout"><svg class="i"><use href="#i-logout"/></svg>تسجيل الخروج</button></div>
    </aside>
    </div>`;
  }
  function adminDashboard(){
    const rev = state.payments.filter(p=>!(p.status||'').startsWith('pending')).reduce((a,p)=>a+p.amount,0);
    const comm = state.commissions.reduce((a,c)=>a+c.amount,0);
    const drivers = state.users.filter(x=>x.driver);
    const pendingApprovals = drivers.filter(d=>d.driver.verification==='pending').length;
    const openComplaints = state.complaints.filter(c=>c.status==='open').length;
    const kpi = (icon, chipCls, val, lbl, sub) => `<article class="kpi"><div class="row"><div class="chip${chipCls ? ' ' + chipCls : ''}"><svg class="i"><use href="#${icon}"/></svg></div></div><div class="val">${val}</div><div><div class="lbl">${lbl}</div></div><div class="sub">${sub}</div></article>`;
    const cards = [
      kpi('i-ticket', '', `${state.bookings.length}`, 'الحجوزات', `منها ${state.bookings.filter(b=>b.status==='completed').length} مكتملة`),
      kpi('i-box', '', `${state.parcels.length}`, 'الأمانات', `منها ${state.parcels.filter(p=>p.status==='delivered').length} مسلّمة`),
      kpi('i-check', '', `${drivers.filter(d=>d.driver.verification==='approved').length} / ${drivers.length}`, 'السائقون', 'معتمدون / متقدمون'),
      kpi('i-bus', '', `${state.trips.filter(t=>t.status==='open').length}`, 'رحلات مفتوحة', 'قيد التشغيل الآن'),
      kpi('i-card', 'money', `${rev.toFixed(2)}<small>د.أ</small>`, 'قيمة المدفوعات', 'المسجلة حتى الآن'),
      kpi('i-wallet', 'money', `${comm.toFixed(2)}<small>د.أ</small>`, 'عمولات المنصة', 'المستحقة'),
      kpi('i-buoy', 'alert', `${openComplaints}`, 'شكاوى مفتوحة', 'بانتظار المعالجة'),
      kpi('i-map', '', `${state.zones.filter(z=>z.active).length}`, 'مناطق نشطة', 'مفعّلة للحجز'),
    ].join('');
    const attention = (pendingApprovals === 0 && openComplaints === 0)
      ? `<div class="ok"><div class="chip"><svg class="i"><use href="#i-check"/></svg></div><div><strong>لا يوجد شيء معلّق الآن</strong><p>طلبات اعتماد السائقين والشكاوى المفتوحة تظهر هنا فور وصولها.</p></div></div>`
      : `<div class="quick">${pendingApprovals ? `<button data-target="approvals" data-act="setAdminTab" data-arg="approvals"><svg class="i"><use href="#i-check"/></svg>طلبات اعتماد سائقين بانتظار المراجعة: ${pendingApprovals}</button>` : ''}${openComplaints ? `<button data-target="complaints" data-act="setAdminTab" data-arg="complaints"><svg class="i"><use href="#i-buoy"/></svg>شكاوى مفتوحة بانتظار المعالجة: ${openComplaints}</button>` : ''}</div>`;
    return `<div class="grid cmp-adm-kpis">${cards}</div>
    <div class="panels">
      <div class="panel"><h2>يحتاج إلى إجراء</h2>${attention}</div>
      <div class="panel"><h2>اختصارات</h2><div class="quick">
        <button data-target="approvals" data-act="setAdminTab" data-arg="approvals"><svg class="i"><use href="#i-check"/></svg>اعتماد السائقين</button>
        <button data-target="pricing" data-act="setAdminTab" data-arg="pricing"><svg class="i"><use href="#i-tag"/></svg>الأسعار والعمولات</button>
        <button data-target="complaints" data-act="setAdminTab" data-arg="complaints"><svg class="i"><use href="#i-buoy"/></svg>الشكاوى</button>
        <button data-target="revenue" data-act="setAdminTab" data-arg="revenue"><svg class="i"><use href="#i-wallet"/></svg>تقرير الإيرادات</button>
      </div></div>
    </div>`;
  }

  function adminApprovals(){
    const pend = state.users.filter(x=>x.driver);
    return `<div class="card"><h2>إدارة السائقين والمركبات والوثائق</h2><div class="tbl-wrap"><table><tr><th>السائق</th><th>المركبة</th><th>الوثائق</th><th>المركز</th><th>الحالة</th><th>إجراء</th></tr>
    ${pend.map(x=>`<tr><td>${esc(x.name)}<br><span class="muted">${esc(x.phone)} — ${esc(x.email)}</span><br><span class="muted">CliQ السائق الخاص: ${esc(x.driver.driverCliqAlias||'— لم يدخله بعد')}</span></td>
    <td>${esc(x.driver.vehicle.make)} — ${esc(x.driver.vehicle.plate)} (${x.driver.vehicle.year}) — سعة ${x.driver.vehicle.capacity}</td>
    <td class="muted">وطني: ${esc(x.driver.docs.idNumber)}<br>رخصة: ${esc(x.driver.docs.licenseNo)} تنتهي ${esc(x.driver.docs.licenseExpiry)}<br>ترخيص مركبة حتى ${esc(x.driver.docs.vehicleLicenseExpiry)}${x.driver.photo?`<br>صورة شخصية: ${parcelThumb({photo:x.driver.photo})}`:''}${x.driver.docs.images&&x.driver.docs.images.license?`<br>رخصة القيادة: ${parcelThumb({photo:x.driver.docs.images.license})}`:''}${x.driver.docs.images&&x.driver.docs.images.vehicleLicense?`<br>رخصة المركبة: ${parcelThumb({photo:x.driver.docs.images.vehicleLicense})}`:''}${x.driver.docs.images&&x.driver.docs.images.insurance?`<br>التأمين: ${parcelThumb({photo:x.driver.docs.images.insurance})}`:''}</td>
    <td>${esc(centerName(x.driver.baseCenterId))}</td><td><span class="badge ${x.driver.verification==='approved'?'ok':x.driver.verification==='rejected'?'bad':'warn'}">${verificationAr(x.driver.verification)}</span>${x.driver.verification==='needs_completion'&&x.driver.completionNote?`<br><span class="muted">المطلوب: ${esc(x.driver.completionNote)}</span>`:''}</td>
    <td class="row">${x.driver.verification!=='approved'?`<button class="btn-sm btn-ok" onclick="A.approveDriver('${x.id}',true)">اعتماد</button>`:''}
    ${x.driver.verification==='approved'?`<button class="btn-sm btn" onclick="A.grantFreeMonth('${x.id}')"> منح شهر مجاني</button>`:''}
    ${x.driver.verification!=='needs_completion'?`<button class="btn-sm btn" onclick="A.toggleCompletion('${x.id}')">طلب استكمال وثائق</button>`:''}
    ${x.driver.verification!=='rejected'?`<button class="btn-sm btn-bad" onclick="A.approveDriver('${x.id}',false)">رفض</button>`:''}
    ${ui.completionFor===x.id?`<span class="row"><input id="comp-note-${x.id}" placeholder="ما الذي ينقصه؟ (إلزامي)" size="22"><button class="btn-sm btn-accent" onclick="A.requestCompletion('${x.id}')">إرسال الطلب</button></span>`:''}</td></tr>`).join('')}</table></div></div>`;
  }
  /* v30 fix — the SAME user row renders in BOTH admin tables on one page
     («المستخدمون» and «العملاء»), so the inline warning input MUST carry a
     per-table scoped id: with the v28 bare `warn-<id>` the page held two
     elements with one id, getElementById always returned the FIRST table's
     input, and a reason typed into the «العملاء» copy was never read (the
     form silently stayed open). confirmWarn(id, scope) reads only its own
     table's input, falling back to the other table's copy only when its
     own is absent from the DOM. Suspend/reactivate and delete need no
     scoping: they are state-driven (ui.armed / direct action), never read
     a DOM input, and already worked from both tables. */
  function warnInputId(id, scope){ return 'warn-' + (scope || 'users') + '-' + id; }
  function warnInputEl(id, scope){
    const own = document.getElementById(warnInputId(id, scope));
    if (own) return own;
    return document.getElementById(warnInputId(id, scope === 'clients' ? 'users' : 'clients'));
  }
  /* One user row for the admin user-management tables (v28): warnings count
     with numbered إنذار badges, the 3-warnings highlight («وصل للحد —
     بانتظار قرارك» — a HIGHLIGHT ONLY, never an automatic suspension), and
     the four actions: إضافة إنذار (inline reason dialog) / إيقاف الحساب /
     إعادة تفعيل / حذف الحساب (inline two-step). Admin accounts and the
     viewer's own account are protected from every action. */
  function adminUserRow(x, viewer, scope){
    const warns = Array.isArray(x.warnings) ? x.warnings : [];
    const canAct = viewer.role==='admin' && x.role!=='admin' && x.id!==viewer.id;
    const atLimit = warns.length>=3 && x.status!=='suspended';
    return `<tr${atLimit?' class="warn-limit"':''}><td>${esc(x.name)}${warns.length?`<br>${warns.map((w,i)=>`<span class="badge warn" title="${esc(w.reason)} — ${esc(String(w.at).replace('T',' '))}">إنذار ${i+1}</span>`).join(' ')}`:''}${atLimit?'<br><span class="badge bad">وصل للحد — بانتظار قرارك</span>':''}</td><td>${esc(x.email)}<br><span class="muted">${esc(x.phone)}</span></td>
    <td><span class="badge">${x.role==='admin'?'مدير كامل':x.role==='staff'?'موظف محدود':'مستخدم'}</span></td>
    <td>${x.driver?x.driver.verification:'—'}</td>
    <td><span class="badge ${x.status==='suspended'?'bad':'ok'}">${x.status==='suspended'?' موقوف':'فعّال'}</span>${x.status==='suspended'&&x.suspended&&x.suspended.reason?`<br><span class="muted">${esc(x.suspended.reason)}</span>`:''}</td>
    <td>${canAct ? `<span class="row">
      ${ui.warnFor===x.id
        ? `<input id="${warnInputId(x.id, scope)}" placeholder="سبب الإنذار (إلزامي)" size="14"><button class="btn-sm btn-bad" onclick="A.confirmWarn('${x.id}','${scope || 'users'}')">تأكيد الإنذار</button><button class="btn-sm btn-ghost" data-act="cancelWarn">تراجع</button>`
        : `<button class="btn-sm btn-ghost" onclick="A.warnUser('${x.id}')"> إضافة إنذار</button>`}
      ${x.status==='suspended'
        ? `<button class="btn-sm btn-ok" onclick="A.setUserStatus('${x.id}',false)">✔ إعادة تفعيل</button>`
        : `<button class="btn-sm btn-bad" onclick="A.setUserStatus('${x.id}',true)"> إيقاف الحساب</button>`}
      <button class="btn-sm btn-bad" onclick="A.deleteUser('${x.id}')">${ui.armed['deluser:'+x.id]?'متأكد؟ تأكيد الحذف النهائي':' حذف الحساب'}</button>
      </span>` : '<span class="muted">—</span>'}</td></tr>`;
  }
  function adminUsers(){
    const viewer = me();
    const customers = state.users.filter(x=>x.role==='user');
    return `<div class="card"><h2>الركاب/المشتركين والصلاحيات — وإدارة المخالفات (إنذارات / إيقاف / حذف)</h2><div class="tbl-wrap"><table><tr><th>الاسم</th><th>التواصل</th><th>الدور</th><th>صفة سائق</th><th>حالة الحساب</th><th>إجراءات</th></tr>
    ${state.users.map(x=>adminUserRow(x, viewer, 'users')).join('')}</table></div>
    <div class="notice info">نموذج الصلاحيات: المدير = كل شيء بما فيه الأسعار والإنذارات وإيقاف الحسابات وحذفها؛ الموظف = تشغيل ودعم فقط (يُمنع من تعديل الأسعار — جرّب من حساب staff@barq.jo)؛ المستخدم = راكب/سائق حسب الاعتماد. الإنذارات لا توقف أحداً تلقائياً: عند الإنذار الثالث يُظلَّل الصف «وصل للحد — بانتظار قرارك» وقرار الإيقاف لك وحدك بزر «إيقاف الحساب». الحساب الموقوف: لا يستقبل طلبات جديدة ولا يقبل/ينشر/يتولّى مهام (سائق) ورحلاته المنشورة تتوقف عن قبول حجوزات جديدة، ولا ينشئ حجوزات أو أمانات (راكب) — وتظهر له رسالة واضحة بحالة حسابه. الحذف نهائي ويزيل الحساب، وتبقى سجلاته التاريخية منسوبة لاسمه.</div></div>
    <div class="card"><h2>العملاء (حسابات الركاب والسائقين)</h2><div class="tbl-wrap"><table><tr><th>الاسم</th><th>التواصل</th><th>الدور</th><th>صفة سائق</th><th>حالة الحساب</th><th>إجراءات</th></tr>
    ${customers.map(x=>adminUserRow(x, viewer, 'clients')).join('')}</table></div></div>`;
  }
  /* v61 (Stage 24 Part B): operational detail helpers — the driver's
     vehicle as one line (make — plate), and the names of the passengers
     riding with a driver on one published trip (live bookings only:
     accepted / boarded / completed — a cancelled seat carries nobody). */
  function driverVehicleText(driverId){
    const u = state.users.find(x=>x.id===driverId);
    const v = u && u.driver && u.driver.vehicle;
    if (!v) return '';
    return `${esc(v.make || '—')}${v.year ? ' — ' + esc(String(v.year)) : ''}<br><span class="muted">لوحة ${esc(v.plate || '—')}</span>`;
  }
  function tripPassengerNames(tripId){
    if (!tripId) return [];
    return state.bookings.filter(x=>x.tripId===tripId && ['accepted','boarded','completed'].includes(x.status)).map(x=>x.passengerName);
  }
  function bookingRows(list){
    return `<div class="tbl-wrap"><table class="resp-cards"><tr><th>رقم</th><th>الراكب</th><th>المسار</th><th>الموعد</th><th>مقاعد</th><th>السعر المثبت</th><th>السائق والمركبة</th><th>الركاب معه</th><th>الحالة</th><th></th></tr>
    ${list.map(b=>`<tr><td data-label="رقم">${esc(ticketCodeOf(b))}${b.demo?' <span class="badge demo">تجريبي</span>':''}</td><td data-label="الراكب">${esc(b.passengerName)}<br><span class="muted">${esc(b.passengerPhone)}</span></td>
    <td data-label="المسار">${esc(centerName(b.fromId))} ← ${esc(centerName(b.toId))}<br><span class="muted">${b.pickupPath?endpointText(b,'pickup'):(b.pickupType==='door'?' '+esc(b.pickupAddress||zoneName(b.pickupZoneId)):esc(zoneName(b.pickupZoneId)))}</span></td>
    <td data-label="الموعد">${fmtDT(b.datetime)}</td><td data-label="مقاعد">${b.seats}</td><td data-label="السعر المثبت">${b.price_snapshot?b.price_snapshot.total+' د.أ':'<span class="badge warn">تقديرية — لا سعر بعد</span>'}</td><td data-label="السائق والمركبة">${b.driverId?esc(userName(b.driverId))+(driverVehicleText(b.driverId)?'<br>'+driverVehicleText(b.driverId):''):'—'}</td><td data-label="الركاب معه">${b.tripId?esc(tripPassengerNames(b.tripId).join('، ') || '—'):'<span class="muted">طلب مباشر</span>'}</td>
    <td data-label="الحالة">${statusTracksHtml(b)}</td><td class="row" data-label="إجراءات">${b.status==='pending_quote'?(ui.quoteEdit===b.id?`<input id="q-${b.id}" type="number" step="0.01" min="0" placeholder="المبلغ المعتمد (د.أ)" style="width:130px"><button class="btn-sm btn-ok" onclick="A.confirmBookingQuote('${b.id}')">تأكيد التسعيرة</button><button class="btn-sm btn-ghost" data-act="cancelBookingQuote">تراجع</button>`:`<button class="btn-sm btn-ok" onclick="A.setBookingQuote('${b.id}')">إدخال تسعيرة معتمدة</button>`):''}${['assigned','accepted','pending_dispatch','pending_quote'].includes(b.status)?`<button class="btn-sm btn-bad" onclick="A.adminCancelBooking('${b.id}')">إلغاء</button>`:''}</td></tr>`).join('')}</table></div>`;
  }
  function adminBookings(){ return `<div class="card"><h2>إدارة الحجوزات</h2>${bookingRows(state.bookings)}</div>`; }
  function adminTrips(){ return `<div class="card"><h2>إدارة الرحلات المنشورة</h2><div class="tbl-wrap"><table><tr><th>رقم</th><th>السائق والمركبة</th><th>المسار</th><th>الموعد</th><th>محجوز/متاح</th><th>الركاب معه</th><th>الحالة</th><th>إجراء</th></tr>
    ${state.trips.map(t=>`<tr><td>${esc(tripCodeOf(t))}${t.demo?' <span class="badge demo">تجريبي</span>':''}</td><td>${esc(tripDriverName(t))}${driverVehicleText(t.driverId)?'<br>'+driverVehicleText(t.driverId):''}</td><td>${esc(centerName(t.fromId))} ← ${esc(centerName(t.toId))}</td><td>${fmtDT(t.datetime)}</td><td>${t.bookedSeats}/${t.availableSeats}</td><td>${esc(tripPassengerNames(t.id).join('، ') || '—')}</td><td>${statusAr(t.status)}</td><td>${/* v43 (Stage 11, ج3): cancel an open/full trip — the server cancels its live bookings and notifies every passenger with the (mandatory) reason: admin_cancel_trip, s5 */['open','full'].includes(t.status)?(ui.cancelTripFor===t.id?`<span class="row"><input id="ct-reason-${t.id}" maxlength="500" placeholder="سبب الإلغاء — يصل الركاب كما هو"><button class="btn-sm btn-bad" onclick="A.adminCancelTrip('${t.id}')">تأكيد الإلغاء</button><button class="btn-sm btn-ghost" onclick="A.adminCancelTripArm(null)">تراجع</button></span>`:`<button class="btn-sm btn-bad" onclick="A.adminCancelTripArm('${t.id}')">إلغاء الرحلة</button>`):''}</td></tr>`).join('')}</table></div></div>`; }
  function adminParcels(){ return `<div class="card"><h2>إدارة الأمانات</h2><div class="tbl-wrap"><table><tr><th>رقم</th><th>المرسل ← المستلم</th><th>المسار</th><th>الوصف</th><th>السعر</th><th>الحالة</th><th>إثباتات</th><th>إجراء</th></tr>
    ${state.parcels.map(p=>`<tr><td>${esc(parcelCodeText(p))}${p.demo?' <span class="badge demo">تجريبي</span>':''}</td><td>${esc(p.senderName)} ← ${esc(p.recipientName)}<br><span class="muted">${esc(p.recipientPhone)}</span></td>
    <td>${esc(centerName(p.fromId))} ← ${esc(centerName(p.toId))}</td><td>${esc(p.description)}<br><span class="muted">${esc(p.category||'طرد عام')} — ${esc(PARCEL_SIZE_AR[p.size]||p.size)} — ${p.weightKg}كغ</span>${p.photo?'<br>'+parcelThumb(p):(p.photoName?'<br><span class="muted"> '+esc(p.photoName)+'</span>':'')}${p.status==='rejected_suspicious'?`<br><span style="color:#c0392b;font-weight:600">سبب الرفض: ${esc(p.rejectReason||'')} (بواسطة ${esc(p.rejectedBy||'')})</span>`:''}</td>
    <td>${p.price_snapshot.total} د.أ</td><td>${statusAr(p.status)}</td><td class="muted">استلام: ${p.pickupProof?'✔ '+p.pickupProof.at:'—'}<br>تسليم: ${p.deliveryProof?'✔ '+p.deliveryProof.at:'—'}</td>
    <td>${!['delivered','rejected_suspicious'].includes(p.status)?(ui.rejectParcelId===p.id?`<span class="row"><input id="pr-${p.id}" placeholder="سبب الرفض (إلزامي)" size="14"><button class="btn-sm btn-bad" onclick="A.confirmRejectParcel('${p.id}')">تأكيد الرفض</button><button class="btn-sm btn-ghost" data-act="cancelRejectParcel">تراجع</button></span>`:`<button class="btn-sm btn-bad" onclick="A.rejectParcel('${p.id}')"> رفض — أمانة مشبوهة</button>`):''}</td></tr>`).join('')}</table></div></div>
    ${parcelsByDriverCard()}`; }
  /* v61 (Stage 24 Part B): parcels aggregated per driver — how many each
     driver carried and the fare amounts that moved through him (all
     parcels, and the delivered subset that actually completed). */
  function parcelsByDriverCard(){
    const byD = {};
    state.parcels.forEach(p=>{ if (!p.driverId) return; const r = byD[p.driverId] || (byD[p.driverId] = { count:0, delivered:0, total:0, deliveredTotal:0 });
      const amt = (p.price_snapshot && p.price_snapshot.total) || 0;
      r.count++; r.total += amt;
      if (p.status==='delivered'){ r.delivered++; r.deliveredTotal += amt; } });
    const rows = Object.entries(byD);
    if (!rows.length) return '';
    return `<div class="card"><h2>الأمانات حسب السائق</h2><div class="tbl-wrap"><table><tr><th>السائق</th><th>عدد الأمانات</th><th>منها مسلّمة</th><th>مجموع الأجور</th><th>أجور المسلّمة</th></tr>
    ${rows.map(([id, r])=>`<tr><td>${esc(userName(id))}</td><td>${r.count}</td><td>${r.delivered}</td><td>${P.round2(r.total)} د.أ</td><td>${P.round2(r.deliveredTotal)} د.أ</td></tr>`).join('')}</table></div></div>`;
  }
  /* v17: official-hierarchy tree browser for the admin geo tab — محافظة ← لواء
     ← منطقة ← حي/تجمع, each locality with its effective distance (admin override
     in the geo_localities table — distance_estimated=false — else the seeded
     estimate badged «تقديرية»). Rows are
     addressed by BARQ_GEO.flat index (A.geoDistSave / A.geoDistReset). Rendered
     inside nested <details> so the 702 localities stay light until opened. */
  function geoTreeHtml(canEdit){
    const flat = (window.BARQ_GEO && window.BARQ_GEO.flat) || [];
    if (!flat.length) return '';
    let h = `<div class="card"><h2> التقسيم الإداري الرسمي — محافظة ← لواء ← منطقة ← حي/تجمع سكني</h2>
    <p class="muted">المصدر: نظام التقسيمات الإدارية رقم 46 لسنة 2000 (وزارة الداخلية). المسافة من المركز المرجعي للمحافظة (الرمثا تُقاس من مركز الرمثا). الشارة «تقديرية» تعني أن المسافة من البيانات الأولية المقدّرة — تعديل المدير يُحفظ في جدول geo_localities ويُستخدم فوراً في تسعير الحجوزات الجديدة.</p>`;
    let curGov = '', curLiwa = '', curArea = '';
    flat.forEach((it, i) => {
      if (it.gov !== curGov){ if (curGov) h += '</details></details></details>'; curGov = it.gov; curLiwa = ''; curArea = '';
        h += `<details><summary><b>${esc(it.gov)}</b> — المركز المرجعي: ${esc(it.ref)}</summary>`; }
      if (it.liwa !== curLiwa){ if (curLiwa) h += '</details></details>'; curLiwa = it.liwa; curArea = '';
        h += `<details style="margin-inline-start:14px"><summary>${esc(it.liwa)}</summary>`; }
      if (it.area !== curArea){ if (curArea) h += '</details>'; curArea = it.area;
        h += `<details style="margin-inline-start:14px"><summary>${esc(it.area)}</summary>`; }
      const overridden = geoIsOverridden(it.key);
      const km = geoDistanceKm(it.key);
      h += `<div class="row" style="justify-content:space-between;border-bottom:1px solid #eef;padding:3px 0"><span>${esc(it.locality)}</span><span>${km!=null?km+' كم':'—'} ${overridden?'<span class="badge ok">معدّلة من الإدارة</span>':'<span class="badge demo">تقديرية</span>'}${canEdit?` <input id="gd-in-${i}" type="number" step="0.5" min="0" style="width:84px" placeholder="كم"> <button class="btn-sm btn" onclick="A.geoDistSave(${i})">حفظ المسافة</button>${overridden?` <button class="btn-sm btn-ghost" onclick="A.geoDistReset(${i})">إعادة للتقديرية</button>`:''}`:''}</span></div>`;
    });
    if (curGov) h += '</details></details></details>';
    return h + '</div>';
  }
  /* v46 (Stage 14, item 3.2): the locality-coordinates workbench.
     Coverage starts at ZERO: a locality has a point only after the
     admin confirms one here — a Nominatim suggestion he inspected
     (and may drag-correct on the pin) or his own manual entry —
     and the s3 RPC (admin_set_locality_coords) is the only writer.
     NOTHING is geocoded or saved unattended: the suggestion button
     only PROPOSES; «اعتماد وحفظ» is the save. Until a locality is
     confirmed, classification degrades to its centre and says so. */
  function geoCoordsCardHtml(canEdit){
    const flat = (window.BARQ_GEO && window.BARQ_GEO.flat) || [];
    if (!flat.length) return '';
    const located = flat.filter(it => it.lat != null && it.lng != null).length;
    const q = String(ui.geoCoordQuery || '').trim();
    const match = it => !q || it.locality.includes(q) || it.area.includes(q) || it.liwa.includes(q) || it.gov.includes(q);
    const all = flat.map((it, i) => ({ it, i })).filter(x => match(x.it));
    const ordered = all.filter(x => x.it.lat == null).concat(all.filter(x => x.it.lat != null));
    const shown = ordered.slice(0, 60);
    const ed = ui.geoCoordEdit;
    const rowHtml = ({ it, i }) => {
      const has = it.lat != null && it.lng != null;
      let h = `<div class="row" style="justify-content:space-between;border-bottom:1px solid #eef;padding:4px 0"><span>${esc(it.locality)} <span class="muted">— ${esc(it.area)} ← ${esc(it.liwa)} ← ${esc(it.gov)}</span></span><span>`;
      if (has) h += `<span class="badge ok"> ${it.lat}، ${it.lng} — ${it.coordsSource === 'nominatim' ? 'اقتراح Nominatim معتمد' : 'إدخال يدوي'}</span>`;
      else h += `<span class="badge demo">بلا إحداثيات</span>`;
      if (canEdit){
        if (!has) h += ` <button class="btn-sm btn" onclick="A.geoCoordSuggest(${i})"> اقتراح من Nominatim</button> <button class="btn-sm btn-ghost" onclick="A.geoCoordManual(${i})"> إدخال يدوي</button>`;
        else h += ` <button class="btn-sm btn-ghost" onclick="A.geoCoordManual(${i})">تعديل</button> <button class="btn-sm btn-bad" onclick="A.geoCoordClear(${i})">${ui.armed['geocoord:' + i] ? 'متأكد؟ تأكيد الحذف' : 'حذف'}</button>`;
      }
      h += `</span></div>`;
      if (canEdit && ed && ed.idx === i){
        h += `<div style="border:1px dashed #cbd5e1;border-radius:8px;padding:8px;margin:6px 0">
        <div class="grid g2">
        <div><label>خط العرض (Latitude)</label><input id="gc-lat" type="number" step="0.000001" value="${ed.lat != null ? ed.lat : ''}" placeholder="مثال: 32.0258"></div>
        <div><label>خط الطول (Longitude)</label><input id="gc-lng" type="number" step="0.000001" value="${ed.lng != null ? ed.lng : ''}" placeholder="مثال: 35.8425"></div></div>
        <p class="muted" style="margin:4px 0">المصدر: ${ed.source === 'nominatim' ? 'اقتراح Nominatim — راجعه وصحّحه بسحب الدبوس أو بتعديل الأرقام قبل الاعتماد' : 'إدخال يدوي'} — لا يُحفظ شيء قبل «اعتماد وحفظ».</p>
        ${(ed.lat != null && ed.lng != null) ? `<div class="barq-map-slot barq-map sheet-map" data-kind="pin" data-pin-for="geocoord" data-lat="${ed.lat}" data-lng="${ed.lng}"></div>` : ''}
        <p><button class="btn-sm btn-ok" onclick="A.geoCoordSave(${i})">✔ اعتماد وحفظ</button> <button class="btn-sm btn-ghost" data-act="geoCoordCancel">إلغاء</button></p></div>`;
      }
      return h;
    };
    return `<div class="card"><h2> إحداثيات الأحياء والتجمعات (التصنيف من الموقع — v46)</h2>
    <p class="muted">${located} من ${flat.length} حياً/تجمعاً له إحداثيات مؤكدة من الإدارة. التصنيف التلقائي من موقع المستخدم ينسب النقطة لحيّ فقط عندما تكون له إحداثيات مؤكدة هنا — وما عداه يبقى التصنيف عند مستوى المركز ويُصرّح بذلك للمستخدم. كل نقطة تُعتمد يدوياً منك: الاقتراح من Nominatim لا يُحفظ تلقائياً أبداً.</p>
    <p><input type="text" placeholder="ابحث باسم الحي أو المنطقة أو اللواء أو المحافظة…" value="${esc(ui.geoCoordQuery || '')}" onchange="A.geoCoordSearch(this)"></p>
    ${shown.map(rowHtml).join('')}
    ${ordered.length > shown.length ? `<p class="muted">تظهر أول ${shown.length} نتيجة من ${ordered.length} — ضيّق البحث للوصول إلى حي بعينه.</p>` : ''}
    </div>`;
  }
  function adminGeo(u){
    const canEdit = !!u && u.role==='admin';
    const ec = ui.editCenter ? state.centers.find(c=>c.id===ui.editCenter) : null;
    const ez = ui.editZone ? state.zones.find(z=>z.id===ui.editZone) : null;
    return `<div class="notice warn">المناطق الفرعية الحالية بيانات تجريبية مؤقتة — بانتظار القائمة الرسمية والتسعيرة من مالك المنصة، وستُستبدل فور وصولها. (التقسيم الإداري الرسمي أدناه مدمج الآن في نماذج الحجز والأمانات — v17.)</div>${canEdit?'':'<div class="notice err"> وضع الاطلاع فقط: تعديل الجغرافيا (مراكز ومناطق) متاح لمدير النظام فقط — الإجراءات محظورة أيضاً على مستوى التنفيذ.</div>'}${geoOn()?geoTreeHtml(canEdit):''}${geoOn()?geoCoordsCardHtml(canEdit):''}<div class="grid g2"><div class="card"><h2>المراكز الأساسية</h2>
    <table><tr><th>الاسم</th><th>الإحداثيات (خرائط)</th><th>فعّال</th><th></th></tr>${state.centers.map(c=>`<tr><td>${esc(c.name)}</td><td class="muted">${c.lat!=null&&c.lng!=null?`${c.lat}، ${c.lng}`:'—'}</td><td>${c.active?'✔':'✖'}</td>
    ${canEdit?`<td class="row"><button class="btn-sm btn-ghost" onclick="A.geoEditCenter('${c.id}')">تعديل</button><button class="btn-sm btn-ghost" onclick="A.geoToggleActive('center','${c.id}')">${c.active?'تعطيل':'تفعيل'}</button><button class="btn-sm btn-bad" onclick="A.geoDelete('center','${c.id}')">${ui.armed['geo:center:'+c.id]?'متأكد؟ تأكيد الحذف':'حذف'}</button></td>`:'<td></td>'}</tr>`).join('')}</table>
    ${canEdit?`<h3>${ec?'تعديل مركز':'إضافة مركز'}</h3><form onsubmit="A.geoSave(event,'center')"><input type="hidden" name="cid" value="${ec?ec.id:''}">
    <label>الاسم</label><input name="cname" required value="${ec?esc(ec.name):''}">
    <label>خط العرض (Latitude) — إحداثيات المركز على الخريطة</label><input name="clat" type="number" step="0.0001" value="${ec&&ec.lat!=null?ec.lat:''}" placeholder="مثال: 32.3436">
    <label>خط الطول (Longitude)</label><input name="clng" type="number" step="0.0001" value="${ec&&ec.lng!=null?ec.lng:''}" placeholder="مثال: 36.2080">
    <label><input type="checkbox" name="cactive" style="width:auto" ${!ec||ec.active?'checked':''}> فعّال</label>
    <p><button class="btn-sm btn">حفظ المركز</button></p></form>`:''}</div>
    <div class="card"><h2>المناطق (فرعية / خارجية) وربطها بالمراكز</h2>
    <div class="notice info">تسعيرة المسافات المعتمدة (قرار المالك 2026-12-04): حتى 7 كم من مركز المدينة = أساسي +0 — حتى 15 كم = فرعي +1 — حتى 30 كم = خارجي +2 — أكثر من 30 كم = تسعيرة تقديرية بعرض سعر معتمد من الإدارة (لا سعر تلقائي). عند إدخال «المسافة» للمنطقة تُشتق فئتها وإضافتها منها تلقائياً، ما لم توجد «أجرة إضافة خاصة» فهي التي تسود.</div>
    <div class="tbl-wrap"><table><tr><th>المنطقة</th><th>المركز</th><th>النوع</th><th>المسافة عن المركز</th><th>الفئة المشتقة</th><th>الإضافة</th><th>فعّالة</th><th></th></tr>
    ${state.zones.map(z=>{ const sur=P.zoneSurcharge(z, S()); return `<tr><td>${esc(z.name)}${z.type!=='base'?' <span class="badge demo">تجريبي/مؤقت</span>':''}</td><td>${esc(centerName(z.centerId))}</td><td>${z.type==='base'?'أساسية':z.type==='subzone'?'فرعية':'خارج الفرعية'}</td>
    <td>${z.distanceKm!=null?z.distanceKm+' كم':'—'}</td><td>${tierLabel(zoneTier(z))}</td>
    <td>${sur==null?'تقديرية':'+'+sur+' د.أ'}${z.surcharge!=null?' (خاصة)':''}</td><td>${z.active?'✔':'✖'}</td>
    ${canEdit?`<td class="row"><button class="btn-sm btn-ghost" onclick="A.geoEditZone('${z.id}')">تعديل</button><button class="btn-sm btn-ghost" onclick="A.geoToggleActive('zone','${z.id}')">${z.active?'تعطيل':'تفعيل'}</button><button class="btn-sm btn-bad" onclick="A.geoDelete('zone','${z.id}')">${ui.armed['geo:zone:'+z.id]?'متأكد؟ تأكيد الحذف':'حذف'}</button></td>`:'<td></td>'}</tr>`; }).join('')}</table></div>
    ${canEdit?`<h3>${ez?'تعديل منطقة':'إضافة منطقة'}</h3><form onsubmit="A.geoSave(event,'zone')"><input type="hidden" name="zid" value="${ez?ez.id:''}">
    <label>الاسم</label><input name="zname" required value="${ez?esc(ez.name):''}">
    <label>المركز الأساسي التابع</label><select name="zcenter">${state.centers.map(c=>`<option value="${c.id}" ${ez&&ez.centerId===c.id?'selected':''}>${esc(c.name)}</option>`).join('')}</select>
    <label>النوع</label><select name="ztype"><option value="base" ${ez&&ez.type==='base'?'selected':''}>أساسية (0)</option><option value="subzone" ${ez&&ez.type==='subzone'?'selected':''}>فرعية معتمدة (+1 افتراضي)</option><option value="outside" ${ez&&ez.type==='outside'?'selected':''}>خارج الفرعية (+2 افتراضي)</option></select>
    <label>المسافة عن مركز المدينة (كم) — تُشتق منها الفئة والإضافة: حتى 7 أساسي، حتى 15 فرعي +1، حتى 30 خارجي +2، أكثر من 30 تقديري</label><input name="zdistance" type="number" step="0.5" min="0" value="${ez&&ez.distanceKm!=null?ez.distanceKm:''}" placeholder="مثال: 13">
    <label>أجرة إضافة خاصة (اتركها فارغة للافتراضي حسب النوع)</label><input name="zsurcharge" type="number" step="0.25" value="${ez&&ez.surcharge!=null?ez.surcharge:''}">
    <label><input type="checkbox" name="zactive" style="width:auto" ${!ez||ez.active?'checked':''}> فعّالة</label>
    <p><button class="btn-sm btn">حفظ المنطقة</button></p></form>`:''}</div></div>`;
  }
  function adminPricing(u){
    const s=S(); // v34: public config (tables after cutover, blob before) — never carries CliQ
    const cliq = REF.adminSettings || {}; // v34: CliQ fields come from the admin-only settings row
    if (!REF.adminLoaded && authSession && isAdmin()) loadAdminSettings();
    if (u.role!=='admin') return `<div class="card"><div class="notice err"> صلاحيات محدودة: تعديل الأسعار والعمولات متاح لمدير النظام فقط. يمكنك الاطلاع على بقية الأقسام التشغيلية.</div>
    <p>الإعدادات الحالية: أجرة أساسية ${s.baseFare} د.أ — فرعية +${s.subzoneSurcharge} — خارجية +${s.outsideSurcharge} — وضع الاحتساب: ${esc(s.geoMode)} — عمولة ${S().commissionPerPassenger} د.أ<br>
    فئات المسافة: حتى ${s.distanceTiers.baseMaxKm} كم +${s.distanceTiers.baseSurcharge} — حتى ${s.distanceTiers.subMaxKm} كم +${s.distanceTiers.subSurcharge} — حتى ${s.distanceTiers.outerMaxKm} كم +${s.distanceTiers.outerSurcharge} — أكثر من ذلك: تسعيرة تقديرية معتمدة من الإدارة.<br>
    نقاط الولاء: ترحيبية ${Number(S().welcomePoints)||0} نقطة عند التسجيل — ${Number(S().pointsPerTrip)||0} نقطة عن كل رحلة مكتملة.<br>
    لوحة الرحلات: الرحلة المنشورة تُوسم «مؤكدة الانطلاق» عند ${Number(S().viabilityMinSeats)||2} مقاعد محجوزة فأكثر.</p></div>`;
    const ov=Object.entries(s.routeOverrides||{}).map(([k,v])=>`${k} = ${v}`).join('\n');
    const ovRows=Object.entries(s.routeOverrides||{}).map(([k,v])=>{ const ab=k.split('|'); return `<tr><td>${esc(centerName(ab[0]))} ← ${esc(centerName(ab[1]))}<br><span class="muted">${esc(k)}</span></td><td><b>${v} د.أ</b></td><td><button class="btn-sm btn-bad" onclick="A.routeOverrideDelete('${k}')">${ui.armed['route:'+k]?'متأكد؟ تأكيد الحذف':'حذف'}</button></td></tr>`; }).join('');
    return `<div class="card"><h2>إعدادات التسعير والنقاط</h2>
    <p class="muted">كل ما يحرّك أموال برق ونقاطه في مكان واحد: الأجرة الأساسية، فئات المسافة وحدودها وإضافاتها، عمولة كل راكب وكل أمانة، اشتراك السائق الشهري، ونقاط الولاء (الترحيبية وعن كل رحلة). أي تعديل هنا يسري على الحجوزات الجديدة فقط — الحجوزات المؤكدة تحتفظ بلقطة سعرها، ونقاط الرحلات المكتملة سابقاً لا تتغيّر.</p>
    <form onsubmit="A.savePricing(event)"><div class="grid g2">
    <div><label>الأجرة الأساسية للمسار (د.أ)</label><input name="baseFare" type="number" step="0.25" value="${s.baseFare}"></div>
    <div><label>إضافة المنطقة الفرعية (د.أ)</label><input name="subzoneSurcharge" type="number" step="0.25" value="${s.subzoneSurcharge}"></div>
    <div><label>إضافة المنطقة الخارجية (د.أ)</label><input name="outsideSurcharge" type="number" step="0.25" value="${s.outsideSurcharge}"></div>
    <div><label>فئات المسافة — حد الفئة الأساسية (كم)</label><input name="tBaseMax" type="number" step="0.5" min="0" value="${s.distanceTiers.baseMaxKm}"></div>
    <div><label>فئات المسافة — حد الفئة الفرعية (كم)</label><input name="tSubMax" type="number" step="0.5" min="0" value="${s.distanceTiers.subMaxKm}"></div>
    <div><label>فئات المسافة — حد الفئة الخارجية (كم) — أكثر منه = تقديري</label><input name="tOuterMax" type="number" step="0.5" min="0" value="${s.distanceTiers.outerMaxKm}"></div>
    <div><label>فئات المسافة — إضافة الأساسية (د.أ)</label><input name="tBaseSur" type="number" step="0.25" value="${s.distanceTiers.baseSurcharge}"></div>
    <div><label>فئات المسافة — إضافة الفرعية (د.أ)</label><input name="tSubSur" type="number" step="0.25" value="${s.distanceTiers.subSurcharge}"></div>
    <div><label>فئات المسافة — إضافة الخارجية (د.أ)</label><input name="tOuterSur" type="number" step="0.25" value="${s.distanceTiers.outerSurcharge}"></div>
    <div><label>طريقة احتساب رسوم المناطق</label><select name="geoMode">
      <option value="per_pickup_only" ${s.geoMode==='per_pickup_only'?'selected':''}>per_pickup_only — على الاستلام فقط</option>
      <option value="per_endpoint" ${s.geoMode==='per_endpoint'?'selected':''}>per_endpoint — على الطرفين (استلام + تسليم)</option>
      <option value="once_per_trip" ${s.geoMode==='once_per_trip'?'selected':''}>once_per_trip — مرة واحدة للرحلة (الأعلى)</option></select></div>
    <div><label>عمولة كل راكب مكتمل (د.أ)</label><input name="commP" type="number" step="0.05" value="${s.commissionPerPassenger}"></div>
    <div><label>عمولة كل أمانة مسلّمة (د.أ)</label><input name="commPc" type="number" step="0.05" value="${s.commissionPerParcel}"></div>
    <div><label>طريقة تحصيل العمولة</label><select name="commColl">
      <option value="subscription_deduction" ${s.commissionCollection==='subscription_deduction'?'selected':''}>خصم من الاشتراك/التسوية الدورية</option>
      <option value="cash_settlement" ${s.commissionCollection==='cash_settlement'?'selected':''}>تسوية نقدية</option>
      <option value="per_trip" ${s.commissionCollection==='per_trip'?'selected':''}>لكل رحلة فوراً</option></select></div>
    <div><label>اشتراك السائق الشهري (د.أ)</label><input name="subPrice" type="number" step="0.5" value="${s.subscriptionPrice}"></div>
    <div><label>نقاط الولاء الترحيبية عند تسجيل حساب جديد (نقطة)</label><input name="welcomePoints" type="number" step="1" min="0" value="${s.welcomePoints}"></div>
    <div><label>نقاط الولاء عن كل رحلة راكب مكتملة (نقطة)</label><input name="pointsPerTrip" type="number" step="1" min="0" value="${s.pointsPerTrip}"></div>
    <div><label>لوحة الرحلات: الحد الأدنى للمقاعد المحجوزة لشارة «رحلة مؤكدة الانطلاق» (مقعد)</label><input name="viabilityMinSeats" type="number" step="1" min="1" value="${s.viabilityMinSeats}"></div>
    <div><label>الحد الأقصى لمقاعد الركاب في المركبة (مقعد) — قاعدة المالك: 4 حالياً، تُرفع من هنا فقط</label><input name="maxPassengerSeats" type="number" step="1" min="1" value="${s.maxPassengerSeats||4}"></div>
    <div><label>نمط تأكيد حجز المقاعد على الرحلات المنشورة</label><select name="bookingMode">
      <option value="instant" ${s.bookingMode!=='driver_approval'?'selected':''}>فوري — الحجز مؤكد لحظياً</option>
      <option value="driver_approval" ${s.bookingMode==='driver_approval'?'selected':''}>بموافقة السائق — الحجز ينتظر موافقة سائق الرحلة (وبيانات الراكب مخفية عنه حتى يوافق)</option></select></div>
    <div><label>مهلة سماح انتهاء الحجز بعد موعد الرحلة (دقيقة) — بعدها: طلب البركة «منتهٍ» والمقبول «لم يحضر»</label><input name="bookingExpiryGraceMinutes" type="number" step="1" min="0" value="${s.bookingExpiryGraceMinutes||0}"></div>
    <div><label>مهلة قبول السائق لطلب التوزيع (دقيقة) — 0 = معطّلة (بانتظار قرار المالك)</label><input name="acceptanceTimeoutMinutes" type="number" step="1" min="0" value="${s.acceptanceTimeoutMinutes||0}"></div>
    <div><label>الأسئلة الشائعة في «المساعدة» — JSON: قائمة عناصر {&quot;q&quot;,&quot;a&quot;}</label>
    <textarea name="faqItems" rows="4">${esc(JSON.stringify(s.faqItems||[], null, 1))}</textarea></div>
    <div><label>شرائح التعريف للمستخدم الجديد — JSON: قائمة عناصر {&quot;title&quot;,&quot;text&quot;}</label>
    <textarea name="onboardingSlides" rows="4">${esc(JSON.stringify(s.onboardingSlides||[], null, 1))}</textarea></div>
    <div><label>وقت إغلاق حجز المقاعد قبل انطلاق الرحلة المنشورة (دقيقة) — 0 = لا إغلاق مبكر (v43، ب5)</label><input name="bookingCloseMinutes" type="number" step="1" min="0" value="${s.bookingCloseMinutes!=null?s.bookingCloseMinutes:30}"></div>
    <div><label>سعر حجز السيارة كاملة لعميل واحد (حجز خاص) (د.أ) — سعر ثابت تضبطه الإدارة، لا يُحتسب بعدد المقاعد (v44)</label><input name="privateBookingPrice" type="number" step="0.25" min="0" value="${s.privateBookingPrice!=null?s.privateBookingPrice:15}"></div>
    <div><label>نصف قطر مطابقة الحي عند التصنيف من الموقع GPS (كم) — نقطة المستخدم تُنسب لحيّ فقط إذا كانت ضمن هذه المسافة من نقطته المعتمدة من الإدارة؛ يوجّه التصنيف فقط ولا يدخل في السعر أبداً (v46)</label><input name="classifyRadiusKm" type="number" step="0.5" min="0.5" value="${s.classifyLocalityRadiusKm!=null?s.classifyLocalityRadiusKm:5}"></div>
    <div><label>CliQ الإدارة / المنصة — لتحويل مستحقات السائقين (الأساسي) — يظهر للسائقين والإدارة فقط، أبداً للركاب</label><input name="cliqAlias" value="${esc(cliq.cliq_alias||'')}" placeholder="ALQUMANI"></div>
    <div><label>CliQ الإدارة / المنصة — لتحويل مستحقات السائقين (البديل)</label><input name="cliqAliasAlt" value="${esc(cliq.cliq_alias_alt||'')}" placeholder="ALQUMANI1"></div>
    <div><label>اسم حساب CliQ الإدارة/المنصة (كما يظهر للسائق المحوّل)</label><input name="cliqAccountName" value="${esc(cliq.cliq_account_name||'')}" placeholder="اسم صاحب/حساب المنصة"></div>
    <div><label>معامل حجم الأمانة — صغير</label><input name="fSmall" type="number" step="0.05" value="${s.parcelSizeFactors.small}"></div>
    <div><label>معامل حجم الأمانة — متوسط</label><input name="fMedium" type="number" step="0.05" value="${s.parcelSizeFactors.medium}"></div>
    <div><label>معامل حجم الأمانة — كبير</label><input name="fLarge" type="number" step="0.05" value="${s.parcelSizeFactors.large}"></div>
    <div><label>تجاوزات أجرة مسارات محددة — سطر لكل مسار: fromId|toId = fare (معرّفات المراكز: mafraq, amman, zarqa, irbid, ramtha, jerash, ajloun)</label>
    <textarea name="routeOverrides" rows="3">${esc(ov)}</textarea></div></div>
    <p><button class="btn-accent">حفظ إعدادات التسعير والنقاط</button></p></form>
    <div class="notice info">الحجوزات المؤكدة سابقاً تحتفظ بلقطة سعرها (price_snapshot) ولا تتأثر بأي تعديل هنا.</div></div>
    <div class="card"><h2>تجاوزات أجرة مسارات محددة — Route Pricing</h2>
    <p class="muted">أجرة أساسية خاصة لمسار بعينه: تسود على الأجرة الأساسية العامة وتعمل بالاتجاهين (من ← إلى و إلى ← من). تُحفظ في جدول <b>route_pricing</b> ويقرأها محرك التسعير قبل الأجرة الافتراضية مباشرة — لا حاجة لأي تعديل برمجي.</p>
    <form onsubmit="A.routeOverrideSave(event)"><div class="grid g3">
    <div><label>من مركز</label><select name="rFrom">${centerOptionsAll('mafraq')}</select></div>
    <div><label>إلى مركز</label><select name="rTo">${centerOptionsAll('amman')}</select></div>
    <div><label>الأجرة الأساسية لهذا المسار (د.أ)</label><input name="rFare" type="number" step="0.25" min="0" required placeholder="مثال: 7"></div></div>
    <p><button class="btn-sm btn">حفظ تجاوز المسار</button></p></form>
    ${ovRows?`<table><tr><th>المسار</th><th>الأجرة المتجاوزة</th><th></th></tr>${ovRows}</table>`:'<p class="muted">لا توجد تجاوزات مسارات حالياً — كل المسارات على الأجرة الأساسية العامة.</p>'}</div>`;
  }
  /* v61 (Stage 24 Part B): the source of one commission row — for a
     passenger commission the booking's BRK code and route, for a parcel
     commission the parcel's route — so every ledger row says WHERE the
     platform's 0.50 came from, not just a bare reference id. */
  function commissionSourceText(c){
    if (c.kind==='parcel'){
      const p = state.parcels.find(x=>x.id===c.refId);
      return p ? `${esc(parcelCodeText(p))} — ${esc(centerName(p.fromId))} ← ${esc(centerName(p.toId))}` : ''; // v67: leads with the parcel's human code, like the booking branch leads with BRK
    }
    const b = state.bookings.find(x=>x.id===c.refId);
    return b ? `${esc(ticketCodeOf(b))} — ${esc(centerName(b.fromId))} ← ${esc(centerName(b.toId))}` : '';
  }
  function adminCommissions(){
    const tot=state.commissions.reduce((a,c)=>a+c.amount,0);
    const totPax=state.commissions.filter(c=>c.kind!=='parcel').reduce((a,c)=>a+c.amount,0);
    const totPar=state.commissions.filter(c=>c.kind==='parcel').reduce((a,c)=>a+c.amount,0);
    return `<div class="card"><h2>سجل العمولات (مستقل عن أجرة السائق) — المجموع ${tot.toFixed(2)} د.أ — التحصيل: ${esc(S().commissionCollection)}</h2>
    <p class="muted">عمولات الركاب: <b>${totPax.toFixed(2)} د.أ</b> — عمولات الأمانات: <b>${totPar.toFixed(2)} د.أ</b> — المجموع: <b>${tot.toFixed(2)} د.أ</b></p>
    <div class="tbl-wrap"><table><tr><th>رقم</th><th>النوع</th><th>المرجع والمصدر</th><th>السائق</th><th>المبلغ</th><th>التاريخ</th></tr>
    ${state.commissions.map(c=>`<tr><td>${esc(c.refCode || '—')}${c.demo?' <span class="badge demo">تجريبي</span>':''}</td><td>${c.kind==='parcel'?'أمانة':'راكب'}</td><td>${commissionSourceText(c) || '—'}</td><td>${esc(c.driverName || userName(c.driverId))}</td><td>${c.amount} د.أ</td><td>${esc(c.at)}</td></tr>`).join('')}</table></div></div>`;
  }
  function adminSubs(){
    const drivers=state.users.filter(x=>x.driver);
    return `<div class="card"><h2>اشتراكات السائقين (${S().subscriptionPrice} د.أ/شهر — الشهر المجاني بمنحة الإدارة فقط)</h2>
    <div class="tbl-wrap"><table><tr><th>السائق</th><th>البداية</th><th>النهاية</th><th>المبلغ</th><th>الحالة</th><th></th></tr>
    ${drivers.map(x=>{ const s=x.driver.subscription; const days=s?subDaysLeft(s):null;
      return `<tr><td>${esc(x.name)}</td><td>${s?s.start:'—'}</td><td>${s?s.end:'—'}</td><td>${s?(s.price===0?(s.adminGrant?' مجاني (منحة إدارة)':'مجاني (مؤسس)'):(s.price+' د.أ')):'—'}</td>
      <td>${s?`<span class="badge ${subActive(s)?'ok':s.status==='suspended'||s.status==='cancelled'?'bad':'warn'}">${statusAr(s.status)}${s.status==='trial'?' — منحة إدارة':''}</span> ${days!==null&&days<=5&&days>=0?'<span class="badge warn"> '+days+' أيام متبقية</span>':''}`:'لا اشتراك — مستحق'}</td>
      <td class="row"><button class="btn-sm btn" onclick="A.extendSub('${x.id}')">تمديد شهر</button><button class="btn-sm btn" onclick="A.grantFreeMonth('${x.id}')"> منح شهر مجاني</button>
      ${s&&s.status!=='suspended'?`<button class="btn-sm btn-bad" onclick="A.setSubStatus('${x.id}','suspended')">تعليق</button>`:''}
      ${s&&s.status!=='cancelled'?`<button class="btn-sm btn-bad" onclick="A.setSubStatus('${x.id}','cancelled')">إلغاء</button>`:''}
      ${s&&(s.status==='suspended'||s.status==='cancelled')?`<button class="btn-sm btn-ok" onclick="A.setSubStatus('${x.id}','active')">إعادة تفعيل</button>`:''}</td></tr>`;}).join('')}</table></div></div>`;
  }
  /* ---------- Stage 24 (v60) — «لوحة السائق» (owner queue item 3) ----------
     One row per APPROVED driver: full name, vehicle (make / year / plate),
     subscription status (paid until / late / none) and the reward/discipline
     actions — suspend/reactivate, warn, notify, grant a free month,
     commission exemption. Deliberately NO trip counts and NO revenue or
     commission figures on this board (the owner's explicit rule): money
     lives in the revenue report and the commissions register, not here. */
  function driverBoardSubCell(x){
    const s = x.driver.subscription;
    if (!s) return '<span class="badge warn">لا اشتراك — مستحق</span>';
    const days = subDaysLeft(s);
    if (subActive(s)) return `<span class="badge ok">مدفوع حتى ${esc(String(s.end).slice(0,10))}</span>${days !== null && days <= 5 && days >= 0 ? ` <span class="badge warn"> ${days} أيام متبقية</span>` : ''}`;
    return `<span class="badge bad">متأخر — انتهى ${esc(String(s.end).slice(0,10))}</span>`;
  }
  function driverBoardExemptCell(x){
    const until = x.driver.commissionExemptUntil || '';
    if (!until) return '—';
    const today = new Date(); today.setHours(0,0,0,0);
    const end = new Date(until + 'T00:00');
    if (isNaN(end)) return '—';
    return end >= today ? `<span class="badge ok"> معفى حتى ${esc(until.slice(0,10))}</span>` : `<span class="muted">انتهى ${esc(until.slice(0,10))}</span>`;
  }
  function adminDriverBoard(){
    const drivers = state.users.filter(x=>x.driver && x.driver.verification==='approved');
    return `<div class="card"><h2>لوحة السائق — السائقون المعتمدون (${drivers.length})</h2>
    <p class="muted">لكل سائق: اسمه الكامل ومركبته وحالة اشتراكه، مع إجراءات الإيقاف والإنذار والإشعار ومنح شهر مجاني والإعفاء من العمولة كمكافأة. لا تظهر في هذه اللوحة أعداد رحلات ولا مبالغ مالية — المال في تقرير الإيرادات وسجل العمولات.</p>
    ${drivers.length ? `<div class="tbl-wrap"><table><tr><th>السائق</th><th>المركبة</th><th>حالة الاشتراك</th><th>إعفاء العمولة</th><th>إجراءات</th></tr>
    ${drivers.map(x=>{ const v=x.driver.vehicle; const suspended=x.status==='suspended';
      return `<tr><td><b>${esc(x.name)}</b><br><span class="muted">${esc(x.phone||'')}</span>${x.warnings&&x.warnings.length?`<br><span class="badge warn"> ${x.warnings.length} إنذار${x.warnings.length>=3?' — وصل للحد':''}</span>`:''}${suspended?'<br><span class="badge bad"> موقوف</span>':''}</td>
      <td>${v?`${esc(v.make||'—')}${v.year?` — ${esc(String(v.year))}`:''}<br><span class="muted">لوحة ${esc(v.plate||'—')}</span>`:'— لم تُسجَّل مركبة'}</td>
      <td>${driverBoardSubCell(x)}</td>
      <td>${driverBoardExemptCell(x)}</td>
      <td class="row">
        ${suspended?`<button class="btn-sm btn-ok" onclick="A.setUserStatus('${x.id}',false)">✔ إعادة تفعيل</button>`:`<button class="btn-sm btn-bad" onclick="A.setUserStatus('${x.id}',true)"> إيقاف الحساب</button>`}
        <button class="btn-sm btn-ghost" onclick="A.warnUser('${x.id}')"> إضافة إنذار</button>
        <button class="btn-sm btn" onclick="A.openDriverNotify('${x.id}')"> إشعار</button>
        <button class="btn-sm btn" onclick="A.grantFreeMonth('${x.id}')"> منح شهر مجاني</button>
        <span class="row"><input type="date" id="exempt-until-${x.id}" value="${esc((x.driver.commissionExemptUntil||'').slice(0,10))}" aria-label="إعفاء العمولة حتى"><button class="btn-sm btn-accent" onclick="A.setCommissionExemption('${x.id}')"> حفظ الإعفاء</button>${x.driver.commissionExemptUntil?`<button class="btn-sm btn-ghost" onclick="A.clearCommissionExemption('${x.id}')">إلغاء الإعفاء</button>`:''}</span>
        ${ui.notifyFor===x.id?`<span class="row"><input id="notify-text-${x.id}" placeholder="نص الإشعار للسائق…" size="26" maxlength="500"><button class="btn-sm btn-accent" onclick="A.notifyDriver('${x.id}')">إرسال الإشعار</button><button class="btn-sm btn-ghost" data-act="cancelDriverNotify">إلغاء</button></span>`:''}
      </td></tr>`;}).join('')}</table></div>` : '<p class="muted">لا سائقين معتمدين بعد.</p>'}</div>`;
  }
  /* ---------- Stage 24 (v60) — البحث برقم مرجعي (BRK) ----------
     One stable reference per booking: ticketCodeOf() ('BRK-XXXXXX',
     computed from the booking id — the same code on the passenger's
     ticket and the driver's scan screen). The admin types it (dashes
     and spaces are ignored) and gets ONE reference screen: the trip,
     the driver + car, the commission collected, the linked parcels
     (same driver, same route) and the linked complaints (filed by the
     passenger or about the driver). Read-only — nothing here edits. */
  function refNorm(q){ return String(q || '').trim().toUpperCase().replace(/[\s\-–—]/g, ''); }
  function findBookingByRef(q){
    const nq = refNorm(q);
    if (!nq) return null;
    return (state.bookings || []).find(b => refNorm(ticketCodeOf(b)) === nq || String(b.id || '') === String(q || '').trim()) || null;
  }
  function adminRefSearch(){
    const b = ui.refSearched ? findBookingByRef(ui.refQuery) : null;
    const trip = b && b.tripId ? (state.trips || []).find(t => t.id === b.tripId) : null;
    const comm = b ? (state.commissions || []).find(c => c.kind === 'passenger' && c.refId === b.id) : null;
    const parcels = b ? (state.parcels || []).filter(p => p.driverId === b.driverId && p.fromId === b.fromId && p.toId === b.toId) : [];
    const complaints = b ? (state.complaints || []).filter(c => c.userId === b.passengerId || c.userId === b.driverId) : [];
    const drv = b ? state.users.find(u => u.id === b.driverId) : null;
    const commCell = !b ? '' : (comm ? `<b>${comm.amount.toFixed(2)} د.أ</b> <span class="muted">(${esc(comm.refCode || '')} — ${esc(statusAr(comm.status))})</span>`
      : b.is_private ? 'لا عمولة — حجز خاص (بلا عمولة بقرار المالك)'
      : b.status !== 'completed' ? 'تُسجَّل عند إكمال الرحلة'
      : 'لم تُسجَّل عمولة');
    return `<div class="card"><h2>بحث برقم مرجعي (BRK)</h2>
    <p class="muted">أدخل الرقم المرجعي من تذكرة الراكب (مثال: BRK-388268) — الشرطات والمسافات لا تهم.</p>
    <div class="row"><input id="ref-q" placeholder="BRK-…" value="${esc(ui.refQuery || '')}" style="flex:1;min-width:180px"><button class="btn btn-accent" data-act="refSearch"> بحث</button><button class="btn btn-ghost" data-act="refClear">مسح</button></div>
    ${ui.refSearched && !b ? `<p class="muted">لا يوجد حجز بهذا الرقم المرجعي — تأكد من الرقم وحاول مجدداً.</p>` : ''}
    ${b ? `<div class="card"><h2> ${esc(ticketCodeOf(b))} — <span class="badge ${b.status==='completed'?'ok':b.status==='cancelled'?'bad':'warn'}">${statusAr(b.status)}</span></h2>
    <table>
    <tr><th>المسار</th><td>${esc(centerName(b.fromId))} ← ${esc(centerName(b.toId))}</td></tr>
    <tr><th>الموعد</th><td>${fmtDT(b.datetime)}</td></tr>
    ${trip ? `<tr><th>الرحلة المنشورة</th><td>${esc(centerName(trip.fromId))} ← ${esc(centerName(trip.toId))} — ${fmtDT(trip.datetime)} — ${esc(statusAr(trip.status))}</td></tr>` : ''}
    <tr><th>الراكب</th><td>${esc(b.passengerName || '')} — ${esc(b.passengerPhone || '')}</td></tr>
    <tr><th>السائق</th><td>${esc(b.driverName || (drv ? drv.name : ''))} — ${esc(b.driverPhone || (drv ? drv.phone : ''))}</td></tr>
    <tr><th>المركبة</th><td>${drv && drv.driver && drv.driver.vehicle ? `${esc(drv.driver.vehicle.make || '')}${drv.driver.vehicle.year ? ' — ' + esc(String(drv.driver.vehicle.year)) : ''} — لوحة ${esc(drv.driver.vehicle.plate || '')}` : '—'}</td></tr>
    <tr><th>المقاعد</th><td>${esc(String(b.seats || ''))}</td></tr>
    <tr><th>الأجرة</th><td>${b.price_snapshot ? `<b>${Number(b.price_snapshot.total).toFixed(2)} د.أ</b>` : '—'}</td></tr>
    <tr><th>الدفع</th><td>${b.paymentMethod === 'cliq' ? 'كليك' : 'كاش'} — <span class="badge ${paymentSettled(b) ? 'ok' : 'warn'}">${paymentSettled(b) ? 'مؤكد من السائق' : 'بانتظار التأكيد'}</span></td></tr>
    <tr><th>عمولة المنصة</th><td>${commCell}</td></tr>
    </table>
    <h3>الأمانات المرتبطة (نفس السائق ونفس المسار)</h3>
    ${parcels.length ? `<table><tr><th>الأمانة</th><th>المسار</th><th>الحالة</th><th>الأجرة</th></tr>${parcels.map(p => `<tr><td>${esc(p.senderName || '')} ← ${esc(p.receiverName || '')}</td><td>${esc(centerName(p.fromId))} ← ${esc(centerName(p.toId))}</td><td>${esc(statusAr(p.status))}</td><td>${p.price_snapshot ? Number(p.price_snapshot.total).toFixed(2) + ' د.أ' : '—'}</td></tr>`).join('')}</table>` : '<p class="muted">لا أمانات مرتبطة بهذا الحجز.</p>'}
    <h3>الشكاوى المرتبطة (من الراكب أو على السائق)</h3>
    ${complaints.length ? `<table><tr><th>من</th><th>النص</th><th>الحالة</th></tr>${complaints.map(c => `<tr><td>${esc(c.userName || '')}</td><td>${esc(c.text || '')}</td><td><span class="badge ${c.status==='resolved'?'ok':'warn'}">${c.status==='resolved'?'تم الحل':'مفتوحة'}</span></td></tr>`).join('')}</table>` : '<p class="muted">لا شكاوى مرتبطة بهذا الحجز.</p>'}
    </div>` : ''}</div>`;
  }
  /* v67 (Stage 30): the payment's «المرجع» cell in human terms only —
     dues/subscription payments reference the DRIVER (his name), fare
     payments the booking's BRK code or the parcel's human code; the
     raw refId never prints. */
  function paymentRefText(p){
    if (!p) return '—';
    if (p.kind==='dues' || p.kind==='subscription') return esc(userName(p.refId));
    const b = state.bookings.find(x=>x.id===p.refId);
    if (b) return esc(ticketCodeOf(b));
    const pr = state.parcels.find(x=>x.id===p.refId);
    if (pr) return esc(parcelCodeText(pr));
    return '—';
  }
  function adminPayments(){
    const statusCell = p => {
      if (p.status==='pending_driver_confirmation') return '<span class="badge warn">بانتظار تأكيد السائق</span>';
      if (p.status==='pending_admin_confirmation') return '<span class="badge warn">بانتظار تأكيد الإدارة</span>';
      if (p.status==='confirmed') return '<span class="badge ok">مؤكد</span>'+(p.confirmedAt?'<br><span class="muted">'+esc(p.confirmedAt)+' — أكده: '+esc(p.confirmedBy||'')+'</span>':'');
      if (p.status==='rejected') return '<span class="badge bad">مرفوض من الإدارة</span>'+(p.rejectedAt?'<br><span class="muted">'+esc(p.rejectedAt)+' — رفضه: '+esc(p.rejectedBy||'')+'</span>':'');
      return esc(p.status);
    };
    const payRow = (p, withConfirm) => `<tr><td>${esc(p.refCode || '—')}${p.demo?' <span class="badge demo">تجريبي</span>':''}</td><td>${p.kind}</td><td>${paymentRefText(p)}</td><td>${p.amount} د.أ</td><td>${p.method==='cash'?'نقدي':p.method==='cliq'?'CliQ':p.method}</td><td>${statusCell(p)}</td><td>${esc(p.at)}</td><td>${withConfirm && p.status==='pending_admin_confirmation'?`<button class="btn-sm btn-ok" onclick="A.confirmCliqPayment('${p.id}')">تأكيد استلام</button> <button class="btn-sm btn-bad" onclick="A.rejectCliqPayment('${p.id}')">رفض الإعلان</button>`:''}</td></tr>`;
    const head = '<div class="tbl-wrap"><table><tr><th>رقم</th><th>النوع</th><th>المرجع</th><th>المبلغ</th><th>الطريقة</th><th>الحالة</th><th>التاريخ</th><th></th></tr>';
    const p2d = state.payments.filter(p=>p.direction!=='driver_to_platform');
    const d2p = state.payments.filter(p=>p.direction==='driver_to_platform');
    return `<div class="card"><h2>المدفوعات — نموذج برق المالي (قرار المالك 2026-12-04)</h2>
    <div class="notice info"><b>اتجاهان منفصلان تماماً:</b><br>
    ١) <b>الراكب ← السائق:</b> أجرة الرحلة/الأمانة يدفعها الراكب <b>للسائق مباشرة</b> — نقداً، أو CliQ إلى اسم CliQ <b>الخاص بالسائق نفسه</b> (يدخله السائق في ملفه ويظهر للراكب بعد قبول الطلب). تأكيد استلام CliQ هنا يتم من <b>السائق</b> على شاشته — الإدارة لا تؤكد أجور الركاب.<br>
    ٢) <b>السائق ← المنصة:</b> مستحقات برق على السائق (عمولات 0.50 د.أ + اشتراكات) يحوّلها السائق عبر CliQ إلى <b>${esc(platformCliqText())}</b>، ويعلن التحويل من شاشته، وتؤكد <b>الإدارة</b> الاستلام من هذا القسم بعد التحقق. المنصة لا تستلم أجور الرحلات من الركاب، ولا يوجد تكامل CliQ تلقائي، ولا محفظة تحتفظ بأموال العملاء.</div>
    <h3>١) مدفوعات الركاب ← السائقين (أجور رحلات وأمانات)</h3>
    ${head}${p2d.map(p=>payRow(p,false)).join('')}</table></div>
    <h3>٢) مستحقات السائقين ← المنصة (عمولات واشتراكات)</h3>
    ${head}${d2p.map(p=>payRow(p,true)).join('')}</table></div></div>`;
  }
  function adminComplaints(){
    const list=[...state.complaints].sort((a,b)=>((b.urgent?1:0)-(a.urgent?1:0))); // SOS alerts first — they are time-critical
    return `<div class="card"><h2>الشكاوى والدعم — تنبيهات الطوارئ أولاً</h2>${list.length?`<table><tr><th>المستخدم</th><th>النص</th><th>الحالة</th><th></th></tr>
    ${list.map(c=>`<tr><td>${c.urgent?'<span class="badge bad"> بلاغ طوارئ عاجل</span><br>':''}${esc(c.userName)}<br><span class="muted">${esc(c.at)}</span></td><td>${esc(c.text)}</td>
    <td><span class="badge ${c.status==='resolved'?'ok':'warn'}">${c.status==='resolved'?'تم الحل':'مفتوحة'}</span></td>
    <td>${c.status!=='resolved'?`<button class="btn-sm btn-ok" onclick="A.resolveComplaint('${c.id}')">حلّ الشكوى</button>`:''}</td></tr>`).join('')}</table>`:'<p class="muted">لا شكاوى</p>'}</div>`;
  }
  /* ---------- Stage 24 Part B (v61) — reports drill-down ----------
     The «التقارير» KPI cards are tappable: each opens its detail view
     under the grid (tap again to close). Trips detail is trip-by-trip;
     commissions detail is the ledger itself; subscriptions detail is
     the collected subscription payments; passengers detail lists the
     completed passengers. v61 also gives the reports their expenses
     side — the REAL ledger (backend/stage24 s2), loaded lazily like
     the audit rows: platform revenue here = commissions + collected
     subscriptions, and الصافي = that revenue − recorded expenses. */
  function repDrillTrips(){
    const rows = state.bookings.filter(b=>b.status==='completed');
    if (!rows.length) return '<p class="muted">لا رحلات مكتملة بعد.</p>';
    return `<div class="tbl-wrap"><table><tr><th>المرجع</th><th>المسار</th><th>الموعد</th><th>الراكب</th><th>السائق</th><th>الأجرة</th><th>عمولة المنصة</th></tr>
    ${rows.map(b=>`<tr><td>${esc(ticketCodeOf(b))}</td><td>${esc(centerName(b.fromId))} ← ${esc(centerName(b.toId))}</td><td>${fmtDT(b.datetime)}</td><td>${esc(b.passengerName)}</td><td>${esc(b.driverName || userName(b.driverId))}</td><td>${b.price_snapshot ? b.price_snapshot.total + ' د.أ' : '—'}</td><td>${commissionOfBooking(b)} د.أ</td></tr>`).join('')}</table></div>`;
  }
  function repDrillCommissions(){
    if (!state.commissions.length) return '<p class="muted">لا عمولات مسجلة بعد.</p>';
    return `<div class="tbl-wrap"><table><tr><th>رقم</th><th>النوع</th><th>المرجع والمصدر</th><th>السائق</th><th>المبلغ</th><th>التاريخ</th></tr>
    ${state.commissions.map(c=>`<tr><td>${esc(c.refCode || '—')}</td><td>${c.kind==='parcel'?'أمانة':'راكب'}</td><td>${commissionSourceText(c) || '—'}</td><td>${esc(c.driverName || userName(c.driverId))}</td><td>${c.amount} د.أ</td><td>${esc(c.at)}</td></tr>`).join('')}</table></div>`;
  }
  function repDrillSubs(){
    const rows = state.payments.filter(p=>p.kind==='subscription' && ['received','confirmed'].includes(p.status));
    if (!rows.length) return '<p class="muted">لا اشتراكات محصّلة بعد.</p>';
    return `<div class="tbl-wrap"><table><tr><th>السائق</th><th>المبلغ</th><th>الطريقة</th><th>الحالة</th><th>التاريخ</th></tr>
    ${rows.map(p=>`<tr><td>${esc(userName(p.refId))}</td><td>${p.amount} د.أ</td><td>${p.method==='cliq'?'CliQ':'نقدي'}</td><td>${p.status==='confirmed'?'مؤكد':'مستلم'}</td><td>${esc(p.at)}</td></tr>`).join('')}</table></div>`;
  }
  function repDrillPassengers(){
    const rows = state.bookings.filter(b=>b.status==='completed');
    if (!rows.length) return '<p class="muted">لا ركاب مكتملين بعد.</p>';
    return `<div class="tbl-wrap"><table><tr><th>الراكب</th><th>الهاتف</th><th>المسار</th><th>الموعد</th><th>المقاعد</th><th>السائق</th></tr>
    ${rows.map(b=>`<tr><td>${esc(b.passengerName)}</td><td>${esc(b.passengerPhone || '')}</td><td>${esc(centerName(b.fromId))} ← ${esc(centerName(b.toId))}</td><td>${fmtDT(b.datetime)}</td><td>${b.seats}</td><td>${esc(b.driverName || userName(b.driverId))}</td></tr>`).join('')}</table></div>`;
  }
  function repDrillExpenses(){
    if (!expensesLoaded()) return REF.expenses.failed ? '<p class="muted">تعذّر تحميل سجل المصروفات من الخادم.</p>' : '<p class="muted">جارٍ تحميل سجل المصروفات…</p>';
    const rows = REF.expenses.rows || [];
    if (!rows.length) return '<p class="muted">لا مصروفات مسجلة بعد — سجّلها من قسم «المصروفات».</p>';
    return `<div class="tbl-wrap"><table><tr><th>التاريخ</th><th>الفئة</th><th>المبلغ</th><th>ملاحظة</th><th>سجّلها</th></tr>
    ${rows.map(e=>`<tr><td>${esc(String(e.spent_on || '').slice(0,10))}</td><td>${esc(e.category || '')}</td><td>${Number(e.amount || 0).toFixed(2)} د.أ</td><td>${esc(e.note || '—')}</td><td>${esc(userName(e.recorded_by))}</td></tr>`).join('')}</table></div>`;
  }
  function adminReports(){
    const completedB=state.bookings.filter(b=>b.status==='completed');
    const fares=completedB.reduce((a,b)=>a+(b.price_snapshot?b.price_snapshot.total:0),0);
    const delP=state.parcels.filter(p=>p.status==='delivered');
    const comm=state.commissions.reduce((a,c)=>a+c.amount,0);
    const subRev=state.payments.filter(p=>p.kind==='subscription' && ['received','confirmed'].includes(p.status)).reduce((a,p)=>a+p.amount,0); // v61: collected only — the same definition reportModel uses, so the card and its drill-down list always agree
    if (isAdmin() && !expensesLoaded() && !REF.expenses._promise && !REF.expenses.failed) loadExpenses();
    const expTot = expensesLoaded() ? (REF.expenses.rows || []).reduce((a,e)=>a+(Number(e.amount)||0), 0) : null;
    const platformRev = comm + subRev;
    const net = expTot === null ? null : platformRev - expTot;
    const byRoute={}; state.bookings.forEach(b=>{ const k=centerName(b.fromId)+' ← '+centerName(b.toId); byRoute[k]=(byRoute[k]||0)+1; });
    const drillCard = (kind, val, lbl) => `<div class="kpi rep-kpi" onclick="A.repDrill('${kind}')" role="button" tabindex="0"><b>${val}</b><span>${lbl}</span><span class="rep-hint">${ui.repDrill===kind?'إغلاق التفاصيل ▴':'اضغط للتفاصيل ▾'}</span></div>`;
    const drillTitles = { trips:'تفاصيل الرحلات المكتملة — رحلة رحلة', commissions:'تفاصيل إيراد العمولات — سجل العمولات', subs:'تفاصيل إيراد الاشتراكات — الاشتراكات المحصّلة', passengers:'الركاب مكتملو النقل', expenses:'تفاصيل المصروفات — سجل المصروفات' };
    const drillBody = { trips:repDrillTrips, commissions:repDrillCommissions, subs:repDrillSubs, passengers:repDrillPassengers, expenses:repDrillExpenses };
    return `<div class="grid g3">
    ${drillCard('trips', fares.toFixed(2) + ' د.أ', 'أجور رحلات مكتملة (للسائقين)')}
    ${drillCard('commissions', comm.toFixed(2) + ' د.أ', 'إيراد عمولات المنصة')}
    ${drillCard('subs', subRev.toFixed(2) + ' د.أ', 'إيراد الاشتراكات')}
    ${drillCard('passengers', String(completedB.length), 'ركاب مكتملو النقل')}
    <div class="kpi"><b>${delP.length}</b><span>أمانات مسلّمة</span></div>
    <div class="kpi"><b>${state.bookings.filter(b=>b.status==='cancelled').length}</b><span>حجوزات ملغاة</span></div>
    ${drillCard('expenses', expTot === null ? '…' : expTot.toFixed(2) + ' د.أ', 'مصروفات المنصة المسجلة')}
    <div class="kpi"><b>${net === null ? '…' : net.toFixed(2) + ' د.أ'}</b><span>الصافي (إيراد المنصة − المصروفات)</span></div></div>
    ${ui.repDrill && drillBody[ui.repDrill] ? `<div class="card"><h2>${drillTitles[ui.repDrill]}</h2>${drillBody[ui.repDrill]()}</div>` : ''}
    <div class="card"><h2>الطلب حسب المسار</h2>${Object.entries(byRoute).map(([k,v])=>`<p>${esc(k)}: <b>${v}</b></p>`).join('')||'<p class="muted">لا بيانات</p>'}</div>`;
  }
  /* Revenue report (owner v23 «تقرير الرحلات والإيرادات»): every COMPLETED
     passenger trip with its captain, fare, payment method (كاش/كليك) and
     settlement state — a fare counts as settled ONLY when the driver approved
     receipt (payment handshake); otherwise «بانتظار التأكيد». The per-trip
     commission is read from the actual commission record (fallback: the
     current settings rate). The per-driver summary's owed column reads the
     SAME driverDuesOwed() figure the driver's own dues screen shows — this
     report feeds that collection view, it does not replace it. Filters:
     driver select + period (all / today / this month, by trip datetime). */
  /* ---------- Stage 24 Part B (v61) — حالة السائقين (live status) ----------
     Display ONLY — no actions, no controls: drivers are free, not
     employees. A driver is «في رحلة الآن» while he has boarded
     passengers (the count is their seats); «متاح الآن» = approved +
     accepting requests + active subscription + not suspended (the
     dispatch eligibility itself); everyone else is «غير متاح» with the
     plain reason. Management actions live in «لوحة السائق», not here. */
  function driverLiveState(x){
    const boarded = state.bookings.filter(b=>b.driverId===x.id && b.status==='boarded');
    if (boarded.length){
      const pax = boarded.reduce((a,b)=>a+(parseInt(b.seats,10)||1),0);
      return { key:'ontrip', label:' في رحلة الآن', pax, detail: boarded.map(b=>`${centerName(b.fromId)} ← ${centerName(b.toId)}`).join('، ') };
    }
    if (x.status==='suspended') return { key:'off', label:'غير متاح', detail:'موقوف من الإدارة' };
    if (!x.driver || x.driver.verification!=='approved') return { key:'off', label:'غير متاح', detail:'غير معتمد — ' + verificationAr(x.driver ? x.driver.verification : 'pending') };
    if (!subActive(x.driver.subscription)) return { key:'off', label:'غير متاح', detail:'اشتراك غير فعّال' };
    if (!x.driver.accepting) return { key:'off', label:'غير متاح', detail:'أوقف استقبال الطلبات بنفسه' };
    return { key:'available', label:' متاح الآن', detail:'يستقبل الطلبات' };
  }
  function adminLiveStatus(){
    const drivers = state.users.filter(x=>x.driver);
    const rows = drivers.map(x=>({ x, st: driverLiveState(x) }));
    const avail = rows.filter(r=>r.st.key==='available');
    const onTrip = rows.filter(r=>r.st.key==='ontrip');
    const off = rows.filter(r=>r.st.key==='off');
    const paxNow = onTrip.reduce((a,r)=>a+r.st.pax,0);
    const table = (list, extra) => list.length ? `<div class="tbl-wrap"><table><tr><th>السائق</th><th>الهاتف</th><th>المركبة</th><th>الحالة</th>${extra?'<th>الركاب معه الآن</th>':''}<th>تفصيل</th></tr>
    ${list.map(r=>`<tr><td><b>${esc(r.x.name)}</b></td><td>${esc(r.x.phone || '')}</td><td>${driverVehicleText(r.x.id) || '—'}</td><td>${r.st.label}</td>${extra?`<td><b>${r.st.pax}</b></td>`:''}<td>${esc(r.st.detail)}</td></tr>`).join('')}</table></div>` : '<p class="muted">لا أحد في هذه الحالة الآن.</p>';
    return `<div class="grid g4">
    <div class="kpi"><b>${drivers.length}</b><span>كل السائقين المتقدمين</span></div>
    <div class="kpi"><b>${avail.length}</b><span>متاح الآن (يستقبل الطلبات)</span></div>
    <div class="kpi"><b>${onTrip.length}</b><span>في رحلة الآن — معهم ${paxNow} راكب</span></div>
    <div class="kpi"><b>${off.length}</b><span>غير متاح</span></div></div>
    <div class="card"><h2> في رحلة الآن (${onTrip.length})</h2>${table(onTrip, true)}</div>
    <div class="card"><h2> متاح الآن (${avail.length})</h2>${table(avail, false)}</div>
    <div class="card"><h2>غير متاح (${off.length})</h2>${table(off, false)}</div>
    <div class="notice info">صفحة عرض ومتابعة فقط — السائقون أحرار وليسوا موظفين، فلا توجد هنا أي إجراءات؛ الإيقاف والإنذار والمنح والإعفاء من «لوحة السائق».</div>`;
  }
  /* ---------- Stage 24 Part B (v61) — حسابات السائقين (accounting) ----------
     Per-driver accounting for ANY period: presets (اليوم / هذا الأسبوع /
     آخر أسبوعين / هذا الشهر / هذا الربع / نصف السنة / هذه السنة) + a
     custom من–إلى range — the SAME range the «المصروفات» screen uses
     (ui.acct* is shared, so a period picked here is the period there).
     Per driver: completed trips in the period, platform commissions
     accrued in the period (the ledger rows themselves), subscription
     collected in the period, and whether his subscription covers the
     period (مدفوع / غير مدفوع). Totals sit above the per-driver rows. */
  function acctRange(){
    const period = ui.acctPeriod || 'month'; const now = new Date();
    const dayStart = d => { const x = new Date(d); x.setHours(0,0,0,0); return x; };
    const dayEnd = d => { const x = dayStart(d); x.setDate(x.getDate()+1); x.setMilliseconds(-1); return x; };
    const mondayOf = d => { const s = dayStart(d); s.setDate(s.getDate() - ((s.getDay() + 6) % 7)); return s; };
    if (period==='today') return { from: dayStart(now), to: dayEnd(now), label: 'اليوم — ' + chatDateStr(now) };
    if (period==='week'){ const s = mondayOf(now); const e = new Date(s); e.setDate(e.getDate() + 6);
      return { from: s, to: dayEnd(e), label: 'هذا الأسبوع — من ' + chatDateStr(s) + ' إلى ' + chatDateStr(e) }; }
    if (period==='2weeks'){ const s = mondayOf(now); s.setDate(s.getDate() - 7); const e = mondayOf(now); e.setDate(e.getDate() + 6);
      return { from: s, to: dayEnd(e), label: 'آخر أسبوعين — من ' + chatDateStr(s) + ' إلى ' + chatDateStr(e) }; }
    if (period==='month'){ const f = new Date(now.getFullYear(), now.getMonth(), 1); const l = new Date(now.getFullYear(), now.getMonth() + 1, 0);
      return { from: f, to: dayEnd(l), label: 'هذا الشهر — ' + (now.getMonth() + 1) + '/' + now.getFullYear() }; }
    if (period==='quarter'){ const q = Math.floor(now.getMonth() / 3); const f = new Date(now.getFullYear(), q * 3, 1); const l = new Date(now.getFullYear(), q * 3 + 3, 0);
      return { from: f, to: dayEnd(l), label: 'هذا الربع — ' + (q + 1) + '/' + now.getFullYear() }; }
    if (period==='half'){ const h = now.getMonth() < 6 ? 0 : 6; const f = new Date(now.getFullYear(), h, 1); const l = new Date(now.getFullYear(), h + 6, 0);
      return { from: f, to: dayEnd(l), label: (h === 0 ? 'النصف الأول' : 'النصف الثاني') + ' — ' + now.getFullYear() }; }
    if (period==='year'){ const f = new Date(now.getFullYear(), 0, 1); const l = new Date(now.getFullYear(), 11, 31);
      return { from: f, to: dayEnd(l), label: 'هذه السنة — ' + now.getFullYear() }; }
    if (period==='custom'){ const f = ui.acctFrom ? new Date(ui.acctFrom + 'T00:00') : null; const t = ui.acctTo ? dayEnd(new Date(ui.acctTo + 'T00:00')) : null;
      return { from: f, to: t, label: 'فترة مخصصة — من ' + (ui.acctFrom || 'البداية') + ' إلى ' + (ui.acctTo || 'اليوم') }; }
    const f = new Date(now.getFullYear(), now.getMonth(), 1); const l = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    return { from: f, to: dayEnd(l), label: 'هذا الشهر — ' + (now.getMonth() + 1) + '/' + now.getFullYear() };
  }
  function acctInR(ts, range){
    if (!range.from && !range.to) return true;
    if (!ts) return false;
    const d = new Date(String(ts).replace(' ', 'T')); if (isNaN(d)) return false;
    if (range.from && d < range.from) return false;
    if (range.to && d > range.to) return false;
    return true;
  }
  function acctFilterRow(){
    const period = ui.acctPeriod || 'month';
    const opt = (v, lbl) => `<option value="${v}" ${period===v?'selected':''}>${lbl}</option>`;
    return `<div class="row">
    <label>الفترة <select onchange="A.acctFilter('period', this.value)">${opt('today','اليوم')}${opt('week','هذا الأسبوع')}${opt('2weeks','آخر أسبوعين')}${opt('month','هذا الشهر')}${opt('quarter','هذا الربع')}${opt('half','نصف السنة')}${opt('year','هذه السنة')}${opt('custom','فترة مخصصة')}</select></label>
    <label>من <input type="date" value="${esc(ui.acctFrom || '')}" onchange="A.acctFilter('from', this.value)"></label>
    <label>إلى <input type="date" value="${esc(ui.acctTo || '')}" onchange="A.acctFilter('to', this.value)"></label>
    </div>`;
  }
  function driverSubPaidFor(x, range){
    const s = x.driver && x.driver.subscription;
    if (s && s.start && s.end){
      const ss = new Date(String(s.start).slice(0,10) + 'T00:00'), se = new Date(String(s.end).slice(0,10) + 'T00:00');
      if (!isNaN(ss) && !isNaN(se) && (s.status==='active' || s.status==='trial')
        && (!range.to || ss <= range.to) && (!range.from || se >= range.from)) return true;
    }
    return state.payments.some(p=>p.kind==='subscription' && p.refId===x.id && ['received','confirmed'].includes(p.status) && acctInR(p.at, range));
  }
  function adminAccounting(){
    const range = acctRange();
    const drivers = state.users.filter(x=>x.driver);
    const rows = drivers.map(d=>{
      const trips = state.bookings.filter(b=>b.driverId===d.id && b.status==='completed' && acctInR(b.datetime, range));
      const comm = state.commissions.filter(c=>c.driverId===d.id && acctInR(c.at, range)).reduce((a,c)=>a+c.amount,0);
      const subs = state.payments.filter(p=>p.kind==='subscription' && p.refId===d.id && ['received','confirmed'].includes(p.status) && acctInR(p.at, range)).reduce((a,p)=>a+p.amount,0);
      return { d, trips: trips.length, comm: P.round2(comm), subs: P.round2(subs), paid: driverSubPaidFor(d, range) };
    });
    const totTrips = rows.reduce((a,r)=>a+r.trips,0);
    const totComm = P.round2(rows.reduce((a,r)=>a+r.comm,0));
    const totSubs = P.round2(rows.reduce((a,r)=>a+r.subs,0));
    const paidCount = rows.filter(r=>r.paid).length;
    return `<div class="card"><h2>حسابات السائقين — ${esc(range.label)}</h2>
    ${acctFilterRow()}
    <div class="grid g4" style="margin-top:10px">
    <div class="kpi"><b>${totTrips}</b><span>رحلات مكتملة في الفترة</span></div>
    <div class="kpi"><b>${totComm.toFixed(2)} د.أ</b><span>عمولات مستحقة على السائقين في الفترة</span></div>
    <div class="kpi"><b>${totSubs.toFixed(2)} د.أ</b><span>اشتراكات محصّلة في الفترة</span></div>
    <div class="kpi"><b>${paidCount} / ${rows.length}</b><span>سائقون دافعو الاشتراك عن الفترة</span></div></div>
    ${rows.length?`<div class="tbl-wrap"><table><tr><th>السائق</th><th>رحلات مكتملة</th><th>عمولات مستحقة عليه في الفترة</th><th>اشتراك محصّل منه في الفترة</th><th>اشتراك الفترة</th></tr>
    ${rows.map(r=>`<tr><td>${esc(r.d.name)}<br><span class="muted">${esc(r.d.phone || '')}</span></td><td>${r.trips}</td><td>${r.comm.toFixed(2)} د.أ</td><td>${r.subs.toFixed(2)} د.أ</td><td>${r.paid?'<span class="badge ok">مدفوع</span>':'<span class="badge bad">غير مدفوع</span>'}</td></tr>`).join('')}</table></div>`:'<p class="muted">لا سائقين بعد.</p>'}
    <p class="muted">«اشتراك الفترة: مدفوع» تعني أن اشتراكه يغطي الفترة (أو دُفع عنه اشتراك خلالها). العمولات هنا هي عمولات الفترة نفسها من سجل العمولات؛ الرصيد الكلي المستحق على السائق الآن في «سجل العمولات» وشاشة مستحقاته.</p></div>`;
  }
  /* ---------- Stage 24 Part B (v61) — طلبات السيارة المباشرة ----------
     Direct car requests («اطلب سيارة») are bookings with NO published
     trip (tripId empty) — until now they sat invisibly inside the
     general bookings table. This section is theirs alone, bucketed by
     where the request stands: awaiting a driver, accepted/running,
     ended with no driver, completed, cancelled. */
  function adminDirectRequests(){
    const direct = state.bookings.filter(b=>!b.tripId);
    const buckets = [
      ['awaiting', ' بانتظار قبول سائق', ['pending_dispatch','pending_quote','assigned','awaiting_driver']],
      ['active', ' مقبولة / جارية', ['accepted','boarded']],
      ['nodriver', ' انتهت بدون سائق', ['no_driver','expired']],
      ['done', ' مكتملة', ['completed']],
      ['dead', 'ملغاة', ['cancelled','no_show']],
    ];
    const inBucket = (b, st) => st.includes(b.status);
    const counts = {}; buckets.forEach(([k, , st]) => { counts[k] = direct.filter(b=>inBucket(b, st)).length; });
    const f = ui.directFilter || 'all';
    const shown = f==='all' ? direct : direct.filter(b=>inBucket(b, (buckets.find(x=>x[0]===f) || [])[2] || []));
    const chip = (k, lbl, n) => `<button class="btn-sm ${f===k?'btn-accent':'btn-ghost'}" onclick="A.directFilter('${k}')">${lbl} (${n})</button>`;
    return `<div class="card"><h2>طلبات السيارة المباشرة (${direct.length})</h2>
    <p class="muted">طلبات «اطلب سيارة» — طلبات مباشرة من الركاب بلا رحلة منشورة، منفصلة هنا عن حجوزات الرحلات المنشورة في قسم «الحجوزات».</p>
    <div class="row">${chip('all','الكل', direct.length)}${buckets.map(([k, lbl])=>chip(k, lbl, counts[k])).join('')}</div>
    ${shown.length?`<div class="tbl-wrap"><table><tr><th>المرجع</th><th>الراكب</th><th>المسار</th><th>الموعد</th><th>مقاعد</th><th>السائق</th><th>الأجرة</th><th>الحالة</th></tr>
    ${shown.map(b=>`<tr><td>${esc(ticketCodeOf(b))}</td><td>${esc(b.passengerName)}<br><span class="muted">${esc(b.passengerPhone || '')}</span></td><td>${esc(centerName(b.fromId))} ← ${esc(centerName(b.toId))}</td><td>${fmtDT(b.datetime)}</td><td>${b.seats}</td><td>${b.driverId?esc(b.driverName || userName(b.driverId)):'—'}</td><td>${b.price_snapshot?b.price_snapshot.total+' د.أ':'—'}</td><td>${statusTracksHtml(b)}</td></tr>`).join('')}</table></div>`:'<p class="muted">لا طلبات مباشرة في هذه الحالة.</p>'}</div>`;
  }
  /* ---------- Stage 24 Part B (v61) — المصروفات (expense ledger) ----------
     The platform's OWN expenses (owner decision 2026-12-07: «اه اعمل
     سجل مصروفات») — a real admin-only ledger in the expenses table
     (backend/stage24 s2). Reads are the lazy REF.expenses load; writes
     go ONLY through the admin_add_expense / admin_delete_expense RPCs.
     The period filter is the accounting one (ui.acct* / acctRange), so
     a period means the same dates everywhere in «المالية». */
  function adminExpenses(){
    if (!isAdmin()) return `<div class="card"><h2>المصروفات</h2><p class="muted">سجل المصروفات متاح لمدير النظام فقط.</p></div>`;
    if (!expensesLoaded()){
      if (!REF.expenses._promise) loadExpenses();
      if (REF.expenses.failed) return `<div class="card"><h2>المصروفات</h2><p class="muted">تعذّر تحميل سجل المصروفات من الخادم — جارٍ إعادة المحاولة عند فتح الشاشة من جديد. إن استمرت المشكلة فتأكد أن قسم s2 مطبّق على الخادم.</p></div>`;
      return `<div class="card"><h2>المصروفات</h2><p class="muted">جارٍ تحميل سجل المصروفات…</p></div>`;
    }
    const range = acctRange();
    const rows = (REF.expenses.rows || []).filter(e=>acctInR(e.spent_on, range));
    const tot = P.round2(rows.reduce((a,e)=>a+(Number(e.amount)||0), 0));
    const today = chatDateStr(new Date());
    return `<div class="card"><h2>سجل المصروفات — ${esc(range.label)}</h2>
    ${acctFilterRow()}
    <form onsubmit="A.addExpense(event)"><div class="grid g4" style="margin-top:10px">
    <div><label>المبلغ (د.أ)</label><input id="exp-amount" type="number" step="0.01" min="0.01" required placeholder="0.00"></div>
    <div><label>الفئة</label><select id="exp-category">${EXPENSE_CATEGORIES.map(c=>`<option value="${esc(c)}">${esc(c)}</option>`).join('')}</select></div>
    <div><label>التاريخ</label><input id="exp-date" type="date" value="${today}"></div>
    <div><label>ملاحظة (اختيارية)</label><input id="exp-note" maxlength="500" placeholder="بيان المصروف…"></div>
    </div><p><button class="btn-accent"> إضافة مصروف</button></p></form>
    ${rows.length?`<div class="tbl-wrap"><table><tr><th>التاريخ</th><th>الفئة</th><th>المبلغ</th><th>ملاحظة</th><th>سجّلها</th><th>إجراء</th></tr>
    ${rows.map(e=>`<tr><td>${esc(String(e.spent_on || '').slice(0,10))}</td><td>${esc(e.category || '')}</td><td><b>${Number(e.amount || 0).toFixed(2)} د.أ</b></td><td>${esc(e.note || '—')}</td><td>${esc(userName(e.recorded_by))}</td>
    <td><button class="btn-sm btn-bad" onclick="A.deleteExpense('${esc(e.app_id)}')">${ui.armed['delexp:'+e.app_id]?'متأكد؟ تأكيد الحذف النهائي':' حذف'}</button></td></tr>`).join('')}
    <tr><th colspan="2">مجموع مصروفات الفترة (${rows.length})</th><th>${tot.toFixed(2)} د.أ</th><th colspan="3"></th></tr></table></div>`:'<p class="muted">لا مصروفات مسجلة في هذه الفترة.</p>'}
    <p class="muted">المصروفات مصروفات المنصة نفسها (تسويق، اشتراكات تقنية، …) — لا علاقة لها بأجور الركاب التي تذهب للسائقين مباشرة. الحذف نهائي بقرار المالك، ويُوثَّق في سجل العمليات.</p></div>`;
  }
  function commissionOfBooking(b){
    const c = (state.commissions||[]).find(x=>x.kind==='passenger' && x.refId===b.id);
    return c ? c.amount : P.commissionFor('passenger', Math.max(1, parseInt(b.seats, 10) || 1), S()); // v32: fallback matches the per-seat accrual (C3)
  }
  function commissionOfParcel(p){
    const c = (state.commissions||[]).find(x=>x.kind==='parcel' && x.refId===p.id);
    return c ? c.amount : P.commissionFor('parcel', 1, S());
  }
  /* ---------- Reports upgrade (v28) ----------
     ONE model feeds the on-screen report AND both exports, so the PDF/Excel
     can never disagree with what the admin sees. Filters: period presets
     (اليوم / هذا الأسبوع / هذا الشهر / كل الفترات) + a custom من–إلى range
     (two date inputs — picking either date switches the preset to «مخصصة»)
     + the driver selector. Trips are dated by their trip datetime; parcels
     by their delivery timestamp; subscription income by the payment date. */
  function revRange(){
    const period = ui.revPeriod || 'all'; const now = new Date();
    const dayStart = d => { const x = new Date(d); x.setHours(0,0,0,0); return x; };
    const dayEnd = d => { const x = dayStart(d); x.setDate(x.getDate()+1); x.setMilliseconds(-1); return x; };
    if (period==='today') return { from: dayStart(now), to: dayEnd(now), label: 'اليوم — ' + chatDateStr(now) };
    if (period==='week'){ const s = dayStart(now); s.setDate(s.getDate() - ((s.getDay() + 6) % 7)); // الأسبوع يبدأ الاثنين
      const e = new Date(s); e.setDate(e.getDate() + 6);
      return { from: s, to: dayEnd(e), label: 'هذا الأسبوع — من ' + chatDateStr(s) + ' إلى ' + chatDateStr(e) }; }
    if (period==='month'){ const f = new Date(now.getFullYear(), now.getMonth(), 1); const l = new Date(now.getFullYear(), now.getMonth() + 1, 0);
      return { from: f, to: dayEnd(l), label: 'هذا الشهر — ' + (now.getMonth() + 1) + '/' + now.getFullYear() }; }
    if (period==='custom'){ const f = ui.revFrom ? new Date(ui.revFrom + 'T00:00') : null; const t = ui.revTo ? dayEnd(new Date(ui.revTo + 'T00:00')) : null;
      return { from: f, to: t, label: 'فترة مخصصة — من ' + (ui.revFrom || 'البداية') + ' إلى ' + (ui.revTo || 'اليوم') }; }
    return { from: null, to: null, label: 'كل الفترات' };
  }
  function reportModel(){
    const range = revRange();
    const drvSel = ui.revDriver || '';
    const inR = (ts) => { if (!range.from && !range.to) return true;
      if (!ts) return false;
      const d = new Date(String(ts).replace(' ', 'T')); if (isNaN(d)) return false;
      if (range.from && d < range.from) return false;
      if (range.to && d > range.to) return false;
      return true; };
    const sum = (list, fn) => P.round2(list.reduce((a,x)=>a+fn(x), 0));
    const trips = state.bookings.filter(b=>b.status==='completed' && b.price_snapshot && inR(b.datetime) && (!drvSel || b.driverId===drvSel));
    const parcels = state.parcels.filter(p=>p.status==='delivered' && p.price_snapshot && inR(p.deliveryProof && p.deliveryProof.at) && (!drvSel || p.driverId===drvSel));
    const subs = state.payments.filter(p=>p.kind==='subscription' && ['received','confirmed'].includes(p.status) && inR(p.at) && (!drvSel || p.refId===drvSel));
    const tripComm = sum(trips, b=>commissionOfBooking(b));
    const parcelComm = sum(parcels, p=>commissionOfParcel(p));
    const kpis = { trips: trips.length, parcels: parcels.length,
      fares: P.round2(sum(trips, b=>b.price_snapshot.total) + sum(parcels, p=>p.price_snapshot.total)),
      cash: P.round2(sum(trips.filter(b=>b.paymentMethod!=='cliq'), b=>b.price_snapshot.total) + sum(parcels, p=>p.price_snapshot.total)),
      cliq: sum(trips.filter(b=>b.paymentMethod==='cliq'), b=>b.price_snapshot.total),
      commissions: P.round2(tripComm + parcelComm),
      subscriptions: sum(subs, p=>p.amount),
      settledFare: sum(trips.filter(paymentSettled), b=>b.price_snapshot.total) };
    /* v61 (Stage 24 Part B): the expenses side of the same model — the
       REAL ledger rows (REF.expenses, loaded lazily by the admin
       screens) inside the SAME range, so the screen, the PDF and the
       Excel can never disagree. Platform revenue = commissions +
       collected subscriptions (fares belong to the drivers, never to
       the platform); الصافي = that revenue − the period's expenses.
       Before the ledger loads, expenses read as an empty list. */
    const exps = (expensesLoaded() ? (REF.expenses.rows || []) : []).filter(e=>inR(e.spent_on));
    kpis.expenses = sum(exps, e=>Number(e.amount) || 0);
    kpis.revenueTotal = P.round2(kpis.commissions + kpis.subscriptions);
    kpis.net = P.round2(kpis.revenueTotal - kpis.expenses);
    const byDriver = drvSel ? [] : state.users.filter(x=>x.driver).map(d=>{
      const mt = trips.filter(b=>b.driverId===d.id), mp = parcels.filter(p=>p.driverId===d.id);
      if (!mt.length && !mp.length) return null;
      return { d, name: d.name, trips: mt.length, parcels: mp.length,
        fares: P.round2(sum(mt, b=>b.price_snapshot.total) + sum(mp, p=>p.price_snapshot.total)),
        cash: P.round2(sum(mt.filter(b=>b.paymentMethod!=='cliq'), b=>b.price_snapshot.total) + sum(mp, p=>p.price_snapshot.total)),
        cliq: sum(mt.filter(b=>b.paymentMethod==='cliq'), b=>b.price_snapshot.total),
        comm: P.round2(sum(mt, b=>commissionOfBooking(b)) + sum(mp, p=>commissionOfParcel(p))),
        owed: driverDuesOwed(d.id) }; }).filter(Boolean);
    const now = new Date(); const gp = ammanParts(now); // v63: the report's issue stamp is the Amman wall time (was device-local getters)
    return { title: 'تقرير الرحلات والإيرادات', periodLabel: range.label,
      driverLabel: drvSel ? userName(drvSel) : 'كل الكباتن',
      generatedText: gp.y + '-' + gp.mo + '-' + gp.d + ' ' + gp.h + ':' + gp.mi,
      trips, parcels, expenses: exps, kpis, byDriver };
  }
  /* Excel export = CSV with a UTF-8 BOM (opens natively in Excel with the
     Arabic intact). The header block (brand / title / period / driver /
     generated-at) is part of the file, exactly like the PDF's first page. */
  function buildReportCsv(model){
    const q = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const row = cells => cells.map(q).join(',');
    const L = [];
    L.push(q('بَرق | BARQ'));
    L.push(q(model.title));
    L.push(row(['الفترة', model.periodLabel]));
    L.push(row(['الكابتن', model.driverLabel]));
    L.push(row(['تاريخ الإنشاء', model.generatedText]));
    L.push('');
    L.push(row(['المؤشر', 'القيمة']));
    L.push(row(['رحلات مكتملة', model.kpis.trips]));
    L.push(row(['أمانات مسلّمة', model.kpis.parcels]));
    L.push(row(['مجموع الأجور (د.أ)', model.kpis.fares]));
    L.push(row(['كاش (د.أ)', model.kpis.cash]));
    L.push(row(['كليك (د.أ)', model.kpis.cliq]));
    L.push(row(['عمولات المنصة (د.أ)', model.kpis.commissions]));
    L.push(row(['اشتراكات محصّلة في الفترة (د.أ)', model.kpis.subscriptions]));
    L.push(row(['مصروفات الفترة (د.أ)', model.kpis.expenses]));
    L.push(row(['إيرادات المنصة — عمولات + اشتراكات (د.أ)', model.kpis.revenueTotal]));
    L.push(row(['الصافي (د.أ)', model.kpis.net]));
    L.push('');
    L.push(q('الرحلات المكتملة'));
    L.push(row(['التاريخ', 'المسار', 'الراكب', 'الكابتن', 'الأجرة (د.أ)', 'الدفع', 'حالة الدفع', 'عمولة المنصة (د.أ)']));
    model.trips.forEach(b => L.push(row([String(b.datetime).replace('T', ' '), centerName(b.fromId) + ' ← ' + centerName(b.toId), b.passengerName, b.driverName || userName(b.driverId), b.price_snapshot.total, b.paymentMethod === 'cliq' ? 'كليك' : 'كاش', paymentSettled(b) ? 'مؤكد من السائق' : 'بانتظار التأكيد', commissionOfBooking(b)])));
    L.push('');
    L.push(q('الأمانات المسلّمة'));
    L.push(row(['التاريخ', 'المسار', 'المرسل', 'السائق', 'الأجرة (د.أ)', 'عمولة المنصة (د.أ)', 'الحالة']));
    model.parcels.forEach(p => L.push(row([p.deliveryProof ? String(p.deliveryProof.at).replace('T', ' ') : '', centerName(p.fromId) + ' ← ' + centerName(p.toId), p.senderName, userName(p.driverId), p.price_snapshot.total, commissionOfParcel(p), 'تم التسليم'])));
    L.push('');
    L.push(q('مصروفات الفترة'));
    L.push(row(['التاريخ', 'الفئة', 'المبلغ (د.أ)', 'ملاحظة', 'سجّلها']));
    (model.expenses || []).forEach(e => L.push(row([String(e.spent_on || '').slice(0, 10), e.category || '', Number(e.amount || 0), e.note || '', userName(e.recorded_by)])));
    if (model.byDriver.length){
      L.push('');
      L.push(q('ملخص الكباتن'));
      L.push(row(['الكابتن', 'رحلات مكتملة', 'أمانات مسلّمة', 'مجموع الأجور (د.أ)', 'كاش (د.أ)', 'كليك (د.أ)', 'عمولات المنصة (د.أ)', 'المستحق عليه للمنصة الآن (د.أ)']));
      model.byDriver.forEach(r => L.push(row([r.name, r.trips, r.parcels, r.fares, r.cash, r.cliq, r.comm, r.owed.toFixed(2)])));
    }
    return '\uFEFF' + L.join('\r\n'); // UTF-8 BOM so Excel reads the Arabic correctly
  }
  /* ---------- Drawn-canvas PDF (the association app's proven pattern) ----------
     Pages are DRAWN on canvas (Arabic renders exactly as on screen — no font
     embedding problem), each page is JPEG-encoded, and the images are
     assembled into a minimal PDF 1.3 file by the hand-rolled writer below.
     Every page carries the report header (brand + title + period +
     generated-at) and a footer with the page number. */
  const PDF_FONT = '"IBM Plex Sans Arabic", Tahoma, Arial, sans-serif';
  const PDF_NL = String.fromCharCode(10);
  function imagesToPdfBlob(images){
    const enc = new TextEncoder(); const parts = []; let len = 0;
    const push = d => { const b = typeof d === 'string' ? enc.encode(d) : d; parts.push(b); len += b.length; };
    const offsets = []; const PW = 595.28, PH = 841.89;
    push('%PDF-1.3' + PDF_NL); offsets[1] = len;
    push('1 0 obj' + PDF_NL + '<< /Type /Catalog /Pages 2 0 R >>' + PDF_NL + 'endobj' + PDF_NL);
    const kids = images.map((_, i) => (3 + i * 3) + ' 0 R').join(' '); offsets[2] = len;
    push('2 0 obj' + PDF_NL + '<< /Type /Pages /Kids [' + kids + '] /Count ' + images.length + ' >>' + PDF_NL + 'endobj' + PDF_NL);
    images.forEach((im, i) => { const pageObj = 3 + i * 3, contObj = 4 + i * 3, imgObj = 5 + i * 3; offsets[pageObj] = len;
      push(pageObj + ' 0 obj' + PDF_NL + '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + PW + ' ' + PH + '] /Resources << /XObject << /Im' + i + ' ' + imgObj + ' 0 R >> >> /Contents ' + contObj + ' 0 R >>' + PDF_NL + 'endobj' + PDF_NL);
      const stream = 'q ' + PW + ' 0 0 ' + PH + ' 0 0 cm /Im' + i + ' Do Q'; offsets[contObj] = len;
      push(contObj + ' 0 obj' + PDF_NL + '<< /Length ' + stream.length + ' >>' + PDF_NL + 'stream' + PDF_NL + stream + PDF_NL + 'endstream' + PDF_NL + 'endobj' + PDF_NL); offsets[imgObj] = len;
      push(imgObj + ' 0 obj' + PDF_NL + '<< /Type /XObject /Subtype /Image /Width ' + im.w + ' /Height ' + im.h + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + im.bytes.length + ' >>' + PDF_NL + 'stream' + PDF_NL);
      push(im.bytes); push(PDF_NL + 'endstream' + PDF_NL + 'endobj' + PDF_NL); });
    const xrefPos = len; const n = 3 + images.length * 3;
    let xref = 'xref' + PDF_NL + '0 ' + n + PDF_NL + '0000000000 65535 f ' + PDF_NL;
    for (let i = 1; i < n; i++) xref += String(offsets[i]).padStart(10, '0') + ' 00000 n ' + PDF_NL;
    push(xref); push('trailer' + PDF_NL + '<< /Size ' + n + ' /Root 1 0 R >>' + PDF_NL + 'startxref' + PDF_NL + xrefPos + PDF_NL + '%%EOF');
    return new Blob(parts, { type: 'application/pdf' });
  }
  function canvasJpeg(cv){
    const durl = cv.toDataURL('image/jpeg', 0.92); const b64 = durl.split(',')[1];
    const bin = atob(b64); const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return { bytes, w: cv.width, h: cv.height };
  }
  function pdfFitFont(ctx, text, maxW, basePx, bold){
    let s = basePx;
    const set = () => { ctx.font = (bold ? 'bold ' : '') + s + 'px ' + PDF_FONT; };
    set();
    while (s > 15 && ctx.measureText(text).width > maxW){ s -= 2; set(); }
    if (ctx.measureText(text).width > maxW){ let t = text; while (t.length && ctx.measureText(t + '…').width > maxW) t = t.slice(0, -1); return t + '…'; }
    return text;
  }
  function drawReportPages(model){
    const W = 1240, H = 1754, M = 70, TW = W - 2 * M;
    const pages = []; let cv = null, ctx = null, y = 0;
    const header = (first) => {
      ctx.fillStyle = '#111111'; ctx.textAlign = 'center'; ctx.direction = 'rtl';
      ctx.font = 'bold ' + (first ? 46 : 28) + 'px ' + PDF_FONT;
      ctx.fillText('بَرق | BARQ', W / 2, first ? 110 : 62);
      ctx.fillStyle = '#111111'; ctx.font = (first ? '30px ' : '22px ') + PDF_FONT;
      ctx.fillText(model.title, W / 2, first ? 162 : 98);
      ctx.fillStyle = '#555'; ctx.font = '23px ' + PDF_FONT;
      ctx.fillText('الفترة: ' + model.periodLabel + ' — الكابتن: ' + model.driverLabel, W / 2, first ? 202 : 130);
      ctx.fillStyle = '#777'; ctx.font = '21px ' + PDF_FONT;
      ctx.fillText('أُنشئ بتاريخ: ' + model.generatedText, W / 2, first ? 238 : 160);
      ctx.strokeStyle = '#F4C430'; ctx.lineWidth = first ? 3 : 2;
      ctx.beginPath(); ctx.moveTo(M, first ? 268 : 182); ctx.lineTo(W - M, first ? 268 : 182); ctx.stroke();
      y = first ? 322 : 226;
    };
    const footer = () => { ctx.font = '20px ' + PDF_FONT; ctx.fillStyle = '#999'; ctx.textAlign = 'center'; ctx.direction = 'rtl';
      ctx.fillText('تم إنشاء هذا التقرير آلياً من نظام برق', W / 2, H - 52); };
    const newPage = (first) => {
      cv = document.createElement('canvas'); cv.width = W; cv.height = H;
      ctx = cv.getContext && cv.getContext('2d');
      if (!ctx) return false;
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W, H); ctx.direction = 'rtl';
      header(first); pages.push(cv); return true;
    };
    const headerRow = (sec) => {
      ctx.fillStyle = '#111111'; ctx.fillRect(M, y, TW, 52);
      let re = W - M; ctx.fillStyle = '#ffffff'; ctx.textAlign = 'right';
      sec.head.forEach((hd, i) => { const cw = TW * sec.colW[i];
        ctx.fillText(pdfFitFont(ctx, String(hd), cw - 22, 24, true), re - 12, y + 35); re -= cw; });
      y += 52;
    };
    const drawRow = (cells, sec, opts) => { opts = opts || {};
      if (opts.zebra){ ctx.fillStyle = '#F5F5F5'; ctx.fillRect(M, y, TW, 46); }
      if (opts.foot){ ctx.fillStyle = '#FBF3D3'; ctx.fillRect(M, y, TW, 46); }
      let re = W - M; ctx.fillStyle = '#111111'; ctx.textAlign = 'right';
      cells.forEach((c, i) => { const cw = TW * sec.colW[i];
        ctx.fillText(pdfFitFont(ctx, String(c), cw - 22, 23, !!opts.bold), re - 12, y + 31); re -= cw; });
      ctx.strokeStyle = opts.foot ? '#F4C430' : '#E3E3E3'; ctx.lineWidth = opts.foot ? 3 : 1;
      ctx.beginPath(); ctx.moveTo(M, y + 46); ctx.lineTo(W - M, y + 46); ctx.stroke(); y += 46;
    };
    const sections = [];
    sections.push({ heading: 'ملخص الفترة', head: ['المؤشر', 'القيمة'], colW: [0.6, 0.4], rows: [
      ['رحلات مكتملة', String(model.kpis.trips)], ['أمانات مسلّمة', String(model.kpis.parcels)],
      ['مجموع الأجور', model.kpis.fares + ' د.أ'], ['كاش', model.kpis.cash + ' د.أ'], ['كليك', model.kpis.cliq + ' د.أ'],
      ['عمولات المنصة', model.kpis.commissions + ' د.أ'], ['اشتراكات محصّلة في الفترة', model.kpis.subscriptions + ' د.أ'],
      ['مصروفات الفترة', model.kpis.expenses + ' د.أ'], ['إيرادات المنصة (عمولات + اشتراكات)', model.kpis.revenueTotal + ' د.أ'], ['الصافي', model.kpis.net + ' د.أ'] ] });
    sections.push({ heading: 'الرحلات المكتملة (' + model.trips.length + ')',
      head: ['التاريخ', 'المسار', 'الراكب', 'الكابتن', 'الأجرة', 'الدفع', 'حالة الدفع', 'العمولة'],
      colW: [0.14, 0.17, 0.12, 0.12, 0.10, 0.08, 0.15, 0.12],
      rows: model.trips.length ? model.trips.map(b => [String(b.datetime).replace('T', ' '), centerName(b.fromId) + ' ← ' + centerName(b.toId), b.passengerName, b.driverName || userName(b.driverId), b.price_snapshot.total + ' د.أ', b.paymentMethod === 'cliq' ? 'كليك' : 'كاش', paymentSettled(b) ? 'مؤكد من السائق' : 'بانتظار التأكيد', commissionOfBooking(b) + ' د.أ'])
        : [['لا رحلات مكتملة ضمن هذا التصفية', '', '', '', '', '', '', '']],
      footRow: ['المجموع', '', '', '', model.trips.reduce((a, b) => a + b.price_snapshot.total, 0).toFixed(2) + ' د.أ', '', 'مُسوّاة: ' + model.kpis.settledFare + ' د.أ', model.trips.reduce((a, b) => a + commissionOfBooking(b), 0).toFixed(2) + ' د.أ'] });
    sections.push({ heading: 'الأمانات المسلّمة (' + model.parcels.length + ')',
      head: ['التاريخ', 'المسار', 'المرسل', 'السائق', 'الأجرة', 'العمولة', 'الحالة'],
      colW: [0.15, 0.20, 0.15, 0.15, 0.11, 0.11, 0.13],
      rows: model.parcels.length ? model.parcels.map(p => [p.deliveryProof ? String(p.deliveryProof.at).replace('T', ' ') : '', centerName(p.fromId) + ' ← ' + centerName(p.toId), p.senderName, userName(p.driverId), p.price_snapshot.total + ' د.أ', commissionOfParcel(p) + ' د.أ', 'تم التسليم'])
        : [['لا أمانات مسلّمة ضمن هذا التصفية', '', '', '', '', '', '']] });
    sections.push({ heading: 'مصروفات الفترة (' + (model.expenses || []).length + ')',
      head: ['التاريخ', 'الفئة', 'المبلغ', 'ملاحظة', 'سجّلها'],
      colW: [0.16, 0.24, 0.14, 0.26, 0.20],
      rows: (model.expenses || []).length ? (model.expenses || []).map(e => [String(e.spent_on || '').slice(0, 10), e.category || '', Number(e.amount || 0).toFixed(2) + ' د.أ', e.note || '—', userName(e.recorded_by)])
        : [['لا مصروفات مسجلة ضمن هذا التصفية', '', '', '', '']],
      footRow: ['المجموع', '', model.kpis.expenses + ' د.أ', '', ''] });
    if (model.byDriver.length) sections.push({ heading: 'ملخص الكباتن',
      head: ['الكابتن', 'رحلات', 'أمانات', 'مجموع الأجور', 'عمولات المنصة', 'المستحق عليه الآن'],
      colW: [0.22, 0.10, 0.10, 0.18, 0.18, 0.22],
      rows: model.byDriver.map(r => [r.name, String(r.trips), String(r.parcels), r.fares + ' د.أ', r.comm + ' د.أ', r.owed.toFixed(2) + ' د.أ']) });
    if (!newPage(true)) return [];
    sections.forEach(sec => {
      if (y + 170 > H - 110){ footer(); if (!newPage(false)) return; }
      ctx.fillStyle = '#111111'; ctx.font = 'bold 30px ' + PDF_FONT; ctx.textAlign = 'right';
      ctx.fillText(sec.heading, W - M, y + 10); y += 34;
      headerRow(sec);
      sec.rows.forEach((r, ri) => { if (y + 46 > H - 110){ footer(); newPage(false); headerRow(sec); } drawRow(r, sec, { zebra: ri % 2 === 1 }); });
      if (sec.footRow) drawRow(sec.footRow, sec, { bold: true, foot: true });
      y += 30;
    });
    footer();
    pages.forEach((c, i) => { const c2 = c.getContext('2d'); c2.font = '20px ' + PDF_FONT; c2.fillStyle = '#999'; c2.textAlign = 'left'; c2.direction = 'ltr'; c2.fillText((i + 1) + ' / ' + pages.length, 70, H - 52); });
    return pages;
  }
  function buildReportPdfBlob(model){
    const pages = drawReportPages(model);
    if (!pages.length) return null;
    try { return imagesToPdfBlob(pages.map(canvasJpeg)); } catch(e){ return null; }
  }
  /* Share-sheet first (iOS/Android PWA), download fallback — the same
     delivery pattern as the association app's reports. Fully guarded: in
     environments without share/download APIs it simply does nothing. */
  function shareFileBlob(blob, fname){
    try {
      const file = (typeof File !== 'undefined') ? new File([blob], fname, { type: blob.type }) : null;
      if (file && typeof navigator !== 'undefined' && navigator.canShare && navigator.canShare({ files: [file] })){
        navigator.share({ files: [file], title: fname }).catch(() => {});
        return;
      }
    } catch(e){}
    try {
      if (typeof URL === 'undefined' || !URL.createObjectURL) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = fname;
      if (document.body && document.body.appendChild) document.body.appendChild(a);
      if (a.click) a.click();
      if (a.remove) a.remove();
      setTimeout(() => { try { URL.revokeObjectURL(a.href); } catch(e){} }, 4000);
    } catch(e){}
  }
  function adminRevenue(){
    const period = ui.revPeriod || 'all', drvSel = ui.revDriver || '';
    if (isAdmin() && !expensesLoaded() && !REF.expenses._promise && !REF.expenses.failed) loadExpenses(); // v61 (Stage 24 Part B): the report's expenses side reads the real ledger
    const model = reportModel();
    const rows = model.trips;
    const sum = (list, fn) => P.round2(list.reduce((a,b)=>a+fn(b), 0));
    const totFare = sum(rows, b=>b.price_snapshot.total);
    const totComm = sum(rows, b=>commissionOfBooking(b));
    const settledFare = model.kpis.settledFare;
    const drivers = state.users.filter(x=>x.driver);
    const byDriver = model.byDriver;
    return `<div class="card"><div class="report-head"><img src="logo-original.png" alt="بَرق | BARQ" class="report-logo"><div class="report-head-t"><div class="report-title">بَرق | BARQ — تقرير الرحلات والإيرادات</div>
    <div class="muted">الفترة: ${esc(model.periodLabel)} — الكابتن: ${esc(model.driverLabel)} — أُنشئ بتاريخ: ${esc(model.generatedText)}</div></div>
    <span class="row"><button class="btn-sm btn" data-act="exportReportPdf"> طباعة / PDF</button><button class="btn-sm btn" data-act="exportReportExcel"> Excel</button></span></div>
    <p class="muted">كل رحلة مكتملة بكابتنها وأجرتها وطريقة دفعها وحالة تسويتها، والأمانات المسلّمة وعمولاتها. الدفعة لا تُحتسب مُسوّاة إلا بعد موافقة السائق على الاستلام («موافق — استلمت الدفع»)؛ وما عداها يبقى «بانتظار التأكيد» مهما أكّد الراكب الدفع من جهته. التصدير (PDF / Excel) يحترم نفس التصفية المعروضة.</p>
    <div class="row">
    <label>الكابتن <select onchange="A.revenueFilter('driver', this.value)"><option value="">كل الكباتن</option>${drivers.map(d=>`<option value="${d.id}" ${drvSel===d.id?'selected':''}>${esc(d.name)}</option>`).join('')}</select></label>
    <label>الفترة <select onchange="A.revenueFilter('period', this.value)"><option value="all" ${period==='all'?'selected':''}>كل الفترات</option><option value="today" ${period==='today'?'selected':''}>اليوم</option><option value="week" ${period==='week'?'selected':''}>هذا الأسبوع</option><option value="month" ${period==='month'?'selected':''}>هذا الشهر</option><option value="custom" ${period==='custom'?'selected':''}>فترة مخصصة</option></select></label>
    <label>من <input type="date" value="${esc(ui.revFrom || '')}" onchange="A.revenueFilter('from', this.value)"></label>
    <label>إلى <input type="date" value="${esc(ui.revTo || '')}" onchange="A.revenueFilter('to', this.value)"></label>
    </div>
    <div class="grid g4" style="margin-top:10px">
    <div class="kpi"><b>${model.kpis.trips}</b><span>رحلات مكتملة</span></div>
    <div class="kpi"><b>${model.kpis.parcels}</b><span>أمانات مسلّمة</span></div>
    <div class="kpi"><b>${model.kpis.fares.toFixed(2)} د.أ</b><span>مجموع الأجور (رحلات + أمانات)</span></div>
    <div class="kpi"><b>${model.kpis.cash.toFixed(2)} د.أ</b><span>كاش</span></div>
    <div class="kpi"><b>${model.kpis.cliq.toFixed(2)} د.أ</b><span>كليك</span></div>
    <div class="kpi"><b>${model.kpis.commissions.toFixed(2)} د.أ</b><span>عمولات المنصة</span></div>
    <div class="kpi"><b>${model.kpis.subscriptions.toFixed(2)} د.أ</b><span>اشتراكات محصّلة في الفترة</span></div>
    <div class="kpi"><b>${model.kpis.expenses.toFixed(2)} د.أ</b><span>مصروفات الفترة</span></div>
    <div class="kpi"><b>${model.kpis.revenueTotal.toFixed(2)} د.أ</b><span>إيرادات المنصة (عمولات + اشتراكات)</span></div>
    <div class="kpi"><b>${model.kpis.net.toFixed(2)} د.أ</b><span>الصافي (الإيرادات − المصروفات)</span></div>
    </div>
    ${rows.length?`<div class="tbl-wrap"><table><tr><th>التاريخ</th><th>المسار</th><th>الراكب</th><th>الكابتن</th><th>الأجرة</th><th>الدفع</th><th>حالة الدفع</th><th>عمولة المنصة</th></tr>
    ${rows.map(b=>`<tr><td>${fmtDT(b.datetime)}</td><td>${esc(centerName(b.fromId))} ← ${esc(centerName(b.toId))}</td><td>${esc(b.passengerName)}</td><td>${esc(b.driverName || userName(b.driverId))}</td><td><b>${b.price_snapshot.total} د.أ</b></td><td>${b.paymentMethod==='cliq'?'كليك':'كاش'}</td><td>${paymentSettled(b)?'<span class="badge ok">مؤكد من السائق</span>':'<span class="badge warn">بانتظار التأكيد</span>'}</td><td>${commissionOfBooking(b)} د.أ</td></tr>`).join('')}
    <tr><th colspan="4">المجموع (${rows.length} رحلة مكتملة)</th><th>${totFare} د.أ</th><th colspan="2">منها مُسوّاة من السائقين: ${settledFare} د.أ</th><th>${totComm} د.أ</th></tr></table></div>`:'<p class="muted">لا رحلات مكتملة ضمن هذا التصفية بعد</p>'}</div>
    <div class="card"><h2>الأمانات المسلّمة</h2>
    ${model.parcels.length?`<div class="tbl-wrap"><table><tr><th>التاريخ</th><th>المسار</th><th>المرسل</th><th>السائق</th><th>الأجرة</th><th>عمولة المنصة</th><th>الحالة</th></tr>
    ${model.parcels.map(p=>`<tr><td>${esc(p.deliveryProof ? String(p.deliveryProof.at).replace('T',' ') : '')}</td><td>${esc(centerName(p.fromId))} ← ${esc(centerName(p.toId))}</td><td>${esc(p.senderName)}</td><td>${esc(userName(p.driverId))}</td><td><b>${p.price_snapshot.total} د.أ</b></td><td>${commissionOfParcel(p)} د.أ</td><td><span class="badge ok">تم التسليم</span></td></tr>`).join('')}
    <tr><th colspan="4">المجموع (${model.parcels.length} أمانة مسلّمة)</th><th>${sum(model.parcels, p=>p.price_snapshot.total)} د.أ</th><th>${sum(model.parcels, p=>commissionOfParcel(p))} د.أ</th><th></th></tr></table></div>`:'<p class="muted">لا أمانات مسلّمة ضمن هذا التصفية بعد</p>'}</div>
    <div class="card"><h2>مصروفات الفترة</h2>
    ${model.expenses.length?`<div class="tbl-wrap"><table><tr><th>التاريخ</th><th>الفئة</th><th>المبلغ</th><th>ملاحظة</th><th>سجّلها</th></tr>
    ${model.expenses.map(e=>`<tr><td>${esc(String(e.spent_on || '').slice(0,10))}</td><td>${esc(e.category || '')}</td><td><b>${Number(e.amount || 0).toFixed(2)} د.أ</b></td><td>${esc(e.note || '—')}</td><td>${esc(userName(e.recorded_by))}</td></tr>`).join('')}
    <tr><th colspan="2">المجموع (${model.expenses.length} مصروف)</th><th>${model.kpis.expenses.toFixed(2)} د.أ</th><th colspan="2"></th></tr></table></div>`:'<p class="muted">لا مصروفات مسجلة ضمن هذا التصفية — إدارة السجل كاملة في قسم «المصروفات».</p>'}</div>
    ${byDriver.length?`<div class="card"><h2>ملخص الكباتن</h2><div class="tbl-wrap"><table><tr><th>الكابتن</th><th>رحلات مكتملة</th><th>أمانات مسلّمة</th><th>مجموع الأجور</th><th>كاش</th><th>كليك</th><th>عمولات المنصة</th><th>المستحق عليه للمنصة الآن</th></tr>
    ${byDriver.map(r=>`<tr><td>${esc(r.name)}</td><td>${r.trips}</td><td>${r.parcels}</td><td>${r.fares} د.أ</td><td>${r.cash} د.أ</td><td>${r.cliq} د.أ</td><td>${r.comm} د.أ</td><td><b>${r.owed.toFixed(2)} د.أ</b></td></tr>`).join('')}</table></div>
    <p class="muted">«المستحق عليه للمنصة الآن» = عمولاته المتراكمة مطروحاً منها ما أعلن تحويله للإدارة — وهو نفس الرقم الظاهر في شاشة «مستحقات برق» عند السائق نفسه، وتُحصَّل من هناك.</p></div>`:''}`;
  }
  function adminAI(){
    const zonesById={}, zoneTypes={}; state.zones.forEach(z=>{ zonesById[z.id]=z.name; zoneTypes[z.id]=z.type; });
    const driversById={}; state.users.forEach(x=>driversById[x.id]=x.name);
    const demand=AI.demandByZone(state.bookings, state.parcels, zonesById);
    const peak=AI.peakHours(state.bookings);
    const perf=AI.driverPerformance(state.bookings, state.parcels, driversById);
    const susp=AI.detectSuspicious(state.bookings);
    const exp=AI.expansionRecommendation(state.bookings, state.parcels, zonesById, zoneTypes);
    return `<div class="card"><h2> تحليلات ذكية (قواعد) — محسوبة من بيانات التطبيق الفعلية، ليست نموذج تعلّم آلي</h2>
    <h3> الطلب حسب المنطقة</h3>${demand.length?demand.map(d=>`<p>${esc(d.zoneName)}: <b>${d.count}</b> طلبات</p>`).join(''):'<p class="muted">لا بيانات بعد</p>'}
    <h3> توقع أوقات الذروة</h3><p>${peak.peak?`ذروة الطلب عند الساعة <b>${peak.peak.hour}:00</b> (${peak.peak.count} حجوزات). أعلى 3 ساعات: ${peak.top3.map(x=>x.hour+':00').join('، ')}`:'لا بيانات كافية'}</p>
    <h3> أداء السائقين</h3>${perf.length?perf.map(p=>`<p>${esc(p.driverName)}: ${p.completedTrips} رحلات مكتملة + ${p.completedParcels} أمانات مسلّمة</p>`).join(''):'<p class="muted">لا إكمالات بعد</p>'}
    <h3> حجوزات مشبوهة / مكررة</h3>${susp.length?susp.map(f=>`<div class="notice warn">${esc(f.message)}</div>`).join(''):'<p class="muted">لا مؤشرات اشتباه حالياً</p>'}
    <h3> توصية توسّع</h3><div class="notice info">${esc(exp.recommendation)}</div>
    <p class="muted">اقتراح أفضل سائق لكل طلب يعمل فعلياً عبر BARQ Smart Dispatch (نقاط: اعتماد + اشتراك + تطابق مسار/منطقة + قرب الموعد + المقاعد) — جرّبه بإنشاء حجز جديد. القرارات المالية والقانونية لا تُترك لأي نموذج غير مقيد: كل القواعد هنا حتمية وقابلة للاختبار.</p></div>`;
  }
  /* v37 (Stage 5): the audit screen reads the server audit log through
     admin_list_audit (paged, newest first) when the caller is the admin
     — the server log is append-only and actor-stamped by Auth, never by
     a client-sent name. Staff keep the blob audit view below (the RPC
     returns an empty set to non-admins). On ANY load failure the blob
     fallback renders exactly as v36. */
  function adminAudit(){
    /* v38 (Stage 6): the audit screen reads ONLY the server's audit_log
       (admin_list_audit). The pre-Stage-6 branch that rendered the
       blob's local audit array is deleted — that array no longer
       exists as a data source. Staff (audit_log is admin-read per
       Stage 4 RLS) get an honest notice instead of a local log. */
    if (!isAdmin()){
      return `<div class="card"><h2>سجل العمليات والتدقيق</h2><p class="muted">سجل التدقيق متاح لمدير النظام — يُقرأ من سجل الخادم المركزي ولا توجد نسخة محلية.</p></div>`;
    }
    if (!auditRowsLoaded() && !REF.auditRows._promise) loadAuditRows();
    if (!auditRowsLoaded()){
      return `<div class="card"><h2>سجل العمليات والتدقيق (إداري ومالي)</h2><p class="muted">جارٍ تحميل سجل الخادم…</p></div>`;
    }
    const rows = REF.auditRows.rows||[];
    return `<div class="card"><h2>سجل العمليات والتدقيق (إداري ومالي)</h2><p class="muted">سجل الخادم — كل عملية موثقة بفاعلها ووقتها، ولا يمكن تعديله أو حذفه.</p><table><tr><th>الوقت</th><th>الفاعل</th><th>العملية</th></tr>
    ${rows.map(a=>`<tr><td>${fmtDT(a.created_at||'')}</td><td>${esc(a.actor_name || a.actor_app_id || '—')}</td><td>${esc(a.action||'')}${a.entity?` <span class="muted">(${esc(a.entity)}${a.entity_id?(' '+esc(a.entity_id)):''})</span>`:''}</td></tr>`).join('')}</table>${rows.length?'':'<p class="muted">لا عمليات مسجلة بعد</p>'}</div>`;
  }

  load(); render(); bootSync();
  window.BARQ_render = render;
})();
