# BARQ Stage 4 — Contract (app-rewire worker)

Root SQL: `backend/stage4-trips-money.sql` (87,044 bytes) = header + the
34 sections in `backend/stage4/sections/` in filename order
(s1, s1b, s1c, s2a–s2c, s3a–s3d, s4a–s4b, s5a–s5d, s6a–s6b, s7a–s7e,
s8a–s8e, s9a–s9e, s10). LOCAL ONLY — nothing here has run live and
nothing has been published. Prerequisites: Stages 1–3 live. Cutover
pastes each section verbatim (Stage 3 protocol, TEST_RESULTS §41).
Known limits / deviations: root-file header items 1–12 (also §"Known
limits" below). Do NOT write TEST_RESULTS §42 here — another worker
does that after the app rewire.

## 1. Tables (Stage 4 changes only; full DDL is backend/schema.sql)

| Table | Stage 4 additions |
|---|---|
| `trips` | `app_id` text (blob id, unique where not null), `client_key` text (unique where not null), `vehicle_capacity` int, `driver_name` text, `accepts_parcels` bool default true. Dispatch indexes already in schema.sql (`idx_trips_driver`, `idx_trips_route`). |
| `bookings` | `app_id`, `client_key` (uniques as above), `passenger_name`, `passenger_phone`, `driver_name`, `rating` int, `immediate` bool default false, `pickup_path`/`delivery_path` jsonb, `pickup_locality`/`delivery_locality` text, `payment_passenger_marked_at`, `payment_driver_confirmed_at` timestamptz, `requires_quote` bool default false. |
| `parcels` | `app_id`, `client_key` (uniques), `sender_name`, `category`, `photo_name`, `reject_reason`, `rejected_by`, `rejected_at`, `pickup_path`/`delivery_path` jsonb, `pickup_locality`/`delivery_locality` text. Status CHECK widened with `rejected_suspicious`. `delivery_code` keeps the DELIVERY code (legacy mirror). |
| `parcel_codes` (NEW, s3b+s3d) | `parcel_id` uuid PK → parcels(id) cascade, `pickup_code` text, `delivery_code` text NOT NULL, `pickup_attempts`/`delivery_attempts` int default 0, `created_at`. RLS: sender + admin read only; NO direct writes (RPCs only). This table — not `parcels` — is the proof-code verification source. |
| `commissions` | `app_id` (unique), `ref_code` text (unique, e.g. `C-000001`), `driver_name`. UNIQUE per booking (`idx_commissions_one_per_booking`, partial) and per parcel (`idx_commissions_one_per_parcel`) — a duplicate commission is impossible. `status` owed/settled (schema.sql). |
| `payments` | `app_id`, `client_key`, `ref_code` (uniques, e.g. `PAY-000001`), `rejected_at`, `rejected_by` uuid → users(id). UNIQUE one fare per booking/parcel (`idx_payments_one_fare` on (kind, ref_id) where kind in ('booking','parcel')). Status CHECK widened with `rejected`, `granted`; method CHECK widened with `admin_grant`. `provider_ref` mandatory for CliQ — enforced in `declare_dues`, not by a NOT NULL (cash rows carry NULL). |
| `audit_log` | `actor_app_id` text added. Append-only: insert by definer RPCs only, read by admin only, no update/delete via API. |
| `ref_counters` (NEW, s1) | `prefix` text PK, `last` int ≥ 0. No API access at all. |
| `settings` | `welcome_points` int default 10, `points_per_trip` int default 1 (s3d). |
| `points_log` | No Stage 4 change (Stage 3). `complete_booking` writes it directly — see §4 note. |

Money model (unchanged): passenger pays DRIVER (cash, or CliQ to the
driver's own alias); platform dues come FROM drivers to CliQ
ALQUMANI / ALQUMANI1; NO platform wallet. Three ledgers: driver fare =
`payments` kind `booking`/`parcel`, direction `passenger_to_driver`;
BARQ commission = `commissions` (owed/settled); subscription dues =
`payments` kind `dues`/`subscription`, direction `driver_to_platform`.
`subscriptions` (Stage 3) holds the period only.

## 2. Pricing functions (all SECURITY DEFINER, no grant — internal)

| Function | Signature | Returns |
|---|---|---|
| `barq_tier(p_km numeric)` | km → tier | jsonb `{surcharge, requires_quote}` — tiers ≤7 +0, ≤15 +1, ≤30 +2, >30 quote (from `settings.distance_tiers`). |
| `barq_zone_charge(p_zone_id text, p_km numeric)` | zone + optional km | jsonb `{surcharge, requires_quote}` — passed km wins; else explicit zone surcharge; else `distance_km` tier; else type default. |
| `barq_locality_km(p_path_key text)` | `'gov\|liwa\|area\|locality'` | numeric km from `geo_localities.distance_km`, or NULL. |
| `barq_route_fare(p_from_center text, p_to_center text)` | centres | numeric — `route_pricing` either direction, else `settings.base_fare`. |
| `barq_price_trip(p_from_center, p_to_center, p_seats, p_pickup_zone_id, p_pickup_km, p_dropoff_zone_id, p_dropoff_km)` | | jsonb `{kind:'trip', routeFare, seats, fareTotal, geoCharge, total, requiresQuote, currency:'JOD', pickupSurcharge, dropoffSurcharge, geoMode}` — `total` NULL when either endpoint needs a quote. `geoMode` per `settings.geo_mode` (default `per_pickup_only`). |
| `barq_price_parcel(p_from_center, p_to_center, p_size, p_weight_kg)` | | jsonb `{kind:'parcel', routeFare, size, sizeFactor, base, weightKg, weightSurcharge, total, currency:'JOD'}` — `(route fare × size factor) + weight surcharge (0/1/2/3 at 5/10/20 kg)`; distance tiers do NOT apply (audit C7, preserved). |

Client price is a display hint only; every RPC re-prices server-side.

## 3. Helpers (SECURITY DEFINER, no grant — internal)

`next_ref_code(p_prefix text) → text` (`C-000001` / `PAY-000001`,
atomic upsert on `ref_counters`); `log_audit(p_actor_app_id,
p_action, p_entity, p_entity_id, p_details jsonb)` (actor resolved
from Auth via `users.app_user_id`; proof-code values are NEVER logged);
`caller_app_id() → text`, `caller_user_id() → uuid`,
`caller_is_suspended() → boolean` (Stage 3 profiles→users join);
`driver_can_work(p_user_id uuid) → boolean` (approved + active +
active subscription with `end_date >= current_date`);
`to_trip_tz(p_text text) → timestamptz` (naive local = Asia/Amman,
`Z`/offset = as given); `insert_payment_row(p_kind, p_ref_app_id,
p_payer, p_payee, p_amount, p_method, p_status, p_direction) → text`
(new payment `app_id`); `insert_commission(p_kind,
p_booking_app_id, p_parcel_app_id, p_driver_id, p_amount) → text`
(returns the `C-` ref, or NULL when the commission already exists).

## 4. RPCs (all SECURITY DEFINER, granted to `authenticated` only)

| RPC | Who may call | Behaviour / returns |
|---|---|---|
| `publish_trip(p_from_center, p_to_center, p_trip_at, p_seats, p_accepts_parcels, p_client_key)` | approved driver with active subscription, not suspended | Validates route/centres, seats 1–4 and ≤ vehicle capacity. Idempotent on `client_key`. Returns `{trip_app_id, trip_id, duplicate}`. |
| `book_trip_seats(p_trip, p_seats, p_pay, p_key)` | any non-suspended signed-in user | Row lock `FOR UPDATE` on the trip + server price + capacity guard + atomic `seats_taken` increment (no double-booking). Status `accepted`; CliQ creates the one fare row (`pending_driver_confirmation`). Idempotent on `p_key`. Returns `{booking_app_id, booking_id, duplicate, total, seats_taken}`. Prices from centres only (geoCharge 0) — published-trip seats never carried the pickup surcharge (audit C8, preserved). |
| `request_booking(p_from, p_to, p_pz, p_dz, p_pk, p_dk, p_addr, p_seats, p_pay, p_dt, p_now, p_key)` | any non-suspended signed-in user | Server pricing from the geo path keys (`barq_locality_km`). >30 km → `pending_quote`, NO snapshot, NO dispatch. Else `pending_dispatch` + frozen snapshot. CliQ creates the one fare row with `payee` NULL (driver unknown yet). Idempotent on `p_key`. Returns `{booking_app_id, booking_id, duplicate, status}`. |
| `submit_parcel(p_from, p_to, p_pz, p_dz, p_pk, p_dk, p_size, p_weight, p_desc, p_cat, p_rname, p_rphone, p_key)` | any non-suspended signed-in user | Server price; generates two distinct random 4-digit codes; returns `{parcel_app_id, parcel_id, duplicate, total, pickup_code, delivery_code}` — codes to the SENDER only. A retried key returns ids only (caller already holds the codes). |
| `accept_booking(p_booking)` | eligible driver (`driver_can_work` + `accepting`) | Atomic open-dispatch claim: `pending_dispatch` + no driver → `accepted`; legacy `assigned`→`accepted` for the assigned driver; already-accepted-by-me returns `duplicate:true`. Returns `{booking_app_id, status, duplicate}`. |
| `reject_booking(p_booking, p_no_driver)` | eligible driver | Appends caller to `tried_driver_ids`, clears driver; `p_no_driver` → `no_driver`, else stays `pending_dispatch`. Returns `{booking_app_id, status}`. |
| `claim_parcel(p_parcel)` | eligible driver who `accepts_parcels`, within size/weight maxima | Atomic conditional `UPDATE … WHERE driver_id IS NULL AND status='pending'` — exactly one driver wins. Returns `{parcel_app_id, status:'assigned'}`. Notifies the sender. |
| `pickup_parcel(p_parcel, p_code)` | the assigned driver | Verifies the PICKUP code server-side. Wrong code returns `{ok:false, error:'wrong_code', attempts_left}` (NOT a raise, so the attempt counter survives); 5 wrong tries exhaust the stage. Success → `picked_up` + sender notification. Returns `{ok, status}`. |
| `deliver_parcel(p_parcel, p_code)` | the assigned driver | Verifies the DELIVERY code (different from pickup). Success, in ONE transaction: `delivered` + parcel commission 0.50 + cash fare record + sender notification. Already-delivered returns `duplicate:true`. Returns `{ok, status, commission_ref}`. |
| `complete_booking(p_booking)` | the booking's driver, or admin | `accepted` → `completed`. Commission = 0.50 × seats (per-seat, audit C3). Cash fare gets its ONE record (`paid_to_driver`); CliQ row already exists. Points (`settings.points_per_trip`, default 1) + passenger notification, same transaction. Duplicate completion returns `duplicate:true`. Returns `{booking_app_id, status, commission_ref, points_awarded}`. NOTE: points are written here directly (same unique guard as `award_points`) because the Stage 3 RPC authorises a driver only by looking the booking up in the BLOB and cannot authorise table bookings. |
| `confirm_fare_payment(p_booking, p_step)` | `mark_paid`: the passenger; `confirm`: the booking's driver only | v23 handshake. `mark_paid` stamps `payment_passenger_marked_at` (booking `accepted`/`completed`). `confirm` requires the passenger stamp first; CliQ fare row → `confirmed` (+ `confirmed_at/by`, `payee` filled in); cash fare row (`paid_to_driver`, created at completion) → booking `payment_status='confirmed'`, returns `cash:true`. Already-confirmed returns `duplicate:true`. |
| `declare_dues(p_amount, p_provider_ref)` | driver (approved or any `profiles.role='driver'`) | Declares a CliQ dues transfer to ALQUMANI/ALQUMANI1. `provider_ref` MANDATORY — empty/missing raises. Creates `payments` kind `dues`, `pending_admin_confirmation`, direction `driver_to_platform`. Does NOT reduce owed (v32 honest-dues rule). Returns `{payment_app_id, status}`. |
| `confirm_dues(p_payment)` | admin only | `pending_admin_confirmation` → `confirmed` (+ `confirmed_at/by`). Settles the driver's OLDEST owed commissions FIFO up to the amount (running-sum window); remainder = subscription/other dues, recorded in audit details. Returns `{payment_app_id, status, settled_commissions:[ref...]}`. |
| `reject_dues(p_payment, p_reason)` | admin only | → `rejected` (+ `rejected_at/by`, reason in audit). Every commission stays owed. Returns `{payment_app_id, status:'rejected'}`. |
| `admin_set_quote(p_booking, p_total)` | admin only | `pending_quote` → `pending_dispatch` with a frozen snapshot (`quotedByAdmin:true`, `geoCharge = max(total − routeFare, 0)`). Returns `{booking_app_id, status, total}`. |
| `admin_approve_driver(p_app_user_id, p_approve, p_grant_free_month)` | admin only | Approve: `verification='approved'` + role `driver` in `users` AND `profiles`; optional free month inserts ONE active subscription (price 0, `founding_free`, +1 month) only if none is active. Reject: `verification='rejected'`, role back to `passenger`. Notifies the user. Returns `{app_user_id, approved}`. |
| `admin_suspend_user(p_app_user_id, p_suspend, p_reason)` | admin only | Sets `users.status` + `suspended_at/reason` (or clears on re-activate). Cannot suspend yourself or another admin. Notifies the user. Returns `{app_user_id, suspended}`. |

Every RPC writes an `audit_log` row (actor = Auth identity, never a
client-sent name) and raises (no partial writes) on any gate failure.
Idempotency keys: `publish_trip` / `book_trip_seats` /
`request_booking` / `submit_parcel` accept a `client_key` — a retry
returns the existing row with `duplicate:true` instead of creating a
second one.

## 5. Views

| View | Columns | Access |
|---|---|---|
| `public.published_trips` | `trip_app_id, from_center, to_center, trip_at, seats_total, seats_taken, accepts_parcels, status, driver_name, driver_rating, vehicle_make, vehicle_plate, vehicle_year` | `authenticated` SELECT; `anon` revoked. `security_invoker=false`. NO phone/email/CliQ. Only trips `open`/`full`. |

## 6. RLS summary (Stage 4 tables)

Reads per role; NO insert/update/delete policy for `authenticated`
anywhere (RPCs only); `anon` revoked everywhere.
- `trips`: any authenticated user may SELECT (open board).
- `bookings`: admin, or the passenger, or the driver.
- `parcels`: admin, or sender, or driver; plus any approved driver
  may SEE a `pending` unassigned parcel (to claim it — the proof code
  lives in `parcel_codes`, never in this row).
- `commissions`: admin, or the driver.
- `payments`: admin, or payer, or payee.
- `audit_log`: admin SELECT only.
- `parcel_codes`: admin, or the sender.
- `ref_counters`: no API access at all.

## 7. Seed — blob-id → UUID mapping

Namespace UUID `7ec1eeca-8c1d-5939-9b32-73a43ea36004`
(= `uuid5(uuid.NAMESPACE_DNS, 'barq-stage4')`); each id is
`uuid5(namespace, blob_id)`.

| Blob id | UUID | Notes |
|---|---|---|
| t1 | `be0b3887-cd22-5fe3-9634-676a564cf563` | driver1, mafraq→amman, 2026-12-05 08:00, 1/4 taken, open, parcels yes |
| t2 | `1c183cb5-1eec-5f8c-9e32-2f42e0ec9dd9` | driver2, amman→irbid, 2026-12-05 09:30, 0/4, open |
| t3 | `b0f78afd-fcd4-5d79-b567-043de536e6d7` | driver3, irbid→amman, 2026-12-05 07:15, 2/4, open, parcels no |
| t4 | `d6080b64-4826-59c7-be45-635bc39d1b82` | driver1, amman→mafraq, 2026-12-04 06:30, 4/4, done |
| b1 | `8541e38c-d899-53c3-bde0-847559d82e3d` | pass1, trip t4, completed, cash, confirmed, total 5 (5+0) |
| b2 | `91fb833c-5959-5665-8c6b-b6a4b4f97442` | pass2, no trip, accepted, door, z-mgheer, 2 seats, total 11 (5+1) |
| b3 | `32809b89-e494-55f8-ae7e-9cbbb6b45dc1` | pass1, trip t1, accepted, total 5 (5+0) |
| p1 | `5425aa27-d153-58c4-b513-f5f1348de8f2` | pass2→driver1, delivered, small 2 kg, total 5; pickup `9735`, delivery `7379` |
| p2 | `d288aee3-cc76-5dce-8309-285da65b2fc3` | pass1, pending, unclaimed, medium 6 kg, total 8.5; pickup `7118`, delivery `7060` |
| c1 | `f4cdf5a4-daec-5e70-8096-af72f48d39f0` | `C-000001`, passenger, ref b1, 0.50, **owed** |
| c2 | `4b9d7a7a-329f-5279-b147-bc89a9ca9dd1` | `C-000002`, parcel, ref p1, 0.50, **owed** |
| pay1 | `71725653-06c4-5a08-99e0-b1a22ac48ec3` | `PAY-000001`, booking b1, 5 cash, `paid_to_driver`, passenger_to_driver |
| pay2 | `76ed7b36-a8fa-52c6-a030-578eae302c90` | `PAY-000002`, parcel p1, 5 cash, `paid_to_driver`, passenger_to_driver |
| pay3 | `0fcfa76a-3f86-5ab4-b37b-2ca509cd5bb6` | `PAY-000003`, subscription, ref `u-driver2`, 10 cash, `received`, driver_to_platform |

Delivery codes are derived as `((pickup×7+1234) mod 9000)+1000`:
9735→7379, 7118→7060. The blob's pickup/delivery proofs both carried
`4831` (the single-code flaw); kept verbatim in the proof jsonb as
history — verification reads `parcel_codes` only. Commission status:
the blob carries no status, so BOTH are `owed` — b1 being completed
does NOT settle its commission (only a confirmed dues payment does,
via `confirm_dues`). Seed price check: p1 5×1+0=5; p2 5×1.5+1 (6 kg)
= 8.5 — both match the blob. `ref_counters` is advanced to
`('C', 2), ('PAY', 3)` by the seed.

## 8. Known limits / deviations (mirror of the root-file header)

1. Reference prefixes are `C-` / `PAY-` (the task's `BRQ-C-` /
   `BRQ-F-` were examples; `C-`/`PAY-` are the unique human refs).
2. Proof codes live in the `parcel_codes` TABLE, not as columns on
   `parcels` — parcel rows are readable by the assigned driver, so
   columns there would leak the codes (audit A6).
   `parcels.delivery_code` mirrors the delivery code only.
3. The subscription-dues ledger is `payments` kind `dues` /
   `subscription` (direction `driver_to_platform`, ref `PAY-*`), not
   a separate table; `subscriptions` holds the period only.
4. `complete_booking` writes `points_log` directly (same unique
   guard as `award_points`): the Stage 3 RPC authorises a driver
   only via the BLOB booking and cannot authorise table bookings.
5. No admin RPC to reissue proof codes after the 5-attempt lockout;
   reset is an admin SQL `UPDATE` on `parcel_codes` until Stage 5.
6. A CliQ fare row created at dispatch has `payee` NULL (driver
   unknown yet); `confirm_fare_payment` fills it in on confirm.
7. `declare_dues` validates amount > 0 only (no owed-cap check):
   `confirm_dues` settles owed commissions FIFO up to the amount;
   the remainder is subscription/other dues, in the audit details.
8. `next_ref_code()` increments even when the caller's
   `ON CONFLICT DO NOTHING` discards the row — ref numbers can have
   gaps, never duplicates.
9. Seed keeps the blob's own inconsistency verbatim: t4
   `seats_taken`=4 but only one seed booking (b1, 1 seat) references it.
10. Staff has no dedicated read policy in this stage: staff reads
    trips (open board) and `published_trips`, but bookings/parcels/
    money/audit rows are party-or-admin only — the app's staff
    screens keep working off the blob mirror until Stage 5 moves
    staff reads to the tables (Stage 5 scope).
11. `book_trip_seats` prices published trips from the centres only
    (geoCharge 0): audit C8 behaviour preserved, not fixed.
12. The widened CHECKs in s3b assume the live constraint names are
    the Postgres defaults (`parcels_status_check`,
    `payments_status_check`, `payments_method_check`). If the live
    schema was created with different names, the `DROP CONSTRAINT IF
    EXISTS` is a no-op and the `ADD CONSTRAINT` will fail on
    duplicate — verify live before re-running (see §9).

## 9. Live checks for the cutover worker (before running)

- `select count(*) from users` = 8 with `app_user_id` set, and
  `password_hash` all NULL (Stage 3 live-verified state).
- `select count(*) from geo_localities` = 702; `route_pricing` and
  `public_config` exist (Stage 2).
- Live constraint names:
  `select conname from pg_constraint where conrelid in
  ('parcels'::regclass, 'payments'::regclass) and contype='c';`
  must include `parcels_status_check`, `payments_status_check`,
  `payments_method_check` (see limit 12).
- After running: `trips/bookings/parcels/commissions/payments` =
  4/3/2/2/3 rows; `parcel_codes` = 2; anon GET on each returns 401;
  `select * from published_trips` returns the 3 open trips with no
  phone/CliQ column.
- Ground truth by state query, never by a browser agent's report
  (Stage 3 protocol).
