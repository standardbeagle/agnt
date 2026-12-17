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

## Start: Tools, then Inspect

Open agnt's panel (the button at the bottom left of the page), choose
**Tools**, then **Inspect**, and click an element. Three things appear:

| Tool | Where | What it does |
|---|---|---|
| Style editor | A panel beside the page; it opens on the side away from the element | The element's real styles, grouped as **Layout**, **Spacing**, **Typography**, **Background**, **Border** and **Effects**, each editable. A box model diagram at the top. The page's design tokens (CSS variables) and their values. |
| Quick palette | Next to the element, clear of it and of the editor | The few controls that element type needs most, filled with the element's current values. Text: size, bold, italic, text colour, line height. Buttons (including links drawn as buttons): padding, corner radius, fill and text colour. Images: how the image fills its box. Flex and grid containers: direction, an alignment pad (click where the children should sit) and the gap between them. Every element: opacity, display, and **Delete**, which asks twice and removes the element from the page view only. Hover a control for its full name. |
| Resize handles | Around the element | Drag a corner or an edge. The size shows as you drag, snapped to the page's size tokens, a 4 px grid and the edges of nearby elements. |

**Re-select** (the arrows in the editor's title bar) picks another element.
While you pick, the editor and the palette fade and let the pointer through, so
an element under them can be picked.

## Edit

- **Type a value** in any row, drag its slider, drag its name left or right,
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
  not) above the per-side rows. Switching a value's unit converts it against
  this element: em from its font size, % from its parent's width.
- **Flex and grid**: a container's **Layout** group lists direction, wrap,
  `justify-content`, `align-items`, `align-self`, `gap` and the grid
  properties it uses.
- **States and widths**: the **Edit** menu at the top of the editor chooses
  where your next edits apply: the base style, **Hover**, **Keyboard focus**,
  **Pressed**, the widths below or from the current window width, or one of
  the breakpoints the page's own stylesheets use (in px, rem or the
  `width >=` form). A state is shown on the element while you edit it,
  without hovering, starting from the page's own style for that state; a
  width edit shows when the page is that wide (try it in responsive mode).
  The palette shows which state or width it is editing. Picking another
  element starts again at the base style.
- **Undo**: Ctrl+Z (Cmd+Z on a Mac) undoes the last edit, from the editor or
  the palette, one property at a time, across re-selections. It undoes a
  resize too: the page goes back, and since the resize was already sent, your
  assistant gets the earlier size marked as an undo. In a text field, Ctrl+Z
  undoes your typing instead.

## Send to your AI

- **Attach Changes** in the editor adds the element's changes to agnt's
  message panel and starts a fresh list for the next edits. Changes you have
  not attached are attached for you when you pick another element or close
  the editor, so nothing you see on the page is left out. Then add a line in
  the panel and **Send**.
- **A resize is sent when you let go.** The page says what became of it:
  "Sent to your AI", or why it was not sent.

What your assistant receives for each element:

```text
style-edit: html > body > main > section > h1
  element: <h1 class="hero-title"> "Across town in under an hour, by bike."
  font-weight: 800 → 600 (inline)
    rule: .hero-title in /styles.css sets font-weight: 800
  color: rgb(138, 143, 152) → #1b2a4a (inline)
    token: the new value equals var(--ink), a token named for this kind of property; write the token
    rule: .hero-title in /styles.css sets color: #8a8f98
```

- **element** is what to search the source for: the tag, id, classes and text.
- **rule** is the declaration the edit replaces: its selector, its stylesheet,
  any `@media` or `@container` around it, and the value as written (for
  example `var(--space-4)` or `clamp(...)`), so the change lands in the right
  rule. A stylesheet from another origin cannot be read, and the line says so.
- **token** names the design token whose value the new one equals, so your
  assistant can write `var(--ink)` instead of a raw colour. A resize that
  snapped to a size token says so too.
- When the rule also styles other elements, a **shared** line says how many,
  since the page preview changed only this one.
- When the value was written through a shorthand (`background: var(--x)`),
  the rule line names the shorthand. A hover or focus edit names the page's
  `:hover` rule, or says there is none yet. A property no rule sets says so.
- With a React dev build, the component and its source file are included.
- A state or width edit carries its scope, `(:hover)` or
  `(@media (max-width: 767px))`, and a line saying to put it in that rule and
  leave the base style alone.

## Limits

- One element at a time. There is no multi-select yet.
- A delete is on the page only and is not sent, and it cannot be undone
  without a reload.
- A move (the grip above the element) previews as a `transform`; your
  assistant is told to change the layout so the element lands there.
- There are no visual editors yet for shadows, gradients or grid tracks;
  their rows take typed values.
- Values from a cross-origin stylesheet are edited and sent, but without the
  rule they came from.

## Watch it

- [Direct edit](../demos/direct-edit.md): the style editor and resize handles,
  with the change written into the source.
- [Drag to resize](../demos/drag-resize.md) and
  [Resize components](../demos/resize-components.md).
- [Boards](../demos/boards.md) and [Design a page in place](../demos/board-on-page.md)
  for designing new pages and components.
