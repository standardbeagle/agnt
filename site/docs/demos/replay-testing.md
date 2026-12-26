---
id: replay-testing
title: "Record once. Replay offline."
description: Your AI coding assistant records a checkout run once through agnt's proxy, then agnt's replay testing (Pro) replays it in headless Chrome with the backend and a third-party rates service stopped, measures it against the live run, and catches a regression in the front end before it ships.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Record once. Replay offline.

End-to-end tests are slow and flaky when every run waits on a real backend
and real third-party services. agnt's replay testing, a Pro feature, records one real run
through agnt's proxy, then replays it in headless Chrome with every page and
API call answered from the recording. The backend can be stopped, and the
test still checks the front end you are changing.

<DemoVideo
  src="/video/replay-testing.webm"
  poster="/img/replay-testing-poster.webp"
  label="Demo: on a plant shop's checkout, the AI records one run (pick Express shipping, place the order) through agnt's proxy. Compare runs the flow three times live and three times from the recording and reports the medians. The backend and the shipping-rates service are stopped, the live page fails to load the cart, and the replay still passes. The AI refactors the shipping-price code; the replay fails on the page error 'Cannot read properties of undefined (reading cents)'. The AI fixes it and the replay passes again." />

*Narrated, 1:46. The app is a small plant shop checkout with its own API and shipping-rates service, made for the film.*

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
headless Chrome. In this recording, the medians were 2.6 s live and 1.2 s from the
recording, 2.2 times faster, and all six runs passed. The sample backend and
rates service each add a 0.3 to 1 second delay per call to stand in for real
network latency, so the gap depends on how long your own flow waits on servers.

**Backend down.** Both the backend and the rates service are stopped. The live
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

<MadeWithAgnt demo="replay-testing">

Every recording, comparison number, 502 error and replay run came from the real `replaytest` tool through `agnt mcp` during the recording, using a demo build of agnt with a temporary Pro licence. The waits during `compare` and the three replays were cut from the video, the sample servers add 0.3 to 1 second delays per call, and the code edits are scripted.

</MadeWithAgnt>
