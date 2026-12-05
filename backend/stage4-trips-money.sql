-- ============================================================================
-- BARQ — Stage 4: trips/bookings/parcels + money RPCs + three ledgers
-- ============================================================================
-- Run ONCE in the Supabase SQL Editor (project ugrpfxakunipipmkvhsd),
-- AFTER Stages 1–3 have run live, and BEFORE publishing the v36 app
-- build. The whole file is IDEMPOTENT: every object is created with
-- IF NOT EXISTS / CREATE OR REPLACE / ADD COLUMN IF NOT EXISTS, every
-- policy is dropped before it is created, and every seed statement is
-- an INSERT … ON CONFLICT DO NOTHING keyed on a deterministic UUID —
-- running it twice changes nothing the second time.
--
-- This file is the EXACT concatenation of backend/stage4/sections/
-- s1, s1b, s1c, s2a–s2c, s3a–s3d, s4a–s4b, s5a–s5d, s6a–s6b, s7a–s7e,
-- s8a–s8e, s9a–s9e, s10, in that order. Edit the sections, re-concat.
-- The cutover pastes each section's text VERBATIM inside a task message
-- (Stage 3 protocol, TEST_RESULTS §41): never fetch-and-retype SQL.
--
-- WHAT THIS STAGE DOES (audit §14 Stage 4, items 12–14; closes B6/B7/
-- B15/C1/C3/C4/C6/C9/F1/F3/F4/F5/F7/F10/A6):
--   1. trips/bookings/parcels REPAIRED in place (they exist live from
--      schema.sql but are EMPTY): the columns the blob carries that the
--      tables never had (app_id/client_key mirrors, pickup/delivery
--      paths + localities, fare-handshake timestamps, requires_quote,
--      immediate, rating, parcel category/reject fields) plus dispatch
--      indexes. No existing column or constraint is dropped except the
--      three widened CHECKs in s3b (status/method enums gain the values
--      the app already writes: rejected_suspicious, rejected, granted,
--      admin_grant).
--   2. Per-role RLS on trips/bookings/parcels/commissions/payments/
--      audit_log/parcel_codes: reads per role (passenger own bookings,
--      driver own trips + assigned bookings/parcels + any pending
--      unassigned parcel to claim, admin everything, staff read-only
--      where the app allows — staff has NO read policy of its own here
--      and reads only what the admin/party policies grant through the
--      app's admin screens; see known limits). NO insert/update/delete
--      policy for authenticated on any Stage 4 table — all writes go
--      through the SECURITY DEFINER RPCs. anon is revoked everywhere.
--   3. Server-side pricing (s2): barq_price_trip / barq_price_parcel /
--      barq_route_fare / barq_tier / barq_zone_charge / barq_locality_km
--      — the pricing.js math, unchanged (tiers ≤7 +0, ≤15 +1, ≤30 +2,
--      >30 → requiresQuote, no total; parcel = (route fare x size
--      factor) + weight surcharge; route overrides win both ways).
--      The client price stays a display hint only.
--   4. RPCs (all SECURITY DEFINER, authenticated only, actor/ownership/
--      status gates inside, every one writing to audit_log): publish_trip,
--      book_trip_seats (row lock + server price + capacity guard + atomic
--      seats_taken), request_booking, submit_parcel, accept_booking,
--      reject_booking, claim_parcel (atomic WHERE driver_id IS NULL),
--      pickup_parcel, deliver_parcel (server-side code verification,
--      attempt limit 5 per stage), complete_booking (per-seat commission
--      + fare record + points + notification, one transaction),
--      confirm_fare_payment (passenger «تم الدفع» → driver «موافق»),
--      declare_dues / confirm_dues / reject_dues (v32 honest-dues rule),
--      admin_set_quote, admin_approve_driver, admin_suspend_user.
--   5. Three ledgers, each row with a unique human-readable reference
--      (C-000001 commissions, PAY-000001 payments, via the atomic
--      ref_counters table): driver fare = payments kind booking/parcel,
--      direction passenger_to_driver; BARQ commission = commissions
--      (owed/settled, one per booking/parcel ever, FIFO settlement);
--      subscription dues = payments kind dues/subscription, direction
--      driver_to_platform. provider_ref is MANDATORY for CliQ movements
--      (enforced in declare_dues; cash rows carry NULL). Append-only:
--      no UPDATE/DELETE policy or grant for authenticated on the ledger
--      tables, and no direct INSERT either (RPCs only).
--   6. Append-only server audit: audit_log written only from the RPCs
--      (log_audit helper, actor resolved from Auth + app_user_id + name);
--      read by admin only; no update/delete via API. Proof-code VALUES
--      are never written to audit_log (A14).
--   7. VIEW public.published_trips — the departure board: driver name /
--      rating / vehicle only, no phone/email/CliQ (public_identity
--      pattern, Stage 3).
--   8. Seed (GENERATED, s9b–s9e): the snapshot rev 32 rows — 4 trips,
--      3 bookings, 2 parcels (+ split proof codes), 2 commissions,
--      3 payments — on deterministic UUIDs (below).
--
-- PREREQUISITES (cutover order): Stage 1 (public.is_admin(),
-- public.profiles, pull/push_state) and Stage 2 (public.is_driver(),
-- geo_govs/liwas/areas/localities, route_pricing, public_config) and
-- Stage 3 (users.app_user_id, driver_profiles, points_log,
-- award_points, public_identity, barq-identity bucket) must already
-- have run live. After running, wait for PostgREST to pick up the new
-- columns/functions (a few seconds; GET /rest/v1/trips?limit=0 with the
-- anon key must return 401).
--
-- ROLLBACK: previous app build (v35) + the Stage 0 snapshot
-- (backups/app_state_snapshot_2026-12-05.json). The v36 app dual-writes
-- (tables + blob mirror) until Stage 6, so a v35 build pointed at the
-- same database keeps working from the blob values it already has.
--
-- WHAT THIS STAGE DELIBERATELY DOES NOT DO:
--   * No pricing-math change, no money-model change: passenger pays the
--     DRIVER (cash, or CliQ to the driver's own alias); platform dues go
--     FROM drivers to CliQ ALQUMANI/ALQUMANI1; NO platform wallet, no
--     automatic CliQ integration.
--   * No new features (feature freeze is in force).
--   * No Stage 5/6 scope: complaints/notifications reads migration,
--     privacy/terms pages, blob retirement, dual-write reconciliation
--     reporting, or the public landing page.
--   * No Auth / profiles changes (Stage 1 owns those); no geo/settings
--     changes beyond the two points columns in s3d (Stage 2 owns those).
--   * No live-location migration: driver liveLocation stays in the blob.
--   * No cancellation RPC with refund policy (audit F8/G-07: the refund/
--     no-show policy itself is still an open owner decision) — bookings
--     are cancelled only by admin SQL until Stage 5.
--
-- BLOB-ID → UUID MAPPING (uuid5, namespace 7ec1eeca-8c1d-5939-9b32-
-- 73a43ea36004 = uuid5(uuid.NAMESPACE_DNS, 'barq-stage4')):
--   t1 be0b3887-cd22-5fe3-9634-676a564cf563
--   t2 1c183cb5-1eec-5f8c-9e32-2f42e0ec9dd9
--   t3 b0f78afd-fcd4-5d79-b567-043de536e6d7
--   t4 d6080b64-4826-59c7-be45-635bc39d1b82
--   b1 8541e38c-d899-53c3-bde0-847559d82e3d
--   b2 91fb833c-5959-5665-8c6b-b6a4b4f97442
--   b3 32809b89-e494-55f8-ae7e-9cbbb6b45dc1
--   p1 5425aa27-d153-58c4-b513-f5f1348de8f2  (pickup 9735, delivery 7379)
--   p2 d288aee3-cc76-5dce-8309-285da65b2fc3  (pickup 7118, delivery 7060)
--   c1 f4cdf5a4-daec-5e70-8096-af72f48d39f0  (C-000001, owed)
--   c2 4b9d7a7a-329f-5279-b147-bc89a9ca9dd1  (C-000002, owed)
--   pay1 71725653-06c4-5a08-99e0-b1a22ac48ec3 (PAY-000001)
--   pay2 76ed7b36-a8fa-52c6-a030-578eae302c90 (PAY-000002)
--   pay3 0fcfa76a-3f86-5ab4-b37b-2ca509cd5bb6 (PAY-000003)
-- Live user UUIDs (seed.sql): admin 11111111-1111-1111-1111-111111111111,
-- staff 22222222-..., driver1 33333333-..., driver2 44444444-...,
-- driver3 55555555-..., driver4 66666666-..., pass1 77777777-...,
-- pass2 88888888-... (app_user_ids u-admin/u-staff/u-driver1..4/u-pass1/2).
--
-- KNOWN LIMITS / DEVIATIONS (also in backend/stage4/CONTRACT.md):
--   1. Reference prefixes are C- / PAY- (the task's BRQ-C-/BRQ-F- were
--      examples; C-/PAY- are the human-readable unique refs).
--   2. Proof codes live in the parcel_codes TABLE (pickup_code +
--      delivery_code + attempt counters), not as columns on parcels —
--      parcels rows are readable by the assigned driver, so columns
--      there would leak the codes (audit A6). parcels.delivery_code
--      keeps the DELIVERY code as a legacy mirror only.
--   3. The subscription-dues ledger is payments kind 'dues' /
--      'subscription' (direction driver_to_platform, ref PAY-*), not a
--      separate table; the subscriptions table holds the period only.
--   4. complete_booking writes points_log directly (same unique guard
--      as award_points): the Stage 3 RPC authorises a driver only by
--      looking the booking up in the BLOB, so it cannot authorise table
--      bookings. award_points stays the client-facing RPC (welcome).
--   5. No admin RPC to reissue proof codes after the 5-attempt lockout;
--      reset is an admin SQL UPDATE on parcel_codes until Stage 5.
--   6. A CliQ fare row created at dispatch has payee NULL (driver
--      unknown yet); confirm_fare_payment fills it in on confirm.
--   7. declare_dues validates amount > 0 only (no owed-cap check):
--      confirm_dues settles owed commissions FIFO up to the amount and
--      the remainder is subscription/other dues, recorded in audit.
--   8. next_ref_code() increments even when the caller's ON CONFLICT DO
--      NOTHING discards the row — ref numbers can have gaps, never dupes.
--   9. Seed keeps the blob's own inconsistency verbatim: t4
--      seats_taken=4 but only one seed booking (b1, 1 seat) references it.
--  10. Staff has no dedicated read policy in this stage: staff reads
--      trips (open board) and published_trips, but bookings/parcels/
--      money/audit rows are party-or-admin only — the app's staff
--      screens keep working off the blob mirror until Stage 5 moves
--      staff reads to the tables (Stage 5 scope).
--  11. book_trip_seats prices published trips from the centres only
--      (geoCharge 0): the audit C8 behaviour — published-trip seats
--      never carried the pickup-zone surcharge — is preserved, not fixed.
--  12. The widened CHECKs in s3b assume the live constraint names are
--      the Postgres defaults (parcels_status_check,
--      payments_status_check, payments_method_check). If the live
--      schema was created with different names, the DROP CONSTRAINT IF
--      EXISTS is a no-op and the ADD CONSTRAINT will fail on duplicate
--      — verify live before re-running (see CONTRACT.md §"live checks").
-- ============================================================================

-- BARQ Stage 4 (audit §14): trips/bookings/parcels + money RPCs + 3 ledgers.
-- Root file backend/stage4-trips-money.sql is the exact concatenation of
-- backend/stage4/sections/s1..sn in order — edit the sections, re-concat.
-- Idempotent (IF NOT EXISTS / CREATE OR REPLACE / ON CONFLICT). Run AFTER
-- Stages 1–3 live, BEFORE publishing v36. Design + caveats: TEST_RESULTS §42.
-- s1 — reference-number counters + server audit writer.
create table if not exists public.ref_counters (
  prefix text primary key,
  last   int not null default 0 check (last >= 0)
);
revoke all on table public.ref_counters from anon, authenticated;

-- Human refs (audit F10): 'C-000001' commissions, 'PAY-000001' payments.
-- Atomic upsert: two concurrent RPCs never share a number.
create or replace function public.next_ref_code(p_prefix text)
returns text language plpgsql security definer set search_path = public as $$
declare v_n int;
begin
  insert into public.ref_counters (prefix, last) values (p_prefix, 1)
    on conflict (prefix) do update set last = public.ref_counters.last + 1
    returning last into v_n;
  return p_prefix || '-' || lpad(v_n::text, 6, '0');
end;
$$;
revoke all on function public.next_ref_code(text) from public, anon;

-- Append-only server audit (F1/A10/D17). Internal helper only (no grant):
-- the actor is resolved from Auth, never from a client-sent name.
create or replace function public.log_audit(p_actor_app_id text, p_action text, p_entity text, p_entity_id text, p_details jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare v_actor_id uuid; v_actor_name text;
begin
  select u.id, u.name into v_actor_id, v_actor_name
    from public.users u where u.app_user_id = p_actor_app_id;
  insert into public.audit_log (actor_id, actor_name, action, entity, entity_id, details)
  values (v_actor_id, v_actor_name, p_action, p_entity, p_entity_id, coalesce(p_details, '{}'::jsonb));
end;
$$;
revoke all on function public.log_audit(text, text, text, text, jsonb) from public, anon;

-- s1b — caller helpers (Stage 3 identity resolution) + datetime converter.
-- Caller identity, the Stage 3 way (profiles -> users.app_user_id):
-- users.id is NOT the Auth UUID for seed rows, so auth.uid() alone
-- never identifies a row.
create or replace function public.caller_app_id()
returns text language sql stable security definer set search_path = public as $$
  select p.app_user_id from public.profiles p where p.id = auth.uid();
$$;
revoke all on function public.caller_app_id() from public, anon;

create or replace function public.caller_user_id()
returns uuid language sql stable security definer set search_path = public as $$
  select u.id from public.users u where u.app_user_id = public.caller_app_id();
$$;
revoke all on function public.caller_user_id() from public, anon;

create or replace function public.caller_is_suspended()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select u.status = 'suspended' from public.users u
                    where u.app_user_id = public.caller_app_id()), false);
$$;
revoke all on function public.caller_is_suspended() from public, anon;

-- Work gate (publish/accept/claim): approved driver, active account,
-- ACTIVE subscription (end_date >= today). Matches dispatch.js hard
-- eligibility (approved + subscriptionActive + not suspended); the
-- `accepting` toggle is checked separately by accept/claim.
create or replace function public.driver_can_work(p_user_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.driver_profiles dp
    join public.users u on u.id = dp.user_id
    where dp.user_id = p_user_id and dp.verification = 'approved' and u.status = 'active'
      and exists (select 1 from public.subscriptions s
                  where s.driver_id = p_user_id and s.status = 'active' and s.end_date >= current_date)
  );
$$;
revoke all on function public.driver_can_work(uuid) from public, anon;

-- App datetimes are naive local strings ('2026-12-05T08:00', Asia/Amman);
-- nowISO() values are UTC ('...Z'). One converter for both.
create or replace function public.to_trip_tz(p_text text)
returns timestamptz language sql immutable set search_path = public as $$
  select case when p_text is null or p_text = '' then null
    when p_text like '%Z' or p_text like '%+%' then p_text::timestamptz
    else (p_text::timestamp at time zone 'Asia/Amman') end;
$$;
revoke all on function public.to_trip_tz(text) from public, anon;
-- s1c — shared money-row writers for the RPCs (internal helpers, no grant).
-- insert_payment_row: one payments row with a server uuid app_id + PAY ref.
create or replace function public.insert_payment_row(p_kind text, p_ref_app_id text, p_payer uuid, p_payee uuid, p_amount numeric, p_method text, p_status text, p_direction text)
returns text language plpgsql security definer set search_path = public as $$
declare v_aid text := gen_random_uuid()::text;
begin
  insert into public.payments (kind, ref_id, payer_id, payee_id, amount, method, status, direction, app_id, ref_code)
  values (p_kind, p_ref_app_id, p_payer, p_payee, round(p_amount, 2), p_method, p_status, p_direction, v_aid, public.next_ref_code('PAY'));
  return v_aid;
end;
$$;
revoke all on function public.insert_payment_row(text, text, uuid, uuid, numeric, text, text, text) from public, anon;

-- insert_commission: one commissions row (0.50 x seats, or 0.50 per parcel).
-- Returns the C- ref, or NULL when the commission already exists (the
-- partial unique index + ON CONFLICT make a double accrual impossible).
-- Callers lock the booking/parcel row first, so concurrent calls serialise.
create or replace function public.insert_commission(p_kind text, p_booking_app_id text, p_parcel_app_id text, p_driver_id uuid, p_amount numeric)
returns text language plpgsql security definer set search_path = public as $$
declare v_aid text := gen_random_uuid()::text; v_out text;
begin
  if p_kind = 'passenger' then
    insert into public.commissions (kind, booking_id, parcel_id, driver_id, amount, status, collection, app_id, ref_code)
    values ('passenger', (select id from public.bookings where app_id = p_booking_app_id), null,
      p_driver_id, round(p_amount, 2), 'owed', (select commission_collection from public.settings where id = 1),
      v_aid, public.next_ref_code('C'))
    on conflict (booking_id) where kind = 'passenger' and booking_id is not null do nothing
    returning ref_code into v_out;
  else
    insert into public.commissions (kind, booking_id, parcel_id, driver_id, amount, status, collection, app_id, ref_code)
    values ('parcel', null, (select id from public.parcels where app_id = p_parcel_app_id),
      p_driver_id, round(p_amount, 2), 'owed', (select commission_collection from public.settings where id = 1),
      v_aid, public.next_ref_code('C'))
    on conflict (parcel_id) where kind = 'parcel' and parcel_id is not null do nothing
    returning ref_code into v_out;
  end if;
  return v_out;
end;
$$;
revoke all on function public.insert_commission(text, text, text, uuid, numeric) from public, anon;
-- s2a — pricing part 1: tiers + one-endpoint charge (pricing.js, exact).
create or replace function public.barq_tier(p_km numeric)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_t jsonb;
begin
  select distance_tiers into v_t from public.settings where id = 1;
  if p_km is null then return jsonb_build_object('surcharge', 0, 'requires_quote', false); end if;
  if p_km <= (v_t->>'baseMaxKm')::numeric then return jsonb_build_object('surcharge', (v_t->>'baseSurcharge')::numeric, 'requires_quote', false); end if;
  if p_km <= (v_t->>'subMaxKm')::numeric then return jsonb_build_object('surcharge', (v_t->>'subSurcharge')::numeric, 'requires_quote', false); end if;
  if p_km <= (v_t->>'outerMaxKm')::numeric then return jsonb_build_object('surcharge', (v_t->>'outerSurcharge')::numeric, 'requires_quote', false); end if;
  return jsonb_build_object('surcharge', null, 'requires_quote', true);
end;
$$;
revoke all on function public.barq_tier(numeric) from public, anon;

-- One endpoint's charge (pricing.js zoneCharge): passed km wins; else an
-- explicit zone surcharge; else the zone distance_km tier; else type default.
create or replace function public.barq_zone_charge(p_zone_id text, p_km numeric)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_z record; v_sub numeric; v_out numeric;
begin
  select subzone_surcharge, outside_surcharge into v_sub, v_out from public.settings where id = 1;
  if p_km is not null then return public.barq_tier(p_km); end if;
  if p_zone_id is null then return jsonb_build_object('surcharge', 0, 'requires_quote', false); end if;
  select * into v_z from public.zones where id = p_zone_id;
  if not found then return jsonb_build_object('surcharge', 0, 'requires_quote', false); end if;
  if v_z.surcharge is not null then return jsonb_build_object('surcharge', v_z.surcharge, 'requires_quote', false); end if;
  if v_z.distance_km is not null then return public.barq_tier(v_z.distance_km); end if;
  if v_z.type = 'subzone' then return jsonb_build_object('surcharge', v_sub, 'requires_quote', false); end if;
  if v_z.type = 'outside' then return jsonb_build_object('surcharge', v_out, 'requires_quote', false); end if;
  return jsonb_build_object('surcharge', 0, 'requires_quote', false);
end;
$$;
revoke all on function public.barq_zone_charge(text, numeric) from public, anon;

-- Distance (km) of a cascade path key 'gov|liwa|area|locality'; NULL if unknown.
create or replace function public.barq_locality_km(p_path_key text)
returns numeric language sql stable security definer set search_path = public as $$
  select l.distance_km from public.geo_localities l
  join public.geo_areas a on a.id = l.area_id
  join public.geo_liwas w on w.id = a.liwa_id
  join public.geo_govs g on g.id = w.gov_id
  where (g.name || '|' || w.name || '|' || a.name || '|' || l.name) = p_path_key;
$$;
revoke all on function public.barq_locality_km(text) from public, anon;
-- s2b — pricing part 2: trip total (pricing.js, exact). Route fare x seats
-- + geo charge per settings.geo_mode; either endpoint >30 km => total NULL.
create or replace function public.barq_route_fare(p_from_center text, p_to_center text)
returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(
    (select base_fare from public.route_pricing where from_center = p_from_center and to_center = p_to_center),
    (select base_fare from public.route_pricing where from_center = p_to_center and to_center = p_from_center),
    (select base_fare from public.settings where id = 1));
$$;
revoke all on function public.barq_route_fare(text, text) from public, anon;

create or replace function public.barq_price_trip(p_from_center text, p_to_center text, p_seats int, p_pickup_zone_id text, p_pickup_km numeric, p_dropoff_zone_id text, p_dropoff_km numeric)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_mode text; v_route numeric; v_pc jsonb; v_dc jsonb; v_geo numeric; v_seats int;
begin
  select geo_mode into v_mode from public.settings where id = 1;
  v_route := public.barq_route_fare(p_from_center, p_to_center);
  v_seats := greatest(1, coalesce(p_seats, 1));
  v_pc := public.barq_zone_charge(p_pickup_zone_id, p_pickup_km);
  v_dc := public.barq_zone_charge(p_dropoff_zone_id, p_dropoff_km);
  if (v_pc->>'requires_quote')::boolean or (v_dc->>'requires_quote')::boolean then
    return jsonb_build_object('kind','trip','routeFare',v_route,'seats',v_seats,
      'fareTotal', round(v_route * v_seats, 2), 'geoCharge', null, 'total', null,
      'requiresQuote', true, 'currency','JOD');
  end if;
  v_geo := case v_mode when 'per_endpoint' then (v_pc->>'surcharge')::numeric + (v_dc->>'surcharge')::numeric
    when 'once_per_trip' then greatest((v_pc->>'surcharge')::numeric, (v_dc->>'surcharge')::numeric)
    else (v_pc->>'surcharge')::numeric end;
  return jsonb_build_object('kind','trip','routeFare',v_route,'seats',v_seats,
    'fareTotal', round(v_route * v_seats, 2), 'geoCharge', round(v_geo, 2),
    'total', round(v_route * v_seats + v_geo, 2), 'requiresQuote', false, 'currency','JOD',
    'pickupSurcharge', (v_pc->>'surcharge')::numeric, 'dropoffSurcharge', (v_dc->>'surcharge')::numeric, 'geoMode', v_mode);
end;
$$;
revoke all on function public.barq_price_trip(text, text, int, text, numeric, text, numeric) from public, anon;

-- s2c — pricing part 3: parcel total (pricing.js, exact). Route fare x
-- size factor + weight surcharge (0/1/2/3 at 5/10/20 kg); distance tiers do
-- NOT apply to parcels (audit C7 behaviour, preserved unchanged).
create or replace function public.barq_price_parcel(p_from_center text, p_to_center text, p_size text, p_weight_kg numeric)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_route numeric; v_factor numeric; v_base numeric; v_w numeric; v_size text;
begin
  v_route := public.barq_route_fare(p_from_center, p_to_center);
  select coalesce((parcel_size_factors->>coalesce(p_size,'small'))::numeric, 1) into v_factor
    from public.settings where id = 1;
  v_size := coalesce(p_size, 'small');
  v_base := round(v_route * v_factor, 2);
  v_w := case when coalesce(p_weight_kg, 0) > 20 then 3 when coalesce(p_weight_kg, 0) > 10 then 2 when coalesce(p_weight_kg, 0) > 5 then 1 else 0 end;
  return jsonb_build_object('kind','parcel','routeFare',v_route,'size',v_size,'sizeFactor',v_factor,
    'base',v_base,'weightKg',coalesce(p_weight_kg,0),'weightSurcharge',v_w,
    'total',round(v_base + v_w, 2),'currency','JOD');
end;
$$;
revoke all on function public.barq_price_parcel(text, text, text, numeric) from public, anon;
-- s3a — blob-carried columns the tables never had (IF NOT EXISTS). app_id =
-- blob id for migrated rows; new RPC rows use a server uuid (no collisions).
alter table public.trips add column if not exists app_id text;
alter table public.trips add column if not exists client_key text;
alter table public.trips add column if not exists vehicle_capacity int;
alter table public.trips add column if not exists driver_name text;
create unique index if not exists idx_trips_app_id on public.trips (app_id) where app_id is not null;
create unique index if not exists idx_trips_client_key on public.trips (client_key) where client_key is not null;

alter table public.bookings add column if not exists app_id text;
alter table public.bookings add column if not exists client_key text;
alter table public.bookings add column if not exists passenger_name text;
alter table public.bookings add column if not exists passenger_phone text;
alter table public.bookings add column if not exists driver_name text;
alter table public.bookings add column if not exists rating int;
alter table public.bookings add column if not exists immediate boolean not null default false;
alter table public.bookings add column if not exists pickup_path jsonb;
alter table public.bookings add column if not exists delivery_path jsonb;
alter table public.bookings add column if not exists pickup_locality text;
alter table public.bookings add column if not exists delivery_locality text;
alter table public.bookings add column if not exists payment_passenger_marked_at timestamptz;
alter table public.bookings add column if not exists payment_driver_confirmed_at timestamptz;
alter table public.bookings add column if not exists requires_quote boolean not null default false;
create unique index if not exists idx_bookings_app_id on public.bookings (app_id) where app_id is not null;
create unique index if not exists idx_bookings_client_key on public.bookings (client_key) where client_key is not null;

alter table public.parcels add column if not exists app_id text;
alter table public.parcels add column if not exists client_key text;
alter table public.parcels add column if not exists sender_name text;
alter table public.parcels add column if not exists category text;
alter table public.parcels add column if not exists photo_name text;
alter table public.parcels add column if not exists reject_reason text;
alter table public.parcels add column if not exists rejected_by text;
alter table public.parcels add column if not exists rejected_at timestamptz;
alter table public.parcels add column if not exists pickup_path jsonb;
alter table public.parcels add column if not exists delivery_path jsonb;
alter table public.parcels add column if not exists pickup_locality text;
alter table public.parcels add column if not exists delivery_locality text;
create unique index if not exists idx_parcels_app_id on public.parcels (app_id) where app_id is not null;
create unique index if not exists idx_parcels_client_key on public.parcels (client_key) where client_key is not null;
-- s3b — money columns + proof-code table + widened CHECKs + uniqueness.
-- ref_code = human reference. parcel_codes holds proof codes apart
-- from parcels so RLS hides them from drivers (A6).
alter table public.commissions add column if not exists app_id text;
alter table public.commissions add column if not exists ref_code text;
alter table public.commissions add column if not exists driver_name text;
create unique index if not exists idx_commissions_app_id on public.commissions (app_id) where app_id is not null;
create unique index if not exists idx_commissions_ref_code on public.commissions (ref_code) where ref_code is not null;
-- One commission per booking / parcel, ever (B15/C4): double accrual impossible.
create unique index if not exists idx_commissions_one_per_booking on public.commissions (booking_id) where kind = 'passenger' and booking_id is not null;
create unique index if not exists idx_commissions_one_per_parcel on public.commissions (parcel_id) where kind = 'parcel' and parcel_id is not null;

alter table public.payments add column if not exists app_id text;
alter table public.payments add column if not exists client_key text;
alter table public.payments add column if not exists ref_code text;
alter table public.payments add column if not exists rejected_at timestamptz;
alter table public.payments add column if not exists rejected_by uuid references public.users (id) on delete set null;
create unique index if not exists idx_payments_app_id on public.payments (app_id) where app_id is not null;
create unique index if not exists idx_payments_client_key on public.payments (client_key) where client_key is not null;
create unique index if not exists idx_payments_ref_code on public.payments (ref_code) where ref_code is not null;
-- Exactly ONE fare record per booking / parcel (v23 handshake invariant).
create unique index if not exists idx_payments_one_fare on public.payments (kind, ref_id) where kind in ('booking', 'parcel');

alter table public.audit_log add column if not exists actor_app_id text;

create table if not exists public.parcel_codes (
  parcel_id     uuid primary key references public.parcels (id) on delete cascade,
  delivery_code text not null,
  created_at    timestamptz not null default now()
);

-- Widened CHECKs (names = schema.sql defaults; verify live, see §42).
alter table public.parcels drop constraint if exists parcels_status_check;
alter table public.parcels add constraint parcels_status_check
  check (status in ('pending','assigned','picked_up','in_transit','delivered','cancelled','rejected_suspicious'));
alter table public.payments drop constraint if exists payments_status_check;
alter table public.payments add constraint payments_status_check
  check (status in ('paid_to_driver','received','pending_driver_confirmation','pending_admin_confirmation','confirmed','rejected','granted'));
alter table public.payments drop constraint if exists payments_method_check;
alter table public.payments add constraint payments_method_check
  check (method in ('cash','cliq','admin_grant'));
-- s3c — one column that did not fit s3a: per-trip parcels choice.
alter table public.trips add column if not exists accepts_parcels boolean not null default true;
-- s3d — split proof codes + attempt counters + points knobs.
-- parcel_codes (s3b) held only delivery_code: the pickup code gets its
-- own column here (audit A6: one code for pickup AND delivery is the flaw).
-- parcels.delivery_code (schema.sql, NOT NULL) keeps the DELIVERY code as
-- a legacy mirror; parcel_codes is the verification source (RLS hides it
-- from drivers; parcels rows are readable by the assigned driver).
alter table public.parcel_codes add column if not exists pickup_code text;
alter table public.parcel_codes add column if not exists pickup_attempts int not null default 0 check (pickup_attempts >= 0);
alter table public.parcel_codes add column if not exists delivery_attempts int not null default 0 check (delivery_attempts >= 0);

-- Points knobs (v23: admin-configurable). The blob settings carry
-- welcomePoints/pointsPerTrip; the tables never had columns for them.
alter table public.settings add column if not exists welcome_points int not null default 10 check (welcome_points >= 0);
alter table public.settings add column if not exists points_per_trip int not null default 1 check (points_per_trip >= 0);
-- s4a — RLS: trips / bookings / parcels. Reads are per-role; there are NO
-- insert/update/delete policies for authenticated on any Stage 4 table —
-- all writes go through the SECURITY DEFINER RPCs, so a direct REST write
-- is a 403. Ownership resolves through the profiles join (Stage 3 pattern).
alter table public.trips enable row level security;
drop policy if exists demo_anon_all on public.trips;
drop policy if exists trips_read_auth on public.trips;
create policy trips_read_auth on public.trips for select to authenticated using (true);
revoke all on table public.trips from anon;
revoke insert, update, delete on table public.trips from authenticated;

alter table public.bookings enable row level security;
drop policy if exists demo_anon_all on public.bookings;
drop policy if exists bookings_read_parties_admin on public.bookings;
create policy bookings_read_parties_admin on public.bookings
  for select to authenticated
  using (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and (u.id = bookings.passenger_id or u.id = bookings.driver_id)));
revoke all on table public.bookings from anon;
revoke insert, update, delete on table public.bookings from authenticated;

alter table public.parcels enable row level security;
drop policy if exists demo_anon_all on public.parcels;
drop policy if exists parcels_read_parties_admin on public.parcels;
create policy parcels_read_parties_admin on public.parcels
  for select to authenticated
  using (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and (u.id = parcels.sender_id or u.id = parcels.driver_id))
    -- any approved driver may SEE a pending unassigned parcel to claim it;
    -- the proof code lives in parcel_codes, never in this row.
    or (parcels.driver_id is null and parcels.status = 'pending' and public.is_driver()));
revoke all on table public.parcels from anon;
revoke insert, update, delete on table public.parcels from authenticated;
-- s4b — RLS: commissions / payments / audit_log / parcel_codes. Same rule:
-- reads per-role, NO direct writes for authenticated (RPCs only).
alter table public.commissions enable row level security;
drop policy if exists demo_anon_all on public.commissions;
drop policy if exists commissions_read_own_admin on public.commissions;
create policy commissions_read_own_admin on public.commissions
  for select to authenticated
  using (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = commissions.driver_id));
revoke all on table public.commissions from anon;
revoke insert, update, delete on table public.commissions from authenticated;

alter table public.payments enable row level security;
drop policy if exists demo_anon_all on public.payments;
drop policy if exists payments_read_parties_admin on public.payments;
create policy payments_read_parties_admin on public.payments
  for select to authenticated
  using (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and (u.id = payments.payer_id or u.id = payments.payee_id)));
revoke all on table public.payments from anon;
revoke insert, update, delete on table public.payments from authenticated;

alter table public.audit_log enable row level security;
drop policy if exists demo_anon_all on public.audit_log;
drop policy if exists audit_log_read_admin on public.audit_log;
create policy audit_log_read_admin on public.audit_log
  for select to authenticated using (public.is_admin());
-- No INSERT/UPDATE/DELETE policy at all: only the definer RPCs write it.
revoke all on table public.audit_log from anon;
revoke insert, update, delete on table public.audit_log from authenticated;

alter table public.parcel_codes enable row level security;
drop policy if exists parcel_codes_read_sender_admin on public.parcel_codes;
create policy parcel_codes_read_sender_admin on public.parcel_codes
  for select to authenticated
  using (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    join public.parcels pc on pc.sender_id = u.id
    where p.id = auth.uid() and pc.id = parcel_codes.parcel_id));
revoke all on table public.parcel_codes from anon;
revoke insert, update, delete on table public.parcel_codes from authenticated;
-- s5a — RPC publish_trip: an approved driver with an active subscription
-- publishes a trip. Seats 1..4 and <= vehicle capacity (audit D8 gate,
-- server-side). Idempotent on client_key: a retried submit returns the
-- existing trip instead of publishing twice.
create or replace function public.publish_trip(p_from_center text, p_to_center text, p_trip_at text, p_seats int, p_accepts_parcels boolean, p_client_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_trip_id uuid; v_app_id text; v_cap int;
begin
  if v_app is null then raise exception 'no profile for caller'; end if;
  if public.caller_is_suspended() then raise exception 'account suspended'; end if;
  if not public.driver_can_work(v_uid) then raise exception 'driver not approved or subscription inactive'; end if;
  if p_from_center is null or p_to_center is null or p_from_center = p_to_center then raise exception 'invalid route'; end if;
  if not exists (select 1 from public.centers where id = p_from_center)
     or not exists (select 1 from public.centers where id = p_to_center) then raise exception 'unknown center'; end if;
  select v.capacity into v_cap from public.driver_profiles dp
    join public.vehicles v on v.id = dp.vehicle_id where dp.user_id = v_uid;
  if v_cap is null then raise exception 'no vehicle on file'; end if;
  if p_seats is null or p_seats < 1 or p_seats > 4 or p_seats > v_cap then raise exception 'seats out of range'; end if;
  if p_client_key is not null then
    select id, app_id into v_trip_id, v_app_id from public.trips where client_key = p_client_key;
    if found then return jsonb_build_object('trip_app_id', v_app_id, 'trip_id', v_trip_id, 'duplicate', true); end if;
  end if;
  v_app_id := gen_random_uuid()::text;
  insert into public.trips (driver_id, from_center, to_center, trip_at, seats_total, seats_taken, status, accepts_parcels, vehicle_capacity, app_id, client_key)
  values (v_uid, p_from_center, p_to_center, public.to_trip_tz(p_trip_at), p_seats, 0, 'open', coalesce(p_accepts_parcels, true), v_cap, v_app_id, p_client_key)
  returning id into v_trip_id;
  perform public.log_audit(v_app, 'نشر رحلة جديدة', 'trip', v_app_id,
    jsonb_build_object('from', p_from_center, 'to', p_to_center, 'seats', p_seats));
  return jsonb_build_object('trip_app_id', v_app_id, 'trip_id', v_trip_id, 'duplicate', false);
end;
$$;
revoke all on function public.publish_trip(text, text, text, int, boolean, text) from public, anon;
grant execute on function public.publish_trip(text, text, text, int, boolean, text) to authenticated;
-- s5b — RPC book_trip_seats: atomic seat claim (B6). Row locked FOR UPDATE.
create or replace function public.book_trip_seats(p_trip text, p_seats int, p_pay text, p_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_trip record; v_price jsonb; v_bid uuid; v_aid text; v_taken int; v_pm text;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  if p_key is not null then
    select id, app_id into v_bid, v_aid from public.bookings where client_key = p_key;
    if found then return jsonb_build_object('booking_app_id', v_aid, 'booking_id', v_bid, 'duplicate', true); end if;
  end if;
  select * into v_trip from public.trips where app_id = p_trip for update;
  if not found then raise exception 'no trip'; end if;
  if v_trip.status <> 'open' then raise exception 'not open'; end if;
  if exists (select 1 from public.users where id = v_trip.driver_id and status = 'suspended') then raise exception 'unavailable'; end if;
  if p_seats is null or p_seats < 1 or p_seats > 4 then raise exception 'seats out of range'; end if;
  if v_trip.seats_taken + p_seats > v_trip.seats_total then raise exception 'full'; end if;
  v_pm := coalesce(p_pay, 'cash');
  if v_pm not in ('cash', 'cliq') then raise exception 'bad pay'; end if;
  v_price := public.barq_price_trip(v_trip.from_center, v_trip.to_center, p_seats, null, null, null, null);
  v_taken := v_trip.seats_taken + p_seats;
  v_aid := gen_random_uuid()::text;
  update public.trips set seats_taken = v_taken,
    status = case when v_taken >= seats_total then 'full' else 'open' end where id = v_trip.id;
  insert into public.bookings (passenger_id, driver_id, trip_id, from_center, to_center,
    trip_at, seats, status, payment_method, payment_status,
    price_snapshot, app_id, client_key, passenger_name, passenger_phone)
  values (v_uid, v_trip.driver_id, v_trip.id, v_trip.from_center, v_trip.to_center,
    v_trip.trip_at, p_seats, 'accepted', v_pm,
    case when v_pm = 'cliq' then 'pending_driver_confirmation' else null end,
    v_price, v_aid, p_key,
    (select name from public.users where id = v_uid), (select phone from public.users where id = v_uid))
  returning id into v_bid;
  if v_pm = 'cliq' then
    perform public.insert_payment_row('booking', v_aid, v_uid, v_trip.driver_id,
      (v_price->>'total')::numeric, 'cliq', 'pending_driver_confirmation', 'passenger_to_driver');
  end if;
  perform public.log_audit(v_app, 'حجز مقاعد', 'booking', v_aid,
    jsonb_build_object('trip', p_trip, 'seats', p_seats));
  return jsonb_build_object('booking_app_id', v_aid, 'booking_id', v_bid, 'duplicate', false,
    'total', (v_price->>'total')::numeric, 'seats_taken', v_taken);
end;
$$;
revoke all on function public.book_trip_seats(text, int, text, text) from public, anon;
grant execute on function public.book_trip_seats(text, int, text, text) to authenticated;
-- s5c — RPC accept_booking: atomic open-dispatch claim. First eligible
-- driver wins (row locked; pending_dispatch with no driver, or the legacy
-- assigned->accepted step for a pre-assigned booking).
create or replace function public.accept_booking(p_booking text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_b record;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  if not public.driver_can_work(v_uid) then raise exception 'driver not eligible'; end if;
  select * into v_b from public.bookings where app_id = p_booking for update;
  if not found then raise exception 'no booking'; end if;
  if v_b.status = 'assigned' and v_b.driver_id = v_uid then
    update public.bookings set status = 'accepted' where id = v_b.id;
    perform public.log_audit(v_app, 'قبول حجز مسند', 'booking', p_booking, '{}'::jsonb);
    return jsonb_build_object('booking_app_id', p_booking, 'status', 'accepted', 'duplicate', false);
  end if;
  if v_b.status = 'accepted' and v_b.driver_id = v_uid then
    return jsonb_build_object('booking_app_id', p_booking, 'status', 'accepted', 'duplicate', true);
  end if;
  if v_b.status <> 'pending_dispatch' or v_b.driver_id is not null then raise exception 'no longer available'; end if;
  if v_uid = any (v_b.tried_driver_ids) then raise exception 'already rejected'; end if;
  if (select accepting from public.driver_profiles where user_id = v_uid) is not true then raise exception 'not accepting'; end if;
  update public.bookings set driver_id = v_uid, status = 'accepted' where id = v_b.id;
  perform public.log_audit(v_app, 'قبول حجز', 'booking', p_booking, '{}'::jsonb);
  return jsonb_build_object('booking_app_id', p_booking, 'status', 'accepted', 'duplicate', false);
end;
$$;
revoke all on function public.accept_booking(text) from public, anon;
grant execute on function public.accept_booking(text) to authenticated;

-- s5d — RPC reject_booking: appends the caller to tried_driver_ids and
-- clears the driver; p_no_driver (the client's runDispatch outcome) moves
-- the booking to no_driver, else it stays pending_dispatch for the rest.
create or replace function public.reject_booking(p_booking text, p_no_driver boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_b record; v_status text;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  if not public.driver_can_work(v_uid) then raise exception 'driver not eligible'; end if;
  select * into v_b from public.bookings where app_id = p_booking for update;
  if not found then raise exception 'no booking'; end if;
  if v_b.status not in ('pending_dispatch', 'assigned') then raise exception 'not open'; end if;
  if v_b.status = 'assigned' and v_b.driver_id <> v_uid then raise exception 'not yours'; end if;
  v_status := case when coalesce(p_no_driver, false) then 'no_driver' else 'pending_dispatch' end;
  update public.bookings set
    tried_driver_ids = case when v_uid = any (tried_driver_ids) then tried_driver_ids else array_append(tried_driver_ids, v_uid) end,
    driver_id = null, status = v_status where id = v_b.id;
  perform public.log_audit(v_app, 'رفض حجز', 'booking', p_booking, jsonb_build_object('status', v_status));
  return jsonb_build_object('booking_app_id', p_booking, 'status', v_status);
end;
$$;
revoke all on function public.reject_booking(text, boolean) from public, anon;
grant execute on function public.reject_booking(text, boolean) to authenticated;
-- s6a — RPC request_booking: priced server-side from the geo path key.
-- >30 km => pending_quote, NO snapshot, NO dispatch; else pending_dispatch
-- + frozen snapshot. CliQ gains its ONE fare record. Idempotent on key.
create or replace function public.request_booking(p_from text, p_to text, p_pz text, p_dz text, p_pk text, p_dk text, p_addr text, p_seats int, p_pay text, p_dt text, p_now boolean, p_key text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_bid uuid; v_aid text; v_price jsonb; v_quote boolean; v_pm text; v_st text;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  if p_from = p_to then raise exception 'bad route'; end if;
  if p_seats is null or p_seats < 1 or p_seats > 4 then raise exception 'bad seats'; end if;
  v_pm := coalesce(p_pay, 'cash');
  if v_pm not in ('cash', 'cliq') then raise exception 'bad pay'; end if;
  if p_key is not null then
    select id, app_id into v_bid, v_aid from public.bookings where client_key = p_key;
    if found then return jsonb_build_object('booking_app_id', v_aid, 'booking_id', v_bid, 'duplicate', true); end if;
  end if;
  v_price := public.barq_price_trip(p_from, p_to, p_seats, p_pz, public.barq_locality_km(p_pk), p_dz, public.barq_locality_km(p_dk));
  v_quote := (v_price->>'requiresQuote')::boolean;
  v_st := case when v_quote then 'pending_quote' else 'pending_dispatch' end;
  v_aid := gen_random_uuid()::text;
  insert into public.bookings (passenger_id, from_center, to_center, pickup_zone_id, dropoff_zone_id,
    pickup_path, delivery_path, pickup_address, trip_at, seats, status, payment_method,
    payment_status, price_snapshot, requires_quote, immediate, app_id, client_key)
  values (v_uid, p_from, p_to, p_pz, p_dz,
    case when p_pk is null then null else jsonb_build_object('key', p_pk) end,
    case when p_dk is null then null else jsonb_build_object('key', p_dk) end,
    p_addr, public.to_trip_tz(p_dt), p_seats, v_st, v_pm,
    case when v_quote then null when v_pm = 'cliq' then 'pending_driver_confirmation' else null end,
    case when v_quote then null else v_price end, v_quote, coalesce(p_now, false), v_aid, p_key)
  returning id into v_bid;
  if not v_quote and v_pm = 'cliq' then
    perform public.insert_payment_row('booking', v_aid, v_uid, null, (v_price->>'total')::numeric,
      'cliq', 'pending_driver_confirmation', 'passenger_to_driver');
  end if;
  perform public.log_audit(v_app, 'حجز جديد', 'booking', v_aid, '{}'::jsonb);
  return jsonb_build_object('booking_app_id', v_aid, 'booking_id', v_bid, 'duplicate', false, 'status', v_st);
end;
$$;
revoke all on function public.request_booking(text, text, text, text, text, text, text, int, text, text, boolean, text) from public, anon;
grant execute on function public.request_booking(text, text, text, text, text, text, text, int, text, text, boolean, text) to authenticated;
-- s6b — RPC submit_parcel: server price only (tiers do NOT apply, C7).
-- Two codes, server-generated, returned ONLY to the sender (s4b RLS).
create or replace function public.submit_parcel(p_from text, p_to text, p_pz text, p_dz text, p_pk text, p_dk text, p_size text, p_weight numeric, p_desc text, p_cat text, p_rname text, p_rphone text, p_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_pid uuid; v_aid text; v_price jsonb; v_pick text; v_del text;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  if p_from is null or p_to is null or p_from = p_to then raise exception 'bad route'; end if;
  if coalesce(p_size, 'small') not in ('small', 'medium', 'large') then raise exception 'bad size'; end if;
  if p_desc is null or btrim(p_desc) = '' then raise exception 'description required'; end if;
  if p_rname is null or btrim(p_rname) = '' or p_rphone is null or btrim(p_rphone) = '' then raise exception 'recipient required'; end if;
  if p_weight is not null and p_weight <= 0 then raise exception 'bad weight'; end if;
  if p_key is not null then
    select id, app_id into v_pid, v_aid from public.parcels where client_key = p_key;
    if found then
      return jsonb_build_object('parcel_app_id', v_aid, 'parcel_id', v_pid, 'duplicate', true);
    end if;
  end if;
  v_price := public.barq_price_parcel(p_from, p_to, p_size, p_weight);
  loop
    v_pick := lpad(floor(random() * 9000 + 1000)::int::text, 4, '0');
    v_del := lpad(floor(random() * 9000 + 1000)::int::text, 4, '0');
    exit when v_pick <> v_del;
  end loop;
  insert into public.parcels (sender_id, from_center, to_center, pickup_zone_id, delivery_zone_id,
    pickup_path, delivery_path, size, weight_kg, description, category,
    recipient_name, recipient_phone, status, delivery_code, price_snapshot, app_id, client_key, sender_name)
  values (v_uid, p_from, p_to, p_pz, p_dz,
    case when p_pk is null then null else jsonb_build_object('key', p_pk) end,
    case when p_dk is null then null else jsonb_build_object('key', p_dk) end,
    coalesce(p_size, 'small'), p_weight, p_desc, p_cat, p_rname, p_rphone,
    'pending', v_del, v_price, gen_random_uuid()::text, p_key,
    (select name from public.users where id = v_uid))
  returning id, app_id into v_pid, v_aid;
  insert into public.parcel_codes (parcel_id, pickup_code, delivery_code) values (v_pid, v_pick, v_del);
  perform public.log_audit(v_app, 'إرسال أمانة', 'parcel', v_aid, '{}'::jsonb);
  return jsonb_build_object('parcel_app_id', v_aid, 'parcel_id', v_pid, 'duplicate', false,
    'total', (v_price->>'total')::numeric, 'pickup_code', v_pick, 'delivery_code', v_del);
end;
$$;
revoke all on function public.submit_parcel(text, text, text, text, text, text, text, numeric, text, text, text, text, text) from public, anon;
grant execute on function public.submit_parcel(text, text, text, text, text, text, text, numeric, text, text, text, text, text) to authenticated;
-- s7a — RPC claim_parcel: atomic first-come claim (audit B7/C9). The
-- conditional UPDATE ... WHERE driver_id IS NULL is the whole race guard:
-- exactly one driver wins; the loser updates zero rows and gets 'claimed'.
-- Gates: approved driver + active subscription (driver_can_work) + the
-- driver accepts parcels + parcel size/weight within his declared maxima.
create or replace function public.claim_parcel(p_parcel text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_p record; v_dp record; v_rank int; v_max_rank int;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  if not public.driver_can_work(v_uid) then raise exception 'driver not eligible'; end if;
  select * into v_dp from public.driver_profiles where user_id = v_uid;
  if v_dp.accepts_parcels is not true then raise exception 'driver does not accept parcels'; end if;
  select * into v_p from public.parcels where app_id = p_parcel;
  if not found then raise exception 'no parcel'; end if;
  if v_p.status <> 'pending' or v_p.driver_id is not null then raise exception 'already claimed'; end if;
  v_rank := case v_p.size when 'small' then 1 when 'medium' then 2 else 3 end;
  v_max_rank := case coalesce(v_dp.max_parcel_size, 'large') when 'small' then 1 when 'medium' then 2 else 3 end;
  if v_rank > v_max_rank then raise exception 'parcel exceeds driver max size'; end if;
  if v_dp.max_parcel_weight_kg is not null and v_p.weight_kg is not null
     and v_p.weight_kg > v_dp.max_parcel_weight_kg then raise exception 'parcel exceeds driver max weight'; end if;
  update public.parcels set driver_id = v_uid, status = 'assigned'
   where id = v_p.id and driver_id is null and status = 'pending';
  if not found then raise exception 'already claimed'; end if;
  insert into public.notifications (user_id, text)
  values (v_p.sender_id, 'تم تولّي أمانتك من قبل السائق.');
  perform public.log_audit(v_app, 'تولّي أمانة', 'parcel', p_parcel, '{}'::jsonb);
  return jsonb_build_object('parcel_app_id', p_parcel, 'status', 'assigned');
end;
$$;
revoke all on function public.claim_parcel(text) from public, anon;
grant execute on function public.claim_parcel(text) to authenticated;
-- s7b — RPC pickup_parcel: the assigned driver proves pickup with the
-- PICKUP code (audit A6: separate codes). Wrong code returns an error
-- object instead of raising — a raise would roll back the attempt
-- counter. 5 wrong tries exhaust the stage (admin resets by reissue;
-- see known limits). The code value itself is never written to audit_log.
create or replace function public.pickup_parcel(p_parcel text, p_code text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_p record; v_c record;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  select * into v_p from public.parcels where app_id = p_parcel for update;
  if not found then raise exception 'no parcel'; end if;
  if v_p.driver_id <> v_uid then raise exception 'not your parcel'; end if;
  if v_p.status <> 'assigned' then raise exception 'not awaiting pickup'; end if;
  select * into v_c from public.parcel_codes where parcel_id = v_p.id for update;
  if v_c.pickup_attempts >= 5 then raise exception 'pickup attempts exhausted'; end if;
  if p_code is null or p_code <> v_c.pickup_code then
    update public.parcel_codes set pickup_attempts = pickup_attempts + 1 where parcel_id = v_p.id;
    return jsonb_build_object('ok', false, 'error', 'wrong_code', 'attempts_left', 4 - v_c.pickup_attempts);
  end if;
  update public.parcels set status = 'picked_up',
    pickup_proof = jsonb_build_object('at', now(), 'code_ok', true) where id = v_p.id;
  insert into public.notifications (user_id, text)
  values (v_p.sender_id, 'تم استلام أمانتك من قبل السائق.');
  perform public.log_audit(v_app, 'استلام أمانة', 'parcel', p_parcel, '{}'::jsonb);
  return jsonb_build_object('ok', true, 'status', 'picked_up');
end;
$$;
revoke all on function public.pickup_parcel(text, text) from public, anon;
grant execute on function public.pickup_parcel(text, text) to authenticated;
-- s7c — RPC deliver_parcel: the assigned driver proves delivery with the
-- DELIVERY code (a different code from pickup — audit A6). On success the
-- parcel commission (0.50), the fare record and the notification land in
-- the SAME transaction as the status change (audit §14 item 13). Wrong
-- code returns an error object so the attempt counter survives (see s7b).
create or replace function public.deliver_parcel(p_parcel text, p_code text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_p record; v_c record; v_comm text;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  select * into v_p from public.parcels where app_id = p_parcel for update;
  if not found then raise exception 'no parcel'; end if;
  if v_p.driver_id <> v_uid then raise exception 'not your parcel'; end if;
  if v_p.status = 'delivered' then
    return jsonb_build_object('ok', true, 'status', 'delivered', 'duplicate', true);
  end if;
  if v_p.status <> 'picked_up' then raise exception 'not awaiting delivery'; end if;
  select * into v_c from public.parcel_codes where parcel_id = v_p.id for update;
  if v_c.delivery_attempts >= 5 then raise exception 'delivery attempts exhausted'; end if;
  if p_code is null or p_code <> v_c.delivery_code then
    update public.parcel_codes set delivery_attempts = delivery_attempts + 1 where parcel_id = v_p.id;
    return jsonb_build_object('ok', false, 'error', 'wrong_code', 'attempts_left', 4 - v_c.delivery_attempts);
  end if;
  update public.parcels set status = 'delivered',
    delivery_proof = jsonb_build_object('at', now(), 'code_ok', true) where id = v_p.id;
  v_comm := public.insert_commission('parcel', null, p_parcel, v_uid,
    (select commission_per_parcel from public.settings where id = 1));
  perform public.insert_payment_row('parcel', p_parcel, v_p.sender_id, v_uid,
    (v_p.price_snapshot->>'total')::numeric, 'cash', 'paid_to_driver', 'passenger_to_driver');
  insert into public.notifications (user_id, text)
  values (v_p.sender_id, 'تم تسليم أمانتك إلى المستلم.');
  perform public.log_audit(v_app, 'تسليم أمانة', 'parcel', p_parcel,
    jsonb_build_object('commission_ref', v_comm));
  return jsonb_build_object('ok', true, 'status', 'delivered', 'commission_ref', v_comm);
end;
$$;
revoke all on function public.deliver_parcel(text, text) from public, anon;
grant execute on function public.deliver_parcel(text, text) to authenticated;
-- s7d — RPC complete_booking: driver (or admin) completes an accepted
-- trip. Commission PER SEAT (C3/F3). Cash fare gets its ONE record here;
-- CliQ stays pending until s7e. Points are written here directly (same
-- unique guard as award_points — the Stage 3 RPC authorises a driver
-- only via the BLOB booking, so it cannot authorise table bookings).
create or replace function public.complete_booking(p_booking text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_b record; v_comm numeric; v_ref text; v_pts int; v_awarded boolean := false; v_total numeric;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  select * into v_b from public.bookings where app_id = p_booking for update;
  if not found then raise exception 'no booking'; end if;
  if v_b.status = 'completed' then
    return jsonb_build_object('booking_app_id', p_booking, 'status', 'completed', 'duplicate', true);
  end if;
  if v_b.status <> 'accepted' then raise exception 'not accepted'; end if;
  if v_b.driver_id <> v_uid and not public.is_admin() then raise exception 'not your booking'; end if;
  update public.bookings set status = 'completed' where id = v_b.id;
  v_comm := (select commission_per_passenger from public.settings where id = 1) * v_b.seats;
  v_ref := public.insert_commission('passenger', p_booking, null, v_b.driver_id, v_comm);
  v_total := (v_b.price_snapshot->>'total')::numeric;
  if v_b.payment_method = 'cash' and v_total is not null then
    insert into public.payments (kind, ref_id, payer_id, payee_id, amount, method, status, direction, app_id, ref_code)
    values ('booking', p_booking, v_b.passenger_id, v_b.driver_id, v_total, 'cash', 'paid_to_driver', 'passenger_to_driver', gen_random_uuid()::text, public.next_ref_code('PAY'))
    on conflict (kind, ref_id) where kind in ('booking', 'parcel') do nothing;
  end if;
  select points_per_trip into v_pts from public.settings where id = 1;
  if v_pts > 0 then
    insert into public.points_log (user_id, delta, reason, ref_type, ref_id)
    values (v_b.passenger_id, v_pts, 'رحلة مكتملة', 'trip', p_booking)
    on conflict (user_id, ref_type, ref_id) where ref_id is not null do nothing;
    if found then
      v_awarded := true;
      update public.users set points_balance = points_balance + v_pts where id = v_b.passenger_id;
    end if;
  end if;
  insert into public.notifications (user_id, text)
  values (v_b.passenger_id, 'اكتملت رحلتك — شكراً لاستخدامك برق.');
  perform public.log_audit(v_app, 'إكمال حجز', 'booking', p_booking,
    jsonb_build_object('commission_ref', v_ref, 'points_awarded', v_awarded));
  return jsonb_build_object('booking_app_id', p_booking, 'status', 'completed',
    'commission_ref', v_ref, 'points_awarded', v_awarded);
end;
$$;
revoke all on function public.complete_booking(text) from public, anon;
grant execute on function public.complete_booking(text) to authenticated;
-- s7e — RPC confirm_fare_payment: v23 handshake. 'mark_paid': passenger
-- stamps «تم الدفع». 'confirm': the booking's DRIVER stamps «موافق».
create or replace function public.confirm_fare_payment(p_booking text, p_step text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_b record;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  if p_step not in ('mark_paid', 'confirm') then raise exception 'bad step'; end if;
  select * into v_b from public.bookings where app_id = p_booking for update;
  if not found then raise exception 'no booking'; end if;
  if p_step = 'mark_paid' then
    if v_b.passenger_id <> v_uid then raise exception 'not your booking'; end if;
    if v_b.status not in ('accepted', 'completed') then raise exception 'not payable yet'; end if;
    update public.bookings set payment_passenger_marked_at = now() where id = v_b.id;
    perform public.log_audit(v_app, 'راكب علّم الدفع', 'booking', p_booking, '{}'::jsonb);
    return jsonb_build_object('booking_app_id', p_booking, 'step', 'mark_paid');
  end if;
  if v_b.driver_id <> v_uid then raise exception 'driver only'; end if;
  if v_b.payment_passenger_marked_at is null then raise exception 'passenger has not marked paid'; end if;
  if v_b.payment_status = 'confirmed' then
    return jsonb_build_object('booking_app_id', p_booking, 'step', 'confirm', 'duplicate', true);
  end if;
  if v_b.payment_method = 'cash' then
    -- Cash has no pending row: complete_booking already recorded the fare
    -- as paid_to_driver, so the driver's confirm only stamps the handshake.
    if not exists (select 1 from public.payments where kind = 'booking' and ref_id = p_booking and status = 'paid_to_driver') then
      raise exception 'no fare record';
    end if;
    update public.bookings set payment_status = 'confirmed', payment_driver_confirmed_at = now() where id = v_b.id;
    perform public.log_audit(v_app, 'سائق أكد استلام الأجرة', 'booking', p_booking, '{}'::jsonb);
    return jsonb_build_object('booking_app_id', p_booking, 'step', 'confirm', 'cash', true);
  end if;
  update public.payments set status = 'confirmed', confirmed_at = now(), confirmed_by = v_uid,
    payee_id = coalesce(payee_id, v_uid)
   where kind = 'booking' and ref_id = p_booking and status = 'pending_driver_confirmation';
  if not found then raise exception 'no pending fare record'; end if;
  update public.bookings set payment_status = 'confirmed', payment_driver_confirmed_at = now() where id = v_b.id;
  perform public.log_audit(v_app, 'سائق أكد استلام الأجرة', 'booking', p_booking, '{}'::jsonb);
  return jsonb_build_object('booking_app_id', p_booking, 'step', 'confirm');
end;
$$;
revoke all on function public.confirm_fare_payment(text, text) from public, anon;
grant execute on function public.confirm_fare_payment(text, text) to authenticated;
-- s8a — RPC declare_dues: a driver declares he transferred platform dues
-- (commissions + subscription) by CliQ to ALQUMANI/ALQUMANI1. The
-- provider_ref is MANDATORY (audit F5): no reference, no declaration.
-- v32 honest-dues rule: the declaration does NOT reduce what he owes —
-- it sits pending_admin_confirmation until an admin confirms (s8b) or
-- rejects it (owed stays). Method is CliQ only; cash dues are settled
-- with the admin in person, not declared here.
create or replace function public.declare_dues(p_amount numeric, p_provider_ref text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_aid text;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  if not public.is_driver() and not public.driver_can_work(v_uid) then raise exception 'driver only'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'amount must be positive'; end if;
  if p_provider_ref is null or btrim(p_provider_ref) = '' then raise exception 'provider_ref is mandatory'; end if;
  v_aid := public.insert_payment_row('dues', null, v_uid, null, p_amount, 'cliq',
    'pending_admin_confirmation', 'driver_to_platform');
  update public.payments set provider_ref = btrim(p_provider_ref) where app_id = v_aid;
  perform public.log_audit(v_app, 'إعلان تحويل مستحقات', 'payment', v_aid,
    jsonb_build_object('amount', p_amount));
  return jsonb_build_object('payment_app_id', v_aid, 'status', 'pending_admin_confirmation');
end;
$$;
revoke all on function public.declare_dues(numeric, text) from public, anon;
grant execute on function public.declare_dues(numeric, text) to authenticated;
-- s8b — RPCs confirm_dues / reject_dues (admin only). Confirm settles
-- the driver's OLDEST owed commissions first (FIFO, running-sum window)
-- up to the declared amount; any remainder is subscription/other dues.
-- Reject marks the payment rejected and leaves every commission owed
-- (v32 honest-dues rule: a rejected declaration never reduced owed).
create or replace function public.confirm_dues(p_payment text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_p record; v_settled text[];
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  select * into v_p from public.payments where app_id = p_payment for update;
  if not found then raise exception 'no payment'; end if;
  if v_p.kind <> 'dues' or v_p.status <> 'pending_admin_confirmation' then raise exception 'not a pending dues declaration'; end if;
  update public.payments set status = 'confirmed', confirmed_at = now(), confirmed_by = v_uid where id = v_p.id;
  with ranked as (
    select id, ref_code, sum(amount) over (order by created_at, id) as running
      from public.commissions where driver_id = v_p.payer_id and status = 'owed'
  ),
  upd as (
    update public.commissions set status = 'settled'
     where id in (select id from ranked where running <= v_p.amount) returning ref_code
  )
  select coalesce(array_agg(ref_code order by ref_code), '{}') into v_settled from upd;
  perform public.log_audit(v_app, 'تأكيد مستحقات', 'payment', p_payment,
    jsonb_build_object('amount', v_p.amount, 'settled_commissions', coalesce(v_settled, '{}')));
  return jsonb_build_object('payment_app_id', p_payment, 'status', 'confirmed', 'settled_commissions', coalesce(v_settled, '{}'));
end;
$$;
revoke all on function public.confirm_dues(text) from public, anon;
grant execute on function public.confirm_dues(text) to authenticated;

create or replace function public.reject_dues(p_payment text, p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_p record;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  select * into v_p from public.payments where app_id = p_payment for update;
  if not found then raise exception 'no payment'; end if;
  if v_p.kind <> 'dues' or v_p.status <> 'pending_admin_confirmation' then raise exception 'not a pending dues declaration'; end if;
  update public.payments set status = 'rejected', rejected_at = now(), rejected_by = v_uid where id = v_p.id;
  perform public.log_audit(v_app, 'رفض إعلان مستحقات', 'payment', p_payment,
    jsonb_build_object('reason', coalesce(p_reason, '')));
  return jsonb_build_object('payment_app_id', p_payment, 'status', 'rejected');
end;
$$;
revoke all on function public.reject_dues(text, text) from public, anon;
grant execute on function public.reject_dues(text, text) to authenticated;
-- s8c — RPC admin_set_quote: admin prices a >30 km booking (pending_quote).
-- Freezes the snapshot and moves the booking to pending_dispatch for
-- dispatch. The geo charge is the approved total minus the route fare
-- (floored at 0); the client price stays a display hint only.
create or replace function public.admin_set_quote(p_booking text, p_total numeric)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_b record; v_route numeric; v_geo numeric;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if p_total is null or p_total <= 0 then raise exception 'total must be positive'; end if;
  select * into v_b from public.bookings where app_id = p_booking for update;
  if not found then raise exception 'no booking'; end if;
  if v_b.status <> 'pending_quote' then raise exception 'not awaiting quote'; end if;
  v_route := public.barq_route_fare(v_b.from_center, v_b.to_center);
  v_geo := greatest(round(p_total - v_route, 2), 0);
  update public.bookings set status = 'pending_dispatch', requires_quote = false,
    price_snapshot = jsonb_build_object('kind', 'trip', 'routeFare', v_route, 'seats', v_b.seats,
      'fareTotal', round(v_route * v_b.seats, 2), 'geoCharge', v_geo,
      'total', round(p_total, 2), 'requiresQuote', false, 'currency', 'JOD', 'quotedByAdmin', true)
   where id = v_b.id;
  perform public.log_audit(v_app, 'اعتماد تسعيرة تقديرية', 'booking', p_booking,
    jsonb_build_object('total', p_total));
  return jsonb_build_object('booking_app_id', p_booking, 'status', 'pending_dispatch', 'total', round(p_total, 2));
end;
$$;
revoke all on function public.admin_set_quote(text, numeric) from public, anon;
grant execute on function public.admin_set_quote(text, numeric) to authenticated;
-- s8d — RPCs admin_approve_driver / admin_suspend_user (admin only).
-- Approve flips verification + the role in users AND profiles together
-- (Stage 1/3 keep the two in sync); an optional free month inserts ONE
-- active subscription (price 0, founding_free) only if none is active.
-- Reject returns the applicant to passenger. Suspend can never target
-- the caller himself or another admin (audit D-matrix rule, server-side).
create or replace function public.admin_approve_driver(p_app_user_id text, p_approve boolean, p_grant_free_month boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  select id into v_uid from public.users where app_user_id = p_app_user_id;
  if v_uid is null then raise exception 'unknown user'; end if;
  if coalesce(p_approve, false) then
    update public.driver_profiles set verification = 'approved' where user_id = v_uid;
    update public.users set role = 'driver' where id = v_uid;
    update public.profiles set role = 'driver' where app_user_id = p_app_user_id;
    if coalesce(p_grant_free_month, false) and not exists (
      select 1 from public.subscriptions where driver_id = v_uid and status = 'active' and end_date >= current_date) then
      insert into public.subscriptions (driver_id, plan, price, start_date, end_date, founding_free, status)
      values (v_uid, 'monthly', 0, current_date, current_date + interval '1 month', true, 'active');
    end if;
    insert into public.notifications (user_id, text)
    values (v_uid, 'تم اعتمادك سائقاً في برق — يمكنك الآن استقبال الحجوزات ونشر الرحلات.');
  else
    update public.driver_profiles set verification = 'rejected' where user_id = v_uid;
    update public.users set role = 'passenger' where id = v_uid;
    update public.profiles set role = 'passenger' where app_user_id = p_app_user_id;
    insert into public.notifications (user_id, text)
    values (v_uid, 'تم رفض طلبك كسائق في برق.');
  end if;
  perform public.log_audit(v_app, case when coalesce(p_approve, false) then 'اعتماد سائق' else 'رفض سائق' end,
    'user', p_app_user_id, jsonb_build_object('free_month', coalesce(p_grant_free_month, false)));
  return jsonb_build_object('app_user_id', p_app_user_id, 'approved', coalesce(p_approve, false));
end;
$$;
revoke all on function public.admin_approve_driver(text, boolean, boolean) from public, anon;
grant execute on function public.admin_approve_driver(text, boolean, boolean) to authenticated;
-- s8e — RPC admin_suspend_user (admin only). Can never target the
-- caller himself or another admin (audit D-matrix rule, server-side).
create or replace function public.admin_suspend_user(p_app_user_id text, p_suspend boolean, p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid; v_role text;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if p_app_user_id = v_app then raise exception 'cannot suspend yourself'; end if;
  select id, role into v_uid, v_role from public.users where app_user_id = p_app_user_id;
  if v_uid is null then raise exception 'unknown user'; end if;
  if v_role = 'admin' then raise exception 'cannot suspend an admin'; end if;
  if coalesce(p_suspend, false) then
    update public.users set status = 'suspended', suspended_at = now(), suspended_reason = p_reason where id = v_uid;
  else
    update public.users set status = 'active', suspended_at = null, suspended_reason = null where id = v_uid;
  end if;
  insert into public.notifications (user_id, text)
  values (v_uid, case when coalesce(p_suspend, false) then 'تم إيقاف حسابك في برق.' else 'تمت إعادة تفعيل حسابك في برق.' end);
  perform public.log_audit(v_app, case when coalesce(p_suspend, false) then 'إيقاف مستخدم' else 'إعادة تفعيل مستخدم' end,
    'user', p_app_user_id, jsonb_build_object('reason', coalesce(p_reason, '')));
  return jsonb_build_object('app_user_id', p_app_user_id, 'suspended', coalesce(p_suspend, false));
end;
$$;
revoke all on function public.admin_suspend_user(text, boolean, text) from public, anon;
grant execute on function public.admin_suspend_user(text, boolean, text) to authenticated;
-- s9a — VIEW public.published_trips: the departure board (audit §14
-- Stage 4, public board read). Driver name / rating / vehicle only —
-- NO phone, email or CliQ alias (public_identity pattern, Stage 3).
-- Runs as its owner (security_invoker = false) so the owner-only RLS on
-- users does not block it; the view itself is the filter.
create or replace view public.published_trips
with (security_invoker = false) as
select t.app_id as trip_app_id,
       t.from_center, t.to_center, t.trip_at,
       t.seats_total, t.seats_taken, t.accepts_parcels, t.status,
       u.name as driver_name, dp.rating as driver_rating,
       v.make as vehicle_make, v.plate as vehicle_plate, v.year as vehicle_year
  from public.trips t
  join public.users u on u.id = t.driver_id
  left join public.driver_profiles dp on dp.user_id = t.driver_id
  left join public.vehicles v on v.id = t.vehicle_id
 where t.status in ('open', 'full');

revoke all on table public.published_trips from anon;
grant select on table public.published_trips to authenticated;

comment on view public.published_trips is
  'Stage 4: the only cross-user trips read. Deliberately NO phone, email or CliQ alias — those stay behind the owner/admin RLS on their own tables.';
-- s9b — GENERATED SEED: trips (from snapshot rev 32). Deterministic UUIDs
-- (uuid5, namespace 7ec1eeca-8c1d-5939-9b32-73a43ea36004 = uuid5(DNS,
-- 'barq-stage4')): t1 be0b3887-cd22-5fe3-9634-676a564cf563,
-- t2 1c183cb5-1eec-5f8c-9e32-2f42e0ec9dd9, t3 b0f78afd-fcd4-5d79-b567-043de536e6d7,
-- t4 d6080b64-4826-59c7-be45-635bc39d1b82. Idempotent: ON CONFLICT (id) DO NOTHING.
-- NOTE: t4 seats_taken=4 but only one seed booking (b1, 1 seat) references
-- it — the blob itself is inconsistent there; values are kept verbatim.
insert into public.trips (id, app_id, driver_id, vehicle_id, from_center, to_center, trip_at, seats_total, seats_taken, status, accepts_parcels, vehicle_capacity, driver_name) values
('be0b3887-cd22-5fe3-9634-676a564cf563','t1','33333333-3333-3333-3333-333333333333','aaaaaaaa-0000-0000-0000-000000000001','mafraq','amman',('2026-12-05T08:00'::timestamp at time zone 'Asia/Amman'),4,1,'open',true,4,'أحمد السرحان'),
('1c183cb5-1eec-5f8c-9e32-2f42e0ec9dd9','t2','44444444-4444-4444-4444-444444444444','aaaaaaaa-0000-0000-0000-000000000002','amman','irbid',('2026-12-05T09:30'::timestamp at time zone 'Asia/Amman'),4,0,'open',true,4,'محمد الخالدي'),
('b0f78afd-fcd4-5d79-b567-043de536e6d7','t3','55555555-5555-5555-5555-555555555555','aaaaaaaa-0000-0000-0000-000000000003','irbid','amman',('2026-12-05T07:15'::timestamp at time zone 'Asia/Amman'),4,2,'open',false,4,'سامر حداد'),
('d6080b64-4826-59c7-be45-635bc39d1b82','t4','33333333-3333-3333-3333-333333333333','aaaaaaaa-0000-0000-0000-000000000001','amman','mafraq',('2026-12-04T06:30'::timestamp at time zone 'Asia/Amman'),4,4,'done',true,4,'أحمد السرحان')
on conflict (id) do nothing;
-- s9c — GENERATED SEED: bookings (snapshot rev 32). UUIDs (same namespace):
-- b1 8541e38c-d899-53c3-bde0-847559d82e3d, b2 91fb833c-5959-5665-8c6b-b6a4b4f97442,
-- b3 32809b89-e494-55f8-ae7e-9cbbb6b45dc1. b1 is completed (fare settled,
-- pay1); b2 has no trip (dispatch request, accepted by driver1); b3 sits
-- on t1 (1 of its 1 taken seat). b2/b3 payment_status NULL (blob: unset).
insert into public.bookings (id, app_id, passenger_id, driver_id, trip_id, from_center, to_center, pickup_zone_id, dropoff_zone_id, pickup_type, pickup_address, trip_at, seats, status, payment_method, payment_status, price_snapshot, tried_driver_ids, passenger_name, passenger_phone) values
('8541e38c-d899-53c3-bde0-847559d82e3d','b1','77777777-7777-7777-7777-777777777777','33333333-3333-3333-3333-333333333333','d6080b64-4826-59c7-be45-635bc39d1b82','amman','mafraq','z-amman-base','z-mafraq-base','center','',('2026-12-04T06:30'::timestamp at time zone 'Asia/Amman'),1,'completed','cash','confirmed','{"total": 5, "geoCharge": 0, "routeFare": 5}'::jsonb,'{}','ليان العمري','0785555555'),
('91fb833c-5959-5665-8c6b-b6a4b4f97442','b2','88888888-8888-8888-8888-888888888888','33333333-3333-3333-3333-333333333333',null,'mafraq','amman','z-mgheer','z-amman-base','door','مغير السرحان – الشارع الرئيسي، منزل 12',('2026-12-05T08:00'::timestamp at time zone 'Asia/Amman'),2,'accepted','cash',null,'{"total": 11, "geoCharge": 1, "routeFare": 5}'::jsonb,'{}','عمر النجار','0786666666'),
('32809b89-e494-55f8-ae7e-9cbbb6b45dc1','b3','77777777-7777-7777-7777-777777777777','33333333-3333-3333-3333-333333333333','be0b3887-cd22-5fe3-9634-676a564cf563','mafraq','amman','z-mafraq-base','z-amman-base','center','',('2026-12-05T08:00'::timestamp at time zone 'Asia/Amman'),1,'accepted','cash',null,'{"total": 5, "geoCharge": 0, "routeFare": 5}'::jsonb,'{}','ليان العمري','0785555555')
on conflict (id) do nothing;
-- s9d — GENERATED SEED: parcels + split proof codes (snapshot rev 32).
-- UUIDs: p1 5425aa27-d153-58c4-b513-f5f1348de8f2, p2 d288aee3-cc76-5dce-8309-285da65b2fc3.
-- SPLIT (audit A6): pickup_code = the blob proofCode; delivery_code is a
-- second distinct code derived as ((code*7+1234) mod 9000)+1000 —
-- p1: 9735 -> 7379; p2: 7118 -> 7060. The blob's pickup/delivery proofs
-- both carried '4831' (the single-code flaw); they are kept verbatim in
-- the proof jsonb as history, but verification reads parcel_codes only.
-- Server price check: p1 5x1+0=5; p2 5x1.5+1 (6kg)=8.5 — both match the blob.
insert into public.parcels (id, app_id, sender_id, driver_id, from_center, to_center, pickup_zone_id, delivery_zone_id, size, weight_kg, description, category, recipient_name, recipient_phone, status, delivery_code, pickup_proof, delivery_proof, price_snapshot, sender_name) values
('5425aa27-d153-58c4-b513-f5f1348de8f2','p1','88888888-8888-8888-8888-888888888888','33333333-3333-3333-3333-333333333333','mafraq','amman','z-mafraq-base','z-amman-base','small',2,'وثائق وأوراق رسمية','وثائق','سارة النجار','0797777777','delivered','7379','{"at": "2026-12-03T09:05", "code": "4831"}'::jsonb,'{"at": "2026-12-03T11:20", "code": "4831"}'::jsonb,'{"total": 5}'::jsonb,'عمر النجار'),
('d288aee3-cc76-5dce-8309-285da65b2fc3','p2','77777777-7777-7777-7777-777777777777',null,'amman','jerash','z-sweileh','z-jerash-base','medium',6,'علبة هدايا وملابس','طرد عام','منى العمري','0798888888','pending','7060',null,null,'{"total": 8.5}'::jsonb,'ليان العمري')
on conflict (id) do nothing;
insert into public.parcel_codes (parcel_id, pickup_code, delivery_code) values
('5425aa27-d153-58c4-b513-f5f1348de8f2','9735','7379'),
('d288aee3-cc76-5dce-8309-285da65b2fc3','7118','7060')
on conflict (parcel_id) do nothing;
-- s9e — GENERATED SEED: commissions + payments (snapshot rev 32). UUIDs:
-- c1 f4cdf5a4-daec-5e70-8096-af72f48d39f0, c2 4b9d7a7a-329f-5279-b147-bc89a9ca9dd1,
-- pay1 71725653-06c4-5a08-99e0-b1a22ac48ec3, pay2 76ed7b36-a8fa-52c6-a030-578eae302c90,
-- pay3 0fcfa76a-3f86-5ab4-b37b-2ca509cd5bb6.
-- COMMISSION STATUS: the blob carries no status, so BOTH are 'owed' —
-- b1 being completed does NOT settle its commission (only a confirmed
-- dues payment settles, via confirm_dues). pay1/pay2 are the fare records
-- (passenger_to_driver); pay3 is the driver2 subscription receipt
-- (driver_to_platform, ref u-driver2, no provider_ref — cash, pre-Stage 4).
insert into public.commissions (id, app_id, ref_code, kind, booking_id, parcel_id, driver_id, amount, status, collection, driver_name, created_at) values
('f4cdf5a4-daec-5e70-8096-af72f48d39f0','c1','C-000001','passenger','8541e38c-d899-53c3-bde0-847559d82e3d',null,'33333333-3333-3333-3333-333333333333',0.50,'owed','subscription_deduction','أحمد السرحان',('2026-12-04T07:45'::timestamp at time zone 'Asia/Amman')),
('4b9d7a7a-329f-5279-b147-bc89a9ca9dd1','c2','C-000002','parcel',null,'5425aa27-d153-58c4-b513-f5f1348de8f2','33333333-3333-3333-3333-333333333333',0.50,'owed','subscription_deduction','أحمد السرحان',('2026-12-03T11:20'::timestamp at time zone 'Asia/Amman'))
on conflict (id) do nothing;
insert into public.payments (id, app_id, ref_code, kind, ref_id, payer_id, payee_id, amount, method, direction, status, provider_ref, created_at) values
('71725653-06c4-5a08-99e0-b1a22ac48ec3','pay1','PAY-000001','booking','b1','77777777-7777-7777-7777-777777777777','33333333-3333-3333-3333-333333333333',5,'cash','passenger_to_driver','paid_to_driver',null,('2026-12-04T07:45'::timestamp at time zone 'Asia/Amman')),
('76ed7b36-a8fa-52c6-a030-578eae302c90','pay2','PAY-000002','parcel','p1','88888888-8888-8888-8888-888888888888','33333333-3333-3333-3333-333333333333',5,'cash','passenger_to_driver','paid_to_driver',null,('2026-12-03T11:20'::timestamp at time zone 'Asia/Amman')),
('0fcfa76a-3f86-5ab4-b37b-2ca509cd5bb6','pay3','PAY-000003','subscription','u-driver2','44444444-4444-4444-4444-444444444444',null,10,'cash','driver_to_platform','received',null,('2026-11-20T10:00'::timestamp at time zone 'Asia/Amman'))
on conflict (id) do nothing;
-- Advance the ref counters past the seeded refs so live RPCs never reuse one.
insert into public.ref_counters (prefix, last) values ('C', 2), ('PAY', 3)
on conflict (prefix) do update set last = greatest(public.ref_counters.last, excluded.last);
-- s10 — final: no future table opens to anon by default (Stage 3 §12
-- pattern, repeated so this file is safe to run on its own).
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on sequences from anon;
revoke all on table public.ref_counters from anon, authenticated;
revoke all on table public.parcel_codes from anon;
