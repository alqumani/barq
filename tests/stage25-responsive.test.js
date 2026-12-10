/* Stage 25 (v62) — owner queue item 4: responsive design. The owner's
   complaint was that bookings looked tidy on a large screen but
   unformatted/inconsistent on his phone. Pins: every wide admin table
   sits in a .tbl-wrap scroll container (the v31 driver pattern,
   extended to admin); the narrow tables deliberately left unwrapped;
   the admin bookings table becomes labelled phone cards ≤640px
   (resp-cards + data-labels); the three breakpoints (phone ≤640px,
   narrow ≤480px, tablet 481–900px, laptop the default full layout);
   the <44px touch targets raised to 44px; the v61 button-visibility
   fix intact and ordered before the Stage 25 block; the yellow/black
   identity untouched; board/driver screens already card-based;
   Items 5/6/7 untouched BY THIS STAGE (points sentence, header
   logout, BARQ wordmark, board filters — Item 5 was later done by
   Stage 26/v63, and S25-9 now pins its new state); version 63
   (re-pinned by Stage 27). Presentation only — no pricing, logic
   or backend change. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const APP_JS = read('js/app.js');
const INDEX = read('index.html');
const CSS = read('css/style.css');
const SW = read('sw.js');
const CSS25 = CSS.slice(CSS.indexOf('v62 (Stage 25'));

/* Extract one top-level function body from app.js by name (same
   helper as stage24-part-b.test.js). */
function fnBody(name){
  let start = APP_JS.indexOf('function ' + name + '(');
  if (start !== -1) {
    const next = APP_JS.indexOf('\n  function ', start + 10);
    return APP_JS.slice(start, next === -1 ? undefined : next);
  }
  start = APP_JS.indexOf(name + '(');
  assert.ok(start !== -1, name + ' exists in app.js');
  const end = APP_JS.indexOf('\n    },', start);
  return APP_JS.slice(start, end === -1 ? undefined : end);
}

test('S25-1: every wide admin table sits in a .tbl-wrap scroll container', () => {
  // The bookings table carries resp-cards, so its opener is pinned separately.
  assert.ok(fnBody('bookingRows').includes('<div class="tbl-wrap"><table class="resp-cards"><tr><th>رقم</th><th>الراكب</th><th>المسار</th>'), 'bookingRows table is wrapped');
  // One wrapped table each (the literal opener pins the wrap).
  for (const [fn, head] of [
    ['adminApprovals', 'السائق</th><th>المركبة</th><th>الوثائق</th>'],
    ['adminTrips', 'رقم</th><th>السائق والمركبة</th><th>المسار</th>'],
    ['adminParcels', 'رقم</th><th>المرسل ← المستلم</th>'],
    ['parcelsByDriverCard', 'السائق</th><th>عدد الأمانات</th>'],
    ['adminCommissions', 'رقم</th><th>النوع</th><th>المرجع والمصدر</th>'],
    ['adminSubs', 'السائق</th><th>البداية</th><th>النهاية</th>'],
    ['adminDriverBoard', 'السائق</th><th>المركبة</th><th>حالة الاشتراك</th>'],
    ['repDrillTrips', 'المرجع</th><th>المسار</th><th>الموعد</th>'],
    ['repDrillCommissions', 'رقم</th><th>النوع</th><th>المرجع والمصدر</th>'],
    ['repDrillSubs', 'السائق</th><th>المبلغ</th><th>الطريقة</th>'],
    ['repDrillPassengers', 'الراكب</th><th>الهاتف</th><th>المسار</th>'],
    ['repDrillExpenses', 'التاريخ</th><th>الفئة</th><th>المبلغ</th>'],
    ['adminLiveStatus', 'السائق</th><th>الهاتف</th><th>المركبة</th>'],
    ['adminAccounting', 'السائق</th><th>رحلات مكتملة</th>'],
    ['adminDirectRequests', 'المرجع</th><th>الراكب</th><th>المسار</th>'],
    ['adminExpenses', 'التاريخ</th><th>الفئة</th><th>المبلغ</th>'],
  ]) assert.ok(fnBody(fn).includes('<div class="tbl-wrap"><table><tr><th>' + head), fn + ' table is wrapped');
  // Localities (8 cols) inside adminGeo is wrapped; the centres table is not (S25-2).
  assert.ok(fnBody('adminGeo').includes('<div class="tbl-wrap"><table><tr><th>المنطقة</th><th>المركز</th>'), 'adminGeo localities table is wrapped');
  // Two wrapped tables in adminUsers, four in adminRevenue.
  assert.ok((fnBody('adminUsers').match(/tbl-wrap/g) || []).length >= 2, 'adminUsers wraps both its tables');
  assert.ok((fnBody('adminRevenue').match(/tbl-wrap/g) || []).length >= 4, 'adminRevenue wraps all four detail tables');
  // Payments: ONE shared head feeds two tables, so the head itself is wrapped and both closes carry the div.
  const pay = fnBody('adminPayments');
  assert.ok(pay.includes(`const head = '<div class="tbl-wrap"><table>`), 'adminPayments shared head is wrapped');
  assert.ok((pay.match(/<\/table><\/div>/g) || []).length >= 2, 'adminPayments closes both tables inside the wrapper');
});

test('S25-2: the narrow tables are deliberately left unwrapped (they fit)', () => {
  // BRK detail (2-col key/value) + its parcels/complaints tables: no wrapper anywhere in the view.
  assert.ok(!fnBody('adminRefSearch').includes('tbl-wrap'), 'BRK search tables are narrow and stay unwrapped');
  // Complaints list (text wraps) and audit log (3 cols) stay unwrapped.
  assert.ok(!fnBody('adminComplaints').includes('tbl-wrap'), 'complaints table stays unwrapped');
  assert.ok(!fnBody('adminAudit').includes('tbl-wrap'), 'audit log stays unwrapped');
  // Centres (4 cols) and fare overrides (3 cols) keep their bare tables.
  assert.ok(fnBody('adminGeo').includes('<table><tr><th>الاسم</th><th>الإحداثيات'), 'centres table stays bare');
  assert.ok(fnBody('adminPricing').includes('<table><tr><th>المسار</th><th>الأجرة المتجاوزة'), 'fare-overrides table stays bare');
});

test('S25-3: admin bookings become labelled cards on phones (resp-cards)', () => {
  const rows = fnBody('bookingRows');
  assert.ok(rows.includes('<table class="resp-cards">'), 'the bookings table carries resp-cards');
  for (const label of ['رقم', 'الراكب', 'المسار', 'الموعد', 'مقاعد', 'السعر المثبت', 'السائق والمركبة', 'الركاب معه', 'الحالة', 'إجراءات'])
    assert.ok(rows.includes(`data-label="${label}"`), 'bookings cell labelled «' + label + '»');
  // The card layout itself: header row hidden, cells labelled from data-label, rows as cards.
  assert.ok(CSS25.includes('.bqdash table.resp-cards tr:first-child{display:none}'), 'card mode hides the header row');
  assert.ok(CSS25.includes('td::before{content:attr(data-label)'), 'card mode labels each cell from data-label');
  assert.ok(CSS25.includes('.bqdash table.resp-cards tr{display:block'), 'card mode turns each row into a card');
  assert.ok(CSS25.includes('border-radius:16px') && CSS25.includes('box-shadow:var(--shadow-sm)'), 'booking cards reuse the card radius/shadow');
  assert.ok(CSS25.includes('.bqdash .tbl-wrap>table.resp-cards{min-width:0}'), 'card mode lifts the 540px table min-width');
  assert.ok(CSS25.includes('td.row{display:flex;flex-direction:column'), 'card-mode actions stack full-width');
});

test('S25-4: the three breakpoints exist with the phone/tablet rules', () => {
  assert.ok(CSS.includes('@media (max-width:640px)'), 'phone breakpoint ≤640px');
  assert.ok(CSS.includes('@media (max-width:480px)'), 'narrow-phone breakpoint ≤480px');
  assert.ok(CSS.includes('@media (min-width:481px) and (max-width:900px)'), 'tablet band 481–900px');
  // Phone: roomier cards, denser table cells, smaller page titles, two-across quick actions.
  assert.ok(CSS25.includes('.bqdash .card{padding:14px}'), 'admin cards lose padding on phones');
  assert.ok(CSS25.includes('.bqdash th,.bqdash td{padding:8px 6px}'), 'admin table cells tighten on phones');
  assert.ok(CSS25.includes('.bqdash .pagehead h1{font-size:22px}'), 'admin page title shrinks on phones');
  assert.ok(CSS25.includes('.bqdash .quick button{flex:1 1 calc(50% - 4px)}'), 'quick actions go two-across on phones');
  // Narrow phone: KPI numbers and hero/board sizes step down.
  assert.ok(CSS25.includes('.bqdash .kpi .val{font-size:26px}'), 'KPI numbers shrink on narrow phones');
  assert.ok(CSS25.includes('.hero-greet{font-size:20px}'), 'hero greeting shrinks on narrow phones');
  assert.ok(CSS25.includes('.board-time{font-size:19px}'), 'board departure time shrinks on narrow phones');
  // Tablet: the intermediate layout — between phone and laptop.
  assert.ok(CSS25.includes('.bqdash .card{padding:18px}'), 'admin cards get tablet padding');
  assert.ok(CSS25.includes('.bqdash .pagehead h1{font-size:28px}'), 'admin page title is tablet-sized');
  assert.ok(CSS25.includes('.bqdash .quick button{flex:1 1 calc(33.333% - 6px)}'), 'quick actions go three-across on tablets');
});

test('S25-5: touch targets — every sub-44px control reaches 44px', () => {
  assert.ok(CSS.includes('.step-btn{width:44px;height:44px'), 'stepper buttons are 44px');
  assert.ok(CSS25.includes('.btn-sm{min-height:44px}'), 'small buttons reach 44px on phones');
  assert.ok(CSS25.includes('.bqdash .btn-sm{min-height:44px}'), 'admin small buttons reach 44px on phones');
  assert.ok(CSS25.includes('.fchip,.chat-chip{min-height:44px}'), 'filter/chat chips reach 44px on phones');
  assert.ok(CSS25.includes('.switch button{min-height:44px}'), 'segmented-switch buttons reach 44px on phones');
});

test('S25-6: no horizontal-overflow escape — every table has a scroll container, no stray wrapper class', () => {
  assert.ok(CSS.includes('.tbl-wrap{overflow-x:auto'), 'the scroll container still scrolls inside its card');
  assert.ok(CSS.includes('overflow-x:hidden;overflow-x:clip'), 'the body overflow-x guard is still there');
  assert.ok(!APP_JS.includes('twrap'), 'the stray .twrap class (no CSS) is gone');
  assert.ok(APP_JS.includes('<div class="tbl-wrap"><table><tr><th>الراكب</th><th>نقطة الصعود</th>'), 'the driver trip-passengers table is wrapped now');
  // The v31 driver tables are still wrapped (no regression from the re-wrap pass).
  for (const head of ['المسار</th><th>الراكب</th><th>الأجرة</th><th>الدفع</th>', 'المسار</th><th>الموعد</th><th>محجوز/متاح</th>'])
    assert.ok(APP_JS.includes('<div class="tbl-wrap"><table><tr><th>' + head), 'driver table still wrapped: ' + head);
  // Stage 31 (v68) re-pin: the driver REQUEST tables (the third head)
  // now carry class="req-cards" on the <table> itself, so they become
  // cards on phones — the scroll-container invariant this test guards
  // is unchanged (the .tbl-wrap div still wraps them); only the
  // literal lost its bare-<table> adjacency.
  assert.ok(APP_JS.includes('<div class="tbl-wrap"><table class="req-cards"><tr><th>المسار</th><th>الراكب</th><th>الاستلام الدقيق</th>'),
    'driver request tables still wrapped, now with the req-cards class (Stage 31)');
});

test('S25-7: the v61 button-visibility fix is intact and the identity is untouched', () => {
  assert.ok(CSS.includes('.bqdash .btn,.bqdash .btn-accent,.bqdash .btn-cyan{background:#F4C430;color:#111111'), 'admin buttons are still yellow-on-black, never black-on-black');
  assert.ok(CSS.indexOf('v62 (Stage 25') > CSS.indexOf('v61 (Stage 24 Part B) — admin action-button'), 'the Stage 25 block sits AFTER the v61 fix, so its phone rules win on size only');
  assert.ok(CSS.includes('--brand:#F4C430'), 'brand yellow #F4C430 unchanged');
  assert.ok(CSS.includes('--ink:#111111'), 'ink black #111111 unchanged');
});

test('S25-8: board and driver screens were already cards — phone rules only tune them', () => {
  const board = fnBody('boardCardHtml');
  assert.ok(board.includes('bk-card board-trip'), 'the published-trips board renders cards, not a table');
  assert.ok(!board.includes('<table'), 'no table on the board');
  assert.ok(CSS25.includes('.bk-card{padding:14px}'), 'booking cards tighten on narrow phones');
  assert.ok(CSS25.includes('.tile{padding:14px 12px}'), 'home tiles tighten on narrow phones');
});

test('S25-9: scope guard — Items 5/6/7 are untouched by this stage', () => {
  // Item 5: was «still there for Item 5 to delete» at v62 — Stage 26
  // (v63) has since DONE item 5, so the guard now pins the new state:
  // the points sentence and the header «خروج» are gone, the friendly
  // line stands in the points card, logout lives in the menu.
  assert.ok(!fnBody('pointsCardHtml').includes('عند التسجيل و+'), 'Stage 26 deleted the points sentence from the points card (item 5ب) — the terms clause stating the rule stays, by design');
  assert.ok(!APP_JS.includes('onclick="A.logout()">خروج</button>'), 'Stage 26 deleted the header «خروج» (item 5ج)');
  assert.ok(APP_JS.includes('كل رحلة تكملها تربح معنا نقطة'), 'Stage 26 added the friendly points line');
  // Item 6: Stage 27 (v64) has since DONE item 6, so the guard now pins
  // the new state: no English BARQ in either header, برق gold in Cairo
  // Black 900 with the white tagline underneath, no yellow box on the logo.
  const header = INDEX.slice(INDEX.indexOf('<header'), INDEX.indexOf('</header>'));
  assert.ok(!header.includes('BARQ'), 'Stage 27 removed the English BARQ wordmark from the global header (item 6a)');
  assert.ok(!APP_JS.includes('<b>BARQ</b>'), 'Stage 27 removed BARQ from the admin header too (item 6a)');
  assert.ok(INDEX.includes('<span style="color:#F4C430">برق</span>'), 'برق stays gold #F4C430 in the header');
  assert.ok(!CSS.includes('header.top .logo img{box-shadow'), 'Stage 27 removed the yellow ring around the header logo');
  // Item 7: Stage 28 (v65) has since DONE item 7, so the guard now pins
  // the new state: the four filters live in the .board-filters bar with
  // the reset inside it (full pins in stage28-filters.test.js). The
  // Stage 25 block itself — bounded here by the Stage 27 marker, since
  // CSS25 runs to the end of the file — still carries no filter rule.
  assert.ok(APP_JS.includes('board-filters'), 'the board filter bar exists (item 7)');
  assert.ok(APP_JS.includes('bf-reset'), 'Stage 28 moved the reset into the filter bar (item 7)');
  assert.ok(!CSS.slice(CSS.indexOf('v62 (Stage 25'), CSS.indexOf('Stage 27 (v64)')).includes('board-filters'), 'no Stage 25 rule touches the filters');
});

test('S25-10: version stamps — v68 everywhere, no v67 stamp left in the suite', () => {
  assert.ok(INDEX.includes('برق — الإصدار 78'), 'the footer reads v68');
  assert.ok(SW.includes("const CACHE = 'barq-v78'"), 'the service-worker cache is barq-v78');
  // The v66 stamps are built dynamically so this file itself carries
  // no literal v66 stamp.
  const oldFooter = 'الإصدار ' + '67', oldCache = 'barq-v' + '67';
  for (const file of fs.readdirSync(path.join(__dirname)).filter(f => f.endsWith('.test.js') && f !== 'stage25-responsive.test.js')) {
    const src = read('tests/' + file);
    assert.ok(!src.includes(oldFooter) && !src.includes(oldCache), file + ' carries no v67 stamp after the re-pin');
  }
});
