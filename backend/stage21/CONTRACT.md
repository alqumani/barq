# Stage 21 — E2E campaign fixes (2026-12-06)

Source: the owner's end-to-end test campaign order (2026-12-06 22:50) and its
execution the same night (workspace: ~/workspace/barq/testing/campaign-2026-12-06/).
Two proven defects, both server-side, both fixed by re-issuing ONE function
each from its latest live body with ONE marked delta. No client change, no
schema change, no business-rule change.

## F1 (عالية) — cancel_booking: any signed-in user could cancel any unassigned pool request
- Evidence: campaign probe — driver2 (not assigned, not the passenger) called
  cancel_booking on a pending_dispatch request owned by passenger1 → 200,
  booking cancelled, passenger notified «أُلغي حجزك».
- Cause: the ownership check used `v_b.driver_id <> v_uid`; for a
  pending_dispatch row driver_id is NULL, `NULL <> uid` is NULL (not TRUE),
  so the AND chain never raised. The same hole let any PASSENGER cancel
  another passenger's pending request.
- Fix (21-a), sections/s1: the check becomes
  `passenger_id is distinct from v_uid and driver_id is distinct from v_uid`.
  Body otherwise byte-identical to Stage 13 s6.

## F2 (عالية) — accept_booking: no conflict guard
- Evidence: campaign A12r — driver1 accepted two pool requests for the same
  departure time (15:30) on different routes; both succeeded.
- Fix (21-b), sections/s2: before both accept paths (assigned-confirm and
  pool-accept), reject with 'conflicting booking' when the driver already
  holds a live booking (accepted/assigned/boarded) OR an open/full published
  trip whose trip_at is within ±60 minutes of the candidate's trip_at.
  The 60-minute window is the implementation choice for the owner's
  «طلب متعارض» rule; it is a single constant (3600 s) in the function body
  if he wants it wider/narrower.
- Body otherwise byte-identical to Stage 9 s9.

## F3 (عالية) — publish_trip: no conflict guard on the publish side
- Evidence: campaign probe — driver2, already driving irbid→zarqa at 11:00,
  published a second trip irbid→amman at 11:30 the same day; succeeded.
- Fix (21-c), sections/s3: publish_trip (Stage 14 s6 body) gains the mirror
  guard — reject 'conflicting trip' within ±60 minutes of another of the
  driver's open/full trips or of a live accepted pool commitment
  (trip_id is null). Bookings on his own trips are the same commitment and
  are not counted.

## F4 (متوسطة) — published_trips: vehicle info always NULL
- Evidence: the view returned vehicle_make/plate/year = null for every trip,
  and the passenger UI trip-details card showed no vehicle — a passenger
  cannot see the car's make/plate before boarding.
- Cause: the view joined `vehicles on v.id = t.vehicle_id`, but no writer
  populates trips.vehicle_id (publish_trip's insert has no such column);
  the live source is driver_profiles.vehicle_id, which publish_trip itself
  reads for capacity.
- Fix (21-d), sections/s4: the view's join becomes `v.id = dp.vehicle_id`.
  Retroactively fixes all existing trips. Client already renders the
  fields when present.

## F5 (منخفضة) — board badge «محجوز N من 4» used vehicle capacity, not the trip's seats
- Evidence: passenger UI pass — the Amman→Jerash trip (seats_total 3)
  showed «متبقٍ 3 مقاعد» and «محجوز 0 من 4» on the same card.
- Fix (client, v56): the three badge sites in js/app.js now divide by
  bookedSeats + availableSeats (the trip's own total). Version stamps
  bumped to «الإصدار 56» / barq-v56 with the pinning tests re-pinned.

## Retest (after cutover)
- PROBE re-run: non-assigned driver cancel of a pending request → 'not your booking'; the passenger's own cancel still works.
- A12 re-run: second same-time accept → 'conflicting booking'; a non-conflicting accept (different time) still works.
- A14 cash confirm-after-complete ordering verified (design behaviour, not a defect).
Evidence in TEST_RESULTS §61 and the campaign report.
