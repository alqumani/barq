-- s3 — Stage 9 (PRD Phase 1, item 1.3): one admin setting chooses the
-- platform booking mode (PRD §6.6's "important rule", §28 item 2):
--   'instant'         — today's behaviour, byte for byte: a seat
--                       booking on a published trip is 'accepted' at
--                       once, contacts already revealed (the trip
--                       driver is the counterparty by construction).
--   'driver_approval' — the booking is created 'awaiting_driver',
--                       designated to the TRIP's driver (driver_id =
--                       the trip driver) with the seats RESERVED
--                       (seats_taken incremented, same atomic lock),
--                       and passenger_name/passenger_phone left NULL
--                       in the row. The designated driver reads it
--                       MASKED through bookings_pool (s2, branch b)
--                       until HE approves: approve_trip_booking
--                       fills the contact columns from the passenger
--                       record and flips the status to 'accepted' —
--                       the reveal happens at acceptance, server-side
--                       (owner ruling 2026-12-06 #3). Declining (or
--                       the passenger cancelling) releases the seats.
-- book_trip_seats below is the Stage 4 s5b body with exactly three
-- changes: (1) the seat ceiling reads settings.max_passenger_seats
-- (owner rule 2026-12-06 10:47 — no hard-coded 4), (2) the mode
-- branch on the inserted status + contact columns, (3) the return
-- gains the created status. Pricing is untouched (barq_price_trip
-- as before; the platform-fixed fare model is unchanged).
create or replace function public.book_trip_seats(p_trip text, p_seats int, p_pay text, p_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_trip record; v_price jsonb; v_bid uuid; v_aid text; v_taken int; v_pm text;
  v_mode text; v_cap int; v_status text;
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
  select booking_mode, max_passenger_seats into v_mode, v_cap from public.settings where id = 1;
  v_cap := coalesce(v_cap, 4);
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
  perform public.log_audit(v_app, 'حجز مقاعد', 'booking', v_aid,
    jsonb_build_object('trip', p_trip, 'seats', p_seats, 'mode', coalesce(v_mode, 'instant')));
  return jsonb_build_object('booking_app_id', v_aid, 'booking_id', v_bid, 'duplicate', false,
    'total', (v_price->>'total')::numeric, 'seats_taken', v_taken, 'status', v_status);
end;
$$;
revoke all on function public.book_trip_seats(text, int, text, text) from public, anon;
grant execute on function public.book_trip_seats(text, int, text, text) to authenticated;

-- approve_trip_booking: the designated trip driver approves an
-- 'awaiting_driver' booking. THIS is the reveal moment: the contact
-- columns are filled from the passenger's users row in the same
-- transaction that flips the status, so no read path can ever see
-- them earlier. Idempotent for the driver who already approved.
create or replace function public.approve_trip_booking(p_booking text)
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
  if v_b.driver_id is distinct from v_uid and not public.is_admin() then raise exception 'not your booking'; end if;
  if v_b.status = 'accepted' and v_b.driver_id = v_uid then
    return jsonb_build_object('booking_app_id', p_booking, 'status', 'accepted', 'duplicate', true);
  end if;
  if v_b.status <> 'awaiting_driver' then raise exception 'not awaiting approval'; end if;
  if not public.is_admin() and not public.driver_can_work(v_uid) then raise exception 'driver not eligible'; end if;
  update public.bookings set status = 'accepted',
    passenger_name = (select name from public.users where id = v_b.passenger_id),
    passenger_phone = (select phone from public.users where id = v_b.passenger_id)
  where id = v_b.id;
  insert into public.notifications (user_id, text)
  values (v_b.passenger_id, '✔ وافق سائق رحلتك على حجزك — رحلتك مؤكدة الآن.');
  perform public.log_audit(v_app, 'موافقة سائق على حجز رحلة', 'booking', p_booking, '{}'::jsonb);
  return jsonb_build_object('booking_app_id', p_booking, 'status', 'accepted', 'duplicate', false);
end;
$$;
revoke all on function public.approve_trip_booking(text) from public, anon;
grant execute on function public.approve_trip_booking(text) to authenticated;

-- decline_trip_booking: the designated driver (or admin) declines an
-- awaiting booking; the reserved seats return to the trip in the
-- same transaction and the passenger is notified.
create or replace function public.decline_trip_booking(p_booking text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_b record;
begin
  if v_app is null then raise exception 'no profile'; end if;
  select * into v_b from public.bookings where app_id = p_booking for update;
  if not found then raise exception 'no booking'; end if;
  if v_b.driver_id is distinct from v_uid and not public.is_admin() then raise exception 'not your booking'; end if;
  if v_b.status = 'cancelled' then
    return jsonb_build_object('booking_app_id', p_booking, 'status', 'cancelled', 'duplicate', true);
  end if;
  if v_b.status <> 'awaiting_driver' then raise exception 'not awaiting approval'; end if;
  if v_b.trip_id is not null then
    update public.trips set seats_taken = greatest(seats_taken - v_b.seats, 0),
      status = case when status = 'full' then 'open' else status end where id = v_b.trip_id;
  end if;
  update public.bookings set status = 'cancelled' where id = v_b.id;
  insert into public.notifications (user_id, text)
  values (v_b.passenger_id, 'تعذّر تأكيد حجزك من سائق الرحلة — أُلغي الحجز ويمكنك اختيار رحلة أخرى.');
  perform public.log_audit(v_app, 'رفض سائق لحجز رحلة', 'booking', p_booking, '{}'::jsonb);
  return jsonb_build_object('booking_app_id', p_booking, 'status', 'cancelled', 'duplicate', false);
end;
$$;
revoke all on function public.decline_trip_booking(text) from public, anon;
grant execute on function public.decline_trip_booking(text) to authenticated;

-- cancel_booking re-issued (Stage 5 s5 body) with 'awaiting_driver'
-- added to the cancellable statuses and to the seat-release set —
-- an awaiting booking holds reserved seats exactly like an accepted
-- one, so a passenger cancelling it must free them. Nothing else
-- changes.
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
  if v_b.passenger_id <> v_uid and v_b.driver_id <> v_uid and not public.is_admin() then raise exception 'not your booking'; end if;
  if v_b.trip_id is not null and v_b.status in ('accepted', 'awaiting_driver') then
    update public.trips set seats_taken = greatest(seats_taken - v_b.seats, 0),
      status = case when status = 'full' then 'open' else status end where id = v_b.trip_id;
  end if;
  update public.bookings set status = 'cancelled' where id = v_b.id;
  if v_b.driver_id is not null then
    insert into public.notifications (user_id, text)
    values (v_b.driver_id, 'تم إلغاء حجز.');
  end if;
  perform public.log_audit(v_app, 'إلغاء حجز', 'booking', p_booking, '{}'::jsonb);
  return jsonb_build_object('booking_app_id', p_booking, 'status', 'cancelled');
end;
$$;
revoke all on function public.cancel_booking(text) from public, anon;
grant execute on function public.cancel_booking(text) to authenticated;
