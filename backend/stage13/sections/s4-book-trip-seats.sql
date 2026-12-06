-- s4 — Stage 13 (Bundle 3, أ3 + أ4): book_trip_seats re-issued
-- (Stage 11 s3 body) with the seat-map + segment deltas, marked
-- (13-*). The old 4-argument signature is DROPPED first (leaving
-- it would make PostgREST overload resolution ambiguous); the
-- three new parameters carry DEFAULTS, so a caller that omits
-- them gets exactly the pre-Stage-13 behaviour — the full route,
-- auto-assigned seats.
--
--   (13-a) The status guard accepts 'open' AND 'full'. With
--     segments, 'full' means the trip's FULLEST leg is saturated
--     (s2) — a passenger boarding after that leg may still book,
--     and the per-seat range check below is the real gate. On a
--     stop-less trip the only leg is the whole route, so a 'full'
--     trip still refuses — with 'full'/'seat taken' from the
--     check instead of 'not open'. Same outcome, honest reason.
--   (13-b) The segment: p_board / p_alight name the passenger's
--     boarding and alighting points ON the trip's point list
--     (default: the trip's own endpoints = the full route). Both
--     must be ON the list with board before alight, else
--     'bad segment'. The booking's from_center / to_center carry
--     the effective pair, and (13-e) the price is
--     barq_price_trip over THAT pair — the images' per-pair fixed
--     price (IMG_0640) computed by the platform's existing fare
--     function, never a new pricing model.
--   (13-c) The legacy backfill: live bookings written before
--     Stage 13 hold a COUNT, not seat numbers. Before any seat
--     check, each such booking on this trip is materialised onto
--     the lowest seat numbers free over its (full) range, in
--     booking order — after this pass every live booking holds
--     concrete seats and the checks are exact, never guessed.
--   (13-d) Seat selection: p_seat_numbers (when given) must number
--     exactly p_seats, be distinct, lie in 1..seats_total, and be
--     free over the requested span — 'seat count mismatch' /
--     'duplicate seat' / 'seat out of range' / 'seat taken'.
--     When omitted, the p_seats LOWEST seat numbers free over the
--     span are auto-assigned; if fewer exist, 'full'. Two spans
--     overlap iff they share a leg — a seat sold عمّان←جرش is
--     free again جرش←إربد (أ4, IMG_0636/0648). All of it runs
--     under the trip row lock, so concurrent picks serialise.
--   (13-f) The confirmation notices name the EFFECTIVE pair (the
--     passenger's actual ride); for a full-route booking that is
--     the trip's pair, byte-identical to the Stage 11 text.
-- seats_taken is no longer incremented arithmetically: after the
-- insert, trip_refresh_taken (s2) recomputes the peak — equal to
-- the old sum on any stop-less trip.
drop function if exists public.book_trip_seats(text, int, text, text);
create or replace function public.book_trip_seats(p_trip text, p_seats int, p_pay text, p_key text,
  p_seat_numbers int[] default null, p_board text default null, p_alight text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_trip record; v_price jsonb; v_bid uuid; v_aid text; v_taken int; v_pm text;
  v_mode text; v_cap int; v_status text;
  v_close int;
  v_points jsonb; v_last int;
  v_board text; v_alight text; v_bi int; v_ai int; v_i int;
  v_chosen int[] := '{}';
  v_s int;
  v_lb record; v_free int[];
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  if p_key is not null then
    select id, app_id into v_bid, v_aid from public.bookings where client_key = p_key;
    if found then return jsonb_build_object('booking_app_id', v_aid, 'booking_id', v_bid, 'duplicate', true); end if;
  end if;
  select * into v_trip from public.trips where app_id = p_trip for update;
  if not found then raise exception 'no trip'; end if;
  -- (13-a) 'full' no longer refuses outright — see the header.
  if v_trip.status not in ('open', 'full') then raise exception 'not open'; end if;
  if exists (select 1 from public.users where id = v_trip.driver_id and status = 'suspended') then raise exception 'unavailable'; end if;
  select booking_mode, max_passenger_seats, booking_close_minutes into v_mode, v_cap, v_close from public.settings where id = 1;
  v_cap := coalesce(v_cap, 4);
  if coalesce(v_close, 0) > 0 and v_trip.trip_at > now()
     and v_trip.trip_at <= now() + make_interval(mins => v_close) then
    raise exception 'booking closed';
  end if;
  if p_seats is null or p_seats < 1 or p_seats > v_cap then raise exception 'seats out of range'; end if;
  -- (13-b) the segment on the trip's point list.
  v_points := public.trip_points(v_trip.id);
  v_last := jsonb_array_length(v_points) - 1;
  v_board := coalesce(p_board, v_trip.from_center);
  v_alight := coalesce(p_alight, v_trip.to_center);
  for v_i in 0 .. v_last loop
    if v_points ->> v_i = v_board then v_bi := v_i; end if;
    if v_points ->> v_i = v_alight then v_ai := v_i; end if;
  end loop;
  if v_bi is null or v_ai is null or v_bi >= v_ai then raise exception 'bad segment'; end if;
  -- (13-c) materialise pre-Stage-13 bookings onto concrete seats.
  for v_lb in
    select b.id, b.seats,
           coalesce(b.board_idx, 0) as b_from, coalesce(b.alight_idx, v_last) as b_to
      from public.bookings b
     where b.trip_id = v_trip.id
       and b.status in ('awaiting_driver', 'accepted', 'assigned', 'boarded')
       and not exists (select 1 from public.booking_seats bs where bs.booking_id = b.id)
     order by b.created_at, b.id
  loop
    v_free := '{}';
    for v_s in 1 .. v_trip.seats_total loop
      if not exists (
        select 1 from public.booking_seats bs
          join public.bookings bk on bk.id = bs.booking_id
         where bk.trip_id = v_trip.id and bs.seat_no = v_s
           and bk.status in ('awaiting_driver', 'accepted', 'assigned', 'boarded')
           and coalesce(bk.board_idx, 0) < v_lb.b_to
           and coalesce(bk.alight_idx, v_last) > v_lb.b_from
      ) then v_free := v_free || v_s; end if;
    end loop;
    for v_i in 1 .. v_lb.seats loop
      insert into public.booking_seats (booking_id, seat_no) values (v_lb.id, v_free[v_i]);
    end loop;
  end loop;
  -- (13-d) pick the seats: the caller's numbers, or auto-assign.
  if p_seat_numbers is not null then
    if coalesce(array_length(p_seat_numbers, 1), 0) <> p_seats then raise exception 'seat count mismatch'; end if;
    if (select count(distinct x) from unnest(p_seat_numbers) as x) <> p_seats then raise exception 'duplicate seat'; end if;
    if exists (select 1 from unnest(p_seat_numbers) as x where x < 1 or x > v_trip.seats_total) then raise exception 'seat out of range'; end if;
    v_chosen := p_seat_numbers;
    foreach v_s in array v_chosen loop
      if exists (
        select 1 from public.booking_seats bs
          join public.bookings bk on bk.id = bs.booking_id
         where bk.trip_id = v_trip.id and bs.seat_no = v_s
           and bk.status in ('awaiting_driver', 'accepted', 'assigned', 'boarded')
           and coalesce(bk.board_idx, 0) < v_ai
           and coalesce(bk.alight_idx, v_last) > v_bi
      ) then raise exception 'seat taken'; end if;
    end loop;
  else
    for v_s in 1 .. v_trip.seats_total loop
      exit when coalesce(array_length(v_chosen, 1), 0) >= p_seats;
      if not exists (
        select 1 from public.booking_seats bs
          join public.bookings bk on bk.id = bs.booking_id
         where bk.trip_id = v_trip.id and bs.seat_no = v_s
           and bk.status in ('awaiting_driver', 'accepted', 'assigned', 'boarded')
           and coalesce(bk.board_idx, 0) < v_ai
           and coalesce(bk.alight_idx, v_last) > v_bi
      ) then v_chosen := v_chosen || v_s; end if;
    end loop;
    if coalesce(array_length(v_chosen, 1), 0) < p_seats then raise exception 'full'; end if;
  end if;
  v_pm := coalesce(p_pay, 'cash');
  if v_pm not in ('cash', 'cliq') then raise exception 'bad pay'; end if;
  -- (13-e) the price of the EFFECTIVE pair.
  v_price := public.barq_price_trip(v_board, v_alight, p_seats, null, null, null, null);
  v_aid := gen_random_uuid()::text;
  v_status := case when coalesce(v_mode, 'instant') = 'driver_approval' then 'awaiting_driver' else 'accepted' end;
  insert into public.bookings (passenger_id, driver_id, trip_id, from_center, to_center,
    trip_at, seats, status, payment_method, payment_status,
    price_snapshot, app_id, client_key, passenger_name, passenger_phone, board_idx, alight_idx)
  values (v_uid, v_trip.driver_id, v_trip.id, v_board, v_alight,
    v_trip.trip_at, p_seats, v_status, v_pm,
    case when v_pm = 'cliq' then 'pending_driver_confirmation' else null end,
    v_price, v_aid, p_key,
    case when v_status = 'accepted' then (select name from public.users where id = v_uid) else null end,
    case when v_status = 'accepted' then (select phone from public.users where id = v_uid) else null end,
    v_bi, v_ai)
  returning id into v_bid;
  insert into public.booking_seats (booking_id, seat_no)
  select v_bid, x from unnest(v_chosen) as x;
  v_taken := public.trip_refresh_taken(v_trip.id);
  if v_pm = 'cliq' then
    perform public.insert_payment_row('booking', v_aid, v_uid, v_trip.driver_id,
      (v_price->>'total')::numeric, 'cliq', 'pending_driver_confirmation', 'passenger_to_driver');
  end if;
  -- (13-f) the confirmation notices name the effective pair.
  if v_status = 'accepted' then
    insert into public.notifications (user_id, text)
    values (v_uid, '✔ تم تأكيد حجزك — رحلة ' ||
      coalesce((select name from public.centers where id = v_board), v_board) || ' ← ' ||
      coalesce((select name from public.centers where id = v_alight), v_alight) ||
      ' — تظهر التذكرة والتفاصيل في «حجوزاتي».');
  else
    insert into public.notifications (user_id, text)
    values (v_uid, '🪑 تم استلام طلب حجزك — رحلة ' ||
      coalesce((select name from public.centers where id = v_board), v_board) || ' ← ' ||
      coalesce((select name from public.centers where id = v_alight), v_alight) ||
      ' — بانتظار موافقة سائق الرحلة، وسنعلمك فور الموافقة.');
    insert into public.notifications (user_id, text)
    values (v_trip.driver_id, '🪑 حجز جديد بانتظار موافقتك على رحلتك المنشورة.');
  end if;
  perform public.log_audit(v_app, 'حجز مقاعد', 'booking', v_aid,
    jsonb_build_object('trip', p_trip, 'seats', p_seats, 'seat_numbers', to_jsonb(v_chosen),
      'board', v_board, 'alight', v_alight, 'mode', coalesce(v_mode, 'instant')));
  return jsonb_build_object('booking_app_id', v_aid, 'booking_id', v_bid, 'duplicate', false,
    'total', (v_price->>'total')::numeric, 'seats_taken', v_taken, 'status', v_status,
    'seat_numbers', to_jsonb(v_chosen), 'board_idx', v_bi, 'alight_idx', v_ai);
end;
$$;
revoke all on function public.book_trip_seats(text, int, text, text, int[], text, text) from public, anon;
grant execute on function public.book_trip_seats(text, int, text, text, int[], text, text) to authenticated;
