# App-centric crawl: breakable dev apps, state setup, AI-authored scripts, procedural CI

Status: spec, 2026-12-17. It revises the crawl sections of [the coverage map design](2026-12-16-app-coverage-map.md) (§ The crawl, § Reaching a target, § Phases 2, 3 and 6), of [the Phase 1 spec](2026-12-16-app-coverage-map-phase1.md), and of [the design library](2026-12-16-design-library.md) (§ Crawl). Where this document and those disagree on the crawl, this one wins. Nothing here is built.

## Decision this implements

The user's direction (2026-12-17), in three parts:

1. **App-centric.** The crawl drives the app's flows and states, not only the links a page happens to show. It reaches the screens that matter and that a link walk never sees: the OIDC handoff, a declined card, a 3-D Secure challenge, a late webhook, the page an emailed link lands on.
2. **Breakable environments only.** It runs against a local or dev app that can be broken freely. Where agnt can prove that nothing real can happen, it may click, submit, sign out and delete. Proof means every outbound provider the app uses is an agnt mock, sign-in is dev-oidc, and the target is loopback. Where it cannot prove that, it falls back to the cautious defaults that ship today and says why.
3. **Procedural in CI, AI at authoring time.** CI runs deterministic scripts and never calls a model. In development, QA and crawl setup, the AI exercises the live app and reads its code. It writes the scripts and state setups, so that the sample of routes, test users and error states is representative. It writes more scripts when CI reports a gap. Exercising the app live with a model is too expensive per CI run; the scripts are the hand-off.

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

A run moves through fixed states. It never moves back, and any failure goes to **stopping**. A run never falls back from breakable to guarded mid-run.

```
preflight ─► guarded            (link walk only)
          └► verifying ─► breakable ─► stopping ─► done
                     └──────────────► stopping
```

| Action | preflight | guarded | verifying | breakable | stopping |
|---|---|---|---|---|---|
| Read config, OS socket table, process env, `.env*` files | yes | — | — | — | — |
| Browser GET navigations (link walk) | no | yes, through the guards below | no | yes | no |
| Browser writes (submit, non-GET, sign-out, delete) | no | **no** | no | yes | no |
| Seed and reset hooks (declared scripts) | no | **no** | no | yes | reset only |
| Mock state (fault, event, playbook, time, `Set.Reset`) | no | no | read-only probe | yes | `Set.Reset` |
| Persona sign-in | no | no | no | yes | no |
| Canary (§ B7) | no | no | yes | — | no |

**Guarded** is today's design-library crawl: `SkipReason` plus `guardNavigation`, which only intercepts document navigations (`designlib.go:832-847`). Scripted runs need writes and setup, so **scripts never run guarded**. A script in a guarded run is reported `needs breakable` without running a single step. The coverage map's full write guard (browser `Fetch` on every resource type plus the proxy layer, coverage map § Write guard) is what guarded mode would need before it could run scripts. It is out of scope here, and this spec does not depend on it.

### Breakable: verified before any write

Breakable is reached only if every preflight check passes (all passive: no request leaves agnt) and then the verify step passes. Each failure is a loud refusal that names the check and the evidence, and the run ends in guarded.

| # | Check (preflight, passive) | How | Refusal |
|---|---|---|---|
| B1 | Operator opted in | `crawl { breakable }` in `.agnt.kdl`, loaded through `LoadAllowedConfig` (`trust.go:96`), so it is bound to `agnt allow`. | "breakable is not declared in the approved .agnt.kdl" |
| B2 | Every backend is loopback | The proxy target **and every declared `api-origin`** resolve only to loopback addresses (127.0.0.0/8, ::1). The resolved address is pinned for the run; the browser's host resolver is mapped to it (Chrome `--host-resolver-rules`), so DNS cannot change mid-run. | "api-origin api.dev.example resolves to 10.0.0.4, not loopback" |
| B3 | Every backend is agnt's | Each loopback port in B2 is held by a process agnt manages for this project, or a descendant of one (`managedTreeChecker`, `port_preflight.go:151`, the same check the port-kill guard uses). Wrappers like `npm run` and nodemon are covered by the descendant rule. | "port 4000 is held by pid 812, not an agnt-managed script or its child" |
| B4 | No live credential reaches the app | The app's effective env is the one the daemon itself built in `launchEnviron` (`outbox.go:223`: `os.Environ()`, secrets, the script's env, the mocks env). For each declared provider, the credential variables named in the provider table below must hold a value that provider documents as test-only, or the value the mock is configured with (`mocks.services.<svc>.token`, `config/mocks.go:66`). The same variables are also read from the project's `.env`, `.env.local` and `.env.development` files, because apps load those themselves. A live-shaped value anywhere fails. | "STRIPE_SECRET_KEY in .env.local is a live key (sk_live_…)" / "POSTMARK_SERVER_TOKEN is not POSTMARK_API_TEST or the mock's token" |
| B5 | Every declared provider points at its mock | Each declared provider's base-URL variable (provider table) in the effective env equals that mock's URL, and there is no `mocks_env_overridden` warning for the process (`daemon/mocks.go:174`). A provider with no base-URL variable (SDKs that hard-code the host) must be routed some other documented way (`Info.Override` on the mock), or it is `unverified`, and breakable is refused. | "the app's env overrides AGNT_MOCK_STRIPE_URL" |
| B6 | Sign-in is dev-oidc | `crawl { issuer-env "OIDC_ISSUER" }` names the variable the app reads its issuer from. Its effective value must equal the dev-oidc issuer URL. During verify, starting the app's login must redirect the browser to the dev-oidc origin and nowhere else (the in-run origin allowlist blocks any other). An app without sign-in declares `crawl { no-sign-in }`. | "OIDC_ISSUER is https://login.example.com, not dev-oidc" |

**Verify (active, read-only).** It runs only after B1–B6 pass.

- **B7 canary.** Each declared provider names a canary: an app request from `app.json` (`playbook.go:55`) that **only reads** from the provider (list products, retrieve the account, fetch a template). The crawl sends it, then requires a new call on that provider's mock (`Set.Calls`, `mocks.go:513`), attributed by the call's time window. A mutating canary is refused at config load. B4 and B5 are the gate that stops real effects. B7 only shows the app is really wired to the mock, so it is safe even if wrong: a read against the real provider with a test credential has no effect.
- **Run receipt.** On success the crawl records:
  - the approved config hash;
  - the pinned addresses;
  - each backend PID and its start time;
  - the mocks `Set` generation;
  - the dev-oidc config generation.

  The crawl rechecks the receipt before every script. Any change (a restart, a config edit, mocks rebuilt) stops the run.

**In-run checks (breakable).**

- **Live-key hit.** A live-key hit on any mock (`redact.go:32`, Stripe-shaped keys) stops the run. Providers whose live and test keys look the same rely on B4 instead, and the report says so per provider.
- **Origin allowlist.** The crawl's browser enables `Fetch` for **every** resource type and blocks every origin except:
  - the proxy origin;
  - the dev-oidc issuer;
  - mock origins (`Set.Origins`, `mocks.go:452`);
  - B2-verified `api-origin`s.
  
  WebSockets to other origins are blocked with `Network.setBlockedURLs`.
- **Expected provider calls.** A script that lists a provider in `needs.providers` must cause at least one call on that mock, or it fails: "expected a call on <provider>; none came".

**Provider table.** This ships with agnt and is extended per mock. Each row is checked against the provider's docs.

| Provider | Credential variables (defaults, overridable per project) | Safe value | Base-URL variable |
|---|---|---|---|
| Stripe | `STRIPE_SECRET_KEY`, `STRIPE_API_KEY` | `sk_test_…`, `rk_test_…` | `STRIPE_API_BASE` or the mock override in `Info.Override` |
| Postmark | `POSTMARK_SERVER_TOKEN`, `POSTMARK_API_TOKEN` | `POSTMARK_API_TEST`, or the mock's `token` | per `Info.Override` |
| Others | from each mock's `Info()` | the documented test credential, or the mock's configured one | from each mock's `Info()` |

A provider with no documented way to tell a test credential from a live one, and no mock token configured, is `unverified`, and breakable is refused.

**What agnt cannot verify, in every breakable report.** This is one fixed paragraph:

- server-to-server calls to services that are **not** declared providers;
- credentials the app reads from places other than its env and `.env*` files, such as a secrets manager or a config file;
- a database that is not disposable.

B1 is the operator's statement that the environment is disposable and isolated. The docs say this next to the setting, and the report repeats it.

**Unknown environments** never reach breakable, because without B1 the run is guarded.

## 2. The script format

**Reuse `replaytest` scenarios.** They already provide:

- the step kinds the AI needs (`navigate`, `click`, `input`, `submit`, `scenario.go:13-16`);
- submitters;
- the `navigation` and `expects` wait hints (`scenario.go:57`, `:64`);
- DOM signatures and assertions;
- the volatile-value controls (`IgnoreBodyFields`, `IgnoreQuery`, `IgnoreErrors`).

A crawl script is a scenario file saved under `.agnt/crawl/<name>.json`, with these **schema additions** to `Scenario` and `Step`:

| Field | On | Meaning |
|---|---|---|
| `crawl` | Scenario | `persona`, `seed`, `providers`, `covers`, `reset_seed` (below) |
| `kind: "persona"` | Step | Switch the browser to a persona mid-script, for handoffs. Signs in through the app's login (§ 3). |
| `kind: "mock"` | Step | One mock operation now: `fault`, `event`, `playbook`, `advance_time`. A late webhook is an `event` step placed after the order exists. |
| `kind: "wait"` | Step | Wait for a selector, a URL template, a named API call, a mock call, or an outbox message, with a timeout (default 10 s, max 60 s). A timeout fails the step by name. |
| `kind: "open_link"` | Step | Open a link from the outbox (§ 3). |
| `kind: "capture"` | Step | Capture the page now, as state `state` (an id from `states.json`). |
| `kind: "assert"` | Step | Existing `Assertion`s, plus `mock_call` (service, method, path, count) and `url` (template). |
| `name` | `expects` entry | Names an API call so placeholders can read it. |

Example:

```json
{
  "name": "checkout-declined",
  "version": 3,
  "crawl": {"persona": "member", "seed": "one-cart-item", "providers": ["stripe"],
            "covers": ["checkout.payment-declined"]},
  "steps": [
    {"index": 1, "kind": "navigate", "value": "/cart"},
    {"index": 2, "kind": "click", "selector": "[data-testid=checkout]",
     "expects": [{"name": "order", "method": "POST", "path": "/api/orders", "count": 1}]},
    {"index": 3, "kind": "input", "selector": "#card", "value": "{{test.stripe.card_declined}}"},
    {"index": 4, "kind": "submit", "selector": "form#pay", "submitter": "button[type=submit]"},
    {"index": 5, "kind": "wait", "selector": "[role=alert]"},
    {"index": 6, "kind": "assert", "assertions": [
      {"type": "mock_call", "service": "stripe", "method": "POST", "path": "/v1/payment_intents/:id/confirm", "count": 1},
      {"type": "url", "expect": "/orders/{{call.order.$.id}}/pay"}]},
    {"index": 7, "kind": "capture", "state": "checkout.payment-declined"}
  ]
}
```

**Placeholders** are resolved when the step runs. A missing value fails the step and names the placeholder; it is never sent empty.

| Form | Value |
|---|---|
| `{{test.<provider>.<name>}}` | From a registry in agnt of each provider's published test values (cards, IBANs, bounce addresses), the same data the mocks accept. |
| `{{call.<name>.<jsonpath>}}` | From the response of the `expects` entry with that `name`. The entry must have matched **exactly one** call during its step, read through the proxy's per-request log. Zero or several matches fail. |
| `{{url.<param>}}` | From the current URL, matched against the route template the coverage normaliser gives (`internal/coverage/template.go`). |
| `{{persona.<name>.<claim>}}` | From the dev-oidc persona's claims (`issuer.go:40`). |
| `{{run.<name>}}` | A per-run unique value (email local part, slug), from the run's seed. |

**Selectors** are `data-testid`, `id`, role plus accessible name, or `nth-of-type`, never text that varies (coverage map § UI targets).

**Versioning and review.** Scripts live in the repo under `.agnt/crawl/`, reviewed like code. A script holds no secrets: personas come from dev-oidc, and test values come from the registry.

**Approval.** Scripts and `states.json` are data. A script can only **name** a seed or reset hook, a persona, a playbook, or a canary. All of those are resolved against the approved `.agnt.kdl` and the approved `app.json`, and an unknown name fails at load. Anything that runs on the host is a declared `.agnt.kdl` script, bound by `agnt allow` (AGENTS.md rule 9). A script cannot define a command. `try` and `record` (§ 4) follow the same rules and the same run states, and need breakable for every write.

**Why not playbooks or flows.** Playbooks are Go code (`playbooks.go`) that call the app's `app.json` requests without a browser. Scripts must drive real pages so they can be captured. Playbooks are still reachable from a `mock` step. Flow recordings hold API calls only, with no UI steps.

## 3. State setup and isolation

| Primitive | Declared by | Set up | Restored |
|---|---|---|---|
| Persona | `crawl.persona`, or a `persona` step | Per script, a fresh Chrome profile. The crawler POSTs `persona=<name>&client=<id>` to dev-oidc's switch endpoint on the proxy origin. dev-oidc's routes are mounted on the proxy (`internal/proxy/devoidc.go:98` builds the `devoidc.Mount`; `handler.go:34`), so `SameOrigin` holds (`handler.go:391`). It then follows the 303 to the client's `login-path`. If that page shows a sign-in button instead of redirecting, the script's next step clicks it; `crawl { persona-login-click "<selector>" }` sets it once per project. The browser then passes dev-oidc's authorize to the app's callback. Success is asserted, not assumed: the script's first assertion after sign-in should check the app shows that persona, and `plan` warns when a script lacks one. | A new profile for each script. |
| Seed | `crawl.seed` → `crawl { seed "<name>" script="<declared script>" }` | The declared script runs through the process manager and must exit 0 within `seed-timeout` (default 60 s). | — |
| Reset | `crawl { reset script="<declared script>" }`, **required for breakable**: B1 fails without it | — | Before the first script and after every script, including failed, cancelled and timed-out ones. A reset that fails stops the run (`stopping`), and nothing more is captured. |
| Mock state | `mock` steps | `Set.AddFault`, `Set.Trigger`, `Set.Start`, and `advance_time` once it lands. Until then a script with an `advance_time` step is `not_run: needs advance_time`, never silently skipped. The decline itself comes from a published test value, not a fault, as on the provider's sandbox. | `Set.Reset(run_seed)` after every script (`mocks.go:485`). That clears faults, calls, idempotency state and the clock offset, and reseeds ids, so every script starts from the same mock state. |
| Outbox | `open_link` steps | The outbox's message count is recorded at script start. `open_link` picks the newest message **after** that cursor, addressed to the step's persona email (or `to`), matching `subject~`. It waits up to the step timeout for one to arrive, using the link capture of `playbook_links.go`. | Messages from earlier scripts are never matched. |

**Order for one script:**
1. receipt check;
2. reset (from the previous script);
3. seed;
4. persona;
5. the steps, with their mock steps, waits and captures;
6. a staged capture commit (§ 6);
7. reset.

A failure at any stage is recorded with its stage (`setup_failed: seed one-cart-item exited 2`). Captures from a failed script are discarded.

**Serial execution.** A breakable run executes one script at a time. The app's database, the mocks `Set` and the outbox are shared state, so there is no parallel breakable session. Guarded link walks may use two sessions, as today.

## 4. Authoring: the AI in development and QA

agnt never calls a model. The AI the user runs uses these actions of a new `crawl` MCP tool:

| Action | Runs in state | Does |
|---|---|---|
| `check` | preflight | B1–B6 and their evidence. Passive. |
| `verify` | verifying | B7 canaries and the run receipt. |
| `plan` | — | The coverage grid (below), with gaps. |
| `try {script}` | breakable | Runs one unsaved script with full setup and reset. Returns step results, captures, mock calls and the reached state ids. |
| `save {script}` | — | Writes `.agnt/crawl/<name>.json` only if a `try` of the byte-identical script (canonical JSON, sorted keys) passed in this project within 10 minutes. |
| `record {persona, seed}` | breakable | Opens a crawl browser that the AI drives with the browser tools (`proxy exec`, `snapshot`). It records steps in the format above and returns a draft for `try`. Built on the replaytest recorder. |
| `run {names \| all}` | breakable | The procedural run (§ 5). |
| `gaps` | — | The last run's `gaps.json`. |

**`states.json`** is the denominator. It is written by the AI from the code, reviewed in the diff, and versioned:

```json
{"version": 1,
 "personas": ["anon", "member", "admin"],
 "routes": [{"template": "/checkout", "personas": ["member", "admin"], "anchor": "src/routes/checkout.tsx:CheckoutPage"}],
 "states": [{"id": "checkout.payment-declined", "route": "/checkout", "personas": ["member"],
             "evidence": {"selector": "[role=alert][data-reason=declined]"},
             "anchor": "src/checkout/pay.ts:handleDeclined"}],
 "exclusions": [{"route": "/admin/export", "reason": "downloads a file; nothing to render"}]}
```

- **Anchors are verifiable.** An anchor is `file:symbol`. CI greps the symbol in the file, so a renamed handler is flagged ("anchor src/checkout/pay.ts:handleDeclined not found").
- **Applicable cells** are the listed pairs, not a Cartesian product. Each route names its personas, and each state names its route and personas.
- **Observed, not claimed.** A state counts as covered only when a script **reached** it at run time: its `evidence` matched at a `capture` step naming that state. `covers` is intent; reached is fact.
- **The denominator comes from several sources**, so the AI's list is not the only input. It is the union of `states.json` routes, the routes the map saw (passive observation and link walks), and the routes CI flags as new. A route the map saw that `states.json` omits is shown as `undeclared`, a gap.

`plan` reports each dimension (routes × personas, states) as:

- **declared**;
- **attempted**: a script ran for it;
- **reached**: its evidence matched;
- **excluded**: with a reason;
- **undeclared**.

A crawl setup is complete when every declared cell is reached or excluded and nothing is undeclared. Driving `plan` to complete is the AI's QA job.

## 5. CI replay

`agnt crawl run --ci` runs every saved script, procedurally.

- **No model is ever called.** No code path reaches one, and a test pins that.
- **Breakable only if the § 1 checks pass in CI too.** CI normally starts the app with `agnt run` or a declared script, so B3–B5 hold. Otherwise every script is `needs breakable`.
- **Budgets:** 60 s per script, 30 min per run, one breakable session. A script the budget cuts is `not_run: budget`.

**Script outcomes and exit codes:**

| Outcome | Class | Exit |
|---|---|---|
| `passed` | ok | 0 |
| `failed: step <n> <reason>` (assertion, timeout, placeholder) | failure | 1 |
| `setup_failed` (seed, persona, mock step) | failure | 1 |
| `stopped: <check>` (in-run check, receipt changed, reset failed) | failure | 1 |
| `needs breakable` (the run was guarded) | gap | 3 |
| `not_run: budget` / `not_run: needs advance_time` | gap | 3 |
| Coverage: undeclared route, unreached declared state, missing anchor, a cell that lost its only script | gap | 3 |
| No scripts, or no `states.json` | config error | 2 |

When several apply, the run exits with the highest-precedence code: 1, then 2, then 3, then 0. A team chooses whether 3 fails its build.

CI writes `.agnt/crawl/gaps.json` with every non-pass, using the same reasons. The `crawl` tool's `gaps` action hands it to the next AI session. CI never edits a script.

## 6. Consumers: one crawler, captures per state

The link walker (`crawl.Run`, `crawl.go:198`) stays the discovery pass for guarded runs and for finding routes. Scripts are the state pass.

**Captures are staged.** A `capture` step stores the page under the run and script id. Captures are published to the design library and the coverage map only after the script's final assertions pass and its reset succeeds. A failed or stopped script publishes nothing.

**Capture keys.** Each capture is keyed by the coverage map's `TargetKey` (Phase 1 § Keys):

| Part | Value |
|---|---|
| `p=` | the persona |
| `d=` | `@seed:<name>` |
| `u=` | the `states.json` state id |

Two captures of one route, persona and seed are therefore two distinct targets. A capture with no state id is the route's natural state. The design library records the declined-card page's tokens and components under its own state, not mixed into `/checkout`, and the coverage map audits each state as its own target.

## 7. Free and Pro

| Free | Pro |
|---|---|
| `crawl check` (the safety checks are free, so anyone can see whether their environment is breakable) | Everything else: `plan`, `try`, `record`, `save`, `run`, `gaps`, CI mode |

The crawl is the coverage map's Pro crawl (`whole_site`). The design library's own crawl needs `component_extract` plus `whole_site`, unchanged (design library § Crawl). Mock states used by scripts keep their own tiers (mocks-free-pro-split): a script needing a Pro mock fault runs only with Pro, which the crawl already requires.

## 8. Phasing, tests, done-when

All tests run against a synthetic fixture app, `testdata/webapps/crawl`, with:
- dev-oidc sign-in;
- a Stripe-mocked checkout;
- a Postmark-mocked verify email;
- a delete action;
- a SQLite reset script.

| Phase | Scope | Done when |
|---|---|---|
| C1. Run states and safety | Run states, B1–B7, receipt, in-run checks, provider table, `crawl {}` block, `crawl check`/`verify`, report paragraph | Each named test passes, and fails with its check removed (mutation-checked): `TestCrawlSafety_RefusesUndeclared`, `_RefusesNonLoopbackAPIOrigin`, `_PinsResolvedAddress`, `_RefusesUnmanagedPort`, `_AcceptsWrapperChild`, `_RefusesLiveKeyInEnvFile`, `_RefusesUnknownPostmarkToken`, `_RefusesOverriddenMockURL`, `_RefusesForeignIssuer`, `_RefusesMutatingCanary`, `_PreflightSendsNothing` (a counting proxy sees zero requests), `_StopsOnReceiptChange` (restart the app mid-run), `_StopsOnLiveKey`, `_BlocksUnknownOriginAllResourceTypes`, `_GuardedRunsNoScripts`. |
| C2. Scripts and state | Schema additions, placeholders, persona switch and login click, seed/reset, `mock` and `wait` steps, `open_link` with cursor, `try`/`save`/`run`, staged captures | On the fixture, `run` reaches and captures:<ul><li>the dev-oidc persona picker and the app as two personas, with a mid-script `persona` step for the handoff;</li><li>a declined card;</li><li>a late-webhook state (event step after the order exists);</li><li>the email-verify landing page;</li><li>a delete confirmation.</li></ul>After every script, the fixture's database checksum equals the reset baseline. Named tests:<ul><li>`TestCrawlScript_PlaceholderMissingFails`</li><li>`_CallPlaceholderNeedsExactlyOne`</li><li>`_OpenLinkIgnoresEarlierMessages`</li><li>`_SaveNeedsByteIdenticalPassingTry`</li><li>`_MockResetBetweenScripts`</li><li>`_FailedScriptPublishesNothing`</li></ul> |
| C3. Authoring loop | `record`, `plan`, `states.json` schema and anchors, undeclared routes | In a scripted test (tool calls only), `plan` goes from gaps to complete on the fixture, and its counts match a hand count. A renamed handler gives `missing anchor`. A route the link walk finds that `states.json` omits gives `undeclared`. |
| C4. CI and consumers | `--ci`, the outcome table, `gaps.json`, publishing to the design library and the coverage map | `TestCrawlCI_NoModelPath`. Exit codes on planted cases: a broken selector gives 1; an undeclared route gives 3; no `states.json` gives 2; clean gives 0; several at once give the highest precedence. The design library shows `checkout.payment-declined` as its own entry. |

Every phase also passes the AGENTS.md gate on a runner. C1 must ship before any breakable write is possible.

## Open questions for the user

1. **The provider table.** It ships covering only Stripe and Postmark in C1, and other providers are `unverified` until their rows are added and checked against the providers' docs. Should C1 wait for all 13 mocks' rows instead?
2. **The `.env*` scan.** It reads `.env`, `.env.local` and `.env.development`. Should it read every `.env*` file, which includes `.env.production` (more likely to hold live keys, so a refusal is more likely), or only the development set?
3. **`states.json` review.** It runs nothing, so ordinary code review is recommended over binding it to `agnt allow`. Confirm.
4. **No built-in model.** `try` and `record` are driven by whatever AI the user runs, and agnt ships none. Confirm.
