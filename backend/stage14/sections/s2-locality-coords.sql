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
