---
title: "Frontend Performance Monitoring with AI Coding Assistants"
description: "Monitor Core Web Vitals, load times, and resource performance with AI. Automatic performance capture and AI-assisted optimization suggestions."
keywords: [frontend performance monitoring, Core Web Vitals, page speed, AI coding agent, MCP server, performance optimization]
sidebar_label: "Performance Monitoring"
---

import ModeVideo from '@site/src/components/ModeVideo';

import DemoVideo from '@site/src/components/DemoVideo';

# Frontend Performance Monitoring with AI Coding Assistants

Your AI coding assistant builds a launch page. It loads fine on your machine, except that it jumps: a banner is injected 600ms after load and the hero image arrives late with no size, so everything below them moves. The shift is too quick to see by eye, but long enough that a visitor reaching for a button clicks the wrong thing. On a fast dev machine with warm caches, the 2.8-second API call and the 480KB PNG go unnoticed too.

"It feels slow" is where most performance work stalls. Paint timings live in the Performance API, the waterfall in the Network tab, server response times in a terminal. Lighthouse gives a score for one run and cannot tell you which edit moved it.

<DemoVideo src="/video/design-audit.webm" poster="/img/design-audit-poster.webp" label="auditDesign fails a purple launch page that jumps while it loads; three source passes reach an A and the layout shift drops to zero." />

*Full story: [Score: zero](/demos/design-audit).*

## The loop with agnt

1. **Check.** Your AI runs `auditPerformance()` on the live page through agnt's proxy. Layout shift, LCP and INP come from an observer that records from page start, so a shift during load counts even when the audit runs later.
2. **Evidence.** It gets a graded report: Core Web Vitals with ratings, render-blocking scripts, unoptimized images with their size and dimensions, the slowest resources. The proxy log adds the server time of every request.
3. **Fix.** It edits the source: `width` and `height` on the images, the banner in the markup instead of injected, `defer` on a blocking script.
4. **Verify.** It reloads through the proxy and runs the same audit. In the demo the layout shift measures zero.

```json
proxy {action: "exec", id: "app", code: "window.__devtool.auditPerformance()"}
```

<ModeVideo src="/img/quality-audit.webm" poster="/img/quality-audit-poster.webp" label="Running a Full Page Audit from the floating indicator — the Audit menu opens over the panel, the audit runs, and the graded result attaches to the message composer ready to send to the agent." />

## The Traditional Approach

The standard toolkit for frontend performance work has three main components:

**Lighthouse** gives a point-in-time score. Run it, get a number, see some suggestions. But it does not track changes between edits. You optimize an image, re-run Lighthouse, and the score goes up by 2 points -- was that the image, or did the test server happen to respond faster this time? Lighthouse cannot tell you.

**The Performance tab in DevTools** captures detailed traces with flame charts, frame rendering timelines, and layout shift markers. It is powerful but overwhelming. Most developers open it, stare at the waterfall for thirty seconds, close it, and go back to guessing.

**Manual network waterfall inspection** catches obvious problems -- a 5MB image, a 4-second API call -- but misses patterns. You might spot that `/api/products` is slow, but not that it is called three times on the same page by three different components.

None of these approaches feed data directly to an AI that can analyze patterns, correlate events, and suggest code changes.

## The agnt Approach

agnt captures performance metrics automatically through its reverse proxy. The injected JavaScript uses the browser's Performance API to collect paint timings, navigation events, and resource loading data, then sends it all to the proxy over a WebSocket connection. Your AI queries this data using MCP tools and identifies bottlenecks from actual measurements.

```json
// Start your dev server and proxy
run {script_name: "dev"}
proxy {action: "start", id: "app", target_url: "http://localhost:3000"}
```

Open the proxy URL in your browser. From this point, every page load captures navigation timing, paint metrics, and resource entries automatically. No browser extensions, no code instrumentation, no configuration.

## What Gets Captured

When a page loads through the agnt proxy, the injected JavaScript collects three categories of performance data and sends them as `performance` log entries.

**Paint metrics** -- First Paint (FP) and First Contentful Paint (FCP) timestamps from `performance.getEntriesByType('paint')`. These tell your AI exactly when the user first saw pixels and when meaningful content appeared.

**Navigation timing** -- `DOMContentLoaded` and `load` event timestamps from the Navigation Timing API. These mark when the DOM was parsed and when all resources (images, stylesheets, scripts) finished loading.

**Resource entries** -- Every resource loaded by the page: scripts, stylesheets, images, fonts, fetch calls. Each entry includes the resource name, transfer size, and load duration. This is the data that reveals which specific resources are dragging down page load.

Additionally, every HTTP request flowing through the proxy gets logged with a `duration_ms` field, giving your AI server-side response time for every API call without any backend instrumentation.

## Querying Performance Data

The `proxylog` tool with a `performance` type filter returns captured metrics.

```json
// Get all performance entries
proxylog {proxy_id: "app", types: ["performance"]}
```

```json
// Response
{
  "entries": [
    {
      "type": "performance",
      "timestamp": "2026-02-18T14:22:05Z",
      "url": "http://localhost:34521/dashboard",
      "navigation": {
        "dom_content_loaded": 820,
        "load_event": 2450
      },
      "paint": {
        "first_paint": 310,
        "first_contentful_paint": 485
      },
      "resources": [
        {"name": "main.js", "duration": 380, "size": 245000},
        {"name": "vendor.js", "duration": 290, "size": 412000},
        {"name": "styles.css", "duration": 85, "size": 18200},
        {"name": "hero.png", "duration": 520, "size": 483000}
      ]
    }
  ]
}
```

For HTTP-level timing, query the traffic logs directly:

```json
// API response times
proxylog {proxy_id: "app", types: ["http"], url_pattern: "/api"}
```

Each entry includes `duration_ms`, so your AI can immediately spot that `GET /api/dashboard/stats` takes 2800ms while every other endpoint responds in under 100ms.

## Core Web Vitals

Core Web Vitals (LCP, INP and CLS) need a `PerformanceObserver` running from page start; a one-off `getEntriesByType` read after load misses them. agnt's injected script keeps that observer, and `auditPerformance()` reads it:

```json
proxy {action: "exec", id: "app", code: "window.__devtool.auditPerformance().raw.coreWebVitals"}
// → {lcp: {value: 1850, rating: "good", target: 2500},
//    fcp: {value: 620, rating: "good", target: 1800},
//    cls: {value: 0.15, rating: "needs-improvement", target: 0.1},
//    inp: {value: 180, rating: "good", target: 200}}
```

| Metric | Good | Needs Improvement | Poor |
|--------|------|-------------------|------|
| LCP | < 2.5s | 2.5-4s | > 4s |
| INP | < 200ms | 200-500ms | > 500ms |
| CLS | < 0.1 | 0.1-0.25 | > 0.25 |

For a broader quality check that includes performance-related issues like excessive DOM depth, use the built-in audit:

```json
proxy {action: "exec", id: "app", code: "window.__devtool.auditPageQuality()"}
```

This returns grouped findings covering DOM complexity, resource loading patterns, and rendering performance indicators.

## Identifying Bottlenecks

The real value of AI-assisted performance monitoring is pattern recognition across multiple data sources. Your AI can correlate resource timing, HTTP logs, and DOM diagnostics in a single analysis pass.

**Find the heaviest resources:**

```json
proxy {action: "exec", id: "app", code: `
  window.__devtool.captureNetwork().resources
    .filter(r => r.size > 100000)
    .sort((a, b) => b.size - a.size)
    .map(r => ({name: r.name.split('/').pop(), size: Math.round(r.size / 1024) + 'KB',
                duration: r.duration + 'ms', type: r.type}))
`}
```

**Find render-blocking scripts and unoptimized images:** `auditPerformance()` lists them under `raw.blockingScripts` and `raw.unoptimizedImages`, each with a selector and a fix.

**Check DOM complexity as a performance factor:**

```json
proxy {action: "exec", id: "app", code: "window.__devtool.auditDOMComplexity()"}
```

Excessive DOM nodes (over 1500) directly impact layout calculation, style recalculation, and paint times. The audit flags deep nesting, wide parent nodes, and total node count.

## Real-World Example: A 5-Second Page Load

A dashboard page takes 5 seconds to become interactive. The developer's description is "it feels slow." The AI starts with the performance log:

```json
proxylog {proxy_id: "app", types: ["performance"]}
```

Result: `load_event: 5200`, `first_contentful_paint: 1800`. FCP alone is over the 1.5-second threshold. The AI digs into resources:

```json
proxylog {proxy_id: "app", types: ["http"], url_pattern: "/api"}
```

```json
// Results show the culprit
{
  "entries": [
    {"url": "/api/dashboard/widgets", "duration_ms": 89, "status": 200},
    {"url": "/api/dashboard/stats", "duration_ms": 2840, "status": 200},
    {"url": "/api/dashboard/activity", "duration_ms": 145, "status": 200}
  ]
}
```

The `/api/dashboard/stats` endpoint takes 2.8 seconds. The AI checks resources next:

```json
proxy {action: "exec", id: "app", code: `
  window.__devtool.captureNetwork().resources
    .filter(r => r.size > 50000)
    .sort((a, b) => b.size - a.size)
    .slice(0, 5)
    .map(r => ({name: r.name.split('/').pop(), size: Math.round(r.size/1024) + 'KB', duration: r.duration + 'ms'}))
`}
```

```json
[
  {"name": "hero-banner.png", "size": "483KB", "duration": "520ms"},
  {"name": "vendor.js", "size": "402KB", "duration": "290ms"},
  {"name": "main.js", "size": "239KB", "duration": "380ms"}
]
```

Two problems identified from data, not guesswork:

1. **A 2.8-second API call** (`/api/dashboard/stats`) -- the AI reads the route handler, finds an unindexed database query doing a full table scan, and adds the missing index.

2. **A 483KB unoptimized PNG** (`hero-banner.png`) -- the AI converts it to WebP with lossy compression, dropping it to 68KB, and adds `loading="lazy"` since it is below the fold.

After the fixes, the AI re-checks:

```json
proxylog {proxy_id: "app", types: ["performance"]}
// load_event: 1800, first_contentful_paint: 620
```

Load time drops from 5.2 seconds to 1.8 seconds. FCP drops from 1.8 seconds to 620ms. Both improvements are measurable and attributable to specific changes -- not "I ran Lighthouse and the score went up."

## See Also

- [proxylog API Reference](/api/proxylog) -- full parameter docs for traffic log queries
- [Performance Monitoring Use Case](/use-cases/performance-monitoring) -- optimization workflows and best practices
- [Quality & Performance Auditing](/api/frontend/quality-auditing) -- `auditPerformance`, `auditDOMComplexity`, `auditPageQuality` and `auditDesign`
- Demo: [Score: zero](/demos/design-audit)
