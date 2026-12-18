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
| Mocks and their state | `internal/mocks`: `Set.AddFault` `faults.go:66`, `Set.Trigger` `web.go:112`, `Set.Start` (playbooks) `playbook.go:223`, `Set.Reset` `mocks.go:496`, `Set.Calls` `mocks.go:528`, `Set.Origins` `mocks.go:460`, `Set.Now` `mocks.go:479`, and the shared clock's `advance_time` event (`clock.go:167`, through `Set.Trigger`) | Every state primitive the crawl needs from the provider side: faults, events (dispute, bounce, open, renewal), scenario playbooks, reset with a seed, the call log, and the mock clock. |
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
breakable ──clean finish──► done
    └───────any in-run failure──► stopping (reset, publish nothing more) ──► done (exit 1)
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

**Guarded** is the design-library link walk. The browser intercepts every resource type with `Fetch`. It uses `Target.setAutoAttach` with `waitForDebuggerOnStart` to guard new targets before they resume. App requests must stay on the proxy origin and use GET, HEAD or OPTIONS. Only the proxy telemetry beacon may receive other methods. The guard filters unsafe paths on documents, XHR, fetch, EventSource, Ping and Other requests. Pages and frames may open same-origin WebSockets for hot reload.

Every guarded report identifies the remaining risk of a GET handler or a same-origin WebSocket that writes on the server.

**Static assets from other origins (user decision, 2026-12-17; on by default).** In guarded mode, agnt’s Go fetcher handles paused GET requests for stylesheets, fonts and images on other origins over HTTPS on port 443 only (explicit or implied). It answers the browser with `Fetch.fulfillRequest`. The browser then loads the sheet as it would in production, so the design library and the CSS state graph read CDN-hosted CSS. Without this, every CDN stylesheet would be listed as unread. `proxy.StaticAssetFetcher` shares the public plane’s `guardedUpstreamFetcher.getHop`. The guard refuses redirects back to the app, including the proxy and backend origins. Chrome follows each permitted redirect and the guard checks the new request before fetching it. This preserves the final stylesheet URL as the base for imports and assets.
- **Reference-bound.** It fetches only the URL of the paused request, never a URL a tool or the AI names. There is no MCP fetch action.
- **SSRF.** `https` only (plain `http` assets stay refused). Every resolved address must pass `publish.CheckUpstreamOrigin`'s deny-list (private, loopback, link-local and metadata, CGNAT, multicast, unspecified, NAT64 forms). It dials the validated address itself (pin-and-dial), re-checks every redirect hop, and caps the chain at 5.
- **Limits.**
  - The content type must be on the subresource allowlist (CSS, raster images, fonts; SVG refused) and must match the request's resource type.
  - No `Content-Encoding`.
  - 2 MiB per asset, 32 MiB and 400 assets per crawl, 100 per origin.
  - 5 s to dial, 15 s per hop.

  A limit refuses the request, and the report names the reason.
- **No credentials.** The request carries only `User-Agent` and `Accept`. The page's cookies, `Authorization` header and client certificates are never forwarded, so an asset that needs them is refused and listed. The guard passes through `Access-Control-Allow-Origin` when present, the absolute `Location` on redirects, and the original `Content-Type` and bytes on success.
- **Known CORS limit.** The fetcher does not forward the page’s `Origin` header. If a font CDN only echoes a specific requesting origin, the font fails Chrome’s CORS check and is reported as unread.
- **Cache.** One cache per crawl run, keyed by URL, in memory only and never persisted.
- **Report.** The crawl report lists up to 200 successes (including cache hits) and 400 refusals with reasons in `static_assets`. `asset_log_cut` counts omitted entries. The totals in `assets_fetched`, `assets_refused` and `asset_bytes` cover the whole crawl. `asset_bytes` counts accepted bytes once per cached URL. If refused reads add bytes, `asset_bytes_downloaded` gives the total including those reads.
- **Mode.** Guarded only. Breakable mode does not use it and is not widened.

The states summary records up to 200 references from CDP stylesheet text in `sheets.refs`, with the remainder counted in `sheets.refs_cut`. Each reference resolves against its own stylesheet URL.

`crawl { static-assets "off" }` disables external fetching. In either setting, a guarded GET for a stylesheet, font or image on the app backend’s origin goes through the proxy with a browser-internal URL override. Requests already on the proxy origin keep their original path and query. Other off-origin requests stay refused as before: other methods, other resource types (XHR, fetch, scripts, documents, media), and other schemes.

Scenarios never perform, reset or advance in guarded (§ 3).

### Breakable: checked before any write

Breakable is reached only if every preflight check passes (all passive: no request leaves agnt) and then the verify step passes. Each failure is a loud refusal that names the check and the evidence, and the run ends in guarded.

| # | Check (preflight, passive) | How | Refusal |
|---|---|---|---|
| B1 | Operator opted in | `crawl { breakable }` in `.agnt.kdl`, loaded through `LoadAllowedConfig` (`trust.go:96`), so it is bound to `agnt allow`. | "breakable is not declared in the approved .agnt.kdl" |
| B2 | Every backend is loopback | The proxy target and each declared `api-origin` must resolve only to loopback. `SetCrawlPin` registers a cloned transport keyed by the run nonce. Only matching `X-Agnt-Crawl-Run` requests use its private pools, including TLS retries and WebSocket upgrades. Dials bypass environment proxies and accept only pinned loopback addresses. Ordinary, unknown and expired nonces use the shared transport. The daemon registers before sending canaries and clears the nonce on release. The C2 guard sets the same header on browser requests. | "api-origin api.dev.example resolves to 10.0.0.4, not loopback" |
| B3 | Every backend is this project's | Each loopback port in B2 is held by a process agnt manages **for this project**, or by a descendant of one. Today's `managedTreeChecker` (`port_preflight.go:151`) answers "managed by agnt", not "by which project". C1 adds a project-scoped variant: it walks the listener's ancestors to a managed PID, then maps that PID through the process registry to its `ProjectPath` and process id. The ancestor walk covers wrappers such as `npm run` and nodemon. Remedy when refused: start the server through `agnt run` or a declared script. | "port 4000 is held by pid 812, which no script of this project started; start it with a declared script" |
| B4 | No live credential reaches the app | Classify every launch value, including inherited values, against every provider's live pattern. Store only the verdict and public prefix for a match. Refuse any live class on any backend or any live-shaped assignment in any project `.env*` file, including samples, examples and overridden values. Follow directory links only inside the project and count each real directory once toward the 5,000-directory limit. Separately, every declared credential assignment (excluding sample and example files) must be a documented test credential or the mock's configured token. | "OTHER in .env.local is a live key (sk_live_…)" |
| B5 | Every declared provider points at its mock | Check each effective application base URL and any injected mock URL against the mock origin. An injected variable alone cannot verify application routing. Merge `env-files` in order, later values winning. The default is `".env" ".env.local" ".env.development" ".env.development.local"`. With `env-precedence "file"` (default), files override each backend's launch values. With `"process"`, files fill gaps only. B5 and B6 report the effective source and ignore unlisted files. | "AGNT_MOCK_STRIPE_URL is overridden in .env.development" |
| B6 | Sign-in is dev-oidc | `crawl { issuer-env "OIDC_ISSUER" }` names where the app reads its issuer. Its value, resolved by B5's rules, must equal the dev-oidc issuer URL. An app without sign-in declares `crawl { no-sign-in }`. In-run, any redirect to an origin off the allowlist stops the run, so a login that still goes to a real IdP is caught on its first use. | "OIDC_ISSUER is https://login.example.com, not dev-oidc" |

**Verify** runs only after B1–B6 pass.

- **B7 canary.**
  - **Declared:** each declared provider names a canary in `.agnt.kdl`, so it is bound to `agnt allow`. It is not declared in `app.json`, which is unbound by design (AGENTS.md rule 9). The `canaries` block contains entries such as `stripe "/api/products"`.
  - **GET only:** the method is always GET. A canary with any other method is refused at load. Each GET has a `canary-timeout` in whole seconds (1–600, default 30). A timeout names the deadline and path. Other transport failures retain their cause.
  - **The check:** verify calls `Set.Reset(run_seed)`, sends the canary through the proxy, then requires at least one new call on that provider's mock (`Set.Calls`, `mocks.go:528`).
  - **Attribution:** for the whole run the crawl holds an exclusive **mocks lease** on the project. During the lease, the `mocks` tool's mutating actions, the panel and playbooks refuse with "a crawl owns the mocks until <time>". Reads still work. Lease release detaches only its own live-key callback. Calls the app makes on its own, from background jobs or a user's own tab, can still land. So a canary's calls are counted only if they carry the canary's run nonce: the crawl sends `X-Agnt-Crawl-Run`, and the app must forward it to providers. Without that, B7 passes with "attribution: unverified", and the report says so.
  - **What it proves:** B7 only shows the app is wired to the mock. A GET against the real provider with a test credential (B4) has no effect, so even a wrong result is safe.
- **Run receipt.** On success, the run records:
  - the approved config hash;
  - the pinned addresses;
  - each backend's PID and process start time;
  - the identity of the project's `projectMocks` instance, which a config change replaces and nothing mutates (`daemon/mocks.go:16-22`), so `Set.Reset` leaves it unchanged;
  - the dev-oidc config generation.

  The receipt is rechecked before every script, and by a watcher every 2 s during one. A change stops the run immediately. Each observation has a five-second deadline. Three consecutive failed observations stop the run with the last error.
- **`run_seed`** is nonzero. It comes from `--seed`, or is derived from the run id, and is printed in the report so a run can be replayed.

**In-run checks (breakable).**

- **Live-key hit.** A live-key hit on any mock stops the run. Today the in-request detector (`redact.go:19`, `(sk|rk|pk)_live_`) knows Stripe's shapes only. C1 extends it from the provider table, one regex per provider whose live keys have a shape. Providers whose live and test keys look the same rely on B4, and the report says so per provider.
- **Origin allowlist.** The crawl's browser enables `Fetch` for every resource type (with `Target.setAutoAttach` for iframes, popups and workers) and fails every request to an origin other than:
  - the proxy origin;
  - the dev-oidc issuer;
  - mock origins (`Set.Origins`, `mocks.go:460`);
  - B2-verified `api-origin`s.
  
  In both modes Chrome maps the proxy hostname to verified loopback. Breakable also maps allowlisted issuer and API names. IP literals keep their addresses. Resolver rules end with `MAP * ~NOTFOUND`.

  `Fetch` cannot intercept WebSockets. Before resuming each page or iframe, the guard installs wrappers for `WebSocket` and `WebSocketStream` and blocks `WebTransport` with `Page.addScriptToEvaluateOnNewDocument`. It throws before a foreign handshake and reports the refusal. Guarded allows only the proxy origin. Breakable uses the origins above. `Network.webSocketCreated` remains a stop signal, including for workers where the page script cannot run.
- **Expected provider calls.** A scenario whose model bindings name a provider must cause at least one call on that mock, or it fails: "expected a call on <provider>; none came".

**Provider table.** This ships with agnt and is extended per mock. Each row is checked against the provider's docs.

| Provider | Credential variables (defaults, overridable per project) | Safe value | Base-URL variable |
|---|---|---|---|
| Stripe | `STRIPE_SECRET_KEY`, `STRIPE_API_KEY` | `sk_test_…`, `rk_test_…` | No SDK default. Set `stripe "<VAR>"` in `base-url-env` to name the variable the app passes to the Stripe client's host option |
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
| `move … surface="api"` | A move the UI offers no control for. On the `ui` adapter a move that changes nothing is passed over and counted `no_surface`; one that changes something stops the scenario as NOT CHECKED (`cli.md:291-294`). Use it for no-op self-loops. |

### The bindings (`<name>.agnt.json`)

```json
{
  "version": 1,
  "model": "checkout",
  "roles": {"customer": {"persona": "member"}, "manager": {"persona": "admin"}},
  "fixtures": {"one-cart-item": {"seed": "seed-cart", "start": "/cart"}},
  "instants": {"deadline": {"after_reset": "P7D"}},
  "machines": {
    "Order": {
      "instances": {"o1": {"scope": "[data-order-slot='1']", "redux": {"store": "orders", "path": "$.byId[0]"}, "at": "/orders/{{mockcall.stripe.POST /v1/payment_intents.$.metadata.order}}"}},
      "states": {
        "None":     {"absent": true},
        "Draft":    {"redux": {"store": "orders", "path": "@.status", "eq": "draft"}, "dom": {"route": "/cart", "present": "[data-testid=checkout]"}},
        "Declined": {"dom": {"route": "/checkout", "present": "[role=alert][data-reason=declined]"}},
        "Paid":     {"beacon": "Paid", "dom": {"route": "/orders/:id", "present": "[data-status=paid]"}}
      },
      "fields": {"total": {"redux": {"store": "orders", "path": "@.totalMinor"}, "dom": {"text": "[data-testid=order-total]", "parse": "money-minor"}}},
      "actions": {
        "submit":  {"steps": [{"control": "Checkout"}, {"fill": "#card", "value": "{{test.stripe.card_visa}}"}, {"control": "Pay"}], "providers": ["stripe"]},
        "decline": {"steps": [{"fill": "#card", "value": "{{test.stripe.card_declined}}"}, {"control": "Pay"}], "providers": ["stripe"]},
        "addNote": {"steps": [{"fill": "#note", "value": "{{args.note}}"}, {"control": "Save note"}]},
        "webhookLate":    {"mock": {"event": {"service": "stripe", "name": "webhooks_hold"}}},
        "webhookArrives": {"mock": {"event": {"service": "stripe", "name": "webhooks_release"}}},
        "verifyEmail":    {"steps": [{"open_link": {"to": "{{persona.member.email}}", "subject": "Verify", "link": "/verify/", "as": "member"}}]},
        "renew":   {"clock": {"service": "stripe", "default": "P30D"}},
        "approve": {"steps": [{"control": "Approve"}], "absent_is_refusal": true}
      },
      "refusals": {"order_paid": {"dom": {"present": "[role=alert][data-code=order_paid]"}}},
      "reports": {}
    }
  },
  "unbound": [{"element": "Order.reopen", "reason": "admin console only; not in this app's UI"}],
  "exclusions": []
}
```

**Predicate grammar.** Each state binds up to three **layers**, each a predicate object. The kinds:

| Layer | Form | Holds when |
|---|---|---|
| `beacon` | a state name | The newest beacon this document received for this instance names that state (§ 4). |
| an adapter (`redux`, `xstate`) | `{"path": "<path>", "eq" \| "ne" \| "in" \| "exists": …}` | The value at `path` in the adapter's newest snapshot compares as stated. `path` is a JSONPath subset: `$` (store root), `@` (the instance's `locate` root), `.name`, `[n]`, `['key']`. Comparisons are on JSON values: strings, numbers and booleans by equality; `in` takes a list. |
| `dom` | `{"route": "<template>", "present": "<selector>", "absent": "<selector>", "text": {"<selector>": "<regex>"}}` | Every listed part holds: the current route matches the template (`internal/coverage/template.go`); each `present` selector matches at least one visible element inside the instance's `scope` (the whole page when there is no `scope`); each `absent` selector matches none; each `text` regex matches the element's text. |

Rules:
- **A missing value never holds and never errors.** An absent store path, no snapshot yet, or no beacon this document: the predicate is false, and the evidence records why.
- **Instances** are located per layer: `scope` (a DOM root), and an adapter path stated per adapter (`"redux": "$.orders.byId[0]"`, used as `@`). A state marked `"absent": true` holds when the instance's locator finds nothing. This is how statewalk's `unborn` states and terminal states that leave the page are observed.
- **`observe-as`** states share one binding: the binding is written on the state they are observed as.
- **Fields** have a typed source per layer and a `parse` for DOM text: `int`, `minutes` (`H:MM`), `money-minor` (a price in minor units), or `string`. An unparseable value is left out of the reply, so statewalk does not compare it (`statewalk/README.md:154-155`), and it is listed as a bindings issue.
- **Parameters and reports.** `{{args.<name>}}` reads the action's statewalk `param` from the perform request. `reports` maps a model `report` to a layer path, returned in `done.fields`.
- **Every model element the run needs is bound,** or listed in `unbound` with a reason. An unbound allowed step is answered `unsupported`, so statewalk reports it NOT CHECKED, never passed (`statewalk/README.md:162-166`).
- **Step kinds are a closed list.** An unknown kind is a load error.

  | Kind | Does | Waits |
  |---|---|---|
  | `control` | Clicks the element named by role and accessible name (below). | Until the element is enabled, at most 10 s. If it is still disabled at the limit, the step ends there and the perform answers `refused {uncoded: true}` (§ 3); it is never a fault. |
  | `fill` | `{"fill": "<selector or label>", "value": "<text>"}`: finds a field by selector, or by its accessible label. It clears the field, then types the value with real key events so app handlers run. Placeholders resolve first. | Until the field is enabled and editable, at most 10 s. |
  | `select` | `{"select": "<selector or label>", "option": "<visible text or value>"}`. | As `fill`. |
  | `check` / `uncheck` | `{"check": "<selector or label>"}`. | As `fill`. |
  | `press` | `{"press": "Enter"}`: a key on the focused element. | — |
  | `navigate` | `{"navigate": "<route template with placeholders>"}`. | Until the load event, at most 15 s. |
  | `open_link` | State setup, below. | Until a message arrives, at most the step timeout. |
  | `wait_idle` | No network request in flight and no DOM mutation for 500 ms. | At most 30 s. |

  Fields and controls are looked up inside the instance's `scope`. A step that waits past its limit is a driver fault naming the step.
- **`at`** on an instance is the route template the driver returns to after a persona switch (§ 3). It may use placeholders.
- **`control`** clicks the element whose role and accessible name match, found through the accessibility tree (CDP `Accessibility.queryAXTree`), inside the instance's `scope`. Zero matches or several matches is a **driver fault** naming the control. A missing control is a bindings or render problem, never a refusal, **unless** the action sets `"absent_is_refusal": true`, which the model's author uses when the product refuses by not offering the control.
- **Placeholders** keep the earlier forms (`{{test.<provider>.<name>}}`, `{{persona.<name>.<claim>}}`, `{{run.<name>}}`, `{{mockcall…}}`) and add `{{args.<name>}}`. A missing value is a driver fault naming it.
- **`providers`** on an action is the list C1's in-run check uses: that action must cause at least one call on each named mock (§ 11).
- **Load-time checks** cover every rule above, against the model (`statewalk contract --json` gives the elements) and the `.agnt.kdl` `crawl` block. An error names the JSON path in the file.

### `.agnt.kdl` additions

The C1 `crawl { }` block (§ 1) gains, all bound to `agnt allow`:

```kdl
crawl {
    env-files ".env" ".env.local" ".env.development" ".env.development.local"
    env-precedence "file"
    canary-timeout 30
    // … other C1 settings …
    models "models"                 // where models and bindings live; default "models"
    statewalk "statewalk"           // the executable; default: on PATH
    adapters "redux" "xstate"       // the framework adapters this app opts into (§ 4)
    max-dom-only 0.5                // CI: fail (exit 3) when more than this share of observed states is dom-only; optional
    tlc                             // CI: also run statewalk tlc (needs docker); optional
}
```

`seed`, `reset`, `persona-check` and `persona-login-click` keep their C1/C2 meaning. A seed named by a model fixture must be declared here.

## 3. agnt as statewalk's `ui` driver

`agnt crawl driver` is a statewalk driver (protocol v1, JSON lines on stdin and stdout: `statewalk/docs/cli.md:247-266`). `agnt crawl run` starts statewalk, which starts the driver: `statewalk run <model> <features> --driver "agnt crawl driver --run <run_id>" --adapter ui --refusals --json --coverage <file> --junit <file> --deadline 300`. The driver is a thin process that talks to the daemon over IPC; the browser, mocks and run state stay in the daemon. It requires statewalk 1.1.0 or later, protocol 1 (`statewalk --version --json`, `cli.md:241-245`), for `advance`, `no_surface` and `fixture-unsupported`.

The protocol types are written fresh in a new package, `internal/statewalk/proto`, covering every v1 field including `clockBy` and `clockTo`. They follow `models/driver/main.go:32-72`, which predates `advance` and lacks those fields. `models/driver` keeps its own copy, because it must never import agnt's internals (`models/driver/main.go:5-7`).

**Every verb runs inside a C1 crawl run.** `agnt crawl run` creates it, and the driver attaches with `--run`. A driver started with no run answers `hello` with a fault naming `agnt crawl run`. **statewalk runs only in breakable.** A run that ends preflight or verify in `guarded` does its guarded link walk (C1) and does not start statewalk at all: every model is listed `needs breakable` (exit 3, § 8). As a defence in depth, a driver attached to a run that is not breakable answers `reset`, `perform` and `advance` with `unsupported` ("needs breakable").

**Driver to daemon.** The driver is a pipe. For each statewalk request it sends one hub command, `CRAWL DRIVE {run_id, request}`, whose payload is the statewalk request as received, and writes the daemon's reply back unchanged. `CRAWL ATTACH {run_id}` is sent once before `hello`; it fails unless the run exists and belongs to the caller's project. The daemon does everything else: the browser, sign-in, mocks, waits, staging and closes. The driver holds no state, so a crashed driver is a statewalk `fault` and the run's next `reset` (from a new driver) still closes the previous scenario.

**Scenario boundaries.** Protocol v1 has no "scenario ended" message. `reset` carries only the fixture (`cli.md:250`), and `bye` ends the driver (`models/driver/main.go:160-174`). So the driver numbers scenarios by its own resets:

- each `reset` after the first first **closes the previous scenario**: it runs the reset hook and `Set.Reset(run_seed)` (C1's reset after every script);
- `bye` closes the last one the same way, then exits.

A failed close stops the run, per C1. statewalk's confirmation replays (`reproduced`, `cli.md:173-175`) are scenarios like any other, with their own resets.

**Lazy sign-in and returning to the instance.** `reset` signs nobody in. It leaves the browser signed out on the fixture's `start` page, so an `observe` before any action sees the anonymous view. The first `perform` by an actor signs in that actor's persona (State setup, below), and a `perform` by a different actor switches persona the same way. Sign-in clears storage and goes through the login, so afterwards the driver **returns to the instance**: it navigates to the instance's `at` binding (a route template with placeholders, such as `/orders/{{mockcall.stripe.POST /v1/payment_intents.$.metadata.order}}`), or, without one, to the URL the instance was last observed on. Only then does it check the precondition.

| Verb | agnt does | Answers |
|---|---|---|
| `hello` | Reports `adapters: ["ui"]`, and `capabilities: ["clock"]` only when the project's mocks are on and the bindings bind at least one clocked action (`internal/mocks/clock.go`). | `ok` |
| `reset {fixture}` | Closes the previous scenario (above). Then: clear browser storage for the proxy origin and the dev-oidc cookie; run the fixture's seed script; navigate to the fixture's `start`. | `ok`. `unsupported` when the fixture has no binding (statewalk: `fixture-unsupported`, `cli.md:153-155`). `fault` when the close or the seed fails; a failed close also stops the run, per C1. |
| `perform {machine, action, instance, actor, role, args, expect}` | 1. Switch persona if needed, then return to the instance (above).<br>2. **Precondition:** observe the instance. If no state matches, or several do, answer `fault` naming the problem; the driver never attempts an action on a page it cannot identify. (Environment actions skip this; they act on the mocks, not the page.)<br>3. Run the bound steps (§ 2, step kinds), or the mock operation (`Set.AddFault` `faults.go:66`, `Set.Trigger` `web.go:112`, `Set.Start` `playbook.go:223`).<br>4. **Settle**, like `models/driver`'s `settle` after `done` (`models/driver/main.go:155-157`): wait until every instance in `expect` shows its predicted state, or a bound refusal's evidence appears, or 30 s pass. An expectation with no state change (a self-loop, or an empty `expect`) waits for the page to be quiet instead: no network request in flight and no DOM mutation for 500 ms, at most 30 s. statewalk never waits on a timer; waiting is the driver's job (`statewalk/README.md:169-171`). | `done`, with `fields` for any `reports`. `refused {code}` when a bound refusal's evidence appears. `refused {uncoded: true}` only when the step's control is present and disabled (`disabled` or `aria-disabled="true"`), or absent with `absent_is_refusal`. `unsupported` when the action has no binding. `fault` for a missing control, a missing placeholder or a precondition failure: never a product verdict. **A settle timeout is not a fault:** the driver answers `done`, and statewalk's next `observe` reports whatever state the product is really in, so an action that silently does nothing fails as a state mismatch (a product finding), not a driver error. |
| `advance {clockBy, clockTo}` | Converts the requested time to `advance_time`'s `by`. `clockBy` is ISO 8601 (`P7D`, `PT36H`), converted to whole seconds, because `parseBy` takes seconds or `36h`/`3d` and not ISO 8601 (`internal/mocks/clock.go:118-161`). `clockTo` names an instant in the bindings' `instants`, measured from the scenario's `reset` (`"deadline": {"after_reset": "P7D"}`). The driver moves the clock by the instant minus the mock time already elapsed since that reset (`Set.Now`), and by nothing when the instant has passed. A bare clock uses the action's `clock.default`. Then `Set.Trigger(<service>, "advance_time", {"by": <seconds>})` (`clock.go:167`), and the same wait as `perform`. | `done`. `unsupported` when the action has no clock binding, or the instant has no binding. **Only provider-side time moves.** The app's own timers and cron jobs do not, so a model step that needs them is NOT CHECKED, and the report says so. |
| `observe {machine, instance}` | Evaluates the instance's state predicates (§ 4) and its bound fields. | `ok {state, fields}`. When no state matches: `ok {state: "?unmatched"}`, and the evidence is recorded for the audit. statewalk reports a state mismatch, which § 7 classifies, never as a defect. When several states match: `ok {state: "?ambiguous"}`, the same way; § 7 classifies it as a bindings gap or contradictory app state, never a defect. **To verify first in C2:** that statewalk's runner accepts a state name the model does not declare and reports it as `state-mismatch`. If it refuses such a reply, the driver answers `fault` instead, and § 7 reads the evidence from agnt's own record of the observation. |
| `bye` | Closes the last scenario, then publishes the run's staged captures (below). | `ok`, then the driver exits. |

**Joining agnt's evidence to statewalk's results.** Protocol v1 sends no scenario name. The daemon records each reset's steps as statewalk renders a path step: `<action> <instance> by <actor>[ with <k>=<v>]` (`cli.md:128-130`). A failed scenario's `failure.path` from statewalk's JSON is matched against those records. The earliest matching reset is the original run, and a later one is its confirmation replay. A failure whose path matches no reset is reported with statewalk's evidence only, and says so.

**Captures.** At each `observe` and each completed `perform`, the driver stages a capture of the page **only if** the instance's observed state equals what the model predicted for that step. That is the `expect` entry for a `perform`, or, for an `observe`, the state of the instance's latest `expect` entry. A capture is therefore taken only when the product agreed with the model, and it needs no scenario verdict, which protocol v1 does not send.

Captures are keyed by the coverage map's `TargetKey`, with `p=<persona>`, `d=@seed:<fixture>` and `u=<Machine>.<State>`. They are deduplicated by key (newest wins), and published when the scenario that staged them closes successfully. They feed the design library and the coverage map, one entry per model state.

**Roles and personas.** Each model role maps to a dev-oidc persona. An actor whose role has no persona binding is a bindings load error.

**One scenario at a time.** Scenarios run serially, as C2 required: the database, the mocks `Set` and the outbox are shared.

### State setup (from the C2 design, unchanged except where noted)

The driver's `reset`, `perform` and scenario close (§ 3) use this setup. One statewalk scenario plays the part a script did.

**Persona sign-in.** The first `perform` by an actor signs in that actor's persona, and a `perform` by a different actor switches to that actor's persona (§ 3, lazy sign-in). Each sign-in does this:

1. **Clear state.** For the proxy origin: storage (`Storage.clearDataForOrigin`: cookies, localStorage, sessionStorage, IndexedDB) and the dev-oidc persona cookie. A fresh profile is already clear for the first sign-in.
2. **Get same-origin.** Load the proxy origin's dev-oidc page (`/__agnt/oidc/…`, `issuer.go:27`, served on the proxy by `internal/proxy/devoidc.go:98`). The next POST is then same-origin, as `switchPersona` requires (`handler.go:391`).
3. **Switch persona.** Submit `persona=<name>&client=<id>` to the switch endpoint from that page. The crawl's caller is local, so every declared persona is allowed (`issuer.go:96-100`). dev-oidc sets its persona cookie, clears the app's session cookies, and sends a 303 to the client's `login-path` (`handler.go:405-409`).
4. **Follow the login.** If the login page shows a button rather than redirecting, the crawler clicks `persona-login-click`. The browser then goes through dev-oidc's authorize to the app's callback, waiting on `wait for=url` for the callback, with a 15 s limit.
5. **Prove the identity.** `persona-check` must return that persona's `email` claim. Anything else is `setup_failed: signed in as <got>, expected <persona>`. No action is performed as an unproven persona, and a failed sign-in is a driver fault. `anon` skips steps 3–5, and its check must return no identity.

**Seed.** A model fixture binds to a `seed` entry (§ 2). The declared script runs through the process manager and must exit 0 within `seed-timeout`.

**Reset.** This is required in breakable mode: B1 refuses `breakable` without a `reset`. It runs before the first scenario and when each scenario closes (the next `reset`, or `bye`), whatever the scenario's outcome. Cancellation waits for the reset, up to a 120 s deadline. A reset that fails or overruns stops the run.

**Mock state.** Bound environment actions call `Set.AddFault`, `Set.Trigger` and `Set.Start`.

- **`advance_time`** has landed (`internal/mocks/clock.go:167`); a model's clocked environment actions use it through the driver's `advance`.
- **Between scripts:** `Set.Reset(run_seed)` runs at every scenario close (`mocks.go:496`). It clears faults, the call log and idempotency state, sets the clock offset to 0, and reseeds ids. Every scenario therefore starts from the same mock state.
- **Declines:** a decline comes from a published test value, as on the provider's sandbox, not from a fault.

**Outbox.** Mail the mocks accept is added to the project's outbox (`daemon/mocks.go:61-65`) only when `.agnt.kdl` has an `outbox` block. A model with an `open_link` binding therefore needs one. The bindings load check refuses the model with "no outbox block". At each `reset` the driver records the outbox's message count. An `open_link` binding (an action step `{"open_link": {"to", "subject", "link", "as"}}`) then works like this:

- **Which message:** it takes the newest message **after** that cursor, addressed to `to`, whose subject matches. It waits for one up to the step timeout.
- **Which link:** the link must match `link`. Zero or several matching links fail the step.
- **How it opens:** it uses `playbook_links.go`'s link capture and opens the link as the given device:
  - `scanner`: no cookies, HEAD then GET, as in the link playbooks. Both requests go through the crawl browser, so C1's origin allowlist applies: a link to any other origin stops the run;
  - `anon`: a fresh context;
  - a persona: that persona's signed-in context.

**Order for one scenario:**

1. Check the receipt. Before the first scenario only, run the reset hook and `Set.Reset(run_seed)`, so the first scenario starts clean.
2. `reset`: clear the browser and seed, then go to the fixture's `start`.
3. The scenario's `perform`, `advance` and `observe` steps. Sign-in happens lazily at the first `perform`.
4. Close at the next `reset`, or at `bye`. The close runs the reset hook, then `Set.Reset`.
5. Publish that scenario's staged captures, but only if the close succeeded (§ 3, Captures).

A failure is recorded with its stage. A scenario whose close fails publishes nothing, and the run stops.

**Serial execution.** A breakable run executes one scenario at a time. The app's database, the mocks `Set` and the outbox are shared, so a breakable run never runs sessions in parallel. Guarded link walks keep today's two sessions.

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

**Which layer decides.** When a page shows one instance:

1. **Choose the layer per state.** For each of the instance's states, take the highest layer that the state binds **and** that has data for this instance on this document: the beacon, if a beacon for the instance has arrived; otherwise an adapter, if it has a snapshot for the instance; otherwise `dom`. Partly instrumented apps therefore work: a state bound only by `dom` (Declined in the example) is judged by DOM even while the store has a snapshot.
2. **Match.** A state matches when its predicate holds in its chosen layer. Exactly one match is the observed state; none is `?unmatched`; several is `?ambiguous`. So the same bindings identify a state by beacon in a beacon build and by DOM in a vanilla build, and C3's two-build test relies on this.
3. **Cross-check the lower layers.** When a lower layer is bound too, agnt evaluates it as well. If it names a *different* state, that is a **layer disagreement**. It is recorded with both layers' evidence for the audit (§ 7), and the chosen layer's answer stands.

**Beacon lifetime.** A beacon value belongs to the document that sent it. It is dropped:
- on a navigation that replaces the document;
- when a newer beacon arrives for the same instance;
- when the app sends `state: null` for the instance, which means gone (`absent`).

A single-page app that changes route keeps its beacons until it sends new ones. A stale beacon then shows up as a layer disagreement, not as a silent wrong state.

**Adapter snapshots** are kept per source and have the same lifetime: per Redux DevTools connection (its `name` option, so each Zustand or Redux store is separate) and per XState actor (its `id` or `systemId`). The newest `send` or `@xstate.snapshot` for a source replaces that source's previous one. A binding names its source: `{"redux": {"store": "cart", "path": …}}`, `{"xstate": {"actor": "checkout", "value": "paid"}}`. A binding that names no source is valid only while there is exactly one source.

**Redux needs one check before C3 builds it.** The adapter implements every entry point Methods.md documents (`connect` with `init`, `send`, `subscribe`, `unsubscribe`, `error`, and the documented direct calls), forwarding each to a real extension when one is present. Redux Toolkit's `configureStore` reaches DevTools through its own integration, and C3 must confirm, from Redux Toolkit's and Redux DevTools' documentation, which documented global that integration calls.
- **If it calls a documented one,** the adapter implements it.
- **If it calls only an undocumented one,** Redux Toolkit apps use the beacon, and the adapter covers only apps that call `connect` directly.

The spec claims no more than that until the check is done.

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

A crawl setup is **complete** when: every model passes `statewalk check`; statewalk coverage shows every transition `covered` or `no_surface`, every refusal `covered` or `no_route` (`no_route` is the model's own statement that a role cannot attempt it), and every `params` item covered; `unsupported` refusals and pairs are reported, and pairs are not required; and nothing is unmodelled or past its exclusion date.

## 6. The live state graph

This is a framework-level integration: it is only as good as the state identification in § 4, and it is most useful in apps that use the beacon or an adapter.

**With a model.** A panel in agnt's page overlay shows the model's graph, rendered from the Mermaid that `statewalk check` writes (`<name>.mmd`, `cli.md:28`). As the user navigates:
- **Current state** is the node whose predicate matches, highlighted per instance, with the binding layer that matched (beacon, adapter or DOM) and `dom-only` called out.
- **Recent path**: the last transitions the user took, drawn on the graph.
- **Drift**: an observed change from state A to state B that the model has no move for is drawn as a dashed red edge and listed with its evidence (route, persona, the control just used, the framework or beacon values). It is either an app bug or a model gap (§ 7 says which evidence points which way).
- **Not yet reached**: model states never observed this session are dimmed.

**Without a model.** The panel shows an **observed, not modelled** graph, labelled as such on every node. Nodes are (route template, persona, and the beacon or adapter state when present, else a DOM-signature cluster); edges are the interaction (`interaction.js`) or navigation that preceded the change. `crawl draft` exports it as a draft model and bindings. A DOM-signature cluster is shown as a guess with its member count, never as a state.

**Budgets.** Beacon and adapter events are evaluated as they arrive, so no beacon- or adapter-identified state is skipped. DOM predicates are evaluated on navigation and on DOM mutation, debounced to at most once every 250 ms; a DOM-only state that lasts less than that can be missed, so drift between two DOM-only states is shown as "possible drift (DOM-only)", and an evaluation that takes over 20 ms is cut, reported in the panel ("state check took too long; showing last match"), and retried on the next change. The observed graph keeps at most 500 nodes; past that, the panel says so and stops adding nodes.

**Free and Pro.** The live panel for the current page (with or without a model) is free, like the other per-page audits. App-wide runs, the audit (§ 7) across the app, and CI are Pro (`whole_site`).

## 7. The state-model audit: unexplained UI is a finding

When a project's UI cannot be matched to a state model, that is itself worth reporting. State kept in ad hoc booleans and conditionals is where impossible and unreachable states come from. The audit reports it, and is careful about what "unexplained" means.

**Measure: state-model coverage.** Over a crawl run, or a session's live panel, this is the share of observed UI states and transitions that some model explains:
- **Explained:** the observation matched exactly one bound state, and the change between observations is a model move.
- **Unexplained:** `?unmatched`, `?ambiguous`, a layer disagreement, or a change that has no model move (drift).

**Each unexplained item is listed with its evidence:**
- route template, persona and fixture;
- the control or environment action that came just before it;
- the beacon and adapter values;
- the DOM signature;
- the statewalk failure, when there is one.

Each item then gets a classification, by rule. A **defect** is claimed only when all of these hold:

1. **statewalk failed the scenario with one of these `failure.kind`s** (`cli.md:161-163`), where the observed state was a named model state:
   - `accepted-forbidden`, `refusal-changed-state` or `refusal-changed-data`: the product accepted, or changed state on, something the model forbids;
   - `invariant`: an invariant broke on observed fields;
   - `state-mismatch` or `data-mismatch`: the product showed a different model state or value than the model predicted.
2. **The failure was reproduced.** For a state or refusal failure: statewalk's confirmation replay ran (CI never passes `--no-confirm`), and its `reproduced` sentence says the shortest path from a fresh reset failed the same way (`cli.md:173-175`). For a data failure, statewalk's sentence is only "the run took this path", which is not a second execution. So agnt confirms it itself: it copies that one scenario's block from the generated `.feature` file into a temporary file and runs it again with `statewalk run`, from a fresh reset. It is a defect only if the same field mismatches again.
3. **The state was the app's, not just the binding's.** The failing observation was identified by beacon or adapter, or by `dom` with no layer disagreement on that step. A failure identified only by `dom` is still reported as a defect, but it is worded "defect, identified from markup: check the binding for <state> first".

Everything else is reported with its evidence, as a risk or a gap, never as a defect:

| Evidence | Class | Wording |
|---|---|---|
| A failure that meets rule 1 but was not reproduced | **Unconfirmed** | "Seen once, not reproduced from a fresh reset: <path>." |
| `refused-allowed` or `wrong-refusal` | **Defect or bindings gap** | "The UI refused an action the model allows (or with another code). Either the app is wrong or the binding misses how the UI offers it." |
| `?unmatched` | **Unexplained state** | "This UI state matches no state in the model. It is either a state the model lacks or app state with no name." |
| A beacon or adapter value the model does not have, reached through a declared control, reproducibly | **Model gap** (most likely) | "State the app names but the model lacks: Order = 'refund_pending'." |
| `?ambiguous`, or a layer disagreement | **Contradictory state or bindings gap** | "Two states match at once (or the beacon says Paid while the page shows Declined). The app or the bindings may be wrong; no defect is claimed." |
| A state identifiable only by `dom` | **Unidentifiable state** | "This UI state has no named state in the app; it is told apart only by its markup." |
| A model state never reached in a complete run | **Unreached** | "Never reached: Subscription.Paused. Either the app cannot get there, or the bindings cannot." |

A **vanilla project** (no beacon, no adapter) gets the same audit. Its identification is mostly `dom`, and the report's first line gives the share of states identified only by `dom`. That way a low coverage number is not read as a sign of a low-quality app.

The per-page audit is free: the current page's states, drift and contradictions, shown in the live panel. The app-wide audit is Pro.

## 8. CI

`agnt crawl run --ci` runs these steps. The C1 preflight and verify are unchanged. No step calls a model.

1. **Check statewalk.** It must be installed, at 1.1.0 or later, protocol 1. Otherwise the run exits 2 with the install command.
2. **For each model:**
   - `statewalk check`;
   - `statewalk tlc`, when `crawl { tlc }` is set. If `tlc` is set and docker is unavailable, the run exits 2 and names docker; it never skips silently;
   - `statewalk gen`;
   - `statewalk run` with the flags in § 3, including `--json`, which agnt reads.
3. The discovery link walk and the independent denominator (unchanged).
4. The audit (§ 7) over the run.

**Exit codes.** agnt classifies statewalk's JSON result itself. It does not pass statewalk's exit code through, because statewalk exits 1 for `?unmatched` mismatches too, and those are not defects. Precedence runs 1, then 2, then 3, then 0.

| Outcome | Exit |
|---|---|
| A **defect** under § 7 (rules 1–3) | 1 |
| A model or TLC finding from `statewalk check` or `tlc` | 1 |
| A C1 stop, or a setup failure | 1 |
| statewalk exit 2 (a model or scenario error), a bindings load error, no models, `tlc` without docker, statewalk missing or too old | 2 |
| A driver fault (`error` outcome) | 2, reported as an agnt driver fault to fix |
| Any of these gaps:<ul><li>a transition `missing`;</li><li>a refusal neither `covered` nor `no_route` (statewalk's refusal statuses are `covered`, `missing`, `unsupported` and `no_route`, `cli.md:204-205`);</li><li>a `params` item not covered;</li><li>a `refused-allowed` or `wrong-refusal` failure (defect or bindings gap, § 7);</li><li>a scenario `not_checked`;</li><li>an unexplained, unconfirmed, ambiguous or unreached item;</li><li>an item that no model covers;</li><li>an expired exclusion;</li><li>the share of states identified only by `dom` above `crawl { max-dom-only }`, when that is set.</li></ul> | 3 |
| Clean | 0 |

CI writes `.agnt/crawl/runs/<run_id>/gaps.json`. It lists statewalk's missing items, the not-checked scenarios, the items no model covers and the audit's findings, for the next AI session. CI never edits a model or a bindings file.

## 9. Free and Pro

| Free | Pro |
|---|---|
| `crawl check`; `model_check` and `bindings_check` (no browser); the live state panel and per-page audit for the current page | Everything that drives the app: `bind_try`, `scenario_try`, `run`, CI mode, `draft`; app-wide audit |

## 10. Phasing, tests, done-when (C2 onward)

C1 is unchanged (§ 1, § 11 below). All tests use the synthetic fixture app `testdata/webapps/crawl` (dev-oidc sign-in, Stripe-mocked checkout, Postmark-mocked verify email, a delete, a SQLite reset), now with a `models/checkout.kdl` and bindings, and one build of the fixture that calls the beacon and one that does not.

| Phase | Scope | Done when |
|---|---|---|
| C2. Driver core | `internal/statewalk/proto`; `agnt crawl driver`; the five verbs; bindings schema and load checks; persona, fixture, reset, mock and clock mapping; staged captures | On the fixture, `statewalk run` with the agnt driver covers every transition and refusal of `checkout.kdl` (the handoff, a decline, a 3-D Secure challenge, a late webhook, the email-verify landing, a delete), and the database checksum equals the reset baseline after every scenario. Tests: `TestCrawlDriver_HelloNeedsRun`, `_GuardedPerformUnsupported`, `_PerformNeedsIdentifiedState`, `_ObserveUnmatchedAndAmbiguous`, `_MissingControlIsFaultNotRefusal`, `_DisabledControlIsUncodedRefusal`, `_ISO8601ClockConverted`, `_AdvanceMovesMockClockOnly`, `_UnboundStepIsUnsupported`, `_ScenarioClosesOnNextResetAndBye`, `_CaptureOnlyWhenObservationAgrees`, `_FailedCloseStopsRunAndPublishesNothing`, `_LazySignInAndPersonaSwitch`. Each mutation-checked. |
| C3. State identification | the beacon; the framework adapters marked buildable in § 4; predicate order; `dom-only` marking | With the beacon build, every state is identified by beacon; with the vanilla build, the same states are identified `dom-only` and the run still passes. Each adapter's test page proves its hook (present and absent). Tests: `TestStateBeacon_NoopWithoutAgnt`, `_UntrustedValuesLabelled`, `_DroppedOnDocumentReplace`, `_NullMeansAbsent`, `TestStateLayers_HighestLayerDecides`, `_DisagreementRecorded`, `TestAdapter_<name>_Absent`, `_ReadOnly`, `TestPredicate_MissingValueIsFalse`. The Redux Toolkit check (§ 4) is done before the redux adapter is built. |
| C4. Authoring and CI | `model_check`, `bindings_check`, `bind_try`, `scenario_try`, `plan`, `draft`; the denominator and catalogues; `--ci` exit table; `gaps.json` | Planted cases give the exit codes in § 8 (`TestCrawlCI_NoModelPath` pins no model call; `_UnmatchedIsGapNotDefect`; `_UnreproducedIsUnconfirmed`; `_TLCWithoutDockerExits2`; `_StatewalkTooOldExits2`). A route the walk finds and no model covers is `unmodelled`. |
| C5. Live graph and audit | the overlay panel; drift; observed graph and `draft` export; the audit with its classification rules | On the fixture: a planted drift (a control that skips a state) is drawn and listed; a planted contradiction (two exclusive flags) is reported as implicit-state risk, never as a defect; a planted model violation is the only thing reported as a defect. Budget tests: 500-node cap, 20 ms evaluation cut. |

C2 needs C1 shipped. C5 needs C3.

## 11. What changes in C1

Nothing in C1's contract changes. Two wording changes only, applied in § 1: "Scripts never run guarded" now reads "Scenarios never perform, reset or advance in guarded", and the in-run check that read a script's `needs.providers` now reads the `providers` of the action being performed (§ 2): that action must cause at least one call on each named mock. C1's tests and its run-state table are unchanged.

## Decisions (user, 2026-12-17)

The user accepted all four recommendations of the original spec (states.json review, no model, canary attribution, breakable on declaration):

1. **`states.json` is reviewed like ordinary code.** It runs nothing, so it is not bound to `agnt allow`. Seed and reset hooks, canaries and the `crawl {}` block stay bound.
2. **No built-in model.** `try` and `record` are driven by the user's own coding assistant. agnt ships no model and makes no model calls.
3. **An unforwarded canary is reported as unverified.** When the app does not forward `X-Agnt-Crawl-Run`, B7 passes with "attribution: unverified", and the report says so. This is not a failure.
4. **Breakable rests on the operator's declaration plus the checks.** The checks are evidence, not proof. Every breakable report states the residual risk in the fixed paragraph (§ 1).

### Decisions on the statewalk revision (user, 2026-12-17)

The user accepted all four recommendations:

1. **statewalk is a separate install.** `agnt crawl` checks for statewalk 1.1 or later and prints the install command when it is missing. Bundling (option b) is revisited when statewalk publishes; porting it to Go (option c) is not planned.
2. **Licence confirmed.** statewalk's dual MIT / Apache-2.0 licence is compatible with agnt's Apache-2.0, bundled or not.
3. **The beacon is not agnt-branded:** `window.__appState(...)`. Other tools can read it too. Every `window.__agnt.state` in this spec means `window.__appState`; the C3 build renames it.
4. **Pairs are reported only.** They are never required for "complete", because they grow quadratically.
