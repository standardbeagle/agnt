# App-centric crawl: breakable dev apps, state setup, AI-authored scripts, procedural CI

Status: spec, 2026-12-17. It revises the crawl sections of [the coverage map design](2026-12-16-app-coverage-map.md) (§ The crawl, § Reaching a target, § Phases 2, 3 and 6), of [the Phase 1 spec](2026-12-16-app-coverage-map-phase1.md), and of [the design library](2026-12-16-design-library.md) (§ Crawl). Where this document and those disagree on the crawl, this one wins. Nothing here is built.

## Decision this implements

The user's direction (2026-12-17), in three parts:

1. **App-centric.** The crawl drives the app's flows and states, not only the links a page happens to show. It reaches the screens that matter and that a link walk never sees: the OIDC handoff, a declined card, a 3-D Secure challenge, a late webhook, the page an emailed link lands on.
2. **Breakable environments only.** It runs against a local or dev app that can be broken freely. It may click, submit, sign out and delete only when the operator has declared the environment disposable **and** agnt's checks pass: the target and every backend are loopback processes agnt launched, no live credential reaches them, every declared provider points at its mock, and sign-in is dev-oidc. These checks are evidence, not proof. They cannot see a provider the operator did not declare, or show that a database is disposable. So breakable rests on the operator's declaration, backed by checks that refuse loudly when they fail. Where the checks fail, the crawl uses the cautious defaults and says why.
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

```
preflight ──fail──► guarded (link walk only) ──► done (exit as § 5)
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

Scripts never run guarded.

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
- **Expected provider calls.** A script that lists a provider in `needs.providers` must cause at least one call on that mock, or it fails: "expected a call on <provider>; none came".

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

## 2. Configuration and script format

### The `crawl` block (`.agnt.kdl`, bound to `agnt allow`)

```kdl
crawl {
    breakable                              // B1; omit for guarded only
    providers "stripe" "postmark"          // B4/B5: the providers this app uses
    issuer-env "OIDC_ISSUER"               // B6; or: no-sign-in
    env-precedence "file"                  // B5: "file" (default) or "process"
    api-origin "http://127.0.0.1:4000"     // B2/B3 apply; repeatable
    canary "stripe" path="/api/products"   // B7: GET only; one per provider
    canary "postmark" path="/api/mail/templates"
    seed "one-cart-item" script="seed-cart"  // a declared script under scripts { }
    reset script="db-reset"                // required with breakable
    seed-timeout 60                        // seconds, per seed run
    persona-check url="/api/me" json="$.email"   // or: selector="[data-user-email]"
    persona-login-click "button[data-login]"     // when the login page shows a button
    credentials "stripe" env="STRIPE_SECRET_KEY" "STRIPE_API_KEY"   // optional overrides of the provider table
}
```

Every name a script uses is resolved against this block, and an unknown name fails when the script loads. This covers seeds, providers and personas. Personas come from `dev-oidc`.

### Scripts

**Reuse `replaytest` scenarios.** They already provide:

- the browser step kinds (`navigate`, `click`, `input`, `submit`, `scenario.go:13-16`);
- submitters;
- the `navigation` and `expects` hints (`scenario.go:57`, `:64`; today replay waits on `expects` being served, `scenario.go:58-63`);
- DOM signatures and assertions;
- volatile-value controls.

A crawl script is a scenario saved under `.agnt/crawl/<name>.json`. In crawl mode the driver runs live (`Driver.Live`, `driver.go:36`). An `expects` entry is matched against the requests the proxy logs during that step, not against a recording.

**Compatibility with today's scenarios:**
- A `navigate` step keeps its path in `selector`, as the recorder writes it (`recorder.go:44`). The example below follows that.
- `ExpectedRequest` gains a `name` field (new).
- In crawl mode, a named `expects` entry's response body is read in full through the crawl browser's `Fetch` (`Fetch.getResponseBody`, up to 2 MiB). The proxy log is not used, because it caps bodies at 10 KB. A larger body fails the placeholder with "body over 2 MiB".
- `{{mockcall…}}` reads `Call.Response`, which is cut to 8 KiB in the log. A JSON path that falls past the cut fails with "response truncated", never a partial value.

**Additions to `Scenario`:** an object `crawl {persona, seed, providers, covers[], timeout_s}`, where `timeout_s` defaults to 60 and may be at most 300. Reset and seed run outside it.

**Additions to `Step`:** new `kind`s. Each one validates its payload when the script loads.

| `kind` | Payload | Completes when |
|---|---|---|
| `persona` | `{"persona": "admin"}` | Signed in and `persona-check` matches that persona's `email` claim (§ 3). |
| `mock` | One of:<br>`{"fault": FaultSpec}` (the `mocks fault` input)<br>`{"event": {"service", "name", "params"}}`<br>`{"playbook": {"id", "service"}}`<br>`{"advance_time": {"service", "by": "72h"}}` | The mock call returns. Its result is stored as `{{mock.<index>.$...}}`. |
| `wait` | `{"for": "selector"\|"url"\|"call"\|"mock_call"\|"message", ...the matching fields, "timeout_s": 10}` (`timeout_s` at most 60) | The condition holds. A timeout fails the step and names the condition. |
| `open_link` | `{"to": "{{persona.member.email}}", "subject": "regex", "link": "regex", "as": "member"\|"scanner"\|"anon"}` | The page has loaded (§ 3). |
| `frame` | `{"selector": "iframe[name=challenge]"}`, or `{"selector": null}` for the top frame | The following steps run inside that frame, through its CDP session (attached by `Target.setAutoAttach`). This is how a 3-D Secure challenge is answered. |
| `assert` | `{"checks": [...]}`. Each check is an existing `Assertion` (`text`, `present`), or `{"type": "url", "template"}`, or `{"type": "mock_call", "service", "method", "path", "count"}` | Immediately. A failed check fails the step. |
| `capture` | `{"state": "<states.json id>"}`, or `{}` for the natural state | Staged (§ 6). The current route template must equal the state's `route`, the signed-in persona must be one of its `personas`, and its `evidence` must match. Otherwise the step fails with "capture does not match state <id>". |

**Example:**

```json
{
  "name": "checkout-declined",
  "version": 3,
  "crawl": {"persona": "member", "seed": "one-cart-item", "providers": ["stripe"],
            "covers": ["checkout.payment-declined"]},
  "steps": [
    {"index": 1, "kind": "navigate", "selector": "/cart"},
    {"index": 2, "kind": "click", "selector": "[data-testid=checkout]",
     "expects": [{"name": "order", "method": "POST", "path": "/api/orders", "count": 1}]},
    {"index": 3, "kind": "input", "selector": "#card", "value": "{{test.stripe.card_declined}}"},
    {"index": 4, "kind": "submit", "selector": "form#pay", "submitter": "button[type=submit]"},
    {"index": 5, "kind": "wait", "for": "selector", "selector": "[role=alert][data-reason=declined]"},
    {"index": 6, "kind": "assert", "checks": [
      {"type": "url", "template": "/checkout"},
      {"type": "mock_call", "service": "stripe", "method": "POST", "path": "/v1/payment_intents/:id/confirm", "count": 1}]},
    {"index": 7, "kind": "capture", "state": "checkout.payment-declined"}
  ]
}
```

**Placeholders** are resolved when the step runs. A missing value fails the step and names the placeholder.

| Form | Value |
|---|---|
| `{{test.<provider>.<name>}}` | From agnt's registry of each provider's published test values (cards, IBANs, bounce addresses): the same data the mocks accept. |
| `{{call.<name>.<jsonpath>}}` | From the response body of the `expects` entry with that `name`, as logged by the proxy. The entry must have matched **exactly one** request during its step; zero or several fail. |
| `{{mock.<index>.<jsonpath>}}` | From the result of the `mock` step with that index. |
| `{{mockcall.<service>.<method> <path>.<jsonpath>}}` | From the `Response` of the newest matching mock call in this script (`Call.Response`, `mocks.go:169`). This is how a late-webhook step reads a provider id the browser never sees, such as a Stripe `pi_…`. |
| `{{url.<param>}}` | From the current URL, matched against its route template (`internal/coverage/template.go`). |
| `{{persona.<name>.<claim>}}` | From the dev-oidc persona's claims (`issuer.go:40`). |
| `{{run.<name>}}` | A per-run unique value derived from `run_seed`. |

**Selectors** are `data-testid`, `id`, role plus accessible name, or `nth-of-type`. Never text that varies.

**Versioning and approval.** Scripts and `states.json` live in the repo under `.agnt/crawl/` and are reviewed like code. They hold no secrets. They are data: a script can only name seeds, providers, personas and states declared elsewhere, and cannot define a command. Everything that runs on the host is a declared `.agnt.kdl` script bound by `agnt allow` (AGENTS.md rule 9). `try` and `record` (§ 4) follow the same rules and run states.

**Why not playbooks or flows.** Playbooks are Go code (`playbooks.go`) that call the app's `app.json` requests without a browser. Scripts must drive real pages so the pages can be captured. Playbooks stay reachable from a `mock` step. Flow recordings hold API calls only.

## 3. State setup and isolation

**Persona sign-in.** The script's persona signs in at the start, and so does each `persona` step. Each sign-in does this:

1. **Clear state.** For the proxy origin: storage (`Storage.clearDataForOrigin`: cookies, localStorage, sessionStorage, IndexedDB) and the dev-oidc persona cookie. A fresh profile is already clear for the first sign-in.
2. **Get same-origin.** Load the proxy origin's dev-oidc page (`/__agnt/oidc/…`, `issuer.go:27`, served on the proxy by `internal/proxy/devoidc.go:98`). The next POST is then same-origin, as `switchPersona` requires (`handler.go:391`).
3. **Switch persona.** Submit `persona=<name>&client=<id>` to the switch endpoint from that page. The crawl's caller is local, so every declared persona is allowed (`issuer.go:96-100`). dev-oidc sets its persona cookie, clears the app's session cookies, and sends a 303 to the client's `login-path` (`handler.go:405-409`).
4. **Follow the login.** If the login page shows a button rather than redirecting, the crawler clicks `persona-login-click`. The browser then goes through dev-oidc's authorize to the app's callback, waiting on `wait for=url` for the callback, with a 15 s limit.
5. **Prove the identity.** `persona-check` must return that persona's `email` claim. Anything else is `setup_failed: signed in as <got>, expected <persona>`. A script never runs as an unproven persona. `anon` skips steps 3–5, and its check must return no identity.

**Seed.** `crawl.seed` names a `seed` entry. The declared script runs through the process manager and must exit 0 within `seed-timeout`.

**Reset.** This is required in breakable mode: B1 refuses `breakable` without a `reset`. It runs before the first script and after every script, whether it passed, failed, timed out or was cancelled. Cancellation waits for the reset, up to a 120 s deadline. A reset that fails or overruns stops the run.

**Mock state.** `mock` steps call `Set.AddFault`, `Set.Trigger` and `Set.Start`, and `advance_time` once that lands.

- **Before `advance_time` lands:** a script with an `advance_time` step is `not_run: needs advance_time` and is listed as a gap.
- **Between scripts:** `Set.Reset(run_seed)` runs after every script (`mocks.go:485`). It clears faults, the call log and idempotency state, sets the clock offset to 0, and reseeds ids. Every script therefore starts from the same mock state.
- **Declines:** a decline comes from a published test value, as on the provider's sandbox, not from a fault.

**Outbox.** Mail the mocks accept is added to the project's outbox (`daemon/mocks.go:61-65`) only when `.agnt.kdl` has an `outbox` block. A script with an `open_link` step therefore needs one. Preflight checks this and refuses the script with `setup_failed: no outbox block`. At script start the crawler records the outbox's message count. `open_link` then works like this:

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
6. Publish the staged captures, only if every step passed **and** the reset succeeded (§ 6).

A failure is recorded with its stage. A failed script publishes nothing.

**Serial execution.** A breakable run executes one script at a time. The app's database, the mocks `Set` and the outbox are shared, so a breakable run never runs sessions in parallel. Guarded link walks keep today's two sessions.

## 4. Authoring: the AI in development and QA

agnt never calls a model. The AI the user runs uses these actions of a new `crawl` MCP tool:

| Action | Run state | Does |
|---|---|---|
| `check` | preflight | Runs B1–B6 and returns their evidence. Sends nothing. |
| `verify` | verifying | Runs the B7 canaries and writes the run receipt. |
| `plan` | — | Shows the coverage grid with its gaps (below). |
| `try {script}` | breakable | Runs one unsaved script with full setup and reset. Returns step results, the captures it would publish, mock calls and the states it reached. |
| `save {script}` | — | Writes `.agnt/crawl/<name>.json`, but only if a `try` of the byte-identical script passed in this project within the last 10 minutes. Byte-identical means canonical JSON with sorted keys. |
| `record {persona, seed}` | breakable | Opens a crawl browser that the AI drives with the browser tools (`proxy exec`, `snapshot`). Steps are assembled from the proxy's interaction log by the replaytest recorder (`replaytest/recorder.go:44` `Assemble`), and the result is returned as a draft for `try`. |
| `run {names \| all}` | per § 1 | The procedural run (§ 5). |
| `gaps` | — | Returns the last run's `gaps.json`. |

**`states.json`** (schema in C2) is written by the AI from the code and reviewed in the diff:

```json
{"version": 1,
 "routes": [{"template": "/checkout", "personas": ["member", "admin"], "anchor": "src/routes/checkout.tsx:CheckoutPage"}],
 "states": [{"id": "checkout.payment-declined", "route": "/checkout", "personas": ["member"],
             "evidence": {"selector": "[role=alert][data-reason=declined]"},
             "anchor": "src/checkout/pay.ts:handleDeclined",
             "catalog": "stripe:C-decline"}],
 "exclusions": [{"route": "/admin/export", "reason": "downloads a file; nothing to render", "until": "2027-03-01"}]}
```

- **Applicable cells.** The grid has one cell per route and persona pair listed in `routes`, and one cell per state and persona listed in `states`. It is not a Cartesian product.
- **Observed, not claimed.** A cell is **reached** only when a script's `capture` for it passed its route, persona and evidence checks at run time. `covers` is intent, and counts nothing.
- **An independent denominator.** The AI's list is checked against inputs it does not write:
  - **Routes:** every route the coverage map knows from passive observation and the link walk (§ 5).
  - **Personas:** every persona declared in `dev-oidc`.
  - **Provider edge cases:** every edge case in the declared providers' coverage contracts. C3 ships them machine-readably as `internal/mocks/catalog/<provider>.json` (ids, titles and the client operation each needs, such as `POST /v1/payment_intents`), generated from `docs/mocks/<provider>-coverage.md`. An edge case applies when the app's mock call log, from the discovery walk or earlier runs, shows the operation it needs. That is a deterministic rule, so no model is needed.
  
  An item missing from `states.json` is **undeclared**, and that is a gap. An edge case the app does not handle is declared as an exclusion with a reason. Exclusions carry an `until` date. After that date the exclusion becomes a gap again.
- **Anchors.** An anchor is `file:symbol`, and CI greps the symbol in the file. A missing anchor is a gap, so a renamed handler is flagged. An anchor proves only that the text is present; whether the state is reachable is what **reached** shows.

`plan` reports each dimension as:

- **declared**;
- **attempted**: a script ran;
- **reached**;
- **excluded**: with a reason and an expiry;
- **undeclared**.

A crawl setup is complete when every declared cell is reached or excluded and nothing is undeclared. The AI's QA job is to drive `plan` to complete.

## 5. CI replay

`agnt crawl run --ci` needs a running daemon and a project session. Like other CI uses, it starts them with `agnt run` or `agnt daemon start`. It autostarts the app, its proxy, the mocks and dev-oidc from the approved `.agnt.kdl`, and stops them at the end. It shares `designCrawlState`'s one-crawl-per-project lock (`designlib.go:500-505`), so a design-library crawl and a scripted run never overlap.

It runs in this order:

1. Preflight and verify (§ 1).
2. A discovery link walk, GET-only in every posture (`crawl.Run`, `crawl.go:198`), which feeds new routes to the coverage map. Its budget cuts are listed, and so is its `Unvisited` list, which is capped at 100 (`crawl.go:89-100`). A walk that stops on a budget makes route completeness `partial`, and that is a gap, never a pass. In CI the route denominator is `states.json` plus this run's walk. The map accumulated on a developer's machine is not used, so a clean CI run is reproducible.
3. Every saved script, serially.
4. The coverage reconciliation (§ 4).

- **No model.** No code path reaches a model, and a test pins this.
- **Budgets.** Per script, its `timeout_s`: default 60, at most 300, not counting seed and reset. Per run, 30 minutes. A script that runs out is `not_run: budget`.

**Script outcomes and exit codes:**

| Outcome | Class | Exit |
|---|---|---|
| `passed` | ok | 0 |
| `failed: step <n> <reason>` | failure | 1 |
| `setup_failed: <stage>` | failure | 1 |
| `stopped: <check>`, which ends the run | failure | 1 |
| `needs breakable` (the run was guarded) | gap | 3 |
| `not_run: budget` / `not_run: needs advance_time` | gap | 3 |
| Coverage: any of the following | gap | 3 |
| No `crawl` block, no scripts, or no `states.json` | config error | 2 |

The coverage gaps are:

- an undeclared route, persona or edge case;
- a declared cell that was not reached;
- a missing anchor;
- an expired exclusion.

When several outcomes apply, the run exits with the highest precedence: 1, then 2, then 3, then 0. A team chooses whether exit 3 fails its build.

CI writes `.agnt/crawl/gaps.json` (schema in C4: `{run_id, run_seed, items: [{kind, id, reason, script?, step?}]}`). The `crawl` tool's `gaps` action returns it to the next AI session. CI never edits a script.

## 6. Consumers: one crawler, captures per state

The link walker (`crawl.Run`, `crawl.go:198`) stays the discovery pass for guarded runs and for finding routes. Scripts are the state pass.

**Captures are staged.** A `capture` step stores the page under the run and script id. Captures are published to the design library and the coverage map only after every step has passed and the reset after the script has succeeded. A failed or stopped script publishes nothing.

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
| C2. Scripts and state | `crawl {}` block, step kinds and payload validation, placeholders, persona sign-in with `persona-check`, seed/reset, `mock` and `wait` steps, `open_link` with cursor, `states.json` schema and capture matching, `try`/`save`/`run`, staged captures | On the fixture, `run` reaches and captures:<ul><li>the app as two personas around a handoff: member submits, a mid-script `persona` step switches to admin, admin approves, and member sees the result. The sign-in pages themselves are setup, not captured;</li><li>a declined card;</li><li>a 3-D Secure challenge, answered in a `frame` step;</li><li>a late-webhook state (event step after the order exists);</li><li>the email-verify landing page;</li><li>a delete confirmation.</li></ul>After every script, the fixture's database checksum equals the reset baseline. Named tests:<ul><li>`TestCrawlScript_PlaceholderMissingFails`</li><li>`_CallPlaceholderNeedsExactlyOne`</li><li>`_OpenLinkIgnoresEarlierMessages`</li><li>`_SaveNeedsByteIdenticalPassingTry`</li><li>`_MockResetBetweenScripts`</li><li>`_FailedScriptPublishesNothing`</li></ul> |
| C3. Authoring loop | `record`, `plan`, the independent denominator (routes, personas, provider edge cases), anchors, exclusion expiry | In a scripted test (tool calls only), `plan` goes from gaps to complete on the fixture, and its counts match a hand count. A renamed handler gives `missing anchor`. A route the link walk finds that `states.json` omits gives `undeclared`. |
| C4. CI and consumers | `--ci`, the outcome table, `gaps.json`, publishing to the design library and the coverage map | `TestCrawlCI_NoModelPath`. Exit codes on planted cases: a broken selector gives 1; an undeclared route gives 3; no `states.json` gives 2; clean gives 0; several at once give the highest precedence. The design library shows `checkout.payment-declined` as its own entry. |

Every phase also passes the AGENTS.md gate on a runner. C1 must ship before any breakable write is possible.

## Open questions for the user

1. **`states.json` review.** It runs nothing, so ordinary code review is recommended over binding it to `agnt allow`. Please confirm.
2. **No built-in model.** `try` and `record` are driven by whatever AI the user runs, and agnt ships none. Please confirm.
