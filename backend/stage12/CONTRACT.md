# BARQ Stage 12 — group booking (حجز خاص) + trip waitlist (قائمة الانتظار) — client v44

Status: **BUILT LOCALLY (2026-12-06)** — client + SQL package + tests.
**Not published, SQL not applied live.** The parent agent runs the
cutover (SQL first, then the client publish), per §6.

The two additions the owner approved after Bundle 2, in the queue
position he set (plan §9/§10): **(A) full-vehicle group booking**
and **(B) the trip waiting list**. Rulings in force (plan §7/§8/§9):
a customer booking the whole car for himself/his group pays a
**flat 15 JOD** — the owner's amended figure (14:46), explicitly
NOT 20 (= 4 × the seat fare) and NOT a per-seat computation —
implemented as the admin-editable setting
`settings.private_booking_price` (default 15), because the owner
edits all prices from the admin form at any time. Payment stays
cash/CliQ to the driver; the seat cap stays 4 (a settings value);
masking stays; cancellation stays free at any time; there is NO
minimum-passenger rule. Nothing in this stage touches the auth
screens, branding/identity, any other price, the cap's value, or
the payment model.

Sections (paste source of truth, run in filename order):
`sections/s1-settings-private.sql`,
`sections/s2-book-trip-private.sql`,
`sections/s3-waitlist-table.sql`,
`sections/s4-waitlist-rpcs.sql`,
`sections/s5-waitlist-notify.sql`. The root file
`stage12-group-waitlist.sql` is their verbatim concatenation
behind a header. Everything is idempotent and safe to re-run.

---

## 1. Feature A — the whole-car group booking (`book_trip_private`, s2)

### 1.1 The model: a booking on the published trip, not a request flow

A private booking is an ordinary `bookings` row on the published
trip with `seats = trips.seats_total` and `is_private = true`
(s1). The alternative — a private REQUEST flow through the pool —
was rejected: the owner's picture (IMG_0682, plan §5 Q4) is a van
booked privately INSTEAD of shared seats on a scheduled departure,
and every downstream mechanism the booking needs already exists
for trip bookings and works generically over `seats`: the status
lifecycle (accepted / awaiting_driver → boarded → completed), the
Stage 9 approval reveal, both cancellation writers, the no-show
writer, the sweep, the reminders, the e-ticket, the payment
handshake, and `complete_booking`. A parallel request flow would
have duplicated all of it for zero behavioural difference.

### 1.2 The guards (mirroring `book_trip_seats`, Stage 11 s3)

`book_trip_private(p_trip, p_pay, p_key)` is the seats writer
clause-for-clause: profile + suspension gates, `client_key`
idempotency, trip row lock, driver-suspension refusal
(`unavailable`), the **booking close window** (11-a, same
semantics), the `booking_mode` split (instant → `accepted` with
contacts filled; driver_approval → `awaiting_driver` with contacts
NULL — the Stage 9 masking rule is NOT relaxed for a private
booking; `approve_trip_booking` reveals at approval, unchanged),
the CliQ payment row, and the confirmation notices (11-b)
reworded for the private booking. The deltas:

- **(12-a) Empty-car only:** `seats_taken` must be 0, else
  `not empty`. A whole-car booking on a partially-booked trip
  would displace passengers who already hold seats; the honest
  answer is a refusal. (A `full` trip refuses earlier with
  `not open`, exactly like the seats writer.) On success the trip
  flips to `full` with `seats_taken = seats_total`, so the board,
  `book_trip_seats` and the waitlist all see an ordinary full trip.
- **(12-b) The flat price:** the frozen `price_snapshot` is built
  server-side with `kind = 'private'`, `total = fareTotal =
  settings.private_booking_price`, `geoCharge = 0`, and the route
  fare recorded for reference. The client never computes it; its
  display object mirrors the same shape.
- **(12-c)** `is_private = true` so every surface can label the
  booking «🚗 حجز خاص — السيارة كاملة» (passenger bookings list,
  e-ticket, driver verification result, driver booking rows via
  the overlay flag).

### 1.3 What a private booking does to the trip's other flows

- Cancelling it (passenger/driver/admin, `cancel_booking`)
  releases `seats_total` seats and reopens the trip — generic.
- `driver_mark_no_show` on it releases the whole car — generic.
- In driver_approval mode, `decline_trip_booking` releases the
  whole car — generic.
- The waitlist (§2) treats the freed car like any other release:
  the notify pass sees `seats_taken = 0` and works the queue.

## 2. The commission choice — FLAGGED, decided, documented

The task instruction was explicit: do not guess silently. The
facts in the code: `complete_booking` (Stage 4 s7d, re-issued
Stage 11 s2) computes the platform commission for EVERY completed
trip booking as

    commission = settings.commission_per_passenger × booking.seats

— the per-seat rate applied to the booking's seat count, inserted
through `insert_commission` with its per-booking uniqueness. There
is no separate "per-booking flat commission" path in the codebase
to follow instead.

**Choice: a private booking follows that same path, unchanged.**
Its `seats` are the trip's `seats_total`, so completing a private
booking accrues `commission_per_passenger × seats_total`
(**0.50 × 4 = 2.00 JOD** at the shipped values) — the same as if
four individual passengers had completed the same car, which is
the economically consistent reading: the platform's commission is
per occupied seat, and the private customer occupied all of them.
The alternatives were (i) a single 0.50 (one booking = one
commission) — no code path computes that for trip bookings, and
it would make a full car cheaper to the platform than one seat
sold four times; and (ii) a percentage of the 15 JOD — no such
concept exists anywhere in the money model. **If the owner wants
a different private-booking commission, it is a one-line change
in a future re-issue of `complete_booking`; this stage does not
invent it.** Test W3 pins the chosen behaviour so any later change
is a deliberate, visible diff.

Loyalty points follow the same unchanged path: one completed
booking earns `points_per_trip` once (not per seat) — as for every
booking today.

## 3. Feature B — the trip waiting list (s3–s5)

### 3.1 The table (s3)

`trip_waitlist`: `app_id` (unique), `trip_id`, `passenger_id`,
`seats` (the caller's full request — the queue works in whole
requests, never partial fills), `status` ∈ `waiting / notified /
booked / left / expired`, `created_at` (the FIFO order),
`notified_at`, `notified_seats_taken` (the trip's `seats_taken`
when the notification was issued — the dedupe memory, auditable).
A partial unique index allows ONE active (`waiting`/`notified`)
entry per (trip, passenger); terminal rows are kept as history.

RLS mirrors the bookings shape: the passenger reads his own
entries, the trip's driver reads his trips' entries (his
next-trip card shows the queue length), the admin reads all. No
direct writes for authenticated — RPCs only.

### 3.2 Join / leave (s4)

`join_waitlist(p_trip, p_seats)` refuses, in order: no profile /
suspended; unknown trip; trip not a live published trip
(`trip not waitlistable`); trip departed (`trip gone`); the
trip's own driver (`own trip`); seats outside 1..cap
(`seats out of range`); **the request is satisfiable right now**
(`seats available` — the queue is not a substitute for booking);
the caller already holds a live booking on the trip
(`already booked`). An existing active entry returns as
`duplicate` with its FIFO position; a fresh join returns its
1-based position. `leave_waitlist(p_trip)` flips the active entry
to `left`, idempotently.

Client surface: a full trip's action cell (board card + trip
details) becomes the waitlist cell — seats input + «🔔 نبّهني عند
توفر مقعد»; a queued passenger sees his place + a leave button.
His «حجوزاتي» gains a «قائمة الانتظار» section listing his active
entries (route, time, seats, status) with leave buttons, and a
«احجز الآن» jump when his entry is `notified` and seats are
actually open.

### 3.3 The notify pass (s5) — why state-derived, not hooks

Seats free up in at least four writers (`cancel_booking`,
`driver_mark_no_show`, `decline_trip_booking`, the sweep). Hooking
a notify call into each would mean re-issuing four guarded money
writers for a display concern — and the next release path would
silently miss the hook. `run_waitlist_notifications()` instead
derives everything from current state, in the Stage 9
maintenance pattern (any authenticated caller, idempotent,
client-triggered on load under the same 10-minute throttle as
`run_phase1_maintenance` / `sweep_booking_states` /
`run_booking_reminders`; the cancelling passenger's own client
also fires it immediately after his cancel succeeds). **A release
can be delayed by the throttle; it cannot be missed** — the pass
recomputes from the seats and the queue as they are, every time.

The pass, in order: **expire** active entries on dead/departed
trips; **reconcile** entries whose passenger has since booked the
trip → `booked`; **notify** per trip in strict FIFO: the budget
is free seats minus the seats of still-unbooked `notified`
entries (their claim on the notification budget persists until
they book, leave, or the trip dies); an entry is notified only
when its FULL request fits the remaining budget, and the walk
**stops at the first entry that does not fit** — the queue order
is never skipped. The status flip to `notified` is the dedupe:
nobody is notified twice for one queue place.

### 3.4 Honest limits (flagged, by design)

- **A notification is an alert, not a reservation.** No seats are
  held for a notified passenger; booking stays first-come-first-
  served on the public board, and the notification text says so
  («المقاعد لا تُحجز باسمك»). A claim window (notify → exclusive
  hold for N minutes) would need a duration the owner has not
  set; inventing one is not this stage's call. If he sets one,
  it is a small addition: a `settings.waitlist_claim_minutes` +
  a hold check in `book_trip_seats`.
- The pass rides the client maintenance throttle like every
  other Stage 9+ pass — there is no server cron anywhere in this
  product, by the established architecture.

## 4. Client changes (v44)

- `publicConfigToSettings` + `pricing.js` DEFAULT_SETTINGS gain
  `privateBookingPrice` (pre-cutover: absent → 15, the SQL
  default — display only; the RPC does not exist pre-cutover and
  the action fails honestly, §5).
- Board/details action cell: an empty, open, un-closed trip gains
  «🚗 السيارة كاملة — N د.أ» beside the seat booking; a full trip
  gains the waitlist cell (§3.2). The confirmation screen gains
  the `private` kind (route/driver/price identical in shape;
  button «تأكيد حجز السيارة كاملة») executing through
  `A.confirmPrivateBooking` → `book_trip_private`, mirroring
  `confirmTripBooking` (server total wins; the trip flips full
  locally; the CliQ mirror payment is written exactly as for
  seats).
- `bookings.is_private` rides the trips-money overlay
  (`tmRowToBooking`); the label renders in «حجوزاتي», on the
  e-ticket («نوع الحجز: خاص — السيارة كاملة»), and in the
  driver's ticket-verification result.
- The waitlist rides `loadTripsMoney` as a failure-tolerant read
  (a missing table pre-cutover degrades to "no entries", never a
  failed load — the `bookings_pool` precedent); helpers
  `waitlistRows / myWaitlistEntry / tripWaitlistCount`; the
  driver's next-trip card shows «🔔 في قائمة الانتظار: N» when
  his trip has a queue (his RLS reach — passengers never see other
  passengers' entries).
- `runPhase1Maintenance` fires `run_waitlist_notifications` with
  the other passes and reloads on change; a successful
  `cancel_booking` / `driver_mark_no_show` also fires it
  immediately (best-effort) so the freed seats reach the queue
  without waiting for the next throttle window.
- Admin pricing form: «سعر حجز السيارة كاملة (حجز خاص)» field,
  validated non-negative like every money field, saved to
  `settings.private_booking_price` in the same PATCH.

## 5. Pre-cutover degradation

The v44 client against a pre-Stage-12 server: `private_booking_
price` is absent from `public_config` → the display price reads
the default 15 (correct once cut over; the actions themselves
404). `book_trip_private` / `join_waitlist` / `leave_waitlist` /
`run_waitlist_notifications` 404 → `tmCall`'s fallback
(`connFail` — an honest alert, NO local write: no phantom private
booking, no phantom queue entry). The `trip_waitlist` read
degrades to an empty list. Test W8 pins this.

## 6. Cutover (parent agent)

1. **SQL first**: paste `sections/s1…s5` verbatim, in order, into
   the Supabase SQL editor (project `barq`, ref
   `ugrpfxakunipipmkvhsd`), one section per run. Verify with the
   read-only queries in §7 after each.
2. **Client second**: publish the v44 client (`index.html`,
   `sw.js`, `js/config.js`, `js/app.js`, `js/pricing.js`) to
   `alqumani/barq` main. Verify by direct fetch: footer «الإصدار
   44», `sw.js` cache `barq-v44`.
3. The order matters only for honesty, not safety (§5).

## 7. Verification queries (read-only)

```sql
-- s1: the new setting + column
select private_booking_price from public.settings where id = 1;  -- 15
select column_name from information_schema.columns
 where table_schema='public' and table_name='bookings'
   and column_name='is_private';                                 -- 1 row
-- s2..s5: the new objects exist
select proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and proname in
 ('book_trip_private','join_waitlist','leave_waitlist',
  'run_waitlist_notifications');                                 -- 4 rows
select relname from pg_class where relname='trip_waitlist';      -- 1 row
-- public_config carries the price (and still no CliQ columns)
select private_booking_price from public.public_config;           -- 15
```

## 8. Rollback

Client: republish the v43 files. Server: the package is purely
additive (one settings column, one bookings column defaulting
false, one new table, four new functions, the `public_config`
re-issue) — nothing existing was re-issued or narrowed, so there
is nothing to restore; the new objects can stay harmlessly (a
pre-Stage-12 client never reads them). Private bookings already
taken are ordinary bookings in every pre-existing flow.

## 9. Tests

`tests/v44-stage12-group-waitlist.test.js` (the v43 suite carried
forward, re-pinned to v44, plus the W-series): the fake gains
`settingsRow.private_booking_price = 15`, `bookings.is_private`,
the `trip_waitlist` store + its RLS-shaped REST read,
`book_trip_private` on the Stage 4 dispatcher, and
`join_waitlist` / `leave_waitlist` / `run_waitlist_notifications`
on the Stage 5 dispatcher — all guarded by `opts.stage12 ===
false` (404 = pre-cutover server). Older suites re-pinned 43 → 44
wherever they assert the version stamp / cache name. Full suite:
`TZ=UTC node --test tests/*.js`.
