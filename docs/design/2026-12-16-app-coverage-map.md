# Application coverage map (Pro)

Status: proposal, revision 4, 2026-12-16. Nothing here is built. Tier: Pro, gated on the existing `whole_site` capability (`internal/license/gate.go:16-18`, "whole-site / multi-page crawling and operations"), which flow recording already checks (`internal/tools/flow_tool.go:103`).

## Decision this implements

Audits stay free: every per-page audit, including the security baseline, runs on the page in front of you at no cost. That is the reason to install agnt, and what ZAP, Lighthouse and the browser MCPs give away.

The paid part is coverage of the **whole application**. agnt keeps a map of the app's routes and the important states on them, crawls it, runs the existing audits on each state, and reports **inconsistencies**: a state that breaks a rule on its own (a failed request rendered exactly like an empty list), or a route that differs from the routes it should match (the one admin page without the admin nav, the one account page served to signed-out visitors). A team using an AI assistant gains most: the assistant edits many pages a day and checks only the one in front of it.

## Existing code versus new work

| Mechanism | Status | Evidence, or the phase that builds it |
|---|---|---|
| Pro gate `whole_site` | exists | `internal/license/gate.go:16`, `Manager.Check` `:214` |
| Response bodies of proxied requests, first 10 KiB | exists | `HTTPLogEntry.ResponseBody` `internal/proxy/log_types.go:134`, `maxRecordedBody` `internal/proxy/proxy_handler.go:867` |
| SPA navigation and per-load API grouping in the page | exists | `pushState` wrapper `internal/proxy/scripts/frames.js:353`; `loadId` `internal/proxy/scripts/api-tracker.js:192` |
| Caller trust | exists for WebSocket upgrades, and for HTTP only on errors | `controlCallerTrusted` `internal/proxy/ws_handler.go:103`, `httpCallerTrusted` `:207`; `Untrusted` set only for status >= 400 (`log_types.go:155-159`). For every document: **new, 1A** |
| A per-run request label the proxy recognises and keeps out of incidents and flows | exists for the security probe only | `X-Agnt-Security-Probe` + nonce, `internal/secaudit/client.go:21`, `runs.go:203`, `internal/proxy/secaudit_page.go:50`. Crawl marker on that model: **new, 2** |
| Deny-list of paths with real-world effects, including mutating GETs | exists | `internal/secaudit/budget.go:101-125` |
| Bounded GraphQL parser that tells `query` from `mutation` | exists in mocks | `internal/mocks/graphql.go:36,152`. Shared use by the guard: **new, 2** |
| Headless Chrome sessions with a cap | exists | `internal/chromedp/manager.go:28-38`, default 4 (`internal/config/agnt.go:297`) |
| Answering a driven browser's requests through CDP `Fetch` | exists in replay | `internal/replaytest/fetch_replay.go`; documented CDP domain |
| Mutators `empty_array`, `http_error` | exist in replay | `internal/replaytest/fuzz.go:19,22` |
| DOM skeleton and similarity compare | exist | `internal/replaytest/domsig.go:92`, `:382` |
| Path templating of API calls | exists | `TemplatePathFor`, `internal/replaytest/scenario.go:266` |
| Persona sign-in per browser | exists with a `dev-oidc` block | persona cookie read per request (`internal/devoidc/handler.go:477-481`); `SwitchScript` (`internal/devoidc/client.go:78`) |
| In-page audits | exist, run today in the user's tab through `ProxyExec` | `auditAll` `internal/proxy/scripts/api.js:242`; `api_audit` `internal/tools/api_audit.go:115-121`; responsive `internal/tools/responsive_audit.go:142`. Running the same code in the crawl's page with `Runtime.evaluate`: **new, 2**. The loading audit runs in the daemon over proxy data (`internal/tools/loading_audit.go:56`); filtering it to one crawl page: **new, 2** |
| Stable finding IDs | exist | `finding.StableID`, `internal/finding/finding.go:39` |
| Credential redaction of evidence | exists | `internal/secaudit/redact.go` |
| Payment provider stand-ins | exist, project-wide | `internal/proxy/mocks.go:16-24` |
| Chaos rules | exist, proxy-wide, match method and URL only | `internal/proxy/chaos.go:60`, `:792`. **Not used by the crawl.** |
| Replay checkpoints | **do not exist** | design only (`docs/design/2026-12-10-replay-checkpoints-chaos.md`). Not needed here |
| Licence file and activation | exist | `$XDG_STATE_HOME/agnt/license.lk` (`internal/license/store.go:19-28`); `agnt activate <key \| file \| ->` (`cmd/agnt/license.go:23,224`) |
| Observation frame and join, map store, keys, classifier, families, rules, crawl, CLI, `.gitignore` writer, sitemap/manifest reading, `activate --quiet` | **new** | phases below |

The crawl reuses replay's code inside the coverage feature; the tool is gated on `whole_site`, not replay's `advanced_testing`.

## Targets and observations

A page is rarely one screen. Most bugs live in states nobody opens by hand: the empty list, the failed request, the open dialog. Two keys keep "what we mean to cover" apart from "what rendered".

- A **target** is a coverage obligation: a route template plus at most one deliberate change. Its key does not change when the app's data does.
- An **observation** is what visits rendered under a target, keyed by the data classes actually seen. A target keeps a history of its observations.

### Keys, v1

```
TargetKey       v1|<route>|p=<persona>|w=<viewport>|d=<data>|u=<ui>|q=<query>|e=<env>
ObservationKey  <TargetKey>|o=<region>=<class>,...|c=<classifier version>
```

| Field | Values |
|---|---|
| `<route>` | normalised path template (Privacy section) |
| `p` | `anon`, a configured persona, or `?` (the user's own session, identity unknown) |
| `w` | `s` < 600 px, `m` 600-1023, `l` >= 1024 |
| `d` | `natural` (data as served), or **one forced** region: `<region>:<treatment>` |
| `u` | `-`, or one UI identifier (below) |
| `q`, `e` | `-`, or allow-listed query keys / flags and locale, `k=v` |
| `o` | each keyed region's observed class, `-` when the route has none |

Encoding: `|` separates fields and `,` list items; `=` and `:` separate a pair. Inside any value, `% | , = :` are percent-encoded, so a delimiter in a value never splits it. Lists are sorted by byte order of the encoded key. Path templates, region templates and identifiers keep their case (URLs are case-sensitive); `p`, `w` and class names are lower-case. `-` is not applicable; `?` is unknown. Phase 1A ships canonical test vectors for both keys.

The **baseline target** of a route is `p=<default persona>|w=l|d=natural|u=-|q=-|e=-`. A **derived target** changes exactly one field from it. A combination (a dialog over the forced-empty list) becomes a target only when observed in trusted traffic, recorded in a replay scenario, or declared.

**Observation history.** Each target keeps up to 6 observation summaries (key, first seen, last seen, visit count, last audited run) and the full evidence of the latest visit per observation key (at most 4 KiB each). So `/orders` can say "natural target seen as `some`, `empty` and `error`; audited as `some` and `error`". A natural target never counts as covering a forced one.

**Passive evidence from the user's own session.** Visits with `p=?` are filed under `p=?` targets, which are never visit candidates: the crawl never borrows the user's session. Their traffic, incidents and recorded flags are attached to the **route** and inherited by its targets for every persona, and an observed UI identifier proposes the same `u=` target for the default persona (source `observed-unknown-persona`).

### Regions and data classes

A **region** is an endpoint template, never a DOM area: `GET /api/orders`, or for GraphQL `POST /graphql#<operationName>` (`#?` when unnamed, which cannot be forced). Regions are chosen deterministically and kept until `coverage reclassify`: declared regions first, then JSON endpoints requested during the route's load (`loadId`) in first-request order, ties by byte order, at most 4. An endpoint requested 3 times at a near-constant interval is polling and never a region.

Classes: `error` (5xx, or GraphQL `errors` with null `data`), `denied` (401/403), `empty`, `one`, `some` (2-49), `many` (>= 50), `?`. The count is the length of the region's **primary array**. Its path is chosen once, from the first non-empty answer, and kept, so a later empty answer is read at the same path and a non-empty sibling such as `facets` cannot be picked instead. The order: a declared JSON pointer (`region "GET /api/orders" primary="/data/orders"`); else the top-level array; else the first of `data`, `results`, `items`, `edges`, `nodes` found within 5 levels (Relay `data.viewer.orders.edges` included); else the single largest array within 5 levels; else `?`. The class is computed **as the body streams through the proxy** (an item counter, up to 5 MiB), independent of the 10 KiB log cap; only class, count bucket and JSON shape are kept (**new, 1A**). The report shows each app's share of `?` regions, with a paste-ready `primary=` line for each.

Each route is labelled `client-data` (keyed regions, and `main` grows after the document arrives), `server-data` (no keyed region: Next.js server components, SvelteKit `load`, Rails, Django) or `mixed`.

### Producing forced data targets

Only in the crawl's own browser, by answering that region's request through CDP `Fetch`. Nothing changes in the proxy, so the user's tab never sees a forced state.

**Source responses.** `empty`, `many` and `error` start from a source: the response the same session received for that region on a natural visit, held in memory (`Fetch.getResponseBody`, up to 5 MiB, never written). If no natural visit to the route happened earlier in this run, the scheduler first makes an **acquisition visit** (navigate and settle, no audits, about 3 s) and shares its responses among all of the route's treatments. Acquisition visits count against the budget and appear in the plan.

| Treatment | How | Limit |
|---|---|---|
| `empty` | primary array set to `[]`, `total`/`count`/`totalCount` to 0 (`empty_array`) | needs a source with a primary array |
| `error` | 500 with the app's recorded error body for that endpoint, else a sibling's, else `{}` (`http_error`) | a retrying app may still show a spinner; what rendered at settle is recorded |
| `slow` | request held until the loading checks finish (max 10 s), then released | — |
| `many` | items repeated to 50, string `id` fields suffixed (new mutator) | needs a non-empty source |
| `denied` | 403 with the app's recorded 403 body | only if one was seen |

**Server-rendered data.** A server-data route's data targets come from observation, from a persona whose account has no data (a `new-user` persona gives an honest empty dashboard), or from a **declared seed recipe**: a dev-only URL the operator names (`target "/orders" data="empty" url="/orders?seed=empty"`). The seed recipe ships with forced data (Phase 3), not conditionally. Otherwise those targets are `known-not-audited`, reason `server-data`. A target needing a payment or mail provider the project has not mocked is `known-not-audited`, reason `no mock for <provider>`.

### UI targets

One step per target. Openers: a click on a control with `aria-haspopup`, `aria-controls`, `aria-expanded` or `role=tab`, and a change of a `<select>` to its second option, provided the control's label and any path it names pass the secaudit deny-list. Controls inside `main` are taken first, then the rest, in DOM order, at most 4 per route, so header dropdowns cannot use up the cap. Wizard steps and validation errors need a submit, which may write, so they are covered only as declared targets (`data-agnt-state`) or replay scenarios; the report says so.

The **UI identifier** is, in order: the `data-agnt-state` value; the opener's static `id` or `data-testid`; else role plus the opener's accessible name with digits, dates and quoted text removed and the path privacy rules applied (`dialog:delete-order`, not `dialog:delete-order-4021`). A name with more than 5 distinct values on one route collapses to `dialog:*`. Recipes store selectors built only from `id`, `data-testid`, role and `nth-of-type`, never from text.

### Caps

| Store | Default | Overflow |
|---|---|---|
| Targets with recipes and evidence | 2,000, 500 of them reserved for declared and recorded | observed-only targets unseen for 30 days evicted first; a declaration past the reserve is refused with a diagnostic |
| Known targets (key and score only) | 10,000 | counted on an overflow line |
| Targets with recipes per route | 12 | the rest become known |
| Route templates | 500 | counted on an overflow line |
| Examples per template / runs kept | 3 / 20 | oldest replaced |
| `map.json` | 20 MiB | write refused with a diagnostic |

Precedence when caps conflict: required targets, then declared, then recorded, then by score.

### Importance

```
score = 100·baseline + 40·declared + 25·recorded + 20·incident + 15·trio + 10·ui_observed + route_traffic
route_traffic = round(30 · log2(1 + visits) / log2(1 + max_visits))   # trusted, non-crawl visits to the route, 30 days
```

Flags are 0 or 1: `recorded` (a replay scenario step ends there), `incident` (on this route in 14 days), `trio` (forced `empty`, `error` or `slow`), `ui_observed` (the UI identifier was seen in trusted traffic). `route_traffic` is shared by all of a route's targets, so a busy route's forced targets outrank a quiet route's. Among equal scores, routes take turns (one target per route in byte order of route, then the next round); within a route, fewer recipe steps first, then key byte order.

## Passive observation (Phase 1A contract)

1. The proxy gives every proxied request an id and returns it in `X-Agnt-Req`; for a document, it writes the id into the injected bootstrap, since a page cannot read its own document headers.
2. The page script sends one `coverage_obs` frame per settled load or SPA navigation over the existing control WebSocket. Schema v1: `v`, browser session id, frame id, navigation sequence, `loadId`, document request id, URL, width, `lang`, viewport meta, title hash, `h1` count, skeleton tokens, primary-nav link targets, landmark set, UI identifier, `main` visible-text digest and alert/status text digest, request ids of the load's API calls, settle confidence.
3. **Settle** is adaptive: the page is quiet when no counted request is in flight and no DOM mutation has happened for twice the longest gap between this load's requests (floor 500 ms, cap 5 s passive, 10 s crawl). Polling regions, long-polls, server-sent events and WebSockets do not count. A frame that hit the cap carries `settle: low`; low-confidence evidence is kept but never votes or confirms.
4. The daemon joins the frame to proxy log entries by request id. The proxy supplies what the page cannot see: status, security headers, `Set-Cookie` flags, data class, trust, the persona cookie (HttpOnly), and the `Crawl` tag. Pending joins are bounded (1,000 frames or 2 MiB, 30 s expiry, oldest dropped and counted). A duplicate frame (same session, frame and navigation sequence) is dropped. A response arriving after expiry is ignored; a region with no joined response is class `?`.
5. A frame counts only from a connection `controlCallerTrusted` admitted, and a request only if `httpCallerTrusted` passes. Untrusted traffic adds no route, target, example or visit.
6. One daemon goroutine owns `map.json` and replaces it atomically, at most once every 5 s.

Two tabs on the same route add visits, not targets.

## Reaching a target

A recipe is the example URL, the persona, the `Fetch` answer for a forced region, and at most one UI step, or replay scenario steps. After it runs:

- **Identity predicates** must hold, or the result is `recipe_failed` and nothing is audited: the final URL matches the template; the persona cookie is the expected one; a forced region was requested and answered by the rule (an answer from cache fails this); the UI target is present. Causes recorded: 4xx/5xx document, redirect to sign-in or another template, timeout, missing selector, forced region never requested.
- **Data shift.** On a natural target, a new class vector is a new observation, recorded as `data_shifted`; the target is still audited and evidence is filed under the observed classes, so rules compare like with like.
- **Signature.** `CompareSkeleton` against the last audited skeleton. Below threshold: `signature_drifted`, still audited, diff attached. A missing heading or nav is then a finding, not "unreachable".
- A target that passed before and now fails its predicates is a `reach_regression`. Two failures with the same cause make it `unreachable`.

## The map

`.agnt/coverage/map.json`, local and git-ignored (agnt writes `.agnt/coverage/.gitignore` containing `*` and `!baseline.json`).

- **Route**: `template`, `examples`, `sources`, `family`, `data` label, `regions` (with primary paths), `traffic`, `targets`. Status derived from targets.
- **Target**: `key`, `sources`, `importance`, `required`, `status`, `reason`, `recipe`, `reach`, `deps`, `observations` (history and latest evidence), `audits` (per kind: `audit_version`, `run_id`, findings with `new` / `recurring` / `unverified` and `confirmed` / `candidate`).
- **Edge**: from, to, via (`link`, `get-form`, `spa-nav`, `scenario-step`).
- **Run**: id, times, budget per work class, targets attempted, skipped with reasons, validation cursor.

**Target status**: `declared`, `known`, `reached`, `audited`, `stale`, `unreachable` (cause), `known-not-audited` (reason: `server-data`, `no mock`, `needs write`, `over budget`, `excluded`).

Example after Phase 1A passive browsing of `/orders` (abridged):

```json
{
  "version": 1,
  "routes": {
    "/orders": {
      "family": "shell:1", "data": "client-data",
      "regions": {"GET /api/orders": {"primary": "/data/orders"}},
      "targets": [
        "v1|/orders|p=?|w=l|d=natural|u=-|q=-|e=-",
        "v1|/orders|p=?|w=l|d=natural|u=dialog:export-orders|q=-|e=-",
        "v1|/orders|p=member|w=l|d=natural|u=-|q=-|e=-",
        "v1|/orders|p=member|w=l|d=natural|u=dialog:export-orders|q=-|e=-"
      ]
    }
  },
  "targets": {
    "v1|/orders|p=?|w=l|d=natural|u=-|q=-|e=-": {
      "sources": ["observed"], "status": "known-not-audited", "reason": "user-session",
      "observations": [
        {"key": "…|o=GET /api/orders=some|c=1", "visits": 7},
        {"key": "…|o=GET /api/orders=empty|c=1", "visits": 1},
        {"key": "…|o=GET /api/orders=error|c=1", "visits": 1,
         "evidence": {"main_text_equals": "empty", "new_alert_text": false, "settle": "high"}}
      ]
    }
  }
}
```

The `p=member` targets are proposed for the default persona from the passive ones; the crawl adds `d=GET /api/orders:empty` and `:error` targets in Phase 2. The passive `error` observation already lets `failed-as-empty` raise a candidate.

## Where routes come from

1. **Trusted proxy traffic** (documents and SPA navigations).
2. **Replay scenarios** (`internal/replaytest`).
3. **Links and GET forms** on crawled pages, same origin.
4. **Declared**: `sitemap.xml`, and route directories read statically (Next.js `app/` and `pages/` without route groups or catch-all resolution, SvelteKit `routes/`). Files are read, never run. Declared-not-reached reasons: `auth-walled`, `interaction-only`, `catch-all`, `manifest-ambiguous`.
5. **The `coverage` block** in `.agnt.kdl`, bound by `agnt allow`: include/exclude, personas and sign-in, viewports, query keys, flags, declared targets, regions and seed recipes, `group`s, `accept`, `allow-write`, `allow-read`, `api-origin`, `allow-socket`, budgets. MCP `declare` and `exclude` are map-local and cannot override this block.

## The crawl

### Safety contract

Passive coverage sends nothing; it only reads traffic the user already made. **Active coverage (the crawl) requires a development or test environment with disposable data that the operator has approved**, and the operator is responsible for isolating its external integrations. agnt enforces what it can: the crawl refuses a proxy whose target is not loopback unless `crawl-remote-target` is set in the `coverage` block; the write guard below fails closed; payment providers are reached only through agnt's mocks. What agnt cannot prevent, and says in every run report: a GET handler that writes, server-side effects of reads (audit logs, "last seen"), and the app's own server-to-server calls. The crawl's browser contacts only the proxy origin, approved `api-origin`s, and other origins for GETs of scripts, styles and fonts.

### Isolation

Headless Chrome sessions (`internal/chromedp`) against the dev proxy, each its own process, profile and cookie jar. A session holds one persona at a time; several sessions may hold the same persona, each signed in separately. Sessions bypass service workers (`Network.setBypassServiceWorker`), and attach to iframes and workers with `Target.setAutoAttach` and `waitForDebuggerOnStart`, enabling `Fetch` on each before it resumes. The HTTP cache stays on, so unbundled dev-server modules load once per session; a forced answer served from cache fails the identity predicate rather than passing silently. The crawl never drives the user's tab and changes no proxy-wide state: no chaos rules, no mock toggles, no persona switch outside its own browser. Crawl pages are tagged in the page tracker, so `currentpage` and the user's panels ignore them.

### Personas

`anon` always. With a `dev-oidc` block, its personas through `SwitchScript` inside the session. Without one, a declared sign-in (**new, 2**):

```kdl
coverage {
    persona "member" {
        sign-in url="/login" success-url="/dashboard" {
            field "input[name=email]" env="AGNT_MEMBER_EMAIL"
            field "input[name=password]" env="AGNT_MEMBER_PASSWORD"
            submit "button[type=submit]"
            allow "POST /api/auth/login"
            allow "POST https://127.0.0.1:9000/token"
        }
    }
}
```

Credentials come from environment variables, never the file or the map, and their values are registered with the redactor for the run, so they cannot appear in evidence or errors. During sign-in only, and only until `success-url` (or a `success` selector) is reached, the guard admits the form's submission, the listed `allow` requests and the redirects they cause. Hosted identity providers, MFA and multi-step sign-in are out of scope for v1: such a persona is `unreachable: sign-in` with a reason, and `dev-oidc` is the supported route for them.

### Crawl marker (new, 2)

A per-run nonce, modelled on the security probe label. The crawl adds `X-Agnt-Crawl: <nonce>` through `Fetch` and holds an `agnt_crawl` cookie on the proxy origin, so a same-origin request that escapes interception is still marked. The proxy strips both, tags the log entry `Crawl`, raises no incident for it, records it in no flow or scenario, and counts it toward no importance.

### Write guard (new, 2)

Enforced in two places, with the same rules.
1. **Browser (`Fetch`)**, every origin: GET, HEAD and OPTIONS pass, unless the path matches the secaudit deny-lists (`/logout`, `/items/3/delete`, `?action=reset`). A POST passes as a read only when its body parses as GraphQL and every operation is a `query` (the mocks parser), or it matches an `allow-read` entry (method, path template, optional body field) for persisted queries and RPC-style reads. Anything else is failed before it leaves the browser unless it is answered by a forced-data rule, addressed to agnt's own paths (`/__devtool_mocks/`, the dev-oidc issuer), part of a sign-in, or in `allow-write`. Other origins: only `api-origin`s (agnt proposes loopback origins seen in trusted traffic; the operator approves them in `.agnt.kdl`) and GETs of scripts, styles and fonts; images and beacons to other origins are blocked, so analytics do not fire.
2. **Proxy**, for marked requests: the same rules again, as a second layer for anything the browser guard missed. WebSocket upgrades from marked connections are refused, except dev-server reload sockets recognised by protocol (Vite's `vite-hmr` subprotocol, Next.js `/_next/webpack-hmr`), labelled `dev-socket`, and paths in `allow-socket` (routes marked `socket-unguarded`). If a hot reload fires during a visit, the visit is discarded and retried once. Cross-origin WebSockets are blocked in the browser with `Network.setBlockedURLs`.

`api-origin` traffic does not pass the proxy, so it gets only the browser guard, no request ids, and data classes from `Fetch.getResponseBody` in the crawl only; the report marks those regions. Every refusal is logged with its reason. Recording an action is not permission to repeat it: a replay step that writes is replayed only if its requests are answered from the recording or allowed by `allow-write`; otherwise later targets are `known-not-audited: needs write`.

### Budgets, order and cost

| Limit | Default (Phase 2 replaces with measured p90 values) |
|---|---|
| Target visits per run (audit + acquisition + validation) | 300 |
| Validation visits | at most 30% of the run |
| Wall clock | 30 min |
| Sessions | 2 (within `automation.max-sessions`, default 4) |
| Navigations / in-flight document and API requests | 1 per second / 12 per session; static assets from the proxy origin are not limited |
| Per-target ceiling | 30 s |
| Link depth from seeds | 4 |

`agnt coverage crawl --dry-run` prints the plan, its estimate per work class and the limit that would stop it, before any browser starts. Work order: validation of due routes (from a persisted cursor, round-robin, within its 30%), then never-audited, `stale` and `unverified` targets by score, each forced target preceded by its acquisition visit when needed. Fresh audited targets are not revisited, so a run that hits its budget resumes where it stopped. At the default budget, a 500-template app validates every baseline over 6 runs; the report shows how many runs full validation takes.

**Audit sets.** Default-persona baselines: quality, accessibility, layout, the passive security half, `api_audit`, the loading audit. Other personas' baselines: an access check (status, redirect, `main` skeleton, about 3 s). Forced-data and UI targets: accessibility, layout, the observation extractor. Viewport targets: responsive only. Active security probes only on opt-in, under `security_audit`'s consent rules.

**Worked example** (cold run; estimates until Phase 2 measures them). 40 templates; personas `member` (default), `admin`, `anon`; 1.5 client regions per route.

| Work | Count | s each | Total |
|---|---|---|---|
| `member` baselines, full audits (also the acquisition for forced targets) | 40 | 12 | 480 s |
| `admin` and `anon` access checks | 80 | 3 | 240 s |
| Forced `empty` and `error` | 120 | 6 | 720 s |
| Forced `slow` (held up to 10 s) | 60 | 12 | 720 s |
| UI, 1 per route | 40 | 6 | 240 s |
| Viewport `s` | 40 | 4 | 160 s |
| **Total** | **380** | | **2,560 s of work** |

The 300-visit cap cuts the 80 lowest-scored visits (the UI and viewport targets). The remaining 2,160 s over two sessions, plus about 20 s of sign-ins, is about 18 minutes. The next run does the rest.

### Staleness and incremental runs

Raw document and bundle hashes change on every dev-server request, so they are not used. Each audited target keeps a dependency manifest (`deps`): a text-free skeleton digest; content hashes of the same-origin scripts and styles **that visit** loaded, keyed by URL with dev-server query strings (`?v=`, `?t=`, `?import`) stripped, and hashed after the same strings are stripped from import specifiers inside module bodies; the JSON shape of each region (object keys collapsed when an object has more than 20 keys or id-like keys); the security-header digest; and the classifier, observation, audit and config versions.

A validation visit (navigate and settle, about 3 s) to a route's baseline re-audits the baseline if its manifest changed. A derived target is re-audited when any hash in its own manifest that the validation visit also saw changed, when its region's shape changed, or after 3 days, because resources only a derived target loads (a dialog's lazy chunk) are not seen by validation. A route-split change re-audits that route; a shared-module change re-audits everything, in score order within the budget. A backend-only change that alters neither markup nor shape is not detected; `--full` re-audits all.

A finding is fixed only when its target was audited in this run, with the same audit version, and the finding was absent. On a target skipped, over budget, `recipe_failed` or `unreachable`, it is `unverified`.

## Inconsistency findings

Every finding is `confirmed` or `candidate`. Only confirmed findings fail CI or raise incidents. A rule may confirm only after meeting its precision gate (Phases); until then all its findings are candidates.

### Direct invariants

| Rule | Confirmed when all hold | Candidate otherwise when |
|---|---|---|
| `failed-as-empty` | the forced (or observed) `error` was served; a populated observation of the same target differs from the `empty` one in visible `main` text, proving the region renders; the `error` and `empty` states have equal visible text across the whole document after digits and timestamps are removed; no alert or status text appeared that is absent in `empty` (empty live regions such as a route announcer are ignored); both settled with high confidence | skeletons >= 0.95 similar but a condition is unproven |
| `dialog-focus` | for a modal dialog (`aria-modal=true` or `showModal()`): focus is outside it after opening, Tab leaves it, or Escape does not close it | a non-modal popover that Escape does not close |
| `anon-served` | a route declared `auth` returns 200 to `anon`, and the `anon` `main` contains region data the signed-in visit also rendered (same non-empty primary-array items) | 200 with a `main` skeleton >= 0.9 similar to the signed-in one |
| `cookie-flags` | the same cookie name is set with weaker Secure, HttpOnly or SameSite on one route than another | — |
| `mixed-content` | an https page loads an http asset | — |
| `duplicate-title` | — | templates sharing a title, one finding per title; over half sharing one becomes "title does not change on navigation" |

### Cohort rules

**Families**, assigned deterministically in this order:
1. operator `group`s;
2. a shared first static path segment with at least 6 templates, accepted only if at least 80% of them have shells (landmarks outside `main`, with aria-labels) within Jaccard 0.7 of the group's majority shell; otherwise its routes fall through;
3. the rest, in byte order of template: a route with at least 2 shell landmarks joins the existing family whose majority shell has the highest Jaccard with it, if >= 0.5 (ties: larger family, then family id byte order), else starts a family. Routes with fewer than 2 shell landmarks (`/login`, `/404`) are **unclassified**: they are compared only through a group or a path family. A page that lost its nav keeps 2 of 3 landmarks, Jaccard 0.67, and stays in its family.

Families never split on anonymous access.

**Votes and floors.** Each template casts one vote: from its default-persona baseline, or for state-treatment rules from the forced target of its first region by region order. Before the crawl exists (Phase 1B), the vote is the template's most recent high-confidence `w=l` observation of any persona; such findings are candidates. A target is ineligible for a rule only when that rule's own fields are `?` or settle was low. Floors: automatic families, **6 templates and 80%**; operator groups, **3 and 80%**; state-treatment rules, **8 and 85%** (a toast versus an inline error is sometimes intentional). Below a floor the rule records `insufficient_baseline`, and the report gives a paste-ready `group` snippet for the family.

**Direction.** For ordered properties (headers, cookie flags, landmarks present) the rule knows which value is weaker. An outlier is reported only when it is weaker than the majority. A minority that is stronger produces one candidate against the family instead ("CSP on 1 of 12 routes; 11 lack it"). Header findings say "observed on the dev server; production headers may differ".

**Confirmation.** A cohort finding is confirmed when the floor is met, the same outlier and evidence appear in two runs, and at least one of them is a crawl baseline visit.

**Accepted differences.** `accept "<rule>" "<template pattern>" reason="..."` in the `coverage` block. An accepted outlier is neither reported nor counted. Map-local excludes and accepts made through MCP are ignored by `--ci`, so the AI assistant cannot silence CI.

### Evidence contracts

Evidence lives in observations, so rules re-run without a visit. Finding identity: `finding.StableID("coverage:" + rule, family or route, outlier template)`.

| Rule | Kind | Evidence (from `coverage_obs` or proxy) | Eligible | Phase |
|---|---|---|---|---|
| `sec-headers` | cohort | CSP directive-set hash, HSTS bucket, frame-ancestors/X-Frame-Options, Referrer-Policy, nosniff | family | 1B |
| `doc-meta` | cohort | `lang`, viewport meta, `h1` count | family | 1B |
| `shell-landmarks` | cohort | landmark set outside `main` | family | 1B |
| `nav-set` | cohort | primary-nav target templates as a set; order separately | family | 1B |
| `cookie-flags`, `mixed-content`, `duplicate-title` | invariant | per-name flags, insecure asset templates, title hash | — | 1B |
| `failed-as-empty` | invariant | text digests, alert digest, settle | client-data | 1B candidate from observations; 2 confirmed |
| `empty-state` | cohort | distinct empty message in forced `empty` `main` | client-data in family | 3 |
| `loading-kind`, `error-kind` | cohort | `progressbar`/`aria-busy`/none; inline alert/toast/full page/none | client-data in family | 4 |
| `dialog-focus` | invariant | focus trace from the accessibility audit | UI targets | 4 |
| `anon-access` | cohort | served vs redirected/denied for `anon`; fires when >= 80% deny and one serves | family | 4 |
| `anon-served` | invariant | status, region items, skeleton similarity | declared `auth` | 4 |

Deferred until these have measured precision: off-palette design tokens and API error-shape consistency. Dropped: "a control shown to a persona whose request is refused", which needs the write the crawl refuses to send.

Each rule ships three fixtures: a planted outlier (fires), a consistent app (silent), and a multi-layout app with marketing, sign-in and admin shells (silent).

## Surfaces

- **MCP tool `coverage`.** Read: `map`, `routes`, `route`, `targets` (by status, family, reason), `target` (recipe, reach, observations, audits), `findings`, `diff`. Write: `crawl` (`start`, `stop`, `status`, `dry_run`), `exclude`, `declare` (map-local). Errors are `IsError` results.
- **CLI.** `agnt coverage report` (text, then HTML shareable on the publish plane), `agnt coverage crawl [--full|--dry-run|--ci]`, `agnt coverage baseline`.
- **Indicator panel.** A Coverage tab: route tree, target status chips, finding counts. Clicking a target opens its route in the user's tab, without forcing data.
- **Incidents.** A new confirmed finding from a run the AI assistant started goes through the incident pipeline, the only alert path to the AI.

**CI.** `agnt coverage baseline` writes `.agnt/coverage/baseline.json` for commit, in two separate lists: targets (key, `required` flag, expected reach) and findings (a flat, sorted list of `HMAC(key, target key + finding ID)`), plus rule and audit versions and accepted differences. The findings list shows a count but not which routes have findings. `agnt coverage crawl --ci --baseline <file>` exits:
- 1 on a confirmed finding not in the baseline;
- 2 on lost required coverage: a required target expected reachable fails its predicates (no previous run needed);
- 3 when the budget ended before every required target was visited (configurable to pass).

Without a baseline, `--ci` refuses to run. The HMAC key comes from `AGNT_COVERAGE_KEY`, kept outside the repository and given to CI as a secret; fork pull requests without the secret run with `--ci` reporting only exit codes 2 and 3. Writing a plain baseline needs `--plain`, and the file then says it lists open findings. The runner needs the app, the daemon and an approved project (`agnt allow`, a non-interactive command, `cmd/agnt/allow.go`).

**CI licence.** Decided 2026-12-29: a **team CI key**. Built for `agnt ci run`; the coverage map's own CI mode can use the same key later.

A seat licence needs a redeem per device (`internal/license/service.go`), which a throwaway runner cannot keep, and `agnt activate` prints the licensee's email into a log that may be public. So a CI key is another thing than a seat:

- **It has no seat and is never installed.** The job passes it in `AGNT_CI_LICENSE`, from a CI secret. `agnt activate` refuses it.
- **It is an ordinary signed licence with one capability, `ci_run`.** Only `agnt ci run` accepts that capability, and takes it as `advanced_testing` for its own run. Everywhere else it grants nothing, also when it lists other capabilities beside it. Older versions of agnt do not know `ci_run` and so grant nothing for it. The format, the certificate version and the root key stay as they are.
- **It is not shown.** The command prints neither the key nor the email, team or customer in it. It takes the variable out of its environment before it starts anything, so the app under test does not inherit it. That is no wall: a program of the same user can still read the environment the command was started with (`/proc/<pid>/environ` on Linux), so code that must not have the key must not run in a job that has it.
- **Its private daemon trusts the check once.** For the length of one run the daemon grants `advanced_testing` to whoever reaches its socket, which is in a new directory only this user can open. A program of the same user could play its own playbooks there meanwhile.
- **A bad key ends the run** (exit 2). There is no falling back to an installed licence, which would hide an expired secret. Without the variable, an installed licence with `advanced_testing` runs the command, so a developer can run it locally.
- **Its end is that of any licence:** the expiry, then the grace it states, with a warning in the log.

**What it cannot stop.** The key is checked offline. Nothing counts runners, repositories or companies, a copied key works until it expires, and withdrawing a single key is not possible (only the signing key can be withdrawn, `docs/licensing.md`). Whoever can change the job, or reads the secret, has the key. A short term is the only technical limit. The rest is up to the terms, which must state:

1. One key is for one team of one company: the customer it was sold to.
2. It covers that customer's own repositories and builds, with no limit on runners, for as many developers as the team has paid seats. Everyone whose changes the builds test needs a seat.
3. It may not be shared, published, resold, or used to run builds for others. An agency needs its client's key or its own agreement.
4. It is kept as a secret. The customer says so when it leaks, and gets a new one.
5. It ends with the subscription.
6. agnt cannot check any of this from an offline key and does not phone home. The customer confirms compliance when asked.

**Pull requests from forks** get no secrets on most CI services, so the command exits 2 there. Run it on pushes, or skip the job for forks, so that the skip is visible in the workflow. Never hand the secret to a fork's code (`pull_request_target` with a checkout of the fork).

Issuing: `agnt license issue --caps ci_run` signs one by hand. The licence service must learn to issue them (its own repository).

## Free vs Pro

| Free | Pro (`whole_site`) |
|---|---|
| Every per-page audit, including the security baseline | The map, passive cross-page findings, the crawl, per-target audits |
| The routes the proxy has seen this session, computed live from trusted traffic | Cross-state findings, `diff`, reports, the Coverage tab, CI mode |

The free list and the map share one normalisation function, with a test that both report the same routes for one recorded session. The free tier never reads or writes `map.json`. A Pro action on the free tier is refused with the nearest free per-page tool named, never an empty result.

## Security and privacy

- **Exposure.** Unchanged: local headless Chrome against the existing proxy, no listener. Destinations as in the safety contract.
- **Approval and trust.** The whole `coverage` block is bound by `agnt allow`. Only trusted traffic feeds the map; crawl traffic is tagged and kept out of incidents and importance.
- **Path normalisation.** A segment becomes `:param` when it is numeric, a UUID, hex of 8+ characters, a date, contains `@`, has high entropy (>= 3.5 bits per character, 12+ characters), mixes letters and digits in an id-like pattern, or follows a token-like segment (`reset`, `invite`, `verify`, `share`, `token`, `magic`, `confirm`, `unsubscribe`). A position with more than 20 distinct values collapses only when the values were reached from links inside `main`, never `nav`, and none is a declared or manifest route, so `/settings/profile` and `/settings/billing` stay apart. A merge of templates is listed as `template_merged` in the diff, not as fixed and new findings. Query values are dropped unless allow-listed; fragments are dropped.
- **One sanitiser for every persisted string.** Before anything is written to the map, the baseline, a report or MCP output, each string field passes one function: a length limit (120 characters; longer values replaced by a hash), the path rules above, and credential redaction with the run's registered secret values. Field classes:

| Field | `map.json` | `baseline.json` | Report / MCP |
|---|---|---|---|
| Route and region templates | yes | yes | yes |
| Example URLs | only if no segment tripped the `@`, entropy or token rules; otherwise memory only | no | templates only |
| UI identifiers, landmark labels | sanitised | `data-agnt-state` as is; others hashed | sanitised |
| Selectors | `id`/`data-testid`/role/`nth-of-type` only | no | on request |
| JSON shapes | key names, collapsed as in Staleness | no | no |
| Allow-listed query and env values | yes | yes | yes |
| Evidence | digests and bounded excerpts | no | yes |
| Response bodies, form values, cookies, tokens, credentials | never | never | never |
| Finding IDs | yes | HMAC, flat list | yes |

- **Public repos.** `map.json` stays git-ignored: it describes security posture route by route. A published report is the operator's explicit act.
- **Honest coverage.** Every target not audited carries a status and a reason.

## Phases

Calibration apps are named before Phase 1A starts: two open-source apps, one SPA with a JSON API and one server-rendered. **Precision gate** for a rule to confirm (and so fail CI): at least 20 findings reviewed across the calibration apps and fixtures with at least 90% judged true, and at least 90% recall on the planted-defect fixture suite (at least 10 planted defects per rule). Candidates need 70% precision to stay enabled by default.

| Phase | Scope | Done when |
|---|---|---|
| 1A. Trusted observation and store | Request ids, `coverage_obs`, join, settle, trust for every document, streaming classifier and primary paths, keys with test vectors, observation history, persona bridging, normalisation and sanitiser, map store and caps, `.gitignore`, free live list, `coverage` read actions, `activate --quiet`, fixture app `testdata/webapps/coverage` | (a) A scripted session on `/orders` (items, empty, failed, dialog open) yields the targets and three observations of the example, and no forced target. (b) Reordered requests, changed row text, a second tab and a reseed add no target. (c) Key test vectors pass, including delimiters and mixed case in values. (d) Emails, reset tokens and id-like slugs collapse; six `/settings/*` pages do not. (e) Untrusted traffic adds nothing. (f) The free list works with `map.json` unreadable and matches the map's routes. |
| 1B. Passive report (first paid value) | Families, the 1B rules (cohort ones as candidates), `failed-as-empty` candidates, accepted differences, text report and `diff` | (a) Each rule fires on its outlier fixture and is silent on the consistent and multi-layout fixtures. (b) On the calibration apps: data-label split, `?` region share, family sizes and `insufficient_baseline` rate published. **Decision gate:** at least 5 actionable findings across the two apps, or the crawl phases are re-planned. |
| 2. Safe crawl, baselines, forced `empty`/`error` | Marker, both guards, sessions, sign-in, budgets and work classes, `--dry-run`, link discovery, baseline audits in the crawl page, access checks, reach results, acquisition visits, forced `empty` and `error`, `failed-as-empty` confirmed | (a) A page that POSTs on load, a GraphQL mutation, `GET /logout`, a WebSocket write and an analytics pixel cause no upstream effect; refusals logged. (b) A GraphQL query page renders data; Vite and Next.js dev servers settle with their reload sockets. (c) The user's tab sees no crawl effect, page or incident. (d) A removed `h1` gives `signature_drifted` and a finding. (e) p50/p90 per work class measured on the calibration apps; defaults and the cost table replaced. (f) `failed-as-empty` meets the precision gate. |
| 3. Remaining data treatments | `slow`, `many`, `denied`, seed recipes, `empty-state`, importance and resume order | (a) Every client-data region of the fixture reaches all treatments in one default run. (b) A seed recipe gives a server-rendered fixture route its `empty` target. (c) Two runs on one map pick the same targets; an interrupted run resumes. (d) `empty-state` meets the gate. |
| 4. UI and persona rules | UI steps and identifiers, `dialog-focus`, `loading-kind`, `error-kind`, `anon-access`, `anon-served` | Each rule passes its fixtures and the gate, or stays candidate-only. |
| 5. Incremental runs and CI | Manifests, validation cursor, `unverified`, `baseline` with HMAC, `--ci` exit codes, HTML report, Coverage tab, incidents | (a) A route-split edit re-audits only that route; a shared-module edit re-audits in score order. (b) Skipped targets show `unverified`. (c) `--ci` returns 1, 2 and 3 on planted cases, 0 on a clean run, refuses without a baseline. |
| 6. Declared routes and replay recipes | `sitemap.xml`, static route directories, declared-not-reached reasons, replay steps as recipes | A Next.js fixture's routes are reached or declared-not-reached with a reason; a replay scenario reaches a target the link crawl cannot, with no unallowed write. |

## Open questions (blockers)

1. ~~**CI licence form**~~ Decided 2026-12-29: a team CI key ("CI licence" above).
2. **Thresholds.** Drift similarity, the family Jaccard values and the floors are starting values; 1B and 2 measurements replace them. If most families stay `insufficient_baseline`, operator groups become the default setup step.
3. **Server-rendered share.** If 1B shows most routes are server-data, framework adapters for seed data move ahead of Phase 4.
4. **Guard friction.** How many apps need `allow-read`, `allow-write` or `api-origin` before the crawl renders real data? agnt proposes entries from trusted traffic; the operator approves them in `.agnt.kdl`.
5. **Hosted identity providers.** Whether to support a headed, operator-completed sign-in whose cookies the crawl session keeps, for apps without `dev-oidc`.
