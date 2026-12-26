---
id: video-builder
title: "A spec in. A narrated video out."
description: Your AI coding assistant writes a demo spec for the feature it just built, and agnt's demo engine records it through the real proxy, voices it, stops it on a pacing lint, and assembles the narrated video once the fix is in.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# A spec in. A narrated video out.

A feature isn't finished until somebody can see it. agnt's demo engine turns a
short spec into a narrated, captioned video of your running app. Your AI
coding assistant writes the spec, the engine records it in a real browser
through agnt's proxy, and a strict pacing lint stops the render before a
sloppy cut ships.

<DemoVideo
  src="/video/video-builder.webm"
  poster="/img/video-builder-poster.webp"
  label="Demo: on a release-notes page with a new team filter, Claude writes a demo spec (a browser segment, three narrated lines, a closing card) and agnt's demo engine records it through its own proxy. The strict pacing lint stops the render because the closing card runs 5 seconds. Claude shortens the card to 3 seconds and reassembles from the same takes and cached voice; the lint is clean and the finished narrated video plays." />

*Narrated, 1:20. The app is a small release-notes page made for the film.*

**At a glance**

- **Situation:** Your AI just shipped a team filter for a release-notes page, and the feature needs a demo video.
- **agnt features:** the demo engine in agnt's repository: browser scripts recorded through agnt's proxy, narration with captions timed to moments in the recording, and the strict pacing lint.
- **Result:** A narrated, captioned video of the new feature, written by the AI and recorded against the running app. The lint caught the one pacing problem before it shipped.

## What happens

**Context (0:00).** The video shows the release-notes page and uses the new
filter once.

**The spec.** Claude writes `release-filter/demo.json`: one browser segment
that drives the page, three narrated lines, a closing card, and
`"lint": {"strict": true}`. The browser segment runs a short script, not shown
on screen, that clicks the Design filter and checks that design changes are
left on the page.

**Record.** agnt's demo engine runs that spec for real while the video is
recording. It starts its own proxy in front of the same app, records the
script in its own browser, and voices each line. The lines in the terminal are
the engine's own output.

**The lint stops it.** The draft's closing card runs 5 seconds, longer than
the 3 second limit, and it is a still picture with no voice. The strict lint
reports `outro-long` twice, for the long card and for the 3.6 seconds of picture
after the last word, and no video is written.

**Fix and reassemble.** Claude changes the card's `dur` from 5 to 3 and runs
`--assemble-only`. That reuses the recorded takes and the cached voice, so
nothing is re-recorded or re-voiced. This time the lint is clean.

**The finished video** plays on the page, served back through the proxy:
narrated and captioned. Each caption is tied to a moment in the recording, so on
a slower machine the voice still lines up with the picture.

## Run it in the repository

The demo engine ships in agnt's open source repository rather than the
installed `agnt` command. Run `make demo NAME=<name>` in the repository to
record a film again when your app or agnt changes. The engine and its driver
API are documented in
[`site/screenshots/README.md`](https://github.com/standardbeagle/agnt/blob/main/site/screenshots/README.md).

<MadeWithAgnt demo="video-builder">

The demo engine ran twice during this recording, once to capture the draft and once with `--assemble-only`, and every line of terminal output and the finished clip at the end came from those real runs. Nothing on screen is replayed. The waits while the engine recorded and assembled the video were cut out. Claude's side is scripted, with the film's plan and the shorter card prepared in advance.

</MadeWithAgnt>
