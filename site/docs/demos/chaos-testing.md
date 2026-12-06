---
id: chaos-testing
title: "It said LIVE."
description: agnt's chaos mode simulates an overloaded network mid-emergency; the power-grid console keeps saying LIVE. agnt catches the swallowed error, your AI fixes it, and under the same chaos the page says RECONNECTING, then recovers on its own.
---

import DemoVideo from '@site/src/components/DemoVideo';

# It said LIVE.

An ops console that keeps a green **LIVE** badge and a ticking "updated" clock
while every telemetry request fails is worse than one that crashes. You never
see this failure on localhost. agnt's chaos mode recreates it on purpose (an
overloaded network in the middle of an emergency), and agnt notices that the
page said nothing. In an outage, operators would act on the stale numbers.

<DemoVideo
  src="/video/chaos-testing.webm"
  poster="/img/chaos-testing-poster.webp"
  label="Demo: a chaos rule fails every /api/telemetry call with a 500 while the Kestrel Grid console still says LIVE; agnt's card reports the swallowed error, the AI fixes the empty catch and reloads, the same chaos now shows RECONNECTING and the card turns verified, then chaos off and the page recovers." />

*Narrated, 0:56. The target app is the [Pulse Ops showcase](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/showcase/pulse-ops).*

**At a glance**

- **Problem:** A power-grid console keeps saying **LIVE** while its data is frozen.
- **Edge case:** An overloaded network mid-emergency: every telemetry request fails.
- **agnt features:** [chaos](/features/chaos-engineering) (an `http_error` rule), swallowed-error detection, the [incident inbox](/api/get_incidents).
- **Result:** Under the same chaos the page says RECONNECTING and agnt's card turns verified; with chaos off, it recovers on its own.

## What happens

**Context, then chaos (0:00).** The video says what it is looking at (a
power-grid console your AI coding assistant built) and what agnt is. On
camera, agnt's chaos mode adds an `http_error` rule that fails every
`/api/telemetry` call with a 500. agnt's chaos HUD reads *Injecting · 500 on
/api/telemetry*.

**The lie (0:13).** The data is frozen, but the pill still says LIVE and the
stamp ticks every second. Labels mark what is wrong and what it should say.

**The swallowed error (0:18).** The Chaos panel's *Detect swallowed errors*
switch is on, so agnt files a `chaos_swallowed_error` incident when an injected
failure draws no error from the page within 2s. Its card says what failed
before it names the detector: *"An injected request failed. The page showed no
error."*

**The handoff (0:24).** Claude's session is pushed the incident into agnt's incident inbox and pulls it with
`agnt incidents read` (the CLI form of `get_incidents`). The card's stepper
lights *Received*. The AI reads the code: an empty `catch`, and an "updated"
stamp written whether the fetch worked or not.

**The fix (0:29).** The AI checks `r.ok`, logs the failure, retries with
backoff (1, 2, 4, 8 s) and adds RECONNECTING and RECOVERED states. This is the
showcase's real `02-resilience` edit. It then reloads the page through
`proxy exec`, and the stepper lights *Working*.

**Same chaos, honest page (0:34).** The pill says RECONNECTING and the charts
say "telemetry interrupted, retrying". agnt sees the page report the injected
failure, and the same card turns green: *"The page now reports the injected
500s"*, verified. A second, *Expected · injected by chaos* card is agnt
labelling the page's new error as chaos-caused. A fresh inbox read has no new
swallowed errors.

**Before and after (0:41), then chaos off.** The status line and tiles under
the same 500s: LIVE with stale numbers, then RECONNECTING with none. With the
rule cleared, the page's own backoff retry recovers, and live data returns.

## How it's made

Recorded by the scripted demo engine against the real stack. The chaos rule is
a real `CHAOS` daemon command (the engine behind the MCP 
`proxy {action:"chaos"}` tool). The incident, the push, the inbox read and the card
states all come from agnt's real pipeline, and the take throws if any of them
don't happen. `make demo NAME=chaos-testing` re-records it.
