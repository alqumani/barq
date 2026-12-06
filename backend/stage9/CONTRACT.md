# BARQ — Stage 9 (v41): PRD Phase 1 — quick wins + server-side contact masking

Status: **BUILT LOCALLY (2026-12-06)** — package + client + tests are in
the repo; **NOTHING here has been run against the live project and the
client has NOT been published.** The live app stays v40 until the owner
runs this SQL (SQL Editor, sections in order) and the v41 client is
published. Every client call to a Stage 9 object is failure-tolerant,
so the v41 client degrades gracefully on a pre-cutover server (test
P14) — but the cutover order is still SQL first, client second.

Implements Phase 1 of
`~/workspace/goals/barq-intercity-transport-app-build/files/PRD-IMPLEMENTATION-PLAN.md`
(items 1.1–1.9) plus the owner's seat-cap rule issued 2026-12-06 10:47
folded in by steer. Owner rulings applied: #3 (contact details hidden
until acceptance — PRD §5.6 adopted, supersedes the 2026-12-04
always-visible rule for the pre-acceptance stage), #6 (pricing stays
platform-fixed — NO pricing logic changes anywhere in this stage),
#8 (feature freeze lifted for phased PRD work). Identity/branding is
untouched (ON HOLD): the splash and onboarding content are
identity-neutral and carry no tagline.

## 1. Scope per plan item

| Item | What | Where |
|---|---|---|
| 1.1 | Bookings pool masking, server half | s2 (view + policy) |
| 1.2 | Bookings pool masking, client half | app.js `TM.poolBookings`, `applyBookingRow`, `driverIncomingRow` |
| 1.3 | `booking_mode` setting ('instant' default / 'driver_approval') | s1 + s3 (RPCs) + admin form |
| 1.4 | Subscription expiry alerts (≤3 days) | s1 (dedupe col) + s4 (`run_phase1_maintenance`) |
| 1.5 | Document expiry alerts (≤30 days, driver + admins) | s1 (dedupe col) + s4 |
| 1.6 | `expired` / `no_show` sweep; acceptance-timeout hook **disabled (0)** | s1 + s5 (`sweep_booking_states`) |
| 1.7 | Driver review state `needs_completion` + note + resubmit | s6 + client (admin + driver surfaces) |
| 1.8 | Subscription states `trial` / `suspended` / `cancelled` | s7 + client (badges + admin actions) |
| 1.9 | Splash + 3-slide onboarding + help FAQ (all settings-driven content) | s1 (content keys + `users.onboarded_at`) + s6 (`mark_onboarded`) + client |
| seat cap | `settings.max_passenger_seats` (default **4**) + server enforcement | s1 + s3 (book) + s8 (publish/request/vehicles guard) + client `seatCap()` |

## 2. Sections (run in order; root file = header + s1..s8 verbatim)

1. **s1-settings-phase1.sql** — settings columns: `max_passenger_seats`
   (int, default 4, CHECK ≥ 1), `booking_mode` (text, default
   'instant', CHECK in instant/driver_approval),
   `booking_expiry_grace_minutes` (int, default 60),
   `acceptance_timeout_minutes` (int, default 0 = disabled),
   `faq_items` / `onboarding_slides` (jsonb, seeded defaults — 5 FAQ
   entries from PRD §11.8's topics, 3 identity-neutral slides);
   `subscriptions.last_alerted_end_date`, `documents.last_alerted_expiry_date`
   (alert dedupe); `users.onboarded_at` + backfill of every existing
   user (only post-cutover registrations ever see the intro);
   `public_config` recreated with the six new keys (explicit column
   list, per the standing rule).
2. **s2-bookings-pool-view.sql** — `public.bookings_pool`: owner-run
   view (NOT security_invoker) over bookings with an explicit column
   list that **omits passenger_name and passenger_phone entirely**;
   WHERE admits (a) open pool rows for approved drivers
   (`driver_id is null and status='pending_dispatch' and is_driver()`)
   and (b) the caller's own `awaiting_driver` rows (driver resolved
   via profiles→users on `auth.uid()`). Grant SELECT to authenticated.
   Then `bookings_read_parties_admin` is recreated **without the pool
   clause** (Stage 6 s6 shape): passenger / assigned driver /
   admin-staff only. `pending_quote` stays out of the pool (no price
   yet — unchanged from the Stage 6 decision).
3. **s3-booking-mode.sql** — `book_trip_seats` re-issued from the
   Stage 8 body with exactly three deltas: (a) the seat ceiling reads
   `settings.max_passenger_seats`; (b) in `driver_approval` mode the
   booking is created `status='awaiting_driver'`, `driver_id` = trip
   driver, seats reserved atomically as today, `passenger_name` /
   `passenger_phone` left **NULL**, `payment_status` NULL, **no**
   payments row, and the trip driver is notified; (c) the response
   gains `status`. New RPCs: `approve_trip_booking` (designated driver
   only; fills the contact columns from `users`, flips to 'accepted',
   creates the CliQ payment row + passenger notification — the reveal
   moment; idempotent duplicate) and `decline_trip_booking` (same
   guard; releases the seats, status 'cancelled', notifies).
   `cancel_booking` re-issued from Stage 5 s5 with 'awaiting_driver'
   added to the cancellable set and to the seat-release set.
4. **s4-maintenance-alerts.sql** — `run_phase1_maintenance()` (any
   authenticated caller; idempotent): one notification per
   subscription entering the ≤3-day window (statuses active/trial;
   dedupe `last_alerted_end_date = end_date`; text points at the CliQ
   renewal flow and reads the alias + price from settings), and one
   per document expiring within 30 days for **approved** profiles
   (driver + every admin; dedupe by expiry value). Returns counts.
   The client triggers it on load, throttled to once per 10 minutes
   per session; it is also safe to call from a future cron.
5. **s5-booking-sweep.sql** — bookings status CHECK widened via a
   guarded DO block (the constraint is located through `pg_constraint`
   by column set — the Stage 6 file never named it; **pre-flight: the
   block raises if any live row carries a status outside the known
   set**, so an unknown legacy value aborts loudly instead of being
   silently dropped). New values: 'awaiting_driver', 'no_show',
   'expired'. `sweep_booking_states()`: `pending_dispatch` past
   trip_at + `booking_expiry_grace_minutes` → 'expired';
   'accepted' past the same point → 'no_show'; both notify the
   passenger. The acceptance-timeout branch
   (`pending_dispatch` older than `acceptance_timeout_minutes` by
   `bookings.created_at` → 'no_show'-style close as 'no_driver')
   runs **only when the setting is > 0** — it ships 0 (disabled)
   because the owner's §28.8 value is still open.
6. **s6-driver-review.sql** — `driver_profiles.completion_note`;
   verification CHECK widened by the same catalog-lookup pattern to
   ('pending','approved','rejected','none','needs_completion').
   `admin_request_completion(p_app_user_id, p_note)` (admin only,
   non-empty note required; sets state + note, notifies the driver
   with the note verbatim, audits). `driver_resubmit_documents()`
   (needs_completion → 'pending', clears the note, notifies admins;
   idempotent when already pending). `mark_onboarded()` stamps the
   caller's `users.onboarded_at`.
7. **s7-subscription-states.sql** — subscriptions status CHECK widened
   (same pattern) to ('active','trial','expired','suspended',
   'cancelled'). `driver_can_work` re-issued accepting
   ('active','trial'). `grant_free_month` re-issued: a NEW period is
   inserted with status **'trial'** (founding_free stays true — the
   v28 admin-grant rule is unchanged); extending a live period leaves
   its status alone; the response gains `new_period`.
   `extend_subscription` + `apply_subscription_renewal` re-issued:
   the find accepts ('active','trial') and a paid extension flips the
   period to 'active'. New `admin_set_subscription_status(p_app_user_id,
   p_status)` for 'suspended'/'cancelled'/'active' on the driver's
   latest period (audit + notification; per PRD §10.3 it never touches
   bookings — a suspended driver keeps existing bookings, he just
   cannot take new work because `driver_can_work` requires an
   active/trial subscription).
8. **s8-seat-cap.sql** — `publish_trip` + `request_booking` re-issued
   from the Stage 8 bodies with the hard-coded `> 4` ceiling replaced
   by `settings.max_passenger_seats` (single-delta re-issues, same
   discipline as Stage 7/8). Plus the vehicles guard:
   `vehicles_seat_cap_guard()` + trigger `trg_vehicles_seat_cap`
   (BEFORE INSERT OR UPDATE OF capacity) raising when a vehicle's
   capacity exceeds the settings cap — this closes the direct-REST
   write path that RPC re-issues cannot reach. **Pre-flight inside
   the section:** it raises (aborting the section, nothing applied)
   if any existing vehicle already exceeds the cap, so the owner sees
   the offending rows instead of a silent failure later.

Every re-issued function body was taken verbatim from its live
definition (Stage 4/5/8 packages) and carries ONLY the deltas listed
above — the Stage 7/8 discipline. No pricing function
(`barq_price_*`, `barq_compute_price`) is touched; no money RPC other
than the three subscription writers in s7 changed behaviour, and
those only in status handling.

## 3. Client (v41)

- `TM.poolBookings` channel in `loadTripsMoney` (failure-tolerant,
  the `parcels_pool` precedent) + `applyBookingRow(row, withContacts)`
  — table rows merge contacts, pool rows never write or erase them.
- `driverIncomingRow`: pre-acceptance rows (pool `pending_dispatch`
  and `awaiting_driver`) render «راكب برق» + «تظهر بيانات التواصل بعد
  قبول الطلب» — no name, no phone; call/WhatsApp buttons only for
  assigned/accepted own bookings. New approve/decline buttons for
  `awaiting_driver` (`A.approveTripBooking` / `A.declineTripBooking`).
- `runPhase1Maintenance()` on load (10-minute in-memory throttle),
  reloading notifications/bookings when the pass changed something.
- Admin «إعدادات التسعير والنقاط»: booking-mode select, seat-cap,
  both sweep timers, FAQ + onboarding JSON textareas (validated;
  any invalid value aborts the whole save, as with every field).
- Admin approvals: «طلب استكمال وثائق» with an inline note input;
  verification labels incl. «يحتاج استكمال وثائق» everywhere
  (approvals table, shell badge, account view, driver home notice
  with the note + «إعادة الإرسال» button → `driver_resubmit_documents`).
- Admin subscriptions: status badges for trial («تجريبي — منحة
  إدارة») / suspended / cancelled + تعليق/إلغاء/إعادة تفعيل buttons
  (`admin_set_subscription_status`); `subActive` accepts 'trial';
  the grant mirror marks a new period 'trial' when the server says
  `new_period`.
- Help page renders the FAQ from `settings.faq_items` (built-in
  defaults as fallback). Splash = a ~1.2 s overlay on top of the
  normal first paint (content renders underneath; identity-neutral).
  Onboarding card on the home of users whose `onboarded_at` is null
  (post-cutover registrations only), slides from settings, finish/
  skip → `mark_onboarded`.
- Every client seat cap (stepper, chat chips, publish form, booking
  inputs, driver-apply capacity) reads `seatCap()` =
  `settings.maxPassengerSeats` (fallback 4).
- Version: footer «الإصدار 41», `sw.js` cache `barq-v41`,
  `js/config.js` Stage 9 header.

## 4. Already-satisfied / not-built (with evidence)

- **§28.9 (4-seat booking cap)** was already enforced client-side and
  in `book_trip_seats`/`request_booking`; this stage makes it a
  settings value + adds the vehicles guard — the behaviour at 4 is
  unchanged (tests P5/P11).
- **Parcel pre-assignment masking** (the other half of ruling #3's
  surface) was already built in Stage 8 (L4: `parcels_pool` without
  recipient columns) — not rebuilt.
- **Cancellation policy/fees (§28)** remain the owner's open decision;
  the sweep implements only the state transitions (expired/no_show),
  no fees — nothing in this stage charges anyone for cancelling.
- **Acceptance timeout (§28.8)** ships as a setting at 0 (disabled)
  with the sweep branch implemented and tested (P8) — setting a
  value later is an admin-form edit, no code change.

## 5. Cutover pre-checks (BEFORE running the SQL)

1. **bookings.created_at must exist.** The s5 timeout branch reads
   `bookings.created_at`. The Stage 4 schema created the column
   (`timestamp with time zone default now()`), but verify with the
   state query in §6.1 before running s5 — if it were missing, s5's
   function creation still succeeds (plpgsql resolves at call time)
   but every sweep call would fail once the timeout is enabled; with
   the timeout at 0 the branch never executes. Confirm and note it.
2. **No unknown booking/subscription/verification statuses** live
   (the §6.1 queries) — the widening DO blocks raise on surprises by
   design; better to know first.
3. **No vehicle over the cap** (the §6.1 query) — s8 raises otherwise.

## 6. Cutover verification

### 6.1 State queries (read-only; run before AND after)

```sql
-- settings keys present with the Phase 1 defaults
select max_passenger_seats, booking_mode, booking_expiry_grace_minutes,
       acceptance_timeout_minutes,
       jsonb_array_length(faq_items) as faq_n,
       jsonb_array_length(onboarding_slides) as slides_n
from public.settings where id = 1;
-- expect: 4 | instant | 60 | 0 | 5 | 3

-- the pre-checks of §5
select column_name from information_schema.columns
where table_schema='public' and table_name='bookings' and column_name='created_at';
-- expect: 1 row
select distinct status from public.bookings;          -- ⊆ known set incl. awaiting_driver/no_show/expired after
select distinct status from public.subscriptions;     -- ⊆ active/trial/expired/suspended/cancelled after
select distinct verification from public.driver_profiles; -- ⊆ pending/approved/rejected/none/needs_completion after
select id, capacity from public.vehicles where capacity > (select max_passenger_seats from public.settings where id=1);
-- expect: 0 rows

-- pool view shape: NO contact columns
select column_name from information_schema.columns
where table_schema='public' and table_name='bookings_pool'
  and column_name in ('passenger_name','passenger_phone');
-- expect: 0 rows
select pg_get_viewdef('public.bookings_pool'::regclass) like '%passenger_phone%';
-- expect: false

-- the bookings policy lost the pool clause
select polname, pg_get_expr(polqual, polrelid) from pg_policy
where polrelid = 'public.bookings'::regclass and polname = 'bookings_read_parties_admin';
-- expect: the USING text contains NO 'pending_dispatch'

-- new objects exist
select proname from pg_proc where proname in
 ('approve_trip_booking','decline_trip_booking','run_phase1_maintenance',
  'sweep_booking_states','admin_request_completion','driver_resubmit_documents',
  'admin_set_subscription_status','mark_onboarded');
-- expect: 8 rows
select count(*) from public.users where onboarded_at is null;
-- expect: 0 (backfill) — grows only with post-cutover registrations
```

### 6.2 Attack retests (throwaway accounts, the Stage 8 pattern)

1. **Pool privacy:** as an approved driver, `GET /bookings_pool`
   returns open requests; assert the JSON has **no** `passenger_name`
   / `passenger_phone` keys. As the same driver,
   `GET /bookings` must NOT contain another passenger's open request.
   As a passenger, `GET /bookings_pool` returns [].
2. **Approval authority:** with `booking_mode='driver_approval'`,
   book seats as passenger A on driver D's trip → row is
   `awaiting_driver` with NULL contacts. Driver E's
   `approve_trip_booking` → 400. Passenger A's → 400. D's → 200 and
   the row now carries A's name/phone. Reset `booking_mode` to
   'instant' after.
3. **Seat cap:** `publish_trip` with 5 seats → 400; direct REST
   `PATCH /vehicles` with capacity 5 → 400 (trigger). (Do NOT raise
   the production cap to test the positive path — the suite's P11
   covers it against the mirror.)
4. **Completion gate:** `admin_request_completion` as a driver →
   400; as admin with an empty note → 400; with a note → 200, and
   the driver's `driver_resubmit_documents` returns him to 'pending'.
5. **Subscription setter:** `admin_set_subscription_status` as a
   non-admin → 400; with `p_status='trial'` as admin → 400 (trial is
   grant-only).
6. **Maintenance idempotence:** call `run_phase1_maintenance` twice;
   the second call's counts are 0 for anything the first alerted.
7. **Legitimate flows still work** (the Stage 8 battery, unchanged):
   instant booking end-to-end, pool accept → contacts revealed,
   parcel claim/deliver with codes, dues declare/confirm.

## 7. Rollback

- **Client:** republish the v40 files (footer 40 / `barq-v40` cache).
  The v40 client never calls a Stage 9 object.
- **SQL:** the stage is additive or behaviour-preserving at the
  shipped defaults (booking_mode 'instant', timeout 0, cap 4):
  leaving the objects in place with the v40 client is harmless —
  the pool view is simply unread, the maintenance RPCs uncalled.
  A full rollback, if ever needed: restore `bookings_read_parties_admin`
  from backend/stage6 s6 (with the pool clause), drop
  `bookings_pool`, restore the Stage 8 bodies of `book_trip_seats`,
  `publish_trip`, `request_booking`, `grant_free_month`,
  `extend_subscription`, `apply_subscription_renewal`,
  `driver_can_work` and the Stage 5 `cancel_booking` from their
  packages, drop the seven new RPCs + `trg_vehicles_seat_cap`, and
  leave the new columns (harmless) or drop them last. Any bookings
  created in `awaiting_driver` must be resolved (approve/decline/
  cancel) BEFORE restoring the old status CHECKs, and any 'trial'
  subscriptions flipped to 'active' before restoring the old
  subscriptions CHECK.

## 8. Tests

`tests/v41-stage9-phase1.test.js` (P1–P14) mirrors every section in
the fake server (bookings_pool endpoint + policy without the pool
clause, mode-aware book_trip_seats, the seven new RPCs, trial-aware
subscription writers, settings-driven caps, the vehicles REST guard)
and asserts against server state + rendered HTML. Full suite:
`TZ=UTC node --test tests/*.js`.

## Cutover log (2026-12-06, live)

- s1 as originally written failed on CREATE OR REPLACE VIEW (column
  order) — the section now DROPs and re-CREATEs public_config. Fixed
  in the section file and the root file.
- The s8 block as pasted at cutover carried a transcription typo in
  publish_trip (`p_from, p_to` in the INSERT for `p_from_center,
  p_to_center`); the section files were always correct. Caught by the
  live retest (42703), fixed by re-applying publish_trip verbatim from
  sections/s8-seat-cap.sql, and re-verified end-to-end.
- The live retest also exposed a pre-existing reveal gap: accept_booking
  never filled passenger_name/passenger_phone, so pool contacts stayed
  hidden even AFTER acceptance. Fixed in sections/s9-accept-reveal-fix.sql
  (accept UPDATEs fill the contacts from users, mirroring
  approve_trip_booking) and re-verified live (contacts appear only
  after acceptance; the pool view still carries none).
- Full live verification: TEST_RESULTS §47.
