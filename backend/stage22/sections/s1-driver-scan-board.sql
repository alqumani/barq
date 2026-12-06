-- s1 — Stage 22: driver_scan_board — the server-side ticket scan.
-- One call does what the owner ordered: verify the ticket ON THE
-- SERVER (tag recomputed here, caller must be THIS booking's driver),
-- board the passenger atomically, and return the confirmed details.
-- The boarding transition mirrors driver_mark_boarded (Stage 11 s2)
-- clause for clause; the scan path adds the tag check and is strict
-- about ownership (no admin bypass — the scanner must be the driver
-- of this booking, per the owner's ruling).

-- FNV-1a 32-bit, a plpgsql twin of js/app.js fnv1a() — valid because
-- every input here is ASCII (uuid app ids, digit phone numbers), where
-- UTF-16 code units and ascii() agree.
create or replace function public.barq_fnv1a(p_text text)
returns bigint language plpgsql immutable as $$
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

-- The 2-char base-36 check tag of ticketCheckOf(): (fnv % 1296) in
-- base 36, upper-case, zero-padded to 2.
create or replace function public.barq_ticket_tag(p_booking_app text, p_trip_app text, p_phone text)
returns text language plpgsql immutable as $$
declare
  v_n bigint := public.barq_fnv1a(coalesce(p_booking_app, '') || '|' || coalesce(p_trip_app, '') || '|' || coalesce(p_phone, '')) % 1296;
  v_digits text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
begin
  return substr(v_digits, (v_n / 36)::int + 1, 1) || substr(v_digits, (v_n % 36)::int + 1, 1);
end;
$$;

create or replace function public.driver_scan_board(p_booking text, p_check text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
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
revoke all on function public.driver_scan_board(text, text) from public, anon;
grant execute on function public.driver_scan_board(text, text) to authenticated;
revoke all on function public.barq_fnv1a(text) from public, anon;
revoke all on function public.barq_ticket_tag(text, text, text) from public, anon;
