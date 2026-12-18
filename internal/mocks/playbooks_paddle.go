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

func (r *Run) paddleAnswerTime() {
	const name = "The app answers Paddle's webhooks within five seconds"
	var slowest float64
	failed := false
	for _, d := range r.set.Deliveries(r.pay.srv.cfg.Name, maxDeliveries) {
		if d.AnswerMS == 0 {
			continue
		}
		slowest = max(slowest, d.AnswerMS)
		failed = failed || d.State == "failed" && strings.Contains(d.Error, "deadline exceeded")
	}
	if slowest == 0 {
		r.notApplicable(name, "No Paddle webhooks were delivered for timing.")
		return
	}
	r.check(name, !failed && slowest <= 5000, fmt.Sprintf("slowest attempt %.2f ms", slowest), "Paddle retries unanswered webhooks. Acknowledge within five seconds and process asynchronously.")
}

func (r *Run) paddleCompleted(from int) int {
	pd := r.pay.paddle()
	n := 0
	r.pay.with(func() {
		for _, id := range pd.order[from:] {
			t := pd.ents[id]
			if strings.HasPrefix(id, "txn_") && t["status"] == "completed" && t["origin"] == "api" {
				n++
			}
		}
	})
	return n
}

func (r *Run) paddleRetryChecks(p *purchase, from int) error {
	r.notApplicable("The retry carries the same idempotency key", "Paddle documents no idempotency key for POST /transactions")
	n := r.paddleCompleted(from)
	r.check("Only one transaction for the order is paid", n == 1, fmt.Sprintf("%d completed transactions", n), "Reconcile a lost answer before collecting payment again.")
	got := r.orderIs(p, "paid")
	r.check("The order ends up paid", got == "paid", got, "The money was taken and the order does not show it.")
	return nil
}

func paddleTaxTotal(r *Run) error {
	pd := r.pay.paddle()
	var saved pdSettings
	r.pay.with(func() { saved = pd.settings })
	defer r.pay.with(func() { pd.settings = saved })
	for _, tc := range []struct{ mode, label string }{{"external", "added"}, {"internal", "included"}} {
		if _, err := r.set.trigger(r.owner, r.pay.srv.cfg.Name, "settings", object{"tax_rate": "0.2", "account_tax_mode": tc.mode}); err != nil {
			return err
		}
		r.step("tax %s using agnt's 20%% test rate, not Paddle's rate", tc.label)
		p, ev, err := r.paidBy()
		if err != nil {
			return err
		}
		r.tookAll(r.deliver(ev))
		name := "The order total is Paddle's grand total (tax " + tc.label + ")"
		if got := r.orderIs(p, "paid"); got != "paid" {
			r.skip(name, "The order did not reach paid ("+got+").")
			continue
		}
		var total int64
		applies := true
		r.pay.with(func() {
			t := pd.ents[p.id]
			total = pdAmount(dig(t, "details", "totals", "grand_total"))
			for _, it := range asList(t["items"]) {
				mode := dig(it, "price", "tax_mode")
				if mode != "account_setting" && mode != tc.mode {
					applies = false
				}
			}
		})
		if !applies {
			r.skip(name, "Use account_setting prices so the test can switch between tax added and tax included.")
			continue
		}
		r.paddleTotal(r.app.Order, p.vars, "order", name, total)
	}
	return nil
}

// Server.after suppresses timers during a playbook. Deliver the pending
// event first, then review just the next adjustment for this transaction.
func (r *Run) paddleReview(p *purchase, reject bool) error {
	r.tookAll(r.flush())
	pd := r.pay.paddle()
	var status string
	r.pay.with(func() {
		for _, id := range pd.order {
			a := pd.ents[id]
			if strings.HasPrefix(id, "adj_") && a["transaction_id"] == p.id && a["status"] == "pending_approval" {
				pd.finishAdjustment(a, reject)
				status = str(a["status"])
				return
			}
		}
	})
	if status == "" {
		return fmt.Errorf("no pending Paddle refund for %s", p.id)
	}
	if reject && status != "rejected" || !reject && status != "approved" {
		return fmt.Errorf("agnt mock: unexpected adjustment status %s", status)
	}
	r.step("Paddle sends adjustment.updated with status %s", status)
	return nil
}

func paddleRefundRejected(r *Run) error {
	p, ev, err := r.paidBy()
	if err != nil {
		return err
	}
	r.tookAll(r.deliver(ev))
	if got := r.orderIs(p, "paid"); got != "paid" {
		return fmt.Errorf("order was not initially paid (%s)", got)
	}
	full := r.pay.charged(p)
	a := r.ask(r.app.Refund, map[string]string{"order": p.order, "amount": fmt.Sprint(full)})
	r.step("the app requests a full refund of %d: %s", full, a)
	if !r.check("The app accepts the refund request", a.ok() && a.status < 300, a.String(), "Return a successful response when the refund enters review.") {
		return nil
	}
	r.tookAll(r.flush())
	r.quiet()
	var matched bool
	pd := r.pay.paddle()
	r.pay.with(func() {
		for _, id := range pd.order {
			a := pd.ents[id]
			if a["transaction_id"] != p.id || a["action"] != "refund" || a["status"] != "pending_approval" || pdAmount(dig(a, "totals", "total")) != full {
				continue
			}
			lines := pdRefundLines(pd.ents[p.id])
			for _, it := range asList(a["items"]) {
				key := str(dig(it, "item_id"))
				if lines[key] == nil || dig(lines[key], "totals", "total") != dig(it, "amount") {
					return
				}
				delete(lines, key)
			}
			matched = len(lines) == 0
		}
	})
	if !r.check("The app asks Paddle for the full refund", matched, fmt.Sprintf("expected %d across the paid items", full), "Request the full collected amount for each paid item.") {
		return nil
	}
	const pending = "The order is not shown refunded while Paddle reviews the refund"
	if len(r.app.Order.Values["refunded"]) == 0 {
		r.skip(pending, "Set order.values.refunded in "+AppFile+".")
	} else {
		r.isNot(pending, r.app.Order, p.vars, "refunded", "Wait for approval before recording the refund.")
	}
	if err := r.paddleReview(p, true); err != nil {
		return err
	}
	if r.pay.charged(p) != full {
		return fmt.Errorf("agnt mock: rejected adjustment changed the transaction total")
	}
	r.tookAll(r.flush())
	r.quiet()
	const name = "The order is not left refunded when the refund fails"
	if len(r.app.Order.Values["refunded"]) == 0 {
		r.skip(name, "Set order.values.refunded in "+AppFile+".")
		return nil
	}
	r.isNot(name, r.app.Order, p.vars, "refunded", "Paddle rejected the adjustment. Wait for approval before recording the refund.")
	return nil
}
