---
id: component-designs
title: "Click anything. Pick a favorite."
description: In agnt's design mode, one click on a component puts several designs in its real place on the page. agnt's own instant options are there at once, your AI's join the same list, and the one you ship is checked against its preview.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Click anything. Pick a favorite.

You know a part of the page could look better, but not how. In agnt's design
mode you click it, and a new design is already in its place, with more behind
it. agnt makes the first few itself from the page's own colors and spacing.
The same click goes to your AI, and its designs join the same list. Step
through them on the live page, and ship the one you like.

<DemoVideo
  src="/video/component-designs.webm"
  poster="/img/component-designs-poster.webp"
  label="Demo: on a bread club's page, one click in design mode on a stat card gives three instant designs: value first, change first and a compact row. A click on a price card gives four: compact, spacious, emphasis and elevated. A click on the Saturday bake panel gives the same four, then two from the AI join the list: a dark menu board and a layout with a spot for each loaf. The menu board is shipped and verified as Matches preview." />

*Narrated, 1:58. Rookery Bread is a small page made for the film.*

**At a glance**

- **Problem:** The page works, but every part of it is the first version anybody thought of, and "make it nicer" is hard to put into words.
- **Edge case:** A number, a price and a list need different designs, so each click gets a set that suits what was clicked.
- **agnt features:** [design mode](/api/frontend/design-mode): instant options, AI options in the same list, ship and verify.
- **Result:** Three clicks give 13 designs, 11 from agnt and 2 from the AI. The shipped one reports **Matches preview**.

## What happens

**A number.** One click on *Loaves baked* and agnt's first instant option is in
the card's place. There are three, each a different decision: *Value first*,
*Change first* and *Compact row*. The label, the number and the change since
last week stay word for word.

**A price.** The *Full table* card is not a number card, so it gets agnt's four
restyles: *Compact*, *Spacious*, *Emphasis* in the page's yellow, and
*Elevated* with the page's own shadow.

**Saturday's bake.** The list of loaves gets the same four restyles. Every
click also goes to your AI as a `design_state` event, with the element, its
slot, and the page's colors and fonts.

**The AI's two.** The AI adds *Menu board* and *Loaf by loaf* with
`__devtool.design.addAlternatives`. These are new layouts, where the instant
options only restyle the panel. The design panel marks each option **Instant**
or **AI**, so you can always tell whose it is.

**Ship and verify.** You go back to *Menu board* and click **Ship this**. The
AI writes the ship event's `current_html` into `index.html` and reloads.
Design mode compares the reloaded panel with the preview and reports
**Matches preview**.

## Try it

Open **Design** in agnt's panel on your page, then click a component near its
edge: the highlight shows what you are about to pick. Use `←` and `→` to step
through the designs, and hold `O` to see the original. To design another
component, close the panel and open **Design** again.

<MadeWithAgnt demo="component-designs">

The clicks, agnt's 11 instant options, the requests to the AI, the ship event and the preview check all came from agnt during the recording. The AI is a scripted stand-in registered as a live agnt session: its two designs were written in advance for this page. The film stops with an error unless each click offers the options named here, both AI options land, and the shipped panel matches its preview.

</MadeWithAgnt>
