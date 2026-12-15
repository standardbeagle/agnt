---
id: element-context
title: "Three levels up"
description: "A help tooltip opens far from its icon. Picked with agnt's element picker, the tooltip goes to your AI with its parent chain, the containing block and stacking context marked; the message names the settings panel three levels up as the trap, and Claude removes the transform behind it. Then an invite link spills out of its card: the user picks the row around it, and the message lists the row's children with the link flagged."
---

import DemoVideo from '@site/src/components/DemoVideo';

# Three levels up

A help tooltip opens far from its icon. The code that places it measures the
icon correctly, so nothing in the tooltip itself is wrong. The cause is a
parent three levels up. When you pick an element with agnt, your AI gets where
it sits, not just its name. It works in the other direction too: pick a
container, and your AI gets its children, with the one that overflows flagged.

<DemoVideo
  src="/video/element-context.webm"
  poster="/img/element-context-poster.webp"
  label="Demo: on a workspace settings page the help tooltip for Recording retention opens far from its icon. The user picks the tooltip with agnt's element picker; the attachment chip shows a breadcrumb of its parents with the settings panel marked as its containing block because of a transform. The message Claude receives lists the tooltip as position fixed, its containing block as the panel (transform: matrix(1, 0, 0, 1, 0, 0)), a trap, and the ancestors nearest first with the panel third. Claude finds the panel's entrance animation holding its last frame, translateY(0), stops it holding that frame, and after a reload the containing block is the viewport and the tooltip opens beside its icon. Further down the page an invite link spills out of its card. The user picks the row around it, and the second message lists the row's three children with their sizes, the link marked as overflowing right. Claude lets the link shrink, and the row fits its card." />

*Narrated, 1:30.*

**At a glance**

- **Problem:** a `position: fixed` tooltip, placed from its icon's position on screen, opens far from the icon.
- **What agnt sends:** the picked element with its ancestor chain up to `<body>` (trivial wrappers folded), the containing block and the nearest stacking context marked with their causes, and up to 8 children plus any child that overflows or overlaps. The chip shows it as a breadcrumb; the message carries it as indented lines.
- **agnt features:** the element picker (panel → Element), the attachment breadcrumb, [`proxylog`](/api/proxylog) (panel messages), and [`__devtool.elementContext()`](https://github.com/standardbeagle/agnt/blob/main/docs/mcp-tools.md) through `proxy exec`.
- **Result:** one line of CSS per problem. The containing block is the viewport again and the tooltip opens beside its icon; the invite link is cut short with an ellipsis and stays inside its row.

## What happens

**The tooltip (0:00).** The video opens on the settings page your AI coding
assistant built. The help icon next to *Recording retention* opens its tooltip
well away from the icon; the label gives the offset the take measured.

**Pick it.** agnt is introduced in plain words. The user picks the tooltip
with agnt's element picker. Hovering the attachment chip shows the breadcrumb:
`body › main.page(grid) › section.panel(transform → containing block) ›
div.fields(grid) › div.field(flex) › div#retention-tip.tip`.

**The message the AI receives.** The user sends *This tooltip opens in the
wrong place*. Claude reads the message from agnt's log, and the video shows
its lines, with the long selector paths left out: the tooltip is `position: fixed`; its containing block
is `section.panel` (`transform: matrix(1, 0, 0, 1, 0, 0)`), *a trap: not the
viewport*; and in the ancestors, nearest first, the panel is the third,
marked *CONTAINING BLOCK of this element*.

**The fix.** The panel's entrance animation uses fill mode `both`, so it
holds its last frame, `transform: translateY(0)`, for good. That moves
nothing, but any transform makes the panel the containing block of fixed
descendants, so the tooltip's screen coordinates are applied inside the panel.
Claude changes the fill mode to `backwards`, and the transform is gone once
the animation ends. (Ending the keyframes on `transform: none` is not enough:
the held frame still computes to an identity matrix.) After a reload, `elementContext('#retention-tip')` reports the viewport as its
containing block.

**Checked on the page.** The help opens again, and the tooltip sits exactly
where the code placed it: 10 px right of the icon.

**The other direction: a row and its children.** Further down the same page,
an invite link spills out of its card. This time the user picks the row around
the link, not the link, and sends *This link runs out of its card*. The message
lists the row's three children, each with its size and display, and one carries
a flag: `code.link … ⚠ overflows right`. A flex item does not shrink below its
unbroken text unless `min-width` is 0, so Claude sets that on the link and lets
an ellipsis cut the text. After a reload, `elementContext('#invite')` flags no
child, and the link ends inside the row.

## How it's made

Recorded by the scripted demo engine
([`site/screenshots/engine/`](https://github.com/standardbeagle/agnt/blob/main/site/screenshots/README.md))
against a real daemon, proxy and agent session. The pick is a real pick in
agnt's panel, the breadcrumb is read from the chip, and the message lines on
screen come from the two agnt delivered, read back through the `agnt mcp`
server.
The take throws if any claim the voice makes does not hold. The page is
synthetic and served from a working copy, so each fix is a real edit to the file
the page loads. `make demo NAME=element-context` re-records it.
