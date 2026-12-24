---
id: redesign-component
title: "Design one card. Change them all."
description: Pick one component on the running page and redesign a copy of it by hand with agnt's Redesign. Your coding assistant gets the exact changes and design tokens, edits the shared component, and every instance follows.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Design one card. Change them all.

You know what the card should look like. Putting it into words is the slow
part. **Redesign** gives you an editable copy of one component, in its own
place on the running page. Move its parts, change its type and colours, compare
before and after, then send it. Your coding assistant gets each change as an
exact value or a design token, and makes it in the component's source.

<DemoVideo
  src="/video/redesign-component.webm"
  poster="/img/redesign-component-poster.webp"
  label="Demo: a music venue's Posters page shows six one-ink posters on bright paper. Its listings page shows the same gigs as six plain white cards. One card is picked in Inspect and opened with Design, Redesign this element. On the copy, the moth picture is dragged to the top and enlarged, the band name is set in the poster typeface at 46px, the background takes the --stock colour token and the corners become square. A review shows before and after with five changed elements. Claude's terminal shows the message, then its edits to gig-card.js and styles.css. The reloaded page shows all six cards in the new design, each on its own paper colour. Buying a Slow Ferry ticket takes the count from 6 to 5." />

*Narrated, 2:37. Tympan is a small music venue's site made for the film.*

**At a glance**

- **Problem:** Your coding assistant built a tidy listings page where every gig card looks the same. You can picture a better card, but "make it pop" won't describe it.
- **Edge case:** Each gig has its own paper colour. If the new background were a fixed yellow, all six cards would turn yellow.
- **agnt features:** Inspect, **Design → Redesign this element**, the board's Properties with the page's own fonts and colour tokens, the Before and After review, and **Send to AI**. Reference: [On-page design](../features/on-page-design.md).
- **Result:** The changes reach Claude through `agnt run` and land in one card template and its styles. All six cards change, each on its own paper, and **Buy ticket** still works.

## What happens

**Result first (0:00).** The film opens on the finished cards: one was
designed by hand, and all six changed.

**The posters (0:05).** Tympan prints its own posters, one dark ink on bright
paper. Its listings page is six white cards, with the band, date and price all
at the same size and weight.

**Pick one card (0:34).** Pick **Inspect** in agnt's panel and click the
Moth Parade card. In the style editor, **Design → Redesign this element** puts
an editable copy where the card sits. The source files stay as they were until
you send the design.

**Move the picture (0:51).** Properties is moved beside the card. The moths
are dragged from fourth place to the top, the width becomes 100%, and the
height slider goes from 42px to 105px.

**Set the band name (1:06).** The font picker lists the page's own font
tokens. The name takes `--font-poster`, and its size goes from 15px to 46px.

**Choose the paper (1:16).** The background takes `var(--stock)`, a token
that each gig sets to its own paper colour. Then the corners go from 12px to
square.

**Review and send (1:36).** **Send to AI** first shows the card before and
after, and lists the changes in all five changed elements. Sending it opens
agnt's panel with the message that went to Claude.

**Into the source (1:49).** Claude's terminal shows lines from the message
as it arrived, including the instruction to use the token and not write its
value. It reorders the template in `gig-card.js`, then edits `.gig`,
`.gig-band` and `.gig-art` in `styles.css`.

**Six cards (2:04).** The page reloads from the source, with no preview left
on it. All six cards have the new order, type, picture size and square corners,
and each has its own paper colour.

**Still the real page (2:15).** Each card still shows its tickets remaining.
Buying a Slow Ferry ticket takes the count from 6 left to 5, and the ticket
appears in the sidebar.

<MadeWithAgnt demo="redesign-component">

The Inspect click, the drag, every edit in Properties, the review, the message and its delivery through `agnt run` are all real. Claude is a scripted stand-in: it reads the changes from agnt's message, edits `gig-card.js` and `styles.css`, reloads the page and replies with a toast. The film stops with an error unless all six reloaded cards match the design made on the board.

</MadeWithAgnt>
