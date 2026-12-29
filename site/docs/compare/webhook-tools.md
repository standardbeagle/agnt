---
title: "Test webhooks locally: webhook.site, ngrok, Hookdeck"
sidebar_label: "vs webhook tools"
description: "Test webhooks locally: webhook.site, ngrok and Hookdeck show real webhooks; agnt's mocks send them twice, late, out of order or never and check your app."
keywords: [test webhooks locally, webhook.site alternative, ngrok webhook testing, Hookdeck alternative, duplicate webhook testing, out of order webhooks, webhook retries]
slug: /compare/webhook-tools
---

# Test webhooks locally: agnt vs webhook.site, ngrok and Hookdeck

**Short answer:** there are two ways to test webhooks locally, and they answer
different questions.

- **"What did the provider send me?"** Use webhook.site or Svix Play to see a
  real webhook at a temporary URL, or Hookdeck or ngrok to forward real
  webhooks to your machine and replay them.
- **"Does my app survive what the provider can send?"** Use agnt, an
  open-source local tool your AI coding assistant drives. As a webhook.site or
  Hookdeck alternative for this question, its mock providers send a webhook
  twice, late, out of order or not at all, and check what your app did. Those
  playbooks are agnt Pro.

## Webhook testing tools at a glance {#at-a-glance}

| | Hookdeck | ngrok | webhook.site | Svix Play | agnt |
|---|---|---|---|---|---|
| Receives real provider webhooks | Yes, forwarded to localhost (`hookdeck listen`) | Yes, through a public URL | Yes, at a unique URL | Yes, at a unique URL | Only through [agnt's tunnel](/features/reverse-proxy) to your dev proxy |
| Inspect requests | Yes | Yes, at `localhost:4040` | Yes | Yes | Yes, for webhooks its mocks send, with your app's answer |
| Replay a captured real request | Yes | Yes, including edited requests | Not found in docs | Not found in docs | No; it sends a mock event again with `mocks {action: "event"}` |
| Production delivery (queues, retries, rate control) | Yes, as a gateway | Not found in docs | Not found in docs | Not found in docs | No; development only |
| Duplicate, late, out-of-order or lost webhook as a scenario | Replay by hand | Replay by hand | Not found in docs | Not found in docs | Playbooks *(Pro)* |
| Checks your app's resulting state | Not found in docs | Not found in docs | Not found in docs | Not found in docs | Playbooks *(Pro)* |
| Needs an account | Optional (guest account) | Yes, for an authtoken | No | No | No |

*Checked against each vendor's documentation in December 2026:
[Hookdeck CLI](https://hookdeck.com/docs/cli),
[Hookdeck retries](https://hookdeck.com/docs/retries),
[ngrok inspection](https://ngrok.com/docs/agent/web-inspection-interface/),
[webhook.site](https://docs.webhook.site/),
[Svix Play](https://www.svix.com/play/). "Not found in docs" means we looked
and did not find it, not that it cannot be done.*

## When Hookdeck, ngrok or webhook.site is the better choice {#what-webhook-tools-do-better}

- **Real events.** They show exactly what the provider sent, including fields
  and event types agnt's mocks do not produce.
- **Production.** Hookdeck is built to receive webhooks in production, with
  queueing, rate control, retries and replay. agnt leaves this out on purpose:
  it is a development tool, not a production gateway.
- **Sharing a URL.** webhook.site and Svix Play give you a URL in one click,
  with no install.
- **ngrok's replay of modified requests** lets you edit a captured webhook and
  send it again, which is quick for poking at one handler.

Hookdeck also offers an [MCP server](https://hookdeck.com/docs/mcp),
so a coding assistant can query it.

## Testing duplicate, late and out-of-order webhooks {#what-agnt-adds}

Providers say their webhooks may arrive more than once and in any order;
Stripe's [webhook docs](https://docs.stripe.com/webhooks) say both. A webhook
tool will show you that when it happens. agnt makes it happen on request:

- `webhook-duplicate`, `webhook-out-of-order`, `webhook-late` and
  `webhook-never` send every webhook twice, newest first, after the customer is
  back, or not at all, and check the order's state each time; the
  [Stripe comparison](/compare/stripe-cli-sandboxes#what-agnt-adds) lists what
  each one checks.
- `webhook-forged` sends a bad signature, a 10-minute-old event and a changed
  body before the real one, and checks the app refuses all three (Stripe).
- `unknown-event` sends a signed event type the app has no handler for, and
  checks the app accepts it rather than failing.

The first four also run against the PayPal mock; all are agnt Pro. Outside a
playbook, every webhook a mock sends is in its log with your app's status code
and answer, and a webhook your app refuses is tried again, so you can see a
handler that fails before its retry.

## Using a webhook tool and agnt together {#using-them-together}

Both inspect webhooks, but different ones: a webhook tool shows and replays what a real provider sent, while
agnt's playbooks produce bad delivery on purpose and check your handler's
result. During development, use agnt for the failure cases and a webhook tool
when you want to see a real provider event. In production, a gateway such as
Hookdeck delivers; agnt has no part there.

## Test webhooks locally with agnt {#try-it}

[Install agnt](/getting-started) and connect your AI assistant, then:

1. Point a mock's webhook at your handler in `.agnt.kdl`:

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

2. Approve it with `agnt allow`, restart your app's script, and point your
   Stripe SDK at `AGNT_MOCK_STRIPE_URL` ([point each SDK at the mock](/features/mocks)).
3. **Free:** pay with `4242 4242 4242 4242` and ask your AI for
   `mocks {action: "log"}` to see the webhook and your handler's answer.
4. **Pro ($19 per seat per month):** describe how to start a checkout and read
   an order in `.agnt/mocks/app.json` ([app.json format](/features/mocks#playbooks)),
   then ask your AI to run a playbook:

   ```text
   mocks {action: "run", id: "webhook-duplicate"}
   mocks {action: "report"}
   ```

Other comparisons: [WireMock and Mockoon](/compare/wiremock-mockoon), [Stripe CLI and sandboxes](/compare/stripe-cli-sandboxes), [email testing tools](/compare/email-testing); or back to the [overview](/compare).
