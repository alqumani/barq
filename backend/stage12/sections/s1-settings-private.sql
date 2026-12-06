-- s1 — Stage 12 (group booking + waitlist): the settings + column
-- groundwork.
--
--   settings.private_booking_price — the owner's ruling
--     (2026-12-06 14:40, amended 14:46): a customer booking the
--     WHOLE car for himself pays a flat 15 JOD — NOT 4 × the seat
--     fare (the owner's first formulation) and NOT a per-seat
--     computation. It is an admin-editable settings value like
--     every other price knob (the owner edits prices at any time),
--     defaulting to 15.00. Enforced server-side in
--     book_trip_private (s2) — the client only displays it.
--
--   bookings.is_private — marks a booking row as a whole-car
--     private booking (s2). A display + reporting flag: the row is
--     otherwise an ordinary trip booking (seats = the trip's
--     seats_total, the usual status lifecycle, the usual payment
--     handshake, the usual commission path in complete_booking).
--
-- public_config is re-issued with private_booking_price added to
-- its select list (DROP + CREATE, the Stage 9 s1 pattern — CREATE
-- OR REPLACE VIEW cannot reorder/extend columns safely, 42P16).
-- The view remains the ONLY public channel; CliQ columns stay out.
alter table public.settings add column if not exists private_booking_price numeric not null default 15
  check (private_booking_price >= 0);
alter table public.bookings add column if not exists is_private boolean not null default false;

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
       updated_at
  from public.settings;

notify pgrst, 'reload schema';
