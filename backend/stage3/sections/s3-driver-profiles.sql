alter table public.driver_profiles add column if not exists photo_path text;
alter table public.driver_profiles add column if not exists accepts_parcels boolean not null default true;
alter table public.driver_profiles add column if not exists max_parcel_size text not null default 'large'
  check (max_parcel_size in ('small', 'medium', 'large'));
alter table public.driver_profiles add column if not exists max_parcel_weight_kg numeric;
alter table public.driver_profiles add column if not exists localities_served text[] not null default '{}';

alter table public.driver_profiles enable row level security;

drop policy if exists demo_anon_all on public.driver_profiles;
drop policy if exists driver_profiles_read_own_admin on public.driver_profiles;
create policy driver_profiles_read_own_admin on public.driver_profiles
  for select to authenticated
  using (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = driver_profiles.user_id));
drop policy if exists driver_profiles_insert_own_admin on public.driver_profiles;
create policy driver_profiles_insert_own_admin on public.driver_profiles
  for insert to authenticated
  with check (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = driver_profiles.user_id));
drop policy if exists driver_profiles_update_own_admin on public.driver_profiles;
create policy driver_profiles_update_own_admin on public.driver_profiles
  for update to authenticated
  using (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = driver_profiles.user_id))
  with check (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = driver_profiles.user_id));
drop policy if exists driver_profiles_delete_admin on public.driver_profiles;
create policy driver_profiles_delete_admin on public.driver_profiles
  for delete to authenticated
  using (public.is_admin());

revoke all on table public.driver_profiles from anon;
revoke delete on table public.driver_profiles from authenticated;


