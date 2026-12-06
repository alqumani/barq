-- s4 — Stage 14 (hybrid locations, PRD Phase 3 item 3.4):
-- request_booking re-issued (the Stage 9 s8 body — the live one,
-- with the settings seat cap) with TWO additive deltas, marked
-- (14-*). The 12-argument signature is DROPPED first: leaving it
-- in place would make PostgREST overload resolution ambiguous
-- for the calls the new client sends. The four new parameters
-- carry DEFAULTS, so a caller that omits them (the v45 client,
-- the chat flow) gets exactly the pre-Stage-14 behaviour.
--
--   (14-a) Coordinate validation: each endpoint's pair is
--     both-or-neither and, when present, inside Jordan's bounding
--     box (the s3 fence) — else 'bad coords'. Validation runs
--     before the idempotency check and before any write, like
--     every other guard in this body.
--   (14-b) The coordinates ride INSIDE the path jsonb (the plan
--     §3.4 storage: «تُحفظ مع الحجز الإحداثيات + مفتاح الحي
--     المصنّف معاً»): pickup_path / delivery_path gain lat/lng
--     next to the classified path key. When neither key nor
--     coordinates are supplied the column stays NULL; when only
--     the key is supplied the object is byte-identical to the
--     pre-Stage-14 shape ({'key': …}) — every existing reader
--     (tmRowToBooking, the pool views) is unaffected.
--
-- PRICING IS UNTOUCHED: the barq_price_trip call below is the
-- Stage 9 s8 line verbatim — it reads the path KEYS only, never
-- the coordinates. A GPS-classified booking for a locality costs
-- exactly what choosing that locality by hand costs (the plan
-- §3.3 acceptance), because the client sends the classified key
-- in p_pk/p_dk exactly as the cascade would.
drop function if exists public.request_booking(text, text, text, text, text, text, text, int, text, text, boolean, text);
create or replace function public.request_booking(p_from text, p_to text, p_pz text, p_dz text, p_pk text, p_dk text, p_addr text, p_seats int, p_pay text, p_dt text, p_now boolean, p_key text,
  p_plat numeric default null, p_plng numeric default null, p_dlat numeric default null, p_dlng numeric default null)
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
  -- (14-a) the GPS coordinates, when the client sends them.
  if (p_plat is null) <> (p_plng is null) or (p_dlat is null) <> (p_dlng is null) then raise exception 'bad coords'; end if;
  if p_plat is not null and (p_plat < 29.0 or p_plat > 33.6 or p_plng < 34.9 or p_plng > 39.4) then raise exception 'bad coords'; end if;
  if p_dlat is not null and (p_dlat < 29.0 or p_dlat > 33.6 or p_dlng < 34.9 or p_dlng > 39.4) then raise exception 'bad coords'; end if;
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
    -- (14-b) key + coordinates together in the path object.
    case when p_pk is null and p_plat is null then null
         else (case when p_pk is null then '{}'::jsonb else jsonb_build_object('key', p_pk) end)
              || (case when p_plat is null then '{}'::jsonb else jsonb_build_object('lat', p_plat, 'lng', p_plng) end) end,
    case when p_dk is null and p_dlat is null then null
         else (case when p_dk is null then '{}'::jsonb else jsonb_build_object('key', p_dk) end)
              || (case when p_dlat is null then '{}'::jsonb else jsonb_build_object('lat', p_dlat, 'lng', p_dlng) end) end,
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
revoke all on function public.request_booking(text, text, text, text, text, text, text, int, text, text, boolean, text, numeric, numeric, numeric, numeric) from public, anon;
grant execute on function public.request_booking(text, text, text, text, text, text, text, int, text, text, boolean, text, numeric, numeric, numeric, numeric) to authenticated;
