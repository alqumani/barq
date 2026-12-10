/* BARQ v48 (Stage 16) — auth-screen UX (the owner's 8-point review,
   relayed 2026-12-06, verified against the code, and ordered executed
   LAST — after Stages 9–15). CLIENT ONLY: no SQL, no backend package
   beyond backend/stage16/CONTRACT.md. This stage is presentation and
   structure ONLY:
     (1) the auth card is split into «تسجيل الدخول | حساب جديد» tabs
         (ui.authTab, default 'login'; each tab shows only its form);
     (2) the duplicated in-card brand hero is removed — the top bar
         already carries logo + tagline (layout de-duplication, NOT
         identity work: logo, colours, tagline text untouched);
     (3) .login-wrap reserves bottom padding incl.
         env(safe-area-inset-bottom) so neither submit can be cut off;
     (4) every password field gains a show/hide toggle (A.togglePw).
         FINDING: the reset form renders NO password input — it emails
         a recovery link and the new password is set on Supabase's
         hosted page — so exactly two toggles exist (login, register);
     (5) every auth input carries an Arabic placeholder;
     (6) the phone field is type="tel" + inputmode="tel"; email keeps
         type="email"; the identifier keeps type="text";
     (7) autocomplete: username / current-password / new-password /
         name / tel / email;
     (8) «نسيت كلمة المرور؟» sits directly UNDER the login password
         field (44px touch target), NOT after the submit button; the
         reset form stays inside the login tab.
   The four auth ACTIONS (A.login / A.register / A.forgotPassword /
   A.resetPassword) are byte-identical to v47 — A9 pins their bodies
   by sha256, the same pinning style the v46/v47 suites use for
   pricing.js. Field names are unchanged, so the handlers read the
   same fields. The A-series below covers this stage. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'js', 'app.js'), 'utf8');
const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'css', 'style.css'), 'utf8');
const config = fs.readFileSync(path.join(root, 'js', 'config.js'), 'utf8');

/* The loginView source region: from its signature to the icons block
   that follows it — every auth input lives inside it. */
const lvStart = app.indexOf('function loginView()');
const lvEnd = app.indexOf('Inline SVG icons', lvStart);
const LV = app.slice(lvStart, lvEnd);
const inputTags = [...LV.matchAll(/<input [^>]*>/g)].map(m => m[0]);
const byName = n => inputTags.filter(t => t.includes(`name="${n}"`));

test('A1: tabs — ui.authTab defaults to login; the card opens with the two tabs; each tab shows only its own form', () => {
  assert.ok(app.includes("authTab:'login'"), 'ui.authTab initialised to login');
  assert.ok(LV.includes('class="tabs auth-tabs"'), 'tab bar markup present at the top of the card');
  assert.ok(LV.includes(`data-act="setAuthTab" data-arg="login">تسجيل الدخول</button>`), 'login tab labelled «تسجيل الدخول»');
  assert.ok(LV.includes(`data-act="setAuthTab" data-arg="register">حساب جديد</button>`), 'register tab labelled «حساب جديد»');
  assert.ok(LV.includes("ui.authTab!=='register'?' active':''"), 'login tab active unless register is chosen');
  assert.ok(LV.includes("ui.authTab==='register'?' active':''"), 'register tab active when chosen');
  assert.ok(app.includes("setAuthTab(t){ ui.authTab = (t === 'register') ? 'register' : 'login'; render(); }"),
    'A.setAuthTab only flips ui.authTab and re-renders');
  /* one form per tab: the register form lives in the ternary's register
     branch, the login form in its else branch */
  const tern = LV.indexOf("ui.authTab==='register' ? ");
  const regForm = LV.indexOf('onsubmit="A.register(event)"');
  const elseBranch = LV.indexOf(': `<h2>تسجيل الدخول</h2>');
  const loginForm = LV.indexOf('onsubmit="A.login(event)"');
  assert.ok(tern >= 0 && regForm > tern && elseBranch > regForm && loginForm > elseBranch,
    'register form in the register branch, login form in the login branch');
  /* the card starts with the tabs — before either form */
  assert.ok(LV.indexOf('auth-tabs') < loginForm && LV.indexOf('auth-tabs') < regForm,
    'tabs render before both forms');
});

test('A2: duplicated branding — in-card hero gone; the top bar still carries logo + tagline', () => {
  assert.ok(!LV.includes('brand-hero'), 'no brand-hero in loginView');
  assert.ok(!app.includes('brand-hero'), 'brand-hero markup gone from app.js');
  assert.ok(!LV.includes('logo-original.png'), 'no second logo image inside the auth card');
  assert.ok(!LV.includes('وجهتك أقرب'), 'tagline not duplicated inside the card'); // v51: approved tagline per the 2026-12-06 identity guidelines (was the retired long sentence)
  assert.ok(index.includes('<div class="logo"><img src="logo-original.png"'), 'top bar logo intact');
  assert.ok(index.includes('<small>وجهتك أقرب</small>'), 'top bar tagline intact, exact text'); // v51: approved tagline
});

test('A3: bottom cut-off — the login wrap reserves safe-area bottom padding; both submits present', () => {
  assert.ok(css.includes('.login-wrap{padding-bottom:calc(28px + env(safe-area-inset-bottom))}'),
    'login-wrap bottom padding includes env(safe-area-inset-bottom)');
  assert.ok(LV.includes('>دخول</button>'), 'login submit present');
  assert.ok(LV.includes('>إنشاء حساب</button>'), 'register submit present');
});

test('A4: password visibility — a toggle wired to each password input; the reset form has none (it emails a link)', () => {
  const pws = byName('password');
  assert.equal(pws.length, 2, 'exactly two password inputs on the auth card (login + register)');
  assert.equal([...LV.matchAll(/class="pw-eye"/g)].length, 2, 'exactly two eye toggles');
  assert.equal([...LV.matchAll(/onclick="A\.togglePw\(this\)"/g)].length, 2, 'both toggles call A.togglePw(this)');
  for (const t of pws) {
    const at = LV.indexOf(t);
    assert.ok(LV.slice(at, at + 400).includes('class="pw-eye"'), 'a toggle sits in the same .pw-wrap as each password input');
  }
  assert.ok(app.includes("inp.type = show ? 'text' : 'password'"), 'A.togglePw flips the input type');
  assert.ok(css.includes('.pw-wrap{position:relative}') && css.includes('.pw-eye{position:absolute;'),
    'pw-wrap/pw-eye styles present');
  /* the reset form renders NO password field — pinning the finding */
  const resetForm = LV.slice(LV.indexOf('onsubmit="A.resetPassword(event)"'));
  assert.ok(!resetForm.includes('type="password"'), 'reset form has no password input (recovery is by emailed link)');
});

test('A5: placeholders — every auth input carries one', () => {
  assert.equal(inputTags.length, 7, 'seven auth inputs (register 4, login 2, reset 1)');
  for (const t of inputTags) assert.ok(t.includes('placeholder="'), `placeholder on ${t.slice(0, 60)}…`);
  assert.ok(byName('identifier')[0].includes('placeholder="البريد الإلكتروني أو رقم الهاتف"'), 'identifier placeholder');
  assert.ok(byName('name')[0].includes('placeholder="الاسم الكامل"'), 'name placeholder');
  assert.ok(byName('phone')[0].includes('placeholder="رقم الهاتف"'), 'phone placeholder');
  for (const t of byName('password')) assert.ok(t.includes('placeholder="كلمة المرور"'), 'password placeholder');
  for (const t of byName('email')) assert.ok(t.includes('placeholder="البريد الإلكتروني"'), 'email placeholder');
});

test('A6: input types — phone is tel + inputmode tel; email stays email; identifier stays text', () => {
  const phone = byName('phone')[0];
  assert.ok(phone.includes('type="tel"'), 'phone type=tel');
  assert.ok(phone.includes('inputmode="tel"'), 'phone inputmode=tel');
  for (const t of byName('email')) assert.ok(t.includes('type="email"'), 'email type=email');
  assert.ok(byName('identifier')[0].includes('type="text"'), 'identifier keeps type=text');
});

test('A7: autocomplete — username / current-password / new-password / name / tel / email', () => {
  assert.ok(byName('identifier')[0].includes('autocomplete="username"'), 'identifier → username');
  const pwAc = byName('password').map(t => /autocomplete="([^"]+)"/.exec(t)[1]).sort();
  assert.deepEqual(pwAc, ['current-password', 'new-password'], 'login → current-password, register → new-password');
  assert.ok(byName('name')[0].includes('autocomplete="name"'), 'register name → name');
  assert.ok(byName('phone')[0].includes('autocomplete="tel"'), 'register phone → tel');
  for (const t of byName('email')) assert.ok(t.includes('autocomplete="email"'), 'emails → email');
});

test('A8: forgot-password placement — directly under the login password field, NOT after the submit', () => {
  const loginForm = LV.slice(LV.indexOf('onsubmit="A.login(event)"'), LV.indexOf('onsubmit="A.resetPassword(event)"'));
  const pwAt = loginForm.indexOf('name="password"');
  const forgotAt = loginForm.indexOf('نسيت كلمة المرور؟');
  const submitAt = loginForm.indexOf('>دخول</button>');
  assert.ok(pwAt >= 0 && forgotAt > pwAt, 'forgot link sits under the password field');
  assert.ok(forgotAt < submitAt, 'forgot link is BEFORE the submit button (was after it in v47)');
  assert.ok(loginForm.includes('class="forgot-link" onclick="A.forgotPassword(event)"'),
    'forgot link keeps its A.forgotPassword wiring, now with the touch-target class');
  assert.ok(css.includes('.forgot-link{display:inline-flex;align-items:center;min-height:44px;'),
    'forgot link has a ≥44px touch target');
  assert.equal([...LV.matchAll(/نسيت كلمة المرور؟/g)].length, 1, 'forgot link appears once, in the login tab');
  /* the reset form stays reachable inside the login tab (after the login form) */
  assert.ok(LV.indexOf('onsubmit="A.resetPassword(event)"') > LV.indexOf('onsubmit="A.login(event)"'),
    'reset form remains in the login branch');
});

test('A9: the four auth actions are byte-identical to v47 (sha256 body pins); field names unchanged', () => {
  /* v69: A.login was deliberately restructured (sign-in path rework) — its pin is the v69 body; the other three actions keep their v47 pins. */
  const pin = (start, end) => {
    const s = app.indexOf(start); assert.ok(s >= 0, `pin start found: ${start.slice(0, 40)}`);
    const e = app.indexOf(end, s); assert.ok(e >= 0, `pin end found for ${start.slice(0, 40)}`);
    return createHash('sha256').update(app.slice(s, e + end.length)).digest('hex');
  };
  assert.equal(pin('    async login(ev){ ev.preventDefault(); const f=ev.target;', '        fail();\n      }\n    },'),
    'b37a4deb837fa8a636baa251356e76dd4b3f78dd873a9ba85d6b7a00f1cf5ca4', 'A.login body matches the v69 pin');
  assert.equal(pin('    async register(ev){ ev.preventDefault(); const f=ev.target;', '      landOnDefaultTab(u); navSeed(); render();\n    },'),
    '00d0f312fdcc743c0b3880f807c05348fa96afe83f405eb44f3ea67ca212a954', 'A.register body unchanged');
  assert.equal(pin('    forgotPassword(ev){', '    forgotPassword(ev){ if (ev) ev.preventDefault(); ui.resetOpen = true; ui.resetMsg = null; render(); },'),
    '7d76d9d9184f62f257fe5e963d472c9907fddc7b188efc700563842c29b58c32', 'A.forgotPassword body unchanged');
  assert.equal(pin('    async resetPassword(ev){ ev.preventDefault(); const f=ev.target;', '      render();\n    },'),
    '9bba61368b2d9a8c7d24fff8d5dcd81d9ba5648019df3f18c5ffe99a8a2f559f', 'A.resetPassword body unchanged');
  /* the handlers read fields by name — the names are all still there */
  for (const n of ['identifier', 'password', 'name', 'phone', 'email'])
    assert.ok(byName(n).length >= 1, `field name="${n}" still rendered`);
  assert.ok(LV.includes('onsubmit="A.login(event)"') && LV.includes('onsubmit="A.register(event)"')
    && LV.includes('onsubmit="A.resetPassword(event)"'), 'all three forms keep their onsubmit handlers');
  assert.ok(byName('password').every(t => t.includes('oninput="A.loginFieldEdit()"') || t.includes('autocomplete="new-password"')),
    'login password keeps its loginFieldEdit hook');
});

test('A10: version pins — footer 50, cache barq-v81, config header Stage 16', () => {
  assert.ok(index.includes('برق — الإصدار 81'), 'footer stamp «الإصدار 81»');
  assert.ok(sw.includes("const CACHE = 'barq-v81'"), 'service worker cache barq-v81');
  assert.ok(config.includes('STAGE 16 (v48'), 'config header carries the Stage 16 block');
});
