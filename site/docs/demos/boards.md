---
id: boards
title: "New page, new room, new button"
description: Wireframe a new page in your app's own layout, make room on a live page and draw what goes there, sketch a button into an open mega menu, and your AI builds all three into the source.
---

import DemoVideo from '@site/src/components/DemoVideo';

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

*Narrated, 1:33. The target app is the Lumen Studio launch page with a Shop mega menu added for the video ([`seed.mjs`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/boards/seed.mjs)).*

**At a glance**

- **Situation:** The launch page's Pre-order button has no checkout behind it, the page needs reviews, and the Shop menu needs a Compare lamps button.
- **agnt features:** [sketch mode](/api/frontend/sketch-mode) on the live page: **New page in this layout**, **Make room**, stencils and labelled boxes, sketching inside an open menu, attaching sketches to the AI, and **Compare with sketch** after the rebuild.
- **Result:** Three changes drawn on the running app arrive as one message and come back built.

## What happens

**Context (0:00).** The video opens on the finished page and says what agnt is.

**A new page in the app's layout (0:09).** Pre-order has no checkout yet. In
sketch mode, **New page in this layout** keeps the app's header, menu and
footer and empties the content area, as a preview only. The checkout is drawn
in it: payment fields on the left, the order summary and its button on the
right.

**Make room (0:27).** On the launch page the reviews belong above the
features. **Make room** drags the features section down; the page reflows and
a real 300px gap opens, marked *New space · 300px*. A heading and three quote
cards are drawn in it, each labelled.

**Sketch in the menu (0:47).** The Shop mega menu is opened, and a box labelled
*Compare lamps* is drawn into its footer.

**Send (1:00).** Claude receives each sketch as a picture and a plain
description: a new page in this app's layout, the section to move and what
fills the gap above it, and the new button in the menu. It builds the checkout
in the app's layout, adds the reviews above the features, and puts the button
in the menu.

**Built (1:17).** After the reload the reviews sit where the room was made.
agnt's **Compare with sketch** bar notes that one box was drawn in a part of
the page that is closed now (the menu) instead of drawing it over the page.
Pre-order opens the checkout, and the Shop menu has the built button.

## Honest about the take

- Everything agnt does is real: the previews, the descriptions sent, and the
  compare bar. Claude's side is scripted: its source edits land in the
  demo's working copy, and the take throws unless each change is in the
  rebuilt page.
- The previews never edit your files. Closing the sketch puts the page back.
