/* BARQ v14 brand-tagline tests (§20, 2026-12-04): the owner set the final
   tagline «من مكانك إلى وجهتك بسرعة وسهولة.» (no comma, single و in وسهولة)
   and wants it at the logo — on the login hero and in the app header.
   Pins:
   T1) the login hero in js/app.js carries the exact tagline under «بَرق | BARQ»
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

test('T1: login hero shows the exact final tagline', () => {
  const hero = app.indexOf('بَرق | BARQ');
  assert.ok(hero >= 0, 'brand hero present in loginView');
  assert.ok(app.slice(hero, hero + 400).includes(TAGLINE), 'exact tagline directly under the brand name');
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
