---
title: "Chaos Engineering for Frontend Applications"
description: "Recreate the overloaded network in the middle of an emergency on localhost. agnt's proxy injects the failures, catches the page that says nothing, and verifies the fix under the same chaos."
keywords: [frontend chaos engineering, chaos testing, resilience testing, fault injection, web application, AI coding agent, swallowed errors]
sidebar_label: "Chaos Engineering"
---

import DemoVideo from '@site/src/components/DemoVideo';

# Chaos Engineering for Frontend Applications

Your AI coding assistant builds a power-grid ops console. On localhost every request answers in milliseconds, so it looks done. Now picture the network during an outage: every `/api/telemetry` call fails. The charts freeze, but the badge still says **LIVE** and the "updated" clock keeps ticking, because an empty `catch` swallowed the error and the timestamp is written whether the fetch worked or not. Operators act on stale numbers. A page that crashes is better than one that lies.

You never see this failure on localhost. DevTools throttling slows every request equally and cannot fail one endpoint. Killing the server is not repeatable. Adding `if (CHAOS) return 500` to the backend pollutes the code and tests only the failures you predicted. And none of these tell your AI what the page did about it.

<DemoVideo src="/video/chaos-testing.webm" poster="/img/chaos-testing-poster.webp" label="A chaos rule fails every telemetry call while the ops console still says LIVE; agnt catches the swallowed error, the AI fixes it, and under the same chaos the page says RECONNECTING, then recovers." />

*Full story: [It said LIVE.](/demos/chaos-testing)*

## The loop with agnt

agnt's proxy sits between the browser and your dev server, so it can fail, slow or cut off real responses without touching your code.

1. **Check.** Add a chaos rule that fails the endpoint, then turn on *Detect swallowed errors* in the Chaos tab of agnt's indicator. When an injected failure draws no error from the page within 2 seconds, agnt files a `chaos_swallowed_error` incident and shows its own card: "An injected request failed. The page showed no error."
2. **Evidence.** Your AI is pushed the incident and pulls it with `get_incidents`. It reads the code behind the request: an empty `catch`, a timestamp written on failure.
3. **Fix.** It checks `r.ok`, logs the failure, retries with backoff and adds a visible RECONNECTING state.
4. **Verify.** It reloads through the proxy under the same chaos. The page now reports the failure, the card turns green ("The page now reports the injected 500s"), and a fresh inbox read has no new swallowed errors. The page's own error is filed as `chaos_reported_error` (info): the page reporting the injected failure, not a new defect. Clear the rule and the page recovers by itself.

```json
// 1. Fail every telemetry call with a 500
proxy {action: "chaos", id: "app", chaos_operation: "add_rule",
       chaos_rule: {id: "telemetry-500", type: "http_error", enabled: true,
                    url_pattern: "/api/telemetry", error_codes: [500]}}

// add_rule stages the rule; injection starts when chaos is enabled
proxy {action: "chaos", id: "app", chaos_operation: "enable"}

// 2. What did the page do about it?
get_incidents {sources: ["chaos_swallowed_error"]}

// 4. After the fix and a reload, same chaos
get_incidents {}

// Done: stop injecting and remove the rules
proxy {action: "chaos", id: "app", chaos_operation: "clear"}
```

The same loop runs in [From admin template to command centre](/demos/hero-pulse-ops) (the ops console goes from LIVE to RECONNECTING) and [You saved $0](/demos/hero-tidepool), where a chaos rule reproduces the one real backend 500 that made a finance dashboard show **$0.00**. After the fix, agnt also verifies it against the real flaky backend: one failure, the retry lands.

## On the page

While a proxy has chaos rules, a chaos HUD shows the engine's live state: *Ready · not injecting*, *Injecting · 500 on /api/telemetry · 3 requests*, or *Paused · rules kept*. With swallow detection on, it also counts the injected failures that drew no error feedback. Clicking the rule opens every rule, the presets and the last requests each rule affected. See [Agent Loop Cards and Chaos HUD](/api/frontend/agent-loop#chaos-hud).

## Fault types

Each rule has a `type`, a `url_pattern` (empty matches every request), optional `methods`, and a `probability` (default 1.0):

| Type | Simulates | Key fields |
|---|---|---|
| `http_error` | A failing backend | `error_codes`, `error_message` |
| `latency` | A slow or overloaded network | `min_latency_ms`, `max_latency_ms`, `jitter_ms` |
| `out_of_order` | Responses arriving in a different order than requests | `reorder_min_requests` |
| `slow_drip` | A response trickling in | `bytes_per_ms`, `chunk_size` |
| `disconnect` | The connection dropping mid-response | `drop_after_percent`, `drop_after_bytes` |
| `truncate` | A cut-off response body | `truncate_percent` |

## Presets

```json
proxy {action: "chaos", id: "app", chaos_operation: "preset", chaos_preset: "flaky-api"}
```

| Preset | Finds |
|---|---|
| `flaky-api` | Missing error states and retries (occasional 500s, timeouts, extra latency) |
| `race-condition` | Stale data in search, filters and pagination (out-of-order responses) |
| `mobile-3g` / `mobile-4g` | Missing loading states (mobile latency and packet loss) |
| `slow-connection` | Spinners that never appear (5KB/s) |
| `connection-drops` | Half-loaded state after a dropped response |
| `rate-limited` | Unhandled 429s |
| `auth-failures` | Unhandled 401/403 |
| `stale-tab` | Token expiry on a tab left open for hours |
| `data-corruption`, `service-degradation`, `pressure-test` | Truncated payloads, gradual slowdown, several faults at once |

Full parameters: [proxy chaos reference](/api/proxy#chaos).

## What to check under chaos

- **The page tells the truth.** A failed request shows an error or a reconnecting state, not stale data with a "live" label. Swallow detection checks this for you.
- **Loading states appear.** Under `latency`, a spinner or skeleton is visible. A `screenshot` during the delay shows it.
- **Submit is not repeated.** With a slow payment endpoint, clicking **Pay** three times sends one request. Count them with `proxylog {proxy_id: "app", types: ["http"], url_pattern: "/api/payment"}`.
- **Retries stop.** A retry with backoff should not hammer the endpoint. The `stats` operation shows the affected-request count.
- **The page recovers.** After `clear`, the page returns to live data without a manual refresh.

## Example: a slow checkout

```json
proxy {action: "chaos", id: "app", chaos_operation: "set",
       chaos_config: {enabled: true, rules: [
         {id: "slow-pay", type: "latency", enabled: true,
          url_pattern: "/api/payment", min_latency_ms: 8000, max_latency_ms: 8000}
       ]}}
```

Click **Pay** and check, while the request hangs, whether the button is disabled and a "Processing payment" message shows:

```json
proxy {action: "exec", id: "app", code: "window.__devtool.inspect('[data-testid=pay-button]')"}
```

Then count the POSTs in `proxylog`. Three entries means the button is not disabled during the request.

## See Also

- [Chaos Engineering Feature](/features/chaos-engineering) -- the chaos engine, rules and presets in detail
- [proxy API Reference](/api/proxy#chaos) -- `chaos_operation` parameters
- [get_incidents API Reference](/api/get_incidents) -- `chaos_swallowed_error` and `chaos_reported_error`
- [Debug Browser Errors with AI](/guides/debug-browser-errors-ai) -- the incident-to-verified loop
- Demos: [It said LIVE.](/demos/chaos-testing), [From admin template to command centre](/demos/hero-pulse-ops), [You saved $0](/demos/hero-tidepool)
