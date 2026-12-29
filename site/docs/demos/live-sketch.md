---
id: live-sketch
title: "Draw it, don't describe it"
description: Three circles scribbled on an empty Goals panel in a running finance app reach the coding assistant as elements, not pixels, and come back as three goal rings that agnt measures against the sketch.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Draw it, don't describe it

The slowest and most lossy part of working on a UI with a coding assistant
is describing what you mean ("three rings, in that empty box, no, the left
one"). Sketch mode skips the description. You draw on the running app, and
the assistant gets the drawing, your note and the page elements under it.

<DemoVideo
  src="/video/live-sketch.webm"
  poster="/img/live-sketch-poster.webp"
  label="Demo: on the Tidepool Finance dashboard, three freehand circles and a scribbled note are drawn in the empty Goals panel and sent through agnt's panel. The assistant reads them as a row of three circles inside #goals-empty, builds one progress ring per goal from the app's API, and on reload agnt ghosts the sketch over the page: each ring is marked Built here, within a few pixels." />

*Narrated, 1:38. Tidepool Finance is a small finance app made for the film.*

**At a glance**

- **Problem:** The Goals panel is empty, and describing what belongs there in words is slow and lossy.
- **Edge case:** A layout you can draw faster than you can explain.
- **agnt features:** [sketch mode](/api/frontend/sketch-mode), agnt's panel, the sketch ghost and its measurements.
- **Result:** Three circles become three goal rings, each measured Δ3px from where you drew it.

## What happens

**The empty panel (0:00).** Your coding assistant is building this finance
app, and the Goals panel still says *No goals yet.* You know you want a row of
rings that fill up as the money comes in. You could write all of that down, or
you could just draw it.

**Draw (0:19).** Three freehand loops go into the empty panel, and agnt turns
each one into a proper circle, so nobody sees how wobbly they were. A tag shows
where the new shape belongs: *New area · inside Goals (div#goals-empty)*. Then
you scribble a note underneath: *rings · $ saved · on track?*

**Send (0:38).** **Attach sketch** puts the drawing into agnt's panel, with a
thumbnail and your note. You add one line, *Turn these into my savings goals.*,
and send it to Claude.

**Elements, not pixels (0:45).** Claude reads the panel message from the proxy
log. agnt describes the sketch as a row of three equal circles, with their
sizes and gaps, plus your note. One `proxy exec` confirms that the element
under all three is `div#goals-empty`, and agnt's indicator shows Claude looking
at it.

**Build (0:57).** `GET /api/goals` through the proxy returns three goals.
Claude writes `goals.js` and `goals.css`, with one ring per goal, sized to the
circles you drew, and swaps the empty state for `#goal-list` in `index.html`.

**Measured in place (1:11).** When the page reloads, agnt lays your sketch back
over the top and measures every circle against the live page: **✓ Built here ·
Δ3px**, three times. Then the sketch goes away and you get a look at each ring:
the sea kayak at 77%, the six-month cushion at 75%, and Lisbon in spring at 35%.

<MadeWithAgnt demo="live-sketch">

The freehand loops are real pointer input on agnt's sketch canvas, and the panel message, sketch digest, API call and ghost measurements all came from agnt during the recording. The source edits are scripted so the film runs the same way every time.

</MadeWithAgnt>
