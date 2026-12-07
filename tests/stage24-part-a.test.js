/* Stage 24 (v60) — owner queue item 3, Part A: unified ☰ menu button +
   «لوحة السائق» + commission exemption + BRK reference search.
   Pins: the header button (index.html + CSS + render toggle), the
   driver board's shape (approved drivers only; name + vehicle +
   subscription + exemption + the six actions; NO trip counts and NO
   money figures anywhere on it), the exemption SQL (column + helper +
   admin RPC + the two completion-path guards), and the BRK search
   (normalisation + the reference screen's fields). Version re-pins
   59→60 ride in the cumulative files, as in every stage. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const APP_JS = read('js/app.js');
const INDEX = read('index.html');
const CSS = read('css/style.css');
const SW = read('sw.js');
const SQL24 = read('backend/stage24/sections/s1-driver-board.sql');
const CONTRACT = read('backend/stage24/CONTRACT.md');

/* Extract one top-level function body from app.js by name, for the
   shape pins that must hold over a function's own code only. Handles
   both plain functions and A-object methods (name(args){ ... },). */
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

test('S24-1: the unified ☰ menu button sits in the global header, brand first at the far right', () => {
  const header = INDEX.slice(INDEX.indexOf('<header class="top">'), INDEX.indexOf('</header>'));
  assert.ok(header.includes('id="hdr-menu"'), 'the header carries the hdr-menu button');
  assert.ok(header.indexOf('class="logo"') < header.indexOf('id="hdr-menu"'), 'brand first, menu button next — the v54 admin order');
  assert.ok(header.includes("onclick=\"A.setTab('menu')\""), 'the button opens the «القائمة» menu screen');
  assert.ok(CSS.includes('.hdr-menu-btn'), 'the button has its own CSS rule');
  assert.ok(CSS.includes('.hdr-menu-btn svg'), 'the button icon is styled');
  assert.ok(APP_JS.includes("document.getElementById('hdr-menu')"), 'render() toggles the button');
  assert.ok(APP_JS.includes("u.role !== 'admin' && u.role !== 'staff'"), 'the button shows only for passenger/driver logins');
  assert.ok(!/hdr-menu.*logout|logout.*hdr-menu/.test(APP_JS), 'the menu button does not move logout (queue item 5 owns that)');
});

test('S24-2: the driver board lists approved drivers with name, vehicle, subscription and exemption — and nothing else', () => {
  assert.ok(APP_JS.includes("['drivers','لوحة السائق','i-users']"), 'the drawer carries «لوحة السائق» under «الإدارة»');
  assert.ok(APP_JS.includes("else if (t==='drivers') body=adminDriverBoard();"), 'the drivers tab is routed');
  const body = fnBody('adminDriverBoard');
  assert.ok(body.includes("x.driver.verification==='approved'"), 'the board lists APPROVED drivers only');
  assert.ok(body.includes('المركبة') && body.includes('حالة الاشتراك') && body.includes('إعفاء العمولة'), 'the board has the vehicle, subscription and exemption columns');
  assert.ok(body.includes("A.setUserStatus") && body.includes("A.warnUser") && body.includes("A.openDriverNotify") && body.includes("A.grantFreeMonth") && body.includes("A.setCommissionExemption"), 'the board carries suspend, warn, notify, free month and exemption actions');
  assert.ok(body.includes('إيقاف الحساب') && body.includes('إضافة إنذار') && body.includes('إشعار') && body.includes('منح شهر مجاني') && body.includes('حفظ الإعفاء'), 'every action has an icon + a clear text label');
  for (const banned of ['driverDuesOwed', 'commissionOfBooking', 'commissionOfParcel', 'state.bookings', 'state.parcels', 'state.commissions', 'state.payments', 'رحلات مكتملة', 'الأجور', 'عمولات المنصة (د.أ)'])
    assert.ok(!body.includes(banned), 'the board never computes or shows ' + banned + ' (owner rule: no trip counts, no money figures here)');
  assert.ok(APP_JS.includes('commissionExemptUntil: prof ? (prof.commission_exempt_until'), 'the exemption date flows from driver_profiles into the client driver object');
});

test('S24-3: the exemption handlers are admin-only and mirror the server', () => {
  assert.ok(APP_JS.includes("tmCall('admin_set_commission_exemption'"), 'the exemption writes go through the admin RPC');
  assert.ok(APP_JS.includes("sbRpc('notify_user'"), 'the board notify reuses the existing notify_user RPC');
  for (const h of ['setCommissionExemption', 'clearCommissionExemption', 'notifyDriver', 'openDriverNotify'])
    assert.ok(APP_JS.includes(h), 'handler ' + h + ' exists');
  const setFn = fnBody('setCommissionExemption');
  assert.ok(setFn.includes("me().role!=='admin'"), 'the exemption handler refuses non-admins');
  assert.ok(setFn.includes('تاريخ الإعفاء يجب أن يكون اليوم أو بعده'), 'a past exemption date is refused client-side');
  const notifyFn = fnBody('notifyDriver');
  assert.ok(notifyFn.includes('500'), 'the notify text respects the 500-char RPC limit');
});

test('S24-4: the exemption SQL — column, helper, admin RPC, both completion guards', () => {
  assert.ok(SQL24.includes('add column if not exists commission_exempt_until date'), 'the exemption date column exists');
  assert.ok(SQL24.includes('create or replace function public.driver_commission_exempt(p_driver uuid)'), 'the exemption helper exists');
  assert.ok(SQL24.includes('commission_exempt_until >= current_date'), 'the helper is active while the date is today or later');
  assert.ok(SQL24.includes('create or replace function public.admin_set_commission_exemption(p_app_user_id text, p_until date)'), 'the admin RPC exists');
  assert.ok(SQL24.includes("if not public.is_admin() then raise exception 'admin only'"), 'the RPC enforces admin-only server-side');
  assert.ok(SQL24.includes('exemption date must be today or later'), 'the RPC refuses a past date server-side');
  assert.ok(SQL24.includes('grant execute on function public.admin_set_commission_exemption(text, date) to authenticated'), 'the RPC is granted to authenticated (and revoked from public/anon)');
  // complete_booking: Stage 18 body + the (24-a) guard, nothing else.
  const s18 = read('backend/stage18/sections/s1-no-private-commission.sql');
  const live = s18.slice(s18.indexOf('create or replace function public.complete_booking'));
  const s24 = SQL24.slice(SQL24.indexOf('create or replace function public.complete_booking'));
  assert.ok(s24.includes('if not v_b.is_private and not public.driver_commission_exempt(v_b.driver_id) then'), 'complete_booking skips the ledger row for an exempt driver');
  assert.ok(s24.includes('v_b.status not in (\'accepted\', \'boarded\')'), 'the re-issue keeps the Stage 18 acceptance guard');
  assert.ok(s24.includes('(13-i) on a trip WITH stops'), 'the re-issue keeps the (13-i) seat refresh');
  // deliver_parcel: Stage 4 s7c body + the (24-a) guard.
  assert.ok(SQL24.includes('create or replace function public.deliver_parcel(p_parcel text, p_code text)'), 'deliver_parcel is re-issued');
  assert.ok(SQL24.includes('if not public.driver_commission_exempt(v_uid) then'), 'deliver_parcel skips the parcel commission for an exempt driver');
  assert.ok(SQL24.includes("if v_p.status <> 'picked_up' then raise exception 'not awaiting delivery'"), 'the re-issue keeps the delivery guard');
  assert.ok(CONTRACT.includes('Part A') && CONTRACT.includes('Part B'), 'the contract states what Part A ships and what Part B still owes');
});

test('S24-5: the BRK reference search — normalisation, lookup and the reference screen', () => {
  assert.ok(APP_JS.includes("['refsearch','بحث برقم مرجعي','i-search']"), 'the drawer carries «بحث برقم مرجعي» under «العمليات»');
  assert.ok(APP_JS.includes("else if (t==='refsearch') body=adminRefSearch();"), 'the refsearch tab is routed');
  assert.ok(APP_JS.includes('i-search'), 'the drawer has a search symbol');
  // Functional check: eval the real normaliser + ticket-code functions
  // (each is a single line in app.js — take the whole line).
  const lines = APP_JS.split('\n');
  const oneLine = (name) => lines.find(l => l.includes('function ' + name + '('));
  const f = new Function(oneLine('fnv1a') + '\n' + oneLine('ticketCodeOf') + '\n' + oneLine('refNorm') + '\n; return { ticketCodeOf, refNorm };')();
  assert.strictEqual(f.ticketCodeOf({ id: 'u101' }).slice(0, 4), 'BRK-', 'the ticket code starts with BRK-');
  assert.strictEqual(f.ticketCodeOf({ id: 'u101' }), f.ticketCodeOf({ id: 'u101' }), 'the code is stable for one booking');
  assert.strictEqual(f.refNorm('brk-388 268'), f.refNorm('BRK-388268'), 'dashes, spaces and case are ignored');
  assert.strictEqual(f.refNorm('  BRK–388268 '), 'BRK388268', 'en-dashes are ignored too');
  const body = fnBody('adminRefSearch');
  for (const field of ['المسار', 'الموعد', 'الراكب', 'السائق', 'المركبة', 'المقاعد', 'الأجرة', 'الدفع', 'عمولة المنصة', 'الأمانات المرتبطة', 'الشكاوى المرتبطة'])
    assert.ok(body.includes(field), 'the reference screen shows: ' + field);
  assert.ok(body.includes("commissionOfBooking") || body.includes("state.commissions"), 'the reference screen reads the collected commission from the ledger');
  assert.ok(body.includes('لا يوجد حجز بهذا الرقم المرجعي'), 'an unknown code gets a clear not-found message');
  assert.ok(!/A\.deleteBooking|A\.cancelBooking/.test(body), 'the reference screen is read-only — no booking actions');
});

test('S24-6: version stamps — v61 everywhere (re-pinned by Stage 24 Part B), no v60 stamp left', () => {
  assert.ok(INDEX.includes('برق — الإصدار 61'), 'the footer reads v61');
  assert.ok(SW.includes("const CACHE = 'barq-v61'"), 'the service-worker cache is barq-v61');
  // The v60 stamps are built dynamically so this file itself carries
  // no literal v60 stamp for the Part B scan to trip over.
  const oldFooter = 'الإصدار ' + '60', oldCache = 'barq-v' + '60';
  for (const file of fs.readdirSync(path.join(__dirname)).filter(f => f.endsWith('.test.js') && f !== 'stage24-part-a.test.js')) {
    const src = read('tests/' + file);
    assert.ok(!src.includes(oldFooter) && !src.includes(oldCache), file + ' carries no v60 stamp after the re-pin');
  }
});
