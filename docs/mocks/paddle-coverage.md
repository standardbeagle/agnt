# Paddle Billing mock: required coverage

Status as of 2026-12-17. This maps `docs/mocks/payments-edge-cases.md` onto Paddle Billing for the Paddle mock (`internal/mocks/paddle*.go`) and its playbooks (`internal/mocks/playbook*.go`, `playbooks_paddle.go`). Paddle's own traps come first. It applies `.claude/rules/mocks.md`.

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
| T5 | **Answer HTTP 200 within five seconds.** | Delay the response or answer 204. Read `answer_ms` on each delivery. Acknowledge before processing and deduplicate retries. | `webhooks/respond-to-webhooks` — "If your server sends another kind of status code or doesn't respond within five seconds, Paddle automatically retries". Sandbox attempts at "0s", "20s" and "1m 3s". | `TestPaddleDeadline` checks timeout, refusal and success. The mock waits 1 s then 5 s between attempts. | `unknown_500` for refusal | built in mock, slow-answer playbook pending |
| T6 | **Preview and reconcile plan changes.** | PATCH the full item list at `/subscriptions/{id}/preview`, then PATCH the subscription. Compare the actual immediate charge, deferred lines and future credit with the preview. On failure check whether the plan changed. | `concepts/subscriptions/proration` — "Paddle's subscription billing engine calculates proration to the minute." OpenAPI `TransactionTotals.credit_to_balance` — "Additional credit generated from negative `details.line_items`." | `TestPaddleProration` covers all five modes and preview isolation. `TestPaddleChangeFailureAndCredit` checks both failure policies and credit use. | — | built in mock, playbook pending |
| T7 | **Record the transaction's grand total.** | Trigger `settings` with `tax_rate` set to `"0.2"`. Mix `external` and `internal` prices or set `account_tax_mode` for `account_setting` prices. Reconcile taxes and refunds per line. | `changelog/2025/automatic-tax-inclusive-exclusive-prices` — "Tax rates are illustrative only." OpenAPI `TransactionTotals.grand_total` — "Total due on a transaction after credits but before any payments." | `TestPaddleTax` checks 1000 inclusive plus 250 exclusive at 20% gives 1300, including 217 tax. | — | built in mock with agnt's test rate, playbook pending |
| T8 | **Keep access during dunning and offer payment recovery.** | Renew with the subsequent-decline card using `advance_time`. Pay the transaction returned by `GET /subscriptions/{id}/update-payment-method-transaction` or wait for `settings.dunning_end` (`cancel`, `pause`, `stay`). | `build/retain/configure-payment-recovery-dunning` — "Cancel after 30 days, or one day before the next billing date if that's sooner". `build/subscriptions/update-payment-details` — "If the subscription was `past_due`, its status changes to `active` once all past due transactions for it are paid." | `TestPaddleRecovery`, `TestPaddleDunning` | — | built in mock, playbook pending |
| T9 | **Refresh local entitlements on subscription changes.** | Pay a recurring price, advance through renewal, pause, resume or cancel. Check the effective date before revoking access. | `build/subscriptions/provision-access-webhooks` — "You don't need to listen for separate events for renewals, upgrades or downgrades, or status changes. `subscription.updated` covers them all." OpenAPI `GET /simulation-types` lists the event sequences. | `TestPaddleSubscription`, `TestPaddleCalendar`, `TestPaddlePauseResume`, `TestPaddleCancel` | — | built in mock, playbook pending |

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
| Cards (five published sandbox cards) | `concepts/payment-methods/card` labels `4000 0027 6000 3184` "Initial success, subsequent decline" | built in mock. The mock declines every subsequent automatic charge and retry for that card. The 3DS test card succeeds without a challenge |
| iDEAL, Bancontact | `concepts/payment-methods/ideal` and `/bancontact`: EUR only, one-time items only ("Subscriptions: Not supported"), shown only for a Netherlands or Belgium address | next. Paddle's sandbox steps end with "follow the prompts to complete purchase" and publish no failing or pending test value, so only the success path can be evidenced |

## 4. Counts

Each row is counted once; catalogue rows that repeat a trap (CB3 = T1, CB4 = T3, CB5 = T2, CB6 = T5, CB7 = T4) are counted under the trap.

- **Built in the mock** — 16 cases across T1–T9, CB1, CB2, CB8, the declined card, the subsequent-decline card, the outage and the existing-customer conflict. T5–T9 and the subsequent decline have mock tests. Their new playbook coverage is pending.
- **Next** — 6 cases covering CB4b, CB9, CB10, refund playbooks, the lost answer on create and iDEAL/Bancontact.
- **Limits** include compressed webhook retries, completion in the payment step, synthetic addresses, no customer portal or trials, fixed retry days (1, 3, 5, 7, 14, 21, 28 within the window), month-end clamping, half-up rounding and signed proration lines without separate adjustment previews. Dunning leaves overdue transactions open. The payment update checkout also tries any other outstanding transactions immediately. See `Info().Limits` for all choices.

## Free and Pro

Paddle is a Pro mock (`advanced_testing`), and every playbook is Pro.
