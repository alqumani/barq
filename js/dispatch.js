/* BARQ Smart Dispatch — rule-based, testable. Browser: window.BARQ_DISPATCH / Node: module.exports */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BARQ_DISPATCH = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function minutesDiff(a, b) { // absolute minutes between two ISO/datetime strings
    const ta = new Date(a).getTime(), tb = new Date(b).getTime();
    if (isNaN(ta) || isNaN(tb)) return 9999;
    return Math.abs(ta - tb) / 60000;
  }

  /**
   * driver: {id, verification:'approved'|..., subscriptionActive:bool, accepting:bool,
   *          baseCenterId, zonesServed:[zoneId], routes:[{fromId,toId}], availableSeats, nextTripTime}
   * request:{fromId,toId,datetime,seats,pickupZoneId}
   */
  function scoreDriver(driver, request) {
    const reasons = [];
    let score = 0;
    // Hard eligibility
    if (!driver) return { eligible:false, score:-Infinity, reasons:['لا يوجد سائق'] };
    if (driver.suspended) return { eligible:false, score:-Infinity, reasons:['حساب السائق موقوف من الإدارة'] };
    if (driver.verification !== 'approved') return { eligible:false, score:-Infinity, reasons:['سائق غير معتمد'] };
    if (!driver.subscriptionActive) return { eligible:false, score:-Infinity, reasons:['اشتراك غير فعّال'] };
    if (driver.accepting === false) return { eligible:false, score:-Infinity, reasons:['السائق لا يستقبل طلبات حالياً'] };
    if ((driver.availableSeats||0) < (request.seats||1)) return { eligible:false, score:-Infinity, reasons:['مقاعد غير كافية'] };

    // Route match (published route or serving the origin center)
    const routes = driver.routes || [];
    const exact = routes.some(r => (r.fromId===request.fromId && r.toId===request.toId) || (r.fromId===request.toId && r.toId===request.fromId));
    if (exact) { score += 50; reasons.push('تطابق مسار منشور +50'); }
    else if (driver.baseCenterId === request.fromId) { score += 30; reasons.push('السائق متمركز في مركز الانطلاق +30'); }
    else { score += 5; reasons.push('لا تطابق مسار مباشر +5'); }

    // Zone match (pickup zone served)
    if (request.pickupZoneId && (driver.zonesServed||[]).includes(request.pickupZoneId)) { score += 20; reasons.push('يخدم منطقة الاستلام +20'); }
    else if (!request.pickupZoneId && !request.pickupPathKey) { score += 10; reasons.push('استلام من المركز +10'); }

    // Locality match (v17 hierarchy): the driver picked this exact
    // محافظة|لواء|منطقة|حي path in his work areas — same +20 as a zone pick.
    // Scoring signal only; hard eligibility above is unchanged.
    if (request.pickupPathKey && (driver.localitiesServed||[]).includes(request.pickupPathKey)) { score += 20; reasons.push('يخدم حي/تجمع الاستلام +20'); }

    // Time proximity: closer scheduled time = better (max +20 within 30min, decays)
    if (driver.nextTripTime && request.datetime) {
      const diff = minutesDiff(driver.nextTripTime, request.datetime);
      const pts = Math.max(0, 20 - Math.floor(diff/30));
      score += pts; reasons.push(`قرب الموعد (${Math.round(diff)} دقيقة) +${pts}`);
    } else { score += 5; reasons.push('لا موعد مجدول متعارض +5'); }

    // Seat efficiency: fewer wasted seats slightly better
    const waste = (driver.availableSeats||0) - (request.seats||1);
    const seatPts = Math.max(0, 10 - waste*2);
    score += seatPts; reasons.push(`كفاءة المقاعد +${seatPts}`);

    // Rating bonus if present
    if (driver.rating) { const rp = Math.round((driver.rating-3)*2); if (rp>0){ score+=rp; reasons.push(`تقييم السائق +${rp}`);} }

    return { eligible:true, score, reasons };
  }

  function rankDrivers(drivers, request, excludeIds) {
    const excluded = new Set(excludeIds||[]);
    return (drivers||[])
      .filter(d => !excluded.has(d.id))
      .map(d => ({ driver:d, ...scoreDriver(d, request) }))
      .filter(r => r.eligible)
      .sort((a,b) => b.score - a.score);
  }

  function assignBest(drivers, request, excludeIds) {
    const ranked = rankDrivers(drivers, request, excludeIds);
    return ranked.length ? ranked[0] : null;
  }

  // Reassignment after reject/timeout: exclude already-tried drivers, pick next best
  function reassign(drivers, request, rejectedIds) {
    return assignBest(drivers, request, rejectedIds||[]);
  }

  return { scoreDriver, rankDrivers, assignBest, reassign, minutesDiff };
});
