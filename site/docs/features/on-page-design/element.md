---
title: Edit one element
description: "Change the spacing, type, colour or size of one element on your live page, check the preview, and send the exact change to your AI coding assistant."
---

# Edit one element

1. Press **Alt+Shift+I** (**⌥⇧I** on Mac) and click the element. Check that
   **Scope** shows **Selected elements** and **Base style**.
2. Search for a property in the panel. Type a value, drag its slider or
   drag the property name. For example, type `8 12` in the quick palette’s
   **pad** field for 8px above and below and 12px on each side.
3. Check the preview. Use **Sides** to adjust one edge, or drag an edge or
   corner of the element to resize it. The strip shows live values. Press
   **Escape** or choose **Undo** to cancel a drag.
4. Review **CHANGED** beneath the box model. Reset a property there, or
   choose **Attach Changes** and [send the changes](../on-page-design.md#send-to-your-ai).

## Find the right control

- Choose **Show N default properties** to reveal unset values. Positioning
  an element reveals offsets. Flex and grid expose their layout controls.
- For grid tracks, placement, filters, transforms, motion, clipping, masks and blending, choose **Open in Redesign** beside the value. The tool opens on a static copy.
- Open a summary such as **2 shadows** to edit layers. Focus it and press
  **F2** to edit the CSS directly.
- Choose a token to use `var(--token)`. Editing the variable itself under
  **CSS Variables** affects every element that uses it.
- To change the same property on several elements, Shift-click while
  picking or use **Select matching**. Different values show **Mixed**.
  A single undo reverses the group.

## Quick palette and fields

Look under **Scope**, or open **Quick ▸** on a short panel. **More** shows
all quick controls and **Less** returns to one row. Inspect remembers your
choice. Open **⋯** to copy or paste styles. Choose **↗ Float** in the corner
to move the palette beside the selection. Drag its grip to pin it.
Double-click the grip for automatic placement. Choose **↙** to
return the palette to the panel. Inspect remembers the setting.
If there’s no clear space, the palette returns to the panel. Inspect tries
your Float preference again on the next selection. **More** includes
alignment and gap for flex and grid, plus flex direction. The palette hides
while a sheet is open. **Mixed** marks values that differ across a selection.

A checkerboard means transparent fill.
For a gradient, open **Background** in the panel. Line height shows `normal`
until you enter a number.

In **pad**, one number sets all sides. Four run clockwise from the top.
Switch units on individual sides with **Sides**. Inspect converts em using
the element’s font size and padding percentages using its parent’s width.

Drag a property name to adjust a number, or hold Alt and scroll over it.
A plain wheel scrolls the panel. Line height keeps its unit. Colour fields
accept a hex value, a token such as `var(--accent)` or the picker.

See [property controls](../on-page-design.md#property-controls) for units,
fonts and gradients.
