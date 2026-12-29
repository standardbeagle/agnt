# Coverage map P1.4: the design library

Status: built, 2026-12-16. A slice added to the
[coverage map Phase 1 spec](2026-12-16-app-coverage-map-phase1.md) (P1.0–P1.3).
Where this document and the Phase 1 spec differ, the differences are listed
under [Divergences](#divergences-from-the-phase-1-spec).

## What and why

A front-end developer and their AI assistant restyling or extending an app
need to know what the app is built from — its colours, type, spacing and
components — and where it has drifted. Today they hand-audit pages, or trust a
Figma library that says what the app was meant to be. The design library reads
what the app **renders**, across every page, and names each off-system value
with the page and selector that uses it.

Free/Pro line (memory: audits free, coverage map Pro): one page's audits stay
free (`auditDesign`, design mode's scheme); the library is app-wide, so it is
Pro: `component_extract` for the library, `whole_site` for its crawl.

## Shape

| Piece | Where | What |
|---|---|---|
| Route normaliser | `internal/coverage/template.go` | `coverage.Template`: P1.2 § Normalisation's segment rules. The one normaliser the library, the crawl and (later) the coverage map key routes by |
| Crawl | `internal/coverage/crawl` | A breadth-first route walker behind a `Visitor` interface. Phase 2's crawl drives the same walker with its own visitor; there is no second crawler |
| Page reading | `internal/proxy/scripts/design-lib.js` | `__devtool_designlib.extract()`: one rendered page's tokens, components (structure and style fingerprints), links and custom properties, read through `__devtool_page`, so agnt's UI is never part of it. Shared role: the crawl evaluates it in the chrome shell, where page-dom resolves the content frame |
| Library | `internal/coverage/designlib` | Validation of a page reading (untrusted input), the store, the summary (tokens, families and variants, off-system values, names, spacing grid, contrast), `DESIGN.md` export, the library page |
| Daemon | `internal/daemon/designlib.go`, `designlib_component.go`, `designlib_parallel.go` | Per-project library store (`.agnt/design-library/`) and free one-component store (`.agnt/component-states/`); the `DESIGNLIB` verb (`STATUS`, `CRAWL` — whole app or one component with `family`/`selector`/`plan`, `RECHECK`, `STOP`, `SUMMARY`, `STATES`, `RECORD`, `LIST`, `COMPARE`, `EXPORT`, `CLEAR`); concurrent headless-Chrome rendering; mounts the library and crawl pages on each project proxy |
| Proxy | `internal/proxy/design_library.go` | `/__agnt/design-library/` (library overview, `?matrix=<family>` map, `?crawl=<family>` crawl page), `POST /__agnt/design-library/crawl` (same-origin `plan`/`start`/`stop`), and `/__agnt/design-library/shot/<fp>.png` |
| MCP | `internal/tools/design_library_tool.go` | `design_library` (`crawl` — whole app or one component with `family`/`selector` and optional `plan`, `recheck`, `status`, `summary`, `states`, `record`, `list`, `compare`, `export`, `stop`, `clear`) |

## Two ways to read, one library (2026-12-28)

A separate "UI inventory" recorded the pages a person walks. It measured the same
things with its own reader, store, findings, catalogue, tool and panel card. It
was never released, and it is now part of the design library:

| Part | Kept | Why |
|---|---|---|
| Page reading, components, variants | `design-lib.js` | Structure fingerprints, tokens, custom properties and limits, with real-Chrome tests |
| Fonts as drawn | Ported from the inventory | The library knew only what the CSS asked for |
| Near-duplicates | The library's off-system checks | Role, use counts and declared properties protect against false findings |
| Store, page, export | The library's | Released, so saved data must stay readable |
| Recording a walk | Ported (`design_walk.go`, `design-lib-walk.js`) | Reaches pages behind a sign-in |
| Comparison | Ported (`compare.go`), over two libraries | The library had none |

A recording holds opaque readings in memory under counted budgets. `stop`
validates and merges them and renames one finished folder into `saved/`. The race
model is `models/races/design-walk-race.kdl`.

## Page reading

`extract()` walks the page in document order (at most 4000 styled elements)
and, for each visible element:

- **Colours by role:** `color` when the element has its own text,
  `background-color`, and the top border colour when the border is drawn.
  Computed colours become `#rrggbb` (`#rrggbbaa` when translucent); fully
  transparent ones are dropped.
- **Type:** family (first family), size, weight (`normal`/`bold` as numbers),
  and the text style `family size/line-height weight`, for elements with own
  text.
- **Spacing:** non-zero padding (four sides), margin top and bottom, row and
  column gap, in px.
- **Radius** (top-left; the shorthand where an engine leaves the longhand
  empty) and **shadow**.
- Up to two example selectors per value (`__devtool_utils.generateSelector`).

**Components.** An element is a candidate when it is a button (`button`,
`[role=button]`, a submit input, or a padded link with a visible box), an
input, a select or textarea, a semantic block (`nav`, `header`, `footer`,
`aside`, `table`, `dialog`, `form`), or any box with a background, border or
shadow that is not a page-sized wrapper (over 60% of the viewport) and is at
least 8×8. Small boxed text (≤ 32px tall, ≤ 24 characters, at most one child)
is a badge; a boxed `li` a list item; other boxes cards. Body, html and main
are never components.

- **Family** = FNV-1a of kind + structure: the element's tag and role, its
  children's tags with their children's tags (capped), and an input's type.
  Text is not part of it.
- **Variant** = family + style: background, text colour, border, radius,
  padding, font, shadow, and (for buttons, inputs and badges) height to 2px.
- **Name:** `data-component` or `data-testid` when it reads as a name, else
  the longest class that reads like a component name (not a utility prefix,
  not a hash), else the kind.

At most 80 variants a page (most used first) and 1000 same-origin links; at
most 15000 styled elements. Each reading carries the true totals
(`elements_total`, `components_total`, `links_total`), so a cut is reported
rather than hidden. No element text is read; the document title is (≤ 120
characters).

## Completeness (correctness over performance)

Where a budget is unavoidable it is loud. `Summary.Complete` is true only
when the last crawl stopped `done` and nothing was cut; otherwise
`Summary.Gaps` lists each cut, and the view (a banner), every `DESIGNLIB`
answer (`complete`, `gaps`) and the DESIGN.md export (`description` and
Overview) carry it:

| Cut | Gap |
|---|---|
| crawl page limit, time limit, stop, error | "the crawl stopped at its page limit (N pages read)" |
| routes found and not visited (page, depth or sibling budget) | "N routes found but not visited: …" (up to 10 named; `crawl.Unvisited` keeps 100) |
| pages that failed | "N pages failed to load: …" |
| element, variant, link or value budget on a page | "/pricing: read 15000 of 23410 elements", "kept the 80 most used of 112 component variants", "followed 1000 of 1312 links" |
| DOM never settled | "/x: still changing after 5 s" |
| screenshot budget | "N component variants have no screenshot" |
| store caps (200 routes, 16 MB) | "N older routes were dropped …" |

The budgets were raised where both were possible: 15000 styled elements a
page (about 150 ms) instead of 4000, 1000 links instead of 300.

**Settling.** `settleAndExtract` waits for `document.readyState` complete,
web fonts loaded, and 400 ms with no DOM mutation, or 5 s at most
(`settle: "low"`).

## Crawl

`crawl.Run` is breadth-first from the start paths with these budgets (all
clamped):

| Budget | Default | Ceiling |
|---|---|---|
| pages | 40 | 200 |
| pages per route (`Template`) | 1 | — |
| literal child routes under one parent route | 8 | — |
| link depth | 4 | — |
| whole crawl | 5 min | 30 min |

A link is never followed when it is not a same-origin path, is an agnt route,
looks state-changing (its percent-decoded path, split into words on `/ - _ .`
and camelCase, has a word such as logout, sign out, delete, remove, cancel,
add, approve, confirm, reset, pay or unsubscribe; or the anchor carries
`data-method` other than `get`, or `download`), or has a non-page file
extension. It is a heuristic and the docs say so. Query strings and fragments are dropped. Skipped links are counted
by reason and reported.

The daemon's visitor runs one headless Chrome (1280×800, `--no-sandbox` only
with `AGNT_CHROME_NO_SANDBOX=1`) and, per page: navigates to the proxy URL
(30 s), waits for the content frame's instrumentation (15 s), hides agnt's
own floating UI in the shell, runs `settleAndExtract`, refuses a reading over
512 KB, validates it, refuses a page served with a 4xx or 5xx (a failed visit,
never stored), stores it under its route (the page it ended on; the redirect
is listed in the crawl record), then screenshots new component
variants: up to 16 a page and 160 a crawl, each scrolled into view and
clipped to the viewport with 4px around it.

## Library

**Store.** `.agnt/design-library/library.json` (0600; the directory 0700 with
its own `.gitignore`): the latest reading per route, at most 200 routes
(oldest visit dropped first) and 16 MB (oldest dropped until it fits).
`shots/<fp>.png`: PNG only, 512 KB each, 400 files, 48 MB in all. A library
of another schema version is started over.

**Off-system values.** A value is off-system when a near-twin is used by at
least 3× as many elements and by at least 3. Counts are elements: one element
counts once per value whatever number of its properties use it. A value held
by one of the site's custom properties is declared and never drift.

| Kind | Near | Confidence |
|---|---|---|
| colour | CIEDE2000 ≤ 2.0, same opacity, sharing a role | `high` at ≤ 1.0, else `review` |
| spacing, radius | 1px off a value of 8px or more | `high` at a 10× usage gap, else `review` |
| font size | ≤ 0.5px off | `high` |
| spacing | off the 4px grid that ≥ 85% of spacing keeps to, used on < 5% of elements (values ≤ 2px exempt) | `review` |
| font family | the same name in another case | `high` at a 3× gap |
| component variant | another variant of its family with exactly one property a near value off (colour, radius, padding) | `high` |

CIEDE2000 is checked against Sharma, Wu and Dalal's reference pairs.
Each outlier carries a `fix`: the site's own property when it holds the right
value (`use var(--brand) (#2563eb) instead of #2463eb`), and for a variant the
variant to match, by name, with its example.

**Names.** A token held by one of the site's custom properties takes its
name (`--brand` → `brand`, `--color-` and similar prefixes dropped). Else
colours: `primary` (the most used saturated button background), then `text`,
`background`, `border`, `text-muted`, `surface` by role, then `color-N`;
spacing, radii and shadows by scale (`xs`…`4xl`, `sm`…`xl`, `full` for a pill)
when the scale is short, else by value; text styles by size band
(`headline` ≥ 28px, `title` ≥ 18px, `body` ≥ 14px, `label`) and rank.

**Export.** `DESIGN.md` in the google-labs-code format: front matter with
`colors`, `typography`, `rounded`, `spacing`, `components` (system values with
2+ uses only; components reference tokens), then the sections in the
format's order, ending with Do's and Don'ts listing off-system values. It
carries a generated marker and never replaces a file without one unless asked.

**Generations.** Each crawl is a generation; each page and screenshot
records the one that made it. While a crawl runs the library is never
complete. A crawl from `/` that finishes drops routes it did not read (gone
from the app), except routes that failed this time, which keep their last
good reading as a gap; a crawl from another start or cut short prunes
nothing. Screenshots are retaken per crawl; `no_shots` removes them.

**Navigation guard.** The crawl's browser intercepts every document request
(CDP `Fetch`, resource type Document) and fails the ones that leave the
proxy's origin or whose path `crawl.SkipReason` calls unsafe, so a server
redirect to /logout is refused before it is sent. A page whose navigation
the guard refused is a safety skip (`crawl.ErrSkipped`), listed in `blocked`,
not a failure. The e2e plants such a redirect and asserts the logout handler
is never hit.

**Custom properties** are resolved in the page through a probe element (only
when the value is valid for the property, `CSS.supports`), so `1rem`,
`hsl()` and `oklch()` match the px and #hex tokens. Up to 400 are read; more
is a gap.

## Security

- **Untrusted page input.** A reading is validated in Go before it is kept:
  version, a same-origin path, numeric ranges, known token and component
  kinds, fingerprint formats, and every string cleaned (valid UTF-8, no
  control or format characters) and capped.
- **The page.** Served to trusted callers only (`httpCallerTrusted`, as the
  outbox); `GET`/`HEAD`; CSP `default-src 'none'; img-src 'self'; style-src
  'nonce-…'`; no script at all. Page values reach its stylesheet only through
  allow-list patterns (no quote, semicolon, brace, backslash, angle bracket or
  `url`); everything else goes through `html/template`.
- **Screenshots** are served only by a strict `<8 hex>.png` name.
- **Crawl.** Only through the project's own loopback proxy; never a
  state-changing link; one origin.
- **Gates.** Checked in the tool and again at the daemon on every call, and
  on every request to the page, so removing the licence closes it at once.
- **Export** writes only inside the project, only `.md`.

## Tests

| Test | Proves |
|---|---|
| `TestTemplate_Vectors`, `TestTemplate_AgreesWithReplay` | the normaliser |
| `TestRun_*`, `TestBudget_Ceilings` | breadth-first, one page per route, sibling cap, depth, page and time budgets, unsafe links never followed, errors recorded |
| `design-lib.test.js` (jsdom) | tokens by role with examples, agnt's UI excluded, type/spacing/radius/shadow, families and variants, a near-miss, same-origin links, no page text, custom properties, node budget, colour normalisation, settle |
| `TestSummarize_*` | counting across pages, each planted drift found and only on its page, no false drift for distinct or balanced values, families and variants with shots and contrast, site names win |
| `TestValidate_RefusesAndClamps`, `TestStore_*`, `TestDesignMD_*`, `TestWriteDesignMD_*`, `TestRenderView_*` | untrusted input, storage caps and permissions, export format and order, page values never escape into CSS or HTML |
| `TestDesignLibrary_*` (proxy) | trusted callers only, scriptless CSP, shot names, live Pro gate |
| `TestDesignLib_*` (daemon) | the gate at the daemon, export safety, summary sections |
| `TestDesignLibraryTool*` | the tool's gates and validation |
| `TestDesignLib_CrawlBuildsTheLibrary_RealChrome` (`chromee2e`) | a real crawl of the Harbor fixture (`internal/coverage/designlib/testdata/harbor`): routes, no unsafe link followed, site names, the grid, each planted drift on `/checkout` only, button variants with real screenshots of button size, the component kinds, the page through the proxy |

## Divergences from the Phase 1 spec

| Spec | Here | Why |
|---|---|---|
| Phase 1 sends no request of its own; crawling is Phase 2 | P1.4 adds the crawl skeleton (`internal/coverage/crawl`) and a headless visitor | A crawl-generated library needs visits. The walker is the shared one Phase 2 extends; Phase 2 adds personas, forcing and the coverage visitor |
| `isOpaqueID` as replay (`scenario.go:237`) | A dash-separated segment whose parts include a plain word of 3+ letters stays literal | The spec's own vector expects `post-2024-roundup` to stay a route while replay templates it; `TestTemplate_AgreesWithReplay` pins agreement on every other id shape |
| Position collapse after 20 distinct values | Not built; the crawl's sibling cap (8 literal children per parent) bounds slug routes | The collapse belongs to the coverage map's store; the crawl needs only a visit bound |
| Library under the coverage store's `map.json` | Its own `library.json` beside it, same permissions and byte-capped | `map.json` (P1.2) is not built yet; the library's sections are sized the same way and can move into it |
