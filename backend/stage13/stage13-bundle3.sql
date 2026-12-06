-- BARQ Stage 13 — design-images Bundle 3 (app v45). Generated file: the
-- sections under backend/stage13/sections/ are the paste source of
-- truth (run them verbatim, in filename order). Idempotent: safe to
-- re-run. Bundle 3 = plan items أ3 (interactive seat map + per-seat
-- inventory: booking_seats + the trip_seat_map view), أ4 (segment
-- booking: a seat is held only over the legs its passenger rides and
-- resells after alighting; the price is the existing fare function
-- over the effective centre pair) and أ5 (trip stops: publish_trip
-- gains optional ordered intermediate centre stops, shown on the
-- board/details as «يمر بـ»). trips.seats_taken is redefined as the
-- PEAK leg occupancy — provably identical to the old arithmetic on
-- stop-less trips (every pre-Stage-13 trip). Money model, the seat
-- cap, masking, the auth screens and identity: untouched. See
-- CONTRACT.md.

-- s1 — Stage 13 (Bundle 3): the schema groundwork for أ3 (the seat
-- map + per-seat inventory), أ4 (segment booking) and أ5 (trip
-- stops). Four additive pieces:
--
--   bookings.board_idx / alight_idx — the booking's span on ITS
--     trip's point list (s1's trip_stops + the trip's endpoints).
--     The point list is [from_center, ...stops by seq, to_center],
--     indexed 0..N; a booking occupies its seats on the legs
--     board_idx .. alight_idx-1. NULL = a pre-Stage-13 row: every
--     reader coalesces to the full range (0 .. N), which is exactly
--     what those bookings always meant. The booking's from_center /
--     to_center columns carry the EFFECTIVE pair (boarding /
--     alighting centres) — pricing, notifications and the ticket
--     already key off them, so a segment booking reads correctly
--     everywhere with no further changes.
--
--   trip_stops — the trip's ordered intermediate stops. Stops are
--     CENTRES only (the 7 centres): the images' worked examples
--     (IMG_0636/0648: عمّان ← جرش ← عجلون ← إربد) and their pricing
--     table (IMG_0640) are centre-pair based, and the platform fare
--     function (barq_route_fare) is defined on centre pairs — a
--     locality stop would have no fare and would force an invented
--     price. Locality-level stops are a FLAGGED GAP (CONTRACT §4),
--     not built here. Set at publish time only (s3); there is no
--     stop-editing RPC, so a published trip's point list — and with
--     it every booking's indices — is immutable.
--
--   booking_seats — one row per (booking, seat number): the seat
--     identity the count-only model never had. The RANGE lives on
--     the booking (above); this table only answers "which numbered
--     seats does this booking hold". Occupancy is DERIVED from it
--     joined to the booking's status (the live set in s2), so a
--     status flip in ANY existing writer (cancel / decline /
--     no-show / admin trip-cancel / sweep) frees exactly the right
--     seats with no writer-by-writer seat bookkeeping.
--
--   trip_seat_map (view) — the public seat-occupancy read for the
--     seat map: (trip, seat_no, board_idx, alight_idx) for LIVE
--     bookings only, NO passenger identity of any kind — the
--     published_trips pattern (the view is the filter). A passenger
--     choosing seats needs to see WHICH seats are taken on his
--     segment; he never learns whose they are.
--
--   published_trips is re-issued with a `stops` column APPENDED
--   (jsonb array of centre ids in route order, [] when none) so
--   the board/details can render «يمر بـ: …» — CREATE OR REPLACE
--   VIEW may append a column; the existing columns keep their
--   order and types.
alter table public.bookings add column if not exists board_idx int;
alter table public.bookings add column if not exists alight_idx int;

create table if not exists public.trip_stops (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips (id),
  seq int not null check (seq >= 1),
  center_id text not null references public.centers (id),
  created_at timestamptz not null default now(),
  unique (trip_id, seq),
  unique (trip_id, center_id)
);
create index if not exists idx_trip_stops_trip on public.trip_stops (trip_id, seq);

alter table public.trip_stops enable row level security;
drop policy if exists trip_stops_read_auth on public.trip_stops;
create policy trip_stops_read_auth on public.trip_stops
  for select to authenticated using (true);
revoke all on table public.trip_stops from anon;
revoke insert, update, delete on table public.trip_stops from authenticated;
grant select on table public.trip_stops to authenticated;

comment on table public.trip_stops is
  'Stage 13: a published trip''s ordered intermediate stops (centres only). Written only by publish_trip (SECURITY DEFINER); read by any authenticated user — route info is public, like the trips read.';

create table if not exists public.booking_seats (
  booking_id uuid not null references public.bookings (id),
  seat_no int not null check (seat_no >= 1),
  primary key (booking_id, seat_no)
);
create index if not exists idx_booking_seats_booking on public.booking_seats (booking_id);

alter table public.booking_seats enable row level security;
drop policy if exists booking_seats_read_parties_admin on public.booking_seats;
create policy booking_seats_read_parties_admin on public.booking_seats
  for select to authenticated
  using (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    join public.bookings b on b.id = booking_seats.booking_id
    where p.id = auth.uid() and (u.id = b.passenger_id or u.id = b.driver_id)));
revoke all on table public.booking_seats from anon;
revoke insert, update, delete on table public.booking_seats from authenticated;
grant select on table public.booking_seats to authenticated;

comment on table public.booking_seats is
  'Stage 13: the numbered seats a booking holds (its span is bookings.board_idx/alight_idx on its trip''s point list). Writes only via the booking RPCs (SECURITY DEFINER); reads: the booking''s parties + admin, mirroring bookings.';

create or replace view public.trip_seat_map
with (security_invoker = false) as
select t.app_id as trip_app_id,
       bs.seat_no,
       coalesce(b.board_idx, 0) as board_idx,
       coalesce(b.alight_idx,
         (select count(*) from public.trip_stops ts where ts.trip_id = t.id) + 1) as alight_idx
  from public.booking_seats bs
  join public.bookings b on b.id = bs.booking_id
  join public.trips t on t.id = b.trip_id
 where b.trip_id is not null
   and b.status in ('awaiting_driver', 'accepted', 'assigned', 'boarded');

revoke all on table public.trip_seat_map from anon;
grant select on table public.trip_seat_map to authenticated;

comment on view public.trip_seat_map is
  'Stage 13: live seat occupancy per published trip for the seat map — seat numbers and spans only, NO passenger identity. The view is the filter (published_trips pattern).';

create or replace view public.published_trips
with (security_invoker = false) as
select t.app_id as trip_app_id,
       t.from_center, t.to_center, t.trip_at,
       t.seats_total, t.seats_taken, t.accepts_parcels, t.status,
       u.name as driver_name, dp.rating as driver_rating,
       v.make as vehicle_make, v.plate as vehicle_plate, v.year as vehicle_year,
       (select coalesce(jsonb_agg(ts.center_id order by ts.seq), '[]'::jsonb)
          from public.trip_stops ts where ts.trip_id = t.id) as stops
  from public.trips t
  join public.users u on u.id = t.driver_id
  left join public.driver_profiles dp on dp.user_id = t.driver_id
  left join public.vehicles v on v.id = t.vehicle_id
 where t.status in ('open', 'full');

notify pgrst, 'reload schema';

-- s2 — Stage 13 (Bundle 3): the two seat-inventory helpers every
-- Stage 13 writer shares.
--
--   trip_points(trip) — the trip's ordered point list as a jsonb
--     array of centre ids: [from_center, ...stops by seq,
--     to_center]. Indices into this array are the board_idx /
--     alight_idx currency of the whole stage: a booking occupies
--     its seats on legs board_idx .. alight_idx-1 (leg i runs
--     points[i] → points[i+1]).
--
--   trip_refresh_taken(trip) — recomputes trips.seats_taken from
--     the DERIVED occupancy and returns it. Stage 13 redefines the
--     scalar as the PEAK leg occupancy: the maximum, over the
--     trip's legs, of the seats held on that leg by live bookings
--     (statuses awaiting_driver / accepted / assigned / boarded —
--     the set that holds seats today; 'completed' leaves the set,
--     which is what frees a seat for the trip's later legs when
--     the driver completes a segment booking at alighting, أ4).
--
--     EQUIVALENCE (the reason this is safe): a trip WITHOUT stops
--     has exactly one leg, every booking spans it, and the peak is
--     the plain sum of live bookings' seats — byte-for-byte the
--     value the pre-Stage-13 arithmetic (seats_taken ± booking.
--     seats in book/cancel/decline/no-show) maintained. Every
--     pre-Stage-13 trip has no stops, so no live behaviour changes
--     for them; the Stage 12 waitlist budget (seats_total -
--     seats_taken) and the board's seats-left read the same
--     numbers as before. For a trip WITH stops the scalar is the
--     fullest leg: seats_total - seats_taken is then an UPPER
--     bound on full-route availability (per-seat fragmentation
--     can only lower it), the seat map is the authority, and
--     book_trip_private's empty-car test (seats_taken = 0) stays
--     exact: the peak is 0 iff no live booking holds any seat.
--
--     Legacy seat-less bookings (pre-Stage-13 rows, no
--     booking_seats) are counted in AGGREGATE per leg (their
--     seats sum over their coalesced full range) until s4's
--     backfill materialises their rows — so a release on a trip
--     that never saw a Stage 13 booking still recomputes honestly
--     and can never undercount into an overbooking.
--
--     The status flip follows the peak (full ⟺ peak >= seats_total)
--     and is applied ONLY while the trip is 'open'/'full' — a
--     'cancelled'/'done' trip is never resurrected by a refresh.
create or replace function public.trip_points(p_trip_id uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select case when t.id is null then null else
    jsonb_build_array(t.from_center)
    || coalesce((select jsonb_agg(ts.center_id order by ts.seq)
                   from public.trip_stops ts where ts.trip_id = t.id), '[]'::jsonb)
    || jsonb_build_array(t.to_center)
  end
  from public.trips t where t.id = p_trip_id;
$$;
revoke all on function public.trip_points(uuid) from public, anon;

create or replace function public.trip_refresh_taken(p_trip_id uuid)
returns int language plpgsql security definer set search_path = public as $$
declare
  v_total int;
  v_status text;
  v_legs int;
  v_leg int;
  v_occ int;
  v_peak int := 0;
begin
  select seats_total, status into v_total, v_status from public.trips where id = p_trip_id;
  if not found then return 0; end if;
  v_legs := (select count(*) from public.trip_stops where trip_id = p_trip_id) + 1;
  for v_leg in 0 .. v_legs - 1 loop
    select
      (select count(*) from public.booking_seats bs
         join public.bookings b on b.id = bs.booking_id
        where b.trip_id = p_trip_id
          and b.status in ('awaiting_driver', 'accepted', 'assigned', 'boarded')
          and coalesce(b.board_idx, 0) <= v_leg
          and coalesce(b.alight_idx, v_legs) > v_leg)
      +
      (select coalesce(sum(b2.seats), 0) from public.bookings b2
        where b2.trip_id = p_trip_id
          and b2.status in ('awaiting_driver', 'accepted', 'assigned', 'boarded')
          and coalesce(b2.board_idx, 0) <= v_leg
          and coalesce(b2.alight_idx, v_legs) > v_leg
          and not exists (select 1 from public.booking_seats bs2 where bs2.booking_id = b2.id))
      into v_occ;
    v_peak := greatest(v_peak, v_occ);
  end loop;
  update public.trips set seats_taken = v_peak,
    status = case when v_status in ('open', 'full')
                  then case when v_peak >= v_total then 'full' else 'open' end
                  else v_status end
   where id = p_trip_id;
  return v_peak;
end;
$$;
revoke all on function public.trip_refresh_taken(uuid) from public, anon;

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

-- s6 — Stage 13 (Bundle 3): the seat-release writers re-issued
-- with ONE shared delta, marked (13-h)/(13-i): the arithmetic
-- seats_taken update is replaced by trip_refresh_taken (s2).
--
-- Why this is small: occupancy is DERIVED from booking_seats +
-- booking status (s1/s2), so freeing a booking's seats needs no
-- seat bookkeeping in any writer — the status flip the writer
-- already performs IS the release, of exactly the seats and
-- exactly the span that booking held (a segment booking frees
-- its segment; the rest of the seat's spans stay sold). The only
-- scalar left to maintain is trips.seats_taken (the peak), and
-- the refresh must run AFTER the flip, so each body below swaps
-- the order of its two updates: booking first, refresh second.
-- On a stop-less trip the recomputed peak equals the old
-- arithmetic result exactly (s2's equivalence), so every
-- pre-Stage-13 behaviour — including the full→open reopening —
-- is preserved bit for bit.
--
--   cancel_booking        — Stage 11 s2 body + (13-h).
--   decline_trip_booking  — Stage 9 s3 body + (13-h).
--   driver_mark_no_show   — Stage 10 s1 body + (13-h).
--   complete_booking      — Stage 11 s2 body + (13-i): on a trip
--     WITH stops, completing a booking also refreshes — the
--     booking leaves the live set at completion, which is the
--     moment its seat frees for the trip's later legs (أ4's
--     resale). On a stop-less trip completion changes nothing,
--     exactly as before (the guard keeps it that way).
-- NOT re-issued, deliberately: admin_cancel_trip (the trip
-- itself is cancelled; its bookings' flips free the seats by
-- derivation and the trip leaves the board), the Stage 9 sweep
-- (it never touched seats_taken — a swept no_show's seats stop
-- counting in the trip_seat_map view by derivation; the scalar
-- on a departed trip is as stale as it always was, and the board
-- no longer offers the trip), approve_trip_booking and
-- driver_mark_boarded (no seat movement in either, before or
-- after this stage).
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
  update public.bookings set status = 'cancelled' where id = v_b.id;
  -- (13-h) the release: the flip above freed this booking's seats
  -- by derivation; the refresh restates the trip's peak.
  if v_b.trip_id is not null and v_b.status in ('accepted', 'awaiting_driver') then
    perform public.trip_refresh_taken(v_b.trip_id);
  end if;
  if v_b.passenger_id <> v_uid then
    insert into public.notifications (user_id, text)
    values (v_b.passenger_id, 'أُلغي حجزك (' ||
      coalesce((select name from public.centers where id = v_b.from_center), v_b.from_center) || ' ← ' ||
      coalesce((select name from public.centers where id = v_b.to_center), v_b.to_center) ||
      '). الإلغاء في برق مجاني دائماً، وأي مبلغ دفعته للسائق مباشرة تُسوّيه لك إدارة برق. يمكنك حجز رحلة أخرى من «الرحلات المنشورة».');
  end if;
  if v_b.driver_id is not null and v_b.driver_id <> v_uid then
    insert into public.notifications (user_id, text)
    values (v_b.driver_id, 'تم إلغاء حجز.');
  end if;
  perform public.log_audit(v_app, 'إلغاء حجز', 'booking', p_booking, '{}'::jsonb);
  return jsonb_build_object('booking_app_id', p_booking, 'status', 'cancelled');
end;
$$;
revoke all on function public.cancel_booking(text) from public, anon;
grant execute on function public.cancel_booking(text) to authenticated;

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
  update public.bookings set status = 'cancelled' where id = v_b.id;
  -- (13-h) the release, as in cancel_booking above.
  if v_b.trip_id is not null then
    perform public.trip_refresh_taken(v_b.trip_id);
  end if;
  insert into public.notifications (user_id, text)
  values (v_b.passenger_id, 'تعذّر تأكيد حجزك من سائق الرحلة — أُلغي الحجز ويمكنك اختيار رحلة أخرى.');
  perform public.log_audit(v_app, 'رفض سائق لحجز رحلة', 'booking', p_booking, '{}'::jsonb);
  return jsonb_build_object('booking_app_id', p_booking, 'status', 'cancelled', 'duplicate', false);
end;
$$;
revoke all on function public.decline_trip_booking(text) from public, anon;
grant execute on function public.decline_trip_booking(text) to authenticated;

create or replace function public.driver_mark_no_show(p_booking text)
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
  if v_b.status = 'no_show' then
    return jsonb_build_object('booking_app_id', p_booking, 'status', 'no_show', 'duplicate', true);
  end if;
  if v_b.status not in ('assigned', 'accepted') then raise exception 'not no-showable'; end if;
  if v_b.driver_id <> v_uid and not public.is_admin() then raise exception 'not your booking'; end if;
  update public.bookings set status = 'no_show' where id = v_b.id;
  -- (13-h) the release, as in cancel_booking above — a no-show at
  -- an intermediate boarding point frees the seat for later legs.
  if v_b.trip_id is not null and v_b.status = 'accepted' then
    perform public.trip_refresh_taken(v_b.trip_id);
  end if;
  insert into public.notifications (user_id, text)
  values (v_b.passenger_id, 'سجّل سائق رحلتك عدم حضورك عند نقطة الصعود. إن كان هناك خطأ، تواصل مع الدعم.');
  perform public.log_audit(v_app, 'تسجيل عدم حضور راكب', 'booking', p_booking, '{}'::jsonb);
  return jsonb_build_object('booking_app_id', p_booking, 'status', 'no_show');
end;
$$;
revoke all on function public.driver_mark_no_show(text) from public, anon;
grant execute on function public.driver_mark_no_show(text) to authenticated;

create or replace function public.complete_booking(p_booking text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_b record; v_comm numeric; v_ref text; v_pts int; v_awarded boolean := false; v_total numeric;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  select * into v_b from public.bookings where app_id = p_booking for update;
  if not found then raise exception 'no booking'; end if;
  if v_b.status = 'completed' then
    return jsonb_build_object('booking_app_id', p_booking, 'status', 'completed', 'duplicate', true);
  end if;
  if v_b.status not in ('accepted', 'boarded') then raise exception 'not accepted'; end if;
  if v_b.driver_id <> v_uid and not public.is_admin() then raise exception 'not your booking'; end if;
  update public.bookings set status = 'completed' where id = v_b.id;
  -- (13-i) on a trip WITH stops, completion at alighting frees
  -- the seat for the later legs — restate the peak. Stop-less
  -- trips are deliberately untouched (pre-Stage-13 behaviour).
  if v_b.trip_id is not null
     and exists (select 1 from public.trip_stops where trip_id = v_b.trip_id) then
    perform public.trip_refresh_taken(v_b.trip_id);
  end if;
  v_comm := (select commission_per_passenger from public.settings where id = 1) * v_b.seats;
  v_ref := public.insert_commission('passenger', p_booking, null, v_b.driver_id, v_comm);
  v_total := (v_b.price_snapshot->>'total')::numeric;
  if v_b.payment_method = 'cash' and v_total is not null then
    insert into public.payments (kind, ref_id, payer_id, payee_id, amount, method, status, direction, app_id, ref_code)
    values ('booking', p_booking, v_b.passenger_id, v_b.driver_id, v_total, 'cash', 'paid_to_driver', 'passenger_to_driver', gen_random_uuid()::text, public.next_ref_code('PAY'))
    on conflict (kind, ref_id) where kind in ('booking', 'parcel') do nothing;
  end if;
  select points_per_trip into v_pts from public.settings where id = 1;
  if v_pts > 0 then
    insert into public.points_log (user_id, delta, reason, ref_type, ref_id)
    values (v_b.passenger_id, v_pts, 'رحلة مكتملة', 'trip', p_booking)
    on conflict (user_id, ref_type, ref_id) where ref_id is not null do nothing;
    if found then
      v_awarded := true;
      update public.users set points_balance = points_balance + v_pts where id = v_b.passenger_id;
    end if;
  end if;
  insert into public.notifications (user_id, text)
  values (v_b.passenger_id, 'اكتملت رحلتك — شكراً لاستخدامك برق. قيّم سائقك من «حجوزاتي» لمساعدتنا على تحسين الخدمة.');
  perform public.log_audit(v_app, 'إكمال حجز', 'booking', p_booking,
    jsonb_build_object('commission_ref', v_ref, 'points_awarded', v_awarded));
  return jsonb_build_object('booking_app_id', p_booking, 'status', 'completed',
    'commission_ref', v_ref, 'points_awarded', v_awarded);
end;
$$;
revoke all on function public.complete_booking(text) from public, anon;
grant execute on function public.complete_booking(text) to authenticated;

