---
paths:
  - "internal/mocks/**"
  - "docs/mocks/**"
  - "site/docs/features/mock*.md"
---

# Mock services: what they are for

This is an operator directive (2026-12-16) and applies to **every** mock: Stripe, PayPal, Square, Adyen, Braintree, Mollie, Paddle, Postmark, SendGrid, Resend, Mailgun, SES, Twilio, GraphQL, and a project's own.

A mock exists to **force the app to exercise the edge cases its client must handle in real-world use**. It does not exist to reproduce the provider's answers to malformed client requests.

## Fidelity means the same client code path

"Matches the provider" means this: whenever the provider would make a correct client take a different code path, the mock makes it take the same one, with the same status, error code, and response and webhook shape. Examples of such edge cases:

- declines, disputes and refunds;
- bounces, complaints and unsubscribes;
- partial batch failures;
- outages, rate limits and timeouts;
- a lost response, where the work is done but the reply never arrives;
- webhooks that arrive twice, out of order, late, or retried after the app answered non-2xx.

Every such edge case needs:

1. **A trigger** that makes it happen on demand: a published test value (card, address, amount), a `mocks` event, a fault, or a playbook.
2. **Evidence** for its behaviour, from the provider's public docs or an observation on the provider's documented sandbox. Never guess, and never reverse-engineer. Anything that can't be settled is listed in `Info().Limits`.
3. **A test** that triggers it and asserts what the app would see, and that fails when the behaviour is removed.
4. **Docs** on the coverage page: how to trigger it, and what a correct client should do.

## Malformed requests only need a loud refusal

Bad JSON, missing headers, wrong field types and missing required fields get a 4xx whose message names the problem. The provider's exact code isn't needed. What is required: the mock never accepts a malformed request silently.

A mistake a correct app can still make at run time is an edge case, not malformed input. Examples are an over-limit batch, a template that fails to render, or an unconfirmed sender. It needs fidelity.

## Correctness over performance

Where they truly conflict, correctness wins. A memory or size cap must fail loudly, with a refusal or an explicit truncation marker. It must never return plausible but wrong data. For example, a message search must never silently miss a message the mock accepted.

## Payment gateways: make the client jump every hoop

Payment gateways matter most. A payments client fails in production because of something it assumed, so the gateway mocks must make each assumption false on demand, and the playbooks must check that the app ends in the correct state after each case.

- **Callbacks that never arrive.** Webhooks get dropped, delayed past the redirect, duplicated, reordered, or retried after a non-2xx answer. The app must not mark an order paid on the redirect or the client-side result alone. It must confirm through a verified webhook or an API read, and it must reconcile when no webhook arrives.
- **Asynchronous and multi-step payments.** Cover 3-D Secure and `requires_action`, processing and pending states that settle later, authorisation then capture (including expired authorisations), and partial capture. Also cover payment methods that fail days later (bank debits) and refunds that fail after they were accepted.
- **Complicated pricing.** Amounts are in minor units, and zero-decimal and three-decimal currencies are where this breaks. Cover tax that is inclusive or exclusive, rounding per line versus per total, multiple currencies, proration on plan changes, metered and tiered prices, quantities, and minimum or maximum amounts.
- **Discounts.** Cover coupons and promo codes that are percentage or fixed, once, repeating or forever, and expired or redeemed to their limit. Also cover codes restricted to some products, stacking order, a discount bigger than the subtotal, and a discount applied to tax or not. The amount the app charges must equal the gateway's computed total.
- **Subscription lifecycle.** Cover trials that end with or without a payment method, renewal failures with dunning and `past_due`, cancelling now or at period end, pausing, plan upgrades and downgrades, and invoices that need action.
- **Money moving backwards.** Cover partial and full refunds, disputes with their evidence deadline and outcome, chargebacks after a refund, and refunds over the remaining amount.
- **Retries and idempotency.** Cover a lost response on create, with an idempotency key reused, reused with different parameters, or expired. The app must never charge twice.
- **Don't-assume variation.** Within what the provider documents, a seeded mock varies the following:
  - id formats and lengths;
  - nullable or absent optional fields;
  - list pagination (there is always a next page at some size);
  - event order;
  - timestamps across time zones;
  - amounts at the edges.
  
  An app that hard-codes any of these fails under some seed. The seed is reported, so the failure replays.

The client's state is checked, not just its calls: the playbooks (`internal/mocks/playbook*.go`, with the app's entry points in `.agnt/mocks/app.json`) drive the app through each case and assert where it ends up. That means the order status the app reports, what it charged, what it refunded, and that it charged at most once.

Each gateway gets a coverage contract (`docs/mocks/<gateway>-coverage.md`) listing these cases with their triggers, evidence and tests, in the shape of the Postmark one.

## Flows that go through an email or text link

Sign-up verification, magic-link sign-in, password reset, double opt-in, invites, "pay this invoice" links, receipts and SMS codes are flows the app owns but the user finishes from their inbox. The email and SMS mocks, together with the outbox, must make every one of them face the real-world ways these break, and the playbooks must follow the link the way a person (or a mail scanner) would and check the app's state afterwards:

- **The message never arrives**, arrives late, or arrives after a newer one, so the old link is used after a resend. The app must offer a resend and refuse superseded tokens.
- **The link is opened twice, or by a mail scanner first.** Security scanners and link previews GET every link before the person does. A GET must not consume a one-time token or complete the action. Confirming takes a deliberate step.
- **The link is opened somewhere else:** another browser or device with no session, logged in as someone else, or after the session expired. The app must handle each without leaking or mixing accounts.
- **The token expires,** is malformed or truncated (line-wrapped by the mail client, or a tracking-redirect wrapper such as Postmark `TrackLinks`), or is reused after success.
- **The address bounces** or is suppressed, so the flow can never finish by email. The app must surface it rather than wait forever.
- **Resend abuse.** Rate limits on resend, and enumeration: the reply must not reveal whether an account exists.

Each of these needs a trigger, evidence and a test, like any other edge case. Each also needs a buggy-app variant the playbook catches: one that consumes the token on GET, one that trusts any link, one that leaks existence. The outbox already sanitises and shows links (`internal/outbox/view.go`). A playbook step that opens a captured link does so through the dev proxy, as a scanner (no cookies, HEAD then GET) or as the user (with or without the session).

## Reference

`docs/mocks/postmark-coverage.md` is the worked example of a coverage contract. Write one in the same shape for each mock as its edge-case coverage is brought up to this standard.
