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
