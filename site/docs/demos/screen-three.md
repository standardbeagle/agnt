---
id: screen-three
title: "Straight to screen three"
description: A promo code box is dead on screen 3 of a booking. agnt replays your clicks, so Claude is back after every fix and checks all 25 controls.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Straight to screen three

Some bugs sit deep in a flow. There is no link to the broken screen, so every
fix you try means filling in the first screens again, only to find out it
didn't work. agnt records the clicks you make on the page. Your AI can read
them, play them back after a reload, and be on the broken screen again in less
than a second.

<DemoVideo
  src="/video/screen-three.webm"
  poster="/img/screen-three-poster.webp"
  label="Demo: a bug report says the promo code box is dead on step 3 of a six-step ferry booking. Six copies of the booking are clicked through by hand, over and over, with three fixes that don't help. Then the booking is walked once more through agnt. Claude plays the recorded clicks back, finds that the closed help chat covers the box, and fixes it. It then checks all 25 controls on the screen and runs agnt's accessibility audit, fixes four more faults, and checks everything again: 25 of 25 work and the audit finds nothing." />

*Narrated. The target app is Tidewell Ferries, a booking flow written for the video ([`app/`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/screen-three/app)).*

**At a glance**

- **Situation:** A control is dead on screen 3 of 6, and every reload starts at screen 1.
- **agnt features:** the recorded interactions, `proxy` navigation, `diagnose click`, `proxy exec` and the [accessibility audit](./audit-accessibility.md).
- **Result:** 64 trips and 594 clicks by hand, with the box still dead. Then 6 trips without a click, 5 faults fixed, and 25 of 25 controls working.

## What happens

1. **By hand.** Six frames show the bug as reported, three plausible fixes, and two other routes through the booking. Each trip takes up to eight clicks and a number plate. The box is dead every time.
2. **One last walk.** The same booking runs through agnt's proxy, which records the eight clicks and the number plate. Claude reads them, reloads the page and plays them back. The six trips took 0.21 to 0.23 seconds each, not counting the reload.
3. **The cause.** `diagnose click` on the box answers *obstructed*: the click lands on the help chat. It is closed and invisible, but still lies over the box. Hiding it properly fixes the bug, and the code takes 15% off.
4. **Everything else on the screen.** Claude tries all 25 controls and compares each result with what it should be. 23 work. Breakfasts go below zero, and the dog is still charged for after it is switched off.
5. **The accessibility audit.** The wake-up slider has no name, and the small print is too pale in 12 places. Grade D.
6. **Fix, go back, check.** Claude fixes the breakfasts, then the dog, then the slider and the small print, and returns to screen 3 each time. At the end 25 of 25 controls work and the audit finds nothing.

## Limits

- Playing clicks back works when the page starts from the same state each time. A flow that needs a fresh login or a one-time code needs more than the clicks. For repeatable tests of a whole flow, see [replay testing](../features/replay-testing.md).
- `__devtool.clickElement` presses an element even when something covers it. To find a dead control, look at what is on top first, as `diagnose click` does and as this film's checks do.

<MadeWithAgnt demo="screen-three">

- The trips by hand are played by a script, faster than a person could click, and the counters count them as they happen. All three failed fixes are really applied to the copy in their frame.
- The recorded clicks, the diagnosis, the 25 checks and the audit all go through agnt during the recording. The take throws unless a trip takes less than a second, exactly two controls fail at first, and the last round is clean.
- Claude's side is scripted: the list of 25 checks ([`checks.mjs`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/screen-three/checks.mjs)) and the edits ([`fixes.mjs`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/screen-three/fixes.mjs)) were written in advance.
- The green ticks and red crosses are drawn by the film, from the result of each check.

</MadeWithAgnt>
