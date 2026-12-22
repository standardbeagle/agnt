---
id: drag-resize
title: "Drag until it breaks"
description: Pull the responsive workbench's edge from desktop to phone width and watch the overflow spill out of the device, preview a fix per cause, hand the report to your coding assistant, then Recheck at the same width until the spill is zero.
---

import DemoVideo from '@site/src/components/DemoVideo';

# Drag until it breaks

Your AI coding assistant built a game lobby on a wide desktop screen. Will it
work on a phone? agnt wraps your AI coding tools and gives them an augmented
view of the browser. Grab the edge of the live page and pull: agnt's responsive mode measures the page on
every frame of the drag and draws what no longer fits as a hatched spill
growing out of the device edge. When you let go it names the root causes,
numbered, with the pixels each one costs and the fix for each. One click hands
the report to your coding assistant, and **Recheck** measures again at the
same width.

<DemoVideo
  src="/video/drag-resize.webm"
  poster="/img/drag-resize-poster.webp"
  label="Demo: the Orbit Arcade game lobby is dragged from 1440px to 375px in responsive mode; a hatched spill grows to 765px past the device edge, six numbered causes appear with their fixes, one is previewed live, Send to AI hands the report over, the coding assistant edits the stylesheet, and Recheck at 375px retracts the spill to zero." />

**At a glance**

- **Problem:** A game lobby built on a desktop. Will it work on a phone?
- **Edge case:** A 375px phone: the page is still 1140px wide.
- **agnt features:** [responsive mode](/api/frontend/responsive-mode): live drag, numbered root causes, *Preview fix*, *Send to AI*, **Recheck**.
- **Result:** Two breakpoints. **Recheck** at 375px: sideways scroll 765 → 0px.

## What happens

**The drag.** Orbit Arcade, a game lobby built at desktop width, fits at
1440px. One continuous pull on the frame's edge handle takes it to 375px. The
hatched spill grows past the device edge as the layout stops fitting.

**The diagnosis.** At 375px the page is 1140px wide: 765px of sideways
scroll. The workbench names six numbered causes, each with the pixels it
costs, and the equation under the meter adds them (plus any unexplained
remainder) up to the headline. The top three are the party rail row that
never wraps, the game grid's fixed 260px columns, and the leaderboard table's
`min-width: 720px`.

**Preview fix.** Each cause card carries its fix inline. Turning on *Preview
fix* applies that cause's relaxation to the live page, and the spill shrinks
by exactly that cause's share. Nothing in the DOM is changed.

**The handoff.** *Send to AI* ships the width, the page width and every
cause. The coding assistant reads it with 
`proxylog {types:["responsive_request"]}` (selectors and measurements, not a
screenshot) and edits `styles.css`: `min-width: 0` on the main column, an
auto-fill game grid, no table minimum, and breakpoints at 900px and 600px. The
dev server hot-reloads the stylesheet.

**Recheck.** *Recheck 375px* measures again at the width that was sent. The
spill retracts to zero and the headline reads *Fixed · 375px viewport ·
sideways scroll 765 → 0px*. A second drag out to 1024px and back fits at every
stop.

## How it's made

Recorded by the scripted demo engine against the real agnt stack. The drag is
real mouse input on the workbench's handle. The page is a fresh copy of
`site/screenshots/showcase/orbit-arcade` for every take, and the coding
assistant's edit is a real write to that copy's stylesheet. Every number the
narration says is checked against the live measurement, and the take fails if
one does not hold. `make demo NAME=drag-resize` re-records it.

For the whole breakpoint ladder, component by component, see [Every width,
measured live](./resize-components.md).
