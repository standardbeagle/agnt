---
sidebar_position: 5
title: On-page design
description: Change type, colour, spacing, layout and size on your running app, for hover, focus and screen widths too, and send each change to your AI coding assistant with rule details when available.
---

import LiveDemo from '@site/src/components/LiveDemo';

# On-page design

**Design on the real page.** agnt puts design tools on your
running app: pick any element, change its type, colour, spacing, layout or
size, and see it live. When it looks right, send it. Your AI coding assistant
gets the element and the old and new values. Inspect includes the stylesheet
rule when it can read and identify it, and the original file and line when
it can verify the mapping. Your assistant writes the changes into your source.

<LiveDemo demo="point-and-tell" title="Try it on a sample page">

Change something on a launch page and see the message your AI would get.

</LiveDemo>

Inspect previews quick style changes on the live page. For grid design, effects, motion, content or rearranging, work on a copy in [Redesign](#redesign-a-component). Your source changes only when you or your AI edit it.

## Start: Inspect

Press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>I</kbd> on the page (<kbd>⌥</kbd><kbd>⇧</kbd><kbd>I</kbd>
on a Mac), or open agnt's panel (the button at the bottom left of the page)
and choose **Inspect** in its bar (it is under **Tools** too). The editor
loads the first time you open Inspect. Pages where you never open Inspect
skip that download. Click an element to see the three tools below. The
same shortcut closes Inspect.

| Tool | Where | What it does |
|---|---|---|
| Style editor | A panel beside the page; it opens on the side away from the element | The element's real styles, grouped as **Layout**, **Spacing**, **Typography**, **Background**, **Border** and **Effects**, each editable. Open **Box model** to see the diagram when space is tight. The page's design tokens (CSS variables) and their values. |
| Quick palette | Under **Scope** by default. On a short panel, open **Quick ▸**. Choose **↗** to float beside the selection or **↙** to dock. If space is tight, the controls stay in the panel. | Edit common values such as padding or text size. **Mixed** means the selected values differ. **More** reveals display, opacity and **Delete**, plus alignment and gap for flex and grid, and direction for flex. |
| Resize handles | Around the element | Drag a corner or an edge. Small elements and list items show just the corners. The size shows as you drag, snapped to the page's size tokens, a 4 px grid and the edges of nearby elements. |

**Re-select** (the pointer in a box in the title bar) picks another element.
While you pick, the editor and the palette fade and let the pointer through, so
an element under them can be picked.

**Delete** asks for confirmation. Once you confirm, Inspect hides the
element as a preview and queues “remove this element” with its selector,
an excerpt and its source.

## Choose a task

- [Edit one element](on-page-design/element.md) to change a property or resize a box.
- [Edit a rule](on-page-design/rule.md) to change every match of a rule or selector.
- [Edit at a width](on-page-design/width.md) to combine breakpoints or containers with states and pseudo-elements.
- [Move an element](on-page-design/move.md) to reorder items, change parents or adjust an offset.
- [Send a component to Figma](on-page-design/figma.md) to give a designer editable layers.

**Scope** shows what you’re editing and where the change applies. An active
`@supports` block also qualifies when you combine a query with a state.
Rules with a selector list such as `.card:hover, .featured` are read-only
because changing the rule would affect both branches. Choose **Selected
elements** to edit the selection.

During a handle drag the panel becomes a narrow strip with live values and **Undo**.
Release to return to the panel or press **Escape** to cancel. If the strip
cannot fit beside the element, Inspect cancels the drag. Move the panel
or scroll the page to make space.

- **Design ▾ › Add a component here** in the footer closes Inspect,
  attaches pending edits and opens a chooser. Draw a component before or after the selected element,
  or inside it at the end of its content. Unavailable positions are disabled.
- **Undo an edit** with Ctrl+Z (Cmd+Z on Mac). Before **Attach**, this
  removes the edit from the page and the queue. After **Attach**, it restores
  the page and queues a revert request. The original attachment stays intact.
  **CHANGED** names the action the AI will receive, such as removing an added declaration.
  To dismiss just the request, click **Undo** beside it in **CHANGED**.
  To restore the edit and cancel the revert, press Ctrl+Shift+Z (Cmd+Shift+Z
  on Mac). In a text field, these shortcuts apply to your typing.

Inspect names the winning rule when another declaration overrides an edit, for example `#c6 (rule #c6 in /styles.css wins)`. Revert instructions include the chosen scope. A combined rule also names its enclosing media or container query.

## Redesign a component

Redesign edits a static copy of one component on a board. Your page stays as it is until your AI makes the change.

### Open a copy

- **A whole component:** select a card or section in Inspect and choose **Design ▾ › Redesign this element**. The copy takes the component's place on the page, and the content below moves as the copy grows or shrinks.
- **One visual property:** choose **Open in Redesign** beside a grid, clip, mask, blend, filter, transform or motion value. The board opens at that tool.
- **A new component:** choose **Add a component here** in the same menu.

Choose one element first. For grid placement, select a direct grid child: the copy includes its grid and siblings. To edit a parent too, start with the parent and pick the child in **Layers**. For plain CSS values you can stay in Inspect and type them, which keeps your selection and scope.

Changes you have not sent yet are attached to the message and appear in the copy. If the copy cannot be made, Inspect keeps them and says why.

### What the copy contains

The copy holds text, formatting, supported images and styles at one window width, at rest. Boxes that size themselves on the page still do on the board, so a card grows with larger text. Images, placeholders and boxes with missing content keep their captured size. A browser that cannot report automatic sizes saves fixed pixels, and the capture notes say so.

Form state, shadow content, iframe documents and video are left out. A canvas appears as a still picture of its pixels at capture. If the pixels cannot be read, a transparent box marked **Canvas** keeps the space. The message asks the AI to keep the live canvas and not to replace it with an image. Inline SVGs, iframes, videos and custom elements keep their space as locked placeholders, and the message asks the AI to keep the originals. Scripts do not run. **Capture notes** lists what was skipped.

Inspect needs a unique ID, item key, link or image source to recognize the original. Text that keeps changing on the page, such as a live reading, is fine: the board keeps the text it copied, and only your own edits are sent. If the page redraws the component and the match is no longer certain, the board leaves the page visible and explains why. Choose another place or continue in full screen. Without Web Crypto, Inspect keeps the original's identity in page memory only, so capture the component again after a reload.

### States and widths

Opened from a state such as `:hover`, the board shows the at-rest copy. Your CSS changes are sent as changes to that state only, and the at-rest rules are named as rules to leave alone. If the page already has a rule for that state, the message names it. To keep the at-rest value in that state, for example white text where the page turns it blue, press **Enter** in the field or choose **Use … there** beside it. The check and the message list it as the same as at rest. If you change another node, the message names the element where you chose the state: hovering a card can change a child through `.card:hover .child`. Text, images, attributes and structure apply everywhere.

Opened from a minimum-width query, the board selects the matching breakpoint when it has one. Breakpoints follow the component's own width, not the window's.

### Edit on the board

Use the [board tools](../api/frontend/boards.md) to reorder blocks, edit text and try a different layout. **Layers** appears when the copy has more than one node. A text with a bold word is still one row.

Select one item and expand a group in **Properties** to edit colour, typography, spacing, borders, size, flex or grid. Edits start in the base style unless the Inspect scope matches a minimum-width override. Without overrides, **Full screen** starts at the captured component width on Base. Mobile, Tablet and Desktop still select their saved widths. Select a breakpoint explicitly to edit an override. Breakpoints use the component container’s width. Clear a field to remove its declaration at that width. Undo and redo work on the board.

The pickers from Inspect work here too. They change the board, never the page:

- **Colour**, **background** and **border colour** have a swatch, with an **Alpha** slider for transparent colours. **Mix** opens the colour mixer with a contrast readout.
- **Sizes and spacing** have a slider, a number field and a unit menu. You can also type CSS such as `calc(1rem + 2px)`.
- **Font** (**Aa**) lists the page’s font tokens, the fonts the page declares and the installed fonts it names. A note appears if the board may show a fallback.
- **Box shadow** and **text shadow** open the layer editor. A layer you turn off is remembered until you close the board.
- **Tokens** appear in a menu beside colours, sizes, spacing and radii when the page defines a match. The board keeps the token, such as `var(--brand)`, and your AI is told to use the token and not its value. Tokens are read at capture. If a stylesheet cannot be read, the capture notes say that the list may be incomplete.

Open **Properties › Design tools**. The board shows the families used by the selected item. Choose **More tools** to add a new effect or animation. Choose **‹ Tools** or press **Esc** to return to the tool button. Expand **CSS** below a visual editor to edit its declaration directly. **All properties** keeps Arrange, style groups and other tools available while you edit. **Open in Redesign** takes you straight to the requested editor, even if the item has no settings for it yet.

- **Grid** appears for a grid or its direct children. Select the grid for **Columns**, **Rows** or **Areas**. Add a track or an auto-fill repeat. Select a child for **Placement**. Column numbers run along the bottom and row numbers (**R1**, **R2**) down the right. The corner and drag handles stay clear. Each label also carries the negative equivalent in its title and accessible name. With auto-fill or auto-fit you can still edit tracks. Placement cannot verify the lines, so the handles and line pickers are unavailable. Expand **CSS** to type the placement directly, or edit `grid-column`, `grid-row` or `grid-area` under **All properties › Grid** or in Inspect.
- **Motion** includes **Transition**, **Animation** and **Keyframes**. Name the animation, edit stops at offsets such as 0%, 50% and 100%, then choose **Apply keyframes**. Each item has one definition across widths. If Inspect cannot identify one readable animation, the board explains what it skipped.
- **Shape** includes **Clip** for dragging shape points and **Mask** for gradients or uploaded images. Edit stops, size and position directly. **More mask options** opens automatically when repeat, mode or composite differs from its default. Under a transform or CSS zoom the canvas handles are hidden and the fields still work.
- **Effects** includes **Filter**, **Backdrop filter** and **Blend**. Filter sliders show the amount, angle or radius. In **Blend**, choose layer blending, background blending or isolation.
- **Transform** groups **Transform**, **Origin** and **3D**. In **Transform**, choose **Function list** or individual translate, rotate and scale values. **3D** offers transform style, perspective, perspective origin and backface visibility.

**Background** is always available. Like **Mask**, it accepts gradients and uploaded board images. External image URLs are refused. **Add 800px** in Transform and **Isolate parent** in Blend appear only when the parent is in the snapshot. Use **Layers** to select nested items and **Arrange** to move them.

Each applied change is one board undo step. The original component stays untouched.

Double-click text in the copy or select it and press **Enter**. Select words and use the inline toolbar for bold, italic or a link. Links accept HTTP, HTTPS and relative paths. Use the list buttons, cycle heading levels or insert a line break. Pasting keeps basic formatting and strips scripts and inline styles.

| Action | Shortcut |
| --- | --- |
| Bold, italic, link | Ctrl+B, Ctrl+I, Ctrl+K |
| Numbered or bulleted list | Ctrl+Shift+7 or 8 |
| Heading 1–6 or paragraph | Ctrl+Alt+1–6 or 0 |
| Line break | Shift+Enter |
| Finish or cancel | Ctrl+Enter or Esc |

On Mac use Command for Ctrl and Option for Alt. **Done** or clicking away also finishes the edit. Undo restores the whole session in one step. If a block contains images or other sections, choose the text itself.

Select an image to edit **Alt text**. **Colour** starts closed for images. Choose **Replace image** in Properties, or drop one local image onto it. PNG, JPEG, GIF and WebP files up to 4 MB keep the original alt text. **Save**, **Share** and **Send to AI** wait for uploads and stop if one fails.

### Review and send

Choose **Send to AI** when the design is ready. A review opens first, on the board:

- **Before and After** show the captured component and your version side by side, at the same scale. If you edited several widths, a menu switches between them.
- **The list** names each changed element and what changed. Point at a line, or move to it with Tab, to outline that element in both pictures. Click a shortened value, or press Enter or Space on it, to read all of it. If you came from a state or a screen width, the top lines say which changes apply only there.
- **Notes** say what could not be captured or drawn faithfully, such as a placeholder, a missing token or a Before picture drawn at a different size from the page.
- **Also sends from the panel** lists attachments already waiting in the agnt panel. They go with the message.

Add a note if you want one. Press **Enter** or **Send to AI** to save and send, or **Esc** or **Back** to keep editing. A draft you typed in the panel stays there. If the board, its file or the attachments change while the review is open, it shows the update and asks you to send again.

Your AI receives the saved HTML, a board JSON file with the original snapshot, and a message that lists:

- the component, the page and the number of changed nodes by kind
- each edit with its old value, new value and width. A base value comes first, then its overrides from the narrowest width up
- the file and line of the winning rule where Inspect could verify it. **Unmapped** means it could not. **Computed at capture** gives the value the browser showed when no declaration was found on the element itself
- text with its inline formatting, moves, links, image descriptions and attributes. Uploaded images appear as paths under `.agnt/designs/assets/`
- what the snapshot could not include

It asks your AI to use the HTML as a visual reference and update the existing components, keeping behaviour, translation keys, Link components and design tokens.

If you came from a state such as `:hover`, the message keeps CSS changes to that state and asks the AI to leave the at-rest rules alone. Text, images, attributes and structure apply everywhere. The JSON contains page content, so review it before sharing.

### Publish or close

**Publishing a board** includes uploaded and embedded images. Replace any image loaded from the preview with an upload before publishing. Otherwise viewers see “Image unavailable”. The publish result tells you how many images and absolute web links were removed. Board files and their folders must be real files and directories. A symlink stops the operation and the error identifies it.

Choose **Full screen** or close the board to reveal the original. **Save** keeps the design in your project.

## Property controls

For the quick palette, fields and tokens, see [Edit one element](on-page-design/element.md).

### Panel and editor sheets

Open **Scope**. Under **What to edit**, choose the selected elements, type a
selector or pick a rule. Under **Where to apply edits**, choose **Base**
to reset the scope or combine states. For example,
choose **Hover** and **Keyboard focus** to preview `:hover:focus-visible`.
Choose a state again to remove it. You can add one width or container
condition and finish with `::before` or `::after`. Inspect looks for a rule
with that exact combination. If the states cannot apply together, Inspect
explains why and keeps the previous scope. A two-sided pixel range reads **Only from 768px to 1023px**, for example.

In `::before` or `::after` scope, the box diagram names and measures that
pseudo-element. Inspect tells you if it has no box.

1. **Resize the panel.** Drag the edge facing the page. Inspect remembers
   the width from 320 to 560px. Below 400px, token and reset controls move
   to a second line. Hover over a shortened name for the full CSS property.
2. **Open a design tool.** Choose **Open in Redesign** beside its value. The board has its own history and **Send to AI**.
3. **Set a value.** Choose a unit from **px ▾**. Press Up or Down to step
   by one, or hold Shift to step by ten. A keyword such as `auto` stays
   until you enter a number, which enables the slider.
4. **Navigate a sheet.** A faded edge means more content in that direction.
   Choose
   **← Back** to leave a full-panel unit menu.
5. **Return to the panel.** Choose **×** in the sheet header. If the panel
   grew to fit the sheet, it returns to its previous position and size
   unless you moved it.

### Fonts and effects

- **Fonts**: the family summary on `font-family` lists the page's
  `--font-*` tokens, its own fonts, and installed and generic families, each
  drawn in its own face only when it is already loaded or installed, so
  opening the list fetches nothing. The editor scrolls the row into view
  and opens the picker inside the panel. Use the single close button in its header to return. Under search, **renders as**
  names the family the browser uses. If your first choice is unavailable,
  the same caption explains the fallback. Browse the samples and select a
  weight to preview it. **More** reveals the remaining weights.
  A font the page declares but has not
  loaded asks first and says where it is declared. A weight a web font does
  not declare is unavailable, because the browser would fake it.
- **Shadows**: the summary on `box-shadow` and `text-shadow` edits each
  layer's offset, blur, spread, colour and inset, adds, removes, reorders and
  turns layers off. A turned-off layer is sent with a note to remove it.
- **Gradients** show a swatch and a summary like `linear 135° · 3 stops`.
  Open it to edit linear, radial and conic gradients. Click the bar to add
  a stop, drag a stop off to remove it, or open a stop card to edit it.
  Turn the dial or type the angle. The editor also offers colour hints,
  a crosshair for the radial centre, repeating and the colour space. Images stay as they are. A
  value written with the `background` shorthand is changed as
  `background-image` only.

### Resizing a selection

- **Several elements**: Shift+click while picking adds or removes elements,
  and **Select matching** (or Ctrl+A in the panel) selects by tag and
  classes, with live counts. The selection count stays visible beside
  the element name even when the name is long. Each edit applies to all
  selected elements in one undo step. Values that differ show `Mixed`.
  When resizing a selection, Inspect keeps each element’s unit. It uses
  that element’s font size for `em`, the root font size for `rem` and the
  containing block for `%`. A notice lists any element it left unchanged
  and explains why. Examples include `auto`, `calc()`, a percentage with
  no clear reference size or a font size that changed during the drag.
  Undo restores all the resized elements in one step.

### Grid design in Redesign

Choose **Open in Redesign** on a template row. **Columns** and **Rows** let you drag track boundaries, adjust gaps and edit line names. **Auto repeat** adds a repeated minmax track. Auto-fill keeps empty tracks and auto-fit collapses them. Use the fields to change their bounds.

Choose **Areas** to paint a rectangular region. A dot clears a cell. Under **Children**, choose each child’s area and click **Assign children**. To place a single item, select it in **Layers** and choose **Placement**. If Placement cannot verify the grid lines, type the declaration under **All properties › Grid**.

### Colour and contrast

Choose **Mix** next to a colour. Switch among **Hex/RGB**, **HSL** and
**OKLCH** to adjust the channels and opacity. Edits keep the original
notation when Inspect can read it. If the browser only exposes RGB, that
is the notation available to Inspect. **Clamp to sRGB** clips a colour
outside the sRGB gamut. Check the result in the swatch.

For text and background colours, the ratio and AA and AAA checks use the
current font size and weight. Large text starts at 24 px, or about 18.67 px
in bold. **unknown background** means Inspect cannot verify the contrast,
for example over a gradient, an image or a transparent layer.

### Copy and paste styles

Choose **Selected elements** in Scope. Copy and Paste styles are unavailable
for rule and selector targets and for `::before` and `::after`.

Select one element and choose **⋯ › Copy styles**. Changes in the current scope start
checked. The checklist shows a shorthand or its full set of longhands. Choose any other properties you want and select **Copy selected**.
Ctrl+Alt+C (Cmd+Alt+C on Mac) copies the changed properties directly or
opens the checklist when there are none.

Select the destination elements, choose the scope and click **⋯ › Paste styles**
or press Ctrl+Alt+V (Cmd+Alt+V on Mac). Choose `:hover` first to paste
into that state. Inspect queues the properties for the destinations and
one Undo restores the whole paste. If any property cannot be verified,
Inspect lists the problems and leaves every destination unchanged. For
example, grid tracks require a grid container. Inspect keeps shorthands
as written and copies custom properties as text. Other values must compute
the same way on both elements. Inspect pauses transitions while checking
the destination. If a transition is running on the property, wait for it to
finish and paste again. A relative length can fail this check when
the elements use different font sizes. Copy again without those
properties or choose a compatible selection.

### Text, images and effects

Double-click text on the [redesign board](#redesign-a-component) for rich text. Select an image to replace it. Use **Arrange** to [move a layer](on-page-design/move.md).

For a clip, open **clip-path** in Redesign. Drag shape points on the copy. **Mask** accepts gradients and uploaded images. Use **Effects › Blend** to blend an item with its backdrop. To isolate a parent, include it in the snapshot.

Choose **Transform** for rotation and translation or **3D** for perspective. **Filter** changes the item and **Backdrop filter** changes what shows through it. Use **Transition** and **Animation** for durations and easing. The **animation-name** row opens **Keyframes**. Edits affect only the board copy.

## Send to your AI

- **CHANGED** counts edits for the current selection and scope. One property on two elements counts as two edits. Add the **more** count for other elements and scopes to get the total on **Attach Changes**. Review marks a base edit **hidden** when breakpoint rules win at every width.
- **Attach Changes** opens a review grouped by element and scope. Check
  which changes are excluded, unmapped or missing a preview. Focus starts on the heading. **Attach** is the primary action. Hover over a grey **unmapped** badge for its reason. A reason shared by every row appears once above the list. Click a row
  or focus it with Tab to read the full value and status details. **Cancel**
  keeps your edits. **Attach** adds the included changes to the message
  panel, where you can add instructions before sending to your AI. Changes you have
  not attached are attached for you when you pick another element, close the
  editor, or leave or reload the page. The button shows progress such as **Mapping 3 of 5…**.
  **Send** waits for attachments in progress. After 15 seconds, the AI
  receives every edit, with `unmapped: mapping did not finish within 15s`
  on each unfinished lookup. Messages over 64 KB split automatically
  into numbered parts. Each element block stays together. If one block
  is too large, shorten it or edit fewer elements together.
  If the element left the page first (a client-side navigation
  re-rendered it), its changes are still attached, marked as such, and a
  warning says so. Without agnt's shell around the page, the browser asks
  before a reload discards changes. Then add a line in the panel and
  **Send**.
- **Resizes and offsets wait in the same queue.** Letting go of a handle adds
  the new size (or offset) to the element's changes, next to the typed ones,
  for the state or width you are editing. Inspect groups changes by element
  and combines identical style edits across elements. Each resize is marked `resized with the handles`.
  The **box** line tells your AI how to read the size. A `border-box` width
  includes padding and borders. A `content-box` width excludes both.

What your assistant receives for each element:

```text
style-edit: html > body > main > section > h1
  element: <h1 class="hero-title"> "Across town in under an hour, by bike."
  font-weight: 800 → 600 (base style)
    rule: .hero-title in /styles.css sets font-weight: 800
    source: .hero-title in src/hero.scss:12:3, from the stylesheet's source map
  color: #8a8f98 → #1b2a4a (base style)
    now: rgb(138, 143, 152) (computed)
    token: the new value equals var(--ink). Prefer the token if that link is intended.
    rule: .hero-title in /styles.css sets color: #8a8f98
    source: .hero-title in src/hero.scss:12:3, from the stylesheet's source map
```

- **base style** means the change applies without a state or width condition.
  The **source** line suggests where to edit.
- The old value comes from the declaration you changed when Inspect can
  identify it. **now** shows what the browser rendered before the first
  preview of that property on that element, when that differs.
  For example, a base size of `16px` may render as `18px` at a wide
  breakpoint. **hidden** warns when breakpoint rules
  override the base value across every width range, and lists each range. A
  hidden base edit stays hidden while those rules win, so edit them to change
  what people see. Ranges you edited stay in the list, because the base value
  is still hidden there. The breakpoint edit then says it comes in addition to
  the base change.
- **revert** asks the AI to remove a declaration it added or restore its
  previous value. When removing a declaration, the arrow names the removal,
  since the resulting value depends on the cascade. For a utility class, it asks the AI to undo the class change.
- **not applied on** names the elements where another declaration wins.
  **unverified on** means Inspect could not confirm which declaration wins.
  The warning counts known overrides and unverified elements separately. Use the **Edit … per element** button to edit those elements individually.
  For a live rule, Inspect briefly changes its value to check whether the
  browser follows it, even when another rule sets the same value.
  For each fully checked property the message gives the rule’s total reach,
  how many elements Inspect checked, where it applied or lost, and how
  many remain unchecked. Unreadable stylesheets get a separate warning.
- With multiple inline stylesheets, Inspect numbers the page's `<style>`
  blocks in order. It also numbers repeated selectors within a block.
- **selected (N)** counts the elements listed for a rule edit. **checked** can exceed **selected** because the check includes elements where the rule lost or could not be verified. For verified edits, **reach** gives the full match count for the property. Other rule edits show the total in the rule heading. For a new rule, **matches (N)** lists up to 20 examples and the heading gives the full count.
- **element** is what to search the source for: the tag, id, classes and text.
- **rule** is the declaration the edit replaces: its selector, its stylesheet,
  any `@media` or `@container` around it, and the value as written (for
  example `var(--space-4)` or `clamp(...)`), so the change lands in the right
  rule. The line says when the page’s scripts cannot read the stylesheet.
- **token** names the design token whose value the new one equals, so your
  assistant can write `var(--ink)` instead of a raw colour. A resize that
  snapped to a size token says so too.
- When the rule also styles other elements, a **shared** line says how many,
  since the page preview changed only this one. That holds for resizes too.
- A rule written with CSS nesting is named as written, with the rule it sits
  in: `&.wide (nested inside .card)`.
- When the value was written through a shorthand (`background: var(--x)`),
  the rule line names the shorthand. A hover or focus edit names the page's
  `:hover` rule, or says there is none yet. A property no rule sets says so.
- When template evidence is available, Inspect adds it to the attachment. A hint under the box model explains how to enable template mapping for your project.
- With a React dev build, the component and its source file are included.
- A state, width or container edit carries its scope. For example,
  `@container card (min-width: 400px)` tells your AI which query to edit
  while leaving the base style alone.

### Where the change goes in your source

Inspect shows a source hint below each changed property. If you change
padding from 16px to 24px, for example, your AI might see a suggestion to
swap `p-4` for `p-6` in the markup. Inspect checks both classes. Each rule must be
inside `@layer utilities` in a sheet with a Tailwind banner or `--tw-*` declaration,
map to a Tailwind directive or import, or come
from a sheet that looks entirely like Tailwind output. That last check
requires a Tailwind banner or `--tw-*` variable and only base rules or
single-class rules for one property. A component with several properties
in the same sheet rules out that fallback.

A base declaration can stay in place when a verified variant such as
`hover:p-6` or `md:p-6` reproduces the scoped edit.
Tailwind only ships classes your source uses. Inspect cannot suggest a class
until it appears in the page’s generated CSS. The new class must match the
value, state, media queries and container queries, including container names
and nested conditions.
Inspect checks other readable selectors before suggesting a swap. If
`.p-4.featured` or `:has(.p-4)` also uses `p-4`, the hint names the
conflicting selector and explains why removing the class would affect it.
Inspect also checks the new class before a swap or addition. For example,
adding `p-6` could activate `.featured.p-6` or `[class~="p-6"] .badge`.
Inspect checks selectors against the full class attribute before and after
the edit. A selector that keeps matching the same elements is safe.
Adding `m-6` can also turn off `[class="card"] + .badge`.
When a sheet has a `--tw-*` declaration, Inspect disables rule edits for
rules in its utilities layer or for utilities in a sheet of only base and utility rules. Change the element and follow the class
hint instead.

Inspect resolves Tailwind v4 values such as `calc(var(--spacing) * 6)` and
`var(--color-blue-500)` on a temporary hidden element in its shadow root.
Inspect copies the variables and font settings it needs from the selected
element, so a theme set on a parent still applies. The check leaves the
page’s child lists alone. If the browser keeps a percentage, Inspect compares
it with other percentages.
Before suggesting a swap or addition, Inspect compares every computed style
on the element, its parent, up to 50 siblings on either side and the
descendants of the element and those siblings. Above 1,000 nodes total,
Inspect reports the count and skips the class suggestion.
Inspect checks 16 nodes at a time and restores the page between frames.
The check includes each node’s `::before` and `::after`. Inspect pauses
running page animations for the comparison and restores their playback
state and time. It skips the suggestion if that fails, a selector could
reach beyond the sampled siblings, or a required
media or container query is inactive. It temporarily disables transitions
only on nodes whose transition list covers a property the classes can change.
Inspect removes the previews and checks each forced state in turn with
all proposed class changes applied together, even when edits span scopes
such as inline styles and a media query. It restores the exact class
and style attributes and scoped previews before paint. Page MutationObservers
see the class changes. If the combination changes the result, the hint
names the affected node and property.
If another class wins, the hint names the first differing property and the
winning selector when readable. For example, replacing `p-4` with `p-6`
can leave `p-2` winning with 8px of padding.

When several tokens match, Inspect checks the original declaration,
nearby inline styles, the stylesheet and the token’s name. If several
still fit, your AI sees each definition and any local usage evidence
and keeps the edited value. For a per-element edit, the shared-rule warning
counts the other elements outside the group and tells the AI to leave them
unchanged. When you choose to edit the rule, Inspect says so explicitly.

The AI sees class names as written in markup, such as `hover:p-6`. A
variant class already covers its state or breakpoint. The CSS explanation
uses the escaped selector, such as `.hover\:p-6`.
The rule line includes enclosing
`@layer` and `@supports` blocks as well as media and container queries.

Inspect reads inline `application/json` maps with optional parameters such
as a charset, including base64 maps. It reports unsupported media types.
Source-map hints appear as plain text. If a map is missing, Inspect gives one setup hint for your build tool.
If your build emits CSS source maps, Inspect can point to the original
selector, file, line and column, even when CSS Modules changed the class name.
Inspect reads the full selector or selector list even if the mapped column
lands in the middle. Inspect counts matches inside the same sequence of
`@media`, `@container`, `@supports` and `@layer` blocks, allowing different
spacing around combinators and commas. It reports the count if there isn't exactly one match.
For nested SCSS and Less rules, Inspect shows the mapped file and line.
When the map includes source text, it quotes the original line and explains
that the selector is relative to its parent.
Inspect cannot match equivalent media queries written differently.
Inspect rechecks external maps even when the generated CSS stays the same.
If a map is missing, the panel shows setup guidance when it recognizes the
build tool. In Vite, set `css.devSourcemap` to `true`. In webpack, enable
`sourceMap` in css-loader and use `devtool: "source-map"`. Next.js dev
normally generates CSS maps automatically. Check custom CSS loaders.
For Tailwind CLI use `--map`, for PostCSS use `map: true` and for Sass CLI
use `--source-map`.

When a stylesheet is unreadable, your AI gets its URL marked **unverified
(sheet not readable)**. Inspect cannot confirm which rule won. Keyframe edits travel with the redesigned node in the board JSON.

When several utilities fit, Inspect first checks the element’s own classes,
then siblings and ancestors, then the original stylesheet. A matching
class you already have stays in place even when you revert. It still
tests the swap on the page. If several remain, the hint lists each
class and the evidence for it. If the choice or original rule is unclear,
Inspect says **unmapped** rather than guessing. Hover over the hint to see
why. Your AI gets the same explanation with the edit.

## Limits

- At Attach, Inspect also tries class changes on different elements together.
  If they interact, the explanation names the elements checked. The combined
  check covers up to 1,000 distinct nodes. Larger comparisons stay unmapped.
- Selectors that repeat in the same context in a generated stylesheet stay unmapped.
- If an editor fails to load, try again. Reload the page if it keeps failing.
- Inspect can change a rule in place only if the browser allows it to
  read the stylesheet. Attach or undo pending rule edits before opening
  **Show at this width** for an element they affect.
- The round handle previews an offset. To change document order, use [Arrange on the board](on-page-design/move.md).
- You can edit 3D transforms visually. For matrices, edit the numbers in
  the **CSS** field or choose **Decompose** to check for equivalent functions. Before showing the proposal and again on **Apply functions**, the browser compares all 16 matrix entries exactly. The board also checks that it can read the full replacement list back.
- A value the visual editor cannot read exactly stays a text row, with a
  note saying why.
- Values from a stylesheet the page’s scripts cannot read (another
  origin without CORS) are edited and sent, but without the rule they came from.
- A template markup lookup waits up to 5 seconds. Template search covers at most 5,000 files, 20 MiB and 20,000 directory entries. The page walk stops at 200,000 nodes, 50,000 comments or 200 ms.
- A Redesign message over 65,536 bytes, including your note, is not sent. The error gives its size, the limit and the three largest changed nodes by ID, selector and size in KB.
- Source mapping waits up to 15 seconds at Attach. A lookup still running
  then is sent as unmapped, with that reason. Class swaps are offered for
  Tailwind only.
- Caps fail loudly, with a count: a selection holds at most 200 elements,
  the font picker reads at most 2,000 elements, the grid overlay draws at most 48 tracks per axis, a
  single block over 64 KB is refused, and
  source mapping stops fetching a stylesheet over 10 MB or a map over 5 MB.

## Watch it

- [Design one card. Change them all.](../demos/redesign-component.md):
  Redesign, from one card to all six
- [The real card, in Figma](../demos/send-to-figma.md): one component sent to
  Figma as editable layers.
- [Direct edit](../demos/direct-edit.md): the style editor and resize handles,
  with the change written into the source.
- [Drag to resize](../demos/drag-resize.md) and
  [Resize components](../demos/resize-components.md).
- [Boards](../demos/boards.md) and [Design a page in place](../demos/board-on-page.md)
  for designing new pages and components.
