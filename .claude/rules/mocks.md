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

## Reference

`docs/mocks/postmark-coverage.md` is the worked example of a coverage contract. Write one in the same shape for each mock as its edge-case coverage is brought up to this standard.
