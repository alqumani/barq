/* Stage 24 (v61) — owner queue item 3, Part B: reports drill-down +
   live driver status + per-driver accounting + direct-requests
   section + button-visibility sweep + operational details + the
   expense ledger (item 7, owner decision 2026-12-07 «اه اعمل سجل
   مصروفات» — backend s2 + the «المصروفات» screen + reports
   integration). Pins: the four new drawer sections and their
   routing; the drill-down wiring; the display-only live status and
   its derivation; the accounting range presets and per-driver rows;
   the direct-request buckets; the scoped .bqdash button CSS; the
   item-6 detail columns; the s2 package (table, RLS, both RPCs,
   category validation, hard delete); the expenses client (lazy load,
   RPC-only writes); reportModel's expenses/net; version 61. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const APP_JS = read('js/app.js');
const INDEX = read('index.html');
const CSS = read('css/style.css');
const SW = read('sw.js');
const SQL_S2 = read('backend/stage24/sections/s2-expenses.sql');
const MONOLITH = read('backend/stage24/stage24-driver-board.sql');
const CONTRACT = read('backend/stage24/CONTRACT.md');

/* Extract one top-level function body from app.js by name (same
   helper as stage24-part-a.test.js). */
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

test('S24B-1: the four Part B sections join the drawer and route to their views', () => {
  for (const [tab, title] of [['direct', 'طلبات مباشرة'], ['livestatus', 'حالة السائقين'], ['accounting', 'حسابات السائقين'], ['expenses', 'المصروفات']])
    assert.ok(APP_JS.includes(`['${tab}','${title}'`), `the drawer carries «${title}» (${tab})`);
  for (const [tab, fn] of [['direct', 'adminDirectRequests'], ['livestatus', 'adminLiveStatus'], ['accounting', 'adminAccounting'], ['expenses', 'adminExpenses']])
    assert.ok(APP_JS.includes(`t==='${tab}') body=${fn}()`), `adminView routes ${tab} to ${fn}`);
});

test('S24B-2: reports drill-down — tappable KPI cards open the four detail views', () => {
  const body = fnBody('adminReports');
  assert.ok(body.includes('rep-kpi') && body.includes("A.repDrill('"), 'the KPI cards are tappable drill cards');
  for (const kind of ['trips', 'commissions', 'subs', 'passengers', 'expenses'])
    assert.ok(body.includes(`drillCard('${kind}'`) || body.includes(kind), `a drill card exists for ${kind}`);
  assert.ok(body.includes('repDrillTrips') && body.includes('repDrillCommissions') && body.includes('repDrillSubs') && body.includes('repDrillPassengers') && body.includes('repDrillExpenses'), 'all five detail renderers are wired');
  const trips = fnBody('repDrillTrips');
  assert.ok(trips.includes("status==='completed'") && trips.includes('ticketCodeOf'), 'trips detail is trip-by-trip with the BRK reference');
  const subs = fnBody('repDrillSubs');
  assert.ok(subs.includes("p.kind==='subscription'") && subs.includes("'received','confirmed'"), 'subscriptions detail lists COLLECTED subscriptions only');
  const drill = fnBody('repDrill');
  assert.ok(drill.includes('ui.repDrill === kind') && drill.includes('render()'), 'tapping the same card again closes the drill-down');
});

test('S24B-3: live driver status is display-only and derives from real signals', () => {
  const body = fnBody('adminLiveStatus');
  assert.ok(!body.includes('onclick'), 'no controls at all — display only (drivers are free, not employees)');
  assert.ok(body.includes('متاح الآن') && body.includes('في رحلة الآن') && body.includes('غير متاح'), 'the three states are shown');
  const st = fnBody('driverLiveState');
  assert.ok(st.includes("status==='boarded'"), 'on-trip derives from boarded bookings');
  assert.ok(st.includes('accepting') && st.includes('subActive'), 'available = accepting + active subscription (dispatch eligibility)');
  const f = new Function('state', 'centerName', 'subActive', 'verificationAr',
    fnBody('driverLiveState') + '\n; return driverLiveState;')(
    { bookings: [{ driverId: 'd1', status: 'boarded', seats: 3, fromId: 'amman', toId: 'irbid' }] },
    id => id, s => !!(s && s.ok), v => v);
  const onTrip = f({ id: 'd1', status: 'active', driver: { verification: 'approved', accepting: true, subscription: { ok: true } } });
  assert.strictEqual(onTrip.key, 'ontrip'); assert.strictEqual(onTrip.pax, 3, 'the passenger count is the boarded seats');
  const avail = f({ id: 'd2', status: 'active', driver: { verification: 'approved', accepting: true, subscription: { ok: true } } });
  assert.strictEqual(avail.key, 'available');
  const off = f({ id: 'd3', status: 'active', driver: { verification: 'approved', accepting: false, subscription: { ok: true } } });
  assert.strictEqual(off.key, 'off', 'a driver who stopped accepting is unavailable');
});

test('S24B-4: per-driver accounting — the period presets and the per-driver rows', () => {
  const body = fnBody('adminAccounting');
  for (const field of ['رحلات مكتملة', 'عمولات مستحقة عليه في الفترة', 'اشتراك الفترة', 'مدفوع', 'غير مدفوع'])
    assert.ok(body.includes(field), 'the accounting view shows: ' + field);
  assert.ok(body.includes('acctFilterRow()') && body.includes('acctRange()'), 'the view uses the shared period filter and range');
  const chatDateStr = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const mk = (period, from, to) => new Function('ui', 'chatDateStr', fnBody('acctRange') + '\n; return acctRange();')({ acctPeriod: period, acctFrom: from, acctTo: to }, chatDateStr);
  const now = new Date();
  const month = mk('month');
  assert.strictEqual(month.from.getDate(), 1); assert.strictEqual(month.from.getMonth(), now.getMonth(), 'month starts on the 1st');
  const two = mk('2weeks'), week = mk('week');
  assert.ok(two.from < week.from, '2 weeks reaches back one more week than this week');
  const quarter = mk('quarter');
  assert.ok([0, 3, 6, 9].includes(quarter.from.getMonth()), 'quarter starts at a calendar quarter');
  const half = mk('half');
  assert.ok([0, 6].includes(half.from.getMonth()), 'half-year starts in January or July');
  const year = mk('year');
  assert.strictEqual(year.from.getMonth(), 0); assert.strictEqual(year.from.getDate(), 1, 'year starts Jan 1');
  const custom = mk('custom', '2026-03-05', '2026-03-09');
  assert.strictEqual(custom.from.getDate(), 5); assert.strictEqual(custom.to.getDate(), 9, 'custom honours من–إلى');
  const inR = new Function(fnBody('acctInR') + '\n; return acctInR;')();
  assert.strictEqual(inR('2026-03-07T10:00', custom), true);
  assert.strictEqual(inR('2026-03-10T10:00', custom), false, 'outside the range is excluded');
});

test('S24B-5: direct requests get their own section, bucketed by state', () => {
  const body = fnBody('adminDirectRequests');
  assert.ok(body.includes('!b.tripId'), 'direct requests are the bookings with NO published trip');
  for (const st of ['pending_dispatch', 'awaiting_driver', 'accepted', 'no_driver', 'expired', 'completed', 'cancelled'])
    assert.ok(body.includes(`'${st}'`), 'the buckets cover: ' + st);
  assert.ok(body.includes('انتهت بدون سائق') && body.includes('بانتظار قبول سائق'), 'the owner-named states are labelled');
  assert.ok(body.includes("A.directFilter('"), 'the bucket filter is wired');
  assert.ok(fnBody('directFilter').includes('ui.directFilter'), 'the filter action stores the bucket');
});

test('S24B-6: button visibility — the scoped .bqdash fix restores the brand contract', () => {
  assert.ok(CSS.includes('.bqdash .btn,.bqdash .btn-accent,.bqdash .btn-cyan{background:#F4C430'), 'primary admin buttons are brand yellow inside the shell');
  assert.ok(CSS.includes('color:#111111'), '…with black text — never black-on-dark');
  assert.ok(CSS.includes('.bqdash .btn-sm{padding:8px 14px'), 'small buttons keep their padding against the shell reset');
  assert.ok(CSS.includes('.bqdash .btn-ok{background:#12805c') && CSS.includes('.bqdash .btn-bad{background:#cf3f57'), 'confirm/danger buttons are green/red with white text');
  assert.ok(CSS.includes('.bqdash .btn-ghost{background:var(--surface)'), 'ghost buttons stay readable on the shell surface');
  const rev = fnBody('adminRevenue');
  assert.ok(rev.includes('طباعة / PDF') && rev.includes('Excel'), 'the export buttons keep their text labels (Stage 27: emoji diet, no icon)');
  assert.ok(CSS.includes('.rep-kpi{cursor:pointer}'), 'drill cards read as tappable');
});

test('S24B-7: operational details — references, vehicles, fellow passengers, aggregates, sources', () => {
  const rows = fnBody('bookingRows');
  assert.ok(rows.includes('ticketCodeOf(b)'), 'booking rows show the BRK reference number');
  assert.ok(rows.includes('driverVehicleText') && rows.includes('tripPassengerNames'), 'booking rows show the vehicle and the fellow passengers');
  assert.ok(APP_JS.includes('bookingRows(state.bookings)'), 'the bookings screen still renders through bookingRows');
  const trips = fnBody('adminTrips');
  assert.ok(trips.includes('driverVehicleText') && trips.includes('tripPassengerNames'), 'published trips show vehicle + passenger names too');
  const agg = fnBody('parcelsByDriverCard');
  assert.ok(agg.includes('الأمانات حسب السائق') && agg.includes('delivered'), 'parcels aggregate per driver with the delivered subset');
  assert.ok(fnBody('adminParcels').includes('parcelsByDriverCard()'), 'the parcels screen renders the aggregate card');
  const comm = fnBody('adminCommissions');
  assert.ok(comm.includes('commissionSourceText') && comm.includes('عمولات الأمانات'), 'every commission shows its source, with per-kind totals');
  const src = fnBody('commissionSourceText');
  assert.ok(src.includes("c.kind==='parcel'") && src.includes('ticketCodeOf'), 'sources resolve: parcel route / booking BRK + route');
});

test('S24B-8: s2 package — the expenses table, admin-only RLS, both RPCs guarded and auditing', () => {
  assert.ok(SQL_S2.includes('create table if not exists public.expenses'), 'the expenses table exists');
  for (const col of ['app_id text unique not null', 'amount numeric not null check (amount > 0)', 'category text not null', 'spent_on date not null default current_date', 'recorded_by text'])
    assert.ok(SQL_S2.includes(col), 'the table carries: ' + col);
  assert.ok(SQL_S2.includes('enable row level security'), 'RLS is enabled');
  assert.ok(SQL_S2.includes('for select to authenticated using (public.is_admin())'), 'reads are admin-only');
  assert.ok(!/create policy[^;]*for (insert|update|delete)/.test(SQL_S2), 'no direct client writes — RPCs only');
  for (const rpc of ['admin_add_expense(p_amount numeric, p_category text, p_spent_on date, p_note text)', 'admin_delete_expense(p_app_id text)'])
    assert.ok(SQL_S2.includes('function public.' + rpc.split('(')[0]), 'the RPC exists: ' + rpc);
  assert.strictEqual((SQL_S2.match(/if not public\.is_admin\(\) then raise exception 'admin only'/g) || []).length, 2, 'both RPCs guard on is_admin()');
  assert.strictEqual((SQL_S2.match(/security definer set search_path = public/g) || []).length, 2, 'both RPCs are security-definer with a pinned search_path');
  assert.ok(SQL_S2.includes('gen_random_uuid()::text'), 'app_id follows the entity convention');
  assert.ok(SQL_S2.includes("log_audit(v_app, 'إضافة مصروف'") && SQL_S2.includes("log_audit(v_app, 'حذف مصروف'"), 'both writes are audited');
  assert.ok(MONOLITH.includes('admin_add_expense') && MONOLITH.includes('public.expenses'), 'the stage24 monolith carries s2');
  assert.ok(CONTRACT.includes('s2') && CONTRACT.includes('المصروفات'), 'the CONTRACT documents s2');
});

test('S24B-9: s2 validation — amount, the fixed category list, hard delete', () => {
  assert.ok(SQL_S2.includes("p_amount <= 0 then raise exception 'amount must be positive'"), 'amount must be positive, server-side');
  for (const cat of ['تسويق وإعلانات', 'اشتراكات وخدمات تقنية', 'تصميم وهوية', 'اتصالات وانترنت', 'مواصلات وتنقل', 'قرطاسية ومستلزمات', 'رواتب ومكافآت', 'أخرى'])
    assert.ok(SQL_S2.includes(`'${cat}'`), 'the server validates the category: ' + cat);
  assert.ok(SQL_S2.includes('delete from public.expenses where app_id = p_app_id'), 'delete is a HARD delete (owner correction rule)');
  assert.ok(SQL_S2.includes("if not found then raise exception 'unknown expense'"), 'deleting an unknown expense fails loudly');
});

test('S24B-10: the expenses client — lazy load, the screen, RPC-only writes, report integration', () => {
  assert.ok(APP_JS.includes('expenses:{ loaded:false, rows:[], _promise:null }'), 'the REF store carries the ledger');
  const load = fnBody('loadExpenses');
  assert.ok(load.includes('isAdmin()') && load.includes("sbRest('GET', 'expenses?select=*"), 'the read is admin-gated and lazy');
  const scr = fnBody('adminExpenses');
  for (const field of ['exp-amount', 'exp-category', 'exp-date', 'exp-note', 'مجموع مصروفات الفترة'])
    assert.ok(scr.includes(field), 'the expenses screen carries: ' + field);
  assert.ok(scr.includes('EXPENSE_CATEGORIES.map') && scr.includes('acctFilterRow()'), 'the form uses the fixed categories and the shared period filter');
  assert.ok(scr.includes("A.deleteExpense('"), 'each row has its delete button');
  const add = fnBody('addExpense');
  assert.ok(add.includes("tmCall('admin_add_expense'") && add.includes('EXPENSE_CATEGORIES.includes(category)'), 'adding goes through the RPC after the same client-side validation');
  const del = fnBody('deleteExpense');
  assert.ok(del.includes("tmCall('admin_delete_expense'") && del.includes('reloadExpenses()'), 'deleting goes through the RPC and re-reads the ledger');
  assert.ok(add.includes('reloadExpenses()'), 'a successful add re-reads the ledger — never patched locally');
  const cats = APP_JS.match(/const EXPENSE_CATEGORIES = \[([^\]]*)\]/);
  assert.ok(cats, 'the client category list exists');
  for (const cat of ['تسويق وإعلانات', 'اشتراكات وخدمات تقنية', 'تصميم وهوية', 'اتصالات وانترنت', 'مواصلات وتنقل', 'قرطاسية ومستلزمات', 'رواتب ومكافآت', 'أخرى'])
    assert.ok(cats[1].includes(`'${cat}'`), 'client and server category lists agree: ' + cat);
  const model = fnBody('reportModel');
  assert.ok(model.includes('kpis.expenses') && model.includes('kpis.net') && model.includes('kpis.revenueTotal'), 'reportModel computes expenses, platform revenue and net');
  assert.ok(model.includes('commissions + kpis.subscriptions') || model.includes('kpis.commissions + kpis.subscriptions'), 'platform revenue = commissions + collected subscriptions (fares excluded)');
  const rev = fnBody('adminRevenue');
  assert.ok(rev.includes('الصافي') && rev.includes('مصروفات الفترة'), 'the revenue report shows expenses and net');
  const csv = fnBody('buildReportCsv');
  assert.ok(csv.includes('مصروفات الفترة') && csv.includes('الصافي'), 'the Excel export carries expenses and net');
  assert.ok(fnBody('adminReports').includes('الصافي (إيراد المنصة − المصروفات)'), 'the reports tab shows the net card');
});

test('S24B-11: version stamps — v65 everywhere, no v64 stamp left in the suite', () => {
  assert.ok(INDEX.includes('برق — الإصدار 65'), 'the footer reads v65');
  assert.ok(SW.includes("const CACHE = 'barq-v65'"), 'the service-worker cache is barq-v65');
  // The v64 stamps are built dynamically so this file itself carries
  // no literal v64 stamp.
  const oldFooter = 'الإصدار ' + '64', oldCache = 'barq-v' + '64';
  for (const file of fs.readdirSync(path.join(__dirname)).filter(f => f.endsWith('.test.js') && f !== 'stage24-part-b.test.js')) {
    const src = read('tests/' + file);
    assert.ok(!src.includes(oldFooter) && !src.includes(oldCache), file + ' carries no v64 stamp after the re-pin');
  }
});
