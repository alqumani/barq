# BARQ — Stage 10 (v42): design-images Bundle 1 — timetable board + e-ticket

Status: **BUILT LOCALLY (2026-12-06)** — package + client + tests are in
the repo; **NOTHING here has been run against the live project and the
client has NOT been published.** The live app stays v41 until the owner
runs this stage's single SQL section (SQL Editor) and the v42 client
is published. The only client call to a Stage 10 object is
`driver_mark_no_show`; it is failure-honest (tmCall fallback), so the
v42 client degrades gracefully on a pre-cutover server (test Q7) —
but the cutover order is still SQL first, client second.

Implements Bundle 1 of
`~/workspace/goals/barq-intercity-transport-app-build/files/design-images-application-plan.md`
(items أ1 + أ2 + ب1 + ب2). Owner rulings applied (plan §7–§8):
capacity stays the admin-editable `max_passenger_seats` (4); prices
stay platform-fixed (base fare + tiers, admin-editable — the board
and details show the same per-seat price the server will charge;
nothing here reprices); payment stays cash/CliQ to the driver; the
cancellation policy shown on the details card and the ticket is the
owner's ruling — **cancel at any time, no fee**, refunds settled by
the owner with the captain, no in-app refund mechanism; Ajloun stays
a centre (the board's centre filters are built from the live centres
list, so all seven appear); there is **no minimum-passenger rule** —
the rebuilt board card deliberately does NOT carry the old viability
badge («بانتظار اكتمال الحجز»): trips depart on schedule per the
owner's ruling. The `viabilityMinSeats` setting itself is untouched
(Bundle 2+ may retire it). Identity/branding is untouched (ON HOLD):
no colour, logo or tagline changes anywhere in this stage.

## 1. Scope per plan item

| Item | What | Where |
|---|---|---|
| أ1 | Trips screen rebuilt as a timetable board: day grouping, filters (from/to/date/seats), prominent seats-left counter, «مقعد واحد متاح» scarcity state, full trips shown as «ممتلئة» | client: `tripsView`, `boardTrips`, `boardCardHtml`, `seatsLeftBadge`, `boardDayLabel`, `A.boardSet/boardReset` |
| أ2 | Trip-details card before booking: route, driver + rating, vehicle, itemized price, cancellation policy | client: `tripDetailsView`, `A.openTrip`, tabs 'tripdetails' |
| ب1 | E-ticket per booking: booking number (BRK-######), QR code, trip/seat/price details (IMG_0662 layout) | client: `ticketView`, `ticketCodeOf/ticketCheckOf/ticketPayload`, `A.openTicket`, tabs 'ticket'; `js/qr.js` |
| ب2 | Driver ticket verification at boarding (camera QR scan or manual code entry, verifying the same payload) + driver «لم يحضر» action | client: `ticketVerifyCardHtml` (driver «رحلاتي»), `findTicketBooking`, `A.verifyTicket/scanTicket/markNoShow`; SQL: s1 |

## 2. Sections (one; root file = header + s1 verbatim)

1. **s1-driver-no-show.sql** — `driver_mark_no_show(p_booking)`:
   the driver's guarded writer for the `no_show` state that until now
   only the Stage 9 sweep could produce. Body mirrors `cancel_booking`
   (Stage 9 s3) clause for clause — profile + suspension gates, row
   lock, party check, seat release on trip-linked accepted bookings
   (reopening a 'full' trip), passenger notification, audit — with
   three deliberate deltas: only the assigned driver (or an admin)
   may call it; the source states are ('assigned','accepted'); the
   already-`no_show` case returns an idempotent `duplicate`. The
   `no_show` status itself already exists in the bookings CHECK
   (Stage 9 s5) — **no schema/constraint change in this stage**, no
   new columns, no other RPC touched, no pricing or money function
   touched.

Everything else in the bundle is client-side over existing objects,
by design:
- The board reads the same `state.trips` the overlay already builds
  from the trips table + `published_trips` view.
- Verification is local to the driver's own party rows: RLS already
  gives a driver exactly the bookings he is a party to, and
  `bookings_pool` (Stage 9) keeps everyone else's contacts out of his
  reach — a ticket can only verify against a booking that is already
  legitimately on his screen.

## 3. The ticket payload + QR (design decisions)

- **Payload:** `BARQ1.<bookingId>.<tripId>.<check>` where `<check>`
  is a 2-character base-36 FNV-1a tag over
  `bookingId|tripId|passengerPhone`. Both sides hold every input:
  the passenger's ticket renders from her own booking row; the
  driver's copy is the post-acceptance party row (contacts revealed
  by design, Stage 9). A screenshot of someone else's ticket fails
  the driver-scope check; a retyped number with a guessed tag fails
  the tag check. The tag is tamper-evidence for a staffed boarding
  check, not a cryptographic signature — the authoritative guard is
  that verification only ever matches the verifying driver's OWN
  bookings.
- **Human code:** `BRK-` + 6 digits, a stable FNV-1a derivation of
  the booking id (IMG_0662's shape). Printed on the ticket beside
  the QR; the driver can type it instead of scanning. Server app_ids
  are UUIDs — not typeable — which is why the short code exists; the
  QR itself carries the full id.
- **Seats on the ticket:** bookings hold a seat COUNT, not numbered
  seats (per-seat inventory is Bundle 3 / أ3), so the ticket shows
  «المقاعد: N» instead of IMG_0662's single seat number. This is the
  one deliberate layout deviation from the reference image.
- **QR generation:** `js/qr.js` — a small original encoder written
  for this stage (byte mode, ECC level M, versions 1–10, runtime-
  computed GF/RS tables, ISO penalty mask selection), rendering an
  inline SVG. No third-party code. Verified during development
  against the ZXing decoder: rendered PNGs of the matrices for a
  short payload, the real UUID-pair ticket payload (82 bytes → V5),
  a 206-byte payload (→ V10) and an Arabic UTF-8 payload all decode
  back to the exact input (§5). The node suite (Q2) additionally
  re-reads the matrix with an independent spec walk (format → mask →
  zigzag → byte stream) and asserts the payload round-trips.
- **QR scanning:** `js/vendor/jsQR.js` — jsQR 1.4.0 (Apache-2.0,
  © Cosmo Wolfe / the jsQR authors; license vendored alongside as
  `JSQR-LICENSE.txt`), used over `getUserMedia` frames only when the
  library is present AND the camera is granted. Any failure (no
  camera, denied permission, no library) falls back to manual entry
  with an honest message — the manual path verifies the identical
  payload, so scanning is a convenience, never a gate.
- **No 'boarded' status:** verification validates + displays; it does
  not write. The lifecycle stays accepted → completed via the
  existing `complete_booking` (commission + points live there). A
  dedicated boarded state belongs with Bundle 2's status separation
  (ب3), not smuggled into this bundle.

## 4. Client (v42)

- `tripsView` is the board: filter bar (من/إلى selects from the live
  centres, date input, seats select 1..`seatCap()`), then day
  sections («اليوم»/«غداً»/weekday + date) with trips in departure
  order and a «N رحلات» count badge (IMG_0626's header shape).
  `boardTrips` admits status 'open' AND 'full'; the seats filter
  keeps a full trip visible (shown as full) while dropping trips
  that cannot fit the requested party.
- `boardCardHtml` (also used by the chat's matching-trip offer):
  big departure time, route, driver + rating, vehicle + plate,
  per-seat price, `seatsLeftBadge` (left > 1 normal / == 1
  «مقعد واحد متاح» warn / 0 «ممتلئة»), booked-of-capacity badge,
  parcels badge, «تفاصيل الرحلة» + the unchanged inline booking
  action (`tripActionCell` → the v28 confirmation screen →
  `book_trip_seats`; the booking path itself is byte-identical).
- `tripDetailsView` (tab 'tripdetails'): departure + route, the
  driver card (the existing `tripDriverCard` when the driver's full
  record is in reach; otherwise a card built from the
  `published_trips` view's denormalized name/★ rating/vehicle —
  `applyTripsMoneyOverlay` now merges the board rows' driver facts
  onto their trips, and `tmRowToTrip` carries them when present,
  because the identity RLS keeps other drivers' full records out of
  a passenger's reach by design), vehicle year/capacity, seat state, the itemized
  per-seat price via the existing `priceBox` (display only — the
  server re-prices at booking, as always), the cancellation-policy
  notice (owner's ruling text), and the same booking action.
- `ticketView` (tab 'ticket'): opened from «🎫 التذكرة» on eligible
  bookings in «حجوزاتي» (statuses assigned/awaiting_driver/accepted/
  completed with a price snapshot). Layout follows IMG_0662: brand +
  status badge, «تذكرة رحلة», route band (departure time + date),
  rows for booking number / seats / pickup point / payment method /
  frozen price / driver, then the QR (js/qr.js SVG) with
  «امسح الرمز عند الصعود» and the BRK code for manual entry.
- Driver side: `ticketVerifyCardHtml` sits in «رحلاتي» above the
  parcels-on-trips card — code input + «تحقق» + «📷 مسح بالكاميرا»,
  result card (passenger, route, seats, fare + settlement badge,
  status) with the two-step «لم يحضر» arm; the same arm also appears
  on accepted rows in `driverIncomingRow`. `A.markNoShow` mirrors
  `cancel_booking`'s client pattern (optimistic seat release via
  `releaseTripSeats`, status flip, `tmRefresh`).
- Test seam: `BARQ_SYNC.ticketFor(id)` exposes the code/payload/check
  derivations (behind the existing `__BARQ_TEST_SEAMS__` opt-in only).
- Version: footer «الإصدار 42», `sw.js` cache `barq-v42` (precaches
  `js/qr.js` + `js/vendor/jsQR.js`), `js/config.js` Stage 10 header.
  Older suites' version pins were re-pinned 41 → 42, the standing
  per-stage pattern.

## 5. QR verification evidence (development-time, 2026-12-06)

Encoder output rendered to PNG (10 px/module, 4-module quiet zone)
and decoded with ZXing (zxing-cpp) — all exact matches:

| Payload | Bytes | Version | ZXing |
|---|---|---|---|
| `BARQ1.b101.t1.AB` | 16 | 2 | MATCH |
| `BARQ1.<uuid>.<uuid>.K7` (real ticket shape) | 82 | 5 | MATCH |
| `BARQ1.` + 200 chars | 206 | 10 | MATCH |
| `مرحبا برق` (UTF-8) | 17 | 2 | MATCH |

(The first development build had a swapped-term bug in the RS
generator polynomial; the ZXing check caught it — the data read back
cleanly but the ECC never verified. Fixed and re-verified above.)

## 6. Cutover

1. Run `backend/stage10/sections/s1-driver-no-show.sql` in the SQL
   Editor (or the root `stage10-bundle1.sql` — same content).
2. Verify (read-only):
   ```sql
   select proname from pg_proc where proname = 'driver_mark_no_show';
   -- expect: 1 row
   ```
3. Publish the v42 client files (index.html, sw.js, css/style.css,
   js/config.js, js/qr.js, js/vendor/jsQR.js, js/vendor/JSQR-LICENSE.txt,
   js/app.js).
4. Attack retest (throwaway accounts, the Stage 8 pattern): as
   driver B, `driver_mark_no_show` on driver A's accepted booking →
   400; as the passenger → 400; as driver A → 200 and the booking is
   `no_show`, the trip's seats_taken drops, the passenger has the
   notification; a repeat call → 200 `duplicate: true`.

Rollback: republish the v41 client (footer 41 / `barq-v41` cache) —
it never calls a Stage 10 object. The SQL object may stay in place
harmlessly, or be dropped (`drop function public.driver_mark_no_show(text);`)
— no data was created by it beyond the no_show transitions themselves,
which the sweep could equally have produced.

## 7. Tests

`tests/v42-stage10-bundle1.test.js` (Q1–Q7) on the cumulative harness:
the fake server mirrors s1 in the Stage 5 dispatcher (guarded by
`opts.stage10 === false` → 404). Q1 package/pins; Q2 the QR encoder
(geometry, format info, independent spec read-back, sizing, svg);
Q3 the board (day groups, scarcity, full-stays-visible, filters);
Q4 the details card; Q5 the ticket (code shape, payload, QR renders,
unconfirmed bookings get none); Q6 verification (tampered tag,
another driver's ticket, BRK + payload paths) and the no-show flow
(server state, seat release, passenger notification, RPC guards,
duplicate); Q7 pre-cutover degradation. Full suite:
`TZ=UTC node --test tests/*.js`.
