---
id: drag-resize
title: "Drag until it breaks"
description: Pull the responsive workbench's edge from desktop to phone width and watch the overflow spill out of the device, preview a fix per cause, hand the report to your coding assistant, then Recheck at the same width until the spill is zero.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Drag until it breaks

Your AI coding assistant built a game lobby on a wide desktop screen. Will it
work on a phone? agnt wraps your AI coding tools and gives them an augmented
view of the browser. Grab the edge of the live page and pull: agnt's responsive mode measures the page on
every frame of the drag and draws what no longer fits as a striped spill
growing out of the device edge. When you let go it names the root causes,
numbered, with the pixels each one costs and the fix for each. One click hands
the report to your coding assistant, and **Recheck** measures again at the
same width.

<DemoVideo
  src="/video/drag-resize.webm"
  poster="/img/drag-resize-poster.webp"
  label="Demo: the Orbit Arcade game lobby is dragged from 1440px to 375px in responsive mode; a striped spill grows to 765px past the device edge, six numbered causes appear with their fixes, one is previewed live, Send to AI hands the report over, the coding assistant edits the stylesheet, and Recheck at 375px retracts the spill to zero." />

*Narrated, 1:45. Orbit Arcade is a small game lobby made for the film.*

**At a glance**

- **Problem:** A game lobby built on a desktop. Will it work on a phone?
- **Edge case:** A 375px phone: the page is still 1140px wide.
- **agnt features:** [responsive mode](/api/frontend/responsive-mode): live drag, numbered root causes, *Preview fix*, *Send to AI*, **Recheck**.
- **Result:** Two breakpoints. **Recheck** at 375px: sideways scroll 765 → 0px.

## What happens

**The drag.** Orbit Arcade, a game lobby built at desktop width, fits at
1440px. You grab the handle on the frame's edge and pull it in to 375px, about as
wide as a phone. The striped area grows past the device edge as you go, and
that's everything a phone couldn't show you.

**The diagnosis.** At 375px the page is 1140px wide: 765px of sideways
scroll. The workbench names six numbered causes, each with the pixels it
costs, and the equation under the meter adds them (plus any unexplained
remainder) up to the headline. The top three are the party rail row that
never wraps, the game grid's fixed 260px columns, and the leaderboard table's
`min-width: 720px`.

**Preview fix.** Each cause card comes with a suggested fix, and you can try it
before anybody touches the code. Turning on *Preview fix* for the party rail
takes the sideways scroll from 765px to 485px, which is the 280px that agnt
said it would save. The film turns it off again before sending the report, so
Claude gets the page as it is.

**The handoff.** *Send to AI* ships the width, the page width and every
cause. Claude reads it with
`proxylog {types:["responsive_request"]}` (selectors and measurements, not a
screenshot) and edits `styles.css`: `min-width: 0` on the main column, an
auto-fill game grid, no table minimum, and breakpoints at 900px and 600px. The
dev server hot-reloads the stylesheet.

**Recheck.** *Recheck 375px* measures again at the width that was sent. The
spill retracts to zero and the headline reads *Fixed · 375px viewport ·
sideways scroll 765 → 0px*. Then you drag it out to 1024px and back again, just
to be sure, and it fits at both.

For the whole breakpoint ladder, component by component, see [Every width,
measured live](./resize-components.md).

<MadeWithAgnt demo="drag-resize">

The drag on the responsive handle, every overflow measurement, the live fix preview and the Recheck came from agnt during the recording on a small game lobby made for the film. The stylesheet edits are scripted so the film runs the same way every time.

</MadeWithAgnt>
