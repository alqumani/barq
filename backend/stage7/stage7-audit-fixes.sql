-- BARQ Stage 7 — audit fixes H1 + H2 (app v39). Generated file: the
-- sections under backend/stage7/sections/ are the paste source of
-- truth (run them one/two at a time, verbatim, in filename order).
-- Idempotent: safe to re-run. s1 replaces submit_parcel (no parcels
-- delivery-code mirror write) and relaxes the legacy NOT NULL on the
-- mirror column; s2 replaces reissue_parcel_codes (no mirror update);
-- s3 replaces award_points (self-service = the caller's own welcome
-- award only, amount + reference forced server-side); s4 drops the
-- mirror column. Money model and pricing: untouched.


-- s1 — Stage 7 (audit H1): submit_parcel stops writing the delivery-code
-- MIRROR on public.parcels. The body is the Stage 4 s6b text verbatim
-- except the parcels INSERT no longer names the delivery_code column:
-- the generated codes live ONLY in public.parcel_codes (Stage 4 s3d/s4b —
-- readable by the sender and admins, never by drivers). deliver_parcel
-- (Stage 4 s7c, amended by Stage 5 s5b) already validates the presented
-- code against parcel_codes and never read the mirror; the mirror existed
-- only so the pre-Stage-7 client could show the sender his delivery code
-- after a reload, at the price of exposing it to the assigned driver
-- through the parcels row he may read (RLS is row-level, not column).
-- The v39 client reads the codes from parcel_codes instead.
--
-- Sequencing guard: the legacy mirror column is NOT NULL (schema.sql
-- origin). The replacement INSERT below omits it, so the constraint is
-- relaxed at the end of THIS section — every intermediate state of the
-- cutover stays valid — and s4 drops the column outright.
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

-- The mirror column is legacy NOT NULL; the INSERT above no longer
-- supplies it. Relax the constraint NOW so no intermediate cutover
-- state can fail a parcel submission; s4 drops the column entirely.
alter table public.parcels alter column delivery_code drop not null;

-- s2 — Stage 7 (audit H1): reissue_parcel_codes stops updating the
-- delivery-code MIRROR on public.parcels. The body is the Stage 5 s5
-- text verbatim except the `update public.parcels set delivery_code`
-- line is gone: the fresh codes are written ONLY to public.parcel_codes
-- (sender/admin-readable per Stage 4 s4b RLS). Admin-only, attempts
-- reset, codes never written to audit_log — all unchanged.
create or replace function public.reissue_parcel_codes(p_parcel text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_p record; v_pick text; v_del text;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  select * into v_p from public.parcels where app_id = p_parcel for update;
  if not found then raise exception 'no parcel'; end if;
  if v_p.status not in ('pending', 'assigned', 'picked_up', 'in_transit') then raise exception 'parcel closed'; end if;
  loop
    v_pick := lpad(floor(random() * 9000 + 1000)::int::text, 4, '0');
    v_del := lpad(floor(random() * 9000 + 1000)::int::text, 4, '0');
    exit when v_pick <> v_del;
  end loop;
  update public.parcel_codes set pickup_code = v_pick, delivery_code = v_del,
    pickup_attempts = 0, delivery_attempts = 0 where parcel_id = v_p.id;
  perform public.log_audit(v_app, 'إعادة إصدار رموز أمانة', 'parcel', p_parcel, '{}'::jsonb);
  return jsonb_build_object('parcel_app_id', p_parcel, 'pickup_code', v_pick, 'delivery_code', v_del);
end;
$$;
revoke all on function public.reissue_parcel_codes(text) from public, anon;
grant execute on function public.reissue_parcel_codes(text) to authenticated;

-- s3 — Stage 7 (audit H2): award_points can no longer mint points.
-- The Stage 6 body let any signed-in caller award HIMSELF any delta
-- with any reference: the points_log unique index only stops the SAME
-- (user, ref_type, ref_id) repeating, and a NULL ref_id sits outside
-- the index entirely — unlimited self-award by direct RPC call.
--
-- The new body splits the two callers:
--   * ADMIN keeps the full Stage 6 ability: any target, any non-zero
--     delta, any ref_type/ref (the idempotency insert still applies).
--   * A NON-ADMIN may only claim his own WELCOME award: p_ref_type
--     must be 'welcome', the target must be himself, and both the
--     amount and the reference are FORCED server-side — the amount is
--     settings.welcome_points (Stage 2; the value the admin configures)
--     and the reference is the caller's own users.id, so the unique
--     index makes the award once-ever regardless of what the client
--     sends. p_delta and p_ref_id from a non-admin are ignored
--     entirely. A configured amount of 0 (or less) awards nothing and
--     returns the current balance with awarded = false.
--   * Trip points are NOT self-service any more: complete_booking
--     already writes them server-side (Stage 4 s7d), and the client's
--     trip award call is a display mirror only ({skipRpc:true}).
-- Every other non-admin call raises. Signature and the
-- {balance, awarded} return shape are unchanged, so the v39 client's
-- registration welcome call needs no change.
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
  v_inserted boolean := false;
  v_delta int;
  v_ref_type text;
  v_ref_id text;
begin
  if p_ref_type not in ('welcome', 'trip') then raise exception 'unknown ref_type'; end if;
  select p.app_user_id into v_caller_app from public.profiles p where p.id = auth.uid();
  if v_caller_app is null then raise exception 'no profile for caller'; end if;

  select u.id, u.points_balance into v_user_id, v_balance
    from public.users u where u.app_user_id = p_app_user_id;
  if v_user_id is null then raise exception 'unknown app_user_id'; end if;

  if public.is_admin() then
    if p_delta is null or p_delta = 0 then raise exception 'delta must be non-zero'; end if;
    v_delta := p_delta; v_ref_type := p_ref_type; v_ref_id := p_ref_id;
  else
    if v_caller_app <> p_app_user_id then raise exception 'not authorised to award points to another user'; end if;
    if p_ref_type <> 'welcome' then raise exception 'only the welcome award is self-service'; end if;
    select s.welcome_points into v_delta from public.settings s where s.id = 1;
    if v_delta is null then raise exception 'settings missing'; end if;
    v_ref_type := 'welcome'; v_ref_id := v_user_id::text;
    if v_delta <= 0 then
      return jsonb_build_object('balance', v_balance, 'awarded', false);
    end if;
  end if;

  insert into public.points_log (user_id, delta, reason, ref_type, ref_id)
  values (v_user_id, v_delta, p_reason, v_ref_type, v_ref_id)
  on conflict (user_id, ref_type, ref_id) where ref_id is not null do nothing;
  if found then
    v_inserted := true;
    update public.users set points_balance = points_balance + v_delta where id = v_user_id
    returning points_balance into v_balance;
  end if;
  return jsonb_build_object('balance', v_balance, 'awarded', v_inserted);
end;
$$;

revoke all on function public.award_points(text, int, text, text, text) from public, anon;
grant execute on function public.award_points(text, int, text, text, text) to authenticated;

-- s4 — Stage 7 (audit H1): DROP the delivery-code mirror column.
-- Runs AFTER s1/s2 (the only two writers of the mirror are already
-- replaced) — nothing reads the column: deliver_parcel validates
-- against public.parcel_codes (Stage 4 s7c / Stage 5 s5b), and the
-- v39 client takes both codes from parcel_codes. The code values
-- themselves are NOT lost: every live parcel's codes remain in
-- parcel_codes, which is now the single source. Idempotent.
alter table public.parcels drop column if exists delivery_code;
