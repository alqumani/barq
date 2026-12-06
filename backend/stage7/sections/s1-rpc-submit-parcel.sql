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
