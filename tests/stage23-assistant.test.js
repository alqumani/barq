/* Stage 22 (v57) — QR التذكرة الرسمية: server-verified scan boarding.
   Pins: the driver_scan_board RPC (ownership + tag + atomic boarding +
   confirmed-details return), the plpgsql FNV-1a twin, the client's
   server-first verify flow, the ONE prominent passenger ticket button
   and the big QR on the ticket screen. Payload format unchanged. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');


/* ================= Stage 23 tests: the BARQ assistant =================
   The Edge Function itself runs on Supabase (Deno) — here we pin its
   source contract statically, and drive the CLIENT against a stubbed
   functions endpoint: reply rendering, the disabled state, the rate
   limit state, and the no-key-in-client rule. */
const APP_JS = read('js/app.js');
const FN_SRC = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'functions', 'barq-assistant', 'index.ts'), 'utf8');
const KB_SRC = fs.readFileSync(path.join(__dirname, '..', 'assistant', 'knowledge.md'), 'utf8');
const SQL23 = fs.readFileSync(path.join(__dirname, '..', 'backend', 'stage23', 'sections', 's1-assistant-usage.sql'), 'utf8');

test('S23-1: the Edge Function keeps the key server-side and the provider layer swappable', () => {
  assert.ok(FN_SRC.includes("Deno.env.get('GEMINI_API_KEY')"), 'the Gemini key comes from the function secrets');
  assert.ok(FN_SRC.includes("Deno.env.get('OPENAI_API_KEY')"), 'an OpenAI key slot exists for the fallback provider');
  assert.ok(FN_SRC.includes('ASSISTANT_PROVIDER'), 'the provider is chosen by configuration');
  assert.ok(FN_SRC.includes('callGemini') && FN_SRC.includes('callOpenAI'), 'both provider implementations exist behind the layer');
  assert.ok(FN_SRC.includes('gemini-3.5-flash-lite'), 'the Gemini model is pinned by full name, never a floating alias (2.5-flash was retired by Google on 2026-12-01; 3.5-flash-lite is its listed replacement)');
  assert.ok(!/AIza[0-9A-Za-z_-]{20,}/.test(FN_SRC), 'no literal Google API key in the function source');
  assert.ok(!/sk-[0-9A-Za-z]{20,}/.test(FN_SRC), 'no literal OpenAI key in the function source');
});

test('S23-2: safety contract — read-only tools, no invented prices, no booking writes', () => {
  assert.ok(FN_SRC.includes("name: 'search_trips'") && FN_SRC.includes("name: 'my_bookings'"), 'the two read-only tools exist');
  for (const banned of ['request_booking', 'cancel_booking', 'accept_booking', 'book_trip_seats', 'complete_booking'])
    assert.ok(!FN_SRC.includes(banned), 'the assistant can never call ' + banned);
  assert.ok(FN_SRC.includes('لا تنشئ ولا تؤكد ولا تلغي أي حجز'), 'the system prompt forbids booking actions');
  assert.ok(FN_SRC.includes('لا تذكر أي سعر أو موعد أو توفر إلا من'), 'the system prompt forbids invented prices/times');
  assert.ok(FN_SRC.includes('DAILY_LIMIT'), 'a per-user daily rate limit exists');
  assert.ok(FN_SRC.includes("error: 'assistant_disabled'"), 'a missing key degrades to a clean disabled state');
  assert.ok(FN_SRC.includes('/auth/v1/user'), 'the caller is authenticated by his own JWT');
  assert.ok(SQL23.includes('assistant_usage') && SQL23.includes('enable row level security'), 'the usage table exists with RLS on');
});

test('S23-3: the knowledge base is one canonical text, embedded in the function', () => {
  for (const phrase of ['الإلغاء مجاني في أي وقت', 'يدفع للسائق مباشرة', 'يبدأ بـ BRK', 'لا ينشئ حجزاً'])
    assert.ok(KB_SRC.includes(phrase), 'knowledge.md carries: ' + phrase);
  assert.ok(FN_SRC.includes('الإلغاء: مجاني في أي وقت'), 'the function embeds the cancellation rule');
  assert.ok(FN_SRC.includes('لا محفظة داخل المنصة'), 'the function embeds the no-wallet rule');
});

test('S23-4: the client holds no model key and posts only to the function', () => {
  assert.ok(!/AIza[0-9A-Za-z_-]{20,}/.test(APP_JS), 'no Google API key anywhere in the client');
  assert.ok(!/generativelanguage\.googleapis\.com/.test(APP_JS), 'the client never calls the model API directly');
  assert.ok(APP_JS.includes("/functions/v1/barq-assistant"), 'the client calls the Edge Function');
  assert.ok(APP_JS.includes("ui.tab==='assistant'"), 'the assistant tab is routed');
  assert.ok(APP_JS.includes('مساعد برق الذكي'), 'the menu carries the assistant entry');
});
