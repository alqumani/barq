alter table public.subscriptions enable row level security;

drop policy if exists demo_anon_all on public.subscriptions;
drop policy if exists subscriptions_read_own_admin on public.subscriptions;
create policy subscriptions_read_own_admin on public.subscriptions
  for select to authenticated
  using (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = subscriptions.driver_id));
drop policy if exists subscriptions_write_admin on public.subscriptions;
create policy subscriptions_write_admin on public.subscriptions
  for insert to authenticated
  with check (public.is_admin());
drop policy if exists subscriptions_update_admin on public.subscriptions;
create policy subscriptions_update_admin on public.subscriptions
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());
drop policy if exists subscriptions_delete_admin on public.subscriptions;
create policy subscriptions_delete_admin on public.subscriptions
  for delete to authenticated
  using (public.is_admin());

revoke all on table public.subscriptions from anon;
revoke insert, update, delete on table public.subscriptions from authenticated;


