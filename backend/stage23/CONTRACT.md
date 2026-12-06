# Stage 23 — CONTRACT: مساعد برق الذكي (Gemini عبر Edge Function)

Owner order (2026-12-07, queued from a separate voice chat; starts after Stage 22):
an in-app customer assistant on the Gemini API through a Supabase Edge
Function, per `~/workspace/barq/ai-customer-tools-research.md`.

## Rules (owner's, hard)
1. The API key lives ONLY as a Supabase secret in the Edge Function — never
   in the GitHub Pages/browser code.
2. Swappable model layer: Gemini ↔ OpenAI behind one interface
   (`ASSISTANT_PROVIDER` secret), model names pinned by env, never "latest".
3. The assistant NEVER states a price/time except from the injected settings
   facts or tool results, and NEVER creates/confirms/cancels a booking. It
   guides, suggests real published trips, helps with booking steps, answers
   FAQs in Arabic. Tools are read-only.
4. Free-tier privacy caveat: trial only, no real customer data — the tools
   return trip data and the CALLER's own booking statuses; no names/phones
   of anyone are sent to the model. Any paid tier is the owner's money
   decision, taken before any payment/subscription.
5. If no Gemini key exists, STOP at deployment and ask the owner to create
   it (AI Studio) and set it as the function secret himself — never invent
   or borrow a key.

## Pieces
- `supabase/functions/barq-assistant/index.ts` — the function (Deno.serve):
  JWT auth (caller's own token), daily rate limit 30/user (assistant_usage,
  s1), ground-truth settings injection, tool loop (max 3 rounds) with
  read-only tools `search_trips` (published_trips under the caller's RLS)
  and `my_bookings` (own bookings under RLS), provider layer callGemini /
  callOpenAI. No key configured → 503 {error:'assistant_disabled'}.
- Client: «مساعد برق» tab (both shells, menu + home tile), chat UI in
  app.js (`assistantView`, `A.assistantSend`), posts the last 10 turns with
  the session JWT to /functions/v1/barq-assistant; graceful Arabic states
  for disabled / rate-limited / provider errors.
- `assistant/knowledge.md` — the canonical knowledge text embedded in the
  function's system prompt.

## Deployment (owner step inside it)
1. Apply s1 via the SQL editor.
2. Dashboard → Edge Functions → create `barq-assistant`, paste index.ts.
3. OWNER sets the secret GEMINI_API_KEY (his AI Studio key) — Rumi never
   sees it. Optionally ASSISTANT_PROVIDER / GEMINI_MODEL.
4. Live check: assistant answers from real data; disabled-state check by
   removing the secret is NOT done live (would break the trial) — the 503
   path is covered by code review + client handling tests.
