---
sidebar_position: 5
title: On-page design
description: Change type, colour, spacing, layout and size on your running app, for hover, focus and screen widths too, and send each change to your AI coding assistant with the rule it belongs in.
---

# On-page design

**Design on the real page, not a copy of it.** agnt puts design tools on your
running app: pick any element, change its type, colour, spacing, layout or
size, and see it live. When it looks right, send it. Your AI coding assistant
gets each change with the element, the old and new value, and the stylesheet
rule the value comes from, and writes it into your source.

Nothing is written to your code until your assistant does it. On the page, an
edit is a preview: an inline style, or a rule in a stylesheet agnt adds.

## Start: Inspect

Press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>I</kbd> on the page (<kbd>⌥</kbd><kbd>⇧</kbd><kbd>I</kbd>
on a Mac), or open agnt's panel (the button at the bottom left of the page)
and choose **Inspect** in its bar (it is under **Tools** too). The editor
loads the first time you open Inspect. Pages where you never open Inspect
skip that download. Click an element to see the three tools below. The
same shortcut closes Inspect.

| Tool | Where | What it does |
|---|---|---|
| Style editor | A panel beside the page; it opens on the side away from the element | The element's real styles, grouped as **Layout**, **Spacing**, **Typography**, **Background**, **Border** and **Effects**, each editable. A box model diagram at the top. The page's design tokens (CSS variables) and their values. |
| Quick palette | Inspect looks for clear space within 160px of the selection. If nearby text, cards, controls or media would be covered, a **Quick** button docks above the panel or in its title bar. It hides while a sheet is open. Hover, focus or click the button to open the palette over the panel. | The few controls that element type needs most, filled with the element's current values. Text: size, bold, italic, text colour, line height. Buttons (including links drawn as buttons): padding, corner radius, fill and text colour. Images: how the image fills its box. Flex and grid containers: direction, an alignment button that opens a nine-cell pad (choose where the children should sit) and the gap between them. Every element: opacity, display, and **Delete**. Hover a control for its full name. |
| Resize handles | Around the element | Drag a corner or an edge. Small elements and list items show just the corners. The size shows as you drag, snapped to the page's size tokens, a 4 px grid and the edges of nearby elements. |

**Re-select** (the pointer in a box in the title bar) picks another element.
While you pick, the editor and the palette fade and let the pointer through, so
an element under them can be picked.

**Delete** asks for confirmation. Once you confirm, Inspect hides the
element as a preview and queues “remove this element” with its selector,
an excerpt and its source.

## Edit

- Drag the **quick palette** by its grip to pin it for this selection.
  Double-click the grip to restore automatic placement. Escape collapses
  an expanded pill.
- In the **quick palette**, a checkerboard means the fill is transparent.
  A gradient appears in the swatch itself. The colour input is disabled
  for gradients. Edit them in the panel's **Background** group.
- When line height is `normal`, the quick palette shows that word until
  you enter a number.
- The palette's **pad** field shows padding in pixels, so `8px 12px`
  appears as `8 12`. Leave it untouched to keep the current padding.
  Type one number for all sides or two to four numbers in CSS shorthand
  order. For example, `8 12` sets top and bottom to 8px and both sides to
  12px. Four numbers run clockwise from the top.
- **CHANGED** opens beneath the box model after an edit. Use it to
  review modified rows and pending moves. Reset one property or the group
  of properties, or choose **Undo** beside a move.
  Inspect opens up to two sections for the selection, plus sections with
  edits. Sections with no authored values start closed. The counts show set properties out of the total.
- Each section starts with authored values and edits. Positioning an element
  reveals its offsets. Choosing flex or grid reveals the relevant controls.
  Use **Show N default properties** or search by property name for the rest.
  For padding, margin and corner radii, **Sides** switches from the shared
  value to individual controls.
- Click a summary such as **2 shadows** to open its editor. Hover for the
  complete CSS value or focus the summary and press F2 to edit the CSS directly.
  In the shadow, gradient, filter and transform editors, click a layer’s
  summary to expand its controls. Adding a layer opens it automatically.
- **Type a value** in a field, drag its slider, drag its name left or right,
  or switch its unit (px, rem, em, %). Hold Alt and use the mouse wheel over a
  name to step it; a plain wheel scrolls the panel. Colours take a hex value
  or the picker. Line height keeps its unit: a `55px` line height stays in px.
  Rows come in the order a design panel uses (layout, size, position, then
  the rest), and the panel's title names the element by tag and classes
  (`h1.hero-title`).
- **Tokens**: a row whose property has fitting design tokens (colours for a
  colour, spacing tokens for padding and gaps, and so on) has a small
  **token** menu; pick a token to apply `var(--token)`. A colour field also takes
  `var(--token)` typed in. The page's tokens are in the folded
  **CSS Variables** group; editing one there changes every element that uses
  it.
- **Padding and margin** each have one row with all four sides (linked or
  not) above the per-side rows. For several values, choose **Sides** to
  change units individually. Switching a value's unit converts it against
  this element: em from its font size, % from its parent's width.
- **Flex and grid**: a container's **Layout** group lists direction, wrap,
  `justify-content`, `align-items`, `align-self`, `gap` and the grid
  properties it uses.
- **States and widths**: the **Edit** menu at the top of the editor chooses
  where your next edits apply: the base style, **Hover**, **Keyboard focus**,
  **Pressed**, the widths below or from the current window width, or one of
  the breakpoints the page's own stylesheets use (in px, rem or the
  `width >=` form). A state is shown on the element while you edit it,
  without hovering. The rows show the page's values for that state. For
  example, if a tile grows from 100px to 120px on hover, **Hover** shows
  120 in the width row. **Focus within** previews focus on a descendant.
  **Checked** appears for checkboxes, radio buttons and options.
  **Disabled** appears for form controls and fieldsets.
  Choose `::before` or `::after` to edit generated content. If the box is
  missing, **Add ::before** or **Add ::after** queues `content: ""` first.
  You can undo that step like any other edit. Edit pseudo-elements in the
  panel. The quick palette and breakpoint bar are hidden. **Find a property** stays at the top.
  Focus a property with width queries to see which rule supplies its value on the
  first selected element at each width. The bar below **Edit** marks the
  current width. Click a range to choose its page query or base style and
  resize an open responsive preview. Check **Edit** for the full condition.
  A query can cover several ranges. The highlighted range shows the original and edited values. **CHANGED** shows
  widths such as “below 640px” or “768px and up”. Your AI also sees where
  a readable breakpoint rule wins. For em and rem, Inspect measures the
  browser’s initial font size and skips the width summary if it cannot
  read that size.
  The menu also lists container queries for the selected elements.
  A named query such as `@container card (min-width: 400px)` is available
  only when every selected element is inside a size container named
  `card`. A disabled entry explains which container is missing. The
  preview appears when the container meets the condition.
  Choose a query and a state or pseudo-element in either order. For example,
  choose **Hover** and the page’s 1024px breakpoint. **Edit** shows
  `@media (min-width: 1024px) · :hover`. The hover preview appears only
  at matching widths, including in responsive mode. To edit generated
  content inside a card, choose the card’s container query and `::before`.
  Choose **Remove condition** to keep just the state or pseudo-element,
  **Remove :hover** to keep just the query, or **Base style** to clear both.
  The palette shows which state or width it is editing. Picking another
  element starts again at the base style.
- **Where a value comes from** — Open **Rules** beside a property to see
  the declaration marked **wins** in the selected scope. Overridden declarations
  appear crossed out. Each entry shows its stylesheet and any enclosing
  queries or layers. Inherited values name the ancestor. Inspect counts
  sheets the browser cannot read. Select a declaration shown as a button to make
  its rule the target for subsequent edits. Selecting it leaves the page unchanged.
- **Panel**: drag the panel's edge facing the page to make it 320–560px
  wide. It remembers the width and leaves space for the agnt launcher.
  On wide selections the panel favours keeping the left edge visible.
  When you open grid tracks, areas or placement, Inspect adjusts the panel to
  cover less of the grid. Use **Move left** or **Move right** to switch sides.
  Choose **+ Line names** to name a track boundary. Dragging a handle across the covered region fades
  the panel and lets the pointer pass through. Grid labels move clear.
  Below 400px each row puts its token menu and
  reset on a second line. Short labels such as `radius bottom-left` keep
  corners and edges distinct. Other long names shorten in the middle.
  Hover over a label to see the full CSS property name. Number fields grow
  with their value. Choose units from the `px ▾` menu and use Up/Down to
  step a value (Shift for ten). A keyword like `normal`, `auto` or `none`
  stays in the empty field until you enter a number. This enables the slider.
  The panel normally uses at most 70vh and fits below its top edge with
  8px to spare at the bottom of the window. An editor sheet can expand the
  panel upward to make room for about 320px of content. Closing the sheet
  restores the previous size and position unless you moved the panel.
  Use **×** in the sheet header to return to the panel. A fade at the top
  or bottom means there’s more to scroll in that direction. The unit menu opens beside its button when space allows. Use **← Back**
  when it takes the full panel. Transition and animation show one layer at a
  time. Select a summary to open another layer.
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
- **Grid tracks**: the summary on `grid-template-columns` and `-rows`
  lists the tracks (lengths, `fr`, `minmax()`, `repeat()`, line names), and
  the element shows its track lines: drag a line to resize the tracks beside
  it, drag inside a gap to change the gap. Two `fr` tracks share their total
  in quarter steps; a track sized by its content is locked with a padlock.
- **Several elements**: Shift+click while picking adds or removes elements,
  and **Select matching** (or Ctrl+A in the panel) selects by tag and
  classes, with live counts. The selection count stays visible beside
  the element name even when the name is long. Each edit applies to all
  selected elements in one undo step. Values that differ show `Mixed`.
  On a changed row, **Apply to the rule** changes
  the shared rule in place. It works in every **Edit** scope. Inspect
  chooses the rule that supplies the property for all selected elements
  in that state or inside that exact media or container query. You can
  edit a breakpoint before the window reaches it. **Add to a rule** lists
  rules in the same scope that match every selected element. Both actions
  exclude media and container queries from base and standalone state edits, even at
  matching widths. A query scope requires exactly that one enclosing query.
  Layers and matching `@supports` blocks are fine. A failed or unverified
  `@supports` excludes the rule. If no rule qualifies, you can still edit
  each element. A Base edit names the unconditional declaration or says
  there is no base rule. Your AI sees breakpoint overrides separately.
  The button, pending changes
  and attachment name the scope so your AI can find the right rule.
  If the browser blocks access to a stylesheet, such as one from a font
  CDN, you can still edit matching rules in readable sheets. Inspect
  reports how many sheets it couldn't read and checks which elements
  the edit affects. When another rule wins, you can edit those elements
  individually.
  When you move or resize several elements, Inspect scales each element's
  value in its own unit, including `%`, `rem`, `fr` and `vw`. If it can't
  keep a unit, as with `auto`, `calc()` or other keywords, it uses pixels
  for that value and says so in the message.
- **Show at this width**: in a width scope, this opens responsive mode at a
  width where that breakpoint applies. Shift-click several cards first
  to edit them together, or choose a rule or selector under **Target**.
  If a card cannot be matched, Inspect reports how many are missing and
  leaves the selection unchanged. Each edit joins the main window’s queue
  as one undo step. Identical changes list all the cards together.
- **Design here** in the footer closes Inspect, attaches pending edits and
  opens a chooser. Draw a component before or after the selected element,
  or inside it at the end of its content. Unavailable positions are disabled.
- **Undo and redo**: Ctrl+Z (Cmd+Z on a Mac) undoes the last edit, from the
  editor, the palette or the handles, one step at a time, across
  re-selections; Ctrl+Shift+Z redoes it. A step not yet attached leaves the
  page and the queue together. After you attach a change, undo affects only
  the page. The attachment still carries the change.
  Choose **Revert the change you sent** to queue a message asking your
  assistant to put the previous value back. Inspect skips redo and explains
  why if you switched elements, states or widths. In a text field, Ctrl+Z
  undoes your typing instead.

### Edit target: elements, a rule, or a selector

Open **Target** below **Edit** to choose where the next property change goes.

- **Selected elements** is the default. Each element gets its own preview.
  Inspect groups matching changes in a `style-edit` message for your AI.
- **A rule** shows the selector, stylesheet and enclosing conditions. You
  can also pick a declaration under **Rules**. Each edit changes that rule
  in place and sends a `style-rule-edit` message.
- **A selector** lets you pick a suggested class or type CSS such as
  `.card.featured`. Press Enter or choose **Use selector**. Invalid CSS
  leaves the previous target in place. An exact rule in the current scope
  gets a `style-rule-edit`. Otherwise Inspect previews a new rule and sends
  `style-new-rule` with the declarations, scope, match count, up to 20
  examples and a suggested location based on the page's stylesheets.
  Each declaration includes the same notes as an individual edit,
  including matching tokens.
  When a source map identifies the file and line, Inspect includes them.
  If the matching styles come from a generated sheet or utility layer,
  Inspect suggests adding the rule to your project's own CSS file.

The count covers every match. Inspect outlines up to 200 and checks all
of them. A dashed amber outline means another declaration wins. Open
**Target** to see which one. Your AI gets the count and up to 20 examples
of overrides for each property. Choose **Edit individually** under **Selected
elements** to resume individual edits.

If the page reloads CSS before you attach a rule edit, Inspect checks
whether it can still identify the rule. Rewriting the same inline stylesheet
with identical text can preserve the rule edit. If the rule changes or
disappears, Inspect tells you how many selected elements keep the preview.
Your AI gets individual changes for those elements. Other matches stay
under the page’s control.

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
`grid-area`. You can also click **Place** on the item in the grid track
overlay. Choose **Auto**, **Span**, **Lines**, **Named lines** or **Named
area**. The names come from the parent grid. `col 2` selects the second
line named `col` and `col -1` selects the last. A span such as `span col 2`
counts matching lines from the opposite edge. Inspect refuses a placement
it cannot resolve. For a named span or a numbered occurrence of a name,
use the placement fields. Dragging would lose the named placement.

Drag an edge to resize the item or drag its middle to move it. The badge
shows the CSS you'll get on release. Press Escape to cancel. One undo
restores the whole drag. At the final line, keep the number or choose
**To the end (-1)** to follow the grid if it grows. If the item fills a
named area, you can use that name instead.

Inspect shows which extra track a placement would create. Turn on **Allow
implicit track** and repeat the edit to accept it. Red outlines mark
overlapping placements. The AI receives the parent tracks, any accepted
extra track and the overlapping items. For subgrid or automatic repeats,
use the CSS input on the row.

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
**Replace image** takes a same-origin URL or an image data URL. External
images appear as URL text without a thumbnail.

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

Use **Add 800px** to give the parent perspective when it has none.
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

### Move in the layout

Select one element in base scope. Look for the square grip near its
top-left corner. Inspect tries the left gutter first and keeps the grip
outside the selection and clear of nearby text where it can. Drag the
grip or a Layers row to reorder siblings. The panel and quick palette fade
while you drag. A line on the page marks the insertion point and a label
beside the pointer names the destination, such as `before li#l3`. You can
also drag the grip into another container. Release to drop or press Escape
to cancel. The round move handle still offsets the element.

Within the same flex or grid container, Inspect previews the move with CSS
`order`. For every other move it hides the original in place and shows a
copy at the destination. This protects lists that page scripts manage,
even when Inspect can’t identify the framework. The copy has disabled
controls without form names or associations, so submitting the form still
sends each value once. Empty outlines stand in for media and embedded
content to avoid loading or playing them twice.

Inspect queues nothing when it can’t show the move accurately.

- If any child of a flex or grid container already has a nonzero CSS
  `order`, change the order values instead. Moving the element in the
  source would leave those values in effect.
- If any grid item has an explicit row, column or named area, edit
  **Grid areas** or the **grid-column** or **grid-row** setting instead.
  Inspect also rolls back a flex or grid preview if the item stays in
  place relative to its new neighbour.
- CSS order leaves zebra stripes such as `li:nth-child(odd)` on the original
  children. A hidden original also counts. Inspect refuses moves when
  positional selectors, `:empty` or `:has()` match a child in either list.
- For sibling rules using `+` or `~`, Inspect queues the move and leaves the
  page in place. The row, notice and AI message say **not previewed**.
  You can still undo, redo and attach the move.
- A copy loses its IDs and disables form controls. Inspect refuses the
  copy if CSS styles the element or its contents through those IDs or
  form states such as `:disabled` or `:checked`. The notice names the
  first selector and counts any others.
- Inspect also refuses copies with local SVG definitions or references
  such as `<use href="#icon">` that depend on those IDs.

Inspect checks that the preview is visible between its neighbours, including
after redo. Media placeholders must keep their size and layout properties.
If a destination style hides the copy or moves it out of place, Inspect
restores the original and tells you why. If a later edit breaks the preview,
the move stays queued and Inspect tells you the preview ended.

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
identical. If either list or the drop position changed, Inspect skips the
move and asks you to drop again.
You can still undo that step. Open **CHANGED** and
choose **Undo** beside a move to remove just that request. Later edits stay
in place.

Each drop takes one undo step. **Reset All** and closing Inspect restore
the layout. If you already attached the move, undo leaves the attachment
intact. Choose **Revert the change you sent** to ask your AI assistant
to put the element back.

## Send to your AI

- **Attach Changes** in the editor adds the element's changes to agnt's
  message panel and starts a fresh list for the next edits. Changes you have
  not attached are attached for you when you pick another element, close the
  editor, or leave or reload the page. Inspect excludes stale layout moves
  with a notice. If a source lookup takes longer than 3 seconds, the edit
  goes through without a source mapping. Messages over 64 KB are refused.
  Send their attachments one at a time.
  If the element left the page first (a client-side navigation
  re-rendered it), its changes are still attached, marked as such, and a
  warning says so. Without agnt's shell around the page, the browser asks
  before a reload discards changes. Then add a line in the panel and
  **Send**.
- **Resizes and moves wait in the same queue.** Letting go of a handle adds
  the new size (or offset) to the element's changes, next to the typed ones,
  for the state or width you are editing. Nothing is sent until you attach;
  your assistant receives the changes in the order you made them, each
  resize marked `resized with the handles`. The **box** line tells your AI
  how to read the size. A `border-box` width includes padding and borders.
  A `content-box` width excludes both.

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
  breakpoint clears the warning.
- **revert** asks the AI to undo a change you sent earlier.
- With multiple inline stylesheets, Inspect numbers the page's `<style>`
  blocks in order. It also numbers repeated selectors within a block.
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
descendants of the element and those siblings. Above 200 nodes total,
Inspect reports the count and skips the class suggestion.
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

When several suitable design tokens equal the new value, your AI sees up
to five names with their values and where they were defined. Inspect gives
the total when more match. For a per-element edit, the shared-rule warning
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

When more than one class fits or the original rule can't be identified,
Inspect says **unmapped** rather than guessing. Hover over the hint to see
why. Your AI gets the same explanation with the edit.

## Limits

- At Attach, Inspect also tries class changes on different elements together.
  If they interact, the explanation names the elements checked. The combined
  check covers up to 200 distinct nodes. Larger comparisons stay unmapped.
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
  square grip (see **Move in the layout**) changes its place in the
  document order instead.
- Layout moves work on one element at a time, in the base style.
- You can edit 3D transforms visually. For matrices, edit the numbers in
  the **CSS** field or choose **Decompose** to check for equivalent functions.
- A value the visual editor cannot read exactly stays a text row, with a
  note saying why.
- Values from a stylesheet the page’s scripts cannot read (another
  origin without CORS) are edited and sent, but without the rule they came from.
- Source mapping waits up to 3 seconds at Attach; a lookup still running
  then is sent as unmapped, with that reason. Class swaps are offered for
  Tailwind only.
- Caps fail loudly, with a count: a selection holds at most 200 elements,
  the font picker reads at most 2,000 elements, the Layers tree shows at
  most 200 rows, the grid overlay draws at most 48 tracks per axis, a
  message over 64 KB is refused (send its attachments one at a time), and
  source mapping stops fetching a stylesheet over 10 MB or a map over 5 MB.

## Watch it

- [Direct edit](../demos/direct-edit.md): the style editor and resize handles,
  with the change written into the source.
- [Drag to resize](../demos/drag-resize.md) and
  [Resize components](../demos/resize-components.md).
- [Boards](../demos/boards.md) and [Design a page in place](../demos/board-on-page.md)
  for designing new pages and components.
