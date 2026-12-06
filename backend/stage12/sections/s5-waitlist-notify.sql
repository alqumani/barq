-- s5 — Stage 12: run_waitlist_notifications — the waitlist pass.
--
-- WHY A PASS, NOT HOOKS IN THE RELEASE WRITERS: seats free up in
-- several places (cancel_booking, driver_mark_no_show,
-- decline_trip_booking, the sweep's transitions). Re-issuing every
-- one of them to add a notify call would touch four guarded money
-- writers for a display concern — and the NEXT release path would
-- silently miss the hook. This pass instead derives everything
-- from CURRENT STATE (the Stage 9 s4/s5 maintenance pattern: any
-- authenticated caller, idempotent, client-triggered on load with
-- the same 10-minute throttle as run_phase1_maintenance /
-- sweep_booking_states / run_booking_reminders). A release can be
-- DELAYED by the throttle, never MISSED: whenever any client next
-- opens the app, the pass sees the freed seats and the queue as
-- they are. The cancelling passenger's own client also calls it
-- immediately after his cancel succeeds.
--
-- The pass does three things, in order:
--   1. EXPIRE: active entries whose trip is no longer a live
--      future published trip (cancelled/done/departed) → 'expired'.
--      No notification — there is nothing to book.
--   2. RECONCILE: active entries whose passenger now holds a live
--      booking on the trip (accepted / awaiting_driver / assigned
--      / boarded) → 'booked'. No notification — he already has his
--      seats; this just closes his queue place.
--   3. NOTIFY: per live trip, walk the 'waiting' entries in strict
--      FIFO order (created_at, id). The notification budget is the
--      trip's free seats MINUS the seats of entries already
--      'notified' and still unbooked (a notified passenger may
--      still claim them). An entry is notified only if its full
--      request fits the remaining budget; the walk STOPS at the
--      first entry that does not fit — queue order is never
--      skipped. Notifying flips the entry to 'notified' and stamps
--      notified_at + notified_seats_taken (the trip's seats_taken
--      at that moment) — the status flip IS the dedupe: an entry
--      is notified at most once per queue place.
--
-- A notification is an ALERT, not a reservation: no seats are held
-- for the notified passenger, and booking stays first-come-first-
-- served on the board (the notification text says so). Holding
-- seats would need a claim-window value the owner has not set;
-- inventing one is not this stage's call.
create or replace function public.run_waitlist_notifications()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_expired int := 0;
  v_booked int := 0;
  v_notified int := 0;
  r record;
  t record;
  w record;
  v_budget int;
begin
  if v_app is null then raise exception 'no profile'; end if;

  -- 1. expire stale entries (trip gone or departed)
  for r in
    select w.id from public.trip_waitlist w
    join public.trips tr on tr.id = w.trip_id
    where w.status in ('waiting', 'notified')
      and (tr.status not in ('open', 'full') or tr.trip_at <= now())
    for update of w
  loop
    update public.trip_waitlist set status = 'expired' where id = r.id;
    v_expired := v_expired + 1;
  end loop;

  -- 2. reconcile: the passenger booked the trip himself
  for r in
    select w.id from public.trip_waitlist w
    where w.status in ('waiting', 'notified')
      and exists (select 1 from public.bookings b
                  where b.trip_id = w.trip_id and b.passenger_id = w.passenger_id
                    and b.status in ('accepted', 'awaiting_driver', 'assigned', 'boarded'))
    for update
  loop
    update public.trip_waitlist set status = 'booked' where id = r.id;
    v_booked := v_booked + 1;
  end loop;

  -- 3. notify, per trip, strict FIFO against the free-seat budget
  for t in
    select * from public.trips
    where status in ('open', 'full') and trip_at > now()
      and exists (select 1 from public.trip_waitlist w
                  where w.trip_id = trips.id and w.status = 'waiting')
    order by trip_at
  loop
    v_budget := t.seats_total - t.seats_taken
      - coalesce((select sum(seats) from public.trip_waitlist
                  where trip_id = t.id and status = 'notified'), 0);
    if v_budget <= 0 then continue; end if;
    for w in
      select * from public.trip_waitlist
      where trip_id = t.id and status = 'waiting'
      order by created_at, id
      for update
    loop
      if w.seats > v_budget then exit; end if; -- strict FIFO: never skip the head
      update public.trip_waitlist
        set status = 'notified', notified_at = now(), notified_seats_taken = t.seats_taken
        where id = w.id;
      insert into public.notifications (user_id, text)
      values (w.passenger_id, '🔔 توفرت مقاعد في رحلتك المنتظرة — ' ||
        coalesce((select name from public.centers where id = t.from_center), t.from_center) || ' ← ' ||
        coalesce((select name from public.centers where id = t.to_center), t.to_center) ||
        ' — المقاعد لا تُحجز باسمك؛ احجز الآن من «الرحلات» قبل أن تكتمل الرحلة من جديد.');
      v_budget := v_budget - w.seats;
      v_notified := v_notified + 1;
    end loop;
  end loop;

  return jsonb_build_object('notified', v_notified, 'expired', v_expired, 'booked', v_booked);
end;
$$;
revoke all on function public.run_waitlist_notifications() from public, anon;
grant execute on function public.run_waitlist_notifications() to authenticated;
