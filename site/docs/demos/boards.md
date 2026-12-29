---
id: boards
title: "New page, new room, new button"
description: Wireframe a new page in your app's own layout, make room on a live page and draw what goes there, sketch a button into an open mega menu, and your AI builds all three into the source.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# New page, new room, new button

agnt's sketch mode draws on top of your running app, not on a blank canvas.
A new page starts from your app's own layout. An existing page can make room
for a new section where you want it. A menu stays open while you sketch the
button it is missing. Your AI coding assistant gets each sketch as a picture
and a plain description, and builds it into the source.

<DemoVideo
  src="/video/boards.webm"
  poster="/img/boards-poster.webp"
  label="Demo: on a lamp maker's launch page, sketch mode's New page in this layout keeps the header, menu and footer and empties the content area, and a checkout is drawn in it; Make room drags the features section down to open a 300px gap and a reviews heading and three quote cards are drawn there; the Shop mega menu is opened and a Compare lamps button is sketched into it. The sketches are sent to Claude, which builds all three; after the reload the reviews sit in the new space, Pre-order opens the checkout in the app's layout, and the Shop menu has the built Compare lamps button." />

*Narrated, 2:37. The app is a small lamp shop launch page made for the film.*

**At a glance**

- **Situation:** The launch page's Pre-order button has no checkout behind it, the page needs reviews, and the Shop menu needs a Compare lamps button.
- **agnt features:** [sketch mode](/api/frontend/sketch-mode) on the live page: **New page in this layout**, **Make room**, labeled boxes, sketching inside an open menu, attaching sketches to the AI, and the compare bar after the rebuild.
- **Result:** Three changes drawn on the running app arrive as one message and come back built.

## What happens

**The reviews (0:00).** The film opens on the finished reviews, on the launch
page they were sketched on.

**A little earlier (0:06).** Then it goes back to the shop before any of that.
There's no checkout behind Pre-order, there aren't any reviews, and the Shop
menu could do with a button for comparing lamps.

**A new page in the app's layout (0:22).** You open sketch mode and pick **New
page in this layout**. It keeps the shop's own header, menu and footer and
clears out the middle. That's only a preview, so nothing has been deleted. The
checkout is drawn in there: payment on the left, and the order summary on the
right with a button at the bottom.

**Make room (0:50).** The reviews ought to go right above the features, but
there isn't any space there. So you pick **Make room** and drag the features
down, and the page really does move out of the way: a gap opens, marked *New
space · 300px*. A heading and three quote cards go in it, each card labeled
with who said it.

**Sketch in the menu (1:21).** The last one is a button you'd only see with the
Shop menu open. So you open the menu, it stays open while you draw, and a box
labeled *Compare lamps* goes in at the bottom.

**Send (1:38).** All three sketches go to Claude in one message. It gets a
picture of each one and a plain description: a new page in this app's layout,
the section to move and what fills the gap above it, and the new button in the
menu.

**Build (1:56).** The checkout gets its own page with the header and footer the
shop already had, the reviews go in above the features, the button goes in the
menu, and Pre-order finally goes somewhere.

**Built (2:10).** After the reload the reviews sit right in the gap you opened
up for them. agnt's compare bar notes that one box was drawn in a part of the
page that is closed now (the menu), instead of drawing it over the page.
Pre-order opens the checkout, and Compare lamps is in the Shop menu there too.
The sketch previews never edit your files; closing the sketch puts the page
back.

<MadeWithAgnt demo="boards">

Everything agnt does on screen, including the live previews, the descriptions sent and the compare bar, is real. Claude's side is scripted and applies prepared edits to the page's source.

</MadeWithAgnt>
