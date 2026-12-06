-- s2 — Stage 8 (audit M3 + M8): the users privileged-columns guard,
-- re-issued with (a) `warnings` added to the protected set (M3) and
-- (b) an explicit, mechanism-based answer to the M8 question of how
-- SECURITY DEFINER RPCs legitimately write protected columns while
-- direct REST writes by the same human are blocked.
--
-- M8 TRACE (the evidence, all of it in the repo):
--   * Every legitimate non-admin points write to users.points_balance
--     happens INSIDE a SECURITY DEFINER RPC: award_points (Stage 7 s3)
--     and complete_booking (Stage 4 s7d). No client path writes the
--     column directly — the client's users-PATCH whitelist
--     (USER_PATCH_FIELDS in js/app.js) has never contained
--     points_balance; it carries name/phone/dob/gender/photo_path/
--     favorites/warnings only.
--   * The Stage 3 body of this guard keyed its decision ONLY on
--     auth.uid() / is_admin(). auth.uid() is a request-scoped GUC: it
--     still names the API caller inside a definer RPC (the RPCs' own
--     caller checks depend on exactly that, and they were verified
--     live in Stages 4–6). Read literally, the old text would raise
--     for the RPC-internal UPDATEs too — yet the recorded live
--     appendices (§41, §42) contain NO execution of a non-admin
--     points award against the live trigger at all (they are row
--     counts and read-only app checks), so the repo could neither
--     confirm nor refute the conflict. The guard's INTENT was never
--     in doubt; its MECHANISM was under-specified.
--   * Resolution: distinguish the two write classes by WHO EXECUTES
--     the UPDATE statement, not by who the end user is. This function
--     is re-issued as SECURITY INVOKER (the default — the Stage 3
--     body was SECURITY DEFINER, which masked the executor). Inside
--     an invoker trigger, current_user is the role executing the
--     UPDATE: 'authenticated' (or 'anon') for a direct PostgREST
--     table write, and the function owner ('postgres') for any
--     UPDATE issued inside a SECURITY DEFINER RPC — the same reason
--     definer RPC inserts into points_log were never stopped by its
--     RLS insert policy. Direct DB / service sessions are likewise
--     not end-user API roles. The guard therefore applies ONLY to
--     direct API writes, which is exactly the surface M2/M3/H2-style
--     attacks use, and definer RPC writes pass by construction.
--   * The historical auth.uid()-is-null bypass (the Stage 3 seed
--     incident fix, TEST_RESULTS §41) is kept as a second line: a
--     session with no JWT is not an API caller session.
--
-- M3: `warnings` joins the protected list. The only legitimate
-- warnings writer is the admin (the client's confirmWarn writes via
-- idPatchUserFields under an admin session — is_admin() passes);
-- a user clearing his own warnings by direct PATCH now raises.
create or replace function public.users_protect_privileged_columns()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;  -- definer-RPC writes (owner), direct DB / service sessions: not direct API writes; the guard constrains API callers only
  if auth.uid() is null then return new; end if;  -- no JWT: not an API session (Stage 3 seed-incident fix, kept)
  if public.is_admin() then return new; end if;
  if new.role is distinct from old.role
     or new.status is distinct from old.status
     or new.points_balance is distinct from old.points_balance
     or new.app_user_id is distinct from old.app_user_id
     or new.email is distinct from old.email
     or new.password_hash is distinct from old.password_hash
     or new.suspended_at is distinct from old.suspended_at
     or new.suspended_reason is distinct from old.suspended_reason
     or new.warnings is distinct from old.warnings then
    raise exception 'privileged user columns are admin-only';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_users_protect_privileged on public.users;
create trigger trg_users_protect_privileged before update on public.users
  for each row execute function public.users_protect_privileged_columns();
