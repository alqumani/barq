/* BARQ v14 brand-tagline tests (§20, 2026-12-04): the owner set the final
   tagline «من مكانك إلى وجهتك بسرعة وسهولة.» (no comma, single و in وسهولة)
   and wants it at the logo — on the login hero and in the app header.
   Pins:
   T1) the login hero in js/app.js carries the exact tagline under «بَرق | BARQ»
       — SUPERSEDED at v48 (Stage 16): the owner's 8-point auth UX review
       (point 2) ordered the duplicated in-card brand hero REMOVED, because
       the top bar already carries logo + tagline. T1 now pins the new
       invariant: no brand hero and no tagline copy inside the login card;
       the tagline lives at the logo in the app header (T2, unchanged).
   T2) the app header in index.html carries the exact tagline as its subtitle
   T3) the old comma version appears nowhere in js/app.js or index.html, and
       the old header subtitle is gone from the header */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(root, 'js', 'app.js'), 'utf8');

const TAGLINE = 'من مكانك إلى وجهتك بسرعة وسهولة.';
const OLD_TAGLINE = 'من مكانك إلى وجهتك، بسرعة وسهولة.';

test('T1: login card carries NO brand hero and NO tagline copy (v48 de-duplication)', () => {
  const lvStart = app.indexOf('function loginView()');
  assert.ok(lvStart >= 0, 'loginView present');
  const lv = app.slice(lvStart, lvStart + 6000);
  assert.ok(!lv.includes('brand-hero'), 'in-card brand hero removed from loginView (owner UX review point 2)');
  assert.ok(!lv.includes(TAGLINE), 'tagline not duplicated inside the login card — it lives in the header (T2)');
  assert.ok(!app.includes('brand-hero'), 'brand hero markup gone from app.js entirely');
});

test('T2: app header subtitle is the exact final tagline', () => {
  assert.ok(index.includes(`<small>${TAGLINE}</small>`), 'header <small> next to the logo is the tagline');
});

test('T4: login card title is exactly «تسجيل الدخول» — nothing after it', () => {
  assert.ok(app.includes('<h2>تسجيل الدخول</h2>'), 'plain login title present');
  assert.ok(!app.includes('تسجيل الدخول —'), 'no «تسجيل الدخول — BARQ برق» variant anywhere');
  assert.ok(!app.includes('تسجيل الدخول ⚡'), 'no lightning-emoji login title');
});

test('T3: old comma tagline and old header subtitle are gone', () => {
  assert.ok(!app.includes(OLD_TAGLINE), 'old comma tagline removed from app.js');
  assert.ok(!index.includes(OLD_TAGLINE), 'old comma tagline absent from index.html');
  assert.ok(!index.includes('<small>نقل الركاب والأمانات بين المحافظات — الأردن</small>'),
    'old header subtitle replaced');
  assert.ok(!app.includes('وبسهولة'), 'no «وبسهولة» wording anywhere in app.js');
  assert.ok(!index.includes('وبسهولة'), 'no «وبسهولة» wording anywhere in index.html');
});
