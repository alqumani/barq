# Stage 24 — owner queue item 3, Part A (v60): «لوحة السائق» + BRK search + unified menu

Owner order: queue item 3 — «زر القائمة أقصى اليمين + تقارير المالك
الشاملة و«لوحة السائق»». Part A ships the first three pieces; the
reports drill-down extension (new period presets, live driver status,
per-driver accounting, direct-requests section, button-visibility
sweep) is Part B, in the BARQ side chat.

## What Part A builds

1. **Unified ☰ menu button** — the global header (passenger + driver
   shells) now carries a brand-yellow ☰ button directly after the
   brand at the far right (RTL start), the same order as the admin
   header (v54). It opens the «القائمة» menu screen. Visible only
   while a passenger/driver is logged in; the admin shell hides this
   header and keeps its own menu button. Logout is NOT moved (queue
   item 5 owns that).
2. **«لوحة السائق»** (admin, «الإدارة» group) — one row per APPROVED
   driver: full name (+ phone), vehicle (make / year / plate),
   subscription status (paid-until / late / none), commission
   exemption (until date or —), and the actions with icon + text:
   suspend/reactivate, warn, notify (inline text, max 500 chars,
   via the existing notify_user RPC), grant free month, commission
   exemption (date + save, or clear). NO trip counts and NO money
   figures anywhere on this board, by the owner's explicit rule.
3. **Commission exemption (reward)** — `driver_profiles.
   commission_exempt_until` (date) + `admin_set_commission_exemption`
   (admin-only RPC: validates, audits, notifies the driver) + the
   `driver_commission_exempt()` helper. `complete_booking` and
   `deliver_parcel` skip the ledger row while the exemption is
   active (24-a) — a skip, not a 0.00 row, like the private-booking
   rule (Stage 18). Past completions are never rewritten.
4. **BRK reference search** (admin, «العمليات» group) — type a
   ticket's BRK code (dashes/spaces ignored) and get ONE reference
   screen: the trip, the driver + car, the commission collected,
   the linked parcels (same driver + route) and the linked
   complaints (filed by the passenger or about the driver).
   Read-only.

## Server objects (s1, one run)

| Object | Kind | Notes |
|---|---|---|
| `driver_profiles.commission_exempt_until` | column (date, nullable) | added with `if not exists` |
| `driver_commission_exempt(uuid)` | function (stable) | true while the date is today or later |
| `admin_set_commission_exemption(text, date)` | RPC, admin only | set/clear (null), audits, notifies driver |
| `complete_booking(text)` | re-issue | Stage 18 body + (24-a) exemption guard |
| `deliver_parcel(text, text)` | re-issue | Stage 4 s7c body + (24-a) exemption guard |

Grants: the helper and the RPC are revoked from public/anon and
granted to `authenticated`; the RPC itself enforces `is_admin()`.

## Deliberate deviations

- The exemption is a DATE, not a boolean: the owner grants it "as a
  reward" for a period (a month, a quarter), and it must lapse on
  its own. A boolean would need a second admin action to end.
- The board shows the driver's phone (admin-only view, as in
  «المستخدمون») — the owner manages drivers by phone; passengers
  never see this board.
- The BRK search matches bookings only (the ticket code is per
  booking). A trip's code is not a thing: each seat booking on it
  carries its own BRK.

## Verification (before publish)

- `TZ=UTC node --test tests/*.js` — includes
  `tests/stage24-part-a.test.js` (menu button, board shape, exemption
  SQL, BRK search, version re-pins 59→60).
- Live (after the s1 run): admin opens «لوحة السائق» and «بحث برقم
  مرجعي», searches a real BRK (e.g. the campaign booking
  BRK-388268), and the reference screen shows the trip, driver +
  car, and the commission collected.

---

# Addendum — Part B (v61): reports drill-down, live status, accounting, direct requests, button sweep, expense ledger

Owner order: queue item 3, Part B — the reports/owner-reporting half
of the item. Everything is client-only EXCEPT item 7, which adds the
stage's second server section (s2) by the owner's explicit decision
(2026-12-07: «اه اعمل سجل مصروفات»).

## What Part B builds

1. **Reports drill-down** («التقارير») — the KPI cards are tappable
   (`A.repDrill`): completed trips → trip-by-trip list (BRK, route,
   passenger, driver, fare, commission); commission revenue → the
   commission ledger itself with sources; subscription revenue →
   the collected subscription payments; completed passengers → the
   passenger list; expenses → the ledger rows. The subscriptions
   card now counts COLLECTED payments only (received/confirmed) —
   the same definition `reportModel` uses — so card and list agree.
2. **حالة السائقين** (admin, «العمليات») — DISPLAY ONLY, no controls
   (drivers are free, not employees): counts + three lists —
   available now (approved + accepting + active subscription + not
   suspended), on a trip now (with the current passenger count =
   seats of his boarded bookings), unavailable (with the plain
   reason). Actions stay in «لوحة السائق».
3. **حسابات السائقين** (admin, «المالية») — per-driver accounting
   for any period: presets اليوم / هذا الأسبوع / آخر أسبوعين / هذا
   الشهر / هذا الربع / نصف السنة / هذه السنة + custom من–إلى
   (`acctRange`, shared with the expenses screen). Per driver:
   completed trips in the period, platform commissions accrued in
   the period (ledger rows), subscription collected in the period,
   and اشتراك الفترة (مدفوع / غير مدفوع — his subscription covers
   the period, or a subscription was collected during it). Totals
   sit above the rows.
4. **طلبات مباشرة** (admin, «العمليات») — direct car requests
   (bookings with no published trip) in their own section, bucketed:
   بانتظار قبول سائق / مقبولة-جارية / انتهت بدون سائق / مكتملة /
   ملغاة — visually separated from the published-trip bookings.
5. **Button-visibility sweep** — the root cause was CSS, fixed once
   in `css/style.css`: the admin shell redefines `--brand` to
   #111111, so `.btn`/`.btn-accent`/`.btn-cyan` rendered black on
   black inside the shell, and `.bqdash button{padding:0}` beat
   `.btn-sm`. A scoped `.bqdash` block restores the brand contract
   (yellow #F4C430 / black text primary, green/red confirm/danger,
   ghost neutral, padding + min-height) for EVERY admin action
   button — approvals «إجراء», طباعة/PDF/Excel included.
6. **Operational details** — bookings rows show the BRK reference,
   driver name + vehicle (make/year/plate) and the passengers riding
   with him on the trip; published trips show vehicle + passenger
   names; parcels gain a per-driver aggregate card (count, delivered
   count, fare totals); the commissions register shows every
   commission's source (booking BRK + route, or parcel route) with
   per-kind totals.
7. **سجل المصروفات** (admin, «المالية») — the expense ledger screen:
   add form (المبلغ / الفئة / التاريخ / ملاحظة), the period list
   (SAME `acctRange` presets as accounting), per-row two-step delete,
   period total. Reports integration: `reportModel` gains the
   expenses side — `kpis.expenses`, `kpis.revenueTotal`
   (commissions + collected subscriptions) and `kpis.net` — shown
   on «التقارير» (cards + drill-down), on «تقرير الرحلات
   والإيرادات», and in both exports (PDF section + Excel section),
   all from the one model.

## Server objects (s2, one run — sections/s2-expenses.sql)

| Object | Kind | Notes |
|---|---|---|
| `expenses` | table | id uuid pk; app_id text unique (gen_random_uuid()::text, set by the RPC); amount numeric check > 0; category text (Arabic, fixed list); note text; spent_on date default current_date; recorded_by text (caller's app id); created_at |
| `expenses_admin_read` | RLS policy | select to authenticated using is_admin(); NO write policies — RPCs only |
| `admin_add_expense(numeric, text, date, text)` | RPC, admin only | validates amount > 0 + category in the fixed list + note ≤ 500; audits («إضافة مصروف»); returns the new row's identity |
| `admin_delete_expense(text)` | RPC, admin only | HARD delete (owner's correction rule); audits («حذف مصروف») with the deleted row's amount/category/date |

Categories (stored as Arabic text, validated identically on both
sides): تسويق وإعلانات / اشتراكات وخدمات تقنية / تصميم وهوية /
اتصالات وانترنت / مواصلات وتنقل / قرطاسية ومستلزمات / رواتب
ومكافآت / أخرى.

Client reads: `loadExpenses()` — a lazy admin-gated table read
(REF.expenses), the same pattern as the audit rows; after any
successful write the ledger is re-read, never patched locally.

## Deliberate deviations

- The expenses screen and the accounting screen SHARE one period
  state (`ui.acct*`): a period picked in one is the period in the
  other, and «التقارير»'s revenue report keeps its own filter
  (`ui.rev*`, v28) — two filters, one meaning each.
- «الصافي» counts ONLY platform revenue (commissions + collected
  subscriptions). Fares are the drivers' money and never enter it.
- Live status derives "on a trip" from boarded bookings — the only
  honest signal the data carries (no GPS/realtime layer exists;
  that layer remains its own owner decision).
