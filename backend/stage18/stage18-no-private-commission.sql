-- BARQ Stage 18 — no platform commission on private bookings
-- (owner ruling 2026-12-06: «مافي عمولة حجز خاص»). Generated
-- file: the section under backend/stage18/sections/ is the paste
-- source of truth (run it verbatim). Idempotent: safe to re-run.
-- ONE server object: s1 re-issues complete_booking (the Stage 13
-- s6 body verbatim) with the single marked delta (18-a) — the
-- insert_commission call is skipped for private (whole-car)
-- bookings, so a completed private booking accrues ZERO platform
-- commission and its flat fare stays the driver's in full.
-- No client change accompanies this stage.

-- s1 — Stage 18 (no commission on private bookings):
-- complete_booking re-issued — the Stage 13 s6 body (the live
-- body: the Stage 11 s2 boarded-acceptance body + the (13-i)
-- seat-refresh delta) VERBATIM apart from ONE marked delta,
-- (18-a). Nothing else changes: the signature, the guards, the
-- idempotent duplicate return, the (13-i) refresh, the cash fare
-- row, the points award, the passenger notification and the
-- audit row are all exactly as in Stage 13 s6.
--
--   (18-a) Owner ruling 2026-12-06: «مافي عمولة حجز خاص» — a
--     private (whole-car) booking carries NO platform commission.
--     Stage 12 shipped private bookings through the unchanged
--     complete_booking path, so a completed private booking
--     accrued commission_per_passenger x seats (0.50 x 4 = 2.00
--     JOD) — a default the Stage 12 contract §2 flagged and its
--     test W3 pinned. The ruling supersedes that default: the
--     flat fare (settings.private_booking_price) is the driver's
--     in full. The delta guards the insert_commission call with
--     `if not v_b.is_private`: the ledger row is SKIPPED, not
--     zeroed — a 0.00 row would still sit in the driver's ledger
--     and in the admin commissions register with status 'owed',
--     a phantom debt the ruling says does not exist (every sum
--     is 0 either way; the row itself is the misrepresentation).
--     Skipping is safe: v_ref stays null, and null is already a
--     first-class outcome of this body — insert_commission
--     returns null when a commission row already exists, and
--     both of v_ref's consumers (the audit detail and the
--     return value) already carry null in that case today.
--     v_comm is still computed above the guard; it feeds only
--     this call. bookings.is_private is boolean NOT NULL
--     DEFAULT false (Stage 12 s1), so the guard is exact for
--     every row. Points are NOT touched by the ruling: a
--     private booking's passenger still earns points_per_trip,
--     exactly as before.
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
  if not v_b.is_private then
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
