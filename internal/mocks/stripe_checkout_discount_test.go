package mocks

import (
	"strings"
	"testing"
)

// A discount on a Checkout Session changes what the customer pays. The mock
// applies it (it used to accept it and note that it had no effect, so an app
// saw the full price) and redeems it only when the session is paid.
func TestCheckoutSessionDiscount(t *testing.T) {
	r := newRig(t, "stripe")
	coupon := str(r.must(r.stripe("POST", "/v1/coupons", "percent_off=15&duration=once&max_redemptions=1"), 200)["id"])
	promo := r.must(r.stripe("POST", "/v1/promotion_codes", "promotion[type]=coupon&promotion[coupon]="+coupon+"&code=SAVE15"), 200)
	line := "&line_items[0][price_data][currency]=usd&line_items[0][price_data][unit_amount]=2000&line_items[0][price_data][product_data][name]=Thing&line_items[0][quantity]=1"
	base := "mode=payment&success_url=http://shop.example/ok" + line

	cs := r.must(r.stripe("POST", "/v1/checkout/sessions", base+"&discounts[0][promotion_code]="+str(promo["id"])), 200)
	if toInt(cs["amount_subtotal"]) != 2000 || toInt(cs["amount_total"]) != 1700 || toInt(dig(cs, "total_details", "amount_discount")) != 300 {
		t.Fatalf("15%% off 2000: subtotal=%v total=%v discount=%v", cs["amount_subtotal"], cs["amount_total"], dig(cs, "total_details", "amount_discount"))
	}
	if d := asList(cs["discounts"]); len(d) != 1 || dig(d[0], "coupon") != coupon || dig(d[0], "promotion_code") != promo["id"] {
		t.Errorf("discounts: %v", cs["discounts"])
	}
	lines := r.must(r.stripe("GET", "/v1/checkout/sessions/"+str(cs["id"])+"/line_items", ""), 200)
	if l := asList(lines["data"]); len(l) != 1 || toInt(dig(l[0], "amount_discount")) != 300 || toInt(dig(l[0], "amount_total")) != 1700 {
		t.Errorf("line items: %v", lines["data"])
	}
	// Not redeemed by creating the session: an abandoned checkout must not
	// use up max_redemptions.
	if c := r.must(r.stripe("GET", "/v1/coupons/"+coupon, ""), 200); toInt(c["times_redeemed"]) != 0 {
		t.Fatalf("redeemed before payment: %v", c["times_redeemed"])
	}
	r.must(r.do("stripe", "POST", "/pay/"+str(cs["id"]), "do=pay&card=4242424242424242&email=b@example.com"), 303)
	paid := r.must(r.stripe("GET", "/v1/checkout/sessions/"+str(cs["id"])+"?expand[]=payment_intent", ""), 200)
	if toInt(dig(paid, "payment_intent", "amount")) != 1700 || dig(paid, "payment_intent", "status") != "succeeded" {
		t.Errorf("charged %v (%v), want 1700", dig(paid, "payment_intent", "amount"), dig(paid, "payment_intent", "status"))
	}
	if c := r.must(r.stripe("GET", "/v1/coupons/"+coupon, ""), 200); toInt(c["times_redeemed"]) != 1 || c["valid"] != false {
		t.Errorf("after payment: times_redeemed=%v valid=%v", c["times_redeemed"], c["valid"])
	}
	// The coupon's one redemption is used: the next session is refused.
	if out := r.stripe("POST", "/v1/checkout/sessions", base+"&discounts[0][coupon]="+coupon); out.Code != 400 || !strings.Contains(out.Raw, "coupon") {
		t.Errorf("a used-up coupon was accepted: %d %s", out.Code, out.Raw)
	}

	t.Run("only one discount", func(t *testing.T) {
		a := str(r.must(r.stripe("POST", "/v1/coupons", "percent_off=10&duration=once"), 200)["id"])
		b := str(r.must(r.stripe("POST", "/v1/coupons", "amount_off=100&currency=usd&duration=once"), 200)["id"])
		if out := r.stripe("POST", "/v1/checkout/sessions", base+"&discounts[0][coupon]="+a+"&discounts[1][coupon]="+b); out.Code != 400 {
			t.Errorf("two discounts were accepted: %d %s", out.Code, out.Raw)
		}
	})
	t.Run("a discount that makes the total 0 is refused, not guessed", func(t *testing.T) {
		big := str(r.must(r.stripe("POST", "/v1/coupons", "amount_off=5000&currency=usd&duration=once"), 200)["id"])
		if out := r.stripe("POST", "/v1/checkout/sessions", base+"&discounts[0][coupon]="+big); out.Code != 501 {
			t.Errorf("a 0 total: %d %s", out.Code, out.Raw)
		}
	})
	t.Run("allow_promotion_codes is refused: the page has no code field", func(t *testing.T) {
		if out := r.stripe("POST", "/v1/checkout/sessions", base+"&allow_promotion_codes=true"); out.Code != 501 {
			t.Errorf("allow_promotion_codes: %d %s", out.Code, out.Raw)
		}
	})
	t.Run("SEPA only in euros", func(t *testing.T) {
		if out := r.stripe("POST", "/v1/checkout/sessions", base+"&allowed_payment_method_types[0]=sepa_debit"); out.Code != 400 {
			t.Errorf("only sepa_debit, in usd: %d %s", out.Code, out.Raw)
		}
	})
	t.Run("subscription mode is refused, not ignored", func(t *testing.T) {
		price := str(r.must(r.stripe("POST", "/v1/prices", "currency=usd&unit_amount=900&recurring[interval]=month&product_data[name]=Plan"), 200)["id"])
		a := str(r.must(r.stripe("POST", "/v1/coupons", "percent_off=10&duration=once"), 200)["id"])
		out := r.stripe("POST", "/v1/checkout/sessions", "mode=subscription&success_url=http://shop.example/ok&line_items[0][price]="+price+"&line_items[0][quantity]=1&discounts[0][coupon]="+a)
		if out.Code != 501 {
			t.Errorf("subscription-mode discount: %d %s", out.Code, out.Raw)
		}
	})
}

// Without agnt Pro a discount is refused, not dropped.
func TestCheckoutSessionDiscountIsPro(t *testing.T) {
	r := newRigWith(t, false, "stripe")
	out := r.stripe("POST", "/v1/checkout/sessions", "mode=payment&success_url=http://shop.example/ok&line_items[0][price_data][currency]=usd&line_items[0][price_data][unit_amount]=2000&line_items[0][price_data][product_data][name]=Thing&line_items[0][quantity]=1&discounts[0][coupon]=X")
	r.proRefused(out, "discounts")
}

// When dunning ends, renew with retries_exhausted cancels a past_due
// subscription the way Stripe's default setting does.
func TestRenewRetriesExhausted(t *testing.T) {
	r := newRig(t, "stripe")
	price := str(r.must(r.stripe("POST", "/v1/prices", "currency=usd&unit_amount=900&recurring[interval]=month&product_data[name]=Plan"), 200)["id"])
	cus := str(r.must(r.stripe("POST", "/v1/customers", "email=s@example.com&payment_method=pm_card_visa"), 200)["id"])
	pms := r.must(r.stripe("GET", "/v1/customers/"+cus+"/payment_methods", ""), 200)
	pm := str(dig(asList(pms["data"])[0], "id"))
	sub := r.must(r.stripe("POST", "/v1/subscriptions", "customer="+cus+"&items[0][price]="+price+"&default_payment_method="+pm), 200)
	id := str(sub["id"])
	if _, err := r.set.Trigger("stripe", "renew", map[string]any{"subscription": id, "retries_exhausted": true}); err == nil || !strings.Contains(err.Error(), "past_due") {
		t.Fatalf("an active subscription was given up on: %v", err)
	}
	declining := str(r.must(r.stripe("POST", "/v1/payment_methods/pm_card_chargeCustomerFail/attach", "customer="+cus), 200)["id"])
	r.must(r.stripe("POST", "/v1/subscriptions/"+id, "default_payment_method="+declining), 200)
	if _, err := r.set.Trigger("stripe", "renew", map[string]any{"subscription": id}); err != nil {
		t.Fatal(err)
	}
	if got := r.must(r.stripe("GET", "/v1/subscriptions/"+id, ""), 200); got["status"] != "past_due" {
		t.Fatalf("after a declined renewal: %v", got["status"])
	}
	if _, err := r.set.Trigger("stripe", "renew", map[string]any{"subscription": id, "retries_exhausted": true}); err != nil {
		t.Fatal(err)
	}
	got := r.must(r.stripe("GET", "/v1/subscriptions/"+id, ""), 200)
	if got["status"] != "canceled" || dig(got, "cancellation_details", "reason") != "payment_failed" {
		t.Errorf("status=%v reason=%v", got["status"], dig(got, "cancellation_details", "reason"))
	}
}

// The German SEPA test numbers, as docs.stripe.com/payments/sepa-debit/
// accept-a-payment lists them (read 2026-12-16), and whether each fails.
// Spelled out, not taken from the mock's own table, so a wrong number there
// fails here. The docs name the outcomes, not the API's decline codes, so
// only success or failure is pinned.
func TestSEPATestIBANsMatchStripeDocs(t *testing.T) {
	for iban, fails := range map[string]bool{
		"DE89370400440532013000": false, // immediate_success
		"DE08370400440532013003": false, // delayed_success
		"DE62370400440532013001": true,  // immediate_failure
		"DE78370400440532013004": true,  // delayed_failure
		"DE35370400440532013002": false, // dispute (the debit succeeds first)
		"DE65370400440000343434": true,  // charge_exceeds_weekly_limit
		"DE27370400440000121212": true,  // charge_exceeds_transaction_limit
		"DE65370400440002222227": true,  // insufficient_funds
	} {
		b := banks[iban]
		if b == nil {
			t.Errorf("%s is not a test IBAN in the mock", iban)
			continue
		}
		if (b.code != "") != fails {
			t.Errorf("%s: fails=%v in the mock, want %v", iban, b.code != "", fails)
		}
	}
	if banks["DE35370400440000222227"] != nil {
		t.Error("DE35370400440000222227 is not one of Stripe's test numbers")
	}
}

// A Checkout Session paid by bank debit completes unpaid and is settled by
// checkout.session.async_payment_succeeded or _failed
// (docs.stripe.com/checkout/fulfillment).
func TestCheckoutSessionPaidByDebit(t *testing.T) {
	r := newRig(t, "stripe")
	for iban, want := range map[string]string{"DE89370400440532013000": "checkout.session.async_payment_succeeded", "DE62370400440532013001": "checkout.session.async_payment_failed"} {
		cs := r.must(r.stripe("POST", "/v1/checkout/sessions", "mode=payment&success_url=http://shop.example/ok"+
			"&line_items[0][price_data][currency]=eur&line_items[0][price_data][unit_amount]=2000&line_items[0][price_data][product_data][name]=Thing&line_items[0][quantity]=1"), 200)
		srv := r.set.Server("stripe")
		s := srv.prov.(*stripe)
		srv.mu.Lock()
		o := s.objs[str(cs["id"])]
		if why := s.paySession(o, banks[iban], "b@example.com", false); why != "" {
			srv.mu.Unlock()
			t.Fatalf("%s: %s", iban, why)
		}
		if o["status"] != "complete" || o["payment_status"] != "unpaid" {
			t.Errorf("%s: status %v payment_status %v, want complete and unpaid while processing", iban, o["status"], o["payment_status"])
		}
		pi := s.objs[str(o["payment_intent"])]
		s.settleDebit(pi)
		got := false
		for _, id := range s.events {
			if ev := s.objs[id]; ev["type"] == want && dig(ev, "data", "object", "id") == cs["id"] {
				got = true
			}
		}
		srv.mu.Unlock()
		if !got {
			t.Errorf("%s: no %s for the session", iban, want)
		}
	}
	out := r.stripe("POST", "/v1/checkout/sessions", "mode=payment&success_url=http://shop.example/ok&allowed_payment_method_types[0]=card&line_items[0][price_data][currency]=eur&line_items[0][price_data][unit_amount]=2000&line_items[0][price_data][product_data][name]=Thing&line_items[0][quantity]=1")
	srv := r.set.Server("stripe")
	srv.mu.Lock()
	defer srv.mu.Unlock()
	s := srv.prov.(*stripe)
	if why := s.paySession(s.objs[str(r.must(out, 200)["id"])], banks["DE89370400440532013000"], "", false); why == "" {
		t.Error("a card-only session was paid by bank debit")
	}
}
