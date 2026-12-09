---
sidebar_position: 8
title: Replay Testing
description: Record every API and third-party call into a scenario, replay it offline from an in-page web worker, and measure live vs replay time, flake rate and cloud-grid cost.
---

# Replay Testing

`replaytest` captures a real run through your app into a scenario file. The
capture covers the app's own API calls and its calls to other origins: a payments
API, a rates service, or your API on another port. It then replays the run by
serving the recorded responses from an **in-page web worker**. The worker answers
the app's `fetch` and `XHR` calls in-process, so the backend and the third parties
can be stopped. The run is local and deterministic, with no network flake and no
mock server to keep in sync by hand.

`compare` measures what that is worth. It runs the same scenario against the live
backend and from the recording, and reports the wall-clock time of each run, the
flake rate and the speedup. If you give it a price, it also estimates what the
live suite would occupy on a cloud browser grid.

On top of plain replay, **fuzz mutators** perturb the recorded responses so you
can see how the UI handles malformed or degenerate data, and **explore** splits a
scenario into seeds so the calling agent can fan out subagents for breadth.

:::info Pro feature
Record, refine, replay, compare and explore need a Pro license with the
`advanced_testing` capability (`agnt activate <key>`). `list` and `show` are free.
Without a license, a gated action tells you which state the license is in and how
to fix it. See [Licensing](#licensing) below.
:::

## The loop

```
start proxy → record → drive the app → stop → replay (backend down) → compare → fuzz presets → explore
```

```javascript
replaytest {action: "record", name: "checkout", proxy_id: "app"}
// …click through the flow in your browser…
replaytest {action: "stop", name: "checkout"}
replaytest {action: "replay", name: "checkout"}
replaytest {action: "replay", name: "checkout", preset: "empty_array"}
replaytest {action: "compare", name: "checkout", runs: 5}
```

`stop` reports what it saved: how many calls came from the app's own origin, how
many from other origins, and which recordings hold only part of a body. The proxy
keeps 10KB of a same-origin body, and the page sends 32KB of a cross-origin one.
Replay serves a cut body as it is, so it is listed when it is made rather than
found later as a parse error.

## Actions

| Action | License | Description |
|--------|---------|-------------|
| `list` | free | List scenarios in `.agnt/replaytests/` |
| `show` | free | Show a scenario or its last run report |
| `record` | Pro | Capture API traffic + interactions against a running proxy (requires daemon mode) |
| `stop` | Pro | Finalize the recording into `.agnt/replaytests/<name>.json` |
| `refine` | Pro | LLM-assisted scenario cleanup (needs `ANTHROPIC_API_KEY` or `CLAUDE_KEY`) |
| `replay` | Pro | Drive headless Chrome, mock the network in-page, assert via DOM signature; each run reports `duration_ms` |
| `compare` | Pro | Live vs replay, interleaved: per-run time, median/min/max, flake rate, speedup; optional cloud-grid estimate |
| `explore` | Pro | Return a seed partition for fanning out browser-debugger subagents |

## Scenario files

Everything lives under the project, so scenarios are reviewable and committable:

- `.agnt/replaytests/<name>.json` — the scenario (recorded requests/responses plus assertions)
- `.agnt/replaytests/<name>.report.json` — the most recent run report
- `.agnt/replaytests/<name>.compare.json` — the most recent `compare`

A scenario holds the response bodies it recorded, including third-party ones.
Review it before you commit it, as you would any fixture.

## Fuzz presets

`replay` can mutate the recorded responses before serving them, which is the
cheapest way to find the error paths nobody wrote a fixture for:

| Preset | Effect |
|--------|--------|
| `empty_array` | Replace array payloads with `[]` |
| `http_error` | Return an HTTP error status instead of the recorded 2xx |
| `truncated_json` | Cut the JSON body short |
| `null_fields` | Null out object fields |
| `reordered` | Reorder array elements and object keys |
| `type_flip` | Flip value types (string ↔ number, etc.) |

## What gets recorded

| Traffic | How | Replayed |
|---|---|---|
| The app's own `fetch`/`XHR` | Proxy traffic log | Yes, matched by method, path template, query keys and body signature |
| `fetch`/`XHR` to another origin | The page reports each response it can read (`replay_capture`) while `record` is open | Yes, and only to requests for the same origin |
| Opaque (`no-cors`) responses | Counted, not recorded: the page cannot read them either | No |
| WebSocket, EventSource, `sendBeacon` | Not recorded | No |
| HTML, JS, CSS, images | Not replayed | Serve the front end (a static server or `vite preview`) |

## Measuring CI time and grid cost

`compare` runs `runs` live runs and `runs` replay runs, alternating them, with
replay first: 3 each by default, at most 20. Each run is timed from browser start
to teardown, which is what a CI job pays for. A run whose step cannot complete
counts as a failed run, so a flaky backend shows up as a flake rate instead of
stopping the measurement.

To estimate cloud-grid cost, pass all four `grid` inputs. None has a default:

```javascript
replaytest {action: "compare", name: "checkout", runs: 5, grid: {
  price_per_parallel_month: 99,
  price_source: "https://www.browserstack.com/pricing (Automate Desktop, 1 parallel, billed annually; read 2026-12-09)",
  runs_per_month: 2000,
  minutes_per_parallel_month: 4800
}}
```

```
grid_minutes_month   = live_median_minutes × runs_per_month × (1 + live_flake_rate)
parallels_needed     = ceil(grid_minutes_month / minutes_per_parallel_month)
estimated_cost_month = parallels_needed × price_per_parallel_month
```

The result is labelled as an estimate and repeats every input. The price is
whatever you pass. The BrowserStack figure above is what its public pricing page
listed on 2026-12-09. Check it yourself, because prices change. Replay runs in
local headless Chrome: it takes the backend and the network out of the run. It
does not replace cross-browser or real-device coverage, so the estimate is what
this suite would occupy on a grid, not a quote for dropping one.

## Licensing

agnt Pro uses **self-hosted, offline license validation** — the binary embeds only
a public key and verifies the signature locally. There is no runtime phone-home.

```bash
agnt activate <key>        # validate + install a license blob, offline
agnt license status        # state, email, expiry, days left, capabilities
agnt license deactivate    # remove the installed license
```

The dividing line is **breadth of operation**, not a fixed tool list: single-page
operations (responsive/API/loading/accessibility audits, snapshots, browser
debugging, process and proxy management) are free; whole-site, multi-page, and
application-wide work is Pro. A license that has passed its expiry keeps working
for a 14-day grace period, with a renewal warning, before Pro capabilities stop.

The license blob is stored per-user at `~/.local/state/agnt/license.lk`
(`$XDG_STATE_HOME/agnt/license.lk`), written atomically at mode 600.

## Current limitations

- Recording requires daemon mode; the non-daemon path says so rather than
  half-recording.
- Cross-origin capture needs the app open through the agnt proxy when `record`
  starts. With no page connected, `record` says that calls to other origins are not
  being captured.
- A request made before agnt's script runs, such as an inline `<head>` script, is
  not seen.
- `refine` needs `ANTHROPIC_API_KEY` or `CLAUDE_KEY` at runtime.
