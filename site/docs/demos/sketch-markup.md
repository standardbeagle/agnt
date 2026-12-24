---
id: sketch-markup
title: "Don't write the ticket. Mark it up."
description: Two numbered pins, a circle and an arrow on a live page become four corrections in the source, and each one is measured.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Don't write the ticket. Mark it up.

Sketch mode works on a finished page like a pen on a printout. Drop a numbered
pin, circle something, draw an arrow, and write a short note beside each mark.
agnt turns every mark into words: what it is, your note, and the element it
touches. Your coding assistant then knows exactly what to change.

<DemoVideo
  src="/video/sketch-markup.webm"
  poster="/img/sketch-markup-poster.webp"
  label="Demo: on a small theatre's season page, a red pin marks a typo in the title, a second pin a wrong price, a green ellipse circles a faint Book tickets button and a blue arrow moves a notice under the title. Claude reads the four marks, edits the page, and the title, price, button and notice are all corrected." />

*Narrated, 1:08. The Alder Playhouse is a small theatre page made for the film.*

**At a glance**

- **Problem:** Four small mistakes on a finished page, each tedious to describe.
- **Edge case:** Marks in three ink colours, plus two slips: one undone, one erased. Neither reaches the AI.
- **agnt features:** [sketch mode](/api/frontend/sketch-mode) pins, ellipse, arrow, text notes, ink colours, undo and the eraser.
- **Result:** Four marks, four corrections in the source, each checked on the reloaded page.

## What happens

**Pin it.** Open agnt's panel, pick Sketch, and choose red ink. Pin 1 goes on
the typo in the title and pin 2 on the wrong price. The pins number
themselves, and the note written beside a pin belongs to it.

**Circle and point.** In green, a double-click with the Ellipse tool circles
the button nobody notices. In blue, an arrow runs from the notice at the
bottom of the page to the space under the title.

**Slip, and fix the slip.** Undo takes back a stray arrow. The eraser, under
**More**, lifts off a box drawn earlier.

**Read.** Claude reads agnt's description of the sketch. Each mark names its
element, such as `pin 2 on span.price "$18" — note: "$24, not $18"`.

**Correct and check.** Claude edits `index.html` and `styles.css` and reloads.
The title is spelled right, the price reads $24, the button is larger and
green, and the notice sits under the title.

<MadeWithAgnt demo="sketch-markup">

The pins, ellipse, arrow, notes, undo, eraser, panel message and reload are all real on agnt's sketch canvas. Claude's side is scripted and applies prepared edits to the page's source.

</MadeWithAgnt>
