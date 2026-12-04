-- ============================================================
-- BARQ – برق | PostgreSQL + PostGIS schema (Supabase-ready)
-- Mirrors the web app's localStorage model 1:1 so the same
-- pricing/dispatch JS logic can move server-side unchanged.
-- Run in Supabase SQL Editor after enabling PostGIS.
-- ============================================================
create extension if not exists postgis;
create extension if not exists pgcrypto;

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
  cliq_alias text not null default 'ALQUMANI',       -- BARQ's primary CliQ alias, as provided by the owner 2026-12-04 (BARQ's own alias — never the family association's alias, which is NOT used in BARQ)
  cliq_alias_alt text not null default 'ALQUMANI1',  -- BARQ's alternative CliQ alias, as provided by the owner 2026-12-04; either alias can receive manual transfers
  cliq_account_name text not null default '',        -- account name shown to the sender for manual CliQ transfers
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

-- ---------- Users & roles ----------
create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text unique not null,
  phone text unique not null,
  password_hash text, -- managed by Supabase Auth in production; never store plain passwords
  role text not null default 'user' check (role in ('admin','staff','user')),
  created_at timestamptz not null default now()
);

-- ---------- Geography ----------
create table if not exists centers (
  id text primary key,               -- slug e.g. 'mafraq'
  name text not null,
  active boolean not null default true,
  location geography(point)          -- PostGIS, optional until maps provider is connected
);
create table if not exists zones (
  id text primary key,
  center_id text not null references centers(id) on delete cascade,
  name text not null,
  type text not null check (type in ('base','subzone','outside')),
  surcharge numeric(10,2),           -- NULL = derive from distance_km tier (or settings default for the type); a non-NULL explicit override always wins
  distance_km numeric(6,2),          -- km from this zone's center; drives the distance tier (<=7 base +0, <=15 sub +1, <=30 outer +2, >30 custom quote). NULL = fall back to type defaults
  active boolean not null default true,
  location geography(point)
);
create index if not exists idx_zones_center on zones(center_id);

-- Per-route fare overrides (direction-insensitive at app level)
create table if not exists routes_pricing (
  id uuid primary key default gen_random_uuid(),
  from_center text not null references centers(id),
  to_center text not null references centers(id),
  fare numeric(10,2) not null,
  unique (from_center, to_center)
);

-- ---------- Driver profiles, vehicles, documents ----------
create table if not exists driver_profiles (
  user_id uuid primary key references users(id) on delete cascade,
  verification text not null default 'none' check (verification in ('none','pending','approved','rejected')),
  base_center_id text references centers(id),
  zones_served text[] not null default '{}',
  accepting boolean not null default false,
  rating numeric(3,2)
);
create table if not exists vehicles (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references driver_profiles(user_id) on delete cascade,
  make text not null, plate text not null, year int,
  capacity int not null check (capacity between 1 and 4)  -- hard max 4 in MVP policy
);
create table if not exists documents (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references driver_profiles(user_id) on delete cascade,
  kind text not null,                -- national_id | driver_license | vehicle_license
  number text, expiry_date date, file_url text,  -- file_url -> private cloud storage bucket
  verified boolean not null default false
);

-- ---------- Subscriptions ----------
create table if not exists subscriptions (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references driver_profiles(user_id) on delete cascade,
  start_date date not null, end_date date not null,
  price numeric(10,2) not null, founding boolean not null default false,
  status text not null default 'active' check (status in ('active','expired','cancelled')),
  created_at timestamptz not null default now()
);

-- ---------- Trips (driver-published) ----------
create table if not exists trips (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references driver_profiles(user_id),
  from_center text not null references centers(id),
  to_center text not null references centers(id),
  trip_at timestamptz not null,
  vehicle_capacity int not null check (vehicle_capacity between 1 and 4),
  booked_seats int not null default 0 check (booked_seats >= 0),
  available_seats int not null check (available_seats >= 0),
  status text not null default 'open' check (status in ('open','full','done','cancelled')),
  check (booked_seats + available_seats <= vehicle_capacity),  -- overbooking guard at DB level
  created_at timestamptz not null default now()
);

-- ---------- Bookings (passenger requests + trip seat bookings) ----------
create table if not exists bookings (
  id uuid primary key default gen_random_uuid(),
  passenger_id uuid not null references users(id),
  driver_id uuid references driver_profiles(user_id),
  trip_id uuid references trips(id),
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
    check (status in ('pending_dispatch','pending_quote','assigned','accepted','completed','cancelled','no_driver')),  -- 'pending_quote': an endpoint is >30 km (custom tier) — awaiting an admin-approved estimate quote; not dispatched yet
  payment_method text not null default 'cash' check (payment_method in ('cash','cliq')),
  payment_status text check (payment_status in ('pending_cliq_confirmation','confirmed')),  -- CliQ only: NULL for cash; manual CliQ transfer confirmed by admin, never auto-confirmed (no automatic CliQ API)
  price_snapshot jsonb,              -- frozen at confirmation; never recalculated. NULL while status='pending_quote' (no automatic total exists for >30 km); set from the admin-approved quote
  tried_driver_ids uuid[] not null default '{}',
  dispatch_score int,
  created_at timestamptz not null default now()
);
create index if not exists idx_bookings_driver on bookings(driver_id, status);
create index if not exists idx_bookings_passenger on bookings(passenger_id);

-- ---------- Parcels (أمانات) ----------
create table if not exists parcels (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid not null references users(id),
  driver_id uuid references driver_profiles(user_id),
  from_center text not null references centers(id),
  to_center text not null references centers(id),
  pickup_zone_id text references zones(id),
  delivery_zone_id text references zones(id),
  size text not null check (size in ('small','medium','large')),
  weight_kg numeric(6,2),
  description text not null,         -- screened against prohibited-items list before insert (app + trigger in prod)
  photo_url text,                    -- cloud storage; never store customer funds or card data
  recipient_name text not null, recipient_phone text not null,
  status text not null default 'pending' check (status in ('pending','picked_up','in_transit','delivered','cancelled')),
  proof_code text not null,
  pickup_proof jsonb, delivery_proof jsonb,   -- {code, at}
  price_snapshot jsonb not null,
  created_at timestamptz not null default now()
);

-- ---------- Money: commissions & payments (ledger only — platform holds NO customer wallet) ----------
create table if not exists commissions (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('passenger','parcel')),
  ref_id uuid not null,              -- booking or parcel id
  driver_id uuid not null references driver_profiles(user_id),
  amount numeric(10,2) not null,     -- 0.50 JOD default; separate from driver fare
  collection text not null,          -- snapshot of settings.commission_collection at the time
  created_at timestamptz not null default now()
);
create table if not exists payments (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('booking','parcel','subscription')),
  ref_id text not null,
  amount numeric(10,2) not null,
  method text not null check (method in ('cash','cliq')),
  status text not null check (status in ('paid_to_driver','received','pending_cliq_confirmation','confirmed')),  -- CliQ starts pending_cliq_confirmation and becomes confirmed only when admin verifies the manual transfer
  provider_ref text,                 -- manual CliQ transfer reference/note if any; there is NO automatic CliQ API integration
  confirmed_at timestamptz,          -- set when admin confirms a CliQ payment
  confirmed_by text,                 -- admin who confirmed the CliQ payment
  created_at timestamptz not null default now()
);

-- ---------- Complaints & audit ----------
create table if not exists complaints (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references users(id),
  text text not null,
  status text not null default 'open' check (status in ('open','resolved')),
  created_at timestamptz not null default now()
);
create table if not exists audit_log (
  id bigint generated always as identity primary key,
  actor_id uuid, actor_name text,
  action text not null,
  entity text, entity_id text, details jsonb,
  created_at timestamptz not null default now()
);

-- ---------- Seed centers ----------
insert into centers (id, name) values
 ('mafraq','المفرق'),('amman','عمّان'),('zarqa','الزرقاء'),('irbid','إربد'),
 ('ramtha','الرمثا'),('jerash','جرش'),('ajloun','عجلون')
on conflict (id) do nothing;

-- RLS note (production): enable row level security on all tables; policies:
-- admin = full, staff = read + operational writes (no settings), users = own rows only.
-- alter table bookings enable row level security; -- etc. (policies defined at go-live with Supabase Auth)
