---
id: debug-to-e2e
title: "From bug report to e2e coverage"
description: One sentence in agnt's panel. Your AI diagnoses a trapped drawer and covered map pins on the live page, fixes the source, proves it, then writes two plain Playwright tests that fail on the old code and pass on the fix.
---

import DemoVideo from '@site/src/components/DemoVideo';

# From bug report to e2e coverage

On the Pulse Ops console (a demo microgrid dashboard), **Incidents** opens its
drawer in the middle of the page and the map's site pins ignore every click.
One sentence in agnt's panel starts the loop: diagnose the live page, fix the
source, re-check, then lock the fix in with tests that prove they catch the bug.

<DemoVideo
  src="/video/debug-to-e2e.webm"
  poster="/img/debug-to-e2e-poster.webp"
  captions="/video/debug-to-e2e.vtt"
  label="Narrated demo: the Incidents drawer opens mid-page and map pins ignore clicks. The user reports it in agnt's panel; the AI diagnoses a transform trapping the fixed drawer and a fade layer covering the pins, makes three edits, re-checks to zero, and writes two Playwright tests that fail on the original code and pass on the fix." />

*Narrated, with captions — 1:00.*

**At a glance**

- **Problem:** The Incidents drawer opens mid-page and the map's site pins ignore clicks.
- **Edge case:** A transform that traps a fixed drawer, and an invisible fade layer over the pins.
- **agnt features:** agnt's panel, [layout diagnostics](/api/frontend/layout-diagnostics), the agent spotlight.
- **Result:** The same check finds zero issues, and two plain Playwright tests fail on the old code and pass on the fix.

## What happens

**The bug.** The video opens by saying what it shows: a power-grid dashboard
your AI coding assistant built. Clicking **Incidents** opens the drawer inside
the content column instead of at the window edge (labels mark both), and
clicking a site on the map does nothing. agnt is then introduced in plain
words before the report.

**The report.** The user types one sentence into agnt's panel. The panel's
receipt shows what really happened to it: *Saved*, then *Received* when the AI
reads it from the proxy log.

**The diagnosis.** The AI runs
[`diagnoseLayoutIssues()`](../api/frontend/layout-diagnostics.md) on the live
page. Every number comes back from the page: a containing-block trap
(`main { transform }` holds the `position: fixed` drawer), nine pins covered by
`.map-vignette`, and ignored `z-index` values. As the AI inspects `#drawer` and
`.map-vignette`, agnt's cyan agent spotlight rings each one, and the receipt
reads *AI working · inspecting …*.

**The fix.** Three small edits: the drawer moves out of `<main>`, the transform
goes, the fade layer gets `pointer-events: none`. The AI reloads through the
proxy and runs the same check: zero issues. The panel compares the two runs
itself and shows **Verified · issues N → 0**, with each step listed.

**The tests.** The AI writes `tests/console.e2e.mjs`, two plain Playwright +
`node:test` tests, and runs them against an untouched copy of the original
app first: both fail, with the bug's own reasons (*drawer ends at x=1156 of
1536*, *.map-vignette intercepts pin 1*). On the fix, both pass. CI runs them
without agnt.

## How it's made

Recorded by the scripted demo engine against the real stack: a live daemon,
the reverse proxy injecting the bundle, a real `panel_message`, real
`PROXY EXEC` calls, real edits to a working copy of the
[Pulse Ops showcase](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/showcase/pulse-ops),
and a real `node --test` run. The take stops if any claim in the narration does
not hold. `make demo NAME=debug-to-e2e` re-records it.
