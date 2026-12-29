---
sidebar_position: 8
title: Replay Testing
description: Record a run's pages, API and third-party calls into a scenario, replay it offline in headless Chrome, and measure live vs replay time, flake rate and cloud-grid cost.
---

import LiveDemo from '@site/src/components/LiveDemo';

# Replay Testing

**End-to-end tests stop failing when a backend is slow, flaky or down.**
`replaytest` records one real run through your app, then replays it in headless
Chrome with every page load and every `fetch` and `XHR` call answered from the
recording. Replay answers requests through the Chrome DevTools Protocol, before
they reach the network, and adds nothing to the page, so a strict
Content-Security-Policy does not get in its way. The app server, the services
behind it and third-party APIs can all be stopped. Only scripts, styles and
images are still fetched, from the front end or from a static server you name
with `base_url`.

The capture covers the app's own API calls and its calls to other origins: a
payments API, a rates service, another team's service, or your API on another
port. There is no mock server to keep in sync by hand, and the recording is a
reviewable JSON file under `.agnt/replaytests/`, redacted before it is written.

`compare` measures what that is worth for your suite. It runs the same scenario
against the live backend and from the recording, and reports each run's time,
the median, mean and total, the failure count and the speedup. If you give it a
price, it also estimates what the live suite would occupy on a cloud browser
grid.

On top of plain replay, **fuzz mutators** perturb the recorded responses so you
can see how the UI handles malformed or degenerate data, and **explore** splits a
scenario into seeds so the calling agent can fan out subagents for breadth.

:::info Pro feature
Record, edit, refine, replay, compare and explore need a Pro license with the
`advanced_testing` capability (`agnt activate <key>`). `list`, `show`, `stop`, `cancel`
and `undo` are free.
Without a license, a gated action tells you which state the license is in and how
to fix it. See [Licensing](#licensing) below.
:::

<LiveDemo demo="replay-tests" title="Record one on a sample site">

Book a ferry seat once, switch the server off and watch the booking replay.
The demo answers requests inside the page; everything on this page describes the
installed version, which drives headless Chrome.

</LiveDemo>

## The loop

```
start proxy → record → drive the app → stop → replay (backend down) → compare → fuzz presets → explore
```

```javascript
replaytest {action: "record", name: "checkout", proxy_id: "app"}
// …click through the flow in your browser…
replaytest {action: "stop", name: "checkout"}
replaytest {action: "replay", name: "checkout"}
replaytest {action: "replay", name: "checkout", preset: "empty_array"}
replaytest {action: "compare", name: "checkout", runs: 5}
```

`stop` reports what it saved: how many calls came from the app's own origin
(and how many of those are pages), how many from other origins, how many static
assets it left out, and which recordings hold only part of a body. The proxy
keeps up to 2MB of each of the app's responses, decompressed, and the page sends
32KB of a cross-origin one. Replay serves a cut body as it is, so it is listed
when it is made rather than found later as a parse error. A response that could
not be decompressed is listed as **unreplayable**: replay fails, naming it, if
the page asks for it.

Start `record` after the app has loaded through the proxy. `record` switches on
the capture of other-origin calls inside the page, so with no page connected it
cannot, and says so: the app's own calls are still recorded, and to capture a
third-party API, `cancel`, load (or reload) the app through the proxy, and
`record` again.

## Actions

| Action | License | Description |
|--------|---------|-------------|
| `list` | free | List scenarios in `.agnt/replaytests/` |
| `show` | free | Show a scenario or its last run report |
| `record` | Pro | Capture API traffic + interactions against a running proxy (requires daemon mode) |
| `stop` | Free | Redact the recording and save it to `.agnt/replaytests/<name>.json`; reports what was redacted, by kind |
| `edit` | Pro | Change a saved recording on purpose: a value, a status, a dropped call, a step; optionally as a new variant |
| `undo` | Free | Swap a scenario with the version its last `edit` or `stop` replaced |
| `refine` | Pro | LLM-assisted scenario cleanup (needs `ANTHROPIC_API_KEY` or `CLAUDE_KEY`) |
| `replay` | Pro | Drive headless Chrome, answer pages and API calls from the recording, check each step's assertions and page skeleton; each run reports `duration_ms`; `base_url` serves static assets from another server |
| `compare` | Pro | Live vs replay, interleaved: per-run time, median, mean, total, failures, speedup; optional cloud-grid estimate |
| `explore` | Pro | Return a seed partition for fanning out browser-debugger subagents |

## Scenario files

Everything lives under the project, so scenarios are reviewable and committable:

- `.agnt/replaytests/<name>.json` — the scenario (recorded requests/responses plus assertions)
- `.agnt/replaytests/<name>.report.json` — the most recent run report
- `.agnt/replaytests/<name>.compare.json` — the most recent `compare`
- `.agnt/replaytests/<name>.prev.json` — the version the last `edit` replaced

A scenario holds the response bodies it recorded, including third-party ones.
Credentials are redacted before the file is written (see
[Redaction](#redaction)), but personal data is only redacted by rules you add.
Review a scenario before you commit it, as you would any fixture.

## Unused recordings and page errors

Each replay lists the recordings it never asked for under
`unused_recordings`, and its message says how many, and how many were pages
it never loaded. A replay that passes with pages unused tested less than you
recorded. It is a warning; `fail_on_unused: true` makes it a failure.

An uncaught error or rejected promise on any page the run loaded fails the
run, in `replay` and in both `compare` lanes. A view transition the browser
abandoned (`Transition was aborted`, `Transition was skipped`) and the
`ResizeObserver loop` notice are not counted; they appear in the run's notes.
Add your own with `edit`'s `set_ignore_errors` (substrings of the message).

## Redaction

`stop` and `edit` redact the scenario before it reaches disk. This is
deterministic code, on by default; no model sees the data. The built-in rules
cover:

- response headers that carry credentials: `Authorization`, `Cookie`,
  `Set-Cookie`, `Proxy-Authorization`, `X-Api-Key` and similar;
- credential query values in the recorded page URL (`access_token`, `code`,
  `client_secret`, `sig`, ...);
- JWTs anywhere, and `Bearer`/`Basic` credentials in text (after an
  `Authorization` header name always; elsewhere only a value shaped like a
  credential, so prose such as "basic security requirements" is kept);
- JSON, form and query fields with secret names: `password`, `secret`,
  `token`, `access_token`, `refresh_token`, `api_key`, `client_secret`,
  `authorization`, `session` and names ending in one of them or in `nonce`;
- response headers with `nonce` in the name (`X-WP-Nonce`), and in HTML, secret
  hidden inputs (`_wpnonce`), nonce parameters in links, and
  `createNonceMiddleware( "…" )`;
- values typed into password-, token- or card-like inputs.

A JWT is replaced by a placeholder JWT of the same three-part shape, so a page
that splits or decodes a token keeps working; other values become
`[redacted:<kind>]`. Request headers are never stored. A request body and
its query values are stored redacted, and at replay a redacted value matches whatever
the page sends there, so a sign-in form that posts back a CSRF token it was
served still matches. A token in a URL path is templated to `:jwt` on both the
recording and the replay side. A value a rule redacted is then redacted
wherever else it appears in the scenario when it looks like a credential (8
characters or more of token characters with a letter and a digit, or 16 or
more mixing cases or digits): a token in a JSON `token` field is also gone
from a `?t=<token>` link in the same body, a header, and the query of a later
request, which still matches at replay. A short value repeated more than 32
times is page structure and is left. A long random token in any URL query
parameter (`?device=<token>`) is redacted whatever the parameter's name, as
`[redacted:url_token]`; asset versions (`v`, `ver`, ...) are left, and
`keep-query` in the block below names more parameters to leave. A generated id
is not a token and stays, here and wherever else it appears: a UUID (any
version, with or without hyphens or braces; 32 hex digits without hyphens
only with a UUID's version and variant digits), a ULID, a cuid or cuid2, or a
number. A page that routes by an id from a link (`?item=<uuid>`) still
routes at replay. A framework's "no value" marker in a
secret field, such as `$undefined` in a Next.js page's flight data, is not
redacted at all: changing it breaks hydration.
`stop` reports counts by kind (`header 1, jwt 2, secret_field 3`), never values.

Personal data (emails, names, addresses) is yours to name. Add field names and
regexes in `.agnt.kdl`; they apply on top of the built-in rules:

```kdl
replaytest {
    redact {
        fields "email" "full_name"
        patterns {
            email "[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}"
        }
        keep-query "build"
    }
}
```

`defaults "off"` inside `redact` turns the built-in rules off, and every `stop`
and `edit` then prints a warning. A numeric field (a PIN stored as a number)
is not redacted by name; add a pattern for it.

## Editing a recording

Your coding assistant can alter recordings with `edit`, by named operation
instead of by hand-editing JSON:

```javascript
// An edge case next to the original: the same flow with an empty cart.
replaytest {action: "edit", name: "checkout", variant: "checkout-empty-cart",
  operations: [{op: "set", recording: "GET /api/cart", path: "items", value: []}]}

// The other team renamed a field.
replaytest {action: "edit", name: "checkout",
  operations: [{op: "set", recording: "GET /api/user", path: "displayName", value: "Dana"},
               {op: "remove", recording: "GET /api/user", path: "name"}]}

replaytest {action: "undo", name: "checkout"}
```

Operations: `set` and `remove` a value at a dot path in a recorded JSON body
(`items.0.email`, `*` for every element), `repeat` an array to a count (a huge
payload), `set_status` (an error response), `drop_recording`, and `set_step`
(a step's selector or typed value), `set_ignore_body_fields` (request-body
fields whose values replay does not compare), `set_ignore_query` (query
parameters whose values it does not compare), `set_ignore_errors` (page
errors that do not fail a run) and `set_dom_similarity` (how
close a step's page skeleton must be, default 0.9). `show` lists the recording
keys `edit` takes. Every edit is validated before anything is written; if any operation
fails, nothing is. Redaction runs again on the result, the replaced version is
kept for `undo`, and DOM baselines are cleared so the next replay records new
ones (the last four operations above keep them). Fuzz presets mutate every response at replay time and save nothing;
`edit` changes named recordings on disk, so the change shows up in a diff.

## Fuzz presets

`replay` can mutate the recorded responses before serving them, which is the
cheapest way to find the error paths nobody wrote a fixture for:

| Preset | Effect |
|--------|--------|
| `empty_array` | Replace array payloads with `[]` |
| `http_error` | Return an HTTP error status instead of the recorded 2xx |
| `truncated_json` | Cut the JSON body short |
| `null_fields` | Null out object fields |
| `reordered` | Reorder array elements and object keys |
| `type_flip` | Flip value types (string ↔ number, etc.) |

## What gets recorded

| Traffic | How | Replayed |
|---|---|---|
| The app's pages (documents) | The proxy's replay recording, as the app sent them | Yes |
| The app's own `fetch`/`XHR`, including React Server Components requests | The proxy's replay recording, whole and decompressed | Yes, matched by method, path template, query keys and body (JSON by value, forms field by field) |
| JSON answers that name the app by its absolute URL (`http://127.0.0.1:8080/api/…`, also `\/`-escaped) | The proxy rewrites the app's origin to its own in `application/json` and `+json` bodies up to 2 MB, so the calls they lead to go through it and are recorded | Yes |
| `fetch`/`XHR` to another origin | The page reports each response it can read (`replay_capture`) while `record` is open | Yes, and only to requests for the same origin |
| Opaque (`no-cors`) responses | Counted, not recorded: the page cannot read them either | No |
| WebSocket, EventSource, `sendBeacon` | Not recorded | No |
| Scripts, styles, images, fonts | Not recorded (counted) | Fetched from the front end, or from `base_url` (a static server or `vite preview`) |

A path segment is treated as an id, and matches any value, only when it looks
like one: a number, a UUID, a JWT, or a long token mixing digits and letters.
`/api/conversations` matches only itself.

Each step follows the order you acted in: the page stamps every click, keystroke
and submit as it happens. Clicking a form's submit button is one step, and
replay clicks the same button, so the page's own submit handler runs once.

When a click or submit loads a new page (a link, a form post and its
redirect), or changes the route in place (`history.pushState`), the recording
notes it, and replay waits for the new page before the next step: a new
document that has finished parsing, or the recorded path. A slow form post
never leaves the next click acting on the old page. If the page does not
change, the step fails saying where it expected to go and where it stayed. A
click that stayed on its page does not wait. Scenarios recorded before this
do not wait either; record them again to get it.

A click is named by what you saw when CSS could only name it by position. A
header button labelled Build is `nav >> role=button[name="Build"]`, and a
card's title is `main >> text="Noir"`. A click on a link's label or a button's
icon counts as a click on the link or button. Test ids, `aria-label`s, form
field names and stable ids are still used first. The `>>` part is the nearest
landmark that makes the name unique, else the form: two forms in one landmark
that each have a Save button get
`form[action="/account"] >> role=button[name="Save"]`. An icon button is named
by its `<svg><title>`, or its `title` attribute. These names survive a
reordered list or a new wrapper `div`; an `nth-of-type` path does not.

A field you typed into is named the same way, by its role and label, when it
has no test id or `name` attribute: a field whose `<label for>` points at a
React-generated id is `main >> role=textbox[name="Widget name"]`, never the
generated id.

A request body is matched by content, and values the page makes afresh on every
run are matched by shape: an ISO timestamp such as a client's `lastEditedAt`,
an epoch number in a field named for time, and a UUID or nonce in a field named
for an id. Every other field must match. Name more fields with
`set_ignore_body_fields`.

A request with no recording gets status 599 and fails the run, naming the
request. For GraphQL the failure names the operation and the variables that
differ from the closest recording of it; for other JSON, the fields that
differ; for a form post, the form fields that differ. Values are never shown.

A request the page cancels is not a failure. A page that aborts a query and
sends it again with other variables leaves only the second in the recording.
Replay holds a request it has no recording for for 1.5 seconds, and if the page
cancels it in that time, lists it in the run's `notes`. When the recording has
several answers to one request, they are used in order, and the last keeps
answering after that.

Another exception is a speculative prefetch: a
`<link rel=prefetch>`, a request sent with `Sec-Purpose: prefetch`, or Next.js's
`Next-Router-Prefetch`. Replay answers it with an empty 204 and lists it in the
run's `notes`. Next.js 15 marks only a `<Link>`'s default prefetch that way. A
`prefetch={true}` link or `router.prefetch()` sends no marker, so replay
cannot tell it from a navigation and it still fails when it was not recorded.

Speculation rules (`<script type="speculationrules">`, on every WordPress
6.8+ page) never reach your server during replay. Chrome runs those
prefetches and prerenders outside the page's request interception, so the
replay browser starts with Chrome's "Preload pages" setting off. If one starts
anyway, the run fails and names its URL. Without this, the next page came
from the live server, its recording went unused, and the run still passed.

### Waiting for the work a step starts

A click can start work that finishes later: a crawl that loads pages one
after another, a fetch on a timer. Each recorded step keeps the requests that
followed it before the next step (`expects`). A step begins when its
interaction did: a click at its mousedown, a typed value at its field's focus
or first keystroke. A request a page makes on mousedown, or on every
keystroke, belongs to that step. After the step, replay waits
until those have been served, for at most twice the recorded gap plus a second
(90 seconds at most), and always at least 300 ms. If they never come, the
report names the step and the requests: a failure with `fail_on_unused: true`,
otherwise a note. `compare`'s live lane waits the same way for the page's own
requests, matched by method and templated path, so both lanes time the same
work. Both lanes count a request as soon as the page makes it, whether or not
an answer comes back: a beacon sent as the page unloads, a call with a slow or
streamed answer, and a call the page cancels all count. A request belongs to
the step it was made in, even when its answer arrives during the next one.

### Checking the page, not its markup

After each step, replay checks the step's assertions exactly, and checks the
page's skeleton loosely. The skeleton is its landmarks, headings, form fields,
buttons, links and test ids, each placed by the landmarks around it.

- List items count once, without their text. A list in another order, or with
  more items, has the same skeleton.
- Digits are folded, so "3 minutes ago" and "5 minutes ago" match.
- A step fails when a landmark or form field is gone, or when the page's
  skeleton is less than 90% similar to the baseline and more than one element
  changed.
- It still catches a missing nav, form or field, an error page in place of the
  real one, rewritten headings, or a list that became a table.
- It no longer catches the text of list items, one changed button or heading,
  or wrapper markup that changes nothing the skeleton lists. Put what must stay
  exactly the same in an assertion.

Test ids that embed a row's id (`widget-row-3f2a…`, `item-42`) count as one,
so adding a row leaves the skeleton as it was.

The first replay that passes records the baseline once the page stops
changing, and `compare` runs a replay first, so live runs compare against it.
A run with any failure never becomes the baseline. A scenario saved with the
older exact page hash gets a skeleton on its next replay.

## Apps behind a sign-in

`compare`'s live lane talks to the real backend, so it needs credentials when
the app does. Pass them on the call; they are used for the run and never saved,
and any value that would appear in a result is replaced by `[redacted:auth]`:

```
replaytest {action: "compare", name: "checkout",
  header_env: {"Authorization": "APP_TOKEN"}}
```

- `header_env` reads each header's value from an environment variable where
  the MCP server runs; `headers` takes the value itself. Headers are sent only
  to the app's origin, and to `header_origins` if you list them.
- `cookies` and `storage_state` (a Playwright storage state file: cookies and
  localStorage) are set before the first page loads, in both lanes, for apps
  that read a token at start.
- `field_env` (or `fields`) types a value into an input step by its
  selector, in both lanes: `{"input[name=\"pwd\"]": "APP_PASSWORD"}`. Passwords are
  never recorded, so a flow that logs in through its own steps needs this for
  the live lane.
- A page answered 401 or 403 fails saying so, and what to pass.
- Replay fetches scripts, styles and images live, and sends them the same
  headers, on the app's origin and `header_origins` only, so a front end
  behind a sign-in loads. A failed replay says whether its static files were
  refused (pass `base_url` or credentials) or no server answered (the server is
  down; pass `base_url`).

### WordPress admin pages

A WordPress admin flow records and replays like any other, with a few
things to know:

- Record the login too: open `wp-login.php` through the proxy, sign in, and
  carry on. The live lane then signs in through the same steps; pass the
  password with `field_env: {"input[name=\"pwd\"]": "WP_PASSWORD"}` (use the selector
  the recorded step has; `show` returns the scenario with its steps). Alternatively, sign in once in a
  browser, save its cookies (`wordpress_logged_in_*`, `wordpress_sec_*`) to a
  Playwright storage state file, start the recording on an admin page, and
  pass `storage_state` instead.
- Nonces are redacted wherever they appear (`_wpnonce`, `_ajax_nonce`,
  `X-WP-Nonce`, `wpApiSettings.nonce`, heartbeat nonces), and a redacted
  nonce matches whatever the page sends, so a recording replays after the
  nonce has expired, and the live lane uses the fresh one the server issues.
- The REST root and `ajaxurl` that `wp_localize_script` writes into inline
  scripts are rewritten to the proxy, so the admin's REST and admin-ajax calls
  are recorded. So are absolute URLs in the site's JSON answers (a REST
  index's links, a plugin's settings payload). A plugin that pins its inline scripts with a CSP hash keeps
  calling the site directly; the proxy logs an
  `inline_script_urls_not_rewritten` diagnostic when that happens.
- `admin-ajax.php` calls are told apart by their `action` (and other query
  values), not answered in recorded order. The heartbeat posts every 15-60
  seconds; a replay that beats more often than the recording did gets the
  last answer again, as long as the beat's form fields match. If one varies
  between beats (`has_focus`), name it with `set_ignore_body_fields`.
- Check `unused_recordings` after the first replay: a page listed there was
  recorded but never loaded, so the steps that reach it are missing.

`chrome_path`, or `AGNT_CHROME`, picks the Chrome or Chromium binary when none
is on `PATH`. Scenario and report files are written readable by you only.

## Chrome's sandbox on locked-down hosts

`replay` and `compare` start headless Chrome with its sandbox on. Some hosts
restrict unprivileged user namespaces, which the sandbox needs: Ubuntu 24.04
and CI runners built from that image, among others
(`sysctl kernel.apparmor_restrict_unprivileged_userns` prints `1`). There
Chrome stops with "No usable sandbox", and agnt's error names the fix. On a
disposable CI runner, pass `chrome_no_sandbox: true`, or set
`AGNT_CHROME_NO_SANDBOX=1` (exactly `1`) where the MCP server runs. On a
machine you keep, give Chrome an AppArmor profile that allows user namespaces
instead. The opt-in is never on by default, and a run without the sandbox says
so.

## Measuring CI time and grid cost

`compare` runs `runs` live runs and `runs` replay runs, alternating them, with
replay first: 3 each by default, at least 3, at most 20. It times agnt's own
driver: a fresh headless Chrome per run, the steps, the settle after each step
(at least 300ms, longer while requests the recording saw are still due, in
both lanes), and
teardown. A suite runner that keeps one browser open pays the
browser start once, so your own runner's numbers will differ. A run whose check
fails ends there and counts as a failed run, so a flaky backend shows up as
failures and as time, instead of stopping the measurement.

The median is the typical run; the mean and the total include the failed runs
at their real length. On a flaky backend the median hides the failures and the
mean shows them, so `compare` reports both.

### What we measured

Two set-ups, both on one 4-core Linux runner, local headless Chrome. Every
number below comes from `compare`'s own report.

**A small app** (3 steps; its own API, one cross-origin API, one third-party
API; 5 runs per lane). With a healthy backend, replay saves little: the run is
mostly browser start (about 1s) and the fixed settle (0.9s).

| Backend | Live median | Replay median | Speedup (median) | Live failures |
|---|---|---|---|---|
| Healthy, no added latency | 2.04s | 2.05s | 1.0× | 0/5 |
| Realistic latency | 2.45s | 2.08s | 1.2× | 0/5 |
| Slow document | 2.74s | 2.38s | 1.2× | 0/5 |
| Flaky orders API (every 3rd call fails) | 2.15s (mean 15.8s) | 1.97s | 8.0× by mean | 2/5 |

**A simulated microservice backend.** The topology is simulated: 23 stub
services on loopback, each its own origin, 47 calls per run over 3 steps, call
chains 3 to 5 deep. Latency is seeded lognormal (p50 10ms, p99 about 225ms,
1 call in 1000 takes 1s). A failed call fails its run, as a front end with no
retry would. Backend start-up time is not measured: the stubs are already
running.

| Per-call error rate | Runs per lane | Live failed | Expected | Live median / mean / total | Replay median / mean / total | Speedup (median / mean) |
|---|---|---|---|---|---|---|
| 0.1% per call | 30 | 0/30 (0%) | 4.6% | 2.19s / 2.25s / 68s | 1.92s / 1.94s / 58s | 1.14× / 1.16× |
| 1% per call | 30 | 10/30 (33%) | 37.6% | 2.53s / 3.69s / 111s | 1.91s / 1.93s / 58s | 1.32× / 1.91× |
| 1.9% per call | 15 | 8/15 (53%) | 59.4% | 5.92s / 4.32s / 65s | 1.85s / 1.83s / 27s | 3.20× / 2.36× |
| 0.1%, plus one service failing 20% of its calls | 15 | 4/15 (27%) | 38.8% | 2.04s / 3.11s / 47s | 1.81s / 1.82s / 27s | 1.13× / 1.71× |

Expected is 1−(1−p)^N over the run's 47 calls, which assumes calls fail
independently. The 0.1% rate is a chosen target, not a measured one; 0 failures
in 30 runs is within what 4.6% predicts (about 1.4 runs). Half of each lane's
injected failures are 503s and half are 3s timeouts, so a failed live run is
slower than a passing one: in the 1.9% lane more than half the runs failed,
which is why its median is above its mean. Replay failed 0 runs in every lane.

What this says:

- **Replay removes a class of failure, not a large share of time.** With a
  healthy backend the speedup is 1.0–1.2×, because the run is mostly browser
  start and settle time. Time saved grows with backend latency and with
  failures: a failed live run costs its full timeout.
- **The failure rate grows with fan-out.** At a 1% per-call error rate, 47 calls
  make roughly one live run in three fail. Replay ran every lane green.
- **It does not help** when the backend is fast and reliable, when the test is
  of the backend itself, or when what breaks is the front end: the front end
  is still served live in replay.

### Why backend calls matter more as fan-out grows

Measured in production at large companies:

- In Google's fleet, 1.9% of RPCs end in an error, and half of RPC methods have
  13 or fewer descendants (Seemakhupt et al., SOSP 2023,
  [paper](https://foci.uw.edu/papers/sosp23-rpc.pdf)).
- In Alibaba's traces, the median call-graph depth is 2 to 4, the P99 depth is
  6, and a request touches up to 39 services at P99 (Huye et al., USENIX ATC
  2023, [paper](https://www.usenix.org/system/files/atc23-huye.pdf)).
- A leaf's p99 of 10ms becomes 140ms for a request that waits on the whole
  fan-out (Dean and Barroso, *The Tail at Scale*, CACM 2013).
- At Google, 14% of large tests were flaky against 0.5% of small ones
  (Listfield, Google Testing Blog, 2017).
- In the Go Developer Survey, 37% of applications have more than 10
  microservices.

If calls fail independently, the chance that a run sees at least one failure
is 1−(1−p)^N:

| Calls per run (N) | p = 0.1% | p = 1% | p = 1.9% |
|---|---|---|---|
| 10 | 1.0% | 9.6% | 17.5% |
| 47 | 4.6% | 37.6% | 59.4% |
| 100 | 9.5% | 63.4% | 85.3% |
| 200 | 18.1% | 86.6% | 97.8% |

Real failures are not independent: they cluster in one degraded service or
one bad deploy, which the "one degraded service" lane above models. Most flaky
tests are not caused by backends: studies of flaky tests attribute roughly 5 to
13% to network and other external causes (Luo et al., FSE 2014; Romano et al.,
ICSE 2021; Gruber et al., ICST 2021). That minority is the class replay
removes, and it grows with the number of services a page calls.

### Grid cost

To estimate cloud-grid cost, pass all four `grid` inputs. None has a default:

```javascript
replaytest {action: "compare", name: "checkout", runs: 5, grid: {
  price_per_parallel_month: 99,
  price_source: "https://www.browserstack.com/pricing (Automate Desktop, 1 parallel, billed annually; read 2026-12-09)",
  runs_per_month: 2000,
  minutes_per_parallel_month: 4800
}}
```

```
live_minutes_per_run = live_total_minutes / live_runs        (failed runs at their real length)
grid_minutes_month   = live_minutes_per_run × runs_per_month × (1 + live_flake_rate)
parallels_needed     = ceil(grid_minutes_month / minutes_per_parallel_month)
estimated_cost_month = parallels_needed × price_per_parallel_month
```

The `(1 + live_flake_rate)` term assumes each failed run is rerun once. The
result is labelled as an estimate and repeats every input. The price is
whatever you pass. The BrowserStack figure above is what its public pricing
page listed on 2026-12-09; check it yourself, because prices change.

The minutes are measured in local headless Chrome. A grid session also pays
remote session start, which this does not include. Replay takes the backend
out of the run; the front end is still served, and it does not replace
cross-browser or real-device coverage. Read the estimate as what this suite
occupies on a grid when it runs live, not as a quote for dropping the grid.

## Testing against another team's services

A common case: your front end calls services another team owns, such as a
central auth or accounts team, and your end-to-end tests fail whenever their
staging is slow, redeploying or down. Replay fits this well, with limits worth
knowing up front.

**What works.** Calls the page makes with `fetch` or `XHR` to the other team's
API are captured from the page during `record` and answered from the recording
at replay, whatever origin they go to. Their staging can be down. A sign-in
state the app reads from an API call (`/me`, `/session`, a token endpoint
called with `fetch`) replays like any other call.

**What does not.**

- **Redirect-based sign-in is not replayed.** OIDC and SAML log-ins navigate
  the whole page to the identity provider and back. Replay serves only the
  app's own pages, not the identity provider's. Each replay starts a fresh
  browser with no cookies or storage, and navigates to the app's own URL, so a
  page that redirects an anonymous visitor to sign in will redirect at replay
  too. For local sign-in, use agnt's dev OIDC issuer
  ([Dev Auth](./dev-auth.md), [demo](../demos/dev-oidc-personas.md)) for live
  runs; replay itself does not go through the proxy, so it does not reach that
  issuer either.
- **Recordings go stale.** When the other team changes its API, your
  recording still answers with the old shape, and replay stays green. Re-record
  the flow, or update the recording with `edit` when you know what changed.
  `compare` runs the scenario live too, and a live run fails when an element a
  step needs no longer appears or the page's skeleton changes. It cannot
  tell a contract change from a flaky backend, and it does not see a change
  that leaves the page looking the same. It is not a contract test.

**Credentials.** Recordings of another team's service often carry tokens and
session cookies. They are redacted before the file is written (see
[Redaction](#redaction)); personal data in their responses needs your own
`fields` or `patterns` rules.

## Licensing

agnt Pro uses **self-hosted, offline license validation** — the binary embeds only
a public key and verifies the signature locally. There is no runtime phone-home.

```bash
agnt activate <key>        # validate + install a license blob, offline
agnt license status        # state, email, expiry, days left, capabilities
agnt license deactivate    # remove the installed license
```

The dividing line is **breadth of operation**, not a fixed tool list: single-page
operations (responsive/API/loading/accessibility audits, snapshots, browser
debugging, process and proxy management) are free; whole-site, multi-page, and
application-wide work is Pro. A paid license that has passed its expiry normally
keeps working for a 14-day grace period, with a renewal warning, before Pro
capabilities stop. A trial ends on its last day. `stop` and `cancel` always work,
so a recording that is running when a license ends can still be saved.

The license blob is stored per-user at `~/.local/state/agnt/license.lk`
(`$XDG_STATE_HOME/agnt/license.lk`), written atomically at mode 600.

## Current limitations

- Recording requires daemon mode; the non-daemon path says so rather than
  half-recording.
- Cross-origin capture needs the app open through the agnt proxy when `record`
  starts. With no page connected, `record` says that calls to other origins are not
  being captured.
- The page sends clicks and keystrokes to agnt ten at a time, one batch a
  second, and every keystroke counts. After typing a lot, wait a few seconds
  before `stop`, or the last steps are missing from the scenario.
- A request made before agnt's script runs, such as an inline `<head>` script, is
  not seen.
- `refine` needs `ANTHROPIC_API_KEY` or `CLAUDE_KEY` at runtime.
