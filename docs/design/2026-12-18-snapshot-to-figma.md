# Snapshot to Figma: a component, then the whole app, as real Figma structure

Status: Phase 0 run, Phase 1 approved and built, 2026-12-19. Phase 1 reads the
page with its own capture (`figma-capture.js`), because a Redesign board keeps
neither the winning declarations nor the generated content. Competitive
background: [docs/research/2026-12-18-design-editors.md](../research/2026-12-18-design-editors.md).

## Why

agnt's design tools exist so a developer or designer can tell the AI, clearly
and exactly, what a design should be. Some of the people doing that work live
in Figma. For them the clearest channel is not agnt's own board but a Figma
file that is built from what the app **renders**, with names, layout,
variables, components and states a designer recognises, and whose edits come
back to the AI as exact changes against the code they started from.

Figma already turns a web page into layers (`html_to_figma`,
`generate_figma_design`, the html.to.design plugin and others). What those
routes do not carry, by their own documentation, is the link back to the code:
which class, rule, custom property and source line each layer came from, and
which states the component's CSS defines. agnt has both (the snapshot's
per-node provenance and the CSS state graph). This spec is about carrying them
into Figma and back, and about saying plainly what does not survive the trip.

Four rules hold everywhere in this spec:

1. **No silent loss.** Every CSS value that does not map to Figma is listed,
   per node, in the export result, on a notes frame in the Figma file, and in
   the message the AI receives on the way back (§ 6).
2. **Correctness over completeness.** When a mapping is approximate, the layer
   says so; a plausible-looking but wrong layer is a defect.
3. **The user starts every transfer.** agnt never sends page content to Figma
   by itself. A snapshot leaves the machine only when the user asks, and the
   request says that it does (§ 9).
4. **agnt holds no Figma credentials.** Figma is reached only through the
   Figma MCP server the user has connected to their AI client, under the user's
   Figma account (§ 2).
5. **The Figma file is built from the HTML and CSS, never inferred from how
   the page looks.** Every frame, auto layout, grid, text run, fill and
   variable comes from a DOM node and its computed and authored styles.
   Two pages that render identically but are built differently (a flex row
   against a grid, `gap` against margins, a `::before` against a `<span>`, a
   background image against an `<img>`, one wrapper against three) get
   different Figma files, each matching its own implementation. Screenshots
   are used only to measure fidelity (§ 12), never to decide structure. A
   route whose output structure follows the look rather than the markup
   fails, whatever its pixel score.

## Decisions (user, 2026-12-18)

- Building the **component library** in Figma (design-library components as
  Figma components, with variants from the CSS state graph) and building the
  **Figma file for the whole site** (every route template, every breakpoint)
  is **Pro**. See § 10 for the gate and for the free part, which is decided (A, B below).

- **A.** One snapshotted component, out to Figma and back, is **free**.
- **B.** One component's states from the state graph go to Figma as variants
  **for free**. Variants across the design library stay Pro with the library.
- **C.** If a client lacks the chosen route's tools but has the other route's,
  agnt **offers the other route** there and says which route it used.
  *Superseded by F:* route A failed Phase 0, so Phase 1 has no other route to
  offer. It stops and says which connection is missing.
- **D.** Exporting may require a **Full seat** on a paid Figma plan, stated
  up front. Reading edits back with only a **Dev seat** is a goal.
- **E** (2026-12-19). The Figma structure must match the actual HTML and CSS,
  not be assumed from the rendering (rule 5). Look-alike pages with different
  markup produce different files. Phase 0 tests this with twin fixtures.

**Phase 0 ran on 2026-12-19**
([report](../research/2026-12-19-figma-probe.md)). Route A is out: it gives
look-alike pages the same tree. Route B passes every structural gate. Neither
route meets the pixel gate as written, because the differ allows no rounding.

**Decided after Phase 0 (user, 2026-12-19):**

- **F.** **Route B** (our own mapping) is chosen, and **Phase 1 is approved**.
- **G.** The pixel gate allows **8 levels per colour channel**, **masks all
  text**, and keeps the **3%** ceiling. **This loosened the gate after the
  probe's results were known.** As first written (no tolerance, only
  substituted text masked), both routes failed it: 62% on the card.
  Masking hides text errors, so Phase 1 checks every text layer's content,
  font, size and position from the Figma layers instead.
- **H.** The **build plan goes in the `use_figma` call itself**. How the plan
  travels is revisited only for the whole-site file (Phase 5).
- **E stands.** Structure comes from the DOM and CSS, never from the look. The
  twin pairs are a regression test from Phase 1 on.

## 0. What exists today

| Fact | Where |
|---|---|
| **Boards** hold a page as JSON (`frame`, `stencil`, `text`, `image`, `html` nodes; camelCase `style`; `at.<breakpoint>` overrides; components with instances and overrides) and render it to static HTML with container queries | `site/docs/api/frontend/boards.md` |
| **Board hand-off**: **Send to AI** names the HTML, JSON and PNG files, the breakpoints and the detected stack, and outlines the structure | same |
| **Design library**: component families (kind + structural fingerprint) split into variants by computed style; tokens by role; custom properties; per-variant screenshots; loud gaps when a budget cuts. Pro: `component_extract`, crawl `whole_site` | `docs/design/2026-12-16-design-library.md`, `internal/coverage/designlib` |
| **CSS state graph** (S0–S2 complete, S2 passed in real Chrome 2026-12-18): per family, dimensions (`class`, `attr-value`, `pseudo`, `keyboard-focus`, `media`, `container`, …), evidence records with matched rules and computed longhands, rendered in a sealed headless context | `docs/design/2026-12-17-css-state-graph.md` §§ 1–4 |
| **On-page editors**: `authoredSource` names the rule a value comes from (nesting, shorthands, `@media`/`@container`, `shared` count) | `docs/design/2026-12-16-on-page-editors.md` § 0 |
| **Pixel differ** with ignore regions | `internal/snapshot/differ.go` |
| **Licence capabilities** `whole_site`, `component_extract` | `internal/license/gate.go:18,23` |
| **Redesign snapshot** (in progress, described design): a static HTML copy of one selected element, scripts and handlers stripped, computed styles resolved, per-node provenance (classes, matched rules, source locations); opens as an in-place hi-fi board; edits return as markup + per-node diff + provenance | not yet in the tree; § 11 |

**Figma facts this spec relies on** (checked 2026-12-18; each is re-checked by
the Phase 0 probe, because Figma changes these tools often):

- **`html_to_figma`** (remote MCP server only) converts a self-contained HTML
  document into "plain layers only — does NOT use your Figma design system,
  components, or variables". External URLs are not fetched (images must be
  inlined as data URIs); 50 MB cap; an optional `cssSelector` turns up to 20
  matching elements into one frame each. The document is POSTed to a
  single-use URL. ([tools and prompts](https://developers.figma.com/docs/figma-mcp-server/tools-and-prompts),
  and the tool's own description in the MCP server.)
- **`generate_figma_design`** (remote only, "select MCP clients only") captures
  a **running** page in a browser with a capture toolbar. Figma's docs say it
  produces "flat layers, without a connection to your libraries", but
  "automatically binds matching color, number, and string variables" when the
  destination file already has a library with variables.
  ([code to canvas](https://developers.figma.com/docs/figma-mcp-server/code-to-canvas/))
  A February 2026 forum request reports that it "converts everything to raw
  Figma geometry: frames, rectangles, and text nodes" and asks for library
  components and variant properties; no staff reply.
  ([forum](https://forum.figma.com/suggest-a-feature-11/figma-mcp-generate-figma-design-should-resolve-html-elements-to-existing-library-components-instead-of-raw-frames-51286))
  Neither page says whether either route produces auto layout. Phase 0 found
  that `html_to_figma` does: flex, grid with spans, and margin wrappers. It
  also merges plain wrappers, freezes every grid track in pixels, binds no
  variables, and drops `text-shadow` without saying so.
- **`use_figma`** (remote only) runs JavaScript against the Figma Plugin API in
  a design file. Its code argument is capped at **50,000 characters**, and its
  description says `setPluginData` and `createImageAsync` are **not
  supported**; images go in through `upload_assets` (PNG/JPG/GIF/WebP/SVG, 60
  files, 10 MB each). Phase 0 adds: `setSharedPluginData` works; a call that
  throws leaves nothing behind; a result over 64,000 bytes fails the call and
  drops its edits.
- **Read tools**: `get_metadata` returns an XML outline (ids, names, types,
  positions, sizes); `get_design_context` returns reference code (React +
  Tailwind by default) plus a screenshot; `get_variable_defs` lists variables
  and styles in a selection. None is documented to return raw property values
  or plugin data.
- **Grid auto layout** is one of three auto layout flows in Figma (vertical,
  horizontal, grid), on all plans. The help article describes tracks as fixed,
  hug, or fill with fractional weights; children span cells; auto placement fills left to right,
  top to bottom and adds tracks; "to span a child object, be sure the child
  object is set to Fill container".
  ([help](https://help.figma.com/hc/articles/31289469907863)) The Plugin API
  has `layoutMode = 'GRID'`, `gridRowCount`, `gridColumnCount`,
  `gridColumnSizes`/`gridRowSizes` and `gridAutoTracks`; new grids created by a
  plugin default to FIXED with FLEX tracks, unlike the editor's HUG. The
  Plugin API page for `gridColumnSizes` names only `"FLEX"` and `"FIXED"` track
  types and does not say how a FLEX track's weight is set
  ([gridColumnSizes](https://developers.figma.com/docs/plugins/api/properties/nodes-gridcolumnsizes)),
  so unequal `fr` weights and hug tracks are Phase 0 probe items, not
  assumptions.
  ([layoutMode](https://developers.figma.com/docs/plugins/api/properties/nodes-layoutmode),
  [update 120](https://developers.figma.com/docs/plugins/updates/2025/11/06/version-1-update-120))
  `gridRowGap` and `gridColumnGap` are listed as variable-bindable fields
  ([VariableBindableNodeField](https://developers.figma.com/docs/plugins/api/VariableBindableNodeField/)),
  which supersedes a May 2025 forum complaint that grid gaps took no variables;
  Phase 3 confirms it on a real file.
- **Rate limits** on the MCP server: Full seat 5,000 calls a day
  (Professional), 7,500 (Organization), 10,000 (Enterprise); Dev seat 200 a day
  (600 on Enterprise); View or Collab seat 20 a **month**.
  ([rate limits](https://developers.figma.com/docs/figma-mcp-server/rate-limits-access/))
  "Rate limits apply to tools that read data from Figma"; the exempt list
  ("including tools that write to Figma files, such as") names
  `create_new_file`, `generate_figma_design` and `whoami` but not `use_figma`
  (§ 11, Q9). On the Starter plan only View and Collab seats are listed, at 20
  calls a month: a Starter user cannot realistically use this feature. A
  whole-site export is many calls, so § 8 budgets them.
- **Seats and edit rights.** Writing into a Figma Design file needs a seat
  that includes editing (a Full seat) and "can edit" access to the file; a Dev
  seat alone inspects but does not edit design files, per Figma's seat rules as
  quoted on its forum
  ([forum](https://forum.figma.com/ask-the-community-7/edit-access-issue-with-figma-dev-mode-for-professional-plan-21564)).
  The MCP `whoami` tool "returns your email, plans, and seat types", so the
  AI can check the seat before an export starts (§ 8); a seat type does not
  prove edit access to the chosen file, so the first build call also checks
  that (§ 8). Whether a Dev seat can run a **read-only** `use_figma` script is
  not documented (Phase 0 probes it). **Initial supported configuration:** a
  Full seat on a paid plan with edit access to the destination file. Other
  configurations are unverified until Phase 0. If `use_figma` reads are
  refused to a Dev seat, `get_metadata` alone gives structure, names, sizes
  and positions only: such a read-back reports added, removed, moved and
  resized layers and says that style changes could not be read.
- **Variable modes per collection are limited by plan.** Forum reports put
  Starter at one mode and paid plans at a handful (figures differ between
  posts; we found no official table)
  ([forum](https://forum.figma.com/suggest-a-feature-11/launched-all-plans-should-offer-more-than-4-variable-modes-13979/index15.html)).
  Theme modes (§ 5.5) are created up to whatever the file accepts, and the
  rest are listed.
- The Figma **REST API cannot create layers**; writing nodes needs the Plugin
  API, which here means `use_figma` or a plugin of our own (§ 2).

## 1. What a user does

1. In Inspect, the user selects a component and chooses **Design → Send to
   Figma**. agnt shows what will leave the machine (the snapshot's text,
   images and structure, § 9) and takes the link of the Figma file it goes to.
   Phase 1 starts from the page, not from a Redesign board: a board keeps no
   pseudo-elements, SVG, form controls or declared `var()` values.
2. agnt writes the export to the project (`.agnt/figma/<slug>/`, § 4) and puts
   a request in the agnt panel for the AI: "build this in Figma with the Figma
   MCP tools", naming the files. The user reviews and presses Send, exactly as
   with a board.
3. The AI runs the build through `use_figma` (§ 2) and hands each call's
   result back to agnt (§ 3), which records which Figma node each snapshot
   node became and takes a baseline read of what Figma actually stored.
4. A designer edits the frame in Figma.
5. The user (or the AI) asks agnt to **read it back**. The AI reads the frame
   through the Figma MCP, agnt diffs it against the build's baseline, and the AI gets
   the same message a Redesign board sends: markup, a per-node diff, and the
   provenance of each changed node (§ 7).

Pro adds two entry points: **Design library → Send to Figma** (every family as
a Figma component set with variants) and **Site to Figma** (one Figma page per
route template, one frame per breakpoint, instances of the library's
components where the crawl found them).

## 2. Architecture: who talks to Figma

agnt does not call Figma. The user's AI client already holds an authenticated
Figma MCP connection; agnt produces a plan, and the AI executes it through that
connection. This keeps agnt free of Figma tokens and OAuth, and it means a user
with no Figma MCP connection gets a plain refusal ("connect the Figma MCP
server in your AI client") rather than a partial export.

There are three candidate build routes. Phase 0 chooses between them:

| Route | What agnt hands the AI | Gains | Costs |
|---|---|---|---|
| **A. Figma's own conversion** | A self-contained HTML file for `html_to_figma`, then a `use_figma` post-pass that renames layers, binds variables and records provenance | Figma's conversion quality for whatever it already does well; less code of ours | Its output structure is not ours: the post-pass must find each snapshot node among layers it did not name, and anything it flattens (e.g. no auto layout) must be rebuilt anyway |
| **B. Our own mapping** | A **build plan** (JSON, § 4) plus agnt's plan runner: a fixed `use_figma` script that reads a plan chunk and creates nodes | Every layer is ours: names, auto layout, variables, provenance by construction; limits known exactly | We own the mapping table (§ 5) and its fidelity; `use_figma` code is capped at 50,000 characters, so large plans go in chunks (§ 8) |
| **C. A Figma plugin of our own** | The same plan, run by an agnt plugin the user installs from a manifest | No 50,000-character cap; plugin data supported | The user installs a development plugin; a second surface to maintain. Fallback only, if B's limits bite |

The runner script in B is part of agnt and versioned with it; the plan is
data. The AI does not write the Figma code itself, so the result does not
depend on how a given model writes Plugin API code.

**Chunks are handed out one at a time, filled in.** A later chunk needs ids
that only exist once an earlier one ran: its parent frame's Figma id, variable
ids, uploaded image hashes, component ids. So the AI asks agnt for the next
call (`figma_export {action: "next", slug}`); agnt answers with the runner
and the next chunk, with those runtime ids already substituted from
`map.json`, or with "done". The AI sends that to `use_figma` unchanged and
records the result (below). The plan on disk keeps plan ids only.

**Route C and the "agnt holds no Figma credentials" rule.** A plugin runs in
the user's own Figma session, so it needs no token either. It would, however,
fetch plans from agnt's loopback port (a development plugin may declare
`localhost` as an allowed domain), which is a new listener path and a
separate decision for the user; route C is not built unless Phase 0 sends us
there and the user agrees.

**The destination file is explicit.** `use_figma` and `html_to_figma` both take
a `fileKey`. The user gives agnt a Figma file URL in the **Send to Figma**
dialog. (Phase 1 needs a link; having the AI create the file is not built.)
agnt parses the key, writes it into `map.json`, and every call
names it. There is no "the file that happens to be open".

**The hand-back is an agnt tool call.** After each `use_figma` call the AI
passes the runner's JSON result to agnt (`figma_export {action: "record",
slug, step, result}`). agnt validates it (every plan node in the step is
present, ids are well formed, the step is the next expected one) before it writes `map.json`. A result agnt
does not receive is recovered from Figma, not guessed (§ 3).

**Copying is checked.** The AI has to repeat each script and each result, and
could change a character. Each script therefore carries a checksum of its own
source, and stops before it touches the file if the source was altered. Each
result carries a checksum too, so a mistyped layer id is refused.
`use_figma` itself reformats any script that contains a raw HTML tag (seen live
on 2026-12-19), so scripts write `<` as `\u003c`. If Figma ever reformats every
script, exports stop at the first step and the file is not touched.

## 3. Identity: how a Figma layer is tied back to the snapshot

The round trip only works if every Figma layer agnt creates can be traced to
the snapshot after a designer has renamed, moved and restyled it.

**Correspondence records, not a one-to-one map.** The mapping in § 5 does not
always give one Figma node per DOM element: inline runs merge into one text
node, margins and outlines can add wrapper frames, pseudo-elements add
generated layers, and a control or embedded view is one empty box. So `map.json` holds
one record per created Figma node:

| Field | Meaning |
|---|---|
| `figmaNodeId`, `fileKey`, `exportId`, `snapshotHash` | Where, and from which snapshot |
| `planNodeId` | The plan node that created it |
| `role` | `direct` (one element), `merged-text` (one text node for several inline elements), `wrapper` (a frame added for a margin or outline; it has no element of its own), `generated` (`::before`/`::after`), `vector` (the frame `createNodeFromSvg` returns; its child vectors are not tracked one by one), `placeholder` (a grey box standing in for a control or embedded view) |
| `snapshotNodes` | The snapshot node ids it stands for: one for `direct`, `wrapper` and `generated`; several for `merged-text` (each with its character range) |
| `inverse` | Per Figma property agnt wrote, how an edit translates back: the CSS properties and **declaration ids** it came from, the transform (for example "`itemSpacing` = the equal `margin-top` of children 2–4"), and `exact`, `ambiguous` or `none` |

The diff reads each role differently (§ 7):
- a `wrapper`'s padding edit is a margin change on its element;
- a `merged-text` edit is aligned against the baseline text (a character diff),
  and each changed run is assigned to the inline element whose range it falls
  in; an edit that straddles two ranges is `ambiguous`;
- a `generated` edit is a change to the pseudo-element's rule;
- a `vector` node reports size, fill and stroke changes on the whole icon, or
  "vector paths edited";
- a `placeholder` node reports "replaced" or "unchanged".

**Only exact inverses become code-change requests.** An `ambiguous` inverse
(an `itemSpacing` that came from equal margins on three children, where the
designer may mean the gap or one margin; a value several declarations
contributed to) is reported as what changed in Figma, the candidate
declarations, and the question, never as a guessed CSS edit. `none` (a
property agnt did not write, such as a new stroke) is reported as a new
property on that element, with no rule claimed.

**Recovering a lost result.** Figma node ids are stable for the life of a
node, and each layer also stores its export, step and plan id as shared plugin
data. Phase 0 showed two facts this rests on: a `use_figma` call is all or
nothing, and a **duplicated layer keeps the stored ids**. So after the build a
layer is matched by its Figma node id, and the stored ids are used only to
recover during the build.

1. The first step creates the notes frame (§ 6), which says the export is
   incomplete, and a **staging frame** (`agnt export <id> - building, do not edit`) that
   everything is built under. The `<id>` in names is the six characters at the
   end of the export's folder name. Ownership goes by the full 128-bit export id.
   It also writes the page's id on the file itself, under the export's id. If
   the first result is lost, the next call finds the page by that mark, even if
   the linked layer or the order of the pages has changed. The last step
   replaces the mark with `finished` and a discard with `discarded`, so an old
   first script that is run late cannot start the export again.
2. The last act of every `use_figma` step is to store its own result on the
   notes frame. The result is there only if the whole step was applied. An
   image upload has no script: its result is the id Figma returns, which is
   the image's SHA-1, so uploading the same file again changes nothing.
3. Every step first looks for that stored result. If it is there and every
   layer it names still exists once, the step returns it and builds nothing.
   Running a step again therefore builds nothing twice. If layers are missing,
   doubled or carry another export's mark, the step stops and says so. Layers
   of this step without a stored result are deleted and rebuilt, and only
   under the staging frame.
4. The last step moves the component out of the staging frame and marks the
   notes frame complete. After that the layer name is never used as an id,
   because designers rename layers.

**Resources outside the frame.** Each export has its own variable collection,
`agnt / <component> · <id>`, so removing one export cannot affect
another. Variables, the collection and uploaded images are recorded in
`map.json`. Sharing variables between exports is Phase 3 work.

**Re-export never overwrites edits.** Every send is a new export with its own
folder, frame and variables, placed beside what is already on the page.
Replacing an unchanged earlier export, and reusing its variables when their
declaration id (§ 5.5) still resolves, need the baseline and come with
Phases 2 and 3.

**Discard.** `figma_export {action: "discard", slug}` removes an export that
was **not finished**: one `use_figma` call deletes the staging frame, the
notes frame and the collection that carry its mark. It finds the page from the
mark on the file or the notes frame, not from the link. Before it removes anything it checks every
layer against the recorded ids: a layer that was copied, added by hand or moved
out of the staging frame stops it, with the layer named. If the last step did finish and only its result
was lost, nothing is removed and the export goes back to that step. A finished export may
hold a designer's work, so agnt does not delete it; the user does, in Figma.

**Which snapshot.** Every export and every read-back names the snapshot hash
it is against. A read-back against a file built from an older snapshot says
"this Figma frame was built from snapshot X of <date>; the page has changed
since" when agnt's current snapshot of the same element differs.

## 4. The export

`.agnt/figma/<slug>/` holds:

| File | What |
|---|---|
| `snapshot.json` | What was read from the page: elements, text, computed values, winning declarations, pseudo-elements; no typed form values |
| `images/` | The image files to upload, named by their SHA-1, which is also the id Figma gives them |
| `plan.json` | The build plan, `agnt.figma/1`, for route B |
| `limits.json` | Every unmapped or approximated value, per node (§ 6) |
| `map.json` | The correspondence records (§ 3), written as each chunk is recorded |
| `baseline.json` | Phase 2: what Figma actually stored, read once right after the build (§ 7) |
| `readback/<time>.json` | Phase 2: each read-back and its diff |

**Plan nodes** (one per created Figma node, § 3). A card header: a frame with
auto layout holding a text node.

```json
{
  "id": "s11", "role": "direct", "snapshotNodes": ["n11"],
  "name": "card__header", "type": "FRAME",
  "layout": {"mode": "HORIZONTAL", "gap": 8, "padding": [16, 16, 16, 16],
             "primaryAlign": "SPACE_BETWEEN", "counterAlign": "CENTER",
             "sizingH": "FILL", "sizingV": "HUG"},
  "fills": [{"type": "SOLID", "color": "#ffffff", "var": "--surface"}],
  "children": [
    {
      "id": "s12", "role": "merged-text",
      "snapshotNodes": [{"id": "n12", "range": [0, 4]}, {"id": "n13", "range": [4, 8]}],
      "name": "card__title", "type": "TEXT",
      "sizingH": "HUG", "sizingV": "HUG",
      "fills": [{"type": "SOLID", "color": "#1f2937", "var": "--color-text"}],
      "text": {"chars": "Pro plan", "font": {"family": "Inter", "style": "Semi Bold"},
               "size": 18, "lineHeight": {"unit": "PIXELS", "value": 24},
               "ranges": [{"range": [4, 8], "font": {"family": "Inter", "style": "Bold"}}]},
      "limits": [{"property": "text-shadow", "css": "0 1px 0 #fff",
                  "tier": "approximates", "did": "DROP_SHADOW effect on the text node",
                  "why": "a Figma effect applies to the whole text node, not per character run"}]
    }
  ]
}
```

The plan also carries the variable collection (§ 5.5), the images to upload,
and (Pro) the component sets. Text properties are on each run: Phase 1 makes no
shared Figma text styles.

## 5. The mapping

Each row is one of three tiers:
- **maps**: structurally equivalent under the stated conditions; a designer's
  edit to it translates back to CSS without loss;
- **approximates**: looks the same **at the snapshot's width and state**, but
  the structure differs (a value is frozen, or a wrapper was added); a limit
  entry says how;
- **does not map**: a limit entry, and the nearest honest rendering (for
  example a grey box), labelled as such.

"Maps" describes the rendering. Whether an edit translates back exactly is a
separate field, the **inverse** (§ 3): exact only when the winning declaration
is known, its units survive (a unitless `line-height` frozen to px does not),
and the reverse transform is deterministic.

Rows marked *(P1 test)* rely on Plugin API behaviour that is documented but
not yet seen on a real file through `use_figma`; *(P0 probe)* rows are not
documented at all and are decided by the Phase 0 probe before Phase 1 builds
on them. Phase 0 has since settled every row so marked, and the marks are
replaced by what it found. Child sizing uses `layoutSizingHorizontal` / `layoutSizingVertical`
(`FIXED`, `HUG`, `FILL`, set after the child is appended), not the older
`layoutAlign` / `layoutGrow` pair.

### 5.1 Layers and names

- Each element becomes a FRAME, each text run a TEXT node, each inline `<svg>`
  a vector (`figma.createNodeFromSvg`, with `currentColor` and `<use>`
  references resolved first), each `<img>` a RECTANGLE with an IMAGE fill from
  an uploaded asset. A rectangle, not a frame, because an `<img>` has no
  children; with a frame, an `<img>` and a `background-image` gave the same
  tree (Phase 0 twins). A component with an SVG too large for one call is refused
  before anything is written, with the layer's name.
- **Names**, first that applies: `data-component`; the element's `id`;
  `data-testid` when it reads as a name; the longest class that reads like a component
  name (the design library's rule, so names agree across features: no utility
  prefix, no hash); else the tag. Utility-only elements (Tailwind) fall back to
  the tag (`div`, `button`, `nav`). The classes stay in `snapshot.json`.
- **Notes on a node.** A plain Figma frame has no description field (only
  components and styles do). A Dev Mode annotation on the node
  (`node.annotations`; Phase 0 confirmed `use_figma` may set it) names the
  properties that differ; the CSS, what agnt did and why are in the notes
  frame (§ 6). A component set's notes also go in its
  description.
- **Generated layers are marked.** A `::before` box and a `<span>` box have the
  same layer types, so a `generated` layer also stores its role as shared
  plugin data and carries an annotation. Its name alone is not enough, because
  designers rename layers.
- Wrappers are **not** collapsed: a `div` that only wraps another stays a
  frame, because the diff needs a layer per snapshot node wherever it can have
  one. A "simplify" pass is a non-goal.
- **Normal flow (not flex or grid).** A block container whose in-flow children
  stack vertically without overlap becomes VERTICAL auto layout; equal gaps
  become `itemSpacing`, others wrapper padding (§ 5.2, margins). Anything else
  (floats, overlapping negative margins, `display: inline-block` runs mixed with
  text) becomes a frame without auto layout, children placed at their computed
  positions: **approximates**, and the limit names the CSS that prevented auto
  layout. Inline content that is only text and inline elements becomes one
  `merged-text` node.
- **Paint order.** Auto layout orders children by flow. When `z-index` or
  positioning paints an in-flow child out of DOM order, taking that child out
  of flow would move its siblings, so the **parent** is built without auto
  layout, children at their computed positions, in paint order:
  **approximates**, with the limit naming the `z-index` that caused it.
  Absolutely positioned children stay in an auto layout parent, placed after
  the in-flow children (before them for a negative `z-index`), because CSS
  paints them on top.
- **Borders take space.** In CSS a border always insets the content, whatever
  `box-sizing` says; `box-sizing` only changes how the width was computed,
  and agnt uses the computed size. So every bordered auto layout frame sets
  `strokesIncludedInLayout: true` ("children are inset so the strokes sit
  outside their area",
  [docs](https://developers.figma.com/docs/plugins/api/properties/nodes-strokesincludedinlayout/))
  with `strokeAlign` INSIDE (confirmed in Phase 0).
- **Wrapper invariant.** When a `wrapper` is added (margin, outline), the
  properties that place the element in its parent (sizing, `layoutPositioning`,
  grid anchor and span) move to the outermost wrapper and the element itself
  fills the wrapper. Two wrappers on one element nest margin outside outline.
- **Plugin API rules the runner follows.** Paint bindings use
  `setBoundVariableForPaint` (which returns a new paint); an opacity variable
  is on a 0–100 scale while `node.opacity` is 0–1; line-height variables are
  pixels; a font-family STRING variable holds one family, not a CSS stack;
  `textTruncation` needs a fixed or fill width; mixed text is read with
  `getStyledTextSegments`; nodes from earlier chunks are found with
  `getNodeByIdAsync`. Each is a Phase 0 smoke item.
- **Which properties count.** The loss ledger (§ 6) covers computed properties
  whose value differs from the property's initial value or the value it
  inherits, plus the properties this section maps. Browser defaults that
  change nothing (`initial` values) are not limits; the ignored list is
  versioned with the plan format so it can be reviewed.

### 5.2 Flexbox → auto layout

| CSS | Figma | |
|---|---|---|
| `display: flex`, `flex-direction: row` / `column` | `layoutMode` HORIZONTAL / VERTICAL | maps |
| `row-reverse`, `column-reverse` | children added in visual order | approximates (the diff maps reordering back to the reversed DOM order). `justify-content` follows the reversed direction: `flex-start` packs to the far edge |
| main-axis gap: `column-gap` in a row, `row-gap` in a column | `itemSpacing` | maps |
| `flex-wrap: wrap` + the cross-axis gap | `layoutWrap` WRAP + `counterAxisSpacing` | maps (confirmed in Phase 0) |
| `padding` (four sides) | `paddingTop/Right/Bottom/Left` | maps |
| `justify-content`: start / center / end / space-between | `primaryAxisAlignItems` MIN / CENTER / MAX / SPACE_BETWEEN | maps |
| `justify-content`: space-around / space-evenly | MIN with computed spacing | approximates |
| `align-items`: start / center / end / baseline / stretch | `counterAxisAlignItems` MIN / CENTER / MAX / BASELINE; stretch as each child's counter-axis sizing FILL | maps (baseline confirmed in Phase 0, through nested frames too) |
| `align-self` other than auto / stretch | none | approximates: positioned by its parent's alignment; limit entry |
| equal positive `flex-grow` on the growing children, an effective `flex-basis` of 0, and no min or max size that clamps at the snapshot width | main-axis sizing FILL | maps |
| any other grow, shrink or basis combination | FIXED at the computed size | approximates at the snapshot width (CSS distributes free space from each item's basis; FILL shares it equally) |
| `order` | children added in visual order | approximates, as reverse |
| `min-/max-width`, `min-/max-height` | `minWidth` … `maxHeight` | maps |
| fixed width | FIXED | maps |
| `fit-content`, `max-content`, content-sized | HUG when the computed size equals the content size, else FIXED | approximates (CSS clamps to the available space; HUG does not) |
| margins | Figma has no margins: equal margins between blocks in normal flow fold into the parent's `itemSpacing` (inverse `ambiguous`, § 3); others, and margins on flex and grid items, become padding on a wrapper frame named `margin` | approximates; collapsing margins are resolved at the snapshot's computed positions. Phase 0's fixture got 3 wrappers for 74 elements. A **negative** margin freezes its parent: the children keep their places, the parent is not auto layout, and the margin is listed. (Phase 0 saw that a uniform one could become a negative `itemSpacing`. That is not built.) |

### 5.3 Grid → grid auto layout

| CSS | Figma | |
|---|---|---|
| `display: grid` with explicit tracks | `layoutMode` GRID, `gridColumnCount`/`gridRowCount` | maps |
| track `Npx` | FIXED | maps |
| track `1fr` (all fr tracks equal) | FLEX | maps (confirmed in Phase 0) |
| unequal `fr` weights (`1fr 2fr`) | FLEX with `value` as the weight (`{type: 'FLEX', value: 2}`) | maps (Phase 0: 1:2 tracks measured 384 and 768 px, as in Chrome) |
| `auto` that stretches: no `fr` track, default `justify-content` or `align-content` | FLEX; several share the space in their current proportions | maps for one track, approximates for several |
| `auto` beside an `fr` track, or packed | HUG | maps |
| `min-content`, `max-content` | HUG | approximates (CSS intrinsic sizing differs) |
| `minmax(a, b)` tracks | the computed size, FIXED | approximates |
| `repeat(auto-fit / auto-fill, minmax(…))` | the **computed** track count at the snapshot width, FLEX tracks; for `auto-fit`, not counting the empty tracks Chrome reports at 0 px | approximates: the count is frozen at that width; the limit says "reflows to N columns in CSS; fixed at 3 here" |
| `grid-column` / `grid-row` spans and lines | anchor index + span; spanning children set to Fill (Figma requires it) | maps (confirmed in Phase 0) |
| `grid-template-areas` | the same spans and anchors | maps; the area **names** are not kept in Figma |
| auto-placed children (no explicit position) | explicit anchors at the cells the browser chose | maps at the snapshot; a child added in Figma is placed by the designer, not by CSS |
| `grid-auto-flow: dense`, `column` | explicit anchors at computed positions | approximates |
| named lines, `subgrid`, masonry | explicit anchors; subgrid children are anchored in the parent grid's frame | does not map as such |
| `gap` | row and column gap | maps, with its variable |

### 5.4 Paint, borders, effects, text

| CSS | Figma | |
|---|---|---|
| `background-color` | SOLID fill | maps |
| `linear-gradient` / `radial-gradient` / `conic-gradient` | GRADIENT_LINEAR / RADIAL / ANGULAR | maps; colours outside sRGB are converted; repeating gradients and hard colour stops at equal positions approximate |
| `background-image: url(…)` | IMAGE fill via `upload_assets`; `background-size: cover/contain` → FILL/FIT | maps; `background-position` offsets and `background-repeat` approximate |
| several backgrounds | several fills, in paint order (CSS paints the first layer on top; Figma paints the **last** fill on top, so the order is reversed) | maps (confirmed in Phase 0) |
| uniform `border` | stroke, `strokeAlign` INSIDE | maps |
| per-side border widths | `strokeTopWeight` … | maps; per-side **colours** do not map (one stroke paint): the dominant side's colour, limit entry |
| `border-style: dashed` | `dashPattern`; Chrome draws dashes of 3× and gaps of 2× the width below 3 px, 2× and 1× from 3 px | approximates (the phase at corners differs); dotted, double, groove, ridge, inset, outset do not map |
| `border-radius` in px per corner | `topLeftRadius` … | maps; percentages are converted at the computed size. On a square layer that gives the same corners and nothing is listed; on any other layer, and for elliptical radii (`a / b`), the corners become circular (approximates) |
| `box-shadow` (incl. inset, spread, several) | DROP_SHADOW / INNER_SHADOW effects | maps |
| `filter: blur()` / `backdrop-filter: blur()` | LAYER_BLUR / BACKGROUND_BLUR | maps; other filter functions do not map |
| `opacity`, `mix-blend-mode` | `opacity`, `blendMode` | maps |
| `overflow: hidden / clip` | `clipsContent` | maps; scroll containers keep their clipped size and say so |
| `outline` | an extra outside stroke on a wrapper, named `outline` | approximates (outline does not take layout space in CSS; nor does it here); dashes as for borders |
| `outline-offset` (common in `:focus-visible` rings) | none: the stroke sits on the wrapper's edge | does not map |
| colours outside sRGB (`oklch()`, `oklab()`, `color(display-p3 …)`) | the sRGB value the browser computes | approximates when clipped; the limit gives the authored colour |
| percentage and viewport widths (`50%`, `50vw`) | FILL when it equals the parent's free space, else FIXED at the computed size | approximates |
| `transform`, `rotate` | `rotation` for a pure rotate, with the layers inside it at their own size; anything else is baked into the computed box | approximates; skew and 3D do not map |
| `position: absolute` in a flex or grid parent | child `layoutPositioning` ABSOLUTE at its computed offset | approximates: Figma constraints are not CSS insets; the offset is frozen |
| `position: fixed / sticky` | absolute at the snapshot's position | approximates |
| `z-index` / stacking contexts | layer order from the browser's paint order | maps for the snapshot; a limit names the `z-index` when it changed the order |
| `clip-path`, `mask` | not built in Phase 1: the layer is drawn unclipped | does not map |
| font family, weight, style | `fontName` after `loadFontAsync` | maps when Figma has the font; § 6 for when it does not |
| `font-size`, `line-height` in px, `letter-spacing` | same, in px | maps |
| unitless `line-height` (`1.5`) | px at the computed size | approximates (the ratio does not follow a font-size change; inverse not exact) |
| `line-height: normal` | AUTO | approximates (the font's metrics decide both, differently) |
| `text-align`, `text-transform`, `text-decoration` | `textAlignHorizontal`, `textCase`, `textDecoration` | maps; decoration colour, style and thickness approximate |
| `text-overflow: ellipsis` + one line | `textTruncation` ENDING, `maxLines` 1 | maps; `-webkit-line-clamp` → `maxLines` (confirmed in Phase 0). Both need `textAutoResize` HEIGHT: with NONE, `maxLines` is ignored |
| inline runs (`<strong>`, `<a>`, spans) inside one text block | one TEXT node with range styles | maps |
| `text-shadow` on a whole text block | DROP_SHADOW effect on the text node | approximates (confirmed in Phase 0); on part of a text run it does not map |
| `writing-mode`, `font-variant-*`, OpenType features, `hyphens` | none | does not map |
| `transition`, `animation` | none | does not map (§ 6). A finished animation keeps its last frame; a running one is left out of the reading, so no random frame is captured |

### 5.5 Custom properties → variables

- A layer property is bound to a variable **only when the snapshot's
  provenance says its declared value was `var(--x)`** (directly or through a
  shorthand; in `border: 1px solid var(--line)` the one `var()` feeds the
  longhand of its own type, here the colour). A computed colour that merely equals a token's value is not
  bound; that guess is exactly what a designer cannot see through.
- **Identity is the declaration, not the name.** The same custom property can
  hold different values in different scopes (`:root` and `.dark`, or a
  component that overrides `--gap`). A variable is keyed by its
  **declaration id**: the stylesheet, the rule's ordinal in it and the property
  name, so a rule matched through two branches of its selector is one variable. Distinct declarations stay distinct
  variables even when their values are equal today, so changing one Figma
  variable never edits two unrelated declarations. Declarations of one name
  that differ only by a theme switch the state graph knows (`.dark`,
  `prefers-color-scheme`) become **modes** of one variable (Pro). Any other
  scoped override is a variable of its own, named with its selector.
- **Inherited values.** Text colour and font family are usually inherited. A
  text node binds to a variable when the snapshot's provenance says its
  inherited value came from a `var()` declaration on an ancestor; the inverse
  names that ancestor's declaration, and a change is reported against it with
  the count of elements that inherit it. Without that provenance the value is
  unbound and listed.
- Variables go in the export's own collection (§ 3), named from the property
  (`--color-primary` → `color/primary`, so Figma groups by `/`). Two distinct
  declarations of one name both get their declaring selector appended
  (`space/gap · _card`). Figma refuses `.`, `{` and `}` in variable names, so
  those become `_`; the exact selector goes in the description. Types: COLOR
  for colours and FLOAT for lengths in px. Phase 1 binds fills, strokes, gaps and
  paddings. A variable anywhere else (a radius, a font size, a font family, a
  length in rem) keeps its value and is listed.
- `var(--a)` whose value is `var(--b)` → a variable **alias**.
- Values with `calc()`, `clamp()`, `min()`, `max()`, `color-mix()`, or
  relative units that do not resolve to px are **not** turned into variables;
  the computed value is used and listed as a limit.
- **Modes.** When the state graph (Pro) found a theme dimension
  (`prefers-color-scheme`, a `data-theme` or `.dark` class), each value is a
  mode. A single snapshot (free, § 10) has one mode: the one it was taken in.
- **Existing variables in the destination file are never changed.** A match
  by name and type is not proof that it means the same thing, so Phase 1 always
  creates agnt's own collection and does not look for matches. Phase 3: the
  export dialog lists the matches it found, with differing values beside them,
  and the user chooses per match.

### 5.6 Components and variants (Pro)

- A design-library **family** → a Figma **component set**. Its style
  **variants** → a `Variant` property whose values are the library's variant
  names.
- The CSS state graph's **dimensions** → further variant properties
  (`State` = default / hover / focus-visible / disabled …, one property per
  independent dimension). Only evidence records with `render: pure` or
  `impure: <reason>` become variants; `not_rendered` states are listed on the
  component's description and the notes frame, with the state graph's reason.
- Each variant's layers come from that evidence record's computed longhands,
  so a hover variant differs from default exactly where the CSS differs.
- **Budget**: the state graph already caps rendered states per family; the
  Figma export adds no states it did not render. A family over 64 variants
  exports its first 64 by the state graph's order and lists the rest.
- **Cap.** "Every state the CSS defines" means every state the state graph
  rendered, up to the variant cap; the rest are listed, never dropped quietly.
- Pages of the site file use **instances** of these components where the crawl
  matched an element to a family variant; elsewhere plain frames. An instance
  that differs from its master in more than text is exported as a detached
  frame with a limit entry, not as a silently overridden instance.
- **Reading instances back.** The read script records, per instance, its
  main component, its variant properties and its overrides. A change on the
  master is reported once, on the component. A change on one instance is a
  local override, reported against that page's element. A changed variant
  property ("State=Hover" became "State=Disabled") is reported as "this
  element should be in another state", not as a list of style changes. A
  detached instance is reported as detached.

### 5.7 Breakpoints and pages (Pro)

- One Figma page per route template (`coverage.Template`); one top-level frame
  per breakpoint width the crawl rendered, side by side, named
  `<route> · <breakpoint> <width>px`.
- Media and container queries are **not** carried as Figma behaviour: each
  frame is the computed layout at its width. The frames' names and the notes
  frame say which rules switch between them.

## 6. Limits: stated, never silent

Every approximation and every value that does not map produces a limit entry
`{snapshotNode, property, cssValue, what we did, why}`. They appear:

- in `limits.json`;
- on a frame named **agnt: what did not map**, placed beside the export in
  Figma, one line per entry grouped by node, so a designer sees it without
  agnt;
- in the node's note (an annotation, § 5.1), when annotations can be set;
- in the export result the AI gets, counted ("14 values approximated on 6
  layers, 2 did not map").

The limits a user will meet most often, stated here so the docs can repeat
them:

- **Fonts.** A web font that Figma does not have (a self-hosted or licensed
  `@font-face` family, or a variable-font axis Figma does not expose) cannot be
  loaded by `loadFontAsync`. The layer uses the next family of its
  `font-family` list that Figma has, and Inter last, at the nearest weight. The
  layer and the notes frame name the missing family. In Phase 2 the read-back
  treats that layer's font as "not compared", so a substitution is never reported as a
  designer's change. A substituted font also changes line wrapping and so the
  size of the text node and of every HUG ancestor. After the build, a layer it
  could have moved is listed on its own, as probably moved by the font, and only
  when it did move. The pixel comparison in Phase 0 and Phase 1 masks all text. Fix: install the font in Figma (or the organisation's
  shared fonts) and re-export.
- **Pseudo-elements.** `::before` / `::after` with generated content become
  child layers named `::before` / `::after`, marked in their note as
  generated by CSS. One that only adds text to a line of text joins that text
  layer, because Figma cannot flow two text layers as one line, and is listed. A designer's edit to one comes back as a change to the
  rule's `content` or style, never as new markup. `::marker`, `::placeholder`,
  `::selection`, `::backdrop`, scrollbars and `::file-selector-button` do not
  map; `::placeholder` text is drawn as a text layer when the snapshot shows
  it.
- **Auto-placed and auto-repeat grids** are frozen at the snapshot width
  (§ 5.3). Figma's grid does not reflow track count with width.
- **Responsiveness** in general: one frame is one width (§ 5.7).
- **Interaction**: transitions, animations, `:hover` behaviour, scripts. A
  single export has the state the snapshot was taken in; Pro has the states as
  variants, not as prototype interactions.
- **Native form controls** (`<select>`, checkboxes, range inputs, date
  pickers) are a grey box of the right size in Phase 1. A picture of them could
  carry a typed value.
- **`<canvas>`, `<video>`, `<iframe>`, WebGL**: the same grey box, listed.

## 7. Round trip: reading edits back

1. **Baseline.** After finalisation (§ 3), the read script (below) reads every
   exported node and stores the result as `baseline.json`. An edit a designer
   makes before the baseline is taken becomes part of it and is never
   reported; the staging frame's name says "building — do not edit" until
   then, and the export result gives the baseline's time. Figma
   normalises some values on the way in (colour precision, line heights,
   track sizes); diffing against what Figma stored, not against the plan,
   keeps that normalisation from showing up as a designer's edit.
2. **Read.** The AI calls `get_metadata` on the export root for structure
   (ids, names, types, positions, sizes), and runs agnt's fixed **read script**
   through `use_figma`. For every node under the export root, mapped or new,
   it returns a fixed, versioned list (`agnt.figma.read/1`):
   - structure: parent id, ordered child ids, type, name, `visible`;
   - geometry: size, position, `rotation`, `clipsContent`, constraints;
   - layout: auto layout fields, sizing, `layoutPositioning`, grid tracks,
     and each child's grid anchor and span;
   - paint: fills (with image hashes), strokes and their weights and
     alignment, effects, corner radii, opacity, blend mode;
   - text: characters and range styles;
   - bindings: every bound variable, per field;
   - components: main component id, variant properties, overrides, detached;
   - annotations.
   It also returns the `agnt /` collection's variables with their values in
   each mode, so a token whose value changed is caught even though no layer's
   binding changed. Reads are chunked by subtree like builds, so each result
   stays a size the MCP client carries intact (§ 8). `get_design_context` is
   used only for its screenshot; its generated code is a React and Tailwind
   rendering of the design, not its property values, and is not diffed.
   Phase 0 settled that the read script is needed: `get_metadata` rounds sizes
   and has no styles, and `get_design_context` omits sizing modes, dash
   patterns and stored ids.
3. **Match.** Each read node is matched to its correspondence record (§ 3).
   Nodes under the export root with no record are **added**; recorded nodes
   that are gone are **removed**; a node whose parent changed is **moved**.
4. **Diff.** Changes fall in three classes:
   - **direct**: a property a designer can set was set (a fill, a gap, text,
     a sizing mode, a variable binding);
   - **derived**: a consequence of a direct change under auto layout (a
     sibling's position after a gap change, a HUG parent's size after a text
     change). Positions of auto layout children and HUG or FILL sizes are
     derived unless their sizing mode or constraints changed too. Derived
     changes are listed under the direct change they follow, not as requests;
   - **unresolved**: a change that is neither (a size changed under FIXED
     with no other edit), reported as observed.

   For each matched node, compare the read with the baseline. A
   property that is new (a stroke where there was none) is a change like any
   other, because the read covers the fixed list, not only what agnt wrote. A
   property outside the list is not compared. Every read-back carries a
   **coverage manifest**: per role, the fields compared, excluded and
   unavailable (for example: `vector` interior paths are not compared, only
   bounds, fills and the child count; substituted-font text compares
   characters but not metrics), so "no change" is always "no change within
   these fields".
   Numeric values compare within a stated tolerance (0.5 px for lengths, 1/255
   per colour channel); the tolerance is in the message so it is not hidden.
   Each change with an `exact` inverse is translated back to CSS (fill →
   `background-color`, `itemSpacing` → `gap`, a rebound variable →
   `var(--new)`, a `wrapper`'s padding → its element's margin), according to
   the node's role (§ 3), and carries the snapshot's provenance for that
   property: the rule, its source location, and how many other elements that
   rule styles. `ambiguous` and `none` changes are sent as described in § 3.
5. **Send.** The AI gets the Redesign board's message shape (§ 11, Q1):
   - the edited markup (the snapshot HTML with the changes applied, for
     reading, not for pasting);
   - the per-node diff, with property, old value, new value, and the
     provenance;
   - for **added** nodes, their properties and the provenance of the parent
     they were added to: a new layer has no rule of its own, and the message
     says so instead of inventing one;
   - the limits that apply to changed nodes ("this node's font was
     substituted; its font was not compared");
   - the snapshot hash and age, and whether the page has changed since.

**Variables on the way back.**

| Figma change | Reported as |
|---|---|
| A layer rebound to another variable from this export | `var(--other)` on that declaration: exact |
| A layer bound to a variable this export did not create (a library variable) | "bound to Figma variable X; no CSS declaration known": no rule claimed |
| A binding removed, literal value set | that element's property set to the literal, detached from `var(--x)`: exact |
| A variable's value changed (in a mode) | the declaration behind that variable and mode, with the count of elements using it: exact |
| An alias retargeted | the declaration whose value is `var(--a)` now points elsewhere: ambiguous if several declarations share the alias |

**What the round trip cannot tell.**
- A designer who deletes a layer and draws a look-alike gets "removed + added",
  not "changed".
- A placeholder box cannot carry a change back; the notes frame says which
  layers are placeholders.
- An approximated value (a frozen `auto-fit` track count, a FIXED size
  standing in for `flex-shrink`) comes back as a literal change; the message
  names the CSS that produced the original, so the AI can decide whether the
  designer meant the rule or the instance.
- Edits to a Pro component master propagate in Figma to every instance; the
  diff reports them once, on the component, with the rule's `shared` count,
  not once per instance.

## 8. Budgets

- **`use_figma` size.** The runner plus one plan chunk must fit in 50,000
  characters. Chunks are subtrees; a node over the budget alone (a huge SVG)
  is refused with its name. The read script is chunked the
  same way. Phase 0 measured about 850 bytes of plan and 600 bytes of read
  per node, and a hard limit of 64,000 bytes on a result, so start at 50 nodes
  a build chunk and 100 a read chunk, and check the byte size, not the count.
- **Access check first.** Before a build the AI calls `whoami`. A seat that
  cannot edit design files (Dev, View or Collab) gets a refusal that says what
  is needed (a Full seat and edit access), not a failed half-build. The first
  build call creates the staging frame; if the file refuses the write, nothing
  else is attempted.
- **The AI's context is a budget too.** Every chunk and every result passes
  through the AI client's context. Phase 0 records bytes per chunk and per
  result at 50, 200 and 1,000 nodes; a site estimate states AI-side bytes and
  round trips (each chunk is one agnt call plus one `use_figma` call) as well
  as Figma calls, so a run that would exhaust a session is split before it
  starts.
- **Call budget.** A single component is a handful of calls (upload, a few
  chunks, a baseline read). A whole-site export is estimated before it starts:
  `Figma calls = uploads + Σ over routes × breakpoints of (build chunks + read
  chunks) + component-set chunks + 2` (create and finish), with chunk sizes
  taken from the Phase 0 measurement; agnt record calls are local and not
  counted. The estimate is shown with the published limit for the seat
  `whoami` reported, and with the caveat that Figma does not say which write
  calls count (§ 11, Q9). When the estimate is over the daily allowance, agnt
  says so before the start and offers to split the export by route across
  days, each part resuming from `map.json`.
- **Interrupted runs.** A run that hits a rate limit or loses a result stops,
  and is resumed from `map.json` plus the stored results in § 3, so nothing
  is created twice. The notes frame is created **first**, saying "incomplete:
  building", and is marked complete by the last step, after the text and
  geometry check; a run that dies at any point therefore leaves a file
  that says it is incomplete.

## 9. Privacy and safety

- A Figma export sends the component's text, images and structure to Figma's
  servers under the user's account. The **Send to Figma** dialog says so and
  shows the snapshot. agnt never starts an export by itself, and the AI is told
  to use it only when the user asks, as with boards.
- The snapshot path already strips scripts and handlers. It must also blank
  form field values, and password fields always (§ 11, Q4). An export refuses
  a snapshot that still has a non-empty password value, in its markup or in
  any image it would upload that was rendered from a filled field.
- Reading back runs no Figma-supplied code in agnt: the read result is data,
  validated (types, sizes, node counts) before diffing, like the design
  library's page readings.
- **What an export owns.** The runner creates and changes only
  export-owned resources: the export's page (site file) or top-level frames,
  its notes frame, its own variable collection, `agnt/` text
  styles, and its component sets. It reads other resources only to list
  matches (§ 5.5) and never modifies a resource it did not create. A
  re-export follows § 3: it never overwrites an export a designer has edited.
- **What agnt cannot enforce.** The runner and read script are the only code
  agnt asks the AI to send to `use_figma`, and they contain no network calls.
  But the AI sends them, and agnt cannot see what it actually sent. The
  request tells the AI to send them unchanged; the runner returns its own
  version hash in every result, and agnt refuses a result whose hash it does
  not know. That catches an edited runner, not a malicious client; a user who
  does not trust their AI client should not give it Figma edit access.
- **Captured pixels.** agnt uploads only the page's own image files, never a
  screenshot, and the export dialog lists every image that will be uploaded.

## 10. Free and Pro

**Decided (user, 2026-12-18): Pro.**

- The **component library in Figma**: design-library families as component
  sets, their style variants and their state-graph states as variant
  properties (§ 5.6), and the library's variables with theme modes.
- The **site file**: every route template as a Figma page, every crawled
  breakpoint as a frame, instances of the library's components (§ 5.7).
- Read-back and diff on either of those.

Gates: `component_extract` for anything built from the design library or the
state graph; `whole_site` for the site file's crawl. A build without the
capability refuses loudly and says which capability it needs; it never falls
back to a smaller export without saying so.

**Proposal for the user: what stays free.** This follows the pattern already
set: one page's audits are free and the app-wide coverage map is Pro;
happy-path mocks are free and failure modes are Pro; the state graph is free
for one component on the current page and Pro app-wide.

| Free (proposal) | Pro (decided) |
|---|---|
| **One snapshotted component** to Figma, in the state it was snapshotted in: layers, names, auto layout (flex and grid), fills, strokes, effects, text, the custom properties it uses as variables (one mode; depends on § 11, Q3), the limits frame | Component library with variants and states; site file |
| **Read-back of that component**: the diff and the Redesign-shaped message | Read-back across the library and site file |
| | Theme modes, breakpoint frames, instances |

Why the free line sits there: a single component is what a developer hands a
designer to ask "make this better", and its round trip is the feature that
shows what agnt adds over Figma's own capture. Without it, nobody sees the
value of the Pro library. The state graph's free tier already renders one
component's states on the current page; whether those states may also go to
Figma as variants for free is a second question for the user (§ 14, B).
**Recommended:** yes, for that one component, because it matches the state
graph's existing free tier; the library of every family stays Pro.

## 11. Interface questions of the first draft

Phase 1 settled 2 to 5 with its own capture: every node has an id in the
snapshot, every value that came from `var()` keeps its declaration, form values
never enter the snapshot, and `::before` / `::after` are nodes of their own.
Question 1 belongs to Phase 2.

1. **Message shape.** What exactly does the Redesign board send back (field
   names, how a per-node diff names its node, how provenance is attached)? §
   7 reuses it verbatim; this spec does not define a second one.
2. **Node ids.** Does each snapshot node carry a stable id (attribute or side
   table) that survives the board's own edits? The Figma map keys on it.
3. **Declared values.** Does the provenance include, per property, the
   **declared** value (`var(--x)`, `calc(...)`) and the rule it came from, or
   only the matched rule list? Variable binding (§ 5.5) needs the declared
   value per property; without it, no layer is bound and the export says so.
4. **Form values.** Are input values, `<textarea>` contents and password
   fields blanked in the snapshot?
5. **Pseudo-elements.** Are `::before`/`::after` materialised as nodes in the
   snapshot (with their computed style), or only present through the inlined
   CSS? § 6 assumes they can be told apart from real elements.
6. **Figma plugin data.** Does `use_figma` support `setSharedPluginData`?
   (Its description rules out `setPluginData` only.) Phase 0 answers this; § 3
   works either way. **Answered: yes** (2026-12-19). Copies of a layer keep it.
7. **Where the export lives.** A new MCP tool (`figma_export`), or an action
   on an existing one (`design_library`, the board tools)? The board tools
   seem closest for the single component; `design_library` for the Pro paths.
8. **Fonts in the snapshot.** Does the snapshot record which `@font-face`
   files were actually used (family, weight, style, source URL)? The limits
   frame names a missing font more usefully with that.
9. **Figma call accounting.** Does `use_figma` count toward the per-seat call
   limits? The tools page exempts `generate_figma_design` only. Phase 0
   records what the probe's calls did to the count, if Figma shows it.
   **Still unknown** (2026-12-19): Figma shows no count.

## 12. Phases, named tests, done-when

All fixtures are synthetic (no private app data), in
`internal/figmaexport/testdata/` (Go) and `jstest/fixtures/figma/` (JS). Tests
that need a real Figma file cannot run in CI (they need the user's Figma
account); they are run by hand on a scratch file and their results are
recorded in the phase's report, like the state graph's S0 table. Every guard
is mutation-checked once.

### Phase 0: quality probe, and a build-or-reuse decision (no product code)

**Preconditions:** a scratch Figma file the user can edit (a Full seat on a
paid plan) and an AI client with the Figma remote MCP server connected. The
end-to-end checks below run as throwaway spike scripts kept in the probe
report, not as product code.

Send a synthetic snapshot through Figma's own HTML-to-Figma route, and try
the few Plugin API operations route B depends on, on a scratch file. The
result decides between routes A, B and C (§ 2), or stops the project.

- **Fixture** `testdata/probe/page.html`: three synthetic components on one
  page, so the counts mean something (at least 20 flex containers, 3 grids):
  - a pricing card: flex row header (space-between, gap), gradient
    background, two box shadows, a dashed border, a `::before` badge;
  - a feature grid: explicit `1fr 2fr` tracks, one spanning item, one
    `grid-template-areas` layout, and a `repeat(auto-fit, minmax(…))` list;
  - a form row: inputs, a button, inline text with a bold run, an inline SVG
    icon and an `<img>` as a data URI;
  - custom properties for colour and spacing (one aliased, one overridden in a
    `.dark` scope), one web font Figma lacks, and Inter;
  - an element with two backgrounds (a gradient over a colour), a
    `text-shadow`, a `z-index` that reorders siblings, and two variants of one
    button (for `combineAsVariants`).
- **Twin fixtures** `testdata/probe/twins/`: pairs of pages that render to
  the same pixels (pixel difference under 0.1% in Chrome, asserted before any
  route runs) but are built differently:
  - a card header as a flex row with `gap`, against the same header as a grid
    with margins on the children;
  - a badge drawn with `::before`, against a real `<span>`;
  - a hero image as `background-image`, against an `<img>` with
    `object-fit`;
  - a button wrapped in three nested `<div>`s, against a bare `<button>`;
  - a colour written as a custom property, against a literal value.
  For each pair, each route's Figma tree must differ where the markup
  differs and must match its own source node for node (the frame count,
  each layer's layout mode, which layers are text, image fills or variable
  bindings). A route that gives both twins the same tree fails the probe.
- **Route A runs**: `html_to_figma` on the whole document and with
  `cssSelector` on each component; `generate_figma_design` on the same page
  from a dev server, **if** the AI client exposes it (it is "select MCP clients
  only"; the Figma connector in Claude Code checked on 2026-12-18 listed
  `html_to_figma` and `use_figma` but not `generate_figma_design`). The probe
  records which were available.
- **Route B smoke test** through `use_figma`, each a yes/no with the error if
  no: `whoami` seat type; `create_new_file`; whether a Dev seat may run a
  read-only `use_figma` script; target a file by `fileKey`; create a frame with
  HORIZONTAL auto layout and FILL/HUG children; create a GRID with two FLEX
  tracks of unequal weight, a hug track, and a spanning child; a text node with
  a bold range; create a variable collection with two modes, bind a fill and a
  gap and a grid gap to variables; place an image uploaded with
  `upload_assets`; `createNodeFromSvg`; two components combined with
  `combineAsVariants`; a DROP_SHADOW on a text node; two fills, recording which
  end of the array paints on top; set an annotation; `setSharedPluginData`;
  return a result of 50, 200 and 1,000 nodes and check each arrives intact;
  `setBoundVariableForPaint` on a fill; FLOAT variables on opacity and line
  height; `getStyledTextSegments`; `textTruncation` with `maxLines`; whether
  `combineAsVariants` keeps the component ids; `getNodeByIdAsync` across
  calls.
  - **Mandatory** (route B fails without them): frames, auto layout, FILL and
    HUG, GRID with equal FLEX tracks and spans, text ranges, variables and
    paint bindings, uploaded images, `getNodeByIdAsync`, intact results at 200
    nodes.
  - **Optional** (a stated degradation if absent): unequal FLEX weights and
    hug tracks (FIXED instead, § 5.3), annotations (notes frame only),
    `setSharedPluginData` (marker recovery, § 3), a DROP_SHADOW on text
    (listed as not mapped).
  - **Account observations** (recorded, not pass or fail): seat type, Dev-seat
    reads, which tools the client exposes, whether calls counted.
- **Read**: `get_metadata`, `get_design_context`, `get_variable_defs`, and a
  `use_figma` read script on route A's output and on route B's smoke frame.
- **Scores** (recorded in `docs/research/2026-12-xx-figma-probe.md`):
  1. route A: the fraction of the fixture's flex containers that came back as
     auto layout with the right direction, gap and padding;
  2. route A: whether the grids came back as grid auto layout, with spans;
  3. route A: how layers are named;
  4. route A: whether any variable was created or bound (the docs say none);
  5. pixel difference between Figma's screenshot and Chrome's screenshot of
     the same HTML at the same size (`internal/snapshot/differ.go`), for
     route A and for the route B smoke frame;
  6. route A: whether each fixture element can be found among the output
     layers without guessing (route A's post-pass needs this);
  7. route A: what it did with the missing font, the `::before`, the SVG and
     the image;
  8. route B: every smoke-test item;
  9. route B: how many `wrapper` frames and frozen non-auto-layout parents the
     plan adds to the fixture, beside its total node count.
- **Optional benchmark:** if the user has the html.to.design plugin, import
  the same fixture with auto layout, variables and hover on, and score it with
  (1)–(7). It is the strongest importer the research found; without this run,
  § 13's comparison with it stays a documentation comparison.
- **End-to-end check.** Each candidate route must pass the same gates, on the
  card: it stays under the absolute pixel ceiling (below); an unchanged
  read-back gives zero differences; both twins of every pair produce trees
  that match their own markup (above); a renamed layer keeps its identity; a changed fill and a
  changed gap come back against the right declarations; an interrupted chunk
  recovers without duplicates. For route A this means its post-pass
  (renaming, variable binding, recording) is exercised too, not just the
  conversion.
- **Decision rule.**
  - **Route A** if (1) is at least 90%, (2) holds, (6) holds for every
    element, every twin pair comes out distinct and matching, and it passes the end-to-end check. The 90% is a judgement, not
    a derivation: below it, we expect the post-pass to rebuild much of the
    structure, and route B's known limits to be the better trade.
  - Otherwise **route B**, if the smoke test passes for frames, auto layout,
    grid, text ranges, variables and images, and it passes the end-to-end
    check.
  - **Route C** if route B fails only on limits a plugin does not have (code
    size, result size, plugin data).
  - **Stop and report to the user** if grid, variables or images cannot be
    created through any route, or if no route passes the end-to-end check.
    The spec is then rewritten around what can be.
- **Done when** the report exists with every score and the decision, and:
  - every § 5 row the probe contradicts is revised in this spec, with the
    revision noted in the report;
  - every *(P0 probe)* row has a result;
  - the pixel threshold for Phase 1 is written down. Comparisons use a fixed
    1280 px viewport at device scale 1, fonts and images settled, substituted
    text masked. The threshold is the lower of route A's measured difference
    plus 2 percentage points and an absolute ceiling of 3% of pixels (a
    proposal for the user to adjust), so a poor reference cannot set a lax
    bar. Without route A, the absolute ceiling alone applies;
  - the fixture is kept unchanged, so the decision is re-scored if
    `generate_figma_design` becomes available in the client; the report says
    which route A variants were measured.

**Result (2026-12-19): stopped for the user.**
[Report](../research/2026-12-19-figma-probe.md).
- Route A fails the twin gate and score 6. Route B passes the smoke test, all
  five twin pairs, the unchanged read-back, the edits and the interruption.
- Neither passes the 3% ceiling as written. `differ.go` allows no difference
  per channel, so one level of rounding in a gradient counts; the card scores
  62% on both routes.
- **Approved by the user afterwards (decision G):** a tolerance of 8 per
  channel, all text masked, and the 3% ceiling unchanged. Both routes then
  score about 2% on the card and 0.3% on the page. The gate was loosened with
  those numbers in hand, so passing it is weaker evidence than passing a gate
  fixed in advance. The text check in Phase 1 covers what the mask hides.

### Phase 1: one component, out (free, approved 2026-12-19)

Plan builder (JS, beside the snapshot), runner script, `map.json`,
`limits.json`, notes frame. Flex, paint, borders, effects, text, images, SVG.

**Grid auto layout and variable binding are built here too**, moved up from
Phase 3. Without them the grid twin and the `var()` twin would not come out
distinct from their partners, which decision E requires of every phase.
Phase 3 keeps the edits coming back, text styles, and choosing to bind to
variables already in the file. A scoped override (one name, two declarations)
makes two variables; theme modes stay Pro.

- `jstest/figma-plan.test.js`:
  `flex row maps to HORIZONTAL with gap and padding`,
  `space-evenly approximates and writes a limit`,
  `margins fold into itemSpacing when equal, else wrap`,
  `names prefer data-component, then id, then component class, never a utility`,
  `several backgrounds become fills in the paint order the probe recorded`,
  `per-side border colours approximate with the dominant colour`,
  `text runs become one TEXT node with range styles`,
  `every unmapped property in the fixture has a limit entry`.
- `internal/figmaexport/plan_test.go`: `TestPlan_ValidatesUntrustedInput`,
  `TestPlan_ChunksUnderUseFigmaLimit` (no chunk + runner over 50,000
  characters), `TestPlan_RefusesPasswordValue`.
- `jstest/figma-plan.test.js`, twins: every pair gives two different trees and
  each tree matches its own markup, from captures recorded in real Chrome.
  `TestE2E_Figma_TwinsStayDistinct` repeats it live in Chrome.
- `jstest/figma-capture.test.js`: a typed value, a password, a textarea, a
  selected option or editable text never appears in the snapshot.
- **Text check, in every export.** After the build, a step that changes no
  layer reads each text layer's characters (as a checksum), the font and size of
  every run, and its box, and every other layer's box. It stores its result on
  the notes frame like every other step. agnt compares them with the browser's:
  characters and font exactly, size within 0.01 px, positions and sizes within
  2 px. A difference is listed like any
  other limit. This covers what the pixel gate's text mask hides.
- Real-file check (manual, recorded) on the Phase 0 **pricing card and form
  row**: every flex container is auto layout, the screenshot difference is
  under the approved gate (decision G), the text check finds nothing that is
  not listed, and the notes frame lists exactly `limits.json`.
- `internal/figmaexport/record_test.go`:
  `TestRecord_RejectsUnknownRunnerHash`,
  `TestRecord_RejectsOutOfOrderChunk`,
  `TestRecord_RecoversLostResult`,
  `TestRecord_AmbiguousOwnershipStops`,
  `TestNext_SubstitutesRuntimeIds`, and `runner_js_runtime_test.go`, which runs the
  whole protocol against a fake of the Plugin API, including a lost result,
  an altered script and a duplicated layer.
- **Done when** all of the above pass and a user who has never seen agnt
  can open the Figma file and say what did not map without reading any file.

**Result (2026-12-19): built, and run on the scratch file.**

| | Pricing card | Form row | Grid twin | Team list | Tilted badge |
|---|---|---|---|---|---|
| Layers | 31 | 28 | 8 | 53, in two build steps | 13 |
| Images | none | 1 | none | 2 | none |
| Pixels over 8 levels, text masked | 2.08% | 0.28% | 0.07% | 0.31% | 1.53% |
| Text content, size and position | all within the limits, except the title in the replaced font: 18 px narrower, listed | all within the limits | all within the limits | all within the limits | all within the limits |
| Fonts | "Probe Display" replaced by Inter, listed | exact | exact | exact | exact |
| Notes frame | same entries as `limits.json` | same entries as `limits.json` | same entries as `limits.json` | same entries, shared ones grouped | same entries |

Also seen live: an altered script was refused before it ran; a step sent twice
returned its first result and built nothing; two image results handed back in
the wrong order were refused; the grid twin arrived as grid auto layout while its flex
partner is a horizontal one.

The live runs found five faults that no simulated test could have. Each now has
a test:

- current Chrome reports `flex-end` as `flow-end`, so a button sat at the top;
- `use_figma` reformats a script that contains a raw tag such as `<svg`, which
  broke its checksum, so scripts escape `<`;
- Figma turns a `HUG` grid track that is sent with a size into a `FIXED` one
  without an error. The size is no longer sent, and the build reports any track
  type Figma changed;
- a browser measures the upright rectangle around a rotated element, so text
  inside a tilted badge was checked against the wrong box and reported as
  moved. The capture now works out the box of everything inside a rotation, and
  the check expects the rectangle Figma reports. The tilted badge in the table
  has a label at another angle inside it. Figma returns it without a background,
  so its pixels were compared over the page's background color;
- Figma refuses a link to a text layer, and a replaced font is listed on one, so
  an export with a replaced font stopped at its notes. A text now links to the
  frame around it, and the simulated Figma refuses such a link too.

A model given only the notes frame and the page's picture named all seven
differences on the form row, but could not tell which layers they were on. Each
entry now quotes the text its layer shows, says which one it is when several
read the same ("2 of 5"), and links to the layer. Seen live on the grid twin and
the team list.

Discard was tried live after the first step ran and its result was lost, so agnt
had no Figma ids at all. With a designer's copy inside the unfinished build it
refused, named the copy and removed nothing. Once the copy was gone, the same
script removed both frames and the variable collection, and left the other 32
items on the page and the other 11 collections as they were.

All five components were built again with the scripts of this version. What Figma
returned is kept in `internal/figmaexport/testdata/gate/`, and two tests hold it
to the code: `TestFidelityGate` repeats the pixel and layer checks, and
`still gets the plan that was built in Figma` fails when the planner would now
build something else.

Not tested: a first-time user reading the notes frame, and an AI client other
than Claude Code passing the steps.

### Phase 2: one component, back (free, proposal)

Read script, matcher, differ, CSS translation, the Redesign-shaped message.

- `internal/figmaexport/diff_test.go` (recorded read fixtures, synthetic):
  `TestDiff_ChangedFillBecomesBackgroundColorWithRule`,
  `TestDiff_ApproximatedValueIsNotAChange`,
  `TestDiff_SubstitutedFontIsNotCompared`,
  `TestDiff_DuplicatedLayerIsAdded`,
  `TestDiff_RenamedLayerIsStillMatched`,
  `TestDiff_StaleSnapshotIsSaid`,
  `TestDiff_RejectsOversizedRead`,
  `TestDiff_BaselineNormalisationIsNotAChange`,
  `TestDiff_NewStrokeIsAChange`,
  `TestDiff_WrapperPaddingBecomesMargin`,
  `TestDiff_MergedTextRangeEditNamesItsElement`,
  `TestDiff_AddedLayerCarriesParentProvenanceOnly`,
  `TestDiff_SiblingShiftAfterGapIsDerived`,
  `TestDiff_CoverageManifestListsExcludedFields`.
- Real-file check: a designer-style edit script (change a colour, the gap, a
  text, add a layer, delete a layer) produces exactly five **direct** entries,
  with any derived changes listed under them. The three changes each name
  their rule and source location; the added layer names its parent's; the
  deleted one names the element. An immediate re-read with no edits produces
  none.
- **Done when** the message an AI receives for that edit is the same shape as
  a Redesign board's and an AI, given only that message, makes the matching
  code change on the fixture app.

### Phase 3: grid and variables (free, proposal)

Grid auto layout (§ 5.3), custom properties to variables with aliases (§ 5.5),
text styles from the snapshot's type.

- `internal/figmaexport/diff_test.go`:
  `TestDiff_ReboundVariableBecomesVarReference`,
  `TestDiff_ChangedTokenValueIsCaughtWithoutRebinding`.
- `jstest/figma-plan.test.js`: `explicit grid tracks map px→FIXED, fr→FLEX`,
  `auto-fit grid freezes track count and says so`,
  `spanning child is set to Fill`,
  `areas become anchors and spans; names kept in the note`,
  `only declared var() values bind`,
  `var to var becomes an alias`, `calc() is not a variable`,
  `one name with two scoped values is not one variable`,
  `existing destination variables are never written`.
- Real-file check: the Phase 0 feature grid exports as grid auto layout;
  variables bind to its gaps; moving the spanning item and changing a track
  in Figma come back as `grid-column` and `grid-template-columns` changes on
  the right rule (if Phase 0 found no unequal FLEX weights, a track edit on a
  FIXED-approximated track comes back as an observed change with the
  declaration it came from, not as an exact edit).
- **Done when** the whole Phase 0 fixture round-trips (out, a gap and a colour
  token changed in Figma, back) with the token change reported as a custom
  property change, not a literal, and the grid edits reported as above.

### Phase 4: component library (Pro)

Families → component sets, variants and state-graph states (§ 5.6), theme
modes, `component_extract` gate.

- `internal/figmaexport/library_test.go`:
  `TestLibrary_FamilyBecomesComponentSet`,
  `TestLibrary_StateDimensionsBecomeVariantProperties`,
  `TestLibrary_NotRenderedStatesAreListedNotBuilt`,
  `TestLibrary_VariantCapIsLoud`,
  `TestLibrary_RefusesWithoutComponentExtract` (mutation-checked).
- `internal/figmaexport/diff_test.go`:
  `TestDiff_MasterChangeReportedOnce`,
  `TestDiff_LocalInstanceOverrideIsItsElement`,
  `TestDiff_VariantSwitchIsAStateChangeNotStyles`,
  `TestDiff_DetachedInstanceIsExplicit`,
  `TestDiff_ThemeModeValueChangeNamesItsScope`.
- Real-file check: a page with two instances of one button, one local
  override and one master edit reads back as exactly one component change and
  one element change.
- **Done when** the state graph's synthetic Harbor fixture exports with one
  component set per family, every rendered state as a variant up to the cap,
  every skipped or capped state listed, and editing a hover variant in Figma reads back as a change
  to the `:hover` rule with its `shared` count.

### Phase 5: site file (Pro)

Pages per route template, frames per breakpoint, instances, call budget and
resume (§ 8), `whole_site` gate.

- `TestSite_PagePerTemplateFramePerBreakpoint`,
  `TestSite_InstanceOnlyWhenOnlyTextDiffers`,
  `TestSite_BudgetEstimateBeforeStart`,
  `TestSite_ResumeFromMapAfterRateLimit`,
  `TestSite_IncompleteIsLabelledInFigma`,
  `TestSite_RefusesWithoutWholeSite`.
- `TestSite_OverAllowanceOffersSplit`,
  `TestSite_ReexportKeepsEditedPrevious`.
- Real-file check: the three-route app below on a scratch file, with one
  route edited by hand between two exports.
- **Done when** a synthetic three-route app exports, is interrupted by an
  injected rate-limit error, resumes, and ends with a file whose notes frame
  and `limits.json` agree; and a re-export after a hand edit keeps the edited
  copy and says so.

## 13. Positioning

From the research ([design editors](../research/2026-12-18-design-editors.md)):

- **Others are ahead at getting a page into Figma.** html.to.design's free
  features list import with auto layout, text and colour styles, local
  variables, several viewports, light and dark themes, and hover effects as
  components with variants
  ([free features](https://html.to.design/docs/free-features)). Figma's own `html_to_figma` and
  `generate_figma_design`, Builder's HTML-to-Figma plugin, Anima's Copy to
  Figma and Magic Patterns' export all put layers into Figma. On layer quality
  they are the bar to meet. Phase 0 measures Figma's own conversion, and
  html.to.design only if the user runs the optional benchmark; otherwise the
  comparison with it is from documentation. If route A wins, we build on
  Figma's conversion and say so.
- **Adoption risk.** Writing needs a Full seat on a paid Figma plan (§ 0).
  Developers who hold only a Dev seat, and Starter users, cannot export. The
  feature is for teams that already pay for designers in Figma; that is a
  smaller audience than agnt's free on-page tools, and the Pro line reflects
  it. CSS-native canvases (Penpot, Paper) would avoid the CSS-to-Figma loss
  but are not where most designers work; they are not planned.
- **None of them documents this way back.** Component-level bridges exist:
  Code Connect maps Figma components to code components, and Anima, Builder
  and UXPin Merge tie components to code. We found no tool that ties each
  Figma **layer property** to the CSS declaration and source line it came
  from, or returns a designer's Figma edit to the AI as a change to that
  declaration, with what did not survive the trip stated. That is the claim. Pro adds component variants for the
  states the CSS state graph found and rendered (up to the cap, § 5.6), not
  only hover. It is a claim about traceability,
  not about prettier layers.
- **A stricter variable rule.** html.to.design creates variables from values
  it detects; its docs do not say whether it reads CSS custom properties.
  This spec binds a variable only where the snapshot proves the code used
  `var(--x)` (§ 5.5). Fewer bindings, but each one names its declaration.
- **Tools that edit code visually keep designers out of Figma.** Onlook,
  Stagewise, Builder Fusion, Subframe, Webflow and Framer all do this. This
  feature is for teams whose designers stay in Figma. It does not compete
  with those tools, and the research says where they are ahead.

## 14. Questions for the user

A–H are answered under Decisions at the top. None is open for Phase 1.

## Non-goals

- Figma → new code without a snapshot (Figma's `get_design_context` and Code
  Connect already do this).
- Prototype interactions, animations, Smart Animate.
- Keeping a Figma file in live sync with the app. Each export is a snapshot;
  re-export is explicit.
- Simplifying the DOM (collapsing wrappers) for nicer layers.
