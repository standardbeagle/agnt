# Stripe mock: required coverage

Status: requirements, revised 2026-12-16. This maps `docs/mocks/payments-edge-cases.md` onto Stripe for the Stripe mock (`internal/mocks/stripe*.go`) and its playbooks (`internal/mocks/playbook*.go`). Stripe's own traps come first. Rows apply only where the catalogue marks Stripe ✓; PR3 is "—" because Stripe's currencies page (fetched 2026-12-16) lists none of BHD, JOD, KWD, OMR or TND as a presentment currency.

## How to read a row

- **Trigger:** how the case is made to happen.
- **Evidence:** the Stripe page that settles the behaviour, quoted where the behaviour depends on a specific sentence. Every page is under `https://docs.stripe.com/`, and every quote was read on 2026-12-16. `spec3` means Stripe's published OpenAPI description (`github.com/stripe/openapi`).
- **Checks:** the playbook and the exact check names it records. Each check asserts the app's state, and the money and fulfilment invariants of the catalogue wherever they apply.
- **Caught mistakes:** buggy test-shop variants (`internal/mocks/shop_test.go`, `TestPlaybooksCatchTheirBug`). Each one must fail the check named beside it.
- **Status values:**
  - **have:** built before this contract.
  - **P2:** built in this phase.
  - **partial:** built, with the missing parts named.
  - **next:** the concrete missing capability is named.
  - **limit:** the reason is named, and the limit is listed in `Info().Limits`.

The app's contract for the pricing playbooks is two optional entries in `.agnt/mocks/app.json`:

- `priced_checkout`: a request whose path and body may use `{currency}`, `{amount}` and `{promo}`. `{amount}` is in major units, the way a customer reads a price: "500" for 500 JPY, "20.00" for 20 USD.
- `order.total`: where the order reading has the total the app recorded, in minor units.

A playbook that needs them and can't find them refuses to run and names what is missing.

## 1. Stripe's own traps (ranked first)

| # | Trap | Trigger | Evidence | Checks | Caught mistakes | Status |
|---|---|---|---|---|---|---|
| T1 | **`processing` is not paid.** A bank debit shows `payment_intent.processing` and then settles or fails. | Two purchases paid with the published test IBANs: `DE89370400440532013000` settles, `DE62370400440532013001` fails. While a playbook runs, the playbook decides when the bank answers. Outside one, the mock answers after 2 s, compressed from days, as `Info().Limits` says. | `testing` (SEPA test numbers); `payments/paymentintents/lifecycle` | `processing-then-failed`: "The order is not paid while the debit is processing" (both purchases); "The order is paid once the debit settles"; "The order is not paid after the debit fails" | `processing_is_paid` fails the first and last; `ignores_late_success,no_reconcile` fails the second | P2 |
| T2 | **Checkout fulfilment.** `checkout.session.completed` fulfils when `payment_status` is `paid` or `no_payment_required`. When it is `unpaid`, fulfil only on `checkout.session.async_payment_succeeded`, and not after `async_payment_failed`. | A Checkout Session paid by SEPA, with both IBANs. | `checkout/fulfillment` ("Delayed payment methods generate a checkout.session.async_payment_succeeded event when payment succeeds later") | `checkout-async`: "The order is not paid when the session completes unpaid"; "The order is paid after async_payment_succeeded"; "The order is not paid after async_payment_failed" | `completed_is_paid`, `ignores_async_success` | next: the shared `customerPays` pays a session by card only. Paying a session by bank debit needs one new helper. |
| T3 | **`requires_action` is not paid,** and abandoned 3-D Secure can be retried. | Card `4000000000003220` ("3D Secure authentication must be completed for the payment to be successful"). | `testing` (3D Secure cards) | `3ds-abandoned`: "The order is not paid when 3-D Secure is abandoned", plus its retry checks | `action_is_paid` | have |
| T4 | **Webhook signature, age and raw body.** | Playbook posts a `payment_intent.succeeded` for the unpaid order three ways, then the customer really pays: (1) signed with a wrong secret; (2) correctly signed with a timestamp 10 minutes old; (3) signed over a different body than the one sent. | `webhooks` ("Our libraries have a default tolerance of 5 minutes between the timestamp and the current time") | `webhook-forged`: "The app refuses a webhook with a bad signature"; "The app refuses a stale webhook"; "The app refuses a webhook whose body was changed"; "A forged webhook does not mark the order paid"; positive control "The app accepts the real, signed webhook"; "The real payment completes the order" | `no_verify` fails the bad-signature and not-paid checks; `no_tolerance` fails the stale check; `refuses_all` fails the positive control | P2 |
| T5 | **Discounted total.** The app records and charges Stripe's total, taken from the session, never from its own list price. | Playbook makes a 15% coupon and a promotion code. The app's priced checkout is called with 20.00 USD and the code; the test shop creates a Checkout Session with `discounts[0][promotion_code]`. 15% of 2000 is exactly 300, so no rounding rule is involved. | `api/checkout/sessions/create` (`discounts`: "only up to one may be specified", spec3); `billing/subscriptions/coupons` | `discount-total`: "The customer is charged Stripe's discounted total" (1700); "The order's total is Stripe's total" | `pre_discount_total` (records 2000) | P2 |
| T6 | **Dunning ends.** When every retry fails, the account's setting decides the outcome: cancel the subscription, mark it unpaid, or leave it past_due. | `mocks` event `renew` with `retries_exhausted: true` and `outcome` (`cancel` is the default, or `unpaid`, or `past_due`). The playbook uses `cancel`. | `billing/revenue-recovery/smart-retries` ("The subscription changes to canceled after the maximum number of days defined in the retry schedule" / "Mark the subscription as unpaid" / "Leave the subscription past-due") | `renewal-lost`: "The app shows the failed renewal"; "Access ends when the retries run out" (the account reads `canceled`) | `ignore_cancel` fails the second; `ignore_failed_renewal` fails the first (have, in `renewal-recovered`) | P2 (cancel). partial: unpaid has no playbook yet |
| T7 | **Idempotency.** Stripe may remove a key once it is at least 24 hours old, so don't rely on keeping it longer. Reusing a key with different parameters is an error. A retry under the same key returns the saved response, including a saved 500. | `lost_response` fault on create (have). The parameter mismatch and the saved 500 are next. | `api/idempotent_requests` ("Stripe automatically removes keys after they're at least 24 hours old… errors if they're not the same… Retries with the same key return the saved response, including 500 errors") | `charge-timeout-retry`: "The retry carries the same idempotency key"; "The customer is charged once"; "The order ends up paid" | `new_key`, `new_key_looks_secret` | partial: the lost response is covered; ID2, ID3 and ID7 are next |
| T8 | **Proration preview.** Show `invoices.create_preview` and record what was invoiced. | Plan change mid-period. | `billing/subscriptions/prorations` | `plan-change` | `own_proration` | next: the mock has `proration_behavior` and invoice lines, but no `create_preview` endpoint |
| T9 | **Coupon versus promotion code.** An inactive promotion code gives no discount even when its coupon is valid. | The playbook switches off a code whose coupon is still valid, then checks out with it. | `billing/subscriptions/coupons` | `discount-total`: "An inactive code gives no discount" (passes if the app refuses the code, or charges the full 2000) | `local_discount` (matches the code text and takes the percentage off itself) | P2 |

## 2. Catalogue rows mapped to Stripe

### CB: callbacks

| Row | Trigger | Evidence | Checks | Caught mistakes | Status |
|---|---|---|---|---|---|
| CB1 | Hold every event. | `checkout/fulfillment` ("You can't rely on triggering fulfillment only from your checkout landing page") | `webhook-never`: "The app finds out about the payment without the webhook" | `no_reconcile` | have |
| CB2 | Hold, then deliver. | `webhooks` (event ordering) | `webhook-late`: "The order is not marked failed while the webhook is missing"; "The late webhook completes the order" | `late_failed` | have |
| CB3 | The customer returns while the payment is processing. | `checkout/fulfillment` | T1 | T1 | P2 |
| CB4 | Every event is delivered twice. | `webhooks` ("guard against duplicated event receipts by logging the event IDs you've processed") | `webhook-duplicate`: "The second delivery changes nothing in the order"; "No message is sent twice" | `no_dedupe` | have |
| CB4b | A second, separate `payment_intent.succeeded` (new event id, same payment). | `webhooks` ("In some cases, two separate Event objects are generated and sent. To identify these duplicates, use the ID of the object in data.object along with the event.type") | `webhook-duplicate`: "The app accepts the second event for the same payment"; "A second event for the same payment changes nothing" | `dedupes_event_id_only` (loyalty credit added twice) | P2 |
| CB5 | Deliver newest first. | `webhooks` ("Stripe doesn't guarantee the delivery of events in the order that they're generated") | `webhook-out-of-order`: "The order ends up paid" | `trusts_order,no_reconcile` | have |
| CB6 | The first delivery's connection drops before the app's answer is read, and the mock retries. Stripe retries for up to three days in live mode and three times over a few hours in a sandbox; the mock compresses this and says so. | `webhooks` ("Automatic retries"; "Quickly return a 2xx response") | `webhook-retried`: "The order is paid once after the retry"; "Nothing is fulfilled twice" | `half_applied` | next: needs a fault on the webhook delivery itself |
| CB7 | T4. | | | | P2 |
| CB8 | A correctly signed `charge.updated` for the paid order. This is a real event type that apps commonly don't handle; the mock never invents event types Stripe doesn't send. | `webhooks` (an endpoint receives every type it subscribes to) | `unknown-event`: "The app accepts an event type it does not handle"; "The order is unchanged by it" | `unknown_500` | P2 |
| CB9 | Deliver `payment_intent.succeeded` while reading the order page at the same moment. | `checkout/fulfillment` (fulfil from both the webhook and the landing page) | `fulfil-race`: "The order is fulfilled once" | `check_then_act` | next |
| CB10 | A real, smaller payment whose metadata names the order. | `payments/paymentintents/lifecycle` | `wrong-payment`: "Another payment's event does not pay the order" | `trusts_metadata` | next |

### AS: asynchronous payments

| Row | Trigger | Evidence | Checks | Caught mistakes | Status |
|---|---|---|---|---|---|
| AS1 | T3. | | | | have |
| AS2, AS3 | T1. | | | | P2 |
| AS4 | `capture_method=manual`, a partial capture, and a `mocks` event that expires the authorisation. Card authorisations last 7 days for most networks; after expiry the payment is `canceled`. | `payments/place-a-hold-on-a-payment-method` ("If the authorization expires before you capture the funds, the funds are released and the payment status changes to canceled") | `auth-capture`: "The customer is charged the captured amount"; "The order is not paid after the authorization expires" | `captures_full`, `captures_late` | next: no capture step in app.json yet |
| AS6 | `POST /v1/checkout/sessions/{id}/expire` (the mock has it). | `api/checkout/sessions/expire` | `checkout-expired`: "The order is not paid after the session expires" | `expired_is_pending` | next |
| AS7 | Published decline cards, for example `4000000000009995` (insufficient funds). | `testing` (declined payments) | `card-declined`: "The order stays payable after a decline" | `decline_fails_order` | next |
| AS8 | Cancel the order in the app, then settle a processing debit. | `payments/paymentintents/lifecycle` | `paid-after-cancel`: "Money taken for a canceled order is refunded or the order reinstated" | `keeps_money` | next: no cancel step in app.json yet |
| AS9 | An off-session renewal with a card that requires authentication, giving `invoice.payment_action_required` (spec3 event type). | `billing/subscriptions/overview` | `renewal-needs-auth`: "The customer is asked to authenticate"; "Access is restored after they do" | `action_is_decline` | next |

### PR: pricing

| Row | Trigger | Evidence | Checks | Caught mistakes | Status |
|---|---|---|---|---|---|
| PR1 | Priced checkout at 20.00 USD (inside `zero-decimal`). | `currencies` ("1000 to charge 10 USD") | `zero-decimal`: "The customer is charged 20.00 USD"; "The order records 20.00 USD" | partial: no float-arithmetic mutant yet (`float_money`, with 19.99 × 3) | partial |
| PR2 | Priced checkout at 500 JPY. | `currencies` ("to charge 500 JPY, provide an amount value of 500") | `zero-decimal`: "The customer is charged 500 JPY, not 50000"; "The order records 500 JPY" | `times_100` | P2 |
| PR5 | Tax rates, inclusive and exclusive. | `billing/taxes/tax-rates` ("The inclusive property determines whether the tax percentage is added to, or included in, the overall amount") | `tax-total` | `pre_tax_total` | next: the mock has no tax rates |
| PR6 | Two lines and a percentage coupon, where rounding per line and rounding on the total differ. | `currencies` documents rounding only for zero-decimal invoices ("Stripe automatically rounds that amount to the nearest number evenly divisible by 100"). Stripe doesn't document how a percentage coupon's fraction is rounded on two-decimal amounts. | | | limit: the mock rounds half away from zero on the total and puts the remainder on the last line. That is its own choice, and `Info().Limits` will say so. No playbook asserts it. |
| PR7 | T8. | | | | next |
| PR8 | Tiered price. | `products-prices/pricing-models` | `tiered-total` | `unit_times_qty` | next: the mock refuses tiered prices with a 501 |
| PR9 | Below the documented minimum (0.50 USD) and above the maximum. | `currencies` (minimum and maximum charge amounts) | `amount-limits` | `fake_ok` | next |
| PR10 | Checkout in a currency the price doesn't have. | `products-prices/pricing-models` | `currency-mismatch` | `silent_convert` | next |
| PR11 | Priced checkout at 5 ISK, where the amount is 500. | `currencies` ("to charge 5 ISK, provide an amount value of 500. You can't charge fractions of ISK") | `zero-decimal`: "The customer is charged 5 ISK" | `iso_exponent` | next: the mock must refuse ISK amounts not ending in 00 |

### DI: discounts

| Row | Trigger | Evidence | Checks | Caught mistakes | Status |
|---|---|---|---|---|---|
| DI1 (percent) | T5. | | | | P2 |
| DI1 (amount) | A promotion code for 3.00 USD off 20.00. | `billing/subscriptions/coupons` | `discount-total`: "The customer is charged Stripe's total after a fixed discount"; "A fixed discount's total is Stripe's" | `pre_discount_total` | P2 |
| DI2 | A coupon that is `once` or `repeating`, then `renew`. | `billing/subscriptions/coupons` (duration) | `discount-renewal` | `discount_forever` | next (the mock applies durations already) |
| DI3 | A coupon past `redeem_by` or at `max_redemptions`. The mock redeems a Checkout discount when the session is paid, not when it is created. | `billing/subscriptions/coupons` | `discount-expired`: "An expired code gives no discount" | `local_discount` | next (the mock enforces both already) |
| DI4 | A promotion code with a minimum amount, for first-time customers only, or for one customer. | `billing/subscriptions/coupons` | `discount-restricted` | `local_discount` | next |
| DI5 | Two discounts on a subscription or an invoice. A Checkout Session takes at most one, and the mock refuses a second with 400. | spec3 (Checkout: "only up to one may be specified") | `discount-stacked` | `own_discount_math` | next |
| DI6 | `amount_off` larger than the price: the session total is 0 (tested in `TestCheckoutSessionDiscount`), and Checkout reports `payment_status` `no_payment_required`. | spec3 | `discount-over-total`: "A free order completes without a charge" | `negative_charge`, `completed_is_paid` | partial: the total is right; `no_payment_required` isn't set yet |
| DI7 | T9. | | | | next |

### SU: subscriptions

| Row | Trigger | Evidence | Checks | Caught mistakes | Status |
|---|---|---|---|---|---|
| SU1 | Subscribe with a 3DS or decline card. The subscription is `incomplete`, then `incomplete_expired` after 23 hours. | `billing/subscriptions/overview` ("Your customer has 23 hours to pay") | `subscribe-incomplete`: "No access while incomplete" | `incomplete_is_active` | next |
| SU2 | Decline, then recover. | `billing/revenue-recovery/smart-retries` | `renewal-recovered`: "The app shows the failed renewal"; "The subscription is active again" | `ignore_failed_renewal` | have |
| SU3 | T6. | | | | P2 |
| SU4 | The trial ends. | `billing/subscriptions/trials` | `trial-ends` | `trial_forever` | next |
| SU5 | Cancel now, and cancel at period end followed by `renew`. | `billing/subscriptions/cancel` | `cancel-modes` | `revoke_early`, `keep_after_cancel` | next (the mock supports both) |
| SU6 | `pause_collection`. This pauses collection; it does not set a `paused` subscription status. | `billing/subscriptions/pause-payment` | `pause-collection` | `expects_paused_status` | next: the mock refuses `pause_collection` with a 501 |
| SU7 | T8. | | | | next |
| SU8 | Reorder `customer.subscription.created`, `invoice.paid` and `customer.subscription.updated` so that `created` (status incomplete) arrives last. | `webhooks` (the event-ordering example names these events) | `renewal-recovered`, extended: "The account ends active" | `trusts_order` (applies the incomplete status last) | next |

### RV: refunds and disputes

| Row | Trigger | Evidence | Checks | Caught mistakes | Status |
|---|---|---|---|---|---|
| RV1 | Half refund. | `refunds` | `refund-then-dispute`: "A partial refund does not mark the order fully refunded" | `partial_is_full` | have |
| RV2 | Refund more than remains. | `refunds` | `refund-too-much` | `records_refused_refund` | next |
| RV3 | Card `4000000000005126`: the refund starts `succeeded`, then becomes `failed` with `refund.failed`. While a playbook runs, the playbook sends the bank's answer. | `testing` ("Asynchronous failure 4000 0000 0000 5126 … its status begins as succeeded. After a few minutes, its status transitions to failed and sends a refund.failed event") | `refund-fails-later`: "The order is not left refunded when the refund fails" | `ignore_refund_failed` | P2 |
| RV4 | Dispute test values and the `dispute` event. Dispute statuses (spec3): needs_response, under_review, won, lost, plus warning_* for inquiries. | `testing` (disputes); `disputes/how-disputes-work` | `refund-then-dispute`: "The app accepts the dispute webhook", plus the disputed-state check | `dispute_500` | partial: open is covered; won and lost outcomes and the evidence deadline are next (`ignores_dispute_outcome`) |
| RV6 | A full refund, and partial refunds that add up to the whole, followed by one more that is refused. | `refunds` | `refund-in-parts` | `partial_is_full`, `records_refused_refund` | next |
| RV7 | Refund or cancel at the mock directly, as from the Dashboard. | `refunds` (Dashboard refunds) | `refund-elsewhere`: "The order shows a refund the app did not make" | `only_own_refunds` | next |

### ID: idempotency and failures on the app's own calls

| Row | Trigger | Evidence | Checks | Caught mistakes | Status |
|---|---|---|---|---|---|
| ID1 | T7. | | | | have |
| ID2 | Same key, changed amount. | `api/idempotent_requests` | `key-reuse`: "No second charge" | `mints_key_on_error` | next |
| ID3 | Clock jump past 24 hours. | `api/idempotent_requests` | `key-reuse` | `reuses_old_key` | next |
| ID4 | The customer pays twice from two tabs. | `payments/paymentintents/lifecycle` | `pay-twice`: "The customer is charged once" | `two_intents` | next |
| ID6 | `http_error` 429 or 503 on create, capture and refund. | `error-handling` | `provider-errors`: "Charged once after the retries"; "Refunded once after the retries" | `gives_up_on_429`, `half_applied` | partial: `outage-slow-recovery` covers create only |
| ID7 | The first create answers 500 after the work began, and the same key replays it. | `api/idempotent_requests` ("Retries with the same key return the saved response, including 500 errors") | `saved-error`: "Paid once or unresolved, never twice" | `retry_reveals_outcome` | next |

### EL: the app's own email links

| Row | Trigger | Checks | Caught mistakes | Status |
|---|---|---|---|---|
| EL1 | The app emails a "pay this order" link. A scanner opens it first (HEAD, then GET, no cookies), then the person pays. | "Unpaid after the scanner's visit"; "Paid once after the person pays" | `get_pays` | next: waits for the shared open-a-link step |
| EL2 | The app's "update your card" link, opened without a session, as another user, and after the invoice was paid another way. | "Nothing is charged through a paid invoice's link"; "Another user sees nothing" | `link_charges_paid_invoice`, `link_leaks_account` | next |
| EL3 | An old pay link opened after a new one was issued. | "The old link does not charge" | `superseded_link_works` | next |
| EL4 | The same pay link completed in two tabs. | "The customer is charged once" | `link_twice_charges` | next |
| EL5 | The receipt email bounces. | "The order stays paid"; "The undelivered receipt is shown" | `email_blocks` (have, in `payment-ok-email-down`) | partial: the paid check is covered; the undelivered-receipt check is next |

### VA: variation

| Row | Checks and mistakes | Status |
|---|---|---|
| VA1 | "The order completes with a long payment id" / `id_column_32`; ids up to spec3's `maxLength` | next |
| VA2 | "The order completes when optional fields are null" / `assumes_field` | next |
| VA3 | "The app finds the record on the second page" / `first_page_only`. `api/pagination`: `limit` "ranging between 1 and 100", default 10 | next |
| VA5 | "The renewal date matches Stripe's" / `thirty_day_month` | next |

## 3. Counts

The counts below are for this revision.

| Status | Rows |
|---|---|
| have | 9 (T3, CB1, CB2, CB4, CB5, SU2, RV1, ID1, and T7's lost response) |
| P2 | 12 (T1, T4, T5, T6, T9, CB4b, CB8, AS2/AS3, PR2, RV3, DI1 percent and amount) |
| partial | 7 (T7, PR1, DI6, RV4, ID6, EL5, T6 unpaid) |
| next | the rest |
| limit | 1 (PR6), plus the scope limits below |

**Phase 2 is done when every P2 row passes. Stripe is done only when no row is next or partial,** and limits are at most 10% of applicable rows. Until then, `Info().Limits` and the coverage page list what is not yet covered.

## 4. Scope limits

These are outside the payment edge cases, and `Info().Limits` lists them: Connect, wallets, Radar, fees, payouts and the balance.

## Free and Pro

Basic card payments, refunds and reads are free. Subscriptions, coupons, promotion codes (including discounts on a Checkout Session), disputes, faults, `mocks` events and every playbook are Pro (`advanced_testing`).
