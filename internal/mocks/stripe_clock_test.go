package mocks

import (
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"
)

// clockRig is a Stripe mock with a monthly price and a test clock.
type clockRig struct {
	*rig
	price string
	clock string
	start int64
}

func newClockRig(t *testing.T) *clockRig {
	r := &clockRig{rig: newRig(t, "stripe")}
	prod := r.must(r.stripe("POST", "/v1/products", "name=Plan"), 200)
	r.price = str(r.must(r.stripe("POST", "/v1/prices", "product="+str(prod["id"])+"&currency=usd&unit_amount=900&recurring[interval]=month"), 200)["id"])
	r.start = time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC).Unix()
	r.clock = str(r.must(r.stripe("POST", "/v1/test_helpers/test_clocks", fmt.Sprintf("frozen_time=%d&name=Annual", r.start)), 200)["id"])
	return r
}

// customer makes a customer on the clock, with a payment method from a
// test card number (pm_card_...) or none.
func (r *clockRig) customer(pm string) string {
	form := "email=c@example.com&test_clock=" + r.clock
	if pm != "" {
		form += "&payment_method=" + pm
	}
	frozen := toInt(r.must(r.stripe("GET", "/v1/test_helpers/test_clocks/"+r.clock, ""), 200)["frozen_time"])
	c := r.must(r.stripe("POST", "/v1/customers", form), 200)
	if c["test_clock"] != r.clock || toInt(c["created"]) != frozen {
		r.t.Fatalf("customer on the clock: test_clock=%v created=%v", c["test_clock"], c["created"])
	}
	id := str(c["id"])
	if pm != "" {
		l := r.must(r.stripe("GET", "/v1/payment_methods?customer="+id, ""), 200)
		saved := str(dig(asList(l["data"])[0], "id"))
		r.must(r.stripe("POST", "/v1/customers/"+id, "invoice_settings[default_payment_method]="+saved), 200)
	}
	return id
}

// advance moves the clock and waits for it to be ready, as an app must.
func (r *clockRig) advance(to int64) {
	r.t.Helper()
	c := r.must(r.stripe("POST", "/v1/test_helpers/test_clocks/"+r.clock+"/advance", fmt.Sprintf("frozen_time=%d", to)), 200)
	if c["status"] != "advancing" || toInt(dig(c, "status_details", "advancing", "target_frozen_time")) != to {
		r.t.Fatalf("advance answered %v %v", c["status"], c["status_details"])
	}
	end := time.Now().Add(10 * time.Second)
	for {
		c = r.must(r.stripe("GET", "/v1/test_helpers/test_clocks/"+r.clock, ""), 200)
		if c["status"] == "ready" {
			break
		}
		if time.Now().After(end) {
			r.t.Fatal("the clock never became ready")
		}
		time.Sleep(50 * time.Millisecond)
	}
	if toInt(c["frozen_time"]) != to {
		r.t.Fatalf("frozen_time %v, want %d", c["frozen_time"], to)
	}
}

// switchCard makes a test card the customer's default for later payments.
func (r *clockRig) switchCard(cus, pm string) {
	r.t.Helper()
	saved := r.must(r.stripe("POST", "/v1/payment_methods/"+pm+"/attach", "customer="+cus), 200)
	r.must(r.stripe("POST", "/v1/customers/"+cus, "invoice_settings[default_payment_method]="+str(saved["id"])), 200)
}

func (r *clockRig) sub(id string) map[string]any {
	return r.must(r.stripe("GET", "/v1/subscriptions/"+id+"?expand[]=latest_invoice", ""), 200)
}

// events lists the event types sent so far, oldest first.
func (r *clockRig) events() []string {
	l := r.must(r.stripe("GET", "/v1/events?limit=100", ""), 200)
	var out []string
	for _, e := range asList(l["data"]) {
		out = append(out, str(dig(e, "type")))
	}
	slices.Reverse(out)
	return out
}

const oneDay = int64(86400)

// A trial with a card: the warning three days before, then the first paid
// period, then a renewal, all at the clock's time.
func TestTestClockTrialThenRenewal(t *testing.T) {
	r := newClockRig(t)
	cus := r.customer("pm_card_visa")
	sub := r.must(r.stripe("POST", "/v1/subscriptions", "customer="+cus+"&items[0][price]="+r.price+"&trial_period_days=7"), 200)
	id := str(sub["id"])
	if sub["status"] != "trialing" || sub["test_clock"] != r.clock || toInt(sub["trial_end"]) != r.start+7*oneDay {
		t.Fatalf("new subscription: %v %v trial_end=%v", sub["status"], sub["test_clock"], sub["trial_end"])
	}
	r.advance(r.start + 3*oneDay)
	if slices.Contains(r.events(), "customer.subscription.trial_will_end") {
		t.Fatal("trial_will_end before the three-oneDay window")
	}
	r.advance(r.start + 5*oneDay)
	if !slices.Contains(r.events(), "customer.subscription.trial_will_end") {
		t.Fatal("no trial_will_end three days before the trial ends")
	}
	r.advance(r.start + 8*oneDay)
	s := r.sub(id)
	if s["status"] != "active" || dig(s, "latest_invoice", "status") != "paid" || toInt(dig(s, "latest_invoice", "amount_paid")) != 900 {
		t.Fatalf("after the trial: %v, invoice %v paid %v", s["status"], dig(s, "latest_invoice", "status"), dig(s, "latest_invoice", "amount_paid"))
	}
	if got := toInt(dig(s, "latest_invoice", "created")); got != r.start+7*oneDay {
		t.Errorf("the first invoice was made at %d, want the trial's end %d (the clock's time, not the real one)", got, r.start+7*oneDay)
	}
	firstEnd := periodEnd(s)
	r.advance(firstEnd + 3600)
	s = r.sub(id)
	if periodEnd(s) <= firstEnd || dig(s, "latest_invoice", "billing_reason") != "subscription_cycle" || dig(s, "latest_invoice", "status") != "paid" {
		t.Fatalf("no renewal: period end %v, invoice %v %v", periodEnd(s), dig(s, "latest_invoice", "billing_reason"), dig(s, "latest_invoice", "status"))
	}
	// Two intervals of the monthly subscription, at most.
	c := r.must(r.stripe("GET", "/v1/test_helpers/test_clocks/"+r.clock, ""), 200)
	far := time.Unix(toInt(c["frozen_time"]), 0).UTC().AddDate(0, 2, 2).Unix()
	if p := r.stripe("POST", "/v1/test_helpers/test_clocks/"+r.clock+"/advance", fmt.Sprintf("frozen_time=%d", far)); p.Code != 400 || !strings.Contains(p.Raw, "two intervals") {
		t.Errorf("advancing past two intervals: %d %s", p.Code, p.Raw)
	}
	if p := r.stripe("POST", "/v1/test_helpers/test_clocks/"+r.clock+"/advance", fmt.Sprintf("frozen_time=%d", r.start)); p.Code != 400 {
		t.Errorf("moving the clock back: %d %s", p.Code, p.Raw)
	}
}

// Objects made on a test clock are left out of list calls unless the query
// names their customer, subscription or clock.
func TestTestClockListsLeaveItsObjectsOut(t *testing.T) {
	r := newClockRig(t)
	cus := r.customer("pm_card_visa")
	r.must(r.stripe("POST", "/v1/subscriptions", "customer="+cus+"&items[0][price]="+r.price), 200)
	plain := str(r.must(r.stripe("POST", "/v1/customers", "email=p@example.com"), 200)["id"])
	ids := func(p reply) []string {
		var out []string
		for _, o := range asList(r.must(p, 200)["data"]) {
			out = append(out, str(dig(o, "id")))
		}
		return out
	}
	if got := ids(r.stripe("GET", "/v1/customers", "")); slices.Contains(got, cus) || !slices.Contains(got, plain) {
		t.Errorf("customers: %v", got)
	}
	if got := ids(r.stripe("GET", "/v1/customers?test_clock="+r.clock, "")); !slices.Contains(got, cus) {
		t.Errorf("customers on the clock: %v", got)
	}
	if got := ids(r.stripe("GET", "/v1/invoices", "")); len(got) != 0 {
		t.Errorf("invoices without a clause: %v", got)
	}
	if got := ids(r.stripe("GET", "/v1/invoices?customer="+cus, "")); len(got) != 1 {
		t.Errorf("invoices for the customer: %v", got)
	}
	// Three customers per clock.
	r.customer("")
	r.customer("")
	if p := r.stripe("POST", "/v1/customers", "test_clock="+r.clock); p.Code != 400 {
		t.Errorf("a fourth customer on the clock: %d %s", p.Code, p.Raw)
	}
	// Deleting the clock deletes its customers.
	r.must(r.stripe("DELETE", "/v1/test_helpers/test_clocks/"+r.clock, ""), 200)
	if p := r.stripe("GET", "/v1/customers/"+cus, ""); p.Code != 404 {
		t.Errorf("the clock's customer after the clock was deleted: %d", p.Code)
	}
}

// A renewal that keeps failing: past_due, eight Smart Retries within two
// weeks, then the account's outcome.
func TestTestClockDunningSmartRetries(t *testing.T) {
	r := newClockRig(t)
	cus := r.customer("pm_card_visa")
	sub := r.must(r.stripe("POST", "/v1/subscriptions", "customer="+cus+"&items[0][price]="+r.price), 200)
	id := str(sub["id"])
	r.switchCard(cus, "pm_card_chargeCustomerFail")
	if sub["status"] != "active" {
		t.Fatalf("the first payment: %v", sub["status"])
	}
	end := periodEnd(sub)
	r.advance(end + 60)
	s := r.sub(id)
	inv := asMap(s["latest_invoice"])
	if s["status"] != "past_due" || toInt(inv["attempt_count"]) != 1 {
		t.Fatalf("after the failed renewal: %v attempts %v", s["status"], inv["attempt_count"])
	}
	if next := toInt(inv["next_payment_attempt"]); next != end+smartWindow/smartRetries {
		t.Errorf("next_payment_attempt %d, want %d", next, end+smartWindow/smartRetries)
	}
	r.advance(end + 13*oneDay)
	s = r.sub(id)
	if s["status"] != "past_due" || toInt(dig(s, "latest_invoice", "attempt_count")) < 7 {
		t.Fatalf("oneDay 13: %v attempts %v", s["status"], dig(s, "latest_invoice", "attempt_count"))
	}
	r.advance(end + 15*oneDay)
	s = r.sub(id)
	if s["status"] != "canceled" || dig(s, "cancellation_details", "reason") != "payment_failed" || toInt(dig(s, "latest_invoice", "attempt_count")) != 9 {
		t.Fatalf("after the retries: %v %v attempts %v", s["status"], dig(s, "cancellation_details", "reason"), dig(s, "latest_invoice", "attempt_count"))
	}
	ev := r.events()
	if n := strings.Count(strings.Join(ev, " "), "invoice.payment_failed"); n != 9 {
		t.Errorf("%d invoice.payment_failed events, want 9 (the renewal and 8 retries)", n)
	}
	if ev[len(ev)-1] != "test_helpers.test_clock.ready" || !slices.Contains(ev, "customer.subscription.deleted") {
		t.Errorf("events end %v", ev[max(0, len(ev)-4):])
	}
}

// A custom schedule with the unpaid outcome, and a retry that recovers once
// the customer has a new card.
func TestTestClockCustomRetriesRecoverAndUnpaid(t *testing.T) {
	r := newClockRig(t)
	if _, err := r.set.Trigger("stripe", "retry_settings", map[string]any{"days": []any{3.0, 5.0}, "outcome": "unpaid"}); err != nil {
		t.Fatal(err)
	}
	cus := r.customer("pm_card_visa")
	id := str(r.must(r.stripe("POST", "/v1/subscriptions", "customer="+cus+"&items[0][price]="+r.price), 200)["id"])
	r.switchCard(cus, "pm_card_chargeCustomerFail")
	end := periodEnd(r.sub(id))
	r.advance(end + 60)
	// The retry is 3 days after the failed attempt, which ran at the period's
	// end.
	if toInt(dig(r.sub(id), "latest_invoice", "next_payment_attempt")) != end+3*oneDay {
		t.Errorf("next_payment_attempt %v, want %d", dig(r.sub(id), "latest_invoice", "next_payment_attempt"), end+3*oneDay)
	}
	// A new card before the first retry: the retry pays.
	r.switchCard(cus, "pm_card_visa")
	r.advance(end + 4*oneDay)
	s := r.sub(id)
	if s["status"] != "active" || dig(s, "latest_invoice", "status") != "paid" {
		t.Fatalf("after the retry with a new card: %v, invoice %v", s["status"], dig(s, "latest_invoice", "status"))
	}

	// Another customer never fixes it: two retries, then unpaid.
	cus2 := r.customer("pm_card_visa")
	id2 := str(r.must(r.stripe("POST", "/v1/subscriptions", "customer="+cus2+"&items[0][price]="+r.price), 200)["id"])
	r.switchCard(cus2, "pm_card_chargeCustomerFail")
	end2 := periodEnd(r.sub(id2))
	r.advance(end2 + 60)
	r.advance(end2 + 9*oneDay)
	if s := r.sub(id2); s["status"] != "unpaid" || toInt(dig(s, "latest_invoice", "attempt_count")) != 3 {
		t.Fatalf("after the custom retries: %v attempts %v", s["status"], dig(s, "latest_invoice", "attempt_count"))
	}
}

// A free trial with no card ends as its trial_settings say.
func TestTestClockTrialWithoutCard(t *testing.T) {
	r := newClockRig(t)
	want := map[string]string{"cancel": "canceled", "pause": "paused", "create_invoice": "past_due"}
	var ids []string
	for _, b := range []string{"cancel", "pause", "create_invoice"} {
		cus := r.customer("")
		sub := r.must(r.stripe("POST", "/v1/subscriptions", "customer="+cus+"&items[0][price]="+r.price+"&trial_period_days=7&trial_settings[end_behavior][missing_payment_method]="+b), 200)
		ids = append(ids, str(sub["id"]))
	}
	r.advance(r.start + 8*oneDay)
	for i, b := range []string{"cancel", "pause", "create_invoice"} {
		if got := r.sub(ids[i])["status"]; got != want[b] {
			t.Errorf("%s: %v, want %s", b, got, want[b])
		}
	}
	if !slices.Contains(r.events(), "customer.subscription.paused") {
		t.Error("no customer.subscription.paused")
	}
	if p := r.stripe("POST", "/v1/subscriptions", "customer=cus_x&items[0][price]="+r.price+"&trial_period_days=7&trial_settings[end_behavior][missing_payment_method]=nap"); p.Code != 400 && p.Code != 404 {
		t.Errorf("an unknown end behaviour: %d", p.Code)
	}
}

// Without a test clock, the shared clock drives the same schedule.
func TestAdvanceTimeRenewsSubscriptions(t *testing.T) {
	r := newRig(t, "stripe")
	prod := r.must(r.stripe("POST", "/v1/products", "name=Plan"), 200)
	price := str(r.must(r.stripe("POST", "/v1/prices", "product="+str(prod["id"])+"&currency=usd&unit_amount=900&recurring[interval]=week"), 200)["id"])
	cus := str(r.must(r.stripe("POST", "/v1/customers", "payment_method=pm_card_visa"), 200)["id"])
	pm := str(dig(asList(r.must(r.stripe("GET", "/v1/payment_methods?customer="+cus, ""), 200)["data"])[0], "id"))
	r.must(r.stripe("POST", "/v1/customers/"+cus, "invoice_settings[default_payment_method]="+pm), 200)
	id := str(r.must(r.stripe("POST", "/v1/subscriptions", "customer="+cus+"&items[0][price]="+price), 200)["id"])
	out, err := r.set.Trigger("stripe", "advance_time", map[string]any{"by": "15d"})
	if err != nil {
		t.Fatal(err)
	}
	if ran := out.(map[string]any)["ran"].(map[string][]string)["stripe"]; len(ran) != 2 {
		t.Errorf("ran %v, want two weekly renewals", ran)
	}
	l := r.must(r.stripe("GET", "/v1/invoices?subscription="+id, ""), 200)
	if n := len(asList(l["data"])); n != 3 {
		t.Errorf("%d invoices, want 3 (the first and two renewals)", n)
	}
}

// After a hard decline the retries keep their schedule and count, but charge
// nothing until the customer has a new payment method.
func TestTestClockHardDeclineWaitsForNewCard(t *testing.T) {
	r := newClockRig(t)
	cus := r.customer("pm_card_visa")
	id := str(r.must(r.stripe("POST", "/v1/subscriptions", "customer="+cus+"&items[0][price]="+r.price), 200)["id"])
	srv := r.set.Server("stripe")
	srv.mu.Lock()
	s := srv.prov.(*stripe)
	lost := s.keep(s.newPM(testCards["4000000000009987"]))
	lost["customer"] = cus
	s.objs[id]["default_payment_method"] = lost["id"]
	srv.mu.Unlock()
	end := periodEnd(r.sub(id))
	r.advance(end + 60)
	r.advance(end + 6*oneDay)
	inv := asMap(r.sub(id)["latest_invoice"])
	failed := strings.Count(strings.Join(r.events(), " "), "charge.failed")
	if toInt(inv["attempt_count"]) < 3 || failed != 1 {
		t.Fatalf("after a lost-card decline: %v attempts, %d charges failed (want several attempts and one charge)", inv["attempt_count"], failed)
	}
	srv.mu.Lock()
	good := s.keep(s.newPM(testCards["4242424242424242"]))
	good["customer"] = cus
	s.objs[id]["default_payment_method"] = good["id"]
	srv.mu.Unlock()
	r.advance(end + 9*oneDay)
	if st := r.sub(id); st["status"] != "active" || dig(st, "latest_invoice", "status") != "paid" {
		t.Fatalf("after the new card: %v, invoice %v", st["status"], dig(st, "latest_invoice", "status"))
	}
}
