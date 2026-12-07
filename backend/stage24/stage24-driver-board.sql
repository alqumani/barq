-- Stage 24 (v60 + v61) — owner queue item 3: «لوحة السائق» +
-- commission exemption (reward) + BRK reference search (client-only,
-- Part A, v60) + «سجل المصروفات» the expense ledger (Part B item 7,
-- v61, owner decision 2026-12-07 «اه اعمل سجل مصروفات»).
--
-- TWO server object sets:
--   s1 (v60): driver_profiles.commission_exempt_until, the
--     driver_commission_exempt() helper, the admin-only
--     admin_set_commission_exemption() RPC, and the complete_booking /
--     deliver_parcel re-issues with the (24-a) exemption guard.
--   s2 (v61): the expenses table (admin-only RLS read, no client
--     writes) + the admin-only admin_add_expense /
--     admin_delete_expense RPCs — see sections/s2-expenses.sql.
-- Apply each section in the Supabase SQL Editor (one run each), then
-- verify with the read-only state query. Everything else in Part A
-- and Part B is client-only (js/app.js + index.html + css/style.css).

-- s1 — Stage 24 (v60, owner queue item 3, Part A): «لوحة السائق»
-- commission exemption as an admin reward + the two completion paths
-- that must honour it.
--
--   (24-a) A driver the admin exempts (reward) accrues NO platform
--     commission while the exemption is active — the ledger row is
--     SKIPPED, not zeroed, exactly like the private-booking rule
--     (Stage 18): a 0.00 row would still sit in the driver's ledger
--     as a phantom 'owed' debt. The exemption is a DATE on
--     driver_profiles (commission_exempt_until); a null date means
--     no exemption. complete_booking and deliver_parcel both check
--     the same helper, so a seat commission and a parcel commission
--     are treated identically. Past completions are never rewritten:
--     clearing an exemption only stops FUTURE accrual.
--   (24-b) admin_set_commission_exemption is the ONLY writer of the
--     column (admin-only RPC): it validates the date, audits, and
--     notifies the driver in-app. The client mirrors the server's
--     exempt_until, so the board and the server cannot disagree.
--   The driver board itself is client-only (adminDriverBoard):
--     name, vehicle, subscription status, the six actions — no trip
--     counts and no money figures anywhere on it, by the owner's rule.

alter table public.driver_profiles
  add column if not exists commission_exempt_until date;

-- (24-a) helper: is this driver exempt from platform commission today?
create or replace function public.driver_commission_exempt(p_driver uuid)
returns boolean language sql stable set search_path = public as $$
  select exists (
    select 1 from public.driver_profiles
    where user_id = p_driver
      and commission_exempt_until is not null
      and commission_exempt_until >= current_date
  );
$$;
revoke all on function public.driver_commission_exempt(uuid) from public, anon;
grant execute on function public.driver_commission_exempt(uuid) to authenticated;

-- (24-b) admin-only: set (or clear, with null) a driver's exemption.
create or replace function public.admin_set_commission_exemption(p_app_user_id text, p_until date)
returns jsonb language plpgsql security definer set search_path = public as $$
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
revoke all on function public.admin_set_commission_exemption(text, date) from public, anon;
grant execute on function public.admin_set_commission_exemption(text, date) to authenticated;

-- (24-a) complete_booking re-issued — the Stage 18 s1 body (the live
-- body: the Stage 13 s6 body + the (18-a) private guard) VERBATIM
-- apart from ONE marked delta, (24-a): the insert_commission call
-- is additionally guarded by the exemption helper. Nothing else
-- changes: signature, guards, duplicate return, (13-i) refresh, cash
-- fare row, points, notification, audit row.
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
revoke all on function public.complete_booking(text) from public, anon;
grant execute on function public.complete_booking(text) to authenticated;

-- (24-a) deliver_parcel re-issued — the Stage 4 s7c body (the live
-- body) VERBATIM apart from ONE marked delta, (24-a): the parcel
-- commission insert is guarded by the same exemption helper. A
-- delivered parcel by an exempt driver still records the fare and
-- notifies the sender; only the 0.50 ledger row is skipped, and
-- v_comm stays null — the same null commission_ref the audit row
-- and the return already carry.
create or replace function public.deliver_parcel(p_parcel text, p_code text)
returns jsonb language plpgsql security definer set search_path = public as $$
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
revoke all on function public.deliver_parcel(text, text) from public, anon;
grant execute on function public.deliver_parcel(text, text) to authenticated;

-- ============================================================
-- s2 — Stage 24 Part B (v61, item 7): «سجل المصروفات»
-- ============================================================

-- s2 — Stage 24 (v61, owner queue item 3, Part B, item 7): «سجل
-- المصروفات» — the platform's REAL expense ledger.
--
-- Owner decision 2026-12-07: «اه اعمل سجل مصروفات». Until now BARQ
-- had revenue reports but no expense record anywhere; this section
-- adds the ledger the reports (screen + PDF + Excel) now read, so
-- «الصافي» = platform revenue (commissions + collected subscriptions)
-- − recorded expenses for the same period.
--
--   (24-c) The expenses table: one row per platform expense —
--     amount (numeric, strictly positive), category (Arabic text,
--     validated against the SAME fixed list the client renders —
--     the codebase stores enum-like Arabic text directly, cf.
--     parcel categories), note, spent_on (the day the money was
--     spent — reports filter on it, not on created_at), recorded_by
--     (the caller's app id, resolved server-side, never client-sent).
--     app_id follows the entity convention of the other tables:
--     gen_random_uuid()::text, generated inside the inserting RPC.
--   (24-d) RLS: reads are admin-only (is_admin()); there are NO
--     client writes at all — the table is written ONLY through the
--     two admin RPCs below (security definer, is_admin() guard,
--     log_audit entry on every change).
--   (24-e) Deleting is a HARD delete, by the owner's standing
--     correction rule (deletion allowed, not void-only). The audit
--     row keeps the deleted expense's amount/category/date, so the
--     trail survives the row.
--   Money model untouched: expenses are the platform's OWN costs
--     (marketing, tech subscriptions, …). Passenger fares belong to
--     the drivers and are never expenses; no wallet is introduced.

create table if not exists public.expenses (
  id uuid primary key default gen_random_uuid(),
  app_id text unique not null,
  amount numeric not null check (amount > 0),
  category text not null,
  note text,
  spent_on date not null default current_date,
  recorded_by text,
  created_at timestamptz not null default now()
);

alter table public.expenses enable row level security;

-- (24-d) admin-only read; no write policies exist (RPCs only).
drop policy if exists expenses_admin_read on public.expenses;
create policy expenses_admin_read on public.expenses
  for select to authenticated using (public.is_admin());

revoke all on table public.expenses from public, anon;
grant select on table public.expenses to authenticated;

-- (24-c/d) the ONLY way an expense enters the ledger.
create or replace function public.admin_add_expense(p_amount numeric, p_category text, p_spent_on date, p_note text)
returns jsonb language plpgsql security definer set search_path = public as $$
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
revoke all on function public.admin_add_expense(numeric, text, date, text) from public, anon;
grant execute on function public.admin_add_expense(numeric, text, date, text) to authenticated;

-- (24-e) hard delete — the owner's standing correction rule.
create or replace function public.admin_delete_expense(p_app_id text)
returns jsonb language plpgsql security definer set search_path = public as $$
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
revoke all on function public.admin_delete_expense(text) from public, anon;
grant execute on function public.admin_delete_expense(text) to authenticated;
