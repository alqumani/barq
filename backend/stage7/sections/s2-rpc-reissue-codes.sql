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
