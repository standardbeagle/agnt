---
title: "Mock payment gateway and email testing tools"
sidebar_label: "Overview"
description: "Payment webhook testing and email testing tools compared: API mocks, a local mock payment gateway, provider sandboxes, email catchers and webhook tools."
keywords: [mock payment gateway, test payment webhooks locally, payment webhook testing, email testing tools, API mocking tools, payment edge cases]
slug: /compare
---

# Mock payment gateway and email testing tools compared

**Short answer:** for payment webhook testing against the real service, use the
provider's sandbox and CLI. To see email your app sends over SMTP, use a
catcher such as Mailpit. To mock any HTTP API, use WireMock or Mockoon. To run
a mock payment gateway and email API locally that fails on demand and checks
what your app did, use agnt. The tables below say when each is the better
choice.

The bugs that hurt in production rarely come from a payment that worked. They
come from the webhook that arrived twice, the charge that went through while
the answer was lost, the address that bounced, or the email provider that said
429 halfway through a batch. This page compares the tools for payment webhook
testing and email testing in development: API mocking tools, a mock payment
gateway you run locally, provider sandboxes, email catchers and webhook tools.
It says what each is best at.

## Payment webhook testing and email testing tools by task {#which-tool-does-what}

| You want to | Good fits | Compare page |
|---|---|---|
| Mock any HTTP API, with stubs you write or templates you import | WireMock, Mockoon, Prism; agnt for the 13 payment, email and SMS providers it ships (basic Stripe, email and SMS free; other gateways Pro) | [agnt vs WireMock and Mockoon](/compare/wiremock-mockoon) |
| Test against the real payment provider before launch | Stripe sandbox and CLI, PayPal sandbox, Paddle sandbox | [agnt vs Stripe CLI and sandboxes](/compare/stripe-cli-sandboxes) |
| See the email your app sends, or test real delivery | Mailpit, Mailtrap, Mailosaur, MailSlurp | [agnt vs email testing tools](/compare/email-testing) |
| Receive, inspect and replay webhooks from a provider | Hookdeck, ngrok, webhook.site, Svix Play | [agnt vs webhook tools](/compare/webhook-tools) |
| Check a timed-out charge, a lost webhook, a lost email answer or a scanned sign-in link | agnt Pro (WireMock Cloud and Mailpit inject some failures) | [Payment playbooks](/compare/stripe-cli-sandboxes#what-agnt-adds), [link playbooks](/compare/email-testing#what-agnt-adds), [worked example](#worked-example) |

agnt is one of these tools: an open-source local tool that your AI coding assistant
(Claude Code, Codex, Cursor and other MCP clients) drives. It runs stateful
stand-ins for payment, email and SMS providers on your machine, and with agnt
Pro it can make them fail on demand. Its mocks cover part of each provider's
API, so you still test in the provider's sandbox before launch. Where another
tool is the better choice, the pages below say so.

## API mocks, sandboxes, email catchers and webhook tools {#four-kinds-of-tool}

**General API mocks** (WireMock, Mockoon, Prism, stripe-mock) answer HTTP
requests from stubs, OpenAPI documents or templates. They work for any API.
How closely a mock behaves like Stripe depends on the stubs: stripe-mock, for
example, is stateless by design, and its
[README](https://github.com/stripe/stripe-mock) says it does not reproduce
Stripe's behaviour.

**Provider sandboxes** (Stripe, PayPal, Paddle, Adyen) are the real service in
test mode. Nothing else matches their behaviour, and they are the last check
before launch. They need an account and a network connection, and their
failure cases are the ones the provider chose to expose.

**Email catchers and inbox services** catch or receive what your app sends.
Catchers like Mailpit sit on SMTP; inbox services like Mailosaur and MailSlurp
give you real addresses and phone numbers.

**Webhook tools** carry and inspect webhooks a real provider sends. Hookdeck
and ngrok forward them to your machine and replay them; webhook.site and Svix
Play give you a URL that shows what arrived.

## Where agnt fits: a local mock payment gateway and email API {#where-agnt-fits}

agnt starts mocks for Stripe, PayPal, Paddle, Square, Adyen, Mollie,
Braintree, Postmark, SendGrid, Resend, Mailgun, Amazon SES and Twilio SMS on
`127.0.0.1`, from a `mocks` block in your project's `.agnt.kdl`. Each one keeps
state and honours idempotency keys where the provider has them. All but
Braintree and Amazon SES send the provider's webhooks to your app, signed where
the provider signs them. Every operation a mock does not support answers `501`
with a message starting "agnt mock", and the
[mock coverage page](/features/mock-coverage), generated from the code, lists every
supported and unsupported operation.

What sets it apart:

- **Failures on demand** *(Pro)*. A fault makes one mock answer with an error
  status, slow down, drop the connection, or do the work and lose the answer.
- **Playbooks that check your app** *(Pro)*. A playbook drives your running app
  through one failure, such as a webhook that never arrives, a forged webhook,
  a price in yen or a sign-in link a mail scanner opened first, and reports
  whether your app ended in the right state.
- **Your AI reads the evidence.** The `mocks` tool gives your coding assistant
  every call, every webhook and your app's answers, so it can find and fix the
  handling.

What it is not: a replacement for the provider's own sandbox. Its mocks cover
part of each API, so test in the provider's sandbox before you launch.

## A worked example: Stripe's events arrive out of order {#worked-example}

Stripe's webhook docs say it plainly: "Stripe doesn't guarantee the delivery
of events in the order that they're generated"
([event ordering](https://docs.stripe.com/webhooks#event-ordering)). In test
mode, though, the events for one payment almost always arrive in the order they
happened, and there is no setting that makes them arrive any other way. So an app
that stores each event's status as it arrives passes every sandbox test. In
production it can mark a paid order as unpaid when an older event lands after a
newer one.

agnt Pro can make that happen on demand. With your app's checkout and order
status described in `.agnt/mocks/app.json`, your AI runs the playbook:

```text
mocks {action: "run", id: "webhook-out-of-order"}
mocks {action: "report"}
```

The playbook drives a real checkout through your app against the Stripe mock,
holds back that payment's webhooks, and delivers them newest first. Then it asks
your app for the order's status:

- **Pass:** the order ends up `paid`.
- **Fail:** "An older event overwrote a newer one." The report says to read the
  payment's current state from Stripe instead of trusting the order the events
  arrived in.

Neighbouring playbooks cover the other ways Stripe's delivery can break an app:
the same event twice (`webhook-duplicate`), the customer back before the
webhook (`webhook-late`), and a webhook that never arrives (`webhook-never`).
None of these can be triggered on request in the sandbox. A general-purpose mock could
replay events in any order, but you would script the events, the order and the
check yourself.

## Pricing

agnt is open source, and the free tier covers the basic Stripe mock (a plain
successful payment), the email and SMS mocks, the browser stand-ins for
Stripe.js and PayPal, mocks you write yourself, the mail catcher and the call
log. agnt Pro, at $19 per seat per month, adds faults, playbooks, the other
payment gateways, Stripe declines, 3-D Secure, subscriptions and the rest of
its depth, and the bounce test addresses. The full split is on the
[mocks page](/features/mocks#free-and-pro).

## Try agnt {#try-it}

1. [Install agnt](/getting-started) and connect your AI assistant
   ([Claude Code](/guides/ai-tools/claude-code), [Codex](/guides/ai-tools/codex),
   [Cursor](/guides/ai-tools/cursor) and others).
2. Add a `mocks` block to `.agnt.kdl` and approve it with `agnt allow`.
3. Point your SDK at the address agnt gives your app (`AGNT_MOCK_STRIPE_URL`
   and so on), as [Mock services](/features/mocks) shows for each library.

Then read the comparison that matches your question:
[WireMock and Mockoon](/compare/wiremock-mockoon),
[Stripe CLI and sandboxes](/compare/stripe-cli-sandboxes),
[email testing tools](/compare/email-testing) or
[webhook tools](/compare/webhook-tools).

Looking for how an AI coding assistant reaches the browser instead? See
[agnt vs Playwright MCP, Chrome DevTools MCP and computer use](/compare/browser-access).

## Also out there

Some AI skill registries publish instructions for writing payment tests, for
example the [tessl registry](https://tessl.io/registry/testland/payment-webhook-replay).
These teach a coding assistant what to test; they do not run mocks or faults,
and they pair with any of the tools above.

*Competitor details on these pages were checked against each vendor's public
documentation in December 2026. Products change; follow the links for the
current state.*
