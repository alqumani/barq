/* BARQ tests — node:test, zero dependencies. Run: node --test tests/ */
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../js/pricing.js');
const D = require('../js/dispatch.js');
const AI = require('../js/analytics.js');

const S = { ...P.DEFAULT_SETTINGS }; // base 5, sub +1, outside +2, mode per_pickup_only
const baseZone = { id:'z-amman', type:'base' };
const subZone  = { id:'z-mgheer', type:'subzone' };
const outZone  = { id:'z-far', type:'outside' };

test('pricing: base fare, no geo surcharge', () => {
  const r = P.computeTripPrice({ fromId:'amman', toId:'mafraq', seats:1, pickupZone:baseZone, dropoffZone:baseZone, settings:S });
  assert.equal(r.routeFare, 5); assert.equal(r.geoCharge, 0); assert.equal(r.total, 5);
});
test('pricing: subzone pickup adds +1', () => {
  const r = P.computeTripPrice({ fromId:'mafraq', toId:'amman', seats:1, pickupZone:subZone, settings:S });
  assert.equal(r.geoCharge, 1); assert.equal(r.total, 6);
});
test('pricing: outside pickup adds +2', () => {
  const r = P.computeTripPrice({ fromId:'mafraq', toId:'amman', seats:1, pickupZone:outZone, settings:S });
  assert.equal(r.geoCharge, 2); assert.equal(r.total, 7);
});
test('pricing: per-zone custom surcharge overrides default', () => {
  const r = P.computeTripPrice({ fromId:'a', toId:'b', seats:1, pickupZone:{type:'subzone', surcharge:1.5}, settings:S });
  assert.equal(r.geoCharge, 1.5);
});
test('geo mode per_endpoint charges pickup+dropoff', () => {
  const s = { ...S, geoMode:'per_endpoint' };
  const r = P.computeTripPrice({ fromId:'a', toId:'b', seats:1, pickupZone:subZone, dropoffZone:outZone, settings:s });
  assert.equal(r.geoCharge, 3); assert.equal(r.total, 8);
});
test('geo mode once_per_trip charges highest once', () => {
  const s = { ...S, geoMode:'once_per_trip' };
  const r = P.computeTripPrice({ fromId:'a', toId:'b', seats:1, pickupZone:subZone, dropoffZone:outZone, settings:s });
  assert.equal(r.geoCharge, 2); assert.equal(r.total, 7);
});
test('geo mode per_pickup_only ignores dropoff', () => {
  const r = P.computeTripPrice({ fromId:'a', toId:'b', seats:1, pickupZone:baseZone, dropoffZone:outZone, settings:S });
  assert.equal(r.geoCharge, 0);
});
test('pricing: seats multiply route fare; route override respected (direction-insensitive)', () => {
  const s = { ...S, routeOverrides:{ 'amman|irbid': 7 } };
  const r = P.computeTripPrice({ fromId:'irbid', toId:'amman', seats:2, pickupZone:baseZone, settings:s });
  assert.equal(r.routeFare, 7); assert.equal(r.total, 14);
});
test('parcel pricing: size factor + weight surcharge', () => {
  const small = P.computeParcelPrice({ fromId:'a', toId:'b', size:'small', weightKg:2, settings:S });
  assert.equal(small.total, 5);
  const large = P.computeParcelPrice({ fromId:'a', toId:'b', size:'large', weightKg:12, settings:S });
  assert.equal(large.base, 11.25); assert.equal(large.weightSurcharge, 2); assert.equal(large.total, 13.25);
});
test('settings: platform DUES CliQ aliases default to ALQUMANI / ALQUMANI1 (driver->platform only, never passenger-facing)', () => {
  // Owner model (corrected 2026-12-04): these aliases receive DRIVERS' dues transfers only.
  // Passengers pay their own driver (cash or the driver's own driverCliqAlias) — the platform
  // aliases must never be used as a passenger payment target.
  assert.equal(P.DEFAULT_SETTINGS.cliqAlias, 'ALQUMANI');
  assert.equal(P.DEFAULT_SETTINGS.cliqAliasAlt, 'ALQUMANI1');
  assert.equal(P.DEFAULT_SETTINGS.cliqAccountName, '');
});
test('waNumber: Jordanian numbers normalised to international format for wa.me/tel links', () => {
  assert.equal(P.waNumber('0771111111'), '962771111111');        // local format: strip leading 0 -> 962
  assert.equal(P.waNumber('0785555555'), '962785555555');
  assert.equal(P.waNumber('+962 77 111 1111'), '962771111111'); // already international, spaces stripped
  assert.equal(P.waNumber('00962771111111'), '962771111111');    // 00 prefix removed
  assert.equal(P.waNumber('962771111111'), '962771111111');      // already normalised
  assert.equal(P.waNumber('771111111'), '962771111111');         // bare 9-digit mobile starting with 7
  assert.equal(P.waNumber('077-111-1111'), '962771111111');      // punctuation stripped
  assert.equal(P.waNumber(''), '');
  assert.equal(P.waNumber(null), '');
});
test('distance tiers: boundaries 7/15/30 (owner policy 2026-12-04)', () => {
  // d <= 7 -> base +0 (covered by the 5 JOD fare)
  assert.deepEqual(P.tierForDistance(7, S),   { tier:'base',  surcharge:0, requiresQuote:false, distanceKm:7 });
  assert.equal(P.tierForDistance(0, S).tier, 'base');
  // 7 < d <= 15 -> sub +1
  assert.deepEqual(P.tierForDistance(7.5, S), { tier:'sub',   surcharge:1, requiresQuote:false, distanceKm:7.5 });
  assert.equal(P.tierForDistance(15, S).tier, 'sub'); assert.equal(P.tierForDistance(15, S).surcharge, 1);
  // 15 < d <= 30 -> outer +2
  assert.deepEqual(P.tierForDistance(15.5, S),{ tier:'outer', surcharge:2, requiresQuote:false, distanceKm:15.5 });
  assert.equal(P.tierForDistance(30, S).tier, 'outer'); assert.equal(P.tierForDistance(30, S).surcharge, 2);
  // d > 30 -> custom: requiresQuote, surcharge null — never an automatic price
  const c = P.tierForDistance(30.5, S);
  assert.equal(c.tier, 'custom'); assert.equal(c.surcharge, null); assert.equal(c.requiresQuote, true);
  // surchargeForDistance exposes the same contract
  assert.equal(P.surchargeForDistance(13, S).surcharge, 1);
  assert.equal(P.surchargeForDistance(45, S).requiresQuote, true);
  // unknown distance -> no tier (caller falls back to zone-type defaults)
  assert.equal(P.tierForDistance(null, S).tier, null);
  assert.equal(P.tierForDistance(undefined, S).requiresQuote, false);
  // boundaries/surcharges are configurable from settings
  const custom = { ...S, distanceTiers:{ baseMaxKm:5, subMaxKm:10, outerMaxKm:20, baseSurcharge:0, subSurcharge:1.5, outerSurcharge:3 } };
  assert.equal(P.tierForDistance(6, custom).tier, 'sub'); assert.equal(P.tierForDistance(6, custom).surcharge, 1.5);
  assert.equal(P.tierForDistance(21, custom).requiresQuote, true);
});
test('pricing: zone surcharge derived from distanceKm (مغير السرحان ~13 km = sub +1)', () => {
  const mgheer = { id:'z-mgheer', type:'subzone', distanceKm:13 };
  assert.equal(P.zoneSurcharge(mgheer, S), 1);
  const r = P.computeTripPrice({ fromId:'mafraq', toId:'amman', seats:1, pickupZone:mgheer, dropoffZone:{type:'base', distanceKm:0}, settings:S });
  assert.equal(r.geoCharge, 1); assert.equal(r.total, 6); assert.equal(r.pickupTier, 'sub'); assert.equal(r.requiresQuote, false);
  const far = { id:'z-far2', type:'outside', distanceKm:27 };
  assert.equal(P.zoneSurcharge(far, S), 2);
  // distance wins over the type default: a 'subzone' typed zone at 27 km is outer (+2)
  assert.equal(P.zoneSurcharge({ type:'subzone', distanceKm:27 }, S), 2);
  // explicit per-zone override still wins over distance
  assert.equal(P.zoneSurcharge({ type:'subzone', distanceKm:27, surcharge:1.5 }, S), 1.5);
  assert.equal(P.zoneSurcharge({ type:'outside', distanceKm:45, surcharge:3 }, S), 3); // override wins even in the custom range
  // no distanceKm -> type defaults unchanged (fallback)
  assert.equal(P.zoneSurcharge({ type:'subzone' }, S), 1);
  assert.equal(P.zoneSurcharge({ type:'outside' }, S), 2);
});
test('pricing: >30 km endpoint requiresQuote — total is null, never invented', () => {
  const farZone = { id:'z-remote', type:'outside', distanceKm:35 };
  const r = P.computeTripPrice({ fromId:'mafraq', toId:'amman', seats:1, pickupZone:farZone, dropoffZone:baseZone, settings:S });
  assert.equal(r.requiresQuote, true);
  assert.equal(r.total, null);
  assert.equal(r.geoCharge, null);
  // either endpoint triggers it (dropoff side too)
  const r2 = P.computeTripPrice({ fromId:'mafraq', toId:'amman', seats:2, pickupZone:baseZone, dropoffZone:farZone, settings:S });
  assert.equal(r2.requiresQuote, true); assert.equal(r2.total, null);
  // geo charge itself is flagged, with no numeric total
  const g = P.computeGeoCharge(farZone, baseZone, S);
  assert.equal(g.requiresQuote, true); assert.equal(g.total, null);
  // zoneSurcharge for a custom-tier zone is null (no automatic surcharge)
  assert.equal(P.zoneSurcharge(farZone, S), null);
});
test('commission: 0.50 per completed passenger and per parcel', () => {
  assert.equal(P.commissionFor('passenger', 1, S), 0.5);
  assert.equal(P.commissionFor('passenger', 4, S), 2);
  assert.equal(P.commissionFor('parcel', 1, S), 0.5);
  assert.equal(P.commissionFor('parcel', 3, S), 1.5);
});
test('capacity: overbooking prevented, hard max 4', () => {
  const trip = { vehicleCapacity: 7, bookedSeats: 3, availableSeats: 4 }; // legal cap still 4
  assert.equal(P.canBookSeats(trip, 1).ok, true);
  assert.equal(P.canBookSeats(trip, 2).ok, false);
  const t2 = { vehicleCapacity: 4, bookedSeats: 4, availableSeats: 0 };
  assert.equal(P.canBookSeats(t2, 1).ok, false);
  const t3 = { vehicleCapacity: 3, bookedSeats: 0, availableSeats: 3 };
  assert.equal(P.canBookSeats(t3, 4).ok, false);
  assert.equal(P.canBookSeats(t3, 3).ok, true);
});
test('prohibited parcel rejected, normal parcel ok', () => {
  const bad = P.validateParcelDescription('صندوق فيه أسلحة قديمة');
  assert.equal(bad.ok, false); assert.ok(bad.matched.length >= 1);
  const bad2 = P.validateParcelDescription('مواد قابلة للاشتعال');
  assert.equal(bad2.ok, false);
  const ok = P.validateParcelDescription('ملابس وكتب');
  assert.equal(ok.ok, true);
});
test('price snapshot immutable after settings change', () => {
  const price = P.computeTripPrice({ fromId:'a', toId:'b', seats:1, pickupZone:subZone, settings:S });
  const snap = P.createPriceSnapshot(price);
  assert.equal(snap.total, 6);
  assert.ok(Object.isFrozen(snap));
  assert.throws(() => { 'use strict'; snap.total = 999; }, TypeError);
  const newPrice = P.computeTripPrice({ fromId:'a', toId:'b', seats:1, pickupZone:subZone, settings:{...S, baseFare: 99} });
  assert.equal(newPrice.total, 100);
  assert.equal(snap.total, 6); // snapshot unaffected
});

const drivers = [
  { id:'d1', verification:'approved', subscriptionActive:true, accepting:true, baseCenterId:'mafraq', zonesServed:['z-mgheer'], routes:[{fromId:'mafraq',toId:'amman'}], availableSeats:3, nextTripTime:'2026-12-05T08:10:00', rating:4.8 },
  { id:'d2', verification:'approved', subscriptionActive:true, accepting:true, baseCenterId:'amman', zonesServed:[], routes:[], availableSeats:4, nextTripTime:'2026-12-05T12:00:00', rating:4.0 },
  { id:'d3', verification:'pending', subscriptionActive:true, accepting:true, baseCenterId:'mafraq', zonesServed:['z-mgheer'], routes:[{fromId:'mafraq',toId:'amman'}], availableSeats:4 },
  { id:'d4', verification:'approved', subscriptionActive:false, accepting:true, baseCenterId:'mafraq', zonesServed:[], routes:[{fromId:'mafraq',toId:'amman'}], availableSeats:4 },
];
const req = { fromId:'mafraq', toId:'amman', datetime:'2026-12-05T08:00:00', seats:2, pickupZoneId:'z-mgheer' };

test('dispatch: best driver is route+zone matched approved driver', () => {
  const best = D.assignBest(drivers, req);
  assert.ok(best); assert.equal(best.driver.id, 'd1');
});
test('dispatch: unapproved / unsubscribed drivers are ineligible', () => {
  const ranked = D.rankDrivers(drivers, req);
  const ids = ranked.map(r=>r.driver.id);
  assert.ok(!ids.includes('d3')); assert.ok(!ids.includes('d4'));
});
test('dispatch: reassignment after rejection picks next driver', () => {
  const next = D.reassign(drivers, req, ['d1']);
  assert.ok(next); assert.equal(next.driver.id, 'd2');
  const none = D.reassign(drivers, req, ['d1','d2']);
  assert.equal(none, null);
});
test('dispatch: insufficient seats makes driver ineligible', () => {
  const r = D.scoreDriver({ ...drivers[0], availableSeats:1 }, req);
  assert.equal(r.eligible, false);
});
test('analytics: suspicious duplicate detection + peak hours', () => {
  const bookings = [
    { id:'b1', passengerPhone:'0790000000', fromId:'a', toId:'b', datetime:'2026-12-05T08:00:00' },
    { id:'b2', passengerPhone:'0790000000', fromId:'a', toId:'b', datetime:'2026-12-05T08:30:00' },
    { id:'b3', passengerPhone:'0781111111', fromId:'a', toId:'c', datetime:'2026-12-05T09:00:00' },
  ];
  const flags = AI.detectSuspicious(bookings);
  assert.ok(flags.some(f=>f.type==='duplicate'));
  const peak = AI.peakHours(bookings);
  assert.equal(peak.peak.hour, 8);
});
