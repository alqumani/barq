-- s3 — Stage 12: trip_waitlist — the waiting list for a full
-- published trip (owner ruling 2026-12-06, plan §8 Q5: BUILD it,
-- notify when a seat frees).
--
-- One row per (passenger, trip) queue entry. Lifecycle:
--   waiting  --(run_waitlist_notifications finds seats)--> notified
--   waiting/notified --(the passenger books the trip)--> booked
--   waiting/notified --(leave_waitlist)--> left
--   waiting/notified --(trip cancelled / departed)--> expired
-- 'booked', 'left' and 'expired' are terminal; joining again after
-- leaving creates a NEW row (the partial unique index below only
-- constrains the ACTIVE states, so history is kept, never faked).
--
-- Reads follow the Stage 4 RLS shape: the passenger reads his own
-- entries; the trip's driver reads the entries on HIS trips (his
-- next-trip screen shows the queue length); the admin reads all.
-- There are NO insert/update/delete policies — every write goes
-- through the SECURITY DEFINER RPCs (s4/s5), so a direct REST
-- write is a 403, exactly like bookings/parcels.
create table if not exists public.trip_waitlist (
  id uuid primary key default gen_random_uuid(),
  app_id text not null unique,
  trip_id uuid not null references public.trips (id),
  passenger_id uuid not null references public.users (id),
  seats int not null check (seats >= 1),
  status text not null default 'waiting'
    check (status in ('waiting', 'notified', 'booked', 'left', 'expired')),
  created_at timestamptz not null default now(),
  notified_at timestamptz,
  notified_seats_taken int
);
create index if not exists idx_trip_waitlist_trip
  on public.trip_waitlist (trip_id, status, created_at);
create unique index if not exists idx_trip_waitlist_active
  on public.trip_waitlist (trip_id, passenger_id)
  where status in ('waiting', 'notified');

alter table public.trip_waitlist enable row level security;
drop policy if exists trip_waitlist_read on public.trip_waitlist;
create policy trip_waitlist_read on public.trip_waitlist
  for select to authenticated
  using (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    left join public.trips t on t.id = trip_waitlist.trip_id
    where p.id = auth.uid()
      and (u.id = trip_waitlist.passenger_id or u.id = t.driver_id)));
revoke all on table public.trip_waitlist from anon;
revoke insert, update, delete on table public.trip_waitlist from authenticated;
grant select on table public.trip_waitlist to authenticated;

comment on table public.trip_waitlist is
  'Stage 12: the per-trip waiting list. Writes only via join_waitlist / leave_waitlist / run_waitlist_notifications (SECURITY DEFINER); reads: own entries, the trip driver, admin.';
