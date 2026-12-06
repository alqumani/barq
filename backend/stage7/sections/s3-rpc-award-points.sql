-- s3 — Stage 7 (audit H2): award_points can no longer mint points.
-- The Stage 6 body let any signed-in caller award HIMSELF any delta
-- with any reference: the points_log unique index only stops the SAME
-- (user, ref_type, ref_id) repeating, and a NULL ref_id sits outside
-- the index entirely — unlimited self-award by direct RPC call.
--
-- The new body splits the two callers:
--   * ADMIN keeps the full Stage 6 ability: any target, any non-zero
--     delta, any ref_type/ref (the idempotency insert still applies).
--   * A NON-ADMIN may only claim his own WELCOME award: p_ref_type
--     must be 'welcome', the target must be himself, and both the
--     amount and the reference are FORCED server-side — the amount is
--     settings.welcome_points (Stage 2; the value the admin configures)
--     and the reference is the caller's own users.id, so the unique
--     index makes the award once-ever regardless of what the client
--     sends. p_delta and p_ref_id from a non-admin are ignored
--     entirely. A configured amount of 0 (or less) awards nothing and
--     returns the current balance with awarded = false.
--   * Trip points are NOT self-service any more: complete_booking
--     already writes them server-side (Stage 4 s7d), and the client's
--     trip award call is a display mirror only ({skipRpc:true}).
-- Every other non-admin call raises. Signature and the
-- {balance, awarded} return shape are unchanged, so the v39 client's
-- registration welcome call needs no change.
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
  end if;
  return jsonb_build_object('balance', v_balance, 'awarded', v_inserted);
end;
$$;

revoke all on function public.award_points(text, int, text, text, text) from public, anon;
grant execute on function public.award_points(text, int, text, text, text) to authenticated;
