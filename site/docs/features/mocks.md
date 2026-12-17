---
sidebar_position: 10
title: "Mock services"
description: "Run stand-ins for Stripe, PayPal, email and SMS services on your machine, write your own, and check what your app does when they fail."
---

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
inventory {
    file ".agnt/mocks/inventory.json"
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
one repeating. `{{path.x}}`, `{{query.x}}`, `{{body.x}}`, `{{seq}}`, `{{uuid}}` and
`{{now}}` are filled in. The file is data: nothing in it runs, and it is read
again when you save it.

## Playbooks: what if it fails? {#playbooks}

*Pro.* A playbook takes your running app through one failure, from start to
finish, then checks what the app did about it.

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
| `processing-then-failed` | A SEPA debit is processing; one settles, the next fails. Processing is not paid |
| `webhook-forged` | Webhooks with a bad signature, a 10-minute-old one and a changed body, then the real payment |
| `unknown-event` | A signed event type the app has no handler for (`charge.updated`) |
| `refund-fails-later` | A full refund starts out succeeded, then the bank sends it back as failed |
| `renewal-lost` | A renewal is declined, every retry fails, and the subscription is canceled |
| `zero-decimal` | 20.00 USD, then 500 JPY: in yen the amount Stripe takes is 500, not 50000 |
| `discount-total` | A promotion code takes 15% off 20.00 USD; the order must record Stripe's 17.00 |

Each payment playbook checks the app's own state afterwards: the order's
status, the total it recorded against what Stripe charged, and that it charged
and fulfilled at most once. Each edge case and the Stripe page behind it is
listed in [the Stripe coverage contract](https://github.com/standardbeagle/agnt/blob/main/docs/mocks/stripe-coverage.md).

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
`notify`. If one is missing, the playbook says which.

`zero-decimal` and `discount-total` need two more entries. `priced_checkout`
starts a checkout at a price the playbook picks: its path and body may use
`{currency}`, `{amount}` (in major units, as a customer reads a price: `"500"`
for 500 JPY, `"20.00"` for 20 USD) and `{promo}` (a promotion code, or empty).
`order.total` is where your order reading has the total your app recorded, in
the currency's minor units:

```json
{
  "priced_checkout": { "path": "/api/checkout", "body": { "currency": "{currency}", "price": "{amount}", "code": "{promo}" } },
  "order": { "path": "/api/orders/{order}", "field": "status", "total": "total_cents", "values": { "paid": ["paid"] } }
}
```

`renewal-lost` reads the account as `canceled` once access has ended, so list
what your app shows then under `account.values.canceled`.

Then ask your AI to run one:

```
mocks {action: "run", id: "webhook-duplicate"}
mocks {action: "report"}
```

Each check in the report passed, failed or was not checked, with what agnt saw
and why it matters. The same `seed` gives the same ids and faults again. A run
clears the mocks' state and makes real orders in your development database.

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

A Postmark recipient at `inactive.agnt.test` (any name before the `@`)
hard-bounces and becomes inactive, so the next send to it is refused (HTTP 422,
ErrorCode 406) until the
bounce is reactivated with `PUT /bounces/{id}/activate`. A bounce whose
`CanActivate` is false is refused (ErrorCode 1003). The app can look up
what it sent with `GET /messages/outbound`, including a `metadata_<key>`
search (one metadata field per search, as on Postmark; the key matches as
written). Dates in these APIs are US Eastern, as on Postmark, and searches
cover the `outbound` stream unless `messagestream` names another. `emailFilter`
matches the whole address. These are HTTP calls the app makes to the mock, the
same as to Postmark; a recovery test looks like this:

```
GET  /bounces?count=50&offset=0&inactive=true        # find the bounce ID
PUT  /bounces/{ID}/activate                          # 422/1003 if CanActivate is false
GET  /messages/outbound?count=1&offset=0&metadata_order=o-17   # did it already send?
```

Request bodies are capped at 2 MB (Postmark's own limit is 10 MB per message);
a larger one is 413.

## Free and Pro

Free: the basic Stripe mock (a plain successful payment), the email and SMS
mocks, the browser stand-ins, your own mocks, the mail and SMS catcher, the log
and the list of playbooks.

agnt Pro (the `advanced_testing` capability): the other payment gateways
(PayPal, Braintree, Adyen, Square, Mollie, Paddle), Stripe beyond a plain
payment (setup intents, coupons, subscriptions, invoices, disputes and the
other operations the coverage page marks Pro), the simulated failures
(declining test cards, the bounce test addresses such as `inactive.agnt.test`),
injecting faults and running playbooks. A Pro request on the free tier is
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
