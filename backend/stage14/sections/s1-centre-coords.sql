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
