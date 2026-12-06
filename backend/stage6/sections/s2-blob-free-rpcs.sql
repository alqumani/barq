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
