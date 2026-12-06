-- ============================================================================
-- BARQ — Stage 1: Supabase Auth + lock the app_state blob behind RPCs
-- ============================================================================
-- Run ONCE in the Supabase SQL Editor (project ugrpfxakunipipmkvhsd).
-- The whole file is IDEMPOTENT: every object is created with IF NOT EXISTS /
-- CREATE OR REPLACE, every policy is dropped before it is created, and the
-- revokes/grants can be re-applied safely. Running it twice changes nothing
-- the second time.
--
-- WHAT THIS STAGE DOES (audit §14, Stage 1):
--   1. public.profiles — one row per Supabase Auth user, carrying the BARQ
--      role. This is the server-side role source the later stages' RLS
--      policies read; the client can no longer invent its own role.
--   2. public.app_state_history — an archive of every previous blob state,
--      written ONLY by the push_state RPC (and the owner). No API role can
--      read or write it: it is the rollback/audit trail for the blob era.
--   3. RPCs pull_state() / push_state() — the ONLY way the app reads or
--      writes the app_state blob from now on. Both are SECURITY DEFINER and
--      granted to the `authenticated` role only: no JWT, no state.
--      push_state enforces the v29 revision contract SERVER-SIDE (base
--      rev + base updated_at must match, else conflict) and archives the
--      previous state before every successful overwrite.
--   4. RPC email_for_phone() — resolves a phone number to the account email
--      so the login form can keep accepting "email OR phone" while Auth
--      itself only knows emails.
--   5. app_state is locked: the permissive demo policy is dropped and ALL
--      direct table privileges are revoked from anon and authenticated.
--   6. The notifications table (schema.sql §Notifications) is created — the
--      Stage 0 reconciliation proved it was never run live (PGRST205).
--
-- WHAT THIS STAGE DELIBERATELY DOES NOT DO:
--   * The OTHER 17 tables keep their existing demo_anon_all policies and
--     grants for now. They are not read or written by the current app build
--     (everything flows through the blob); each migrates to per-role RLS in
--     its own stage (audit §14, Stages 2–5). Tightening them here, before
--     anything uses them, is safe to defer — tightening app_state cannot be
--     deferred, because the blob is the live data.
--   * No Auth users are created here. SQL cannot create auth.users rows
--     safely (password hashing belongs to the Auth service); the 8 existing
--     accounts are created by hand in the dashboard — see the mapping note
--     and the INSERT template at the END of this file.
-- ============================================================================


-- ----------------------------------------------------------------------------
-- 1) public.profiles — Auth user -> BARQ role
-- ----------------------------------------------------------------------------
-- role is constrained to the four BARQ roles. app_user_id is the id of the
-- matching user record inside the app_state blob (u-admin, u-driver1, ...) so
-- Stage 3 can join the two worlds when identity migrates out of the blob.
create table if not exists public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  email       text not null,
  phone       text,
  role        text not null default 'passenger'
              check (role in ('admin', 'staff', 'driver', 'passenger')),
  app_user_id text,
  created_at  timestamptz not null default now()
);

-- Lookup paths used by email_for_phone() and by admin tooling.
create unique index if not exists idx_profiles_email on public.profiles (lower(email));
create index if not exists idx_profiles_phone on public.profiles (phone);
create index if not exists idx_profiles_app_user on public.profiles (app_user_id);

alter table public.profiles enable row level security;

-- is_admin(): the single helper later policies use. SECURITY DEFINER so the
-- policy on profiles can consult profiles itself without recursing into RLS.
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'admin'
  );
$$;

-- A signed-in user may read his OWN profile row; admins may read all rows.
-- There are deliberately NO insert/update/delete policies for anon or
-- authenticated in this stage: profile rows are written by the owner
-- (dashboard/SQL, which bypasses RLS) and, from Stage 3 on, by definer RPCs.
drop policy if exists profiles_read_own on public.profiles;
create policy profiles_read_own on public.profiles
  for select to authenticated
  using (id = auth.uid());

drop policy if exists profiles_read_admin on public.profiles;
create policy profiles_read_admin on public.profiles
  for select to authenticated
  using (public.is_admin());

-- Belt and braces: schema.sql granted CRUD on ALL tables to both API roles.
-- profiles must not be writable (or even readable beyond the policies above)
-- through raw table privileges.
revoke all on table public.profiles from anon;
revoke insert, update, delete on table public.profiles from authenticated;


-- ----------------------------------------------------------------------------
-- 2) public.app_state_history — append-only archive of previous blob states
-- ----------------------------------------------------------------------------
-- push_state() inserts the PREVIOUS (state, rev, updated_at) here before
-- every successful overwrite, so any blob-era write can be rolled back and
-- audited. RLS is enabled with NO policies at all: anon and authenticated
-- are denied by default; only the owner (SQL editor) and the SECURITY
-- DEFINER push_state function can touch it.
create table if not exists public.app_state_history (
  id          bigserial primary key,
  state       jsonb,
  rev         int,
  updated_at  timestamptz,
  archived_at timestamptz not null default now()
);

alter table public.app_state_history enable row level security;

revoke all on table public.app_state_history from anon, authenticated;
revoke all on sequence public.app_state_history_id_seq from anon, authenticated;


-- ----------------------------------------------------------------------------
-- 3) RPC pull_state() — the only read path for the blob (authenticated only)
-- ----------------------------------------------------------------------------
-- Returns the single app_state row (id = 1) in the shape the client already
-- understands: the blob, its revision (state.rev, 0 when absent/NULL), and
-- the row's updated_at — the client's base for its next push_state call.
-- Returns ZERO rows when the app_state row itself is missing.
create or replace function public.pull_state()
returns table (state jsonb, rev int, updated_at timestamptz)
language sql
security definer
set search_path = public
as $$
  select a.state,
         coalesce((a.state ->> 'rev')::int, 0) as rev,
         a.updated_at
  from public.app_state a
  where a.id = 1;
$$;

revoke all on function public.pull_state() from public, anon;
grant execute on function public.pull_state() to authenticated;


-- ----------------------------------------------------------------------------
-- 4) RPC push_state(p_state, p_rev, p_updated_at) — the only write path
-- ----------------------------------------------------------------------------
-- THE CONTRACT (the client depends on exactly this):
--   IN : p_state     — the full new blob the client wants to store.
--        p_rev       — the revision the client's state is BASED ON (the rev
--                      it loaded with its last pull / successful push).
--        p_updated_at— the updated_at of that same base revision.
--   OUT: one row (state, rev, updated_at, conflict):
--        conflict = false — the write landed. The returned row is the row
--                      as stored: its blob carries rev = p_rev + 1 (the
--                      function stamps it — a client cannot forge a rev)
--                      and updated_at is the DB-set value (the existing
--                      trg_app_state_updated trigger). The client adopts
--                      (rev, updated_at) as its new base.
--        conflict = true  — the write was REJECTED because the row moved
--                      first (stored rev <> p_rev OR stored updated_at <>
--                      p_updated_at). NOTHING was written and NOTHING was
--                      archived. The returned row is the CURRENT stored
--                      row, so the client can adopt it immediately (the
--                      v29 behaviour: adopt remote, never merge blindly).
--   Special cases (mirroring the v29 client bridge they replace):
--        * app_state row missing entirely -> it is inserted (the old
--          PK-guarded first-write path), conflict = false.
--        * row exists with state NULL (fresh DB) -> the ONLY unconditional
--          write (seed protection): the write lands with rev = p_rev + 1,
--          conflict = false. No archive row is written (there is no
--          previous state to archive).
--        * p_updated_at NULL while a non-NULL state exists -> conflict
--          (a client with no base may never overwrite real data).
--   On every successful overwrite of a non-NULL state, the PREVIOUS
--   (state, rev, updated_at) is first archived into app_state_history.
--   Writers are serialised with SELECT ... FOR UPDATE on the single row.
create or replace function public.push_state(p_state jsonb, p_rev int, p_updated_at timestamptz)
returns table (state jsonb, rev int, updated_at timestamptz, conflict boolean)
language plpgsql
security definer
set search_path = public
as $$
declare
  cur_state   jsonb;
  cur_rev     int;
  cur_updated timestamptz;
  new_state   jsonb;
  new_updated timestamptz;
begin
  select a.state, a.updated_at
    into cur_state, cur_updated
    from public.app_state a
   where a.id = 1
     for update;

  if not found then
    -- No row at all: first write ever.
    new_state := jsonb_set(coalesce(p_state, '{}'::jsonb), '{rev}', to_jsonb(p_rev + 1), true);
    insert into public.app_state (id, state)
    values (1, new_state)
    returning app_state.updated_at into new_updated;
    return query select new_state, p_rev + 1, new_updated, false;
    return;
  end if;

  if cur_state is null then
    -- Fresh DB (row pre-created by schema.sql with state NULL): seed write.
    new_state := jsonb_set(coalesce(p_state, '{}'::jsonb), '{rev}', to_jsonb(p_rev + 1), true);
    update public.app_state
       set state = new_state
     where id = 1
    returning app_state.updated_at into new_updated;
    return query select new_state, p_rev + 1, new_updated, false;
    return;
  end if;

  cur_rev := coalesce((cur_state ->> 'rev')::int, 0);

  if cur_rev is distinct from p_rev or cur_updated is distinct from p_updated_at then
    -- The row moved first: reject, write nothing, hand back the current row.
    return query select cur_state, cur_rev, cur_updated, true;
    return;
  end if;

  -- Success path: archive the previous state BEFORE overwriting it.
  insert into public.app_state_history (state, rev, updated_at)
  values (cur_state, cur_rev, cur_updated);

  new_state := jsonb_set(p_state, '{rev}', to_jsonb(p_rev + 1), true);
  update public.app_state
     set state = new_state
   where id = 1
  returning app_state.updated_at into new_updated;

  return query select new_state, p_rev + 1, new_updated, false;
end;
$$;

revoke all on function public.push_state(jsonb, int, timestamptz) from public, anon;
grant execute on function public.push_state(jsonb, int, timestamptz) to authenticated;


-- ----------------------------------------------------------------------------
-- 5) RPC email_for_phone(p_phone) — phone-number login support
-- ----------------------------------------------------------------------------
-- Auth signs users in by EMAIL only, but the BARQ login form has always
-- accepted "email OR phone". This function resolves an exact phone number
-- to the account's email so the client can then sign in with it.
--
-- ENUMERATION TRADE-OFF (accepted, documented): the function is granted to
-- anon because it must run BEFORE sign-in. Anyone who already knows a
-- user's exact phone number can learn which email that number is
-- registered with. It returns nothing else (no name, no role, no partial
-- matches), and phone numbers are the app's public contact identifiers by
-- design in BARQ (drivers and passengers see each other's numbers). If this
-- ever becomes unacceptable, the alternative is a rate-limited Edge
-- Function with CAPTCHA — noted here so the decision is on record.
--
-- Matching is format-tolerant exactly like the app's own waNumber()
-- normalisation: both sides are reduced to a canonical digits key
-- (9627XXXXXXXX) so 077…, +962 77…, 00962… and 7… forms all match.
create or replace function public.email_for_phone(p_phone text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  with key as (
    select case
             when d like '00%'  then substr(d, 3)
             when d like '962%' then d
             when d like '0%'   then '962' || substr(d, 2)
             when length(d) = 9 and d like '7%' then '962' || d
             else d
           end as k
      from (select regexp_replace(coalesce(p_phone, ''), '\D', '', 'g') as d) s
  )
  select p.email
    from public.profiles p, key
   where case
           when regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') like '00%'
             then substr(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), 3)
           when regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') like '962%'
             then regexp_replace(coalesce(p.phone, ''), '\D', '', 'g')
           when regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') like '0%'
             then '962' || substr(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), 2)
           when length(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g')) = 9
            and regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') like '7%'
             then '962' || regexp_replace(coalesce(p.phone, ''), '\D', '', 'g')
           else regexp_replace(coalesce(p.phone, ''), '\D', '', 'g')
         end = key.k
     and key.k <> ''
   limit 1;
$$;

revoke all on function public.email_for_phone(text) from public;
grant execute on function public.email_for_phone(text) to anon, authenticated;


-- ----------------------------------------------------------------------------
-- 6) Lock app_state: no direct table access for API roles any more
-- ----------------------------------------------------------------------------
-- From now on the blob is reachable ONLY through pull_state()/push_state()
-- above (which are SECURITY DEFINER and therefore bypass these revokes as
-- the function owner). The old stage-1 bridge's direct GET/PATCH/POST on
-- /rest/v1/app_state will fail with 401/403 after this runs — that is the
-- point: the v33 app build must be deployed together with this SQL.
drop policy if exists demo_anon_all on public.app_state;

revoke all on table public.app_state from anon;
revoke all on table public.app_state from authenticated;


-- ----------------------------------------------------------------------------
-- 7) notifications table — the schema.sql section that was never run live
-- ----------------------------------------------------------------------------
-- Verbatim from backend/schema.sql (§Notifications + its index + RLS
-- enable), adjusted only to be idempotent in this file. NOTE: like the
-- other 17 not-yet-migrated tables it keeps the demo policy from
-- schema.sql for now — nothing in the current app reads or writes this
-- table (in-app notifications live inside the blob); it gets per-role
-- policies in its own migration stage, together with the tables it joins.
create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  text text not null,
  read boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists idx_notifications_user on public.notifications(user_id, created_at);

alter table public.notifications enable row level security;

drop policy if exists demo_anon_all on public.notifications;
create policy demo_anon_all on public.notifications
  for all to anon, authenticated
  using (true) with check (true);


-- ============================================================================
-- 8) MAPPING NOTE + FOLLOW-UP INSERT — the 8 existing accounts
-- ============================================================================
-- The live blob (Stage 0 snapshot, rev 32) contains exactly 8 accounts.
-- Their blob-era PLAINTEXT passwords are compromised by design (they were
-- readable by anyone with the anon key) and are NOT imported anywhere.
-- Instead, per audit §14 Stage 1 item 6:
--
--   STEP 1 (dashboard, by hand): Authentication -> Users -> Add user, once
--     per account below, with the account's email and a NEW RANDOM password
--     (generate one per account; do not reuse the old demo passwords).
--     Tick "Auto Confirm User" (email confirmations are OFF for the closed
--     test — see the runbook). Each owner then gets in via the app's
--     «نسيت كلمة المرور؟» recovery flow, which is the forced reset.
--   STEP 2 (SQL editor): run the INSERT below, replacing each <uuid-...>
--     placeholder with the Auth user id shown in the dashboard for that
--     email. app_user_id is the blob-era id, so the app can link the Auth
--     identity to the existing blob record (it stamps users.authId on
--     first sign-in).
--
--   Role mapping note: the blob stores role 'user' for everyone except the
--   admin/staff pair; the profiles role reflects the account's CURRENT
--   function. u-driver4's driver application is still PENDING approval, so
--   his profiles role is 'passenger' until an admin approves him (Stage 3
--   keeps the two in sync); the approved drivers are 'driver'.
--
-- insert into public.profiles (id, email, phone, role, app_user_id) values
--   ('<uuid-admin>',    'admin@barq.jo',     '0790000000', 'admin',     'u-admin'),
--   ('<uuid-staff>',    'staff@barq.jo',     '0790000010', 'staff',     'u-staff'),
--   ('<uuid-driver1>',  'driver@barq.jo',    '0771111111', 'driver',    'u-driver1'),
--   ('<uuid-driver2>',  'driver2@barq.jo',   '0772222222', 'driver',    'u-driver2'),
--   ('<uuid-driver3>',  'driver3@barq.jo',   '0773333333', 'driver',    'u-driver3'),
--   ('<uuid-driver4>',  'driver4@barq.jo',   '0774444444', 'passenger', 'u-driver4'),
--   ('<uuid-pass1>',    'passenger@barq.jo', '0785555555', 'passenger', 'u-pass1'),
--   ('<uuid-pass2>',    'pass2@barq.jo',     '0786666666', 'passenger', 'u-pass2')
-- on conflict (id) do update
--   set email = excluded.email, phone = excluded.phone,
--       role = excluded.role, app_user_id = excluded.app_user_id;
-- ============================================================================
