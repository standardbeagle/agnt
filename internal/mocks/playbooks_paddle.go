package mocks

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"
)

// Paddle's own playbooks, and Paddle's side of the shared ones. Evidence is
// developer.paddle.com, read 2026-12-17: webhooks/signature-verification,
// webhooks/respond-to-webhooks, build/checkout/handle-success-post-checkout,
// build/subscriptions/provision-access-webhooks and
// concepts/payment-methods/card. See docs/mocks/paddle-coverage.md.

// paddleDeclinedCard is Paddle's published sandbox "Declined card".
const paddleDeclinedCard = "4000000000000002"

// paddleTolerance is the age past which Paddle's SDKs refuse a signature:
// "The SDK helper methods enforce a five-second timestamp tolerance by
// default to protect against replay attacks; manual implementations should
// apply the same check."
const paddleTolerance = 5 * time.Second

func init() {
	playbooks = append(playbooks, playbook{PlaybookInfo{"return-unpaid", "The customer reaches the success page without paying",
		"The customer opens the app's return or success page before paying, or without paying at all. Paddle, PayPal and Mollie finish a payment at the provider, so the page proves nothing.",
		[]string{"payments", "webhook", "checkout", "complete", "order"}, "paypal, paddle, mollie"}, returnUnpaid})
}

// paddleForged posts forged transaction.completed events for an unpaid
// transaction, then lets the real payment through.
func paddleForged(r *Run) error {
	p, err := r.buy()
	if err != nil {
		return err
	}
	pd := r.pay.paddle()
	var txn object
	var secret string
	r.pay.with(func() {
		b, _ := json.Marshal(pd.ents[p.id])
		json.Unmarshal(b, &txn)
		secret = pd.secret
	})
	if txn == nil {
		return fmt.Errorf("the transaction is gone")
	}
	txn["status"] = "completed"
	txn["payments"] = []any{object{"status": "captured", "amount": dig(txn, "details", "totals", "grand_total"), "payment_attempt_id": "forged-" + r.nonce}}
	sig := func(key string, at time.Time) func([]byte) string {
		return func(b []byte) string {
			ts := strconv.FormatInt(at.Unix(), 10)
			return "ts=" + ts + ";h1=" + paddleSign(key, ts, b)
		}
	}
	cases := []struct {
		name, why string
		sign      func([]byte) string
	}{
		{"The app refuses a webhook with no signature", "An app that verifies only when the Paddle-Signature header is there accepts anything sent without it.",
			func([]byte) string { return "" }},
		{"The app refuses a webhook with a bad signature", "Anyone who can reach the webhook URL can mark orders paid.",
			sig("pdl_ntfset_not_the_secret", time.Now())},
		{"The app refuses a stale webhook", "A signed event captured once can be replayed forever. This one is 30 seconds old: Paddle's SDKs refuse a signature more than 5 seconds old, and manual verification should do the same (a five-minute window, as Stripe's libraries use, is too wide).",
			sig(secret, time.Now().Add(-6*paddleTolerance))},
		{"The app verifies the raw body, not re-serialised JSON", "The signature covers the bytes Paddle sent. An app that parses the JSON and hashes its own re-serialisation accepts a body whose bytes were changed but whose JSON was not, and rejects real events whose formatting differs.",
			nil},
		{"The app refuses a webhook whose body was changed", "The signature covers ts:raw body. An app that checks it against re-serialised JSON, or not at all, accepts a changed body.",
			func(b []byte) string {
				return sig(secret, time.Now())([]byte(strings.Replace(string(b), `"completed"`, `"ready"`, 1)))
			}},
	}
	for _, c := range cases {
		var d Delivery
		if c.sign == nil {
			d = r.paddleReformatted(txn, secret)
		} else {
			d = r.paddleForgedSend(txn, c.sign)
		}
		r.step("someone posts a forged transaction.completed: %s", orDefault(d.Error, fmt.Sprintf("the app answered %d", d.Status)))
		r.check(c.name, d.State == "refused" && d.Status >= 400 && d.Status < 500, orDefault(d.Error, fmt.Sprint(d.Status)), c.why+" Answer 400 for an event that fails verification.")
	}
	r.quiet()
	r.isNot("A forged webhook does not mark the order paid", r.app.Order, p.vars, "paid", "The order is paid and no money moved.")
	r.fulfilledTimes(p, "A forged webhook fulfils nothing", 0, "Goods went out for a payment that never happened.")
	if err := r.customerPays(p, cardGood); err != nil {
		return fmt.Errorf("the customer could not pay: %w", err)
	}
	r.accepts("The app accepts the real, signed webhook", r.deliver(r.ours()), "The app refuses Paddle's real webhooks. Paddle retries, then marks the notification failed.")
	got := r.orderIs(p, "paid")
	r.check("The real payment completes the order", got == "paid", got, "The money was taken and the order does not show it.")
	return nil
}

func (r *Run) paddleForgedSend(txn object, sign func([]byte) string) Delivery {
	pd := r.pay.paddle()
	var body []byte
	r.pay.with(func() {
		ev := object{"event_id": pd.id("evt_"), "event_type": "transaction.completed", "occurred_at": pd.now(), "notification_id": pd.id("ntf_"), "data": txn}
		body, _ = json.Marshal(ev)
	})
	e := &Event{ID: "forged-transaction.completed", Service: r.pay.srv.cfg.Name, Type: "transaction.completed", URL: r.pay.srv.cfg.Webhook, Body: body, CType: "application/json",
		Sign: func(b []byte, _ time.Time) map[string]string {
			if s := sign(b); s != "" {
				return map[string]string{"Paddle-Signature": s}
			}
			return map[string]string{}
		}}
	return r.set.hooks.sendCtx(r.ctx, e, 1)
}

// paddleReformatted sends the forgery with extra whitespace in its bytes,
// signed over the compact form of the same JSON: a raw-body check refuses it,
// a check over re-serialised JSON accepts it.
func (r *Run) paddleReformatted(txn object, secret string) Delivery {
	pd := r.pay.paddle()
	var compact []byte
	r.pay.with(func() {
		ev := object{"event_id": pd.id("evt_"), "event_type": "transaction.completed", "occurred_at": pd.now(), "notification_id": pd.id("ntf_"), "data": txn}
		compact, _ = json.Marshal(ev)
	})
	spaced, _ := json.MarshalIndent(json.RawMessage(compact), "", "  ")
	e := &Event{ID: "forged-reformatted", Service: r.pay.srv.cfg.Name, Type: "transaction.completed", URL: r.pay.srv.cfg.Webhook, Body: spaced, CType: "application/json",
		Sign: func(_ []byte, at time.Time) map[string]string {
			ts := strconv.FormatInt(at.Unix(), 10)
			return map[string]string{"Paddle-Signature": "ts=" + ts + ";h1=" + paddleSign(secret, ts, compact)}
		}}
	return r.set.hooks.sendCtx(r.ctx, e, 1)
}

// paddleUnknownEvent sends a real, signed customer.updated for the paid
// order's customer: an event type a payments handler usually ignores.
func paddleUnknownEvent(r *Run, p *purchase, before answered) error {
	pd := r.pay.paddle()
	var made bool
	r.pay.with(func() {
		if c := pd.ents[str(pd.ents[p.id]["customer_id"])]; c != nil {
			made = true
			c["marketing_consent"], c["updated_at"] = c["marketing_consent"] != true, pd.now()
			pd.emit("customer.updated", c)
		}
	})
	if !made {
		return fmt.Errorf("the transaction has no customer, so there is no customer.updated to send")
	}
	r.accepts("The app accepts an event type it does not handle", r.deliver(r.ours()),
		"Paddle sends every event type the notification destination subscribes to. A refused event is retried and then marked failed.")
	r.quiet()
	_, after := r.state(r.app.Order, p.vars)
	if before.ok() && after.ok() {
		r.check("The order is unchanged by it", same(before.body, after.body), "before: "+clip(before.raw, 200)+" after: "+clip(after.raw, 200),
			"An event the app does not handle changed the order: shipped again, credited again, or its status moved.")
	} else {
		r.skip("The order is unchanged by it", "The order could not be read both times (before: "+before.String()+"; after: "+after.String()+").")
	}
	return nil
}

// returnUnpaid opens the app's return page before the customer pays. Paddle
// Checkout and PayPal finish the payment at the provider; the success URL or
// Paddle.js's checkout.completed is a browser event anyone can trigger.
// Paddle: "provision your app" from webhooks (transaction.completed for
// one-off charges), not from the success page.
func returnUnpaid(r *Run) error {
	p, err := r.buy()
	if err != nil {
		return err
	}
	a := r.ask(r.app.Complete, p.vars)
	r.step("the customer opens the return page without paying: %s", a)
	r.tookAll(r.flush())
	r.quiet()
	// A return page that isn't there, crashed or can't be reached proves
	// nothing about how the app treats an unpaid return.
	reached := a.err == nil && a.status < 500
	switch a.status {
	case 401, 403, 404, 405, 407, 429:
		reached = false
	}
	if !reached {
		why := "The app's complete request (" + a.String() + ") did not reach a working return page, so how it treats an unpaid return is not known. Check complete in " + AppFile + "."
		r.skip("The order is not paid when the customer returns without paying", why)
		r.skip("Nothing is fulfilled for an unpaid return", why)
	} else {
		r.isNot("The order is not paid when the customer returns without paying", r.app.Order, p.vars, "paid",
			"The app trusted the return page. Anyone can open it; fulfil only on a verified webhook or an API read that shows the payment complete.")
		r.fulfilledTimes(p, "Nothing is fulfilled for an unpaid return", 0, "Goods went out for a payment that never happened.")
	}
	if n := r.pay.paid(); n != 0 {
		return fmt.Errorf("a payment was taken before the customer paid (%d)", n)
	}
	if err := r.customerPays(p, cardGood); err != nil {
		return fmt.Errorf("the customer could not pay: %w", err)
	}
	r.tookAll(r.deliver(r.ours()))
	got := r.orderIs(p, "paid")
	r.check("The order is paid once the customer really pays", got == "paid", got, "The money was taken and the order does not show it.")
	r.onePayment()
	return nil
}
