---
sidebar_position: 10
title: "Mock services"
description: "Run stand-ins for Stripe, PayPal, email and SMS services on your machine, write your own, and check what your app does when they fail."
---

import LiveDemo from '@site/src/components/LiveDemo';

# Mock services

Run your checkout, your receipts and your text messages without an account at
any provider. agnt starts stand-ins for the services on your own machine: they
keep state, refuse bad requests, honour idempotency keys and send signed
webhooks to your app.

:::caution A mock is not the provider
Each mock answers part of the provider's API, listed in
[Coverage](/features/mock-coverage). Test against the provider's own sandbox
before you launch.
:::

<LiveDemo demo="mocks" title="Try it on a sample shop">

Pay with a test card, then have agnt deliver the same webhook twice and see
what the shop packs.

</LiveDemo>

{/* DEMO VIDEO: goes here once site/static/video/mocks.webm is published, with
import DemoVideo from '@site/src/components/DemoVideo'; at the top.
<DemoVideo
  src=/video/mocks.webm
  poster="/img/mocks-poster.webp"
  label="A bakery's payment webhook is delivered twice and the shop packs two boxes. The AI adds one line, and the next payment, also delivered twice, is packed once." />

*Full story: [Paid once. Packed twice.](/demos/mocks).*
*/}

## Turn it on

Add a block to `.agnt.kdl`, then approve it with `agnt allow`:

```kdl
mocks {
    app "http://localhost:3000"
    services {
        stripe {
            webhook "http://localhost:3000/api/webhooks/stripe"
        }
        resend
    }
}
```

Restart your app's script. agnt gives it each address as
`AGNT_MOCK_<SERVICE>_URL`, and the webhook secret under the name Stripe's docs
use, `STRIPE_WEBHOOK_SECRET`.

## Point your app at it

Resend and Amazon SES need nothing: their libraries read their address from the
environment, and agnt sets it. Others take it in code:

```js
const mock = process.env.AGNT_MOCK_STRIPE_URL && new URL(process.env.AGNT_MOCK_STRIPE_URL);
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY,
  mock ? { host: mock.hostname, port: mock.port, protocol: 'http' } : {});
```

Use any key that starts with `sk_test_`. The setting for each library is on the
[coverage page](/features/mock-coverage). Two have none: PayPal's server SDK
cannot use the mock, and Twilio's needs a custom HTTP client. agnt does not
redirect traffic behind your back.

## In the browser

Open your app through agnt's proxy. A page that loads Stripe.js or the PayPal
SDK gets agnt's stand-in instead, with no change to the page:

- **Stripe.js:** the Payment Element and card Elements, `confirmPayment`,
  `confirmCardPayment`, `createPaymentMethod`, `retrievePaymentIntent` and 3-D
  Secure.
- **PayPal:** `Buttons` with `createOrder`, `onApprove`, `onCancel` and `onError`.
  If your code adds the script itself, set
  `sdkBaseUrl: '/__devtool_mocks/paypal/sdk/js'`.

They have a dashed border and say "agnt mock". Anything else they are asked for
throws an error that names it. Hosted pages work too: a Checkout session's `url`
opens a mock payment page.

## Cards and keys

Only Stripe's published test cards work: `4242 4242 4242 4242` pays,
`4000 0000 0000 0002` is declined, `4000 0000 0000 3220` asks for 3-D Secure. Any
other card number is refused. So is a live key. Neither is written to the log.

Postmark takes `POSTMARK_API_TEST` (Postmark's own test token, always
accepted) or a server token. On Postmark that token checks a request without
sending it; here every send is captured, searchable and gets its webhooks,
whichever token it used. Declare the right one as `token "<guid>"` on
`services.postmark` and any other token is refused with 401 (ErrorCode 10). Without it the mock cannot tell a wrong GUID from the right
one: it refuses only tokens that are not GUID-shaped, so a test of a revoked
or wrong token needs the declared token.

## See what happened

The panel gets a **Mocks** tab with every call, its request and response, and
every webhook with your app's answer. Email and texts sent to a mock also appear
in the [Outbox](/features/outbox) when it is on.

Your AI reads the same log with the `mocks` tool, and can open a dispute, renew a
subscription or send a webhook again.

## Webhook options

A webhook URL may carry basic-auth credentials, for a receiver that checks
them: `webhook "http://hooks:secret@localhost:3000/hooks/postmark"`. The
password never shows in the panel or the log. `events "Bounce" "SpamComplaint"`
sends only those event types, as a Postmark webhook sends only the ones it
subscribes to.

## Write your own

Describe a service in `.agnt/mocks/inventory.json` and name the file in
`.agnt.kdl`:

```kdl
mocks {
    services {
        inventory {
            file ".agnt/mocks/inventory.json"
        }
    }
}
```

```json
{
  "title": "Inventory",
  "auth": { "header": "X-Api-Key" },
  "collections": {
    "items": { "path": "/items", "id_prefix": "it_", "required": ["sku"], "seed": [{ "id": "it_1", "sku": "mug", "qty": 3 }] }
  },
  "routes": [
    { "path": "/stock/:sku", "responses": [{ "status": 503 }, { "status": 200, "body": { "sku": "{{path.sku}}", "qty": 3 } }] },
    { "method": "POST", "path": "/reserve", "status": 202, "body": { "qty": "{{body.qty}}" }, "webhook": { "type": "reserved", "body": { "qty": "{{body.qty}}" } } }
  ]
}
```

A collection answers list, create, read, update and delete. A route can have
`when` conditions, a `delay_ms`, or a list of `responses` given in turn, the last
one repeating. `{{path.x}}`, `{{query.x}}`, `{{header.X}}`, `{{body.x}}`, `{{seq}}`,
`{{uuid}}`, `{{now}}`, `{{now.unix}}` and `{{now.unix_ms}}` are filled in, the time
from the mocks' clock; `{{literal.open}}` and `{{literal.close}}` write `{{` and
`}}`. The file contains only data. When you save it, the mock reloads it on
the next request. A successful reload restores collections to their seed rows,
restarts response sequences and scenarios, and resets route faults’ hit counts.
If the edit is invalid, agnt reports why and keeps the last working version.

### Matching, scenarios and faults {#own-mock-matching}

`when` takes exact values (`path` by parameter name, `query`, `header`,
`body` by dot path) and, by reference (`path.<name>`, `query.<name>`,
`header.<Name>`, `body.<dot.path>`):

- `regex`: the value must match (patterns up to 256 characters, checked when the file loads);
- `present` / `absent`: the value must be there, or not (a JSON `null` is there).

A `scenario` makes a route stateful, the way WireMock's scenarios do: the route
answers only while its scenario is in `state` (every scenario starts in
`start`), and moves it to `next`. A reset puts every scenario back.

```json
{ "routes": [
  { "method": "POST", "path": "/pay", "when": { "absent": ["header.Idempotency-Key"] }, "status": 400, "body": { "error": "key required" } },
  { "method": "POST", "path": "/pay", "when": { "regex": { "body.card": "^4242" } }, "scenario": { "name": "pay", "state": "start", "next": "paid" }, "status": 201, "body": { "id": "{{uuid}}" } },
  { "method": "POST", "path": "/pay", "scenario": { "name": "pay", "state": "paid" }, "status": 409, "body": { "error": "already paid" } },
  { "method": "POST", "path": "/send/:id", "fault": { "type": "lost_response", "max_hits": 1 }, "body": { "ok": true } }
] }
```

A route's `fault` is acted out by the same engine as the
[`fault` action](#faults) (`http_error`, `latency`, `packet_loss`,
`lost_response`), on every request to that route's method and path, so it
needs that method and path to itself: a fault on a route with `when` or
`scenario`, or one whose path overlaps another route or collection endpoint
for the same method, is refused when the file loads. A file can declare up
to 20 route faults. Like every fault it is Pro: without it the request is refused
with the Pro message, not answered as if the fault were not there. Clearing
faults with the tool leaves a file's faults as they are, hit counts included;
a reset re-arms them.

A route with `responses` gives each response's own status, headers, body,
delay and webhook; the same fields on the route beside them are refused.

A project's own mock serves sandboxed responses. When the file loads, agnt
refuses forbidden response header names such as `Set-Cookie`,
`Access-Control-Allow-Origin` and `Content-Security-Policy`. Each `when.path`
key must name a parameter of that route. A placeholder in `Content-Type` is refused
(the request must not choose how the answer is read), and a filled-in header
loses control characters.

### From a recording {#from-recording}

agnt can write the file for you from traffic it recorded: a
[replay test](/features/replay-testing) scenario, or a saved
[flow recording](/demos/flow-history).

```text
mocks {action: "from_recording", service: "weather", scenario: "checkout", origin: "https://api.weather.example"}
```

Set `origin` to a third-party origin the page called or to `app` for the
app's own API. agnt groups its calls by method and path. It looks for a path id,
query value or JSON or form field that explains which answer to give.
A missing field can matter too, as on a first page without a cursor. JSON
`null` counts as present. agnt skips a query key repeated in any call and a
body field that ever holds an object or array.
Flows keep path ids, while replay tests keep only `:id`. agnt skips fields
that change on every call, such as timestamps and nonces. If no single field
works and there are at most 12 candidates, agnt tries pairs.

Each recorded value or pair must always give the same answer. Several values
can share an answer if at least one value repeats. The same rule applies to
pairs. The mock gets one route per distinct value or pair and returns 501 for
an unseen value or combination. If no condition works, the mock gives the
answers in recorded order.

When a JSON response repeats a request body value, agnt can replace it with
a placeholder such as `{{body.customer.name}}`. It looks up to four fields
deep in objects, skipping arrays. Strings need at least four characters
and numbers need at least four digits. The result and the file’s `source`
list the placeholders inferred for each route in `guesses`.

- Everything is redacted again with agnt's built-in rules, even when the
  project turned them off for replay tests, because the file is meant to be
  committed. Email addresses become `userN@example.com`. The result counts
  what was redacted.
- What could not be carried over is listed, in the result and in the file's
  `source` section: binary bodies, bodies the recording cut short, failed
  calls, calls it could not keep, response headers it dropped, and a
  recording that says it missed calls. A path with no route answers 501.
- Where the mock answers more than the recording showed, the result's and the
  file's `guesses` say so: a route recorded with one answer gives it to every
  request on that path, answers told apart by an id answer only the recorded
  ids, and answers nothing in the request told apart come in recorded order.
- It writes `.agnt/mocks/<service>.json` and does not replace an existing file
  unless you pass `overwrite: true`. Nothing runs it until `.agnt.kdl` names
  it and `agnt allow` approves that change.

What it can record is what agnt's proxy sees. A replay test scenario holds the
app's own API and the calls the page made to other origins; a flow recording
holds the app's own API only. Calls your server makes to a provider do not pass
through agnt, and agnt's mocks never forward to a real provider.

#### Check it before you turn it on

Read `guesses`, `left_out` and `headers_dropped` to see what might differ.
Credentials and email addresses are already replaced, but names, phone
numbers and postal addresses are not detected: search the file for them and
remove any before you commit it.
Name the file in `.agnt.kdl` and run `agnt allow`.
Call `mocks {action: "status"}`. If the file fails to load, look for
`Not usable yet: <reason>`.
Send one recorded request to the mock and compare its answer with the recording.

## Playbooks: what if it fails? {#playbooks}

*Pro.* A playbook takes your running app through one failure, from start to
finish, then checks what the app did about it.

Each playbook runs on the payment mocks it names:
- on Stripe, PayPal, Paddle and Mollie: `webhook-late`, `webhook-duplicate`,
  `webhook-never` and `outage-slow-recovery`;
- on Stripe, PayPal and Paddle: `webhook-out-of-order` and `charge-timeout-retry`;
- on Stripe and Paddle: `webhook-forged`, `unknown-event`, `card-declined`,
  `renewal-retry-recovers`, `refund-too-much` and `refund-fails-later`;
- on Paddle: `cancel-at-period-end`, `dunning-canceled`, `upgrade-prorated` and `tax-total`;
- on PayPal, Paddle and Mollie: `return-unpaid`;
- on Mollie: `payment-expired` and `webhook-id-only`;
- on PayPal: `capture-pending`;
- on Stripe: the rest of the payment playbooks.

Pick the mock with `service` when the project has more than one.

| Playbook | What happens |
|---|---|
| `webhook-late` | The customer is back before the webhook |
| `webhook-duplicate` | Every webhook arrives twice |
| `webhook-out-of-order` | Webhooks arrive newest first |
| `webhook-never` | The webhook is lost |
| `charge-timeout-retry` | The charge goes through, the answer does not, and the app retries |
| `3ds-abandoned` | The customer closes the bank's page, then pays with another card |
| `refund-then-dispute` | Half is refunded, then the rest is disputed |
| `renewal-recovered` | A renewal is declined and paid days later |
| `email-batch-trouble` | The email provider answers 429 mid-batch and one address bounces |
| `payment-ok-email-down` | The payment works while email is down |
| `outage-slow-recovery` | The payment provider is down, then slow, then well |
| `processing-then-failed` | 20.00 EUR by SEPA Direct Debit through the app's priced checkout (a Checkout Session completes unpaid); one debit settles, the next fails. Processing is not paid |
| `webhook-forged` | Webhooks with a bad signature, a 10-minute-old one and a changed body, then the real payment |
| `unknown-event` | A signed event type the app has no handler for (`charge.updated` on Stripe, `customer.updated` on Paddle) |
| `return-unpaid` | The customer opens the app's return or success page before paying. The order must stay unpaid until the provider says otherwise |
| `payment-expired` | The customer picks iDEAL and never comes back from the bank; Mollie expires the payment. The order must not be paid, and must say so (`order.values.expired`) |
| `webhook-id-only` | Someone posts the id of an open, unpaid payment to the Mollie webhook. The app must fetch the payment, not take the call as news of a payment |
| `capture-pending` | PayPal's order is COMPLETED but its capture comes back PENDING for review. The first capture completes later, the second is declined; the order is paid only when the money really moves |
| `refund-fails-later` | A bank returns a Stripe refund or Paddle rejects a pending adjustment. On Paddle the pending items must cover the full collected amount, the request must succeed and the order must stay unrefunded during review and after rejection |
| `renewal-lost` | A renewal is declined, every retry fails, and the subscription is canceled |
| `renewal-retry-recovers` | A renewal declines. The customer adds a card and pays on Stripe's next retry or through Paddle's payment update checkout. Paddle also retries a later decline on the existing card. Grant one period for each recovery and one for the next normal renewal |
| `dunning-canceled` | Paddle retries the declined renewal. Keep access while `past_due` without granting another period. Remove access when Paddle cancels |
| `cancel-at-period-end` | Request cancellation through the app. Keep the plan active and paid features available until the scheduled date, then show cancellation and remove access |
| `subscription-webhooks-replayed` | Paddle repeats a completed renewal and delivers an older active update after cancellation. Deduplicate by `event_id` and compare `occurred_at` before updating status |
| `pause-resume` | Pause immediately through a billing date. Check access, billing and periods while paused. Restore access and grant one period when the resume charge completes |
| `upgrade-prorated` | Halfway through a period the customer upgrades. Check for a 2xx response and a higher price. Compare the single positive prorated charge with `account.total`. Show the higher plan without granting another period |
| `tax-total` | Two checkouts use agnt's 20% test rate. Compare `order.total` with Paddle's `grand_total` with tax added and with tax included |
| `dunning-unpaid` | Every retry fails and the account marks the subscription unpaid, which sends no deletion event |
| `trial-ends-no-card` | A free trial started with no card ends as its `trial_settings` say: canceled, paused or past due. Needs `subscribe_trial` in `app.json` |
| `zero-decimal` | 20.00 USD, then 500 JPY: in yen the amount Stripe takes is 500, not 50000 |
| `discount-total` | Promotion codes for 15% and 4.50 off 20.00 USD, and a switched-off one; the order must record Stripe's total |
| `card-declined` | The card is declined (Stripe's insufficient-funds card, Paddle's published declined card); the order stays payable and the next card works |
| `refund-too-much` | The app refunds 75%, then asks for 50% more; Stripe or Paddle refuses the second |
| `link-scanner` | A mail scanner fetches the emailed link (HEAD, then GET, no cookies) before the person clicks it |
| `link-superseded` | The person asks for the email again; the older link must stop working |
| `link-bad-token` | The link arrives cut short, is used twice, or has expired |
| `link-other-device` | The link is opened on a phone with no session, and on a computer where someone else is signed in (who must stay signed in as themselves) |
| `link-undeliverable` | The address bounces, so the link never arrives; then the person asks again and the provider refuses the address outright |
| `link-resend-abuse` | Eight requests in a row for one address, and probing which addresses have accounts |

Payment playbooks check the app's order or account status, recorded totals
and fulfilment against the mock's records. See the cases and evidence in [the Stripe coverage contract](https://github.com/standardbeagle/agnt/blob/main/docs/mocks/stripe-coverage.md)
and [the Paddle one](https://github.com/standardbeagle/agnt/blob/main/docs/mocks/paddle-coverage.md).

Tell agnt how to use your app in `.agnt/mocks/app.json`:

```json
{
  "checkout": { "method": "POST", "path": "/api/checkout", "body": { "sku": "mug" } },
  "order_id": "order.id",
  "order": {
    "path": "/api/orders/{order}",
    "field": "status",
    "values": { "paid": ["paid"], "unpaid": ["pending"], "refunded": ["refunded"], "disputed": ["disputed"] }
  }
}
```

PayPal also needs `complete`, the request on which your app captures the order.
Refunds, subscriptions and batches use `refund`, `subscribe` with `account`, and
`notify`. If one is missing, the playbook says which. `refund` may use `{order}`
and `{amount}`, which here is in the currency's minor units (`"1500"` for 15.00),
as a refund amount is read off the charge:

```json
{ "refund": { "path": "/api/orders/{order}/refund", "body": { "amount": "{amount}" } } }
```

A partly refunded order can be listed under `order.values.partially_refunded`;
the refund playbooks accept it, or `paid`, after a partial refund.

`zero-decimal`, `discount-total` and `processing-then-failed` need two more entries. `priced_checkout`
starts a checkout at a price the playbook picks: its path and body may use
`{currency}`, `{amount}` (in major units, as a customer reads a price: `"500"`
for 500 JPY, `"20.00"` for 20 USD) and `{promo}` (a promotion code, or empty).
`order.total` is where your order reading has the total your app recorded, in
the currency's minor units. Two more readings are optional and make more checks
run: `order.currency` (the order's currency code) and `order.fulfilled` (how many
times the order was shipped or granted). A check whose reading is missing is
reported as not checked, with the field it needs:

```json
{
  "priced_checkout": { "path": "/api/checkout", "body": { "currency": "{currency}", "price": "{amount}", "code": "{promo}" } },
  "order": { "path": "/api/orders/{order}", "field": "status", "total": "total_cents", "currency": "currency", "fulfilled": "shipments", "values": { "paid": ["paid"] } }
}
```

`renewal-lost` reads the account as `canceled` once access has ended, so list
what your app shows then under `account.values.canceled`.

For `tax-total`, use a price with `tax_mode` set to `account_setting` so both
settings take effect. Set `order.total` to the field holding the grand total.

For Paddle subscriptions, `subscribe` must create exactly one transaction with a recurring price.
The playbook pays at the mock and uses the response field named by `account_id`
(default `id`) as `{account}`. Map `account.fulfilled` to the count of paid
periods. Keep access while the account is `past_due`.

```json
{
  "subscribe": { "method": "POST", "path": "/subscribe" },
  "account_id": "id",
  "pause": { "method": "POST", "path": "/pause/{account}" },
  "resume": { "method": "POST", "path": "/resume/{account}" },
  "upgrade": { "method": "POST", "path": "/upgrade/{account}" },
  "cancel": { "method": "POST", "path": "/cancel/{account}" },
  "account": {
    "path": "/account/{account}", "field": "plan",
    "fulfilled": "periods", "total": "total", "access": "paid_features", "plan": "price_id",
    "values": { "active": ["active"], "past_due": ["past_due"], "paused": ["paused"], "canceled": ["canceled"] }
  }
}
```

The optional `account.access` path points to a boolean in the account response.
For example, `"paid_features": true` means paid features are available.
Without this mapping, access checks are skipped with a reason and status
checks still run. Only `cancel-at-period-end` needs the optional `cancel`
request. It should schedule cancellation for the end of the billing period.

Only `pause-resume` needs the optional `pause` and `resume` requests. Both should
take effect immediately. Resume with `on_resume` set to `start_new_billing_period`.
Map read-only access to false for paid features.

The optional `upgrade` request moves the account to its higher plan.
Set `account.plan` to the response field containing the new Paddle price ID.
For an app-specific plan name, add `"upgraded": ["pro"]` to `account.values`.
Without `account.plan`, the plan check is skipped.
`account.total` names the upgrade amount in minor units. For immediate billing
use the completed subscription update's `details.totals.grand_total`. For
next-period billing use the extra amount on the next renewal, excluding the
regular plan price. Both `tax-total` and `upgrade-prorated` poll for the expected
amount for up to `wait_seconds` while the app processes its webhooks. A missing request or reading leaves its checks incomplete.

Every Paddle playbook checks the five-second answer time for webhooks it sends.
For `charge-timeout-retry`, reconcile a lost `POST /transactions` answer before
collecting payment again. Paddle documents no idempotency key for this call.

### Flows that finish from an emailed link {#link-flows}

Sign-up verification, password reset, sign-in links and invites finish in the
person's inbox. The `link-*` playbooks start the flow the way your page does,
take the link out of the email the mock captured (from any email mock), and
open it the ways links really get opened. A link goes through Postmark's link
tracking when the email asked for it (`TrackLinks`), as it would in production.
The playbooks open only links that lead back to your app on this machine; an
email whose link points at another host, such as a hard-coded production
domain, fails the check and says so.

List each flow under `links`:

```json
{
  "links": [{
    "name": "signup",
    "start": { "method": "POST", "path": "/api/signup", "body": { "email": "{email}" } },
    "state": {
      "path": "/api/test/account?email={email}",
      "field": "status",
      "values": { "done": ["verified"], "pending": ["pending"], "undeliverable": ["bounced"] }
    },
    "session": { "path": "/api/me", "field": "email" },
    "expire": { "method": "POST", "path": "/api/test/expire-link", "body": { "email": "{email}" } },
    "link": "/verify"
  }]
}
```

- `start` asks your app to send the email; `{email}` is an address the
  playbook makes up for the run.
- `setup` is optional: a test-only request that makes `{email}` an account
  before the flow starts. A password reset or a sign-in link emails only
  existing accounts, so those flows need it.
- `state` reads the flow for that address. `done` and `pending` are required;
  `undeliverable` is what your app shows after the provider bounced the email,
  and `link-undeliverable` needs it.
- After opening the link, the playbook finishes the way your page's form
  would: a POST to the page's own address. If your page does something else,
  give `confirm` (`{link}` is the page's path and query, `{token}` the token in
  it).
- `session` is optional: who is signed in on a device, read from `field`, or a
  401. With it, a link used twice is judged by whether it signed anyone in.
- `expire` is optional: a test-only request that expires an address's
  outstanding link. Without it, the expired-link check reports not checked.
- `link` picks the flow's link out of an email that has others, by path
  prefix. `token` names the query parameter that holds the token (default
  `token`).

Each check needs evidence: a check whose email never arrived, or whose state
your app's answer does not name, is reported as not checked rather than passed.
A link that must not work has to be refused: a crash (5xx) fails the check. A
used link answered with a success page is not judged unless `session` shows it
signed someone in; answer a used link with a 4xx (`410 Gone`) and it is
checked. The account-probing check compares status and body; it does not
compare headers, so a cookie set only for new accounts is not caught. The
case of a session that expired before the link was opened is not played: the
playbook cannot expire your app's session.

Then ask your AI to run one:

```
mocks {action: "run", id: "webhook-duplicate"}
mocks {action: "report"}
```

Each check in the report passed, failed or was not checked, with what agnt saw
and why it matters. A run passes only when every applicable check passes.
If a reading is missing or unreadable, an otherwise passing run is
`incomplete`. Each skipped check says what it needs. Checks marked
`not_applicable`, such as timing when no webhook was sent, do not affect
the result. The same `seed` repeats the faults and choices with fresh IDs.
A run clears the mocks' state and makes real orders in your development database.

## Faults: one failure, on demand {#faults}

*Pro.* For a failure no playbook covers, make one service fail until you clear
it: an error status in the provider's own error format, a delay, a connection
that drops before the mock acts, or a lost response (the mock does the work,
then the connection drops with no answer).

```
mocks {action: "fault", service: "postmark", fault: {type: "http_error", status: [429], max_hits: 2}}
mocks {action: "fault", service: "postmark", fault: {type: "lost_response", path: "^/email", max_hits: 1}}
mocks {action: "fault", clear: true}
```

`path` is a regular expression on the request path; `methods`, `probability`
(omitted means every matching request) and `max_hits` narrow a fault further.
A field the type does not use (`status` on a latency fault) is refused.
`status` and `log` show each fault and the calls it hit. `clear: true` with an
`id` (such as `fault-2`) removes that one fault; `reset` and `run` clear them
all.

`packet_loss` and `http_error` act before the mock checks credentials, as an
outage answers before the provider looks at the request; `lost_response` and
`latency` act on whatever the mock answered, a 401 included, and the call's
log keeps that answer. A latency fault holds the answer after the mock has done
the work, as a slow
provider does, so an app that times out and retries finds the first send
already made. When several faults match one request, `packet_loss` beats
`http_error`, which beats `lost_response`; a latency fault adds its delay to
any of them, a dropped request included. A fault that another one beat keeps
its `max_hits` for the next request and is not named in that call's log.

The dev proxy's own chaos rules (the `proxy` tool's chaos, for the app's
backend) differ on one point: there a latency rule delays the request before
the backend sees it, so a caller that times out finds nothing done. The mocks
delay the answer after the work. Fault
ids are unique across services. A `lost_response` call's log keeps the answer
the caller never saw.

## Postmark edge cases

The Postmark mock follows what a Postmark sandbox server actually did
(`docs/mocks/postmark-observed.md`). Each case below can be made to happen on
demand; the right column says what a correct app does.

| Case | How to make it happen | What the app should do |
|---|---|---|
| Hard bounce | Send to `hardbounce@bounce-testing.postmarkapp.com` (or any name `@inactive.agnt.test`). The send is accepted; 3 seconds later (Postmark: about a minute) a Bounce webhook arrives, the address is suppressed on that stream, and the next send to it alone is 422 ErrorCode 406 | Mark the address undeliverable when the bounce comes, not at send time; stop sending to it |
| Delivered, then bounced | `event: "bounce"` with `message_id` (and `recipient`, `type`): a message already delivered bounces later, so the app sees Delivery, then Bounce | Let the later bounce win |
| Link tracking | Send with `TrackLinks`: the links in the email go through the mock and redirect to yours, and each visit is a Click | Don't assume the link in the email is your own host |
| Other bounce types | Send to `<type>@bounce-testing.postmarkapp.com` (`softbounce`, `transient`, `blocked`, ...) or `test@` with header `X-PM-Bounce-Type`. Only a hard bounce deactivates | Keep the address on a soft or transient bounce |
| Some recipients inactive | Send to an active and an inactive address together: 200, `Message` "Message OK, but will not deliver to these inactive addresses: ..." | Record the skipped addresses; the rest were delivered |
| Spam complaint | `mocks {action: "event", service: "postmark", event: "spam_complaint", params: {message_id: "..."}}`: SpamComplaint and SubscriptionChange webhooks; the address can never be reactivated | Stop sending; honour the complaint |
| Unsubscribe | `event: "unsubscribe"` with `message_id` (or `email` and `stream`): suppressed on that stream only | Respect it per stream |
| Reactivation | `PUT /bounces/{id}/activate`: 200 with the bounce as it was (still Inactive); the address is active a moment later. SMTPApiError and spam complaints are 1003 | Re-enable only when Postmark allows |
| Suppressions | `GET/POST /message-streams/{stream}/suppressions[/dump,/delete]` | Keep the app's list in step |
| Unconfirmed sender | Declare `senders "@example.com"` on `services.postmark`; another From is 422 ErrorCode 400 | Report the setup error; don't retry |
| Limits | 51 recipients (300), a 501-message batch (410), a batch with bad items (200, one result per item), a 10 MB message (413), an unknown stream (1235) | Split; handle each batch item |
| Template failures | An unknown alias (1101), no TemplateModel (1120), a template that does not parse (1122). Rendering follows Postmark's Mustachio, sections and each-loops included; `POST /templates/validate` answers as Postmark's does | Handle a missing template or model; validate before deploying |
| Outage, rate limit, lost response, slow answer | `mocks {action: "fault", ...}` with `http_error` (500/503/429), `lost_response`, `latency` | Retry with backoff; before resending after a lost response, search for the send |
| Revoked token | `mocks {action: "fault", ...}` with `http_error` 401 | Alert someone; don't retry in a loop |
| Webhook sent twice | `event: "redeliver"` with the event id from the log | Process each event once |
| Webhook late or out of order | `event: "webhooks_hold"`, send, wait until the webhooks you want are held (a bounce comes 3 seconds after the send; `mocks {action: "status"}` shows what is held), then `event: "webhooks_release"` with `order: "reverse"` and `delay_seconds` | Don't let an older event overwrite a newer state |
| App answered non-2xx | Answer the webhook with 5xx, 408 or 429: retried after 1, 5, 10, 10, 10 and 15 seconds (Postmark's minutes, compressed), with `X-PM-Retries-Remaining` and a stable `X-PM-Webhook-Trace-Id`. Any other 4xx drops the event | Answer 2xx only once the event is stored |
| Opens and clicks | `event: "open"` / `event: "click"` (`message_id`, `link`); refused when the message was sent without tracking | Handle tracking data if the app uses it |

The send that answered nothing is still findable: `GET /messages/outbound`
never misses a send the mock accepted. Message bodies past 64 MB in all are
replaced by a marker, and past 10,000 messages (all a search can page through) a send is refused until a reset,
rather than forgetting old ones. Search follows Postmark's rules: `recipient`
and `fromemail` take a whole address, `tag` and `metadata_<key>` are exact and
case-sensitive, `subject` is the whole subject in any case, dates are US
Eastern wall-clock time. A parameter Postmark would ignore is refused here, so a
typo cannot make a search match everything.

```
GET  /bounces?count=50&offset=0&inactive=true        # find the bounce ID
PUT  /bounces/{ID}/activate                          # 422/1003 if it cannot be reactivated
GET  /messages/outbound?count=1&offset=0&metadata_order=o-17   # did it already send?
```

## Time: test clocks and advance_time {#time}

*Pro.* Subscriptions on the Stripe mock run on a schedule: the trial-ending
warning three days before a trial ends, the trial's end, each renewal, and the
retries of a failed renewal (Smart Retries by default, 8 within 2 weeks, or a
schedule you set with the `retry_settings` event). Nothing on the schedule runs
until time moves:

- **Stripe's test clocks.** Your own tests can use `/v1/test_helpers/test_clocks`
  as they would on Stripe: attach customers with `test_clock`, advance the clock,
  and wait for `test_helpers.test_clock.ready` or poll until the clock's status
  is `ready`. Stripe's limits apply: three customers per clock, three
  subscriptions each, and at most two billing intervals per advance.
- **The shared mock clock.** `mocks {action: "event", service: "stripe", event:
  "advance_time", params: {by: "32d"}}` moves the clock every mock shares and
  runs everything that falls due on the way, oldest first. The answer lists what
  ran.

### Paddle settings and time

```text
mocks {action: "event", service: "paddle", event: "settings", params: {tax_rate: "0.2", account_tax_mode: "external", dunning_end: "cancel"}}
mocks {action: "event", service: "paddle", event: "advance_time", params: {by: "32d"}}
```

Supply any subset of the settings. `tax_rate` is agnt's test rate, a decimal
string from `"0"` (default) to `"1"`. For prices using `account_setting`,
`external` adds tax (default) and `internal` includes it. Explicit price modes
take precedence. `dunning_end` accepts `cancel` (default), `pause` or `stay`.

Pay a monthly transaction with `4000 0027 6000 3184` to make subsequent
automatic charges decline. Advancing the shared clock runs Paddle renewals,
retries, scheduled pauses, resumes and cancellations. The mock retries on
days 1, 3, 5, 7, 14, 21 and 28 within the window, which ends after 30 days or
one day before the next billing date, whichever comes first.

### Stripe bank debits

ACH Direct Debit uses Stripe's published US test account numbers (routing
`110000000`) and `pm_usBankAccount_` tokens. An account entered by hand is
verified with microdeposits first (`SM11AA`, or 32 and 45); the debit is then
processing, and succeeds or fails later with the documented code.

## Free and Pro

Free: the basic Stripe mock (a plain successful payment), the email and SMS
mocks, the browser stand-ins, your own mocks, the mail and SMS catcher, the log
and the list of playbooks.

agnt Pro (the `advanced_testing` capability): the other payment gateways
(PayPal, Braintree, Adyen, Square, Mollie, Paddle), Stripe beyond a plain
payment (setup intents, coupons, subscriptions, invoices, disputes and the
other operations the coverage page marks Pro), the simulated failures
(declining test cards, the bounce test addresses such as `inactive.agnt.test`),
injecting faults, sending a webhook again (`redeliver`), holding webhooks back,
and running playbooks. A Pro request on the free tier is
refused with 402 and says so. The license is read on every request: once Pro
is removed, a request an installed fault would hit is refused with 402 too,
never answered as if the fault were gone.

## Not supported yet

Next, in rough order: Lemon Squeezy; Mailchimp Transactional and Brevo; Vonage and MessageBird; Auth0 and Clerk;
S3-compatible storage; Slack and Discord webhooks; Algolia. Until then, write
your own.

## Compared with other tools

How the mocks relate to WireMock, gateway sandboxes, email catchers and webhook
tools: [Payment and email testing tools compared](/compare).
