-- Stage 26 (v63) — owner queue item 5: Jordan time (client-only) +
-- points (sentence + welcome notification) + logout placement
-- (client-only). ONE server change:
--   s1: award_points re-issued (Stage 7 body verbatim) + (26-a)
--     the welcome notification inserted in the same transaction
--     when a welcome award actually lands — see
--     sections/s1-welcome-notification.sql.
-- Apply the section in the Supabase SQL Editor (one run), then
-- verify with the read-only state query. Everything else in
-- Stage 26 is client-only (js/app.js + index.html + sw.js).

-- s1 — Stage 26 (v63, owner queue item 5ب): the welcome-points
-- NOTIFICATION. The awarding logic itself already exists and is
-- correct (verified in the Stage 26 audit, TEST_RESULTS §68):
-- registration calls award_points, whose Stage 7 body forces the
-- welcome amount server-side to settings.welcome_points (default
-- 10) and makes it once-ever via the points_log unique index; trip
-- points are written by complete_booking from
-- settings.points_per_trip (default 1). What was MISSING is the
-- nicely formatted welcome notification the owner ordered for a
-- new registration — notify_user is admin/staff-only, so a new
-- member cannot notify himself, and no server path wrote one.
--
--   (26-a) award_points is re-issued with its Stage 7 body
--     VERBATIM plus ONE addition: when a WELCOME award row is
--     actually inserted (v_inserted, ref_type 'welcome' — the
--     once-ever insert, never a repeat claim), the same transaction
--     inserts the welcome notification into public.notifications
--     for that user, with the awarded amount in the text. Because
--     the insert rides the idempotent award, the notification can
--     never be duplicated or spammed: no award, no notification.
--     The admin welcome-award path gets the same notification
--     (it is still a welcome award). Nothing else changes: same
--     signature, same {balance, awarded} return, same guards,
--     same grants. No table changes, no new RPC.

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
  v_inserted boolean := false;
  v_delta int;
  v_ref_type text;
  v_ref_id text;
begin
  if p_ref_type not in ('welcome', 'trip') then raise exception 'unknown ref_type'; end if;
  select p.app_user_id into v_caller_app from public.profiles p where p.id = auth.uid();
  if v_caller_app is null then raise exception 'no profile for caller'; end if;

  select u.id, u.points_balance into v_user_id, v_balance
    from public.users u where u.app_user_id = p_app_user_id;
  if v_user_id is null then raise exception 'unknown app_user_id'; end if;

  if public.is_admin() then
    if p_delta is null or p_delta = 0 then raise exception 'delta must be non-zero'; end if;
    v_delta := p_delta; v_ref_type := p_ref_type; v_ref_id := p_ref_id;
  else
    if v_caller_app <> p_app_user_id then raise exception 'not authorised to award points to another user'; end if;
    if p_ref_type <> 'welcome' then raise exception 'only the welcome award is self-service'; end if;
    select s.welcome_points into v_delta from public.settings s where s.id = 1;
    if v_delta is null then raise exception 'settings missing'; end if;
    v_ref_type := 'welcome'; v_ref_id := v_user_id::text;
    if v_delta <= 0 then
      return jsonb_build_object('balance', v_balance, 'awarded', false);
    end if;
  end if;

  insert into public.points_log (user_id, delta, reason, ref_type, ref_id)
  values (v_user_id, v_delta, p_reason, v_ref_type, v_ref_id)
  on conflict (user_id, ref_type, ref_id) where ref_id is not null do nothing;
  if found then
    v_inserted := true;
    update public.users set points_balance = points_balance + v_delta where id = v_user_id
    returning points_balance into v_balance;
    -- (26-a) Stage 26: the welcome notification rides the award
    -- insert — once-ever, in the same transaction.
    if v_ref_type = 'welcome' then
      insert into public.notifications (user_id, text)
      values (v_user_id, 'أهلاً بك في برق 🎉 حصلت على ' || v_delta || ' نقاط ترحيبية هدية انضمامك');
    end if;
  end if;
  return jsonb_build_object('balance', v_balance, 'awarded', v_inserted);
end;
$$;

revoke all on function public.award_points(text, int, text, text, text) from public, anon;
grant execute on function public.award_points(text, int, text, text, text) to authenticated;
