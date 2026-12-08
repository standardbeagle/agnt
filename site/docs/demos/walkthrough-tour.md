---
id: walkthrough-tour
title: "Your AI shows its work"
description: Your AI coding assistant gives you a live tour of what it built, right in the page, with agnt's walkthrough tool, then shares the same tour as a link with agnt's publish tool and reads the viewer's feedback back.
---

import DemoVideo from '@site/src/components/DemoVideo';

# Your AI shows its work

When your AI coding assistant finishes a feature, the fastest review is to
watch it work. agnt's walkthrough tool lets the AI give you that tour inside
the live page: a step list, each part highlighted as it is explained, and a
labelled gesture where you need to act. agnt's publish tool then turns the
same tour into a share link for people outside your dev setup, and their
feedback comes back to the AI.

<DemoVideo
  src="/video/walkthrough-tour.webm"
  poster="/img/walkthrough-tour-poster.webp"
  label="Demo: on a coffee shop's new order-ahead page, the AI starts a five-step walkthrough; a timer step highlights the menu, a click step shows a labelled gesture on Add and waits for the click, a wait step moves on when checkout opens, two timer steps finish, and a replay button stays in the page. The AI publishes the tour as a share link over a snapshot of the page; a viewer takes it, sends feedback, and the AI reads the feedback back." />

*Narrated, 1:06. The target app is a small order page built for the video ([`upstream.mjs`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/walkthrough-tour/upstream.mjs)).*

**At a glance**

- **Situation:** Your AI just built "order ahead" for a coffee shop, and you want to see it work before you read the code.
- **agnt features:** the [`walkthrough`](/features/walkthroughs) tool (step list, highlights, gestures with labels, timer / click / app-condition advances, replay launcher) and the [`publish`](/features/walkthroughs) tool (share link, viewer feedback).
- **Result:** One tour, run live in your browser and then shared as a link; the viewer's feedback reaches the AI.

## What happens

**Context (0:00).** The video says what it is looking at, a coffee shop's new
order page, and what agnt is.

**The tour starts.** Claude calls `walkthrough start` with five steps. A step
list appears in the page and the first step highlights the menu. That step
moves on by itself after a few seconds.

**A gesture, then your click.** Step 2 highlights the flat white's Add button
with an animated click gesture labelled *Click Add on a flat white*. It waits
for the click. The click adds the drink, and the cart count goes to 1.

**A step that waits on the app.** Step 3 highlights the cart with *Open your
cart*. It advances on a condition, `url-contains /checkout`, not on a click
on the highlight, so it moves on only when the app's checkout view opens.

**Timers, then replay.** Steps 4 and 5 (the order summary and pickup time)
run on timers. When the tour ends, the overlay leaves a replay button in the
page, so anyone at that browser can run it again.

**Publish.** Claude calls `publish create` with the tour and a static
snapshot of the menu as the share's page. agnt returns the share link once
(the token is never stored in plain text).

**The viewer (share link).** The link is served by the daemon's token-gated
public plane: the snapshot, the same walkthrough player and agnt's feedback
widget, and nothing from the dev control surface. The viewer takes the tour,
clicks Add when the gesture asks, and sends feedback.

**The feedback comes back.** Claude reads it with `publish feedback`: the
message, and the step the viewer was on.

## How it's made

Recorded by the scripted demo engine against the real stack. The tour is a
real `PROXY EXEC` of `window.__devtool.walkthrough.start`, the same call the
MCP `walkthrough` tool sends, and each step transition is read from the
overlay's own state, not timed. The share is created, read and revoked with
the real `PUBLISH` daemon verbs behind the MCP `publish` tool, on a daemon whose
public plane is bound to loopback (`AGNT_PUBLIC_ADDR=127.0.0.1:…`). The
feedback row on screen is the one the viewer sent, read back from agnt's
feedback store. The take throws if any step, the share or the feedback does
not happen. `make demo NAME=walkthrough-tour` re-records it. That needs a
daemon started with `AGNT_PUBLIC_ADDR=127.0.0.1:18234`.
