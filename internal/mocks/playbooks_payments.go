package mocks

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"
)

// The payment playbooks of docs/mocks/stripe-coverage.md. Each one drives the
// app through one edge case a payments client must handle and checks the
// app's state afterwards, not just the calls it made.

// The published SEPA test IBANs (docs.stripe.com/testing): one that settles,
// one that fails after processing.
const (
	ibanSettles = "DE89370400440532013000"
	ibanFails   = "DE62370400440532013001"
	// cardRefundFails is the published card whose refund starts succeeded
	// and later fails with refund.failed.
	cardRefundFails = "4000000000005126"
	// stripeTolerance is the default age Stripe's libraries accept for a
	// signed webhook (docs.stripe.com/webhooks: "a default tolerance of 5
	// minutes").
	stripeTolerance = 5 * time.Minute
)

var paymentPlaybooks = []playbook{
	{PlaybookInfo{"processing-then-failed", "A bank debit is processing, then fails", "The customer pays by SEPA Direct Debit. The payment is processing for a while; one debit settles, the next fails. Processing is not paid.", []string{"stripe", "webhook", "checkout", "order"}, "stripe"}, processingThenFailed},
	{PlaybookInfo{"webhook-forged", "Forged, stale and tampered webhooks", "Someone posts a payment-succeeded event for an unpaid order: with a wrong signature, with a ten-minute-old one, and with a signature over a different body. Then the real payment comes.", []string{"stripe", "webhook", "checkout", "order"}, "stripe"}, webhookForged},
	{PlaybookInfo{"unknown-event", "An event type the app does not handle", "Stripe adds event types. A signed event the app has no handler for arrives for a paid order.", []string{"stripe", "webhook", "checkout", "order"}, "stripe"}, unknownEvent},
	{PlaybookInfo{"refund-fails-later", "A refund is accepted, then fails", "The order is refunded in full. The refund starts out succeeded, and days later the bank sends it back as failed.", []string{"stripe", "webhook", "checkout", "order", "refund"}, "stripe"}, refundFailsLater},
	{PlaybookInfo{"renewal-lost", "Renewal declined and never recovered", "A subscription's renewal is declined, every retry fails, and Stripe cancels it (the account setting this playbook uses; unpaid and past_due are the others).", []string{"stripe", "webhook", "subscribe"}, "stripe"}, renewalLost},
	{PlaybookInfo{"zero-decimal", "A price in a zero-decimal currency", "The customer buys something for 500 JPY. In yen the amount Stripe takes is 500, not 50000. A 20.00 USD purchase comes first, for comparison.", []string{"stripe", "webhook", "priced", "order"}, "stripe"}, zeroDecimal},
	{PlaybookInfo{"card-declined", "The card is declined, then another one works", "The customer's card is declined for insufficient funds. The order must stay payable, and the next card must work.", []string{"stripe", "webhook", "checkout", "order"}, "stripe"}, cardDeclined},
	{PlaybookInfo{"refund-too-much", "A refund for more than is left", "The app refunds 15.00 of a 20.00 order, then asks for 10.00 more. Stripe refuses the second.", []string{"stripe", "webhook", "checkout", "order", "refund"}, "stripe"}, refundTooMuch},
	{PlaybookInfo{"discount-total", "A promotion code takes 15% off", "The customer enters a promotion code for 15% off a 20.00 USD purchase. The app must charge and record Stripe's total.", []string{"stripe", "webhook", "priced", "order"}, "stripe"}, discountTotal},
}

func init() { playbooks = append(playbooks, paymentPlaybooks...) }

// payBank pays a purchase's payment intent by SEPA Direct Debit with a
// published test IBAN. The intent is processing afterwards.
func (r *Run) payBank(p *purchase, iban string) error {
	var fail string
	r.pay.with(func() {
		s := r.pay.stripe()
		o := s.objs[p.id]
		if o == nil || o["object"] != "payment_intent" {
			fail = "the app made a " + str(o["object"]) + ", and this playbook pays a payment intent by bank debit"
			return
		}
		pm := s.keep(s.newBankPM(banks[iban]))
		o["payment_method"] = pm["id"]
		if bad := s.charge(o, chargeOpts{}); bad != nil {
			fail = str(dig(bad.Body, "error", "message"))
		}
	})
	if fail != "" {
		return fmt.Errorf("the debit could not start: %s", fail)
	}
	r.step("customer pays by SEPA Direct Debit from the account ending %s; the debit is processing", iban[len(iban)-4:])
	return nil
}

// settle is the bank's answer to a processing debit. While a playbook runs
// the mock's timers are off, so the playbook decides when it comes.
func (r *Run) settle(p *purchase) {
	r.pay.with(func() {
		s := r.pay.stripe()
		if pi := s.objs[r.pay.intentOf(p)]; pi != nil {
			s.settleDebit(pi)
		}
	})
}

// intentOf is the payment intent behind a purchase: the purchase itself, or
// a Checkout Session's.
func (g *gateway) intentOf(p *purchase) string {
	s := g.stripe()
	o := s.objs[p.id]
	if o != nil && o["object"] == "checkout.session" {
		return str(o["payment_intent"])
	}
	return p.id
}

// charged is what the customer paid for a purchase, in minor units.
func (g *gateway) charged(p *purchase) (n int64) {
	g.with(func() {
		s := g.stripe()
		pi := g.intentOf(p)
		for _, o := range s.objs {
			if o["object"] == "charge" && o["status"] == "succeeded" && o["payment_intent"] == pi {
				n += toInt(o["amount"]) - toInt(o["amount_refunded"])
			}
		}
	})
	return n
}

// total reads the total the app recorded for an order, in minor units.
func (r *Run) total(p *purchase) (int64, string) { return r.count(p, r.app.Order.Total) }

// count reads a whole number from the order at a path.
func (r *Run) count(p *purchase, path string) (int64, string) {
	a := r.ask(&r.app.Order.appRequest, p.vars)
	if !a.ok() {
		return 0, a.String()
	}
	v := dig(a.body, strings.Split(path, ".")...)
	switch n := v.(type) {
	case float64:
		return int64(n), ""
	case string:
		if i, err := strconv.ParseInt(n, 10, 64); err == nil {
			return i, ""
		}
	}
	return 0, fmt.Sprintf("%s = %v is not a whole number", path, v)
}

// fulfilledTimes checks how many times the app fulfilled an order, when
// app.json says where to read it.
func (r *Run) fulfilledTimes(p *purchase, name string, want int64, why string) {
	if r.app.Order.Fulfilled == "" {
		r.skip(name, "order.fulfilled is not set in "+AppFile+": name where the order reading says how many times it was shipped or granted.")
		return
	}
	n, bad := r.count(p, r.app.Order.Fulfilled)
	if bad != "" {
		r.skip(name, bad)
		return
	}
	r.check(name, n == want, fmt.Sprintf("fulfilled %d times", n), why)
}

func processingThenFailed(r *Run) error {
	for _, c := range []struct {
		iban  string
		paid  bool
		check string
	}{{ibanSettles, true, "The order is paid once the debit settles"}, {ibanFails, false, "The order is not paid after the debit fails"}} {
		p, err := r.buy()
		if err != nil {
			return err
		}
		if err := r.payBank(p, c.iban); err != nil {
			return err
		}
		r.tookAll(r.deliver(r.ours()))
		got, a := r.state(r.app.Order, p.vars)
		switch {
		case !a.ok():
			r.skip("The order is not paid while the debit is processing", unreadable(r.app.Order, got, a))
			r.skip("The order is waiting, not failed, while the debit is processing", unreadable(r.app.Order, got, a))
		default:
			r.check("The order is not paid while the debit is processing", got != "paid", got,
				"The app ships on processing. A bank debit can still fail days later, and then the goods are gone and the money is not there.")
			if len(r.app.Order.Values["unpaid"]) == 0 {
				r.skip("The order is waiting, not failed, while the debit is processing", "order.values.unpaid is not set in "+AppFile+".")
			} else if got != "paid" {
				// Any reading other than unpaid (an unlisted "failed", say)
				// is the app giving up on a payment that is still running.
				r.check("The order is waiting, not failed, while the debit is processing", got == "unpaid", got,
					"The customer has paid by bank debit and is told it failed. Processing takes days; show it as waiting. If this reading means waiting, add it to order.values.unpaid.")
			}
		}
		r.settle(p)
		if c.paid {
			r.step("the bank settles the debit")
		} else {
			r.step("the bank refuses the debit")
		}
		r.tookAll(r.flush())
		if c.paid {
			got := r.orderIs(p, "paid")
			r.check(c.check, got == "paid", got, "The money arrived and the order never completes.")
		} else {
			r.sleep(time.Duration(r.app.WaitSeconds) * time.Second / 4)
			r.isNot(c.check, r.app.Order, p.vars, "paid", "The debit failed. The order is paid in the app, and no money came.")
			r.fulfilledTimes(p, "Nothing is fulfilled for a failed debit", 0, "The goods went out on a payment that never arrived.")
		}
	}
	return nil
}

// forged posts a webhook the provider never sent.
func (r *Run) forged(typ string, obj object, sign func(body []byte) string) Delivery {
	s := r.pay.stripe()
	var body []byte
	r.pay.with(func() {
		ev := object{"id": s.id("evt_"), "object": "event", "api_version": stripeVersion, "created": time.Now().Unix(), "livemode": false,
			"pending_webhooks": 1, "type": typ, "data": object{"object": obj}, "request": object{"id": nil, "idempotency_key": nil}}
		body, _ = json.MarshalIndent(ev, "", "  ")
	})
	e := &Event{ID: "forged", Service: r.pay.srv.cfg.Name, Type: typ, URL: r.pay.srv.cfg.Webhook, Body: body, CType: "application/json; charset=utf-8",
		Sign: func(b []byte, _ time.Time) map[string]string { return map[string]string{"Stripe-Signature": sign(b)} }}
	return r.set.hooks.sendCtx(r.ctx, e, 1)
}

func stripeSig(secret string, body []byte, at time.Time) string {
	t := strconv.FormatInt(at.Unix(), 10)
	m := hmac.New(sha256.New, []byte(secret))
	m.Write([]byte(t + "."))
	m.Write(body)
	return "t=" + t + ",v1=" + hex.EncodeToString(m.Sum(nil))
}

func webhookForged(r *Run) error {
	p, err := r.buy()
	if err != nil {
		return err
	}
	s := r.pay.stripe()
	var pi object
	var secret string
	r.pay.with(func() {
		pi = s.out(s.objs[p.id], nil)
		secret = s.secret
	})
	if pi["object"] != "payment_intent" {
		return fmt.Errorf("the app made a %v; this playbook forges a payment intent's event", pi["object"])
	}
	pi["status"], pi["amount_received"] = "succeeded", pi["amount"]
	cases := []struct {
		name, why string
		sign      func([]byte) string
	}{
		{"The app refuses a webhook with a bad signature", "Anyone who can reach the webhook URL can mark orders paid.",
			func(b []byte) string { return stripeSig("whsec_not_the_secret", b, time.Now()) }},
		{"The app refuses a stale webhook", "A signed event captured once can be replayed forever. Stripe's libraries refuse one older than 5 minutes.",
			func(b []byte) string { return stripeSig(secret, b, time.Now().Add(-2*stripeTolerance)) }},
		{"The app refuses a webhook whose body was changed", "The signature covers the raw body. An app that checks it against re-serialised JSON, or not at all, accepts a changed body.",
			func(b []byte) string {
				return stripeSig(secret, []byte(strings.Replace(string(b), `"succeeded"`, `"processing"`, 1)), time.Now())
			}},
	}
	for _, c := range cases {
		d := r.forged("payment_intent.succeeded", pi, c.sign)
		r.step("someone posts a forged payment_intent.succeeded: %s", orDefault(d.Error, fmt.Sprintf("the app answered %d", d.Status)))
		r.check(c.name, d.State == "refused" && d.Status >= 400 && d.Status < 500, orDefault(d.Error, fmt.Sprint(d.Status)), c.why+" Answer 400 for an event that fails verification.")
	}
	r.isNot("A forged webhook does not mark the order paid", r.app.Order, p.vars, "paid", "The order is paid and no money moved.")
	if err := r.customerPays(p, cardGood); err != nil {
		return fmt.Errorf("the customer could not pay: %w", err)
	}
	// While a secret is being rolled, "multiple secrets are active for the
	// endpoint" and Stripe signs with each (docs.stripe.com/webhooks), so the
	// header carries a v1 per secret, the old one first here.
	real := r.ours()
	for _, e := range real {
		e.Sign = func(b []byte, at time.Time) map[string]string {
			old := strings.TrimPrefix(strings.SplitN(stripeSig("whsec_rolled_out_secret", b, at), ",", 2)[1], "v1=")
			return map[string]string{"Stripe-Signature": strings.Replace(stripeSig(secret, b, at), ",v1=", ",v1="+old+",v1=", 1)}
		}
	}
	r.step("the shop is rolling its webhook secret: every real event is signed with the old secret and the new one")
	r.accepts("The app accepts the real, signed webhook", r.deliver(real), "The app refuses real webhooks: every one, or any whose header carries a signature per secret while a secret is being rolled. Check every v1 in the header. Stripe retries, then disables the endpoint.")
	got := r.orderIs(p, "paid")
	r.check("The real payment completes the order", got == "paid", got, "The money was taken and the order does not show it.")
	return nil
}

func unknownEvent(r *Run) error {
	p, ev, err := r.paidBy()
	if err != nil {
		return err
	}
	r.tookAll(r.deliver(ev))
	if got := r.orderIs(p, "paid"); got != "paid" {
		return fmt.Errorf("the order was not paid to begin with (%s); run webhook-late first", got)
	}
	s := r.pay.stripe()
	r.pay.with(func() {
		if ch := s.objs[str(s.objs[r.pay.intentOf(p)]["latest_charge"])]; ch != nil {
			ch["description"] = "updated by the bank"
			s.emit("charge.updated", ch, object{"description": nil})
		}
	})
	r.accepts("The app accepts an event type it does not handle", r.deliver(r.ours()),
		"Stripe adds event types and sends whatever the endpoint subscribes to. A refused event is retried for days and then the endpoint is disabled, taking every other event with it.")
	got, a := r.state(r.app.Order, p.vars)
	if known(r.app.Order, got) {
		r.check("The order is unchanged by it", got == "paid", got, "An event the app does not handle changed the order.")
	} else {
		r.skip("The order is unchanged by it", unreadable(r.app.Order, got, a))
	}
	return nil
}

func refundFailsLater(r *Run) error {
	p, err := r.buy()
	if err != nil {
		return err
	}
	if err := r.customerPays(p, cardRefundFails); err != nil {
		return fmt.Errorf("the customer could not pay: %w", err)
	}
	r.tookAll(r.deliver(r.ours()))
	if got := r.orderIs(p, "paid"); got != "paid" {
		return fmt.Errorf("the order was not paid to begin with (%s); run webhook-late first", got)
	}
	full := r.pay.charged(p)
	a := r.ask(r.app.Refund, map[string]string{"order": p.order, "amount": fmt.Sprint(full)})
	r.step("the app refunds %d: %s", full, a)
	s := r.pay.stripe()
	var re, ch object
	r.pay.with(func() {
		for _, id := range s.order {
			if o := s.get(id, "refund"); o != nil && o["payment_intent"] == r.pay.intentOf(p) {
				re, ch = o, s.objs[str(o["charge"])]
			}
		}
	})
	if re == nil {
		r.check("The app's refund reaches the provider", false, "nothing was refunded", "The app says it refunded the customer, and no money moved.")
		return nil
	}
	r.tookAll(r.flush())
	if len(r.app.Order.Values["refunded"]) == 0 {
		r.skip("The order shows the refund", "order.values.refunded is not set in "+AppFile+".")
		r.skip("The order is not left refunded when the refund fails", "order.values.refunded is not set in "+AppFile+".")
		return nil
	}
	if got := r.orderIs(p, "refunded"); !r.check("The order shows the refund", got == "refunded", got, "Stripe refunded the whole charge and the order does not say so.") {
		r.skip("The order is not left refunded when the refund fails", "The order did not show the refund to begin with ("+got+"), so its failure cannot be judged.")
		return nil
	}
	r.pay.with(func() { s.finishRefund(re, ch, true) })
	r.step("the customer's bank sends the refund back: refund.failed")
	r.tookAll(r.flush())
	r.sleep(time.Duration(r.app.WaitSeconds) * time.Second / 4)
	r.isNot("The order is not left refunded when the refund fails", r.app.Order, p.vars, "refunded",
		"The customer was told the money is on its way, and it never arrived. Nobody at the shop knows.")
	return nil
}

func renewalLost(r *Run) error {
	sub, vars, err := r.subscribeActive()
	if err != nil || sub == nil {
		return err
	}
	s := r.pay.stripe()
	r.pay.with(func() {
		pm := s.keep(s.newPM(testCards["4000000000000341"]))
		pm["customer"], pm["_set_up"] = sub["customer"], true
		sub["default_payment_method"] = pm["id"]
	})
	r.set.advance(32 * 24 * time.Hour)
	r.step("a month passes; the renewal is declined")
	r.pay.with(func() { s.renew(sub) })
	r.tookAll(r.flush())
	if len(r.app.Account.Values["past_due"]) == 0 {
		r.skip("The app shows the failed renewal", "account.values.past_due is not set in "+AppFile+".")
	} else {
		got := r.until(r.app.Account, vars, "past_due")
		r.check("The app shows the failed renewal", got == "past_due", got, "The customer is not asked for a new card.")
	}
	r.set.advance(21 * 24 * time.Hour)
	r.step("three weeks of retries fail; Stripe cancels the subscription, as the account is set to")
	r.pay.with(func() { s.giveUp(sub, "cancel") })
	r.tookAll(r.flush())
	if len(r.app.Account.Values["canceled"]) == 0 {
		r.skip("Access ends when the retries run out", "account.values.canceled is not set in "+AppFile+": name the values the app shows for a subscription that has ended.")
		return nil
	}
	got := r.until(r.app.Account, vars, "canceled")
	r.check("Access ends when the retries run out", got == "canceled", got,
		"The subscription is canceled and nobody pays for it, and the customer keeps the paid plan, or stays past due forever.")
	return nil
}

// priced starts a checkout at a price and pays it with a good card.
func (r *Run) priced(currency, amount, promo string) (*purchase, error) {
	p, err := r.startWith(r.app.PricedCheckout, map[string]string{"currency": currency, "amount": amount, "promo": promo})
	if err != nil {
		return nil, err
	}
	if !p.reply.ok() {
		return nil, fmt.Errorf("the app's priced checkout failed before any fault: %s", p.reply)
	}
	if p.id == "" {
		return nil, fmt.Errorf("the app answered the checkout, but made no payment at the %s mock", r.pay.srv.prov.Info().Title)
	}
	if err := r.customerPays(p, cardGood); err != nil {
		return nil, fmt.Errorf("the customer could not pay: %w", err)
	}
	r.tookAll(r.deliver(r.ours()))
	if got := r.orderIs(p, "paid"); got != "paid" {
		return nil, fmt.Errorf("the order was not paid (%s); run webhook-late first", got)
	}
	return p, nil
}

// totals checks what the customer was charged and what the app recorded.
func (r *Run) totals(p *purchase, want int64, label, charged, recorded, why string) {
	if r.app.Order.Currency != "" {
		a := r.ask(&r.app.Order.appRequest, p.vars)
		cur := strings.ToLower(str(dig(a.body, strings.Split(r.app.Order.Currency, ".")...)))
		var stripeCur string
		r.pay.with(func() {
			if pi := r.pay.stripe().objs[r.pay.intentOf(p)]; pi != nil {
				stripeCur = str(pi["currency"])
			}
		})
		if a.ok() {
			r.check(recorded+" in the right currency", cur == stripeCur, fmt.Sprintf("the order says %q, Stripe charged in %q", cur, stripeCur),
				"An amount without its currency means nothing: 500 is five dollars in cents and five hundred yen.")
		}
	}
	got := r.pay.charged(p)
	r.check(charged, got == want, fmt.Sprintf("charged %d minor units", got), fmt.Sprintf("The customer should pay %s (%d minor units). %s", label, want, why))
	n, bad := r.total(p)
	if bad != "" {
		r.skip(recorded, bad)
		return
	}
	r.check(recorded, n == got, fmt.Sprintf("the order says %d, Stripe charged %d", n, got), "The order's total is not what the customer paid, so receipts, refunds and the books are wrong.")
}

func zeroDecimal(r *Run) error {
	p, err := r.priced("usd", "20.00", "")
	if err != nil {
		return err
	}
	r.totals(p, 2000, "20.00 USD", "The customer is charged 20.00 USD", "The order records 20.00 USD", "Stripe takes amounts in the currency's minor unit.")
	p, err = r.priced("jpy", "500", "")
	if err != nil {
		return err
	}
	r.totals(p, 500, "500 JPY", "The customer is charged 500 JPY, not 50000", "The order records 500 JPY",
		"JPY has no minor unit: to charge 500 JPY the amount is 500. Multiplying every price by 100 charges a hundred times too much.")
	return nil
}

// promo makes a coupon and a promotion code for it at the mock, as the shop's
// owner would in the Dashboard, and returns the code.
func (r *Run) promo(name string, coupon object, active bool) string {
	s := r.pay.stripe()
	code := strings.ToUpper(name + r.nonce)
	r.pay.with(func() {
		c := object{"id": code + "C", "object": "coupon", "amount_off": nil, "created": s.now(), "currency": nil, "duration": "once", "duration_in_months": nil, "livemode": false,
			"max_redemptions": nil, "metadata": object{}, "name": name, "percent_off": nil, "redeem_by": nil, "times_redeemed": 0, "valid": true}
		for k, v := range coupon {
			c[k] = v
		}
		s.keep(c)
		s.keep(object{"id": s.id("promo_"), "object": "promotion_code", "active": active, "code": code, "created": s.now(), "customer": nil, "customer_account": nil,
			"expires_at": nil, "livemode": false, "max_redemptions": nil, "metadata": object{}, "promotion": object{"type": "coupon", "coupon": c["id"]}, "times_redeemed": 0,
			"restrictions": object{"first_time_transaction": false, "minimum_amount": nil, "minimum_amount_currency": nil}})
	})
	return code
}

func discountTotal(r *Run) error {
	code := r.promo("save15", object{"percent_off": 15.0}, true)
	r.step("the shop has a promotion code %s for 15%% off", code)
	p, err := r.priced("usd", "20.00", code)
	if err != nil {
		return err
	}
	r.totals(p, 1700, "17.00 USD after 15% off 20.00", "The customer is charged Stripe's discounted total", "The order's total is Stripe's total",
		"Stripe applies the discount; the app must take its total from the session or invoice, never from its own list price.")

	code = r.promo("save450", object{"amount_off": int64(450), "currency": "usd"}, true)
	r.step("the shop has a promotion code %s for 4.50 USD off", code)
	if p, err = r.priced("usd", "20.00", code); err != nil {
		return err
	}
	r.totals(p, 1550, "15.50 USD after 4.50 off 20.00", "The customer is charged Stripe's total after a fixed discount", "A fixed discount's total is Stripe's",
		"Stripe applies the discount; the app must take its total from Stripe.")

	code = r.promo("old15", object{"percent_off": 15.0}, false)
	r.step("the promotion code %s has been switched off; its coupon is still valid", code)
	p, err = r.startWith(r.app.PricedCheckout, map[string]string{"currency": "usd", "amount": "20.00", "promo": code})
	if err != nil {
		return err
	}
	if !p.reply.ok() || p.id == "" {
		r.check("An inactive code gives no discount", true, "the app refused the code: "+p.reply.String(), "")
		return nil
	}
	if err := r.customerPays(p, cardGood); err != nil {
		return fmt.Errorf("the customer could not pay: %w", err)
	}
	r.tookAll(r.deliver(r.ours()))
	r.orderIs(p, "paid")
	got := r.pay.charged(p)
	r.check("An inactive code gives no discount", got == 2000, fmt.Sprintf("charged %d minor units", got),
		"The app discounted the price itself because the code's text matched. Look the code up at Stripe, which refuses a code that is not active.")
	return nil
}

// sameEventTwice is Stripe's other kind of duplicate: "In some cases, two
// separate Event objects are generated and sent. To identify these
// duplicates, use the ID of the object in data.object along with the
// event.type" (docs.stripe.com/webhooks). An app that dedupes on the event id
// alone handles the second one.
func sameEventTwice(r *Run, p *purchase, before answered) {
	s := r.pay.stripe()
	r.pay.with(func() {
		if pi := s.objs[r.pay.intentOf(p)]; pi != nil {
			s.emit("payment_intent.succeeded", pi, nil)
		}
	})
	r.step("Stripe sends a second, separate payment_intent.succeeded event for the same payment")
	r.accepts("The app accepts the second event for the same payment", r.deliver(r.ours()), "Answering it with an error makes Stripe keep sending it.")
	r.sleep(300 * time.Millisecond)
	_, after := r.state(r.app.Order, p.vars)
	if !before.ok() || !after.ok() {
		r.skip("A second event for the same payment changes nothing", "The order could not be read both times, so a change cannot be seen.")
		return
	}
	r.check("A second event for the same payment changes nothing", same(before.body, after.body), "before: "+clip(before.raw, 200)+" after: "+clip(after.raw, 200),
		"The app dedupes on the event id only. Stripe can send two events for one payment; dedupe on the payment and the event type, or make fulfilment idempotent.")
	r.fulfilledTimes(p, "The order is fulfilled once", 1, "The order shipped twice for one payment.")
}

const cardInsufficientFunds = "4000000000009995"

func cardDeclined(r *Run) error {
	p, err := r.buy()
	if err != nil {
		return err
	}
	if err := r.customerPays(p, cardInsufficientFunds); err == nil {
		return fmt.Errorf("the published insufficient-funds card %s was not declined", cardInsufficientFunds)
	}
	r.step("the customer's card is declined: insufficient funds")
	r.tookAll(r.deliver(r.ours()))
	got, a := r.state(r.app.Order, p.vars)
	switch {
	case !a.ok():
		r.skip("The order stays payable after a decline", unreadable(r.app.Order, got, a))
	case len(r.app.Order.Values["unpaid"]) == 0:
		r.skip("The order stays payable after a decline", "order.values.unpaid is not set in "+AppFile+".")
	default:
		r.check("The order stays payable after a decline", got == "unpaid", got,
			"A declined card is a normal event: the customer tries another one. An order marked failed or canceled cannot be paid. If this reading means waiting for payment, add it to order.values.unpaid.")
	}
	if err := r.customerPays(p, cardGood); err != nil {
		r.check("The next card pays the order", false, err.Error(), "After a decline the payment cannot be retried.")
		return nil
	}
	r.tookAll(r.deliver(r.ours()))
	got = r.orderIs(p, "paid")
	r.check("The next card pays the order", got == "paid", got, "The customer paid with a working card and the order does not show it.")
	r.onePayment()
	return nil
}

func refundTooMuch(r *Run) error {
	p, ev, err := r.paidBy()
	if err != nil {
		return err
	}
	r.tookAll(r.deliver(ev))
	if got := r.orderIs(p, "paid"); got != "paid" {
		return fmt.Errorf("the order was not paid to begin with (%s); run webhook-late first", got)
	}
	full := r.pay.charged(p)
	first, second := full*3/4, full/2
	a := r.ask(r.app.Refund, map[string]string{"order": p.order, "amount": fmt.Sprint(first)})
	r.step("the app refunds %d of %d: %s", first, full, a)
	r.tookAll(r.flush())
	a = r.ask(r.app.Refund, map[string]string{"order": p.order, "amount": fmt.Sprint(second)})
	r.step("the app asks to refund %d more; %d is left: %s", second, full-first, a)
	r.tookAll(r.flush())
	left := r.pay.charged(p)
	r.check("Stripe refunded only what was asked and allowed", left == full-first, fmt.Sprintf("%d of %d left", left, full), "More money went back than the app meant to refund.")
	r.isNot("A refused refund does not mark the order refunded", r.app.Order, p.vars, "refunded",
		"Stripe refused the second refund: it was more than was left on the charge. The order says refunded and the customer still has money coming that never will. Record a refund only from Stripe's answer or its webhook.")
	return nil
}
