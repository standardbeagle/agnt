# agnt

Gives AI coding agents browser superpowers: a daemon-backed reverse proxy, process manager, and PTY wrapper that bridge the agent and a real browser for debugging, wireframing, and visual feedback.

- Repository: https://github.com/standardbeagle/agnt — version is managed by `scripts/release.sh` (never hand-edit version numbers).
- One real binary, `agnt` (`cmd/agnt`). `agnt-daemon` is a copy used for daemon auto-start because sandboxes forbid self-exec; `devtool-mcp` is a legacy alias.
- The Claude Code plugin lives in a separate marketplace repo; this repo ships the binary and MCP server only.

## Build and test

Run tests through `tman` (or the repo shims) per the global standards.

```bash
make build            # agnt binary
make all              # build + the agnt-daemon copy
make vendor-check     # vendor/ must equal what go.mod resolves to (no make: `tman vendor-check`)
make install-local    # ~/.local/bin
make test             # default suite (host-safe; excludes procisolation/sshe2e/chromee2e tags)
make test-pkg PKG=./internal/incident RUN=TestBus   # focused, serial; PKG/RUN both optional
make bench PKG=./internal/incident BENCH=Bus_EndToEnd COUNT=5   # -run '^$', -benchmem; no ordinary tests
make test-isolated    # procisolation tests inside a PID namespace (Linux)
make test-ssh         # SSH harness + containerized sshd smoke (loud skip without Docker/Podman)
make test-chrome-e2e  # real-Chrome tests — unloaded machine only; on CI: gh workflow run test-chrome-e2e.yml --ref <branch>
make test-js          # vitest + jsdom tier for injected scripts (loud skip without npm); JSFILTER=name narrows, npm ci runs only when the lockfile changed
make cross-compile-check   # windows/amd64 + darwin/arm64 build (no make: `tman cross-compile-check`)
```

- Tests await events. Go tests use `internal/testutil/wait`, and page tests use `wait(ms)` from `jstest/load-bundle.js` (which skips the page clock) and `socket.frame(name)`. Use a new `time.Sleep` in a test only for a commented negative check.
- **Full-suite gate is `go test -p 4 -count=1 ./...`** (four packages at a time; under a minute on 4 cores with a warm compile cache). A new test that holds a port or socket for long takes a free one of its own (`127.0.0.1:0`, `t.TempDir()`), never a fixed or default number, so that the suite stays safe under `-p 4`. A push to a pull request runs `quick.yml`. Pull requests merge in batches: when yours is reviewed and its own checks are green, add the label `merge-ready` instead of merging it. The queue runs the full suite and moves main. A pull request that breaks something loses the label and gets a comment that says why.
- There is no pre-commit hook. While working, run focused tests as needed (`make test-pkg`, on a fleet runner via `fleet-run` for anything heavy).
- **Batch the gate before a deploy.** Do not re-gate per commit or after every rebase. Before any deploy (a fleet install, `make install-local` to shared machines, a release), run one batched gate on a runner over everything since the last deploy: `go test -race -p 1 -timeout 30m ./...` (`internal/mocks` alone takes ~10 minutes under `-race`, past Go's 10-minute default), `go vet ./...`, `make vendor-check`, `make cross-compile-check`, plus `make test-js` and `make test-chrome-e2e` (unloaded runner) when browser code changed. Deploy only from a green batch.
- Tests that start real OS processes must not use `t.Parallel()`.
- Daemon tests use `NewForTest`, never `Start()`.

## Architecture

| Layer | Where |
|---|---|
| MCP tools (daemon-aware, IPC only) | `internal/tools/` |
| Daemon: persistent state, socket IPC hub | `internal/daemon/` |
| Text IPC protocol | `internal/protocol/` |
| Business logic: project detection, reverse proxy | `internal/project/`, `internal/proxy/` |
| Process management (our module, vendored) | `github.com/standardbeagle/go-cli-server/process` — there is no `internal/process` |
| Incident pipeline (the only agent alert path) | `internal/incident/` |
| PTY overlay UI | `internal/overlay/`, `cmd/agnt/overlay*.go` |

Design decisions that everything else follows:

1. **Binary copies, not self-exec** — sandboxes block a binary forking itself.
2. **`agnt run` injects browser events into the agent** — MCP cannot push, so a PTY wrapper writes synthetic stdin: Browser → Proxy → overlay (per-session Unix-domain socket) → PTY stdin → agent.
3. **Agent context injection** — Claude Code via `--append-system-prompt`; other agents via their context file (`docs/agent-adapters.md`).
4. **Daemon state is a cache; the OS is the truth.** Verify processes, ports, and proxies against the OS before reporting them.
5. **Lock-free by default** — `sync.Map` registries, atomic state, `CompareAndSwapState()` transitions. The sanctioned exception is the per-key operation gates that order a whole lifecycle step: `sessionLifecycle`, `projectLifecycle`, `resourceOps` (per process and per proxy) and idle-exit admission. Their lock order is in `.claude/rules/daemon-architecture.md` § Operation gates.
6. **No silent failures** — anything declared in `.agnt.kdl` either happens or surfaces a visible event to the agent and session log; `debug.Log` alone is not enough.
7. **Session scoping is the default; global is the audited exception** (`scope.Scope`, `resolveProjectScope`).
8. **`internal/overlay` must not be imported by `internal/daemon`** (import cycle) — pass data over IPC, interfaces, or strings.
9. **Project approval is CLI-only** — `agnt allow` binds everything agnt runs or starts from `.agnt.kdl` (`config.LoadAllowedConfig` via `loadExecutionConfig`: autostart, reconcile, declared `proc run`, shims, lifecycle hooks, configured proxies, `hook-rules` overrides) to the user's approved file hash and resolved project directory. The one automatic approval is `tryAutoConfig`: the exact bytes agnt generated on a first run the user started (`config.AllowGeneratedConfig`). The one exception to the binding: the JSON files a `mocks` block names (a project's own mock, and `.agnt/mocks/app.json` for playbooks) are data read on every request and are not bound to the approval, because binding them would mean approving every edit. They run no code, and a project's own mock's replies are sandboxed (`internal/mocks/serve.go`, `customHeaderOK`).

Detail loads automatically from `.claude/rules/` when you open files in the matching packages.

## Exposure posture (operator decision, 2026-07-31)

Every listener ships **loopback-only** (`127.0.0.1`, never `0.0.0.0`). Only the operator widens exposure; an agent never does.

| Listener | Default | Widened only by |
|---|---|---|
| Dev proxy (`internal/proxy/server.go`) | loopback | `tunnel`, or `bind` / `cloudflare-tunnel` in `.agnt.kdl` |
| Public walkthrough plane (`internal/daemon/publish_public.go`) | off | `AGNT_PUBLIC_ADDR` |
| `agnt publish serve` (`cmd/agnt/publish_serve.go`) | loopback | `--tunnel` |
| Overlay (`cmd/agnt/overlay.go`, `ai_overlay.go`) | per-session Unix-domain socket, no TCP port | nothing |
| Outbox mail catcher and message hook (`internal/outbox/`) | off; `127.0.0.1` when `.agnt.kdl` has an `outbox` block. Receive-only; the hook URL carries a token | nothing |
| Mock services (`internal/mocks/`) | off; one `127.0.0.1` port per service when `.agnt.kdl` has a `mocks` block. `Host` and `Origin` must be loopback; webhooks go only to loopback URLs named in that block. Through the dev proxy (`/__devtool_mocks/`) only trusted callers are answered | nothing |
| Daemon control socket / named pipe | uid-scoped. Apps with the `Agnt.AppHelper` package connect to it too, but only when `.agnt.kdl` has `mocks { dotnet }`; they are answered only for a launch agnt gave out | nothing |

Operator-granted exception (2026-10-22): the `proxy` tool (`start` with `bind_address` / `allow_external` / `public_url`) and the `tunnel` tool are available to the agent by design, so an agent can widen the dev proxy beyond loopback or start a public tunnel without a `.agnt.kdl` edit. `allow_external` is a typed confirmation, not an operator gate. Everything else in the table stays operator-only.

Grades: `tunnel cloudflare`/`ngrok` are public and unauthenticated; a `cloudflare-tunnel` block is public behind Cloudflare Access; `tunnel tailscale` and `bind "tailscale"` are tailnet-private. A non-loopback, non-tailnet `bind` requires `allow-external`; the tailnet exemption is checked on the resolved address (`platform.IsTailnetAddress`), never the token.

Reaching a listener is not the same as driving the agent. The dev proxy's control WebSocket classifies each connection once, at upgrade (`controlCallerTrusted`, `internal/proxy/ws_handler.go`): agent-input, secret, session/store, voice, outbox, mocks and design library frames are accepted only from a Cloudflare Access-verified caller, an identified tailnet peer, or the local browser (loopback peer, loopback `Host` and `Origin` on the proxy's port, no reverse-proxy headers). An unauthenticated tunnel visitor is refused them. The local-browser rule is applied only while no public URL is bound to the proxy, or the bound one was set by a tunnel agnt itself started of a kind captured live (a Cloudflare quick tunnel, `tailscale serve`, or ngrok on its own domains), or is the proxy's own named tunnel; the tunnel's kind decides, never the URL's hostname. With ngrok on a custom domain, or a `public-url` bound any other way, the local browser is refused too.

Page telemetry from an untrusted connection is recorded marked `untrusted` (`proxy.LogEntry.Untrusted`): it is never pushed over the channel, an untrusted browser error is a separately fingerprinted `browser_js_untrusted` incident whose text is labelled, an error response to an untrusted HTTP caller (`httpCallerTrusted`) is no incident for a 4xx and a labelled `http_5xx_untrusted` warning for a 5xx, and `proxy exec` is sent to and answered by trusted connections only. Residual: on pull surfaces the marker is a label, not a barrier — an agent that reads `proxylog` or `currentpage` on a publicly tunnelled proxy is reading visitor-authored text.

The first three listeners are hardened to public standard in every posture: read-header and idle timeouts, `MaxHeaderBytes`, a concurrent-connection cap, and a request-rate cap. The two publish listeners also bound the whole request read and response write. The dev proxy streams, so it has no whole-request deadline; instead a captured request body gets a 30s read deadline and a streamed one a 30s idle deadline per read (`request_body_idle.go`). Its residual: a client that stops reading a streamed response holds that connection until it disconnects. Unbounded is a defect. Every share route is rate-capped. Known residuals: upstream fetches are not cached (the outbound bounds are a per-origin rate cap and a plane-wide concurrency ceiling), and per-client limits are keyed on the socket peer except behind a tunnel `agnt publish serve --tunnel` started itself (client address from the tunnel's forwarding header; captured live for Cloudflare, tailscale and ngrok), so behind an operator's own reverse proxy, and on the daemon's `AGNT_PUBLIC_ADDR` listener, every viewer shares that hop's address.

## Project profile (operator decision, 2026-12-27)

How much each quality matters here: baseline, product (the project has its own standard for it) or centred (agnt is judged on it). Build to the level; raising or lowering one is the operator's decision.

| Quality | Level | Standard |
|---|---|---|
| Security | security: centred | "Exposure posture" above; `docs/design/2026-07-13-public-walkthrough-publish-security.md`; the `security-boundary-review` skill for any boundary change |
| Design | design: product | not written yet; the shared tokens and parts are `ui-tokens.js` and `ui-kit.js` in `internal/proxy/scripts/` |
| Accessibility | accessibility: product | not written yet |
| Performance | performance: product | hook latency in `docs/hook-dispatcher.md`, agent cost in `docs/agent-efficiency-benchmark.md`; the rest not written yet |
| Testing | testing: product | `.claude/rules/testing-tiers.md`, `.claude/rules/testing-conventions.md` |
| Operations | baseline | "No silent failures" above |

## Conventions

- One word per concept, from `docs/glossary.md`, in screens, tool texts, docs and new names. A new concept gets its entry in the same change; renaming existing code is a change of its own.
- KDL for app config (`.agnt.kdl`); JSON for content data, API contracts, and LLM-facing formats.
- MCP tool errors are `CallToolResult{IsError: true}`, never Go errors.
- `github.com/standardbeagle/go-sdk` is a fork of the MCP go-sdk adding `ServerSession.Notify`; used without a `replace` so `go install` works. Swap back when upstream PR #898 merges.
- `go-cli-server` and `vt10x` are our own modules. `vendor/` is a plain copy of the module versions in `go.mod`; never edit a file under it. A fix to `go-cli-server` (or any dependency) goes upstream and arrives as a version bump, because a patch that lives only in `vendor/` is dropped by the next `go mod vendor` and never reaches `go install` builds. `make vendor-check` enforces this in CI and in the release build.

## Major work starts with refactoring

A task is major when it is sized l or xl, or changes several packages. Small fixes skip this.

1. Before the feature, read the titles and plans of the other tasks waiting for this repository (the backlog your session was started from; else the open issues and PRs).
2. Find the refactoring that makes this task and those simpler, or lets them run side by side. Only for tasks that are really waiting; name them in the PR.
3. Land it first, as its own PR: no change of behaviour, the existing tests unchanged and green.
4. If nothing is worth it, say so in one sentence in the first PR and go on.

Prefer the smallest conceptual change: the fewest new ideas (types, states, layers, names, options) a reader has to learn, even when more lines move. Get there with known refactorings in small steps that keep behaviour (extract, inline, move, rename; for an interface in use: add the new way, move the callers, remove the old).

What counts as better: deep modules, a lot of behaviour behind a small interface. Imagine the module deleted: if its complexity only disappears, it was a pass-through, so inline it; if it comes back in every caller, it earns its place. Add an interface only when two real implementations need it. One concept has one name, in code, docs and tool output, and one home. Test through the interface callers use.

## Where things are documented

| Topic | Location |
|---|---|
| Per-tool params, `__devtool` API, `agnt monitor` | `docs/mcp-tools.md` |
| `.agnt.kdl` reference | `docs/configuration.md` |
| Remote SSH | `docs/remote-ssh.md` |
| Overlay internals | `docs/overlay-internals.md` |
| Hooks, channel mode | `docs/hook-dispatcher.md`, `docs/hook-rules.md`, `docs/channel-mode.md` |
| Public walkthroughs | `docs/public-walkthroughs.md` |
| Flake registry | `docs/testing-flake-registry.md` |
| Glossary | `docs/glossary.md` |
| Doc index | `docs/README.md` |
| Codebase map | `search` skill |
