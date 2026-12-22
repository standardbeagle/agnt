---
id: slow-loading
title: "One wait, not four"
description: A shift board loads through four loaders, one after another. agnt's API audit names the request waterfall, agnt's loading audit names the loader cascade, Claude starts the requests together behind one loader, and the same reload measures the wait at about a third.
---

import DemoVideo from '@site/src/components/DemoVideo';

# One wait, not four

A page can work and still make people wait for nothing. When each request
waits for the one before it, the loaders show up one at a time and the page
takes the sum of every request instead of the longest one. agnt's API audit
and loading audit measure both sides of that on your live page: the requests
the page made, and the loaders the viewer saw.

<DemoVideo
  src="/video/slow-loading.webm"
  poster="/img/slow-loading-poster.webp"
  label="Demo: a freight depot's shift board loads four panels, each behind its own loader, one after another. agnt's API audit reports a waterfall of four requests in a row; agnt's loading audit reports a cascade of four loaders. Claude starts the four requests together behind one loader for the whole board; on the same reload both audits come back clean and the loaders are on screen for about a third of the time." />

*Narrated, 0:57. The target app is a small shift board built for the video ([`upstream.mjs`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/slow-loading/upstream.mjs)).*

**At a glance**

- **Situation:** Your AI built a shift board for a freight depot. It works, but it loads one panel at a time.
- **agnt features:** the [`api_audit`](/api/api_audit) tool (waterfall detection over every fetch and XHR the page made) and the [`loading_audit`](/api/loading_audit) tool (loader cascade and fragmentation over agnt's loader timeline).
- **Result:** One `Promise.all` and one loader. Both audits come back clean, and on the same reload the time loaders are on screen goes from 3.0 s to 0.9 s.

## What happens

**Context (0:00).** The video shows the shift board, then reloads it on
camera: a loader in the Shift panel, then Routes, then Drivers, then Alerts.

**The API audit.** Claude calls `api_audit`. It reads agnt's record of every
request the page made and finds a waterfall: four calls in a row, each
starting when the one before it finished, with the time lost against running
them in parallel. Each panel is labelled with its request's order and time.

**The loading audit.** Claude calls `loading_audit`. It reads agnt's loader
timeline and finds the same problem as the viewer saw it: a cascade of four
loaders in the same board, each held up by a request, with the serial time
against the time if they had run in parallel.

**The fix.** Claude edits `app.js`: the four requests start together with one
`Promise.all`, and one loader covers the whole board instead of one per
panel.

**Measured again.** The same reload and the same two audits. No waterfall, no
cascade, and the time loaders are on screen drops to about a third.

## How it's made

Recorded by the scripted demo engine against the real stack: a live daemon,
the proxy injecting agnt's bundle into the app, and a real `PROXY EXEC` for
each audit, calling the same in-page functions the MCP `api_audit` and
`loading_audit` tools call. Every number on screen is read live from agnt's
own buffers, the fetch tracker and the loader timeline, on that reload. The
app's four endpoints answer after fixed delays, and none of them depends on
another. The take throws if agnt does not see four loaders and one 4-call
waterfall before the fix, if either audit still has a finding after it, or if
the loader time is not between a fifth and two fifths of what it was. `make
demo NAME=slow-loading` re-records it.
