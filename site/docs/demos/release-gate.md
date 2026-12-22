---
id: release-gate
title: "Check the fix, then check everything"
description: Claude fixes the two problems agnt's release gate found on a class schedule. verify_change rechecks only those findings and they come back resolved, then release_qa runs one broad pass, catches a new overflow the fix introduced, and passes after one more edit.
---

import DemoVideo from '@site/src/components/DemoVideo';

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

*Narrated, 1:11. The target app is a small class schedule built for the video ([`upstream.mjs`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/release-gate/upstream.mjs)).*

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
recorded. All of them come back resolved.

**The broad pass.** The gate runs again. The slim bar keeps its message on
one line, and on a phone or a tablet that line runs off the screen. It is a
new finding on a different element, so the narrow check had nothing to
recheck there. Only the broad pass finds it.

**Clean.** One more edit lets the message wrap. The gate passes with no
findings at phone, tablet and desktop widths.

## How it's made

Recorded by the scripted demo engine against the real stack: a live daemon,
the proxy injecting agnt's bundle into the app, and a real `agnt mcp` server,
the process Claude Code starts, receiving each `release_qa` and
`verify_change` call. The take runs in a session that `agnt incidents watch
--register` holds for the project, so the findings `release_qa` records are
the ones `verify_change` rechecks. Every tool result on screen comes from the
tools' own output, and every label from the page as measured in responsive
mode. The take throws if the first gate does not fail on exactly the banner
overflow and the cookie notice, if `verify_change` does not resolve every
recorded finding, if the second gate's only finding is not the new message
overflow, or if the last gate does not pass with no findings. `make demo
NAME=release-gate` re-records it.
