---
sidebar_position: 12
---

# snapshot

Capture and compare visual snapshots for regression testing. Take a baseline set of screenshots, make changes, then compare — `snapshot` computes per-page pixel diffs and flags regressions against a threshold.

## Synopsis

```json
snapshot {action: "screenshot", proxy_id: "dev"}
snapshot {action: "baseline", name: "before-refactor", pages: [...]}
snapshot {action: "compare", baseline: "before-refactor", pages: [...]}
snapshot {action: "list"}
```

## Actions

| Action | Description |
|--------|-------------|
| `screenshot` | Capture the current page of a running proxy (writes a PNG, returns the path) |
| `baseline` | Create a named baseline from a set of screenshots |
| `compare` | Compare current screenshots against a baseline and report diffs |
| `list` | List all available baselines |
| `get` | Get details of a specific baseline |
| `delete` | Delete a baseline |

## Parameters

| Parameter | Type | Used by | Description |
|-----------|------|---------|-------------|
| `action` | string | all | One of the actions above |
| `name` | string | baseline / compare / delete / get; optional for screenshot | Baseline or screenshot name |
| `baseline` | string | compare | Baseline name to compare against |
| `pages` | array | baseline / compare | Pages: `[{url, viewport, screenshot_path \| screenshot_data}]`. `screenshot_path` takes the path the `screenshot` action returned; `screenshot_data` takes a base64 PNG |
| `diff_threshold` | float | compare | Diff sensitivity 0.0–1.0 (default 0.01) |
| `proxy_id` | string | screenshot | Proxy whose current page to capture (preferred) |
| `id` | string | screenshot | Alias for `proxy_id` |
| `selector` | string | screenshot | CSS selector to capture (default: full viewport) |
| `full_page` | bool | screenshot | Capture the full scrollable page (default: viewport only) |
| `target` | string | screenshot | `inner` (default) captures the active page content frame; `outer` the chrome shell |
| `frame_id` | string | screenshot | Capture a specific content frame (default: the active one) |

## Capturing a Screenshot

```json
snapshot {action: "screenshot", proxy_id: "dev"}
snapshot {action: "screenshot", proxy_id: "dev", name: "homepage", full_page: true}
snapshot {action: "screenshot", proxy_id: "dev", selector: ".header"}
```

The `screenshot` action requires daemon mode (it routes through the daemon's proxy session). It writes a PNG and returns its path.

## Baseline / Compare Workflow

```json
// 1. Capture the page, then store it as a baseline
snapshot {action: "screenshot", proxy_id: "dev", name: "home"}   // → PNG path
snapshot {action: "baseline", name: "before-refactor",
  pages: [{url: "/", viewport: {width: 1920, height: 1080}, screenshot_path: "<path>"}]}

// 2. After changes, capture again and compare
snapshot {action: "compare", baseline: "before-refactor",
  pages: [{url: "/", viewport: {width: 1920, height: 1080}, screenshot_path: "<new path>"}]}
```

Comparison reports per-page `diff_percentage`, a saved diff-image path, and a summary:

```json
{
  "baseline_name": "before-refactor",
  "pages": [
    {"url": "/", "diff_percentage": 2.5, "has_changes": true, "diff_image_path": "...", "description": "Moderate changes (2.50%)"}
  ],
  "summary": {"total_pages": 1, "pages_changed": 1, "average_diff": 2.5, "has_regressions": true}
}
```

A page counts as changed when its diff exceeds `diff_threshold`.

## See Also

- [responsive_audit](/api/responsive_audit) — viewport-size regression checks
- [Design Mode](/api/frontend/design-mode) — the fit guard and ship verification catch a redesign that outgrows its slot before a baseline is needed ([Say it. See it. Ship it.](/demos/design-steer))
- [Visual Regression Testing with AI](/guides/visual-regression-testing-ai) — workflow guide
- [proxy](/api/proxy) — proxy lifecycle the screenshot action drives
