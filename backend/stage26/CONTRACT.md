# Stage 26 — owner queue item 5 (v63): Jordan time / points / logout

Owner order: queue item 5 — «(أ) وقت الأردن في كل التطبيق، (ب) النقاط:
احذف جملة الشرح وحط «كل رحلة تكملها تربح معنا نقطة» وتأكد أن الـ10
نقاط الترحيبية ونقطة الرحلة تُمنح فعلاً، ورسالة ترحيب بالنقاط عند
التسجيل، (ج) احذف زر «خروج» من الأعلى — الخروج من القائمة فقط».

## What this stage builds

1. **Jordan time everywhere (client-only).** One pinned helper,
   `ammanParts` (Intl, `timeZone:'Asia/Amman'`), now sits behind
   `tzNaive`, `chatDateStr` and `nowISO`. Audit fixes: the points
   history, payments, commissions, booking payment-handshake stamps,
   parcel proof stamps, complaint resolution stamp and the audit
   log all carried RAW server instants (UTC on screen) — their
   converters now route through `tzNaive`; `nowISO()` returned a
   UTC «now» that stamped local records and fed the `advanceOf`
   comparison and `boardUpcomingTrips`' «today» — it now returns
   the Amman wall-clock now; the admin dashboard header date and
   the revenue report's issue stamp (`generatedText`, printed on
   the PDF/Excel) are pinned to Asia/Amman. Stored data and server
   logic untouched — the server already reads naive strings as
   Asia/Amman (Stage 4 s1b).
2. **Points.** The dry rule sentence beside the balance is deleted;
   «كل رحلة تكملها تربح معنا نقطة» stands in its place. The
   awarding logic was VERIFIED, not rebuilt (see the verdict in
   TEST_RESULTS §68): welcome 10 via `award_points` (Stage 7 body,
   amount forced server-side, once-ever), trip +1 via
   `complete_booking` writing `points_log` server-side. The one
   genuinely missing piece — the welcome NOTIFICATION — is s1
   below (`notify_user` is admin/staff-only, so no existing path
   could write it for a new member).
3. **Logout placement (client-only).** The header «خروج» button is
   deleted (the header keeps the name chip only). «تسجيل الخروج»
   remains where Stage 24 put it: the passenger menu, the driver
   menu, and the admin drawer footer. The boot-error card keeps
   its own recovery «تسجيل الخروج» button (not the header).

## Server objects (s1, one run)

- `award_points` re-issued — Stage 7 body verbatim + (26-a): when
  a welcome award row is actually inserted, the same transaction
  inserts the welcome notification into `public.notifications`
  («أهلاً بك في برق 🎉 حصلت على N نقاط ترحيبية هدية انضمامك», N =
  the awarded amount). Idempotent by construction: the award's
  unique index gates the insert, so the notification lands
  exactly once per member, ever.
- No new tables, no new RPCs, no signature/return changes, no
  grant changes.

## Apply + verify (publish step — NOT done by the build)

1. Run `sections/s1-welcome-notification.sql` once in the
   Supabase SQL Editor.
2. Read-only check: the function body carries the notification
   insert —
   `select pg_get_functiondef(p.oid) like '%هدية انضمامك%' from pg_proc p where p.proname='award_points';`
3. Behavioural check (closed test): register a fresh account →
   balance 10, one welcome row in points_log, one welcome
   notification row; completing a trip adds exactly +1.
