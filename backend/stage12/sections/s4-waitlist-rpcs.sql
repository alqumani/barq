-- s4 — Stage 12: the waitlist writers — join_waitlist /
-- leave_waitlist. Both mirror the guarded-RPC pattern of the
-- booking writers (profile + suspension gates, row locks,
-- idempotent duplicates, audit).
--
-- join_waitlist(p_trip, p_seats): the queue is for passengers who
-- CANNOT book right now. The guards say exactly that:
--   * the trip must be a live published trip (open/full, future);
--   * the caller may not be the trip's own driver;
--   * p_seats must be within the settings seat cap;
--   * if the requested seats ARE available, the answer is
--     'seats available' — book them, don't queue for them;
--   * a caller already holding a live booking on the trip is
--     'already booked', not a queue entry;
--   * a caller already in the queue gets his existing entry back
--     (duplicate) — the partial unique index (s3) makes a second
--     active entry impossible anyway.
-- The return carries the caller's 1-based FIFO position among the
-- trip's active entries.
create or replace function public.join_waitlist(p_trip text, p_seats int)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_trip record; v_cap int; v_existing record; v_aid text; v_pos int;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  select * into v_trip from public.trips where app_id = p_trip for update;
  if not found then raise exception 'no trip'; end if;
  if v_trip.status not in ('open', 'full') then raise exception 'trip not waitlistable'; end if;
  if v_trip.trip_at <= now() then raise exception 'trip gone'; end if;
  if v_trip.driver_id = v_uid then raise exception 'own trip'; end if;
  select max_passenger_seats into v_cap from public.settings where id = 1;
  if p_seats is null or p_seats < 1 or p_seats > coalesce(v_cap, 4) then raise exception 'seats out of range'; end if;
  if v_trip.seats_total - v_trip.seats_taken >= p_seats then raise exception 'seats available'; end if;
  if exists (select 1 from public.bookings
             where trip_id = v_trip.id and passenger_id = v_uid
               and status in ('accepted', 'awaiting_driver', 'assigned', 'boarded')) then
    raise exception 'already booked';
  end if;
  select * into v_existing from public.trip_waitlist
   where trip_id = v_trip.id and passenger_id = v_uid and status in ('waiting', 'notified');
  if found then
    select count(*) into v_pos from public.trip_waitlist
     where trip_id = v_trip.id and status in ('waiting', 'notified')
       and (created_at, id) <= (v_existing.created_at, v_existing.id);
    return jsonb_build_object('waitlist_app_id', v_existing.app_id, 'trip_app_id', p_trip,
      'seats', v_existing.seats, 'status', v_existing.status, 'duplicate', true, 'position', v_pos);
  end if;
  v_aid := gen_random_uuid()::text;
  insert into public.trip_waitlist (app_id, trip_id, passenger_id, seats)
  values (v_aid, v_trip.id, v_uid, p_seats);
  select count(*) into v_pos from public.trip_waitlist
   where trip_id = v_trip.id and status in ('waiting', 'notified');
  perform public.log_audit(v_app, 'انضمام لقائمة انتظار رحلة', 'trip', p_trip,
    jsonb_build_object('seats', p_seats, 'position', v_pos));
  return jsonb_build_object('waitlist_app_id', v_aid, 'trip_app_id', p_trip,
    'seats', p_seats, 'status', 'waiting', 'duplicate', false, 'position', v_pos);
end;
$$;
revoke all on function public.join_waitlist(text, int) from public, anon;
grant execute on function public.join_waitlist(text, int) to authenticated;

-- leave_waitlist(p_trip): the caller gives up his queue place.
-- Idempotent: leaving twice returns the terminal state as a
-- duplicate; never having joined is the only refusal.
create or replace function public.leave_waitlist(p_trip text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_trip record; v_w record;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  select * into v_trip from public.trips where app_id = p_trip;
  if not found then raise exception 'no trip'; end if;
  select * into v_w from public.trip_waitlist
   where trip_id = v_trip.id and passenger_id = v_uid and status in ('waiting', 'notified')
   for update;
  if not found then
    if exists (select 1 from public.trip_waitlist
               where trip_id = v_trip.id and passenger_id = v_uid and status = 'left') then
      return jsonb_build_object('trip_app_id', p_trip, 'status', 'left', 'duplicate', true);
    end if;
    raise exception 'not waiting';
  end if;
  update public.trip_waitlist set status = 'left' where id = v_w.id;
  perform public.log_audit(v_app, 'مغادرة قائمة انتظار رحلة', 'trip', p_trip, '{}'::jsonb);
  return jsonb_build_object('trip_app_id', p_trip, 'status', 'left', 'duplicate', false);
end;
$$;
revoke all on function public.leave_waitlist(text) from public, anon;
grant execute on function public.leave_waitlist(text) to authenticated;
