# App-centric crawl: breakable dev apps, state setup, AI-authored scripts, procedural CI

Status: spec, 2026-12-17; revised the same day so that C2 onward is built on statewalk (§ 2–§ 10). It revises the crawl sections of [the coverage map design](2026-12-16-app-coverage-map.md) (§ The crawl, § Reaching a target, § Phases 2, 3 and 6), of [the Phase 1 spec](2026-12-16-app-coverage-map-phase1.md), and of [the design library](2026-12-16-design-library.md) (§ Crawl). Where this document and those disagree on the crawl, this one wins. Nothing here is built.

## Decision this implements

The user's direction (2026-12-17), in three parts:

1. **App-centric.** The crawl drives the app's flows and states, not only the links a page happens to show. It reaches the screens that matter and that a link walk never sees: the OIDC handoff, a declined card, a 3-D Secure challenge, a late webhook, the page an emailed link lands on.
2. **Breakable environments only.** It runs against a local or dev app that can be broken freely. It may click, submit, sign out and delete only when the operator has declared the environment disposable **and** agnt's checks pass: the target and every backend are loopback processes agnt launched, no live credential reaches them, every declared provider points at its mock, and sign-in is dev-oidc. These checks are evidence, not proof. They cannot see a provider the operator did not declare, or show that a database is disposable. So breakable rests on the operator's declaration, backed by checks that refuse loudly when they fail. Where the checks fail, the crawl uses the cautious defaults and says why.
3. **Procedural in CI, AI at authoring time.** CI runs statewalk scenarios generated from a model and never calls a model. In development, QA and crawl setup, the AI exercises the live app and reads its code. It writes the scripts and state setups, so that the sample of routes, test users and error states is representative. It writes more scripts when CI reports a gap. Exercising the app live with a model is too expensive per CI run; the scripts are the hand-off.

## Decisions (2026-12-17, user)

These are settled and are house rules for reviews of this spec:

1. **Models and bindings are reviewed like code.** They run nothing; everything that runs is a declared `.agnt.kdl` script bound by `agnt allow`. (This replaces the earlier "`states.json` is reviewed like code".)
2. **No built-in model.** The user's own coding assistant drives authoring (`bind_try`, `scenario_try`, `draft`); agnt calls no model, in any mode.
3. **B7 canary attribution may be "unverified".** An app that does not forward `X-Agnt-Crawl-Run` passes B7 as "attribution: unverified", and the report says so; it is not a failure.
4. **Breakable rests on the operator's declaration plus the checks,** not on proof. The residual-risk paragraph is in every breakable report.
5. **statewalk is the script format** (§ 2). agnt is statewalk's `ui` driver for web apps.

## What exists today (verified)

| Piece | Where | What it gives this spec |
|---|---|---|
| Link walker | `internal/coverage/crawl/crawl.go:198` `Run`, `Budget` at `:34`, ceilings at `:43-48` (200 pages, 30 min) | Breadth-first same-origin walk with page, route, sibling, depth and time budgets. Every cut is counted (`Skipped`, `Unvisited`). |
| Unsafe-link heuristic | `crawl.go:107-119` `unsafeWords`/`unsafePairs`, `SkipReason` at `:137` | Skips paths containing `logout`, `delete`, `pay`, `refund` and the like. This is the cautious default. |
| Headless crawl and navigation guard | `internal/daemon/designlib.go:452` `startDesignCrawl`, `:822` `guardNavigation` | A Chrome session through the dev proxy. Document navigations off-origin or unsafe by `SkipReason` are failed with `BlockedByClient` (`:839`). The crawl starts only from a project proxy (`:464-478`). |
| Scripted browser steps | `internal/replaytest/scenario.go:10-17` (`navigate`, `click`, `input`, `submit`), `Step` at `:33`, `Scenario` at `:176` | A step format the AI can write and a driver can replay. It has volatile-value controls: `IgnoreBodyFields`, `IgnoreQuery`, `IgnoreErrors`, `DOMSimilarity`. |
| Live driver | `internal/replaytest/driver.go:36` `Driver.Live` | Runs a scenario's steps against the real backend through the proxy. Today this is the "live lane" of `compare`. |
| Mocks and their state | `internal/mocks`: `Set.AddFault` `faults.go:66`, `Set.Trigger` `web.go:112`, `Set.Start` (playbooks) `playbook.go:207`, `Set.Reset` `mocks.go:485`, `Set.Calls` `mocks.go:513`, `Set.Origins` `mocks.go:452`, `Set.Now` `mocks.go:471` and the unexported `advance` `:477` (the `advance_time` event that exposes it is being built by the time-control work and is not on main yet) | Every state primitive the crawl needs from the provider side: faults, events (dispute, bounce, open, renewal), scenario playbooks, reset with a seed, the call log, and the mock clock. |
| Mock env injection | `internal/daemon/outbox.go:223` `launchEnviron`, `internal/daemon/mocks.go:154` `mocksEnv` | Scripts agnt launches receive `AGNT_MOCK_<SERVICE>_URL` and the related variables. A script whose own env overrides one is logged as `mocks_env_overridden` (`mocks.go:174`). |
| Live-key refusal | `internal/mocks/redact.go:19` `liveKeyRe`, `:32` `liveKey` | A mock refuses a request that carries a live key. |
| App entry points | `internal/mocks/playbook.go:55` `appSpec` (`.agnt/mocks/app.json`); link flows `playbook_links.go:34-61` | Declared app requests (checkout, complete, refund, subscribe, order and account state, link flows with `setup`/`start`/`confirm`/`state`). |
| Personas | `internal/devoidc/issuer.go:40` `Persona`; `handler.go:390` `switchPersona` (sets the persona cookie, clears the app's session cookies, redirects to the client's login path); `handoff.go` (`.agnt/handoffs`, at most 10 requests each) | Signing in as each test user through the app's own login. |
| Approval binding | `internal/config/trust.go:96` `LoadAllowedConfig`; AGENTS.md design rule 9 | Anything agnt runs from `.agnt.kdl` is bound to the approved file hash. |
| Declared commands | `internal/config/agnt.go:501` `ScriptConfig` (`run`, `command`, `args`, `shell`) | A seed or reset hook can name a declared script, so it is bound to `agnt allow` like any script. |
| Flow recordings | `internal/proxy/flow_recorder.go:65` `FlowRecording`; saved under `.agnt/flows` (`internal/flowhistory/store.go:36`) | The API calls a session made. Used as evidence and for `from_recording`, not as the script format. |

What does **not** exist: a breakable-environment check; state setup inside a crawl; a crawl that runs scripted steps; personas inside the crawl's own browser; seed or reset hooks; `.agnt.kdl` `setup` is only the first-run nudge TTL (`agnt.go:120-124`), so the name is taken.

## 1. The safety guard

### Run states and what each may do

```
preflight ──fail──► guarded (link walk only) ──► done (exit as § 8)
    │pass
    ▼
verifying ──fail──► guarded (link walk only) ──► done
    │pass
    ▼
breakable ──any in-run failure──► stopping (reset, publish nothing more) ──► done (exit 1)
```

- **Preflight and verify failures** are about the environment. The run continues as a guarded link walk. Every script is `needs breakable`, and the failed check is named.
- **A failure once breakable** stops the run: an in-run check, a receipt change, or a failed reset. Stopping runs the reset hook with its own deadline of 120 s, and the run exits 1.
- **A script failure** is not a run failure. The script is `failed`, the reset runs, and the next script starts.

| Action | preflight | guarded | verifying | breakable | stopping |
|---|---|---|---|---|---|
| Read config, OS socket table, the process env record, `.env*` files | yes | — | — | — | — |
| Browser GET/HEAD/OPTIONS | no | yes (paths filtered by `SkipReason`) | canary only | yes | no |
| Any other browser method (submit, fetch POST, sign-out, delete) | no | **blocked, every resource type** | no | yes | no |
| Seed and reset hooks (declared scripts) | no | no | no | yes | reset only |
| Mock state (fault, event, playbook, time, `Set.Reset`) | no | no | `Set.Reset` only | yes | `Set.Reset` |
| Persona sign-in | no | no | no | yes | no |

**Guarded** extends today's design-library crawl.

- **Today:** `guardNavigation` intercepts document navigations only (`designlib.go:832-847`).
- **C1 extends the same `Fetch` handler to:**
  - every resource type, using `Target.setAutoAttach` with `waitForDebuggerOnStart` so iframes and workers get it too;
  - refuse every method except GET, HEAD and OPTIONS.
- **Result:** in an unknown environment, a page that POSTs on load is refused in the browser.
- **Remaining risk, stated in every guarded report:** a GET handler that writes on the server.

Scenarios never perform, reset or advance in guarded (§ 3).

### Breakable: checked before any write

Breakable is reached only if every preflight check passes (all passive: no request leaves agnt) and then the verify step passes. Each failure is a loud refusal that names the check and the evidence, and the run ends in guarded.

| # | Check (preflight, passive) | How | Refusal |
|---|---|---|---|
| B1 | Operator opted in | `crawl { breakable }` in `.agnt.kdl`, loaded through `LoadAllowedConfig` (`trust.go:96`), so it is bound to `agnt allow`. | "breakable is not declared in the approved .agnt.kdl" |
| B2 | Every backend is loopback | The proxy target **and every declared `api-origin`** resolve only to loopback addresses (127.0.0.0/8, ::1). The resolved address is pinned for the run in two places, so DNS cannot change mid-run:
- the browser's host resolver is mapped to it (Chrome `--host-resolver-rules`);
- the proxy's upstream dialer is pinned to it for the run (C1 adds a per-run dial override on the `ProxyServer` transport). | "api-origin api.dev.example resolves to 10.0.0.4, not loopback" |
| B3 | Every backend is this project's | Each loopback port in B2 is held by a process agnt manages **for this project**, or by a descendant of one. Today's `managedTreeChecker` (`port_preflight.go:151`) answers "managed by agnt", not "by which project". C1 adds a project-scoped variant: it walks the listener's ancestors to a managed PID, then maps that PID through the process registry to its `ProjectPath` and process id. The ancestor walk covers wrappers such as `npm run` and nodemon. Remedy when refused: start the server through `agnt run` or a declared script. | "port 4000 is held by pid 812, which no script of this project started; start it with a declared script" |
| B4 | No live credential reaches the app | **Env record (new in C1):** for each process id, the exact env that `launchEnviron` (`outbox.go:223`) produced at launch. For each credential variable in the provider table, the record keeps the value's **class**, worked out at launch (`test`, `live`, `mock-token` or `unknown`), together with a 6-character prefix. Every other secret value is kept only as a hash. When `launchEnviron` returns nil, the process inherits the daemon's environment (`outbox.go:227-229`), and the record stores the daemon's `os.Environ()` classified the same way. Today's `launchEnv` (`daemon.go:345`) holds only the env before secrets are injected. **Check:** for each declared provider, read the credential variables named in the provider table from that record **and** from every `.env*` file in the project, except `*.example` and `*.sample`. Each must hold a value the provider documents as test-only, or the mock's configured token (`mocks.services.<svc>.token`, `config/mocks.go:66`). A live-shaped value anywhere fails. | "STRIPE_SECRET_KEY in .env.local is a live key (sk_live_…)" / "POSTMARK_SERVER_TOKEN is not POSTMARK_API_TEST or the mock's token" |
| B5 | Every declared provider points at its mock | Each declared provider's base-URL variable (provider table) must equal that mock's URL. The value is resolved from the env record and the `.env*` files, with the app's own precedence: a `.env*` file wins over the process env, unless `crawl { env-precedence "process" }` says otherwise. A provider with no base-URL variable (an SDK that hard-codes its host) needs a documented route to the mock (`Info.Override`). Otherwise it is `unverified` and breakable is refused. | "AGNT_MOCK_STRIPE_URL is overridden in .env.development" |
| B6 | Sign-in is dev-oidc | `crawl { issuer-env "OIDC_ISSUER" }` names where the app reads its issuer. Its value, resolved by B5's rules, must equal the dev-oidc issuer URL. An app without sign-in declares `crawl { no-sign-in }`. In-run, any redirect to an origin off the allowlist stops the run, so a login that still goes to a real IdP is caught on its first use. | "OIDC_ISSUER is https://login.example.com, not dev-oidc" |

**Verify** runs only after B1–B6 pass.

- **B7 canary.**
  - **Declared:** each declared provider names a canary in `.agnt.kdl`, so it is bound to `agnt allow`. It is not declared in `app.json`, which is unbound by design (AGENTS.md rule 9). The form is `canary "stripe" path="/api/products"`.
  - **GET only:** the method is always GET. A canary with any other method is refused at load.
  - **The check:** verify calls `Set.Reset(run_seed)`, sends the canary through the proxy, then requires at least one new call on that provider's mock (`Set.Calls`, `mocks.go:513`).
  - **Attribution:** for the whole run the crawl holds an exclusive **mocks lease** on the project. During the lease, the `mocks` tool's mutating actions, the panel and playbooks refuse with "a crawl owns the mocks until <time>". Reads still work. Calls the app makes on its own, from background jobs or a user's own tab, can still land. So a canary's calls are counted only if they carry the canary's run nonce: the crawl sends `X-Agnt-Crawl-Run`, and the app must forward it to providers. Without that, B7 passes with "attribution: unverified", and the report says so.
  - **What it proves:** B7 only shows the app is wired to the mock. A GET against the real provider with a test credential (B4) has no effect, so even a wrong result is safe.
- **Run receipt.** On success, the run records:
  - the approved config hash;
  - the pinned addresses;
  - each backend's PID and process start time;
  - the identity of the project's `projectMocks` instance, which a config change replaces and nothing mutates (`daemon/mocks.go:16-22`), so `Set.Reset` leaves it unchanged;
  - the dev-oidc config generation.

  The receipt is rechecked before every script, and by a watcher every 2 s during one. A change stops the run.
- **`run_seed`** is nonzero. It comes from `--seed`, or is derived from the run id, and is printed in the report so a run can be replayed.

**In-run checks (breakable).**

- **Live-key hit.** A live-key hit on any mock stops the run. Today the in-request detector (`redact.go:19`, `(sk|rk|pk)_live_`) knows Stripe's shapes only. C1 extends it from the provider table, one regex per provider whose live keys have a shape. Providers whose live and test keys look the same rely on B4, and the report says so per provider.
- **Origin allowlist.** The crawl's browser enables `Fetch` for every resource type (with `Target.setAutoAttach` for iframes, popups and workers) and fails every request to an origin other than:
  - the proxy origin;
  - the dev-oidc issuer;
  - mock origins (`Set.Origins`, `mocks.go:452`);
  - B2-verified `api-origin`s.
  
  WebSockets cannot be filtered by `Fetch`. The crawl watches `Network.webSocketCreated`, and a socket to any origin off the allowlist stops the run.
- **Expected provider calls.** A scenario whose model bindings name a provider must cause at least one call on that mock, or it fails: "expected a call on <provider>; none came".

**Provider table.** This ships with agnt and is extended per mock. Each row is checked against the provider's docs.

| Provider | Credential variables (defaults, overridable per project) | Safe value | Base-URL variable |
|---|---|---|---|
| Stripe | `STRIPE_SECRET_KEY`, `STRIPE_API_KEY` | `sk_test_…`, `rk_test_…` | `STRIPE_API_BASE` or the mock override in `Info.Override` |
| Postmark | `POSTMARK_SERVER_TOKEN`, `POSTMARK_API_TOKEN` | `POSTMARK_API_TEST`, or the mock's `token` | per `Info.Override` |
| Others | from each mock's `Info()` | the documented test credential, or the mock's configured one | from each mock's `Info()` |

**C1 ships rows for all 13 mocks.** Each row cites the provider's docs.

A provider with no documented way to tell a test credential from a live one, and no mock token configured, is `unverified`, and breakable is refused.

**What agnt cannot verify, in every breakable report.** This is one fixed paragraph:

- server-to-server calls to services that are **not** declared providers;
- credentials the app reads from places other than its env and `.env*` files, such as a secrets manager or a config file;
- a database that is not disposable.

B1 is the operator's statement that the environment is disposable and isolated. The docs say this next to the setting, and the report repeats it.

**Unknown environments** never reach breakable, because without B1 the run is guarded.

## 2. Models are the script format: statewalk

**Decision (house rule, 2026-12-17): statewalk is the script format.** It replaces the replaytest scenarios and `states.json` that this section specified before (rounds 1–3). A crawl is no longer a list of hand-written step scripts. It is a **statewalk model** of the app's lifecycles, plus a **bindings file** that tells agnt how to perform and observe each part of that model in a browser. statewalk generates the scenarios (every transition, every pair of transitions, every forbidden attempt) and runs them through a driver. **agnt is that driver.**

Why statewalk rather than our own scripts:
- **Coverage is defined by the model,** not by a list the AI keeps. `statewalk gen` writes `transitions.feature`, `pairs.feature` and `refusals.feature` (`statewalk/docs/cli.md:30`), and `run --coverage` reports each item as `covered`, `missing` or `no_surface` (`cli.md:177-203`). "Representative" becomes measurable: every transition, pair and refusal ran.
- **The model is checked before anything runs.** `statewalk check` explores the model's states (invariants, deadlocks, unreachable moves), and `statewalk tlc` model-checks it with TLC (`cli.md:28-29`). An invariant such as "a paid order never goes back to unpaid", checked by TLC with the late, duplicate and out-of-order webhooks as environment actions, is a guarantee no crawl of pages gives.
- **agnt already uses it on itself.** `models/*.kdl`, `models/driver` and the `models` tier of `testwalk.kdl` drive agnt's own lifecycles through statewalk. The protocol types this spec needs already exist there in Go (`models/driver/main.go:32-72`).
- **Failures replay.** On a mismatch statewalk reports the shortest path from a fresh reset that reproduces it (`statewalk/README.md:4-6`, `cli.md` § `reproduced`).

What the replaytest work still gives: its selector and DOM-signature code, reused by the bindings' observation predicates (`internal/replaytest/scenario.go`).

### Files

| File | Written by | Reviewed as | Lives at |
|---|---|---|---|
| `<name>.kdl` | the AI, from the app's code | code, in the diff | `models/` at the project root (configurable: `crawl { models "path" }`) |
| `<name>.agnt.json` (the bindings) | the AI | code, in the diff | beside its model |
| generated `.feature` files | `statewalk gen` | not committed | `models/out/` (git-ignored) |
| run output, coverage, captures | agnt | — | `.agnt/crawl/runs/<run_id>/` |

Models do **not** live under `.agnt/`: projects commonly git-ignore `.agnt/` (this repository does, `.gitignore:53`), and the Phase 1 spec moved its baseline out of `.agnt/` for the same reason (Phase 1 C7). `models/` is statewalk's and testwalk's convention, and agnt's own repository uses it (`models/README.md`).

Models and bindings are **data**. They can name only fixtures, personas, providers and mock operations declared elsewhere, and they cannot define a command. Everything that runs on the host (seed and reset hooks) is a declared `.agnt.kdl` script bound by `agnt allow` (AGENTS.md rule 9), as before.

### The model (statewalk KDL, unchanged language)

The AI writes ordinary statewalk. The parts this integration relies on, all existing statewalk features (`statewalk/README.md:39-127`):

| statewalk | Means in a web app |
|---|---|
| `machine`, `state`, `instance` | A lifecycle the UI shows: an order, a subscription, a session, a form. |
| `state … observe="…"` | The contract's sentence for how a person sees the state. The bindings make it machine-checkable. |
| `actor … role=` | A test user; each role maps to a dev-oidc persona in the bindings. |
| `fixture` | A seed: the bindings map it to a declared `seed` script. |
| `action … roles` + `control "Name" adapter="ui"` | What a person does, and the accessible names of the controls they use, in order. |
| `refusal "code" from= reason=` | What the UI must refuse, and the code the bindings recognise. |
| `action … environment=#true` | Something that happens to the app: a webhook arrives late, twice or out of order; a card is declined; an email arrives; a bounce. The bindings map each to a mock operation. |
| `clock by=` / `clock to=` on an environment action | Time passing on the provider side: the shared mock clock's `advance_time`. |
| `invariant` | What must always hold. Checked by `statewalk check` and TLC over the model, and against observed `fields` after every step at run time. |
| `move … surface="api"` | A move the UI offers no control for; on the `ui` adapter it is passed over and counted `no_surface` (`cli.md:291-293`). |

### The bindings (`<name>.agnt.json`)

```json
{
  "version": 1,
  "model": "checkout",
  "roles": {"customer": {"persona": "member"}, "manager": {"persona": "admin"}},
  "fixtures": {"one-cart-item": {"seed": "seed-cart", "start": "/cart"}},
  "machines": {
    "Order": {
      "instances": {"o1": {"locate": {"framework": "redux", "path": "$.orders.byId[0]"}}},
      "states": {
        "Draft":     {"route": "/cart", "framework": {"redux": "$.orders.byId[0].status == 'draft'"}},
        "Declined":  {"route": "/checkout", "dom": "[role=alert][data-reason=declined]"},
        "Paid":      {"route": "/orders/:id", "beacon": "Order.o1 = Paid"}
      },
      "fields": {"total": {"dom": "[data-testid=order-total]", "parse": "money-minor"}},
      "actions": {
        "submit":  {"steps": [{"control": "Checkout"}, {"fill": "#card", "value": "{{test.stripe.card_visa}}"}, {"control": "Pay"}]},
        "decline": {"environment": {"fill": "#card", "value": "{{test.stripe.card_declined}}", "then": {"control": "Pay"}}},
        "webhookLate":     {"environment": {"mock": {"event": {"service": "stripe", "name": "webhooks_hold"}}}},
        "webhookArrives":  {"environment": {"mock": {"event": {"service": "stripe", "name": "webhooks_release"}}}},
        "renew":   {"clock": {"service": "stripe"}}
      },
      "refusals": {"order_paid": {"dom": "[role=alert][data-code=order_paid]"}}
    }
  }
}
```

Rules, each checked when the bindings load (an error names the path in the file):
- **Every model element the run needs is bound,** or listed in `"unbound"` with a reason. An unbound allowed step is answered `unsupported` (statewalk then reports it NOT CHECKED, never passed: `statewalk/README.md:162-166`).
- **`control`** clicks the element whose role and accessible name match the model's control name, found through the browser's accessibility tree (CDP `Accessibility.queryAXTree`). Zero or several matches fail the step and name the control. Selectors (`fill`, `click`) follow the earlier rule: `data-testid`, `id`, role plus accessible name, or `nth-of-type`; never text that varies.
- **Placeholders** keep the earlier forms (`{{test.<provider>.<name>}}`, `{{persona.<name>.<claim>}}`, `{{run.<name>}}`, `{{mockcall…}}`); a missing value fails the step and names it.
- **State predicates** (§ 4) are evaluated in a fixed order: beacon, then framework adapter, then route and DOM. A state's predicate may combine them; all its parts must hold.

### `.agnt.kdl` additions

The C1 `crawl { }` block (§ 1) gains, all bound to `agnt allow`:

```kdl
crawl {
    // … C1 settings unchanged …
    models "models"                 // where models and bindings live; default "models"
    statewalk "statewalk"           // the executable; default: on PATH
    adapters "redux" "xstate"       // the framework adapters this app opts into (§ 4)
    max-dom-only 0.5                // CI: fail (exit 3) when more than this share of observed states is dom-only; optional
    tlc                             // CI: also run statewalk tlc (needs docker); optional
}
```

`seed`, `reset`, `persona-check` and `persona-login-click` keep their C1/C2 meaning. A seed named by a model fixture must be declared here.

## 3. agnt as statewalk's `ui` driver

`agnt crawl driver` is a statewalk driver (protocol v1, JSON lines on stdin and stdout: `statewalk/docs/cli.md:247-266`). statewalk starts it: `statewalk run models/checkout.kdl models/out/checkout --driver "agnt crawl driver --run <run_id>" --adapter ui`. It talks to the daemon over IPC, so it is a thin process; the browser, mocks and run state stay in the daemon.

The protocol types move from `models/driver/main.go:32-72` into a new package, `internal/statewalk/proto` (request, reply, predicted). `models/driver` keeps its own copy, because it must never import agnt's internals (`models/driver/main.go:5-7`).

**Every verb runs inside a C1 crawl run** (`agnt crawl run` creates it; the driver attaches by `--run`). A driver started with no run refuses `hello` with a fault naming `agnt crawl run`. The run state decides what each verb may do, per C1's permission table (§ 1): in `guarded`, only `hello` and `observe` work, and `perform`, `reset` and `advance` answer `unsupported` with "needs breakable" (statewalk lists them NOT CHECKED).

| Verb | agnt does | Answers |
|---|---|---|
| `hello` | Reports `adapters: ["ui"]` and `capabilities`, which include `clock` only when a declared provider's mock has time-based behaviour (the shared clock, `internal/mocks/clock.go`). | `ok` |
| `reset {fixture}` | C2's per-scenario setup, in order: the reset hook, `Set.Reset(run_seed)` (`mocks.go:496`), clear browser storage for the proxy origin, the fixture's seed script, sign-in of the scenario's first actor's persona (C2 persona sign-in, unchanged), then navigate to the fixture's `start`. | `ok`; `unsupported` when the fixture has no binding or seed (statewalk: `fixture-unsupported`, `cli.md:251-253`); `fault` when the reset or seed fails (this also stops the run, per C1). |
| `perform {machine, action, instance, actor, role, args, expect}` | Switches to the actor's persona if it differs (C2 sign-in). Runs the action's bound steps. For an environment action, performs its mock operation (`Set.AddFault` `faults.go:66`, `Set.Trigger` `web.go:112`, `Set.Start` `playbook.go:223`, or an `open_link`). Then waits, up to the step timeout, until the predicted states in `expect` are observed, or a bound refusal is. statewalk never waits on a timer; waiting is the driver's job (`statewalk/README.md:169-171`). | `done`; `refused {code}` when a bound refusal's evidence appears; `refused {uncoded: true}` when the control is disabled or absent and no code is visible; `unsupported` when the action has no binding; `fault` when the driver breaks (never a product verdict). |
| `advance {clockBy, clockTo}` | `Set.Trigger(<service>, "advance_time", {"by": …})` (`clock.go:167`), then waits for the bound states as for `perform`. `clockTo` names an instant the bindings resolve. | `done`; `unsupported` when no clock binding exists. **Only provider-side time moves.** The app's own timers and cron jobs do not; a model step that needs them is NOT CHECKED, and the report says so. |
| `observe {machine, instance}` | Evaluates the instance's state predicates (§ 4) and its bound fields. Stages a capture of the page under the state (Captures, below). | `ok {state, fields}`; when **no** predicate matches, `ok {state: "?unmatched"}` plus the evidence, which statewalk reports as a mismatch and the audit (§ 7) records; when **several** match, `fault` "ambiguous bindings: Draft and Paid both match", a bindings bug and never a product verdict. |
| `bye` | Ends the scenario; the run's next `reset` starts the next one. | — |

### State setup (from the C2 design, unchanged except where noted)

The driver's `reset` and `perform` use this setup. What this section calls a script is one statewalk scenario.

**Persona sign-in.** The script's persona signs in at the start, and so does each `persona` step. Each sign-in does this:

1. **Clear state.** For the proxy origin: storage (`Storage.clearDataForOrigin`: cookies, localStorage, sessionStorage, IndexedDB) and the dev-oidc persona cookie. A fresh profile is already clear for the first sign-in.
2. **Get same-origin.** Load the proxy origin's dev-oidc page (`/__agnt/oidc/…`, `issuer.go:27`, served on the proxy by `internal/proxy/devoidc.go:98`). The next POST is then same-origin, as `switchPersona` requires (`handler.go:391`).
3. **Switch persona.** Submit `persona=<name>&client=<id>` to the switch endpoint from that page. The crawl's caller is local, so every declared persona is allowed (`issuer.go:96-100`). dev-oidc sets its persona cookie, clears the app's session cookies, and sends a 303 to the client's `login-path` (`handler.go:405-409`).
4. **Follow the login.** If the login page shows a button rather than redirecting, the crawler clicks `persona-login-click`. The browser then goes through dev-oidc's authorize to the app's callback, waiting on `wait for=url` for the callback, with a 15 s limit.
5. **Prove the identity.** `persona-check` must return that persona's `email` claim. Anything else is `setup_failed: signed in as <got>, expected <persona>`. A script never runs as an unproven persona. `anon` skips steps 3–5, and its check must return no identity.

**Seed.** `crawl.seed` names a `seed` entry. The declared script runs through the process manager and must exit 0 within `seed-timeout`.

**Reset.** This is required in breakable mode: B1 refuses `breakable` without a `reset`. It runs before the first script and after every script, whether it passed, failed, timed out or was cancelled. Cancellation waits for the reset, up to a 120 s deadline. A reset that fails or overruns stops the run.

**Mock state.** Bound environment actions call `Set.AddFault`, `Set.Trigger` and `Set.Start`, and `advance_time` once that lands.

- **`advance_time`** has landed (`internal/mocks/clock.go:167`); a model's clocked environment actions use it through the driver's `advance`.
- **Between scripts:** `Set.Reset(run_seed)` runs after every script (`mocks.go:485`). It clears faults, the call log and idempotency state, sets the clock offset to 0, and reseeds ids. Every script therefore starts from the same mock state.
- **Declines:** a decline comes from a published test value, as on the provider's sandbox, not from a fault.

**Outbox.** Mail the mocks accept is added to the project's outbox (`daemon/mocks.go:61-65`) only when `.agnt.kdl` has an `outbox` block. A model with an `open_link` binding therefore needs one. Preflight checks this and refuses the script with `setup_failed: no outbox block`. At script start the crawler records the outbox's message count. An `open_link` binding (an action step `{"open_link": {"to", "subject", "link", "as"}}`) then works like this:

- **Which message:** it takes the newest message **after** that cursor, addressed to `to`, whose subject matches. It waits for one up to the step timeout.
- **Which link:** the link must match `link`. Zero or several matching links fail the step.
- **How it opens:** it uses `playbook_links.go`'s link capture and opens the link as the given device:
  - `scanner`: no cookies, HEAD then GET, as in the link playbooks;
  - `anon`: a fresh context;
  - a persona: that persona's signed-in context.

**Order for one script:**

1. Check the receipt. Before the first script only, run the reset hook and `Set.Reset(run_seed)`, so the first script starts clean.
2. Seed.
3. Sign in the persona.
4. Run the steps.
5. Reset: the hook, then `Set.Reset`.
6. Publish the staged captures, only if every step passed **and** the reset succeeded (Captures, below).

A failure is recorded with its stage. A failed script publishes nothing.

**Serial execution.** A breakable run executes one script at a time. The app's database, the mocks `Set` and the outbox are shared, so a breakable run never runs sessions in parallel. Guarded link walks keep today's two sessions.

**Roles and personas.** Each model role maps to a dev-oidc persona; an actor whose role has no persona binding is a bindings load error. Sign-in follows the State setup subsection above (switch, follow the login, prove with `persona-check`).

**One scenario at a time.** Scenarios run serially, as C2 required: the database, the mocks `Set` and the outbox are shared.

**Captures** are staged at every `observe` and keyed by the coverage map's `TargetKey` with `p=<persona>`, `d=@seed:<fixture>`, and `u=<Machine>.<State>`. They publish only when the scenario passes and the reset after it succeeds (unchanged C2 rule), feeding the design library and the coverage map one entry per model state.

## 4. Identifying the current state: framework-level

**DOM-only inference is unreliable.** A DOM is not a state: the same state renders differently with different data, and different states can render alike. So a state predicate binds, in order of reliability, to:

1. **The agnt state beacon** (new, opt-in): the app calls a documented agnt API from its own code, `window.__agnt?.state({machine: "Order", instance: "o1", state: "Paid", fields: {total: 4200}})`. It is a no-op without agnt, since `window.__agnt` exists only in pages served through agnt's dev proxy. This is the most reliable binding, because the app names its own state, and it works with any framework or none. Beacon values are untrusted page data, treated like other page telemetry.
2. **A framework adapter** (opt-in per app in `crawl { adapters … }`), reading state the framework exposes through a **documented** hook. See the table below. agnt does no reverse engineering: an adapter exists only where the framework documents the hook for tools.
3. **Route and DOM evidence**: the route template (`internal/coverage/template.go`) plus selectors, text and the replaytest DOM signature. This is always available and always the weakest; a state bound only this way is marked `dom-only` in reports.

**Framework hooks, checked against each framework's own documentation (2026-12-17).** Only hooks a framework documents for tools are used. Where none exists, the app uses the beacon.

| Framework | Documented hook | agnt adapter | App opt-in needed | Source |
|---|---|---|---|---|
| Redux (incl. Redux Toolkit) | The Redux DevTools **client API**: the app calls `window.__REDUX_DEVTOOLS_EXTENSION__.connect(opts)` and sends `init`/`send` with state and actions (`Methods.md`). The extension's `postMessage` wire protocol is internal and is **not** used. | `redux`: agnt's injected script, which runs before the app, provides an object with the documented `connect` contract and receives `init` and `send`. If the real extension is already present, agnt forwards every call to it unchanged, so the developer's extension still works. | The app must already send to DevTools (RTK's `configureStore` `devTools`, or the enhancer). RTK disables it in production builds by default; agnt targets dev builds. | [Methods.md](https://github.com/reduxjs/redux-devtools/blob/main/extension/docs/API/Methods.md), [README](https://github.com/reduxjs/redux-devtools/blob/main/extension/README.md) |
| Zustand | The `devtools` middleware delegates to the same Redux DevTools client API. | `redux` covers it. | The app wraps the store in `devtools(...)`; `enabled` defaults to dev only. | [Zustand devtools](https://zustand.docs.pmnd.rs/reference/middlewares/devtools) |
| XState v5 | The `inspect` option (`createActor(machine, { inspect })`) or `actor.system.inspect(cb)` receives `@xstate.snapshot` events. There is no global; it attaches only from app code. | `xstate`: agnt exposes `window.__agnt.xstateInspect`, a function the app passes as `inspect` in dev. Snapshots map directly to model states, so this is as reliable as the beacon. | Yes: one line in app code, gated to dev. | [XState v5 inspection](https://stately.ai/docs/xstate/v5/inspection) |
| Pinia / Vue | `@vue/devtools-api` documents only the producer side, which pushes into Vue DevTools. No documented way exists for an outside script to read store state. | **None.** Use the beacon. | — | [Vue DevTools plugins API](https://devtools.vuejs.org/plugins/api) |
| React, Vue (devtools global hooks) | `__REACT_DEVTOOLS_GLOBAL_HOOK__` and `__VUE_DEVTOOLS_GLOBAL_HOOK__` are internal and undocumented. | **None, by rule:** no reverse engineering. | — | [React Developer Tools](https://react.dev/learn/react-developer-tools) (user docs only) |
| Routers (React Router, Next.js App Router, Vue Router, SvelteKit, Angular) | None documents a global with the current route; each exposes it only to app code (`useLocation`, `usePathname`, `router.currentRoute`, `page`, `Router.url`). | **None.** Route comes from the browser (next row) plus agnt's route template. An app that wants the framework's own route name sends it with the beacon. | — | [React Router](https://reactrouter.com/api/hooks/useLocation), [Next.js](https://nextjs.org/docs/app/api-reference/functions/use-pathname), [Vue Router](https://router.vuejs.org/api/), [SvelteKit](https://svelte.dev/docs/kit/$app-state), [Angular](https://angular.dev/api/router/Router) |
| Browser (all apps) | The Navigation API (`window.navigation`, `currententrychange`, `navigatesuccess`) sees same-document navigations, including `pushState`. Fallback: History API plus `popstate`, which does not fire on `pushState`, so agnt also wraps `pushState` and `replaceState`. | `navigation`: built in, always on. It supplies route changes to the route-and-DOM layer. | No | [Navigation API](https://developer.mozilla.org/en-US/docs/Web/API/Navigation_API), [popstate](https://developer.mozilla.org/en-US/docs/Web/API/Window/popstate_event) |

So, in practice: **Redux, Zustand and XState apps get framework-level state with little or no change. Every other app gets it through the beacon (one call per state change) or falls back to route and DOM (`dom-only`).** The live panel and the audit say which layer identified each state.

Every adapter runs in the page through agnt's injected script, reads only, and reports untrusted values; a hook that is absent makes the adapter report `unavailable`, never a guess.

## 5. Authoring: the AI writes the model

agnt calls no model; the user's own AI does the authoring (house rule). Its loop:

1. **Read the code**: routes, forms, guards, roles, error branches, stores, state machines, provider calls. Write `models/<name>.kdl` and `<name>.agnt.json`.
2. **Check the model**: `crawl model_check` runs `statewalk check` and returns its findings (invariant violations, deadlocks, unreachable moves), and `statewalk tlc` when docker is available.
3. **Bind and probe live** in dev and QA: `crawl bind_try` performs one bound action or observes one instance against the running app (breakable run) and returns what happened, so bindings are fixed one at a time.
4. **Run scenarios**: `crawl scenario_try` runs one generated scenario end to end.
5. **Fill gaps**: `crawl plan` shows coverage and gaps (below). The AI extends the model or bindings until the plan is complete.

| `crawl` action (MCP) | Run state | Does |
|---|---|---|
| `check`, `verify` | C1 | unchanged |
| `model_check {model}` | — | `statewalk check` (and `tlc` if docker is present); returns `statewalk.check/1` findings. |
| `bindings_check {model}` | — | Loads the bindings against the model and the `.agnt.kdl` block; returns every unbound element and every load error. Runs nothing in the browser. |
| `bind_try {model, machine, instance, action \| observe}` | breakable (observe: guarded too) | One verb through the driver, with full evidence. |
| `scenario_try {model, scenario}` | breakable | One scenario, with full setup and reset. |
| `draft {from: "observed"}` | — | Exports the observed graph (§ 6) as a draft model and bindings for the AI to refine. Clearly marked draft; never run in CI. |
| `plan`, `run`, `gaps` | as C2 | Coverage and gaps now come from statewalk coverage plus the independent denominator below. |

**The independent denominator** (kept from the previous § 4, now measured against models): the AI's model is checked against inputs it does not write. Routes the coverage map has observed and the discovery link walk finds; personas declared in dev-oidc; and provider edge cases from the machine-readable catalogues (`internal/mocks/catalog/<provider>.json`, C4) whose client operation appears in the app's mock call log. Anything in those inputs that no model state or environment action covers is **unmodelled**, and that is a gap. A deliberate omission is listed in the bindings' `"exclusions"` with a reason and an `until` date.

A crawl setup is **complete** when: every model passes `statewalk check`; statewalk coverage shows every transition and refusal `covered` or `no_surface` (pairs are reported, not required); and nothing is unmodelled or past its exclusion date.

## 6. The live state graph

This is a framework-level integration: it is only as good as the state identification in § 4, and it is most useful in apps that use the beacon or an adapter.

**With a model.** A panel in agnt's page overlay shows the model's graph, rendered from the Mermaid that `statewalk check` writes (`<name>.mmd`, `cli.md:28`). As the user navigates:
- **Current state** is the node whose predicate matches, highlighted per instance, with the binding layer that matched (beacon, adapter or DOM) and `dom-only` called out.
- **Recent path**: the last transitions the user took, drawn on the graph.
- **Drift**: an observed change from state A to state B that the model has no move for is drawn as a dashed red edge and listed with its evidence (route, persona, the control just used, the framework or beacon values). It is either an app bug or a model gap (§ 7 says which evidence points which way).
- **Not yet reached**: model states never observed this session are dimmed.

**Without a model.** The panel shows an **observed, not modelled** graph, labelled as such on every node. Nodes are (route template, persona, and the beacon or adapter state when present, else a DOM-signature cluster); edges are the interaction (`interaction.js`) or navigation that preceded the change. `crawl draft` exports it as a draft model and bindings. A DOM-signature cluster is shown as a guess with its member count, never as a state.

**Budgets.** Predicates are evaluated on navigation and on DOM mutation, debounced to at most once every 250 ms, and an evaluation that takes over 20 ms is cut, reported in the panel ("state check took too long; showing last match"), and retried on the next change. The observed graph keeps at most 500 nodes; past that, the panel says so and stops adding nodes.

**Free and Pro.** The live panel for the current page (with or without a model) is free, like the other per-page audits. App-wide runs, the audit (§ 7) across the app, and CI are Pro (`whole_site`).

## 7. The state-model audit: unexplained UI is a finding

When a project's UI cannot be matched to a state model, that is itself worth reporting: state that lives in ad hoc booleans and conditionals is where impossible and unreachable states come from. The audit reports it, and is careful about what "unexplained" means.

**Measure: state-model coverage.** Over a crawl run (or a session's live panel), the share of observed UI states and transitions that some model explains:
- **explained**: the observation matched exactly one bound state, and the transition is a model move;
- **unexplained**: no bound state matched (`?unmatched`), or the change has no model move (drift).

**Each unexplained item is listed with its evidence:** route template, persona, fixture, the control or environment action that preceded it, the beacon and adapter values, and the DOM signature. Then a classification, by rule:

| Evidence | Says | Wording |
|---|---|---|
| The model's own run failed: statewalk reports a refusal the model expects that the app did not make, a move to a state the model forbids, or an invariant broken by observed fields, each with its reproduced shortest path (`cli.md` § `reproduced`). | **App defect.** The only case the audit calls a bug. | "The app did X where the model forbids it; reproduced by: <path>." |
| The beacon or a framework adapter reports a state value the model does not have, reached by a declared control, reproducibly. | **Model gap** (most likely). | "State the app names but the model lacks: Order = 'refund_pending'." |
| Adapter or beacon values that the model's states make mutually exclusive are both true, e.g. `isPaid` and `isPaymentFailed`. | **Implicit-state risk.** | "Contradictory state observed: isPaid and isPaymentFailed both true on /orders/:id. The app or the model may be wrong; no defect is claimed." |
| A state identifiable only from the DOM (`dom-only`), or a `?unmatched` page with no beacon or adapter state. | **Unidentifiable state.** | "This UI state has no named state in the app or the model; it can only be told apart by its markup." |
| A model state never reached in a complete run. | **Unreached** (model gap or dead code). | "Never reached: Subscription.Paused. Either the app cannot get there, or the bindings cannot." |

The audit **never claims a bug** without the first row: a refused or invariant-breaking transition that statewalk reproduced. Everything else is stated as a risk or a gap, with the evidence, and says that the model may be what is wrong.

A **vanilla project** (no beacon, no adapter) gets the same audit. Its identification is mostly `dom-only`, and the report says so in its first line, with the share of states that are `dom-only`, so a low coverage number is not read as a low-quality app.

Per-page audit (the current page's states, drift and contradictions, in the live panel) is free; app-wide audit is Pro.

## 8. CI

`agnt crawl run --ci` (C1 preflight and verify unchanged), then, with no model call on any path:

1. Check statewalk is installed and its `--version` is at least the pinned minimum (`statewalk.version/1`, `cli.md` § `statewalk.version/1`); otherwise exit 2 with the install command.
2. For each model: `statewalk check` (and `tlc` when `crawl { tlc }` is set and docker is present), then `statewalk gen`, then `statewalk run … --driver "agnt crawl driver --run <id>" --adapter ui --refusals --coverage <file> --junit <file>`.
3. The discovery link walk and the independent denominator (unchanged).
4. The audit (§ 7) over the run.

**Exit codes**, highest precedence first (1, then 2, then 3, then 0):

| Outcome | Exit |
|---|---|
| statewalk exit 1 (a failed scenario, a model or TLC finding) | 1 |
| C1 stop, setup failure | 1 |
| statewalk exit 2 (model or scenario error), bindings load error, no models | 2 |
| statewalk exit 3 (driver fault) | 2, reported as an agnt driver fault to fix |
| A transition or refusal `missing`; anything unmodelled; an expired exclusion; NOT CHECKED steps (`needs breakable`, `unsupported`); `dom-only` share above `crawl { max-dom-only }` when set | 3 |
| Clean | 0 |

CI writes `.agnt/crawl/runs/<run_id>/gaps.json` (now listing statewalk's missing items, NOT CHECKED steps, unmodelled items and audit findings) for the next AI session. CI never edits a model or bindings file.

## 9. Free and Pro

| Free | Pro |
|---|---|
| `crawl check`; `model_check` and `bindings_check` (no browser); the live state panel and per-page audit for the current page | Everything that drives the app: `bind_try`, `scenario_try`, `run`, CI mode, `draft`; app-wide audit |

## 10. Phasing, tests, done-when (C2 onward)

C1 is unchanged (§ 1, § 11 below). All tests use the synthetic fixture app `testdata/webapps/crawl` (dev-oidc sign-in, Stripe-mocked checkout, Postmark-mocked verify email, a delete, a SQLite reset), now with a `models/checkout.kdl` and bindings, and one build of the fixture that calls the beacon and one that does not.

| Phase | Scope | Done when |
|---|---|---|
| C2. Driver core | `internal/statewalk/proto`; `agnt crawl driver`; the five verbs; bindings schema and load checks; persona, fixture, reset, mock and clock mapping; staged captures | On the fixture, `statewalk run` with the agnt driver covers every transition and refusal of `checkout.kdl` (the handoff, a decline, a 3-D Secure challenge, a late webhook, the email-verify landing, a delete), and the database checksum equals the reset baseline after every scenario. Tests: `TestCrawlDriver_HelloNeedsRun`, `_GuardedPerformUnsupported`, `_ObserveAmbiguousIsFault`, `_ObserveUnmatchedReports`, `_RefusalCodedAndUncoded`, `_AdvanceMovesMockClockOnly`, `_UnboundStepIsUnsupported`, `_FailedScenarioPublishesNothing`, `_PersonaSwitchMidScenario`. Each mutation-checked. |
| C3. State identification | the beacon; the framework adapters marked buildable in § 4; predicate order; `dom-only` marking | With the beacon build, every state is identified by beacon; with the vanilla build, the same states are identified `dom-only` and the run still passes. Each adapter's test page proves its hook (present and absent). Tests: `TestStateBeacon_NoopWithoutAgnt`, `_UntrustedValuesLabelled`, `TestAdapter_<name>_Absent`, `_ReadOnly`. |
| C4. Authoring and CI | `model_check`, `bindings_check`, `bind_try`, `scenario_try`, `plan`, `draft`; the denominator and catalogues; `--ci` exit table; `gaps.json` | Planted cases give the exit codes in § 8 (`TestCrawlCI_NoModelPath` pins no model call). A route the walk finds and no model covers is `unmodelled`. |
| C5. Live graph and audit | the overlay panel; drift; observed graph and `draft` export; the audit with its classification rules | On the fixture: a planted drift (a control that skips a state) is drawn and listed; a planted contradiction (two exclusive flags) is reported as implicit-state risk, never as a defect; a planted model violation is the only thing reported as a defect. Budget tests: 500-node cap, 20 ms evaluation cut. |

C2 needs C1 shipped. C5 needs C3.

## 11. What changes in C1

Nothing in C1's contract changes. Two wording changes only, applied in § 1: "Scripts never run guarded" now reads "Scenarios never perform, reset or advance in guarded", and the in-run check that read a script's `needs.providers` now reads the providers its model's bindings name. C1's tests and its run-state table are unchanged.

## Open questions for the user

1. **statewalk as a dependency.** statewalk is a .NET global tool that needs the .NET 10 runtime, and `tlc` also needs docker (`statewalk/README.md:24-37`). testwalk.kdl says statewalk is not a published package yet. Options: (a) require it as a separate install, with `agnt crawl` checking for it and printing the install command; (b) bundle a self-contained statewalk build with agnt's releases; (c) port the model parser and runner to Go inside agnt. Recommended: (a) now, because the live panel and `bindings_check` need only the model, which agnt can read through `statewalk contract --json`, and revisit (b) when statewalk publishes.
2. **Licence.** statewalk is dual MIT / Apache-2.0 (`statewalk/README.md:203-214`), compatible with agnt's Apache-2.0, including if it is ever bundled. Confirm.
3. **The beacon's name and shape.** `window.__agnt.state({...})` as specified, or a name that is not agnt-branded so other tools can read it too?
4. **Pairs.** Required for "complete", or reported only (recommended: reported only, since pairs grow quadratically)?
