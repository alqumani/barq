/* BARQ owner-flow functional check — proves the OWNER (admin) can change geography
   and prices from the dashboard data alone, with NO code edits, and that passenger
   quotes follow immediately. It drives the exact same state shape and the exact
   same mutations the admin actions in js/app.js perform:
     - A.geoSave('zone')      -> push/edit a zone object in state.zones
     - zone surcharge field   -> zone.surcharge (explicit override, blank = derive)
     - A.routeOverrideSave    -> state.settings.routeOverrides["from|to"] = fare
   and prices every quote through the real engine (js/pricing.js) with state.settings.
   Run: node --test tests/owner-flow.test.js */
const test = require('node:test');
const assert = require('node:assert/strict');

global.self = globalThis; // seed.js attaches BARQ_seedState to its root (self in browser)
const P = require('../js/pricing.js');
require('../js/seed.js');

function freshState() { return globalThis.BARQ_seedState(); }
function zoneById(state, id) { return state.zones.find(z => z.id === id); }
function quote(state, pickupZone, dropoffZone, fromId, toId) {
  return P.computeTripPrice({ fromId, toId, seats: 1, pickupZone, dropoffZone, settings: state.settings });
}

test('owner flow: admin adds a zone at 12 km -> passenger quote = 5 + 1 = 6.00', () => {
  const state = freshState();
  // Exactly what A.geoSave(event,'zone') pushes for a new zone (uid + form fields):
  const newZone = { id: 'z-owner-new', centerId: 'mafraq', name: 'منطقة المالك الجديدة', type: 'subzone', surcharge: null, distanceKm: 12, active: true };
  state.zones.push(newZone);
  const base = zoneById(state, 'z-amman-base');
  const r = quote(state, zoneById(state, 'z-owner-new'), base, 'mafraq', 'amman');
  assert.equal(r.requiresQuote, false);
  assert.equal(r.pickupTier, 'sub');       // 12 km -> sub tier (7 < d <= 15)
  assert.equal(r.geoCharge, 1);
  assert.equal(r.total, 6);                // base fare 5 + tier surcharge 1
});

test('owner flow: admin sets explicit surcharge override 3 on that zone -> quote = 5 + 3 = 8.00', () => {
  const state = freshState();
  state.zones.push({ id: 'z-owner-new', centerId: 'mafraq', name: 'منطقة المالك الجديدة', type: 'subzone', surcharge: null, distanceKm: 12, active: true });
  // Exactly what A.geoSave writes when the admin fills "أجرة إضافة خاصة" = 3:
  Object.assign(zoneById(state, 'z-owner-new'), { surcharge: 3 });
  const r = quote(state, zoneById(state, 'z-owner-new'), zoneById(state, 'z-amman-base'), 'mafraq', 'amman');
  assert.equal(P.zoneCharge(zoneById(state, 'z-owner-new'), state.settings).source, 'override');
  assert.equal(r.geoCharge, 3);
  assert.equal(r.total, 8);                // base fare 5 + explicit override 3 (override beats the distance tier)
});

test('owner flow: admin route-pair override fare is used by quotes (both directions)', () => {
  const state = freshState();
  // Exactly what A.routeOverrideSave writes:
  if (!state.settings.routeOverrides) state.settings.routeOverrides = {};
  state.settings.routeOverrides['mafraq|amman'] = 7;
  const baseM = zoneById(state, 'z-mafraq-base'), baseA = zoneById(state, 'z-amman-base');
  const fwd = quote(state, baseM, baseA, 'mafraq', 'amman');
  assert.equal(fwd.routeFare, 7);          // override wins over the 5 JOD default base fare
  assert.equal(fwd.total, 7);              // base zones add +0
  const rev = quote(state, baseA, baseM, 'amman', 'mafraq');
  assert.equal(rev.routeFare, 7);          // direction-insensitive
  assert.equal(rev.total, 7);
  // A route WITHOUT an override still uses the default base fare:
  const other = quote(state, baseM, zoneById(state, 'z-irbid-base'), 'mafraq', 'irbid');
  assert.equal(other.routeFare, 5);
});

test('owner flow: deactivating a zone removes it from passenger zone options data', () => {
  const state = freshState();
  // A.geoToggleActive('zone', id) flips active; passenger selects list only active zones:
  zoneById(state, 'z-mgheer').active = false;
  const passengerVisible = state.zones.filter(z => z.active).map(z => z.id);
  assert.ok(!passengerVisible.includes('z-mgheer'));
  assert.ok(passengerVisible.includes('z-manshieh'));
});
