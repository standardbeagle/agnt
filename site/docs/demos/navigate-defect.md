---
id: navigate-defect
title: "The defect is two pages in"
description: A customer disputes an invoice total. Your AI drives the running app to the invoice, measures it, follows the extra $450 through the API response to the source, fixes one line and re-checks on the page.
---

import DemoVideo from '@site/src/components/DemoVideo';

# The defect is two pages in

"Halyard says the total on INV-1042 is wrong. Find out why." The line items
add up to $1,650; the invoice asks for $2,100. Your AI drives the running app
there, works out where the extra $450 comes from, and checks the fix where the
customer looks.

<DemoVideo
  src="/video/navigate-defect.webm"
  poster="/img/navigate-defect-poster.webp"
  captions="/video/navigate-defect.vtt"
  label="Narrated demo: the user reports a wrong invoice total in agnt's panel; the AI navigates to Invoices and INV-1042 through the proxy, measures line items against the total, reads the API response that already carried the wrong total, fixes the double-counted overage in billing.mjs, reloads and re-checks: Verified, diff 450 to 0." />

*Narrated, with captions — 0:44.*

**At a glance**

- **Problem:** A customer says their invoice total is wrong.
- **Edge case:** The defect is two pages deep, and the page only displays what the API sent.
- **agnt features:** agnt's panel, navigation through the proxy, the [traffic log](/api/proxylog).
- **Result:** A one-line fix in `billing.mjs`. The same measurement reads diff 450 → 0, and the invoice list is right.

## What happens

**The report.** The user types one sentence into agnt's panel.

**The drive.** The AI navigates the app through the proxy, the same path as
`proxy {action:"navigate"}`. agnt's panel logs each hop as a step (*Opened
/invoices*), and the agent spotlight rings the INV-1042 row as the AI looks at
it.

**The measurement.** On the invoice it sums the line items against the total
due: $1,650 against $2,100. The spotlight rings the total it is reading.

**The cause.** The captured response for `GET /api/invoices/INV-1042` already
carries `"total": 2100`, so the page is not the culprit. In `billing.mjs` the
usage overage is added on top of line items that already include it.

**The fix.** One line. A reload through the proxy and the same measurement:
the panel compares both runs and shows **Verified · diff 450 → 0** on the
total. Back on the invoice list, INV-1042 reads $1,650.

## A fix this demo drove

Recording the two-hop navigation surfaced a real bug: after any page
navigation, `PROXY EXEC` hung permanently, because the frame id lived in a URL
marker that `location.assign` drops. Fixed in 0.15.4 by persisting frame
identity across in-frame navigations (`frames.js`).

## How it's made

Recorded by the scripted demo engine against the real stack: real panel
typing, real daemon navigation, real proxy-log reads and a real source edit.
`make demo NAME=navigate-defect` re-records it.
