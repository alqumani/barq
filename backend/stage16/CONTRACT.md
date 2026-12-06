# BARQ Stage 16 (client v48) — auth-screen UX (the owner's 8-point review)

**CLIENT ONLY — this stage has NO SQL.** There is nothing to apply in
Supabase, no RPC, no table, no settings key. The package is this note
plus the client files. Cutover = publish the v48 client files;
rollback = republish the v47 client files (index.html, sw.js,
js/config.js, js/app.js, css/style.css) — no data is involved either
way.

## Provenance

The owner relayed an 8-point UX review of the auth screen on
2026-12-06 16:40. Every point was verified accurate against the
`loginView()` code the same day, and the owner ordered the fixes
executed **LAST** — after all his earlier orders (Bundles 2–3, group
booking + waitlist, hybrid locations, direct car). This stage is that
execution. It is presentation and structure ONLY: the four auth
actions (`A.login` / `A.register` / `A.forgotPassword` /
`A.resetPassword`) are **byte-identical to v47**, pinned by sha256 in
the stage tests (A9), and every field `name` the handlers read is
unchanged.

## The 8 points → what changed

1. **Tabs.** The stacked card (login form, then a register form below
   it) is split into two tabs at the top of the card —
   «تسجيل الدخول | حساب جديد» — driven by a new session-only
   `ui.authTab` (default `'login'`) and a new presentation action
   `A.setAuthTab`. Each tab renders only its own form (a ternary in
   `loginView`). The tab bar reuses the existing `.tabs` component
   styles (royal active state), with `.auth-tabs button` adding
   flex/min-height 44px. The login panel keeps its
   `<h2>تسجيل الدخول</h2>` heading; the register panel keeps its
   «إنشاء حساب جديد (راكب — …)» heading.
2. **Duplicated branding.** The in-card brand hero (110px logo +
   «بَرق | BARQ» + tagline) is removed; the card now starts with the
   tabs. The top bar in index.html already carries the logo and the
   exact tagline — untouched. This is layout de-duplication, **not**
   identity work: no logo, colour, or tagline text changed anywhere.
3. **Bottom cut-off.** `.login-wrap` gains
   `padding-bottom: calc(28px + env(safe-area-inset-bottom))`
   (css/style.css, Stage 16 block), so both tabs' submit buttons are
   always fully reachable above the iOS home indicator / browser
   chrome.
4. **Password visibility.** Each password input is wrapped in
   `.pw-wrap` with a `.pw-eye` toggle button («إظهار»/«إخفاء»,
   `A.togglePw(this)` — a new presentation-only action that flips the
   input's `type` between `password` and `text`). **Finding:** the
   reset form renders **no password input** — it collects an email
   and Supabase Auth emails a recovery link; the new password is set
   on Supabase's hosted page. So exactly two toggles exist (login,
   register); there is nothing to toggle in the reset form.
5. **Placeholders.** All seven auth inputs now carry an Arabic
   placeholder: identifier «البريد الإلكتروني أو رقم الهاتف»
   (already present in v47), login password «كلمة المرور», register
   name «الاسم الكامل», phone «رقم الهاتف», both emails
   «البريد الإلكتروني», register password «كلمة المرور».
6. **Input types.** Register phone: `type="tel"` + `inputmode="tel"`
   (was a bare input in v47). Emails keep `type="email"` (already
   correct — verified, both register and reset). The identifier keeps
   `type="text"` (it accepts email OR phone; its semantics are
   unchanged).
7. **Autocomplete.** identifier `username` (already present in v47),
   login password `current-password`, register password
   `new-password`, register name `name`, register phone `tel`,
   register + reset emails `email`.
8. **Forgot-password placement.** «نسيت كلمة المرور؟» moved from
   after the submit button to **directly under the login password
   field** (before the inline error box and the submit), as
   `.forgot-link` — `display:inline-flex; min-height:44px` touch
   target. Its wiring (`A.forgotPassword(event)`) is unchanged, and
   the reset form still renders inside the login tab when
   `ui.resetOpen` is set.

## Deliberate carried-test update (flagged, not silent)

`tests/tagline.test.js` **T1** pinned the v14 decision "tagline at
the logo — on the login hero and in the app header": it asserted the
in-card hero exists in `loginView` with the tagline under it. Point 2
of the owner's review explicitly orders that hero removed, so T1 as
written cannot survive this stage. T1 was rewritten to pin the NEW
invariant — no `brand-hero` and no tagline copy inside the login
card; the tagline lives at the logo in the app header — and its
header comment records the supersession. T2 (header tagline, exact
text), T3 (old comma tagline banned everywhere), and T4 (login title
exactly «تسجيل الدخول») are unchanged and still pass. No other
carried test needed editing beyond the routine version re-pins
(«الإصدار 47»→48, `barq-v47`→`barq-v48` across the older suites).

## Not changed

- The four auth actions' bodies, validation, RPC calls
  (`email_for_phone`, Auth sign-in/sign-up/recover), and error
  handling — sha256-pinned (test A9).
- Field names (`identifier`, `password`, `name`, `phone`, `email`)
  and the forms' `onsubmit` handlers.
- `A.loginFieldEdit` / `A.closeReset` bodies.
- Logo, colours, tagline text (identity remains ON HOLD per the
  owner's 2026-12-06 01:17 order).
- Every other screen; no SQL; no settings; no backend file.

## Files

- `js/app.js` — `ui.authTab` init; new `A.setAuthTab` / `A.togglePw`;
  `loginView()` rewritten as above.
- `css/style.css` — the Stage 16 block after the `.login-wrap .card`
  rule (`.login-wrap` safe-area padding, `.auth-tabs`, `.pw-wrap`,
  `.pw-eye`, `.forgot-row`, `.forgot-link`) — existing palette vars
  only.
- `index.html` — footer «الإصدار 48».
- `sw.js` — cache `barq-v48`.
- `js/config.js` — STAGE 16 header block.
- `tests/v48-stage16-auth-ux.test.js` — new A1–A10.
- `tests/tagline.test.js` — T1 superseded as documented above.
- Older suites — version re-pins only.

## Verification

- `TZ=UTC node --test tests/*.js` → **361/361 pass** (351 at v47 +
  10 new A-tests; tagline T1 updated in place).
- A9's sha256 pins were computed from the v47 bodies and match the
  v48 file exactly — proof the four actions did not move.

## Rollback

Republish the v47 copies of the five client files. No SQL rollback
exists or is needed.
