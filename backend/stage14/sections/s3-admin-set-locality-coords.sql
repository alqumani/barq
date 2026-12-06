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
