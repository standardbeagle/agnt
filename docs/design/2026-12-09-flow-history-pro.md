# Flow history (Pro) and React render storms (free)

Date: 2026-12-09. Status: built.

## Goal

Record a whole multi-page flow through the dev proxy. Then name the API waste the flow contains, with evidence, so the AI can fix the app and a second recording can prove the waste is gone:

- duplicate calls;
- calls whose answer the page already had;
- N+1 fetches;
- React re-render storms.

Each finding carries a fix suggestion and measured counts, time and bytes.

## Audit: what existed

| Piece | What it does | Why it is not enough |
|---|---|---|
| `api-tracker.js` | Wraps fetch/XHR into a 100-entry in-page ring (`window.__devtool_api`), stamped with `loadId`. | Per page: a navigation throws it away. No bodies, no sizes. |
| `audit-api.js` (`api_audit`) | Waterfall, N+1 (URL template hit ≥5), duplicate (same URL within 2 s) and chatty-load detectors over that ring. | Same single-page window. N+1 is "same template many times", with no proof the ids came from an earlier list. No duplicate check on the response. |
| `TrafficLogger` (`proxylog`) | 1000-entry ring for every request type, bodies capped at 10 KB. | Ring eviction and the 10 KB cap make it the wrong store for a flow. A truncated list body cannot be parsed for its ids. |
| `replaytest` (Pro, other work) | Records a scenario from `proxylog` for replay. | Built for replay fidelity, not waste analysis, and it inherits the 10 KB cap. Not touched here. |
| `framework-detector.js` | Reports React by `window.React` or the presence of `__REACT_DEVTOOLS_GLOBAL_HOOK__`. | Treats the hook's presence as React. Once agnt installs a hook, that would always say React (fixed: it now asks the hook for an injected renderer). |

## Design

### 1. Recording, in the proxy (Pro)

`ProxyServer` holds an optional `FlowRecorder` behind an atomic pointer, with no cost when it is off. While a recording is active, `handleProxy` gives the response recorder a second, larger capture for the flow, and `logProxiedRequest` appends one `FlowCall` per transaction.

**What is recorded.** The browser's own Fetch Metadata (`Sec-Fetch-Dest`) decides:

- `document`/`iframe` is a navigation; the content frame is an iframe in the always-wrap model.
- An empty value is a fetch/XHR call.
- Scripts, styles, images and fonts are skipped.
- A request without Fetch Metadata (curl, a test client) counts as a call when its response is JSON.
- agnt's own routes are never recorded.
- A request that began before `start` is not part of the recording, whenever it ends.

**Page.** Each call's page is its `Referer`. A browser sends the document's current URL, and `history.pushState` moves it, so SPA route changes become separate page views with no page-side code. A page view is a maximal run of calls that share a referring URL, opened by its navigation.

**Bounds.** Exhausting any bound is counted and reported, never silent:

| Bound | Value | On overflow |
|---|---|---|
| Calls per recording | 3000 | Further calls counted in `calls_dropped` |
| One captured body | 512 KB | Body marked truncated |
| All bodies together | 8 MB | Later bodies dropped, `bodies_dropped` counted |

`stop` waits up to one second for requests that have not ended, because a call is recorded after its client has the answer. A request that still runs then (an event stream) is counted in `in_flight` and reported. Without Fetch Metadata the count can include a file that would not have been recorded: only its response says what it is.

The three bounds keep the stop reply under the IPC frame cap (16 MiB). gzip and deflate bodies are decoded at analysis time (the proxy already narrows `Accept-Encoding` to those). A body in any other coding is reported as not analysable.

**Lifetime.** The recording lives only in the proxy's memory. One recording per proxy at a time; `start` on a busy proxy fails and names the running flow. A proxy restart loses it, and `stop` then says so.

**IPC.** Three new sub-verbs: `PROXY FLOW-START <id>` (name in the JSON payload), `PROXY FLOW-STOP <id>` (returns the recording) and `PROXY FLOW-STATUS <id>`. They are id-scoped through `getSessionScoped`, like `PROXY TOAST`.

### 2. Analysis (Go, `internal/flowhistory`, pure)

Every rule is conservative. A finding is raised only on evidence it can quote back.

- **Duplicate call.** The same `GET`/`HEAD` URL answered with a byte-identical successful body more than once.
  - Severity: `warning` inside one page view; `info` when it repeats across page views, where the fix is a client cache.
  - Waste: (n−1) × the mean duration, and (n−1) × the body size.
  - Unsafe methods are never flagged: two identical POSTs may be intended.
- **N+1.** A JSON list response (a top-level array, or an object holding one array) of objects with `id`, followed by at least `3` calls in the same page view:
  - that share one URL template (numeric, UUID or long-hex segments become `{id}`, as in `audit-api.js`);
  - whose templated ids all come from that list.

  Evidence: the list call, the per-item count, their summed time and bytes, and whether they ran one after another. Fix: a batch endpoint or an embedded field.
- **Computable call.** A successful JSON response that an earlier response in the same page view already contains. Two rules, nothing fuzzier:
  1. **Subtree.** The body deep-equals a subtree of an earlier body, and that subtree is an object with at least 2 keys. Calls already claimed by an N+1 finding are excluded.
  2. **Aggregate.** The body is a number (or an object whose only field is numeric). It equals the length of an array in an earlier body, or the sum of one numeric field across that array. The array must have at least 2 elements, and the value must not be 0 or 1.

  Evidence: names the earlier call and the path (`items[].qty`, `sum`).
- **Waterfalls** are not repeated here. `api_audit` already reports them per page.

`Compare(before, after)` matches findings by kind and URL template. It reports, per finding, the before and after counts, waste and status (`fixed`, `reduced`, `unchanged`, `new`), plus flow totals: calls, bytes, summed request time.

### 3. The `flow` tool

| Action | Licence | What it does |
|---|---|---|
| `start` | Pro | Starts recording on a proxy. |
| `stop` | Pro | Ends the recording, analyses it and saves it to `.agnt/flows/<name>.json` in the project. Returns the report. |
| `report` | Pro | Re-analyses a saved recording. |
| `compare` | Pro | Before/after delta between two saved recordings. |
| `list` | Free | Names of saved recordings. |

The licence capability is `whole_site`: the multi-page operation it was defined for. An unlicensed call gets the same activation message `replaytest` gives.

The tool is pull-only. It adds no push to the AI, so the single delivery path is untouched. The recording never widens exposure: it reads traffic the loopback proxy already sees.

### 4. React render storms (free)

`react-renders.js` (content-frame module) installs a minimal `__REACT_DEVTOOLS_GLOBAL_HOOK__` before the app's bundle runs. It is inserted in `<head>`, ahead of the app's scripts.

- **When a hook already exists** (the React DevTools extension), it wraps that hook's `onCommitFiberRoot` instead of replacing it.
- **On each commit** it walks the committed tree, capped at 5000 fibers per commit (a truncated walk is counted). A function or class component counts as rendered when it has an alternate and its props or state object changed identity.
- **Unchanged-props render.** A render whose props are shallow-equal to the previous ones and whose own state and context are the same is counted separately: it is the `memo` candidate. It also records which props changed identity while their value stayed shallow-equal, such as a new arrow function or a new object literal. That set is what points to `useCallback` or `useMemo`.
- **Render storm** (reworked 2027-01-01; before, 20 renders of a component name within one second, at debug level, which also counted 20 rows of one list). One mounted component that for three one-second windows in a row, with no input from the user, either renders more than 4 times per frame the screen draws, or renders 8 times a second or more, every time only because it got a new object holding the same value. Only the component the storm starts in is reported: one whose own state changed, or that has no rendered component above it. What it re-renders is listed in its record.
- **Trigger.** State hooks are the nodes of the fiber's hook list that have an update queue; context is the fiber's `dependencies` list; both are compared with the alternate fiber.
- **Delivery.** One `custom_log` per component and page load, at warn level, with `data.kind = "react_render_storm"`. `incident.FromRenderStorm` turns it into a warning in the incident inbox; the channel sink treats it as owned by the pipeline. The flow report reads the same record.
- **Production build.** `bundleType` 0 in what the renderer hands to `inject`. Names are minified there, so the tree is not walked: `react: "production"` and one info log say so.

**Measured rates** (2027-01-01, headless Chrome at 60 frames a second, development builds of React 19.3.1, 18.3.1 and 17.0.2; the busiest single component, renders per second):

| Page | 19.3.1 | 18.3.1 | 17.0.2 |
|---|---|---|---|
| Loop: an effect without dependencies counts up | 53,723 | 105,504 | 31,946 |
| Loop: a zero timer in an effect counts up | 37,239 | 67,847 | 22,979 |
| Loop: an effect depends on an object made in render, same data | 52,927 | 79,141 | 25,807 |
| Loop: a child calls back into its parent | 33,950 | 147,779 | 29,895 |
| Loop: a consumer sets its own context | 41,491 | 102,225 | 26,761 |
| Loop: fetch without delay, new value | 1,153 | 1,366 | 1,176 |
| Loop: fetch without delay, same data | 1,864 | 687 | 581 |
| Loop: fetch that takes 20 ms, same data | 45 | 43 | 44 |
| Loop: fetch that takes 100 ms, same data * | 10 | 10 | 10 |
| Animation and a 16 ms timer in one component | 123 | 122 | 124 |
| List of 200 rows, 100 updates a second | 101 | 101 | 100 |
| Animation | 61 | 60 | 61 |
| List of 200 rows, 30 updates a second | 32 | 31 | 31 |
| 200 rows, each with its own 200 ms timer | 6 | 6 | 6 |
| Poll every 200 ms, same data | 6 | 6 | 6 |
| Clock set every 100 ms, value changes once a second * | 11 | 11 | 11 |

\* Measured in a later run, on a busy machine whose Chrome drew 33 to 60 frames a second.

An animation beside a timer reached 124, just over twice the frame rate, so the limit is 4 times (240 at 60 Hz). The loops under it, the fetches that take 20 and 100 ms, are caught because their data stays the same. The limit for that is 8 a second, so that an API that takes 100 ms is still noticed and a poll every 200 ms is not. A clock set ten times a second changes its value once in each window and is not reported.

Limits that follow: a loop slower than 4 renders a frame that sets a different value each time cannot be told from an animation and is not reported (on the busy machine the fetch without delay that sets a new value fell to between 162 and 270 a second, and was missed), and one that waits more than about 120 ms for the same data cannot be told from polling. A value of more than 2000 parts is not compared and counts as changed.

- **Pull API.** `__devtool.react.renders()` returns `{react: "present" | "absent" | "unrecognised" | "production", commits, storms, components}`, through `proxy exec`.
- **No React.** It says `react: "absent"` and why ("no renderer injected"). A hook shape it does not recognise (React changes it) gives `"unrecognised"` with the reason, never an empty success.

**Free and Pro.** The `flow` report folds the storm entries from the recording window into its findings, so a Pro user sees them in one place. The detection itself, and `__devtool.react.renders()`, are free.

**Basis and risk.** The hook is the integration point React publishes for its DevTools, and the one react-devtools and why-did-you-render consume. Fiber fields (`child`, `sibling`, `alternate`, `memoizedProps`, `memoizedState`, `type`) are not a versioned API. The module reads only those and `dependencies` and `tag`, guards every read, and degrades to `unrecognised` rather than guessing.

## Rules and constraints checked

- **Single delivery path.** A render storm reaches the AI as an incident, through the pipeline every other incident takes; the channel never forwards its log. `flow` is pull.
- **No silent failure.** Every cap reports its count. A stop on a proxy whose recording was lost says so. Missing React is a stated status.
- **Loopback unchanged.** No listener or bind changes.
- **Licence.** Tests use `license.NewManagerForTest` both ways. The demo build signs a demo licence with an ephemeral keypair compiled into a scratch build. The production signing key is never involved.

## Tests

- **`internal/flowhistory`.** Every detection has a positive case and a near-miss negative:
  - duplicate vs. the same URL with a different body;
  - N+1 vs. per-item ids not drawn from the list;
  - subtree vs. a 1-key subtree;
  - aggregate vs. a value of 1, and vs. a 1-element array.

  Each negative is mutation-checked against the rule it guards.
- **`internal/proxy`.** The recorder's classification (document / fetch / asset / agnt route), the caps and their counters, and Referer-based page views.
- **`internal/tools`.** The licence gate refuses unlicensed `start`/`stop`/`report`/`compare` and lets `list` through; a licensed call reaches the daemon.
- **jsdom (`make test-js`).** The storm detector against a fake renderer driving the hook:
  - both kinds of storm vs. an animation, typing, a live list, a short burst and renders under the user's hand;
  - each trigger;
  - a production build;
  - an unchanged-props render vs. a changed one;
  - wrapping an existing hook vs. installing one;
  - `absent` with no renderer.
