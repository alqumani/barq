/* BARQ – برق | Supabase connection config (stage 1 sync bridge)
   Loaded BEFORE js/app.js (see index.html).

   The anon key below is the PUBLIC anon key of the live project — it is
   designed to ship in client code and is safe to publish ONLY because Row
   Level Security is enabled on every table (backend/schema.sql).
   NEVER put the service_role key (or the database password) in this file
   or anywhere in the frontend.

   NOTE: the demo RLS policies are PERMISSIVE (anon can read/write) so the
   demo/pilot app can run on this key. Before production go-live, replace
   them with per-role policies and Supabase Auth — see the hardening path
   in the header of backend/schema.sql. */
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
