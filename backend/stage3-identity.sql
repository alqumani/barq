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


-- ----------------------------------------------------------------------------
-- 7) public.public_identity — the cross-user read path (safe fields only)
-- ----------------------------------------------------------------------------
create or replace view public.public_identity
with (security_invoker = false) as
select u.app_user_id,
       u.name,
       u.role,
       u.status,
       u.photo_path,
       dp.verification as driver_verification,
       dp.rating as driver_rating,
       v.make as vehicle_make,
       v.plate as vehicle_plate
  from public.users u
  left join public.driver_profiles dp on dp.user_id = u.id
  left join public.vehicles v on v.id = dp.vehicle_id;

revoke all on table public.public_identity from anon;
grant select on table public.public_identity to authenticated;

comment on view public.public_identity is
  'Stage 3: the only cross-user identity read. Deliberately NO phone, email, date of birth, documents, subscription or CliQ alias — those stay behind the owner/admin RLS on their own tables.';


-- ----------------------------------------------------------------------------
-- 8) Storage — private bucket for profile photos + document scans
-- ----------------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('barq-identity', 'barq-identity', false)
on conflict (id) do nothing;

-- Objects live under <auth-uuid>/<kind>-<ts>.jpg; a user owns exactly the
-- prefix that starts with his own Auth UUID. Admin reads everything.
drop policy if exists identity_objects_read_own_admin on storage.objects;
create policy identity_objects_read_own_admin on storage.objects
  for select to authenticated
  using (bucket_id = 'barq-identity' and
         ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));
drop policy if exists identity_objects_insert_own on storage.objects;
create policy identity_objects_insert_own on storage.objects
  for insert to authenticated
  with check (bucket_id = 'barq-identity' and
              (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists identity_objects_update_own_admin on storage.objects;
create policy identity_objects_update_own_admin on storage.objects
  for update to authenticated
  using (bucket_id = 'barq-identity' and
         ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()))
  with check (bucket_id = 'barq-identity' and
              ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));
drop policy if exists identity_objects_delete_own_admin on storage.objects;
create policy identity_objects_delete_own_admin on storage.objects
  for delete to authenticated
  using (bucket_id = 'barq-identity' and
         ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));


-- ----------------------------------------------------------------------------
-- 9) Privileged-column guard on users (server-side, no RPC needed)
--    RLS cannot restrict COLUMNS: an owner updating his own row could
--    otherwise promote himself (role), un-suspend himself (status),
--    mint points (points_balance) or re-link his identity (app_user_id).
--    This trigger rejects those columns for everyone except the admin.
--    The app's own PATCH helper only ever sends the whitelisted fields
--    (name, phone, dob, gender, photo_path, favorites, warnings).
--    Email changes are admin-only here too: the Auth email is the
--    identity, and changing it needs the Auth flow (Stage 4/6) — the
--    app's profile email edit keeps its blob mirror only, until then.
-- ----------------------------------------------------------------------------
create or replace function public.users_protect_privileged_columns()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then return new; end if;  -- direct DB / service role (SQL Editor, migrations): not an API session; the guard constrains API callers only
  if public.is_admin() then return new; end if;
  if new.role is distinct from old.role
     or new.status is distinct from old.status
     or new.points_balance is distinct from old.points_balance
     or new.app_user_id is distinct from old.app_user_id
     or new.email is distinct from old.email
     or new.password_hash is distinct from old.password_hash
     or new.suspended_at is distinct from old.suspended_at
     or new.suspended_reason is distinct from old.suspended_reason then
    raise exception 'privileged user columns are admin-only';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_users_protect_privileged on public.users;
create trigger trg_users_protect_privileged before update on public.users
  for each row execute function public.users_protect_privileged_columns();


-- ----------------------------------------------------------------------------
-- 10) RPC award_points — the ONLY cross-user points write (Stage 4's
--     award RPC, pulled one stage early for points only)
--     Why an RPC at all: RLS lets a user write ONLY his own rows, but a
--     trip award is written by the DRIVER (or admin) FOR the passenger.
--     The RPC authorises the caller — admin, the recipient himself, or
--     the driver of the blob booking named by ref_id (read through the
--     SECURITY DEFINER's access to app_state) — inserts the ledger row
--     (the unique index makes a duplicate award impossible) and bumps
--     users.points_balance in the same transaction. Returns jsonb
--     {"balance": int, "awarded": bool} — a duplicate call inserts nothing
--     and returns {"balance": <current>, "awarded": false}, so the app can
--     tell a duplicate from a fresh award and align its blob mirror.
-- ----------------------------------------------------------------------------
create or replace function public.award_points(p_app_user_id text, p_delta int, p_reason text, p_ref_type text, p_ref_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_caller_app text;
  v_user_id uuid;
  v_balance int;
  v_booking jsonb;
  v_driver_app text;
  v_inserted boolean := false;
begin
  if p_delta is null or p_delta = 0 then raise exception 'delta must be non-zero'; end if;
  if p_ref_type not in ('welcome', 'trip') then raise exception 'unknown ref_type'; end if;
  select p.app_user_id into v_caller_app from public.profiles p where p.id = auth.uid();
  if v_caller_app is null then raise exception 'no profile for caller'; end if;

  if not (public.is_admin() or v_caller_app = p_app_user_id) then
    if p_ref_type = 'trip' and p_ref_id is not null then
      select a.state -> 'bookings' into v_booking from public.app_state a where a.id = 1;
      select b ->> 'driverId' into v_driver_app
        from jsonb_array_elements(coalesce(v_booking, '[]'::jsonb)) b
       where b ->> 'id' = p_ref_id;
      if v_driver_app is null or v_driver_app <> v_caller_app then
        raise exception 'not authorised to award points for this booking';
      end if;
    else
      raise exception 'not authorised to award points to another user';
    end if;
  end if;

  select u.id, u.points_balance into v_user_id, v_balance
    from public.users u where u.app_user_id = p_app_user_id;
  if v_user_id is null then raise exception 'unknown app_user_id'; end if;

  insert into public.points_log (user_id, delta, reason, ref_type, ref_id)
  values (v_user_id, p_delta, p_reason, p_ref_type, p_ref_id)
  on conflict (user_id, ref_type, ref_id) where ref_id is not null do nothing;
  if found then
    v_inserted := true;
    update public.users set points_balance = points_balance + p_delta where id = v_user_id
    returning points_balance into v_balance;
  end if;
  return jsonb_build_object('balance', v_balance, 'awarded', v_inserted);
end;
$$;

revoke all on function public.award_points(text, int, text, text, text) from public, anon;
grant execute on function public.award_points(text, int, text, text, text) to authenticated;


-- ----------------------------------------------------------------------------
-- 11) RPC ensure_my_identity_row(p_app_user_id, p_name, p_phone) — the
--     registration bridge. Stage 1 created NO auth.users trigger, so an
--     account that signs up through the app has no profiles row and no
--     users row (blob-only). The app calls this once its own blob record
--     exists; the RPC backfills the profiles row (role 'passenger'; a
--     later admin approval changes it) and the users row (id =
--     auth.uid() for new accounts; the 8 seed accounts already have
--     their demo-UUID rows, so the insert conflicts on app_user_id and
--     the existing row id is returned instead). The row's EMAIL always
--     comes from Auth (auth.users), never from the caller.
--     Verification: when the server blob already holds that user, the
--     blob email MUST match the Auth email (a caller claims only his own
--     record). When the blob does not hold the user yet — a registration
--     whose debounced push has not landed — the passed name/phone are
--     used instead, so the bridge never depends on push timing and the
--     register flow needs NO extra push (the v29 one-push-per-change
--     contract is preserved). ON CONFLICT DO NOTHING makes the call safe
--     to repeat on every identity load.
-- ----------------------------------------------------------------------------
create or replace function public.ensure_my_identity_row(p_app_user_id text, p_name text, p_phone text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text;
  v_blob_email text;
  v_phone text;
  v_name text;
  v_id uuid;
begin
  select u.email into v_email from auth.users u where u.id = auth.uid();
  if v_email is null then raise exception 'no auth user'; end if;
  select (b ->> 'email'), (b ->> 'phone'), (b ->> 'name')
    into v_blob_email, v_phone, v_name
    from public.app_state a, jsonb_array_elements(a.state -> 'users') b
   where a.id = 1 and b ->> 'id' = p_app_user_id;
  if v_blob_email is not null and lower(v_blob_email) <> lower(v_email) then
    raise exception 'email mismatch';
  end if;
  v_phone := coalesce(v_phone, p_phone, '');
  v_name := coalesce(nullif(v_name, ''), nullif(p_name, ''), split_part(v_email, '@', 1));
  insert into public.profiles (id, email, phone, role, app_user_id)
  values (auth.uid(), v_email, v_phone, 'passenger', p_app_user_id)
  on conflict (id) do nothing;
  insert into public.users (id, app_user_id, name, email, phone, role, status)
  values (auth.uid(), p_app_user_id, v_name, v_email, v_phone, 'passenger', 'active')
  on conflict (app_user_id) do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id from public.users where app_user_id = p_app_user_id;
  end if;
  return v_id;
end;
$$;

revoke all on function public.ensure_my_identity_row(text, text, text) from public, anon;
grant execute on function public.ensure_my_identity_row(text, text, text) to authenticated;


-- ----------------------------------------------------------------------------
-- 12) Defensive re-assert: no future table opens to anon by default
--    (Stage 2 revoked the schema.sql default-privilege grant; repeat here
--    so this file is safe to run on its own.)
-- ----------------------------------------------------------------------------
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on sequences from anon;


-- BEGIN GENERATED SEED (data/gen-stage3-sql.js) --
-- ---- GENERATED: users (UPDATE in place — seed.sql rows exist live) ----
update public.users set app_user_id = 'u-admin', role = 'admin', status = 'active', password_hash = null, dob = null, gender = null, photo_path = null, points_balance = 0, favorites = '[]'::jsonb, warnings = '[]'::jsonb, suspended_at = null, suspended_reason = null where email = 'admin@barq.jo';
update public.users set app_user_id = 'u-staff', role = 'staff', status = 'active', password_hash = null, dob = null, gender = null, photo_path = null, points_balance = 0, favorites = '[]'::jsonb, warnings = '[]'::jsonb, suspended_at = null, suspended_reason = null where email = 'staff@barq.jo';
update public.users set app_user_id = 'u-driver1', role = 'driver', status = 'active', password_hash = null, dob = null, gender = null, photo_path = null, points_balance = 0, favorites = '[]'::jsonb, warnings = '[]'::jsonb, suspended_at = null, suspended_reason = null where email = 'driver@barq.jo';
update public.users set app_user_id = 'u-driver2', role = 'driver', status = 'active', password_hash = null, dob = null, gender = null, photo_path = null, points_balance = 0, favorites = '[]'::jsonb, warnings = '[]'::jsonb, suspended_at = null, suspended_reason = null where email = 'driver2@barq.jo';
update public.users set app_user_id = 'u-driver3', role = 'driver', status = 'active', password_hash = null, dob = null, gender = null, photo_path = null, points_balance = 0, favorites = '[]'::jsonb, warnings = '[]'::jsonb, suspended_at = null, suspended_reason = null where email = 'driver3@barq.jo';
update public.users set app_user_id = 'u-driver4', role = 'passenger', status = 'active', password_hash = null, dob = null, gender = null, photo_path = null, points_balance = 0, favorites = '[]'::jsonb, warnings = '[]'::jsonb, suspended_at = null, suspended_reason = null where email = 'driver4@barq.jo';
update public.users set app_user_id = 'u-pass1', role = 'passenger', status = 'active', password_hash = null, dob = null, gender = null, photo_path = null, points_balance = 0, favorites = '[]'::jsonb, warnings = '[]'::jsonb, suspended_at = null, suspended_reason = null where email = 'passenger@barq.jo';
update public.users set app_user_id = 'u-pass2', role = 'passenger', status = 'active', password_hash = null, dob = null, gender = null, photo_path = null, points_balance = 0, favorites = '[]'::jsonb, warnings = '[]'::jsonb, suspended_at = null, suspended_reason = null where email = 'pass2@barq.jo';
-- ---- GENERATED: vehicles (UPDATE in place — seed.sql rows exist live) ----
update public.vehicles set owner_user_id = '33333333-3333-3333-3333-333333333333', make = 'هيونداي إلنترا', plate = '20-12345', year = 2019, capacity = 4 where plate = '20-12345';
update public.vehicles set owner_user_id = '44444444-4444-4444-4444-444444444444', make = 'كيا سيراتو', plate = '18-54321', year = 2018, capacity = 4 where plate = '18-54321';
update public.vehicles set owner_user_id = '55555555-5555-5555-5555-555555555555', make = 'تويوتا كورولا', plate = '22-98765', year = 2020, capacity = 4 where plate = '22-98765';
update public.vehicles set owner_user_id = '66666666-6666-6666-6666-666666666666', make = 'نيسان صني', plate = '15-11111', year = 2017, capacity = 4 where plate = '15-11111';
-- ---- GENERATED: driver_profiles (UPDATE in place — seed.sql rows exist live) ----
update public.driver_profiles set verification = 'approved', base_center_id = 'mafraq', vehicle_id = 'aaaaaaaa-0000-0000-0000-000000000001', zones_served = array['z-mgheer','z-manshieh']::text[], accepting = true, rating = 4.8, cliq_alias = 'DRIVER1', photo_path = null, accepts_parcels = true, max_parcel_size = 'large', max_parcel_weight_kg = null, localities_served = array[]::text[] where user_id = '33333333-3333-3333-3333-333333333333';
update public.driver_profiles set verification = 'approved', base_center_id = 'amman', vehicle_id = 'aaaaaaaa-0000-0000-0000-000000000002', zones_served = array['z-sweileh']::text[], accepting = true, rating = 4.5, cliq_alias = 'MKHALDI', photo_path = null, accepts_parcels = true, max_parcel_size = 'large', max_parcel_weight_kg = null, localities_served = array[]::text[] where user_id = '44444444-4444-4444-4444-444444444444';
update public.driver_profiles set verification = 'approved', base_center_id = 'irbid', vehicle_id = 'aaaaaaaa-0000-0000-0000-000000000003', zones_served = array['z-husun']::text[], accepting = true, rating = 4.2, cliq_alias = 'SAMERH', photo_path = null, accepts_parcels = true, max_parcel_size = 'large', max_parcel_weight_kg = null, localities_served = array[]::text[] where user_id = '55555555-5555-5555-5555-555555555555';
update public.driver_profiles set verification = 'pending', base_center_id = 'zarqa', vehicle_id = 'aaaaaaaa-0000-0000-0000-000000000004', zones_served = array[]::text[], accepting = false, rating = null, cliq_alias = null, photo_path = null, accepts_parcels = true, max_parcel_size = 'large', max_parcel_weight_kg = null, localities_served = array[]::text[] where user_id = '66666666-6666-6666-6666-666666666666';
-- ---- GENERATED: documents (UPDATE the 12 seed rows; INSERT the 4 missing insurance rows) ----
update public.documents set number = '9901012345', expiry_date = null, file_ref = null, status = 'approved' where driver_id = '33333333-3333-3333-3333-333333333333' and kind = 'national_id';
update public.documents set number = 'L-1001', expiry_date = '2027-05-01'::date, file_ref = null, status = 'approved' where driver_id = '33333333-3333-3333-3333-333333333333' and kind = 'driver_license';
update public.documents set number = null, expiry_date = '2027-03-01'::date, file_ref = null, status = 'approved' where driver_id = '33333333-3333-3333-3333-333333333333' and kind = 'vehicle_license';
insert into public.documents (driver_id, kind, number, expiry_date, file_ref, status) values ('33333333-3333-3333-3333-333333333333', 'other', null, null, null, 'approved') on conflict (driver_id, kind) do nothing;
update public.documents set number = '9902023456', expiry_date = null, file_ref = null, status = 'approved' where driver_id = '44444444-4444-4444-4444-444444444444' and kind = 'national_id';
update public.documents set number = 'L-1002', expiry_date = '2026-12-20'::date, file_ref = null, status = 'approved' where driver_id = '44444444-4444-4444-4444-444444444444' and kind = 'driver_license';
update public.documents set number = null, expiry_date = '2027-01-15'::date, file_ref = null, status = 'approved' where driver_id = '44444444-4444-4444-4444-444444444444' and kind = 'vehicle_license';
insert into public.documents (driver_id, kind, number, expiry_date, file_ref, status) values ('44444444-4444-4444-4444-444444444444', 'other', null, null, null, 'approved') on conflict (driver_id, kind) do nothing;
update public.documents set number = '9903034567', expiry_date = null, file_ref = null, status = 'approved' where driver_id = '55555555-5555-5555-5555-555555555555' and kind = 'national_id';
update public.documents set number = 'L-1003', expiry_date = '2027-08-01'::date, file_ref = null, status = 'approved' where driver_id = '55555555-5555-5555-5555-555555555555' and kind = 'driver_license';
update public.documents set number = null, expiry_date = '2027-06-01'::date, file_ref = null, status = 'approved' where driver_id = '55555555-5555-5555-5555-555555555555' and kind = 'vehicle_license';
insert into public.documents (driver_id, kind, number, expiry_date, file_ref, status) values ('55555555-5555-5555-5555-555555555555', 'other', null, null, null, 'approved') on conflict (driver_id, kind) do nothing;
update public.documents set number = '9904045678', expiry_date = null, file_ref = null, status = 'pending' where driver_id = '66666666-6666-6666-6666-666666666666' and kind = 'national_id';
update public.documents set number = 'L-1004', expiry_date = '2027-02-01'::date, file_ref = null, status = 'pending' where driver_id = '66666666-6666-6666-6666-666666666666' and kind = 'driver_license';
update public.documents set number = null, expiry_date = '2026-12-30'::date, file_ref = null, status = 'pending' where driver_id = '66666666-6666-6666-6666-666666666666' and kind = 'vehicle_license';
insert into public.documents (driver_id, kind, number, expiry_date, file_ref, status) values ('66666666-6666-6666-6666-666666666666', 'other', null, null, null, 'pending') on conflict (driver_id, kind) do nothing;
-- ---- GENERATED: subscriptions (UPDATE in place — seed.sql rows exist live) ----
update public.subscriptions set plan = 'monthly', price = 0, start_date = '2026-12-01'::date, end_date = '2027-01-01'::date, founding_free = true, status = 'active' where driver_id = '33333333-3333-3333-3333-333333333333';
update public.subscriptions set plan = 'monthly', price = 10, start_date = '2026-11-20'::date, end_date = '2026-12-20'::date, founding_free = false, status = 'active' where driver_id = '44444444-4444-4444-4444-444444444444';
update public.subscriptions set plan = 'monthly', price = 0, start_date = '2026-12-02'::date, end_date = '2027-01-02'::date, founding_free = true, status = 'active' where driver_id = '55555555-5555-5555-5555-555555555555';
-- END GENERATED SEED --
