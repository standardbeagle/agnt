---
id: release-gate
title: "Check the fix, then check everything"
description: Claude fixes the two problems agnt's release gate found on a class schedule. verify_change rechecks only those findings and they come back resolved, then release_qa runs one broad pass, catches a new overflow the fix introduced, and passes after one more edit.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Check the fix, then check everything

A fix can be right and still break something next to it. agnt gives Claude
two checks for that, at two sizes. `verify_change` rechecks only the findings
already recorded in the session, so it is quick and narrow. `release_qa` is
the gate before shipping: it runs one broad audit, digs into only what
failed, and passes only when nothing is left.

<DemoVideo
  src="/video/release-gate.webm"
  poster="/img/release-gate-poster.webp"
  label="Demo: a yoga studio's class schedule. Claude runs agnt's release gate with the responsive audit; it fails on a banner that runs off a phone screen and a cookie notice that covers a third of it, shown in agnt's responsive mode at 375 pixels. Claude fixes both and runs verify_change, which rechecks only the recorded findings: all resolved. The release gate runs again and catches a new problem: the slimmer cookie bar's one-line message runs off the screen on a phone or a tablet. One more edit lets it wrap, and the gate passes at phone, tablet and desktop widths." />

*Narrated, 1:10. The app is a small class schedule made for the film.*

**At a glance**

- **Situation:** Your AI built a class schedule for a yoga studio. It looks fine on a desktop. Before it ships, Claude runs the release gate.
- **agnt features:** the `release_qa` tool (one broad audit, here [`responsive_audit`](/api/responsive_audit) at phone, tablet and desktop widths, with a drill-down into each failed area), the `verify_change` tool (rechecks only the session's recorded findings), and responsive mode (the live page framed at a phone's width). Both tools are described in [the MCP tools reference](https://github.com/standardbeagle/agnt/blob/main/docs/mcp-tools.md).
- **Result:** The first gate fails on two problems. Claude's fix clears both, and `verify_change` confirms it. The second gate catches a new overflow the fix introduced. One more edit, and the gate passes with no findings.

## What happens

**Context (0:00).** The class schedule at desktop width: a banner, three
classes, a cookie notice.

**The gate.** Claude calls `release_qa` with the responsive audit. It fails
on two problems that only show on a phone: the banner forces horizontal
scrolling, and the cookie notice covers a large part of the screen. The
banner's overflow is also reported on the containers it widens. Each failed
area gets a `diagnose layout` drill-down.

**Responsive mode.** agnt frames the live page at 375 pixels. The banner runs
off the side of the screen and the cookie notice covers about a third of it;
both are labelled with what the page measures.

**The fix, and the narrow check.** Claude edits the stylesheet: the banner
can't be wider than the screen, and the cookie notice becomes a slim bar with
its button on the right. `verify_change` rechecks only the findings the gate
recorded, in the same session. All of them come back resolved.

**The broad pass.** The gate runs again. The slim bar keeps its message on
one line, and on a phone or a tablet that line runs off the screen. It is a
new finding on a different element, so the narrow check had nothing to
recheck there. Only the broad pass finds it.

**Clean.** One more edit lets the message wrap. The gate passes with no
findings at phone, tablet and desktop widths.

<MadeWithAgnt demo="release-gate">

Every `release_qa` and `verify_change` result on screen came from the real `agnt mcp` server during the recording, and the phone-width labels came from agnt's responsive measurements. The stylesheet edits are scripted so the film runs the same way every time.

</MadeWithAgnt>
