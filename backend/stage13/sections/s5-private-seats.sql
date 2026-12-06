-- s5 — Stage 13 (Bundle 3): book_trip_private re-issued (Stage 12
-- s2 body) with ONE delta, marked (13-*): the whole-car booking
-- now materialises its seats.
--
--   (13-g) A private booking holds EVERY seat over the FULL point
--     list: its bookings row gains board_idx = 0 / alight_idx =
--     the last point index, and booking_seats gains one row per
--     seat 1..seats_total. Until now the private booking existed
--     only as a count (seats = seats_total) — on the seat map it
--     would have shown an empty car that is in fact fully sold.
--     The trip update moves after the inserts and goes through
--     trip_refresh_taken (s2): the peak over the full span IS
--     seats_total, so the returned seats_taken and the 'full'
--     flip are the same values s2 wrote directly.
--
-- Everything else — the empty-car guard (12-a), the flat price
-- (12-b), the flag (12-c), the mode/masking split, the CliQ row,
-- the notices — is the Stage 12 body unchanged.
create or replace function public.book_trip_private(p_trip text, p_pay text, p_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_trip record; v_bid uuid; v_aid text; v_pm text;
  v_mode text; v_close int; v_private numeric; v_price jsonb; v_status text;
  v_last int; v_taken int;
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
  select booking_mode, booking_close_minutes, private_booking_price into v_mode, v_close, v_private from public.settings where id = 1;
  if coalesce(v_close, 0) > 0 and v_trip.trip_at > now()
     and v_trip.trip_at <= now() + make_interval(mins => v_close) then
    raise exception 'booking closed';
  end if;
  if v_trip.seats_taken > 0 then raise exception 'not empty'; end if;
  v_pm := coalesce(p_pay, 'cash');
  if v_pm not in ('cash', 'cliq') then raise exception 'bad pay'; end if;
  v_private := coalesce(v_private, 15);
  v_price := jsonb_build_object('kind', 'private',
    'routeFare', public.barq_route_fare(v_trip.from_center, v_trip.to_center),
    'seats', v_trip.seats_total, 'fareTotal', v_private, 'geoCharge', 0,
    'total', v_private, 'requiresQuote', false, 'currency', 'JOD');
  v_aid := gen_random_uuid()::text;
  v_status := case when coalesce(v_mode, 'instant') = 'driver_approval' then 'awaiting_driver' else 'accepted' end;
  -- (13-g) the span: the whole point list.
  v_last := jsonb_array_length(public.trip_points(v_trip.id)) - 1;
  insert into public.bookings (passenger_id, driver_id, trip_id, from_center, to_center,
    trip_at, seats, status, payment_method, payment_status,
    price_snapshot, app_id, client_key, passenger_name, passenger_phone, is_private, board_idx, alight_idx)
  values (v_uid, v_trip.driver_id, v_trip.id, v_trip.from_center, v_trip.to_center,
    v_trip.trip_at, v_trip.seats_total, v_status, v_pm,
    case when v_pm = 'cliq' then 'pending_driver_confirmation' else null end,
    v_price, v_aid, p_key,
    case when v_status = 'accepted' then (select name from public.users where id = v_uid) else null end,
    case when v_status = 'accepted' then (select phone from public.users where id = v_uid) else null end,
    true, 0, v_last)
  returning id into v_bid;
  insert into public.booking_seats (booking_id, seat_no)
  select v_bid, generate_series(1, v_trip.seats_total);
  v_taken := public.trip_refresh_taken(v_trip.id);
  if v_pm = 'cliq' then
    perform public.insert_payment_row('booking', v_aid, v_uid, v_trip.driver_id,
      v_private, 'cliq', 'pending_driver_confirmation', 'passenger_to_driver');
  end if;
  if v_status = 'accepted' then
    insert into public.notifications (user_id, text)
    values (v_uid, '✔ تم تأكيد حجزك الخاص — السيارة كاملة لك في رحلة ' ||
      coalesce((select name from public.centers where id = v_trip.from_center), v_trip.from_center) || ' ← ' ||
      coalesce((select name from public.centers where id = v_trip.to_center), v_trip.to_center) ||
      ' — تظهر التذكرة والتفاصيل في «حجوزاتي».');
  else
    insert into public.notifications (user_id, text)
    values (v_uid, '🚗 تم استلام طلب حجزك الخاص (السيارة كاملة) — رحلة ' ||
      coalesce((select name from public.centers where id = v_trip.from_center), v_trip.from_center) || ' ← ' ||
      coalesce((select name from public.centers where id = v_trip.to_center), v_trip.to_center) ||
      ' — بانتظار موافقة سائق الرحلة، وسنعلمك فور الموافقة.');
    insert into public.notifications (user_id, text)
    values (v_trip.driver_id, '🚗 طلب حجز خاص جديد (السيارة كاملة) بانتظار موافقتك على رحلتك المنشورة.');
  end if;
  perform public.log_audit(v_app, 'حجز خاص — سيارة كاملة', 'booking', v_aid,
    jsonb_build_object('trip', p_trip, 'seats', v_trip.seats_total, 'price', v_private, 'mode', coalesce(v_mode, 'instant')));
  return jsonb_build_object('booking_app_id', v_aid, 'booking_id', v_bid, 'duplicate', false,
    'total', v_private, 'seats_taken', v_taken, 'status', v_status);
end;
$$;
revoke all on function public.book_trip_private(text, text, text) from public, anon;
grant execute on function public.book_trip_private(text, text, text) to authenticated;
