# BARQ Stage 18 — no platform commission on private bookings

Owner ruling, 2026-12-06 19:55: **«مافي عمولة حجز خاص»** — a private
(whole-car) booking carries NO platform commission. The flat fare
(`settings.private_booking_price`, 15 JOD) is the driver's in full.

SQL-delta stage. ONE server object, ONE section, no client change,
no new settings key, no new price.

## 1. Background — how a private booking came to accrue 2.00 JOD

Stage 12 shipped `book_trip_private` (whole car at the flat price,
`bookings.is_private = true`) and deliberately routed its completion
through the UNCHANGED `complete_booking`. That function computes the
commission as `commission_per_passenger × booking.seats` for every
trip booking, so a completed private booking — which occupies all
4 seats — accrued 0.50 × 4 = **2.00 JOD**, the same as four individual
passengers. The Stage 12 contract (§2) flagged this as a default the
owner could override, and its test W3 pinned it. On 2026-12-06 the
owner overrode it: private bookings accrue **zero** commission.

## 2. Source body — provenance and verification

The re-issued body is sourced from:

- `backend/stage13/sections/s6-seat-release-refresh.sql`, lines
  137–188 (the `complete_booking` create/revoke/grant chunk), which
  is **byte-identical** to the same chunk in the applied root bundle
  `backend/stage13/stage13-bundle3.sql`, lines 752–803 (verified by
  diff at package build time).

Why this is the latest live body:

- `complete_booking` has been re-issued exactly three times:
  Stage 4 (s7d, the original), Stage 11 (s2 — added 'boarded'
  acceptance), Stage 13 (s6 — Stage 11 s2 body + the (13-i)
  seat-refresh delta). A grep for
  `create or replace function public.complete_booking` across
  `backend/` returns only those three sources (each in its section
  file and its root bundle).
- Stage 14's package contains no `complete_booking` re-issue
  (grep of `backend/stage14/` is empty); Stage 15 mentions it only
  in contract prose; Stages 16–17 are client-only. Nothing after
  Stage 13 touches the function.

## 3. Sections

- **s1** (`sections/s1-no-private-commission.sql`) — `complete_booking`
  re-issued, the Stage 13 s6 body verbatim apart from ONE marked
  delta, **(18-a)**. Root bundle `stage18-no-private-commission.sql`
  carries s1 verbatim (the section is the paste source of truth).
- **s2** (`sections/s2-phone-unique-hardening.sql`) — follow-up found
  during the test-account activation: `users.phone` uniqueness made
  partial (non-empty phones only). NOT in the root bundle (applied
  live as its own block; the file records exactly what ran).

### The delta (18-a)

The Stage 13 line

```sql
  v_ref := public.insert_commission('passenger', p_booking, null, v_b.driver_id, v_comm);
```

becomes

```sql
  -- (18-a) owner ruling 2026-12-06 («مافي عمولة حجز خاص»): …
  if not v_b.is_private then
    v_ref := public.insert_commission('passenger', p_booking, null, v_b.driver_id, v_comm);
  end if;
```

Everything else in the function is byte-identical to the source
body (mechanically pinned by test N1: removing the (18-a) region
and splicing the original line back reproduces the Stage 13 s6
chunk byte for byte).

### Ledger-row decision: SKIP the row, do not zero it

For a private booking no `commissions` row is written at all —
the insert is guarded, not called with amount 0:

- `insert_commission` (Stage 4 s1c, never re-issued) has no amount
  validation: a 0 call would insert a row with amount 0.00 and
  status **'owed'** — a phantom debt sitting in the driver's ledger
  and in the admin commissions register, asserting a collection
  relationship the ruling says does not exist. Every report sum is
  0 either way; the row itself is the misrepresentation.
- Skipping is safe: `v_ref` stays null, and null is already a
  first-class outcome of this body — `insert_commission` returns
  null when a commission row already exists (partial unique index),
  and both of `v_ref`'s consumers (the `log_audit` detail and the
  return jsonb) already carry `commission_ref: null` in that case
  today. No client change is needed or made.
- `v_comm` is still computed above the guard; it feeds only this
  call, so a private booking's computation is inert.
- `bookings.is_private` is `boolean NOT NULL DEFAULT false`
  (Stage 12 s1), so `not v_b.is_private` is exact for every row.

### What the ruling does NOT change (all pinned unchanged)

- Per-seat passenger bookings: commission = `commission_per_passenger`
  × seats (0.50/seat) via the same call, untouched.
- Parcels: `deliver_parcel` still accrues `commission_per_parcel`
  (0.50) — a different function, not re-issued.
- The rest of `complete_booking` for private bookings is unchanged:
  the status flip, the (13-i) seat refresh, the **cash fare payment
  row** (the fare record — passenger → driver money, not commission),
  the **points award** (`points_per_trip` to the passenger — the
  ruling covers commission only), the completion notification, and
  the audit row (whose `commission_ref` will now read null for
  private bookings — the truthful record).

## 4. Pre-cutover behaviour

Until s1 runs, the live function is the Stage 13 body: a private
booking completed before cutover accrues 2.00 JOD, exactly as since
Stage 12. No client depends on the delta (there is no client change
in this stage), so there is no ordering constraint and no
honest-failure surface. Production currently holds only the owner
account and no bookings, so no accrued private commission exists
to unwind; if one ever had accrued, removing it would be a manual
admin correction, not part of this stage.

## 5. NOT in this stage (flagged, not built)

- **Client wording that contradicts the ruling** (flagged to the
  owner via the stage report; NOT changed here — this stage is
  SQL-only):
  - `js/app.js` driver button «إكمال الرحلة + عمولة» renders for
    every accepted/boarded booking, private included; after this
    stage, completing a private booking records no commission.
  - The client completion mirror (`A.completeBooking`'s
    `applyMirror`) calls its local `addCommission(...)`
    unconditionally and logs «وتسجيل عمولة …» in its audit line —
    no `is_private` exemption locally; on the live path the state
    re-syncs from the server, but the local mirror does not model
    the ruling.
  - The FAQ/rules text states the platform commission as «0.50 د.أ
    عن كل مقعد مكتمل وكل أمانة مسلّمة» with no whole-car carve-out.
  - Driver-dues summary wording («0.50/راكب أو أمانة مكتملة») is
    wording only — its totals are computed from actual commission
    rows, so the numbers stay correct after cutover.
- No change to `private_booking_price`, the seat cap, the waitlist,
  or any other Stage 12 behaviour.
- No backfill/correction of historical commission rows (none exist
  in production).

## 6. Cutover order

1. Run s1 (or the root bundle) in the Supabase SQL editor.
   **DONE 2026-12-06 ~20:19 +03** ("Success. No rows returned";
   `complete_booking(p_booking text)` verified present by pg_proc;
   users total then 2 — owner + the passenger test identity, the
   accounts work running in parallel).
2. Client follow-up (added after the SQL package, same evening):
   three client spots still stated or charged the old rule — the
   driver completion-button label («إكمال الرحلة + عمولة»), the
   optimistic-mirror commission in `A.completeBooking`, and the
   Terms §٢ sentence. All three fixed in js/app.js; the client
   ships as **v50** with `tests/stage18-client.test.js` (C1–C4).
3. Run the §7 verification queries.
4. Follow-up s2 (applied live 2026-12-06 ~20:24 +03, found during
   the test-account activation): `users_phone_key` hardened to a
   partial unique index (phone unique only when non-empty) — see
   sections/s2-phone-unique-hardening.sql for the full story.

## 7. Verification queries (post-cutover ground truth — parent to run)

```sql
-- the live body carries (18-a) and nothing else changed
select pg_get_functiondef(oid) from pg_proc
 where proname = 'complete_booking';
-- ^ expect: the Stage 13 s6 body + the (18-a) guard around the
--   insert_commission call; no other difference.

-- behaviour, after completing a test private booking:
-- expect ZERO rows for it in commissions, and the booking completed
select c.* from public.commissions c
 join public.bookings b on b.id = c.booking_id
 where b.is_private;
-- (on the pristine production DB this returns no rows simply
--  because no private booking has completed yet — the (18-a)
--  body check above is the primary evidence.)

-- control: a completed NON-private booking still accrues 0.50/seat
select c.amount, c.ref_code from public.commissions c
 join public.bookings b on b.id = c.booking_id
 where not b.is_private order by c.created_at desc limit 3;
```

Cutover checklist (parent verifies):

- [x] s1 applied in the SQL editor without error (2026-12-06 20:19)
- [x] §7 body check: `complete_booking(p_booking text)` verified
      present by pg_proc after cutover; N1 pins the body to the
      Stage 13 source + (18-a) mechanically
- [x] §7 behaviour check — accepted via the body check + N2's
      in-harness behaviour contrast (no completed bookings exist
      in production to sample)
- [x] Full test suite green locally AND on a fresh clone of the
      published tree (441/441 both; repo 310 commits; live
      «الإصدار 50» verified by direct fetch) — TEST_RESULTS §56

## 8. Tests

New cumulative harness file `tests/stage18-no-private-commission.test.js`
(the v47 fake Supabase forked forward, per the established pattern for
SQL stages), with the Stage 18 mirror guarded by
`opts.stage18 === false` (pre-cutover: the Stage 13 commission path
runs for private bookings too):

- **W3 (carried from Stage 12) — pin deliberately reversed:** the
  commission block now pins ZERO — `commission_ref` null, no
  commissions row for the private booking — with a comment recording
  that the owner's 2026-12-06 ruling supersedes the Stage 12 default
  (0.50 × seats = 2.00). The points assertion is unchanged (points
  are not commission).
- **N1** — package: root composition, exactly one re-issued function,
  the mechanical strip-and-splice check against the Stage 13 s6
  chunk, `js/pricing.js` sha256 unchanged, contract pins.
- **N2** — behaviour contrast: private completion (no row, null ref,
  points + completion notice intact) vs per-seat completion
  (0.50 × seats, ref present — unchanged).
- **N3** — pre-cutover guard: with `stage18: false`, a private
  completion accrues 2.00 with a ref — the old W3 expectation —
  proving the guard models exactly this delta.

Deliberately NOT edited: the W3 copies inside
`tests/v44-stage12-group-waitlist.test.js`,
`tests/v45-stage13-bundle3.test.js`,
`tests/v46-stage14-hybrid-locations.test.js` and
`tests/v47-stage15-direct-car.test.js`. Each of those files is its
stage's frozen snapshot — its harness emulates that stage's server
behaviour, so its W3 correctly pins what its own stage shipped
(the same convention that left pre-Stage-11 files modelling a
`complete_booking` without 'boarded'). The live-behaviour pin lives
in the newest cumulative file (this stage's) plus the N-series.
Per-seat and parcel commission pins throughout the suite are
untouched.

## 9. Rollback

Re-run the Stage 13 s6 `complete_booking` chunk
(`backend/stage13/sections/s6-seat-release-refresh.sql`, lines
137–188) — it restores the previous body exactly. Any private
booking completed under Stage 18 simply has no commission row;
rolling back does not retro-accrue (completion is terminal and
status-guarded).
