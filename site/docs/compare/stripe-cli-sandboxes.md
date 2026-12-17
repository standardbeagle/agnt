---
title: "Test Stripe webhooks locally: CLI, sandbox or mock"
sidebar_label: "vs Stripe CLI and sandboxes"
description: "Test Stripe webhooks locally with the Stripe CLI or a mock. Compare the Stripe, PayPal and Paddle sandboxes with agnt, a stateful stripe-mock alternative."
keywords: [test Stripe webhooks locally, Stripe CLI trigger, Stripe test clocks, stripe-mock alternative, mock Stripe API locally, PayPal webhook simulator, Paddle sandbox, payment sandbox testing]
slug: /compare/stripe-cli-sandboxes
---

# Test Stripe webhooks locally: Stripe CLI, sandboxes or agnt

**Short answer:** to test Stripe webhooks locally, use the Stripe CLI against
the sandbox, or mock the Stripe API locally with agnt, a stateful stripe-mock
alternative.

- **Use the provider's sandbox** to confirm your integration against the real
  service before launch. Nothing replaces it.
- **Use agnt while you build the failure handling.** agnt is an open-source
  local tool your AI coding assistant drives. It mocks the provider on your
  machine with no account and, with agnt Pro, makes it fail on request: a lost
  answer, a webhook that never arrives, an outage mid-checkout. Then it checks
  what your app did.
- **Cost:** a plain successful Stripe payment is free to mock; the failures and
  checks are agnt Pro, $19 per seat per month.

## How to test Stripe webhooks locally {#test-stripe-webhooks-locally}

Two ways, and many teams use both:

- **Against the Stripe sandbox:** run `stripe listen --forward-to
  localhost:3000/api/webhooks/stripe`, then trigger events with
  `stripe trigger` or by using your app. The events come from Stripe's
  sandbox.
- **Against a local mock, with no account:** agnt's Stripe mock sends signed
  events to the `webhook` URL in your `.agnt.kdl` as your app creates
  payments, with the secret in `STRIPE_WEBHOOK_SECRET`. With agnt Pro the same
  events can arrive twice, late, out of order or never.

### A stateful stripe-mock alternative {#stripe-mock}

[stripe-mock](https://github.com/stripe/stripe-mock) is Stripe's official mock
server. It is stateless: its README says it does not reproduce Stripe's
behaviour, and data you send is not kept. It suits SDK tests that only check a
request is well formed. If you want a stripe-mock alternative that keeps the
PaymentIntent you created, refuses non-test cards and sends webhooks, that is
agnt's Stripe mock. For general-purpose API mocks, see
[WireMock and Mockoon compared](/compare/wiremock-mockoon).

## Stripe CLI, PayPal and Paddle sandboxes vs agnt {#at-a-glance}

| | Stripe sandbox + CLI | PayPal sandbox | Paddle sandbox | agnt |
|---|---|---|---|---|
| Real provider behaviour | Yes | Yes | Yes | A mock of part of each API ([mock coverage](/features/mock-coverage)) |
| Account and network | Needed | Needed | Needed | Not needed; runs on `127.0.0.1` |
| Lost response | Not found in docs | Not found in docs | Not found in docs | `lost_response` fault *(Pro)* |
| Forced API errors | Test cards force declines and 3-D Secure | Negative testing: `PayPal-Mock-Response` header | Not found in docs | `http_error` fault *(Pro)* |
| Outage or slow responses | Not found in docs | Not found in docs | Not found in docs | Faults *(Pro)* |
| Webhook failure scenarios (duplicate, late, out of order, lost) | Resend by hand; no scenario found | No scenario found | No scenario found | Playbooks *(Pro)* |
| Checks app state | Not found in docs | Not found in docs | Not found in docs | Playbooks *(Pro)* |
| Subscription time travel | Test clocks | Not found in docs | Not found in docs; simulator runs subscription scenarios instead | Stripe's test clock API on the mock *(Pro)*, plus `advance_time` for Stripe and Paddle renewals and retries |
| Trigger events | `stripe trigger` | Webhook simulator | Webhook simulator | From mock state, or `mocks {action: "event"}` |
| Browser SDK | Real Stripe.js | Real PayPal SDK | Real Paddle.js | Stand-ins for Stripe.js and PayPal buttons; not Paddle.js |

*Checked against the providers' documentation in December 2026:
[Stripe webhooks](https://docs.stripe.com/webhooks),
[Stripe CLI trigger](https://docs.stripe.com/cli/trigger),
[Stripe billing tests and test clocks](https://docs.stripe.com/billing/testing/test-clocks),
[PayPal webhook simulator](https://developer.paypal.com/api/rest/webhooks/simulator/),
[PayPal negative testing](https://developer.paypal.com/api/rest/sandbox/negative-testing/request-headers),
[Paddle sandbox](https://developer.paddle.com/build/tools/sandbox),
[Paddle webhook simulator](https://developer.paddle.com/webhooks/simulator).
"Not found in docs" means we looked and did not find it, not that it cannot be
done.*

## When the payment sandbox is the better choice {#what-the-sandboxes-do-better}

- **They are the real thing.** Responses come from the provider's own
  service, so the fields, statuses and rules are the ones production uses. agnt's mocks cover part of each API; an operation they do
  not support answers `501` rather than pretending.
- **Stripe's test cards.** Stripe publishes test cards for declines and 3-D
  Secure ([billing tests](https://docs.stripe.com/billing/testing/test-clocks)
  shows both), and they work in the sandbox. agnt's mock accepts the same
  published cards, but the failing ones are agnt Pro.
- **Stripe test clocks.** Advance a subscription through trials, renewals and
  failed renewal payments without waiting. agnt's Stripe mock serves the same
  test clock API (`/v1/test_helpers/test_clocks`, Pro), so a test suite written
  against Stripe's clocks runs against the mock too. Advancing runs trial ends,
  renewals and Smart Retries in time order, with Stripe's documented limits.
  The mock spaces Smart Retries evenly, where Stripe picks the times with a
  model, so the exact retry times differ.
- **PayPal's negative testing.** A `PayPal-Mock-Response` header makes the
  sandbox return a named error, such as `INSTRUMENT_DECLINED`, against the real
  API.
- **Paddle's simulator scenarios.** Paddle's webhook simulator sends
  multi-event subscription scenarios on demand, including a renewal whose
  payment fails, as webhook payloads. It doesn't change the real entities.
- **Payment methods.** The sandboxes run the real local payment methods,
  wallets and regional flows. agnt's mocks cover some of their outcomes, not
  the flows themselves: a SEPA Direct Debit that settles or fails later
  (`processing-then-failed`, Stripe), an iDEAL payment that expires
  (`payment-expired`, Mollie, which also refuses iDEAL and Bancontact outside
  EUR), and a PayPal capture that stays pending and is then completed or
  declined (`capture-pending`). There's no bank redirect or wallet sheet; the
  customer's choice is made at the mock.

## Testing payment failures the sandboxes do not produce {#what-agnt-adds}

Stripe [documents](https://docs.stripe.com/webhooks) that events can arrive
more than once and out of order, and you can resend one by hand with
`stripe events resend`. Stripe also notes that synthetic `stripe trigger`
events "don't validate the complete subscription lifecycle". PayPal's simulated
events cannot be verified through PayPal's verify-webhook-signature endpoint or
resent. What we did not find in any sandbox's docs is a repeatable scenario
that delivers webhooks badly and then checks the app's state.

That is what agnt's playbooks do *(Pro)*:

| Playbook | What happens | What it checks |
|---|---|---|
| `webhook-duplicate` | Every webhook arrives twice | The second delivery changes nothing, and no message is sent twice |
| `webhook-out-of-order` | Webhooks arrive newest first | The order still ends up paid |
| `webhook-late` | The customer is back before the webhook | The order is not marked failed meanwhile, and the late webhook completes it |
| `webhook-never` | The webhook is lost | The app finds out about the payment without it |
| `charge-timeout-retry` | The charge goes through, the answer does not | One payment, with the same key on retry where documented. Paddle documents no key for transaction creation |
| `3ds-abandoned` | The customer leaves the bank's page | The customer can pay with another card |
| `refund-then-dispute` | Half is refunded, then the rest is disputed | The refund reaches the provider, and the order shows the dispute |
| `renewal-recovered` | A renewal is declined and paid days later | The app shows the failed renewal, then the subscription is active again |
| `outage-slow-recovery` | The provider is down, then slow, then well | The app does not claim the checkout worked, and sells again once the provider is up |

More playbooks go further into the cases that trip integrations:

- `webhook-forged` (Stripe, Paddle): a bad signature, a stale event and a
  changed body before the real one. The app must refuse them all. On Paddle
  the stale event is 30 seconds old, past the five-second tolerance Paddle's
  SDKs apply, and one forgery is caught only by checking the raw body.
- `unknown-event` (Stripe, Paddle): a signed event type the app has no handler for.
- `return-unpaid` (PayPal, Paddle, Mollie): the customer opens the app's return
  page without paying. The order must stay unpaid.
- `capture-pending` (PayPal): see the example below.
- `processing-then-failed`: a SEPA debit that is processing, then settles or
  fails. Processing is not paid.
- `refund-fails-later` and `refund-too-much`: a returned Stripe refund or
  rejected Paddle adjustment, and an over-refund that either provider refuses.
- Paddle's `renewal-retry-recovers` checks payment recovery and a single period
  grant. `upgrade-prorated` checks a mid-period upgrade against the billed
  amount. `tax-total` checks both ways of applying agnt's test tax rate.
- `renewal-lost`: every renewal retry fails and the subscription is canceled.
- `zero-decimal`: 500 JPY is charged as 500, not 50000.
- `discount-total`: with promotion codes, the order records Stripe's total.
- `card-declined`: the order stays payable after a decline.

Each run reports every check as passed, failed or not checked, with what agnt
saw and why it matters. The same `seed` replays the same choices and faults. Most
payment playbooks run against the Stripe mock; the webhook and outage ones also
run against PayPal, Paddle and Mollie. [Mock services](/features/mocks#playbooks)
lists which runs where.

### Example: Paddle cancels after failed retries {#paddle-dunning}

Paddle’s [dunning guide](https://developer.paddle.com/build/retain/configure-payment-recovery-dunning) says
“Retries and emails run on sandbox and live accounts”. Retries run
[“over a 30-day window”](https://developer.paddle.com/concepts/retain/payment-recovery-dunning).
By default Paddle cancels at the end of the window, which [“also ends one day before the subscription's next billing date”](https://developer.paddle.com/build/retain/configure-payment-recovery-dunning).
Paddle's [provisioning guide](https://developer.paddle.com/build/subscriptions/provision-access-webhooks)
says “Keep access” while a subscription is `past_due`.

The sandbox can run dunning in real time. Its
[webhook simulator](https://developer.paddle.com/webhooks/simulator) can send
a sequence on demand “without triggering real transactions”. Paddle adds,
“Providing entities only populates payload data”. That leaves no documented
way to force the whole sequence on demand with matching subscription and
transaction state for an app that reads the API.

With `subscribe` and `account` configured in `.agnt/mocks/app.json`, run

```text
mocks {action: "run", id: "dunning-canceled", service: "paddle"}
mocks {action: "report"}
```

agnt advances the shared clock through the declined renewal and all retries.
It verifies that the mock canceled the subscription. The app passes if the
account starts active, stays `past_due` during retries, gains no paid period
and ends `canceled`. Canceling on the first failure fails “The subscription
stays past due during dunning”. Keeping access after cancellation fails
“The app revokes access when dunning cancels the subscription”.

### Example: a PayPal capture that comes back pending {#paypal-capture-pending}

PayPal documents that a capture can come back `PENDING` rather than
`COMPLETED`: `PENDING` is a value of the capture status, with a reason such as
`PENDING_REVIEW` (`capture_status` and `capture_status_details` in PayPal's
published [Orders v2 specification](https://github.com/paypal/paypal-rest-api-specifications/blob/main/openapi/checkout_orders_v2.json)),
and PayPal sends
[`PAYMENT.CAPTURE.PENDING`](https://developer.paypal.com/api/rest/webhooks/event-names/)
for it, then `PAYMENT.CAPTURE.COMPLETED` or `PAYMENT.CAPTURE.DECLINED` later.
The order itself already reads `COMPLETED`. An app that fulfils on a
successful capture call ships goods for money that hasn't moved and may never
arrive.

The sandbox can't be made to do this on request. PayPal's
[negative testing](https://developer.paypal.com/api/rest/sandbox/negative-testing/request-headers)
returns named errors, not a pending capture, and the
[webhook simulator](https://developer.paypal.com/api/rest/webhooks/simulator/)
posts sample events whose "details do not correspond to any real event or
transaction", so none of them is about your order.

With your app's checkout, return page and order status in
`.agnt/mocks/app.json`, your AI runs:

```text
mocks {action: "run", id: "capture-pending", service: "paypal"}
mocks {action: "report"}
```

The playbook buys twice through your app. Each capture comes back `PENDING`;
the first then completes and the second is declined. It reads your order after
each step:

- **Pass:** the order is not `paid` and nothing ships while the capture is
  pending; it is paid and shipped once when the capture completes; and it stays
  unpaid with nothing shipped when the capture is declined.
- **Fail:** for example "The order is not paid while the capture is pending":
  "A PENDING capture has not moved the money; it may still be declined. Fulfil
  on PAYMENT.CAPTURE.COMPLETED, or when the capture reads COMPLETED."

## Using the Stripe CLI and agnt together {#using-both}

1. **While building:** point your app at agnt's mocks and have your AI run the
   playbooks until they pass.
2. **Before launch:** run the same flows in the provider's sandbox, with the
   CLI or simulator for webhooks and test clocks for subscriptions.
3. **To get real sandbox webhooks to your machine:** `stripe listen
   --forward-to` does this for Stripe. [agnt's tunnel](/features/reverse-proxy)
   can expose your dev proxy for providers without a CLI.

## Mock the Stripe API locally with agnt {#try-it}

[Install agnt](/getting-started) and connect your AI assistant, then add this
to `.agnt.kdl`:

```kdl
mocks {
    app "http://localhost:3000"
    services {
        stripe {
            webhook "http://localhost:3000/api/webhooks/stripe"
        }
    }
}
```

Approve it with `agnt allow`, restart your app's script, and point your Stripe
SDK at `AGNT_MOCK_STRIPE_URL` with any key starting `sk_test_`; a live key is
refused, and only Stripe's published test cards work. **Free first run:** pay
with `4242 4242 4242 4242`, then ask your AI to read the call and the webhook
your app received with `mocks {action: "log"}`. With Pro, tell agnt how to start a checkout and read an order in
`.agnt/mocks/app.json` ([app.json format](/features/mocks#playbooks)):

```json
{
  "checkout": { "method": "POST", "path": "/api/checkout", "body": { "sku": "mug" } },
  "order_id": "order.id",
  "order": {
    "path": "/api/orders/{order}",
    "field": "status",
    "values": { "paid": ["paid"], "unpaid": ["pending"] }
  }
}
```

Then ask your AI to run a playbook:

```text
mocks {action: "run", id: "charge-timeout-retry"}
mocks {action: "report"}
```

Each check in the report has a name, a result, what agnt saw and why it
matters. For an app that sends a fresh idempotency key on its retry, one check
reads like this (`saw` holds the two keys your app sent, partly hidden in the
log; shown here as placeholders):

```json
{
  "name": "The retry carries the same idempotency key",
  "result": "failed",
  "saw": "first \"<key 1>\", then \"<key 2>\"",
  "why": "Without the same key the provider cannot tell a retry from a new payment, and does the work twice."
}
```

The basic Stripe mock is free; declines, 3-D Secure, subscriptions, the other
gateways, faults and playbooks are agnt Pro at $19 per seat per month.

Other comparisons: [WireMock and Mockoon](/compare/wiremock-mockoon), [email testing tools](/compare/email-testing), [webhook tools](/compare/webhook-tools); or back to the [overview](/compare).
