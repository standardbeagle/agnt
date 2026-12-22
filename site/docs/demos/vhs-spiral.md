---
id: vhs-spiral
title: "Three blind guesses vs one measured fix"
description: 'Join lobby ignores every click. An AI assistant with no browser guesses three times and says "Fixed" each time. The same assistant through agnt asks the page what is on top of the button and fixes it in one line.'
---

import DemoVideo from '@site/src/components/DemoVideo';

# Three blind guesses vs one measured fix

On the Orbit Arcade lobby (a demo game site), **Join lobby** ignores every
click. Without a browser, an AI assistant can only guess. With agnt, it asks
the page.

<DemoVideo
  src="/video/vhs-spiral.webm"
  poster="/img/vhs-spiral-poster.webp"
  captions="/video/vhs-spiral.vtt"
  label="Narrated demo: Join lobby ignores clicks. An AI assistant without a browser tries z-index 999, a rewritten click handler and pointer-events !important, each declared fixed, none working. Through agnt the same assistant finds an invisible .glare sheen on top of the button, adds pointer-events: none, re-checks and the click lands." />

*Narrated, with captions — 0:53.*

**At a glance**

- **Problem:** **Join lobby** ignores every click. Without a browser, the assistant guesses three times and says "Fixed" each time.
- **Edge case:** A see-through decorative layer on top of the button. No screenshot shows it.
- **agnt features:** [layout diagnostics](/api/frontend/layout-diagnostics) (`click-interception`), agnt's panel.
- **Result:** One line, `pointer-events: none`. The same check finds nothing in the way, and the click lands.

## What happens

**The bug.** Your AI coding assistant built the lobby. **Join lobby** should
respond (it reads *Joining…*), but the cursor clicks it three times and
nothing happens.

**Three blind guesses.** A replayed session of an assistant with no browser
tool: `z-index: 999`, then a rewritten click handler, then
`pointer-events: auto !important`. Each says "Fixed." Each edit is really
applied and the page reloaded, and each time the click still does nothing.

**The same assistant, through agnt.** agnt wraps your AI coding tools and
gives them an augmented view of the browser. The original files are restored and
the bug is reported in agnt's panel. The assistant runs agnt's layout
diagnostics,
[`diagnoseLayoutIssues()`](../api/frontend/layout-diagnostics.md) on the live
page: `#join` is covered by `.glare`, a see-through decorative sheen across
the whole hero card. No screenshot would show it. agnt's agent spotlight rings it.

**One line.** `.glare { pointer-events: none }`, a reload through the proxy,
and the same check: nothing in the way. The panel shows **Verified**, and the
click lands.

## How it's made

Recorded by the scripted demo engine against the real stack and a working copy
of the [Orbit Arcade showcase](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/showcase/orbit-arcade).
The blind rounds are replayed transcripts (`attempts/*.json`) whose edits are
applied for real. `make demo NAME=vhs-spiral` re-records it.
