---
id: replay-testing
title: "Record once. Replay offline."
description: Your AI coding assistant records a checkout run once through agnt's proxy, then agnt's replay testing (Pro) replays it in headless Chrome with the backend and a third-party rates service stopped, measures it against the live run, and catches a regression in the front end before it ships.
---

import DemoVideo from '@site/src/components/DemoVideo';

# Record once. Replay offline.

End-to-end tests are slow and flaky when every run waits on a real backend
and real third-party services. agnt's replay testing records one real run
through agnt's proxy, then replays it in headless Chrome with every page and
API call answered from the recording. The backend can be stopped, and the
test still checks the front end you are changing.

<DemoVideo
  src="/video/replay-testing.webm"
  poster="/img/replay-testing-poster.webp"
  label="Demo: on a plant shop's checkout, the AI records one run (pick Express shipping, place the order) through agnt's proxy. Compare runs the flow three times live and three times from the recording and reports the medians. The backend and the shipping-rates service are stopped, the live page fails to load the cart, and the replay still passes. The AI refactors the shipping-price code; the replay fails on the page error 'Cannot read properties of undefined (reading cents)'. The AI fixes it and the replay passes again." />

*Narrated, 1:11. The target app is a small checkout built for the video, with
its own API and a shipping-rates service on another origin
([`upstream.mjs`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/replay-testing/upstream.mjs)).*

**At a glance**

- **Situation:** Your AI built checkout for a plant shop. Every order waits on the shop's API and on a shipping-rates service.
- **agnt features:** [replay testing](/features/replay-testing) (Pro): `replaytest` `record`, `stop`, `compare` and `replay`.
- **Result:** One recorded run that replays with the backend stopped, a measured live-versus-replay comparison, and a front-end regression caught without a backend.

## What happens

**Context (0:00).** The checkout: three plants in the cart, two shipping
options from the rates service, and a Place order button.

**Record.** Claude calls `replaytest record` on the proxy and loads the
checkout again so the run starts at its first request. The run itself is the
shop's own controls: pick Express, place the order, land on the
confirmation page. `replaytest stop` saves it to
`.agnt/replaytests/checkout.json`: 3 steps, 2 pages, 3 calls to the shop's
API, and 1 call to the rates service on another origin. Scripts and styles
are not recorded; replay fetches them from the front end.

**Compare.** `replaytest compare` runs the flow three times against the live
backend and three times from the recording, interleaved, each run in a fresh
headless Chrome. In the take, the medians were 2.5 s live and 1.1 s from the
recording, 2.2 times faster, and all six runs passed. The backend and the
rates service in this demo wait before they answer (about 0.3 to 1 second a
call, set in `backend.mjs` and `rates.mjs`), so the live run waits the way it
would on a real API. The gap depends on how long your flow waits on servers.

**Backend down.** The take stops the backend and the rates service. The live
page, loaded again through the proxy, cannot load the cart (502) or the
shipping rates.

**Replay without a backend.** `replaytest replay` passes. The pages, the
shop's API calls and the rates service's reply all come from the recording.

**A regression.** Claude changes how the shipping price is read
(`opt.price_cents` becomes `opt.price.cents`) and replays. Picking Express
now throws `TypeError: Cannot read properties of undefined (reading
'cents')`, and the replay fails on that page error, still with no backend
running.

**The fix.** Claude puts the field back and replays. It passes.

## How it's made

Recorded by the scripted demo engine against the real stack: a live agnt
daemon and proxy, and the real `replaytest` MCP tool called through
`agnt mcp`, licence gate included. The render uses a demo build of agnt with
an ephemeral licence key made for the run. Every number on screen is read
from the tool's output. The take throws if any proof does not hold: the
recording must hold both pages, the three API calls and the rates call; both
compare lanes must pass 3 of 3 with replay at least 1.5 times faster by
median; the live page must fail with a 502 once the servers are stopped; the
backend-less replay must pass; the regression must fail on the `cents` page
error; and the fix must pass. The waits for compare and the three replays are
cut from the video. `make demo NAME=replay-testing` re-records it, with a Pro
licence that has `advanced_testing`.
