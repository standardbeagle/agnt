---
id: sketch-build
title: "Sketch it on your app. Get it built."
description: Three labelled boxes drawn over a pricing TODO on a live launch page become three pricing cards in the source, and agnt measures every card against its box.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Sketch it on your app. Get it built.

Sketch mode is not only for marking up bugs. It can also wireframe new UI.
Draw the boxes where the section should go and label them. The boxes snap to
the page and to each other, and each label binds to its box. Send the sketch,
and your coding assistant builds the section in the page's own classes.
agnt then checks that every piece landed where you drew it.

<DemoVideo
  src="/video/sketch-build.webm"
  poster="/img/sketch-build-poster.webp"
  label="Demo: on the Lumenfold launch page, three boxes labelled Fold One $289, Fold Pro $389 featured and Studio Kit $689 are drawn over a dashed pricing TODO and sent through agnt's panel. The assistant replaces the TODO with three pricing cards from the catalog API, and on reload agnt ghosts the sketch over the cards: Built here, Δ0px, for each one." />

*Narrated, 0:59. Lumen Studio is a small launch page made for the film.*

**At a glance**

- **Problem:** Pricing is still a TODO on a live launch page.
- **Edge case:** Building a new section from a rough wireframe, in the page's own classes.
- **agnt features:** [sketch mode](/api/frontend/sketch-mode) with labels, agnt's panel, the sketch ghost and its measurements.
- **Result:** Three boxes become three pricing cards in the source, each measured Δ0px from its box.

## What happens

**Result first (0:00).** The film opens on the finished pricing cards with
agnt's verdict tags over them, then goes back to the start: Pricing is a dashed
*TODO: pricing tiers* box.

**Draw and label (0:01).** Open agnt's panel and pick Sketch. Three boxes go
down over the TODO, each snapping to its edges and to the gap beside the
previous box, with a live size readout and a target tag. Then a label goes in
each box: *Fold One $289*, *Fold Pro $389 featured* and *Studio Kit $689*.

**Send (0:25).** Done attaches the sketch. You add one line, *Build these
pricing cards from the catalog.*, and send it.

**Read (0:29).** The assistant reads agnt's digest: a row of 3 equal boxes,
with their sizes and gaps, plus the labels. One `proxy exec` finds the element
under all three boxes, `div.todo`, which becomes the only valid insertion
point. `GET /api/catalog` supplies each tier's features.

**Build and measure (0:36).** The TODO is replaced in `index.html` by a
`.tiers` grid of three `.tier` cards. The names and prices come from the
labels, the featured card is the one that was labelled featured, and the row
height comes from the drawn boxes. On the reload, agnt ghosts the sketch
back over the page and measures each box against the live DOM:
**✓ Built here · Δ0px**, three times.

<MadeWithAgnt demo="sketch-build">

The boxes and labels are real input on agnt's sketch canvas, and the panel message, catalog API call, reload and ghost measurements all came from agnt during the recording. The source edits are scripted so the film runs the same way every time.

</MadeWithAgnt>
