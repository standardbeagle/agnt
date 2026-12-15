---
id: wireframe-board
title: "Draw the plan. Get the page."
description: A wireframe laid out on agnt's design board, checked at three widths, becomes a real page with the same layout at each of them.
---

import DemoVideo from '@site/src/components/DemoVideo';

# Draw the plan. Get the page.

When there is nothing on the page to draw on, open the
[design board](/api/frontend/boards) from agnt's **Tools** menu. Start from a
template, add and move blocks, and look at the plan as a phone, a tablet and a
desktop. The board is real page layout, saved in your project. When you press
**Send to AI**, your coding assistant builds it.

<DemoVideo
  src="/video/wireframe-board.webm"
  poster="/img/wireframe-board-poster.webp"
  label="Demo: a bike shop's bookings page is empty. From agnt's Tools menu the design board opens, a Dashboard template is named Bookings, a map is added and dragged above the chart, and the board is viewed at phone, tablet and desktop widths. Send to AI writes the request, Claude builds the page, and the page's columns match the board at 375, 768 and 1280 pixels." />

*Narrated, 1:06. Tern Cycles is an invented bike hire shop, written for this video.*

**At a glance**

- **Problem:** An empty page, and a layout that is hard to put into words.
- **Edge case:** The layout changes twice: the numbers go from two to four in a row at 768px, and the menu moves to the side at 1024px.
- **agnt features:** [design board](/api/frontend/boards) templates, stencils, drag to reorder, breakpoints and Send to AI.
- **Result:** The built page has the same blocks in the same order, with the same columns as the board at all three widths.

## What happens

**Open a board.** agnt's panel → **Tools → Design board** → **New** →
Dashboard. Name it *Bookings*.

**Arrange.** Select the chart, add a Map from the palette, and drag the map
above the chart.

**Check every width.** **All** shows every width together. On the phone the
numbers sit two by two. On the desktop the menu moves to the side.

**Send.** **Send to AI** saves the board as `.agnt/designs/bookings.json`,
with an HTML copy beside it, and puts the request in agnt's panel. You press
Send.

**Build.** Claude reads the board's blocks, their order and its breakpoints,
and builds the page in the shop's own colours with today's bookings. When the
window gets narrower, the page changes the way the board did.

## How it's made

The scripted demo engine records the take against the real stack. The board
editor, the drag, the saved files and the panel message are real. Claude's side
is scripted, with a real edit to the page source. The take loads the built page
at 375, 768 and 1280px, and throws if its block order or its number of columns
differs from the saved board at any of them. `make demo NAME=wireframe-board`
re-records it.
