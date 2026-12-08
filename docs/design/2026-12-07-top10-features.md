# Top 10 new features for agnt

**Date:** 2026-12-07
**Status:** a ranking and a build order for the maintainer. Nothing here is scheduled yet.

## The idea in one paragraph

Today an incident tells the AI that something broke. The first four features make it tell the whole story:
- where in the repo it broke;
- what the developer did in the 30 seconds before;
- what the server logged;
- whether the tab was even running the AI's latest edit.

The next six give the AI app states it can reach on purpose (pinned responses, saved checkpoints, personas) and rules it can check while it works (invariants, API contracts).

All of it uses what only agnt holds at once: the developer's own tab, the dev server and its output under agnt's process manager, and a way to push findings into the AI's session. Most of it works with any AI tool: Claude Code, Codex, opencode or any MCP client. The exception is the edit ledger, which knows who made an edit only for tools that report their edits (Claude Code, through its hooks); for other tools it sees that a file changed but not who changed it. Cursor holds its editor, terminal and browser together, but only inside Cursor.

## The ten

Sizes: S is up to a week, M is one to three weeks, L is more than three weeks.

| Rank | Feature | Pitch | Size | Median | Spread | Votes |
|---|---|---|---|---|---|---|
| 1 | Edit ledger | Says whether the tab runs the AI's latest edit, and marks incidents first seen after an edit | L | 8.77 | 8.5–9.1 | 39 |
| 2 | Incident flight recorder | Every browser incident carries the 30 s that led up to it | M | 8.82 | 8.6–9.5 | 28 |
| 3 | Source-mapped incidents | Browser stack frames arrive as repo file:line | M | 8.59 | 8.1–8.8 | 33 |
| 4 | Backend trace stitching | The managed server's log lines for a failed request, beside the UI failure | M | 8.59 | 7.8–9.1 | 21 |
| 5 | Response pinning | Pin an edited real response (empty, huge, odd values) to drive UI states | M | 7.91 | 7.3–8.4 | 24 |
| 6 | Point-and-tell handoff | Click an element and say what's wrong; the AI gets its source line, styles, a crop and recent incidents in one message | S | 7.86 | 7.5–8.5 | 24 |
| 7 | State checkpoints | Save and restore named browser states ("admin, 3 items in cart") | M | 8.36 | 7.6–8.6 | 11 |
| 8 | Persona permission matrix | The same route as each dev persona, checked against an expected access table | M | 7.95 | 6.9–8.3 | 7 |
| 9 | Live invariants | A rule like "cart badge equals rows", checked continuously | M | 8.36 | 7.6–9.3 | 3 |
| 10 | API contract drift | Live requests and responses checked against the repo's OpenAPI schema | M | 7.64 | 7.0–8.6 | 12 |

The full 30-candidate table, including each attribute's median, is in the appendix.

## How this was ranked

An outside panel of four models judged 30 candidates: GPT 6.2 Astra, Gemini 4 Neon, Claude Fable 5.2 and GLM 5.3.

**What each judge saw:**
- a description of agnt;
- what already ships and what is planned;
- the competitors: Playwright MCP, Chrome DevTools MCP, browser-use, Stagewise, Cursor's browser, v0 and Figma Dev Mode MCP;
- the candidates, always in the same order; the order was not randomized.

Each judge scored every candidate 1 to 10 on four attributes:

| Attribute | Weight | What it measures |
|---|---|---|
| value | 2 | How often the problem comes up, times how much pain the feature removes |
| differentiation | 1.5 | How much it uses agnt's unique position |
| feasibility | 1 | Weeks of work, not quarters |
| fit | 1 | Loopback by default, one delivery path into the AI, no silent failures, no overlap with shipped features |

A judge's score is (2·value + 1.5·differentiation + feasibility + fit) / 5.5. Each judge also picked an ordered top 10, worth 10 points for first place down to 1 for tenth.

| Column | Meaning |
|---|---|
| Median | The middle of the four judges' scores |
| Spread | The lowest and highest judge score |
| Votes | Top-10 points summed across the four judges |
| Rank | The mean of the candidate's position by median and its position by votes; ties share the average position, and candidates with no votes share last place |

**Why two signals:**
- Median gaps under about 0.1 are within the judges' noise: the top four sit within 0.23 of each other.
- Votes record what each judge would actually build first, so they separate near-ties that the scores can't.

**Close calls the method settles:**
- The edit ledger ranks above the flight recorder: 39 votes to 28, against a median 0.05 lower.
- Checkpoints rank above invariants: equal medians, 11 votes to 3.

**Ranks 8 to 11 are effectively tied** (mean positions 8.50 to 10.25):
- persona matrix;
- invariants;
- contract drift;
- the state-matrix sweep, which is at 11.

The build order, not the rank, decides among them.

**Disclosure:** the panel proposed C26 to C30 after scoring the first 25, and four of those five reached the top 10.

As a check, the original 25 were ranked on their own, using only the first-round votes. Six of today's ten still make that top 10:
- flight recorder
- source maps
- trace stitching
- invariants
- checkpoints
- response pinning

The other four slots went to the dev mail catcher, click-to-source, the hydration inspector and the WebSocket inspector.

The panel's proposals do change the top: the edit ledger, which ranks first, is one of them. That is the one result that rests on the panel's own idea, and it is why the ledger has a "drop if" gate. The incident features at ranks 2 to 4 hold up either way.

## Build order for one maintainer

The rank weighs value and votes together; the order below follows dependencies.

| Step | Feature | Size | Rough time | Why at this step |
|---|---|---|---|---|
| 1 | #3 source maps, plus incident evidence attachments | M | 1.5 weeks | Smallest of the incident features; every later one needs the attachment field and the mapped frames |
| 2 | #6 handoff, standalone | S | 1 week | A visible win that reuses #3's maps and sketch mode's attach |
| 3 | #2 flight recorder | M | 2 weeks | The first big attachment |
| 4 | #4 trace stitching | M | 1.5 weeks | The second attachment |
| | **Stop and evaluate** | | 2 weeks of real use | Do AI fixes need fewer round trips? Read 20 incidents with and without the attachments. If the timeline is mostly noise, shrink it before going on |
| 5 | #1a ledger: edits, rebuilds, tab-applied | M | 2 weeks | It doesn't need the incident plumbing (only #1b does), so it can move earlier. It sits here because its "applied" signal is unproven; it comes after the evaluation so that risk doesn't hold up Track A |
| 6 | #1b ledger: incident attribution | S | 1 week | Small once #1a exists |
| 7 | #5 response pinning | M | 1.5 weeks | Unlocks the state-matrix sweep, if wanted |
| 8 | #10 contract drift | M | 2 weeks | Independent: it reads live proxy traffic directly |
| 9 | #7 checkpoints | M | 2 weeks | |
| 10 | #8 persona matrix | M | 1.5 weeks | |
| 11 | #9 invariants | M | 2 weeks | Most useful once checkpoints make states repeatable |

## Verified in code

Checked against commit `c0a32064` on 2026-12-07:

| Hook | Where |
|---|---|
| Incident context `Location` (file:line:col), set from the first app stack frame, unmapped | `internal/incident/envelope.go:63` (`Context`); `internal/incident/adapter_browser.go:56,71` (`FrontendErrorLocation`) |
| HTTP incidents today: status class plus the first 500 bytes of the response body | `internal/incident/adapter_http.go:39–71` |
| Incident blob store for large evidence | `internal/incident/blob_store.go` |
| Page recorders: interactions, mutations, API calls | `internal/proxy/scripts/interaction.js`, `mutation.js`, `api-tracker.js` |
| Proxy traffic log: 1000 entries, bodies capped at 10 KB | `internal/proxy/logger.go:11` (`TrafficLogger`) |
| Chaos rule types and transport | `internal/proxy/chaos.go:19–43`, `chaos_transport.go` |
| Build-output parsers (Vite, webpack, Next.js) | `internal/tools/build_error_parsers.go` |
| `verify_change` statuses: resolved, persist, unknown | `internal/tools/verify_change.go:27` |
| Claude Code hook events reaching the daemon, including `post-tool-use` | `cmd/agnt/hook.go`; `docs/hook-dispatcher.md` |
| Dev sign-in as any persona | `internal/tools/devauth_tool.go` |
| Headless chromedp sessions | `internal/tools/automation_tools.go` |
| Panel attachments; sketch attach; voice; React fiber lookup | `internal/proxy/scripts/indicator.js:3405`, `sketch.js`, `voice.js`, `style-editor.js:4395` |
| No source-map handling and no project file watcher anywhere in agnt | searched; none found |

Anything a slice names that is not in this table is marked *(to confirm)*.

## The ten, slice by slice

Each feature has the same parts:

| Part | What it covers |
|---|---|
| Slice | The first build |
| Done when | Observable tests |
| Watch | The main risk |
| Drop if | What would take it out of the order |
| Versus | The closest competitor |

### 1. Edit ledger (L, in two parts)

**1a. Slice:**
- Record AI edits from `agnt hook post-tool-use`: Claude Code's Edit and Write payloads carry the file path, so the author is known. Other tools fall back to a polling check of git-tracked files, labelled "edit observed, author unknown".
- Record rebuild completion from the managed dev server's output, using `build_error_parsers.go`.
- In the page, record the tab receiving an update. In Vite, an HMR update makes the tab re-fetch the module with a timestamp query (`/src/Cart.tsx?t=…`). That fetch proves the update was delivered, not that it ran. So it counts as "fetched", and only an error-free update plus the page reporting the new module's evaluation counts as "applied"; without that signal the answer stays "fetched", never "applied". *(the evaluation signal is to confirm in Vite before building; webpack and Next.js come later)*
- `verify_change` adds one field, `tab: applied | fetched | stale | unknown`, beside its existing `resolved | persist | unknown` status. Existing answers don't change.

**1b. Slice:**
- An incident first seen after an AI edit carries "first seen 40 s after your edit to `Cart.tsx`; tab applied: yes", labelled as correlation.

**Done when:**
- With the dev server stopped, the AI edits `Cart.tsx`; `verify_change` reports `tab: stale` ("no rebuild since your edit").
- With the server running, the AI edits `Cart.tsx`; the tab applies it; a click throws. The incident names the edit and says "tab applied: yes", labelled as correlation.

**Watch:** three facts are kept apart, because only the last proves the code changed:
1. the server rebuilt;
2. the tab was notified;
3. the tab applied the module.

**Drop if:** after two weeks most answers are "unknown". In that case ship only the rebuild facts.

**Versus:** a browser MCP sees the tab but not the build or the edit. Cursor joins them, but only inside Cursor.

### 2. Incident flight recorder (M)

**Slice:**
- One ring in the page holds the last 30 s, merged from the three page recorders plus console messages and route changes.
- It is capped at 64 KB, and form values are masked when they are recorded.
- When the browser adapter raises an incident, the ring is attached as a timeline of at most 40 lines, with the full ring in the blob store.
- A full page reload clears the ring. The timeline then starts at the reload and says so. The request log on the proxy side still shows what came before.

**Done when:**
- Click Pay, then a request fails, then a JS error: `get_incidents` and the wrapped session show the same ordered timeline, with masked values.
- A mutation storm over the cap gives "timeline covers the last 4.2 s (1,830 entries dropped)": the actual span kept, not a generic label.

**Watch:**
- Page overhead: the ring is fed by recorders that already run, so it adds no new observers.
- Text from untrusted connections keeps its `untrusted` label.

**Drop if:** in the evaluation the timeline rarely changes the AI's first fix. In that case keep only the requests and the last 5 interactions.

**Versus:** replay tests record on purpose. The flight recorder catches the lead-up to a bug nobody expected. Chrome DevTools MCP gives the console, but not what happened before it.

### 3. Source-mapped incidents (M), start here

**Slice, in order:**
1. **Evidence attachments.** Incidents gain an `Evidence` list.
   - Each item has a kind, a title, up to 4 KB of lines, an optional blob reference for anything larger, and a `truncated` note.
   - `get_incidents` renders each item under its title; the typed message includes the first 10 lines of each.
   - #2 and #4 reuse this field.
2. **Parse Chrome stack frames** from the frontend error. Firefox and Safari formats come later.
3. **Fetch the script's source map** from the dev server, through the proxy's own upstream; only the origin the proxy already fronts is contacted.
   - Vite's inline data-URL maps are decoded in place.
   - Maps are cached per script URL and ETag, so an HMR update invalidates them.
   - Decoding uses a small VLQ decoder, or a vendored library under `make vendor-check`.
4. **Delivery rule.** The incident waits up to 300 ms for mapping.
   - Maps are cached after the first fetch, so most incidents map within that wait.
   - Otherwise the incident is delivered with "mapping pending", and the same incident is updated in place once the map resolves.
   - `get_incidents` then shows the repo location. The typed message is not sent again, because there is one delivery path.

**Done when:**
- In a webpack or Next.js sample, a thrown error's incident shows `src/components/Cart.tsx:41:7` at a warm cache.
- At a cold cache it shows the bundle frame marked "mapping pending", then the repo frame on the next `get_incidents`. There is one incident throughout, not two.
- With maps disabled, the frame is marked "unmapped".

**Watch:** map fetches must never block the incident bus. Resolve frames off the bus with a bounded worker.

**Drop if:** never. It is cheap, and it improves every incident.

**Versus:** Chrome DevTools MCP can show mapped stacks when the AI asks. agnt pushes the mapped location with the incident, unasked.

### 4. Backend trace stitching (M)

**What ships today:** an HTTP incident has the status and the first 500 bytes of the response body (`adapter_http.go`).

**What stitching adds:** the server's own output for that request, such as the traceback, the SQL error or the log line. The output often explains a 500 that the response body hides, and a 4xx the response explains badly.

**Slice:**
- For a failed request, read the managed process's output buffer *(to confirm the buffer API)*.
- Join it by request id when the server logs one, or else by a ±2 s window.
- Attach up to 20 lines as evidence, labelled "matched by id" or "by time, uncertain".

**Later:** a `traceparent` header injected on proxied requests, for exact joins.

**Done when:**
- "POST /api/cart 500" gains the server's `KeyError: 'sku'` traceback and the id that matched it.
- With no id logged, the lines carry the uncertainty label.

**Watch:**
- Busy servers make time windows ambiguous: prefer id matches, and cap the lines.
- Only managed processes are read; nothing is sent anywhere.

**Drop if:** most matches are by time and wrong in the evaluation. In that case require `traceparent` before attaching anything.

**Versus:** no browser-side tool sees the server. agnt runs the process whose output it joins.

### 5. Response pinning (M)

**Slice:**
- From a traffic-log entry, pin an edited JSON body as a new chaos rule type, "fixture".
- Route matching uses the chaos rules' existing URL pattern, and the first matching rule wins.
- The full body is captured on request, because the log caps bodies at 10 KB.
- Every pin is shown as "pinned" in the overlay and in incidents.

**Later:** HAR import and export, with authorization, cookies and token fields redacted.

**Done when:** pinning `GET /api/orders` to `[]` makes the live page render its empty state, the overlay lists the pin, and clearing chaos restores the real backend.

**Watch:** pins never outlive the session silently.

**Drop if:** developers keep using their own mocking layer instead (MSW and similar).

**Versus:** Playwright's route mocking needs a script and a browser it controls. This works in the developer's own tab, starting from a real response.

### 6. Point-and-tell handoff (S)

**Slice:**
- A "Tell AI" pick in the existing panel.
- It finds the element's component from React dev metadata (the fiber lookup in `style-editor.js`).
- When the component's own location is known, it maps that location through #3. With no framework metadata it says "source unavailable", and never guesses from a DOM node.
- The note comes from sketch mode's attach and voice input. Computed styles, a crop, and the element's recent incidents are added.
- It is sent as one panel message that the developer sends.

**Done when:** picking a button in a React sample puts one message in the composer with `Button.tsx:12`, the note, a crop and the button's last incident.

**Watch:** Vue and Svelte metadata come in a second step. The feature moves into the unified inspector when that redesign lands.

**Drop if:** the inspector redesign ships first. In that case build it there directly.

**Versus:** Stagewise does the pick-to-IDE step. agnt adds the live incidents and styles from the developer's own tab.

### 7. State checkpoints (M)

**Slice:** `checkpoint save "admin-cart"` writes `.agnt/checkpoints/admin-cart.json` with:
- localStorage, sessionStorage and the route, through the page;
- IndexedDB, up to 5 MB;
- cookies with their attributes, taken from `Set-Cookie` responses the proxy saw. Cookies set before the proxy began watching are listed as missing.

`checkpoint restore` sets the cookies on the proxy's next response, then the storage, then navigates to the route.

**Done when:**
- Save, clear browser storage and cookies, restore: the same signed-in user and cart in one navigation.
- If the server has revoked the session, the restore says "browser state restored, the server rejected the session" and offers to sign in again as a dev persona.

**Watch:**
- The checkpoint path is git-ignored: agnt adds the rule, and warns if a checkpoint is tracked.
- Checkpoints expire after 7 days and are labelled as holding session credentials.
- Server-side state is not restored, and the restore says so.

**Drop if:** most restores hit rejected sessions. In that case pair checkpoints with persona sign-in by default.

**Versus:** Playwright's `storageState` saves the browser it launched. This restores the developer's own tab, including IndexedDB and HttpOnly cookies captured at the proxy.

### 8. Persona permission matrix (M)

**Slice:**
- Write the expected access table in `.agnt/permissions.kdl`, for example `route "/admin" { deny "guest" "member" }`, with endpoints the same way.
- For each persona, the matrix uses an isolated headless context through the `automation` tool, so the developer's tab is untouched, and signs in through devauth.
- It loads the route and records:
  - the HTTP status;
  - the landmarks: role-tagged headings, nav, main and buttons, up to 50, matched by role and accessible name;
  - the GET responses: status and top-level keys.
- Requests other than GET are skipped and listed as skipped.
- A cell is a **violation** only where the expected table says deny and the persona got content. Every other difference is shown as "observed", not judged.

**Done when:** with `deny "guest"` on `/api/admin/users`, a guest receiving a 200 with a list is flagged as a violation. Without the table, the same cell shows only "observed: 200, keys: users".

**Watch:** never replay mutations; use isolated contexts only.

**Drop if:** writing the expected table proves too heavy for real projects.

**Versus:** no browser MCP has dev personas to switch between. agnt ships them.

### 9. Live invariants (M)

**Slice:**
- `.agnt.kdl` `invariant "cart badge matches rows" { check "…" }`. The check returns `true`, or an object `{ok, values}` so a break can show what it read.
- It runs in the page after 500 ms without DOM or network activity, or every 5 s on pages that never settle.
- A false result raises one deduplicated incident.
- A rule that throws is reported as broken.
- A check over 20 ms is disabled, with a notice.
- A page whose CSP blocks evaluation reports "invariants unavailable on this page".

**Done when:** an edit that drops a cart-row update raises "cart badge matches rows: badge=3, rows=2" within one settle.

**Watch:** plain-words rules are turned into expressions by the AI, with the developer confirming, never at check time.

**Drop if:** false positives make developers switch rules off. In that case require a longer settle window per rule.

**Versus:** tests check what someone wrote down beforehand. Invariants watch the live session while the AI changes code.

### 10. API contract drift (M)

**Slice:**
- Load `openapi.yaml` or `openapi.json` from a path in `.agnt.kdl`.
- For each operation, validate the JSON request and response bodies passing through the proxy.
- Raise one incident per operation at the first mismatched field, for example "GET /orders: `items[0].total` is a string, the schema says number".
- Bodies over 256 KB are skipped, and each skip is stated.

**Later:** GraphQL. Zod-in-TypeScript is out of scope.

**Scope note:** the panel scored this candidate with GraphQL and Zod included. Cut down to OpenAPI only, its value depends on how many projects keep an OpenAPI file. If few do, the state-matrix sweep (rank 11, effectively tied) should take its place.

**Done when:** a backend change that returns `total` as a string raises the incident before the UI's `toFixed` throws.

**Watch:** validation cost; compile schemas once per file change.

**Drop if:** few projects keep an OpenAPI file in the repo. Check five real projects first.

**Versus:** contract tests run in CI. This catches drift in the developer's live session.

## Not in the ten

| Candidate | Median | Why |
|---|---|---|
| State-matrix sweep | 7.68 | Tied with ranks 8 to 10; follows #5 in the build order |
| Dev mail catcher | 7.77 | High scores, but only 1 vote; small, so a good filler task |
| Hydration mismatch inspector | 7.73 | The widest disagreement (6.0–8.5) |
| Click-to-source | 7.55 | Folded into #6 |
| WebSocket/SSE inspector | 7.45 | A narrower audience |
| Board-to-build conformance | 7.45 | Waits for boards to ship |
| Analytics event verifier | 6.77 | A narrow audience |
| Multi-AI coordination | 6.82 | Rarely more than one AI on a proxy |
| i18n stress mode | 6.64 | Mostly covered by text-fragility checks |
| Performance budgets | 6.68 | Overlaps the Web Vitals audits and `verify_change` |
| Production error import | 6.45 | The inbox already takes queued external failures |
| Route crawler | 6.45 | `release_qa` runs the audits already |
| Keyboard and screen-reader walk | 6.41 | Partly covered by axe; faithful announcement output is hard |
| Design token conformance | 6.36 | Extends the design audit |
| Component isolation | 6.32 | Hard across frameworks (feasibility 3.5) |
| Memory leak hunter | 6.32 | Low frequency; hard to act on |
| Form fuzzing | 6.32 | Risky against real backends |
| CSP generator | 5.95 | Extends the security-header audit |
| PR review bot | 5.68 | A CI product, outside the local loop |
| Cross-engine parity | 5.64 | A CI concern |

## Appendix: all 30 candidates

"Median pos." is the candidate's position when sorted by median. "Vote pos." is its position when sorted by votes; ties share the average position, and the 16 candidates with no votes share position 22.5. "Mean pos." is the average of the two. The last four columns are each attribute's median across the judges.

| Rank | ID | Candidate | Median | Spread | Median pos. | Votes | Vote pos. | Mean pos. | value | diff. | feas. | fit |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | C26 | Edit ledger | 8.77 | 8.5–9.1 | 2 | 39 | 1 | 1.50 | 9 | 9.5 | 6.5 | 9 |
| 2 | C3 | Incident flight recorder | 8.82 | 8.6–9.5 | 1 | 28 | 3 | 2.00 | 9 | 9 | 8 | 9 |
| 3 | C2 | Source-mapped incidents | 8.59 | 8.1–8.8 | 3.5 | 33 | 2 | 2.75 | 9 | 7 | 8.5 | 9 |
| 4 | C24 | Backend trace stitching | 8.59 | 7.8–9.1 | 3.5 | 21 | 6 | 4.75 | 9 | 9.5 | 6.5 | 8 |
| 5 | C4 | Response override and capture | 7.91 | 7.3–8.4 | 8 | 24 | 4.5 | 6.25 | 8 | 8 | 8 | 7.5 |
| 6 | C30 | Point-and-tell handoff | 7.86 | 7.5–8.5 | 9 | 24 | 4.5 | 6.75 | 9 | 6.5 | 8 | 7.5 |
| 7 | C14 | State checkpoints | 8.36 | 7.6–8.6 | 5.5 | 11 | 8.5 | 7.00 | 9 | 8 | 7 | 8.5 |
| 8 | C29 | Persona permission matrix | 7.95 | 6.9–8.3 | 7 | 7 | 10 | 8.50 | 7.5 | 8.5 | 7 | 9 |
| 9 | C15 | Live invariants | 8.36 | 7.6–9.3 | 5.5 | 3 | 12 | 8.75 | 8 | 9 | 7.5 | 9 |
| 10 | C27 | API contract drift | 7.64 | 7.0–8.6 | 13 | 12 | 7 | 10.00 | 8 | 7 | 6 | 9 |
| 11 | C28 | State-matrix sweep | 7.68 | 7.5–8.4 | 12 | 11 | 8.5 | 10.25 | 8 | 8 | 6.5 | 8.5 |
| 12 | C18 | Dev mail catcher | 7.77 | 7.4–8.2 | 10 | 1 | 14 | 12.00 | 7.5 | 7.5 | 8 | 8 |
| 13 | C19 | Hydration mismatch inspector | 7.73 | 6.0–8.5 | 11 | 2 | 13 | 12.00 | 8 | 8 | 6.5 | 8 |
| 14 | C11 | Performance budgets per change | 6.68 | 6.0–7.2 | 19 | 4 | 11 | 15.00 | 7.5 | 6.5 | 6.5 | 6 |
| 15 | C1 | Click-to-source | 7.55 | 7.1–8.3 | 14 | 0 | 22.5 | 18.25 | 9 | 5 | 8 | 8.5 |
| 16 | C5 | Realtime channel inspector | 7.45 | 6.6–7.9 | 15.5 | 0 | 22.5 | 19.00 | 7 | 8 | 7 | 8 |
| 17 | C13 | Board/design-to-build conformance | 7.45 | 6.2–7.9 | 15.5 | 0 | 22.5 | 19.00 | 7.5 | 8 | 5.5 | 8 |
| 18 | C23 | Multi-AI coordination | 6.82 | 5.5–8.1 | 17 | 0 | 22.5 | 19.75 | 4.5 | 8 | 8 | 8 |
| 19 | C16 | Analytics event verifier | 6.77 | 6.0–7.8 | 18 | 0 | 22.5 | 20.25 | 6 | 6.5 | 7.5 | 8 |
| 20 | C6 | i18n stress mode | 6.64 | 6.0–6.9 | 20 | 0 | 22.5 | 21.25 | 5.5 | 6.5 | 8 | 7 |
| 21 | C10 | Production error import | 6.45 | 5.8–6.9 | 21.5 | 0 | 22.5 | 22.00 | 7 | 6 | 6.5 | 6 |
| 22 | C20 | Route crawler | 6.45 | 5.7–7.5 | 21.5 | 0 | 22.5 | 22.00 | 7 | 5.5 | 7.5 | 6.5 |
| 23 | C7 | Keyboard and screen-reader walk | 6.41 | 6.0–7.4 | 23 | 0 | 22.5 | 22.75 | 6 | 6.5 | 6 | 7.5 |
| 24 | C22 | Design token conformance | 6.36 | 6.0–8.0 | 24 | 0 | 22.5 | 23.25 | 6 | 6 | 7 | 7 |
| 25 | C12 | Component isolation | 6.32 | 5.5–7.2 | 26 | 0 | 22.5 | 24.25 | 7 | 7 | 3.5 | 6.5 |
| 26 | C21 | Memory leak hunter | 6.32 | 5.5–6.9 | 26 | 0 | 22.5 | 24.25 | 6 | 6 | 5 | 8 |
| 27 | C25 | Form fuzzing | 6.32 | 6.0–7.9 | 26 | 0 | 22.5 | 24.25 | 6.5 | 5.5 | 7.5 | 7 |
| 28 | C17 | CSP generator | 5.95 | 5.2–6.8 | 28 | 0 | 22.5 | 25.25 | 5 | 5.5 | 7.5 | 6 |
| 29 | C8 | PR review bot | 5.68 | 4.9–6.3 | 29 | 0 | 22.5 | 25.75 | 7 | 4.5 | 5 | 5 |
| 30 | C9 | Cross-engine parity | 5.64 | 5.0–6.8 | 30 | 0 | 22.5 | 26.25 | 6 | 5 | 4.5 | 7 |
