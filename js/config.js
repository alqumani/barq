/* BARQ – برق | Supabase connection config (sync bridge + Auth)
   Loaded BEFORE js/app.js (see index.html).

   The anon key below is the PUBLIC anon key of the live project — it is
   designed to ship in client code. NEVER put the service_role key (or the
   database password) in this file or anywhere in the frontend.

   FOUNDATION STAGE 1 (v33, 2026-12-05 — backend/stage1-auth-rls.sql):
   sign-in is Supabase Auth (this file's URL + anon key reach the Auth API
   and the phone-login function only), and the app_state blob is read/written
   exclusively through the pull_state/push_state RPCs with the signed-in
   user's JWT — the SQL drops the app_state demo policy and revokes its
   direct table privileges. Until that SQL is applied the live project
   still has the old PERMISSIVE demo policies (anon can read/write), and
   the other 17 tables keep their demo policies until their own migration
   stages (audit §14). Do not mistake "RLS enabled" for "RLS enforced"
   on those tables yet.

   FOUNDATION STAGE 2 (v34, 2026-12-05 — backend/stage2-reference-data.sql):
   geography (geo_govs/liwas/areas/localities), route_pricing and settings
   move to relational tables with per-role RLS; the app reads them with the
   same JWT (public_config view for the non-CliQ knobs, settings table
   admin-only for the CliQ aliases). The blob's geo/settings sections are
   read- and write-ignored after cutover. Nothing in this file changes:
   the same URL + anon key reach the new tables through PostgREST.

   FOUNDATION STAGE 3 (v35, 2026-12-05 — backend/stage3-identity.sql):
   identity (users / driver_profiles / vehicles / documents /
   subscriptions / points_log) moves to relational tables with per-role
   RLS, and driver documents/photos move to the PRIVATE 'barq-identity'
   Storage bucket (signed URLs; the blob keeps only 'storage:' markers).
   Points are awarded only through the award_points RPC and new accounts
   gain their rows through ensure_my_identity_row. The blob's users
   array stays as a read-ignored fallback mirror until Stage 6, and
   trips/bookings/parcels remain in the blob until Stage 4. Nothing in
   this file changes: the same URL + anon key reach the new tables, the
   RPCs and the bucket through PostgREST/Storage with the user's JWT.

   FOUNDATION STAGE 4 (v36, 2026-12-05 — backend/stage4/stage4-trips-money.sql):
   trips/bookings/parcels/commissions/payments move to relational tables
   with per-role RLS, and every money effect goes through a server RPC
   (book_trip_seats / request_booking / submit_parcel / claim_parcel /
   pickup_parcel / deliver_parcel — the delivery code is verified
   server-side against the parcel_codes table, which the app never reads —
   complete_booking / confirm_fare_payment / declare_dues / confirm_dues /
   reject_dues / admin_set_quote / admin_approve_driver / admin_suspend_user
   / publish_trip / accept_booking / reject_booking). The server price is
   authoritative (there is no standalone pricing RPC — the mutation RPCs
   return it); the blob's trips/bookings/parcels/commissions/payments stay
   as the offline fallback mirror until Stage 6. Nothing in this file
   changes: the same URL + anon key reach the new tables and RPCs through
   PostgREST with the user's JWT.

   FOUNDATION STAGE 5 (v37, 2026-12-05 — backend/stage5-money-misc.sql):
   the lifecycle and subscription RPCs arrive (cancel_booking /
   rate_booking / reject_parcel_suspicious / mark_parcel_in_transit /
   grant_free_month / extend_subscription / apply_subscription_renewal),
   complaints and notifications move to their tables (REST/RLS reads +
   submit_complaint / resolve_complaint / mark_notification_read /
   mark_all_notifications_read RPCs — no direct client writes), staff
   gain table reads for support work, and the admin audit screen reads
   admin_list_audit. The overlay guards that protected blob-only cancels
   and suspicious-rejects are removed — the table is authoritative for
   both now. Two in-app draft pages (privacy + terms, reachable from
   «القائمة») are written from what the app actually does; every
   undecided statement in them is a plainly-marked owner placeholder,
   never a fact. The blob's complaints/notifications/audit stay as the
   offline fallback mirror until Stage 6. Nothing in this file changes:
   the same URL + anon key reach the new tables and RPCs through
   PostgREST with the user's JWT.

   FOUNDATION STAGE 6 (v38, 2026-12-05 — backend/stage6-retire-blob.sql):
   THE BLOB IS RETIRED — the rebuild is complete. The final app_state is
   archived into app_state_history and the pull_state/push_state sync
   RPCs are dropped server-side; the client no longer reads or writes
   localStorage state, never seeds demo data on boot, and loads every
   screen from the tables/RPCs of Stages 2–5 plus the centers/zones
   tables (Stage 6 s3). ensure_my_identity_row and award_points are
   redefined blob-free (s2); the cross-party notifications that used to
   ride the client's local notify + blob sync (fare handshake, booking
   accept, no-driver, dues confirm/reject, urgent-complaint fan-out)
   are inserted by the RPCs themselves (s7); the audit screen reads
   admin_list_audit only, and client audit() calls go through the
   log_client_action RPC. Nothing else in this file changes: the same
   URL + anon key reach the tables and RPCs through PostgREST with
   the user's JWT.

   STAGE 7 (v39, 2026-12-06 — backend/stage7-audit-fixes.sql): the two
   confirmed highs of the 2026-12-06 security audit are closed. The
   parcels delivery_code mirror column is dropped (s4) after
   submit_parcel / reissue_parcel_codes stop writing it (s1/s2) — the
   codes live only in parcel_codes, which the client now reads for the
   sender's display; and award_points (s3) is no longer a mint: a
   non-admin can only claim his own welcome award, with the amount
   (settings.welcome_points) and the reference (his own users.id)
   forced server-side. The blob-era state-row id is REMOVED from
   this config — it
   has had no reader since Stage 6 retired the blob. Nothing else in
   this file changes.

   STAGE 9 (v41, 2026-12-06 — backend/stage9/stage9-phase1.sql):
   PRD Phase 1. Server-side: the bookings_pool view + bookings policy
   fix hide passenger contacts from drivers until acceptance (owner
   ruling 2026-12-06 #3 / PRD §5.6); book_trip_seats gains the
   settings.booking_mode ('instant' | 'driver_approval') with the
   approve/decline RPCs; run_phase1_maintenance raises the ≤3-day
   subscription and ≤30-day document expiry alerts; sweep_booking_states
   moves stale bookings to expired/no_show (the acceptance timeout
   ships disabled, settings.acceptance_timeout_minutes = 0);
   needs_completion joins the driver-review states; subscriptions
   gain trial/suspended/cancelled with driver_can_work accepting
   'trial'; settings gains max_passenger_seats (owner rule: 4,
   admin-editable, enforced in the trip/booking RPCs and a vehicles
   guard) plus the FAQ/onboarding JSON content; users.onboarded_at
   backs the new-user intro. Client-side: the TM.poolBookings channel,
   masked incoming rows, the maintenance trigger, the onboarding card
   and splash overlay, and the admin Phase 1 controls. Until that SQL
   is applied the live project behaves exactly as v40 (every new call
   is failure-tolerant).

   STAGE 10 (v42, 2026-12-06 — backend/stage10/stage10-bundle1.sql):
   design-images Bundle 1 (items أ1/أ2/ب1/ب2). Client-first: the
   trips tab is a timetable board (day grouping, من/إلى/تاريخ/مقاعد
   filters, prominent seats-left with the «مقعد واحد متاح» scarcity
   state, full trips shown as «ممتلئة»); a trip-details card precedes
   booking (driver + rating, vehicle, itemized price, the owner's
   cancel-anytime policy); every confirmed booking carries an
   e-ticket (booking number + a QR code from the in-repo encoder
   js/qr.js) that the driver verifies at boarding by camera scan
   (vendored jsQR, Apache-2.0) or manual code entry against his own
   bookings. The ONE server object is driver_mark_no_show (s1) — the
   driver's guarded «لم يحضر» writer, mirroring cancel_booking; the
   client degrades honestly until it is applied. No pricing, money,
   masking or seat-cap behaviour changes.

   STAGE 11 (v43, 2026-12-06 — backend/stage11/stage11-bundle2.sql):
   design-images Bundle 2 (items ب3/ب4/ب5/ج1/ج2/ج3). Client-first
   again: booking and payment status render as two labelled tracks;
   the driver gets a next-trip card (start trip + problem report)
   and a day summary; the admin gets a trip-cancel action and the
   booking-close setting. The server package adds: the real
   'boarded' booking state + driver_mark_boarded; booking
   confirmation notices in book_trip_seats; run_booking_reminders
   (day/hour trip reminders, Stage 9 maintenance pattern);
   driver_start_trip (the departure press that notifies the trip's
   passengers — no GPS theatre); driver_report_trip_issue and
   admin_cancel_trip (exception handling with notifications); and
   settings.booking_close_minutes enforced in book_trip_seats. Every
   new call degrades honestly (404 → connection notice) until the
   SQL is applied. No pricing, money-model, masking or seat-cap
   behaviour changes.

   STAGE 12 (v44, 2026-12-06 — backend/stage12/stage12-group-
   waitlist.sql): the owner's two approved additions (plan §8
   Q4/Q5 as amended §9). (A) book_trip_private — the whole-car
   group booking: an ordinary bookings row with seats = the trip's
   seats_total and is_private = true, charged the FLAT admin price
   settings.private_booking_price (default 15 JOD — NOT seats ×
   fare), under the seats writer's full guard set (empty car only,
   close window, booking_mode + masking identical); completing it
   accrues commission through the UNCHANGED complete_booking path
   (per-seat rate × seats_total — CONTRACT §2). (B) trip_waitlist
   + join_waitlist / leave_waitlist + run_waitlist_notifications:
   the FIFO waiting list for full trips — a state-derived
   maintenance pass (expire / reconcile / notify, strict FIFO,
   status-flip dedupe) so a seat release is delayed at most one
   throttle window, never missed; a notification is an alert, not
   a reservation. Every new call degrades honestly (404 →
   connection notice, no local write) until the SQL is applied.
   Auth screens, identity, other prices, the seat cap and masking:
   untouched.

   STAGE 16 (v48, 2026-12-06 — CLIENT ONLY, no SQL; backend/stage16/
   CONTRACT.md): the owner's 8-point auth-screen UX review, executed
   LAST by his order. The auth card is split into «تسجيل الدخول |
   حساب جديد» tabs (ui.authTab, default login — each tab shows only
   its own form); the duplicated in-card brand hero is gone (the top
   bar already carries logo + tagline — a layout de-duplication, NOT
   identity work: logo, colours and tagline text are untouched); the
   login wrap reserves bottom room incl. env(safe-area-inset-bottom)
   so neither tab's submit button can be cut off; every password
   field gains a show/hide toggle (A.togglePw — presentation only;
   the reset form renders no password input, it emails a link); every
   auth input gains an Arabic placeholder; the phone field is
   type/inputmode tel; autocomplete is set (username /
   current-password / new-password / name / tel / email); and «نسيت
   كلمة المرور؟» sits directly under the login password field with a
   44px touch target. The four auth ACTIONS (A.login / A.register /
   A.forgotPassword / A.resetPassword) are byte-identical to v47 —
   structure and attributes only. Nothing else in this file changes.

   STAGE 15 (v47, 2026-12-06 — backend/stage15/stage15-direct-car.sql):
   «اطلب سيارة» — the direct vehicle request as a first-class
   SECONDARY flow (PRD Phase 4, item 4.1 + the lifecycle surfacing
   of 4.4's outcomes; owner vision 2026-12-06 10:41: the scheduled
   board is the hero, the direct request is secondary — never a nav
   item, never the landing focus, never taxi-styled). Almost
   everything already existed: request_booking's broadcast pool,
   the bookings_pool masking, accept_booking's post-acceptance
   contact reveal + passenger notice, the sweep's 15-minute
   no-driver closure WITH its passenger notice, the admin bookings
   view. The client adds: a subordinate home tile + a card under
   the board opening a dedicated «اطلب سيارة» view (the existing
   pool form in direct mode — the platform price from the existing
   fare path shown BEFORE the confirmation sheet, honest framing:
   broadcast to drivers, acceptance not guaranteed), and the
   closed-request outcome in «حجوزاتي» («لم يقبل أي سائق — أُغلق
   الطلب» + «أعد الطلب» / «الرحلات المنشورة»). The ONE server
   delta (s1, marked 15-a): request_booking now writes the
   passenger's «request received» notification — the only gap in
   this flow's notice set (book_trip_seats has written its receipt
   since Stage 11). NO new pricing (the pool fare IS the
   admin-fixed price — barq_price_trip, untouched), NO state
   machine change, NO realtime layer (plan item 4.5 stays unbuilt:
   last + optional + its own owner decision). Plan items 4.2/4.3/4.4
   (proximity ordering / OSRM display / en-route states) are NOT
   in this stage — see backend/stage15/CONTRACT.md §5.

   STAGE 14 (v46, 2026-12-06 — backend/stage14/stage14-hybrid-locations.sql):
   hybrid locations (PRD Phase 3; owner ruling 2026-12-06 #5 —
   GPS/map-first, manual cascade as fallback/correction). The
   seven centres' coordinates move into the centers table (lat/lng
   columns; the client constants stay as the offline fallback);
   geo_localities gains coordinate columns that start EMPTY —
   every point lands one by one through the guarded admin RPC
   admin_set_locality_coords (a Nominatim suggestion the admin
   inspected and accepted/corrected, or a manual entry; never a
   bulk write). classifyPoint (app.js) returns the nearest centre
   always, and a locality only when the point falls within the
   settings radius (classify_locality_radius_km, default 5) of an
   admin-confirmed locality point — labelled «تقريبي» either way;
   coverage starts at zero and classification says so. The pool
   flow's «حدد موقعي» fills the cascade from the classification
   and request_booking gains four defaulted coordinate parameters
   stored inside the path jsonb — never read by pricing (the
   barq_price_trip call is the Stage 9 line verbatim). Locality
   STOPS on published trips land under the owner's fare rule
   (2026-12-06 18:16, «يكون سعر اقرب مركز اله»): a stop displays
   the locality's name while its pricing point is the locality's
   effective (nearest) centre, snapshotted by publish_trip into
   trip_stops.center_id — the Stage 13 segment machinery and the
   centre-pair fare function are untouched. Every new call
   degrades honestly (404 → notice, no local write) until the SQL
   is applied. Money model, the seat cap, masking, the auth
   screens and identity: untouched.

   STAGE 13 (v45, 2026-12-06 — backend/stage13/stage13-bundle3.sql):
   design-images Bundle 3 — أ3 the seat map + per-seat inventory
   (booking_seats + the trip_seat_map occupancy view: numbered
   seats, shown green/red/blue per IMG_0647), أ4 segment booking
   (a seat is held only over the legs its passenger rides and
   resells after alighting; book_trip_seats gains p_board /
   p_alight / p_seat_numbers and prices the EFFECTIVE centre pair
   through the existing fare function — no new pricing model), أ5
   trip stops (publish_trip gains p_stops: optional ordered
   intermediate CENTRE stops, rendered «يمر بـ» from the
   published_trips.stops column / trip_stops read). trips.
   seats_taken is now the PEAK leg occupancy (trip_refresh_taken)
   — identical to the old arithmetic on stop-less trips, which is
   every pre-Stage-13 trip; the release writers (cancel / decline
   / no-show / complete-on-stop-trips) refresh it after their
   status flip, and occupancy itself is derived from live booking
   statuses, so a flip frees exactly the seats and span held.
   Every new call degrades honestly (404 → connection notice, no
   local write; the seat-map read is failure-tolerant) until the
   SQL is applied. Money model, the seat cap, masking, the auth
   screens and identity: untouched.

   STAGE 8 (v40, 2026-12-06 — backend/stage8-audit-fixes-batch.sql):
   the remaining-fixes batch of the same audit. Server-side:
   reject_booking computes the no_driver outcome itself (the client
   flag is ignored, M1); the privileged-column guards extend to
   driver_profiles/documents and to users.warnings, re-issued as
   SECURITY INVOKER with an executor gate so definer RPC writes pass
   by construction (M2/M3/M8); points_log loses its direct INSERT
   path (L3); the identity bucket gains size/MIME limits (L8); pool
   parcels move to a recipient-free parcels_pool view (L4); and
   submit_parcel screens the description against the admin-editable
   settings.prohibited_terms list (L7). Client-side: the undefined
   patchUsersRow() call is gone (L1), the BARQ_SYNC/BARQ_EXPORT test
   seams install only behind an explicit test opt-in (L5), the
   passenger complaint badge matches the admin label (L10), the
   last blob-era handler tails end in connFail(), and the inert
   geoDistances override map is removed. Nothing else in this file
   changes. */
window.BARQ_CONFIG = {
  // Google Maps API key — مفتاح المالك، وُصل في الإصدار 18 (2026-12-04).
  // Created in the owner's Google Cloud project (barq-516718) and restricted
  // by HTTP referrer (https://alqumani.github.io/* + localhost) and to three
  // APIs only: Maps JavaScript API + Geocoding API + Distance Matrix API.
  // A referrer-restricted browser key is designed to ship in client code.
  // Empty ('') = maps OFF: the app behaves exactly as before — no map UI anywhere.
  // فارغ ('') = الخرائط معطّلة: التطبيق يتصرف تماماً كما كان — لا واجهة خرائط إطلاقاً.
  // NEVER put any other secret (service_role key, DB password…) in this file.
  GOOGLE_MAPS_API_KEY: 'AIzaSyB8Gpw4ae3DsFWqdgxTizvwo2hcjCLsjB4',
  supabaseUrl: 'https://ugrpfxakunipipmkvhsd.supabase.co',
  supabaseAnonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InVncnBmeGFrdW5pcGlwbWt2aHNkIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYzODc3NDEsImV4cCI6MjExMTk2Mzc0MX0.dW-6VaG5l2QEqO3rVlz_iUFA4prp7l99XXpch-J8OkY',
  pollSeconds: 25  // refresh interval for picking up other devices' changes
};
