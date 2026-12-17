# CSS state graph: every look a component can take

Status: spec, 2026-12-17. Nothing here is built. Owner: the design library (Pro `component_extract`) and the app-centric crawl (`docs/design/2026-12-17-app-centric-crawl.md`).

## The idea

A CSS selector is a condition on an element's state: its classes, its attributes, its pseudo-classes, its ancestors and siblings, and the media, container and theme context it sits in. A component's stylesheet therefore already encodes the component's state space.

agnt does four things with it:
1. Reads that state space out of the CSS.
2. Builds a graph. Each node is one combination of state values; each edge toggles one value.
3. Renders the states worth rendering.
4. Reports what only this view can show: rules that never take effect, states that look identical when a rule says they should differ, states that fail accessibility, and values that appear in one state only.

The result for each component is a **variant matrix taken from the real CSS**, with no stories to write.

The design rule throughout is **say what was skipped**. Enumeration is bounded, and every report counts what it did not render and why. A finding is only claimed with the evidence that makes it true, as set out in § 6.

## What exists today (verified 2026-12-17)

| Fact | Where |
|---|---|
| **Component families.** The design library groups elements by kind plus a structural fingerprint (tag, role, the first 8 children, input type), then into variants by computed style. | `internal/proxy/scripts/design-lib.js:301-319` (`structure`), `:530-537` (family and variant keys) |
| **Variant style is 9 fields:** bg, bg_image, color, border, radius, padding, font, shadow and, for controls, height. **No outline, opacity, cursor or transform**, so a focus ring drawn with `outline` is invisible to it today. | `design-lib.js:322-333` (`styleOf`) |
| **Forced states already used:** the crawl forces `:hover` and `:focus` through CDP `CSS.forcePseudoState` on up to 24 controls per page (buttons, links, inputs only) and keeps a state's style when it differs from base. | `internal/daemon/designlib.go:749-820` (`readStates`, `readDesignControl`, `maxChecks = 24`) |
| **Only hover and focus are kept;** any other key is dropped when the observation is cleaned. | `internal/coverage/designlib/obs.go:328-333` |
| **Variant type** carries `States map[string]Style` (hover/focus), `Contrast` (opaque text on bg) and screenshots. | `internal/coverage/designlib/summary.go:51-66` |
| **WCAG contrast** of two opaque hex colours. | `summary.go:759-777` (`Contrast`) |
| **The stylesheet is walked through CSSOM** `cssRules`, recursing into grouping rules. Cross-origin sheets throw and are skipped silently. | `design-lib.js:435-445` |
| **The on-page editor's per-state scopes:** base, `:hover`, `:focus-visible`, `:active`, this-window max/min width, and the page's own `@media` breakpoints. It finds the authored rule for a state scope (`findAuthored`). | `internal/proxy/scripts/style-editor.js:2689-2694`, `:1999-2015` |
| **A pixel differ with ignore regions** (default threshold 1%). | `internal/snapshot/differ.go:11-26` |
| **Licence capabilities.** | `whole_site` and `component_extract`: `internal/license/gate.go:18,23` |
| **The crawl spec's state identification** (beacon, then framework adapter, then route and DOM) and its audit classes. | `docs/design/2026-12-17-app-centric-crawl.md` §4 and §7 |

**CDP facts this design relies on.** These were checked against the protocol documentation and Blink source; agy did the research.
- **`CSS.forcePseudoState`** accepts 28 pseudo-classes. Among them are `active`, `hover`, `focus`, `focus-visible`, `focus-within`, `target`, `enabled`, `disabled`, `valid`, `invalid`, `user-valid`, `user-invalid`, `required`, `optional`, `read-only`, `read-write`, `in-range`, `out-of-range`, `visited`, `checked`, `indeterminate`, `placeholder-shown`, `autofill`, `link` and `open`.
  - Forcing a state affects **only that element**. The one exception is `focus` and `focus-within`, which propagate to ancestors' `:focus-within`. Forced `:hover` on a child does **not** make its ancestors match `:hover`, which a real pointer would.
  - It works inside shadow roots.
  - It is cleared by passing `[]`, by removing the node, by `CSS.disable`, and by a root-frame navigation.
  - Sources: [CDP CSS.forcePseudoState](https://chromedevtools.github.io/devtools-protocol/tot/CSS/#method-forcePseudoState), [Blink inspector_css_agent.cc](https://chromium.googlesource.com/chromium/src/+/HEAD/third_party/blink/renderer/core/inspector/inspector_css_agent.cc), [selector_checker.cc](https://chromium.googlesource.com/chromium/src/+/HEAD/third_party/blink/renderer/core/css/selector_checker.cc).
- **`CSS.getMatchedStylesForNode`** returns:
  - `matchedCSSRules`, where each `RuleMatch` carries `matchingSelectors`, the indexes into the rule's selector list that matched;
  - `inherited`;
  - `pseudoElements`;
  - each rule's `media`, `containerQueries`, `supports`, `layers` and `scopes`, plus `nestingSelectors`.
  
  Source: [CDP getMatchedStylesForNode](https://chromedevtools.github.io/devtools-protocol/tot/CSS/#method-getMatchedStylesForNode). C1 must confirm the **order** of `matchedCSSRules` against cascade order before § 6.3 relies on it. Until then, § 6.3 uses computed values, not rule order.
- **Tailwind's state variants are documented:**
  - `hover:`, `focus-visible:`, `aria-*:`, `data-*:` and `data-[...]:`;
  - `group-*` and `peer-*`, including named `group/{name}` and v4 `group-has-*`;
  - `dark:` and `@container`/`@sm:`, which are built into v4 and a plugin in v3.
  
  In v4, `hover:` is wrapped in `@media (hover: hover)`. Sources: [v4 states](https://tailwindcss.com/docs/hover-focus-and-other-states), [v4 dark mode](https://tailwindcss.com/docs/dark-mode), [v4 responsive and container](https://tailwindcss.com/docs/responsive-design), [v3 states](https://v3.tailwindcss.com/docs/hover-focus-and-other-states).

## 1. Model

**Component.** A design-library family. That is a family fingerprint (`design-lib.js:533`) with its variants and example elements, and the unit stays the same so the two features agree. A family may also be named by the crawl's statewalk bindings, when a model machine is bound to it (crawl spec §2).

**Dimension.** Something the component's look depends on. Each dimension has:
- **id**
- **kind**, one of:
  - `class`: a modifier class such as `btn--primary` or `is-loading`;
  - `attr`: an attribute with a value, such as `[aria-expanded=true]` or `[data-state=open]`;
  - `pseudo`: one of the 28 forceable pseudo-classes;
  - `context`: an ancestor or sibling state, such as `.dark &`, `.group:hover &` or `.peer:checked ~ &`;
  - `media`: `prefers-color-scheme`, `prefers-reduced-motion`, `forced-colors` or a width range;
  - `container`: a container width range.
- **values**: either `off|on`, or the set of values the rules name for an attribute or exclusive group.
- **anchor**: where the condition sits: `self`, `ancestor(selector)` or `sibling(selector)`.
- **source**: the rules that introduced it.

**Exclusive group.** Dimensions that cannot hold at once. They come only from these sources, highest first:
1. **A behaviour model.** When the crawl's bindings map a model machine to this family, each model state's bindings give the class and attribute values that hold in it. Values bound to different states of one machine are exclusive.
2. **One attribute, several values.** `[data-state=open]` and `[data-state=closed]` can never both match one element.
3. **Not inferred from naming.** BEM siblings like `btn--sm`, `btn--md` and `btn--lg` are **not** assumed exclusive. They are reported as "probably exclusive (naming)" and treated as independent for enumeration. A wrong guess here would hide real states, and that error is worse than rendering a few redundant ones.

**State.** One value for every dimension. **Node** is a state agnt rendered. **Edge** joins two nodes that differ in exactly one dimension.

**Node record:**
- the state;
- the rules that matched, taken from `CSS.getMatchedStylesForNode` on the rendered element, with each matching selector, its at-rule context and its stylesheet;
- the computed style. This extends `styleOf` with `outline`, `outline-offset`, `opacity`, `cursor`, `transform`, `text-decoration` and `visibility`;
- a screenshot of the element;
- contrast and size;
- the token values used, matched against the design library's tokens;
- `reachable`: `model`, `observed`, `unknown` or `unreachable`, with evidence (§ 4);
- `rendered_as`: `in_place`, `clone` or `not_rendered`, with the reason (§ 3).

## 2. Extraction: from stylesheets to dimensions

**Input.** Every author stylesheet of the page.
- **Same-origin sheets** are read through CSSOM, as `design-lib.js:435-445` already does.
- **Cross-origin sheets** throw in CSSOM. They are read through CDP `CSS.getStyleSheetText` on the stylesheet ids that `CSS.styleSheetAdded` reports, and parsed in Go. A sheet that can't be read either way is **listed as unread**, by URL, in the report's skipped section. It is never dropped silently. This is a change from today's silent skip.

**Selector parsing.** Selectors are parsed in the injected script with **parsel** (MIT, about 2.3 kB gzipped, [GitHub](https://github.com/LeaVerou/parsel), [Bundlephobia](https://bundlephobia.com/package/parsel-js)). It is vendored beside the other injected libraries, with its licence file. The alternatives were rejected:
- **css-what** (BSD-2, about 3.5 kB) is a viable second choice.
- **postcss-selector-parser** is too large, at about 15 kB gzipped.
- **None of the Go libraries expose a selector AST:** cascadia (BSD-2) and ericchiang/css (MIT) only give matchers, and tdewolff/parse is a lexer.

Cross-origin text read through CDP is parsed by the same parsel code: the daemon passes the text into the page with `Runtime.evaluate`, so there is a single parser.

**For each style rule (each selector in the list) whose subject could be one of the component's elements:**

1. **Split the subject compound** (the rightmost part) into *stable* and *state* parts:
   - **Stable:** the type selector, plus the classes and attributes that every example element of the family carries. These are read from the live examples, so stable means "present on all instances".
   - **State:** every other class or attribute, and every pseudo-class in the forceable list.
   - **Pseudo-classes not in that list** (`:nth-child`, `:has()`, `:not()` with complex arguments, `:is()`/`:where()` with mixed lists) make the selector **structural**. agnt doesn't enumerate it, and records it as "depends on structure: not varied". If the subject compound contains an ancestor-agnostic `:has(...)`, the selector's state is in the DOM. It is recorded and not enumerated.
2. **Candidate test:** the rule applies to the family when an example element matches the selector with the state parts removed. This is tested with `element.matches()` on the rebuilt selector, so the browser does the matching, not agnt.
3. **The state parts of other compounds** (ancestors and siblings: `.dark .btn`, `.group:hover .x`, `.peer:checked ~ .x`) become `context` dimensions, anchored on the selector of that compound.
4. **Wrapping at-rules** add dimensions:
   - `@media` (prefers-*, forced-colors, width) and `@container` add `media` and `container` dimensions.
   - `@layer` and `@supports` don't, but are recorded.
   - Nested CSS (`&`) is resolved by the browser. CSSOM gives the nested rule's resolved selector, and CDP gives `nestingSelectors`.
5. **Merging:** the same state part across rules is one dimension, and its values are the union of what the rules name.

**Grouping confidence.** Every dimension is tagged with how sure agnt is that it belongs to this component:

| Confidence | When |
|---|---|
| `high` | The rule's stable part includes a class carried by **every** example of the family, and by no element of any other family on the crawled pages. |
| `medium` | The stable part includes a family-wide class that other families also carry (a shared base class). |
| `global` | The stable part is only a type selector or `*` (`button:hover`). The dimension applies to every element of that type. It is shown once, in a "global states" section, not repeated per component. |
| `low` | The rule matched only through an ancestor or sibling chain with no family class in the subject. |

Findings on `low` dimensions are suppressed, and listed only as "possible". This is the honest answer for loose CSS. When most dimensions are low, the report says so in its first line, the same way the crawl audit leads with its `dom-only` share.

**Utility-first CSS (Tailwind and similar).** The state lives in the markup: `hover:bg-blue-600` is a class on the element. Tailwind still emits a rule for it, such as `.hover\:bg-blue-600:hover`. The extraction above handles this without special cases: the class is stable, because it's on every instance, and `:hover` is the state part. The same holds for:
- `group-hover:`, which becomes a `context` dimension anchored on `.group`;
- `peer-checked:`, which becomes `sibling(.peer)`;
- `dark:`, which becomes `context(.dark)` or `media(prefers-color-scheme)`, depending on the configuration;
- `data-[state=open]:` and `aria-expanded:`.

Two limits apply:
1. Families that differ only by utility classes are already separate variants in the design library. The matrix is per variant, then merged across the family's variants, with each dimension noting which variants have it.
2. A state that appears **only in markup a template renders conditionally** (a class bound in JSX that no crawled instance carried) has no rule on any visited instance. It is reachable only if the crawl observed it (§ 4). agnt reports it as "classes in source not seen at run time" only when the crawl's authoring step has read the source; it does not guess.

**States that only JavaScript produces.**
- **An inline style set by script, or a class toggled by script with no stylesheet rule,** is not in the CSS. CSS extraction can't see it. It appears only as an *observed* node, when the crawl or the live session saw the element in that look (§ 4).
- **A class toggled by script that does have a rule** is extracted like any other. Its reachability is `unknown` unless a model, a beacon or an observation shows it.

The report keeps these two apart: "styled but never seen" versus "seen but not styled by any rule".

## 3. Rendering a state

A state is rendered on a **clone placed next to the original**, so the clone keeps the original's ancestors, theme and container. It is never rendered in a detached sandbox, which would lose that context.

1. Deep-clone the example element (`cloneNode(true)`). The clone carries no event listeners, so the app can't react to it. Then:
   - strip `id`, `name` and `for` attributes, and any `aria-*` attribute that references an id;
   - set `inert` and `aria-hidden="true"`;
   - insert the clone as the original's next sibling, with `position:absolute`, the original's rect, `pointer-events:none` and `z-index` below the page's overlays, so the page's layout doesn't move.
2. Apply the state's `class` and `attr` values to the clone. Apply `pseudo` values with `CSS.forcePseudoState` on the clone's node id.
3. **Context dimensions:**
   - **Anchored on an ancestor** (such as `.group:hover`): the force is applied to that real ancestor. CDP forcing affects only the forced element, so this is the only way an ancestor-state rule matches. While it is applied, the original also shows the state; that is harmless, because the forcing is temporary.
   - **Anchored on a sibling** (`.peer:checked ~ x`): rendered in place only when the clone keeps that sibling relation. A general sibling `~` before the original also precedes the clone. An adjacent `+` relation breaks with a clone in between, so that state is rendered **in place** on the original (see below), or not at all.
4. **Media and container dimensions:**
   - `prefers-color-scheme`, `prefers-reduced-motion` and `forced-colors` use `Emulation.setEmulatedMedia`, page-wide.
   - **Width ranges** use `Emulation.setDeviceMetricsOverride`, page-wide. These states are batched: all states at one width render together, to avoid repeated relayouts.
   - **Container ranges** for an unnamed `@container` that resolves to the original's nearest container: the clone is wrapped in an element with `container-type:inline-size` at the target width, which becomes the clone's nearest container.
   - **Named containers** (`@container card (...)`) are rendered by resizing only when the named container is the original's nearest named container *and* resizing it can't affect other components. Otherwise the state is `not_rendered: named container`.
5. **Read:**
   - the matched rules (`CSS.getMatchedStylesForNode`);
   - the computed style (extended `styleOf`);
   - a screenshot clipped to the clone's rect (`captureDesignShot`, `designlib.go:894`, generalised to any rect).
6. **Restore.** Clear the forced states (`[]`), remove the clone and any wrapper, and reset the media and metrics emulation. Each step is deferred, so a failure partway still restores, the way `readDesignControl` does today (`designlib.go:799`).

**In-place rendering** applies classes and attributes to the original itself. It is used only when a clone can't express the state:
- the adjacent `+` sibling case;
- selectors that reference the element's position (`:first-child` with state);
- `:has()` on an ancestor that tests the component.

In place is allowed **only in the crawl's breakable mode** (crawl spec §1), because it changes the live DOM, which framework code can observe and rewrite. It is guarded:
- A `MutationObserver` on the original's subtree and its ancestors, plus the crawl's network listener, watch the render.
- Any DOM change agnt didn't make, or any request while the state is applied, marks the node `impure: the app reacted`. Its findings are suppressed.
- Restoring checks that the original's `outerHTML` hash matches the hash taken before rendering. A mismatch is reported loudly as "restore failed on <selector>", and the page is reloaded before the crawl continues.

In guarded mode those states are `not_rendered: needs breakable`.

## 4. Which states to render: enumeration that stays tractable

The full product of dimensions explodes, so a component's render set is built in this order, with a budget:

1. **Base:** the example as it is.
2. **Rule-targeted states (completeness for rules).** For every rule, the smallest state that makes its state parts true. Every rule gets one render whose purpose is to show it.
3. **Reachable states from a behaviour model.** When a statewalk machine is bound to this family, each model state's bindings give its class and attribute values (crawl spec §2, bindings). Each model state, combined with each `pseudo` dimension the component has, is rendered with the other dimensions at their base values.
4. **Pairwise coverage of the remaining independent dimensions.** This is a greedy covering array: every pair of values across two dimensions appears in at least one rendered state, and states that break an exclusive group (§ 1) are excluded. Pairwise is the same guarantee statewalk gives for transition pairs.
5. **Observed states.** Every look of the family that the crawl or a live session actually captured is added as a node, even when no rule explains it. This is how JavaScript-only states enter the graph.

**Budget:**
- **64 renders per component**, enough for the base plus rule-targeted states for most components;
- **600 per crawl;**
- **8 widths per crawl**, taken from the page's breakpoints and limited to those a dimension uses.

When the budget is hit, steps 1–3 and 5 are kept first and step 4 is cut. The report states:
- the number of states in the full product;
- how many were rendered at each step;
- how many pairs were left uncovered;
- which rules have no render, as a named list.

**`reachable` per node:**
- `model`: the state is a model state's binding, or is pairwise-composed only of values that a reachable model state carries.
- `observed`: the crawl or a live session captured it.
- `unreachable`: a model machine is bound and no model state carries this class or attribute value. This is the only basis for calling CSS dead (§ 6.1).
- `unknown`: everything else. Most vanilla projects are mostly `unknown`, and the report says so up front.

**Pseudo-classes are never `unreachable` by guess.** A pointer does hover a disabled button, so `:disabled:hover` is physically reachable. Only `pointer-events:none` in that state's computed style makes `:hover` unreachable, and that is checked from the computed style, not assumed.

## 5. The graph

The nodes are the rendered states. Each edge is a single-dimension toggle between two rendered nodes. Edges whose endpoints render identically, by computed-style fingerprint and pixel diff under threshold, are drawn faint: the toggle changes nothing.

**Where it appears:**
- **The design library's component page** gains a **Matrix** tab. It shows the dimensions as rows and columns, with screenshots, and a graph view drawn with the same Mermaid renderer the crawl's live state graph uses (crawl spec §6). Clicking a node shows its matched rules, its computed-style diff from base, and its findings.
- **MCP:** `design_library {action: "states", family, offset, limit}` returns dimensions, nodes, edges, findings and the skipped section, paged the same way as other design-library lists.
- **Export:** `DESIGN.md` gains a per-component **States** section with each dimension and the values the system uses. The design library's existing drift check uses it.

**Opening a node in the on-page editor.** The editor runs in the user's browser, where page JavaScript can't force a pseudo-class; only CDP can. So:
- Opening a node applies its `class` and `attr` values to the selected element, then picks the editor's matching state scope:
  - `:hover`, `:focus-visible` or `:active` are existing scopes (`style-editor.js:2689`);
  - a breakpoint maps to its `@media` scope.
- For a pseudo-class the editor doesn't have, and for `context` dimensions, the editor shows the node's screenshot as reference and says the live preview can't show that state.
- A later phase can emulate pseudo-classes by copying same-origin matching rules with the pseudo replaced by an agnt attribute. That is listed as a later phase, not promised now.
- Edits go through the existing Attach queue, with the node's state recorded in the message, so the AI edits the rule for that state.

## 6. Findings, and what makes each one true

Every finding names its node or nodes, the rule (stylesheet and selector), its evidence, and its confidence. A finding needs `high` or `medium` grouping confidence (§ 2) and a pure render (§ 3), otherwise it is listed as "possible" only.

### 6.1 CSS that never applies

- **Dead rule.** Claimed only when all three hold:
  - a behaviour model is bound;
  - every state that would satisfy the rule's state parts is `unreachable` (§ 4);
  - the rule's stable part matches the family.
  
  Wording: "Rule `.btn.is-pending` styles a state the model never reaches (Button has states Idle, Busy, Done; none binds `is-pending`)."
- **Unmatched.** No model is bound, and the rule matched in no rendered state, including its own rule-targeted render. That means something other than state blocks it: context, structure or an at-rule. Wording: "Rule `.card .btn:hover` matched in no rendered state, its own included. It needs a `.card` ancestor, and no instance has one on the crawled pages." This is a fact about the crawled pages, not a claim that the CSS is dead.
- **Unused here.** The rule is matchable and rendered, but no instance on the crawled pages was seen in that state and reachability is `unknown`. This is informational and counted only, never listed as a problem.

### 6.2 States missing a look

- **Invisible keyboard focus.** The component is focusable: a button, link or input kind, or `tabindex >= 0`. Forced `:focus-visible` gives a computed `outline-style` of `none` or a zero `outline-width`, *and* no difference from base in border, box-shadow, background, colour or `text-decoration`, *and* the pixel diff from base is under threshold. Only then does the finding cite WCAG 2.4.7 (Focus Visible). The extended `styleOf` (§ 1) is required: today's style has no outline field (`design-lib.js:322-333`).
- **Disabled looks enabled.** The element can be disabled: a form control, or `aria-disabled` in a dimension. The `:disabled` or `[aria-disabled=true]` state's computed style equals base in colour, background, opacity and cursor, and the pixels are under threshold. This is a **warning**, not a defect, because it may be a design choice; the wording says so.
- **Rule with no visible effect.** A rule targets the state, the rule-targeted render matched it (`matchingSelectors` includes it), and that render is identical to the same state without the rule's state part, by computed-style fingerprint and pixels. Wording: "`.btn--primary:hover` matches but changes nothing you can see in that state." § 6.3 usually says why.

### 6.3 Rules overridden in a state

A rule R matched in node N, but for each property R declares, N's computed value differs from R's value. So another rule wins every property R sets in that state.

- **Comparison** is made only for properties whose specified value normalises the same way as the computed value:
  - colours, compared as RGBA;
  - keywords;
  - px lengths;
  - `0`;
  - unitless numbers.
  
  Other properties (`em`, `%`, `calc()`, `var()` that resolves to any of those) are listed as "not compared". So a finding is claimed only on properties agnt can compare exactly.
- **The winner** is named from the other matched rules that set the same property in that state, with their selector specificity and source order.
- **Rule order** in `matchedCSSRules` is not used until C1 confirms it matches cascade order (see "CDP facts" above).

Typical true positive: `.btn:hover { background:#1d4ed8 }` loses on `.btn.btn--primary` because `.btn--primary { background:#2563eb !important }`. The finding names both rules, and says hover has no effect on the primary variant.

### 6.4 Accessibility per state

- **Contrast.** Computed with the existing `Contrast` (`summary.go:759`) on every node where text and background are both opaque. A node below 4.5:1 (or 3:1 for large text, from computed size and weight) is a finding *only if* base passes. That makes the finding "this state breaks contrast", which is new information. Base failures are the design library's existing contrast report. Non-opaque colours are "not checked" and counted.
- **Target size.** The node's rect is under 24×24 CSS px (WCAG 2.5.8) in a state where base meets it, for example a compact or `sm` variant.
- **Forced colours.** With `forced-colors: active` emulated, a state that differs from base only by colour or background is flagged: in forced colours it becomes indistinguishable. The wording says "may", because forced-colours behaviour also depends on system colours the emulation approximates.

### 6.5 Off-system values in one state

A colour, radius, shadow or spacing value that appears only in non-base nodes, and that the design library's outlier logic classes as near a system token, is reported against the state that introduces it. An example is a hover background `#2463eb` next to the `--brand` token `#2563eb`. The fix it suggests is the design library's existing one: name the token.

### 6.6 Duplicates that shouldn't be

Two nodes that differ by a dimension that **a rule names** render identically, by computed fingerprint and pixels. This is a duplicate only when a rule targets one of them; otherwise identical looks are normal, because not every class changes the look. It is reported under § 6.2's "rule with no visible effect", not separately, to avoid double counting.

## 7. Tie-in to the crawl and the coverage map

- **Reachability comes from the crawl's state identification** (crawl spec §4). A statewalk machine bound to a family supplies model states. Beacon and adapter observations supply `observed`.
- **The "unexplained state" audit** (crawl spec §7) gains one class:
  - **Styled state the model can't reach.** A rule-targeted state that no model state binds, while a model *is* bound to the family. Wording: "The CSS styles `is-pending`; the Button model has no state that sets it. Either the model lacks a state or the CSS is left over." It is never called a defect.
  
  The reverse case, an observed look that no rule and no model state explains, is the audit's existing `?unmatched`, with the screenshot attached.
- **Coverage map TargetKey.** A rendered node is a UI target with `u=<family>:<state-hash>`, using the `u=` dimension the Phase 1 spec reserves (`docs/design/2026-12-16-app-coverage-map-phase1.md:319`). It is published only when its render is pure.

## 8. CI: visual regression over the state matrix

`agnt crawl run --ci` (crawl spec §8) gains `--states`, which renders every component's **committed state set** and compares it with the baseline. It never makes a model call.

- **Committed state set.** `models/<app>.states.json` holds, per family, the list of states (dimension values) and their baselines: the computed-style fingerprint, plus a screenshot hash and path under `models/baselines/`.
  - The first run, or `--update-baseline`, writes it.
  - It is reviewed like code, which is the crawl spec's accepted decision 1.
  - The enumeration in § 4 proposes the set. Once committed, CI renders exactly that set, so runs are deterministic and don't depend on what pairwise would pick today.
- **Comparison.** The computed-style fingerprint is compared first: exact, cheap, and not affected by font rendering. Only when fingerprints match but a screenshot hash differs is the pixel differ used (`internal/snapshot/differ.go`), at the same threshold with font anti-aliasing tolerance, which catches changes the style fields don't cover. Results:
  - a fingerprint change is a **change**, listed with its property diff;
  - a pixel-only change above threshold is a **visual change**;
  - a state that no longer renders (its rule was removed) is **gone**;
  - a new dimension in the CSS is **new, not baselined**.
- **Exit codes** follow the crawl's table:
  - `0`: no changes;
  - `1`: a change to a baselined state;
  - `3`: new or not-rendered states (a gap);
  - `2`: unsafe environment.
  
  Changes are expected when a PR changes CSS, so the PR updates the baseline. CI fails only when the baseline and the CSS disagree.
- **Budget.** CI renders only committed states (no enumeration) and batches by width.

## 9. Free and Pro

| Free | Pro (`component_extract`; `whole_site` to crawl) |
|---|---|
| **The state graph of one component on the current page,** chosen in Inspect or the design panel: extraction, rendering its rule-targeted states plus base (budget 32), and the findings in § 6.2–6.5 for that component. The live browser has no CDP, so pseudo-class states use the editor's scope preview or show "render in the daemon" when one is available. | **App-wide:** every family across the crawl, pairwise enumeration, reachability from models, the dead-rule finding (§ 6.1, which needs a model and a crawl), the audit class in § 7, the coverage-map targets, `DESIGN.md` States, and CI `--states`. |

This follows the line in the memory notes: per-page audits are free; the app-wide map is Pro.

## 10. Phases, named tests, done-when

All tests use synthetic fixtures under `internal/coverage/designlib/testdata/` (the existing Harbor fixture, extended). Each security- or correctness-critical check is mutation-checked: break the check, confirm the test fails, restore it.

**S1: extraction and grouping (no rendering)**
- Vendor parsel with its licence.
- Build the extraction in § 2 for same-origin and cross-origin sheets (cross-origin through CDP `getStyleSheetText`), with grouping confidence and the skipped section for unread sheets.
- Named tests:
  - `TestStates_ExtractBEMDimensions`: `.btn`, `.btn--primary`, `.btn:hover`, `.btn[aria-pressed=true]` give 3 dimensions, all `high`.
  - `TestStates_TailwindVariantsAreSelfDimensions`: Harbor gains a Tailwind-style button with `hover:`, `group-hover:`, `peer-checked:`, `dark:` and `data-[state=open]:`, which become self, `ancestor(.group)`, `sibling(.peer)`, context and attr dimensions.
  - `TestStates_StructuralSelectorsNotVaried`: `:nth-child` and `:has()` are recorded and not enumerated.
  - `TestStates_GlobalTypeRuleOnce`: `button:hover` appears once, under global.
  - `TestStates_UnreadSheetListed`: a sheet that fails both reads is named in skipped.
- **Done when** Harbor's dimensions match a hand-written expected list exactly.

**S2: rendering**
- Clone-as-sibling rendering, forced pseudo-classes (including on ancestors), media and width emulation, the unnamed-container wrapper, restore, and the extended `styleOf`.
- Named tests (chromee2e):
  - `TestStates_CloneRendersHoverRule`: the clone's computed bg equals the `:hover` rule's value.
  - `TestStates_GroupHoverForcedOnAncestor`.
  - `TestStates_AdjacentSiblingNotRenderedAsClone`: it becomes `not_rendered` in guarded mode.
  - `TestStates_RestoreLeavesPageUnchanged`: the `outerHTML` hash and layout rect are unchanged, and forced states are cleared. Mutation check: skip the restore and the test fails.
  - `TestStates_InPlaceAppReactionMarksImpure`: a fixture script rewrites the class on mutation, and the node is `impure` with no findings.
- **Done when** all Harbor states render, or are `not_rendered` with a named reason.

**S3: enumeration and graph**
- The § 4 order, the budget and the skipped counts, reachability from bindings, edges, the Matrix tab, and the MCP `states` action.
- Named tests:
  - `TestStates_RuleTargetedAlwaysRendered`: each rule gets one render.
  - `TestStates_PairwiseCoversAllPairs`: a 6-dimension fixture has every value pair covered under budget.
  - `TestStates_BudgetCutsPairwiseFirstAndSaysSo`.
  - `TestStates_ModelBindingMakesExclusive`.
  - `TestStates_PointerEventsNoneMakesHoverUnreachable`.
- **Done when** the report's skipped counts add up to the product size, checked by a test.

**S4: findings**
- § 6.1–6.6.
- Named tests, each a deliberately broken fixture component with a clean twin that must *not* fire:
  - `TestFinding_InvisibleFocus` (`outline:none`, nothing else);
  - `TestFinding_DisabledLooksEnabled`;
  - `TestFinding_HoverOverriddenByImportant`;
  - `TestFinding_HoverContrastBreaks`;
  - `TestFinding_OffSystemHoverValue`;
  - `TestFinding_DeadRuleNeedsModel`: no finding without a model, a finding with one;
  - `TestFinding_UnmatchedNeedsContext`;
  - `TestFinding_LowConfidenceOnlyPossible`.
- Mutation check each finding's guard, by removing the clean-twin condition. **Done when** every broken fixture fires once and every clean twin fires nothing.

**S5: integration**
- The editor's "open node", the crawl audit class, coverage-map targets, `DESIGN.md` States, and CI `--states` with baselines and exit codes.
- Named tests:
  - `TestStatesCI_FingerprintChangeExit1`;
  - `TestStatesCI_NewDimensionExit3`;
  - `TestStatesCI_PixelOnlyChange`;
  - the editor jsdom test `openNode applies class and picks :hover scope`;
  - `TestAudit_StyledStateModelCannotReach`.
- **Done when** a PR that changes `.btn:hover` fails CI with the property diff, and passes after `--update-baseline`.

**Order:** S1 → S2 → S3 → S4 → S5. S1 and S2 need no crawl C2. S3's reachability needs C2's bindings, and without them everything is `unknown`, which is valid output. S5's CI needs crawl C4.

## Open questions for the user

1. **parsel as a vendored injected library** (MIT, about 2.3 kB). Or should agnt write its own tokenizer? I recommend parsel: parsing selectors correctly is fiddly and well solved.
2. **In-place rendering** changes the live DOM in breakable mode, with mutation guards and a restore check. Allow it, or render clone-only and mark those states `not_rendered`? I recommend allowing it in breakable mode only.
3. **Naming-based exclusivity** (BEM `--sm`/`--md`/`--lg`). Keep it advisory, as specified, or let a project declare exclusive groups in `.agnt.kdl` (`design-library { exclusive "btn--sm" "btn--md" "btn--lg" }`)? I recommend the declaration: it's cheap and exact.
4. **Free tier budget:** 32 renders for one component on the current page. Is that the right line?
