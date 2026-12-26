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
  label="Demo: on a small theater's season page, a red pin marks a typo in the title, a second pin a wrong price, a green ellipse circles a faint Book tickets button and a blue arrow moves a notice under the title. Claude reads the four marks, edits the page, and the title, price, button and notice are all corrected." />

*Narrated, 1:54. The Alder Playhouse is a small theater page made for the film.*

**At a glance**

- **Problem:** Four small mistakes on a finished page, each tedious to describe.
- **Edge case:** Marks in three ink colors, plus two slips: one undone, one erased. Neither reaches the AI.
- **agnt features:** [sketch mode](/api/frontend/sketch-mode) pins, ellipse, arrow, text notes, ink colors, undo and the eraser.
- **Result:** Four marks, four corrections in the source, each checked on the reloaded page.

## What happens

**The page, already marked up.** The film opens on the finished sketch, then
goes back to the clean page. It's almost ready to go, with four things left to
fix.

**Pin it.** You open agnt's panel, pick Sketch, and choose red ink. Pin 1 goes on
the typo in the title and pin 2 on the wrong price. The pins number
themselves, and the note you write beside a pin belongs to it: *should be:
season*, and *$24, not $18*.

**Circle and point.** In green, a double-click with the Ellipse tool circles
the Book tickets button, which you can hardly see. In blue, an arrow runs from
the notice at the bottom of the page to the space under the title.

**Slip, and fix the slip.** A stray box and a stray arrow go down by mistake.
Undo takes back the arrow, because it was the last thing drawn. The eraser,
under **More**, lifts off the box.

**Send.** You attach the sketch and send it without typing a message, because
the marks already say it all.

**Read.** Claude reads agnt's description of the sketch. Each mark names its
element, such as `pin 2 on span.price "$18" — note: "$24, not $18"`. The two
slips aren't in there.

**Correct and check.** Claude edits `index.html` and `styles.css` and reloads.
The title is spelled right, the price reads $24, the button is green and has
grown from 122 × 46 to 177 × 65, and the notice sits under the title.

<MadeWithAgnt demo="sketch-markup">

The pins, ellipse, arrow, notes, undo, eraser, panel message and reload are all real on agnt's sketch canvas. Claude's side is scripted and applies prepared edits to the page's source.

</MadeWithAgnt>
