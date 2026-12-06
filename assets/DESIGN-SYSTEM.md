# BARQ Design System — نظام تصميم برق

The organized design file required by the owner's Brand Identity
Guidelines (2026-12-06, §8/§11). Source of truth for colours, type,
components and states in the product. Implemented in `css/style.css`
(passenger/driver shells) at v51 (Stage 19).

## 1. The symbol

The mark is the owner's supplied design (2026-12-06): a bold
geometric **"B" monogram** whose left stroke is the electric-yellow
lightning bolt — letter and bolt are **one mark**. Never separate
the bolt from the letter; never stretch, compress or re-proportion
the mark. The vector in `assets/` is a faithful redraw from the
owner's reference image; the designer's original vector files, once
delivered, replace it 1:1. The Arabic wordmark «برق» is set in
**Cairo Black** — the heavy geometric style of the reference
wordmark.

| Asset | Use |
|---|---|
| `assets/logo-symbol.svg` | Symbol for light backgrounds (black B) |
| `assets/logo-symbol-dark.svg` | Symbol for dark backgrounds (off-white B) |
| `assets/logo-lockup.svg` | Horizontal lockup: symbol + برق / BARQ (live text — render in the app/browser so Arabic shaping and IBM Plex Sans Arabic apply) |
| `icon.svg`, `icon-192.png`, `icon-512.png`, `logo-original.png` | App icon: dark-variant symbol on a black rounded tile |

## 2. Colours

| Token | Value | Role |
|---|---|---|
| `--brand` | `#F4C430` | Primary — primary buttons, active states, interaction points, the active route. An accent, never a flood colour |
| `--brand-press` | `#D9A91F` | Interaction shade of the primary (hover/pressed only — not a brand colour in its own right) |
| `--brand-text` | `#7C5E00` | Accessible dark-amber derivative, used ONLY where small brand-coloured text sits on a light surface (links, default badges) — pure yellow small text on white is forbidden (guidelines §4) |
| `--brand-tint` | `#FBF3D3` | Pale tint surface: chips, table heads, switch track |
| `--brand-tint-line` | `#EDDFA6` | Tint border |
| `--brand-pale` | `#FDF9EA` | Palest tint: price box, captain card, bot chat bubbles |
| `--ink` | `#111111` | Primary text; dark surfaces (header, hero, splash, auth backdrop) |
| `--bg` | `#F5F5F5` | App background (off-white) |
| surface | `#FFFFFF` | Cards, nav, sheets |
| `--text` / `--muted` / `--line` | `#111111` / `#5F5F5F` / `#E3E3E3` | Text / secondary text / borders |
| `--ok` / `--ok-bg` | `#12805c` / `#e2f4ec` | Success |
| `--warn` / `--warn-bg` | `#a86e0a` / `#faf0da` | Warning |
| `--bad` / `--bad-bg` | `#cf3f57` / `#fbe7ea` | Error |

Status badges (guidelines §8): متاح (ok tint), جارٍ البحث (brand tint),
تم القبول (ok), في الطريق (brand tint), مكتملة (ok), ملغاة (bad tint) —
rendered by the existing `.badge` + `.badge.ok/.warn/.bad` components.

## 3. Type

- Arabic + UI: **IBM Plex Sans Arabic** (guidelines-approved), Regular
  for body, Medium/Bold for headings and buttons. Latin wordmark and
  numerals: **Space Grotesk** where already loaded (admin shell), the
  Arabic font elsewhere. No italics or decoration in UI elements.
- Form controls render at 16px (iOS zoom guard); touch targets ≥ 44px.

## 4. Components

- **Buttons:** primary = `--brand` background, `--ink` text, bold
  (`.btn`, `.btn-accent`, `.btn-cyan`, `.btn-cta`); secondary =
  `.btn-ghost` (white, grey border, ink text); text actions use
  `--brand-text` links. States: default / hover→`--brand-press` /
  pressed (scale .98) / disabled (`.step-btn:disabled` opacity) —
  loading is the app skeleton (`.skel`), not a spinner.
- **Inputs:** white, 1px `--line` border, 12px radius; focus = ink
  border + yellow outline glow; error = `.notice.err` messaging.
- **Cards:** white surface, `--line` border, 16px radius, one soft
  shadow level (`.card`, `.bk-card`, `.kpi`).
- **Seat map:** available = green, booked = red, **selected = brand
  yellow with black border**, driver seat = grey (semantic colours;
  guidelines §8 status logic).
- **Map elements:** pins and the active route use `--brand`; roads
  and inactive geometry stay black/grey (guidelines §6).
- **Spacing:** one scale `--sp-1..6` (4/8/12/16/24/32); radii
  `--r-sm 10 / --radius 16 / --r-lg 24`.

## 5. Surfaces

- Header: black, wordmark white + برق in `--brand`, tagline
  «وجهتك أقرب» in `--brand` beneath.
- Hero (passenger home): black panel, white text, white search pill,
  «لاحقاً» chip in brand yellow.
- Splash: black, symbol tile, «برق», tagline in yellow (guidelines §7).
- Auth: black backdrop, white card (the Stage 16 auth UX is unchanged).
- Admin shell: keeps the owner's own dashboard design (Stage 17,
  `.bqdash`) pending his ruling on unifying it — see the Stage 19
  contract.

## 6. Forbidden (guidelines §10)

Separating the bolt from the road · changing the core colour values
without approval · distorting the mark's proportions · more than one
icon style or font family in the product · placing the mark on
low-contrast backgrounds · making every button yellow (yellow is for
priority and interaction only).

> **v55 (2026-12-06):** the symbol is a literal contour trace of the owner's supplied concept sheet (bolt overlapping the slanted B, separate base band; 240×226.3 viewBox). It supersedes the v52 hand redraw. If the designer delivers original vector files, they replace the trace 1:1.
