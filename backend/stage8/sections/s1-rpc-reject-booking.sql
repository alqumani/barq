-- s1 — Stage 8 (audit M1): reject_booking no longer trusts the client's
-- p_no_driver flag. The Stage 6 s7 body let ANY eligible driver pass
-- p_no_driver = true and move ANY pending_dispatch booking — including
-- one never offered to him — straight to the terminal 'no_driver'
-- state, even while other eligible drivers had never seen it: a
-- one-call denial of service against the whole dispatch pool.
--
-- The new body is the Stage 6 s7 text with ONE change of logic: the
-- outcome is computed SERVER-SIDE. The caller is appended to
-- tried_driver_ids (as before), and the booking becomes 'no_driver'
-- ONLY when no other work-eligible driver remains untried — where
-- "work-eligible" is the server's own gate, the same primitives the
-- accept path uses: public.driver_can_work() (approved profile +
-- active account + active subscription) AND the driver's accepting
-- toggle on. The passenger himself never counts as a remaining
-- driver. In every other case the booking returns to
-- 'pending_dispatch' and stays claimable. The passenger notification
-- still fires only on a real no_driver outcome.
--
-- The p_no_driver parameter is KEPT in the signature (the shipped
-- clients send it, and the cutover must not break them) but is now
-- IGNORED — it is a vestigial client hint, never a decision input.
-- An admin who needs to force-close a request uses the existing
-- admin paths (cancel), not this RPC.
create or replace function public.reject_booking(p_booking text, p_no_driver boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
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
  -- The caller's rejection is recorded first; the outcome is then a
  -- pure function of server state (p_no_driver is deliberately unused).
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
revoke all on function public.reject_booking(text, boolean) from public, anon;
grant execute on function public.reject_booking(text, boolean) to authenticated;
