# Boards: Balsamiq-style wireframes and Webflow-style hi-fi designs

**Date:** 2026-12-07
**Status:** phase 1 shipped (38eeb6e6), checked in a real browser; phase 2 has the hi-fi theme, tokens and style inspector. Components, pages, "Build this" and phase 3 sharing are open.

## Decisions (operator, 2026-12-07)

1. Keep sketch mode's drawing tools (box, ellipse, arrow, pen, text, pin, snapping, voice) and grow them into a
   Balsamiq-type wireframer: stencils, templates, responsive containers, and grid setups that follow CSS grid rules.
2. A hi-fi mode (Figma / Pencil / Webflow) builds designs in the browser to iterate on, share, then build.
3. **Format:** a real HTML/CSS element tree saved as structured JSON. What the board shows is what gets built.
4. **Storage:** files in the repo, `.agnt/designs/<slug>.json` plus `<slug>.html` (static render, the build
   reference) and `<slug>.png` (preview). Committable, diffable, readable and writable by the AI with file tools.
5. **Sharing:** the existing public walkthrough publish plane (loopback by default; only the operator widens it).
6. **Order:** wireframe → hi-fi on the same model → demo videos (walkthroughs, the video builder).

## One document model for both fidelities

A board is a tree of nodes rendered as real DOM, so layout *is* CSS: a grid container is `display: grid` with the
user's `grid-template-columns`, gaps, spans and auto-flow, laid out by the browser. Nothing is reimplemented.

```json
{
  "version": 1,
  "name": "Checkout",
  "fidelity": "wireframe",            // "wireframe" | "hifi": same tree, different theme
  "breakpoints": [                     // CSS min-width tiers, mobile first
    {"id": "base",    "label": "Mobile",  "width": 375},
    {"id": "tablet",  "label": "Tablet",  "width": 768,  "minWidth": 768},
    {"id": "desktop", "label": "Desktop", "width": 1280, "minWidth": 1024}
  ],
  "tokens": {"color.primary": "#2563eb", "radius.md": "8px", "font.body": "Inter, system-ui"},
  "root": {
    "id": "n1", "kind": "frame", "name": "Page",
    "style": {"display": "grid", "gridTemplateColumns": "repeat(4, 1fr)", "gap": "16px", "padding": "24px"},
    "at": {"desktop": {"gridTemplateColumns": "repeat(12, 1fr)"}},
    "children": [
      {"id": "n2", "kind": "stencil", "stencil": "navbar", "style": {"gridColumn": "1 / -1"}},
      {"id": "n3", "kind": "stencil", "stencil": "button", "text": "Pay now"}
    ]
  },
  "ink": { "...": "sketch mode's own toJSON(): freehand annotations drawn over the board" }
}
```

- `kind`: `frame` (container: block, flex or grid), `stencil` (a named Balsamiq widget), `text`, `image`, `html`
  (hi-fi escape hatch: sanitized markup).
- `style`: camelCase CSS declarations, allow-listed per property and value (no `url()` outside data:image, no
  `expression`, no `position: fixed` escaping the board).
- `at.<breakpoint>`: overrides applied in a `@media (min-width: …)` rule: real responsive CSS, not per-width copies.
- `ink`: the existing sketch canvas document, so all of today's drawing tools keep working on a board.

Wireframe and hi-fi are themes over the same tree: the wireframe theme renders stencils in a hand-drawn
greyscale look (hand font, rough borders); the hi-fi theme renders them with tokens and real styles.
"Promote to hi-fi" flips `fidelity`; nothing is converted.

## Phase 1: wireframe boards

- **`board.js`** (new injected module): the model (create, validate, migrate), the renderer (tree → DOM in a
  shadow root, plus `@media` rules), `toHTML()` for the static export, and the stencil library.
- **Stencils** (Balsamiq's core set): navbar, button, link, input, textarea, select, checkbox, radio, toggle,
  search, heading, paragraph, image, avatar, icon, card, list, table, tabs, breadcrumb, pagination, modal,
  alert, badge, progress, slider, video, map, chart, footer, sidebar. Each has a wireframe and a hi-fi rendering.
- **Containers:** frame with block / flex row / flex column / grid; grid presets that are literal CSS:
  `repeat(12, 1fr)`, `repeat(auto-fit, minmax(240px, 1fr))`, `240px 1fr`, `1fr 2fr 1fr`, holy-grail areas
  (`grid-template-areas`). Children get `grid-column` / `grid-row` spans, shown as a column overlay when editing.
- **Responsive containers:** a breakpoint switcher (Mobile / Tablet / Desktop / custom width); edits made at a
  breakpoint land in `at.<bp>`; the board can show all breakpoints side by side.
- **Templates:** landing page, dashboard, sign-in, settings, pricing, list-detail, blog post, checkout; each a
  board JSON shipped in the bundle.
- **Editor** (in sketch mode's dock): a "Board" toggle opens a blank board (or one from a template) over the
  page; a stencil palette (drag in, or click to append into the selected container); select, reorder
  (keyboard and drag), delete, duplicate; an inspector for text, layout and spans. The ink tools draw on top.
- **Save / open:** a privileged `board_request` control frame (`list`, `get`, `save`, `delete`), refused to
  untrusted connections like `store_request`, written under the proxy's project path, `.agnt/designs/`, with
  slug, size (512 KB) and count bounds; the response names the files written.
- **AI:** "Attach" sends the board like a sketch (PNG + digest + the path of the saved JSON/HTML); the AI can also
  create or edit `.agnt/designs/*.json` itself, and the board reloads.

## Phase 2: hi-fi mode

- Theme switch to hi-fi; tokens panel (colors, type scale, radii, spacing) written as CSS custom properties.
- Inspector for box model, typography, color, borders, shadows, flex/grid; components (a node saved as a reusable
  master; instances with overrides).
- Pages: several boards in one document; prototype links between them.
- "Build this": a panel message with the board's saved paths, the static HTML, and the project's framework
  (from framework detection), asking the AI to implement it in the codebase.

## Phase 3: share

- Publish a board through the walkthrough publish plane as a read-only page with comments; same exposure
  posture as walkthroughs (loopback unless the operator's tunnel or `AGNT_PUBLIC_ADDR`).

## Out of scope

Real-time multi-user editing; vector path editing beyond sketch ink; importing Figma files.
