# BARQ — Stage 13 (client v45): Bundle 3 — seat map + trip segments + trip stops

Design-images application plan, Bundle 3: **أ3** the interactive seat
map with real per-seat inventory (IMG_0628 step 2, IMG_0647/0648),
**أ4** segment-based booking — a seat is reserved only for the
segment its passenger travels and resells after alighting
(IMG_0636/0637/0648), **أ5** trip stops as ordered points on the
route (IMG_0635 §2, IMG_0642/0643, IMG_0651). Sources: the plan
(~/workspace/goals/barq-intercity-transport-app-build/files/
design-images-application-plan.md) and the image notes
(~/workspace/barq/design-images/notes/batch-2.md … batch-4.md).

Owner rulings in force (unchanged): at most 4 passenger seats
(`settings.max_passenger_seats`, admin-editable, never hard-coded);
platform-fixed prices, admin-editable; any↔any booking between the
7 centres; passenger contacts hidden from the driver before
acceptance; NO minimum-passenger rule; cancellation anytime.

## 1. Design decisions (each one deliberate)

### 1.1 Seat storage — a `booking_seats` table (not an array column)
`booking_seats(booking_id uuid FK → bookings, seat_no int ≥ 1,
PK (booking_id, seat_no))`. Chosen over an `int[]` column on
bookings because everything this stage queries is per-seat: the
occupancy view, the overlap check inside the booking transaction,
and the public seat-map read all filter/join on individual seat
rows; an array column would force array operators into every one
of those paths and could not carry its own RLS story. Writes are
RPC-only (no insert/update/delete policies — the Stage 4
convention); reads mirror the parent booking's parties (passenger
/ trip driver / admin), so a passenger sees the seat numbers of
HIS bookings and the driver sees his trips' — exactly the rows the
ticket and the passenger list render.

### 1.2 The span lives on the booking: `bookings.board_idx / alight_idx`
A trip's POINT LIST is `[from_center, …stops by seq, to_center]`,
indices `0..N`. A booking occupies its seats over legs
`board_idx .. alight_idx-1`. Both columns are NULLABLE: NULL =
every pre-Stage-13 row = the full route (`coalesce(board_idx, 0)`,
`coalesce(alight_idx, N)` everywhere) — no backfill UPDATE of
history is needed for correctness. New bookings always write the
resolved indices. `bookings.from_center / to_center` carry the
EFFECTIVE pair (boarding/alighting centres): pricing,
notifications and the ticket already key off those columns, so a
segment booking flows through every existing surface unchanged.

### 1.3 Stops are CENTRES-ONLY — FLAGGED interpretation
`trip_stops(trip_id, seq, center_id → centres)` — a stop is one of
the 7 centres. The images' worked examples are all centre-level
(عمّان ← جرش ← عجلون ← إربد, IMG_0636/0637), the images' own
pricing table is a centre-pair table (IMG_0640 §7), and the
platform fare function `barq_route_fare(board, alight)` is defined
on centre pairs. **FLAGGED GAP:** IMG_0635 §2 also describes
sub-areas / named boarding points along the route. A locality
stop has NO fare row — pricing it would fall through to the
settings default fare, i.e. inventing a price the administration
never set. Locality-level stops are therefore NOT built; they
need an owner decision (a fare source for locality pairs) and fit
naturally into the hybrid-locations phase (PRD Phase 3), where
locality coordinates/classification land. Until then: CENTRES-ONLY
stops, honestly labelled in the UI («محطة توقف» over the 7
centres).

### 1.4 `trips.seats_taken` = PEAK leg occupancy (`trip_refresh_taken`)
Occupancy is per-leg now: a seat sold جرش→عمّان does not occupy
the عمّان→عجلون leg. The scalar the board, the waitlist budget
and `book_trip_private`'s empty test all read becomes the PEAK:
`max over legs of live occupancy`, where a leg's occupancy counts
each live booking's seat ROWS (or its `seats` count while it has
no rows — legacy rows) over spans covering the leg. Live =
`awaiting_driver / accepted / assigned / boarded`; `completed` is
excluded so completing a segment booking at its alighting stop
frees the seat for the later legs (the أ4 resale). The refresh
also owns the status flip: `full ⟺ peak ≥ seats_total`, applied
only while the trip is `open`/`full` (a cancelled/done trip is
never resurrected).

**Equivalence (proven in tests, G8):** on a stop-less trip there
is exactly one leg, every span covers it, and the peak is the sum
of live seat counts — the pre-Stage-13 arithmetic exactly,
including that a cancel subtracts exactly. Every pre-Stage-13
trip is stop-less, so no live behavior changes for them.

**Fragmentation corner (documented, accepted):** with stops,
`seats_total − peak` is an UPPER bound on full-route availability
(leg 1 may fill seats {1,2} while leg 2 fills {3,4}: peak = 2,
yet no seat is free over the whole route). The seat map — not the
scalar — is the authority for what can actually be booked; the
server's per-seat range check decides. The board keeps showing
the scalar-derived «متبقٍ N» as before.

### 1.5 Backfill under the lock
Pre-Stage-13 bookings hold counts, not seat rows. The first
Stage 13 `book_trip_seats` call on a trip materializes rows for
every live seat-less booking on it (lowest free seats first, in
`created_at` order, over each booking's own span) INSIDE the same
transaction, under the trip row lock — so the per-seat check that
follows sees the true occupancy and no legacy passenger can be
double-seated. From then on the trip is fully row-based.

### 1.6 Who refreshes, who derives
Re-issued with the refresh (delta 13-h): `cancel_booking`,
`decline_trip_booking`, `driver_mark_no_show` — each flips the
booking status FIRST, then refreshes under the same conditions
its old arithmetic release ran. `complete_booking` refreshes ONLY
when the trip has stops (13-i): on a stop-less trip completion
never moved `seats_taken` before Stage 13 and still does not.
Deliberately NOT re-issued: `admin_cancel_trip` (the trip is
cancelled; occupancy is moot and derives empty),
`sweep_booking_states` (Stage 9 s5 flips accepted→no_show without
touching seats — the freed seats materialize through the derived
occupancy view immediately and through the scalar at the next
seat-writing RPC on that trip; same model as admin-cancel),
`approve_trip_booking` / `driver_mark_boarded` (no seat movement).
**Every** release path frees the exact seats + span held, because
occupancy derives from live statuses + `booking_seats` rows: a
status flip IS the release; the rows stay as history.

### 1.7 Waitlist interplay (Stage 12, unchanged semantics)
`run_waitlist_notifications` still budgets from the scalar
(`seats_total − seats_taken − notified`), which is now the peak.
On stop trips the budget is an upper bound (§1.4): the pass may
notify a waiter when only segment seats are free — the
notification is explicitly "not a reservation" (Stage 12 ruling),
and the waiter's own booking attempt meets the seat map. No
Stage 12 code changes.

## 2. Sections

- **s1 — schema:** `bookings.board_idx/alight_idx`; `trip_stops`
  (unique (trip_id, seq) + (trip_id, center_id); RLS read for
  authenticated — route info is public, the trips precedent; no
  direct writes); `booking_seats` (RLS parties/admin; RPC-only
  writes); `published_trips` re-issued with `stops` appended (the
  ordered centre ids, `[]` when none); NEW `trip_seat_map` view
  (security_invoker=false like published_trips): trip_app_id,
  seat_no, board_idx, alight_idx for LIVE bookings only — the
  public occupancy the seat map draws. NO passenger identity
  columns exist in it, so the pre-acceptance masking ruling holds
  by construction. Anon revoked; authenticated granted.
- **s2 — helpers:** `trip_points(trip)` (the ordered point list
  as jsonb) + `trip_refresh_taken(trip)` (§1.4). Internal:
  revoked from public/anon, no authenticated grant (the
  barq_route_fare pattern — called inside definer RPCs).
- **s3 — publish_trip:** the 6-arg signature is DROPPED, the
  7-arg issued (`p_stops jsonb default null`). Stops validated
  BEFORE any write: array, ≤ 5, each a known centre, ≠ from/to,
  distinct — else 'bad stops'. The declared order is kept as-is
  (no geometry exists to validate against — the same honesty as
  from/to). Trip + stops land in one transaction; client_key
  idempotency as before.
- **s4 — book_trip_seats:** the 4-arg signature is DROPPED, the
  7-arg issued (`p_seat_numbers int[]`, `p_board`, `p_alight` —
  all defaulted, so an omitted-argument call behaves exactly as
  pre-Stage-13). Guard order = Stage 11 s3 with marked deltas:
  (13-a) the status gate opens to (open, full) — the per-seat
  range check is the real gate now (on a stop-less trip a full
  trip still refuses through it, G3); (13-b) the segment resolves
  against the point list, board before alight, else 'bad
  segment'; (13-c) the legacy backfill (§1.5); (13-d) the seat
  pick — explicit numbers: count = p_seats ('seat count
  mismatch'), distinct ('duplicate seat'), 1..seats_total ('seat
  out of range'), free over the span ('seat taken'); omitted →
  auto-assign the lowest free over the span, fewer → 'full';
  (13-e) the price is `barq_price_trip(board, alight, …)` — the
  EXISTING fare function on the effective pair, no new pricing
  model; (13-f) the Stage 11 notices name the effective pair
  (byte-identical for full-route bookings). The response gains
  `seat_numbers`, `board_idx`, `alight_idx`. The Stage 11 body is
  otherwise preserved clause-for-clause — INCLUDING the known
  Stage 9 contract divergence (the CliQ payment row is created in
  driver-approval mode), flagged in Stage 11 CONTRACT §9 and
  deliberately not silently fixed here either.
- **s5 — book_trip_private:** the Stage 12 body with delta
  (13-g): the booking takes seat rows for ALL seats 1..seats_total
  over the full span (board_idx 0, alight_idx = last point); the
  direct seats_taken update is replaced by insert-then-refresh
  (peak = seats_total, status flips 'full' — the same values).
  Commission unchanged: completion still charges
  commission_per_passenger × seats (= 2.00 JOD at 4 seats — the
  Stage 12 flagged ruling).
- **s6 — release writers:** §1.6.

## 3. Client (v45)
- Loads (all failure-tolerant): `trip_stops`, `booking_seats`,
  `trip_seat_map`; `seatMapOk` records whether the occupancy read
  really answered. Seat numbers index by booking uuid; stops merge
  onto trips from both `published_trips.stops` and the table read.
- Board + details: «📍 يمر بـ: …» when a trip has stops.
- A full trip WITH stops keeps its booking cell (segments may
  still sell) with the waitlist cell above it; a full stop-less
  trip is the Stage 12 waitlist cell, unchanged.
- Confirmation screen: segment pickers (only when the trip has
  stops) + the seat map (IMG_0647 colours: green free / red taken
  on YOUR span / blue selected / grey driver seat). Seat taps set
  the count; the price follows the effective pair. When the
  occupancy read did not answer (pre-cutover), the screen says the
  map is unavailable and the booking auto-assigns — it never draws
  a map it cannot stand behind.
- `book_trip_seats` is called with the new parameters; the
  server's returned `seat_numbers` win over the local selection.
- Ticket / حجوزاتي / verification / driver passenger lists render
  «مقعد N» / «مقاعد 1، 3» when the booking holds numbered seats,
  the plain count otherwise (pre-Stage-13 bookings unchanged).
  The ticket adds a «مقطع من رحلة» row for segment bookings.
- Publish form: three optional stop selects (order = field
  order); publish_trip is called with `p_stops`.
- Pre-cutover: the new-parameter calls 404 → the existing honest
  failure path (connection notice, NO local mirror) — proven in
  G10. Old-signature behavior is preserved server-side by the
  parameter defaults, and the pre-cutover server still serves
  old-style calls (G10).

## 4. What was NOT built (flagged, not invented)
- **Locality-level stops / boarding points** (§1.3): no fare
  source exists; owner decision + the hybrid-locations phase.
- **Per-segment pricing tables**: the images' numbers are
  explicitly illustrative («أرقام افتراضية لتوضيح الفكرة فقط»,
  IMG_0640 §7); the platform's existing centre-pair fare function
  IS the segment price source. Nothing new was invented.
- **Stop editing after publish**: points are immutable (a span's
  indices must mean the same thing for every booking on the
  trip); a driver who needs different stops publishes a new trip.
- **GPS-proximity stop rules** (IMG_0643's "within X m of the
  path" + blacklist policy): they belong to the hybrid-locations
  phase (no coordinates exist for stops yet — centres only).
- **Seat-map layouts for >4 seats / van diagrams** (IMG_0647's
  14-seat illustration): the owner's cap is 4 passenger seats;
  the map renders 1..seats_total generically, so a future cap
  raise needs no new layout work.

## 5. Cutover order
1. Apply `stage13-bundle3.sql` (or s1→s6 in order) in the
   Supabase SQL editor. All additive; the two signature drops
   (publish_trip 6-arg, book_trip_seats 4-arg) are safe because
   the v45 client is published in the same window and the new
   signatures carry defaults for every added parameter.
2. Publish the v45 client (index.html, sw.js, js/config.js,
   js/app.js, css/style.css, tests).
3. Run the verification queries (§6).

## 6. Verification queries (read-only)
```sql
select column_name from information_schema.columns
 where table_schema='public' and table_name='bookings'
   and column_name in ('board_idx','alight_idx');          -- 2 rows
select table_name from information_schema.tables
 where table_schema='public'
   and table_name in ('trip_stops','booking_seats','trip_seat_map'); -- 3 rows
select proname, pg_get_function_identity_arguments(oid)
  from pg_proc where proname in
 ('trip_points','trip_refresh_taken','publish_trip','book_trip_seats',
  'book_trip_private','cancel_booking','decline_trip_booking',
  'driver_mark_no_show','complete_booking');               -- new signatures present
select count(*) from public.users;                          -- unchanged (owner only)
```

## 7. Rollback
The client rollback (republish v44) is sufficient on its own:
v44 calls the old signatures — publish_trip's 6-arg form no
longer exists after s3, so v44 publishing would fail honestly
(book_trip_seats' old 4-key call still matches the 7-arg
defaults and works). A full SQL rollback (drop the two views'
extra column is not possible in place — recreate published_trips
without `stops`; drop trip_seat_map / trip_stops / booking_seats;
drop the two bookings columns; re-issue the Stage 11/12 RPC
bodies from their packages) is documented here for completeness
but is NOT expected to be needed: every Stage 13 object is
additive and inert for pre-Stage-13 flows.
