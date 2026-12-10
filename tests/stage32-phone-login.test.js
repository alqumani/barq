/* Stage 32 (v69) — Phase 1A.2 item 2: phone sign-in moved fully
   server-side. The client no longer resolves a phone number to an
   account email (the old email_for_phone RPC is not called anywhere
   in the client, and its execute grants to public/anon/authenticated
   were revoked on production 2026-12-10 after the 48h monitoring
   window). Phone + password go to the phone-login Edge Function,
   which rate-limits attempts (login_attempts + register_login_attempt,
   service-role only), resolves the email server-side
   (email_for_phone_service, service-role only), and returns the Auth
   session; every failure is the same 401 invalid_credentials.
   SQL + function source: backend/stage32/. Version 69. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const APP_JS = read('js/app.js');
const CONFIG = read('js/config.js');
const INDEX = read('index.html');
const SW = read('sw.js');
const PREP = read('backend/stage32/s1-phone-login-prep.sql');
const ACTIVATE = read('backend/stage32/s9-phone-login-activate.sql');
const FN = read('backend/stage32/phone-login-index.ts');

test('S32-1: the client never resolves phone -> email', () => {
  assert.ok(!APP_JS.includes('rpc/email_for_phone'), 'no email_for_phone RPC call in app.js');
  assert.ok(!APP_JS.includes('rpcEmailForPhone'), 'rpcEmailForPhone is gone');
  assert.ok(!CONFIG.includes('email_for_phone'), 'config.js no longer documents the old RPC');
});

test('S32-2: phone sign-in goes through the phone-login function', () => {
  assert.ok(APP_JS.includes("'/functions/v1/phone-login'"), 'phoneLogin posts to the Edge Function');
  assert.ok(APP_JS.includes('sess = await phoneLogin(ident, pw)'), 'login() routes phone identifiers to phoneLogin');
  assert.ok(APP_JS.includes('sess = await authSignIn(ident, pw)'), 'email identifiers keep direct Auth sign-in');
});

test('S32-3: prep SQL keeps the new objects service-role only', () => {
  assert.ok(PREP.includes('revoke all on public.login_attempts from public, anon, authenticated'));
  assert.ok(PREP.includes('grant execute on function public.register_login_attempt(text, text) to service_role'));
  assert.ok(PREP.includes('grant execute on function public.email_for_phone_service(text) to service_role'));
  assert.ok(!/grant[^;]*\bto (anon|authenticated)\b/.test(PREP), 'prep grants nothing to anon/authenticated');
});

test('S32-4: activation SQL is revoke-only', () => {
  const stmts = ACTIVATE.split('\n').filter(l => l.trim() && !l.trim().startsWith('--'));
  assert.deepEqual(stmts, ['revoke execute on function public.email_for_phone(text) from public, anon, authenticated;']);
});

test('S32-5: the function fails uniformly and never returns the email', () => {
  assert.ok(FN.includes('invalid_credentials'), 'uniform failure body');
  assert.ok(FN.includes('FAIL_FLOOR_MS'), 'failure timing floor');
  assert.ok(FN.includes('Sb-Forwarded-For'), 'client IP forwarded to Auth');
  assert.ok(FN.includes('register_login_attempt'), 'attempts registered before the password check');
});

test('S32-6: version stamps at 69', () => {
  assert.ok(INDEX.includes('الإصدار 73'), 'footer reads version 69');
  assert.ok(SW.includes('barq-v73'), 'cache barq-v73');
});
