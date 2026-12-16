# Application coverage map (Pro)

Status: proposal, 2026-12-16. Tier: Pro, gated on the existing `whole_site` capability (`internal/license/gate.go`: "whole-site / multi-page crawling and operations"), which flow recording already uses.

## Decision this implements

Audits stay free: every per-page audit, including the security baseline, runs on the page in front of you at no cost. That is the reason to install agnt, and what ZAP, Lighthouse and the browser MCPs give away.

The paid part is coverage of the **whole application**. agnt keeps a data-driven map of the app's routes and states, crawls it, runs the audits on every route, and finds **inconsistencies between pages**: places where one page differs from the pattern the rest of the app follows. No local tool does that today.

## What it is, in one paragraph

The unit of coverage is a **screen state**: a route together with an important application state on it. Examples are the orders list when it is empty, loading, failed and full; the checkout with a declined card; the settings page with its delete dialog open; the dashboard as anonymous, member and admin.

`.agnt/coverage/map.json` lists every screen state agnt knows about, how it learned of it, how to reach it again, when each audit last ran there and what it found. A headless crawl, run through the dev proxy, keeps the map current. It reaches new and stale states, runs the audits, and records findings by their stable fingerprints. A comparison pass then reports outliers against the app's own majority. Examples:
- the one page without the main nav;
- the two routes with a weaker CSP;
- error states styled three different ways;
- the list that has no empty state;
- the one dialog without a focus trap.

## Screen states

A page is rarely one screen. Most bugs, and most inconsistencies, live in the states nobody opens by hand: the empty list, the failed request, the second step of a wizard, the permission-denied view. A crawl that only visits URLs audits the happy path of each page and calls that coverage.

**What makes a state.** A state is identified by a key: the route template plus the state's dimensions.

| Dimension | Values come from |
|---|---|
| Who | the persona or role (dev-auth personas) |
| Data | what the data the page depends on looks like: empty, one item, many, failed, slow or partial. Classified from the API responses the page made (the API tracker) |
| UI | which significant UI is open: a dialog, drawer, tab, wizard step, expanded panel or validation error. Detected from a DOM signature of landmarks, dialogs and headings, not from raw markup |
| Environment | viewport, a feature flag, locale |
| URL | meaningful query or hash values (`?tab=billing`), as the operator allow-lists them |

**Finding states (data-driven).**
1. **Observed.** Every distinct state key seen in proxy traffic while the user or the AI works. These are real states, weighted by how often they occur.
2. **Recorded flows and replay scenarios.** Each step of a recorded flow ends in a state, and the steps are the recipe for reaching it again. The replay checkpoints (`internal/replaytest`) restore it without redoing the whole flow.
3. **Derived.**
   - For every region whose content comes from an API call, the data states that matter: empty, error, slow and many. These are produced on purpose with agnt's mocks, chaos rules and replay fixtures, not left to chance.
   - For every dialog or tab the crawl can open safely, that open state.
4. **Declared.** The operator names states that matter in the `coverage` block. A developer can also mark an element with `data-agnt-state="checkout:declined"`, so the crawl knows the state when it sees it.

**What makes a state important.** The crawl ranks states and spends its budget from the top:
- how often real traffic hits the state;
- whether a recorded flow passes through it;
- whether the operator declared it;
- whether an incident has happened there;
- the empty, loading and error trio for every data-driven region.

A state below the budget line is listed as `known, not audited`. The map never drops it silently.

**Reaching a state again.** Every state stores a recipe and a check that the recipe worked.
- **Recipe.** It is built only from mechanisms agnt already has:
  - the URL and the persona;
  - a replay checkpoint, or the recorded flow steps up to the state;
  - the mock, chaos or fixture rules that produce its data state;
  - the safe UI step that opens it, for example the click that opens a dialog.
- **Check.** After running the recipe, the crawl compares the state key and DOM signature with what the map expects. A mismatch is reported as `unreachable: <why>`. It is never audited as if it were the intended state.

## The map

JSON, per the content-data convention. One file per project, written atomically.

- **State.** Belongs to a route and has these fields:
  - the state key;
  - its sources and importance score;
  - the recipe and its last check result;
  - the audits for that state, with the same fields a route keeps.
- **Route.** Has these fields:
  - `template`, the normalised path. Numeric, UUID and hash-like segments become `:id`. Query keys are kept and values dropped.
  - Up to three concrete `examples`, with secret-looking query values redacted.
  - `sources`, listing where agnt learned of the route.
  - `states` seen, as persona × viewport.
  - `status`: `declared`, `reached`, `audited`, `stale`, `broken` or `excluded`.
  - Per audit kind: `last_run`, a document and bundle hash, and the finding fingerprints from that run.
  - The API endpoints the route calls, from the API tracker.
- **Edge.** Goes from one route to another, recording how: a link, a GET form, a client-side navigation seen in traffic, or a flow step.
- **Variant cap per template.** At most N concrete URLs are visited per template. `/products/1` through `/products/9000` are one route, not 9,000.

"Declared but never reached" is a finding in itself (a dead route, or a page nothing links to). So is "reached but never declared", for example a route missing from the sitemap.

## Where routes come from (data-driven, not blind spidering)

1. **Proxy traffic.** Every HTML document and client-side navigation the user or the AI already made through the proxy. This is the best signal: real routes, with real state.
2. **Flow recordings and replay scenarios** (`internal/flowhistory`, `internal/replaytest`). These are paths behind interactions. Replaying them reaches states that a link crawl can't.
3. **Links and GET forms** on pages the crawl visits.
4. **Declared routes.**
   - `sitemap.xml`.
   - Framework route manifests that project detection can read statically: the Next.js `app/` and `pages/` directories, SvelteKit `routes/`, and React Router config when it is a static file.

   These are files read, never code run. They stay `declared` until a visit reaches them.
5. **Operator config.** A `coverage` block in `.agnt.kdl` holds include and exclude patterns, personas and viewports. Like the rest of `.agnt.kdl`, it is bound to `agnt allow`.

## The crawl

- **Where it runs.** A headless session (`internal/chromedp`) pointed at the dev proxy, so the page gets the same instrumentation as the user's tab. It never drives the user's own tab.
- **What it may reach.** Only the proxy target's origin. It never navigates to a non-loopback origin and opens no new listener.
- **Safe by default.**
  - Navigation uses GET only.
  - It never submits a POST form.
  - It never clicks controls whose label or role reads as destructive (delete, remove, sign out, pay, submit, cancel subscription), unless a recorded flow did that exact step.
  - Payments go to agnt's mocks when the project has them.
- **Personas.** Each route is visited as each configured persona, through the existing dev-auth persona handoff. "This route renders for the anonymous persona but needs sign-in elsewhere" is one of the comparisons.
- **Budgets.** A run has caps on pages, depth, request rate, concurrency and wall-clock time. A run can be resumed and reports what it skipped and why. Unbounded is a defect.
- **Incremental runs.** A route's audits are stale when its document hash or the bundle hashes it loads have changed, or when they are older than a configured age. Normal runs re-audit only stale routes. `--full` re-audits everything.

## Audits per route

These reuse what exists:
- quality (`__devtool.auditAll`);
- layout diagnostics;
- responsive at the configured widths;
- accessibility;
- the security audit's passive page half;
- `api_audit` over the calls the route made;
- the loading audit.

Findings keep their stable fingerprints (`internal/finding`). For each route, the map can therefore say which findings are new, fixed or recurring.

The security audit's active probes do not run during a crawl unless the operator opts in. The consent rules are the same as for `security_audit`.

## Inconsistency findings (the differentiator)

Each rule compares routes with each other and reports outliers against the app's own majority. A finding names three things: the majority pattern with its share ("main nav present on 41 of 44 routes"), the outlier routes, and the evidence. Nothing is reported as "inconsistent" without the baseline it is measured against.

| Area | Examples |
|---|---|
| App shell | Header, nav or footer missing or structurally different; a different set or order of nav links |
| Design tokens | Colours, font families and sizes, spacing or radii used on only one or two routes (off-palette); button and input style variants counted across the app |
| Document | Duplicate `<title>`; missing `h1` or skipped heading levels on some routes; missing `lang` or viewport meta |
| Security posture | CSP, HSTS, frame or referrer headers, or cookie flags weaker on some routes; a sign-in-only route served to the anonymous persona; mixed-content assets on one route |
| Accessibility | Landmarks or form-label patterns used on most routes but not all |
| API | The same endpoint returning different error shapes or status conventions; an N+1 pattern on one route only |
| Behaviour | Console errors, 4xx or 5xx documents, or loading time far off the app's median on some routes |
| State treatment | Error states styled or worded differently across pages; a list without an empty state where the others have one; spinners on some pages and skeletons on others; a failed request shown as an empty list (a silent failure); a dialog without a focus trap or Escape-to-close where the others have them; destructive confirms worded inconsistently |
| Permissions | A control shown to a persona whose request for it is refused; a page that shows a blank screen rather than a permission message for a persona without access |

Each rule ships with two test fixtures:
- an app with a planted outlier, which the rule must report;
- a consistent app, on which the rule must report nothing.

The second fixture is the false-positive check.

## Surfaces

- **MCP tool `coverage`.** Actions:
  - `map`: a summary.
  - `crawl`: start, stop and status.
  - `routes`: a filtered list.
  - `route`: one route in detail.
  - `findings`: the cross-page findings.
  - `diff`: changes since the last run.
  - `exclude`.
- **Indicator panel.** A Coverage tab showing the route tree with status chips and findings counts. Clicking a route opens it in the user's tab.
- **CLI.** `agnt coverage crawl --ci` exits non-zero on new findings, so it can gate CI. `agnt coverage report` writes an HTML report, which can be shared on the publish plane.
- **Incidents.** A new cross-page regression is raised through the incident pipeline, the only alert path to the AI.

## Free vs Pro

| Free | Pro (`whole_site`) |
|---|---|
| Every per-page audit, including the security baseline | Maintaining the map, and the crawl |
| The routes the proxy has seen, as a read-only list | Audits on every route, with incremental re-runs |
| | Cross-page inconsistency findings |
| | `diff`, CI mode, HTML reports and the Coverage tab |

On the free tier, a Pro action gets a clear refusal that names the free per-page tool that does the nearest thing. It never returns a silent empty result.

## Security and honesty

- **Exposure.** Nothing changes: the crawl is a local headless session, and it opens no listener.
- **Approval.** Crawl configuration lives in `.agnt.kdl` under `agnt allow`. A crawl runs only against a proxy the user started.
- **Data.** The map stores templates, redacted example URLs, hashes and finding fingerprints. It stores no page content and no form values. Whether to commit `.agnt/coverage/` as a CI baseline is the project's choice. The files contain nothing secret, so either choice is safe.
- **Coverage claims.** The map never claims coverage it doesn't have. A route behind an interaction the crawl couldn't perform is listed as `declared, not reached`, with the reason.

## Phases

| Phase | Scope | Done when |
|---|---|---|
| 1 | The map from passive data: proxy traffic, links and `sitemap.xml`; route normalisation; observed state keys (persona, data state from API responses, DOM signature); the `coverage` tool's read actions; the free read-only routes list | On the showcase app, a scripted session that visits a list empty, then full, then failed, and opens one dialog produces the right routes and those four states under each route. Normalisation, variant-cap and state-key tests pass. |
| 2 | Crawl and audits per screen state: recipes with a reach check, importance ranking, derived data states through mocks, chaos and fixtures, budgets, personas and incremental staleness | A crawl of the showcase app reaches every linked route, plus the empty, error and slow state of each data region, within budget. Audits are recorded per state by fingerprint. A state whose recipe no longer reaches it is reported `unreachable` and isn't audited. A rerun after editing one page re-audits only the states that page affects. |
| 3 | The inconsistency engine: shell, tokens, document, security headers, API error shape, state treatment, permissions | Each rule reports its planted-outlier fixture and is silent on the consistent fixture. The fixtures include one list without an empty state and one failed request shown as an empty list. |
| 4 | Surfaces: the Coverage tab, CLI CI mode, published reports, incidents | `agnt coverage crawl --ci` fails a CI run on a planted regression and passes on a clean one. The panel tab shows that fixture's map. |
| 5 | Framework route manifests and flow replay, to reach deep states | Declared routes from a Next.js fixture show up as reached or as declared-not-reached with a reason. A recorded flow reaches a state that the link crawl can't. |

## Open questions

1. Is the map committed as a CI baseline by default, or local only? The proposal: local by default, with one setting to commit it.
2. Which personas run by default? The proposal: anonymous plus whichever personas `dev-auth` already declares.
3. Is the read-only "routes the proxy has seen" list free? The proposal: yes. It shows the gap ("44 routes seen, 0 audited") that Pro closes.
4. Which `data-agnt-state` marker name should be used, and how much DOM-signature detection is enough before a state counts as distinct? The proposal: landmarks, open dialogs and drawers, the active tab, and headings. Leave out text content, so live data doesn't split one state into hundreds.
