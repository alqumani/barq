-- s5 — Stage 6: DROP THE SYNC PATH. After s1 (final archive), s2
-- (blob-free RPCs) and s4, nothing server-side reads or writes the
-- blob any more, and the v38 client no longer calls these functions.
-- Dropping them means the app_state blob can no longer be read or
-- written through the API at all:
--   * pull_state() / push_state(jsonb, int, timestamptz) — dropped.
--   * trg_app_state_updated — dropped (it only stamped updated_at on
--     writes; with no writers it is dead machinery).
--   * app_state / app_state_history — the TABLES STAY (audit §14
--     Stage 6 allows keeping app_state as a frozen archive; the full
--     history lives in app_state_history). Stage 1 already revoked
--     every API privilege on both; the revokes are re-asserted here
--     so this section is safe to run on its own. Only the dashboard /
--     service role can read them from now on.
-- email_for_phone is NOT touched: it reads profiles, not the blob,
-- and phone login still needs it.
drop function if exists public.pull_state();
drop function if exists public.push_state(jsonb, int, timestamptz);
drop trigger if exists trg_app_state_updated on public.app_state;
revoke all on table public.app_state from anon, authenticated;
revoke all on table public.app_state_history from anon, authenticated;
revoke all on sequence public.app_state_history_id_seq from anon, authenticated;
