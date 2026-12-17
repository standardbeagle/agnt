# Lifecycle models

agnt keeps state that people act on: proxies, chaos rules, mock services, the daemon under all of
them. This directory holds small models of those lifecycles and a driver that runs agnt through them.
The models are checked by [statewalk](#tools) and TLC. A model says what should happen, the contract
below says how anyone outside the code can see it happen, and the driver checks the built agnt
against the model after every step.

| file | what it is |
|---|---|
| `proxy.kdl` | A reverse proxy as two MCP clients (one per project) see it, while the daemon under them restarts or crashes |
| `chaos.kdl` | A proxy's chaos switch, one `lost_response` rule with `max_hits 1`, and the requests a browser sends through it |
| `mocks.kdl` | A project's mock service, the `agnt run` sessions and the MCP client that hold it, and the project directory |
| `tla/DaemonProtocol.tla` | A hand-written TLA+ module: several clients sharing one daemon, its restart or replacement, reconnection and who owns a proxy |
| `tla/DaemonProtocol_*.cfg` | One TLC configuration per design choice, each naming the verdict it expects |
| `tla/tlc.sh` | Runs TLC on every configuration in a container |
| `driver/` | The statewalk driver (Go): binds every model to agnt's public surface |
| `run.sh` | The models tier: check, TLC, the TLA+ module, then the driver runs |
| `../testwalk.kdl` | The same checks as testwalk tiers, beside the Go tests (`make models` uses it when testwalk is installed) |
| `out/` | Everything a run writes (git-ignored) |

## Running it

```bash
make models                                   # or: models/run.sh
models/run.sh check tlc                       # only the model checks
MODELS=chaos FEATURES=transitions models/run.sh run
AGNT_BIN=/path/to/agnt models/run.sh run      # drive another build
```

With [testwalk](#tools) 0.2.0 or later on PATH, `make models` runs the `models` tier of
`testwalk.kdl` at the repository root instead: the same model checks, the TLA+ configurations as
`tlc` nodes (each one a test; the four rejected designs are `--expect-violation`, so a change that
stops them breaking is noticed) and the scenarios, each failure reported the moment it is found
with the command that reproduces it, and one verdict. `make testwalk` (or `testwalk`) adds the Go
tests as a `unit` tier, scheduled failures first: tests that are new, failed recently or are
related to the change run before the rest. CI keeps `go test -p 1 ./...`, since testwalk and
statewalk are not published packages yet.

`testwalk fast` runs only the static checks (statewalk check and tlc, the TLA+ configurations) a
change reaches, with no build, in seconds. To run it before every commit:

```bash
testwalk hook install      # .git/hooks/pre-commit runs `testwalk fast --staged`; uninstall removes it
```

`run.sh` needs `statewalk` 1.1 or later on PATH, docker for TLC, and Go. It re-enters itself under
`tman run` when it is not inside one, so the TLC containers (`--rm`, labelled `tman.run`) and the
daemons the driver starts belong to a run. Each step's output is under `models/out/`:
`check-<model>.txt`, `tlc/<model>/tlc.out`, `tla/<config>.out`, and for each run
`run-<model>.txt` (the report), `.junit.xml`, `.coverage.json` and `.driver.log`.

Exit status: 0 when every step passed, 1 when a model, TLC or a scenario failed, 2 when a tool could
not run. A run that fails prints the step, what the model expected, what agnt showed and the
shortest path from a fresh reset that reproduces it.

The driver never touches the machine's own agnt. Every reset makes a fresh world: a temporary root
with its own `HOME` and XDG directories, a daemon on its own socket (`AGNT_SOCKET`), its own projects,
and HTTP apps for the proxies to front. `bye` stops that daemon and removes the root
(`AGNT_DRIVER_KEEP=1` keeps it for a look).

## When a lifecycle gets a model

A term gets a model when it has states a person or an agent can tell apart through a public surface,
and people act on it with some actions refused in some states. Judged that way:

| candidate | model? | why |
|---|---|---|
| reverse proxy | yes, `proxy.kdl` | started, stopped, restarted through MCP; a stop of a missing proxy is refused; the daemon's restart must not lose it |
| chaos rules | yes, `chaos.kdl` | the switch, a rule's set, clear and `max_hits` expiry are visible through `chaos status`/`list_rules` and through what a client receives |
| mock services | yes, `mocks.kdl` | a mock listens or does not on its declared port; sessions and clients hold it; its end is the reported bug |
| daemon, clients and proxy ownership | TLA+, `tla/` | the interesting behaviour is several clients and a restart interleaving, which statewalk's one-step-at-a-time runs cannot express |
| webhook delivery (held, dropped, retried) | no | the states are visible in `mocks log`, but nobody acts on a delivery and nothing is refused: the retry schedule is a rule with examples, not a lifecycle |
| licence (none, valid, expired, invalid, dev) | not yet | it passes the test (visible in `agnt license status`, Pro tools refused without it), but driving it needs a signed licence or the dev signing key, which a public repo's tier cannot hold. A candidate once a test-only key can be supplied by the environment |

## The contracts

Each contract says how the model's states are seen and its actions are performed through agnt's
public surface: the `agnt` CLI, the MCP tools `agnt mcp` serves (docs/mcp-tools.md), and plain HTTP
to the addresses agnt reports. The driver's bindings use only these. The two named exceptions are
environment actions: a daemon crash (SIGKILL to the world's daemon) and a project directory removed
from disk.

### proxy (`proxy.kdl`)

Fixture `daemon-up`: a fresh daemon, projects A and B (no `.agnt.kdl`), and one HTTP app for each.
`p1` is project A's proxy, `p2` project B's; each project has its own MCP client (`agnt mcp` run in
the project directory). Actors: `agent` (role `client`, an MCP client) and `ops` (role `operator`, a
person at the shell).

| state | observed as |
|---|---|
| Proxy `Absent`, `Stopped` (observe-as Absent) | MCP `proxy` `status` answers not found, and nothing listens on the address its start reply gave |
| Proxy `Running` | `proxy` `status` reports `state: running`, and a request to the listen address its start reply gave reaches the project's app |
| Daemon `Up` | `agnt daemon status` says it is running |

| action | performed by | rule | refused |
|---|---|---|---|
| `Proxy.start`, `startAgain` | `proxy` `start` with `id` and `target_url` | D-1: a start under a running id is idempotent (`already_running`); after a stop it starts afresh | — |
| `Proxy.stop` | `proxy` `stop` | D-2: stop removes the proxy | `not_found`: the tool's error names "not found" |
| `Proxy.restart` | `proxy` `restart` | D-3: the proxy keeps running | `not_found`, as for stop |
| `Daemon.restart` | `agnt daemon restart` | D-4: a graceful restart keeps every running proxy on the address it had. `agnt upgrade` and the installer stop the daemon the same way, and the next command starts it | — |
| `Daemon.crash` (environment) | SIGKILL to the world's daemon, then `agnt daemon ensure` | D-5: a crash keeps every running proxy, as D-4 | — |

Roles with no route: an `operator` has no proxy command (the CLI has none); a `client` restarts the
daemon only through the CLI in this contract.

D-4 and D-5 are the contract the daemon's own code states: it persists each proxy for recovery
(`restoreProxies`) and restores it at startup. A client holds the proxy's URL, so a proxy that does not
come back is a proxy lost for that client.

### chaos (`chaos.kdl`)

Fixture `proxy-up`: a fresh daemon, project A with its app and the proxy `px` running, chaos off,
no rules. Actors: `agent` (role `client`, the MCP client of project A) and `web` (role `browser`, an
HTTP client sending requests through `px` on fresh connections).

| state | observed as |
|---|---|
| Engine `Off`, `On` | `proxy` `chaos` `status`: `chaos_enabled` |
| Rule `Absent`, `Cleared` (observe-as Absent) | `chaos` `list_rules` does not list `r1` |
| Rule `Armed`, `Spent` (observe-as Listed) | `list_rules` lists `r1`; field `hits` is its `times_applied` |
| Request `Answered` | the client got HTTP 200 with the app's own body |
| Request `Lost` | the client got no HTTP response: the connection was reset or closed. Any HTTP status is not `Lost` |
| Request field `served` | 1 when the app received the request (the app's own log) |

| action | performed by | rule |
|---|---|---|
| `Engine.enable`, `disable` | `chaos` `enable`, `disable` | C-1: the master switch; rules stay |
| `Rule.set`, `setAgain` | `chaos` `set` with `chaos_config {enabled: true, rules: [{id: r1, type: lost_response, max_hits: 1, url_pattern: "/q[0-9]"}]}` | C-2: replaces the rules (a fresh rule, no hits) and turns chaos on |
| `Rule.clear` | `chaos` `clear` | C-3: drops every rule, resets the stats, turns chaos off |
| `Request.sendHit` | GET `/q1` or `/q2` through the proxy while the rule is armed and chaos is on | C-5: the app does the work and the answer is lost; C-4: the hit spends the rule (`max_hits 1`) |
| `Request.send` | the same GET in any other world | C-6: the request goes through untouched |

C-5 is the definition the code gives `lost_response` ("the server did the work and the caller cannot
know it"). A caller that receives an HTTP status knows the outcome, so a 502 is not a lost answer.

Roles with no route: a `browser` has no chaos control; a `client` sends no requests in this model.

### mocks (`mocks.kdl`)

Fixture `approved-project`: a fresh daemon and project `P`, whose `.agnt.kdl` declares a `stripe`
mock on a fixed free port and one script `app` (`sleep`), approved with `agnt allow`. Actors: `dev`
(role `developer`, a person with a terminal) and `agent` (role `client`, an MCP client in `P`
attached to no session).

| state | observed as |
|---|---|
| Mock `Off` | nothing accepts a connection on the mock's port |
| Mock `Listening` | the port answers HTTP (stripe answers 401 without a key) |
| Session `Open` | `agnt session list --global` lists it `active` |
| Session `Absent`, `Ended` (observe-as Absent) | not listed |
| Client `Attached`, `Absent`/`Gone` | the MCP client process runs, or not (the driver's own client) |
| Project `Present`, `Deleted` | the directory exists, or not |

| action | performed by | rule |
|---|---|---|
| `Session.open` | `agnt run --no-overlay --session <code> sh` in `P`, on a terminal | M-1: the session's autostart starts the mocks |
| `Session.end`, `endLast` | `exit` in that shell | M-2: a session that is not the last leaves the mocks running; M-3: the project's last holder leaving stops them |
| `Client.runScript` | MCP `run` with `script_name: app` (a declared script) | M-5: with no session, this is what starts the mocks |
| `Client.quit`, `quitLast` | the MCP client exits | M-6: the client was the project's last holder: the mocks stop |
| `Project.delete` (environment) | `rm -rf` of the project directory | M-4: deleting the directory does not end a session, but nothing of the project may outlive its holders |

M-1 to M-3 are docs/configuration.md § Mocks ("state is in memory until … the end of the project's
last session"). M-5 and M-6 read "session" as a person or agent does: an MCP client working in the
project holds it as `agnt run` does. The invariant `a-mock-has-a-holder` states that reading.

## The TLA+ module (`tla/`)

`DaemonProtocol.tla` models three clients (two in project A, one in project B) sharing one daemon,
two proxies (one per project), graceful stops (what `agnt daemon stop`, `agnt upgrade` and the
installer do), crashes, restarts (or a new binary replacing the old one) and reconnection. A proxy is
the project's; a project's proxies stop when its last registered session leaves.

Safety: `NoSilentLoss` (a connected client relies only on proxies that are open), `ListenerNeedsDaemon`,
`OpenIsPersisted`. Liveness, under weak fairness of the daemon's and the clients' own steps:
`NoOrphanListener` (once every client of a project is gone, its proxies stop listening), `LossIsTold`
(a live client that relied on a lost proxy eventually learns it, or the proxy comes back) and
`DaemonReturns`.

Four switches name the design choices; each configuration fixes them and states its expected verdict:

| configuration | KeepStateOnStop | TellOnReconnect | TellOthersOnStop | ReapUnclaimed | expected |
|---|---|---|---|---|---|
| `install` | no | no | yes | no | `NoSilentLoss` violated: stop, start, reconnect, and the client still relies on a proxy that is gone |
| `shared-stop` | yes | yes | no | yes | `NoSilentLoss` violated: one client stops a proxy another client of the project relies on |
| `restore-only` | yes | no | yes | yes | `NoSilentLoss` violated: a restored proxy nobody has claimed yet is reaped before its client reconnects |
| `no-reap` | yes | yes | yes | no | `NoOrphanListener` violated: clients that left while the daemon was down leave a restored proxy listening forever |
| `design` | yes | yes | yes | yes | no error |

`design` is a design that passes every property: keep the state across a graceful stop, tell a
reconnecting client what it lost, tell the other clients of a project when one of them stops a shared
proxy, and reap a restored proxy no session claims. agnt builds `design`:

| switch | where agnt does it |
|---|---|
| KeepStateOnStop | the production daemon keeps its state file (`daemon.StatePathForSocket`); each proxy is written when it starts, and a graceful stop leaves the file alone (`internal/daemon/proxy_persist.go`) |
| TellOnReconnect | the MCP server checks the proxies it started after every reconnect and tells the agent which are gone (`internal/tools/proxy_relied.go`); the daemon answers PROXY commands only after its restore |
| TellOthersOnStop | `PROXY STOP` raises a `proxy_stopped` incident for the project's other sessions (`tellProxyStopped`) |
| ReapUnclaimed | a restored proxy whose project has no session two minutes after the restore is stopped (`reapUnclaimed`) |

The other four configurations stay as the record of what goes wrong without each part. `install` was
agnt before that: the daemon never turned persistence on, so a stop or a crash restored nothing, and
nothing told a reconnecting client.

## Tools

- statewalk: model checking, TLA+ export, scenario generation and the run against a driver
  (`statewalk check | tlc | gen | run | contract`). The driver protocol is JSON lines on stdin and
  stdout.
- testwalk (optional): a test runner that reads `testwalk.kdl`, runs the Go tests through its Go
  driver and the models through statewalk, orders tests by their chance of failing, and reports each
  failure as it happens (`testwalk --tier unit|models|tla`, `--fail-fast`).
- TLC (tla2tools 1.8.0) runs in `eclipse-temurin:21-jre`; `tla/tlc.sh` fetches the jar to
  `~/.cache/statewalk/` once, as `statewalk tlc` does.
