---
sidebar_position: 5
title: On-page design
description: Change type, colour, spacing, layout and size on your running app, for hover, focus and screen widths too, and send each change to your AI coding assistant with rule details when available.
---

# On-page design

**Design on the real page.** agnt puts design tools on your
running app: pick any element, change its type, colour, spacing, layout or
size, and see it live. When it looks right, send it. Your AI coding assistant
gets the element and the old and new values. Inspect includes the stylesheet
rule when it can read and identify it, and the original file and line when
it can verify the mapping. Your assistant writes the changes into your source.

Nothing is written to your code until your assistant does it. On the page, an
edit previews a style, a layout change or the replacement text. Inspect
refuses edits it cannot preview except for [list moves](#move-previews)
affected by sibling selectors (`+` or `~`). Those moves are queued and
labelled **not previewed**.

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

## Redesign a component

Select a card or section in Inspect and choose **Design ▾ › Redesign this element**. It opens an editable hi-fi copy in the same space. **Add a component here**, in the same menu, starts a new component beside or inside the selection.

Inspect needs a unique ID, item key, link or image source to recognize the original. If the page redraws it and the identity, position among similar items or content no longer matches, the board leaves the page visible and explains why. Choose another place or continue in full screen. Without Web Crypto, Inspect keeps the original identity in page memory. After a reload, capture the component again to replace it on the page.

Use the [board tools](../api/frontend/boards.md) to reorder blocks, edit text and try a different layout. The capture notice gives the original window and component widths. **Preview** shows the board’s current breakpoint and width. App scripts and interactions stay on the original. Check the capture notice for skipped content and unresolved images.

Select one item and look for **Editing the redesign board** in Properties. Expand a group to edit colour, typography, spacing, borders, size, flex or grid. The fields show the board values at the current breakpoint. Clear a field to remove its declaration at that width. Undo and redo work on the board. Live stylesheets and rule edits are disabled here.

Open **Properties › Design tools** for the selected item. Each tool loads when you open it.

- Select a grid and choose **Columns**, **Rows** or **Areas**. Add a track or an auto-fill repeat. Select a child and choose **Placement** to drag it between grid lines. Auto-fill and auto-fit change the line count with width, so use the CSS field for placement on those grids.
- Choose **Clip** to drag shape points on the copy. If zoom or a transform prevents accurate positioning, use 100% zoom or the CSS field. **Mask** and **Background** accept gradients and uploaded board images. External image URLs are refused.
- Open **Transform**, **Filter**, a blend mode or a perspective control to change how the item is drawn. Use **Layers** to select nested items and **Arrange** to move them.
- Use **Transition** or **Animation** for timing. In **Keyframes**, name the animation, edit the stops and choose **Apply keyframes**. Each item has one definition shared across widths. If Inspect cannot identify a single readable animation, the board explains what it skipped. You can create a new animation on the copy.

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

Select an image and choose **Replace image** in Properties, or drop one local image onto it. PNG, JPEG, GIF and WebP files up to 4 MB keep the original alt text. Wait for the upload to finish before saving.

**Send to AI** saves the redesigned HTML and a board JSON file with the original snapshot, changes and source details. Review the message in the agnt panel. It lists changed nodes, including moves and breakpoint overrides, and counts unchanged nodes. Inspect looks up file and line only for rules that win a captured property among the readable styles. For CSS-only changes, each property shows its old and new values and the original winning rule, or a reason the source could not be verified. Moves and content edits stay together as design changes. The Redesign button shows progress. After 15 seconds, unfinished lookups are marked **unmapped** and you can continue with the snapshot. **Unmapped** means the original location could not be verified. The message also lists snapshot limits, including unchecked container rules, omitted content and the number of unmapped rules. Inline images appear by format and size. Review captured page content before sharing.

**Publishing a board** includes uploaded and embedded images. Replace any image loaded from the preview with an upload before publishing. Otherwise viewers see “Image unavailable”. The publish result tells you how many images and absolute web links were removed. Board files and their folders must be real files and directories. A symlink stops the operation and the error identifies it.

The request asks your AI to use the HTML as a visual reference and update the existing components, keeping behaviour, translation keys, Link components and design tokens. Press **Send** when ready.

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
explains why and keeps the previous scope.

In `::before` or `::after` scope, the box diagram names and measures that
pseudo-element. Inspect tells you if it has no box.

1. **Resize the panel.** Drag the edge facing the page. Inspect remembers
   the width from 320 to 560px. Below 400px, token and reset controls move
   to a second line. Hover over a shortened name for the full CSS property.
2. **Keep the grid visible.** Inspect shifts the panel when you edit grid
   tracks, areas or placement. Choose **Move left** or **Move right** to
   switch sides. Use **+ Line names** to name a track boundary.
3. **Set a value.** Choose a unit from **px ▾**. Press Up or Down to step
   by one, or hold Shift to step by ten. A keyword such as `auto` stays
   until you enter a number, which enables the slider.
4. **Navigate a sheet.** A faded edge means more content in that direction.
   Select a layer summary to switch transitions or animations. Choose
   **← Back** to leave a full-panel unit menu.
5. **Return to the panel.** Choose **×** in the sheet header. If the panel
   grew to fit the sheet, it returns to its previous position and size
   unless you moved it.

### Fonts and effects

- **Fonts**: the family summary on `font-family` lists the page's
  `--font-*` tokens, its own fonts, and installed and generic families, each
  drawn in its own face only when it is already loaded or installed, so
  opening the list fetches nothing. The editor scrolls the row into view
  and opens the picker inside the panel. Under search, **renders as**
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

### Grid tracks and resizing

- **Grid tracks**: the summary on `grid-template-columns` and `-rows`
  lists the tracks (lengths, `fr`, `minmax()`, `repeat()`, line names), and
  the element shows its track lines: drag a line to resize the tracks beside
  it, drag inside a gap to change the gap. Two `fr` tracks share their total
  in quarter steps; a track sized by its content is locked with a padlock.
  Choose **Auto repeat** in the toolbar to add a `minmax()` track, or
  choose it in a track’s type menu to convert that track. Set the minimum
  and maximum with their units. **auto-fill** keeps empty tracks and
  **auto-fit** collapses them. Resize the window to see the resolved count,
  for example **auto-fill · 4 tracks at this width**. Edit the bounds on
  the card. The overlay lines are read-only. Use CSS for internal line
  names, multiple repeated sizes or a spelling the card cannot preserve.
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

### Grid areas

Select a grid and click the `grid-template-areas` summary or choose **Areas**
in the grid track editor. Choose a name or create one with **New area**, then
click or drag across cells. Choose `.` to clear cells. Each name must fill
one rectangle. Red outlines show what to fix before the page updates.

Add or remove cells along any edge. Edit track sizes in the grid editor.
When the map outgrows the track list, **Add a track** extends it in a
separate undo step. The **Areas** tab keeps **CSS** in the footer.
Switch to **Children**, choose each child's area and click **Assign children**
in the footer. One undo restores all those placements. Short sheets put the
tabs in the header row beside **Close**. A fade above the footer means more
rows are below.

### Grid placement

Select a grid item and click **Place** beside `grid-column`, `grid-row` or
`grid-area`. In the grid track overlay, click the small **⌖** button in a clear
corner. It hides during drags. If text fills the corners, use the row button.
On grids with `auto-fill` or `auto-fit`, line numbers can change with the
available space. Hover the grid badge for details and edit placement as CSS.

Choose **Auto**, **Span**, **Lines**, **Named lines** or **Named
area**. The names come from the parent grid. `col 2` selects the second
line named `col` and `col -1` selects the last. A span such as `span col 2`
counts matching lines from the opposite edge. Inspect refuses a placement
it cannot resolve. For a named span or a numbered occurrence of a name,
use the placement fields. Dragging would lose the named placement.

Drag an edge to resize the item or drag its middle to move it. The strip
shows the CSS you'll get on release. Press Escape to cancel. One undo
restores the whole drag. At the final line, keep the number or choose
**To the end (-1)** to follow the grid if it grows. If the item fills a
named area, you can use that name instead.

Inspect shows which extra track a placement would create. Turn on **Allow
implicit track** and repeat the edit to accept it. Red outlines mark
overlapping placements. The AI receives the parent tracks, any accepted
extra track and the overlapping items. Inspect refuses visual placement
by line number when subgrid or auto repeat prevents it from verifying the
explicit lines. The current pixel widths alone cannot establish them.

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
checked. Choose any other properties you want and select **Copy selected**.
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

### Edit page text

With Inspect open in base scope, double-click the text on the page. Press
Enter or click away to save, or Escape to cancel. Inspect can edit one
plain text node. For a paragraph with nested markup, choose a child that
contains only text. Form fields and generated `::before` or `::after`
content cannot be edited this way.

Undo and Redo update the preview. **Attach** includes the element, the
old and new text and the exact string for the AI to find in the source.

### Masks and clipping

Open **Effects** and choose **clip-path**. Start with a triangle, hexagon,
star, chevron, rounded inset, circle or ellipse. Choose the reference box
to set where measurements start. Drag the outline’s handles to change
the shape, or type exact lengths in the fields. A drag counts as one undo.

For polygons, Alt-click an edge to add a point. Focus a point and press
Delete to remove it. Keep at least three points. Choose **evenodd** to cut
holes where a polygon crosses itself.

Choose **mask-image** to add a linear or radial fade. In **alpha** mode,
opaque stops show the element and transparent stops hide it. Expand a
stop and adjust **Alpha** to set its opacity. Use
**mask-size**, **mask-position** and **mask-repeat** to place the fade.
A mask leaves invisible areas clickable. Use a clip path to exclude those
areas from pointer hits.

For `path()` and supported `shape()` clips, drag an anchor or a curve
control on the page. Hold Shift to snap anchors to whole pixels or control
directions to 15° increments. Alt-click a segment to insert a line point.
Press Delete on an anchor to remove it. Each subpath keeps its starting
point. Use the fields for exact coordinates and arc radii. The browser
must support `shape()` to edit it. Expressions and unsupported commands
stay read-only.

Image masks can share the stack with gradients. Open a layer to set its
size, pick a position or enter X and Y, and choose how it repeats, reveals
the element and combines with the layer below. Drag the grip to reorder
layers or use Alt + Up or Down. Use the switch to hide a layer temporarily.
**Replace image** takes a same-origin URL or an image data URL. Cards show a local file name or the embedded image type and size when available. Hover the label for the full CSS value. External images have no thumbnail.

### Blending

Under **Effects**, open **mix-blend-mode** to blend an element with its
backdrop. Hover a tile to preview it, move away to cancel, or click to keep
it. **Isolate parent** limits blending to the parent’s stacking context.
Use it with one element selected in base style. The **isolation** row
controls the selected element itself. For **background-blend-mode**,
choose a tile separately for each background layer.

### Filters

Click the **filter** or **backdrop-filter** summary. Add a function,
drag its grip to change the order, or switch it off to compare the result.
Use the slider or type a number. For a drop shadow, edit its offsets, blur
and colour. Inspect keeps URL references and unfamiliar functions as written.
Use the **CSS** field to change them.

### Transforms

Click the **transform** summary to translate, rotate, scale or skew.
Drag functions into a different order or turn one off. Your units stay in
place, including percentages, rem, turns and radians. A move you made with
the handle appears here too. Use **transform-origin** to pick one of nine
positions or type coordinates. The Z coordinate takes a length such as
`10px`. Picking another position keeps that depth.

For a 3D turn, select one element and open **transform** or **rotate**.
Drag the X, Y or Z ring over the element. Hold Shift to snap to 15°.
Escape cancels a drag. Each release is one undo step. Inspect updates
the matching rotation layer or adds one. If the page uses the individual
**rotate** property, the rings edit that property.

**Add 800px** applies perspective to the direct parent, which may be
`<body>` or `<html>`. If fixed or absolutely positioned descendants would
change their containing block, the panel says how many and the button
becomes **Confirm**; click it again to apply. Leave it unclicked to keep the
parent unchanged.
You can undo that change separately. Select the parent to fine-tune
**perspective**, pick a **perspective-origin**, or set **transform-style**
to **preserve-3d**. Use **backface-visibility** on a turning card to
hide its reverse side. The **perspective()** layer applies to the selected
element itself. Its position in the function list matters.

For a matrix, choose **Decompose** to check for equivalent functions.
Inspect offers **Apply functions** only when the browser computes exactly
the same matrix on the element. Otherwise it explains why and leaves the
matrix intact.

### Transitions and animations

Click the **transition** or **animation** summary to adjust layers,
durations, delays and easing. In **timing**, pick a preset or choose
**cubic-bezier…** to drag two points on the curve. Choose **steps…** or
**linear()…** to edit the function as text. For animations you can also choose
a keyframe name, repeats, direction, fill mode and play state. Inspect keeps
unknown names.

**Preview** restarts an animation. For a transition, start in the base style
to preview the element's hover state and return. The editor tells you when
there's no hover state or a reduced-motion rule applies. Preview leaves your
change queue alone. When the page uses separate properties, the AI sees
which ones you changed.

### Keyframes

Select one visible element in the base style. Choose **Edit keyframes** on
its **animation-name** row or inside an **animation** layer. If several
rules define that name, Inspect identifies the last matching rule and its
stylesheet. A sheet the browser cannot read can prevent Inspect from
verifying the rule. In that case the editor explains why it is read-only.

Select a diamond to jump to its stop. Drag it or type an offset to move it.
Click the track to add a stop, or scrub to a time and choose **+ Add stop**.
**Duplicate** copies all the selected stop's declarations. Use the remove
button on the stop or beside a single property to delete it. Type a CSS
property and value to add another. **Outgoing easing** controls the segment
starting at this stop. Choose a preset, drag the cubic Bézier handles, or
edit a `steps()` or `linear()` function as text.

Scrub, play or loop one forward cycle at quarter, half or normal speed.
The preview uses a temporary name on the selected element. Closing the
editor restores its playback and keeps your edits ready to attach.

Review **Used by** before sending. With multiple users, Inspect suggests
**Fork** so the AI gives this element a separate animation. **Edit in place**
asks the AI to update the shared rule. **Apply to the rule** also changes
that rule on the live page for everyone using it. Undo reverses that step.
The attachment includes the CSS, changes by stop and any warnings about
transform lists that could interpolate unexpectedly.

### Layers

Choose **Layers** beside **Re-select** to see the path from the page body to
your selection, its siblings and its children. Expand a triangle to look
deeper. The tree shows up to 200 rows and counts any children left out.

Click a row or press Enter to select it. The palette and handles follow.
Use Up and Down to move between rows and Right and Left to expand and
collapse. Drag a row or press Alt+Up or Alt+Down to reorder siblings.

The eye is a view aid. The row says **hidden while you edit, not sent**.
The element keeps its space. Hiding is never queued or attached.
Click the eye again, choose **Show all**, close Layers or close Inspect
to restore visibility.

### Move previews

See [Move an element](on-page-design/move.md) for the two handles and keyboard controls.

Within the same flex or grid container, Inspect previews the move with CSS
`order`. For every other move it hides the original in place and shows a
copy at the destination. This protects lists that page scripts manage,
even when Inspect can’t identify the framework. The copy has disabled
controls without form names or associations, so submitting the form still
sends each value once. Empty outlines stand in for media and embedded
content to avoid loading or playing them twice. Inspect allows up to one
pixel of size difference on each axis. If a destination style hides the copy,
Inspect removes the preview and explains why.

#### Why a move cannot be previewed

Inspect leaves the queue unchanged except for the sibling rule case below.

| What blocks the preview | What happens or what to edit |
| --- | --- |
| A flex or grid child has nonzero `order` | Edit the order values. They still apply after a source move. |
| A grid item has an explicit position | Edit **Grid areas**, **grid-column** or **grid-row**. |
| A position selector, `:empty` or `:has()` matches | CSS still counts the original children, including hidden ones. |
| A sibling selector uses `+` or `~` | Inspect queues the move as **not previewed**. You can undo, redo or attach it. |
| Styles depend on IDs or form states | The copy loses IDs and disables controls. Inspect names the first affected selector. |
| Local SVG definitions or references depend on IDs | The copy cannot preserve links such as `<use href="#icon">`. |
| The item stays put, disappears or lands outside its neighbours | Inspect restores the original, including on redo. |
| A media placeholder changes size or layout | Inspect rolls back the preview. |

If a later edit breaks a preview, Inspect keeps the move queued and tells
you the preview ended.

The outline, grip, quick palette, resize handles and box model follow the
copy. Keep editing the selected element to see your changes at its new
position. A copy preview allows one move at a time in each affected list,
including both lists when you change parents. Undo the move to free the
lists immediately. After attaching, close Inspect to clear the preview.
Within a flex or grid container, you can keep reordering items using the
order you see on the page.

Inspect checks both lists and the insertion point when applying or redoing
a move. If anything has shifted, choose the position again. Your AI
assistant gets instructions to change the document order in the source.
For a framework list rendered from data, the request suggests reordering the data.

The copy follows changes to text, attributes and children inside the moved
element. If a change makes the copy unsafe or the page adds, removes or
reorders items in either list, Inspect clears the preview and keeps the move
queued. The copy reuses the original media sizes. Adding new media ends
the preview. At **Attach**, Inspect checks both lists and the drop position.
Replacing list items counts as a change even when the new items look
identical. On Attach and Redo, Inspect also checks the item and its drop
neighbour for changes to their keys, links or original text. This catches
lists that reuse elements. If the item, list or drop position changed,
Inspect skips the move. Choose **Drop again** in **CHANGED** to retry on the current list.
Inspect checks the item, list and neighbour. If it cannot identify them
uniquely, it explains why and leaves the move out.
You can still undo that step. Open **CHANGED** and
choose **Undo** beside a move to remove just that request. Later edits stay
in place.

Each drop takes one undo step. **Reset All** and closing Inspect restore
the layout. If you already attached the move, undo leaves the attachment
intact and queues a request to put the element back.

## Send to your AI

- **Attach Changes** opens a review grouped by element and scope. Check
  which changes are excluded, unmapped or missing a preview. Click a row
  or focus it with Tab to read the full value and status details. **Cancel**
  keeps your edits. **Attach** adds the included changes to the message
  panel, where you can add instructions before sending to your AI. Changes you have
  not attached are attached for you when you pick another element, close the
  editor, or leave or reload the page. Inspect excludes stale layout moves
  with a notice. The button shows progress such as **Mapping 3 of 5…**.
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
- **Resizes and moves wait in the same queue.** Letting go of a handle adds
  the new size (or offset) to the element's changes, next to the typed ones,
  for the state or width you are editing. Inspect groups changes by element
  and combines identical style edits across elements. Moves and text edits
  keep their order. Each resize is marked `resized with the handles`.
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
    now: rgb(138, 143, 152)
    token: the new value equals var(--ink), a token named for this kind of property; write the token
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
  override the base value across every width range. Inspect lists only the
  ranges you haven't edited for that property. Editing every winning
  breakpoint clears the warning. A hidden base edit stays hidden while the
  breakpoint rules win. Edit those rules to change the visible values.
- **revert** asks the AI to remove a declaration it added or restore its
  previous value. When removing a declaration, the arrow names the removal,
  since the resulting value depends on the cascade. For a utility class, it asks the AI to undo the class change.
- **not applied on** names the elements where another declaration wins.
  **unverified on** means Inspect could not confirm which declaration wins.
  For a live rule, Inspect briefly changes its value to check whether the
  browser follows it, even when another rule sets the same value.
  For each fully checked property the message gives the rule’s total reach,
  how many elements Inspect checked, where it applied or lost, and how
  many remain unchecked. Unreadable stylesheets get a separate warning.
- With multiple inline stylesheets, Inspect numbers the page's `<style>`
  blocks in order. It also numbers repeated selectors within a block.
- **selected (N)** lists selected elements for a rule edit. **matches (N)**
  lists matching elements for a new rule. The heading gives the full count.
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
(sheet not readable)**. Inspect cannot confirm which rule won. Keyframe edits
include the mapped source location or the reason mapping failed.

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
- Inspect refuses copy previews for custom elements, including any inside
  the moved element. Creating a copy could run their code.
- If an editor fails to load, try again. Reload the page if it keeps failing.
- Inspect can change a rule in place only if the browser allows it to
  read the stylesheet. Attach or undo pending rule edits before opening
  **Show at this width** for an element they affect.
- Two different handles move an element. The round handle above or below the
  element offsets it and previews as a `transform`; your assistant is told
  to place it in the layout (margin, inset, grid or flex placement). The
  square grip (see [Move an element](on-page-design/move.md)) changes its place in the
  document order instead.
- Layout moves work on one element at a time, in the base style.
- You can edit 3D transforms visually. For matrices, edit the numbers in
  the **CSS** field or choose **Decompose** to check for equivalent functions.
- A value the visual editor cannot read exactly stays a text row, with a
  note saying why.
- Values from a stylesheet the page’s scripts cannot read (another
  origin without CORS) are edited and sent, but without the rule they came from.
- Source mapping waits up to 15 seconds at Attach. A lookup still running
  then is sent as unmapped, with that reason. Class swaps are offered for
  Tailwind only.
- Caps fail loudly, with a count: a selection holds at most 200 elements,
  the font picker reads at most 2,000 elements, the Layers tree shows at
  most 200 rows, the grid overlay draws at most 48 tracks per axis, a
  single block over 64 KB is refused, and
  source mapping stops fetching a stylesheet over 10 MB or a map over 5 MB.

## Watch it

- [Direct edit](../demos/direct-edit.md): the style editor and resize handles,
  with the change written into the source.
- [Drag to resize](../demos/drag-resize.md) and
  [Resize components](../demos/resize-components.md).
- [Boards](../demos/boards.md) and [Design a page in place](../demos/board-on-page.md)
  for designing new pages and components.
