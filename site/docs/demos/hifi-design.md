---
id: hifi-design
title: "Design it with your AI, in the browser."
description: A saved wireframe switches to hi-fi and becomes a finished page, with your own picture, a component and a working link. Then you ask Claude for your brand look.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Design it with your AI, in the browser.

The [design board](/api/frontend/boards) goes further than a wireframe. Make a
block into a component and reuse it, link pages together and click through them,
and switch the same board to a finished look. The board is a file in your
project, so you can also ask your coding assistant to change it.

<DemoVideo
  src="/video/hifi-design.webm"
  poster="/img/hifi-design-poster.webp"
  label="Demo: on agnt's design board a saved wireframe of a ferry timetable is switched to hi-fi. A harbor picture is uploaded, one crossing becomes a component with two copies, and a card is linked to the Seats page and clicked through in Play. The user asks Claude for navy and coral, the title on the picture and crossings that look like ferry tickets, and the open board becomes a finished page." />

*Narrated, 1:52. Skerry Line is a small ferry app made for the film.*

**At a glance**

- **Problem:** Agreeing on a look before anyone writes code.
- **Edge case:** The AI edits the board file while the board is open in your browser.
- **agnt features:** [design board](/api/frontend/boards) Hi-fi, picture upload, components, page links and Play, and the `board` tool's validate and export.
- **Result:** One request, and the board becomes a finished page. All three crossings change. Their times and the link stay as you set them.

## What happens

**The finished design.** The film opens on the ticket page as it ends up, before
anyone has written code for it. Then it goes back to the start.

**Open the wireframe.** agnt's panel → **Tools → Design board** → **Open** →
Tickets.

**Switch to Hi-fi.** Same board and same layout, with real type, color and
borders. The rest of the work happens on the finished look.

**Add your own picture.** Press **Upload image** and pick a file. It goes in
under the navbar and is saved with the project.

**Make a component.** Select a crossing and press **Make component**. Two
copies go in from the palette, each with its own time.

**Link and play.** Link the first card to the Seats page, press **Play**, and
click it. The Seats page opens, with its deck plan.

**Ask for the rest.** Save, then ask in agnt's panel: *use our navy #12324a and
coral #c8401c, put the title on the picture, and make each crossing look like a
ferry ticket.* Claude edits `.agnt/designs/tickets.json`, then checks and exports it with
agnt's `board` tool.

**See it land.** The open board reloads the file by itself. The title sits on
the picture, all three crossings are now tickets with their own times, and the link still opens the
Seats page.

<MadeWithAgnt demo="hifi-design">

Every board action uses agnt's real editor controls, and the `board` MCP tool calls are real. Claude's side is scripted, editing the saved board file and calling the `board` tool; the harbor picture and deck plan were drawn for the film.

</MadeWithAgnt>
