# BARQ Stage 19 — brand identity application (v51)

Owner order, 2026-12-06 21:23: **«طبق الهوية البصرية على برق»**, with
the governing document `Barq_Brand_Identity_Guidelines_for_Muse.docx`
(archived at `~/workspace/barq/brand/`). The document is the reference
wherever it differs from older material (its own §"ملحق" rule). This
order lifts the identity hold that stood since 2026-12-06 01:17.
CLIENT-ONLY stage: no SQL, no function or logic change — §11/§12 of
the guidelines require preserving every function and business rule.

## 1. What the document fixed

- **Symbol:** the lightning bolt and the road are ONE mark (never two
  separate symbols); black geometric composition + electric yellow,
  rebuilt as clean vector (the concept board's drawing is not a final
  file). Versions: symbol alone, Arabic برق, English BARQ,
  horizontal/vertical lockups, app icon.
- **Colours:** `#F4C430` electric yellow (primary actions, interaction
  points — an accent, never a flood), `#111111` black (text, icons,
  dark surfaces), `#F5F5F5` off-white (backgrounds, cards). Yellow is
  forbidden for small text on white (contrast rule, §4).
- **Tagline:** the approved slogan is **«وجهتك أقرب»** (§2) — this
  supersedes the v14 sentence «من مكانك إلى وجهتك بسرعة وسهولة.»,
  which is retired everywhere (tagline.test.js rewritten with the
  supersession recorded).
- **Type:** a modern Arabic UI font (Cairo or IBM Plex Sans Arabic) —
  the app already loads IBM Plex Sans Arabic; kept.
- **Screens (§7):** splash (symbol + برق + «وجهتك أقرب»), auth, home,
  booking flows, trips board, booking details, profile/history/
  notifications/help, driver surfaces. Home keeps BOTH the trips
  board and the direct-car option — hierarchy unchanged (the owner's
  standing vision ruling: board is the hero, direct car secondary;
  the guidelines preserve current functions/rules).
- **Design system (§8):** tokens + component states — delivered as
  `assets/DESIGN-SYSTEM.md` and implemented in `css/style.css`.
- **Palette supersession:** the new document replaces the 2026-12-05
  brief's navy/green palette (#101D35/#D7F36A) and its
  «رحلتك... مسؤوليتنا» slogan (that board remains in brand/ as
  history; the document + the owner's order govern).

## 2. Built

- **Symbol (hand-built vector, iterated on renders):** a black road
  sweeping up in perspective, its off-white dashed centre line
  following the curve, struck through by the #F4C430 bolt polygon on
  the same diagonal. `assets/logo-symbol.svg` (light),
  `assets/logo-symbol-dark.svg` (dark: off-white road, black dashes),
  `assets/logo-lockup.svg` (symbol + live-text wordmarks),
  `icon.svg` (black rounded tile + dark symbol), PNG renders
  `icon-192.png` / `icon-512.png` / `logo-original.png` (cairosvg).
- **CSS (main shell only):** the royal-blue token family replaced by
  the identity tokens (`--brand`, `--brand-press`, `--brand-text`
  accessible derivative for small text, `--brand-tint/-line/-pale`,
  `--ink`, `--bg #F5F5F5`, neutral shadows). Header black with the
  tagline in yellow; hero black; primary buttons yellow with black
  text; active tabs/chips/switch yellow; auth backdrop black; seat
  map "selected" = brand yellow; links/badges use `--brand-text`.
- **App chrome:** splash rebuilt per §7 (black, symbol tile, برق,
  «وجهتك أقرب» in yellow); canvas report/export colours moved to
  black + a yellow rule; header wordmark accent → #F4C430;
  `theme-color` + manifest theme/background → #111111; sw cache
  `barq-v51` (+ the symbol SVGs added to the offline asset list).
- **Design file:** `assets/DESIGN-SYSTEM.md` (colours, type,
  components, states, surfaces, forbidden list).

## 3. Deliberate exclusions / owner calls

- **Admin shell palette (.bqdash):** NOT recoloured. It is the
  owner's own supplied dashboard design (Stage 17, applied hours
  earlier by his direct order); the guidelines' screen list (§7)
  does not name the admin panel. Its tagline TEXT follows the global
  change; its colours await his ruling on unification. Pinned by
  test I9 so the exclusion is explicit, not an oversight.
- **PNG wordmark lockups:** not exported — Arabic shaping requires
  the product font at render time; the lockup ships as live-text SVG
  and the in-app wordmarks are HTML text. Symbol/icon PNGs (no text)
  are exported at 192/512.
- **Interaction shades:** `--brand-press` (hover) and `--brand-text`
  (small text) are functional derivatives of #F4C430, documented in
  the design system; the core values are untouched per §10.

## 4. Verification

- Suite 451/451 locally (441 prior + T5 + I1–I9; tagline.test.js and
  the v48 pins updated deliberately; version re-pins 50→51 across the
  cumulative files).
- Fresh-clone suite + live «الإصدار 51» check after publish
  (TEST_RESULTS §57).
