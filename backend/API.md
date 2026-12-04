# BARQ – برق | REST API (blueprint matching the web app logic)

Base: `/api/v1` — Auth: Bearer JWT (Supabase Auth in production). All amounts JOD.
The MVP web app implements this exact logic client-side against localStorage; these endpoints are the server contract for the Supabase/NestJS phase. Pricing & dispatch MUST reuse `js/pricing.js` / `js/dispatch.js` server-side so behavior never diverges.

## Auth & users
- `POST /auth/register` — {name, phone, email, password} → user (role: passenger by default)
- `POST /auth/login` → {token, user}
- `GET /users/me`
- `POST /drivers/apply` — {baseCenterId, vehicle{make,plate,year,capacity≤4}, docs{idNumber, licenseNo, licenseExpiry, vehicleLicenseExpiry}} → verification=pending
- `GET /admin/users` · `GET /admin/drivers?verification=pending`
- `POST /admin/drivers/:id/approve` — sets approved + creates founding free-month subscription if none
- `POST /admin/drivers/:id/reject`

## Geography (admin CRUD; public read of active)
- `GET /centers` · `POST /admin/centers` · `PATCH /admin/centers/:id` · `DELETE /admin/centers/:id`
- `GET /zones?centerId=` · `POST /admin/zones` · `PATCH /admin/zones/:id` · `DELETE /admin/zones/:id`
  Zone: {centerId, name, type: base|subzone|outside, surcharge|null, distanceKm|null, active}
  `distanceKm` = km from the zone's center. When set (and no explicit `surcharge` override — an override always wins), the zone's surcharge is derived from the distance tiers below; when null, the type defaults apply (base 0 / subzone +1 / outside +2).

## Distance-based geographic pricing (owner policy, 2026-12-04)
Distance `d` (km) from the relevant center determines the tier — implemented in `js/pricing.js` (`tierForDistance` / `surchargeForDistance`) and configurable via `settings.distanceTiers`:
- `d <= 7` → tier `base`, surcharge **+0** (the base center is covered by the 5 JOD fare)
- `7 < d <= 15` → tier `sub`, surcharge **+1**
- `15 < d <= 30` → tier `outer`, surcharge **+2**
- `d > 30` → tier `custom`, **no automatic surcharge or total** — the price result carries `requiresQuote: true` and `total: null`; the booking is created with status `pending_quote` and `price_snapshot: null`, is **not dispatched**, and only proceeds after an admin approves a manual estimate quote (see `POST /admin/bookings/:id/quote`).
The existing `geoMode` (`per_pickup_only` / `per_endpoint` / `once_per_trip`) still controls how pickup/dropoff surcharges combine for non-custom tiers.

## Pricing
- `GET /pricing/quote/trip?from&to&seats&pickupZoneId&dropoffZoneId` → breakdown + total (Pricing Engine). If either endpoint zone is in the `custom` tier (>30 km), the response instead carries `requiresQuote: true` and `total: null` — no total is ever invented for custom-tier zones.
- `GET /pricing/quote/parcel?from&to&size&weightKg` → breakdown + total
- `GET /admin/settings` · `PATCH /admin/settings` (admin only — staff forbidden)
  {baseFare, subzoneSurcharge, outsideSurcharge, geoMode: per_pickup_only|per_endpoint|once_per_trip, commissionPerPassenger, commissionPerParcel, commissionCollection, subscriptionPrice, cliqAlias (default: "ALQUMANI" — BARQ's primary CliQ alias, provided by owner 2026-12-04), cliqAliasAlt (default: "ALQUMANI1" — BARQ's alternative CliQ alias; either alias can receive the transfer), cliqAccountName (default: ""), parcelSizeFactors, routeOverrides, distanceTiers (default: {baseMaxKm: 7, subMaxKm: 15, outerMaxKm: 30, baseSurcharge: 0, subSurcharge: 1, outerSurcharge: 2} — see "Distance-based geographic pricing")}

## Trips & bookings
- `POST /trips` (approved driver) — {from,to,datetime,seats≤vehicleCapacity≤4}
- `GET /trips?from&to&date` — open published trips
- `POST /trips/:id/book` — {seats} → 409 if capacity would be exceeded; creates booking with frozen price_snapshot
- `POST /bookings` (passenger request) — {from,to,pickupZoneId,dropoffZoneId,pickupType: center|door, pickupAddress, datetime, seats, paymentMethod: cash|cliq} → runs Smart Dispatch, returns booking + assigned driver or status no_driver. If `paymentMethod=cliq`, the booking's `paymentStatus` is `pending_cliq_confirmation` (manual CliQ transfer to the platform alias, confirmed by admin afterwards — never auto-paid, no automatic CliQ API). **Custom-tier exception:** if either endpoint zone is >30 km, the booking is created with status `pending_quote` and `price_snapshot: null` and is NOT dispatched — the passenger is told «هذه المنطقة أبعد من 30 كم — التسعيرة تقديرية، ستتواصل معك الإدارة بسعر معتمد قبل التأكيد».
- `POST /admin/bookings/:id/quote` (admin only) — {amount} → approves a manual estimate quote for a `pending_quote` booking: sets the frozen `price_snapshot` from the approved amount, moves the booking to `pending_dispatch` (dispatch then runs), and writes an audit-log entry.
- `GET /bookings/mine` · `GET /driver/bookings/incoming`
- `POST /bookings/:id/accept` (driver) · `POST /bookings/:id/reject` (driver → automatic reassignment to next best driver)
- `POST /bookings/:id/complete` (driver) → writes commission ledger entry (0.50) + payment record
- `POST /bookings/:id/cancel` (passenger/admin)

## Parcels
- `POST /parcels` — screened against prohibited-items list (422 with matched keywords if rejected); returns proofCode
- `GET /parcels/mine` · `GET /driver/parcels/tasks`
- `POST /parcels/:id/claim` · `POST /parcels/:id/pickup {code}` · `POST /parcels/:id/transit` · `POST /parcels/:id/deliver {code}` → commission 0.50 on delivery

## Subscriptions, commissions, payments
Payment methods are `cash` and `cliq` only. CliQ in BARQ is a **manual transfer** by the customer to one of the platform's own CliQ aliases — primary `settings.cliqAlias` = `ALQUMANI`, alternative `settings.cliqAliasAlt` = `ALQUMANI1` (both provided by the owner 2026-12-04; either can receive the transfer; `cliqAccountName` shown alongside) — confirmed manually by an admin — there is **no automatic CliQ API** integration and a CliQ payment is never marked paid automatically. Payment statuses: `paid_to_driver` / `received` (cash), and for CliQ `pending_cliq_confirmation` → `confirmed`.
- `GET /driver/subscription` — {start, end, daysLeft, status, founding}
- `POST /driver/subscription/renew` — cash recorded as `received` (in the MVP app, subscription renewal is cash)
- `GET /admin/commissions` · `GET /admin/payments` · `GET /admin/subscriptions` · `POST /admin/subscriptions/:driverId/extend`
- `POST /admin/payments/:id/confirm-cliq` — admin verifies the manual CliQ transfer arrived, then sets the payment status `pending_cliq_confirmation` → `confirmed` (and the booking's `paymentStatus` → `confirmed`); recorded in the audit log

## Complaints, reports, insights, audit
- `POST /complaints` · `GET /admin/complaints` · `POST /admin/complaints/:id/resolve`
- `GET /admin/reports/financial` — completed fares, commissions, subscription revenue (computed, not stored)
- `GET /admin/reports/operational` — bookings/parcels by status & route
- `GET /admin/insights` — rule-based analytics (demand by zone, peak hours, driver performance, suspicious duplicates, expansion recommendation) — labelled "تحليلات ذكية (قواعد)"
- `GET /admin/audit` — audit_log (all admin + financial actions)

## Errors
- 400 validation (including an invalid paymentMethod — only `cash` and `cliq` are accepted) · 401/403 role · 409 capacity conflict · 422 prohibited parcel content
