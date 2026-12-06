/* BARQ brand-tagline tests. HISTORY: v14 (2026-12-04) set the tagline
   «من مكانك إلى وجهتك بسرعة وسهولة.» — SUPERSEDED at v51 (Stage 19,
   2026-12-06) by the owner's Brand Identity Guidelines document, §2:
   the approved slogan (الشعار اللفظي المعتمد) is «وجهتك أقرب», and the
   document is the governing reference wherever it differs from older
   material. The long sentence is retired everywhere.
   Pins:
   T1) the login card carries NO brand hero and NO tagline copy (the
       v48 de-duplication invariant stands; the tagline lives in the
       app header and on the splash, not inside the login card)
   T2) the app header in index.html carries «وجهتك أقرب» as its subtitle
   T3) both retired sentences (with and without the comma) appear
       nowhere in js/app.js or index.html
   T4) the login card title stays exactly «تسجيل الدخول»
   T5) the splash carries the symbol + «وجهتك أقرب» (guidelines §7) */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(root, 'js', 'app.js'), 'utf8');

const TAGLINE = 'وجهتك أقرب';
const OLD_TAGLINE = 'من مكانك إلى وجهتك بسرعة وسهولة.';
const OLD_TAGLINE_COMMA = 'من مكانك إلى وجهتك، بسرعة وسهولة.';

test('T1: login card carries NO brand hero and NO tagline copy (v48 de-duplication)', () => {
  const lvStart = app.indexOf('function loginView()');
  assert.ok(lvStart >= 0, 'loginView present');
  const lv = app.slice(lvStart, lvStart + 6000);
  assert.ok(!lv.includes('brand-hero'), 'in-card brand hero removed from loginView (owner UX review point 2)');
  assert.ok(!lv.includes(TAGLINE), 'tagline not duplicated inside the login card — it lives in the header (T2)');
  assert.ok(!app.includes('brand-hero'), 'brand hero markup gone from app.js entirely');
});

test('T2: app header subtitle is the approved tagline «وجهتك أقرب»', () => {
  assert.ok(index.includes(`<small>${TAGLINE}</small>`), 'header <small> next to the logo is the approved tagline');
});

test('T4: login card title is exactly «تسجيل الدخول» — nothing after it', () => {
  assert.ok(app.includes('<h2>تسجيل الدخول</h2>'), 'plain login title present');
  assert.ok(!app.includes('تسجيل الدخول —'), 'no «تسجيل الدخول — BARQ برق» variant anywhere');
  assert.ok(!app.includes('تسجيل الدخول ⚡'), 'no lightning-emoji login title');
});

test('T3: the retired long tagline (both forms) is gone everywhere', () => {
  assert.ok(!app.includes(OLD_TAGLINE), 'retired tagline removed from app.js');
  assert.ok(!index.includes(OLD_TAGLINE), 'retired tagline absent from index.html');
  assert.ok(!app.includes(OLD_TAGLINE_COMMA), 'retired comma tagline removed from app.js');
  assert.ok(!index.includes(OLD_TAGLINE_COMMA), 'retired comma tagline absent from index.html');
  assert.ok(!index.includes('<small>نقل الركاب والأمانات بين المحافظات — الأردن</small>'),
    'old header subtitle replaced');
});

test('T5: splash carries the identity symbol and the approved tagline', () => {
  assert.ok(app.includes('id="splash"'), 'splash overlay present');
  const sp0 = app.indexOf('id="splash"');
  const sp = app.slice(sp0, sp0 + 700);
  assert.ok(sp.includes('logo-original.png'), 'splash shows the identity symbol tile');
  assert.ok(sp.includes(TAGLINE), 'splash carries «وجهتك أقرب»');
  assert.ok(sp.includes('#111111'), 'splash sits on the black identity surface');
  assert.ok(sp.includes('#F4C430'), 'splash tagline in electric yellow');
});
