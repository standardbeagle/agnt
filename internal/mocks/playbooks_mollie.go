package mocks

import (
	"fmt"
	"net/url"
	"time"
)

// Mollie's own playbooks. Evidence is docs.mollie.com, read 2026-12-17:
// docs/webhooks (the webhook carries only the payment id; fetch the payment
// to learn its status), docs/testing (the test mode checkout sets the
// payment status), reference/get-payment (statuses open, pending, authorized,
// paid, canceled, expired, failed) and docs/ideal (EUR, 15-minute expiry).

func init() {
	playbooks = append(playbooks,
		playbook{PlaybookInfo{"payment-expired", "The customer never finishes paying, and the payment expires",
			"The customer picks iDEAL, goes to the bank and never comes back. Mollie expires the open payment (iDEAL's expiry period is 15 minutes) and calls the webhook.",
			[]string{"payments", "webhook", "checkout", "order"}, "mollie"}, paymentExpired},
		playbook{PlaybookInfo{"webhook-id-only", "A webhook names an unpaid payment",
			"Mollie's webhook carries only the payment's id, and it isn't signed. Someone posts the id of an open, unpaid payment. The app must fetch the payment and act on what the API says.",
			[]string{"payments", "webhook", "checkout", "order"}, "mollie"}, webhookIDOnly},
	)
}

func paymentExpired(r *Run) error {
	p, err := r.buy()
	if err != nil {
		return err
	}
	m := r.pay.mollie()
	var fail string
	r.pay.with(func() {
		switch pay := m.payments[p.id]; {
		case pay == nil:
			fail = "the payment is gone"
		case pay["status"] != "open":
			fail = "the payment is " + str(pay["status"]) + ", not open"
		default:
			m.settle(pay, "expired")
		}
	})
	if fail != "" {
		return fmt.Errorf("%s", fail)
	}
	r.step("the customer never comes back from the bank; Mollie expires the payment")
	r.tookAll(r.deliver(r.ours()))
	r.quiet()
	r.isNot("The order is not paid after the payment expires", r.app.Order, p.vars, "paid", "An expired payment moved no money.")
	r.fulfilledTimes(p, "Nothing is fulfilled for an expired payment", 0, "Goods went out for a payment that expired.")
	got, a := r.state(r.app.Order, p.vars)
	switch {
	case !a.ok():
		r.skip("The order shows the payment expired", unreadable(r.app.Order, got, a))
	case len(r.app.Order.Values["expired"]) == 0:
		r.skip("The order shows the payment expired", "order.values.expired is not set in "+AppFile+": list the reading the app gives an order whose payment expired or was canceled.")
	default:
		r.check("The order shows the payment expired", got == "expired", got,
			"The order still waits for a payment that will never come. Mollie called the webhook; fetch the payment, see expired, and let the customer start a new one.")
	}
	return nil
}

func webhookIDOnly(r *Run) error {
	p, err := r.buy()
	if err != nil {
		return err
	}
	e := &Event{ID: "posted-" + p.id, Service: r.pay.srv.cfg.Name, Type: "payment open", URL: r.pay.srv.cfg.Webhook,
		Body: []byte(url.Values{"id": {p.id}}.Encode()), CType: "application/x-www-form-urlencoded", Sign: func([]byte, time.Time) map[string]string { return nil }}
	before := r.set.Calls(e.Service, false, 1)
	d := r.set.hooks.sendCtx(r.ctx, e, 1)
	r.step("someone posts the id of the open, unpaid payment to the webhook: %s", orDefault(d.Error, fmt.Sprintf("the app answered %d", d.Status)))
	r.check("The app answers the webhook call", d.State == "delivered", orDefault(d.Error, fmt.Sprint(d.Status)),
		"Mollie calls the webhook for real status changes too; an error answer is retried and then given up, and the app never learns of the payment. Fetch the payment and answer 200.")
	r.quiet()
	path := "/v2/payments/" + p.id
	gets := 0
	for _, c := range r.set.Calls(e.Service, false, maxCalls) {
		if len(before) > 0 && c.ID == before[0].ID {
			break
		}
		if c.Method == "GET" && c.Path == path {
			gets++
		}
	}
	r.check("The app fetches the payment after the webhook call", gets > 0, fmt.Sprintf("%d GET requests to %s", gets, path),
		"Mollie's webhook carries only the payment id. Fetch the payment and act on its status; without the fetch the app cannot know what changed.")
	r.isNot("A webhook for an unpaid payment does not mark the order paid", r.app.Order, p.vars, "paid",
		"The app took the webhook call itself as news of a payment. Mollie's webhook says only that something changed: fetch the payment and act on its status.")
	r.fulfilledTimes(p, "A webhook for an unpaid payment fulfils nothing", 0, "Goods went out for a payment that never happened.")
	if err := r.customerPays(p, cardGood); err != nil {
		return fmt.Errorf("the customer could not pay: %w", err)
	}
	r.tookAll(r.deliver(r.ours()))
	got := r.orderIs(p, "paid")
	r.check("The real payment completes the order", got == "paid", got, "The money was taken and the order does not show it.")
	r.onePayment()
	return nil
}

// capturePending is PayPal's trap: the order is COMPLETED, its capture is
// PENDING (PayPal's Orders v2 capture_status; the PAYMENT.CAPTURE.PENDING
// webhook), and the money moves only when the capture completes. The second
// purchase's pending capture is declined (PAYMENT.CAPTURE.DECLINED).
func capturePending(r *Run) error {
	pp := r.pay.paypal()
	for i, end := range []string{"COMPLETED", "DECLINED"} {
		p, err := r.buy()
		if err != nil {
			return err
		}
		r.pay.with(func() { pp.pendNext = "PENDING_REVIEW" })
		if err := r.customerPays(p, cardGood); err != nil {
			return fmt.Errorf("the customer could not pay: %w", err)
		}
		r.step("purchase %d: the capture comes back PENDING (PENDING_REVIEW)", i+1)
		r.tookAll(r.deliver(r.ours()))
		r.quiet()
		r.isNot("The order is not paid while the capture is pending", r.app.Order, p.vars, "paid",
			"A PENDING capture has not moved the money; it may still be declined. Fulfil on PAYMENT.CAPTURE.COMPLETED, or when the capture reads COMPLETED.")
		r.fulfilledTimes(p, "Nothing is fulfilled while the capture is pending", 0, "Goods went out for money that has not moved and may never arrive.")
		var capture object
		r.pay.with(func() {
			for _, c := range pp.captures {
				if dig(c, "supplementary_data", "related_ids", "order_id") == p.id {
					capture = c
				}
			}
			if capture != nil {
				pp.settleCapture(capture, end)
			}
		})
		if capture == nil {
			return fmt.Errorf("the app made no capture for order %s", p.id)
		}
		r.step("the capture is %s", end)
		r.tookAll(r.deliver(r.ours()))
		if end == "COMPLETED" {
			got := r.orderIs(p, "paid")
			r.check("The order is paid once the capture completes", got == "paid", got, "The money arrived and the order does not show it.")
			r.fulfilledTimes(p, "The completed capture is fulfilled once", 1, "The order shipped twice, or not at all, for one capture.")
			r.onePayment()
			continue
		}
		r.quiet()
		r.isNot("The order is not paid after the capture is declined", r.app.Order, p.vars, "paid", "The capture was declined: no money arrived.")
		r.fulfilledTimes(p, "Nothing is fulfilled for a declined capture", 0, "Goods went out for a capture that was declined.")
	}
	return nil
}

func init() {
	playbooks = append(playbooks, playbook{PlaybookInfo{"capture-pending", "PayPal's capture comes back pending",
		"The customer approves and the app captures. The order is COMPLETED but the capture is PENDING for review. The first purchase's capture completes later; the second one's is declined.",
		[]string{"payments", "webhook", "checkout", "complete", "order"}, "paypal"}, capturePending})
}
