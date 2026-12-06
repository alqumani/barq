# BARQ Stage 14 (client v46) — Hybrid Locations (PRD Phase 3)

Owner rulings implemented here:

- **2026-12-06 #5 (hybrid locations):** GPS/map FIRST — the system
  detects the user's point and classifies it against the official
  administrative divisions (محافظة ← لواء ← منطقة ← حي/تجمع); the
  manual cascade stays as fallback/correction. Exact-حي matching is
  approximate and is labelled so («تقريبي»).
- **2026-12-06 #6 (pricing CLOSED):** pricing does NOT change.
  Platform-fixed centre-pair fares + the existing division-distance
  logic stay exactly as they are. No per-km pricing, no invented
  prices, no Google Distance Matrix (REQUEST_DENIED — OSRM +
  Nominatim are the working free fallbacks, already in js/maps.js).
- **2026-12-06 18:16 (fare source for locality points):** «يكون سعر اقرب مركز اله» — **a locality point is priced at its NEAREST
  CENTRE's fare.** The locality's effective centre (the centre
  classification assigns it) is what any centre-pair purpose uses:
  the ride is priced by the existing centre-pair fare function over
  (effective boarding centre → effective alighting centre). No new
  price table, no invented prices. This ruling closes the Stage 13
  flagged gap (locality-level stops) — see §6.

## 1. Sections

| Section | Object | What it does |
|---|---|---|
| s1 | `centers.lat`, `centers.lng` | The 7 centre coordinates move into the DB (seeded from the client constants, NULL-guarded so admin edits survive a re-run). Client resolution order: table lat/lng → legacy GeoJSON `location` → `CENTER_COORDS` constants (offline fallback stays). `geoSave` dual-writes lat/lng with the legacy point. |
| s2 | `geo_localities.lat/lng/coords_source/coords_at` | The landing zone for locality coordinates. **No seed** (see §3). A non-NULL `coords_source` is the plan §3.2 «موثّق» flag. |
| s3 | `admin_set_locality_coords(int, numeric, numeric, text)` | The ONE writer of locality coordinates: admin-only (`is_admin()`), both-or-neither pair, Jordan bounding-box sanity (lat 29.0–33.6, lng 34.9–39.4), source ∈ {nominatim, manual}, both-NULL clears, every write audited via `log_audit`. |
| s4 | `request_booking` (16-arg) | Stage 9 s8 body re-issued with two marked additive deltas: (14-a) coordinate validation ('bad coords'), (14-b) coordinates merged into the `pickup_path`/`delivery_path` jsonb next to the path key. The `barq_price_trip(...)` call line is the s8 line **verbatim** — pricing reads keys only, never coordinates. Old 12-arg signature dropped (PostgREST ambiguity); the 4 new params are defaulted, so key-only callers (chat flow, old clients) behave exactly as before. |
| s5 | `settings.classify_locality_radius_km` (default 5) + `public_config` re-issue | The locality-match radius as an admin-editable setting (pricing-form field, the bookingCloseMinutes pattern). Classification ONLY — never a price input. |
| s6 | `trip_stops.locality_id/locality_name`, `published_trips.stop_labels`, `publish_trip` re-issue | Locality stops on published trips under the 18:16 fare rule (§6). |

Root bundle `stage14-hybrid-locations.sql` = header + s1..s6
concatenated verbatim (the tests assert `root.includes(section)`).

## 2. Classification — what it can and cannot promise

`classifyPoint(lat, lng)` (js/app.js, client-side; exposed to tests
as `BARQ_SYNC.classify`):

- **Centre level — always available.** The seven centres'
  coordinates always exist (DB columns after cutover, constants
  before), so a nearest-centre answer (Haversine, straight-line km)
  always exists.
- **Locality level — only where coverage exists.** A locality
  answer requires (a) an admin-confirmed point for that locality
  (s2/s3) AND (b) the user's point within
  `classify_locality_radius_km` (default 5 km) of it. **Coverage
  starts at ZERO**: on day one every classification lands at centre
  level and says so (level 'centre', `path: null`). Coverage grows
  one admin confirmation at a time; there is no bulk geocoding
  write anywhere in this stage.
- **Always approximate.** A locality's point is ONE point standing
  for a whole neighbourhood, so even a locality hit is labelled
  «تقريبي» and the user reviews/corrects it in the cascade — the
  owner's hybrid model. Classification never claims containment.
- **Classification NEVER prices.** The classified path key feeds
  the same server path a manual cascade choice feeds
  (`barq_locality_km` / division-distance tiers for pool requests;
  the effective centre for centre-pair purposes). A GPS booking
  for a locality costs exactly what picking that locality by hand
  costs.
- **Coordinates are stored only for untouched classifications.**
  The location sheet holds the classification in `d.gps`; ANY
  manual pick/crumb/recent voids it, and `sheetConfirm` writes the
  endpoint's lat/lng into the form state only when an untouched
  classification is confirmed with a full path. A hand-corrected
  booking therefore carries no misleading GPS point. (Parcels and
  the chat flow are NOT wired for coordinates in this stage —
  their `request_booking`/`submit_parcel` calls stay key-only,
  which the defaulted parameters keep valid.)

## 3. Why s2 seeds nothing

No locality coordinates exist anywhere in the repository's data:
`data/geo-hierarchy.json` carries names + estimated km only; the
zones table carries km only; `CENTER_COORDS` are the seven
CENTRES, not localities. Seeding 702 points from memory would
fabricate the very data classification stands on — a wrong
coordinate is worse than a missing one, because a missing one
degrades honestly to the centre level. The admin tool (§4) is the
growth path.

## 4. The admin coordinates tool (geo screen)

«📍 إحداثيات الأحياء والتجمعات» card in `adminGeo`:

- Coverage line («N من 702 حياً له إحداثيات مؤكدة») from the
  loaded flat items; missing-coords localities list first, render
  capped at 60 rows with a search box (change-committed, to avoid
  focus loss).
- Per locality: **🔎 اقتراح من Nominatim** — a forward search
  (`nominatimSearch` in js/maps.js; query = locality + area +
  liwa + governorate with administrative prefixes stripped,
  countrycodes=jo) that only PROPOSES a point. The proposal opens
  the editor with a draggable pin (`data-pin-for="geocoord"`);
  dragging or typing corrects it. **Nothing is saved until
  «اعتماد وحفظ»**, which calls the s3 RPC. Manual entry is the
  same editor without a proposal.
- Confirmed rows show the point + source badge («اقتراح Nominatim
  معتمد» / «إدخال يدوي»), with تعديل / حذف (حذف = the RPC's
  both-NULL clear, two-step armed like the other geo deletes).
- Pre-cutover the save fails honestly (404 → «طبّق حزمة المرحلة
  14 أولاً») and never mutates the local flat item.

## 5. GPS UX in the pool flow

The location sheet (both endpoints) gains «📍 حدد موقعي»:
geolocation → `classifyPoint` → the draft is filled (full path at
locality level; governorate prefill — plus لواء الرمثا for Ramtha —
at centre level) and labelled with the classification's honest
Arabic label; a draggable pin on the sheet map re-classifies on
drag-end/click. Any failure (no API, denial, timeout, invalid
fix) shows an Arabic note in the sheet and the cascade remains
fully usable — never a dead end. `submitBook` adds the four
coordinate keys to the `request_booking` body **only when
non-null**: a coord-less call is byte-identical to the
pre-Stage-14 contract and keeps working pre-cutover; a call WITH
coordinates against a pre-cutover server 404s and fails honestly.

## 6. Locality stops (the 18:16 ruling applied to Stage 13)

Stage 13 deferred locality stops because no fare existed for
locality pairs. The ruling supplies the fare: **the locality's
nearest centre's pair fare**. The fit into the Stage 13 model is
exact, because that model only ever manipulates centre ids:

- A locality stop's `trip_stops` row carries `locality_id` +
  `locality_name` for DISPLAY, and its `center_id` — the pricing
  point `trip_points`, segment resolution and the seat map already
  key off — is the locality's **effective centre, snapshotted at
  publish time** by `publish_trip` (s6): Haversine-nearest centre
  when the locality has admin-confirmed coordinates and centres
  have coordinates; otherwise the locality's `ref_centre_id` (the
  official dataset's reference centre — the centre its stored
  distance is measured from). The client computes the identical
  value (`localityEffectiveCentre`) for the form pre-check and the
  local mirror.
- `p_stops` elements may be centre-id strings (Stage 13,
  unchanged) or `{"locality_id": n}`. A locality stop is
  'bad stops' when the locality doesn't exist, has no
  determinable effective centre, or its effective centre collides
  with an endpoint or another stop's pricing point (the point list
  cannot hold one pricing point twice — Stage 13's
  `unique(trip_id, center_id)` already forbids it, and duplicate
  points would corrupt segment indices).
- **Honest consequence:** a locality whose nearest centre IS the
  trip's origin (e.g. صويلح on an Amman-origin trip) cannot be a
  mid-route stop — boarding there is the origin point itself,
  served by the pool flow's GPS classification, not by a stop.
  The publish form pre-checks this and explains it in Arabic.
- `published_trips.stop_labels` (appended column) carries the
  display name per stop; `stops` keeps carrying the pricing
  centre ids, so pre-Stage-14 readers are unaffected. The board,
  details and the segment picker render the locality name (the
  picker adds «يُسعَّر كمركز …» beside it). Booking a segment at
  the locality stop books board = its effective centre and pays
  `barq_price_trip` over the effective pair — pinned by test H7:
  a locality stop's segment fare EQUALS its nearest centre's pair
  fare.
- Client scope note: the v46 publish form offers the 3 centre
  stops as before **plus one** locality stop (appended after the
  centre stops in route order). The server accepts up to 5 mixed
  stops; a multi-locality-stop form is a UI extension, not a
  model change.

## 7. What is NOT in this stage

- No change to `barq_price_trip` / `barq_route_fare` /
  `js/pricing.js` (its sha256 is pinned in the tests), to the
  money model, the seat cap, masking, or the auth screens.
- No bulk/unattended geocoding; no locality coordinate seed.
- Parcels and the chat booking flow do not send coordinates
  (valid via the defaulted parameters; wiring them is a client
  follow-up if the owner wants it).
- Locality-level boarding in the POOL flow needs no new work: a
  GPS-classified (or hand-picked) locality already prices by its
  division distance, and for centre-pair purposes its effective
  centre is defined by §6's rule.

## 8. Cutover order

1. Run the SQL sections in filename order (s1 → s6) — or the root
   bundle — in the Supabase SQL editor. All sections are
   idempotent.
2. Publish the v46 client (index.html «الإصدار 46», sw.js
   `barq-v46`, js/config.js Stage 14 header, js/app.js, js/maps.js,
   css/style.css, tests).
3. Either order is safe for coord-less traffic (the client's
   coord-less calls are byte-identical to v45's); a v46 client
   used BEFORE the SQL lands degrades honestly (§4/§5).

## 9. Verification queries (post-cutover ground truth)

```sql
-- centres carry their coordinates (7 rows, mafraq = 32.3436, 36.2080)
select id, lat, lng from public.centers order by id;
-- locality coordinate columns exist; coverage count (starts at 0)
select count(*) filter (where lat is not null) as located, count(*) as total
  from public.geo_localities;
-- the new/changed functions exist with the new signatures
select proname, pg_get_function_identity_arguments(oid)
  from pg_proc where proname in ('admin_set_locality_coords', 'request_booking', 'publish_trip');
-- the radius setting reads 5 until the admin edits it
select classify_locality_radius_km from public.settings where id = 1;
-- production stays pristine: exactly the owner account
select count(*) from public.users;
```

## 10. Rollback

- Client: republish the v45 files (footer «الإصدار 45», cache
  `barq-v45`). Coord-less v45 calls work against the post-cutover
  server unchanged (the new parameters are defaulted; `publish_trip`
  keeps the 7-arg signature and string stops behave as in Stage 13).
- SQL: the additive columns (`centers.lat/lng`,
  `geo_localities.lat/lng/coords_source/coords_at`,
  `trip_stops.locality_id/locality_name`,
  `settings.classify_locality_radius_km`) may simply be left in
  place — nothing pre-Stage-14 reads them. `public_config` can be
  re-issued without the radius column (Stage 12 s1 shape) and
  `published_trips` without `stop_labels` (Stage 13 s1 shape) if a
  full rollback is ever wanted; `request_booking`'s previous body
  is Stage 9 s8 (+ s9) and `publish_trip`'s is Stage 13 s3.
