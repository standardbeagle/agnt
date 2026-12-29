---
sidebar_position: 15
---

import ModeVideo from '@site/src/components/ModeVideo';
import DemoVideo from '@site/src/components/DemoVideo';
import LiveDemo from '@site/src/components/LiveDemo';

# Sketch Mode

An Excalidraw-like wireframing overlay injected into the page. The developer draws shapes and UI primitives directly on top of the live page, then sends the sketch to the AI agent as a build instruction — "make it look like this."

<ModeVideo src="/img/sketch-mode.webm" poster="/img/sketch-mode-poster.webp" label="Sketch mode active over a dashboard — top toolbar with shape tools, a left properties panel for stroke/fill/opacity, an Undo/Redo/Clear/Done bar, and shapes being drawn onto the live page." />

<DemoVideo src="/video/live-sketch.webm" poster="/img/live-sketch-poster.webp" label="Three circles drawn on an empty Goals panel reach the coding assistant as elements and come back as goal rings; agnt ghosts the sketch over the result with a measured verdict per circle." />

*Full story: [Draw it, don't describe it](/demos/live-sketch).*

<DemoVideo src="/video/sketch-build.webm" poster="/img/sketch-build-poster.webp" label="Three labelled boxes drawn over a pricing TODO become pricing cards in the source, each measured against its box." />

*Sketch as a construction tool: [Sketch it on your app. Get it built.](/demos/sketch-build).*

<LiveDemo demo="sketch" title="Sketch on a sample page">

Draw three boxes on a running page, send them, and compare the build with your
drawing.

</LiveDemo>

## API

```javascript
window.__devtool.sketch.open()       // enter sketch mode
window.__devtool.sketch.close()      // exit
window.__devtool.sketch.toggle()     // toggle
window.__devtool.sketch.save()       // save and send to the agent
window.__devtool.sketch.setTool(t)   // select a drawing tool
window.__devtool.sketch.undo()       // undo last action
window.__devtool.sketch.redo()       // redo
window.__devtool.sketch.clear()      // erase everything (one undoable step)
window.__devtool.sketch.toJSON()     // export the sketch as JSON
window.__devtool.sketch.fromJSON(j)  // import a sketch from JSON
window.__devtool.sketch.toDataURL()  // export as a PNG data URL
window.__devtool.sketch.describe()   // {items, summary, labels}: what each shape means on the page
```

The content frame's `window.__devtool_sketch` adds the compare API (see
[Compare with sketch](#compare-with-sketch)): `compare(show?)`, `hasCompare()`,
`compareInfo()`, `ghost(elements | record, {ttl})`, `hideCompare()`, `edit()` and
`lastSketch()`.

## The Dock

Sketch mode draws straight on the live page: no dim, no dot grid, just the kit's accent frame
(`#__devtool-mode-frame[data-mode="sketch"]`). The dock is the shared
[mode shell](/api/frontend/ui-kit#kitmodeshellopts--controller), about 590px wide:

```
[grip] ✎ Sketch | Select Box Ellipse Arrow Pen Text | Style Undo More | Attach sketch  ×
```

- **Placement.** On open the dock goes where it covers the least of the host: top centre, top
  shifted left or right, or bottom centre, scored by how much of its footprint lands on links,
  buttons, headings or text. A fixed or sticky header is always cleared (`safeInsets`). Drag the
  grip to move it, or pick More > Toolbar > Top / Bottom.
- **Style** is one button showing the current ink and weight. Its popover holds five ink swatches
  (page ink, red, amber, green, blue: a palette of its own, not the status colours), stroke
  Thin 2 / Medium 4 / Bold 6, text size S 18 / M 24 / L 32, and Outline / Tinted fill. The active
  swatch is ringed and checked.
- **More** holds Pin, Eraser, Make room, Redo, Clear sketch, Dictate a note (when speech is
  available), Page (This page / New page in this layout), Snap / Free, the background (Live page / Snapshot / Wash, wash opacity), Grid / Invert /
  Sketchy, Toolbar Top / Bottom, and Recapture page.
- **Attach sketch** (`#__devtool-sketch-done`) is disabled until something is drawn.
- **The hint pill** (`#__devtool-sketch-hint`, bottom centre, above the dock when the dock is
  down there) says what the current tool does on an empty canvas, then `3 shapes · ⌘↵ attach ·
  Esc exit`, and steps back after a few seconds.

## Drawing on the page

The drawing knows the page it is on.

- **Snapping.** While a box, ellipse or arrow is drawn, moved or resized, its moving edge snaps
  within 6px to page element edges and to the other boxes, shown as a 1px accent guide. A new box
  also snaps to an earlier box's width and height (`= width`) and to the gap of the row it
  continues. Gap pills show the distance to the nearest neighbour (`16`). Hold `Alt` to draw free;
  hold `Shift` for a square or a 45° arrow. More > Free turns snapping off.
- **Readout and target lock.** A mono tag at the pointer shows the size (`324 × 114`). A tag at
  the shape says what it will mean, and the element it locks to gets a dashed outline:
  `Around div.card “Revenue”`, `New · inside Goals (div#goals-empty)`,
  `New · below div.panel “Recent invoices”`. After you let go the tag
  stays for a moment, and selecting a shape shows it again.
- **Double-click** a page element with the Box tool to box it exactly (Ellipse: to circle it).
- **Circle it.** With the Pen, a stroke that closes on itself becomes an ellipse; drawn round an
  element it becomes a clean ring round that element. `Alt` keeps the raw stroke.
- **Arrows** keep the direction you drew: an open tail marks the start while you draw, and a
  selected arrow shows a hollow tail and a filled head, each draggable on its own (24px targets).
  The tag names both ends: `div.card “Revenue” → div.card “Active users”`.
- **Text** is typed inline, chromeless (a dashed baseline and the caret), at its final face, size
  and colour. Text inside a box is that box's **label** and is set in the UI sans at 600. Text
  anywhere else is a **note**, set in Caveat 600 (embedded, SIL Open Font License), on a soft plate
  when it sits over page content.
- **Legibility.** Every stroke, arrowhead and word is drawn twice: first a halo in the page's own
  background colour (4px wider, 85%), then the ink, so marks stay readable where they cross page
  text, on light and dark pages and in the exported PNG. Boxes have 6px corners.
- **Editing.** Select to move; drag a corner to resize; arrow keys nudge 1px (`Shift` 10px);
  `Ctrl/⌘+D` duplicates.

## Changing the page while you sketch

Two tools change the live page so the drawing has somewhere to go. Both are previews: agnt sets
inline styles on the page's own elements, keeps what was there, and puts it back when sketch
closes (after an attach, once the picture of the page is taken). The page's source never changes;
the AI reads what you meant in the summary.

- **Make room** (More > Make room, `K`): press on a page section and drag down. The section moves
  down by the drag (its `margin-top` grows, so the page reflows and a real gap opens above it),
  drawn as a dashed `New space · 300px` area. The section is the first section-like block above
  the pointer: a `section`, `article`, `aside`, `header`, `footer`, `form` or `figure`, or a child
  of `main` or the body. `main` and the body never move. A pinned section (`position: fixed`,
  `sticky` or `absolute`) is refused, and so is a spot with no section, with the reason in the
  hint. Dragging the same section again resizes its room; a drag under 12px adds nothing. Undo,
  redo, Clear sketch and the Eraser move the section back with the room. The summary says:
  `make room: move section#features "Built to be rearranged" down 300px; the new content drawn in
  the 300px gap above it goes there`, and every shape drawn in the gap is placed `in the new space
  above section#features …` (`target.relation: 'new-space'`).
- **New page in this layout** (More > Page): the app's header, navigation and footer stay, and its
  content area is shown empty (its children hidden, the area at least the rest of the screen tall)
  so a new page is drawn in the app's own layout. The content area is `main` (or `role="main"`),
  else the largest block beside a `header`, `nav` or `footer`, looking through single wrappers
  such as `div#root`. With neither, nothing changes and the hint says why. The summary starts
  `New page in this app's layout (as on /): keep its header, navigation and footer; main is shown
  empty, and what is drawn in it is the new page's content.`, and `toJSON().page` is
  `{mode: 'new-page', layout, content}` (`null` for This page). `__devtool_sketch.blankPage(on)`
  switches it from code and returns whether it took effect.
  With it on, **More > Wireframe board** opens the [design board](./boards.md#design-on-this-page)
  in that area instead of full screen, to lay the page out with blocks.

## Tools

Pass any of these to `setTool(name)`:

| Group | Tools |
|-------|-------|
| Shapes | `rectangle`, `ellipse`, `line`, `arrow`, `freedraw`, `text`, `marker` (pin), `eraser`, `select` |
| Page | `room` (Make room) |
| Wireframe primitives | `button`, `input`, `note`, `image` (placeholder) |

## Keyboard Shortcuts

| Key | Action |
|-----|--------|
| `Escape` | Staged: finish the text, close a popover, cancel the stroke, clear the selection; with shapes on the page the next Escape asks (`Discard 3 shapes? Esc again to discard · ⌘↵ attach`), and only the one after exits. Close (×) asks the same way. |
| `Ctrl+Enter` / `Cmd+Enter` | Attach the sketch to your message |
| `V` `R` `O` `A` `P` `T` `M` `E` `K` | Select, box, ellipse, arrow, pen, text, pin, eraser, make room |
| `1`–`5` | Ink swatch |
| `F` | Toggle fill |
| `G` | Toggle the dot grid |
| `Alt` (held) | Draw without snapping |
| `Shift` (held) | Square box, 45° arrow |
| Arrow keys | Nudge the selection 1px (`Shift`: 10px) |
| `Delete` | Erase selected element |
| `Ctrl+Z` / `Ctrl+Shift+Z` | Undo / redo |
| `Ctrl+D` | Duplicate the selection |

## Sending to the Agent

Opened from the panel's **Sketch** button, **Attach sketch** closes the overlay and attaches the
sketch to your next message as a chip. The attachment carries:

| Field | |
|---|---|
| `label` | `Sketch · 6 shapes` |
| `caption` | `Paid, Pending, Invoiced · 3 boxes` (the words written on the sketch, then the shape count by kind: `3 circles`, `2 ellipses`, `3 shapes` for a mix) |
| `labels` | the words, in drawing order |
| `thumbnail` | a 224×144 crop of the marked region with air round it, so it reads at chip size |
| `captureState` | `capturing`, then `page` (a picture of the page with the ink) or `shapes-only` with `imageError` saying why |
| `sketchId`, `editable` | an edited sketch (`__devtool_sketch.edit()`) replaces its own chip |

The agent gets:

- **A picture**: a PNG of the sketch drawn over a capture of the page, saved under `.agnt/audit` and
  listed as `file:` under the message's `sketch:` line. If the page cannot be captured, the image is
  the sketch alone and the summary says so and why.
- **A readable summary** of what each shape means, with page text in its own case. Each shape
  is named by its kind (`box`, `circle`, `ellipse`; a row of mixed kinds is `shapes` with the mix
  spelled out). Labels fold into their boxes, a note within 80px of a shape becomes that shape's
  note, and a row of shapes in empty space is one clause. A shape or row that lies wholly inside
  one page element (smaller than `main` or the body) is placed **inside** it, named by its heading
  and selector, or by its selector alone when it has no heading:
  `3 shapes: 1) row of 3 equal circles (120×120, 10px gaps) inside Goals (div#goals-empty)`,
  `3 shapes: 1) row of 3 equal boxes (280×150, 20px gaps) inside div.todo`.
  Only shapes with no such holder are placed by their nearest neighbour, for example
  `7 shapes: 1) row of 3 equal boxes (324×114, 16px gaps) below div.panel "Recent invoices", aligned to div.cards columns — labels: Paid, Pending, Invoiced; 2) box around div.card "Revenue" — note: "make this the hero"`.
  A layout container a quarter of the screen or larger is never named by its first heading.
- **Structured shapes**: each element in `toJSON().elements` carries `target` (or `from` / `to` for
  arrows and lines): `{relation, selector, name}`, plus `label`, `note` and `row` where they apply,
  and `container` (`{relation: 'inside', selector, name}`) when the shape's group lies inside one
  page element.
  `toJSON().viewport` records the viewport size and scroll.
- **Text still being typed**: while the Text tool's inline editor is open, `toJSON().elements`
  includes its words as a text element marked `pending: true` (an edit in progress replaces the
  old words in place). Reading never commits or closes the editor; Enter, Escape, blur or the next
  click commits the same element, same `id`, without `pending`. An empty editor adds nothing.

## Compare with sketch

The sketch does not vanish when it is attached. Its geometry is kept for this tab and path
(sessionStorage), together with what was under each box at that moment. On the first reload after
an attach (within 30 minutes) the sketch ghosts back over the page for 4.5 seconds, dashed at 45%,
and each box gets a verdict measured against the live DOM:

| Verdict | When |
|---|---|
| `✓ Built here · Δ6px` | nothing was under the box when you drew it; now an element overlaps it (IoU ≥ 0.35), and its largest edge offset is 6px |
| `✓ Changed here · Δ12px` | a different element is there now, or the same one moved or resized |
| `Unchanged since the sketch` | the same element, in the same place |
| `≠ Nothing here yet` / `≠ Element moved or removed` | nothing overlaps the box |

A mark drawn inside a part of the page that is closed now (a menu, dialog or panel that was
open when you sketched: hidden by `display`, `visibility`, `opacity: 0` or `hidden`) is not
replayed and gets no verdict; its box has status `closed`, and the pill says `1 box is in a part of
the page that is closed now (div.mega-foot): open it and press Compare`. A host that is gone from
the page is not "closed": its box gets the usual `≠` verdict.

Offsets are only claimed when the viewport width matches the sketch's; otherwise the pill says
`Page layout changed (1440 → 1280px wide)` and no numbers are shown. A matched element gets a
green hairline. The verdicts are measurements of the page, not a report of agent activity.

A pill (`#__devtool-sketch-compare`) at the bottom says what is shown (`Showing sketch · Your
sketch from 2 min ago · 3 of 3 boxes have a new or changed element`) with **Compare** (hold to see
the sketch, release to see the page; click to toggle), **Edit sketch** (reopens sketch mode with
the same shapes) and dismiss. It steps away after an automatic reveal.

For the panel or a script:

```javascript
const s = targetWindow().__devtool_sketch     // the content frame's sketch module
s.hasCompare()        // a sketch was attached on this page in this tab
s.compare()           // toggle; compare(true) / compare(false) to set. → {shown, info} | null
s.compareInfo()       // {ts, ageMs, layoutChanged, sentence, boxes: [{status, text, delta, rect}]}
s.edit()              // reopen with the attached shapes; Attach replaces the chip
s.ghost(elements, { ttl: 4000 })  // draw any elements as a ghost
```

Showing and hiding fire `devtool:sketch-compare` on the content document with
`{ available, shown, summary }`.

The legacy `save()` path sends the drawing directly instead. `save()` logs a `sketch` event
carrying the drawing (as structured JSON and/or a rendered image) and the page context. The agent
receives it via the channel sink, PTY injection, or proxy log:

```json
proxylog {proxy_id: "dev", types: ["sketch"]}
```

## Export / Import

```javascript
// Persist a sketch
const data = window.__devtool.sketch.toJSON()

// Restore it later
window.__devtool.sketch.fromJSON(data)

// Get a PNG for embedding or comparison
const png = window.__devtool.sketch.toDataURL()
```

## See Also

- [Design Mode](/api/frontend/design-mode) — iterate on existing elements rather than drawing from scratch
- [Floating Indicator](/api/frontend/indicator) — where sketch mode is launched
