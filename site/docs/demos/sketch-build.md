---
id: sketch-build
title: "Sketch it on your app. Get it built."
description: Three labeled boxes drawn over a pricing TODO on a live launch page become three pricing cards in the source, and agnt measures every card against its box.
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
  label="Demo: on the Lumenfold launch page, three boxes labeled Fold One $289, Fold Pro $389 featured and Studio Kit $689 are drawn over a pricing TODO and sent through agnt's panel. The assistant replaces the TODO with three pricing cards from the catalog API, and on reload agnt ghosts the sketch over the cards: each one reads Built here, and all three are within 6px of the box that was drawn." />

*Narrated, 1:43. Lumenfold is a small desk lamp launch page made for the film.*

**At a glance**

- **Problem:** Pricing is still a TODO on a live launch page.
- **Edge case:** Building a new section from a rough wireframe, in the page's own classes.
- **agnt features:** [sketch mode](/api/frontend/sketch-mode) with labels, agnt's panel, the sketch ghost and its measurements.
- **Result:** Three boxes become three pricing cards in the source, measured Δ0px, Δ3px and Δ5px from the boxes you drew.

## What happens

**Result first (0:00).** The film opens on the finished pricing cards, with
agnt's *Built here* tags still over them.

**Earlier (0:05).** Then it goes back to what was there before, which is one
line of text: *TODO: pricing tiers (waiting on final numbers from finance)*.

**Draw and label (0:20).** You open agnt's panel and pick Sketch. Three boxes go
down over the TODO. They snap to the page and to each other, so you don't need
a steady hand. Then you type what goes in each one: *Fold One $289*, *Fold Pro
$389 featured* and *Studio Kit $689*.

**Send (0:46).** **Attach sketch** puts the drawing into the panel. You add one
line, *Build these pricing cards from the catalog.*, and send it to Claude.

**Read (0:53).** Claude reads agnt's description: a row of three equal boxes,
with their sizes and gaps, plus your labels. One `proxy exec` finds the element
under all three boxes, `div.todo`, so that's where the cards have to go. `GET
/api/catalog` supplies what you get with each lamp.

**Build (1:05).** The TODO comes out of `index.html`, and a `.tiers` grid of
three `.tier` cards goes in. The names and prices come from your labels, the
card you labeled as featured is the one that stands out, and the row height
comes from the boxes.

**Measure (1:16).** On the reload, agnt lays the sketch back over the page and
checks each card against its box. All three say **✓ Built here**, at Δ0px, Δ3px
and Δ5px.

<MadeWithAgnt demo="sketch-build">

The boxes and labels are real input on agnt's sketch canvas, and the panel message, catalog API call, reload and ghost measurements all came from agnt during the recording. The source edits are scripted so the film runs the same way every time.

</MadeWithAgnt>
