---
title: "How to Debug Responsive Design with AI Coding Assistants"
description: "A 375px page that is really 1140px wide. agnt's responsive mode measures the live page at every width, names each cause with the pixels it costs, and re-checks after your AI's fix."
keywords: [responsive design testing, mobile layout debugging, viewport testing, AI coding agent, MCP server, touch targets]
sidebar_label: "Responsive Design Testing"
---

import ModeVideo from '@site/src/components/ModeVideo';
import DemoVideo from '@site/src/components/DemoVideo';

# How to Debug Responsive Design with AI Coding Assistants

Your AI coding assistant builds a game lobby on a wide desktop screen and says it is responsive. At 1440px it fits. On a 375px phone the page is really 1140px wide: 765px of sideways scroll, because a party rail never wraps, the game grid has fixed 260px columns, and the leaderboard table has `min-width: 720px`. You would never see it at your desk, and "it's responsive" is easy to say and hard to check.

Dragging the browser window and squinting catches the obvious breaks. It misses the width just past a breakpoint, the text silently clipped by `overflow: hidden`, and the 24px icon button that a thumb keeps missing. And when you do see the break, your AI only gets your description of it.

<DemoVideo src="/video/drag-resize.webm" poster="/img/drag-resize-poster.webp" label="The edge handle pulled from 1440px to 375px: the hatched spill grows past the device edge, a cause's fix is previewed, Send to AI hands the report over, and Recheck retracts the spill to zero." />

*Full story: [Drag until it breaks](/demos/drag-resize).*

## The loop with agnt

1. **Check.** In agnt's [responsive mode](/api/frontend/responsive-mode), pull the edge of the live page down to phone width. agnt measures the page on every frame and draws what no longer fits as a hatched spill past the device edge. When you let go it names the root causes, numbered, with the pixels each one costs and the fix for each. *Preview fix* applies one cause's fix to the live page so you can watch the spill shrink by exactly its share; nothing in the DOM changes.
2. **Evidence.** *Send to AI* hands over the width, the page width and every cause. Your AI reads it with `proxylog {types: ["responsive_request"]}`: selectors and measurements, not a screenshot.
3. **Fix.** It edits the stylesheet: `min-width: 0` on the main column, an auto-fill grid, no table minimum, breakpoints where the page needs them.
4. **Verify.** *Recheck 375px* measures again at the width that was sent. The headline reads *Fixed · 375px viewport · sideways scroll 765 → 0px*. Then *Check all widths* measures every preset and both sides of every breakpoint the page declares.

[Every width, measured live](/demos/resize-components) follows the same lobby from 5 of 6 widths breaking to all ten fitting, one component at a time. [From admin template to command centre](/demos/hero-pulse-ops) runs the loop at 390px on an ops console.

Your AI can run the same checks without the workbench: the `__devtool` diagnostics below report the current viewport, and [`responsive_audit`](/api/responsive_audit) sweeps several viewports in one call.

- **`checkResponsiveRisk()`** -- fixed widths, oversized minimums, small touch targets, wide tables and other hazards, with the breakpoints each one affects
- **`checkTextFragility()`** -- text that is clipped, overflowing or truncated, and the widths where it will be
- **`findOverflows()`** -- boxes overflowing their containers right now

```json
proxy {action: "exec", id: "app", code: "window.__devtool.checkResponsiveRisk()"}
```

## Detecting Fixed-Width Elements

Fixed pixel widths are the most common source of responsive layout failures. A `width: 400px` sidebar looks fine on desktop but causes horizontal scroll on any screen narrower than 400px. `checkResponsiveRisk()` finds every one of them:

```json
proxy {action: "exec", id: "app", code: "window.__devtool.checkResponsiveRisk()"}
```

The response identifies each problematic element, the specific issue, and which breakpoints it affects:

```javascript
{
  issues: [
    {
      selector: ".dashboard-sidebar",
      tagName: "aside",
      issues: [
        {
          type: "fixed-width",
          severity: "warning",
          message: "Fixed width (280px) may cause horizontal scroll on mobile",
          details: {
            width: "280px",
            breakpointsAffected: [320, 375]
          }
        }
      ]
    },
    {
      selector: ".data-table",
      tagName: "table",
      issues: [
        {
          type: "wide-table",
          severity: "error",
          message: "Table wider than viewport",
          details: { width: "920px" }
        },
        {
          type: "table-not-scrollable",
          severity: "warning",
          message: "Wide table without horizontal scroll wrapper"
        }
      ]
    }
  ],
  summary: { total: 5, errors: 1, warnings: 4, elementsAnalyzed: 312 },
  currentViewport: { width: 1440, height: 900 },
  breakpointsTested: [320, 375, 414, 768, 1024, 1280, 1440, 1920]
}
```

The AI now knows `.dashboard-sidebar` will break on phones and `.data-table` is already wider than some viewports. It can suggest converting the sidebar to a percentage width or adding a scroll wrapper around the table -- with the exact selectors to target.

## Text Fragility

Text overflow is harder to catch visually than layout overflow because it is often invisible. An `overflow: hidden` container silently swallows content without any visual indicator. `checkTextFragility()` catches three categories of text problems:

- **Clipped** -- text cut off by `overflow: hidden` without ellipsis (silent content loss)
- **Overflow** -- text spilling outside its container (visible but broken)
- **Truncation** -- text shortened with ellipsis (intentional but may hide important information)

```json
proxy {action: "exec", id: "app", code: "window.__devtool.checkTextFragility()"}
```

```javascript
{
  issues: [
    {
      selector: ".product-title",
      text: "Professional Wireless Noise-Cancelling Headph...",
      longestWord: { word: "Noise-Cancelling", length: 16, minWidthPx: 148 },
      issues: [
        {
          type: "clipped",
          severity: "error",
          message: "Text clipped by overflow:hidden without ellipsis - content is silently lost",
          details: {
            scrollWidth: 320,
            clientWidth: 200,
            hiddenContent: "120px",
            suggestion: "Add text-overflow: ellipsis, or allow text to wrap, or increase container width"
          }
        }
      ],
      problematicBreakpoints: [
        { breakpoint: 320, estimatedWidth: 100, requiredWidth: 148, deficit: 48 },
        { breakpoint: 375, estimatedWidth: 120, requiredWidth: 148, deficit: 28 }
      ]
    }
  ],
  summary: { total: 3, errors: 2, warnings: 1, elementsAnalyzed: 189 }
}
```

The `problematicBreakpoints` field tells the AI exactly which screen widths will cause the problem. The `longestWord` analysis predicts overflow from individual words that are too wide for their containers -- something you would never catch by visual inspection alone.

## Touch Target Analysis

Apple's Human Interface Guidelines recommend a minimum 44x44px touch target. Google's Material Design specifies 48x48px. `checkResponsiveRisk()` flags every interactive element that falls below the 44px threshold:

```javascript
{
  selector: "button.icon-close",
  tagName: "button",
  issues: [
    {
      type: "small-touch-target",
      severity: "warning",
      message: "Touch target smaller than 44x44px minimum",
      details: {
        width: "24px",
        height: "24px",
        recommended: "44x44px minimum"
      }
    }
  ]
}
```

A common fix is adding padding without changing the visual size: `padding: 10px` on a 24px icon button brings the tap area to 44px while keeping the icon the same size. The AI can apply this fix directly because it has the exact selector and dimensions, then run `checkResponsiveRisk()` again to confirm the element no longer appears in the results.

## Finding Active Overflow Issues

While `checkResponsiveRisk()` predicts future problems, `findOverflows()` reports elements that are overflowing right now at the current viewport size:

```json
proxy {action: "exec", id: "app", code: "window.__devtool.findOverflows()"}
```

```javascript
{
  overflows: [
    {
      selector: ".nav-breadcrumb",
      type: "scrollable",      // or "hidden" when overflow is clipped
      scrollWidth: 580, scrollHeight: 24,
      clientWidth: 320, clientHeight: 24
    }
  ],
  count: 1, total: 1, scanned: 412, capped: false
}
```

This is useful for confirming that a fix actually resolved the overflow, or for quickly identifying what is causing the horizontal scrollbar a user reported.

## Sweeping Every Viewport at Once

The functions above run against the current viewport. To check the whole breakpoint range in one call, use the [`responsive_audit`](/api/responsive_audit) tool — it loads the page in hidden iframes at each target size and reports every layout, overflow, and accessibility issue per viewport, plus which issues are mobile-only vs cross-viewport:

```json
responsive_audit {proxy_id: "app"}
responsive_audit {proxy_id: "app", checks: ["layout", "overflow"]}
responsive_audit {proxy_id: "app", viewports: [{name: "xs", width: 320, height: 568}]}
```

Each finding line is followed by a stable `id:` and a `next:` line naming the `__devtool` helper to drill in with. See the [responsive_audit reference](/api/responsive_audit) for the output format.

## Dialing Into a Break Interactively

When you want to *find* the exact width where a layout breaks — not just confirm a known break — open [Responsive Mode](/api/frontend/responsive-mode), the interactive workbench. It hosts a live iframe of the page at a width you control with a slider, numeric input, preset chips, or an edge drag handle. As you change width, the same detectors run against the framed page and overlay severity-colored boxes on the elements that break at that width.

<ModeVideo src="/img/responsive-mode.webm" poster="/img/responsive-mode-poster.webp" label="Responsive mode driving a live iframe to 414px, with layout-shift findings overlaid as severity-colored boxes that update as the width changes." />

You dial into the break and click **Send to AI**, which emits a `responsive_request` with the width, the headline, the reconciled causes and any fix you previewed. Your AI reads it, fixes the CSS, then drives the width itself to verify:

```json
proxylog {proxy_id: "app", types: ["responsive_request"]}
proxy {action: "exec", id: "app", code: "window.__devtool.responsive.setWidth(375)"}
proxy {action: "exec", id: "app", code: "window.__devtool.responsive.getState()"}
```

`getState()` returns the width, the live and settled measurements and the remaining causes. **Check all widths** sweeps every preset and both sides of every breakpoint for regressions.

## Testing with Real Devices

Simulated widths do not catch everything. Real phones have their own font rendering, zoom and touch behavior. Two ways to put the proxied dev server on a phone:

```json
// Tailnet-private: reachable only from devices on your tailnet
tunnel {action: "start", id: "phone", provider: "tailscale", local_port: 45849, proxy_id: "app"}

// Public HTTPS URL, unauthenticated: anyone with the link can open it
tunnel {action: "start", id: "phone", provider: "cloudflare", local_port: 45849, proxy_id: "app"}
```

`local_port` is the proxy's port from its `listen_addr`; the proxy itself stays on loopback. For LAN testing without a tunnel, start the proxy with `bind_address: "0.0.0.0"` and `allow_external: true`.

Who your AI can trust matters here. A phone on your tailnet is an identified peer, so its page telemetry is trusted like your own browser. A phone reaching the proxy through a public tunnel is an unauthenticated visitor: its page telemetry is recorded but labelled `untrusted` and never pushed to your AI as it arrives; an error from it reaches your AI only as a separate `browser_js_untrusted` incident whose text is labelled untrusted, to be treated as data; and `proxy exec` does not run on that connection. Use the tailnet when you want your AI to drive and measure the page on the phone.

## Real-World Example: Dashboard Sidebar on Tablets

A React dashboard works fine on desktop (1440px) and phones (375px, where the sidebar collapses into a hamburger menu). But on an iPad in portrait mode (768px), the sidebar and main content area together exceed the viewport width, creating a horizontal scrollbar.

The AI runs the diagnostic:

```json
proxy {action: "exec", id: "app", code: "window.__devtool.checkResponsiveRisk()"}
```

The result pinpoints the issue:

```javascript
{
  selector: ".dashboard-layout",
  issues: [
    {
      type: "fixed-width",
      severity: "warning",
      message: "Fixed width (280px) may cause horizontal scroll on mobile",
      details: { width: "280px", breakpointsAffected: [320, 375, 414, 768] }
    }
  ]
}
```

The sidebar has `width: 280px`. The main content has `min-width: 600px`. Together, 280 + 600 = 880px, which exceeds the 768px iPad viewport. The media query that collapses the sidebar triggers at `max-width: 640px`, missing the 768px tablet breakpoint entirely.

The AI adjusts the media query breakpoint to `max-width: 900px` and changes the sidebar width to `width: min(280px, 30vw)`. Running `checkResponsiveRisk()` again confirms the fixed-width warning is gone, and responsive mode at 768px shows the page fits.

The entire diagnosis and fix took seconds. Finding this manually would have required noticing the scrollbar on an actual iPad -- or methodically dragging the browser window pixel by pixel through the 640-768px range.

## See Also

- [Mobile Device Testing](/use-cases/mobile-testing) -- tunnel setup, BrowserStack integration, and real device workflows
- [Layout Robustness API](/api/frontend/layout-robustness) -- full reference for `checkResponsiveRisk()`, `checkTextFragility()`, and `auditPerformance()`
- [Layout Diagnostics API](/api/frontend/layout-diagnostics) -- reference for `findOverflows()`, `findOffscreen()`, and `findStackingContexts()`
- [Responsive Mode API](/api/frontend/responsive-mode) -- the workbench, its causes, actions and `responsive_request`
- Demos: [Drag until it breaks](/demos/drag-resize), [Every width, measured live](/demos/resize-components)
