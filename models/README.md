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
| `service-mocks.kdl` | The connection of a .NET app agnt started to the daemon, and the end of the session that holds its mocks |
| `proxy.md`, `chaos.md`, `mocks.md`, `service-mocks.md` | Each model's page of states, written from it by `pages.py`: a diagram, and what every state and step means |
| `pages.py` | Writes the pages of states; `--check` fails when one is behind its model |
| `tla/DaemonProtocol.tla` | A hand-written TLA+ module: several clients sharing one daemon, its restart or replacement, reconnection and who owns a proxy |
| `tla/DaemonProtocol_*.cfg` | One TLC configuration per design choice, each naming the verdict it expects |
| `tla/tlc.sh` | Runs TLC on every configuration in a container |
| `races/*.kdl` | Race models: the daemon's concurrency protections, one atomic step per action (see "Race models") |
| `races/unprotected/*.kdl` | A race model with its protection removed, kept whole where a `variant` would be nearly as long |
| `races/expect-violations.sh`, `races/drive.sh` | Check that every variant without its protection breaks; drive the race models through the real code |
| `driver/` | The statewalk driver (Go): binds every model to agnt's public surface |
| `run.sh` | Every check without testwalk: check and the pages, TLC, the TLA+ module, then the driver runs |
| `../testwalk.kdl` | The same checks as testwalk tiers, beside the Go tests (`make models` uses it when testwalk is installed) |
| `out/` | Everything a run writes (git-ignored) |

## Running it

```bash
make models                                   # or: models/run.sh
models/run.sh check tlc                       # only the model checks
MODELS=chaos FEATURES=transitions models/run.sh run
AGNT_BIN=/path/to/agnt models/run.sh run      # drive another build
```

With [testwalk](#tools) 0.8.0 or later on PATH, `make models` runs the tiers `models`, `models-pages` and
`models-tlc` of `testwalk.kdl` at the repository root instead: the same model checks, the TLA+ configurations as
`tlc` nodes (each one a test; the four rejected designs are `--expect-violation`, so a change that
stops them breaking is noticed) and the scenarios, each failure reported the moment it is found
with the command that reproduces it, and one verdict. `make testwalk` adds the Go
tests as a `unit` tier, scheduled failures first: tests that are new, failed recently or are
related to the change run before the rest. `make test-all` is the same: every tier, the race models
included. CI runs the model tiers in `.github/workflows/models.yml`.

A plain `testwalk` runs the tiers `unit`, `models` and `models-pages`, and no TLC: the TLC runs are in `models-tlc`
and `models-races-unprotected`, which are `named-only` and run when `--tier` names them.

After a change to `proxy.kdl`, `chaos.kdl`, `mocks.kdl` or `service-mocks.kdl`, write its page anew and commit it with the model:

```bash
models/pages.py            # every page; or models/pages.py chaos
```

The tier `models-pages` and `run.sh check` fail while a page is not what its model gives.

`testwalk fast` runs only the static checks (statewalk check and tlc, the TLA+ configurations, the pages of states) a
change reaches, with no build, the `named-only` tiers included. To run it before every commit:

```bash
testwalk hook install      # .git/hooks/pre-commit runs `testwalk fast --staged`; uninstall removes it
```

`run.sh` needs `statewalk` 1.9 or later and `python3` on PATH, docker for TLC, and Go. It re-enters itself under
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

Closing a world reports what did not end as it should: a failed `agnt daemon stop`, a daemon or an
`agnt run` that had to be killed, and every process still carrying the world's socket, with its
parent, its command line and whether the daemon launched it. A clean stop with a process the daemon
launched still running is a daemon bug. The report names the scenario by model, reset number and
steps, since statewalk does not send its name. It is the next reset's fault, and it is appended to the
file `AGNT_DRIVER_REPORT` names: statewalk drops a fault answered to `bye`, so the last scenario's
is seen only there and in the driver's log. CI prints that file and fails on it.

## What each model proves

Checking a model (`statewalk check`, TLC) never starts agnt: it proves the design. Only a run with a driver says
anything about agnt's code. So each model says on its `model` node what it is:

- `kind="application"`: a model of what agnt does. It is driven against agnt's real code, or it is on the
  `known-undriven` list in `testwalk.kdl`. That list is empty and may only get shorter: testwalk compares it with
  the merge base and fails an addition, so a new application model comes with its driver.
- `kind="concept"`: a model of a design. It never counts as testing agnt. There are two:
  `races/unprotected/autorestart-prune-race.kdl`, which exists to break, and `tla/DaemonProtocol.tla`, which
  compares design choices (testwalk counts every hand-written TLA+ module as a concept). The code beside the TLA+
  module is driven by `proxy.kdl`, where the daemon restarts and crashes under two clients.

agnt has one small state space per lifecycle or race, not one large one. Each is explored completely by check and
TLC. A full run against agnt is every scenario statewalk generates: every transition, every pair of transitions
that can follow each other, and for the lifecycle models and `design-walk-race` every refusal. It is not every path through the
model. Each step is one action sent to agnt and at least one look at its state.

| model | states | transitions | scenarios | steps | driven by |
|---|---|---|---|---|---|
| `proxy` | 9 | 12 | 141 | 496 | `driver/` |
| `chaos` | 64 | 15 | 193 | 860 | `driver/` |
| `mocks` | 54 | 10 | 120 | 582 | `driver/` |
| `service-mocks` | 31 | 11 | 78 | 464 | `driver/` |
| `proc-restart-race` | 15 | 12 | 24 | 98 | `internal/daemon` |
| `autorestart-stop-race` | 15 | 8 | 24 | 68 | `internal/daemon` |
| `proxy-restart-race` | 34 | 16 | 41 | 171 | `internal/daemon` |
| `proxy-reap-race` | 10 | 6 | 12 | 31 | `internal/daemon` |
| `session-end-race` | 44 | 15 | 47 | 203 | `internal/daemon` |
| `idle-exit-race` | 9 | 5 | 11 | 25 | `internal/daemon` |
| `reload-proxy-race` | 7 | 5 | 10 | 25 | `internal/daemon` |
| `scenario-save-race` | 10 | 7 | 14 | 41 | `internal/tools` |
| `daemon-stop-race` | 8 | 6 | 14 | 36 | `internal/daemon` |
| `autorestart-prune-race` | 11 | 8 | 18 | 50 | `internal/daemon` |
| `upgrade-lock-race` | 49 | 21 | 71 | 339 | `internal/daemonclient` |
| `scheduled-message-race` | 13 | 12 | 35 | 129 | `internal/daemon` |
| `proxy-config-race` | 15 | 8 | 24 | 79 | `internal/daemon` |
| `flow-stop-race` | 10 | 6 | 18 | 50 | `internal/proxy` |
| `design-walk-race` | 5 | 5 | 15 | 39 | `internal/proxy` |
| `daemon-replace-race` | 9 | 7 | 16 | 48 | `cmd/agnt` |

No model is too large for this. What the models leave out is stated in the header of each file. The spaces that have
no model at all are in "When a lifecycle gets a model".

## When a lifecycle gets a model

A term gets a model when it has states a person or an agent can tell apart through a public surface,
and people act on it with some actions refused in some states. Judged that way:

| candidate | model? | why |
|---|---|---|
| reverse proxy | yes, `proxy.kdl` | started, stopped, restarted through MCP; a stop of a missing proxy is refused; the daemon's restart must not lose it |
| chaos rules | yes, `chaos.kdl` | the switch, a rule's set, clear and `max_hits` expiry are visible through `chaos status`/`list_rules` and through what a client receives |
| mock services | yes, `mocks.kdl` | a mock listens or does not on its declared port; sessions and clients hold it; its end is the reported bug |
| an app's connection for its injected services | yes, `service-mocks.kdl` | dialed, greeted, ready, closed or refused, as the app sees it; the end of the last session can fall between any two |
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

### service-mocks (`service-mocks.kdl`)

Fixture `app-started`: a fresh daemon and project `P`, whose approved `.agnt.kdl` has `mocks { dotnet }`
and an autostarted script `app`; one session, `s1`. The script writes the `AGNT_SERVICE_MOCKS` it was
given to a file, and the driver speaks for the app over the real socket. Actors: `dev` (role
`developer`, a person with a terminal) and `app` (role `app`). `c1` and `c2` are two connections of the
same app: the same launch and process id.

| state | observed as |
|---|---|
| Project `Open`, `Ended` | `agnt session list --global` lists `s1` as `active`, or not |
| Connection `Away` | not dialed |
| Connection `Greeted` | the daemon sent the token from the variable |
| Connection `Ready` | the daemon said `ready`, and the connection is open |
| Connection `Closed` | it ended, with no message |
| Connection `Refused` | it ended after a `refused` line |

| action | performed by | rule |
|---|---|---|
| `Connection.dial` | the hello with the launch | S-1: answered with the launch's token |
| `Connection.list` | the list of services | S-2: the mocks, then `ready`; S-3: an older connection of the app closes |
| `Project.end` | `exit` in the session's shell | S-4: the connections close without a word, so the app keeps its mocks |
| `Connection.dialLate`, `listLate` | the same lines, after the session's end | S-5: refused, without the token when it was not sent yet |
| `Connection.leave` | the app hangs up | |

The rules are docs/design/2026-12-29-dotnet-service-mocks.md § 8 and § 10. The variants
`attach-unchecked` and `no-replacement` each take one protection of `Injected.attach` away and must break
their invariant.

A run checks every transition and every pair, and no refusal: each step the model forbids, such as listing
the services twice, is one the app has no line for. What the daemon does with a line that breaks the
protocol is in `TestServiceMocks_BadLines` (`internal/daemon/hub_service_mocks_test.go`).

## Race models (`races/`)

The lifecycle models above see agnt from outside, one step at a time. A race model looks inside: its
actors are goroutines and processes, and each action is one atomic step of the real code (a lock taken, a
map load or store, a process spawned, a listener accepting). Each model states the protection that keeps
an invariant, and the same model without it must break: its `variant "unprotected"`, a set of edits at
the end of the model's file (`autorestart-prune-race`'s is a whole model,
`races/unprotected/autorestart-prune-race.kdl`). Other variants keep part of the protection. `statewalk
check <model> --variant NAME` (and `tlc`, `gen`, `run`, `expand`) reads one as the model
`<model>-NAME`; a command without `--variant` ignores them. Variants and `kind` need statewalk 1.9.0 or later. Each
model was written from a race found in a review of the daemon, and each protection was added with it.

| model | actors | protection | invariant | the unprotected counterexample |
|---|---|---|---|---|
| `proc-restart-race` | two PROC RESTARTs of one id | the per-process gate (`Daemon.resourceOps`, `lockProc`): restart, stop and start of an id take it and look the id up again under it | one live process per id, and it is the registered one | both resolve `old`; r1 restarts it to `b`; r2 stops nothing, deletes `b`'s key, starts `c`: two run, `b` unreachable |
| `autorestart-stop-race` | the auto-restart monitor relaunching a crashed process, a stop of it | the order of a stop: withdraw the auto-restart registration, take the per-process gate, then look the process up (`lockProcForStop`); the monitor holds the gate from its check of the registration to the end of the launch | once the stop has answered, nothing of the process runs | the stop finds the exited process and answers "already stopped", or finds nothing between the two lifetimes and answers "not found"; the monitor then starts it |
| `proxy-restart-race` | two PROXY RESTARTs and a PROXY STOP of one proxy | the per-proxy gate, the same way | the incident owner and the persisted entry exist exactly when the registry holds a proxy | r2's Replace finds `old` stopped, retires r1's new owner and loses the swap: the proxy's incidents are dropped. Or a stop between r1's swap and its bookkeeping: a stopped proxy is persisted again |
| `proxy-reap-race` | the reap of a restored proxy that no session claimed, a session of its project coming back | the project's gate, held by the reap from its look at the sessions to the end of the stop (`reapIfUnclaimed`) and by SESSION REGISTER | a session never registers while a proxy of its project is condemned | the session registers between the look and the stop, and loses the proxy it came back for |
| `session-end-race` | two cleanups of a project's sessions, one SESSION REGISTER | the project gate (`Daemon.projectLifecycle`), held from the "last session?" scan to the session's removal, and taken by a registration | the project's work runs exactly when a session is registered; a joined session's work survives | each cleanup sees the other and neither retires the project; or the last one retires it under a session that just joined |
| `idle-exit-race` | the idle watcher, a client | the command admission gate (`commandAdmission`): the decision is taken with no command in flight, and refuses every later one | work a client was told was started is never killed by an idle exit | decide, connect, RUN answered, shutdown kills it |
| `reload-proxy-race` | a config reload restarting a script, the proxy event loop with a URL event of the old process | the loop checks the process again once the proxy is linked and stops the proxy if it has ended (`createURLProxies`); and the event queue: the reload removes the script's proxies by an event behind the old process's, and waits for it, 5s at most (`dropStoppedScriptProxies`) | no proxy to the old process runs beside its replacement | the loop finds the old process registered; the reload stops it, removes the proxies and starts the replacement; the loop then creates a proxy to the old port |
| `scenario-save-race` | a long replay, compare or refine with a result to save, a stop saving a new recording of the same name | the `versions` lock that every save of a scenario takes, and under it the check that the file still holds what was loaded (`finishWorkedOn`) | a recording that stop answered as saved stays the scenario | stop saves the new recording; the long action writes the version it had loaded over it. Without the lock (variant `check-only`) the stop comes between the check and the write; without the check (variant `lock-only`) the order is the same as with neither |
| `daemon-replace-race` | `agnt daemon restart`, the old daemon, the new one, another client | the old daemon's process decides (`daemonclient.OldDaemonGone`), never its socket | the old daemon is never killed while it stops; its work is never orphaned; it is reported as still running only when it is | the socket closes, the new daemon starts and kills the old one mid-stop as a zombie. Or (variant `silent-socket`) another client's new daemon answers and the restart gives up on an old one that has stopped |
| `upgrade-lock-race` | three clients upgrading one older daemon, one of them killed | a kernel file lock (`internal/filelock`) the others wait for; the version is read once it is held | one upgrade at a time; none is refused because another runs; no new daemon while the old one is seen stopping (the limits are in its header) | the lock file exists: the second client's connection fails. Or a killed upgrade leaves it, two clients judge it stale, and the second removes the first one's new lock |
| `scheduled-message-race` | the daemon delivering a scheduled message, a kill of it, the next daemon | the state file says "delivering" before the message goes out, and a delivery without an answer ends as `unconfirmed` (`Scheduler.unconfirmed`) | the message is never typed twice | the daemon is killed after the overlay typed the message, and the next one finds it pending and sends it again. Or the answer is lost and the retry sends it again |
| `proxy-config-race` | the proxy event loop creating a proxy, an edit and reload of the config | the loop reads the config again once the proxy is registered (`dropOutdatedProxy`) | after the reload the proxy runs with the config on disk | the loop reads the config; the reload lists the project's proxies and finds none; the loop then creates the proxy from the old config |
| `flow-stop-race` | a proxied call that ends, a stop of the flow recording | a request is counted when it begins and once it is recorded; the stop waits a moment until none is open and counts the rest (`FlowRecorder.waitIdle`) | a returned recording holds the call or counts it in `in_flight` | the client gets its answer; the stop returns the recording; the proxy then records the call nowhere (check finds a shorter one: a stop while the call still runs) |
| `autorestart-prune-race` | the auto-restart monitor relaunching a crashed process, autostart pruning scripts that are not in the config | the prune takes the per-process gate and looks the process up under it, and leaves the script alone when the gate is held (`pruneStaleScript`) | a running process has its script entry and is watched by auto-restart | the monitor removes the exited process; the prune finds none and removes entry and registration; the monitor starts the new process, which nothing watches |
| `daemon-stop-race` | the hub handling a SHUTDOWN command, the daemon's own `Stop` that the command wakes | a second hub stop waits for the first (go-cli-server), and `Stop` then for the process manager's one shutdown (`Daemon.awaitProcessesStopped`) | the daemon never exits while a managed process runs | the hub begins to stop the processes; `Stop` finds the hub already stopping and is answered at once; the daemon exits and a script runs on with nothing tracking it |
| `design-walk-race` | a stop that saves a design library recording, a discard from the other surface (panel or agent) | the recording's phase, which only `designWalk.move` changes: a discard is refused while a stop saves | what was reported as discarded is not on disk | the stop writes the library; the discard ends the recording and says so; the library is then in its place |

### Pause points

To drive one interleaving through the real code, a step must stop exactly between two atomic steps.
`internal/seams` provides that: a call site is

```go
if seams.Enabled {
    seams.At("proc.restart.removing")
}
```

and `Enabled` is a constant: `true` only in a `go build -tags statewalk` (`seams_on.go`), `false` in every
other build (`seams_off.go`), so the compiler deletes the branch and a normal binary carries no call, no
point name and no symbol of the package. Nothing shipped sets the tag: `make build`/`install-local` use
`DEV_TAGS` (the Makefile refuses one that contains `statewalk`), `make release`, `release.yml` and
`go install` use none. Three checks hold that:

- `internal/seams/absence`'s `TestNormalBuildHasNoSeams` builds agnt as `make build`, `make release`
  and `go install` do and finds no point name and no seams symbol in any of them (`go tool nm` and the
  binary's bytes), and finds all of them in a statewalk build, so the check cannot pass by looking in the
  wrong place;
- `release.yml` runs `go run ./scripts/check.go seams <binary>` on every release binary, and
  `make seams-absent` does it for a `make release`-style build;
- CI (`test-linux.yml`) vets the statewalk build and runs its race tests.

### The race driver

The driver is `internal/daemon`'s test binary built with `-tags statewalk`
(`statewalk_race_driver_test.go`, which skips unless `AGNT_RACE_DRIVER=1`). It speaks the statewalk
driver protocol and runs every actor as a goroutine calling the daemon function the model names
(`restartProcess`, `monitorProcess`, `stopProcess`, `restartProxy`, `stopProxyResolved`, `doCleanupExact`, SESSION REGISTER over the
daemon's socket, `watchIdle`, `pruneStaleScript`, `Daemon.Stop`, `ReconcileProjectConfig`) on a daemon from `NewForTest`, with real `sleep` processes and a real HTTP
app behind the proxy. Every point is armed; a step releases one actor and lets it run to the point that
ends the step (or its return). Only one actor runs at a time, so each arrival is that actor's.
Where no point can go, in vendored go-cli-server, something real holds the step: in `daemon-stop-race` a managed
process that answers SIGTERM only when it is told to.
`scenario-save-race` has a driver of its own in `internal/tools`, whose actors are `replaytest` calls;
it runs the protected model only, and its unprotected variants are for check and TLC.
`flow-stop-race` and `design-walk-race` have theirs in `internal/proxy`. In the first, the app and the client's
response writer hold the call, and one point holds the stop before it waits: that a call which ends wakes the
waiting stop is `TestFlowStop_KeepsACallTheClientHasTheAnswerTo`'s. In the second a stop or a discard can come at any
moment, so each one the model forbids is tried too, and has to be refused with the model's code.

Where a model kills a process, the driver starts one: its own test binary running a single test, which it steps
over stdin and ends with SIGKILL (`racedriver.StartProcess`, `Serve`). In `scheduled-message-race` that is the
daemon's scheduler, and the next one knows only the state file. In `upgrade-lock-race` (`internal/daemonclient`)
it is every upgrade and the older daemon; the new daemon is started by the upgrade. Those two daemons answer as
agnt's does but are not agnt's: what a real daemon does while it stops is `daemon-stop-race`'s.

`daemon-replace-race` (`cmd/agnt`) has real daemons: `agnt daemon start` from a normal build (`AGNT_BIN`), the other
client's `agnt daemon ensure`, and the restart as a process that runs `daemonLifecycle.restart` between two pause
points. The step that breaks the model, the new daemon's start killing the old one, is in go-cli-server. So the
old daemon is held from outside: it manages a script that answers SIGTERM only once a file exists, and its
`graceful-timeout` is an hour. Until then its listener is closed and its process runs. It counts as hung once the
restart's bound has passed since SHUTDOWN; the driver sets that bound to 10s in place of `DaemonStopBound`.

What every driver needs is in `internal/statewalk/racedriver` (a `statewalk` build only): the protocol loop
(`Main`), the actor parked at pause points (`Actor`), the process that can be killed (`Process`) and the replies. A package that drives a model of its own
calls `Main` from its test with the model's world.

```bash
models/races/drive.sh                                   # every driven model, against this tree
models/races/drive.sh proc-restart-race:unprotected     # an unprotected variant (against a build without its fix)
models/races/expect-violations.sh                       # every variant breaks under check and TLC
go test -tags statewalk -run '^TestRace' ./internal/daemon ./internal/tools   # each race's interleaving as a plain test
```

`internal/daemon/race_seams_test.go` forces each race's counterexample interleaving as a test. Each one
failed before its fix; a point added with a fix marks a place the code before it had too. `daemon-replace-race` has no
such test: cmd/agnt's `TestDaemonRestart_*` cover the restart command through `daemonLifecycle`'s injected probes,
and internal/tools' `TestDaemonToolRestart_*` the MCP tool's. The
driver of the lifecycle models checks its result: a launched process that outlives `agnt daemon stop` is a fault (`world.close`).

In `testwalk.kdl`: each race model's `check` is in the `models` tier and its `tlc` in `models-tlc`, the unprotected variants are in
`models-races-unprotected` (`expect-violations.sh`), and the driven runs in `models-races`. All but `models` are `named-only`.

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
  failure as it happens (`testwalk --tier <name>`, `--fail-fast`).
- TLC (tla2tools 1.8.0) runs in `eclipse-temurin:21-jre`; `tla/tlc.sh` fetches the jar to
  `~/.cache/statewalk/` once, as `statewalk tlc` does.
