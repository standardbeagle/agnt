---
id: live-page-queries
title: "Your AI can ask the page"
description: A person uses a checkout page and agnt's panel while your AI asks the live page what is open, what they did, what the network and console said, and how it is laid out. Every answer on screen is a real query's.
---

import DemoVideo from '@site/src/components/DemoVideo';

# Your AI can ask the page

Someone is trying a checkout page your AI just built. They pick express
delivery, type a promo code and press Apply, and nothing seems to happen. Only agnt's
own error card in the corner notices a console error and sends it to the AI.
They say so in agnt's panel. Beside them, your AI asks the live page one question
after another, and works out why from the answers.

<DemoVideo
  src="/video/live-page-queries.webm"
  poster="/img/live-page-queries-poster.webp"
  captions="/video/live-page-queries.vtt"
  label="Narrated demo: a person uses a checkout page, picks express delivery from a menu, types an expired promo code and presses Apply, and nothing shows. They say so in agnt's panel. A lane beside the page shows the AI's real queries and their answers: currentpage, proxylog for the panel message, interactions, the 422 response and the console error, get_incidents, the DOM mutation that added the message, a screenshot, inspect, and diagnoseLayoutIssues naming the clipped message. The AI moves the message out of the clipping box, reloads, replays the steps, and the layout check comes back clean." />

*Narrated, with captions — 1:25.*

**At a glance**

- **Problem:** A person presses Apply on a promo code and sees nothing.
- **Edge case:** The server answered, and the page wrote the reason, but a box that clips its overflow hides it.
- **agnt features:** [`currentpage`](/api/currentpage), the [traffic log](/api/proxylog) (`proxylog`), [`proxy exec`](/api/proxy#exec) with the [`__devtool` API](/api/frontend/overview), the [incident inbox](/api/get_incidents), agnt's [panel](/api/frontend/indicator).
- **Result:** A one-line fix in `app.js`. The message shows, and the layout check finds nothing.

## What happens

Each query in the lane is a real call to the `agnt mcp` server, the process
Claude Code starts, through the daemon and the proxy. The text in the lane is
trimmed from that call's own answer.

### What's on the page now

| Query | What came back |
|---|---|
| [`currentpage`](/api/currentpage) | *Checkout · Trailhead Outfitters*, `/checkout`, its load time, 0 errors, 0 interactions |

### What the person just did

| Query | What came back |
|---|---|
| [`proxylog {types: ["panel_message"]}`](/api/proxylog) | The message they sent from agnt's panel: *I pressed Apply and nothing happened?* |
| [`proxylog {types: ["interaction"]}`](/api/proxylog) | Their clicks and typing, in order: `#delivery-btn`, the Express option, `#promo`, `#apply` |

### What the network and console said

| Query | What came back |
|---|---|
| [`proxylog {types: ["http"], url_pattern: "/api/promo", raw: true}`](/api/proxylog) | `POST /api/promo → 422`, and the reason in the response body: *TRAIL10 expired on 30 November.* |
| [`proxylog {types: ["error"]}`](/api/proxylog) | The page's `console.error`: *Promo rejected: TRAIL10 expired on 30 November.* |
| [`get_incidents`](/api/get_incidents) | The same two, filed in the AI's incident inbox: the console error (error) and the 422 (warning) |

### What changed on the page

| Query | What came back |
|---|---|
| [`proxy exec __devtool.mutations.getHistory()`](/api/frontend/interaction-tracking) | `p#promo-msg` added to `#promo-box` with the expired text, about 150 ms after the click on `#apply` |

### How it looks and is laid out

| Query | What came back |
|---|---|
| [`proxy exec __devtool.screenshot(…)`](/api/frontend/overview) | A 669×601 picture of the order card, saved for the AI and shown in the lane: no message under the promo box |
| [`proxy exec __devtool.inspect('#promo-msg')`](/api/frontend/composite#inspect) | `visible: true`, 391×19 px: by its own styles the message is visible |
| [`proxy exec __devtool.diagnoseLayoutIssues()`](/api/frontend/layout-diagnostics#diagnoselayoutissues) | `clipped-descendant` on `#promo-msg`, clipped by `#promo-box` and its `overflow: hidden` |

### The fix

The rounded promo box keeps its corners with `overflow: hidden`, and the page
drew the message inside it. Claude moves the message just below the box (one
line in `app.js`), reloads through the proxy, and replays the person's steps
with `__devtool.fill` and `__devtool.clickElement`. The message
shows below the box, and `diagnoseLayoutIssues()` comes back with 0 findings across 56 elements.

## How it's made

Recorded by the scripted demo engine against the real stack: a real browser
session, real panel typing, a real AI session with an incident inbox, and real
`agnt mcp` tool calls whose answers fill the lane. The take fails if any query
errors or does not say what the narration says. `make demo
NAME=live-page-queries` re-records it.
