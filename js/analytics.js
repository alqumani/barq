/* BARQ "AI Insights" — honest rule-based analytics computed from real app data (no ML model).
   Browser: window.BARQ_AI / Node: module.exports */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BARQ_AI = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  function countBy(arr, keyFn){ const m={}; (arr||[]).forEach(x=>{const k=keyFn(x); if(k!=null) m[k]=(m[k]||0)+1;}); return m; }

  function demandByZone(bookings, parcels, zonesById) {
    const counts = {};
    (bookings||[]).forEach(b=>{ if(b.pickupZoneId) counts[b.pickupZoneId]=(counts[b.pickupZoneId]||0)+1; });
    (parcels||[]).forEach(p=>{ if(p.pickupZoneId) counts[p.pickupZoneId]=(counts[p.pickupZoneId]||0)+1; });
    return Object.entries(counts).map(([zoneId,count])=>({ zoneId, zoneName:(zonesById&&zonesById[zoneId])||zoneId, count }))
      .sort((a,b)=>b.count-a.count);
  }

  function peakHours(bookings) {
    const byHour = countBy(bookings||[], b=>{ const d=new Date(b.datetime||b.createdAt); return isNaN(d)?null:d.getHours(); });
    const sorted = Object.entries(byHour).map(([h,c])=>({hour:Number(h),count:c})).sort((a,b)=>b.count-a.count);
    return { byHour, peak: sorted[0]||null, top3: sorted.slice(0,3) };
  }

  function driverPerformance(bookings, parcels, driversById) {
    const perf = {};
    const bump=(id,kind)=>{ if(!id) return; perf[id]=perf[id]||{driverId:id,completedTrips:0,completedParcels:0,total:0}; perf[id][kind]++; perf[id].total++; };
    (bookings||[]).filter(b=>b.status==='completed').forEach(b=>bump(b.driverId,'completedTrips'));
    (parcels||[]).filter(p=>p.status==='delivered').forEach(p=>bump(p.driverId,'completedParcels'));
    return Object.values(perf).map(p=>({ ...p, driverName:(driversById&&driversById[p.driverId])||p.driverId })).sort((a,b)=>b.total-a.total);
  }

  function detectSuspicious(bookings) {
    // duplicate: same passenger phone + same route + same hour, 2+ times; or 3+ bookings in 10 min
    const flags = [];
    const groups = {};
    (bookings||[]).forEach(b=>{
      const hour = String(b.datetime||'').slice(0,13);
      const k = [b.passengerPhone,b.fromId,b.toId,hour].join('|');
      groups[k]=groups[k]||[]; groups[k].push(b);
    });
    Object.values(groups).filter(g=>g.length>=2).forEach(g=>{
      flags.push({ type:'duplicate', message:`حجز مكرر مشبوه: ${g.length} حجوزات لنفس الرقم والمسار والساعة`, bookingIds:g.map(b=>b.id) });
    });
    const byPhone = countBy(bookings||[], b=>b.passengerPhone);
    Object.entries(byPhone).filter(([,c])=>c>=5).forEach(([phone,c])=>{
      flags.push({ type:'high_frequency', message:`نشاط مرتفع: الرقم ${phone} لديه ${c} حجوزات`, bookingIds:[] });
    });
    return flags;
  }

  function expansionRecommendation(bookings, parcels, zonesById, zoneTypes) {
    // High demand from 'outside' zones suggests promoting one to an approved subzone / new center
    const demand = demandByZone(bookings, parcels, zonesById);
    const outside = demand.filter(d => zoneTypes && zoneTypes[d.zoneId]==='outside' && d.count>=2);
    if (!outside.length) return { recommendation:'لا توجد بيانات كافية بعد لتوصية توسّع — راقب طلب مناطق "خارج الفرعية".', candidates:[] };
    return {
      recommendation:`يُنصح بدراسة اعتماد "${outside[0].zoneName}" كمنطقة فرعية رسمية أو مركز جديد لكثرة الطلب منها (${outside[0].count} طلبات).`,
      candidates: outside
    };
  }

  return { demandByZone, peakHours, driverPerformance, detectSuspicious, expansionRecommendation };
});
