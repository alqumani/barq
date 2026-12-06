# BARQ Stage 20 — admin unification + the owner's logo (v52)

Two owner decisions, 2026-12-06 evening, executed in one release:

## 1. Admin shell unified with the identity (owner tap, 22:01)

«وحّد ألوان لوحة الإدارة مع الهوية الجديدة» — the `.bqdash` shell
keeps the Stage 17 mockup's structure, layout and components
byte-for-byte; only its colour variables moved to the Stage 19
identity:

- Light: `--bg #F5F5F5`, `--ink #111111`, `--muted #5F5F5F`,
  `--line #E3E3E3`, `--head #111111` (black header), `--brand #111111`
  with `--brand-soft #FBF3D3` (the identity tint — yellow never
  carries small text on white, per the guidelines §4).
- Dark: `--bg #111111`, `--surface #1C1C1C`, `--ink #F5F5F5`,
  `--brand #F4C430` (yellow is high-contrast on dark), `--brand-soft
  #3A3312`, `--head #000000`.
- The header logo tile is now electric yellow with a black bolt glyph
  in both modes; scrim/shadows neutralised. Semantic good/warn
  colours unchanged. Stage 17's D7 pins updated to the new values
  with the order recorded; Stage 19's I9 pin reversed (exclusion →
  unification).

## 2. The owner's logo replaces the redrawn road symbol (22:02)

Amad sent his own logo design (a concept sheet: a bold geometric
**"B" monogram** whose left stroke is the yellow lightning bolt,
with «برق» set in a heavy geometric Arabic style) and ordered it
used as-is: «ودي تحطه نفس التصميم ونفس كتابة كلمة برق».

- The mark was **redrawn as clean vector** from the reference image
  (silhouette-measured from the supplied JPG; two render iterations
  compared against the reference). Geometry pinned in
  `tests/stage19-identity.test.js` (I4). Assets replaced in place:
  `assets/logo-symbol.svg`, `assets/logo-symbol-dark.svg`,
  `assets/logo-lockup.svg`, `icon.svg`, and the rendered PNGs
  (`icon-192/512`, `logo-original`). The Stage 19 road symbol is
  retired; its files were replaced, not kept in parallel.
- **Wordmark:** «برق» now renders in **Cairo Black (900)** — the
  heavy geometric style closest to the reference wordmark — in the
  app header (`.logo`), the splash, and the lockup SVG. Cairo
  (700;900) added to the fonts link; Plex Arabic remains the UI font.
- **Standing note:** if the designer delivers the original vector
  files (SVG/AI/EPS), they replace this redraw 1:1 — the redraw is
  faithful but hand-measured from a raster concept sheet.

## 3. Verification

Suite 451/451 locally (Stage 17 D7 + Stage 19 I4/I9 pins updated
deliberately; version re-pins 51→52). Fresh-clone suite + live
«الإصدار 52» check after publish (TEST_RESULTS §58).
