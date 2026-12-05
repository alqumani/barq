alter table public.users add column if not exists app_user_id text;
alter table public.users add column if not exists dob date;
alter table public.users add column if not exists gender text check (gender in ('', 'ذكر', 'أنثى'));
alter table public.users add column if not exists photo_path text;
alter table public.users add column if not exists points_balance int not null default 0 check (points_balance >= 0);
alter table public.users add column if not exists favorites jsonb not null default '[]'::jsonb;
alter table public.users add column if not exists warnings jsonb not null default '[]'::jsonb;
alter table public.users add column if not exists suspended_at timestamptz;
alter table public.users add column if not exists suspended_reason text;

create unique index if not exists idx_users_app_user_id on public.users (app_user_id);
create index if not exists idx_users_email_lower on public.users (lower(email));

alter table public.users enable row level security;

drop policy if exists demo_anon_all on public.users;
drop policy if exists users_read_own_admin on public.users;
create policy users_read_own_admin on public.users
  for select to authenticated
  using (public.is_admin() or exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.app_user_id = users.app_user_id));
drop policy if exists users_insert_admin on public.users;
create policy users_insert_admin on public.users
  for insert to authenticated
  with check (public.is_admin());
drop policy if exists users_update_own_admin on public.users;
create policy users_update_own_admin on public.users
  for update to authenticated
  using (public.is_admin() or exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.app_user_id = users.app_user_id))
  with check (public.is_admin() or exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.app_user_id = users.app_user_id));
drop policy if exists users_delete_admin on public.users;
create policy users_delete_admin on public.users
  for delete to authenticated
  using (public.is_admin());

revoke all on table public.users from anon;
revoke insert, delete on table public.users from authenticated;


