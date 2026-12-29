---
id: feature-flow
title: "From the ticket to the release"
description: A feature request goes from ticket to release with agnt. The developer sketches the answer on the running app, Claude builds it, a share link to the dev server goes on the ticket, the requester leaves feedback in the demo, Claude makes the changes, and the ticket moves to Released.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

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

*Narrated, 3:23. The ticket tracker and lamp shop are small apps made for the film.*

**At a glance**

- **Situation:** A product manager asks for three changes on one ticket and wants to see them before they ship.
- **agnt features:** [sketch mode](/api/frontend/sketch-mode) (New page in this layout, Make room, sketching in an open menu), the [`tunnel`](/api/tunnel) tool, [`publish`](/features/walkthroughs) share links with a tour and a feedback box, the feedback-arrived notice to the AI, and the incident inbox.
- **Result:** The request, the review and the sign-off happen on the ticket and the share link; the developer never relays feedback by hand.

## What happens

**Maya tries it out (0:00).** The film opens near the end: Maya is trying the
button she asked for, on the developer's own copy of the site, and she hasn't
installed a thing.

**The ticket (0:07).** It all started with a ticket. Maya works in product, and
she'd like reviews on the front page, a Compare lamps button in the Shop menu,
and a checkout that you can actually get to.

**Sketch on the running app (0:37).** You're the developer. You open the shop and
sketch the answer right there on the page. **New page in this layout** gives you
an empty page with the shop's own header and footer, and the checkout is drawn
in it. On the launch page, **Make room** drags the features down and the reviews
are drawn in the gap. Then you open the Shop menu and draw in the missing
button. The same steps are shown in detail in
[New page, new room, new button](./boards.md).

**Build (1:35).** Claude gets a picture of each sketch and a plain description
of the change, and builds all three. By 1:51 the reviews sit in the gap you made
for them, and Pre-order opens the checkout.

**The demo link (2:00).** Maya ought to see this before it ships, and you don't
have to set up a test site for that. An agnt tunnel gives the dev server a web
address of its own. Claude publishes a share link to the live page and posts it
on the ticket through the tracker's API.

**Feedback in the demo (2:13).** Maya clicks the link and gets the page from your
dev server, with nothing to set up. A three-step tour shows her what's new. Then
she writes in the page's feedback box that she'd like Compare lamps to be a
primary button, and star ratings on the reviews.

**The changes (2:44).** agnt tells Claude that feedback arrived, with the
share's id but not the feedback text. Claude reads it with `publish feedback`
and makes both changes. You didn't have to pass anything along. Maya loads the
same link again: her button is filled in, and every review has its stars.

**Release (3:02).** Maya tells you on the ticket to ship it. Claude commits, tags
the release, checks agnt for open incidents, and moves the ticket to Released.

## Limits

- A reviewer outside your machine needs the share listener exposed, for example
  with `agnt publish serve --tunnel`. See
  [Share the build with the people you choose](./cloudflare-access.md) for
  limiting who gets in.
- A share link does not run the page's own scripts, so elements drawn by page
  JavaScript (such as the lamp in the hero here) are blank in the shared view.

<MadeWithAgnt demo="feature-flow">

The sketches, descriptions, share link, tour, feedback, feedback-arrived notice, open-incidents check and ticket updates are all real. Claude's side is scripted (reading the notice from agnt's event stream rather than a live Claude Code session), and the commit and version tag are scripted text. During recording, Maya's browser reached the share on the same machine, and this app's Shop menu was built to open without JavaScript. The tunnel is a real one, started earlier in the recording so that it was ready when Claude needed it.

</MadeWithAgnt>
