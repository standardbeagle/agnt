---
id: design-library
draft: true # until the video is rendered, approved and published
title: "Four pixels off"
description: A seven-page site has 14 small spacing slips nobody can spot. agnt's design library puts each one beside the usual spacing, previews the fix on the live page, and your AI makes the edits.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Four pixels off

A site built one page at a time drifts: a card with 20px of padding here, 24px
everywhere else. Nobody sees one of them, and together they make the site look
careless. agnt's design library reads every page and puts each stray value
beside the usual one.

<DemoVideo
  src="/video/design-library.webm"
  poster="/img/design-library-poster.webp"
  label="Demo: a made-up music school's seven-page site. agnt's design library reads every page and lists 14 spacing differences. The three price cards have 20px of padding where the usual is 24px. The live page outlines them and previews the merge, the AI removes the line from the stylesheet, and the page reports that it is merged. After the other thirteen, the library lists none." />

*Narrated. The music school and its spacing slips were made for the film.*

**At a glance**

- **Situation:** Seven tidy-looking pages with 14 small spacing slips.
- **agnt features:** the [design library](../features/design-library.md), its spacing differences and the live page (Pro).
- **Result:** 14 differences become none, one line of CSS each.

## What happens

**The library.** Your AI runs `design_library {action: "crawl"}`. agnt opens the
seven pages and collects the colors, text styles, spacing and components the
browser drew.

**A difference.** The price cards stand beside the usual card, with the padding
tinted. The line of CSS that makes the difference is marked.

**The live page.** The running site opens with the three cards outlined.
**Merged: 24px** previews the change without touching your code. When the code
changes, the page says so.

**The rest.** Your AI reads the same list and makes the other thirteen edits.
The library is read again and finds none.

## Limits

- The library compares pages in a window 1280px wide. Spacing that differs only
  on phones is not covered.
- A difference can be deliberate. The library shows it; you decide.

You can [try the same site in your browser](../live-demos.md), with nothing to
install.

<MadeWithAgnt demo="design-library">

The crawl, the library, the live page and its preview are real, run in an isolated test environment. The AI is scripted: its calls are real calls to agnt, and its edits are the ones the library recommends.

</MadeWithAgnt>
