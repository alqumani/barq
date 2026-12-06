-- s1 — Stage 21 (E2E campaign fixes): cancel_booking re-issued from
-- its latest live body (Stage 13 s6) with ONE marked delta (21-a):
-- the ownership check becomes NULL-safe. Nothing else changes.
--
create or replace function public.cancel_booking(p_booking text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_b record;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  select * into v_b from public.bookings where app_id = p_booking for update;
  if not found then raise exception 'no booking'; end if;
  if v_b.status = 'cancelled' then
    return jsonb_build_object('booking_app_id', p_booking, 'status', 'cancelled', 'duplicate', true);
  end if;
  if v_b.status not in ('pending_dispatch', 'pending_quote', 'assigned', 'accepted', 'awaiting_driver') then raise exception 'not cancellable'; end if;
  -- (21-a) NULL-safe ownership check: for a pending_dispatch booking
  -- driver_id is NULL, and `NULL <> v_uid` is not TRUE — the old
  -- `<>`-based check therefore let ANY signed-in user cancel ANY
  -- unassigned pool request (campaign finding F1, 2026-12-06).
  if v_b.passenger_id is distinct from v_uid and v_b.driver_id is distinct from v_uid and not public.is_admin() then raise exception 'not your booking'; end if;
  update public.bookings set status = 'cancelled' where id = v_b.id;
  -- (13-h) the release: the flip above freed this booking's seats
  -- by derivation; the refresh restates the trip's peak.
  if v_b.trip_id is not null and v_b.status in ('accepted', 'awaiting_driver') then
    perform public.trip_refresh_taken(v_b.trip_id);
  end if;
  if v_b.passenger_id <> v_uid then
    insert into public.notifications (user_id, text)
    values (v_b.passenger_id, 'أُلغي حجزك (' ||
      coalesce((select name from public.centers where id = v_b.from_center), v_b.from_center) || ' ← ' ||
      coalesce((select name from public.centers where id = v_b.to_center), v_b.to_center) ||
      '). الإلغاء في برق مجاني دائماً، وأي مبلغ دفعته للسائق مباشرة تُسوّيه لك إدارة برق. يمكنك حجز رحلة أخرى من «الرحلات المنشورة».');
  end if;
  if v_b.driver_id is not null and v_b.driver_id <> v_uid then
    insert into public.notifications (user_id, text)
    values (v_b.driver_id, 'تم إلغاء حجز.');
  end if;
  perform public.log_audit(v_app, 'إلغاء حجز', 'booking', p_booking, '{}'::jsonb);
  return jsonb_build_object('booking_app_id', p_booking, 'status', 'cancelled');
end;
$$;
revoke all on function public.cancel_booking(text) from public, anon;
grant execute on function public.cancel_booking(text) to authenticated;
