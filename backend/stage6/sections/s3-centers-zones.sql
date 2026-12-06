-- s3 — Stage 6: centers + zones — the LAST blob-only admin data.
-- The tables exist since schema.sql but no stage ever seeded them or
-- replaced their permissive demo policy: the app's centers/zones lived
-- only in the blob (geoSave/geoDelete/geoToggleActive wrote state).
-- Stage 2 superseded their PRICING role with the geo_* hierarchy, but
-- the lists themselves are still displayed everywhere (center names,
-- legacy zone names on bookings/parcels) and the admin still edits
-- them. This section seeds the canonical lists (the exact values the
-- blob seed carried — 7 centers, 15 zones), drops demo_anon_all, and
-- applies the Stage 2 geo_* policy pattern: read for every signed-in
-- user, write for admin only (direct REST, like geo_localities /
-- route_pricing). Center coordinates are NOT in this table (the
-- geography column stays unused); the client keeps its bundled
-- CENTER_COORDS constants for lat/lng, exactly as it did for the blob.
insert into public.centers (id, name, active) values
  ('mafraq','المفرق',true),
  ('amman','عمّان',true),
  ('zarqa','الزرقاء',true),
  ('irbid','إربد',true),
  ('ramtha','الرمثا',true),
  ('jerash','جرش',true),
  ('ajloun','عجلون',true)
on conflict (id) do nothing;

insert into public.zones (id, center_id, name, type, surcharge, distance_km, active) values
  ('z-mafraq-base','mafraq','مركز المفرق','base',null,0,true),
  ('z-mgheer','mafraq','مغير السرحان','subzone',null,13,true),
  ('z-manshieh','mafraq','المنشية','subzone',null,10,true),
  ('z-sama','mafraq','سما السرحان','outside',null,27,true),
  ('z-amman-base','amman','مركز عمّان (المحطة)','base',null,0,true),
  ('z-sweileh','amman','صويلح','subzone',null,9,true),
  ('z-markah','amman','ماركا','subzone',null,8,true),
  ('z-zarqa-base','zarqa','مركز الزرقاء','base',null,0,true),
  ('z-russeifa','zarqa','الرصيفة','subzone',null,12,true),
  ('z-irbid-base','irbid','مركز إربد','base',null,0,true),
  ('z-husun','irbid','الحصن','subzone',null,8,true),
  ('z-ramtha-base','ramtha','مركز الرمثا','base',null,0,true),
  ('z-jerash-base','jerash','مركز جرش','base',null,0,true),
  ('z-ajloun-base','ajloun','مركز عجلون','base',null,0,true),
  ('z-kufranja','ajloun','كفرنجة','subzone',null,14,true)
on conflict (id) do nothing;

alter table public.centers enable row level security;
drop policy if exists demo_anon_all on public.centers;
drop policy if exists centers_read on public.centers;
create policy centers_read on public.centers
  for select to authenticated using (true);
drop policy if exists centers_write_admin on public.centers;
create policy centers_write_admin on public.centers
  for insert to authenticated with check (public.is_admin());
drop policy if exists centers_update_admin on public.centers;
create policy centers_update_admin on public.centers
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists centers_delete_admin on public.centers;
create policy centers_delete_admin on public.centers
  for delete to authenticated using (public.is_admin());
revoke all on table public.centers from anon;

alter table public.zones enable row level security;
drop policy if exists demo_anon_all on public.zones;
drop policy if exists zones_read on public.zones;
create policy zones_read on public.zones
  for select to authenticated using (true);
drop policy if exists zones_write_admin on public.zones;
create policy zones_write_admin on public.zones
  for insert to authenticated with check (public.is_admin());
drop policy if exists zones_update_admin on public.zones;
create policy zones_update_admin on public.zones
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists zones_delete_admin on public.zones;
create policy zones_delete_admin on public.zones
  for delete to authenticated using (public.is_admin());
revoke all on table public.zones from anon;
