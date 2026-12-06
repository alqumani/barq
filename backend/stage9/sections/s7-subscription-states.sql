-- s7 — Stage 9 (PRD Phase 1, item 1.8): explicit subscription states
-- (PRD §10.2). Until now a subscription row was effectively only
-- 'active' (liveness computed from end_date) and "trial" existed
-- only as the founding_free flag on a grant. This section makes the
-- PRD's vocabulary real WITHOUT changing any business rule:
--   'trial'     — a period the ADMIN granted free (grant_free_month).
--                 It is a WORKING period: driver_can_work accepts it
--                 exactly like 'active'. It exists ONLY through the
--                 manual admin grant — owner ruling #1 stands: no
--                 automatic free month anywhere (the approval RPC
--                 keeps p_grant_free_month = false from the client).
--   'suspended' — an admin hold on the SUBSCRIPTION itself (distinct
--                 from suspending the user): the driver cannot take
--                 or publish work while it stands, and his existing
--                 bookings are NOT touched (PRD §10.3).
--   'cancelled' — an admin-ended subscription, same work block.
-- The three Stage 5 subscription RPCs are re-issued with ONE class
-- of change: their "find the current period" selects accept
-- ('active','trial'), and a PAID extension/renewal flips the period
-- it extends to 'active'. grant_free_month's new-row insert becomes
-- 'trial'; extending any period with a grant leaves its status as
-- it is (a grant extends, it does not reclassify).
do $$
declare
  v_name text;
  v_bad text;
begin
  select string_agg(distinct status, ', ') into v_bad from public.subscriptions
   where status not in ('active','trial','expired','suspended','cancelled');
  if v_bad is not null then
    raise exception 'subscriptions carry unknown statuses (fix before Stage 9 s7): %', v_bad;
  end if;
  for v_name in
    select con.conname from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    where rel.relname = 'subscriptions' and con.contype = 'c'
      and pg_get_constraintdef(con.oid) like '%status%'
  loop
    execute format('alter table public.subscriptions drop constraint %I', v_name);
  end loop;
  alter table public.subscriptions add constraint subscriptions_status_check
    check (status in ('active','trial','expired','suspended','cancelled'));
end;
$$;

-- driver_can_work re-issued (Stage 4 s1b body): the subscription
-- existence test accepts a 'trial' period as a working period.
create or replace function public.driver_can_work(p_user_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.driver_profiles dp
    join public.users u on u.id = dp.user_id
    where dp.user_id = p_user_id and dp.verification = 'approved' and u.status = 'active'
      and exists (select 1 from public.subscriptions s
                  where s.driver_id = p_user_id and s.status in ('active', 'trial') and s.end_date >= current_date)
  );
$$;
revoke all on function public.driver_can_work(uuid) from public, anon;

-- grant_free_month re-issued (Stage 5 s6 body): a NEW granted period
-- is status 'trial' (it was 'active'); the extend-an-existing-period
-- branch also finds a trial period, and leaves its status unchanged.
create or replace function public.grant_free_month(p_app_user_id text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid; v_sub record; v_end date; v_extended boolean := false;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  select id into v_uid from public.users where app_user_id = p_app_user_id;
  if v_uid is null then raise exception 'unknown user'; end if;
  if not exists (select 1 from public.driver_profiles where user_id = v_uid) then raise exception 'not a driver'; end if;
  select * into v_sub from public.subscriptions
   where driver_id = v_uid and status in ('active', 'trial') and end_date >= current_date
   order by end_date desc limit 1 for update;
  if found then
    update public.subscriptions set end_date = v_sub.end_date + interval '1 month' where id = v_sub.id;
    v_end := (v_sub.end_date + interval '1 month')::date;
    v_extended := true;
  else
    insert into public.subscriptions (driver_id, plan, price, start_date, end_date, founding_free, status)
    values (v_uid, 'monthly', 0, current_date, current_date + interval '1 month', true, 'trial')
    returning end_date into v_end;
  end if;
  perform public.insert_payment_row('subscription', p_app_user_id, v_uid, null, 0,
    'admin_grant', 'granted', 'driver_to_platform');
  insert into public.notifications (user_id, text)
  values (v_uid, '🎁 منحتك إدارة برق شهراً مجانياً — اشتراكك مغطّى حتى ' || v_end::text || ' دون أي مبلغ مستحق عن هذه الفترة');
  perform public.log_audit(v_app, 'منح شهر مجاني', 'user', p_app_user_id,
    jsonb_build_object('subscription_end', v_end::text, 'extended', v_extended));
  return jsonb_build_object('app_user_id', p_app_user_id, 'subscription_end', v_end::text, 'extended', v_extended);
end;
$$;
revoke all on function public.grant_free_month(text) from public, anon;
grant execute on function public.grant_free_month(text) to authenticated;

-- extend_subscription re-issued (Stage 5 s6 body): finds a trial
-- period too, and a paid extension flips the period to 'active'.
create or replace function public.extend_subscription(p_app_user_id text, p_months int)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid; v_sub record; v_price numeric; v_months int; v_end date;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  v_months := coalesce(p_months, 1);
  if v_months < 1 or v_months > 12 then raise exception 'months out of range'; end if;
  select id into v_uid from public.users where app_user_id = p_app_user_id;
  if v_uid is null then raise exception 'unknown user'; end if;
  if not exists (select 1 from public.driver_profiles where user_id = v_uid) then raise exception 'not a driver'; end if;
  select subscription_price into v_price from public.settings where id = 1;
  v_price := round(coalesce(v_price, 10) * v_months, 2);
  select * into v_sub from public.subscriptions
   where driver_id = v_uid and status in ('active', 'trial') and end_date >= current_date
   order by end_date desc limit 1 for update;
  if found then
    update public.subscriptions set end_date = greatest(v_sub.end_date, current_date) + (v_months || ' months')::interval,
      status = 'active' where id = v_sub.id;
    v_end := (greatest(v_sub.end_date, current_date) + (v_months || ' months')::interval)::date;
  else
    insert into public.subscriptions (driver_id, plan, price, start_date, end_date, founding_free, status)
    values (v_uid, 'monthly', v_price, current_date, current_date + (v_months || ' months')::interval, false, 'active')
    returning end_date into v_end;
  end if;
  perform public.insert_payment_row('subscription', p_app_user_id, v_uid, null, v_price,
    'cash', 'received', 'driver_to_platform');
  insert into public.notifications (user_id, text)
  values (v_uid, 'تم تمديد اشتراكك في برق حتى ' || v_end::text || ' — شكراً لك');
  perform public.log_audit(v_app, 'تمديد اشتراك', 'user', p_app_user_id,
    jsonb_build_object('months', v_months, 'amount', v_price, 'subscription_end', v_end::text));
  return jsonb_build_object('app_user_id', p_app_user_id, 'subscription_end', v_end::text, 'amount', v_price);
end;
$$;
revoke all on function public.extend_subscription(text, int) from public, anon;
grant execute on function public.extend_subscription(text, int) to authenticated;

-- apply_subscription_renewal re-issued (Stage 5 s6 body): same
-- trial-aware find + flip to 'active' on the paid confirmation.
create or replace function public.apply_subscription_renewal(p_payment text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_p record; v_sub record; v_end date; v_price numeric;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  select * into v_p from public.payments where app_id = p_payment for update;
  if not found then raise exception 'no payment'; end if;
  if v_p.kind not in ('dues', 'subscription') or v_p.status <> 'pending_admin_confirmation' or v_p.direction <> 'driver_to_platform'
    then raise exception 'not a pending renewal declaration'; end if;
  if not exists (select 1 from public.driver_profiles where user_id = v_p.payer_id) then raise exception 'payer is not a driver'; end if;
  update public.payments set status = 'confirmed', confirmed_at = now(), confirmed_by = v_uid where id = v_p.id;
  select subscription_price into v_price from public.settings where id = 1;
  select * into v_sub from public.subscriptions
   where driver_id = v_p.payer_id and status in ('active', 'trial') and end_date >= current_date
   order by end_date desc limit 1 for update;
  if found then
    update public.subscriptions set end_date = greatest(v_sub.end_date, current_date) + interval '1 month',
      status = 'active' where id = v_sub.id;
    v_end := (greatest(v_sub.end_date, current_date) + interval '1 month')::date;
  else
    insert into public.subscriptions (driver_id, plan, price, start_date, end_date, founding_free, status)
    values (v_p.payer_id, 'monthly', coalesce(v_price, 10), current_date, current_date + interval '1 month', false, 'active')
    returning end_date into v_end;
  end if;
  insert into public.notifications (user_id, text)
  values (v_p.payer_id, '✔ أكدت إدارة برق استلام تحويل اشتراكك (' || v_p.amount::text || ' د.أ) عبر CliQ — تم تفعيل/تمديد اشتراكك');
  perform public.log_audit(v_app, 'تأكيد تجديد اشتراك', 'payment', p_payment,
    jsonb_build_object('amount', v_p.amount, 'subscription_end', v_end::text));
  return jsonb_build_object('payment_app_id', p_payment, 'status', 'confirmed', 'subscription_end', v_end::text);
end;
$$;
revoke all on function public.apply_subscription_renewal(text) from public, anon;
grant execute on function public.apply_subscription_renewal(text) to authenticated;

-- admin_set_subscription_status: the suspend / cancel / reactivate
-- actions of §10.2, on the driver's CURRENT period (latest by end
-- date). Admin only; audit-stamped; the driver is notified. It never
-- touches bookings, trips or payments (PRD §10.3: an existing
-- confirmed booking is processed under the normal rules, not erased
-- by a subscription change).
create or replace function public.admin_set_subscription_status(p_app_user_id text, p_status text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid; v_sub record;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if p_status not in ('suspended', 'cancelled', 'active') then raise exception 'bad status'; end if;
  select id into v_uid from public.users where app_user_id = p_app_user_id;
  if v_uid is null then raise exception 'unknown user'; end if;
  select * into v_sub from public.subscriptions
   where driver_id = v_uid order by end_date desc, start_date desc limit 1 for update;
  if not found then raise exception 'no subscription'; end if;
  update public.subscriptions set status = p_status where id = v_sub.id;
  insert into public.notifications (user_id, text)
  values (v_uid, case p_status
    when 'suspended' then '⏸ علّقت إدارة برق اشتراكك مؤقتاً — لن تستقبل حجوزات أو تنشر رحلات حتى إعادة تفعيله. حجوزاتك القائمة لم تتأثر.'
    when 'cancelled' then '⛔ ألغت إدارة برق اشتراكك — لن تستقبل حجوزات أو تنشر رحلات. حجوزاتك القائمة لم تتأثر.'
    else '✔ أعادت إدارة برق تفعيل اشتراكك — يمكنك استقبال الحجوزات ونشر الرحلات من جديد.' end);
  perform public.log_audit(v_app,
    case p_status when 'suspended' then 'تعليق اشتراك سائق'
                  when 'cancelled' then 'إلغاء اشتراك سائق'
                  else 'إعادة تفعيل اشتراك سائق' end,
    'user', p_app_user_id, jsonb_build_object('from', v_sub.status, 'to', p_status, 'end_date', v_sub.end_date::text));
  return jsonb_build_object('app_user_id', p_app_user_id, 'status', p_status, 'subscription_end', v_sub.end_date::text);
end;
$$;
revoke all on function public.admin_set_subscription_status(text, text) from public, anon;
grant execute on function public.admin_set_subscription_status(text, text) to authenticated;
