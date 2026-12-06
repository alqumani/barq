-- s3 — Stage 8 (audit M2): privileged-column guards for
-- driver_profiles and documents, on the same pattern as the users
-- guard (s2 — SECURITY INVOKER + executor gate + admin pass).
--
-- Until now the Stage 3 owner-update policies let a driver rewrite
-- his OWN row wholesale: a pending applicant could set
-- verification = 'approved' and rating = 5 on himself, and set his
-- documents' status = 'approved' — no admin review anywhere, while
-- the admin UI reads exactly those fields as the review outcome.
-- (Full self-approval was still fenced elsewhere — subscriptions
-- are admin/RPC-written and profiles.role changes only via admin
-- RPCs — but the forged verification/rating/document states were
-- real, and dispatch reads verification.)
--
-- Protected columns:
--   driver_profiles: verification, rating, rating_count.
--     Legitimate writers: admin_approve_driver (definer RPC — passes
--     via the executor gate), rate_booking (definer RPC — same),
--     and an admin's direct write (is_admin). Everything the driver
--     legitimately edits himself — accepting, zones_served,
--     base_center_id, cliq_alias, parcel preferences, photo_path —
--     is NOT in the list and keeps working.
--   documents: status (the review outcome).
--     number / expiry_date / file_ref are the driver's own uploads
--     and stay self-writable.
create or replace function public.driver_profiles_protect_privileged_columns()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;  -- definer-RPC writes (owner), direct DB / service sessions: not direct API writes
  if auth.uid() is null then return new; end if;  -- no JWT: not an API session
  if public.is_admin() then return new; end if;
  if new.verification is distinct from old.verification
     or new.rating is distinct from old.rating
     or new.rating_count is distinct from old.rating_count then
    raise exception 'privileged driver profile columns are admin-only';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_driver_profiles_protect_privileged on public.driver_profiles;
create trigger trg_driver_profiles_protect_privileged before update on public.driver_profiles
  for each row execute function public.driver_profiles_protect_privileged_columns();

create or replace function public.documents_protect_privileged_columns()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;  -- definer-RPC writes (owner), direct DB / service sessions: not direct API writes
  if auth.uid() is null then return new; end if;  -- no JWT: not an API session
  if public.is_admin() then return new; end if;
  if new.status is distinct from old.status then
    raise exception 'privileged document columns are admin-only';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_documents_protect_privileged on public.documents;
create trigger trg_documents_protect_privileged before update on public.documents
  for each row execute function public.documents_protect_privileged_columns();
