-- s1 — Stage 11 (Bundle 2): the settings + column groundwork for
-- items ب4 (notification schedule) and ب5 (booking close time).
--
--   settings.booking_close_minutes (ب5) — how long before a published
--     trip departs its seat booking closes. Admin-editable from the
--     settings form like every other knob; 30 is the shipped default;
--     0 disables the cutoff entirely. Enforced server-side in
--     book_trip_seats (s3) — the board/details UI only reflects it.
--
--   bookings.reminded_day_trip_at / reminded_hour_trip_at (ب4) —
--     the reminder dedupe memory, keyed BY VALUE on the trip time
--     itself (the Stage 9 s4 pattern): a booking remembers the exact
--     trip_at it was last reminded for, so re-running the reminder
--     pass inside a window inserts nothing twice, and a rescheduled
--     trip (a NEW trip_at) can legitimately remind again.
--
--   trips.started_at (ب4 + ج1) — the moment the driver pressed
--     «بدء الرحلة» on his published trip (driver_start_trip, s5).
--     It is a timestamp, NOT a new trip status: the board's
--     open/full semantics are untouched, and no GPS/proximity claim
--     is made anywhere — the start press is the honest trigger for
--     the passenger «انطلقت رحلتك» notice.
--
-- public_config is re-issued with booking_close_minutes added to its
-- select list (DROP + CREATE, the Stage 9 s1 pattern — CREATE OR
-- REPLACE VIEW cannot reorder/extend columns safely, 42P16). The
-- view remains the ONLY public channel; CliQ columns stay out.
alter table public.settings add column if not exists booking_close_minutes int not null default 30
  check (booking_close_minutes >= 0);
alter table public.bookings add column if not exists reminded_day_trip_at timestamptz;
alter table public.bookings add column if not exists reminded_hour_trip_at timestamptz;
alter table public.trips add column if not exists started_at timestamptz;

drop view if exists public.public_config;
create view public.public_config
  with (security_invoker = false) as
select id, base_fare, subzone_surcharge, outside_surcharge, geo_mode,
       commission_per_passenger, commission_per_parcel, commission_collection,
       subscription_price, welcome_points, points_per_trip, viability_min_seats,
       parcel_size_factors, distance_tiers,
       booking_mode, booking_expiry_grace_minutes, acceptance_timeout_minutes,
       max_passenger_seats, faq_items, onboarding_slides,
       booking_close_minutes,
       updated_at
  from public.settings;

notify pgrst, 'reload schema';
