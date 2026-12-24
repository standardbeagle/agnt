---
title: Edit at a width
description: "Edit a style for one screen width, container size, hover or keyboard focus state, and preview it on the live page before you send it to your AI."
---

# Edit at a width

1. In **Inspect**, select an element and open **Scope**. Choose **Where**
   to jump to states, widths and containers.
2. Pick a page breakpoint such as `@media (min-width: 1024px)`, or use
   **Below this window** or **From this window** to set a boundary.
3. For a hover change, reopen **Scope** and pick **Hover**. Check for
   `@media (min-width: 1024px) · :hover`. You can pick the state first too.
4. Edit a property. The hover preview appears at matching widths without
   holding the pointer over the element. Use **Show at this width** to open
   a matching responsive preview. Attach or undo pending rule edits that
   affect the selection first.
5. Check **CHANGED** and choose **Attach Changes**. **Remove condition** keeps the
   state, **Remove :hover** keeps the query and **Base style** clears both.

## Other conditions

- Select **Keyboard focus**, **Pressed** or **Focus within** to preview a
  state. Choose several to preview them together. For example, **Hover**
  and **Keyboard focus** target `:hover:focus-visible`. Choose a state
  again to remove it. Relevant controls also offer **Checked** or **Disabled**.
- Choose `::before` or `::after` for generated content. **Add ::before** or
  **Add ::after** queues `content: ""` for a missing box. Use the panel
  while editing it. The palette and breakpoint bar are hidden.
- Choose a container query instead of a width. For
  `@container card (min-width: 400px)`, every selected element needs an
  enclosing size container named `card`. Disabled choices explain what’s
  missing. The preview appears when the container matches.

## Check breakpoint ranges

Focus a property with width queries. The bar below **Scope** shows the
first selected element’s ranges. Click one to choose the page query or
base style and resize an open responsive preview. A query can span several
ranges. The highlighted range shows the original and edited values. Inspect
skips summaries in em or rem if it cannot measure the initial font size.

You can select several cards, a rule or a selector before opening
**Show at this width**. If a card cannot be matched, Inspect reports how
many are missing and keeps the selection. Each edit joins the main window’s
queue as one undo step. Identical changes list all the cards together.
