-- s6 — Pool visibility + staff reads for bookings/parcels. GAP FOUND BY
-- THE V38 TESTS (R9): the Stage 4 bookings policy had NO pool clause —
-- unlike parcels, an approved driver could not SELECT a pending_dispatch
-- booking that was not already his. In v33–v37 the blob masked this
-- (every client carried every booking); with the blob retired, drivers
-- would see NO incoming requests at all. This section recreates both
-- policies in the Stage 4 shape with two widenings, nothing else:
--   * staff read via public.is_staff() — the Stage 4 policies named
--     is_admin() only, so staff inboxes were parties-only too, also
--     masked by the blob. CUTOVER CORRECTION (main session, before this
--     section ran live): the original Stage 6 draft wrote is_staff()
--     ALONE, assuming it meant admin-or-staff — but the live is_staff()
--     (Stage 5 s2) is staff-ONLY, so the draft would have stripped the
--     ADMIN's bookings/parcels reads. The policies below therefore keep
--     is_admin() AND add is_staff();
--   * bookings gain the parcels-style pool clause: driver_id is null
--     AND status = 'pending_dispatch' AND public.is_driver().
-- pending_quote bookings stay OUT of the pool (no price yet — the admin
-- quote in s8c returns them to pending_dispatch first). Idempotent:
-- drop + recreate, exactly the Stage 4 pattern.
alter table public.bookings enable row level security;
drop policy if exists bookings_read_parties_admin on public.bookings;
create policy bookings_read_parties_admin on public.bookings
  for select to authenticated
  using (public.is_admin() or public.is_staff() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and (u.id = bookings.passenger_id or u.id = bookings.driver_id))
    -- any approved driver may SEE a pending unassigned booking to claim
    -- it (the atomic claim itself is accept_booking's job);
    or (bookings.driver_id is null and bookings.status = 'pending_dispatch' and public.is_driver()));
revoke all on table public.bookings from anon;
revoke insert, update, delete on table public.bookings from authenticated;

alter table public.parcels enable row level security;
drop policy if exists parcels_read_parties_admin on public.parcels;
create policy parcels_read_parties_admin on public.parcels
  for select to authenticated
  using (public.is_admin() or public.is_staff() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and (u.id = parcels.sender_id or u.id = parcels.driver_id))
    -- any approved driver may SEE a pending unassigned parcel to claim it;
    -- the proof code lives in parcel_codes, never in this row.
    or (parcels.driver_id is null and parcels.status = 'pending' and public.is_driver()));
revoke all on table public.parcels from anon;
revoke insert, update, delete on table public.parcels from authenticated;
