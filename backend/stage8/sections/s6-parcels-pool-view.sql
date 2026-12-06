-- s6 — Stage 8 (audit L4): pool parcels stop broadcasting the
-- recipient's name and phone to every approved driver.
--
-- Until now the parcels SELECT policy (Stage 6 s6) had a pool
-- clause — any approved driver reads a pending unassigned parcel's
-- FULL row, recipient_name and recipient_phone included — because
-- the driver's claim list is built from that read. The owner's
-- model keeps phone numbers visible BETWEEN THE PARTIES of a job;
-- broadcasting the recipient's contact to the whole driver pool
-- before anyone has taken the job is wider than that model.
--
-- Two moves, together:
--   1. The parcels table policy loses its pool clause (back to the
--      Stage 4 parties shape, with the Stage 6 staff widening kept):
--      a driver's direct table reads now return only parcels he
--      sent or is assigned to.
--   2. A dedicated pool view, public.parcels_pool, becomes the ONLY
--      pre-assignment read. It exposes the columns the claim list
--      needs (route, size/weight, description, category, sender
--      NAME — shown in the intake list by design) and omits
--      recipient_name / recipient_phone entirely: the fields are
--      not in the view, so no client of any kind can read them
--      pre-assignment. The view runs as its owner (the default —
--      security_invoker is NOT set) so the parcels RLS does not
--      re-filter it; the gate is the view's own WHERE
--      (unassigned + pending + public.is_driver()) plus the
--      authenticated-only grant. After claim_parcel assigns the
--      parcel, it leaves the view (driver_id no longer null) and
--      the assigned driver reads the full row — recipient included —
--      from the table, as the parties model intends.
create or replace view public.parcels_pool as
select p.id, p.app_id, p.sender_id, p.driver_id,
       p.from_center, p.to_center, p.pickup_zone_id, p.delivery_zone_id,
       p.pickup_path, p.delivery_path, p.pickup_locality, p.delivery_locality,
       p.size, p.weight_kg, p.description, p.category, p.status,
       p.pickup_proof, p.delivery_proof, p.price_snapshot, p.sender_name,
       p.reject_reason, p.rejected_by, p.rejected_at, p.photo_name, p.client_key
from public.parcels p
where p.driver_id is null and p.status = 'pending' and public.is_driver();

comment on view public.parcels_pool is
  'Stage 8 (audit L4): the driver pool read for unassigned pending parcels. Recipient name/phone are NOT columns of this view — they reach a driver only after assignment, via the parcels table row he is a party to.';

revoke all on public.parcels_pool from anon;
grant select on public.parcels_pool to authenticated;

alter table public.parcels enable row level security;
drop policy if exists parcels_read_parties_admin on public.parcels;
create policy parcels_read_parties_admin on public.parcels
  for select to authenticated
  using (public.is_admin() or public.is_staff() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and (u.id = parcels.sender_id or u.id = parcels.driver_id)));
revoke all on table public.parcels from anon;
revoke insert, update, delete on table public.parcels from authenticated;

notify pgrst, 'reload schema';
