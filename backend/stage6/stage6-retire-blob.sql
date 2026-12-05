-- BARQ Stage 6 — retire the blob (app_state). Generated file: the
-- sections under backend/stage6/sections/ are the paste source of
-- truth (run them one/two at a time, verbatim, in filename order —
-- EXCEPT s9, the guarded test-data cleanup, which runs ONLY at the
-- very end of the cutover after verification; see CONTRACT.md §5).
-- Idempotent: safe to re-run. Retires the pull_state/push_state sync
-- path, archives the final blob, moves centers/zones into their
-- tables, redefines the two Stage 3 RPCs that still read the blob,
-- completes the cross-party notifications inside the RPCs that used
-- to rely on the client's local notify + blob sync (s7), and adds the
-- notify_user / log_client_action RPCs the v38 client needs.
-- Money model and pricing: untouched.

-- s1 — Stage 6: archive the FINAL app_state blob into app_state_history.
-- push_state() archived every previous state before overwriting it, but
-- the CURRENT (final) state was never archived — it only exists in
-- app_state itself. This section copies that final state into the
-- history table exactly once (idempotent: a history row with the same
-- updated_at + rev is never inserted twice), so the complete blob era
-- is preserved in app_state_history before the sync path is dropped
-- (s5). app_state_history itself is NOT touched beyond this insert —
-- it stays intact, with no API access (Stage 1 revoked everything).
insert into public.app_state_history (state, rev, updated_at)
select a.state, coalesce((a.state ->> 'rev')::int, 0), a.updated_at
  from public.app_state a
 where a.id = 1
   and a.state is not null
   and not exists (
     select 1 from public.app_state_history h
      where h.updated_at = a.updated_at
        and h.rev = coalesce((a.state ->> 'rev')::int, 0));

-- s2 — Stage 6: the two Stage 3 RPCs that still READ the blob are
-- redefined blob-free, so dropping the sync path (s5) cannot break
-- them. Everything else in both bodies is the Stage 3 text verbatim.
--
-- (a) ensure_my_identity_row (Stage 3 s11): the old body read the
-- caller's name/phone/email out of app_state.state -> 'users'. The new
-- body takes name/phone from the RPC parameters (the client passes the
-- values it just collected at registration) and the email from
-- auth.users — the blob lookup and its email-mismatch check are gone
-- (Auth IS the email authority; there is no second copy to mismatch).
create or replace function public.ensure_my_identity_row(p_app_user_id text, p_name text, p_phone text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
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

revoke all on function public.ensure_my_identity_row(text, text, text) from public, anon;
grant execute on function public.ensure_my_identity_row(text, text, text) to authenticated;

-- (b) award_points (Stage 3 s10): the old body authorised a non-admin
-- caller awarding TRIP points by looking the booking up in the BLOB
-- (app_state.state -> 'bookings') — it could never authorise a table
-- booking at all (v36 worked around it by having complete_booking
-- write points_log itself). The new body resolves the booking's driver
-- from the bookings TABLE: bookings.driver_id references
-- driver_profiles(user_id), which IS the driver's users.id, so the
-- driver's app_user_id is one join away. The idempotency insert, the
-- balance update and every other line are unchanged.
create or replace function public.award_points(p_app_user_id text, p_delta int, p_reason text, p_ref_type text, p_ref_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_caller_app text;
  v_user_id uuid;
  v_balance int;
  v_driver_app text;
  v_inserted boolean := false;
begin
  if p_delta is null or p_delta = 0 then raise exception 'delta must be non-zero'; end if;
  if p_ref_type not in ('welcome', 'trip') then raise exception 'unknown ref_type'; end if;
  select p.app_user_id into v_caller_app from public.profiles p where p.id = auth.uid();
  if v_caller_app is null then raise exception 'no profile for caller'; end if;

  if not (public.is_admin() or v_caller_app = p_app_user_id) then
    if p_ref_type = 'trip' and p_ref_id is not null then
      select du.app_user_id into v_driver_app
        from public.bookings b
        join public.users du on du.id = b.driver_id
       where b.app_id = p_ref_id;
      if v_driver_app is null or v_driver_app <> v_caller_app then
        raise exception 'not authorised to award points for this booking';
      end if;
    else
      raise exception 'not authorised to award points to another user';
    end if;
  end if;

  select u.id, u.points_balance into v_user_id, v_balance
    from public.users u where u.app_user_id = p_app_user_id;
  if v_user_id is null then raise exception 'unknown app_user_id'; end if;

  insert into public.points_log (user_id, delta, reason, ref_type, ref_id)
  values (v_user_id, p_delta, p_reason, p_ref_type, p_ref_id)
  on conflict (user_id, ref_type, ref_id) where ref_id is not null do nothing;
  if found then
    v_inserted := true;
    update public.users set points_balance = points_balance + p_delta where id = v_user_id
    returning points_balance into v_balance;
  end if;
  return jsonb_build_object('balance', v_balance, 'awarded', v_inserted);
end;
$$;

revoke all on function public.award_points(text, int, text, text, text) from public, anon;
grant execute on function public.award_points(text, int, text, text, text) to authenticated;

-- s3 — Stage 6: centers + zones — the LAST blob-only admin data.
-- The tables exist since schema.sql but no stage ever seeded them or
-- replaced their permissive demo policy: the app's centers/zones lived
-- only in the blob (geoSave/geoDelete/geoToggleActive wrote state).
-- Stage 2 superseded their PRICING role with the geo_* hierarchy, but
-- the lists themselves are still displayed everywhere (center names,
-- legacy zone names on bookings/parcels) and the admin still edits
-- them. This section seeds the canonical lists (the exact values the
-- blob seed carried — 7 centers, 15 zones), drops demo_anon_all, and
-- applies the Stage 2 geo_* policy pattern: read for every signed-in
-- user, write for admin only (direct REST, like geo_localities /
-- route_pricing). Center coordinates are NOT in this table (the
-- geography column stays unused); the client keeps its bundled
-- CENTER_COORDS constants for lat/lng, exactly as it did for the blob.
insert into public.centers (id, name, active) values
  ('mafraq','المفرق',true),
  ('amman','عمّان',true),
  ('zarqa','الزرقاء',true),
  ('irbid','إربد',true),
  ('ramtha','الرمثا',true),
  ('jerash','جرش',true),
  ('ajloun','عجلون',true)
on conflict (id) do nothing;

insert into public.zones (id, center_id, name, type, surcharge, distance_km, active) values
  ('z-mafraq-base','mafraq','مركز المفرق','base',null,0,true),
  ('z-mgheer','mafraq','مغير السرحان','subzone',null,13,true),
  ('z-manshieh','mafraq','المنشية','subzone',null,10,true),
  ('z-sama','mafraq','سما السرحان','outside',null,27,true),
  ('z-amman-base','amman','مركز عمّان (المحطة)','base',null,0,true),
  ('z-sweileh','amman','صويلح','subzone',null,9,true),
  ('z-markah','amman','ماركا','subzone',null,8,true),
  ('z-zarqa-base','zarqa','مركز الزرقاء','base',null,0,true),
  ('z-russeifa','zarqa','الرصيفة','subzone',null,12,true),
  ('z-irbid-base','irbid','مركز إربد','base',null,0,true),
  ('z-husun','irbid','الحصن','subzone',null,8,true),
  ('z-ramtha-base','ramtha','مركز الرمثا','base',null,0,true),
  ('z-jerash-base','jerash','مركز جرش','base',null,0,true),
  ('z-ajloun-base','ajloun','مركز عجلون','base',null,0,true),
  ('z-kufranja','ajloun','كفرنجة','subzone',null,14,true)
on conflict (id) do nothing;

alter table public.centers enable row level security;
drop policy if exists demo_anon_all on public.centers;
drop policy if exists centers_read on public.centers;
create policy centers_read on public.centers
  for select to authenticated using (true);
drop policy if exists centers_write_admin on public.centers;
create policy centers_write_admin on public.centers
  for insert to authenticated with check (public.is_admin());
drop policy if exists centers_update_admin on public.centers;
create policy centers_update_admin on public.centers
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists centers_delete_admin on public.centers;
create policy centers_delete_admin on public.centers
  for delete to authenticated using (public.is_admin());
revoke all on table public.centers from anon;

alter table public.zones enable row level security;
drop policy if exists demo_anon_all on public.zones;
drop policy if exists zones_read on public.zones;
create policy zones_read on public.zones
  for select to authenticated using (true);
drop policy if exists zones_write_admin on public.zones;
create policy zones_write_admin on public.zones
  for insert to authenticated with check (public.is_admin());
drop policy if exists zones_update_admin on public.zones;
create policy zones_update_admin on public.zones
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists zones_delete_admin on public.zones;
create policy zones_delete_admin on public.zones
  for delete to authenticated using (public.is_admin());
revoke all on table public.zones from anon;

-- s4 — Stage 6: the two small write paths the client audit/notify
-- helpers need once the blob (their old store) is gone.
--
-- notify_user: admin/staff send ONE in-app notification to one user.
-- This replaces the blob-only notify() the admin warning flow used
-- (confirmWarn): the warning itself is a users.warnings PATCH, but its
-- notification had no server home — without this RPC it would exist
-- only in the admin's session memory and vanish on reload. The row
-- gets its app_id from the Stage 5 server default. Audit-logged.
create or replace function public.notify_user(p_app_user_id text, p_text text)
returns jsonb language plpgsql security definer set search_path = public as $$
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
revoke all on function public.notify_user(text, text) from public, anon;
grant execute on function public.notify_user(text, text) to authenticated;

-- log_client_action: the server home for the client's audit() helper.
-- Pre-Stage 6 audit() appended to the blob's local audit array (client-
-- written, client-named — audit finding B22: no evidentiary value).
-- From Stage 6 the entry is written HERE: the actor is resolved from
-- the caller's Auth identity by log_audit (never a client-sent name),
-- the action text is capped at 500 chars, and the row lands in the
-- same append-only audit_log every RPC writes. Entity is 'client'.
-- Any signed-in user may log his OWN actions (the helper fires for
-- user actions like favourites/profile edits as well as admin ones);
-- the residual risk — a signed-in user spamming his own audit rows —
-- is accepted for the closed test and recorded in CONTRACT §7.
create or replace function public.log_client_action(p_action text)
returns jsonb language plpgsql security definer set search_path = public as $$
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
revoke all on function public.log_client_action(text) from public, anon;
grant execute on function public.log_client_action(text) to authenticated;

-- s5 — Stage 6: DROP THE SYNC PATH. After s1 (final archive), s2
-- (blob-free RPCs) and s4, nothing server-side reads or writes the
-- blob any more, and the v38 client no longer calls these functions.
-- Dropping them means the app_state blob can no longer be read or
-- written through the API at all:
--   * pull_state() / push_state(jsonb, int, timestamptz) — dropped.
--   * trg_app_state_updated — dropped (it only stamped updated_at on
--     writes; with no writers it is dead machinery).
--   * app_state / app_state_history — the TABLES STAY (audit §14
--     Stage 6 allows keeping app_state as a frozen archive; the full
--     history lives in app_state_history). Stage 1 already revoked
--     every API privilege on both; the revokes are re-asserted here
--     so this section is safe to run on its own. Only the dashboard /
--     service role can read them from now on.
-- email_for_phone is NOT touched: it reads profiles, not the blob,
-- and phone login still needs it.
drop function if exists public.pull_state();
drop function if exists public.push_state(jsonb, int, timestamptz);
drop trigger if exists trg_app_state_updated on public.app_state;
revoke all on table public.app_state from anon, authenticated;
revoke all on table public.app_state_history from anon, authenticated;
revoke all on sequence public.app_state_history_id_seq from anon, authenticated;

-- s6 — Pool visibility + staff reads for bookings/parcels. GAP FOUND BY
-- THE V38 TESTS (R9): the Stage 4 bookings policy had NO pool clause —
-- unlike parcels, an approved driver could not SELECT a pending_dispatch
-- booking that was not already his. In v33–v37 the blob masked this
-- (every client carried every booking); with the blob retired, drivers
-- would see NO incoming requests at all. This section recreates both
-- policies in the Stage 4 shape with two widenings, nothing else:
--   * staff read via public.is_staff() — the Stage 4 policies named
--     is_admin() only, so staff inboxes were parties-only too, also
--     masked by the blob. CUTOVER CORRECTION (main session, before this
--     section ran live): the original Stage 6 draft wrote is_staff()
--     ALONE, assuming it meant admin-or-staff — but the live is_staff()
--     (Stage 5 s2) is staff-ONLY, so the draft would have stripped the
--     ADMIN's bookings/parcels reads. The policies below therefore keep
--     is_admin() AND add is_staff();
--   * bookings gain the parcels-style pool clause: driver_id is null
--     AND status = 'pending_dispatch' AND public.is_driver().
-- pending_quote bookings stay OUT of the pool (no price yet — the admin
-- quote in s8c returns them to pending_dispatch first). Idempotent:
-- drop + recreate, exactly the Stage 4 pattern.
alter table public.bookings enable row level security;
drop policy if exists bookings_read_parties_admin on public.bookings;
create policy bookings_read_parties_admin on public.bookings
  for select to authenticated
  using (public.is_admin() or public.is_staff() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and (u.id = bookings.passenger_id or u.id = bookings.driver_id))
    -- any approved driver may SEE a pending unassigned booking to claim
    -- it (the atomic claim itself is accept_booking's job);
    or (bookings.driver_id is null and bookings.status = 'pending_dispatch' and public.is_driver()));
revoke all on table public.bookings from anon;
revoke insert, update, delete on table public.bookings from authenticated;

alter table public.parcels enable row level security;
drop policy if exists parcels_read_parties_admin on public.parcels;
create policy parcels_read_parties_admin on public.parcels
  for select to authenticated
  using (public.is_admin() or public.is_staff() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and (u.id = parcels.sender_id or u.id = parcels.driver_id))
    -- any approved driver may SEE a pending unassigned parcel to claim it;
    -- the proof code lives in parcel_codes, never in this row.
    or (parcels.driver_id is null and parcels.status = 'pending' and public.is_driver()));
revoke all on table public.parcels from anon;
revoke insert, update, delete on table public.parcels from authenticated;

-- s7 — Stage 6: cross-party notifications move INTO the RPCs.
-- In v36/v37 several lifecycle events notified the OTHER party through
-- the client's local notify() + the blob sync: the fare handshake
-- (mark paid / confirm receipt), booking accept, the no-driver
-- outcome, dues confirm/reject, and the urgent-complaint (SOS) fan-out
-- to admin/staff. With the blob retired those local writes would reach
-- nobody — the notification would silently vanish. This section
-- redefines those RPCs with the Stage 4/5 bodies VERBATIM plus a
-- notifications insert carrying the same Arabic text the client used
-- (the Stage 5 s5b deliver-fix precedent: a redefinition that only
-- completes the server behaviour). Money logic, guards, audit lines
-- and returns are unchanged in every body below.

-- (1) accept_booking (Stage 4 s5c + passenger notification on both
-- accept paths; the duplicate return does not re-notify).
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
    update public.bookings set status = 'accepted' where id = v_b.id;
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
  update public.bookings set driver_id = v_uid, status = 'accepted' where id = v_b.id;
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

-- (2) reject_booking (Stage 4 s5d + passenger notification ONLY when
-- the outcome is no_driver — the v37 client text).
create or replace function public.reject_booking(p_booking text, p_no_driver boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_b record; v_status text;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  if not public.driver_can_work(v_uid) then raise exception 'driver not eligible'; end if;
  select * into v_b from public.bookings where app_id = p_booking for update;
  if not found then raise exception 'no booking'; end if;
  if v_b.status not in ('pending_dispatch', 'assigned') then raise exception 'not open'; end if;
  if v_b.status = 'assigned' and v_b.driver_id <> v_uid then raise exception 'not yours'; end if;
  v_status := case when coalesce(p_no_driver, false) then 'no_driver' else 'pending_dispatch' end;
  update public.bookings set
    tried_driver_ids = case when v_uid = any (tried_driver_ids) then tried_driver_ids else array_append(tried_driver_ids, v_uid) end,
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

-- (3) confirm_fare_payment (Stage 4 s7e + the v23 handshake
-- notifications: driver on mark_paid, passenger on confirm; the
-- duplicate confirm does not re-notify).
create or replace function public.confirm_fare_payment(p_booking text, p_step text)
returns jsonb language plpgsql security definer set search_path = public as $$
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
revoke all on function public.confirm_fare_payment(text, text) from public, anon;
grant execute on function public.confirm_fare_payment(text, text) to authenticated;

-- (4) confirm_dues / reject_dues (Stage 4 s8b + driver notification —
-- the v37 client texts; a rejected declaration still settles nothing).
create or replace function public.confirm_dues(p_payment text)
returns jsonb language plpgsql security definer set search_path = public as $$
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
revoke all on function public.confirm_dues(text) from public, anon;
grant execute on function public.confirm_dues(text) to authenticated;

create or replace function public.reject_dues(p_payment text, p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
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
revoke all on function public.reject_dues(text, text) from public, anon;
grant execute on function public.reject_dues(text, text) to authenticated;

-- (5) submit_complaint (Stage 5 s3 + the urgent fan-out: an urgent
-- complaint — the SOS path — also lands as a notification in every
-- admin/staff inbox, as the v37 client did locally; a normal complaint
-- still only enters the queue, exactly as before).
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
revoke all on function public.submit_complaint(text, text, boolean, text, text) from public, anon;
grant execute on function public.submit_complaint(text, text, boolean, text, text) to authenticated;

-- s9 — TEST-DATA CLEANUP — DO NOT RUN AT CUTOVER START.
-- =====================================================================
-- This section is SEPARATED ON PURPOSE. The main session runs it ONLY
-- at the very end of the Stage 6 cutover, AFTER the v38 app is live
-- and verified, and ONLY after the preconditions in CONTRACT.md §5 are
-- met — above all: a REAL admin account for the owner exists and has
-- been verified signing in, because this section deletes the seed
-- admin (admin@barq.jo / u-admin) along with every other seed/test
-- account. Running it early locks the owner out and deletes the data
-- the cutover verification still needs.
--
-- Safety guard: the DO block below raises unless v_confirm is flipped
-- to TRUE. Flip it ONLY when the preconditions are met.
--
-- What it deletes (public schema only): the 8 seed accounts
-- (u-admin, u-staff, u-driver1..4, u-pass1, u-pass2) and the two
-- app-registered verification accounts (proof@barq.jo,
-- points-test@barq.jo), plus every row that belongs to them across
-- trips / bookings / parcels / parcel_codes / commissions / payments /
-- complaints / notifications / points_log / subscriptions / documents
-- / driver_profiles / vehicles / users / profiles.
-- What it NEVER touches: app_state + app_state_history (the frozen
-- blob archive), audit_log (append-only), ref_counters (reference
-- numbers are historical and are NOT reset), settings / geo_* /
-- centers / zones / route_pricing (reference data).
-- The matching Supabase Auth users are deleted by the main session
-- from the dashboard (Authentication → Users) in the same sitting —
-- SQL here cannot retire Auth credentials; see CONTRACT.md §5.
-- =====================================================================
do $$
declare
  v_confirm boolean := false;  -- << FLIP TO true ONLY WHEN CONTRACT §5 PRECONDITIONS ARE MET
  v_ids uuid[];
begin
  if not v_confirm then
    raise exception 'STOP: Stage 6 test-data cleanup is guarded. Read backend/stage6/CONTRACT.md §5, meet every precondition, then flip v_confirm to true.';
  end if;

  select array_agg(id) into v_ids
    from public.users
   where app_user_id in ('u-admin','u-staff','u-driver1','u-driver2','u-driver3','u-driver4','u-pass1','u-pass2')
      or lower(email) in ('proof@barq.jo','points-test@barq.jo');
  if v_ids is null then
    raise notice 'cleanup: no seed/test users found — nothing to do';
    return;
  end if;

  delete from public.notifications where user_id = any (v_ids);
  delete from public.complaints    where user_id = any (v_ids);
  delete from public.points_log    where user_id = any (v_ids);
  delete from public.commissions   where driver_id = any (v_ids)
                                      or booking_id in (select id from public.bookings where passenger_id = any (v_ids) or driver_id = any (v_ids))
                                      or parcel_id  in (select id from public.parcels  where sender_id  = any (v_ids) or driver_id = any (v_ids));
  delete from public.payments      where payer_id = any (v_ids) or payee_id = any (v_ids);
  delete from public.parcel_codes  where parcel_id in (select id from public.parcels where sender_id = any (v_ids) or driver_id = any (v_ids));
  delete from public.parcels       where sender_id = any (v_ids) or driver_id = any (v_ids);
  delete from public.bookings      where passenger_id = any (v_ids) or driver_id = any (v_ids);
  delete from public.trips         where driver_id = any (v_ids);
  delete from public.subscriptions where driver_id = any (v_ids);
  delete from public.documents     where driver_id = any (v_ids);
  delete from public.driver_profiles where user_id = any (v_ids);
  delete from public.vehicles      where owner_user_id = any (v_ids);
  delete from public.profiles      where app_user_id in (select app_user_id from public.users where id = any (v_ids));
  delete from public.users         where id = any (v_ids);
  raise notice 'cleanup: deleted seed/test users and their data (% accounts)', array_length(v_ids, 1);
end $$;

-- s10 — Stage 6 final: no future table opens to anon by default (the
-- Stage 3 §12 / Stage 4 s10 / Stage 5 s9 pattern, repeated so this
-- file is safe to run on its own), and the two tables Stage 6 wired
-- (centers/zones) are re-revoked from anon here as a belt-and-braces
-- close. app_state stays frozen: no API role holds any privilege on
-- it or on app_state_history (asserted again in s5).
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on sequences from anon;
revoke all on table public.centers from anon;
revoke all on table public.zones from anon;
revoke all on table public.app_state from anon, authenticated;
revoke all on table public.app_state_history from anon, authenticated;

