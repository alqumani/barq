-- s2 — Stage 11 (Bundle 2, item ب3): the 'boarded' booking state —
-- «صعد الراكب» of IMG_0660's booking-status table — as a REAL
-- lifecycle step, not a display fake:
--
--     accepted --driver_mark_boarded--> boarded --complete_booking--> completed
--
-- Stage 10's contract deferred exactly this to Bundle 2: the ticket
-- verification (ب2) validated + displayed but never wrote. Now the
-- driver's «تأكيد صعود الراكب» (IMG_0652's driver function list)
-- writes it, through the guarded writer below.
--
-- Three objects in this section:
--   1. the bookings status CHECK widened with 'boarded' (the
--      Stage 9 s5 guarded pattern: locate the constraint through
--      the catalog, and REFUSE to install if any live row carries
--      a status outside the known set — fail loudly, never drop);
--   2. driver_mark_boarded — mirrors driver_mark_no_show (Stage 10
--      s1) clause for clause, minus the seat release (a boarded
--      passenger KEEPS his seat) and minus a notification (the
--      passenger is standing in front of the driver);
--   3. complete_booking re-issued (Stage 4 s7d body) with two
--      deltas: the source states gain 'boarded', and the completion
--      notification now also asks for the rating (ب4's post-trip
--      «طلب تقييم التجربة» — the rating UI already lives in
--      «حجوزاتي»; until now nothing ever asked).
--   4. cancel_booking re-issued (Stage 9 s3 body) with one delta
--      (ب4's cancellation notice, completed): the OTHER party is
--      notified. Until now a driver/admin cancellation told the
--      DRIVER (even when he was the canceller) and never told the
--      passenger. The passenger-facing text carries the owner's
--      cancellation reality: cancelling is always free, and a fare
--      already paid to the driver is settled by the administration.
--      'boarded' is deliberately NOT added to the cancellable set:
--      a passenger who has boarded is on the vehicle — the ride is
--      completed or the driver records the outcome; the owner's
--      cancel-anytime ruling governs bookings, not a trip in motion.
do $$
declare
  v_name text;
  v_bad text;
begin
  select string_agg(distinct status, ', ') into v_bad from public.bookings
   where status not in ('pending_quote','pending_dispatch','assigned','accepted',
                        'completed','cancelled','no_driver','awaiting_driver',
                        'no_show','expired','boarded');
  if v_bad is not null then
    raise exception 'bookings carry unknown statuses (fix before Stage 11 s2): %', v_bad;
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
                      'no_show','expired','boarded'));
end;
$$;

create or replace function public.driver_mark_boarded(p_booking text)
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
revoke all on function public.driver_mark_boarded(text) from public, anon;
grant execute on function public.driver_mark_boarded(text) to authenticated;

-- complete_booking re-issued (Stage 4 s7d body) with exactly two
-- deltas, marked (11-a) and (11-b). Everything else — per-seat
-- commission, the one cash fare record, the guarded points award,
-- the audit — is byte-identical to s7d.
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
  -- (11-a) 'boarded' joins 'accepted' as a completable source state.
  if v_b.status not in ('accepted', 'boarded') then raise exception 'not accepted'; end if;
  if v_b.driver_id <> v_uid and not public.is_admin() then raise exception 'not your booking'; end if;
  update public.bookings set status = 'completed' where id = v_b.id;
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
  -- (11-b) the completion notice now also requests the rating (ب4).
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

-- cancel_booking re-issued (Stage 9 s3 body) with exactly one delta,
-- marked (11): the cancellation notice reaches the OTHER party.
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
  if v_b.trip_id is not null and v_b.status in ('accepted', 'awaiting_driver') then
    update public.trips set seats_taken = greatest(seats_taken - v_b.seats, 0),
      status = case when status = 'full' then 'open' else status end where id = v_b.trip_id;
  end if;
  update public.bookings set status = 'cancelled' where id = v_b.id;
  -- (11) ب4: whoever did NOT cancel hears about it. The passenger
  -- text carries the owner's ruling (plan §8.1): cancelling is free
  -- at any time, and a fare already paid to the driver is settled
  -- by the administration — there is no in-app refund mechanism.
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
