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

insert into public.geo_areas (liwa_id, name) values
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء قصبة عمان'), 'منطقة العبدلي'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء قصبة عمان'), 'منطقة رأس العين'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء قصبة عمان'), 'منطقة المدينة'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء قصبة عمان'), 'منطقة زهران'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء قصبة عمان'), 'منطقة اليرموك'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء قصبة عمان'), 'منطقة بدر'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ماركا'), 'منطقة ماركا'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ماركا'), 'منطقة النصر'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ماركا'), 'منطقة طارق'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ماركا'), 'منطقة بسمان'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء القويسمة'), 'منطقة القويسمة والجويدة وأبو علندا والرجيب'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء القويسمة'), 'منطقة خريبة السوق وجاوا واليادودة'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء القويسمة'), 'منطقة أم قصير والمقابلين'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجامعة'), 'منطقة الجبيهة'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجامعة'), 'منطقة صويلح'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجامعة'), 'منطقة تلاع العلي وخلدا وأم السماق'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجامعة'), 'منطقة أبو نصير'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجامعة'), 'منطقة شفا بدران'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء وادي السير'), 'منطقة وادي السير'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء وادي السير'), 'منطقة بدر الجديدة'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء وادي السير'), 'منطقة مرج الحمام'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء سحاب'), 'منطقة سحاب'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة'), 'منطقة الجيزة'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة'), 'قضاء أم الرصاص'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الموقر'), 'منطقة الموقر'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الموقر'), 'قضاء رجم الشامي'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور'), 'منطقة ناعور'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور'), 'قضاء أم البساتين'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور'), 'قضاء حسبان'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء'), 'منطقة الزرقاء'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء'), 'قضاء بيرين'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء'), 'قضاء الظليل'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء'), 'قضاء الأزرق'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء الرصيفة'), 'منطقة الرصيفة'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء الهاشمية'), 'منطقة الهاشمية'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء قصبة إربد'), 'منطقة إربد'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الرمثا'), 'منطقة الرمثا'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الكورة'), 'منطقة دير أبي سعيد'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة'), 'منطقة سما الروسان'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية'), 'منطقة الشونة الشمالية'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني عبيد'), 'منطقة الحصن'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء المزار الشمالي'), 'منطقة المزار الشمالي'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الطيبة'), 'منطقة الطيبة'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الوسطية'), 'منطقة كفر أسد'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق'), 'منطقة المفرق'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق'), 'قضاء بلعما'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق'), 'قضاء إرحاب'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق'), 'قضاء المنشية'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية'), 'منطقة الصفاوي'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية'), 'قضاء صبحا'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية'), 'قضاء أم الجمال'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية'), 'قضاء دير الكهف'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية'), 'قضاء أم القطين'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية'), 'منطقة الزعتري'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية'), 'قضاء سما السرحان'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية'), 'قضاء حوشا'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية'), 'قضاء الخالدية'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء الرويشد'), 'منطقة الرويشد'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش'), 'منطقة جرش'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش'), 'قضاء المصطبة'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش'), 'قضاء برما'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون'), 'منطقة عجلون'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون'), 'قضاء صخرة'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون'), 'قضاء عرجان'),
  ((select l.id from public.geo_liwas l join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء كفرنجة'), 'منطقة كفرنجة')
on conflict (liwa_id, name) do nothing;

insert into public.geo_localities (area_id, name, distance_km, distance_estimated, seed_km, ref_centre_id, ref_centre_name) values
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء قصبة عمان' and a.name = 'منطقة العبدلي'), 'العبدلي', 1, true, 1, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء قصبة عمان' and a.name = 'منطقة رأس العين'), 'رأس العين', 2, true, 2, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء قصبة عمان' and a.name = 'منطقة المدينة'), 'المدينة', 1, true, 1, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء قصبة عمان' and a.name = 'منطقة زهران'), 'زهران', 3, true, 3, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء قصبة عمان' and a.name = 'منطقة اليرموك'), 'اليرموك', 4, true, 4, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء قصبة عمان' and a.name = 'منطقة بدر'), 'بدر', 5, true, 5, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ماركا' and a.name = 'منطقة ماركا'), 'ماركا', 8, true, 8, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ماركا' and a.name = 'منطقة النصر'), 'النصر', 7, true, 7, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ماركا' and a.name = 'منطقة طارق'), 'طارق', 10, true, 10, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ماركا' and a.name = 'منطقة بسمان'), 'بسمان', 9, true, 9, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء القويسمة' and a.name = 'منطقة القويسمة والجويدة وأبو علندا والرجيب'), 'القويسمة', 10, true, 10, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء القويسمة' and a.name = 'منطقة القويسمة والجويدة وأبو علندا والرجيب'), 'الجويدة', 10, true, 10, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء القويسمة' and a.name = 'منطقة القويسمة والجويدة وأبو علندا والرجيب'), 'أبو علندا', 10, true, 10, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء القويسمة' and a.name = 'منطقة القويسمة والجويدة وأبو علندا والرجيب'), 'الرجيب', 10, true, 10, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء القويسمة' and a.name = 'منطقة خريبة السوق وجاوا واليادودة'), 'خريبة السوق', 13, true, 13, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء القويسمة' and a.name = 'منطقة خريبة السوق وجاوا واليادودة'), 'جاوا', 13, true, 13, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء القويسمة' and a.name = 'منطقة خريبة السوق وجاوا واليادودة'), 'اليادودة', 13, true, 13, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء القويسمة' and a.name = 'منطقة أم قصير والمقابلين'), 'أم قصير', 9, true, 9, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء القويسمة' and a.name = 'منطقة أم قصير والمقابلين'), 'المقابلين', 9, true, 9, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجامعة' and a.name = 'منطقة الجبيهة'), 'الجبيهة', 9, true, 9, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجامعة' and a.name = 'منطقة صويلح'), 'صويلح', 10, true, 10, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجامعة' and a.name = 'منطقة صويلح'), 'الجبيهة الغربية', 10, true, 10, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجامعة' and a.name = 'منطقة صويلح'), 'الكمالية', 10, true, 10, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجامعة' and a.name = 'منطقة تلاع العلي وخلدا وأم السماق'), 'تلاع العلي', 7, true, 7, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجامعة' and a.name = 'منطقة تلاع العلي وخلدا وأم السماق'), 'خلدا', 7, true, 7, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجامعة' and a.name = 'منطقة تلاع العلي وخلدا وأم السماق'), 'أم السماق', 7, true, 7, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجامعة' and a.name = 'منطقة أبو نصير'), 'أبو نصير', 12, true, 12, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجامعة' and a.name = 'منطقة شفا بدران'), 'شفا بدران', 13, true, 13, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء وادي السير' and a.name = 'منطقة وادي السير'), 'وادي السير', 9, true, 9, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء وادي السير' and a.name = 'منطقة بدر الجديدة'), 'بدر الجديدة', 12, true, 12, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء وادي السير' and a.name = 'منطقة مرج الحمام'), 'مرج الحمام', 13, true, 13, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء وادي السير' and a.name = 'منطقة مرج الحمام'), 'البصة', 13, true, 13, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء وادي السير' and a.name = 'منطقة مرج الحمام'), 'عراق الأمير', 13, true, 13, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء وادي السير' and a.name = 'منطقة مرج الحمام'), 'أبو السوس', 13, true, 13, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء وادي السير' and a.name = 'منطقة مرج الحمام'), 'البحاث', 13, true, 13, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء وادي السير' and a.name = 'منطقة مرج الحمام'), 'الألمانية', 13, true, 13, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء وادي السير' and a.name = 'منطقة مرج الحمام'), 'القصبات', 13, true, 13, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء وادي السير' and a.name = 'منطقة مرج الحمام'), 'الرجاحة', 13, true, 13, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء وادي السير' and a.name = 'منطقة مرج الحمام'), 'الثغرة', 13, true, 13, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء وادي السير' and a.name = 'منطقة مرج الحمام'), 'الحامدية', 13, true, 13, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء وادي السير' and a.name = 'منطقة مرج الحمام'), 'وادي الشتاء', 13, true, 13, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء وادي السير' and a.name = 'منطقة مرج الحمام'), 'الطبقة', 13, true, 13, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء وادي السير' and a.name = 'منطقة مرج الحمام'), 'الدبة', 13, true, 13, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء وادي السير' and a.name = 'منطقة مرج الحمام'), 'أم نجاصة', 13, true, 13, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء سحاب' and a.name = 'منطقة سحاب'), 'سحاب', 15, true, 15, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء سحاب' and a.name = 'منطقة سحاب'), 'العبدلية', 15, true, 15, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء سحاب' and a.name = 'منطقة سحاب'), 'زملة العليا', 15, true, 15, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء سحاب' and a.name = 'منطقة سحاب'), 'الخشافية الشمالية', 15, true, 15, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء سحاب' and a.name = 'منطقة سحاب'), 'الخشافية الجنوبية', 15, true, 15, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء سحاب' and a.name = 'منطقة سحاب'), 'المناخر', 15, true, 15, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء سحاب' and a.name = 'منطقة سحاب'), 'قعفور', 15, true, 15, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'الجيزة', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'أم العمد', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'نتل', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'اللبن', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'القسطل', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'منجا', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'أم الوليد', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'حوارة', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'أرينبة الغربية', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'العامرية', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'جلول', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'الطنيب', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'المنارة', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'الخضراء', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'الزيتونة', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'أرينبة الشرقية', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'الزعفران', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'صوفة', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'زويزيا', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'أم قصير', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'ضبعة', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'زينب', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'الدليلة', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'أم رمانة', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'الهربج', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'القنيطرة', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'العرين', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'الناصرية', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'ضبيعة', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'الزميلة', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'المبروكة', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'الشهباء', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'الخالدية', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'الخريم', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'المشتى', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'الغبية', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'منشية الجيزة', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'السيفية', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'الباسلية', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'الراشدية', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'الثمد', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'منطقة الجيزة'), 'الصلاحية', 32, true, 32, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'قضاء أم الرصاص'), 'أم الرصاص', 45, true, 45, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'قضاء أم الرصاص'), 'الرامة', 45, true, 45, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'قضاء أم الرصاص'), 'الرميل', 45, true, 45, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'قضاء أم الرصاص'), 'طور الحشاش', 45, true, 45, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'قضاء أم الرصاص'), 'سالية', 45, true, 45, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'قضاء أم الرصاص'), 'سواقه', 45, true, 45, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'قضاء أم الرصاص'), 'الدامخي', 45, true, 45, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'قضاء أم الرصاص'), 'الياهون', 45, true, 45, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'قضاء أم الرصاص'), 'عليان', 45, true, 45, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'قضاء أم الرصاص'), 'رجم عقاب', 45, true, 45, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'قضاء أم الرصاص'), 'جميل', 45, true, 45, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'قضاء أم الرصاص'), 'الثريا', 45, true, 45, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'قضاء أم الرصاص'), 'المشيرفة', 45, true, 45, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'قضاء أم الرصاص'), 'رجم فهيد', 45, true, 45, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'قضاء أم الرصاص'), 'أبو الحصانيا', 45, true, 45, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'قضاء أم الرصاص'), 'أبو حليليفة', 45, true, 45, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'قضاء أم الرصاص'), 'الندوة', 45, true, 45, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'قضاء أم الرصاص'), 'المصيطبة', 45, true, 45, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'قضاء أم الرصاص'), 'النهضة', 45, true, 45, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الجيزة' and a.name = 'قضاء أم الرصاص'), 'الفيصلية', 45, true, 45, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الموقر' and a.name = 'منطقة الموقر'), 'الموقر', 24, true, 24, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الموقر' and a.name = 'منطقة الموقر'), 'النقيرة', 24, true, 24, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الموقر' and a.name = 'منطقة الموقر'), 'الفيصلية', 24, true, 24, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الموقر' and a.name = 'منطقة الموقر'), 'مغاير مهنا', 24, true, 24, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الموقر' and a.name = 'منطقة الموقر'), 'الذهيبة الشرقية', 24, true, 24, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الموقر' and a.name = 'منطقة الموقر'), 'المشاش', 24, true, 24, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الموقر' and a.name = 'منطقة الموقر'), 'المنشية', 24, true, 24, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الموقر' and a.name = 'منطقة الموقر'), 'أم بطمة', 24, true, 24, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الموقر' and a.name = 'منطقة الموقر'), 'الحاتمية', 24, true, 24, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الموقر' and a.name = 'منطقة الموقر'), 'غزالة', 24, true, 24, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الموقر' and a.name = 'منطقة الموقر'), 'السومرية', 24, true, 24, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الموقر' and a.name = 'منطقة الموقر'), 'روضة الحسين', 24, true, 24, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الموقر' and a.name = 'منطقة الموقر'), 'الحنيفية', 24, true, 24, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الموقر' and a.name = 'منطقة الموقر'), 'الفالج', 24, true, 24, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الموقر' and a.name = 'منطقة الموقر'), 'الزميلات', 24, true, 24, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الموقر' and a.name = 'منطقة الموقر'), 'المطبة', 24, true, 24, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الموقر' and a.name = 'قضاء رجم الشامي'), 'رجم الشامي الغربي', 33, true, 33, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الموقر' and a.name = 'قضاء رجم الشامي'), 'سالم', 33, true, 33, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الموقر' and a.name = 'قضاء رجم الشامي'), 'الهاشمية', 33, true, 33, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الموقر' and a.name = 'قضاء رجم الشامي'), 'رجم الشامي الشرقي', 33, true, 33, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الموقر' and a.name = 'قضاء رجم الشامي'), 'الذهيبة الغربية', 33, true, 33, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الموقر' and a.name = 'قضاء رجم الشامي'), 'الباسلية', 33, true, 33, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الموقر' and a.name = 'قضاء رجم الشامي'), 'الكتيفة', 33, true, 33, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الموقر' and a.name = 'قضاء رجم الشامي'), 'اللسين', 33, true, 33, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الموقر' and a.name = 'قضاء رجم الشامي'), 'الماجدية', 33, true, 33, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء الموقر' and a.name = 'قضاء رجم الشامي'), 'الرابية', 33, true, 33, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور' and a.name = 'منطقة ناعور'), 'ناعور', 18, true, 18, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور' and a.name = 'منطقة ناعور'), 'العدسية', 18, true, 18, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور' and a.name = 'منطقة ناعور'), 'المنشية', 18, true, 18, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور' and a.name = 'منطقة ناعور'), 'أم القطين', 18, true, 18, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور' and a.name = 'منطقة ناعور'), 'قرية تركي', 18, true, 18, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور' and a.name = 'منطقة ناعور'), 'أدبيان', 18, true, 18, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور' and a.name = 'منطقة ناعور'), 'المنصورة', 18, true, 18, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور' and a.name = 'منطقة ناعور'), 'البنيات', 18, true, 18, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور' and a.name = 'منطقة ناعور'), 'أم السماق', 18, true, 18, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور' and a.name = 'منطقة ناعور'), 'بصة ناعور', 18, true, 18, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور' and a.name = 'منطقة ناعور'), 'سيل حسبان', 18, true, 18, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور' and a.name = 'منطقة ناعور'), 'العامرية', 18, true, 18, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور' and a.name = 'منطقة ناعور'), 'العالية', 18, true, 18, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور' and a.name = 'منطقة ناعور'), 'بلعاس', 18, true, 18, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور' and a.name = 'منطقة ناعور'), 'زبود', 18, true, 18, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور' and a.name = 'منطقة ناعور'), 'أبو نقلة', 18, true, 18, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور' and a.name = 'قضاء أم البساتين'), 'أم البساتين', 20, true, 20, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور' and a.name = 'قضاء أم البساتين'), 'السامك', 20, true, 20, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور' and a.name = 'قضاء أم البساتين'), 'أم العساكر', 20, true, 20, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور' and a.name = 'قضاء أم البساتين'), 'أم الكندم', 20, true, 20, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور' and a.name = 'قضاء أم البساتين'), 'أم البرك', 20, true, 20, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور' and a.name = 'قضاء أم البساتين'), 'ماسوح', 20, true, 20, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور' and a.name = 'قضاء حسبان'), 'حسبان', 24, true, 24, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور' and a.name = 'قضاء حسبان'), 'المشقر', 24, true, 24, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور' and a.name = 'قضاء حسبان'), 'الروضة', 24, true, 24, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة العاصمة' and l.name = 'لواء ناعور' and a.name = 'قضاء حسبان'), 'العال', 24, true, 24, 'amman', 'عمّان'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'منطقة الزرقاء'), 'الزرقاء', 2, true, 2, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'منطقة الزرقاء'), 'جريبا', 2, true, 2, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'منطقة الزرقاء'), 'نصار', 2, true, 2, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'منطقة الزرقاء'), 'الطافح', 2, true, 2, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'منطقة الزرقاء'), 'الركبان', 2, true, 2, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء بيرين'), 'بيرين', 16, true, 16, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء بيرين'), 'أم رمانة', 16, true, 16, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء بيرين'), 'الكمشة', 16, true, 16, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء بيرين'), 'العالوك', 16, true, 16, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء بيرين'), 'صروت', 16, true, 16, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء بيرين'), 'مرحب', 16, true, 16, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء بيرين'), 'الميدان', 16, true, 16, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء بيرين'), 'الزهراء', 16, true, 16, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء بيرين'), 'رجم الشوك', 16, true, 16, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء بيرين'), 'الناصرية', 16, true, 16, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء بيرين'), 'المكمان', 16, true, 16, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء بيرين'), 'المسرة الشرقية', 16, true, 16, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء بيرين'), 'المسرة الغربية', 16, true, 16, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء بيرين'), 'الماخذات', 16, true, 16, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء بيرين'), 'الخلة', 16, true, 16, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء بيرين'), 'مقام عيسى', 16, true, 16, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء بيرين'), 'عين صابر', 16, true, 16, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء بيرين'), 'البيرة', 16, true, 16, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء بيرين'), 'الرياض', 16, true, 16, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء بيرين'), 'السحارة', 16, true, 16, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء الظليل'), 'الظليل', 12, true, 12, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء الظليل'), 'قصر الحلابات الشرقي', 12, true, 12, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء الظليل'), 'قصر الحلابات الغربي', 12, true, 12, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء الظليل'), 'الدهيثم', 12, true, 12, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء الظليل'), 'سايح ذياب', 12, true, 12, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء الظليل'), 'الناصرية (المشاقبة)', 12, true, 12, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء الأزرق'), 'الأزرق الشمالي', 80, true, 80, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء الأزرق'), 'الأزرق الجنوبي', 80, true, 80, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء الأزرق'), 'العمري', 80, true, 80, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء الأزرق'), 'عين البيضا', 80, true, 80, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء الأزرق'), 'المزارع', 80, true, 80, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء الأزرق'), 'أم المسايل', 80, true, 80, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء الأزرق'), 'الدغيلة', 80, true, 80, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء الأزرق'), 'إسكان القاعدة', 80, true, 80, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء الأزرق'), 'حي حمزة', 80, true, 80, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء قصبة الزرقاء' and a.name = 'قضاء الأزرق'), 'حي التطوير الحضري', 80, true, 80, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء الرصيفة' and a.name = 'منطقة الرصيفة'), 'الرصيفة', 8, true, 8, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء الرصيفة' and a.name = 'منطقة الرصيفة'), 'أبو صياح', 8, true, 8, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء الهاشمية' and a.name = 'منطقة الهاشمية'), 'الهاشمية', 10, true, 10, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء الهاشمية' and a.name = 'منطقة الهاشمية'), 'السخنة', 10, true, 10, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء الهاشمية' and a.name = 'منطقة الهاشمية'), 'أبو الزيغان', 10, true, 10, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء الهاشمية' and a.name = 'منطقة الهاشمية'), 'دوقرة', 10, true, 10, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء الهاشمية' and a.name = 'منطقة الهاشمية'), 'عين النمرة', 10, true, 10, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء الهاشمية' and a.name = 'منطقة الهاشمية'), 'غريسا', 10, true, 10, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء الهاشمية' and a.name = 'منطقة الهاشمية'), 'أم صليح', 10, true, 10, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء الهاشمية' and a.name = 'منطقة الهاشمية'), 'القنية', 10, true, 10, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء الهاشمية' and a.name = 'منطقة الهاشمية'), 'ضبعان', 10, true, 10, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء الهاشمية' and a.name = 'منطقة الهاشمية'), 'طواحين العدوان', 10, true, 10, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء الهاشمية' and a.name = 'منطقة الهاشمية'), 'السمراء', 10, true, 10, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء الهاشمية' and a.name = 'منطقة الهاشمية'), 'الحصب', 10, true, 10, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء الهاشمية' and a.name = 'منطقة الهاشمية'), 'حي المصفاة', 10, true, 10, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة الزرقاء' and l.name = 'لواء الهاشمية' and a.name = 'منطقة الهاشمية'), 'الرحيل', 10, true, 10, 'zarqa', 'الزرقاء'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء قصبة إربد' and a.name = 'منطقة إربد'), 'إربد', 2, true, 2, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء قصبة إربد' and a.name = 'منطقة إربد'), 'حوارة', 2, true, 2, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء قصبة إربد' and a.name = 'منطقة إربد'), 'كفر يوبا', 2, true, 2, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء قصبة إربد' and a.name = 'منطقة إربد'), 'بيت راس', 2, true, 2, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء قصبة إربد' and a.name = 'منطقة إربد'), 'بشرى', 2, true, 2, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء قصبة إربد' and a.name = 'منطقة إربد'), 'المغير', 2, true, 2, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء قصبة إربد' and a.name = 'منطقة إربد'), 'علعال', 2, true, 2, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء قصبة إربد' and a.name = 'منطقة إربد'), 'سال', 2, true, 2, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء قصبة إربد' and a.name = 'منطقة إربد'), 'حكما', 2, true, 2, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء قصبة إربد' and a.name = 'منطقة إربد'), 'سوم', 2, true, 2, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء قصبة إربد' and a.name = 'منطقة إربد'), 'زحر', 2, true, 2, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء قصبة إربد' and a.name = 'منطقة إربد'), 'بيت يافا', 2, true, 2, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء قصبة إربد' and a.name = 'منطقة إربد'), 'فوعرة', 2, true, 2, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء قصبة إربد' and a.name = 'منطقة إربد'), 'دوقرة', 2, true, 2, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء قصبة إربد' and a.name = 'منطقة إربد'), 'ججين', 2, true, 2, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء قصبة إربد' and a.name = 'منطقة إربد'), 'كفر جايز', 2, true, 2, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء قصبة إربد' and a.name = 'منطقة إربد'), 'مرو', 2, true, 2, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء قصبة إربد' and a.name = 'منطقة إربد'), 'تقبل', 2, true, 2, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء قصبة إربد' and a.name = 'منطقة إربد'), 'كفر رحتا', 2, true, 2, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء قصبة إربد' and a.name = 'منطقة إربد'), 'أسعرة', 2, true, 2, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء قصبة إربد' and a.name = 'منطقة إربد'), 'جمحه', 2, true, 2, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء قصبة إربد' and a.name = 'منطقة إربد'), 'ناطفة', 2, true, 2, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء قصبة إربد' and a.name = 'منطقة إربد'), 'هام', 2, true, 2, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء قصبة إربد' and a.name = 'منطقة إربد'), 'أم الجدايل', 2, true, 2, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء قصبة إربد' and a.name = 'منطقة إربد'), 'حور', 2, true, 2, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء قصبة إربد' and a.name = 'منطقة إربد'), 'الوصفية', 2, true, 2, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الرمثا' and a.name = 'منطقة الرمثا'), 'الرمثا', 1, true, 1, 'ramtha', 'الرمثا'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الرمثا' and a.name = 'منطقة الرمثا'), 'الطرة', 8, true, 8, 'ramtha', 'الرمثا'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الرمثا' and a.name = 'منطقة الرمثا'), 'الشجرة', 11, true, 11, 'ramtha', 'الرمثا'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الرمثا' and a.name = 'منطقة الرمثا'), 'عمراوة', 13, true, 13, 'ramtha', 'الرمثا'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الرمثا' and a.name = 'منطقة الرمثا'), 'البويضة', 6, true, 6, 'ramtha', 'الرمثا'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الرمثا' and a.name = 'منطقة الرمثا'), 'الذنيبة', 9, true, 9, 'ramtha', 'الرمثا'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الكورة' and a.name = 'منطقة دير أبي سعيد'), 'دير أبي سعيد', 18, true, 18, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الكورة' and a.name = 'منطقة دير أبي سعيد'), 'جديتا', 18, true, 18, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الكورة' and a.name = 'منطقة دير أبي سعيد'), 'كفر الماء', 18, true, 18, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الكورة' and a.name = 'منطقة دير أبي سعيد'), 'الأشرفية', 18, true, 18, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الكورة' and a.name = 'منطقة دير أبي سعيد'), 'كفر عوان', 18, true, 18, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الكورة' and a.name = 'منطقة دير أبي سعيد'), 'كفر أبيل', 18, true, 18, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الكورة' and a.name = 'منطقة دير أبي سعيد'), 'سموع', 18, true, 18, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الكورة' and a.name = 'منطقة دير أبي سعيد'), 'تبنة', 18, true, 18, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الكورة' and a.name = 'منطقة دير أبي سعيد'), 'بيت إيدس', 18, true, 18, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الكورة' and a.name = 'منطقة دير أبي سعيد'), 'كفر راكب', 18, true, 18, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الكورة' and a.name = 'منطقة دير أبي سعيد'), 'جفين', 18, true, 18, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الكورة' and a.name = 'منطقة دير أبي سعيد'), 'جنين الصفا', 18, true, 18, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الكورة' and a.name = 'منطقة دير أبي سعيد'), 'زمال', 18, true, 18, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الكورة' and a.name = 'منطقة دير أبي سعيد'), 'كفر كيفيا', 18, true, 18, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الكورة' and a.name = 'منطقة دير أبي سعيد'), 'أبو القين', 18, true, 18, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الكورة' and a.name = 'منطقة دير أبي سعيد'), 'الرقة', 18, true, 18, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الكورة' and a.name = 'منطقة دير أبي سعيد'), 'الصوان', 18, true, 18, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الكورة' and a.name = 'منطقة دير أبي سعيد'), 'دير العسل', 18, true, 18, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الكورة' and a.name = 'منطقة دير أبي سعيد'), 'الرهوة', 18, true, 18, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الكورة' and a.name = 'منطقة دير أبي سعيد'), 'خربة الحاوي', 18, true, 18, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الكورة' and a.name = 'منطقة دير أبي سعيد'), 'أرخيم', 18, true, 18, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الكورة' and a.name = 'منطقة دير أبي سعيد'), 'أسكايين', 18, true, 18, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'سما الروسان', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'كفر سوم', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'حاتم', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'سحم', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'ملكا', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'حرثا', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'خرجا', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'أم قيس', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'سمر', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'حريما', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'يبلا', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'الرفيد', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'المنصورة', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'المخيبة التحتا', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'عقربا', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'حبراص', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'الحمة الأردنية', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'اليرموك الجديدة', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'عزريت', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'أبو اللوقس', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'المزيريب', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'العشة', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'المنارة', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'برشتا', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'القصيرين', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'بلد الشيخ', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'اليرموك', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'الخريبة', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'أبدر', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'القصفة', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'السيلة', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'سيفين', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'دار الباشا', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'الزوية', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني كنانة' and a.name = 'منطقة سما الروسان'), 'البرز', 15, true, 15, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'الشونة الشمالية', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'المشارع', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'كريمة', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'وادي الريان', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'الشيخ حسين', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'المنشية', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'وقاص', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'العدسية', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'طبقة فحل', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'معاذ', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'الباقورة', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'وادي العرب', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'أبو سيدو', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'سليخات', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'أبو هابيل', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'تل الأربعين', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'قليعات', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'الزمالية', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'العزية', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'الحراوية', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'المرزة', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'أبو زياد', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'الشيخ محمد', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'جسر المجامع', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'عراق الرشدان', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'ماجد', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'الساخنة', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'القرن', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'بصيلة', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'كركمة', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'المدراج', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'الفقير', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'المدرسة', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'سبيرة', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'الجرم', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'العوجا الشمالية', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'العوجا الجنوبية', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الأغوار الشمالية' and a.name = 'منطقة الشونة الشمالية'), 'الراسية', 25, true, 25, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني عبيد' and a.name = 'منطقة الحصن'), 'الحصن', 8, true, 8, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني عبيد' and a.name = 'منطقة الحصن'), 'النعيمة', 8, true, 8, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني عبيد' and a.name = 'منطقة الحصن'), 'الصريح', 8, true, 8, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني عبيد' and a.name = 'منطقة الحصن'), 'إيدون', 8, true, 8, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني عبيد' and a.name = 'منطقة الحصن'), 'كتم', 8, true, 8, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني عبيد' and a.name = 'منطقة الحصن'), 'شطنا', 8, true, 8, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء بني عبيد' and a.name = 'منطقة الحصن'), 'عالية', 8, true, 8, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء المزار الشمالي' and a.name = 'منطقة المزار الشمالي'), 'المزار الشمالي', 12, true, 12, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء المزار الشمالي' and a.name = 'منطقة المزار الشمالي'), 'دير يوسف', 12, true, 12, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء المزار الشمالي' and a.name = 'منطقة المزار الشمالي'), 'أرحابا', 12, true, 12, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء المزار الشمالي' and a.name = 'منطقة المزار الشمالي'), 'عنبة', 12, true, 12, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء المزار الشمالي' and a.name = 'منطقة المزار الشمالي'), 'حبكا', 12, true, 12, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء المزار الشمالي' and a.name = 'منطقة المزار الشمالي'), 'جحفية', 12, true, 12, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء المزار الشمالي' and a.name = 'منطقة المزار الشمالي'), 'زوبيا', 12, true, 12, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء المزار الشمالي' and a.name = 'منطقة المزار الشمالي'), 'صمد', 12, true, 12, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء المزار الشمالي' and a.name = 'منطقة المزار الشمالي'), 'حوفا المزار', 12, true, 12, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء المزار الشمالي' and a.name = 'منطقة المزار الشمالي'), 'الزعترة', 12, true, 12, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء المزار الشمالي' and a.name = 'منطقة المزار الشمالي'), 'سراس', 12, true, 12, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء المزار الشمالي' and a.name = 'منطقة المزار الشمالي'), 'الإبراهيمية', 12, true, 12, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء المزار الشمالي' and a.name = 'منطقة المزار الشمالي'), 'الرحمة', 12, true, 12, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الطيبة' and a.name = 'منطقة الطيبة'), 'الطيبة', 10, true, 10, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الطيبة' and a.name = 'منطقة الطيبة'), 'صما', 10, true, 10, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الطيبة' and a.name = 'منطقة الطيبة'), 'دير السعنة', 10, true, 10, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الطيبة' and a.name = 'منطقة الطيبة'), 'مخربا', 10, true, 10, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الطيبة' and a.name = 'منطقة الطيبة'), 'مندح', 10, true, 10, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الطيبة' and a.name = 'منطقة الطيبة'), 'زبدة الوسطية', 10, true, 10, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الطيبة' and a.name = 'منطقة الطيبة'), 'أبسر أبو علي', 10, true, 10, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الوسطية' and a.name = 'منطقة كفر أسد'), 'كفر أسد', 13, true, 13, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الوسطية' and a.name = 'منطقة كفر أسد'), 'قميم', 13, true, 13, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الوسطية' and a.name = 'منطقة كفر أسد'), 'حوفا الوسطية', 13, true, 13, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الوسطية' and a.name = 'منطقة كفر أسد'), 'قم', 13, true, 13, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الوسطية' and a.name = 'منطقة كفر أسد'), 'كفر عان', 13, true, 13, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الوسطية' and a.name = 'منطقة كفر أسد'), 'الخراج', 13, true, 13, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة إربد' and l.name = 'لواء الوسطية' and a.name = 'منطقة كفر أسد'), 'صيدور', 13, true, 13, 'irbid', 'إربد'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'منطقة المفرق'), 'المفرق', 2, true, 2, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'منطقة المفرق'), 'إيدون', 2, true, 2, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'منطقة المفرق'), 'أم النعام الشرقية', 2, true, 2, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'منطقة المفرق'), 'أم النعام الغربية', 2, true, 2, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'منطقة المفرق'), 'حيان المشرف', 2, true, 2, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'منطقة المفرق'), 'المزة', 2, true, 2, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'منطقة المفرق'), 'الغدير الأبيض', 2, true, 2, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'منطقة المفرق'), 'بويضة الحوامدة', 2, true, 2, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'منطقة المفرق'), 'طيب اسم', 2, true, 2, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'منطقة المفرق'), 'رجم سبع الشمالي', 2, true, 2, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'بلعما', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'الزنية', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'حيان الرويبض', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'الخربة السمراء', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'المزرعة', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'النزهة', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'البستان', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'الزيتونة', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'خريسان', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'منشية العليان', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'القهوجي', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'الفيصلية', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'الزميلة', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'النظامية', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'النهضة', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'النمرة', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'المراجم', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'حمنانة', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'أم صويوينة', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'نيان', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'أبو الظهور', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'الربوة', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'الظاهرية', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'الشريفية', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'الطوق', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'مداوير النزهة', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'القادرية', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'تل المضابع', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'الزغيلة', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'القعرة', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء بلعما'), 'الروضة', 18, true, 18, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء إرحاب'), 'إرحاب', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء إرحاب'), 'الدجنية', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء إرحاب'), 'هويشان', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء إرحاب'), 'المعمرية', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء إرحاب'), 'بويضة العليمات', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء إرحاب'), 'البويضة الغربية', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء إرحاب'), 'حمامة العليمات', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء إرحاب'), 'حمامة العموش', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء إرحاب'), 'الدقمسة', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء إرحاب'), 'نادرة', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء إرحاب'), 'المدور', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء إرحاب'), 'أم بطيمة', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء إرحاب'), 'دحل', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء إرحاب'), 'الصهاة', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء إرحاب'), 'حميد', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء إرحاب'), 'الكرم', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء إرحاب'), 'عين', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء إرحاب'), 'الزعفرانة', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء إرحاب'), 'المنيفة', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء إرحاب'), 'صعد', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء إرحاب'), 'أبو السوس', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء إرحاب'), 'السحري', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء إرحاب'), 'أم حصماصة', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء إرحاب'), 'خطلة', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء إرحاب'), 'أم رمانة', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء إرحاب'), 'مداوير عين', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء إرحاب'), 'الرشادة', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء إرحاب'), 'عين النبي', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء المنشية'), 'منشية بني حسن', 15, true, 15, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء المنشية'), 'دير ورق', 15, true, 15, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء قصبة المفرق' and a.name = 'قضاء المنشية'), 'أم اللولو', 15, true, 15, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'منطقة الصفاوي'), 'الصفاوي', 55, true, 55, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'منطقة الصفاوي'), 'المنارة', 55, true, 55, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'منطقة الصفاوي'), 'الصالحية', 55, true, 55, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'منطقة الصفاوي'), 'الحميدية', 55, true, 55, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'منطقة الصفاوي'), 'الأشرفية', 55, true, 55, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'منطقة الصفاوي'), 'البشرية', 55, true, 55, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'منطقة الصفاوي'), 'بلدة بني هاشم', 55, true, 55, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'منطقة الصفاوي'), 'رحبة ركاد', 55, true, 55, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'منطقة الصفاوي'), 'روضة الأمير حمزة', 55, true, 55, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'منطقة الصفاوي'), 'نايفة', 55, true, 55, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'منطقة الصفاوي'), 'زملة الأمير غازي', 55, true, 55, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'منطقة الصفاوي'), 'السعادة', 55, true, 55, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'منطقة الصفاوي'), 'البستانة', 55, true, 55, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'منطقة الصفاوي'), 'القيصومة', 55, true, 55, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'منطقة الصفاوي'), 'الهاشمية الشرقية', 55, true, 55, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'منطقة الصفاوي'), 'منشية الخليفة', 55, true, 55, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'منطقة الصفاوي'), 'عالية الشويعر', 55, true, 55, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء صبحا'), 'صبحا', 28, true, 28, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء صبحا'), 'الدفيانة', 28, true, 28, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء صبحا'), 'سبع أصير', 28, true, 28, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء صبحا'), 'صبحية', 28, true, 28, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء صبحا'), 'كوم الرف', 28, true, 28, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء صبحا'), 'منشية القبلان', 28, true, 28, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء صبحا'), 'الفيصلية', 28, true, 28, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء صبحا'), 'الحرارة', 28, true, 28, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء أم الجمال'), 'أم الجمال', 22, true, 22, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء أم الجمال'), 'روضة بسمة', 22, true, 22, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء أم الجمال'), 'الكوم الأحمر', 22, true, 22, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء أم الجمال'), 'العاقب', 22, true, 22, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء أم الجمال'), 'عمرة وعميرة', 22, true, 22, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء أم الجمال'), 'السعيدية', 22, true, 22, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء أم الجمال'), 'رسم الحصان', 22, true, 22, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء أم الجمال'), 'منشية الجدوع', 22, true, 22, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء أم الجمال'), 'النزهة', 22, true, 22, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء أم الجمال'), 'الرحمات', 22, true, 22, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء أم الجمال'), 'منشية الخميس', 22, true, 22, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء أم الجمال'), 'منشية اللويبد', 22, true, 22, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء أم الجمال'), 'الزهور', 22, true, 22, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء أم الجمال'), 'حميدية المساعيد', 22, true, 22, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء أم الجمال'), 'طيبة المساعيد', 22, true, 22, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء دير الكهف'), 'دير الكهف', 40, true, 40, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء دير الكهف'), 'الرفاعيات', 40, true, 40, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء دير الكهف'), 'روضة الأمير علي بن الحسين', 40, true, 40, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء دير الكهف'), 'الجبيهة', 40, true, 40, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء دير الكهف'), 'دير القن', 40, true, 40, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء دير الكهف'), 'مثناة راجل', 40, true, 40, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء دير الكهف'), 'قاسم', 40, true, 40, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء دير الكهف'), 'الجدعا', 40, true, 40, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء دير الكهف'), 'تل رماح', 40, true, 40, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء دير الكهف'), 'أرينبة النعيمات', 40, true, 40, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء دير الكهف'), 'مدور القن', 40, true, 40, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء دير الكهف'), 'الثلاج', 40, true, 40, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء دير الكهف'), 'خشاع القن', 40, true, 40, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء دير الكهف'), 'السويلمية', 40, true, 40, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء دير الكهف'), 'المنصورة', 40, true, 40, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء دير الكهف'), 'التل الأصفر', 40, true, 40, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء دير الكهف'), 'جاوا', 40, true, 40, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء دير الكهف'), 'مريجب', 40, true, 40, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء دير الكهف'), 'أم حسين', 40, true, 40, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء دير الكهف'), 'المنيصة', 40, true, 40, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء أم القطين'), 'أم القطين', 35, true, 35, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء أم القطين'), 'خشاع سليتين', 35, true, 35, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء أم القطين'), 'المكيفتة', 35, true, 35, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء أم القطين'), 'المعزولة', 35, true, 35, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء أم القطين'), 'منشية القنو', 35, true, 35, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء أم القطين'), 'غدير الناقة', 35, true, 35, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية' and a.name = 'قضاء أم القطين'), 'الحسينية', 35, true, 35, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'منطقة الزعتري'), 'الزعتري', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'منطقة الزعتري'), 'الباعج', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'منطقة الزعتري'), 'أم السرب', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'منطقة الزعتري'), 'المنصورة', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'منطقة الزعتري'), 'ثغرة الجب', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'منطقة الزعتري'), 'الزبيدية', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'منطقة الزعتري'), 'النهضة', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'منطقة الزعتري'), 'منشية السلطة', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'منطقة الزعتري'), 'المفردات', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'منطقة الزعتري'), 'حويجة', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'منطقة الزعتري'), 'روضة الرويعي', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'منطقة الزعتري'), 'الرابية', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'منطقة الزعتري'), 'الفحيلية', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'منطقة الزعتري'), 'المشرف', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'منطقة الزعتري'), 'روضة أبو الهيال', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'منطقة الزعتري'), 'الصوالحة', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'منطقة الزعتري'), 'الناصرية (بني خالد)', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'منطقة الزعتري'), 'البوادي', 12, true, 12, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'قضاء سما السرحان'), 'سما السرحان', 22, true, 22, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'قضاء سما السرحان'), 'مغير السرحان', 13, true, 13, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'قضاء سما السرحان'), 'رباع السرحان', 20, true, 20, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'قضاء سما السرحان'), 'جابر السرحان', 20, true, 20, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'قضاء سما السرحان'), 'منشية الكعيبر', 20, true, 20, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'قضاء سما السرحان'), 'سميا السرحان', 20, true, 20, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'قضاء سما السرحان'), 'جابر (مركز الحدود)', 20, true, 20, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'قضاء سما السرحان'), 'زملة الطرقي', 20, true, 20, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'قضاء سما السرحان'), 'المطلة', 20, true, 20, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'قضاء سما السرحان'), 'الحرفوشية', 20, true, 20, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'قضاء حوشا'), 'حوشا', 15, true, 15, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'قضاء حوشا'), 'الحمراء', 15, true, 15, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'قضاء حوشا'), 'فاع', 15, true, 15, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'قضاء حوشا'), 'الحرش', 15, true, 15, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'قضاء حوشا'), 'بريقا', 15, true, 15, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'قضاء حوشا'), 'الأكيدر', 15, true, 15, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'قضاء حوشا'), 'الخناصري', 15, true, 15, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'قضاء حوشا'), 'السويلمة', 15, true, 15, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'قضاء حوشا'), 'المشيرفة', 15, true, 15, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'قضاء حوشا'), 'الدندنية', 15, true, 15, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'قضاء حوشا'), 'الدرزية', 15, true, 15, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'قضاء الخالدية'), 'الخالدية', 10, true, 10, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'قضاء الخالدية'), 'المبروكة', 10, true, 10, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'قضاء الخالدية'), 'السهل', 10, true, 10, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'قضاء الخالدية'), 'المشرفة', 10, true, 10, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'قضاء الخالدية'), 'ضاحية الحسين', 10, true, 10, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء البادية الشمالية الغربية' and a.name = 'قضاء الخالدية'), 'الحصينيات', 10, true, 10, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء الرويشد' and a.name = 'منطقة الرويشد'), 'الرويشد', 120, true, 120, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء الرويشد' and a.name = 'منطقة الرويشد'), 'منشية الغياث', 120, true, 120, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء الرويشد' and a.name = 'منطقة الرويشد'), 'صالحية النعيم', 120, true, 120, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء الرويشد' and a.name = 'منطقة الرويشد'), 'الروضة', 120, true, 120, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء الرويشد' and a.name = 'منطقة الرويشد'), 'الريشة الغربية', 120, true, 120, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء الرويشد' and a.name = 'منطقة الرويشد'), 'الرقبان', 120, true, 120, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء الرويشد' and a.name = 'منطقة الرويشد'), 'الأثنى', 120, true, 120, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء الرويشد' and a.name = 'منطقة الرويشد'), 'الفيضة', 120, true, 120, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء الرويشد' and a.name = 'منطقة الرويشد'), 'الريشة الشرقية', 120, true, 120, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء الرويشد' and a.name = 'منطقة الرويشد'), 'الكرامة', 120, true, 120, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء الرويشد' and a.name = 'منطقة الرويشد'), 'المشاقيق', 120, true, 120, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة المفرق' and l.name = 'لواء الرويشد' and a.name = 'منطقة الرويشد'), 'روضة الرويشد', 120, true, 120, 'mafraq', 'المفرق'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'جرش', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'سوف', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'ساكب', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'كفر خل', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'الكتة', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'ريمون', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'بليلا', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'قفقفا', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'نحلة', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'الربوة', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'دير الليات', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'الحدادة', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'مقبلة', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'الكفير', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'زقريط', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'الجبارات', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'عصفور', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'الرشايدة', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'أم رامح', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'عنيبة', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'جبا', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'أم الزيتون', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'النبي هود', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'الحسينيات', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'أم قنطرة', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'نجدة', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'المجر', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'العبارة', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'جملا', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'قريع', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'دبين', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'الرياشي', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'الحازية', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'عمامة', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'الشيخ مفرج', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'السبطة', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'دير عجلون', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'الجنيدية', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'الفيحاء', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'منطقة جرش'), 'المشيرفة', 2, true, 2, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'قضاء المصطبة'), 'المصطبة', 10, true, 10, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'قضاء المصطبة'), 'مرصع', 10, true, 10, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'قضاء المصطبة'), 'جبة', 10, true, 10, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'قضاء المصطبة'), 'تلعة الرز', 10, true, 10, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'قضاء المصطبة'), 'الرحمانية', 10, true, 10, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'قضاء المصطبة'), 'الراية', 10, true, 10, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'قضاء برما'), 'برما', 12, true, 12, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'قضاء برما'), 'المنصورة', 12, true, 12, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'قضاء برما'), 'الجزازة', 12, true, 12, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'قضاء برما'), 'المجدل', 12, true, 12, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'قضاء برما'), 'عليمون', 12, true, 12, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'قضاء برما'), 'همتا', 12, true, 12, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'قضاء برما'), 'الفوارة', 12, true, 12, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة جرش' and l.name = 'لواء قصبة جرش' and a.name = 'قضاء برما'), 'الهونة', 12, true, 12, 'jerash', 'جرش'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'عجلون', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'عنجرة', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'عين جنا', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'الهاشمية', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'الوهادنة', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'حلاوة', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'دير الصمادية الشمالي', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'خشيبة الفوقا', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'الجبل الأخضر', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'الشكارة', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'الفاخرة', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'محنا', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'اشتفينا', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'الطيارة', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'أم الينابيع', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'الساخنة', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'الحنش', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'خربة السوق', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'الزراعة', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'كفر الدرة', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'الجب', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'الحزار', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'الزيزفونة', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'السرابيس', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'أم الخشب', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'خلة سالم', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'خلة وردة', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'النقب', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'عويمر', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'الزعترة', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'أبو الزيتون', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'لستب', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'الصفصافة', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'دير الصمادية الجنوبي', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'منطقة عجلون'), 'الصوان', 2, true, 2, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'قضاء صخرة'), 'صخرة', 8, true, 8, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'قضاء صخرة'), 'عبين', 8, true, 8, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'قضاء صخرة'), 'عبلين', 8, true, 8, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'قضاء صخرة'), 'سامتا', 8, true, 8, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'قضاء صخرة'), 'منيف', 8, true, 8, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'قضاء صخرة'), 'دير البرك', 8, true, 8, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'قضاء صخرة'), 'خربة فارة', 8, true, 8, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'قضاء عرجان'), 'عرجان', 9, true, 9, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'قضاء عرجان'), 'باعون', 9, true, 9, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'قضاء عرجان'), 'راسون', 9, true, 9, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'قضاء عرجان'), 'أوصرة', 9, true, 9, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'قضاء عرجان'), 'صنعار', 9, true, 9, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'قضاء عرجان'), 'المرجم', 9, true, 9, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'قضاء عرجان'), 'عصيم', 9, true, 9, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء قصبة عجلون' and a.name = 'قضاء عرجان'), 'بئر الدالية', 9, true, 9, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء كفرنجة' and a.name = 'منطقة كفرنجة'), 'كفرنجة', 8, true, 8, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء كفرنجة' and a.name = 'منطقة كفرنجة'), 'راجب', 8, true, 8, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء كفرنجة' and a.name = 'منطقة كفرنجة'), 'بلاص', 8, true, 8, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء كفرنجة' and a.name = 'منطقة كفرنجة'), 'السفينة', 8, true, 8, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء كفرنجة' and a.name = 'منطقة كفرنجة'), 'عين البستان', 8, true, 8, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء كفرنجة' and a.name = 'منطقة كفرنجة'), 'الحرث', 8, true, 8, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء كفرنجة' and a.name = 'منطقة كفرنجة'), 'دحوس', 8, true, 8, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء كفرنجة' and a.name = 'منطقة كفرنجة'), 'ثغرة زبيد', 8, true, 8, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء كفرنجة' and a.name = 'منطقة كفرنجة'), 'العامرية', 8, true, 8, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء كفرنجة' and a.name = 'منطقة كفرنجة'), 'البركة', 8, true, 8, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء كفرنجة' and a.name = 'منطقة كفرنجة'), 'أم الرمل', 8, true, 8, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء كفرنجة' and a.name = 'منطقة كفرنجة'), 'مريمين', 8, true, 8, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء كفرنجة' and a.name = 'منطقة كفرنجة'), 'خلة السمرة', 8, true, 8, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء كفرنجة' and a.name = 'منطقة كفرنجة'), 'كعب الملول', 8, true, 8, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء كفرنجة' and a.name = 'منطقة كفرنجة'), 'الشطورة', 8, true, 8, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء كفرنجة' and a.name = 'منطقة كفرنجة'), 'المشيرفة', 8, true, 8, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء كفرنجة' and a.name = 'منطقة كفرنجة'), 'العقدة', 8, true, 8, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء كفرنجة' and a.name = 'منطقة كفرنجة'), 'نمر', 8, true, 8, 'ajloun', 'عجلون'),
  ((select a.id from public.geo_areas a join public.geo_liwas l on l.id = a.liwa_id join public.geo_govs g on g.id = l.gov_id where g.name = 'محافظة عجلون' and l.name = 'لواء كفرنجة' and a.name = 'منطقة كفرنجة'), 'النوبة', 8, true, 8, 'ajloun', 'عجلون')
on conflict (area_id, name) do nothing;
-- <<< GENERATED: GEO SEED <<<

-- >>> GENERATED: ROUTE_PRICING SEED >>>
-- The live blob's settings.routeOverrides is EMPTY (snapshot 2026-12-05T09:18:09.27054+00:00):
-- route_pricing absorbs zero overrides. The table itself is created in §2
-- above; overrides added later by the admin land there via the app, not here.
-- <<< GENERATED: ROUTE_PRICING SEED <<<

-- >>> GENERATED: SETTINGS SEED >>>
-- Single-row settings (id = 1), seeded VERBATIM from the live blob snapshot
-- (2026-12-05T09:18:09.27054+00:00). ON CONFLICT DO UPDATE: the row already exists live
-- (schema.sql), so this overwrites it with the blob's admin-set values.
insert into public.settings (id, base_fare, subzone_surcharge, outside_surcharge, geo_mode, commission_per_passenger, commission_per_parcel, commission_collection, subscription_price, cliq_alias, cliq_alias_alt, cliq_account_name, parcel_size_factors, distance_tiers, welcome_points, points_per_trip, viability_min_seats) values
  (1, 5, 1, 2, 'per_pickup_only', 0.5, 0.5, 'subscription_deduction', 10, 'ALQUMANI', 'ALQUMANI1', '', '{"large":2.25,"small":1,"medium":1.5}'::jsonb, '{"subMaxKm":15,"baseMaxKm":7,"outerMaxKm":30,"subSurcharge":1,"baseSurcharge":0,"outerSurcharge":2}'::jsonb, 10, 1, 2)
on conflict (id) do update set base_fare = excluded.base_fare, subzone_surcharge = excluded.subzone_surcharge, outside_surcharge = excluded.outside_surcharge, geo_mode = excluded.geo_mode, commission_per_passenger = excluded.commission_per_passenger, commission_per_parcel = excluded.commission_per_parcel, commission_collection = excluded.commission_collection, subscription_price = excluded.subscription_price, cliq_alias = excluded.cliq_alias, cliq_alias_alt = excluded.cliq_alias_alt, cliq_account_name = excluded.cliq_account_name, parcel_size_factors = excluded.parcel_size_factors, distance_tiers = excluded.distance_tiers, welcome_points = excluded.welcome_points, points_per_trip = excluded.points_per_trip, viability_min_seats = excluded.viability_min_seats;
-- <<< GENERATED: SETTINGS SEED <<<


-- ----------------------------------------------------------------------------
-- 7) Verification (run after the file, in the SQL editor — expect:
--    6 / 28 / 65 / 702; 0 route overrides from the empty blob; 1 settings row)
-- ----------------------------------------------------------------------------
-- select (select count(*) from public.geo_govs) as govs,
--        (select count(*) from public.geo_liwas) as liwas,
--        (select count(*) from public.geo_areas) as areas,
--        (select count(*) from public.geo_localities) as localities,
--        (select count(*) from public.route_pricing where set_by like 'blob:%') as blob_overrides,
--        (select count(*) from public.settings) as settings_rows;
-- select * from public.public_config;  -- must show NO cliq_alias / cliq_alias_alt / cliq_account_name column
-- select cliq_alias, cliq_alias_alt from public.settings;  -- owner check only (admin JWT); must show ALQUMANI / ALQUMANI1
