---
id: readme-hero
title: "Done, says Claude. 14 layout problems, says agnt."
description: The README film in 44 seconds. Claude says the dashboard is done, but the map pins ignore clicks and the Incidents panel opens mid-page. agnt checks the live page and finds 14 layout problems, each with its cause. Claude fixes the source, agnt checks again and finds zero, and the same clicks now work.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Done, says Claude. 14 layout problems, says agnt.

The film at the top of agnt's README. It is made to be read muted at GitHub
width: every step is in the captions and on screen.

<DemoVideo
  src="/video/readme-hero.webm"
  poster="/img/readme-hero-poster.webp"
  label="Demo: Claude says the grid ops dashboard is done. A click on a map pin does nothing, and the Incidents panel opens in the middle of the page. agnt's layout check on the live page finds 14 layout problems: an invisible overlay blocks 9 map pins, a CSS transform traps the panel, and 4 z-index rules have no effect. Claude edits the source, agnt checks again and finds 0, the same pin click opens the site card, and the panel opens at the right edge." />

*Narrated, with captions. About 0:44.*

**At a glance**

- **Problem:** Claude says the dashboard is done, but the map pins ignore clicks and the Incidents panel opens in the middle of the page.
- **agnt features:** [layout diagnostics](/api/frontend/layout-diagnostics) (`click-interception`, `containing-block-trap`, `ineffective-zindex`), run on the live page through `proxy exec`.
- **Result:** 14 layout problems go to 0, and the same clicks now work.

## What happens

**Done, says Claude (0:00).** A click on the Ashby Cross pin does nothing,
and the Incidents panel opens in the middle of the page.

**agnt checks the live page (0:15).** One `proxy exec` of
`__devtool.diagnoseLayoutIssues()` returns 14 findings, each with its cause:
an invisible overlay blocks 9 map pins (`click-interception`), a transform on
`<main>` traps the panel (`containing-block-trap`), and 4 `z-index` rules
have no effect (`ineffective-zindex`).

**Fix, then check again (0:27).** Claude moves the panel out of `<main>`,
gives the overlay `pointer-events: none` and drops the dead `z-index`. agnt
runs the same check on the reloaded page: 0.

**The same clicks (0:33).** The pin opens its site card, and the panel opens
at the right edge.

<MadeWithAgnt demo="readme-hero">

Every layout finding and count on screen came from agnt during the recording, and the pin click and drawer check ran against the live page before and after. Claude's steps and edits are scripted so the film runs the same way every time.

</MadeWithAgnt>
