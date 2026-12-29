# Replay at CI scale: cheaper runs, suite export, chaos search, and checkpoints where they pay

**Date:** 2026-12-10
**Status:** Design, round 3 (review panel median 7.0; target 8.5 not met; open issues in §12a). Reference flows added after review (§1a). The CI runner (§3.1) was extended to playbooks and built on 2026-12-29; the rest is not built. Phase 0 (§11) can cancel any later phase.

**Builds on:**
- [Replay Pro](2026-12-09-replay-pro.md): record, replay, `compare`.
- The in-progress replay fixes: a failed check ends the run, redaction at record time, and the `edit` action.
- Items 5 and 7 of [Top 10 new features](2026-12-07-top10-features.md).

**Code it touches:** `internal/replaytest/` (driver, scenario, match, store, worker bundle), `internal/chromedp/`, `internal/proxy/` (body capture), `internal/proxy/scripts/`, `internal/tools/replaytest_tool.go`, `cmd/agnt/`.

## 1. Why this, when AI writes the code

A coding assistant makes code and tests cheap to write. Three costs do not fall with it:

1. **CI wall-clock.** A merge waits for the slowest e2e job, and more AI-written changes means more runs.
2. **Browser-grid parallels.** A grid session is occupied for the whole test, including backend waits, and more browsers multiply that.
3. **Backends a test depends on.** Many services, or another team's shared environment, must be up. When one is slow, flaky or down, the test fails, and nobody can fix that from their branch.

The assistant also **raises** one cost: it changes API calls daily, so recordings go stale faster (drift, §4.3).

Each feature must lower one of these, measured, in a way more code cannot. The order of this design follows value per unit of risk:

| # | Lever | Lowers | Risk |
|---|---|---|---|
| A | Replay (built): every backend call answered from the recording | 1, 3 | done |
| C | **Cheaper, CI-shaped runs:** a suite runner with exit code and JUnit, browser reuse, parallel contexts, no fixed sleeps, whole bodies | 1, 2 | low |
| E | **Existing suites:** Playwright gets agnt's recordings, drift report and redaction | 1, 2, 3 | low |
| D | **Chaos search** in replay: fault each browser-visible dependency, split and narrow on failure, confirm from the start | 3 | medium |
| G | **Multi-browser and grid lanes** | 2 | medium |
| B | **Checkpoints and speed-run**, only where a prefix is slow (live, grid, long flows), gated on measured break-even | 1, 2 | high |

**Fast undo in replay is a rerun.** After lever C, a replay run of a small app is expected to cost about 0.7s. Rerunning from step 1 is then the undo: cheap, and correct by construction. Checkpoints (B) are kept for the lanes where a rerun is expensive.

## 1a. Reference flows

Decision (user, 2026-12-10): the flows this must serve are like these. Every phase gate on a "real app" uses one of them.

**1. A delivery order system** (for example, a cookie-delivery shop):
- **The flow:** pick a store or delivery address, pick a time slot, build a box, customise, check out, pay.
- **What it stresses:**
  - a long prefix before the step under test: the speed-run case;
  - inventory, slot, delivery-quote and payment calls to separate services, some of them third parties: the chaos case;
  - writes, because placing an order cannot be undone, so live chaos needs a reset hook and recorded third parties;
  - **time:** slots and opening hours depend on the clock, so a recording made at 2 pm replays wrongly at 9 pm.
- **Chaos cases worth finding:**
  - the slot is gone at checkout;
  - inventory returns 503 mid-cart;
  - the payment is declined, or hangs;
  - the delivery quote is malformed.

**2. An in-browser editor** (for example, a design tool like Canva):
- **What it stresses:**
  - large documents, so whole bodies matter (§3.4);
  - state held in client stores, so the store adapters matter (§7.3);
  - pointer-heavy steps: drag, resize, multi-select, keyboard shortcuts;
  - autosave writes that the UI shows as saved before the server answers.

**3. A board app** (for example, a kanban tool like Trello):
- **What it stresses:**
  - drag-and-drop between lists;
  - **optimistic updates:** the card moves at once, and the server may reject it later;
  - live updates from other users, which these apps typically deliver over WebSocket.

**Gaps these flows expose, each now a requirement:**

| Gap | Today | Needed by | Phase |
|---|---|---|---|
| Pointer steps (drag, resize), keyboard shortcuts | 4 step kinds: navigate, click, input, submit | editor, board | 1 |
| Clock control: replay at the recorded time (CDP `Emulation.setVirtualTimePolicy`, or a fixed `Date` from the bundle) | none | order system | 1 |
| Optimistic-update oracle: a faulted write whose UI still shows success, or never rolls back, fails the trial (§12a item 3) | missing | board, editor autosave | 3 |
| WebSocket and SSE record and replay | HTTP only (§8) | board live updates, editor collaboration | new phase after 3, sized in Phase 0 |
| Speed-run from "box built" or "board loaded" | design only | all three | 7 |

## 2. Evidence, and what it does not show

### 2.1 Replay on a small app (2026-12-09, real Chrome, beagle-ab, 5 runs per lane)

| Backend | Live median | Replay median | Live failures |
|---|---|---|---|
| No delay | 2.04s | 2.05s | 0/5 |
| 100–400 ms per call | 2.45s | 2.08s | 0/5 |
| Every 3rd call fails | 2.15s | 1.97s | 2/5 |
| Backend stopped | fails | passes, 1.83s | n/a |

- The failed live runs each waited about 36s: a driver bug. A failed check now ends a click or input step within `AssertWait`.
- A **navigate** step still runs under the 30s session timeout (`driver.go`). That is fixed in Phase 1.
- No figure from the flaky row is used, and 5 runs is too few for a rate. Phase 0 re-measures with 30.
- Where a ~2.1s replay run goes:
  - about 0.96s starting and stopping Chrome;
  - about 0.9s of fixed post-step sleeps;
  - about 0.2s of work.

  **On passing small-app runs, startup and fixed waits dominate, not the network.**

### 2.2 Production backends (published, measured): what they do and do not say

| Shape | Value | Source |
|---|---|---|
| Distinct services per request | median 2–13, P99 14–39 | Huye et al., Meta, USENIX ATC 2023 |
| Descendant calls per RPC | ≤ 13 for half of methods | Seemakhupt et al., Google, SOSP 2023 |
| Per-call latency | p50 ≈ 10 ms; median method's p99 ≈ 225 ms | Google, SOSP 2023 |
| Per-call errors | 1.9% of RPCs; ≈ 1% excluding cancellations | Google, SOSP 2023 |
| Large-test flakiness | 14% of large tests vs 0.5% of small | Listfield, Google Testing Blog, 2017 |

What these figures are:
- **They are backend-internal:** fan-out behind a gateway, and RPC errors before retries. A browser usually sees a few origins and fewer errors. Browser-visible counts and rates are not measured here.
- Classified flaky-test studies put network and external causes at about 5–13% of flakes (Luo FSE 2014; Romano ICSE 2021; Gruber ICST 2021). They cluster (Parry et al. 2025).
- **The claim is narrow:** backend failures are the class replay removes, and the class a team cannot fix from its branch. Not most flakes.
- **Not yet measured, and measured in Phase 0:** the share of a real suite's grid session time spent waiting on browser-visible backend calls. Lever G's value rests on it.

## 3. Cheaper, CI-shaped runs (lever C)

### 3.1 One CI runner for replays and playbooks

*(Extended 2026-12-29. It replaces the `agnt replaytest run` command first designed here. User documentation: `docs/ci.md`.)*

**Command:** `agnt ci run [--json]`, in the project directory. A recorded **replay** checks the front end against recorded answers. A **playbook** (`internal/mocks`) checks the back end against a mocked provider that misbehaves. A build job wants one command, one exit code and one report for both.

**What runs is named in the approved `.agnt.kdl`,** never on the command line, so a build cannot silently test less than the project says:

```kdl
ci {
    scripts "app"                       // declared scripts to start, in this order
    app "http://127.0.0.1:4310"         // default: the mocks block's app
    ready "/healthz"                    // default "/"
    ready-timeout 60                    // seconds
    playbooks {
        webhook-late seed=1
        payment-ok-email-down seed=1 service="stripe"
    }
    replays "checkout"
}
```

A playbook without a seed gets seed 1, so every build plays the same story. A name listed twice, an unknown property and a script that is not declared are refused when the file is read.

**A run, in order:**

1. Load the approved config. One that is missing, new or changed ends the run: `agnt allow` is a step of the build job, written where a reviewer sees it.
2. Check the licence once (`docs/design/2026-12-16-app-coverage-map.md`, "CI licence").
3. Refuse an app address that already answers. A leftover server would be tested in place of this build.
4. Start a private daemon inside the command, on a socket in a new temporary directory. Mock addresses, faults and scripts therefore never come from, or reach, a developer's session.
5. Start the mocks, then the scripts, which get the mock addresses in their environment. Wait until the app answers below 500, or a script dies, or the time is up.
6. Run the playbooks one after another through the daemon's `MOCKS RUN` and `MOCKS REPORT`. Then run the replays in this process, one after another, through `replaytest.Store.Replay`: the path the MCP tool uses.
7. Stop the daemon and what it started. Write the reports.

One item that cannot run does not stop the others: the build shows every problem at once.

**Exit codes** are those of `agnt crawl run`. When several apply, the first in this table wins:

| Exit | Meaning |
|---|---|
| 2 | Could not run: config, licence, mocks, app or browser, or a playbook that could not run |
| 1 | A check failed |
| 3 | Incomplete: nothing selected, a check that was not made, a run cut short, a replay with nothing to compare against |
| 0 | Every selected item ran to its end, and every check that applies was made and passed |

0 is given only by proof, never by the absence of a failure. An outcome the runner does not know is a 2. The cases that would otherwise pass quietly:

- **A playbook check marked `not_checked`** is a 3, unless the playbook says it does not apply to this app.
- **A replay step without a DOM baseline** compares against nothing. The MCP tool then records one; the runner never writes to a scenario, and says to replay it once and commit the file.
- **A mock that did not start as declared** ends the run with a 2: the app would call the real service.
- **A script or stylesheet the build does not serve** fails the replay, since the recorded page can keep its text without it.
- **A replay without steps** tests nothing.
- **A recording the page no longer asks for** fails the replay (`FailOnUnused`), since part of the recorded flow went untested.

**The report** is kept in `.agnt/ci/runs/<id>/`, which a job uploads as an artifact: `junit.xml`, `report.json`, the full report of each replay, and the output of each script. agnt writes the JUnit itself. In it, each playbook and each replay is a test suite and each check a test case. A check that was not made is an `<error>`, not `<skipped>`, because viewers paint skipped tests green while the job is red. Reports are written for a run that could not start, too.

**Not in this version,** because the proof does not need them: parallel contexts (§3.2), dropping the fixed waits (§3.3), whole bodies beyond what the recorder keeps today (§3.4), fuzz presets, credentials for replays, and the drift report (§4.3).

### 3.2 One browser per suite, parallel contexts

- Chrome launches once per suite run. Each scenario gets a fresh **browser context** (CDP `Target.createBrowserContext`): isolated cookies, storage, cache and service workers.
- Up to N contexts run in parallel. N defaults to booked cores minus one.
- **Per-context timeout:** a hung context is closed at its scenario's cap. A browser crash fails the scenarios in flight, marks them `browser-crash` (not failures of the app), restarts the browser and continues.
- **Baselines:** `RunSeed` today fills missing DOM signatures into the scenario it is given. In parallel runs each context works on its own copy. Baselines are written once, at the end, by the runner, and only from a passing serial run (`--baseline`).
- **Isolation tests:** a run writes localStorage, IndexedDB, a cookie, a cache entry and a service worker; the next context sees none of them.

### 3.3 No fixed sleeps in replay

- `runStep` already polls assertions and the DOM signature (`AssertWait`). In replay, the fixed 300 ms sleep is dropped for every step that has a signature or assertions. The polling is the settle.
- Steps with neither keep the sleep and are listed.
- Live runs keep the sleep.
- No step-to-call attribution is needed for this.
- Navigate gets the same `AssertWait` bound as click and input.

### 3.4 Whole bodies

- **Today:** the proxy keeps 10 KB of a same-origin body (`maxRecordedBody`) and the page 32 KB of a cross-origin one (`MaxReplayCaptureBody`). An app parsing cut JSON usually rejects it, and most real list responses exceed 10 KB.
- **New:** during a replay recording only, bodies are captured whole up to a cap of 5 MB per body and 50 MB per scenario. They are stored as scenario blobs, and redaction runs on them before writing.
- A body over the cap is still marked `Truncated` and listed by `stop`. The live traffic log keeps its 10 KB cap.

### 3.5 Done-when (Phase 1)

On the small app, over 30 runs: replay median ≤ 0.7s per run, browser setup ≤ 0.2s per run, pass rate unchanged, isolation tests green.

A 20-scenario suite with 4 contexts finishes in ≤ 35% of serial wall-clock.

On a recorded app with list responses over 10 KB, replay passes where it fails today.

**These targets are re-derived from Phase 0's re-measurement before Phase 1 starts.**

**Re-derived 2026-12-29.** Phase 0 (§12b) measured how long a browser takes to start. It did not repeat the 30-run replay median, so 2.05s from 5 runs (§2.1) is still the only figure for a whole replay, and no new median is claimed here.

| Per replay | New browser to page loaded | Can 0.7s be met? |
|---|---|---|
| Full Chrome, a new browser each time (today) | 801 ms | No. The start alone is over it |
| Full Chrome, a new context in one browser | 232 ms | Only without the fixed waits as well (about 900 ms in §2.1) |
| headless-shell, a new browser each time | 200 ms | Only without the fixed waits as well |

- **"Browser setup ≤ 0.2s" is dropped.** Full Chrome needs 232 ms at best. The target is ≤ 0.25s with a reused browser, or with headless-shell.
- **The 0.7s and 35% targets belong to §3.2 and §3.3.** They are judged when those are built, against a 30-run median taken first.
- **The runner's own gate is correctness:** one app, five playbooks and one replay, ten runs on fresh GitHub runners without a false failure, and a planted defect that makes the command exit 1. Each report carries `duration_ms`, which gives §3.2 its first figures from a CI machine.

## 4. Existing suites and drift (lever E)

### 4.1 What Playwright already has, and what agnt adds

Playwright can already replay HAR files (`routeFromHAR`) and mock routes (`page.route`). agnt does not replace that. It adds:
- **Recording from a real session in the developer's browser,** through agnt's proxy, with no test script written first.
- **Deterministic redaction before anything is written,** with counts per kind.
- **The coding assistant's edit path** (`edit` variants).
- **A drift report** (§4.3) that `routeFromHAR` does not give.

### 4.2 Export

- `agnt replaytest export <name> --format har` writes a HAR that `routeFromHAR` accepts, built from the redacted scenario, so suites use Playwright's own documented replay.
- A small Playwright fixture reports drift against that HAR.
- **Not covered:** service workers, web workers and Playwright's `request` context bypass page routing. The export says so.
- Exported recordings carry the same redaction. `stop` refuses to export a scenario recorded with built-in redaction off.

### 4.3 Drift

**Request drift.** Every replay, and the Playwright fixture, reports:
- unrecorded calls: the app made a call the recording does not have;
- unused recordings.

**Response drift.**
- `compare --live` (exists) also records each live JSON response's **shape**: key paths and value types, never values. It reports changed shapes against the recording.
- A backend that changes a field under the same request is caught here, and not by request drift.

**Re-recording** is not automatic. Drift above 0 fails `agnt replaytest run --drift-fails` if the team opts in, and names the scenarios to re-record.

When a coding assistant asks agnt about a diff, agnt lists the recordings whose request paths appear in the changed code, by path string match. This is a hint, and labelled as one.

## 5. Chaos search in replay (lever D)

### 5.1 Dependencies, faults and the space

**Dependency:** a browser-visible route group:
- an origin (`MatchKey.Origin`, for cross-origin calls);
- or a path prefix on the app's own origin, 2 segments by default.

Users can name groups in `.agnt.kdl`. agnt cannot see services behind a gateway, so a fault models "this route group fails, as the browser sees it".

A **group-level fault** applies to every recording in the group, for the whole run, starting at a chosen step. "Neighbouring groups" means groups whose recordings were called in the same step.

| Fault | Stored as an `edit` op |
|---|---|
| 500, 503 | `set_status` (exists) |
| empty `[]` / `{}` | `set` (exists) |
| network error (fetch rejects, XHR `onerror`) | `network_error {recording}` (new) |
| slow +N ms | `delay {recording, ms}` (new) |
| hang | `hang {recording}` (new): no answer, ever |
| malformed | `truncate {recording, bytes}` (new) |

- **Timeouts:** a hang is judged by the app's own timeout, read from `.agnt.kdl` (`chaos.app_timeout`). The step cap is raised to that value plus 1s for that trial only. With no value set, hang trials are skipped and listed.
- **Space:** groups × faults × start steps, limited to groups called at or after the start step. Start steps come from the order of first use in the recorded run, which needs no per-call attribution.

### 5.2 The oracle

Rules are checked in this order:

1. **Handled:** a project-declared error selector (`chaos.error_ui`, e.g. `[role=alert]`) is present at the step where the fault first applies. Later steps that cannot run are then **expected**, and the trial ends there as Handled.
2. **Fail:** any of:
   - an uncaught error or unhandled rejection, collected from **every** document of the run, not only the last (the collector is re-read before each navigation);
   - a blank body;
   - a declared loading selector (`chaos.loading_ui`) still present at the cap;
   - a step that cannot run with no error UI shown.
3. **Pass:** all assertions pass.

Without `chaos.error_ui`, the sweep reports Fail and Pass only, and says the oracle is incomplete. The driver gains a **continue-after-handled** mode for chaos runs: today `RunSeed` stops at the first failed step.

### 5.3 Search, with rerun as the undo

1. **Sweep:** each trial runs the whole scenario from step 1 in a fresh context, with the fault applied from its start step. At about 0.7s per run, the default budget (200 runs or 15 minutes) covers about 200 trials. The report states coverage: trials run of trials in the space.
2. **Group** failures by signature: the failing rule, plus the error fingerprint.
3. **Split on failure:** for each signature, try the same fault on the neighbouring groups, and on adjacent start steps. Narrow multi-fault failures with ddmin (Zeller & Hildebrandt 2002).
4. **Confirm:** rerun each minimal failure 3 times. A finding that does not reproduce every time is reported as flaky, not published as a bug.
5. **Output:** each confirmed minimal failure is saved through `edit` as a named variant holding the start step and fault ops, so it replays the fault itself. The coding assistant picks branches to deepen, and `explore` hands them to subagents.

Checkpoints are not used in replay chaos. If Phase 0 finds real scenarios whose replay runs exceed 5s, Phase 7 may add them, gated on §7.5.

## 6. Multi-browser and grid lanes (lever G)

### 6.1 Multi-browser

- **Driver interface:** chromedp (today, Chrome), plus WebDriver BiDi (a W3C working draft, shipped in Chrome and Firefox). In BiDi the bundle is injected with `script.addPreloadScript`.
- **Safari and real devices:** they need WebDriver Classic, which has no preload script. Phase 0 checks whether a replay-only serving mode (§6.2) can inject the bundle into HTML for them.
- **Not claimed:** identical rendering across browsers. Replay removes the backend from the comparison.

### 6.2 Grid lane

- **No dev proxy reaches the grid.** agnt's dev proxy carries instrumentation and a page-exec channel. Instead, a **replay-only server** is used. It serves the app's static assets and injects the replay bundle into HTML, and it has no control channel, no exec and no agent input. Like `agnt publish serve`, it is bound to loopback and is reachable only through the vendor's tunnel for the run.
- **What crosses to the vendor:** recorded response bodies, and they appear in the vendor's videos and logs.
  - A recording made against a declared **non-production environment with test users** (§9.0) goes to the grid with no extra step.
  - A recording from any other environment needs `--allow-recorded-data`, which the report echoes. Redaction removes credentials, not business data.
- **Phase 0 kill-checks, with thresholds:**
  - the vendor's terms permit the tunnel (yes or no);
  - session start ≤ 30% of a median suite test's length;
  - the browser-visible backend wait share of a real suite's session time is ≥ 20%.

  Any miss cancels Phase 6.

## 7. Checkpoints and speed-run (lever B), for the lanes where reruns are expensive

### 7.1 Scope

Checkpoints are built only if both hold:
- Phase 0 or Phase 6 shows a lane, live or grid, where a scenario's prefix costs ≥ 3s;
- and the break-even (§7.5) holds there.

Otherwise this section stays a design.

### 7.2 Layers and restore

| Layer | Captured from | Restored by |
|---|---|---|
| Route | `location` | final navigation |
| Cookies | the context's jar (`Storage.getCookies`; BiDi `storage.getCookies`) | `Storage.setCookies` / BiDi `storage.setCookie` before navigation |
| Web storage, IndexedDB | page script, IndexedDB up to 5 MB | a bootstrap document the driver serves itself (CDP `Fetch.fulfillRequest`) on the app's origin, with no app code; it writes storage and **awaits IndexedDB transaction completion** |
| Service workers | not captured | unregistered in the bootstrap document before navigation, so none intercepts the restore |
| App store | adapter (§7.3) | adapter |
| Replay cursor | consumed recordings and hits | the worker. A request made during boot that matches a recording consumed in the prefix is answered again from the prefix, and counted. |
| Fingerprint | URL, `DOMSignature`, a **hash** of form control values, storage key names, store hash, cursor | verify only |

The fingerprint never stores raw form values or storage values, only hashes and key names.

### 7.3 Store adapters

Decision (user, 2026-12-10): use the app's existing global hook when there is one, and add testing code for apps that need it.

**Option 1: an existing global.** The app names it in `.agnt.kdl`, for example `replaytest { store "zustand" global="__APP_STORE__" }`.
- agnt never guesses a global or searches the heap.
- It uses only the library's documented API:
  - Zustand: `getState`, and `setState` merging JSON-safe keys, never replacing function-valued keys;
  - Pinia: `state.value`;
  - TanStack Query: `dehydrate` and `hydrate`;
  - Redux: `getState`, for capture only.
- Restore happens after boot, which can race route guards. Verify and confirmation (§7.4) catch it, and the step is marked lossy.

**Option 2: testing code at store creation.** For apps with no global, a lossy post-boot restore, or Redux:
- Redux: `agnt.reduxEnhancer()` in `configureStore({ enhancers })` supplies the snapshot as preloaded state. A live Redux store's reducer cannot be replaced through its documented API.
- Zustand: a middleware.
- Pinia: a plugin added with `pinia.use()` before `app.mount()`.
- TanStack Query: `hydrate` before render.
- Anything else: `agnt.registerCheckpoint({ save, restore })`.

**Rules:**
- No writing React component state through the DevTools hook (an internal interface).
- Component-only state is not restored. Those steps are lossy.

### 7.4 Verify, invalidate, confirm

- **Verify:** every fingerprint field must match. A mismatch makes the step lossy; that run restarts from step 1, and the report says so.
- **Invalidation key:** scenario content hash, bundle version, redaction rules hash, and the app's entry HTML plus script contents hash. Contents, not URLs, so a dev server with unhashed URLs still invalidates.
- **Confirmation per consumer:** the first time each scenario uses a checkpoint (each `from:` consumer, §7.5), its suffix runs both from the restore and from step 1. Outcomes and DOM signatures must match. Agreement for one consumer says nothing about another.

### 7.5 Speed-run and break-even

A scenario may declare `from: "checkout-prefix@6"`.

```
today:     M × (prefix + suffix)
speed-run: prefix + capture + M × (restore + verify + suffix)
           + Σ confirmations (one prefix + suffix per consumer, once per invalidation)
           + lossy fallbacks (a full rerun each)
pays when: (M − 1) × prefix > capture + M × (restore + verify) + confirmations + fallbacks
```

**Gate:** measured on 3 apps in the target lane. Speed-run ships in a lane only if it saves ≥ 30% of suite time there, with identical outcomes.

**Persistence.** With a coding assistant committing daily, the invalidation key changes on most CI runs. So in CI, checkpoints live **in memory for one suite run**: capture once, use M times, discard. Disk persistence exists only for local reruns, under §9.1.

### 7.6 Live mode

- Server state must match the checkpoint. The app declares a **reset hook** (§9.3) that restores server state and establishes the session itself, for example by seeding a test user and issuing its cookie.
- In a declared test environment (§9.0), a checkpoint may keep the test user's session, and a live restore may reuse it. If the server rejects it, the hook signs the test user in again.
- Outside a test environment, a live restore never uses credentials from a checkpoint.
- Without a trusted hook, live speed-run and live chaos are refused before navigation.
- **Third parties in live mode** (payments, mail, anything outside the app's own origins) are always answered from the recording. A reset hook cannot undo a third-party write, so none is ever made.

## 8. What this is not

- Not undo for server state. Replay has none; live mode needs a trusted hook, and third parties stay recorded.
- Not a fix for flakes caused by test code (async waits, order dependence), which are most flakes in the literature.
- Not a substitute for the real services: drift (§4.3) and live `compare` keep recordings honest.
- **HTTP only.** WebSocket and SSE data cannot be answered or faulted, and steps relying on it are reported. Steps are the four kinds in `scenario.go`.

## 9. Security

### 9.0 Proportionate by environment

Decision (user, 2026-12-10): teams that test with test users in non-production environments should not pay for controls meant for production data. A recording is classed by where it was made:

- **Test environment:** declared in `.agnt.kdl`, e.g. `replaytest { environment "staging" kind="test" hosts="staging.example.com" }`. The recording's base URL and cross-origin hosts must all be declared hosts or loopback. For recordings classed this way:
  - built-in redaction still runs, because it is cheap and keeps third-party keys out of git, but test-user session cookies and tokens may be kept with `keep "session"`;
  - export and grid use need no flags;
  - checkpoints may persist with the test user's session;
  - HTTP hooks to declared hosts run without a per-host confirmation.
- **Anything else,** including undeclared hosts: everything in §9.1–9.4 applies as written.

What does not relax, in any environment:
- command-hook approval, because that is code execution, not data;
- the grid server's lack of a control channel;
- refusing to export a recording made with built-in redaction off, unless it is a test-environment recording.

### 9.1 What is written, and where (outside a test environment)

- Recordings are redacted before writing. When `.agnt.kdl` turns built-in redaction off, agnt:
  - writes the recording only with the existing loud warning;
  - **refuses to export it** (§4.2);
  - **refuses to use it on a grid** (§6.2);
  - **refuses to persist checkpoints from it**.
- Outside a test environment, checkpoints persist to disk only for local reruns, only from replay runs of a scenario recorded with redaction on. A second redaction pass that changes anything discards them.
- Files are owner-only (0600) in a git-ignored directory; agnt adds the rule and warns if the directory is tracked.
- Expiry (7 days) is enforced on read. A checkpoint restores only into a context agnt created.

### 9.2 Store hooks

- Testing-code adapters (§7.3 option 2) read a one-shot value that agnt's preload script defines on a `Symbol` key before app code runs. The adapter deletes it on first read.
- Outside an agnt run the value is absent, and the adapter does nothing. Its production export is a no-op.
- A global the app already exposes (option 1) is the app's own exposure. agnt adds none, and touches it only inside a run it started.

### 9.3 Reset and seed hooks

- **HTTP hooks** are loopback-only by default. A declared test-environment host (§9.0) is allowed by that declaration. Any other host needs an allow entry and a first-run confirmation.
- **Command hooks** are code execution from a repo file that a cloned repo or the coding assistant can write.
  - A command hook runs only after **the user** approves it with `agnt hooks approve`, a CLI command the MCP tool cannot call. The coding assistant therefore cannot approve its own hook.
  - The approval is stored in the user's own config outside the repo. It is keyed by a hash of the command **and of every repo file it names** (the script it runs, and package.json for `npm run`). A change to any of them needs approval again.
- In CI, hooks run only with an explicit `--allow-hooks` flag on the CI's own command line.
- A refused hook refuses the trial before navigation.

### 9.4 Grid

- The replay-only server (§6.2) has no control channel, exec or agent input, and is reachable only through the tunnel, for the run.
- Recorded data reaches the vendor freely from a test environment (§9.0), and otherwise only with `--allow-recorded-data`.
- No checkpoint credentials ever reach a grid session.

## 10. Scenario and config changes

All additive; older scenarios stay valid.
- **Scenario:** `Scenario.from`, `environment` (the class it was recorded in); the `network_error`, `delay`, `hang` and `truncate` edit ops; whole-body blobs.
- **`.agnt.kdl` `replaytest` keys:** `environment` (name, kind, hosts, `keep "session"`), `chaos.error_ui`, `chaos.loading_ui`, `chaos.app_timeout`, route-group names, `store`, hooks.

## 11. Phases

| Phase | Scope | Gate (numbers measured; 30 runs unless stated) |
|---|---|---|
| 0 | Re-measure §2.1 after the fail-fast fix; run the 23-endpoint benchmark; measure backend wait share on one real suite; grid checks (§6.2); BiDi spike on Firefox; Safari injection check | Every check yields a number against its threshold (§6.2), or a yes/no. Phase 1's targets are re-derived from the result |
| 1 | §3: CI runner and JUnit (§3.1, built), browser reuse, parallel contexts, no fixed sleeps in replay, navigate bound, whole bodies | §3.5 |
| 2 | §4: HAR export, drift report (request and response shape), Playwright fixture | A ≥ 10-test Playwright suite passes with the backend stopped, using exported HARs; an injected request change and an injected response-field change are each reported |
| 3 | §5: chaos sweep, oracle, new fault ops, continue-after-handled, split, ddmin, confirm | On the benchmark: every seeded handling bug found in budget, 0 non-reproducing findings published. On one real app with ≥ 8 route groups: completes in budget and reports coverage |
| 4 | §6.1: BiDi driver | The same scenario passes in Chrome and Firefox via BiDi |
| 5 | Safari via the replay-only server, if Phase 0 said yes | One scenario passes on Safari |
| 6 | §6.2: grid lane, if Phase 0's checks passed | Vendor-measured session seconds for a suite fall ≥ 25% versus live, with no pass-rate change |
| 7 | §7: checkpoints, adapters, speed-run, in the lanes where §7.1 holds | §7.5 break-even gate; ≥ 90% of steps non-lossy on 3 named apps; every injected lossiness caught |
| 8 | §7.6 and §9.3: live hooks, live speed-run, live chaos | Refuses without an approved hook; never reruns a write step without a reset; an approval survives only unchanged hashes; third parties are never called live |

All of this is Pro (`advanced_testing`). `list` and `show` stay free.

## 12. Decisions for the user

1. ~~Store adapters.~~ Decided 2026-12-10: use an existing global hook when present; add testing code when needed.
2. Is the default chaos budget of 200 runs or 15 minutes right?
3. ~~Playwright export before speed-run.~~ Decided 2026-12-10: yes (Phase 2, ahead of checkpoints in Phase 7).
4. ~~Security strictness.~~ Decided 2026-12-10: proportionate by environment (§9.0); test environments with test users take the light path.
5. ~~Checkpoints to Phase 7.~~ Decided 2026-12-10: yes, behind the measured break-even. Reference flows in §1a.

## 12a. Open issues from review round 3 (panel median 7.0 of a 8.5 target)

These must be resolved before the phase they block starts:

1. **HAR export (Phase 2).** A scenario stores templated paths (`:id`, `:jwt`), query key names (and, since §12a.3, redacted query values), and a request body signature, not the body. A HAR for `routeFromHAR` needs concrete URLs and bodies.
   - Fix: keep the concrete URL, query and request body per recording at record time, after redaction.
   - Or: drop HAR and export a small Playwright route handler that uses agnt's own matcher.
2. **Step attribution (Phase 3).** "Start steps" and "neighbouring groups" need each call linked to a step. Today neither `Step` nor `Recording` has the link, so §5.1's claim that none is needed is wrong. Recording must stamp calls with the active step, or chaos faults from step 1 only.
3. **Oracle gaps (Phase 3):**
   - A faulted write (POST, PUT, DELETE) whose UI still shows success passes every rule. Add: a faulted write must show error UI or the trial fails.
   - An alert already on screen must not mark a crash as Handled; check uncaught errors first.
   - `__rt_errors` resets per document, so errors must be drained before every document change, including clicks that navigate.
4. **Whole bodies (Phase 1).** *Partly resolved (dogfood item 4): the proxy's replay recording keeps decoded bodies up to 2 MB each, 8 MB in all; they still live in `Scenario.Blobs`.* 50 MB in `Scenario.Blobs` inside the scenario JSON would bloat git and be re-injected per document. Store large bodies as separate content-addressed files and serve them from the worker on demand.
5. **Settle (Phase 1).** Dropping the 300 ms sleep is unsafe when a `present` assertion already holds before the action, and for baseline capture. Keep the sleep for those steps, and bound the implicit first navigation and `WaitReady` too.
6. **Confirmation cost in CI (Phase 7).** With in-memory checkpoints per suite run, confirming every consumer every run costs M full runs, so speed-run cannot pay in CI as written. Confirm once per invalidation key and cache that verdict, not the checkpoint.
7. **Test-environment trust (§9.0).** `.agnt.kdl` is a repo file a cloned repo or assistant can edit. Declaring a production host `kind="test"` must need the same out-of-repo user approval as command hooks; the relaxed rules then apply. CI `--allow-hooks` likewise needs a pinned hash, not a bare flag.
8. **Live third parties (§7.6).** *Changed by dogfood item 1: in a browser agnt drives, replay now intercepts every request over CDP Fetch, form posts and navigations included; the in-page shim remains only for browsers agnt does not drive.* An in-page shim cannot stop form posts, redirects or worker traffic to third parties. Live mode needs the proxy to block undeclared third-party origins, and it must say what it cannot block.
9. **CI front end (Phase 1).** *Resolved (dogfood item 1): documents are recorded and served, and `base_url` points static assets at a static server.* Replay still loads HTML and scripts from `Scenario.BaseURL`. CI needs a `--base-url` and a documented way to serve the built front end.
10. **Grid thresholds (Phase 0 and 6).** A wait share ≥ 20% cannot meet a ≥ 25% session-seconds gate. Measure removable wait on the critical path, and align the two thresholds.
11. **Re-recording.** This is the cost the assistant raises, and no lever lowers it. A scheduled live re-record into a branch, with a diff for review, is the candidate.
12. **Dates computed from the clock (Phase 1).** A page that derives a plain date from today (a start-of-week variable, a "this month" filter) sends another value on every day it is replayed, and the request no longer matches. Plain dates are not made volatile: a date a user typed must stay exact, and the two cannot be told apart by shape. This needs clock control in the replay lane:
    - Cheapest: install, with `Page.addScriptToEvaluateOnNewDocument` before any app script, a `Date` that runs from the recording's start time (now − real start + recorded start), and set `Emulation.setTimezoneOverride` to the recording's zone. It needs the recording to keep the page's start time and zone (the page's `timeOrigin` and `Intl.DateTimeFormat().resolvedOptions().timeZone` at the first document; `recorded_at` has only seconds and no zone), and `performance.now()` left alone. It covers `Date.now()`, `new Date()` and `Intl` formatting; not workers (each needs the same script via `Target.setAutoAttach`) or a date from the server.
    - `Emulation.setVirtualTimePolicy` pins time harder but pauses timers until the page is idle, which changes how the page runs and cannot be used in the live lane; not worth it for this.
    - The live lane keeps the real clock: the backend's is real.

### 12a.1 Defects from dogfooding on a Next.js 15 app (2026-12-10), all resolved

Recording and replaying a sign-in and a create form on a real Next.js 15 app (strict CSP, gzip everywhere, next-auth dev credentials) found ten defects. Each is fixed and tested; items 1-4 and 8 also by `TestE2E_ReplayFetch_StrictCSPGzipFormsAndCSRF` (real Chrome).

1. **Transport.** The CSP `worker-src 'self'` blocked the blob worker and every replayed fetch hung. Replay now answers over CDP `Fetch.fulfillRequest`, documents included; static assets continue live or to `base_url`; an unmatched request gets 599 and fails the run by name. `Page.setBypassCSP` was not needed. Two Chrome behaviours found on the way: a 599 needs an explicit reason phrase or `fulfillRequest` is refused, and continuing a request to another origin (for `base_url`) left it paused on Chrome for Testing 159, so the driver fetches static assets itself. The in-page bundle's `ask()` fails within 10s, or at once when the worker cannot start.
2. **Submit.** A click on a submit button recorded a click and a submit, replayed as `form.submit()` (no submit event, React's handler never ran). It is one step naming the button; replay clicks it, or calls `requestSubmit()`.
3. **Order.** The 300ms input debounce recorded a typed value after the click that followed it, and the proxy stamped events by batch arrival. The page stamps events (`timeOrigin + now()`, a sequence) and flushes pending inputs on click and submit; steps sort by the stamp.
4. **Bodies.** The traffic log's `[content-encoded gzip body not captured]` placeholder was stored as the response. The proxy's replay recording decodes gzip/br/deflate/zstd; an undecodable body is unreplayable and `stop` lists it.
5. **Scope.** Static chunks were recorded and filled the truncated list; documents were not recorded. Documents and API/RSC calls are recorded, statics counted only.
6. **Selectors.** Test ids, then role and accessible name, then a stable id; generated ids (`_r_1_`, `radix-…`, `:r0:`) are skipped.
7. **Templating.** `/api/conversations` became `/api/:id`. Only id-like segments are templated; scenarios saved at version 1 keep the old rule.
8. **Form bodies.** Requests matched on a body hash, so the redacted CSRF token never matched. Bodies are stored redacted and matched by content, placeholders as wildcards.
9. **compare** reported a speedup against a lane that failed every run. It now reports `no_valid_comparison` with the counts.
10. **Report.** A replay that errored left the previous passing report. It saves a report with the error, or clears it when the scenario cannot load.

**Second round (the same app: sign-in, a create form, an editor save, a chat turn).** Every compare had `no_valid_comparison`: the live lane failed 3/3 at step 1, and the replay lane failed on a textarea, a prefetch or the DOM hash. The start-at-first-document and in-page field clearing fixes came first; the rest are fixed below and tested, items 11-14 also by `TestE2E_ReplayFetch_DynamicListsVolatileBodiesPrefetchAndNav` (real Chrome, strict CSP, backend down, compare 3+3).

11. **DOM signature.** An exact blake3 of the body failed every page whose DOM varies per load. The replay lane failed too, with identical responses served, so client-side variance alone was enough. A step now keeps a structural skeleton: landmarks, headings, form controls, buttons, links and test ids in landmark context. List items are collapsed and digits folded. It passes at Dice similarity 0.9 (`dom_similarity`), or with one token changed. A missing landmark or form control always fails. The baseline is taken once two reads agree. Lost: list-item text, one changed element, and wrapper-only changes; assertions stay exact. Legacy hashes are replaced on the next baseline run.
12. **Volatile bodies.** The editor save's client `lastEditedAt` never matched. ISO timestamps with a zone, epoch numbers in time-named fields, and UUIDs or nonces in id-named fields now match by shape. `ignore_body_fields` (edit `set_ignore_body_fields`) names more. Ties keep the recorded order. The in-page worker bundle still matches on the body hash.
13. **Prefetch.** Next's `/admin?_rsc` prefetch was unmatched and fatal. A request with resource type Prefetch, `Sec-Purpose`/`Purpose: prefetch`, or `Next-Router-Prefetch` gets an empty 204 and a note. Next 15.5's source shows it sends `Next-Router-Prefetch` only for a `<Link>`'s auto prefetch and under the segment cache. Full prefetches (`prefetch={true}`, `router.prefetch()`, which hover-intent prefetching uses) carry no header and still fail when unrecorded.
14. **Selectors.** Nav buttons and card titles were recorded as `nth-of-type` paths. A click now carries a replay selector, `nav >> role=button[name="Build"]` or `main >> text="Noir"`, which the driver resolves with the same `resolveReplaySelector` from `utils.js`. A card clicked on its padding, with no short text, still gets a path.
15. **Messages.** `record` with no page connected now says that cross-origin capture is off and why, and gives the steps: cancel, load or reload, record again. `stop` and `cancel` say that the switch is still set, why, and what it does until it expires.
16. **Sandbox.** Hosts that restrict unprivileged user namespaces (Ubuntu 24.04 and runners built from it) cannot start sandboxed Chrome. This is documented with the `chrome_no_sandbox` opt-in.

### 12a.2 Defects from dogfooding on a GraphQL app (2026-12-10)

Recording three flows on a GraphQL app behind a Bearer token found nine more. Items 1-6 are fixed and tested, also by `TestE2E_ReplayGraphQL_AbortsAuthLabelsAndBaselines` (real Chrome, a synthetic GraphQL app, backend down for the last replay). Item 9 is open (§12a item 12).

1. **Canceled requests.** The page aborted a query and resent it with other variables. The proxy drops a call the client canceled (now counted, `recorded.canceled`), and replay answered the first one at once with a 599, failing the run. An unmatched request is now held for 1.5s; if the page cancels it (CDP `Network.loadingFailed` with `canceled`, from the Network domain chromedp enables), it is a note. Holding is what makes the cancel observable: answered at once, the page's later abort has nothing to cancel. Recording aborted calls as such was not needed.
2. **Baselines from failed runs.** `RunSeed` saved the skeletons of a run that had already failed, and healthy runs then scored 0.00 against a broken page. Only a run that passes keeps them (`keepBaselines`); a failed one reports `baseline_withheld`.
3. **Live lane sign-in.** compare's live lane could not authenticate. `headers`/`header_env` (sent only to the app's origin and `header_origins`), `cookies` and a Playwright `storage_state`, applied before the first navigation; never saved, redacted from results. A navigation answered 401/403 says so.
4. **Miss messages.** "No recording matches" named only `POST /graphql`. It now names the GraphQL operation and the variables that differ from the closest recording of it (field paths, never values), or the top differing JSON fields; `show` labels GraphQL recordings `op=<operation>`, which `edit` takes.
5. **Input selectors.** Fields with a `<label for>` and a React-generated id were typed by `nth-of-type` path. A typed field now gets `role=textbox[name="<label>"]` (also `combobox`, `checkbox`, `radio`) after a test id and a `name` attribute.
6. **Test ids with ids.** Rows' test ids embedded UUIDs, so adding a row changed the skeleton. UUIDs and digit or opaque-id segments in a test id fold to `:id`.
7. **Hit counts.** Replay consumed a recording after its recorded hits and then missed, while the docs said the first match answers. Hits are used in order, and the last keeps answering.
8. **Small items.** `chrome_path` / `AGNT_CHROME`; `record`'s required `directory` documented; store files `0600`, directory `0700`.
9. **Dates from the clock.** A start-of-week date computed from today changes every week. Not fixed: plain dates stay exact (a typed date must not match any date); this needs clock control (§12a item 12).

### 12a.3 Defects from dogfooding on a WordPress plugin's admin (2026-12-10)

Recording a plugin's settings pages and a logged-in REST/admin-ajax flow found nine defects. Items 1-5 and 8-9 are covered end to end by `TestE2E_ReplayWordPressLikeLoggedInFlow` (real Chrome, a synthetic wp-like server: login POST and 302, an inline `wpApiSettings` with an escaped REST root and nonce, REST with `X-WP-Nonce`, admin-ajax `?action=a`/`?action=b`, a settings POST and 302; recorded with no pauses, replayed with the backend stopped, compared 3+3 with the live lane signing in by its own steps).

1. **Steps lost on navigation.** Interactions went out in batches of 10 a second; a click that followed a link or posted a form unloaded the page first, so the step that left each page was never recorded, and a replay tested only the first page. The page now sends its queue at once as beacons (`navigator.sendBeacon`, else a `keepalive` fetch) to the proxy's `/__devtool_beacon` on a submit, on a click in a link or a submit button, and on `pagehide`. Events keep their page stamp, so ordering across documents holds. A batch the socket refused is re-queued instead of dropped.
2. **Inline-script URLs.** `wp_localize_script` writes the REST root as `http:\/\/host\/wp-json\/`; the proxy rewrote attributes only, so the admin called the site directly (another origin, no cookies, nothing recorded). The target origin is now rewritten inside inline scripts, plain and `\/`-escaped, at URL boundaries. This reverses part of an earlier decision (2bb7a7e5) not to touch script text; that decision was about replacing a bare host anywhere, which still does not happen. A CSP with script hash sources pins the exact text, so such pages are left alone and an `inline_script_urls_not_rewritten` diagnostic says so.
3. **Unused recordings.** A replay that loaded only the first page passed. Runs now list `unused_recordings`, notes and replies say how many and how many pages, and `fail_on_unused` makes it a failure.
4. **GET query values.** admin-ajax calls with different `action`s shared a key and were answered in recorded order. Query values are kept and compared, except cache-busters, nonces, redacted and generated-looking values and `ignore_query` (edit `set_ignore_query`). Old scenarios match on keys.
5. **WordPress nonces** were saved in clear (hidden inputs, action links, inline JSON, `X-WP-Nonce`, admin-ajax and heartbeat bodies). Names ending in `nonce` are secret fields, `*nonce*` headers secret headers, and HTML documents get hidden-input, URL-parameter and `createNonceMiddleware` rules; a redacted nonce matches any value. The `Basic`/`Bearer` rule no longer redacts prose: outside an `Authorization` context the value must be credential-shaped.
6. **Daemon start error.** `AGNT_SOCKET=/tmp/x.sock` failed with only "max retries exceeded waiting for hub": the daemon refuses a socket directory it does not own and exits, and the auto-starter discards its output. The client now checks the directory as the daemon does and names the cause and the fix. The check is client-side because the auto-starter is in go-cli-server (vendored; a library change would go upstream).
7. **Page errors, compare vs replay.** The diagnosis that compare and replay counted errors differently was wrong: both use `RunSeed`, and both count a crash. What differed run to run was which errors were seen: they were read once, from the last document, so an error on a page the run left was missed, and benign view-transition aborts ("Transition was aborted because of invalid state") failed some runs and not others. Errors now come from CDP `Runtime.exceptionThrown` for every document; view-transition aborts/skips and the ResizeObserver notice are notes; `ignore_errors` (edit `set_ignore_errors`) adds more.
8. **Checkbox ticks** recorded a click and an input carrying the box's `value` attribute. One step: the page sends no input for a checkbox or radio, a label's forwarded click is not recorded twice, and the recorder drops such an input from older page scripts.
9. **Live lane for logged-in flows.** A password is never recorded, so a flow that logs in by its own steps replayed (the redacted password matches) but its live lane posted an empty password. `fields`/`field_env` type a value into an input step by selector in both lanes; never saved, redacted from results, and a selector no step has is an error. The cookie route (`storage_state`) is documented as the alternative.

### 12a.4 Defects from re-verifying three apps (2026-12-10)

A second pass over the three apps above found six more. Items 1, 3 and 5 are also covered in real Chrome (`TestE2E_ReplayWaitsForTheNavigationAStepStarts`, `TestE2E_ProxyRewritesUpstreamURLsInJSON`, `TestE2E_ReplayStaticAssetsGetCredentialsForTheirOriginOnly`, synthetic servers).

1. **Steps after a navigation.** A settings save replayed three times with the backend stopped passed once, then failed at the next page's check. After a click or submit, `WaitReady("body")` and the 300 ms settle passed on the old page while the post was in flight; the step's recorded check (the next step's target, a menu link both pages have) held there too, so the next click landed on the old page and was lost. The page now stamps each interaction with its document (one id per load) and its path. A click or submit whose next interaction is in another document gets `navigation: document`, one in the same document on another path `navigation: same_document` (pushState); the last step gets a document navigation when the proxy recorded a GET document after it. Replay then waits, up to twice the step wait, for a main-frame document with another CDP loader id that has finished parsing (or the recorded path, templated), and fails with "step N expected navigation to <path>; stayed on <path>". A click that stayed on its page does not wait; scenarios recorded before carry no navigation and do not wait. The real-Chrome repro needed the navigation to start late (a submit handler that posts 600 ms after the click, then a 300 ms POST and a 302): at replay the recorded responses arrive at once, so a slow POST alone does not delay the commit. The exact cause of the late commit on the real app was not isolated; the wait removes the race whatever delays it.
2. **CDP timing errors.** `Invalid InterceptionId` when answering a request (the page had navigated or dropped it) failed the run; it is now a note. A skeleton read that found the body replaced (`No node with given id found`, a destroyed context) failed the run; it is retried up to 5 times, 100 ms apart, on the new document.
3. **JSON URLs.** An API that returned absolute URLs on the upstream's origin sent the page around the proxy, and nothing it led to was recorded. The proxy now rewrites the upstream origin in `application/json` and `+json` bodies (not `ld+json`) as it does in inline scripts: plain and `\/`-escaped, at a URL boundary, other origins untouched; up to 2 MB decoded, compressed bodies decoded and sent decoded with their length. This reverses the rest of 2bb7a7e5's decision for JSON; a bare host is still never replaced. Residual: an endless `application/json` stream is held until it ends.
4. **Redacted values repeated.** A JSON `token` was redacted while the same value stayed in a `?x=<token>` URL in the body. Every value of 8 characters or more that a field, query or form rule replaced is now replaced across the scenario: bodies, request bodies, response headers, query values, navigation URLs, typed values and assertions, plain, query-escaped and `\/`-escaped (`repeated_value`). Replay still matches: a recorded value carrying a placeholder matches any value.
5. **Static files behind a sign-in.** Replay fetched static files live without the call's headers, so an app behind a header sign-in refused every one, and the hint said only "if that server is down". Headers now go on live static fetches to the app's origin and `header_origins`, and on base_url fetches (with matching cookies) only when `header_origins` names that server. The report's `static_assets` counts refused (401/403) and unreachable files, and the hint says which happened.
6. **Small items.** A similarity printed as "0.90 (needs 0.90)" was 0.8996; it now prints enough decimals to differ. A form-body miss names the differing form fields, never values. A submit button with no test id, name or unique label is named `form[action=…] >> role=button[name=…]` (or `form[name=…]`, or a landmark), and an icon button by its `<svg><title>` or `title`, not by `nth-of-type`.

### 12a.5 Defects from dogfooding on a Next.js app and a WordPress site (2026-12-11)

1. **Sentinels redacted (a regression from §12a.4 item 4).** A Next.js page's flight data and RSC payloads carry `"nonce":"$undefined"` once per component. The RSC payload is not valid JSON, so its `"key":"value"` pairs went through the name rule: `$undefined` was redacted as a nonce, then replaced in all 147 other places, React's hydration failed (#418), and every replay of the app failed. Now a sentinel in a secret field (`$undefined`, `$NaN`, `null`, `undefined`, `true`, `false`, ...) is not redacted, and a redacted value is chased elsewhere only when it is shaped like a credential (`plausibleSecret`: 8+ token-alphabet characters with a letter and a digit, or 16+ mixing two of upper, lower and digits; never `$`-prefixed) and, when shorter than 16 characters, is in clear at most 32 other times (`maxShortRepeats`). Covered by `TestRedactLeavesFrameworkSentinels` and `TestE2E_ReplayKeepsFrameworkSentinels` (a page that throws on a hydration mismatch).
2. **Speculation rules escaped replay.** With the backend up, replay of a WordPress 6.8+ site loaded two later pages from the live server, left their recordings unused, and passed. Confirmed with a synthetic page carrying `<script type="speculationrules">` (prefetch and prerender) in Chrome for Testing 148: the prefetches and prerenders never paused in the page's Fetch domain, the server was hit, and the navigation was served from the prefetch. Turning off the feature names suggested for it (`Prerender2`, `SpeculationRulesPrefetchFuture`, `SpeculationRulesPrefetchProxy`) changed nothing in that Chrome. The replay browser now starts with a profile whose "Preload pages" setting is off (`net.network_prediction_options` 2), the documented switch Chrome reports as `PrefetchNotEligiblePreloadingDisabled`, and the run watches the Preload domain: a prefetch or prerender reported as started fails the run by URL. `TestE2E_ReplaySpeculationRulesNeverReachTheServer` (backend up: no request for a recorded page reaches the server, 0 unused; Chrome's own `/favicon.ico` fetch is a static asset, fetched live by design) and `TestE2E_ReplayFailsASpeculativeLoadThatEscaped` (preloading on: the run fails).
3. **Work a step started was not waited for.** A step that starts background requests (a crawl loading pages in frames over ~30 s) passed with none of them loaded: replay settled 300 ms and moved on. Steps now carry `expects`, the requests the recording saw between the step and the next one (by recording key, with a count and the gap to the last). Replay waits until they have been served, counted from the start of the run, for up to twice the gap plus 1 s (90 s ceiling), never under 300 ms, and names a step whose requests never came: a failure under `fail_on_unused`, else a note. `TestE2E_ReplayWaitsForRequestsAStepStarted` (three fetches 400 ms apart after a click) and `TestE2E_ReplayNamesTheStepWhoseRequestsNeverCame`.
4. **A token under an innocuous parameter name stayed in clear.** A link `?device=<150-character token>` survived beside a redacted `session` field. A query value of 32+ base64/hex characters (unescaped), with a letter and a digit, not a path, and hex or switching character classes at least a quarter of the way along, is now redacted under any parameter name (`url_token`): in navigation URLs, recorded query values, and URLs in bodies and headers. Asset versions (`v`, `ver`, ...) are left, and `replaytest.redact.keep-query` names more. Replay still matches, since a placeholder matches any value. `TestRedactLongURLTokens`, `TestURLTokenValue`.

### 12a.6 Defects from dogfooding three apps again (2026-12-11)

1. **Ids redacted as tokens (a regression from §12a.5 item 4).** A UUID in a link's query (`?item=<uuid>`) passed the long-token rule: its hyphens kept it from the hex check, and its hex digits switch class often enough. It was redacted, then chased into the page's route data, and a client-routed app replayed to `/<route>/[redacted:query]`, failing every run. Generated ids are no longer tokens (`structuredID`): a UUID of any version (hyphenated or not, in braces or not; 32 hex digits without hyphens only with RFC 9562 version and variant digits, which one random hex string in eight has by chance and is then left), a ULID, a cuid, a cuid2 of the default length, and a number. The rule never redacts them, so it never chases them. A value the rule does redact is chased only when it is also `plausibleSecret`, as before: that gate was already there and did not stop a UUID, which has letters and digits. A value a named secret field or parameter redacts is still chased whatever its shape. The placeholder is now `[redacted:url_token]`, the kind it is counted as. `TestStructuredID`, `TestRedactLeavesStructuredIDsInURLs`, and `TestE2E_ReplayRoutesByAnIDInALink` (real Chrome: the click pushes the route from inline data and loads the item).
2. **compare's live lane never waited for a step's expected requests.** §12a.5 item 3's wait ran only in replay: a live run of a crawl step settled 300 ms and ended in seconds without crawling, so compare timed replay against a lane that skipped the work and reported replay as a tenth of live. The live lane now waits too, with the same bounds, counting the page's own requests that completed (CDP Network: answered or failed, not canceled; a redirect counts each hop) by method, origin and templated path (`liveRequests`), and names a step whose requests never came as replay does; compare passes `fail_on_unused` to both lanes. `TestE2E_CompareLiveLaneWaitsForExpectedRequests` (three fetches 700 ms apart after a click, a live backend: every live run returns after all three were answered, and the lanes' medians agree within 35%; with the live wait removed, live runs took 0.8 s against replay's 2.6 s and saw none of the calls) and `TestE2E_LiveLaneNamesTheStepWhoseRequestsNeverCame`.
3. **Requests credited to the step before.** A step was timed by its event (a click, a typed value stamped by its last keystroke), but a page can start requests earlier in the same interaction: on mousedown, on the field's focus, on every keystroke. Those fell into the previous step's window, so replay waited at that step for requests that came only with the next action, and named them as never made. Checked against the evidence: the scenarios keep no event or request times, so it could not be confirmed from timestamps. On one app (a GraphQL client typed with a script's fill: focus, then one input event, no pointerdown or keystrokes) the 2.2 s wait at the opening step is consistent with requests the field's focus started, credited to that step. On another the diagnosis was wrong: its 1.2 s notes came only from the scenario whose analytics beacons failed to match their recorded bodies. Those beacons were made, after the click, and credited correctly. Replay answered them 599 and did not count them as served, so the note said "not made". The scenario edited with `ignore_body_fields` has no such notes. Fixes: the page stamps when an interaction began (`start_time`, `start_seq`, on the `page_time` clock): a click at its pointerdown or mousedown on the same element (within 10 s), a typed value at its field's focus or first keystroke since its value was last recorded. A focus that a press gave the field belongs to that click, so that typing begins at its first keystroke. The recorder opens a step's window at that start, unless the start is before the previous step's event (overlapping interactions), and then uses the event. A request that was made but matched no recording is now named as that ("were made but matched no recording"), not as never made. `TestRecorderStepExpectationsFromInteractionStart`, the `interaction start stamps` cases in `interaction.test.js`, and `TestE2E_RequestsAreCreditedToTheInteractionThatStartedThem` (real Chrome through the proxy: a panel fetched on mousedown with the button held 300 ms, a search per keystroke typed 250 ms apart; the mousedown fetch is the click's, all three searches the typing's, compare passes 3+3 with no note, and replay is no slower than live by more than 0.5 s; with the input start reverted to the last keystroke, two searches went to the click step and every run of both lanes failed after a 3.1 s wait).

## 12b. Phase 0 results (2026-12-10)

Measured on beagle-ab, 20 runs each.

| Step | Median |
|---|---|
| Chrome for Testing 143: new browser to page loaded | 801 ms |
| Chrome 143: new browser context to page loaded | 232 ms |
| chrome-headless-shell 159: new browser to page loaded | 200 ms |
| chrome-headless-shell 159: new browser context | 104 ms |
| Playwright Firefox 157 (BiDi): new browser to page complete | 3.52 s |
| Firefox: new user context + window to page complete | 0.58 s |

- **Chrome contexts: go (Phase 1).**
  - chromedp's `WithNewBrowserContext()` fails on full Chrome 143 ("no browser is open", -32000).
  - The working path is `Target.createBrowserContext`, then `Target.createTarget{newWindow:true}`, then attaching with `WithTargetID`. Headless-shell works as is.
  - Prefer headless-shell in CI: a new browser costs 200 ms against 801 ms.
- **BiDi on Firefox: go (Phase 6).**
  - A `script.addPreloadScript` fetch stub works, including one scoped to a user context.
  - Quirk: `browsingContext.create{type:"tab"}` times out in headless Firefox; `type:"window"` works.
- **Grid tunnel: go.** BrowserStack Local, Sauce Connect and LambdaTest Tunnel all document testing a local site, and no terms restriction was found. Sauce reportedly cannot reach localhost from real devices.
- **Grid session start: undecided.**
  - No vendor publishes a figure. A competitor's benchmark (Pcloudy, not independent) gives about 9–23 s.
  - At ~10 s, the §6.2 gate (start ≤ 30% of a median test) needs tests of ≥ 33 s. A short paid trial is needed to measure it; that is the user's call.
- **Safari injection: partial.** The only documented preload path is BrowserStack real iOS Safari through Playwright `page.addInitScript`, with one context per session. Elsewhere, Safari needs the replay-only server's HTML injection (§6.1).
- **Grid pricing:** per parallel session (BrowserStack from $99/mo, LambdaTest from $79/mo); Sauce automation is quote only.
- **Not measured:** backend wait share (§12a item 10).

Vendor facts came through a summarising fetch tool; check quotes against the pages before citing them publicly.

## 13. Sources

- Seemakhupt et al., "A Cloud-Scale Characterization of Remote Procedure Calls", SOSP 2023. <https://foci.uw.edu/papers/sosp23-rpc.pdf>
- Huye et al., "Lifting the veil on Meta's microservice architecture", USENIX ATC 2023. <https://www.usenix.org/system/files/atc23-huye.pdf>
- Dean & Barroso, "The Tail at Scale", CACM 2013. <https://www.barroso.org/publications/TheTailAtScale.pdf>
- Listfield, "Where do our flaky tests come from?", Google Testing Blog, 2017. <https://testing.googleblog.com/2017/04/where-do-our-flaky-tests-come-from.html>
- Luo et al., FSE 2014; Romano et al., ICSE 2021; Gruber et al., ICST 2021; Parry et al., 2025 preprint, <https://arxiv.org/abs/2504.16777>
- Zeller & Hildebrandt, "Simplifying and Isolating Failure-Inducing Input", IEEE TSE 2002.
- W3C WebDriver BiDi (working draft). <https://w3c.github.io/webdriver-bidi/>
- Playwright: `routeFromHAR` <https://playwright.dev/docs/mock#mocking-with-har-files>, `addInitScript`, `storageState` <https://playwright.dev/docs/auth>
