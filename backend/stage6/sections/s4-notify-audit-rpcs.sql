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
