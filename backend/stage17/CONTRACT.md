# Stage 17 (v49) — Admin dashboard redesign per the owner's mockup — CONTRACT

Client-only stage. NO SQL, no RPC changes, no business-logic changes.
Source of truth for the design: `~/workspace/barq/design/dashboard-mockup.html`
(the owner's file, received 2026-12-06 19:36; archived verbatim — do not edit it).

## Owner's six points (his message, 2026-12-06 19:33) — the spec
1. Study the mockup's look and navigation first (esp. mobile).
2. Use the mockup's colour/font system exactly as defined in its `:root`
   variables; colours change only via those variables. Dark mode included.
3. Same structure: sticky header (menu button, logo, user name); KPI card
   grid (2 cols mobile, 4 cols ≥640px); «يحتاج إلى إجراء» panel + shortcuts
   panel; mobile-only bottom bar (المؤشرات، الحجوزات، الرحلات، المزيد);
   side drawer with all sections grouped: التحليل، العمليات، المالية، الإدارة.
4. Replace emojis with the mockup's unified SVG icon set.
5. Wire the card numbers to the REAL data (mockup shows 0s), and every menu
   section to its EXISTING page (no empty placeholder screens).
6. Keep: RTL, buttons ≥44px, visible focus state.
(Everything in his message after point 6 was voided by the owner himself —
«الكلام اللي بعد النقطة ٦ أنساه». Points 1–6 are the whole spec.)

## Section mapping (mockup id → existing adminTab id) — all 16 exist today
- التحليل: indicators→dashboard, reports→reports, insights→ai, audit→audit
- العمليات: bookings→bookings, trips→trips, parcels→parcels, zones→geo
- المالية: pricing→pricing, commissions→commissions, subscriptions→subscriptions,
  payments→payments, revenue→revenue
- الإدارة: users→users, drivers→approvals, complaints→complaints
Navigation MUST go through the existing `A.setAdminTab(id)`; tab ids unchanged,
so history/nav keys (`admin:<tab>`) and any deep links keep working.

## What to build
### A. Admin shell (replaces the current adminView chrome)
When the signed-in user is admin/staff, `adminView(u)` returns the new shell
instead of the current `<h2>لوحة تحكم BARQ</h2>` + `.tabs` strip:
- Wrapper `<div class="bqdash" id="bqdash">` containing, in order:
  1. The SVG sprite (all 19 `<symbol>`s from the mockup, paths verbatim).
  2. Sticky header (mockup `.top` structure): menu icon-button (opens drawer),
     brand block (logo box with i-bolt, `BARQ` + `برق`, tagline
     «من مكانك إلى وجهتك بسرعة وسهولة» — the current live tagline, as in the
     mockup), spacer, user block (real `u.name`, avatar = first letter of name).
  3. Page head: `<h1>` = current section's Arabic title (same labels as the
     existing tabs array, minus emojis); `<p>` = today's date via
     `new Date().toLocaleDateString('ar-JO-u-nu-latn',{weekday:'long',day:'numeric',month:'long',year:'numeric'})`.
  4. `<main>` content: dashboard home (below) or the existing section body.
  5. Mobile bottom bar (mockup `.bnav`): المؤشرات (dashboard), الحجوزات
     (bookings), الرحلات (trips), المزيد (opens drawer). Hidden ≥960px by CSS.
  6. Scrim + drawer (mockup structure): header «الأقسام» + close button;
     the 4 groups above with the mockup's icons per item; footer: تسجيل الخروج
     wired to the EXISTING logout action (find it in the current header/user
     code — do not invent a new one).
- Active item state: `aria-current="page"` on the item matching `ui.adminTab`
  (drawer items, bottom-bar buttons, shortcut buttons where applicable).
- Drawer open/close: presentation-only actions `A.dashMenu(open)` that toggle
  the mockup's `menu-open` class + aria attributes on the shell root directly
  in the DOM (no re-render, no state) — same pattern as Stage 16's
  `A.togglePw`. Escape closes it (one guarded document keydown listener,
  presentation-only). Scrim click closes.
- In admin mode the app's global `<header class="top">` and `<footer>` are
  hidden (toggle a class on `document.body`, e.g. `bq-admin-mode`, from the
  same render path that chooses adminView; CSS: `body.bq-admin-mode > header.top, body.bq-admin-mode > footer{display:none}`). Remove the class when
  leaving admin mode (logout/passenger render). The passenger/driver UI must
  be byte-identical in behaviour when not in admin mode.

### B. Dashboard home (indicators) — mockup layout, real numbers
KPI grid: the mockup's 8 cards in its order, with its icon/chip classes
(money chip for the two money cards, alert chip for complaints), values from
the SAME expressions the current `adminDashboard()` already computes:
1. الحجوزات — `state.bookings.length`; sub «منها N مكتملة» (status completed)
2. الأمانات — `state.parcels.length`; sub «منها N مسلّمة» (delivered)
3. السائقون — val «approved / total» (drivers = users with .driver;
   approved = verification==='approved'); sub «معتمدون / متقدمون»
4. رحلات مفتوحة — trips with status 'open'; sub «قيد التشغيل الآن»
5. قيمة المدفوعات — sum of payments NOT starting with 'pending', 2dp,
   `<small>د.أ</small>`; sub «المسجلة حتى الآن»
6. عمولات المنصة — sum of commissions, 2dp + د.أ; sub «المستحقة»
7. شكاوى مفتوحة — complaints with status 'open'; sub «بانتظار المعالجة»
8. مناطق نشطة — `state.zones.filter(z=>z.active).length`; sub «مفعّلة للحجز»
Drop the old dashboard's trailing «البيانات الأولية تجريبية» notice (the
mockup has no such line; the footer still carries the trial disclaimer).
Panels row (mockup `.panels`):
- «يحتاج إلى إجراء»: computed live —
  pendingApprovals = drivers with verification==='pending';
  openComplaints = complaints with status==='open'.
  If both are 0 → the mockup's empty state verbatim («لا يوجد شيء معلّق الآن»
  + «طلبات اعتماد السائقين والشكاوى المفتوحة تظهر هنا فور وصولها.»).
  Otherwise list one row per non-zero item («طلبات اعتماد سائقين بانتظار
  المراجعة: N» / «شكاوى مفتوحة بانتظار المعالجة: N»), each row a button/link
  calling `A.setAdminTab('approvals'|'complaints')`.
- «اختصارات»: the mockup's 4 buttons (اعتماد السائقين i-check→approvals،
  الأسعار والعمولات i-tag→pricing، الشكاوى i-buoy→complaints، تقرير الإيرادات
  i-wallet→revenue).

### C. CSS — port the mockup stylesheet, scoped
- Add the mockup's CSS to `css/style.css` (appended section, clearly marked
  `/* ===== Stage 17: admin dashboard (owner mockup) ===== */`) with EVERY
  selector scoped under `.bqdash` and the CSS variables defined on `.bqdash`
  (light values verbatim from the mockup `:root`). Dark values verbatim,
  applied under BOTH `@media (prefers-color-scheme:dark)` (scoped
  `.bqdash`) and `.bqdash[data-theme="dark"]`.
- Class-name collisions with the app stylesheet (.top, .logo, .grid, .kpi,
  .chip, .user, .avatar…) are neutralised by the `.bqdash` ancestor scope in
  both directions. Rename mockup classes only if a collision survives scoping.
- Mockup rules that were global (body background, body::before safe-area
  strip, :focus-visible) are adapted to the scope: `.bqdash{background:var(--bg);…}`,
  focus rule `.bqdash :focus-visible{…}` (and white outline inside the header
  per the mockup), safe-area strip as `.bqdash::before` if needed.
- Minimal bridge so existing section bodies sit coherently in the shell:
  `.bqdash .card{background:var(--surface);color:var(--ink);border-color:var(--line)}`
  and, under dark scheme only, table/input/select/textarea border + background
  adjustments using the same variables. Keep the bridge small; do NOT restyle
  section internals beyond surface legibility.
- Fonts: extend the existing Google Fonts <link> in index.html to
  `IBM Plex Sans Arabic:wght@400;500;600;700` + `Space+Grotesk:wght@500;700`.
  `--font`/`--num` variables verbatim from the mockup.

### D. Icons scope
The SVG set replaces emojis in the admin CHROME (header, KPI cards, panels,
bottom bar, drawer) and the admin tab labels (the tabs array loses its emoji
prefixes; labels become plain Arabic text). Section bodies keep their current
internal rendering (the mockup specifies chrome only) — do not sweep emojis
inside the 16 section functions in this stage.

### E. Version + tests
- Footer version «الإصدار 49»; service-worker cache bump following the repo's
  existing pattern if one exists.
- New `tests/stage17-dashboard.test.js` pinning: the 19 sprite symbol ids;
  drawer groups/order and all 16 data-target → adminTab mappings; bottom bar
  composition (3 tabs + more); the 8 KPI expressions present in the dashboard
  renderer; attention-panel predicates + empty-state strings verbatim;
  CSS variable values (light + dark) present in style.css; fonts link;
  `A.setAdminTab` and the four auth actions unchanged (existing pins must
  still pass).
- Full suite must pass (`TZ=UTC node --test tests/*.js`). Any existing test
  that pins the OLD admin chrome (emoji tab labels, «لوحة تحكم BARQ» heading,
  .tabs strip) is updated deliberately and the change documented here —
  never silently.
- js/pricing.js untouched (byte-identical). No other view (passenger/driver)
  changes behaviour.

## Cutover (filled at build time)
- [x] Local suite green: 369/369 (TZ=UTC node --test tests/*.js, 2026-12-06)
- [ ] Fresh-clone suite green: ___/___ (parent to run at publish)
- [ ] Live «الإصدار 49» verified by direct fetch (parent, at publish)
- [ ] Repo commits: ___ (parent, at publish)

## Build notes (2026-12-06, local build)
- **Sprite count:** the contract text says 19 symbols; the owner's mockup
  in fact carries **20** (i-bolt, i-menu, i-close, i-logout, i-chart,
  i-ticket, i-bus, i-box, i-map, i-tag, i-receipt, i-cal, i-card,
  i-wallet, i-users, i-check, i-buoy, i-trend, i-spark, i-list). All 20
  were ported; the sprite string embedded in js/app.js is byte-identical
  to the mockup's sprite block (verified by decode-and-compare, pinned
  by test D1).
- **Tagline:** the shell's header tagline carries the live pinned brand
  tagline WITH its trailing period («من مكانك إلى وجهتك بسرعة وسهولة.» —
  tagline.test.js T2); the mockup's copy drops the period. One-character
  deliberate deviation, in favour of the owner's pinned brand text.
- **Deliberate existing-pin updates (never silent):**
  1. tests/v38-stage6-retire-blob.test.js R2 pinned the OLD admin chrome
     (`html().includes('لوحة تحكم BARQ')`). Re-pinned to the Stage 17
     shell: `class="bqdash"` present + «يحتاج إلى إجراء» renders.
  2. Version re-pins, the established per-stage pattern: «الإصدار 48» →
     «الإصدار 49» and `barq-v48` → `barq-v49` across all suites
     (34 assertions), incl. update-hardening U1 and v48 A10 (whose title
     was also corrected to "footer 49").
  No other existing test needed changes; the four auth actions' sha256
  pins (v48 A9) still pass untouched, and js/pricing.js is byte-identical
  (not modified).
- **Bridge resets inside the scoped CSS** (marked in the file): the
  app-global `header.top` padding/box-shadow and the app-global `button`
  padding are reset inside .bqdash, and `body.bq-admin-mode > main` goes
  full-width so the mockup's .wrap centring is the only frame. The
  mockup's `.empty` placeholder styles were NOT ported — point 5 forbids
  empty placeholder screens; every section renders its existing body.
