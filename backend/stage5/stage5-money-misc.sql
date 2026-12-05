-- ============================================================================
-- BARQ — Stage 5: money reads + complaints/notifications/audit + lifecycle
-- ============================================================================
-- Run ONCE in the Supabase SQL Editor (project ugrpfxakunipipmkvhsd),
-- AFTER Stage 4 has run live, and BEFORE publishing the v37 app build.
-- The whole file is IDEMPOTENT: every object is created with IF NOT
-- EXISTS / CREATE OR REPLACE / ADD COLUMN IF NOT EXISTS, every policy
-- is dropped before it is created, and every seed statement is an
-- INSERT … ON CONFLICT DO NOTHING keyed on a deterministic UUID —
-- running it twice changes nothing the second time.
--
-- This file is the EXACT concatenation of backend/stage5/sections/
-- s1-columns, s2-rls, s3-rpc-complaints, s4-rpc-notifications,
-- s5-rpc-lifecycle, s5b-rpc-deliver-fix, s6-rpc-subscriptions,
-- s7-rpc-audit, s8-seed, s9-final, in that order. Edit the sections, re-concat. The cutover
-- pastes each section's text VERBATIM inside a task message (Stage 3
-- protocol, TEST_RESULTS §41): never fetch-and-retype SQL.
--
-- WHAT THIS STAGE DOES (audit §14 Stage 5; closes Stage 4 known limits
-- 4/5/6/7 and audit items E2-10, F8/G-07 part, D-matrix staff reads):
--   1. Columns (s1): complaints gain app_id/client_key/category/urgent/
--      ref_type/ref_id/user_name/resolved_by/resolved_at/resolution_note;
--      notifications gain app_id (server default gen_random_uuid() — the
--      Stage 4 RPCs insert notifications with no app_id, and the mark-read
--      RPC addresses rows by app_id); driver_profiles gains rating_count
--      (rate_booking keeps the running average server-side), backfilled
--      to 1 where a rating exists (the blob seed carries ratingCount=1).
--   2. RLS (s2): is_staff() helper (same shape as is_admin()/is_driver(),
--      no revoke — the policies call it as the querying user);
--      notifications: own rows only; complaints: own + admin + staff;
--      staff read policies on bookings/parcels/commissions/payments
--      (support work — staff may NOT read audit_log, parcel_codes, or
--      ref_counters). NO insert/update/delete policy for authenticated
--      anywhere — all writes go through the SECURITY DEFINER RPCs.
--   3. Complaint RPCs (s3): submit_complaint (any signed-in user, text
--      1–2000 chars — audit E2-10 cap), list_my_complaints,
--      admin_list_complaints (admin/staff), resolve_complaint
--      (admin/staff, open only, records resolver + note, notifies the
--      complainant).
--   4. Notification RPCs (s4): mark_notification_read (own row only,
--      idempotent), mark_all_notifications_read. Reads stay REST/RLS.
--   5. Lifecycle RPCs (s5): cancel_booking (passenger/driver/admin,
--      v32 live-status gates, seat release on published trips, duplicate
--      cancel returns duplicate:true), rate_booking (passenger, completed,
--      once, 1–5, driver average moves in the table),
--      reject_parcel_suspicious (admin, or assigned driver before pickup;
--      reason MANDATORY), mark_parcel_in_transit (assigned driver,
--      picked_up → in_transit), reissue_parcel_codes (admin only; new
--      distinct codes, attempts reset — closes Stage 4 limit 5).
--      AMENDMENT (s5b): deliver_parcel (Stage 4 s7c) is redefined with
--      its status gate widened from 'picked_up' to ('picked_up',
--      'in_transit') — otherwise a parcel moved to in_transit could
--      never be delivered (no commission, no fare). Every other line
--      is the s7c body verbatim.
--   6. Subscription RPCs (s6): grant_free_month (admin; extends an
--      active period by 1 calendar month or starts a new free month, +
--      zero-amount 'admin_grant'/'granted' ledger row),
--      extend_subscription (admin; cash received in person, 1–12 months,
--      + 'cash'/'received' ledger row), apply_subscription_renewal
--      (admin; confirms a pending renewal declaration AND applies the
--      paid month atomically — unlike confirm_dues it settles NO
--      commissions: a renewal pays the subscription). All three replace
--      the non-atomic Stage 3 idUpsertSubscription and the blob-only
--      grantFreeMonth/extendSub/applyPaidSubscription paths.
--   7. Audit read (s7): admin_list_audit(p_limit, p_offset, p_entity) —
--      admin only, paged, newest first. The audit stays append-only.
--   8. Seed (s8): the snapshot rev 32 rows — 1 complaint (cmp1) +
--      1 notification (n101) — on deterministic UUIDs (below). The blob
--      auditLog was empty in the snapshot; audit_log seeds nothing.
--
-- PREREQUISITES (cutover order): Stages 1–4 must already have run live
-- (public.is_admin(), public.is_driver(), caller_* helpers, log_audit,
-- insert_payment_row, next_ref_code, the Stage 4 tables + RPCs). After
-- running, wait for PostgREST to pick up the new columns/functions.
--
-- ROLLBACK: previous app build (v36) + the Stage 0 snapshot
-- (backups/app_state_snapshot_2026-12-05.json). The v37 app dual-writes
-- (tables + blob mirror) until Stage 6, so a v36 build pointed at the
-- same database keeps working from the blob values it already has.
--
-- WHAT THIS STAGE DELIBERATELY DOES NOT DO:
--   * No pricing-math change, no money-model change: passenger pays the
--     DRIVER (cash, or CliQ to the driver's own alias); platform dues go
--     FROM drivers to CliQ ALQUMANI/ALQUMANI1; NO platform wallet, no
--     automatic CliQ integration.
--   * No new features (feature freeze is in force) — the privacy/terms
--     pages are in-app TEXT (draft + owner placeholders), not a feature.
--   * No blob retirement (Stage 6 owns that); no dual-write
--     reconciliation reporting; no public landing page.
--   * No refund/no-show policy (audit F8/G-07): cancel_booking releases
--     seats and cancels the booking; whether a cancelled fare is
--     refunded, and any cancellation fee, is still an open owner
--     decision — no payment row is created or reversed by cancel.
--   * No Auth / profiles changes (Stage 1 owns those); no geo/settings
--     changes (Stage 2 owns those); no live-location migration.
--   * No push notifications (Phase 2); the notifications table is the
--     in-app inbox only.
--
-- BLOB-ID → UUID MAPPING (uuid5, namespace 4d8c7548-bd26-5438-b7a3-
-- 9a446b2b3a61 = uuid5(uuid.NAMESPACE_DNS, 'barq-stage5')):
--   cmp1 3055734e-b969-5b5d-8ed5-52f8f87337c1
--   n101 846768c4-aa24-5db6-8c4c-373366f2e09b
--
-- --- sections/s1-columns.sql ---
-- s1 — Stage 5 columns: complaints enrichment, notifications blob-link,
-- driver rating counter (rate_booking needs it — schema.sql has rating
-- but no rating_count), and the audit actor link (Stage 4 added
-- actor_app_id; nothing more is needed on audit_log).
alter table public.complaints add column if not exists app_id text;
alter table public.complaints add column if not exists client_key text;
alter table public.complaints add column if not exists category text;
alter table public.complaints add column if not exists urgent boolean not null default false;
alter table public.complaints add column if not exists ref_type text;
alter table public.complaints add column if not exists ref_id text;
alter table public.complaints add column if not exists user_name text;
alter table public.complaints add column if not exists resolved_by uuid references public.users (id) on delete set null;
alter table public.complaints add column if not exists resolved_at timestamptz;
alter table public.complaints add column if not exists resolution_note text;
create unique index if not exists idx_complaints_app_id on public.complaints (app_id) where app_id is not null;
create unique index if not exists idx_complaints_client_key on public.complaints (client_key) where client_key is not null;

alter table public.notifications add column if not exists app_id text;
-- Server default: the Stage 4 RPCs insert notifications with no app_id,
-- and the mark-read RPC (s4) addresses rows by app_id — so every row
-- gets one automatically from here on.
alter table public.notifications alter column app_id set default gen_random_uuid()::text;
alter table public.complaints alter column app_id set default gen_random_uuid()::text;
create unique index if not exists idx_notifications_app_id on public.notifications (app_id) where app_id is not null;

-- rate_booking (s5) keeps the driver's running average in the table, the
-- same math the blob used (rating * ratingCount + stars) / (count + 1).
alter table public.driver_profiles add column if not exists rating_count int not null default 0 check (rating_count >= 0);
-- Backfill: the seed drivers carry a rating (4.8 / 4.5 / 4.2) with
-- ratingCount = 1 in the blob — a count of 0 would make the FIRST table
-- rating REPLACE the seeded average instead of blending with it.
update public.driver_profiles set rating_count = 1 where rating is not null and rating_count = 0;

-- --- sections/s2-rls.sql ---
-- s2 — RLS: notifications + complaints, and the staff read policies the
-- Stage 4 contract left open (known limit 10). Reads per role; NO
-- insert/update/delete policy for authenticated anywhere — all writes go
-- through the SECURITY DEFINER RPCs, so a direct REST write is a 403.
-- Staff (profiles.role='staff', support) may READ bookings/parcels/
-- commissions/payments/complaints (support work); staff may NOT read
-- audit_log (admin only), parcel_codes, or ref_counters.
create or replace function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'staff'
  );
$$;
-- No revoke: like is_admin()/is_driver(), the RLS policies below call
-- this function as the querying user, so it must stay executable.

alter table public.notifications enable row level security;
drop policy if exists demo_anon_all on public.notifications;
drop policy if exists notifications_read_own on public.notifications;
create policy notifications_read_own on public.notifications
  for select to authenticated
  using (exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = notifications.user_id));
revoke all on table public.notifications from anon;
revoke insert, update, delete on table public.notifications from authenticated;

alter table public.complaints enable row level security;
drop policy if exists demo_anon_all on public.complaints;
drop policy if exists complaints_read_own_admin_staff on public.complaints;
create policy complaints_read_own_admin_staff on public.complaints
  for select to authenticated
  using (public.is_admin() or public.is_staff() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = complaints.user_id));
revoke all on table public.complaints from anon;
revoke insert, update, delete on table public.complaints from authenticated;

-- Staff read policies on the Stage 4 tables (additive: the Stage 4
-- party-or-admin policies stay in place; a staff row matches EITHER).
drop policy if exists bookings_read_staff on public.bookings;
create policy bookings_read_staff on public.bookings
  for select to authenticated using (public.is_staff());
drop policy if exists parcels_read_staff on public.parcels;
create policy parcels_read_staff on public.parcels
  for select to authenticated using (public.is_staff());
drop policy if exists commissions_read_staff on public.commissions;
create policy commissions_read_staff on public.commissions
  for select to authenticated using (public.is_staff());
drop policy if exists payments_read_staff on public.payments;
create policy payments_read_staff on public.payments
  for select to authenticated using (public.is_staff());

-- --- sections/s3-rpc-complaints.sql ---
-- s3 — RPCs for complaints. Client writes ONLY via these RPCs (no direct
-- REST writes — s2 revoked them). Reads stay REST/RLS for the list views;
-- the two list RPCs exist for the admin/staff queue and for the caller's
-- own list where the client wants a server-shaped answer.
create or replace function public.submit_complaint(p_text text, p_category text, p_urgent boolean, p_ref_type text, p_ref_id text)
returns jsonb language plpgsql security definer set search_path = public as $$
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
  -- Audit E2-10: complaints had no length limit — cap at 2000 chars.
  if length(v_t) > 2000 then raise exception 'complaint too long'; end if;
  if p_ref_type is not null and p_ref_type not in ('booking', 'parcel', 'trip') then raise exception 'bad ref_type'; end if;
  insert into public.complaints (user_id, text, status, category, urgent, ref_type, ref_id, user_name, app_id)
  values (v_uid, v_t, 'open', nullif(btrim(coalesce(p_category, '')), ''), coalesce(p_urgent, false),
    p_ref_type, nullif(btrim(coalesce(p_ref_id, '')), ''),
    (select name from public.users where id = v_uid), v_aid)
  returning id into v_id;
  perform public.log_audit(v_app, 'شكوى جديدة', 'complaint', v_aid,
    jsonb_build_object('category', p_category, 'urgent', coalesce(p_urgent, false)));
  return jsonb_build_object('complaint_app_id', v_aid, 'complaint_id', v_id, 'status', 'open');
end;
$$;
revoke all on function public.submit_complaint(text, text, boolean, text, text) from public, anon;
grant execute on function public.submit_complaint(text, text, boolean, text, text) to authenticated;

create or replace function public.list_my_complaints()
returns setof public.complaints language sql stable security definer set search_path = public as $$
  select c.* from public.complaints c
  where c.user_id = public.caller_user_id()
  order by c.urgent desc, c.created_at desc;
$$;
revoke all on function public.list_my_complaints() from public, anon;
grant execute on function public.list_my_complaints() to authenticated;

create or replace function public.admin_list_complaints(p_status text)
returns setof public.complaints language sql stable security definer set search_path = public as $$
  select c.* from public.complaints c
  where (public.is_admin() or public.is_staff())
    and (p_status is null or c.status = p_status)
  order by c.urgent desc, c.created_at desc;
$$;
revoke all on function public.admin_list_complaints(text) from public, anon;
grant execute on function public.admin_list_complaints(text) to authenticated;

-- Resolve: admin or staff (the app's resolveComplaint allows both).
-- Only an 'open' complaint resolves; the resolver + note are recorded,
-- and the complainant is notified in-app.
create or replace function public.resolve_complaint(p_complaint text, p_note text)
returns jsonb language plpgsql security definer set search_path = public as $$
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
revoke all on function public.resolve_complaint(text, text) from public, anon;
grant execute on function public.resolve_complaint(text, text) to authenticated;

-- --- sections/s4-rpc-notifications.sql ---
-- s4 — RPCs for the notifications inbox. Reads are plain REST/RLS (own
-- rows only, s2); only the read-state changes go through RPCs, so a
-- client can never mark another user's notification read.
create or replace function public.mark_notification_read(p_notification text)
returns jsonb language plpgsql security definer set search_path = public as $$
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
revoke all on function public.mark_notification_read(text) from public, anon;
grant execute on function public.mark_notification_read(text) to authenticated;

create or replace function public.mark_all_notifications_read()
returns jsonb language plpgsql security definer set search_path = public as $$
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
revoke all on function public.mark_all_notifications_read() from public, anon;
grant execute on function public.mark_all_notifications_read() to authenticated;

-- --- sections/s5-rpc-lifecycle.sql ---
-- s5 — Missing lifecycle RPCs (Stage 4 known limits 4/5/7). Same guards
-- as Stage 4: role checks, row locks, audit_log entries. Proof-code
-- VALUES are never written to audit_log.
-- cancel_booking: passenger (owner), the assigned driver, or admin.
-- Live statuses only (v32 gates); a seat booking on a published trip
-- releases its seats (seats_taken -= seats, 'full' re-opens). Already
-- cancelled returns duplicate:true instead of raising.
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
  if v_b.status not in ('pending_dispatch', 'pending_quote', 'assigned', 'accepted') then raise exception 'not cancellable'; end if;
  if v_b.passenger_id <> v_uid and v_b.driver_id <> v_uid and not public.is_admin() then raise exception 'not your booking'; end if;
  if v_b.trip_id is not null and v_b.status = 'accepted' then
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

-- rate_booking: the passenger rates a COMPLETED booking 1–5, once.
-- The driver's running average moves in driver_profiles (rating +
-- rating_count, s1) — the same math the blob used.
create or replace function public.rate_booking(p_booking text, p_stars int)
returns jsonb language plpgsql security definer set search_path = public as $$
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
revoke all on function public.rate_booking(text, int) from public, anon;
grant execute on function public.rate_booking(text, int) to authenticated;

-- reject_parcel_suspicious: admin, or the assigned driver BEFORE pickup
-- (status pending/assigned — the blob allowed the same two actors).
-- Reason is MANDATORY (audit: the blob required it too). The sender is
-- notified with the reason.
create or replace function public.reject_parcel_suspicious(p_parcel text, p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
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
revoke all on function public.reject_parcel_suspicious(text, text) from public, anon;
grant execute on function public.reject_parcel_suspicious(text, text) to authenticated;

-- mark_parcel_in_transit: the assigned driver moves picked_up -> in_transit.
create or replace function public.mark_parcel_in_transit(p_parcel text)
returns jsonb language plpgsql security definer set search_path = public as $$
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
revoke all on function public.mark_parcel_in_transit(text) from public, anon;
grant execute on function public.mark_parcel_in_transit(text) to authenticated;

-- reissue_parcel_codes: admin only. Closes Stage 4 known limit 5 (the
-- 5-attempt lockout had no reset except raw SQL). New distinct codes,
-- attempts back to 0, delivery mirror updated. The codes are returned
-- to the ADMIN (who passes them to the sender/driver out of band) and
-- are NEVER written to audit_log.
create or replace function public.reissue_parcel_codes(p_parcel text)
returns jsonb language plpgsql security definer set search_path = public as $$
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
  update public.parcels set delivery_code = v_del where id = v_p.id;
  perform public.log_audit(v_app, 'إعادة إصدار رموز أمانة', 'parcel', p_parcel, '{}'::jsonb);
  return jsonb_build_object('parcel_app_id', p_parcel, 'pickup_code', v_pick, 'delivery_code', v_del);
end;
$$;
revoke all on function public.reissue_parcel_codes(text) from public, anon;
grant execute on function public.reissue_parcel_codes(text) to authenticated;

-- --- sections/s5b-rpc-deliver-fix.sql ---
-- s5b — AMENDMENT to Stage 4 (s7c): deliver_parcel accepts 'in_transit'.
-- Stage 4's gate raised unless status was exactly 'picked_up' — but the
-- app's parcel lifecycle is pending -> picked_up -> in_transit ->
-- delivered (parcelStepIndex, myActiveParcels, and the client-side
-- parcelProof deliver guard all accept in_transit), and Stage 5 adds
-- mark_parcel_in_transit (s5). Without this amendment a parcel moved to
-- in_transit could NEVER be delivered — no commission, no fare. This is
-- the ONLY line that changes versus the Stage 4 text (the status gate);
-- everything else is the s7c body verbatim, so the v36 R5 behaviour
-- (delivery from picked_up) is untouched.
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
  if v_p.status not in ('picked_up', 'in_transit') then raise exception 'not awaiting delivery'; end if;
  select * into v_c from public.parcel_codes where parcel_id = v_p.id for update;
  if v_c.delivery_attempts >= 5 then raise exception 'delivery attempts exhausted'; end if;
  if p_code is null or p_code <> v_c.delivery_code then
    update public.parcel_codes set delivery_attempts = delivery_attempts + 1 where parcel_id = v_p.id;
    return jsonb_build_object('ok', false, 'error', 'wrong_code', 'attempts_left', 4 - v_c.delivery_attempts);
  end if;
  update public.parcels set status = 'delivered',
    delivery_proof = jsonb_build_object('at', now(), 'code_ok', true) where id = v_p.id;
  v_comm := public.insert_commission('parcel', null, p_parcel, v_uid,
    (select commission_per_parcel from public.settings where id = 1));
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

-- --- sections/s6-rpc-subscriptions.sql ---
-- s6 — Atomic subscription RPCs (Stage 4 known limit: the Stage 3
-- idUpsertSubscription is delete-then-insert, and grantFreeMonth /
-- extendSub were blob-only). All three run in ONE transaction: the
-- subscription row and its ledger row land together or not at all.
-- Shared rule (v28 + applyPaidSubscription): an extension runs from
-- max(current end, today), so paid days are never lost.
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
   where driver_id = v_uid and status = 'active' and end_date >= current_date
   order by end_date desc limit 1 for update;
  if found then
    -- Active period exists: extend it by one calendar month (the
    -- admin_approve_driver precedent; the old blob code used +30 days).
    update public.subscriptions set end_date = v_sub.end_date + interval '1 month' where id = v_sub.id;
    v_end := (v_sub.end_date + interval '1 month')::date;
    v_extended := true;
  else
    insert into public.subscriptions (driver_id, plan, price, start_date, end_date, founding_free, status)
    values (v_uid, 'monthly', 0, current_date, current_date + interval '1 month', true, 'active')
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

-- extend_subscription: admin received cash in person (the old extendSub
-- blob path). Extends the active period by p_months, or starts a new one.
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
   where driver_id = v_uid and status = 'active' and end_date >= current_date
   order by end_date desc limit 1 for update;
  if found then
    update public.subscriptions set end_date = greatest(v_sub.end_date, current_date) + (v_months || ' months')::interval where id = v_sub.id;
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

-- apply_subscription_renewal: admin confirms a driver's pending renewal
-- declaration AND applies the paid month in the same transaction. Unlike
-- confirm_dues (which settles owed commissions FIFO), a renewal payment
-- pays the SUBSCRIPTION — no commission is settled here. This replaces
-- the client-side applyPaidSubscription + idUpsertSubscription pair.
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
   where driver_id = v_p.payer_id and status = 'active' and end_date >= current_date
   order by end_date desc limit 1 for update;
  if found then
    update public.subscriptions set end_date = greatest(v_sub.end_date, current_date) + interval '1 month' where id = v_sub.id;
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

-- --- sections/s7-rpc-audit.sql ---
-- s7 — Admin read path for the actor-stamped audit trail. The table
-- itself is admin-SELECT-only via RLS (Stage 4 s4b); this RPC gives the
-- in-app audit screen a paged, filterable answer in one call. The audit
-- stays append-only: no update/delete path exists anywhere.
create or replace function public.admin_list_audit(p_limit int, p_offset int, p_entity text)
returns setof public.audit_log language sql stable security definer set search_path = public as $$
  select a.* from public.audit_log a
  where public.is_admin()
    and (p_entity is null or a.entity = p_entity)
  order by a.created_at desc, a.id desc
  limit least(greatest(coalesce(p_limit, 50), 1), 200)
  offset greatest(coalesce(p_offset, 0), 0);
$$;
revoke all on function public.admin_list_audit(int, int, text) from public, anon;
grant execute on function public.admin_list_audit(int, int, text) to authenticated;

-- --- sections/s8-seed.sql ---
-- s8 — GENERATED SEED: the snapshot's one complaint + one notification
-- (rev 32). Deterministic UUIDs (uuid5, namespace
-- 4d8c7548-bd26-5438-b7a3-9a446b2b3a61 = uuid5(DNS, 'barq-stage5')):
-- cmp1 3055734e-b969-5b5d-8ed5-52f8f87337c1,
-- n101 846768c4-aa24-5db6-8c4c-373366f2e09b. Idempotent: ON CONFLICT DO
-- NOTHING. The blob auditLog was empty in the snapshot (audit lives in
-- localStorage only, pre-Stage 4) — audit_log seeds nothing.
insert into public.complaints (id, app_id, user_id, user_name, text, status, urgent, created_at) values
('3055734e-b969-5b5d-8ed5-52f8f87337c1','cmp1','77777777-7777-7777-7777-777777777777','ليان العمري','تأخر السائق 10 دقائق عن الموعد (شكوى تجريبية)','open',false,('2026-12-04T08:00'::timestamp at time zone 'Asia/Amman'))
on conflict (id) do nothing;
insert into public.notifications (id, app_id, user_id, text, read, created_at) values
('846768c4-aa24-5db6-8c4c-373366f2e09b','n101','66666666-6666-6666-6666-666666666666','🎉 تم اعتمادك سائقاً في برق — يمكنك الآن استقبال الحجوزات ونشر الرحلات. اشتراكك الشهري (10 د.أ) مستحق وفق القاعدة العادية — فعّله من شاشتك لبدء استقبال الطلبات',false,('2026-12-05T09:18'::timestamp at time zone 'Asia/Amman'))
on conflict (id) do nothing;

-- --- sections/s9-final.sql ---
-- s9 — final: no future table opens to anon by default (Stage 3 §12 /
-- Stage 4 s10 pattern, repeated so this file is safe to run on its own).
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on sequences from anon;
revoke all on table public.notifications from anon;
revoke all on table public.complaints from anon;
revoke all on table public.ref_counters from anon, authenticated;
revoke all on table public.parcel_codes from anon;

