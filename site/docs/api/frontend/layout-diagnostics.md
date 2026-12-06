---
sidebar_position: 5
---

import ModeVideo from '@site/src/components/ModeVideo';

# Layout Diagnostics

Functions for finding layout issues across the page. Start with [`diagnoseLayoutIssues`](#diagnoselayoutissues): it runs five checks and names the cause and the fix for each finding. The inventory functions below list everything of one kind when you need the full picture.

<ModeVideo src="/img/layout-diagnostics.webm" poster="/img/layout-diagnostics-poster.webp" label="diagnoseLayoutIssues on a live page — a toast reports a containing-block trap, an ineffective z-index, and a clipped dropdown, then each symptom is outlined in red with its offending ancestor outlined in dashed amber." />

## diagnoseLayoutIssues

The cause-finding check. One bounded synchronous pass (about 30-80ms on a typical page) over five layout-bug classes where the symptom and the cause sit in different elements. Each finding names the element, the ancestor or neighbour that causes it (`cause`, `cause_property`), the fix, and the common wrong fix to `avoid`.

```javascript
window.__devtool.diagnoseLayoutIssues()   // same function as window.__devtool_layout.diagnose()
```

**Returns:**
```javascript
{
  findings: [
    {
      check: "content-spill",
      severity: "high",
      selector: ".stats",
      selector_ambiguous: true,          // only present when the selector may match more than one element
      cause: ".event-feed",              // the element under the spilled strip
      cause_property: "grid-template-columns",
      detail: ".stats lays out 742px of content in a 520px box, so .tile spills 222px sideways over .event-feed.",
      fix: "...",
      avoid: "Do not set overflow:hidden on the box: it hides the spilled content instead of making it fit, and do not shrink the neighbour to make room."
    }
  ],
  count: 1,
  scanned: 812,       // elements examined (budget: 4000)
  capped: false,      // true when the element budget or a per-check cap (15) was reached
  by_check: { "containing-block-trap": 0, "ineffective-zindex": 0, "click-interception": 0, "clipped-descendant": 0, "content-spill": 1 },
  ignored: 0          // findings suppressed by data-agnt-ignore
}
```

### The five checks

| `check` | Severity | Finds | `cause` |
|---|---|---|---|
| `containing-block-trap` | high / medium | A `position: fixed` or `absolute` element resolved against an ancestor with `transform`, `perspective`, `filter`, `will-change` or `contain`, instead of the viewport or the positioned parent the author expects ("my fixed drawer opens mid-page") | The trapping ancestor |
| `ineffective-zindex` | high | `z-index` on a `position: static` element that is not a flex or grid item: silently discarded, not losing a comparison | none (`cause_property: "position:static"`) |
| `click-interception` | high | A visible interactive element whose centre point resolves to a different element: a transparent overlay eats clicks and taps | The covering element |
| `clipped-descendant` | medium | Content cut off by the nearest ancestor with `overflow: hidden` or `clip`; only the boundary element is reported, not every descendant | The clipping ancestor |
| `content-spill` | high | A box whose in-flow content is wider than the box (grid tracks with a fixed minimum, a fixed-width child, flex items at `min-width: auto`) spilling sideways over a neighbouring element. Reported on the box whose own child sticks out, not its ancestors | The element under the spilled strip |

`content-spill` is not reported when the spilled strip covers nothing (that is a page-width matter for [responsive mode](/api/frontend/responsive-mode)), when an ancestor clips it (a `clipped-descendant`), or for absolutely positioned or scrolling content.

**Seen in demos:**
- [From admin template to command centre](/demos/hero-pulse-ops): one call finds a `containing-block-trap` (a fixed drawer inside a transformed `<main>`), `click-interception` on every map pin from an edge-fade overlay, `content-spill` on the stat tiles and charts running under the event feed, and `ineffective-zindex`. After the fix, the same call returns zero findings.
- [Three blind guesses vs one measured fix](/demos/vhs-spiral): `click-interception` names `.glare`, a see-through sheen over **Join lobby**.
- [From bug report to e2e coverage](/demos/debug-to-e2e): the trapped drawer and covered pins, then Playwright tests that lock in the fix.

The `diagnose {action: "layout"}` MCP tool runs this pass plus a current-viewport responsive-risk scan and returns stable finding ids; see [`docs/mcp-tools.md`](https://github.com/standardbeagle/agnt/blob/main/docs/mcp-tools.md).

What it does not report, because it is not a bug:

- **SVG drawing.** Circles and paths clipped by their own `<svg>` viewport. The outer `<svg>` box clipped by an HTML ancestor is still reported.
- **Absolute children of a positioned card.** A `position: relative` card with a tilt `transform` was already the containing block of its `position: absolute` children. A transformed *static* ancestor below the positioned one, or a `position: fixed` child, is still a trap.
- **Visually hidden controls.** A `.sr-only` label (1px box, `clip: rect(0…)` or `clip-path: inset(50%)`) is heard, not clicked.
- **Content under a floating bar that scrolling uncovers.** A control under a `fixed`/`sticky` bar that page scrolling can move clear of it. When the page cannot scroll, the covered control is still reported.
- **agnt itself.** agnt's injected root is never a subject, a cause or an overlay.

`selector` is never empty, SVG elements included; `selector_ambiguous: true` marks a tag/class path that may match more than one element.

### data-agnt-ignore

Mark deliberate overlap or clipping (a marquee, a decorative glare layer) on the element or on its cause:

```html
<div class="ticker" data-agnt-ignore="clipped-descendant">…</div>  <!-- one check -->
<div class="glare" data-agnt-ignore></div>                          <!-- every check -->
```

An empty value or `"true"` covers every check; otherwise give a space- or comma-separated list of check names. Checks the marker does not name still run on the element. `ignored` counts the findings that were suppressed, so a marker can never hide a problem silently.

## Inventory functions

`findOverflows`, `findStackingContexts` and `findOffscreen` list everything of one kind on the page, without judging it. Each scans up to 4000 elements, returns at most 100 results, and reports `count` (returned), `total` (found), `scanned` and `capped`.

### findOverflows

Every element whose content is larger than its box.

```javascript
window.__devtool.findOverflows()
```

**Returns:**
```javascript
{
  overflows: [
    {
      selector: ".table-wrapper",
      type: "hidden",          // "hidden" when overflow-x or overflow-y is hidden (content is clipped), else "scrollable"
      scrollWidth: 1200, scrollHeight: 500,
      clientWidth: 600,  clientHeight: 300
    }
  ],
  count: 1, total: 1, scanned: 812, capped: false
}
```

### findStackingContexts

Every element that creates a stacking context, with the properties that create it. Detects the full spec trigger set: positioned with `z-index`, `opacity`, `transform`, `filter`, `backdrop-filter`, `perspective`, `clip-path`, `mask`, `mix-blend-mode`, `isolation: isolate`, `will-change`, `contain`, and flex/grid children with `z-index`.

```javascript
window.__devtool.findStackingContexts()
```

**Returns:**
```javascript
{
  contexts: [
    {
      selector: ".sidebar",
      zIndex: "1",
      triggers: [{ property: "transform", value: "matrix(1, 0, 0, 1, 0, 0)" }],
      reason: ["transform"]    // flat property list, kept for compatibility
    }
  ],
  count: 1, total: 1, scanned: 812, capped: false
}
```

To find which context one element is in and what created it, use [`getStacking(selector)`](/api/frontend/element-inspection), which returns `stackingRoot`, `rootTrigger` and the full `chain`.

### findOffscreen

Every element entirely outside the viewport.

```javascript
window.__devtool.findOffscreen()
```

**Returns:**
```javascript
{
  offscreen: [
    {
      selector: ".slide-out-panel",
      direction: ["right"],    // any of "above", "below", "left", "right"
      rect: { top: 0, left: 1320, right: 1620, bottom: 800, width: 300, height: 800 }
    }
  ],
  count: 1, total: 1, scanned: 812, capped: false
}
```

## Common Patterns

### Why does this page scroll sideways?

```javascript
const { overflows } = window.__devtool.findOverflows()
overflows
  .filter(o => o.scrollWidth > o.clientWidth)
  .forEach(o => console.log(`${o.selector}: ${o.scrollWidth}px of content in ${o.clientWidth}px`))
```

At a phone width, responsive mode answers this better: it names each cause with the pixels it costs. See [Responsive Mode](/api/frontend/responsive-mode).

### Which layers are on top?

```javascript
const { contexts } = window.__devtool.findStackingContexts()
contexts
  .filter(c => c.zIndex !== 'auto')
  .sort((a, b) => Number(b.zIndex) - Number(a.zIndex))
  .forEach(c => console.log(`${c.selector} z=${c.zIndex} (${c.reason.join(', ')})`))
```

### Slide-out panels

```javascript
const { offscreen } = window.__devtool.findOffscreen()
console.log('Left:', offscreen.filter(e => e.direction.includes('left')).map(e => e.selector))
console.log('Right:', offscreen.filter(e => e.direction.includes('right')).map(e => e.selector))
```

## Performance Notes

- Every function scans the page fresh on each call (nothing is cached), bounded by a 4000-element budget.
- When the budget or a result cap is reached, `capped` is `true`; results are never silently truncated.
- agnt's own UI is excluded: all reads go through `window.__devtool_page`.

## See Also

- [CSS Layout Debugging guide](/guides/css-layout-debugging-ai) - the find, fix, re-check loop with these checks
- [Composite Functions](/api/frontend/composite) - diagnoseLayout combines these
- [Visual Overlays](/api/frontend/visual-overlays) - Highlight found issues
- [Element Inspection](/api/frontend/element-inspection) - `getStacking`, `getContainer`, `getOverflow` for one element
