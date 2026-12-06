/* Stage 22 (v57) — QR التذكرة الرسمية: server-verified scan boarding.
   Pins: the driver_scan_board RPC (ownership + tag + atomic boarding +
   confirmed-details return), the plpgsql FNV-1a twin, the client's
   server-first verify flow, the ONE prominent passenger ticket button
   and the big QR on the ticket screen. Payload format unchanged. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('S22-1 driver_scan_board enforces driver ownership strictly', () => {
  const s = read('backend/stage22/sections/s1-driver-scan-board.sql');
  assert.match(s, /create or replace function public\.driver_scan_board\(p_booking text, p_check text default null\)/);
  assert.match(s, /v_b\.driver_id is distinct from v_uid then raise exception 'not your booking'/);
  assert.match(s, /grant execute on function public\.driver_scan_board\(text, text\) to authenticated/);
});

test('S22-2 the ticket tag is recomputed on the server (FNV-1a twin)', () => {
  const s = read('backend/stage22/sections/s1-driver-scan-board.sql');
  assert.match(s, /create or replace function public\.barq_fnv1a\(p_text text\)/);
  assert.match(s, /2166136261/);
  assert.match(s, /16777619/);
  assert.match(s, /create or replace function public\.barq_ticket_tag/);
  assert.match(s, /upper\(p_check\) <> public\.barq_ticket_tag/);
  assert.match(s, /raise exception 'bad ticket code'/);
});

test('S22-3 scan boards atomically and is idempotent on re-scan', () => {
  const s = read('backend/stage22/sections/s1-driver-scan-board.sql');
  assert.match(s, /if v_b\.status = 'boarded' then\s+v_dup := true;/);
  assert.match(s, /elsif v_b\.status = 'accepted' then\s+update public\.bookings set status = 'boarded'/);
  assert.match(s, /raise exception 'not boardable'/);
  assert.match(s, /'passenger_name', v_b\.passenger_name/);
  assert.match(s, /'seat_numbers', v_seats/);
  assert.match(s, /'ticket_code', 'BRK-' \|\|/);
});

test('S22-4 driver verify flow is server-first via driver_scan_board', () => {
  const s = read('js/app.js');
  assert.match(s, /tmCall\('driver_scan_board', \{ p_booking: b\.tableAppId \|\| b\.id, p_check: p && p\.check \? p\.check : null \}/);
  assert.match(s, /v\.server && v\.server\.duplicate \? 'سبق تأكيد صعود هذا الراكب بالمسح'/);
  assert.match(s, /سُجّل رسمياً في النظام/);
});

test('S22-5 passenger: ONE prominent ticket button + big QR ticket screen', () => {
  const s = read('js/app.js');
  assert.match(s, /class="btn ticket-open-btn" onclick="A\.openTicket\('\$\{b\.id\}'\)">🎫 إظهار التذكرة — امسح الـ QR عند الصعود<\/button>/);
  assert.ok(!s.includes('>🎫 التذكرة</button>'), 'the old small row button must be gone');
  assert.match(s, /window\.BARQ_QR\.svg\(ticketPayload\(b\), 9\)/);
  const css = read('css/style.css');
  assert.match(css, /\.ticket-qr svg\{max-width:320px/);
  assert.match(css, /\.ticket-open-btn\{width:100%/);
});

test('S22-6 payload format unchanged (existing tickets stay valid)', () => {
  const s = read('js/app.js');
  assert.match(s, /return 'BARQ1\.' \+ b\.id \+ '\.' \+ \(b\.tripId \|\| '-'\) \+ '\.' \+ ticketCheckOf\(b\);/);
});
