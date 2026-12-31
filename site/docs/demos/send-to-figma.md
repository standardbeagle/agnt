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
label: TODO_LABEL */}

*Narrated, TODO_TIME. Overfall is a made-up site where sailors book a berth for the night.*

**At a glance**

- **Problem:** The card has gained a price, a depth, icons and a tide chart since it was designed. Nobody updated the file, so the next redesign starts from a card that no longer exists.
- **Edge case:** The tide chart is a `<canvas>`. Figma can't run one, so it arrives as a grey box, and agnt says so before you send and again in Figma.
- **agnt features:** Inspect, **Design → Send to Figma**, the review of what goes and what doesn't, and the `figma_export` tool your AI builds with. Reference: [Send a component to Figma](../features/on-page-design/figma.md).
- **Result:** One frame named `berth-card` with the page's own layer names. Change its padding and the contents move, because the card's flexbox became auto layout. Sending one component is free.

## What you need

- A **Full seat on a paid Figma plan**, and edit access to a design file.
- **Figma's remote MCP server connected to your AI**. agnt has no Figma login: your AI does the writing.

## What happens

TODO_STEPS

<MadeWithAgnt demo="send-to-figma">

The page, the click in Inspect, the review, the request and its delivery through `agnt run` are real, and so is the export: the film stops with an error unless it is saved in `.agnt/figma/` and holds this card.

The film was made in two parts. The AI in the first part is a stand-in that only receives the request. Claude, signed in to Figma, then built that same export in a design file with `figma_export`, and the Figma editor was recorded separately. The film checks that both parts use the same export. The older card beside it was drawn in Figma for the film. The link to the design file is blurred.

</MadeWithAgnt>
