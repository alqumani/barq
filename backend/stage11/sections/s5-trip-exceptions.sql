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
