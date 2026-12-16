# Mock external services

Status: first slice. Package `internal/mocks`; daemon wiring `internal/daemon/mocks.go`; tool `mocks`.

## What it is for

A dev app that takes payments or sends messages depends on services that are
slow, rate-limited and hard to make fail on purpose. agnt runs stand-ins for
them on loopback, so the app can be exercised end to end with no account, and
then puts those stand-ins through the failures that lose money in production.

A mock is not the provider. It answers the documented subset listed in its
coverage table. The provider's own sandbox stays the last check before launch.

## Free and Pro

| Free | Pro |
|---|---|
| Every mock server agnt ships, the browser stand-ins, webhooks, the log, coverage tables | Running a playbook: a prebuilt multi-step failure scenario with checks and a report; adding a fault (`mocks fault`) to one service |
| Mocks a project writes itself (`.agnt/mocks/*.json`) | |
| The list of playbooks and what each one does | |

The gate is `mocks.PlaybookCapability`, one constant, checked in the `mocks`
tool handler, where `replaytest` and `flow` are gated. The daemon's IPC is not
gated for `run`, as with those tools; a fault is also refused by the mocks
themselves (`Set.AddFault`) without the capability, the live check that gates
the Pro operations.

## Shape

- One loopback listener per service, at the root of its port. Official client
  libraries take a host and a port; several take no path prefix.
- State is in memory, per project, and gone on reset or restart. The mocks
  stop with the project's last session, or when the project directory is
  deleted (a removed worktree whose session is still registered).
- A service is a table of operations (`METHOD /path` to a Go function). The
  router, the coverage table and the docs are all read from that table. The
  provider's published operation list (`specdata/`, extracted from its OpenAPI
  file) supplies the rows agnt does **not** support. A provider with no
  published machine-readable list has no "not supported" rows, and its table
  says that.
- A call outside the table fails with HTTP 501 in the provider's own error
  shape, says "agnt mock", and is logged as unsupported. It never succeeds.
- A parameter the provider documents but the mock does not act on is accepted
  and named in the log entry. One the provider does not document is refused,
  as the provider refuses it.
- Faults come from the chaos engine the proxy already has
  (`proxy.ChaosEngine`). Two additions, useful to both: `lost_response` (the
  request is processed, the answer never arrives) and `max_hits`.

## Webhooks

Sent only to loopback URLs named in the approved `.agnt.kdl`, signed by the
provider's documented scheme with a secret agnt generates. A URL may carry
basic-auth credentials, sent as `Authorization` and shown only redacted; the
target is still loopback only. A service's `events` list limits its webhook to
those event types. A controller sits
between the event and the delivery; playbooks use it to hold, drop, duplicate
and reorder. Outside a playbook a non-2xx answer is logged and retried twice.
Redirects are not followed.

## User-written mocks

`.agnt/mocks/<name>.json`: routes with conditions, templated answers, response
sequences, and in-memory collections. Data, not code: no script runs. The file
must be inside the project after symlinks are resolved, and is read again when
it changes.

## Playbooks

A playbook drives the dev app the way a customer does, through the requests
named in `.agnt/mocks/app.json` (how to start a checkout, how to read an
order), plays the customer at the mock, injects the failure, and then asks two
places what happened: the app and the mock. Each check says what should be
true, what was seen, and why it matters. A check that could not be made is
reported as not checked, never as passed. A run has a seed; the same seed gives
the same ids, order and faults.

## Trust

| Risk | Answer |
|---|---|
| A live key or a real card reaches the mock | Refused, with the reason. Neither is stored or logged |
| A web page elsewhere calls the listener (DNS rebinding) | The `Host` must be a loopback name; a browser `Origin` that is not loopback is refused |
| The AI points webhooks at an internal host | Targets come from the approved config only and must be loopback |
| A custom mock file reads outside the project | Path is resolved and confined; the file can only return data |
| A custom mock file is not covered by `agnt allow` | Deliberate: it is data read again on every request, and binding it would ask for approval on every edit. What it serves is made inert: `Content-Security-Policy: sandbox`, `nosniff`, no `Set-Cookie` or other header that would undo that, and request text placed in HTML is escaped. Through the proxy it answers on the app's origin, so without this a page it served would count as the trusted local browser. `.agnt/mocks/app.json` is likewise unapproved data: it only names paths on the approved `app` URL |
| A tunnel visitor reaches the stand-ins | `/__devtool_mocks/` answers only callers the proxy trusts |
| Logged text steers the AI | The tool labels request bodies as data the app sent |
| Somebody takes a mock page for the real one | Every page agnt draws says it is an agnt mock; no provider logo or layout is copied |

## Limits

- Stripe answers in one API version's shape. Requests that pin another version
  are served and the mismatch is logged.
- PayPal's server SDK offers no base-URL setting, and Twilio's needs a custom
  HTTP client. The docs say so; agnt does not patch traffic.
- A Stripe.js `<script>` in HTML is replaced by the proxy. A PayPal script added
  by code needs `sdkBaseUrl`.

## Postmark templates (decision, 2026-12-16)

`POST /email/withTemplate` and `POST /email/batchWithTemplates` are free, like
`/email`; Postmark's bounce test address stays Pro on them too. How a template
exists in the mock:

- Until a template is made with `POST /templates`, any `TemplateAlias` is
  accepted and the send is captured with the alias and the `TemplateModel`
  (outbox headers `X-Agnt-Mock-Template` and `X-Agnt-Mock-Template-Model`;
  subject `Template <alias>`, text the model). An app that keeps its templates
  in Postmark's dashboard is tested without copying them, and a test asserts on
  what the app chose to send, not on rendered text.
- Once any template is made, the mock answers as Postmark does: an alias or id
  that names none is 1101. A `TemplateId` must always name a made template,
  because Postmark assigns ids.
- Made templates render `{{ name }}`, `{{ a.b }}`, `{{{ raw }}}` and a layout's
  `{{{ @content }}}`. Mustachio sections and loops are left as written, and
  `InlineCss` is accepted and does nothing. The Templates API's create, get,
  list, edit and delete are served; `validate` and `push` are not.
- Errors follow Postmark: 1101 (no id or alias, or not found), 1109 (no
  `TemplateModel`), 1122 (a model that is not an object), 1123 (`Subject`,
  `HtmlBody` or `TextBody` beside a template), 300 (addresses), 406 (a recipient
  a playbook bounce made inactive, on `/email` as well). The published test
  address never becomes inactive, so a bounce test can repeat. An address at
  `inactive.agnt.test` is the other way round: it hard-bounces and becomes
  inactive, as a dead mailbox does, so a 406 needs no playbook; it is Pro, like
  the test address.

## Next services

Not supported yet, in rough order: Braintree, Adyen, Square, Paddle, Lemon
Squeezy; Mailchimp Transactional, Brevo; Vonage, MessageBird; Auth0, Clerk;
S3-compatible storage; Slack and Discord webhooks; Algolia.
