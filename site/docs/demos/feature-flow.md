---
id: feature-flow
title: "From the ticket to the release"
description: A feature request goes from ticket to release with agnt. The developer sketches the answer on the running app, Claude builds it, a share link to the dev server goes on the ticket, the requester leaves feedback in the demo, Claude makes the changes, and the ticket moves to Released.
---

import DemoVideo from '@site/src/components/DemoVideo';

# From the ticket to the release

One feature request, all the way through. The developer answers the ticket
by sketching on the running app, Claude builds it, and the requester reviews
it through a share link to the dev server. Her feedback reaches Claude
without anyone copying it over, and the same link shows the changes.

<DemoVideo
  src="/video/feature-flow.webm"
  poster="/img/feature-flow-poster.webp"
  captions="/video/feature-flow.vtt"
  label="Demo: Maya in product files a ticket for reviews on a lamp maker's launch page, a Compare lamps button in the Shop menu, and a checkout. The developer sketches all three on the running app with agnt's sketch mode: a checkout in a new page in the app's layout, reviews in room made above the features, and a button in the open Shop menu. Claude builds them, opens an agnt tunnel to the dev server, publishes a share link and posts it on the ticket. Maya opens the link, takes a three-step tour, and asks in the feedback box for a primary button and star ratings. agnt tells Claude the feedback arrived; Claude makes both changes and Maya reloads the same link to see them. She signs off, and Claude tags the release, checks agnt for open incidents and moves the ticket to Released." />

*Narrated, 2:22. The ticket tracker and the lamp shop are small apps built
for the video ([`seed.mjs`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/feature-flow/seed.mjs), [`upstream.mjs`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/feature-flow/upstream.mjs)).*

**At a glance**

- **Situation:** A product manager asks for three changes on one ticket and wants to see them before they ship.
- **agnt features:** [sketch mode](/api/frontend/sketch-mode) (New page in this layout, Make room, sketching in an open menu), the [`tunnel`](/api/tunnel) tool, [`publish`](/features/walkthroughs) share links with a tour and a feedback box, the feedback-arrived notice to the AI, and the incident inbox.
- **Result:** The request, the review and the sign-off happen on the ticket and the share link; the developer never relays feedback by hand.

## What happens

**The ticket (0:00).** Maya, in product, asks for reviews on the launch page,
a Compare lamps button in the Shop menu, and a checkout.

**Sketch on the running app (0:14).** In agnt's sketch mode, **New page in
this layout** keeps the app's header, menu and footer, and the checkout is
drawn in it. On the launch page, **Make room** drags the features panel down
and the reviews are drawn in the gap. The Shop menu is opened and the missing
button sketched into it. The same steps are shown in detail in
[New page, new room, new button](./boards.md).

**Build (1:09).** Claude gets each sketch as a picture and a plain
description, and builds all three. The reviews sit where the room was made,
and Pre-order opens the checkout.

**The demo link (1:28).** Claude opens an agnt tunnel to the dev server,
publishes a share link to the live page, and posts it on the ticket through
the tracker's API.

**Feedback in the demo (1:35).** Maya opens the link, with no dev setup. A
three-step tour shows her what changed, and she asks in the page's feedback
box for a primary Compare lamps button and star ratings on each review.

**The changes (1:53).** agnt tells Claude that feedback arrived, with the
share's id but not the feedback text. Claude reads it with `publish feedback`
and edits the source. Maya reloads the same link: the button is primary and
every review has its stars.

**Release (2:07).** Maya signs off on the ticket. Claude commits, tags the
release, checks agnt for open incidents, and moves the ticket to Released.

## Honest about the take

- The sketches, the descriptions agnt sends, the share link, the tour, the
  feedback and the feedback-arrived notice are real. The take fails unless
  each change is in the rebuilt page and, after Maya's reload, the button is
  primary and all three reviews show their stars.
- Claude's side is scripted. Its notice is read from the same event stream
  agnt's channel forwards to Claude, not from a live Claude Code session.
- The commit and the version tag are scripted text. The open-incidents check
  and the ticket's moves are real calls.
- In the recording Maya's browser reaches the share on the same machine. A
  reviewer elsewhere needs the share listener exposed, for example with
  `agnt publish serve --tunnel`; see
  [Share the build with the people you choose](./cloudflare-access.md) for
  limiting who gets in.
- A share link does not run the page's own scripts, so the drawn lamp in the
  hero is blank in Maya's view, and the Shop menu in this demo's copy of the
  app opens without JavaScript.
