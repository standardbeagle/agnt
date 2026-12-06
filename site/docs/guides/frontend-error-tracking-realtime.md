---
title: "Real-Time Frontend Error Tracking for AI Coding Assistants"
description: "Browser errors, failed requests and dev-server crashes land in one incident inbox as they happen. Your AI is pushed a digest, pulls the evidence, fixes the cause, and agnt verifies the fix."
keywords: [frontend error tracking, javascript error monitoring, browser error capture, AI coding agent, MCP server, real-time]
sidebar_label: "Real-Time Error Tracking"
---

import DemoVideo from '@site/src/components/DemoVideo';

# Real-Time Frontend Error Tracking for AI Coding Assistants

Tidepool's cash-flow API hiccups once, and the dashboard tells its owner she saved **$0.00** this year. Nothing on the page says anything went wrong. The 500 shows in the Network tab for as long as nobody refreshes, and the dev server prints a stack trace that scrolls away.

During development, errors are spread across three places (the console, the Network tab and the terminal), and your AI coding assistant can see none of them. Production tools like Sentry are built for deployed apps, not for `localhost:3000` with hot reload. The errors that matter most are the ones you are causing while you build, and they are the hardest to hand over.

<DemoVideo src="/video/hero-tidepool.webm" poster="/img/hero-tidepool-poster.webp" label="A finance dashboard shows $0.00 after a real backend 500; agnt files an http_5xx incident, a chaos rule reproduces it, Claude adds a retry and an error state, and agnt marks the fix verified against the real flaky backend." />

*Full story: [You saved $0](/demos/hero-tidepool).*

## The loop with agnt

1. **Check.** agnt's proxy sits in front of your dev server. Every browser exception, every 4xx/5xx through the proxy and every crash or build failure of a managed process becomes an incident in a per-session inbox as it happens.
2. **Evidence.** Your AI is pushed a one-line digest (`1 new error · GET /api/cashflow → 500`). It pulls the incident with `get_incidents`: the request, the first application stack frame, the page URL and a suggested next tool.
3. **Fix.** It fixes the cause. In the Tidepool demo that is a retry and a visible error state instead of a silent `$0.00`.
4. **Verify.** agnt watches the same request again. When the real flaky backend fails once and the retry succeeds, the 500 card turns **Verified fixed**.

## How incidents reach your AI

**Pulled.** `get_incidents` always works, whatever push settings are in place:

```json
// The 5 most severe, most recent incidents (the default "bug" profile)
get_incidents {}

// Errors only, last 2 minutes
get_incidents {severity: ["critical", "error"], since: "2m"}

// One proxy
get_incidents {proxy_id: "frontend"}

// Unread only, since the last pull
get_incidents {profile: "changed", since: "<cursor>"}
```

**Pushed.** A new incident produces one digest message. If your AI tool was started with `agnt run`, the digest is typed into its terminal; otherwise the MCP server sends it as a notification. You choose the channels in `.agnt.kdl`:

```kdl
alerts {
    preset "claude-code"   // MCP notifications only, no terminal injection
}
```

See [Configuration](/agnt-kdl) for `alerts.push`.

**Watched.** `agnt monitor` streams daemon events in a terminal, and the `watch` tool returns that command so your AI can run it in the background.

## How the proxy captures errors

The proxy injects a small script into every HTML page it serves. The script listens for `error` and `unhandledrejection` events and sends them over a WebSocket (`/__devtool_metrics`) back to the proxy. The WebSocket reconnects with a doubling delay capped at 30 seconds, and immediately when the tab becomes visible or the browser comes back online. Your application code does not change.

HTTP failures are recorded by the proxy itself, since every request passes through it. The proxy keeps a bounded traffic log (1000 entries by default) that `proxylog` can query in detail.

## What is and is not an incident

| Becomes an incident | Stays out of the inbox |
|---|---|
| Uncaught exceptions and unhandled rejections (`browser_js`) | A request the browser cancelled (logged as 499) |
| 5xx responses (`http_5xx`, error) and 4xx responses (`http_4xx`, warning) | agnt's own routes (`/__agnt/*`, `/__devtool*`) |
| Backend unreachable (`transport_err`) | The proxy's readiness 503 while a dependency starts |
| Process crashes, alert patterns and build failures | 4xx responses to an untrusted caller, such as a visitor through a public tunnel |
| A chaos-injected failure the page never reported (`chaos_swallowed_error`) | Messages from `window.__devtool.log()`, which go to the proxy log |

Repeated occurrences merge into one entry with a count. Stack traces are reduced to the first application frame, so the location reads `src/hooks/useProductMutation.tsx:56:31`, not a line in `react-dom`.

## Logging handled errors

Errors your code catches and handles never reach `window.onerror`. Log them with `window.__devtool.log()` so your AI can still find them:

```javascript
try {
  await processPayment(order);
} catch (err) {
  showUserNotification("Payment failed, please retry");
  window.__devtool.log("Payment processing failed: " + err.message, "error", {
    orderId: order.id,
  });
}
```

These entries are stored in the proxy log as `custom` entries:

```json
proxylog {proxy_id: "app", types: ["custom"]}
```

## Example: one failure, three symptoms

An intermittent bug: editing a product sometimes saves the wrong data. With the proxy running, you try the edit a few times, and the AI pulls:

```
AI: get_incidents {since: "2m"}

=== Incidents (3) === [inbox: crit=0 err=2 warn=1 info=0 new=3]

[error:http_5xx] 500 (2x, 8s ago)
  id: 542eff39be5499ac
  PUT /api/products/42 → 500

[error:browser_js] TypeError (2x, 7s ago)
  id: d6e45a38f89fa794
  Cannot read properties of undefined (reading 'updatedAt')
  at: src/hooks/useProductMutation.tsx:56:31
  → http://localhost:3000/products/42/edit

[warning:http_4xx] 409 (3x, 12s ago)
  id: 6ff2de96a86836dc
  PUT /api/products/42 → 409
```

The 409s show concurrent writes, the 500 is a database deadlock, and the TypeError is the frontend reading a field from an error response. A single console error would have pointed at a null check and hidden the race.

## See Also

- [get_incidents API Reference](/api/get_incidents) -- parameters, profiles and sources
- [Debug Browser Errors with AI](/guides/debug-browser-errors-ai) -- setup and the incident-to-verified loop
- [Chaos Engineering for Frontend](/guides/chaos-engineering-frontend) -- reproduce flaky failures on demand
- [proxylog API Reference](/api/proxylog) -- per-request traffic
- Demos: [The bug that reports itself](/demos/incident-inbox), [You saved $0](/demos/hero-tidepool)
