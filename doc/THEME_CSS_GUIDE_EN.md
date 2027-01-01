# WebNovel Assistant Theme Customization Guide

You can completely reskin the workbench, status panels, sticky notes, editor decorations, cursors, and the lore relation graph using a single Obsidian CSS snippet — no plugin rebuild required. From muted celadon paper to eye-care forest tones or cute journal stickers, everything is controlled by CSS custom properties. 中文版见 [中文教程](THEME_CSS_GUIDE.md).

## Contents

- [1. 5-Minute Quick Start](#1-5-minute-quick-start)
- [2. Three Ready-to-Use Themes](#2-three-ready-to-use-themes)
- [3. Recipe Lookup by Area](#3-recipe-lookup-by-area)
  - [3.1 Palette, Base UI Font Scale & OKLCH Knobs](#31-palette-base-ui-font-scale--oklch-knobs)
  - [3.2 Cards, Popovers & Badges](#32-cards-popovers--badges)
  - [3.3 Sticky Note Slots (1–9), Shell & Fallback](#33-sticky-note-slots-19-shell--fallback)
  - [3.4 Deep Lore Relation Graph Skinning](#34-deep-lore-relation-graph-skinning)
  - [3.5 Lore Highlights, Eye-Care & Immersive Mode](#35-lore-highlights-eye-care--immersive-mode)
  - [3.6 Global Custom Cursors](#36-global-custom-cursors)
- [4. Decorative Borders & Pitfalls](#4-decorative-borders--pitfalls)
- [5. Prompt Template for AI-Generated Themes](#5-prompt-template-for-ai-generated-themes)
- [6. FAQ & References](#6-faq--references)

---

## 1. 5-Minute Quick Start

1. Open your Obsidian vault's `.obsidian/snippets/` folder (create it if it does not exist).
2. Create a new `.css` file (for example, `my-webnovel-theme.css`), or copy one of the [ready-to-use themes](#2-three-ready-to-use-themes) into that folder.
3. Go to **Settings → Appearance → CSS snippets**, click the refresh button, and toggle the snippet on.
4. Keep light and dark tokens separated inside `body.theme-light { ... }` and `body.theme-dark { ... }` so switching modes stays clean.

**Minimal skeleton:**

```css
body.theme-light {
	/* Light mode tokens */
}

body.theme-dark {
	/* Dark mode tokens */
}
```

> **Tip**: The plugin ships with zero `!important` rules and **respects your Obsidian font settings**. Unless you specifically want to change fonts, avoid overriding `--font-interface` or `--wna-rg-font-family`.

---

## 2. Three Ready-to-Use Themes

Preview and download any of the three ready-to-use themes from the [Official Theme Gallery](https://studio.chihirokk.online/en/webnovel/#themes), drop it into `.obsidian/snippets/` to use immediately, or fork it as a starting template:

| Theme File | Mode | Highlights |
|---|---|---|
| [`webnovel-celadon-paper.css`](https://studio.chihirokk.online/en/webnovel/#themes) | Light / Dark | **Celadon Paper / Celadon Ink Night**: warm xuan-paper & slate-celadon ink surfaces, muted celadon accents, subtle rounded graph labels, fine dot-grid canvas, and full light/dark celadon custom cursors |
| [`webnovel-fresh-eyecare.css`](https://studio.chihirokk.online/en/webnovel/#themes) | Light / Dark | **Warm Sage Tea / Pine Night Eye-Care**: low-glare warm sage & muted pine frosted cards, 9 soft sticky-note slots, and amber star badges |
| [`webnovel-cute-strawberry.css`](https://studio.chihirokk.online/en/webnovel/#themes) | Light / Dark | **Strawberry Cream Journal / Blueberry Night**: dusty rose milk-tea palette, cocoa outlines with offset hard shadows, stitched inner borders, 3-color washi tape, candy-striped progress bars, corner SVG stickers, pill graph labels with star/heart markers, and full custom kawaii cursors |

> Enable only one of these theme snippets at a time to avoid conflicting overrides.

---

## 3. Recipe Lookup by Area

### 3.1 Palette, Base UI Font Scale & OKLCH Knobs

Timeline categories, lore graphs, and trajectories automatically generate harmonious OKLCH palettes from your anchor color. Lower chroma values for muted Morandi palettes, or raise them for lively candy tones:

```css
body.theme-light {
	/* Optional: scale all 6 workbench/sidebar UI font tiers proportionally */
	/* --wn-font-base: 12px; */

	/* OKLCH multi-category palette knobs */
	--wn-palette-anchor: #5f908f;
	--wn-palette-chroma-min: 0.06;
	--wn-palette-chroma-max: 0.11;
	--wn-palette-lore-chroma-min: 0.06;
	--wn-palette-lore-chroma-max: 0.10;
}
```

To lock Obsidian's built-in accent color along with the snippet (so you do not need to change Appearance settings manually), override `--accent-h`, `--accent-s`, `--accent-l`, `--color-accent`, `--interactive-accent`, and `--text-accent` inside `body.theme-light` / `body.theme-dark` (see `webnovel-celadon-paper.css` in the [Official Theme Gallery](https://studio.chihirokk.online/en/webnovel/#themes)). To harmonize Obsidian's built-in status colors (notices, callouts, danger buttons, and plugin status indicators), also override `--color-red` through `--color-pink` (with `-rgb` pairs), `--text-success/warning/error`, and `--background-modifier-error/success`.

---

### 3.2 Cards, Popovers & Badges

Stateless cards, important-highlighted cards, popovers, and badges share unified surface tokens. Switching from frosted glass to flat paper or bold comic sticker cards takes only a few lines:

```css
body.theme-light {
	/* Badge radius: set to 999px for pill badges */
	--wn-badge-radius: 999px;

	/* Stateless cards: solid cream + cocoa outline + hard offset shadow */
	--wn-glass-card-bg: #fffdf9;
	--wn-glass-card-blur: 0px;
	--wn-glass-card-border: 2px solid #5c3d34;
	--wn-glass-card-radius: 16px;
	--wn-glass-card-shadow: 3px 3px 0 #5c3d34;
	--wn-glass-card-shadow-hover: 5px 5px 0 #5c3d34;

	/* Important card highlight & star */
	--wn-important-color: #f0a830;
	--wn-important-border: #c98018;
	--wn-important-border-hover: #a8640b;
	--wn-important-shadow: rgba(240, 168, 48, 0.28);
	--wn-important-shadow-hover: rgba(240, 168, 48, 0.42);

	/* Popovers (lore preview, proofreading, refs, dropdowns, graph popovers) */
	--wn-popover-bg: #fffaf5;
	--wn-popover-border: 2px solid #5c3d34;
	--wn-popover-shadow: 4px 4px 0 rgba(92, 61, 52, 0.85);
	--wn-popover-radius: 16px;
}
```

---

### 3.3 Sticky Note Slots (1–9), Shell & Fallback

Floating notes, sidebar note cards, immersive cards, and the color swatch popup resolve colors via `--wn-note-slot-1..9-bg/text` (unset by default so they fall back to plugin settings). To take full control:

1. Define all **slots 1–9**;
2. Add a `:not([data-note-slot])` fallback rule for older or custom-colored notes.

```css
body.theme-light {
	--wn-note-border: #5c3d34;
	--wn-note-radius: 16px;
	--wn-note-shadow: 4px 4px 0 rgba(92, 61, 52, 0.82);

	--wn-note-slot-1-bg: #f8e6ea;
	--wn-note-slot-1-text: #58333c;
	--wn-note-slot-2-bg: #fbf0db;
	--wn-note-slot-2-text: #563f26;
	/* ...define slot-3 through slot-9 as needed... */
}

/* Fallback for legacy / custom-colored notes without a slot */
body.theme-light .wn-my-floating-sticky-note:not([data-note-slot]),
body.theme-light .webnovel-immersive-note-card:not([data-note-slot]),
body.theme-light .wn-sticky-note-list-card:not([data-note-slot]) {
	--note-bg-color: #fbf0db;
	--note-text-color: #563f26;
}
```

---

### 3.4 Deep Lore Relation Graph Skinning

The graph canvas clears to transparent every frame. Combined with `--wn-graph-canvas-bg` and the extended `--wna-rg-*` tokens, you can style dot-grid paper backgrounds, node outlines, text sticker halos, pill-shaped edge labels, and star/heart markers:

| Token | Description | Default |
|---|---|---|
| `--wn-graph-canvas-bg` | Canvas wrapper background (solid, gradient, dot-grid) | `transparent` |
| `--wna-rg-node-stroke-width` | Node outline width (unitless number, `> 0` to enable) | `0` |
| `--wna-rg-node-stroke-color` | Node outline color (falls back to `--background-primary`) | — |
| `--wna-rg-node-highlight-stroke-color` | Hovered/selected node outline color | — |
| `--wna-rg-node-font-weight` | Node label font weight (e.g., `500`, `600`, `bold`) | `400` |
| `--wna-rg-node-text-stroke-width` | Text halo/stroke width (keeps text crisp on patterns) | `0` |
| `--wna-rg-node-text-stroke-color` | Text halo/stroke color | — |
| `--wna-rg-label-radius` | Edge label corner radius (`999` for pills) | `0` |
| `--wna-rg-label-bg` | Edge label background color | `--background-primary` |
| `--wna-rg-label-border-width` | Edge label border width | `0.5` |
| `--wna-rg-label-font-weight` | Edge label font weight | `400` |
| `--wna-rg-line-dash` | Edge dash pattern (e.g., `3, 3`; `none` for solid) | Solid |
| `--wna-rg-source-marker` / `--wna-rg-target-marker` | Endpoint style: `ring` \| `dot` \| `arrow` \| `star` \| `heart` \| `none` | `ring` / `dot` |
| `--wna-rg-important-badge-style` | Important node badge: `dot` \| `star` \| `heart` | `dot` |
| `--wna-rg-pulse-color` / `--wna-rg-pulse-period-ms` | Focused edge pulse color & speed (smaller = faster) | Edge color / `2200` |

**Example: dot-grid journal + outlined nodes + pill labels + star/heart markers**

```css
body.theme-light .wn-lore-graph-container {
	--wn-graph-canvas-bg: radial-gradient(rgba(181, 104, 118, 0.16) 1.3px, transparent 1.3px) 0 0 / 22px 22px, #fff8f2;
	--graph-line: #d4a69b;

	--wna-rg-node-radius: 4.5;
	--wna-rg-node-stroke-width: 1.3;
	--wna-rg-node-stroke-color: #5c3d34;
	--wna-rg-node-highlight-stroke-color: #c87d87;
	--wna-rg-node-font-weight: 600;
	--wna-rg-node-text-stroke-width: 2.6;
	--wna-rg-node-text-stroke-color: #fff9f5;

	--wna-rg-source-marker: star;
	--wna-rg-target-marker: heart;
	--wna-rg-important-badge-style: star;
	--wna-rg-important-badge-color: #f5a623;

	--wna-rg-label-radius: 999;
	--wna-rg-label-border-width: 0.9;
	--wna-rg-label-font-weight: 600;
	--wna-rg-label-bg: #fffdf9;
}
```

See [LORE_GRAPH_CSS_EXAMPLE.css](LORE_GRAPH_CSS_EXAMPLE.css) for all graph tokens.

---

### 3.5 Lore, Timeline & Foreshadowing Highlights, Eye-Care & Immersive Mode

Inline lore matches expose `data-lore-category`, `data-lore-type`, `data-lore-important`, and `data-character` attributes (place `[data-character="..."]` after category/type rules so it takes precedence):

```css
.wn-character-match {
	border: var(--wn-lore-match-border);
	border-radius: 4px;
	padding: 0 2px;
	margin: 0 1px;
	background-color: var(--wn-lore-match-bg, color-mix(in srgb, var(--interactive-accent) 7%, transparent));
	box-decoration-break: clone;
	-webkit-box-decoration-break: clone;
}

.wn-character-match:hover {
	background-color: var(--wn-lore-match-hover-bg);
}

.wn-character-match[data-lore-category="Characters"] {
	--wn-lore-match-color: var(--text-accent);
	--wn-lore-match-border: 1px solid color-mix(in srgb, var(--interactive-accent) 52%, transparent);
	--wn-lore-match-bg: color-mix(in srgb, var(--interactive-accent) 7%, transparent);
	--wn-lore-match-hover-bg: color-mix(in srgb, var(--interactive-accent) 16%, transparent);
}

.wn-character-match[data-lore-type="Protagonist"] {
	--wn-lore-match-color: var(--text-accent);
	--wn-lore-match-border: 1px solid color-mix(in srgb, var(--interactive-accent) 78%, transparent);
	--wn-lore-match-bg: color-mix(in srgb, var(--interactive-accent) 13%, transparent);
	font-weight: 600;
}

.wn-character-match[data-character="Aria"] {
	--wn-lore-match-color: var(--color-orange);
	--wn-lore-match-border: 1px solid color-mix(in srgb, var(--color-orange) 56%, transparent);
	--wn-lore-match-bg: color-mix(in srgb, var(--color-orange) 9%, transparent);
}
```

Inline timeline & foreshadowing reference highlights (`.wn-reference-match`) expose granular `data-*` attributes plus optional tokens (`--wn-ref-match-color`, `--wn-ref-match-radius`, `--wn-ref-timeline-*`, `--wn-ref-foreshadowing-*`, `--wn-ref-merged-*`). Empty attributes are omitted; when multiple references overlap on the same span, values are space-separated so CSS word-match selectors (`~=`) work cleanly:

| Attribute | Scope | Value & Merge Strategy |
| --- | --- | --- |
| `data-ref-important` | All | `"true"` when any item in the cluster is marked important; omitted otherwise |
| `data-timeline-type` | Timeline items | From `eventType` (e.g. `Main`, `Subplot`, `主线`), deduplicated in first-seen order, space-separated |
| `data-foreshadowing-status` | Foreshadowing items | Canonical enum values `pending` / `partially_recovered` / `planned` / `recovered`, priority-ordered, space-separated |
| `data-foreshadowing-kind` | Foreshadowing items | `creation` / `recovery`, fixed order, space-separated |
| `data-foreshadowing-stage` | Recovery items with `stageType` | `stage` / `final`, fixed order, space-separated |
| `data-foreshadowing-tags` | Foreshadowing items | From `tags[]`, deduplicated across items in first-seen order, space-separated |

> **Merge selector tip**: `[data-foreshadowing-status="recovered"]` (exact `=`) matches only when **every** merged foreshadowing item is recovered (safe to dim), whereas `[data-foreshadowing-status~="pending"]` (`~=`) matches whenever **any** item is still pending.

```css
.wn-reference-match {
	--wn-ref-match-radius: 3px;
	background-image: linear-gradient(to top, transparent 8%, var(--wn-ref-timeline-bg) 8%, var(--wn-ref-timeline-bg) 56%, transparent 56%);
}

.wn-reference-match.wn-reference-timeline,
.wn-reference-match.wn-reference-foreshadowing,
.wn-reference-match.wn-reference-merged {
	background-color: transparent;
}

.wn-reference-match.wn-reference-timeline[data-timeline-type~="Main"] {
	background-image: linear-gradient(to top, transparent 8%, color-mix(in srgb, var(--interactive-accent) 24%, transparent) 8%, color-mix(in srgb, var(--interactive-accent) 24%, transparent) 56%, transparent 56%);
}

.wn-reference-match.wn-reference-foreshadowing[data-foreshadowing-status="recovered"] {
	background-image: linear-gradient(to top, transparent 8%, color-mix(in srgb, var(--text-faint) 16%, transparent) 8%, color-mix(in srgb, var(--text-faint) 16%, transparent) 56%, transparent 56%);
}

.wn-reference-match[data-ref-important="true"]:not([data-foreshadowing-status="recovered"]) {
	background-image: linear-gradient(to top, transparent 8%, color-mix(in srgb, var(--interactive-accent) 28%, transparent) 8%, color-mix(in srgb, var(--interactive-accent) 28%, transparent) 66%, transparent 66%);
}
```

> **Three-layer conflict-free design**: The official themes keep all three editor overlays visually distinct — **Proofreading** uses crisp `2px` bottom underlines (zigzag / dotted / solid / double / dashed), **Lore** uses full-wrap rounded pill boxes with a faint tint, and **Timeline / Foreshadowing** uses soft lower-half journal highlighter bands (no borders, `0` vertical padding), so overlapping annotations stay readable without disturbing line height or caret placement.

Other handy token groups (full reference in [THEME_CSS_EXAMPLE.css](THEME_CSS_EXAMPLE.css)):
- Eye-care editor background: `--wn-eye-care-bg` (light), `--wn-eye-care-dark-bg` (dark)
- Immersive mode: `--wn-immersive-bg`, `--wn-immersive-panel-*`, `--wn-immersive-topbar-*`
- Word count gutter & inline pills: `--wn-word-count-gutter-*`, `--wn-word-count-inline-*`
- Heatmap & bar chart scales: `--wn-heat-negative` / `--wn-heat-0..3`, `--wn-bar-negative` / `--wn-bar-minimal..high`

---

### 3.6 Global Custom Cursors

All 230+ interactive cursor declarations across the plugin read from **11 `--wn-cursor-*` tokens**, so overriding them skins timeline event cards, evolution cards, waterfalls, foreshadowing, task boards, lore cards, heatmaps, snapshots, sticky notes, and the lore graph in one place:

- `--wn-cursor-default`, `--wn-cursor-pointer`, `--wn-cursor-text`
- `--wn-cursor-grab`, `--wn-cursor-grabbing`, `--wn-cursor-move`
- `--wn-cursor-not-allowed`, `--wn-cursor-help`, `--wn-cursor-crosshair`
- `--wn-cursor-ew-resize`, `--wn-cursor-nwse-resize`

To give the graph canvas its own cursor separately, override `--wn-graph-cursor-default`, `--wn-graph-cursor-pointer`, and `--wn-graph-cursor-grabbing`.

> **Tip**: To also skin Obsidian's native Settings modal and built-in UI controls, override Obsidian's `--cursor: var(--wn-cursor-default);` and `--cursor-link: var(--wn-cursor-pointer);` variables inside `body.theme-light` / `body.theme-dark` (the OS-rendered popup list of a native `<select>` dropdown cannot be styled via CSS).

```css
body.theme-light {
	--wn-cursor-default: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='28' height='28' viewBox='0 0 28 28'%3E%3Cpath d='M5 3.5L5 22.5L10.4 17.6L14.3 24.8L17.1 23.3L13.2 16.1L20.5 15.6Z' fill='%232B3030' stroke='%23FBF9F5' stroke-width='2' stroke-linejoin='round'/%3E%3C/svg%3E") 5 3, default;
	--wn-cursor-pointer: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='28' height='28' viewBox='0 0 28 28'%3E%3Cpath d='M5 3.5L5 22.5L10.4 17.6L14.3 24.8L17.1 23.3L13.2 16.1L20.5 15.6Z' fill='%235F908F' stroke='%23FBF9F5' stroke-width='2' stroke-linejoin='round'/%3E%3C/svg%3E") 5 3, pointer;
}
```

See `webnovel-celadon-paper.css` and `webnovel-cute-strawberry.css` in the [Official Theme Gallery](https://studio.chihirokk.online/en/webnovel/#themes) for complete 11-cursor setups including Obsidian's native UI selectors.

---

## 4. Decorative Borders & Pitfalls

For journal-style **inner dashed stitching, washi tape, and corner stickers**, use `::before` / `::after` with inline `data:image/svg+xml` (see section 5 of `webnovel-cute-strawberry.css` in the [Official Theme Gallery](https://studio.chihirokk.online/en/webnovel/#themes)). Keep these 4 rules in mind:

1. **Always set `pointer-events: none;`** on decorative pseudo-elements so buttons and the graph canvas stay clickable.
2. **URL-encode `#` as `%23`** inside SVG Data URIs (e.g. write `#5c3d34` as `%235c3d34`), otherwise the SVG will fail to render.
3. **Only use `::before` on workbench cards**: `.wn-lore-card` and `.wn-corkboard-card` reserve `::after` for the important-card star badge.
4. **Avoid `!important`** except when overriding Obsidian's native `--accent-*` variables or native UI cursors.

---

## 5. Prompt Template for AI-Generated Themes

Copy this prompt to any AI assistant and replace the bracketed placeholders to generate a custom snippet:

```text
Write a complete light + dark CSS snippet (using body.theme-light and body.theme-dark) for the Obsidian plugin "WebNovel Assistant".

Desired style: [e.g., Matcha Latte Journal / Vintage Kraft Study / Low-Glare Starlight Purple]
Extra preferences: [e.g., muted palette, do not override my fonts, define all sticky note slots 1-9 plus fallback, dot-grid graph with pill labels]

Rules:
1. Use the plugin's CSS token protocols:
   - Cards/popovers/badges: --wn-badge-radius, --wn-glass-card-*, --wn-important-*, --wn-popover-*
   - OKLCH multi-category palette: --wn-palette-anchor, --wn-palette-chroma-min/max, --wn-palette-lore-chroma-min/max
   - Sticky notes: --wn-note-*, --wn-note-slot-1..9-bg/text, plus :not([data-note-slot]) fallback
   - Eye-care/immersive/stats/editor: --wn-eye-care-*, --wn-immersive-*, --wn-lore-match-*, --wn-proofreading-*, --wn-ref-*, --wn-word-count-*, --wn-heat-*, --wn-bar-*, --wn-floating-stats-*
   - Lore relation graph: under .wn-lore-graph-container use --wn-graph-canvas-bg, --wna-rg-node-stroke-*, --wna-rg-node-font-weight, --wna-rg-node-text-stroke-*, --wna-rg-label-radius/bg/border-width/font-weight, --wna-rg-source-marker/target-marker (ring|dot|arrow|star|heart|none), --wna-rg-important-badge-style (dot|star|heart), --wna-rg-pulse-*
   - Optional global cursors: --wn-cursor-default/pointer/text/grab/grabbing/move/not-allowed/help/crosshair/ew-resize/nwse-resize
2. Add pointer-events: none to decorative pseudo-elements, and never override ::after on .wn-lore-card or .wn-corkboard-card.
3. Encode "#" as "%23" inside inline SVG Data URIs.
4. Do NOT override --font-interface or --wna-rg-font-family by default.
```

---

## 6. FAQ & References

- **Snippet enabled, nothing changed?**
  Check that the `.css` file is inside `.obsidian/snippets/` and toggled on under **Settings → Appearance → CSS snippets**. Toggle it off and back on after editing. Disable conflicting theme snippets if multiple are active.
- **Graph colors or strokes did not refresh?**
  Saving a snippet usually triggers a redraw; if not, close and reopen the Lore Graph tab inside the workbench.
- **Looking to style the OBS livestream overlay?**
  The OBS browser source uses its own separate CSS — see the [OBS Overlay CSS Guide](OBS_OVERLAY_CSS_GUIDE_EN.md).

**Further reading:**
- [Full-Plugin Theme CSS Example](THEME_CSS_EXAMPLE.css)
- [Lore Graph CSS Example](LORE_GRAPH_CSS_EXAMPLE.css)
- [OBS Overlay CSS Guide](OBS_OVERLAY_CSS_GUIDE_EN.md)
- [User Guide](USER_GUIDE_EN.md)
