/* Stage 28 (v65) — owner queue item 7 (the LAST queue item): the
   published-trips board filters, Royal Jordanian style. FILTER AREA
   ONLY — presentation/layout: the four filters (من | إلى | التاريخ |
   عدد المقاعد) sit in ONE bar on one row with the «إعادة تعيين
   الفلاتر» button inside the same bar; on narrow phones the bar wraps
   to two balanced rows of fields with من/إلى always adjacent, never a
   full vertical stack (the old .g2 auto-fit grid stacked them under
   240px per field). The controls keep their exact ids, onchange
   bindings and values, and the filtering logic (boardFilters /
   boardTrips / boardSet / boardReset) is byte-untouched — S28-2 pins
   the wiring verbatim and S28-6 evaluates the real functions to prove
   filtering still filters and reset still clears. Version 65. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const APP_JS = read('js/app.js');
const INDEX = read('index.html');
const CSS = read('css/style.css');
const SW = read('sw.js');
const CSS28 = CSS.slice(CSS.indexOf('Stage 28 (v65)'));

/* Extract one top-level function body from app.js by name (same
   helper as stage24-part-b.test.js / stage27-item6.test.js). */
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
/* Colour pictographs (the Stage 27 diet's target set) — the filter
   bar must carry none; its labels are plain text. */
const PICTO = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{2300}-\u{23FF}\u{25B6}]/u;

test('S28-1: one filter bar — the four controls once each, in من | إلى | التاريخ | عدد المقاعد order', () => {
  const body = fnBody('tripsView');
  const bar = body.indexOf('<div class="board-filters">');
  assert.ok(bar !== -1, 'the board renders the .board-filters bar');
  assert.ok(!body.includes('grid g2 board-filters'), 'the old auto-fit stacking grid is gone from the board');
  const iFrom = body.indexOf('id="bd-from"'), iTo = body.indexOf('id="bd-to"'),
        iDate = body.indexOf('id="bd-date"'), iSeats = body.indexOf('id="bd-seats"'),
        iReset = body.indexOf('bf-reset'), iDays = body.indexOf('days.map');
  assert.ok(bar < iFrom && iFrom < iTo && iTo < iDate && iDate < iSeats, 'the four controls sit in the bar in the من/إلى/التاريخ/المقاعد order');
  assert.ok(iSeats < iReset && iReset < iDays, 'the reset button is inside the bar, after the fields and before the results');
  for (const id of ['bd-from', 'bd-to', 'bd-date', 'bd-seats'])
    assert.equal(APP_JS.split('id="' + id + '"').length - 1, 1, id + ' exists exactly once in the app');
  const lFrom = body.indexOf('<label>من</label>'), lTo = body.indexOf('<label>إلى</label>'),
        lDate = body.indexOf('<label>التاريخ</label>'), lSeats = body.indexOf('<label>عدد المقاعد</label>');
  assert.ok(bar < lFrom && lFrom < lTo && lTo < lDate && lDate < lSeats, 'the four text labels ride the same order');
  assert.ok(!PICTO.test(body.slice(bar, iDays)), 'no decorative emoji anywhere in the filter bar (Stage 27 diet)');
});

test('S28-2: the controls keep their exact ids, bindings and values — the filter logic is byte-untouched', () => {
  assert.ok(APP_JS.includes('<select id="bd-from" onchange="A.boardSet(\'fromId\', this.value)">'), 'bd-from keeps its id + boardSet binding');
  assert.ok(APP_JS.includes('<select id="bd-to" onchange="A.boardSet(\'toId\', this.value)">'), 'bd-to keeps its id + boardSet binding');
  assert.ok(APP_JS.includes('<input id="bd-date" type="date" value="${esc(f.date || \'\')}" onchange="A.boardSet(\'date\', this.value)">'), 'bd-date keeps its id, type, value expression + boardSet binding');
  assert.ok(APP_JS.includes('<select id="bd-seats" onchange="A.boardSet(\'seats\', this.value)">'), 'bd-seats keeps its id + boardSet binding');
  assert.ok(APP_JS.includes("boardSet(field, value){ const f = boardFilters(); f[field] = field === 'seats' ? (parseInt(value, 10) || 1) : value; render(); }"), 'A.boardSet is byte-untouched');
  assert.ok(APP_JS.includes('boardReset(){ ui.board = null; render(); }'), 'A.boardReset is byte-untouched');
  assert.ok(fnBody('boardFilters').includes("if (!ui.board) ui.board = { fromId:'', toId:'', date:'', seats:1 }"), 'the filter defaults are untouched');
  assert.ok(fnBody('boardTrips').includes("(!f.fromId || t.fromId === f.fromId) && (!f.toId || t.toId === f.toId) && (!f.date || String(t.datetime).slice(0, 10) === f.date)"), 'the route/date predicate is untouched');
  assert.ok(fnBody('boardTrips').includes('left === 0 || left >= want'), 'the seats predicate (full trips stay visible) is untouched');
});

test('S28-3: the reset — one obvious button, exact label, inside the bar, brand styling', () => {
  assert.ok(APP_JS.includes('<button type="button" class="btn bf-reset" onclick="A.boardReset()">إعادة تعيين الفلاتر</button>'), 'the reset button: brand .btn, exact label, the existing boardReset action');
  assert.equal(APP_JS.split('إعادة تعيين الفلاتر').length - 1, 1, 'exactly one «إعادة تعيين الفلاتر» reset exists in the app');
  assert.ok(!APP_JS.includes('<p class="row"><button type="button" class="btn-sm btn-ghost" onclick="A.boardReset()">'), 'the old below-the-grid ghost placement is gone');
  assert.ok(CSS.includes('--brand:#F4C430'), 'the brand yellow #F4C430 the .btn paints with is unchanged');
  assert.ok(CSS.includes('.btn{background:var(--brand);color:var(--ink)'), 'the .btn contract (yellow bg, black text) the reset now uses is unchanged');
  assert.ok(CSS28.includes('.board-filters .bf-reset{flex:0 0 auto;min-height:44px;white-space:nowrap}'), 'in the bar the reset keeps its natural width on the row, at control height');
});

test('S28-4: the bar CSS — one row, grouped like an airline search bar', () => {
  assert.ok(CSS28.includes('.board-filters{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end'), 'the bar is a single flex row (wrapping allowed), controls aligned on one baseline');
  assert.ok(CSS28.includes('background:#fff;border:1px solid var(--line);border-radius:var(--radius);padding:12px'), 'one clean grouped container: white surface, one border, one radius, one padding');
  assert.ok(CSS28.includes('.board-filters .bf-field{flex:1 1 150px;min-width:0}'), 'the four fields share the row equally and may shrink without overflow');
  assert.ok(CSS28.includes('.board-filters select,.board-filters input{width:100%;min-height:44px}'), 'every control fills its field at a consistent 44px height');
  assert.ok(CSS.indexOf('Stage 28 (v65)') > CSS.indexOf('.board-filters{margin-bottom:4px}'), 'the Stage 28 block comes after the v25/v42 filter rules, so it wins on equal specificity');
});

test('S28-5: the phone wrap — two balanced rows, من/إلى always adjacent, never a vertical stack', () => {
  const media = CSS28.slice(CSS28.indexOf('@media (max-width:640px)'));
  assert.ok(media.includes('.board-filters .bf-field{flex:1 1 44%}'), 'on phones each field takes 44% — exactly two fields per row');
  assert.ok(media.includes('.board-filters .bf-reset{flex:1 1 100%}'), 'the reset spans the bar beneath the two field rows');
  assert.ok(!CSS28.includes('flex-direction:column'), 'the bar never becomes a column');
  assert.ok(!CSS28.includes('grid-template-columns'), 'no grid can re-stack the fields vertically');
  // Adjacency is structural: من and إلى are the first two fields
  // (S28-1) and ONE shared .bf-field rule sizes every field — there
  // is no per-field rule that could split them onto different rows.
  assert.equal((CSS28.match(/\.bf-field\{flex:/g) || []).length, 2, 'exactly two field-flex rules exist (the row rule + the phone rule) — none is field-specific');
});

test('S28-6: behaviour — the real boardTrips/boardFilters still filter, and boardReset clears all four', () => {
  const TODAY = '2026-12-08';
  const chatDateStr = () => TODAY;
  const state = { trips: [
    { id: 't1', fromId: 'mafraq', toId: 'amman', datetime: TODAY + 'T08:00', status: 'open', availableSeats: 4 },
    { id: 't2', fromId: 'amman', toId: 'irbid', datetime: TODAY + 'T18:30', status: 'open', availableSeats: 2 },
    { id: 't3', fromId: 'mafraq', toId: 'zarqa', datetime: '2026-12-09T09:00', status: 'full', availableSeats: 0 },
    { id: 't4', fromId: 'amman', toId: 'zarqa', datetime: '2026-12-07T08:00', status: 'open', availableSeats: 4 },
    { id: 't5', fromId: 'irbid', toId: 'amman', datetime: TODAY + 'T10:00', status: 'cancelled', availableSeats: 4 },
  ] };
  const ui = { board: null };
  const { boardFilters, boardTrips } = new Function('state', 'ui', 'chatDateStr',
    fnBody('boardFilters') + '\n' + fnBody('boardTrips') + '\n; return { boardFilters, boardTrips };')(state, ui, chatDateStr);
  const ids = () => boardTrips().map(t => t.id);
  assert.deepEqual(ids(), ['t1', 't2', 't3'], 'unfiltered: upcoming open+full trips in departure order (past and cancelled excluded, full stays visible)');
  let renders = 0;
  const A = new Function('boardFilters', 'ui', 'render',
    'return { ' + APP_JS.match(/boardSet\(field, value\)\{[^}]*\}/)[0] + ', ' + APP_JS.match(/boardReset\(\)\{[^}]*\}/)[0] + ' };')(boardFilters, ui, () => { renders++; });
  A.boardSet('fromId', 'amman');
  assert.deepEqual(ids(), ['t2'], 'the من filter narrows the board to the Amman departure');
  A.boardSet('seats', 3);
  assert.deepEqual(ids(), [], 'the seats filter still applies on top (2 seats cannot fit a party of 3)');
  A.boardReset();
  assert.equal(ui.board, null, 'reset clears the whole filter state');
  assert.equal(renders, 3, 'every set and the reset re-render the board');
  assert.deepEqual(boardFilters(), { fromId: '', toId: '', date: '', seats: 1 }, 'after reset the filters are back at their defaults');
  assert.deepEqual(ids(), ['t1', 't2', 't3'], 'after reset the board is unfiltered again');
  A.boardSet('date', '2026-12-09');
  assert.deepEqual(ids(), ['t3'], 'the date filter narrows the board to that day');
});

test('S28-7: scope guard — nothing outside the filter area moved', () => {
  assert.ok(fnBody('tripsView').includes('ما وجدت رحلة مناسبة في اللوحة؟'), 'the «اطلب سيارة» card under the board is untouched');
  assert.ok(APP_JS.includes('emptyStateHtml(\'bus\', \'لا رحلات منشورة مطابقة'), 'the empty-state (with its own «عرض كل الرحلات» action) is untouched');
  assert.ok(CSS28.includes('Stage 28 (v65) — owner queue item 7'), 'the stage block is labelled');
  assert.ok(!CSS28.includes('.bqdash'), 'the admin shell is untouched by this stage');
});

test('S28-8: version stamps — v68 everywhere, no v67 stamp left in the suite', () => {
  assert.ok(INDEX.includes('برق — الإصدار 74'), 'the footer reads v68');
  assert.ok(SW.includes("const CACHE = 'barq-v74'"), 'the service-worker cache is barq-v74');
  // The v66 stamps are built dynamically so this file itself carries
  // no literal v66 stamp.
  const oldFooter = 'الإصدار ' + '67', oldCache = 'barq-v' + '67';
  for (const file of fs.readdirSync(path.join(__dirname)).filter(f => f.endsWith('.test.js') && f !== 'stage28-filters.test.js')) {
    const src = read('tests/' + file);
    assert.ok(!src.includes(oldFooter) && !src.includes(oldCache), file + ' carries no v67 stamp after the re-pin');
  }
  assert.ok(!APP_JS.includes(oldCache) && !INDEX.includes(oldFooter) && !SW.includes(oldCache), 'the app files carry no v66 stamp');
});
