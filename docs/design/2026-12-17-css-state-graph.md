# CSS state graph: every look a component can take

S0 through S2 are complete. S2 passed in real Chrome on 2026-12-18. Owner: the design library (Pro `component_extract`) and the app-centric crawl (`docs/design/2026-12-17-app-centric-crawl.md`).

## The idea

A CSS selector is a condition on an element's state: its classes, attributes and pseudo-classes, its ancestors and siblings, and the media, container and theme context it sits in. So a component's stylesheet already encodes the component's state space.

agnt reads that state space out of the CSS and builds a graph of it: each node is one combination of state values, and each edge toggles one value. It renders the states worth rendering, and reports what only this view can show:
- rules that never take effect;
- states that look the same when a rule says they should differ;
- states that break accessibility;
- values that appear in a single state only.

The result for each component is a **variant matrix taken from the real CSS**, with no stories to write.

Four rules hold everywhere in this spec:

1. **Say what was skipped.** Every report counts what it did not do, and why.
2. **Rendering never touches the user's browser.** It runs only in a sealed, disposable headless context (§ 3). The editor's live preview is a separate, user-initiated edit through the editor's existing undo (§ 5).
3. **Each kind of finding has its own evidence contract** (§ 6), and is claimed only when that contract is met. Anything weaker is listed as "possible", together with what was missing.
4. **Correctness over speed.** When fidelity and budget conflict, agnt renders fewer states and reports more of them as skipped.

## What exists today (verified 2026-12-17)

| Fact | Where |
|---|---|
| **Component families.** The design library groups elements by kind plus a structural fingerprint (tag, role, the first 8 children, input type). It then splits each family into variants by computed style. | `internal/proxy/scripts/design-lib.js:301-319` (`structure`), `:530-537` (family and variant keys) |
| **Variant style** has 9 fields: bg, bg_image, color, border, radius, padding, font, shadow, and height for controls. There is no outline, opacity, cursor or transform. | `design-lib.js:322-333` (`styleOf`) |
| **The crawl forces `:hover` and `:focus`** with CDP `CSS.forcePseudoState`, on at most 24 controls per page. | `internal/daemon/designlib.go:749-820` (`maxChecks = 24`) |
| **Only hover and focus state keys survive** when an observation is cleaned. | `internal/coverage/designlib/obs.go:328-333` |
| **The variant record** carries `States map[string]Style`, `Contrast` and screenshots. | `internal/coverage/designlib/summary.go:51-66` |
| **WCAG contrast** is computed only for two opaque hex colours. | `summary.go:759-777` |
| **The CSSOM walk skips cross-origin sheets silently.** | `design-lib.js:435-445` |
| **The crawl's own headless Chrome**, separate from the user's browser. Today it intercepts document requests only. | `designlib.go:531` (`chromedp.NewSession`), `:822-847` |
| **The editor's state scopes**: base, `:hover`, `:focus-visible`, `:active`, this-window min and max width, and the page's `@media` breakpoints. It also has an authored-rule lookup. | `internal/proxy/scripts/style-editor.js:2689-2694`, `:1999-2015` |
| **A pixel differ** with ignore regions. | `internal/snapshot/differ.go:11-26` |
| **Licence capabilities** `whole_site` and `component_extract`. | `internal/license/gate.go:18,23` |
| **The crawl spec**: state identification, bindings, audit, CI exit table and breakable mode. | `docs/design/2026-12-17-app-centric-crawl.md` §1, §2, §4, §7, §8 |

**Protocol and framework facts.** These were researched by agy. Items marked **S0** are confirmed by a feasibility test before any product code is written.

- **`CSS.forcePseudoState`** accepts these pseudo-classes:
  - `active`, `hover`, `focus`, `focus-visible`, `focus-within`;
  - `target`, `target-current`;
  - `enabled`, `disabled`;
  - `valid`, `invalid`, `user-valid`, `user-invalid`;
  - `required`, `optional`, `read-only`, `read-write`, `in-range`, `out-of-range`;
  - `visited`, `checked`, `indeterminate`, `placeholder-shown`, `autofill`, `link`, `open`;
  - `buffering`, `stalled`.

  Forcing applies only to the forced element, with one exception: forcing `focus` or `focus-within` also makes the element's ancestors match `:focus-within`. It works in shadow roots. It is cleared by passing `[]`, by removing the node, by `CSS.disable`, or by a root-frame navigation.

  Sources: [CDP forcePseudoState](https://chromedevtools.github.io/devtools-protocol/tot/CSS/#method-forcePseudoState), [Blink inspector_css_agent.cc](https://chromium.googlesource.com/chromium/src/+/HEAD/third_party/blink/renderer/core/inspector/inspector_css_agent.cc), [selector_checker.cc](https://chromium.googlesource.com/chromium/src/+/HEAD/third_party/blink/renderer/core/css/selector_checker.cc).

  Whether a forced state **clears a naturally matching opposite state** (for example, forcing `enabled` on a natively `disabled` input) is not documented. **S0 confirmed it does**, and that forcing both opposites resolves silently to `disabled`. States the test shows can't be forced cleanly are `not_rendered: not forceable`.
- **`CSS.getMatchedStylesForNode`** returns `matchedCSSRules`, each with `matchingSelectors` and its rule's `media`, `containerQueries`, `supports`, `layers`, `scopes` and `nestingSelectors`. ([CDP](https://chromedevtools.github.io/devtools-protocol/tot/CSS/#method-getMatchedStylesForNode)) This spec does not rely on the order of `matchedCSSRules`.
- **Keyboard focusability** is read from the Accessibility domain's `focusable` property (`Accessibility.getPartialAXTree`, [CDP Accessibility](https://chromedevtools.github.io/devtools-protocol/tot/Accessibility/)), not from the DOM domain. **S0 refuted that it matches Tab order on its own**: it is also true for `tabindex=-1`. Tab-reachable means AX `focusable` and `tabIndex` ≥ 0 (§ 10, S0 table).
- **Isolation primitives:** `Target.createBrowserContext` (a disposable context), `Network.emulateNetworkConditions({offline: true})`, `Network.setBypassServiceWorker(true)` and the `Fetch` domain. Whether offline emulation also stops traffic on **already-open WebSocket and EventSource connections** is not documented. **S0 showed it does not**, so § 3 refuses to render while such a connection is open unless the crawl is in breakable mode.
- **Tailwind state variants are documented** ([v4 states](https://tailwindcss.com/docs/hover-focus-and-other-states), [v4 dark](https://tailwindcss.com/docs/dark-mode), [v4 responsive and container](https://tailwindcss.com/docs/responsive-design), [v3 states](https://v3.tailwindcss.com/docs/hover-focus-and-other-states)):
  - state prefixes: `hover:`, `focus-visible:`, `aria-*:`, `data-*:` and `data-[...]:`;
  - relational prefixes: `group-*` and `peer-*`, including named ones and `group-has-*`;
  - context prefixes: `dark:` and `@container`.

  In v4, `hover:` is wrapped in `@media (hover: hover)`. The exact compiled selector shapes, such as v4's `:is(:where(.group):hover *)`, are taken from compiled fixtures in **S0**, not from memory.

## 1. Model

**Component and example.** A component is a design-library family (`design-lib.js:533`), with its variants and example elements.

Every example has an **example identity**:
- the route template, persona and fixture it was captured under (the crawl's TargetKey fields);
- a stable selector;
- its base variant.

**Dimensions are computed per variant and merged per family** (§ 2), so a class one variant carries is not mistaken for another variant's state.

**Dimension:**

| Field | Meaning |
|---|---|
| `id` | Canonical id: anchor, kind and normalised name. Examples: `self.class.btn--primary`, `self.attr.data-state`, `ancestor(.group).pseudo.hover`. |
| `kind` | One of the kinds below. |
| `values` | `off`/`on` for flags, or the attribute's values as the rules name them plus `absent`. |
| `anchor` | `self`, `ancestor(<stable selector>)`, or `sibling(<stable selector>, adjacent\|general)`. |
| `source` | The rules that introduced it. |
| `confidence` | `high`, `medium`, `global` or `low` (§ 2). |

The `kind` values are:
- `class`;
- `attr-value`: one multi-valued dimension per attribute;
- `attr-present`;
- `pseudo`;
- `keyboard-focus`: one logical dimension that forces `focus` and `focus-visible` together, the way a real Tab does;
- `context`;
- `media`: `prefers-color-scheme`, `prefers-reduced-motion`, `forced-colors`, the `hover` and `pointer` features, and width ranges;
- `container`.

An attribute's values are one dimension, so they are exclusive by construction.

**Exclusive groups** across dimensions come from only two sources:
1. an exhaustive model binding (§ 4);
2. a project declaration in `.agnt.kdl`, such as `design-library { exclusive "btn--sm" "btn--lg" }`.

Declared groups must be disjoint. Overlapping groups are refused when the config loads, which is what keeps the counting in § 4 exact. BEM naming (`--sm`/`--md`/`--lg`) is shown as "probably exclusive (naming)" but is never used to prune states.

**Logical assignment and evidence:**
- An **assignment** is one value per dimension, serialised canonically (dimensions sorted by id, then `id=value`). Its hash is the **logical key**.
- **Evidence** is one capture of an assignment, keyed by family, example identity, base variant, assignment and environment. Environment means viewport width, the emulated media values and the Chrome version.
- Several pieces of evidence can share a logical key; each is kept.
- A dimension the capture did not measure is recorded as `unknown`, never as base. For example, a live capture doesn't know which pseudo-classes held.
- **Edges** connect evidence that has the same example identity and environment and differs in exactly one dimension.

**The evidence record** (new `StateGraph`, versioned `designlib.states/1`) holds:
- the assignment and its logical key;
- the example identity;
- the environment;
- the matched rules, from `getMatchedStylesForNode`, with the selector index that matched and its at-rule context;
- the computed longhands for the tracked set: today's fields plus `outline-*`, `opacity`, `filter`, `cursor`, `transform`, `text-decoration`, `visibility`, `pointer-events`, `width` and `height`;
- the screenshot with its padded rect (§ 3), plus contrast, target size and tokens;
- `reachable`, with its evidence (§ 4);
- `render`: `pure`, `impure: <reason>`, or `not_rendered: <reason>`;
- `origin`: `rendered` or `captured`.

The new record sits **beside** today's hover/focus `States` map. It doesn't replace it, so the existing crawl output keeps working unchanged (`obs.go:328-333`). Once S2 ships, `readStates`' hover and focus capture becomes the first two pseudo dimensions.

## 2. Extraction: from stylesheets to dimensions

**One stylesheet pipeline. The browser parses all CSS.**

1. **Sheets.** CDP `CSS.styleSheetAdded` enumerates document, shadow-root and adopted sheets, each with its owner.
2. **Rules.**
   - Same-origin and constructed sheets are walked through CSSOM `cssRules`, recursing into `@media`, `@container`, `@supports`, `@layer`, `@scope` and nested style rules.
   - Cross-origin sheets are read with `CSS.getStyleSheetText`, loaded into a `new CSSStyleSheet()` with `replaceSync`, and then walked the same way.
   - An `@import`ed sheet arrives as its own `styleSheetAdded`.
   - Unread sheets are counted and listed by URL. A sheet without a URL uses `inline:<owner tag>#<index>`, with `constructed` for an ownerless sheet.
3. **Nesting.** Nested selectors are made absolute the way the CSS Nesting spec does it. Each `&` becomes `:is(<parent>)`. A nested selector with no `&` gets `& ` prepended if it begins with a combinator (`> .x`, `+ .x`, `~ .x`), and `& ` (descendant) otherwise. CDP's `nestingSelectors` is used as a cross-check in tests. Anything that can't be resolved is counted as **unresolved**.
4. **Selectors.** Each absolute selector list is parsed with **parsel** (MIT, about 2.3 kB gzipped, [GitHub](https://github.com/LeaVerou/parsel)), vendored with its licence. No Go library exposes a selector AST: cascadia and ericchiang/css are only matchers, and tdewolff/parse is a lexer.

**Classifying each selector.** The steps run in order, per variant of the family, except that row 8 (structural) is checked first: a selector with any structural part is structural. Otherwise the first step that applies wins. Row 6 needs a BEM prefix match or an observation. Unmatched static selectors such as `.footer` and `.p-4` go in `unmatchedStatic`.

| # | Subject compound (rightmost) | Result |
|---|---|---|
| 1 | Has a pseudo-element (`::before`, `::after`, `::placeholder`, …) | The rule styles a pseudo-element of the subject. It is classified on the originating compound by steps 2–8, and recorded with `pseudo-element: <name>`. Its effect is read from `pseudoElements` in the matched styles. |
| 2 | Uses `:host`, `:host()` or `::slotted()` | Match the host against host examples and the slotted argument against examples assigned to a slot of this root. `:host(.x)` yields `self.class.x` even when the class is absent. Record unmatched selectors in `shadowScoped`. |
| 3 | Only a type selector or `*`, plus state parts (`a:hover`, `button:disabled`) | **global**. Listed once, under "global states". |
| 4 | Has a class carried by every example **of this variant**, and the rule has no other class (`.btn {…}`, `.hover\:bg-blue-600:hover`) | That class is an **anchor**. The remaining parts are state parts. This is how utility-first CSS works: `hover:bg-blue-600` is an anchor class of the variants that carry it, and `:hover` is the state. |
| 5 | Has an anchor class **and** another class (`.btn.is-loading`) | The other class is a **modifier** of that anchor, and becomes a state dimension **even when every example carries it**. A rule that pairs it with the anchor is the evidence that it is a modifier. This guards the uniform-state family where, for example, every crawled button was loading. |
| 6 | A single class C carried by some examples, or a BEM modifier (`.btn--primary`) | A **standalone modifier**, matched through a separate **prefix index** (BEM `block--mod`, `block__elem--mod`) against the family's anchors. Confidence `high` if C was observed on an example of this family and on no other family, `medium` if observed on several families, `low` (naming) if never observed but its prefix matches an anchor. |
| 7 | State parts only, without a class, type, ID or other stable subject (`:hover`, `[aria-busy]` alone) | **unresolvable**. Counted and listed up to 200. |
| 8 | Contains `:has()`, `:nth-*`, or `:not()`/`:is()`/`:where()` over structural arguments | **structural**. Recorded and counted, not varied. |

**State parts inside `:is()`, `:where()` and `:not()` are read like plain state parts when their arguments are**:
- simple state parts. These become `any-of` (or `none-of` for `:not`) over those parts. This is Tailwind v4's `:where()` wrapping.
- a relational pattern: `<compound-with-state> *` (descendant) or `<compound-with-state> ~ *` / `+ *`. These become a `context` dimension anchored on that compound. This is Tailwind's compiled `group-*` and `peer-*`. The exact patterns come from the S0 compiled fixtures.

**Other selector parts:**
- **Ancestor and sibling compounds.** State parts on compounds other than the subject (`.dark .btn`, `.group:hover .x`, `.peer:checked ~ .x`) become `context` dimensions, anchored on that compound's stable part and keeping the combinator kind.
- **Attributes** are split two ways. `[data-state]` with every example carrying it is stable presence. `[data-state=open]` and `[data-state=closed]` are values of one `attr-value` dimension, whatever the examples currently hold.
- **At-rules.** `@media` and `@container` conditions become `media` and `container` dimensions. `@layer`, `@supports` and `@scope` are recorded but are not dimensions.
- **Candidate check.** A rule applies to a variant when an example `matches()` the selector with its state parts removed, re-parsed by parsel. The browser does the match. For row 6 the example itself must carry the modifier or its inferred block. Row 7 applies only to a state-only subject.

**Bounds.** These hold per crawl and are reported when hit:

| Limit | Value | When hit |
|---|---|---|
| Rules indexed | 50,000 | The rest are counted as `not indexed` |
| Dimensions per family | 32 | Kept by confidence, then by rule count. The rest are listed |
| Values per dimension | 16 | Kept by rule count. The rest are listed |
| Planning time per family | 2 s | Planning stops there and the remainder is listed |

**S1 extraction decisions (2026-12-18)**

S1 accepts the shapes below after CSSOM parsing. Each selector-list branch is independent. Check row 8 on the complete authored branch before expanding positive alternatives. A structural argument anywhere in `:is()`, `:where()`, `:not()`, a host or a slot makes the whole branch structural, counted once with its original text. For example, `.btn:is(:hover,:first-child)` supplies no hover witness. The last compound is the subject. A witness is one conjunction, and separate witnesses are alternatives. An unsupported shape produces a counted `unsupported: <shape>` diagnostic with the selector and contributes no partial conjunction. Limits and parse failures have separate diagnostics.

| Selector shape | Dimension or witness, or reason for exclusion |
|---|---|
| Type, universal, ID, stable attribute, `:root`, `:scope`, `:lang()`, `:dir()`, `:any-link` | Browser candidate constraints. A bare type or universal with only state parts or media/container conditions is global (row 3). Only a document sheet supplies global rules. In a scope it needs an eligible example. In an open shadow root, type rules belong to matching local examples. Without one the branch counts as `unmatched` and makes the summary incomplete. Global predicates undergo the same grammar and contradiction checks as variant predicates. The unique selector list stays in `global`. Each accepted conjunction retains its rule, assignments and ordered at-rules in `globalWitnesses`. A rule with no state after classification is static. |
| Subject classes, including escaped utility names | Rows 4–6 after combining observations across routes. Each modifier produces `self.class.<name>` on. An unowned state-only subject is `unresolvable`. |
| `:hover`, `:active`, `:focus`, `:focus-visible`, `:focus-within`, `:disabled`, `:enabled`, `:checked`, `:indeterminate`, `:invalid`, `:valid`, `:user-invalid`, `:user-valid`, `:required`, `:optional`, `:in-range`, `:out-of-range`, `:placeholder-shown`, `:open`, `:popover-open`, `:target`, `:target-within`, `:visited`, `:link`, `:read-only`, `:read-write`, `:autofill`, `:fullscreen`, `:modal`, `:picture-in-picture`, `:playing`, `:paused`, `:buffering`, `:stalled` | A flag on the subject or related element. Subject `:focus-visible` gives `self.keyboard-focus`. Only positive subject `:focus` folds into it, and only in a separate conjunction. Extraction does not guarantee CDP can force the state. |
| `:has()`, `:empty`, first/last/only child or of-type, nth-child, nth-last-child, nth-of-type or nth-last-of-type, including inside functions | Structural (row 8). Count and list without varying. |
| Any other pseudo-class outside the logical and shadow forms below | Unsupported pseudo-class. No matching against its current state. |
| State attribute presence and comparisons with `=`, `^=`, `$=`, `*=`, `~=` or `&#124;=` | One tagged attribute domain per anchor and name. Selector and observation names fold only ASCII A–Z. For example, `data-Ä` and `data-ä` are distinct. A whitespace-containing or empty token operand is unsatisfiable. Namespace and case modifiers on state comparisons are unsupported. |
| `:is()` or `:where()` over supported alternatives, including Tailwind group and peer forms | After the structural check, separate positive choices and validate each independently in canonical order. Preserve the functional boundary for matching. A compound combines the predicates in each alternative. |
| `:not(.cls)` or a list of single subject classes, plain state flags or presence tests | Require the class or flag off, or the attribute absent. Negating a list requires all alternatives false. A single class inside `:is()` or `:where()` also supplies a negative class predicate. A class negation on a type such as `button:not(.muted)` supplies a self modifier and excludes row 3. `:not(:focus)` always gives `self.pseudo.focus` off. |
| Pure stable negation such as `.btn:not(.modal .btn)` | Keep the entire negation in the browser candidate. Its classes supply no dimensions. |
| Negated ancestor classes, including through logical wrappers, such as `:not(.dark) .btn` and `.card:not(.primary) .btn`, mixed state/stable negation or negated value comparisons | Unsupported. A single inverse flag cannot express the required ownership or comparison. |
| Descendant or child chains, or a single adjacent/general sibling relation | Context flag or attribute on the qualified ancestor or sibling. In `.dark .group:hover .btn` the two anchors are `ancestor(.dark)` and `ancestor(.group)`, with paths `:scope .group *` and `:scope *`. A state spanning a multi-hop sibling chain is unsupported. |
| One ordinary pseudo-element, including after `::slotted()` | Keep its name on the originating subject's witness. Multiple or functional pseudo-elements other than the slot form are unsupported. |
| `:host`, `:host(compound)`, single-alternative wrappers and host state suffixes such as `:host[aria-expanded=true]` | Host example, with self predicates including classes in the host argument. A descendant chain such as `:host(.dark) .wrap .btn` gives `host.class.dark` with path `:scope .wrap *` for an example in that root. A single direct child is supported. |
| Stable slot selector followed by `::slotted(compound)` | Check the assigned slot in this root, then extract the argument's subject conditions. Dynamic prefixes such as `slot:hover` are unsupported because the slot would need a separate state anchor. |
| `:host-context()`, multiple shadow predicates, a host sibling, a direct host child followed by further hops, scoped shadow subjects or other unrepresentable shadow forms | Unsupported shadow ownership. A recognized but unrelated shadow rule is excluded without a completeness penalty. |
| Nested child of a selector list | Resolve each parent branch independently, charging the rule key once. Multiple `&` references or a reference under `:not()` with a parent list are unsupported. Distinct references can choose different parents and negation must exclude the entire union. |
| Nested explicit `@scope` roots with optional stable limits | Resolve roots from the inside out. Each outer root contains the next root, and no limit may intervene between its root and the subject. Bind `:scope` to the innermost matching root, including a root subject. Implicit roots, relative limits and state-dependent scope boundaries (including context classes such as `.dark` and `.is-open`) are unsupported. |

- Each navigation creates the `agnt-css-states` isolated world in the content frame. Discovery and extraction share its document and built-ins. The daemon retains up to 500 author stylesheet headers per frame and 2,000 across frames. Keep only IDs (at most 256 bytes each), the bounded URL, owner node, length and loading, inline and construction flags. Discard titles and source maps. Only live content-frame headers qualify. They are read in stylesheet ID order. Different texts or an omitted header for the URL make it unread with reason `ambiguous`. Each frame tracks up to 2,000 distinct omitted URLs and 16 KiB of URL text. Overflow makes that frame uncertain. If CSS header discovery was unavailable before navigation, `headerDiscoveryCut` marks the reading incomplete even when CSSOM succeeds. Frame accounting admits 4,000 distinct frames per navigation. A successful URL costs its text size once against 4 MiB of retained text. A separate 8 MiB read budget charges every CDP text request including duplicates and failures, using at least the declared length or one byte. The daemon charges escaped text, URL maps, variant examples and string lists before serialization. Serialized extraction options, including at most 50,000 known rule keys, must fit in 8 MiB. The reader reconciles live headers by URL or inline owner kind, including multiplicity. A shared adopted sheet counts once for this check. Chrome can report a built-in disclosure sheet for `<details>` as regular. The reader excludes a sheet when CDP verifies that its owner belongs to a user-agent shadow root. Headers left over after walking the content frame and its open roots appear in `unread` with reason `not reachable`, including sheets hidden in closed roots.
- Discovery visits each sheet object once, including imports and adopted sheets. Disabled sheets are skipped and counted by the reader. Preliminary lookup and retained references each have a 200-entry limit, 2 KiB per URL or reference field and 256 KiB of JSON in total. The reference budget applies across the crawl and again during store merge. Omissions appear in `sheetLookupCut` or `refs_cut`.
- CSSOM and CDP text imports inherit the parent conditions. The text reader scans the import prelude, skips comments, decodes CSS escapes and resolves URLs against the importing sheet. The daemon uses Go URL resolution to find candidate texts. The reader requires an exact browser-resolved URL match. Missing texts and malformed imports count as unread. An unsupported prelude spelling, including escaped layer names and escaped at-keywords, gives `unparsed prelude`. Already parsed imports and the sheet’s ordinary rules still contribute. CSS escapes for zero, surrogates and values above U+10FFFF decode to U+FFFD. Bare `layer` is anonymous. Invalid or empty `layer()` and `supports()` qualifiers are unread, even if a valid import supplies the same URL. A URL may occur under several media, layer or supports conditions. Repeated traversal of one supplied child text consumes one header per URL per root, including a diamond import. Separate shadow roots reconcile their own imports. Distinct live sheet objects each consume their own header. An active import path breaks cycles even if conditions change. The text walk keeps fixed-size fingerprints of the URL and ordered conditions for up to 50,000 visits per page. The text parser admits up to 16 Mi UTF-16 code units per page including repeated imports. Excess visits and parsing work count as `sheetsCut`.
- A rule key fingerprints the sheet and CSSOM index path. External identity includes the URL and a content hash of live CSSOM serialization or supplied fallback text. Inline and constructed sheets get a page-wide occurrence number per content hash on first encounter. Each sheet object is visited once per root. The reader caches each object’s digest for the synchronous extraction. Shared adopted objects keep the same number in every root, even when distinct objects with identical content precede them. CSSOM hashing streams the first 50,000 top-level rule serializations, using the same ceiling on revisits with no remaining budget. Reads count observations and rule totals count distinct keys.
- Structural checks include host and slot arguments and precede shadow diagnostics. The crawler supplies string selectors resolved with `document.querySelector`, which cannot enter shadow trees. Ordinary shadow-internal rules and host-qualified descendants therefore appear in `shadowLocal` during a crawl. The reader can also resolve an explicit `{host, selector}` example by querying the named host's open shadow root. The reader checks a host’s stable type and the direct-child relation for `:host(...) > .btn`. A host inside a single-alternative `:is()` or `:where()` can also be the subject. For a shadow descendant, `host.class.dark` targets `example.getRootNode().host`. Direct hosts must themselves be examples. Slotted examples must be assigned to a matching slot in that root. A trailing pseudo-element belongs to the slotted example. Unowned host and slot rules appear in `shadowScoped`.
- Each page reports distinct resolved elements and failed example selectors. It retains exact class counts, including zero, for subject classes in emitted records plus up to 64 other observed classes per variant. Missing counts on a truncated sample make uniformity unknown across routes. Affected records are skipped and counted in `classUnknown`. Each branch is processed as soon as its terminating comma is reached. A malformed suffix cannot erase an earlier branch. Each branch tests its stable selector with subject classes removed, recording the classes matching elements carry. Ownership requires an observed subject class or the block of a single BEM modifier. A stable subject without classes can also supply context. An unobserved standalone state name such as `.is-active` goes in `unresolvable`. With a stable subject such as `div.is-active` it goes in `unmatched`. Row 3 inspects the effective type or universal subject through functional wrappers and nesting.
- Go sums counts across retained routes before rows 4–6. A page retains even a locally uniform standalone class rule with no other conditions. A uniform class anchors even when its name contains `--`. In a uniform pair prefer a plain block over a modifier-like name, then use selector order. The other classes are modifiers. Multiple classes without an anchor go in `noAnchor`. A standalone modifier can be observed without its block. A prefix-only match requires a verified block anchor on this variant across the crawl. An observation of the modifier on any route of the variant supersedes a prefix-only inference. Failed inferences appear in `prefixNotAnchor`. The variant’s combined class counts also determine `observedHere` for negated and host classes. Naming alone supplies weak evidence. A unique observation cannot establish exclusive ownership if a truncated sample from any other family lacks a count for that class. Such decisions for rows 4, 5 and 6, including the anchor of a witness, get `medium`, carry `ownershipUncertain` and count once per affected variant dimension. An explicit zero establishes absence. Confidence takes the strongest individual source after family ownership is known. Zero resolved examples make a variant unresolved. Both the thin count and the denominator of `thinShare` exclude these variants.
- Stable candidates preserve the selector tree and combinators. An authored empty `:is()`, `:where()` or `::slotted()` is unsupported. A supported argument that becomes empty after removing state predicates uses a wildcard for matching. In `.panel:is(.outer .group):hover .btn` the anchor is `ancestor(.panel:is(.outer .group))`. A state-only wrapper such as `:where(.dark)` anchors on `.dark`. Pure state negations require the opposite flag. Malformed selectors are unresolved. Context classes such as `dark`, `light`, `theme-*`, `is-*` and `has-*` use the other stable parts as their anchor when available. A wrapper that leaves one stable class after removing a state is redundant in a context ID. Both `:where(.group:hover)` and `.group:hover` use `ancestor(.group)`. Child and descendant chains retain the full stable prefix. A state-only intermediate preserves its hop with a wildcard, so `.outer > .dark > .group:hover .btn` uses `ancestor(.outer > * > .group)` for hover. Each dimension lists its `paths` and each witness selects one per ID in `contexts`. A path’s `combinator` is the first hop (`child` or `descendant`). Its `path` starts at the state-bearing element and ends at the example, as in `:scope > .inner *`. A multi-hop predicate involving a sibling, such as the checked peer of the wrapper in `.peer:checked + .wrap .btn`, is unsupported with reason `multi-hop context`.
- State attribute names are `aria-*`, `data-*`, `open`, `disabled`, `checked`, `selected`, `hidden`, `required`, `readonly`, `multiple`, `inert`, `dir`, `popover` and `contenteditable`. The shared pattern requires at least one letter, ASCII digit, underscore or hyphen after the aria or data prefix. Other characters in those suffixes are unsupported. Unrelated attributes stay stable. Uniform positive presence is stable. A negated presence test supplies only `absent` evidence, even after promotion. Bare `absent` and `present` denote absence and any presence. Comparisons promote the family's dimension to value evidence and retain the operator, including `=absent` for the literal string and `^=pre` for a prefix. Predicates may overlap. A compatible equality subsumes presence and matching operators. Multiple different operators without a proving equality are unsupported. Values count distinct supporting keys, including explicit zero weights. Empty domains are dropped and counted. Pruning the last positive value removes a witness-less synthetic absence from that variant. An explicit negative witness still establishes absence.
- Media and container dimensions have independent ownership per variant. Each comma alternative is evaluated separately. Screen and all accept `only`. The text scanner accepts `and(` and boolean features. A boolean feature expands to its active values, for example `reduce` for reduced motion, `coarse` or `fine` for pointer, and `width>0` for width. Unsupported alternatives go in `media.unparsed` and contribute no environment. Rules without a supported environment count as `mediaSkipped`. A two-sided width range must use the same direction on both sides. Mixed directions go in `media.unparsed`. Width bounds in one conjunction intersect into one normalized value such as `768px<=width<=1024px`. Mixed nonzero units are unsupported. Sources and witnesses retain enclosing conditions including supports, layer and scope. Only unmodeled groups that may contain style selectors, such as `@starting-style`, appear in `atRulesSkipped`. Keyframes, font declarations, page rules, property and counter definitions, view-transition declarations, namespaces and charsets cannot contribute style selectors.
- Witness `all` contains structured `{id, value}` pairs sorted by ID and then value, with one pair per dimension. Either string can contain `=`. The reader checks each dimension ID, anchor, path and value against 200 UTF-8 bytes before emission. An overlong condition makes its branch unresolved. Sibling alternatives remain eligible. The live Go decoder ignores precomputed dimensions and anchors. It validates each record’s ID, kind, anchor, path, domain and operator together before accepting the conjunction. Contradictory and unsupported conjunctions are counted and listed in `unsatisfiable` and `unsupported` before adding dimension evidence. Opposite pseudo-classes conflict only on the same anchor. On each anchor independently, visible focus implies focus and focus within, focus implies focus within, and user-valid and user-invalid imply valid and invalid respectively. Negating any implication makes the conjunction unsatisfiable. Chrome matches an indeterminate checkbox as `:indeterminate:not(:checked)`, even when its checked property is true. Therefore the two positive CSS predicates conflict. Only an actual context predicate can make an unanchored subject context-only. The `value` attribute does not prove that a control’s live value is nonempty. Plain anchor rules and empty conjunctions count as `static` and supply no witness.
- Each authored selector-list branch has its own 65,536 UTF-16 code unit nesting limit in both the browser and Go. The JSON budget counts UTF-8 bytes. Each child alternative expands against at most 256 parents and 1,572,864 code units of parent products. `nestingCut` counts omitted products. A compound expansion has a budget of 4,096 terms per alternative, including terms copied when a conjunction forks. Exhaustion drops the alternative whole and increments `compoundTermsCut` and `unresolved`.
- The reader admits up to 50,000 class and state attribute observation entries per page, including explicit zeroes. Names are bounded at 200 UTF-8 bytes. `observationEntriesCut` counts refused insertions. Retained entries keep exact counts. Missing names in incomplete observations cannot establish absence.
- The reader keeps full selectors on global witnesses. For a global selector longer than 200 bytes it stores the full selector’s SHA-256 in `selectorHash` before shortening the display string. Deduplication and `lowShare` use the full identity. Shortened summary entries show the first 12 hex digits of the hash.
- Functional expansion stops at depth 32, 256 branches or 1,572,864 cumulative selector code units. Media branches accept up to 65,536 code units and 256 tests. Products stop before exceeding 256 environments. Each expansion limit rejects the failing branch. Recursive walks stop at depth 64. The browser collects at most 8,192 raw candidates and 8,192 standalone class observations per variant, plus 8,192 global candidates per page. The respective input cuts are `candidatesCut`, `anchorsCut` and `globalCandidatesCut`. After normalization and deduplication, retain at most 64 distinct witnesses per rule branch and 4,000 per variant across routes. Global evidence has the same branch cap and its own 4,000-conjunction budget. Compute global share from unique validated selectors before applying the independent 200-entry display limit. A display cut (`globalCut`) preserves completeness. A lost global witness (`globalWitnessesCut`) makes the result incomplete. Identity includes variant, rule key, selector, canonical conjunction, ordered at-rule context and pseudo-element. Duplicates count in `witnessesDedup`, cuts in `witnessesCut`. The merge admits 128,000 input terms per family (4,000 × 32), charging each class and template and at least one term per record. Excess records are skipped whole and counted in `mergeRecordsCut`. Observations and distinct rule keys still count. The reader hashes the full ordered at-rule array into `atHash` before shortening each display entry to 200 bytes. The hash participates in witness identity. `atCut` counts shortened entries. Unread and text-fallback URLs retain up to 2 KiB. Diagnostic lists retain up to 200 entries and summary lists deduplicate observations.
- The daemon reserves the remaining rule budget for evaluation, validates identities and refunds unused capacity. Known keys remain readable at zero budget. Skipped style rules and descendants count toward `notIndexed`. Above 1.5 MiB of UTF-8 JSON the browser returns only size, counts, spend and keys. Verified new keys are charged. After attaching references, the daemon checks serialized size again, removing references first and retaining only failure and accounting if necessary. Failed reads persist by route in `failedPages` and `cuts`. Retained routes without a reading, including pages from before S1, appear in `missingPages` and count toward `pagesMissing`. They make the summary incomplete. A successful empty reading remains complete.
- **Completeness.** `complete` means the crawl retained all evidence within this grammar and every state branch was classified. Failed pages, unread sheets, skipped conditions, unindexed rules, unresolved examples or selectors, rejected records, unsatisfiable conjunctions and evidence cuts make it false. This includes `unmatchedScopedGlobal`, `mediaSkipped`, `unresolvable`, `unsupported` and any `shadowScoped` shape also diagnosed as unsupported. The summary lists the causes in `cuts`. Static, structural, disabled and unrelated shadow-local or unowned host/slot rules are intentional exclusions. Ordinary `unmatched` counts are per route and a shared rule may have examples on another route. A scoped global without an eligible example also increments `unmatchedScopedGlobal`. Global states are reported separately. Sampling five display sources, shortening at-rule display text and deduplicating witnesses leave completeness unchanged.

**Confidence:**
- `high`: rows 4 and 5 with an unshared family class anchor on a variant with 3 or more examples, or row 6 observed on this family only.
- `medium`: a variant with fewer than 3 examples (**thin**), a shared base class, or row 6 observed on several families. A constrained subject without a family class anchor, such as `button:not(.muted)` or `button[type=submit]:disabled`, also gets `medium` even with three or more examples. Context-only evidence stays `low`.
- `global`: row 3.
- `low`: row 6 by naming only, or a rule that applies only through an ancestor or sibling chain with no family class in the subject.

Findings are made only on `high` and `medium` dimensions, plus the probes in § 4, which don't depend on any rule. The report's first line gives the share of `low` and `global` dimensions and of thin variants.

**JS-only states** (inline styles set by script, or classes with no rule) are not in the CSS. They enter only as captured evidence (§ 4). The report keeps "styled but never seen" separate from "seen but not styled by any rule". A conditional template class that no crawled instance carried is reported as "classes in source not seen at run time" only when the crawl's authoring step has read the source.

## 3. Rendering: sealed and disposable

**Where.** Rendering is opt-in on the design-library crawl. Set `states: true` for a crawl or `render-states true` in the approved `design-library` block. An explicit crawl option wins. The crawl records `states_rendered` and, when false, `states_skipped`. Discovery runs on every crawl.

The renderer uses the crawl’s headless Chrome. Each witness gets a fresh disposable browser context with a measured base. A bundle groups the evidence for one example.

**Sealing, in order:**
1. Create the context.
2. Enable auto-attach (`Target.setAutoAttach`, `flatten`) so that every frame, worker and service worker target is attached before it runs.
3. Load the example's route with the crawl's setup (crawl spec §3). Personas and seeds need the crawl's **breakable** mode; in guarded mode, only routes that load with no setup are rendered, and the rest are `not_rendered: needs setup`.
4. Wait for load to settle, then **seal**:
   - `Network.emulateNetworkConditions({offline: true})` and `Network.setBypassServiceWorker(true)` on every attached target;
   - `Fetch` interception on every attached target for all resource types.

   While sealed, every intercepted request fails with `BlockedByClient`. A GET for an image, font or stylesheet marks the node `impure: resource not cached`. Any other request marks it `impure: the page made a request`. CDP has no documented cache-only reply.
5. **Open channels.** If the page holds an open WebSocket, EventSource or WebTransport connection (from `Network.webSocketCreated` and the EventSource and WebTransport events since load), the current context is **refused** (`not_rendered: open connection`) unless the crawl is in breakable mode. In breakable mode every outbound provider is verified as a mock (crawl spec §1), so a reaction can't reach anything real. S0 showed that offline emulation does **not** silence already-open connections (`TestS0_OfflineVsOpenSocket`), so the renderer disposes of that context. Opening a channel during a sealed observation counts as `impure: the page made a request`. Neither verdict changes evidence from another context.

**Freeze motion.**
- Inject `*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important}`.
- Set `Animation.setPlaybackRate(0)`.
- After each change, wait for two animation frames and `document.fonts.ready`.

**Apply, in place.** The page is disposable, so states are applied to the example itself.

1. **Fidelity gate.** Read the example with no change. If its tracked longhands differ from the crawl's capture of it, every node in the bundle is `impure: base differs`.
2. **Self state:**
   - classes and attributes are set directly;
   - `pseudo` is forced with `forcePseudoState`;
   - `keyboard-focus` forces `focus` and `focus-visible` together.
3. **Ancestor context.** Apply the state to the nearest existing ancestor that matches the anchor's stable part. That means a forced pseudo on `.group`, or a class or attribute on `html` for `:root.dark`. With no such ancestor, the node is `not_rendered: needs ancestor <selector>`.
4. **Sibling context.** Same as ancestor context, on the nearest preceding matching sibling. For `adjacent`, it must be the immediately preceding element.
5. **Media.** `Emulation.setEmulatedMedia` sets `prefers-*`, `forced-colors` and `prefers-contrast`. The render browser is launched with a mouse (`--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4`), so `(hover: hover)` and `(pointer: fine)` hold by default. `(hover: none)` and `(pointer: coarse)` come from `Emulation.setTouchEmulationEnabled`, only in their own bundle, because turning it off does not restore hover (S0). Widths use `Emulation.setDeviceMetricsOverride`. After applying, `matchMedia(<condition>).matches` is read back; a condition that doesn't read back true is `not_rendered: media not realised`.
6. **Container.** Set the inline size of the element's nearest container whose name matches the query; for an unnamed query, the nearest container of any name. Then confirm with `getMatchedStylesForNode` that the rule's `containerQueries` entry matched.
   - With no container of that name, the node is `not_rendered: needs container <name>`.
   - After resizing, the element's border box must still intersect the document's scrollable area and lie inside that container. Otherwise the node is `impure: container resize`.

**Watch, during the settle window of each node.** A node is `impure: <what>` if any of these happens:
- the document or any open shadow root mutates in a way agnt didn't make itself (MutationObserver with `subtree`, `attributes`, `childList` and `characterData`);
- a request is made while sealed;
- a console error is logged.

Property-only changes, canvas drawing and reactions that come after the window are **not detectable**. Findings about such elements are marked with that limit.

**Read:**
- the matched styles, including pseudo-elements;
- the computed longhands (`CSS.getComputedStyleForNode`);
- a screenshot of a **padded rect**: the border box grown by the larger of 16 px and, for every box-shadow, |offset| + blur + spread, plus `outline-width` + `outline-offset`. Pixels are compared only between screenshots taken at the same rect, at device scale factor 1, in sRGB.

**S2 rendering decisions (2026-12-18)**

- S2 implements the capture portion of §1. Contrast, interactive target size and token attribution are deferred to the findings work in §§6.4–6.5. The padded screenshot rect includes surrounding pixels and cannot stand in for the target size. Missing derived values are unknown.
- A declared exclusive group applies to the actual example. After the class edits and again on both measurement passes, enabling a member requires it to be the only member present. Refuse a conflict as `not_rendered: exclusive classes <names>`. Never invent additional changes to the logical assignment.

- Only successful S1 observations from this crawl supply routes. Families sort by display name then fingerprint, variants by fingerprint. Use the first selector on the first sorted route, navigate its concrete landing path and store the route template. Check the settled content frame’s pathname before sealing and at capture time. A different path gives `not_rendered: route changed`. Each variant gets a base and the distinct high- and medium-confidence witness conjunctions in S1 order. Rule confidence is retained before dimensions merge. Touch witnesses get separate bundles.
- Assignments list changes to the example. Their canonical string is a JSON array of sorted `id=value` strings with `%` and `=` escaped in IDs. The key is the first eight bytes of SHA-256 in hex. Edges use evidence indices because keys can repeat. For a value dimension, `absent` removes an attribute, `present` requires presence, `=value` is a literal and `~=word`, `|=lang`, `^=prefix`, `$=suffix` and `*=part` are predicates. The renderer preserves an attribute that already satisfies its predicate. For `~=word` it appends the missing token and checks that all original tokens remain.
- The renderer opens the first target in each fresh browser context with `newWindow: true`. Chrome rejects an explicit tab request when that context has no window. The disposable page suppresses creation of the proxy's own `/__devtool_metrics` transport before navigation. Navigation waits for guard setup and has a separate deadline. Preparation, each capture and each reset get fresh 30-second limits under the crawl lifetime.
- The guard enables Fetch before resuming targets. For a paused service worker it also waits for child auto-attachment setup, then sends Runtime and Network setup before resume. Chrome defers replies until startup. Site workers require known ownership and an unsealed context for those commands to overlap. Readiness requires every acknowledgement. The seal precedes static asset routing. Pages and frames acknowledge offline emulation and service worker bypass before measurement. New ones acknowledge both before resume. A disposable context that attached a site shared or service worker is refused with `not_rendered: shared or service worker`. After sealing, new site workers of either kind stay paused until disposal. For a paused Chrome component service worker with known ownership on the reserved `chrome-extension://` scheme, Fetch and child auto-attach acknowledge first. If the context is sealed, the guard queues Runtime, Network, offline and bypass controls before resume. All controls and resume must acknowledge before readiness. Chrome can expose their constructors too late to confirm a wrapper before worker code runs. Dedicated workers inherit HTTP interception. Offline emulation alone can let their sockets through. In disposable contexts the guard wraps WebSocket, WebSocketStream, EventSource and WebTransport in dedicated workers before resume. It requires a positive installation result and activates the block at seal or before a new worker resumes. Reserve the dedicated worker’s WebTransport property even when Chrome has not exposed its constructor yet. Blocked attempts count as requests. The page guard refuses WebTransport. These measures cover the tested Chrome target lifecycles and do not prove isolation for every future transport. Any browser-level service or shared worker with unknown context ownership prevents certification, including workers from cross-origin frames. After disposal, drain the guard’s own socket with a browser round trip before removing the seal and detached-session ownership.
- At seal time and after each observation window the guard waits for each attaching target to finish setup and for a round trip on every flattened session, then checks membership again on its reader. A missing acknowledgement, incomplete setup or lost target during a command fails closed with `not_rendered: seal incomplete`. Clear load-time console errors only after the initial guard barrier and a round trip on the rendering session. The vendored chromedp delivers target events and command replies to listeners in FIFO order. The final watch reply fences that listener. The barrier has its own five-second deadline under the crawl lifetime, including command submission, socket contention and acknowledgements. A detached dedicated worker cannot submit another seal command. A worker failure stays with the owning browser context. The guarded design crawl refuses open WebSocket, EventSource and WebTransport channels. Only an already verified breakable crawl can waive this refusal. HTTP interception is counted at `Fetch.requestPaused`. A cache hit can emit `Network.requestWillBeSent`. That event alone is never evidence of an HTTP request.
- The walk and renderer use a 1280 × 800 CSS viewport at scale 1. On opt-in crawls, before forcing any legacy hover or focus states, the walk reads the tracked computed longhands with CDP and keeps a SHA-256 digest of the normalised map with the current example. Both reads use the same filter, 200-property limit and 1024-byte value limit, digest every tracked longhand Chrome returns, and require a core set that the findings read. A response without the core set gives `not_rendered: base unreadable`. Each fresh context measures the settled, scrolled base before applying a witness. A missing baseline refuses rendering. A different digest or legacy Style on the original base makes the bundle impure. Replacement contexts compare the ordered base matched selectors, a transient SHA-256 digest of the bounded CSSOM snapshot (excluding generated sizing identifiers), tracked longhands and pixels at the original padded rect against that base, with a channel threshold of 8/255. Require the same padding and motion checks, two identical screenshots and post-shot readback in the replacement context. A changed rect, style map or image gives `not_rendered: baseline mismatch`. When geometry prevents a base screenshot, keep the tracked values privately and check style fidelity without requiring base visibility or padding. If setup produced no reference, later witnesses report `not_rendered: baseline unavailable`. Setup errors retain their own reason, including `example unavailable`.
- Before a replacement applies any change, compare a private digest of the subject's state attributes, live pseudo-classes and surrounding state. Walk composed ancestors through slots and hosts to the root, every preceding element sibling that can serve as a witness, and the subject's subtree, whose classes can matter only once the state is active (`.b:hover .icon.on`). Include live selector state such as checked, indeterminate, disabled, invalid, open and placeholder-shown. On surrounding elements compare the truth of class, ID and attribute predicates from all readable author selectors, including inactive rules. Ignore generated IDs, nonces and timestamps that CSS cannot distinguish. For namespace-qualified attributes, and for attributes named by `attr()` anywhere in author CSS, compare candidate namespaces and values privately. With structural selectors, including `:has()`, compare the ordered tree, including following siblings, descendants and `:empty`. Some inputs leave the unchanged example identical and matter only to the active state, so on the subject, its composed ancestors and its subtree also compare the parsed inline `style` declarations and the Web Animations still attached (a finished `fill: forwards` animation keeps its values). Declarations are compared by property after parsing, so spelling, order and overridden duplicates do not count. Every ordinary declaration counts, because a state rule can consume any of them through `inherit`, `currentColor`, `em`, `%` or a container query. A custom property counts only when a readable author rule names it in `var()` or a `style()` query, or a counted inline declaration names it in `var()`, followed transitively. When a shorthand waits for `var()` substitution its longhands read as empty, so that element's canonical inline text is compared too and a reordering there can refuse. Not detectable: a property registered by script with `CSS.registerProperty` (no standard interface lists registrations; `@property` rules are in the sheet snapshot), and `var()` or `attr()` references in closed shadow roots, whose sheets cannot be read. Limit the comparison to 512 elements, 8,192 predicates, 8,192 referenced custom property names, 50,000 rule visits, 2 million predicate checks and 65,536 units of serialized state. Exhaustion gives `not_rendered: starting state budget`, a failed read gives `not_rendered: starting state unreadable`, and a changed digest gives `not_rendered: baseline mismatch`. The private comparison adds no attribute values to the evidence.
- An inspector stylesheet and playback rate zero freeze the page. The isolated world adopts the freeze sheet into each open application shadow root. Active animations and unsuppressed transitions on the subject or its pseudo-elements prevent certification. Walk assigned slots and shadow hosts for ancestor, motion, clipping and container checks. Inspect active animations inside open roots as well. It scans again around settle and at the end of observation. A new root counts as a mutation. Observers discard only the renderer's own attribute record, including during reset. The disposable shell skips theme updates to its hidden indicator stylesheet. Application sheets remain under observation. The observer skips the injected UI shadow tree and ignores changes to `style`, `data-agnt-scheme` and `data-agnt-motion` only on the original `#__devtool-root` shadow host. The guard observes exceptions and console errors on child frames and workers too.
- After two frames, font readiness and 100 ms, read back class membership, attribute predicates and `matches` for each requested pseudo on the resolved nodes. Keyboard focus on requires both `:focus` and `:focus-visible`. Off requires both to be absent. Read back forced pseudo combinations together on each node. A missing postcondition is `not_rendered: not realised <what>`. A rule witness requires its S1 rule key, selector text, selector-list index, pseudo-element and ordered at-rule path in the subject’s matched rules. Resolve the CDP sheet owner to its stable CSSOM sheet identity and rule index path. For CSSOM insertions without source ranges, group identical selector lists by sheet and at-rule path, sharing a single resolved author rule across element and pseudo matches. Use source positions to distinguish repeated selectors only when the corresponding group is complete. Refuse ambiguous attribution. Exclude inspector and user-agent rules. Missing proof is `rule not matched`, including when proof disappears after capture. An existing container whose intended rule did not match gives `container query unmatched`. Ambiguous mixed at-rule order and unrepresentable provenance refuse the capture. An oversized matched selector gives `not_rendered: selector budget`. CSSOM comparison retains the S1 witness alongside the validated canonical form. Storage requires nonempty keys and sources, matching source paths and corresponding selector and condition text, allowing spacing around explicit combinators and commas. Chrome’s query-container lookup must identify the resized node.
- Plan by assignment and complete realisation requirements. S1 carries each full media query and whether it could expand the whole condition. S2 verifies both the chosen branch and every enclosing query with `matchMedia`. Unsupported parts give `media not realised` even if another part holds. Width and container inline-size probes use integer CSS pixels, case-insensitive units and 16 px estimates for em and rem. Intersect bounds by resolved container node and account for padding and borders when setting a border-box inline size. Choose the rounded midpoint of the intersection after limiting the upper bound to available width, keeping the lower bound when space is insufficient. Height and unsupported container features are refused.
- Before observation adopt a sizing rule for each candidate container (up to 32) in its own root. A fresh random attribute supplies a numeric inline size via CSS `attr()`. Never write to the container’s inline style. Require a unique target throughout measurement. Scan up to 50,000 readable author rules across the document and open roots for the generated names. Adding an attribute leaves structural relationships unchanged. Even a wildcard namespace selector needs the local name. Refuse synchronous collateral DOM edits. A collision, unreadable selector set or exhausted comparison budget gives `not_rendered: container not sizable`. Chrome still has to match the intended query on the intended node. Verify the requested content-box inline size before and after screenshots, allowing 1/64 CSS pixel for layout rounding and another half pixel for integer client widths.
- Check geometry after every apply. Refuse a scrolled outer wrapper as `not_rendered: wrapper scrolled`. An empty or hidden subject, including one under a transparent ancestor or a zero-opacity filter, gives `not_rendered: not visible`. The viewport bounds root overflow and propagated body overflow when the root overflow is visible and containment permits propagation. Compare fractional clip and padding edges before rounding the shot out to device pixels. Fixed elements escape overflow until their containing block. Refuse transformed subject or ancestor geometry and components with unobserved child frames. A clipped subject cannot certify a complete capture. Container overflow is `impure: container resize`. Check the full padding against clipping ancestors, the frame, viewport and document. Exclude inset shadows and outlines with style none or zero width from padding. Check rounded clipping corners only where their bounding squares overlap the padded rectangle. Container containment allows 1/64 CSS pixel for layout rounding.
- Sample the centre and four quadrant centres through the proxy frame with Chrome’s inspector hit test, including pointer-transparent overlays. Every top hit must be the subject or a composed descendant. Report `covered by <selector>` or an unavailable hit test as a refusal. Compare the cover's full DOM path, sibling positions and attributes privately across loads. The display label may be truncated. This check can reject transparent elements. It cannot exclude occlusion between samples or prove the contribution of each pixel.
- Refuse any child frame, object or embed intersecting the padded rectangle as `not_rendered: unobserved frame`. Require a pixel contribution inside the subject border box. Take a private comparison shot with the subject suppressed by a paused zero-opacity animation, cancel it and verify the restored state. If that image is identical inside the box, a second probe inverts existing paint on an unfiltered subject. This distinguishes a white control on white paper in forced colors from empty paint. Skip inversion for fixed descendants or absolute descendants without an existing containing block at or inside the subject, including generated boxes. Check for a cover before attributing missing paint to a mask. Neither probe adds a fill. No detectable paint gives `not_rendered: not visible`. This also detects empty masks and clip paths. Partial or uncertain clips cannot certify a complete capture.
- The padding records the visible surroundings so an outline or shadow can be compared against the same background. It can contain other elements. For the same subject rectangle, and for the keyboard focus probe even when the rectangle changes, compare the shared area of the subject-suppressed shots against the unchanged base in the same media environment. A media change alone establishes a new environment. If combined with a local state, measure the media-only background before applying local changes. An unverified reference gives `not_rendered: media baseline unavailable` with the underlying reason in diagnostics. Keep scroll fixed for the keyboard focus probe. A channel delta above 8/255 gives `not_rendered: surroundings changed`. The exception is a resampled antialiased edge: a delta of at most 48/255 where each pixel stays within the range of the other render's surrounding pixels, or where it lies in the one-pixel ring around the subject's box, into which subpixel text spills. Focus-indicator checks get no such allowance. A changed layout outside those comparisons supplies no pixel attribution. This test cannot identify the owner of every painted pixel.
- Verify the assignment, matched rules and tracked longhands before geometry on both sides of two pixel-identical screenshots. Observe DOM mutations and inspector stylesheet events throughout. Check the bounded CSSOM snapshot and drain mutation records after the guard barrier. A detected change is an impurity. An unreadable stylesheet or inspector sheet overflow gives `not_rendered: stylesheet unavailable`.
- Production disposes the context after one witness. Tests also exercise reset and reuse under continuous observation. The reset comparison uses the same context’s baseline, including longhands, rect and pixels with a channel threshold of 8/255.
- A realisation or measurement refusal takes precedence over specific impurities, which take precedence over bundle-wide `base differs`. Keep secondary reasons in `diagnostics` and count only the final verdict. Crawl deadline expiry takes priority over a capture timeout. A missing measurement never defaults to pure. Limits of observation still include property-only changes, canvas drawing and reactions after the observation barrier.
- An empty plan publishes no graph and reports `no eligible states`. Use the [render budgets](../mcp-tools.md#render-budgets) for evidence storage. Count excess assignments and records that cannot fit the validated fields under `not_rendered.budget`. Truncated or inconsistent witness provenance counts under `not_rendered.invalid witness`. Only measured impurities count as `rendered_impure`. Earlier failures such as container overflow count as `unmeasured_impure`. A crawl with only refusals and unmeasured impurities reports `no states measured` when at least one such impurity occurred. Bound and sanitise page strings before storage. Limit each final serialised record to 16 KiB, 128 matched selectors and 4 Mi pixels per image. Reasons are bounded to 200 UTF-8 bytes. Budget the full SHA-256 shot key before writing the PNG. If the record only fits without it, retain the measurement and report `shot budget`. With `no_shots` compare transient pixels and retain no image. A measured state whose PNG cannot be retained keeps its computed-style proof and records `shot_unavailable` as `shot budget` or `shot storage failed`. A public evidence-size refusal does not invalidate a clean private baseline. A failed screenshot or failed pixel proof still prevents certification. Refusals keep no shot and have no edges. Pin every state image referenced by the last successful publication until atomic JSON replacement succeeds, including during a no-shots crawl or file-budget shedding. While a graph is published, defer intermediate crawl checkpoints until final publication. On save failure restore the previously published graph and shot references and remove unused staged images. On success release only superseded images. Loading checks record bounds, keys, referenced shot metadata, edges and counts. If the library exceeds the file budget, shed the graph and its shots before evicting pages. The crawl records the number of affected plans under `state graph file budget`.

## 4. What to render: evidence bundles

The planner schedules **evidence bundles**. A bundle is the set of renders on one example that one claim needs, and each witness uses its own sealed context in S2. Bundles are deduplicated: when two bundles share a render, it runs once.

| Bundle | Renders |
|---|---|
| **Base** | Each variant's example, unchanged |
| **Rule witness** | For each `high` or `medium` rule: the smallest assignment that satisfies its state parts, **plus its counterfactual partner**, which is the same assignment minus the rule's last state part. A compound like `.btn.is-loading:hover` thus gets both `is-loading+hover` and `is-loading`. |
| **Probes**, independent of any rule | `hover` and `keyboard-focus` on every keyboard-focusable example (§ 6.2). `:disabled` and `[aria-disabled=true]` on every disableable example. `forced-colors: active` on the base and on the keyboard-focus render, which makes forced colours a four-render bundle. |
| **Model tuples** | When a statewalk machine is bound to the family, each model state's **tuple** of bound values (never values combined across states), crossed with `keyboard-focus` |
| **Pairwise** | A covering array over the remaining independent dimensions, excluding declared or model-exclusive combinations. Generated lazily, at most 2,000 candidates per family |
| **Removal experiment** | For § 6.3, the node re-rendered with one declaration disabled through `CSS.setStyleTexts`, as one render per declaration examined |
| **Captured** | Looks the crawl or a live session captured. No render is needed: the capture is the evidence |

See the [fixed render budgets](../mcp-tools.md#render-budgets) and
[state glossary](../mcp-tools.md#state-glossary).

Families sort by descending mandatory bundle count, then fingerprint.
Reserve all families’ bases and applicable single probes before any paired
forced-colour focus, rule witnesses or synthetic modifier combinations.
Plain `:focus` is a rule witness. `:focus-visible` shares the keyboard probe.

Order witnesses by confidence, interactivity and source order. Then allocate
model tuples, pairwise rows and finally declaration removal experiments.
Skip a whole bundle when it cannot fit.

**The skipped report** supplements the [state accounting](../mcp-tools.md#state-glossary).
`raw` is the product of example and dimension counts. Subtract assignments
excluded by class groups (`infeasible`) and scheduled assignments (`planned`)
to get `not_planned`. The renderer separates `rendered_impure` from
`unmeasured_impure` according to whether measurement finished.

`pairs` counts covered and total eligible value pairs. `rules_without_witness`
names omitted rules. For the priority breakdown see the
[state field reference](../mcp-tools.md#state-field-reference).

**`reachable`:**
- **`captured`**: the crawl or a live session captured this assignment on its measured dimensions. Unmeasured dimensions stay `unknown`. Captured evidence takes precedence.
- **`model`**: the assignment equals a bound model state's tuple, optionally with pseudo or keyboard-focus added.
- **`not-in-model`**: the model's binding for this dimension is declared `"exhaustive": true` (a new optional field in the crawl's bindings schema), and no model tuple carries this value.
- **`unknown`**: everything else. Most vanilla projects are mostly `unknown`, and the report says so first.

agnt sets no `pointer-events` of its own. Pointer states are never inferred to be unreachable.

**S3 decisions (2026-12-18)**

- Rendering stays opt-in. The planner renders each current variant’s example in fingerprint order, using the first eligible route and selector. Each gets a base and rule witnesses. Interactive probes apply only to interactive or focusable examples. Additional routes for the same variant contribute captures with their own identities, without spending the family budget on repeated probes. Native form controls get the disabled pseudo-class. Interactive roles and links, including links styled as buttons, get the ARIA probe. Only the disposable context decides Tab reachability. Source order uses the first occurrence of each S1 rule key across sorted routes. The last part of a conjunction is the last structured assignment in S1’s canonical order.
- Rank families by mandatory bundle count, reserve the distinct renders for complete mandatory bundles across the crawl, then spend the remaining capacity on optional bundles in family order. Count assignments per example. A shared probe or partner can also carry a witness. Further selectors are visible in matched rules. A bundle that cannot fit stays outside planned. A scheduled record that cannot fit storage counts under budget. Families without any remaining allocation appear in `beyond_budget`.
- The planner reports invalid provenance detected before scheduling in `invalid_witnesses`. Eligible witnesses omitted by admission constraints or planning deadlines count in `unplanned_witnesses`. A truncated rule can share an assignment with a valid rule. Count the invalid witness separately so the same assignment is charged only once. Existing S2 reports retain `not_rendered.invalid witness` for omitted records.
- The domain product includes the number of eligible examples. Each axis starts with `base`, meaning leave the example unchanged. This occupies the ordinary off, absent or default slot unless a witness or tuple explicitly requires that value. In that case a separate intervention can turn a naturally present class off or remove an attribute. The disjoint group count allows zero or one member on. The store uses decimal strings for raw, infeasible and unplanned counts. MCP emits numbers through 2⁵³−1 and a `*_decimal` string above that. Both accounting identities are checked before publication and on load.
- Pair coverage counts scheduled feasible value pairs on the independent S1 dimensions, including base values. Probe-only and capture-only axes, tuple-bound axes and containers requiring matched-rule confirmation are outside this array. Start with the pairs already scheduled, then seed a row with an uncovered pair and greedily add compatible values. Stop at the render limit or 2,000 candidate rows. Opposite pseudo-classes on one anchor are never scheduled together.
- No model is bound until C2. The binding hook takes complete tuples and per-dimension exhaustiveness. When rendering is off, Matrix and MCP read existing hover and focus styles without publishing a graph. A crawl capture keeps its legacy style and explicitly unknown axes, with no synthetic longhands or screenshot. See [capture accounting and limits](../mcp-tools.md#render-budgets). Only measured records participate in edges.
- The Matrix uses server-rendered links, native disclosures and an HTML adjacency list. The proxy retains the trusted-caller check and script-free CSP. Matrix, DESIGN.md and MCP share evidence IDs derived from the example, assignment, origin and environment. S4 owns finding badges and removal experiments.

## 5. Where it appears

- **Matrix.** Start with severity totals and modeled coverage, then compare variants by state. Highlight affected cells and link to the underlying evidence. Finding cards precede the detailed accounting.
  - **Compare.** Choose two dimensions for the base example.
  - **Graph.** Show transitions between measurements on the same example, retaining environmental conditions.
  - **Node detail.** Show the element label, reachability, matched rules, grouped changes and findings. Keep full selectors available on demand.
- **MCP.** `design_library {action: "states"}` returns paged findings across families. Select by family name or fingerprint, finding ID, evidence IDs or render status. See [targeted rechecks](../mcp-tools.md#verification) and the [field reference](../mcp-tools.md#state-field-reference).
- **DESIGN.md.** The States section groups findings by severity and preserves verification results, IDs and per-component coverage.
- **Editor live preview.** This is user-initiated and in the user's own browser. Opening a record applies its class and attribute values to the selected element as an ordinary edit, through the existing Attach and undo machinery, and selects the matching existing scope (`:hover`, `:focus-visible`, `:active`, or a breakpoint). Pseudo and context states the live page can't show are displayed as agnt's screenshot, labelled "rendered by agnt in a test browser". The editor never forces state beyond what it already does today.

### 5.1 Source locations (2026-12-19)

Every rule and finding cites the **served** stylesheet (`/app.css:38`). When the project builds its CSS, each matched rule, declaration and finding also carries `edit`: the project file and line to change, or the reason there is none. agnt shows a source line only after verifying it.

- **Positions.** CDP gives the generated selector and each declaration's position, zero-based and relative to the stylesheet. The renderer keeps them in memory with the full stylesheet URL and the `SourceMap` header (at most 2,048 bytes), never in storage. Rules found only through the CSSOM (no_match witnesses) use their unique served text, only when it is still unique on the same line.
- **Fetching.** The sealed contexts stay sealed. After rendering, the ordinary crawl session evaluates Inspect's shared reader (`internal/proxy/scripts/source-map.js`) in the `agnt-css-states` world and fetches each stylesheet and its map once, same-origin only, with Inspect's limits and reasons. The map is the last `sourceMappingURL` comment, else the header. A targeted recheck does the same for the evidence it replaces. A `<style>` element has no URL, so the renderer reads its text over CDP once it matches. It keeps the text only when that names a source map, one copy per content, 8 MiB in all; beyond that the reason says so.
- **Checks, in order.** (1) The fetched text has the selector and property names where Chrome parsed them; otherwise "the stylesheet changed during the crawl". (2) The rule's prelude start has a mapping. (3) Go resolves the source name inside the project root (`sourceRoot`, `webpack://`, `file://`, absolute paths only inside the root, otherwise relative to the map URL and the root) through the provenance reader, refusing escapes, symlinks out and dependencies. The file must equal `sourcesContent` after CRLF and BOM normalisation; otherwise it is stale. Without `sourcesContent` the file itself is checked. A missing file is replaced only by exactly one project file with the same trailing path and the same content. (4) The original selector, composed from its enclosing blocks (native nesting and `&`, implicit descendants, selector lists), must include every generated alternative after whitespace, legacy pseudo-element, quote and CSS-modules rewrites. Interpolation, mixins, `@extend` and Tailwind directives cannot be checked and give a reason that names the file.
- **Scope.** A declaration has its own line only when the source at its mapped position writes that property inside a rule that passes (4). Otherwise the rule's line is shown with `scope: "rule"`. A map that covers only rules therefore never yields a declaration line.
- **Storage.** `SourceLocation{file, line, scope, reason}` on matched rules, declarations and findings. Files are project-relative with forward slashes; a line requires a file and a scope, and no line requires a reason. Locations take no part in rule identity, finding IDs or recheck matching, and are the first attribution removed when a record exceeds its budget. Stores without them load and show none.
- **Setting hint.** The graph stores Inspect's sentence on the build setting (at most 200 bytes), read from the ordinary crawl page. Results and the page show it once, only when a finding has no line for want of a map.

## 6. Findings: one evidence contract per kind

Each finding identifies baseline and state records separately. See the [minimum evidence by kind](../mcp-tools.md#findings-catalog).

### 6.1 Rules that never apply

- **Not in the model.**
  - **Contract:** a model is bound; the dimension's binding is exhaustive; and every value the rule needs is absent from all model tuples. This is a proof over the binding and the selector, and needs no render.
  - **No contradiction:** no captured evidence has that value. If any does, the finding is dropped and the capture is reported instead.
  - **Wording:** "`.btn.is-pending` styles a value the Button model's exhaustive binding never sets. Either the model lacks a state or the rule is left over."
  - It is never called dead, and never called a defect.
- **No match on the tested examples.**
  - The tested examples must include at least one original subject. All must lack the same ancestor, sibling or container.
  - An independent hover can render in isolation while that selector fails. An intervention on a missing ancestor can itself fail to render. Preserve each actual outcome.
  - List untested examples only when they carry the subject classes and match the static context. Check intended placement before suggesting a CSS change.
- **Unused here.** The rule matched in its witness, but no capture shows that assignment. This is counted only.

### 6.2 States without a look

- **No visible keyboard focus.** A *possible* WCAG 2.4.7 failure.
  - **Contract:**
    - the element is Tab-reachable (Accessibility `focusable` and `tabIndex` ≥ 0, per S0; not disabled, inert or hidden);
    - in the pair base ↔ keyboard-focus, the computed `outline-style` is `none` or `outline-width` is 0;
    - no tracked longhand differs, on the element or on any ancestor inside the padded rect;
    - no pixel differs inside the padded rect (as defined below).
  - **Pixel difference:** any pixel that differs by more than 8/255 in some channel, after a repeat-stability check (two shots in a row of the same render must be identical; a difference no larger than antialiased-edge noise earns up to two more shots, and anything else makes it `impure: unstable pixels`). A single pixel counts, so 1 px focus rings are not missed.
  - This needs no focus rule, so a global `*:focus{outline:none}` is caught.
  - **Wording:** "possible". A script-drawn indicator, or one outside the padded rect, is not excluded.
- **Disabled looks enabled** (a warning).
  - **Contract:** in the probe pair base ↔ disabled, no difference in colour, background, opacity, filter, cursor or text-decoration, and no pixel differs.
  - Worded as possibly deliberate.
- **A rule with no visible effect.**
  - **Contract**. Every measured match must have a comparison where the selector stops matching when the last condition is removed. Tracked longhands and stable pixels must agree across each pair.
  - **Wording**. "`.btn--primary:hover` had no measured effect on any tested variant."

### 6.3 Declarations without effect

- **Contract:** a removal experiment on the witness render. agnt disables exactly one of rule R's declarations in the sealed context (`CSS.setStyleTexts`), re-renders and re-reads.
  - **No change** in tracked longhands or pixels: that declaration had **no measured effect in this state**, on the tracked longhands and the padded rect. Descendants, untracked properties, frozen animations and painting outside the rect are not measured, and the report says so.
  - **A change:** it is effective, and nothing is reported.
- This acts on the real element, so custom properties, `em` units, `var()` and structural selectors all resolve as they really do. No scratch element is used.
- Report only when removal succeeds without a measured change on every measured match. A local override cannot establish redundancy across variants. The report names the winning rule on the representative example when known and ranks `also_set_by` by cascade.
- Experiments are budgeted (§ 4) and run only where § 6.2's "a rule with no visible effect", or a partial-effect check, points to them.

### 6.4 Accessibility per state

- **Contrast.**
  - **Contract:** the painted background is known. That means:
    - the foreground alpha is 1;
    - the effective opacity up the tree is 1;
    - no `filter` or `backdrop-filter` and no `mix-blend-mode` on the element or its ancestors up to the first opaque background;
    - no `background-image` on that path;
    - no `::before`/`::after` with a background or border intersecting the text;
    - no positioned element from outside the ancestor path overlapping the text rect (from `DOM.getNodeForLocation` at the text rect's corners and centre).
  - **Thresholds:** 4.5:1, or 3:1 for large text.
  - A finding is made only when **base passes and the state fails**. Undetermined cases are counted.
- **Target size** (a warning). The interactive border box is below 24×24 CSS px at rest or falls below it in a measured state. Prefer an original example carrying the classes. Label a simulated fallback. Worded "check WCAG 2.5.8's spacing and inline exceptions".
- **Forced colours.**
  - **Contract:** the four-render probe bundle shows the pair differing in normal mode, while the same pair under `forced-colors: active` shows no longhand or pixel-cluster difference.
  - **Wording:** "can't be told apart in forced-colours mode (emulated)".

### 6.5 Off-system values in one state

**Contract:** the value appears only in non-base evidence, and the design library's existing **outlier** logic already classes it as near a system token. A value that is itself a token is never reported.

**S4 decisions (2026-12-18)**

- Report only findings whose contracts hold. Omit weaker candidates. Use the S1 confidence of the rule itself for selector claims and the confidence of every changed axis for other states. The four independent probes remain eligible. No capture supplies invented pixels or longhands. C2 still supplies no binding. A proof over a fake exhaustive binding needs no render and records the required tuple with an empty evidence list. A contradictory capture takes precedence.
- Stored findings use family-local offsets internally. Identical findings within a family share a message and retain the supporting evidence. Public findings and edges reference stable IDs. Bound findings to 128 per family and 16 KiB apiece. Count omissions. The summary records state counts after computing page completeness. A finding by itself does not make the crawl partial.
- Test one representative per variant as in S3. Name untested representatives only when the original subject classes and static relationship match. A missing relation can otherwise erase the very witness that diagnoses it. For a class-only subject with an observed local class, retain the stable relation as a prerequisite when the full candidate is absent. Confirm its absence in the disposable page. On a shared assignment a rule can have a witness refusal alongside another rule’s pure measurement. A different refusal or a successful test prevents a no-match claim. Compare partner and witness selectors using the same CSSOM spelling. Count unused-here once per rule when no capture shows the required assignment.
- Read findings data on both measurement passes. Use the S2 repeat check, identical padded rectangles and a strict channel delta above 8/255. Treat even one changed pixel as a change for cluster checks. Retain transient images for one example so the comparison works with screenshots disabled. For keyboard focus compare digests of the tracked properties on intersecting composed ancestors. The native and ARIA probes are independent. Only an enabled base can support the warning.
- Reserve mandatory and model work before optional work. Reserve pairwise rows before removal experiments. Read the partner before the witness and spend remaining family and crawl capacity on indicated removals. The raw product and planned identities count distinct assignments. Charge an experiment separately under `checks.removals` on the same budget. The witness stores the outcome. A partial-effect candidate has an unchanged tracked property or unchanged tracked parts of a shorthand. Match a unique editable style and validate the exact UTF-16 declaration range. Blank that range preserving line breaks and columns, verify the CDP result, read twice, restore and verify the source before the normal CSSOM barrier. Allow one inspector change for the edited sheet per write. Refuse ambiguous sources and count failed experiments. Report the author cascade for competing declarations, including layer order and its reversal for important declarations.
- Compare unrounded WCAG ratios. Large text starts at 24 CSS px or 14 pt at weight 700 or higher. Measure direct single-line text. Unsupported colour spaces, nested or multiple text runs, uncertain coverage and generated backgrounds or borders without a reliable nonintersection proof are undetermined. Sample the text corners and centre through the proxy frame with pointer-transparent hits included. A target uses the measured interactive border box. Forced colours require four pure captures and readback of the active media feature.
- State-only drift uses the library’s same-role colour distance and size, radius and spacing thresholds. Exclude base values and recognised custom properties, including those unused in the base token tables. A synthetic intervention cannot become a system anchor.
- A selector-wide no-effect claim needs unchanged pairs for every measured match. Declaration claims require a successful unchanged removal on every measured match. When the same selector matches a failed keyboard-focus probe, prefer the missing-focus finding over a no-effect warning for the focus reset. The Matrix retains the individual measurements and removal results.
- A forced class plus an interaction can reproduce an interaction on an existing variant. Group these contrast failures when both paints, thresholds and newly matched selectors agree. Keep the original base, the class-only partner and the failing state in the evidence.
- Kiln declares exclusive button styles, sizes and badge statuses in its approved project config. Its three findings are missing keyboard focus, ghost hover contrast and a card link selector with no match on the tested example. Replacing the focus rule shares the keyboard probe. Pairwise coverage uses the freed capacity before any removal experiments.

## 7. Tie-in to the crawl and the coverage map

- **Bindings.** The crawl bindings gain an optional `"exhaustive": true` per class or attribute dimension. Reachability uses the crawl's state identification.
- **Crawl audit.** The crawl audit (crawl spec §7) gains **"styled value not in the model"**, with the § 6.1 contract and wording. It is never a defect. A captured look that no rule and no model explains is the audit's existing `?unmatched`.
- **Coverage map.** A pure evidence record is a UI target `u=<family>:<logical-key>` on its example's TargetKey. That is the `u=` dimension the Phase 1 spec reserves (`docs/design/2026-12-16-app-coverage-map-phase1.md:319`).

## 8. CI: visual regression over a committed state set

`agnt crawl run --ci --states` renders only what is committed. CI makes no model calls and never writes baselines.

**`models/<app>.states.json`** (versioned `agnt.states/1`, and reviewed like code) holds:
- **The discovery inventory:** every dimension and rule-witness assignment the last `agnt crawl states --plan` found. CI compares against it, so "new" means new since that inventory, not "budget-skipped".
- **The committed set:** per family, the example identities and the committed assignments. Each assignment's baseline is its tracked longhands plus a padded-screenshot hash and path under `models/baselines/`.
- **Acknowledged:** inventory items deliberately not committed, so they never count as gaps.
- **Caps**, which are checked when the file loads:
  - at most 200 committed assignments per family;
  - at most 2,000 committed assignments in total;
  - at most 50 MB of baseline images.

  A file over a cap is refused, and the error names the cap.

**Environment.** It is pinned and recorded: the Chrome version, device scale factor 1, the viewports, the `prefers-*` defaults, and fonts. Fonts are recorded as the hashes of the web-font responses the page loaded, plus the computed `font-family` resolution per sampled text node. A difference in any of these is **environment changed**, never a visual change.

**Comparison.** Tracked longhands are compared first. Pixel differences (as in § 6.2) are compared only when the longhands match, using `internal/snapshot/differ.go`.

**Outcomes:**

| Outcome | Meaning | Exit |
|---|---|---|
| change | A committed assignment's longhands or pixels changed | 1 |
| witness removed | The rule the assignment witnessed no longer exists | 1 |
| new | A dimension or witness not in the inventory or acknowledged | 3 (gap) |
| unrenderable | A committed assignment can't be rendered after one retry (setup failed, needs ancestor, …) | 3 |
| missing baseline | A committed assignment has no baseline file | 3 |
| environment changed | — | 2 |
| unsafe environment | — | 2 |
| clean | Everything matched | 0 |

Exit precedence follows the crawl's table (crawl spec §8). That table, not the numeric value, decides which code is returned, and every outcome is listed. Baselines are written only by running `--update-baseline` locally, and the result is committed.

## 9. Free and Pro

| Free | Pro (`component_extract`; `whole_site` to crawl) |
|---|---|
| **One component and its states on one page**, started from Inspect (**Design ▾ → Check its states**), the crawl page, or `design_library {action: "crawl", selector: "...", start: ["/page"]}` (or `family` with one `start` path). Runs in the daemon's headless browser through the proxy with the same extraction, sealed rendering, concurrent workers, planner, findings and 64-state per-component budget as Pro. Kept one component at a time in its own store (`.agnt/component-states/`, each crawl replaces the previous one), with its map, `states`, `recheck`, `status` and `stop`. | **App-wide library** in `.agnt/design-library/`: every family across all routes, single-component crawls merged into the library without replacing other components, `summary`, `export` (`DESIGN.md`), `clear`, whole-site crawls (`whole_site`), and the later-phase crawl/CI integrations (breakable setup, § 6.1 model rules, § 7 audit and coverage targets, CI `--states`). |

## 10. Phases, named tests, done-when

All fixtures are synthetic, in `internal/coverage/designlib/testdata/`: Harbor, extended, plus a "hostile" fixture. Every correctness-critical guard is mutation-checked: break the guard, see the test fail, then restore it.

**S0: browser capability contract.** Real Chrome, with no product code: `internal/coverage/designlib/states_s0_e2e_test.go` (`chromee2e`), fixtures in `testdata/s0/`. Each probe records what it saw, and `s0Expected` pins the result, so a Chrome change that flips a capability fails the test and sends you back here. Run on 2026-12-17 in headless Chrome; all 13 pass against the recorded results. The seal probe is mutation-checked: with the page seal removed it fails.

| Test | Result | What it showed | Design consequence |
|---|---|---|---|
| `TestS0_ContextDisposal` | Confirmed | After disposal, a new context on the same origin sees no localStorage, cookie or IndexedDB | None |
| `TestS0_SealBlocksAllTargets` | Confirmed | Sealed: no request reached either server from the page, a same-origin frame, a second-origin frame, a dedicated worker or a service worker. An unsealed control context reached all five. A dedicated worker refuses both `Network.emulateNetworkConditions` ("Not supported") and `Fetch.enable` (-32601) and is still blocked, because it inherits its page's interception; the service-worker target takes both calls | § 3 step 4: dedicated workers are covered by the page seal, and their refusal is expected, not a failure. Both servers were on 127.0.0.1, so the frames were same-site; **a cross-site out-of-process frame was not probed**, and S2 must probe it before relying on the seal for one |
| `TestS0_OfflineVsOpenSocket` | **Refuted** | After the seal, a WebSocket opened before it still delivered a message to the server, and an EventSource opened before it kept receiving events (1, then 8) | Decision 5's refusal is **permanent**: guarded mode never renders while a WebSocket, EventSource or WebTransport connection is open. The "relaxed in a later revision" clause is removed (§ 3 step 5) |
| `TestS0_KeyboardFocusPair` | Confirmed | Forcing `focus` + `focus-visible` gave the same computed outline and background as a real Tab on a button, a link and an input | None |
| `TestS0_AXFocusable` | **Refuted** | AX `focusable` was true for `b, a, zero, neg`; a real Tab sequence reached `b, a, zero`. `tabindex=-1` is focusable but not reachable by Tab | Keyboard reachability (§ 6.4) is **not** read from AX `focusable` alone. An element counts as Tab-reachable when AX `focusable` is true **and** its `tabIndex` ≥ 0; a probe page's real Tab sequence remains the test oracle |
| `TestS0_ForcedVsNativeState` | Confirmed | Forcing `enabled` on a natively disabled input gave the enabled colour. Forcing `enabled` and `disabled` together gave the disabled colour | Forcing overrides the native state. The planner must never assign a state and its opposite together, since the browser resolves the pair silently rather than refusing it (round-3 "contradictory assignments") |
| `TestS0_MatchMediaReadback` | Confirmed, with a change | `setEmulatedMedia` realises `prefers-color-scheme`, `prefers-reduced-motion`, `forced-colors` and `prefers-contrast`, and the width override reads back. It does **not** realise `hover` or `pointer`. Headless Chrome defaults to `(hover: none)` and `(pointer: none)`. Launching with `--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4` gives `(hover: hover)` and `(pointer: fine)`; `Emulation.setTouchEmulationEnabled` then gives `(hover: none)` and `(pointer: coarse)`, and turning it off does **not** restore `(hover: hover)` | § 3 step 5: the render browser is launched with that mouse flag. `hover`/`pointer` are set by touch emulation, never by `setEmulatedMedia`, and only in a bundle of their own, because the switch is one-way within a context. The readback check stays |
| `TestS0_ContainerMatchConfirmed` | Confirmed | `getMatchedStylesForNode` lists the container rule with its `containerQueries` entry and the container's name (`card`, or empty for an unnamed query), and the colour applies | None |
| `TestS0_ReplaceSyncCrossOrigin` | Confirmed | A cross-origin sheet's `cssRules` throws `SecurityError`; `CSS.getStyleSheetText` returns its text, and `replaceSync` parses the `@layer` block and the nested rule | None |
| `TestS0_NestingResolution` | Confirmed | Each nested rule comes back with its own text (`& .b`, `& > .c`, `.d &`) and `nestingSelectors: [".a"]`, which is enough to resolve the full selector, the leading-combinator rule included | § 2 resolves nesting from `nestingSelectors` |
| `TestS0_TailwindV4Compiled` | Confirmed, with the mouse flag | A real v4.3.5 build compiles to `.hover\:bg-blue-700:hover` inside `@media (hover: hover)`, `:is(:where(.group):hover .group-hover\:…)`, `:is(:where(.peer):checked ~ .peer-checked\:…)`, `:is(:where(.group):has(:is(input:checked)) .group-has-…)`, `.data-\[state\=open\]\:…[data-state="open"]` and `.aria-expanded\:…[aria-expanded="true"]`. Every variant applies when its state is forced; under touch emulation `hover:` does not. **Without the mouse flag no `hover:` or `group-hover:` variant ever applies in headless Chrome** | The classification table's relational patterns use these exact shapes. Outside this spec: the design library's forced `:hover` capture (`design-lib.js`) runs in the crawl's headless browser without the flag, so it cannot see Tailwind v4 hover variants today |
| `TestS0_ShadowMutationsSeen` | Confirmed | An observer on `document` with `subtree` did not see a change inside an open shadow root; an observer on that shadow root did | § 3's watch installs one observer per open shadow root, as written |
| `TestS0_TransitionFrozen` | Confirmed | With the freeze style and `Animation.setPlaybackRate(0)`, the end value read two frames after the change; the unfrozen control read an in-between value | None |

**S2 results for the remaining round 3 questions**
- **Sealing is not atomic.** The guard maps sessions to browser contexts at attachment and installs Fetch before resuming paused targets. The context seal also applies to later attachments. `TestStates_SealCoversNewTargets` and `TestStates_SealCrossSiteOOPFrame` include unsealed controls. The latter requires an actual separate iframe target. The fidelity gate covers changes before sealing.
- **Cache-only images.** Fail every intercepted request. A GET image, font or stylesheet counts as `impure: resource not cached`. See `TestStates_SealDispatch`.
- **Resetting between renders within a bundle.** `TestStates_ResetBetweenRenders` exercises one context across pseudo, class, attribute, viewport and media changes. `TestStates_RenderCSSOMResidue` compares reuse and fresh contexts. Delayed reactions can outlive a clean reset, so production isolates witnesses.

**Done when** each capability is recorded as supported or not, and the spec matches. Done 2026-12-17.

**S1: extraction.** The pipeline in § 2, the classification table, the bounds and the counts. Named tests:
- `TestStates_ClassifyTable`: one fixture rule per row 1–8;
- `TestStates_PerVariantUtilityAnchors`: Tailwind multi-variant family, with no spurious dimensions;
- `TestStates_UniformModifierStillState`: every button is `is-loading`, and `is-loading` is still a dimension;
- `TestStates_StandaloneModifierPrefixIndex`;
- `TestStates_AttrValueDimension`;
- `TestStates_GlobalTypeRule`: `a:hover` is global, not unresolvable;
- `TestStates_UnresolvableStateOnly`: `.is-active` alone;
- `TestStates_PseudoElementAndShadow`;
- `TestStates_UnreadSheetListed`;
- `TestStates_BoundsReported`.

**Done when** Harbor's dimensions equal a hand-written expected list exactly.

**S2: sealed rendering.** Everything in § 3. Named tests:
- `TestStates_HoverWitnessRendersRuleValue`;
- `TestStates_GroupHoverOnAncestor`;
- `TestStates_MissingAncestorNotRendered`;
- `TestStates_NamedContainerNeeded`;
- `TestStates_MediaNotRealisedNotRendered`;
- `TestStates_PaddedShotIncludesRingAndShadow`;
- `TestStates_ImpureOnAppMutation`;
- `TestStates_ImpureOnRequest`;
- `TestStates_OpenSocketRefusedInGuarded`;
- `TestStates_UserBrowserUntouched`: the live session's DOM hash is unchanged across a render batch;
- `TestStates_NoContaminationAcrossBundles`;
- `TestStates_ResetBetweenRenders`;
- `TestStates_SealCoversNewTargets`;
- `TestStates_SealCrossSiteOOPFrame`;
- `TestStates_HarborAllPureOrNamed`.

**Done when** every Harbor target is either pure or `not_rendered` with a named reason. `TestStates_HarborAllPureOrNamed` passed with both per-state isolation and reuse within a bundle.

**S3: planning and graph.** Everything in § 4 plus the Matrix tab and the MCP `states` action. Named tests:
- `TestStates_WitnessHasPartner`;
- `TestStates_ProbesWithoutRules`;
- `TestStates_ForcedColoursFourRenders`;
- `TestStates_BundleAllOrNothing`;
- `TestStates_AllocationDeterministic`;
- `TestStates_FamiliesBeyondBudgetNamed` (80 families);
- `TestStates_SkippedIdentitiesHold`;
- `TestStates_ModelTuplesNotCombined`;
- `TestStates_CaptureWinsAndKeepsUnknown`;
- `TestStates_NonExhaustiveStaysUnknown`;
- `TestStates_EdgesOnlyComparable`.

**S4: findings.** Each finding has a broken fixture and a clean twin that must not fire:

| Finding | Clean twin |
|---|---|
| `TestFinding_NoVisibleFocus_GlobalReset` | Ring drawn with `box-shadow` |
| `TestFinding_DisabledLooksEnabled` | Disabled with opacity |
| `TestFinding_RuleNoVisibleEffect` | — |
| `TestFinding_DeclarationNoEffect_Removal` | A `var(--pad)` declaration that is effective, which the old scratch method got wrong |
| `TestFinding_StateBreaksContrast` | A filter on hover makes contrast undetermined |
| `TestFinding_ForcedColoursIndistinct` | — |
| `TestFinding_OffSystemHover` | A hover value that is itself a token |
| `TestFinding_NotInModelNeedsExhaustive` | — |
| `TestFinding_NoMatchNamesUntested` | — |
| `TestFinding_LowConfidencePossibleOnly` | — |

**Done when** every broken fixture fires exactly once and every twin fires nothing.

**S5: integration.** The editor live preview, the audit class, coverage targets, `DESIGN.md` States, and CI `--states`. Named tests:
- `TestStatesCI_ChangeExit1`;
- `TestStatesCI_WitnessRemovedExit1`;
- `TestStatesCI_NewSinceInventoryExit3`;
- `TestStatesCI_AcknowledgedNotGap`;
- `TestStatesCI_MissingBaselineExit3`;
- `TestStatesCI_FontChangeIsEnvironment`;
- `TestStatesCI_CapsRefusedAtLoad`;
- jsdom `openRecord applies classes through Attach and picks :hover`;
- `TestAudit_StyledValueNotInModel`.

**Done when** a PR that changes `.btn:hover` fails CI with the longhand diff, and passes after `--update-baseline` is committed.

**Order:** S0 → S1 → S2 → S3 → S4 → S5.
- S1 and S2 need only the crawl's current headless browser.
- Renders that need setup, and model reachability, need crawl C2. Without C2 they are `not_rendered` or `unknown`, which is still valid output.
- CI needs crawl C4.

## Decisions (user, 2026-12-17)

The user accepted all five recommendations:

1. **Selector parser: parsel is vendored** (MIT, about 2.3 kB), with its licence file beside it.
2. **Exclusive groups in `.agnt.kdl` are allowed:** `design-library { exclusive … }`. Groups must be disjoint, and overlap is refused at load.
3. **The free tier's budget is 32 renders** for one component.
4. **The crawl's bindings schema gains an optional `"exhaustive"` flag.** "Not in model" findings need it (§ 6.2).
5. **In guarded mode, rendering is refused while the page holds an open WebSocket, EventSource or WebTransport connection** (§ 3 step 5), until S0 shows that offline emulation silences them.

The crawl spec's state beacon is `window.__appState` (crawl spec, decisions on the statewalk revision). This spec reads app state only through the crawl's bindings and names no beacon itself.
