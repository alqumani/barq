-- ============================================================
-- BARQ – برق | PostgreSQL + PostGIS schema (Supabase-ready)
-- Stage: backend stage 1 — finalised database layer, ready to
-- execute live in the Supabase SQL Editor.
--
-- Mirrors the web app's data model (js/seed.js / js/app.js) so
-- the same pricing/dispatch JS logic can move server-side
-- unchanged. Run order: schema.sql first, then seed.sql.
--
-- ------------------------------------------------------------
-- PRODUCTION HARDENING PATH (read before go-live):
--   1. Auth: replace the demo password markers in seed.sql with
--      Supabase Auth (auth.users). App users link via
--      users.id = auth.users.id. NEVER store plain passwords.
--   2. RLS: this file enables RLS on every table but installs
--      PERMISSIVE demo policies (anon can read/write) so the
--      demo app can run on the anon key exactly like the owner's
--      Abu Khalifa app. Before production, drop the
--      "demo_anon_all" policies and replace them with per-role
--      policies: admin = full access; staff = operational reads/
--      writes but NO settings; driver = own profile, own trips,
--      assigned bookings/parcels, own commissions/subscriptions;
--      passenger = own bookings/parcels/complaints only.
--      Platform CliQ aliases (settings.cliq_alias*) must never be
--      selectable by passengers — expose them only through a
--      driver/admin-facing view or RPC, not the settings row.
--   3. Writes that move money or seats (booking create/accept/
--      complete, dues confirmation) should move behind
--      SECURITY DEFINER RPCs or an Edge Function using the
--      service_role key server-side, so clients cannot forge
--      price_snapshot, commissions or payment confirmations.
--   4. Storage: documents.file_ref and parcels photo refs point
--      to a PRIVATE Supabase Storage bucket with signed URLs.
-- ============================================================
create extension if not exists postgis;
create extension if not exists pgcrypto;

-- ---------- updated_at helper ----------
create or replace function set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ---------- Settings (single row, admin-managed) ----------
create table if not exists settings (
  id int primary key default 1 check (id = 1),
  base_fare numeric(10,2) not null default 5.00,
  subzone_surcharge numeric(10,2) not null default 1.00,
  outside_surcharge numeric(10,2) not null default 2.00,
  geo_mode text not null default 'per_pickup_only'
    check (geo_mode in ('per_pickup_only','per_endpoint','once_per_trip')),
  commission_per_passenger numeric(10,2) not null default 0.50,
  commission_per_parcel numeric(10,2) not null default 0.50,
  commission_collection text not null default 'subscription_deduction'
    check (commission_collection in ('subscription_deduction','cash_settlement','per_trip')),
  subscription_price numeric(10,2) not null default 10.00,
  -- PLATFORM DUES CliQ (owner model, corrected 2026-12-04): drivers transfer their dues
  -- (commissions + subscriptions) TO the platform on these aliases. Shown ONLY to drivers
  -- and admin — NEVER returned to passenger-facing endpoints. (Never the family association's alias.)
  cliq_alias text not null default 'ALQUMANI',       -- platform dues CliQ alias (primary), as provided by the owner 2026-12-04
  cliq_alias_alt text not null default 'ALQUMANI1',  -- platform dues CliQ alias (alternative), as provided by the owner 2026-12-04; either alias can receive drivers' dues transfers
  cliq_account_name text not null default '',        -- platform account name shown to DRIVERS alongside the dues aliases
  parcel_size_factors jsonb not null default '{"small":1,"medium":1.5,"large":2.25}',
  -- Distance-based geographic tiers (owner policy 2026-12-04), distance from the relevant center:
  --   d <= 7 km  -> tier 'base'   +0 (covered by the 5 JOD base fare)
  --   d <= 15 km -> tier 'sub'    +1
  --   d <= 30 km -> tier 'outer'  +2
  --   d >  30 km -> tier 'custom' — NO automatic total; manual estimate quote approved by admin (bookings.status='pending_quote')
  distance_tiers jsonb not null default '{"baseMaxKm":7,"subMaxKm":15,"outerMaxKm":30,"baseSurcharge":0,"subSurcharge":1,"outerSurcharge":2}',
  updated_at timestamptz not null default now()
);
insert into settings (id) values (1) on conflict (id) do nothing;

-- ---------- App state (live sync bridge) ----------
-- The current app build persists its whole state as one JSON
-- blob (localStorage 'barq_state_v1'). app_state is the bridge
-- that lets the SAME build sync through Supabase — load on start,
-- save on change — exactly like the owner's proven Abu Khalifa
-- setup — while entities migrate one-by-one to the tables below.
create table if not exists app_state (
  id int primary key default 1 check (id = 1),
  state jsonb,                       -- NULL until the app seeds it on first connect
  updated_at timestamptz not null default now()
);
insert into app_state (id, state) values (1, null) on conflict (id) do nothing;

-- ---------- Users & roles ----------
create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text unique not null,
  phone text unique not null,
  password_hash text, -- production: managed by Supabase Auth; never store plain passwords (seed.sql uses demo markers only)
  role text not null default 'passenger'
    check (role in ('passenger','driver','admin','staff')),
    -- app mapping: a registered user starts as 'passenger'; role becomes
    -- 'driver' when an admin approves his driver_profiles row.
  status text not null default 'active'
    check (status in ('active','suspended','disabled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------- Geography ----------
create table if not exists centers (
  id text primary key,               -- slug e.g. 'mafraq'
  name text not null,
  active boolean not null default true,
  location geography(point),         -- PostGIS, optional until maps provider is connected
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists zones (
  id text primary key,
  center_id text not null references centers(id) on delete cascade,
  name text not null,
  type text not null check (type in ('base','subzone','outside')),
  surcharge numeric(10,2),           -- NULL = derive from distance_km tier (or settings default for the type); a non-NULL explicit override always wins
  distance_km numeric(6,2),          -- km from this zone's center; drives the distance tier (<=7 base +0, <=15 sub +1, <=30 outer +2, >30 custom quote). NULL = fall back to type defaults
  active boolean not null default true,
  location geography(point),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Per-route base fares (unique ordered pair; the app treats a pair
-- as direction-insensitive by also checking the reversed pair)
create table if not exists route_pricing (
  id uuid primary key default gen_random_uuid(),
  from_center text not null references centers(id) on delete cascade,
  to_center text not null references centers(id) on delete cascade,
  base_fare numeric(10,2) not null default 5.00 check (base_fare >= 0),
  check (from_center <> to_center),
  unique (from_center, to_center),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------- Vehicles, driver profiles, documents ----------
create table if not exists vehicles (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references users(id) on delete cascade,
  make text not null,
  plate text not null unique,
  year int,
  capacity int not null check (capacity between 1 and 7),  -- legal vehicle capacity; BARQ policy caps SELLABLE seats at 4 (enforced on trips/bookings)
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists driver_profiles (
  user_id uuid primary key references users(id) on delete cascade,
  verification text not null default 'none'
    check (verification in ('none','pending','approved','rejected')),
  base_center_id text references centers(id),
  vehicle_id uuid references vehicles(id) on delete set null,
  zones_served text[] not null default '{}',
  accepting boolean not null default false,
  rating numeric(3,2),
  cliq_alias text,                   -- the DRIVER's OWN CliQ alias, entered by the driver himself.
                                     -- This is the alias shown to HIS passengers (after assignment) so
                                     -- they transfer the fare to him directly. NULL/empty = driver has
                                     -- not set one; passengers then see "pay cash".
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists documents (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references driver_profiles(user_id) on delete cascade,
  kind text not null check (kind in ('national_id','driver_license','vehicle_license','other')),
  number text,
  expiry_date date,
  file_ref text,                     -- -> private cloud storage bucket (signed URLs in production)
  status text not null default 'pending'
    check (status in ('pending','approved','rejected')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------- Subscriptions ----------
create table if not exists subscriptions (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references driver_profiles(user_id) on delete cascade,
  plan text not null default 'monthly',
  price numeric(10,2) not null default 10.00 check (price >= 0),  -- 10 JOD/month; 0 during the founding free month
  start_date date not null,
  end_date date not null,
  founding_free boolean not null default false,
  status text not null default 'active'
    check (status in ('active','expired','cancelled')),
  check (end_date > start_date),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------- Trips (driver-published) ----------
create table if not exists trips (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references driver_profiles(user_id) on delete cascade,
  vehicle_id uuid references vehicles(id) on delete set null,
  from_center text not null references centers(id),
  to_center text not null references centers(id),
  trip_at timestamptz not null,
  seats_total int not null check (seats_total between 1 and 4),  -- hard policy max 4 sellable seats
  seats_taken int not null default 0,
  status text not null default 'open'
    check (status in ('open','full','done','cancelled')),
  check (seats_taken >= 0 and seats_taken <= seats_total),       -- overbooking guard at DB level
  check (from_center <> to_center),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------- Bookings (passenger requests + trip seat bookings) ----------
create table if not exists bookings (
  id uuid primary key default gen_random_uuid(),
  passenger_id uuid not null references users(id) on delete cascade,
  driver_id uuid references driver_profiles(user_id) on delete set null,
  trip_id uuid references trips(id) on delete set null,          -- NULL for direct passenger requests (dispatch-assigned)
  from_center text not null references centers(id),
  to_center text not null references centers(id),
  pickup_zone_id text references zones(id),
  dropoff_zone_id text references zones(id),
  pickup_type text not null default 'center' check (pickup_type in ('center','door')),
  pickup_address text,
  pickup_location geography(point),
  trip_at timestamptz not null,
  seats int not null check (seats between 1 and 4),
  status text not null default 'pending_dispatch'
    check (status in ('pending_quote','pending_dispatch','assigned','accepted','in_progress','completed','cancelled','no_driver')),
    -- 'pending_quote': an endpoint is >30 km (custom tier) — awaiting an admin-approved estimate quote; not dispatched yet
  payment_method text not null default 'cash' check (payment_method in ('cash','cliq')),
  payment_status text check (payment_status in ('pending_driver_confirmation','confirmed')),  -- CliQ only: NULL for cash. The fare goes passenger -> DRIVER (to the driver's own cliq_alias); it stays pending_driver_confirmation until the DRIVER confirms receipt — never auto-confirmed, and admin does NOT confirm passenger fares
  price_snapshot jsonb,              -- frozen at confirmation; never recalculated. NULL while status='pending_quote' (no automatic total exists for >30 km); set from the admin-approved quote
  tried_driver_ids uuid[] not null default '{}',
  dispatch_score int,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------- Parcels (أمانات) ----------
create table if not exists parcels (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid not null references users(id) on delete cascade,
  driver_id uuid references driver_profiles(user_id) on delete set null,
  from_center text not null references centers(id),
  to_center text not null references centers(id),
  pickup_zone_id text references zones(id),
  delivery_zone_id text references zones(id),
  size text not null check (size in ('small','medium','large')),
  weight_kg numeric(6,2),
  description text not null,         -- screened against prohibited-items list before insert (app layer; DB trigger in production hardening)
  photo_ref text,                    -- cloud storage ref; never store customer funds or card data
  recipient_name text not null,
  recipient_phone text not null,
  status text not null default 'pending'
    check (status in ('pending','assigned','picked_up','in_transit','delivered','cancelled')),
  delivery_code text not null,       -- the proof code: quoted at pickup, re-checked at delivery (app's proofCode)
  pickup_proof jsonb,                -- {code, at} recorded at pickup
  delivery_proof jsonb,              -- {code, at} recorded at delivery
  price_snapshot jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------- Money: commissions & payments (ledger only — platform holds NO customer wallet) ----------
create table if not exists commissions (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('passenger','parcel')),
  booking_id uuid references bookings(id) on delete cascade,
  parcel_id uuid references parcels(id) on delete cascade,
  driver_id uuid not null references driver_profiles(user_id) on delete cascade,
  amount numeric(10,2) not null default 0.50,     -- 0.50 JOD; owed BY the driver TO the platform, separate from the fare
  status text not null default 'owed'
    check (status in ('owed','settled')),
  collection text not null,          -- snapshot of settings.commission_collection at the time
  created_at timestamptz not null default now(),
  check ((kind = 'passenger' and booking_id is not null and parcel_id is null)
      or (kind = 'parcel' and parcel_id is not null and booking_id is null))
);
create table if not exists payments (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('booking','parcel','subscription','dues')),
  ref_id text not null,
  payer_id uuid references users(id) on delete set null,   -- passenger (fare) or driver (dues)
  payee_id uuid references users(id) on delete set null,   -- driver (fare) or NULL = platform (dues)
  amount numeric(10,2) not null check (amount >= 0),
  method text not null check (method in ('cash','cliq')),
  -- Money-flow direction (owner model, corrected 2026-12-04) — the two flows are never mixed:
  --   passenger_to_driver: the fare. Passenger pays the driver (cash, or CliQ to the DRIVER's own
  --                        driver_profiles.cliq_alias). CliQ fares: pending_driver_confirmation
  --                        -> confirmed BY THE DRIVER.
  --   driver_to_platform:  platform dues (kind 'dues' = commissions, 'subscription'). Driver
  --                        transfers to settings.cliq_alias / cliq_alias_alt and declares it;
  --                        CliQ dues: pending_admin_confirmation -> confirmed BY ADMIN.
  direction text not null default 'passenger_to_driver'
    check (direction in ('passenger_to_driver','driver_to_platform')),
  status text not null
    check (status in ('paid_to_driver','received','pending_driver_confirmation','pending_admin_confirmation','confirmed')),
  provider_ref text,                 -- manual CliQ transfer reference/note if any; there is NO automatic CliQ API integration
  confirmed_at timestamptz,          -- set when the CliQ payment is confirmed (by the driver for fares, by admin for dues)
  confirmed_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);

-- ---------- Complaints & audit ----------
create table if not exists complaints (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references users(id) on delete set null,
  text text not null,
  status text not null default 'open' check (status in ('open','resolved')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists audit_log (
  id bigint generated always as identity primary key,
  actor_id uuid references users(id) on delete set null,
  actor_name text,
  action text not null,
  entity text,
  entity_id text,
  details jsonb,
  created_at timestamptz not null default now()
);

-- ---------- Indexes ----------
create index if not exists idx_zones_center on zones(center_id);
create index if not exists idx_route_pricing_pair on route_pricing(from_center, to_center);
create index if not exists idx_vehicles_owner on vehicles(owner_user_id);
create index if not exists idx_documents_driver on documents(driver_id);
create index if not exists idx_subscriptions_driver on subscriptions(driver_id, status);
create index if not exists idx_subscriptions_end on subscriptions(end_date);
create index if not exists idx_trips_driver on trips(driver_id, trip_at);
create index if not exists idx_trips_route on trips(from_center, to_center, trip_at);
create index if not exists idx_bookings_passenger on bookings(passenger_id);
create index if not exists idx_bookings_driver on bookings(driver_id, status);
create index if not exists idx_bookings_trip on bookings(trip_id);
create index if not exists idx_parcels_sender on parcels(sender_id);
create index if not exists idx_parcels_driver on parcels(driver_id, status);
create index if not exists idx_commissions_driver on commissions(driver_id, status);
create index if not exists idx_payments_ref on payments(kind, ref_id);
create index if not exists idx_payments_flow on payments(direction, status);
create index if not exists idx_complaints_user on complaints(user_id);
create index if not exists idx_audit_entity on audit_log(entity, entity_id);

-- ---------- updated_at triggers ----------
drop trigger if exists trg_settings_updated on settings;
create trigger trg_settings_updated before update on settings
  for each row execute function set_updated_at();
drop trigger if exists trg_app_state_updated on app_state;
create trigger trg_app_state_updated before update on app_state
  for each row execute function set_updated_at();
drop trigger if exists trg_users_updated on users;
create trigger trg_users_updated before update on users
  for each row execute function set_updated_at();
drop trigger if exists trg_centers_updated on centers;
create trigger trg_centers_updated before update on centers
  for each row execute function set_updated_at();
drop trigger if exists trg_zones_updated on zones;
create trigger trg_zones_updated before update on zones
  for each row execute function set_updated_at();
drop trigger if exists trg_route_pricing_updated on route_pricing;
create trigger trg_route_pricing_updated before update on route_pricing
  for each row execute function set_updated_at();
drop trigger if exists trg_vehicles_updated on vehicles;
create trigger trg_vehicles_updated before update on vehicles
  for each row execute function set_updated_at();
drop trigger if exists trg_driver_profiles_updated on driver_profiles;
create trigger trg_driver_profiles_updated before update on driver_profiles
  for each row execute function set_updated_at();
drop trigger if exists trg_documents_updated on documents;
create trigger trg_documents_updated before update on documents
  for each row execute function set_updated_at();
drop trigger if exists trg_subscriptions_updated on subscriptions;
create trigger trg_subscriptions_updated before update on subscriptions
  for each row execute function set_updated_at();
drop trigger if exists trg_trips_updated on trips;
create trigger trg_trips_updated before update on trips
  for each row execute function set_updated_at();
drop trigger if exists trg_bookings_updated on bookings;
create trigger trg_bookings_updated before update on bookings
  for each row execute function set_updated_at();
drop trigger if exists trg_parcels_updated on parcels;
create trigger trg_parcels_updated before update on parcels
  for each row execute function set_updated_at();
drop trigger if exists trg_complaints_updated on complaints;
create trigger trg_complaints_updated before update on complaints
  for each row execute function set_updated_at();

-- ---------- Table privileges for the API roles ----------
-- RLS policies alone are NOT enough: PostgREST also requires table-level
-- privileges, otherwise the anon role gets 42501 "permission denied for
-- table ..." even with a permissive policy in place. (Lesson from the live
-- barq project setup, 2026-12-04: these exact grants were run in the live
-- SQL Editor after schema+seed, and the REST check passed right after.)
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to anon, authenticated;
grant usage, select on all sequences in schema public to anon, authenticated;
alter default privileges in schema public
  grant select, insert, update, delete on tables to anon, authenticated;
alter default privileges in schema public
  grant usage, select on sequences to anon, authenticated;

-- ---------- Row Level Security (DEMO stage) ----------
-- RLS is ENABLED on every table. The policies below are deliberately
-- PERMISSIVE so the demo app can run against the anon key.
-- DEMO: tighten with Supabase Auth before production — see the
-- hardening path in the header comment of this file.
alter table settings enable row level security;
alter table app_state enable row level security;
alter table users enable row level security;
alter table centers enable row level security;
alter table zones enable row level security;
alter table route_pricing enable row level security;
alter table vehicles enable row level security;
alter table driver_profiles enable row level security;
alter table documents enable row level security;
alter table subscriptions enable row level security;
alter table trips enable row level security;
alter table bookings enable row level security;
alter table parcels enable row level security;
alter table commissions enable row level security;
alter table payments enable row level security;
alter table complaints enable row level security;
alter table audit_log enable row level security;

-- DEMO: tighten with Supabase Auth before production
drop policy if exists demo_anon_all on settings;
create policy demo_anon_all on settings for all to anon, authenticated using (true) with check (true);
-- DEMO: tighten with Supabase Auth before production
drop policy if exists demo_anon_all on app_state;
create policy demo_anon_all on app_state for all to anon, authenticated using (true) with check (true);
-- DEMO: tighten with Supabase Auth before production
drop policy if exists demo_anon_all on users;
create policy demo_anon_all on users for all to anon, authenticated using (true) with check (true);
-- DEMO: tighten with Supabase Auth before production
drop policy if exists demo_anon_all on centers;
create policy demo_anon_all on centers for all to anon, authenticated using (true) with check (true);
-- DEMO: tighten with Supabase Auth before production
drop policy if exists demo_anon_all on zones;
create policy demo_anon_all on zones for all to anon, authenticated using (true) with check (true);
-- DEMO: tighten with Supabase Auth before production
drop policy if exists demo_anon_all on route_pricing;
create policy demo_anon_all on route_pricing for all to anon, authenticated using (true) with check (true);
-- DEMO: tighten with Supabase Auth before production
drop policy if exists demo_anon_all on vehicles;
create policy demo_anon_all on vehicles for all to anon, authenticated using (true) with check (true);
-- DEMO: tighten with Supabase Auth before production
drop policy if exists demo_anon_all on driver_profiles;
create policy demo_anon_all on driver_profiles for all to anon, authenticated using (true) with check (true);
-- DEMO: tighten with Supabase Auth before production
drop policy if exists demo_anon_all on documents;
create policy demo_anon_all on documents for all to anon, authenticated using (true) with check (true);
-- DEMO: tighten with Supabase Auth before production
drop policy if exists demo_anon_all on subscriptions;
create policy demo_anon_all on subscriptions for all to anon, authenticated using (true) with check (true);
-- DEMO: tighten with Supabase Auth before production
drop policy if exists demo_anon_all on trips;
create policy demo_anon_all on trips for all to anon, authenticated using (true) with check (true);
-- DEMO: tighten with Supabase Auth before production
drop policy if exists demo_anon_all on bookings;
create policy demo_anon_all on bookings for all to anon, authenticated using (true) with check (true);
-- DEMO: tighten with Supabase Auth before production
drop policy if exists demo_anon_all on parcels;
create policy demo_anon_all on parcels for all to anon, authenticated using (true) with check (true);
-- DEMO: tighten with Supabase Auth before production
drop policy if exists demo_anon_all on commissions;
create policy demo_anon_all on commissions for all to anon, authenticated using (true) with check (true);
-- DEMO: tighten with Supabase Auth before production
drop policy if exists demo_anon_all on payments;
create policy demo_anon_all on payments for all to anon, authenticated using (true) with check (true);
-- DEMO: tighten with Supabase Auth before production
drop policy if exists demo_anon_all on complaints;
create policy demo_anon_all on complaints for all to anon, authenticated using (true) with check (true);
-- DEMO: tighten with Supabase Auth before production
drop policy if exists demo_anon_all on audit_log;
create policy demo_anon_all on audit_log for all to anon, authenticated using (true) with check (true);
