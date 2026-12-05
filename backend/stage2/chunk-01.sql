-- ============================================================================
-- BARQ — Stage 2: reference data out of the app_state blob
-- ============================================================================
-- Run ONCE in the Supabase SQL Editor (project ugrpfxakunipipmkvhsd),
-- BEFORE publishing the v34 app build. The whole file is IDEMPOTENT:
-- every object is created with IF NOT EXISTS / CREATE OR REPLACE /
-- ADD COLUMN IF NOT EXISTS, every policy is dropped before it is created,
-- and every seed INSERT is ON CONFLICT DO NOTHING (geo / route_pricing) or
-- ON CONFLICT DO UPDATE from the snapshot (settings, §6) — running it twice
-- changes nothing the second time.
--
-- WHAT THIS STAGE DOES (audit §14, Stage 2; closes B4, B20):
--   1. public.geo_govs / geo_liwas / geo_areas / geo_localities — the
--      official administrative hierarchy (نظام التقسيمات الإدارية 2000)
--      from data/geo-hierarchy.json, seeded by data/gen-stage2-sql.js
--      (regenerate with: node data/gen-stage2-sql.js). A locality carries
--      distance_km (road distance from its BARQ reference centre; the
--      governorate centre, except لواء الرمثا localities which measure
--      from الرمثا), distance_estimated (true = the seeded تقديرية
--      estimate, false = an admin-set value), and seed_km (the original
--      estimate, kept so an admin reset can restore it). The live blob's
--      geoDistances overrides were absorbed into distance_km at seed time.
--   2. public.route_pricing — absorbs the blob's settings.routeOverrides
--      (route key from_center|to_center, override fare, set_by, set_at).
--      The table already exists live (backend/schema.sql, 42 default
--      5.00 pairs from seed.sql are NOT touched here); this stage only
--      adds the set_by / set_at columns and replaces its demo policy.
--      The snapshot's routeOverrides is EMPTY, so zero rows are seeded.
--   3. public.settings — the FULL settings row (id = 1), seeded VERBATIM
--      from the live blob snapshot (backups/app_state_snapshot_2026-12-05.json,
--      state rev 32). The table already exists live (schema.sql); this
--      stage only adds the three columns schema.sql never had
--      (welcome_points, points_per_trip, viability_min_seats).
--      Readable by admin + APPROVED drivers only (they need the platform
--      CliQ aliases to settle their dues); writable by admin only.
--   4. public.public_config — a VIEW over settings exposing everything
--      EXCEPT the CliQ columns (cliq_alias, cliq_alias_alt,
--      cliq_account_name). It is the ONLY settings source the app's
--      passenger/driver paths read (audit B4: the platform dues aliases
--      must never reach a passenger). The view runs as its OWNER
--      (security_invoker = false, PostgreSQL 15+) so the admin-only RLS
--      on settings does not block it — the view itself is the filter.
--   5. RLS per the audit matrix: geo tables + route_pricing readable by
--      any authenticated user, writable by admin only (via the Stage 1
--      public.is_admin() helper); settings readable by admin + approved
--      drivers (via public.is_driver(), defined here — it reads the same
--      Stage 1 profiles.role the admin helper reads) and writable by
--      admin only; public_config readable by authenticated. The anon role
--      is revoked everywhere here, and the schema.sql default-privilege
--      grant that auto-opened future tables to anon is revoked too.
--
-- WHAT THE APP READS AFTER CUTOVER (v34) — and what it must NOT read:
--   * Geography (centres, liwas, areas, localities, distance_km): the geo
--     tables, via authenticated REST. The blob's geo sections (the
--     bundled js/geo-data.js copy + state.geoDistances) are the offline
--     fallback ONLY when the tables cannot be reached.
--   * Route price overrides: route_pricing (direction-insensitive, as
--     before). The blob's settings.routeOverrides is read-ignored.
--   * Pricing / points / tiers / subscription knobs: the public_config
--     view. The blob's settings object is read-ignored.
--   * Platform CliQ aliases: the settings TABLE, readable by admin +
--     approved drivers only (the dues screen needs them; passengers must
--     never see them), loaded lazily and used ONLY on the driver dues
--     screen and the admin payments/settings screens. No passenger-facing
--     code path reads them.
--   * Everything else (trips, bookings, parcels, users, money) still
--     lives in the blob until Stages 3–5 — unchanged by this file.
--
-- ROLLBACK: previous app build (v33) + the Stage 0 snapshot
-- (backups/app_state_snapshot_2026-12-05.json). The v34 app never writes
-- the blob's geo/settings sections, so a v33 build pointed at the same
-- database keeps working from the blob values it already has. The tables
-- created here are inert until the v34 build reads them; dropping them
-- (drop table ... cascade) also fully reverts this stage.
--
-- WHAT THIS STAGE DELIBERATELY DOES NOT DO:
--   * No pricing-logic change: the tier math (pricing.js) is byte-identical;
--     only the SOURCE of the numbers moves (blob -> tables). Sweileh
--     10 km -> 6.00 JOD, Al-Jizah 32 km -> custom quote, Ramtha centre
--     pricing all come out identical (pinned by tests/v34-stage2-refdata.test.js).
--   * No new features (feature freeze is in force).
--   * The legacy zones table (15 rows, schema.sql) is NOT migrated here:
--     it is a separate, older geography model (audit B20) and is still
--     read by the app's zone fallback paths; it retires with the blob
--     in Stage 6. Do not delete it in this stage.
--   * No Auth / profiles changes (Stage 1 owns those).
--
-- PREREQUISITES (cutover order): backend/stage1-auth-rls.sql must already
-- have run live (public.is_admin() is defined there). PostgreSQL 15+ is
-- required for the view's security_invoker option (Supabase default).
-- After running, wait for PostgREST to pick up the new tables (a few
-- seconds; GET /rest/v1/geo_govs?limit=0 with the anon key must return
-- 200, and with the anon key a row read must return 401/403, not rows).
-- ============================================================================


-- ----------------------------------------------------------------------------
-- 1) Geography tables — official hierarchy, FK chain gov -> liwa -> area -> locality
-- ----------------------------------------------------------------------------
create table if not exists public.geo_govs (
  id          smallserial primary key,
  name        text not null unique,   -- e.g. 'محافظة العاصمة'
  center_id   text not null,          -- BARQ centre id: amman | zarqa | irbid | mafraq | jerash | ajloun
  center_name text not null,          -- e.g. 'عمّان'
  created_at  timestamptz not null default now()
);

create table if not exists public.geo_liwas (
  id     serial primary key,
  gov_id smallint not null references public.geo_govs (id) on delete cascade,
  name   text not null,               -- e.g. 'لواء الجامعة'
  unique (gov_id, name),
  created_at timestamptz not null default now()
);

create table if not exists public.geo_areas (
  id      serial primary key,
  liwa_id int not null references public.geo_liwas (id) on delete cascade,
  name    text not null,              -- e.g. 'منطقة صويلح'
  unique (liwa_id, name),
  created_at timestamptz not null default now()
);

create table if not exists public.geo_localities (
  id                 serial primary key,
  area_id            int not null references public.geo_areas (id) on delete cascade,
  name               text not null,   -- e.g. 'الجبيهة الغربية'
  distance_km        numeric(6,1) not null,  -- road distance from the reference centre
  distance_estimated boolean not null default true,  -- true = seeded تقديرية estimate; false = admin-set
  seed_km            numeric(6,1) not null,  -- the original seeded estimate (reset target)
  ref_centre_id      text not null,   -- centre the distance is measured from ('ramtha' for لواء الرمثا)
  ref_centre_name    text not null,   -- e.g. 'الرمثا'
  unique (area_id, name),
  created_at         timestamptz not null default now()
);

create index if not exists idx_geo_liwas_gov   on public.geo_liwas (gov_id);
create index if not exists idx_geo_areas_liwa  on public.geo_areas (liwa_id);
create index if not exists idx_geo_localities_area on public.geo_localities (area_id);


-- ----------------------------------------------------------------------------
-- 2) route_pricing — absorb the blob's settings.routeOverrides
-- ----------------------------------------------------------------------------
-- The table already exists live (backend/schema.sql: same columns, unique
-- pair, FKs to centers(id)). Only the audit columns are new here.
create table if not exists public.route_pricing (
  id          uuid primary key default gen_random_uuid(),
  from_center text not null references public.centers(id) on delete cascade,
  to_center   text not null references public.centers(id) on delete cascade,
  base_fare   numeric(10,2) not null default 5.00 check (base_fare >= 0),
  check (from_center <> to_center),
  unique (from_center, to_center),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

alter table public.route_pricing add column if not exists set_by text;      -- who set the override (admin name, or the blob-snapshot marker at seed)
alter table public.route_pricing add column if not exists set_at timestamptz; -- when it was set

create index if not exists idx_route_pricing_pair on public.route_pricing (from_center, to_center);

-- Refresh updated_at on UPDATE (schema.sql's set_updated_at() helper).
drop trigger if exists trg_route_pricing_updated on public.route_pricing;
create trigger trg_route_pricing_updated before update on public.route_pricing
  for each row execute function public.set_updated_at();


-- ----------------------------------------------------------------------------
-- 3) settings — full row (id = 1), incl. the CliQ columns; admin-only
-- ----------------------------------------------------------------------------
-- The table already exists live (backend/schema.sql). The three loyalty /
-- viability columns were never in schema.sql — they are added here so the
-- table can hold the blob's FULL settings object.
create table if not exists public.settings (
  id                       int primary key default 1 check (id = 1),
  base_fare                numeric(10,2) not null default 5.00,
  subzone_surcharge        numeric(10,2) not null default 1.00,
  outside_surcharge        numeric(10,2) not null default 2.00,
  geo_mode                 text not null default 'per_pickup_only'
                           check (geo_mode in ('per_pickup_only','per_endpoint','once_per_trip')),
  commission_per_passenger numeric(10,2) not null default 0.50,
  commission_per_parcel    numeric(10,2) not null default 0.50,
  commission_collection    text not null default 'subscription_deduction'
                           check (commission_collection in ('subscription_deduction','cash_settlement','per_trip')),
  subscription_price       numeric(10,2) not null default 10.00,
  cliq_alias               text not null default 'ALQUMANI',
  cliq_alias_alt           text not null default 'ALQUMANI1',
  cliq_account_name        text not null default '',
  parcel_size_factors      jsonb not null default '{"small":1,"medium":1.5,"large":2.25}',
  distance_tiers           jsonb not null default '{"baseMaxKm":7,"subMaxKm":15,"outerMaxKm":30,"baseSurcharge":0,"subSurcharge":1,"outerSurcharge":2}',
  welcome_points           int not null default 10,
  points_per_trip          int not null default 1,
  viability_min_seats      int not null default 2,
  updated_at               timestamptz not null default now()
);

alter table public.settings add column if not exists welcome_points      int not null default 10;
alter table public.settings add column if not exists points_per_trip     int not null default 1;
alter table public.settings add column if not exists viability_min_seats int not null default 2;

drop trigger if exists trg_settings_updated on public.settings;
create trigger trg_settings_updated before update on public.settings
  for each row execute function public.set_updated_at();


-- ----------------------------------------------------------------------------
-- 4) public_config — the public view of settings, WITHOUT the CliQ columns
-- ----------------------------------------------------------------------------
-- Runs as its OWNER (security_invoker = false, PostgreSQL 15+): the
-- admin-only RLS on settings ( §5) does not block this view, because the
-- view itself is the filter — it simply never selects a CliQ column.
-- Any future CliQ-like column added to settings is private BY DEFAULT:
-- it only becomes public if it is added to this select list explicitly.
create or replace view public.public_config
  with (security_invoker = false) as
select id, base_fare, subzone_surcharge, outside_surcharge, geo_mode,
       commission_per_passenger, commission_per_parcel, commission_collection,
       subscription_price, welcome_points, points_per_trip, viability_min_seats,
       parcel_size_factors, distance_tiers, updated_at
  from public.settings;


-- ----------------------------------------------------------------------------
-- 5) RLS + grants (audit matrix)
-- ----------------------------------------------------------------------------
alter table public.geo_govs enable row level security;
alter table public.geo_liwas enable row level security;
alter table public.geo_areas enable row level security;
alter table public.geo_localities enable row level security;
alter table public.route_pricing enable row level security;
alter table public.settings enable row level security;

-- The schema.sql demo policies (anon + authenticated, using(true)) must go
-- first on the two tables that already exist live.
drop policy if exists demo_anon_all on public.route_pricing;
drop policy if exists demo_anon_all on public.settings;

-- No anonymous access to any Stage 2 object, and no default-privilege grant
-- that would auto-open future tables to anon (schema.sql granted CRUD on
-- ALL tables + default privileges to anon — revoked here for these tables
-- and for future tables created by the SQL-editor role).
revoke all on table public.geo_govs, public.geo_liwas, public.geo_areas,
  public.geo_localities, public.route_pricing, public.settings from anon;
revoke all on table public.geo_govs, public.geo_liwas, public.geo_areas,
  public.geo_localities, public.route_pricing, public.settings from authenticated;
revoke all on sequence public.geo_govs_id_seq, public.geo_liwas_id_seq,
  public.geo_areas_id_seq, public.geo_localities_id_seq from anon, authenticated;
alter default privileges in schema public
  revoke select, insert, update, delete on tables from anon;
revoke all on public.public_config from anon;

grant usage on schema public to authenticated;
grant select, insert, update, delete on table public.geo_govs, public.geo_liwas,
  public.geo_areas, public.geo_localities, public.route_pricing to authenticated;
grant select, insert, update, delete on table public.settings to authenticated;
grant usage, select on sequence public.geo_govs_id_seq, public.geo_liwas_id_seq,
  public.geo_areas_id_seq, public.geo_localities_id_seq to authenticated;
grant select on public.public_config to authenticated;

-- Geo tables: readable by any signed-in user; writable by admin only.
drop policy if exists geo_govs_read on public.geo_govs;
create policy geo_govs_read on public.geo_govs for select to authenticated using (true);
drop policy if exists geo_govs_write_admin on public.geo_govs;
create policy geo_govs_write_admin on public.geo_govs for insert to authenticated with check (public.is_admin());
drop policy if exists geo_govs_update_admin on public.geo_govs;
create policy geo_govs_update_admin on public.geo_govs for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists geo_govs_delete_admin on public.geo_govs;
create policy geo_govs_delete_admin on public.geo_govs for delete to authenticated using (public.is_admin());

drop policy if exists geo_liwas_read on public.geo_liwas;
create policy geo_liwas_read on public.geo_liwas for select to authenticated using (true);
drop policy if exists geo_liwas_write_admin on public.geo_liwas;
create policy geo_liwas_write_admin on public.geo_liwas for insert to authenticated with check (public.is_admin());
drop policy if exists geo_liwas_update_admin on public.geo_liwas;
create policy geo_liwas_update_admin on public.geo_liwas for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists geo_liwas_delete_admin on public.geo_liwas;
create policy geo_liwas_delete_admin on public.geo_liwas for delete to authenticated using (public.is_admin());

drop policy if exists geo_areas_read on public.geo_areas;
create policy geo_areas_read on public.geo_areas for select to authenticated using (true);
drop policy if exists geo_areas_write_admin on public.geo_areas;
create policy geo_areas_write_admin on public.geo_areas for insert to authenticated with check (public.is_admin());
drop policy if exists geo_areas_update_admin on public.geo_areas;
create policy geo_areas_update_admin on public.geo_areas for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists geo_areas_delete_admin on public.geo_areas;
create policy geo_areas_delete_admin on public.geo_areas for delete to authenticated using (public.is_admin());

drop policy if exists geo_localities_read on public.geo_localities;
create policy geo_localities_read on public.geo_localities for select to authenticated using (true);
drop policy if exists geo_localities_write_admin on public.geo_localities;
create policy geo_localities_write_admin on public.geo_localities for insert to authenticated with check (public.is_admin());
drop policy if exists geo_localities_update_admin on public.geo_localities;
create policy geo_localities_update_admin on public.geo_localities for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists geo_localities_delete_admin on public.geo_localities;
create policy geo_localities_delete_admin on public.geo_localities for delete to authenticated using (public.is_admin());

-- route_pricing: readable by any signed-in user; writable by admin only.
drop policy if exists route_pricing_read on public.route_pricing;
create policy route_pricing_read on public.route_pricing for select to authenticated using (true);
drop policy if exists route_pricing_write_admin on public.route_pricing;
create policy route_pricing_write_admin on public.route_pricing for insert to authenticated with check (public.is_admin());
drop policy if exists route_pricing_update_admin on public.route_pricing;
create policy route_pricing_update_admin on public.route_pricing for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists route_pricing_delete_admin on public.route_pricing;
create policy route_pricing_delete_admin on public.route_pricing for delete to authenticated using (public.is_admin());

-- settings: readable by admin + approved drivers (the dues screen needs
-- the platform CliQ aliases); writable by admin only. (The public_config
-- view is the only non-admin/driver way to see any of these values, and
-- it excludes CliQ.)
-- is_driver(): the approved-driver counterpart of Stage 1's is_admin() —
-- same shape (SECURITY DEFINER, reads profiles.role) so the policy below
-- can consult profiles without recursing into RLS. In Stage 1's mapping,
-- approved drivers carry profiles.role = 'driver'; pending applicants are
-- 'passenger' until an admin approves them (Stage 3 keeps the two in sync).
create or replace function public.is_driver()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'driver'
  );
$$;

drop policy if exists settings_read_admin_driver on public.settings;
create policy settings_read_admin_driver on public.settings for select to authenticated
  using (public.is_admin() or public.is_driver());
drop policy if exists settings_write_admin on public.settings;
create policy settings_write_admin on public.settings for insert to authenticated
  with check (public.is_admin());
drop policy if exists settings_update_admin on public.settings;
create policy settings_update_admin on public.settings for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists settings_delete_admin on public.settings;
create policy settings_delete_admin on public.settings for delete to authenticated
  using (public.is_admin());


-- ----------------------------------------------------------------------------
-- 6) Seeds — GENERATED by data/gen-stage2-sql.js (do not hand-edit below the markers)
-- ----------------------------------------------------------------------------

-- >>> GENERATED: GEO SEED >>>
-- 6 governorates / 28 liwas / 65 areas / 702 localities
-- (verified against data/geo-hierarchy.json + js/geo-data.js flat[]).
-- Blob geoDistances overrides applied: 0 (snapshot 2026-12-05T09:18:09.27054+00:00).
-- ON CONFLICT DO NOTHING: re-running never clobbers an admin's later table edit.

insert into public.geo_govs (name, center_id, center_name) values
  ('محافظة العاصمة', 'amman', 'عمّان'),
  ('محافظة الزرقاء', 'zarqa', 'الزرقاء'),
  ('محافظة إربد', 'irbid', 'إربد'),
  ('محافظة المفرق', 'mafraq', 'المفرق'),
  ('محافظة جرش', 'jerash', 'جرش'),
  ('محافظة عجلون', 'ajloun', 'عجلون')
on conflict (name) do nothing;

insert into public.geo_liwas (gov_id, name) values
  ((select id from public.geo_govs where name = 'محافظة العاصمة'), 'لواء قصبة عمان'),
  ((select id from public.geo_govs where name = 'محافظة العاصمة'), 'لواء ماركا'),
  ((select id from public.geo_govs where name = 'محافظة العاصمة'), 'لواء القويسمة'),
  ((select id from public.geo_govs where name = 'محافظة العاصمة'), 'لواء الجامعة'),
  ((select id from public.geo_govs where name = 'محافظة العاصمة'), 'لواء وادي السير'),
  ((select id from public.geo_govs where name = 'محافظة العاصمة'), 'لواء سحاب'),
  ((select id from public.geo_govs where name = 'محافظة العاصمة'), 'لواء الجيزة'),
  ((select id from public.geo_govs where name = 'محافظة العاصمة'), 'لواء الموقر'),
  ((select id from public.geo_govs where name = 'محافظة العاصمة'), 'لواء ناعور'),
  ((select id from public.geo_govs where name = 'محافظة الزرقاء'), 'لواء قصبة الزرقاء'),
  ((select id from public.geo_govs where name = 'محافظة الزرقاء'), 'لواء الرصيفة'),
  ((select id from public.geo_govs where name = 'محافظة الزرقاء'), 'لواء الهاشمية'),
  ((select id from public.geo_govs where name = 'محافظة إربد'), 'لواء قصبة إربد'),
  ((select id from public.geo_govs where name = 'محافظة إربد'), 'لواء الرمثا'),
  ((select id from public.geo_govs where name = 'محافظة إربد'), 'لواء الكورة'),
  ((select id from public.geo_govs where name = 'محافظة إربد'), 'لواء بني كنانة'),
  ((select id from public.geo_govs where name = 'محافظة إربد'), 'لواء الأغوار الشمالية'),
  ((select id from public.geo_govs where name = 'محافظة إربد'), 'لواء بني عبيد'),
  ((select id from public.geo_govs where name = 'محافظة إربد'), 'لواء المزار الشمالي'),
  ((select id from public.geo_govs where name = 'محافظة إربد'), 'لواء الطيبة'),
  ((select id from public.geo_govs where name = 'محافظة إربد'), 'لواء الوسطية'),
  ((select id from public.geo_govs where name = 'محافظة المفرق'), 'لواء قصبة المفرق'),
  ((select id from public.geo_govs where name = 'محافظة المفرق'), 'لواء البادية الشمالية'),
  ((select id from public.geo_govs where name = 'محافظة المفرق'), 'لواء البادية الشمالية الغربية'),
  ((select id from public.geo_govs where name = 'محافظة المفرق'), 'لواء الرويشد'),
  ((select id from public.geo_govs where name = 'محافظة جرش'), 'لواء قصبة جرش'),
  ((select id from public.geo_govs where name = 'محافظة عجلون'), 'لواء قصبة عجلون'),
  ((select id from public.geo_govs where name = 'محافظة عجلون'), 'لواء كفرنجة')
on conflict (gov_id, name) do nothing;
