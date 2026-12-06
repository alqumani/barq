-- s5 — Stage 9 (PRD Phase 1, item 1.6): the two missing booking
-- states of PRD §6.6 — 'no_show' and 'expired' — plus the time-based
-- sweep that produces them, and the acceptance-timeout HOOK of
-- §28 item 8 (mechanism built, value left at the owner's: the
-- setting ships 0 = disabled, so nothing below changes any live
-- behaviour until the owner sets a number).
--
-- The status CHECK is (re)issued against the constraint name found
-- in the catalog (the original schema named it bookings_status_
-- check; the lookup keeps this section verbatim-safe either way).
-- A pre-flight guard refuses to install the constraint if any live
-- row carries a status outside the known set — fail loudly here,
-- never silently at insert time.
do $$
declare
  v_name text;
  v_bad text;
begin
  select string_agg(distinct status, ', ') into v_bad from public.bookings
   where status not in ('pending_quote','pending_dispatch','assigned','accepted',
                        'completed','cancelled','no_driver','awaiting_driver',
                        'no_show','expired');
  if v_bad is not null then
    raise exception 'bookings carry unknown statuses (fix before Stage 9 s5): %', v_bad;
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
                      'no_show','expired'));
end;
$$;

-- sweep_booking_states(): called by the client on app load (any
-- role; idempotent). Transitions, all keyed on trip_at + the grace
-- setting (settings.booking_expiry_grace_minutes, default 60):
--   pending_dispatch past trip time + grace  -> 'expired'  (+ notify passenger)
--   accepted         past trip time + grace  -> 'no_show'  (+ notify passenger)
--   pending_dispatch older than the acceptance timeout -> 'no_driver'
--     (+ notify passenger) — ONLY when acceptance_timeout_minutes > 0.
--     The timeout is measured from the row's created_at; with the
--     shipped default of 0 this branch never runs.
create or replace function public.sweep_booking_states()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_grace int;
  v_timeout int;
  v_expired int := 0;
  v_noshow int := 0;
  v_timed_out int := 0;
  r record;
begin
  if v_app is null then raise exception 'no profile'; end if;
  select booking_expiry_grace_minutes, acceptance_timeout_minutes
    into v_grace, v_timeout from public.settings where id = 1;
  v_grace := coalesce(v_grace, 60);
  v_timeout := coalesce(v_timeout, 0);

  for r in
    select id, passenger_id from public.bookings
    where status = 'pending_dispatch'
      and trip_at + make_interval(mins => v_grace) < now()
    for update
  loop
    update public.bookings set status = 'expired' where id = r.id;
    insert into public.notifications (user_id, text)
    values (r.passenger_id, 'انتهت صلاحية طلب حجزك — لم يقبله أي سائق قبل موعد الرحلة. يمكنك إنشاء طلب جديد من «اطلب رحلة».');
    v_expired := v_expired + 1;
  end loop;

  for r in
    select id, passenger_id from public.bookings
    where status = 'accepted'
      and trip_at + make_interval(mins => v_grace) < now()
    for update
  loop
    update public.bookings set status = 'no_show' where id = r.id;
    insert into public.notifications (user_id, text)
    values (r.passenger_id, 'سُجّل حجزك «لم يحضر الراكب» لأن موعد الرحلة مضى دون إكمالها.');
    v_noshow := v_noshow + 1;
  end loop;

  if v_timeout > 0 then
    for r in
      select id, passenger_id from public.bookings
      where status = 'pending_dispatch'
        and created_at + make_interval(mins => v_timeout) < now()
        and trip_at + make_interval(mins => v_grace) >= now()
      for update
    loop
      update public.bookings set status = 'no_driver' where id = r.id;
      insert into public.notifications (user_id, text)
      values (r.passenger_id, 'لا يوجد سائق متاح لطلبك حالياً — انتهت مهلة القبول. سيبقى الطلب ظاهراً في حجوزاتك ويمكنك المحاولة لاحقاً.');
      v_timed_out := v_timed_out + 1;
    end loop;
  end if;

  return jsonb_build_object('expired', v_expired, 'no_show', v_noshow, 'timed_out', v_timed_out);
end;
$$;
revoke all on function public.sweep_booking_states() from public, anon;
grant execute on function public.sweep_booking_states() to authenticated;
