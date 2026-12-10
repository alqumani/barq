-- 00-prereqs.sql — local rebuild prerequisites (plan §4.5: auth stub).
-- Roles are cluster-wide; created idempotently. The auth stub is SHAPE ONLY:
-- it does not reproduce Supabase Auth behaviour (see GAPS.md).
do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
  if not exists (select 1 from pg_roles where rolname='authenticator') then create role authenticator nologin; end if;
end $$;
grant anon, authenticated, service_role to authenticator;

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create extension if not exists "uuid-ossp" with schema extensions;
create extension if not exists postgis with schema public;
-- pg_cron is NOT available in the local cluster (production has it since
-- item 3, 2026-12-10). The cron job registration is documented in GAPS.md
-- and must be re-run manually on any real restore:
--   select cron.schedule('barq-scheduled-maintenance','*/5 * * * *',
--                        $$select public.run_scheduled_maintenance()$$);

create schema if not exists auth;
create table if not exists auth.users (
  id uuid primary key,
  email text,
  raw_user_meta_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create or replace function auth.uid() returns uuid
language sql stable as $$
  select nullif(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')::uuid
$$;
grant usage on schema auth to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;
