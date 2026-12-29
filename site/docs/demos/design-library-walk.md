---
id: design-library-walk
title: "Every font. Every button."
description: A room booking app looks consistent but draws its buttons seven ways. agnt's design library records a walk through it, names the component and file behind each style, and measures the clean-up.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Every font. Every button.

An app built one page at a time can look consistent and still draw the same
button seven ways. No page shows it, because no page holds all seven. agnt's
design library (Pro) can record the pages you open, group the styles it finds,
and link each one to the component and file that draw it. Recording a walk is
newer than agnt 0.19.0, so it needs a later release.

<DemoVideo
  src="/video/design-library-walk.webm"
  poster="/img/design-library-walk-poster.webp"
  label="Demo: a four-page React room booking app is walked while agnt's design library records it. The library shows seven button styles, two of them almost the same, and a billing page that asks for the brand font but never loads it. Each style names its component and file, and Show on the live page outlines the Pay button in the app. Claude gives seven components one shared button and loads the font on billing. A second walk compares seven button styles down to two and two fonts down to one." />

*Narrated. The target app is Roomkey, a small React booking app written for the video ([`app-src/`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/design-library-walk/app-src)).*

**At a glance**

- **Situation:** The app looks consistent, but every component draws its own button, and one page never loads the brand font.
- **agnt features:** the [design library](../features/design-library.md#record-the-pages-you-walk) (Pro), recorded from agnt's panel, its live page, and the `design_library` tool's `summary` and `compare`.
- **Result:** 7 button styles down to 2, 2 fonts down to 1.

## What happens

1. **Start.** Nothing is read until Start is pressed in agnt's panel.
2. **Walk.** Rooms, one room, Team, Billing. Each page is read as it opens.
3. **Library.** Stop saves it: seven button styles, two of them nearly the same, and a brand font that never loads on Billing.
4. **Trace.** Each style names its component and file, and "Show on the live page" outlines that exact button in the app.
5. **Fix and prove.** Claude reads the same library, gives the seven components one shared button and loads the font on Billing. The same walk is recorded again and the two are compared.

## Limits

- Only the pages you open are read.
- Component names are found for React apps. The file shows when a development server serves each source file under its own name, as Vite does.

You can do the same walk [on your own app](../features/design-library.md#record-the-pages-you-walk).

<MadeWithAgnt demo="design-library-walk">

- The recordings, the library and the comparison are agnt's own, license check included. The take throws unless it finds exactly 7 button styles and 2 fonts before, and 2 and 1 after, and unless the outline lands on the Pay button.
- Claude's side is scripted: its edits ([`fixes.mjs`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/design-library-walk/fixes.mjs)) land in the demo's working copy, and the take fails if one does not apply.
- "Open the library" opens a new tab. The film opens it in the same one, because the recorder films one tab.
- The library's own policy blocks anything added to it, so the film's browser is told to ignore that policy in order to draw its cursor and labels. The product does not.

</MadeWithAgnt>
