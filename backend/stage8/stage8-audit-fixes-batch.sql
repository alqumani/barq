-- BARQ Stage 8 — the remaining audit fixes batch (app v40). Generated
-- file: the sections under backend/stage8/sections/ are the paste
-- source of truth (run them one/two at a time, verbatim, in filename
-- order). Idempotent: safe to re-run. s1 replaces reject_booking
-- (the no_driver outcome is computed server-side; the client flag is
-- ignored); s2 re-issues the users privileged-columns guard as
-- SECURITY INVOKER with an executor gate and adds warnings (M3/M8);
-- s3 adds the same guard to driver_profiles + documents (M2);
-- s4 drops the direct points_log INSERT path (L3); s5 sets the
-- identity bucket's size/MIME limits (L8); s6 creates the
-- parcels_pool view and removes the parcels pool clause (L4);
-- s7 adds settings.prohibited_terms and the server-side
-- prohibited-items screen in submit_parcel (L7). Money model and
-- pricing: untouched.


-- s1 — Stage 8 (audit M1): reject_booking no longer trusts the client's
-- p_no_driver flag. The Stage 6 s7 body let ANY eligible driver pass
-- p_no_driver = true and move ANY pending_dispatch booking — including
-- one never offered to him — straight to the terminal 'no_driver'
-- state, even while other eligible drivers had never seen it: a
-- one-call denial of service against the whole dispatch pool.
--
-- The new body is the Stage 6 s7 text with ONE change of logic: the
-- outcome is computed SERVER-SIDE. The caller is appended to
-- tried_driver_ids (as before), and the booking becomes 'no_driver'
-- ONLY when no other work-eligible driver remains untried — where
-- "work-eligible" is the server's own gate, the same primitives the
-- accept path uses: public.driver_can_work() (approved profile +
-- active account + active subscription) AND the driver's accepting
-- toggle on. The passenger himself never counts as a remaining
-- driver. In every other case the booking returns to
-- 'pending_dispatch' and stays claimable. The passenger notification
-- still fires only on a real no_driver outcome.
--
-- The p_no_driver parameter is KEPT in the signature (the shipped
-- clients send it, and the cutover must not break them) but is now
-- IGNORED — it is a vestigial client hint, never a decision input.
-- An admin who needs to force-close a request uses the existing
-- admin paths (cancel), not this RPC.
create or replace function public.reject_booking(p_booking text, p_no_driver boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_b record; v_status text; v_tried uuid[]; v_remaining boolean;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  if not public.driver_can_work(v_uid) then raise exception 'driver not eligible'; end if;
  select * into v_b from public.bookings where app_id = p_booking for update;
  if not found then raise exception 'no booking'; end if;
  if v_b.status not in ('pending_dispatch', 'assigned') then raise exception 'not open'; end if;
  if v_b.status = 'assigned' and v_b.driver_id <> v_uid then raise exception 'not yours'; end if;
  -- The caller's rejection is recorded first; the outcome is then a
  -- pure function of server state (p_no_driver is deliberately unused).
  v_tried := case when v_uid = any (v_b.tried_driver_ids) then v_b.tried_driver_ids
                  else array_append(v_b.tried_driver_ids, v_uid) end;
  v_remaining := exists (
    select 1 from public.driver_profiles dp
    where dp.accepting is true
      and dp.user_id <> v_uid
      and dp.user_id <> v_b.passenger_id
      and dp.user_id <> all (v_tried)
      and public.driver_can_work(dp.user_id)
  );
  v_status := case when v_remaining then 'pending_dispatch' else 'no_driver' end;
  update public.bookings set
    tried_driver_ids = v_tried,
    driver_id = null, status = v_status where id = v_b.id;
  if v_status = 'no_driver' then
    insert into public.notifications (user_id, text)
    values (v_b.passenger_id, '⚠️ للأسف لا يوجد سائق متاح حالياً لحجزك ' || p_booking || ' (' ||
      coalesce((select name from public.centers where id = v_b.from_center), v_b.from_center) || ' ← ' ||
      coalesce((select name from public.centers where id = v_b.to_center), v_b.to_center) ||
      ') — أعد المحاولة لاحقاً أو عدّل الموعد');
  end if;
  perform public.log_audit(v_app, 'رفض حجز', 'booking', p_booking, jsonb_build_object('status', v_status));
  return jsonb_build_object('booking_app_id', p_booking, 'status', v_status);
end;
$$;
revoke all on function public.reject_booking(text, boolean) from public, anon;
grant execute on function public.reject_booking(text, boolean) to authenticated;

-- s2 — Stage 8 (audit M3 + M8): the users privileged-columns guard,
-- re-issued with (a) `warnings` added to the protected set (M3) and
-- (b) an explicit, mechanism-based answer to the M8 question of how
-- SECURITY DEFINER RPCs legitimately write protected columns while
-- direct REST writes by the same human are blocked.
--
-- M8 TRACE (the evidence, all of it in the repo):
--   * Every legitimate non-admin points write to users.points_balance
--     happens INSIDE a SECURITY DEFINER RPC: award_points (Stage 7 s3)
--     and complete_booking (Stage 4 s7d). No client path writes the
--     column directly — the client's users-PATCH whitelist
--     (USER_PATCH_FIELDS in js/app.js) has never contained
--     points_balance; it carries name/phone/dob/gender/photo_path/
--     favorites/warnings only.
--   * The Stage 3 body of this guard keyed its decision ONLY on
--     auth.uid() / is_admin(). auth.uid() is a request-scoped GUC: it
--     still names the API caller inside a definer RPC (the RPCs' own
--     caller checks depend on exactly that, and they were verified
--     live in Stages 4–6). Read literally, the old text would raise
--     for the RPC-internal UPDATEs too — yet the recorded live
--     appendices (§41, §42) contain NO execution of a non-admin
--     points award against the live trigger at all (they are row
--     counts and read-only app checks), so the repo could neither
--     confirm nor refute the conflict. The guard's INTENT was never
--     in doubt; its MECHANISM was under-specified.
--   * Resolution: distinguish the two write classes by WHO EXECUTES
--     the UPDATE statement, not by who the end user is. This function
--     is re-issued as SECURITY INVOKER (the default — the Stage 3
--     body was SECURITY DEFINER, which masked the executor). Inside
--     an invoker trigger, current_user is the role executing the
--     UPDATE: 'authenticated' (or 'anon') for a direct PostgREST
--     table write, and the function owner ('postgres') for any
--     UPDATE issued inside a SECURITY DEFINER RPC — the same reason
--     definer RPC inserts into points_log were never stopped by its
--     RLS insert policy. Direct DB / service sessions are likewise
--     not end-user API roles. The guard therefore applies ONLY to
--     direct API writes, which is exactly the surface M2/M3/H2-style
--     attacks use, and definer RPC writes pass by construction.
--   * The historical auth.uid()-is-null bypass (the Stage 3 seed
--     incident fix, TEST_RESULTS §41) is kept as a second line: a
--     session with no JWT is not an API caller session.
--
-- M3: `warnings` joins the protected list. The only legitimate
-- warnings writer is the admin (the client's confirmWarn writes via
-- idPatchUserFields under an admin session — is_admin() passes);
-- a user clearing his own warnings by direct PATCH now raises.
create or replace function public.users_protect_privileged_columns()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;  -- definer-RPC writes (owner), direct DB / service sessions: not direct API writes; the guard constrains API callers only
  if auth.uid() is null then return new; end if;  -- no JWT: not an API session (Stage 3 seed-incident fix, kept)
  if public.is_admin() then return new; end if;
  if new.role is distinct from old.role
     or new.status is distinct from old.status
     or new.points_balance is distinct from old.points_balance
     or new.app_user_id is distinct from old.app_user_id
     or new.email is distinct from old.email
     or new.password_hash is distinct from old.password_hash
     or new.suspended_at is distinct from old.suspended_at
     or new.suspended_reason is distinct from old.suspended_reason
     or new.warnings is distinct from old.warnings then
    raise exception 'privileged user columns are admin-only';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_users_protect_privileged on public.users;
create trigger trg_users_protect_privileged before update on public.users
  for each row execute function public.users_protect_privileged_columns();

-- s3 — Stage 8 (audit M2): privileged-column guards for
-- driver_profiles and documents, on the same pattern as the users
-- guard (s2 — SECURITY INVOKER + executor gate + admin pass).
--
-- Until now the Stage 3 owner-update policies let a driver rewrite
-- his OWN row wholesale: a pending applicant could set
-- verification = 'approved' and rating = 5 on himself, and set his
-- documents' status = 'approved' — no admin review anywhere, while
-- the admin UI reads exactly those fields as the review outcome.
-- (Full self-approval was still fenced elsewhere — subscriptions
-- are admin/RPC-written and profiles.role changes only via admin
-- RPCs — but the forged verification/rating/document states were
-- real, and dispatch reads verification.)
--
-- Protected columns:
--   driver_profiles: verification, rating, rating_count.
--     Legitimate writers: admin_approve_driver (definer RPC — passes
--     via the executor gate), rate_booking (definer RPC — same),
--     and an admin's direct write (is_admin). Everything the driver
--     legitimately edits himself — accepting, zones_served,
--     base_center_id, cliq_alias, parcel preferences, photo_path —
--     is NOT in the list and keeps working.
--   documents: status (the review outcome).
--     number / expiry_date / file_ref are the driver's own uploads
--     and stay self-writable.
create or replace function public.driver_profiles_protect_privileged_columns()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;  -- definer-RPC writes (owner), direct DB / service sessions: not direct API writes
  if auth.uid() is null then return new; end if;  -- no JWT: not an API session
  if public.is_admin() then return new; end if;
  if new.verification is distinct from old.verification
     or new.rating is distinct from old.rating
     or new.rating_count is distinct from old.rating_count then
    raise exception 'privileged driver profile columns are admin-only';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_driver_profiles_protect_privileged on public.driver_profiles;
create trigger trg_driver_profiles_protect_privileged before update on public.driver_profiles
  for each row execute function public.driver_profiles_protect_privileged_columns();

create or replace function public.documents_protect_privileged_columns()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;  -- definer-RPC writes (owner), direct DB / service sessions: not direct API writes
  if auth.uid() is null then return new; end if;  -- no JWT: not an API session
  if public.is_admin() then return new; end if;
  if new.status is distinct from old.status then
    raise exception 'privileged document columns are admin-only';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_documents_protect_privileged on public.documents;
create trigger trg_documents_protect_privileged before update on public.documents
  for each row execute function public.documents_protect_privileged_columns();

-- s4 — Stage 8 (audit L3): points_log loses its direct INSERT path.
-- The Stage 3 policy points_log_insert_own let any signed-in user
-- insert ledger rows for himself with any delta/reason/reference.
-- The balance itself was never at risk (the trigger + RPCs own it),
-- but the ledger is the points audit trail — a user could pad his
-- own history with plausible-looking award rows and the trail stops
-- being evidence.
--
-- Verified before closing: the client NEVER inserts into points_log
-- directly (js/app.js only GETs it, in loadIdentityData; every write
-- arrives via award_points / complete_booking, both SECURITY
-- DEFINER — owner writes, unaffected by the policy drop or the
-- grant revoke, exactly as their inserts already bypass the
-- caller-scoped insert policy today: complete_booking's driver
-- inserts a row for the PASSENGER, which points_log_insert_own
-- never permitted in the first place).
drop policy if exists points_log_insert_own on public.points_log;
revoke insert on table public.points_log from authenticated;

-- s5 — Stage 8 (audit L8): the private identity bucket gains
-- server-side size and type limits. Stage 3 created barq-identity
-- with no file_size_limit and no allowed_mime_types: the object
-- policies correctly confine a user to his own <auth-uuid>/ prefix,
-- but a direct Storage API upload under that prefix could be any
-- size and any type (the app re-encodes photos to JPEG, but the API
-- path does not go through the app).
--
-- Limits: 5 MiB per object (identity photos/documents are re-encoded
-- JPEGs in the app — far below this), and the document types the
-- identity flow actually carries: JPEG / PNG / WebP images + PDF.
update storage.buckets
set file_size_limit = 5242880,
    allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
where id = 'barq-identity';

-- s6 — Stage 8 (audit L4): pool parcels stop broadcasting the
-- recipient's name and phone to every approved driver.
--
-- Until now the parcels SELECT policy (Stage 6 s6) had a pool
-- clause — any approved driver reads a pending unassigned parcel's
-- FULL row, recipient_name and recipient_phone included — because
-- the driver's claim list is built from that read. The owner's
-- model keeps phone numbers visible BETWEEN THE PARTIES of a job;
-- broadcasting the recipient's contact to the whole driver pool
-- before anyone has taken the job is wider than that model.
--
-- Two moves, together:
--   1. The parcels table policy loses its pool clause (back to the
--      Stage 4 parties shape, with the Stage 6 staff widening kept):
--      a driver's direct table reads now return only parcels he
--      sent or is assigned to.
--   2. A dedicated pool view, public.parcels_pool, becomes the ONLY
--      pre-assignment read. It exposes the columns the claim list
--      needs (route, size/weight, description, category, sender
--      NAME — shown in the intake list by design) and omits
--      recipient_name / recipient_phone entirely: the fields are
--      not in the view, so no client of any kind can read them
--      pre-assignment. The view runs as its owner (the default —
--      security_invoker is NOT set) so the parcels RLS does not
--      re-filter it; the gate is the view's own WHERE
--      (unassigned + pending + public.is_driver()) plus the
--      authenticated-only grant. After claim_parcel assigns the
--      parcel, it leaves the view (driver_id no longer null) and
--      the assigned driver reads the full row — recipient included —
--      from the table, as the parties model intends.
create or replace view public.parcels_pool as
select p.id, p.app_id, p.sender_id, p.driver_id,
       p.from_center, p.to_center, p.pickup_zone_id, p.delivery_zone_id,
       p.pickup_path, p.delivery_path, p.pickup_locality, p.delivery_locality,
       p.size, p.weight_kg, p.description, p.category, p.status,
       p.pickup_proof, p.delivery_proof, p.price_snapshot, p.sender_name,
       p.reject_reason, p.rejected_by, p.rejected_at, p.photo_name, p.client_key
from public.parcels p
where p.driver_id is null and p.status = 'pending' and public.is_driver();

comment on view public.parcels_pool is
  'Stage 8 (audit L4): the driver pool read for unassigned pending parcels. Recipient name/phone are NOT columns of this view — they reach a driver only after assignment, via the parcels table row he is a party to.';

revoke all on public.parcels_pool from anon;
grant select on public.parcels_pool to authenticated;

alter table public.parcels enable row level security;
drop policy if exists parcels_read_parties_admin on public.parcels;
create policy parcels_read_parties_admin on public.parcels
  for select to authenticated
  using (public.is_admin() or public.is_staff() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and (u.id = parcels.sender_id or u.id = parcels.driver_id)));
revoke all on table public.parcels from anon;
revoke insert, update, delete on table public.parcels from authenticated;

notify pgrst, 'reload schema';

-- s7 — Stage 8 (audit L7): the prohibited-items screen gains a
-- server side. Until now the banned-terms check lived only in the
-- client (js/pricing.js validateParcelDescription, a substring
-- match over PROHIBITED_KEYWORDS): anyone calling submit_parcel
-- directly skipped it entirely.
--
-- The list moves to the settings row as an admin-editable jsonb
-- array (public.settings.prohibited_terms), seeded with EXACTLY the
-- client's current list so the behaviour users already see does not
-- change: same terms, same substring semantics, description only
-- (the client never screened the category either). An admin edits
-- the array in the settings row and both layers follow — the client
-- keeps its local copy as the instant-feedback layer; this RPC is
-- the enforcing one.
--
-- The submit_parcel body below is the Stage 7 s1 text verbatim
-- plus the screen (marked STAGE 8): the check runs after the
-- description-required validation and before pricing/insertion,
-- and a hit raises — the client's reject path shows its generic
-- "check the data" alert, and nothing is written.
alter table public.settings add column if not exists prohibited_terms jsonb
  not null default '["أسلحة","سلاح","مخدرات","متفجرات","مواد قابلة للاشتعال","قابلة للاشتعال","ذخيرة","كحول مهرب","أعضاء بشرية"]'::jsonb;

create or replace function public.submit_parcel(p_from text, p_to text, p_pz text, p_dz text, p_pk text, p_dk text, p_size text, p_weight numeric, p_desc text, p_cat text, p_rname text, p_rphone text, p_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_pid uuid; v_aid text; v_price jsonb; v_pick text; v_del text;
  v_terms jsonb; v_term text;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  if p_from is null or p_to is null or p_from = p_to then raise exception 'bad route'; end if;
  if coalesce(p_size, 'small') not in ('small', 'medium', 'large') then raise exception 'bad size'; end if;
  if p_desc is null or btrim(p_desc) = '' then raise exception 'description required'; end if;
  -- STAGE 8 (audit L7): server-side prohibited-items screen — the
  -- settings list, substring match, mirroring the client check.
  select s.prohibited_terms into v_terms from public.settings s where s.id = 1;
  if v_terms is not null and jsonb_typeof(v_terms) = 'array' then
    for v_term in select jsonb_array_elements_text(v_terms) loop
      if v_term <> '' and position(v_term in p_desc) > 0 then
        raise exception 'prohibited item: %', v_term;
      end if;
    end loop;
  end if;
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
    recipient_name, recipient_phone, status, price_snapshot, app_id, client_key, sender_name)
  values (v_uid, p_from, p_to, p_pz, p_dz,
    case when p_pk is null then null else jsonb_build_object('key', p_pk) end,
    case when p_dk is null then null else jsonb_build_object('key', p_dk) end,
    coalesce(p_size, 'small'), p_weight, p_desc, p_cat, p_rname, p_rphone,
    'pending', v_price, gen_random_uuid()::text, p_key,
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

