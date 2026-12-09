---
title: "Offline E2E Replay: Measure the CI Time and Grid Cost a Flaky Backend Costs You"
description: "Record every API and third-party call in a real run through your app, replay it offline from an in-page web worker, and measure live vs replay wall-clock time, flake rate and cloud-grid cost."
keywords: [e2e testing, flaky tests, api mocking, web worker, offline replay, CI time, BrowserStack cost, AI coding agent, MCP server]
sidebar_label: "Offline Replay & CI Savings"
---

# Offline E2E Replay: Measure the CI Time and Grid Cost a Flaky Backend Costs You

An end-to-end test of a front end usually tests the backend too. It also tests the
third-party APIs, the network and the seed data. When the orders query is slow or
the rates service times out, the front-end test goes red although nothing in the
front end changed. The rerun costs CI minutes. On a cloud browser grid it also
costs parallel sessions.

agnt Pro's `replaytest` takes those dependencies out of the run without anyone
writing mocks:

1. **Record** one real run through the app with agnt's proxy in front of it. The
   proxy logs the app's own calls. The page reports every response it receives
   from another origin: a third-party API, or your API on another port.
2. **Replay** the run in headless Chrome. An in-page web worker answers every
   `fetch` and `XMLHttpRequest` from the recording, so the API server and the
   third parties can be stopped.
3. **Compare** the two. The same scenario runs live and from the recording, in
   alternation. You get each run's wall-clock time, the flake rate and the
   speedup. If you supply a price, you also get an estimate of what the live
   suite occupies on a cloud browser grid.

`replaytest` needs a Pro license with `advanced_testing`. `list` and `show` are free.

## Record

Start the app and a proxy in front of it, then open the app through the proxy:

```javascript
proxy {action: "start", id: "dev", target_url: "http://localhost:5173"}
replaytest {action: "record", name: "ship-order", proxy_id: "dev"}
// …click through the flow in the browser…
replaytest {action: "stop", name: "ship-order"}
```

`stop` reports what was saved. For example: "5 recording(s) — 1 from the app's own
origin, 4 from other origins". It also lists any recording whose body is only a
prefix (the proxy keeps 10KB of a same-origin body, the page 32KB of a
cross-origin one), so a fixture that cannot parse is visible the moment it is
made.

## Replay with the backend stopped

Stop the API and anything third-party. Keep the front end served, for example
with `vite preview` or any static server:

```javascript
replaytest {action: "replay", name: "ship-order"}
```

Each run reports `duration_ms`. A request the recording does not cover gets a
`599` response with body `{"__replay_miss":true}`, so a gap in the recording fails
loudly instead of reaching the network.

## Measure

```javascript
replaytest {action: "compare", name: "ship-order", runs: 5, grid: {
  price_per_parallel_month: 99,
  price_source: "https://www.browserstack.com/pricing (Automate Desktop, 1 parallel, billed annually; read 2026-12-09)",
  runs_per_month: 2000,
  minutes_per_parallel_month: 4800
}}
```

`compare` alternates live and replay runs, replay first. A live run whose step
cannot complete, because the element never rendered after an API error, is
counted as a failed run. The measurement goes on. The result is saved to
`.agnt/replaytests/ship-order.compare.json`.

The `grid` block is optional, and all four of its inputs are yours to supply:

| Input | Where it comes from |
|---|---|
| `price_per_parallel_month` | The vendor's public pricing page. On 2026-12-09, BrowserStack listed Automate Desktop at $99/month for 1 parallel, billed annually. Check the page yourself. |
| `price_source` | The URL and the date you read it. Echoed into the output. |
| `runs_per_month` | How often CI runs this suite. |
| `minutes_per_parallel_month` | How many minutes one parallel session actually gives you in your CI window, for example 8 hours × 20 workdays = 4800. |

```
grid_minutes_month   = live_median_minutes × runs_per_month × (1 + live_flake_rate)
parallels_needed     = ceil(grid_minutes_month / minutes_per_parallel_month)
estimated_cost_month = parallels_needed × price_per_parallel_month
```

The output is labelled `estimate: true`. It repeats every input and carries the
formula and a caveat. Replay runs in local headless Chrome. It takes the backend
and the network out of the run, but it does not replace cross-browser or
real-device coverage. Read the number as what this suite would occupy on a grid
when it runs live. It is not a quote for dropping the grid.

## Limits

- Only `fetch` and `XMLHttpRequest` are recorded. WebSocket, EventSource and
  `sendBeacon` traffic is neither recorded nor replayed.
- Opaque (`no-cors`) responses cannot be read by the page, so they are counted,
  not recorded.
- Cross-origin capture needs the app open through the proxy when `record` starts.
  Otherwise `record` says so.
- A recording holds response bodies, third-party ones included. Review it before
  you commit it, as you would any fixture.

See [Replay Testing](../features/replay-testing.md) for the full action list and
fuzz presets.
