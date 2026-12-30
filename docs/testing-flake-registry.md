# Testing: Flake Registry & Non-Determinizable Tests

Source of truth for the flake-eradication epic (`01KX5M99X1A1B6Z5KMRKGEAF9G`,
closed by gate task `F-gate`, `01KX8R68ZMEJPQYY4BX4B2A38C`). This document is
the durable record; the epic's task comments are the working log.

## The repo test contract

**General suite = `go test -p 1 ./...`** (serial packages), not the Go
default `go test ./...` (parallel packages, `-p = GOMAXPROCS`). This matches
the batched pre-deploy gate on a fleet runner (`AGENTS.md` § Build and test; the pre-commit hook was removed 2026-12-17).

Why: parallel-package runs surface **cross-package port/resource
contention** (multiple `daemon.test` binaries racing for explicit listen
ports simultaneously) that reads as flaky daemon/proxy/chromedp tests but is
actually a harness-concurrency artifact, not a product bug. The affected
tests pass 10/10 in isolation and 5x under `stress` when their package runs
*alone* — the trigger is specifically *other packages' test binaries
running concurrently*. See `.claude/rules/testing-parallel-package-flakes.md`
for the full root-cause writeup and repro method.

**Loaded-machine acceptance bar**: `stress -c $(nproc)` (moderate, ~1x core
count) alongside the serial suite — not 3x-oversubscription. F-proxy proved
CPU oversubscription beyond ~1x core count induces real host-renderer
starvation in real-Chrome e2e tests that is an environment artifact, not
something this repo's code can fix (see below). Moderate load is the
achievable, meaningful bar for the general suite; oversubscription-only
failures belong to the non-determinizable registry, not the acceptance gate.

## Determinized / fixed flakes

These were root-caused and fixed during the 2026-07-11 flake-epic loop
session. They should be green in the general `-p 1` suite going forward.

| Test | Package | Root cause | Fix commit |
|---|---|---|---|
| `TestCommandWithArgs_DirectPATH` | `cmd/agnt` | ETXTBSY fork/exec race (write+exec of the same path) | `691ce42` (`writeExecutable` via child `sh -c cat>`) |
| `TestClient_CurrentPage_GetIsLeanAndComplete` | `internal/daemon` | Non-reproduced (0/80 isolated under CPU load; seen once in the pre-commit `-race` package run): read the tracker before ServeHTTP recorded the second resource, same ordering as the proxy page-tracking test (`9660c7e2`). Defensive: wait for both resources | `ec742a73` |
| `TestEventHub_KeepaliveHeartbeat` | `internal/daemon` | Assertion compared *nominal* send/tick schedule instead of *observed* timestamps; scheduler jitter under load made an on-time keepalive look like a spurious one | `19807765` (judge against recorded actual timestamps) |
| `TestStartupPortCleanup_KillsOrphan` | `internal/daemon` | Never reproduced after 90+ induced-load attempts; defensive fix applied anyway because it mirrors a proven sibling pattern (`killPortHoldersGuarded`'s fail-open re-scan) | `8ee562fb` (`findPortHoldersWithRetry`, 4 attempts / 50ms backoff) — non-reproduced-defensive, not root-caused |
| Hook dispatcher p99 ≤5ms contract | `cmd/agnt` (`hook_latency_test.go`) | The contract's only guard (`TestHook_LatencyAgainstWarmDaemon`) had been widened to a 1s smoke test because its wall-clock budget flaked under load; the real 5ms guarantee had no asserting test | `3691ce42` (`TestHook_LatencyWithinBaselineFactor` — calibrates against a same-run baseline of 300 round trips over a trivial echo socket, so load inflates baseline and measurement together and the derived bound stays load-tolerant) |
| Hook ring p99 ≤5ms target | `internal/daemon` (`TestHookRing_EnqueueP99Latency`) | Sequential idle mutex calibration was not shaped like the subsequent 8-producer measurement; scheduler stalls could make its derived guard tighter than the documented target | Concurrent, interleaved 8-producer mutex calibration diagnoses scheduler inflation, while an independent hard assertion preserves the absolute p99 <5ms production contract; a second relative assertion catches ring-specific divergence |
| `TestIsRunning` | `internal/daemon` (`socket_test.go:256`) | Fixed-instant assertion (`IsRunning()==false` at one point post-`Close()`) with no tolerance for late goroutine scheduling deep in a loaded serial suite; the OS dial-after-close race provably does not exist (0/20000) | `2f462fcf` (bounded 2s poll-to-terminal-false) |
| `TestCreate_SpawnsAndCapturesOutput` | `internal/sessionhost` | `waitLoop` published `StatusExited` and closed the PTY before `readLoop` had drained the child's final output; under load this permanently discarded bytes rather than merely delivering them late | `1f63ee23` (publish terminal status only after `readDone`, then assert scrollback) + `3c1c1f6a` (bound inherited-slave drain with `exitDrainGrace`); the test polls the terminal-after-drain invariant and uses 30s only as a deadlock ceiling, never a latency requirement |
| `TestClose_MarksExitedAndClosesDone` | `internal/sessionhost` | Product deadlock, not timing. creack/pty's `Open`/`Setsize` reach the master through `os.File.Fd()`, which switches the fd to blocking mode for good; a blocking `os.File` cannot interrupt an in-flight `Read`, so `Close` only dropped a reference and `close(2)` waited for `readLoop`'s parked `read(2)`. If `readLoop` reached `read(2)` before the test's `Close` (scheduler-dependent, hence rare: 1 hang in a full `-p 1` gate on build3 at `772e8f60`; package `-count=50` under 6 CPU burners: 0/50 plain, 4/50 `-race`), the master never closed, the slave was never hung up, `sh -c cat` never saw EOF/SIGHUP, and `Done()` stayed open forever. The same defect made `waitLoop`'s `exitDrainGrace` `closePTY` a no-op against an inherited slave (it leaked `readLoop` and the fd). Deterministic repro `TestClose_UnblocksReadInProgress` (round-trip through `cat` before `Close`): 5/5 hang at `772e8f60` | `9079f8a9` (after: 0/50 plain and 0/50 `-race` under the same burners, deterministic repro 20/20 green): the master is re-opened pollable (`pollableMaster`, `F_DUPFD_CLOEXEC` + `O_NONBLOCK` + `os.NewFile`), so `Close` wakes the reader and closes the fd; `Close` also kills a child still running `closeKillGrace` (2s) later, so `Done()` is guaranteed even for a child that ignores SIGHUP. Pinned by `TestClose_UnblocksReadInProgress`, `TestCreate_MasterIsPollable`, `TestClose_KillsChildIgnoringHangup`; mutation-checked both halves. The 30s waits are deadlock ceilings only |
| `TestSchedulerWriteBehind_*` (all 7; observed on `SlowPersister`) | `internal/daemon` (`scheduler_state_stress_test.go`) | Under a loaded full-suite `-p 1` run, `goleak.IgnoreCurrent()` snapshots the goroutine set at each test's *start*; sibling daemon tests spawn real OS subprocesses (agnt binary/sleep/echo) whose os/exec drain goroutines (`os/exec.(*Cmd).writerDescriptor.func1` pipe pump, `os/exec.(*Cmd).watchCtx`) are created *after* that snapshot and whose reap is delayed past this test's boundary, so they surface here as false-positive "leaks" even though this file uses only a stub persister and never touches os/exec | 2026-07-16 (`verifyNoSchedulerLeaks(t, goleak.IgnoreCurrent())` helper — appends two `IgnoreAnyFunction` filters scoped to the os/exec drain frames only; a genuine `SchedulerStateManager` writeLoop leak has no os/exec frame and still fails, verified by a skip-Close tooth check). Call sites must pass `IgnoreCurrent()` at the `defer` statement so the snapshot stays at test start, not test end |
| `TestClientSessionHost_FullCycle` | `internal/daemon` (`client_sessionhost_test.go`) | Every wait was a fixed wall-clock window: a 3s `time.After` for the post-`SESSION-HOST KILL` exit frame, plus 5s attach-stream contexts that silently ended the stream (and therefore all later frames) if the earlier phases ran long. Discovered 2026-07-27 draining S1 (`01KYJC0CE04TGVZTW67V2AZNK0`): passes 5/5 isolated, fails with package `-count=2` under `nproc` CPU burners. Shape is LATE-result, not empty-result, so it is the timing-assertion class, not the data-loss class | 2026-07-27 (`awaitClosed` + `require.Eventually` against a single generous `sessionHostLiveness` ceiling used for the attach contexts too). These are liveness waits — "does the frame ever arrive" — never latency SLOs, so the ceiling only bounds a hang. Teeth verified by deleting the `exit` broadcast in `sessionhost.go`: the test still fails |
| `TestHubProgressKeepsSilentRequestAlive` | `internal/daemon` (`hub_progress_test.go`) | Client `WithTimeout(25ms)` raced a fixed 65ms handler and relied on STATUS frames arriving on a *nominal* 10ms tick; under load a stalled tick blew the hardcoded idle deadline and the healthy request failed. Same 2026-07-27 discovery and repro as the row above | 2026-07-27 (client idle deadline derived from an observed same-run round-trip baseline via `measureRoundTripBaseline`, handler silence then derived as 6× that deadline). The invariant is now a load-invariant *ratio* — the request must outlive several of its own idle-deadline windows, which only a received STATUS frame can achieve — plus an observed-elapsed assertion that the request really did span multiple windows. Teeth verified by removing the STATUS deadline refresh in the vendored client `conn.go`: the test still fails |
| All `NewForTest(t, DaemonConfig{})` callers (13, incl. `TestIncidentDigest_EndToEnd_StormToStream`, `TestProcessAlertCallbackUsesImmutableOwnerAndDropsUnresolved`, the `TestChaosInjectedFault_*` / `TestSwallowHeuristic_*` / `TestIngestProcessAlert_*` cluster) | `internal/daemon` (`test_helpers.go`) | **Shared control-socket path, NOT a timing flake.** An empty `SocketPath` in `DaemonConfig{}` falls through `hub.New` to `protocol.DefaultSocketPath()` — the PRODUCTION socket — so every such test bound the SAME fixed path. In the real `-p 1` gate (one process) each test's `t.Cleanup` Stop frees the socket before the next binds it, so the collision stays latent and sequential. Two concurrent `daemon.test` binaries (the deliberate repro in the owning task) race for that one path; the loser's `bootstrap` fails **instantly** with `failed to start hub: daemon already running` — an instant failure at 0.00s, not a timeout. Whichever `DaemonConfig{}` test happens to be mid-`NewForTest` when the other process holds the socket loses, so the failing test set is nondeterministic run-to-run (the owning task named two; a fresh repro on 2026-08-18 hit five different ones — same mechanism). It also means these tests would fight a real `agnt` daemon running on the dev box. | 2026-08-18 (`NewForTest` now defaults an empty `SocketPath` to `filepath.Join(t.TempDir(), "d.sock")`, mirroring the existing hermetic `PublishDir`/`FeedbackDir` defaults in the same helper). Removes the shared global path, closing the class even under two concurrent binaries — verified green (0 `daemon already running`) across two concurrent full-package runs where the pre-fix binary failed. No assertion or timing touched, so teeth are unchanged |
| `TestProxyWaitFor_PortProbeSurvivesAutostart` | `internal/daemon` (`proxy_waitfor_persist_test.go`) | **Harness TOCTOU, root-caused; dominant vector fixed, residual intrinsic — see the non-determinizable note below.** Failed ONCE on an unloaded HEAD run. The test needs a specific port DOWN for an interval (so the readiness gate stays closed through `require.False`) then UP (bind it, probe must detect it). It picks that port with `ephemeralPort` (bind `:0`, close) and binds the same port itself ~40 lines later — the misuse `ephemeralPort`'s own doc warns against. During the deliberately-unbound interval any `:0` bind can steal the freed port: if stolen-and-bound the TCP-connect probe (`ready_signaler.go` `StartPortProbe`) sees it up early and `require.False` fails; if merely held, the later `net.Listen` fails. A fixed port that must be down-then-up is intrinsically racy on a shared host — a connect probe cannot see a held reservation as "down." | 2026-08-18 (reorder: bind this test's own two ephemeral sockets — the `httptest` backend and the proxy listen port — BEFORE choosing the probe port, so `ephemeralPort` is guaranteed distinct from them). This removes the test's own binds from the theft window; the residual parallel-sibling `:0` window is intrinsic and registered below. Teeth verified by pointing `StartPortProbe` at an already-cancelled context (simulating the autostart-ctx-death bug it guards): the reordered test still fails `Condition never satisfied` |
| `TestAutostartManager_SlowDrain` | `internal/daemon` | Back-pressure assertion (`blocked > 0`) relied on a `runtime.Gosched()` yield in the broadcast callback to let the producer fill the 64-slot buffer; under `-race` at load ~29 the drain kept up and 0 of 500 sends blocked (pre-commit hook) | `c54bf4c3` (first broadcast waits until the producer reports the buffer full; 10s liveness ceiling) |
| `TestRealChrome_EndingOnItsOwnIsReported/killed` | `internal/chromedp` (tag `chromee2e`) | The test kills only Chrome's main process; its children live some milliseconds longer and write to the profile while `t.TempDir()` removes it (`unlinkat .../Default: directory not empty`, 52 of 150 repeats on a GitHub runner) | `profileRelease`: note the processes using the profile before the kill, wait until they are gone before the removal |
| `TestRunResumeReportsAgntRun`, and every test that gives a real `agnt run` its own `XDG_STATE_HOME` | `cmd/agnt` | The run auto-starts a daemon, which outlives it by design and keeps the run's state directory: it wrote `publish/`, `feedback/` and `daemon.log` while `t.TempDir()` removed them (`unlinkat .../devtool-mcp: directory not empty`). The shim watcher that daemon starts outlives it too, and writes `shims/manifest.json` | `startRunTestDaemon`: the daemon is the test's own child and has exited before the removal; `runTestConfig` turns shims off, so there is no watcher |

`hub_progress_test.go` is now a **two-hit file**:
`TestHubProgressDoesNotContaminateChunkedPayload` in the same file is still a
registered open flake below (same 25ms client deadline against a 45ms chunk
gap). It was left untouched by the 2026-07-27 fix, which was scoped to the two
tests that failed in that run — but the baseline-derived deadline pattern
introduced here (`measureRoundTripBaseline`, `hubStatusInterval`) is the
ready-made fix shape when it is picked up.

Fix pattern shared across all of these (see
`.claude/rules/testing-timing-assertion-flakes.md`): **judge time-driven
correctness by observed/relative signals, never by a fixed wall-clock value
compared against a nominal schedule or a hand-picked absolute latency.**
`require.Eventually`/polling is fine as a *generous ceiling* on an
eventually-true property; it is never acceptable as the sole primary
invariant for a *latency* claim (that needs a same-run baseline instead).

## Genuinely non-determinizable (registered, not chased)

### Real-Chrome e2e tests under CPU oversubscription

- `TestE2E_AuthBreakout_PopupRoundTrip` (`internal/proxy`)
- `TestE2E_CurrentPage_FrameworkWarningsForwarded` (`internal/proxy`)

F-proxy (commit `1f0c152c`) attached CDP to the popup target and traced
browser-process-level events independent of page JS. Evidence: the browser
**commits** the popup navigation in under 1s (seen via
`Target.TargetInfoChanged`), but the target's renderer is never scheduled to
execute the relay's inline script for 80+ seconds under 3x CPU
oversubscription. Doubling the timeout budget did not proportionally reduce
the failure rate (~20-25% residual) — the documented signature of
scheduling starvation, not a reproducible ordering defect (a real bug
converges toward 0% well before 2x headroom).

**Load boundary**: green at idle / moderate load (~1x core count, the
`stress -c $(nproc)` bar this repo's general suite uses); flaky specifically
under 3x-oversubscription. This is an environment property, not a code
defect — no assertion change in this repo can fix a renderer that never gets
CPU time.

**Tier isolation completed** in `32a351e1` and `2943e6ea` (follow-up
`01KX9RQHW5SQ8NDMQNB4ERG058`): real-Chrome tests are tagged `chromee2e`, are
excluded from `make test`, and run through `make test-chrome-e2e`. This
matches the four-tier contract in `AGENTS.md` and keeps renderer starvation
outside the host-safe general suite.

The Chrome tier is deliberately a **scheduled/manual unloaded-machine**
gate. The isolation commits and tag/Makefile checks prove suite composition;
they do not claim that real Chrome was runtime-validated under CPU
oversubscription. Running that tier concurrently with `stress` or a full
suite would contradict the diagnosed renderer-starvation boundary above.

### Inspect screenshot baselines

The baselines match Chromium 148.0.7778.96 (Playwright's `chromium-1223`)
with Noto Sans, Liberation Sans and DejaVu Sans Mono. Anywhere else the test
skips and names what it expected. A machine with those fonts but no browser
fails. Run on **unloaded build3** with that Chromium first on `PATH`. From
the repository root, compare with

```bash
AGNT_CHROME_NO_SANDBOX=1 AGNT_SCREENSHOT_OUT=/tmp/inspect-diffs go test -tags chromee2e -run TestE2E_InspectScreenshots ./internal/proxy/
```

A missing baseline fails the test. For a mismatch, open the reported
`-actual.png` and `-diff.png` files. Red marks changed pixels. Without
`AGNT_SCREENSHOT_OUT`, Go removes these temporary files after the test.
To create the initial set or accept an intentional visual change, run

```bash
AGNT_CHROME_NO_SANDBOX=1 AGNT_UPDATE_SCREENSHOTS=1 go test -tags chromee2e -run TestE2E_InspectScreenshots ./internal/proxy/
```

When reviewing the colour sheet, check for four 28px rows with 8px gaps
and the contrast readout immediately below Alpha in all three models.
Review shot `28-oklch-colour` shows the OKLCH layout.

The update command replaces all 54 PNGs under `internal/proxy/testdata/screenshots/`.
Review the PNG diffs in the proposed commit, including each new image on
the first run. Repeat the comparison without the update flag to check
that the captures are repeatable.

### Residual TOCTOU window in `TestProxyWaitFor_PortProbeSurvivesAutostart`

- `TestProxyWaitFor_PortProbeSurvivesAutostart` (`internal/daemon`)

Root-caused and mostly fixed on 2026-08-18 (see the determinized table above),
but one window is **intrinsic and cannot be closed** without changing the
production probe's contract. The test deliberately needs a specific port to be
DOWN for an interval (so the readiness gate stays closed through the
`require.False` assertion) and then UP (so the surviving probe can detect the
late bind). On a shared host a TCP-connect probe reads "down" as "nothing is
listening" — so the port cannot simultaneously be reserved-against-theft (a
held listener answers the connect and would read as "up," breaking the gate's
initial closed state). The 2026-08-18 reorder removed this test's own two
ephemeral binds (`httptest` backend, proxy listen port) from the theft window;
what remains is that a **parallel sibling test's** `:0` allocation can, with low
probability, land on the freed probe port during the unbound interval. That is
the one-off unloaded failure the owning task observed. This is a harness
property of "a fixed port that must be down-then-up," not a product defect and
not a wall-clock timing issue — deliberately **not** mitigated by widening the
4s `require.Eventually` ceiling (a widen would mask nothing here anyway, since
the failure is a stolen port, not slow detection). If it recurs, the only
further hardening is to move the probe port out of the OS ephemeral range,
which trades the sibling window for a rare cross-binary fixed-port collision —
judged not worth it while occurrences stay one-off.

## Observed open flakes (registered 2026-07-24)

Load-dependent failures observed during full-package `-race` runs of
`internal/daemon` on a busy machine. Both pass repeatedly in isolation
(`-run <name> -count=1 -race`); the trigger is suite-wide load, not a
reproduced ordering defect. Root cause not yet chased — if they recur,
investigate with the repro method in
`.claude/rules/testing-parallel-package-flakes.md`.

| Test | Signature | Notes |
|---|---|---|
| `TestRunAutostartAsync_DependencyWait` (`internal/daemon/autostart_async_test.go`) | `b` never entered dep wait within 15s; `context_cancel_during_dependency_wait` misses `PhaseDependencyWaitStart` | Failed 2/7 full-package runs on 2026-07-24; passes 2/2 isolated. Looks like a fixed-window timing assertion against a nominal schedule (the anti-pattern in `.claude/rules/testing-timing-assertion-flakes.md`). |
| `TestHubProgressDoesNotContaminateChunkedPayload` (`internal/daemon/hub_progress_test.go:141`) | unix socket read `i/o timeout` | Failed 1/7 full-package runs on 2026-07-24; passes isolated. Socket read deadline too tight under race-instrumented load. Still open: its sibling `TestHubProgressKeepsSilentRequestAlive` in the same file was fixed on 2026-07-27 (making this a two-hit file); apply the same baseline-derived-deadline shape here. |
| `TestProxy_PageTracking_Integration` (`internal/proxy/integration_test.go:127`) | `Expected 1 resource in session, got 0`; run also logged `bind: address already in use` on an ephemeral port | Failed 1/1 full-package pre-commit run on 2026-07-24 with the live daemon + a concurrent session loading the machine; passes 3/3 isolated (~0.6s). Fixed 2026-09-07: the response can arrive before ServeHTTP records the resource. The test now waits for that resource before it checks the session. |
| `TestPortForwardManager_EndToEnd/LiveProxyStart_ForwardsWithinOneSecond` (`internal/sshclient/portforward_test.go:93`) | `strict listen port 127.0.0.1:43035 in use` | Failed once in the coverage step of `ssh-reconnect.yml` on 2026-12-29, on a change that does not touch the package. The test picks a port by opening and closing a listener, and something else took it before the proxy bound it. Open: pick another port and start again when the bind is refused. |
| `TestE2E_RequestsAreCreditedToTheInteractionThatStartedThem` (`internal/replaytest/interaction_start_e2e_test.go:226`) | `"3633" is not less than or equal to "3124"`: replay took 3633 ms against live 2624 ms + 500 ms slack | Failed once in the real-Chrome batch gate on 2026-12-17 (main `5837c66d`, beagle-ab, loaded); every replay and live run passed its own assertions. A fixed 500 ms slack on wall-clock duration is the anti-pattern in `.claude/rules/testing-timing-assertion-flakes.md`: derive the bound from the live run's own variance or assert ordering instead. |
| `TestE2E_Security_SigninWindow_TabCloseMidPhase` (`internal/proxy/security_signin_e2e_test.go:137`, called from `:338`) | `waiting for function failed: timeout` after 32 s; the signin finding was `not_tested`: the re-exercised page never requested `/api/session` | Fixed 2026-12-25. The fixture passed a 10 s timeout context to `ProxyServer.Start`, which is the lifetime of every request, and the page makes its session call 8 s after load. When Chrome started slowly the call came after the deadline and was canceled (499), so "Welcome" never appeared. In 6 repeat runs of 16 tests on busy GitHub runners, 5 of 96 tests failed, each the first test of its run (a cold Chrome start). The two failures in full suites came mid-suite and left no page state, so the same cause is inferred for them, not proven. The daemon starts proxies with its own context, so agnt itself was not affected. The wait now prints the page state and request log when it times out. |
| `TestLaunchPortPolicy/approved` (`internal/daemon/launch_ports_test.go`) | `pid 1680 did not exit`: `StartScript` returned success under the approved `auto-kill` policy, but the port holder was still running 5 s later | Failed once in Windows CI on 2026-12-21 (main `af9e2a20`, windows-2022); the rerun of the same commit passed. Fixed 2026-12-27. The failed log has neither the `killed 1 process(es)` line of a passing run nor a cleanup failure, so no kill was tried: the port scan had named no holder, and an empty or failed scan counted as a free port. Whether netstat failed or left out the row is not known. The scan now repeats while it fails or the port still answers, and a holder it cannot name is recorded as `port_cleanup_failed`. `TestLaunchPortScanMiss` injects both cases. If the test fails again, its message prints the startup log. |
| `TestLaunchPortScanMiss/empty` (`internal/daemon/launch_ports_test.go`) | `"[]" should have 1 item(s)`: no `port_cleanup_failed` for a held port whose scan named nobody | Failed once in macOS CI on 2026-12-29 (PR #113, which does not touch the daemon). Fixed 2026-12-29. After an empty scan the port was held only if one 100 ms connection got an answer, and here none did. Why it did not is not known; a busy runner is likely. A free port refuses at once, so a timed-out connection now counts as held. `TestFindPortListenersSlowAnswer` covers it. |
| `TestStates_ParallelRenderMatchesSerial` (`internal/daemon/designlib_render_chromee2e_test.go`) | One evidence row differs between the parallel and the serial crawl, in a pixel-derived field | Chrome 148 only (Playwright chromium-1223): failed 4/4 there on 2026-12-22, one of them on the 1x previews of `e260aa6c`, and passed on Chrome 159 with the same code. Where measured, the difference was one antialiased pixel of at most 22/255. Run it on a current Chrome. |
| `TestDesignLib_CaptureKilnTour_RealChrome` (`internal/daemon/designlib_capture_chromee2e_test.go`) | `the resolved labels share a baseline` | Failed once in the 2026-12-22 batch gate on a loaded build3; passed alone on Chrome 148 and 159, and the captured page is level. Not root-caused. The assertion now prints the label positions. Still open. |

## Wall-clock-invariant sweep

Sweep command (re-run this to extend the audit):

```
grep -rn "time.Since\|Sub(start)\|elapsed\|< .*time.Millisecond\|Less(.*time\." \
  --include=*_test.go internal/ cmd/
```

~50 hits as of 2026-07-11. Most are acceptable: generous ceilings on an
eventually/liveness property (e.g. "graceful stop respects its 500ms
deadline", "resolves within 2s"), or tests deliberately verifying an
injected-delay mechanism's own correctness (chaos-injection tests, retry
backoff). Those are fine per the F-proxy lesson: a fixed timeout guarding
*whether something eventually happens* is a ceiling, not a latency SLO.

The 2026-07-12 resweep found **zero remaining primary absolute wall-clock
assertions**. Follow-up `01KX9RQJ2D76QE0GCRK1Q9VZ5F` completed the seven
previously identified conversions in commits `e558f807` and `11f4224c`:

- hot-path performance checks now compare against same-run baselines;
- router, DNS, session registration, and WebSocket isolation checks use
  observed state or ordering rather than elapsed-time budgets; and
- the router fixture synchronizes explicitly on its slow handler entering a
  test-controlled blocked state.

The resweep repeated the command above and manually classified its remaining
hits. They are relative same-run comparisons, observed-order assertions,
generous deadlock/liveness ceilings, or tests of deliberately injected
delays. None uses absolute wall-clock latency as its primary invariant.

## Acceptance evidence

On 2026-07-12, six CPU stress workers (`stress -c 6`, where `nproc` returned
6) ran continuously while five consecutive uncached serial suites executed.
Each run invoked `go clean -testcache` immediately before
`go test -count=1 -p 1 ./...`. Full logs are attached to the F-gate task
(`01KX8R68ZMEJPQYY4BX4B2A38C`); this compact table is the durable audit.

| Run | Start (America/Chicago) | Exit | Duration | Load before | Load after |
|---:|---|---:|---:|---|---|
| 1 | 2026-07-12 00:44:23 -05:00 | 0 | 261s | 0.95 1.42 1.19 | 11.35 7.69 3.90 |
| 2 | 2026-07-12 00:48:44 -05:00 | 0 | 247s | 11.35 7.69 3.90 | 9.08 8.45 5.10 |
| 3 | 2026-07-12 00:52:51 -05:00 | 0 | 247s | 9.08 8.45 5.10 | 11.09 9.16 6.14 |
| 4 | 2026-07-12 00:56:58 -05:00 | 0 | 249s | 11.09 9.16 6.14 | 9.20 9.44 7.01 |
| 5 | 2026-07-12 01:01:07 -05:00 | 0 | 247s | 9.20 9.44 7.01 | 10.05 10.04 7.85 |

The same stress PID remained live across all five runs (elapsed 00:00 at run
1 start and 16:44 at run 5 start). No cached package result appears in the
logs, and all five runs include `internal/sessionhost` green.

## See also

- `.claude/rules/testing-parallel-package-flakes.md` — why the general suite
  must serialize packages (`-p 1`)
- `.claude/rules/testing-timing-assertion-flakes.md` — judge time-driven
  assertions by observed timestamps, not nominal schedule; the CDP
  browser-process-signal technique for distinguishing a fixable ordering bug
  from unfixable renderer starvation
- `.claude/rules/daemon-architecture.md` § Test startup contract — related
  test-speed discipline (`NewForTest` vs `Start()`)
