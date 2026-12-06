# BARQ — Stage 8: The Remaining Audit Fixes Batch (v40) — CONTRACT

Status: **BUILT LOCALLY, NOT YET RUN LIVE.** This contract is the
design record for Stage 8, which executes the owner's order of
2026-12-06 («نفّذ دفعة الإصلاحات المتبقية كاملة») — every remaining
fixable finding of the 2026-12-06 security audit
(`~/workspace/barq-audit/REPORT.md`) that Stage 7 did not already
close, plus the owner-directed completions of Stage 7's own cleanup
(the seed fixture deleted outright; the inert geo override branch
removed). The SQL in `backend/stage8/` and the v40 app build exist
in the repo working copy; nothing here has been executed against
the production project yet. The main session runs the cutover
later, exactly as Stages 3–7 were run: publish the app build, run
the sections verbatim in order, verify by a read-only state query,
then live-verify the app.

---

## 1. Scope — finding by finding

| Item | Finding | Where |
|---|---|---|
| M1 | `reject_booking` trusted the client's `p_no_driver` flag: any eligible driver could kill any pending booking | s1 (SQL) |
| M2 | No privileged-column protection on `driver_profiles` / `documents`: self-approval, forged rating, self-approved documents | s3 (SQL) |
| M3 | `users.warnings` outside the protected set: a user could clear his own warnings | s2 (SQL) |
| M8 | Apparent conflict between the users trigger and points awarding — resolved by evidence + mechanism | s2 (SQL) + §3 below |
| L3 | `points_log` direct INSERT policy allowed forged ledger history rows | s4 (SQL) |
| L8 | `barq-identity` bucket had no server-side size/MIME limits | s5 (SQL) |
| L7 | Prohibited-items screening was client-only | s7 (SQL) |
| L4 | Pool parcels exposed recipient name/phone to all drivers pre-assignment | s6 (SQL) + client |
| L1 | `setUserStatus` fallback called the undefined `patchUsersRow()` and flipped state locally | client |
| L5 | `window.BARQ_SYNC` / `window.BARQ_EXPORT` test seams shipped in production | client |
| L10 | Passenger complaint badge («قيد المعالجة») diverged from the admin label («مفتوحة») | client |
| — | The three handlers Stage 7 flagged (`submitParcel`, `grantFreeMonth`, `extendSub`) still had blob-era `finish(null)` tails; `submitParcel`'s tail also threw on an unguarded `serverRes.pickup_code` read after adding the parcel locally | client |
| — | Owner-directed: `state.geoDistances` + the override branches in `geoDistanceKm`/`geoIsOverridden` removed (the map was always empty in production) | client |
| — | Owner-directed: `tests/fixtures/seed.js` DELETED (Stage 7 had moved it; the owner's order was delete) — every dependent suite now builds the seed state inline | tests |
| M5/T1 | Repo not self-contained: `backend/stage1-auth-rls.sql` and `backend/stage6/sections/` are local-only; the v38/v39 suites read the state snapshot from unpublished `backups/` | publish list (§6) + fixture move |

**Explicitly out of scope (owner's standing decisions / separate
tracks):** app.js splitting (its own project), M9 `email_for_phone`
(locked by the owner's phone-login decision), session tokens in
localStorage (Supabase's default architecture), M6 (Google Cloud
Console work — main session), and M7's CSP meta — see §5 for the
documented skip decision.

## 2. Server changes — `backend/stage8/`

`stage8-audit-fixes-batch.sql` is the concatenation of the sections
under `sections/`; the sections are the paste source of truth
(verbatim-paste protocol, in filename order). Every section is
idempotent, and the sections are mutually independent — no
intermediate state is invalid.

| Section | Change |
|---|---|
| s1-rpc-reject-booking | `reject_booking` re-issued from the Stage 6 s7 body with ONE logic change: after appending the caller to `tried_driver_ids`, the outcome is computed server-side — `no_driver` ONLY when no other driver remains who is (a) not the caller, (b) not the passenger, (c) not already tried, (d) `accepting = true`, and (e) `driver_can_work()` (approved + active + active subscription). Otherwise the booking returns to `pending_dispatch`. The passenger notification still fires only on a real `no_driver`. `p_no_driver` stays in the signature (shipped clients send it) and is ignored. |
| s2-trigger-users | `users_protect_privileged_columns` re-issued as **SECURITY INVOKER** with the executor gate (`current_user not in ('authenticated','anon')` → pass) ahead of the historical no-JWT bypass and the admin pass; `warnings` added to the protected set (M3). See §3 for the M8 reasoning. |
| s3-triggers-driver-docs | New BEFORE UPDATE triggers on the s2 pattern: `driver_profiles` protects `verification`, `rating`, `rating_count`; `documents` protects `status`. Everything a driver legitimately self-edits (accepting, zones, CliQ alias, parcel preferences, photo, document number/expiry/file) is untouched. |
| s4-points-log-insert | Drops policy `points_log_insert_own` and revokes INSERT on `points_log` from `authenticated`. Verified first: the client only ever GETs `points_log`; all writes arrive via the definer RPCs (`award_points`, `complete_booking`), whose owner writes are unaffected — as proven by the fact that `complete_booking`'s driver already inserts rows for the *passenger*, which the dropped policy never permitted. |
| s5-storage-limits | `storage.buckets` update for `barq-identity`: `file_size_limit = 5242880` (5 MiB), `allowed_mime_types = {image/jpeg, image/png, image/webp, application/pdf}`. |
| s6-parcels-pool-view | Creates `public.parcels_pool` (owner-run view; WHERE `driver_id is null and status = 'pending' and public.is_driver()`; the recipient columns are not in the SELECT at all) and recreates `parcels_read_parties_admin` WITHOUT the pool clause (Stage 4 parties shape + the Stage 6 staff widening). Ends with a PostgREST schema reload notify. |
| s7-rpc-submit-parcel-prohibited | Adds `settings.prohibited_terms` (jsonb, seeded with exactly the client's 9 `PROHIBITED_KEYWORDS`) and re-issues `submit_parcel` as the Stage 7 s1 body plus a substring screen of `p_desc` against that list, raising on a hit. Admin-editable in the settings row; no app settings-form field this stage (documented limit, §7). |

## 3. The M8 verdict — resolved by evidence, then by mechanism

**The trace (all of it reproducible from the repo):**

1. Every legitimate non-admin write to `users.points_balance`
   happens inside a SECURITY DEFINER RPC: `award_points` (Stage 7
   s3) and `complete_booking` (Stage 4 s7d). No direct client write
   exists — the client's users-PATCH whitelist (`USER_PATCH_FIELDS`)
   has never contained `points_balance`.
2. The Stage 3 guard keyed only on `auth.uid()`/`is_admin()`.
   `auth.uid()` is a request-scoped GUC and still names the API
   caller inside definer RPCs — the RPCs' own caller checks
   (`caller_app_id()` etc.) depend on exactly that and were
   live-verified in Stages 4–6. Read literally, the old text would
   raise for RPC-internal points UPDATEs too.
3. But the recorded live evidence never actually exercised that
   path: the Stage 3 appendix (§41) is row counts, and the Stage 4
   appendix (§42) is counts plus a read-only app inspection — no
   non-admin points award was ever executed against the live
   trigger on record. The mock harnesses pass because their RPC
   handlers write the tables directly, never through the simulated
   REST-PATCH trigger — a modelling choice, not a proof about
   Postgres.

**Verdict:** the audit's «محتملة» was the right grade. A conflict
could neither be confirmed nor refuted from local evidence — and a
guard whose correctness depends on unrecorded live behaviour is a
defect in itself. Stage 8 therefore does not merely document the
trace; it removes the ambiguity by construction:

- The guard is re-issued **SECURITY INVOKER** with an executor
  gate: inside an invoker trigger, `current_user` is the role
  executing the UPDATE statement — `authenticated`/`anon` for a
  direct PostgREST write (the guard applies), the function owner
  (`postgres`) for any UPDATE issued inside a SECURITY DEFINER RPC
  (the guard passes), and likewise for direct DB/service sessions.
- This is the same mechanism that already explains a verified live
  fact: definer-RPC inserts into `points_log` were never stopped by
  its caller-scoped RLS insert policy (a driver inserts the
  *passenger's* trip rows in `complete_booking`).
- After Stage 8, the repo text and the intended behaviour coincide
  by mechanism, and the S4 test pins both sides behaviourally
  (direct PATCH refused; RPC writes land).

## 4. Client changes — v40 (`js/app.js`, `js/config.js`, `index.html`, `sw.js`)

* **L1:** `setUserStatus`'s RPC-network fallback is `connFail` —
  the `finish(false)` local flip and the `patchUsersRow()` call
  (a function that does not exist anywhere in the shipped code)
  are gone. `patchUsersRow` no longer appears in `app.js` at all.
* **Handler tails (Stage 7's flagged three):** `submitParcel`,
  `grantFreeMonth` and `extendSub` end in `connFail()` when the
  tables are not loaded — no local-only writes, no lying audit
  line (extendSub's tail wrote one), and `submitParcel`'s success
  alert is guarded by `if (serverRes)`, so the null-response throw
  that used to fire *after* the parcel was added locally is
  impossible.
* **L5:** `window.BARQ_SYNC` and `window.BARQ_EXPORT` install only
  when the host page set `window.__BARQ_TEST_SEAMS__ === true`
  before `app.js` loads. The test harnesses opt in explicitly;
  production never sets it, so the shipped app exposes neither
  seam. (`BARQ_NAV` stays: it exposes navigation state only, and
  the audit did not name it.)
* **L10:** the passenger support view labels an open complaint
  «مفتوحة» — the admin queue's exact mapping (`resolved` → «تم
  الحل», otherwise «مفتوحة»). The string «قيد المعالجة» no longer
  exists in the app.
* **L4 (client half):** `loadTripsMoney()` also GETs
  `parcels_pool?select=*` (failure-tolerant, like `parcel_codes`:
  a pre-cutover server without the view degrades to "no pool
  rows", never a failed load). The parcel merge is one helper,
  `applyParcelRow(row, withContacts)`: table rows merge with
  contacts (the caller is a party), pool-view rows merge without —
  they cannot write contacts, nor erase contacts a party read
  already supplied. `tmRowToParcel` normalises absent recipient
  fields to `null`, so a pool parcel object carries
  `recipientName/recipientPhone = null`, while the assigned
  driver's objects (table rows) carry the real values.
* **Geo cleanup:** `state.geoDistances` is removed from the state
  init, and the override branches in `geoDistanceKm` /
  `geoIsOverridden` are gone. Behaviour is identical by
  construction: the map was initialised `{}` and no code path has
  written it since v34 (admin distance edits write the
  `geo_localities` table), so the removed branch could only ever
  fall through to `geoDefaultKm` / `false` — which is what the
  not-loaded paths still return. The loaded path (table data) is
  untouched.
* **M1 (client half):** none needed. The client already renders
  `reject_booking`'s returned status (`res.status` drives the
  mirror), so the server-computed outcome flows through unchanged;
  it keeps sending `p_no_driver` as a vestigial hint the server
  now ignores — which also keeps the v39 client safe against the
  Stage 8 server and vice versa.
* **Version:** footer «الإصدار 40», service-worker cache
  `barq-v40`, Stage 8 paragraph added to the `js/config.js` header.

## 5. M7 — the CSP meta is SKIPPED, deliberately

The task's bar for adding a Content-Security-Policy `<meta>` was:
a complete inventory of external origins **and** local proof it
cannot break the app. The inventory (from the code) is:

* `https://ugrpfxakunipipmkvhsd.supabase.co` — REST, Auth, Storage
  signed URLs (connect/img).
* `https://fonts.googleapis.com` (CSS) + `https://fonts.gstatic.com`
  (font files) — index.html.
* `https://maps.googleapis.com` — the Maps JS API loader and its
  API endpoints (script/connect).
* `https://router.project-osrm.org` — route geometry (connect).
* `https://nominatim.openstreetmap.org` — reverse geocoding
  (connect).
* `data:` / `blob:` images — photo rendering and report export.
* `https://wa.me` — plain outbound links (not a fetch).

Why no policy ships anyway:

1. **The map's runtime hosts are not enumerable from the code.**
   Google Maps loads tiles and imagery from hosts it chooses at
   runtime (`khms*.googleapis.com`, `maps.gstatic.com`,
   `*.ggpht.com`, street-view endpoints) and varies them by
   region/version. A policy missing one host silently breaks map
   rendering for real users — exactly the failure mode the task
   forbade gambling on, and it cannot be disproven locally (the
   local suite never renders a real Google map).
2. **The app's own markup caps the benefit.** ~155 inline
   `onclick` handlers and pervasive inline `style` attributes mean
   `script-src`/`style-src` would require `'unsafe-inline'`
   regardless — the policy would mostly police connect/img, not
   the script-injection surface CSP exists for. The existing
   mitigations stand (systematic `esc()`, the `imgSrc` allowlist,
   no third-party scripts besides Google's loader).
3. A `<meta>` policy also cannot express `frame-ancestors`, so
   the clickjacking half of M7/T3 is unfixable from the page
   anyway — it belongs to the hosting/domain decision, where real
   headers can be set.

**Recommendation recorded for the owner:** revisit CSP together
with the custom-domain/hosting decision (response headers at the
host, a report-only rollout first, and a live map check on a real
device as the acceptance test). Nothing in v40 changes here.

## 6. Repo self-containment (M5/T1) — publish list for the main session

Verified present in the working copy (they were local-only, which
is the finding — the fix is publishing them, not creating them):

* `backend/stage1-auth-rls.sql` — the Stage 1 foundation file (M5).
* `backend/stage6/sections/` — all 9 section files (T1).
* `tests/fixtures/app_state_snapshot_2026-12-05.json` — COPIED
  from `backups/` in this stage; the v38/v39/v40 suites now read
  it from the repo-relative fixture path, so the suite passes
  from a clean clone. (The `backups/` original stays as the local
  Stage-0 record.)
* This stage's own files (`backend/stage8/**`, `tests/v40-*.js`,
  the reworked v38/v39 suites, `TEST_RESULTS.md`) join the same
  publish batch as the app build, as in every stage.

## 7. Order of cutover (for the main session)

1. Publish the v40 app build. It is safe against BOTH database
   states: the parcels_pool fetch is failure-tolerant; the seams
   gate is client-only; `reject_booking`'s signature is unchanged.
   One sequencing note: before s6 runs, the table policy still HAS
   its pool clause, so pool parcels reach the driver via the table
   read while the view fetch simply finds no view and degrades to
   empty; after s6 they arrive via the view instead. There is no
   window in which pool parcels are invisible — the two reads
   overlap by design. (In that pre-s6 window a pool parcel's
   recipient fields still arrive via the table read, as they did
   in v39 — the L4 closure takes effect exactly when s6 runs.)
2. Run s1 → s7 verbatim, in order (they are independent; the order
   is for the record).
3. Verify by read-only state query: `reject_booking` /
   `submit_parcel` bodies are the Stage 8 ones; the three trigger
   functions are `security invoker` with `warnings` /
   `verification` in their lists; `points_log_insert_own` is gone;
   the bucket row carries the limits; `parcels_pool` exists and the
   parcels policy has no pool clause; `settings.prohibited_terms`
   holds the 9 terms.
4. Live-verify: a driver rejecting with two eligible drivers
   remaining leaves the booking open (and the third rejection
   closes it); a driver PATCHing his own `verification` is
   refused while his `accepting` toggle still saves; a passenger
   cannot clear his warnings and cannot POST a points_log row;
   the welcome award and a completed trip still land points
   (the M8 positive proof, live); a banned description submitted
   by direct RPC is refused; a driver's pool list shows no
   recipient phone until he claims the parcel.

## 8. Rollback

* **s1:** re-run the Stage 6 s7 `reject_booking` body
  (`backend/stage6/sections/s7-rpc-notifications.sql`, part 2).
* **s2/s3:** re-run the Stage 3 s9 trigger body
  (`backend/stage3/sections/s9-trigger.sql`) to restore the old
  users guard; drop the two new triggers + functions
  (`drop trigger trg_driver_profiles_protect_privileged …` etc.).
* **s4:** recreate policy `points_log_insert_own` from Stage 3 s6
  and `grant insert on public.points_log to authenticated`.
* **s5:** `update storage.buckets set file_size_limit = null,
  allowed_mime_types = null where id = 'barq-identity'`.
* **s6:** drop the view and recreate the Stage 6 s6 parcels policy
  (with the pool clause) from
  `backend/stage6/sections/s6-pool-visibility.sql`.
* **s7:** re-run the Stage 7 s1 `submit_parcel` body
  (`backend/stage7/sections/s1-rpc-submit-parcel.sql`, function
  only — not its trailing NOT NULL relax, whose column is gone);
  `settings.prohibited_terms` may stay (an inert column) or drop.
* **Client:** republish the v39 build.

## 9. Honest limits

* The v40 tests mirror the Stage 8 SQL in the fake server (the
  established harness pattern); they prove the client behaviour
  and the package's text, not a live Postgres execution. The live
  proof is the cutover verification in §7, owned by the main
  session. In particular the M8 executor-gate semantics
  (`current_user` inside an invoker trigger) are standard Postgres
  behaviour asserted by design + harness modelling; the §7 step-4
  live checks are where they are proven against the real project.
* The storage limits (s5) are pinned by SQL text only — the fake
  harness has no Storage API surface to exercise them against.
* `settings.prohibited_terms` is admin-editable in the settings
  ROW (SQL editor / admin REST); the app's settings form does not
  expose it in this stage. The client keeps its built-in list for
  instant feedback — if an admin edits the server list, the two
  layers can drift until a client build updates `pricing.js`;
  the server list is the enforcing one.
* The geo-data.js header comment still mentions the retired
  `state.geoDistances` (it is a generated data file; the comment
  is stale, the data is not). Not edited — regenerating geo data
  is out of this stage's scope.
* Historical TEST_RESULTS sections (§§1–45) still mention
  `tests/fixtures/seed.js` and the `backups/` snapshot path —
  they describe the states of their day and are not rewritten;
  §46 records the deletion and the move.
