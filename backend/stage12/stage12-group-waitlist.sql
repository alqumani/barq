-- BARQ Stage 12 — group booking + trip waitlist (app v44). Generated
-- file: the sections under backend/stage12/sections/ are the paste
-- source of truth (run them verbatim, in filename order). Idempotent:
-- safe to re-run. The two owner-approved additions (plan §8 Q4/Q5 as
-- amended §9): (A) book_trip_private — a whole-car booking at the
-- flat admin-editable settings.private_booking_price (default
-- 15 JOD); (B) trip_waitlist + join/leave + the state-derived
-- run_waitlist_notifications pass. Money model, the seat cap,
-- masking, the auth screens and identity: untouched. See
-- CONTRACT.md.

-- s1 — Stage 12 (group booking + waitlist): the settings + column
-- groundwork.
--
--   settings.private_booking_price — the owner's ruling
--     (2026-12-06 14:40, amended 14:46): a customer booking the
--     WHOLE car for himself pays a flat 15 JOD — NOT 4 × the seat
--     fare (the owner's first formulation) and NOT a per-seat
--     computation. It is an admin-editable settings value like
--     every other price knob (the owner edits prices at any time),
--     defaulting to 15.00. Enforced server-side in
--     book_trip_private (s2) — the client only displays it.
--
--   bookings.is_private — marks a booking row as a whole-car
--     private booking (s2). A display + reporting flag: the row is
--     otherwise an ordinary trip booking (seats = the trip's
--     seats_total, the usual status lifecycle, the usual payment
--     handshake, the usual commission path in complete_booking).
--
-- public_config is re-issued with private_booking_price added to
-- its select list (DROP + CREATE, the Stage 9 s1 pattern — CREATE
-- OR REPLACE VIEW cannot reorder/extend columns safely, 42P16).
-- The view remains the ONLY public channel; CliQ columns stay out.
alter table public.settings add column if not exists private_booking_price numeric not null default 15
  check (private_booking_price >= 0);
alter table public.bookings add column if not exists is_private boolean not null default false;

drop view if exists public.public_config;
create view public.public_config
  with (security_invoker = false) as
select id, base_fare, subzone_surcharge, outside_surcharge, geo_mode,
       commission_per_passenger, commission_per_parcel, commission_collection,
       subscription_price, welcome_points, points_per_trip, viability_min_seats,
       parcel_size_factors, distance_tiers,
       booking_mode, booking_expiry_grace_minutes, acceptance_timeout_minutes,
       max_passenger_seats, faq_items, onboarding_slides,
       booking_close_minutes, private_booking_price,
       updated_at
  from public.settings;

notify pgrst, 'reload schema';

-- s2 — Stage 12: book_trip_private — the whole-car group booking
-- (owner ruling 2026-12-06, plan §8 Q4 as amended §9: BUILD it,
-- flat 15 JOD from settings.private_booking_price, s1).
--
-- The body mirrors book_trip_seats (Stage 11 s3 — the live seats
-- writer) clause for clause: the same profile/suspension gates,
-- the same client_key idempotency, the same trip row lock, the
-- same driver-suspension refusal, the same booking_close_minutes
-- window (11-a), the same booking_mode split (instant → 'accepted'
-- with contacts filled; driver_approval → 'awaiting_driver' with
-- contacts NULL until approve_trip_booking reveals them — the
-- Stage 9 masking rule applies to a private booking exactly as to
-- a seat booking), the same CliQ payment row, and the same
-- confirmation notices (11-b), reworded for the private booking.
-- The deltas, all deliberate and marked (12-*):
--
--   (12-a) THE WHOLE CAR: the booking takes seats = the trip's
--     seats_total (publish_trip already enforces seats_total ≤
--     the settings seat cap), and it is only possible while the
--     car is COMPLETELY empty — seats_taken must be 0, else
--     'not empty'. A private booking on a partially-booked trip
--     would strand the passengers already aboard; the honest
--     answer is a refusal, never a displacement. On success the
--     trip's seats_taken becomes seats_total and the trip flips
--     to 'full' — every other flow (board, book_trip_seats,
--     waitlist) sees an ordinary full trip.
--   (12-b) THE PRICE: settings.private_booking_price, flat —
--     never seats × route fare. The frozen snapshot carries
--     kind 'private' with the route fare recorded for reference
--     (fareTotal/total are the flat price; geoCharge 0 — the
--     flat price is the whole price).
--   (12-c) bookings.is_private = true (s1) so every surface can
--     label the booking «حجز خاص — السيارة كاملة».
--
-- Commission: NOT decided here — deliberately. complete_booking
-- (unchanged) computes commission_per_passenger × booking.seats
-- for every completed trip booking, and a private booking's seats
-- ARE seats_total, so completing one accrues
-- commission_per_passenger × seats_total (0.50 × 4 = 2.00 at the
-- shipped values) through the existing path. See CONTRACT §2.
create or replace function public.book_trip_private(p_trip text, p_pay text, p_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_trip record; v_bid uuid; v_aid text; v_pm text;
  v_mode text; v_close int; v_private numeric; v_price jsonb; v_status text;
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
  -- the booking close window, identical to book_trip_seats (11-a).
  if coalesce(v_close, 0) > 0 and v_trip.trip_at > now()
     and v_trip.trip_at <= now() + make_interval(mins => v_close) then
    raise exception 'booking closed';
  end if;
  -- (12-a) the whole car, only while it is completely empty.
  if v_trip.seats_taken > 0 then raise exception 'not empty'; end if;
  v_pm := coalesce(p_pay, 'cash');
  if v_pm not in ('cash', 'cliq') then raise exception 'bad pay'; end if;
  -- (12-b) the flat private price (s1), frozen into the snapshot.
  v_private := coalesce(v_private, 15);
  v_price := jsonb_build_object('kind', 'private',
    'routeFare', public.barq_route_fare(v_trip.from_center, v_trip.to_center),
    'seats', v_trip.seats_total, 'fareTotal', v_private, 'geoCharge', 0,
    'total', v_private, 'requiresQuote', false, 'currency', 'JOD');
  v_aid := gen_random_uuid()::text;
  v_status := case when coalesce(v_mode, 'instant') = 'driver_approval' then 'awaiting_driver' else 'accepted' end;
  update public.trips set seats_taken = seats_total, status = 'full' where id = v_trip.id;
  insert into public.bookings (passenger_id, driver_id, trip_id, from_center, to_center,
    trip_at, seats, status, payment_method, payment_status,
    price_snapshot, app_id, client_key, passenger_name, passenger_phone, is_private)
  values (v_uid, v_trip.driver_id, v_trip.id, v_trip.from_center, v_trip.to_center,
    v_trip.trip_at, v_trip.seats_total, v_status, v_pm,
    case when v_pm = 'cliq' then 'pending_driver_confirmation' else null end,
    v_price, v_aid, p_key,
    case when v_status = 'accepted' then (select name from public.users where id = v_uid) else null end,
    case when v_status = 'accepted' then (select phone from public.users where id = v_uid) else null end,
    true)
  returning id into v_bid;
  if v_pm = 'cliq' then
    perform public.insert_payment_row('booking', v_aid, v_uid, v_trip.driver_id,
      v_private, 'cliq', 'pending_driver_confirmation', 'passenger_to_driver');
  end if;
  -- the confirmation notices (11-b), private wording.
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
    'total', v_private, 'seats_taken', v_trip.seats_total, 'status', v_status);
end;
$$;
revoke all on function public.book_trip_private(text, text, text) from public, anon;
grant execute on function public.book_trip_private(text, text, text) to authenticated;

-- s3 — Stage 12: trip_waitlist — the waiting list for a full
-- published trip (owner ruling 2026-12-06, plan §8 Q5: BUILD it,
-- notify when a seat frees).
--
-- One row per (passenger, trip) queue entry. Lifecycle:
--   waiting  --(run_waitlist_notifications finds seats)--> notified
--   waiting/notified --(the passenger books the trip)--> booked
--   waiting/notified --(leave_waitlist)--> left
--   waiting/notified --(trip cancelled / departed)--> expired
-- 'booked', 'left' and 'expired' are terminal; joining again after
-- leaving creates a NEW row (the partial unique index below only
-- constrains the ACTIVE states, so history is kept, never faked).
--
-- Reads follow the Stage 4 RLS shape: the passenger reads his own
-- entries; the trip's driver reads the entries on HIS trips (his
-- next-trip screen shows the queue length); the admin reads all.
-- There are NO insert/update/delete policies — every write goes
-- through the SECURITY DEFINER RPCs (s4/s5), so a direct REST
-- write is a 403, exactly like bookings/parcels.
create table if not exists public.trip_waitlist (
  id uuid primary key default gen_random_uuid(),
  app_id text not null unique,
  trip_id uuid not null references public.trips (id),
  passenger_id uuid not null references public.users (id),
  seats int not null check (seats >= 1),
  status text not null default 'waiting'
    check (status in ('waiting', 'notified', 'booked', 'left', 'expired')),
  created_at timestamptz not null default now(),
  notified_at timestamptz,
  notified_seats_taken int
);
create index if not exists idx_trip_waitlist_trip
  on public.trip_waitlist (trip_id, status, created_at);
create unique index if not exists idx_trip_waitlist_active
  on public.trip_waitlist (trip_id, passenger_id)
  where status in ('waiting', 'notified');

alter table public.trip_waitlist enable row level security;
drop policy if exists trip_waitlist_read on public.trip_waitlist;
create policy trip_waitlist_read on public.trip_waitlist
  for select to authenticated
  using (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    left join public.trips t on t.id = trip_waitlist.trip_id
    where p.id = auth.uid()
      and (u.id = trip_waitlist.passenger_id or u.id = t.driver_id)));
revoke all on table public.trip_waitlist from anon;
revoke insert, update, delete on table public.trip_waitlist from authenticated;
grant select on table public.trip_waitlist to authenticated;

comment on table public.trip_waitlist is
  'Stage 12: the per-trip waiting list. Writes only via join_waitlist / leave_waitlist / run_waitlist_notifications (SECURITY DEFINER); reads: own entries, the trip driver, admin.';

-- s4 — Stage 12: the waitlist writers — join_waitlist /
-- leave_waitlist. Both mirror the guarded-RPC pattern of the
-- booking writers (profile + suspension gates, row locks,
-- idempotent duplicates, audit).
--
-- join_waitlist(p_trip, p_seats): the queue is for passengers who
-- CANNOT book right now. The guards say exactly that:
--   * the trip must be a live published trip (open/full, future);
--   * the caller may not be the trip's own driver;
--   * p_seats must be within the settings seat cap;
--   * if the requested seats ARE available, the answer is
--     'seats available' — book them, don't queue for them;
--   * a caller already holding a live booking on the trip is
--     'already booked', not a queue entry;
--   * a caller already in the queue gets his existing entry back
--     (duplicate) — the partial unique index (s3) makes a second
--     active entry impossible anyway.
-- The return carries the caller's 1-based FIFO position among the
-- trip's active entries.
create or replace function public.join_waitlist(p_trip text, p_seats int)
returns jsonb language plpgsql security definer set search_path = public as $$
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
revoke all on function public.join_waitlist(text, int) from public, anon;
grant execute on function public.join_waitlist(text, int) to authenticated;

-- leave_waitlist(p_trip): the caller gives up his queue place.
-- Idempotent: leaving twice returns the terminal state as a
-- duplicate; never having joined is the only refusal.
create or replace function public.leave_waitlist(p_trip text)
returns jsonb language plpgsql security definer set search_path = public as $$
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
revoke all on function public.leave_waitlist(text) from public, anon;
grant execute on function public.leave_waitlist(text) to authenticated;

-- s5 — Stage 12: run_waitlist_notifications — the waitlist pass.
--
-- WHY A PASS, NOT HOOKS IN THE RELEASE WRITERS: seats free up in
-- several places (cancel_booking, driver_mark_no_show,
-- decline_trip_booking, the sweep's transitions). Re-issuing every
-- one of them to add a notify call would touch four guarded money
-- writers for a display concern — and the NEXT release path would
-- silently miss the hook. This pass instead derives everything
-- from CURRENT STATE (the Stage 9 s4/s5 maintenance pattern: any
-- authenticated caller, idempotent, client-triggered on load with
-- the same 10-minute throttle as run_phase1_maintenance /
-- sweep_booking_states / run_booking_reminders). A release can be
-- DELAYED by the throttle, never MISSED: whenever any client next
-- opens the app, the pass sees the freed seats and the queue as
-- they are. The cancelling passenger's own client also calls it
-- immediately after his cancel succeeds.
--
-- The pass does three things, in order:
--   1. EXPIRE: active entries whose trip is no longer a live
--      future published trip (cancelled/done/departed) → 'expired'.
--      No notification — there is nothing to book.
--   2. RECONCILE: active entries whose passenger now holds a live
--      booking on the trip (accepted / awaiting_driver / assigned
--      / boarded) → 'booked'. No notification — he already has his
--      seats; this just closes his queue place.
--   3. NOTIFY: per live trip, walk the 'waiting' entries in strict
--      FIFO order (created_at, id). The notification budget is the
--      trip's free seats MINUS the seats of entries already
--      'notified' and still unbooked (a notified passenger may
--      still claim them). An entry is notified only if its full
--      request fits the remaining budget; the walk STOPS at the
--      first entry that does not fit — queue order is never
--      skipped. Notifying flips the entry to 'notified' and stamps
--      notified_at + notified_seats_taken (the trip's seats_taken
--      at that moment) — the status flip IS the dedupe: an entry
--      is notified at most once per queue place.
--
-- A notification is an ALERT, not a reservation: no seats are held
-- for the notified passenger, and booking stays first-come-first-
-- served on the board (the notification text says so). Holding
-- seats would need a claim-window value the owner has not set;
-- inventing one is not this stage's call.
create or replace function public.run_waitlist_notifications()
returns jsonb language plpgsql security definer set search_path = public as $$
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

  -- 1. expire stale entries (trip gone or departed)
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

  -- 2. reconcile: the passenger booked the trip himself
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

  -- 3. notify, per trip, strict FIFO against the free-seat budget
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
      if w.seats > v_budget then exit; end if; -- strict FIFO: never skip the head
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
revoke all on function public.run_waitlist_notifications() from public, anon;
grant execute on function public.run_waitlist_notifications() to authenticated;
