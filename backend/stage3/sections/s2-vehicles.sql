alter table public.vehicles enable row level security;

drop policy if exists demo_anon_all on public.vehicles;
drop policy if exists vehicles_read_own_admin on public.vehicles;
create policy vehicles_read_own_admin on public.vehicles
  for select to authenticated
  using (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = vehicles.owner_user_id));
drop policy if exists vehicles_insert_own_admin on public.vehicles;
create policy vehicles_insert_own_admin on public.vehicles
  for insert to authenticated
  with check (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = vehicles.owner_user_id));
drop policy if exists vehicles_update_own_admin on public.vehicles;
create policy vehicles_update_own_admin on public.vehicles
  for update to authenticated
  using (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = vehicles.owner_user_id))
  with check (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = vehicles.owner_user_id));
drop policy if exists vehicles_delete_admin on public.vehicles;
create policy vehicles_delete_admin on public.vehicles
  for delete to authenticated
  using (public.is_admin());

revoke all on table public.vehicles from anon;
revoke delete on table public.vehicles from authenticated;


