---
id: flow-history
title: "Every page. Every API call."
description: "agnt's flow recorder records a whole click-through of an order desk, names an N+1, a duplicate profile fetch, a computable cart count and two React render storms with evidence, and proves the fixes by recording the flow again: 18 API calls down to 4."
---

import DemoVideo from '@site/src/components/DemoVideo';

# Every page. Every API call.

Some API waste only shows up across a whole flow: a list that fetches every
row again, a profile asked for by two components on every page, a count the
page could have added up itself. No single page reports it, and it gets past
code review. agnt's flow recorder (Pro) records every page and every API call
while you click through, names the waste with evidence, and records the flow
again to prove the fix.

<DemoVideo
  src="/video/flow-history.webm"
  poster="/img/flow-history-poster.webp"
  label="Demo: on a three-page React order desk, the flow recorder records Orders, one order, then the cart: 3 pages, 18 API calls and 5 findings. An N+1 of 8 status calls after the order list, the same profile fetched 6 times by the header and sidebar, a cart count the page could compute from the cart, and render storms in the order rows and the updated stamp. Claude fixes all four in the source, the flow is recorded again, and the compare shows 18 API calls down to 4, summed request time 987 ms to 244 ms, and 5 of 5 findings fixed." />

*Narrated, 1:23. The target app is Ledgerline, a small React order desk with its own API, written for the video ([`app-src/`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/flow-history/app-src)).*

**At a glance**

- **Situation:** The order desk works, but every page makes more calls than it needs to.
- **agnt features:** the [`flow` tool](../guides/api-flow-waste-ai.md) (Pro): `flow start`, `flow stop` with its findings report, and `flow compare` of two recordings; the free React render tracker.
- **Result:** 18 API calls down to 4 for the same flow, 987 ms of summed request time down to 244 ms, and every finding fixed.

## What happens

**Context (0:00).** The video opens on the order desk and says what agnt is.

**Record (0:16).** `flow start`, then the flow: Orders, one order, the cart.

**Findings (0:25).** `flow stop` reports 3 pages, 18 API calls and 5 findings,
each highlighted on the page as it is read out:

- **N+1:** the orders page loads the list, then 8 calls for each order's status, one per row.
- **Duplicate call:** the header and the sidebar each fetch the same profile, 6 times across the flow.
- **Computable call:** the cart asks the server for a count that is the sum of the cart it already holds.
- **React render storms:** the order rows re-render hundreds of times a second with nothing changed, and the "updated" stamp sets state every 30 ms (the React render tracker, free).

**Fix (0:56).** Claude fixes all four kinds: the status goes into the order
list, one shared profile request per session, the count is computed from the
cart, and the rows are memoized while the "updated" stamp ticks once a second
on its own.

**Prove it (1:03).** The same flow is recorded again, and `flow compare`
shows 18 API calls down to 4, response bytes 1327 to 928, summed request time
987 ms to 244 ms, and 5 of 5 findings fixed.

## Honest about the take

- The recordings, the findings and the compare are agnt's own output, read
  from the real `flow` tool through `agnt mcp`, licence check included. The
  take throws unless the report finds the N+1 of 8, the profile fetched 6
  times, the computable cart count, a render storm of hundreds a second, 18
  calls before and 4 after, and every finding fixed.
- Claude's side is scripted: its four edits ([`fixes.mjs`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/flow-history/fixes.mjs))
  land in the demo's working copy, and the take fails if any edit does not
  apply.
- The narration says "four" fixes for five findings because it counts kinds:
  the two render storms are fixed together.
