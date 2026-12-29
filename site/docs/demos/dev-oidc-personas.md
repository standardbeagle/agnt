---
id: dev-oidc-personas
title: "Play every part. Stay in your flow."
description: A three-person approval flow signs in through agnt's dev OIDC issuer. The developer stays on the employee's page while persona handoffs approve as the manager and ship as IT.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Play every part. Stay in your flow.

Testing a flow with several people in it usually means signing out and back in
at every step. With agnt the test users live in `.agnt.kdl`, the app signs in
through agnt's dev issuer, and the other people's steps are one press away
while you stay in yours.

<DemoVideo
  src="/video/dev-oidc-personas.webm"
  poster="/img/dev-oidc-personas-poster.webp"
  captions="/video/dev-oidc-personas.vtt"
  label="Demo: an equipment request app where Riley asks, Morgan approves and Sam ships. The developer, signed in as Riley, asks Claude for the other people's steps; Claude writes two handoff files; agnt's persona chip lists them under Other people; pressing Approve signs Morgan in through the app's login and approves, and Riley's page updates live with the draft note intact; Claude ships as Sam the same way; both runs are in agnt's proxy log." />

*Narrated, 1:45. The app is a small equipment request app made for the film.*

**At a glance**

- **Problem:** A multi-user flow (request → approve → ship) means playing every person, signing out and in at each step, and losing your place.
- **agnt features:** [Dev OIDC personas](/features/dev-auth) declared in `.agnt.kdl`, persona handoffs in `.agnt/handoffs`, the persona chip's *Other people*, `devauth {action: "handoff"}`, the proxy log.
- **Result:** The developer stays on the employee's page with an unsent note while the manager's and IT's steps happen, and watches the request move live.

## What happens

**The flow.** Harbor Desk has three people: Riley (employee) requests a laptop,
Morgan (manager) approves it, Sam (IT) ships it. The app signs in through agnt's
dev issuer with a `dev-oidc` block declaring the client and the three personas;
the browser is Riley, the `default-persona`.

**The ask.** In agnt's panel the developer asks Claude for the other people's
steps. Claude writes two handoff files into `.agnt/handoffs`: approve as Morgan
and ship as Sam, each a page pattern (`/requests/{id}`) and one API request.

**Other people.** Meanwhile, Riley starts a note for IT about where to leave
the laptop, and doesn't save it yet. The persona chip in agnt's panel lists both under *Other
people*, filled in for the request on screen.

**Approve.** Pressing it makes agnt sign Morgan in through the app's own login
(its own cookie session, not the browser's) and send the approval. Riley's page
polls the request and shows it approved; the header still says Riley and the
draft note is untouched.

**Ship.** Claude runs the other handoff with `devauth`, the same endpoint the
chip uses, and the page shows Shipped.

**Receipts.** Each run is a `persona_handoff` entry in agnt's proxy log, naming
the test persona and what it sent. A failure is a warning that reaches the AI.

## Set it up

See [Dev Sign-in & Protected Sharing](../features/dev-auth.md) for the
`dev-oidc` config and the handoff file format.

<MadeWithAgnt demo="dev-oidc-personas">

The app runs locally and signs in through agnt's real dev OIDC issuer during the recording. Both persona handoffs run through the app's real login and API, and both entries in the proxy log came from agnt. Claude's side is scripted, reading the request from agnt's panel and writing two prepared handoff files.

</MadeWithAgnt>
