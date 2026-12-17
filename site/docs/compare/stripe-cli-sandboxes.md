---
title: "agnt vs Stripe CLI and payment sandboxes"
sidebar_label: "vs Stripe CLI and sandboxes"
description: "Stripe's sandbox and CLI test the real service. agnt mocks Stripe, PayPal, Paddle and more locally, with failures on demand. How to use both before launch."
keywords: [test Stripe webhooks locally, Stripe CLI trigger, Stripe test clocks, stripe-mock alternative, PayPal webhook simulator, Paddle sandbox, payment sandbox testing]
slug: /compare/stripe-cli-sandboxes
---

# agnt vs Stripe CLI and payment sandboxes

**Short answer:** you need the provider's sandbox. It is the real service in
test mode, and it is the check you run before launch. agnt does a different
job: it runs on your machine, needs no account, and makes the provider fail in
ways a sandbox will not on request (a lost answer, a webhook that never
arrives, an outage mid-checkout), then checks what your app did about it. Use
agnt while you build the handling; use the sandbox to confirm it against the
real thing.

## At a glance

| | Stripe sandbox + CLI | PayPal sandbox | Paddle sandbox | agnt |
|---|---|---|---|---|
| Real provider behaviour | Yes | Yes | Yes | A mock of part of each API ([coverage](/features/mock-coverage)) |
| Needs an account and network | Yes | Yes | Yes | No; runs on `127.0.0.1` |
| Trigger webhooks | `stripe trigger` sends synthetic events | Webhook simulator sends mock events | Webhook simulator, with subscription scenarios | Events from the mock's own state; `mocks {action: "event"}` |
| Time travel for subscriptions | Test clocks | No | Simulated scenarios | No |
| Webhook duplicates, delays, wrong order, never arriving | Can happen; not on demand | Not on demand | Not on demand | Playbooks, on demand *(Pro)* |
| Lost answer (work done, reply lost) | No | No | No | `lost_response` fault *(Pro)* |
| Provider outage, 429, slow responses | No | No | No | Faults *(Pro)* |
| Checks your app's resulting state | No | No | No | Playbooks *(Pro)* |
| Browser SDK | Real Stripe.js | Real PayPal SDK | Real Paddle.js | Stand-ins for Stripe.js and PayPal buttons; not Paddle.js |

*Checked against the providers' documentation in December 2026:
[Stripe webhooks](https://docs.stripe.com/webhooks),
[Stripe billing tests and test clocks](https://docs.stripe.com/billing/testing/test-clocks),
[PayPal webhook simulator](https://developer.paypal.com/api/rest/webhooks/simulator/),
[Paddle sandbox](https://developer.paddle.com/build/tools/sandbox),
[Paddle webhook simulator](https://developer.paddle.com/webhooks/test-webhooks).*

## What the sandboxes do better

- **They are the real thing.** Every field, every status and every rule is the
  provider's own. agnt's mocks cover part of each API; an operation they do
  not support answers `501` rather than pretending.
- **Stripe test clocks.** Advance a subscription through trials, renewals and
  failed renewal payments without waiting. agnt has no equivalent.
- **Paddle's simulator scenarios.** Paddle's webhook simulator can send
  multi-event subscription scenarios, including payment failure and dunning
  exhaustion.
- **Full coverage of payment methods.** Local payment methods, wallets and
  regional flows are in the sandboxes; agnt's mocks are mostly
  cards.

## What agnt adds

The sandboxes deliver webhooks the way production does, which means a
duplicate or an out-of-order event can happen but you cannot ask for one.
Stripe's own docs warn that events can arrive more than once and out of
order, and that synthetic `stripe trigger` events "don't validate the complete
subscription lifecycle". PayPal's simulated events cannot be verified through
PayPal's verify-webhook-signature endpoint or resent.

agnt makes those cases happen when you ask:

| Playbook *(Pro)* | What happens | What it checks |
|---|---|---|
| `webhook-duplicate` | Every webhook arrives twice | The second delivery changes nothing, and no message is sent twice |
| `webhook-out-of-order` | Webhooks arrive newest first | The order still ends up paid |
| `webhook-late` | The customer is back before the webhook | The order is not marked failed meanwhile, and the late webhook completes it |
| `webhook-never` | The webhook is lost | The app finds out about the payment without it |
| `charge-timeout-retry` | The charge goes through, the answer does not | The retry reuses the idempotency key, and the customer is charged once |
| `3ds-abandoned` | The customer leaves the bank's page | The customer can pay with another card |
| `refund-then-dispute` | Half is refunded, then the rest is disputed | The refund reaches the provider, and the order shows the dispute |
| `renewal-recovered` | A renewal is declined and paid days later | The app shows the failed renewal, then the subscription is active again |
| `outage-slow-recovery` | The provider is down, then slow, then well | The app does not claim the checkout worked, and sells again once the provider is up |

Each run reports every check as passed, failed or not checked, with what agnt
saw and why it matters. The same `seed` replays the same ids and faults. The
payment playbooks run against the Stripe mock; the webhook, timeout and
outage ones also run against PayPal. The [mocks page](/features/mocks#playbooks)
lists them all.

## Using both

1. **While building:** point your app at agnt's mocks (`AGNT_MOCK_STRIPE_URL`
   and so on) and have your AI run the playbooks until they pass.
2. **Before launch:** run the same flows in the provider's sandbox, with the
   CLI or simulator for webhooks and test clocks for subscriptions.
3. **For production webhooks to a local server:** `stripe listen
   --forward-to` does this for Stripe. agnt's [tunnel](/features/reverse-proxy)
   can expose your dev proxy for providers without a CLI.

## Setting up

The Stripe mock takes any key starting `sk_test_` and only Stripe's published
test cards; a live key is refused. The basic Stripe mock (a plain successful
payment) is free; declines, 3-D Secure, subscriptions, the other gateways,
faults and playbooks are agnt Pro at $19 per seat per month. See
[Mock services](/features/mocks) for the `.agnt.kdl` block and how to point
each SDK at the mock. Back to the [comparison overview](/compare).
