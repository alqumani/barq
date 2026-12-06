-- s3 — Stage 11 (Bundle 2): book_trip_seats re-issued (Stage 9 s3
-- body) with exactly two deltas, marked (11-a) and (11-b):
--
--   (11-a) ب5 — the booking close time: when the admin setting
--     booking_close_minutes (s1) is > 0, a published trip stops
--     taking seat bookings that many minutes before departure.
--     Server-side enforcement only — the client's board/details
--     merely REFLECT the cutoff; a stale client cannot book past
--     it. 0 disables the cutoff (the pre-Stage-11 behaviour).
--
--   (11-b) ب4 — the booking-confirmation row of IMG_0664's
--     notification table («بعد الحجز → تأكيد الحجز»): until now a
--     seat booking on a published trip wrote NO notification at all
--     (the pool flow's confirmation arrives later, at acceptance).
--     Instant mode: the passenger gets his confirmation at once.
--     Driver-approval mode: the passenger hears the booking is
--     with the driver, and the driver hears a booking awaits his
--     approval (his approval then sends the confirmation proper,
--     approve_trip_booking — unchanged).
--
-- Everything else — the idempotency key, the atomic seat
-- reservation, the seat cap read, the frozen price, the CliQ
-- payment row, the audit — is byte-identical to Stage 9 s3.
create or replace function public.book_trip_seats(p_trip text, p_seats int, p_pay text, p_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_trip record; v_price jsonb; v_bid uuid; v_aid text; v_taken int; v_pm text;
  v_mode text; v_cap int; v_status text;
  v_close int;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  if p_key is not null then
    select id, app_id into v_bid, v_aid from public.bookings where client_key = p_key;
    if found then return jsonb_build_object('booking_app_id', v_aid, 'booking_id', v_bid, 'duplicate', true); end if;
  end if;
  select * into v_trip from public.trips where app_id = p_trip for update;
  if not found then raise exception 'no trip'; end if;
  if v_trip.status <> 'open' then raise exception 'not open'; end if;
  if exists (select 1 from public.users where id = v_trip.driver_id and status = 'suspended') then raise exception 'unavailable'; end if;
  select booking_mode, max_passenger_seats, booking_close_minutes into v_mode, v_cap, v_close from public.settings where id = 1;
  v_cap := coalesce(v_cap, 4);
  -- (11-a) ب5: the booking window closes booking_close_minutes
  -- before departure (0 = never closes early). Future window only —
  -- a trip whose time already passed is not "closed", it is gone
  -- (the board never offers it; pre-Stage-11 behaviour for such a
  -- direct call is unchanged).
  if coalesce(v_close, 0) > 0 and v_trip.trip_at > now()
     and v_trip.trip_at <= now() + make_interval(mins => v_close) then
    raise exception 'booking closed';
  end if;
  if p_seats is null or p_seats < 1 or p_seats > v_cap then raise exception 'seats out of range'; end if;
  if v_trip.seats_taken + p_seats > v_trip.seats_total then raise exception 'full'; end if;
  v_pm := coalesce(p_pay, 'cash');
  if v_pm not in ('cash', 'cliq') then raise exception 'bad pay'; end if;
  v_price := public.barq_price_trip(v_trip.from_center, v_trip.to_center, p_seats, null, null, null, null);
  v_taken := v_trip.seats_taken + p_seats;
  v_aid := gen_random_uuid()::text;
  v_status := case when coalesce(v_mode, 'instant') = 'driver_approval' then 'awaiting_driver' else 'accepted' end;
  update public.trips set seats_taken = v_taken,
    status = case when v_taken >= seats_total then 'full' else 'open' end where id = v_trip.id;
  insert into public.bookings (passenger_id, driver_id, trip_id, from_center, to_center,
    trip_at, seats, status, payment_method, payment_status,
    price_snapshot, app_id, client_key, passenger_name, passenger_phone)
  values (v_uid, v_trip.driver_id, v_trip.id, v_trip.from_center, v_trip.to_center,
    v_trip.trip_at, p_seats, v_status, v_pm,
    case when v_pm = 'cliq' then 'pending_driver_confirmation' else null end,
    v_price, v_aid, p_key,
    case when v_status = 'accepted' then (select name from public.users where id = v_uid) else null end,
    case when v_status = 'accepted' then (select phone from public.users where id = v_uid) else null end)
  returning id into v_bid;
  if v_pm = 'cliq' then
    perform public.insert_payment_row('booking', v_aid, v_uid, v_trip.driver_id,
      (v_price->>'total')::numeric, 'cliq', 'pending_driver_confirmation', 'passenger_to_driver');
  end if;
  -- (11-b) ب4: the confirmation notices.
  if v_status = 'accepted' then
    insert into public.notifications (user_id, text)
    values (v_uid, '✔ تم تأكيد حجزك — رحلة ' ||
      coalesce((select name from public.centers where id = v_trip.from_center), v_trip.from_center) || ' ← ' ||
      coalesce((select name from public.centers where id = v_trip.to_center), v_trip.to_center) ||
      ' — تظهر التذكرة والتفاصيل في «حجوزاتي».');
  else
    insert into public.notifications (user_id, text)
    values (v_uid, '🪑 تم استلام طلب حجزك — رحلة ' ||
      coalesce((select name from public.centers where id = v_trip.from_center), v_trip.from_center) || ' ← ' ||
      coalesce((select name from public.centers where id = v_trip.to_center), v_trip.to_center) ||
      ' — بانتظار موافقة سائق الرحلة، وسنعلمك فور الموافقة.');
    insert into public.notifications (user_id, text)
    values (v_trip.driver_id, '🪑 حجز جديد بانتظار موافقتك على رحلتك المنشورة.');
  end if;
  perform public.log_audit(v_app, 'حجز مقاعد', 'booking', v_aid,
    jsonb_build_object('trip', p_trip, 'seats', p_seats, 'mode', coalesce(v_mode, 'instant')));
  return jsonb_build_object('booking_app_id', v_aid, 'booking_id', v_bid, 'duplicate', false,
    'total', (v_price->>'total')::numeric, 'seats_taken', v_taken, 'status', v_status);
end;
$$;
revoke all on function public.book_trip_seats(text, int, text, text) from public, anon;
grant execute on function public.book_trip_seats(text, int, text, text) to authenticated;
