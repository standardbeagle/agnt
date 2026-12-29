---
id: sketch-revise
title: "Not where you drew it? Send it back."
description: A build from a sketch comes out in the wrong place. agnt measures the miss, Edit sketch brings the drawing back, and the next build passes the same check.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Not where you drew it? Send it back.

The first build from a sketch is not always right. agnt lays your drawing back
over the page after a reload and measures every box against what was built.
When something missed, **Edit sketch** reopens the same drawing, so you add a
note and send it again instead of starting over.

<DemoVideo
  src="/video/sketch-revise.webm"
  poster="/img/sketch-revise-poster.webp"
  label="Demo: on a greenhouse control screen two boxes are drawn side by side, Watering today and Alerts. The first build stacks them, and agnt's check reads Nothing here yet in the Alerts box. The sketch is reopened, a note is added, Claude fixes a breakpoint, and the same check finds both panels where they were drawn." />

*Narrated, 1:49. Fernhill is a small greenhouse control screen made for the film.*

**At a glance**

- **Problem:** The AI built your sketch, but not where you drew it.
- **Edge case:** The layout is only wrong at your window width: two columns that start at 1400px in a 1280px window.
- **agnt features:** [sketch mode](/api/frontend/sketch-mode) labels, Compare with sketch, Edit sketch, and Edit on the sketch in the panel.
- **Result:** The Alerts box goes from *Nothing here yet* to *Built here · Δ2px*.

## What happens

**The miss.** The film opens on the first build, with your sketch laid over it.
There are two panels, and they aren't where you drew them.

**Draw.** Then it goes back to the greenhouse screen, with a big empty space in
the middle. Two boxes go down side by side: a wide one for watering and a
narrow one for alerts.

**Edit before sending.** You never labeled the second box. **Edit** on the sketch
in agnt's panel opens it up again, you add the label, and attaching it replaces
the old version. The panel still holds one sketch.

**Build, and miss.** Claude builds both panels. On the reload agnt lays the
sketch back over the page and measures. The watering panel is 405px too wide,
so the alerts got pushed down underneath, and the box you left for them says
**≠ Nothing here yet**.

**Send it back.** **Edit sketch** on the compare bar brings the drawing back, just
as you left it. You write *side by side* on it and send it again.

**Fix the cause.** Claude measures the live page. The window is 1280px wide, and
the two columns only start at 1400px, so that's one number to change. Then the
same check runs again: the watering panel is at Δ0px and the alerts at Δ2px.

<MadeWithAgnt demo="sketch-revise">

Both sketch comparisons came from agnt's own measurements against the live page, and the first stylesheet really stacks the panels at 1280px. Claude's side is scripted, with that breakpoint mistake included on purpose in the first build.

</MadeWithAgnt>
