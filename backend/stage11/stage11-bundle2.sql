-- BARQ Stage 11 — design-images Bundle 2 (app v43). Generated file: the
-- sections under backend/stage11/sections/ are the paste source of
-- truth (run them verbatim, in filename order). Idempotent: safe to
-- re-run. Bundle 2 = plan items ب3 (status separation + the real
-- 'boarded' state) + ب4 (the full notification schedule) + ب5
-- (booking close time) + ج1 (driver next-trip screen) + ج2 (driver
-- day summary) + ج3 (exception handling). Money model, pricing, the
-- seat cap, masking and identity: untouched. See CONTRACT.md.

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

-- s2 — Stage 11 (Bundle 2, item ب3): the 'boarded' booking state —
-- «صعد الراكب» of IMG_0660's booking-status table — as a REAL
-- lifecycle step, not a display fake:
--
--     accepted --driver_mark_boarded--> boarded --complete_booking--> completed
--
-- Stage 10's contract deferred exactly this to Bundle 2: the ticket
-- verification (ب2) validated + displayed but never wrote. Now the
-- driver's «تأكيد صعود الراكب» (IMG_0652's driver function list)
-- writes it, through the guarded writer below.
--
-- Three objects in this section:
--   1. the bookings status CHECK widened with 'boarded' (the
--      Stage 9 s5 guarded pattern: locate the constraint through
--      the catalog, and REFUSE to install if any live row carries
--      a status outside the known set — fail loudly, never drop);
--   2. driver_mark_boarded — mirrors driver_mark_no_show (Stage 10
--      s1) clause for clause, minus the seat release (a boarded
--      passenger KEEPS his seat) and minus a notification (the
--      passenger is standing in front of the driver);
--   3. complete_booking re-issued (Stage 4 s7d body) with two
--      deltas: the source states gain 'boarded', and the completion
--      notification now also asks for the rating (ب4's post-trip
--      «طلب تقييم التجربة» — the rating UI already lives in
--      «حجوزاتي»; until now nothing ever asked).
--   4. cancel_booking re-issued (Stage 9 s3 body) with one delta
--      (ب4's cancellation notice, completed): the OTHER party is
--      notified. Until now a driver/admin cancellation told the
--      DRIVER (even when he was the canceller) and never told the
--      passenger. The passenger-facing text carries the owner's
--      cancellation reality: cancelling is always free, and a fare
--      already paid to the driver is settled by the administration.
--      'boarded' is deliberately NOT added to the cancellable set:
--      a passenger who has boarded is on the vehicle — the ride is
--      completed or the driver records the outcome; the owner's
--      cancel-anytime ruling governs bookings, not a trip in motion.
do $$
declare
  v_name text;
  v_bad text;
begin
  select string_agg(distinct status, ', ') into v_bad from public.bookings
   where status not in ('pending_quote','pending_dispatch','assigned','accepted',
                        'completed','cancelled','no_driver','awaiting_driver',
                        'no_show','expired','boarded');
  if v_bad is not null then
    raise exception 'bookings carry unknown statuses (fix before Stage 11 s2): %', v_bad;
  end if;
  for v_name in
    select con.conname from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    where rel.relname = 'bookings' and con.contype = 'c'
      and pg_get_constraintdef(con.oid) like '%status%'
  loop
    execute format('alter table public.bookings drop constraint %I', v_name);
  end loop;
  alter table public.bookings add constraint bookings_status_check
    check (status in ('pending_quote','pending_dispatch','assigned','accepted',
                      'completed','cancelled','no_driver','awaiting_driver',
                      'no_show','expired','boarded'));
end;
$$;

create or replace function public.driver_mark_boarded(p_booking text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_b record;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  select * into v_b from public.bookings where app_id = p_booking for update;
  if not found then raise exception 'no booking'; end if;
  if v_b.status = 'boarded' then
    return jsonb_build_object('booking_app_id', p_booking, 'status', 'boarded', 'duplicate', true);
  end if;
  if v_b.status <> 'accepted' then raise exception 'not boardable'; end if;
  if v_b.driver_id <> v_uid and not public.is_admin() then raise exception 'not your booking'; end if;
  update public.bookings set status = 'boarded' where id = v_b.id;
  perform public.log_audit(v_app, 'تأكيد صعود راكب', 'booking', p_booking, '{}'::jsonb);
  return jsonb_build_object('booking_app_id', p_booking, 'status', 'boarded');
end;
$$;
revoke all on function public.driver_mark_boarded(text) from public, anon;
grant execute on function public.driver_mark_boarded(text) to authenticated;

-- complete_booking re-issued (Stage 4 s7d body) with exactly two
-- deltas, marked (11-a) and (11-b). Everything else — per-seat
-- commission, the one cash fare record, the guarded points award,
-- the audit — is byte-identical to s7d.
create or replace function public.complete_booking(p_booking text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_b record; v_comm numeric; v_ref text; v_pts int; v_awarded boolean := false; v_total numeric;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  select * into v_b from public.bookings where app_id = p_booking for update;
  if not found then raise exception 'no booking'; end if;
  if v_b.status = 'completed' then
    return jsonb_build_object('booking_app_id', p_booking, 'status', 'completed', 'duplicate', true);
  end if;
  -- (11-a) 'boarded' joins 'accepted' as a completable source state.
  if v_b.status not in ('accepted', 'boarded') then raise exception 'not accepted'; end if;
  if v_b.driver_id <> v_uid and not public.is_admin() then raise exception 'not your booking'; end if;
  update public.bookings set status = 'completed' where id = v_b.id;
  v_comm := (select commission_per_passenger from public.settings where id = 1) * v_b.seats;
  v_ref := public.insert_commission('passenger', p_booking, null, v_b.driver_id, v_comm);
  v_total := (v_b.price_snapshot->>'total')::numeric;
  if v_b.payment_method = 'cash' and v_total is not null then
    insert into public.payments (kind, ref_id, payer_id, payee_id, amount, method, status, direction, app_id, ref_code)
    values ('booking', p_booking, v_b.passenger_id, v_b.driver_id, v_total, 'cash', 'paid_to_driver', 'passenger_to_driver', gen_random_uuid()::text, public.next_ref_code('PAY'))
    on conflict (kind, ref_id) where kind in ('booking', 'parcel') do nothing;
  end if;
  select points_per_trip into v_pts from public.settings where id = 1;
  if v_pts > 0 then
    insert into public.points_log (user_id, delta, reason, ref_type, ref_id)
    values (v_b.passenger_id, v_pts, 'رحلة مكتملة', 'trip', p_booking)
    on conflict (user_id, ref_type, ref_id) where ref_id is not null do nothing;
    if found then
      v_awarded := true;
      update public.users set points_balance = points_balance + v_pts where id = v_b.passenger_id;
    end if;
  end if;
  -- (11-b) the completion notice now also requests the rating (ب4).
  insert into public.notifications (user_id, text)
  values (v_b.passenger_id, 'اكتملت رحلتك — شكراً لاستخدامك برق. قيّم سائقك من «حجوزاتي» لمساعدتنا على تحسين الخدمة.');
  perform public.log_audit(v_app, 'إكمال حجز', 'booking', p_booking,
    jsonb_build_object('commission_ref', v_ref, 'points_awarded', v_awarded));
  return jsonb_build_object('booking_app_id', p_booking, 'status', 'completed',
    'commission_ref', v_ref, 'points_awarded', v_awarded);
end;
$$;
revoke all on function public.complete_booking(text) from public, anon;
grant execute on function public.complete_booking(text) to authenticated;

-- cancel_booking re-issued (Stage 9 s3 body) with exactly one delta,
-- marked (11): the cancellation notice reaches the OTHER party.
create or replace function public.cancel_booking(p_booking text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_b record;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  select * into v_b from public.bookings where app_id = p_booking for update;
  if not found then raise exception 'no booking'; end if;
  if v_b.status = 'cancelled' then
    return jsonb_build_object('booking_app_id', p_booking, 'status', 'cancelled', 'duplicate', true);
  end if;
  if v_b.status not in ('pending_dispatch', 'pending_quote', 'assigned', 'accepted', 'awaiting_driver') then raise exception 'not cancellable'; end if;
  if v_b.passenger_id <> v_uid and v_b.driver_id <> v_uid and not public.is_admin() then raise exception 'not your booking'; end if;
  if v_b.trip_id is not null and v_b.status in ('accepted', 'awaiting_driver') then
    update public.trips set seats_taken = greatest(seats_taken - v_b.seats, 0),
      status = case when status = 'full' then 'open' else status end where id = v_b.trip_id;
  end if;
  update public.bookings set status = 'cancelled' where id = v_b.id;
  -- (11) ب4: whoever did NOT cancel hears about it. The passenger
  -- text carries the owner's ruling (plan §8.1): cancelling is free
  -- at any time, and a fare already paid to the driver is settled
  -- by the administration — there is no in-app refund mechanism.
  if v_b.passenger_id <> v_uid then
    insert into public.notifications (user_id, text)
    values (v_b.passenger_id, 'أُلغي حجزك (' ||
      coalesce((select name from public.centers where id = v_b.from_center), v_b.from_center) || ' ← ' ||
      coalesce((select name from public.centers where id = v_b.to_center), v_b.to_center) ||
      '). الإلغاء في برق مجاني دائماً، وأي مبلغ دفعته للسائق مباشرة تُسوّيه لك إدارة برق. يمكنك حجز رحلة أخرى من «الرحلات المنشورة».');
  end if;
  if v_b.driver_id is not null and v_b.driver_id <> v_uid then
    insert into public.notifications (user_id, text)
    values (v_b.driver_id, 'تم إلغاء حجز.');
  end if;
  perform public.log_audit(v_app, 'إلغاء حجز', 'booking', p_booking, '{}'::jsonb);
  return jsonb_build_object('booking_app_id', p_booking, 'status', 'cancelled');
end;
$$;
revoke all on function public.cancel_booking(text) from public, anon;
grant execute on function public.cancel_booking(text) to authenticated;

-- s3 — Stage 11 (Bundle 2): book_trip_seats re-issued (Stage 9 s3
-- body) with exactly two deltas, marked (11-a) and (11-b):
--
--   (11-a) ب5 — the booking close time: when the admin setting
--     booking_close_minutes (s1) is > 0, a published trip stops
--     taking seat bookings that many minutes before departure.
--     Server-side enforcement only — the client's board/details
--     merely REFLECT the cutoff; a stale client cannot book past
--     it. 0 disables the cutoff (the pre-Stage-11 behaviour).
--
--   (11-b) ب4 — the booking-confirmation row of IMG_0664's
--     notification table («بعد الحجز → تأكيد الحجز»): until now a
--     seat booking on a published trip wrote NO notification at all
--     (the pool flow's confirmation arrives later, at acceptance).
--     Instant mode: the passenger gets his confirmation at once.
--     Driver-approval mode: the passenger hears the booking is
--     with the driver, and the driver hears a booking awaits his
--     approval (his approval then sends the confirmation proper,
--     approve_trip_booking — unchanged).
--
-- Everything else — the idempotency key, the atomic seat
-- reservation, the seat cap read, the frozen price, the CliQ
-- payment row, the audit — is byte-identical to Stage 9 s3.
create or replace function public.book_trip_seats(p_trip text, p_seats int, p_pay text, p_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_trip record; v_price jsonb; v_bid uuid; v_aid text; v_taken int; v_pm text;
  v_mode text; v_cap int; v_status text;
  v_close int;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  if p_key is not null then
    select id, app_id into v_bid, v_aid from public.bookings where client_key = p_key;
    if found then return jsonb_build_object('booking_app_id', v_aid, 'booking_id', v_bid, 'duplicate', true); end if;
  end if;
  select * into v_trip from public.trips where app_id = p_trip for update;
  if not found then raise exception 'no trip'; end if;
  if v_trip.status <> 'open' then raise exception 'not open'; end if;
  if exists (select 1 from public.users where id = v_trip.driver_id and status = 'suspended') then raise exception 'unavailable'; end if;
  select booking_mode, max_passenger_seats, booking_close_minutes into v_mode, v_cap, v_close from public.settings where id = 1;
  v_cap := coalesce(v_cap, 4);
  -- (11-a) ب5: the booking window closes booking_close_minutes
  -- before departure (0 = never closes early). Future window only —
  -- a trip whose time already passed is not "closed", it is gone
  -- (the board never offers it; pre-Stage-11 behaviour for such a
  -- direct call is unchanged).
  if coalesce(v_close, 0) > 0 and v_trip.trip_at > now()
     and v_trip.trip_at <= now() + make_interval(mins => v_close) then
    raise exception 'booking closed';
  end if;
  if p_seats is null or p_seats < 1 or p_seats > v_cap then raise exception 'seats out of range'; end if;
  if v_trip.seats_taken + p_seats > v_trip.seats_total then raise exception 'full'; end if;
  v_pm := coalesce(p_pay, 'cash');
  if v_pm not in ('cash', 'cliq') then raise exception 'bad pay'; end if;
  v_price := public.barq_price_trip(v_trip.from_center, v_trip.to_center, p_seats, null, null, null, null);
  v_taken := v_trip.seats_taken + p_seats;
  v_aid := gen_random_uuid()::text;
  v_status := case when coalesce(v_mode, 'instant') = 'driver_approval' then 'awaiting_driver' else 'accepted' end;
  update public.trips set seats_taken = v_taken,
    status = case when v_taken >= seats_total then 'full' else 'open' end where id = v_trip.id;
  insert into public.bookings (passenger_id, driver_id, trip_id, from_center, to_center,
    trip_at, seats, status, payment_method, payment_status,
    price_snapshot, app_id, client_key, passenger_name, passenger_phone)
  values (v_uid, v_trip.driver_id, v_trip.id, v_trip.from_center, v_trip.to_center,
    v_trip.trip_at, p_seats, v_status, v_pm,
    case when v_pm = 'cliq' then 'pending_driver_confirmation' else null end,
    v_price, v_aid, p_key,
    case when v_status = 'accepted' then (select name from public.users where id = v_uid) else null end,
    case when v_status = 'accepted' then (select phone from public.users where id = v_uid) else null end)
  returning id into v_bid;
  if v_pm = 'cliq' then
    perform public.insert_payment_row('booking', v_aid, v_uid, v_trip.driver_id,
      (v_price->>'total')::numeric, 'cliq', 'pending_driver_confirmation', 'passenger_to_driver');
  end if;
  -- (11-b) ب4: the confirmation notices.
  if v_status = 'accepted' then
    insert into public.notifications (user_id, text)
    values (v_uid, '✔ تم تأكيد حجزك — رحلة ' ||
      coalesce((select name from public.centers where id = v_trip.from_center), v_trip.from_center) || ' ← ' ||
      coalesce((select name from public.centers where id = v_trip.to_center), v_trip.to_center) ||
      ' — تظهر التذكرة والتفاصيل في «حجوزاتي».');
  else
    insert into public.notifications (user_id, text)
    values (v_uid, '🪑 تم استلام طلب حجزك — رحلة ' ||
      coalesce((select name from public.centers where id = v_trip.from_center), v_trip.from_center) || ' ← ' ||
      coalesce((select name from public.centers where id = v_trip.to_center), v_trip.to_center) ||
      ' — بانتظار موافقة سائق الرحلة، وسنعلمك فور الموافقة.');
    insert into public.notifications (user_id, text)
    values (v_trip.driver_id, '🪑 حجز جديد بانتظار موافقتك على رحلتك المنشورة.');
  end if;
  perform public.log_audit(v_app, 'حجز مقاعد', 'booking', v_aid,
    jsonb_build_object('trip', p_trip, 'seats', p_seats, 'mode', coalesce(v_mode, 'instant')));
  return jsonb_build_object('booking_app_id', v_aid, 'booking_id', v_bid, 'duplicate', false,
    'total', (v_price->>'total')::numeric, 'seats_taken', v_taken, 'status', v_status);
end;
$$;
revoke all on function public.book_trip_seats(text, int, text, text) from public, anon;
grant execute on function public.book_trip_seats(text, int, text, text) to authenticated;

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

-- s5 — Stage 11 (Bundle 2, items ج3 + the ب4 «اقتراب المركبة» row):
-- operational exception handling for published trips, built as
-- status/flow + notifications over the EXISTING objects — no new
-- subsystem, no new tables.
--
--   driver_start_trip(p_trip) — the driver's «بدء الرحلة» press
--     (IMG_0652). Stamps trips.started_at (s1) and notifies every
--     passenger with a live booking on the trip that the trip has
--     departed. This press is ب4's honest «عند اقتراب السائق»
--     trigger: BARQ has no live GPS proximity feed, so nothing
--     anywhere claims the vehicle is "near" — the notice says the
--     trip has started and asks passengers to be at the pickup
--     point. Idempotent (a second press returns duplicate).
--
--   driver_report_trip_issue(p_trip, p_kind, p_note) — the driver
--     reports a problem on HIS trip: 'breakdown' (تعطل المركبة) or
--     'delay' (تأخر الرحلة) from IMG_0664/0665's exception list.
--     Every admin is notified (kind + driver + route + the note
--     verbatim); the trip's live passengers are notified with the
--     kind-appropriate text. The trip itself is NOT cancelled by a
--     report — cancellation is the admin's call (below), so a
--     delay never strands a booking silently.
--
--   admin_cancel_trip(p_trip, p_reason) — the admin procedure for
--     trip cancellation AND for driver absence (IMG_0664): the
--     trip closes ('cancelled'), every live booking on it
--     (accepted / awaiting_driver / assigned) is cancelled, each
--     passenger is notified individually with the reason + the
--     owner's refund reality (payment went to the driver; the
--     administration settles it), and the driver is notified too.
--     'boarded' bookings are NOT touched — those passengers are
--     already on the vehicle; the driver completes them as usual.
--     The reason is mandatory (the reject_parcel_suspicious rule).
--
-- The trips status CHECK is (re)issued first with the same guarded
-- pattern as s2: 'cancelled' joins the known set ('open', 'full',
-- 'done' — 'done' is the seeded terminal state), and the block
-- refuses to install if a live trip carries anything else.
do $$
declare
  v_name text;
  v_bad text;
begin
  select string_agg(distinct status, ', ') into v_bad from public.trips
   where status not in ('open','full','done','cancelled');
  if v_bad is not null then
    raise exception 'trips carry unknown statuses (fix before Stage 11 s5): %', v_bad;
  end if;
  for v_name in
    select con.conname from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    where rel.relname = 'trips' and con.contype = 'c'
      and pg_get_constraintdef(con.oid) like '%status%'
  loop
    execute format('alter table public.trips drop constraint %I', v_name);
  end loop;
  alter table public.trips add constraint trips_status_check
    check (status in ('open','full','done','cancelled'));
end;
$$;

create or replace function public.driver_start_trip(p_trip text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_t record;
  v_n int := 0;
  r record;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  select * into v_t from public.trips where app_id = p_trip for update;
  if not found then raise exception 'no trip'; end if;
  if v_t.driver_id <> v_uid and not public.is_admin() then raise exception 'not your trip'; end if;
  if v_t.status not in ('open', 'full') then raise exception 'trip not startable'; end if;
  if v_t.started_at is not null then
    return jsonb_build_object('trip_app_id', p_trip, 'started', true, 'duplicate', true, 'notified', 0);
  end if;
  update public.trips set started_at = now() where id = v_t.id;
  for r in
    select passenger_id from public.bookings
    where trip_id = v_t.id and status in ('accepted', 'boarded')
  loop
    insert into public.notifications (user_id, text)
    values (r.passenger_id, '🚗 انطلقت رحلتك — ' ||
      coalesce((select name from public.centers where id = v_t.from_center), v_t.from_center) || ' ← ' ||
      coalesce((select name from public.centers where id = v_t.to_center), v_t.to_center) ||
      ' — سائقك بدأ الرحلة، كونوا جاهزين عند نقطة الصعود.');
    v_n := v_n + 1;
  end loop;
  perform public.log_audit(v_app, 'بدء رحلة منشورة', 'trip', p_trip,
    jsonb_build_object('notified', v_n));
  return jsonb_build_object('trip_app_id', p_trip, 'started', true, 'duplicate', false, 'notified', v_n);
end;
$$;
revoke all on function public.driver_start_trip(text) from public, anon;
grant execute on function public.driver_start_trip(text) to authenticated;

create or replace function public.driver_report_trip_issue(p_trip text, p_kind text, p_note text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_t record;
  v_note text := btrim(coalesce(p_note, ''));
  v_kind_ar text;
  v_admins int := 0;
  v_passengers int := 0;
  r record;
  a record;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  if p_kind not in ('breakdown', 'delay') then raise exception 'bad kind'; end if;
  if length(v_note) > 500 then raise exception 'note too long'; end if;
  select * into v_t from public.trips where app_id = p_trip for update;
  if not found then raise exception 'no trip'; end if;
  if v_t.driver_id <> v_uid and not public.is_admin() then raise exception 'not your trip'; end if;
  if v_t.status not in ('open', 'full') then raise exception 'trip not active'; end if;
  v_kind_ar := case p_kind when 'breakdown' then 'تعطل المركبة' else 'تأخر الرحلة' end;
  for a in select id from public.users where role = 'admin' loop
    insert into public.notifications (user_id, text)
    values (a.id, '⚠ بلاغ سائق: ' || v_kind_ar || ' — رحلة ' ||
      coalesce((select name from public.users where id = v_t.driver_id), '') || ' (' ||
      coalesce((select name from public.centers where id = v_t.from_center), v_t.from_center) || ' ← ' ||
      coalesce((select name from public.centers where id = v_t.to_center), v_t.to_center) || ')' ||
      case when v_note <> '' then ': ' || v_note else '' end);
    v_admins := v_admins + 1;
  end loop;
  for r in
    select passenger_id from public.bookings
    where trip_id = v_t.id and status in ('accepted', 'boarded', 'awaiting_driver')
  loop
    insert into public.notifications (user_id, text)
    values (r.passenger_id, case p_kind
      when 'delay' then '⏱ تنبيه: رحلتك (' ||
        coalesce((select name from public.centers where id = v_t.from_center), v_t.from_center) || ' ← ' ||
        coalesce((select name from public.centers where id = v_t.to_center), v_t.to_center) ||
        ') ستتأخر عن موعدها' || case when v_note <> '' then ' — ' || v_note else '' end || '. نعتذر عن الإزعاج وسنعلمك بأي تحديث.'
      else '⚠ حدثت مشكلة في مركبة رحلتك (' ||
        coalesce((select name from public.centers where id = v_t.from_center), v_t.from_center) || ' ← ' ||
        coalesce((select name from public.centers where id = v_t.to_center), v_t.to_center) ||
        ') — إدارة برق تتابع الأمر الآن وستعلمك بأي تحديث أو ترتيب بديل.'
    end);
    v_passengers := v_passengers + 1;
  end loop;
  perform public.log_audit(v_app, 'بلاغ مشكلة رحلة: ' || v_kind_ar, 'trip', p_trip,
    jsonb_build_object('kind', p_kind, 'note', v_note, 'admins_notified', v_admins, 'passengers_notified', v_passengers));
  return jsonb_build_object('trip_app_id', p_trip, 'kind', p_kind,
    'admins_notified', v_admins, 'passengers_notified', v_passengers);
end;
$$;
revoke all on function public.driver_report_trip_issue(text, text, text) from public, anon;
grant execute on function public.driver_report_trip_issue(text, text, text) to authenticated;

create or replace function public.admin_cancel_trip(p_trip text, p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_t record;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_n int := 0;
  r record;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if not public.is_admin() then raise exception 'admin only'; end if;
  if v_reason = '' then raise exception 'reason required'; end if;
  if length(v_reason) > 500 then raise exception 'reason too long'; end if;
  select * into v_t from public.trips where app_id = p_trip for update;
  if not found then raise exception 'no trip'; end if;
  if v_t.status = 'cancelled' then
    return jsonb_build_object('trip_app_id', p_trip, 'status', 'cancelled', 'duplicate', true, 'bookings_cancelled', 0);
  end if;
  if v_t.status not in ('open', 'full') then raise exception 'trip not cancellable'; end if;
  update public.trips set status = 'cancelled' where id = v_t.id;
  for r in
    select id, passenger_id from public.bookings
    where trip_id = v_t.id and status in ('accepted', 'awaiting_driver', 'assigned')
    for update
  loop
    update public.bookings set status = 'cancelled' where id = r.id;
    insert into public.notifications (user_id, text)
    values (r.passenger_id, 'أُلغيت رحلتك (' ||
      coalesce((select name from public.centers where id = v_t.from_center), v_t.from_center) || ' ← ' ||
      coalesce((select name from public.centers where id = v_t.to_center), v_t.to_center) ||
      ') من إدارة برق: ' || v_reason ||
      '. الإلغاء مجاني دائماً، وأي مبلغ دفعته للسائق مباشرة تُسوّيه لك إدارة برق. يمكنك حجز رحلة أخرى من «الرحلات المنشورة».');
    v_n := v_n + 1;
  end loop;
  if v_t.driver_id is not null and v_t.driver_id <> v_uid then
    insert into public.notifications (user_id, text)
    values (v_t.driver_id, 'أُلغيت رحلتك المنشورة (' ||
      coalesce((select name from public.centers where id = v_t.from_center), v_t.from_center) || ' ← ' ||
      coalesce((select name from public.centers where id = v_t.to_center), v_t.to_center) ||
      ') من إدارة برق: ' || v_reason);
  end if;
  perform public.log_audit(v_app, 'إلغاء رحلة منشورة', 'trip', p_trip,
    jsonb_build_object('reason', v_reason, 'bookings_cancelled', v_n));
  return jsonb_build_object('trip_app_id', p_trip, 'status', 'cancelled', 'duplicate', false, 'bookings_cancelled', v_n);
end;
$$;
revoke all on function public.admin_cancel_trip(text, text) from public, anon;
grant execute on function public.admin_cancel_trip(text, text) to authenticated;

