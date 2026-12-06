-- s7 — Stage 6: cross-party notifications move INTO the RPCs.
-- In v36/v37 several lifecycle events notified the OTHER party through
-- the client's local notify() + the blob sync: the fare handshake
-- (mark paid / confirm receipt), booking accept, the no-driver
-- outcome, dues confirm/reject, and the urgent-complaint (SOS) fan-out
-- to admin/staff. With the blob retired those local writes would reach
-- nobody — the notification would silently vanish. This section
-- redefines those RPCs with the Stage 4/5 bodies VERBATIM plus a
-- notifications insert carrying the same Arabic text the client used
-- (the Stage 5 s5b deliver-fix precedent: a redefinition that only
-- completes the server behaviour). Money logic, guards, audit lines
-- and returns are unchanged in every body below.

-- (1) accept_booking (Stage 4 s5c + passenger notification on both
-- accept paths; the duplicate return does not re-notify).
create or replace function public.accept_booking(p_booking text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_b record;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  if not public.driver_can_work(v_uid) then raise exception 'driver not eligible'; end if;
  select * into v_b from public.bookings where app_id = p_booking for update;
  if not found then raise exception 'no booking'; end if;
  if v_b.status = 'assigned' and v_b.driver_id = v_uid then
    update public.bookings set status = 'accepted' where id = v_b.id;
    insert into public.notifications (user_id, text)
    values (v_b.passenger_id, '✔ قُبل حجزك ' || p_booking || ' (' ||
      coalesce((select name from public.centers where id = v_b.from_center), v_b.from_center) || ' ← ' ||
      coalesce((select name from public.centers where id = v_b.to_center), v_b.to_center) ||
      ') من السائق ' || coalesce((select name from public.users where id = v_uid), '') ||
      ' — تظهر تفاصيل الرحلة والسائق في «حجوزاتي»');
    perform public.log_audit(v_app, 'قبول حجز مسند', 'booking', p_booking, '{}'::jsonb);
    return jsonb_build_object('booking_app_id', p_booking, 'status', 'accepted', 'duplicate', false);
  end if;
  if v_b.status = 'accepted' and v_b.driver_id = v_uid then
    return jsonb_build_object('booking_app_id', p_booking, 'status', 'accepted', 'duplicate', true);
  end if;
  if v_b.status <> 'pending_dispatch' or v_b.driver_id is not null then raise exception 'no longer available'; end if;
  if v_uid = any (v_b.tried_driver_ids) then raise exception 'already rejected'; end if;
  if (select accepting from public.driver_profiles where user_id = v_uid) is not true then raise exception 'not accepting'; end if;
  update public.bookings set driver_id = v_uid, status = 'accepted' where id = v_b.id;
  insert into public.notifications (user_id, text)
  values (v_b.passenger_id, '✔ قُبل حجزك ' || p_booking || ' (' ||
    coalesce((select name from public.centers where id = v_b.from_center), v_b.from_center) || ' ← ' ||
    coalesce((select name from public.centers where id = v_b.to_center), v_b.to_center) ||
    ') من السائق ' || coalesce((select name from public.users where id = v_uid), '') ||
    ' — تظهر تفاصيل الرحلة والسائق في «حجوزاتي»');
  perform public.log_audit(v_app, 'قبول حجز', 'booking', p_booking, '{}'::jsonb);
  return jsonb_build_object('booking_app_id', p_booking, 'status', 'accepted', 'duplicate', false);
end;
$$;
revoke all on function public.accept_booking(text) from public, anon;
grant execute on function public.accept_booking(text) to authenticated;

-- (2) reject_booking (Stage 4 s5d + passenger notification ONLY when
-- the outcome is no_driver — the v37 client text).
create or replace function public.reject_booking(p_booking text, p_no_driver boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_b record; v_status text;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  if not public.driver_can_work(v_uid) then raise exception 'driver not eligible'; end if;
  select * into v_b from public.bookings where app_id = p_booking for update;
  if not found then raise exception 'no booking'; end if;
  if v_b.status not in ('pending_dispatch', 'assigned') then raise exception 'not open'; end if;
  if v_b.status = 'assigned' and v_b.driver_id <> v_uid then raise exception 'not yours'; end if;
  v_status := case when coalesce(p_no_driver, false) then 'no_driver' else 'pending_dispatch' end;
  update public.bookings set
    tried_driver_ids = case when v_uid = any (tried_driver_ids) then tried_driver_ids else array_append(tried_driver_ids, v_uid) end,
    driver_id = null, status = v_status where id = v_b.id;
  if v_status = 'no_driver' then
    insert into public.notifications (user_id, text)
    values (v_b.passenger_id, '⚠️ للأسف لا يوجد سائق متاح حالياً لحجزك ' || p_booking || ' (' ||
      coalesce((select name from public.centers where id = v_b.from_center), v_b.from_center) || ' ← ' ||
      coalesce((select name from public.centers where id = v_b.to_center), v_b.to_center) ||
      ') — أعد المحاولة لاحقاً أو عدّل الموعد');
  end if;
  perform public.log_audit(v_app, 'رفض حجز', 'booking', p_booking, jsonb_build_object('status', v_status));
  return jsonb_build_object('booking_app_id', p_booking, 'status', v_status);
end;
$$;
revoke all on function public.reject_booking(text, boolean) from public, anon;
grant execute on function public.reject_booking(text, boolean) to authenticated;

-- (3) confirm_fare_payment (Stage 4 s7e + the v23 handshake
-- notifications: driver on mark_paid, passenger on confirm; the
-- duplicate confirm does not re-notify).
create or replace function public.confirm_fare_payment(p_booking text, p_step text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_b record;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  if p_step not in ('mark_paid', 'confirm') then raise exception 'bad step'; end if;
  select * into v_b from public.bookings where app_id = p_booking for update;
  if not found then raise exception 'no booking'; end if;
  if p_step = 'mark_paid' then
    if v_b.passenger_id <> v_uid then raise exception 'not your booking'; end if;
    if v_b.status not in ('accepted', 'completed') then raise exception 'not payable yet'; end if;
    update public.bookings set payment_passenger_marked_at = now() where id = v_b.id;
    if v_b.driver_id is not null then
      insert into public.notifications (user_id, text)
      values (v_b.driver_id, '💰 أكّد الراكب ' || coalesce((select name from public.users where id = v_uid), '') ||
        ' دفع أجرة حجز ' || p_booking || ' (' ||
        coalesce((select name from public.centers where id = v_b.from_center), v_b.from_center) || ' ← ' ||
        coalesce((select name from public.centers where id = v_b.to_center), v_b.to_center) ||
        ' — ' || coalesce(v_b.price_snapshot ->> 'total', '') || ' د.أ ' ||
        case when v_b.payment_method = 'cliq' then 'عبر CliQ' else 'نقداً' end ||
        ') — أكّد الاستلام من شاشتك بـ«موافق — استلمت الدفع»');
    end if;
    perform public.log_audit(v_app, 'راكب علّم الدفع', 'booking', p_booking, '{}'::jsonb);
    return jsonb_build_object('booking_app_id', p_booking, 'step', 'mark_paid');
  end if;
  if v_b.driver_id <> v_uid then raise exception 'driver only'; end if;
  if v_b.payment_passenger_marked_at is null then raise exception 'passenger has not marked paid'; end if;
  if v_b.payment_status = 'confirmed' then
    return jsonb_build_object('booking_app_id', p_booking, 'step', 'confirm', 'duplicate', true);
  end if;
  if v_b.payment_method = 'cash' then
    if not exists (select 1 from public.payments where kind = 'booking' and ref_id = p_booking and status = 'paid_to_driver') then
      raise exception 'no fare record';
    end if;
    update public.bookings set payment_status = 'confirmed', payment_driver_confirmed_at = now() where id = v_b.id;
    insert into public.notifications (user_id, text)
    values (v_b.passenger_id, '✔ أكّد السائق ' || coalesce((select name from public.users where id = v_uid), '') ||
      ' استلام دفعتك لحجز ' || p_booking || ' (' || coalesce(v_b.price_snapshot ->> 'total', '') || ' د.أ) — الدفع مُسوّى');
    perform public.log_audit(v_app, 'سائق أكد استلام الأجرة', 'booking', p_booking, '{}'::jsonb);
    return jsonb_build_object('booking_app_id', p_booking, 'step', 'confirm', 'cash', true);
  end if;
  update public.payments set status = 'confirmed', confirmed_at = now(), confirmed_by = v_uid,
    payee_id = coalesce(payee_id, v_uid)
   where kind = 'booking' and ref_id = p_booking and status = 'pending_driver_confirmation';
  if not found then raise exception 'no pending fare record'; end if;
  update public.bookings set payment_status = 'confirmed', payment_driver_confirmed_at = now() where id = v_b.id;
  insert into public.notifications (user_id, text)
  values (v_b.passenger_id, '✔ أكّد السائق ' || coalesce((select name from public.users where id = v_uid), '') ||
    ' استلام دفعتك لحجز ' || p_booking || ' (' || coalesce(v_b.price_snapshot ->> 'total', '') || ' د.أ) — الدفع مُسوّى');
  perform public.log_audit(v_app, 'سائق أكد استلام الأجرة', 'booking', p_booking, '{}'::jsonb);
  return jsonb_build_object('booking_app_id', p_booking, 'step', 'confirm');
end;
$$;
revoke all on function public.confirm_fare_payment(text, text) from public, anon;
grant execute on function public.confirm_fare_payment(text, text) to authenticated;

-- (4) confirm_dues / reject_dues (Stage 4 s8b + driver notification —
-- the v37 client texts; a rejected declaration still settles nothing).
create or replace function public.confirm_dues(p_payment text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_p record; v_settled text[];
  v_amt text;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  select * into v_p from public.payments where app_id = p_payment for update;
  if not found then raise exception 'no payment'; end if;
  if v_p.kind <> 'dues' or v_p.status <> 'pending_admin_confirmation' then raise exception 'not a pending dues declaration'; end if;
  update public.payments set status = 'confirmed', confirmed_at = now(), confirmed_by = v_uid where id = v_p.id;
  with ranked as (
    select id, ref_code, sum(amount) over (order by created_at, id) as running
      from public.commissions where driver_id = v_p.payer_id and status = 'owed'
  ),
  upd as (
    update public.commissions set status = 'settled'
     where id in (select id from ranked where running <= v_p.amount) returning ref_code
  )
  select coalesce(array_agg(ref_code order by ref_code), '{}') into v_settled from upd;
  v_amt := case when v_p.amount = trunc(v_p.amount) then trunc(v_p.amount)::bigint::text else v_p.amount::text end;
  insert into public.notifications (user_id, text)
  values (v_p.payer_id, '✔ أكدت إدارة برق استلام تحويل مستحقاتك (' || v_amt || ' د.أ) عبر CliQ — تمت تسويته في حسابك');
  perform public.log_audit(v_app, 'تأكيد مستحقات', 'payment', p_payment,
    jsonb_build_object('amount', v_p.amount, 'settled_commissions', coalesce(v_settled, '{}')));
  return jsonb_build_object('payment_app_id', p_payment, 'status', 'confirmed', 'settled_commissions', coalesce(v_settled, '{}'));
end;
$$;
revoke all on function public.confirm_dues(text) from public, anon;
grant execute on function public.confirm_dues(text) to authenticated;

create or replace function public.reject_dues(p_payment text, p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_p record;
  v_amt text;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  select * into v_p from public.payments where app_id = p_payment for update;
  if not found then raise exception 'no payment'; end if;
  if v_p.kind <> 'dues' or v_p.status <> 'pending_admin_confirmation' then raise exception 'not a pending dues declaration'; end if;
  update public.payments set status = 'rejected', rejected_at = now(), rejected_by = v_uid where id = v_p.id;
  v_amt := case when v_p.amount = trunc(v_p.amount) then trunc(v_p.amount)::bigint::text else v_p.amount::text end;
  insert into public.notifications (user_id, text)
  values (v_p.payer_id, '⛔ رفضت إدارة برق إعلان تحويلك (' || v_amt || ' د.أ) عبر CliQ — لم يصل التحويل أو لم يطابق. المبلغ ما زال ضمن مستحقاتك المستحقة؛ راجع الإدارة إن كنت قد حوّلت فعلاً');
  perform public.log_audit(v_app, 'رفض إعلان مستحقات', 'payment', p_payment,
    jsonb_build_object('reason', coalesce(p_reason, '')));
  return jsonb_build_object('payment_app_id', p_payment, 'status', 'rejected');
end;
$$;
revoke all on function public.reject_dues(text, text) from public, anon;
grant execute on function public.reject_dues(text, text) to authenticated;

-- (5) submit_complaint (Stage 5 s3 + the urgent fan-out: an urgent
-- complaint — the SOS path — also lands as a notification in every
-- admin/staff inbox, as the v37 client did locally; a normal complaint
-- still only enters the queue, exactly as before).
create or replace function public.submit_complaint(p_text text, p_category text, p_urgent boolean, p_ref_type text, p_ref_id text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_aid text := gen_random_uuid()::text;
  v_id uuid; v_t text;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  v_t := btrim(coalesce(p_text, ''));
  if v_t = '' then raise exception 'complaint text required'; end if;
  if length(v_t) > 2000 then raise exception 'complaint too long'; end if;
  if p_ref_type is not null and p_ref_type not in ('booking', 'parcel', 'trip') then raise exception 'bad ref_type'; end if;
  insert into public.complaints (user_id, text, status, category, urgent, ref_type, ref_id, user_name, app_id)
  values (v_uid, v_t, 'open', nullif(btrim(coalesce(p_category, '')), ''), coalesce(p_urgent, false),
    p_ref_type, nullif(btrim(coalesce(p_ref_id, '')), ''),
    (select name from public.users where id = v_uid), v_aid)
  returning id into v_id;
  if coalesce(p_urgent, false) then
    insert into public.notifications (user_id, text)
    select id, v_t from public.users where role in ('admin', 'staff');
  end if;
  perform public.log_audit(v_app, 'شكوى جديدة', 'complaint', v_aid,
    jsonb_build_object('category', p_category, 'urgent', coalesce(p_urgent, false)));
  return jsonb_build_object('complaint_app_id', v_aid, 'complaint_id', v_id, 'status', 'open');
end;
$$;
revoke all on function public.submit_complaint(text, text, boolean, text, text) from public, anon;
grant execute on function public.submit_complaint(text, text, boolean, text, text) to authenticated;
