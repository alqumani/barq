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
