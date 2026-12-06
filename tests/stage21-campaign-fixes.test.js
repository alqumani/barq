// Stage 21 — E2E campaign fixes (2026-12-06). Static pins for the two
// server deltas; the live retest evidence lives in TEST_RESULTS §61.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('S21-1 cancel_booking ownership check is NULL-safe (21-a)', () => {
  const s = read('backend/stage21/sections/s1-cancel-booking-null-guard.sql');
  assert.match(s, /passenger_id is distinct from v_uid and v_b\.driver_id is distinct from v_uid/);
  assert.ok(!/passenger_id <> v_uid and v_b\.driver_id <> v_uid/.test(s), 'old NULL-unsafe check must be gone');
});

test('S21-2 accept_booking carries the conflict guard at both accept paths (21-b)', () => {
  const s = read('backend/stage21/sections/s2-accept-booking-conflict-guard.sql');
  const blocks = s.split("raise exception 'conflicting booking'").length - 1;
  assert.equal(blocks, 2, 'guard must be inserted before both accept UPDATE paths');
  assert.match(s, /b2\.status in \('accepted', 'assigned', 'boarded'\)/);
  assert.match(s, /t\.status in \('open', 'full'\)/);
  assert.match(s, /< 3600\)/);
});

test('S21-4 publish_trip carries the mirror conflict guard (21-c)', () => {
  const s = read('backend/stage21/sections/s3-publish-trip-conflict-guard.sql');
  assert.match(s, /raise exception 'conflicting trip'/);
  assert.match(s, /b2\.trip_id is null/);
  assert.match(s, /to_trip_tz\(p_trip_at\)/);
});

test('S21-5 published_trips vehicle join follows driver_profiles (21-d)', () => {
  const s = read('backend/stage21/sections/s4-published-trips-vehicle-join.sql');
  assert.match(s, /left join public\.vehicles v on v\.id = dp\.vehicle_id/);
  assert.ok(!/v\.id = t\.vehicle_id/.test(s), 'the never-populated trips.vehicle_id join must be gone');
});

test('S21-6 board badge denominator is the trip seat total, not vehicle capacity (F5)', () => {
  const s = read('js/app.js');
  assert.ok(!s.includes('من ${t.vehicleCapacity}'), 'no badge may divide by vehicleCapacity');
  assert.ok(s.includes('من ${(t.bookedSeats||0)+(t.availableSeats||0)}'));
});

test('S21-7 FAVORITES_MAX is declared (the dead favorites screen, F7)', () => {
  const s = read('js/app.js');
  assert.match(s, /const FAVORITES_MAX = 10;/);
});

test('S21-3 both functions keep their revoke/grant hardening', () => {
  for (const f of ['backend/stage21/sections/s1-cancel-booking-null-guard.sql', 'backend/stage21/sections/s2-accept-booking-conflict-guard.sql']) {
    const s = read(f);
    assert.match(s, /revoke all on function public\.(cancel_booking|accept_booking)\(text\) from public, anon;/);
    assert.match(s, /grant execute on function public\.(cancel_booking|accept_booking)\(text\) to authenticated;/);
  }
});
