create or replace function public.users_protect_privileged_columns()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then return new; end if;  -- direct DB / service role (SQL Editor, migrations): not an API session; the guard constrains API callers only
  if public.is_admin() then return new; end if;
  if new.role is distinct from old.role
     or new.status is distinct from old.status
     or new.points_balance is distinct from old.points_balance
     or new.app_user_id is distinct from old.app_user_id
     or new.email is distinct from old.email
     or new.password_hash is distinct from old.password_hash
     or new.suspended_at is distinct from old.suspended_at
     or new.suspended_reason is distinct from old.suspended_reason then
    raise exception 'privileged user columns are admin-only';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_users_protect_privileged on public.users;
create trigger trg_users_protect_privileged before update on public.users
  for each row execute function public.users_protect_privileged_columns();


