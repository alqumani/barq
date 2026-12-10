-- 03-item3-delta.sql — post-2026-12-08 production delta, item 3 (server scheduler).
-- Source: stage32/s2-maintenance-prep.sql (pg_cron creation line removed: unavailable locally, see GAPS.md)
--         + stage32/s3-maintenance-wrapper-switch.sql (verbatim).
-- Sweep impl is the corrected stage-9-design body (TEST_RESULTS §75).
-- s2-maintenance-prep.sql — item 3 prep, ADDITIVE ONLY (addendum م-1).
-- *_impl bodies are the live production bodies verbatim (snapshot 2026-12-10)
-- minus the caller guard; waitlist impl also renames record w->wr fixing the
-- live 'for update of w' alias-shadowing bug (gate doc, owner review).

begin;
CREATE OR REPLACE FUNCTION public.run_phase1_maintenance_impl()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_price numeric;
  v_sub_alerts int := 0;
  v_doc_alerts int := 0;
  r record;
  a record;
begin
  select subscription_price into v_price from public.settings where id = 1;
  for r in
    select s.id, s.driver_id, s.end_date from public.subscriptions s
    where s.status in ('active', 'trial')
      and s.end_date >= current_date and s.end_date <= current_date + 3
      and (s.last_alerted_end_date is null or s.last_alerted_end_date <> s.end_date)
    for update of s
  loop
    insert into public.notifications (user_id, text)
    values (r.driver_id, '⏰ اشتراكك في برق ينتهي بتاريخ ' || r.end_date::text ||
      ' – جدّده قبل الانتهاء حتى لا تتوقف عن استقبال الحجوزات ونشر الرحلات. حوّل ' ||
      coalesce(v_price, 10)::text || ' د.أ عبر CliQ إلى إدارة برق ثم أعلن التحويل من شاشة «مستحقاتي».');
    update public.subscriptions set last_alerted_end_date = r.end_date where id = r.id;
    v_sub_alerts := v_sub_alerts + 1;
  end loop;
  for r in
    select d.id, d.driver_id, d.kind, d.expiry_date from public.documents d
    join public.driver_profiles dp on dp.user_id = d.driver_id
    where dp.verification = 'approved'
      and d.expiry_date is not null
      and d.expiry_date >= current_date and d.expiry_date <= current_date + 30
      and (d.last_alerted_expiry_date is null or d.last_alerted_expiry_date <> d.expiry_date)
    for update of d
  loop
    insert into public.notifications (user_id, text)
    values (r.driver_id, '🪪 تنبيه وثائق: وثيقتك (' ||
      case r.kind when 'driver_license' then 'رخصة القيادة'
                  when 'vehicle_license' then 'ترخيص المركبة'
                  when 'national_id' then 'الهوية الوطنية'
                  else 'وثيقة' end ||
      ') تنتهي بتاريخ ' || r.expiry_date::text || ' – جدّدها وحدّث بياناتها قبل الانتهاء حتى لا يتوقف عملك.');
    for a in select id from public.users where role = 'admin' loop
      insert into public.notifications (user_id, text)
      values (a.id, '🪪 تنبيه وثائق سائق: وثيقة (' ||
        case r.kind when 'driver_license' then 'رخصة القيادة'
                    when 'vehicle_license' then 'ترخيص المركبة'
                    when 'national_id' then 'الهوية الوطنية'
                    else 'وثيقة' end ||
        ') لأحد السائقين المعتمدين تنتهي بتاريخ ' || r.expiry_date::text || '.');
    end loop;
    update public.documents set last_alerted_expiry_date = r.expiry_date where id = r.id;
    v_doc_alerts := v_doc_alerts + 1;
  end loop;
  return jsonb_build_object('subscription_alerts', v_sub_alerts, 'document_alerts', v_doc_alerts);
end;
$function$;
revoke all on function public.run_phase1_maintenance_impl() from public, anon, authenticated;
commit;

begin;
create or replace function public.sweep_booking_states_impl()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_grace int;
  v_timeout int;
  v_expired int := 0;
  v_noshow int := 0;
  v_timed_out int := 0;
  r record;
begin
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
revoke all on function public.sweep_booking_states_impl() from public, anon, authenticated;
commit;

begin;
CREATE OR REPLACE FUNCTION public.run_booking_reminders_impl()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_day int := 0;
  v_hour int := 0;
  r record;
begin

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
$function$
;
revoke all on function public.run_booking_reminders_impl() from public, anon, authenticated;
commit;

begin;
CREATE OR REPLACE FUNCTION public.run_waitlist_notifications_impl()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
    v_expired int := 0;
      v_booked int := 0;
        v_notified int := 0;
          r record;
            t record;
              wr record;
                v_budget int;
                begin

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
                                                                                                                                                                                                        for wr in
                                                                                                                                                                                                              select * from public.trip_waitlist
                                                                                                                                                                                                                    where trip_id = t.id and status = 'waiting'
                                                                                                                                                                                                                          order by created_at, id
                                                                                                                                                                                                                                for update
                                                                                                                                                                                                                                    loop
                                                                                                                                                                                                                                          if wr.seats > v_budget then exit; end if;
                                                                                                                                                                                                                                                update public.trip_waitlist
                                                                                                                                                                                                                                                        set status = 'notified', notified_at = now(), notified_seats_taken = t.seats_taken
                                                                                                                                                                                                                                                                where id = wr.id;
                                                                                                                                                                                                                                                                      insert into public.notifications (user_id, text)
                                                                                                                                                                                                                                                                            values (wr.passenger_id, '🔔 توفرت مقاعد في رحلتك المنتظرة — ' ||
                                                                                                                                                                                                                                                                                    coalesce((select name from public.centers where id = t.from_center), t.from_center) || ' ← ' ||
                                                                                                                                                                                                                                                                                            coalesce((select name from public.centers where id = t.to_center), t.to_center) ||
                                                                                                                                                                                                                                                                                                    ' — المقاعد لا تُحجز باسمك؛ احجز الآن من «الرحلات» قبل أن تكتمل الرحلة من جديد.');
                                                                                                                                                                                                                                                                                                          v_budget := v_budget - wr.seats;
                                                                                                                                                                                                                                                                                                                v_notified := v_notified + 1;
                                                                                                                                                                                                                                                                                                                    end loop;
                                                                                                                                                                                                                                                                                                                      end loop;

                                                                                                                                                                                                                                                                                                                        return jsonb_build_object('notified', v_notified, 'expired', v_expired, 'booked', v_booked);
                                                                                                                                                                                                                                                                                                                        end;
                                                                                                                                                                                                                                                                                                                        $function$
;
revoke all on function public.run_waitlist_notifications_impl() from public, anon, authenticated;
commit;

begin;
create table if not exists public.maintenance_errors (
  id bigint generated always as identity primary key,
  step text not null,
  error text not null,
  occurred_at timestamptz not null default now()
);
alter table public.maintenance_errors enable row level security;
revoke all on public.maintenance_errors from public, anon, authenticated;
commit;

begin;
create or replace function public.purge_login_attempts_impl()
returns void language sql security definer set search_path = public as $$
  delete from public.login_attempts where attempted_at < now() - interval '30 days';
$$;
revoke all on function public.purge_login_attempts_impl() from public, anon, authenticated;
commit;

begin;
create or replace function public.run_scheduled_maintenance()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  step text;
  failed text[] := '{}';
begin
  if not pg_try_advisory_xact_lock(hashtext('barq_scheduled_maintenance')) then
    return jsonb_build_object('skipped', 'locked');
  end if;
  foreach step in array array[
    'run_phase1_maintenance_impl', 'sweep_booking_states_impl',
    'run_booking_reminders_impl', 'run_waitlist_notifications_impl',
    'purge_login_attempts_impl']
  loop
    begin
      execute format('select public.%I()', step);
    exception when others then
      insert into maintenance_errors (step, error) values (step, sqlerrm);
      failed := failed || step;
    end;
  end loop;
  return jsonb_build_object('failed', to_jsonb(failed));
end; $$;
revoke all on function public.run_scheduled_maintenance() from public, anon, authenticated;
commit;


-- s3-maintenance-wrapper-switch.sql — item 3 wrapper switch (addendum م-1, step 4).
-- Thin wrappers: caller guard + impl call. Grants unchanged (authenticated).

begin;
create or replace function public.run_phase1_maintenance()
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if public.caller_app_id() is null then raise exception 'no profile'; end if;
  return public.run_phase1_maintenance_impl();
end; $$;
revoke all on function public.run_phase1_maintenance() from public, anon;
grant execute on function public.run_phase1_maintenance() to authenticated;
commit;

begin;
create or replace function public.sweep_booking_states()
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if public.caller_app_id() is null then raise exception 'no profile'; end if;
  return public.sweep_booking_states_impl();
end; $$;
revoke all on function public.sweep_booking_states() from public, anon;
grant execute on function public.sweep_booking_states() to authenticated;
commit;

begin;
create or replace function public.run_booking_reminders()
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if public.caller_app_id() is null then raise exception 'no profile'; end if;
  return public.run_booking_reminders_impl();
end; $$;
revoke all on function public.run_booking_reminders() from public, anon;
grant execute on function public.run_booking_reminders() to authenticated;
commit;

begin;
create or replace function public.run_waitlist_notifications()
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if public.caller_app_id() is null then raise exception 'no profile'; end if;
  return public.run_waitlist_notifications_impl();
end; $$;
revoke all on function public.run_waitlist_notifications() from public, anon;
grant execute on function public.run_waitlist_notifications() to authenticated;
commit;

