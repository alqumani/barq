/* Stage 19 (v51) — the owner's Brand Identity Guidelines applied
   (Barq_Brand_Identity_Guidelines_for_Muse.docx, 2026-12-06).
   The identity: electric yellow #F4C430 + black #111111 + off-white
   #F5F5F5; the lightning bolt and the road are ONE symbol; the approved
   tagline is «وجهتك أقرب» (pinned in tagline.test.js). Yellow is an
   accent for primary actions and interaction points — never a flood
   colour and never small text on white (guidelines §4), so small
   brand-coloured text uses the accessible dark-amber derivative.
   The admin shell (.bqdash) initially kept the owner's dashboard
   palette; at v52 (Stage 20) the owner ordered it unified too (I9). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const css = fs.readFileSync(path.join(root, 'css', 'style.css'), 'utf8');
const marker = '/* ===== Stage 17: admin dashboard (owner mockup) =====';
const mainCss = css.split(marker)[0];
const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(root, 'js', 'app.js'), 'utf8');
const manifest = fs.readFileSync(path.join(root, 'manifest.json'), 'utf8');
const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');

test('I1: identity tokens live in :root; the old royal palette is gone from the main shell', () => {
  assert.ok(mainCss.includes('--brand:#F4C430'), 'electric yellow token');
  assert.ok(mainCss.includes('--ink:#111111'), 'black token');
  assert.ok(mainCss.includes('--bg:#F5F5F5'), 'off-white background token');
  assert.ok(mainCss.includes('--brand-text:#7C5E00'), 'accessible text derivative token');
  for (const hex of ['#1d4ed8', '#1740b4', '#10275e', '#e9effd', '#c7d6fa', '#f4f7fe', '#d3e0fd']) {
    assert.ok(!mainCss.includes(hex), `old royal hex ${hex} gone from the main shell`);
  }
  assert.ok(!mainCss.includes('--royal:'), 'royal token definitions removed');
});

test('I2: primary actions are electric yellow with black text (guidelines §6)', () => {
  assert.ok(mainCss.includes('.btn{background:var(--brand);color:var(--ink)'), 'primary button yellow/black');
  assert.ok(mainCss.includes('.btn-cta{'), 'booking CTA component present');
  assert.ok(mainCss.includes('.tabs button.active{background:var(--brand);color:var(--ink)'), 'active tab yellow/black');
  assert.ok(mainCss.includes('.fchip.active{background:var(--brand);color:var(--ink)'), 'active filter chip yellow/black');
});

test('I3: dark identity surfaces — header, hero and auth backdrop are black', () => {
  assert.ok(mainCss.includes('header.top{background:var(--ink)'), 'header black');
  assert.ok(mainCss.includes('.hero{background:var(--ink)'), 'hero black');
  assert.ok(mainCss.includes('main:has(.login-wrap){background:var(--ink)}'), 'auth backdrop black');
  assert.ok(mainCss.includes('.logo small{display:block;font-size:11px;font-weight:600;color:#fff}'), 'header tagline in white under the gold wordmark (Stage 27, queue item 6)');
});

test('I4: the B+bolt symbol assets exist with the approved geometry and colours', () => {
  const sym = fs.readFileSync(path.join(root, 'assets', 'logo-symbol.svg'), 'utf8');
  const symDark = fs.readFileSync(path.join(root, 'assets', 'logo-symbol-dark.svg'), 'utf8');
  const lockup = fs.readFileSync(path.join(root, 'assets', 'logo-lockup.svg'), 'utf8');
  const icon = fs.readFileSync(path.join(root, 'icon.svg'), 'utf8');
  // v55: the symbol is a LITERAL contour trace of the owner's own concept
  // sheet (his order: «طبق اللي في الصورة حرفي») — the bolt overlaps the
  // slanted geometric B and the B's base bar is a separate band. These pins
  // follow the traced path data (240 x 226.3 viewBox).
  for (const [name, svg] of [['symbol', sym], ['symbol-dark', symDark], ['lockup', lockup], ['icon', icon]]) {
    assert.ok(svg.includes('M111.7,0.3'), `${name}: the traced bolt path`);
    assert.ok(svg.includes('#F4C430'), `${name}: electric yellow present`);
    assert.ok(svg.includes('M124.7,0.0'), `${name}: the traced B body`);
    assert.ok(svg.includes('M25.8,213.2'), `${name}: the B base band`);
  }
  assert.ok(sym.includes('viewBox="0 0 240.0 226.3"'), 'symbol viewBox from the trace');
  assert.ok(sym.includes('fill="#111111"'), 'light symbol: black B');
  assert.ok(symDark.includes('fill="#F5F5F5"'), 'dark symbol: off-white B');
  assert.ok(icon.includes('<rect width="512" height="512" rx="96" fill="#111111"/>'), 'app icon: black rounded tile');
  assert.ok(lockup.includes('برق'), 'lockup carries the Arabic wordmark');
  assert.ok(lockup.includes('Cairo'), 'lockup wordmark in Cairo (the reference wordmark style)');
  for (const png of ['icon-192.png', 'icon-512.png', 'logo-original.png']) {
    assert.ok(fs.statSync(path.join(root, 'assets', png)).size > 1500, `${png} rendered`);
  }
});

test('I5: PWA chrome follows the identity (black splash/theme)', () => {
  assert.ok(manifest.includes('"theme_color":"#111111"'), 'manifest theme black');
  assert.ok(manifest.includes('"background_color":"#111111"'), 'manifest splash background black');
  assert.ok(index.includes('<meta name="theme-color" content="#111111">'), 'theme-color meta black');
});

test('I6: no retired blue remains in the app code or the canvas report', () => {
  for (const hex of ['#1d4ed8', '#1740b4', '#10275e', '#2563eb']) {
    assert.ok(!app.includes(hex), `app.js free of ${hex}`);
    assert.ok(!index.includes(hex), `index.html free of ${hex}`);
  }
  assert.ok(app.includes("ctx.strokeStyle = '#F4C430'"), 'report header rule in electric yellow');
});

test('I7: the selected seat wears the brand yellow (seat map legend)', () => {
  assert.ok(mainCss.includes('.seat-sel{background:var(--brand);border-color:var(--ink);color:var(--ink)}'), 'selected seat yellow');
  assert.ok(mainCss.includes('.seat-free{background:#e7f7e7'), 'available seat stays semantic green');
});

test('I8: version stamps (current release)', () => {
  assert.ok(index.includes('الإصدار 71'), 'footer stamp v51');
  assert.ok(sw.includes('barq-v71'), 'service worker cache v51');
  assert.ok(sw.includes('./assets/logo-symbol.svg'), 'symbol cached for offline use');
});

test('I9: admin shell unified with the identity (Stage 20, owner order)', () => {
  const dash = css.split(marker)[1];
  assert.ok(dash.includes('--head:#111111'), 'admin header black');
  assert.ok(dash.includes('--brand-soft:#FBF3D3'), 'admin tint is the identity tint');
  assert.ok(dash.includes('.bqdash .logo img{width:27px'), 'admin logo tile carries the owner mark image'); // v53
  assert.ok(!dash.includes('#2a4fd0') && !dash.includes('#7f9bff'), 'mockup blues retired');
});
