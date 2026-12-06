---
title: "Debugging CSS Layout Issues with AI Coding Assistants"
description: "Find the drawer trapped by a transform, the invisible layer eating clicks, and the grid that spills under its neighbour. agnt's layout diagnostics name the cause and the fix on the live page, then re-check it."
keywords: [CSS layout debugging, z-index debugging, overflow detection, stacking context, AI coding agent, click interception, content spill]
sidebar_label: "CSS Layout Debugging"
---

import ModeVideo from '@site/src/components/ModeVideo';

# Debugging CSS Layout Issues with AI Coding Assistants

Your AI coding assistant builds an ops console. It looks done. Then you click **Incidents** and the drawer opens in the middle of the page, under the charts. The map pins ignore every click. At one width the stat tiles run under the event feed.

None of this shows up in the source. The drawer is `position: fixed`, which reads as correct. It is wrong because an ancestor three levels up has a `transform`, and that turns the ancestor into the drawer's containing block. The pins are covered by a transparent edge-fade layer that no screenshot shows. The tiles spill because a grid track has a fixed minimum. In each case the symptom and the cause sit in different parts of the page.

Without a browser, your AI can only guess. The usual guesses (`z-index: 999`, a rewritten click handler, `pointer-events: auto !important`) each come back "Fixed", and none of them work. The [Three blind guesses vs one measured fix](/demos/vhs-spiral) demo records exactly that.

<ModeVideo src="/img/layout-diagnostics.webm" poster="/img/layout-diagnostics-poster.webp" label="diagnoseLayoutIssues running on a live page — a toast reports a containing-block trap, an ineffective z-index, and a clipped dropdown, then each symptom element is outlined in red with its offending ancestor outlined in dashed amber." />

## The loop with agnt

1. **Check.** Your AI runs agnt's layout diagnostics on the live page through the proxy:

   ```json
   proxy {action: "exec", id: "app", code: "window.__devtool.diagnoseLayoutIssues()"}
   ```

2. **Evidence.** It gets back findings, not pixels. Each one names the element, the ancestor that causes the problem, the CSS property responsible, the fix, and the common wrong fix to avoid:

   ```javascript
   {
     findings: [{
       check: "containing-block-trap",
       severity: "high",
       selector: "#incidents-drawer",
       cause: "main.workspace",
       cause_property: "transform",
       detail: "...",
       fix: "...",
       avoid: "..."
     }],
     count: 1, scanned: 812, capped: false,
     by_check: {"containing-block-trap": 1, ...}, ignored: 0
   }
   ```

3. **Fix.** Your AI edits the source from that evidence: move the drawer to `<body>` or drop the transform, give the overlay `pointer-events: none`, let grid tracks shrink with `minmax(0, 1fr)`.

4. **Verify.** It reloads through the proxy and runs the same call. The fix holds when the findings reach zero and the click lands.

In [From admin template to command centre](/demos/hero-pulse-ops), one `diagnoseLayoutIssues()` call returns the trapped drawer, the covered map pins, the spilling stat tiles and an ineffective `z-index`. After the edits, the same call returns zero findings.

## The five checks

`diagnoseLayoutIssues()` is one bounded pass over the page (4000-element budget, at most 15 findings per check, with a `capped` flag so nothing is dropped silently):

| Check | What it catches | Typical cause |
|---|---|---|
| `containing-block-trap` | A `fixed` or `absolute` element positioned against the wrong box | An ancestor `transform`, `filter`, `perspective`, `will-change` or `contain` |
| `ineffective-zindex` | `z-index` that the browser ignores | `z-index` on a `position: static` element that is not a flex or grid item |
| `click-interception` | A visible control whose centre point hits a different element | A transparent overlay, sheen or fade layer on top |
| `clipped-descendant` | Content cut off | The nearest ancestor with `overflow: hidden` or `clip` |
| `content-spill` | A box whose content is wider than the box, spilling sideways over a neighbour | Grid tracks with a fixed minimum, a fixed-width child, flex items at `min-width: auto` |

Deliberate overlap or clipping (a marquee, a decorative glare) can be marked with `data-agnt-ignore`. The result's `ignored` count shows how many findings the marker suppressed. Full reference: [Layout Diagnostics API](/api/frontend/layout-diagnostics).

## Going deeper on one element

When a finding needs more context, the per-element primitives answer narrower questions:

```json
// Full layout picture in one call
proxy {action: "exec", id: "app", code: "window.__devtool.inspect('.modal')"}

// Which stacking context the element is in, and what created it
proxy {action: "exec", id: "app", code: "window.__devtool.getStacking('.modal')"}

// Which box a fixed/absolute element is really positioned against
proxy {action: "exec", id: "app", code: "window.__devtool.getContainer('.drawer')"}

```

Two MCP tools wrap the same evidence in one call:

```json
// Dead-click triage: the last click, what sits on top of it, the stacking root,
// any containing-block trap, and browser errors since the click
diagnose {action: "click", proxy_id: "app"}

// Layout triage, optionally narrowed to a subtree or at a given viewport
diagnose {action: "layout", proxy_id: "app", viewport: {width: 375, height: 667}}
```

`getStacking()` returns `createsContext`, the element's own `selfTriggers`, the `stackingRoot` it belongs to, the `rootTrigger` that created that root, and the full `chain`. That answers the question behind most z-index bugs: a modal with `z-index: 9999` inside a transformed sidebar is ranked only within the sidebar's context, so raising the number never helps.

For whole-page inventories, `findOverflows()`, `findStackingContexts()` and `findOffscreen()` list every overflowing box, every stacking context with its triggers, and every element outside the viewport.

## Common cases

### A modal behind a sidebar

A modal with `z-index: 9999` renders behind a sidebar with `z-index: 1`. `getStacking('.modal-overlay')` shows its `stackingRoot` is `.sidebar`, created by `transform: translateZ(0)`. The fix is to render the modal outside the sidebar or drop the transform, not to raise the number.

### A button that ignores clicks

`diagnoseLayoutIssues()` reports `click-interception` on `#join` with `.glare` as the cause: a see-through sheen across the card. The fix is `.glare { pointer-events: none }`. The same check then reports nothing in the way. Seen in [vhs-spiral](/demos/vhs-spiral).

### Tiles running under the next column

At a narrower desktop width, `content-spill` reports the stat tiles: their grid lays out more content than the column is wide, and the spill lands on the event feed. The finding's `avoid` warns against `overflow: hidden` on the box, which only hides the content. The fix is to let the tracks shrink (`minmax(0, 1fr)`) and make the charts fluid. Seen in [hero-pulse-ops](/demos/hero-pulse-ops).

### A horizontal scrollbar at phone width

That is a responsive problem rather than a single bad box. agnt's responsive mode measures the page width at the target viewport and names every cause with the pixels it costs. See [Responsive Design Testing](/guides/responsive-design-testing-ai).

## See Also

- [Layout Diagnostics API](/api/frontend/layout-diagnostics) -- `diagnoseLayoutIssues`, `findOverflows`, `findStackingContexts`, `findOffscreen`
- [Element Inspection API](/api/frontend/element-inspection) -- `getPosition`, `getComputed`, `getStacking`, `getOverflow`
- Demos: [From admin template to command centre](/demos/hero-pulse-ops), [Three blind guesses vs one measured fix](/demos/vhs-spiral), [From bug report to e2e coverage](/demos/debug-to-e2e)
