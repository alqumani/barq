-- Stage 23 s1: per-user daily usage counter for the assistant Edge Function.
-- Written/read ONLY by the Edge Function with the service-role key.
-- RLS is enabled with NO policies: anon/authenticated get nothing.
create table if not exists public.assistant_usage (
  user_id uuid not null,
  day date not null,
  count int not null default 0,
  primary key (user_id, day)
);
alter table public.assistant_usage enable row level security;
revoke all on table public.assistant_usage from public, anon, authenticated;
