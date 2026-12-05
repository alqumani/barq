# BARQ — Foundation Stage 6: Retire the Blob (v38) — CONTRACT

Status: **BUILT LOCALLY, NOT YET RUN LIVE.** This contract is the design
record for Stage 6, the last stage of the foundation rebuild (audit §14).
The SQL in `backend/stage6/` and the v38 app build exist in the repo;
nothing here has been executed against the production project yet. The
main session runs the cutover later, exactly as Stages 3–5 were run:
publish the app build, run the sections verbatim in order, verify by a
read-only state query, then live-verify the app. §5 (test-data cleanup)
runs **only** at the very end of that cutover, after verification.

---

## 1. Scope

Stage 6 removes the last client of the `app_state` blob:

* the `pull_state` / `push_state` sync bridge (client + server),
* seed-on-boot and every localStorage state read/write,
* every "blob fallback" write path (a failed table/RPC write used to
  fall back to a local mutation that the next sync would resurrect),
* the blob audit mirror (the in-app audit screen read `state.audit`),
* the blob-only centers/zones admin data,
* the two Stage 3 RPCs that still read the blob server-side,
* the cross-party notifications that only existed as client-side
  `notify()` calls carried by the blob sync,
* the driver pool's bookings visibility, which the Stage 4 RLS policy
  never granted and the blob had been silently providing instead (found
  by the v38 tests; fixed in s6, below).

**Untouched, by the owner's standing orders:** the pricing math
(base fare 5 JOD, distance tiers ≤7 km +0 / ≤15 +1 / ≤30 +2 / >30 km
custom quote), the money model (0.50 JOD commission per completed
passenger seat and per completed parcel, 10 JOD/month driver
subscription, passenger pays the driver directly — cash or CliQ to the
driver's own alias — platform dues flow from the driver to the platform
CliQ aliases ALQUMANI / ALQUMANI1), and every user-facing feature.
No new features were added.

## 2. Server changes — `backend/stage6/`

`stage6-retire-blob.sql` is the concatenation of the sections under
`sections/`; the sections are the paste source of truth (verbatim-paste
protocol, one/two at a time, in filename order — except s9, see §5).
Every section is idempotent.

| Section | Change |
|---|---|
| s1-archive | Copies the FINAL `app_state` row into `app_state_history` (guarded so a re-run never duplicates it). `app_state_history` itself is otherwise untouched and stays intact. |
| s2-blob-free-rpcs | Redefines the two Stage 3 RPCs that read the blob: `ensure_my_identity_row` (name/phone from parameters, email from `auth.users`; the blob email-match check is gone — Auth is the email authority) and `award_points` (trip authorisation resolves the booking's driver from the **bookings table** instead of `app_state.state -> 'bookings'`). |
| s3-centers-zones | Seeds the `centers` (7) and `zones` (15) tables with the canonical lists the blob carried, drops `demo_anon_all` on both, RLS: read for any signed-in user, write for admin only (the Stage 2 geo_* pattern). These tables existed since schema.sql but no stage had ever seeded or secured them. |
| s4-notify-audit-rpcs | Two new RPCs: `notify_user` (admin/staff send one durable notification to one user — the server home for the admin warning notice) and `log_client_action` (the server home for the client's `audit()` helper: the actor is stamped from the caller's Auth identity by `log_audit`, never from a client-sent name; action text capped at 500 chars). |
| s5-drop-sync | **Drops `pull_state()` and `push_state(jsonb, int, timestamptz)`** and the `trg_app_state_updated` trigger; re-asserts the Stage 1 revokes on `app_state` / `app_state_history`. The tables stay as a frozen archive (audit §14 allows keeping `app_state` as a read-only archive); only the dashboard / service role can read them. `email_for_phone` is NOT touched (it reads `profiles`, not the blob; phone login still needs it). |
| s6-pool-visibility | **Gap found by the v38 tests (R9):** the Stage 4 `bookings_read_parties_admin` policy had NO pool clause — an approved driver could not SELECT a `pending_dispatch` booking that was not already his (parcels had the clause; bookings did not). In v33–v37 the blob masked this by carrying every booking to every client; with the blob gone, drivers would have seen no incoming requests. Recreates the bookings and parcels policies in the Stage 4 shape with (a) staff reads via `public.is_staff()` ADDED to the Stage 4 `is_admin()` (the live `is_staff()` is staff-only — the original draft's is_staff-only text would have stripped the admin's reads; corrected by the main session during cutover, before the section ran) and (b) the parcels-style pool clause for bookings (`driver_id is null AND status = 'pending_dispatch' AND public.is_driver()`). `pending_quote` bookings stay out of the pool: the admin quote returns them to `pending_dispatch` first. |
| s7-rpc-notifications | Redefines six RPCs with their Stage 4/5 bodies verbatim **plus** the notification insert the event always produced in v37 through the client's local `notify()` + blob sync: `accept_booking` (→ passenger, both accept paths), `reject_booking` (→ passenger, only when the outcome is `no_driver`), `confirm_fare_payment` (→ driver on `mark_paid`, → passenger on `confirm`), `confirm_dues` / `reject_dues` (→ driver), `submit_complaint` (urgent complaints also fan out to every admin/staff inbox — the SOS path). Money logic, guards, audit lines and returns are unchanged. |
| s9-cleanup-test-data | **SEPARATED AND GUARDED — see §5. Do not run at cutover start.** |
| s10-final | Default-privileges revokes for anon (the earlier stages' pattern) + belt-and-braces revokes on centers/zones/app_state. |

Ordering rationale: s1 before s5 (archive before the writer is
dropped), s2 before s5 (nothing server-side may read the blob once the
sync path is gone), s3/s4/s6/s7 any time before the v38 app is verified,
s10 last of the unguarded sections, s9 only per §5.

## 3. Client changes — v38 (`js/app.js`, `index.html`, `sw.js`, `js/config.js`)

* **Boot:** `load()` builds an empty in-memory state (settings = the
  pricing module's built-in defaults, display-only until `public_config`
  lands). No localStorage read, no `BARQ_seedState()`. `migrateState()`
  is deleted (there is no local state to migrate).
* **Sync bridge deleted:** `sbPullState`, `sbPushState`,
  `scheduleSyncPush`, `applyRemoteState`, `pollRemote`, `startSync`,
  `syncAdoptRemote`, `handleSyncConflict`, the revision guard and all
  sync state variables. In their place: `loadAllTables()` (reference +
  identity + trips/money + complaints + notifications + centers/zones),
  `bootSync()` (load at boot for a restored Auth session, then poll on
  the existing `pollSeconds` interval / focus / visibility), and
  `ui.bootError` — signed in with the core stores (identity,
  tripsMoney) unreachable shows the honest «تعذّر الاتصال بخادم برق»
  card with a retry button, never a stale local copy. `save()` is now a
  no-op (every durable write already went to its table/RPC in the
  handler); `persistLocal()` is deleted.
* **Identity creation:** `applyIdentityOverlay()` now CREATES the
  in-memory user record for a table row that has none
  (`userRecordFromTables` from the users row + driver maps;
  `publicRecordFromTables` for people only visible through
  `public_identity` — name/status/photo + public driver card, no
  phone/email by the view's design). Login resolves the account via the
  `profiles` map (Auth uid → app_user_id, now loaded with the identity
  tables), then authId, then email. `createBlobUserFromAuth` is replaced
  by `ensureServerIdentity()` (the blob-free ensure RPC + reload).
  `AUTH_FALLBACK_LOCAL` and the dead blob-password branch are deleted:
  Auth is the only sign-in authority, with no local comparison anywhere.
* **Fallback sweep:** every `tmCall` fallback (~34 sites) and every
  tables-not-loaded fallthrough now routes to `connFail()` — one honest
  alert («تعذّر الاتصال بخادم برق — لم يُحفظ أي تغيير») and **no local
  write**. `tmCall` with tables unloaded invokes the fallback instead of
  returning `'skipped'`. The local proof-code check (`legacyProof`) is
  deleted: parcel codes are verified server-side only. The settings/geo
  editors' pre-cutover blob branches (savePricing, route overrides,
  geoDist save/reset) are deleted — tables or an alert.
* **Centers/zones:** loaded from their tables (`loadCentersZones()`);
  `geoSave` / `geoDelete` / `geoToggleActive` write via REST
  (admin-only RLS) and refresh from the server; a center's coordinates
  are written to the geography column as a WKT point when both are
  given. Lat/lng display still falls back to the bundled
  `CENTER_COORDS` constants (versioned reference data, not user data).
* **Audit:** `audit()` is a fire-and-forget `log_client_action` RPC.
  `adminAudit()` renders **only** `admin_list_audit` rows (with a
  loading state); staff see the honest notice «سجل التدقيق متاح لمدير
  النظام». This closes TEST_RESULTS §43 observation (a). §43
  observation (b) (the same complaint labelled «مفتوحة» for admin but
  «قيد المعالجة» for the passenger) is a pre-existing label mapping in
  the passenger complaints view and is **not** changed by this stage.
* **Notifications:** the local `notify()` calls whose events the server
  now inserts (s7 + the Stage 4/5 RPCs that already notified) were
  removed to prevent duplicates; `confirmWarn` additionally sends the
  warning notice through `notify_user`. `notify()` remains as the
  in-session mirror for purely local notices (see §7 limits).
* **Points:** `awardPoints()` is RPC-only (balance reconciled from the
  RPC return); the optimistic local award and the `state.pointsLog`
  mirror are gone — history reads `points_log` via the identity load.
* **Removed dead code:** `resetDemo` (handler + admin button — a
  demo-only capability, see §6), `applyPaidSubscription`,
  `idUpsertSubscription` (only reachable from deleted fallback paths),
  `patchUsersRow` (suspension is the `admin_suspend_user` RPC's job).
* **Seams/stamps:** `window.BARQ_SYNC` loses mode/rev/flush/pollNow and
  gains `refresh()` + `bootError()`; footer «الإصدار 38»; sw cache
  `barq-v38`; `index.html` no longer loads `js/seed.js` and sw.js no
  longer caches it (`js/seed.js` stays in the repo as a **test fixture
  only** — the fake servers seed their tables from it); `js/config.js`
  gains the Stage 6 paragraph; `CFG.appStateId` is unused from v38.
  The boot poll timer is `unref`ed under Node so test processes exit.

## 4. Rollback

Rollback at this stage = the v37 app build + the Stage 0 snapshot, as
at every stage. Server-side, s5 is the only destructive step (dropped
functions); `pull_state` / `push_state` can be recreated verbatim from
`backend/stage1-auth-rls.sql` if a rollback is ever needed, and the
blob itself is untouched (frozen, with its full history in
`app_state_history`, including the final state archived by s1). The s7
redefinitions are supersets of the Stage 4/5 bodies; the originals
remain in `backend/stage4/` and `backend/stage5/`.

## 5. Test-data cleanup (s9) — SEPARATED, GUARDED, LAST

`s9-cleanup-test-data.sql` deletes the eight seed accounts
(`u-admin`, `u-staff`, `u-driver1..4`, `u-pass1`, `u-pass2`) and the two
app-registered verification accounts (`proof@barq.jo`,
`points-test@barq.jo`) with all of their public-schema data. It is
guarded by `v_confirm boolean := false` and raises until the flag is
flipped. **Preconditions — all of them, in order:**

1. The v38 build is published and the unguarded sections (s1–s5, s7,
   s10) have run and been verified by a read-only state query.
2. The app has been live-verified end-to-end (admin / passenger /
   driver) on the v38 build.
3. **A real admin account for the owner exists and has been verified
   signing in** — s9 deletes the seed admin (`admin@barq.jo`); running
   it before this step locks the owner out of his own platform.
4. Only then: flip `v_confirm` to `true` and run s9.
5. In the same sitting, delete the matching **Auth** users from the
   Supabase dashboard (Authentication → Users) — SQL cannot retire
   Auth credentials — and run the rotation in §6 for any account that
   is kept.

s9 never touches `app_state` / `app_state_history` (the frozen archive),
`audit_log` (append-only), `ref_counters` (reference numbers are
historical and are not reset), or any reference data (settings, geo_*,
centers, zones, route_pricing).

## 6. Credential rotation procedure — تدوير كلمات المرور

For the Stage 1 test accounts (the eight accounts listed in
`~/workspace/barq/backups/stage1-auth-credentials.txt`), at cutover the
main session regenerates every password that survives §5 (in practice:
any account not deleted by s9, above all the owner's real admin
account created under §5 precondition 3):

1. Supabase dashboard → Authentication → Users → select the user →
   "Send password recovery" **or** set a new password directly via
   "Edit user" — the password is generated by the dashboard flow /
   password manager at that moment. **لا تُخترع كلمات المرور ولا
   تُكتب في أي ملف أو محادثة** — passwords are never invented by the
   agent, never written into this repo, chat, or memory; a new password
   is set only through the dashboard's own flow and stored only in the
   Secure Vault / the owner's password manager.
2. Verify the new credential by signing in to the live app with it.
3. Repeat per account; then update the local credentials note's
   *metadata* only (which accounts exist, rotation date) — never values.
4. The project-scoped Supabase Management API token
   (`~/workspace/barq/backups/supabase-management-token.txt`, expires
   2026-12-12) is left to expire; if it is ever needed again, mint a
   fresh one from the dashboard instead of extending it.

## 7. Honest limits — what could NOT be migrated or is knowingly weaker

1. **`centers.location` coordinates:** the centers table's geography
   column was never populated; v38 writes a WKT point only when the
   admin saves a center with both coordinates filled. Until then the
   client displays the bundled `CENTER_COORDS` constants (the same
   values the blob carried). No data is lost — the blob's per-center
   lat/lng edits, if any were ever made, exist only in the frozen
   archive (s1) and are not migrated into the column.
2. **Session-local notices:** a few `notify()` calls remain as
   in-session mirrors only — the "new parcel for eligible drivers"
   fan-out and the local dispatch hint on booking creation. The
   underlying records are server-side and visible in the drivers'
   request lists; no notification *row* is written for pool events
   (writing one per eligible driver would spam every driver's inbox).
3. **Notification read-state:** `mark_notification_read` failures keep
   the v37 behaviour — the local mark stands for the session and may
   revert on reload (the row is re-read from the table). No data is
   written locally that the server would later contradict.
4. **`log_client_action` spam surface:** any signed-in user can append
   audit rows about his own actions (capped at 500 chars, actor always
   server-stamped). Accepted for the closed test; if the app opens up,
   rate-limit or restrict this RPC first.
5. **Account deletion completeness:** `deleteUser` removes the
   identity-table rows (children first) but cannot delete the user's
   `profiles` row or Auth account (no client policy grants it — same
   as Stage 5). Full removal of an account is a dashboard step (§5/§6).
6. **Inert legacy reads:** `geoDistanceKm` / `geoIsOverridden` still
   consult `state.geoDistances`, which is always empty in v38 — the
   table value (REF) always rules. The reads are harmless and were
   left to keep this stage's diff surgical.
7. **Dispatch remains a client hint:** as since Stage 4, the server's
   model is the open pool + atomic `accept_booking` claim; the client's
   local "best driver" assignment in the mirror is a display hint that
   the next table refresh overwrites. Stage 6 does not change this.
8. **Legacy test suites retired:** the pre-Stage-6 test files whose
   harnesses booted through the blob bridge (localStorage state
   mirrors, `SYNC.mode/flush`, pull/push) cannot run against v38 and
   were retired with this stage (list in TEST_RESULTS §44). Their
   still-valid behavioural coverage is re-expressed at the table/RPC
   level in `tests/v38-stage6-retire-blob.test.js`; the pure-logic
   suites (pricing/dispatch/tagline) continue unchanged.

## 8. Deliberately removed capabilities

* `resetDemo` («إعادة تعيين البيانات التجريبية») — a demo-data reset
  button whose entire meaning was the blob; with no seed-on-boot there
  is nothing to reset to. Test-data removal is the guarded SQL in §5.
* The local parcel proof-code check — codes are server-verified only
  (this is a security fix, listed here for completeness).
* Offline mutation queueing — pre-Stage-6, a write made while the
  tables were unreachable was applied locally and synced later. From
  v38 a failed write is refused with an honest alert instead (§3).
  Read-only browsing of already-loaded data still works offline;
  nothing new can be created or changed until the connection returns.
