# BARQ Stage 11 — Design-images Bundle 2 (ب3 + ب4 + ب5 + ج1 + ج2 + ج3) — client v43

Status: **BUILT LOCALLY (2026-12-06)** — client + SQL package + tests.
**Not published, SQL not applied live.** The parent agent runs the
cutover (SQL first, then the client publish), per §6.

Bundle 2 of the design-images application plan
(`~/workspace/goals/barq-intercity-transport-app-build/files/design-images-application-plan.md`
§3ب items 3–5 and §3ج items 1–3), built under the owner's rulings
(plan §7/§8): cancellation is free at any time and refunds are
settled by the owner with the captain (no in-app refund mechanism);
the acceptance timeout is 15 minutes (already live); there is NO
minimum-passenger rule («هذه حرية للسائق»); prices are fixed by the
administration; payment is cash or CliQ to the driver; the seat cap
is 4 (admin-editable); contact masking stays. Nothing in this stage
touches pricing numbers, the seat cap's value, the payment model,
masking, the auth screens, or branding/identity.

Sections (paste source of truth, run in filename order):
`sections/s1-settings-close-reminders.sql`,
`sections/s2-boarded-status.sql`,
`sections/s3-booking-close-confirm.sql`,
`sections/s4-booking-reminders.sql`,
`sections/s5-trip-exceptions.sql`. The root file
`stage11-bundle2.sql` is their verbatim concatenation behind a
header. Everything is idempotent and safe to re-run.

---

## 1. Item ب3 — booking status and payment status as two separate tracks

### 1.1 The display mapping (client-only)

IMG_0660 separates «حالة الحجز» from «حالة الدفع». The client now
renders both as two **labelled** badges — `حالة الحجز: <badge>`
`حالة الدفع: <badge>` — via `statusTracksHtml(b)`, used in the
passenger's «حجوزاتي», the driver's incoming-bookings rows, the
Stage 10 ticket-verification result card, and the admin bookings
table; the e-ticket head uses the booking-track label too.

- Booking track — `bookingStatusAr(s)`, the images' vocabulary
  mapped onto our states: `pending_quote` / `pending_dispatch` /
  `assigned` / `awaiting_driver` → **بانتظار التأكيد**; `accepted`
  → **مؤكد**; `boarded` → **صعد الراكب**; `completed` → **مكتمل**;
  `cancelled` → **ملغي**; `no_show` → **لم يحضر**; `no_driver` →
  **ملغي — لا سائق متاح**; `expired` → **ملغي — انتهت المهلة**
  (the last two keep the cancellation REASON visible, which a bare
  «ملغي» would hide). The internal `statusAr` keeps its operational
  wording everywhere else (tables, timelines, parcels) — the tracks
  are an ADDITIONAL presentation, not a rename.
- Payment track — `paymentStatusAr(b)`, derived from the v23
  handshake (`paymentSettled` = the driver's confirmation): settled
  → **مدفوع كليك** / **مدفوع نقدياً** by method; a priced booking
  not yet settled → **غير مدفوع**. The track renders only when the
  booking has a `price_snapshot` (a `pending_quote` request has no
  price to be unpaid for).
- **«مسترد» is deliberately never rendered.** The images list it,
  but our model has no refund state and the owner's ruling (plan
  §8.1) settles refunds personally with the captain — there is no
  data source a «مسترد» badge could honestly read. Inventing one
  would be a display fake. (The cancellation notices in §5 state
  the refund reality in words instead.) «مدفوع إلكترونياً» /
  «فشل الدفع» from generic payment tables are likewise excluded —
  meaningless in the driver-direct model (the task's explicit
  instruction).

### 1.2 The one real schema change: `boarded` is a lifecycle state

«صعد الراكب» could not be a display mapping: nothing in the model
records boarding. It is therefore a **real state**, designed here:

- Lifecycle: `accepted → boarded → completed`. `boarded` releases
  NO seats, moves NO money, and writes NO notification (the
  passenger is standing next to the driver). It exists so the
  status track, the ticket, and the driver's screens can say
  «aboard» truthfully, and so «لم يحضر» stops being offered for a
  passenger who is already on the vehicle.
- Writer: **`driver_mark_boarded(p_booking)`** (s2) — the Stage 10
  pattern (`driver_mark_no_show`'s sibling): profile + suspension
  gates, row lock, **driver-or-admin**, source state **`accepted`
  only**, idempotent duplicate, audit row. This is the write Stage
  10's CONTRACT explicitly deferred to this bundle («boarding stays
  out of scope until the boarded state exists (Bundle 2, item ب3)»).
- Wiring: the button «✔ تأكيد صعود الراكب» appears (a) in the
  Stage 10 verification result card for an `accepted` booking,
  (b) on the driver's booking row, and (c) implicitly through the
  booking timeline, whose stepper gains the honest step
  (`accepted` = «تم القبول», `boarded` = «الرحلة جارية» — before
  v43 `accepted` borrowed the underway step because no boarded
  state existed).
- Consumers widened in the same section: `complete_booking`
  accepts `boarded` as a source (a boarded passenger's trip must
  still complete and charge its commission); `cancel_booking`
  deliberately does **not** accept `boarded` (a passenger aboard
  the vehicle cannot cancel — the driver's completion closes the
  booking). `ticketEligible` includes `boarded` (the ticket stays
  valid aboard). The bookings status CHECK is re-issued with the
  guarded pattern (unknown-status pre-flight; every CHECK
  mentioning `status` dropped and re-added as the named
  `bookings_status_check`).

## 2. Item ب4 — the notification schedule (IMG_0664), completed

| Image row | Status after Stage 11 |
|---|---|
| بعد الحجز → تأكيد الحجز | **Built (s3).** `book_trip_seats` wrote NO notification before (the pool flow's confirmation arrives at acceptance, which exists). Instant mode now confirms to the passenger at once; driver-approval mode tells the passenger the booking is with the driver and tells the driver a booking awaits his approval (his approval then sends the confirmation proper — unchanged). Pool `request_booking` confirmations were already covered by the acceptance notice. |
| قبل الرحلة بيوم → تذكير | **Built (s4).** `run_booking_reminders()` — see below. |
| قبل الرحلة بساعة → تذكير بموعد الانطلاق | **Built (s4).** Same function, second window. |
| عند تغيير موعد الرحلة | Already complete: there is no trip-reschedule feature in the product; a published trip's time never changes after publication. The reminders dedupe BY trip_at value, so if a time ever does change, the new time re-reminds. Nothing to add. |
| عند إلغاء الرحلة | **Completed (s2/s5).** `cancel_booking` now notifies the OTHER party (before, only the driver was told of a passenger's cancellation; a driver-cancelled booking told the passenger nothing — the gap §48's plan review flagged). `admin_cancel_trip` (s5) notifies every passenger of a cancelled trip individually, with the reason. |
| عند اقتراب السائق من نقطة الصعود | **Built honestly (s5).** Tied to the driver's real «بدء الرحلة» press — `driver_start_trip` stamps `trips.started_at` and notifies the trip's live passengers that the trip has departed and to be at the pickup point. BARQ has no live GPS proximity feed, so nothing claims the vehicle is "near"; see §4. |
| بعد انتهاء الرحلة → تقييم | **Completed (s2).** `complete_booking` already asked for a rating in the pool flow; the re-issued body carries the same ask for published-trip bookings (previously the completion notice for them had no rating request). The rating write itself (`rate_booking`) is untouched. |

`run_booking_reminders()` follows the Stage 9 s4 pattern exactly:
any authenticated caller, idempotent, **dedupe by value** — each
booking remembers the `trip_at` it was reminded for
(`reminded_day_trip_at` / `reminded_hour_trip_at`, s1). Windows:
day = `now()+1h < trip_at ≤ now()+24h`; hour = `now() < trip_at ≤
now()+1h` (disjoint; a booking created inside the final hour gets
only the hour reminder). Eligible statuses: `accepted`, `boarded`,
`assigned`, `awaiting_driver` — a pool request with no driver yet
has no confirmed ride to remind about. The client triggers it from
the same throttled (10-minute) on-load maintenance pass as
`run_phase1_maintenance` / `sweep_booking_states`; its counts feed
the same "something changed → reload" logic.

## 3. Item ب5 — the booking close time

- Setting: `settings.booking_close_minutes` (s1), integer ≥ 0,
  **default 30**, admin-editable in the pricing settings form
  (labelled in minutes; 0 = no early closing). Exposed through
  `public_config` like every non-secret knob.
- Enforcement: **server-side in `book_trip_seats`** (s3) — when the
  setting is > 0, booking a published trip whose departure is
  within the cutoff raises `booking closed`. The window is
  future-only (`now() < trip_at ≤ now()+cutoff`): a trip whose time
  already passed is not "closed", it is gone — the board never
  offers it, and the pre-Stage-11 behaviour for such a direct call
  is unchanged. The direct-request
  flow (`request_booking`) is deliberately NOT cut off: it is a
  request a driver may still accept for an imminent departure, and
  the images' close-time row belongs to the published-trips board.
- UI reflection: the board card and the trip-details screen (both
  render through `tripActionCell`) show «🔒 أُغلق الحجز — يُغلق
  الحجز قبل الانطلاق بـ N دقيقة» instead of the booking form
  inside the window (`bookingClosedFor`). Pre-cutover the setting
  key is absent → the client reads 0 → no cutoff shown (the honest
  pre-Stage-11 behaviour), never a wrong number.

## 4. Item ج1 — the driver's next-trip screen (IMG_0651/0652)

`driverNextTripCardHtml` tops the driver's «رحلاتي» view: his
nearest upcoming open/full published trip with — status badge
(مفتوحة / ممتلئة / «انطلقت» once started), departure date+time,
route, the booked-seats fraction (`bookedSeats/vehicleCapacity`,
e.g. 3/4), and the passenger list with each passenger's pickup
point (`pickupLabel`) and status tracks. A booking still awaiting
his approval shows the masked «راكب برق» (Stage 9 rule — contacts
stay hidden until approval). Actions: «تفاصيل الرحلة», «🧭 عرض
مسار الرحلة» (the existing track view of the first live booking),
**«▶ بدء الرحلة»** (`driver_start_trip`, s5 — stamps `started_at`,
notifies the passengers, idempotent), and «⚠ الإبلاغ عن مشكلة»
(the ج3 report form). The Stage 10 verification card and the
no-show actions are untouched; the boarded action (§1.2) joins
them in the verification result and the booking rows.

## 5. Items ج2 + ج3 — day summary and exception handling

**ج2 (IMG_0683)** — a «📊 ملخص اليوم» card on the driver's home,
all from real rows: رحلات مكتملة اليوم (his `completed` bookings
dated today, `sameLocalDay`), طلبات جديدة متاحة الآن (the pool
requests he can see via `driverSeesRequest` + bookings awaiting his
approval), إجمالي التحصيل اليوم (`driverEarningsToday`, the same
figure the existing KPI shows).

**ج3 (IMG_0664/0665)** — procedures over existing objects, no new
subsystem:

| Exception | Procedure |
|---|---|
| تأخر الرحلة (delay) | Driver reports on his next-trip card → `driver_report_trip_issue(kind='delay')`: every admin notified (kind, driver, route, note verbatim); the trip's live passengers notified with the delay text + the note. The trip is NOT cancelled by a report. |
| تعطل المركبة (breakdown) | Same RPC, `kind='breakdown'`: admins notified; passengers told the administration is handling it and will update / arrange an alternative. |
| إلغاء الرحلة (trip cancellation) | **`admin_cancel_trip(p_trip, p_reason)`** (s5): admin-only, reason mandatory. The trip → `cancelled` (trips CHECK widened with the same guarded pattern); its live bookings (`accepted` / `awaiting_driver` / `assigned`) → `cancelled`; each passenger notified with the reason + the owner's refund reality (الإلغاء مجاني دائماً، وأي مبلغ دفعته للسائق مباشرة تُسوّيه لك إدارة برق); the driver notified too. `boarded` bookings are NOT touched — those passengers are on the vehicle and complete as usual. Idempotent. UI: per-trip «إلغاء الرحلة» in the admin trips table with the inline reason arm. |
| غياب السائق (driver absence) | Operational, by design: the admin cancels the trip with `admin_cancel_trip` (reason e.g. «تعذّر حضور السائق») — passengers are notified and can rebook. No separate absence subsystem; a no-driver pool request already closes itself via the Stage 9 sweep (15-minute acceptance timeout → `no_driver`). |

## 6. Cutover (parent agent)

1. **SQL first**: paste `sections/s1…s5` verbatim, in order, into
   the Supabase SQL editor (project `barq`, ref
   `ugrpfxakunipipmkvhsd`), one section per run. Verify with the
   read-only queries in §7 after each.
2. **Client second**: publish the v43 client (`index.html`,
   `sw.js`, `js/config.js`, `js/app.js`, `tests/` not shipped) to
   `alqumani/barq` main. Verify by direct fetch: footer «الإصدار
   43», `sw.js` cache `barq-v43`.
3. The order matters only for honesty, not safety: the v42 client
   never calls the new RPCs; the v43 client degrades honestly
   against a pre-cutover server (every new call 404s into the
   existing connection notice; the close-time setting reads as
   "off").

## 7. Verification queries (read-only)

```sql
-- s1: the new setting + columns
select booking_close_minutes from public.settings where id = 1;  -- 30
select column_name from information_schema.columns
 where table_schema='public' and table_name='bookings'
   and column_name like 'reminded_%';                            -- 2 rows
select column_name from information_schema.columns
 where table_schema='public' and table_name='trips'
   and column_name='started_at';                                 -- 1 row
-- s2/s4/s5: the new functions exist
select proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and proname in
 ('driver_mark_boarded','run_booking_reminders','driver_start_trip',
  'driver_report_trip_issue','admin_cancel_trip');               -- 5 rows
-- s2: 'boarded' is a legal booking status
select pg_get_constraintdef(oid) from pg_constraint
 where conname='bookings_status_check';                          -- includes 'boarded'
```

## 8. Rollback

Client: republish the v42 files. Server: the package is additive
except three re-issued functions (`book_trip_seats`,
`complete_booking`, `cancel_booking`) — restore their Stage 9 /
Stage 4 bodies from `backend/stage9/sections/s3-booking-mode.sql`
(+ s9) and `backend/stage4/sections/s7d-rpc-complete-booking.sql` if
ever needed; the new columns/functions can stay harmlessly (an
unused `boarded` value in the CHECK, an unread `started_at`). No
data migration exists to undo: a booking already in `boarded`
still completes through either body once re-issued per §1.2 — if
rolling back the client only, leave the s2 `complete_booking` in
place.

## 9. Observed, deliberately NOT touched

- **Stage 9 filed-SQL divergence (pre-existing):** the filed
  `stage9/sections/s3-booking-mode.sql` `book_trip_seats` sets a
  CliQ `payment_status` and inserts the payments row even in
  driver-approval mode, while the Stage 9 contract (§1.3) and the
  test fake say approval mode creates neither (both appear at
  approval). The Stage 11 re-issue (s3) preserves the filed SQL
  body byte-for-byte apart from its two marked deltas — changing
  live money behaviour is outside this bundle's scope. Flagged for
  the parent/owner to reconcile separately.
- The Stage 10 note stands: `bookings_pool` still exposes
  `price_snapshot` pre-acceptance (fares are public by design).

## 10. Tests

`tests/v43-stage11-bundle2.test.js` (the v42 suite carried forward,
re-pinned to v43, plus the T-series): the fake gains the five new
RPC mirrors, the close-time + confirmation deltas in
`book_trip_seats`, boarded-aware `complete_booking` / `cancel_booking`
mirrors, `settings.booking_close_minutes`, `trips.started_at`, and
the bookings' reminder stamps. Older suites re-pinned 42 → 43
wherever they assert the version stamp / cache name. Full suite:
`TZ=UTC node --test tests/*.js`.
