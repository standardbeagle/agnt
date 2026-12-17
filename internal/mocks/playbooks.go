package mocks

import (
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/proxy"
)

const (
	cardGood = "4242424242424242"
	card3DS  = "4000000000003220"
)

// creates matches the calls that make or take a payment.
const creates = `^/v1/(payment_intents|checkout/sessions)(/[^/]+/(confirm|capture))?$|^/v2/checkout/orders(/[^/]+/(capture|authorize))?$|^/transactions$|^/v2/payments$`

// sends matches the email mocks' send calls.
const sends = `/mail/send$|^/emails|^/email|/messages$|outbound-emails$`

var playbooks = []playbook{
	{PlaybookInfo{"webhook-late", "Payment succeeds, the webhook is late", "The customer pays and comes back before the provider's webhook does.", []string{"payments", "webhook", "checkout", "order"}, "stripe, paypal, paddle, mollie"}, webhookLate},
	{PlaybookInfo{"webhook-duplicate", "The same webhook arrives twice", "Providers deliver at least once. Every event of one payment is sent twice.", []string{"payments", "webhook", "checkout", "order"}, "stripe, paypal, paddle, mollie"}, webhookDuplicate},
	{PlaybookInfo{"webhook-out-of-order", "Webhooks arrive in the wrong order", "The events of one payment arrive newest first.", []string{"payments", "webhook", "checkout", "order"}, "stripe, paypal, paddle"}, webhookOutOfOrder},
	{PlaybookInfo{"webhook-never", "The webhook never comes", "The customer pays. The webhook is lost. Does the app find out by asking?", []string{"payments", "webhook", "checkout", "order"}, "stripe, paypal, paddle, mollie"}, webhookNever},
	{PlaybookInfo{"charge-timeout-retry", "The charge went through, the answer did not", "The provider does the work and the connection drops before it answers. The app or the customer tries again.", []string{"payments", "checkout", "order"}, "stripe, paypal, paddle"}, chargeTimeout},
	{PlaybookInfo{"3ds-abandoned", "3-D Secure abandoned, then retried", "The customer closes the bank's page, then comes back with another card.", []string{"stripe", "webhook", "checkout", "order"}, "stripe"}, threeDSAbandoned},
	{PlaybookInfo{"refund-then-dispute", "Partial refund, then a dispute", "Half the order is refunded. Later the customer disputes the rest with the bank.", []string{"stripe", "webhook", "checkout", "order"}, "stripe"}, refundThenDispute},
	{PlaybookInfo{"renewal-recovered", "Renewal declined, then recovered", "A subscription's card fails at renewal. The customer fixes it some days later.", []string{"stripe", "webhook", "subscribe"}, "stripe"}, renewalRecovered},
	{PlaybookInfo{"email-batch-trouble", "Email provider limits and bounces mid-batch", "While the app sends a batch, the provider answers 429 twice and one address bounces.", []string{"email", "notify"}, "sendgrid, resend, postmark, mailgun, ses"}, emailBatch},
	{PlaybookInfo{"payment-ok-email-down", "Payment works, email is down", "Two services at once: the payment succeeds while the email provider answers 503.", []string{"payments", "webhook", "email", "checkout", "order"}, "a payment and an email mock"}, emailDown},
	{PlaybookInfo{"outage-slow-recovery", "Regional outage with a slow recovery", "The payment provider answers 503, then comes back slowly, then is well.", []string{"payments", "webhook", "checkout", "order"}, "stripe, paypal, paddle, mollie"}, outage},
}

func (r *Run) orderIs(p *purchase, want string) string { return r.until(r.app.Order, p.vars, want) }

// paidBy buys one thing with a good card and returns the held events.
func (r *Run) paidBy() (*purchase, []*Event, error) {
	p, err := r.buy()
	if err != nil {
		return nil, nil, err
	}
	if err := r.customerPays(p, cardGood); err != nil {
		return nil, nil, fmt.Errorf("the customer could not pay: %w", err)
	}
	ev := r.ours()
	if len(ev) == 0 {
		return nil, nil, fmt.Errorf("the payment made no webhook events")
	}
	return p, ev, nil
}

// ours takes the payment mock's held events and sends any others on.
func (r *Run) ours() []*Event {
	var mine, rest []*Event
	for _, e := range r.set.hooks.take() {
		if e.Service == r.pay.srv.cfg.Name {
			mine = append(mine, e)
		} else {
			rest = append(rest, e)
		}
	}
	r.deliver(rest)
	return mine
}

func (r *Run) tookAll(b batch) {
	r.accepts("The app accepts every webhook", b, "A refused webhook is sent again for days, and then the provider turns the endpoint off.")
}

func (r *Run) onePayment() {
	n := r.pay.paid()
	r.check("The customer is charged once", n == 1, fmt.Sprintf("%d payments", n), "The customer pays twice for one order.")
}

func webhookLate(r *Run) error {
	p, ev, err := r.paidBy()
	if err != nil {
		return err
	}
	r.step("%d webhooks are held back", len(ev))
	got, a := r.state(r.app.Order, p.vars)
	r.check("The order can be read while the webhook is missing", a.ok(), a.String(), "The customer lands on an error page right after paying.")
	if a.ok() {
		bad := got != "paid" && got != "unpaid"
		r.check("The order is not marked failed while the webhook is missing", !bad, got, "The customer has paid. A late webhook is normal, not a failure. If this state means \"waiting\", add it to order.values.unpaid.")
	} else {
		r.skip("The order is not marked failed while the webhook is missing", unreadable(r.app.Order, got, a))
	}
	r.tookAll(r.deliver(ev))
	got = r.orderIs(p, "paid")
	r.check("The late webhook completes the order", got == "paid", got, "The order stays open although the money was taken.")
	r.onePayment()
	return nil
}

// same compares two readings of an order, leaving out timestamps.
func same(a, b any) bool {
	return string(jsonBytes(noTimes(clone(a)))) == string(jsonBytes(noTimes(clone(b))))
}

// timeWords end the names of fields that say when, not what: read_at,
// updatedAt, timestamp, modified. A field that only contains such a word, as
// lifetime_credits or update_count do, is kept.
var timeWords = []string{"at", "on", "time", "timestamp", "ts", "date", "datetime", "updated", "modified", "created"}

// words splits snake_case, kebab-case and camelCase into lower-case words.
func words(k string) []string {
	var out []string
	cur := []rune{}
	for i, c := range k {
		upper := c >= 'A' && c <= 'Z'
		if c == '_' || c == '-' || c == '.' || c == ' ' || upper && i > 0 {
			if len(cur) > 0 {
				out = append(out, string(cur))
			}
			cur = cur[:0]
			if !upper {
				continue
			}
		}
		cur = append(cur, []rune(strings.ToLower(string(c)))...)
	}
	if len(cur) > 0 {
		out = append(out, string(cur))
	}
	return out
}

func isTimeField(k string, v any) bool {
	if w := words(k); len(w) > 0 && slices.Contains(timeWords, w[len(w)-1]) {
		return true
	}
	if s, ok := v.(string); ok {
		if _, err := time.Parse(time.RFC3339Nano, s); err == nil {
			return true
		}
	}
	return false
}

func noTimes(v any) any {
	switch t := v.(type) {
	case map[string]any:
		for k, c := range t {
			if isTimeField(k, c) {
				delete(t, k)
				continue
			}
			noTimes(c)
		}
	case []any:
		for _, c := range t {
			noTimes(c)
		}
	}
	return v
}

func webhookDuplicate(r *Run) error {
	p, ev, err := r.paidBy()
	if err != nil {
		return err
	}
	r.tookAll(r.deliver(ev))
	got := r.orderIs(p, "paid")
	if !r.check("The order is paid after the first delivery", got == "paid", got, "The order stays open although the money was taken.") {
		return nil
	}
	r.fulfilledTimes(p, "The first delivery fulfils the order once", 1, "One payment's events fulfilled the order more than once: each event that reports the payment (paid, completed, succeeded) shipped it again. Fulfil once per order, whichever event comes first.")
	r.sleep(300 * time.Millisecond)
	_, before := r.state(r.app.Order, p.vars)
	mails := len(r.mails())
	r.step("every webhook is delivered a second time")
	r.accepts("The app accepts a webhook it has already handled", r.deliver(ev), "Answering a repeat with an error makes the provider keep sending it.")
	r.sleep(500 * time.Millisecond)
	r.fulfilledTimes(p, "The second delivery fulfils nothing more", 1, "The repeated events shipped the order again. Store each event id and ignore repeats.")
	_, after := r.state(r.app.Order, p.vars)
	if before.ok() && after.ok() {
		r.check("The second delivery changes nothing in the order", same(before.body, after.body), "before: "+clip(before.raw, 200)+" after: "+clip(after.raw, 200), "The event was handled twice: stock, credit or shipments are doubled. Store the event id and ignore repeats.")
	} else {
		r.skip("The second delivery changes nothing in the order", "The order could not be read both times (before: "+before.String()+"; after: "+after.String()+"), so a change cannot be seen.")
	}
	switch n := len(r.mails()); {
	case !r.hasMail():
		r.skip("No message is sent twice", "The project has no email mock, so messages cannot be counted.")
	case mails == 0 && n == 0:
		r.skip("No message is sent twice", "The app sent no message for this order, so a repeated one could not be seen.")
	default:
		r.check("No message is sent twice", n == mails, fmt.Sprintf("%d messages after the first delivery, %d after the second", mails, n), "The customer gets two receipts.")
	}
	if s := r.pay.stripe(); s != nil {
		sameEventTwice(r, p, after)
	}
	return nil
}

func webhookOutOfOrder(r *Run) error {
	p, ev, err := r.paidBy()
	if err != nil {
		return err
	}
	slices.Reverse(ev)
	names := make([]string, len(ev))
	for i, e := range ev {
		names[i] = e.Type
	}
	r.step("delivering newest first: %s", strings.Join(names, ", "))
	r.tookAll(r.deliver(ev))
	r.sleep(300 * time.Millisecond)
	got := r.orderIs(p, "paid")
	r.check("The order ends up paid", got == "paid", got, "An older event overwrote a newer one. Providers do not promise an order: read the object's current state instead of trusting the event's position.")
	r.onePayment()
	return nil
}

func webhookNever(r *Run) error {
	p, ev, err := r.paidBy()
	if err != nil {
		return err
	}
	r.step("%d webhooks are lost", len(ev))
	got := r.orderIs(p, "paid")
	r.check("The app finds out about the payment without the webhook", got == "paid", got, "The customer paid and the app does not know. Ask the provider for the payment's state when the customer returns, and sweep open orders on a timer.")
	r.onePayment()
	return nil
}

func chargeTimeout(r *Run) error {
	if err := r.fault(r.pay.srv, &proxy.ChaosRule{ID: "answer-lost", Type: proxy.ChaosLostResponse, Methods: []string{"POST"}, URLPattern: creates, MaxHits: 1}); err != nil {
		return err
	}
	r.step("the provider's answer to the first payment call will be lost")
	from := 0
	if pd := r.pay.paddle(); pd != nil {
		r.pay.with(func() { from = len(pd.order) })
	}
	p, err := r.start()
	if err != nil {
		return err
	}
	if !p.reply.ok() {
		r.step("the app gave up, so the customer clicks again")
		first := p.id
		if p, err = r.start(); err != nil {
			return err
		}
		if p.id == "" {
			p.id = first // the app picked up the payment it had already made
		}
	}
	if r.pay.paddle() != nil || !p.reply.ok() {
		if !r.check("The customer can try again", p.reply.ok() && p.id != "", p.reply.String(), "One dropped connection makes the order impossible to pay.") {
			return nil
		}
	}
	if p.id == "" {
		return fmt.Errorf("the app made no payment at the mock")
	}
	if (r.pay.paddle() != nil && r.paddleCompleted(from) == 0) || (r.pay.paddle() == nil && r.pay.paid() == 0) {
		if err := r.customerPays(p, cardGood); err != nil {
			return fmt.Errorf("the customer could not pay: %w", err)
		}
	}
	// PayPal's capture is the app's call: the lost answer may be that one.
	if r.app.Complete != nil && r.pay.paypal() != nil {
		a := r.ask(r.app.Complete, p.vars)
		r.step("the customer reloads the return page: %s", a)
	}
	r.flush()
	lost, key, shown, again := "", "", "", 0
	calls := r.set.Calls(r.pay.srv.cfg.Name, false, maxCalls)
	slices.Reverse(calls)
	for _, c := range calls {
		if lost == "" && strings.Contains(c.Fault, "answer-lost") {
			if r.pay.paddle() != nil {
				return r.paddleRetryChecks(p, from)
			}
			lost, key, shown = c.Operation+" "+c.Path, c.keyHash, c.IdempotencyKey
			continue
		}
		if lost != "" && c.Operation+" "+c.Path == lost {
			again++
			saw := fmt.Sprintf("first %q, then %q", shown, c.IdempotencyKey)
			if key != c.keyHash && shown == c.IdempotencyKey {
				saw += " (the log hides part of each key; they differ)"
			}
			r.check("The retry carries the same idempotency key", key != "" && c.keyHash == key, saw, "Without the same key the provider cannot tell a retry from a new payment, and does the work twice.")
			break
		}
	}
	if lost == "" {
		return fmt.Errorf("the app made no payment call, so no answer could be lost")
	}
	if again == 0 {
		r.skip("The retry carries the same idempotency key", "The app did not repeat the call.")
	}
	r.onePayment()
	got := r.orderIs(p, "paid")
	r.check("The order ends up paid", got == "paid", got, "The money was taken and the order does not show it.")
	return nil
}

func threeDSAbandoned(r *Run) error {
	p, err := r.buy()
	if err != nil {
		return err
	}
	if err := r.customerPays(p, card3DS); err != nil {
		return fmt.Errorf("the customer could not reach 3-D Secure: %w", err)
	}
	r.step("the customer closes the bank's page")
	r.tookAll(r.flush())
	r.sleep(500 * time.Millisecond)
	r.isNot("The order is not paid when 3-D Secure is abandoned", r.app.Order, p.vars, "paid", "The app ships goods nobody paid for. requires_action is not success.")
	if n := r.pay.paid(); n != 0 {
		return fmt.Errorf("the mock took a payment it should not have")
	}
	if err := r.customerPays(p, cardGood); err != nil {
		r.check("The customer can pay with another card", false, err.Error(), "An abandoned attempt blocks the order for good.")
		return nil
	}
	r.flush()
	got := r.orderIs(p, "paid")
	r.check("The customer can pay with another card", got == "paid", got, "An abandoned attempt blocks the order for good.")
	r.onePayment()
	return nil
}

func refundThenDispute(r *Run) error {
	p, ev, err := r.paidBy()
	if err != nil {
		return err
	}
	r.deliver(ev)
	if got := r.orderIs(p, "paid"); got != "paid" {
		return fmt.Errorf("the order was not paid to begin with (%s); run webhook-late first", got)
	}
	s := r.pay.stripe()
	var ch object
	var half int64
	r.pay.with(func() {
		for _, o := range s.objs {
			if o["object"] == "charge" && o["status"] == "succeeded" {
				ch = o
			}
		}
		half = toInt(ch["amount"]) / 2
	})
	if r.app.Refund != nil {
		v := map[string]string{"order": p.order, "amount": fmt.Sprint(half)}
		a := r.ask(r.app.Refund, v)
		r.step("the app refunds %d: %s", half, a)
	}
	var refunded int64
	r.pay.with(func() { refunded = toInt(ch["amount_refunded"]) })
	if refunded == 0 {
		if r.app.Refund != nil {
			r.check("The app's refund reaches the provider", false, "nothing was refunded", "The app says it refunded the customer, and no money moved.")
		}
		r.step("half is refunded from the provider's dashboard")
		r.pay.with(func() {
			q := &Req{Form: object{"charge": ch["id"], "amount": fmt.Sprint(half)}}
			s.used = map[string]bool{}
			s.createRefund(q)
		})
	}
	r.tookAll(r.flush())
	r.sleep(300 * time.Millisecond)
	if len(r.app.Order.Values["refunded"]) == 0 {
		r.skip("A partial refund does not mark the order fully refunded", "order.values.refunded is not set in "+AppFile+", so agnt does not know what a refunded order looks like here.")
	} else {
		r.isNot("A partial refund does not mark the order fully refunded", r.app.Order, p.vars, "refunded", "charge.refunded is sent for partial refunds too. Compare amount_refunded with amount.")
	}
	r.step("the customer disputes the rest with the bank")
	r.pay.with(func() { s.openDispute(ch, 0, "fraudulent") })
	r.accepts("The app accepts the dispute webhook", r.flush(), "A dispute has a deadline. An app that fails on the event misses it.")
	if len(r.app.Order.Values["disputed"]) == 0 {
		r.skip("The order shows the dispute", "order.values.disputed is not set in "+AppFile+", so agnt does not know what a disputed order looks like here.")
	} else {
		got := r.orderIs(p, "disputed")
		r.check("The order shows the dispute", got == "disputed", got, "Nobody in the shop knows there is a dispute to answer.")
	}
	return nil
}

// subscribeActive has the customer subscribe through the app and pay. It
// returns the subscription once the app shows it active, or nil when it never
// does (that check is recorded).
func (r *Run) subscribeActive() (object, map[string]string, error) {
	a := r.ask(r.app.Subscribe, nil)
	r.step("customer subscribes: %s", a)
	if !a.ok() {
		return nil, nil, fmt.Errorf("the app's subscribe request failed before any fault: %s", a)
	}
	s := r.pay.stripe()
	var sub object
	find := func() {
		for i := len(s.order) - 1; i >= 0; i-- {
			if o := s.get(s.order[i], "subscription"); o != nil {
				sub = o
				return
			}
		}
	}
	var fail string
	r.pay.with(func() {
		for i := len(s.order) - 1; i >= 0; i-- {
			if o := s.get(s.order[i], "checkout.session"); o != nil && o["mode"] == "subscription" && o["status"] == "open" {
				fail = s.paySession(o, testCards[cardGood], "customer@example.com", false)
				break
			}
		}
		find()
		if sub == nil {
			return
		}
		if sub["status"] == "incomplete" {
			inv := s.objs[str(sub["latest_invoice"])]
			pm := s.keep(s.newPM(testCards[cardGood]))
			s.attachTo(pm, str(sub["customer"]))
			sub["default_payment_method"] = pm["id"]
			s.payInvoice(inv, str(pm["id"]), false, false)
		}
	})
	if fail != "" || sub == nil {
		return nil, nil, fmt.Errorf("no subscription was started at the mock. %s", fail)
	}
	vars := map[string]string{"account": str(dig(a.body, strings.Split(orDefault(r.app.AccountID, "id"), ".")...))}
	r.tookAll(r.flush())
	got := r.until(r.app.Account, vars, "active")
	if !r.check("The subscription starts active", got == "active", got, "The customer paid and has no access.") {
		return nil, vars, nil
	}
	return sub, vars, nil
}

func renewalRecovered(r *Run) error {
	sub, vars, err := r.subscribeActive()
	if err != nil || sub == nil {
		return err
	}
	s := r.pay.stripe()
	var got string
	renew := func(card string) {
		r.pay.with(func() {
			pm := s.keep(s.newPM(testCards[card]))
			pm["customer"], pm["_set_up"] = sub["customer"], true
			sub["default_payment_method"] = pm["id"]
		})
	}
	renew("4000000000000341")
	r.set.advance(32 * 24 * time.Hour)
	r.step("a month passes; the renewal is declined")
	r.pay.with(func() { s.renew(sub) })
	r.tookAll(r.flush())
	if len(r.app.Account.Values["past_due"]) == 0 {
		r.skip("The app shows the failed renewal", "account.values.past_due is not set in "+AppFile+".")
	} else {
		got = r.until(r.app.Account, vars, "past_due")
		r.check("The app shows the failed renewal", got == "past_due", got, "The customer is not asked for a new card, and the subscription ends without anyone noticing.")
	}
	renew(cardGood)
	r.set.advance(3 * 24 * time.Hour)
	r.step("three days later the customer's new card works")
	r.pay.with(func() {
		s.payInvoice(s.objs[str(sub["latest_invoice"])], str(sub["default_payment_method"]), true, false)
	})
	r.tookAll(r.flush())
	got = r.until(r.app.Account, vars, "active")
	r.check("The subscription is active again", got == "active", got, "The customer has paid and is still locked out.")
	return nil
}

func emailBatch(r *Run) error {
	to := slices.Clone(r.app.Notify.Recipients)
	dead := to[r.rng.IntN(len(to)-1)] // never the last, so there is mail after it
	r.mail.mu.Lock()
	b := senderOf(r.mail.prov)
	b.bounces = []string{strings.ToLower(bare(dead))}
	r.mail.mu.Unlock()
	if err := r.fault(r.mail, &proxy.ChaosRule{ID: "rate-limited", Type: proxy.ChaosHTTPError, ErrorCodes: []int{429}, Methods: []string{"POST"}, URLPattern: sends, MaxHits: 2}); err != nil {
		return err
	}
	r.step("the provider will refuse two sends with 429, and %s bounces", dead)
	a := r.ask(&r.app.Notify.appRequest, nil)
	r.step("the app sends its batch: %s", a)
	count := func() (map[string]int, int) {
		n, got := map[string]int{}, 0
		for _, m := range r.mails() {
			for _, x := range m.To {
				n[strings.ToLower(bare(x))]++
			}
		}
		for _, x := range to {
			if n[strings.ToLower(bare(x))] > 0 {
				got++
			}
		}
		return n, got
	}
	end := time.Now().Add(time.Duration(r.app.WaitSeconds) * time.Second)
	n, got := count()
	for got < len(to) && time.Now().Before(end) && r.ctx.Err() == nil {
		r.sleep(200 * time.Millisecond)
		n, got = count()
	}
	// Everyone has one now, or the time is up. A batch sent again can still
	// be arriving: wait until nothing more comes for a second.
	total := func() int { return len(r.mails()) }
	for last, quiet, stop := total(), time.Now(), time.Now().Add(5*time.Second); time.Since(quiet) < time.Second && time.Now().Before(stop) && r.ctx.Err() == nil; {
		r.sleep(200 * time.Millisecond)
		if now := total(); now != last {
			last, quiet = now, time.Now()
		}
	}
	n, got = count()
	if calls := r.set.Calls(r.mail.cfg.Name, false, 5); len(calls) == 0 {
		return fmt.Errorf("the app sent nothing to the %s mock. Is it pointed at %s?", r.mail.prov.Info().Title, r.mail.URL())
	}
	sent := r.flush()
	var missed, twice []string
	for _, x := range to {
		switch c := n[strings.ToLower(bare(x))]; {
		case c == 0:
			missed = append(missed, x)
		case c > 1:
			twice = append(twice, x)
		}
	}
	r.check("Everyone in the batch is sent to", len(missed) == 0, "missed: "+strings.Join(missed, ", "), "The batch lost people at the rate limit. Wait as long as the 429 asks, then send the rest.")
	if got == 0 {
		r.skip("Nobody is sent to twice", "Nobody in the batch was sent to, so a repeat could not be seen.")
	} else {
		r.check("Nobody is sent to twice", len(twice) == 0, "twice: "+strings.Join(twice, ", "), "The whole batch was sent again after the 429, instead of what was refused.")
	}
	var bounces batch
	for _, t := range sent.types {
		if isBounce(t) {
			bounces.types = append(bounces.types, t)
			if slices.ContainsFunc(sent.refused, func(s string) bool { return strings.HasPrefix(s, t+":") }) {
				bounces.refused = append(bounces.refused, t)
			}
		}
	}
	switch {
	case r.mail.cfg.Webhook == "":
		r.skip("The app accepts the bounce webhook", "The "+r.mail.cfg.Name+" mock has no webhook URL in .agnt.kdl.")
	case len(bounces.types) == 0:
		r.skip("The app accepts the bounce webhook", "No bounce webhook was sent: the "+r.mail.prov.Info().Title+" mock sends none, or the app never mailed "+dead+".")
	default:
		r.accepts("The app accepts the bounce webhook", bounces, "An app that never learns of bounces keeps mailing dead addresses until the provider suspends it.")
	}
	return nil
}

func emailDown(r *Run) error {
	if err := r.fault(r.mail, &proxy.ChaosRule{ID: "email-down", Type: proxy.ChaosHTTPError, ErrorCodes: []int{503}, URLPattern: sends}); err != nil {
		return err
	}
	r.step("the email provider is down")
	p, ev, err := r.paidBy()
	if err != nil {
		return err
	}
	r.deliver(ev)
	got := r.orderIs(p, "paid")
	r.check("The order is paid although email is down", got == "paid", got, "A failed receipt undid or blocked a real payment. Take the payment first, queue the email.")
	tried := slices.ContainsFunc(r.set.Calls(r.mail.cfg.Name, false, maxCalls), func(c Call) bool { return c.Fault != "" })
	if err := r.fault(r.mail); err != nil {
		return err
	}
	r.step("the email provider is back; the provider sends its webhooks again")
	r.deliver(ev)
	if !tried {
		r.skip("The receipt is sent once email is back", "The app did not try to send an email for this order.")
	} else {
		end := time.Now().Add(time.Duration(r.app.WaitSeconds) * time.Second)
		for len(r.mails()) == 0 && time.Now().Before(end) && r.ctx.Err() == nil {
			r.sleep(200 * time.Millisecond)
		}
		r.sleep(300 * time.Millisecond)
		n := len(r.mails())
		r.check("The receipt is sent once email is back", n == 1, fmt.Sprintf("%d messages", n), "The receipt was lost, or sent more than once.")
	}
	r.onePayment()
	return nil
}

func outage(r *Run) error {
	all := func(c *proxy.ChaosRule) *proxy.ChaosRule {
		c.URLPattern = `^/(v[0-9]|transactions|customers|prices|products|adjustments)`
		return c
	}
	if err := r.fault(r.pay.srv, all(&proxy.ChaosRule{ID: "region-down", Type: proxy.ChaosHTTPError, ErrorCodes: []int{503}})); err != nil {
		return err
	}
	r.step("the payment provider answers 503 to everything")
	p, err := r.start()
	if err != nil {
		return err
	}
	if len(r.set.Calls(r.pay.srv.cfg.Name, false, 1)) == 0 {
		return fmt.Errorf("the app did not call the %s mock. Is it pointed at %s?", r.pay.srv.prov.Info().Title, r.pay.srv.URL())
	}
	r.check("The app answers the customer during the outage", p.reply.err == nil && p.reply.took < 30*time.Second, fmt.Sprintf("%s after %.1fs", p.reply, p.reply.took.Seconds()), "The page hangs. Set a timeout on calls to the provider and say that payments are unavailable.")
	r.check("The app does not claim the checkout worked", !p.reply.ok(), p.reply.String(), "The customer is sent on to a payment that does not exist.")
	slow := 1500 + r.rng.IntN(1500)
	if err := r.fault(r.pay.srv, all(&proxy.ChaosRule{ID: "slow-recovery", Type: proxy.ChaosLatency, MinLatencyMs: slow, MaxLatencyMs: slow + 500}),
		&proxy.ChaosRule{ID: "still-flaky", Type: proxy.ChaosHTTPError, ErrorCodes: []int{503}, URLPattern: creates, MaxHits: 1}); err != nil {
		return err
	}
	r.step("it comes back slowly: about %d ms a call, and the next payment call still fails", slow)
	p2, err := r.start()
	if err != nil {
		return err
	}
	if !p2.reply.ok() || p2.id == "" {
		r.step("the customer tries once more")
		if p2, err = r.start(); err != nil {
			return err
		}
	}
	if !r.check("The customer can buy again once the provider is slow but up", p2.reply.ok() && p2.id != "", p2.reply.String(), "The app stays broken after the provider is back.") {
		return nil
	}
	if err := r.customerPays(p2, cardGood); err != nil {
		return fmt.Errorf("the customer could not pay: %w", err)
	}
	if err := r.fault(r.pay.srv); err != nil {
		return err
	}
	r.step("the provider is well again")
	r.flush()
	got := r.orderIs(p2, "paid")
	r.check("The order ends up paid", got == "paid", got, "The money was taken and the order does not show it.")
	r.onePayment()
	return nil
}

// isBounce says whether an email event reports a bounce, in each provider's
// words: bounce (SendGrid), email.bounced (Resend), Bounce (Postmark), failed
// (Mailgun).
func isBounce(t string) bool {
	return strings.Contains(strings.ToLower(t), "bounce") || t == "failed"
}
