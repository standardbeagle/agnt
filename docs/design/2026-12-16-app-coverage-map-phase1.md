# Application coverage map, Phase 1: implementation spec

Status: implementation spec, revision 4, 2026-12-16. Nothing here is built. The rationale, the full model and the later phases are in the design, [2026-12-16-app-coverage-map.md](2026-12-16-app-coverage-map.md) ("the design"); this document does not repeat them. Every difference from the design is listed under [Corrections](#corrections-to-the-design) or [Decisions](#decisions-that-differ-from-the-design).

## Scope

Phase 1 is the design's 1A + 1B: the **passive** map and the first cross-page rules. It sends no request of its own, drives no browser and forces no state. It reads only trusted traffic that the user's own browser already sends through the dev proxy.

Four slices, each shippable and testable on its own:

| Slice | Delivers | Depends on |
|---|---|---|
| **P1.0** `activate --quiet` | CI-safe licence install output | nothing |
| **P1.1** Observation | request ids, upstream header and cookie capture, JSON array census, `coverage_obs` page frame, daemon join | nothing |
| **P1.2** Store | keys, normalisation, sanitiser, `map.json` with byte-sized sections, free live list, `COVERAGE` IPC, MCP read actions, licence states | P1.1 |
| **P1.3** Rules and report | families, 5 passive rules (`doc-meta` with two checks; all **candidate**), accepted differences, committable baseline, `diff`, `agnt coverage report` | P1.2 |
| **P1.4** Design library | the route normaliser and crawl walker, built ahead of P1.1–P1.3; tokens, component families and off-system values across crawled pages; the library page; `DESIGN.md` export. See [2026-12-16-design-library.md](2026-12-16-design-library.md) | nothing (shares `coverage.Template` and the walker) |

Not in Phase 1 (design phase in brackets): crawling, personas other than `?`, forced data and seed recipes [2–3], UI openers [4], `failed-as-empty` and `mixed-content` [2], confirmed findings and incidents [2, per rule after its precision gate], CI exit codes, the Coverage tab and the HTML report [5]. Because nothing is confirmed, Phase 1 raises **no incidents** and fails no build.

## Corrections to the design

Each was checked against the design text and the code. The fixes are normative for Phase 1 and for the design's later phases.

| # | Error in the design | Fix |
|---|---|---|
| C1 | `d=` ("Keys, v1") has no form for a seed recipe, and the example's status reason `user-session` is missing from the reason list ("The map"). | `d = "natural" \| <region> ":" <treatment> \| "@seed:" <name>`, `name = [a-z0-9-]{1,32}`. A region starts with an HTTP method, so `@` is unambiguous. Phase 1 writes only `natural`; the parser accepts all three, so Phase 3 needs no new key version. The reason list gains `user-session`, the reason on every Phase 1 target. |
| C2 | The importance formula gives a non-default persona's baseline (the access check) no term. In the worked example the 80 access checks and 40 viewport targets then tie on `route_traffic`, and the 300-visit cap cuts access checks, not "UI and viewport targets". | Add `30·persona_baseline` (1 for `p≠default, w=l, d=natural, u=-`). The cut then falls on the 40 viewport targets (score 0) and the UI targets (≤ 10), reordered only by `route_traffic`, which is what the example says. Phase 1 uses only the passive terms (P1.2 § Importance). |
| C3 | 2,000 targets × 6 observations × 4 KiB of evidence is about 47 MiB, but `map.json` is capped at 20 MiB. | The map is sized by bytes, section by section (P1.2 § Sizing). The section caps add up to 14.5 MiB under a 16 MiB hard cap, and a test fills every section to its cap. |
| C4 | The browser HTTP cache defeats forced treatments: a response served from cache never reaches CDP `Fetch` request interception, so a cacheable region would be `recipe_failed` on every run, not occasionally. | Out of Phase 1 (no forcing). Phase 2 requirement: forced and acquisition visits run with `Network.setCacheDisabled` (documented CDP) on the crawl session. Phase 1 handles the passive side of the same problem; see P1.1 § Cache. |
| C5a | A route in a two-landmark shell that loses its nav keeps 1 landmark. It falls below the 2-landmark threshold, becomes unclassified, and the defect is never compared. | Family membership is **sticky** (P1.3 § Families). A later broken observation is judged as a member. A route that is broken from its first visit joins by path when its siblings agree (`path-inferred`). |
| C5b | Cohort confirmation needs "two runs, one a crawl baseline visit", and a fresh CI runner has one run. | From Phase 2, confirmation means two high-confidence observations from **distinct page loads** (`loadId`), in any number of runs. Phase 1 stores up to 3 load-id hashes per observation so later phases can apply this rule. Nothing confirms in Phase 1. |
| C5c | `anon-served` compares primary-array items, but nothing stores item identities. | Phase 4 adds `items` to region evidence: HMAC-SHA256, under a random per-map key in `.agnt/coverage/key` (0600), of up to 5 primary-array `id` values. The ids themselves are never stored. Phase 1 stores none. |
| C6 | The join is said to read "the persona cookie (HttpOnly)". The dev-oidc persona cookie is set with `Path: /__agnt/oidc` (`internal/devoidc/handler.go:491-495`, `Prefix` `internal/devoidc/issuer.go:27`), so app requests never carry it. It is also a preference, not the app's session. | Passive observations are always `p=?`. Persona attribution waits for the crawl (Phase 2), which knows whom it signed in. Phase 1 also drops the design's "persona bridging" (proposing `p=<default>` targets), because nothing in Phase 1 would visit them. |
| C7 | `baseline.json` is placed in `.agnt/coverage/`, but projects commonly ignore `.agnt/` (this repository does, `.gitignore:50-51`), and git cannot re-include a file under an ignored directory. | The baseline is `agnt-coverage.baseline.json` in the project root (`--out` overrides). `agnt coverage baseline` runs `git check-ignore -q <path>` and warns when git would ignore the file. |
| C8 | Header evidence is said to come "from the proxy". But the proxy strips `X-Frame-Options` and CSP `frame-ancestors` from content-frame documents (`stripFrameDenyHeaders`, `internal/proxy/rewrite.go:488`). The traffic log also records headers after that step (`proxy_handler.go:803`) and redacts `Set-Cookie` (`captureHeaders`, `:874-885`). | Headers and cookies are captured on the first line of `modifyResponse` (`rewrite.go:51`), before any rewrite. |

## Decisions that differ from the design

| Decision | Why |
|---|---|
| JSON is classified in `modifyResponse` from the decoded body the proxy already buffers (≤ `maxJSONRewriteBytes` = 2 MiB, `internal/proxy/rewrite_json.go:32`), not by a new 5 MiB streaming counter. Larger bodies are class `?`, reason `too-large`. | No extra buffering or decoding: every JSON body ≤ 2 MiB is already held for origin rewriting (`finishJSONRewrite`, `rewrite_json.go:61`). The report shows the `too-large` share. |
| `X-Agnt-Req` is never set on a `304`. Request headers are not touched. | A browser merges a 304's header fields into its stored response (RFC 9111 §4.3.4). A 304 that carries no `X-Agnt-Req` leaves the stored id unchanged, and that id is the one of the response whose body is cached. This works whatever the request's `Accept` and `Sec-Fetch-Dest`, at no cost. |
| Primary pointer: the top-level array, else the **shallowest** array whose last segment is `data`, `results`, `items`, `edges` or `nodes`, else the largest (design: "the first … found within 5 levels"). | "First" depends on key order in the body, which a server may vary; "shallowest, then document order" is deterministic. |
| UI identifiers: the design's rules, kept in full (quoted text and digits removed; more than 5 distinct names on one route collapse to `dialog:*`). | Unchanged from the design; restated because Phase 1 is the first to persist them. |
| Committed baseline: in `hmac` mode, route templates and family members are HMAC'd too. | A literal segment that has not yet collapsed (`/customers/jane-smith`) must not reach a public repository. |
| Phase 1 rules are `sec-headers`, `cookie-flags`, `doc-meta` (title, `lang`, viewport), `shell-landmarks` and `nav-set`. `failed-as-empty` candidates and `mixed-content` move to Phase 2; `h1` count and nav order are dropped. | 1B keeps only the evidence that the passive path captures reliably. `failed-as-empty` needs text digests and can only be confirmed with forcing, and `mixed-content` cannot fire on an `http` dev proxy. |
| The committable baseline and `diff` are pulled forward from Phase 5. CI exit codes stay in Phase 5. | A team needs a reviewed reference to tell new findings from old ones, and to anchor the majority-shift guard (P1.3). |
| Only content-frame documents are observed (the always-wrap model, `rewrite.go:236-283`). A markerless page sends no frame and is counted (`markerless_pages`). | Only the content-frame branch has a bootstrap hook that takes config (`InjectContentRuntime`, `internal/proxy/injector.go:590`). |
| `X-Agnt-Req` is set only on responses to trusted requests in `TapFull`, not on every proxied response. | An untrusted request is never sampled, so an id would join nothing. |
| Pending joins: 256 frames or 2 MiB, 10 s (design: 1,000 frames, 30 s). | A frame is sent after its calls have settled, so samples normally arrive before it. 10 s covers a stalled callback, and the smaller bound caps memory. |
| The route `data` label is `client-data`, `server-data` or `?`; there is no `mixed`. `e=` is always `-`; `q=` uses `query-keys`. | Phase 1 does not track DOM growth, and has no passive source for flags or locale. |
| The normaliser is new (`internal/coverage`), not `replaytest.TemplatePath` (`internal/replaytest/scenario.go:262`). It emits `:id` wherever replay does, and a test pins agreement. | The daemon does not import `internal/replaytest`, and the coverage rules (emails, dates, entropy, token-following) are a superset. |
| `map.json` hard cap is 16 MiB (design: 20 MiB), with section caps summing to 14.5 MiB (C3). | The bound holds by construction rather than by refusing writes. |
| Undeclared regions are the first 4 qualifying calls **in the frame's call order** (design: JSON endpoints in first-request order, ties by byte order). | The frame gives the order the page actually issued, which is the same thing measured at the page instead of reconstructed from proxy timestamps. |
| Page titles are persisted as a hash only. The text is kept in memory (the last 500 titles, by hash) for reports. | A title can carry a customer's name. |

## Existing code this builds on

Verified on `main` at `09848735`. Everything not in this table is **new**.

| Mechanism | Where |
|---|---|
| Pro capability `whole_site` | `internal/license/gate.go:16-18`; `Manager.Check` `:214`; grace 14 days `internal/license/license.go:14`; `NewManagerForTest` `gate.go:76` |
| Daemon-side licence predicate | `DaemonConfig.Advanced func() bool` `internal/daemon/daemon.go:237`, wired `cmd/agnt/daemon.go:226-230` |
| MCP tool taking a licence manager | `RegisterFlowTool` `internal/tools/flow_tool.go:80`, gate `:103-106`; registered `cmd/agnt/serve.go:156` |
| Per-request sequence | `seq := ps.requestSeq.Add(1)` `internal/proxy/proxy_handler.go:562` (per proxy, restarts at 1) |
| Small request body captured | `reqBody`, known length < 10 KiB, `proxy_handler.go:604-646` |
| Request-context hand-off into `modifyResponse` | `withReplayCapture` `proxy_handler.go:765`, `replayCaptureFrom` `rewrite.go:242` |
| JSON body decoded and buffered | `modifyResponse` `rewrite.go:51-222`; `readAllCapped` `:420`; `injectBudget` `:377`; `finishJSONRewrite` call `:222` |
| Content-frame bootstrap config | `InjectContentRuntime(body, proxyID, frameID, cfgJS)` `injector.go:590`, called `rewrite.go:277`; `isContentFrameRequest` `injector.go:346` |
| Caller trust | `controlCallerTrusted` `internal/proxy/ws_handler.go:103`; `httpCallerTrusted` `:207`; per-connection `trusted` `:469-470`, `:517` |
| Control WebSocket dispatch | `wsMessageHandlers` `internal/proxy/ws_messages.go:225`; frame-rate cap `ws_handler.go:563`; max message 16 MiB `ws_handler.go:35` |
| Page-load id, call tracking | `LOAD_ID` `internal/proxy/scripts/api-tracker.js:197`; fetch/XHR wrappers read response headers `:372`, `:386` |
| SPA navigation hooks | `internal/proxy/scripts/frames.js:350-364`; content role `isContent` `:117` |
| Script embedding; JS unit tier | `internal/proxy/scripts/embed.go`; `internal/proxy/scripts/jstest/` (`make test-js`) |
| Daemon per-proxy wiring | `wireProxyLogger` `internal/daemon/hub_helpers.go:409` |
| IPC router | `newCommandRouter("MOCKS")` `internal/daemon/hub_mocks.go:19`; verbs `internal/protocol/commands.go:12-38`; client `internal/daemonclient/client.go:532` |
| Approval-bound config | `config.LoadAllowedConfig` `internal/config/trust.go:96`; `AgntConfig` `internal/config/agnt.go:25` |
| Atomic file replace | `pathutil.ReplaceFile` `internal/pathutil/atomic.go:32` |
| Stable finding id | `finding.StableID` `internal/finding/finding.go:39` |
| Credential patterns | `redactString` `internal/secaudit/redact.go:28` (unexported; `secaudit` imports only `internal/platform`) |
| Activate output | email printed `cmd/agnt/license.go:233` and again by `printStatus` `:264` |

---

## P1.0 `agnt activate --quiet`

`cmd/agnt/license.go`: a `--quiet` flag on `activateCmd` (`:22`). With it, `runActivate` prints one line, `License activated: plan=<plan> state=<state> expires=<YYYY-MM-DD> capabilities=<a,b>`, and never the email, seat id or team id.

Tests (`cmd/agnt/license_activate_test.go`, existing file): `TestActivateQuiet_NoEmail` (a dev-signed key for `ci@example.test`; neither stdout nor stderr contains the address, on success or on an expired key); `TestActivateQuiet_OneLine`.

**Done when** both pass and `agnt activate --quiet - < key` works with no TTY.

---

## P1.1 Observation

### Proxy tap

New file `internal/proxy/coverage_tap.go`.

```go
type CoverageTapMode int32 // ProxyServer.coverageTap atomic.Int32
const (
    TapOff       CoverageTapMode = iota // default: one atomic load per request
    TapDocuments                        // free tier: trusted content-frame document samples only
    TapFull                             // Pro: documents, JSON census, X-Agnt-Req, bootstrap ids
)
type CoverageSink interface { // implemented by the daemon; must never block
    Sample(s *CoverageSample)
    Page(proxyID string, obs *CoverageObs)
}
func (ps *ProxyServer) SetCoverage(mode CoverageTapMode, sink CoverageSink, declared []string) // declared: primary= pointers for jsonclass.Scan
```

**`handleProxy`** (`proxy_handler.go:560`). It creates a slot only when the mode is `TapFull` and the method is GET, HEAD or POST, or the mode is `TapDocuments` and `isContentFrameRequest(r)`; never for `IsAgntRoute(path)`. Before creating one it calls `httpCallerTrusted(r)` once. Only a trusted request gets a `*coverageSlot` in its context, holding `id = fmt.Sprintf("%08x-%d", ps.covEpoch, seq)`. `covEpoch` is a random uint32 drawn when the proxy starts, so ids never repeat across restarts. Untrusted requests get no slot and produce nothing.

**`modifyResponse`** (`rewrite.go:51`), on its first line when a slot is present, before `rewriteSetCookieHeaders` (`:74`):

1. record the status, and parse each `Set-Cookie` into `SetCookie` (≤ 16 per response; the rest are counted);
2. when `isContentFrameRequest(resp.Request)`, fill `SecHeaders` from the upstream headers;
3. in `TapFull`, set `X-Agnt-Req: <id>` unless the status is `304`.

`Kind` is `document` for a content-frame request whose response `ShouldInject`, `json` when `isJSONMediaType(Content-Type)` (`rewrite_json.go:36`), else `other`.

Then, for a content-frame document (the `markerID != ""` branch), it appends `window.__agnt_doc_req="<id>";window.__agnt_cov=<1 in TapFull, 0 in TapDocuments>;` to the `cfgJS` given to `InjectContentRuntime`. The id matches `^[0-9a-f]{8}-[0-9]+$`, so it is safe inside a JS string literal. The top-level request that the shell replaces (`topLevel`, `rewrite.go:236`) is not sampled. For a JSON body in `TapFull`, it calls `jsonclass.Scan(bodyBytes, declared)` just before `finishJSONRewrite` (`:222`). Each early return before that point records why there is no census:

| Return | `Census.Reason` |
|---|---|
| known length over the cap, or `readAllCapped` truncated | `too-large` |
| `injectBudget.tryReserve` refused | `shed` |
| undecodable `Content-Encoding` | `undecodable` |
| `responseHasNoBody` | `no-body` |

**`logProxiedRequest`** (`proxy_handler.go:799`) builds the sample from the slot and calls `sink.Sample`. Nothing new is written to the traffic log. `OpName` is read from the already-captured `reqBody` (no new body read): only for a POST with a JSON content type, by decoding just `{"operationName": string}` from at most 10 KiB.

```go
type CoverageSample struct {
    ProxyID string
    ID      string            // "<epoch>-<seq>"
    At      time.Time
    Method  string
    RawPath string            // path only, no query; memory only
    Status  int
    Kind    string            // "document" | "json" | "markerless" | "other"
    OpName  string            // GraphQL operationName, ≤ 64 bytes, else ""
    Census  jsonclass.Census  // zero unless Kind == "json"
    Headers *SecHeaders       // content-frame documents only
    Cookies []SetCookie
}
type SecHeaders struct {
    CSP             string `json:"csp"`              // directive names, sorted, space-joined, ≤ 160 bytes; "" = absent
    CSPUnsafeInline bool   `json:"csp_unsafe_inline"` // script-src (or default-src) has 'unsafe-inline'
    FrameProtect    bool   `json:"frame_protect"`    // XFO DENY/SAMEORIGIN or CSP frame-ancestors
    Nosniff         bool   `json:"nosniff"`
    ReferrerPolicy  string `json:"referrer_policy"`  // lower-cased last valid token, or ""
    HSTS            string `json:"hsts"`             // "n/a" on http; else "none" | "<1y" | ">=1y"
}
type SetCookie struct {
    Name             string // memory only until sanitised
    Secure, HTTPOnly bool
    SameSite         string // "strict" | "lax" | "none" | "unset"
    Deletion         bool   // Max-Age <= 0, or Expires before the response's Date (else now)
}
```

### JSON array census

New leaf package `internal/coverage/jsonclass` (stdlib only, imported by `internal/proxy`).

```go
type Census struct {
    Top              byte    // '[' | '{' | 0 (scalar or invalid)
    Arrays           []Array // ≤ 24: 16 in document order; plus, if not among them, the largest, up to 4 whose last segment is a preferred name, and up to 3 declared pointers present in the body. The root array's pointer is "".
    GQLErrorNullData bool    // top-level "errors" non-empty and "data": null
    Reason           string  // "", too-large, shed, undecodable, no-body, invalid, too-deep
}
type Array struct {
    Pointer string // RFC 6901, through object keys only, depth ≤ 5
    Len     int
}
func Scan(body []byte, declared []string) Census // declared: the coverage block's primary= pointers, ≤ 32
```

`Scan` is one forward pass over the bytes. It does not use `encoding/json`, and it limits nesting to 64 (deeper input gives `too-deep`). Arrays inside arrays are not listed. A key segment longer than 40 bytes ends that pointer, and the array under it is skipped. Pointer bytes are appended to one scratch buffer and sliced into strings at the end, so a scan makes at most 4 allocations whatever the body size. The daemon, not the proxy, turns a census into a class (P1.2 § Regions).

### Page frame `coverage_obs`

New script `internal/proxy/scripts/coverage-obs.js`, embedded like the others in `embed.go`. It returns at once unless `window.__devtool_frames.isContent()` and `window.__agnt_cov === 1`.

`api-tracker.js` changes. Each call record gains `req` (the `X-Agnt-Req` response header, or `""`), `op` (`operationName`, when a POST body is a JSON string ≤ 10 KiB) and `cached` (`transferSize === 0 && decodedBodySize > 0` on its `PerformanceResourceTiming`). A new `window.__devtool_api.onCall(fn)` fires `{phase:"start"|"end", method, path, req, op, cached, polling}`. `polling` becomes true once the same method and path has started 3 times at intervals within ±20 % of their mean.

**Triggers.** A document load; a `pageshow` with `persisted` (a back/forward-cache restore, treated as `spa`); an SPA navigation (the frames.js hooks); and a modal opening (a `<dialog>` matching `:modal`, or a visible `[role=dialog][aria-modal=true]`, seen by the observer).

**Settle.** After a trigger, the page is settled once no counted call is in flight and no `childList` mutation under `document.body` has occurred for `max(500 ms, 2 × the longest gap between this trigger's call starts)`. After 5 s it is sent anyway with `settle: "low"`. Calls marked `polling`, `EventSource` and WebSockets are not counted. One `MutationObserver` on `document.body` (`childList`, `subtree`, `attributes` with `attributeFilter: ["open","aria-modal","hidden","aria-hidden"]`) serves both purposes. A `childList` record updates the quiet timestamp. An attribute record whose target is a `<dialog>` or `[role=dialog]` sets a "check modal" flag, because native `showModal()` only toggles `open` and makes no `childList` change. The callback does O(1) work per record. Extraction, and the `:modal` check, run once on the next animation frame.

**Frame (schema v1).** Sent with `__devtool_core.send('coverage_obs', data)`:

```json
{"v":1,"tab":"t-3f9a1c","seq":4,"load":"lq2x1-ab12cd","doc_req":"9f3a01c2-1841",
 "trigger":"spa","url":"/orders?tab=open","w":1280,
 "lang":"en","viewport":"width=device-width, initial-scale=1","title":"Orders",
 "landmarks":[{"role":"banner","label":""},{"role":"navigation","label":"Primary"},{"role":"contentinfo","label":""}],
 "nav_links":["/orders","/customers","/settings/profile"],
 "ui":"",
 "api":[{"req":"9f3a01c2-1843","m":"GET","p":"/api/orders","op":"","cached":false},
        {"req":"9f3a01c2-1790","m":"POST","p":"/graphql","op":"Orders","cached":true}],
 "settle":"high","settle_ms":740}
```

```go
// internal/proxy/coverage_tap.go
type CoverageObs struct {
    V         int            `json:"v"`         // must be 1
    Tab       string         `json:"tab"`       // ^t-[0-9a-z]{6,12}$
    Seq       int            `json:"seq"`       // per-tab, +1 per frame
    Load      string         `json:"load"`      // ≤ 32
    DocReq    string         `json:"doc_req"`   // ^[0-9a-f]{8}-[0-9]+$ or ""
    Trigger   string         `json:"trigger"`   // load | spa | modal
    URL       string         `json:"url"`       // same-origin path + query, ≤ 2,048
    W         int            `json:"w"`         // 1..10000
    Lang      string         `json:"lang"`      // ≤ 35
    Viewport  string         `json:"viewport"`  // ≤ 200
    Title     string         `json:"title"`     // ≤ 200
    Landmarks []ObsLandmark  `json:"landmarks"` // ≤ 12; label ≤ 32
    NavLinks  []string       `json:"nav_links"` // ≤ 40, each ≤ 512
    UI        string         `json:"ui"`        // ≤ 40, only for trigger "modal"
    API       []ObsCall      `json:"api"`       // ≤ 64
    Settle    string         `json:"settle"`    // high | low
    SettleMs  int            `json:"settle_ms"`
}
type ObsLandmark struct{ Role, Label string } // json "role", "label"
type ObsCall struct{ Req, M, P, Op string; Cached bool } // json "req","m","p","op","cached"
```

| Field | How the page fills it |
|---|---|
| `landmarks` | visible `header`, `nav`, `footer`, `aside` and `search` elements, and `[role=banner\|navigation\|contentinfo\|complementary\|search]`, **outside** `main`. Label: `aria-label`, else the `aria-labelledby` text |
| `nav_links` | same-origin `href` paths of the first visible navigation landmark outside `main`, in document order |
| `ui` | `data-agnt-state`, else the dialog's `id` or `data-testid`, else `dialog:` + the accessible name with quoted text and digits removed (the daemon applies the 5-names collapse) |
| `api` | calls started from 1,000 ms **before** the trigger until settle that no earlier frame of this tab reported, excluding `polling` ones; `p` is the path without the query. The look-back catches routers that fetch before `pushState` (loaders, prefetch on intent); a prefetch earlier than that is attributed to no route |

The script truncates lists so that the frame stays ≤ 16 KiB.

**Proxy handler.** `wsMessageHandlers` (`ws_messages.go:225`) gains `"coverage_obs": (*wsConnState).handleCoverageObs`, which enforces the contract on the server side and does not trust the script. It drops the frame, with a counter, in each of these cases:

- the connection is not `trusted` (`frames_untrusted`);
- the mode is not `TapFull` (`frames_off`);
- the raw frame is over 16 KiB, the JSON does not decode, or any field breaks the limits and formats in the struct comments, including a `url` that is not a path (`frames_invalid`).

A valid frame goes to `sink.Page`. Nothing is written to the traffic log.

### Join (daemon)

Owner wiring is in `internal/daemon/coverage.go`; join logic is in `internal/coverage/join.go`.

- **Sample ring.** Samples per project, keyed by `proxyID + id`, kept for 10 min and at most 8 MiB, oldest out. A sample is bounded at 8 KiB (24 pointers × ≤ 205 B, 16 cookies × ≤ 120 B, fixed fields); the ring is accounted by those bounds. Only `document` and `json` samples enter the ring; an `other` sample delivers its cookies and is discarded, so static assets cannot flush it.
- **Pending frames.** At most 256 frames or 2 MiB per project; the oldest is dropped (`frames_dropped`). A frame waits up to 10 s for the samples it names, then joins with whatever is present.
- **Order.** Frames of one `tab` are finalised in `seq` order: a frame waits until every lower `seq` of its tab is finalised or has expired. Joins are therefore independent of arrival order, including a modal inheriting from the frame before it.
- **Duplicates.** A frame repeating a `tab` and `seq` already seen is dropped. Per-tab state (last `seq`, the latest classes per `load`) is kept for 30 min after the tab's last frame, for at most 1,024 tabs, least recently used first out.
- **Route.** `Template(url)` (P1.2).
- **Document evidence** (status and `SecHeaders`) is attached only for `trigger: "load"`, only when the `doc_req` sample is in the ring, and only when its path templates to the frame's route. An SPA or modal frame, or a load whose sample is missing (`doc_unjoined`), is still recorded without header evidence, so it cannot vote in `sec-headers`. A long-lived SPA tab therefore loses nothing when its landing document leaves the ring.
- **Regions.** Each `api` entry names its own region (`m`, `Template(p)`, `op`), so a missing sample still has a region. Its class becomes `?`, reason `unjoined` when the entry has a `req` but no sample, and reason `cached` when the cached sample left the ring. An entry with no `req` (cross-origin, or set before the tap was on) is ignored. For `trigger: "modal"`, a route region that has no call in the frame takes its class from the latest joined frame with the same `tab` and `load`.
- **Cookies** are evidence of the sample that set them: the route template for a document, the endpoint template for an API call. They are never evidence of a frame.
- **Sink.** A queue into the project's owner goroutine, bounded at 4 MiB by the items' accounted sizes (a frame by its raw length, ≤ 16 KiB). When it is full, the newest item is dropped (`sink_dropped`). Proxy code never blocks on it.

### Cache (passive side of C4)

A browser memory-cache or disk-cache hit sends no request. Its response still carries the `X-Agnt-Req` of the response that stored it. A revalidation `304` carries no `X-Agnt-Req` (Decisions), so the stored id is never replaced and always names the response whose body was cached. Its census is therefore correct whatever `Vary`, the tab or the session. Test: `TestCoverageTap_No304ID` and, in real Chrome, `TestCoverageObs_RealChrome` revalidates `/api/orders` (`ETag`) and checks the cached call joins to the original 200. The same holds for a cached document's `doc_req`. If the id has left the ring, the region is `?`, reason `cached`. The report shows that share.

### P1.1 tests

| Test | File | Fixture or assertion |
|---|---|---|
| `TestScan_Vectors` | `internal/coverage/jsonclass/scan_test.go` | `testdata/census/*.json` with `.want` files: top-level array; `data.orders`; Relay `data.viewer.orders.edges`; a `facets` sibling; GraphQL `errors` with null `data`; a scalar; invalid JSON; depth 70 |
| `FuzzScan` | same | never panics; `len(Arrays) ≤ 24`; 60 s per CI run |
| `TestCoverageTap_OffNoWork` | `internal/proxy/coverage_tap_test.go` | `TapOff`: no slot, no header, no sink call; `testing.AllocsPerRun` delta 0 |
| `TestCoverageTap_UntrustedNoSample` | same | `Sec-Fetch-Site: cross-site`, and a request marked with `tunnelledKey`: no sample, no `X-Agnt-Req` |
| `TestCoverageTap_UpstreamHeadersBeforeStrip` | same | upstream sends `X-Frame-Options: DENY` and `frame-ancestors 'none'`; the sample has `FrameProtect`; the browser still receives them stripped |
| `TestCoverageTap_CookieDeletion` | same | `sid=; Max-Age=0` and a past `Expires` give `Deletion` |
| `TestCoverageTap_DocReqBootstrap` | same | content-frame HTML contains a `__agnt_doc_req` that matches the regex; the shell response does not |
| `TestCoverageTap_CompressedJSON` | same | gzip and zstd bodies are scanned after decoding |
| `TestCoverageTap_No304ID` | same | a `304` gets no `X-Agnt-Req`; request headers are passed through unchanged |
| `TestCoverageTap_DocumentsModeSlotsOnlyDocuments` | same | in `TapDocuments`, an API request gets no slot |
| `TestCoverageTap_EarlyReturnReasons` | same | one case for each row of the reasons table |
| `TestCoverageTap_IDsUniqueAcrossRestart` | same | two proxies for one target have different epochs |
| `TestWSCoverageObs_Validation` | `internal/proxy/ws_untrusted_frames_test.go` (existing file) | an untrusted frame, an oversized frame and each field-limit breach are dropped and counted; none reaches the sink |
| `TestJoin_*`: `CachedUsesRing`, `RingMissIsCached`, `ExpiryUnjoined`, `DuplicateDropped`, `OrderIndependent`, `SPANoHeaders`, `LongLivedSPA` (document sample evicted, later SPA frames still recorded), `ModalInheritsClasses`, `ModalBeforeLoadJoins` (a modal arriving before its load frame waits for it), `PerTabTTL`, `LowSettleNoLoadIDs`, `NoReqIgnored` | `internal/coverage/join_test.go` | synthetic samples and frames, delivered in shuffled orders, give identical joined observations |
| `coverage-obs.test.js` | `internal/proxy/scripts/jstest/` | jsdom: landmarks outside `main` only; nav taken from the first nav; settle waits for in-flight calls and ignores a polling endpoint; the 5 s cap gives `low`; a 500-link page stays ≤ 16 KiB; nothing is sent unless `__agnt_cov === 1`; a native `dialog.showModal()` (attribute change only) produces a `modal` frame; a loader fetch started 600 ms before `pushState` is in the new frame's `api`, and not repeated in the next |
| `TestCoverageObs_RealChrome` | `internal/proxy/coverage_obs_chromee2e_test.go` (`chromee2e` tag) | fixture app in real Chrome: load `/orders`, SPA to `/customers`, open the export dialog, then 50 more SPA navigations. Expect 53 joined frames, `settle: high`, zero `frames_unjoined`/`frames_invalid`. Records extraction time |

**Fixture app** `testdata/webapps/coverage/` (new; a Go `httptest` handler plus static files). 14 pages in an app shell (banner, primary nav, contentinfo), `/admin/*` in a second shell, `/login` and `/404` with no shell. Endpoints: `GET /api/orders?state=items|empty|error`, `POST /graphql` (`operationName: Orders`), and a polling `/api/notifications`, all cacheable with `ETag`. A switch plants each rule's defect (P1.3).

### P1.1 performance budgets

Measured with `make bench PKG=… BENCH=… COUNT=10` and compared with `benchstat`, on the CI runner class (`.github/workflows/test-linux.yml`).

| Budget | Measured by | Limit |
|---|---|---|
| Census throughput | `BenchmarkScan/64KiB`, `/2MiB` | ≥ 150 MiB/s; ≤ 4 allocs/op |
| Proxy, tap off | `BenchmarkProxy_JSON64KiB/tap=off` against the parent commit | within ±2 % ns/op, +0 allocs |
| Proxy, tap full | `BenchmarkProxy_JSON64KiB/tap=full` against `tap=off` | ≤ +0.5 ms/op, ≤ +8 allocs/op |
| Trust check | `BenchmarkHTTPCallerTrusted_Local` | ≤ 2 µs/op |
| Join | `BenchmarkJoin_Frame` (1 document + 8 API samples) | ≤ 50 µs/op |
| Page extraction | `TestCoverageObs_RealChrome`, settle to send, 5,000-node page | ≤ 8 ms |

**Done when** every P1.1 test passes under `go test -race -p 1`, `make test-js` and `make test-chrome-e2e` pass, and the benchmarks meet the table.

---

## P1.2 Store

New package `internal/coverage`, on the daemon side: `keys.go`, `normalize.go`, `sanitize.go`, `model.go`, `store.go`, `join.go`, `families.go`, `free.go`. One owner goroutine per project path holds the map. MCP and CLI reads are requests sent into that goroutine, so the map is never shared between goroutines.

### Keys (v1)

```
TargetKey      v1|<route>|p=<persona>|w=<s|m|l>|d=<natural | region:treatment | @seed:name>|u=<ui|->|q=<k=v,...|->|e=-
ObservationKey <TargetKey>|o=<region>=<class>,...|c=1
```

**Encoding.** Structural characters (`|`, `,`, `=` between a pair, `:` between region and treatment, the `@seed:` prefix) are written raw. **Atoms** are the route, a region, a treatment, a seed name, a UI identifier, a query key and a query value. Inside an atom, `%`, `|`, `,`, `=` and `:` are percent-encoded. Lists are sorted by encoded bytes. Length limits, measured on the **encoded** atom: route ≤ 200 bytes, region ≤ 160, UI ≤ 40, each query key or value ≤ 32, at most 4 query pairs in one key (further allow-listed keys present are dropped, in byte order). An over-long atom is replaced by `h:<8 hex>`. A TargetKey is therefore ≤ 600 bytes. Atoms are sanitised before a key is assembled; an assembled key is never sanitised again.

Phase 1 always writes `p=?`, `d=natural` and `e=-`. `w` is `s` below 600 px, `m` from 600 to 1023, `l` from 1024. The test `TestKeys_Vectors` reads `internal/coverage/testdata/keys_v1.json` and asserts `Parse(Encode(k)) == k` for each vector:

| Case | Key |
|---|---|
| `/orders`, w 1280 | `v1\|/orders\|p=?\|w=l\|d=natural\|u=-\|q=-\|e=-` |
| `/orders/:id`, w 390, UI `dialog:export` | `v1\|/orders/%3Aid\|p=?\|w=s\|d=natural\|u=dialog%3Aexport\|q=-\|e=-` |
| `/a,b`, query `tab=open` | `v1\|/a%2Cb\|p=?\|w=l\|d=natural\|u=-\|q=tab=open\|e=-` |
| query value containing `=` | `…\|q=next=a%3Db\|…` |
| seed (parse only) | `…\|d=@seed:empty-orders\|…` |
| forced, templated region (parse only) | `…\|d=GET /api/orders/%3Aid:empty\|…` |
| observation | `<TargetKey>\|o=GET /api/orders=some,POST /graphql#Orders=empty\|c=1` |

### Normalisation

`coverage.Template(rawPath string, pos *Positions) string` is the one function used by the map, the free list, regions and the baseline. A segment becomes `:id` when it:

- is numeric, a UUID, hex of 8 or more characters, or a date (`2026-12-16`, `20261216`);
- contains `@`;
- is 12 or more characters with a Shannon entropy of at least 3.5 bits per character, computed over the segment's own character frequencies (`H = −Σ pᵢ log₂ pᵢ`);
- mixes letters with 2 or more digits (replay's `isOpaqueID`, `scenario.go:237`);
- is a JWT;
- or follows a token word (`reset invite verify share token magic confirm unsubscribe`).

**Position collapse.** `Positions` (persisted, see Model) counts distinct literal values at each `(prefix, index)`, keeping at most 21 value hashes per position. Once a position has more than 20 distinct values, every value at it collapses to `:id` **except** values that appear in an observed nav set or match a `group` pattern, which stay literal routes. So one `/customers/new` nav link keeps `/customers/new` and still collapses `/customers/<name>`. (The design's "reached from links inside `main`" is not captured passively; this is the Phase 1 substitute.) On collapse, the owner runs a **merge**:

1. Re-template every affected route.
2. Merge routes that now share a template: visits and visit days are summed, and examples, regions and family are taken from the route with the most visits. Region ids of the other routes are remapped by region key; classes of regions the survivor lacks are dropped.
3. Re-key their targets. Observations whose derived keys become equal are merged by summing visits and keeping the newer evidence.
4. Mark the findings of the old subjects `merged`.
5. Append `Merge{From, To, At}`, which `diff` reports as `template_merged`.

Query values are dropped unless their key is in `query-keys`. Fragments are always dropped.

Tests:

- `TestTemplate_Vectors`: emails, reset tokens, `post-2024-roundup` against `a1b2c3d4e5`, dates; six `/settings/*` pages stay apart; 25 `/blog/<slug>` pages that are not in any nav collapse.
- `TestTemplate_AgreesWithReplay`: on a shared vector set, the output equals `replaytest.TemplatePath` wherever replay templates a segment.
- `TestMerge_RekeysTargetsAndFindings`.
- `TestRegions_RepickKeepsClassIdentity`: a provisional region set is re-picked; stored classes still refer to their original endpoints.
- `TestKeys_QueryPairCap`: six allow-listed keys present give four pairs and a key ≤ 600 bytes.
- `TestUI_CollapseAfterFiveNames`: a sixth distinct dialog name on one route gives `dialog:*`.

### Regions, classes, data label

**Region key.** `<METHOD> <Template(path)>`, without the query, so `GET /api/orders?state=empty` and `?state=items` are one region. A GraphQL POST is keyed `POST /graphql#<op>`; an unnamed GraphQL call is not a region. A region qualifies when it is a GET whose sample is `Kind=json`, or a POST with an `op`.

**Fixing a route's regions.** Declared `region` entries come first. The rest are fixed from the route's first `load` or `spa` frame that has `settle: high` and joins all of its calls: up to 4 qualifying calls, in the frame's call order. Until then, the regions are provisional and are re-picked from each such frame. Once fixed, they are kept until `agnt coverage reclassify`. Each region gets an `id`, unique within its route and never reused. Observations store classes by region id, so a re-pick or a merge never makes an old class point at a different endpoint: classes of regions that left the route are dropped, and observations whose derived keys then coincide are merged.

**Primary pointer.** The declared `primary=` pointer if there is one. Otherwise it is chosen from the first census with a non-empty array, in this order:

1. the top-level array;
2. the shallowest array whose last pointer segment is one of `data`, `results`, `items`, `edges` or `nodes`;
3. the largest array.

The pointer is kept thereafter, so a later empty answer is read at the same place.

**Class.** In this order:

| Condition | Class |
|---|---|
| status ≥ 500, or `GQLErrorNullData` | `error` |
| 401 or 403 | `denied` |
| any other 4xx, a census `Reason`, or the pointer absent | `?` |
| primary array length 0 | `empty` |
| length 1 | `one` |
| length 2 to 49 | `some` |
| length 50 or more | `many` |

**Data label.** `client-data` once the route has a region. `server-data` after 3 high-settle loads with no region. `?` before either.

### Model (`map.json`, schema v1)

All fields use snake_case JSON tags. Observation keys are not stored; they are derived from the target key and `classes`.

```go
type Map struct {
    Version    int                              `json:"version"`    // 1
    Classifier int                              `json:"classifier"` // 1
    Updated    time.Time                        `json:"updated"`
    Routes     map[string]*Route                `json:"routes"`     // by template
    Targets    map[string]*Target               `json:"targets"`    // by TargetKey
    Families   map[string]*Family               `json:"families"`   // P1.3
    Cookies    map[string]map[string]*CookieObs `json:"cookies"`    // sanitised name -> setter template
    Interned   map[string][]string              `json:"interned"`   // "l:<16 hex>" landmark sets, "n:<16 hex>" nav sets
    Positions  map[string][]string              `json:"positions"`  // "<prefix>#<index>" -> ≤ 21 value hashes (8 hex)
    Merges     []Merge                          `json:"merges,omitempty"` // ≤ 100, oldest dropped
    Findings   map[string]*Finding              `json:"findings"`   // P1.3
    Gaps       []Gap                            `json:"gaps,omitempty"`   // ≤ 50
    Counters   map[string]int64                 `json:"counters"`
}
type Route struct {
    Template  string         `json:"template"`
    Examples  []string       `json:"examples,omitempty"`   // ≤ 3; only paths in which no segment tripped the @, entropy or token rules
    Family    string         `json:"family,omitempty"`
    Member    string         `json:"member"`               // pending | shell | path | group | path-inferred | unclassified
    Data      string         `json:"data"`                 // client-data | server-data | ?
    Regions   []Region       `json:"regions,omitempty"`    // ≤ 4
    Fixed     bool           `json:"regions_fixed"`
    VisitDays map[string]int `json:"visit_days"`           // "YYYYMMDD" -> visits; last 30 days only
    Loads     int            `json:"high_loads"`           // high-settle load frames (data label)
    FirstSeen time.Time      `json:"first_seen"`
    LastSeen  time.Time      `json:"last_seen"`
}
type Region struct {
    ID      int    `json:"id"`  // unique within the route, never reused
    Key     string `json:"key"`
    Primary string `json:"primary,omitempty"`
}
type Target struct {
    Status       string         `json:"status"`     // Phase 1: "known-not-audited"
    Reason       string         `json:"reason"`     // Phase 1: "user-session"
    Importance   int            `json:"importance"`
    Observations []*Observation `json:"observations"` // ≤ 6, most recent first
}
type Observation struct {
    Classes   map[string]string `json:"classes"` // region id -> class; empty when the route has no region
    FirstSeen time.Time `json:"first_seen"`
    LastSeen  time.Time `json:"last_seen"`
    Visits    int       `json:"visits"`
    LoadIDs   []string  `json:"load_ids"` // ≤ 3 distinct 8-hex SHA-256 prefixes of loadId, from high-settle frames only (C5b)
    Unknown   string    `json:"unknown,omitempty"` // reason for the first "?" class: unjoined | cached | too-large | shed | …
    Evidence  *Evidence `json:"evidence,omitempty"` // latest high-settle visit; nil once evicted. If that visit has no headers, Headers and Status carry over from the previous evidence, so an SPA visit never erases a load's header evidence
}
type Evidence struct {
    At        time.Time   `json:"at"`
    Status    int         `json:"status,omitempty"`  // document status; 0 when not a joined load
    Lang      string      `json:"lang"`              // primary subtag or ""
    Viewport  string      `json:"viewport"`          // device-width | other | none
    TitleHash string      `json:"title_hash"`        // 16 hex; the text stays in memory
    Landmarks string      `json:"landmarks"`         // Interned key
    Nav       string      `json:"nav,omitempty"`     // Interned key (templated links)
    Headers   *SecHeaders `json:"headers,omitempty"` // only from a joined load (P1.1 § Join)
}
type CookieObs struct {
    Secure   bool      `json:"secure"`
    HTTPOnly bool      `json:"http_only"`
    SameSite string    `json:"same_site"`
    LastSeen time.Time `json:"last_seen"`
}
type Merge struct {
    From []string  `json:"from"`
    To   string    `json:"to"`
    At   time.Time `json:"at"`
}
type Gap struct {
    From   time.Time `json:"from"`
    To     time.Time `json:"to"`
    Reason string    `json:"reason"` // licence | disabled
}
```

Low-settle frames add visits and classes, but never load ids or evidence.

Example, after browsing the fixture's `/orders` (abridged):

```json
{"version":1,"classifier":1,
 "routes":{"/orders":{"template":"/orders","family":"shell:5c1e09aa41b2d7f0","member":"shell","data":"client-data",
   "regions":[{"id":1,"key":"GET /api/orders","primary":"/data/orders"}],"regions_fixed":true,
   "visit_days":{"20261216":9},"high_loads":3}},
 "targets":{"v1|/orders|p=?|w=l|d=natural|u=-|q=-|e=-":{"status":"known-not-audited","reason":"user-session","importance":30,
   "observations":[
     {"classes":{"1":"some"},"visits":7,"load_ids":["1f0c9a2b","77ad0e13","c4e1b980"],
      "evidence":{"status":200,"lang":"en","viewport":"device-width","title_hash":"9b1f04c2aa310e77",
        "landmarks":"l:41aa0c2e9d1f7b63","nav":"n:7c02e5d1aa9c3b40",
        "headers":{"csp":"default-src script-src","frame_protect":true,"nosniff":true,
                   "referrer_policy":"strict-origin-when-cross-origin","hsts":"n/a"}}},
     {"classes":{"1":"empty"},"visits":1,"load_ids":["0b9e2f11"]},
     {"classes":{"1":"error"},"visits":1,"load_ids":["e2c5d0a7"]}]}},
 "interned":{"l:41aa0c2e9d1f7b63":["banner:","contentinfo:","navigation:primary"],
             "n:7c02e5d1aa9c3b40":["/customers","/orders","/settings/profile"]}}
```

### Sanitiser

`coverage.Sanitize(class FieldClass, s string) string` runs on every string before it enters the map, the baseline, a report or MCP output. In order, it:

1. percent-decodes once;
2. applies credential redaction (new exported `secaudit.RedactCredentials`, a wrapper over `redactString`);
3. replaces emails with `:email`;
4. applies the path rules to any path-like token;
5. replaces digit runs of 4 or more with `#`;
6. applies the class length limit; an overflowing value becomes `h:<8 hex>`.

Which steps run depends on the class (✓ = runs). Step 4 is not run on templates because `Template` already applied the path rules, and step 5 is not run where digits are part of a valid identifier.

| Class | 1 decode | 2 credentials | 3 email | 4 path rules | 5 digits | 6 limit |
|---|---|---|---|---|---|---|
| `FieldTemplate`, `FieldRegion` | — | ✓ | ✓ | — | — | ✓ |
| `FieldExample` | ✓ | ✓ | ✓ | ✓ | — | ✓ |
| `FieldOpName` | — | — | — | — | — | ✓ (charset rule) |
| `FieldPointer` | — | ✓ | ✓ | ✓ per segment, never on `~0`/`~1` escapes | — | ✓ |
| `FieldQueryValue`, `FieldCookieName`, `FieldCSP` | — | ✓ | ✓ | — | — | ✓ |
| `FieldLandmark`, `FieldUI`, `FieldReason`, `FieldMessage` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |

```go
type FieldClass int
const (
    FieldTemplate    FieldClass = iota // ≤ 200 (route templates, nav-set entries)
    FieldExample                       // ≤ 200; dropped entirely if any segment tripped @/entropy/token
    FieldRegion                        // ≤ 160; method + template [+ "#" + op]
    FieldOpName                        // ≤ 64; GraphQL names: [A-Za-z0-9_] only, else h:<8 hex>
    FieldPointer                       // ≤ 200; primary pointer, each segment ≤ 40 and through the path rules
    FieldQueryValue                    // ≤ 32; allow-listed query keys and values
    FieldLandmark                      // ≤ 32
    FieldUI                            // ≤ 40
    FieldCookieName                    // ≤ 64; a name tripping the entropy rule becomes h:<8 hex>
    FieldCSP                           // ≤ 160; directive names only
    FieldReason                        // ≤ 120 (accept reasons)
    FieldMessage                       // ≤ 200 (finding messages)
)
```

Never persisted: response bodies, cookie values, request bodies, form values, titles, raw paths, census pointers other than the chosen primary, and `X-Agnt-Req` ids.

Tests:

- `TestSanitize_Classes`: a table for each class.
- `TestMap_NoSecretsRoundTrip`: frames whose titles, labels, URLs and nav links contain an email, a JWT, a bearer token, a reset token and a customer name in the title. A substring search of the written `map.json` and baseline finds none of them.

### Sizing (C3)

The owner keeps a byte count per section: the serialised size of each record, added on insert and subtracted on removal. When a section reaches its cap, the overflow rule applies before the write. The sum of the caps is the bound.

| Section | Cap | Record bound | Overflow |
|---|---|---|---|
| Routes | 500 routes, 1.5 MiB | ≤ 3 KiB (template 200, 3 examples, 4 regions × 230, 30 visit days) | new routes counted (`routes_over_cap`), not stored |
| Targets with observation summaries | 2,000 targets (≤ 12 per route), 4 MiB | key ≤ 600 B + 6 summaries × ≤ 230 B (4 classes by id, 2 timestamps, 3 load ids, reason) + 60 B | new targets counted, not stored |
| Evidence | 4.5 MiB | ≤ 640 B (`TestEvidence_MaxSize`) | evict the oldest evidence of the lowest-importance target; the summary is kept (`evidence_evicted`) |
| Interned sets | 1.5 MiB, sets ≤ 40 items | ≤ 8.5 KiB | unreferenced sets dropped each flush; when still full, new sets are not interned and that evidence is not kept (`interned_full`) |
| Families | 0.5 MiB | — | `group:` families kept; automatic families over cap counted, members `unclassified` |
| Findings | 2 MiB (≈ 1,700) | ≤ 1.2 KiB (subject ≤ 600 B) | the oldest `resolved` first, then the oldest open; counted |
| Cookies, positions, merges, gaps, counters | 0.5 MiB together | — | oldest first; counted |
| **Sum** | **14.5 MiB** | | |
| `map.json` | 16 MiB hard | | the margin covers map punctuation. A serialised map over 16 MiB is not written; `map_write_refused` is counted and shown by `coverage status` with the size |

`TestMap_WorstCaseUnderCap` fills every section with maximal records (longest atoms, 4 regions, maximal sets) and asserts that the serialised file is ≤ 16 MiB. `TestMap_EvidenceEviction` and `TestMap_WriteRefusedSurfaces` cover the overflow rows.

### Importance (Phase 1 terms)

`importance = 20·incident + 10·ui_observed + route_traffic`. `route_traffic` is the design's formula over the sum of `VisitDays`. The crawl-only terms (`baseline`, `declared`, `recorded`, `trio`, and C2's `persona_baseline`) are 0 in Phase 1. Importance is used only for eviction order.

### Writing

The map is written to `.agnt/coverage/map.json` (mode 0600; directory 0700) with `pathutil.ReplaceFile`, at most once every 5 s when it has changed, and on daemon shutdown. On the first write, the owner also creates `.agnt/coverage/.gitignore` containing `*`. A map with an unknown `version` is renamed `map.v<N>.json.bak` and a new map is started; `coverage status` then reports `map_reset`.

### Free live list

`internal/coverage/free.go` keeps an in-memory set per project: `Template(path)` for each trusted 2xx content-frame document sample, in either tap mode, up to 500. It is cleared when the daemon exits and never opens `map.json`. Because it sees only documents, it lists routes reached by a page load, not routes reached only by SPA navigation; that is part of the Pro difference.

Tests:

- `TestFreeList_MatchesMapLoadRoutes`: one recorded session fed to both. The free list equals the set of map routes that have at least one `load` observation.
- `TestFreeList_MapUnreadable`: with the map file at mode 000, the free list still answers.

### Licence states

`DaemonConfig.WholeSite func() (warning string, err error)` returns `licMgr.Check(license.CapWholeSite)` and is wired in `cmd/agnt/daemon.go` next to `Advanced` (`:226-230`). `wireProxyLogger` (`hub_helpers.go:409`) calls `d.wireCoverage(server)`, which sets the tap mode. The owner calls `WholeSite()` every 5 s; that costs one `stat` (`gate.go:143`). A non-`GateError` error (the licence file cannot be read) **fails closed**: it is treated as "none", and `status` carries the error text as `licence_error`.

| Licence | Tap | Map | MCP and CLI |
|---|---|---|---|
| none, or a plan without `whole_site` | `TapDocuments` | not opened | free actions work. Pro actions return `IsError` with the `GateError` text plus "free per-page tools: `audit`, `currentpage`" |
| valid | `TapFull` | read and written | all actions |
| grace (≤ 14 days after expiry) | `TapFull` | read and written | all actions; each result carries `warning` |
| lapses while running | `TapDocuments` within 5 s | flushed and closed; items still queued are discarded; **the file is kept untouched** | as for none |
| renewed | `TapFull` | reopened, with `Gap{From, To, "licence"}` appended | `diff` marks findings whose evidence predates the gap |
| `coverage { enabled false }` with a valid licence | `TapDocuments` | not written; Pro reads still serve the existing file read-only, and `status` says `disabled` | read actions only |

Test `TestCoverageLicence_LapseAndRenew` uses `NewForTest` with a predicate that goes valid → lapsed → valid. It asserts the tap mode at each step, that the map's bytes do not change while lapsed, and that exactly one gap is recorded.

### Configuration (Phase 1 subset)

`internal/config/coverage.go` (new) adds `AgntConfig.Coverage *CoverageConfig` with the tag `kdl:"coverage"`:

```go
type CoverageConfig struct {
    Enabled   *bool                     `kdl:"enabled"`    // default true
    QueryKeys []string                  `kdl:"query-keys"` // ≤ 16
    Regions   map[string]*CoverageRegion `kdl:"region"`    // key: "<METHOD> <path template>"
    Groups    map[string][]string       `kdl:"group"`      // name -> template globs (* = one segment, ** = rest)
    Accepts   []*CoverageAccept         `kdl:"accept"`
}
type CoverageRegion struct{ Primary string `kdl:"primary"` } // RFC 6901
type CoverageAccept struct {
    Rule    string `kdl:"0"`
    Pattern string `kdl:"1"`
    Reason  string `kdl:"reason"` // required; sanitised (FieldReason)
}
```

```kdl
coverage {
    enabled true
    query-keys "tab" "view"
    region "GET /api/orders" primary="/data/orders"
    group "admin" "/admin/**"
    accept "nav-set" "/admin/legacy-*" reason="old admin, retiring Q1"
}
```

The block is read through `config.LoadAllowedConfig` (`trust.go:96`). An unapproved edit therefore has no effect, and `coverage status` shows `config: unapproved edit ignored`. Test `TestCoverageConfig_UnapprovedEditIgnored`: an `accept` added after `agnt allow` does not hide its finding until it is approved.

### IPC and MCP surface

- **Verb.** `VerbCoverage = "COVERAGE"` in `internal/protocol/commands.go`.
- **Router.** `internal/daemon/hub_coverage.go` registers `newCommandRouter("COVERAGE")` with the sub-verbs `STATUS ROUTES ROUTE TARGETS TARGET FAMILIES FINDINGS DIFF REPORT BASELINE-DATA RECLASSIFY`. The payload is JSON, `{"project_path":"…", …action fields…}`. `REPORT` returns `{"routes":n,"families":[families item],"insufficient":[{"family","property","group_snippet"}],"unknown_regions":{"total":n,"by_reason":{"unjoined":n,"cached":n,"too-large":n,"shed":n,"undecodable":n,"no-body":n,"invalid":n}},"data_labels":{"client-data":n,"server-data":n,"?":n},"findings":[Finding],"counters":{…as status…}}`; the CLI renders it as text. `BASELINE-DATA` returns the plain baseline content; the CLI applies the HMAC and writes the file (P1.3 § Baseline).
- **Client.** `Coverage(verb string, payload any) (json.RawMessage, error)` in `internal/daemonclient`.

MCP tool `coverage` lives in `internal/tools/coverage_tool.go`, registered by `RegisterCoverageTool(server, lic, dt)` in `cmd/agnt/serve.go`. Phase 1 exposes **read actions only**; `BASELINE` and `RECLASSIFY` are CLI-only. Errors are `CallToolResult{IsError: true}`.

List outputs are paged as `{"items":[…],"next_cursor":"…"}`, 100 items a page, ordered by key bytes. The cursor is the last key returned. Strings that come from the page (titles, landmark labels, UI identifiers) are wrapped as `{"page_text":"…"}`, so an AI assistant reading them can tell app-authored text from agnt's own words.

| Action | Tier | Output |
|---|---|---|
| `status` | free | `{"tier":"free\|pro\|grace","warning":"","tap":"documents\|full","enabled":true,"config":"ok\|unapproved edit ignored","map":{"bytes":0,"sections":{"routes":0,"targets":0,"evidence":0,"interned":0,"families":0,"findings":0,"other":0},"last_write":""},"counters":{"frames_untrusted":0,"frames_off":0,"frames_invalid":0,"frames_dropped":0,"frames_unjoined":0,"doc_unjoined":0,"sink_dropped":0,"markerless_pages":0,"cookies_over_cap":0,"routes_over_cap":0,"targets_over_cap":0,"evidence_evicted":0,"interned_full":0,"families_over_cap":0,"findings_dropped":0,"map_write_refused":0,"map_reset":0}},"baseline":{"path":"","loaded":"","hmac_key":"available|unavailable"}}` |
| `routes` | free (live) or Pro (map) | `{"source":"live\|map","items":[{"template":"/orders","visits_30d":9,"family":"shell:5c1e…","member":"shell","data":"client-data"}],"next_cursor":""}` |
| `route` (`template`) | Pro | the `Route`, plus its targets with observation summaries |
| `targets` (`status`, `family`, `reason`) | Pro | `items` of `{"key","status","reason","importance","observations":n}` |
| `target` (`key`) | Pro | the `Target` with observation keys derived, evidence and interned sets expanded |
| `families` (`member` filter) | Pro | `items` of `{"key","members":n,"member_kinds":{"shell":n,"path-inferred":n},"majority":{"<property>":"<rendered>"},"insufficient":[],"shifts":{"<property>":{"from","to","since"}}}` |
| `findings` (`rule`, `status`, `family`, `subject` filters) | Pro | `items` of `Finding` (P1.3) |
| `diff` | Pro | P1.3 § Baseline and diff |

Counters that are not self-explanatory: `frames_unjoined` counts frames finalised with at least one `unjoined` region; `doc_unjoined` counts `load` frames whose document sample was missing; `markerless_pages` is incremented by the proxy, in `TapFull`, when a trusted HTML response takes the markerless `InjectInstrumentationAndMeta` branch (`rewrite.go:280`), passed to the sink as a `Kind: "markerless"` sample. Test `TestCoverageStatus_CountersSurface` drives every counter one step and asserts it in `status`.

### P1.2 budgets

| Budget | Measured by | Limit |
|---|---|---|
| Apply one joined frame | `BenchmarkStore_ApplyObservation` | ≤ 100 µs/op |
| Flush a worst-case map | `BenchmarkStore_Flush` | ≤ 250 ms |
| Read action, worst-case map | `BenchmarkHubCoverage_Read` | p50 ≤ 20 ms. Reads queue behind a flush or rule evaluation in the owner, so the maximum is ≤ 500 ms (asserted in `TestHubCoverage_ReadDuringFlush`) |
| Owner memory | `TestMap_WorstCaseMemory`: `HeapInuse` after `runtime.GC()`, before and after loading a worst-case map and filling the ring, the sink and the pending frames, then once more during a flush | ≤ 80 MiB in total. The parts: map in memory ≤ 32 MiB (2 × serialised), sample ring 8 MiB, sink 4 MiB, pending frames 2 MiB, flush buffer 16 MiB = 62 MiB, plus 18 MiB for Go overhead |

**Done when**, adapting the design's 1A criteria:

- (a) A scripted fixture session on `/orders` (items, empty, failed, export dialog) gives exactly two targets, `u=-` and `u=dialog:export-orders`, with the first holding three observations: `some`, `empty` and `error`.
- (b) Reordered requests, changed row text, a second tab and a reseeded database add no target.
- (c) `TestKeys_Vectors` passes.
- (d) Emails, reset tokens and id-like slugs collapse; six `/settings/*` pages do not.
- (e) Untrusted traffic adds nothing to the map or the free list.
- (f) The free-list tests pass.
- (g) `TestMap_NoSecretsRoundTrip`, `TestMap_WorstCaseUnderCap` and every other test named in P1.2 pass, and the budgets hold.

---

## P1.3 Families, rules, report

Files: `internal/coverage/families.go`, `rules.go`, `rule_*.go`, `findings.go`, `baseline.go`, `report.go`. CLI `cmd/agnt/coverage.go`: `agnt coverage report|diff|baseline|reclassify|status`.

### Families

**Evaluation.** Families and rules are evaluated as one batch in the owner, at most once a minute when the map has changed, and on demand for `findings`, `families`, `report` and `diff`. One evaluation is deterministic given the map: routes are processed in byte order, and nothing depends on arrival order within a batch.

**Shell.** A route's shell is the interned landmark set (`role:label`) of its best evidence: the most landmarks among its `w=l`, `u=-` evidence, ties going to the newest. A family's **majority shell** is the shell held by the most members, ties going to the lower interned hash. A route with no `w=l`, `u=-` evidence is `pending` and is skipped.

**Assignment.** Each evaluation runs these steps in order:

1. **Groups.** Routes matching an operator `group` glob go to `group:<name>`. A `group` change reassigns those routes.
2. **Path families.** When a first static path segment is shared by at least 6 non-group routes, and at least 80 % of them have shells within Jaccard 0.7 of their majority shell, those routes move to `path:/<segment>`. This step is the one automatic move of an assigned route: a `shell:` member is **promoted** to the path family, and a `path:` family is never demoted.
3. **Shell families.** Each remaining `pending` or `unclassified` route with at least 2 landmarks joins the existing `shell:` family whose majority shell has the highest Jaccard with it, if that is ≥ 0.5 (ties: the larger family, then lower key bytes). Otherwise it starts `shell:<16-hex hash of its shell>`.
4. **Path-inferred** (C5a). Each remaining route with exactly 1 landmark joins family F as `path-inferred` when its first static segment is shared by at least 3 assigned routes, at least 80 % of them are in F, and its landmark is in F's majority shell. A route with no landmark (`/admin/login`) never joins this way. A flat route (`/reports`) broken from its first visit has no siblings and stays `unclassified`; a `group` covers it.
5. **Unclassified.** The rest (`/login`, `/404`) are `unclassified`. They are reconsidered at every evaluation.

**Sticky** (C5a). Once a route has a family, its later observations never move it, apart from the step 2 promotion, a `group` change or `agnt coverage reclassify`. A route that loses its nav therefore stays a member and is compared. A family's key is fixed when the family is created.

**Reclassify** (`agnt coverage reclassify`, CLI only) resets every route to `pending`, unfixes non-declared regions (merges and their history stay), and runs one assignment over all routes in byte order. A map that has been reclassified therefore gets the same families as any other map holding the same evidence, whatever the arrival history. References and shifts are kept and re-matched by members (see guard).

```go
type Family struct {
    Key          string            `json:"key"`          // group:<name> | path:/<seg> | shell:<16 hex>
    Members      []string          `json:"members"`      // templates, sorted
    Majority     map[string]string `json:"majority"`     // property -> 16-hex SHA-256 prefix of the canonical JSON of the rendered value (arrays sorted, no spaces)
    Reference    map[string]string `json:"reference"`    // property -> value hash (see guard)
    Shifts       map[string]*Shift `json:"shifts,omitempty"`
    Insufficient []string          `json:"insufficient,omitempty"` // properties below the floor
}
type Shift struct {
    From  string    `json:"from"`  // reference value hash
    To    string    `json:"to"`    // current majority hash
    Since time.Time `json:"since"`
}
```

### Voting

Each member casts one vote per property, from its most recent `w=l`, `u=-` evidence, preferring a `q=-` target and otherwise the most recently seen `q` target. That evidence's target is the **voting target**, and its TargetKey is the subject of any outlier finding. If a different target becomes the voting target, the old finding resolves only on newer eligible evidence (below), so nothing is orphaned silently. A member whose evidence lacks the property does not vote. For `sec-headers`, that includes any evidence without `headers`.

| Family | Floor |
|---|---|
| automatic | 6 votes, 80 % agreement |
| `group:` | 3 votes, 80 % agreement |

Below its floor, a property goes in `Insufficient`, and the report prints a ready-to-paste `group` line for the family.

### Broken-majority guard

Two checks run before any outlier is reported.

1. **Absolute floor** (ordered properties only). If the majority value fails the rule's absolute check (no CSP, no frame protection, no `nosniff`, no `lang`, no `width=device-width`), the rule emits a single family finding, `family-lacks:<property>`, and no outliers for that property. A stronger minority, such as CSP on 1 route of 12, is named in that finding's evidence.
   The absolute floor is checked first; when it fires for `p`, no shift is evaluated for `p`.
2. **Majority shift.** `Reference[p]` is the reference value for property `p`, by this precedence:
   - **a loaded baseline wins.** The daemon loads `agnt-coverage.baseline.json` from the project root (or `--out`'s path recorded in `.agnt/coverage/baseline-path`) at owner start and whenever its modification time changes (checked every 5 s). Each baseline family is matched to the local family with the highest member Jaccard ≥ 0.5 (HMAC'd members are compared as HMACs when the key is available, otherwise matching falls back to the next rule). The matched baseline majority is the reference, and unanimity does not change it. Loading a new baseline resets every reference and clears every shift, which are then re-evaluated;
   - **otherwise**, `Reference[p]` is set the first time `p` meets its floor, and updated only while the family agrees on `p` at 100 %.

   The state machine, per family and property, evaluated in this order:

   | Reference source | A shift exists when | It clears when |
   |---|---|---|
   | baseline | the current majority ≠ `Reference[p]` (even if the family is now unanimous) | the majority equals `Reference[p]` again, or a baseline with a different value is loaded |
   | local | the current majority ≠ `Reference[p]` and at least one voting member still holds `Reference[p]` | the majority equals `Reference[p]` again, or the family becomes unanimous on the new value, which then becomes `Reference[p]` |

   While a shift exists, the owner stores `Shifts[p]` and emits one `majority-shift:<p>` finding that lists **every** member on each side; no separate outlier findings are made for `p`. Nothing is hidden: the would-be outliers are named inside the shift finding. A shared nav component that breaks on 10 of 12 pages is therefore reported once as a shift, not as "2 outliers".

3. **Freshness.** An outlier whose evidence is newer than every majority member's evidence for that property is still reported, flagged `newer_than_majority: true`, with the message "may be a change the other pages have not been revisited since". A legitimate nav change seen on the first revisited pages is then labelled as such rather than as a regression.

### Rules (all candidates in Phase 1)

| Rule | Kind | Property and order, weaker first | Eligible | Absolute check |
|---|---|---|---|---|
| `sec-headers` | cohort | CSP: `absent` < `present with 'unsafe-inline'` < `present`. `frame_protect`: false < true. `nosniff`: false < true. Referrer-Policy: `unsafe-url` < `no-referrer-when-downgrade` < `origin-when-cross-origin` = `origin` < `""` (browser default) < `strict-origin-when-cross-origin` < `same-origin` < `strict-origin` < `no-referrer`; an unknown token counts as `""`. HSTS: `none` < `<1y` < `>=1y`; a member with `n/a` (http) does not vote | evidence with `headers` | CSP present, `frame_protect`, `nosniff` |
| `cookie-flags` | invariant | per cookie name and flag: `secure` false < true; `http_only` false < true; `same_site` `none` < `unset` < `lax` < `strict`. **Deletion `Set-Cookie`s are ignored.** A setter weaker than another setter of the same name gives a finding | every setter | — |
| `doc-meta` | cohort | `lang`: absent < present (a different value is reported as "differs"). viewport: `none` < `other` < `device-width` | family | `lang` present; `device-width` |
| `doc-meta.title` | invariant, project-wide | each route is represented by the title hash of its voting evidence; an empty title is its own finding (`title:empty`), not a shared hash. Templates sharing a non-empty hash give one finding per hash. If more than 50 % of templates share one hash, a single "title does not change on navigation" finding replaces those | all routes with voting evidence | — |
| `shell-landmarks` | cohort | for each landmark token of the majority shell: absent < present. Extra landmarks are not findings | family | — |
| `nav-set` | cohort | the templated nav set. An outlier is a member whose set differs from the majority's; the evidence lists the missing and extra templates. Unordered, so only the shift guard applies | family members whose shell has a navigation landmark | — |

Every header finding says "observed on the dev server; production headers may differ".

### Finding identity (per state and subject)

`id := finding.StableID("coverage:"+rule, subject, property)`

| Finding | `subject` | `property` |
|---|---|---|
| outlier | the outlier's **TargetKey** (route and state), never the family | e.g. `header:nosniff`, `landmark:navigation:primary`, `nav`, `lang` |
| family (`family-lacks`, `majority-shift`) | `family:` + the family's lowest member template in byte order (the same on every machine with the same routes; it changes only if a lower-sorting route joins) | the property |
| cookie | `cookie:` + sanitised name + `@` + the weaker setter's template | `secure`, `http_only` or `same_site` |
| title | `title:` + title hash | `duplicate` or `static` |

```go
type Finding struct {
    ID        string    `json:"id"`
    Rule      string    `json:"rule"`
    Subject   string    `json:"subject"`
    Property  string    `json:"property"`
    Kind      string    `json:"kind"`   // outlier | family | shift | invariant
    State     string    `json:"state"`  // "candidate" in Phase 1
    Status    string    `json:"status"` // open | resolved | accepted | merged
    Family    string    `json:"family,omitempty"`
    Message   string    `json:"message"`  // FieldMessage
    Majority  string    `json:"majority"` // rendered majority value, ≤ 120 (longer lists: first items + "+N")
    Value     string    `json:"value"`    // rendered subject value, ≤ 120; nav diffs list missing/extra templates
    Members   int       `json:"members"`
    Agreeing  int       `json:"agreeing"`
    EvidenceAt time.Time `json:"evidence_at"` // the subject's evidence time
    NewerThanMajority bool `json:"newer_than_majority,omitempty"`
    FirstSeen time.Time `json:"first_seen"`
    LastSeen  time.Time `json:"last_seen"`
}
```

A finding becomes `resolved` when the rule is re-evaluated with eligible evidence newer than `EvidenceAt` and the condition is gone. A finding with no newer evidence stays `open`, even if its evidence was evicted or the route has not been visited since.

**Accepted differences.** `accept "<rule>" "<template glob>" reason="…"` in the approved `coverage` block. An accepted outlier is reported as `accepted` and does not vote. There is no MCP action that accepts or excludes, so the AI assistant cannot silence a rule without an `agnt allow`-approved edit.

### Baseline and diff

`agnt coverage baseline [--out agnt-coverage.baseline.json] [--plain]` is a Pro command:

```json
{"version":1,"mode":"hmac","rules":{"sec-headers":1,"cookie-flags":1,"doc-meta":1,"shell-landmarks":1,"nav-set":1},
 "routes":["0c7e…","5a19…","e2d0…"],
 "families":[{"members":["0c7e…","5a19…"],
              "majority":{"nav":["9d04…","1b7a…","c3e8…"],"landmarks":["banner:","contentinfo:","navigation:primary"],"header:nosniff":"true"}}],
 "accepted":[{"rule":"nav-set","pattern":"/admin/legacy-*","reason":"old admin, retiring Q1"}],
 "findings":{"count":4,"ids":["3b9f…","a01c…"]}}
```

- **Where the key lives.** The CLI fetches `BASELINE-DATA` (plain content) over IPC, reads `AGNT_COVERAGE_KEY` from **its own** environment, applies the HMAC and writes the file. The daemon never needs the key to write a baseline. `agnt coverage diff` also runs locally in the CLI (open findings fetched with `FINDINGS`). The MCP `diff` action runs in the daemon and can resolve an `hmac` baseline only if the daemon was started with `AGNT_COVERAGE_KEY`; otherwise it returns counts with `"hmac_key":"unavailable"`.
- **HMAC'd fields** (`"mode":"hmac"`): open finding ids, route templates, family members and every template inside a rendered majority (nav sets), each `hex(HMAC-SHA256(key, value))`. Landmark tokens, header values and viewport/lang values stay plain: they are page chrome, not paths. Accept patterns and reasons stay plain because they are copied from `.agnt.kdl`, which is already in the repository. A public repository then shows counts and chrome, but no route path. A shift is rendered from the local map's sets, and from the baseline's HMAC'd entries only as "N templates" when the local map never saw them.
- **Plain mode.** Without `AGNT_COVERAGE_KEY` the command refuses unless `--plain` is given. With it, the values are written as they are and the file says `"mode":"plain"`.
- **Contents.** No examples, titles or evidence. Family majorities are stored rendered: a nav set is a JSON array of templates (HMAC'd in `hmac` mode), a landmark set an array of tokens, any other property a string. Accept reasons pass through `FieldReason`.
- **Review boundary.** The baseline is not bound by `agnt allow`. Editing it can change what `diff` calls new and which reference a shift is measured against, but it cannot hide a finding: `findings` and the report list every open finding whatever the baseline says, and a shift finding names every member. Phase 5, where a baseline gates CI, must decide whether to bind it to approval (Open questions).
- **Ignored path.** The command warns when `git check-ignore` reports the path ignored (C7).

`diff` (the MCP action, or `agnt coverage diff [--baseline <file>]`) returns:

```json
{"baseline":{"mode":"hmac","path":"agnt-coverage.baseline.json"},"hmac_key":"available",
 "new":[{"finding":{…Finding…},"before_gap":false}],
 "not_seen":["<baseline id>"],"resolved":[],"unknown":[],
 "routes_added":[],"routes_removed":[],"template_merged":[{"from":[],"to":"","at":""}],"gaps":[{"from":"","to":"","reason":"licence"}]}
```

`new` lists open findings whose id is not in the baseline. `not_seen` lists baseline ids with no open finding now. That can mean fixed, not yet re-observed on this machine, evicted or merged: an HMAC baseline cannot say which. A `plain` baseline lets `diff` move `not_seen` ids into `resolved` (the local map holds the finding as resolved) or `unknown`; with an HMAC baseline the same split is made by HMAC'ing local finding ids, so it needs the key. `before_gap` is true when the finding's evidence predates a licence gap.

### Report

`agnt coverage report` fetches `REPORT` over IPC and prints text:

1. routes and families, with their sizes;
2. `Insufficient` properties, each with a `group` snippet;
3. the share of `?` regions by reason, and the data-label split;
4. findings by rule, each with subject, evidence and an `accept` line ready to paste.

`--json` prints the `findings` action's output.

### P1.3 tests

Each rule has three fixture maps in `internal/coverage/testdata/rules/<rule>/`:

- `outlier.json`: fires exactly once, with the expected id pinned;
- `consistent.json`: silent;
- `multilayout.json`: marketing, sign-in and admin shells; silent.

| Test | Asserts |
|---|---|
| `TestRules_Fixtures` | the 18 cases above (6 rules × 3) |
| `TestFamilies_LostNavStaysMember` | in a two-landmark-shell family, a route that later loses `navigation` stays a member and `shell-landmarks` fires on it (C5a) |
| `TestFamilies_PathInferredNewcomer` | a route broken from its first visit joins by path and fires |
| `TestFamilies_PromotionToPath` | routes first in `shell:` families move to `path:/admin` when the sixth arrives; the result is the same for every arrival order |
| `TestFamilies_Deterministic` | 20 random arrival orders of one session give identical families and findings |
| `TestGuard_MajorityLacksCSP` | 11 of 12 routes lack CSP: one `family-lacks:csp` finding and no outliers |
| `TestGuard_MajorityShift` and `_ShiftPersistsAcrossEvaluations` | local reference: nav set A on 12 routes, then 10 have B. One `majority-shift:nav` finding, no outliers, over 5 further evaluations; when all 12 have B the shift clears and B becomes the reference |
| `TestGuard_FreshOutlierFlagged` | the first 2 revisited pages gain a nav link: two outliers with `newer_than_majority: true` |
| `TestCookieFlags_DeletionIgnored` | a logout response that clears `sid` without flags gives no finding |
| `TestFindingID_PerSubject` | two outliers in one family get distinct ids, unchanged after a third route joins |
| `TestFindings_EvictedStaysOpen` | evicting a finding's evidence does not resolve it |
| `TestFamilies_ReclassifyDeterministic` | two maps with the same evidence but different arrival histories give identical families after `reclassify` |
| `TestGuard_BaselineWinsOverUnanimity` | with a baseline loaded, a family that becomes unanimous on a new value keeps its shift until a new baseline is loaded |
| `TestGuard_FloorBeforeShift` | when the majority lacks CSP, only `family-lacks:csp` is emitted, never a CSP shift |
| `TestGuard_ShiftListsAllMembers` | the shift finding names every member on both sides |
| `TestBaseline_HMACRoutesAndMembers`, `_ReloadOnChange`, `_RenderedMajority` | routes and members are HMAC'd; a changed file is reloaded within 5 s; a shift is named from the baseline's rendered sets on a machine that never saw them |
| `TestBaseline_HMACRoundTrip`, `_PlainNeedsFlag`, `_GitIgnoredWarns`, `_NoExamplesOrTitles` | the baseline rules above |
| `TestDiff_NotSeenSplit` | a plain baseline, and an HMAC baseline with the key, split `not_seen` into `resolved` and `unknown`; an HMAC baseline without the key leaves `not_seen` whole and reports `hmac_key: unavailable` |
| `TestDiff_GapMarked` | findings with evidence from before a licence gap are marked |
| `TestCoverageE2E_FixtureApp` (`chromee2e`) | the fixture app in real Chrome with every planted defect on: each rule fires exactly on its planted route. With the defects off: zero findings |

Budget: evaluating every rule and family on a worst-case map takes ≤ 200 ms (`BenchmarkRules_WorstCase`).

**Done when:**

- (a) Every test above passes.
- (b) On the two calibration apps (to be named before P1.1 starts; see Open questions), the report publishes the data-label split, the `?` region share by reason, family sizes and the `Insufficient` rate.
- (c) **Decision gate** (design 1B): the maintainer judges at least 5 findings across the two apps actionable. If not, the crawl phases are re-planned before Phase 2.

---

## Security and privacy (Phase 1)

- **No new listener and no new outbound traffic.** Frames use the existing control WebSocket, and IPC uses the daemon socket.
- **Trust.** A request is sampled only if `httpCallerTrusted` passes; a frame counts only from a `controlCallerTrusted` connection and only after server-side validation. A tunnel visitor adds nothing. `X-Agnt-Req` goes only to trusted callers and reveals a proxy-local counter.
- **Approval.** The `coverage` block is read through `LoadAllowedConfig`, and MCP has no write action. The committed baseline is reviewed in git; editing it can change `diff`'s labels but cannot hide a finding.
- **Data at rest.** `map.json` is mode 0600 in a 0700 directory, git-ignored by its own `.gitignore`. Titles are hashes. Until a position collapses, a literal path segment (a name in `/customers/jane-smith`) can sit in the local map; it never reaches an `hmac` baseline, where every path is HMAC'd. Titles appear in `agnt coverage report` only with `--titles`; by default the report prints the hash. Everything persisted passes `Sanitize`.
- **Page-authored text.** It is length-limited, sanitised and labelled `page_text` in MCP output.

## Deferred items and where they land

| Item | Phase | Note |
|---|---|---|
| CI exit codes and `--ci` sizing | 5 | Phase 1 has no `--ci`. The sizing input for Phase 5 is the measured p90 per work class from Phase 2 |
| `dialog-focus` | 4 | Must detect modals with the `:modal` pseudo-class, which covers native `showModal()`, or with `aria-modal=true`; not by attribute alone |
| `anon-served` item comparison | 4 | C5c |
| Forced states and the cache | 2 | C4 |

## Open questions

1. **CI licence form.** To be decided with the licence service before Phase 3 starts. A runner can already pipe a key into `agnt activate --quiet -` (P1.0). Seat licences, though, need a per-device `Redeem` (`internal/license/service.go:140`) that an ephemeral runner cannot keep. The options:
   - (a) a team-level CI key: not a seat, carries `whole_site`, short expiry, rotated by the team admin;
   - (b) a seat redeemed per job, with the device released at job end (needs a service endpoint and rate limits);
   - (c) a key scoped to a repository identity.

   Phase 1 needs none of them.
2. **Baseline approval (before Phase 5).** Whether a baseline that gates CI must be bound to `agnt allow`, like `.agnt.kdl`. In Phase 1 it gates nothing (Baseline and diff, review boundary).
3. **Calibration apps.** Two open-source apps, one SPA with a JSON API and one server-rendered, to be named before P1.1 starts.
4. **Thresholds.** Jaccard 0.7 and 0.5, the 6/80 % and 3/80 % floors, and the 5 s settle cap are starting values. The measurements published under P1.3 (b) replace them.
