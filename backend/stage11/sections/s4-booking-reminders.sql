-- s4 — Stage 11 (Bundle 2, item ب4): the two time-based rows of
-- IMG_0664's notification table that Stage 9 left unbuilt —
--   «قبل الرحلة بيوم → تذكير بالرحلة»
--   «قبل الرحلة بساعة → تذكير بموعد الانطلاق»
-- (Plan §2 item 8 flagged exactly this gap in the Stage 5 system.)
--
-- run_booking_reminders() follows the Stage 9 s4 pattern exactly:
-- any authenticated caller, idempotent, dedupe BY VALUE — each
-- booking remembers the trip_at it was last reminded for
-- (reminded_day_trip_at / reminded_hour_trip_at, s1), so a second
-- run inside the same window inserts nothing, and a rescheduled
-- trip (new trip_at) can remind again. The client triggers it from
-- the same throttled on-load maintenance pass as
-- run_phase1_maintenance / sweep_booking_states.
--
-- Windows (the two never overlap for the same booking):
--   day:  now() + 1h  <  trip_at  <=  now() + 24h
--   hour: now()        <  trip_at  <=  now() + 1h
-- A booking created inside the day window still gets its day
-- reminder on the next maintenance pass; a booking created inside
-- the final hour gets only the hour reminder (the day window has
-- already passed it by) — one notice per window, never two at once.
--
-- Eligible bookings are the LIVE ones a passenger is still
-- travelling on: accepted / boarded (driver assigned or trip
-- booked) plus assigned / awaiting_driver (a driver is designated
-- and the trip is real, even though confirmation is pending).
-- Pool requests with no driver yet (pending_dispatch /
-- pending_quote) are NOT reminded — there is no confirmed ride to
-- remind about.
create or replace function public.run_booking_reminders()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_day int := 0;
  v_hour int := 0;
  r record;
begin
  if v_app is null then raise exception 'no profile'; end if;

  for r in
    select id, passenger_id, from_center, to_center, trip_at from public.bookings
    where status in ('accepted', 'boarded', 'assigned', 'awaiting_driver')
      and trip_at > now() + interval '1 hour'
      and trip_at <= now() + interval '24 hours'
      and reminded_day_trip_at is distinct from trip_at
    for update
  loop
    insert into public.notifications (user_id, text)
    values (r.passenger_id, '🔔 تذكير رحلتك غداً — ' ||
      coalesce((select name from public.centers where id = r.from_center), r.from_center) || ' ← ' ||
      coalesce((select name from public.centers where id = r.to_center), r.to_center) ||
      ' بتاريخ ' || to_char(r.trip_at at time zone 'Asia/Amman', 'YYYY-MM-DD') ||
      ' الساعة ' || to_char(r.trip_at at time zone 'Asia/Amman', 'HH24:MI') ||
      ' — جهّز نفسك وتأكد من نقطة الصعود في «حجوزاتي».');
    update public.bookings set reminded_day_trip_at = trip_at where id = r.id;
    v_day := v_day + 1;
  end loop;

  for r in
    select id, passenger_id, from_center, to_center, trip_at from public.bookings
    where status in ('accepted', 'boarded', 'assigned', 'awaiting_driver')
      and trip_at > now()
      and trip_at <= now() + interval '1 hour'
      and reminded_hour_trip_at is distinct from trip_at
    for update
  loop
    insert into public.notifications (user_id, text)
    values (r.passenger_id, '⏰ رحلتك تنطلق خلال ساعة تقريباً — ' ||
      coalesce((select name from public.centers where id = r.from_center), r.from_center) || ' ← ' ||
      coalesce((select name from public.centers where id = r.to_center), r.to_center) ||
      ' — كونوا عند نقطة الصعود قبل الموعد، وتذكرة رحلتك في «حجوزاتي».');
    update public.bookings set reminded_hour_trip_at = trip_at where id = r.id;
    v_hour := v_hour + 1;
  end loop;

  return jsonb_build_object('day_reminders', v_day, 'hour_reminders', v_hour);
end;
$$;
revoke all on function public.run_booking_reminders() from public, anon;
grant execute on function public.run_booking_reminders() to authenticated;
