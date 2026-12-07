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
