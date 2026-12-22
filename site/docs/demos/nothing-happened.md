---
id: nothing-happened
title: "Nothing happened"
description: A dispatcher clicks Assign driver, nothing happens, and she types two words into agnt's panel. From what agnt recorded, your AI works out which button she meant, then finds and fixes the invisible layer on top of it, the transform that put it there, and the crash behind it.
---

import DemoVideo from '@site/src/components/DemoVideo';

# Nothing happened

A dispatcher clicks a button on a busy dispatch board. Nothing happens, so she
types two words into agnt's panel: *nothing happened*. No selector, no
screenshot, not even which button. agnt recorded what she did, so your coding
assistant can work out the rest.

<DemoVideo
  src="/video/nothing-happened.webm"
  poster="/img/nothing-happened-poster.webp"
  label="Demo: on a dispatch board a click on Assign driver does nothing and the dispatcher types 'nothing happened' in agnt's panel. Claude reads agnt's interaction log: her last click hit an empty, invisible toast area, and no request, DOM change or error followed. agnt's layout check says that area covers Assign driver and is trapped inside the drawer by its transform. Claude moves it out and makes it click-through, presses the button through agnt, reads the TypeError, fixes the zone match that left the driver list empty, and her next click sends a real request and updates the row." />

*Narrated, 1:25.*

**At a glance**

- **Problem:** "Assign driver" ignores clicks, and the report is two words long.
- **What agnt recorded:** her last click, with the element it really hit and where; that no request, DOM change or error followed it.
- **agnt features:** [`proxylog`](/api/proxylog) (panel messages, interactions, requests, mutations, errors), [`currentpage`](/api/currentpage), `diagnose` (`layout` runs the [layout diagnostics](/api/frontend/layout-diagnostics): click-interception and containing-block-trap; `click`: obstructed), [interaction tracking](/api/frontend/interaction-tracking), `inspect` and `proxy exec` through agnt.
- **Result:** three problems fixed in the source. Her next click sends `POST /api/orders/2481/assign → 200`, the row updates, and the layout check reports nothing.

## What happens

**The click (0:00).** The video opens on the dispatch board your AI coding
assistant built: a sidebar, a toolbar with filters, a table of orders and an
order drawer. The dispatcher has ORD-2481 open and clicks *Assign driver*.
Nothing happens. A label says what should have happened: the order goes to a
driver.

**Two words.** She types *nothing happened* into agnt's panel and sends it.

**Reading the record.** agnt is introduced in plain words. Claude reads her
message from agnt's log (`proxylog`, panel messages), checks the page with
`currentpage` (no errors), then reads her last click from the interaction
log: it hit `div#toasts`, an element with no text that is not a control, at
the point she clicked. A query of requests, DOM changes and errors since that
click comes back empty.

**Which button.** `diagnose layout` runs agnt's layout checks on the live page.
Its click-interception finding says the center of `#assign-driver` resolves to
`#toasts`: the empty box is on top of *Assign driver*. That is the button she
meant. `diagnose click` on that button agrees: obstructed by `#toasts`.

**Why it's there.** The same call reports a containing-block trap, and
`inspect('#toasts')` spells it out: the toast area is `position: fixed`,
z-index 20, and its containing block is `#drawer`, because of the drawer's
slide-in `transform`. Instead of floating over the board, it sits on the
drawer's footer, over the button.

**Fix 1.** Claude moves the toast area out of the drawer, to the foot of the
board, and makes it click-through when it is empty (`pointer-events: none`,
with the toasts themselves clickable). After a reload the same check reports
no findings (was 2).

**Fix 2.** Claude presses the button through agnt (`proxy exec`). Now the
click reaches the handler, and agnt's log records `TypeError: Cannot read
properties of undefined (reading 'value')` at `app.js:51`; no request went
out. agnt's own incident card for the crash appears too, marked *Sent to your
AI*; the dispatcher closes it later. The driver list is empty: the code matches the
order's zone, `North`, against drivers' zones written `north`. One line makes
the match case-insensitive, and after a reload the list has the zone's
drivers, nearest first.

**She clicks again.** A real `POST /api/orders/2481/assign` returns 200, the
row reads *Assigned · Priya N.*, a toast confirms it at the foot of the board,
and agnt's log shows the request and the DOM changes in the order table. The
layout check still reports nothing, with the toast on screen.

## How it's made

Recorded by the scripted demo engine
([`site/screenshots/engine/`](https://github.com/standardbeagle/agnt/blob/main/site/screenshots/README.md))
against a real daemon, proxy and agent session. Every query on screen is a real
call to the `agnt mcp` server, the same process Claude Code starts, and every
answer shown is read from that call. The board is synthetic and served from a
working copy, so the fixes are real edits to the files the page loads. The
take throws if any claim the voice makes does not hold. `make demo
NAME=nothing-happened` re-records it.
