# Figma quality probe (Phase 0 of snapshot to Figma)

Run on 2026-12-19 for the
[snapshot-to-Figma spec](../design/2026-12-18-snapshot-to-figma.md), § 12
"Phase 0". Every result below was read back from the Figma file (Plugin API or
REST), not taken from a tool's success message.

## Decision

**Stop and ask the user, with route B recommended.**

- **Route A (Figma's own `html_to_figma`) is out.** It converts well, but it
  fails the twin test: pages with different markup came out as the same Figma
  tree in three of five pairs, and a fourth pair differs only in a layer name.
- **Route B (our own plan and runner) passes every structural gate:** all five
  twin pairs are distinct and match their own markup, an unchanged read-back
  shows no differences, edits come back against the right declarations, and an
  interrupted chunk recovers without duplicates.
- **Neither route passes the pixel gate as it is written.** The gate is "under
  3% of pixels, measured with `internal/snapshot/differ.go`". That differ allows
  no difference at all in an 8-bit channel, so a gradient that is one level off
  counts as fully different. On the card, route A scores 62.0% and route B
  62.1%. The decision rule says to stop when no route passes the end-to-end
  check, so Phase 1 waits for the user to decide how fidelity is measured (see
  "The pixel gate").
- Route C (our own plugin) is not needed. Nothing that route B failed would be
  fixed by a plugin.

## What was measured

| | |
|---|---|
| Fixtures | `internal/figmaexport/testdata/probe/page.html` (30 flex containers, 3 grids) and five twin pairs in `twins/` |
| Chrome | 143, viewport 1280 px, device scale 1, fonts and images settled |
| Route A | `html_to_figma`, whole document and with `cssSelector` on the four sections; each twin page |
| Route B | spike scripts in [2026-12-19-figma-probe/](2026-12-19-figma-probe/): capture, plan, runner, reader, differ |
| Not measured | `generate_figma_design` (this client does not expose it); html.to.design (optional, not run) |

Each twin pair renders identically in Chrome: 0.00% of pixels differ.

## Scores

| # | Score | Route A | Route B |
|---|---|---|---|
| 1 | Flex containers with the right direction, gap and padding | 29 of 30 (96.7%). The miss is `align-items: baseline`, which became a frame with no auto layout | 29 of 30. The miss is the `z-index` stack, frozen on purpose and listed as a limit |
| 2 | Grids as grid auto layout, with spans | 3 of 3, spans right. Every track is fixed at its pixel size; `auto-fit` gained an empty 0 px fourth column | 3 of 3, spans right. `1fr 2fr` stays 1:2, `auto` rows hug, `auto-fit` has three columns |
| 3 | Layer names | By element kind: 28 layers called "Container", 11 "Text". No class or id. `alt` and `aria-label` are used | Component class, id or tag (`card__header`, `::before`) |
| 4 | Variables | None created, none bound | 11 variables, one of them an alias; 58 layers bound |
| 5 | Pixels | See the next table | See the next table |
| 6 | Each element found without guessing | No. 3 of the 74 elements have no layer of their own: a plain wrapper `div` merged into its child, and two `span`s flattened into text | Yes. Every layer carries its plan id |
| 7 | Missing font | Family name kept, another font drawn, nothing said | Inter drawn, substitution reported |
| 7 | `::before` | Drawn in place, named "Text" like a real element | Named `::before`, annotated as generated |
| 7 | SVG and image | Editable vectors; image fill | Same |
| 7 | Silent loss | `text-shadow` dropped with no message | 37 limits listed for the page |
| 8 | Smoke test | – | All items pass except `setPluginData`, which is refused as documented |
| 9 | Frames added by the plan | 5 margin wrappers and 2 placeholders | 3 margin wrappers and 1 frozen parent, in 113 plan nodes for 74 elements |

Score 6 counts elements by matching boxes within 1.5 px, so the merged wrapper
is found only by reading the tree: its box equals its child's.

### Pixel difference against Chrome

Only the title in the missing font is masked, as the spec says. "Tolerance" is
the allowed difference per 8-bit channel; 0 is what `differ.go` does today.

| Area | Tolerance | Route A | Route B |
|---|---|---|---|
| Whole page, 1280 × 1523 | 0 | 12.4% | 12.4% |
| Whole page | 8 | 1.66% | 1.64% |
| Card, with its shadow | 0 | 62.0% | 62.1% |
| Card, with its shadow | 8 | 5.09% | 5.25% |
| Card box, all text masked | 8 | 2.00% | 2.12% |
| Whole page, all text masked | 8 | 0.26% | 0.27% |

These were computed with a short script that applies the same rule as
`differ.go`, not with the Go code itself.

### The pixel gate

At tolerance 0 the score is mostly rounding. The card's gradient is one level
off across its whole area, and one flat tile is drawn as 252 where Chrome draws
253. At tolerance 8, what remains is glyph edges, because Figma and Chrome
smooth text differently, and the phase of the dashed border. Both routes give
nearly the same number, so this is the distance between two renderers rather
than a mapping error.

**Proposal:** a tolerance of 8 per channel, all text masked, and the 3% ceiling
unchanged. Text is then checked by its content, font, size and box instead of
its pixels. Under that rule both routes pass. This is a proposal only; the
threshold for Phase 1 stays 3% with the measuring rule open.

## Twin pairs

| Pair | Route A | Route B |
|---|---|---|
| Flex row with `gap` / grid with margins | Distinct: horizontal, gap 12 / grid with a margin wrapper | Distinct: the same, with tracks 40 px, 1fr and hug |
| `::before` badge / `<span>` badge | **Same tree, same names** | Distinct: a generated layer, marked and annotated / an element layer |
| `background-image` / `<img>` | **Same tree**; only the name differs ("Container" / "Image") | Distinct: a frame with an image fill / a rectangle with an image fill |
| Three wrappers / bare `<button>` | **Same tree**: all three wrappers are gone | Distinct: five frames for five elements / two for two |
| Custom property / literal colour | **Same tree**, nothing bound | Distinct: fill and text bound to variables / unbound |

Two notes on route B:
- The badge twins have the same layer types, as they should: both draw a box
  with text. What separates them is the layer name, the stored role and the
  annotation. A designer who renames the layer still leaves the other two.
- The `<img>` result needed a change to § 5.1. With the mapping as first
  written (a frame for both), the hero twins would have been the same tree.

Could a post-pass rescue route A? It could bind variables and rename layers.
It would also have to rebuild each wrapper that the conversion removed, which
means mapping the DOM ourselves, as route B does. Adding `aria-label` to the
wrappers named the surviving layer but did not stop the merge.

## End-to-end check (route B, on the card)

| Gate | Result |
|---|---|
| Unchanged read-back | 0 differences on the card (31 layers), and 0 on the whole page (115 layers), each read in two separate calls |
| Both twins match their markup | Pass, five of five |
| A renamed layer keeps its identity | Pass: reported as a rename, matched by node id |
| A changed fill | Pass: `background-color` on `.card__plan`, `var(--surface)` → `#ffe599` |
| A changed gap | Pass: `gap` on `.card__actions`, 12 → 24; the buttons' new widths and positions are listed as derived |
| A changed variable | Pass: one change, on `--brand`; its users are listed as derived |
| A chunk that fails midway | Pass: nothing from it stayed in the file |
| A chunk whose result is lost | Pass: the retry found all 18 layers by their stored ids; 0 duplicates |
| Under the pixel ceiling | **Fails as written**, for both routes |

The edits were made by a script, not by a person in the Figma editor. This
check ran before two late changes to the plan (stacking order of positioned
children, and marking generated layers); the whole-page re-read used the final
scripts. Route A was not taken through the end-to-end check, because it had
already failed the twin gate.

## Smoke test (route B)

| Item | Result |
|---|---|
| `whoami` | Yes: Full seat on a paid plan. It shows no call count |
| `create_new_file`, target by `fileKey` | Yes |
| Horizontal auto layout, FILL and HUG | Yes |
| Grid: equal and unequal FLEX tracks, hug track, span | Yes, all four. `{type: 'FLEX', value: 2}` sets the weight |
| Text with a bold range, `getStyledTextSegments` | Yes |
| Collection with two modes, alias | Yes |
| Bind a fill, a gap, both grid gaps, opacity, line height | Yes |
| `upload_assets`, then used by hash | Yes |
| `createNodeFromSvg` | Yes, a frame of vectors |
| `combineAsVariants` | Yes, and it keeps the component ids |
| DROP_SHADOW on text | Yes |
| Two fills | Yes. The **last** fill in the array paints on top |
| Annotation | Yes, and REST returns it |
| `setSharedPluginData` | Yes, and REST returns it with `plugin_data=shared` |
| `textTruncation` with `maxLines` | Yes with `textAutoResize: 'HEIGHT'`. With `'NONE'`, `maxLines` stays null |
| `getNodeByIdAsync` across calls | Yes |
| Results of 50, 200 and 1,000 nodes | Yes. All three arrived complete and matched the checksum computed inside Figma |
| Read-only `use_figma` on a Dev seat | **Not tested**: no Dev seat |
| Does `use_figma` count against the daily limit? | **Unknown**: Figma shows no count. No `use_figma` call was limited |

Also seen:
- `strokesIncludedInLayout`, wrap with cross-axis spacing, and baseline
  alignment through nested frames all work.
- Negative `itemSpacing` with `itemReverseZIndex` reproduces an overlapping
  stack, in both position and paint order.
- Variable names may not contain `.`, `{` or `}`.
- A duplicated layer keeps its shared plugin data, so a copy carries the
  original's plan id.

## Limits and sizes

- **A `use_figma` call is all or nothing.** A script that threw after creating
  layers left none behind. So did one whose result was too large.
- **A result may be at most 64,000 bytes.** Over that, the call fails and its
  edits are dropped. This client also moves large results to a file.
- **Sizes.** The fixture's plan is 96 KB for 113 nodes, about 850 bytes a node.
  A build result is about 20 bytes a node and a full read about 600. So a plan
  sent as code fits roughly 50 nodes a call, and a read roughly 100.
- **`html_to_figma` is rate limited.** It accepted seven documents in a row,
  then asked for a wait of one or two seconds.

| Nodes | Plan | Build result | Full read |
|---|---|---|---|
| 50 | 43 KB | 1 KB | 30 KB |
| 200 | 170 KB | 4 KB | 119 KB |
| 1,000 | 850 KB | 19 KB | 595 KB |

These rows are scaled from the 113-node fixture, not measured at each size.

**A way to keep the plan out of the AI's context.** The probe posted its plans
to Figma as the text of an HTML page through `html_to_figma`. The text layer
held 125,390 characters unchanged, and a short `use_figma` script read it and
built all eleven pages in one call. This uses documented tools, but not for
their stated purpose, and it leaves a data layer in the file until it is
deleted. The probe also sent its scripts this way. A product should not: anyone
who can edit the file could change code that is about to run.

## Reading back

| Route | Carries | Verdict |
|---|---|---|
| Read script through `use_figma` | Everything in § 7's list | Needed |
| `get_metadata` | Ids, names, types, positions and sizes, rounded to whole pixels | Structure only |
| `get_design_context` | Generated React and Tailwind, with variable names and node ids. Not the sizing modes, dash pattern or stored ids | Not enough to diff |
| `get_variable_defs` | Names and values for a selection; empty for route A | Partial |
| REST `GET /v1/files/:key/nodes` | The full tree: layout, grid tracks, bindings by id, annotations, shared plugin data | Complete for layers, with no AI context cost |
| REST variables | Not read: the token has no variables scope | Not tested |
| figma-query 0.1.0 | Read-only, over REST | Not usable yet, see below |

REST would suit large read-backs, but it needs a Figma token. The spec says
agnt holds none, so using REST would be a new decision for the user.

**figma-query** failed on every request that included a layer with a bound
fill: it expects one variable alias where Figma returns a list. That also
breaks its `diff`. On unbound layers it returned basic layout and paint, but no
grid tracks or spans, FILL/HUG modes or shared plugin data. With those fixed it
could help inspect a file. It would not replace the per-property diff, which
needs the plan's link from each layer to its CSS declaration.

## Changes made to the spec

- **§ 2, § 3, § 8, § 11:** what `html_to_figma` really produces, all-or-nothing
  calls, the 64,000-byte result limit, shared plugin data, measured sizes.
- **§ 5.1:** `<img>` becomes a rectangle; generated layers are marked.
- **§ 5.2:** wrap and baseline confirmed; uniform negative margins can map.
- **§ 5.3:** unequal `fr` weights map; hug tracks exist; `auto-fit` ignores the
  empty tracks Chrome reports at 0 px.
- **§ 5.4:** fill order, dash lengths, truncation, text shadow.
- **§ 5.5:** characters that variable names refuse; a `var()` inside a mixed
  shorthand such as `border: 1px solid var(--line)`.

Both *(P0 probe)* rows now have a result.

## What the user must decide

1. **How fidelity is measured.** Recommended: tolerance 8 per channel, all text
   masked, 3% ceiling. Route B then passes every gate and Phase 1 can start.
2. **How the plan reaches Figma.** In the code argument (about 50 nodes a call,
   all of it through the AI's context), or as a temporary text layer (no such
   limit, but a side use of `html_to_figma`). Recommended: the code argument
   for one component; revisit for the site file.

## Scratch file and scripts

The scratch file holds only synthetic pages and can be deleted. The scripts are
throwaway: they cover what the fixtures use, and their gradients, transforms,
masks and stacking contexts are incomplete.

- `capture.mjs` reads the DOM, computed styles and winning declarations.
- `plan.mjs` maps a snapshot to a plan and its limits.
- `runner.js` and `read.js` run inside `use_figma`.
- `diff.mjs` compares two reads and names the CSS declarations.
- `e2e.js` drives the end-to-end check.
- `score.py` and `twins.py` score a Figma tree against the DOM.
