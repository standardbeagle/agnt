---
id: wireframe-board
title: "Draw the plan. Get the page."
description: A landing page that does not exist yet is planned on agnt's full-screen design board, checked at three widths, and built with the same layout at each of them.
---

import DemoVideo from '@site/src/components/DemoVideo';

# Draw the plan. Get the page.

A brand new landing page has nothing to draw on yet. That is what the
full-screen [design board](/api/frontend/boards) is for. Open it from agnt's
**Tools** menu, start from a template, add and move blocks, and look at the
plan as a phone, a tablet and a desktop. The board is real page layout, saved
in your project. When you press **Send to AI**, your coding assistant builds
it.

Adding a page to an app you already have? Design it on the page itself:
[Design it where it lives](/demos/board-on-page). To mark up a page
that is already built, use [sketch mode](/demos/sketch-build).

<DemoVideo
  src="/video/wireframe-board.webm"
  poster="/img/wireframe-board-poster.webp"
  label="Demo: a bike shop has no website, only an empty page. From agnt's Tools menu the design board opens full screen, the Landing page template is named Tern Cycles and gets its own headline, a map is added and dragged up under the picture, and the board is viewed at phone, tablet and desktop widths. Send to AI writes the request, Claude builds the landing page, and its columns match the board at 375, 768 and 1280 pixels." />

*Narrated, 1:16. Tern Cycles is an invented bike hire shop, written for this video.*

**At a glance**

- **Problem:** A landing page that does not exist yet, so there is nothing to point at or draw on.
- **Edge case:** The layout changes with the width: on a phone everything stacks, and from 768px the picture sits beside the words and the cards line up in a row.
- **agnt features:** [design board](/api/frontend/boards) templates, stencils, drag to reorder, breakpoints and Send to AI.
- **Result:** The built page has the same blocks in the same order, with the same columns as the board at all three widths.

## What happens

**Open a board.** agnt's panel → **Tools → Design board** → **New** →
Landing page. Name it *Tern Cycles*.

**Arrange.** Select the headline and type your own: *Harbour bikes, by the
hour*. Add a Map from the palette, and drag it up under the picture.

**Check every width.** **All** shows every width together. On the phone the
blocks stack. On wider screens the picture moves beside the words, and the
three cards share a row.

**Send.** **Send to AI** saves the board as `.agnt/designs/tern-cycles.json`,
with an HTML copy beside it, and puts the request in agnt's panel. You press
Send.

**Build.** Claude reads the board's blocks, their order and its breakpoints,
and builds the page with your headline and the shop's own details. When the
window gets narrower, the page stacks the way the board did.

## How it's made

The scripted demo engine records the take against the real stack. The board
editor, the drag, the saved files and the panel message are real. Claude's side
is scripted, with a real edit to the page source. The take lays out the built
page and the board's own HTML export at 375, 768 and 1280px, and throws if the
block order or the number of columns differs at any of them.
`make demo NAME=wireframe-board` re-records it.
