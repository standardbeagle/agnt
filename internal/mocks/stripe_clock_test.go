package mocks

import (
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/testutil/bubble"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

// These tests inspect events through the API and need no webhook listener.
func newScheduleRig(t *testing.T) *rig {
	t.Helper()
	return &rig{t: t, set: openWith(t, ServiceConfig{Name: "stripe"})}
}

// clockRig is a Stripe mock with a monthly price and a test clock.
type clockRig struct {
	*rig
	price string
	clock string
	start int64
}

func newClockRig(t *testing.T) *clockRig {
	r := &clockRig{rig: newScheduleRig(t)}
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
	wait.Until(r.t, "Stripe test clock ready", func() bool {
		c = r.must(r.stripe("GET", "/v1/test_helpers/test_clocks/"+r.clock, ""), 200)
		return c["status"] == "ready"
	})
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
	bubble.Test(t, func(t *testing.T) {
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
	})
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
	for query, want := range map[string]int{"": 0, "?customer=" + cus: 1, "?test_clock=" + r.clock: 1} {
		if got := ids(r.stripe("GET", "/v1/subscriptions"+query, "")); len(got) != want {
			t.Errorf("subscriptions%s: %v", query, got)
		}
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
	bubble.Test(t, func(t *testing.T) {
		r := newClockRig(t)
		cus := r.customer("pm_card_visa")
		sub := r.must(r.stripe("POST", "/v1/subscriptions", "customer="+cus+"&items[0][price]="+r.price), 200)
		id := str(sub["id"])
		r.switchCard(cus, "pm_card_chargeCustomerFail")
		if sub["status"] != "active" {
			t.Fatalf("the first payment: %v", sub["status"])
		}
		end := periodEnd(sub)
		r.advance(end + 3660)
		s := r.sub(id)
		inv := asMap(s["latest_invoice"])
		if s["status"] != "past_due" || toInt(inv["attempt_count"]) != 1 {
			t.Fatalf("after the failed renewal: %v attempts %v", s["status"], inv["attempt_count"])
		}
		if next := toInt(inv["next_payment_attempt"]); next != end+3600+smartWindow/smartRetries {
			t.Errorf("next_payment_attempt %d, want %d", next, end+3600+smartWindow/smartRetries)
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
	})
}

// A custom schedule with the unpaid outcome, and a retry that recovers once
// the customer has a new card.
func TestTestClockCustomRetriesRecoverAndUnpaid(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		r := newClockRig(t)
		if _, err := r.set.Trigger("stripe", "retry_settings", map[string]any{"days": []any{3.0, 5.0}, "outcome": "unpaid"}); err != nil {
			t.Fatal(err)
		}
		cus := r.customer("pm_card_visa")
		id := str(r.must(r.stripe("POST", "/v1/subscriptions", "customer="+cus+"&items[0][price]="+r.price), 200)["id"])
		r.switchCard(cus, "pm_card_chargeCustomerFail")
		end := periodEnd(r.sub(id))
		r.advance(end + 3660)
		// The retry is 3 days after the failed attempt, one hour after the period ended.
		if toInt(dig(r.sub(id), "latest_invoice", "next_payment_attempt")) != end+3600+3*oneDay {
			t.Errorf("next_payment_attempt %v, want %d", dig(r.sub(id), "latest_invoice", "next_payment_attempt"), end+3600+3*oneDay)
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
		r.advance(end2 + 3660)
		r.advance(end2 + 9*oneDay)
		if s := r.sub(id2); s["status"] != "unpaid" || toInt(dig(s, "latest_invoice", "attempt_count")) != 3 {
			t.Fatalf("after the custom retries: %v attempts %v", s["status"], dig(s, "latest_invoice", "attempt_count"))
		}
	})
}

// A free trial with no card ends as its trial_settings say.
func TestTestClockTrialWithoutCard(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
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
		inv := asMap(r.sub(ids[2])["latest_invoice"])
		if inv["status"] != "open" || toInt(inv["attempt_count"]) != 1 || toInt(inv["next_payment_attempt"]) != r.start+7*oneDay+3600+smartWindow/smartRetries || !slices.Contains(r.events(), "invoice.payment_failed") {
			t.Fatalf("trial without card: %v %v %v", inv["status"], inv["attempt_count"], inv["next_payment_attempt"])
		}
		if !slices.Contains(r.events(), "customer.subscription.paused") {
			t.Error("no customer.subscription.paused")
		}
		if p := r.stripe("POST", "/v1/subscriptions", "customer="+str(r.sub(ids[0])["customer"])+"&items[0][price]="+r.price+"&trial_period_days=7&trial_settings[end_behavior][missing_payment_method]=nap"); p.Code != 400 || !strings.Contains(p.Raw, "missing_payment_method") {
			t.Errorf("an unknown end behaviour: %d", p.Code)
		}
	})
}

// Without a test clock, the shared clock drives the same schedule.
func TestAdvanceTimeRenewsSubscriptions(t *testing.T) {
	r := newScheduleRig(t)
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
	if ran := out.(map[string]any)["ran"].(map[string][]string)["stripe"]; len(ran) != 4 {
		t.Errorf("ran %v, want two weekly renewals and two finalizations", ran)
	}
	l := r.must(r.stripe("GET", "/v1/invoices?subscription="+id, ""), 200)
	if n := len(asList(l["data"])); n != 3 {
		t.Errorf("%d invoices, want 3 (the first and two renewals)", n)
	}
}

// After a hard decline the retries keep their schedule and count, but charge
// nothing until the customer has a new payment method.
func TestTestClockHardDeclineWaitsForNewCard(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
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
		r.advance(end + 3660)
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
	})
}

// runTo skips the API's real-time delay for tests of individual jobs.
func (r *clockRig) runTo(to int64) {
	srv := r.set.Server("stripe")
	srv.mu.Lock()
	defer srv.mu.Unlock()
	s := srv.prov.(*stripe)
	s.runClock(s.objs[r.clock], to)
}

func (r *clockRig) subscribe(cus, extra string) object {
	r.t.Helper()
	return r.must(r.stripe("POST", "/v1/subscriptions", "customer="+cus+"&items[0][price]="+r.price+extra), 200)
}

func TestTestClockDraftAndPreviousAttributes(t *testing.T) {
	for _, trial := range []bool{false, true} {
		t.Run(fmt.Sprintf("trial=%v", trial), func(t *testing.T) {
			r := newClockRig(t)
			extra := "&items[1][price]=" + r.price
			if trial {
				extra += "&trial_period_days=5"
			}
			sub := r.subscribe(r.customer("pm_card_visa"), extra)
			id, end := str(sub["id"]), periodEnd(sub)
			if dig(r.sub(id), "latest_invoice", "status") != "paid" {
				t.Fatal("first invoice not paid immediately")
			}
			r.runTo(end + 3599)
			inv := asMap(r.sub(id)["latest_invoice"])
			if inv["status"] != "draft" || toInt(inv["automatically_finalizes_at"]) != end+3600 || inv["attempted"] != false {
				t.Fatalf("draft: %v %v %v", inv["status"], inv["automatically_finalizes_at"], inv["attempted"])
			}
			var prev object
			var created bool
			for _, e := range asList(r.must(r.stripe("GET", "/v1/events?limit=100", ""), 200)["data"]) {
				o := asMap(dig(e, "data", "object"))
				if dig(e, "type") == "customer.subscription.updated" && o["id"] == id && o["latest_invoice"] == inv["id"] {
					prev = asMap(dig(e, "data", "previous_attributes"))
				}
				if dig(e, "type") == "invoice.created" && o["id"] == inv["id"] && o["status"] == "draft" && toInt(o["automatically_finalizes_at"]) == end+3600 {
					created = true
				}
			}
			if !created || len(prev) != 2 || prev["latest_invoice"] != sub["latest_invoice"] {
				t.Fatalf("created=%t previous=%v", created, prev)
			}
			if trial {
				if prev["status"] != "trialing" {
					t.Fatalf("trial conversion %v", prev)
				}
			} else {
				items := asList(dig(prev, "items", "data"))
				if len(items) != 2 {
					t.Fatalf("old items %v", items)
				}
				for _, it := range items {
					if len(asMap(it)) != 2 || toInt(dig(it, "current_period_start")) != r.start || toInt(dig(it, "current_period_end")) != end {
						t.Fatalf("old period %v", it)
					}
				}
			}
			r.runTo(end + 3601)
			paid := asMap(r.sub(id)["latest_invoice"])
			if paid["status"] != "paid" || toInt(dig(paid, "status_transitions", "finalized_at")) != end+3600 {
				t.Fatalf("finalization %v %v", paid["status"], paid["status_transitions"])
			}
		})
	}
}

func TestTestClockMissingMethodAndManualAttempts(t *testing.T) {
	r := newClockRig(t)
	cus := r.customer("")
	sub := r.subscribe(cus, "&payment_behavior=default_incomplete")
	id, end := str(sub["id"]), periodEnd(sub)
	r.must(r.stripe("POST", "/v1/invoices/"+str(sub["latest_invoice"])+"/pay", "paid_out_of_band=true"), 200)
	r.runTo(end + 3600)
	got := r.sub(id)
	inv := asMap(got["latest_invoice"])
	next := end + 3600 + smartWindow/smartRetries
	if got["status"] != "past_due" || inv["status"] != "open" || toInt(inv["attempt_count"]) != 1 || toInt(inv["next_payment_attempt"]) != next || !slices.Contains(r.events(), "invoice.payment_failed") {
		t.Fatalf("missing method: %v %v %v %v", got["status"], inv["status"], inv["attempt_count"], inv["next_payment_attempt"])
	}
	pay := "/v1/invoices/" + str(inv["id"]) + "/pay"
	r.switchCard(cus, "pm_card_chargeCustomerFail")
	r.runTo(end + oneDay)
	r.must(r.stripe("POST", pay, ""), 402)
	inv = asMap(r.sub(id)["latest_invoice"])
	if toInt(inv["attempt_count"]) != 1 || toInt(inv["next_payment_attempt"]) != next {
		t.Fatalf("manual failure: %v %v", inv["attempt_count"], inv["next_payment_attempt"])
	}
	r.switchCard(cus, "pm_card_visa")
	paid := r.must(r.stripe("POST", pay, ""), 200)
	if toInt(paid["attempt_count"]) != 1 || paid["next_payment_attempt"] != nil {
		t.Fatalf("manual success: %v %v", paid["attempt_count"], paid["next_payment_attempt"])
	}
}

func TestTestClockCanceledBeforeRetry(t *testing.T) {
	r := newClockRig(t)
	cus := r.customer("pm_card_visa")
	sub := r.subscribe(cus, "")
	id := str(sub["id"])
	r.switchCard(cus, "pm_card_chargeCustomerFail")
	r.runTo(periodEnd(sub) + 3600)
	next := toInt(dig(r.sub(id), "latest_invoice", "next_payment_attempt"))
	if next == 0 {
		t.Fatal("no retry")
	}
	r.must(r.stripe("DELETE", "/v1/subscriptions/"+id, ""), 200)
	r.switchCard(cus, "pm_card_visa")
	r.runTo(next)
	if inv := asMap(r.sub(id)["latest_invoice"]); inv["status"] != "open" || toInt(inv["attempt_count"]) != 1 {
		t.Fatalf("stale retry: %v %v", inv["status"], inv["attempt_count"])
	}
}

func TestTestClockAnchor(t *testing.T) {
	r := newClockRig(t)
	date := func(y int, m time.Month, d int) int64 { return time.Date(y, m, d, 12, 0, 0, 0, time.UTC).Unix() }
	r.runTo(date(2027, 1, 31))
	sub := r.subscribe(r.customer("pm_card_visa"), "")
	feb := date(2027, 2, 28)
	if periodEnd(sub) != feb {
		t.Fatal("January did not clamp to February 28")
	}
	r.runTo(feb)
	if periodEnd(r.sub(str(sub["id"]))) != date(2027, 3, 31) {
		t.Fatal("March lost the anchor day")
	}
	rec := newRecurring("year", 1)
	leap := date(2028, 2, 29)
	if addPeriod(leap, rec) != date(2029, 2, 28) || periodAt(leap, rec, 4) != date(2032, 2, 29) {
		t.Fatal("yearly leap day anchor")
	}
}

func TestTestClockUnpaidDraftsAndRecovery(t *testing.T) {
	r := newClockRig(t)
	if _, err := r.set.Trigger("stripe", "retry_settings", map[string]any{"days": []any{1.0}, "outcome": "unpaid"}); err != nil {
		t.Fatal(err)
	}
	cus := r.customer("pm_card_visa")
	sub := r.subscribe(cus, "")
	id := str(sub["id"])
	r.switchCard(cus, "pm_card_chargeCustomerFail")
	r.runTo(periodEnd(sub) + 2*oneDay)
	sub = r.sub(id)
	open := str(dig(sub, "latest_invoice", "id"))
	r.switchCard(cus, "pm_card_visa")
	for range 2 {
		end := periodEnd(sub)
		r.runTo(end + oneDay)
		sub = r.sub(id)
		inv := asMap(sub["latest_invoice"])
		if sub["status"] != "unpaid" || periodEnd(sub) <= end || inv["status"] != "draft" || inv["automatically_finalizes_at"] != nil || toInt(inv["attempt_count"]) != 0 {
			t.Fatalf("unpaid: %v %v %v", sub["status"], periodEnd(sub), inv["status"])
		}
	}
	r.must(r.stripe("POST", "/v1/invoices/"+open+"/pay", ""), 200)
	end := periodEnd(sub)
	r.runTo(end + oneDay)
	if got := r.sub(id); got["status"] != "active" || periodEnd(got) <= end || dig(got, "latest_invoice", "status") != "paid" {
		t.Fatalf("recovery: %v %v", got["status"], periodEnd(got))
	}
}

func TestTestClockMovePendingRetry(t *testing.T) {
	r := newClockRig(t)
	cus := str(r.must(r.stripe("POST", "/v1/customers", ""), 200)["id"])
	r.switchCard(cus, "pm_card_visa")
	id := str(r.subscribe(cus, "")["id"])
	r.switchCard(cus, "pm_card_chargeCustomerFail")
	if _, err := r.set.Trigger("stripe", "renew", map[string]any{"subscription": id}); err != nil {
		t.Fatal(err)
	}
	next := toInt(dig(r.sub(id), "latest_invoice", "next_payment_attempt"))
	if next == 0 {
		t.Fatal("direct renewal did not charge immediately")
	}
	frozen := r.set.Now().Unix() + 600
	r.clock = str(r.must(r.stripe("POST", "/v1/test_helpers/test_clocks", fmt.Sprintf("customer=%s&frozen_time=%d", cus, frozen)), 200)["id"])
	r.switchCard(cus, "pm_card_visa")
	if _, err := r.set.Trigger("stripe", "advance_time", map[string]any{"by": "2d"}); err != nil {
		t.Fatal(err)
	}
	if got := r.sub(id); got["status"] != "past_due" || toInt(dig(got, "latest_invoice", "next_payment_attempt")) != next {
		t.Fatal("retry moved or ran on shared clock")
	}
	r.runTo(next)
	if got := r.sub(id); got["status"] != "active" || toInt(dig(got, "latest_invoice", "attempt_count")) != 2 {
		t.Fatal("retry did not run on customer's clock")
	}
}

func TestTestClockCheckoutAndDeletion(t *testing.T) {
	r := newClockRig(t)
	cus := r.customer("")
	keep := r.must(r.stripe("POST", "/v1/customers", ""), 200)["id"]
	cs := r.must(r.stripe("POST", "/v1/checkout/sessions", "mode=subscription&success_url=http://shop.example/ok&customer="+cus+"&line_items[0][quantity]=1&line_items[0][price]="+r.price), 200)
	r.must(r.do("stripe", "POST", "/pay/"+str(cs["id"]), "do=pay&card=4242424242424242"), 303)
	paid := r.must(r.stripe("GET", "/v1/checkout/sessions/"+str(cs["id"]), ""), 200)
	id := str(paid["subscription"])
	sub := r.sub(id)
	if toInt(sub["created"]) != r.start || sub["test_clock"] != r.clock {
		t.Fatalf("checkout subscription: %v %v", sub["created"], sub["test_clock"])
	}
	r.runTo(periodEnd(sub) + 3601)
	if got := r.sub(id); periodEnd(got) <= periodEnd(sub) || dig(got, "latest_invoice", "status") != "paid" {
		t.Fatal("Checkout did not renew")
	}
	r.must(r.stripe("POST", "/v1/invoiceitems", "customer="+cus+"&amount=100&currency=usd"), 200)
	srv := r.set.Server("stripe")
	srv.mu.Lock()
	s := srv.prov.(*stripe)
	owned := map[string]string{}
	for oid, o := range s.objs {
		if o["customer"] == cus {
			owned[str(o["object"])] = oid
		}
	}
	srv.mu.Unlock()
	r.must(r.stripe("DELETE", "/v1/test_helpers/test_clocks/"+r.clock, ""), 200)
	r.must(r.stripe("GET", "/v1/subscriptions/"+id, ""), 404)
	r.must(r.stripe("GET", "/v1/customers/"+str(keep), ""), 200)
	srv.mu.Lock()
	defer srv.mu.Unlock()
	for _, kind := range []string{"payment_method", "payment_intent", "charge", "invoice", "invoiceitem", "checkout.session", "subscription"} {
		if oid := owned[kind]; oid == "" || s.objs[oid] != nil {
			t.Errorf("%s was not created and removed (%s)", kind, oid)
		}
	}
}

func TestTestClockUpdateDunning(t *testing.T) {
	r := newClockRig(t)
	cus := r.customer("pm_card_chargeCustomerFail")
	first := r.subscribe(cus, "")
	if got := r.sub(str(first["id"])); got["status"] != "incomplete" || dig(got, "latest_invoice", "next_payment_attempt") != nil {
		t.Fatal("first invoice went into dunning")
	}
	id := str(r.subscribe(cus, "&trial_period_days=5")["id"])
	r.must(r.stripe("POST", "/v1/subscriptions/"+id, "trial_end=now"), 200)
	next := r.start + smartWindow/smartRetries
	if got := r.sub(id); got["status"] != "past_due" || toInt(dig(got, "latest_invoice", "next_payment_attempt")) != next {
		t.Fatal("no dunning on trial_end=now")
	}
	r.switchCard(cus, "pm_card_visa")
	r.runTo(next)
	if r.sub(id)["status"] != "active" {
		t.Fatal("retry did not pay the update invoice")
	}
}

func TestTestClockScheduleCap(t *testing.T) {
	r := newClockRig(t)
	old := maxDue
	maxDue = 1
	defer func() { maxDue = old }()
	r.subscribe(r.customer("pm_card_visa"), "&trial_period_days=7")
	r.runTo(r.start + 8*oneDay)
	clock := r.must(r.stripe("GET", "/v1/test_helpers/test_clocks/"+r.clock, ""), 200)
	if clock["status"] != "internal_failure" || toInt(clock["frozen_time"]) != r.start+4*oneDay || !slices.Contains(r.events(), "test_helpers.test_clock.internal_failure") {
		t.Fatalf("cap: %v %v", clock["status"], clock["frozen_time"])
	}
	r.must(r.stripe("POST", "/v1/test_helpers/test_clocks/"+r.clock+"/advance", fmt.Sprintf("frozen_time=%d", r.start+8*oneDay)), 501)
	srv := r.set.Server("stripe")
	srv.mu.Lock()
	defer srv.mu.Unlock()
	if j := srv.next(r.clock, r.start+8*oneDay); j == nil || j.at != r.start+7*oneDay {
		t.Fatal("lost unrun trial end")
	}
}

func TestTestClockCreateParametersAndLimit(t *testing.T) {
	r := newClockRig(t)
	cus := r.customer("pm_card_visa")
	create := func(extra string) reply {
		return r.stripe("POST", "/v1/subscriptions", "customer="+cus+"&items[0][price]="+r.price+extra)
	}
	for _, extra := range []string{"&billing_cycle_anchor=1893456000", "&cancel_at=1893456000", "&pause_collection[behavior]=void"} {
		if p := create(extra); p.Code != 501 || !strings.Contains(p.Raw, "agnt mock:") {
			t.Errorf("%s: %d %s", extra, p.Code, p.Raw)
		}
	}
	for _, interval := range []string{"year", "month&recurring[interval_count]=2"} {
		price := r.must(r.stripe("POST", "/v1/prices", "currency=usd&unit_amount=500&product_data[name]=Other&recurring[interval]="+interval), 200)
		if p := create("&items[1][price]=" + str(price["id"])); p.Code != 501 || !strings.Contains(p.Raw, "agnt mock: a subscription whose prices bill on different intervals is not supported") {
			t.Errorf("mixed intervals: %d %s", p.Code, p.Raw)
		}
	}
	r.must(create("&trial_end=now&trial_period_days=2"), 400)
	r.must(create(fmt.Sprintf("&trial_end=%d", r.start)), 400)
	end := r.start + 123456
	sub := r.must(create(fmt.Sprintf("&trial_end=%d", end)), 200)
	if sub["status"] != "trialing" || periodEnd(sub) != end || toInt(sub["trial_end"]) != end {
		t.Fatalf("timestamp trial: %v %v", sub["status"], sub["trial_end"])
	}
	if sub := r.must(create("&trial_end=now"), 200); sub["status"] != "active" || sub["trial_end"] != nil {
		t.Fatal("trial_end=now started trial")
	}
	r.must(create(""), 200)
	if p := create(""); p.Code != 400 || !strings.Contains(p.Raw, "at most 3 subscriptions") {
		t.Errorf("fourth subscription: %d %s", p.Code, p.Raw)
	}
}

func TestTestClockFrozenTimeAndAdvancing(t *testing.T) {
	r := newClockRig(t)
	const path = "/v1/test_helpers/test_clocks"
	for _, v := range []string{"0", "-1"} {
		got := r.must(r.stripe("POST", path, "frozen_time="+v), 400)
		if dig(got, "error", "param") != "frozen_time" {
			t.Errorf("param: %v", got)
		}
	}
	sub := r.subscribe(r.customer("pm_card_visa"), "&trial_period_days=1")
	advance := func() reply {
		return r.stripe("POST", path+"/"+r.clock+"/advance", fmt.Sprintf("frozen_time=%d", r.start+2*oneDay))
	}
	if r.must(advance(), 200)["status"] != "advancing" {
		t.Fatal("not advancing")
	}
	r.must(advance(), 400)
	if got := r.sub(str(sub["id"])); got["status"] != "trialing" || periodEnd(got) != periodEnd(sub) || dig(got, "latest_invoice", "id") != sub["latest_invoice"] {
		t.Error("subscription changed before clock work ran")
	}
}

func TestTestClockRetrySwitchToSmart(t *testing.T) {
	r := newClockRig(t)
	cus := r.customer("pm_card_visa")
	sub := r.subscribe(cus, "")
	r.switchCard(cus, "pm_card_chargeCustomerFail")
	if _, err := r.set.Trigger("stripe", "retry_settings", map[string]any{"days": []any{10.0}}); err != nil {
		t.Fatal(err)
	}
	first := periodEnd(sub) + 3600
	r.runTo(first)
	if _, err := r.set.Trigger("stripe", "retry_settings", nil); err != nil {
		t.Fatal(err)
	}
	now := first + 10*oneDay
	r.runTo(now)
	inv := asMap(r.sub(str(sub["id"]))["latest_invoice"])
	if toInt(inv["attempt_count"]) != 2 || toInt(inv["next_payment_attempt"]) != now+smartWindow/smartRetries {
		t.Errorf("attempts %v next %v", inv["attempt_count"], inv["next_payment_attempt"])
	}
}

func TestTestClockMoveOverdueJobs(t *testing.T) {
	r := newClockRig(t)
	cus := str(r.must(r.stripe("POST", "/v1/customers", ""), 200)["id"])
	r.switchCard(cus, "pm_card_visa")
	later := r.subscribe(cus, "&trial_period_days=2")
	earlier := r.subscribe(cus, "&trial_period_days=1")
	frozen := r.set.Now().Unix() + 3*oneDay
	r.clock = str(r.must(r.stripe("POST", "/v1/test_helpers/test_clocks", fmt.Sprintf("customer=%s&frozen_time=%d", cus, frozen)), 200)["id"])
	srv := r.set.Server("stripe")
	srv.mu.Lock()
	got := srv.pending(r.clock)
	srv.mu.Unlock()
	if len(got) != 2 || !strings.HasSuffix(got[0], str(earlier["id"])) || !strings.HasSuffix(got[1], str(later["id"])) {
		t.Fatalf("order %v", got)
	}
	r.runTo(frozen + 1)
	for _, sub := range []object{earlier, later} {
		inv := asMap(r.sub(str(sub["id"]))["latest_invoice"])
		if toInt(inv["created"]) != frozen || inv["status"] != "draft" {
			t.Errorf("invoice created %v status %v", inv["created"], inv["status"])
		}
	}
}

func TestTestClockInvoiceCardAndActionRequired(t *testing.T) {
	r := newClockRig(t)
	cus := r.customer("pm_card_visa")
	sub := r.subscribe(cus, "")
	id := str(sub["id"])
	r.switchCard(cus, "pm_card_authenticationRequired")
	r.runTo(periodEnd(sub) + 3600)
	events := r.events()
	i := slices.Index(events, "invoice.payment_failed")
	if i < 0 || i+1 >= len(events) || events[i+1] != "invoice.payment_action_required" {
		t.Errorf("event order %v", events)
	}
	inv := asMap(r.sub(id)["latest_invoice"])
	pm := r.must(r.stripe("POST", "/v1/payment_methods/pm_card_visa/attach", "customer="+cus), 200)
	srv := r.set.Server("stripe")
	srv.mu.Lock()
	srv.prov.(*stripe).objs[str(inv["id"])]["default_payment_method"] = pm["id"]
	srv.mu.Unlock()
	r.runTo(toInt(inv["next_payment_attempt"]))
	if dig(r.sub(id), "latest_invoice", "status") != "paid" {
		t.Error("retry ignored invoice payment method")
	}
}

func TestTestClockCheckoutSubscriptionLimit(t *testing.T) {
	r := newClockRig(t)
	cus := r.customer("pm_card_visa")
	cs := r.must(r.stripe("POST", "/v1/checkout/sessions", "mode=subscription&success_url=http://shop.example/ok&customer="+cus+"&line_items[0][quantity]=1&line_items[0][price]="+r.price), 200)
	for i := 0; i < 3; i++ {
		r.subscribe(cus, "")
	}
	srv := r.set.Server("stripe")
	srv.mu.Lock()
	defer srv.mu.Unlock()
	s := srv.prov.(*stripe)
	before := len(s.order)
	if why := s.paySession(s.objs[str(cs["id"])], testCards[cardGood], "", false); !strings.Contains(why, "at most 3 subscriptions") || len(s.order) != before {
		t.Fatalf("checkout: %q created %d objects", why, len(s.order)-before)
	}
}

func TestTestClockIncompleteExpiry(t *testing.T) {
	r := newClockRig(t)
	cus := r.customer("pm_card_chargeCustomerFail")
	sub := r.subscribe(cus, "")
	paid := r.subscribe(cus, "")
	id := str(sub["id"])
	expiry := r.start + 23*3600
	r.runTo(expiry - 1)
	if got := r.sub(id); got["status"] != "incomplete" || dig(got, "latest_invoice", "status") != "open" {
		t.Fatal("expired early")
	}
	r.switchCard(cus, "pm_card_visa")
	r.must(r.stripe("POST", "/v1/invoices/"+str(paid["latest_invoice"])+"/pay", ""), 200)
	r.runTo(expiry)
	if got := r.sub(id); got["status"] != "incomplete_expired" || dig(got, "latest_invoice", "status") != "void" || toInt(dig(got, "latest_invoice", "status_transitions", "voided_at")) != expiry {
		t.Errorf("expiry: %v %v", got["status"], dig(got, "latest_invoice", "status"))
	}
	if got := r.sub(str(paid["id"])); got["status"] != "active" || dig(got, "latest_invoice", "status") != "paid" {
		t.Error("expired paid subscription")
	}
	var voided, updated bool
	for _, e := range asList(r.must(r.stripe("GET", "/v1/events?limit=100", ""), 200)["data"]) {
		if dig(e, "type") == "invoice.voided" && dig(e, "data", "object", "id") == sub["latest_invoice"] {
			voided = true
		}
		if dig(e, "type") == "customer.subscription.updated" && dig(e, "data", "object", "id") == id && dig(e, "data", "previous_attributes", "status") == "incomplete" {
			updated = true
		}
	}
	if !voided || !updated {
		t.Errorf("voided=%t updated=%t", voided, updated)
	}
}

func TestAdvanceTimeIncompleteExpiry(t *testing.T) {
	r := newClockRig(t)
	cus := str(r.must(r.stripe("POST", "/v1/customers", ""), 200)["id"])
	r.switchCard(cus, "pm_card_chargeCustomerFail")
	sub := r.subscribe(cus, "")
	if _, err := r.set.advanceTime(map[string]any{"by": "23h"}); err != nil {
		t.Fatal(err)
	}
	if got := r.sub(str(sub["id"])); got["status"] != "incomplete_expired" || dig(got, "latest_invoice", "status") != "void" {
		t.Fatal("shared clock did not expire first invoice")
	}
}

func TestTestClockMoveOverdueRetryAndFinalization(t *testing.T) {
	r := newClockRig(t)
	cus := str(r.must(r.stripe("POST", "/v1/customers", ""), 200)["id"])
	r.switchCard(cus, "pm_card_visa")
	first := r.subscribe(cus, "")
	second := r.subscribe(cus, "&trial_period_days=1")
	r.switchCard(cus, "pm_card_chargeCustomerFail")
	if _, err := r.set.Trigger("stripe", "renew", map[string]any{"subscription": first["id"]}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.set.advanceTime(map[string]any{"by": "1d"}); err != nil {
		t.Fatal(err)
	}
	a := asMap(r.sub(str(first["id"]))["latest_invoice"])
	b := asMap(r.sub(str(second["id"]))["latest_invoice"])
	if a["status"] != "open" || b["status"] != "draft" || toInt(a["next_payment_attempt"]) <= toInt(b["automatically_finalizes_at"]) {
		t.Fatal("expected draft finalization before retry")
	}
	frozen := r.set.Now().Unix() + 2*oneDay
	r.clock = str(r.must(r.stripe("POST", "/v1/test_helpers/test_clocks", fmt.Sprintf("customer=%s&frozen_time=%d", cus, frozen)), 200)["id"])
	r.switchCard(cus, "pm_card_visa")
	r.runTo(frozen + 1)
	var ids []string
	for _, e := range asList(r.must(r.stripe("GET", "/v1/events?limit=100", ""), 200)["data"]) {
		if dig(e, "type") == "invoice.paid" && toInt(dig(e, "created")) == frozen {
			ids = append(ids, str(dig(e, "data", "object", "id")))
		}
	}
	// Events are listed newest first.
	if !slices.Equal(ids, []string{str(a["id"]), str(b["id"])}) {
		t.Fatalf("paid at frozen_time, newest first: %v", ids)
	}
}

func TestScheduleCustomRetryAlwaysFuture(t *testing.T) {
	r := newClockRig(t)
	srv := r.set.Server("stripe")
	srv.mu.Lock()
	defer srv.mu.Unlock()
	s := srv.prov.(*stripe)
	s.at = r.start
	s.objs["sub"] = object{"object": "subscription"}
	// The settings API rejects zero. Even an invalid internal setting
	// cannot spin the scheduler at the time of the failed attempt.
	s.retry.days = []int{0}
	inv := object{"id": "in", "_sub": "sub", "attempt_count": 1}
	s.dunning(inv, object{})
	if toInt(inv["next_payment_attempt"]) <= r.start {
		t.Fatal("custom retry was not in the future")
	}
}

func TestTestClockUnattemptedExpiry(t *testing.T) {
	r := newClockRig(t)
	sub := r.subscribe(r.customer(""), "&payment_behavior=default_incomplete")
	id := str(sub["id"])
	r.runTo(r.start + 23*3600)
	got := r.sub(id)
	if got["status"] != "incomplete_expired" || dig(got, "latest_invoice", "status") != "void" || toInt(dig(got, "latest_invoice", "attempt_count")) != 0 {
		t.Fatalf("%v %v", got["status"], dig(got, "latest_invoice", "status"))
	}
}

func TestTestClockTrialCancelBeforePause(t *testing.T) {
	r := newClockRig(t)
	sub := r.subscribe(r.customer(""), "&trial_period_days=1&cancel_at_period_end=true&trial_settings[end_behavior][missing_payment_method]=pause")
	r.runTo(r.start + oneDay)
	if got := r.sub(str(sub["id"])); got["status"] != "canceled" || slices.Contains(r.events(), "customer.subscription.paused") {
		t.Fatal(got["status"])
	}
}

func TestScheduleDraftFull(t *testing.T) {
	r := newClockRig(t)
	sub := r.subscribe(r.customer("pm_card_visa"), "")
	r.set.opts.Warn = func(n, m string) { t.Log(n, m) }
	old := maxJobs
	maxJobs = 0
	defer func() { maxJobs = old }()
	r.runTo(periodEnd(sub))
	inv := asMap(r.sub(str(sub["id"]))["latest_invoice"])
	srv := r.set.Server("stripe")
	srv.mu.Lock()
	defer srv.mu.Unlock()
	if inv["automatically_finalizes_at"] != nil || srv.prov.(*stripe).objs[str(inv["id"])]["_unscheduled"] != true {
		t.Fatal("draft promises an unscheduled finalization")
	}
}

func TestTestClockCustomerEventTimes(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		r := newClockRig(t)
		cus := r.customer("pm_card_visa")
		r.subscribe(cus, "")
		r.advance(r.start + oneDay)
		r.must(r.stripe("DELETE", "/v1/customers/"+cus, ""), 200)
		r.must(r.stripe("DELETE", "/v1/test_helpers/test_clocks/"+r.clock, ""), 200)
		want := map[string]int64{"test_helpers.test_clock.created": r.start, "test_helpers.test_clock.advancing": r.start, "test_helpers.test_clock.deleted": r.start + oneDay, "customer.updated": r.start, "customer.deleted": r.start + oneDay, "customer.subscription.deleted": r.start + oneDay}
		for _, e := range asList(r.must(r.stripe("GET", "/v1/events?limit=100", ""), 200)["data"]) {
			typ := str(dig(e, "type"))
			if at, ok := want[typ]; ok {
				if toInt(dig(e, "created")) != at || typ == "customer.subscription.deleted" && toInt(dig(e, "data", "object", "ended_at")) != at {
					t.Errorf("%s created %v want %d", typ, dig(e, "created"), at)
				}
				delete(want, typ)
			}
		}
		if len(want) > 0 {
			t.Fatal(want)
		}
	})
}

func TestTestClockTrialEndNowEvents(t *testing.T) {
	for _, tc := range []struct{ pm, status, event string }{{"pm_card_chargeCustomerFail", "past_due", "invoice.payment_failed"}, {"pm_card_visa", "active", "invoice.paid"}} {
		r := newClockRig(t)
		id := str(r.subscribe(r.customer(tc.pm), "&trial_period_days=5")["id"])
		r.must(r.stripe("POST", "/v1/subscriptions/"+id, "trial_end=now"), 200)
		events := asList(r.must(r.stripe("GET", "/v1/events?limit=100", ""), 200)["data"])
		slices.Reverse(events)
		updates := 0
		payment := false
		for _, e := range events {
			if dig(e, "type") == tc.event && dig(e, "data", "object", "billing_reason") == "subscription_update" {
				payment = true
				if updates != 1 {
					t.Error("payment preceded trial update")
				}
			}
			if dig(e, "type") == "customer.subscription.updated" {
				updates++
				if dig(e, "data", "previous_attributes", "status") != "trialing" || dig(e, "data", "object", "status") != tc.status {
					t.Errorf("transition %v -> %v", dig(e, "data", "previous_attributes", "status"), dig(e, "data", "object", "status"))
				}
			}
		}
		if updates != 1 || !payment {
			t.Fatal(r.events())
		}
	}
}

func TestCheckoutSessionSubscriptionIntervals(t *testing.T) {
	r := newClockRig(t)
	base := "mode=subscription&success_url=http://shop.example/ok&line_items[0][quantity]=1&line_items[0][price]=" + r.price
	extra := "&line_items[1][quantity]=1&line_items[1][price_data][currency]=usd&line_items[1][price_data][unit_amount]=200&line_items[1][price_data][product_data][name]=Extra"
	for _, body := range []string{base + extra + "&line_items[1][price_data][recurring][interval]=year", base + extra, base + "&allowed_payment_method_types[0]=unsupported"} {
		if p := r.stripe("POST", "/v1/checkout/sessions", body); p.Code != 501 || !strings.Contains(p.Raw, "agnt mock:") {
			t.Errorf("got %d for %s", p.Code, body)
		}
	}
}

func TestCheckoutSessionSubscriptionStatus(t *testing.T) {
	for _, kind := range []string{"trial", "us_bank_account"} {
		t.Run(kind, func(t *testing.T) {
			bubble.Test(t, func(t *testing.T) {
				r := newClockRig(t)
				form := "mode=subscription&success_url=http://shop.example/ok&line_items[0][quantity]=1&line_items[0][price]=" + r.price
				if kind == "trial" {
					form += "&subscription_data[trial_period_days]=7"
				} else {
					form += "&allowed_payment_method_types[0]=us_bank_account"
				}
				cs := r.must(r.stripe("POST", "/v1/checkout/sessions", form), 200)
				id := str(cs["id"])
				get := func() object { return r.must(r.stripe("GET", "/v1/checkout/sessions/"+id, ""), 200) }
				if kind == "trial" {
					r.must(r.do("stripe", "POST", "/pay/"+id, "do=pay&card=4242424242424242"), 303)
					if got := get()["payment_status"]; got != "no_payment_required" {
						t.Fatal(got)
					}
					return
				}
				if !slices.Equal(strs(asList(cs["payment_method_types"])), []string{kind}) {
					t.Fatal(cs["payment_method_types"])
				}
				for _, method := range []string{"GET", "POST"} {
					if p := r.do("stripe", method, "/pay/"+id, ""); p.Code != 501 || !strings.Contains(p.Raw, "agnt mock:") {
						t.Errorf("hosted %s: %d", method, p.Code)
					}
				}
				srv := r.set.Server("stripe")
				srv.mu.Lock()
				s := srv.prov.(*stripe)
				o := s.objs[id]
				why := s.paySession(o, achAccounts["000123456789"], "", false)
				pi := str(s.objs[str(o["invoice"])]["_pi"])
				srv.mu.Unlock()
				if why != "" || get()["payment_status"] != "unpaid" {
					t.Fatalf("processing: %s %v", why, get()["payment_status"])
				}
				r.waitPI(pi, "succeeded")
				if get()["payment_status"] != "paid" || !slices.Contains(r.events(), "checkout.session.async_payment_succeeded") {
					t.Fatal(r.events())
				}
			})
		})
	}
}
