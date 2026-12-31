---
id: visual-regression
title: "See what else moved"
description: A small style change makes the times on a home page easier to read, and pushes the seat number off a ticket on another page. agnt's snapshot tool compares four pages with their baseline and finds it.
draft: true
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# See what else moved

You ask for a change on one page, you look at that page, and it's right. But
pages share styles, so the change may show up on a page nobody opened. agnt's
`snapshot` tool keeps a picture of each page from before the change. Afterwards
it compares them, and tells your AI which pages are different and by how much.

<DemoVideo
  src="/video/visual-regression.webm"
  poster="/img/visual-regression-poster.webp"
  captions="/video/visual-regression.vtt"
  label="Demo: the website of a small observatory. Claude takes a baseline of its four pages with agnt, then makes the times on the home page bigger. The page looks right. The comparison shows that the ticket page changed too: agnt's difference picture marks the bigger times in red, and the seat number has been pushed off the ticket. Claude keeps the change to the home page's list and compares again. The ticket matches its baseline, and only the home page is different." />

*Narrated, 1:34. The app is a small observatory website made for the film.*

**At a glance**

- **Situation:** The times on the home page are hard to read, so you ask your AI to make them bigger.
- **agnt features:** the [`snapshot`](/api/snapshot) tool: `screenshot`, `baseline` and `compare`.
- **Result:** The first comparison finds two changed pages, one of them by accident. After the fix, only the home page is different.

## What happens

**The baseline.** Before it edits anything, Claude opens each of the four pages,
takes a screenshot through agnt and saves the set as a baseline.

**The change.** One number in the shared stylesheet makes the times bigger. On
the home page that looks right.

**The comparison.** Claude takes the same four pictures again. `compare` reports
that 0.77% of the home page is different, which was the point, and 0.53% of the
ticket page, which nobody asked for. The other two pages are at 0%.

**The difference picture.** agnt saves one for each page, with every changed
pixel in red. The ticket shows its times in the same style, so they grew too,
and the seat number no longer fits.

**The fix.** The shared style goes back to its old size, and only the home page's
list gets the bigger times. The next comparison finds the ticket at 0% and the
home page as the only one that changed.

## Try it

Ask your AI: *"Take a baseline of these pages before you change the styles, and
compare afterwards."* The [visual regression guide](/guides/visual-regression-testing-ai)
has the calls it makes.

## Limits

- The two pictures of a page must be the same size. If a change makes a page taller, `compare` reports the page as changed, but can't draw a difference picture.
- By default a page only fails the comparison when more than 1% of it differs, so both pages in the film pass. agnt names the smaller differences all the same, with their size and picture. That needs a version after 0.20.0; before it, they were not mentioned. Set `diff_threshold` lower to make them fail.

<MadeWithAgnt demo="visual-regression">

The screenshots, the baseline and all the comparisons came from the real `snapshot` tool during the recording. The percentages are read from its report, and the pictures laid over the page are the files it saved. Recording stops with an error if the ticket is not found, or if the fix leaves any page but the home page different. Claude's two edits to the stylesheet are scripted.

</MadeWithAgnt>
