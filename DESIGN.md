# ProgramMatter — S03 / Dark Precision Engineering

The design system for the ProgramMatter public site (`site/`) and the reference
for the in-product utility panel. It is a quiet, instrument-like interface:
precise typography, flat layered surfaces, hairline structure, a single white
conversion action, and color reserved for state. Nothing decorative competes
with the model.

**Single source of truth:** `site/tokens.css`. `site/styles.css` consumes the
variables and contains no color literals; `site/app.js` reads no palette values.

---

## 1. Principles

1. **Precision over decoration.** Structure comes from alignment, scale, and
   hairlines — never from glow, orbs, neon, or gradients-as-ornament.
2. **One accent, one action.** White is the conversion action. `#4F5BD5` is the
   only accent background; `#7C88F5` is the only accent for links and emphasis.
3. **Color earns its place.** Stage and state hues appear only where they carry
   meaning: pipeline stages, decisions, risk outcomes, health.
4. **Motion explains state.** Transitions are short and functional. High-frequency
   states change instantly; nothing loops or breathes.
5. **The interface disappears.** No stock imagery, no icon soup, no placeholder
   art. What remains is the bus, the contract, and the evidence.

### Applied in the product

The same system is applied to the DSH Web host and the ProgramMatter panel by
`installS03Theme()` in `packages/host/client.js`:

- Registers the `s03-dark-precision` theme definition with the `theme` service
  when that optional service exists, then selects DSH's built-in `dark`
  preference and installs an `overrideTokens('s03-dark-precision', …)` layer
  that maps every S03 token to the same value in both light and dark slots.
  This keeps the shell on S03 even if the Host's persisted appearance sync
  replays `light`/`system` over the plugin (custom theme ids are not durable
  DSH preferences).
- Re-applies the layer at 0/120/400ms after plugin activation because the
  layout theme presenter may subscribe to `theme/change` after the plugin runs;
  `dispose()` removes the injected global style, the override layer, and
  restores the previous preference.
- Injects `s03/dark-precision.css` for selection color, tabular numerals,
  thin scrollbars, and 2px `#7C88F5` focus-visible rings across host controls.
- The ProgramMatter panel (`.pmv2-*`) uses the S03 L0/L1/L2 surfaces, ink
  tiers, hairline borders, muted stage hues, and short state transitions
  directly; the five lane headers keep their 2px stage-color rule.
- Measured in the live browser at 1440×900: `document.body` background
  `rgb(8, 9, 10)`, primary text `rgb(244, 245, 246)`, PM panel background
  `rgb(8, 9, 10)`, config drawer background `rgb(15, 16, 18)`; drawer opens
  with a `Unfrozen` badge, five lanes, and zero document horizontal overflow.
  Keyboard Tab on host controls (`Suggestions` brand, new-session, Plugins
  rows) gives computed outline `rgb(124, 136, 245) solid 2px`, offset `2px`,
  `:focus-visible = true`, input modality `keyboard`.
  See [dsh-panel-config-1440.png](docs/assets/s03/dsh-panel-config-1440.png).

Caveat: the plugin pins the host to dark while installed (by design, so the
shell matches the S03 panel). A user who wants the stock Light/System
appearance can disable the ProgramMatter plugin; its disposer restores the
previous preference.

---

## 2. Token contract

### Surfaces

| Token | Value | Use |
| --- | --- | --- |
| `--bg-canvas` | `#08090A` | Page canvas; never `#000000` |
| `--bg-l1` | `#0F1012` | Header-adjacent rows, quiet hover, inset strips |
| `--bg-l2` | `#16181C` | Cards, console panels, selected lane |
| `--bg-l3` | `#1E2128` | Pressed/selected states, chips, nested controls |

### Ink

| Token | Value | Use |
| --- | --- | --- |
| `--ink-primary` | `#F4F5F6` | Headlines, primary labels, values |
| `--ink-secondary` | `#9A9FA8` | Body copy, links in prose, secondary labels |
| `--ink-muted` | `#858B94` | Meta, captions, timestamps, inactive labels |

### Action

| Token | Value | Use |
| --- | --- | --- |
| `--cta-white-bg` | `#F4F5F6` | Primary CTA surface |
| `--cta-white-hover` / `--cta-white-active` | `#E7E9EB` / `#DDE0E3` | CTA hover/press |
| `--cta-white-ink` | `#08090A` | Primary CTA label |
| `--accent-bg` | `#4F5BD5` | Selection, active progress, accent surfaces |
| `--accent-ink` | `#FFFFFF` | Text **only** on `--accent-bg` |
| `--accent-link` | `#7C88F5` | Links, metrics, emphasis, stage-orchestrate |

### Lines, material, elevation

| Token | Value | Use |
| --- | --- | --- |
| `--border-hairline` | `#23262B` | 1px dividers, frames, inputs |
| `--border-hover` | `rgba(255, 255, 255, 0.16)` | Hover border on interactive containers |
| `--specular-top` | `inset 0 1px 0 0 rgba(255, 255, 255, 0.06)` | Top specular line on framed panels |
| `--scrim-header` | `rgba(8, 9, 10, 0.82)` | Sticky header over content |
| `--shadow-panel` | `0 1px 0 rgba(255,255,255,0.04), 0 24px 64px rgba(0,0,0,0.42)` | Overlays/menus only |

### Stage and state hues (muted; never neon)

| Token | Value | Meaning |
| --- | --- | --- |
| `--stage-orchestrate` | `#7C88F5` | Plan / decompose |
| `--stage-execute` | `#5FA8C7` | Execute / patch |
| `--stage-tools` | `#9A8BC7` | Shared tools / calls |
| `--stage-validate` | `#6FAE8B` | Verify / review |
| `--stage-human` | `#C7A56A` | Human decision queue |
| `--state-idle` | `#6B717A` | Idle / not started |
| `--state-good` | `#6FAE8B` | Healthy / passed |
| `--state-warn` | `#C7A56A` | Warning / awaiting human |
| `--state-error` | `#D98A8A` | Error / rejected |

### Typography, layout, radii, motion, focus

Key values (all in `site/tokens.css`):

- `--font-sans`: `"Geist", "Inter Tight", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif`
- `--font-mono`: `"Geist Mono", "JetBrains Mono", ui-monospace, monospace`
- `--hero-size`: `clamp(2.375rem, 1.979rem + 1.69vw, 3.5rem)` (38–56px)
- `--h2-size`: `clamp(1.875rem, 1.35rem + 1.7vw, 2.5rem)`
- `--text-body`: `1rem`; `--text-small`: `0.875rem`; `--text-micro`: `0.75rem`
- `--leading-hero`: `1.08`; `--leading-heading`: `1.12`; `--leading-body`: `1.68`
- `--tracking-tight`: `-0.035em`; `--tracking-heading`: `-0.025em`
- `--container-max`: `1200px`; `--container-pad`: `24px` (20px ≤600)
- `--nav-height`: `64px` (56px ≤600); `--section-space`: `112px` → `96px` ≤1024
- `--grid-gap`: `64px` → `48px` ≤1024
- Spacing: 4px base — `--space-1..--space-30` = 4, 8, 12, 16, 20, 24, 32, 40, 48, 56, 64, 80, 96, 112, 120px
- Radii: `--radius-outer: 12px`, `--radius-inner: 8px`, `--radius-small: 6px`, `--radius-pill: 999px`
- Motion: `--motion-instant: 0ms`, `--motion-micro: 120ms`, `--motion-transition: 180ms`, `--motion-enter: 240ms`, `--motion-exit: 150ms`
- Focus: `--focus-ring: 2px solid #7C88F5`, offset `3px`
- Selection: `--selection-bg: #4F5BD5`, `--selection-ink: #F4F5F6`

---

## 3. Color usage and contrast

Measured WCAG 2.x ratios (relative luminance, sRGB):

| Pair | Ratio | Rule |
| --- | --- | --- |
| `#F4F5F6` on `#08090A` | **18.26:1** | Primary ink on canvas |
| `#9A9FA8` on `#08090A` | **7.50:1** | Secondary/body copy on canvas |
| `#858B94` on `#0F1012` | **5.55:1** | Muted meta on L1 — the darkest allowed pairing |
| `#7C88F5` on `#08090A` | **6.36:1** | Links and accent text on canvas |
| `#FFFFFF` on `#4F5BD5` | **5.54:1** | Accent-ink on accent-bg only |
| `#08090A` on `#F4F5F6` | **18.26:1** | White CTA label |

Rules:

- Do not use `--ink-muted` for paragraphs; body copy uses `--ink-primary` or
  `--ink-secondary`.
- Never place `--accent-link` text on `--accent-bg`, or `--ink-muted` on
  `--bg-l3` for critical text.
- `#FFFFFF` appears only as `--accent-ink` on an accent fill.
- No pure `#000000` surfaces; the darkest field is `#08090A`.
- One primary white CTA is visible in the first viewport: the hero action.
  The closing band repeats it only after the evidence; the header carries links
  only (and the mobile menu mirrors links, not a duplicate CTA).

---

## 4. Typography

- **Display/body:** Geist → Inter Tight → Noto Sans SC → PingFang SC →
  Microsoft YaHei → sans-serif. **Mono:** Geist Mono → JetBrains Mono →
  ui-monospace. No webfonts are fetched; the site makes zero network requests
  beyond its own three files.
- **Hero:** 500 weight, `clamp(2.375rem, 1.979rem + 1.69vw, 3.5rem)`,
  line-height 1.08, tracking -0.035em, `text-wrap: balance`, single `<h1>`.
- **H2:** 500 weight, `--h2-size`, line-height 1.12, tracking -0.025em.
- **H3:** 500 weight, 1rem, sentence case.
- **Body:** 16px / 1.68, `--ink-secondary` for prose, `--ink-primary` for
  lead paragraphs and values. Lines are capped near 62–68 characters.
- **Mono text:** labels/eyebrows are uppercase 11px with 0.08em tracking;
  URIs and values are 11–12px mono; long strings break with
  `overflow-wrap: anywhere` inside frames.
- **Tabular figures:** every metric, version, duration, timestamp, ledger
  number, and risk label uses `font-variant-numeric: tabular-nums` plus
  `font-feature-settings: "tnum" 1` (`.stat-value`, `.evidence-number`,
  `.ledger-row dd`, `.brand-version`, `.log-time`, `.log-dur`,
  `.bus-uri`/`.bus-kind`, `.lane-count`, `.lane-foot`).
- **CJK spacing:** `text-autospace: normal` is set on body copy and on every
  metric/value; mixed Latin/CJK never relies on literal spaces.
- **Tabular numeric surfaces** stay aligned when values change (counts, costs,
  versions, timings).

---

## 5. Layout and spacing

- **Container:** 1200px content width — `max-width: calc(1200px + 2 × padding)`
  with `padding-inline: 24px` (20px ≤600), centered. At 1440 this measures
  x=91, outer w=1248, content 1200. No full-bleed decorative backgrounds.
- **Section rhythm:** `padding-block: 112px` at desktop, `96px` at ≤1024 and
  ≤600 — section spacing stays within 96–120px. Measured `.section` tops/padding at 1440: exactly 112px; at 1024:
  96px. Every section heading has a short rule above it (`section-kicker` with
  a 24px hairline and accent tick).
- **Hero:** `grid-template-columns: minmax(0, 1.02fr) minmax(0, 0.98fr)`,
  `gap: 64px` (`48px` ≤1024), collapsing to one column at ≤900 with the
  console below the CTA. Measured at 1440: 621px text column + 621px console;
  at 1024: 475 + 457; at 768: single 720px column.
- **Stats:** 4-column strip with vertical hairlines (`repeat(4, minmax(0,1fr))`);
  2 columns ≤600 with horizontal wrap; no cards.
- **Breakpoints:** `1024px` (section spacing, hero gap, container adjustments),
  `900px` (single-column hero, desktop nav → menu toggle), `600px` (56px
  header, 20px gutters, 96px section spacing, short lane labels, stacked CTAs,
  stats 2-up, risk table compact). No horizontal overflow at 1440, 1024, 768,
  390, or 360 (verified).
- **Spacing scale:** 4px base (`--space-1` 4px, `--space-2` 8px … `--space-30`
  120px). Optical 1–2px corrections are explicit in component CSS.

---

## 6. Radii, borders, and material

- **Radii:** outer surfaces `12px`, any nested child inside a rounded surface
  `8px` (concentric: 12 − 4px padding), small controls `6px`, pills `999px`.
- **Framed surfaces** (`.frame`): 1px `--border-hairline`, 4px padding,
  outer `12px` radius, `--specular-top` inset line, `--bg-l1`; inner `.frame-inner`
  is 1px hairline, `8px` radius, `--bg-l2`. Used for the pipeline console,
  architecture diagrams, risk panel, code panel, and closing panel.
- **Cards:** `--bg-l2`, 1px hairline, no shadow, no blur. Hover raises the
  border to `--border-hover` only; no lift, no glow.
- **Header:** 64px (56px ≤600), `--scrim-header` background plus
  `backdrop-filter: blur(12px)` and `-webkit-backdrop-filter: blur(12px)`,
  bottom hairline, sticky. Blur is used only on the sticky header/menu layer.
- **No glassmorphism on content cards.** No saturated translucent fills.
  Shadows only on the mobile menu/overlays (`--shadow-panel`).
- **Hairlines** are 1px, never 2px except the active console lane bar and the
  selected code-tab indicator (2px stage color).

---

## 7. Motion

| Token | Value | Applied |
| --- | --- | --- |
| `--motion-instant` | `0ms` | Nav links, lane selection, code-tab switch, menu item hover, header border, bus detail text, skip link |
| `--motion-micro` | `120ms` | Buttons: color/background/border on hover; `transform: scale(0.98)` on `:active`; text links color |
| `--motion-transition` | `180ms` | General entrance default (reserved) |
| `--motion-enter` | `240ms` | Mobile menu open: `pm-menu-in` (opacity 0→1 and `scale(0.96)`→1, top origin) |
| `--motion-exit` | `150ms` | Mobile menu close: `pm-menu-out` (`scale(0.96)`, opacity→0), JS waits 150ms |

- Only `transform`, `opacity`, `background-color`, `color`, and `border-color`
  animate. No looping/pulsing/breathing animations; no glow keyframes.
- The console stage rotation is 4200ms and pauses on hover/focus, when the
  user explicitly pauses, when the tab is hidden, and when
  `prefers-reduced-motion: reduce` matches. Rotation pauses while the detail
  panel has focus (keyboard user reading).
- `@media (prefers-reduced-motion: reduce)` sets all animation/transition
  durations to `0.01ms !important` and scroll-behavior to auto; JS closes the
  menu instantly.
- Clipboard feedback: button label swaps to `Copied` with a check icon and
  `data-copied="true"` for 1600ms; the `role="status"` live region announces
  `Example copied to clipboard`; on failure it announces that selection is
  needed.

---

## 8. Focus, keyboard, and accessibility

- **Focus:** every interactive element gets `outline: 2px solid #7C88F5` with
  `outline-offset: 3px` via `:focus-visible`; the hero CTA, tabs, links, menu
  toggle, copy button, and skip link all carry the ring. No `outline: none`.
  Verified in Chromium at 390px: computed outline `rgb(124, 136, 245) solid
  2px`, offset `3px`.
- **Skip link:** first focusable element, visually off-canvas until focused
  (then a pill at top-left, `--bg-l2`, focus ring), target `#main`.
- **Console lanes:** five `<button role="tab">` controls with
  `aria-selected`, `aria-controls="bus-detail"`, roving `tabindex`; one shared
  `<div role="tabpanel" id="bus-detail">`. Keys: `ArrowLeft`, `ArrowRight`,
  `Home`, `End`; focus follows selection, `aria-labelledby` follows the
  selected lane. Auto-rotation stops while focus is inside the console and
  while paused.
- **Code tabs:** same tab pattern, `ArrowLeft`/`ArrowRight`/`Home`/`End`,
  `aria-selected` + roving `tabindex`; panes are `role="tabpanel"` and
  non-selected panes are `hidden`. Copy is a real button; status is
  `role="status" aria-live="polite"`.
- **Mobile menu:** button has `aria-expanded`/`aria-controls="mobile-menu"`,
  label swaps `Open menu` ↔ `Close menu`; opens with focus on the first link;
  `Escape` closes and returns focus to the toggle; outside click, link click,
  and resize ≥901px close it. While closing, `data-closing="true"` keeps the
  150ms exit visible; `hidden` returns after.
- **Risk matrix:** semantic `<table>` with visually hidden `<caption>`, column
  headers `Risk / Human / AI`, row headers `R0`–`R4`, and explicit
  `Allow`/`Ask`/`Deny` words alongside muted color swatches. Matrix reflects
  `packages/core/src/policy.js`: Human allows R0–R3 and asks on R4; AI allows
  R0–R1, asks on R2–R3, and denies R4.
- **Target size:** buttons are at least 44px tall (hero CTA 48px, menu items
  44px); copy button 32px with an accessible label.
- **Images:** none. Diagrams and icons are inline SVG with
  `aria-hidden="true"`; the favicon is a local `site/favicon.svg`.
- **Language:** `<html lang="en">`; product copy uses code-native names
  (`Matter Bus`, `pm://`, `R0–R4`) consistently.

---

## 9. Component inventory

| Component | Shape / behavior |
| --- | --- |
| Sticky header | 64px scrim + blur + hairline; brand mark; 4 nav links; menu toggle ≤900 |
| Hero | Eyebrow `MATTER BUS / V2.0`; one h1 “Precision control for every system.”; 1 body paragraph; white primary CTA `Explore the protocol`; secondary text link `Read the model ↓`; meta row `Open object model · R0–R4 policy · One bus for software & hardware` |
| Pipeline console | Framed terminal-like panel: title `MATTER BUS / session evidence · PREVIEW`, mode pill `Preview`/`Paused`; goal row `Ship the precision control plane` + `R2 · gate`; five lanes PLAN/ORCHESTRATE, BUILD/EXECUTE, TOOLS, CHECK/VALIDATE, GATE/HUMAN; shared detail (`bus-uri`, kind, contract, mode, operator); preview feed with four tabular rows |
| Stats strip | 4 metrics: 4 surfaces · 31 object kinds · 13 verbs · R0–R4 risk policy, each with one-line caption |
| Pillars | Three columns `Addressable by design`, `Observable at the boundary`, `Operable under policy`, each with mono item lists and no card chrome |
| Architecture | Two framed SVG diagrams: request → bus → capability orthogonality; evidence ledger footer |
| Code tabs | Three examples (`node`, `plan`, `watch`) with copy button; dark framed code block, `pm://plant/robot/arm-01`, `invoke`, `watch` |
| Risk matrix | `R0–R4` × Human/AI table, muted allow/ask/deny swatches with text, Human/AI policy summary, footnotes |
| Evidence | Large accent ledger number, 7 group rows, total row, short proof paragraph |
| Closing | Framed band with short statement and second primary CTA `Explore the protocol →`; after the fold |
| Footer | Brand + tagline, link columns (Protocol: model, verbs, policy; Evidence: README, delivery, lanes, observability; Source: architecture, docs, DESIGN.md), meta line |
| Mobile menu | Full-width L1 sheet under header, four links separated by hairlines, no duplicate CTA |

---

## 10. Do / Don't

**Do**

- Use only variables from `site/tokens.css` for color, type, layout, radii,
  motion, and focus.
- Reach for space, scale, weight, and hairlines before adding a container.
- Keep one white primary CTA in the first viewport; the closing CTA sits after
  the evidence.
- Use `--ink-muted` for metadata and timestamps only; body copy stays at
  `--ink-primary`/`--ink-secondary`.
- Pair every color-coded status with a word or icon (e.g. text inside risk
  cells), never color alone.
- Keep stage/state hues muted and limited to their semantic spots.
- Verify with `node scripts/run-tests.mjs`, `node tests/pm.site.test.mjs`, and
  Chromium at 1440, 1024, 768, 390, and 360 widths.

**Don't**

- Don't add radial glows, conic gradients, orbs, neon lines, glow shadows,
  gradient text, or animated background effects.
- Don't use glassmorphism on content cards or `backdrop-filter` beyond the
  sticky header/menu layer.
- Don't use pure black (`#000000`) or pure white (`#FFFFFF`) as fields;
  `#FFFFFF` exists only as `--accent-ink` on `--accent-bg`.
- Don't put more than one primary white CTA in the first viewport — including
  inside the mobile menu.
- Don't render stage colors as a rainbow or recolor body copy with them.
- Don't use placeholder imagery, stock photos, or icon soup; diagrams are
  inline SVG.
- Don't fetch webfonts, CDN scripts, analytics, or any external asset. The
  site is offline by construction and references only local files.
- Don't animate high-frequency states; nav/lane/tab changes must be instant.
- Don't remove focus outlines or rely on hover alone for meaning.
- Don't invent product facts: counts, policy cells, and object URIs must match
  the repository.

---

## 11. Verification record

Verified 2026-12-16 in the live headless Chromium 156 session
(ego-lite, authenticated DSH Web at `http://127.0.0.1:3080`), with the preview
served from the repository root at `http://127.0.0.1:8130/site/`.

- **1440×900:** container content 1200 (x=91, w=1248); h1 56px, weight 500,
  line-height 60.48px, letter-spacing -1.96px, color `rgb(244,245,246)`;
  header 64px; every `.section` padding-top 112px; doc scrollWidth = clientWidth
  = 1430; full page ~4756px; hero primary CTA count 1; header primary CTA
  count 0; no overflowing elements; evidence 1,491; header/hero CTA counts
  re-verified after the final copy pass. Screenshots:
  [site-1440-top.png](docs/assets/s03/site-1440-top.png),
  [site-1440-full.png](docs/assets/s03/site-1440-full.png) (earlier passes:
  `/tmp/site-1440-top.png`, `/tmp/site-1440-full.png`, `/tmp/site-1440-code.png`).
- **1024×768:** h1 48.97px; hero columns 475/457; risk panel 450px; section
  padding 96px; no overflow. **768×1024:** single-column hero 720px; nav
  collapses to toggle; stats 2-up; no overflow.
- **390×844 / 360×780:** h1 38.255px / 38px; header 56px; hero CTA full width;
  menu opens with focus on first link; Escape closes with `data-closing` and
  returns focus to toggle; risk matrix fits 340px width without horizontal
  scrolling; console lanes show compact short labels; no overflow at either
  width (doc scrollWidth = clientWidth = 390 / 360). Final pass: menu has 0
  primary CTAs, 4 links at 56px each (y=64/120/176/233), menu top 56, height
  258; header primary CTA 0, hero primary CTA 1. Screenshots:
  [site-390-menu.png](docs/assets/s03/site-390-menu.png),
  [site-390-top.png](docs/assets/s03/site-390-top.png) (earlier:
  `/tmp/site-390-top.png`, `/tmp/site-390-full.png`, `/tmp/site-390-menu.png`,
  `/tmp/site-390-console.png`, `/tmp/site-390-risk.png`,
  `/tmp/site-390-evidence.png`, `/tmp/site-360-top.png`).
- **Focus:** hero CTA `:focus-visible` computed outline `rgb(124, 136, 245)
  solid 2px`, offset 3px; skip link appears on Tab; toggle/link focus rings
  present.
- **Keyboard:** lane ArrowLeft/Right/Home/End and code-tab arrows verified in
  the browser (focus and URI/pane follow); Escape closes the mobile menu.
- **Interaction:** lane click, pause/play, preview rotation (after 4.6s
  orchestrate → execute), reduced-motion pause (still orchestrate after 4.8s),
  code tab switch, copy → `Copied` + status, reset after 1600ms, mobile menu
  link closes menu and updates hash.
- **Contrast:** computed from token hex values with the WCAG relative
  luminance formula; table above (18.26:1, 7.50:1, 5.55:1, 6.36:1, 5.54:1).
- **Fonts in test environment:** Geist/Inter/Noto CJK are not installed on the
  headless runner and the environment has no network, so Chinese container
  names/template previews render as tofu during screenshots. This is an
  environment limitation, not an app defect; the font stacks include Noto
  Sans SC/PingFang SC/Microsoft YaHei for real clients.
- **Automated checks:** `tests/pm.site.test.mjs` adds 30 offline contract
  checks (tokens, contrast, hero/type, layout/spacing, CTA count, radii,
  motion, focus, forbidden treatments, semantics, anchors/links, tab semantics,
  risk matrix, evidence arithmetic, DESIGN.md contents, JS parse/selectors).
  Run `node scripts/run-tests.mjs`; the full suite is 21 suites / 1,491 checks
  as of this change.

---

## 12. Preview

From the repository root (keeps README/docs/DESIGN links resolvable):

```sh
python3 -m http.server 8130 --bind 127.0.0.1
```

Open `http://127.0.0.1:8130/site/`. There is no build step, no package to
install, and no external request. Opening `site/index.html` via `file://` is
not recommended: clipboard access requires a secure context, and relative
repository links won't resolve.

Related files: `site/index.html`, `site/styles.css`, `site/tokens.css`,
`site/app.js`, `site/favicon.svg`, `tests/pm.site.test.mjs`.
