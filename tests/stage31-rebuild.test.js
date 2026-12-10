/* Stage 31 (v68) — the REAL screen rebuild (owner order 2026-12-07
   22:30, after he caught that Stage 29/v66 was a CSS token layer
   only and the screens' structure never moved). Every screen's
   markup composition is rebuilt to the standalone prototype's
   standard — hero route card, flight-style trip cards, item
   cards, dark points strip, menu profile head, phone-card
   request tables, one admin section-head treatment — in BARQ's
   CURRENT identity only (electric yellow #F4C430, black #111111,
   off-white #F5F5F5; the prototype's navy/lime never enter,
   S31-3). LOGIC FREEZE: behaviour is unchanged — the same element
   ids and the same inline handler strings, as multisets, as
   before the stage (S31-1, against the pre-stage snapshot in
   tests/fixtures/stage31-inventory.json); JS changes are limited
   to the HTML template strings inside render functions.
   Version 68. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const APP_JS = read('js/app.js');
const INDEX = read('index.html');
const CSS = read('css/style.css');
const SW = read('sw.js');
const CSS31 = CSS.slice(CSS.indexOf('v68 (Stage 31)'), CSS.indexOf('Stage 27 (v64)'));
const SNAPSHOT = JSON.parse(read('tests/fixtures/stage31-inventory.json'));

/* Extract one top-level function body from app.js by name (same
   helper shape as the earlier stage suites). */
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

/* The id/handler inventory: every id="..." attribute value and
   every inline on*="..." handler string in app.js, as a multiset.
   Escaped quotes are normalised first (the source mixes plain and
   escaped attribute quotes); values containing a backtick or a
   newline are excluded (one source comment quotes an onerror=
   payload — it is prose, not a handler). */
function inventory(){
  const src = APP_JS.replace(/\\"/g, '"');
  const collect = (re) => { const m = {}; let x; while ((x = re.exec(src))) m[x[1]] = (m[x[1]] || 0) + 1; return m; };
  return {
    ids: collect(/\bid="([^"`\n]{0,80})"/g),
    handlers: collect(/\bon[a-z]+="([^"`\n]{0,140})"/g),
  };
}

test('S31-1: LOGIC FREEZE — the id + handler inventory is identical to the pre-stage snapshot', () => {
  const now = inventory();
  assert.deepEqual(now.ids, SNAPSHOT.ids, 'every element id stands, with the same multiplicity');
  assert.deepEqual(now.handlers, SNAPSHOT.handlers, 'every inline handler string stands, with the same multiplicity');
  const total = (m) => Object.values(m).reduce((a, b) => a + b, 0);
  assert.equal(total(now.ids), 101, '101 id attributes in total');
  assert.equal(total(now.handlers), 186, '186 inline handler attributes in total (v78 delegation migrated 77)');
});

test('S31-2: the composition layer — placement and identity', () => {
  assert.ok(CSS31.length > 1000, 'the Stage 31 CSS block exists');
  assert.ok(CSS.indexOf('v68 (Stage 31)') > CSS.indexOf('v62 (Stage 25'), 'the block sits after the responsive block');
  assert.ok(CSS.indexOf('v68 (Stage 31)') < CSS.indexOf('Stage 27 (v64)'), '…and before the later item blocks, which keep their say');
  assert.ok(!CSS31.includes('board-filters'), 'the block never touches the filter bar (Stage 28 keeps it)');
  for (const sel of ['.cmp-route-band', '.cmp-time-pill', '.cmp-chips', '.cmp-trip-foot', '.cmp-ref', '.cmp-qrbox', '.cmp-points-strip', '.cmp-notif', '.cmp-profile', 'table.req-cards'])
    assert.ok(CSS31.includes(sel), 'composition rule present: ' + sel);
  assert.ok(CSS31.includes('content:attr(data-label)'), 'the driver phone-cards label their cells from data-label');
});

test('S31-3: the prototype is a benchmark only — its colours never enter the app', () => {
  for (const [name, src] of [['css/style.css', CSS], ['js/app.js', APP_JS], ['index.html', INDEX], ['sw.js', SW]]) {
    assert.ok(!/101d35/i.test(src), name + ' carries no prototype navy');
    assert.ok(!/d7f36a/i.test(src), name + ' carries no prototype lime');
  }
  assert.ok(CSS.includes('--brand:#F4C430') && CSS.includes('--ink:#111111') && CSS.includes('--bg:#F5F5F5'),
    'identity tokens #F4C430 / #111111 / #F5F5F5 unchanged');
  assert.ok(CSS31.includes('#F4C430'), 'the composition layer works in the identity yellow');
});

test('S31-4: passenger shell — hero route card, services grid, loc rows', () => {
  const bk = fnBody('bookingCardHtml');
  assert.ok(bk.includes('cmp-route-card') && bk.includes('cmp-route-band') && bk.includes('cmp-route-body'),
    'the home booking card is the hero route card (black route band over the body)');
  assert.ok(bk.includes('cmp-route-svg') && bk.includes('pathSummary(v, \'pickup\')'),
    'the band carries the route line + the chosen route as its label');
  assert.ok(bk.includes('bookingCardInner(u)'), 'the booking body is the shared inner card, untouched');
  const home = fnBody('homeView');
  assert.ok(home.includes('bookingCardHtml(u)'), 'the hero route card still leads the home');
  assert.ok(home.includes('tiles cmp-svcs') && (home.match(/tile cmp-svc/g) || []).length === 4,
    'the four services render as the prototype services grid');
  const loc = fnBody('locRow');
  assert.ok(loc.includes('loc-dot') && loc.includes('loc-tx') && loc.includes('A.openSheet('),
    'location rows take the dot-tile + label-over-value composition, same sheet handler');
  const sheet = fnBody('sheetViewHtml');
  assert.ok(sheet.includes('cmp-grab'), 'the location sheet carries the grab handle');
});

test('S31-5: passenger shell — flight-style trip cards on the board and in results', () => {
  const card = fnBody('boardCardHtml');
  assert.ok(card.includes('bk-card board-trip'), 'the board card keeps its identity classes');
  for (const cls of ['cmp-trip', 'cmp-trip-top', 'cmp-time-pill', 'cmp-chips', 'cmp-trip-foot', 'cmp-price', 'cmp-trip-actions'])
    assert.ok(card.includes(cls), 'board card composition: ' + cls);
  assert.ok(card.includes('seatsLeftBadge(t)') && card.includes('A.openTrip(') && card.includes('tripActionCell(t)'),
    'the badges, the details action and the booking cell are the same ones');
  const res = fnBody('resultsCardHtml');
  assert.ok(res.includes('cmp-trip') && res.includes('cmp-chips') && res.includes('cmp-trip-foot') && res.includes('cmp-price'),
    'the results card shares the flight-card composition');
  const board = fnBody('tripsView');
  assert.ok(board.includes('<div class="cmp-trips">'), 'each board day groups its trips in one list container');
  assert.ok(board.includes('<div class="board-filters">'), 'the Stage 28 filter bar stands exactly as built');
  const conf = fnBody('confirmView');
  assert.ok(conf.includes('cmp-route-lines') && conf.includes('loc-dot pickup') && conf.includes('loc-dot delivery'),
    'the confirmation sheet draws its route as two dot-tile route lines');
  assert.ok(conf.includes('confirm-route'), 'the route text itself is unchanged');
});

test('S31-6: passenger shell — item cards, points strip, ticket, notifications, menu', () => {
  const mine = fnBody('myBookings');
  assert.ok(mine.includes('bk-card cmp-item') && mine.includes('cmp-item-top') && mine.includes('cmp-item-side'),
    'booking cards take the item composition (route + price/ref side stack)');
  assert.ok(mine.includes('cmp-ref') && mine.includes('ticketCodeOf(b)'),
    'the item side stack carries the short BRK ref tag (Stage 30 human refs)');
  const pts = fnBody('pointsCardHtml');
  assert.ok(pts.includes('cmp-points-strip'), 'the points balance sits on the dark points strip');
  assert.ok(pts.includes('رصيد نقاطك الحالي') && pts.includes('<p class="muted">كل رحلة تكملها تربح معنا نقطة</p>'),
    'the Stage 26 lines stand verbatim inside the strip');
  const ticket = fnBody('ticketView');
  assert.ok(ticket.includes('cmp-qrbox'), 'the ticket QR sits in the framed QR box');
  const notif = fnBody('notifView');
  assert.ok(notif.includes('cmp-notif') && notif.includes('cmp-notif-dot') && notif.includes('A.markNotifRead('),
    'notifications are list items with an unread dot and the same mark-read action');
  const menu = fnBody('menuView');
  assert.equal((menu.match(/cmp-profile/g) || []).length, 2, 'both menus (passenger + driver) open with the profile head');
});

test('S31-7: driver shell — profile head, stat grid, request cards on phones', () => {
  const home = fnBody('driverHomeView');
  assert.ok(home.includes('cmp-profile'), 'the driver home opens with the profile head (name + vehicle)');
  assert.ok(home.includes('grid g4 cmp-kpis') && home.includes('grid g3 cmp-kpis'), 'the KPI grids take the stat-card treatment');
  assert.equal((home.match(/table class="req-cards"/g) || []).length, 2, 'both home request tables are req-cards');
  assert.ok(home.includes('tiles cmp-svcs'), 'the driver services take the services grid');
  const row = fnBody('driverIncomingRow');
  for (const lbl of ['المسار', 'الراكب', 'الاستلام الدقيق', 'الموعد', 'مقاعد', 'الأجرة', 'إجراء'])
    assert.ok(row.includes('data-label="' + lbl + '"'), 'request row cell labelled for phone cards: ' + lbl);
  assert.ok(row.includes('A.driverAccept(') && row.includes('A.driverReject('), 'the accept/reject wiring is the same single source');
  assert.ok(fnBody('driverTripsView').includes('table class="req-cards"'), 'the taken-bookings table is a req-cards table too');
  assert.ok(fnBody('driverDuesView').includes('cmp-dues-summary'), 'the dues money paragraphs sit in one summary surface');
  const media = CSS31.slice(CSS31.indexOf('@media (max-width:640px)'));
  assert.ok(media.includes('table.req-cards tr{display:block'), 'on phones each request row becomes a card');
  assert.ok(media.includes('table.req-cards tr:first-child{display:none'), '…and the header row hides in card mode');
});

test('S31-8: admin shell — dashboard alignment + one section-head treatment, fixes intact', () => {
  assert.ok(fnBody('adminDashboard').includes('grid cmp-adm-kpis'), 'the dashboard KPI grid joins the composition');
  assert.ok(CSS31.includes('.bqdash .card>h2'), 'every admin section card heading reads as a section head');
  assert.ok(CSS.includes('.bqdash .btn,.bqdash .btn-accent,.bqdash .btn-cyan{background:#F4C430;color:#111111'),
    'the v61 admin button fix is intact');
  assert.ok(CSS.includes('.bqdash table.resp-cards tr{display:block'), 'the Stage 25 phone booking cards are intact');
  assert.ok(fnBody('adminView').includes('<div class="pagehead"><h1>${title}</h1>'), 'the admin shell chrome is untouched');
});

test('S31-9: version stamps — v68 everywhere, no v67 stamp left in the suite', () => {
  assert.ok(INDEX.includes('برق — الإصدار 79'), 'the footer reads v68');
  assert.ok(SW.includes("const CACHE = 'barq-v79'"), 'the service-worker cache is barq-v79');
  // The v67 stamps are built dynamically so this file itself carries
  // no literal v67 stamp.
  const oldFooter = 'الإصدار ' + '67', oldCache = 'barq-v' + '67';
  for (const file of fs.readdirSync(path.join(__dirname)).filter(f => f.endsWith('.test.js') && f !== 'stage31-rebuild.test.js')) {
    const src = read('tests/' + file);
    assert.ok(!src.includes(oldFooter) && !src.includes(oldCache), file + ' carries no v67 stamp after the re-pin');
  }
  assert.ok(!APP_JS.includes(oldCache) && !INDEX.includes(oldFooter) && !SW.includes(oldCache), 'the app files carry no v67 stamp');
});
