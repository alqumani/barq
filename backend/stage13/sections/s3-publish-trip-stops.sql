-- s3 — Stage 13 (Bundle 3, أ5): publish_trip re-issued (Stage 9 s8
-- body) with ONE delta, marked (13-*): the optional intermediate
-- stops.
--
--   (13-a) p_stops jsonb (default null) — an ordered array of
--     CENTRE ids the trip passes through, e.g. '["jerash"]' for
--     عمّان ← جرش ← إربد. The old 6-argument signature is DROPPED
--     first: leaving it in place would make PostgREST overload
--     resolution ambiguous for the calls the new client sends.
--     The new parameter carries a DEFAULT, so a caller that omits
--     it gets exactly the pre-Stage-13 behaviour (a stop-less
--     trip). Validation mirrors the route validation's shape:
--     every stop must be a known centre, may equal NEITHER
--     endpoint, may not repeat, and there are at most 5 (only 7
--     centres exist) — any violation is 'bad stops'. The ORDER is
--     the driver's declared route order; BARQ has no route-
--     geometry data to second-guess it (the same honesty as the
--     from/to pair, which is likewise taken as declared).
--     Stops are written in the SAME transaction as the trip, so a
--     trip never exists half-routed; the client_key idempotency
--     is checked BEFORE any write, exactly as in s8, so a retried
--     publish returns the original trip (with its stops) instead
--     of duplicating either.
drop function if exists public.publish_trip(text, text, text, int, boolean, text);
create or replace function public.publish_trip(p_from_center text, p_to_center text, p_trip_at text, p_seats int, p_accepts_parcels boolean, p_client_key text, p_stops jsonb default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_trip_id uuid; v_app_id text; v_cap int; v_seat_cap int;
  v_stop text; v_seen text[] := '{}';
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
  -- (13-a) the stops, validated before any write.
  if p_stops is not null then
    if jsonb_typeof(p_stops) <> 'array' or jsonb_array_length(p_stops) > 5 then
      raise exception 'bad stops';
    end if;
    for v_stop in select value from jsonb_array_elements_text(p_stops) loop
      if v_stop = p_from_center or v_stop = p_to_center
         or v_stop = any (v_seen)
         or not exists (select 1 from public.centers where id = v_stop) then
        raise exception 'bad stops';
      end if;
      v_seen := v_seen || v_stop;
    end loop;
  end if;
  if p_client_key is not null then
    select id, app_id into v_trip_id, v_app_id from public.trips where client_key = p_client_key;
    if found then return jsonb_build_object('trip_app_id', v_app_id, 'trip_id', v_trip_id, 'duplicate', true); end if;
  end if;
  v_app_id := gen_random_uuid()::text;
  insert into public.trips (driver_id, from_center, to_center, trip_at, seats_total, seats_taken, status, accepts_parcels, vehicle_capacity, app_id, client_key)
  values (v_uid, p_from_center, p_to_center, public.to_trip_tz(p_trip_at), p_seats, 0, 'open', coalesce(p_accepts_parcels, true), v_cap, v_app_id, p_client_key)
  returning id into v_trip_id;
  -- (13-a) the stops land in their declared order (seq 1..n).
  if p_stops is not null then
    insert into public.trip_stops (trip_id, seq, center_id)
    select v_trip_id, ord::int, val
      from jsonb_array_elements_text(p_stops) with ordinality as e(val, ord);
  end if;
  perform public.log_audit(v_app, 'نشر رحلة جديدة', 'trip', v_app_id,
    jsonb_build_object('from', p_from_center, 'to', p_to_center, 'seats', p_seats, 'stops', coalesce(p_stops, '[]'::jsonb)));
  return jsonb_build_object('trip_app_id', v_app_id, 'trip_id', v_trip_id, 'duplicate', false);
end;
$$;
revoke all on function public.publish_trip(text, text, text, int, boolean, text, jsonb) from public, anon;
grant execute on function public.publish_trip(text, text, text, int, boolean, text, jsonb) to authenticated;
