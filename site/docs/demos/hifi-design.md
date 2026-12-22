---
id: hifi-design
title: "Design it with your AI, in the browser."
description: A saved wireframe switches to hi-fi and becomes a finished page, with your own picture, a component and a working link. Then you ask Claude for your brand look.
---

import DemoVideo from '@site/src/components/DemoVideo';

# Design it with your AI, in the browser.

The [design board](/api/frontend/boards) goes further than a wireframe. Make a
block into a component and reuse it, link pages together and click through them,
and switch the same board to a finished look. The board is a file in your
project, so you can also ask your coding assistant to change it.

<DemoVideo
  src="/video/hifi-design.webm"
  poster="/img/hifi-design-poster.webp"
  label="Demo: on agnt's design board a saved wireframe of a ferry timetable is switched to hi-fi. A harbour picture is uploaded, one crossing becomes a component with two copies, and a card is linked to the Seats page and clicked through in Play. The user asks Claude for navy and coral, the title on the picture and a stronger button, and the open board becomes a finished page." />

*Narrated, 1:02. Skerry Line is an invented ferry company, written for this video.*

**At a glance**

- **Problem:** Agreeing on a look before anyone writes code.
- **Edge case:** The AI edits the board file while the board is open in your browser.
- **agnt features:** [design board](/api/frontend/boards) Hi-fi, picture upload, components, page links and Play, and the `board` tool's validate and export.
- **Result:** One request, and the board becomes a finished page. All three crossings change. Their times and the link stay as you set them.

## What happens

**Open the wireframe.** agnt's panel → **Tools → Design board** → **Open** →
Tickets.

**Switch to Hi-fi.** Same board and same layout, with real type, colour and
borders. The rest of the work happens on the finished look.

**Add your own picture.** Press **Upload image** and pick a file. It goes in
under the navbar and is saved with the project.

**Make a component.** Select a crossing and press **Make component**. Two
copies go in from the palette, each with its own time.

**Link and play.** Link the first card to the Seats page, press **Play**, and
click it. The Seats page opens, with its deck plan.

**Ask for the rest.** Save, then ask in agnt's panel: *use our navy #12324a and
coral #c8401c, put the title on the picture, and make the Choose button stand
out.* Claude edits `.agnt/designs/tickets.json`, then checks and exports it with
agnt's `board` tool.

**See it land.** The open board reloads the file by itself. The title sits on
the picture, all three crossings have the new look, and the link still opens the
Seats page.

## How it's made

The scripted demo engine records the take against the real stack. Everything on
the board is done through its real controls. Claude's side is scripted: it edits
the saved board and calls the real `board` MCP tool. The take throws if any of
the three crossings did not change colour and corners in the open editor, if a
time changed, if the link no longer opens Seats, or if a wireframe outline is
drawn over the Hi-fi design. The harbour picture and the deck plan were drawn
for this video.
`make demo NAME=hifi-design` re-records it.
