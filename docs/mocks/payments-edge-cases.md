# Payment gateways: edge cases every client must handle

Status: requirements, 2026-12-16. This is the cross-gateway catalogue that the payment mocks (`internal/mocks/stripe*.go`, `paypal.go`, `paddle.go`, `square.go`, `adyen.go`, `mollie.go`, `braintree.go`) and their playbooks (`internal/mocks/playbook*.go`) are built and judged against. It applies `.claude/rules/mocks.md`. The per-gateway contracts (`docs/mocks/<gateway>-coverage.md`) map each row onto that gateway's API, and add that gateway's own traps **first**.

## The question every row answers

*Would an app that passes every playbook here survive real production payment traffic without assuming anything?*

A row is covered only when all five of the following hold. Every playbook check also asserts, where it applies, these **money and fulfilment invariants** against what the gateway mock independently recorded: order status, currency, the amount recorded and the amount the gateway charged (equal), the amount refunded, how many times the order was fulfilled (once at most), and whether access was granted.

1. **A trigger** makes it happen on demand. The trigger is one of:
   - a published test value (card, IBAN, amount);
   - a `mocks` event;
   - a `mocks` fault;
   - a step inside a playbook.
2. **Evidence:** the gateway's public documentation for the behaviour, linked in that gateway's contract. Nothing is guessed and nothing is reverse-engineered. What the docs don't settle goes in **Known limits**.
3. **A state assertion:** a playbook drives the app (`.agnt/mocks/app.json`) through the case and asserts the **app's final state**:
   - the order or account status the app reports;
   - the amount it charged, which must equal the gateway's computed total;
   - what it refunded;
   - that it charged at most once;
   - that it accepted the webhooks.
   
   Checking that the app "made the right calls" is not enough.
4. **A caught mistake:** a deliberately buggy variant of the test shop (`internal/mocks/shop_test.go`) makes that row's mistake, and the playbook fails it in the check that names it. This is the mutation test for client behaviour.
5. **Docs:** the coverage page says how to trigger the case and what a correct client does.

Malformed requests only need a loud 4xx (see the rule). Correctness beats performance: every cap fails loudly.

## Per-gateway columns

**S** Stripe · **Pd** Paddle Billing · **PP** PayPal (Orders v2) · **Sq** Square · **Ad** Adyen (Checkout v72) · **Mo** Mollie · **Bt** Braintree (GraphQL).

Each cell means:
- ✓ the case applies, and the gateway's contract maps it;
- — it does not apply to that gateway;
- ? a hypothesis that the gateway's contract must confirm or drop from that gateway's docs.

## CB: callbacks (webhooks) that can't be trusted to arrive, once, in order

| ID | Edge case | A correct client must | State the playbook asserts | Trigger | S | Pd | PP | Sq | Ad | Mo | Bt |
|---|---|---|---|---|---|---|---|---|---|---|---|
| CB1 | **The webhook never arrives.** The customer pays and the event is lost. | Find out by reading the payment from the API (on the order page, in a reconcile job), and never wait forever. | The order ends paid without any webhook, charged once. | Playbook holds every event (exists: `webhook-never`). | ✓ | ✓ | ✓ | ✓ | ? | ✓ | ? |
| CB2 | **The webhook arrives after the customer returns.** | Show "processing", not failed. Complete the order when the webhook lands. | Not failed while waiting; paid after delivery. | Playbook holds, then delivers (exists: `webhook-late`). | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ? |
| CB3 | **The redirect or client-side result says success, but the payment isn't final.** | Never fulfil on the return URL or the browser callback. Fulfil only on a verified webhook or an API read showing a final state. | The order is not paid after the return until the gateway says so. | Playbook returns the customer while the payment is still `processing` or `pending`. | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| CB4 | **The same event is delivered twice** (at-least-once delivery). | Dedupe on the event id, or make handling idempotent. | One shipment, credits added once, one receipt. | Playbook sends every event twice (exists: `webhook-duplicate`). | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| CB4b | **Two different events for one occurrence:** a new event id, the same object and the same type. | Dedupe on the object and the transition too, not on the event id alone, or make the business effect idempotent. | One shipment. | Playbook re-sends the event under a new event id. | ✓ | ? | ? | ? | ? | — | ? |
| CB5 | **Events arrive out of order.** | Never let an older event overwrite a newer state. Re-read the object when in doubt. | Ends in the newest state (paid, or refunded after paid). | Playbook delivers newest first (exists: `webhook-out-of-order`). | ✓ | ✓ | ✓ | ✓ | ✓ | — | ? |
| CB6 | **The app answers non-2xx, or too slowly, and the gateway retries** on its documented schedule, compressed in time and labelled as compressed. | Store the event, answer 2xx quickly, then process; handle the retry as a duplicate. | Paid once after the retry succeeds; nothing half-applied by the failed attempt. | Playbook makes the first delivery fail (connection dropped before the app's answer is read), then the mock retries. | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ? |
| CB7 | **A forged, stale or tampered webhook** (where the gateway signs). | Verify the signature over the raw body and its age; refuse what fails with a 4xx. **Positive control:** the real, signed webhook is still accepted. | State unchanged by the forgeries; paid after the real one. | Playbook posts a payload with a wrong signature, an old timestamp, and a signature over a different body, then the real payment happens. | ✓ | ✓ | ✓ | ✓ | ✓ | — | ✓ |
| CB7b | **An id-only webhook whose body can't be trusted** (where the gateway doesn't sign). | Fetch the object by id and act on what the API says, never on the body. | State follows the API, not the posted body. | Playbook posts the id of an unpaid payment with a body that claims it is paid. | — | — | — | — | — | ✓ | — |
| CB10 | **A validly signed event that isn't about this order:** a different amount, currency, customer or livemode. | Check the object against the order (amount, currency, the order reference in metadata) before fulfilling. | The order is not paid by another payment's event. | Playbook makes a real, smaller payment whose metadata names the order. | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| CB8 | **An event type the app doesn't handle** (gateways add types). | Answer 2xx and ignore it. Don't crash or 500. | The app accepts it; the order is unchanged. | Playbook sends a real, signed event of a type the app has no handler for. | ✓ | ✓ | ✓ | ✓ | ✓ | — | ? |
| CB9 | **The webhook and the return page (or a reconcile job) confirm the same payment at the same moment.** | Fulfil under a lock or a unique constraint keyed on the payment. | One shipment, one receipt, credits once. | Playbook delivers the event and reads the order page concurrently, repeated with the seed's timing. | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |

## AS: asynchronous and multi-step payments

| ID | Edge case | A correct client must | State asserted | Trigger | S | Pd | PP | Sq | Ad | Mo | Bt |
|---|---|---|---|---|---|---|---|---|---|---|---|
| AS1 | **Customer authentication** (3-D Secure, bank redirect) is required, then **abandoned**. | Leave the order unpaid and let the customer retry with another method. | Unpaid after abandonment; paid once after the retry. | Published 3DS test card (exists: `3ds-abandoned`). | ✓ | ? | ✓ | ? | ✓ | ✓ | ? |
| AS2 | **Delayed settlement succeeds:** processing or pending, then succeeded (bank debit, iDEAL pending). | Show processing, and fulfil only on success. | Not paid while processing; paid after. | Published delayed-success test value. | ✓ | ? | — | ? | ? | ✓ | ✓ |
| AS3 | **Delayed settlement fails days later.** | Don't ship on processing. Mark the order failed and notify. | Ends failed or unpaid, never paid, and nothing shipped. | Published delayed-failure test value. | ✓ | ? | — | ? | ? | ✓ | ✓ |
| AS4 | **Authorise, then capture.** The capture is partial, or the authorisation **expires** before capture. | Capture what ships. On expiry, don't ship, and re-authorise or cancel. | Charged = captured amount. Expired: not paid. | Manual-capture flow; a clock event expires the authorisation. | ✓ | — | ✓ | ✓ | ✓ | ✓ | ✓ |
| AS5 | **Capture itself is asynchronous or pending** (PayPal PENDING, Adyen modification). | Treat the capture as pending until its own webhook. | Not paid until the capture completes. | Published test value or event. | — | — | ✓ | — | ✓ | — | ? |
| AS6 | **The checkout session expires unpaid.** | Release the reserved stock, and mark the order abandoned. | Ends unpaid and abandoned; no charge. | Clock event or expire call. | ✓ | ✓ | ✓ | ? | ✓ | ✓ | — |
| AS7 | **Decline** with a reason (insufficient funds, lost card, CVC). | Show a retryable error and keep the order unpaid. | Unpaid, no charge, order still payable. | Published decline test cards. | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| AS8 | **A payment succeeds after the app canceled the order** or released its stock (a late settlement, a second tab). | Refund it or reinstate the order; never keep the money silently. | Either paid and reinstated, or refunded in full; never canceled with money taken. | Playbook cancels the order in the app, then settles the payment. | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| AS9 | **An off-session charge needs the customer** (a saved card asks for authentication on renewal or a merchant-initiated charge). | Tell the customer and bring them back on-session; don't treat it as a hard decline or as paid. | Not paid, not canceled; the customer is asked to authenticate; paid after they do. | Published card that requires authentication off-session. | ✓ | ? | — | ? | ✓ | ? | ? |

## PR: pricing the app has to get exactly right

| ID | Edge case | A correct client must | State asserted | Trigger | S | Pd | PP | Sq | Ad | Mo | Bt |
|---|---|---|---|---|---|---|---|---|---|---|---|
| PR1 | **Minor units.** Amounts are integers in the currency's minor unit, not decimals or floats. | Send minor units. Use no float arithmetic on money. | Charged = expected minor units. | Checkout in a 2-decimal currency at a price that floats round wrong (19.99 × 3). | ✓ | ✓ | — | ✓ | ✓ | — | — |
| PR2 | **Zero-decimal currency** (JPY, KRW and others): ¥500 is `500`, not `50000`. | Look up the currency's exponent. Never multiply by 100 blindly. | Charged = ¥500. | Checkout in JPY. | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| PR3 | **Three-decimal currency** (BHD, JOD, KWD, OMR, TND), where the gateway supports it. | Use the gateway's documented exponent and rounding. | Charged = expected. | Checkout in KWD or BHD where supported. | ✓ | ? | ? | ? | ✓ | ? | ? |
| PR11 | **Special-case currencies** whose API representation differs from their real exponent (Stripe: ISK and UGX are written as two-decimal with `00`). | Use the gateway's table, not ISO 4217's. | Charged = expected; fractions refused. | Checkout in ISK. | ✓ | ? | ? | ? | ? | ? | ? |
| PR4 | **Decimal-string amounts** (PayPal `"20.00"`, Mollie `"10.00"`) with currency precision rules. | Format exactly, with the right number of decimals per currency. | Accepted; charged = expected. | Checkout in USD and JPY. | — | — | ✓ | — | — | ✓ | ✓ |
| PR5 | **Tax exclusive versus inclusive.** | Charge and record the gateway's total, not the app's pre-tax price. | Recorded total = gateway total. | Price with an exclusive and an inclusive tax rate. | ✓ | ✓ | — | ? | — | — | — |
| PR6 | **Rounding per line versus per total.** Quantities × unit price with a percentage tax or discount. | Record what the gateway computed. Never recompute. | Recorded total = gateway total to the minor unit. | Price and discount chosen so the two roundings differ by one minor unit. | ✓ | ✓ | — | ? | — | — | — |
| PR7 | **Proration on a plan change** mid-period (upgrade charges now, downgrade credits). | Preview with the gateway, show that amount, and record what was invoiced. | Recorded charge = gateway invoice; plan switched. | Subscription change mid-period. | ✓ | ✓ | — | ? | — | — | ? |
| PR8 | **Tiered and volume pricing.** | Let the gateway compute. Don't hard-code unit × quantity. | Recorded total = gateway total. | Tiered price, quantity across a tier boundary. | ✓ | ? | — | — | — | — | — |
| PR9 | **Minimum and maximum charge amounts.** | Refuse or merge orders below the minimum and split or refuse ones above the maximum before calling the gateway; handle the gateway's refusal. | Unpaid with a clear error; no charge. | One amount below the documented minimum, one above the documented maximum. | ✓ | ? | ? | ? | ? | ✓ | ? |
| PR10 | **Currency mismatch** (price currency ≠ customer or location currency). | Surface the mismatch; don't silently convert. | Unpaid, clear error. | Checkout in a currency the price or location doesn't support. | ✓ | ? | — | ✓ | ? | — | ? |

## DI: discounts

| ID | Edge case | A correct client must | State asserted | Trigger | S | Pd | PP | Sq | Ad | Mo | Bt |
|---|---|---|---|---|---|---|---|---|---|---|---|
| DI1 | **Percentage and fixed-amount discounts.** | Charge the gateway's discounted total. | Recorded total = gateway `amount_total`. | Coupon `percent_off` / `amount_off`. | ✓ | ✓ | — | ? | — | — | — |
| DI2 | **Duration: once, repeating, forever.** | Expect the second invoice at full price after `once`, and after N months for `repeating`. | Renewal amount = gateway invoice. | Coupon plus renew event. | ✓ | ✓ | — | — | — | — | — |
| DI3 | **Expired, or redeemed to its limit** (`redeem_by`, `max_redemptions`). | Show the refusal, keep the order unpaid or full price, and don't apply the discount locally. | No discount applied; customer told. | Coupon past `redeem_by`, or at its limit. | ✓ | ✓ | — | — | — | — | — |
| DI4 | **Restricted** to some products, a minimum amount, first-time customers, or one customer. | Accept the gateway's refusal or partial application. | Discount only on eligible lines. | Promotion code with restrictions. | ✓ | ? | — | — | — | — | — |
| DI5 | **Stacking order** (several discounts) and **discount before or after tax.** | Record the gateway's total. | Recorded total = gateway total. | Two discounts plus a tax rate. | ✓ | ? | — | — | — | — | — |
| DI6 | **A discount larger than the subtotal.** | Never send a negative or zero charge it can't handle; the gateway clamps at 0. | Total 0 handled (order complete, no charge) or refused cleanly. | `amount_off` > price. | ✓ | ? | — | — | — | — | — |
| DI7 | **Coupon versus promotion code** (customer-facing codes map to coupons). | Look up the code through the gateway; never trust a code string the app parsed itself. | Discount applied only for a valid code. | Inactive promotion code that wraps a valid coupon. | ✓ | — | — | — | — | — | — |

## SU: subscription lifecycle

| ID | Edge case | A correct client must | State asserted | Trigger | S | Pd | PP | Sq | Ad | Mo | Bt |
|---|---|---|---|---|---|---|---|---|---|---|---|
| SU1 | **First payment needs action or fails** (subscription `incomplete`, expiring after the documented window). | Don't grant access until active. | Account not active; no access granted. | 3DS or decline test card on subscribe. | ✓ | ✓ | — | — | — | ? | ? |
| SU2 | **Renewal fails, then recovers** (dunning). | Show `past_due`, keep or limit access as the app's policy says, then restore it. | past_due → active. | Exists: `renewal-recovered`. | ✓ | ✓ | — | ? | — | ? | ? |
| SU3 | **Renewal fails and retries run out**, ending canceled or unpaid as configured. | Revoke access. | Account ends canceled or unpaid; access revoked. | Renew event with retries exhausted. | ✓ | ✓ | — | ? | — | ? | ? |
| SU4 | **The trial ends** with or without a payment method. | Without one: don't charge and pause or cancel, as configured. With one: charge the first period. | Matches the configured behaviour. | Trial end event. | ✓ | ✓ | — | — | — | — | ? |
| SU5 | **Cancel now versus at period end.** | Keep access until `current_period_end` for cancel-at-period-end; revoke immediately for cancel-now. | Access matches the mode. | App cancels; clock event. | ✓ | ✓ | — | ? | — | ? | ? |
| SU6 | **Pause or resume collection.** | Stop expecting payments while paused. | Account paused; no renewal charge. | Pause call. | ✓ | ✓ | — | ? | — | — | — |
| SU7 | **Plan upgrade or downgrade** (see PR7) and **quantity change.** | Switch the entitlement when the gateway confirms, not on the request. | Plan = gateway plan. | Update call plus webhook. | ✓ | ✓ | — | ? | — | — | ? |
| SU8 | **Subscription events out of order** (`created`, `updated`, `invoice.paid` in any order). | Converge on the latest state. | Account active once paid. | Playbook reorders events. | ✓ | ✓ | — | ? | — | — | ? |

## RV: money moving backwards

| ID | Edge case | A correct client must | State asserted | Trigger | S | Pd | PP | Sq | Ad | Mo | Bt |
|---|---|---|---|---|---|---|---|---|---|---|---|
| RV1 | **Partial refund.** | Record the amount; the order is not fully refunded. | Partially refunded; refunded = amount. | Exists: `refund-then-dispute` (part 1). | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| RV2 | **Refund over the remaining amount.** | Show the gateway's refusal and don't record it. | Refunded total unchanged. | App refunds more than remains. | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| RV3 | **A refund that fails after it was accepted.** | Revert the refund state and alert. | Ends not refunded, with a failure noted. | Published async refund-failure test card. | ✓ | ? | ? | ? | ✓ | ? | ? |
| RV4 | **A dispute** opens (with an evidence deadline), then is won or lost; an inquiry or warning comes first; a dispute after a partial refund. | Freeze fulfilment, record the dispute and its deadline, and act on the outcome. | Disputed; then paid again after won, or lost (money gone) after lost. Separate checks for open, won and lost. | Exists: `refund-then-dispute`; dispute test values; `mocks` event. | ✓ | ? | ✓ | ✓ | ✓ | ✓ | ✓ |
| RV6 | **A full refund**, and **several partial refunds that add up to the whole** followed by one more that is refused. | Track the refunded total; full means refunded, partial means partially. | Refunded total = gateway's; state matches. | App refunds in parts. | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| RV7 | **A change made outside the app:** a refund or cancellation from the gateway's dashboard or customer portal. | Converge on the gateway's state from the webhook or a reconcile read; never assume only the app makes changes. | Order refunded or subscription canceled, with no app API call involved. | Playbook refunds or cancels at the mock directly. | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| RV5 | **Void before settlement versus refund after** (Braintree, auth-only). | Void unsettled payments; refund settled ones. | Correct operation, final state cancelled or refunded. | Refund an unsettled transaction. | — | — | ? | ✓ | ✓ | — | ✓ |

## ID: idempotency and lost responses (never charge twice)

| ID | Edge case | A correct client must | State asserted | Trigger | S | Pd | PP | Sq | Ad | Mo | Bt |
|---|---|---|---|---|---|---|---|---|---|---|---|
| ID1 | **Lost response on create.** The gateway did the work but the reply never arrived. | Retry with the **same** idempotency key. | Charged once; order paid. | Exists: `charge-timeout-retry` (`lost_response` fault). | ✓ | — | ✓ | ✓ | ✓ | ? | — |
| ID2 | **Same key, different parameters.** | Treat the gateway's refusal as a bug signal; never mint a new key to get around it. | No second charge. | Retry with a changed amount under the same key. | ✓ | — | ? | ✓ | ? | — | — |
| ID3 | **A key reused after it expired** (Stripe 24 h). | Never reuse keys across days for new operations. | No duplicate charge from a stale key. | Clock jump past expiry. | ✓ | — | ? | ? | ? | — | — |
| ID4 | **The customer double-clicks pay, or completes in two tabs.** | Create one payment per order and refuse the second. | Charged once. | Playbook calls checkout or complete twice concurrently. | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| ID5 | **Gateway without idempotency keys:** a lost response. | Look the payment up (by metadata or reference) before retrying. | Charged once. | `lost_response` fault. | — | ✓ | — | — | — | ? | ✓ |
| ID6 | **The gateway answers 429 or 5xx** on the app's own critical calls: create, capture, refund, the renewal read. | Retry with backoff and the same key; never half-apply. | Charged, captured or refunded exactly once after the retries succeed; nothing recorded on a failed call. | `http_error` fault on that operation. | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| ID7 | **A saved error replayed under the same key** (Stripe saves the first response, including a 500). | Don't assume a retry with the same key reveals the outcome: reconcile by reading the payment before trying anything new. | Paid once or explicitly unresolved; never charged twice. | Playbook makes the first create answer 500 after the work began. | ✓ | — | ? | ? | ? | — | — |

## EL: flows that finish from an email link

These are links **the app itself** emails (its own "pay this order", "update your card" or receipt links), because the app owns what happens when they are opened. A link to a page the gateway hosts (Stripe's `hosted_invoice_url`) is the gateway's problem, not the app's, and is out of scope. They reuse the shared "open a captured link" playbook step (the Postmark work): a scanner opens the link without cookies, HEAD then GET; the user opens it with or without a session, logged in as someone else, or after the session expired.

| ID | Edge case | A correct client must | State asserted | Trigger | S | Pd | PP | Sq | Ad | Mo | Bt |
|---|---|---|---|---|---|---|---|---|---|---|---|
| EL1 | **The app's own "pay this order" link prefetched by a mail scanner.** | A GET must not pay or confirm anything; payment needs a deliberate step. | Unpaid after the scanner visit; paid once after the person pays. | Open-link step as a scanner, then as the user. | ✓ | ✓ | ✓ | ? | — | ✓ | — |
| EL2 | **The app's payment-update link during dunning** opened on another device, without a session, as another user, or after the invoice was paid another way. | Show the current state, and never charge an invoice that is already paid. | Charged once; account active. | Open-link step after a dunning email. | ✓ | ✓ | — | ? | — | — | — |
| EL3 | **An expired or superseded payment link** (a new invoice or session replaced it). | Refuse it and point to the current one. | No charge through the old link. | Open an old link after a new one is issued. | ✓ | ✓ | ✓ | ? | ? | ✓ | — |
| EL4 | **The same link completed in two tabs.** | Charge once. | Charged once. | Open-link step twice concurrently. | ✓ | ✓ | ✓ | ? | ? | ✓ | — |
| EL6 | **The link's token is expired, malformed or truncated** (wrapped by the mail client, or by a tracking redirect such as Postmark's `TrackLinks`), **or reused after success.** | Refuse it with a way forward (a new link); never act on a partial token. | No charge, no state change; a reused token does nothing. | Open-link step with the token cut, aged past expiry, and opened again after paying. | ✓ | ✓ | ✓ | ? | ? | ✓ | — |
| EL7 | **Resend abuse and enumeration:** "send me a new pay link" asked for repeatedly, or for an order or address that does not exist. | Rate-limit resends; answer the same way whether or not the order exists. | No more than the limit of emails; the answers for a real and a made-up order are alike. | Playbook asks for many resends and one for a made-up order. | ✓ | ✓ | ✓ | ? | ? | ✓ | — |
| EL5 | **The receipt email bounces or is suppressed.** | The order stays paid; surface the undelivered receipt. | Paid; receipt marked undelivered. | Email mock bounce (exists: `payment-ok-email-down`, extend). | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |

## VA: seeded "don't assume" variation

Within what each gateway documents, every playbook run varies these by seed. The seed is in the report, so a failure replays.

Each row has a check that fails a named buggy-shop variant, and two replay seeds listed in the gateway's contract once it is built.

| ID | What varies | An app breaks if it assumes | Check and mistake | Evidence needed |
|---|---|---|---|---|
| VA1 | **Id length and shape,** within the documented maximum (Stripe's OpenAPI gives ids `maxLength` 5000). | A fixed id length, or a regex on the id. | "The order completes with a long payment id"; `id_column_32`. | The gateway's statement on id length. |
| VA2 | **Optional fields present, null, or absent,** as the API reference marks them nullable. | Every field is always set. | "The order completes when optional fields are null"; `assumes_field`. | API reference nullability. |
| VA3 | **Pagination:** where the app lists objects (payment methods, invoices, refunds), the mock seeds enough related records that the one the app needs is past the first page at the documented default size. | The first page is everything. | "The app finds the record on the second page"; `first_page_only`. | Pagination docs. |
| VA4 | **Event order and timing** within what the gateway allows (CB2, CB5). | A fixed event order. | Covered by CB2 and CB5. | Webhook docs. |
| VA5 | **Timestamps** near midnight UTC and at month ends (31st, 28/29 February). | Local time, or 30-day months. | "The renewal date matches the gateway's"; `thirty_day_month`. | API reference. |
| VA6 | **Amounts at the edges** that the gateway accepts: its documented minimum, and its documented maximum. | Small round numbers. | Covered by PR9. | Currency docs. |

## Gateway-specific traps (ranked first in each contract)

These come from each provider's integration, going-live and webhook docs. Each is a row in that gateway's contract, with a trigger, a state assertion and a buggy-shop variant. **They are hypotheses until the gateway's contract cites the docs page.**

- **Stripe:**
  - PaymentIntent `requires_action` and `processing` are not paid.
  - Checkout fulfilment comes from `checkout.session.completed` when `payment_status` is `paid` or `no_payment_required` (a 100% discount, a free trial), and from `checkout.session.async_payment_succeeded` when it was `unpaid`.
  - `invoice.payment_failed` and dunning.
  - The proration preview.
  - Coupon versus promotion code.
  - Idempotency key expiry (24 h) and parameter comparison.
- **Paddle Billing** (confirmed against developer.paddle.com in `docs/mocks/paddle-coverage.md` §1, 2026-12-17):
  - The checkout is client-side, so fulfilment must come from the `transaction.completed` webhook.
  - The order of subscription events.
  - Proration on plan changes.
  - Tax-inclusive prices.
  - `past_due` and dunning.
  - Webhook signature (`Paddle-Signature`).
- **PayPal** (the `PENDING` capture confirmed on 2026-12-17 from the `capture_status` enum and `capture_status_details.reason` in PayPal's published Orders v2 spec, `paypal/paypal-rest-api-specifications`, and the `PAYMENT.CAPTURE.PENDING` webhook on developer.paypal.com/api/rest/webhooks/event-names; built as `capture-pending`. The payer returning without approving is built as `return-unpaid`):
  - Create, approve and capture are separate steps.
  - The capture can come back `PENDING`.
  - Webhooks are not IPN.
  - Verify webhooks with the verify-signature API.
  - The payer returns without approving.
- **Adyen:**
  - The result is final only in the webhook.
  - Answer `[accepted]`.
  - HMAC on every notification item, with notifications batched.
  - `AUTHORISATION` with `success=false`.
  - Capture and refund modifications are asynchronous.
- **Mollie** (the first two confirmed against docs.mollie.com on 2026-12-17: `docs/webhooks`, `reference/get-payment`; built as `webhook-id-only` and `payment-expired`):
  - The webhook carries only an id: fetch the status and never trust the body.
  - The statuses are `open`, `pending`, `authorized`, `expired` and `canceled`.
  - There is no signature.
- **Square:**
  - Idempotency keys on every create.
  - Location-scoped resources, and `amount_money` currency must match the location.
  - `APPROVED` versus `COMPLETED`.
- **Braintree:**
  - Settlement states (`submitted_for_settlement`, `settling`, `settled`, `settlement_declined`).
  - Void versus refund before settlement.
  - Webhook signing.

## Free and Pro

- **Free:** basic Stripe: card payments, refunds, and reading what the app did.
- **Pro (`advanced_testing`):** the other gateways; Stripe beyond a plain payment (subscriptions, coupons and promotion codes, disputes); every fault, every `mocks` event and every playbook.

The playbooks in this catalogue are Pro.

## Done when, per gateway

A gateway's contract keeps a count of its rows by status: **have**, **built this phase**, **partial** (built, with named parts still missing), **next** (planned, with the concrete missing capability) and **limit**.

- A phase is done when every row it took on is built and passing.
- **A gateway is done only when no row is next or partial,** every applicable row (✓, or ? confirmed) is covered as defined above or listed in Known limits with the reason, and at most 10% of applicable rows are Known limits. The gateway traps come first. Until then, the coverage page lists the next and partial rows as not yet covered.
- Every row's buggy-shop variant is caught in the check that names it.
- The summit panel, with the rubric anchored on the question at the top, scores a weighted median of at least 9 with every attribute at least 8.
