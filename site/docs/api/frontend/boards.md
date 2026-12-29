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

There are two ways to work, with the same tools and the same files:

- **Tools → Design on this page** draws in place, on your live page: a new page in its empty content area, or a component beside the elements it will sit with.
- **Tools → Design board** is full screen, for a standalone page such as a landing page.

Sketch mode has the board too, under **More → Wireframe board**; with **New page in this layout** on, it opens in place. `window.__devtool.board` opens either from code. Switch between **Wireframe** and **Hi-fi** in the toolbar.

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

## Design on this page

Add an empty route to your app (an empty `dashboard.tsx` is enough), open it, and choose **Tools → Design on this page** ([see it in a video](/demos/board-on-page)):

- **This page** puts the canvas in the route's content area. Your app's header, navigation, sidebar and footer stay around it. If the page already has content, the entry reads **A new page in this layout**: that content is hidden while you draw, and the AI is told the new page only borrows the layout.
- **A component** lets you point at the page. Near an element's edge the component goes before or after it, along the direction its parent lays things out; in the middle it goes inside. **↑** takes the element around it, **Esc** cancels. In **Inspect**, **Design ▾ › Add a component here** does the same for the selected element.

The canvas is part of the page's flow, so it has the width the real thing will have. The dock at the foot of the window shows that width and the breakpoint it gets, for example `Tablet · 1012px`, and follows when you resize the window. Narrower breakpoints can be shown; a wider one needs more room than the place has, so the toolbar marks it and points you to full screen. Blocks, properties and the rest of the toolbar float over the page: drag them by their headers, or close them. **Full screen** in the dock, and **On the page** in the full-screen toolbar, switch between the two with your work and undo history intact.

Your source files are not changed, and the page is only previewed on:

- agnt adds one element to the page and hides a new page's old content with one style rule. Closing the board removes both.
- Page styles do not reach the board, and the board's do not reach the page. Clicks and keys inside the board do not reach your app.
- When your app re-renders or replaces that part of the page, the board goes back to its place. On another route, or when the element it belongs beside is gone, it waits and says so; it returns when the place does. If a page keeps removing it, it stops trying and offers full screen.
- A reload (your dev server saving a file, for example) brings an open board back with its unsaved work. This is kept in the browser tab for 30 minutes. A board you closed with unsaved changes is offered as **Continue** in the same menu.

A hi-fi board started on a page takes its text colour, background and fonts from that page.

**Send to AI** also says where the design goes: "the page at `/dashboard`, inside the app's content area", keeping the app's header and navigation, or "directly after" the element you picked. When your AI's page then appears in an empty route, the board closes to show it.

## Redesign a component

In Inspect, select a component and choose **Design ▾ › Redesign this element**. The board takes the original’s place and width, and its height follows the content. The original stays in the page, hidden until you close the board, switch to full screen or leave the route. If the app redraws the component, agnt checks its selector, tags, classes, child counts, links and other identifying attributes before hiding it again. An ambiguous or changed match leaves the page visible. Text the page changes, such as a live reading, does not matter: the board keeps the text it copied, and only your own edits are sent.

The static copy captures one viewport width. Text, inline formatting and supported images become editable board nodes. The board omits scripts, stylesheets, form state, shadow content, iframe documents and video playback. A canvas is copied as a still picture of its pixels at capture, locked in place. It becomes a transparent placeholder marked **Canvas** when the picture cannot be used: the pixels came from another site, the canvas is blank or WebGL had cleared it, its drawing size is zero or over 16 megapixels, or the pictures would take the snapshot over 384 KiB. Capture notes give the reason. Visible inline SVGs, iframes, videos, custom elements and detected shadow hosts become locked image placeholders at their layout size. Select a surrounding component as the root. Hidden and zero-size instances stay out. Capture notes count placeholders and the message asks the AI to keep the originals. Only matching container rules on the component, its ancestors or its descendants and selectors that fail to parse count as unchecked. Closed roots created before agnt loaded or declared in HTML may be undetectable. The capture notice lists skipped content. Images with external, signed or unsupported URLs become placeholders. Same-origin images still depend on the app serving those URLs.

With no breakpoint overrides, **Full screen** previews Base at the captured width. Choosing Mobile, Tablet or Desktop selects a saved width. The preview leaves the breakpoint definitions intact. **Layers** appears for multiple nodes. A frame with one text child shares a row with it until you select the text. Labels refresh after edits and shorten at word boundaries with an ellipsis. Only ordinary boards offer **Name**. Grid placement labels run along the bottom for columns and the right for rows, clear of the corner and drag handles. Select an image to edit **Alt text**. Parent actions appear only for children of captured elements.

Colour, font, shadow and token pickers in **Properties** work as they do in Inspect, on the board only. A token stays a token in the JSON, the HTML and the message.

**Send to AI** opens a review with Before and After and the list of changes. Confirming saves the board and sends the message, together with any attachments waiting in the panel. See [Redesign a component](../../features/on-page-design.md#redesign-a-component) for the review and the message.

Pending Inspect edits are attached when the board opens. If the capture or the handoff fails, Inspect keeps them, with its selection and state. A message over 65,536 bytes, including the note, is not sent. It reports its size and the three largest node entries.

For a transform matrix, **Decompose** checks that the browser reports exactly the same 16 matrix values for the proposed functions. The board parses the whole replacement list and checks it against the proposal. **Apply functions** repeats both checks before making the change.

The saved JSON includes the original text and a sanitized baseline. Review it before sharing. Choose a smaller component if the capture exceeds 512 KiB including the baseline, 2,000 nodes, 32 levels or 2,000 characters in one text or alt value.

## Build

- **Stencils:** navigation (navbar, tabs, breadcrumb, pagination, sidebar, footer, link), text (heading, paragraph, text lines, badge, alert), forms (button, text input, text area, dropdown, search, checkbox, radio group, toggle, slider, progress), media (image, video, map, chart, avatar, icon) and content (card, list, table, dialog). Click one to add it into the selected container, or after the selected element. You can also drag it onto the board.
- **Containers:** Stack (`flex-direction: column`), Row, Box (with a border) and Grid.
- **Grid setups** are literal CSS, shown and edited as written: `repeat(12, 1fr)`, `repeat(3, 1fr)`, `repeat(auto-fit, minmax(220px, 1fr))`, `240px 1fr`, `1fr 2fr 1fr`, and holy grail with `grid-template-areas`. A child's placement is its `grid-column` / `grid-row` (`span 2`, `1 / -1`, `2 / 5`) or `grid-area`. Selecting a grid overlays the columns the browser actually laid out.
- **Breakpoints:** Mobile 375, Tablet 768 (from 768px) and Desktop 1280 (from 1024px) to start with; **+** edits them (name, preview width, the min-width the rule starts at), adds your own (up to 8) and removes one along with its overrides. An edit made while a wider breakpoint is showing is saved as an override for that width and up, exactly like a mobile-first `@container board (min-width: …)` rule. **All** shows every breakpoint side by side; a breakpoint wider than the canvas is scaled to fit and labelled with the zoom.
- **HTML block** (in Containers) holds plain markup for what the stencils cannot say. It is cleaned on every edit and when the board opens: scripts, styles, forms, frames, event handlers, `id`s and links other than http(s), mailto, in-page anchors and same-origin paths are removed, and inline `style` keeps only the allowed declarations.
- **Images:** **Upload image** in Containers, or drop or paste PNG, JPEG, GIF or WebP files (4 MB each) onto the board. They are stored beside the board in `.agnt/designs/assets/`, named by their content, so the export refers to `assets/<hash>.png` and the Redesign message uses `.agnt/designs/assets/<hash>.png`.
- **Select several** with Shift+click. Delete, duplicate, copy, cut and group act on all of them.
- **Copy and paste:** Ctrl+C / Ctrl+X / Ctrl+V. Copied elements paste into the selected container, or after the selected element, and into a board in another tab. Pasted text becomes a text element.
- **Zoom and pan:** the − / Fit / + control (in full screen, Fit centres a small redesign and enlarges it up to 2×), Ctrl+wheel, Ctrl+= and Ctrl+−, Ctrl+0 to fit, Ctrl+1 for 100%. Drag with the middle button, or hold Space and drag, to pan.
- **Components:** select an element and press **Make component** in the inspector. It becomes the master, and an instance takes its place. Add more instances from **Components** at the top of the palette. **Edit component** opens the master on the canvas: change it once and every instance on every page follows. An instance can change its own text; **Detach** turns it into a plain copy. Deleting a component turns its instances into plain copies, so the pages look the same.
- **Pages:** the page menu in the top bar switches pages; **Pages** adds, renames and removes them. Give any element a **Links to** page in the inspector, then press **Play** to click through the prototype (Esc stops). In the wireframe, linked elements show a dashed outline while you edit; Hi-fi and Play show the design without marks.
- **Draw** brings the sketch tools over the board for notes and arrows. The ink is saved with the board.
- **Keys:** Delete, Ctrl+D duplicate, Ctrl+G group in a stack (Ctrl+Shift+G in a row), Alt+↑/↓ reorder, Ctrl+Z / Ctrl+Shift+Z undo and redo, Ctrl+S save, Esc deselect or close.

## Hand it to your AI

On an ordinary board, **Send to AI** saves, then puts a build request in the agnt panel. The request names the HTML and JSON files, the PNG preview, the breakpoints, and the project's stack as agnt detects it from `package.json` (for example "Next.js (React), Tailwind CSS, shadcn/ui") or its project type (Rails, Django, Laravel, Phoenix …), and outlines the structure. Review it and press Send. A [redesign](#redesign-a-component) is reviewed on the board and sent from there. **Save**, **Share** and **Send to AI** wait for image uploads.

Your AI can also create or change `.agnt/designs/*.json` itself. An open board checks its file every 2 seconds: it reloads when you have no unsaved changes, and asks which version to keep when you do.

## Share it

**Share** saves the board and puts a publish request in the agnt panel: `publish {action: "create", board: "<slug>"}`. Your AI publishes it on agnt's public plane as a read-only page with the feedback widget, and gives you the link; read the comments with `publish {action: "feedback", id: …}`. The link works only where you exposed the public plane (`AGNT_PUBLIC_ADDR`, or `agnt publish serve`); see [Public walkthroughs](https://github.com/standardbeagle/agnt/blob/main/docs/public-walkthroughs.md#12-published-boards) for what a shared board can and cannot carry.

Saving needs a local, tailnet or Cloudflare Access-verified browser: a visitor on a public tunnel cannot write files into your project.

## Where a board belongs

A board drawn on a page saves its place as `target`. A standalone board has none.

```json
"target": {"kind": "component", "path": "/reports", "selector": "section.stats", "relation": "after", "name": "section.stats", "width": 1012}
```

- `kind` is `page` (the route's content area) or `component`.
- `path` is the route, without its query. `selector` is the element a component goes beside, or the content area; a page may leave it out.
- `relation` is `before`, `after`, `inside` or `replace` for a component. A replacement stores a `fingerprint` for recovery.
- `layoutOnly: true` marks a new page that borrows the layout of a page with its own content. `name` and `width` describe the place as it was when drawn.

Opening a board with a target puts it in place when the browser is on that route, and full screen otherwise.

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
- Redesign uses semantic frames with `tag` and filtered `attrs`, inline text and image nodes with `snapshotSrc` for same-origin URLs or base64 PNG, JPEG, GIF or WebP data. The optional `redesign` object records `viewportWidth`, `baseline`, unresolved images and `provenance` by node id. Locked placeholders omit `snapshotSrc`, except a canvas whose pixels were copied. They have an id and reason in `redesign.unresolved`. The optional `redesign.inspectTarget` stores the selector where you chose the scope and its node id when captured. Provenance includes selector paths, original classes and indexes into `rules`. Mapped rules carry a file and line. Other sources are labelled unmapped and unreadable sheets are counted. `provenance[id].tokens` holds the custom properties resolved at capture, on the root and on nodes that redefine them. `declaredTokens` maps a CSS property to the token the page declares for it.
- When you save a redesign, `redesign.diff.changes` lists changed nodes by id and `redesign.diff.unchanged` counts the rest. Moves use old and new parent ids and zero-based indexes. Text and assets use old and new values. Each style change names the CSS property and breakpoint (null for base). `overrideFrom` gives the container width in pixels where an override of a changed base value starts. New declarations on added nodes have a null old value. A block’s `content` pair combines text and inline formatting. Surviving inline nodes keep separate changes such as keyframe stops, styles and attributes. When the serialized content is identical, the diff keeps inline changes individually. A computed value alone cannot prove inheritance. The board regenerates the diff from its baseline on save.
- `style` holds camelCase CSS declarations, and `at.<breakpoint>` holds that breakpoint's overrides.
- Stencils with several entries (tabs, lists, tables) take them from `items`, one per line, with table cells split by `|`.
- Properties outside the layout, box, typography, colour, border and effect set are dropped, as are values that would load a URL (`url()`, `image-set()`, `cross-fade()`, `src()`), break out of the declaration (including a comment, an unclosed quote or a line break, which would run into the next node's rule), or use `position: fixed`. The editor says which ones. The sole URL exception is a whole layer in `backgroundImage` or `maskImage` matching `url("assets/<hash>.<ext>")` or its unquoted form. The hash is 32 lowercase hexadecimal characters and the extension is `png`, `jpg`, `gif` or `webp`. Other layers may be gradients or `none`.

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
b.newPageHere()                     // draw this route's content area, in place
b.pickComponent()                   // point at a place for a component
b.open({ target: { kind: 'component', path: '/reports', selector: 'section.stats', relation: 'after' } })
b.fullScreen()                      // and b.onPage() to go back
b.where()                           // {onPage, state, target, width, breakpoint}
b.close()
```
