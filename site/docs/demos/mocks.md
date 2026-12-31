---
id: mocks
title: "Paid once. Packed twice."
description: "A bakery's checkout works with a test card. agnt, standing in for Stripe on your machine, delivers the same webhook again and the shop packs two boxes. Your AI fixes it, and the next payment is packed once."
draft: true
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Paid once. Packed twice.

A checkout can work every time you try it and still go wrong in production.
Stripe's docs warn that an endpoint
["might occasionally receive the same event more than once"](https://docs.stripe.com/webhooks#handle-duplicate-events).
agnt runs stand-ins for Stripe, email and SMS services on your own machine, so
you can go through a whole checkout without an account at any of them, and then
see what your app does when that happens.

{/* DEMO VIDEO: goes here once site/static/video/mocks.webm is published.
<DemoVideo
  src=/video/mocks.webm
  poster="/img/mocks-poster.webp"
  label="Demo: a made-up bakery sells a bread box. A test card pays through agnt's stand-in for Stripe, the kitchen's list shows one box, and the receipt appears in agnt's Outbox. agnt sends the same payment webhook again and the list shows two boxes. The AI adds one line to the webhook code. A new payment, with its webhook also sent twice, stays at one box and one receipt." />
*/}

*Narrated. The bakery and its bug were made for the film.*

**At a glance**

- **Situation:** A shop that packs an order each time Stripe says it is paid.
- **agnt features:** the [`mocks`](../features/mocks.md) block with Stripe and Resend, the card form in the page, the [Outbox](../features/outbox.md), and the `mocks` tool's `redeliver` event (Pro).
- **Result:** One added line. The next payment's webhook arrives twice, and one box is packed.

## What happens

**A payment.** The page loads Stripe.js as usual, and agnt's proxy puts its own
card form in its place. It has a dashed border and says that it is a mock. The
card is Stripe's published test card, `4242 4242 4242 4242`. No money moves. The
shop gets a signed `payment_intent.succeeded` webhook and packs one box.

**The receipt.** The shop sends it through Resend's API. agnt answers in
Resend's place, and the email appears in the Outbox tab.

**The same webhook again.** The AI finds the event in agnt's log and has agnt
send it a second time:

```text
mocks {action: "event", service: "stripe", event: "redeliver", params: {event_id: "evt_..."}}
```

The shop packs a second box and sends a second receipt.

**The fix.** The webhook code now stops when the order is already paid:

```js
if (order.status === 'paid') return;
```

**The same test again.** A new payment, and its webhook is sent twice too. The
order stays at one box and one receipt. The first order still shows its two
boxes: the fix does not repair old orders.

## Limits

- **A mock is not the provider.** Each one answers part of the provider's API,
  listed in [Coverage](../features/mock-coverage.md). Test in the provider's own
  sandbox before you launch. Stripe can also resend an event itself, from the
  Dashboard or with `stripe events resend`.
- **What is free.** The basic Stripe, email and SMS mocks, and the Outbox.
  Sending a webhook again and the [playbooks](../features/mocks.md#playbooks) are
  part of agnt Pro. The `webhook-duplicate` playbook does this whole test in one go.
- The film does not show the SMS mock. Texts sent to it appear in the Outbox as
  the receipt does.

<MadeWithAgnt demo="mocks">

The payment, the signed webhooks, the box counts and the receipts are real, run in an isolated test environment with agnt's Stripe and Resend mocks. The recording stops with an error if the second delivery does not pack a second box, or if the fix does not hold. The AI is a scripted stand-in: it calls agnt's real `mocks` tool and applies one prepared edit to the webhook code.

</MadeWithAgnt>
