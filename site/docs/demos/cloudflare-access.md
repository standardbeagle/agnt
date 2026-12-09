---
id: cloudflare-access
title: "Share the build with the people you choose"
description: Your AI finished a staging build and a client outside your team needs to see it. agnt shares it at a hostname you own with Cloudflare Access in front; only the people on your list get in, a stranger with the same link is stopped at the sign-in, a forged pass sent around Cloudflare is refused by agnt, and nobody outside the list can reach your AI.
---

import DemoVideo from '@site/src/components/DemoVideo';

# Share the build with the people you choose

Your AI coding assistant finished a staging build, and Dana, a client at
another company, needs to see it today. Nobody else should. agnt shares the
build at a web address you own, with Cloudflare Access in front: only the
people on your Access list get in, and agnt checks every request again on its
own side, so nobody outside the list can reach the build, or the AI behind it.

<DemoVideo
  src="/video/cloudflare-access.webm"
  poster="/img/cloudflare-access-poster.webp"
  captions="/video/cloudflare-access.vtt"
  label="Demo: a staging page served through agnt on localhost. The Access application's allow list: one email address (not shown) and two service tokens, one of which stands in for Dana in the recording. The project's .agnt.kdl with the share block for agnt-demo.sbdev.io. A request with no sign-in is redirected to the Access sign-in; a request sent straight to agnt with a forged Access token gets 403 from agnt. In a browser, Cloudflare's sign-in page; then Dana's view, through a service token standing in for her emailed sign-in code: the staging page over https at the shared address, with Access verified at the edge and by agnt." />

*Narrated, 1:12. Recorded live: a real Cloudflare Access application with
its real allow list, a real named Cloudflare tunnel, and the proxy started
from the demo's own
[`.agnt.kdl`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/cloudflare-access/.agnt.kdl).
Dana is a stand-in: her real sign-in would be a one-time code Cloudflare
emails her, which a recording cannot type, so an Access service token on the
same list stands in for her, and the video says so. The email address on the
list is not shown. The two refusals are real requests made during the
recording, and the take stops if either is let through.*

**At a glance**

- **Situation:** A staging build on your laptop that one outside person needs to see, and nobody else.
- **agnt features:** sharing a dev proxy at a hostname you own with a [named Cloudflare tunnel and Access](/features/dev-auth#named-cloudflare-tunnel-with-access), declared in `.agnt.kdl`, and agnt's own check of the Access token on every request that arrives through the share.
- **Result:** The people on your list get in. A stranger with the same link is stopped at the sign-in, a forged pass sent around Cloudflare gets `403` from agnt, and nobody outside the list can reach your AI.

## What happens

**Context (0:00).** The staging build, through agnt on localhost. The page
reports how the request reached it: plain http, on the local port, no Access.

**Who gets in (0:15).** The Access application's allow list, as Cloudflare
has it: one email address (people on the list sign in with a code Cloudflare
emails them) and two service tokens. One of them stands in for Dana in this
recording. Everyone else is stopped at the sign-in.

**The config (0:22).** The project's `.agnt.kdl`: one block on the proxy
with the hostname and the Access application's team domain and audience tag.
A Cloudflare tunnel does the plumbing; agnt starts it with the proxy. Long
values are shortened on screen.

**A stranger with the link (0:31).** A request with no sign-in is
redirected to the Access sign-in at `sbdev.cloudflareaccess.com`. Cloudflare
stops it before it reaches your machine.

**Around Cloudflare (0:36).** A request that skips Cloudflare and goes
straight to agnt's end of the share, with a forged `Cf-Access-Jwt-Assertion`,
gets `403` from agnt. agnt verifies the token itself (RS256, the team's
signing keys, issuer, audience, validity window), so reaching agnt directly
does not skip the sign-in.

**In a browser (0:43).** The stranger sees Cloudflare's sign-in page.
Dana gets straight in, here through the stand-in service token: the build
over `https://agnt-demo.sbdev.io`, with `X-Forwarded-Proto: https`, so links
and cookies built from forwarded headers come out right, and Access verified
at the edge and again by agnt.

**Your AI stays private (0:58).** Every request through the share passes
agnt's check, including agnt's own live channel to your AI, so nobody outside
the list can reach it. See
[Exposure posture](https://github.com/standardbeagle/agnt/blob/main/AGENTS.md#exposure-posture-operator-decision-2026-07-31)
for how agnt decides who may drive the AI.

## Set it up

See [Dev Sign-in & Protected Sharing](../features/dev-auth.md#named-cloudflare-tunnel-with-access)
for the block, the fail-closed rules, and the one-time provisioning agnt leaves
to you (tunnel, DNS route, and the Access application with your list).
