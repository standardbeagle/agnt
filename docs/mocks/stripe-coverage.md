# Stripe mock: required coverage

Status: requirements, revised 2026-12-16 (round 3). This maps `docs/mocks/payments-edge-cases.md` onto Stripe for the Stripe mock (`internal/mocks/stripe*.go`) and its playbooks (`internal/mocks/playbook*.go`, `playbooks_payments.go`). Stripe's own traps come first. Rows apply where the catalogue marks Stripe ✓.

## How to read a row

- **Trigger:** how the case is made to happen.
- **Evidence:** the Stripe page that settles the behaviour, quoted where a specific sentence decides it. Every page is under `https://docs.stripe.com/` and every quote was read on 2026-12-16. `spec3` is Stripe's published OpenAPI description (`github.com/stripe/openapi`, `spec3.json`).
- **Checks:** the playbook and the exact check names it records. Each check reads the app's state through `.agnt/mocks/app.json` and compares it with what the mock independently recorded.
- **Caught mistakes:** buggy test-shop variants (`internal/mocks/shop_test.go`). `TestPlaybooksCatchTheirBug` proves each one fails the check named beside it.
- **Status values:**
  - **have:** built before this contract.
  - **P2:** built in this phase.
  - **partial:** built, with the missing parts named.
  - **next:** not built. The blocker column names the missing capability, or says "none" when only the playbook is unwritten.
  - **limit:** the reason is given, and the limit is listed in `Info().Limits`.

### What the playbooks can read from the app

The catalogue's money and fulfilment invariants are only as good as what the app exposes. `app.json` gives the playbooks these readings:

| Reading | app.json | Used for |
|---|---|---|
| Order status | `order.field` with `order.values` (`paid`, `unpaid`, `refunded`, `disputed`) | every order check |
| Recorded total, in minor units | `order.total` (new in this phase) | `zero-decimal`, `discount-total` |
| Recorded currency | `order.currency` (new) | the pricing checks, "… in the right currency" |
| How many times the order was fulfilled | `order.fulfilled` (new) | "The order is fulfilled once", "Nothing is fulfilled for a failed debit" |
| Account status | `account.field` with `account.values` (`active`, `past_due`, `canceled`, `unpaid`, `trialing`, `paused`, `action_required`) | the subscription checks |
| Number of paid periods granted | `account.fulfilled` | `renewal-retry-recovers`, `dunning-unpaid`, `renewal-needs-auth` |
| Start a trial without a payment method | `subscribe_trial` request | `trial-ends-no-card` |
| The whole order reading | the `order` request | "changes nothing" checks compare two readings, ignoring timestamps, so a doubled shipment, credit or receipt count shows |
| Charged, refunded, how many charges | the mock's own records | "charged once", the charged-total checks |

**Not readable yet (next):** the amount the app recorded as refunded, and an access flag apart from the account status. Until then, refund checks read the order status, and subscription checks read the account status. A reading an app doesn't give is a check recorded as not checked, with the app.json field it needs, never a pass.

The pricing playbooks also use `priced_checkout`, a request whose body may use `{currency}`, `{amount}` (in major units, as a customer reads a price) and `{promo}`. A playbook that needs a reading the app doesn't give refuses to run and names it.

## 1. Stripe's own traps (ranked first)

| # | Trap | Trigger | Evidence | Checks | Caught mistakes | Status |
|---|---|---|---|---|---|---|
| T1 | **`processing` is not paid.** A bank debit shows `payment_intent.processing` (and `charge.pending`), then settles or fails. | Two purchases of 20.00 EUR through the app's `priced_checkout`, paid by SEPA Direct Debit with the published test IBANs: `DE89370400440532013000` (immediate success) and `DE62370400440532013001` (immediate failure). Both are confirmed in the test-number table on `payments/sepa-debit/accept-a-payment`. The playbook pays at the mock and decides when the bank answers. SEPA takes euros only, and a session or intent that doesn't offer `sepa_debit` refuses it, as on Stripe. Outside a playbook, the mock answers after 2 s, compressed from days, as `Info().Limits` says. | `testing`; `payments/sepa-debit/accept-a-payment`; `payments/paymentintents/lifecycle` | `processing-then-failed`: "The order is not paid while the debit is processing" and "The order is waiting, not failed, while the debit is processing" (both purchases); "Nothing is fulfilled while the debit is processing"; "The order is paid once the debit settles"; "The settled order is fulfilled once"; "The order is not paid after the debit fails"; "Nothing is fulfilled for a failed debit" | `processing_is_paid` and `completed_is_paid` fail the first; `processing_is_paid` also fails the last two; `late_failed` fails the second; `ignores_late_success,no_reconcile` fails the third | P2 |
| T2 | **Checkout fulfilment.** `checkout.session.completed` with `payment_status` `unpaid` is not paid. Fulfil on `checkout.session.async_payment_succeeded` (or `payment_intent.succeeded`), never after `async_payment_failed`. | T1 runs through the app's Checkout Session: the session completes unpaid while the debit processes, and the mock sends `checkout.session.async_payment_succeeded` or `_failed` when the bank answers (`TestCheckoutSessionPaidByDebit`). | `checkout/fulfillment` ("Delayed payment methods generate a checkout.session.async_payment_succeeded event when payment succeeds later") | T1's checks | `completed_is_paid` (fulfils on any `checkout.session.completed`) fails "The order is not paid while the debit is processing"; `ignores_late_success,no_reconcile` fails "The order is paid once the debit settles" | P2. The mock's hosted pay page still offers cards only; the playbook pays the bank debit itself. |
| T3 | **`requires_action` is not paid,** and abandoned 3-D Secure can be retried. | Card `4000000000003220` ("3D Secure authentication must be completed for the payment to be successful"). | `testing` (3D Secure) | `3ds-abandoned`: "The order is not paid when 3-D Secure is abandoned", plus its retry checks | `action_is_paid` | have |
| T4 | **Webhook signature, age, raw body and a secret being rolled.** | (0) A `payment_intent.succeeded` (or, for a Checkout app, `checkout.session.completed` with `payment_status` `paid`) for the unpaid order with no `Stripe-Signature` header. (1) The same signed with a wrong secret. (2) Correctly signed with a timestamp 10 minutes old. (3) Signed over a different body from the one sent. Each forgery has its own event id and plausible ids inside. Then (4) the customer really pays, and every real event carries two `v1` signatures, the rolled-out secret's first. | `webhooks` ("Our libraries have a default tolerance of 5 minutes between the timestamp and the current time"; when a secret is rolled, "multiple secrets are active for the endpoint") | `webhook-forged`: "The app refuses a webhook with no signature"; "… with a bad signature"; "… a stale webhook"; "… a webhook whose body was changed"; "A forged webhook does not mark the order paid"; "A forged webhook fulfils nothing"; "The app accepts the real, signed webhook"; "The real payment completes the order" | `verify_if_present` fails the first; `no_verify` fails the bad-signature, not-paid and fulfils-nothing checks; `no_tolerance` the stale check; `trusts_header_shape` the changed-body check; `refuses_all` and `first_v1_only` the accepts check | P2 |
| T5 | **Discounted total.** The app records and charges Stripe's total, taken from the session, never from its own list price. | A 15% coupon behind a promotion code (expect 1700), then a 4.50 USD one (expect 1550), both on 20.00 USD, so no fixed answer passes both. The test shop creates a Checkout Session with `discounts[0][promotion_code]`. 15% of 2000 is exactly 300, so no rounding rule is involved. | spec3 (`discounts` on `POST /v1/checkout/sessions`: "only up to one may be specified"); `billing/subscriptions/coupons` | `discount-total`: "The customer is charged Stripe's discounted total"; "The order's total is Stripe's total"; "The customer is charged Stripe's total after a fixed discount"; "A fixed discount's total is Stripe's"; "Stripe applied the discount" (the session carries 300, then 450); each with "… in USD" and "… in the right currency". The charge must be one charge for the whole amount, before any refund, and the recorded total must equal the expected price. | `pre_discount_total` (records 2000) fails the recorded-total checks; `local_discount` (takes the discount off its own price) fails "Stripe applied the discount" | P2 |
| T6 | **Dunning ends.** When every retry fails, the account's setting decides the outcome: cancel the subscription, mark it unpaid, or leave it past_due. | The subscription's own schedule (`stripe_clock.go`): a failed renewal is retried on the account's schedule, Smart Retries by default (8 within 2 weeks, spaced evenly; Stripe picks the times with a model) or a custom one set with the `retry_settings` event (up to three retries, each some days after the last). `next_payment_attempt` is on `invoice.payment_failed`. Hard declines count but charge nothing until there is a new payment method. When none is left the outcome follows: `cancel` emits `customer.subscription.deleted` with `cancellation_details.reason` `payment_failed`; `unpaid` emits `customer.subscription.updated` with status `unpaid`; `past_due` changes nothing. The `renew` event with `retries_exhausted` still ends dunning at once. | `billing/revenue-recovery/smart-retries` ("up to 8 retries within 2 weeks"; "you can configure up to three retries, each with a specific number of days after the previous attempt"; the hard decline codes; the three outcomes); spec3 (`cancellation_details.reason` enum includes `payment_failed`) | `renewal-lost`: "The app shows the failed renewal"; "The app shows the subscription as canceled" (cancel). `dunning-unpaid` checks "Nothing is granted for the failed renewal" and "Nothing is granted during failed retries" when `account.fulfilled` is set and "The app shows the subscription as unpaid" | `ignore_cancel` fails `renewal-lost`; `keeps_access_after_unpaid`, `grants_on_retry` and `grants_on_period_change` fail `dunning-unpaid` | have (`TestTestClockDunningSmartRetries`, `TestTestClockCustomRetriesRecoverAndUnpaid`, `TestTestClockHardDeclineWaitsForNewCard`) |
| T7 | **Idempotency.** Stripe may remove a key once it is at least 24 hours old. A reused key with different parameters is an error. A retry returns the saved response, including a saved 500. | A `lost_response` fault on create (have). | `api/idempotent_requests` ("Stripe automatically removes keys after they're at least 24 hours old… errors if they're not the same… Retries with the same key return the saved response, including 500 errors") | `charge-timeout-retry`: "The retry carries the same idempotency key"; "The customer is charged once"; "The order ends up paid" | `new_key`, `new_key_looks_secret` | partial: ID2, ID3 and ID7 are next |
| T8 | **Proration preview.** Show `invoices.create_preview` and record what was invoiced. | A plan change mid-period. | `billing/subscriptions/prorations` | `plan-change` | `own_proration` | next. Blocker: the mock has no `create_preview` endpoint. |
| T9 | **Coupon versus promotion code.** An inactive promotion code gives no discount, even when its coupon is valid. | The playbook switches off a code whose coupon is valid, then checks out with it. | `billing/subscriptions/coupons` | `discount-total`: "An inactive code gives no discount". It passes if the app refuses the code or charges the full 2000. | `local_discount` (matches the code's text and takes the percentage off itself) | P2 |

## 1b. Time: test clocks and the shared clock

The mock runs scheduled work on a test clock advance, the shared clock’s `advance_time` event, or a playbook’s `pass` step. A plain `Set.advance` changes only the offset. The shared clock runs jobs across services in deadline order and stops at the last completed job if it reaches the cap. When an existing customer joins a test clock, overdue jobs keep their order and run at the starting frozen time on the next advance.

| # | Edge case | Trigger | Evidence | Test | Status |
|---|---|---|---|---|---|
| TC1 | **The clock is advancing, not ready.** An advance answers `advancing`; the work runs a moment later, then `test_helpers.test_clock.ready`. An app that reads the subscription straight after advancing sees the old state. | `POST /v1/test_helpers/test_clocks/{id}/advance` (about 1.5 s of `advancing`; a second advance meanwhile is refused). | `billing/testing/test-clocks/api-advanced-usage` ("it takes a few seconds to advance"; listen for `test_helpers.test_clock.ready` or poll the clock) | `TestTestClockTrialThenRenewal`, `TestTestClockFrozenTimeAndAdvancing` | have |
| TC2 | **Advance limit.** At most two intervals of the shortest subscription on the clock; with none, two years. | An advance past it is a 400 naming the limit. | spec3 (`frozen_time` on advance: "Cannot be more than two intervals in the future from the shortest subscription in this test clock. If there are no subscriptions in this test clock, it cannot be more than two years in the future"). The guide says six years with no subscriptions; the mock keeps to the API reference. | `TestTestClockTrialThenRenewal` | have |
| TC3 | **Clock objects are not in plain lists.** Use `test_clock` for customers, `customer` or `test_clock` for subscriptions, and `customer` or `subscription` for invoices. | Make a customer with `test_clock`, then list. | `billing/testing/test-clocks/api-advanced-usage` ("Test clock objects omitted in list all results"); spec3 list parameters | `TestTestClockListsLeaveItsObjectsOut` | have |
| TC4 | **Limits and deletion.** Three customers per clock, three subscriptions per customer; deleting the clock removes its customers and their subscriptions, invoices, payment methods, intents, charges, invoice items and Checkout Sessions. | Over the limit is a 400. | same page ("Limitations") | `TestTestClockListsLeaveItsObjectsOut`, `TestTestClockCreateParametersAndLimit`, `TestTestClockCheckoutAndDeletion`, `TestTestClockCheckoutSubscriptionLimit` | have |
| TC5 | **Bank debits during an advance.** Stripe collects bank-debit renewals after the advance, so the subscription stays `active` and `invoice.payment_failed` comes later. | An ACH renewal on a clock: the debit is processing when the clock is ready and settles about 2 s later. | same page ("Caveats with payment processing") | `TestACHRenewalOnTestClock`, `TestACHRetryExhaustion` | have |
| TC6 | **ACH Direct Debit.** Microdeposit verification for an account entered by hand, then processing, then success or the documented failure code. | Account numbers `000123456789` (success), `000111111113` (`account_closed`), `000111111116` (`no_account`), `000222222227` (`insufficient_funds`), `000333333335` (`debit_not_authorized`), `000555555559` (dispute), `000000000009` (stays processing), `000666666661` (microdeposits fail), with routing `110000000`, or their `pm_usBankAccount_` tokens; microdeposit values `SM11AA` / 32 and 45 (verify), `SM33CC` / 10 and 11 (attempts exceeded), `SM44DD` / 40 and 41 (timeout). The mock also schedules the ten-day verification deadline on the customer’s clock. | `payments/ach-direct-debit/accept-a-payment` ("Test account numbers"; "Test microdeposit amounts and descriptor codes"; the error table); `error-codes` | `TestACHMicrodepositsThenProcessing` (success), `TestACHTokensFailLater` (four bank failures, processing and failed deposits), `TestACHAmountsAndDispute` (32/45 and the dispute account), `TestACHInvoiceVerification` (renewal failures and deadline), `TestACHSharedDeadline`, `TestACHVerificationCounters`, `TestACHTimeoutOnlyForSameVerification` | have. Not reproduced (501): Radar's highest risk, invalid currency, the weekly limit, a deactivated tokenized number. |
| TC7 | **Proration on an upgrade mid-period.** | A plan change on a clock, then an advance past the period end. | `billing/subscriptions/prorations` | none yet | next. Blocker: `app.json` has no plan-change request. |

## 2. Catalogue rows mapped to Stripe

### CB: callbacks

| Row | Trigger | Evidence | Checks | Caught mistakes | Status |
|---|---|---|---|---|---|
| CB1 | Hold every event. | `checkout/fulfillment` ("You can't rely on triggering fulfillment only from your checkout landing page") | `webhook-never`: "The app finds out about the payment without the webhook" | `no_reconcile` | have |
| CB2 | Hold, then deliver. | `webhooks` (event ordering) | `webhook-late`: "The order is not marked failed while the webhook is missing"; "The late webhook completes the order" | `late_failed` | have |
| CB3 | The customer returns while the payment is processing. | `checkout/fulfillment` | T1's checks | T1's | partial: the processing state is covered. An app that fulfils because the customer reached the return URL (or on its `redirect_status=succeeded`) isn't, because `app.json` has no return-page request (next). |
| CB4 | Every event is delivered twice. | `webhooks` ("guard against duplicated event receipts by logging the event IDs you've processed") | `webhook-duplicate`: "The second delivery changes nothing in the order"; "No message is sent twice" | `no_dedupe` | have |
| CB4b | A second, separate `payment_intent.succeeded` (a new event id for the same payment). | `webhooks` ("In some cases, two separate Event objects are generated and sent. To identify these duplicates, use the ID of the object in data.object along with the event.type") | `webhook-duplicate`: "The app accepts the second event for the same payment"; "A second event for the same payment changes nothing"; "The order is fulfilled once" | `dedupes_event_id_only` (adds the loyalty credit twice) fails the second; `no_dedupe` the third | P2 |
| CB5 | Deliver newest first. | `webhooks` ("Stripe doesn't guarantee the delivery of events in the order that they're generated") | `webhook-out-of-order`: "The order ends up paid" | `trusts_order,no_reconcile` | partial: not covered is a late `payment_intent.succeeded` overwriting an order that was refunded meanwhile (next, no blocker) |
| CB6 | The first delivery is cut off before the app's answer is read, and the mock retries. Stripe retries for up to three days in live mode, and three times over a few hours in a sandbox. | `webhooks` ("Automatic retries"; "Quickly return a 2xx response") | `webhook-retried`: "The order is paid once after the retry"; "Nothing is fulfilled twice" | `half_applied` | next. Blocker: the mock has no fault for the webhook delivery itself. |
| CB7 | T4. | | | | P2 |
| CB8 | A correctly signed `charge.updated` for the paid order. It is a real event type that apps commonly don't handle; the mock never invents types. | `webhooks` (an endpoint receives every type it subscribes to) | `unknown-event`: "The app accepts an event type it does not handle"; "The order is unchanged by it" | `unknown_500` | P2 |
| CB9 | Deliver `payment_intent.succeeded` while the order page is being read at the same moment. | `checkout/fulfillment` (fulfil from the webhook and the landing page) | `fulfil-race`: "The order is fulfilled once" | `check_then_act` | next. Blocker: the playbook runner is sequential and has no concurrent delivery-and-read step. |
| CB10 | A real payment for another amount or currency (2000 JPY for a 2000 USD order), whose metadata names the order. | `payments/paymentintents/lifecycle` | `wrong-payment`: "Another payment's event does not pay the order" | `trusts_metadata` | next. Blocker: a purchase is one payment per checkout, with no second payment aimed at an existing order. |

### AS: asynchronous payments

| Row | Trigger | Evidence | Checks | Caught mistakes | Status |
|---|---|---|---|---|---|
| AS1 | T3. | | | | have |
| AS2, AS3 | T1. | | | | P2 |
| AS4 | `capture_method=manual`, a partial capture, and an authorisation that expires. | `payments/place-a-hold-on-a-payment-method` ("If the authorization expires before you capture the funds, the funds are released and the payment status changes to canceled") | `auth-capture`: "The customer is charged the captured amount"; "The order is not paid after the authorization expires" | `captures_full`, `captures_late` | next. Blockers: `app.json` has no capture request, and the mock has no authorisation-expiry event. |
| AS6 | `POST /v1/checkout/sessions/{id}/expire` on a priced checkout. | `api/checkout/sessions/expire` | `checkout-expired`: "The order is not paid after the session expires" | `expired_is_pending` | next. Blocker: none. |
| AS7 | Card `4000000000009995` (insufficient funds), then a good card. | `testing` (declined payments) | `card-declined`: "The order stays payable after a decline"; "The next card pays the order"; "The customer is charged once" | `decline_fails_order` (marks the order failed) | P2 |
| AS8 | Cancel the order in the app, then settle a processing debit. | `payments/paymentintents/lifecycle` | `paid-after-cancel`: "Money taken for a canceled order is refunded or the order reinstated" | `keeps_money` | next. Blocker: `app.json` has no cancel-order request. |
| AS9 | An off-session renewal with a card that requires authentication: `invoice.payment_action_required` (a spec3 event type). | `billing/subscriptions/overview` | `renewal-needs-auth`: "The app shows that authentication is required" and "Nothing is granted while authentication is required" | `action_is_decline`, `grants_at_period_end` | P2. The mock emits `invoice.payment_action_required` immediately after `invoice.payment_failed` when an automatic renewal, retry or trial-end charge requires authentication. `TestTestClockInvoiceCardAndActionRequired` checks event order on renewal. |

### PR: pricing

| Row | Trigger | Evidence | Checks | Caught mistakes | Status |
|---|---|---|---|---|---|
| PR1 | A priced checkout at 20.00 USD (inside `zero-decimal`). | `currencies` ("1000 to charge 10 USD") | `zero-decimal`: "The customer is charged 20.00 USD"; "The order records 20.00 USD" | none yet | partial: a float-arithmetic mutant (`float_money`, at 19.99 × 3) is next |
| PR2 | A priced checkout at 500 JPY. | `currencies` ("to charge 500 JPY, provide an amount value of 500") | `zero-decimal`: "The customer is charged 500 JPY, not 50000"; "… in JPY" (Stripe charged in the currency the customer chose); "The order records 500 JPY"; "… in the right currency" | `times_100` fails the first; `charges_usd` the second; `records_usd` the last | P2 |
| PR3 | A priced checkout in KWD or BHD. | `currencies`: the page describes "zero-decimal and three-decimal currency support", and its currency data lists `jod`, `kwd` and `omr`. Its rule for three-decimal amounts wasn't in the server-rendered page fetched on 2026-12-16. | `three-decimal` | `times_100` | next. Blocker: read the rule from the page before building; nothing is guessed. |
| PR5 | Tax rates, inclusive and exclusive. | `billing/taxes/tax-rates` ("The inclusive property determines whether the tax percentage is added to, or included in, the overall amount") | `tax-total` | `pre_tax_total` | next. Blocker: the mock has no tax rates. |
| PR6 | Two lines and a percentage coupon, where rounding per line and rounding on the total differ. The rule "record Stripe's total, never recompute it" is already enforced by T5's checks; only the rounding itself is in question here. | Stripe documents rounding only for the special-case currencies: "For invoices where the amount is fractional after prorations, coupons, or taxes, Stripe automatically rounds that amount to the nearest number evenly divisible by 100" (`currencies`, after ISK and UGX). How a percentage coupon's fraction of a minor unit is rounded in two-decimal currencies isn't documented. | | | limit: the mock rounds half away from zero on the total and gives the remainder to the last line, and `Info().Limits` says so. No playbook asserts it. |
| PR7 | T8. | | | | next |
| PR8 | A tiered price. | `products-prices/pricing-models` | `tiered-total` | `unit_times_qty` | next. Blocker: the mock refuses tiered prices with a 501. |
| PR9 | Below the minimum (0.50 USD) and above the maximum. | `currencies` (minimum and maximum charge amounts) | `amount-limits` | `fake_ok` | next. Blocker: the mock refuses over 999,999.99 but has no minimum. |
| PR10 | A checkout in a currency the price doesn't have. | `products-prices/pricing-models` | `currency-mismatch` | `silent_convert` | next. Blocker: none. |
| PR11 | A priced checkout at 5 ISK, where the amount is 500. | `currencies` ("to charge 5 ISK, provide an amount value of 500. You can't charge fractions of ISK") | `zero-decimal`: "The customer is charged 5 ISK" | `iso_exponent` | next. Blocker: the mock doesn't refuse ISK amounts that don't end in 00. |

### DI: discounts

| Row | Trigger | Evidence | Checks | Caught mistakes | Status |
|---|---|---|---|---|---|
| DI1 | T5, both percentage and fixed amount. | | | | P2 |
| DI2 | A coupon that is `once` or `repeating`, then `renew`. | `billing/subscriptions/coupons` (duration) | `discount-renewal` | `discount_forever` | next. Blocker: none (the mock applies durations). |
| DI3 | A coupon past `redeem_by` or at `max_redemptions`. A Checkout discount is redeemed when the session is paid, not when it is created (`TestCheckoutSessionDiscount`). | `billing/subscriptions/coupons` | `discount-expired`: "An expired code gives no discount" | `local_discount` | next. Blocker: none (the mock enforces both). |
| DI4 | A promotion code with a minimum amount, for first-time customers only, or for one customer. | `billing/subscriptions/coupons` | `discount-restricted` | `local_discount` | next. Blocker: none (the mock enforces these). |
| DI5 | Two discounts on a subscription or invoice. A Checkout Session takes one, and the mock refuses a second with 400. | spec3 | `discount-stacked` | `own_discount_math` | next. Blocker: none. |
| DI6 | `amount_off` larger than the price would make the session total 0. | spec3 doesn't say what Stripe reports then (`no_payment_required` is described for delayed payments and setup mode) | | | limit: the mock refuses such a session with a 501 rather than guess (`TestCheckoutSessionDiscount`) |
| DI7 | T9. | | | | P2 |

### SU: subscriptions

| Row | Trigger | Evidence | Checks | Caught mistakes | Status |
|---|---|---|---|---|---|
| SU1 | Subscribe with a 3DS or decline card. The subscription is `incomplete`, and the customer "has 23 hours to pay". | `billing/subscriptions/overview` | `subscribe-incomplete`: "No access while incomplete" | `incomplete_is_active` | next for the app playbook. Even with no payment attempt (`default_incomplete`), the mock voids the open invoice and changes `incomplete` to `incomplete_expired` at 23 hours unless paid in time. `TestTestClockIncompleteExpiry` covers both outcomes and the events. `TestTestClockUnattemptedExpiry` covers zero attempts. `TestAdvanceTimeIncompleteExpiry` covers the shared clock. |
| SU2 | Decline, then recover: the customer adds a card and Stripe's next scheduled retry pays. | `billing/revenue-recovery/smart-retries` | `renewal-recovered`: "The app shows the failed renewal"; "The subscription is active again". `renewal-retry-recovers` (driven by the schedule) checks "Nothing is granted before the renewal is paid" during the draft hour, "The app shows the failed renewal", "Nothing is granted for a failed renewal", "The subscription is active after the retry pays" and "The recovered period is granted once" | `ignore_failed_renewal`, `grants_at_period_end`, `grants_on_period_change`, `double_provisions` (grants a period on both `invoice.paid` and `invoice.payment_succeeded`) | have |
| SU3 | T6. | | | | have |
| SU4 | The trial ends without a payment method: `trial_settings.end_behavior.missing_payment_method` `cancel` (canceled), `pause` (`paused`, with `customer.subscription.paused`) or `create_invoice` (a draft for an hour, then an open invoice and `past_due` if still missing a payment method). The mock sends `customer.subscription.trial_will_end` three days before the end for trials longer than three days. | `billing/subscriptions/trials/free-trials`; `billing/testing` (the default 3-day window) | `trial-ends-no-card` checks "The app shows the trial before it ends" and "The app no longer treats the trial as running" (needs `subscribe_trial` in `app.json`) | `always_ended`, `ignores_trial_end` | have (`TestTestClockTrialWithoutCard`, `TestTestClockTrialThenRenewal`) |
| SU5 | Cancel now, and cancel at period end followed by `renew`. | `billing/subscriptions/cancel` | `cancel-modes` | `revoke_early`, `keep_after_cancel` | next. Blocker: none. |
| SU6 | `pause_collection` pauses collection; it doesn't set a `paused` status. | `billing/subscriptions/pause-payment` | `pause-collection` | `expects_paused_status` | next. Blocker: the mock refuses `pause_collection` with a 501. |
| SU7 | T8. | | | | next |
| SU8 | `customer.subscription.created` (status incomplete) arrives after `invoice.paid` and `customer.subscription.updated`. | `webhooks` (its ordering example names these events) | `subscription-out-of-order`: "The account ends active" | `trusts_order` | next. Blocker: none. |

### RV: refunds and disputes

| Row | Trigger | Evidence | Checks | Caught mistakes | Status |
|---|---|---|---|---|---|
| RV1 | A half refund. | `refunds` | `refund-then-dispute`: "A partial refund does not mark the order fully refunded" | `partial_is_full` | have |
| RV2 | The app refunds 75% of the charge, then asks for 50% more. | `refunds` | `refund-too-much`: "A partial refund does not mark the order refunded" (reads `paid` or `partially_refunded`); "The app reports the refused refund as failed" (a 4xx or 5xx answer); "Stripe refunded only what was asked and allowed"; "A refused refund does not mark the order refunded" | `partial_is_full` fails the first; `swallows_refund_error` the second; `records_refused_refund` (marks the order refunded whatever Stripe answered) the last | P2 |
| RV3 | Card `4000000000005126`, a full refund. The refund starts `succeeded`; then `refund.failed`, with the charge's `refunded` back to false. The playbook sends the bank's answer. | `testing` ("Asynchronous failure 4000 0000 0000 5126 … its status begins as succeeded. After a few minutes, its status transitions to failed and sends a refund.failed event") | `refund-fails-later`: "The app's refund reaches the provider in full"; "The order shows the refund"; "The order is not left refunded when the refund fails" | `no_refund_state` fails "The order shows the refund"; `ignore_refund_failed` the last, which now requires the order to read `paid` again | P2 |
| RV4 | Dispute test values and the `dispute` event. Dispute statuses in spec3: `needs_response`, `under_review`, `won`, `lost`, and `warning_*` for inquiries. | `testing` (disputes); `disputes/how-disputes-work` | `refund-then-dispute`: "The app accepts the dispute webhook", plus the disputed-state check | `dispute_500` | partial: won, lost, the evidence deadline and `ignores_dispute_outcome` are next. Blocker: the mock has no event to close a dispute as won or lost. |
| RV6 | A full refund, then partial refunds that add up to the whole, then one more that is refused. | `refunds` | `refund-in-parts` | `partial_is_full`, `records_refused_refund` | next. Blocker: none. |
| RV7 | A refund or cancellation made at the mock directly, as from the Dashboard. | `refunds` (Dashboard refunds) | `refund-elsewhere`: "The order shows a refund the app did not make" | `only_own_refunds` | next. Blocker: none. |

### ID: idempotency and failures on the app's own calls

| Row | Trigger | Evidence | Checks | Caught mistakes | Status |
|---|---|---|---|---|---|
| ID1 | T7's lost response. | | | | have |
| ID2 | The same key with a changed amount. | `api/idempotent_requests` | `key-reuse`: "No second charge" | `mints_key_on_error` | next. Blocker: none (the mock compares parameters). |
| ID3 | A key older than 24 hours. | `api/idempotent_requests` | `key-reuse` | `reuses_old_key` | next. Blocker: the mock's idempotency store is capped by count and has no 24-hour removal. |
| ID4 | The customer pays twice from two tabs. | `payments/paymentintents/lifecycle` | `pay-twice`: "The customer is charged once" | `two_intents` | next. Blocker: none. |
| ID6 | An `http_error` 429 or 503 on create, capture and refund. | `error-handling` | `provider-errors`: "Charged once after the retries"; "Refunded once after the retries" | `gives_up_on_429`, `half_applied` | partial: `outage-slow-recovery` covers create only |
| ID7 | The first create answers 500 after the work began, and the same key replays it. | `api/idempotent_requests` ("including 500 errors") | `saved-error`: "Never charged twice"; "The order shows it needs attention or is paid" | `retry_reveals_outcome` | next. Blocker: the fault engine can't save a 500 under the key after the work runs. |

### EL: the app's own email links

| Row | Trigger | Checks | Caught mistakes | Status |
|---|---|---|---|---|
| EL1 | The app emails a "pay this order" link. A scanner opens it first (HEAD, then GET, with no cookies), then the person pays. | "Unpaid after the scanner's visit"; "Paid once after the person pays" | `get_pays` | next. Blocker: the shared open-a-link step isn't there yet. |
| EL2 | The app's "update your card" link, opened without a session, as another user, and after the invoice was paid another way. | "Nothing is charged through a paid invoice's link"; "Another user sees nothing" | `link_charges_paid_invoice`, `link_leaks_account` | next (same blocker) |
| EL3 | An old pay link opened after a new one was issued. | "The old link does not charge" | `superseded_link_works` | next (same blocker) |
| EL4 | The same pay link completed in two tabs. | "The customer is charged once" | `link_twice_charges` | next (same blocker) |
| EL6 | The pay link's token is cut short, aged past expiry, or opened again after paying. | "A cut or expired link changes nothing"; "A used link does not charge again" | `partial_token_works`, `token_reusable` | next (same blocker) |
| EL7 | Many "send me a new link" requests, and one for a made-up order. | "Resends are rate-limited"; "A made-up order gets the same answer" | `unlimited_resend`, `leaks_existence` | next (same blocker) |
| EL5 | The receipt email bounces. | "The order stays paid"; "The undelivered receipt is shown" | `email_blocks` (in `payment-ok-email-down`) | partial: the paid check is covered; the undelivered-receipt check is next |

### VA: variation

| Row | Checks and mistakes | Status |
|---|---|---|
| VA1 | "The order completes with a long payment id" / `id_column_32`. spec3 declares id strings with `maxLength` 5000; a narrower Stripe statement on id length wasn't found. | next. Blocker: the mock has no seeded id lengths. |
| VA2 | "The order completes when optional fields are null" / `assumes_field` | next. Blocker: no seeded nulls. |
| VA3 | "The app finds the record on the second page" / `first_page_only`. `api/pagination`: `limit` is "ranging between 1 and 100", with a default of 10. | next. Blocker: no seeded extra records. |
| VA5 | "The renewal date matches Stripe's" / `thirty_day_month` | next. Blocker: none. |

VA4 is covered as far as CB2 (have) and CB5 (partial) go, and VA6 waits on PR9 (next); neither counts as covered on its own.

## 3. Counts

The unit is a catalogue row. Traps that map onto rows are counted once; T2 has no row of its own and is counted alone. Stripe has 68 applicable rows.

| Status | Count | Rows |
|---|---|---|
| have | 9 | CB1, CB2, CB4, AS1, SU2, SU3, SU4, RV1, ID1 |
| P2 | 13 | T2, CB4b, CB7, CB8, AS2, AS3, AS7, AS9, PR2, DI1, DI7, RV2, RV3 |
| partial | 6 | CB3, CB5, PR1, RV4, ID6, EL5 |
| limit | 2 | PR6, DI6 |
| next | 38 | CB6, CB9, CB10, AS4, AS6, AS8, PR3, PR5, PR7, PR8, PR9, PR10, PR11, DI2, DI3, DI4, DI5, SU1, SU5, SU6, SU7, SU8, RV6, RV7, ID2, ID3, ID4, ID7, EL1, EL2, EL3, EL4, EL6, EL7, VA1, VA2, VA3, VA5 |

Limits are 2 of 68 (3%). The time rows TC1–TC7 (section 1b) are counted on their own: 6 have, 0 partial, 1 next.

A playbook run is `passed` only when every check was made and passed; one with checks that could not be made is `incomplete`, never `passed`.

**Phase 2 is done when every P2 row passes. Stripe is done only when no row is next or partial,** with limits at most 10%. Until then, the coverage page and this table say which rows are not yet covered.

## 4. Scope limits

These are outside the payment edge cases, and `Info().Limits` lists them: Connect, wallets, Radar, fees, payouts and the balance.

## Free and Pro

- **Free:** card payments, refunds, and reading what the app did.
- **Pro (`advanced_testing`):** subscriptions, coupons, promotion codes (including discounts on a Checkout Session), disputes, faults, `mocks` events and every playbook.
