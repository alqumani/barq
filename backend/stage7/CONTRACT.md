# BARQ — Stage 7: Audit Fixes H1 + H2 and Dead-Code Cleanup (v39) — CONTRACT

Status: **BUILT LOCALLY, NOT YET RUN LIVE.** This contract is the design
record for Stage 7, which closes the two CONFIRMED high findings of the
2026-12-06 security audit (`~/workspace/barq-audit/REPORT.md` §2, H1 +
H2) and executes the owner's dead-code cleanup order of the same day.
The SQL in `backend/stage7/` and the v39 app build exist in the repo;
nothing here has been executed against the production project yet. The
main session runs the cutover later, exactly as Stages 3–6 were run:
publish the app build, run the sections verbatim in order, verify by a
read-only state query, then live-verify the app.

---

## 1. Scope

* **H1 — the parcel delivery code was readable by the assigned driver.**
  `public.parcels` carried a legacy mirror column `delivery_code`
  holding the same value as `public.parcel_codes.delivery_code`.
  Parcels RLS lets the assigned driver read his parcel rows whole (RLS
  is row-level, not column-level), so he could read the delivery code
  and call `deliver_parcel` with it — completing a "delivery" (and its
  commission) without handing anything to the recipient. The codes
  table itself was always correctly locked down (Stage 4 s4b: sender +
  admin only), and `deliver_parcel` already validates against it.
* **H2 — `award_points` was an open points mint.** The Stage 6 body let
  any signed-in caller award himself any amount with any reference;
  the points_log unique index only stops the same reference repeating,
  and the welcome path's NULL-ish references sat outside it.
* **Dead-code cleanup (owner order, verified items only):** `js/seed.js`
  leaves the app payload (it becomes a test fixture), the legacy
  `backend/schema.sql` and the never-implemented `backend/API.md` are
  deleted, the unused `CFG.appStateId` is removed, and three blob-era
  handler tails (`submitComplaint` / `declareDuesPaid` /
  `resolveComplaint`) are aligned to the v38 `connFail()` path.

**Untouched, by the owner's standing orders:** the pricing math and the
money model (base fare 5 JOD, distance tiers, 0.50 JOD commission per
completed passenger seat and per completed parcel, 10 JOD/month driver
subscription, passenger pays the driver directly, platform dues to
ALQUMANI / ALQUMANI1), every user-facing feature, and — explicitly —
`geoDistanceKm` / `geoIsOverridden` / `state.geoDistances` (their REF
fallback is live code; only one inert branch reads the empty map), the
app.js file layout, `js/geo-data.js`, the SQL section/root duplication
of earlier stages, and the historical stage 3/6 RPC definition files.

## 2. Server changes — `backend/stage7/`

`stage7-audit-fixes.sql` is the concatenation of the sections under
`sections/`; the sections are the paste source of truth (verbatim-paste
protocol, one/two at a time, in filename order). Every section is
idempotent, and every intermediate state is valid: the column drop is
last and the NOT NULL relaxation rides with s1, so no ordering window
can break a parcel submission.

| Section | Change |
|---|---|
| s1-rpc-submit-parcel | `submit_parcel` re-issued as the Stage 4 s6b body verbatim EXCEPT the parcels INSERT no longer writes `delivery_code` (verified by diff: two lines). The generated codes are inserted ONLY into `parcel_codes`, and still returned ONLY to the sender in the RPC response, as before. Ends with `alter table … alter column delivery_code drop not null` so the replacement INSERT is valid while the column still exists. |
| s2-rpc-reissue-codes | `reissue_parcel_codes` re-issued as the Stage 5 s5 body verbatim EXCEPT the `update public.parcels set delivery_code = …` line is removed (verified by diff: one line). New codes land only in `parcel_codes`; attempts reset and the admin-only gate are unchanged. |
| s3-rpc-award-points | `award_points` re-issued with a split authorisation: an **admin** keeps the full Stage 6 ability (any target, any non-zero delta, any ref, idempotency insert unchanged). A **non-admin** may only claim his own welcome award — target must be himself, `p_ref_type` must be `'welcome'`, and the server FORCES the amount to `settings.welcome_points` and the reference to the caller's own `users.id`, so the points_log unique index enforces once-ever no matter what the client sends (`p_delta`/`p_ref_id` from non-admins are ignored). A configured amount ≤ 0 returns `{balance, awarded:false}` without writing. Every other non-admin call raises. Signature and return shape unchanged. |
| s4-drop-delivery-code | `alter table public.parcels drop column if exists delivery_code;` — nothing reads the column (delivery validates against `parcel_codes`; the v39 client reads codes from `parcel_codes`), and no live value is lost: every parcel's codes remain in `parcel_codes`. |

Notes on the H2 design, against the audit's own suggestion: the audit
proposed the forced reference format `welcome:<app_user_id>`; Stage 7
forces the caller's `users.id` (uuid text) instead. The enforcement
property is identical — a non-null, caller-bound, once-ever reference
inside the `(user_id, ref_type, ref_id)` unique index — and the uuid
form needs no string composition in the RPC. Trip points need no
client path at all: `complete_booking` already awards them
server-side (Stage 4 s7d), and the client's trip call is a
`{skipRpc:true}` display mirror.

## 3. Client changes — v39 (`js/app.js`, `js/config.js`, `index.html`, `sw.js`)

* **Codes come from `parcel_codes`.** `loadTripsMoney()` also GETs
  `parcel_codes?select=*` (RLS answers per caller: a sender gets his
  own parcels' rows, an admin all rows, a driver none of his assigned
  parcels' rows). Rows are indexed by parcel uuid
  (`REF.tripsMoney.codesByParcel`); `tmRowToParcel` takes
  `deliveryCode` and `proofCode` from that index — never from the
  parcels row — and the overlay merge copies both codes from the
  converted row, so an admin reissue reaches the sender on the next
  load. A driver-side parcel object therefore carries NO codes, while
  the sender keeps seeing both codes after a reload (the pickup code
  now survives reloads too — previously only the creation response and
  the session held it). The creation flow is unchanged (both codes
  still arrive in the `submit_parcel` response).
* **Honest-failure alignment.** The tables-not-loaded tails of
  `submitComplaint`, `declareDuesPaid` and `resolveComplaint` called a
  local-only `finish(null)` (a blob-era write: the change existed only
  in memory and the success alert lied). All three now end in
  `connFail()` — the unified v38 answer (alert, no local change), like
  `approveDriver` and every other handler.
* **`CFG.appStateId` removed** from `js/config.js` (unused since v38)
  together with its stale comment references in `config.js` and
  `app.js`. The fake config objects inside the test harnesses are
  self-contained and unaffected.
* **Version:** footer «الإصدار 39», service-worker cache `barq-v39`,
  Stage 7 paragraph added to the `js/config.js` header.

## 4. Dead-code cleanup (repo working copy only — no live effect)

| Item | Action | Why it is safe |
|---|---|---|
| `js/seed.js` | MOVED to `tests/fixtures/seed.js`, with a test-only header comment; every test reference updated (the v38 harness require + R12 cross-check read the fixture from its new home). | The app has not loaded it since v38 (not in `index.html`, not in the sw precache — pinned by tests). The suite still runs on it as a fixture; nothing was deleted. |
| `backend/schema.sql` | DELETED. | The legacy demo schema (permissive `demo_anon_all` policies, anon grants — audit M4). It is a file, never executed by anything; the live database was built by Stages 1–6 and is untouched by deleting it. Its danger was precisely that someone might run it. |
| `backend/API.md` | DELETED. | A NestJS/REST API plan that was never implemented; it misdescribes the actual architecture (Supabase REST + SECURITY DEFINER RPCs) to any future reader (audit §3). `backend/INTEGRATION.md` stays. |
| `CFG.appStateId` | REMOVED (see §3). | No reader exists since the Stage 6 blob retirement. |

## 5. Order of cutover (for the main session)

1. Publish the v39 app build (it is safe against BOTH database states:
   before the SQL, `parcel_codes` already exists and the mirror values
   equal the codes values; after the SQL, the codes table is the only
   source and the client already reads only it).
2. Run s1 → s2 → s3 → s4 verbatim, in order.
3. Verify by read-only state query: `parcels` has no `delivery_code`
   column; `submit_parcel` / `reissue_parcel_codes` / `award_points`
   bodies are the Stage 7 ones; a test parcel submitted by a test
   sender carries its codes only in `parcel_codes`.
4. Live-verify: sender sees both codes after reload; the assigned
   driver sees none; a direct self-award RPC call with an inflated
   delta lands exactly `welcome_points` once and never twice; trip
   self-award is refused.

## 6. Rollback

Reversing Stage 7 is three independent moves, in any order:

* **award_points:** re-run the Stage 6 body —
  `backend/stage6/sections/s2-blob-free-rpcs.sql`, part (b) only
  (the `create or replace function public.award_points …` block with
  its revoke/grant). Nothing else in s3 has side effects to undo;
  points_log rows written under Stage 7 stay valid under the old body.
* **Parcel RPCs:** re-run the Stage 4 s6b `submit_parcel` body
  (`backend/stage4/sections/s6b-rpc-submit-parcel.sql`) and the Stage 5
  s5 `reissue_parcel_codes` body (`backend/stage5/sections/s5-rpc-lifecycle.sql`).
* **The column:** `alter table public.parcels add column delivery_code text;`
  then backfill from the codes table —
  `update public.parcels p set delivery_code = c.delivery_code from public.parcel_codes c where c.parcel_id = p.id;`
  The historical NOT NULL can only be re-applied after every parcel
  row has a codes row (`set not null` will fail on code-less rows);
  the Stage 4 seed inserts (s9d) also name the column, so a rollback
  restores their validity too.
* **Client:** republish the v38 build (commits for v39 are separate,
  as in every stage).

## 7. Honest limits

* The v39 tests mirror the Stage 7 SQL logic in the fake server (the
  established harness pattern); they prove the client behaviour and
  the package's text, not a live Postgres execution. The live proof is
  the cutover verification in §5, owned by the main session.
* `declareDuesPaid`'s tables-not-loaded tail is pinned by source, not
  exercised behaviourally: its preconditions (dues owed, which derive
  from the same trips/money tables) cannot coexist with the tables
  being unloaded in the v38+ architecture. The other two handlers'
  tails are exercised behaviourally (tests/v39 R7).
* Three more handlers still carry the same blob-era `finish(null)`
  tail — `submitParcel`, `grantFreeMonth`, `extendSub`. They were NOT
  named in the owner's cleanup order for this stage and are NOT
  changed here; they are recorded so the decision to align them is
  the owner's, informed.
* Historical TEST_RESULTS sections (§§1–44) still mention `js/seed.js`
  and `backend/schema.sql` — they describe the states of their day
  and are not rewritten; §45 records the move/deletions.
* Stage 4's seed section s9d still inserts `parcels.delivery_code`;
  re-running the Stage 4 seed package after Stage 7 would fail on
  that insert. Seeds are historical build inputs, never re-run
  (the same is true of several earlier-stage files); noted, not edited
  — historical stage files are out of this stage's scope.
