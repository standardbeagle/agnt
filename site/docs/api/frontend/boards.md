---
sidebar_position: 16
---

# Boards: wireframes and hi-fi designs

A board is a page layout you build in the browser out of real HTML and CSS: Balsamiq-style stencils, containers that are real flexbox and CSS grid, and breakpoints that are real `min-width` rules. The same board switches between a hand-drawn **Wireframe** look and a **Hi-fi** look, so what you sketch is what your AI builds.

Boards are saved in your project, next to the code:

| File | What it is |
|---|---|
| `.agnt/designs/<name>.json` | The board itself: the source of truth. Commit it, review it, or let your AI edit it. |
| `.agnt/designs/<name>.html` | A static page rendered from the board. Its breakpoints are real CSS container queries (`@container board (min-width: …)` on the `.agb-stage` wrapper), so the layout follows the width it is given. Your AI builds from this. |
| `.agnt/designs/<name>.png` | A preview image, when the page can render one. |

## Open a board

In the agnt panel, choose **Tools → Design board**. Sketch mode has it too, under **More → Wireframe board**, and `window.__devtool.board.open()` opens it from code. Switch between **Wireframe** and **Hi-fi** in the top bar.

Boards and components are yours to start. agnt never opens a board, or turns elements into components, by itself, and your AI is told to use boards only when you ask for one or send it one.

**New** starts from a template:

| Template | Layout |
|---|---|
| Landing page | Navbar, a hero that is one column on phones and two from 768px, auto-fit feature cards, footer |
| Dashboard | A sidebar that joins the main column from 1024px, stat cards (2 columns, 4 from 768px), chart, table |
| Sign in | A centered card (`place-items: center`) |
| Settings | Tabs, and a form that becomes two columns from 768px with full-width rows (`grid-column: 1 / -1`) |
| Pricing | Three tiers stacked on phones and side by side from 768px |
| List + detail | `320px 1fr` from 768px |
| Blog post | A 720px reading column |
| Checkout | Payment and summary, `2fr 1fr` from 1024px |

## Build

- **Stencils:** navigation (navbar, tabs, breadcrumb, pagination, sidebar, footer, link), text (heading, paragraph, text lines, badge, alert), forms (button, text input, text area, dropdown, search, checkbox, radio group, toggle, slider, progress), media (image, video, map, chart, avatar, icon) and content (card, list, table, dialog). Click one to add it into the selected container, or after the selected element. You can also drag it onto the board.
- **Containers:** Stack (`flex-direction: column`), Row, Box (with a border) and Grid.
- **Grid setups** are literal CSS, shown and edited as written: `repeat(12, 1fr)`, `repeat(3, 1fr)`, `repeat(auto-fit, minmax(220px, 1fr))`, `240px 1fr`, `1fr 2fr 1fr`, and holy grail with `grid-template-areas`. A child's placement is its `grid-column` / `grid-row` (`span 2`, `1 / -1`, `2 / 5`) or `grid-area`. Selecting a grid overlays the columns the browser actually laid out.
- **Breakpoints:** Mobile 375, Tablet 768 (from 768px) and Desktop 1280 (from 1024px) to start with; **+** edits them (name, preview width, the min-width the rule starts at), adds your own (up to 8) and removes one along with its overrides. An edit made while a wider breakpoint is showing is saved as an override for that width and up, exactly like a mobile-first `@container board (min-width: …)` rule. **All** shows every breakpoint side by side; a breakpoint wider than the canvas is scaled to fit and labelled with the zoom.
- **HTML block** (in Containers) holds plain markup for what the stencils cannot say. It is cleaned on every edit and when the board opens: scripts, styles, forms, frames, event handlers, `id`s and links other than http(s), mailto, in-page anchors and same-origin paths are removed, and inline `style` keeps only the allowed declarations.
- **Images:** **Upload image** in Containers, or drop or paste PNG, JPEG, GIF or WebP files (4 MB each) onto the board. They are stored beside the board in `.agnt/designs/assets/`, named by their content, so the export and your AI refer to `assets/<hash>.png`.
- **Select several** with Shift+click. Delete, duplicate, copy, cut and group act on all of them.
- **Copy and paste:** Ctrl+C / Ctrl+X / Ctrl+V. Copied elements paste into the selected container, or after the selected element, and into a board in another tab. Pasted text becomes a text element.
- **Zoom and pan:** the − / Fit / + control, Ctrl+wheel, Ctrl+= and Ctrl+−, Ctrl+0 to fit, Ctrl+1 for 100%. Drag with the middle button, or hold Space and drag, to pan.
- **Components:** select an element and press **Make component** in the inspector. It becomes the master, and an instance takes its place. Add more instances from **Components** at the top of the palette. **Edit component** opens the master on the canvas: change it once and every instance on every page follows. An instance can change its own text; **Detach** turns it into a plain copy. Deleting a component turns its instances into plain copies, so the pages look the same.
- **Pages:** the page menu in the top bar switches pages; **Pages** adds, renames and removes them. Give any element a **Links to** page in the inspector, then press **Play** to click through the prototype (Esc stops). Linked elements show a dashed outline while you edit.
- **Draw** brings the sketch tools over the board for notes and arrows. The ink is saved with the board.
- **Keys:** Delete, Ctrl+D duplicate, Ctrl+G group in a stack (Ctrl+Shift+G in a row), Alt+↑/↓ reorder, Ctrl+Z / Ctrl+Shift+Z undo and redo, Ctrl+S save, Esc deselect or close.

## Hand it to your AI

**Send to AI** saves the board, then puts a build request in the agnt panel. The request names the HTML and JSON files, the PNG preview, the breakpoints, and the project's stack as agnt detects it from `package.json` (for example "Next.js (React), Tailwind CSS, shadcn/ui") or its project type (Rails, Django, Laravel, Phoenix …), and outlines the structure. Review it and press Send.

Your AI can also create or change `.agnt/designs/*.json` itself. An open board checks its file every 2 seconds: it reloads when you have no unsaved changes, and asks which version to keep when you do.

## Share it

**Share** saves the board and puts a publish request in the agnt panel: `publish {action: "create", board: "<slug>"}`. Your AI publishes it on agnt's public plane as a read-only page with the feedback widget, and gives you the link; read the comments with `publish {action: "feedback", id: …}`. The link works only where you exposed the public plane (`AGNT_PUBLIC_ADDR`, or `agnt publish serve`); see [Public walkthroughs](https://github.com/standardbeagle/agnt/blob/main/docs/public-walkthroughs.md#12-published-boards) for what a shared board can and cannot carry.

Saving needs a local, tailnet or Cloudflare Access-verified browser: a visitor on a public tunnel cannot write files into your project.

## Board format

```json
{
  "version": 1,
  "name": "Checkout",
  "fidelity": "wireframe",
  "breakpoints": [
    {"id": "base", "label": "Mobile", "width": 375},
    {"id": "tablet", "label": "Tablet", "width": 768, "minWidth": 768},
    {"id": "desktop", "label": "Desktop", "width": 1280, "minWidth": 1024}
  ],
  "tokens": {"color.primary": "#2563eb"},
  "root": {
    "id": "n1", "kind": "frame", "name": "Page",
    "style": {"display": "grid", "gridTemplateColumns": "1fr", "gap": "24px"},
    "at": {"desktop": {"gridTemplateColumns": "2fr 1fr"}},
    "children": [
      {"id": "n2", "kind": "stencil", "stencil": "button", "text": "Pay now", "variant": "primary"}
    ]
  }
}
```

- `kind` is `frame` (a container), `stencil`, `text`, `image` or `html` (markup in `html`, cleaned as described above).
- More pages go in `pages` (`[{"id": "pricing", "name": "Pricing", "root": {…}}]`); `root` is the first page, `home`. Any node may carry `link` (a page id).
- Components go in `components` (`{"card": {"name": "Card", "root": {…}}}`). An `instance` node has `ref` (the component's key) and optional `overrides`, text keyed by the master's node ids.
- The export puts each page in `<section class="agb-page" id="page-<id>">` and each link in `<a href="#page-<id>">`, so the HTML file clicks through with CSS `:target` alone. The build request lists the pages and components.
- An `image` with `src` (`assets/<32 hex>.png|jpg|gif|webp`) shows that uploaded file, with `text` as its alt text; without one it is a placeholder. Any other `src` is dropped.
- `style` holds camelCase CSS declarations, and `at.<breakpoint>` holds that breakpoint's overrides.
- Stencils with several entries (tabs, lists, tables) take them from `items`, one per line, with table cells split by `|`.
- Properties outside the layout, box, typography, colour, border and effect set are dropped, as are values that would load a URL, break out of the declaration, or use `position: fixed`. The editor says which ones.

## API

```javascript
const b = window.__devtool.board
b.open({ template: 'dashboard' })   // or { slug: 'checkout' } to open a saved board
b.list()                            // saved boards in .agnt/designs
b.load('checkout')                  // the board document
b.save(doc, { slug: 'checkout' })   // writes .json, .html (and .png)
b.toHTML(doc)                       // the static page
b.compileCSS(doc, 'media')          // the board's CSS
b.validate(doc)                     // problems, as sentences
b.close()
```
