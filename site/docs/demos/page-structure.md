---
id: page-structure
title: "What's really on top"
description: A dashboard's filter menu loses its last option under the card below. agnt's Page structure view breaks the live page into its container boxes, tags every stacking context and containing block with its cause, draws them on the page, and names the problems; Claude fixes both causes from the outline it is sent.
---

import DemoVideo from '@site/src/components/DemoVideo';

# What's really on top

A filter menu opens and its last option disappears under the card below. It
looks clipped. It isn't: the menu's card is its own stacking context, so the
menu's z-index only counts inside it. agnt's Page structure view shows how
the page is built, box by box, and says why each box behaves the way it does.

<DemoVideo
  src="/video/page-structure.webm"
  poster="/img/page-structure-poster.webp"
  label="Demo: on a port operations dashboard the Region filter menu opens and its last option, East yard, is covered by the Berth schedule card. agnt's Page structure view (Tools → Page structure) lists three problems: the covered option, the card drawn over the menu, and a fixed toast trapped in the sidebar. Show on page draws every box colour-coded with a legend. The Throughput card is a stacking context because of its opacity, so the menu's z-index 100 only counts inside it; the sidebar's transform makes it the containing block of the fixed toast. Send to AI attaches the outline; Claude dims only the chart and moves the toast out of the sidebar, and the view reports no problems with the menu open." />

*Narrated, 1:21.*

**At a glance**

- **Problem:** the Region menu's last option can't be clicked, and a "saved" toast sits in the sidebar instead of the screen corner.
- **What agnt shows:** the page as nested boxes, each tagged with what it starts (positioned, containing block, stacking context, scroll or clip, flex or grid) and the CSS that causes it, plus the problems it finds.
- **agnt features:** the Page structure view (Tools → Page structure; [`__devtool.pageStructure()`](https://github.com/standardbeagle/agnt/blob/main/docs/mcp-tools.md)), Show on page, Send to AI, [`proxylog`](/api/proxylog) (panel messages) and `proxy exec`.
- **Result:** three problems → 0 with the menu open, and the toast in the corner of the screen.

## What happens

**The menu (0:00).** The video opens on the dashboard your AI coding
assistant built. The Region filter opens and its last option, *East yard*,
is under the *Berth schedule* card. The take checks the element at each
option's centre: only *East yard* is covered, by that card.

**Page structure.** agnt is introduced in plain words, then Tools → Page
structure analyses the live page. The summary counts boxes, positioned
elements, containing blocks, stacking contexts and scroll containers, and the
problem list names three: a click interception on *East yard*, the Berth card
drawn over the menu (overlap), and a containing-block trap on the toast.

**Show on page.** Every box that matters is drawn on the page in its kind's
colour, with a legend, each labelled with what it starts and why: the sticky
top bar, the Throughput card (stacking context, `opacity: 0.94`), the sidebar
(containing block, `transform`).

**Stacking context.** A stacking context is a layer the browser paints as one
piece. The card is dimmed with `opacity`, which makes it one, so the menu's
`z-index: 100` only counts inside the card, and the next card paints over it.

**Containing block.** A containing block is the box an element is positioned
against. The toast is `position: fixed`, meant for the screen corner, but the
sidebar's slide-in `transform` makes the sidebar its containing block.

**Send to AI.** The outline, with every tag, cause and problem, goes with the
message *The Region menu gets cut off*. Claude reads it from agnt's log, dims
only the chart and its note instead of the whole card, and moves the toast out
of the sidebar. After a reload `pageStructure()` reports no problems.

**Checked on the page.** The menu opens on top with every option clickable,
the Page structure analysis of the open menu reports no problems, *East yard*
takes the click, and the toast sits 18 px from the screen corner.

## How it's made

Recorded by the scripted demo engine
([`site/screenshots/engine/`](https://github.com/standardbeagle/agnt/blob/main/site/screenshots/README.md))
against a real daemon, proxy and agent session. The Structure view on screen is
agnt's own panel; the counts, tags and problems are read from it and from
`pageStructure()` through the `agnt mcp` server, and the take throws if a tag or
problem the voice names is missing. The dashboard is synthetic and served from a
working copy, so the fixes are real edits to the files the page loads. `make
demo NAME=page-structure` re-records it.
