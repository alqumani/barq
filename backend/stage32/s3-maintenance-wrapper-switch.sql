-- s3-maintenance-wrapper-switch.sql — item 3 wrapper switch (addendum م-1, step 4).
-- Thin wrappers: caller guard + impl call. Grants unchanged (authenticated).

begin;
create or replace function public.run_phase1_maintenance()
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if public.caller_app_id() is null then raise exception 'no profile'; end if;
  return public.run_phase1_maintenance_impl();
end; $$;
revoke all on function public.run_phase1_maintenance() from public, anon;
grant execute on function public.run_phase1_maintenance() to authenticated;
commit;

begin;
create or replace function public.sweep_booking_states()
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if public.caller_app_id() is null then raise exception 'no profile'; end if;
  return public.sweep_booking_states_impl();
end; $$;
revoke all on function public.sweep_booking_states() from public, anon;
grant execute on function public.sweep_booking_states() to authenticated;
commit;

begin;
create or replace function public.run_booking_reminders()
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if public.caller_app_id() is null then raise exception 'no profile'; end if;
  return public.run_booking_reminders_impl();
end; $$;
revoke all on function public.run_booking_reminders() from public, anon;
grant execute on function public.run_booking_reminders() to authenticated;
commit;

begin;
create or replace function public.run_waitlist_notifications()
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if public.caller_app_id() is null then raise exception 'no profile'; end if;
  return public.run_waitlist_notifications_impl();
end; $$;
revoke all on function public.run_waitlist_notifications() from public, anon;
grant execute on function public.run_waitlist_notifications() to authenticated;
commit;

