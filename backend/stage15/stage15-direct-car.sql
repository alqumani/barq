-- BARQ Stage 15 — «اطلب سيارة» direct request (app v47). Generated
-- file: the section under backend/stage15/sections/ is the paste
-- source of truth (run it verbatim). Idempotent: safe to re-run.
-- PRD Phase 4 (owner vision 2026-12-06 10:41: the scheduled board
-- is the hero; the direct request is a SECONDARY flow over the
-- existing pool machinery — no new pricing, no state-machine
-- change, no realtime layer). The stage is client-led (the entry
-- points + lifecycle surfacing live in js/app.js); the ONE server
-- object is s1: request_booking re-issued (Stage 14 s4 body
-- verbatim) with the single marked delta (15-a) — the passenger's
-- «request received» notification, the one gap in this flow's
-- notice set.

-- s1 — Stage 15 (direct car, PRD Phase 4): request_booking
-- re-issued — the Stage 14 s4 body (the live 16-arg body: the
-- settings seat cap + the (14-a) coordinate validation + the
-- (14-b) path-jsonb coordinate merge) VERBATIM apart from ONE
-- additive delta, marked (15-a). Nothing else changes: the
-- signature, the guards, the idempotency return, the
-- barq_price_trip call (the Stage 9 s8 line — pricing reads the
-- path KEYS only, never the coordinates), the CliQ payment row
-- and the audit row are all exactly as in Stage 14 s4.
--
--   (15-a) The passenger's «request received» notification. The
--     Stage 15 audit of this flow's notice set found exactly one
--     gap: acceptance notifies the passenger (accept_booking,
--     Stage 6 s7 + Stage 9 s9 — with the driver's name), the
--     sweep's no-driver timeout and expiry both notify (Stage 9
--     s5), but request_booking itself wrote NO receipt — unlike
--     book_trip_seats, which has written its confirmation /
--     «تم استلام طلب حجزك» notices since Stage 11 s3. The insert
--     below closes that gap, in the same centres-name pattern
--     accept_booking uses. Placement is after the booking insert:
--     the duplicate return sits BEFORE the insert, so a retried
--     submission (same client_key) never writes a second notice.
--     The pending_quote variant names the admin-quote wait
--     instead of the broadcast, matching the state the row was
--     actually created in.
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
  -- (15-a) the passenger's «request received» notice (see header).
  insert into public.notifications (user_id, text)
  values (v_uid, case when v_quote
    then '🚗 تم استلام طلبك (' ||
      coalesce((select name from public.centers where id = p_from), p_from) || ' ← ' ||
      coalesce((select name from public.centers where id = p_to), p_to) ||
      ') — بانتظار تسعيرة معتمدة من الإدارة قبل بثّه للسائقين.'
    else '🚗 تم استلام طلبك (' ||
      coalesce((select name from public.centers where id = p_from), p_from) || ' ← ' ||
      coalesce((select name from public.centers where id = p_to), p_to) ||
      ') — يُبثّ الآن للسائقين، وسنعلمك فور قبول أحدهم.' end);
  perform public.log_audit(v_app, 'حجز جديد', 'booking', v_aid, '{}'::jsonb);
  return jsonb_build_object('booking_app_id', v_aid, 'booking_id', v_bid, 'duplicate', false, 'status', v_st);
end;
$$;
revoke all on function public.request_booking(text, text, text, text, text, text, text, int, text, text, boolean, text, numeric, numeric, numeric, numeric) from public, anon;
grant execute on function public.request_booking(text, text, text, text, text, text, text, int, text, text, boolean, text, numeric, numeric, numeric, numeric) to authenticated;
