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
