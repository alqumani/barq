/* BARQ v49 (Stage 17) — admin dashboard redesign (owner mockup) tests.
   Client-only stage: the owner's dashboard design
   (design/dashboard-mockup.html) ported as a scoped shell around the
   EXISTING admin sections. Pins (backend/stage17/CONTRACT.md):
   D1) the mockup's SVG sprite — every symbol, paths verbatim, in app.js
   D2) drawer groups/order + all 22 data-target → adminTab mappings (18 at v49, +4 Part B sections at v61)
   D3) mobile bottom bar composition (3 tabs + المزيد)
   D4) the 8 KPI cards — mockup order, chip classes, REAL expressions
   D5) «يحتاج إلى إجراء» predicates + empty-state strings verbatim,
       shortcuts wiring, old «البيانات الأولية تجريبية» notice dropped
   D6) shell structure + presentation-only A.dashMenu + body admin-mode
       toggle + A.setAdminTab untouched + old chrome gone
   D7) scoped CSS: variables (light + dark, both dark hooks), breakpoints,
       admin-mode chrome hiding
   D8) fonts link + version stamps (footer 50 / cache barq-v82) */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'js', 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'css', 'style.css'), 'utf8');
const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');

const viewStart = app.indexOf('function adminView(u){');
const dashStart = app.indexOf('function adminDashboard(){');
const dashEnd = app.indexOf('function adminApprovals(){');
const VIEW = app.slice(viewStart, dashStart);
const DASH = app.slice(dashStart, dashEnd);
assert.ok(viewStart >= 0 && dashStart > viewStart && dashEnd > dashStart, 'admin functions present');

/* The mockup's 20 symbols, verbatim (the contract text says 19 — the
   owner's file in fact carries 20; all 20 are ported and pinned). */
const SYMBOLS = [
  "<symbol id=\"i-bolt\" viewBox=\"0 0 24 24\"><path d=\"M13 2 4 14h7l-1 8 9-12h-7z\"/></symbol>",
  "<symbol id=\"i-menu\" viewBox=\"0 0 24 24\"><path d=\"M4 7h16M4 12h16M4 17h16\"/></symbol>",
  "<symbol id=\"i-close\" viewBox=\"0 0 24 24\"><path d=\"m6 6 12 12M18 6 6 18\"/></symbol>",
  "<symbol id=\"i-logout\" viewBox=\"0 0 24 24\"><path d=\"M10 4H5v16h5M15 8l4 4-4 4M19 12H9\"/></symbol>",
  "<symbol id=\"i-chart\" viewBox=\"0 0 24 24\"><path d=\"M4 20v-9M10 20V4M16 20v-6M2 20h20\"/></symbol>",
  "<symbol id=\"i-ticket\" viewBox=\"0 0 24 24\"><rect x=\"3\" y=\"6\" width=\"18\" height=\"12\" rx=\"2\"/><path d=\"M9 6v12\"/></symbol>",
  "<symbol id=\"i-bus\" viewBox=\"0 0 24 24\"><rect x=\"4\" y=\"4\" width=\"16\" height=\"13\" rx=\"2\"/><path d=\"M4 11h16\"/><circle cx=\"8\" cy=\"19.5\" r=\"1\"/><circle cx=\"16\" cy=\"19.5\" r=\"1\"/></symbol>",
  "<symbol id=\"i-box\" viewBox=\"0 0 24 24\"><path d=\"m12 3 8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9\"/></symbol>",
  "<symbol id=\"i-map\" viewBox=\"0 0 24 24\"><path d=\"m9 4-6 2v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14\"/></symbol>",
  "<symbol id=\"i-tag\" viewBox=\"0 0 24 24\"><path d=\"M5 19 19 5\"/><circle cx=\"7\" cy=\"7\" r=\"2\"/><circle cx=\"17\" cy=\"17\" r=\"2\"/></symbol>",
  "<symbol id=\"i-receipt\" viewBox=\"0 0 24 24\"><path d=\"M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6\"/></symbol>",
  "<symbol id=\"i-cal\" viewBox=\"0 0 24 24\"><rect x=\"3\" y=\"5\" width=\"18\" height=\"16\" rx=\"2\"/><path d=\"M3 10h18M8 3v4M16 3v4\"/></symbol>",
  "<symbol id=\"i-card\" viewBox=\"0 0 24 24\"><rect x=\"2\" y=\"5\" width=\"20\" height=\"14\" rx=\"2\"/><path d=\"M2 10h20M6 15h4\"/></symbol>",
  "<symbol id=\"i-wallet\" viewBox=\"0 0 24 24\"><rect x=\"3\" y=\"6\" width=\"18\" height=\"13\" rx=\"2\"/><path d=\"M3 10h18\"/><circle cx=\"16\" cy=\"14.5\" r=\"1\"/></symbol>",
  "<symbol id=\"i-users\" viewBox=\"0 0 24 24\"><circle cx=\"9\" cy=\"8\" r=\"3.2\"/><path d=\"M3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5M16 5.2a3 3 0 0 1 0 5.6M18 14.8c1.8.7 3 2.4 3 5.2\"/></symbol>",
  "<symbol id=\"i-check\" viewBox=\"0 0 24 24\"><circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"m8 12.5 2.7 2.7L16 9.5\"/></symbol>",
  "<symbol id=\"i-buoy\" viewBox=\"0 0 24 24\"><circle cx=\"12\" cy=\"12\" r=\"9\"/><circle cx=\"12\" cy=\"12\" r=\"3.5\"/><path d=\"m5.6 5.6 3.9 3.9M14.5 14.5l3.9 3.9M18.4 5.6l-3.9 3.9M9.5 14.5l-3.9 3.9\"/></symbol>",
  "<symbol id=\"i-trend\" viewBox=\"0 0 24 24\"><path d=\"m3 17 6-6 4 4 8-8M15 7h6v6\"/></symbol>",
  "<symbol id=\"i-spark\" viewBox=\"0 0 24 24\"><path d=\"m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z\"/></symbol>",
  "<symbol id=\"i-list\" viewBox=\"0 0 24 24\"><path d=\"M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01\"/></symbol>"
];

test('D1: the sprite carries every mockup symbol, paths verbatim, in order', () => {
  assert.equal(SYMBOLS.length, 20, 'the mockup sprite has 20 symbols');
  /* BQ_SPRITE is embedded as a JSON string literal — decode it, then the
     symbols must appear byte-for-byte, in the mockup's order. */
  const m = app.match(/const BQ_SPRITE = ("(?:[^"\\]|\\.)*");/);
  assert.ok(m, 'sprite is a single embedded constant');
  const sprite = JSON.parse(m[1]);
  let last = -1;
  for (const sym of SYMBOLS) {
    const i = sprite.indexOf(sym);
    assert.ok(i > last, `symbol present, in mockup order: ${sym.slice(0, 40)}…`);
    last = i;
  }
  assert.ok(VIEW.includes('${BQ_SPRITE}'), 'the shell renders the sprite first');
});

test('D2: drawer groups, order and all 22 data-target → adminTab mappings (18 at v49; +direct/livestatus/accounting/expenses at v61)', () => {
  const s = app.indexOf('const ADMIN_GROUPS = ');
  const e = app.indexOf('];', s);
  assert.ok(s >= 0 && e > s, 'ADMIN_GROUPS present');
  const groups = Function(`return (${app.slice(s + 'const ADMIN_GROUPS = '.length, e + 1)});`)();
  assert.deepEqual(groups.map(g => g[0]), ['التحليل', 'العمليات', 'المالية', 'الإدارة'], 'group order');
  assert.deepEqual(groups.map(g => g[1].map(x => x[0])),
    [['dashboard', 'reports', 'ai', 'audit'],
     ['bookings', 'direct', 'trips', 'livestatus', 'parcels', 'refsearch', 'geo'],
     ['pricing', 'commissions', 'subscriptions', 'payments', 'revenue', 'accounting', 'expenses'],
     ['users', 'drivers', 'approvals', 'complaints']],
    'all 22 sections map to the EXISTING adminTab ids, in mockup order (v61 adds the Part B sections)');
  assert.deepEqual(groups.map(g => g[1].map(x => x[2])),
    [['i-chart', 'i-trend', 'i-spark', 'i-list'],
     ['i-ticket', 'i-bolt', 'i-bus', 'i-users', 'i-box', 'i-search', 'i-map'],
     ['i-tag', 'i-receipt', 'i-cal', 'i-card', 'i-wallet', 'i-wallet', 'i-receipt'],
     ['i-users', 'i-users', 'i-check', 'i-buoy']],
    'each drawer item carries the mockup icon for its section');
  for (const g of groups) for (const x of g[1])
    assert.ok(VIEW.includes(`data-target="${x[0]}"`) || VIEW.includes('data-target="${x[0]}"'),
      `drawer renders a data-target for ${x[0]}`);
  assert.ok(VIEW.includes('onclick="A.setAdminTab(\'${x[0]}\')"') || VIEW.includes("A.setAdminTab('${x[0]}')"),
    'drawer navigation goes through A.setAdminTab');
});

test('D3: bottom bar = المؤشرات / الحجوزات / الرحلات + المزيد (drawer)', () => {
  const nav = VIEW.slice(VIEW.indexOf('<nav class="bnav"'), VIEW.indexOf('</nav>'));
  const targets = [...nav.matchAll(/data-target="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(targets, ['dashboard', 'bookings', 'trips'], 'three tab buttons, mockup order');
  assert.ok(nav.includes('المزيد') && nav.includes('A.dashMenu(true)'), 'المزيد opens the drawer');
  assert.equal((nav.match(/data-act="setAdminTab"/g) || []).length, 3, 'exactly three tab navigations');
});

test('D4: KPI cards — mockup order, chip classes, the SAME expressions as the old dashboard', () => {
  const calls = [...DASH.matchAll(/kpi\('(i-[a-z]+)', '([a-z]*)',/g)].map(m => [m[1], m[2]]);
  assert.deepEqual(calls, [['i-ticket', ''], ['i-box', ''], ['i-check', ''], ['i-bus', ''],
    ['i-card', 'money'], ['i-wallet', 'money'], ['i-buoy', 'alert'], ['i-map', '']],
    '8 cards in mockup order; money chips on the two money cards, alert chip on complaints');
  for (const expr of [
    'state.bookings.length', "state.bookings.filter(b=>b.status==='completed')",
    'state.parcels.length', "state.parcels.filter(p=>p.status==='delivered')",
    "drivers.filter(d=>d.driver.verification==='approved')", 'drivers.length',
    "state.trips.filter(t=>t.status==='open')",
    "state.payments.filter(p=>!(p.status||'').startsWith('pending'))", 'rev.toFixed(2)',
    'state.commissions.reduce', 'comm.toFixed(2)',
    "state.complaints.filter(c=>c.status==='open')",
    'state.zones.filter(z=>z.active).length',
  ]) assert.ok(DASH.includes(expr), `KPI expression present: ${expr}`);
  for (const lbl of ['الحجوزات', 'الأمانات', 'السائقون', 'رحلات مفتوحة', 'قيمة المدفوعات', 'عمولات المنصة', 'شكاوى مفتوحة', 'مناطق نشطة'])
    assert.ok(DASH.includes(`'${lbl}'`) || DASH.includes(lbl), `KPI label: ${lbl}`);
  for (const sub of ['مكتملة', 'مسلّمة', 'معتمدون / متقدمون', 'قيد التشغيل الآن', 'المسجلة حتى الآن', 'المستحقة', 'بانتظار المعالجة', 'مفعّلة للحجز'])
    assert.ok(DASH.includes(sub), `KPI sub-line: ${sub}`);
  assert.ok(DASH.includes('<small>د.أ</small>'), 'money values carry the د.أ unit');
});

test('D5: attention panel — live predicates, verbatim empty state, wired rows + shortcuts', () => {
  assert.ok(DASH.includes("drivers.filter(d=>d.driver.verification==='pending')"), 'pending approvals predicate');
  assert.ok(DASH.includes('pendingApprovals === 0 && openComplaints === 0'), 'empty state only when both are zero');
  assert.ok(DASH.includes('<strong>لا يوجد شيء معلّق الآن</strong>'), 'empty-state headline verbatim');
  assert.ok(DASH.includes('<p>طلبات اعتماد السائقين والشكاوى المفتوحة تظهر هنا فور وصولها.</p>'), 'empty-state line verbatim');
  assert.ok(DASH.includes('data-act="setAdminTab" data-arg="approvals"') && DASH.includes('طلبات اعتماد سائقين بانتظار المراجعة: ${pendingApprovals}'),
    'pending-approvals row navigates to approvals');
  assert.ok(DASH.includes('data-act="setAdminTab" data-arg="complaints"') && DASH.includes('شكاوى مفتوحة بانتظار المعالجة: ${openComplaints}'),
    'open-complaints row navigates to complaints');
  assert.ok(DASH.includes('<h2>يحتاج إلى إجراء</h2>') && DASH.includes('<h2>اختصارات</h2>'), 'both panels present');
  for (const [tab, lbl] of [['approvals', 'اعتماد السائقين'], ['pricing', 'الأسعار والعمولات'], ['complaints', 'الشكاوى'], ['revenue', 'تقرير الإيرادات']])
    assert.ok(DASH.includes(`data-target="${tab}"`) && DASH.includes(lbl), `shortcut wired: ${tab}`);
  assert.ok(!DASH.includes('البيانات الأولية تجريبية'), 'the old trial-data notice is dropped (contract B)');
});

test('D6: shell structure, presentation-only drawer action, untouched navigation', () => {
  assert.ok(VIEW.includes('<div class="bqdash" id="bqdash">'), 'shell wrapper');
  assert.ok(VIEW.includes('onclick="A.dashMenu(true)"'), 'menu buttons open the drawer');
  assert.ok(VIEW.includes('id="bqdrawer"') && VIEW.includes('aria-hidden="true"'), 'drawer starts hidden');
  assert.ok(VIEW.includes('<div class="scrim" onclick="A.dashMenu(false)"></div>'), 'scrim click closes');
  assert.ok(VIEW.includes('${esc(u.name)}'), 'header shows the real user name');
  assert.ok(VIEW.includes('<div class="pagehead"><h1>${title}</h1>'), 'page head carries the section title');
  assert.ok(VIEW.includes("toLocaleDateString('ar-JO-u-nu-latn',{timeZone:'Asia/Amman',weekday:'long',day:'numeric',month:'long',year:'numeric'})"),
    'page head date uses the contract format (Stage 26: pinned to Asia/Amman, locale unchanged)');
  assert.ok(VIEW.includes('data-act="logout"') && VIEW.includes('تسجيل الخروج'), 'drawer footer uses the EXISTING logout action');
  assert.ok(VIEW.includes('aria-current="page"'), 'active section is marked aria-current');
  assert.ok(!VIEW.includes('class="tabs"'), 'the old .tabs strip is gone');
  assert.ok(!app.includes('لوحة تحكم BARQ'), 'the old dashboard heading is gone everywhere');
  /* the old tabs array's [id, emoji-label] pairs are gone (the bare emoji
     strings legitimately survive elsewhere in the passenger/driver UI) */
  for (const pair of ["['dashboard','📊 المؤشرات']", "['approvals','✅ اعتماد السائقين']", "['users','👥 المستخدمون']",
    "['bookings','🎫 الحجوزات']", "['trips','🚌 الرحلات']", "['parcels','📦 الأمانات']", "['geo','🗺️ المناطق']",
    "['pricing','💰 الأسعار والعمولات']", "['commissions','🧾 سجل العمولات']", "['subscriptions','📅 الاشتراكات']",
    "['payments','💳 المدفوعات']", "['complaints','🛟 الشكاوى']", "['reports','📈 التقارير']",
    "['revenue','💰 تقرير الرحلات والإيرادات']", "['ai','🤖 تحليلات ذكية']", "['audit','📜 سجل العمليات']"])
    assert.ok(!app.includes(pair), `old emoji tab entry removed: ${pair}`);
  assert.ok(app.includes('dashMenu(open){'), 'A.dashMenu exists');
  assert.ok(app.includes("classList.toggle('menu-open', !!open)"), 'dashMenu toggles the mockup class on the live DOM');
  assert.ok(app.includes("classList.toggle('bq-admin-mode'"), 'render toggles the admin-mode body class');
  assert.ok(app.includes('setAdminTab(t){ ui.adminTab=t; render(); }'), 'A.setAdminTab byte-unchanged');
});

test('D7: scoped CSS — mockup variables (light + dark), breakpoints, chrome hiding', () => {
  const s17 = css.slice(css.indexOf('/* ===== Stage 17: admin dashboard (owner mockup) ====='));
  assert.ok(s17.length > 1000, 'Stage 17 CSS section present');
  // v52 (Stage 20): the owner ordered the shell's colours unified with the
  // approved identity — the variable VALUES below are the identity mapping;
  // the mockup's structure and the remaining pins are unchanged.
  for (const v of ['--bg:#F5F5F5', '--surface:#ffffff', '--ink:#111111', '--muted:#5F5F5F', '--line:#E3E3E3',
    '--dash-ink:#111111', '--brand-soft:#FBF3D3', '--head:#111111', '--good:#0e8a5d', '--warn:#a85f00',
    '--font:"IBM Plex Sans Arabic","Segoe UI",Tahoma,sans-serif',
    '--num:"Space Grotesk","IBM Plex Sans Arabic",sans-serif'])
    assert.ok(s17.includes(v), `light variable verbatim: ${v}`);
  for (const v of ['--bg:#111111', '--surface:#1C1C1C', '--ink:#F5F5F5', '--brand:#F4C430', '--head:#000000'])
    assert.ok(s17.includes(v), `dark variable verbatim: ${v}`);
  assert.ok(s17.includes('@media (prefers-color-scheme:dark)') && s17.includes('.bqdash:not([data-theme="light"])'),
    'dark values under the OS scheme hook');
  assert.ok(s17.includes('.bqdash[data-theme="dark"]'), 'dark values under the explicit theme hook');
  assert.ok(s17.includes('body.bq-admin-mode > header.top, body.bq-admin-mode > footer{display:none}'),
    'global header/footer hidden in admin mode');
  assert.ok(s17.includes('.bqdash .grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))'), 'KPI grid: 2 cols on mobile');
  assert.ok(s17.includes('@media (min-width:640px)') && s17.includes('repeat(4,minmax(0,1fr))'), 'KPI grid: 4 cols ≥640px');
  assert.ok(s17.includes('@media (min-width:960px)') && s17.includes('.bqdash .bnav{display:none}'), 'bottom bar hidden ≥960px');
  assert.ok(s17.includes('.bqdash :focus-visible{outline:3px solid var(--dash-ink)'), 'visible focus state (owner point 6)');
  assert.ok(s17.includes('.bqdash.menu-open .drawer{transform:none}'), 'drawer opens via the menu-open class');
  assert.ok(!/(^|\n)(header\.top|\.top|\.grid|\.kpi|\.chip|button)\s*\{/.test(s17),
    'no unscoped mockup selector leaks into the app stylesheet');
});

test('D8: fonts link extended; version stamps at 49', () => {
  assert.ok(index.includes('IBM+Plex+Sans+Arabic:wght@400;500;600;700'), 'Plex Arabic 400/500/600/700');
  assert.ok(index.includes('family=Space+Grotesk:wght@500;700'), 'Space Grotesk for numerals');
  assert.ok(index.includes('برق — الإصدار 82'), 'footer stamp «الإصدار 82»');
  assert.ok(sw.includes("const CACHE = 'barq-v82'"), 'service worker cache barq-v82');
});
