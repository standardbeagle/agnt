---
id: hero-tidepool
title: "You saved $0"
description: A finance dashboard tells its owner she saved $0.00 because one API call failed. agnt catches the real 500, Claude reproduces it with chaos and fixes it, agnt verifies the fix against the real flaky backend, then a design audit and a sketch turn it into a calm ocean dashboard.
---

import DemoVideo from '@site/src/components/DemoVideo';

# You saved $0

Tidepool's cash-flow API hiccups once, and the dashboard tells Maren she
saved **$0.00** this year. Nothing on the page says anything went wrong. In
one continuous take, agnt catches the failure, your coding assistant fixes
it, agnt verifies the fix, and the bank portal becomes a light, calm finance
dashboard.

<DemoVideo
  src="/video/hero-tidepool.webm"
  poster="/img/hero-tidepool-poster.webp"
  label="Demo: a finance dashboard shows $0.00 net cash flow after a real backend 500; agnt files an http_5xx incident; a chaos rule reproduces it and agnt flags the swallowed error; Claude adds a retry and an error state, the same chaos is now reported and agnt marks it verified; the real flaky backend fails once, the retry succeeds and agnt's 500 card turns verified; the design audit scores the dated page and names its problems, the tide restyle raises the grade; three sketched circles become three live goal rings; a full-frame wipe goes from $0.00 to the finished dashboard." />

*Narrated, with captions. About 1:35.*

**At a glance**

- **Problem:** A finance dashboard says you saved $0.00 this year, with no error.
- **Edge case:** A flaky network: the server fails once and the page swallows it.
- **agnt features:** The [incident inbox](/api/get_incidents), [chaos](/features/chaos-engineering), the [design audit](/api/frontend/quality-auditing#auditdesign), [sketch mode](/api/frontend/sketch-mode).
- **Result:** The page reports the failure, agnt's 500 card turns Verified against the real flaky backend, the design grade climbs, and three sketched circles become three live goal rings.

## What happens

**$0.00 (0:00).** The film opens on context: your coding assistant just built
this finance app. The page loaded while the backend's cold cache answered one
real 500; it catches the error and computes a total from nothing. Labels say
what is wrong and what should be there instead ($27,532, or an error).

**The real 500 (0:14).** agnt is introduced in plain words, on screen and in
the voice. The proxy saw the response, so agnt files an
`http_5xx` incident (`GET /api/cashflow → 500`, with the backend's error
body) and shows its card. Claude pulls it with `get_incidents`.

**Reproduce, fix, verify (0:23).** agnt's chaos simulates the hard edge case, a flaky network: a real chaos rule returns 500 on
`/api/cashflow`; the page shows $0.00 again and agnt files a
`chaos_swallowed_error`. Claude's edit makes `getJSON` check the status and
retry twice with backoff, and replaces the empty `catch` with
`console.error` and an error state with *Try again*. Under the same chaos the
page now says so; agnt's card turns to "Failure now reported by the page",
and no new swallowed error is filed.

**Verified (0:40).** Chaos off, and the real flaky backend once more:
the first call 500s, the retry gets a 200 and the page shows **$27,532.00**.
agnt's 500 card says only "Succeeded on retry · no change observed", because a
success on the page load that failed is not a fix. After a reload the same
request answers 200 (was 500) and the card's stepper reaches **Verified**.

**Design audit (0:47).** `auditDesign()` scores the page (grade and findings
read live). Claude restyles it in tide tones with fluid charts (the retry
stays), and the re-audit grade climbs: the take requires at least 15 more points
and an A or B.

**Sketch to section (1:02).** agnt's sketch mode: three circles drawn over the empty Goals
panel, attached to a panel message, sent. Claude reads the message from
`proxylog` and the shapes from `__devtool.sketch.toJSON()`, then writes
`goals.js`. Three live goal rings appear in the drawn slots, shown beside the
sketch.

**The reveal (1:23).** A full-frame wipe from the $0.00 portal to the
finished dashboard, then the tagline split across the cut to the end card:
"agnt. Give your AI … eyes."

## Why it is truthful

- The app is the Tidepool Finance showcase
  (`site/screenshots/showcase/tidepool-finance`), run from a per-demo copy.
  Each fix is one of the showcase's real stages, written to that copy and
  reloaded through the proxy.
- The 500s are real: chaos rules on the proxy, and the upstream's own fault
  switch for the backend failure the verified card checks.
- Every tool call in the lane is a real call through agnt's daemon. Audit
  numbers are read live; the take throws if the incident, the reported card,
  the verified 500 card, the audit's direction or the three rings fail to
  appear.

## How it's made

Recorded by the scripted demo engine against the real stack, with the
synthesized music bed and effects, and the pacing lint in strict mode.
`make demo NAME=hero-tidepool` re-records it.
