---
title: "Payment and email testing tools compared"
sidebar_label: "Overview"
description: "Compare tools for testing payment and email edge cases in development: API mocks, gateway sandboxes, email catchers and webhook tools, and where agnt fits."
keywords: [mock payment gateway, test payment webhooks locally, email testing tools, API mocking tools, Stripe webhook testing, payment edge cases]
slug: /compare
---

# Payment and email testing tools compared

The bugs that hurt in production rarely come from a payment that worked. They
come from the webhook that arrived twice, the charge that went through while
the answer was lost, the address that bounced, or the email provider that said
429 halfway through a batch. This page sorts the tools that help you test those
cases during development, and says what each is best at.

agnt is one of them: a local tool, driven by your AI coding assistant, that runs
stateful stand-ins for payment, email and SMS providers on your machine and can
make them fail on demand. Where another tool is the better choice, the pages
below say so.

## Which tool does what

| You want to | Good fits | Compare page |
|---|---|---|
| Mock any HTTP API, with stubs you write or templates you import | WireMock, Mockoon, Prism | [agnt vs WireMock and Mockoon](/compare/wiremock-mockoon) |
| Test against the real payment provider before launch | Stripe sandbox and CLI, PayPal sandbox, Paddle sandbox, Adyen test | [agnt vs Stripe CLI and sandboxes](/compare/stripe-cli-sandboxes) |
| See the email your app sends, or test real delivery | Mailpit, Mailtrap, Mailosaur, MailSlurp | [agnt vs Mailpit, Mailosaur and MailSlurp](/compare/email-testing) |
| Receive, inspect and replay webhooks from a provider | Hookdeck, ngrok, webhook.site, Svix Play | [agnt vs webhook tools](/compare/webhook-tools) |
| Make a provider fail the way it fails in production, and check what your app did | agnt; partly WireMock Cloud's chaos mode and Mailpit's SMTP chaos | All four |

## Four kinds of tool

**General API mocks** (WireMock, Mockoon, Prism, stripe-mock) answer HTTP
requests from stubs, OpenAPI documents or templates. They work for any API.
How closely a mock behaves like Stripe depends on the stubs: stripe-mock, for
example, is stateless by design and its own README says it does not reproduce
Stripe's behaviour.

**Provider sandboxes** (Stripe, PayPal, Paddle, Adyen) are the real service in
test mode. Nothing else matches their behaviour, and they are the last check
before launch. They need an account and a network connection, and their
failure cases are the ones the provider chose to expose.

**Email catchers and inbox services** (Mailpit, Mailtrap, Mailosaur, MailSlurp)
catch or receive what your app sends. Catchers like Mailpit sit on SMTP;
inbox services give you real addresses and phone numbers.

**Webhook tools** (Hookdeck, ngrok, webhook.site, Svix Play) carry, inspect
and replay webhooks that a real provider sends.

## Where agnt fits

agnt starts mocks for Stripe, PayPal, Paddle, Square, Adyen, Mollie,
Braintree, Postmark, SendGrid, Resend, Mailgun, Amazon SES and Twilio SMS on
`127.0.0.1`, from a `mocks` block in your project's `.agnt.kdl`. Each one keeps
state and honours idempotency keys where the provider has them, and most send
the provider's webhooks to your app, signed where the provider signs them. Every operation it does not support answers `501` with a message
starting "agnt mock", and the [coverage page](/features/mock-coverage) lists
every supported and unsupported operation, generated from the code.

What sets it apart:

- **Failures on demand.** A fault makes one mock answer with an error status,
  slow down, drop the connection, or do the work and lose the answer. *(Pro)*
- **Playbooks that check your app.** A playbook drives your running app
  through one failure, such as a webhook that never arrives, and reports
  whether the order ended in the right state. *(Pro)*
- **Your AI does the work.** The `mocks` tool gives your coding assistant the
  call log, the webhooks and your app's answers, so it can find and fix the
  handling.

What it is not: a replacement for the provider's own sandbox. Its mocks cover
part of each API, so test in the provider's sandbox before you launch.

## A worked example: the answer that never came

Your app sends a receipt through Postmark. Postmark sends it, but the
connection drops before your app hears back. Postmark has no idempotency key,
so an app that simply retries sends the receipt twice. A correct app looks
first:

```text
mocks {action: "fault", service: "postmark", fault: {type: "lost_response", path: "^/email", max_hits: 1}}
```

Trigger the send. Your app gets a dropped connection, while the mock has
captured the message. If the app tagged the send with `Metadata` such as
`{"order": "o-17"}`, it can ask before retrying whether the message already
went:

```text
GET /messages/outbound?count=1&offset=0&metadata_order=o-17
```

The mock answers with the message it captured, as Postmark would. Your AI reads
the call log with `mocks {action: "log"}` and can see whether the app checked
before it retried. A general mock would need you to script both the dropped
connection and the stored message; a sandbox cannot drop the connection for
you.

## Pricing

agnt is open source. The free tier covers the basic Stripe mock, the email and
SMS mocks, the browser stand-ins for Stripe.js and PayPal, mocks you write
yourself, the mail catcher and the call log. Faults, playbooks, the other
payment gateways and Stripe beyond a plain payment are agnt Pro, at $19 per
seat per month. The full split is on the [mocks page](/features/mocks#free-and-pro).

## Also out there

Several AI skill registries now publish instructions for writing payment tests
(for example the [tessl registry](https://tessl.io/registry/testland/payment-webhook-replay)).
These teach a coding assistant what to test; they do not run mocks or faults.
They can pair with any of the tools above.

*Competitor details on these pages were checked against each vendor's public
documentation in December 2026. Products change; follow the links for the
current state.*
