---
id: design-defaults
title: "It refused the purple"
description: Design mode refuses an AI option that uses colors and fonts the page never uses, flags the option that does not fit its slot, and checks the shipped source against the preview.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# It refused the purple

Click the order summary on a warm graphite-and-brass launch page in design
mode. Your coding assistant's first proposal is a purple gradient in Poppins.
Design mode refuses it before it reaches the page and names every value that
is off the page scheme. The second try is built from the page's own classes
and tokens. The option that does not fit its slot is flagged, and the one you
ship is checked against its preview after the reload.

<DemoVideo
  src="/video/design-defaults.webm"
  poster="/img/design-defaults-poster.webp"
  label="Demo: on the Lumenfold launch page, design mode refuses a purple-gradient Poppins option with its own refusal card, three on-palette layouts land in the order summary, the one-line layout is flagged for overflowing its slot, and the shipped split header is verified as Matches preview." />

*Narrated, 1:44. The desk lamp page is a small product page made for the film.*

**At a glance**

- **Problem:** The AI's first redesign is a purple gradient in Poppins, on a graphite-and-brass page.
- **Edge case:** Off-palette colors and fonts, and an option that does not fit its slot.
- **agnt features:** [design mode](/api/frontend/design-mode): the scheme guard, the fit guard, ship and verify.
- **Result:** The purple never reaches the page, the tight option is flagged, and the shipped markup reports **Matches preview**.

## What happens

**The box.** A folding desk lamp has a graphite-and-brass product page. You'd
like its order summary, the box with the price and the buy button, to look better.

**Pick.** You click the order summary in agnt's design mode. The dock opens
with agnt's four instant layouts, which are built only from the page's tokens.
The request goes to the AI with the page's palette, type scale and slot.

**Refuse.** The AI's first option goes in through `proxy exec`
(`__devtool.design.addAlternative`) and comes back as
`{"error":"off-scheme"}`. The dock's refusal card lists four colors
and a font, each with the page value to use instead: `#7b2ff7 → --brass`,
`#f107a3 → --brass`, `#fff → --bone`, `#fde68a → --brass`, `poppins → Jost`. The film shows that markup
rendered off the record beside the card, so you can see what never reached
the page.

**Options.** Three options built from the page's classes land live in the real
slot: *split header*, *price first* and *one line*. The fit guard measures each
one in place. *One line* runs past its slot, so the dock flags it as **Tight
fit** before anyone can ship it.

**Ship and verify.** You go back to *split header* and click **Ship this**. The AI
reads the ship event from the proxy log, writes its `current_html` into the
source and reloads. Design mode compares the reloaded element with the
preview and reports **Matches preview**. The film ends with the refused purple
box beside the one that shipped.

<MadeWithAgnt demo="design-defaults">

The scheme refusal, fit guard flag, ship event and preview verification all came from agnt during the recording on a small product page made for the film. The AI is a scripted stand-in registered as a live agnt session so the dock shows real delivery.

</MadeWithAgnt>
