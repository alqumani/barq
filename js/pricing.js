/* BARQ Pricing Engine — pure JS, works in browser (window.BARQ_PRICING) and Node (module.exports) */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BARQ_PRICING = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULT_SETTINGS = {
    baseFare: 5,                 // JOD, default route fare
    subzoneSurcharge: 1,         // JOD
    outsideSurcharge: 2,         // JOD
    geoMode: 'per_pickup_only',  // 'per_pickup_only' | 'per_endpoint' | 'once_per_trip'
    commissionPerPassenger: 0.5, // JOD per completed passenger
    commissionPerParcel: 0.5,    // JOD per completed parcel
    commissionCollection: 'subscription_deduction', // 'subscription_deduction'|'cash_settlement'|'per_trip'
    subscriptionPrice: 10,       // JOD / month
    // Loyalty points (owner v23 package, 2026-12-05): awarded to PASSENGERS only —
    // welcomePoints once at registration, pointsPerTrip once per completed passenger
    // booking. Admin-editable in «إعدادات التسعير والنقاط». NO redemption yet —
    // points are earn-and-display only (the owner's free-trip idea is future work).
    welcomePoints: 10,           // points granted once on new account registration
    pointsPerTrip: 1,            // points granted per completed passenger booking
    // Departure-board viability (owner v25 package, 2026-12-05): a published trip
    // is badged «رحلة مؤكدة الانطلاق» once its booked seats reach this minimum —
    // below it the board honestly shows «بانتظار اكتمال الحجز». Admin-editable in
    // «إعدادات التسعير والنقاط» (validated >= 1).
    viabilityMinSeats: 2,        // booked seats at/above which a published trip counts as confirmed to run
    // PRD Phase 1 (v41, Stage 9 — backend/stage9): platform behaviour
    // switches, all admin-editable in «إعدادات التسعير والنقاط» and all
    // enforced SERVER-side (these client copies only drive display +
    // form limits; the settings row is authoritative).
    maxPassengerSeats: 4,        // owner rule 2026-12-06: a BARQ vehicle carries at most this many PASSENGERS — a setting, never a hard-coded cap
    bookingMode: 'instant',      // 'instant' | 'driver_approval' — PRD §6.6: how a published-trip seat booking confirms
    bookingExpiryGraceMinutes: 60, // grace after trip time before the sweep expires a pool booking / marks no_show
    acceptanceTimeoutMinutes: 0, // PRD §28.8 hook: 0 = disabled (owner's value still open)
    // Whole-car private booking (v44, Stage 12 — backend/stage12): the flat
    // price a customer pays to book an ENTIRE car for himself (owner ruling
    // 2026-12-06: 15 JOD flat, NOT seats × fare). Admin-editable in
    // «إعدادات التسعير والنقاط»; the settings row is authoritative and
    // book_trip_private charges it server-side — this copy only drives display.
    privateBookingPrice: 15,     // JOD flat for a whole-car private booking
    faqItems: [],                // PRD §11.8: help FAQ content (settings JSON)
    onboardingSlides: [],        // PRD §11.1: the 3 intro slides for a brand-new user (settings JSON)
    // PLATFORM DUES CliQ (owner model, corrected 2026-12-04): these are the ADMIN/PLATFORM aliases.
    // Drivers transfer their DUES (commissions + subscriptions) TO the platform here.
    // They appear ONLY on the driver's dues screen and in admin — NEVER on any passenger screen.
    // Passengers pay their own driver directly (cash, or CliQ to the DRIVER's own alias — driver.driverCliqAlias).
    cliqAlias: 'ALQUMANI',       // Platform dues CliQ alias (primary) — provided by owner 2026-12-04; NOT the association alias
    cliqAliasAlt: 'ALQUMANI1',   // Platform dues CliQ alias (alternative) — provided by owner 2026-12-04; either alias can receive drivers' dues transfers
    cliqAccountName: '',         // Platform account name shown to DRIVERS alongside the dues aliases — set by admin; EMPTY by default
    parcelSizeFactors: { small: 1, medium: 1.5, large: 2.25 },
    routeOverrides: {},          // { "fromId|toId": fare } — direction-insensitive
    // Distance-based geographic tiers (owner policy, 2026-12-04) — distance from the relevant center:
    //   d <= baseMaxKm (7)   -> tier 'base',  surcharge +0 (the 5 JOD fare covers the base center)
    //   d <= subMaxKm (15)   -> tier 'sub',   surcharge +1
    //   d <= outerMaxKm (30) -> tier 'outer', surcharge +2
    //   d >  outerMaxKm (30) -> tier 'custom': NO automatic surcharge/total — manual estimate
    //                           quote approved by admin is required before confirmation.
    distanceTiers: { baseMaxKm: 7, subMaxKm: 15, outerMaxKm: 30, baseSurcharge: 0, subSurcharge: 1, outerSurcharge: 2 }
  };

  const PROHIBITED_KEYWORDS = ['أسلحة','سلاح','مخدرات','متفجرات','مواد قابلة للاشتعال','قابلة للاشتعال','ذخيرة','كحول مهرب','أعضاء بشرية'];

  function round2(n){ return Math.round((Number(n)||0)*100)/100; }

  function getRouteFare(fromId, toId, settings) {
    const s = Object.assign({}, DEFAULT_SETTINGS, settings||{});
    const ov = s.routeOverrides || {};
    const a = ov[fromId+'|'+toId], b = ov[toId+'|'+fromId];
    if (a != null) return round2(a);
    if (b != null) return round2(b);
    return round2(s.baseFare);
  }

  function getDistanceTiers(settings) {
    const s = Object.assign({}, DEFAULT_SETTINGS, settings||{});
    return Object.assign({}, DEFAULT_SETTINGS.distanceTiers, s.distanceTiers||{});
  }

  // Distance tier for a distance (km) from the relevant center.
  // Returns { tier:'base'|'sub'|'outer'|'custom'|null, surcharge:number|null, requiresQuote:boolean, distanceKm }
  // 'custom' (d > outerMaxKm): surcharge is null and requiresQuote is true — never invent a price.
  // Unknown/invalid distance: tier null (caller falls back to zone-type defaults).
  function tierForDistance(km, settings) {
    if (km == null || km === '' || isNaN(Number(km))) return { tier:null, surcharge:null, requiresQuote:false, distanceKm:null };
    const d = Number(km);
    const t = getDistanceTiers(settings);
    if (d <= t.baseMaxKm)  return { tier:'base',  surcharge: round2(t.baseSurcharge),  requiresQuote:false, distanceKm:d };
    if (d <= t.subMaxKm)   return { tier:'sub',   surcharge: round2(t.subSurcharge),   requiresQuote:false, distanceKm:d };
    if (d <= t.outerMaxKm) return { tier:'outer', surcharge: round2(t.outerSurcharge), requiresQuote:false, distanceKm:d };
    return { tier:'custom', surcharge:null, requiresQuote:true, distanceKm:d };
  }

  // Same contract as tierForDistance — the surcharge view of the distance tiers.
  function surchargeForDistance(km, settings) { return tierForDistance(km, settings); }

  // Full charge info for one zone: { amount:number|null, requiresQuote:boolean, tier:string|null, source:'override'|'distance'|'type' }
  // An explicit per-zone override surcharge (zone.surcharge) always wins — even over the distance tiers.
  // Otherwise, when the zone carries distanceKm, the surcharge is derived from its distance tier.
  // Otherwise, fall back to the zone-type defaults (base 0 / subzone / outside from settings).
  function zoneCharge(zone, settings) {
    if (!zone) return { amount:0, requiresQuote:false, tier:'base', source:'type' };
    const s = Object.assign({}, DEFAULT_SETTINGS, settings||{});
    if (zone.surcharge != null && zone.surcharge !== '' && !isNaN(Number(zone.surcharge)))
      return { amount: round2(zone.surcharge), requiresQuote:false, tier:null, source:'override' };
    if (zone.distanceKm != null && zone.distanceKm !== '' && !isNaN(Number(zone.distanceKm))) {
      const t = tierForDistance(zone.distanceKm, s);
      return { amount: t.surcharge, requiresQuote: t.requiresQuote, tier: t.tier, source:'distance' };
    }
    if (zone.type === 'subzone') return { amount: round2(s.subzoneSurcharge), requiresQuote:false, tier:'sub', source:'type' };
    if (zone.type === 'outside') return { amount: round2(s.outsideSurcharge), requiresQuote:false, tier:'outer', source:'type' };
    return { amount:0, requiresQuote:false, tier:'base', source:'type' };
  }

  // zone: {type:'base'|'subzone'|'outside', surcharge?:number|null, distanceKm?:number|null}
  // Returns a number, or null when the zone is in the 'custom' (>30 km) tier and needs a quote.
  function zoneSurcharge(zone, settings) {
    return zoneCharge(zone, settings).amount;
  }

  function computeGeoCharge(pickupZone, dropoffZone, settings) {
    const s = Object.assign({}, DEFAULT_SETTINGS, settings||{});
    const pc = zoneCharge(pickupZone, s);
    const dc = zoneCharge(dropoffZone, s);
    const p = pc.amount, d = dc.amount;
    // If EITHER endpoint is in the custom (>30 km) tier, the whole price needs a manual
    // admin-approved quote — no automatic geo total is produced.
    if (pc.requiresQuote || dc.requiresQuote) {
      return { total: null, pickup: p, dropoff: d, mode: s.geoMode, requiresQuote: true,
               pickupTier: pc.tier, dropoffTier: dc.tier,
               detail: 'منطقة أبعد من 30 كم — تسعيرة تقديرية (تتطلب عرض سعر معتمداً من الإدارة)' };
    }
    let total = 0, detail = '';
    switch (s.geoMode) {
      case 'per_endpoint':
        total = p + d; detail = `رسوم مناطق الطرفين (استلام ${p} + تسليم ${d})`; break;
      case 'once_per_trip':
        total = Math.max(p, d); detail = `رسوم منطقة مرة واحدة للرحلة (الأعلى: ${total})`; break;
      case 'per_pickup_only':
      default:
        total = p; detail = `رسوم منطقة الاستلام فقط (${p})`; break;
    }
    return { total: round2(total), pickup: p, dropoff: d, mode: s.geoMode, requiresQuote: false,
             pickupTier: pc.tier, dropoffTier: dc.tier, detail };
  }

  function computeTripPrice(opts) {
    const s = Object.assign({}, DEFAULT_SETTINGS, opts.settings||{});
    const seats = Math.max(1, parseInt(opts.seats||1,10));
    const routeFare = getRouteFare(opts.fromId, opts.toId, s);
    const geo = computeGeoCharge(opts.pickupZone, opts.dropoffZone, s);
    const fareTotal = round2(routeFare * seats);
    if (geo.requiresQuote) {
      // Custom tier (>30 km at either endpoint): estimate-pending — total is null, never invented.
      return {
        kind:'trip', routeFare, seats, fareTotal,
        geoCharge: null, geoMode: geo.mode, geoDetail: geo.detail,
        pickupSurcharge: geo.pickup, dropoffSurcharge: geo.dropoff,
        pickupTier: geo.pickupTier, dropoffTier: geo.dropoffTier,
        total: null, requiresQuote: true, currency:'JOD',
        breakdown: [
          `أجرة المسار: ${routeFare} × ${seats} مقعد = ${fareTotal} د.أ`,
          geo.detail,
          'المجموع: غير محسوب تلقائياً — تسعيرة تقديرية تُعتمد من الإدارة قبل التأكيد'
        ]
      };
    }
    const total = round2(fareTotal + geo.total);
    return {
      kind:'trip', routeFare, seats, fareTotal,
      geoCharge: geo.total, geoMode: geo.mode, geoDetail: geo.detail,
      pickupSurcharge: geo.pickup, dropoffSurcharge: geo.dropoff,
      pickupTier: geo.pickupTier, dropoffTier: geo.dropoffTier,
      total, requiresQuote: false, currency:'JOD',
      breakdown: [
        `أجرة المسار: ${routeFare} × ${seats} مقعد = ${fareTotal} د.أ`,
        geo.detail + ` = ${geo.total} د.أ`,
        `المجموع: ${total} د.أ`
      ]
    };
  }

  function weightSurcharge(weightKg) {
    const w = Number(weightKg)||0;
    if (w > 20) return 3;
    if (w > 10) return 2;
    if (w > 5) return 1;
    return 0;
  }

  function computeParcelPrice(opts) {
    const s = Object.assign({}, DEFAULT_SETTINGS, opts.settings||{});
    const factors = Object.assign({}, DEFAULT_SETTINGS.parcelSizeFactors, s.parcelSizeFactors||{});
    const routeFare = getRouteFare(opts.fromId, opts.toId, s);
    const size = opts.size || 'small';
    const factor = factors[size] != null ? factors[size] : 1;
    const base = round2(routeFare * factor);
    const wSur = weightSurcharge(opts.weightKg);
    const total = round2(base + wSur);
    return {
      kind:'parcel', routeFare, size, sizeFactor: factor, base,
      weightKg: Number(opts.weightKg)||0, weightSurcharge: wSur,
      total, currency:'JOD',
      breakdown: [
        `أجرة المسار ${routeFare} × معامل الحجم (${size}: ${factor}) = ${base} د.أ`,
        `إضافة الوزن (${opts.weightKg||0} كغ): ${wSur} د.أ`,
        `المجموع: ${total} د.أ`
      ]
    };
  }

  function commissionFor(kind, count, settings) {
    const s = Object.assign({}, DEFAULT_SETTINGS, settings||{});
    const rate = kind === 'parcel' ? s.commissionPerParcel : s.commissionPerPassenger;
    return round2(rate * (count||1));
  }

  function validateParcelDescription(description) {
    const text = String(description||'');
    const matched = PROHIBITED_KEYWORDS.filter(k => text.includes(k));
    return { ok: matched.length === 0, matched };
  }

  // Capacity guard — used by UI and tests
  function canBookSeats(trip, requested) {
    const req = parseInt(requested,10);
    if (!trip || isNaN(req) || req < 1) return { ok:false, reason:'عدد مقاعد غير صالح' };
    const capacity = Math.min(4, parseInt(trip.vehicleCapacity||4,10)); // hard max 4 + legal vehicle capacity
    const booked = parseInt(trip.bookedSeats||0,10);
    const available = capacity - booked;
    // also respect published availableSeats if lower
    const published = trip.availableSeats != null ? parseInt(trip.availableSeats,10) : available;
    const effective = Math.min(available, published);
    if (req > effective) return { ok:false, reason:`المقاعد المتاحة ${effective} فقط`, available: effective };
    return { ok:true, available: effective };
  }

  // Immutable price snapshot: frozen deep copy — later admin price changes must NOT affect confirmed bookings
  function createPriceSnapshot(price) {
    const copy = JSON.parse(JSON.stringify(price));
    return Object.freeze(copy);
  }

  // Normalise a Jordanian phone number to international format for wa.me / tel: links.
  // 077xxxxxxx -> 96277xxxxxxx ; 00962... -> 962... ; +962 7x xxx xxxx -> 9627xxxxxxxx ; 7xxxxxxxx (9 digits) -> 9627xxxxxxxx
  function waNumber(phone) {
    let n = String(phone == null ? '' : phone).replace(/\D/g, '');
    if (n.startsWith('00')) n = n.slice(2);
    if (n.startsWith('962')) return n;
    if (n.startsWith('0')) return '962' + n.slice(1);
    if (n.length === 9 && n.startsWith('7')) return '962' + n;
    return n;
  }

  // Login identifier lookup (owner request 2026-12-04): the login form accepts EITHER
  // the account email OR its phone number, with the same password.
  // - Email: trimmed, case-insensitive exact match.
  // - Phone: both sides normalised through waNumber(), so the local Jordanian form
  //   (077xxxxxxx, with spaces/dashes) and the international form (96277xxxxxxx,
  //   +962 77 xxxx xxx, 00962...) are equivalent.
  // Returns the matching user object or null. Password checking stays with the caller.
  function findUserByIdentifier(users, identifier) {
    const raw = String(identifier == null ? '' : identifier).trim();
    if (!raw || !Array.isArray(users)) return null;
    const byEmail = users.find(u => String((u && u.email) || '').trim().toLowerCase() === raw.toLowerCase());
    if (byEmail) return byEmail;
    if (raw.indexOf('@') !== -1) return null; // looks like an email but matched none — never fall through to phone matching
    const target = waNumber(raw);
    if (!target) return null;
    return users.find(u => u && u.phone && waNumber(u.phone) === target) || null;
  }

  return { DEFAULT_SETTINGS, PROHIBITED_KEYWORDS, round2, getRouteFare, zoneSurcharge, zoneCharge,
           getDistanceTiers, tierForDistance, surchargeForDistance,
           computeGeoCharge, computeTripPrice, computeParcelPrice, weightSurcharge,
           commissionFor, validateParcelDescription, canBookSeats, createPriceSnapshot, waNumber,
           findUserByIdentifier };
});
