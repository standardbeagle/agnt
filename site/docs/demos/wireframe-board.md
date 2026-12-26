---
id: wireframe-board
title: "Draw the plan. Get the page."
description: A landing page that does not exist yet is planned on agnt's full-screen design board, checked at three widths, and built with the same layout at each of them.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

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
  label="Demo: the film opens on the plan and the page built from it, then goes back to when the bike shop had only an empty page. From agnt's Tools menu the design board opens full screen, the Landing page template is named Tern Cycles and gets its own headline, a map is added and dragged up under the picture, and the board is viewed at phone, tablet and desktop widths. Send to AI writes the request, Claude builds the landing page, and its columns match the board at 375, 768 and 1280 pixels." />

*Narrated, 1:46. Tern Cycles is a small bike hire page made for the film.*

**At a glance**

- **Problem:** A landing page that does not exist yet, so there is nothing to point at or draw on.
- **Edge case:** The layout changes with the width: on a phone everything stacks, and from 768px the picture sits beside the words and the cards line up in a row.
- **agnt features:** [design board](/api/frontend/boards) templates, stencils, drag to reorder, breakpoints and Send to AI.
- **Result:** The built page has the same blocks in the same order, with the same columns as the board at all three widths.

## What happens

**The plan and the page.** The film opens on the finished plan and the page
built from it, then goes back to the blank page the shop started with.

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
window gets narrower, the page stacks the way the board did, and agnt measures
it at 375, 768 and 1280 pixels to check that the columns match.

<MadeWithAgnt demo="wireframe-board">

The design board editor, drag, breakpoint previews, saved files and panel message are all real. Claude's side is scripted and writes a prepared edit to the page's source.

</MadeWithAgnt>
