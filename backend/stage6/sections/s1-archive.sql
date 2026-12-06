-- s1 — Stage 6: archive the FINAL app_state blob into app_state_history.
-- push_state() archived every previous state before overwriting it, but
-- the CURRENT (final) state was never archived — it only exists in
-- app_state itself. This section copies that final state into the
-- history table exactly once (idempotent: a history row with the same
-- updated_at + rev is never inserted twice), so the complete blob era
-- is preserved in app_state_history before the sync path is dropped
-- (s5). app_state_history itself is NOT touched beyond this insert —
-- it stays intact, with no API access (Stage 1 revoked everything).
insert into public.app_state_history (state, rev, updated_at)
select a.state, coalesce((a.state ->> 'rev')::int, 0), a.updated_at
  from public.app_state a
 where a.id = 1
   and a.state is not null
   and not exists (
     select 1 from public.app_state_history h
      where h.updated_at = a.updated_at
        and h.rev = coalesce((a.state ->> 'rev')::int, 0));
