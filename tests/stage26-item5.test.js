/* Stage 26 (v63) — owner queue item 5: Jordan time / points /
   logout. Pins: (أ) the ONE pinned Asia/Amman helper (ammanParts)
   behind tzNaive / chatDateStr / nowISO, with fixed UTC instants
   formatting to the expected Amman wall time and the Amman day
   rolling over inside the 21:00–24:00 UTC window; every converter
   that used to carry a raw server instant (points log, payments,
   commissions, booking payment marks, parcel proofs, complaint
   resolution, audit rows) now routes through tzNaive; the admin
   header date and the report issue stamp are Amman-pinned.
   (ب) the points rule sentence is deleted from the points card and
   «كل رحلة تكملها تربح معنا نقطة» stands in its place; the awarding
   logic is pinned where it lives (register → award_points with the
   Stage 7 server-forced welcome amount; complete_booking's
   server-side trip point in the Stage 24 s1 body; settings
   defaults 10/1); the stage26 s1 package adds the welcome
   NOTIFICATION to award_points (Stage 7 body + the insert riding
   the once-ever award) and the client refreshes notifications
   after an award. (ج) the header «خروج» button is gone (name chip
   only) and «تسجيل الخروج» remains in the passenger menu, the
   driver menu and the admin drawer. Version 63. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const APP_JS = read('js/app.js');
const INDEX = read('index.html');
const SW = read('sw.js');
const SQL_S1 = read('backend/stage26/sections/s1-welcome-notification.sql');
const MONOLITH = read('backend/stage26/stage26-item5.sql');
const CONTRACT = read('backend/stage26/CONTRACT.md');
const SQL_STAGE7_S3 = read('backend/stage7/sections/s3-rpc-award-points.sql');
const SQL_STAGE24_S1 = read('backend/stage24/sections/s1-driver-board.sql');
const SQL_STAGE2 = read('backend/stage2-reference-data.sql');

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
/* Evaluate the extracted timezone helpers as one unit. */
function tzUnit(){
  const src = ['ammanParts', 'tzNaive', 'proofNaive', 'nowISO', 'chatDateStr'].map(fnBody).join('\n');
  return new Function(src + '\n; return { ammanParts, tzNaive, proofNaive, nowISO, chatDateStr };')();
}

test('S26-1: tzNaive renders fixed UTC instants at the Asia/Amman wall time', () => {
  const { tzNaive } = tzUnit();
  assert.equal(tzNaive('2026-12-07T00:30:00Z'), '2026-12-07T03:30', 'winter: UTC+3');
  assert.equal(tzNaive('2026-12-06T22:30:00Z'), '2026-12-07T01:30', 'the 21:00–24:00 UTC window already belongs to the next Amman day');
  assert.equal(tzNaive('2026-06-15T21:00:00Z'), '2026-06-16T00:00', 'summer: still UTC+3 (Jordan has no DST)');
  assert.equal(tzNaive('2026-12-07T05:00:00+00:00'), '2026-12-07T08:00', 'offset form parses as the same instant');
  assert.equal(tzNaive(null), null, 'null passes through');
  assert.equal(tzNaive(''), '', 'empty passes through');
});

test('S26-2: nowISO is the Amman now, and chatDateStr reads the Amman day', () => {
  const { tzNaive, nowISO, chatDateStr } = tzUnit();
  const before = tzNaive(new Date().toISOString());
  const v = nowISO();
  const after = tzNaive(new Date().toISOString());
  assert.ok(v === before || v === after, 'nowISO() equals tzNaive(now) — no UTC stamp remains');
  assert.match(v, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, 'nowISO keeps the naive shape its callers expect');
  // Under the harness TZ=UTC the device day of this instant is
  // 2026-12-06; the Amman day is already 2026-12-07 — the pin.
  assert.equal(chatDateStr(new Date('2026-12-06T22:30:00Z')), '2026-12-07', 'chatDateStr reads the Amman day, not the device day');
  assert.equal(chatDateStr(new Date('2026-12-07T10:00:00Z')), '2026-12-07', 'midday agrees in both zones');
});

test('S26-3: every converter that carried a raw instant now routes through tzNaive', () => {
  assert.ok(APP_JS.includes('at:tzNaive(r.created_at)'), 'points log rows are Amman-naive (the points history showed UTC)');
  const pay = fnBody('tmRowToPayment');
  for (const f of ['created_at', 'confirmed_at', 'rejected_at'])
    assert.ok(pay.includes(`tzNaive(row.${f})`), `payment ${f} is converted`);
  assert.ok(fnBody('tmRowToCommission').includes('at:tzNaive(row.created_at)'), 'commission rows are converted');
  const bk = fnBody('tmRowToBooking');
  assert.ok(bk.includes('tzNaive(row.payment_passenger_marked_at)') && bk.includes('tzNaive(row.payment_driver_confirmed_at)'), 'payment-handshake stamps are converted');
  const pc = fnBody('tmRowToParcel');
  assert.ok(pc.includes('proofNaive(row.pickup_proof)') && pc.includes('proofNaive(row.delivery_proof)'), 'parcel proofs pass through proofNaive');
  assert.ok(pc.includes('rejectedAt:tzNaive(row.rejected_at)'), 'parcel rejection stamp is converted');
  assert.ok(fnBody('tmComplaintRowToBlob').includes('resolvedAt:tzNaive(row.resolved_at)'), 'complaint resolution stamp is converted');
  assert.ok(fnBody('loadAuditRows').includes('created_at: tzNaive(r.created_at)'), 'audit rows are converted at load');
  const { proofNaive } = tzUnit();
  assert.deepEqual(proofNaive({ code_ok: true, at: '2026-12-07T00:30:00Z' }), { code_ok: true, at: '2026-12-07T03:30' }, 'proofNaive converts the stamp and keeps the rest of the proof');
  assert.equal(proofNaive(null), null, 'proofNaive passes null through');
});

test('S26-4: the remaining device-timezone displays are pinned to Asia/Amman', () => {
  assert.ok(fnBody('adminView').includes("toLocaleDateString('ar-JO-u-nu-latn',{timeZone:'Asia/Amman'"), 'the admin dashboard header date is Amman-pinned (locale unchanged)');
  const rm = fnBody('reportModel');
  assert.ok(rm.includes('ammanParts(now)') && !rm.includes('now.getHours()'), 'the report issue stamp (PDF/Excel/screen) is built from Amman parts');
  const sm = fnBody('setSubscriptionMirror');
  assert.ok(sm.includes('chatDateStr(new Date())') && !sm.includes('toISOString()'), 'a mirrored subscription starts on the Amman day (was the UTC day)');
});

test('S26-5: the points sentence is deleted and the friendly line stands in its place', () => {
  const card = fnBody('pointsCardHtml');
  assert.ok(!card.includes('تُمنح') && !card.includes('عند التسجيل و+'), 'the dry rule sentence is gone from the points card');
  assert.ok(card.includes('رصيد نقاطك الحالي'), 'the balance line itself stays');
  assert.ok(card.includes('<p class="muted">كل رحلة تكملها تربح معنا نقطة</p>'), 'the replacement line stands in the same card as a friendly note');
  assert.ok(!APP_JS.includes('(تُمنح +'), 'no copy of the deleted sentence survives anywhere in the client');
});

test('S26-6: the awarding logic is pinned where it lives (client side)', () => {
  assert.ok(APP_JS.includes("awardPoints(u.id, wp, 'نقاط ترحيبية', null)"), 'registration awards the welcome points (register flow, new accounts only)');
  assert.ok(APP_JS.includes('if (isNew) {'), 'the welcome award is gated on a genuinely new account');
  const ap = fnBody('awardPoints');
  assert.ok(ap.includes("sbRpc('award_points'") && ap.includes("p_ref_type: refId ? 'trip' : 'welcome'"), 'awardPoints is the single RPC path, welcome vs trip by refId');
  assert.ok(ap.includes('REF.notifs._promise = null; loadNotifications();'), 'after an award the notifications reload — the welcome notification shows without waiting for the poll');
  assert.ok(APP_JS.includes("serverRes.points_awarded") && APP_JS.includes("awardPoints(b.passengerId, tp, 'رحلة مكتملة', b.id, { skipRpc:true })"), 'trip completion mirrors the server award exactly once (skipRpc — the RPC wrote the row)');
});

test('S26-7: the awarding logic is pinned where it lives (server side + defaults)', () => {
  assert.ok(SQL_STAGE7_S3.includes('select s.welcome_points into v_delta from public.settings s where s.id = 1'), 'award_points forces the welcome amount from settings — a client cannot mint a different one');
  assert.ok(SQL_STAGE7_S3.includes('only the welcome award is self-service'), 'non-admins may claim only their own welcome award');
  assert.ok(SQL_STAGE24_S1.includes('select points_per_trip into v_pts from public.settings where id = 1'), 'complete_booking reads points_per_trip from settings');
  assert.ok(SQL_STAGE24_S1.includes('insert into public.points_log'), 'complete_booking writes the trip point server-side');
  assert.match(SQL_STAGE2, /welcome_points\s+int not null default 10/, 'the welcome default is 10 points');
  assert.match(SQL_STAGE2, /points_per_trip\s+int not null default 1/, 'the per-trip default is 1 point');
});

test('S26-8: stage26 s1 — the welcome notification rides the award insert', () => {
  assert.ok(SQL_S1.includes('create or replace function public.award_points'), 's1 re-issues award_points (no new RPC, no parallel points system)');
  assert.ok(SQL_S1.includes('only the welcome award is self-service') && SQL_S1.includes('on conflict (user_id, ref_type, ref_id) where ref_id is not null do nothing'), 'the Stage 7 guards and the once-ever idempotency survive verbatim');
  const awardAt = SQL_S1.indexOf('insert into public.points_log');
  const notifAt = SQL_S1.indexOf('insert into public.notifications (user_id, text)');
  assert.ok(awardAt !== -1 && notifAt > awardAt, 'the notification insert sits after the award insert, inside the inserted-only branch');
  assert.ok(SQL_S1.includes("if v_ref_type = 'welcome' then"), 'only a welcome award notifies');
  assert.ok(SQL_S1.includes('أهلاً بك في برق 🎉 حصلت على ') && SQL_S1.includes(' نقاط ترحيبية هدية انضمامك'), 'the warm welcome wording, with the awarded amount interpolated');
  assert.ok(SQL_S1.includes('grant execute on function public.award_points(text, int, text, text, text) to authenticated'), 'grants unchanged');
  assert.ok(MONOLITH.includes('هدية انضمامك') && MONOLITH.includes('sections/s1-welcome-notification.sql'), 'the monolith embeds s1');
  assert.ok(CONTRACT.includes('s1') && CONTRACT.includes('award_points'), 'the contract documents the one server change');
});

test('S26-9: logout lives only in the menu — the header keeps the name chip only', () => {
  const render = fnBody('render');
  const hdr = render.slice(render.indexOf("getElementById('hdr-user')"), render.indexOf("getElementById('hdr-user')") + 220);
  assert.ok(hdr.includes('<span class="chip">') && !hdr.includes('خروج'), 'the header shows the name chip and NO logout control');
  assert.ok(!APP_JS.includes('onclick="A.logout()">خروج</button>'), 'the top «خروج» button is gone from the whole client');
  const menuRows = APP_JS.split("menuRow(ic('logout'),'تسجيل الخروج'").length - 1;
  assert.equal(menuRows, 2, '«تسجيل الخروج» is a menu row in BOTH shells (passenger + driver)');
  assert.ok(APP_JS.includes('<button class="item" onclick="A.logout()">') && APP_JS.includes('تسجيل الخروج</button>'), 'the admin drawer footer keeps «تسجيل الخروج»');
  assert.ok(APP_JS.includes('logout(){'), 'the logout action itself is untouched');
});

test('S26-10: version stamps — v68 everywhere, no v67 stamp left in the suite', () => {
  assert.ok(INDEX.includes('برق — الإصدار 74'), 'the footer reads v68');
  assert.ok(SW.includes("const CACHE = 'barq-v74'"), 'the service-worker cache is barq-v74');
  // The v66 stamps are built dynamically so this file itself carries
  // no literal v66 stamp.
  const oldFooter = 'الإصدار ' + '67', oldCache = 'barq-v' + '67';
  for (const file of fs.readdirSync(path.join(__dirname)).filter(f => f.endsWith('.test.js') && f !== 'stage26-item5.test.js')) {
    const src = read('tests/' + file);
    assert.ok(!src.includes(oldFooter) && !src.includes(oldCache), file + ' carries no v67 stamp after the re-pin');
  }
  assert.ok(!APP_JS.includes(oldCache) && !INDEX.includes(oldFooter) && !SW.includes(oldCache), 'the app files carry no v66 stamp');
});
