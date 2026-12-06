---
sidebar_position: 13
---

import ModeVideo from '@site/src/components/ModeVideo';
import DemoVideo from '@site/src/components/DemoVideo';

# Responsive Mode

An interactive responsive workbench — the fourth indicator mode, beside sketch and design. It drives a live iframe of the current page at a controllable width, detects layout shifts programmatically as you change the width, and hands a break off to the AI agent for a fix that the agent can then re-verify by driving the same width back.

Where [`responsive_audit`](/api/responsive_audit) is a headless one-shot across fixed viewports, Responsive Mode is a human + agent loop: dial into the exact width where layout breaks, see the broken elements highlighted, ship them to the agent, watch the fix land.

<ModeVideo src="/img/responsive-mode.webm" poster="/img/responsive-mode-poster.webp" label="Responsive mode — width presets, a width field, annotation modes and Send to AI across the top, with a live iframe of the page at a phone width, numbered root-cause outlines, and the overflow drawn as a hatched band past the device edge." />

<DemoVideo src="/video/resize-components.webm" poster="/img/resize-components-poster.webp" label="Check all widths finds 5 of 6 widths breaking on a game lobby; three components are named and their fixes previewed; after the coding assistant's edit, ten widths all fit." />

*Full story: [Every width, measured live](/demos/resize-components)*

<DemoVideo src="/video/drag-resize.webm" poster="/img/drag-resize-poster.webp" label="The edge handle pulled from 1440px to 375px: the hatched spill grows past the device edge, a cause's fix is previewed, Send to AI hands the report over, and Recheck retracts the spill to zero." />

*The drag handle in action: [Drag until it breaks](/demos/drag-resize).*

## Opening It

- **In the browser**: click the responsive button in the floating indicator toolbar.
- **From the agent**: `window.__devtool.responsive.open()`.

The workbench takes over the viewport and shows the live page centred on a stage at the chosen width. In the chrome shell it resizes the shell's own content frame in place: the frame is never reparented, so the page does not reload and keeps its state. Outside a shell it hosts a separate preview frame.

The chrome is the shared [UI kit](./ui-kit.md): the header row is `kit.modeShell` (Close and Escape, focus in and back, Mod+Enter runs the primary action), and the controls, chips, icons and receipt are kit primitives. It follows the host page's light or dark scheme. Only the stage canvas behind the device is a fixed step darker (dark hosts) or greyer (light hosts), with a faint dot grid, and the device carries the kit's dual-ring contrast shield, so a dark app never melts into a dark stage.

The chrome is two rows, 76px in total:

| Row | Holds |
|---|---|
| Header (40px) | **Responsive** · width presets (320 / 375 / 414 / 768 / 1024 / 1440; the device name is in the tooltip) · the width field · **Causes / All / Off** · **Check all widths** · the primary action · Close |
| Measurement (36px) | the verdict chip · the overflow amount (`582px sideways scroll`) · the equation (`957 page − 375 viewport`) · the cause meter with its sum · the receipt |

The width controls are the presets, the width field (type a value and press Enter; ↑/↓ step 1px, Shift 10px; drag sideways on its `px` label to scrub), a drag handle outside each edge of the frame, the ruler ticks, and the keyboard. Every control goes through one `applyWidth()`, so changes from the human and from the agent (`setWidth`) share a single source of truth.

### Handles

Each handle is a 24px hit strip just outside the frame edge, so it never covers page content. It uses pointer capture, so mouse, touch and pen all work. While you hover, focus or drag it, a bubble beside it shows the width plus the detent it sits on (`Phone`, `@700`), `Minimum` / `Maximum`, or the display scale.

- **Magnetic detents.** Within 4 CSS px of a preset or one of the page's own `@media` breakpoints, the drag snaps to it. Hold Alt to drag freely.
- **Escape** during a drag restores the width the drag started from.
- **Double-click** jumps to the next detent down; Shift+double-click goes up.
- With focus on a handle, ←/→ step 1px (Shift: 10px). It is a `role="slider"` announcing "Viewport width, 375 CSS pixels".

Workbench shortcuts, when focus is not in a field: ←/→ (Shift: 10px), `[` / `]` previous/next detent, `R` recheck, `O` cycle the annotation mode, Escape close.

### The stage

- **Centred, in CSS pixels.** All geometry is computed in the shell's CSS pixels. When an ancestor carries CSS `zoom` (a zoomed `<html>`, as in the demo recordings), rect reads are divided by the measured zoom factor, so the frame stays centred. Dragging a handle moves both edges symmetrically and keeps the handle under the pointer at any zoom.
- **The width is real.** The framed page always gets exactly the requested CSS width as its viewport. When that is wider than the stage, the frame is scaled down for display and the edge chip says so (`1440 · shown at 62%`). If the page reports a different `innerWidth`, the chip says that too (`page sees 372px`), and `getState().measuredWidth` carries the value.
- **Ruler.** A 24px band above the frame: the frame's extent, the **viewport-edge chip** that rides the frame's right edge, neutral ticks at the presets and amber diamonds at the page's own `@media` width breakpoints, labelled on both sides of centre without collisions. When the page's CSS has no width breakpoints at all, a chip says so. Click a tick to snap to it.
- **Health ribbon.** Along the ruler's bottom edge, every width the workbench has measured (while you drag, on a recheck, in a sweep) is painted red where it breaks and green where it fits, so the break cliff is visible at a glance.

### The spill

The overflow is drawn, not only stated. From the first pixel of sideways scroll, a hatched band grows out of the device's right edge: the page's real extent beyond the viewport, at the frame's scale, with a bracket along its top (`+582px`) and its end labelled `page edge · 957px`. When the band would not fit the right gutter it is compressed and labelled so (`+582px · drawn at 41%`). Once the causes settle, the band splits into one numbered slice per cause, and each cause element's true box beyond the edge is drawn inside it as a dashed outline. A previewed fix shows as the part of the band it would remove.

When the page changes at a fixed width (a reload, a fix landing), the band **retracts** rather than snapping. That is the recheck moment: at the sent width, the hatched band folds back into the frame, the frame's ring flashes green once, and the headline reads `375px viewport · sideways scroll 582 → 0px`.

### Headline

Two measurement tiers keep every readout honest:

- **Live.** On the same animation frame as every width change, the workbench reads the framed page's `documentElement.scrollWidth` against its `innerWidth`. The width field, the edge chip, the overflow amount, the meter and the spill all draw from it, so they agree at every frame of a drag.
- **Settled.** 250ms after the width stops changing, the detectors run and the findings collapse into root causes. Causes, outlines, callouts and the send payload are committed together and stamped with the width they were measured at (`getState().analysisWidth`). While causes settle, the verdict chip carries a small spinner and the meter caption says `Measuring causes…`; the old width's causes are never drawn at the new width.

The headline leads with the overflow (`582px sideways scroll`), then the equation behind it (`957 page − 375 viewport`), then an 8px meter with a notch at the viewport edge. Its overflow part is one slice per cause, with the unexplained remainder in grey, and under it the sum: `① 314 + ② 213 + ③ 5 + 50 unexplained = 582px`. Hovering a slice, a card or a term highlights the same cause everywhere.

A settled page that fits reads `Fits horizontally at 375px`, with `5 other findings · Show` when there are any (Show switches to **All**). A page that cannot be read shows `Waiting for the page at 375px…` or `Couldn't measure this page` with **Retry**, never a green meter.

## Root causes

`responsive.js` flags every element whose box ends past the viewport, so one 640px table produces a finding for each row, cell and badge. The workbench collapses those findings with `__devtool_responsive.clusterCauses(win, findings)`. It walks the flagged elements and their ancestors and reads the CSS that pins a width:

| Kind | Title on the card | Rule line |
|------|-------------------|-----------|
| `min-width` | Can't shrink below 640px | `table · min-width: 640px` |
| `grid-fixed-track` | Fixed 220px column (aside) never collapses | `.layout · grid-template-columns: 220px 1fr` |
| `grid-columns` | 3 columns never stack / Columns stay at least 400px wide | `.cards · grid-template-columns: …` |
| `fixed-width` | Fixed at 900px wide | `.hero · width: 900px` |
| `flex-nowrap` | Row of 2 items never wraps | `header · flex-wrap: nowrap` |
| `nowrap` | Text never wraps | `.badge · white-space: nowrap` |
| `overflow` | Unexplained · ends 525px past the edge | (overflow that no constraint explains is named, not dropped; drawn grey) |

Where constructed stylesheets are available (current browsers), each cause is **measured** rather than guessed. Candidate constraints are relaxed in a temporary adopted stylesheet, which involves no DOM mutation, so page `MutationObserver`s and agnt's own mutation log see nothing. The sheet is removed in the same task, so nothing paints.

- `forcesPx` is how much page width a constraint still forces when all the other candidates are relaxed. A candidate that forces 0px at this width is dropped. These numbers overlap (a sidebar and the table in the column beside it push the same page edge), so they do not add up to the headline.
- `savesPx` is what does add up. The causes are relaxed one at a time, cumulatively, always taking the one that saves the most next. `savesPx` is what fixing that cause saves once the causes ranked above it are fixed, and `residualPx` is what remains with every detected rule relaxed, so `sum(savesPx) + residualPx === overflow`, in whole pixels (`reconciled: true`). The causes are numbered in that fix order. Without constructed stylesheets the cards say `Likely cause` instead of a pixel figure.

### On the stage

Each cause gets a 1.5px numbered outline with a contrasting keyline and no fill, so the page stays readable. Its number badge sits on the outline's top-left corner. Cards go in the **left** gutter (the right one belongs to the spill), stacked at the height of their outline and joined by 1px elbow leaders that stay in the gutter and end at the frame edge with a tick. Inside the frame only a faint extension reaches the outline, and never across another cause's box. Annotations fade in after the settle; a drag never moves stale ones.

Each card shows, in full:

1. the badge, the plain-language title, and the pixels fixing it saves (`−314px`);
2. the element and rule (`table · min-width: 640px`);
3. the suggested fix, inline, in green: `→ min-width: 0 at this width, or wrap it in an overflow-x: auto container`;
4. **Preview fix** (a switch), **Copy CSS** (an `@media (max-width: <width>px)` rule built from the relaxation), and **Send only this cause**.

Click a card (or press Enter on it) to scroll the framed page to that element and pulse its outline. When the left gutter is narrower than a 240px card plus clearance, the causes dock in a tray along the bottom of the stage instead, one row per cause (up to three), and the frame is shortened to make room.

### Preview fix

**Preview fix** applies the cause's relaxation rule (the same one `savesPx` was measured with) to the page in the frame through a persistent adopted stylesheet: no DOM mutation, nothing saved. The table visibly yields, the spill shrinks, and the headline reads `582px sideways scroll → 268px with 1 fix tried` (`→ fits with 3 fixes tried` when it fits). Every real measurement detaches the preview first, so the verdict, the causes and what is sent always describe the page as it really is. **Reset** clears the preview; closing the workbench and any reload of the page remove it. A send while a preview is on carries `tried` and `previewOverflow`, so the agent starts from a verified direction.

Overlay modes, chosen in the toolbar:

| Mode | Shows |
|------|-------|
| **Causes** (default) | numbered root causes, their cards and the spill slices |
| **All** | every finding as a thin outline, plus the causes |
| **Off** | nothing (the spill stays: it is the measurement, not an annotation) |

Annotation layers use the shared `__devtoolTokens.z.highlight` layer. They stack above the frame and below the indicator, toasts and palettes.

## API

```javascript
window.__devtool.responsive.open()             // open the workbench (returns state if already open)
window.__devtool.responsive.close()            // close it; the shell frame gets its layout back
window.__devtool.responsive.toggle()           // toggle open/closed
window.__devtool.responsive.setWidth(w)        // set the frame width (clamped to 320–1920)
window.__devtool.responsive.getState()         // width, live + settled measurement, causes, findings
window.__devtool.responsive.send()             // hand the current width off to the agent
window.__devtool.responsive.recheck()          // go back to the last sent width and measure again, now
window.__devtool.responsive.previewFix(n, on)  // preview cause n's fix (on: true/false; omit to toggle)
window.__devtool.responsive.resetPreview()     // remove every previewed fix
window.__devtool.responsive.compare(on)        // show/hide the page as it was when sent
window.__devtool.responsive.sweep()            // measure every preset and breakpoint (Promise of rows)
window.__devtool.responsive.setOverlayMode(m)  // 'causes' | 'all' | 'off'
window.__devtool.responsive.toggleOverlays(v)  // false → off; true → the last visible mode
```

### getState()

```javascript
{
  open: true,
  width: 375,
  measuredWidth: 375,        // the framed page's own innerWidth
  measuring: false,          // true while causes settle after a width change
  live: { width: 375, pageWidth: 957, viewportWidth: 375, overflow: 582 },  // same-frame tier
  analysisWidth: 375,        // the width the causes below were measured at
  overlayMode: "causes",
  overlaysVisible: true,
  headline: "page 957px in a 375px viewport · +582px sideways scroll · 3 causes",
  pageWidth: 957,
  viewportWidth: 375,
  overflow: 582,
  causes: [
    { n: 1, name: "table", selector: "…> table", kind: "min-width", property: "min-width",
      value: "640px", label: "min-width 640px", title: "Can't shrink below 640px",
      forcesPx: 289, savesPx: 314, relax: "min-width: 0 !important;", affected: 26,
      fix: "min-width: 0 at this width, or wrap it in an overflow-x: auto container" },
    { n: 2, name: ".layout", kind: "grid-fixed-track", label: "fixed 220px column (aside)",
      highlightSelector: "…> aside", forcesPx: 188, savesPx: 213, affected: 71 }
  ],
  causesMeasured: true,      // forcesPx measured (false: heuristic only)
  reconciled: true,          // savesPx + residualPx add up to overflow
  residualPx: 50,
  tried: [1],                // causes whose fix is being previewed
  preview: { pageWidth: 643, overflow: 268 },
  breakpoints: [700],        // the page's own @media width breakpoints
  lastSent: { ref: "resp-…", width: 375, pageWidth: 957, overflow: 582, causeCount: 3,
              route: "/dashboard", at: 1764892800000, outcome: "", hasSnapshot: true },
  receipt: "sent",           // the stepper stage: sent | received | working | verified | failed
  comparing: false,
  frame: { scale: 1, zoom: 1.5, left: 452.5, top: 100, height: 610, tray: false },
  shifts: [ /* every finding: id, type, severity, selector, message, isNew, details */ ],
  selectors: [ { id, selector } ]
}
```

### setWidth(w)

```javascript
// The agent dials the frame to the reported break, fixes, then re-verifies
window.__devtool.responsive.setWidth(375)
const s = window.__devtool.responsive.getState()
console.log(s.live.overflow)   // immediately
console.log(s.headline)        // after the ~250ms settle (check s.analysisWidth === 375)
```

Width is clamped to 320–1920. Setting the width re-measures the page at once (the live tier) and re-runs detection and cause analysis after about 250ms.

## Actions and the receipt

The header has one primary action, and it changes with the situation:

| Situation | Primary | |
|---|---|---|
| The width breaks and nothing is out | **Send to AI** (with the cause count) | Emits `responsive_request`. If causes are still settling it measures them first, so verdict, causes and payload describe the same width. |
| A report is out and not yet verified | **Recheck 375px** | Returns to the sent width and measures now. A break at another width is offered as the secondary **Send 414px**. |
| The page fits, or the fix is verified | **Check all widths** | The sweep below. |

After a send, the measurement row carries the kit's activity stepper (`Sent → Received → Working → Verified`) for that report. It advances only on observed events: the agent's real page actions (`agent.exec` / `agent.tool` on the activity bus) move it to Working, and only a fresh measurement on this page moves it to Verified. The workbench stores a baseline at send time: the route, width, overflow, cause list and a frozen copy of the page. Every settled measurement at that width on that route is compared with it:

- **Fixed:** overflow was above 0 and is now 0. The stepper is verified, `check.verified` is published on the activity bus, the spill retracts, the ring flashes, and the headline reads `375px viewport · sideways scroll 582 → 0px`.
- **Better or worse:** the stepper reads `AI working · 2 causes remain` and the note `582 → 120px sideways scroll` (or `Worse: …`), published as `check.failed`. Not verified.
- **Elsewhere:** at another width the receipt says `Sent at 375px` and never presents an old pass as current; on another route it says `Open the original page to compare`.

If no agent action follows for 20 seconds the receipt adds `Not picked up yet · is your AI running?` (a hint; the stepper itself never advances on a timer). If the message could not leave the page, the row says `Not sent — agnt connection is down` and offers **Retry**. It never fails silently.

**When sent.** After an improvement at the sent width, **When sent** lays the frozen page over the live frame at the same width and scroll position (a sandboxed copy with its stylesheets inlined and no scripts, so a later CSS edit cannot repaint it), tagged `When sent · 957px page`, and the spill shows the old overflow. Press again to return to the live page. When the page could not be captured, the comparison is the two measurements alone.

**Check all widths.** Measures the live page at every preset and on both sides of every page breakpoint (`Checking 3 of 8… · Cancel`), paints the health ribbon, and lists one chip per width (`375px +582px · 3 causes`, `768px fits`). Click a chip to go to that width. Completed rows survive a cancel. The headless multi-viewport audit stays available as [`responsive_audit`](/api/responsive_audit).

## Events

| Event | Payload | Forwarded to |
|-------|---------|--------------|
| `responsive_request` | `{ref, width, headline, pageWidth, viewportWidth, overflow, causes[], reconciled, residualPx, tried[], previewOverflow, shifts[], selectors[]}` | proxylog, overlay notifier, and the channel sink. The text the agent reads lists the root causes first with what fixing each saves, then `Fix order: 314 + 213 + 5 + 50 unexplained = 582px sideways scroll.`, then any fix previewed in the browser and its measured result, and caps the finding list at 25. |
| `responsive_state` | `{width, shiftCount, pageWidth, overflow, causeCount}` | proxylog and overlay only. It is **not** forwarded to the channel, to avoid spam on every settle. |

`responsive_state` is logged on open and whenever the width settles (once at the end of a sweep, not per width). `responsive_request` fires only on an explicit hand-off.

## Typical Loop

1. Open Responsive Mode and drag an edge in. The spill grows out of the device from the first pixel of overflow.
2. Read the numbered causes and their fixes; flip **Preview fix** on the biggest one to watch the spill shrink.
3. Click **Send to AI**. The agent receives the headline, the reconciled causes and what you previewed, edits the CSS, and reloads.
4. At the same width the workbench re-measures by itself after the reload (or click **Recheck 375px**): the spill retracts to zero and the receipt is verified. Then **Check all widths** for regressions.

## See Also

- [responsive_audit](/api/responsive_audit) — headless multi-viewport audit
- [UI kit](./ui-kit.md) — the mode shell, stepper and activity bus the workbench is built from
- [Layout Diagnostics](/api/frontend/layout-diagnostics) — overflow and stacking-context primitives
- [Responsive Design Testing with AI](/guides/responsive-design-testing-ai) — workflow guide
