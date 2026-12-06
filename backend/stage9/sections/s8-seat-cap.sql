-- s8 — Stage 9 (owner rule 2026-12-06 10:47): the passenger-seat
-- cap is a SETTING, enforced on the server.
--
-- The rule: a BARQ vehicle carries at most settings.max_passenger_
-- seats PASSENGERS (4 today; the owner may raise it later — from the
-- admin settings form, never by a code change). Until now the number
-- 4 was hard-coded in the RPC validations and in the client. This
-- section removes the server-side constants and adds the one guard
-- that covers DIRECT API writes:
--   * publish_trip / request_booking are re-issued from their
--     Stage 4 bodies with the seat ceiling read from the settings
--     row (book_trip_seats got the same treatment in s3). Nothing
--     else in either body changes — pricing included.
--   * vehicles gains a BEFORE INSERT/UPDATE trigger: no vehicle row
--     may carry capacity above the cap, whoever writes it (the
--     driver himself via REST, an admin, a future import). Trips
--     need no equivalent trigger: authenticated has no direct
--     INSERT/UPDATE on trips at all (Stage 4 s4a) — publish_trip is
--     the only writer, and it validates against BOTH the cap and
--     the vehicle's (now cap-guarded) capacity.
create or replace function public.publish_trip(p_from_center text, p_to_center text, p_trip_at text, p_seats int, p_accepts_parcels boolean, p_client_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_trip_id uuid; v_app_id text; v_cap int; v_seat_cap int;
begin
  if v_app is null then raise exception 'no profile for caller'; end if;
  if public.caller_is_suspended() then raise exception 'account suspended'; end if;
  if not public.driver_can_work(v_uid) then raise exception 'driver not approved or subscription inactive'; end if;
  if p_from_center is null or p_to_center is null or p_from_center = p_to_center then raise exception 'invalid route'; end if;
  if not exists (select 1 from public.centers where id = p_from_center)
     or not exists (select 1 from public.centers where id = p_to_center) then raise exception 'unknown center'; end if;
  select v.capacity into v_cap from public.driver_profiles dp
    join public.vehicles v on v.id = dp.vehicle_id where dp.user_id = v_uid;
  if v_cap is null then raise exception 'no vehicle on file'; end if;
  select max_passenger_seats into v_seat_cap from public.settings where id = 1;
  v_seat_cap := coalesce(v_seat_cap, 4);
  if p_seats is null or p_seats < 1 or p_seats > v_seat_cap or p_seats > v_cap then raise exception 'seats out of range'; end if;
  if p_client_key is not null then
    select id, app_id into v_trip_id, v_app_id from public.trips where client_key = p_client_key;
    if found then return jsonb_build_object('trip_app_id', v_app_id, 'trip_id', v_trip_id, 'duplicate', true); end if;
  end if;
  v_app_id := gen_random_uuid()::text;
  insert into public.trips (driver_id, from_center, to_center, trip_at, seats_total, seats_taken, status, accepts_parcels, vehicle_capacity, app_id, client_key)
  values (v_uid, p_from_center, p_to_center, public.to_trip_tz(p_trip_at), p_seats, 0, 'open', coalesce(p_accepts_parcels, true), v_cap, v_app_id, p_client_key)
  returning id into v_trip_id;
  perform public.log_audit(v_app, 'نشر رحلة جديدة', 'trip', v_app_id,
    jsonb_build_object('from', p_from_center, 'to', p_to_center, 'seats', p_seats));
  return jsonb_build_object('trip_app_id', v_app_id, 'trip_id', v_trip_id, 'duplicate', false);
end;
$$;
revoke all on function public.publish_trip(text, text, text, int, boolean, text) from public, anon;
grant execute on function public.publish_trip(text, text, text, int, boolean, text) to authenticated;

create or replace function public.request_booking(p_from text, p_to text, p_pz text, p_dz text, p_pk text, p_dk text, p_addr text, p_seats int, p_pay text, p_dt text, p_now boolean, p_key text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_bid uuid; v_aid text; v_price jsonb; v_quote boolean; v_pm text; v_st text; v_seat_cap int;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  if p_from = p_to then raise exception 'bad route'; end if;
  select max_passenger_seats into v_seat_cap from public.settings where id = 1;
  v_seat_cap := coalesce(v_seat_cap, 4);
  if p_seats is null or p_seats < 1 or p_seats > v_seat_cap then raise exception 'bad seats'; end if;
  v_pm := coalesce(p_pay, 'cash');
  if v_pm not in ('cash', 'cliq') then raise exception 'bad pay'; end if;
  if p_key is not null then
    select id, app_id into v_bid, v_aid from public.bookings where client_key = p_key;
    if found then return jsonb_build_object('booking_app_id', v_aid, 'booking_id', v_bid, 'duplicate', true); end if;
  end if;
  v_price := public.barq_price_trip(p_from, p_to, p_seats, p_pz, public.barq_locality_km(p_pk), p_dz, public.barq_locality_km(p_dk));
  v_quote := (v_price->>'requiresQuote')::boolean;
  v_st := case when v_quote then 'pending_quote' else 'pending_dispatch' end;
  v_aid := gen_random_uuid()::text;
  insert into public.bookings (passenger_id, from_center, to_center, pickup_zone_id, dropoff_zone_id,
    pickup_path, delivery_path, pickup_address, trip_at, seats, status, payment_method,
    payment_status, price_snapshot, requires_quote, immediate, app_id, client_key)
  values (v_uid, p_from, p_to, p_pz, p_dz,
    case when p_pk is null then null else jsonb_build_object('key', p_pk) end,
    case when p_dk is null then null else jsonb_build_object('key', p_dk) end,
    p_addr, public.to_trip_tz(p_dt), p_seats, v_st, v_pm,
    case when v_quote then null when v_pm = 'cliq' then 'pending_driver_confirmation' else null end,
    case when v_quote then null else v_price end, v_quote, coalesce(p_now, false), v_aid, p_key)
  returning id into v_bid;
  if not v_quote and v_pm = 'cliq' then
    perform public.insert_payment_row('booking', v_aid, v_uid, null, (v_price->>'total')::numeric,
      'cliq', 'pending_driver_confirmation', 'passenger_to_driver');
  end if;
  perform public.log_audit(v_app, 'حجز جديد', 'booking', v_aid, '{}'::jsonb);
  return jsonb_build_object('booking_app_id', v_aid, 'booking_id', v_bid, 'duplicate', false, 'status', v_st);
end;
$$;
revoke all on function public.request_booking(text, text, text, text, text, text, text, int, text, text, boolean, text) from public, anon;
grant execute on function public.request_booking(text, text, text, text, text, text, text, int, text, text, boolean, text) to authenticated;

-- The direct-write guard for vehicle capacity. Plain trigger (no
-- privileged-column logic — the cap is a VALUE rule, not a role
-- rule): it fires for the owner's own REST writes, for admin
-- writes, and for definer-RPC writes alike, because capacity above
-- the platform cap is invalid data from ANY hand.
create or replace function public.vehicles_seat_cap_guard()
returns trigger language plpgsql set search_path = public as $$
declare
  v_cap int;
begin
  select max_passenger_seats into v_cap from public.settings where id = 1;
  if v_cap is not null and new.capacity is not null and new.capacity > v_cap then
    raise exception 'vehicle capacity % exceeds the platform maximum passenger seats (%)', new.capacity, v_cap;
  end if;
  return new;
end;
$$;
drop trigger if exists trg_vehicles_seat_cap on public.vehicles;
create trigger trg_vehicles_seat_cap before insert or update of capacity on public.vehicles
  for each row execute function public.vehicles_seat_cap_guard();
