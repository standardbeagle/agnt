---
title: "agnt vs Hookdeck, ngrok and webhook.site for webhook testing"
sidebar_label: "vs webhook tools"
description: "Hookdeck, ngrok and webhook.site carry and inspect real webhooks. agnt's mocks send provider webhooks late, twice, out of order or never, and check your app."
keywords: [test webhooks locally, webhook.site alternative, ngrok webhook testing, Hookdeck alternative, duplicate webhook testing, out of order webhooks, webhook retries]
slug: /compare/webhook-tools
---

# agnt vs Hookdeck, ngrok and webhook.site for webhook testing

**Short answer:** use webhook.site or Svix Play to see a real webhook at a
temporary URL. Use Hookdeck or ngrok to forward real webhooks to your machine
and replay them. Choose agnt, an open-source local tool your AI coding
assistant drives, when you want a mock provider to send a webhook twice, late,
out of order or not at all, and check what your app did; those playbooks are
agnt Pro. If your question is "what did Stripe send me?", use a webhook tool.
If it is "does my app survive what Stripe can send me?", that is what agnt's
playbooks test.

## At a glance

| | Hookdeck | ngrok | webhook.site | Svix Play | agnt |
|---|---|---|---|---|---|
| Receives real provider webhooks | Yes, forwarded to localhost (`hookdeck listen`) | Yes, through a public URL | Yes, at a unique URL | Yes, at a unique URL | Only through a [tunnel](/features/reverse-proxy) to your dev proxy |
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

## What webhook tools do better

- **Real events.** They show exactly what the provider sent, including fields
  and event types agnt's mocks do not produce.
- **Production.** Hookdeck is built to receive webhooks in production, with
  queueing, rate control, retries and replay. agnt is a development tool only.
- **Sharing a URL.** webhook.site and Svix Play give you a URL in one click,
  with no install.
- **ngrok's replay of modified requests** lets you edit a captured webhook and
  send it again, which is quick for poking at one handler.

Hookdeck also offers an [MCP server](https://hookdeck.com/docs/mcp),
so a coding assistant can query it.

## What agnt adds

Providers say their webhooks may arrive more than once and in any order;
Stripe's [webhook docs](https://docs.stripe.com/webhooks) say both. A webhook
tool will show you that when it happens. agnt makes it happen on request:

- `webhook-duplicate` sends every webhook twice and checks that the second
  changes nothing and no message goes out twice.
- `webhook-out-of-order` sends them newest first and checks the order still
  ends up paid.
- `webhook-late` brings the customer back before the webhook and checks the
  order is not marked failed in the meantime.
- `webhook-never` loses it and checks the app finds out about the payment
  another way.

- `webhook-forged` sends a bad signature, a 10-minute-old event and a changed
  body before the real one, and checks the app refuses all three (Stripe).
- `unknown-event` sends a signed event type the app has no handler for, and
  checks the app accepts it rather than failing.

The first four run against the Stripe and PayPal mocks; all are agnt Pro. Outside a
playbook, every webhook a mock sends is in its log with your app's status code
and answer, and a webhook your app refuses is tried again, so you can see a
handler that fails before its retry.

## Using them together

Both inspect webhooks, but different ones: a webhook tool shows and replays what a real provider sent, while
agnt's playbooks produce bad delivery on purpose and check your handler's
result. During development, use agnt for the failure cases and a webhook tool
when you want to see a real provider event. In production, a gateway such as
Hookdeck delivers; agnt has no part there.

## Try it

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
   Stripe SDK at `AGNT_MOCK_STRIPE_URL` ([how, per library](/features/mocks)).
3. **Free:** pay with `4242 4242 4242 4242` and ask your AI for
   `mocks {action: "log"}` to see the webhook and your handler's answer.
4. **Pro ($19 per seat per month):** describe how to start a checkout and read
   an order in `.agnt/mocks/app.json` ([format](/features/mocks#playbooks)),
   then ask your AI to run a playbook:

   ```text
   mocks {action: "run", id: "webhook-duplicate"}
   mocks {action: "report"}
   ```

Other comparisons: [WireMock and Mockoon](/compare/wiremock-mockoon), [Stripe CLI and sandboxes](/compare/stripe-cli-sandboxes), [email testing tools](/compare/email-testing); or back to the [overview](/compare).
