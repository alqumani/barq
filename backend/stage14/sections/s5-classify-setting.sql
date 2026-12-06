-- s5 — Stage 14 (hybrid locations, PRD Phase 3 item 3.3): the
-- classification radius is a SETTING.
--
-- The plan (§3.3) specifies the locality match happens «ضمن سقف
-- مسافة إعدادي» — a configurable distance ceiling: a GPS point
-- counts as "in" a locality only when it falls within this many
-- kilometres (straight-line, Haversine) of the locality's
-- admin-confirmed point. Beyond it, classification degrades to
-- the nearest centre and says so. Default 5 km — a named
-- neighbourhood's plausible catchment; the owner edits it from
-- the admin pricing/behaviour form like every other knob.
--
-- The value steers CLASSIFICATION ONLY. It is not a price input:
-- pricing keeps reading the classified locality's stored
-- distance_km through barq_locality_km, exactly as a manual
-- cascade choice does (owner ruling 2026-12-06 #6: no per-km
-- pricing; measured/GPS distance never enters the fare).
--
-- public_config is re-issued with the new key added to its select
-- list (DROP + CREATE, the Stage 9 s1 pattern — CREATE OR REPLACE
-- VIEW cannot reorder/extend columns safely, 42P16). The view
-- remains the ONLY public channel; CliQ columns stay out.
alter table public.settings add column if not exists classify_locality_radius_km numeric not null default 5
  check (classify_locality_radius_km >= 0);

drop view if exists public.public_config;
create view public.public_config
  with (security_invoker = false) as
select id, base_fare, subzone_surcharge, outside_surcharge, geo_mode,
       commission_per_passenger, commission_per_parcel, commission_collection,
       subscription_price, welcome_points, points_per_trip, viability_min_seats,
       parcel_size_factors, distance_tiers,
       booking_mode, booking_expiry_grace_minutes, acceptance_timeout_minutes,
       max_passenger_seats, faq_items, onboarding_slides,
       booking_close_minutes, private_booking_price,
       classify_locality_radius_km,
       updated_at
  from public.settings;

notify pgrst, 'reload schema';
