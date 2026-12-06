-- s10 — Stage 6 final: no future table opens to anon by default (the
-- Stage 3 §12 / Stage 4 s10 / Stage 5 s9 pattern, repeated so this
-- file is safe to run on its own), and the two tables Stage 6 wired
-- (centers/zones) are re-revoked from anon here as a belt-and-braces
-- close. app_state stays frozen: no API role holds any privilege on
-- it or on app_state_history (asserted again in s5).
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on sequences from anon;
revoke all on table public.centers from anon;
revoke all on table public.zones from anon;
revoke all on table public.app_state from anon, authenticated;
revoke all on table public.app_state_history from anon, authenticated;
