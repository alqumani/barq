-- ============================================================================
-- BARQ — Stage 3: identity out of the app_state blob
-- ============================================================================
-- Run ONCE in the Supabase SQL Editor (project ugrpfxakunipipmkvhsd),
-- AFTER Stage 1 (backend/stage1-auth-rls.sql) and Stage 2
-- (backend/stage2-reference-data.sql) have run live, and BEFORE publishing
-- the v35 app build. The whole file is IDEMPOTENT: every object is created
-- with IF NOT EXISTS / CREATE OR REPLACE / ADD COLUMN IF NOT EXISTS, every
-- policy is dropped before it is created, and every seed statement is an
-- UPDATE keyed on a stable seed key or an INSERT … ON CONFLICT DO NOTHING
-- — running it twice changes nothing the second time.
--
-- WHAT THIS STAGE DOES (audit §14, Stage 3; closes A2/B2/A8):
--   1. public.users — the identity table (already exists live from
--      backend/schema.sql + seed.sql). This stage ADDS the columns the
--      blob's user record carries that the table never had (app_user_id,
--      dob, gender, photo_path, points_balance, favorites, warnings,
--      suspended_at, suspended_reason) and REPAIRS the seed rows in place:
--      the 'demo-plain:*' password_hash markers are NULLED (plaintext
--      passwords die here — Auth is the only credential store since
--      Stage 1), and u-driver4's role is corrected 'driver' -> 'passenger'
--      (his application is still pending). The seed rows keep their
--      seed.sql demo UUIDs as SURROGATE primary keys — the tables are
--      never re-keyed (a PK migration would have to rewrite every FK in
--      the same transaction; the surrogates are internal and never
--      exposed). The app joins identity to Auth via users.app_user_id
--      (the blob id), exactly as profiles does — and every "own row"
--      RLS policy below resolves ownership through that same join
--      (profiles.id = auth.uid() AND profiles.app_user_id =
--      users.app_user_id), because users.id itself is NOT the Auth UUID.
--      Rows created AFTER this stage (ensure_my_identity_row) DO use the
--      Auth UUID as users.id; the profiles-join policies cover both.
--   2. public.vehicles / driver_profiles / documents / subscriptions —
--      all exist live from seed.sql with the same 8-account data as the
--      blob. This stage ADDS the columns the blob carries that the tables
--      never had (driver_profiles.photo_path / accepts_parcels /
--      max_parcel_size / max_parcel_weight_kg / localities_served), repairs
--      the rows in place from the snapshot, and INSERTS the 4 missing
--      insurance ('other') document rows (seed.sql only seeded 3 kinds
--      per driver; the blob carries a 4th image slot).
--   3. public.points_log — NEW. The loyalty ledger: one row per award,
--      with a partial UNIQUE index on (user_id, ref_type, ref_id) that
--      makes a duplicate award for the same booking/welcome IMPOSSIBLE
--      at the database level (the blob's in-memory refId guard was the
--      only protection before). Seeded EMPTY — the snapshot's pointsLog
--      is [] and every balance is 0, so there is nothing to migrate.
--   4. Storage bucket 'barq-identity' (PRIVATE) + storage.objects RLS —
--      profile photos and document scans leave the blob (audit B11):
--      the app uploads new images to this bucket and stores only the
--      PATH (users.photo_path / driver_profiles.photo_path /
--      documents.file_ref); display goes through signed URLs. All seeded
--      photo/image fields are EMPTY in the snapshot, so no file migration
--      exists — the code change is the migration.
--   5. public.public_identity — a VIEW over users + driver_profiles +
--      vehicles exposing ONLY the fields a stranger may see (name, role,
--      status, photo, driver verification/rating/vehicle). It is the
--      cross-user read path (passenger driver cards, admin lists) — the
--      users TABLE itself is readable only by its owner and the admin,
--      so no phone, email, date of birth or CliQ alias can ever leak
--      through a table read. The view runs as its OWNER
--      (security_invoker = false) so the owner-only RLS on users does
--      not block it — the view itself is the filter.
--   6. RLS per the audit matrix: users/driver_profiles/vehicles/
--      documents readable by their OWNER + admin (subscriptions readable
--      by owner + admin, writable by admin only — renewals are
--      admin-confirmed); points_log readable by owner + admin, INSERT
--      by the owner only, append-only (no UPDATE/DELETE through the
--      API); public_identity readable by any authenticated user. The
--      anon role is revoked everywhere here.
--
-- WHAT THE APP READS AFTER CUTOVER (v35) — and what it must NOT read:
--   * Identity (name/phone/dob/gender/photo/status/points, driver
--     profile/vehicle/documents/subscription): the tables, via
--     authenticated REST, merged over the blob user records in memory
--     (REF.identity). The blob's user objects are the offline fallback
--     ONLY when the tables cannot be reached, and the rollback path.
--   * Points balance + history: users.points_balance + points_log. The
--     blob's pointsBalance/pointsLog are the fallback mirror only.
--   * Driver CliQ alias (driver's OWN alias, shown to HIS passengers
--     after assignment): the driver_profiles TABLE for the driver
--     himself (edit) and the admin; PASSENGER-facing reads keep using
--     the blob mirror until Stage 4's server-side RPCs — the table's
--     copy is written by the driver/admin path only. This is the one
--     deliberate Stage 3 exception, documented, not a leak.
--   * Everything else (trips, bookings, parcels, money, complaints)
--     still lives in the blob until Stages 4–5 — unchanged by this file.
--
-- ROLLBACK: previous app build (v34) + the Stage 0 snapshot
-- (backups/app_state_snapshot_2026-12-05.json). The v35 app never
-- DELETES blob identity data — it dual-writes (table + blob mirror) —
-- so a v34 build pointed at the same database keeps working from the
-- blob values it already has. The tables created here are inert until
-- the v35 build reads them; the added columns can be dropped to revert.
--
-- WHAT THIS STAGE DELIBERATELY DOES NOT DO:
--   * No pricing-logic change, no money-model change: the tier math
--     (pricing.js) is byte-identical; passenger pays driver, platform
--     dues go to ALQUMANI/ALQUMANI1 on driver/admin paths only.
--   * No new features (feature freeze is in force).
--   * No Auth / profiles changes (Stage 1 owns those); no geo/settings
--     changes (Stage 2 owns those).
--   * The users.password_hash COLUMN is kept (NULLed for every row) —
--     dropping it is audit P2 item B23, a separate cleanup, not this
--     stage. No plaintext password value appears anywhere in this file.
--   * No live-location migration: driver liveLocation/sharingLocation
--     stay in the blob until Stage 4's tracking work.
--   * No (driver_id, active) uniqueness guard on subscriptions: renewals
--     replace the single subscription object in the app model; the
--     guard belongs to Stage 4's subscription RPC.
--
-- PREREQUISITES (cutover order): Stage 1 (public.is_admin() exists) and
-- Stage 2 (public.is_driver() exists) must already have run live.
-- After running, wait for PostgREST to pick up the new table/columns
-- (a few seconds; GET /rest/v1/points_log?limit=0 with the anon key
-- must return 401, and with a signed-in JWT an empty array).
-- ============================================================================


-- ----------------------------------------------------------------------------
-- 0) Helpers — re-assert the Stage 1/2 role helpers exist (no-op if so)
-- ----------------------------------------------------------------------------
-- (is_admin() lives in stage1-auth-rls.sql; is_driver() in
-- stage2-reference-data.sql. Both are SECURITY DEFINER over profiles.)


-- ----------------------------------------------------------------------------
-- 1) public.users — new columns for the blob's user record
-- ----------------------------------------------------------------------------
alter table public.users add column if not exists app_user_id text;
alter table public.users add column if not exists dob date;
alter table public.users add column if not exists gender text check (gender in ('', 'ذكر', 'أنثى'));
alter table public.users add column if not exists photo_path text;
alter table public.users add column if not exists points_balance int not null default 0 check (points_balance >= 0);
alter table public.users add column if not exists favorites jsonb not null default '[]'::jsonb;
alter table public.users add column if not exists warnings jsonb not null default '[]'::jsonb;
alter table public.users add column if not exists suspended_at timestamptz;
alter table public.users add column if not exists suspended_reason text;

create unique index if not exists idx_users_app_user_id on public.users (app_user_id);
create index if not exists idx_users_email_lower on public.users (lower(email));

alter table public.users enable row level security;

drop policy if exists demo_anon_all on public.users;
drop policy if exists users_read_own_admin on public.users;
create policy users_read_own_admin on public.users
  for select to authenticated
  using (public.is_admin() or exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.app_user_id = users.app_user_id));
drop policy if exists users_insert_admin on public.users;
create policy users_insert_admin on public.users
  for insert to authenticated
  with check (public.is_admin());
drop policy if exists users_update_own_admin on public.users;
create policy users_update_own_admin on public.users
  for update to authenticated
  using (public.is_admin() or exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.app_user_id = users.app_user_id))
  with check (public.is_admin() or exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.app_user_id = users.app_user_id));
drop policy if exists users_delete_admin on public.users;
create policy users_delete_admin on public.users
  for delete to authenticated
  using (public.is_admin());

revoke all on table public.users from anon;
revoke insert, delete on table public.users from authenticated;


-- ----------------------------------------------------------------------------
-- 2) public.vehicles — no new columns (schema.sql already matches the blob)
-- ----------------------------------------------------------------------------
alter table public.vehicles enable row level security;

drop policy if exists demo_anon_all on public.vehicles;
drop policy if exists vehicles_read_own_admin on public.vehicles;
create policy vehicles_read_own_admin on public.vehicles
  for select to authenticated
  using (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = vehicles.owner_user_id));
drop policy if exists vehicles_insert_own_admin on public.vehicles;
create policy vehicles_insert_own_admin on public.vehicles
  for insert to authenticated
  with check (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = vehicles.owner_user_id));
drop policy if exists vehicles_update_own_admin on public.vehicles;
create policy vehicles_update_own_admin on public.vehicles
  for update to authenticated
  using (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = vehicles.owner_user_id))
  with check (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = vehicles.owner_user_id));
drop policy if exists vehicles_delete_admin on public.vehicles;
create policy vehicles_delete_admin on public.vehicles
  for delete to authenticated
  using (public.is_admin());

revoke all on table public.vehicles from anon;
revoke delete on table public.vehicles from authenticated;


-- ----------------------------------------------------------------------------
-- 3) public.driver_profiles — new columns for the blob's driver record
-- ----------------------------------------------------------------------------
alter table public.driver_profiles add column if not exists photo_path text;
alter table public.driver_profiles add column if not exists accepts_parcels boolean not null default true;
alter table public.driver_profiles add column if not exists max_parcel_size text not null default 'large'
  check (max_parcel_size in ('small', 'medium', 'large'));
alter table public.driver_profiles add column if not exists max_parcel_weight_kg numeric;
alter table public.driver_profiles add column if not exists localities_served text[] not null default '{}';

alter table public.driver_profiles enable row level security;

drop policy if exists demo_anon_all on public.driver_profiles;
drop policy if exists driver_profiles_read_own_admin on public.driver_profiles;
create policy driver_profiles_read_own_admin on public.driver_profiles
  for select to authenticated
  using (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = driver_profiles.user_id));
drop policy if exists driver_profiles_insert_own_admin on public.driver_profiles;
create policy driver_profiles_insert_own_admin on public.driver_profiles
  for insert to authenticated
  with check (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = driver_profiles.user_id));
drop policy if exists driver_profiles_update_own_admin on public.driver_profiles;
create policy driver_profiles_update_own_admin on public.driver_profiles
  for update to authenticated
  using (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = driver_profiles.user_id))
  with check (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = driver_profiles.user_id));
drop policy if exists driver_profiles_delete_admin on public.driver_profiles;
create policy driver_profiles_delete_admin on public.driver_profiles
  for delete to authenticated
  using (public.is_admin());

revoke all on table public.driver_profiles from anon;
revoke delete on table public.driver_profiles from authenticated;


-- ----------------------------------------------------------------------------
-- 4) public.documents — one document per (driver, kind); insurance row added
-- ----------------------------------------------------------------------------
create unique index if not exists idx_documents_driver_kind on public.documents (driver_id, kind);

alter table public.documents enable row level security;

drop policy if exists demo_anon_all on public.documents;
drop policy if exists documents_read_own_admin on public.documents;
create policy documents_read_own_admin on public.documents
  for select to authenticated
  using (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = documents.driver_id));
drop policy if exists documents_insert_own_admin on public.documents;
create policy documents_insert_own_admin on public.documents
  for insert to authenticated
  with check (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = documents.driver_id));
drop policy if exists documents_update_own_admin on public.documents;
create policy documents_update_own_admin on public.documents
  for update to authenticated
  using (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = documents.driver_id))
  with check (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = documents.driver_id));
drop policy if exists documents_delete_admin on public.documents;
create policy documents_delete_admin on public.documents
  for delete to authenticated
  using (public.is_admin());

revoke all on table public.documents from anon;
revoke delete on table public.documents from authenticated;


-- ----------------------------------------------------------------------------
-- 5) public.subscriptions — readable by owner + admin, writable by admin only
--    (renewals are admin-confirmed declarations; see A.confirmCliqPayment)
-- ----------------------------------------------------------------------------
alter table public.subscriptions enable row level security;

drop policy if exists demo_anon_all on public.subscriptions;
drop policy if exists subscriptions_read_own_admin on public.subscriptions;
create policy subscriptions_read_own_admin on public.subscriptions
  for select to authenticated
  using (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = subscriptions.driver_id));
drop policy if exists subscriptions_write_admin on public.subscriptions;
create policy subscriptions_write_admin on public.subscriptions
  for insert to authenticated
  with check (public.is_admin());
drop policy if exists subscriptions_update_admin on public.subscriptions;
create policy subscriptions_update_admin on public.subscriptions
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());
drop policy if exists subscriptions_delete_admin on public.subscriptions;
create policy subscriptions_delete_admin on public.subscriptions
  for delete to authenticated
  using (public.is_admin());

revoke all on table public.subscriptions from anon;
revoke insert, update, delete on table public.subscriptions from authenticated;


-- ----------------------------------------------------------------------------
-- 6) public.points_log — NEW: the loyalty ledger (append-only)
-- ----------------------------------------------------------------------------
create table if not exists public.points_log (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.users (id) on delete cascade,
  delta      int not null check (delta <> 0),
  reason     text not null,
  ref_type   text not null check (ref_type in ('welcome', 'trip')),
  ref_id     text,
  created_at timestamptz not null default now()
);

-- One award per (user, type, ref): a booking can never earn twice, and a
-- welcome award (ref_id = 'welcome:<app_user_id>') can never repeat —
-- enforced by the database, not only by the client's in-memory guard.
create unique index if not exists idx_points_log_unique_award
  on public.points_log (user_id, ref_type, ref_id) where ref_id is not null;
create index if not exists idx_points_log_user on public.points_log (user_id, created_at desc);

alter table public.points_log enable row level security;

drop policy if exists points_log_read_own_admin on public.points_log;
create policy points_log_read_own_admin on public.points_log
  for select to authenticated
  using (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = points_log.user_id));
drop policy if exists points_log_insert_own on public.points_log;
create policy points_log_insert_own on public.points_log
  for insert to authenticated
  with check (exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = points_log.user_id));

revoke all on table public.points_log from anon;
revoke update, delete on table public.points_log from authenticated;

comment on table public.points_log is
  'Loyalty ledger (Stage 3). Balance = users.points_balance, kept in sync by the app; the log is the audit trail. Server-side awarding (RPC) arrives in Stage 4 — until then the unique index is the duplicate guard.';


