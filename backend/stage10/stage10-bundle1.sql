-- BARQ Stage 10 — design-images Bundle 1 (app v42). Generated file: the
-- sections under backend/stage10/sections/ are the paste source of
-- truth (run them verbatim, in filename order). Idempotent: safe to
-- re-run. The bundle is client-first: the timetable board (أ1), the
-- trip-details card (أ2), the e-ticket (ب1) and the driver's ticket
-- verification (ب2) need NO schema change — the single section below
-- adds driver_mark_no_show, the guarded writer for the driver's own
-- «لم يحضر» action at boarding (IMG_0652), mirroring cancel_booking.
-- The 'no_show' status itself already exists (Stage 9 s5). Money
-- model, pricing, masking and the seat cap: untouched.

-- s1 — Stage 10 (Bundle 1, item ب2): driver_mark_no_show — the one
-- server object Stage 10 needs. Everything else in the bundle (the
-- timetable board أ1, the trip-details card أ2, the e-ticket ب1 and
-- the ticket verification ب2) is client-side over objects that
-- already exist: the driver verifies a ticket against the bookings
-- rows he is already a party to (RLS gives him exactly those), and
-- the QR payload is checked against his own loaded bookings.
--
-- Why this RPC exists: until now 'no_show' could only be produced by
-- the Stage 9 sweep (an accepted booking whose trip time + grace had
-- passed). The design images (IMG_0652) list «تسجيل عدم حضور الراكب»
-- among the driver's own functions at boarding time, so the driver
-- needs a guarded writer of his own.
--
-- The body mirrors cancel_booking (Stage 9 s3) clause for clause:
-- profile + suspension gates, row lock, idempotent duplicate on the
-- terminal state, party check, seat release on trip-linked accepted
-- bookings (reopening a 'full' trip), passenger notification, audit.
-- Differences from cancel_booking, all deliberate:
--   * ONLY the assigned driver (or an admin) may call it — the
--     passenger cannot mark himself no-show;
--   * the source states are ('assigned','accepted') — a pool request
--     nobody accepted is the sweep's/timeout's business, not this;
--   * the terminal state is 'no_show' (already in the Stage 9 s5
--     status CHECK — no constraint change in this stage).
create or replace function public.driver_mark_no_show(p_booking text)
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
  if v_b.status = 'no_show' then
    return jsonb_build_object('booking_app_id', p_booking, 'status', 'no_show', 'duplicate', true);
  end if;
  if v_b.status not in ('assigned', 'accepted') then raise exception 'not no-showable'; end if;
  if v_b.driver_id <> v_uid and not public.is_admin() then raise exception 'not your booking'; end if;
  if v_b.trip_id is not null and v_b.status = 'accepted' then
    update public.trips set seats_taken = greatest(seats_taken - v_b.seats, 0),
      status = case when status = 'full' then 'open' else status end where id = v_b.trip_id;
  end if;
  update public.bookings set status = 'no_show' where id = v_b.id;
  insert into public.notifications (user_id, text)
  values (v_b.passenger_id, 'سجّل سائق رحلتك عدم حضورك عند نقطة الصعود. إن كان هناك خطأ، تواصل مع الدعم.');
  perform public.log_audit(v_app, 'تسجيل عدم حضور راكب', 'booking', p_booking, '{}'::jsonb);
  return jsonb_build_object('booking_app_id', p_booking, 'status', 'no_show');
end;
$$;
revoke all on function public.driver_mark_no_show(text) from public, anon;
grant execute on function public.driver_mark_no_show(text) to authenticated;
