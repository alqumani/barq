create table if not exists public.points_log (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.users (id) on delete cascade,
  delta      int not null check (delta <> 0),
  reason     text not null,
  ref_type   text not null check (ref_type in ('welcome', 'trip')),
  ref_id     text,
  created_at timestamptz not null default now()
);

-- One award per (user, type, ref): a booking can never earn twice, and a
-- welcome award (ref_id = 'welcome:<app_user_id>') can never repeat —
-- enforced by the database, not only by the client's in-memory guard.
create unique index if not exists idx_points_log_unique_award
  on public.points_log (user_id, ref_type, ref_id) where ref_id is not null;
create index if not exists idx_points_log_user on public.points_log (user_id, created_at desc);

alter table public.points_log enable row level security;

drop policy if exists points_log_read_own_admin on public.points_log;
create policy points_log_read_own_admin on public.points_log
  for select to authenticated
  using (public.is_admin() or exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = points_log.user_id));
drop policy if exists points_log_insert_own on public.points_log;
create policy points_log_insert_own on public.points_log
  for insert to authenticated
  with check (exists (
    select 1 from public.profiles p
    join public.users u on u.app_user_id = p.app_user_id
    where p.id = auth.uid() and u.id = points_log.user_id));

revoke all on table public.points_log from anon;
revoke update, delete on table public.points_log from authenticated;

comment on table public.points_log is
  'Loyalty ledger (Stage 3). Balance = users.points_balance, kept in sync by the app; the log is the audit trail. Server-side awarding (RPC) arrives in Stage 4 — until then the unique index is the duplicate guard.';

