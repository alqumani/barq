create unique index if not exists idx_documents_driver_kind on public.documents (driver_id, kind);

alter table public.documents enable row level security;

drop policy if exists demo_anon_all on public.documents;
drop policy if exists documents_read_own_admin on public.documents;
create policy documents_read_own_admin on public.documents
  for select to authenticated
  using (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = documents.driver_id));
drop policy if exists documents_insert_own_admin on public.documents;
create policy documents_insert_own_admin on public.documents
  for insert to authenticated
  with check (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = documents.driver_id));
drop policy if exists documents_update_own_admin on public.documents;
create policy documents_update_own_admin on public.documents
  for update to authenticated
  using (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = documents.driver_id))
  with check (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = documents.driver_id));
drop policy if exists documents_delete_admin on public.documents;
create policy documents_delete_admin on public.documents
  for delete to authenticated
  using (public.is_admin());

revoke all on table public.documents from anon;
revoke delete on table public.documents from authenticated;

