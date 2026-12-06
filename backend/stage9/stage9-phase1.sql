-- BARQ Stage 9 — PRD Phase 1 (app v41). Generated file: the sections
-- under backend/stage9/sections/ are the paste source of truth (run
-- them one/two at a time, verbatim, in filename order). Idempotent:
-- safe to re-run. s1 adds the Phase 1 settings keys (booking_mode,
-- booking_expiry_grace_minutes, acceptance_timeout_minutes = 0,
-- max_passenger_seats = 4, faq_items, onboarding_slides), re-issues
-- public_config with them, and adds users.onboarded_at (backfilled
-- for existing users); s2 creates bookings_pool and removes the
-- bookings pool clause (passenger contacts hidden pre-acceptance —
-- owner ruling 2026-12-06 #3); s3 branches book_trip_seats on
-- booking_mode, adds approve/decline_trip_booking and re-issues
-- cancel_booking for the new awaiting state; s4 adds
-- run_phase1_maintenance (subscription + document expiry alerts);
-- s5 widens the bookings status CHECK (no_show/expired) and adds
-- sweep_booking_states (acceptance-timeout hook, inert at 0);
-- s6 adds the needs_completion driver state + resubmission +
-- mark_onboarded; s7 makes the subscription states explicit
-- (trial/suspended/cancelled) and re-issues driver_can_work + the
-- Stage 5 subscription RPCs trial-aware; s8 enforces the seat cap
-- from settings (publish_trip / request_booking re-issues + the
-- vehicles capacity guard). Money model and pricing: untouched.

-- s1 — Stage 9 (PRD Phase 1): the settings leftovers of PRD §22/§28,
-- the onboarding flag, and the public_config re-issue that carries
-- the new keys to every signed-in client.
--
-- New settings keys (all on the single settings row, id = 1):
--   booking_mode                  'instant' (today's behaviour) or
--                                 'driver_approval' — PRD §6.6/§28.2,
--                                 consumed by book_trip_seats (s3).
--   booking_expiry_grace_minutes  grace after trip time before the
--                                 sweep (s5) expires a pool booking /
--                                 marks an accepted one no_show.
--   acceptance_timeout_minutes    PRD §28.8 hook: 0 = DISABLED (the
--                                 owner's value is still open — the
--                                 mechanism ships, no behaviour is
--                                 enabled by this stage).
--   max_passenger_seats           owner rule 2026-12-06 10:47: a BARQ
--                                 vehicle carries at most 4 PASSENGER
--                                 seats; the cap is an admin-editable
--                                 setting, never a hard-coded constant
--                                 (enforced server-side in s3/s8).
--   faq_items                     PRD §11.8: the help FAQ content,
--                                 edited from the admin settings form.
--   onboarding_slides             PRD §11.1 items 1–2: the 3 intro
--                                 slides for a brand-new user.
-- public_config is re-issued with the new keys added to its select
-- list (the view remains the ONLY public channel; CliQ columns stay
-- out, exactly as Stage 2 designed).
--
-- users.onboarded_at: the "intro seen" flag lives on the user's own
-- row (PRD §11.1). Existing users are backfilled at cutover so ONLY
-- accounts registered after this stage ever see the intro; the flag
-- is set through mark_onboarded() (s6), never by direct client write.
alter table public.settings add column if not exists booking_mode text not null default 'instant'
  check (booking_mode in ('instant', 'driver_approval'));
alter table public.settings add column if not exists booking_expiry_grace_minutes int not null default 60
  check (booking_expiry_grace_minutes >= 0);
alter table public.settings add column if not exists acceptance_timeout_minutes int not null default 0
  check (acceptance_timeout_minutes >= 0);
alter table public.settings add column if not exists max_passenger_seats int not null default 4
  check (max_passenger_seats >= 1);
alter table public.settings add column if not exists faq_items jsonb not null default '[]'::jsonb;
alter table public.settings add column if not exists onboarding_slides jsonb not null default '[]'::jsonb;

-- Seed the FAQ + intro content ONLY where the admin has not already
-- written his own (an empty array is the "not yet edited" state).
update public.settings set faq_items = '[
  {"q":"كيف أحجز مقعداً في رحلة؟","a":"من «الرحلات المتاحة» اختر الرحلة المناسبة وعدد المقاعد ثم أكّد الحجز — يظهر لك السعر كاملاً قبل التأكيد، ولا يتغير بعد الحجز."},
  {"q":"كيف أدفع أجرة رحلتي؟","a":"تدفع للسائق مباشرة: نقداً، أو عبر CliQ إلى اسم CliQ الخاص بالسائق نفسه (يظهر لك بعد قبول الطلب)، ويؤكد السائق الاستلام من شاشته. المنصة لا تستلم أجور الرحلات."},
  {"q":"ما خدمة الأمانات؟","a":"إرسال طرد مع سائق معتمد بين المراكز. يصلك رمزان: رمز استلام ورمز تسليم — ولا تُسلَّم أمانتك للمستلم إلا برمز التسليم الذي تعطيه له."},
  {"q":"كيف أصبح سائقاً في برق؟","a":"من «القائمة» اختر «التقديم كسائق» وارفع وثائقك وبيانات مركبتك. بعد اعتماد الإدارة وتفعيل الاشتراك الشهري (10 د.أ) تبدأ باستقبال الحجوزات ونشر الرحلات."},
  {"q":"كيف ألغي حجزي؟","a":"من «حجوزاتي» يمكنك إلغاء أي حجز لم يكتمل بعد، ويعود المقعد متاحاً فوراً إن كان حجزاً على رحلة منشورة."}
]'::jsonb where id = 1 and faq_items = '[]'::jsonb;

update public.settings set onboarding_slides = '[
  {"title":"مرحباً بك في برق","text":"رحلات مجدولة بين محافظات الأردن بأسعار ثابتة تعرفها كاملة قبل أن تحجز."},
  {"title":"احجز مقعدك بثوانٍ","text":"تصفح الرحلات المتاحة، اختر الموعد وعدد المقاعد، وادفع لسائقك مباشرة — نقداً أو عبر CliQ."},
  {"title":"أماناتك تصل بأمان","text":"أرسل أمانة مع سائق معتمد وتابعها خطوة بخطوة حتى التسليم برمز تحقق خاص بك."}
]'::jsonb where id = 1 and onboarding_slides = '[]'::jsonb;

drop view if exists public.public_config;
create view public.public_config
  with (security_invoker = false) as
select id, base_fare, subzone_surcharge, outside_surcharge, geo_mode,
       commission_per_passenger, commission_per_parcel, commission_collection,
       subscription_price, welcome_points, points_per_trip, viability_min_seats,
       parcel_size_factors, distance_tiers,
       booking_mode, booking_expiry_grace_minutes, acceptance_timeout_minutes,
       max_passenger_seats, faq_items, onboarding_slides,
       updated_at
  from public.settings;

alter table public.users add column if not exists onboarded_at timestamptz;
-- Cutover backfill: everyone who already has an account has "seen"
-- the product; the intro is for accounts created after this stage.
update public.users set onboarded_at = now() where onboarded_at is null;

notify pgrst, 'reload schema';


-- s2 — Stage 9 (PRD Phase 1, item 1.1): passenger contact data stops
-- reaching drivers BEFORE acceptance (owner ruling 2026-12-06 #3,
-- adopting PRD §5.6; it supersedes the 2026-12-04 "numbers always
-- visible" call for the pre-acceptance stage only — after acceptance
-- the parties see each other's data exactly as before).
--
-- The leak is structural, the same shape Stage 8 closed for parcels
-- (audit L4): bookings.passenger_name / passenger_phone are columns
-- of the row itself, and the Stage 6 s6 read policy carries a POOL
-- CLAUSE — any approved driver reads the FULL row of any unassigned
-- pending_dispatch booking. (Today request_booking leaves both
-- columns NULL, so the live exposure is latent; any future writer
-- that fills them — or the driver_approval branch in s3 — would
-- broadcast them instantly. This section closes the structure.)
--
-- Two moves, together, mirroring Stage 8 s6 exactly:
--   1. The bookings table policy loses its pool clause (Stage 4
--      parties shape + the Stage 6 staff widening kept): a driver's
--      direct table reads now return only bookings he is a party to
--      (his own as passenger, or assigned/accepted to him).
--   2. A dedicated pool view, public.bookings_pool, becomes the ONLY
--      pre-acceptance read. It exposes every column the driver's
--      incoming list needs (route, time, seats, frozen price,
--      pickup/delivery points, immediate flag...) and omits
--      passenger_name / passenger_phone ENTIRELY — they are not
--      columns of the view, so no client of any kind can read them
--      before acceptance. The view runs as its owner (the default —
--      security_invoker is NOT set) so the bookings RLS does not
--      re-filter it; the gate is the view's own WHERE plus the
--      authenticated-only grant. The WHERE admits exactly two sets:
--        (a) the open pool: driver_id is null, status =
--            'pending_dispatch', caller is an approved driver;
--        (b) designated awaiting-approval rows (s3's driver_approval
--            mode): status = 'awaiting_driver' AND the row's driver
--            is the CALLER himself — masked for him too, until he
--            approves (approve_trip_booking fills the contact
--            columns and flips the status; from then on he reads
--            the full row from the table as a party).
--      pending_quote rows stay OUT of the pool, as today (no price
--      yet — the admin quote returns them to pending_dispatch).
create or replace view public.bookings_pool as
select b.id, b.app_id, b.client_key, b.passenger_id, b.driver_id, b.trip_id,
       b.from_center, b.to_center, b.pickup_zone_id, b.dropoff_zone_id,
       b.pickup_path, b.delivery_path, b.pickup_locality, b.delivery_locality,
       b.pickup_address, b.pickup_type, b.trip_at, b.seats, b.status,
       b.payment_method, b.payment_status, b.price_snapshot, b.tried_driver_ids,
       b.driver_name, b.rating, b.immediate, b.requires_quote,
       b.payment_passenger_marked_at, b.payment_driver_confirmed_at
from public.bookings b
where (b.driver_id is null and b.status = 'pending_dispatch' and public.is_driver())
   or (b.status = 'awaiting_driver' and b.driver_id = (
         select u.id from public.profiles p
         join public.users u on u.app_user_id = p.app_user_id
         where p.id = auth.uid()));

comment on view public.bookings_pool is
  'Stage 9 (PRD §5.6, owner ruling 2026-12-06 #3): the driver pre-acceptance read for bookings — the open pending_dispatch pool plus the caller''s own awaiting_driver rows. passenger_name/passenger_phone are NOT columns of this view; contact data reaches a driver only after acceptance, via the bookings table row he is a party to.';

revoke all on public.bookings_pool from anon;
grant select on public.bookings_pool to authenticated;

alter table public.bookings enable row level security;
drop policy if exists bookings_read_parties_admin on public.bookings;
create policy bookings_read_parties_admin on public.bookings
  for select to authenticated
  using (public.is_admin() or public.is_staff() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and (u.id = bookings.passenger_id or u.id = bookings.driver_id)));
revoke all on table public.bookings from anon;
revoke insert, update, delete on table public.bookings from authenticated;

notify pgrst, 'reload schema';


-- s3 — Stage 9 (PRD Phase 1, item 1.3): one admin setting chooses the
-- platform booking mode (PRD §6.6's "important rule", §28 item 2):
--   'instant'         — today's behaviour, byte for byte: a seat
--                       booking on a published trip is 'accepted' at
--                       once, contacts already revealed (the trip
--                       driver is the counterparty by construction).
--   'driver_approval' — the booking is created 'awaiting_driver',
--                       designated to the TRIP's driver (driver_id =
--                       the trip driver) with the seats RESERVED
--                       (seats_taken incremented, same atomic lock),
--                       and passenger_name/passenger_phone left NULL
--                       in the row. The designated driver reads it
--                       MASKED through bookings_pool (s2, branch b)
--                       until HE approves: approve_trip_booking
--                       fills the contact columns from the passenger
--                       record and flips the status to 'accepted' —
--                       the reveal happens at acceptance, server-side
--                       (owner ruling 2026-12-06 #3). Declining (or
--                       the passenger cancelling) releases the seats.
-- book_trip_seats below is the Stage 4 s5b body with exactly three
-- changes: (1) the seat ceiling reads settings.max_passenger_seats
-- (owner rule 2026-12-06 10:47 — no hard-coded 4), (2) the mode
-- branch on the inserted status + contact columns, (3) the return
-- gains the created status. Pricing is untouched (barq_price_trip
-- as before; the platform-fixed fare model is unchanged).
create or replace function public.book_trip_seats(p_trip text, p_seats int, p_pay text, p_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_trip record; v_price jsonb; v_bid uuid; v_aid text; v_taken int; v_pm text;
  v_mode text; v_cap int; v_status text;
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
  select booking_mode, max_passenger_seats into v_mode, v_cap from public.settings where id = 1;
  v_cap := coalesce(v_cap, 4);
  if p_seats is null or p_seats < 1 or p_seats > v_cap then raise exception 'seats out of range'; end if;
  if v_trip.seats_taken + p_seats > v_trip.seats_total then raise exception 'full'; end if;
  v_pm := coalesce(p_pay, 'cash');
  if v_pm not in ('cash', 'cliq') then raise exception 'bad pay'; end if;
  v_price := public.barq_price_trip(v_trip.from_center, v_trip.to_center, p_seats, null, null, null, null);
  v_taken := v_trip.seats_taken + p_seats;
  v_aid := gen_random_uuid()::text;
  v_status := case when coalesce(v_mode, 'instant') = 'driver_approval' then 'awaiting_driver' else 'accepted' end;
  update public.trips set seats_taken = v_taken,
    status = case when v_taken >= seats_total then 'full' else 'open' end where id = v_trip.id;
  insert into public.bookings (passenger_id, driver_id, trip_id, from_center, to_center,
    trip_at, seats, status, payment_method, payment_status,
    price_snapshot, app_id, client_key, passenger_name, passenger_phone)
  values (v_uid, v_trip.driver_id, v_trip.id, v_trip.from_center, v_trip.to_center,
    v_trip.trip_at, p_seats, v_status, v_pm,
    case when v_pm = 'cliq' then 'pending_driver_confirmation' else null end,
    v_price, v_aid, p_key,
    case when v_status = 'accepted' then (select name from public.users where id = v_uid) else null end,
    case when v_status = 'accepted' then (select phone from public.users where id = v_uid) else null end)
  returning id into v_bid;
  if v_pm = 'cliq' then
    perform public.insert_payment_row('booking', v_aid, v_uid, v_trip.driver_id,
      (v_price->>'total')::numeric, 'cliq', 'pending_driver_confirmation', 'passenger_to_driver');
  end if;
  perform public.log_audit(v_app, 'حجز مقاعد', 'booking', v_aid,
    jsonb_build_object('trip', p_trip, 'seats', p_seats, 'mode', coalesce(v_mode, 'instant')));
  return jsonb_build_object('booking_app_id', v_aid, 'booking_id', v_bid, 'duplicate', false,
    'total', (v_price->>'total')::numeric, 'seats_taken', v_taken, 'status', v_status);
end;
$$;
revoke all on function public.book_trip_seats(text, int, text, text) from public, anon;
grant execute on function public.book_trip_seats(text, int, text, text) to authenticated;

-- approve_trip_booking: the designated trip driver approves an
-- 'awaiting_driver' booking. THIS is the reveal moment: the contact
-- columns are filled from the passenger's users row in the same
-- transaction that flips the status, so no read path can ever see
-- them earlier. Idempotent for the driver who already approved.
create or replace function public.approve_trip_booking(p_booking text)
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
revoke all on function public.approve_trip_booking(text) from public, anon;
grant execute on function public.approve_trip_booking(text) to authenticated;

-- decline_trip_booking: the designated driver (or admin) declines an
-- awaiting booking; the reserved seats return to the trip in the
-- same transaction and the passenger is notified.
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
  if v_b.trip_id is not null then
    update public.trips set seats_taken = greatest(seats_taken - v_b.seats, 0),
      status = case when status = 'full' then 'open' else status end where id = v_b.trip_id;
  end if;
  update public.bookings set status = 'cancelled' where id = v_b.id;
  insert into public.notifications (user_id, text)
  values (v_b.passenger_id, 'تعذّر تأكيد حجزك من سائق الرحلة — أُلغي الحجز ويمكنك اختيار رحلة أخرى.');
  perform public.log_audit(v_app, 'رفض سائق لحجز رحلة', 'booking', p_booking, '{}'::jsonb);
  return jsonb_build_object('booking_app_id', p_booking, 'status', 'cancelled', 'duplicate', false);
end;
$$;
revoke all on function public.decline_trip_booking(text) from public, anon;
grant execute on function public.decline_trip_booking(text) to authenticated;

-- cancel_booking re-issued (Stage 5 s5 body) with 'awaiting_driver'
-- added to the cancellable statuses and to the seat-release set —
-- an awaiting booking holds reserved seats exactly like an accepted
-- one, so a passenger cancelling it must free them. Nothing else
-- changes.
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
  if v_b.driver_id is not null then
    insert into public.notifications (user_id, text)
    values (v_b.driver_id, 'تم إلغاء حجز.');
  end if;
  perform public.log_audit(v_app, 'إلغاء حجز', 'booking', p_booking, '{}'::jsonb);
  return jsonb_build_object('booking_app_id', p_booking, 'status', 'cancelled');
end;
$$;
revoke all on function public.cancel_booking(text) from public, anon;
grant execute on function public.cancel_booking(text) to authenticated;


-- s4 — Stage 9 (PRD Phase 1, items 1.4 + 1.5): proactive, stored,
-- non-repeating expiry alerts.
--
--   1.4 (§10.3): a driver whose subscription enters its last 3 days
--       gets ONE in-app notification per subscription period,
--       pointing at the CliQ renewal flow. (The driver home already
--       shows an inline ≤5-day banner; this adds the stored inbox
--       record the PRD asks for.)
--   1.5 (§18): a driver whose APPROVED-profile document (licence /
--       vehicle licence) expires within 30 days gets ONE alert per
--       document expiry date — and so does every admin.
--
-- Dedupe is by VALUE, not by a boolean: each row remembers the exact
-- end/expiry date it was last alerted for (last_alerted_end_date /
-- last_alerted_expiry_date). An extension moves the date, so the new
-- period can alert again; re-running the RPC inside the same window
-- inserts nothing twice. The RPC is idempotent, cheap, and safe to
-- call on every app load: run_phase1_maintenance() does both items
-- in one round trip and returns the counts it created.
alter table public.subscriptions add column if not exists last_alerted_end_date date;
alter table public.documents add column if not exists last_alerted_expiry_date date;

create or replace function public.run_phase1_maintenance()
returns jsonb language plpgsql security definer set search_path = public as $$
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

  -- 1.4 — subscription expiry window: (today, today + 3 days].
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

  -- 1.5 — document expiry window: (today, today + 30 days], only for
  -- drivers whose profile is approved (an applicant's documents are
  -- under review anyway; alerting him adds noise, not safety).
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
revoke all on function public.run_phase1_maintenance() from public, anon;
grant execute on function public.run_phase1_maintenance() to authenticated;


-- s5 — Stage 9 (PRD Phase 1, item 1.6): the two missing booking
-- states of PRD §6.6 — 'no_show' and 'expired' — plus the time-based
-- sweep that produces them, and the acceptance-timeout HOOK of
-- §28 item 8 (mechanism built, value left at the owner's: the
-- setting ships 0 = disabled, so nothing below changes any live
-- behaviour until the owner sets a number).
--
-- The status CHECK is (re)issued against the constraint name found
-- in the catalog (the original schema named it bookings_status_
-- check; the lookup keeps this section verbatim-safe either way).
-- A pre-flight guard refuses to install the constraint if any live
-- row carries a status outside the known set — fail loudly here,
-- never silently at insert time.
do $$
declare
  v_name text;
  v_bad text;
begin
  select string_agg(distinct status, ', ') into v_bad from public.bookings
   where status not in ('pending_quote','pending_dispatch','assigned','accepted',
                        'completed','cancelled','no_driver','awaiting_driver',
                        'no_show','expired');
  if v_bad is not null then
    raise exception 'bookings carry unknown statuses (fix before Stage 9 s5): %', v_bad;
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
                      'no_show','expired'));
end;
$$;

-- sweep_booking_states(): called by the client on app load (any
-- role; idempotent). Transitions, all keyed on trip_at + the grace
-- setting (settings.booking_expiry_grace_minutes, default 60):
--   pending_dispatch past trip time + grace  -> 'expired'  (+ notify passenger)
--   accepted         past trip time + grace  -> 'no_show'  (+ notify passenger)
--   pending_dispatch older than the acceptance timeout -> 'no_driver'
--     (+ notify passenger) — ONLY when acceptance_timeout_minutes > 0.
--     The timeout is measured from the row's created_at; with the
--     shipped default of 0 this branch never runs.
create or replace function public.sweep_booking_states()
returns jsonb language plpgsql security definer set search_path = public as $$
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
revoke all on function public.sweep_booking_states() from public, anon;
grant execute on function public.sweep_booking_states() to authenticated;


-- s6 — Stage 9 (PRD Phase 1, item 1.7 + the onboarding setter):
-- 'needs_completion' (يحتاج استكمال وثائق) becomes a first-class
-- driver verification state (PRD §12.2), distinct from rejection:
-- the admin names WHAT is missing, the driver is notified with that
-- note, he re-uploads through the existing document paths, and his
-- resubmission returns the profile to 'pending' for a fresh review.
-- driver_can_work() already requires verification = 'approved', so
-- a needs_completion driver cannot work — no change needed there.
--
-- The verification CHECK is widened by catalog lookup (same
-- verbatim-safe pattern as s5) to the full value set the client has
-- ever used: pending / approved / rejected / none + needs_completion.
alter table public.driver_profiles add column if not exists completion_note text;

do $$
declare
  v_name text;
  v_bad text;
begin
  select string_agg(distinct verification, ', ') into v_bad from public.driver_profiles
   where verification not in ('pending','approved','rejected','none','needs_completion');
  if v_bad is not null then
    raise exception 'driver_profiles carry unknown verification values (fix before Stage 9 s6): %', v_bad;
  end if;
  for v_name in
    select con.conname from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    where rel.relname = 'driver_profiles' and con.contype = 'c'
      and pg_get_constraintdef(con.oid) like '%verification%'
  loop
    execute format('alter table public.driver_profiles drop constraint %I', v_name);
  end loop;
  alter table public.driver_profiles add constraint driver_profiles_verification_check
    check (verification in ('pending','approved','rejected','none','needs_completion'));
end;
$$;

-- admin_request_completion: admin only. Sets the state + the note,
-- notifies the driver with the note verbatim, and writes the audit
-- row (actor-stamped, like every admin action).
create or replace function public.admin_request_completion(p_app_user_id text, p_note text)
returns jsonb language plpgsql security definer set search_path = public as $$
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
revoke all on function public.admin_request_completion(text, text) from public, anon;
grant execute on function public.admin_request_completion(text, text) to authenticated;

-- driver_resubmit_documents: the driver himself, only FROM the
-- needs_completion state: back to 'pending', note cleared, admins
-- notified that a resubmission awaits review.
create or replace function public.driver_resubmit_documents()
returns jsonb language plpgsql security definer set search_path = public as $$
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
revoke all on function public.driver_resubmit_documents() from public, anon;
grant execute on function public.driver_resubmit_documents() to authenticated;

-- mark_onboarded: sets the caller's own users.onboarded_at (s1) —
-- the ONLY write path for that flag (the users privileged-column
-- guard never has to know about it). Idempotent.
create or replace function public.mark_onboarded()
returns jsonb language plpgsql security definer set search_path = public as $$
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
revoke all on function public.mark_onboarded() from public, anon;
grant execute on function public.mark_onboarded() to authenticated;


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


-- s8 — Stage 9 (owner rule 2026-12-06 10:47): the passenger-seat
-- cap is a SETTING, enforced on the server.
--
-- The rule: a BARQ vehicle carries at most settings.max_passenger_
-- seats PASSENGERS (4 today; the owner may raise it later — from the
-- admin settings form, never by a code change). Until now the number
-- 4 was hard-coded in the RPC validations and in the client. This
-- section removes the server-side constants and adds the one guard
-- that covers DIRECT API writes:
--   * publish_trip / request_booking are re-issued from their
--     Stage 4 bodies with the seat ceiling read from the settings
--     row (book_trip_seats got the same treatment in s3). Nothing
--     else in either body changes — pricing included.
--   * vehicles gains a BEFORE INSERT/UPDATE trigger: no vehicle row
--     may carry capacity above the cap, whoever writes it (the
--     driver himself via REST, an admin, a future import). Trips
--     need no equivalent trigger: authenticated has no direct
--     INSERT/UPDATE on trips at all (Stage 4 s4a) — publish_trip is
--     the only writer, and it validates against BOTH the cap and
--     the vehicle's (now cap-guarded) capacity.
create or replace function public.publish_trip(p_from_center text, p_to_center text, p_trip_at text, p_seats int, p_accepts_parcels boolean, p_client_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_trip_id uuid; v_app_id text; v_cap int; v_seat_cap int;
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
  if p_client_key is not null then
    select id, app_id into v_trip_id, v_app_id from public.trips where client_key = p_client_key;
    if found then return jsonb_build_object('trip_app_id', v_app_id, 'trip_id', v_trip_id, 'duplicate', true); end if;
  end if;
  v_app_id := gen_random_uuid()::text;
  insert into public.trips (driver_id, from_center, to_center, trip_at, seats_total, seats_taken, status, accepts_parcels, vehicle_capacity, app_id, client_key)
  values (v_uid, p_from_center, p_to_center, public.to_trip_tz(p_trip_at), p_seats, 0, 'open', coalesce(p_accepts_parcels, true), v_cap, v_app_id, p_client_key)
  returning id into v_trip_id;
  perform public.log_audit(v_app, 'نشر رحلة جديدة', 'trip', v_app_id,
    jsonb_build_object('from', p_from_center, 'to', p_to_center, 'seats', p_seats));
  return jsonb_build_object('trip_app_id', v_app_id, 'trip_id', v_trip_id, 'duplicate', false);
end;
$$;
revoke all on function public.publish_trip(text, text, text, int, boolean, text) from public, anon;
grant execute on function public.publish_trip(text, text, text, int, boolean, text) to authenticated;

create or replace function public.request_booking(p_from text, p_to text, p_pz text, p_dz text, p_pk text, p_dk text, p_addr text, p_seats int, p_pay text, p_dt text, p_now boolean, p_key text)
returns jsonb language plpgsql security definer set search_path=public as $$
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
    case when p_pk is null then null else jsonb_build_object('key', p_pk) end,
    case when p_dk is null then null else jsonb_build_object('key', p_dk) end,
    p_addr, public.to_trip_tz(p_dt), p_seats, v_st, v_pm,
    case when v_quote then null when v_pm = 'cliq' then 'pending_driver_confirmation' else null end,
    case when v_quote then null else v_price end, v_quote, coalesce(p_now, false), v_aid, p_key)
  returning id into v_bid;
  if not v_quote and v_pm = 'cliq' then
    perform public.insert_payment_row('booking', v_aid, v_uid, null, (v_price->>'total')::numeric,
      'cliq', 'pending_driver_confirmation', 'passenger_to_driver');
  end if;
  perform public.log_audit(v_app, 'حجز جديد', 'booking', v_aid, '{}'::jsonb);
  return jsonb_build_object('booking_app_id', v_aid, 'booking_id', v_bid, 'duplicate', false, 'status', v_st);
end;
$$;
revoke all on function public.request_booking(text, text, text, text, text, text, text, int, text, text, boolean, text) from public, anon;
grant execute on function public.request_booking(text, text, text, text, text, text, text, int, text, text, boolean, text) to authenticated;

-- The direct-write guard for vehicle capacity. Plain trigger (no
-- privileged-column logic — the cap is a VALUE rule, not a role
-- rule): it fires for the owner's own REST writes, for admin
-- writes, and for definer-RPC writes alike, because capacity above
-- the platform cap is invalid data from ANY hand.
create or replace function public.vehicles_seat_cap_guard()
returns trigger language plpgsql set search_path = public as $$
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
drop trigger if exists trg_vehicles_seat_cap on public.vehicles;
create trigger trg_vehicles_seat_cap before insert or update of capacity on public.vehicles
  for each row execute function public.vehicles_seat_cap_guard();




-- =====================================================================
-- s9 (applied at cutover, 2026-12-06): accept_booking contact reveal fix
-- =====================================================================
-- =====================================================================
-- Stage 9 (v41) — s9 FIX: accept_booking contact reveal (Phase 1.1/1.2)
-- Found by the Stage 9 LIVE retest (2026-12-06): request_booking leaves
-- passenger_name/passenger_phone NULL (masking, by design) and
-- accept_booking never filled them, so after a driver accepted a pool
-- request the passenger's contacts stayed NULL forever and the driver
-- could not call/WhatsApp the passenger — violating owner ruling #3
-- (contacts revealed AFTER acceptance) for the pool flow.
-- Fix: the current live body (Stage 6 s7, with passenger notifications)
-- with ONE change — both accept UPDATEs also fill passenger_name /
-- passenger_phone from the passenger's users row in the same
-- transaction that accepts, the exact pattern approve_trip_booking
-- (Stage 9 s3) uses for trip bookings. Nothing else changes.
-- =====================================================================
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
revoke all on function public.accept_booking(text) from public, anon;
grant execute on function public.accept_booking(text) to authenticated;
