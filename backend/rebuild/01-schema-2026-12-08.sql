-- 01-schema-2026-12-08.sql — pg_dump --schema-only -n public from barq_restore_4a (production dump 2026-12-08 run4), --no-owner, privileges included.
-- Requires 00-prereqs.sql first (roles, auth stub, extensions).
--
-- PostgreSQL database dump
--

\restrict pIGYJOL9qFiXsnfmlgk4bq5r0X0vQXTEQuHtnYVEEsLT0exkYuNmxGZSYDOPo1h

-- Dumped from database version 17.12 (Ubuntu 17.12-1.pgdg24.04+1)
-- Dumped by pg_dump version 17.12 (Ubuntu 17.12-1.pgdg24.04+1)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--



--
-- Name: SCHEMA public; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON SCHEMA public IS 'standard public schema';


--
-- Name: accept_booking(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.accept_booking(p_booking text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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
  if exists (select 1 from public.bookings b2
              where b2.driver_id = v_uid and b2.id <> v_b.id
                and b2.status in ('accepted', 'assigned', 'boarded')
                and abs(extract(epoch from (b2.trip_at - v_b.trip_at))) < 3600)
     or exists (select 1 from public.trips t
              where t.driver_id = v_uid and t.status in ('open', 'full')
                and abs(extract(epoch from (t.trip_at - v_b.trip_at))) < 3600)
  then raise exception 'conflicting booking'; end if;
  if v_b.status = 'assigned' and v_b.driver_id = v_uid then
    update public.bookings set status = 'accepted',
      passenger_name = (select name from public.users where id = v_b.passenger_id),
      passenger_phone = (select phone from public.users where id = v_b.passenger_id)
    where id = v_b.id;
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
  if exists (select 1 from public.bookings b2
              where b2.driver_id = v_uid and b2.id <> v_b.id
                and b2.status in ('accepted', 'assigned', 'boarded')
                and abs(extract(epoch from (b2.trip_at - v_b.trip_at))) < 3600)
     or exists (select 1 from public.trips t
              where t.driver_id = v_uid and t.status in ('open', 'full')
                and abs(extract(epoch from (t.trip_at - v_b.trip_at))) < 3600)
  then raise exception 'conflicting booking'; end if;
  update public.bookings set driver_id = v_uid, status = 'accepted',
    passenger_name = (select name from public.users where id = v_b.passenger_id),
    passenger_phone = (select phone from public.users where id = v_b.passenger_id)
  where id = v_b.id;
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


--
-- Name: admin_add_expense(numeric, text, date, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_add_expense(p_amount numeric, p_category text, p_spent_on date, p_note text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_app text := public.caller_app_id();
  v_id text := gen_random_uuid()::text;
  v_spent date := coalesce(p_spent_on, current_date);
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'amount must be positive'; end if;
  if p_category is null or p_category not in (
    'تسويق وإعلانات','اشتراكات وخدمات تقنية','تصميم وهوية','اتصالات وانترنت',
    'مواصلات وتنقل','قرطاسية ومستلزمات','رواتب ومكافآت','أخرى'
  ) then raise exception 'unknown expense category'; end if;
  if v_note is not null and char_length(v_note) > 500 then raise exception 'note too long'; end if;
  insert into public.expenses (app_id, amount, category, note, spent_on, recorded_by)
    values (v_id, p_amount, p_category, v_note, v_spent, v_app);
  perform public.log_audit(v_app, 'إضافة مصروف', 'expense', v_id,
    jsonb_build_object('amount', p_amount, 'category', p_category, 'spent_on', v_spent, 'note', v_note));
  return jsonb_build_object('app_id', v_id, 'amount', p_amount, 'category', p_category, 'spent_on', v_spent);
end;
$$;


--
-- Name: admin_approve_driver(text, boolean, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_approve_driver(p_app_user_id text, p_approve boolean, p_grant_free_month boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  select id into v_uid from public.users where app_user_id = p_app_user_id;
  if v_uid is null then raise exception 'unknown user'; end if;
  if coalesce(p_approve, false) then
    update public.driver_profiles set verification = 'approved' where user_id = v_uid;
    update public.users set role = 'driver' where id = v_uid;
    update public.profiles set role = 'driver' where app_user_id = p_app_user_id;
    if coalesce(p_grant_free_month, false) and not exists (
      select 1 from public.subscriptions where driver_id = v_uid and status = 'active' and end_date >= current_date) then
      insert into public.subscriptions (driver_id, plan, price, start_date, end_date, founding_free, status)
      values (v_uid, 'monthly', 0, current_date, current_date + interval '1 month', true, 'active');
    end if;
    insert into public.notifications (user_id, text)
    values (v_uid, 'تم اعتمادك سائقاً في برق — يمكنك الآن استقبال الحجوزات ونشر الرحلات.');
  else
    update public.driver_profiles set verification = 'rejected' where user_id = v_uid;
    update public.users set role = 'passenger' where id = v_uid;
    update public.profiles set role = 'passenger' where app_user_id = p_app_user_id;
    insert into public.notifications (user_id, text)
    values (v_uid, 'تم رفض طلبك كسائق في برق.');
  end if;
  perform public.log_audit(v_app, case when coalesce(p_approve, false) then 'اعتماد سائق' else 'رفض سائق' end,
    'user', p_app_user_id, jsonb_build_object('free_month', coalesce(p_grant_free_month, false)));
  return jsonb_build_object('app_user_id', p_app_user_id, 'approved', coalesce(p_approve, false));
end;
$$;


--
-- Name: admin_cancel_trip(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_cancel_trip(p_trip text, p_reason text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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


--
-- Name: admin_delete_expense(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_delete_expense(p_app_id text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_app text := public.caller_app_id();
  v_row public.expenses%rowtype;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  select * into v_row from public.expenses where app_id = p_app_id;
  if not found then raise exception 'unknown expense'; end if;
  delete from public.expenses where app_id = p_app_id;
  perform public.log_audit(v_app, 'حذف مصروف', 'expense', p_app_id,
    jsonb_build_object('amount', v_row.amount, 'category', v_row.category, 'spent_on', v_row.spent_on, 'note', v_row.note));
  return jsonb_build_object('app_id', p_app_id, 'deleted', true);
end;
$$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: audit_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audit_log (
    id bigint NOT NULL,
    actor_id uuid,
    actor_name text,
    action text NOT NULL,
    entity text,
    entity_id text,
    details jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    actor_app_id text
);


--
-- Name: admin_list_audit(integer, integer, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_list_audit(p_limit integer, p_offset integer, p_entity text) RETURNS SETOF public.audit_log
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select a.* from public.audit_log a
  where public.is_admin()
    and (p_entity is null or a.entity = p_entity)
  order by a.created_at desc, a.id desc
  limit least(greatest(coalesce(p_limit, 50), 1), 200)
  offset greatest(coalesce(p_offset, 0), 0);
$$;


--
-- Name: complaints; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.complaints (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid,
    text text NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    app_id text DEFAULT (gen_random_uuid())::text,
    client_key text,
    category text,
    urgent boolean DEFAULT false NOT NULL,
    ref_type text,
    ref_id text,
    user_name text,
    resolved_by uuid,
    resolved_at timestamp with time zone,
    resolution_note text,
    CONSTRAINT complaints_status_check CHECK ((status = ANY (ARRAY['open'::text, 'resolved'::text])))
);


--
-- Name: admin_list_complaints(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_list_complaints(p_status text) RETURNS SETOF public.complaints
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select c.* from public.complaints c
  where (public.is_admin() or public.is_staff())
    and (p_status is null or c.status = p_status)
  order by c.urgent desc, c.created_at desc;
$$;


--
-- Name: admin_request_completion(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_request_completion(p_app_user_id text, p_note text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid;
  v_note text := nullif(trim(coalesce(p_note, '')), '');
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if v_note is null then raise exception 'note required'; end if;
  select id into v_uid from public.users where app_user_id = p_app_user_id;
  if v_uid is null then raise exception 'unknown user'; end if;
  update public.driver_profiles set verification = 'needs_completion', completion_note = v_note
   where user_id = v_uid;
  if not found then raise exception 'not a driver'; end if;
  insert into public.notifications (user_id, text)
  values (v_uid, '📋 طلبت إدارة برق استكمال وثائقك قبل اعتمادك: ' || v_note || ' — حدّث وثائقك من «ملف السائق وسيارتي» ثم اضغط «أعدت رفع الوثائق».');
  perform public.log_audit(v_app, 'طلب استكمال وثائق سائق', 'user', p_app_user_id,
    jsonb_build_object('note', v_note));
  return jsonb_build_object('app_user_id', p_app_user_id, 'verification', 'needs_completion');
end;
$$;


--
-- Name: admin_set_commission_exemption(text, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_set_commission_exemption(p_app_user_id text, p_until date) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid;
  v_name text;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if p_until is not null and p_until < current_date then raise exception 'exemption date must be today or later'; end if;
  select id, name into v_uid, v_name from public.users where app_user_id = p_app_user_id;
  if v_uid is null then raise exception 'unknown user'; end if;
  if not exists (select 1 from public.driver_profiles where user_id = v_uid) then
    raise exception 'not a driver';
  end if;
  update public.driver_profiles
    set commission_exempt_until = p_until
    where user_id = v_uid;
  perform public.log_audit(v_app,
    case when p_until is null then 'إلغاء إعفاء سائق من العمولات' else 'إعفاء سائق من العمولات' end,
    'user', p_app_user_id,
    jsonb_build_object('exempt_until', p_until));
  insert into public.notifications (user_id, text)
    values (v_uid,
      case when p_until is null
        then 'ألغت إدارة برق إعفاءك من عمولات المنصة — تعود لاستحقاق العمولة من الآن.'
        else '🛡️ أعفتك إدارة برق من عمولات المنصة حتى ' || to_char(p_until, 'YYYY-MM-DD') || ' — مكافأة من الإدارة.'
      end);
  return jsonb_build_object('app_user_id', p_app_user_id, 'exempt_until', p_until);
end;
$$;


--
-- Name: admin_set_locality_coords(integer, numeric, numeric, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_set_locality_coords(p_locality_id integer, p_lat numeric, p_lng numeric, p_source text DEFAULT 'manual'::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_app text := public.caller_app_id();
  v_row public.geo_localities%rowtype;
  v_src text;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if not public.is_admin() then raise exception 'admin only'; end if;
  select * into v_row from public.geo_localities where id = p_locality_id;
  if not found then raise exception 'no locality'; end if;
  if (p_lat is null) <> (p_lng is null) then raise exception 'bad coords'; end if;
  if p_lat is not null then
    if p_lat < 29.0 or p_lat > 33.6 or p_lng < 34.9 or p_lng > 39.4 then raise exception 'bad coords'; end if;
    v_src := coalesce(p_source, 'manual');
    if v_src not in ('nominatim', 'manual') then raise exception 'bad source'; end if;
  end if;
  update public.geo_localities
     set lat = p_lat, lng = p_lng,
         coords_source = case when p_lat is null then null else v_src end,
         coords_at = case when p_lat is null then null else now() end
   where id = p_locality_id
   returning * into v_row;
  perform public.log_audit(v_app,
    case when p_lat is null then 'مسح إحداثيات حي/تجمع' else 'تعيين إحداثيات حي/تجمع' end,
    'geo_locality', p_locality_id::text,
    jsonb_build_object('locality', v_row.name, 'lat', p_lat, 'lng', p_lng,
      'source', case when p_lat is null then null else v_src end));
  return jsonb_build_object('id', v_row.id, 'name', v_row.name,
    'lat', v_row.lat, 'lng', v_row.lng,
    'coords_source', v_row.coords_source, 'coords_at', v_row.coords_at);
end;
$$;


--
-- Name: admin_set_quote(text, numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_set_quote(p_booking text, p_total numeric) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_app text := public.caller_app_id();
  v_b record; v_route numeric; v_geo numeric;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if p_total is null or p_total <= 0 then raise exception 'total must be positive'; end if;
  select * into v_b from public.bookings where app_id = p_booking for update;
  if not found then raise exception 'no booking'; end if;
  if v_b.status <> 'pending_quote' then raise exception 'not awaiting quote'; end if;
  v_route := public.barq_route_fare(v_b.from_center, v_b.to_center);
  v_geo := greatest(round(p_total - v_route, 2), 0);
  update public.bookings set status = 'pending_dispatch', requires_quote = false,
    price_snapshot = jsonb_build_object('kind', 'trip', 'routeFare', v_route, 'seats', v_b.seats,
      'fareTotal', round(v_route * v_b.seats, 2), 'geoCharge', v_geo,
      'total', round(p_total, 2), 'requiresQuote', false, 'currency', 'JOD', 'quotedByAdmin', true)
   where id = v_b.id;
  perform public.log_audit(v_app, 'اعتماد تسعيرة تقديرية', 'booking', p_booking,
    jsonb_build_object('total', p_total));
  return jsonb_build_object('booking_app_id', p_booking, 'status', 'pending_dispatch', 'total', round(p_total, 2));
end;
$$;


--
-- Name: admin_set_subscription_status(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_set_subscription_status(p_app_user_id text, p_status text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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


--
-- Name: admin_suspend_user(text, boolean, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_suspend_user(p_app_user_id text, p_suspend boolean, p_reason text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid; v_role text;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if p_app_user_id = v_app then raise exception 'cannot suspend yourself'; end if;
  select id, role into v_uid, v_role from public.users where app_user_id = p_app_user_id;
  if v_uid is null then raise exception 'unknown user'; end if;
  if v_role = 'admin' then raise exception 'cannot suspend an admin'; end if;
  if coalesce(p_suspend, false) then
    update public.users set status = 'suspended', suspended_at = now(), suspended_reason = p_reason where id = v_uid;
  else
    update public.users set status = 'active', suspended_at = null, suspended_reason = null where id = v_uid;
  end if;
  insert into public.notifications (user_id, text)
  values (v_uid, case when coalesce(p_suspend, false) then 'تم إيقاف حسابك في برق.' else 'تمت إعادة تفعيل حسابك في برق.' end);
  perform public.log_audit(v_app, case when coalesce(p_suspend, false) then 'إيقاف مستخدم' else 'إعادة تفعيل مستخدم' end,
    'user', p_app_user_id, jsonb_build_object('reason', coalesce(p_reason, '')));
  return jsonb_build_object('app_user_id', p_app_user_id, 'suspended', coalesce(p_suspend, false));
end;
$$;


--
-- Name: apply_subscription_renewal(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.apply_subscription_renewal(p_payment text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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


--
-- Name: approve_trip_booking(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.approve_trip_booking(p_booking text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_b record;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  select * into v_b from public.bookings where app_id = p_booking for update;
  if not found then raise exception 'no booking'; end if;
  if v_b.driver_id is distinct from v_uid and not public.is_admin() then raise exception 'not your booking'; end if;
  if v_b.status = 'accepted' and v_b.driver_id = v_uid then
    return jsonb_build_object('booking_app_id', p_booking, 'status', 'accepted', 'duplicate', true);
  end if;
  if v_b.status <> 'awaiting_driver' then raise exception 'not awaiting approval'; end if;
  if not public.is_admin() and not public.driver_can_work(v_uid) then raise exception 'driver not eligible'; end if;
  update public.bookings set status = 'accepted',
    passenger_name = (select name from public.users where id = v_b.passenger_id),
    passenger_phone = (select phone from public.users where id = v_b.passenger_id)
  where id = v_b.id;
  insert into public.notifications (user_id, text)
  values (v_b.passenger_id, '✔ وافق سائق رحلتك على حجزك — رحلتك مؤكدة الآن.');
  perform public.log_audit(v_app, 'موافقة سائق على حجز رحلة', 'booking', p_booking, '{}'::jsonb);
  return jsonb_build_object('booking_app_id', p_booking, 'status', 'accepted', 'duplicate', false);
end;
$$;


--
-- Name: award_points(text, integer, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.award_points(p_app_user_id text, p_delta integer, p_reason text, p_ref_type text, p_ref_id text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_caller_app text;
  v_user_id uuid;
  v_balance int;
  v_inserted boolean := false;
  v_delta int;
  v_ref_type text;
  v_ref_id text;
begin
  if p_ref_type not in ('welcome', 'trip') then raise exception 'unknown ref_type'; end if;
  select p.app_user_id into v_caller_app from public.profiles p where p.id = auth.uid();
  if v_caller_app is null then raise exception 'no profile for caller'; end if;

  select u.id, u.points_balance into v_user_id, v_balance
    from public.users u where u.app_user_id = p_app_user_id;
  if v_user_id is null then raise exception 'unknown app_user_id'; end if;

  if public.is_admin() then
    if p_delta is null or p_delta = 0 then raise exception 'delta must be non-zero'; end if;
    v_delta := p_delta; v_ref_type := p_ref_type; v_ref_id := p_ref_id;
  else
    if v_caller_app <> p_app_user_id then raise exception 'not authorised to award points to another user'; end if;
    if p_ref_type <> 'welcome' then raise exception 'only the welcome award is self-service'; end if;
    select s.welcome_points into v_delta from public.settings s where s.id = 1;
    if v_delta is null then raise exception 'settings missing'; end if;
    v_ref_type := 'welcome'; v_ref_id := v_user_id::text;
    if v_delta <= 0 then
      return jsonb_build_object('balance', v_balance, 'awarded', false);
    end if;
  end if;

  insert into public.points_log (user_id, delta, reason, ref_type, ref_id)
  values (v_user_id, v_delta, p_reason, v_ref_type, v_ref_id)
  on conflict (user_id, ref_type, ref_id) where ref_id is not null do nothing;
  if found then
    v_inserted := true;
    update public.users set points_balance = points_balance + v_delta where id = v_user_id
    returning points_balance into v_balance;
    -- (26-a) Stage 26: the welcome notification rides the award
    -- insert — once-ever, in the same transaction.
    if v_ref_type = 'welcome' then
      insert into public.notifications (user_id, text)
      values (v_user_id, 'أهلاً بك في برق 🎉 حصلت على ' || v_delta || ' نقاط ترحيبية هدية انضمامك');
    end if;
  end if;
  return jsonb_build_object('balance', v_balance, 'awarded', v_inserted);
end;
$$;


--
-- Name: barq_fnv1a(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.barq_fnv1a(p_text text) RETURNS bigint
    LANGUAGE plpgsql IMMUTABLE
    AS $$
declare
  v_h bigint := 2166136261;
    v_i int;
    begin
      for v_i in 1..length(coalesce(p_text, '')) loop
          v_h := v_h # ascii(substr(p_text, v_i, 1));
              v_h := (v_h * 16777619) % 4294967296;
                end loop;
                  return v_h;
                  end;
                  $$;


--
-- Name: barq_locality_km(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.barq_locality_km(p_path_key text) RETURNS numeric
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select l.distance_km from public.geo_localities l
  join public.geo_areas a on a.id = l.area_id
  join public.geo_liwas w on w.id = a.liwa_id
  join public.geo_govs g on g.id = w.gov_id
  where (g.name || '|' || w.name || '|' || a.name || '|' || l.name) = p_path_key;
$$;


--
-- Name: barq_price_parcel(text, text, text, numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.barq_price_parcel(p_from_center text, p_to_center text, p_size text, p_weight_kg numeric) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare v_route numeric; v_factor numeric; v_base numeric; v_w numeric; v_size text;
begin
  v_route := public.barq_route_fare(p_from_center, p_to_center);
  select coalesce((parcel_size_factors->>coalesce(p_size,'small'))::numeric, 1) into v_factor
    from public.settings where id = 1;
  v_size := coalesce(p_size, 'small');
  v_base := round(v_route * v_factor, 2);
  v_w := case when coalesce(p_weight_kg, 0) > 20 then 3 when coalesce(p_weight_kg, 0) > 10 then 2 when coalesce(p_weight_kg, 0) > 5 then 1 else 0 end;
  return jsonb_build_object('kind','parcel','routeFare',v_route,'size',v_size,'sizeFactor',v_factor,
    'base',v_base,'weightKg',coalesce(p_weight_kg,0),'weightSurcharge',v_w,
    'total',round(v_base + v_w, 2),'currency','JOD');
end;
$$;


--
-- Name: barq_price_trip(text, text, integer, text, numeric, text, numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.barq_price_trip(p_from_center text, p_to_center text, p_seats integer, p_pickup_zone_id text, p_pickup_km numeric, p_dropoff_zone_id text, p_dropoff_km numeric) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare v_mode text; v_route numeric; v_pc jsonb; v_dc jsonb; v_geo numeric; v_seats int;
begin
  select geo_mode into v_mode from public.settings where id = 1;
  v_route := public.barq_route_fare(p_from_center, p_to_center);
  v_seats := greatest(1, coalesce(p_seats, 1));
  v_pc := public.barq_zone_charge(p_pickup_zone_id, p_pickup_km);
  v_dc := public.barq_zone_charge(p_dropoff_zone_id, p_dropoff_km);
  if (v_pc->>'requires_quote')::boolean or (v_dc->>'requires_quote')::boolean then
    return jsonb_build_object('kind','trip','routeFare',v_route,'seats',v_seats,
      'fareTotal', round(v_route * v_seats, 2), 'geoCharge', null, 'total', null,
      'requiresQuote', true, 'currency','JOD');
  end if;
  v_geo := case v_mode when 'per_endpoint' then (v_pc->>'surcharge')::numeric + (v_dc->>'surcharge')::numeric
    when 'once_per_trip' then greatest((v_pc->>'surcharge')::numeric, (v_dc->>'surcharge')::numeric)
    else (v_pc->>'surcharge')::numeric end;
  return jsonb_build_object('kind','trip','routeFare',v_route,'seats',v_seats,
    'fareTotal', round(v_route * v_seats, 2), 'geoCharge', round(v_geo, 2),
    'total', round(v_route * v_seats + v_geo, 2), 'requiresQuote', false, 'currency','JOD',
    'pickupSurcharge', (v_pc->>'surcharge')::numeric, 'dropoffSurcharge', (v_dc->>'surcharge')::numeric, 'geoMode', v_mode);
end;
$$;


--
-- Name: barq_route_fare(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.barq_route_fare(p_from_center text, p_to_center text) RETURNS numeric
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select coalesce(
    (select base_fare from public.route_pricing where from_center = p_from_center and to_center = p_to_center),
    (select base_fare from public.route_pricing where from_center = p_to_center and to_center = p_from_center),
    (select base_fare from public.settings where id = 1));
$$;


--
-- Name: barq_ticket_tag(text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.barq_ticket_tag(p_booking_app text, p_trip_app text, p_phone text) RETURNS text
    LANGUAGE plpgsql IMMUTABLE
    AS $$
                  declare
                    v_n bigint := public.barq_fnv1a(coalesce(p_booking_app, '') || '|' || coalesce(p_trip_app, '') || '|' || coalesce(p_phone, '')) % 1296;
                      v_digits text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
                      begin
                        return substr(v_digits, (v_n / 36)::int + 1, 1) || substr(v_digits, (v_n % 36)::int + 1, 1);
                        end;
                        $$;


--
-- Name: barq_tier(numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.barq_tier(p_km numeric) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare v_t jsonb;
begin
  select distance_tiers into v_t from public.settings where id = 1;
  if p_km is null then return jsonb_build_object('surcharge', 0, 'requires_quote', false); end if;
  if p_km <= (v_t->>'baseMaxKm')::numeric then return jsonb_build_object('surcharge', (v_t->>'baseSurcharge')::numeric, 'requires_quote', false); end if;
  if p_km <= (v_t->>'subMaxKm')::numeric then return jsonb_build_object('surcharge', (v_t->>'subSurcharge')::numeric, 'requires_quote', false); end if;
  if p_km <= (v_t->>'outerMaxKm')::numeric then return jsonb_build_object('surcharge', (v_t->>'outerSurcharge')::numeric, 'requires_quote', false); end if;
  return jsonb_build_object('surcharge', null, 'requires_quote', true);
end;
$$;


--
-- Name: barq_zone_charge(text, numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.barq_zone_charge(p_zone_id text, p_km numeric) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare v_z record; v_sub numeric; v_out numeric;
begin
  select subzone_surcharge, outside_surcharge into v_sub, v_out from public.settings where id = 1;
  if p_km is not null then return public.barq_tier(p_km); end if;
  if p_zone_id is null then return jsonb_build_object('surcharge', 0, 'requires_quote', false); end if;
  select * into v_z from public.zones where id = p_zone_id;
  if not found then return jsonb_build_object('surcharge', 0, 'requires_quote', false); end if;
  if v_z.surcharge is not null then return jsonb_build_object('surcharge', v_z.surcharge, 'requires_quote', false); end if;
  if v_z.distance_km is not null then return public.barq_tier(v_z.distance_km); end if;
  if v_z.type = 'subzone' then return jsonb_build_object('surcharge', v_sub, 'requires_quote', false); end if;
  if v_z.type = 'outside' then return jsonb_build_object('surcharge', v_out, 'requires_quote', false); end if;
  return jsonb_build_object('surcharge', 0, 'requires_quote', false);
end;
$$;


--
-- Name: book_trip_private(text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.book_trip_private(p_trip text, p_pay text, p_key text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_trip record; v_bid uuid; v_aid text; v_pm text;
  v_mode text; v_close int; v_private numeric; v_price jsonb; v_status text;
  v_last int; v_taken int;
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
  select booking_mode, booking_close_minutes, private_booking_price into v_mode, v_close, v_private from public.settings where id = 1;
  if coalesce(v_close, 0) > 0 and v_trip.trip_at > now()
     and v_trip.trip_at <= now() + make_interval(mins => v_close) then
    raise exception 'booking closed';
  end if;
  if v_trip.seats_taken > 0 then raise exception 'not empty'; end if;
  v_pm := coalesce(p_pay, 'cash');
  if v_pm not in ('cash', 'cliq') then raise exception 'bad pay'; end if;
  v_private := coalesce(v_private, 15);
  v_price := jsonb_build_object('kind', 'private',
    'routeFare', public.barq_route_fare(v_trip.from_center, v_trip.to_center),
    'seats', v_trip.seats_total, 'fareTotal', v_private, 'geoCharge', 0,
    'total', v_private, 'requiresQuote', false, 'currency', 'JOD');
  v_aid := gen_random_uuid()::text;
  v_status := case when coalesce(v_mode, 'instant') = 'driver_approval' then 'awaiting_driver' else 'accepted' end;
  v_last := jsonb_array_length(public.trip_points(v_trip.id)) - 1;
  insert into public.bookings (passenger_id, driver_id, trip_id, from_center, to_center,
    trip_at, seats, status, payment_method, payment_status,
    price_snapshot, app_id, client_key, passenger_name, passenger_phone, is_private, board_idx, alight_idx)
  values (v_uid, v_trip.driver_id, v_trip.id, v_trip.from_center, v_trip.to_center,
    v_trip.trip_at, v_trip.seats_total, v_status, v_pm,
    case when v_pm = 'cliq' then 'pending_driver_confirmation' else null end,
    v_price, v_aid, p_key,
    case when v_status = 'accepted' then (select name from public.users where id = v_uid) else null end,
    case when v_status = 'accepted' then (select phone from public.users where id = v_uid) else null end,
    true, 0, v_last)
  returning id into v_bid;
  insert into public.booking_seats (booking_id, seat_no)
  select v_bid, generate_series(1, v_trip.seats_total);
  v_taken := public.trip_refresh_taken(v_trip.id);
  if v_pm = 'cliq' then
    perform public.insert_payment_row('booking', v_aid, v_uid, v_trip.driver_id,
      v_private, 'cliq', 'pending_driver_confirmation', 'passenger_to_driver');
  end if;
  if v_status = 'accepted' then
    insert into public.notifications (user_id, text)
    values (v_uid, '✔ تم تأكيد حجزك الخاص — السيارة كاملة لك في رحلة ' ||
      coalesce((select name from public.centers where id = v_trip.from_center), v_trip.from_center) || ' ← ' ||
      coalesce((select name from public.centers where id = v_trip.to_center), v_trip.to_center) ||
      ' — تظهر التذكرة والتفاصيل في «حجوزاتي».');
  else
    insert into public.notifications (user_id, text)
    values (v_uid, '🚗 تم استلام طلب حجزك الخاص (السيارة كاملة) — رحلة ' ||
      coalesce((select name from public.centers where id = v_trip.from_center), v_trip.from_center) || ' ← ' ||
      coalesce((select name from public.centers where id = v_trip.to_center), v_trip.to_center) ||
      ' — بانتظار موافقة سائق الرحلة، وسنعلمك فور الموافقة.');
    insert into public.notifications (user_id, text)
    values (v_trip.driver_id, '🚗 طلب حجز خاص جديد (السيارة كاملة) بانتظار موافقتك على رحلتك المنشورة.');
  end if;
  perform public.log_audit(v_app, 'حجز خاص — سيارة كاملة', 'booking', v_aid,
    jsonb_build_object('trip', p_trip, 'seats', v_trip.seats_total, 'price', v_private, 'mode', coalesce(v_mode, 'instant')));
  return jsonb_build_object('booking_app_id', v_aid, 'booking_id', v_bid, 'duplicate', false,
    'total', v_private, 'seats_taken', v_taken, 'status', v_status);
end;
$$;


--
-- Name: book_trip_seats(text, integer, text, text, integer[], text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.book_trip_seats(p_trip text, p_seats integer, p_pay text, p_key text, p_seat_numbers integer[] DEFAULT NULL::integer[], p_board text DEFAULT NULL::text, p_alight text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_trip record; v_price jsonb; v_bid uuid; v_aid text; v_taken int; v_pm text;
  v_mode text; v_cap int; v_status text;
  v_close int;
  v_points jsonb; v_last int;
  v_board text; v_alight text; v_bi int; v_ai int; v_i int;
  v_chosen int[] := '{}';
  v_s int;
  v_lb record; v_free int[];
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  if p_key is not null then
    select id, app_id into v_bid, v_aid from public.bookings where client_key = p_key;
    if found then return jsonb_build_object('booking_app_id', v_aid, 'booking_id', v_bid, 'duplicate', true); end if;
  end if;
  select * into v_trip from public.trips where app_id = p_trip for update;
  if not found then raise exception 'no trip'; end if;
  if v_trip.status not in ('open', 'full') then raise exception 'not open'; end if;
  if exists (select 1 from public.users where id = v_trip.driver_id and status = 'suspended') then raise exception 'unavailable'; end if;
  select booking_mode, max_passenger_seats, booking_close_minutes into v_mode, v_cap, v_close from public.settings where id = 1;
  v_cap := coalesce(v_cap, 4);
  if coalesce(v_close, 0) > 0 and v_trip.trip_at > now()
     and v_trip.trip_at <= now() + make_interval(mins => v_close) then
    raise exception 'booking closed';
  end if;
  if p_seats is null or p_seats < 1 or p_seats > v_cap then raise exception 'seats out of range'; end if;
  v_points := public.trip_points(v_trip.id);
  v_last := jsonb_array_length(v_points) - 1;
  v_board := coalesce(p_board, v_trip.from_center);
  v_alight := coalesce(p_alight, v_trip.to_center);
  for v_i in 0 .. v_last loop
    if v_points ->> v_i = v_board then v_bi := v_i; end if;
    if v_points ->> v_i = v_alight then v_ai := v_i; end if;
  end loop;
  if v_bi is null or v_ai is null or v_bi >= v_ai then raise exception 'bad segment'; end if;
  for v_lb in
    select b.id, b.seats,
           coalesce(b.board_idx, 0) as b_from, coalesce(b.alight_idx, v_last) as b_to
      from public.bookings b
     where b.trip_id = v_trip.id
       and b.status in ('awaiting_driver', 'accepted', 'assigned', 'boarded')
       and not exists (select 1 from public.booking_seats bs where bs.booking_id = b.id)
     order by b.created_at, b.id
  loop
    v_free := '{}';
    for v_s in 1 .. v_trip.seats_total loop
      if not exists (
        select 1 from public.booking_seats bs
          join public.bookings bk on bk.id = bs.booking_id
         where bk.trip_id = v_trip.id and bs.seat_no = v_s
           and bk.status in ('awaiting_driver', 'accepted', 'assigned', 'boarded')
           and coalesce(bk.board_idx, 0) < v_lb.b_to
           and coalesce(bk.alight_idx, v_last) > v_lb.b_from
      ) then v_free := v_free || v_s; end if;
    end loop;
    for v_i in 1 .. v_lb.seats loop
      insert into public.booking_seats (booking_id, seat_no) values (v_lb.id, v_free[v_i]);
    end loop;
  end loop;
  if p_seat_numbers is not null then
    if coalesce(array_length(p_seat_numbers, 1), 0) <> p_seats then raise exception 'seat count mismatch'; end if;
    if (select count(distinct x) from unnest(p_seat_numbers) as x) <> p_seats then raise exception 'duplicate seat'; end if;
    if exists (select 1 from unnest(p_seat_numbers) as x where x < 1 or x > v_trip.seats_total) then raise exception 'seat out of range'; end if;
    v_chosen := p_seat_numbers;
    foreach v_s in array v_chosen loop
      if exists (
        select 1 from public.booking_seats bs
          join public.bookings bk on bk.id = bs.booking_id
         where bk.trip_id = v_trip.id and bs.seat_no = v_s
           and bk.status in ('awaiting_driver', 'accepted', 'assigned', 'boarded')
           and coalesce(bk.board_idx, 0) < v_ai
           and coalesce(bk.alight_idx, v_last) > v_bi
      ) then raise exception 'seat taken'; end if;
    end loop;
  else
    for v_s in 1 .. v_trip.seats_total loop
      exit when coalesce(array_length(v_chosen, 1), 0) >= p_seats;
      if not exists (
        select 1 from public.booking_seats bs
          join public.bookings bk on bk.id = bs.booking_id
         where bk.trip_id = v_trip.id and bs.seat_no = v_s
           and bk.status in ('awaiting_driver', 'accepted', 'assigned', 'boarded')
           and coalesce(bk.board_idx, 0) < v_ai
           and coalesce(bk.alight_idx, v_last) > v_bi
      ) then v_chosen := v_chosen || v_s; end if;
    end loop;
    if coalesce(array_length(v_chosen, 1), 0) < p_seats then raise exception 'full'; end if;
  end if;
  v_pm := coalesce(p_pay, 'cash');
  if v_pm not in ('cash', 'cliq') then raise exception 'bad pay'; end if;
  v_price := public.barq_price_trip(v_board, v_alight, p_seats, null, null, null, null);
  v_aid := gen_random_uuid()::text;
  v_status := case when coalesce(v_mode, 'instant') = 'driver_approval' then 'awaiting_driver' else 'accepted' end;
  insert into public.bookings (passenger_id, driver_id, trip_id, from_center, to_center,
    trip_at, seats, status, payment_method, payment_status,
    price_snapshot, app_id, client_key, passenger_name, passenger_phone, board_idx, alight_idx)
  values (v_uid, v_trip.driver_id, v_trip.id, v_board, v_alight,
    v_trip.trip_at, p_seats, v_status, v_pm,
    case when v_pm = 'cliq' then 'pending_driver_confirmation' else null end,
    v_price, v_aid, p_key,
    case when v_status = 'accepted' then (select name from public.users where id = v_uid) else null end,
    case when v_status = 'accepted' then (select phone from public.users where id = v_uid) else null end,
    v_bi, v_ai)
  returning id into v_bid;
  insert into public.booking_seats (booking_id, seat_no)
  select v_bid, x from unnest(v_chosen) as x;
  v_taken := public.trip_refresh_taken(v_trip.id);
  if v_pm = 'cliq' then
    perform public.insert_payment_row('booking', v_aid, v_uid, v_trip.driver_id,
      (v_price->>'total')::numeric, 'cliq', 'pending_driver_confirmation', 'passenger_to_driver');
  end if;
  if v_status = 'accepted' then
    insert into public.notifications (user_id, text)
    values (v_uid, '✔ تم تأكيد حجزك — رحلة ' ||
      coalesce((select name from public.centers where id = v_board), v_board) || ' ← ' ||
      coalesce((select name from public.centers where id = v_alight), v_alight) ||
      ' — تظهر التذكرة والتفاصيل في «حجوزاتي».');
  else
    insert into public.notifications (user_id, text)
    values (v_uid, '🪑 تم استلام طلب حجزك — رحلة ' ||
      coalesce((select name from public.centers where id = v_board), v_board) || ' ← ' ||
      coalesce((select name from public.centers where id = v_alight), v_alight) ||
      ' — بانتظار موافقة سائق الرحلة، وسنعلمك فور الموافقة.');
    insert into public.notifications (user_id, text)
    values (v_trip.driver_id, '🪑 حجز جديد بانتظار موافقتك على رحلتك المنشورة.');
  end if;
  perform public.log_audit(v_app, 'حجز مقاعد', 'booking', v_aid,
    jsonb_build_object('trip', p_trip, 'seats', p_seats, 'seat_numbers', to_jsonb(v_chosen),
      'board', v_board, 'alight', v_alight, 'mode', coalesce(v_mode, 'instant')));
  return jsonb_build_object('booking_app_id', v_aid, 'booking_id', v_bid, 'duplicate', false,
    'total', (v_price->>'total')::numeric, 'seats_taken', v_taken, 'status', v_status,
    'seat_numbers', to_jsonb(v_chosen), 'board_idx', v_bi, 'alight_idx', v_ai);
end;
$$;


--
-- Name: caller_app_id(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.caller_app_id() RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select p.app_user_id from public.profiles p where p.id = auth.uid();
$$;


--
-- Name: caller_is_suspended(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.caller_is_suspended() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select coalesce((select u.status = 'suspended' from public.users u
                    where u.app_user_id = public.caller_app_id()), false);
$$;


--
-- Name: caller_user_id(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.caller_user_id() RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select u.id from public.users u where u.app_user_id = public.caller_app_id();
$$;


--
-- Name: cancel_booking(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cancel_booking(p_booking text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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
  if v_b.passenger_id is distinct from v_uid and v_b.driver_id is distinct from v_uid and not public.is_admin() then raise exception 'not your booking'; end if;
  update public.bookings set status = 'cancelled' where id = v_b.id;
  if v_b.trip_id is not null and v_b.status in ('accepted', 'awaiting_driver') then
    perform public.trip_refresh_taken(v_b.trip_id);
  end if;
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


--
-- Name: claim_parcel(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_parcel(p_parcel text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_p record; v_dp record; v_rank int; v_max_rank int;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  if not public.driver_can_work(v_uid) then raise exception 'driver not eligible'; end if;
  select * into v_dp from public.driver_profiles where user_id = v_uid;
  if v_dp.accepts_parcels is not true then raise exception 'driver does not accept parcels'; end if;
  select * into v_p from public.parcels where app_id = p_parcel;
  if not found then raise exception 'no parcel'; end if;
  if v_p.status <> 'pending' or v_p.driver_id is not null then raise exception 'already claimed'; end if;
  v_rank := case v_p.size when 'small' then 1 when 'medium' then 2 else 3 end;
  v_max_rank := case coalesce(v_dp.max_parcel_size, 'large') when 'small' then 1 when 'medium' then 2 else 3 end;
  if v_rank > v_max_rank then raise exception 'parcel exceeds driver max size'; end if;
  if v_dp.max_parcel_weight_kg is not null and v_p.weight_kg is not null
     and v_p.weight_kg > v_dp.max_parcel_weight_kg then raise exception 'parcel exceeds driver max weight'; end if;
  update public.parcels set driver_id = v_uid, status = 'assigned'
   where id = v_p.id and driver_id is null and status = 'pending';
  if not found then raise exception 'already claimed'; end if;
  insert into public.notifications (user_id, text)
  values (v_p.sender_id, 'تم تولّي أمانتك من قبل السائق.');
  perform public.log_audit(v_app, 'تولّي أمانة', 'parcel', p_parcel, '{}'::jsonb);
  return jsonb_build_object('parcel_app_id', p_parcel, 'status', 'assigned');
end;
$$;


--
-- Name: complete_booking(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.complete_booking(p_booking text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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
  if v_b.status not in ('accepted', 'boarded') then raise exception 'not accepted'; end if;
  if v_b.driver_id <> v_uid and not public.is_admin() then raise exception 'not your booking'; end if;
  update public.bookings set status = 'completed' where id = v_b.id;
  -- (13-i) on a trip WITH stops, completion at alighting frees
  -- the seat for the later legs — restate the peak. Stop-less
  -- trips are deliberately untouched (pre-Stage-13 behaviour).
  if v_b.trip_id is not null
     and exists (select 1 from public.trip_stops where trip_id = v_b.trip_id) then
    perform public.trip_refresh_taken(v_b.trip_id);
  end if;
  v_comm := (select commission_per_passenger from public.settings where id = 1) * v_b.seats;
  -- (18-a) owner ruling 2026-12-06 («مافي عمولة حجز خاص»): a
  -- private (whole-car) booking carries NO platform commission —
  -- the flat fare is the driver's in full, so for a private
  -- booking the commission row is not written at all and v_ref
  -- stays null — the same null commission_ref the audit row and
  -- the return already carry whenever insert_commission finds an
  -- existing row. The per-seat path is untouched: any non-private
  -- booking accrues commission_per_passenger x seats, as before.
  -- (24-a) owner queue item 3 (Part A): an admin-granted commission
  -- exemption is the same kind of skip — while the driver's
  -- exemption date is today or later, no ledger row is written and
  -- v_ref stays null. The exemption never touches points, the fare
  -- row, or the passenger notification.
  if not v_b.is_private and not public.driver_commission_exempt(v_b.driver_id) then
    v_ref := public.insert_commission('passenger', p_booking, null, v_b.driver_id, v_comm);
  end if;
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
  insert into public.notifications (user_id, text)
  values (v_b.passenger_id, 'اكتملت رحلتك — شكراً لاستخدامك برق. قيّم سائقك من «حجوزاتي» لمساعدتنا على تحسين الخدمة.');
  perform public.log_audit(v_app, 'إكمال حجز', 'booking', p_booking,
    jsonb_build_object('commission_ref', v_ref, 'points_awarded', v_awarded));
  return jsonb_build_object('booking_app_id', p_booking, 'status', 'completed',
    'commission_ref', v_ref, 'points_awarded', v_awarded);
end;
$$;


--
-- Name: confirm_dues(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.confirm_dues(p_payment text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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


--
-- Name: confirm_fare_payment(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.confirm_fare_payment(p_booking text, p_step text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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


--
-- Name: declare_dues(numeric, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.declare_dues(p_amount numeric, p_provider_ref text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_aid text;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  if not public.is_driver() and not public.driver_can_work(v_uid) then raise exception 'driver only'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'amount must be positive'; end if;
  if p_provider_ref is null or btrim(p_provider_ref) = '' then raise exception 'provider_ref is mandatory'; end if;
  v_aid := public.insert_payment_row('dues', null, v_uid, null, p_amount, 'cliq',
    'pending_admin_confirmation', 'driver_to_platform');
  update public.payments set provider_ref = btrim(p_provider_ref) where app_id = v_aid;
  perform public.log_audit(v_app, 'إعلان تحويل مستحقات', 'payment', v_aid,
    jsonb_build_object('amount', p_amount));
  return jsonb_build_object('payment_app_id', v_aid, 'status', 'pending_admin_confirmation');
end;
$$;


--
-- Name: decline_trip_booking(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.decline_trip_booking(p_booking text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_b record;
begin
  if v_app is null then raise exception 'no profile'; end if;
  select * into v_b from public.bookings where app_id = p_booking for update;
  if not found then raise exception 'no booking'; end if;
  if v_b.driver_id is distinct from v_uid and not public.is_admin() then raise exception 'not your booking'; end if;
  if v_b.status = 'cancelled' then
    return jsonb_build_object('booking_app_id', p_booking, 'status', 'cancelled', 'duplicate', true);
  end if;
  if v_b.status <> 'awaiting_driver' then raise exception 'not awaiting approval'; end if;
  update public.bookings set status = 'cancelled' where id = v_b.id;
  if v_b.trip_id is not null then
    perform public.trip_refresh_taken(v_b.trip_id);
  end if;
  insert into public.notifications (user_id, text)
  values (v_b.passenger_id, 'تعذّر تأكيد حجزك من سائق الرحلة — أُلغي الحجز ويمكنك اختيار رحلة أخرى.');
  perform public.log_audit(v_app, 'رفض سائق لحجز رحلة', 'booking', p_booking, '{}'::jsonb);
  return jsonb_build_object('booking_app_id', p_booking, 'status', 'cancelled', 'duplicate', false);
end;
$$;


--
-- Name: deliver_parcel(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.deliver_parcel(p_parcel text, p_code text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_p record; v_c record; v_comm text;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  select * into v_p from public.parcels where app_id = p_parcel for update;
  if not found then raise exception 'no parcel'; end if;
  if v_p.driver_id <> v_uid then raise exception 'not your parcel'; end if;
  if v_p.status = 'delivered' then
    return jsonb_build_object('ok', true, 'status', 'delivered', 'duplicate', true);
  end if;
  if v_p.status <> 'picked_up' then raise exception 'not awaiting delivery'; end if;
  select * into v_c from public.parcel_codes where parcel_id = v_p.id for update;
  if v_c.delivery_attempts >= 5 then raise exception 'delivery attempts exhausted'; end if;
  if p_code is null or p_code <> v_c.delivery_code then
    update public.parcel_codes set delivery_attempts = delivery_attempts + 1 where parcel_id = v_p.id;
    return jsonb_build_object('ok', false, 'error', 'wrong_code', 'attempts_left', 4 - v_c.delivery_attempts);
  end if;
  update public.parcels set status = 'delivered',
    delivery_proof = jsonb_build_object('at', now(), 'code_ok', true) where id = v_p.id;
  -- (24-a) exemption (see complete_booking above): an exempt driver
  -- accrues no parcel commission for this delivery.
  if not public.driver_commission_exempt(v_uid) then
    v_comm := public.insert_commission('parcel', null, p_parcel, v_uid,
      (select commission_per_parcel from public.settings where id = 1));
  end if;
  perform public.insert_payment_row('parcel', p_parcel, v_p.sender_id, v_uid,
    (v_p.price_snapshot->>'total')::numeric, 'cash', 'paid_to_driver', 'passenger_to_driver');
  insert into public.notifications (user_id, text)
  values (v_p.sender_id, 'تم تسليم أمانتك إلى المستلم.');
  perform public.log_audit(v_app, 'تسليم أمانة', 'parcel', p_parcel,
    jsonb_build_object('commission_ref', v_comm));
  return jsonb_build_object('ok', true, 'status', 'delivered', 'commission_ref', v_comm);
end;
$$;


--
-- Name: documents_protect_privileged_columns(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.documents_protect_privileged_columns() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if auth.uid() is null then return new; end if;
  if public.is_admin() then return new; end if;
  if new.status is distinct from old.status then
    raise exception 'privileged document columns are admin-only';
  end if;
  return new;
end;
$$;


--
-- Name: driver_can_work(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.driver_can_work(p_user_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select exists (
    select 1 from public.driver_profiles dp
    join public.users u on u.id = dp.user_id
    where dp.user_id = p_user_id and dp.verification = 'approved' and u.status = 'active'
      and exists (select 1 from public.subscriptions s
                  where s.driver_id = p_user_id and s.status in ('active', 'trial') and s.end_date >= current_date)
  );
$$;


--
-- Name: driver_commission_exempt(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.driver_commission_exempt(p_driver uuid) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  select exists (
    select 1 from public.driver_profiles
    where user_id = p_driver
      and commission_exempt_until is not null
      and commission_exempt_until >= current_date
  );
$$;


--
-- Name: driver_mark_boarded(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.driver_mark_boarded(p_booking text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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


--
-- Name: driver_mark_no_show(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.driver_mark_no_show(p_booking text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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
  update public.bookings set status = 'no_show' where id = v_b.id;
  if v_b.trip_id is not null and v_b.status = 'accepted' then
    perform public.trip_refresh_taken(v_b.trip_id);
  end if;
  insert into public.notifications (user_id, text)
  values (v_b.passenger_id, 'سجّل سائق رحلتك عدم حضورك عند نقطة الصعود. إن كان هناك خطأ، تواصل مع الدعم.');
  perform public.log_audit(v_app, 'تسجيل عدم حضور راكب', 'booking', p_booking, '{}'::jsonb);
  return jsonb_build_object('booking_app_id', p_booking, 'status', 'no_show');
end;
$$;


--
-- Name: driver_profiles_protect_privileged_columns(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.driver_profiles_protect_privileged_columns() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if auth.uid() is null then return new; end if;
  if public.is_admin() then return new; end if;
  if new.verification is distinct from old.verification
     or new.rating is distinct from old.rating
     or new.rating_count is distinct from old.rating_count then
    raise exception 'privileged driver profile columns are admin-only';
  end if;
  return new;
end;
$$;


--
-- Name: driver_report_trip_issue(text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.driver_report_trip_issue(p_trip text, p_kind text, p_note text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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


--
-- Name: driver_resubmit_documents(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.driver_resubmit_documents() RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  a record;
begin
  if v_uid is null then raise exception 'no profile'; end if;
  update public.driver_profiles set verification = 'pending', completion_note = null
   where user_id = v_uid and verification = 'needs_completion';
  if not found then raise exception 'not awaiting completion'; end if;
  for a in select id from public.users where role = 'admin' loop
    insert into public.notifications (user_id, text)
    values (a.id, '📋 أعاد سائق رفع وثائقه بعد طلب الاستكمال — طلبه بانتظار مراجعتك من جديد.');
  end loop;
  perform public.log_audit(v_app, 'إعادة رفع وثائق سائق', 'user', v_app, '{}'::jsonb);
  return jsonb_build_object('verification', 'pending');
end;
$$;


--
-- Name: driver_scan_board(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.driver_scan_board(p_booking text, p_check text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
                        declare
                          v_app text := public.caller_app_id();
                            v_uid uuid := public.caller_user_id();
                              v_b record;
                                v_trip_app text;
                                  v_seats text;
                                    v_dup boolean := false;
                                    begin
                                      if v_app is null then raise exception 'no profile'; end if;
                                        if public.caller_is_suspended() then raise exception 'suspended'; end if;
                                          select * into v_b from public.bookings where app_id = p_booking for update;
                                            if not found then raise exception 'no booking'; end if;
                                              if v_b.driver_id is distinct from v_uid then raise exception 'not your booking'; end if;
                                                select t.app_id into v_trip_app from public.trips t where t.id = v_b.trip_id;
                                                  if p_check is not null and upper(p_check) <> public.barq_ticket_tag(v_b.app_id, coalesce(v_trip_app, ''), coalesce(v_b.passenger_phone, '')) then
                                                      raise exception 'bad ticket code';
                                                        end if;
                                                          if v_b.status = 'boarded' then
                                                              v_dup := true;
                                                                elsif v_b.status = 'accepted' then
                                                                    update public.bookings set status = 'boarded' where id = v_b.id;
                                                                        perform public.log_audit(v_app, 'مسح تذكرة — تأكيد صعود راكب', 'booking', p_booking, '{}'::jsonb);
                                                                          else
                                                                              raise exception 'not boardable';
                                                                                end if;
                                                                                  select string_agg(bs.seat_no::text, ',' order by bs.seat_no) into v_seats
                                                                                      from public.booking_seats bs where bs.booking_id = v_b.id;
                                                                                        return jsonb_build_object(
                                                                                            'booking_app_id', v_b.app_id,
                                                                                                'ticket_code', 'BRK-' || (100000 + (public.barq_fnv1a(v_b.app_id) % 900000))::text,
                                                                                                    'status', 'boarded',
                                                                                                        'duplicate', v_dup,
                                                                                                            'passenger_name', v_b.passenger_name,
                                                                                                                'passenger_phone', v_b.passenger_phone,
                                                                                                                    'from_center', v_b.from_center,
                                                                                                                        'to_center', v_b.to_center,
                                                                                                                            'trip_at', v_b.trip_at,
                                                                                                                                'seats', v_b.seats,
                                                                                                                                    'seat_numbers', v_seats,
                                                                                                                                        'total', (v_b.price_snapshot ->> 'total'),
                                                                                                                                            'payment_method', v_b.payment_method);
                                                                                                                                            end;
                                                                                                                                            $$;


--
-- Name: driver_start_trip(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.driver_start_trip(p_trip text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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


--
-- Name: email_for_phone(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.email_for_phone(p_phone text) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  with key as (
    select case
             when d like '00%'  then substr(d, 3)
             when d like '962%' then d
             when d like '0%'   then '962' || substr(d, 2)
             when length(d) = 9 and d like '7%' then '962' || d
             else d
           end as k
      from (select regexp_replace(coalesce(p_phone, ''), '\D', '', 'g') as d) s
  )
  select p.email
    from public.profiles p, key
   where case
           when regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') like '00%'
             then substr(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), 3)
           when regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') like '962%'
             then regexp_replace(coalesce(p.phone, ''), '\D', '', 'g')
           when regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') like '0%'
             then '962' || substr(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), 2)
           when length(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g')) = 9
            and regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') like '7%'
             then '962' || regexp_replace(coalesce(p.phone, ''), '\D', '', 'g')
           else regexp_replace(coalesce(p.phone, ''), '\D', '', 'g')
         end = key.k
     and key.k <> ''
   limit 1;
$$;


--
-- Name: ensure_my_identity_row(text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ensure_my_identity_row(p_app_user_id text, p_name text, p_phone text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_email text;
  v_phone text;
  v_name text;
  v_id uuid;
begin
  select u.email into v_email from auth.users u where u.id = auth.uid();
  if v_email is null then raise exception 'no auth user'; end if;
  v_phone := coalesce(nullif(p_phone, ''), '');
  v_name := coalesce(nullif(p_name, ''), split_part(v_email, '@', 1));
  insert into public.profiles (id, email, phone, role, app_user_id)
  values (auth.uid(), v_email, v_phone, 'passenger', p_app_user_id)
  on conflict (id) do nothing;
  insert into public.users (id, app_user_id, name, email, phone, role, status)
  values (auth.uid(), p_app_user_id, v_name, v_email, v_phone, 'passenger', 'active')
  on conflict (app_user_id) do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id from public.users where app_user_id = p_app_user_id;
  end if;
  return v_id;
end;
$$;


--
-- Name: extend_subscription(text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.extend_subscription(p_app_user_id text, p_months integer) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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


--
-- Name: grant_free_month(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.grant_free_month(p_app_user_id text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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


--
-- Name: insert_commission(text, text, text, uuid, numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.insert_commission(p_kind text, p_booking_app_id text, p_parcel_app_id text, p_driver_id uuid, p_amount numeric) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare v_aid text := gen_random_uuid()::text; v_out text;
begin
  if p_kind = 'passenger' then
    insert into public.commissions (kind, booking_id, parcel_id, driver_id, amount, status, collection, app_id, ref_code)
    values ('passenger', (select id from public.bookings where app_id = p_booking_app_id), null,
      p_driver_id, round(p_amount, 2), 'owed', (select commission_collection from public.settings where id = 1),
      v_aid, public.next_ref_code('C'))
    on conflict (booking_id) where kind = 'passenger' and booking_id is not null do nothing
    returning ref_code into v_out;
  else
    insert into public.commissions (kind, booking_id, parcel_id, driver_id, amount, status, collection, app_id, ref_code)
    values ('parcel', null, (select id from public.parcels where app_id = p_parcel_app_id),
      p_driver_id, round(p_amount, 2), 'owed', (select commission_collection from public.settings where id = 1),
      v_aid, public.next_ref_code('C'))
    on conflict (parcel_id) where kind = 'parcel' and parcel_id is not null do nothing
    returning ref_code into v_out;
  end if;
  return v_out;
end;
$$;


--
-- Name: insert_payment_row(text, text, uuid, uuid, numeric, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.insert_payment_row(p_kind text, p_ref_app_id text, p_payer uuid, p_payee uuid, p_amount numeric, p_method text, p_status text, p_direction text) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare v_aid text := gen_random_uuid()::text;
begin
  insert into public.payments (kind, ref_id, payer_id, payee_id, amount, method, status, direction, app_id, ref_code)
  values (p_kind, p_ref_app_id, p_payer, p_payee, round(p_amount, 2), p_method, p_status, p_direction, v_aid, public.next_ref_code('PAY'));
  return v_aid;
end;
$$;


--
-- Name: is_admin(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_admin() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'admin'
  );
$$;


--
-- Name: is_driver(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_driver() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'driver'
  );
$$;


--
-- Name: is_staff(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_staff() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'staff'
  );
$$;


--
-- Name: join_waitlist(text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.join_waitlist(p_trip text, p_seats integer) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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


--
-- Name: leave_waitlist(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.leave_waitlist(p_trip text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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


--
-- Name: list_my_complaints(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.list_my_complaints() RETURNS SETOF public.complaints
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select c.* from public.complaints c
  where c.user_id = public.caller_user_id()
  order by c.urgent desc, c.created_at desc;
$$;


--
-- Name: log_audit(text, text, text, text, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.log_audit(p_actor_app_id text, p_action text, p_entity text, p_entity_id text, p_details jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare v_actor_id uuid; v_actor_name text;
begin
  select u.id, u.name into v_actor_id, v_actor_name
    from public.users u where u.app_user_id = p_actor_app_id;
  insert into public.audit_log (actor_id, actor_name, action, entity, entity_id, details)
  values (v_actor_id, v_actor_name, p_action, p_entity, p_entity_id, coalesce(p_details, '{}'::jsonb));
end;
$$;


--
-- Name: log_client_action(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.log_client_action(p_action text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_app text := public.caller_app_id();
  v_t text;
begin
  if v_app is null then raise exception 'no profile'; end if;
  v_t := btrim(coalesce(p_action, ''));
  if v_t = '' then raise exception 'action required'; end if;
  perform public.log_audit(v_app, left(v_t, 500), 'client', null, '{}'::jsonb);
  return jsonb_build_object('logged', true);
end;
$$;


--
-- Name: mark_all_notifications_read(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mark_all_notifications_read() RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_uid uuid := public.caller_user_id();
  v_n int;
begin
  if v_uid is null then raise exception 'no profile'; end if;
  update public.notifications set read = true where user_id = v_uid and read = false;
  get diagnostics v_n = row_count;
  return jsonb_build_object('marked', v_n);
end;
$$;


--
-- Name: mark_notification_read(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mark_notification_read(p_notification text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_uid uuid := public.caller_user_id();
  v_n record;
begin
  if v_uid is null then raise exception 'no profile'; end if;
  select * into v_n from public.notifications where app_id = p_notification for update;
  if not found or v_n.user_id <> v_uid then raise exception 'not found'; end if;
  if v_n.read then
    return jsonb_build_object('notification_app_id', p_notification, 'read', true, 'already', true);
  end if;
  update public.notifications set read = true where id = v_n.id;
  return jsonb_build_object('notification_app_id', p_notification, 'read', true, 'already', false);
end;
$$;


--
-- Name: mark_onboarded(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mark_onboarded() RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_uid uuid := public.caller_user_id();
  v_already boolean;
begin
  if v_uid is null then raise exception 'no profile'; end if;
  select onboarded_at is not null into v_already from public.users where id = v_uid;
  if not found then raise exception 'no profile'; end if;
  if v_already then
    return jsonb_build_object('onboarded', true, 'already', true);
  end if;
  update public.users set onboarded_at = now() where id = v_uid;
  return jsonb_build_object('onboarded', true, 'already', false);
end;
$$;


--
-- Name: mark_parcel_in_transit(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mark_parcel_in_transit(p_parcel text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_p record;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  select * into v_p from public.parcels where app_id = p_parcel for update;
  if not found then raise exception 'no parcel'; end if;
  if v_p.driver_id <> v_uid then raise exception 'not your parcel'; end if;
  if v_p.status = 'in_transit' then
    return jsonb_build_object('parcel_app_id', p_parcel, 'status', 'in_transit', 'duplicate', true);
  end if;
  if v_p.status <> 'picked_up' then raise exception 'not picked up'; end if;
  update public.parcels set status = 'in_transit' where id = v_p.id;
  perform public.log_audit(v_app, 'أمانة قيد النقل', 'parcel', p_parcel, '{}'::jsonb);
  return jsonb_build_object('parcel_app_id', p_parcel, 'status', 'in_transit');
end;
$$;


--
-- Name: next_ref_code(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.next_ref_code(p_prefix text) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare v_n int;
begin
  insert into public.ref_counters (prefix, last) values (p_prefix, 1)
    on conflict (prefix) do update set last = public.ref_counters.last + 1
    returning last into v_n;
  return p_prefix || '-' || lpad(v_n::text, 6, '0');
end;
$$;


--
-- Name: notify_user(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.notify_user(p_app_user_id text, p_text text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid;
  v_t text;
begin
  if not public.is_admin() and not public.is_staff() then raise exception 'admin or staff only'; end if;
  v_t := btrim(coalesce(p_text, ''));
  if v_t = '' then raise exception 'notification text required'; end if;
  if length(v_t) > 500 then raise exception 'notification too long'; end if;
  select id into v_uid from public.users where app_user_id = p_app_user_id;
  if v_uid is null then raise exception 'unknown user'; end if;
  insert into public.notifications (user_id, text) values (v_uid, v_t);
  perform public.log_audit(v_app, 'إشعار إداري لمستخدم', 'user', p_app_user_id,
    jsonb_build_object('chars', length(v_t)));
  return jsonb_build_object('notified', p_app_user_id);
end;
$$;


--
-- Name: pickup_parcel(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.pickup_parcel(p_parcel text, p_code text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_p record; v_c record;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  select * into v_p from public.parcels where app_id = p_parcel for update;
  if not found then raise exception 'no parcel'; end if;
  if v_p.driver_id <> v_uid then raise exception 'not your parcel'; end if;
  if v_p.status <> 'assigned' then raise exception 'not awaiting pickup'; end if;
  select * into v_c from public.parcel_codes where parcel_id = v_p.id for update;
  if v_c.pickup_attempts >= 5 then raise exception 'pickup attempts exhausted'; end if;
  if p_code is null or p_code <> v_c.pickup_code then
    update public.parcel_codes set pickup_attempts = pickup_attempts + 1 where parcel_id = v_p.id;
    return jsonb_build_object('ok', false, 'error', 'wrong_code', 'attempts_left', 4 - v_c.pickup_attempts);
  end if;
  update public.parcels set status = 'picked_up',
    pickup_proof = jsonb_build_object('at', now(), 'code_ok', true) where id = v_p.id;
  insert into public.notifications (user_id, text)
  values (v_p.sender_id, 'تم استلام أمانتك من قبل السائق.');
  perform public.log_audit(v_app, 'استلام أمانة', 'parcel', p_parcel, '{}'::jsonb);
  return jsonb_build_object('ok', true, 'status', 'picked_up');
end;
$$;


--
-- Name: publish_trip(text, text, text, integer, boolean, text, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.publish_trip(p_from_center text, p_to_center text, p_trip_at text, p_seats integer, p_accepts_parcels boolean, p_client_key text, p_stops jsonb DEFAULT NULL::jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $_$
declare
  v_app text := public.caller_app_id();
    v_uid uuid := public.caller_user_id();
      v_trip_id uuid; v_app_id text; v_cap int; v_seat_cap int;
        v_el jsonb; v_stop text; v_seen text[] := '{}';
          v_centers text[] := '{}'; v_locids int[] := '{}'; v_locnames text[] := '{}';
            v_loc public.geo_localities%rowtype; v_eff text; v_i int;
            begin
              if v_app is null then raise exception 'no profile for caller'; end if;
                if public.caller_is_suspended() then raise exception 'account suspended'; end if;
                  if not public.driver_can_work(v_uid) then raise exception 'driver not approved or subscription inactive'; end if;
                    if p_from_center is null or p_to_center is null or p_from_center = p_to_center then raise exception 'invalid route'; end if;
                      if not exists (select 1 from public.centers where id = p_from_center)
                           or not exists (select 1 from public.centers where id = p_to_center) then raise exception 'unknown center'; end if;
                             select v.capacity into v_cap from public.driver_profiles dp
                                 join public.vehicles v on v.id = dp.vehicle_id where dp.user_id = v_uid;
                                   if v_cap is null then raise exception 'no vehicle on file'; end if;
                                     select max_passenger_seats into v_seat_cap from public.settings where id = 1;
                                       v_seat_cap := coalesce(v_seat_cap, 4);
                                         if p_seats is null or p_seats < 1 or p_seats > v_seat_cap or p_seats > v_cap then raise exception 'seats out of range'; end if;
                                           if p_stops is not null then
                                               if jsonb_typeof(p_stops) <> 'array' or jsonb_array_length(p_stops) > 5 then
                                                     raise exception 'bad stops';
                                                         end if;
                                                             for v_el in select value from jsonb_array_elements(p_stops) loop
                                                                   if jsonb_typeof(v_el) = 'string' then
                                                                           v_stop := v_el #>> '{}';
                                                                                   if v_stop = p_from_center or v_stop = p_to_center
                                                                                              or v_stop = any (v_seen)
                                                                                                         or not exists (select 1 from public.centers where id = v_stop) then
                                                                                                                   raise exception 'bad stops';
                                                                                                                           end if;
                                                                                                                                   v_seen := v_seen || v_stop;
                                                                                                                                           v_centers := v_centers || v_stop;
                                                                                                                                                   v_locids := v_locids || null::int;
                                                                                                                                                           v_locnames := v_locnames || null::text;
                                                                                                                                                                 elsif jsonb_typeof(v_el) = 'object' and (v_el ->> 'locality_id') ~ '^[0-9]+$' then
                                                                                                                                                                         select * into v_loc from public.geo_localities where id = (v_el ->> 'locality_id')::int;
                                                                                                                                                                                 if not found then raise exception 'bad stops'; end if;
                                                                                                                                                                                         v_eff := null;
                                                                                                                                                                                                 if v_loc.lat is not null and v_loc.lng is not null then
                                                                                                                                                                                                           select c.id into v_eff from public.centers c
                                                                                                                                                                                                                      where c.lat is not null and c.lng is not null
                                                                                                                                                                                                                                 order by (2 * 6371 * asin(sqrt(
                                                                                                                                                                                                                                                power(sin(radians((c.lat - v_loc.lat) / 2)), 2)
                                                                                                                                                                                                                                                               + cos(radians(v_loc.lat)) * cos(radians(c.lat))
                                                                                                                                                                                                                                                                              * power(sin(radians((c.lng - v_loc.lng) / 2)), 2))))
                                                                                                                                                                                                                                                                                         limit 1;
                                                                                                                                                                                                                                                                                                 end if;
                                                                                                                                                                                                                                                                                                         v_eff := coalesce(v_eff, v_loc.ref_centre_id);
                                                                                                                                                                                                                                                                                                                 if v_eff is null or v_eff = p_from_center or v_eff = p_to_center
                                                                                                                                                                                                                                                                                                                            or v_eff = any (v_seen) then
                                                                                                                                                                                                                                                                                                                                      raise exception 'bad stops';
                                                                                                                                                                                                                                                                                                                                              end if;
                                                                                                                                                                                                                                                                                                                                                      v_seen := v_seen || v_eff;
                                                                                                                                                                                                                                                                                                                                                              v_centers := v_centers || v_eff;
                                                                                                                                                                                                                                                                                                                                                                      v_locids := v_locids || v_loc.id;
                                                                                                                                                                                                                                                                                                                                                                              v_locnames := v_locnames || v_loc.name;
                                                                                                                                                                                                                                                                                                                                                                                    else
                                                                                                                                                                                                                                                                                                                                                                                            raise exception 'bad stops';
                                                                                                                                                                                                                                                                                                                                                                                                  end if;
                                                                                                                                                                                                                                                                                                                                                                                                      end loop;
                                                                                                                                                                                                                                                                                                                                                                                                        end if;
                                                                                                                                                                                                                                                                                                                                                                                                          if p_client_key is not null then
                                                                                                                                                                                                                                                                                                                                                                                                              select id, app_id into v_trip_id, v_app_id from public.trips where client_key = p_client_key;
                                                                                                                                                                                                                                                                                                                                                                                                                  if found then return jsonb_build_object('trip_app_id', v_app_id, 'trip_id', v_trip_id, 'duplicate', true); end if;
                                                                                                                                                                                                                                                                                                                                                                                                                    end if;
                                                                                                                                                                                                                                                                                                                                                                                                                      if exists (select 1 from public.trips t
                                                                                                                                                                                                                                                                                                                                                                                                                                    where t.driver_id = v_uid and t.status in ('open', 'full')
                                                                                                                                                                                                                                                                                                                                                                                                                                                    and abs(extract(epoch from (t.trip_at - public.to_trip_tz(p_trip_at)))) < 3600)
                                                                                                                                                                                                                                                                                                                                                                                                                                                         or exists (select 1 from public.bookings b2
                                                                                                                                                                                                                                                                                                                                                                                                                                                                       where b2.driver_id = v_uid and b2.trip_id is null
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       and b2.status in ('accepted', 'assigned', 'boarded')
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       and abs(extract(epoch from (b2.trip_at - public.to_trip_tz(p_trip_at)))) < 3600)
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         then raise exception 'conflicting trip'; end if;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           v_app_id := gen_random_uuid()::text;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             insert into public.trips (driver_id, from_center, to_center, trip_at, seats_total, seats_taken, status, accepts_parcels, vehicle_capacity, app_id, client_key)
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               values (v_uid, p_from_center, p_to_center, public.to_trip_tz(p_trip_at), p_seats, 0, 'open', coalesce(p_accepts_parcels, true), v_cap, v_app_id, p_client_key)
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 returning id into v_trip_id;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   for v_i in 1 .. coalesce(array_length(v_centers, 1), 0) loop
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       insert into public.trip_stops (trip_id, seq, center_id, locality_id, locality_name)
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           values (v_trip_id, v_i, v_centers[v_i], v_locids[v_i], v_locnames[v_i]);
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             end loop;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               perform public.log_audit(v_app, 'نشر رحلة جديدة', 'trip', v_app_id,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   jsonb_build_object('from', p_from_center, 'to', p_to_center, 'seats', p_seats, 'stops', coalesce(p_stops, '[]'::jsonb)));
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     return jsonb_build_object('trip_app_id', v_app_id, 'trip_id', v_trip_id, 'duplicate', false);
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     end;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     $_$;


--
-- Name: rate_booking(text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.rate_booking(p_booking text, p_stars integer) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_b record; v_old numeric; v_cnt int; v_new numeric;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  if p_stars is null or p_stars < 1 or p_stars > 5 then raise exception 'stars out of range'; end if;
  select * into v_b from public.bookings where app_id = p_booking for update;
  if not found then raise exception 'no booking'; end if;
  if v_b.passenger_id <> v_uid then raise exception 'not your booking'; end if;
  if v_b.status <> 'completed' then raise exception 'not completed'; end if;
  if v_b.rating is not null then raise exception 'already rated'; end if;
  if v_b.driver_id is null then raise exception 'no driver'; end if;
  update public.bookings set rating = p_stars where id = v_b.id;
  select rating, rating_count into v_old, v_cnt from public.driver_profiles where user_id = v_b.driver_id for update;
  v_cnt := coalesce(v_cnt, 0) + 1;
  v_new := round(((coalesce(v_old, 0) * (v_cnt - 1)) + p_stars)::numeric / v_cnt, 2);
  update public.driver_profiles set rating = v_new, rating_count = v_cnt where user_id = v_b.driver_id;
  perform public.log_audit(v_app, 'تقييم سائق', 'booking', p_booking,
    jsonb_build_object('stars', p_stars));
  return jsonb_build_object('booking_app_id', p_booking, 'rating', p_stars,
    'driver_rating', v_new, 'driver_rating_count', v_cnt);
end;
$$;


--
-- Name: reissue_parcel_codes(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.reissue_parcel_codes(p_parcel text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_app text := public.caller_app_id();
  v_p record; v_pick text; v_del text;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  select * into v_p from public.parcels where app_id = p_parcel for update;
  if not found then raise exception 'no parcel'; end if;
  if v_p.status not in ('pending', 'assigned', 'picked_up', 'in_transit') then raise exception 'parcel closed'; end if;
  loop
    v_pick := lpad(floor(random() * 9000 + 1000)::int::text, 4, '0');
    v_del := lpad(floor(random() * 9000 + 1000)::int::text, 4, '0');
    exit when v_pick <> v_del;
  end loop;
  update public.parcel_codes set pickup_code = v_pick, delivery_code = v_del,
    pickup_attempts = 0, delivery_attempts = 0 where parcel_id = v_p.id;
  perform public.log_audit(v_app, 'إعادة إصدار رموز أمانة', 'parcel', p_parcel, '{}'::jsonb);
  return jsonb_build_object('parcel_app_id', p_parcel, 'pickup_code', v_pick, 'delivery_code', v_del);
end;
$$;


--
-- Name: reject_booking(text, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.reject_booking(p_booking text, p_no_driver boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_b record; v_status text; v_tried uuid[]; v_remaining boolean;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  if not public.driver_can_work(v_uid) then raise exception 'driver not eligible'; end if;
  select * into v_b from public.bookings where app_id = p_booking for update;
  if not found then raise exception 'no booking'; end if;
  if v_b.status not in ('pending_dispatch', 'assigned') then raise exception 'not open'; end if;
  if v_b.status = 'assigned' and v_b.driver_id <> v_uid then raise exception 'not yours'; end if;
  v_tried := case when v_uid = any (v_b.tried_driver_ids) then v_b.tried_driver_ids
                  else array_append(v_b.tried_driver_ids, v_uid) end;
  v_remaining := exists (
    select 1 from public.driver_profiles dp
    where dp.accepting is true
      and dp.user_id <> v_uid
      and dp.user_id <> v_b.passenger_id
      and dp.user_id <> all (v_tried)
      and public.driver_can_work(dp.user_id)
  );
  v_status := case when v_remaining then 'pending_dispatch' else 'no_driver' end;
  update public.bookings set
    tried_driver_ids = v_tried,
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


--
-- Name: reject_dues(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.reject_dues(p_payment text, p_reason text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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


--
-- Name: reject_parcel_suspicious(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.reject_parcel_suspicious(p_parcel text, p_reason text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_p record; v_r text; v_name text;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  v_r := btrim(coalesce(p_reason, ''));
  if v_r = '' then raise exception 'reason required'; end if;
  if length(v_r) > 500 then raise exception 'reason too long'; end if;
  select * into v_p from public.parcels where app_id = p_parcel for update;
  if not found then raise exception 'no parcel'; end if;
  if v_p.status = 'rejected_suspicious' then
    return jsonb_build_object('parcel_app_id', p_parcel, 'status', 'rejected_suspicious', 'duplicate', true);
  end if;
  if not public.is_admin() then
    if v_p.driver_id <> v_uid or v_p.status not in ('pending', 'assigned') then raise exception 'not yours or too late'; end if;
  end if;
  select name into v_name from public.users where id = v_uid;
  update public.parcels set status = 'rejected_suspicious', reject_reason = v_r,
    rejected_by = coalesce(v_name, v_app), rejected_at = now() where id = v_p.id;
  insert into public.notifications (user_id, text)
  values (v_p.sender_id, 'تم رفض أمانتك كأمانة مشبوهة: ' || v_r);
  perform public.log_audit(v_app, 'رفض أمانة مشبوهة', 'parcel', p_parcel,
    jsonb_build_object('reason', v_r));
  return jsonb_build_object('parcel_app_id', p_parcel, 'status', 'rejected_suspicious');
end;
$$;


--
-- Name: request_booking(text, text, text, text, text, text, text, integer, text, text, boolean, text, numeric, numeric, numeric, numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.request_booking(p_from text, p_to text, p_pz text, p_dz text, p_pk text, p_dk text, p_addr text, p_seats integer, p_pay text, p_dt text, p_now boolean, p_key text, p_plat numeric DEFAULT NULL::numeric, p_plng numeric DEFAULT NULL::numeric, p_dlat numeric DEFAULT NULL::numeric, p_dlng numeric DEFAULT NULL::numeric) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_bid uuid; v_aid text; v_price jsonb; v_quote boolean; v_pm text; v_st text; v_seat_cap int;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  if p_from = p_to then raise exception 'bad route'; end if;
  select max_passenger_seats into v_seat_cap from public.settings where id = 1;
  v_seat_cap := coalesce(v_seat_cap, 4);
  if p_seats is null or p_seats < 1 or p_seats > v_seat_cap then raise exception 'bad seats'; end if;
  v_pm := coalesce(p_pay, 'cash');
  if v_pm not in ('cash', 'cliq') then raise exception 'bad pay'; end if;
  if (p_plat is null) <> (p_plng is null) or (p_dlat is null) <> (p_dlng is null) then raise exception 'bad coords'; end if;
  if p_plat is not null and (p_plat < 29.0 or p_plat > 33.6 or p_plng < 34.9 or p_plng > 39.4) then raise exception 'bad coords'; end if;
  if p_dlat is not null and (p_dlat < 29.0 or p_dlat > 33.6 or p_dlng < 34.9 or p_dlng > 39.4) then raise exception 'bad coords'; end if;
  if p_key is not null then
    select id, app_id into v_bid, v_aid from public.bookings where client_key = p_key;
    if found then return jsonb_build_object('booking_app_id', v_aid, 'booking_id', v_bid, 'duplicate', true); end if;
  end if;
  v_price := public.barq_price_trip(p_from, p_to, p_seats, p_pz, public.barq_locality_km(p_pk), p_dz, public.barq_locality_km(p_dk));
  v_quote := (v_price->>'requiresQuote')::boolean;
  v_st := case when v_quote then 'pending_quote' else 'pending_dispatch' end;
  v_aid := gen_random_uuid()::text;
  insert into public.bookings (passenger_id, from_center, to_center, pickup_zone_id, dropoff_zone_id,
    pickup_path, delivery_path, pickup_address, trip_at, seats, status, payment_method,
    payment_status, price_snapshot, requires_quote, immediate, app_id, client_key)
  values (v_uid, p_from, p_to, p_pz, p_dz,
    case when p_pk is null and p_plat is null then null
         else (case when p_pk is null then '{}'::jsonb else jsonb_build_object('key', p_pk) end)
              || (case when p_plat is null then '{}'::jsonb else jsonb_build_object('lat', p_plat, 'lng', p_plng) end) end,
    case when p_dk is null and p_dlat is null then null
         else (case when p_dk is null then '{}'::jsonb else jsonb_build_object('key', p_dk) end)
              || (case when p_dlat is null then '{}'::jsonb else jsonb_build_object('lat', p_dlat, 'lng', p_dlng) end) end,
    p_addr, public.to_trip_tz(p_dt), p_seats, v_st, v_pm,
    case when v_quote then null when v_pm = 'cliq' then 'pending_driver_confirmation' else null end,
    case when v_quote then null else v_price end, v_quote, coalesce(p_now, false), v_aid, p_key)
  returning id into v_bid;
  if not v_quote and v_pm = 'cliq' then
    perform public.insert_payment_row('booking', v_aid, v_uid, null, (v_price->>'total')::numeric,
      'cliq', 'pending_driver_confirmation', 'passenger_to_driver');
  end if;
  insert into public.notifications (user_id, text)
  values (v_uid, case when v_quote
    then '🚗 تم استلام طلبك (' ||
      coalesce((select name from public.centers where id = p_from), p_from) || ' ← ' ||
      coalesce((select name from public.centers where id = p_to), p_to) ||
      ') — بانتظار تسعيرة معتمدة من الإدارة قبل بثّه للسائقين.'
    else '🚗 تم استلام طلبك (' ||
      coalesce((select name from public.centers where id = p_from), p_from) || ' ← ' ||
      coalesce((select name from public.centers where id = p_to), p_to) ||
      ') — يُبثّ الآن للسائقين، وسنعلمك فور قبول أحدهم.' end);
  perform public.log_audit(v_app, 'حجز جديد', 'booking', v_aid, '{}'::jsonb);
  return jsonb_build_object('booking_app_id', v_aid, 'booking_id', v_bid, 'duplicate', false, 'status', v_st);
end;
$$;


--
-- Name: resolve_complaint(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.resolve_complaint(p_complaint text, p_note text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_c record;
begin
  if not public.is_admin() and not public.is_staff() then raise exception 'admin or staff only'; end if;
  select * into v_c from public.complaints where app_id = p_complaint for update;
  if not found then raise exception 'no complaint'; end if;
  if v_c.status <> 'open' then raise exception 'not open'; end if;
  update public.complaints set status = 'resolved', resolved_by = v_uid, resolved_at = now(),
    resolution_note = nullif(btrim(coalesce(p_note, '')), '') where id = v_c.id;
  insert into public.notifications (user_id, text)
  values (v_c.user_id, 'تم حل شكواك — شكراً لتواصلك مع برق.');
  perform public.log_audit(v_app, 'حل شكوى', 'complaint', p_complaint,
    jsonb_build_object('note', coalesce(p_note, '')));
  return jsonb_build_object('complaint_app_id', p_complaint, 'status', 'resolved');
end;
$$;


--
-- Name: run_booking_reminders(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.run_booking_reminders() RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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


--
-- Name: run_phase1_maintenance(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.run_phase1_maintenance() RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_app text := public.caller_app_id();
  v_sub_alerts int := 0;
  v_doc_alerts int := 0;
  v_price numeric;
  r record;
  a record;
begin
  if v_app is null then raise exception 'no profile'; end if;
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
      ' — جدّده قبل الانتهاء حتى لا تتوقف عن استقبال الحجوزات ونشر الرحلات: حوّل ' ||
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
    values (r.driver_id, '📄 تنبيه وثائق: وثيقتك (' ||
      case r.kind when 'driver_license' then 'رخصة القيادة'
                  when 'vehicle_license' then 'ترخيص المركبة'
                  when 'national_id' then 'الهوية الوطنية'
                  else 'وثيقة' end ||
      ') تنتهي بتاريخ ' || r.expiry_date::text || ' — جدّدها وحدّث بياناتها قبل الانتهاء حتى لا يتوقف عملك.');
    for a in select id from public.users where role = 'admin' loop
      insert into public.notifications (user_id, text)
      values (a.id, '📄 تنبيه وثائق سائق: وثيقة (' ||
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
$$;


--
-- Name: run_waitlist_notifications(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.run_waitlist_notifications() RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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
                                                                                                                                                                                                        for w in
                                                                                                                                                                                                              select * from public.trip_waitlist
                                                                                                                                                                                                                    where trip_id = t.id and status = 'waiting'
                                                                                                                                                                                                                          order by created_at, id
                                                                                                                                                                                                                                for update
                                                                                                                                                                                                                                    loop
                                                                                                                                                                                                                                          if w.seats > v_budget then exit; end if;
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


--
-- Name: set_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
  new.updated_at = now();
  return new;
end;
$$;


--
-- Name: submit_complaint(text, text, boolean, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.submit_complaint(p_text text, p_category text, p_urgent boolean, p_ref_type text, p_ref_id text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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


--
-- Name: submit_parcel(text, text, text, text, text, text, text, numeric, text, text, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.submit_parcel(p_from text, p_to text, p_pz text, p_dz text, p_pk text, p_dk text, p_size text, p_weight numeric, p_desc text, p_cat text, p_rname text, p_rphone text, p_key text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_pid uuid; v_aid text; v_price jsonb; v_pick text; v_del text;
  v_terms jsonb; v_term text;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  if p_from is null or p_to is null or p_from = p_to then raise exception 'bad route'; end if;
  if coalesce(p_size, 'small') not in ('small', 'medium', 'large') then raise exception 'bad size'; end if;
  if p_desc is null or btrim(p_desc) = '' then raise exception 'description required'; end if;
  select s.prohibited_terms into v_terms from public.settings s where s.id = 1;
  if v_terms is not null and jsonb_typeof(v_terms) = 'array' then
    for v_term in select jsonb_array_elements_text(v_terms) loop
      if v_term <> '' and position(v_term in p_desc) > 0 then
        raise exception 'prohibited item: %', v_term;
      end if;
    end loop;
  end if;
  if p_rname is null or btrim(p_rname) = '' or p_rphone is null or btrim(p_rphone) = '' then raise exception 'recipient required'; end if;
  if p_weight is not null and p_weight <= 0 then raise exception 'bad weight'; end if;
  if p_key is not null then
    select id, app_id into v_pid, v_aid from public.parcels where client_key = p_key;
    if found then
      return jsonb_build_object('parcel_app_id', v_aid, 'parcel_id', v_pid, 'duplicate', true);
    end if;
  end if;
  v_price := public.barq_price_parcel(p_from, p_to, p_size, p_weight);
  loop
    v_pick := lpad(floor(random() * 9000 + 1000)::int::text, 4, '0');
    v_del := lpad(floor(random() * 9000 + 1000)::int::text, 4, '0');
    exit when v_pick <> v_del;
  end loop;
  insert into public.parcels (sender_id, from_center, to_center, pickup_zone_id, delivery_zone_id,
    pickup_path, delivery_path, size, weight_kg, description, category,
    recipient_name, recipient_phone, status, price_snapshot, app_id, client_key, sender_name)
  values (v_uid, p_from, p_to, p_pz, p_dz,
    case when p_pk is null then null else jsonb_build_object('key', p_pk) end,
    case when p_dk is null then null else jsonb_build_object('key', p_dk) end,
    coalesce(p_size, 'small'), p_weight, p_desc, p_cat, p_rname, p_rphone,
    'pending', v_price, gen_random_uuid()::text, p_key,
    (select name from public.users where id = v_uid))
  returning id, app_id into v_pid, v_aid;
  insert into public.parcel_codes (parcel_id, pickup_code, delivery_code) values (v_pid, v_pick, v_del);
  perform public.log_audit(v_app, 'إرسال أمانة', 'parcel', v_aid, '{}'::jsonb);
  return jsonb_build_object('parcel_app_id', v_aid, 'parcel_id', v_pid, 'duplicate', false,
    'total', (v_price->>'total')::numeric, 'pickup_code', v_pick, 'delivery_code', v_del);
end;
$$;


--
-- Name: sweep_booking_states(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.sweep_booking_states() RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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


--
-- Name: to_trip_tz(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.to_trip_tz(p_text text) RETURNS timestamp with time zone
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $$
  select case when p_text is null or p_text = '' then null
    when p_text like '%Z' or p_text like '%+%' then p_text::timestamptz
    else (p_text::timestamp at time zone 'Asia/Amman') end;
$$;


--
-- Name: trip_points(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.trip_points(p_trip_id uuid) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select case when t.id is null then null else
    jsonb_build_array(t.from_center)
    || coalesce((select jsonb_agg(ts.center_id order by ts.seq)
                   from public.trip_stops ts where ts.trip_id = t.id), '[]'::jsonb)
    || jsonb_build_array(t.to_center)
  end
  from public.trips t where t.id = p_trip_id;
$$;


--
-- Name: trip_refresh_taken(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.trip_refresh_taken(p_trip_id uuid) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_total int;
  v_status text;
  v_legs int;
  v_leg int;
  v_occ int;
  v_peak int := 0;
begin
  select seats_total, status into v_total, v_status from public.trips where id = p_trip_id;
  if not found then return 0; end if;
  v_legs := (select count(*) from public.trip_stops where trip_id = p_trip_id) + 1;
  for v_leg in 0 .. v_legs - 1 loop
    select
      (select count(*) from public.booking_seats bs
         join public.bookings b on b.id = bs.booking_id
        where b.trip_id = p_trip_id
          and b.status in ('awaiting_driver', 'accepted', 'assigned', 'boarded')
          and coalesce(b.board_idx, 0) <= v_leg
          and coalesce(b.alight_idx, v_legs) > v_leg)
      +
      (select coalesce(sum(b2.seats), 0) from public.bookings b2
        where b2.trip_id = p_trip_id
          and b2.status in ('awaiting_driver', 'accepted', 'assigned', 'boarded')
          and coalesce(b2.board_idx, 0) <= v_leg
          and coalesce(b2.alight_idx, v_legs) > v_leg
          and not exists (select 1 from public.booking_seats bs2 where bs2.booking_id = b2.id))
      into v_occ;
    v_peak := greatest(v_peak, v_occ);
  end loop;
  update public.trips set seats_taken = v_peak,
    status = case when v_status in ('open', 'full')
                  then case when v_peak >= v_total then 'full' else 'open' end
                  else v_status end
   where id = p_trip_id;
  return v_peak;
end;
$$;


--
-- Name: users_protect_privileged_columns(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.users_protect_privileged_columns() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if auth.uid() is null then return new; end if;
  if public.is_admin() then return new; end if;
  if new.role is distinct from old.role
     or new.status is distinct from old.status
     or new.points_balance is distinct from old.points_balance
     or new.app_user_id is distinct from old.app_user_id
     or new.email is distinct from old.email
     or new.password_hash is distinct from old.password_hash
     or new.suspended_at is distinct from old.suspended_at
     or new.suspended_reason is distinct from old.suspended_reason
     or new.warnings is distinct from old.warnings then
    raise exception 'privileged user columns are admin-only';
  end if;
  return new;
end;
$$;


--
-- Name: vehicles_seat_cap_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.vehicles_seat_cap_guard() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
declare
  v_cap int;
begin
  select max_passenger_seats into v_cap from public.settings where id = 1;
  if v_cap is not null and new.capacity is not null and new.capacity > v_cap then
    raise exception 'vehicle capacity % exceeds the platform maximum passenger seats (%)', new.capacity, v_cap;
  end if;
  return new;
end;
$$;


--
-- Name: app_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.app_state (
    id integer DEFAULT 1 NOT NULL,
    state jsonb,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT app_state_id_check CHECK ((id = 1))
);


--
-- Name: app_state_history; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.app_state_history (
    id bigint NOT NULL,
    state jsonb,
    rev integer,
    updated_at timestamp with time zone,
    archived_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: app_state_history_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.app_state_history_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: app_state_history_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.app_state_history_id_seq OWNED BY public.app_state_history.id;


--
-- Name: assistant_usage; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.assistant_usage (
    user_id uuid NOT NULL,
    day date NOT NULL,
    count integer DEFAULT 0 NOT NULL
);


--
-- Name: audit_log_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.audit_log ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.audit_log_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: booking_seats; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.booking_seats (
    booking_id uuid NOT NULL,
    seat_no integer NOT NULL,
    CONSTRAINT booking_seats_seat_no_check CHECK ((seat_no >= 1))
);


--
-- Name: TABLE booking_seats; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.booking_seats IS 'Stage 13: the numbered seats a booking holds (its span is bookings.board_idx/alight_idx on its trip''s point list). Writes only via the booking RPCs (SECURITY DEFINER); reads: the booking''s parties + admin, mirroring bookings.';


--
-- Name: bookings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bookings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    passenger_id uuid NOT NULL,
    driver_id uuid,
    trip_id uuid,
    from_center text NOT NULL,
    to_center text NOT NULL,
    pickup_zone_id text,
    dropoff_zone_id text,
    pickup_type text DEFAULT 'center'::text NOT NULL,
    pickup_address text,
    pickup_location public.geography(Point,4326),
    trip_at timestamp with time zone NOT NULL,
    seats integer NOT NULL,
    status text DEFAULT 'pending_dispatch'::text NOT NULL,
    payment_method text DEFAULT 'cash'::text NOT NULL,
    payment_status text,
    price_snapshot jsonb,
    tried_driver_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    dispatch_score integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    app_id text,
    client_key text,
    passenger_name text,
    passenger_phone text,
    driver_name text,
    rating integer,
    immediate boolean DEFAULT false NOT NULL,
    pickup_path jsonb,
    delivery_path jsonb,
    pickup_locality text,
    delivery_locality text,
    payment_passenger_marked_at timestamp with time zone,
    payment_driver_confirmed_at timestamp with time zone,
    requires_quote boolean DEFAULT false NOT NULL,
    reminded_day_trip_at timestamp with time zone,
    reminded_hour_trip_at timestamp with time zone,
    is_private boolean DEFAULT false NOT NULL,
    board_idx integer,
    alight_idx integer,
    CONSTRAINT bookings_payment_method_check CHECK ((payment_method = ANY (ARRAY['cash'::text, 'cliq'::text]))),
    CONSTRAINT bookings_pickup_type_check CHECK ((pickup_type = ANY (ARRAY['center'::text, 'door'::text]))),
    CONSTRAINT bookings_seats_check CHECK (((seats >= 1) AND (seats <= 4))),
    CONSTRAINT bookings_status_check CHECK ((status = ANY (ARRAY['pending_quote'::text, 'pending_dispatch'::text, 'assigned'::text, 'accepted'::text, 'completed'::text, 'cancelled'::text, 'no_driver'::text, 'awaiting_driver'::text, 'no_show'::text, 'expired'::text, 'boarded'::text])))
);


--
-- Name: profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.profiles (
    id uuid NOT NULL,
    email text NOT NULL,
    phone text,
    role text DEFAULT 'passenger'::text NOT NULL,
    app_user_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT profiles_role_check CHECK ((role = ANY (ARRAY['admin'::text, 'staff'::text, 'driver'::text, 'passenger'::text])))
);


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    email text NOT NULL,
    phone text NOT NULL,
    password_hash text,
    role text DEFAULT 'passenger'::text NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    app_user_id text,
    dob date,
    gender text,
    photo_path text,
    points_balance integer DEFAULT 0 NOT NULL,
    favorites jsonb DEFAULT '[]'::jsonb NOT NULL,
    warnings jsonb DEFAULT '[]'::jsonb NOT NULL,
    suspended_at timestamp with time zone,
    suspended_reason text,
    onboarded_at timestamp with time zone,
    CONSTRAINT users_gender_check CHECK ((gender = ANY (ARRAY[''::text, 'ذكر'::text, 'أنثى'::text]))),
    CONSTRAINT users_points_balance_check CHECK ((points_balance >= 0)),
    CONSTRAINT users_role_check CHECK ((role = ANY (ARRAY['passenger'::text, 'driver'::text, 'admin'::text, 'staff'::text]))),
    CONSTRAINT users_status_check CHECK ((status = ANY (ARRAY['active'::text, 'suspended'::text, 'disabled'::text])))
);


--
-- Name: bookings_pool; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.bookings_pool AS
 SELECT id,
    app_id,
    client_key,
    passenger_id,
    driver_id,
    trip_id,
    from_center,
    to_center,
    pickup_zone_id,
    dropoff_zone_id,
    pickup_path,
    delivery_path,
    pickup_locality,
    delivery_locality,
    pickup_address,
    pickup_type,
    trip_at,
    seats,
    status,
    payment_method,
    payment_status,
    price_snapshot,
    tried_driver_ids,
    driver_name,
    rating,
    immediate,
    requires_quote,
    payment_passenger_marked_at,
    payment_driver_confirmed_at
   FROM public.bookings b
  WHERE (((driver_id IS NULL) AND (status = 'pending_dispatch'::text) AND public.is_driver()) OR ((status = 'awaiting_driver'::text) AND (driver_id = ( SELECT u.id
           FROM (public.profiles p
             JOIN public.users u ON ((u.app_user_id = p.app_user_id)))
          WHERE (p.id = auth.uid())))));


--
-- Name: VIEW bookings_pool; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON VIEW public.bookings_pool IS 'Stage 9 (PRD §5.6, owner ruling 2026-12-06 #3): the driver pre-acceptance read for bookings — the open pending_dispatch pool plus the caller''s own awaiting_driver rows. passenger_name/passenger_phone are NOT columns of this view; contact data reaches a driver only after acceptance, via the bookings table row he is a party to.';


--
-- Name: centers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.centers (
    id text NOT NULL,
    name text NOT NULL,
    active boolean DEFAULT true NOT NULL,
    location public.geography(Point,4326),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    lat numeric,
    lng numeric
);


--
-- Name: COLUMN centers.lat; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.centers.lat IS 'Stage 14: the centre''s latitude (seeded from the client CENTER_COORDS constants; admin-editable). The bundled client constants remain the offline fallback.';


--
-- Name: COLUMN centers.lng; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.centers.lng IS 'Stage 14: the centre''s longitude (seeded from the client CENTER_COORDS constants; admin-editable).';


--
-- Name: commissions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.commissions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    kind text NOT NULL,
    booking_id uuid,
    parcel_id uuid,
    driver_id uuid NOT NULL,
    amount numeric(10,2) DEFAULT 0.50 NOT NULL,
    status text DEFAULT 'owed'::text NOT NULL,
    collection text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    app_id text,
    ref_code text,
    driver_name text,
    CONSTRAINT commissions_check CHECK ((((kind = 'passenger'::text) AND (booking_id IS NOT NULL) AND (parcel_id IS NULL)) OR ((kind = 'parcel'::text) AND (parcel_id IS NOT NULL) AND (booking_id IS NULL)))),
    CONSTRAINT commissions_kind_check CHECK ((kind = ANY (ARRAY['passenger'::text, 'parcel'::text]))),
    CONSTRAINT commissions_status_check CHECK ((status = ANY (ARRAY['owed'::text, 'settled'::text])))
);


--
-- Name: documents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.documents (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    driver_id uuid NOT NULL,
    kind text NOT NULL,
    number text,
    expiry_date date,
    file_ref text,
    status text DEFAULT 'pending'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    last_alerted_expiry_date date,
    CONSTRAINT documents_kind_check CHECK ((kind = ANY (ARRAY['national_id'::text, 'driver_license'::text, 'vehicle_license'::text, 'other'::text]))),
    CONSTRAINT documents_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text])))
);


--
-- Name: driver_profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.driver_profiles (
    user_id uuid NOT NULL,
    verification text DEFAULT 'none'::text NOT NULL,
    base_center_id text,
    vehicle_id uuid,
    zones_served text[] DEFAULT '{}'::text[] NOT NULL,
    accepting boolean DEFAULT false NOT NULL,
    rating numeric(3,2),
    cliq_alias text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    photo_path text,
    accepts_parcels boolean DEFAULT true NOT NULL,
    max_parcel_size text DEFAULT 'large'::text NOT NULL,
    max_parcel_weight_kg numeric,
    localities_served text[] DEFAULT '{}'::text[] NOT NULL,
    rating_count integer DEFAULT 0 NOT NULL,
    completion_note text,
    commission_exempt_until date,
    CONSTRAINT driver_profiles_max_parcel_size_check CHECK ((max_parcel_size = ANY (ARRAY['small'::text, 'medium'::text, 'large'::text]))),
    CONSTRAINT driver_profiles_rating_count_check CHECK ((rating_count >= 0)),
    CONSTRAINT driver_profiles_verification_check CHECK ((verification = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text, 'none'::text, 'needs_completion'::text])))
);


--
-- Name: expenses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.expenses (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    app_id text NOT NULL,
    amount numeric NOT NULL,
    category text NOT NULL,
    note text,
    spent_on date DEFAULT CURRENT_DATE NOT NULL,
    recorded_by text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT expenses_amount_check CHECK ((amount > (0)::numeric))
);


--
-- Name: geo_areas; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.geo_areas (
    id integer NOT NULL,
    liwa_id integer NOT NULL,
    name text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: geo_areas_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.geo_areas_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: geo_areas_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.geo_areas_id_seq OWNED BY public.geo_areas.id;


--
-- Name: geo_govs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.geo_govs (
    id smallint NOT NULL,
    name text NOT NULL,
    center_id text NOT NULL,
    center_name text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: geo_govs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.geo_govs_id_seq
    AS smallint
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: geo_govs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.geo_govs_id_seq OWNED BY public.geo_govs.id;


--
-- Name: geo_liwas; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.geo_liwas (
    id integer NOT NULL,
    gov_id smallint NOT NULL,
    name text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: geo_liwas_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.geo_liwas_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: geo_liwas_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.geo_liwas_id_seq OWNED BY public.geo_liwas.id;


--
-- Name: geo_localities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.geo_localities (
    id integer NOT NULL,
    area_id integer NOT NULL,
    name text NOT NULL,
    distance_km numeric(6,1) NOT NULL,
    distance_estimated boolean DEFAULT true NOT NULL,
    seed_km numeric(6,1) NOT NULL,
    ref_centre_id text NOT NULL,
    ref_centre_name text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    lat numeric,
    lng numeric,
    coords_source text,
    coords_at timestamp with time zone,
    CONSTRAINT geo_localities_coords_source_check CHECK (((coords_source IS NULL) OR (coords_source = ANY (ARRAY['nominatim'::text, 'manual'::text]))))
);


--
-- Name: COLUMN geo_localities.lat; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.geo_localities.lat IS 'Stage 14: the locality''s admin-confirmed latitude (NULL = not yet located; classification degrades to the centre level). Written only by admin_set_locality_coords.';


--
-- Name: COLUMN geo_localities.lng; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.geo_localities.lng IS 'Stage 14: the locality''s admin-confirmed longitude (NULL = not yet located). Written only by admin_set_locality_coords.';


--
-- Name: COLUMN geo_localities.coords_source; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.geo_localities.coords_source IS 'Stage 14: how the confirmed point was proposed — nominatim | manual. NULL while unlocated; non-NULL is the plan §3.2 «موثّق» flag.';


--
-- Name: geo_localities_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.geo_localities_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: geo_localities_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.geo_localities_id_seq OWNED BY public.geo_localities.id;


--
-- Name: notifications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notifications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    text text NOT NULL,
    read boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    app_id text DEFAULT (gen_random_uuid())::text
);


--
-- Name: parcel_codes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.parcel_codes (
    parcel_id uuid NOT NULL,
    delivery_code text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    pickup_code text,
    pickup_attempts integer DEFAULT 0 NOT NULL,
    delivery_attempts integer DEFAULT 0 NOT NULL,
    CONSTRAINT parcel_codes_delivery_attempts_check CHECK ((delivery_attempts >= 0)),
    CONSTRAINT parcel_codes_pickup_attempts_check CHECK ((pickup_attempts >= 0))
);


--
-- Name: parcels; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.parcels (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    sender_id uuid NOT NULL,
    driver_id uuid,
    from_center text NOT NULL,
    to_center text NOT NULL,
    pickup_zone_id text,
    delivery_zone_id text,
    size text NOT NULL,
    weight_kg numeric(6,2),
    description text NOT NULL,
    photo_ref text,
    recipient_name text NOT NULL,
    recipient_phone text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    pickup_proof jsonb,
    delivery_proof jsonb,
    price_snapshot jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    app_id text,
    client_key text,
    sender_name text,
    category text,
    photo_name text,
    reject_reason text,
    rejected_by text,
    rejected_at timestamp with time zone,
    pickup_path jsonb,
    delivery_path jsonb,
    pickup_locality text,
    delivery_locality text,
    CONSTRAINT parcels_size_check CHECK ((size = ANY (ARRAY['small'::text, 'medium'::text, 'large'::text]))),
    CONSTRAINT parcels_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'assigned'::text, 'picked_up'::text, 'in_transit'::text, 'delivered'::text, 'cancelled'::text, 'rejected_suspicious'::text])))
);


--
-- Name: parcels_pool; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.parcels_pool AS
 SELECT id,
    app_id,
    sender_id,
    driver_id,
    from_center,
    to_center,
    pickup_zone_id,
    delivery_zone_id,
    pickup_path,
    delivery_path,
    pickup_locality,
    delivery_locality,
    size,
    weight_kg,
    description,
    category,
    status,
    pickup_proof,
    delivery_proof,
    price_snapshot,
    sender_name,
    reject_reason,
    rejected_by,
    rejected_at,
    photo_name,
    client_key
   FROM public.parcels p
  WHERE ((driver_id IS NULL) AND (status = 'pending'::text) AND public.is_driver());


--
-- Name: VIEW parcels_pool; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON VIEW public.parcels_pool IS 'Stage 8 (audit L4): the driver pool read for unassigned pending parcels. Recipient name/phone are NOT columns of this view.';


--
-- Name: payments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.payments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    kind text NOT NULL,
    ref_id text NOT NULL,
    payer_id uuid,
    payee_id uuid,
    amount numeric(10,2) NOT NULL,
    method text NOT NULL,
    direction text DEFAULT 'passenger_to_driver'::text NOT NULL,
    status text NOT NULL,
    provider_ref text,
    confirmed_at timestamp with time zone,
    confirmed_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    app_id text,
    client_key text,
    ref_code text,
    rejected_at timestamp with time zone,
    rejected_by uuid,
    CONSTRAINT payments_amount_check CHECK ((amount >= (0)::numeric)),
    CONSTRAINT payments_direction_check CHECK ((direction = ANY (ARRAY['passenger_to_driver'::text, 'driver_to_platform'::text]))),
    CONSTRAINT payments_kind_check CHECK ((kind = ANY (ARRAY['booking'::text, 'parcel'::text, 'subscription'::text, 'dues'::text]))),
    CONSTRAINT payments_method_check CHECK ((method = ANY (ARRAY['cash'::text, 'cliq'::text, 'admin_grant'::text]))),
    CONSTRAINT payments_status_check CHECK ((status = ANY (ARRAY['paid_to_driver'::text, 'received'::text, 'pending_driver_confirmation'::text, 'pending_admin_confirmation'::text, 'confirmed'::text, 'rejected'::text, 'granted'::text])))
);


--
-- Name: points_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.points_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    delta integer NOT NULL,
    reason text NOT NULL,
    ref_type text NOT NULL,
    ref_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT points_log_delta_check CHECK ((delta <> 0)),
    CONSTRAINT points_log_ref_type_check CHECK ((ref_type = ANY (ARRAY['welcome'::text, 'trip'::text])))
);


--
-- Name: TABLE points_log; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.points_log IS 'Loyalty ledger (Stage 3). Balance = users.points_balance, kept in sync by the app; the log is the audit trail. Server-side awarding (RPC) arrives in Stage 4 — until then the unique index is the duplicate guard.';


--
-- Name: settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.settings (
    id integer DEFAULT 1 NOT NULL,
    base_fare numeric(10,2) DEFAULT 5.00 NOT NULL,
    subzone_surcharge numeric(10,2) DEFAULT 1.00 NOT NULL,
    outside_surcharge numeric(10,2) DEFAULT 2.00 NOT NULL,
    geo_mode text DEFAULT 'per_pickup_only'::text NOT NULL,
    commission_per_passenger numeric(10,2) DEFAULT 0.50 NOT NULL,
    commission_per_parcel numeric(10,2) DEFAULT 0.50 NOT NULL,
    commission_collection text DEFAULT 'subscription_deduction'::text NOT NULL,
    subscription_price numeric(10,2) DEFAULT 10.00 NOT NULL,
    cliq_alias text DEFAULT 'ALQUMANI'::text NOT NULL,
    cliq_alias_alt text DEFAULT 'ALQUMANI1'::text NOT NULL,
    cliq_account_name text DEFAULT ''::text NOT NULL,
    parcel_size_factors jsonb DEFAULT '{"large": 2.25, "small": 1, "medium": 1.5}'::jsonb NOT NULL,
    distance_tiers jsonb DEFAULT '{"subMaxKm": 15, "baseMaxKm": 7, "outerMaxKm": 30, "subSurcharge": 1, "baseSurcharge": 0, "outerSurcharge": 2}'::jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    welcome_points integer DEFAULT 10 NOT NULL,
    points_per_trip integer DEFAULT 1 NOT NULL,
    viability_min_seats integer DEFAULT 2 NOT NULL,
    prohibited_terms jsonb DEFAULT '["أسلحة", "سلاح", "مخدرات", "متفجرات", "مواد قابلة للاشتعال", "قابلة للاشتعال", "ذخيرة", "كحول مهرب", "أعضاء بشرية"]'::jsonb NOT NULL,
    booking_mode text DEFAULT 'instant'::text NOT NULL,
    booking_expiry_grace_minutes integer DEFAULT 60 NOT NULL,
    acceptance_timeout_minutes integer DEFAULT 0 NOT NULL,
    max_passenger_seats integer DEFAULT 4 NOT NULL,
    faq_items jsonb DEFAULT '[]'::jsonb NOT NULL,
    onboarding_slides jsonb DEFAULT '[]'::jsonb NOT NULL,
    booking_close_minutes integer DEFAULT 30 NOT NULL,
    private_booking_price numeric DEFAULT 15 NOT NULL,
    classify_locality_radius_km numeric DEFAULT 5 NOT NULL,
    CONSTRAINT settings_acceptance_timeout_minutes_check CHECK ((acceptance_timeout_minutes >= 0)),
    CONSTRAINT settings_booking_close_minutes_check CHECK ((booking_close_minutes >= 0)),
    CONSTRAINT settings_booking_expiry_grace_minutes_check CHECK ((booking_expiry_grace_minutes >= 0)),
    CONSTRAINT settings_booking_mode_check CHECK ((booking_mode = ANY (ARRAY['instant'::text, 'driver_approval'::text]))),
    CONSTRAINT settings_classify_locality_radius_km_check CHECK ((classify_locality_radius_km >= (0)::numeric)),
    CONSTRAINT settings_commission_collection_check CHECK ((commission_collection = ANY (ARRAY['subscription_deduction'::text, 'cash_settlement'::text, 'per_trip'::text]))),
    CONSTRAINT settings_geo_mode_check CHECK ((geo_mode = ANY (ARRAY['per_pickup_only'::text, 'per_endpoint'::text, 'once_per_trip'::text]))),
    CONSTRAINT settings_id_check CHECK ((id = 1)),
    CONSTRAINT settings_max_passenger_seats_check CHECK ((max_passenger_seats >= 1)),
    CONSTRAINT settings_private_booking_price_check CHECK ((private_booking_price >= (0)::numeric))
);


--
-- Name: public_config; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.public_config WITH (security_invoker='false') AS
 SELECT id,
    base_fare,
    subzone_surcharge,
    outside_surcharge,
    geo_mode,
    commission_per_passenger,
    commission_per_parcel,
    commission_collection,
    subscription_price,
    welcome_points,
    points_per_trip,
    viability_min_seats,
    parcel_size_factors,
    distance_tiers,
    booking_mode,
    booking_expiry_grace_minutes,
    acceptance_timeout_minutes,
    max_passenger_seats,
    faq_items,
    onboarding_slides,
    booking_close_minutes,
    private_booking_price,
    classify_locality_radius_km,
    updated_at
   FROM public.settings;


--
-- Name: vehicles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.vehicles (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    owner_user_id uuid NOT NULL,
    make text NOT NULL,
    plate text NOT NULL,
    year integer,
    capacity integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT vehicles_capacity_check CHECK (((capacity >= 1) AND (capacity <= 7)))
);


--
-- Name: public_identity; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.public_identity WITH (security_invoker='false') AS
 SELECT u.app_user_id,
    u.name,
    u.role,
    u.status,
    u.photo_path,
    dp.verification AS driver_verification,
    dp.rating AS driver_rating,
    v.make AS vehicle_make,
    v.plate AS vehicle_plate
   FROM ((public.users u
     LEFT JOIN public.driver_profiles dp ON ((dp.user_id = u.id)))
     LEFT JOIN public.vehicles v ON ((v.id = dp.vehicle_id)));


--
-- Name: VIEW public_identity; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON VIEW public.public_identity IS 'Stage 3: the only cross-user identity read. Deliberately NO phone, email, date of birth, documents, subscription or CliQ alias — those stay behind the owner/admin RLS on their own tables.';


--
-- Name: trip_stops; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.trip_stops (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    seq integer NOT NULL,
    center_id text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    locality_id integer,
    locality_name text,
    CONSTRAINT trip_stops_seq_check CHECK ((seq >= 1))
);


--
-- Name: TABLE trip_stops; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.trip_stops IS 'Stage 13: a published trip''s ordered intermediate stops (centres only). Written only by publish_trip (SECURITY DEFINER); read by any authenticated user — route info is public, like the trips read.';


--
-- Name: COLUMN trip_stops.locality_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.trip_stops.locality_id IS 'Stage 14: set when this stop is a locality stop — the locality displayed to passengers. The row''s center_id is the locality''s effective (nearest) centre, snapshotted at publish time by publish_trip; all pricing/segment logic keys off center_id as before.';


--
-- Name: COLUMN trip_stops.locality_name; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.trip_stops.locality_name IS 'Stage 14: the locality''s name snapshot for display (published_trips.stop_labels). NULL for centre stops.';


--
-- Name: trips; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.trips (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    driver_id uuid NOT NULL,
    vehicle_id uuid,
    from_center text NOT NULL,
    to_center text NOT NULL,
    trip_at timestamp with time zone NOT NULL,
    seats_total integer NOT NULL,
    seats_taken integer DEFAULT 0 NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    app_id text,
    client_key text,
    vehicle_capacity integer,
    driver_name text,
    accepts_parcels boolean DEFAULT true NOT NULL,
    started_at timestamp with time zone,
    CONSTRAINT trips_check CHECK (((seats_taken >= 0) AND (seats_taken <= seats_total))),
    CONSTRAINT trips_check1 CHECK ((from_center <> to_center)),
    CONSTRAINT trips_seats_total_check CHECK (((seats_total >= 1) AND (seats_total <= 4))),
    CONSTRAINT trips_status_check CHECK ((status = ANY (ARRAY['open'::text, 'full'::text, 'done'::text, 'cancelled'::text])))
);


--
-- Name: published_trips; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.published_trips WITH (security_invoker='false') AS
 SELECT t.app_id AS trip_app_id,
    t.from_center,
    t.to_center,
    t.trip_at,
    t.seats_total,
    t.seats_taken,
    t.accepts_parcels,
    t.status,
    u.name AS driver_name,
    dp.rating AS driver_rating,
    v.make AS vehicle_make,
    v.plate AS vehicle_plate,
    v.year AS vehicle_year,
    ( SELECT COALESCE(jsonb_agg(ts.center_id ORDER BY ts.seq), '[]'::jsonb) AS "coalesce"
           FROM public.trip_stops ts
          WHERE (ts.trip_id = t.id)) AS stops,
    ( SELECT COALESCE(jsonb_agg(COALESCE(ts.locality_name, ( SELECT c.name
                   FROM public.centers c
                  WHERE (c.id = ts.center_id))) ORDER BY ts.seq), '[]'::jsonb) AS "coalesce"
           FROM public.trip_stops ts
          WHERE (ts.trip_id = t.id)) AS stop_labels
   FROM (((public.trips t
     JOIN public.users u ON ((u.id = t.driver_id)))
     LEFT JOIN public.driver_profiles dp ON ((dp.user_id = t.driver_id)))
     LEFT JOIN public.vehicles v ON ((v.id = dp.vehicle_id)))
  WHERE (t.status = ANY (ARRAY['open'::text, 'full'::text]));


--
-- Name: VIEW published_trips; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON VIEW public.published_trips IS 'Stage 4: the only cross-user trips read. Deliberately NO phone, email or CliQ alias — those stay behind the owner/admin RLS on their own tables.';


--
-- Name: ref_counters; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ref_counters (
    prefix text NOT NULL,
    last integer DEFAULT 0 NOT NULL,
    CONSTRAINT ref_counters_last_check CHECK ((last >= 0))
);


--
-- Name: route_pricing; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.route_pricing (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    from_center text NOT NULL,
    to_center text NOT NULL,
    base_fare numeric(10,2) DEFAULT 5.00 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    set_by text,
    set_at timestamp with time zone,
    CONSTRAINT route_pricing_base_fare_check CHECK ((base_fare >= (0)::numeric)),
    CONSTRAINT route_pricing_check CHECK ((from_center <> to_center))
);


--
-- Name: subscriptions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.subscriptions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    driver_id uuid NOT NULL,
    plan text DEFAULT 'monthly'::text NOT NULL,
    price numeric(10,2) DEFAULT 10.00 NOT NULL,
    start_date date NOT NULL,
    end_date date NOT NULL,
    founding_free boolean DEFAULT false NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    last_alerted_end_date date,
    CONSTRAINT subscriptions_check CHECK ((end_date > start_date)),
    CONSTRAINT subscriptions_price_check CHECK ((price >= (0)::numeric)),
    CONSTRAINT subscriptions_status_check CHECK ((status = ANY (ARRAY['active'::text, 'trial'::text, 'expired'::text, 'suspended'::text, 'cancelled'::text])))
);


--
-- Name: trip_seat_map; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.trip_seat_map WITH (security_invoker='false') AS
 SELECT t.app_id AS trip_app_id,
    bs.seat_no,
    COALESCE(b.board_idx, 0) AS board_idx,
    COALESCE((b.alight_idx)::bigint, (( SELECT count(*) AS count
           FROM public.trip_stops ts
          WHERE (ts.trip_id = t.id)) + 1)) AS alight_idx
   FROM ((public.booking_seats bs
     JOIN public.bookings b ON ((b.id = bs.booking_id)))
     JOIN public.trips t ON ((t.id = b.trip_id)))
  WHERE ((b.trip_id IS NOT NULL) AND (b.status = ANY (ARRAY['awaiting_driver'::text, 'accepted'::text, 'assigned'::text, 'boarded'::text])));


--
-- Name: VIEW trip_seat_map; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON VIEW public.trip_seat_map IS 'Stage 13: live seat occupancy per published trip for the seat map — seat numbers and spans only, NO passenger identity. The view is the filter (published_trips pattern).';


--
-- Name: trip_waitlist; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.trip_waitlist (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    app_id text NOT NULL,
    trip_id uuid NOT NULL,
    passenger_id uuid NOT NULL,
    seats integer NOT NULL,
    status text DEFAULT 'waiting'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    notified_at timestamp with time zone,
    notified_seats_taken integer,
    CONSTRAINT trip_waitlist_seats_check CHECK ((seats >= 1)),
    CONSTRAINT trip_waitlist_status_check CHECK ((status = ANY (ARRAY['waiting'::text, 'notified'::text, 'booked'::text, 'left'::text, 'expired'::text])))
);


--
-- Name: TABLE trip_waitlist; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.trip_waitlist IS 'Stage 12: the per-trip waiting list. Writes only via join_waitlist / leave_waitlist / run_waitlist_notifications (SECURITY DEFINER); reads: own entries, the trip driver, admin.';


--
-- Name: zones; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.zones (
    id text NOT NULL,
    center_id text NOT NULL,
    name text NOT NULL,
    type text NOT NULL,
    surcharge numeric(10,2),
    distance_km numeric(6,2),
    active boolean DEFAULT true NOT NULL,
    location public.geography(Point,4326),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT zones_type_check CHECK ((type = ANY (ARRAY['base'::text, 'subzone'::text, 'outside'::text])))
);


--
-- Name: app_state_history id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_state_history ALTER COLUMN id SET DEFAULT nextval('public.app_state_history_id_seq'::regclass);


--
-- Name: geo_areas id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.geo_areas ALTER COLUMN id SET DEFAULT nextval('public.geo_areas_id_seq'::regclass);


--
-- Name: geo_govs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.geo_govs ALTER COLUMN id SET DEFAULT nextval('public.geo_govs_id_seq'::regclass);


--
-- Name: geo_liwas id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.geo_liwas ALTER COLUMN id SET DEFAULT nextval('public.geo_liwas_id_seq'::regclass);


--
-- Name: geo_localities id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.geo_localities ALTER COLUMN id SET DEFAULT nextval('public.geo_localities_id_seq'::regclass);


--
-- Name: app_state_history app_state_history_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_state_history
    ADD CONSTRAINT app_state_history_pkey PRIMARY KEY (id);


--
-- Name: app_state app_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_state
    ADD CONSTRAINT app_state_pkey PRIMARY KEY (id);


--
-- Name: assistant_usage assistant_usage_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assistant_usage
    ADD CONSTRAINT assistant_usage_pkey PRIMARY KEY (user_id, day);


--
-- Name: audit_log audit_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_log
    ADD CONSTRAINT audit_log_pkey PRIMARY KEY (id);


--
-- Name: booking_seats booking_seats_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_seats
    ADD CONSTRAINT booking_seats_pkey PRIMARY KEY (booking_id, seat_no);


--
-- Name: bookings bookings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_pkey PRIMARY KEY (id);


--
-- Name: centers centers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.centers
    ADD CONSTRAINT centers_pkey PRIMARY KEY (id);


--
-- Name: commissions commissions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.commissions
    ADD CONSTRAINT commissions_pkey PRIMARY KEY (id);


--
-- Name: complaints complaints_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.complaints
    ADD CONSTRAINT complaints_pkey PRIMARY KEY (id);


--
-- Name: documents documents_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_pkey PRIMARY KEY (id);


--
-- Name: driver_profiles driver_profiles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.driver_profiles
    ADD CONSTRAINT driver_profiles_pkey PRIMARY KEY (user_id);


--
-- Name: expenses expenses_app_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.expenses
    ADD CONSTRAINT expenses_app_id_key UNIQUE (app_id);


--
-- Name: expenses expenses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.expenses
    ADD CONSTRAINT expenses_pkey PRIMARY KEY (id);


--
-- Name: geo_areas geo_areas_liwa_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.geo_areas
    ADD CONSTRAINT geo_areas_liwa_id_name_key UNIQUE (liwa_id, name);


--
-- Name: geo_areas geo_areas_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.geo_areas
    ADD CONSTRAINT geo_areas_pkey PRIMARY KEY (id);


--
-- Name: geo_govs geo_govs_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.geo_govs
    ADD CONSTRAINT geo_govs_name_key UNIQUE (name);


--
-- Name: geo_govs geo_govs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.geo_govs
    ADD CONSTRAINT geo_govs_pkey PRIMARY KEY (id);


--
-- Name: geo_liwas geo_liwas_gov_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.geo_liwas
    ADD CONSTRAINT geo_liwas_gov_id_name_key UNIQUE (gov_id, name);


--
-- Name: geo_liwas geo_liwas_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.geo_liwas
    ADD CONSTRAINT geo_liwas_pkey PRIMARY KEY (id);


--
-- Name: geo_localities geo_localities_area_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.geo_localities
    ADD CONSTRAINT geo_localities_area_id_name_key UNIQUE (area_id, name);


--
-- Name: geo_localities geo_localities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.geo_localities
    ADD CONSTRAINT geo_localities_pkey PRIMARY KEY (id);


--
-- Name: notifications notifications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_pkey PRIMARY KEY (id);


--
-- Name: parcel_codes parcel_codes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.parcel_codes
    ADD CONSTRAINT parcel_codes_pkey PRIMARY KEY (parcel_id);


--
-- Name: parcels parcels_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.parcels
    ADD CONSTRAINT parcels_pkey PRIMARY KEY (id);


--
-- Name: payments payments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payments
    ADD CONSTRAINT payments_pkey PRIMARY KEY (id);


--
-- Name: points_log points_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.points_log
    ADD CONSTRAINT points_log_pkey PRIMARY KEY (id);


--
-- Name: profiles profiles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_pkey PRIMARY KEY (id);


--
-- Name: ref_counters ref_counters_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ref_counters
    ADD CONSTRAINT ref_counters_pkey PRIMARY KEY (prefix);


--
-- Name: route_pricing route_pricing_from_center_to_center_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.route_pricing
    ADD CONSTRAINT route_pricing_from_center_to_center_key UNIQUE (from_center, to_center);


--
-- Name: route_pricing route_pricing_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.route_pricing
    ADD CONSTRAINT route_pricing_pkey PRIMARY KEY (id);


--
-- Name: settings settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.settings
    ADD CONSTRAINT settings_pkey PRIMARY KEY (id);


--
-- Name: subscriptions subscriptions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subscriptions
    ADD CONSTRAINT subscriptions_pkey PRIMARY KEY (id);


--
-- Name: trip_stops trip_stops_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trip_stops
    ADD CONSTRAINT trip_stops_pkey PRIMARY KEY (id);


--
-- Name: trip_stops trip_stops_trip_id_center_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trip_stops
    ADD CONSTRAINT trip_stops_trip_id_center_id_key UNIQUE (trip_id, center_id);


--
-- Name: trip_stops trip_stops_trip_id_seq_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trip_stops
    ADD CONSTRAINT trip_stops_trip_id_seq_key UNIQUE (trip_id, seq);


--
-- Name: trip_waitlist trip_waitlist_app_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trip_waitlist
    ADD CONSTRAINT trip_waitlist_app_id_key UNIQUE (app_id);


--
-- Name: trip_waitlist trip_waitlist_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trip_waitlist
    ADD CONSTRAINT trip_waitlist_pkey PRIMARY KEY (id);


--
-- Name: trips trips_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trips
    ADD CONSTRAINT trips_pkey PRIMARY KEY (id);


--
-- Name: users users_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_email_key UNIQUE (email);


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


--
-- Name: vehicles vehicles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vehicles
    ADD CONSTRAINT vehicles_pkey PRIMARY KEY (id);


--
-- Name: vehicles vehicles_plate_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vehicles
    ADD CONSTRAINT vehicles_plate_key UNIQUE (plate);


--
-- Name: zones zones_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.zones
    ADD CONSTRAINT zones_pkey PRIMARY KEY (id);


--
-- Name: idx_audit_entity; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_audit_entity ON public.audit_log USING btree (entity, entity_id);


--
-- Name: idx_booking_seats_booking; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_booking_seats_booking ON public.booking_seats USING btree (booking_id);


--
-- Name: idx_bookings_app_id; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_bookings_app_id ON public.bookings USING btree (app_id) WHERE (app_id IS NOT NULL);


--
-- Name: idx_bookings_client_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_bookings_client_key ON public.bookings USING btree (client_key) WHERE (client_key IS NOT NULL);


--
-- Name: idx_bookings_driver; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bookings_driver ON public.bookings USING btree (driver_id, status);


--
-- Name: idx_bookings_passenger; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bookings_passenger ON public.bookings USING btree (passenger_id);


--
-- Name: idx_bookings_trip; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bookings_trip ON public.bookings USING btree (trip_id);


--
-- Name: idx_commissions_app_id; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_commissions_app_id ON public.commissions USING btree (app_id) WHERE (app_id IS NOT NULL);


--
-- Name: idx_commissions_driver; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_commissions_driver ON public.commissions USING btree (driver_id, status);


--
-- Name: idx_commissions_one_per_booking; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_commissions_one_per_booking ON public.commissions USING btree (booking_id) WHERE ((kind = 'passenger'::text) AND (booking_id IS NOT NULL));


--
-- Name: idx_commissions_one_per_parcel; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_commissions_one_per_parcel ON public.commissions USING btree (parcel_id) WHERE ((kind = 'parcel'::text) AND (parcel_id IS NOT NULL));


--
-- Name: idx_commissions_ref_code; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_commissions_ref_code ON public.commissions USING btree (ref_code) WHERE (ref_code IS NOT NULL);


--
-- Name: idx_complaints_app_id; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_complaints_app_id ON public.complaints USING btree (app_id) WHERE (app_id IS NOT NULL);


--
-- Name: idx_complaints_client_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_complaints_client_key ON public.complaints USING btree (client_key) WHERE (client_key IS NOT NULL);


--
-- Name: idx_complaints_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_complaints_user ON public.complaints USING btree (user_id);


--
-- Name: idx_documents_driver; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_documents_driver ON public.documents USING btree (driver_id);


--
-- Name: idx_documents_driver_kind; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_documents_driver_kind ON public.documents USING btree (driver_id, kind);


--
-- Name: idx_geo_areas_liwa; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_geo_areas_liwa ON public.geo_areas USING btree (liwa_id);


--
-- Name: idx_geo_liwas_gov; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_geo_liwas_gov ON public.geo_liwas USING btree (gov_id);


--
-- Name: idx_geo_localities_area; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_geo_localities_area ON public.geo_localities USING btree (area_id);


--
-- Name: idx_notifications_app_id; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_notifications_app_id ON public.notifications USING btree (app_id) WHERE (app_id IS NOT NULL);


--
-- Name: idx_notifications_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_notifications_user ON public.notifications USING btree (user_id, created_at);


--
-- Name: idx_parcels_app_id; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_parcels_app_id ON public.parcels USING btree (app_id) WHERE (app_id IS NOT NULL);


--
-- Name: idx_parcels_client_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_parcels_client_key ON public.parcels USING btree (client_key) WHERE (client_key IS NOT NULL);


--
-- Name: idx_parcels_driver; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_parcels_driver ON public.parcels USING btree (driver_id, status);


--
-- Name: idx_parcels_sender; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_parcels_sender ON public.parcels USING btree (sender_id);


--
-- Name: idx_payments_app_id; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_payments_app_id ON public.payments USING btree (app_id) WHERE (app_id IS NOT NULL);


--
-- Name: idx_payments_client_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_payments_client_key ON public.payments USING btree (client_key) WHERE (client_key IS NOT NULL);


--
-- Name: idx_payments_flow; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_payments_flow ON public.payments USING btree (direction, status);


--
-- Name: idx_payments_one_fare; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_payments_one_fare ON public.payments USING btree (kind, ref_id) WHERE (kind = ANY (ARRAY['booking'::text, 'parcel'::text]));


--
-- Name: idx_payments_ref; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_payments_ref ON public.payments USING btree (kind, ref_id);


--
-- Name: idx_payments_ref_code; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_payments_ref_code ON public.payments USING btree (ref_code) WHERE (ref_code IS NOT NULL);


--
-- Name: idx_points_log_unique_award; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_points_log_unique_award ON public.points_log USING btree (user_id, ref_type, ref_id) WHERE (ref_id IS NOT NULL);


--
-- Name: idx_points_log_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_points_log_user ON public.points_log USING btree (user_id, created_at DESC);


--
-- Name: idx_profiles_app_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_profiles_app_user ON public.profiles USING btree (app_user_id);


--
-- Name: idx_profiles_email; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_profiles_email ON public.profiles USING btree (lower(email));


--
-- Name: idx_profiles_phone; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_profiles_phone ON public.profiles USING btree (phone);


--
-- Name: idx_route_pricing_pair; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_route_pricing_pair ON public.route_pricing USING btree (from_center, to_center);


--
-- Name: idx_subscriptions_driver; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_subscriptions_driver ON public.subscriptions USING btree (driver_id, status);


--
-- Name: idx_subscriptions_end; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_subscriptions_end ON public.subscriptions USING btree (end_date);


--
-- Name: idx_trip_stops_trip; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_trip_stops_trip ON public.trip_stops USING btree (trip_id, seq);


--
-- Name: idx_trip_waitlist_active; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_trip_waitlist_active ON public.trip_waitlist USING btree (trip_id, passenger_id) WHERE (status = ANY (ARRAY['waiting'::text, 'notified'::text]));


--
-- Name: idx_trip_waitlist_trip; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_trip_waitlist_trip ON public.trip_waitlist USING btree (trip_id, status, created_at);


--
-- Name: idx_trips_app_id; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_trips_app_id ON public.trips USING btree (app_id) WHERE (app_id IS NOT NULL);


--
-- Name: idx_trips_client_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_trips_client_key ON public.trips USING btree (client_key) WHERE (client_key IS NOT NULL);


--
-- Name: idx_trips_driver; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_trips_driver ON public.trips USING btree (driver_id, trip_at);


--
-- Name: idx_trips_route; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_trips_route ON public.trips USING btree (from_center, to_center, trip_at);


--
-- Name: idx_users_app_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_users_app_user_id ON public.users USING btree (app_user_id);


--
-- Name: idx_users_email_lower; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_users_email_lower ON public.users USING btree (lower(email));


--
-- Name: idx_vehicles_owner; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_vehicles_owner ON public.vehicles USING btree (owner_user_id);


--
-- Name: idx_zones_center; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_zones_center ON public.zones USING btree (center_id);


--
-- Name: users_phone_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX users_phone_key ON public.users USING btree (phone) WHERE (phone <> ''::text);


--
-- Name: bookings trg_bookings_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_bookings_updated BEFORE UPDATE ON public.bookings FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: centers trg_centers_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_centers_updated BEFORE UPDATE ON public.centers FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: complaints trg_complaints_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_complaints_updated BEFORE UPDATE ON public.complaints FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: documents trg_documents_protect_privileged; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_documents_protect_privileged BEFORE UPDATE ON public.documents FOR EACH ROW EXECUTE FUNCTION public.documents_protect_privileged_columns();


--
-- Name: documents trg_documents_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_documents_updated BEFORE UPDATE ON public.documents FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: driver_profiles trg_driver_profiles_protect_privileged; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_driver_profiles_protect_privileged BEFORE UPDATE ON public.driver_profiles FOR EACH ROW EXECUTE FUNCTION public.driver_profiles_protect_privileged_columns();


--
-- Name: driver_profiles trg_driver_profiles_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_driver_profiles_updated BEFORE UPDATE ON public.driver_profiles FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: parcels trg_parcels_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_parcels_updated BEFORE UPDATE ON public.parcels FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: route_pricing trg_route_pricing_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_route_pricing_updated BEFORE UPDATE ON public.route_pricing FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: settings trg_settings_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_settings_updated BEFORE UPDATE ON public.settings FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: subscriptions trg_subscriptions_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_subscriptions_updated BEFORE UPDATE ON public.subscriptions FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: trips trg_trips_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_trips_updated BEFORE UPDATE ON public.trips FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: users trg_users_protect_privileged; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_users_protect_privileged BEFORE UPDATE ON public.users FOR EACH ROW EXECUTE FUNCTION public.users_protect_privileged_columns();


--
-- Name: users trg_users_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_users_updated BEFORE UPDATE ON public.users FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: vehicles trg_vehicles_seat_cap; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_vehicles_seat_cap BEFORE INSERT OR UPDATE OF capacity ON public.vehicles FOR EACH ROW EXECUTE FUNCTION public.vehicles_seat_cap_guard();


--
-- Name: vehicles trg_vehicles_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_vehicles_updated BEFORE UPDATE ON public.vehicles FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: zones trg_zones_updated; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_zones_updated BEFORE UPDATE ON public.zones FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();


--
-- Name: audit_log audit_log_actor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_log
    ADD CONSTRAINT audit_log_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: booking_seats booking_seats_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_seats
    ADD CONSTRAINT booking_seats_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id);


--
-- Name: bookings bookings_driver_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_driver_id_fkey FOREIGN KEY (driver_id) REFERENCES public.driver_profiles(user_id) ON DELETE SET NULL;


--
-- Name: bookings bookings_dropoff_zone_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_dropoff_zone_id_fkey FOREIGN KEY (dropoff_zone_id) REFERENCES public.zones(id);


--
-- Name: bookings bookings_from_center_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_from_center_fkey FOREIGN KEY (from_center) REFERENCES public.centers(id);


--
-- Name: bookings bookings_passenger_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_passenger_id_fkey FOREIGN KEY (passenger_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: bookings bookings_pickup_zone_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_pickup_zone_id_fkey FOREIGN KEY (pickup_zone_id) REFERENCES public.zones(id);


--
-- Name: bookings bookings_to_center_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_to_center_fkey FOREIGN KEY (to_center) REFERENCES public.centers(id);


--
-- Name: bookings bookings_trip_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_trip_id_fkey FOREIGN KEY (trip_id) REFERENCES public.trips(id) ON DELETE SET NULL;


--
-- Name: commissions commissions_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.commissions
    ADD CONSTRAINT commissions_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id) ON DELETE CASCADE;


--
-- Name: commissions commissions_driver_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.commissions
    ADD CONSTRAINT commissions_driver_id_fkey FOREIGN KEY (driver_id) REFERENCES public.driver_profiles(user_id) ON DELETE CASCADE;


--
-- Name: commissions commissions_parcel_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.commissions
    ADD CONSTRAINT commissions_parcel_id_fkey FOREIGN KEY (parcel_id) REFERENCES public.parcels(id) ON DELETE CASCADE;


--
-- Name: complaints complaints_resolved_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.complaints
    ADD CONSTRAINT complaints_resolved_by_fkey FOREIGN KEY (resolved_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: complaints complaints_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.complaints
    ADD CONSTRAINT complaints_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: documents documents_driver_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_driver_id_fkey FOREIGN KEY (driver_id) REFERENCES public.driver_profiles(user_id) ON DELETE CASCADE;


--
-- Name: driver_profiles driver_profiles_base_center_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.driver_profiles
    ADD CONSTRAINT driver_profiles_base_center_id_fkey FOREIGN KEY (base_center_id) REFERENCES public.centers(id);


--
-- Name: driver_profiles driver_profiles_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.driver_profiles
    ADD CONSTRAINT driver_profiles_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: driver_profiles driver_profiles_vehicle_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.driver_profiles
    ADD CONSTRAINT driver_profiles_vehicle_id_fkey FOREIGN KEY (vehicle_id) REFERENCES public.vehicles(id) ON DELETE SET NULL;


--
-- Name: geo_areas geo_areas_liwa_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.geo_areas
    ADD CONSTRAINT geo_areas_liwa_id_fkey FOREIGN KEY (liwa_id) REFERENCES public.geo_liwas(id) ON DELETE CASCADE;


--
-- Name: geo_liwas geo_liwas_gov_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.geo_liwas
    ADD CONSTRAINT geo_liwas_gov_id_fkey FOREIGN KEY (gov_id) REFERENCES public.geo_govs(id) ON DELETE CASCADE;


--
-- Name: geo_localities geo_localities_area_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.geo_localities
    ADD CONSTRAINT geo_localities_area_id_fkey FOREIGN KEY (area_id) REFERENCES public.geo_areas(id) ON DELETE CASCADE;


--
-- Name: notifications notifications_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: parcel_codes parcel_codes_parcel_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.parcel_codes
    ADD CONSTRAINT parcel_codes_parcel_id_fkey FOREIGN KEY (parcel_id) REFERENCES public.parcels(id) ON DELETE CASCADE;


--
-- Name: parcels parcels_delivery_zone_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.parcels
    ADD CONSTRAINT parcels_delivery_zone_id_fkey FOREIGN KEY (delivery_zone_id) REFERENCES public.zones(id);


--
-- Name: parcels parcels_driver_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.parcels
    ADD CONSTRAINT parcels_driver_id_fkey FOREIGN KEY (driver_id) REFERENCES public.driver_profiles(user_id) ON DELETE SET NULL;


--
-- Name: parcels parcels_from_center_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.parcels
    ADD CONSTRAINT parcels_from_center_fkey FOREIGN KEY (from_center) REFERENCES public.centers(id);


--
-- Name: parcels parcels_pickup_zone_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.parcels
    ADD CONSTRAINT parcels_pickup_zone_id_fkey FOREIGN KEY (pickup_zone_id) REFERENCES public.zones(id);


--
-- Name: parcels parcels_sender_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.parcels
    ADD CONSTRAINT parcels_sender_id_fkey FOREIGN KEY (sender_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: parcels parcels_to_center_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.parcels
    ADD CONSTRAINT parcels_to_center_fkey FOREIGN KEY (to_center) REFERENCES public.centers(id);


--
-- Name: payments payments_confirmed_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payments
    ADD CONSTRAINT payments_confirmed_by_fkey FOREIGN KEY (confirmed_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: payments payments_payee_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payments
    ADD CONSTRAINT payments_payee_id_fkey FOREIGN KEY (payee_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: payments payments_payer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payments
    ADD CONSTRAINT payments_payer_id_fkey FOREIGN KEY (payer_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: payments payments_rejected_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payments
    ADD CONSTRAINT payments_rejected_by_fkey FOREIGN KEY (rejected_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: points_log points_log_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.points_log
    ADD CONSTRAINT points_log_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: profiles profiles_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_id_fkey FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: route_pricing route_pricing_from_center_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.route_pricing
    ADD CONSTRAINT route_pricing_from_center_fkey FOREIGN KEY (from_center) REFERENCES public.centers(id) ON DELETE CASCADE;


--
-- Name: route_pricing route_pricing_to_center_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.route_pricing
    ADD CONSTRAINT route_pricing_to_center_fkey FOREIGN KEY (to_center) REFERENCES public.centers(id) ON DELETE CASCADE;


--
-- Name: subscriptions subscriptions_driver_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subscriptions
    ADD CONSTRAINT subscriptions_driver_id_fkey FOREIGN KEY (driver_id) REFERENCES public.driver_profiles(user_id) ON DELETE CASCADE;


--
-- Name: trip_stops trip_stops_center_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trip_stops
    ADD CONSTRAINT trip_stops_center_id_fkey FOREIGN KEY (center_id) REFERENCES public.centers(id);


--
-- Name: trip_stops trip_stops_locality_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trip_stops
    ADD CONSTRAINT trip_stops_locality_id_fkey FOREIGN KEY (locality_id) REFERENCES public.geo_localities(id);


--
-- Name: trip_stops trip_stops_trip_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trip_stops
    ADD CONSTRAINT trip_stops_trip_id_fkey FOREIGN KEY (trip_id) REFERENCES public.trips(id);


--
-- Name: trip_waitlist trip_waitlist_passenger_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trip_waitlist
    ADD CONSTRAINT trip_waitlist_passenger_id_fkey FOREIGN KEY (passenger_id) REFERENCES public.users(id);


--
-- Name: trip_waitlist trip_waitlist_trip_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trip_waitlist
    ADD CONSTRAINT trip_waitlist_trip_id_fkey FOREIGN KEY (trip_id) REFERENCES public.trips(id);


--
-- Name: trips trips_driver_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trips
    ADD CONSTRAINT trips_driver_id_fkey FOREIGN KEY (driver_id) REFERENCES public.driver_profiles(user_id) ON DELETE CASCADE;


--
-- Name: trips trips_from_center_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trips
    ADD CONSTRAINT trips_from_center_fkey FOREIGN KEY (from_center) REFERENCES public.centers(id);


--
-- Name: trips trips_to_center_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trips
    ADD CONSTRAINT trips_to_center_fkey FOREIGN KEY (to_center) REFERENCES public.centers(id);


--
-- Name: trips trips_vehicle_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trips
    ADD CONSTRAINT trips_vehicle_id_fkey FOREIGN KEY (vehicle_id) REFERENCES public.vehicles(id) ON DELETE SET NULL;


--
-- Name: vehicles vehicles_owner_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vehicles
    ADD CONSTRAINT vehicles_owner_user_id_fkey FOREIGN KEY (owner_user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: zones zones_center_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.zones
    ADD CONSTRAINT zones_center_id_fkey FOREIGN KEY (center_id) REFERENCES public.centers(id) ON DELETE CASCADE;


--
-- Name: app_state; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.app_state ENABLE ROW LEVEL SECURITY;

--
-- Name: app_state_history; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.app_state_history ENABLE ROW LEVEL SECURITY;

--
-- Name: assistant_usage; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.assistant_usage ENABLE ROW LEVEL SECURITY;

--
-- Name: audit_log; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;

--
-- Name: audit_log audit_log_read_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY audit_log_read_admin ON public.audit_log FOR SELECT TO authenticated USING (public.is_admin());


--
-- Name: booking_seats; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.booking_seats ENABLE ROW LEVEL SECURITY;

--
-- Name: booking_seats booking_seats_read_parties_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY booking_seats_read_parties_admin ON public.booking_seats FOR SELECT TO authenticated USING ((public.is_admin() OR (EXISTS ( SELECT 1
   FROM ((public.profiles p
     JOIN public.users u ON ((u.app_user_id = p.app_user_id)))
     JOIN public.bookings b ON ((b.id = booking_seats.booking_id)))
  WHERE ((p.id = auth.uid()) AND ((u.id = b.passenger_id) OR (u.id = b.driver_id)))))));


--
-- Name: bookings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.bookings ENABLE ROW LEVEL SECURITY;

--
-- Name: bookings bookings_read_parties_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY bookings_read_parties_admin ON public.bookings FOR SELECT TO authenticated USING ((public.is_admin() OR public.is_staff() OR (EXISTS ( SELECT 1
   FROM (public.profiles p
     JOIN public.users u ON ((u.app_user_id = p.app_user_id)))
  WHERE ((p.id = auth.uid()) AND ((u.id = bookings.passenger_id) OR (u.id = bookings.driver_id)))))));


--
-- Name: bookings bookings_read_staff; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY bookings_read_staff ON public.bookings FOR SELECT TO authenticated USING (public.is_staff());


--
-- Name: centers; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.centers ENABLE ROW LEVEL SECURITY;

--
-- Name: centers centers_delete_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY centers_delete_admin ON public.centers FOR DELETE TO authenticated USING (public.is_admin());


--
-- Name: centers centers_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY centers_read ON public.centers FOR SELECT TO authenticated USING (true);


--
-- Name: centers centers_update_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY centers_update_admin ON public.centers FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: centers centers_write_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY centers_write_admin ON public.centers FOR INSERT TO authenticated WITH CHECK (public.is_admin());


--
-- Name: commissions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.commissions ENABLE ROW LEVEL SECURITY;

--
-- Name: commissions commissions_read_own_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY commissions_read_own_admin ON public.commissions FOR SELECT TO authenticated USING ((public.is_admin() OR (EXISTS ( SELECT 1
   FROM (public.profiles p
     JOIN public.users u ON ((u.app_user_id = p.app_user_id)))
  WHERE ((p.id = auth.uid()) AND (u.id = commissions.driver_id))))));


--
-- Name: commissions commissions_read_staff; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY commissions_read_staff ON public.commissions FOR SELECT TO authenticated USING (public.is_staff());


--
-- Name: complaints; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.complaints ENABLE ROW LEVEL SECURITY;

--
-- Name: complaints complaints_read_own_admin_staff; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY complaints_read_own_admin_staff ON public.complaints FOR SELECT TO authenticated USING ((public.is_admin() OR public.is_staff() OR (EXISTS ( SELECT 1
   FROM (public.profiles p
     JOIN public.users u ON ((u.app_user_id = p.app_user_id)))
  WHERE ((p.id = auth.uid()) AND (u.id = complaints.user_id))))));


--
-- Name: documents; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.documents ENABLE ROW LEVEL SECURITY;

--
-- Name: documents documents_delete_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY documents_delete_admin ON public.documents FOR DELETE TO authenticated USING (public.is_admin());


--
-- Name: documents documents_insert_own_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY documents_insert_own_admin ON public.documents FOR INSERT TO authenticated WITH CHECK ((public.is_admin() OR (EXISTS ( SELECT 1
   FROM (public.profiles p
     JOIN public.users u ON ((u.app_user_id = p.app_user_id)))
  WHERE ((p.id = auth.uid()) AND (u.id = documents.driver_id))))));


--
-- Name: documents documents_read_own_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY documents_read_own_admin ON public.documents FOR SELECT TO authenticated USING ((public.is_admin() OR (EXISTS ( SELECT 1
   FROM (public.profiles p
     JOIN public.users u ON ((u.app_user_id = p.app_user_id)))
  WHERE ((p.id = auth.uid()) AND (u.id = documents.driver_id))))));


--
-- Name: documents documents_update_own_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY documents_update_own_admin ON public.documents FOR UPDATE TO authenticated USING ((public.is_admin() OR (EXISTS ( SELECT 1
   FROM (public.profiles p
     JOIN public.users u ON ((u.app_user_id = p.app_user_id)))
  WHERE ((p.id = auth.uid()) AND (u.id = documents.driver_id)))))) WITH CHECK ((public.is_admin() OR (EXISTS ( SELECT 1
   FROM (public.profiles p
     JOIN public.users u ON ((u.app_user_id = p.app_user_id)))
  WHERE ((p.id = auth.uid()) AND (u.id = documents.driver_id))))));


--
-- Name: driver_profiles; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.driver_profiles ENABLE ROW LEVEL SECURITY;

--
-- Name: driver_profiles driver_profiles_delete_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY driver_profiles_delete_admin ON public.driver_profiles FOR DELETE TO authenticated USING (public.is_admin());


--
-- Name: driver_profiles driver_profiles_insert_own_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY driver_profiles_insert_own_admin ON public.driver_profiles FOR INSERT TO authenticated WITH CHECK ((public.is_admin() OR (EXISTS ( SELECT 1
   FROM (public.profiles p
     JOIN public.users u ON ((u.app_user_id = p.app_user_id)))
  WHERE ((p.id = auth.uid()) AND (u.id = driver_profiles.user_id))))));


--
-- Name: driver_profiles driver_profiles_read_own_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY driver_profiles_read_own_admin ON public.driver_profiles FOR SELECT TO authenticated USING ((public.is_admin() OR (EXISTS ( SELECT 1
   FROM (public.profiles p
     JOIN public.users u ON ((u.app_user_id = p.app_user_id)))
  WHERE ((p.id = auth.uid()) AND (u.id = driver_profiles.user_id))))));


--
-- Name: driver_profiles driver_profiles_update_own_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY driver_profiles_update_own_admin ON public.driver_profiles FOR UPDATE TO authenticated USING ((public.is_admin() OR (EXISTS ( SELECT 1
   FROM (public.profiles p
     JOIN public.users u ON ((u.app_user_id = p.app_user_id)))
  WHERE ((p.id = auth.uid()) AND (u.id = driver_profiles.user_id)))))) WITH CHECK ((public.is_admin() OR (EXISTS ( SELECT 1
   FROM (public.profiles p
     JOIN public.users u ON ((u.app_user_id = p.app_user_id)))
  WHERE ((p.id = auth.uid()) AND (u.id = driver_profiles.user_id))))));


--
-- Name: expenses; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;

--
-- Name: expenses expenses_admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY expenses_admin_read ON public.expenses FOR SELECT TO authenticated USING (public.is_admin());


--
-- Name: geo_areas; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.geo_areas ENABLE ROW LEVEL SECURITY;

--
-- Name: geo_areas geo_areas_delete_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY geo_areas_delete_admin ON public.geo_areas FOR DELETE TO authenticated USING (public.is_admin());


--
-- Name: geo_areas geo_areas_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY geo_areas_read ON public.geo_areas FOR SELECT TO authenticated USING (true);


--
-- Name: geo_areas geo_areas_update_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY geo_areas_update_admin ON public.geo_areas FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: geo_areas geo_areas_write_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY geo_areas_write_admin ON public.geo_areas FOR INSERT TO authenticated WITH CHECK (public.is_admin());


--
-- Name: geo_govs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.geo_govs ENABLE ROW LEVEL SECURITY;

--
-- Name: geo_govs geo_govs_delete_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY geo_govs_delete_admin ON public.geo_govs FOR DELETE TO authenticated USING (public.is_admin());


--
-- Name: geo_govs geo_govs_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY geo_govs_read ON public.geo_govs FOR SELECT TO authenticated USING (true);


--
-- Name: geo_govs geo_govs_update_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY geo_govs_update_admin ON public.geo_govs FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: geo_govs geo_govs_write_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY geo_govs_write_admin ON public.geo_govs FOR INSERT TO authenticated WITH CHECK (public.is_admin());


--
-- Name: geo_liwas; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.geo_liwas ENABLE ROW LEVEL SECURITY;

--
-- Name: geo_liwas geo_liwas_delete_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY geo_liwas_delete_admin ON public.geo_liwas FOR DELETE TO authenticated USING (public.is_admin());


--
-- Name: geo_liwas geo_liwas_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY geo_liwas_read ON public.geo_liwas FOR SELECT TO authenticated USING (true);


--
-- Name: geo_liwas geo_liwas_update_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY geo_liwas_update_admin ON public.geo_liwas FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: geo_liwas geo_liwas_write_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY geo_liwas_write_admin ON public.geo_liwas FOR INSERT TO authenticated WITH CHECK (public.is_admin());


--
-- Name: geo_localities; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.geo_localities ENABLE ROW LEVEL SECURITY;

--
-- Name: geo_localities geo_localities_delete_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY geo_localities_delete_admin ON public.geo_localities FOR DELETE TO authenticated USING (public.is_admin());


--
-- Name: geo_localities geo_localities_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY geo_localities_read ON public.geo_localities FOR SELECT TO authenticated USING (true);


--
-- Name: geo_localities geo_localities_update_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY geo_localities_update_admin ON public.geo_localities FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: geo_localities geo_localities_write_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY geo_localities_write_admin ON public.geo_localities FOR INSERT TO authenticated WITH CHECK (public.is_admin());


--
-- Name: notifications; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

--
-- Name: notifications notifications_read_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY notifications_read_own ON public.notifications FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM (public.profiles p
     JOIN public.users u ON ((u.app_user_id = p.app_user_id)))
  WHERE ((p.id = auth.uid()) AND (u.id = notifications.user_id)))));


--
-- Name: parcel_codes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.parcel_codes ENABLE ROW LEVEL SECURITY;

--
-- Name: parcel_codes parcel_codes_read_sender_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY parcel_codes_read_sender_admin ON public.parcel_codes FOR SELECT TO authenticated USING ((public.is_admin() OR (EXISTS ( SELECT 1
   FROM ((public.profiles p
     JOIN public.users u ON ((u.app_user_id = p.app_user_id)))
     JOIN public.parcels pc ON ((pc.sender_id = u.id)))
  WHERE ((p.id = auth.uid()) AND (pc.id = parcel_codes.parcel_id))))));


--
-- Name: parcels; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.parcels ENABLE ROW LEVEL SECURITY;

--
-- Name: parcels parcels_read_parties_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY parcels_read_parties_admin ON public.parcels FOR SELECT TO authenticated USING ((public.is_admin() OR public.is_staff() OR (EXISTS ( SELECT 1
   FROM (public.profiles p
     JOIN public.users u ON ((u.app_user_id = p.app_user_id)))
  WHERE ((p.id = auth.uid()) AND ((u.id = parcels.sender_id) OR (u.id = parcels.driver_id)))))));


--
-- Name: parcels parcels_read_staff; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY parcels_read_staff ON public.parcels FOR SELECT TO authenticated USING (public.is_staff());


--
-- Name: payments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;

--
-- Name: payments payments_read_parties_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY payments_read_parties_admin ON public.payments FOR SELECT TO authenticated USING ((public.is_admin() OR (EXISTS ( SELECT 1
   FROM (public.profiles p
     JOIN public.users u ON ((u.app_user_id = p.app_user_id)))
  WHERE ((p.id = auth.uid()) AND ((u.id = payments.payer_id) OR (u.id = payments.payee_id)))))));


--
-- Name: payments payments_read_staff; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY payments_read_staff ON public.payments FOR SELECT TO authenticated USING (public.is_staff());


--
-- Name: points_log; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.points_log ENABLE ROW LEVEL SECURITY;

--
-- Name: points_log points_log_read_own_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY points_log_read_own_admin ON public.points_log FOR SELECT TO authenticated USING ((public.is_admin() OR (EXISTS ( SELECT 1
   FROM (public.profiles p
     JOIN public.users u ON ((u.app_user_id = p.app_user_id)))
  WHERE ((p.id = auth.uid()) AND (u.id = points_log.user_id))))));


--
-- Name: profiles; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

--
-- Name: profiles profiles_read_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY profiles_read_admin ON public.profiles FOR SELECT TO authenticated USING (public.is_admin());


--
-- Name: profiles profiles_read_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY profiles_read_own ON public.profiles FOR SELECT TO authenticated USING ((id = auth.uid()));


--
-- Name: route_pricing; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.route_pricing ENABLE ROW LEVEL SECURITY;

--
-- Name: route_pricing route_pricing_delete_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY route_pricing_delete_admin ON public.route_pricing FOR DELETE TO authenticated USING (public.is_admin());


--
-- Name: route_pricing route_pricing_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY route_pricing_read ON public.route_pricing FOR SELECT TO authenticated USING (true);


--
-- Name: route_pricing route_pricing_update_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY route_pricing_update_admin ON public.route_pricing FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: route_pricing route_pricing_write_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY route_pricing_write_admin ON public.route_pricing FOR INSERT TO authenticated WITH CHECK (public.is_admin());


--
-- Name: settings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.settings ENABLE ROW LEVEL SECURITY;

--
-- Name: settings settings_delete_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY settings_delete_admin ON public.settings FOR DELETE TO authenticated USING (public.is_admin());


--
-- Name: settings settings_read_admin_driver; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY settings_read_admin_driver ON public.settings FOR SELECT TO authenticated USING ((public.is_admin() OR public.is_driver()));


--
-- Name: settings settings_update_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY settings_update_admin ON public.settings FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: settings settings_write_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY settings_write_admin ON public.settings FOR INSERT TO authenticated WITH CHECK (public.is_admin());


--
-- Name: subscriptions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;

--
-- Name: subscriptions subscriptions_delete_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY subscriptions_delete_admin ON public.subscriptions FOR DELETE TO authenticated USING (public.is_admin());


--
-- Name: subscriptions subscriptions_read_own_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY subscriptions_read_own_admin ON public.subscriptions FOR SELECT TO authenticated USING ((public.is_admin() OR (EXISTS ( SELECT 1
   FROM (public.profiles p
     JOIN public.users u ON ((u.app_user_id = p.app_user_id)))
  WHERE ((p.id = auth.uid()) AND (u.id = subscriptions.driver_id))))));


--
-- Name: subscriptions subscriptions_update_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY subscriptions_update_admin ON public.subscriptions FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: subscriptions subscriptions_write_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY subscriptions_write_admin ON public.subscriptions FOR INSERT TO authenticated WITH CHECK (public.is_admin());


--
-- Name: trip_stops; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.trip_stops ENABLE ROW LEVEL SECURITY;

--
-- Name: trip_stops trip_stops_read_auth; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY trip_stops_read_auth ON public.trip_stops FOR SELECT TO authenticated USING (true);


--
-- Name: trip_waitlist; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.trip_waitlist ENABLE ROW LEVEL SECURITY;

--
-- Name: trip_waitlist trip_waitlist_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY trip_waitlist_read ON public.trip_waitlist FOR SELECT TO authenticated USING ((public.is_admin() OR (EXISTS ( SELECT 1
   FROM ((public.profiles p
     JOIN public.users u ON ((u.app_user_id = p.app_user_id)))
     LEFT JOIN public.trips t ON ((t.id = trip_waitlist.trip_id)))
  WHERE ((p.id = auth.uid()) AND ((u.id = trip_waitlist.passenger_id) OR (u.id = t.driver_id)))))));


--
-- Name: trips; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.trips ENABLE ROW LEVEL SECURITY;

--
-- Name: trips trips_read_auth; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY trips_read_auth ON public.trips FOR SELECT TO authenticated USING (true);


--
-- Name: users; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;

--
-- Name: users users_delete_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY users_delete_admin ON public.users FOR DELETE TO authenticated USING (public.is_admin());


--
-- Name: users users_insert_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY users_insert_admin ON public.users FOR INSERT TO authenticated WITH CHECK (public.is_admin());


--
-- Name: users users_read_own_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY users_read_own_admin ON public.users FOR SELECT TO authenticated USING ((public.is_admin() OR (EXISTS ( SELECT 1
   FROM public.profiles p
  WHERE ((p.id = auth.uid()) AND (p.app_user_id = users.app_user_id))))));


--
-- Name: users users_update_own_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY users_update_own_admin ON public.users FOR UPDATE TO authenticated USING ((public.is_admin() OR (EXISTS ( SELECT 1
   FROM public.profiles p
  WHERE ((p.id = auth.uid()) AND (p.app_user_id = users.app_user_id)))))) WITH CHECK ((public.is_admin() OR (EXISTS ( SELECT 1
   FROM public.profiles p
  WHERE ((p.id = auth.uid()) AND (p.app_user_id = users.app_user_id))))));


--
-- Name: vehicles; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.vehicles ENABLE ROW LEVEL SECURITY;

--
-- Name: vehicles vehicles_delete_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY vehicles_delete_admin ON public.vehicles FOR DELETE TO authenticated USING (public.is_admin());


--
-- Name: vehicles vehicles_insert_own_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY vehicles_insert_own_admin ON public.vehicles FOR INSERT TO authenticated WITH CHECK ((public.is_admin() OR (EXISTS ( SELECT 1
   FROM (public.profiles p
     JOIN public.users u ON ((u.app_user_id = p.app_user_id)))
  WHERE ((p.id = auth.uid()) AND (u.id = vehicles.owner_user_id))))));


--
-- Name: vehicles vehicles_read_own_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY vehicles_read_own_admin ON public.vehicles FOR SELECT TO authenticated USING ((public.is_admin() OR (EXISTS ( SELECT 1
   FROM (public.profiles p
     JOIN public.users u ON ((u.app_user_id = p.app_user_id)))
  WHERE ((p.id = auth.uid()) AND (u.id = vehicles.owner_user_id))))));


--
-- Name: vehicles vehicles_update_own_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY vehicles_update_own_admin ON public.vehicles FOR UPDATE TO authenticated USING ((public.is_admin() OR (EXISTS ( SELECT 1
   FROM (public.profiles p
     JOIN public.users u ON ((u.app_user_id = p.app_user_id)))
  WHERE ((p.id = auth.uid()) AND (u.id = vehicles.owner_user_id)))))) WITH CHECK ((public.is_admin() OR (EXISTS ( SELECT 1
   FROM (public.profiles p
     JOIN public.users u ON ((u.app_user_id = p.app_user_id)))
  WHERE ((p.id = auth.uid()) AND (u.id = vehicles.owner_user_id))))));


--
-- Name: zones; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.zones ENABLE ROW LEVEL SECURITY;

--
-- Name: zones zones_delete_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY zones_delete_admin ON public.zones FOR DELETE TO authenticated USING (public.is_admin());


--
-- Name: zones zones_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY zones_read ON public.zones FOR SELECT TO authenticated USING (true);


--
-- Name: zones zones_update_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY zones_update_admin ON public.zones FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());


--
-- Name: zones zones_write_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY zones_write_admin ON public.zones FOR INSERT TO authenticated WITH CHECK (public.is_admin());


--
-- Name: SCHEMA public; Type: ACL; Schema: -; Owner: -
--

REVOKE USAGE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO anon;
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT USAGE ON SCHEMA public TO service_role;


--
-- Name: FUNCTION accept_booking(p_booking text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.accept_booking(p_booking text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.accept_booking(p_booking text) TO authenticated;


--
-- Name: FUNCTION admin_add_expense(p_amount numeric, p_category text, p_spent_on date, p_note text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_add_expense(p_amount numeric, p_category text, p_spent_on date, p_note text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_add_expense(p_amount numeric, p_category text, p_spent_on date, p_note text) TO authenticated;


--
-- Name: FUNCTION admin_approve_driver(p_app_user_id text, p_approve boolean, p_grant_free_month boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_approve_driver(p_app_user_id text, p_approve boolean, p_grant_free_month boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_approve_driver(p_app_user_id text, p_approve boolean, p_grant_free_month boolean) TO authenticated;


--
-- Name: FUNCTION admin_cancel_trip(p_trip text, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_cancel_trip(p_trip text, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_cancel_trip(p_trip text, p_reason text) TO authenticated;


--
-- Name: FUNCTION admin_delete_expense(p_app_id text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_delete_expense(p_app_id text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_delete_expense(p_app_id text) TO authenticated;


--
-- Name: TABLE audit_log; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.audit_log TO authenticated;
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.audit_log TO service_role;


--
-- Name: FUNCTION admin_list_audit(p_limit integer, p_offset integer, p_entity text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_list_audit(p_limit integer, p_offset integer, p_entity text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_list_audit(p_limit integer, p_offset integer, p_entity text) TO authenticated;


--
-- Name: TABLE complaints; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.complaints TO authenticated;
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.complaints TO service_role;


--
-- Name: FUNCTION admin_list_complaints(p_status text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_list_complaints(p_status text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_list_complaints(p_status text) TO authenticated;


--
-- Name: FUNCTION admin_request_completion(p_app_user_id text, p_note text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_request_completion(p_app_user_id text, p_note text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_request_completion(p_app_user_id text, p_note text) TO authenticated;


--
-- Name: FUNCTION admin_set_commission_exemption(p_app_user_id text, p_until date); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_set_commission_exemption(p_app_user_id text, p_until date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_set_commission_exemption(p_app_user_id text, p_until date) TO authenticated;


--
-- Name: FUNCTION admin_set_locality_coords(p_locality_id integer, p_lat numeric, p_lng numeric, p_source text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_set_locality_coords(p_locality_id integer, p_lat numeric, p_lng numeric, p_source text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_set_locality_coords(p_locality_id integer, p_lat numeric, p_lng numeric, p_source text) TO authenticated;


--
-- Name: FUNCTION admin_set_quote(p_booking text, p_total numeric); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_set_quote(p_booking text, p_total numeric) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_set_quote(p_booking text, p_total numeric) TO authenticated;


--
-- Name: FUNCTION admin_set_subscription_status(p_app_user_id text, p_status text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_set_subscription_status(p_app_user_id text, p_status text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_set_subscription_status(p_app_user_id text, p_status text) TO authenticated;


--
-- Name: FUNCTION admin_suspend_user(p_app_user_id text, p_suspend boolean, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_suspend_user(p_app_user_id text, p_suspend boolean, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_suspend_user(p_app_user_id text, p_suspend boolean, p_reason text) TO authenticated;


--
-- Name: FUNCTION apply_subscription_renewal(p_payment text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.apply_subscription_renewal(p_payment text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.apply_subscription_renewal(p_payment text) TO authenticated;


--
-- Name: FUNCTION approve_trip_booking(p_booking text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.approve_trip_booking(p_booking text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.approve_trip_booking(p_booking text) TO authenticated;


--
-- Name: FUNCTION award_points(p_app_user_id text, p_delta integer, p_reason text, p_ref_type text, p_ref_id text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.award_points(p_app_user_id text, p_delta integer, p_reason text, p_ref_type text, p_ref_id text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.award_points(p_app_user_id text, p_delta integer, p_reason text, p_ref_type text, p_ref_id text) TO authenticated;


--
-- Name: FUNCTION barq_fnv1a(p_text text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.barq_fnv1a(p_text text) FROM PUBLIC;


--
-- Name: FUNCTION barq_locality_km(p_path_key text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.barq_locality_km(p_path_key text) FROM PUBLIC;


--
-- Name: FUNCTION barq_price_parcel(p_from_center text, p_to_center text, p_size text, p_weight_kg numeric); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.barq_price_parcel(p_from_center text, p_to_center text, p_size text, p_weight_kg numeric) FROM PUBLIC;


--
-- Name: FUNCTION barq_price_trip(p_from_center text, p_to_center text, p_seats integer, p_pickup_zone_id text, p_pickup_km numeric, p_dropoff_zone_id text, p_dropoff_km numeric); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.barq_price_trip(p_from_center text, p_to_center text, p_seats integer, p_pickup_zone_id text, p_pickup_km numeric, p_dropoff_zone_id text, p_dropoff_km numeric) FROM PUBLIC;


--
-- Name: FUNCTION barq_route_fare(p_from_center text, p_to_center text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.barq_route_fare(p_from_center text, p_to_center text) FROM PUBLIC;


--
-- Name: FUNCTION barq_ticket_tag(p_booking_app text, p_trip_app text, p_phone text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.barq_ticket_tag(p_booking_app text, p_trip_app text, p_phone text) FROM PUBLIC;


--
-- Name: FUNCTION barq_tier(p_km numeric); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.barq_tier(p_km numeric) FROM PUBLIC;


--
-- Name: FUNCTION barq_zone_charge(p_zone_id text, p_km numeric); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.barq_zone_charge(p_zone_id text, p_km numeric) FROM PUBLIC;


--
-- Name: FUNCTION book_trip_private(p_trip text, p_pay text, p_key text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.book_trip_private(p_trip text, p_pay text, p_key text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.book_trip_private(p_trip text, p_pay text, p_key text) TO authenticated;


--
-- Name: FUNCTION book_trip_seats(p_trip text, p_seats integer, p_pay text, p_key text, p_seat_numbers integer[], p_board text, p_alight text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.book_trip_seats(p_trip text, p_seats integer, p_pay text, p_key text, p_seat_numbers integer[], p_board text, p_alight text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.book_trip_seats(p_trip text, p_seats integer, p_pay text, p_key text, p_seat_numbers integer[], p_board text, p_alight text) TO authenticated;


--
-- Name: FUNCTION caller_app_id(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.caller_app_id() FROM PUBLIC;


--
-- Name: FUNCTION caller_is_suspended(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.caller_is_suspended() FROM PUBLIC;


--
-- Name: FUNCTION caller_user_id(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.caller_user_id() FROM PUBLIC;


--
-- Name: FUNCTION cancel_booking(p_booking text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.cancel_booking(p_booking text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.cancel_booking(p_booking text) TO authenticated;


--
-- Name: FUNCTION claim_parcel(p_parcel text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.claim_parcel(p_parcel text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.claim_parcel(p_parcel text) TO authenticated;


--
-- Name: FUNCTION complete_booking(p_booking text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.complete_booking(p_booking text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.complete_booking(p_booking text) TO authenticated;


--
-- Name: FUNCTION confirm_dues(p_payment text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.confirm_dues(p_payment text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.confirm_dues(p_payment text) TO authenticated;


--
-- Name: FUNCTION confirm_fare_payment(p_booking text, p_step text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.confirm_fare_payment(p_booking text, p_step text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.confirm_fare_payment(p_booking text, p_step text) TO authenticated;


--
-- Name: FUNCTION declare_dues(p_amount numeric, p_provider_ref text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.declare_dues(p_amount numeric, p_provider_ref text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.declare_dues(p_amount numeric, p_provider_ref text) TO authenticated;


--
-- Name: FUNCTION decline_trip_booking(p_booking text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.decline_trip_booking(p_booking text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.decline_trip_booking(p_booking text) TO authenticated;


--
-- Name: FUNCTION deliver_parcel(p_parcel text, p_code text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.deliver_parcel(p_parcel text, p_code text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.deliver_parcel(p_parcel text, p_code text) TO authenticated;


--
-- Name: FUNCTION driver_can_work(p_user_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.driver_can_work(p_user_id uuid) FROM PUBLIC;


--
-- Name: FUNCTION driver_commission_exempt(p_driver uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.driver_commission_exempt(p_driver uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.driver_commission_exempt(p_driver uuid) TO authenticated;


--
-- Name: FUNCTION driver_mark_boarded(p_booking text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.driver_mark_boarded(p_booking text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.driver_mark_boarded(p_booking text) TO authenticated;


--
-- Name: FUNCTION driver_mark_no_show(p_booking text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.driver_mark_no_show(p_booking text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.driver_mark_no_show(p_booking text) TO authenticated;


--
-- Name: FUNCTION driver_report_trip_issue(p_trip text, p_kind text, p_note text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.driver_report_trip_issue(p_trip text, p_kind text, p_note text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.driver_report_trip_issue(p_trip text, p_kind text, p_note text) TO authenticated;


--
-- Name: FUNCTION driver_resubmit_documents(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.driver_resubmit_documents() FROM PUBLIC;
GRANT ALL ON FUNCTION public.driver_resubmit_documents() TO authenticated;


--
-- Name: FUNCTION driver_scan_board(p_booking text, p_check text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.driver_scan_board(p_booking text, p_check text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.driver_scan_board(p_booking text, p_check text) TO authenticated;


--
-- Name: FUNCTION driver_start_trip(p_trip text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.driver_start_trip(p_trip text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.driver_start_trip(p_trip text) TO authenticated;


--
-- Name: FUNCTION email_for_phone(p_phone text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.email_for_phone(p_phone text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.email_for_phone(p_phone text) TO anon;
GRANT ALL ON FUNCTION public.email_for_phone(p_phone text) TO authenticated;


--
-- Name: FUNCTION ensure_my_identity_row(p_app_user_id text, p_name text, p_phone text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ensure_my_identity_row(p_app_user_id text, p_name text, p_phone text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ensure_my_identity_row(p_app_user_id text, p_name text, p_phone text) TO authenticated;


--
-- Name: FUNCTION extend_subscription(p_app_user_id text, p_months integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.extend_subscription(p_app_user_id text, p_months integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.extend_subscription(p_app_user_id text, p_months integer) TO authenticated;


--
-- Name: FUNCTION grant_free_month(p_app_user_id text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.grant_free_month(p_app_user_id text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.grant_free_month(p_app_user_id text) TO authenticated;


--
-- Name: FUNCTION insert_commission(p_kind text, p_booking_app_id text, p_parcel_app_id text, p_driver_id uuid, p_amount numeric); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.insert_commission(p_kind text, p_booking_app_id text, p_parcel_app_id text, p_driver_id uuid, p_amount numeric) FROM PUBLIC;


--
-- Name: FUNCTION insert_payment_row(p_kind text, p_ref_app_id text, p_payer uuid, p_payee uuid, p_amount numeric, p_method text, p_status text, p_direction text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.insert_payment_row(p_kind text, p_ref_app_id text, p_payer uuid, p_payee uuid, p_amount numeric, p_method text, p_status text, p_direction text) FROM PUBLIC;


--
-- Name: FUNCTION join_waitlist(p_trip text, p_seats integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.join_waitlist(p_trip text, p_seats integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.join_waitlist(p_trip text, p_seats integer) TO authenticated;


--
-- Name: FUNCTION leave_waitlist(p_trip text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.leave_waitlist(p_trip text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.leave_waitlist(p_trip text) TO authenticated;


--
-- Name: FUNCTION list_my_complaints(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.list_my_complaints() FROM PUBLIC;
GRANT ALL ON FUNCTION public.list_my_complaints() TO authenticated;


--
-- Name: FUNCTION log_audit(p_actor_app_id text, p_action text, p_entity text, p_entity_id text, p_details jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.log_audit(p_actor_app_id text, p_action text, p_entity text, p_entity_id text, p_details jsonb) FROM PUBLIC;


--
-- Name: FUNCTION log_client_action(p_action text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.log_client_action(p_action text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.log_client_action(p_action text) TO authenticated;


--
-- Name: FUNCTION mark_all_notifications_read(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.mark_all_notifications_read() FROM PUBLIC;
GRANT ALL ON FUNCTION public.mark_all_notifications_read() TO authenticated;


--
-- Name: FUNCTION mark_notification_read(p_notification text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.mark_notification_read(p_notification text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.mark_notification_read(p_notification text) TO authenticated;


--
-- Name: FUNCTION mark_onboarded(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.mark_onboarded() FROM PUBLIC;
GRANT ALL ON FUNCTION public.mark_onboarded() TO authenticated;


--
-- Name: FUNCTION mark_parcel_in_transit(p_parcel text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.mark_parcel_in_transit(p_parcel text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.mark_parcel_in_transit(p_parcel text) TO authenticated;


--
-- Name: FUNCTION next_ref_code(p_prefix text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.next_ref_code(p_prefix text) FROM PUBLIC;


--
-- Name: FUNCTION notify_user(p_app_user_id text, p_text text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.notify_user(p_app_user_id text, p_text text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.notify_user(p_app_user_id text, p_text text) TO authenticated;


--
-- Name: FUNCTION pickup_parcel(p_parcel text, p_code text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.pickup_parcel(p_parcel text, p_code text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.pickup_parcel(p_parcel text, p_code text) TO authenticated;


--
-- Name: FUNCTION publish_trip(p_from_center text, p_to_center text, p_trip_at text, p_seats integer, p_accepts_parcels boolean, p_client_key text, p_stops jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.publish_trip(p_from_center text, p_to_center text, p_trip_at text, p_seats integer, p_accepts_parcels boolean, p_client_key text, p_stops jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.publish_trip(p_from_center text, p_to_center text, p_trip_at text, p_seats integer, p_accepts_parcels boolean, p_client_key text, p_stops jsonb) TO authenticated;


--
-- Name: FUNCTION rate_booking(p_booking text, p_stars integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.rate_booking(p_booking text, p_stars integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.rate_booking(p_booking text, p_stars integer) TO authenticated;


--
-- Name: FUNCTION reissue_parcel_codes(p_parcel text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.reissue_parcel_codes(p_parcel text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.reissue_parcel_codes(p_parcel text) TO authenticated;


--
-- Name: FUNCTION reject_booking(p_booking text, p_no_driver boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.reject_booking(p_booking text, p_no_driver boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.reject_booking(p_booking text, p_no_driver boolean) TO authenticated;


--
-- Name: FUNCTION reject_dues(p_payment text, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.reject_dues(p_payment text, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.reject_dues(p_payment text, p_reason text) TO authenticated;


--
-- Name: FUNCTION reject_parcel_suspicious(p_parcel text, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.reject_parcel_suspicious(p_parcel text, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.reject_parcel_suspicious(p_parcel text, p_reason text) TO authenticated;


--
-- Name: FUNCTION request_booking(p_from text, p_to text, p_pz text, p_dz text, p_pk text, p_dk text, p_addr text, p_seats integer, p_pay text, p_dt text, p_now boolean, p_key text, p_plat numeric, p_plng numeric, p_dlat numeric, p_dlng numeric); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.request_booking(p_from text, p_to text, p_pz text, p_dz text, p_pk text, p_dk text, p_addr text, p_seats integer, p_pay text, p_dt text, p_now boolean, p_key text, p_plat numeric, p_plng numeric, p_dlat numeric, p_dlng numeric) FROM PUBLIC;
GRANT ALL ON FUNCTION public.request_booking(p_from text, p_to text, p_pz text, p_dz text, p_pk text, p_dk text, p_addr text, p_seats integer, p_pay text, p_dt text, p_now boolean, p_key text, p_plat numeric, p_plng numeric, p_dlat numeric, p_dlng numeric) TO authenticated;


--
-- Name: FUNCTION resolve_complaint(p_complaint text, p_note text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.resolve_complaint(p_complaint text, p_note text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.resolve_complaint(p_complaint text, p_note text) TO authenticated;


--
-- Name: FUNCTION run_booking_reminders(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.run_booking_reminders() FROM PUBLIC;
GRANT ALL ON FUNCTION public.run_booking_reminders() TO authenticated;


--
-- Name: FUNCTION run_phase1_maintenance(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.run_phase1_maintenance() FROM PUBLIC;
GRANT ALL ON FUNCTION public.run_phase1_maintenance() TO authenticated;


--
-- Name: FUNCTION run_waitlist_notifications(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.run_waitlist_notifications() FROM PUBLIC;
GRANT ALL ON FUNCTION public.run_waitlist_notifications() TO authenticated;


--
-- Name: FUNCTION submit_complaint(p_text text, p_category text, p_urgent boolean, p_ref_type text, p_ref_id text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.submit_complaint(p_text text, p_category text, p_urgent boolean, p_ref_type text, p_ref_id text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.submit_complaint(p_text text, p_category text, p_urgent boolean, p_ref_type text, p_ref_id text) TO authenticated;


--
-- Name: FUNCTION submit_parcel(p_from text, p_to text, p_pz text, p_dz text, p_pk text, p_dk text, p_size text, p_weight numeric, p_desc text, p_cat text, p_rname text, p_rphone text, p_key text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.submit_parcel(p_from text, p_to text, p_pz text, p_dz text, p_pk text, p_dk text, p_size text, p_weight numeric, p_desc text, p_cat text, p_rname text, p_rphone text, p_key text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.submit_parcel(p_from text, p_to text, p_pz text, p_dz text, p_pk text, p_dk text, p_size text, p_weight numeric, p_desc text, p_cat text, p_rname text, p_rphone text, p_key text) TO authenticated;


--
-- Name: FUNCTION sweep_booking_states(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.sweep_booking_states() FROM PUBLIC;
GRANT ALL ON FUNCTION public.sweep_booking_states() TO authenticated;


--
-- Name: FUNCTION to_trip_tz(p_text text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.to_trip_tz(p_text text) FROM PUBLIC;


--
-- Name: FUNCTION trip_points(p_trip_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.trip_points(p_trip_id uuid) FROM PUBLIC;


--
-- Name: FUNCTION trip_refresh_taken(p_trip_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.trip_refresh_taken(p_trip_id uuid) FROM PUBLIC;


--
-- Name: TABLE app_state; Type: ACL; Schema: public; Owner: -
--

GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.app_state TO service_role;


--
-- Name: TABLE app_state_history; Type: ACL; Schema: public; Owner: -
--

GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.app_state_history TO service_role;


--
-- Name: TABLE assistant_usage; Type: ACL; Schema: public; Owner: -
--

GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.assistant_usage TO service_role;


--
-- Name: SEQUENCE audit_log_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,USAGE ON SEQUENCE public.audit_log_id_seq TO anon;
GRANT SELECT,USAGE ON SEQUENCE public.audit_log_id_seq TO authenticated;


--
-- Name: TABLE booking_seats; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.booking_seats TO authenticated;
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.booking_seats TO service_role;


--
-- Name: TABLE bookings; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.bookings TO authenticated;
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.bookings TO service_role;


--
-- Name: TABLE profiles; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.profiles TO authenticated;
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.profiles TO service_role;


--
-- Name: TABLE users; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN,UPDATE ON TABLE public.users TO authenticated;
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.users TO service_role;


--
-- Name: TABLE bookings_pool; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.bookings_pool TO authenticated;
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.bookings_pool TO service_role;


--
-- Name: TABLE centers; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.centers TO authenticated;
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.centers TO service_role;


--
-- Name: TABLE commissions; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.commissions TO authenticated;
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.commissions TO service_role;


--
-- Name: TABLE documents; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN,UPDATE ON TABLE public.documents TO authenticated;
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.documents TO service_role;


--
-- Name: TABLE driver_profiles; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN,UPDATE ON TABLE public.driver_profiles TO authenticated;
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.driver_profiles TO service_role;


--
-- Name: TABLE expenses; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.expenses TO authenticated;
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.expenses TO service_role;


--
-- Name: TABLE geo_areas; Type: ACL; Schema: public; Owner: -
--

GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.geo_areas TO service_role;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.geo_areas TO authenticated;


--
-- Name: SEQUENCE geo_areas_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,USAGE ON SEQUENCE public.geo_areas_id_seq TO authenticated;


--
-- Name: TABLE geo_govs; Type: ACL; Schema: public; Owner: -
--

GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.geo_govs TO service_role;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.geo_govs TO authenticated;


--
-- Name: SEQUENCE geo_govs_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,USAGE ON SEQUENCE public.geo_govs_id_seq TO authenticated;


--
-- Name: TABLE geo_liwas; Type: ACL; Schema: public; Owner: -
--

GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.geo_liwas TO service_role;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.geo_liwas TO authenticated;


--
-- Name: SEQUENCE geo_liwas_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,USAGE ON SEQUENCE public.geo_liwas_id_seq TO authenticated;


--
-- Name: TABLE geo_localities; Type: ACL; Schema: public; Owner: -
--

GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.geo_localities TO service_role;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.geo_localities TO authenticated;


--
-- Name: SEQUENCE geo_localities_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,USAGE ON SEQUENCE public.geo_localities_id_seq TO authenticated;


--
-- Name: TABLE notifications; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.notifications TO authenticated;
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.notifications TO service_role;


--
-- Name: TABLE parcel_codes; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.parcel_codes TO authenticated;
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.parcel_codes TO service_role;


--
-- Name: TABLE parcels; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.parcels TO authenticated;
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.parcels TO service_role;


--
-- Name: TABLE parcels_pool; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.parcels_pool TO authenticated;
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.parcels_pool TO service_role;


--
-- Name: TABLE payments; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.payments TO authenticated;
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.payments TO service_role;


--
-- Name: TABLE points_log; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.points_log TO authenticated;
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.points_log TO service_role;


--
-- Name: TABLE settings; Type: ACL; Schema: public; Owner: -
--

GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.settings TO service_role;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.settings TO authenticated;


--
-- Name: TABLE public_config; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.public_config TO authenticated;
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.public_config TO service_role;


--
-- Name: TABLE vehicles; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN,UPDATE ON TABLE public.vehicles TO authenticated;
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.vehicles TO service_role;


--
-- Name: TABLE public_identity; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.public_identity TO authenticated;
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.public_identity TO service_role;


--
-- Name: TABLE trip_stops; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.trip_stops TO authenticated;
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.trip_stops TO service_role;


--
-- Name: TABLE trips; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.trips TO authenticated;
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.trips TO service_role;


--
-- Name: TABLE published_trips; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.published_trips TO authenticated;
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.published_trips TO service_role;


--
-- Name: TABLE ref_counters; Type: ACL; Schema: public; Owner: -
--

GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.ref_counters TO service_role;


--
-- Name: TABLE route_pricing; Type: ACL; Schema: public; Owner: -
--

GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.route_pricing TO service_role;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.route_pricing TO authenticated;


--
-- Name: TABLE subscriptions; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.subscriptions TO authenticated;
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.subscriptions TO service_role;


--
-- Name: TABLE trip_seat_map; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.trip_seat_map TO authenticated;
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.trip_seat_map TO service_role;


--
-- Name: TABLE trip_waitlist; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.trip_waitlist TO authenticated;
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.trip_waitlist TO service_role;


--
-- Name: TABLE zones; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.zones TO authenticated;
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.zones TO service_role;


--
-- Name: DEFAULT PRIVILEGES FOR SEQUENCES; Type: DEFAULT ACL; Schema: public; Owner: -
--

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT SELECT,USAGE ON SEQUENCES TO authenticated;


--
-- Name: DEFAULT PRIVILEGES FOR SEQUENCES; Type: DEFAULT ACL; Schema: public; Owner: -
--

ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON SEQUENCES TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON SEQUENCES TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON SEQUENCES TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;


--
-- Name: DEFAULT PRIVILEGES FOR FUNCTIONS; Type: DEFAULT ACL; Schema: public; Owner: -
--

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO postgres;


--
-- Name: DEFAULT PRIVILEGES FOR FUNCTIONS; Type: DEFAULT ACL; Schema: public; Owner: -
--

ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON FUNCTIONS TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON FUNCTIONS TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON FUNCTIONS TO service_role;


--
-- Name: DEFAULT PRIVILEGES FOR TABLES; Type: DEFAULT ACL; Schema: public; Owner: -
--

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLES TO service_role;


--
-- Name: DEFAULT PRIVILEGES FOR TABLES; Type: DEFAULT ACL; Schema: public; Owner: -
--

ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO service_role;


--
-- PostgreSQL database dump complete
--

\unrestrict pIGYJOL9qFiXsnfmlgk4bq5r0X0vQXTEQuHtnYVEEsLT0exkYuNmxGZSYDOPo1h

