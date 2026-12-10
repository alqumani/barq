/* Stage 27 (v64) — owner queue item 6: header/logo + emoji diet.
   Pins: (a) the header is Arabic-only — no English BARQ in the global
   header (index.html) or the admin header (app.js); برق in Cairo Black
   900, gold #F4C430, with «وجهتك أقرب» in white directly underneath;
   no yellow box/ring around the header logo. (b) the passenger home
   has ONE simple clean icon per service (the tile-visual), with no
   duplicated emoji in the tile titles — same for the driver home
   tiles. (c) the emoji diet: decorative colour emoji are gone from
   screens, titles and buttons across the client; the kept ones are
   listed in TEST_RESULTS §69 (the six tile-visuals, the typographic
   symbols ★ ☆ ✓ ✔ ✖ ✕ ♥ → ← ↺ ↩ ☰ ▴ ▾, and the seat-map driver's
   seat, which now uses the app's own SVG car icon). The item-5
   welcome notification wording («أهلاً بك في برق 🎉 …») is untouched
   — it lives in backend/stage26 and is pinned here, not changed.
   Item 7 (board filters) is untouched by this stage. Version 64. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const APP_JS = read('js/app.js');
const INDEX = read('index.html');
const CSS = read('css/style.css');
const SW = read('sw.js');
const SQL_S1 = read('backend/stage26/sections/s1-welcome-notification.sql');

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
/* Colour pictographs (the emoji diet's target set) — everything in
   these ranges is a decorative emoji; the typographic symbols the
   diet keeps (★ ☆ ✓ ✔ ✖ ✕ ♥ ☰) and the route arrows (→ ← ↺ ↩ ▴ ▾)
   live outside them. */
const PICTO = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{2300}-\u{23FF}\u{25B6}]/u;
const KEEP_SYMBOLS = /[★☆✓✔✖✕♥☰]/g;

test('S27-1: the global header is Arabic-only — برق gold in Cairo Black 900, white tagline underneath, no yellow box', () => {
  const header = INDEX.slice(INDEX.indexOf('<header'), INDEX.indexOf('</header>'));
  assert.ok(!header.includes('BARQ'), 'no English BARQ text in the global header');
  assert.ok(!header.includes('BARQ <span'), 'the old BARQ wordmark is gone');
  assert.ok(INDEX.includes('<span style="color:#F4C430">برق</span>'), 'برق is golden yellow #F4C430');
  assert.ok(INDEX.includes('<small>وجهتك أقرب</small>'), 'the tagline «وجهتك أقرب» sits directly underneath');
  assert.ok(!header.includes('border-radius'), 'no rounded box around the header logo image');
  assert.ok(CSS.includes('.logo{font-size:22px;font-weight:900'), 'the wordmark is Cairo Black 900');
  assert.ok(CSS.includes('.logo small{display:block;font-size:11px;font-weight:600;color:#fff}'), 'the tagline is white');
  assert.ok(!CSS.includes('header.top .logo img{box-shadow'), 'the yellow ring around the header logo is gone');
  assert.ok(!CSS.includes('box-shadow:0 0 0 2px rgba(244,196,48,.55)'), 'no yellow ring rule survives anywhere');
});

test('S27-2: the admin header is Arabic-only too', () => {
  assert.ok(!APP_JS.includes('<b>BARQ</b>'), 'no BARQ in the admin header brand');
  assert.ok(APP_JS.includes('<span>برق</span><span class="tag">وجهتك أقرب</span>'), 'the admin brand keeps برق + the tagline');
});

test('S27-3: one simple clean icon per service — no duplicated emoji on the home tiles', () => {
  const tileLines = APP_JS.split('\n').filter(l => l.includes('<span class="tile-visual">'));
  assert.equal(tileLines.length, 6, 'six service tiles in total (4 passenger + 2 driver), one icon each');
  for (const ln of tileLines) {
    assert.equal((ln.match(/tile-visual/g) || []).length, 1, 'exactly one icon span per tile: ' + ln.trim().slice(0, 80));
    const m = ln.match(/<b>([^<]*)<\/b>/);
    assert.ok(m, 'the tile carries a plain title');
    assert.ok(!PICTO.test(m[1].replace(KEEP_SYMBOLS, '')), 'no pictograph in tile title: ' + m[1]);
  }
  const home = fnBody('homeView');
  assert.equal((home.match(/tile-visual/g) || []).length, 4, 'four passenger services, four tile icons');
  const titles = [...home.matchAll(/<b>([^<]*)<\/b>/g)].map(m => m[1]);
  assert.deepEqual(titles, ['أرسل أمانة', 'احجز بالمحادثة', 'اطلب سيارة', 'مساعد برق'], 'the passenger tile titles are plain text, no emoji');
  const driver = fnBody('driverHomeView');
  assert.equal((driver.match(/tile-visual/g) || []).length, 2, 'two driver home tiles, two icons');
  const dTitles = [...driver.matchAll(/tile-visual">[^<]*<\/span><b>([^<]*)<\/b>/g)].map(m => m[1]);
  assert.deepEqual(dTitles, ['احجز مقعداً', 'أرسل أمانة'], 'the driver tile titles are plain text');
});

test('S27-4: the emoji diet — no colour pictograph survives in the client outside the six tile icons', () => {
  const lines = APP_JS.split('\n');
  const bad = [];
  lines.forEach((ln, i) => {
    if (ln.includes('tile-visual')) return; // the service's ONE icon each (S27-3)
    const stripped = ln.replace(KEEP_SYMBOLS, '');
    if (PICTO.test(stripped)) bad.push((i + 1) + ': ' + ln.trim().slice(0, 100));
  });
  assert.deepEqual(bad, [], 'pictographs left in js/app.js outside tile-visual lines:\n' + bad.join('\n'));
  assert.ok(!/[\u{1F000}-\u{1FAFF}]/u.test(INDEX), 'no pictograph in index.html');
  assert.ok(!/[\u{1F000}-\u{1FAFF}]/u.test(CSS), 'no pictograph in css/style.css');
});

test('S27-5: the specific decorative-emoji removals — titles, buttons, notices, chat', () => {
  for (const gone of ['👋 مرحباً', '⭐ نقاطي', '🤖 مساعد برق', '🚨 طوارئ', '📍 نقطة الاستلام',
    '⚡ الآن', '🎫 حجوزاتي', '💬 احجز بالمحادثة', '📦 أرسل أمانة', '🗺 خريطة الرحلة',
    '🗺 تتبع الرحلة', '📷 مسح بالكاميرا', '🚗 اطلب سيارة', '📦 طلبات أمانات جديدة',
    '🔔 إشعاراتي', '🔔 قائمة الانتظار', '🚌 لوحة الرحلات', '🎫 تذكرة الرحلة',
    '📊 ملخص اليوم', '🧾 مستحقات برق', '⚙️ إعدادات عملي', '🔒 سياسة الخصوصية',
    '📜 الشروط والأحكام', '❓ الأسئلة الشائعة', '⛔ الاشتراك غير فعّال',
    '⚠️ اشتراكك ينتهي', '🎁 منح شهر مجاني', '🛡️ إعفاء', '🗑 حذف الحساب',
    '💰 معاينة السعر', '🔍 ابحث عن رحلات', '🚗 أرسل الطلب للسائقين',
    '📍 لم يشارك السائق موقعه بعد', '📡 تفعيل مشاركة موقعي', '🎉'])
    assert.ok(!APP_JS.includes(gone), 'gone from the client: ' + gone);
  // …and the plain words stand on their own, so nothing lost its meaning:
  for (const kept of ['مرحباً', 'نقاطي:', 'مساعد برق</h2>', 'طوارئ', 'نقطة الاستلام',
    'الآن (طلب فوري)', 'حجوزاتي', 'احجز بالمحادثة', 'أرسل أمانة', 'خريطة الرحلة',
    'تتبع الرحلة', 'مسح بالكاميرا', 'اطلب سيارة</h2>', 'طلبات أمانات جديدة',
    'إشعاراتي', 'قائمة الانتظار', 'لوحة الرحلات', 'تذكرة الرحلة', 'ملخص اليوم',
    'مستحقات برق', 'إعدادات عملي', 'سياسة الخصوصية', 'الشروط والأحكام',
    'الأسئلة الشائعة', 'الاشتراك غير فعّال', 'اشتراكك ينتهي', 'منح شهر مجاني',
    'معاينة السعر', 'ابحث عن رحلات', 'أرسل الطلب للسائقين', 'لم يشارك السائق موقعه بعد',
    'تفعيل مشاركة موقعي'])
    assert.ok(APP_JS.includes(kept), 'the plain wording still stands: ' + kept);
});

test('S27-6: the seat-map driver seat keeps its marker as an SVG icon, not an emoji', () => {
  const seat = fnBody('seatMapHtml');
  assert.ok(seat.includes("${ic('car')}"), 'the driver seat renders the app SVG car icon');
  assert.ok(!seat.includes('🚗'), 'no car emoji in the seat map');
  assert.ok(CSS.includes('.seat .ic{vertical-align:-5px}'), 'the Stage 27 seat-icon alignment rule exists');
  assert.ok(CSS.slice(CSS.indexOf('Stage 27 (v64) — owner queue item 6')).includes('.seat .ic'), 'the rule lives in the Stage 27 block');
});

test('S27-7: item 5 is untouched — the points line and the welcome notification wording stay exactly as shipped', () => {
  assert.ok(APP_JS.includes('كل رحلة تكملها تربح معنا نقطة'), 'the item-5 friendly points line stands');
  assert.ok(!fnBody('pointsCardHtml').includes('عند التسجيل و+'), 'the deleted points sentence stays deleted');
  assert.ok(SQL_S1.includes('أهلاً بك في برق 🎉 حصلت على ') && SQL_S1.includes(' نقاط ترحيبية هدية انضمامك'),
    'the welcome notification wording (with 🎉) is exactly as Stage 26 shipped it');
  assert.ok(!APP_JS.includes('🎉'), 'no 🎉 anywhere in the client — the only one lives in the server notification text');
});

test('S27-8: identity and structure untouched — yellow/black/off-white, black header, no logic change', () => {
  assert.ok(CSS.includes('--brand:#F4C430'), 'brand yellow #F4C430 unchanged');
  assert.ok(CSS.includes('--ink:#111111'), 'ink black #111111 unchanged');
  assert.ok(CSS.includes('--bg:#F5F5F5'), 'off-white #F5F5F5 unchanged');
  assert.ok(CSS.includes('header.top{background:var(--ink)'), 'the header stays black');
  assert.ok(CSS.includes('.hero{background:var(--ink)'), 'the hero stays black');
  assert.ok(fnBody('homeView').includes('bookingCardHtml(u)'), 'the home booking card still renders first');
  assert.ok(INDEX.includes("onclick=\"A.setTab('menu')\""), 'the header menu button still opens the menu');
  assert.ok(APP_JS.includes('تسجيل الخروج') && APP_JS.includes('A.logout()'), 'logout wiring untouched');
});

test('S27-9: version stamps — v68 everywhere, no v67 stamp left in the suite', () => {
  assert.ok(INDEX.includes('برق — الإصدار 82'), 'the footer reads v68');
  assert.ok(SW.includes("const CACHE = 'barq-v82'"), 'the service-worker cache is barq-v82');
  // The v66 stamps are built dynamically so this file itself carries
  // no literal v66 stamp.
  const oldFooter = 'الإصدار ' + '67', oldCache = 'barq-v' + '67';
  for (const file of fs.readdirSync(path.join(__dirname)).filter(f => f.endsWith('.test.js') && f !== 'stage27-item6.test.js')) {
    const src = read('tests/' + file);
    assert.ok(!src.includes(oldFooter) && !src.includes(oldCache), file + ' carries no v67 stamp after the re-pin');
  }
  assert.ok(!APP_JS.includes(oldCache) && !INDEX.includes(oldFooter) && !SW.includes(oldCache), 'the app files carry no v66 stamp');
});

test('S27-10: scope guard — Item 7 (board filters) was untouched by THIS stage; Stage 28 has since done it', () => {
  assert.ok(APP_JS.includes('board-filters'), 'the board filter bar exists (item 7)');
  // The Stage 27 block, bounded by the Stage 28 marker (the raw slice
  // runs to the end of the file and now includes the Stage 28 block).
  assert.ok(!CSS.slice(CSS.indexOf('Stage 27 (v64) — owner queue item 6'), CSS.indexOf('Stage 28 (v65)')).includes('board-filters'), 'no Stage 27 rule touches the filters');
  assert.ok(APP_JS.includes('bf-reset'), 'Stage 28 moved the reset into the filter bar (item 7)');
});
