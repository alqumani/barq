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
