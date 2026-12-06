-- s6 — Stage 13 (Bundle 3): the seat-release writers re-issued
-- with ONE shared delta, marked (13-h)/(13-i): the arithmetic
-- seats_taken update is replaced by trip_refresh_taken (s2).
--
-- Why this is small: occupancy is DERIVED from booking_seats +
-- booking status (s1/s2), so freeing a booking's seats needs no
-- seat bookkeeping in any writer — the status flip the writer
-- already performs IS the release, of exactly the seats and
-- exactly the span that booking held (a segment booking frees
-- its segment; the rest of the seat's spans stay sold). The only
-- scalar left to maintain is trips.seats_taken (the peak), and
-- the refresh must run AFTER the flip, so each body below swaps
-- the order of its two updates: booking first, refresh second.
-- On a stop-less trip the recomputed peak equals the old
-- arithmetic result exactly (s2's equivalence), so every
-- pre-Stage-13 behaviour — including the full→open reopening —
-- is preserved bit for bit.
--
--   cancel_booking        — Stage 11 s2 body + (13-h).
--   decline_trip_booking  — Stage 9 s3 body + (13-h).
--   driver_mark_no_show   — Stage 10 s1 body + (13-h).
--   complete_booking      — Stage 11 s2 body + (13-i): on a trip
--     WITH stops, completing a booking also refreshes — the
--     booking leaves the live set at completion, which is the
--     moment its seat frees for the trip's later legs (أ4's
--     resale). On a stop-less trip completion changes nothing,
--     exactly as before (the guard keeps it that way).
-- NOT re-issued, deliberately: admin_cancel_trip (the trip
-- itself is cancelled; its bookings' flips free the seats by
-- derivation and the trip leaves the board), the Stage 9 sweep
-- (it never touched seats_taken — a swept no_show's seats stop
-- counting in the trip_seat_map view by derivation; the scalar
-- on a departed trip is as stale as it always was, and the board
-- no longer offers the trip), approve_trip_booking and
-- driver_mark_boarded (no seat movement in either, before or
-- after this stage).
create or replace function public.cancel_booking(p_booking text)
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
  if v_b.status = 'cancelled' then
    return jsonb_build_object('booking_app_id', p_booking, 'status', 'cancelled', 'duplicate', true);
  end if;
  if v_b.status not in ('pending_dispatch', 'pending_quote', 'assigned', 'accepted', 'awaiting_driver') then raise exception 'not cancellable'; end if;
  if v_b.passenger_id <> v_uid and v_b.driver_id <> v_uid and not public.is_admin() then raise exception 'not your booking'; end if;
  update public.bookings set status = 'cancelled' where id = v_b.id;
  -- (13-h) the release: the flip above freed this booking's seats
  -- by derivation; the refresh restates the trip's peak.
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
revoke all on function public.cancel_booking(text) from public, anon;
grant execute on function public.cancel_booking(text) to authenticated;

create or replace function public.decline_trip_booking(p_booking text)
returns jsonb language plpgsql security definer set search_path = public as $$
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
  -- (13-h) the release, as in cancel_booking above.
  if v_b.trip_id is not null then
    perform public.trip_refresh_taken(v_b.trip_id);
  end if;
  insert into public.notifications (user_id, text)
  values (v_b.passenger_id, 'تعذّر تأكيد حجزك من سائق الرحلة — أُلغي الحجز ويمكنك اختيار رحلة أخرى.');
  perform public.log_audit(v_app, 'رفض سائق لحجز رحلة', 'booking', p_booking, '{}'::jsonb);
  return jsonb_build_object('booking_app_id', p_booking, 'status', 'cancelled', 'duplicate', false);
end;
$$;
revoke all on function public.decline_trip_booking(text) from public, anon;
grant execute on function public.decline_trip_booking(text) to authenticated;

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
  update public.bookings set status = 'no_show' where id = v_b.id;
  -- (13-h) the release, as in cancel_booking above — a no-show at
  -- an intermediate boarding point frees the seat for later legs.
  if v_b.trip_id is not null and v_b.status = 'accepted' then
    perform public.trip_refresh_taken(v_b.trip_id);
  end if;
  insert into public.notifications (user_id, text)
  values (v_b.passenger_id, 'سجّل سائق رحلتك عدم حضورك عند نقطة الصعود. إن كان هناك خطأ، تواصل مع الدعم.');
  perform public.log_audit(v_app, 'تسجيل عدم حضور راكب', 'booking', p_booking, '{}'::jsonb);
  return jsonb_build_object('booking_app_id', p_booking, 'status', 'no_show');
end;
$$;
revoke all on function public.driver_mark_no_show(text) from public, anon;
grant execute on function public.driver_mark_no_show(text) to authenticated;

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
  v_ref := public.insert_commission('passenger', p_booking, null, v_b.driver_id, v_comm);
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
