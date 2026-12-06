-- s4 — Stage 21 (E2E campaign fixes): published_trips re-issued from
-- its latest live body (Stage 14 s6) with ONE marked delta (21-d):
-- the vehicle join follows driver_profiles.vehicle_id — the same
-- source publish_trip itself reads — instead of trips.vehicle_id,
-- which no writer has ever populated, so vehicle_make/plate/year
-- were NULL on every trip and passengers never saw the vehicle
-- (campaign finding F4, 2026-12-06). Nothing else changes.
--
create or replace view public.published_trips
with (security_invoker = false) as
select t.app_id as trip_app_id,
       t.from_center, t.to_center, t.trip_at,
       t.seats_total, t.seats_taken, t.accepts_parcels, t.status,
       u.name as driver_name, dp.rating as driver_rating,
       v.make as vehicle_make, v.plate as vehicle_plate, v.year as vehicle_year,
       (select coalesce(jsonb_agg(ts.center_id order by ts.seq), '[]'::jsonb)
          from public.trip_stops ts where ts.trip_id = t.id) as stops,
       (select coalesce(jsonb_agg(coalesce(ts.locality_name,
                     (select c.name from public.centers c where c.id = ts.center_id)) order by ts.seq), '[]'::jsonb)
          from public.trip_stops ts where ts.trip_id = t.id) as stop_labels
  from public.trips t
  join public.users u on u.id = t.driver_id
  left join public.driver_profiles dp on dp.user_id = t.driver_id
  left join public.vehicles v on v.id = dp.vehicle_id
 where t.status in ('open', 'full');
