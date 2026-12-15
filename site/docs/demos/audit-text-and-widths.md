---
id: audit-text-and-widths
title: "Find it before your customers do"
description: A ferry booking page looks finished in English on a laptop. agnt's responsive risk check, responsive audit and text check find the timetable that won't fit a phone and the German words that get cut off, then come back clean in both languages at three widths.
---

import DemoVideo from '@site/src/components/DemoVideo';

# Find it before your customers do

You check a page in your language, on your screen. Your customers have other
ones. agnt checks the live page for parts that can't shrink, loads it at phone,
tablet and desktop width, and measures text that is cut off.

<DemoVideo
  src="/video/audit-text-and-widths.webm"
  poster="/img/audit-text-and-widths-poster.webp"
  label="Demo: a ferry booking page looks finished in English on a laptop. agnt's responsive risk check names a timetable that can't go under 720 pixels and two buttons too small for a thumb; the responsive audit shows the prices off the screen on a phone; in German, the text check measures how much of two labels is hidden. After Claude's fix both languages are clean at all three widths." />

*Narrated, 1:08. The target app is a made-up ferry booking page, built for the video ([`upstream.mjs`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/audit-text-and-widths/upstream.mjs)).*

**At a glance**

- **Situation:** Your AI built a booking page that looks finished in English, on a laptop.
- **agnt features:** `checkResponsiveRisk` and `checkTextFragility` (**Responsive Risk** and **Text Fragility** in the panel's Audit menu), the [`responsive_audit`](/api/responsive_audit) tool, and [responsive mode](/api/frontend/responsive-mode) to show the phone width.
- **Result:** Nothing is cut off and nothing runs off the screen, in English and German, at 375, 768 and 1440 px.

## What happens

**Predicted.** At laptop width nothing is broken. `checkResponsiveRisk()` names
the timetable's 720 px minimum, the phone widths it won't fit, and two 26 px
buttons.

**Proven.** `responsive_audit` loads the page at three widths. At 375 px the
timetable runs off the side, and the prices with it.

**German.** The same page with longer words. `checkTextFragility()` reports two
labels clipped with no ellipsis, and how many pixels of each are hidden. One of
them is the Book button.

**The fix.** A container query stacks the timetable on narrow screens, the small
buttons grow to 44 px, and the labels may wrap.

**Checked again.** Both languages, all three widths: no findings from the
responsive audit and no cut-off text.

## How it's made

Recorded by the scripted demo engine against the real stack: a live daemon, the
proxy injecting agnt's bundle, and a real `PROXY EXEC` for each check, calling
the same in-page function the `responsive_audit` tool calls. The video lists the
risk findings the story uses, not the full report, which also lists every block
wider than 320 px. The take throws if the prices are still on the phone's
screen before the fix, if the labels are not clipped, or if any finding is left
in either language at any width afterwards. `make demo NAME=audit-text-and-widths` re-records it.
