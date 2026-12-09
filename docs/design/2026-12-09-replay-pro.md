# Replay Pro: record every call, replay offline, measure the saving

Date: 2026-12-09. Status: built (slices 1–5 below); the demo video waits on a license (§6).

The ask: a Pro feature, locked behind license activation, that records every API
and external call made during a real run through the app, then runs the app
again with local playback from web workers. It should show the CI time saved and
the money saved compared with a cloud browser grid such as BrowserStack.

`replaytest` (`internal/replaytest`, MCP tool `replaytest`) already does most of
this. This note records what worked end to end before this change, what was
missing, and what was built.

## 1. Audit: what existed before this change

| Need | State before | Evidence |
|---|---|---|
| Record API calls | **Partial.** `record` and `stop` pull the proxy's full-fidelity log for the window and assemble a scenario: interactions become steps, HTTP entries become recordings. | `tools/replaytest_tool.go` `handleRecord`/`handleStop`, `replaytest/recorder.go` `AssembleScenario` |
| Record **external / third-party** calls | **Missing.** The proxy is a reverse proxy for one target. A `fetch` to another origin (a payments API, a CDN JSON, an API on another port) goes straight from the browser and never reaches the log. `api-tracker.js` sees those calls but keeps only status and timing (plus 1KB of an error body). | `proxy/proxy_handler.go` (one target), `scripts/api-tracker.js` `describeFetch` |
| Full response bodies | **Silently broken past 10KB.** The proxy keeps the first 10KB and appends `... [truncated]`. The recorder stored that text as the body, so replay served invalid JSON with no warning. | `proxy_handler.go` `maxRecordedBody`, `logProxiedRequest` |
| Local playback from web workers | **Works.** `GenerateBundle` overrides `fetch` and `XMLHttpRequest` and answers from a Web Worker built from a Blob. Unmatched requests get a 599 `{"__replay_miss":true}`. The driver is headless Chrome (chromedp), injected before navigation. | `replaytest/worker_bundle.go`, `replaytest/driver.go` |
| Replay keying for external calls | **Wrong for external.** The worker strips scheme and host and keys every call by path, so `GET https://api.a/items` and `GET /items` collide. | `worker_bundle.go` `stripOrigin`/`buildKey`, `match.go` `recKey` |
| License gate | **Works but under-explains.** Every gated action returns one fixed message whatever the state. The `GateError` text (missing, invalid, expired, not in plan) is dropped, and so is the grace-period warning. `docs/licensing.md` still says "no feature that exists today is gated". | `replaytest_tool.go` `handle`, `license/gate.go` `GateError` |
| Activation | **Works.** `agnt activate <key>` verifies offline against the embedded public key and installs `license.lk`. `agnt license issue` mints a key with the private signing key (`--key` or `AGNT_LICENSE_SIGNING_KEY`). | `cmd/agnt/license.go`, `license/key.go` |
| CI time: live vs replay | **Missing.** Reports carry pass/fail and crashes but no durations, and the driver has no live lane. | `replaytest/report.go` |
| Flake rate | **Missing.** | — |
| Cloud-grid cost estimate | **Missing.** | — |

## 2. What was built

### 2.1 External-call capture (in-page, recording only)

- `record` writes a capture flag into the proxied page's `localStorage`, `__agnt_replay_capture`, holding an expiry time in ms. It does this through `proxy exec`. `stop` and `cancel` clear the flag.
  - `localStorage` reaches every tab of the proxy origin and survives navigation, so a multi-page flow stays captured.
  - The expiry (the 2h recording window) bounds an abandoned recording.
  - If no page is connected, `record` still starts and says so plainly: external calls are captured only from pages open while the flag is set.
- While the flag is live, `api-tracker.js` clones each **cross-origin** response the page can read and sends a `replay_capture` frame. The frame carries method, URL, status, content type, the body up to 32KB (with a `truncated` flag) and the request body's signature.
  - Opaque (`no-cors`) responses are unreadable to the page too, so they are counted and skipped, never invented.
  - Same-origin calls are not sent, because the proxy already logs them.
- The proxy logs each frame as a `custom` entry with message `replaytest.external`, under its own 32KB body cap. The entry is marked untrusted when the connection is.
- The recorder turns those entries into recordings keyed by origin. It skips entries marked untrusted, because a tunnel visitor's frame must not become a fixture.

### 2.2 Honest bodies

- `HTTPLogEntry.ResponseBodyIncomplete` is set when the proxy truncated a body or skipped a binary one.
- The recorder strips the truncation marker and marks the recording `truncated`.
- `stop` reports the count and names the first few, so a broken fixture is visible when it is made, not as a mystery failure later.

### 2.3 Origin-aware matching

- `MatchKey.Origin` is set for external recordings.
- `recKey` (Go) and `buildKey`/`recKey` (worker) put the origin in the key when the request's origin differs from the page's origin. The page passes `location.origin` with each match request.
- Same-origin recordings keep the path-only key, so scenarios recorded before this change still replay.

### 2.4 Timing, live lane, flake rate: the `compare` action

- `SeedResult.DurationMs` is the wall-clock time of the run: browser start, steps, settle and teardown. That is what a CI job pays for.
- `Driver.Live` runs the same steps without the bundle, against the real backend.
  - It compares DOM signatures where the scenario has them.
  - It never captures a baseline, so a flaky live run cannot write a bad one.
- `compare` (Pro) interleaves N live and N replay runs (default 3, max 20) and returns per-run durations and outcomes, plus a summary per lane: median, mean, min, max, passes, failures and flake rate.
  - Flake rate is failures ÷ runs of the **same** scenario against the same build. It is only "measured" when N ≥ 2, and the output says how many runs it rests on.
  - It also returns speedup (live median ÷ replay median) and seconds saved per run.
- The result is saved to `.agnt/replaytests/<name>.compare.json`. A live run that fails is a data point, not an error. A browser that cannot start is an error.

### 2.5 Cloud-grid cost estimate (inputs required, nothing hard-coded)

`compare` takes an optional `grid` block. Without it, no cost is computed. Every input is required when the block is present:

| Input | Meaning |
|---|---|
| `price_per_parallel_month` | USD per parallel session per month, from the vendor's public page |
| `price_source` | URL and retrieval date, echoed into the output |
| `runs_per_month` | How often CI runs this suite |
| `minutes_per_parallel_month` | Usable minutes one parallel gives you in your CI window |

```
grid_minutes_month   = live_median_minutes × runs_per_month × (1 + live_flake_rate)   # retries rerun
parallels_needed     = ceil(grid_minutes_month / minutes_per_parallel_month)
estimated_cost_month = parallels_needed × price_per_parallel_month
ci_minutes_saved     = (live_median − replay_median) minutes × runs_per_month
```

- The output is labelled `estimate`, echoes every input, and carries its caveat: replay runs in local headless Chrome. It removes the backend and network from the loop. It does not replace cross-browser or real-device coverage on a grid.
- The vendor price is never in code. BrowserStack's public page, fetched 2026-12-09 (<https://www.browserstack.com/pricing>, Automate tab), lists Automate Desktop at **$99/month (billed annually) for 1 parallel test**, Desktop & Mobile at $175, and Desktop & Mobile Pro at $225. The demo passes the Desktop figure with that citation.

### 2.6 Gate messaging

- Gated actions now return the `GateError` text, which names the state and the command that fixes it.
  - The extra line says that `list` and `show` are free and that `agnt license status` shows what is installed.
- A grace-period warning reaches the caller in `Message`.
- An I/O error reading the license is reported as one, never as "activate".
- `docs/licensing.md` now names `advanced_testing` → `replaytest` as the gated feature that ships.

## 3. Decisions left to the user

1. **How savings are presented.**
   - The formula above treats one parallel's usable minutes as an input. It does not assume 24×7.
   - It says replay avoids grid minutes for this suite, not grid coverage.
   - Whether marketing copy may say "saves $X/month" or only "this suite would occupy N parallels ($X/month at the published price)" is a pricing-presentation call. The tool reports the second form.
2. **License policy for the demo.** A real activation needs a license minted with the production signing key (§6).

## 4. Limits that remain

- External capture needs the page to be served through the agnt proxy, with the bundle loaded and the flag set. A request made before the bundle runs, such as an inline `<head>` script racing the injection, is not seen.
- WebSocket, EventSource and `navigator.sendBeacon` traffic is not recorded or replayed. The worker shim covers `fetch` and `XMLHttpRequest` only.
- Documents, scripts, styles and images are not replayed. Replay needs the static front end served (a static server or `vite preview`); the API backend and third parties can be down.
- The 300ms settle per step is the same in both lanes, so it shrinks the measured speedup and never inflates it.
- Assertions are rechecked every 100ms for at most 5s until they hold. The first real-Chrome run of `compare` checked once, after the 300ms settle. It failed every live run whose 600ms API call had succeeded, and reported a flake rate of 1.0 that was the driver's, not the backend's.

## 5. Tests

- **Go:**
  - recorder external and truncated paths;
  - origin-aware `recKey`;
  - `Summarize`/`EstimateGridCost` arithmetic, including the zero-run and no-flake edges;
  - the tool's gate messages per state, the grace warning, `compare` input validation, and the capture flag set and cleared through a fake `ProxyExec`.
- **vitest + jsdom** (`api-tracker`): cross-origin capture under the flag, no capture without it or past its expiry, same-origin never sent, opaque responses skipped, body truncation flag.
- **Worker key parity:** the shipped `workerJS` `buildKey` is run under node beside `recKey` (env-gated pair, per `testing-conventions.md` §1).

## 6. Demo license

`compare`, `record` and `replay` need `advanced_testing`.

- The production signing key is not on the hub or build3 and is in no beagleterm secret. It exists only on beagle-ab (`~/.config/agnt/license-signing-key.b32`).
- This work did not read or use it.
- The video needs a license the user mints. Run on beagle-ab:

```bash
# the key goes in through the environment, never argv
AGNT_LICENSE_SIGNING_KEY="$(cat ~/.config/agnt/license-signing-key.b32)" \
  agnt license issue --email demo@agnt.dev --plan demo --days 30 --caps advanced_testing
```

Then store the printed key as a beagleterm secret, for example `AGNT_DEMO_LICENSE`. The demo reads it with `beaglectl secret run` and runs `agnt activate` in an isolated `XDG_STATE_HOME`.
