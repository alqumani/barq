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
