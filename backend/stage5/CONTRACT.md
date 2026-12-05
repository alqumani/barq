# BARQ Stage 5 — Contract (app-rewire worker)

Root SQL: `backend/stage5-money-misc.sql` (40,338 bytes) = header + the
10 sections in `backend/stage5/sections/` in filename order
(s1-columns, s2-rls, s3-rpc-complaints, s4-rpc-notifications,
s5-rpc-lifecycle, s5b-rpc-deliver-fix, s6-rpc-subscriptions,
s7-rpc-audit, s8-seed, s9-final). LOCAL ONLY — nothing here has run
live and nothing has been published. Prerequisites: Stages 1–4 live.
Cutover pastes each section verbatim (Stage 3 protocol, TEST_RESULTS
§41). Known limits / deviations: root-file header items 1–12 (also
§"Known limits" below).
Do NOT write TEST_RESULTS §43 here — another worker does that after
the app rewire.

## 1. Tables (Stage 5 changes only; full DDL is backend/schema.sql)

| Table | Stage 5 additions |
|---|---|
| `complaints` | `app_id` text (blob id, unique where not null, server default `gen_random_uuid()`), `client_key` text (unique where not null), `category` text, `urgent` bool default false, `ref_type` text (`booking`/`parcel`/`trip` or NULL), `ref_id` text, `user_name` text, `resolved_by` uuid → users(id), `resolved_at` timestamptz, `resolution_note` text. Status stays `open`/`resolved` (schema.sql CHECK, untouched). |
| `notifications` | `app_id` text (unique where not null, server default `gen_random_uuid()`). The default matters: the Stage 4 RPCs insert notifications with no `app_id`, and the mark-read RPC (s4) addresses rows by `app_id` — from Stage 5 on every row gets one automatically. Rows created before Stage 5 carry NULL `app_id` and cannot be mark-read by `app_id` until the cutover worker backfills them (see §9). |
| `driver_profiles` | `rating_count` int default 0, CHECK ≥ 0. `rate_booking` keeps the running average server-side (`rating` numeric(3,2) already existed). **Backfill in s1:** `rating_count = 1` where `rating` is not null — the seed drivers carry rating 4.8/4.5/4.2 with `ratingCount = 1` in the blob, so a count of 0 would make the first table rating REPLACE the seeded average instead of blending with it. |
| `audit_log` | No change (Stage 4 added `actor_app_id`). Read path is the `admin_list_audit` RPC (s7); the table's RLS stays admin-SELECT-only (Stage 4 s4b). |
| `subscriptions` | No change. The three s6 RPCs write it atomically with their ledger row. |
| `bookings` / `parcels` / `commissions` / `payments` | No new columns. `cancel_booking` writes `bookings.status='cancelled'` (+ seat release on `trips`); `rate_booking` writes `bookings.rating`; `reject_parcel_suspicious` writes `parcels.status='rejected_suspicious'` + `reject_reason`/`rejected_by`/`rejected_at`. |

Money model (unchanged): passenger pays DRIVER (cash, or CliQ to the
driver's own alias); platform dues come FROM drivers to CliQ
ALQUMANI / ALQUMANI1; NO platform wallet. Three ledgers as Stage 4:
driver fare = `payments` kind `booking`/`parcel`, direction
`passenger_to_driver`; BARQ commission = `commissions` (owed/settled);
subscription dues = `payments` kind `dues`/`subscription`, direction
`driver_to_platform`. `subscriptions` holds the period only.

## 2. Helpers

| Helper | Notes |
|---|---|
| `is_staff()` | NEW (s2). Mirrors `is_admin()`/`is_driver()` exactly: `profiles.role='staff'` via `auth.uid()`, SECURITY DEFINER, stable. **No revoke** — the RLS policies below call it as the querying user, so it must stay executable (same as `is_admin()`/`is_driver()`, which also carry no revoke). |
| Stage 1–4 helpers (reused, unchanged) | `caller_app_id()`, `caller_user_id()`, `caller_is_suspended()`, `driver_can_work()`, `log_audit()`, `insert_payment_row()`, `insert_commission()`, `next_ref_code()`, `to_trip_tz()`. |

## 3. RPCs (all SECURITY DEFINER, granted to `authenticated` only)

| RPC | Who may call | Behaviour / returns |
|---|---|---|
| `submit_complaint(p_text, p_category, p_urgent, p_ref_type, p_ref_id)` | any non-suspended signed-in user | Text required, trimmed, 1–2000 chars (audit E2-10 cap — complaints had no length limit). `p_ref_type` must be `booking`/`parcel`/`trip` or NULL. Returns `{complaint_app_id, complaint_id, status:'open'}`. Audit-logged (no text in the audit details — only category/urgent). |
| `list_my_complaints()` | any signed-in user | Own rows only (`user_id = caller_user_id()`), urgent first, newest first. Returns setof `complaints`. |
| `admin_list_complaints(p_status)` | admin or staff | All rows (`p_status` NULL = any status), urgent first, newest first. Returns setof `complaints`. A non-admin/non-staff caller gets an EMPTY set (not an error) — the client only calls it for admin/staff. |
| `resolve_complaint(p_complaint, p_note)` | admin or staff | `open` → `resolved` only. Records `resolved_by`/`resolved_at`/`resolution_note`, notifies the complainant in-app. Returns `{complaint_app_id, status:'resolved'}`. |
| `mark_notification_read(p_notification)` | the notification's owner | Row addressed by `app_id`; wrong owner or missing row raises `not found`. Already-read returns `{read:true, already:true}` (idempotent). Returns `{notification_app_id, read, already}`. |
| `mark_all_notifications_read()` | any signed-in user | Marks all own unread rows read. Returns `{marked: n}`. |
| `cancel_booking(p_booking)` | the passenger, the assigned driver, or admin | v32 live-status gates: `pending_dispatch`, `pending_quote`, `assigned`, `accepted` only. Seat booking on a published trip (`trip_id` set + `accepted`) releases its seats atomically (`seats_taken -= seats`, `full` → `open`). Already-cancelled returns `{status:'cancelled', duplicate:true}`. Notifies the driver when one is assigned. **No refund, no fee, no payment row** — the refund/no-show policy (audit F8/G-07) is still an open owner decision. Returns `{booking_app_id, status:'cancelled'}`. |
| `rate_booking(p_booking, p_stars)` | the passenger | `completed` only, rating NULL only, stars 1–5. Sets `bookings.rating` and moves the driver's running average in `driver_profiles` (`rating`, `rating_count`) — the same math the blob used. Returns `{booking_app_id, rating, driver_rating, driver_rating_count}`. |
| `reject_parcel_suspicious(p_parcel, p_reason)` | admin, or the assigned driver BEFORE pickup (`pending`/`assigned`) | Reason MANDATORY (1–500 chars) — the blob required it too. Sets `rejected_suspicious` + `reject_reason`/`rejected_by` (caller name)/`rejected_at`, notifies the sender WITH the reason. Already-rejected returns `duplicate:true`. Returns `{parcel_app_id, status:'rejected_suspicious'}`. |
| `mark_parcel_in_transit(p_parcel)` | the assigned driver | `picked_up` → `in_transit` only. Already in transit returns `duplicate:true`. Returns `{parcel_app_id, status:'in_transit'}`. |
| `reissue_parcel_codes(p_parcel)` | admin only | Closes Stage 4 known limit 5. Parcel must be open (`pending`/`assigned`/`picked_up`/`in_transit`). Generates two NEW distinct 4-digit codes, resets both attempt counters to 0, updates the `parcels.delivery_code` mirror. Returns `{parcel_app_id, pickup_code, delivery_code}` **to the admin only** (who passes them to the sender/driver out of band). The code values are NEVER written to `audit_log`. |
| `grant_free_month(p_app_user_id)` | admin only | The ONLY free-month path (v28). Active subscription exists → extend its `end_date` by **1 calendar month** (the `admin_approve_driver` precedent; the old blob code used +30 days — see deviation 3). None active → insert a new free month (price 0, `founding_free`, +1 month) + a zero-amount ledger row (`subscription`, `admin_grant`, `granted`, `driver_to_platform`). Notifies the driver. Returns `{app_user_id, subscription_end, extended}`. |
| `extend_subscription(p_app_user_id, p_months)` | admin only | Cash received in person (the old `extendSub` blob path). Months 1–12 (default 1). Extends from `max(current end, today)` by `p_months` — paid days never lost — or starts a new period; amount = months × `settings.subscription_price`; ledger row (`subscription`, `cash`, `received`). Notifies the driver. Returns `{app_user_id, subscription_end, amount}`. |
| `apply_subscription_renewal(p_payment)` | admin only | Confirms a pending renewal declaration (`dues` or `subscription`, `pending_admin_confirmation`, `driver_to_platform`) AND applies the paid month in ONE transaction. **Unlike `confirm_dues`, it settles NO commissions** — a renewal pays the subscription. Extends from `max(current end, today)` by 1 month, or inserts a new period. Notifies the driver. Returns `{payment_app_id, status:'confirmed', subscription_end}`. Replaces the client-side `applyPaidSubscription` + `idUpsertSubscription` pair. |
| `admin_list_audit(p_limit, p_offset, p_entity)` | admin only | Paged audit read, newest first (`created_at desc, id desc`). Limit clamped 1–200 (default 50), offset ≥ 0. `p_entity` NULL = all entities. Returns setof `audit_log`. A non-admin caller gets an EMPTY set. The audit stays append-only — no update/delete path exists anywhere. |

Every RPC writes an `audit_log` row (actor = Auth identity, never a
client-sent name) and raises (no partial writes) on any gate failure —
except `mark_notification_read` / `reissue_parcel_codes` wrong-code
style returns, which return error objects so counters survive (same
pattern as Stage 4 `pickup_parcel`/`deliver_parcel`).

**AMENDMENT — `deliver_parcel` (Stage 4 s7c, redefined in s5b):** the
Stage 4 gate raised unless the parcel status was exactly
`picked_up` — but the app's lifecycle is pending → picked_up →
in_transit → delivered (`parcelStepIndex`, `myActiveParcels`, and the
client-side `parcelProof` deliver guard all accept `in_transit`), and
Stage 5 adds `mark_parcel_in_transit` (s5). Without the amendment a
parcel moved to `in_transit` could NEVER be delivered — no commission,
no fare. s5b redefines the function with the gate widened to
`status IN ('picked_up', 'in_transit')`; every other line is the s7c
body verbatim, so delivery from `picked_up` (v36 R5) is untouched.
The v37 R6 test proves the fix end-to-end (transit → deliver with
commission + fare).

## 4. RLS summary (Stage 5 tables + staff additions)

Reads per role; NO insert/update/delete policy for `authenticated`
anywhere (RPCs only); `anon` revoked everywhere.
- `notifications`: the owner only.
- `complaints`: admin, staff, or the owner.
- `bookings` / `parcels` / `commissions` / `payments`: Stage 4
  party-or-admin policies PLUS a staff policy each (`*_read_staff`,
  `using (public.is_staff())`) — staff reads everything for support
  work. `trips` was already any-authenticated.
- `audit_log`: admin SELECT only (unchanged from Stage 4).
- `parcel_codes` / `ref_counters`: no API access at all (unchanged).

## 5. Seed — blob-id → UUID mapping

Namespace UUID `4d8c7548-bd26-5438-b7a3-9a446b2b3a61`
(= `uuid5(uuid.NAMESPACE_DNS, 'barq-stage5')`); each id is
`uuid5(namespace, blob_id)`.

| Blob id | UUID | Notes |
|---|---|---|
| cmp1 | `3055734e-b969-5b5d-8ed5-52f8f87337c1` | pass1 (ليان العمري), open, demo complaint «تأخر السائق 10 دقائق عن الموعد (شكوى تجريبية)», 2026-12-04 08:00 |
| n101 | `846768c4-aa24-5db6-8c4c-373366f2e09b` | driver4, unread, approval notification, 2026-12-05 09:18 |

The blob `auditLog` was empty in the snapshot (audit lived in
localStorage only, pre-Stage 4) — `audit_log` seeds nothing.

## 6. App rewire (v37) — what the client must do

- **Money reads from tables (Stage 4 overlay already loads them):**
  `loadTripsMoney()` already reads commissions/payments via
  RLS-authenticated REST; the driver dues screen («مستحقاتي») and the
  admin trips/revenue report read `state` merged by the overlay — with
  Stage 5 the staff screens read the same tables too (their RLS now
  allows it), so staff no longer depends on the blob mirror for money.
  The blob stays the fallback ONLY if the tables are absent (v34-style
  fallback, same as Stages 3/4).
- **Complaints:** `REF.complaints` — `loadComplaints()` reads the
  `complaints` table via REST/RLS and merges over the blob in memory
  only; submit goes through `submit_complaint` (RPC-first, blob mirror
  on success); resolve goes through `resolve_complaint`. No direct
  client writes to the table.
- **Notifications:** `REF.notifs` — `loadNotifications()` reads the
  `notifications` table via REST/RLS (own rows) and merges over the
  blob in memory only; read-state changes go through
  `mark_notification_read` / `mark_all_notifications_read`. The
  Stage 4 RPCs keep writing notifications server-side (they now get an
  `app_id` automatically from the s1 default).
- **Audit:** admin reads via `admin_list_audit` (paged) into
  `REF.auditRows`; `adminAudit()` renders from it when loaded, blob
  fallback otherwise.
- **Lifecycle RPCs via `tmCall`** (same seam as Stage 4, blob fallback
  on network/404, alert + no blob change on server rejection):
  `cancelBooking` → `cancel_booking` (seat release comes back in the
  refresh), `rateBooking` → `rate_booking`, `rejectParcel` →
  `reject_parcel_suspicious`, `parcelAdvance(transit)` →
  `mark_parcel_in_transit`, `grantFreeMonth` → `grant_free_month`,
  `extendSub` → `extend_subscription`, `confirmCliqPayment` for a
  renewal declaration (`forSubscription` / kind `subscription`) →
  `apply_subscription_renewal` instead of `confirm_dues`.
- **Overlay guards relax:** Stage 4's overlay never overwrote a blob
  `cancelled` booking or a blob `rejected_suspicious` parcel because no
  RPC existed for those transitions. In v37 the table IS authoritative
  for both (the RPCs exist), so the table status now wins — remove both
  guards.
- **Privacy + Terms pages:** two in-app screens (Arabic, RTL) reachable
  from the account menu («القائمة» → «سياسة الخصوصية» / «الشروط
  والأحكام»). The text is drafted from what the app ACTUALLY does
  (phones visible to the trip's parties, CliQ aliases, documents in a
  private bucket, money flows) plus the audit §13 open questions — and
  every statement the owner has NOT decided (licensing, company form,
  refunds, insurance, data retention, age limit, …) is written as a
  plainly-marked placeholder block («بانتظار قرار المالك — مسودة») for
  his review, NEVER as fact. No claim of licensing or registration
  status anywhere.
- **Version pins:** footer «الإصدار 37», sw cache `barq-v37`, Stage 5
  paragraph in `js/config.js` (same style as Stage 4).

## 7. Known limits / deviations (mirror of the root-file header)

1. `cancel_booking` creates NO payment row and reverses nothing — a
   cancelled fare's refund (if any) and any cancellation fee are still
   an open owner decision (audit F8/G-07). The driver is notified of
   the cancel; the passenger is not (the passenger IS the canceller in
   the common path — the admin-cancel case notifies the driver only).
2. `admin_list_complaints` / `admin_list_audit` return an EMPTY set to
   a non-authorised caller instead of raising — the client only calls
   them for admin/staff, and the empty set keeps the list screens
   rendering instead of erroring.
3. `grant_free_month` extends an active period by **1 calendar month**,
   not +30 days (the `admin_approve_driver` precedent). The old blob
   code used +30 days; a grant across a 31-day month now covers one
   day more, across February one–three days less. The owner was not
   asked — the difference is one day at most and the month unit matches
   the subscription model; flagged here for his review.
4. `apply_subscription_renewal` settles NO commissions, unlike
   `confirm_dues` (FIFO). A renewal declaration is identified by the
   CLIENT flag (`forSubscription` / kind `subscription`) — the server
   does not store the flag. If the admin confirms a renewal declaration
   through plain `confirm_dues` by mistake, the amount settles
   commissions FIFO and the subscription does NOT extend; the client
   must route renewal declarations to `apply_subscription_renewal`.
5. `reissue_parcel_codes` returns the new codes to the ADMIN in the
   RPC response — the admin passes them to the sender/driver out of
   band. There is no in-app channel for the reissued codes (no push,
   no SMS); until one exists the admin relays them manually.
6. Complaints have no reopen, no reply thread, no SLA (audit §8: the
   shipped complaint feature was submit + resolved only) — Stage 5
   keeps exactly that scope. `in_progress` is not a status.
7. `rate_booking` moves the driver average in `driver_profiles` but
   the blob driver object keeps its own running average in the mirror
   — the overlay does not copy `rating_count` back into the blob
   (the blob driver has `rating`/`ratingCount`; a later Stage 6
   retirement removes the duplication).
8. Notifications created by Stage 4 RPCs BEFORE the Stage 5 cutover
   carry NULL `app_id` (no default existed then) — they cannot be
   mark-read by `app_id` until the cutover worker backfills them
   (`update notifications set app_id = gen_random_uuid() where app_id
   is null`). In the seed data this affects zero rows (only n101
   exists, seeded with its `app_id`).
9. Staff read policies grant staff FULL reads of bookings/parcels/
   commissions/payments (support work). Staff still cannot read
   `audit_log`, `parcel_codes`, `ref_counters`, or identity PII beyond
   what the Stage 3 `public_identity` view exposes.
10. The privacy/terms pages are DRAFTS with owner placeholders (see
    §6) — they must not be read as legal advice or as the company's
    settled position. The audit §13 questions (15 open items) are
    listed in the pages as open items, not answered.
11. **Stage 4 `deliver_parcel` is AMENDED by Stage 5 s5b** (see the
    amendment note in §3): the only change is the status gate
    (`picked_up` → `picked_up`/`in_transit`). The Stage 4 root file
    is NOT edited — the amendment lives in the Stage 5 root, which
    runs after Stage 4, so the live function ends up with the widened
    gate. If Stage 4's file is ever re-run alone after Stage 5, the
    narrow gate returns and `in_transit` parcels strand again.
12. **Rating-count backfill (s1):** `rating_count = 1` where a rating
    exists mirrors the blob seed (`ratingCount = 1` for the three rated
    drivers). If a live driver somehow has a rating from MANY ratings,
    the backfill still writes 1 — the true count is unknown server-side
    (the blob never stored a per-driver count beyond 1 in the seed);
    the average self-corrects as new ratings arrive.

## 8. Live checks for the cutover worker (before running)

- Stage 4 live state intact: `trips/bookings/parcels/commissions/
  payments` = 4/3/2/2/3; `stage4_rpcs` = 17 (Stage 4 §9 checks).
- `select count(*) from complaints` — expect 0 rows live (the table
  exists from schema.sql but was never written); `select count(*) from
  notifications` — expect the rows the Stage 4 RPCs wrote (each with
  NULL `app_id` — backfill after s1, see limit 8).
- `select conname from pg_constraint where conrelid =
  'complaints'::regclass and contype='c';` — the status CHECK name
  (Stage 5 does not touch it, but note it for the record).
- After running: `complaints` = 1 (cmp1), `notifications` ≥ 1 (n101
  + any live rows), `admin_list_audit` exists and returns rows only
  for admin; anon GET on `complaints`/`notifications` returns 401;
  a staff login reads bookings/parcels/commissions/payments.
- Ground truth by state query, never by a browser agent's report
  (Stage 3 protocol).
