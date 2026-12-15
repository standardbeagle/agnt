---
id: hifi-design
title: "Design it with your AI, in the browser."
description: A wireframe board gets a component, a working link and a finished look. Then you ask Claude for a restyle, and the open board picks it up.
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
  label="Demo: on agnt's design board a wireframe of a ferry timetable is opened. One crossing becomes a component with two copies, a card is linked to the Seats page and clicked through in Play, and the board switches to hi-fi. The user asks Claude for navy, rounder corners and a stronger button, and all three crossings change in the open board." />

*Narrated, 1:02. Skerry Line is an invented ferry company, written for this video.*

**At a glance**

- **Problem:** Agreeing on a look before anyone writes code.
- **Edge case:** The AI edits the board file while the board is open in your browser.
- **agnt features:** [design board](/api/frontend/boards) components, page links, Play and Hi-fi, and the `board` tool's validate and export.
- **Result:** One request, and all three crossings change. Their times and the link stay as you set them.

## What happens

**Open the wireframe.** agnt's panel → **Tools → Design board** → **Open** →
Tickets.

**Make a component.** Select a crossing and press **Make component**. Two
copies go in from the palette, each with its own time.

**Link and play.** Link the first card to the Seats page, press **Play**, and
click it. The Seats page opens.

**Switch to Hi-fi.** Same board and same layout, with real type, colour and
borders.

**Ask for the rest.** Save, then ask in agnt's panel: *use our navy, rounder
corners, and make the Choose button stand out.* Claude edits
`.agnt/designs/tickets.json`, then checks and exports it with agnt's `board`
tool.

**See it land.** The open board reloads the file by itself. All three crossings
have the new look, and the link still opens the Seats page.

## How it's made

The scripted demo engine records the take against the real stack. Everything on
the board is done through its real controls. Claude's side is scripted: it edits
the saved board and calls the real `board` MCP tool. The take throws if any of
the three crossings did not change colour and corners in the open editor, if a
time changed, or if the link no longer opens Seats.
`make demo NAME=hifi-design` re-records it.
