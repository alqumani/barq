# BARQ Stage 15 (client v47) — «اطلب سيارة» direct request (PRD Phase 4)

Owner rulings implemented here:

- **Vision (2026-12-06 10:41):** BARQ is a fixed-price,
  public-transport-style platform; the scheduled-trips board is the
  HERO. The direct vehicle request exists but is SECONDARY — never
  the app's identity, never the landing focus, never a main nav
  item, never taxi-styled (no dynamic/negotiated/surge pricing, no
  driver-set prices).
- **Direct-car price (2026-12-06, design-image conflict #8):**
  fixed by the administration. The pool request already prices via
  the platform's existing fare function (`barq_price_trip` over the
  classified points, server-side in `request_booking`) — that IS
  the admin-fixed price. This stage invents no separate price and
  no new settings key (see §3).
- **Masking (Stage 9):** passenger contacts hidden from the driver
  before acceptance, revealed after. **Acceptance timeout:** 15
  minutes (`settings.acceptance_timeout_minutes`, set live in
  Stage 10); the sweep closes unaccepted pool requests as
  `no_driver` and notifies the passenger. **Payment:** cash or CliQ
  to the driver, driver confirms receipt. **Commission:** 0.50 per
  completed passenger booking via the existing `complete_booking`.
  **Cancellation:** anytime, free.
- **Plan item 4.5 (realtime dispatch layer)** is last + optional +
  needs its own owner decision — **NOT built** (see §5).

## 1. What already existed vs what this stage added (the audit)

This stage is mostly wiring and surfacing. The audit of the live
machinery (client v46 + the filed backend packages) found:

**Already working — verified, NOT rebuilt:**
- `request_booking` (Stage 14 s4 body): the broadcast pool request
  — platform pricing via `barq_price_trip`, `immediate` (⚡ الآن)
  or scheduled, the settings seat cap, contacts left NULL
  (masking by construction), the >30 km `pending_quote` path, GPS
  coordinates stored in the path jsonb (never priced).
- The driver pool screen (`driverHomeView` / `driverIncomingRow`):
  pending requests listed masked («راكب برق» + «تظهر بيانات
  التواصل بعد قبول الطلب»), accept/reject actions, the
  best-match hint, the advance-requests section.
  `accept_booking` (Stage 9 s9) fills the passenger's contacts at
  acceptance and notifies the passenger **with the driver's
  name**; the row then renders name/phone + call/WhatsApp buttons.
- The sweep (`sweep_booking_states`, Stage 9 s5): the 15-minute
  acceptance-timeout branch closes stale `pending_dispatch` rows
  as `no_driver` **and writes the passenger notification**; the
  past-trip-time branch closes as `expired`, also with a
  notification. (Verified in the filed SQL — no re-issue needed.)
- «حجوزاتي» (`myBookings`): the dual status tracks (Stage 11),
  the «🔎 نبحث لك عن سائق» line for `pending_dispatch`, the
  captain card once a driver is assigned, cancel / ticket /
  rating / track actions.
- Price-before-confirm: the results card and the confirmation
  sheet both render `priceBox` over the existing client fare path
  (`resultsPrice` → `priceForBooking`), and the server re-prices
  in `request_booking` regardless.
- Admin visibility: `adminBookings` renders ALL bookings
  (`bookingRows(state.bookings)`) — pool requests included, with
  the dual status tracks and the admin cancel action. Verified
  present; no fix needed.

**Genuinely missing — built by this stage:**
1. **A distinct «🚗 اطلب سيارة» entry point.** The only path to a
   pool request was search-first (home card → results → the
   «اطلب رحلة جديدة» card). Now: a subordinate tile on the
   passenger home (below the booking card and the other tiles) and
   a subordinate card UNDER the trips board open a dedicated view
   (`requestCarView`, tab `request` — registered in both shells'
   tab lists and folded into the home/driver nav highlight groups;
   it is NOT a bottom-nav item and NOT the landing tab). The view
   reuses the existing pool form (`bookingCardInner` in direct
   mode: identical fields/state — Stage 14 hybrid location rows,
   seats stepper, الآن/لاحقاً — with the search CTA swapped for
   the platform price box + «🚗 أرسل الطلب للسائقين») and the
   existing creation chain (`openConfirmRequest` → confirmation
   sheet → `confirmRequest` → `submitBook` → `request_booking`).
   A request sent from here is an ordinary pool request,
   indistinguishable in kind from one sent from the results card.
   The view's framing copy is honest: a broadcast to drivers at
   the fixed platform price, acceptance NOT guaranteed, the
   timeout closure named, the board offered first.
2. **The closed-request outcome in «حجوزاتي».** A `no_driver` /
   `expired` card showed only the status badge («ملغي — لا سائق
   متاح») — no explanation and no way forward (the «🔁 كرر
   الحجز» button existed only for completed/cancelled). Now the
   card carries the outcome line (`poolOutcomeHtml`: «لم يقبل أي
   سائق طلبك خلال مهلة القبول (15 دقيقة) — أُغلق الطلب» /
   the expired variant) plus two one-tap actions: «🚗 أعد
   الطلب» (`repeatBooking`) and «🚌 الرحلات المنشورة». To make
   re-request land in the right place, `repeatBooking` now sends
   a POOL repeat (booking with no `trip_id`) to the «اطلب
   سيارة» form; a published-trip repeat keeps landing on the
   search form, exactly as before.
3. **The «request received» notification.** `request_booking`
   wrote NO passenger receipt (the client alert was the only
   trace), unlike `book_trip_seats` (receipt since Stage 11).
   Closed by the stage's only SQL delta (§2).

## 2. Sections

| Section | Object | What it does |
|---|---|---|
| s1 | `request_booking` (16-arg) | Stage 14 s4 body re-issued with ONE marked additive delta: **(15-a)** after the booking insert, the passenger's «request received» notification (broadcast wording for `pending_dispatch`; admin-quote wording for `pending_quote`). The duplicate return precedes the insert, so a retried submission never double-notifies. The `barq_price_trip` call line is the Stage 9 s8 line **verbatim** — pricing untouched. |

Root bundle `stage15-direct-car.sql` = header + s1 verbatim
(the tests assert `root.includes(section)`).

## 3. Why no new price and no new settings key

The task's fallback condition — "unless the existing model
genuinely cannot express the direct-request case" — does not
hold: a direct request IS a pool request, and `request_booking`
already prices it with `barq_price_trip` over the classified
from/to points (route fare + division-distance tiers, all
admin-editable through the existing settings). The immediate
(⚡ الآن) case differs only in `trip_at`/`immediate`, not in
pricing inputs. A separate `direct_request_price` key would
create a second, divergent price for the same ride — the exact
fragmentation the owner's fixed-price ruling forbids. Nothing
was added.

## 4. Pre-cutover behaviour

The v47 client does not depend on the s1 delta for any function:
the receipt is a server-side notification row only. A v47 client
against a pre-cutover server behaves EXACTLY like v46 (the
request is created; no receipt row appears). Conversely the
re-issued `request_booking` is signature- and behaviour-identical
for every pre-v47 caller (form, chat flow, old clients) apart
from the added notification row. Either cutover order is safe;
there is no honest-failure surface to degrade because nothing
new can 404.

## 5. NOT in this stage (flagged interpretations)

- **Plan 4.2 (driver ordering by actual proximity):** not built.
  The plan's own acceptance needs the driver's voluntarily shared
  live location at REQUEST time; today location sharing exists
  only during an active trip (Stage 11's «بدء الرحلة» card), so
  there is no honest proximity signal to order by. The existing
  dispatch scoring (route/area/locality match + rating,
  `dispatchHintDriverId`) is unchanged. Building 4.2 on
  fabricated or stale positions would be theatre.
- **Plan 4.3 (OSRM distance/duration display on the request
  screen):** not built. The task's scope for this stage does not
  list it, and its honest precondition (coordinates for BOTH
  endpoints) holds only for untouched GPS classifications
  (Stage 14 §2) — a cascade-picked request has no coordinates to
  measure from, so the line would appear and vanish by input
  method. Flagged for a later stage if the owner wants it.
- **Plan 4.4 (driver_en_route / driver_arrived intermediate
  states):** not built. It adds two states to the booking state
  machine; this stage's mandate is surfacing WITHOUT changing
  the underlying state machine, and the passenger-facing
  lifecycle the owner asked for (pending → accepted with driver
  shown → completed/cancelled, plus the no-driver outcome) is
  fully surfaced with the existing states.
- **Plan 4.5 (realtime layer):** not built — last + optional +
  its own owner decision, per the plan and the task. The client
  polling/refresh + the notifications table remain the dispatch
  channel.
- The chat booking flow and the search-results request card are
  untouched — they already create the same pool requests.

## 6. Cutover order

1. Run s1 (or the root bundle) in the Supabase SQL editor.
2. Publish the v47 client (index.html «الإصدار 47», sw.js
   `barq-v47`, js/config.js Stage 15 header, js/app.js, tests).
3. Either order is safe (§4).

## 7. Verification queries (post-cutover ground truth)

```sql
-- the re-issued function exists with the 16-arg signature
select proname, pg_get_function_identity_arguments(oid)
  from pg_proc where proname = 'request_booking';
-- after any pool request is created, its passenger holds the receipt
select user_id, text, created_at from public.notifications
 where text like '🚗 تم استلام طلبك%' order by created_at desc limit 5;
-- production stays pristine: exactly the owner account
select count(*) from public.users;
```

## 8. Rollback

- Client: republish the v46 files (footer «الإصدار 46», cache
  `barq-v46`). The `request` tab simply stops being reachable;
  every booking created by v47 is an ordinary pool booking that
  v46 renders and operates unchanged.
- SQL: `request_booking`'s previous body is Stage 14 s4
  (`backend/stage14/sections/s4-request-booking-coords.sql`) —
  re-running it removes the receipt notice and nothing else.
  Notification rows already written are ordinary rows; they may
  simply be left in place.
