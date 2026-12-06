-- s4 — Stage 8 (audit L3): points_log loses its direct INSERT path.
-- The Stage 3 policy points_log_insert_own let any signed-in user
-- insert ledger rows for himself with any delta/reason/reference.
-- The balance itself was never at risk (the trigger + RPCs own it),
-- but the ledger is the points audit trail — a user could pad his
-- own history with plausible-looking award rows and the trail stops
-- being evidence.
--
-- Verified before closing: the client NEVER inserts into points_log
-- directly (js/app.js only GETs it, in loadIdentityData; every write
-- arrives via award_points / complete_booking, both SECURITY
-- DEFINER — owner writes, unaffected by the policy drop or the
-- grant revoke, exactly as their inserts already bypass the
-- caller-scoped insert policy today: complete_booking's driver
-- inserts a row for the PASSENGER, which points_log_insert_own
-- never permitted in the first place).
drop policy if exists points_log_insert_own on public.points_log;
revoke insert on table public.points_log from authenticated;
