/* TEST FIXTURE ONLY — moved here in Stage 7 (v39, 2026-12-06).
   This file is the canonical demo seed the TEST SUITES run against
   (BARQ_seedState). It is NOT part of the app: the app has not loaded
   it since v38 (it is absent from index.html and from the service
   worker precache — both pinned by tests), and it must never be
   re-added to the app payload or referenced from js/. Edit it only
   as test data. */
/* BARQ seed data — clearly marked demo (تجريبية). Browser: window.BARQ_seedState() */
(function (root) {
  'use strict';
  function sub(startISO, months, price, founding) {
    const start = new Date(startISO); const end = new Date(start); end.setMonth(end.getMonth()+months);
    return { start: start.toISOString().slice(0,10), end: end.toISOString().slice(0,10),
             price: founding ? 0 : price, founding: !!founding, status:'active' };
  }
  root.BARQ_seedState = function () {
    const P = root.BARQ_PRICING;
    return {
      v: 1,
      settings: JSON.parse(JSON.stringify(P.DEFAULT_SETTINGS)),
      // lat/lng: governorate-center coordinates (Google Maps integration, 2026-12-04) —
      // used to centre pin pickers and to measure road distance from the center.
      centers: [
        { id:'mafraq', name:'المفرق', active:true, lat:32.3436, lng:36.2080 },
        { id:'amman', name:'عمّان', active:true, lat:31.9539, lng:35.9106 },
        { id:'zarqa', name:'الزرقاء', active:true, lat:32.0728, lng:36.0880 },
        { id:'irbid', name:'إربد', active:true, lat:32.5556, lng:35.8500 },
        { id:'ramtha', name:'الرمثا', active:true, lat:32.5594, lng:36.0069 },
        { id:'jerash', name:'جرش', active:true, lat:32.2728, lng:35.8964 },
        { id:'ajloun', name:'عجلون', active:true, lat:32.3326, lng:35.7517 }
      ],
      // distanceKm = approximate km from the zone's own center (demo/provisional values).
      // Tier derived from distance (owner policy 2026-12-04): <=7 base +0, <=15 sub +1, <=30 outer +2, >30 custom quote.
      zones: [
        { id:'z-mafraq-base', centerId:'mafraq', name:'مركز المفرق', type:'base', surcharge:null, distanceKm:0, active:true },
        { id:'z-mgheer', centerId:'mafraq', name:'مغير السرحان', type:'subzone', surcharge:null, distanceKm:13, active:true },
        { id:'z-manshieh', centerId:'mafraq', name:'المنشية', type:'subzone', surcharge:null, distanceKm:10, active:true },
        { id:'z-sama', centerId:'mafraq', name:'سما السرحان', type:'outside', surcharge:null, distanceKm:27, active:true },
        { id:'z-amman-base', centerId:'amman', name:'مركز عمّان (المحطة)', type:'base', surcharge:null, distanceKm:0, active:true },
        { id:'z-sweileh', centerId:'amman', name:'صويلح', type:'subzone', surcharge:null, distanceKm:9, active:true },
        { id:'z-markah', centerId:'amman', name:'ماركا', type:'subzone', surcharge:null, distanceKm:8, active:true },
        { id:'z-zarqa-base', centerId:'zarqa', name:'مركز الزرقاء', type:'base', surcharge:null, distanceKm:0, active:true },
        { id:'z-russeifa', centerId:'zarqa', name:'الرصيفة', type:'subzone', surcharge:null, distanceKm:12, active:true },
        { id:'z-irbid-base', centerId:'irbid', name:'مركز إربد', type:'base', surcharge:null, distanceKm:0, active:true },
        { id:'z-husun', centerId:'irbid', name:'الحصن', type:'subzone', surcharge:null, distanceKm:8, active:true },
        { id:'z-ramtha-base', centerId:'ramtha', name:'مركز الرمثا', type:'base', surcharge:null, distanceKm:0, active:true },
        { id:'z-jerash-base', centerId:'jerash', name:'مركز جرش', type:'base', surcharge:null, distanceKm:0, active:true },
        { id:'z-ajloun-base', centerId:'ajloun', name:'مركز عجلون', type:'base', surcharge:null, distanceKm:0, active:true },
        { id:'z-kufranja', centerId:'ajloun', name:'كفرنجة', type:'subzone', surcharge:null, distanceKm:14, active:true }
      ],
      users: [
        { id:'u-admin', name:'مدير النظام', email:'admin@barq.jo', password:'admin123', phone:'0790000000', role:'admin', driver:null },
        { id:'u-staff', name:'موظفة الدعم (صلاحيات محدودة)', email:'staff@barq.jo', password:'staff123', phone:'0790000010', role:'staff', driver:null },
        { id:'u-driver1', name:'أحمد السرحان', email:'driver@barq.jo', password:'driver123', phone:'0771111111', role:'user',
          driver:{ verification:'approved', baseCenterId:'mafraq', zonesServed:['z-mgheer','z-manshieh'], accepting:true, rating:4.8, driverCliqAlias:'DRIVER1', // demo alias — the driver's OWN CliQ, shown to HIS passengers after assignment (demo data)
            vehicle:{ make:'هيونداي إلنترا', plate:'20-12345', year:2019, capacity:4 },
            docs:{ idNumber:'9901012345', licenseNo:'L-1001', licenseExpiry:'2027-05-01', vehicleLicenseExpiry:'2027-03-01' },
            subscription: sub('2026-12-01', 1, 10, true) } },
        { id:'u-driver2', name:'محمد الخالدي', email:'driver2@barq.jo', password:'driver123', phone:'0772222222', role:'user',
          driver:{ verification:'approved', baseCenterId:'amman', zonesServed:['z-sweileh'], accepting:true, rating:4.5, driverCliqAlias:'MKHALDI', // demo alias
            vehicle:{ make:'كيا سيراتو', plate:'18-54321', year:2018, capacity:4 },
            docs:{ idNumber:'9902023456', licenseNo:'L-1002', licenseExpiry:'2026-12-20', vehicleLicenseExpiry:'2027-01-15' },
            subscription: sub('2026-11-20', 1, 10, false) } },
        { id:'u-driver3', name:'سامر حداد', email:'driver3@barq.jo', password:'driver123', phone:'0773333333', role:'user',
          driver:{ verification:'approved', baseCenterId:'irbid', zonesServed:['z-husun'], accepting:true, rating:4.2, driverCliqAlias:'SAMERH', // demo alias
            vehicle:{ make:'تويوتا كورولا', plate:'22-98765', year:2020, capacity:4 },
            docs:{ idNumber:'9903034567', licenseNo:'L-1003', licenseExpiry:'2027-08-01', vehicleLicenseExpiry:'2027-06-01' },
            subscription: sub('2026-12-02', 1, 10, true) } },
        { id:'u-driver4', name:'خالد العزام (قيد الاعتماد)', email:'driver4@barq.jo', password:'driver123', phone:'0774444444', role:'user',
          driver:{ verification:'pending', baseCenterId:'zarqa', zonesServed:[], accepting:false, rating:null, driverCliqAlias:'',
            vehicle:{ make:'نيسان صني', plate:'15-11111', year:2017, capacity:4 },
            docs:{ idNumber:'9904045678', licenseNo:'L-1004', licenseExpiry:'2027-02-01', vehicleLicenseExpiry:'2026-12-30' },
            subscription: null } },
        { id:'u-pass1', name:'ليان العمري', email:'passenger@barq.jo', password:'pass123', phone:'0785555555', role:'user', driver:null },
        { id:'u-pass2', name:'عمر النجار', email:'pass2@barq.jo', password:'pass123', phone:'0786666666', role:'user', driver:null }
      ],
      trips: [
        { id:'t1', driverId:'u-driver1', fromId:'mafraq', toId:'amman', datetime:'2026-12-05T08:00', vehicleCapacity:4, bookedSeats:1, availableSeats:3, status:'open', acceptsParcels:true, demo:true },
        { id:'t2', driverId:'u-driver2', fromId:'amman', toId:'irbid', datetime:'2026-12-05T09:30', vehicleCapacity:4, bookedSeats:0, availableSeats:4, status:'open', acceptsParcels:true, demo:true },
        { id:'t3', driverId:'u-driver3', fromId:'irbid', toId:'amman', datetime:'2026-12-05T07:15', vehicleCapacity:4, bookedSeats:2, availableSeats:2, status:'open', acceptsParcels:false, demo:true },
        { id:'t4', driverId:'u-driver1', fromId:'amman', toId:'mafraq', datetime:'2026-12-04T06:30', vehicleCapacity:4, bookedSeats:4, availableSeats:0, status:'done', acceptsParcels:true, demo:true }
      ],
      bookings: [
        { id:'b1', passengerId:'u-pass1', passengerName:'ليان العمري', passengerPhone:'0785555555', tripId:'t4', driverId:'u-driver1',
          fromId:'amman', toId:'mafraq', pickupZoneId:'z-amman-base', dropoffZoneId:'z-mafraq-base', pickupType:'center', pickupAddress:'',
          datetime:'2026-12-04T06:30', seats:1, status:'completed', paymentMethod:'cash', triedDriverIds:[],
          price_snapshot:{ total:5, routeFare:5, geoCharge:0 }, demo:true },
        { id:'b2', passengerId:'u-pass2', passengerName:'عمر النجار', passengerPhone:'0786666666', tripId:null, driverId:'u-driver1',
          fromId:'mafraq', toId:'amman', pickupZoneId:'z-mgheer', dropoffZoneId:'z-amman-base', pickupType:'door', pickupAddress:'مغير السرحان – الشارع الرئيسي، منزل 12',
          datetime:'2026-12-05T08:00', seats:2, status:'accepted', paymentMethod:'cash', triedDriverIds:[],
          price_snapshot:{ total:11, routeFare:5, geoCharge:1 }, demo:true },
        { id:'b3', passengerId:'u-pass1', passengerName:'ليان العمري', passengerPhone:'0785555555', tripId:'t1', driverId:'u-driver1',
          fromId:'mafraq', toId:'amman', pickupZoneId:'z-mafraq-base', dropoffZoneId:'z-amman-base', pickupType:'center', pickupAddress:'',
          datetime:'2026-12-05T08:00', seats:1, status:'accepted', paymentMethod:'cash', triedDriverIds:[],
          price_snapshot:{ total:5, routeFare:5, geoCharge:0 }, demo:true }
      ],
      parcels: [
        { id:'p1', senderId:'u-pass2', senderName:'عمر النجار', driverId:'u-driver1', fromId:'mafraq', toId:'amman',
          pickupZoneId:'z-mafraq-base', deliveryZoneId:'z-amman-base', size:'small', weightKg:2, description:'وثائق وأوراق رسمية', category:'وثائق', photoName:'', photo:'',
          recipientName:'سارة النجار', recipientPhone:'0797777777', status:'delivered',
          pickupProof:{ code:'4831', at:'2026-12-03T09:05' }, deliveryProof:{ code:'4831', at:'2026-12-03T11:20' },
          price_snapshot:{ total:5 }, demo:true },
        { id:'p2', senderId:'u-pass1', senderName:'ليان العمري', driverId:null, fromId:'amman', toId:'jerash',
          pickupZoneId:'z-sweileh', deliveryZoneId:'z-jerash-base', size:'medium', weightKg:6, description:'علبة هدايا وملابس', category:'طرد عام', photoName:'parcel.jpg', photo:'',
          recipientName:'منى العمري', recipientPhone:'0798888888', status:'pending', pickupProof:null, deliveryProof:null,
          price_snapshot:{ total:8.5 }, demo:true }
      ],
      commissions: [
        { id:'c1', kind:'passenger', refId:'b1', driverId:'u-driver1', amount:0.5, collection:'subscription_deduction', at:'2026-12-04T07:45', demo:true },
        { id:'c2', kind:'parcel', refId:'p1', driverId:'u-driver1', amount:0.5, collection:'subscription_deduction', at:'2026-12-03T11:20', demo:true }
      ],
      payments: [
        { id:'pay1', kind:'booking', refId:'b1', amount:5, method:'cash', status:'paid_to_driver', direction:'passenger_to_driver', at:'2026-12-04T07:45', demo:true },
        { id:'pay2', kind:'parcel', refId:'p1', amount:5, method:'cash', status:'paid_to_driver', direction:'passenger_to_driver', at:'2026-12-03T11:20', demo:true },
        { id:'pay3', kind:'subscription', refId:'u-driver2', amount:10, method:'cash', status:'received', direction:'driver_to_platform', at:'2026-11-20T10:00', demo:true }
      ],
      complaints: [
        { id:'cmp1', userId:'u-pass1', userName:'ليان العمري', text:'تأخر السائق 10 دقائق عن الموعد (شكوى تجريبية)', status:'open', at:'2026-12-04T08:00', demo:true }
      ],
      audit: [
        { id:'a1', at:'2026-12-04T09:00', actor:'النظام', action:'تهيئة البيانات التجريبية (Seed) — بيانات تجريبية ليست حجوزات حقيقية' }
      ],
      // In-app notifications (spec round 2026-12-04) — empty at seed; actions create them
      notifications: [],
      seq: { booking:100, parcel:100, trip:100, complaint:100, audit:100, commission:100, payment:100, zone:100, user:100, notification:100 }
    };
  };
})(typeof self !== 'undefined' ? self : this);
