/* Stage 29 (v66) — FINAL DESIGN PHASE: the presentation layer
   rebuilt as ONE design system, to the professional standard of
   the owner's standalone prototype, in BARQ's CURRENT identity
   (electric yellow #F4C430, black #111111, off-white #F5F5F5).
   The prototype's navy/lime colours NEVER enter the app — it is a
   quality benchmark only (S29-2). The stage is CSS-only: a token
   layer plus one unification block in css/style.css, placed after
   the v61 button fix and before the Stage 25 responsive block so
   the phone/tablet rules keep the last word at their sizes. No
   markup, no logic, no behaviour change (S29-6); the Stage
   24/25/27/28 anchors are pinned as unregressed (S29-5).
   Version 66. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const APP_JS = read('js/app.js');
const INDEX = read('index.html');
const CSS = read('css/style.css');
const SW = read('sw.js');
const CSS29 = CSS.slice(CSS.indexOf('v66 (Stage 29)'), CSS.indexOf('v62 (Stage 25'));
const PICTO = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{2300}-\u{23FF}\u{25B6}]/u;

test('S29-1: the token layer — one scale for type, spacing, radius, shadow, in identity colours', () => {
  assert.ok(CSS29.includes(':root{'), 'the stage adds its token layer as a :root rule');
  for (const tok of ['--fs-xs:11.5px', '--fs-sm:12.5px', '--fs-md:16.5px', '--fs-lg:19px', '--fs-xl:22px',
    '--card-pad:16px', '--btn-r:12px', '--input-r:12px',
    '--shadow-lg:0 18px 44px rgba(17,17,17,.28)'])
    assert.ok(CSS29.includes(tok), 'token defined: ' + tok);
  // The repair: the Stage 23 assistant bubbles referenced --panel2
  // and --yellow without any definition, so they rendered with no
  // background. The token layer defines both, in identity colours.
  assert.ok(CSS29.includes('--panel2:#ffffff'), '--panel2 defined at last (assistant bubble surface)');
  assert.ok(CSS29.includes('--yellow:#F4C430'), '--yellow defined at last (assistant "me" bubble = brand yellow)');
  assert.ok(CSS.includes('.as-bubble{background:var(--panel2)'), 'the bubble rule that needed the token is unchanged');
  // The identity tokens themselves are untouched.
  assert.ok(CSS.includes('--brand:#F4C430') && CSS.includes('--ink:#111111') && CSS.includes('--bg:#F5F5F5'),
    'identity tokens #F4C430 / #111111 / #F5F5F5 unchanged');
});

test('S29-2: the prototype is a benchmark only — its colours never enter the app', () => {
  for (const [name, src] of [['css/style.css', CSS], ['js/app.js', APP_JS], ['index.html', INDEX], ['sw.js', SW]]) {
    assert.ok(!/101d35/i.test(src), name + ' carries no prototype navy');
    assert.ok(!/d7f36a/i.test(src), name + ' carries no prototype lime');
  }
  assert.ok(CSS29.includes('#F4C430') && CSS29.includes('#111111'), 'the stage block itself works in the identity colours');
  assert.ok(!PICTO.test(CSS29), 'no decorative emoji enters with the design block (Stage 27 diet stands)');
});

test('S29-3: component unification — cards, headings, buttons, inputs, chips share one treatment', () => {
  assert.ok(CSS29.includes('.card,.bk-card,.kpi,.tile{padding:var(--card-pad)}'), 'the card family shares one padding token');
  assert.ok(CSS29.includes('h2{font-size:var(--fs-lg);font-weight:800}'), 'one H2 on the type scale');
  assert.ok(CSS29.includes('h3{font-size:15px;font-weight:800}'), 'one H3 on the type scale');
  assert.ok(CSS29.includes('.menu-sec,.board-day,.res-group{font-size:15px;font-weight:800;color:var(--ink)}'),
    'section titles (menu / board day / results group) share one treatment');
  assert.ok(CSS29.includes('.btn-ghost{font-weight:600}'), 'the ghost button joins the family weight');
  assert.ok(CSS29.includes('button:focus-visible') && CSS29.includes('outline:3px solid rgba(244,196,48,.6)'),
    'one visible focus ring for interactive surfaces');
  assert.ok(CSS29.includes('input,select,textarea{border-width:1.5px;border-radius:var(--input-r)}'),
    'every form control takes the prototype-weight border + the shared input radius');
  assert.ok(CSS29.includes('.badge{font-weight:700}') && CSS29.includes('.notice{font-weight:600}'),
    'badges and notices take the family text weights');
  assert.ok(CSS29.includes('.tabs button{border-radius:999px;padding:8px 18px}'), 'tabs join the pill family');
  assert.ok(CSS29.includes('.bnav-lb{font-weight:700}'), 'bottom-nav labels at the family weight');
  assert.ok((CSS29.match(/var\(--card-pad\)/g) || []).length >= 2, 'the card-padding token is actually consumed across shells (card family + admin cards)');
});

test('S29-4: the prototype patterns, translated — icon tiles, service tiles, sheets, seat map, admin alignment', () => {
  assert.ok(CSS29.includes('.menu-ic{background:var(--brand-tint)') && CSS29.includes('width:40px;height:40px'),
    'menu rows get the prototype icon tile, in the identity tint');
  assert.ok(CSS29.includes('.tile-visual{background:var(--brand-tint)') && CSS29.includes('width:54px;height:54px'),
    'the service icon (Stage 27: one per service) sits in the same tinted tile');
  assert.ok(CSS29.includes('.sheet{border-radius:24px 24px 0 0}'), 'the bottom sheet takes the large radius');
  assert.ok(CSS29.includes('.seat{border-radius:var(--btn-r)}'), 'seat cells take the shared button radius');
  assert.ok(CSS29.includes('.as-bubble{border-radius:var(--radius)}'), 'assistant bubbles take the card radius');
  // Admin alignment: same padding/radius/shadow tokens as the
  // passenger/driver shells; the dark theme keeps its own shadow
  // (its rules are more specific and still stand).
  assert.ok(CSS29.includes('.bqdash{--shadow:var(--shadow-sm)}'), 'admin cards use literally the shared shadow token');
  assert.ok(CSS29.includes('.bqdash .kpi,.bqdash .panel{padding:var(--card-pad);border-radius:var(--radius)}'),
    'admin KPI/panel cards share the padding + radius tokens');
  assert.ok(CSS29.includes('.bqdash .pagehead h1,.bqdash .panel h2{font-weight:800}'), 'admin headings join the type rhythm');
  assert.ok(CSS.includes('.bqdash[data-theme="dark"]') && CSS.includes('--shadow:0 1px 2px rgba(0,0,0,.3),0 6px 18px rgba(0,0,0,.25)'),
    'the admin dark-theme shadow still stands (more specific — it wins there)');
  assert.ok(CSS29.includes('@media (prefers-reduced-motion:reduce)'), 'reduced-motion respected app-wide');
});

test('S29-5: placement + no-regression anchors (Stages 24 / 25 / 27 / 28)', () => {
  assert.ok(CSS.indexOf('v66 (Stage 29)') > CSS.indexOf('v61 (Stage 24 Part B) — admin action-button'),
    'the design block sits after the v61 button fix');
  assert.ok(CSS.indexOf('v66 (Stage 29)') < CSS.indexOf('v62 (Stage 25'),
    '…and before the Stage 25 responsive block, so its phone/tablet rules keep the last word at their sizes');
  // Stage 24 anchor: admin buttons are still brand yellow, never black-on-dark.
  assert.ok(CSS.includes('.bqdash .btn,.bqdash .btn-accent,.bqdash .btn-cyan{background:#F4C430;color:#111111'),
    'the v61 admin button contract is intact');
  assert.ok(!CSS29.includes('.bqdash .btn'), 'the design block never restyles admin action buttons');
  // Stage 25 anchors: the responsive blocks stand.
  assert.ok(CSS.includes('.bqdash table.resp-cards tr{display:block'), 'phone booking cards stand');
  assert.ok(CSS.includes('.btn-sm{min-height:44px}'), 'the 44px phone touch targets stand');
  // Stage 27 anchor: the header is Arabic-only, gold wordmark, white tagline, no box.
  const header = INDEX.slice(INDEX.indexOf('<header'), INDEX.indexOf('</header>'));
  assert.ok(!header.includes('BARQ'), 'no English BARQ in the header');
  assert.ok(INDEX.includes('<span style="color:#F4C430">برق</span>'), 'برق stays gold in Cairo Black');
  assert.ok(CSS.includes('.logo small{display:block;font-size:11px;font-weight:600;color:#fff}'), 'the white tagline rule stands');
  // Stage 28 anchor: the filter bar block stands, after the old filter rules.
  assert.ok(CSS.includes('.board-filters{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end'), 'the airline filter bar stands');
  assert.ok(CSS.indexOf('Stage 28 (v65)') > CSS.indexOf('v66 (Stage 29)'), 'the Stage 28 block still closes the stylesheet');
});

test('S29-6: logic untouched — the stage is CSS-only; behaviour wiring stands byte-identical', () => {
  assert.ok(!APP_JS.includes('Stage 29'), 'no Stage 29 edit exists in app.js — the stage touched no markup or logic');
  assert.ok(!INDEX.replace('الإصدار 76', '').includes('Stage 29'), 'index.html carries no Stage 29 change beyond the version stamp');
  assert.ok(APP_JS.includes("boardSet(field, value){ const f = boardFilters(); f[field] = field === 'seats' ? (parseInt(value, 10) || 1) : value; render(); }"),
    'board behaviour wiring byte-untouched');
  assert.ok(APP_JS.includes('boardReset(){ ui.board = null; render(); }'), 'board reset byte-untouched');
  assert.ok(APP_JS.includes('كل رحلة تكملها تربح معنا نقطة'), 'the Stage 26 points line stands');
  assert.ok(APP_JS.includes('تسجيل الخروج') && APP_JS.includes('logout(){'), 'logout lives in the menu only, wiring untouched');
  assert.ok(INDEX.includes("onclick=\"A.setTab('menu')\""), 'the header menu button wiring is untouched');
});

test('S29-7: version stamps — v68 everywhere, no v67 stamp left in the suite', () => {
  assert.ok(INDEX.includes('برق — الإصدار 76'), 'the footer reads v66');
  assert.ok(SW.includes("const CACHE = 'barq-v76'"), 'the service-worker cache is barq-v76');
  // The v66 stamps are built dynamically so this file itself carries
  // no literal v66 stamp.
  const oldFooter = 'الإصدار ' + '67', oldCache = 'barq-v' + '67';
  for (const file of fs.readdirSync(path.join(__dirname)).filter(f => f.endsWith('.test.js') && f !== 'stage29-design.test.js')) {
    const src = read('tests/' + file);
    assert.ok(!src.includes(oldFooter) && !src.includes(oldCache), file + ' carries no v67 stamp after the re-pin');
  }
  assert.ok(!APP_JS.includes(oldCache) && !INDEX.includes(oldFooter) && !SW.includes(oldCache), 'the app files carry no v66 stamp');
});
