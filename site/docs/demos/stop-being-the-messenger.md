---
id: stop-being-the-messenger
title: "Stop being the messenger"
description: A click crashes the page, and before anyone can open dev tools the error is in Claude's session with its file and line. One fix, the same click, no new error.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Stop being the messenger

Open dev tools, copy the red text, switch windows, paste, explain. If your AI
can't see the browser, that is your job. This film takes it away.

<DemoVideo
  src="/video/stop-being-the-messenger.webm"
  poster="/img/stop-being-the-messenger-poster.webp"
  label="Demo: a click on a map pin throws. While the voice lists the copy-and-paste chores, the error has already reached Claude's session with its file and line. The line is fixed and the same click answers." />

*Narrated, with captions. About 0:51.*

**At a glance**

- **Problem:** A click does nothing, and the error is only in the browser.
- **agnt features:** errors sent to the session by themselves (`agnt run`, or [`agnt incidents watch`](/demos/any-tool-incidents) for any other tool).
- **Result:** The error arrives in under a second with file and line; after the fix, the same click works and no new error arrives.

## Limits

agnt types errors into coding tools it wraps with `agnt run`. Through MCP
alone, your AI has to ask for them: see
[what agnt doesn't do](https://github.com/standardbeagle/agnt#what-agnt-doesnt-do).

<MadeWithAgnt demo="stop-being-the-messenger">

The browser crash, its file and line, and the elapsed time from click to arrival were all measured live from agnt's session stream during the recording. The code edit is scripted so the film runs the same way every time.

</MadeWithAgnt>
