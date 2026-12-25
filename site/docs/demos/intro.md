---
id: intro
title: "Meet agnt"
description: The tour. One run on a dashboard an AI just built, where agnt names layout problems, sends a crash to Claude by itself, catches a hidden outage, fixes the phone layout, takes a picked element, grades the design, and turns one redesigned tile into four.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Meet agnt

Your AI can build a dashboard in an afternoon, but it never sees it run. This
is the short tour of what changes when it can: one run, one app, seven things
agnt does.

<DemoVideo
  src="/video/intro.webm"
  poster="/img/intro-poster.webp"
  label="Demo: a tour of agnt on a power-grid dashboard. Layout problems are named and go to zero, a crash reaches Claude with its file and line, chaos exposes a page that says LIVE during an outage, the page is made to fit 390px, an element is picked and sent with a message, the design audit goes from C to A, and one tile redesigned on the page becomes all four." />

*Narrated, with captions. About 2:19.*

**At a glance**

- **Problem:** The page looks finished, and your AI has never seen it.
- **agnt features:** [layout diagnostics](/api/frontend/layout-diagnostics), [errors that arrive by themselves](/api/get_incidents), [chaos](/features/chaos-engineering), [responsive mode](/api/frontend/responsive-mode), [element picks](/demos/element-context), the [design audit](/api/frontend/quality-auditing#auditdesign), [Redesign](/features/on-page-design#redesign-a-component).
- **Result:** Layout problems go to zero, the crash and the hidden outage are fixed, the page fits a phone, the design grade goes from C to A, and all four readings are half as large again.

## What happens

1. **Layout.** The Incidents panel opens mid-page. One call names every layout
   problem with its cause; after the edit the same call returns zero.
2. **A crash that reports itself.** A click on a map pin throws. The error
   reaches the session with its file and line, and nobody copied anything.
3. **Chaos.** agnt makes the telemetry calls fail. The page still says LIVE,
   and agnt reports the swallowed error. The fixed page says RECONNECTING.
4. **Phone width.** Responsive mode measures the sideways overflow at 390px and
   names its causes. After a breakpoint, **Recheck** finds none.
5. **Point at it.** A tile is picked on the page and sent with a message.
6. **Design.** `auditDesign()` grades the page a C, then an A after the rebuild.
7. **Redesign one tile.** The Frequency tile opens as a copy in its own place.
   Its number gets much larger and its label goes underneath.
   **Send to AI** shows Before and After, then sends the old and new values.
   One edit to the shared styles changes all four tiles.

For the longer cut of the same app, see [From admin template to command centre](./hero-pulse-ops.md).

<MadeWithAgnt demo="intro">

Every finding, error, score and pixel count on screen came from agnt during the recording on a sample dashboard made for the film, with the map's on-call lookup and its crash added for this tour. Each fix is a real source edit reloaded through the proxy, scripted so the film runs the same way every time. The Redesign edit is a prepared stand-in for Claude's: its sizes are read from the message agnt sent, and the finished page was measured to match. agnt's Redesign refuses a component whose text changes while it is open, so the Frequency reading was held still from just before it was picked until just before the edited page reloaded; the other three tiles kept updating. The sparkline under it is a canvas, which the copy shows as a plain block. The rebuild was prepared so that block sits below the reading and moves down as the number grows.

</MadeWithAgnt>
