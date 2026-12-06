/* BARQ Stage 18 (client, v50) — the client-side half of the owner's
   ruling 2026-12-06 «مافي عمولة حجز خاص»: a private (whole-car) booking
   carries NO platform commission. The server half lives in
   backend/stage18 (s1) with its own pins in
   tests/stage18-no-private-commission.test.js; these C-pins cover the
   three client contradictions the Stage 18 builder flagged:
   C1) the driver «complete» button must not promise a commission on a
       private booking (label is «إكمال الرحلة» only when b.isPrivate);
   C2) A.completeBooking's blob mirror must skip its local addCommission
       for a private booking and its audit line must not claim one;
   C3) the terms (§٢ الأسعار والدفع) statement of the commission rule
       carries the whole-car carve-out;
   C4) version stamps — footer «الإصدار 52», cache barq-v52. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'js', 'app.js'), 'utf8');
const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');

test('C1: completion button — private bookings get «إكمال الرحلة» with no commission mention', () => {
  assert.ok(
    app.includes("${b.isPrivate?'إكمال الرحلة':'إكمال الرحلة + عمولة'}"),
    'the button label is conditional on b.isPrivate (private → no «+ عمولة»)');
  assert.ok(
    !app.includes(">إكمال الرحلة + عمولة</button>"),
    'the old unconditional commission-promising label is gone');
});

test('C2: completion mirror — private bookings skip addCommission and the audit claims none', () => {
  assert.ok(
    app.includes("const commAmt = b.isPrivate ? 0 : addCommission('passenger', id, b.driverId, b.seats||1);"),
    'applyMirror guards addCommission behind !b.isPrivate');
  assert.ok(
    app.includes('إكمال حجز خاص ${id} (السيارة كاملة — بدون عمولة)'),
    'the audit line for a private completion states «بدون عمولة»');
  assert.ok(
    app.includes('إكمال حجز ${id} وتسجيل عمولة ${commAmt} د.أ'),
    'the normal (per-seat) audit line is unchanged');
});

test('C3: terms — the commission rule carries the whole-car carve-out', () => {
  assert.ok(
    app.includes('عمولة المنصة 0.50 د.أ عن كل مقعد مكتمل وكل أمانة مسلّمة — أما الحجز الخاص (السيارة كاملة) فبدون عمولة'),
    'terms §٢ states the rule WITH the private-booking carve-out');
  assert.ok(
    !app.includes('عن كل مقعد مكتمل وكل أمانة مسلّمة، واشتراك'),
    'the old carve-out-free statement is gone');
});

test('C4: version stamps — footer «الإصدار 52», cache barq-v52', () => {
  assert.ok(index.includes('برق — الإصدار 52'), 'footer reads «الإصدار 52»');
  assert.ok(sw.includes("const CACHE = 'barq-v52'"), 'service worker cache is barq-v52');
});
