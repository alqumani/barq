-- s2 — Stage 12: book_trip_private — the whole-car group booking
-- (owner ruling 2026-12-06, plan §8 Q4 as amended §9: BUILD it,
-- flat 15 JOD from settings.private_booking_price, s1).
--
-- The body mirrors book_trip_seats (Stage 11 s3 — the live seats
-- writer) clause for clause: the same profile/suspension gates,
-- the same client_key idempotency, the same trip row lock, the
-- same driver-suspension refusal, the same booking_close_minutes
-- window (11-a), the same booking_mode split (instant → 'accepted'
-- with contacts filled; driver_approval → 'awaiting_driver' with
-- contacts NULL until approve_trip_booking reveals them — the
-- Stage 9 masking rule applies to a private booking exactly as to
-- a seat booking), the same CliQ payment row, and the same
-- confirmation notices (11-b), reworded for the private booking.
-- The deltas, all deliberate and marked (12-*):
--
--   (12-a) THE WHOLE CAR: the booking takes seats = the trip's
--     seats_total (publish_trip already enforces seats_total ≤
--     the settings seat cap), and it is only possible while the
--     car is COMPLETELY empty — seats_taken must be 0, else
--     'not empty'. A private booking on a partially-booked trip
--     would strand the passengers already aboard; the honest
--     answer is a refusal, never a displacement. On success the
--     trip's seats_taken becomes seats_total and the trip flips
--     to 'full' — every other flow (board, book_trip_seats,
--     waitlist) sees an ordinary full trip.
--   (12-b) THE PRICE: settings.private_booking_price, flat —
--     never seats × route fare. The frozen snapshot carries
--     kind 'private' with the route fare recorded for reference
--     (fareTotal/total are the flat price; geoCharge 0 — the
--     flat price is the whole price).
--   (12-c) bookings.is_private = true (s1) so every surface can
--     label the booking «حجز خاص — السيارة كاملة».
--
-- Commission: NOT decided here — deliberately. complete_booking
-- (unchanged) computes commission_per_passenger × booking.seats
-- for every completed trip booking, and a private booking's seats
-- ARE seats_total, so completing one accrues
-- commission_per_passenger × seats_total (0.50 × 4 = 2.00 at the
-- shipped values) through the existing path. See CONTRACT §2.
create or replace function public.book_trip_private(p_trip text, p_pay text, p_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_trip record; v_bid uuid; v_aid text; v_pm text;
  v_mode text; v_close int; v_private numeric; v_price jsonb; v_status text;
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
  -- the booking close window, identical to book_trip_seats (11-a).
  if coalesce(v_close, 0) > 0 and v_trip.trip_at > now()
     and v_trip.trip_at <= now() + make_interval(mins => v_close) then
    raise exception 'booking closed';
  end if;
  -- (12-a) the whole car, only while it is completely empty.
  if v_trip.seats_taken > 0 then raise exception 'not empty'; end if;
  v_pm := coalesce(p_pay, 'cash');
  if v_pm not in ('cash', 'cliq') then raise exception 'bad pay'; end if;
  -- (12-b) the flat private price (s1), frozen into the snapshot.
  v_private := coalesce(v_private, 15);
  v_price := jsonb_build_object('kind', 'private',
    'routeFare', public.barq_route_fare(v_trip.from_center, v_trip.to_center),
    'seats', v_trip.seats_total, 'fareTotal', v_private, 'geoCharge', 0,
    'total', v_private, 'requiresQuote', false, 'currency', 'JOD');
  v_aid := gen_random_uuid()::text;
  v_status := case when coalesce(v_mode, 'instant') = 'driver_approval' then 'awaiting_driver' else 'accepted' end;
  update public.trips set seats_taken = seats_total, status = 'full' where id = v_trip.id;
  insert into public.bookings (passenger_id, driver_id, trip_id, from_center, to_center,
    trip_at, seats, status, payment_method, payment_status,
    price_snapshot, app_id, client_key, passenger_name, passenger_phone, is_private)
  values (v_uid, v_trip.driver_id, v_trip.id, v_trip.from_center, v_trip.to_center,
    v_trip.trip_at, v_trip.seats_total, v_status, v_pm,
    case when v_pm = 'cliq' then 'pending_driver_confirmation' else null end,
    v_price, v_aid, p_key,
    case when v_status = 'accepted' then (select name from public.users where id = v_uid) else null end,
    case when v_status = 'accepted' then (select phone from public.users where id = v_uid) else null end,
    true)
  returning id into v_bid;
  if v_pm = 'cliq' then
    perform public.insert_payment_row('booking', v_aid, v_uid, v_trip.driver_id,
      v_private, 'cliq', 'pending_driver_confirmation', 'passenger_to_driver');
  end if;
  -- the confirmation notices (11-b), private wording.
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
    'total', v_private, 'seats_taken', v_trip.seats_total, 'status', v_status);
end;
$$;
revoke all on function public.book_trip_private(text, text, text) from public, anon;
grant execute on function public.book_trip_private(text, text, text) to authenticated;
