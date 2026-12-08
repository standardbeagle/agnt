# One inspector for the live page and the board designer

**Date:** 2026-12-07
**Status:** design; not built. Operator decisions recorded 2026-12-08 (§ Decisions). Ships behind a flag (§ Rollout).
**Replaces:** the property UI of `style-editor.js` (live-page style panel) and `paintInspector` / `appendStyleSection` in `board.js` (board inspector). `palette.js` (the mini floating palette) stays and adopts the shared controls.

## Decisions (operator, 2026-12-08)

1. **Breakpoint edits use container queries, with containers declared where needed** (decided 2026-12-08). Boards and their exports do this already: `@container board (min-width: …)` on the editor frame and on the export's `.agb-stage` wrapper (b6491911). On the live page, an edit scoped to a width becomes a rule in a stylesheet agnt injects, never an inline style, so the page's own rules keep working:
   - **Which container.** agnt walks up from the edited element's parent and stops at the first ancestor where declaring `container-type: inline-size` changes nothing:
     - its border-box width and height are the same before and after the declaration, measured in the page;
     - no descendant is `position: fixed` (containment would make the ancestor their containing block);
     - it is not the document's root, `body`, or an element that already declares a different `container-name`.

     An existing named container that qualifies is used as is.
   - **Declaring it.** The declaration is a rule in agnt's stylesheet (`container: agnt-c<n> / inline-size`), keyed by the selector agnt generated for the ancestor. It is listed in the change set as its own entry ("made `main.content` a query container"), so it is reviewed, sent to the AI and reverted like any other change.
   - **Thresholds are container widths.** The scope control reads "`main.content` ≥ 820px (now 960px)" rather than a viewport breakpoint, and it offers the container's current width as the starting threshold. The board's breakpoints are frame widths, so they are already container widths and need no mapping.
   - **No safe ancestor.** The edit applies unscoped, and the inspector says so: "No container can be declared here without changing the page; this change applies at every width". It is never silently widened.

2. **Two value-source markers.** Amber means "set at a narrower breakpoint, in effect here"; a separate outlined badge means "the page's own inline style". § Value source is to be updated to match.
3. **Focus previews on boards only.** On the live page a value changes only on commit (Enter or blur), and every change is recorded; § Edits and history's live preview row no longer applies.

Board multi-select has since shipped (a446ce42), so § Out of scope's note about it is out of date.

## Why

agnt has two inspectors that do the same job differently:

| | Live page: `style-editor.js` (4.5k lines) | Board: `board.js` inspector |
|---|---|---|
| Shape | Floating 360px panel in a shadow-root mount; drag, pin, position saved | Right column, 260px, in the board's shadow root |
| Sections | Box model diagram; computed styles grouped Layout / Spacing / Typography / Background / Border / Effects (rows editable); CSS variables with scope and usage; React props; `!important` scan | Layout chips (Stack / Row / Grid / Block); grid fields and presets; align / justify chips; grid placement; size; a "Style" disclosure of 10 fields with token chips; breakpoint overrides; Arrange |
| Controls | Scrubbers (horizontal drag, wheel, arrows, Shift ×10, Esc reverts), colour picker with formats, unit conversion, shorthand multi-value input, dropdowns | Text inputs and chips |
| Values | Computed values; one change per property (`property|inline`) whose "original" is the computed value at first edit; changes cleared on reselect; one before-screenshot per selection | The node's `style` / `at.<bp>`, flattened by `effectiveStyle` |
| Undo | None of its own: palette.js keeps an `undoStack` of `{property, prevValue}` and sends reverts as `devtool:design-state` `edit` events | Whole-document snapshots: `commit()` pushes `JSON.stringify(ed.doc)`; `undo` / `redo` restore them; covers insert, move, wrap and delete too |
| Output | Inline styles; a `style-edit` attachment for the AI (`selector`, `changes`, before / after screenshots) | `node.style` / `node.at.<bp>`, saved to `.agnt/designs` |

The live panel has the better controls; the board has the better model (scopes, tokens, layout presets). Users who iterate on a board and then on the built page meet two vocabularies. This design gives both one inspector: the same sections, controls, words and keys, with an adapter per surface that owns what an edit means and how it is undone.

## Principles

1. **Same layout, words and keys on both surfaces.** A section that does not apply is hidden, never renamed. Real differences are listed in § Words and differences and shown in the UI.
2. **Webflow's section order and value-source markers, Figma's controls.**
3. **Real CSS, visible.** Each control's CSS property is in its tooltip, its accessible description and the CSS view.
4. **Tokens first** for colour, radius, spacing and font.
5. **Keyboard complete.** Every action, including opening the inspector and picking an element, has a keyboard path.
6. **Show only what agnt knows.** Unknown provenance reads "unknown", never a guess.
7. **One gesture, one undo step,** on each surface's own history.
8. **Never trap a value.** Anything a control cannot represent stays editable as text.
9. **No regressions at a default flip.** A surface's v2 becomes its default only when it does everything the old inspector did.

## Words and differences

| In the UI | Board | Live page |
|---|---|---|
| Property keys in the kit and adapter | kebab-case; `BoardAdapter` converts to camelCase at its boundary | kebab-case (`element.style`) |
| **Edit for** (scope) | Base or a breakpoint: `at.<bp>`, a `min-width` rule | All widths, or "≥ preview width" while a preview width is set (§ Scopes) |
| **Content** (first section) | Text, items, variant, stencil | Not shown |
| **Props** | Not shown | React component props, when React is detected |
| **Tokens** | Board design tokens (`var(--b-…)`) | The page's CSS custom properties, subtitled "CSS variables" |
| **Attributes** | Allow-listed `node.attrs`, exported to the static HTML | Live attributes; edits go in the attachment |
| **Structure** (section) | Duplicate, delete, wrap in frame, move up / down | Not shown (agnt does not restructure a live page) |
| **States** | `:hover` / `:focus` / `:active` (phase 3b) | Not offered (§ Scopes) |
| **Reset** (row) | Removes the value from the current scope | Restores the element's original inline declaration (value and `!important`), or removes the property if there was none |
| Footer action | **Send to AI**: save, then attach the board | **Send to AI**: attach the change set |

## Layout

Docked width is 300px on both surfaces: the board column, and the live panel's new dock mode, which reserves width through `panelLayout` like the agnt panel. The floating live panel keeps today's 360px. At 300px every row holds one control; the floating 360px panel puts short pairs (size + weight, W + H) side by side. The header and footer are fixed and the body scrolls. The open section's header sticks to the top of the body, and the body has `scroll-padding-top` equal to the header's height, so a focused control is never hidden under it (WCAG 2.4.11). Floating height is at most 80vh; docked is full height. At 200% zoom the box model becomes four labelled fields per box and everything is one column.

Board, hi-fi, a card selected (300px ≈ 36 monospace columns):

```
┌──────────────────────────────────┐
│ ◧ Card   ↑ ↓ ← →      ⌖  ⇥  ✕  │ chip; parent/child/siblings; pick, dock, close
│ Edit for [Base|Tablet|Desktop] ⋯│ ⋯: path, CSS view, copy/paste styles, filter
├──────────────────────────────────┤
│ ▾ Content                        │
│  ● Title   [Revenue          ] × │ ● source marker; × reset (when set)
│ ▾ Layout                         │
│  ● Display [▭][⇉][▦][▬][⊘][▾]   │ 28px toggles; ▾ More: inline-flex, contents…
│    Quick   [Stack][Row][Grid]    │ board only
│    Dir     [→][↓][←][↑] [⏎]      │ flex only; ⏎ = wrap
│    Align   ┌─┬─┬─┐ Spread [▾]    │ alignment grid, axis-aware
│            ├─┼─┼─┤               │
│            └─┴─┴─┘               │
│  ○ Gap     ↔ 16      ↕ 16   [⛓] │ ○ = from Base
│ ▾ Spacing                        │
│  ┌ m ──────── 0 ──────────────┐  │
│  │ ┌ p ─────  24 ──────────┐  │  │
│  │0│24   320 × 180      24│0 │  │
│  │ └───────── 24 ──────────┘  │  │
│  └─────────── 0 ──────────────┘  │
│    Link    [One|Opposite|All]    │
│ ▸ Size                           │
│ ▸ Position                       │
│ ▾ Typography                     │
│  ▪ Font    [Inter · font.body ▾] │ ▪ = from the theme
│  ● Size    16             px ▾ × │
│  ▪ Weight  [600            ▾]    │
│ ▸ Fill  ▸ Border  ▸ Effects      │ (one per row in the real panel)
│ ▸ Attributes ▸ Tokens ▸ Structure│
│ ▸ Computed                       │
├──────────────────────────────────┤
│ 3 changes          [Save][Send…] │
└──────────────────────────────────┘
```

Live page, a card in a product grid, preview width 1024px set:

```
┌──────────────────────────────────┐
│ ◧ div.card  ↑ ↓ ← →   ⌖  ⇥  ✕  │
│ Edit for  ≥ 1024px  [All widths] │ live scopes (§ Scopes)
│ ☐ Also the other 11 .card        │ appears when the selector matches more
├──────────────────────────────────┤
│ ▸ Props (ProductCard)            │
│ ▾ Layout                         │
│  ▪ Display [▭][⇉][▦][▬][⊘][▾]   │ ▪ = from the page's CSS
│ ▾ Spacing  (box model)           │
│ ▾ Typography                     │
│  ● Size    18             px ▾ × │ ● = changed here (≥1024px)
│  ○ Colour  ■ #111  --text   AA 15│ ○ = the page's own inline style
│ …                                │
├──────────────────────────────────┤
│ 4 changes · 2 elements [Review…] │
│                [Reset all][Send] │
└──────────────────────────────────┘
```

Order of sections: Content, Props, Layout, Spacing, Size, Position, Typography, Fill, Border, Effects, Attributes, Tokens, Structure, Computed. An open section pushes the rest down.

**Default density.** Sections open by element type: text → Typography, Spacing; container → Layout, Spacing, Size; image → Size, Border; form control → Attributes, Typography; board stencil → Content. Wireframe boards show Content, Layout, Spacing, Size and Structure (styling is the hi-fi theme's job); hi-fi shows everything. The user's open / closed choices are kept per surface in `localStorage` and win. The filter (⋯, or `/`) matches labels, property names and section names; matching sections open while it is active and restore when it is cleared.

## Value source

Two independent markers:

1. **Source marker** before the label. Shape and colour together, always; each ≥ 3:1 against the panel. The colour swatch of a colour value is a square inside the field, never in the marker column.

| Marker | Meaning (both surfaces) | Board | Live page |
|---|---|---|---|
| ● filled, blue | **Set in this edit** | In the current scope | Changed by agnt for the current "Edit for" scope |
| ○ ring, amber | **Set elsewhere, in effect** | From Base or a smaller breakpoint | An inline declaration the page itself wrote |
| ▪ square, grey | **From the stylesheet** | From the wireframe or hi-fi theme | Computed value differs from the browser default for this tag (`getDefaultStyles`) and is not inline: the page's CSS or inheritance set it |
| none | Default | Not set and not themed | Equals the browser default |

   The description (`aria-describedby`) says which, in words: "set here, Desktop", "from Base", "page's inline style", "from the page's CSS", "default". On the live page "from the page's CSS" covers inherited values as well: agnt knows the value differs from the default, not which rule set it, so it does not say. The Rules view (phase 3c) lists candidates without claiming a winner.

2. **Token chip** inside the value: the token name when the value is `var(--…)`, whatever its source.

**What the live adapter reads.** `getComputedStyle` returns resolved values (`1fr 1fr 1fr` becomes `320px 320px 320px`, `var()` its value, `%` / `rem` become px). So `read` returns `authored` (the inline value when there is one, agnt's or the page's, else `null`), `computed`, and `source`. Controls edit `authored` when present. When it is `null` the field shows the computed value in grey; numeric computed values can be scrubbed or typed and write a new inline value. Structural controls that resolved values would mislead say so: the grid track list shows computed tracks read-only ("computed tracks; the stylesheet's own value is not visible here") with **Replace…**, which writes a new inline `grid-template-columns`.

**Rules view** (phase 3c, live, inside Computed). For the focused property: the matching rules from readable sheets that set it or a shorthand containing it (selector, sheet, `@media` / `@layer` / `!important`), dimmed when their condition does not hold now; one line per unreadable cross-origin sheet ("styles.example.com: not readable, may also set this"). Titled "Rules that match this element", never "applied rule".

The board computes source exactly with a new `resolveStyle(node, bp)` that walks `style` then `at.<bp>` in breakpoint order, and marks theme values from the theme's own rule list.

## Scopes

- **Board.** **Edit for** tabs list the board's breakpoints, custom ones included. Base writes `style`, others `at.<bp>`. `[` / `]` switch tabs (outside text fields).
- **Live page.** Inline styles have no media queries, so the live adapter emulates them for the preview, the way the board renders `at.<bp>`:
  - **All widths** (default, and whenever no preview width is set): edits are recorded for all widths.
  - **≥ preview width**: picking a preview width (responsive mode, header ⋯) offers "Edit for ≥ 1024px". Edits are recorded with `minWidth: 1024`.
  - When the preview width changes, the adapter re-applies, for each changed property, the value whose scope holds at the new width (largest `minWidth` ≤ width, else the all-widths value, else the original). What you see at 768px is what you set for 768px.
  - The recorded width is the responsive-mode viewport width, not the window, so docking the panel does not change it.
  - The attachment states the intent per value ("padding: 16px at all widths; 32px from 1024px"), the same `min-width` semantics as the board, so the AI writes media queries, not guesses.
- **States: board only.** `node.states.<state>` (and `at.<bp>.states.<state>`), compiled to `[data-b="…"]:hover`. Scope selection is then two-dimensional (breakpoint × state). Injected script cannot force a pseudo-class on the live page (Chrome DevTools uses the CDP's `CSS.forcePseudoState`), and inline styles cannot be state-scoped.
- **Matching elements (live).** When the selected element's selector matches others, **Also the other N .card** applies each commit to all of them as one undo step, and the attachment says the change is meant for the selector.

## Edits and history

| Step | Board | Live page |
|---|---|---|
| **Preview** (scrub tick; focus or hover on a preset, alignment cell or menu option) | Sets the value on the rendered elements' inline style in the editor frames; `ed.doc` and history untouched | Sets the inline value; recorded nowhere |
| Preview ends without commit (pointer cancel, blur, `Esc`, focus leaving the option, selection change, panel close) | Inline preview removed | Previous inline value restored |
| **Commit** (pointer up, `Enter`, `Space` on an option) | `validateStyle` → `applyStyle` → `commit()`: one snapshot | Validate → write → one history command → one change entry → one `devtool:design-state` event |
| Refused value | Old value stays; field `aria-invalid` with the reason | Same |

**Each surface keeps its own history; the kit only calls it.** The adapter exposes `undo()`, `redo()`, `canUndo()`, and `transaction(fn)`.

- **Board:** unchanged snapshots. `transaction(fn)` runs a multi-property gesture (linked spacing, a preset, paste styles) against the document and calls `commit()` once, so style edits and structural edits (insert, move, wrap, delete) stay in one ordered history.
- **Live:** a command stack in the live adapter: `{targets, changes: [{prop, before: {inline, important}, after}], scope}`. `targets` hold `WeakRef`s where the browser has them (all agnt-supported browsers do), else strong references dropped when a `MutationObserver` sees the element leave the document. Undo applies `before` to those targets even if the selection has moved; if they are gone, the command is skipped with a notice.
- **One owner of Ctrl/Cmd+Z per page.** With the v2 flag on, the live adapter's stack owns the shortcut; palette.js's handler checks `window.__devtool_inspector_kit && kit.ownsUndo()` and yields. Palette edits enter the stack because refactor 8 adds `before` and a `gesture` id to `devtool:design-state` `edit` events (palette.js already captures `prevValue`). With the flag off, nothing changes. Inside a text field, Ctrl/Cmd+Z is the browser's text undo while the field differs from its committed value; then it undoes the last command.

**Change sets (live).** Kept per element across selections until sent or reset (today they clear on reselect: a behaviour change for the changelog). Also kept in `sessionStorage` by selector, so after a reload or hot-module refresh (which wipes inline styles) the footer shows "4 changes not applied after reload" with **Re-apply** and **Discard**. **Review…** opens a list grouped by element: each entry (property, value, scope) can be removed or edited before sending; removing one re-applies the right value as in § Scopes.

**Reset (live)** is a behaviour change: today Reset removes the property and the attachment's "original" is the computed value. In v2 each entry stores `before.inline` (value and priority, used by Reset and Undo) and `before.computed` (sent to the AI, as today).

**Edits with no effect (live).** After a commit the adapter compares the element's computed value for that property *before* and *after* the write. If it did not change although the authored value did, the row says "No visible effect" and the description lists the usual causes: an `!important` rule, a property that does not apply here (e.g. `width` on an inline element), or a constraint (`max-width`). It offers **Write as !important**, recorded as such in the attachment. Comparing before with after avoids false alarms from resolved units; a property mid-transition is compared after `transitionend` or 500 ms.

**The page fights back.** A `MutationObserver` on the selected elements' `style` attributes ignores records produced while the adapter writes (a write token) and records whose value equals the expected one; anything else marks the affected entries "overwritten by the page" with **Re-apply**. A removed or replaced element offers **Find again** by selector.

**In-place refresh.** Every control has `update(value, meta)`; refresh calls it instead of rebuilding (today's `refreshRowForProperty` empties the row). A focused field with an uncommitted draft keeps it, shows "changed elsewhere", and takes the new value on blur unless you commit yours.

## Sections

1. **Content** (board). Text, items, variant, stencil switch.
2. **Props** (live). Today's React section: tree, type badges, "send props to AI".
3. **Layout.**
   - **Display:** toolbar of five icon toggles (block, flex, grid, inline, none) and **More ▾**: `inline-block`, `inline-flex`, `inline-grid`, `contents`, `table`, `flow-root`. Another value shows as a text chip in More's place. Board's Stack / Row / Grid / Block chips stay as **Quick** (board only).
   - **Flex:** direction, wrap, gap with row / column link.
   - **Alignment grid:** 3×3 cells showing *visual* placement, mapped to `justify-content` / `align-items` from `flex-direction` and writing mode (in a column the horizontal axis edits `align-items`). **Spread ▾**: `space-between` / `-around` / `-evenly`.
   - **Grid:** track lists for columns and rows; each track a chip whose number scrubs (`fr`, `px`, `%`) and whose menu offers `auto`, `minmax(…, 1fr)`, `fit-content(…)`; the list menu offers `repeat(auto-fit, minmax(240px, 1fr))`. A track the editor cannot split stays one chip with **Edit as text**. `fr` appears only here. Live tracks: § Value source.
   - **Presets:** the board's `GRID_PRESETS`, both surfaces.
   - **Areas editor** (phase 3b): a table of text cells, one per track intersection, with row and column headers. Names quoted per row; empty cells emit `.`; a non-rectangular name sets `aria-invalid` on its cells with a description and a summary line; checked with `CSS.supports` before commit.
   - **Children:** grid child: span chips, start / end, area picker (today's grid placement, kept). Flex child: grow, shrink, basis, `align-self`, order.
   - **Columns overlay** while Layout has focus: board inside the frame (as today); live in agnt's own highlight layer, never in the page's DOM.
4. **Spacing.** style-editor's `renderBoxModel` diagram. Each number is a spinbutton: horizontal drag scrubs (as today, `ew-resize`), `↑` / `↓` adjust, `Enter` commits; `F2` or `Space` opens a small editor with unit and spacing tokens. **Link** (One / Opposite / All) is a toolbar; `Alt` / `Shift+Alt` during a drag are shortcuts for it. Margin is hidden on the board root.
5. **Size.** W / H with a unit menu (px, %, rem, vw / vh, auto, fit-content, min-content) and Fill / Fit; min / max; `aspect-ratio`; `overflow`; `box-sizing` (live).
6. **Position.** `position`, inset fields, `z-index`. The board disables `fixed` / `sticky` with the sanitiser's reason.
7. **Typography.** Font family (tokens, then fonts the page uses), size, weight, line-height, letter-spacing, align, decoration, transform, colour. **Contrast** badge (ratio, AA / AAA) against the nearest ancestor whose background is a solid colour with alpha 1, only when nothing between has `opacity` < 1, a `filter`, `mix-blend-mode` or a background image; otherwise "unmeasured". The board always measures (its renderer knows the colours).
8. **Fill.** Background colour, two-stop gradient, image (live only).
9. **Border.** Width / style / colour with a per-side link; radius with a per-corner link.
10. **Effects.** Shadow list (x, y, blur, spread, colour per layer; Move up / Move down / Remove buttons), opacity, `filter: blur()`; transitions read-only on the live page.
11. **Attributes.** Role, `aria-*`, `alt`, `title`, label association, the computed accessible name, this element's accessibility-audit findings.
12. **Tokens.** Live: today's CSS variables section (scope, usage map, edit, reset); chips show names without `--` and the group prefix. Board: tokens, plus **Create token from this value**.
13. **Structure** (board). Duplicate, delete, wrap in frame, move up / down (today's Arrange).
14. **Computed.** Every computed property, a "changed from default" filter (`getDefaultStyles`), `!important` flags; rows stay editable as today; the Rules view (phase 3c).

**Number fields** accept units (`2rem`) and arithmetic (`16*2`, `+8`, evaluated on `Enter` by a small parser, never `eval`). Scrubbing works on any numeric value shown, authored or computed. Values a number field cannot parse (`calc()`, `clamp()`, `var()`, `auto`, `normal`) show as text, and scrubbing is off until you type a number (today it would jump from 0).

**Colour.** Today's picker and formats, the EyeDropper API where the browser has it, token swatches first.

**CSS view** (⋯). The current scope's declarations as text, kebab-case, one per line. Live: agnt's edits are editable; the page's own inline declarations are listed read-only above them. A line commits on `Enter` or blur; an invalid line keeps its text, gets `aria-invalid` and an error description, and is not applied. **Copy CSS** / **Paste styles** copy the scope's declarations and paste them as one undo step.

## Keyboard

Shortcuts apply while focus is inside the inspector; single-key and arrow shortcuts only when focus is not in a text or number field. The panel's root stops propagation of the keys it handles; a host page listening on `window` in the capture phase can still see them (a known limit).

| Key | Action | Why this key |
|---|---|---|
| `Alt+Shift+I` (from the page) | Open the inspector in pick mode; again to close | Free in browsers; DevTools-like letter. Configurable |
| Pick mode: `↑` / `↓` / `←` / `→`, `Enter`, `Esc` | Parent / first child / previous / next sibling, select, cancel | Keyboard element picking |
| `Tab` / `Shift+Tab` | Controls in reading order; collapsed sections skipped | Standard |
| `F6` / `Shift+F6` | Cycle header → body → footer | Pane convention |
| `PageDown` / `PageUp` | Next / previous section header | Unused by inspectors |
| `Enter` / `Space` on a header | Expand / collapse | Disclosure pattern |
| `↑` / `↓` in a number | ±1; `Shift` ±10; `Alt` ±0.1 (Alt is new) | Figma, DevTools |
| `Enter` / `Esc` in a field | Commit / cancel the gesture | DevTools |
| Arrows in a toolbar, the alignment grid or a menu | Move focus and preview; `Space` / `Enter` commit | APG toolbar / grid |
| Row's reset button (×) | Reset; `Alt`-click on the label too | Webflow |
| `/` | Focus the filter | Common search key |
| `[` / `]` | Previous / next scope tab | Free in both editors |
| `Alt+Shift+↑ ↓ ← →` (outside fields) | Select parent / child / previous / next sibling | Inside fields these keys adjust values |
| `Enter` / `Shift+Enter` on the board canvas | Select first child / parent | Figma |
| `Ctrl/Cmd+Z`, `Shift+Ctrl/Cmd+Z` | Undo / redo (§ Edits and history) | Standard |
| ⋯ → **Move panel**, then arrows; `Enter` drops | Move the floating panel | Keyboard alternative to dragging |

`Esc` is consumed at the innermost level: an editing field cancels; else an open popover or menu closes (via `__devtoolOverlayStack`); else focus returns to the element chip; a second `Esc` closes the panel and returns focus to where it was before opening (board: dialog → selection → board, as today).

## Accessibility

- **Label in name.** Accessible name = visible label ("Gap", "Line"); description = CSS property, source and scope ("column-gap; set here, Desktop"). Values are not repeated in names (inputs expose their value).
- **Roles.** Section headers: buttons with `aria-expanded` / `aria-controls`. Toggle rows (display, direction, align, link): `role="toolbar"` of `button`s with `aria-pressed`, roving tabindex. Alignment: `role="grid"`, 3 `row`s of 3 `gridcell`s, each containing one `button` with `aria-pressed` and a name with its row, column and result ("top left: justify start, align start"). Areas editor: `grid` with row and column headers. Box-model values: `spinbutton`s named "Padding top" etc., read top, right, bottom, left, margin before padding.
- **Colour picker.** The saturation / brightness area is one `role="slider"` focus stop: `←` / `→` saturation, `↑` / `↓` brightness (`Shift` ×10), with `aria-valuetext` "saturation 40%, brightness 80%"; hue and alpha are separate sliders; a hex field; the swatch list is a `listbox`.
- **Announcements.** A polite live region announces commits, resets and refused values, never scrub ticks, at most one per 500 ms.
- **Tooltips** appear on hover and focus, stay while hovered, close on `Esc` (WCAG 1.4.13).
- **Visibility.** Focus ring 2px with a 1px contrasting halo (3:1 on any background); targets ≥ 24×24 px, toggles 28px; text ≥ 4.5:1 in light and dark (`ui-tokens`); markers ≥ 3:1; forced colours: markers and pressed toggles use system colours.
- **Reduced motion.** No animated expand; scrubbing never moves the pointer.
- **Host CSS.** The kit renders inside the existing shadow-root mounts with a stylesheet starting from `:host { all: initial }`.
- **Host modals.** A host `dialog.showModal()` or `[inert]` ancestor blocks the live panel (it is outside the top layer). On open and on focus loss the panel checks `document.querySelector('dialog:modal')` and `mount.closest('[inert]')`; if blocked, the agnt indicator's next message and the session log say "The page's dialog is blocking the inspector". While the dialog is open the panel can be neither used nor announced: a known limit (Risks). agnt never removes the host's `inert`.
- **Manual pass:** NVDA + Chrome and VoiceOver + Safari over the keyboard walkthrough before each default flip.

## Architecture

### `inspector-kit.js` (new shared module)

Registered in `embed.go` after `ui-tokens`; a dependency of `style-editor`, `palette` and `board`. Exposes `window.__devtool_inspector_kit`:

```js
kit.css                       // stylesheet: theme vars from ui-tokens, forced-colors rules
kit.controls                  // moved from style-editor.js (inventory below); each has update(value, meta)
kit.widgets                   // Toolbar, AlignGrid, TrackList, ShadowList, BoxModel, TokenPicker,
                              // Section, NumberField (units + arithmetic)
kit.loadExtras()              // AreasEditor and the Rules view, fetched on first use (below)
kit.mount(root, adapter, opts) -> inspector   // root: a node inside a shadow root
kit.ownsUndo()                // true while a v2 inspector is mounted on the live page
inspector.select(targets) / refresh(props?) / destroy()
```

**Bundle budget.** The kit is in every proxied page's bundle. A Go test pins `len(GetCombinedScriptForRole(RoleFull))`: phase 0 may add at most 2 KB; the kit's own size is capped at 45 KB; and after phase 4 removes the old panel code the bundle must be no larger than before phase 0 plus 15 KB. The areas editor and the Rules view load on demand from `/__devtool_inspector_extras`, served by the proxy like `/__devtool_html2canvas` today.

### Adapter contract

```js
{
  kind: 'live' | 'board',
  capabilities: { positions, fillImage, attributes, content, props, tokens: 'css'|'board',
                  states, boxSizing, structure, rulesView, matching },
  // targets
  label(target)          -> { chip, parent, firstChild, prev, next, path: [{label, target}] },
  context(target)        -> { elementType, parentDisplay, isRoot, fidelity? },
  matching(target)       -> { count, selector },                        // live
  // scopes
  scopes()               -> { edit: [{id, label, minWidth?}], state: [...]? },
  scope() / setScope({edit, state?}),
  viewport()             -> { width, preview: bool }, onViewport(cb),    // live
  // values
  read(target, prop)     -> { authored, computed, source, token? },
  declarations(target)   -> { editable: [{prop, value, important}], readOnly: [...] },  // CSS view
  computed(target)       -> [{ prop, value, isDefault, important }],
  rules(target, prop)    -> [{ selector, sheet, conditions, important, readable }],     // phase 3c
  // edits and history
  begin(targets), preview(targets, patch), commit(targets, patch) -> { ok, reason?, noEffect? },
  cancel(targets), reset(targets, prop), transaction(fn),
  undo(), redo(), canUndo(), canRedo(),
  // tokens, content, props, attributes, structure
  tokens(group)          -> [{ name, label, value, ref }], tokenUsage(name),
  setToken(name, value), createToken(name, value), resetToken(name),
  content(target), setContent(target, patch),                            // board
  props(target), sendProps(target),                                      // live (React)
  attrs(target), setAttr(target, name, value), a11y(target) -> { name, findings },
  structure(target, action),                                             // board
  // overlays and footer
  overlay(target, 'columns' | 'box', on),
  footer()               -> { count, elements, actions: [{label, run}] },
  review()               -> [{ target, entries: [...] }], removeEntry(id),  // live
  onChange(cb)
}
```

### Public APIs kept

`window.__devtool_style_editor` keeps every name it exports today (`open`, `close`, `toggle`, `getState`, `getChanges`, `attachChanges`, `attachStyleEdits`, `isOpen`, `startSelection`, `showPanel`, `hidePanel`, the control constructors, `renderBoxModel`, `detectReactComponent`, …). Under v2 they are implemented over the adapter; the control constructors become aliases of `kit.controls`; `getChanges()` and `attachChanges()` return today's v1 shape (flattened, the last value per property) for existing callers. `__devtool_board` keeps its API.

### Attachment v2 (`style-edit`)

```js
{
  type: 'style-edit', version: 2,
  elements: [{
    selector, label, matchingSelector?,                // set when "Also the other N" was on
    changes: [{ prop, value, important, scope: { minWidth? },
                before: { inline, important, computed } }],
    screenshots: { before, after }                     // before: at the element's first change;
  }],                                                  // after: at send; null if detached
  notes: ['2 changes were overwritten by the page and re-applied']
}
```

The overlay and the message formatter in `indicator.js` read `version` and keep handling v1 (`selector`, `changes`, `screenshots`) as today.

### Refactors required before the adapters

| # | Today | Change | Phase |
|---|---|---|---|
| 1 | `applyInlineStyleEdit(property, value)` / `resetInlineStyleEdit(property)` act on the global `state.selectedElement` | Take `(element, property, value, meta)` | 0b |
| 2 | `state.changes`: one `{original (computed), current}` per property; cleared on reselect | Per-element change sets of entries `{prop, value, important, scope, before}`; `sessionStorage` copy | 2b |
| 3 | Board `setStyle` mutates, then sanitises (dropping the refused value *and* the old one), then always `commit()`s | `validateStyle(node, patch)` → `{ok, clean, dropped}`; `applyStyle(node, patch)`; `commit()` only on success | 1b |
| 4 | Board `effectiveStyle` loses origin | Add `resolveStyle(node, bp)` | 1b |
| 5 | `clampPosition` / `defaultPosition` hard-code 360×400 | Measure the panel; dock mode | 2c |
| 6 | Scrubber `parseNumeric` takes px / rem / em / % / vw / vh; non-numbers parse as 0 | Unitless numbers and `fr`; non-numbers turn scrubbing off. A behaviour change, with tests | 1a |
| 7 | `refreshRowForProperty` empties and rebuilds the row | Controls' `update()`; draft protection | 1a |
| 8 | `devtool:design-state`: `edit {property, value}` / `select` / `deselect` | `edit` gains `before` and `gesture`; add `batch` and `reset`; palette.js applies them and yields Ctrl+Z when `kit.ownsUndo()` | 2b |
| 9 | `indicator.js` formats `style-edit` v1 | Also v2 (§ Attachment v2) | 2b |

### Phase 0 extraction inventory

| Moves to `kit.controls` | Stays in `style-editor.js` |
|---|---|
| `attachScrubber`, `NumericSlider`, `ColorPicker`, `MultiValueInput`, `DropdownControl`, `TextInput`, `detectControlType`, `renderControl`, `parseColor` / `formatColor` / `hslToRgb` / `rgbToHsl` / `rgbaToHex6` / `detectColorFormat`, `convertUnit`, `getRangeForProperty`, `parseShorthand` / `collapseShorthand`, `NUMERIC_VALUE_RE` | `applyingRemoteDesignState` and the design-state listener, `defaultStyleCache` / `getDefaultStyles`, CSS-variable discovery, React detection, selection, screenshots, attachments, panel chrome |

Controls receive what they read from closure today (the `TOKENS` theme, the change callback) as arguments; `renderControl` takes `onCommit` and an optional `onPreview`.

### Bridge: live element → board (phase 5)

**Send to board** (⋯) copies the selected subtree into a new hi-fi board: containers become frames with their computed display, grid, flex, gap and padding; text and images become nodes; colours equal to a page CSS variable become tokens. Bounded to 300 nodes, passed through `normalize`.

## Risks

| Risk | Mitigation |
|---|---|
| A framework re-render drops agnt's inline edits | `MutationObserver` with write-token and value filtering; "overwritten by the page" + Re-apply |
| Reload or HMR wipes inline edits | `sessionStorage` change sets; Re-apply / Discard after reload |
| Go source guards in `style_editor_test.go` assert on style-editor's text | Phase 0 moves each guard to the kit plus style-editor's call into it, one at a time, before code moves |
| Two undo handlers | `kit.ownsUndo()`; a test presses Ctrl+Z once with palette and kit loaded and asserts one revert |
| Bundle growth | Pinned sizes and caps (§ Bundle budget); extras lazy-loaded |
| Rules view slow or misleading | Lists matches without claiming a winner; cache invalidated on preview-width change; capped at 5,000 rules with "list truncated" |
| Cross-origin stylesheets | Listed as "not readable"; never guessed |
| Host modal or `inert` | Indicator message and session log; panel unusable meanwhile (known limit) |
| A default flip regresses a workflow | Parity checklist per surface (§ Rollout), each item a test |

## Rollout

Flag: `localStorage.__devtool_inspector_v2 = '1'` (also `__devtool.inspector.useV2(true)`). The old panels stay the default, with their tests, until their surface's parity checklist passes:

- **Board parity (end of 1c):** every current control (layout chips, grid fields and presets, align / justify / wrap, gap, padding, border toggle, grid placement, size, all 10 Style fields with token chips, breakpoint overrides and "clear overrides", Content fields, Arrange) has a v2 equivalent with a test.
- **Live parity (end of 2c):** box model, every computed category editable, CSS variables (edit, reset, usage), React props and "send props", `!important` flags, per-row reset, Attach with before / after screenshots, pin, drag, saved position, palette sync.

## Build phases

| Phase | Work | Exit (each a test) |
|---|---|---|
| 0a | Pure functions (colour, units, shorthand) to the kit | Existing tests green; kit unit tests; bundle +≤ 2 KB |
| 0b | DOM controls (inventory); refactor 1; move the scrubber guards | All style-editor tests green on the old panel |
| 1a | Kit shell: Section, Toolbar, AlignGrid, TrackList, BoxModel, NumberField, TokenPicker, CSS view; refactors 6, 7 | Widget vitest: keys, written values (row, column, reverse), `update()` keeps focus and draft |
| 1b | `BoardAdapter`; refactors 3, 4; Content, Layout (incl. grid / flex children), Spacing, Size, Structure, breakpoint scopes, behind the flag | Contract suite (board); board tests on both paths |
| 1c | Board: Position, Typography, Fill, Border, Effects (shadow list), Tokens, Computed, filter, density defaults | Board parity checklist; board v2 becomes the default |
| 2a | Real-browser board pass | Playwright board check, keyboard walkthrough, screen-reader notes |
| 2b | `LivePageAdapter`; refactors 2, 8, 9; all sections on the live panel behind the flag; live scopes; matching elements; Review; no-effect detection | Contract suite (both adapters); style-editor tests on both paths; single-undo test |
| 2c | Dock mode (refactor 5); keyboard pick mode; manual screen-reader pass | Live parity checklist; live v2 becomes the default |
| 3a | Attributes, contrast badge | Contract + a11y tests |
| 3b | Areas editor (extras), board states | Areas validation; states compile tests |
| 3c | Rules view (extras) | Fixture corpus: shorthands, `@media` / `@layer`, `:is()` / `:where()`, `!important`, a cross-origin sheet, nested shadow roots |
| 4 | Palette on `kit.controls`; old panel code removed | `TestUndoStackWiring` rewritten; bundle cap |
| 5 | Send to board | Round trip: live element → board → `toHTML` keeps layout |

## Tests

- **Kit (vitest, jsdom):** control keys (±1 / ±10 / ±0.1, `Enter`, `Esc`), arithmetic and units, scrubbing off for non-numbers, colour round trips, shorthand collapse; AlignGrid for row, column, reverse; TrackList exact text and unsplittable tracks; AreasEditor quoting, `.` cells, non-rectangle error; `update()` with a dirty focused field.
- **Adapter contract suite**, the same cases against both adapters, in jsdom: commit in scope; refused value keeps the old one; preview leaves no history; one gesture is one undo step (board: one snapshot); undo after the selection moved; reset (live: restores an original `width: var(--w) !important`); token commit; external change refreshes without losing focus; live scope re-application when the preview width changes. jsdom lacks `CSS.supports` and layout, so the live adapter validates through `CSS.supports` when present and else by assigning to a scratch element's `style` and reading it back (jsdom's `cssstyle` drops invalid values); cases needing layout are not in this suite.
- **Real browser** (the Playwright board check and `chromee2e`): no-effect detection against a stylesheet `!important` rule; contrast badge against measured backgrounds; focus-ring visibility on light and dark pages; `emulateMedia({forcedColors: 'active'})`; 200% zoom; keyboard-only walkthrough including pick mode; reload with pending changes; screenshots of both surfaces at 1440×900.
- **Accessibility, jsdom:** axe-core (bundled) for roles and names; each control's name equals its visible label; its description holds property, source and scope.
- **Go source guards:** module registration and dependencies; `devtool:design-state` kinds emitted and consumed; `style-edit` v1 and v2 both formatted; bundle-size pins.

## Out of scope

forced pseudo-states on the live page (possible later through the CDP when agnt drives the browser); animation timelines; multi-select on the board (the live page's "matching elements" covers the common case there).
