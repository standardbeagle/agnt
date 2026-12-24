---
id: hero-pulse-ops
title: "From admin template to command centre"
description: One continuous run on a microgrid ops console. agnt finds four problems on the live page (a trapped drawer, a swallowed telemetry failure, a phone layout that spills sideways, a failing design audit), Claude fixes each in the source, and agnt verifies every fix.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# From admin template to command centre

Kestrel Grid's ops console looks finished. Then you click **Incidents**. In
one continuous run, your coding assistant works the live page through agnt:
each problem is found on the running app, fixed in the source, and measured
again before the film moves on. It ends on the same data, rebuilt as a
dark command centre.

<DemoVideo
  src="/video/hero-pulse-ops.webm"
  poster="/img/hero-pulse-ops-poster.webp"
  label="Demo: an ops console's Incidents drawer opens mid-page; layout diagnostics trace it to a transform and an overlay and find the stat tiles spilling under the event feed, the fix takes the findings to zero; chaos makes telemetry fail while the page still says LIVE, agnt files a swallowed-error incident, the fixed page says RECONNECTING and agnt's card turns verified; responsive mode at 390px shows sideways overflow, a breakpoint and a Recheck make it fit; the design audit grades the old look a C, the command-centre theme lands and takes it to an A, and a full-frame wipe goes from the old page to the new one." />

*Narrated, with captions. About 2:09.*

**At a glance**

- **Problem:** A power-grid dashboard looks finished, but the Incidents drawer opens mid-page and the map ignores clicks.
- **Edge case:** An overloaded network in the middle of an emergency, a 390px phone, and a look that grades a C.
- **agnt features:** [layout diagnostics](/api/frontend/layout-diagnostics) (`containing-block-trap`, `click-interception`, `content-spill`), [chaos](/features/chaos-engineering), the [incident inbox](/api/get_incidents), [responsive mode](/api/frontend/responsive-mode), the [design audit](/api/frontend/quality-auditing#auditdesign).
- **Result:** Layout findings go to zero, the page says RECONNECTING under the same chaos, the layout fits at 390px, and the design audit goes from C to A.

## What happens

**Click. Nothing useful (0:05).** The Incidents drawer opens in the middle
of the page, under the charts.

**Layout diagnostics (0:14).** One `proxy exec` of
`__devtool.diagnoseLayoutIssues()` returns every layout finding with its
cause: a `containing-block-trap` (the drawer is `position: fixed` inside a
transformed `<main>`), `click-interception` on every map pin from an edge-fade
overlay, `content-spill` on the stat tiles and charts (too wide for their
column at the film's width, they run under the event feed), and `z-index` on
static elements. Claude moves the drawer to `<body>`, drops the transform,
gives the overlay `pointer-events: none`, lets the tile columns shrink
(`minmax(0, 1fr)`) and makes the charts fluid, then re-runs the same call:
zero findings, and the drawer opens on screen.

**Chaos and the swallowed error (0:43).** A real chaos rule makes every
`/api/telemetry` call return 500. The charts freeze and the badge still says
**LIVE**. agnt's swallowed-error detector files a `chaos_swallowed_error`
incident and shows its own card; Claude pulls it with `get_incidents`. The
fix adds a status check, `console.error` and a backoff retry. Under the same
chaos the page now says **RECONNECTING**, agnt's card turns to "Failure now
reported by the page", and no new swallowed error is filed.

**Responsive mode (1:18).** At 390px the workbench measures the page's
sideways overflow and its root causes. *Send to AI* hands them over (the
terminal prints the `responsive_request` from `proxylog`), Claude adds a
breakpoint, and **Recheck** at the same width shows it fits.

**Design audit (1:36).** `auditDesign()` grades the admin template a C. Claude
writes the command-centre theme (tokens, a streaming canvas, a power-flow
topology map) on the same live data, and the re-audit grade climbs to an A while
the layout findings stay at zero.

**The reveal (1:54).** A full-frame wipe from the page the film opened on to
the finished console.

<MadeWithAgnt demo="hero-pulse-ops">

Every layout diagnostic, chaos rule, incident, responsive measurement and design audit came from agnt during the recording on a sample ops console made for the film. Each fix is a real edit reloaded through the proxy, prepared in advance so the film runs the same way every time.

</MadeWithAgnt>
