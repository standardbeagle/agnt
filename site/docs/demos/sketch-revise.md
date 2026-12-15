---
id: sketch-revise
title: "Not where you drew it? Send it back."
description: A build from a sketch comes out in the wrong place. agnt measures the miss, Edit sketch brings the drawing back, and the next build passes the same check.
---

import DemoVideo from '@site/src/components/DemoVideo';

# Not where you drew it? Send it back.

The first build from a sketch is not always right. agnt lays your drawing back
over the page after a reload and measures every box against what was built.
When something missed, **Edit sketch** reopens the same drawing, so you add a
note and send it again instead of starting over.

<DemoVideo
  src="/video/sketch-revise.webm"
  poster="/img/sketch-revise-poster.webp"
  label="Demo: on a greenhouse control screen two boxes are drawn side by side, Watering today and Alerts. The first build stacks them, and agnt's check reads Nothing here yet in the Alerts box. The sketch is reopened, a note is added, Claude fixes a breakpoint, and the same check finds both panels where they were drawn." />

*Narrated, 1:00. Fernhill is an invented greenhouse, written for this video.*

**At a glance**

- **Problem:** The AI built your sketch, but not where you drew it.
- **Edge case:** The layout is only wrong at your window width: two columns that start at 1400px in a 1280px window.
- **agnt features:** [sketch mode](/api/frontend/sketch-mode) labels, Compare with sketch, Edit sketch, and Edit on the sketch in the panel.
- **Result:** The Alerts box goes from *Nothing here yet* to within 6px of the drawing.

## What happens

**Draw.** Two labelled boxes go down side by side: a wide one for watering and
a narrow one for alerts.

**Edit before sending.** One label was forgotten. **Edit** on the sketch in
agnt's panel reopens it, and attaching it again replaces the old version. The
panel still holds one sketch.

**Build, and miss.** Claude builds both panels. On reload agnt lays the sketch
over the page: the watering panel is hundreds of pixels too wide, and the
Alerts box says **≠ Nothing here yet**.

**Send it back.** **Edit sketch** on the compare bar brings the drawing back.
Add a note, *side by side*, and send it again.

**Fix the cause.** Claude checks the live page: the window is 1280px wide, and
the two columns only start at 1400px. It changes that one number. The same
check now finds both panels where they were drawn.

## How it's made

The scripted demo engine records the take against the real stack. Claude's side
is scripted, and its first build contains the mistake on purpose: the
stylesheet really stacks the panels at this width. Both verdicts are agnt's own
measurements (`__devtool_sketch.compareInfo()`). The take throws if the first
check does not fail, if the panel ever holds more than one sketch, or if either
panel ends more than 6px from its box. `make demo NAME=sketch-revise`
re-records it.
