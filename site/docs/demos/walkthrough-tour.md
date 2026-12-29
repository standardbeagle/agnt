---
id: walkthrough-tour
title: "Your AI shows its work"
description: Your AI coding assistant gives you a live tour of what it built, right in the page, with agnt's walkthrough tool, then shares a shorter version as a link with agnt's publish tool and reads the viewer's feedback back.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Your AI shows its work

When your AI coding assistant finishes a feature, the fastest review is to
watch it work. agnt's walkthrough tool lets the AI give you that tour inside
the live page: a step list, each part highlighted as it is explained, and a
labelled gesture where you need to act. agnt's publish tool then makes a
share link for people outside your dev setup: a shorter tour, over a snapshot
of the page. Their feedback comes back to the AI.

<DemoVideo
  src="/video/walkthrough-tour.webm"
  poster="/img/walkthrough-tour-poster.webp"
  label="Demo: on a coffee shop's new order-ahead page, the AI starts a five-step walkthrough; a timer step highlights the menu, a click step shows a labelled gesture on Add and waits for the click, a wait step moves on when checkout opens, two timer steps finish, and a replay button stays in the page. The AI publishes a shorter, three-step tour as a share link over a snapshot of the page; the shop's owner takes it, sends feedback, and the AI reads the feedback back." />

*Narrated, 1:50. The app is a small order page made for the film.*

**At a glance**

- **Situation:** Your AI just built "order ahead" for a coffee shop, and you want to see it work before you read the code.
- **agnt features:** the [`walkthrough`](/features/walkthroughs) tool (step list, highlights, gestures with labels, timer / click / app-condition advances, replay launcher) and the [`publish`](/features/walkthroughs) tool (share link, viewer feedback).
- **Result:** A five-step tour, live in your browser, and a three-step version the shop's owner can open from a link. The owner's feedback reaches the AI.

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

**Publish.** The shop's owner doesn't have your dev setup, so Claude calls
`publish create` with a three-step tour and a static snapshot of the menu as
the share's page. The tour is shorter because a snapshot isn't the real app: it
has no checkout to open. agnt returns the share link once (the token is never
stored in plain text). The server behind these links is off until you switch it
on with [`AGNT_PUBLIC_ADDR`](/features/walkthroughs).

**The owner's view (share link).** The link is served by the daemon's token-gated
public plane: the snapshot, the same walkthrough player and agnt's feedback
widget, and nothing from the dev control surface. The owner takes the tour,
clicks Add when the gesture asks, and sends feedback: they love it, and they'd
like to save their usual order.

**The feedback comes back.** Claude reads it with `publish feedback`: the
message, and the step the owner was on when they wrote it.

<MadeWithAgnt demo="walkthrough-tour">

The walkthrough tour, step transitions, share link and viewer feedback were all live through agnt during the recording, with the share listener bound to `127.0.0.1`. Claude's steps are scripted so the film runs the same way every time.

</MadeWithAgnt>
