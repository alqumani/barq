/* BARQ – برق | Supabase connection config (sync bridge + Auth)
   Loaded BEFORE js/app.js (see index.html).

   The anon key below is the PUBLIC anon key of the live project — it is
   designed to ship in client code. NEVER put the service_role key (or the
   database password) in this file or anywhere in the frontend.

   FOUNDATION STAGE 1 (v33, 2026-12-05 — backend/stage1-auth-rls.sql):
   sign-in is Supabase Auth (this file's URL + anon key reach the Auth API
   and the email_for_phone RPC only), and the app_state blob is read/written
   exclusively through the pull_state/push_state RPCs with the signed-in
   user's JWT — the SQL drops the app_state demo policy and revokes its
   direct table privileges. Until that SQL is applied the live project
   still has the old PERMISSIVE demo policies (anon can read/write), and
   the other 17 tables keep their demo policies until their own migration
   stages (audit §14). Do not mistake "RLS enabled" for "RLS enforced"
   on those tables yet.

   FOUNDATION STAGE 2 (v34, 2026-12-05 — backend/stage2-reference-data.sql):
   geography (geo_govs/liwas/areas/localities), route_pricing and settings
   move to relational tables with per-role RLS; the app reads them with the
   same JWT (public_config view for the non-CliQ knobs, settings table
   admin-only for the CliQ aliases). The blob's geo/settings sections are
   read- and write-ignored after cutover. Nothing in this file changes:
   the same URL + anon key reach the new tables through PostgREST. */
window.BARQ_CONFIG = {
  // Google Maps API key — مفتاح المالك، وُصل في الإصدار 18 (2026-12-04).
  // Created in the owner's Google Cloud project (barq-516718) and restricted
  // by HTTP referrer (https://alqumani.github.io/* + localhost) and to three
  // APIs only: Maps JavaScript API + Geocoding API + Distance Matrix API.
  // A referrer-restricted browser key is designed to ship in client code.
  // Empty ('') = maps OFF: the app behaves exactly as before — no map UI anywhere.
  // فارغ ('') = الخرائط معطّلة: التطبيق يتصرف تماماً كما كان — لا واجهة خرائط إطلاقاً.
  // NEVER put any other secret (service_role key, DB password…) in this file.
  GOOGLE_MAPS_API_KEY: 'AIzaSyB8Gpw4ae3DsFWqdgxTizvwo2hcjCLsjB4',
  supabaseUrl: 'https://ugrpfxakunipipmkvhsd.supabase.co',
  supabaseAnonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InVncnBmeGFrdW5pcGlwbWt2aHNkIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYzODc3NDEsImV4cCI6MjExMTk2Mzc0MX0.dW-6VaG5l2QEqO3rVlz_iUFA4prp7l99XXpch-J8OkY',
  appStateId: 1,   // the single app_state row this build syncs through
  pollSeconds: 25  // refresh interval for picking up other devices' changes
};
