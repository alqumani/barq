-- BARQ Stage 14 — hybrid locations (app v46). Generated file: the
-- sections under backend/stage14/sections/ are the paste source of
-- truth (run them verbatim, in filename order). Idempotent: safe to
-- re-run. PRD Phase 3 (owner ruling 2026-12-06 #5): GPS/map-first
-- locations classified against the official administrative
-- divisions, the manual cascade kept as fallback/correction.
-- s1 moves the seven centres' coordinates into the centers table
-- (the client constants stay as the offline fallback); s2 adds the
-- locality coordinate columns (NO seed — no locality coordinates
-- exist in the repo's data, and none are fabricated); s3 is the
-- one guarded writer (admin_set_locality_coords: admin-only,
-- both-or-neither, Jordan bounding-box sanity, audited — every
-- coordinate lands by admin confirmation, never in bulk); s4
-- re-issues request_booking with four defaulted coordinate
-- parameters that ride inside the path jsonb and are NEVER read
-- by pricing (the barq_price_trip call is the Stage 9 s8 line
-- verbatim); s5 adds the classification-radius setting; s6 adds
-- locality stops to published trips under the owner's fare rule
-- (2026-12-06 18:16: a locality is priced at its NEAREST centre —
-- the stop displays the locality, its pricing point is the
-- effective centre snapshotted at publish). Pricing,
-- the money model, the seat cap, masking, the auth screens and
-- identity: untouched. See CONTRACT.md.

-- s1 — Stage 14 (hybrid locations, PRD Phase 3 item 3.1): the seven
-- centres' coordinates move into the DATABASE.
--
-- Until now the only copy lived in the client (CENTER_COORDS in
-- js/app.js, used to fill state.centers when a centre row carried no
-- GeoJSON `location`). The plan (§3.1) asks for the coordinates to
-- live on the centers table itself and be exposed through the
-- existing read path — the centers REST read (Stage 6 s3: readable
-- by every signed-in user, admin-writable), which loadCentersZones
-- already consumes with select=*. Two plain numeric columns are
-- chosen over the legacy geography `location` column: they are
-- unambiguous to seed, to read over PostgREST and to verify (the
-- plan's acceptance reads Mafraq's pair straight off the table),
-- and they need no PostGIS cast anywhere.
--
-- The seed writes the CURRENT client constants, verbatim, and ONLY
-- where the columns are still NULL — an admin who later corrects a
-- centre's coordinates (the admin geo form writes lat/lng since
-- v46) is never overwritten by a re-run of this section. The
-- client keeps CENTER_COORDS as its offline fallback: its
-- resolution order is (1) these columns, (2) the legacy GeoJSON
-- `location`, (3) the bundled constants — so a pre-cutover client
-- and a post-cutover client read the same point for every centre.
alter table public.centers add column if not exists lat numeric;
alter table public.centers add column if not exists lng numeric;

update public.centers set lat = 32.3436, lng = 36.2080 where id = 'mafraq' and lat is null;
update public.centers set lat = 31.9539, lng = 35.9106 where id = 'amman'  and lat is null;
update public.centers set lat = 32.0728, lng = 36.0880 where id = 'zarqa'  and lat is null;
update public.centers set lat = 32.5556, lng = 35.8500 where id = 'irbid'  and lat is null;
update public.centers set lat = 32.5594, lng = 36.0069 where id = 'ramtha' and lat is null;
update public.centers set lat = 32.2728, lng = 35.8964 where id = 'jerash' and lat is null;
update public.centers set lat = 32.3326, lng = 35.7517 where id = 'ajloun' and lat is null;

comment on column public.centers.lat is
  'Stage 14: the centre''s latitude (seeded from the client CENTER_COORDS constants; admin-editable). The bundled client constants remain the offline fallback.';
comment on column public.centers.lng is
  'Stage 14: the centre''s longitude (seeded from the client CENTER_COORDS constants; admin-editable).';

notify pgrst, 'reload schema';

-- s2 — Stage 14 (hybrid locations, PRD Phase 3 item 3.2): the
-- coordinate columns for the 702 localities.
--
-- geo_localities today carries names + the hierarchy + an estimated
-- road distance (distance_km) — and NO coordinates at all (the
-- plan's data-gap assessment counted them: zero). These four
-- columns are the landing zone for the coordinates the admin
-- confirms one by one through the s3 RPC:
--
--   lat / lng      — the confirmed point; NULL = not yet located.
--   coords_source  — HOW the point was proposed: 'nominatim' (the
--                    admin accepted/corrected a Nominatim
--                    suggestion) or 'manual' (the admin typed it or
--                    dragged the pin). Never 'seed': this stage
--                    seeds NOTHING (see below).
--   coords_at      — when the point was confirmed.
--
-- Every coordinate that ever lands here is admin-confirmed by
-- construction — there is NO bulk/unattended writer in this stage
-- (the plan's batch geocoder is preparation only, and the owner's
-- ruling is that a wrong coordinate is worse than a missing one:
-- classification degrades honestly to the centre level instead).
-- A non-NULL pair therefore always means «موثّق من الإدارة»; the
-- plan's verified/estimated flag (§3.2) is exactly coords_source
-- being non-NULL.
--
-- NO SEED ROWS: no locality coordinates exist anywhere in the
-- repository's data (geo-hierarchy.json carries names + estimated
-- km only; the zones table carries km only; CENTER_COORDS are the
-- seven CENTRES, not localities). Seeding locality points from
-- memory would fabricate data, so this section deliberately
-- contains no UPDATE — coverage grows through the admin tool.
alter table public.geo_localities add column if not exists lat numeric;
alter table public.geo_localities add column if not exists lng numeric;
alter table public.geo_localities add column if not exists coords_source text
  check (coords_source is null or coords_source in ('nominatim', 'manual'));
alter table public.geo_localities add column if not exists coords_at timestamptz;

comment on column public.geo_localities.lat is
  'Stage 14: the locality''s admin-confirmed latitude (NULL = not yet located; classification degrades to the centre level). Written only by admin_set_locality_coords.';
comment on column public.geo_localities.lng is
  'Stage 14: the locality''s admin-confirmed longitude (NULL = not yet located). Written only by admin_set_locality_coords.';
comment on column public.geo_localities.coords_source is
  'Stage 14: how the confirmed point was proposed — nominatim | manual. NULL while unlocated; non-NULL is the plan §3.2 «موثّق» flag.';

notify pgrst, 'reload schema';

-- s3 — Stage 14 (hybrid locations, PRD Phase 3 item 3.2): the ONE
-- writer of locality coordinates — a guarded admin RPC.
--
-- The admin geo screen proposes a point (a Nominatim suggestion the
-- admin inspected on the map, or the admin's own pin/typed values)
-- and this RPC is the only door it can land through:
--   * admin-only (is_admin(), the Stage 1 helper — staff and
--     drivers are refused, like every geo write);
--   * the pair is both-or-neither — exactly one of lat/lng is
--     'bad coords'; both NULL CLEARS the locality's point (the
--     correction path for a wrongly confirmed coordinate);
--   * a present pair must sit inside Jordan's bounding box
--     (lat 29.0–33.6, lng 34.9–39.4) — a sanity fence against a
--     swapped lat/lng or a Nominatim hit in another country,
--     NOT a geofence: classification never promises containment;
--   * p_source is 'nominatim' or 'manual' ('bad source' otherwise)
--     and is forced NULL when clearing;
--   * every write (set or clear) lands in the audit log with the
--     locality's name and the values, via log_audit — the RPC's
--     own row is the authoritative record (the client adds none).
--
-- The geo_localities table's Stage 2 admin write policy would
-- also let an admin PATCH these columns directly over REST; the
-- app never does — the RPC is the app's only path, so validation
-- and audit cannot be bypassed by the shipped client.
create or replace function public.admin_set_locality_coords(p_locality_id int, p_lat numeric, p_lng numeric, p_source text default 'manual')
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_row public.geo_localities%rowtype;
  v_src text;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if not public.is_admin() then raise exception 'admin only'; end if;
  select * into v_row from public.geo_localities where id = p_locality_id;
  if not found then raise exception 'no locality'; end if;
  if (p_lat is null) <> (p_lng is null) then raise exception 'bad coords'; end if;
  if p_lat is not null then
    if p_lat < 29.0 or p_lat > 33.6 or p_lng < 34.9 or p_lng > 39.4 then raise exception 'bad coords'; end if;
    v_src := coalesce(p_source, 'manual');
    if v_src not in ('nominatim', 'manual') then raise exception 'bad source'; end if;
  end if;
  update public.geo_localities
     set lat = p_lat, lng = p_lng,
         coords_source = case when p_lat is null then null else v_src end,
         coords_at = case when p_lat is null then null else now() end
   where id = p_locality_id
   returning * into v_row;
  perform public.log_audit(v_app,
    case when p_lat is null then 'مسح إحداثيات حي/تجمع' else 'تعيين إحداثيات حي/تجمع' end,
    'geo_locality', p_locality_id::text,
    jsonb_build_object('locality', v_row.name, 'lat', p_lat, 'lng', p_lng,
      'source', case when p_lat is null then null else v_src end));
  return jsonb_build_object('id', v_row.id, 'name', v_row.name,
    'lat', v_row.lat, 'lng', v_row.lng,
    'coords_source', v_row.coords_source, 'coords_at', v_row.coords_at);
end;
$$;
revoke all on function public.admin_set_locality_coords(int, numeric, numeric, text) from public, anon;
grant execute on function public.admin_set_locality_coords(int, numeric, numeric, text) to authenticated;

-- s4 — Stage 14 (hybrid locations, PRD Phase 3 item 3.4):
-- request_booking re-issued (the Stage 9 s8 body — the live one,
-- with the settings seat cap) with TWO additive deltas, marked
-- (14-*). The 12-argument signature is DROPPED first: leaving it
-- in place would make PostgREST overload resolution ambiguous
-- for the calls the new client sends. The four new parameters
-- carry DEFAULTS, so a caller that omits them (the v45 client,
-- the chat flow) gets exactly the pre-Stage-14 behaviour.
--
--   (14-a) Coordinate validation: each endpoint's pair is
--     both-or-neither and, when present, inside Jordan's bounding
--     box (the s3 fence) — else 'bad coords'. Validation runs
--     before the idempotency check and before any write, like
--     every other guard in this body.
--   (14-b) The coordinates ride INSIDE the path jsonb (the plan
--     §3.4 storage: «تُحفظ مع الحجز الإحداثيات + مفتاح الحي
--     المصنّف معاً»): pickup_path / delivery_path gain lat/lng
--     next to the classified path key. When neither key nor
--     coordinates are supplied the column stays NULL; when only
--     the key is supplied the object is byte-identical to the
--     pre-Stage-14 shape ({'key': …}) — every existing reader
--     (tmRowToBooking, the pool views) is unaffected.
--
-- PRICING IS UNTOUCHED: the barq_price_trip call below is the
-- Stage 9 s8 line verbatim — it reads the path KEYS only, never
-- the coordinates. A GPS-classified booking for a locality costs
-- exactly what choosing that locality by hand costs (the plan
-- §3.3 acceptance), because the client sends the classified key
-- in p_pk/p_dk exactly as the cascade would.
drop function if exists public.request_booking(text, text, text, text, text, text, text, int, text, text, boolean, text);
create or replace function public.request_booking(p_from text, p_to text, p_pz text, p_dz text, p_pk text, p_dk text, p_addr text, p_seats int, p_pay text, p_dt text, p_now boolean, p_key text,
  p_plat numeric default null, p_plng numeric default null, p_dlat numeric default null, p_dlng numeric default null)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_bid uuid; v_aid text; v_price jsonb; v_quote boolean; v_pm text; v_st text; v_seat_cap int;
begin
  if v_app is null then raise exception 'no profile'; end if;
  if public.caller_is_suspended() then raise exception 'suspended'; end if;
  if p_from = p_to then raise exception 'bad route'; end if;
  select max_passenger_seats into v_seat_cap from public.settings where id = 1;
  v_seat_cap := coalesce(v_seat_cap, 4);
  if p_seats is null or p_seats < 1 or p_seats > v_seat_cap then raise exception 'bad seats'; end if;
  v_pm := coalesce(p_pay, 'cash');
  if v_pm not in ('cash', 'cliq') then raise exception 'bad pay'; end if;
  -- (14-a) the GPS coordinates, when the client sends them.
  if (p_plat is null) <> (p_plng is null) or (p_dlat is null) <> (p_dlng is null) then raise exception 'bad coords'; end if;
  if p_plat is not null and (p_plat < 29.0 or p_plat > 33.6 or p_plng < 34.9 or p_plng > 39.4) then raise exception 'bad coords'; end if;
  if p_dlat is not null and (p_dlat < 29.0 or p_dlat > 33.6 or p_dlng < 34.9 or p_dlng > 39.4) then raise exception 'bad coords'; end if;
  if p_key is not null then
    select id, app_id into v_bid, v_aid from public.bookings where client_key = p_key;
    if found then return jsonb_build_object('booking_app_id', v_aid, 'booking_id', v_bid, 'duplicate', true); end if;
  end if;
  v_price := public.barq_price_trip(p_from, p_to, p_seats, p_pz, public.barq_locality_km(p_pk), p_dz, public.barq_locality_km(p_dk));
  v_quote := (v_price->>'requiresQuote')::boolean;
  v_st := case when v_quote then 'pending_quote' else 'pending_dispatch' end;
  v_aid := gen_random_uuid()::text;
  insert into public.bookings (passenger_id, from_center, to_center, pickup_zone_id, dropoff_zone_id,
    pickup_path, delivery_path, pickup_address, trip_at, seats, status, payment_method,
    payment_status, price_snapshot, requires_quote, immediate, app_id, client_key)
  values (v_uid, p_from, p_to, p_pz, p_dz,
    -- (14-b) key + coordinates together in the path object.
    case when p_pk is null and p_plat is null then null
         else (case when p_pk is null then '{}'::jsonb else jsonb_build_object('key', p_pk) end)
              || (case when p_plat is null then '{}'::jsonb else jsonb_build_object('lat', p_plat, 'lng', p_plng) end) end,
    case when p_dk is null and p_dlat is null then null
         else (case when p_dk is null then '{}'::jsonb else jsonb_build_object('key', p_dk) end)
              || (case when p_dlat is null then '{}'::jsonb else jsonb_build_object('lat', p_dlat, 'lng', p_dlng) end) end,
    p_addr, public.to_trip_tz(p_dt), p_seats, v_st, v_pm,
    case when v_quote then null when v_pm = 'cliq' then 'pending_driver_confirmation' else null end,
    case when v_quote then null else v_price end, v_quote, coalesce(p_now, false), v_aid, p_key)
  returning id into v_bid;
  if not v_quote and v_pm = 'cliq' then
    perform public.insert_payment_row('booking', v_aid, v_uid, null, (v_price->>'total')::numeric,
      'cliq', 'pending_driver_confirmation', 'passenger_to_driver');
  end if;
  perform public.log_audit(v_app, 'حجز جديد', 'booking', v_aid, '{}'::jsonb);
  return jsonb_build_object('booking_app_id', v_aid, 'booking_id', v_bid, 'duplicate', false, 'status', v_st);
end;
$$;
revoke all on function public.request_booking(text, text, text, text, text, text, text, int, text, text, boolean, text, numeric, numeric, numeric, numeric) from public, anon;
grant execute on function public.request_booking(text, text, text, text, text, text, text, int, text, text, boolean, text, numeric, numeric, numeric, numeric) to authenticated;

-- s5 — Stage 14 (hybrid locations, PRD Phase 3 item 3.3): the
-- classification radius is a SETTING.
--
-- The plan (§3.3) specifies the locality match happens «ضمن سقف
-- مسافة إعدادي» — a configurable distance ceiling: a GPS point
-- counts as "in" a locality only when it falls within this many
-- kilometres (straight-line, Haversine) of the locality's
-- admin-confirmed point. Beyond it, classification degrades to
-- the nearest centre and says so. Default 5 km — a named
-- neighbourhood's plausible catchment; the owner edits it from
-- the admin pricing/behaviour form like every other knob.
--
-- The value steers CLASSIFICATION ONLY. It is not a price input:
-- pricing keeps reading the classified locality's stored
-- distance_km through barq_locality_km, exactly as a manual
-- cascade choice does (owner ruling 2026-12-06 #6: no per-km
-- pricing; measured/GPS distance never enters the fare).
--
-- public_config is re-issued with the new key added to its select
-- list (DROP + CREATE, the Stage 9 s1 pattern — CREATE OR REPLACE
-- VIEW cannot reorder/extend columns safely, 42P16). The view
-- remains the ONLY public channel; CliQ columns stay out.
alter table public.settings add column if not exists classify_locality_radius_km numeric not null default 5
  check (classify_locality_radius_km >= 0);

drop view if exists public.public_config;
create view public.public_config
  with (security_invoker = false) as
select id, base_fare, subzone_surcharge, outside_surcharge, geo_mode,
       commission_per_passenger, commission_per_parcel, commission_collection,
       subscription_price, welcome_points, points_per_trip, viability_min_seats,
       parcel_size_factors, distance_tiers,
       booking_mode, booking_expiry_grace_minutes, acceptance_timeout_minutes,
       max_passenger_seats, faq_items, onboarding_slides,
       booking_close_minutes, private_booking_price,
       classify_locality_radius_km,
       updated_at
  from public.settings;

notify pgrst, 'reload schema';

-- s6 — Stage 14 (hybrid locations): LOCALITY STOPS on published
-- trips — the Stage 13 flagged gap (Bundle 3 CONTRACT §4), closed
-- by the owner's fare-source ruling of 2026-12-06 18:16:
--
--     «يكون سعر اقرب مركز اله» — a locality point is priced at
--     its NEAREST CENTRE's fare.
--
-- The ruling gives every locality an EFFECTIVE CENTRE, and that is
-- all the Stage 13 seat/segment model ever needed:
--
--   * trip_stops gains locality_id + locality_name (display). The
--     row's center_id — the PRICING point every Stage 13 reader
--     (trip_points, book_trip_seats' segment resolution, the seat
--     map) already keys off — carries the locality's effective
--     centre, snapshotted at publish time. A passenger boarding
--     "at صويلح" therefore books the segment whose board point is
--     صويلح's effective centre and pays barq_price_trip over
--     (effective centre → alighting point) — the existing centre-
--     pair fare function, untouched. The DISPLAY name is the
--     locality's; the PRICE is its centre's. No new price table,
--     no invented price.
--
--   * The effective centre is computed HERE, server-side, by the
--     same rule the client classifier uses: if the locality has
--     admin-confirmed coordinates (s2/s3) and centres have
--     coordinates (s1), the Haversine-nearest centre; otherwise
--     the locality's ref_centre_id — the reference centre of the
--     official divisions dataset, the centre its stored distance
--     is measured from. Both inputs are existing data.
--
--   * publish_trip's p_stops elements may now be a centre id
--     string (Stage 13, unchanged) OR an object
--     {"locality_id": <geo_localities.id>}. A locality stop is
--     'bad stops' when: the locality does not exist, it has no
--     determinable effective centre, or its effective centre
--     collides with an endpoint or another stop's pricing point
--     (the point list cannot hold the same pricing point twice —
--     Stage 13's unique(trip_id, center_id) already forbids it,
--     and duplicate points would corrupt segment indices). The
--     honest consequence: a locality whose nearest centre IS the
--     trip's origin (e.g. صويلح on an Amman-origin trip) cannot
--     be a mid-route stop — boarding there is the origin point
--     itself, served by the pool flow's GPS classification, not
--     by a stop. The client form pre-checks this and says so.
--
--   * published_trips is re-issued with ONE appended column,
--     stop_labels: the display name per stop in route order (the
--     locality's name for a locality stop, the centre's name
--     otherwise). `stops` keeps carrying the pricing centre ids,
--     so every pre-Stage-14 reader is unaffected.
alter table public.trip_stops add column if not exists locality_id int references public.geo_localities (id);
alter table public.trip_stops add column if not exists locality_name text;

comment on column public.trip_stops.locality_id is
  'Stage 14: set when this stop is a locality stop — the locality displayed to passengers. The row''s center_id is the locality''s effective (nearest) centre, snapshotted at publish time by publish_trip; all pricing/segment logic keys off center_id as before.';
comment on column public.trip_stops.locality_name is
  'Stage 14: the locality''s name snapshot for display (published_trips.stop_labels). NULL for centre stops.';

create or replace view public.published_trips
with (security_invoker = false) as
select t.app_id as trip_app_id,
       t.from_center, t.to_center, t.trip_at,
       t.seats_total, t.seats_taken, t.accepts_parcels, t.status,
       u.name as driver_name, dp.rating as driver_rating,
       v.make as vehicle_make, v.plate as vehicle_plate, v.year as vehicle_year,
       (select coalesce(jsonb_agg(ts.center_id order by ts.seq), '[]'::jsonb)
          from public.trip_stops ts where ts.trip_id = t.id) as stops,
       (select coalesce(jsonb_agg(coalesce(ts.locality_name,
                     (select c.name from public.centers c where c.id = ts.center_id)) order by ts.seq), '[]'::jsonb)
          from public.trip_stops ts where ts.trip_id = t.id) as stop_labels
  from public.trips t
  join public.users u on u.id = t.driver_id
  left join public.driver_profiles dp on dp.user_id = t.driver_id
  left join public.vehicles v on v.id = t.vehicle_id
 where t.status in ('open', 'full');

-- publish_trip re-issued (Stage 13 s3 body) with ONE delta, marked
-- (14-c): p_stops elements may be locality objects, resolved to
-- their effective centre at publish time. Everything else — the
-- guards, the seat cap, the idempotency, the audit — is the s3
-- body verbatim.
drop function if exists public.publish_trip(text, text, text, int, boolean, text, jsonb);
create or replace function public.publish_trip(p_from_center text, p_to_center text, p_trip_at text, p_seats int, p_accepts_parcels boolean, p_client_key text, p_stops jsonb default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_uid uuid := public.caller_user_id();
  v_trip_id uuid; v_app_id text; v_cap int; v_seat_cap int;
  v_el jsonb; v_stop text; v_seen text[] := '{}';
  v_centers text[] := '{}'; v_locids int[] := '{}'; v_locnames text[] := '{}';
  v_loc public.geo_localities%rowtype; v_eff text; v_i int;
begin
  if v_app is null then raise exception 'no profile for caller'; end if;
  if public.caller_is_suspended() then raise exception 'account suspended'; end if;
  if not public.driver_can_work(v_uid) then raise exception 'driver not approved or subscription inactive'; end if;
  if p_from_center is null or p_to_center is null or p_from_center = p_to_center then raise exception 'invalid route'; end if;
  if not exists (select 1 from public.centers where id = p_from_center)
     or not exists (select 1 from public.centers where id = p_to_center) then raise exception 'unknown center'; end if;
  select v.capacity into v_cap from public.driver_profiles dp
    join public.vehicles v on v.id = dp.vehicle_id where dp.user_id = v_uid;
  if v_cap is null then raise exception 'no vehicle on file'; end if;
  select max_passenger_seats into v_seat_cap from public.settings where id = 1;
  v_seat_cap := coalesce(v_seat_cap, 4);
  if p_seats is null or p_seats < 1 or p_seats > v_seat_cap or p_seats > v_cap then raise exception 'seats out of range'; end if;
  -- (14-c) the stops, validated before any write. An element is a
  -- centre id string (Stage 13) or {"locality_id": n} (Stage 14).
  if p_stops is not null then
    if jsonb_typeof(p_stops) <> 'array' or jsonb_array_length(p_stops) > 5 then
      raise exception 'bad stops';
    end if;
    for v_el in select value from jsonb_array_elements(p_stops) loop
      if jsonb_typeof(v_el) = 'string' then
        v_stop := v_el #>> '{}';
        if v_stop = p_from_center or v_stop = p_to_center
           or v_stop = any (v_seen)
           or not exists (select 1 from public.centers where id = v_stop) then
          raise exception 'bad stops';
        end if;
        v_seen := v_seen || v_stop;
        v_centers := v_centers || v_stop;
        v_locids := v_locids || null::int;
        v_locnames := v_locnames || null::text;
      elsif jsonb_typeof(v_el) = 'object' and (v_el ->> 'locality_id') ~ '^[0-9]+$' then
        select * into v_loc from public.geo_localities where id = (v_el ->> 'locality_id')::int;
        if not found then raise exception 'bad stops'; end if;
        -- the locality's effective centre: Haversine-nearest over
        -- confirmed coordinates when both sides have them, else
        -- the dataset's reference centre (the owner's rule).
        v_eff := null;
        if v_loc.lat is not null and v_loc.lng is not null then
          select c.id into v_eff from public.centers c
           where c.lat is not null and c.lng is not null
           order by (2 * 6371 * asin(sqrt(
               power(sin(radians((c.lat - v_loc.lat) / 2)), 2)
               + cos(radians(v_loc.lat)) * cos(radians(c.lat))
               * power(sin(radians((c.lng - v_loc.lng) / 2)), 2))))
           limit 1;
        end if;
        v_eff := coalesce(v_eff, v_loc.ref_centre_id);
        if v_eff is null or v_eff = p_from_center or v_eff = p_to_center
           or v_eff = any (v_seen) then
          raise exception 'bad stops';
        end if;
        v_seen := v_seen || v_eff;
        v_centers := v_centers || v_eff;
        v_locids := v_locids || v_loc.id;
        v_locnames := v_locnames || v_loc.name;
      else
        raise exception 'bad stops';
      end if;
    end loop;
  end if;
  if p_client_key is not null then
    select id, app_id into v_trip_id, v_app_id from public.trips where client_key = p_client_key;
    if found then return jsonb_build_object('trip_app_id', v_app_id, 'trip_id', v_trip_id, 'duplicate', true); end if;
  end if;
  v_app_id := gen_random_uuid()::text;
  insert into public.trips (driver_id, from_center, to_center, trip_at, seats_total, seats_taken, status, accepts_parcels, vehicle_capacity, app_id, client_key)
  values (v_uid, p_from_center, p_to_center, public.to_trip_tz(p_trip_at), p_seats, 0, 'open', coalesce(p_accepts_parcels, true), v_cap, v_app_id, p_client_key)
  returning id into v_trip_id;
  -- the stops land in their declared order (seq 1..n); a locality
  -- stop's row carries BOTH its display locality and its pricing
  -- centre.
  for v_i in 1 .. coalesce(array_length(v_centers, 1), 0) loop
    insert into public.trip_stops (trip_id, seq, center_id, locality_id, locality_name)
    values (v_trip_id, v_i, v_centers[v_i], v_locids[v_i], v_locnames[v_i]);
  end loop;
  perform public.log_audit(v_app, 'نشر رحلة جديدة', 'trip', v_app_id,
    jsonb_build_object('from', p_from_center, 'to', p_to_center, 'seats', p_seats, 'stops', coalesce(p_stops, '[]'::jsonb)));
  return jsonb_build_object('trip_app_id', v_app_id, 'trip_id', v_trip_id, 'duplicate', false);
end;
$$;
revoke all on function public.publish_trip(text, text, text, int, boolean, text, jsonb) from public, anon;
grant execute on function public.publish_trip(text, text, text, int, boolean, text, jsonb) to authenticated;

notify pgrst, 'reload schema';
