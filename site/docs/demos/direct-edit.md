---
id: direct-edit
title: "Drag it on the page. Get it in the source."
description: Fix two things by hand on a live page, a headline's weight in agnt's style editor and a photo's size with resize handles, and your coding assistant writes both into the stylesheet. agnt measures the reloaded page against what you dragged.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Drag it on the page. Get it in the source.

Some fixes are faster to make than to describe. Inspect lets you pick an
element on the live page and change it there: type a new value in agnt's
style editor, or drag the element's resize handles. The page changes as you
work. Typed values, resizes and moves wait together in one queue, with one
undo history, until you attach them. Then agnt hands them to your coding
assistant, which writes them into the source.

<DemoVideo
  src="/video/direct-edit.webm"
  poster="/img/direct-edit-poster.webp"
  label="Demo: on a tea shop page, Inspect selects the headline and agnt's style editor takes its font-weight from 800 to 400, live. The change is attached for later. Re-select picks the photo, and its corner handle is dragged while a live readout shows 416 × 272. On release the new size waits in the queue beside the headline change, and is attached. A note and both attached changes are sent from agnt's panel in one message. Claude's terminal shows the message, an edit to .plan-photo and one to .hero-title in styles.css, and a page reload. The reloaded photo measures 416 × 272 and the headline is font-weight 400, both from the source." />

*Narrated, 1:28. Kettle & Kiln is a small tea shop page made for the film.*

**At a glance**

- **Problem:** The page your coding assistant built has a headline that is too heavy and a photo that is too small for its card.
- **Edge case:** The fix is quicker to do by hand than to put into words, and the photo's size should land on the page's own size tokens.
- **agnt features:** Inspect (in the panel's composer bar, or <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>I</kbd>), agnt's style editor, resize handles with a live size readout and snapping, **Attach Changes**, and the panel's **Send**. Reference: [the floating indicator](/api/frontend/indicator).
- **Result:** Both changes reach Claude through `agnt run`, land in their rules in `styles.css`, and the reloaded page measures what you dragged: 416 × 272.

## What happens

**Result first (0:00).** The film opens on the finished page with the lighter
headline and larger photo, then goes back to the start: the headline is too
heavy for the brand, and the photo is too small for its card.

**Pick the headline (0:11).** In agnt's
panel, pick **Inspect**, and click the headline. agnt's style
editor opens on the element's real styles.

**Edit a style live (0:21).** The headline's `font-weight` goes from 800 to
400 in the style editor. The page changes as you type.

**Attach, re-select, resize (0:28).** **Attach Changes** keeps the weight
change for later. **Re-select** moves Inspect to the photo, and agnt draws
resize handles around it. Dragging the bottom-right corner shows the size as
you go, snapped to the page's own size tokens and a 4px grid: the readout
settles on **416 × 272**, the stylesheet's `--media-lg` width.

**Queued on release (0:45).** When you let go, nothing is sent yet: the new
size waits in the same queue as the headline change, with the same undo.
**Attach Changes** lists what is waiting, width and height with their old and
new values, and **Attach** hands it over.

**Send both (0:53).** Both changes are attached in agnt's panel. You add one
line, *Make the lighter headline permanent.*, and send them in one message.

**Into the source (1:04).** Claude's terminal shows the message as it
arrived, the resize marked as one. For each element it finds it in `index.html`, writes the new
values into its rule in `styles.css` (`.plan-photo` width 236px → 416px,
height 148px → 272px; `.hero-title` font-weight 800 → 400), then reloads the
page through `proxy exec`.

**Measured (1:13).** The reloaded page is built from the source alone, with
no preview override left. The photo measures exactly the size you dragged,
416 × 272, and the headline is font-weight 400.

Every on-page design tool, and what your assistant receives, is described in [On-page design](../features/on-page-design.md).

<MadeWithAgnt demo="direct-edit">

The Inspect clicks, typed weight, resize drag, live readout, queue and delivery through `agnt run` are all real. Claude is a scripted stand-in that parses agnt's message, updates `styles.css` and reloads the page.

</MadeWithAgnt>
