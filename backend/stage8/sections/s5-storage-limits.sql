-- s5 — Stage 8 (audit L8): the private identity bucket gains
-- server-side size and type limits. Stage 3 created barq-identity
-- with no file_size_limit and no allowed_mime_types: the object
-- policies correctly confine a user to his own <auth-uuid>/ prefix,
-- but a direct Storage API upload under that prefix could be any
-- size and any type (the app re-encodes photos to JPEG, but the API
-- path does not go through the app).
--
-- Limits: 5 MiB per object (identity photos/documents are re-encoded
-- JPEGs in the app — far below this), and the document types the
-- identity flow actually carries: JPEG / PNG / WebP images + PDF.
update storage.buckets
set file_size_limit = 5242880,
    allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
where id = 'barq-identity';
