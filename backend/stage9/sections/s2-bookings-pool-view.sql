-- s2 — Stage 9 (PRD Phase 1, item 1.1): passenger contact data stops
-- reaching drivers BEFORE acceptance (owner ruling 2026-12-06 #3,
-- adopting PRD §5.6; it supersedes the 2026-12-04 "numbers always
-- visible" call for the pre-acceptance stage only — after acceptance
-- the parties see each other's data exactly as before).
--
-- The leak is structural, the same shape Stage 8 closed for parcels
-- (audit L4): bookings.passenger_name / passenger_phone are columns
-- of the row itself, and the Stage 6 s6 read policy carries a POOL
-- CLAUSE — any approved driver reads the FULL row of any unassigned
-- pending_dispatch booking. (Today request_booking leaves both
-- columns NULL, so the live exposure is latent; any future writer
-- that fills them — or the driver_approval branch in s3 — would
-- broadcast them instantly. This section closes the structure.)
--
-- Two moves, together, mirroring Stage 8 s6 exactly:
--   1. The bookings table policy loses its pool clause (Stage 4
--      parties shape + the Stage 6 staff widening kept): a driver's
--      direct table reads now return only bookings he is a party to
--      (his own as passenger, or assigned/accepted to him).
--   2. A dedicated pool view, public.bookings_pool, becomes the ONLY
--      pre-acceptance read. It exposes every column the driver's
--      incoming list needs (route, time, seats, frozen price,
--      pickup/delivery points, immediate flag...) and omits
--      passenger_name / passenger_phone ENTIRELY — they are not
--      columns of the view, so no client of any kind can read them
--      before acceptance. The view runs as its owner (the default —
--      security_invoker is NOT set) so the bookings RLS does not
--      re-filter it; the gate is the view's own WHERE plus the
--      authenticated-only grant. The WHERE admits exactly two sets:
--        (a) the open pool: driver_id is null, status =
--            'pending_dispatch', caller is an approved driver;
--        (b) designated awaiting-approval rows (s3's driver_approval
--            mode): status = 'awaiting_driver' AND the row's driver
--            is the CALLER himself — masked for him too, until he
--            approves (approve_trip_booking fills the contact
--            columns and flips the status; from then on he reads
--            the full row from the table as a party).
--      pending_quote rows stay OUT of the pool, as today (no price
--      yet — the admin quote returns them to pending_dispatch).
create or replace view public.bookings_pool as
select b.id, b.app_id, b.client_key, b.passenger_id, b.driver_id, b.trip_id,
       b.from_center, b.to_center, b.pickup_zone_id, b.dropoff_zone_id,
       b.pickup_path, b.delivery_path, b.pickup_locality, b.delivery_locality,
       b.pickup_address, b.pickup_type, b.trip_at, b.seats, b.status,
       b.payment_method, b.payment_status, b.price_snapshot, b.tried_driver_ids,
       b.driver_name, b.rating, b.immediate, b.requires_quote,
       b.payment_passenger_marked_at, b.payment_driver_confirmed_at
from public.bookings b
where (b.driver_id is null and b.status = 'pending_dispatch' and public.is_driver())
   or (b.status = 'awaiting_driver' and b.driver_id = (
         select u.id from public.profiles p
         join public.users u on u.app_user_id = p.app_user_id
         where p.id = auth.uid()));

comment on view public.bookings_pool is
  'Stage 9 (PRD §5.6, owner ruling 2026-12-06 #3): the driver pre-acceptance read for bookings — the open pending_dispatch pool plus the caller''s own awaiting_driver rows. passenger_name/passenger_phone are NOT columns of this view; contact data reaches a driver only after acceptance, via the bookings table row he is a party to.';

revoke all on public.bookings_pool from anon;
grant select on public.bookings_pool to authenticated;

alter table public.bookings enable row level security;
drop policy if exists bookings_read_parties_admin on public.bookings;
create policy bookings_read_parties_admin on public.bookings
  for select to authenticated
  using (public.is_admin() or public.is_staff() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and (u.id = bookings.passenger_id or u.id = bookings.driver_id)));
revoke all on table public.bookings from anon;
revoke insert, update, delete on table public.bookings from authenticated;

notify pgrst, 'reload schema';
