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

*Narrated, 0:57. Tidepool Finance is a small finance app made for the film.*

**At a glance**

- **Problem:** The Goals panel is empty, and describing what belongs there in words is slow and lossy.
- **Edge case:** A layout you can draw faster than you can explain.
- **agnt features:** [sketch mode](/api/frontend/sketch-mode), agnt's panel, the sketch ghost and its measurements.
- **Result:** Three circles become three goal rings, each measured Δ3px from where you drew it.

## What happens

**Draw (0:00).** Ink is on screen from the first frame, while the voice sets
the scene: your coding assistant is building this finance app, and the Goals
panel is still empty. You draw three
freehand loops in the empty Goals panel, and agnt snaps each closed loop to a
clean ellipse. While you draw, a target tag shows what the shape will mean
("New area · below the Goals heading"). Then you write a note in the
handwriting face: *rings · $ saved · on track?*

**Send (0:17).** Done puts the sketch into agnt's panel as a chip with a
thumbnail and the label text. You add one line, *Turn these into my savings
goals.*, and send it.

**Elements, not pixels (0:24).** The assistant reads the panel message from
the proxy log. agnt's digest describes the sketch as a row of three equal
shapes, with their sizes and gaps, plus the note. One `proxy exec` confirms that the
element under all three circles is `div#goals-empty`, and agnt's indicator
shows the assistant looking at it.

**Build (0:32).** `GET /api/goals` through the proxy returns three goals. The
assistant writes `goals.js` and `goals.css`, with one ring per goal sized to
the drawn circles, and swaps the empty state for `#goal-list` in
`index.html`.

**Measured in place (0:39).** On the reload, agnt redraws the sketch as a
dashed ghost over the page and measures every circle against the live DOM:
**✓ Built here · Δ3px** three times, while the rings fill to 77%, 75% and
35%. agnt's own Compare toggle then shows the sketch, and then the build.

<MadeWithAgnt demo="live-sketch">

The freehand loops are real pointer input on agnt's sketch canvas, and the panel message, sketch digest, API call and ghost measurements all came from agnt during the recording. The source edits are scripted so the film runs the same way every time.

</MadeWithAgnt>
