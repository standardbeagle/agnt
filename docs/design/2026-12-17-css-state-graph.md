# CSS state graph: every look a component can take

Status: spec, revised 2026-12-17 after review round 1. Nothing here is built. Owner: the design library (Pro `component_extract`) and the app-centric crawl (`docs/design/2026-12-17-app-centric-crawl.md`).

## The idea

A CSS selector is a condition on an element's state: its classes, attributes and pseudo-classes, its ancestors and siblings, and the media, container and theme context around it. So a component's stylesheet already encodes the component's state space.

agnt does four things with that:

1. Reads the state space out of the CSS.
2. Builds a graph: a node is one combination of state values, an edge toggles one value.
3. Renders the states worth rendering.
4. Reports what only this view shows: rules that never take effect, states that look the same when a rule says they should differ, states that break accessibility, and values that appear in a single state.

The output is a **variant matrix per component, taken from the real CSS**. Nobody has to write stories for it.

Three rules hold everywhere in this spec:

- **Say what was skipped.** Every report counts what it did not render, and why.
- **Never touch the user's browser or real data.** Rendering happens only in a disposable headless browser context (§ 3).
- **Claim only what the evidence proves.** A finding is made only with a counterfactual pair of renders that shows it (§ 6). Weaker evidence is listed as "possible", never as a finding.

## What exists today (verified 2026-12-17)

| Fact | Where |
|---|---|
| **Component families.** The design library groups elements by kind plus a structural fingerprint (tag, role, first 8 children, input type), then into variants by computed style. | `internal/proxy/scripts/design-lib.js:301-319` (`structure`), `:530-537` (family and variant keys) |
| **Variant style fields.** There are 9: bg, bg_image, color, border, radius, padding, font, shadow, and height for controls. There is **no outline, opacity, cursor or transform**, so a focus ring drawn with `outline` is invisible today. | `design-lib.js:322-333` (`styleOf`) |
| **Forced states.** The crawl forces `:hover` and `:focus` through CDP `CSS.forcePseudoState` on at most 24 controls per page (buttons, links and inputs), and keeps a state's style only when it differs from base. | `internal/daemon/designlib.go:749-820` (`readStates`, `readDesignControl`, `maxChecks = 24`) |
| **Kept state keys.** Only hover and focus are kept. Every other key is dropped when the observation is cleaned. | `internal/coverage/designlib/obs.go:328-333` |
| **Variant record.** It carries `States map[string]Style`, `Contrast` and screenshots. | `internal/coverage/designlib/summary.go:51-66` |
| **Contrast.** WCAG contrast is computed for two opaque hex colours. | `summary.go:759-777` |
| **Stylesheet walk.** Stylesheets are read through CSSOM `cssRules`, recursing into nested rules. Cross-origin sheets throw and are skipped **silently**. | `design-lib.js:435-445` |
| **The crawl's headless browser.** It is its own Chrome session, not the user's browser. It already intercepts requests with the CDP Fetch domain, though today only document requests. | `internal/daemon/designlib.go:531` (`chromedp.NewSession`), `:822-847` (`guardNavigation`) |
| **Editor state scopes.** The on-page editor has base, `:hover`, `:focus-visible`, `:active`, this-window max and min width, and the page's own `@media` breakpoints. It looks up the authored rule for a state scope. | `internal/proxy/scripts/style-editor.js:2689-2694`, `:1999-2015` |
| **Pixel differ.** It supports ignore regions, with a default threshold of 1%. | `internal/snapshot/differ.go:11-26` |
| **Licence capabilities.** `whole_site` and `component_extract`. | `internal/license/gate.go:18,23` |
| **The crawl spec.** State identification (beacon, then adapter, then route and DOM), bindings, audit classes and CI exit codes. | `docs/design/2026-12-17-app-centric-crawl.md` §2, §4, §7, §8 |

**CDP facts this design relies on.** These come from the protocol docs and Blink source; the research was done by agy.

- **`CSS.forcePseudoState`** accepts these pseudo-classes:
  - `active`, `hover`, `focus`, `focus-visible`, `focus-within`;
  - `target`, `target-current`;
  - `enabled`, `disabled`, `valid`, `invalid`, `user-valid`, `user-invalid`, `required`, `optional`, `read-only`, `read-write`, `in-range`, `out-of-range`;
  - `visited`, `checked`, `indeterminate`, `placeholder-shown`, `autofill`, `link`, `open`;
  - `buffering`, `stalled`.

  Its behaviour:
  - Forcing affects **only the forced element**. The exception is `focus` and `focus-within`, which make ancestors match `:focus-within`. Forced `:hover` does **not** hover a node's ancestors.
  - It works inside shadow roots.
  - It is cleared by `[]`, by removing the node, by `CSS.disable`, or by a root-frame navigation.

  Sources: [CDP forcePseudoState](https://chromedevtools.github.io/devtools-protocol/tot/CSS/#method-forcePseudoState), [Blink inspector_css_agent.cc](https://chromium.googlesource.com/chromium/src/+/HEAD/third_party/blink/renderer/core/inspector/inspector_css_agent.cc), [selector_checker.cc](https://chromium.googlesource.com/chromium/src/+/HEAD/third_party/blink/renderer/core/css/selector_checker.cc).
- **`CSS.getMatchedStylesForNode`** returns `matchedCSSRules`. Each entry has `matchingSelectors` (the indexes into the rule's selector list that matched) and the rule's `media`, `containerQueries`, `supports`, `layers`, `scopes` and `nestingSelectors`. It also returns `inherited` and `pseudoElements`. Source: [CDP getMatchedStylesForNode](https://chromedevtools.github.io/devtools-protocol/tot/CSS/#method-getMatchedStylesForNode). This spec does **not** rely on the order of `matchedCSSRules`; see § 6.3.
- **Tailwind state variants** are documented:
  - `hover:`, `focus-visible:`, `aria-*:`, `data-*:`, `data-[...]:`;
  - `group-*` and `peer-*`, including named groups and peers and v4 `group-has-*`;
  - `dark:` and `@container`/`@sm:`. These are built into v4; v3 needs a plugin.

  In v4, `hover:` is wrapped in `@media (hover: hover)`. Sources: [v4 states](https://tailwindcss.com/docs/hover-focus-and-other-states), [v4 dark mode](https://tailwindcss.com/docs/dark-mode), [v4 responsive and container](https://tailwindcss.com/docs/responsive-design), [v3 states](https://v3.tailwindcss.com/docs/hover-focus-and-other-states).

## 1. Model

**Component.** A design-library family: its family fingerprint (`design-lib.js:533`), its variants, and its example elements. Each example has an **example identity**: the route template, persona and fixture it was captured under (the crawl's TargetKey fields) plus a stable selector. This lets CI and the editor find it again. The matrix is per family. Each node records which variant its base came from.

**Dimension.** Something the component's look depends on.

| Field | Meaning |
|---|---|
| `id` | Canonical id: anchor, then kind, then the name, normalised. For example, `self.class.btn--primary` or `ancestor(.group).pseudo.hover`. |
| `kind` | One of `class`, `attr`, `attr-present`, `pseudo` (forceable only), `context` (an ancestor or sibling condition), `media` (prefers-*, forced-colors, `hover`/`pointer` media, width range) or `container` (container width range). |
| `values` | `off\|on`, or the attribute values named by rules. |
| `anchor` | `self`, `ancestor(<stable selector>)` or `sibling(<stable selector>, adjacent\|general)`. |
| `source` | The rules that introduced it. |
| `confidence` | `high`, `medium`, `global` or `low` (§ 2). |

**Exclusive group.** A set of dimensions that cannot hold at once. Each group comes only from:

1. **Same attribute, different values.** `[data-state=open]` and `[data-state=closed]` cannot both hold. This is certain.
2. **An exhaustive model binding.** The crawl bindings mark a machine's binding of a dimension as exhaustive (§ 4). Values bound to different states of that machine are then exclusive.
3. **A project declaration** in `.agnt.kdl`: `design-library { exclusive "btn--sm" "btn--md" "btn--lg" }`.

Naming alone (BEM `--sm`/`--md`/`--lg`) is reported as "probably exclusive (naming)", but it is not used to prune states. Guessing wrong would hide real states, and that error is worse than a few redundant renders. Rule-targeted renders never stack two values of the same naming family on one element unless the selector itself names both (§ 4).

**Assignment** is one value for every dimension. A **node** is an assignment that agnt rendered. An **edge** joins two nodes that differ in exactly one dimension. An assignment is serialised canonically: dimensions sorted by id, then `id=value` pairs. Its hash is the node's id.

**Node record** (a new `StateGraph` record, versioned `designlib.states/1`):

- The assignment.
- `example`: the example identity it was rendered on.
- `matched`: from `CSS.getMatchedStylesForNode`, the rule ids, each with the selector index that matched and its at-rule context.
- `style`: computed longhands for the tracked property set. This is the existing set plus outline-*, opacity, cursor, transform, text-decoration, visibility, pointer-events, and width/height (§ 3).
- `shot`: the screenshot with its padded rect (§ 3).
- `contrast`, `target`, `tokens`.
- `reachable`: one of `observed`, `model`, `unknown`, `not-in-model`. Each comes with its evidence (§ 4).
- `render`: `pure`, `impure: <reason>` or `not_rendered: <reason>`.

The new record sits **beside** today's hover/focus `States` map. It does not replace it, because the existing crawl output (`obs.go:328-333`) keeps working unchanged. The design library's view reads either one. The hover and focus capture in `readStates` becomes the first two pseudo dimensions once S2 ships, and its 24-control cap gives way to the § 4 budget.

## 2. Extraction: from stylesheets to dimensions

**One stylesheet pipeline.** It runs in the disposable render context (§ 3) and uses the browser's own CSS parser. agnt never parses CSS text itself.

1. **Collect sheets.** Enumerate the page's stylesheets with CDP `CSS.styleSheetAdded`, which also reports constructed (adopted) sheets and sheets inside shadow roots. Record each sheet's origin and owner: document, shadow root host, or adopted.
2. **Read rules.**
   - **Same-origin and constructed sheets:** walk CSSOM `cssRules` recursively, through `@media`, `@container`, `@supports`, `@layer`, `@scope` and nested style rules.
   - **Cross-origin sheets**, where CSSOM throws: fetch the text with CDP `CSS.getStyleSheetText`, load it into a new `CSSStyleSheet()` with `replaceSync` (the browser parses it), and walk that sheet the same way. `replaceSync` ignores `@import`, so an imported sheet is reported through its own `styleSheetAdded` event, or listed as unread.
   - A sheet that can't be read either way is **listed as unread** in the report, with its URL. Today it is skipped silently.
3. **Resolve nesting.** A nested style rule's selector is made absolute the way the CSS Nesting spec defines `&`: each `&` is replaced by `:is(<parent's absolute selector>)`, and a rule with no `&` is treated as a descendant of the parent. CDP's `nestingSelectors` on matched rules is used as a cross-check in tests. A selector that can't be resolved (for example a parent with `@scope` limits) is recorded as **unresolved** and counted.
4. **Parse selectors.** Each absolute selector list is parsed with **parsel** (MIT, about 2.3 kB gzipped, [GitHub](https://github.com/LeaVerou/parsel)). It is vendored beside the other injected libraries, with its licence file. css-what (BSD-2, about 3.5 kB) was the alternative. No Go library exposes a selector AST: cascadia and ericchiang/css only offer matchers, and tdewolff/parse is a lexer.

**From a selector to dimensions, per family:**

1. **Index first.** Build an index from tag, class and attribute name to rules, using each selector's subject compound. Only rules whose subject names a tag, class or attribute the family's examples carry are considered, plus `*` and attribute-only subjects. That keeps the work linear in matching rules, not in stylesheet size.
2. **Split the subject compound into stable and state parts:**
   - **Stable** means the type selector, and classes and attributes carried by every example of the family. This needs at least 3 examples, or a model binding or `.agnt.kdl` declaration that says which classes are state. Below that, the family is **thin**: every class is a candidate state part, and every dimension the family gets is capped at `medium` confidence. That way a lone example's active class is not mistaken for a stable one.
   - **State** means every other class or attribute, and every forceable pseudo-class.
   - `:is()`, `:where()` and `:not()` are inspected rather than excluded. When their argument list contains only state parts (Tailwind v4 wraps variants in `:where`), they become an `any-of` (or, for `:not()`, a `none-of`) over those state parts. Over structural arguments (`:nth-child`, `:has()`, combinators inside), the selector is **structural**: recorded and counted, but not varied.
3. **Rebuild and test the candidate.** Remove the state parts, and re-parse the result with parsel.
   - **Unresolvable:** the result fails to parse, is empty, or is only `*` or a bare type selector while the original named a class (for example, `.is-active` alone, or `a:hover` reduced to `a`). The rule is recorded as **candidate unresolvable** and counted. It is not enumerated against every family.
   - **Applies:** otherwise the rule applies to the family when an example element `matches()` the rebuilt selector. The browser does the matching, not agnt.
4. **Ownership of standalone modifier selectors.** A selector whose only class is a modifier (`.btn--primary { … }`) has no stable part. It is attributed to a family only when that class was **observed on at least one example of this family and on no example of another family**, with `high` confidence. If the class was observed on several families, it gets `medium` and is shared. If it was never observed, it gets `low`, and its renders apply the class only to families whose examples share a class prefix (BEM block) with it. Those renders are marked "naming".
5. **Context parts.** State parts on ancestor or sibling compounds (`.dark .btn`, `.group:hover .x`, `.peer:checked ~ .x`) become `context` dimensions. Each is anchored on that compound's stable part, and keeps the combinator kind (`ancestor`, `sibling general`, `sibling adjacent`).
6. **At-rules.**
   - `@media` adds `media` dimensions: `prefers-color-scheme`, `prefers-reduced-motion`, `forced-colors`, `hover` and `pointer` media features (Tailwind v4's `@media (hover: hover)`), and width ranges.
   - `@container` adds `container` dimensions.
   - `@layer`, `@supports` and `@scope` are recorded on the rule, but are not dimensions.
7. **Merge.** The same canonical dimension id across rules is one dimension, and its values are the union of the values the rules name.

**Grouping confidence:**

| Confidence | When |
|---|---|
| `high` | The rule's stable part includes a class carried by every example of a non-thin family and by no other family. Or it is a standalone modifier owned as in step 4. |
| `medium` | The stable part is a class shared with other families (a shared base class). The family is thin. Or the modifier is observed on several families. |
| `global` | The stable part is only a type selector or `*`. Shown once, under "global states", not per component. |
| `low` | The rule applies only through an ancestor or sibling chain with no family class in the subject, or it is an unobserved modifier attributed by naming. |

Findings are made only on `high` and `medium`. `low` items are listed as "possible". The report's first line gives the share of `low` and `global` dimensions, so loose CSS is visible at a glance.

**Utility-first CSS (Tailwind and similar).** The state lives in the markup (`hover:bg-blue-600` is a class on the element), and Tailwind still emits a rule for it (`.hover\:bg-blue-600:hover`). The steps above handle it: the class is stable (on every instance) and `:hover` is the state part. Likewise:
- `group-hover:` becomes `ancestor(.group)`;
- `peer-checked:` becomes `sibling(.peer)`;
- `dark:` becomes `context(.dark)` or `media(prefers-color-scheme)`;
- v4's `:where()` wrapping falls under step 2;
- v4's `@media (hover: hover)` falls under step 6.

What isn't covered: a state that appears only in markup a template renders conditionally, such as a class bound in JSX that no crawled instance carried. That state has no rule on any visited instance, so it enters only as an **observed** node (§ 4). When the crawl's authoring step has read the source, it is reported as "classes in source not seen at run time". agnt doesn't guess it.

**JS-only states.** An inline style set by script, or a class toggled by script that has no stylesheet rule, is not in the CSS. It enters only as an **observed** look (§ 4). A script-toggled class that has a rule is extracted like any other, with reachability `unknown` until something shows it. The report keeps "styled but never seen" separate from "seen but not styled by any rule".

## 3. Rendering: a disposable context, never the user's page

**Where.** Rendering runs only in the crawl's headless Chrome (`designlib.go:531`). It runs in a **fresh, isolated browser context** (CDP `Target.createBrowserContext`) that is created for a render batch and disposed after it. The user's browser, and the session the crawl is walking, are never touched. Storage, cookies and caches written in the render context die with it.

**How the page gets there.**
- The render context loads the example's route under the example identity's persona and fixture. It uses the crawl's own setup (crawl spec §3): sign-in through dev-oidc and the seed hook. That needs the crawl's breakable mode when the route needs state.
- In guarded mode, it renders only examples whose route loads with no setup. Anything else is `not_rendered: needs setup`.

**Network is blocked during a render.** Before agnt makes any change, the CDP Fetch domain intercepts **every** request in the render context (all resource types, not only documents as `guardNavigation` does today), and fails it with `BlockedByClient`. Each blocked request marks the current render `impure: the page made a request`. The context is disposed afterwards, so nothing queued escapes. Requests are re-allowed only for the next fresh load.

**Freeze motion.**
- Inject `*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important}` into the render context.
- Set `Animation.setPlaybackRate(0)`.
- After each change, wait two animation frames plus `document.fonts.ready` before reading anything.

This way nothing is read mid-transition.

**In place, in the disposable page.** States are rendered on the example element itself. It is a disposable copy of the app, so there is no clone and no fidelity gap.

1. **Fidelity gate.** First, render the example with no change and compare its tracked style with the style the crawl recorded for it. A mismatch beyond the tracked fields marks every node of that example `impure: base differs` (for example, the app rendered differently on a fresh load), and none of its findings are made.
2. **Apply.**
   - `class` and `attr` values are set on the element.
   - `pseudo` values are forced with `CSS.forcePseudoState`. A `:focus-visible` render forces both `focus` and `focus-visible`, the pair a real keyboard focus produces.
   - **Context, anchored on an ancestor:** apply the anchor's state to the nearest existing ancestor that matches the anchor's stable part. That covers forced pseudo on `.group`, a class on `html` for `:root.dark`/`.dark`, and an attribute on an ancestor. If no such ancestor exists, the node is `not_rendered: needs ancestor <selector>`, which is also the evidence for § 6.1's "unmatched".
   - **Context, anchored on a sibling:** apply it to the nearest preceding sibling that matches. For `adjacent`, that must be the immediately preceding element sibling. If there is none, `not_rendered: needs sibling <selector>`.
   - **Media:**
     - `prefers-*`, `forced-colors`, and `hover`/`pointer` features use `Emulation.setEmulatedMedia`.
     - Widths use `Emulation.setDeviceMetricsOverride`.
     - Both apply page-wide, which is harmless in a disposable context. Media renders are batched: all states that need the same media and width render together.
   - **Container:** resize the element's nearest container of the right name (or nearest unnamed container) by setting its inline size. Then check the change didn't move the example out of the page's layout entirely. If it did, mark the node `impure: container resize`.
3. **Watch.** A `MutationObserver` on `document` (subtree, attributes, childList) is installed before the change. agnt records the mutations it makes itself; any other mutation within the settle window marks the node `impure: the app reacted`. The same applies to a blocked request, a `resize` or `change` event the app handles, or any console error.
4. **Read.**
   - The matched rules (`getMatchedStylesForNode`).
   - Computed longhands (`CSS.getComputedStyleForNode`).
   - A screenshot clipped to a **padded rect**. That is the element's border box, grown by the larger of 16 px or its outline width plus offset plus shadow spread, so outer focus rings and shadows are inside the shot.
5. **Reset between nodes.** Undo agnt's own changes, clear forced states, and reset emulation to the context's starting values, which were recorded when the context was created rather than assumed to be defaults. After any impure node, or every 50 nodes, the context reloads the route before continuing.

This rendering changes nothing outside the disposable context. The page's own reactions are detected and excluded from findings. They are never assumed absent.

**Live preview in the editor (user's browser, no CDP).** The editor can apply a node's `class` and `attr` values to the live element, through its existing Attach and undo machinery, which already restores reliably. Pseudo and context states are shown as the daemon's screenshot, labelled "rendered by agnt in a test browser". The editor never forces state in the user's page beyond what it already does today.

## 4. Which states to render

**Targets, deduplicated by canonical assignment:**

1. **Base**, one per variant.
2. **Rule-targeted.** For every rule with `high` or `medium` confidence, the smallest assignment that makes its state parts true, with everything else at base. When two rules target the same assignment, that is one render.
3. **Model-reachable.** When a statewalk machine is bound to the family, each model state's **tuple of bound values** is used as an assignment, combined with each `pseudo` dimension the component has. Only tuples come from the model. Values from different model states are never combined.
4. **Pairwise** over the remaining independent dimensions. This is a greedy covering array that excludes assignments breaking an exclusive group. Candidates are generated lazily, at most 2,000 per family, and pair storage is bounded by dimensions² × values².
5. **Observed looks.** Every look the crawl or a live session captured for the family is a node, even with no rule to explain it. No render is needed; the capture is the evidence.

**Budget.** At most 64 renders per family, 600 per crawl, and 8 widths per crawl (the page's breakpoints that some dimension uses). Allocation is deterministic:
- **The crawl budget** is split across families by the number of mandatory targets (steps 1–3), with at least 8 per family.
- **Within a family:**
  1. base;
  2. rule-targeted, ordered by confidence (`high` first), then by how many findings classes could apply (interactive pseudo states before others), then by rule source order;
  3. model-reachable;
  4. pairwise.
- **When even the mandatory targets exceed the family's share,** the cut falls at the end of that order.
- **The whole plan** is computed before rendering. Each skipped target is named, with its reason.

**The skipped report is exact.** For each family, it gives:
- the **raw product size**, the product of the dimensions' value counts;
- **infeasible**, excluded by exclusive groups;
- **considered**, steps 1–4 after deduplication;
- **rendered**;
- **not rendered**, by reason (budget, needs setup, needs ancestor or sibling, unresolved, impure);
- **pairs**, covered and total;
- **rules with no render**, named.

The check: considered = rendered + not rendered. Raw product = considered + (raw product − infeasible − considered, "not enumerated") + infeasible.

**`reachable` per node:**
- `observed`: the crawl or a live session captured this assignment, judging the element's classes and attributes in a capture. Observation wins over everything else.
- `model`: the assignment equals a bound model state's tuple, or that tuple plus pseudo dimensions.
- `not-in-model`: a model machine is bound **with an exhaustive binding for this dimension**, and no model state's tuple carries this value. This is a statement about the model, and § 6.1 words it that way.
- `unknown`: everything else. Most vanilla projects are mostly `unknown`, and the report says so first.

A binding is exhaustive only when the crawl bindings declare it (`"exhaustive": true` on the dimension's binding). Otherwise a value the binding doesn't mention stays `unknown`.

`:hover` and other pointer states are never inferred unreachable. A pointer does hover a disabled button. agnt applies no `pointer-events` of its own, so the computed `pointer-events:none` that some states carry is the app's own, and it is reported, not used to prune.

## 5. The graph and where it appears

Nodes are rendered or observed assignments. Each edge is a one-dimension toggle between two nodes. Edges whose endpoints match in tracked style and padded pixels are drawn faint.

- **Design library component page: a Matrix tab.** Dimensions are rows and columns, with screenshots. A graph view uses the same Mermaid renderer as the crawl's live state graph (crawl spec §6). A node shows its matched rules, its style diff from base, its reachability evidence and its findings.
- **MCP:** `design_library {action: "states", family, offset, limit}` returns the dimensions, nodes, edges, findings and skipped report, paged like the other design-library lists.
- **`DESIGN.md`:** a per-component **States** section lists the dimensions and the values the system uses.
- **The editor:** see § 3, live preview. Edits go through the existing Attach queue, with the node's assignment recorded in the message.

## 6. Findings, and what makes each true

Every finding needs:
- `high` or `medium` confidence;
- a `pure` render;
- a **counterfactual pair**: two pure renders of the same example that differ only in the dimension the finding is about, where the selector the finding names did match (`matchingSelectors`) in the render where it should.

Anything that misses one of these is listed under "possible", with the reason it misses.

### 6.1 CSS that never applies

- **Not represented in the model.** A model machine is bound with an exhaustive binding for the dimension. Every assignment that would satisfy the rule's state parts is `not-in-model`. No observation contradicts that. Wording:

  > "Rule `.btn.is-pending` styles a value (`is-pending`) the Button model's exhaustive binding never sets. Either the model lacks a state or the rule is left over."

  This is never called dead, and never a defect. It matches the crawl audit class in § 7.
- **Unmatched here.** The rule's own rule-targeted render is `not_rendered: needs ancestor|sibling <selector>`, or it rendered and the selector did not match. Wording:

  > "Rule `.card .btn:hover` matched nothing on the crawled pages: no `.btn` has a `.card` ancestor there."

  This is a fact about the crawled pages, not about the CSS.
- **Unused here.** The rule matched in its own render, but no capture saw that assignment. This is counted only.

### 6.2 States without a look of their own

- **No visible keyboard focus (possible WCAG 2.4.7 failure).** All of these must hold:
  - The element is keyboard-focusable in the render context: CDP's DOM reports it focusable and it is not disabled, inert or hidden. Being a button, link or input is not enough.
  - The pair base ↔ `focus`+`focus-visible` (forced together) shows:
    - computed `outline-style` none, or `outline-width` 0;
    - no difference in any tracked longhand;
    - no padded-rect pixel that differs by more than the anti-aliasing tolerance. The comparison counts differing pixels, not a percentage, and any 2×2 cluster of differing pixels is a difference.
  - An ancestor `:focus-within` rule does not change any ancestor inside the padded rect.

  It is worded "possible", because focus indicators drawn by script or outside the padded rect can't be ruled out.
- **Disabled looks like enabled (warning).** The pair base ↔ `:disabled` (or `[aria-disabled=true]`) shows no difference in colour, background, opacity, cursor or text-decoration, and none in pixels. It is a warning, because it may be a design choice.
- **A rule with no visible effect.** The pair (assignment without the rule's state part) ↔ (with it) shows the selector matched in the second render, and no tracked longhand or padded pixel differs. Wording:

  > "`.btn--primary:hover` matches but nothing you can see changes in that state."

### 6.3 Declarations without effect in a state

This is the honest version of "overridden".

- **Comparison.** For a matched rule R in a node, each property R declares is expanded to longhands with a **scratch element**. That is an empty element of the same tag, appended to the example's own parent in the render context (so `em`, `%` and `var()` resolve in the same context), and given R's declaration inline. Its computed longhands are what R alone would produce there. When the node's computed longhand differs from the scratch value for **every** longhand R sets, R's declaration has **no effect in this state**. The report says:

  > "In state `hover`, `.btn:hover`'s background has no effect."

  Inherited and layout-dependent properties (width, height, inset, margin with `auto`) are excluded and listed as "not compared". So are values the scratch element can't reproduce, such as `inherit` or `currentColor` chains that depend on the subject.
- **Naming the winner.** No winning rule is named from specificity or order alone. A winner is named only after a **removal experiment**: re-render the node with the candidate rule's declaration disabled through CDP `CSS.setStyleTexts`, in the disposable context. If R's value then appears, that candidate is the winner. This step is S4b. Until it ships, the finding lists the other matched rules that set the property as "candidates", unranked.

### 6.4 Accessibility per state

- **Contrast.** Measured only where the painted background is known:
  - the element's and its ancestors' backgrounds up to the first opaque one have no `background-image`, no `backdrop-filter` and no `mix-blend-mode`;
  - the element's effective opacity (the product up the tree) is 1.

  Other nodes are counted as "contrast not determinable". The threshold is 4.5:1, or 3:1 for large text from computed size and weight. A finding is made only when base passes and the state fails, so it is new information on top of the design library's base contrast report.
- **Target size (warning).** The element's rect is under 24×24 CSS px in a state where base meets that size. It is worded as "check WCAG 2.5.8's spacing and inline exceptions", because spacing isn't measured.
- **Forced colours.** Both renders of a pair are made with `forced-colors: active` emulated. When the pair differs in normal colours but not under forced colours (tracked style and pixels), the finding is:

  > "this state can't be told apart in forced-colours mode (emulated; real system colours may differ)."

### 6.5 Off-system values in one state

A value that appears only in non-base nodes and that the design library's **outlier** logic already classes as near a system token is reported against the state that introduces it. For example, a hover background `#2463eb` next to `--brand` `#2563eb`. A value that is itself a token is never reported, even if it appears only in one state.

### 6.6 Duplicates

Covered by § 6.2's "a rule with no visible effect". There is no separate class, to avoid double counting.

## 7. Tie-in to the crawl and the coverage map

- **Reachability** uses the crawl's state identification and bindings (crawl spec §2, §4). The bindings schema gains an optional `"exhaustive": true` on class and attribute dimensions (§ 4).
- **The crawl audit** (crawl spec §7) gains **"styled value not in the model"**, which carries the same evidence and wording as § 6.1's first bullet. It is never a defect. An observed look that no rule and no model state explains is the audit's existing `?unmatched`, with the screenshot.
- **The coverage map:** a pure node is a UI target `u=<family>:<assignment-hash>` on its example's TargetKey, filling the `u=` dimension the Phase 1 spec reserves (`docs/design/2026-12-16-app-coverage-map-phase1.md:319`).

## 8. CI: visual regression over the state matrix

`agnt crawl run --ci --states` renders the **committed state set** and compares it with baselines. It makes no model call.

- **`models/<app>.states.json`** (versioned `agnt.states/1`, reviewed like code, per the crawl's accepted decision 1), per family:
  - each example identity (route template, persona, fixture, stable selector);
  - the committed assignments, using canonical dimension ids;
  - per assignment, the baseline: tracked longhands plus the padded screenshot's hash and path under `models/baselines/`.

  The first run, or `--update-baseline`, writes it. The § 4 plan proposes the set, and the user commits it. After that, CI renders exactly that set. The § 4 budget does not apply in CI. A committed set larger than the crawl's render time limit is refused at load time, naming the limit.
- **Pinned environment**, recorded in the file and checked:
  - Chrome version;
  - device scale factor 1;
  - the viewport for each width;
  - `prefers-*` defaults;
  - font set: font files are hashed, and a mismatch is reported as **environment changed**, not as visual changes.
- **Comparison:**
  - The tracked longhands are compared first. They are exact, and font rendering doesn't affect them.
  - Pixels are compared only when the longhands match, using `internal/snapshot/differ.go` with the § 6.2 cluster rule.
- **Outcomes and exit codes**, which extend the crawl's table:

  | Outcome | Exit |
  |---|---|
  | A longhand change, or a pixel change on a baselined assignment | 1 |
  | A baselined assignment can no longer be rendered (its rule was removed, or it needs a missing ancestor) | 1, reported as **gone** |
  | A new dimension or assignment in the CSS that isn't committed | 3, gap |
  | A missing baseline file for a committed assignment | 3 |
  | Environment changed | 2 |
  | Unsafe environment | 2 |
  | None of the above | 0 |

  When several outcomes occur, the highest exit code by the crawl's precedence wins (crawl spec §8), and every outcome is listed.

## 9. Free and Pro

| Free | Pro (`component_extract`; `whole_site` to crawl) |
|---|---|
| **One component on the current page**, chosen in Inspect or the design panel. This includes: the extraction (§ 2) and its matrix of dimensions; the editor's live class and attribute preview (§ 3); and, when the daemon's test browser can load the page's route with no setup (guarded mode), a render of that component's rule-targeted states plus base (budget 32) with the § 6.2–6.5 findings for it. When the route needs setup, the free tier shows extraction only and says why. | **App-wide:** every family across the crawl, the § 4 planning with pairwise and model reachability, renders that need setup (breakable mode), § 6.1 (which needs a model and a crawl), the § 7 audit class, coverage-map targets, `DESIGN.md` States, and CI `--states`. |

This follows the line in the memory notes: per-page audits are free, the app-wide map is Pro.

## 10. Phases, named tests, done-when

Fixtures are synthetic, in `internal/coverage/designlib/testdata/`. The existing Harbor fixture is extended, and a "hostile" fixture is added. Each correctness-critical guard is mutation-checked: the guard is broken, the test is confirmed to fail, then the guard is restored.

**S0: feasibility.** Real Chrome, before any product code. Named tests:
- `TestS0_RenderContextIsolated`: a render context's `localStorage` write is gone after disposal.
- `TestS0_FetchBlocksAllTypes`: image, fetch and beacon requests are all blocked and counted.
- `TestS0_ForcedFocusPair`: forcing `focus`+`focus-visible` matches a real keyboard Tab's computed style on 3 fixture controls.
- `TestS0_ReplaceSyncCrossOrigin`: a cross-origin sheet's text loads and walks, including `@layer` and nested rules.
- `TestS0_NestingResolution`: the resolved selectors match CDP's `nestingSelectors` on a nested fixture.
- `TestS0_TailwindV4Where`: a compiled v4 button's `:where()`-wrapped variants become state parts.
- `TestS0_AppReactionDetected`: a fixture whose MutationObserver rewrites a class is marked impure.
- `TestS0_MandatoryTargetsOverBudget`: a 120-rule component produces the deterministic cut and the named skipped list.

**Done when** every S0 test passes, or the spec is revised for the ones that can't.

**S1: extraction.** The § 2 pipeline, confidence, ownership, the thin-family rule, the index, and the unread, unresolved and unresolvable counts. Named tests:
- `TestStates_ExtractBEMDimensions`;
- `TestStates_ThinFamilyCapsConfidence`;
- `TestStates_StandaloneModifierOwnership`;
- `TestStates_TailwindVariantsAreDimensions` (self, ancestor, sibling, dark, data and aria);
- `TestStates_StructuralCounted`;
- `TestStates_UnresolvableCandidateCounted` (`.is-active` alone, and `a:hover`);
- `TestStates_GlobalTypeRuleOnce`;
- `TestStates_UnreadSheetListed`.

**Done when** Harbor's dimensions match a hand-written expected list exactly.

**S2: rendering.** The disposable context, network blocking, motion freeze, fidelity gate, in-place apply including context and media, watch, padded read, reset, and the extended tracked style. Named tests:
- `TestStates_HoverRuleRendersItsValue`;
- `TestStates_GroupHoverOnAncestor`;
- `TestStates_MissingAncestorNotRendered`;
- `TestStates_TransitionFrozen` (a 300 ms transition reads its end value at once);
- `TestStates_FocusRingInsidePaddedShot`;
- `TestStates_ImpureOnAppRequest`;
- `TestStates_UserBrowserUntouched` (the live session's DOM hash is unchanged across a render batch).

**Done when** every Harbor target is pure, or `not_rendered` with a named reason.

**S3: planning and graph.** The § 4 targets, allocation, exact skipped report, reachability, the Matrix tab and MCP `states`. Named tests:
- `TestStates_RuleTargetedDeduped`;
- `TestStates_PairwiseCoversAllPairs`;
- `TestStates_AllocationDeterministic`;
- `TestStates_SkippedReportBalances` (the arithmetic in § 4);
- `TestStates_ModelTuplesNotCombined`;
- `TestStates_ObservationWins`;
- `TestStates_NonExhaustiveBindingStaysUnknown`.

**S4: findings.** The § 6 counterfactual pairs. Each finding gets a broken fixture component and a clean twin that must not fire:
- `TestFinding_NoVisibleFocus` (`outline:none`; twin: ring drawn by `box-shadow`);
- `TestFinding_DisabledLooksEnabled`;
- `TestFinding_RuleNoVisibleEffect`;
- `TestFinding_DeclarationNoEffect` (twin: `em` padding, which is not compared);
- `TestFinding_StateBreaksContrast` (twin: a background image, which is not determinable);
- `TestFinding_ForcedColorsIndistinct`;
- `TestFinding_OffSystemHover` (twin: a hover that is itself a token);
- `TestFinding_NotInModelNeedsExhaustive`;
- `TestFinding_UnmatchedNeedsContext`;
- `TestFinding_LowConfidenceOnlyPossible`.

**Done when** every broken fixture fires exactly once and every twin fires nothing. **S4b** adds the § 6.3 removal experiment and its winner naming.

**S5: integration.** The editor's live class and attribute preview, the crawl audit class, coverage-map targets, `DESIGN.md` States, and CI `--states`. Named tests:
- `TestStatesCI_LonghandChangeExit1`;
- `TestStatesCI_GoneExit1`;
- `TestStatesCI_NewAssignmentExit3`;
- `TestStatesCI_MissingBaselineExit3`;
- `TestStatesCI_FontChangeIsEnvironment`;
- jsdom `openNode applies classes and picks the :hover scope`;
- `TestAudit_StyledValueNotInModel`.

**Done when** a PR that changes `.btn:hover` fails CI with the longhand diff, and passes after `--update-baseline`.

**Dependencies:** S0 → S1 → S2 → S3 → S4 → S5.
- S1–S2 need only the crawl's existing headless browser.
- Renders that need setup, and S3's model reachability, need crawl C2. Without C2, everything is `unknown` and setup-dependent examples are `not_rendered`; both are valid output.
- S5's CI needs crawl C4.

## Open questions for the user

1. **parsel as a vendored injected library** (MIT, about 2.3 kB), or should agnt write its own tokenizer? Recommended: parsel.
2. **Exclusive groups in `.agnt.kdl`** (`design-library { exclusive … }`), or rely on attributes and models only? Recommended: allow the declaration. It is cheap and exact.
3. **The free tier's 32-render budget** for one component on the current page. Is that the right line?
4. **An `"exhaustive"` flag on crawl bindings.** This adds one field to the crawl spec's bindings schema. Agree?
