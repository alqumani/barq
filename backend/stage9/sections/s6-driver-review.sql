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
