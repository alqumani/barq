/* Stage 30 (v67) — owner-reported display fix (2026-12-07):
   «ليش الرقم المرجعي طوووووويل». The human booking reference was
   always short (BRK- + 6 digits, ticketCodeOf); what the owner saw
   in the ADMIN tables was the raw internal entity id (uid() /
   server UUID) printed as the cell's primary value. This stage is
   display-only: every admin reference cell now shows the HUMAN
   code only — BRK for bookings, the parcel's own proof codes
   (the exact «رمز الاستلام: … — رمز التسليم: …» format of the
   sender's view, PRC- derivation as fallback), TRP- for trips,
   C-/PAY- ref_codes for commissions and payments, the driver's
   name for dues/subscription references. Internal uses of the ids
   (onclick args, element ids, lookups, audit strings) are NOT
   display and are untouched; the BRK reference search still
   matches a pasted raw id as well as the BRK code (S30-6).
   Version 67. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const APP_JS = read('js/app.js');
const INDEX = read('index.html');
const SW = read('sw.js');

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

/* Eval the real reference helpers out of app.js (fnv1a + the code
   derivations + the ref-search lookup, against a stubbed state). */
function evalHelpers(state){
  const src = ['fnv1a', 'ticketCodeOf', 'tripCodeOf', 'parcelCodeOf', 'parcelCodeText', 'refNorm', 'findBookingByRef']
    .map(fnBody).join('\n');
  return new Function('state', src + '\n; return { ticketCodeOf, tripCodeOf, parcelCodeOf, parcelCodeText, findBookingByRef };')(state);
}
const UUID = '5425aa27-d153-58c4-b513-f5f1348de8f2';

test('S30-1: bookings + direct requests — the cell is the BRK code only, never the raw id', () => {
  const rows = fnBody('bookingRows');
  assert.ok(rows.includes('data-label="رقم">${esc(ticketCodeOf(b))}'), 'the bookings «رقم» cell leads with the BRK code');
  assert.ok(!rows.includes('${b.id}<br>'), 'the raw booking id no longer prints above the code');
  assert.ok(!rows.includes('<span class="muted">${esc(ticketCodeOf(b))}</span>'), 'the BRK code is no longer the muted secondary line');
  const direct = fnBody('adminDirectRequests');
  assert.ok(direct.includes('<td>${esc(ticketCodeOf(b))}</td>'), 'the direct-requests «المرجع» cell is the BRK code alone');
  assert.ok(!direct.includes('<span class="muted">${b.id}</span>'), 'the muted raw-id line under the direct-request code is gone');
  // Behaviour: even for a UUID-length internal id, the human code is short.
  const h = evalHelpers({ bookings: [] });
  assert.match(h.ticketCodeOf({ id: UUID }), /^BRK-\d{6}$/, 'a UUID id still renders as BRK- + 6 digits');
});

test('S30-2: parcels — the cell shows the parcel’s human codes, in the sender-view format', () => {
  const body = fnBody('adminParcels');
  assert.ok(body.includes('${esc(parcelCodeText(p))}'), 'the parcels «رقم» cell renders parcelCodeText');
  assert.ok(!body.includes('<td>${p.id}'), 'the raw parcel id no longer opens the row');
  assert.ok(body.includes("p.demo?' <span class=\"badge demo\">تجريبي</span>':''"), 'the demo badge behaviour is kept');
  const h = evalHelpers({ bookings: [] });
  // The exact format of the sender's «أماناتي» view (line: رمز الاستلام: X — رمز التسليم: Y).
  assert.strictEqual(h.parcelCodeText({ id: 'p1', proofCode: '9735', deliveryCode: '7379' }),
    'رمز الاستلام: 9735 — رمز التسليم: 7379', 'both codes loaded → the sender-view format, verbatim');
  assert.strictEqual(h.parcelCodeText({ id: 'p1', deliveryCode: '7379' }),
    'رمز الاستلام: — — رمز التسليم: 7379', 'delivery code only → still labelled, never the raw id');
  // No codes loaded → the BRK-style short derivation, never the UUID.
  const fb = h.parcelCodeText({ id: UUID });
  assert.match(fb, /^PRC-\d{6}$/, 'no codes → PRC- + 6 digits');
  assert.ok(!fb.includes(UUID), 'the fallback never leaks the raw id');
  assert.match(h.parcelCodeOf({ id: UUID }), /^PRC-\d{6}$/, 'parcelCodeOf is the BRK-style derivation');
});

test('S30-3: trips — the cell shows the short TRP- code, never the raw trip id', () => {
  const body = fnBody('adminTrips');
  assert.ok(body.includes('${esc(tripCodeOf(t))}'), 'the trips «رقم» cell renders tripCodeOf');
  assert.ok(!body.includes('<td>${t.id}'), 'the raw trip id no longer opens the row');
  const h = evalHelpers({ bookings: [] });
  assert.match(h.tripCodeOf({ id: UUID }), /^TRP-\d{6}$/, 'a UUID trip id renders as TRP- + 6 digits');
  assert.strictEqual(h.tripCodeOf({ id: 't101' }), h.tripCodeOf({ id: 't101' }), 'the trip code is stable');
});

test('S30-4: commissions — «رقم» is the C- ref code; the source cell leads with the human code', () => {
  for (const fn of ['adminCommissions', 'repDrillCommissions']) {
    const body = fnBody(fn);
    assert.ok(body.includes("esc(c.refCode || '—')"), fn + ': the «رقم» cell is the C- ref code');
    assert.ok(!body.includes('${c.id}'), fn + ': the raw commission id never prints');
    assert.ok(!body.includes('${c.refId}'), fn + ': the raw source id never prints');
    assert.ok(body.includes('commissionSourceText(c)'), fn + ': the source still resolves through commissionSourceText');
  }
  const src = fnBody('commissionSourceText');
  assert.ok(src.includes('parcelCodeText(p)'), 'a parcel commission’s source leads with the parcel’s human code');
  assert.ok(src.includes('ticketCodeOf'), 'a booking commission’s source still leads with the BRK code (S24B-7 holds)');
});

test('S30-5: payments — «رقم» is the PAY- ref code; «المرجع» is human (BRK / parcel code / driver name)', () => {
  const body = fnBody('adminPayments');
  assert.ok(body.includes("esc(p.refCode || '—')"), 'the «رقم» cell is the PAY- ref code');
  assert.ok(body.includes('<td>${paymentRefText(p)}</td>'), 'the «المرجع» cell renders paymentRefText');
  assert.ok(!body.includes('<td>${p.id}'), 'the raw payment id never opens the row');
  assert.ok(!body.includes('${p.refId}'), 'the raw payment refId never prints');
  const ref = fnBody('paymentRefText');
  assert.ok(ref.includes("p.kind==='dues' || p.kind==='subscription'") && ref.includes('userName(p.refId)'),
    'dues/subscription payments reference the driver by name');
  assert.ok(ref.includes('ticketCodeOf(b)'), 'a fare payment references its booking by BRK code');
  assert.ok(ref.includes('parcelCodeText(pr)'), 'a parcel fare references the parcel by its human code');
});

test('S30-6: the BRK reference search still matches a pasted raw id AND the BRK code', () => {
  const body = fnBody('findBookingByRef');
  assert.ok(body.includes("String(b.id || '') === String(q || '').trim()"), 'the raw-id match is still in the lookup');
  assert.ok(body.includes('refNorm(ticketCodeOf(b)) === nq'), 'the BRK-code match is still in the lookup');
  const booking = { id: 'bk-9f8e7d6c5b4a', passengerName: 'راكب' };
  const h = evalHelpers({ bookings: [booking] });
  const code = h.ticketCodeOf(booking);
  assert.strictEqual(h.findBookingByRef(code), booking, 'found by its BRK code');
  assert.strictEqual(h.findBookingByRef(code.toLowerCase().replace('-', ' ')), booking, 'found by the code typed loosely');
  assert.strictEqual(h.findBookingByRef('bk-9f8e7d6c5b4a'), booking, 'found by a pasted raw id, unchanged');
  assert.strictEqual(h.findBookingByRef('BRK-000000'), null, 'an unknown code finds nothing');
});

test('S30-7: scan — no admin table renderer prints a raw entity id as a visible reference', () => {
  for (const fn of ['bookingRows', 'adminTrips', 'adminParcels', 'adminCommissions', 'repDrillCommissions', 'adminPayments', 'adminDirectRequests']) {
    const body = fnBody(fn);
    assert.ok(!/<td[^>]*>\$\{(b|t|p|c)\.id\}/.test(body), fn + ': no <td> opens with a raw entity id');
    assert.ok(!body.includes('${c.refId}') && !body.includes('${p.refId}'), fn + ': no raw refId prints');
  }
  // Internal uses stay: the ids still drive the row actions.
  assert.ok(fnBody('bookingRows').includes("A.adminCancelBooking('${b.id}')"), 'booking row actions still key on the id (internal)');
  assert.ok(fnBody('adminPayments').includes("A.confirmCliqPayment('${p.id}')"), 'payment confirm still keys on the id (internal)');
});

test('S30-8: version stamps — v68 everywhere, no v67 stamp left in the suite', () => {
  assert.ok(INDEX.includes('برق — الإصدار 72'), 'the footer reads v68');
  assert.ok(SW.includes("const CACHE = 'barq-v72'"), 'the service-worker cache is barq-v72');
  // The v66 stamps are built dynamically so this file itself carries
  // no literal v66 stamp.
  const oldFooter = 'الإصدار ' + '67', oldCache = 'barq-v' + '67';
  for (const file of fs.readdirSync(path.join(__dirname)).filter(f => f.endsWith('.test.js') && f !== 'stage30-short-refs.test.js')) {
    const src = read('tests/' + file);
    assert.ok(!src.includes(oldFooter) && !src.includes(oldCache), file + ' carries no v67 stamp after the re-pin');
  }
  assert.ok(!APP_JS.includes(oldCache) && !INDEX.includes(oldFooter) && !SW.includes(oldCache), 'the app files carry no v66 stamp');
});
