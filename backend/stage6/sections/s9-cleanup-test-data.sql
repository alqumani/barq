-- s9 — TEST-DATA CLEANUP — DO NOT RUN AT CUTOVER START.
-- =====================================================================
-- This section is SEPARATED ON PURPOSE. The main session runs it ONLY
-- at the very end of the Stage 6 cutover, AFTER the v38 app is live
-- and verified, and ONLY after the preconditions in CONTRACT.md §5 are
-- met — above all: a REAL admin account for the owner exists and has
-- been verified signing in, because this section deletes the seed
-- admin (admin@barq.jo / u-admin) along with every other seed/test
-- account. Running it early locks the owner out and deletes the data
-- the cutover verification still needs.
--
-- Safety guard: the DO block below raises unless v_confirm is flipped
-- to TRUE. Flip it ONLY when the preconditions are met.
--
-- What it deletes (public schema only): the 8 seed accounts
-- (u-admin, u-staff, u-driver1..4, u-pass1, u-pass2) and the two
-- app-registered verification accounts (proof@barq.jo,
-- points-test@barq.jo), plus every row that belongs to them across
-- trips / bookings / parcels / parcel_codes / commissions / payments /
-- complaints / notifications / points_log / subscriptions / documents
-- / driver_profiles / vehicles / users / profiles.
-- What it NEVER touches: app_state + app_state_history (the frozen
-- blob archive), audit_log (append-only), ref_counters (reference
-- numbers are historical and are NOT reset), settings / geo_* /
-- centers / zones / route_pricing (reference data).
-- The matching Supabase Auth users are deleted by the main session
-- from the dashboard (Authentication → Users) in the same sitting —
-- SQL here cannot retire Auth credentials; see CONTRACT.md §5.
-- =====================================================================
do $$
declare
  v_confirm boolean := false;  -- << FLIP TO true ONLY WHEN CONTRACT §5 PRECONDITIONS ARE MET
  v_ids uuid[];
begin
  if not v_confirm then
    raise exception 'STOP: Stage 6 test-data cleanup is guarded. Read backend/stage6/CONTRACT.md §5, meet every precondition, then flip v_confirm to true.';
  end if;

  select array_agg(id) into v_ids
    from public.users
   where app_user_id in ('u-admin','u-staff','u-driver1','u-driver2','u-driver3','u-driver4','u-pass1','u-pass2')
      or lower(email) in ('proof@barq.jo','points-test@barq.jo');
  if v_ids is null then
    raise notice 'cleanup: no seed/test users found — nothing to do';
    return;
  end if;

  delete from public.notifications where user_id = any (v_ids);
  delete from public.complaints    where user_id = any (v_ids);
  delete from public.points_log    where user_id = any (v_ids);
  delete from public.commissions   where driver_id = any (v_ids)
                                      or booking_id in (select id from public.bookings where passenger_id = any (v_ids) or driver_id = any (v_ids))
                                      or parcel_id  in (select id from public.parcels  where sender_id  = any (v_ids) or driver_id = any (v_ids));
  delete from public.payments      where payer_id = any (v_ids) or payee_id = any (v_ids);
  delete from public.parcel_codes  where parcel_id in (select id from public.parcels where sender_id = any (v_ids) or driver_id = any (v_ids));
  delete from public.parcels       where sender_id = any (v_ids) or driver_id = any (v_ids);
  delete from public.bookings      where passenger_id = any (v_ids) or driver_id = any (v_ids);
  delete from public.trips         where driver_id = any (v_ids);
  delete from public.subscriptions where driver_id = any (v_ids);
  delete from public.documents     where driver_id = any (v_ids);
  delete from public.driver_profiles where user_id = any (v_ids);
  delete from public.vehicles      where owner_user_id = any (v_ids);
  delete from public.profiles      where app_user_id in (select app_user_id from public.users where id = any (v_ids));
  delete from public.users         where id = any (v_ids);
  raise notice 'cleanup: deleted seed/test users and their data (% accounts)', array_length(v_ids, 1);
end $$;
