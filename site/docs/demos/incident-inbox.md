---
id: incident-inbox
title: "The bug that reports itself"
description: A customer leaves an optional field blank and the form says "Something went wrong". agnt's proxy saw the real 500, its incident card tells your AI, the AI fixes one line, and the same card rolls 500 → 201 and reads Verified fixed.
---

import DemoVideo from '@site/src/components/DemoVideo';

# The bug that reports itself

A user saves a customer and gets "Something went wrong. Please try again."
That is all the page knows. agnt sits in front of your dev server, so it saw
the real response, and it delivers the failure to your coding assistant before
anyone pastes a log.

<DemoVideo
  src="/video/incident-inbox.webm"
  poster="/img/incident-inbox-poster.webp"
  label="Demo: a Create customer click fails with Something went wrong; agnt monitor shows the real 500, agnt's incident card names POST /api/customers and api.mjs:4, the AI is pushed the incident and pulls it, fixes one line, reloads, and the same click turns the same card from 500 to 201, Verified fixed." />

*Narrated, 0:55.*

**At a glance**

- **Problem:** A sign-up form passed every test, but a real customer gets "Something went wrong".
- **Edge case:** An optional field left blank; the server code assumes it is there.
- **agnt features:** The proxy's HTTP capture, the [incident inbox](/api/get_incidents), agnt's incident card, `agnt monitor`.
- **Result:** A one-line fix. The same click on the same card rolls 500 → 201 and reads *Verified fixed*.

## What happens

**The click that breaks (0:00).** The video opens on the sign-up form your
AI coding assistant built, then the edge case nobody tries by hand: a real
customer leaves the optional Website blank and clicks *Create customer*. The
page shows a vague red banner; a label says what should have happened
(*Customer created*).

**What agnt saw.** agnt is introduced in plain words, then `agnt monitor` (a real child process) streams the
`[http:500] POST /api/customers` row, with the TypeError and the line the dev
server's error handler reported. agnt's own incident card names the request
and the file and line. Its stepper reads *Sent*.

**The push.** A quiet session (Claude's) is pushed one message, shown word for
word as agnt delivered it: `[agnt] 1 new error · POST /api/customers → 500`,
then the cause and where it was thrown. Claude pulls the incident from
agnt's incident inbox with `get_incidents`, and the card lights *Received*. Only
your AI's own read does that; reading the inbox yourself with `agnt incidents
read` leaves the card as it was.

**Root cause, one line.** Line 4 calls `body.website.replace(…)`, and
Website is optional. The diff shown is the file's own before and after.

**Same draft, same click.** The AI reloads the page through `proxy
exec` (the card lights *Working*). The form restores its draft, and the same
click returns 201. The new customer joins the onboarding queue.

**Verified fixed.** The same card rolls `500 → 201` and reads
*Verified fixed · observed on this page, from a new page load*. agnt only says
"Verified fixed" when the success came after a reload or code change.
Otherwise it says "Succeeded on retry · no change observed". A fresh inbox
read is empty.

## How it's made

Recorded by the scripted demo engine
([`site/screenshots/engine/`](https://github.com/standardbeagle/agnt/blob/main/site/screenshots/README.md))
against a real daemon, proxy and dev server that reloads its handler on every
request. The digest, the inbox reads and every card state are real, and the
take throws if one doesn't happen. `make demo NAME=incident-inbox` re-records
it.
