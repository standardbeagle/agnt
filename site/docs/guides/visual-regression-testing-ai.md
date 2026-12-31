---
title: "Visual Regression Testing with AI Coding Assistants"
description: "Catch visual regressions before they ship. Screenshot comparison, baseline management, and AI-assisted diff analysis for frontend development."
keywords: [visual regression testing, screenshot comparison, UI testing, AI coding agent, MCP server, baseline management]
sidebar_label: "Visual Regression Testing"
---

# Visual Regression Testing with AI Coding Assistants

Your AI coding assistant restyles a section. The tests pass and the linter is happy. But the new section is 125px taller than the one it replaced, so everything below it moves down. Or the redesign is a purple gradient in Poppins on a page built from graphite and brass. Or the shipped markup drifts from the preview you approved. None of these are visible to a check that does not look at the rendered page.

CSS changes cascade. A `font-size` bump in a base class reaches every heading; a padding change on a shared button class overflows a fixed-height nav bar on one page. By the time a designer notices, the commit is weeks back. Cloud services (Chromatic, Percy) catch it in CI, minutes later; local diff tools need config and upkeep. Either way, a red overlay says pixels changed, not why or whether it matters.

{/* Film, ready to show once it is published (see demos/visual-regression.md). Import DemoVideo from '@site/src/components/DemoVideo' above, then:
<DemoVideo src="/video/visual-regression.webm" poster="/img/visual-regression-poster.webp" captions="/video/visual-regression.vtt" label="Claude takes a baseline of four pages, makes the times on the home page bigger, and compares: the ticket page changed too, and its seat number is gone. After the fix only the home page is different." />
*[See what else moved](/demos/visual-regression): one style changed, and agnt finds the other page that moved.*
*/}

## The loop with agnt

agnt checks the rendered page at three points: while a change is proposed, when it ships, and against a stored baseline.

1. **Check.** In agnt's [design mode](/api/frontend/design-mode), every option your AI proposes lands in the live slot and is measured there. The fit guard flags an option that overflows its slot, squeezes a column or changes height by more than 25% (`Height changes 373 → 498px`) before anyone ships it. The scheme guard refuses an option that uses colours or fonts the page never uses and lists each clash with the page value to use instead.
2. **Evidence.** Your AI gets the measurements and the refusal list, not a screenshot to interpret.
3. **Fix.** It proposes again from the page's own classes and tokens.
4. **Verify.** After **Ship this**, your AI writes the source and reloads. Design mode compares the reloaded element with the preview and reports **Matches preview**.

[Say it. See it. Ship it.](/demos/design-steer) shows the fit guard flagging two options taller than their slot, and [It refused the purple](/demos/design-defaults) shows the scheme guard refusing an off-palette option. [Score: zero](/demos/design-audit) adds the design audit and the layout-shift measurement on reload.

For changes made outside design mode, the `snapshot` tool keeps baselines and diffs them pixel by pixel, as below.

## Taking Baselines

A baseline is a named set of screenshots captured at a known-good state. Before starting any visual change, have your AI capture one.

First, the proxy must be running so screenshots can be captured from the browser:

```json
proxy {action: "start", id: "app", target_url: "http://localhost:3000"}
```

Then capture the baseline. `snapshot {action: "screenshot"}` writes a PNG of the proxy's current page. Read its `file_path` from `proxylog`, and give it to `baseline` as `screenshot_path`:

```json
snapshot {action: "screenshot", proxy_id: "app", name: "homepage"}
proxylog {proxy_id: "app", types: ["screenshot"], limit: 1}
// → file_path of the PNG

snapshot {
  action: "baseline",
  name: "before-button-restyle",
  pages: [
    {url: "/", viewport: {width: 1920, height: 1080}, screenshot_path: "<file_path>"},
    {url: "/dashboard", viewport: {width: 1920, height: 1080}, screenshot_path: "<path>"}
  ]
}
```

Base64 PNG data in `screenshot_data` works too.

The baseline is stored locally in your project directory, tagged with the current git commit and branch. Name baselines descriptively -- `before-button-restyle`, `pre-typography-refactor`, `header-layout-v2` -- so you can find them later.

You can capture multiple viewports for the same page to cover responsive breakpoints:

```json
snapshot {
  action: "baseline",
  name: "responsive-checkout",
  pages: [
    {url: "/checkout", viewport: {width: 1920, height: 1080}, screenshot_path: "<path>"},
    {url: "/checkout", viewport: {width: 768, height: 1024}, screenshot_path: "<path>"},
    {url: "/checkout", viewport: {width: 375, height: 812}, screenshot_path: "<path>"}
  ]
}
```

List existing baselines at any time:

```json
snapshot {action: "list"}
```

## Comparing After Changes

Once you have made your CSS or layout changes, capture new screenshots and compare them against the baseline:

```json
snapshot {
  action: "compare",
  baseline: "before-button-restyle",
  pages: [
    {url: "/", viewport: {width: 1920, height: 1080}, screenshot_path: "<path>"},
    {url: "/dashboard", viewport: {width: 1920, height: 1080}, screenshot_path: "<path>"}
  ]
}
```

The tool compares each page pixel by pixel and reports a per-page `diff_percentage`, a saved diff image and a summary:

```json
{
  "baseline_name": "before-button-restyle",
  "pages": [
    {"url": "/", "diff_percentage": 2.1, "has_changes": true, "diff_image_path": "...", "description": "Moderate changes (2.10%)"},
    {"url": "/dashboard", "diff_percentage": 7.2, "has_changes": true, "diff_image_path": "...", "description": "..."}
  ],
  "summary": {"total_pages": 2, "pages_changed": 2, "average_diff": 4.65, "has_regressions": true}
}
```

The diff threshold defaults to 1% -- changes below that are treated as noise (anti-aliasing differences, sub-pixel rendering). Adjust it for stricter or looser matching:

```json
snapshot {
  action: "compare",
  baseline: "before-button-restyle",
  diff_threshold: 0.005,
  pages: [...]
}
```

## AI-Assisted Diff Analysis

The comparison report tells you that something changed. The AI tells you what changed and whether it matters.

When the snapshot tool returns a regression report, your AI can open all three images: the baseline screenshot, the current screenshot, and the generated diff image (changed pixels highlighted in red). Because the AI is multimodal, it can visually inspect all three and provide analysis that no pixel-diffing algorithm can:

- "The button padding increased by approximately 8px, which pushed the search bar down. The search bar now overlaps the first row of results on the dashboard page."
- "The color change in the navigation is intentional -- it matches the new primary color you just defined in `theme.ts`. No regression here."
- "The header height increased because the logo image is now rendered at its intrinsic size instead of being constrained. Adding `max-height: 40px` to `.header-logo` would fix this."

This is the advantage over traditional screenshot diffing. A red overlay shows where pixels changed. The AI tells you why, whether it was intended, and what to do about it.

## Workflow Integration

The most effective pattern is to make snapshot comparison a habit around every visual change.

**Before/after for every CSS change:**

```
You: "Change the primary button style to use rounded corners and the new brand color."

AI: I will capture a baseline first, then make the changes.
    [takes baseline "pre-button-update"]
    [modifies button styles]
    [captures new screenshots]
    [compares against baseline]

    The button changes look correct. However, I found an unintended side effect:
    the .btn-primary class is also used on the "Save" button in the settings
    modal, and the increased border-radius makes it overflow its container
    on mobile viewports. I will fix the modal container padding.
```

**Page-level vs. component-level snapshots.** Full-page screenshots catch layout shifts between components. But if you are editing a single component, you can capture just that element with `snapshot {action: "screenshot", proxy_id: "app", selector: "#my-component"}` to get a tighter comparison without noise from unrelated page sections.

**Managing baselines.** Delete baselines you no longer need to keep the snapshot directory clean:

```json
snapshot {action: "delete", name: "before-button-restyle"}
```

## Real-World Example

You are restyling the primary action buttons across your application. The change is straightforward: increase `padding` from `8px 16px` to `12px 24px` and switch from `border-radius: 4px` to `border-radius: 8px`.

The AI captures baselines for the homepage, dashboard, and settings pages. It makes the CSS changes, captures new screenshots, and runs the comparison. The report shows changes on all three pages, as expected -- the buttons are larger. But the dashboard page shows a 7.2% diff, higher than the other two pages at around 2%.

The AI examines the dashboard diff image and identifies the problem: the primary action button in the top navigation bar grew larger due to the padding increase. Because the nav bar has a fixed height of `48px`, the button now overflows vertically, pushing the nav bar taller by 8 pixels. This shifts the entire page content down, which is why the diff percentage is so high -- every pixel below the nav bar has moved.

The fix is a scoped override: `.nav-bar .btn-primary { padding: 8px 16px; }` to keep the nav button at its original size. The AI applies the fix, re-runs the comparison, and the dashboard diff drops to 0.3% -- just the border-radius change on other buttons, which is intentional.

Without the snapshot comparison, this nav bar overflow would have shipped. The unit tests do not check layout. The button component tests pass because the component renders correctly in isolation -- the problem is only visible in the context of the fixed-height nav bar.

## See Also

- [snapshot API Reference](/api/snapshot) -- screenshot, baseline and compare
- [Design Mode API](/api/frontend/design-mode) -- the fit guard, the scheme guard and ship verification
- Demos: [Say it. See it. Ship it.](/demos/design-steer), [It refused the purple](/demos/design-defaults), [Score: zero](/demos/design-audit)
- [Debug Browser Errors with AI](/guides/debug-browser-errors-ai) -- catch runtime errors alongside visual regressions
