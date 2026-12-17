# Paddle Billing mock: required coverage

Status: requirements, 2026-12-17. This maps `docs/mocks/payments-edge-cases.md` onto Paddle Billing for the Paddle mock (`internal/mocks/paddle.go`) and its playbooks (`internal/mocks/playbook*.go`, `playbooks_paddle.go`). Paddle's own traps come first. It applies `.claude/rules/mocks.md`.

## How to read a row

- **Trigger:** how the case is made to happen.
- **Evidence:** the Paddle page that settles the behaviour, quoted where a sentence decides it. Every page is under `https://developer.paddle.com/` and every quote was read on 2026-12-17 (the pages publish a Markdown copy at the same path plus `.md`).
- **Checks:** the playbook and the exact check names it records. Each check reads the app's state through `.agnt/mocks/app.json` and compares it with what the mock recorded.
- **Caught mistakes:** buggy variants of the test shop's Paddle side (`internal/mocks/shop_paddle_test.go`). `TestPlaybooksCatchTheirBug` proves each fails the check named beside it.
- **Status:** **built** (this phase), **next** (not built; the blocker is named), or **limit** (listed in the mock's `Info().Limits`).

The Paddle shop pays through the mock's own checkout (`checkout.url`) with Paddle's published sandbox cards. Paddle.js is not stood in for. A playbook's customer pays at the mock directly, the way the checkout page does.

## 1. Paddle's own traps (ranked first)

| # | Trap | Trigger | Evidence | Checks | Caught mistakes | Status |
|---|---|---|---|---|---|---|
| T1 | **Fulfil from the webhook or an API read, never from the success page.** The success URL and Paddle.js's `checkout.completed` are browser events anyone can trigger. | `return-unpaid`: the customer opens the app's `complete` request (its return or success page) before paying; then pays. | `build/checkout/handle-success-post-checkout` ("At this point, you should provision your app", linking to provisioning by webhooks); `build/subscriptions/provision-access-webhooks` ("`transaction.completed` if you create one-off charges and need to record them locally") | "The order is not paid when the customer returns without paying"; "Nothing is fulfilled for an unpaid return"; "The order is paid once the customer really pays"; "The customer is charged once" | `trusts_success_url` fails the first two (also on PayPal, where it fulfils after a refused capture) | built |
| T2 | **Webhooks arrive in any order.** | `webhook-out-of-order`: `transaction.completed` first, then `transaction.paid`, then `transaction.created`. | `webhooks/respond-to-webhooks`: "We can't guarantee the order of delivery for webhooks … Store and check the `occurred_at` date against a webhook before making changes." | "The order ends up paid"; "The customer is charged once" | `trusts_order,no_reconcile` (a `transaction.created` puts the order back to pending) | built |
| T3 | **The same event arrives more than once.** | `webhook-duplicate`: every event is delivered twice. | `webhooks/respond-to-webhooks`: "Stores processed event IDs to prevent duplicate side effects (idempotency) — Paddle may deliver the same event more than once due to retries" | "The first delivery fulfils the order once" (`transaction.paid` and `transaction.completed` both report the payment); "The second delivery changes nothing in the order"; "No message is sent twice" | `fulfils_on_paid` fails the first; `no_dedupe` fails the other two | built |
| T4 | **Verify `Paddle-Signature` over the raw body, within five seconds.** `ts=<unix>;h1=<hex HMAC-SHA256 of "ts:raw body">`, keyed with the destination's `pdl_ntfset_` secret. | `webhook-forged`: a forged `transaction.completed` for the unpaid transaction with no header, a wrong secret, a timestamp 30 seconds old (so a five-minute window, as Stripe's libraries use, is caught), a signature over a different body, and a body whose bytes carry extra whitespace signed over its compact JSON (caught only by a raw-body check); then the real payment. | `webhooks/signature-verification`: "The SDK helper methods enforce a five-second timestamp tolerance by default to protect against replay attacks; manual implementations should apply the same check" and "concatenate ts:rawBody, compute HMAC-SHA256 with your secret key, and compare the result to h1" | "The app refuses a webhook with no signature"; "… with a bad signature"; "The app refuses a stale webhook"; "The app refuses a webhook whose body was changed"; "The app verifies the raw body, not re-serialised JSON"; "A forged webhook does not mark the order paid"; "A forged webhook fulfils nothing"; "The app accepts the real, signed webhook"; "The real payment completes the order" | `verify_if_present`, `no_verify` (two checks), `no_tolerance`, `trusts_header_shape`, `reserializes`, `refuses_all` | built. Secret rotation (two `h1` values) is not built: Paddle's verification page doesn't document more than one `h1` |
| T5 | **Answer 200 within five seconds; a refusal is retried.** | Any refused delivery: the mock retries it twice more. The five-second answer deadline is not enforced or checked. | `webhooks/respond-to-webhooks`: "For sandbox accounts, we make 3 attempts in total, all within about two minutes. For live accounts, we make up to 60 attempts in total over about two days." | Retries happen in every playbook; "The app accepts every webhook" fails a refusal | `unknown_500` | partial: retries built (3 attempts, compressed to 1 s and 5 s; limit); a slow answer is next |
| T6 | **Proration on plan changes.** | Not built. | `build/subscriptions/replace-products-prices-upgrade-downgrade`; `concepts/subscriptions/proration` | — | — | next: the mock has no subscriptions (`POST /subscriptions/{id}` and its preview), and renewals need the shared mock clock |
| T7 | **Tax-inclusive and tax-exclusive prices: record Paddle's `grand_total`, not the price.** | Not built. | `changelog/2025/automatic-tax-inclusive-exclusive-prices` | — | — | next: the mock computes no tax (tax is 0, so a wrong total can't show). Paddle doesn't publish its rates; a playbook-set test rate, labelled as not Paddle's, is the planned trigger |
| T8 | **`past_due` and dunning.** Payment Recovery retries over a 30-day window, then pauses or cancels. | Not built. | `concepts/retain/payment-recovery-dunning` ("Retain automatically retries failed payment methods over a 30-day window … pauses or cancels subscriptions"); `build/subscriptions/provision-access-webhooks` (`past_due`: full access, show a banner) | — | — | next: needs subscriptions and the shared mock clock |
| T9 | **`subscription.updated` covers renewals, plan changes and status changes.** | Not built. | `build/subscriptions/provision-access-webhooks`: "You don't need to listen for separate events for renewals, upgrades or downgrades, or status changes. `subscription.updated` covers them all." | — | — | next: needs subscriptions |

## 2. Catalogue rows mapped to Paddle

| Row | Trigger | Checks | Caught mistakes | Status |
|---|---|---|---|---|
| CB1 the webhook never arrives | `webhook-never` | "The app finds out about the payment without the webhook"; "The customer is charged once" | `no_reconcile` | built |
| CB2 the webhook is late | `webhook-late` | "The order can be read while the webhook is missing"; "The order is not marked failed while the webhook is missing"; "The late webhook completes the order" | `late_failed,no_reconcile` | built |
| CB3 the return page isn't proof | `return-unpaid` (T1) | as T1 | `trusts_success_url` | built |
| CB4 the same event twice | `webhook-duplicate` (T3) | as T3 | `no_dedupe` | built |
| CB4b a second event for one occurrence | — | — | — | next: Paddle doesn't document sending a second event id for one change; not applied until it does |
| CB5 out of order | `webhook-out-of-order` (T2) | as T2 | `trusts_order,no_reconcile` | built |
| CB6 refused deliveries are retried | T5 | as T5 | `unknown_500` | built |
| CB7 forged, stale, tampered | `webhook-forged` (T4) | as T4 | as T4 | built |
| CB8 an event type the app doesn't handle | `unknown-event`: a real, signed `customer.updated` for the paid order's customer | "The app accepts an event type it does not handle"; "The order is unchanged by it" | `unknown_500` | built |
| CB9 webhook and return page at once | — | — | — | next: playbook unwritten |
| CB10 a valid event about another order | — | — | — | next: playbook unwritten |
| AS: a declined card | `card-declined`: Paddle's published "Declined card" `4000 0000 0000 0002`, then a good card | "The order stays payable after a decline"; "The next card pays the order"; "The customer is charged once" | `decline_fails_order` | built |
| Provider outage | `outage-slow-recovery`: every API call answers 503, then calls are slow and the next `POST /transactions` fails once | "The app answers the customer during the outage"; "The app does not claim the checkout worked"; "The customer can buy again once the provider is slow but up"; "The order ends up paid" | `fake_ok` | built |
| Refunds (adjustments) | — | — | — | next: refunds exist in the mock (approved 2 s later); the refund playbooks are Stripe-only so far |
| Lost answer on `POST /transactions` | — | — | — | next. Paddle documents no idempotency key, so a retried create makes a second payable transaction; the app must find the order's existing transaction (by `custom_data`) before making another. Playbook unwritten |
| An existing customer | `POST /customers` with an email that exists answers 409 `customer_already_exists` (`errors/customers/customer_already_exists`) | covered by the mock's own tests, no playbook | — | built (mock) |

## 3. Payment methods

| Method | Evidence | Status |
|---|---|---|
| Cards (Paddle's five published sandbox cards, including "Initial success, subsequent decline") | `concepts/payment-methods/card` | built; the subsequent decline needs renewals (next) |
| iDEAL, Bancontact | `concepts/payment-methods/ideal` and `/bancontact`: EUR only, one-time items only ("Subscriptions: Not supported"), shown only for a Netherlands or Belgium address | next. Paddle's sandbox steps end with "follow the prompts to complete purchase" and publish no failing or pending test value, so only the success path can be evidenced |

## 4. Counts

Each row is counted once; catalogue rows that repeat a trap (CB3 = T1, CB4 = T3, CB5 = T2, CB6 = T5, CB7 = T4) are counted under the trap.

- **Built:** 10: T1, T2, T3, T4, CB1, CB2, CB8, the declined card, the outage, and the existing-customer conflict in the mock.
- **Partial:** 1: T5 (retries built; the five-second deadline is not).
- **Next:** 11: T6–T9, CB4b, CB9, CB10, refunds, the lost answer on create, iDEAL/Bancontact, the subsequent-decline card.
- **Limits:** the compressed retry schedule; a paid transaction is completed in the same step, so an API read never shows `paid` (Paddle completes it after processing); "The customer is charged once" is weak on Paddle because a paid transaction can't be paid again at the mock.

The gateway is **not done**: subscriptions (T6, T8, T9), tax (T7) and the remaining catalogue rows are next. Until then the coverage page lists them as not covered.

## Free and Pro

Paddle is a Pro mock (`advanced_testing`), and every playbook is Pro.
