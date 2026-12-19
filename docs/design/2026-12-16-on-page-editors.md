# On-page editors

Built through §23 (2026-12-19). Inspect handles exact live changes. Redesign owns composition and the visual design tools (§22).

It extends Inspect:
- the style editor, `internal/proxy/scripts/style-editor.js`;
- the quick palette, `palette.js`;
- the resize handles, `transform.js`.

The bar is a designer choosing this over Figma or Webflow for edits on a live page, and it shipping without emergency patches after launch.

## Two edit paths

**Inspect** keeps the box model, spacing, size, colours, type, shadows and gradients. The palette, resize and offset handles, multi-selection, selector targeting, rule and scope picker (including compound states and combined queries), CHANGED, Review and Attach all use the live queue.

**Redesign** edits a static hi-fi copy. **Open in Redesign** appears beside grid tracks, areas and placement, clip paths, masks, blend modes, filters, transforms, perspective and motion. It opens the matching tool under Properties on the captured node. For Layers, Arrange, rich text and image replacement, use Design ▾ on the containing component. The board owns history and Send to AI. Page scripts and interactions stay outside the snapshot.

| Edit kind | Preview | Undo history | What the AI receives |
|---|---|---|---|
| Typed CSS, including grid, effects and motion, palette, resize, offset, paste | Live selection in the chosen scope or width preview | Inspect | Grouped property changes, scope and source evidence |
| Shared or new rule | Live matching elements | Inspect | Rule or selector, declarations and reach |
| Delete | Hidden live element | Inspect | Removal request with selector and markup excerpt |
| Visual grid, effects, motion, clip, mask and board style fields | Captured component | Board | Property changes by node and breakpoint with captured sources |
| Text, images, arrangement and keyframes | Captured component | Board | Content, assets, positions and animation definitions in the design diff and saved files |

Every feature chooses a path. When an edit cannot round-trip exactly, offer the design path and explain the limitation. Never invent a source edit.

## Decisions (user, 2026-12-17)

- **Undo after Attach** restores the page and automatically queues a separate revert. See §21.1.
- **Moving and resizing a selection** preserves each element’s authored units. A move leaves sizes alone. A resize scales each affected dimension by the drag ratio and converts it back to its own unit where provable (§20).
- **Delete** asks for confirmation in the palette. Cancel leaves the page and queue alone. Confirm previews `display: none` on the original node and queues a removal with the selector, up to 200 characters of outer HTML and any known source. Undo restores the previous display and drops the request. Redo hides it again. Attach asks the AI to remove the element.

## 0. What exists, and the invariants every editor keeps

**Queue.** Each element has a ledger. The selected element’s `state.changes` holds one CSS change per property and scope. `state.originalValues` uses the key `property|scope`. The ledger also keeps ordered requests. The field lists below cover both.

**Inspect history.** Live elements share `state.history` and `state.redo`.

**AI handoff.** Keep selectors, paths and verified source locations. Omit
internal screenshot and rule edit IDs. When no declaration exists, omit the
redundant utility miss but keep ambiguity and unreadable-sheet warnings.
A revert removes an added declaration or restores the prior declaration,
including shorthand and priority. Redesign requests carry one line of
snapshot limits with unchecked queries, omissions and the unmapped rule
count. Describe inline assets by type and size. Keep the payload in JSON.

**Attach.** Inspect groups identical changes across elements into `style-edit` blocks. Shared rules and new rules have separate attachment types. Both `indicator.js` and `cmd/agnt/overlay_format.go` format the same attachments for the AI.

**Scopes.** A per-element scope is one of the following.

- Base style uses `inline`. Rule edits use the empty string for base.
- A selector combines distinct states and optionally ends in one pseudo-element. The choices are `:hover`, `:focus-visible`, `:active`, `:focus-within`, `:checked`, `:disabled`, `::before` or `::after`.
- A condition is `@media <query>` or `@container [name] <query>`.
- A combined scope is `condition · state`, in that order, for example `@media (min-width: 1024px) · :hover`. Source lookup uses the condition for the enclosing rule and the state for its selector. A base edit cannot map to a state selector, including a nested source selector.

Scoped previews go in `#__devtool_scoped_edits`. Base resizes go in the override store. The box diagram reads the selected pseudo-element’s computed style and names it, or reports when its box is unavailable.

**Authored source.** `authoredSource` names the rule a value comes from. It covers:
- nesting;
- shorthands;
- `@media` and `@container` queries;
- `shared`, the count of other elements the rule styles.

**Rows.** Shadows, background gradients and fonts have dedicated editors. Rows retain CSS text for direct entry and unsupported forms. Section 10 describes how extensions load.

**Panel.** The original panel was fixed at 360 px. The panel in §5 resizes from 320 to 560 px.

**Responsive mode.** It renders the page in a separate live iframe at a set width.

### Invariants

The sweep in `jstest/inspect-queue.test.js` must cover every one of these for each new edit kind.

- **I1. Page, queue and AI agree** after every step:
  - edit;
  - undo and redo;
  - Attach, and undo after Attach;
  - Reset All and row reset;
  - Re-select;
  - leaving the page.
- **I2. Exact undo.** Every committed adjustment is one history step, and undo puts back exactly the state before it. Committed adjustments are:
  - a drag released;
  - a field committed;
  - a picker choice;
  - a layer, stop or track added, removed or toggled.

  This holds after Attach too. Undo after Attach restores the page, including a turned-off shadow layer, and queues a revert while preserving the original attachment.
- **I3. No silent rewrite.**
  - An editor emits only values it produced on purpose.
  - A change that cannot be previewed on the page is refused with a notice and never queued.
  - A change whose rule cannot be named (a cross-origin sheet) is previewed and queued, and its `rule:` line says the rule could not be read.
- **I4. Both formatters agree.** Give one instruction per change. Every new AI line goes into both formatters. Shared golden fixtures (`cmd/agnt/testdata/style-edit/*.json` with their expected text) are read by both the Go test in `cmd/agnt/overlay_format_test.go` and the indicator jsdom test, so the two outputs are compared line for line, not tested separately. Go fields are named per section.
- **I5. Correctness over speed.** Nothing caches computed values across edits. Any cap is a refusal with a count, never a silent cut. The capped things are fonts listed, grid tracks overlaid, selection size and message size.
- **I6. Editors read the value they edit faithfully.**
  1. They start from the most authored value available: the queued `current`, then agnt's own preview, then the inline style, then `authoredSource(...).value`.
  2. If none exists (`source.none`), they start from the computed value.
  3. A property set to `none` or never set opens on an empty model. Add the first shadow, stop or track from there.
  4. A value that cannot be read at all falls back to the text row, with a notice.

### Invariant sweep fixture

Each case runs the shipped scripts in a fresh jsdom window. Only compiled
scripts are reused. The sweep filters computed rows after extraction. Each
kind opens its editor from the `prop` row by default. Set `control` to a
different row when needed, or to `null` for a direct API edit. Rule edits
and edits made through a `tool` (palette or transform handles) already skip
the input row. Row resets always include `prop`.
Full panel and disclosure tests keep the complete list.

### Invariant sweep coverage

Generated by `UPDATE_SWEEP=1 npx vitest run inspect-queue` in `internal/proxy/scripts/jstest`.

| Edit kind | edit | undo | redo | Attach | undo after Attach | queued revert | Reset All | row reset | Re-select | leaving the page |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| typed property (base) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| style in ::before | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| style in ::after | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| style in :focus-within | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| style in :checked | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| style in :disabled | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| style in :hover:focus-visible | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| style in @media (max-width: 767px) · :focus-within:hover::before | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| add ::before | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| breakpoint then hover | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| hover then breakpoint | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| style in :hover | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| style in a breakpoint | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| token | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| remove | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | n/a — Removal is a palette action with no removal row | ✓ | ✓ |
| multi-resize | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| variable | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| resize (base) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| resize in :hover | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| resize in a breakpoint | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| font family (base) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| font family in :hover | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| move by handle | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| box-shadow (base) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| text-shadow (base) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| gradient (base) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| multi-select in a breakpoint | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| multi-select per element | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| rule target | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| new-rule | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| rule edit (base) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| :hover rule edit | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| ::before rule edit | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| ::after rule edit | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| @media (min-width: 9999px) rule edit | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| @container card (min-width: 400px) rule edit | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |

### JS state and message contracts

These are the shapes every slice reads and writes. Any field not listed here is not part of the contract.

**`state.changes` entry (one per property and scope in an element's ledger):**

```js
{ property, scope,            // per-element scope union above
  original, current,          // CSS text as authored/previewed
  token, source, sourceMap?, matchesSource?: bool,
  fixedNote?: string, resize?: 'resize'|'move', box?,  // CSS box-sizing for resized dimensions
  rendered?: string, renderedAt?: string, hiddenBase?: bool,
  layersOff?: [{id, css, index}], // §2a: turned-off shadow layers with their position among all layers, kept across popover close/reopen and undo
  threeDNote?: string,        // §12, added at Attach before grouping
  tracksNote?: string,        // §2c, §14
  fontNote?: string,          // §3
  widths?: string, overriddenAt?: string, // §4 whole-pixel ranges and readable overrides
  seenAt?: number,            // §4: px width the edit was made at in the frame
  overridesRuleEdit?: ruleEditId, overridesRuleSelector?: string }  // §1: this per-element value also overrides a rule edit
```

**Ordered requests.** Each entry in `ledger.requests` carries `kind`, `property`, `scope`, `original` and `current`. Attach includes these alongside CSS changes. DOM nodes and preview callbacks stay local.

- `remove` uses `display` and `inline`, with `selector`, `excerpt` and source when known.
- `revert` names the selector, property and scope of a sent change. It records the sent value as `original`, the requested restoration as `current`, plus `source` and `fixedNote`. `restorePrevious` marks a prior inline or scoped value to restore even if no stylesheet rule sets it.

**`state.ruleEdits` entry (§1):**

```js
{ id, rule /* CSSRule, in memory only */, sheetFingerprint, selector, property,
  scope /* '' for base, otherwise the state or full condition label */, priority, original, current, source,
  matches, members: [elementRef], attached: bool,
  targeted?: bool, losingMembers?: [elementRef], overrides?: [{element, selector, sheet}],
  kind?: 'new-rule', placement?: string, evidence?: ruleContext,
  steps: [{historyStep, props: [{property, value, priority}]}] }
```

`elementRef` is a DOM node in memory. It is serialised as `{xpath, fingerprint: {tag, id, classes, testid}}` in attachments and frame messages.

**Grouped property history step**

```js
{ id, kind, subs: [{type: 'change'|'ruleEdit'|'convert', elementRef?, ruleEditId?, before, after}] }
```

Undo walks `subs` in reverse. Request steps store `requests`.

**Narrow-only elements (§4)** live in `state.narrowOnly`, a map from `xpath+fingerprint` to `{fingerprint, xpath, changes: [...]}`. They are attached with the same block shape as a ledger, plus `narrowOnly: true` and `seenAt`.

**Attachment JSON** is what `indicator.js` sends and `overlay_format.go` reads:
- `style-edit`: `{type, elements: [{selector, tag, id, classes, text}], changes: [change entries above], narrowOnly?: bool}`. These element descriptions are written for the AI. `elementRef` (`{xpath, fingerprint}`) is used only in frame messages.
- In a per-element change, print the authored value for the edited property and scope as the old value. A fallback base declaration or a different shorthand cannot supply that value. Label a computed fallback with "(computed)". When computed text differs, put it on a separate `now:` line with the recorded width and winning media condition when known. Only flag a hidden base when every whole-pixel interval has a proven media winner. Keep distinct observations separate during grouping.
- A handle resize records CSS width or height and the computed `box-sizing` on the change. Content dimensions exclude padding and borders.
- Count page-owned inline stylesheets in DOM order. With multiple blocks, include the ordinal and total. Number repeated selectors in CSSOM order within the same block, including nested rules.
- Resolve utility candidates in the element's ancestry and check the final class change on the element. Report unresolved values as unmapped. Restore the exact style attribute after the class check. Decode base64 source maps as strict UTF-8.
- `style-rule-edit`: `{type, selector, scope, source, changes, matches, members}`. Each change repeats the scope. The fields `source.media` and `source.container` carry the full enclosing at-rule labels when present.
- `style-new-rule` carries `{type, selector, scope, declarations: [{property, current, scope, token?, widths?, seenAt?, fontNote?, tracksNote?, layersOff?, threeDNote?, overriddenBy?, overriddenCount?}], matches, members, placement}`. The queue keeps one entry per property for undo. Attach groups declarations by CSSRule and scope. Print the same notes as for a per-element change immediately below each `add:` line, including descriptions derived from grid areas, clips and masks. Each property in either block uses `overriddenBy: [{element, selector, sheet}]` for up to 20 exceptions and `overriddenCount` for the total.

**Frame channel messages (§4):**
- `{t:'hello', epoch}`;
- `{t:'sync', epoch, scope, scopeLabel, element, elements, selector?, pinned?, changes, revisions}`;
- `{t:'op', epoch, opId, seq, key, base, change, members?, width}`;
- `{t:'ack', opId, result:'applied'|'stale', current, revision}`;
- `{t:'barrier', epoch, opId, action:'undo'|'redo'|'attach'|'reset', element}`;
- `{t:'barrier-ack', opId, result, sync}`;
- `{t:'nav', epoch}`.

## 1. Multi-select

### Selecting

- **Shift+click** while picking adds an element; Shift+click on a selected one removes it.
- **Select matching**, in the title bar, opens a chooser. It lists the current element's tag and each of its classes with how many elements on the page have it, for example `.card 12`, `.is-active 1`, `.p-4 214`. The user ticks which must match, and the count updates. There is no heuristic, so a state class such as `is-active` or a utility such as `p-4` is only part of the match when the user ticks it.
- **Ctrl/Cmd+A** opens the same chooser with the tag and every class ticked, but only while focus is in the panel and not in a text field.
- **Cap.** The selection is capped at 200. Adding beyond that is refused with a count.

### Scope picker

One **Scope** button displays the condition, target, match count and override count. Its sheet groups **What to edit** and **Where to apply edits**. Give each option a short hint about the affected elements, condition or reason it is unavailable. The Where shortcut moves focus to the first condition. Changing the target leaves the selection intact. Re-select starts with **Selected elements**.

Task guides cover [one element](../../site/docs/features/on-page-design/element.md), [rules and selectors](../../site/docs/features/on-page-design/rule.md), [widths, states and containers](../../site/docs/features/on-page-design/width.md) and [moves](../../site/docs/features/on-page-design/move.md).

- **Selected elements** sends the per-element changes grouped as `style-edit`.
- **A rule** picks a readable CSSRule by selector, sheet and enclosing conditions from the candidates or a row's **Rules** view. Row edits use that rule's identity and send `style-rule-edit`. Changing scope clears a pinned rule.
- **A selector** accepts a shared class, a component anchor or repeated class, a tag and class, or typed CSS. Validate with `document.querySelectorAll` before changing the target. An exact normalized selector in the chosen scope uses the existing rule. Otherwise insert a `new-rule` preview in the scoped target sheet. It sends `style-new-rule` with the selector, scope, declarations, match count, the first 20 members and placement advice. Use the first match's winning declaration or the readable rule covering the most matches. Name its sheet and use a mapped source location when available. If the sheet contains generated styles or a utilities layer, direct the AI to the project's own CSS file and explain why. A mapping to a Tailwind directive also disqualifies the placement. Without evidence, suggest the component's styles without naming a file.

Inspect outlines up to 200 matches. A rule chosen in Scope checks all current matches. A rule applied from a selection checks up to 200 selected elements. For a complete live check, the message reports how many matches remain unchecked. Mark losing matches with dashed amber outlines and list the winners in Scope. Each declaration in both rule attachments includes `overriddenCount` and up to 20 `overriddenBy` entries with element, selector and sheet. Undo, redo and resets operate on the same declaration snapshots as in-place edits.

Existing rules with multiple top-level selector branches are read-only in every scope. Keep them in cascade results and explain that writing the declaration would change all branches. Check the expanded selector for nesting. Commas inside functions do not separate branches.

Both AI formatters label the listed elements `selected (N)` for existing rules and `matches (N)` for new rules. The header retains the full match count. Enable Copy and Paste styles only for selected elements outside pseudo-element scopes.

### Where an edit goes

**Per element, the default.** Each element gets its own change. The `shared:` line stays whenever the rule also styles unselected elements.

**Rule edit, opt-in.**
- **Apply to the rule** is offered when every selected element takes the property's value from the same rule.
- **Add to a rule** is offered for a property no shared rule declares yet. It lists readable rules in the chosen scope that match every selected element. They are ordered by how few other elements each also matches, and the user picks one.
- **Effective on every member.** For a live rule, agnt checks each member by briefly writing a sentinel to the same declaration at the same priority, then restoring the edit in the same synchronous task. Removing the declaration alone would hide a win over an equal fallback. The edit counts as effective on a member only if that changes the member's computed value. This catches a stronger rule that happens to produce the same value. The check runs at preview and again at Attach. If the rule loses on some members, the panel says `Could not verify that this rule wins on 2 of the 5 selected elements` and offers per-element edits for those two instead. For forced states and inactive conditions, use the scoped declaration check below.
- Rule identity is the `CSSRule` object held in the editor. A selector or index alone cannot identify a replacement. See the identical inline stylesheet case under Revalidation.
- **Cross-origin sheets.** Only readable rules can be targets. A sheet the browser refuses to expose (for example, a font CDN) leaves Apply and Add available for readable matches. If no readable candidate remains, explain that the sheet cannot be read. Otherwise show a muted note alongside the action, for example `1 cross-origin stylesheet could not be read; the edit was checked on the page`. Use the same per-member checks at preview and Attach. A stronger declaration in an unreadable sheet can still win a live check.
- The rule attachment carries the unreadable sheet count as `unreadable`. For a positive count both formatters warn that declarations in those sheets are unverified. For each property with a complete live check, report rule reach, checked count, confirmed count, overrides, unknown winners and the unchecked remainder on separate labelled lines. Checked elements can differ from the selected members listed. Count sheets once across selected elements.

**Previewing a rule edit.** The rule is edited in place, with `rule.style.setProperty(property, value, priority)` on that `CSSRule`, so the preview has exactly the rule's cascade:
- layer;
- `@media` / `@supports` / `@container`;
- specificity;
- source order.

The page then shows what the source change will do: elements where a stronger rule wins stay unchanged on the page, as they will in the source.

- **Restoring the rule.** Each history step saves, for each property it changes, that property's value and priority before the step, as `{property, value, priority}`. A shorthand edit saves each longhand it touches. agnt never writes the whole declaration block (`cssText`) back. A change the application makes to another property of the same rule while the edit is queued is therefore left alone by undo and reset.
  - **Undo** writes back only the properties that step changed, from its saved values.
  - **Resetting one row** restores only that property, from the value saved by the rule's first step that changed it. When that property was authored inside a shorthand (`padding`, `background`) and no other edited property shares the shorthand, the shorthand's saved longhands are all written back. Otherwise the property is written as a longhand, with a notice saying so.
- **Two edits on one rule.** Editing padding and then color on one rule gives two steps, each saving only its own property. Undoing the color writes back only the color, so the padding edit stays. Tests cover both orders.
- **Undo after the rule is gone.** If an attached rule edit's rule is no longer in the document, because the AI's change reloaded the sheet, undo writes nothing to the orphaned rule. It reverts only agnt's own previews, and the notice says `the stylesheet was reloaded; the attachment still carries this change`.

### Rule edits in state, @media and @container scopes

**Scope** sets the scope for per-element changes and both rule actions. **Apply to the rule** edits the readable declaration that wins in that scope for every selected element. **Add to a rule** lists matching rules in the same scope. Both use the resolved selector after CSS nesting. When no such rule exists, keep the per-element scoped preview. If a stylesheet cannot be read, explain why its rules are unavailable.

- Compare the whole enclosing chain for both actions. Base and standalone state edits require zero media or container queries, even when a query currently matches. A media or container edit requires exactly one query matching the chosen scope. An additional query, even an identical one, disqualifies the rule. Ignore layers. Ignore active `@supports` blocks in every scope, including a query combined with a state or pseudo-element. A failed or unverified `@supports` disqualifies the rule. For a Base per-element edit without a class or token action, name the unconditional declaration or use "no declaration identified for this exact scope; add one for <target>". Report winning media rules separately under `overridden at`.
- In a state scope, the state must occur on the compound matching the element. Remove that pseudo-class for matching and keep it for specificity. An ancestor's state or a different state does not qualify. Refresh the forced-state view from the edited rule.
- In `mq:<condition>`, compare the complete media condition after whitespace normalization. Match base-state selectors even when the window is outside the breakpoint. Edit the CSSRule in place and show “Edits the rule inside @media (min-width: 768px); visible when the window matches it”. For a forced state or inactive breakpoint, check the winning declaration in the chosen scope at preview and Attach.
- List each distinct `cq:<name>|<condition>` with a matching selector once. An empty name gives an unnamed query. Require a size or inline-size ancestor for every selected element, with the exact name when specified. Disable unavailable options and explain, for example, “No container named card around this element”. A per-element edit nests its scoped selector inside the full `@container` query in `#__devtool_scoped_edits`. Its attachment says `applies: only inside @container card (min-width: 400px); write it in a @container rule for this element`. Rule edits require the exact name and condition. The panel indicates whether the query currently matches.

#### Combining a condition with a state or pseudo-element

**Scope** retains the other part when choosing one query and one selector suffix in either order. A second query replaces the first. Selecting a state toggles its membership in the subject compound. The menu offers removal of either part and **Base style** clears both. Freeze the current-window breakpoint when first selected. Store the query first in every ledger, history record and frame message, for example `@media (min-width: 1024px) · :hover`. Only the condition goes to the widths parser or `matchMedia`. Only the pseudo-element goes to `getComputedStyle`.

Require the exact enclosing query and a direct suffix on the resolved subject for both rule actions and source attribution. Reject additional enclosing conditions. Check every selected element for state eligibility and container ancestry before switching scopes. Explain a refusal and keep the previous scope. Wrap the real selector and the forced preview in the same native query in each document. A conditional force must never activate an unconditional forced preview outside that query. The AI receives `applies: write it in a :hover rule inside @media (min-width: 1024px) for this element`.

The row action, pending summary and attachment identify the target, for example `Apply to .card:hover` or `Apply to .card (inside @media (min-width: 768px))`. After the header both formatters print `  scope: :hover; this edits the rule for that state only, not the base rule` for a state. For a query use its full label and “that condition”. Omit this line for base. The `rule:` line retains the enclosing media and container context.

Undo, redo, row reset, Reset All, re-selection and Attach preserve the scope. Revalidation checks the written and resolved selector and the enclosing conditions. If the context changes, convert the edit to per-element previews in its original scope. Frame sync carries the scope key and label, and the frame lock also covers matching scoped rules.

**Revalidation.**
- **When:**
  - at once, from a `MutationObserver` on the document that watches `<style>` and `<link>` nodes being added, removed or changed. For a `<link>`, the check waits for its `load` or `error` event, because the new sheet does not exist until then;
  - while any rule edit is unattached, every 500 ms. This catches what no observer reports: `insertRule` and `deleteRule`, `replaceSync`, and `document.adoptedStyleSheets` changes. Each tick also reads, for every rule under edit, its `selectorText`, its `cssText`, and the value and priority of each edited property. Direct `rule.style` changes and `replaceSync` on its sheet are therefore seen, though no sheet was added or removed;
  - at Attach;
  - on each edit;
  - when the tab becomes visible again.
- **What is checked:**
  - the rule still belongs to a sheet in the document (`document.styleSheets` or `adoptedStyleSheets`);
  - its `selectorText` and enclosing condition text are unchanged;
  - the declaration still holds the value agnt wrote. Both sides are compared after the CSSOM normalises them: the value agnt wrote is re-read from a scratch declaration on agnt's own detached `CSSStyleSheet`, so `#fff` and `rgb(255, 255, 255)`, or `0` and `0px`, are equal and do not fail the check.
- **Identical inline stylesheet.** Rewriting the text of a `<style>` node can create a fresh sheet even when the text is identical. For a pending base **Apply to the rule** or **Add to a rule** edit, keep the rule edit only when the same node has a new sheet, the exact original text, media, ID and sheet position, and the same pre-edit CSS text at the same top-level rule position. Verify the replacement rule belongs to the live document before replaying the declaration. Undo and redo follow the replacement. Replacing the node itself, editing the original CSSOM or failing any check takes the conversion path below.
- **After Attach.** † An attached rule edit belongs to the AI, which will rewrite the rule and so set off HMR. Revalidation therefore stops for it, and it is never converted. Only rule edits not yet attached are revalidated.
- **If it fails** (HMR replaced or rewrote the sheet before Attach), the conversion happens at once:
  - the edit becomes per-element changes on the members still on the page where the rule edit was winning when it was made, each with an agnt preview, so the page keeps showing it (I1). Members where it was losing are left unchanged, so the conversion never forces a value that the page wasn't showing;
  - members that have left the DOM are named in the notice and kept in the attachment with `elementGone`, never dropped silently;
  - the mapping is recorded in the history step, so undo reverts the per-element changes it became;
  - a notice says `The stylesheet was reloaded; the change now applies to the 3 elements selected when you made it`.

**Utility classes.** Apply and Add are disabled for Tailwind utilities identified synchronously (§11). For other rules, when the rule matches more than three times the selection, or matches elements of other tags, Apply to the rule asks first. Example: `.p-4 styles 214 elements on this page (div, section, a …). Change all of them?`

**Rule edits combined with per-element changes.**
- A per-element change and a rule edit on the same property and scope can coexist. Base previews use inline style with `!important` when needed. Scoped previews use an element-specific `!important` declaration in the chosen state or query. The page therefore shows the per-element value, and both are attached.
- The AI line on the per-element change says `    note: this element also overrides the rule edit for .card below`.
- When Apply to the rule is chosen while selected elements already have per-element changes to that property, a choice is offered: `Keep their own values` or `Drop them so the rule shows`. Dropping is part of the same history step.

**Undo** is strictly history order. One step can hold several sub-changes (several elements, or a rule edit plus dropped per-element changes). Undo reverts all of them, in reverse.

**Data model.**
- Per-element changes stay in each element's ledger.
- Rule edits live in `state.ruleEdits`, in the shape given in §0's contracts. That section is the one definition.
- **Rule edits and the frame (§4).** While a frame session is open for an element, Apply to the rule and Add to a rule are disabled for any selection that includes it. A frame session can't open for an element that any unattached rule edit's selector matches, whether or not that element is selected. A frame can mirror a rule chosen as its target, but cannot recover earlier independent rule previews. The notice says `Attach or undo the rule edit first`.
- Attach covers every element with queued changes, selected or not.

### Generated boxes and additional states

**Scope** offers `::before` and `::after`. Read computed styles with the pseudo-element argument. For absent boxes (content is `none` or `normal`), **Add** first queues `content: ""` on just the elements missing that box. Undo and reset treat it like any other property.

The quick palette hides in pseudo-element scopes. Property search stays at the top of the panel. Use the originating element for selection and the complete selector for source advice. A rule must end in the selected pseudo-element and meet the same enclosing-condition checks as a state. Preview with the scoped element selector followed by `::before` or `::after`. Both formatters show `(::before)` and `applies: only the ::before pseudo-element; write it in a ::before rule for this element`, with the corresponding wording for `::after`.

Offer **Focus within** for elements with a focusable descendant, **Checked** for checkboxes, radio buttons and options, and **Disabled** for controls and fieldsets. Every selected element must qualify. Preview these states with the same forcing attribute as **Hover**, leaving actual focus and control state alone.

### Row cascade

Each property's 24px **Rules** button opens a kit popover. Use the same readable stylesheet walk, scope checks and precedence comparison as rule edits. Mark the first declaration **wins**. Strike through only the overridden declarations. Keep source locations readable and style eligible rows as buttons. Include selector, value, priority, sheet, enclosing queries and layers, inheritance source and the number of unreadable sheets. Selecting an eligible declaration sets **Scope** to its rule. The next property edit changes it.

### Grouping, so a 200-element edit is one message, not 200

- **One block per identical change.** Per-element changes with the same property, scope, original, current and rule are attached as one `style-edit` block. Originals and currents are compared after the CSSOM normalises them (the same scratch declaration as revalidation), so `#fff` and `rgb(255, 255, 255)` group together.
- **Every element is listed**, one line each: selector, tag, id, classes, and text cut to 40 characters, marked with `…`. No element is ever left out, so at the 200-element cap a block is about 20 KB.
- **Message size.** Split at block boundaries as described in §21.4.
- **Go fields:**
  - `attachmentInfo.StyleElements []styleElement`;
  - `StyleSelection {Selected int}`;
  - a new attachment type `style-rule-edit` with `Selector string, Source *styleSource, Changes []styleChange, Matches int, Unreadable int, Members []styleElement`. For verified changes, report reach, checked, confirmed, overrides and unchecked counts on separate labelled lines.

### Mixed values

- **A scalar row** whose elements differ shows `Mixed`. Typing sets all of them.
- **Scrubbing** adds the same delta only when every value has the same unit. Otherwise it is refused with `Mixed units; type a value to set all`.
- **A structured row** (shadow, gradient, font) shows `Mixed: 3 different values` and offers two choices:
  - **Set all to this element's value**, using the primary (first-selected) element, as one step;
  - **Edit one at a time**, which narrows the selection to the primary.
- Lists are never merged.

### Handles with several selected

- **Contained elements.** A selection where one element contains another is refused: `Move or resize the outer element only`.
- **Resize** applies the primary element’s size ratio on each dragged axis. The AI sees a line such as `width was 50%, kept as 55%`. The drag notice names excluded elements and their reasons.
- **Layout.** The elements stay in the layout, so their positions come from the layout as it reflows. That is the live-page equivalent of a group resize: there are no absolute positions to scale.
- **Move** writes the same `transform: translate()` offset to each element, like a single move today, and is described to the AI as a move to place in the layout.
- **History.** Each drag is one history step.

### With Show at this width

Show at this width keeps the full selection and any explicit rule or selector target. See §4 for how references and history travel across the frame boundary.

### Tests

**jsdom:**
- Per element is the default, and the `shared:` line is kept.
- Apply to the rule edits the `CSSRule` in place. A more specific rule still wins on the page.
- Rule identity holds across two identical `.card` rules in different `@layer`s.
- A replaced sheet converts a rule edit at once to previewed per-element changes, with a notice. Undo reverts the converted changes.
- Restoring a shorthand's saved longhands brings it back. An application change to another property of the same rule survives undo and reset. Undo after the rule was reloaded touches nothing but agnt's previews.
- A direct `rule.style.setProperty` by the page, and `replaceSync` on its sheet, are each caught by the poll.
- The toggle check marks a member where a stronger rule wins with the same value as not effective.
- The Select matching chooser and its counts.
- The utility confirm appears.
- Keep and Drop for overlapping per-element changes.
- Mixed, including the units refusal.
- Set all to this element's value.
- An identical change across 3 elements is one block. All 200 elements are listed. Split large batches and refuse an oversized block.
- The contained-element refusal.
- An auto-sized element stays unchanged and the notice identifies it.
- The 200-element cap.
- Ctrl+A in a text field selects text, not elements.

**The sweep** covers multi-element changes and rule edits in base, hover and media scopes.

**chromee2e:** 6 cards, 3 selected.
- A padding change shows on those 3, and the AI line carries `shared:`.
- Apply to the rule then shows on all 6 except one whose `#id` rule wins, which is unchanged on the page.
- The attachment is one `style-rule-edit`.

**Go:** block grouping, the element list and `style-rule-edit`.

**Done when** all of the above pass, and each of these mutations fails a test:
- rule edits made the default;
- identity by selector text;
- previewing through a scoped copy rule instead of in place.

## 2. Visual editors: box-shadow and text-shadow, gradients, grid tracks

### 2.0 Shared base

#### Visual system

The popover kit in `style-editor.js` is exposed as `host.ui`. It supplies
`popoverHeader`, `toolbar`, `layerCard`, `field`, `sliderField`, `iconButton`,
`segmented` and `caption`. Labels use system sans with a 13/12/11px scale for
titles, values and captions. Tabular numbers and suffixes share a 12/16px
monospace baseline. Fields are 28px tall. Cards have 8px padding and gaps,
6px corners and a 24px grip. Drag the grip or press Alt+Up/Down to reorder.
A 30×18px switch inside a 30×24px button hides the disabled item's fields.
Shadow offsets, blur and spread occupy two columns.

#### Editing contracts

**Tokenizer.** One CSS tokenizer (CSS Syntax Level 3) feeds one parser per editor. Idents keep their case: custom property names and grid line names are case-sensitive.

**Guard on open, on the element itself, against the page's own value.** No clone is inserted, so sibling selectors, ids, observers and grid context are untouched.

**Before probing:**
- **Not rendered.** An element with no boxes (`getClientRects().length === 0`, which covers `display: none` on it or an ancestor) is refused with `this element is not rendered; edit it where it is visible`.
- **Animated.** An element whose `getAnimations()` includes an animation or transition on the property is not probed while it runs. The editor says `animating; edit when it settles`, and probes once the animation finishes. Nothing is cancelled or paused, so the page's own animation state is never changed.

**The probe,** in one synchronous task, so the page never paints it:
1. Read the element's computed value C0, and the CSSOM specified value S0 that the page itself produced.
2. **Sentinel.** Write a sentinel value known to differ, through the same preview path and with exactly the priority the committed preview will use. If the computed value doesn't change, the preview can't show this property here. That covers an `!important` page rule that would win. The editor refuses with `this property cannot be previewed on this element` (I3).
3. Write `serialise(parse(S0))` through that path and read C1.
4. Restore the inline declaration exactly as it was, value and priority.

**Transitions are paused for the probe** (open and emit). Before step 2, read the computed `transition-property` list. If it includes `all`, refuse with `animating; edit when it settles` while `getAnimations()` reports any running transition. Remove only entries covering the probed property, including `all` and shorthands such as `padding` for `padding-top` or `border` for `border-top-color`. Use `none` if nothing remains. Keep the corresponding duration, delay, timing function and behavior entries, cycling shorter lists by their original indexes, and write the filtered longhands inline with `!important`. Leave unrelated lists untouched. After step 4, flush the restored value before restoring the exact original style attribute, including its absence. A transition on the probed property otherwise leaves the computed value at its start value right after a write. The probe then read "the sentinel changed nothing" and refused the editor on every element that animates that property, such as a card with `transition: box-shadow .2s`. `TestE2E_Inspect_EditorsOpenOnTransitionedProperties` proves this in Chrome for live shadow edits. It also checks that the element's inline style is unchanged afterwards.

**The outcome.** The visual editor is offered only if both hold:
- **C1 equals C0.** The oracle is the page's own value as the browser rendered it, not a value the editor produced.
- **The re-parsed specified value from step 3 equals `parse(S0)`.** This catches a misread that renders the same at this size, such as `minmax(0, 1fr)` read as `1fr`, or a % read as px.

Otherwise the row keeps its text editor, with a notice.

**Mutations the page can see.** The probe writes through the same path as the preview the user is about to see. An app `MutationObserver` therefore sees the same kind of mutation it already sees for every Inspect edit, and no new kind.

**Scopes.**
- A `:hover`, `:focus-visible` or `:active` scope is probed under the forced-state attribute Inspect already uses.
- A width scope whose `@media` is not true at the current width cannot be probed. There the guard is the model round-trip plus the field-semantics tables only, and the editor says `checked without the page: this width is not active here`.

**Guard on emit.** An edited value has no page oracle, since the page never rendered it. So emit proves three separate things, and the field-semantics tables prove the fourth.
- **Model check.** `parse(out)` must equal the model that produced it, compared on the fields that are serialised. Session fields are excluded: layer ids and turned-off layers.
- **The preview path is still effective.** The sentinel of the open guard runs again at emit, so a cascade change while the popover was open is caught. If it fails, the edit is refused.
- **The browser accepted `out`.** After `out` is written, the CSSOM specified value must be non-empty, and its re-parse must equal the model. An invalid value is dropped by the CSSOM and fails here.
- **The fields mean what the editor shows.** The field-semantics tables, independent of the serialiser, prove it.
- **If any check fails,** the edit is refused with a notice and not queued.
- **Width scope.** At a width scope whose `@media` isn't active, the two page checks are skipped, with `checked without the page: this width is not active here`.

**Field-semantics tables.** Each parser has a table of inputs with the expected field values, for example `blur: 24px, spread: 0`. The table is checked independently of the serialiser, so a parser and serialiser sharing one mistake (blur and spread swapped in both) still fails a test.

**Units.** Each length keeps its unit per field, and converts with the existing unit logic.

**Tokens.**
- **Token chip.** A field whose value is `var(--x)` shows a token chip with the resolved value. Replacing it asks first.
- **Whole value is a token.** The value shows read-only with **Unlink token**. Unlink replaces `var(--x)` with the token's authored declaration value: `authoredSource` on `--x` at its scope. Unlink uses the computed value, with a notice, only when that declaration cannot be read.

**Popover session.** Each editor opens in a popover that fits the panel. Its width is the panel's content width, and it never overflows.
- **History.** Every committed adjustment is one history step.
- **Escape** closes the innermost layer first. The order is:
  1. an open menu inside the popover;
  2. cancel an active drag;
  3. close the popover, keeping its committed steps.
- **Leaving the session.** Attach, Re-select, a scope change or a click outside closes the popover first. If the element leaves the page, the popover closes with a notice, and its steps take the `elementGone` path.

### 2a. box-shadow and text-shadow

**Model.** `layers: [{id, on, inset, x, y, blur, spread, color} | {id, on, token: '--shadow-md'}]`.
- A layer that is a whole `var()` reference is a token layer. It shows as a chip with its resolved value; it can be reordered or turned off, but not edited field by field without Unlink.
- text-shadow has no `inset` or `spread`.

**Editing.**
- **Fields:**
  - x and y;
  - blur, clamped at zero or above;
  - spread, which may be negative;
  - a colour (the existing `ColorPicker`);
  - inset.
- **Layers:**
  - toggle a layer off and on;
  - reorder;
  - add and remove.
- **Empty start.** An empty model shows `+ Add shadow`, which adds `0 2px 4px` in the page's text colour at 20% alpha.

**Layers turned off.** A turned-off layer stays in the model by its `id`, with its full CSS text.
- **Page.** It is removed from the page value.
- **AI line.** The change line reads `    layers: off: 0 8px 24px rgba(0,0,0,.2) (the user turned it off; remove it from the rule)`.
- **Undo** turns it back on, before or after Attach (I2).

**Go field:** `styleChange.LayersOff []offLayer`, where `offLayer` is `{ID string; CSS string; Index int}`, matching the JS contract.

### 2b. Gradients

The background row and each layer header pair a swatch with a short summary such as `linear 135° · 3 stops`. Wrap the summary when needed. Keep the full CSS in the tooltip and CSS field. Stop cards start collapsed. Select a stop to expand its fields, or click its heading again to collapse it. The angle dial and numeric field edit the same angle.

**What is edited.** The editor edits `background-image` only.
- When the value is authored through the `background` shorthand, the change is emitted as the `background-image` longhand. The AI line names the shorthand: `rule: .hero sets background: …; change only its image part`.
- The shorthand is never rewritten, so position, size, repeat, colour and the other parts are left alone.

**Model.** `layers: [{kind: gradient|url|other, …}]`. A gradient layer is `{type, repeating, angle, shape, size, position, from, interpolation, stops: [{color, pos?, hint?}]}`. `interpolation` is the colour space (`in oklch`); it is kept exactly as written, and the editor offers the CSS Color 4 spaces in a menu.

**Layers.**
- One tab per gradient layer.
- Gradient layers can be added, removed and reordered among themselves.
- `url()` and `other` layers are fixed chips in their place.

**Controls.**
- **Stop bar:** click to add a stop, drag one off to remove it.
- **Linear:** an angle dial plus a number.
- **Radial:** shape, size, and a position set with an on-page crosshair. Where the crosshair sits within the element's padding box becomes `at X% Y%`, rounded to 1%. A position written with keywords (`at top left`) keeps them until it is dragged.
- **Conic:** a from-angle and a position.
- **Repeating:** a toggle.
- **Empty start:** `+ Add gradient` adds `linear-gradient(180deg, <bg colour>, <bg colour darkened 10%>)`. When the background colour is transparent, the element's text colour is used instead, at 15% and 30% alpha, so the new gradient is visible.
- **Stops:** colour hints (a bare position between two stops) and double-position stops (`red 10% 30%`) are in the model. Hints show as diamonds on the stop bar, and double positions as a stop with two handles.

### 2c. Grid tracks and gap

**Visual controls in Redesign (§22.6).** Inspect keeps an editable CSS field beside **Open in Redesign**. The board adapter owns visual edits, undo and the design handoff.

**Properties.** The editor handles `grid-template-columns` and `grid-template-rows` with the same model and overlay, and `column-gap` and `row-gap` each on their own. Editing a gap authored through the `gap` shorthand emits the longhand and names the shorthand, as gradients do.

**Model.** The authored track list:
- `repeat(n, …)` groups;
- line names, including multi-name and trailing names.

Each track is one of:
- a length;
- `%`;
- `fr`;
- `auto`;
- `min-content`, `max-content`;
- `fit-content()`;
- `minmax(a, b)`, with both sides editable.

`subgrid` is shown and not editable. `repeat(auto-fill, …)` and `repeat(auto-fit, …)` are in the model, so they round-trip. Their tracks are edited in the list, never by dragging.

**Overlay.**
- **When boundaries are drawn.** Only when the expanded authored count equals the resolved explicit count in `getComputedStyle(...).gridTemplateColumns`. With `auto-fill`, `auto-fit` or implicit tracks, the lines are shown read-only and the overlay says so.
- **Direction.** Right-to-left grids mirror.
- **Cap.** The overlay draws at most 48 tracks; beyond that it shows a notice.

**Dragging the boundary between tracks i and i+1.** Exactly one rule applies to each pair.

| Left track \| right track | What the drag changes |
|---|---|
| length \| anything not intrinsic | the left track, in its own unit |
| % \| anything not intrinsic | the left %, as for a length |
| fr \| length or % | the length or %, on the right |
| fr \| fr | both: see below |
| either side intrinsic (`auto`, `min-content`, `max-content`, `fit-content()`, any `minmax()` other than the flexible form below) | locked, with a padlock; edit it in the list |

`minmax(0, Nfr)`, the usual Tailwind grid, counts as `Nfr` for dragging and is written back in the same form.

**fr beside fr.**
- **Offered only when the widths are proportional.** The resolved widths must match the fr ratio within 1 px. Otherwise content is holding a track at its minimum; the edge is locked with `content is holding these tracks; edit them in the list`.
- **The values.**
  - All arithmetic is in integer quarters, `q = fr × 4`, so it is exact.
  - `Q = q_i + q_{i+1}`.
  - `q_i' = clamp(1, round(Q × w_i' / (w_i + w_{i+1})), Q − 1)`.
  - `q_{i+1}' = Q − q_i'`.
  - Both are written back as `q / 4` fr.
  - The edge is locked when `Q < 2` (`too small to split`), or when either fr is not a multiple of 0.25 (`edit these in the list`).

**Gap handles.** Gap handles sit in each gap, and are shown at an 8 px hit width even when `gap: 0`.

**repeat().** Editing one track inside a `repeat()` writes it out in full, keeping the line names per track, with a notice. The board diff shows the old and new track lists.

### Tests (all three editors)

**jsdom:**
- **Field-semantics tables,** run independently of the serialiser.
- **Probe guard refusal tables:** `env()` in a field; an unknown function; a value the probe renders differently.
- **Emit-guard refusal.**
- **Tokenizer:** a table of inputs (escapes, strings, `url()`, comments, numbers with exponents, case-kept idents) with the expected tokens.
- **Unicode-range:** parsing and coverage of the sample text (§3).
- **Mutations.** Each of these fails a test:
  - removing the sentinel step, open or emit;
  - skipping the probe guard;
  - swapping blur and spread in both the parser and the serialiser;
  - removing the fr clamp.
- **History steps.**
- **Escape order.**
- **Off layers.**
  - Off and on again by id after a reorder.
  - Undo after Attach brings the layer back.
- **The fr table,** including the clamp, and a sum that is not a multiple of 0.25.
- **The pair-rule table.**
- **Locked edges.**
- **repeat() write-out.**
- **Right-to-left.**
- **Empty-start defaults.**

The live sweep covers shadows and gradients. Board tests cover visual grid edits.

**chromee2e:**
- A two-layer shadow.
- An fr|fr drag matching the formula within 1 px.
- A radial centre move.
- A shorthand-authored gradient edited as the longhand, with the other parts of the shorthand unchanged in `getComputedStyle`.

**Go:** `LayersOff` and `TracksNote`.

## 3. Font picker

### Where the list comes from

The picker makes no network request of its own. The list is built from:
1. readable `@font-face` rules;
2. the families in computed styles, walking at most 2,000 elements, with the cap stated in the footer;
3. `document.fonts`;
4. families named in the page's stacks that are installed. Browsers cannot list installed fonts, so a named family counts as installed when canvas text measured in `"<family>", G` differs from plain `G` for at least two of the three generics `monospace`, `serif` and `sans-serif`. A family that is itself the default for one generic still differs from the other two, so it is not rejected.
   - **Never measured if it could load.** Canvas measurement of a family that has any `FontFace` in `document.fonts` could start loading it. So this test runs only for names with no `FontFace` at all. `document.fonts` lists the faces of every `@font-face` rule, cross-origin ones included, so a family that may be a web font is never measured. With no face declared, the name can only resolve to an installed font, and measuring it fetches nothing;
5. the generic families.

### Showing a family without fetching it

A family is drawn in its own face only when either:
- it has `FontFace` entries in `document.fonts`, and every face for the weight and style shown, whose unicode-range covers the sample text, has `status === 'loaded'`; or
- it passed the installed-font measurement above.

`check()` is not relied on, since it is true even for a family that does not exist. Otherwise the family is drawn in `system-ui`, labelled `loads when used`. A family neither declared nor installed is not listed.

Family rows are 32px high with a name and an Aa 123 sample. A single caption under search names the rendered family and explains any fallback. Browsing a different family switches the caption to its preview name.

The segmented weight control shows declared weights. **More** reveals undeclared weights disabled. System and generic families have no reliable weight inventory, so show 400, 700 and the current weight first, with other weights enabled under **More**.

The weight strip uses the same loading check as the samples.
- available weights are drawn in their face;
- declared weights that are not loaded are labelled;
- for a family with `@font-face` or `FontFace` entries, weights it doesn't declare are refused, since the browser would synthesise them;
- for an installed system family (no `@font-face`), weights are offered and labelled `system font: depends on the weights installed on this machine`. They are not refused.

### Choosing a family

**Already loaded, or a system font.** Choosing it sets `font-family` to a full stack: the family, then the rest of the existing stack.

**Not loaded.** Choosing it asks first: `Using Fraunces makes the browser load it from fonts.gstatic.com (declared in /fonts.css). Use it?`

**More subsets.** A family whose faces for the sample text are loaded may still need other `unicode-range` subsets for the element's own text. When any face of the chosen family isn't loaded, choosing it goes through the confirm as well: `may load more of Fraunces for this element's text`.

**Cross-origin stylesheet.** When the declaring stylesheet is cross-origin, as Google Fonts usually is, its `@font-face` rules can't be read, and a `FontFace` doesn't expose its URL. The confirm then names the `<link>` element's `href`, which is always readable: `Using Fraunces makes the browser download it; it is declared in a stylesheet agnt cannot read (https://fonts.googleapis.com/css2?family=Fraunces). Use it?`
- **Confirmed:** the change is queued, and the AI line says `font: Fraunces is declared in /fonts.css and was loaded for this preview`.
- **Declared nowhere** (a family typed by name): the change is refused, since it would only preview as a fallback, which would break I3. The notice tells the user to load it first, or to add it as a fallback in the stack editor.

**Variable fonts.** The weight strip becomes an axis slider.

**Tokens.** `--font-*` tokens are offered first.

**Go field:** `styleChange.FontNote`.

### Tests

**jsdom:**
- merging sources;
- the footer cap;
- the drawing gate: a stub `FontFace` with status `unloaded` is drawn in `system-ui`, a stub that fails if `load()` is called is never loaded, and a family neither declared nor installed is not listed;
- the refusal of an undeclared weight;
- the refusal of a family declared nowhere;
- the stack being kept.

**chromee2e.** The page has:
- a same-origin `@font-face` that is loaded;
- one declared but not loaded;
- a second local origin serving a stylesheet split by unicode-range, in the shape Google Fonts uses.

CDP `Network` records every request while the picker is browsed: open, scroll, hover, switch weights. No font request may start, from any origin. Choosing the unloaded family then shows the confirm, and loads only after it is accepted.

**Mutation:** drawing every family in its own face fails the test.

## 4. Show at this width

### Choosing the width

The width is chosen and then verified.
- **First guess.** For `max-width: X` the first guess is X − 1, and for `min-width: X` it is X. Compound `mq:` conditions use the nearest edge of their width range.
- **Verification.** Inside the frame, `matchMedia(condition).matches` must be true. If it is not (orientation, combined or relative conditions), the frame tries the other side of the edge and then the midpoint of the range. If none matches, it says `This condition is not true at any width agnt can set (orientation: portrait?); edit it at the page's own width`, and no frame session starts.

### Breakpoint ladder and width summaries

Inspect loads the `widths` extension on opening the panel. Below Scope, the ladder
marks the current width and shows the primary element’s value source for the
focused or clicked property (initially padding; a click anywhere in a row
counts, including its editor buttons). Reset to padding on a new element.
Hide the ladder without a matching width query or in pseudo-element scope.
Keep the label fixed, wrap the chips and show full text in titles.
Each button shows its interval, then
Base or @media with the value; the full query is in its title. Each button
selects the winning
media query, or a page query covering the interval when the property still uses
its base value. An interval without a query selects Base. With responsive mode
open, the frame moves into the chosen interval.

Use whole CSS pixels for min/max, equality, one-sided and chained comparisons,
and intersections. Measure the browser’s initial font size once for
media-query em and rem. Omit the width summary if it cannot be measured.
Compare readable matching declarations by importance, layer, specificity and
source order. Ignore queries without a width condition, including print and
motion preferences. A width query with additional constraints such as orientation gives
no width-only evidence. Keep its full scope. For each supported condition the
CHANGED strip and both AI formatters use the same `widths` text, once per scope
in a block. Base edits carry `overriddenAt` where a readable media
declaration wins, including when the property has no base declaration. Different override advice
keeps elements in separate blocks.

Capture the rendered value and viewport width before the first preview of
each property on each element. Reuse that pair across scopes, keeping
pseudo-elements separate. Use the authored declaration for the old value
when available. Show `now:` only when the rendered value differs. Label
reverts of attached changes. Include a `rule:` line for each identified declaration.
When none is identified, suggest adding one only if no class or token action exists.

### Selection in the frame

Sync sends ordered XPath and fingerprint references. Resolve each to a distinct
node before editing. A missing or mismatched member blocks the whole selection
and the notice counts the failures. One committed adjustment sends one op
with each member’s original value, requested value and expected revision.
The main window checks every member before writing any and records a single
multi-element history step. Group identical changes as in §1 and keep the
actual frame width in `seenAt`. An explicit selector or pinned rule uses the
main window’s rule queue and a corresponding rule preview in the frame.

### The main window owns the queue

**The connection.**
- The main editor opens a `MessageChannel` and sends one port to the frame, by `postMessage` restricted to the proxy's own origin. All traffic then uses the port, so other listeners on the page never see it and cannot send on it.
- Each frame start carries a fresh `epoch`, a random id. Messages from an earlier epoch are ignored.

**Ordering, versions and retries.**
- **Op ids.** Every op carries `{epoch, opId, seq, key, base}`. `opId` is unique; `key` is the element, property and scope.
- **Committed adjustments are never merged.** Live movement during a drag is a preview in the frame and isn't sent. Each committed adjustment (§0, I2) is its own op, so it is one history step, as in the main window.
- **A global order.** Each op carries `seq`, a number the frame assigns in commit order within the epoch. The main editor applies ops strictly in `seq` order: an op that arrives early is held until the gap fills, or until the frame resends. History order therefore always equals commit order across keys. Committing width A, then B, then color C makes three steps, A, B, C, and Undo reverts C first.
- **Keys.** Ops for one key are sent in order. A lost op is resent with its `seq`. Ops after it wait in the main editor rather than being applied around the gap.
- **Versions.** `base` is the revision the frame expects that key to have just before this op: the last revision it heard, plus one for each of its own earlier ops on that key still in flight. Because ops apply in `seq` order, a second committed edit to a key while the first is in flight carries a base that is correct once the first applies. The main editor applies an op only if `base` equals its current revision, then bumps the revision; otherwise it answers `stale` with the current value. Reset and undo in the main editor bump revisions too, so a delayed op can never revive an edit.
- **Answers.** The main editor records every op's result by `opId`. A resend gets the recorded answer; it is never applied twice.
- **Lost answers.** The frame resends an unanswered op, with the same `opId`, after 1 s, then 2 s, then 4 s. It never rolls back on its own. After the last resend it shows `Connection to the page lost: edits paused` and stops taking edits.
  - When the channel answers again, the frame resyncs from the main editor.
  - If it never answers, the session ends.
  - Either way, the main editor's state is what stays, and the frame's previews are reset to it. An applied op whose answer was lost shows as applied after the resync; an op that never arrived shows as not applied. The row is never wrong in either direction.

**Other actions.**
- **Main window locked.** The main editor is read-only for the selection while the frame session is open, and shows `Editing at 766px`. † An undo or redo forwarded from the frame applies only to history steps for that selection or its target. If the newest step belongs to another element, it is refused with `The last change is on another element; undo it in the main window`. Reset in the frame resets the selection or target.
- **Undo, redo, Attach and Reset** in the frame are forwarded to the main editor, which carries them out and sends back the result.
- **Barriers.** These forwarded actions act on the whole element, so they are barriers, not per-key ops. Before the frame sends one, it:
  1. sends every committed op for that element (there is nothing to coalesce: committed edits are never merged);
  2. waits until every in-flight op for it is answered (or the session pauses).

  A barrier takes the next `seq`, so it is ordered after every edit committed before it.

  The main editor processes messages in channel order, so an Undo can never overtake the edit it is meant to undo, and Attach always includes the last edit. While a barrier is pending, the frame takes no new edits for that element.
- **Navigation inside the frame.** A client-side route change (`pushState`, `replaceState`, `popstate`) ends the frame session the same way a reload does. The frame bundle wraps those calls and reports the change, so the session starts a new epoch and resyncs. A node that left the DOM takes the `elementGone` path.
- **Frame reload, navigation, HMR or crash.** A new bundle starts a new epoch. The main editor sends the selection and the previews again. If the frame never answers, the main editor unlocks and says `Inspect stopped in the frame; your edits are kept`.

**Elements only at the narrow width.** Picking inside the frame is allowed.
- **When the element also exists in the main page,** it is matched by XPath plus a fingerprint of tag, id, classes and `data-testid`. Text only breaks a tie between candidates and never causes a refusal, because narrow layouts clamp and rewrite text. Its changes go into its normal ledger.
- **When it does not,** the main editor holds it as a narrow-only element keyed by XPath and fingerprint. Its preview exists only in the frame, and it is attached with `seenAt` and `note: only on the page below 768px`.
- **An element at full width whose fingerprint does not match in the frame** is not edited there. A notice says so.

**AI message.** It adds `    seen at: 766px in responsive mode`, and the narrow-only note.

**Go fields:** `styleChange.SeenAt int` (per change) and `attachmentInfo.NarrowOnly bool` (per attachment), matching the JS contract.

### Tests

**jsdom, two runtimes** joined by a `MessageChannel`:
- two committed edits to one key in quick succession are two ops and two history steps, in commit order, with no stale rejection;
- a lost op holds every later op, on any key, until it is resent and applied. History order equals commit order across keys, so Undo reverts the last commit;
- an Undo barrier sent right after an edit reverts that edit, never an earlier one;
- `pushState`, `replaceState` and `popstate` in the frame each start a new epoch and resync;
- a resent `opId` is applied once;
- stale-base rejection after a main-window Reset;
- a lost answer shows as applied after resync, and an op that never arrived shows as not applied;
- edits pause after the last resend;
- a new epoch after a reload, with resync;
- messages from an old epoch ignored;
- undo forwarded from the frame;
- a fingerprint mismatch refused;
- a narrow-only element attached with its note;
- `matchMedia` verification falling through to the refusal.

**chromee2e:**
- the frame opens at a width where the condition is true;
- an edit in the frame is queued in the main editor with `SeenAt`;
- a frame reload keeps it;
- a narrow-only element is editable and attached.

**Mutations:** each of these fails a test:
- dropping the stale-base check;
- dropping the epoch;
- making the frame the owner;
- answering a resend by applying it again.

## 5. Panel layout

Reserve 12px beyond board grid edges for placement handles before positioning line labels.

**Property disclosure.** Below the box model, the collapsible CHANGED strip appears for pending edits on the selection in the current scope. It opens when edits or moves arrive and brings the live modified rows and their individual reset controls together. Sections with zero authored properties start closed. Reset there affects those properties. Closing the strip returns the controls to their sections.

Open Layout and Spacing for containers, Typography and Spacing for text. With no authored spacing, an active background image or effect can take the second slot. Also open sections with changes. The 32px headers show set/total counts. Authored declarations stay visible even when equal to initial values. Non-static positioning reveals offsets. Flex and grid unlock their layout controls. A **Show N default properties** button reveals the remaining rows below a divider. Property search opens matching sections and defaults. Padding, margin and border radius each switch between a shared row and individual sides. Show the unit menu only for a single numeric value.

**Controls.** Panel labels use 12px proportional sans-serif text and palette labels use 11px. Controls are 28px tall, secondary targets at least 24px, and captions at least 11px. Secondary text meets 4.5:1 contrast and control borders meet 3:1. Live shadows and gradients have summary buttons. Grid and effects rows keep a plain CSS input and **Open in Redesign**. The tooltip and editor retain the full CSS. F2 focuses the raw field. Values that fail visual validation keep their text fallback.

**Floating quick palette.** After choosing **Float** (§20), the 288px palette has a 16px grip rail and a 28px alignment button opening a nine-cell pad. Measure after mounting and coalesce scroll and resize updates per animation frame. Protect the selection union with 12px clearance and 28px above for rotation. Keep 8px clear of the panel, menus and launcher and 12px inside the viewport. Reject overlap with text line rectangles, controls, media, siblings and painted cards. Ignore agnt UI and ancestor surfaces. Dock if the 250-rectangle content budget is exhausted.

Try start, centre and end along each side, with one parallel nudge for a clip of at most 48px. Reject distances over 160px. Rank clear locations by side bias (0 below, 12 above, 24 beside), plus 1.5 times edge distance, 0.02 times transparent container overlap area and 0/6/12 for alignment. If none fit, return the bank to its panel row and reset the toggle to show its actual position. Retry the saved Float preference at the next selection. Without a panel, keep the obstructed bank hidden. Hide the palette while any kit sheet is open. Show the computed display value even outside the preset choices. Dragging pins the palette until re-selection or double-clicking its grip.

### Visual system

The §2.0 kit uses a 40px header with one 28px Close button, a 36px
action strip and a scrolling body with 12px side padding and 10px bottom padding. Popovers have 10px
corners. Controls use a 24px minimum target and a 2px primary focus ring.
The kit uses `TOKENS.colors` with darker control borders (`#8795A8`) and
captions (`#59677B`). Grid areas reserves the 45px footer height below
Children so the final row can scroll fully into view.

### Sheet controls and edit scope

In board Properties, transition and animation expand one enabled layer at a time. Empty line-name fields open with **+ Line names**. Keyframes edits stops on the board copy. The grid placement CSS disclosure submits through the same placement checks as the line controls.

Highlight the current width and show the original and edited values for the corresponding scope. The Scope sheet highlights the chosen rule by CSS rule identity. Generated utilities and preflight resets carry their reason for being unavailable. The full stylesheet location remains in the tooltip.

### Sizing and placement

**Panel width.** The panel can be resized from the edge facing the page, through a 6 px grip, between 320 and 560 px. The width is stored with the panel position.

**Placement.** Keep a clear saved position. On resize, preserve the preferred edge inset, clamp to the viewport and realign open menus. When the selection overlaps it, compare both sides at full panel height. Minimise covered area, counting the left third three times and adding cost for obscured grid boundaries, especially the first boundary, and fully hidden named areas. Prefer clear top handles on ties. Board Properties uses a side gutter or available space above or below the component.
**Handle drags.** Keep the panel and open editor sheet mounted but hidden. On the docked edge show a strip up to 56 CSS pixels wide, clear of the dragged box. Show the live preview value for resize and offset. Undo in the strip cancels the current preview. Release commits through the existing editor. Pointer cancellation, Escape and window blur roll back the preview. Restore position, size, scroll and the same open sheet in either case. If neither end of the dock can fit the values and Undo clear of the element, cancel the preview and explain how to make space. These gestures use the existing edit kinds and scope keys.

**Launcher.** Map the live launcher rectangle into the page viewport. When the panel spans its horizontal position, reserve 8px above the launcher, including during sheet growth, moves and resizing.

**Panel height.** Normally the panel is limited to 70vh and the room below its top, leaving 8px below the footer. Its top stays at least 240px above the bottom of the window. An editor sheet may grow the panel upward beyond 70vh to give the sheet about 320px of content space, subject to the available window height. Closing the sheet restores the previous position and height limit unless the user moved the panel.

**Sliders.** A row's range slider that shows only on hover or focus is hidden with `visibility`, not `display`. It keeps its space, so the number field and unit button never move under the pointer. With `display: none`, a slider appearing on hover pushed the unit button about 130 px to the right, and a click aimed at it landed on the slider.

**Narrow layout.** Below 400 px each row takes two lines:
- the name, value, unit and **Rules** button (24px tall);
- the token menu and the reset button.

**Title and controls.** The selector shrinks and ends in an ellipsis. A separate chip beside it keeps the count visible for multiple selections, for example `3 selected`. Title buttons measure 28 × 28 CSS pixels. Row unit, token and editor controls have hit areas of at least 24 × 24 CSS pixels. Secondary text, including section counts, the defaults toggle, scope notes and field labels, has at least 4.5:1 contrast against the surface. Default rows retain full opacity. The panel and quick palette show a computed keyword such as `normal` as the placeholder for an empty numeric field. Disable the panel slider and hide units until a numeric edit. Opening or focusing a row must never write zero.

**Long text.**
- The number field sizes to its text, from 5ch up to 10ch. A longer value scrolls inside the field, and its title shows the whole value.
- Property labels keep the distinguishing edge or corner, for example `radius bottom-left`, `padding block-end` and `template columns`. Other long names use a middle ellipsis that preserves the suffix. Colliding labels wrap in full. The title and accessible label include the CSS name.
- Quick palette fields size to the value or placeholder with a 6ch minimum. This keeps `normal` visible.

**Font picker.** Weight buttons use 12px text and measure at least 24 × 24px. The caption in §3 names the rendered family and explains any fallback. For a generic fallback, the picker uses a unique match among installed families measured during catalog discovery, otherwise it shows the generic name. Browsing another family labels its weights as a preview.

**On-page handles.** Inspect provides resize and offset. Design tools draw inside the board frame. Closing a tool or changing selection removes its overlay.

**Editor sheets.** Scope, shadow, gradient and the font picker fill the panel content box. Cascade fits its contents up to that limit. Each sheet has one **Close** button in its header. The body scrolls independently with `overscroll-behavior: contain`. Panel and sheet bodies use thin scrollbars and a 20px fade at each edge with more than 1px left to scroll. The panel and popover roots show a 2px primary outline only for keyboard focus with `:focus-visible`.

Grid areas has two tabs. **Areas** contains names, the matrix and edge controls, with **CSS** in the footer. **Children** contains the assignment list, with **Assign children** in the footer.

**Anchored menus.** The unit menu opens below its anchor when it fits, then tries above. If neither fits, the menu uses the content height with **← Back** in place of Close. The font picker has one close control in its 40px header. The unit list stays 72–96px wide and aligns to the trigger’s right edge within the content box. Measure its height at that width.

Before placing, the function reveals the anchor: it opens the folded section or the folded defaults that hold it and scrolls it into the content box. A menu never covers the title bar or the Scope row:
- an anchor above the content box (the title bar's Select matching button) opens its menu at the top of the content box;
- an anchor below it opens its menu at the bottom;
- an anchor that still has no box opens a sheet over the content.

A popover opened from a folded row (by the API, a shortcut or a script) used to be placed against a 0×0 box at the viewport's top-left, above the panel. That was the font picker bug in the 2026-12-17 screenshots.

**Keyboard.**
- Tab moves in row order.
- Arrow keys step the value; Shift steps by 10.
- Escape closes the innermost open thing first: a menu, then a popover, then the panel.

### Tests

The chromee2e checks run at 1280×800, and at 1920×1080 with CSS zoom 1.5, each at panel widths of 320, 360 and 560.

For values of up to 10ch, in every row type:
- the input's `scrollWidth` is at most its `clientWidth`;
- the drawn text width, measured on a canvas, fits the content box.

For longer values:
- the field scrolls;
- the title holds the whole value.

For the panel:
- every open menu and popover is inside both the viewport and the panel's content box (never over the title bar or Scope row). This includes the shadow, gradient and font popovers, each opened at a panel width of 320;
- no row overflows.

`TestE2E_Inspect_PopoversStayInThePanel` opens live popovers (font picker, unit menu, shadow, gradient and Select matching) with a real mouse click. It runs with the panel pinned high, in the middle and low, at 1280×800 and 1280×600. The trigger row sits at the top, middle and bottom of the content box, and once in a folded section opened by a script click. Every popover must lie inside the content box. Check unit menus for a width of 72–96px and other popovers for matching horizontal edges within 1px. Against the editor before the reveal fix, the folded case fails.

**jsdom** covers:
- tab order;
- arrow-key stepping;
- the order Escape closes things in, with a menu inside a popover;
- the grip's minimum and maximum width.

**Mutation:** going back to the fixed 56 px field fails the drawn-text check.

## 6. Order and size

| Slice | Contains | Depends on | Size |
|---|---|---|---|
| E1 | Panel layout (5) and the popover/menu placement shared by everything after it | — | M |
| E7a | Multi-select, selection and per-element edits (§1 "Selecting", "Per element", grouping, Mixed for scalar rows, handles with the auto→px switch, caps). Most-used, so it comes early | E1 | L |
| E5 | Font picker (3) | E1 | M |
| E2a | Shared base (2.0): a CSS Syntax Level 3 tokenizer, the probe guard on the element, the emit guard, token flow, the popover session | E1 | L |
| E2b | Box-shadow and text-shadow (2a) | E2a | M |
| E3 | Gradients (2b) | E2a | M |
| E4 | Grid tracks, gap, overlay (2c) | E2a | L |
| E6 | Show at this width with the channel protocol (4) | E1 | L |
| E7b | Rule edits in place with revalidation; Mixed for the structured rows of shadow, gradient and font | E7a, E2b, E3, E4, E5 | L |

Each parser and serialiser (shadow, gradient, grid) is built and sized in its own slice (E2b, E3, E4), not in E2a.

**Done when, per slice:**
- the slice's tests in its section pass;
- the sweep covers its edit kinds across every I1 step;
- each mutation listed for it fails a test;
- both formatters carry its lines (I4);
- the gate is green.

E7b changes every structured editor's rows: each gets a Mixed state and the two choices that go with it. That work is counted in E7b's size, not hidden under it.

Every slice:
- extends the sweep;
- adds its lines to both formatters;
- shrinks the Limits section of `site/docs/features/on-page-design.md`;
- passes the same gate:
  - `make test-js`;
  - the proxy and `cmd/agnt` race tests;
  - the Inspect chromee2e tests, at both zooms.

The two Inspect demos are re-rendered in E1 and in E7b.

## 7. Risks and their containment

| Risk | Containment |
|---|---|
| A misread value is rewritten | The probe guard on the element itself (no clone), on open and on emit. Field-semantics tables independent of the serialiser. Refusal tables. All mutation-checked |
| The AI changes elements the user did not see change | Per-element edits by default, with `shared:`. Rule edits are opt-in and previewed in place on the real rule, so the page shows the true effect. Generated utilities identified synchronously cannot be edited in place. Broad matches require confirmation |
| HMR retargets a rule edit | Identity follows the `CSSRule` object except for an identical inline stylesheet rewrite. A `MutationObserver` revalidates it at once, as do Attach and each edit. A stale rule edit becomes previewed per-element changes, with undo mapped to them |
| The responsive hand-off loses, duplicates or revives edits | The main window owns the queue. A private MessageChannel, epochs, idempotent op ids, a commit-order `seq` with no merging, barriers, stale-base rejection, and resync from the main window instead of rollback in the frame |
| The font picker triggers requests or shows fonts that are not there | Families are drawn only from loaded `FontFace` entries or measured installed fonts. Any load needs a confirm. A zero-request assertion across origins and unicode-range subsets |
| A 200-element edit floods the terminal or loses elements | Identical changes are grouped and every element is listed compactly, about 20 KB at the cap. Messages over 64 KB split between complete blocks |
| The layout change breaks demos and tests | `data-property-row` and `data-property-control` are kept. Demos are re-rendered in E1 |

## 8. Out of scope for v1

Already covered by existing controls, so not part of this spec: padding and margin (the four-side box-model row), border-radius (numeric rows per corner), and flex alignment (the layout dropdowns added in `4123137c`).

The following features remain out of scope.
- align and distribute across a selection;
- component variants;
- editing a cross-origin rule in place.

Section 18 covers copying and pasting styles.

## 9. Layers and layout moves

Select a common container and use Redesign. Layers walks its board tree in document order. Selecting a nested node exposes Arrange in Properties. Moves change the board tree, preserve ids, and participate in board undo and structural diff (§22). Inspect has no copy, CSS order preview, recovery on re-render or ordered move request. The round offset handle still queues a CSS change with `resize: 'move'`.

## 10. On-demand editor extensions

- Embed each `style-editor-ext-<name>.js` separately. The development bundles carry a JSON map of names to URLs in `window.__devtool_style_editor_ext_src`. Neither the bundle nor the style editor contains the extension code.
- Serve `/__devtool/style-editor-ext.<name>.<hash>.js`. The hash is the first eight SHA-256 bytes in hex. Cache the current URL immutably. Serve current bytes with `no-store` for an old hash. Unknown names get 404.
- Open Design tools to load `board-tools`. It requests each dependency on first use and binds a fresh visual host to the rendered node. Concurrent loads share a promise. Registration through `window.__devtool_style_editor_ext_register(name, factory)` resolves the promise. Failures show the editor name and allow retry.
- The board reads keyframe definitions through the snapshot extension. It never installs a preview animation on the page.

## 11. Mapping edits to source

Opening Inspect starts the separate `source` extension in parallel with the
panel. Every queued property change, including a rule edit, gets a
`sourceMap`. This is advice for the AI. Mapping leaves the preview and markup as it found them after each class comparison batch below.

Inspect checks again at Attach, including the current rule, classes and font
sizes. It snapshots the queue so a later edit belongs to the next attachment.
The button shows “Mapping 3 of 5…” for up to 15 seconds. Unfinished
lookups become `unmapped` with “mapping did not finish within 15s”. Leaving
the page flushes the snapshot immediately. Late responses cannot change
an attachment already in the message. A responsive frame receives its Attach acknowledgement
after delivery.

### Attachment wording and mapping outcomes

- Compute remaining overrides per element before grouping. Exclude only an edit of the same property at the exact winning media scope. Suppress the hidden warning when no unchanged range remains.
- Both message paths use the number of elements in the block, even for subsets of a selection. Board keyframe definitions travel with the edited node in the board JSON.
- When the browser blocks CSSOM access, include each available href as “unverified (sheet not readable)”. Withhold the winning selector even if another readable rule matches. Editing a specific readable rule still uses its own verified identity.
- A missing map prompts a panel hint based on a runtime, script or generator banner. Prefer Next.js over its webpack runtime. Without evidence show generic build guidance. A stylesheet URL never establishes an original source path.

### Utility classes

1. Start with the rule identified by `authoredSource`. Remove one trailing
   state pseudo-class matching the scope. The whole remaining selector must
   be one class, and its CSS-unescaped identifier must occur in the element's
   class list. A selector list, nesting or a compound selector cannot prove a
   swap. Neither can a base rule standing in for a missing state or breakpoint.
2. Require just the edited property, allowing its equivalent CSSOM expansion
   and ignoring `--tw-*` declarations. Refuse a partial edit with, for example,
   “p-4 sets all four sides; the edit changed only padding-top”. A two-sided
   `px-4` cannot replace a change to one side either. For a component rule
   with other declarations, report “the value comes from .card, not a single
   utility class” when there is no original source location.
3. Search readable rules for the same declaration set, priority, state,
   `@media` and `@container` conditions. Use the matching rule's actual class,
   including escaped variants and arbitrary values. Never construct a variant
   from a prefix. Normalize through `normaliseCssValueViaSheet`, resolve
   `rem` and `em` against the root and element font sizes, and compare colours
   as RGBA. Resolve generated `var()` and `calc()` values, including Tailwind
   v4 spacing and color variables, on a temporary element in agnt's shadow
   mount. Use `display:none` and disable animations and transitions. Copy
   the selected element’s resolved custom properties referenced by the
   declaration, font size and line height. For a font-size candidate use
   the parent’s font size as the inherited basis. Compare percentages that
   remain percentages in computed style directly with one another. Remove
   the probe after reading it. Skip the suggestion if there is no shadow mount.
   A token such as `var(--gap)` must match that declaration exactly.
4. One match that passes the preview check below gives `class-swap` with `from`, `to`, the element's `classes`,
   `framework` and the generated declaration's `value`. Only when no class
   sets the property and there is no authored declaration can one match
   give `class-add` with `add` and a reason. Both actions tell the AI to edit
   the class in the markup. For an add, match the full ordered set of
   conditions, including named and unnamed containers and combined media
   and container queries. Layers do not impose a query. For a swap, match
   the enclosing layers too. At Attach recheck `container` and `nestedIn`
   along with the other fields of the authored rule.
5. Zero matches report “no generated utility sets padding: 24px”. For a swap
   append “Tailwind only ships classes your source uses, so either use an
   arbitrary value (the AI chooses the class) or a theme step”. For several,
   prefer a single candidate already present on the element. Verify the
   swap as usual, keeping that class on both edit and revert. Otherwise
   prefer a single candidate used on siblings or ancestors, then a unique
   candidate in the original sheet if none is used nearby. Keep the same
   scope, layer and live swap checks. On a tie list each class with the
   observed usage and sheet or layer evidence. Leave the swap unmapped. Duplicate declarations that make a class ambiguous
   also prevent a swap.
6. Disable Apply and Add when a sheet has a `--tw-*` declaration and the
   rule is in a utilities layer or the whole sheet has utility and base shape. If only a banner
   or source map identifies a utility later, mark the rule edit `unmapped`
   and tell the AI to change the rule only if the project's CSS owns it.
   A CSS module identified by its original selector and file is a module rule.

Apply the same evidence check to the original class, every proposed class
and the rule-edit warning. The framework is always `tailwind`. Accept any
of the following evidence.

- The rule is inside an `@layer utilities` block, including one inside
  another layer, and the same sheet has a `tailwindcss` banner or a `--tw-*`
  declaration. This identifies only rules in that block. Without either
  marker or the directive mapping below, report “a rule in a utilities
  layer that Tailwind did not provably generate”.
- The generated selector maps to a line in `sourcesContent` containing
  `@tailwind utilities`, `@tailwind components`, or an `@import` of
  `tailwindcss` or `tailwindcss/utilities` in single or double quotes.
- In the absence of a map or explicit utilities layer, a sheet with a
  `tailwindcss` banner or `--tw-*` declaration qualifies only when every
  style rule has utility or base shape. A utility has one class and one
  property (including its longhands), plus optional `--tw-*` declarations.
  Base selectors include elements, `*`, `::before`, `::after`, `:root` and
  `[type=…]`. Any other rule disqualifies the sheet from this fallback.

Keep a mapped component location. Only when the sheet shows Tailwind evidence but lacks proof for the class or an original location,
report “cannot tell whether .card is a Tailwind utility (no @layer utilities
and no source map to the Tailwind directive)”. Before removing a class, scan
all readable selectors for the same CSS identifier, including compound,
descendant, nested and functional pseudo-class selectors. Report the first
conflict and how many more there are. Removing the class would change those
rules too. Before adding a class in a swap or an add, run the same check
on the target. Include attribute selectors on `class` with equality, word,
hyphen, prefix, suffix or substring tests. Compare each attribute-based selector on each node in the preview check, stripping a trailing pseudo-element to test its host. A conflict requires a node to gain or lose the match. For example, `[class*="col-"]` matching both before and after the swap is safe.

**Preview check for swaps and additions.** Skip an inactive media query
with `unmapped: this width is not active here`. Check each container query
on the element too. If inactive, report “this container condition is not active
here; the swap cannot be checked on the page”. For a state, use the editor's
forced-state attribute and refresh its matching rules after changing classes.
Snapshot every computed property on the edited element, its parent, up to
50 previous and 50 next element siblings, and the subtrees of the edited
element and those siblings. Above 1,000 nodes total, report the count as
unmapped and skip the toggle. Include `::before` and `::after` on every node.
When the sibling sample is incomplete, refuse class selectors with sibling
combinators or `:has()` that could affect unsampled nodes. Report unsupported
selectors as unmapped. Check each forced state in turn with every class change applied. Pause running document animations
for both snapshots and restore time and playback state even on failure.
If an animation cannot be paused, skip the probe.
During the probe disable `transition-property` on nodes whose transition list
covers a declaration in the candidate rules or its longhands. Flush restored
styles before restoring those inline declarations exactly.

For hints and Attach, check all proposed
class changes on each element together. Remove their inline and scoped
previews while keeping other edits. For each batch, apply all the classes in one synchronous
task, read computed properties again and restore the exact class and style
attribute strings and scoped previews before paint. Page MutationObservers
see the class changes. A joint mismatch marks every proposal for that element
unmapped and names the first differing node and property.
At Attach, also apply every proposed class change across elements together.
Compare the union of those neighbourhoods, counting shared nodes once toward
the 1,000-node limit. Omit all affected scoped previews in one stylesheet update.
A failure marks the batch unmapped and names the elements checked together.
Require identical computed styles. Report the first difference and the winning
selector when the CSSOM identifies it, for example
`unmapped: swapping p-4 → p-6 would not reproduce the preview (padding-top would be 8px; .p-2 wins)`.

### Original stylesheet locations

Read a style element's text or fetch a linked or imported stylesheet through
the page with same-origin credentials. Refuse other origins (“the stylesheet
is on another origin”) and include the HTTP status on fetch failures. Use the
last `/*# sourceMappingURL=… */` comment. Decode inline JSON data URLs
(any `application/json` parameters, percent-decoded UTF-8 or a final
`;base64` flag). Report other media types as “unsupported source map data
URL (<media type>)”. For external maps, resolve the URL against the stylesheet
and fetch only on the same origin. For rules without a map or a more
specific utility explanation, report “no source map for this stylesheet”.
Cache inline maps by href or style element, exact CSS and base URL. Revalidate
external maps through the browser HTTP cache on every pass and compare the
response text before reusing a parse. Never cache element values.
Check byte counts while streaming both fetches. Refuse “stylesheet larger
than 10 MB” or “source map larger than 5 MB”.

Locate the generated selector followed by optional whitespace and an opening
brace. Scan block preludes outside strings and comments. Match the complete
ordered CSSOM chain of `@media`, `@container`, `@supports` and `@layer`
preludes, including layer names. Normalize whitespace around selector
combinators and commas. Require exactly one match in context or report “the rule
appears N times in the generated stylesheet”. Decode Source Map v3 (ECMA-426)
Base64 VLQ deltas for generated columns, source indices, original lines and
columns and names. Apply indexed section offsets, including the column offset
on the first line only. Use the nearest segment at or before the selector on
that same line. A missing or explicitly unmapped segment gives “no source
mapping at the rule on that line”.

Join `sourceRoot` and the named source, stripping only a `webpack://<name>/`
prefix and leading `./`. Report one-based `line` and `column`. Read the
original `selector` or selector list from the block at the mapped position
in `sourcesContent`. Ignore comments and delimiters in strings. For a rule
inside another style rule, including an implicit descendant, `&:hover` or
a nested `@media`, keep the mapped location and the exact original line in
`nestedLine`. Both formatters show `file:line` and the trimmed source line
in backticks, identifying it as a nested rule written inside its parent. Never expand that selector.
Refuse a position outside a rule block. For a top-level rule,
a different selector in a `.module.css`, `.module.scss`,
`.module.sass` or `.module.less` file gives `module` with the generated selector
in `generated`. Other locations give `sourcemap`. Without original content,
classify by filename and omit the selector (“selector not in the map”).

### Presentation

The AI message labels a base edit `(base style)` and shows the chosen state
or query for scoped edits. A document move has no scope label. Original
locations in the message include the one-based line and column. Rule lines
name enclosing `@layer` and `@supports` blocks as separate “(inside …)” labels
alongside media and container conditions. Use raw tokens for markup actions such as
`swap class hover:p-6 → hover:p-8 on this element`. Escape selectors in CSS
evidence such as `.hover\:p-8 sets padding: 2rem`. For multiple elements,
say “on these N elements”. For a scoped class swap or addition, replace
the instruction to write a rule with the variant note
`applies: only :hover — the hover: variant class covers it`.

A muted line on each changed row shows “→ class p-6”, “→ Button.module.css:12”
or “unmapped”. A missing map shows the build guidance described above. Hover for the reason. Both message formatters put one
`source:` line after the change's `rule:` line, including for rule edits.
For equal token values prefer the original declaration’s exact reference,
then a unique token used for that property in sibling or ancestor inline
styles for base edits. Prefer a fitting name defined in the same sheet
and spacing names over generic size names for spacing properties. Ties
carry all equally supported names, definitions and the count in `token`.
Include the value, selector, sheet and any local usage evidence for each.
Keep the edited value when the evidence cannot distinguish them.

For a block listing N elements, M is `source.shared + 1 - N`. Omit the
shared line if none remain or the change edits a class in markup. Otherwise
say “shared: that rule also styles M other elements. Give only these N elements a separate class or rule.” Use “1 other element” or “this element” for singular counts.
A rule edit says “the user chose to change the rule”. A document move
has `source: null` and its own move instructions.

The shared `source-map`, `grouped`, `grouped-tokens` and `rule-edit` fixtures
define the exact wording.

## 12. Filter, transform and motion editors

**Visual controls in Redesign (§22.6).** Inspect keeps an editable CSS field beside **Open in Redesign**. The board adapter owns visual edits, undo and the design handoff.

The board loads `effects` on first use. Filter and transform show one expanded function at a time. Select a summary to expand it, or add a function to open its controls. A failed guard leaves a notice. Preserve untouched functions and units from the captured CSS. The browser may already have normalised that CSS.

A slider or curve drag previews between pointer movements. Release restores
the pre-drag declaration before validating and committing one undo step.
Escape cancels the drag. A field, add, removal, move or toggle is one step.
Off functions are omitted from the board value. An empty list emits `none`. Board undo restores the prior list.

### Filter

Both `filter` and `backdrop-filter` have an ordered list with a drag grip,
an on/off switch and removal. The add menu offers blur
(0–50px), brightness, contrast and saturate (0–300%), grayscale, invert,
opacity and sepia (0–100%), hue-rotate (0–360deg) and drop-shadow. Unitless
ratios display as percentages. Drop-shadow uses the text-shadow parser for
two offsets, non-negative blur and colour. URL references, unknown functions
and arguments the fields cannot represent stay locked with their CSS visible.
Use the CSS field to edit their contents.

### Transform

Opening the board Transform tool loads `transform3d` alongside `effects` (§10).
The list edits translate, rotate, scale and skew, their axis variants,
`perspective()`, `rotate3d()`, `translate3d()` and `scale3d()`. Layer order
and units are significant. The individual translate, rotate and scale rows
also accept three-dimensional values, including axis-angle rotation.
Transform and perspective origins have nine positions and coordinate
fields. The transform origin picker keeps Z, which must be a length.
The perspective, transform-style and backface-visibility rows edit the
selected element. Select the parent to edit its own rows.

On a single selection, transform and rotate show three projected rings.
Pointer angles are measured in the ellipse's local coordinates around a
fixed centre for the drag. Shift snaps to 15°. Update the first enabled
matching axis function or append one. An authored individual rotate takes
precedence. A different axis composes with the existing rotation.
When the parent belongs to the snapshot and has no perspective, **Add 800px** writes to that parent in one undo step. Capture the parent to edit both nodes. Require a second click (**Confirm**) when fixed or absolute descendants would change containing block and report their count.

A positioned ancestor shields absolute descendants. A containing block
for fixed positioning shields both kinds.

Matrix layers stay read-only. **Decompose** factors numeric matrices into a candidate list. Compare all 16 components of the browser’s DOMMatrix for the original function and the replacement, before offering it and again on **Apply functions**. Require exact equality of the two Float64 arrays. The board guard checks the serialized replacement for supported CSS and parses the full list again to verify the proposed model. Refuse an unchecked result. Refuse unsupported projections, singular axes, Z shear, an unavailable browser check or a mismatch. Applying the proposal is one step.

### Motion

Transition layers have a property field with common suggestions, duration,
timing function and delay. Animation layers use the node’s own keyframe name, none and the current name, with duration, timing function,
delay, iteration count, direction, fill mode and play state. One timing selector offers presets and function editors.
A preset needs no other field. Choosing `steps…` or `linear()…` reveals
the function as editable text. Choosing `cubic-bezier…` shows four
numbers and two draggable points on a 120 × 120 SVG. X stays in [0, 1].
Y can overshoot. Ambiguous shorthand expressions such as var() stay in the
text row.

The editor uses a shorthand when the source exposes that shorthand. Otherwise
it reads each longhand separately. Property or name determines the layer count.
Shorter lists repeat as in CSS. A field changes only its own column. Removing
a layer adjusts the parallel lists whose values would otherwise shift, with
one undo step.

Animation **Preview** temporarily sets animation-name to none on the board node, flushes style and restores it. The snapshot has no page hover rules to replay for transitions.

## 13. Grid template areas

**Visual controls in Redesign (§22.6).** Inspect keeps an editable CSS field beside **Open in Redesign**. The board adapter owns visual edits, undo and the design handoff.

Choose **Grid › Areas** in board Properties to load the grid-areas extension.
The editor reads the captured declaration and commits through the board adapter.
It parses single- or double-quoted rows. A run of dots is one empty cell.
With no map, the matrix starts from computed row and column sizes, ignoring
line names. An empty axis gets one starter cell. An authored map keeps its
shape even when implicit or repeated tracks give a different resolved count.
A notice gives both dimensions. The page overlay uses the resolved tracks,
gaps and direction, with a visible count above 48 tracks per axis.

Choose a name, enter a CSS identifier with **New area**, or choose `.` to
clear. A drag paints the rectangle between its first and last cells. Named
rectangles carry their labels in the matrix and on the page. All rows must
have equal length. For each name, the number of occupied cells must equal
the area of its bounding rectangle. Invalid cells stay outlined in red
with a message such as `header is not a rectangle`. Nothing is committed
until the map is valid. Pointer release commits one history step, including
any repairs. Cancelling a drag restores its starting matrix.

Adding or removing a row or column at either edge changes only the map.
One cell per axis is the minimum. If an axis outgrows a fixed track list
(including numeric repeats), **Add a track** appends one `1fr` track through
the grid editor as a separate step. Track sizes remain in the grid editor.

The editor keeps raw CSS in one disclosure. The **Children** tab keeps
**Assign children** in the footer. Short sheets put both tabs in the
header row beside **Close**.

Each element child shows its computed `grid-area`. Choose names in the
selects and press **Assign children** to commit the selected placements
in one multi-element history step. Undo and redo keep the grid selected.
The board diff records placement changes on each child.

Unedited CSS retains the captured spelling. Edited maps use one double-quoted string per row, single spaces between cells, right padding for column alignment and `.` for empty cells.

## 14. Grid placement

**Visual controls in Redesign (§22.6).** Inspect keeps an editable CSS field beside **Open in Redesign**. The board adapter owns visual edits, undo and the design handoff.

**Open in Redesign** on a grid child's `grid-column`, `grid-row` or `grid-area` row captures its grid and loads `grid-place` through §10. Edit one item at a time. The CSS field remains available in Properties.

Use the board node’s captured placement. Auto, Span, Lines and Named lines keep
the authored arguments, including a span on either side of the slash and
negative indices. Count repeated names from the start or, for negative
indices, the end. Count named spans from the opposite line in the direction
of the span. Accept either order of name and count. Refuse unresolved names.
Named area chooses a rectangle from the parent's
`grid-template-areas`. The explicit line count comes from the authored
track lists (including numeric repeats) and the area map. Resolved pixel
tracks include implicit tracks, so use them only for geometry. Refuse
unknown track counts, including auto-repeat and subgrid, with a notice.
The overlay limit is 48 tracks per axis.

The overlay labels lines in both directions and shows authored names.
Drag an edge to snap it to a line or the body to move the rectangle with
its spans intact. The dashed preview and CSS badge are temporary. Escape
and pointer cancellation discard them. Release checks §2.0 and commits
both axes of a move in one history step. At the last line, **To the end
(-1)** changes a numeric endpoint to a relative one. A matching rectangle
offers its named area. Choosing it replaces pending axis changes in the
same undo step.

An out-of-bounds preview identifies the extra track. **Allow implicit
track** starts off. Turn it on and repeat the adjustment to accept it.
Overlapping explicitly placed siblings and the item get red outlines.
The board diff records the changed axes or area on the child.

## 15. Masks, clipping and blending

**Visual controls in Redesign (§22.6).** Inspect keeps an editable CSS field beside **Open in Redesign**. The board adapter owns visual edits, undo and the design handoff.

The board’s Shape tools load the clip extension on first use. **Clip** edits
geometry and **Mask** uses the board image editor. Open **CSS** for a raw
value. The board allowlist applies to both paths.

### Clipping

The shape model stores each coordinate with its own unit, the geometry box,
the polygon fill rule and an optional uniform inset corner radius. Insets
expand to top, right, bottom and left for editing. Circles and ellipses use
centre X and Y followed by one or two radii. Polygon coordinates alternate
X and Y. Percentages use the selected box's width or height, except a
circle's radius, which uses the diagonal divided by the square root of two.
The editor accepts numeric lengths, percentages and side keywords for radii.
URL clips, `xywh()`, `rect()`, expressions and compound corner
radii are read-only.

The fixed overlay draws the outline and 24px handles. Dragging a point,
centre, radius or inset edge snaps to whole percentages or pixels. Other
lengths convert back to the field's unit. A drag previews on the board node. Release restores the prior declaration before committing
one history step. Cancel or Escape restores it without committing.
Alt-click inserts a vertex on an edge. Delete removes a focused vertex
down to a minimum of three. The fields also offer add and remove buttons.
Triangle, hexagon, star, chevron and rounded inset presets use the current
units and reference box. An empty shape starts in percentages.

### Path and shape commands

The clip extension keeps SVG command letters and operands, expands repeated
argument groups and projects absolute endpoints and controls in border-box
pixels. An initial relative move starts at zero. Close returns to the
subpath origin. Smooth curves reflect a preceding control of the same
family. The dashed line shows the implicit control. Dragging a reflected
control makes that curve explicit. Arcs expose endpoints and radii.
The fill rule defaults to nonzero. Model and browser guards reject malformed data,
unsupported syntax and changes that fail specified-value round trips.

The same overlay projects `shape()` from a coordinate pair, with move,
line, hline, vline, curve, smooth, arc and close commands. Keep each
percentage or pixel operand in its own unit, including relative offsets.
Check `CSS.supports` before opening. Expressions, named positions and explicit
control-point origins are read-only. Pointer capture stays on the original
button during redraw. Shift snaps an anchor to whole pixels or a control
direction to 15 degrees. Alt-click inserts a line point before the chosen
segment. Relative insertion preserves the operand units and refuses curves
that mix pixels and percentages on one axis. Delete removes an endpoint while retaining
subpath origins. Handles require a single untransformed HTML border box.

### Masks

The mask tool uses the board image parser, serializer and layer cards. Add linear or radial gradients, upload an image, or adjust stops. Keep size, position, repeat, mode, composite, origin and clip aligned with reordered layers. Write only changed lists in the same board step. Refuse unresolved lists or a target that cannot group the changes.

### Blending

The same extension renders 16 CSS sample tiles for the element or each
background image. Expand repeating blend lists before editing one slot.
Hover writes a temporary declaration. Leave, dismissal and click restore
the previous declaration and priority before any commit. The parent
isolation switch uses the parent style history path in base style. The
isolation row edits the selection itself.

Clipping and masking can change appearance without changing the pointer target. Review the result on the board.

## 16. Keyframes

The animation-name row opens Keyframes in Redesign (§22.6). Capture requires one readable definition and one matching animation on the document timeline. Record an omission otherwise. Apply edits only to the captured node. The board namespaces the name on export. No live playback, shared rule mutation, fork or keyframe attachment remains.

## 17. Browser checks for queued edits

The `chromee2e` tests in `internal/proxy` read the page and the message panel’s formatted attachments together.

- `inspect_hmr_e2e_test.go` rewrites a style node. Changed CSS preserves the preview only for selected elements where the rule won. An identical rewrite keeps the shared rule.
- `inspect_frame_retry_e2e_test.go` drops one acknowledgement on the live port. The retry receives the recorded answer. A fresh frame document and epoch restore both previews with one history step and one grouped change.
- `inspect_history_e2e_test.go` covers automatic Attach on Re-select, undo on the previous element, the visible refusal to redo on another element, and automatic reverts that disappear on redo.

## 18. Auto repeat, colour models, style transfer and text

Colour and paste use the Inspect ledger. Auto repeat and rich text use board history.

### Auto repeat

**Visual controls in Redesign (§22.6).** Inspect keeps an editable CSS field beside **Open in Redesign**. The board adapter owns visual edits, undo and the design handoff.

The board track editor requests `autorepeat` on opening an automatic repeat or
choosing **Auto repeat** to add or convert a track. A card represents one `minmax()` track, with
`auto-fill` or `auto-fit` and at least one fixed bound. Opening never
writes a replacement for a spelling the track serializer cannot preserve.
Nested repeats, internal names and multiple template tracks stay in CSS.
The board adapter validates changes before commit. Restore the pre-preview
declaration before recording history. Count resolved tracks from the
browser, including collapsed tracks. Redraw on resize. The count describes
the whole axis at this width. It cannot prove the explicit line numbers
for a placement, so boundary dragging and numeric placement stay disabled.

### Colour

**Mix** requests `colour`. The selected model controls the sliders. Switching
models alone never queues an edit. Retain the source family for commits.
CSSOM can normalize HSL and hex to RGB. Recover a raw spelling only when
a unique declaration serializes to the same value. Preserve alpha separately.
Convert through linear sRGB and OKLab using the CSS Color 4 D65 matrices.
Check gamut before rounding. Explicit clamping clips the three sRGB channels.
Keep wide-gamut edits in OKLCH or require clamping for an sRGB destination.

Use WCAG 2 relative luminance and compare the unrounded ratio with 4.5
and 7 (3 and 4.5 for at least 24 CSS px or 14 pt at weight 700 or above).
Only report a ratio for a resolved opaque foreground and solid background.
Images, opacity, blending, filters and unverified states suppress the result.

### Style clipboard

`clipboard` snapshots authored values and their computed values in the source scope. The checklist starts with this element's changes in the current
scope. The shortcut copies those directly, opening the sheet if none exist.
Paste temporarily applies the batch to every destination in its active scope,
compares CSSOM values, then restores the preview before committing. Keep
shorthands intact, transfer custom properties as text and refuse the whole
batch with per-property reasons for missing boxes or mismatches.
It collects normal element edits into one history entry. Redo uses the
saved edits and original target set, independent of later clipboard changes.
Rule and responsive frame targets are excluded.

### Text

Double-click or press Enter on a board node to edit rich text (§22.1). Inspect never replaces live text.

## 19. Inspect visual regression checks

`TestE2E_InspectScreenshots` captures the default panel, unit menu, shadow,
gradient, the board Properties panel showing grid tracks, placement, path clipping and masks, font and edit target pickers, and floating
and docked quick palette. Each state runs at panel widths of 320, 360 and
560 CSS pixels and shell zooms of 1.0 and 1.5 in a 1920 × 1080 viewport.
The docked capture shows the panel row after a blocked Float request. The test waits for
fonts and stable geometry and clips to the visible surface in shell coordinates.

Each `<state>-w<width>-z<zoom>.png` must match the reference dimensions.
A pixel differs if any channel changes by more than 2 on the 8-bit scale.
At most 0.1% of pixels may differ. Follow the
[build3 baseline workflow](../testing-flake-registry.md#inspect-screenshot-baselines)
to review changes.

## 20. Inspect precision and palette placement

### Mapping completion

Attach snapshots the queue immediately. Count completed mappings across pending
attachments, including explicit refusals. Send waits for delivery of each
snapshot. At 15 seconds, mark each outstanding slot `unmapped: mapping did not
finish within 15s`. Completed slots keep their results. Navigation still flushes
immediately. Closing a pass prevents late writes.

The 1,000-node union allows five times the former coverage. Compare up to 16
nodes per batch (at most 48 boxes including generated content). Yield to an
animation frame between batches. Pause animations and suppress relevant
transitions for the probe. Restore class, inline declarations, forced state,
scoped styles and playback before yielding, even on a mismatch. Refuse a
changed target between batches.

### Multi-element resize

Scale the content or border box on each dragged axis. Convert the pixel target
using the element’s font size for `em`, the document root’s for `rem`, or one
hundredth of the containing block’s content dimension for `%`. Require a
known normal-flow containing block and a definite height for height percentages.
Recheck the basis at release. Exclude the entire element for an unsupported
expression, keyword, unknown basis or changed basis. Restore any prior preview
and show the reason. Queue the eligible elements as one history step. An empty
result creates no history or attachment.

### Compound subject states

One Scope picker toggles distinct states. Keep one optional query first and one
optional generated box last, for example `@media (min-width: 1024px) · :hover:focus-visible::before`.
Reject duplicates, misplaced boxes, a second box or condition, and disabled
keyboard focus. Leave the previous selection intact on refusal. Force matching
page declarations for the active states, including subsets, and target only
the terminal box in computed-style reads. Rule ownership requires exactly the
same states directly on the subject, in either order, and the same box and
enclosing query. Carry the full label through the §0 sweep and both formatters.

### Quick palette home

Start with a single row of type-specific controls under Scope. **More**
reveals the remaining controls inline. Remember More and Float independently
in local storage. Put Copy and Paste styles under **⋯** at the row's end.
Hide Float and the overflow menu for pseudo-elements and rule or selector
targets. Reserve about 40% of panel height at most for the header. On short
panels use **Quick ▸** beside Scope. Fold the box diagram into a live size
summary when it would crowd out properties. Opening it expands it in the
scrollable content. Keep all three corner labels visible when the diagram
and the active row fit together.

Use the §5 placement algorithm when Float is selected and
return the same controls to the header when cleared. Hide the palette for
generated boxes and open sheets. Review both placements at narrow widths.
Use the same multi-selection comparison as the property rows, including
authored units. Show **Mixed** for differing values. Hide the opacity slider
until a value is shared. **More** exposes layout controls in the panel.

### Scope and preview widths

Distinguish the selector field from the choices under **What to edit**.
Group the applicable choices under Base, States, Pseudo-elements, Widths,
Containers and Actions. Use two columns for states and keep their descriptions
available on hover and to screen readers.

For redesigns, report the window and measured component widths at capture.
The board toolbar labels its current breakpoint and width as **Preview**.
Keep the capture measurements out of the AI message’s list of limitations.

## 21. Attach and the queue

### 21.1. Undo after Attach

Keep the original attachment intact. Undo restores the page and queues a
`revert` for each recorded change, preserving its selector, scope and source.
CHANGED and the attachment share the action description, including removal of an added declaration, class reversal or restoration. CHANGED has an independent Undo that dismisses
just that request. Redo of the original edit cancels its pending revert.
A refused redo leaves the request alone. The sweep checks this queue entry
for each kind. Both formatters use the existing revert label and fixed note.

### 21.2. Layout changes

Arrange and undo on the board replace the former live drop retry (§9).

### 21.3. Review changes

Disable and mute the footer Attach button at zero changes. Hide it during
review so only the sheet offers Attach. Give each selector and scope a
heading, with one line per change and coloured text badges for status.
Focusing a row reveals the full value and any reasons. Include
requests, rule edits and width-only changes. Count edits across all selected elements. The CHANGED badge plus the count elsewhere equals Attach Changes. Mark missing mappings with neutral badges and put the reason in each title. Show a common reason once above the rows. Focus the heading and style Attach as primary. Cancel keeps the queue. Attach checks for changes during review. Only Send delivers the message. Keep Undo on one line in
both CHANGED and the drag strip. Automatic attachment on navigation,
re-selection and close still runs synchronously before the queue is discarded.

### 21.4. Message boundaries

The browser and terminal measure the rendered UTF-8 message, including
numbering, against 65,536 bytes. Pack complete attachment blocks in order.
Number split messages “part 1 of 3” and keep each part’s structured
attachments with its text. The proxy log retains the formatted context.
The terminal uses the separate prompt when supplied and formats each
attachment once. The terminal keeps separate parts separate even when the alert queue batches them during a busy period. A block that cannot fit stops the batch before delivery.

## 22. Redesign a component

**Redesign this element** and **Add a component here** share one footer button, **Design ▾**, so the footer stays one row at 320px and 1.5× zoom. The action uses the shared button kit and loads `board-snapshot.js` through §10’s extension registry. It produces a board document. It adds no Inspect queue kind, scope, history entry or style-edit attachment. The board owns the subsequent edits, drafts, export and Send to AI.

**Placement.** A component target with `relation: "replace"` requires a unique selector. Measure its border box before writing. Put the shadow host immediately before it, mark the original and check both the hide rule and the resulting geometry. Remove the marker from the actual node, including detached nodes, on recovery, route departure, eviction, full screen and close. Require an observable identity (id, key, href, src or a data attribute, including descendants). Serialize the subtree in document order with tag, classes, child count, id, key, href, src, srcset, alt, name, role, aria-label and sorted data-* attributes, excluding the replacement marker on the root. Include full subtree text and the ordinal among siblings with identical presentation. Store a SHA-256 digest when Web Crypto is available. Recheck the live selector and full serialization after asynchronous work before hiding anything. Otherwise compare the full serialization in page memory and save only a random lookup token. This keeps omitted page data out of the board. Refuse expired tokens and legacy fingerprints with a request to capture again. An ordinal can disqualify a match but cannot resolve duplicate identities. Recheck changes to identity attributes, text and siblings even while placed. Missing, changed or ambiguous identity leaves the original visible and reports the missing target. Application records with identical keys and identical markup cannot be distinguished. Target path and selector limits count Unicode code points (300 and 400 respectively).

**Capture.** Read the light DOM and computed styles at one viewport width. Skip formatting whitespace in grid and flex containers and collapsed spaces at block boundaries. Keep inline spaces. Read transforms from the readable cascade and note computed matrix fallbacks. Temporarily detach animation and transition effects during the synchronous walk and restore their targets on every exit. Semantic elements become tagged frames, mixed text becomes inline text nodes, and images keep typed image identity. Use positive tag, attribute, image and style lists at capture and rendering. Keep class names only as provenance. Record sanitized computed values for omitted board properties in node provenance. Count active container rules once per capture when their selectors match the root, a descendant or an ancestor, or cannot be parsed and explain omissions in plain language, for example “5 rules inside container queries were not checked against this element.” Exclude form state, scripts, styles and embedded content. For visible inline SVG, canvas, iframe, video, custom elements and detected shadow hosts, keep layout size and flex properties on a locked image node with no `snapshotSrc`. Use its accessible label, title or kind as text. Record its id and reason in `redesign.unresolved`. Count placeholders in capture notes, show a light box for icons and ask the AI to retain the originals. Skip hidden and zero-size instances. Refuse these kinds at the root. Closed roots created through attachShadow after injection are tracked by host alone. Earlier or declarative closed roots are opaque and cannot reliably be identified by page JavaScript.

**Evidence and limits.** Index selector matches by stable node id using Inspect’s readable-rule scan and source-map batch. Keep only contributions from the readable cascade (§22.4). Where a competing selector’s specificity cannot be verified, omit that property’s source and explain the omission. Count unreadable sheets and mark missing source locations unmapped. Preserve a frozen sanitized baseline and provenance outside the board’s undo snapshots. Refuse captures exceeding 2,000 nodes, depth 32, 2,000 characters in one text or alt value, or 512 KiB of UTF-8 JSON including metadata. Captured sizes describe one layout. Responsive intent outside explicit overrides remains unknown.

### 22.1 Board content

Double-click or Enter loads `board-content` through §10. The editing host is a rendered board node inside the canvas shadow root. Expand an inline selection to the complete text run in its block, stopping before sibling images or layout. A mixed container itself is refused. Use the shared button kit in the board’s segmented toolbar. A range must belong to the editing host. Bold, italic and links wrap selected text. Heading levels apply to a single paragraph, heading or text-only div. Lists and line breaks use browser editing commands. Report unsupported selections or commands in the board.

Suspend board shortcuts, clipboard handling, panning, dragging, drops and repaint during the session. Escape discards the DOM. Done, Ctrl/Cmd+Enter or blur cleans it and validates the proposed board before changing history. Preserve the block id and surviving child ids once each. A text run split by formatting needs additional ids. Reuse the sole text id when its wrapper disappears. A paragraph or heading containing new blocks becomes a div. Refuse empty text, more than 20,000 markup characters, overlong text runs or a board outside the document limits.

The rich mode of `sanitizeHTML` runs before paste insertion and again on commit. Keep p, a with HTTP(S) or relative href, strong, em, ul, ol, li, h1–h6, br and spans with classes in snapshot provenance. Canonicalize b, i and browser divs. Strip pasted identifiers, styles and other attributes. Store typed frames and inline text. Validate frame `href` and `richClass` again on load and export. Only emit page classes on export so they cannot act as board controls.

Replace image in Properties and a single file dropped on a snapshot image use `uploadImage` and `asset_put`. Recheck the selected object’s identity after upload. Keep id, alt and layout, replace `snapshotSrc` with the typed relative `src`. Each successful replacement or changed text session makes one board undo step. Baseline and provenance remain frozen outside that history. Neither operation creates an Inspect edit kind or scope.

### 22.2 Inspect in Properties

Selecting one redesign node loads `board-inspect` through §10. Keep one Properties panel. Show the Inspect scope or attached-edits notice at the top when present. Put **Capture notes** below Layers when no tool is open. BoardAdapter uses Inspect’s shared fields, captions and segments. It receives a board id resolver and board operations. It has no live rule target or stylesheet writer. The board owns selection, the active breakpoint, undo, redo and rendering. No Inspect queue kind, scope or attachment is involved.

Show effective board declarations from base through the selected breakpoint. When a node has no declaration, show the rendered board value as a muted placeholder. Leave the input empty until the designer writes a value. Translate camelCase keys to CSS names for display and back on change. Recheck the panel, selection and breakpoint after loading and on commit. Reject unsafe declarations and invalid CSS before changing history. Empty input clears the local declaration. Each accepted change goes through board style sanitation and one board commit. The groups cover colour, typography, spacing, borders, size, flex and grid basics.

The colour, background colour and border colour rows share Inspect’s swatch,
text field and **Mix** editor with contrast. Typography includes **Aa** and
text shadow. Borders includes box shadow. Each row opens the tool directly.
Use the same token matching as Inspect for colours, font size, line height,
spacing, radii and dimensions. Hide empty menus and list every match.
The font picker uses the current page’s declared and installed families and
the capture’s font tokens. Keep the undeclared-family refusal. Flag a
font that is not loaded. Text shadow inherits, including a child’s explicit
reset to `none`.

Record resolved custom properties on the component in
`redesign.provenance[id].tokens`. Use computed values so aliases resolve
where declared. On descendants check inline declarations and matching
rules for overrides. An unreadable sheet requires a computed scan and a
warning about incomplete coverage. Count omitted names and values in Capture
notes. A null override blocks an unusable value from inheriting the parent’s
token. Validate metadata on load and freeze it with the baseline. Older
boards can omit both token fields.

A plain winning `var(--name)` is evidence in `declaredTokens`, keyed by CSS
property. Show “page uses --name” beside the row. Keep the computed baseline.
A token choice writes the reference through board history, JSON, diff, HTML
and Send to AI. The request labels the old page declaration and quotes the
new token’s captured value for context. It asks the AI to use the token.
Accept a hand-typed unknown token with a warning that the board cannot draw
it. Compile only referenced definitions on the board root and redefining
descendants. Canvas, PNG and HTML share this CSS. Publication reads the HTML.

### 22.3 Redesign handoff

**Send to AI** on a Redesign board waits for image uploads and opens a review
before saving. Finish text editing first. The board renderer draws the frozen
baseline and the current component in separate inert shadow trees. Both fit at
one scale up to 2×. Narrow components sit side by side and wide ones stack.
Base alone uses the captured width. A breakpoint uses its board width. When
several widths have edits, the switch starts on the edited width if present.
Each changed node has one row from `redesignDiff`. Focus or hover highlights
the corresponding elements. Capture omissions, locked placeholders, failed
images and unsupported or unresolved styles appear with the review. Rule
mapping details stay in the request.

Enter confirms, including from the optional note field. Back, Enter on Back,
Escape or the backdrop dismisses the review. An empty diff offers only Back.
Confirmation saves the reviewed document and sends through the panel with
its attachments and a quoted designer’s note, preserving the composer draft.
The conversation opens on success. A failure leaves the review open for retry.
Back cannot recall a save already in flight. It cancels any pending delivery.
The review checks the document and panel attachment ids again before sending.
It pauses the normal file watcher and checks the JSON modification time at
save and when reading project context. A disk conflict refreshes the review.
With unsaved work, the review keeps the local edits and warns before overwrite.
Ordinary boards and Share still use the composer.

On save derive `redesign.diff` from the normalized frozen baseline and the saved document. Discard the derived field on load and regenerate it for each request. Reject missing baselines and ambiguous ids. Index by stable id and record `changes` in baseline order followed by additions, plus the `unchanged` count. Positions carry parent id and zero-based index. Compare ranks among siblings that stayed with the same parent to exclude shifts caused solely by insertions and deletions. Report both changed positions in a swap. Compare text, semantic markup and image references as old/new pairs. Within a text block, report a single `content` pair of escaped text and allowlisted inline HTML on the block. Omit inline wrapper and text-node churn. Keep structural changes to blocks and explicit style changes on surviving inline nodes separate. Compare declarations per CSS property and breakpoint, with null for base and for absent values. Added and removed nodes have their full definitions in the document and baseline respectively. Additions report text, assets, keyframes and declarations with null old values, including styles on newly folded inline wrappers. Count base and breakpoint changes for scope guidance. Expand asset paths relative to the saved HTML directory in the message. When category totals exceed changed nodes, append “a node can count twice” inside the summary parentheses.

Send to AI references the saved HTML and JSON. Refuse a stale request if the board changes during the save. List each changed id with original selector, classes and available markup evidence or omission reason. Keep unrelated contributing rules in JSON. Standalone text uses the parent selector and original child index. For absent declarations show the effective base, inherited or computed value when captured, for example `base color (computed at capture: "rgb(15, 23, 42)") → "#6d28d9"`. Use `(not set)` for unavailable or cleared values. Keep page data quoted and labelled as page content. Shorten long values in the review and message. Keep the full value in the row tooltip and saved JSON. Refuse messages over 65,536 UTF-8 bytes. Ask for integration in existing components while preserving behaviour, i18n keys, Link components, tokens and responsive layout.

### 22.4 Snapshot source evidence

Rank readable, active declarations for captured style and computed keys, including inline priority, layers, matching selector branches and source order. Index a rule only when it supplies at least one of those properties. A universal reset has the same test. Keep the unreadable-sheet and unchecked-container limits visible. Deduplicate lookups across nodes. Show completed and total lookups on the existing Redesign button. One 15-second deadline covers all lookups. Keep completed locations, label each unfinished rule “unmapped: did not finish within 15s”, ignore late results and recheck the target and viewport before opening the board.

### 22.5 Storage and publication

Check each component beneath the project root, including `.agnt`, `designs`, `assets` and the target files, for symlinks. Refuse with the component name before changing any board file. Recheck after creating directories and before replacing or deleting files.

The saved HTML has no trusted proxy origin. Publish embedded raster images and inline only exact stored `assets/<hash>.<ext>` references. Never fetch a snapshot URL. Replace network images with “Image unavailable” and report omissions, including the HTTP count, in the publish result. Remove absolute web links and report their count. Keep in-board fragment links.

### 22.6 Design tools on snapshot nodes

In full screen, Fit centres a captured Base preview when there is room for
at least 1.5× in both dimensions. It scales up to 2× without changing the
CSS width, the breakpoint or the handle coordinate system. Manual zoom wins.

Expand **Design tools** in Properties to load `board-tools` through §10. Each tool loads its dependencies on first use. Bind a fresh instance of each visual control to the active board frame. Its source is the effective board declaration, its preview target is the rendered node, and its overlays belong to the canvas shadow root. The shared fields and buttons come from `host.ui`. Keep the existing Layers tree and Arrange controls so there is one selection and one history for moves, content, images and styles. Keep the existing snapshot fields and queue kinds. In Inspect, count pending edits outside the current selection and scope in CHANGED. Mark a fully overridden base edit hidden in Review. Distinguish known competing winners from unverified results using attachment evidence, including both counts in mixed warnings. Retain the per-element action. Describe paired pixel limits as “Only from 768px to 1023px”.

Use a single short row per family. Show Grid (Columns, Rows, Areas, Placement) on a grid or its direct child. Show Motion (Keyframes, Transition, Animation), Shape (Clip, Mask), Effects (Filter, Backdrop filter, Blend) and Transform (Transform, Origin, 3D) for corresponding board declarations or keyframes. Keep Background available separately. Put other families under **More tools**. Scroll the open editor into view. Use one header with **‹ Tools** and the tool name. Hide the embedded title and close button while retaining toolbar actions. **‹ Tools** and Escape dismiss the editor and its overlays, restore the normal sections and focus the originating tool button, expanding **More tools** when needed.

Show the visual editor first, then its **CSS** disclosure where available, **All properties** and Layers. Fold the family rows, style sections, Arrange and other node controls into **All properties**. Keep sibling buttons at least 4px apart and give each slider a visible label. Display keyframe offsets as percentages. For each mask layer keep stops, size and position visible. Expand **More mask options** if repeat, mode or composite differs from `repeat`, `match-source` or `add`, respectively.

Hide Layers for a single node. Otherwise put a Layers heading above the tree and identify frames by tag plus up to 24 characters of direct text or an accessible label. Keep Name on ordinary boards only. Fold a sole text child into the frame row unless the text is selected. Refresh after edits and truncate at a word boundary with an ellipsis. Images start with Colour closed and use Alt text. Label filter sliders by amount, radius or angle. Offer parent perspective and isolation only for a parent resolved by `kit.nodeFor`. Place positive column numbers along the bottom and row numbers along the right within the frame. Reserve the corner and avoid the grips. Put negative equivalents in accessible labels and titles. Suppress collisions. For auto-repeat, keep track edits and the board’s raw CSS field available. Hide placement handles and line pickers.

Keep full-screen controls on one row with secondary actions under **⋯** and Close at the right. Blend selects layer, background or isolation. Transform selects the transform list, translate, rotate or scale. 3D selects transform style, perspective, perspective origin or backface visibility. Preserve the specific property on handoff.

Hi-fi snapshots never request the wireframe font. Wireframes, sketches and ghosts share one face and release it from the document when the last user leaves. Screenshot fixtures explicitly discard synthetic boards between shots. Normal close retains the unsaved draft and notice. Recheck grid tracks followed by the font picker at each width and zoom when refreshing baselines.

Resolve the node and breakpoint again after loading and before committing. Validate all declarations and targets before applying a group, including assignments to children and changes to the parent. A commit replaces the frame. Release old handles on repaint. Reopen the same tool on the selected node after commit, undo or redo, restoring the expanded layer, disclosures, scroll and keyboard focus. A selection change or closing the board dismisses the sheet. Preview colour drags only on the rendered node and commit once on release. Keep disabled shadow layers with the session’s history by node, breakpoint and property while the active layers agree. Omit them from CSS, saved data and messages. Refuse handle geometry under transforms or zoom when it cannot be mapped. As in §18, auto-fill and auto-fit remain editable as tracks. Do not infer explicit placement lines from resolved auto-repeat pixels.

Use the board style allowlist for normal declarations, breakpoint overrides and every keyframe stop. Keep the 400-character limit, balanced string check and all existing splice and load checks. Only `maskImage` and `backgroundImage` may contain an asset layer. Accept an entire `url("assets/<hash>.<ext>")` or unquoted equivalent matching the existing 32-lowercase-hex raster path. The other image layers are gradients or none. Resolve assets through the board store for preview and retain relative references in the saved CSS.

A node can own one `keyframes` definition with a name and an array of stops. Each stop contains an offset and a style object. Accept from, to, or a number from 0 through 100 with optional percent sign. Compile a validated identifier as `agb-<node id>-<name>` and bind the animation name in that node's rules. Stops are shared across breakpoints. Capture only a single identifiable document-timeline animation with one readable definition. Explain omissions. The board never edits the page's keyframes.

For each captured property, `provenance[id].sources` records the winning rule index, inline origin or an uncertainty reason. A shorthand requires agreement across its longhands. Every changed declaration, including one on a moved or edited block, names each old and new value and identifies that property's original rule and file:line when proven. Keep original CSS Module selectors, nested source lines and unmapped reasons. Use “computed at capture” for computed values. Add “no declaration found on this element” only for a readable scan with no winner or uncertainty. This evidence cannot prove inheritance. The source describes the captured viewport. Start with base edits even on wide components unless the Inspect scope matches a minimum-width override. For explicit overrides list the captured component width and each container breakpoint id and minimum width. Ask for a scoped override unless the source condition is verified. Without overrides, preview Base at the captured component width in full screen until a width is chosen. Leave breakpoint definitions and write targets unchanged.

Start the message with the selector, path, total changed nodes and counts by kind. Count a node once per applicable kind. Keep the unchanged count and zero-based convention beside the details. Fold inline text, formatting, links, classes and order only when the block records a content pair. Preserve separate styles, keyframes, attributes, overrides, HTML and assets. For a non-base Inspect scope describe only changed kinds. Base CSS uses the scope: label those edits "in scope" and their sources "at-rest rule", which the AI leaves alone. Breakpoint CSS also requires container width, and non-CSS changes apply across scopes. Compare with the at-rest design. Above 65,536 UTF-8 bytes report the size, limit and three largest entries by id, selector and KB. Template lookup allows 5 seconds and scans at most 5,000 files, 20 MiB and 20,000 directory entries.

### 22.7 Inspect handoff and review baselines

Capture the selected element. For grid placement capture its immediate grid parent and locate the child by object identity during traversal. Never infer an id from a selector or a child index. Pass only the captured id and tool to board.open. Refuse multiple targets, pseudo-elements, selector targets, a missing grid parent or an omitted child. Discard a result for a replaced panel or selection. Attach pending Inspect edits only after capture succeeds and report them in Properties. Refusals preserve the pending queue. Record the original selector in `redesign.inspectTarget` with its id when captured. For a state scope and CSS changes on another node, name the original subject and give `.x:hover .child` as an example. Width-only scopes need no subject note. Suspend the forced state through the identity check. Carry the intended Inspect scope in the snapshot and Send to AI. Show the scope in Properties, explain the at-rest preview and select any matching minimum-width override. Close Inspect on success. Resolve the board selection and breakpoint again after lazy loading.

The review shots for heavy editors use board Properties and the selected snapshot node. The grid-tracks diff now crops Properties. Refresh all widths at both zoom levels on build3, including header and palette changes after removing Layers and the move grip. Arrange replaces the drag shot. The mask example uses a gradient. The unpreviewed move and Drop again shots are retired.

## 23. Evidence at Attach

Resolve template hints after the box diagram mounts. Discard replies for an obsolete diagram or selection. Look up markup once per live element at Attach and wait alongside style mapping. Only identical evidence can describe an entire group or rule. A missing live element supplies no template evidence. Snapshot element nodes store markup in `redesign.provenance[id].markup`. The shared 15-second mapping deadline records `markupOmission` for unfinished lookups and ignores late replies.


- Each live rule check records the effective count as `verifiedCount`. Add `overriddenCount` to get the number checked for that property. Selector counts and the group’s combined member list cannot supply this denominator. Separate unreadable source declarations from observed results. Omit the count when the check did not run.
- Both formatters identify the winning rule, for example `#c6 (rule #c6 in /styles.css wins)`. Revert rule lines carry non-base scope. Keep media or container evidence on combined states and pseudo-elements.
- Keep source-map hints plain and give build guidance once. Copy styles avoids listing a shorthand with all its longhands.
- Both formatters put removal at the arrow’s destination for an added declaration or class. Restore an earlier edit only when the queue identifies it. Keep a hidden base edit limited to the selection and preserve breakpoint precedence.
- Recheck a scoped edit’s recorded base source before looking for an additive utility in the exact edited scope. Require the existing generated-class proof and live comparison. Never swap out the base.
- Probe the entire style paste with relevant transitions paused. Refuse probes that interrupt an animation. Check the computed endpoint and a sentinel through the same write path, then restore the batch before committing.

These changes use the existing queue kinds and scopes in §0.
