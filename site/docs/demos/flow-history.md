---
id: flow-history
title: "Every page. Every API call."
description: "agnt's flow recorder records a whole click-through of an order desk, names an N+1, a duplicate profile fetch, a computable cart count and two React render storms with evidence, and proves the fixes by recording the flow again: 18 API calls down to 4."
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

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
  label="Demo: on a three-page React order desk, the flow recorder records Orders, one order, then the cart: 3 pages, 18 API calls and 6 findings. An N+1 of 8 status calls after the order list, the same profile fetched 6 times by the header and sidebar, a cart count the page could compute from the cart, and render storms in the page, its filters and the order rows. Claude fixes all four in the source, the flow is recorded again, and the compare shows 18 API calls down to 4, summed request time 1002 ms to 248 ms, and 6 of 6 findings fixed." />

*Narrated, 1:53. Ledgerline is a small React order desk with its own API, made for the film.*

**At a glance**

- **Situation:** The order desk works, but every page makes more calls than it needs to.
- **agnt features:** the [`flow` tool](../guides/api-flow-waste-ai.md) (Pro): `flow start`, `flow stop` with its findings report, and `flow compare` of two recordings; the free React render tracker.
- **Result:** 18 API calls down to 4 for the same flow, 1002 ms of summed request time down to 248 ms, and every finding fixed.

## What happens

**Context (0:00).** The film opens on the order desk.

**Record (0:14).** `flow start`, then the flow: Orders, one order, the cart.

**Findings (0:32).** `flow stop` reports 3 pages, 18 API calls and 6 findings,
each highlighted on the page as it is read out:

- **N+1:** the orders page loads the list, then 8 calls for each order's status, one per row.
- **Duplicate call:** the header and the sidebar each fetch the same profile, 6 times across the flow.
- **Computable call:** the cart asks the server for a count that is the sum of the cart it already holds.
- **React render storms:** the "updated" stamp sets state every 30 ms, so the page, its filters and every order row re-render, the rows 280 times in a second with nothing changed (the React render tracker, free).

**Fix (1:22).** Claude fixes all four kinds: the status goes into the order
list, one shared profile request per session, the count is computed from the
cart, and the rows are memoized while the "updated" stamp ticks once a second
on its own.

**Prove it (1:32).** The same flow is recorded again, and `flow compare`
shows 18 API calls down to 4, response bytes 1369 to 970, summed request time
1002 ms to 248 ms, and 6 of 6 findings fixed.

<MadeWithAgnt demo="flow-history">

Both flow recordings, the findings and the compare numbers came from agnt's real `flow` tool through `agnt mcp`, licence check included. Claude's side is scripted, applying four prepared edits to the app's source (the narration counts four fixes for six findings because the three render storms are fixed together).

</MadeWithAgnt>
