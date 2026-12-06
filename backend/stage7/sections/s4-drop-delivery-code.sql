-- s4 — Stage 7 (audit H1): DROP the delivery-code mirror column.
-- Runs AFTER s1/s2 (the only two writers of the mirror are already
-- replaced) — nothing reads the column: deliver_parcel validates
-- against public.parcel_codes (Stage 4 s7c / Stage 5 s5b), and the
-- v39 client takes both codes from parcel_codes. The code values
-- themselves are NOT lost: every live parcel's codes remain in
-- parcel_codes, which is now the single source. Idempotent.
alter table public.parcels drop column if exists delivery_code;
