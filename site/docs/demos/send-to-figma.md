---
id: send-to-figma
title: "The real card, in Figma"
draft: true
description: Send a component from your running app to Figma with agnt. It arrives as layers a designer can edit, with auto layout, text, images, icons and CSS variables, and one component is free.
---

import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# The real card, in Figma

The design file says one thing and the app says another. A screenshot shows the
difference, but you can't edit a screenshot. **Send to Figma** takes the
component your app really renders and builds it in your design file as layers:
auto layout frames, text, images, icons and your CSS variables.

{/* The player goes here once the film is approved and its media is pinned: import DemoVideo from
@site/src/components/DemoVideo, src /video/send-to-figma.webm, poster /img/send-to-figma-poster.webp,
label: "Demo: a berth booking page shows three cards with a small chart, a price, the depth and tonight's tide. The design file's older card has a photo box and no tide. In agnt's panel, Inspect picks the North Quay 14 card and Design, Send to Figma opens a review: 36 layers, with a list of what is not carried over. The link of a design file is pasted, blurred, and the request is sent to Claude's session. In Figma, the new card stands beside the old one. The Layers panel shows berth-details, berth-head and berth-facts. The padding of berth-details goes from 18 to 32: the title, facts, tide box and button move in and the card grows. The price's fill reads color/note. A frame beside the card lists what did not map, starting with the canvas, which is an empty grey box." */}

*Narrated, 2:17. Overfall is a made-up site where sailors book a berth for the night.*

**At a glance**

- **Problem:** The card has gained a harbour chart, a depth, icons and a tide chart since it was designed. Nobody updated the file, so the next redesign starts from a card that no longer exists.
- **Edge case:** The tide chart is a `<canvas>`. Figma can't run one, so it arrives as a grey box, and agnt says so before you send and again in Figma.
- **agnt features:** Inspect, **Design → Send to Figma**, the review of what goes and what doesn't, and the `figma_export` tool your AI builds with. Reference: [Send a component to Figma](../features/on-page-design/figma.md).
- **Result:** One frame named `berth-card` with the page's own layer names. Change its padding and the contents move, because the card's flexbox became auto layout. Sending one component is free.

## What you need

- A **Full seat on a paid Figma plan**, and edit access to a design file.
- **Figma's remote MCP server connected to your AI**. agnt has no Figma login: your AI does the writing.

## What happens

**Result first (0:00).** The card is already in Figma, and its padding is being changed.

**The card (0:05).** Overfall's berth card shows a chart, the price, the
depth and tonight's tide. The design file still has last spring's version,
without the depth, the icons or the tide.

**Pick it (0:45).** Pick **Inspect** in agnt's panel and click the card, then
choose **Design → Send to Figma**.

**What goes, and what doesn't (0:50).** The review lists 36 layers, the
texts, the chart picture, three icons and the CSS variables. Under **Not
carried over** it names the tide chart: a canvas becomes an empty box.

**Send it (1:07).** Paste the link of a design file, choose **Prepare
request** and press **Send**. The request, with the name of the export, arrives
in Claude's session.

**In Figma (1:20).** The new card stands beside the old one. Its layers have
the names from the code: `berth-details`, `berth-head`, `berth-facts`.

**Change the padding (1:39).** The padding of `berth-details` goes from 18 to
32. The title, facts, tide and button all move in, and the card gets taller.

**The colour (1:50).** The price is linked to the Figma variable
`color/note`, which came from `--note` in the stylesheet.

**The list (1:56).** Beside the card, the frame **agnt: what did not map**
names every difference and links to its layer.

<MadeWithAgnt demo="send-to-figma">

The page, the click in Inspect, the review, the request and its delivery through `agnt run` are real, and so is the export: the film stops with an error unless it is saved in `.agnt/figma/` and holds this card.

The film was made in two parts. The AI in the first part is a stand-in that only receives the request. Claude, signed in to Figma, then built that same export in a design file with `figma_export`, and the Figma editor was recorded separately, with its top bar cropped off. The callouts that agnt pins to layers with a difference were switched off for the recording. The film checks that both parts use the same export. The older card beside it was drawn in Figma for the film. The link to the design file is blurred.

</MadeWithAgnt>
