-- =====================================================================
-- Stage 9 (v41) — s9 FIX: accept_booking contact reveal (Phase 1.1/1.2)
-- Found by the Stage 9 LIVE retest (2026-12-06): request_booking leaves
-- passenger_name/passenger_phone NULL (masking, by design) and
-- accept_booking never filled them, so after a driver accepted a pool
-- request the passenger's contacts stayed NULL forever and the driver
-- could not call/WhatsApp the passenger — violating owner ruling #3
-- (contacts revealed AFTER acceptance) for the pool flow.
-- Fix: the current live body (Stage 6 s7, with passenger notifications)
-- with ONE change — both accept UPDATEs also fill passenger_name /
-- passenger_phone from the passenger's users row in the same
-- transaction that accepts, the exact pattern approve_trip_booking
-- (Stage 9 s3) uses for trip bookings. Nothing else changes.
-- =====================================================================
create or replace function public.accept_booking(p_booking text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_b record;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  if not public.driver_can_work(v_uid) then raise exception 'driver not eligible'; end if;
  select * into v_b from public.bookings where app_id = p_booking for update;
  if not found then raise exception 'no booking'; end if;
  if v_b.status = 'assigned' and v_b.driver_id = v_uid then
    update public.bookings set status = 'accepted',
      passenger_name = (select name from public.users where id = v_b.passenger_id),
      passenger_phone = (select phone from public.users where id = v_b.passenger_id)
    where id = v_b.id;
    insert into public.notifications (user_id, text)
    values (v_b.passenger_id, '✔ قُبل حجزك ' || p_booking || ' (' ||
      coalesce((select name from public.centers where id = v_b.from_center), v_b.from_center) || ' ← ' ||
      coalesce((select name from public.centers where id = v_b.to_center), v_b.to_center) ||
      ') من السائق ' || coalesce((select name from public.users where id = v_uid), '') ||
      ' — تظهر تفاصيل الرحلة والسائق في «حجوزاتي»');
    perform public.log_audit(v_app, 'قبول حجز مسند', 'booking', p_booking, '{}'::jsonb);
    return jsonb_build_object('booking_app_id', p_booking, 'status', 'accepted', 'duplicate', false);
  end if;
  if v_b.status = 'accepted' and v_b.driver_id = v_uid then
    return jsonb_build_object('booking_app_id', p_booking, 'status', 'accepted', 'duplicate', true);
  end if;
  if v_b.status <> 'pending_dispatch' or v_b.driver_id is not null then raise exception 'no longer available'; end if;
  if v_uid = any (v_b.tried_driver_ids) then raise exception 'already rejected'; end if;
  if (select accepting from public.driver_profiles where user_id = v_uid) is not true then raise exception 'not accepting'; end if;
  update public.bookings set driver_id = v_uid, status = 'accepted',
    passenger_name = (select name from public.users where id = v_b.passenger_id),
    passenger_phone = (select phone from public.users where id = v_b.passenger_id)
  where id = v_b.id;
  insert into public.notifications (user_id, text)
  values (v_b.passenger_id, '✔ قُبل حجزك ' || p_booking || ' (' ||
    coalesce((select name from public.centers where id = v_b.from_center), v_b.from_center) || ' ← ' ||
    coalesce((select name from public.centers where id = v_b.to_center), v_b.to_center) ||
    ') من السائق ' || coalesce((select name from public.users where id = v_uid), '') ||
    ' — تظهر تفاصيل الرحلة والسائق في «حجوزاتي»');
  perform public.log_audit(v_app, 'قبول حجز', 'booking', p_booking, '{}'::jsonb);
  return jsonb_build_object('booking_app_id', p_booking, 'status', 'accepted', 'duplicate', false);
end;
$$;
revoke all on function public.accept_booking(text) from public, anon;
grant execute on function public.accept_booking(text) to authenticated;
