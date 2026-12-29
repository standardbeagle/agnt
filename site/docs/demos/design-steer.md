---
id: design-steer
title: "Say it. See it. Ship it."
description: Two plain-language prompts typed into design mode turn a plain three-column section into an editorial layout. The fit guard flags the options that grow past their slot, and the shipped source is checked against the preview.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Say it. See it. Ship it.

Your AI coding assistant built a launch page for a desk lamp, and its
three-column features section is plain. agnt wraps your AI coding tools and
gives them an augmented view of the browser: in agnt's design mode you click
the section and type what you want. Your coding assistant gets
those words along with the page's design contract. Two rounds later, the
section is an editorial layout with large brass numerals, shipped from source
and verified.

<DemoVideo
  src="/video/design-steer.webm"
  poster="/img/design-steer-poster.webp"
  label="Demo: two prompts typed into the design dock steer a plain features section; two first-round options are flagged as taller than their slot, the second round fits, and the shipped section is verified as Matches preview." />

*Narrated, 1:41. The desk lamp page is a small launch page made for the film.*

**At a glance**

- **Problem:** A features section works, but it is forgettable.
- **Edge case:** A redesign that is taller than its slot would push the rest of the page down.
- **agnt features:** [design mode](/api/frontend/design-mode): typed prompts with the page's design rules, the fit guard, ship and verify.
- **Result:** Two sentences to an editorial layout that fits its slot; the shipped source reports **Matches preview**.

## What happens

**Say it.** You click the section, then type "Make it editorial: big brass numerals, heading on
the left" into the dock. The `design_chat` event carries the contract:
`preserve` the palette, font families and font sizes, `vary` the layout and
hierarchy.

**See it.** Two options come back in the page's own tokens and land in the
live slot. The fit guard measures both and flags them as taller than the slot
they replace (for example `Height changes 371 → 585px`): a taller section
would shove the rest of the page down. The film labels the second one on the page:
everything below it is pushed down 214px.

**Steer again.** "Heading left works. Keep all three across, same height." One
option comes back with the heading on the left, three columns and big brass
numerals. It fits.

**Ship it.** You click **Ship this**. The AI writes the ship event's
`current_html` into `index.html` and reloads. Design mode compares the
reloaded section with the preview and reports **Matches preview**. A wipe then
shows the section before and after.

<MadeWithAgnt demo="design-steer">

Both prompts are typed into agnt's real design dock, and the fit guard flags, ship event and preview verification all came from agnt during the recording. The AI is a scripted stand-in registered as a live agnt session.

</MadeWithAgnt>
