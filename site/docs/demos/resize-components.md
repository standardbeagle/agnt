---
id: resize-components
title: "Every width, measured live"
description: Responsive mode checks the live page at every preset width (5 of 6 break), names the components behind the phone break and previews each fix, then re-checks ten widths after your coding assistant's edit, all of them fitting.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Every width, measured live

Your AI coding assistant says the game lobby is responsive. "It's responsive"
is easy to say and hard to check. agnt wraps your AI coding tools and gives
them an augmented view of the browser. Responsive mode's *Check
all widths* measures the live page at every preset width, and after a fix at
both sides of every breakpoint the page declares. This film follows one page
from 5 of 6 widths breaking to all ten fitting, one component at a time.

<DemoVideo
  src="/video/resize-components.webm"
  poster="/img/resize-components-poster.webp"
  label="Demo: Check all widths on the Orbit Arcade lobby finds 5 of 6 widths breaking; at 375px the party rail, the game grid and the leaderboard table are named as causes and their fixes previewed one by one; after the coding assistant's stylesheet edit, Check all widths finds ten widths, all fitting." />

*Narrated, 1:50. Orbit Arcade is a small game lobby made for the film.*

**At a glance**

- **Problem:** Your AI coding assistant says the lobby is responsive.
- **Edge case:** Every preset width, then both sides of each new breakpoint, where layouts quietly break.
- **agnt features:** [responsive mode](/api/frontend/responsive-mode): *Check all widths*, per-component causes, *Preview fix*, *Send to AI*.
- **Result:** 5 of 6 widths broke before; after the fix, all ten measured widths fit.

## What happens

**The sweep.** The lobby fits at 1440px. *Check all widths* measures it at
320, 375, 414, 768, 1024 and 1440px: five of them scroll sideways, by anything
from 116px at 1024px wide to 820px at 320px. The only one that fits is the
desktop.

**The components.** Opening the 375px result shows the numbered causes. The
film takes the top three in turn: the party rail that sits beside the lobby in
a row that never wraps, the game grid's three fixed columns, and the
leaderboard table that will not go below 720px. Each card's *Preview fix* is
stacked live, and the spill shrinks with each one. With all three on, the
sideways scroll is down from 765px to 225px. That's most of it but not all of
it, which is why the page needs real breakpoints rather than three patches.

**The handoff.** *Send to AI* hands the report to Claude: each component, its
selector and the suggested fix. Claude edits `styles.css` so the
party rail goes underneath below 900px, the games wrap onto new rows, and the
leaderboard is allowed to shrink. There's a second breakpoint at 600px. The dev
server hot-reloads the stylesheet.

**Every width again.** *Check all widths* now measures ten widths, because it
tests one pixel either side of each new breakpoint (600/601, 900/901), where
layouts quietly break. All ten fit, and the sweep lands back
on 375px, where the workbench checks the fix against the report that was sent.

For the single-width version, from the drag to the Recheck, see [Drag until it
breaks](./drag-resize.md).

<MadeWithAgnt demo="resize-components">

Both width sweeps, the ranked causes, the stacked fix previews and all ten fitting widths came from agnt during the recording on a small game lobby made for the film. The stylesheet edits are scripted so the film runs the same way every time.

</MadeWithAgnt>
