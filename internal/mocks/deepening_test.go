package mocks

import (
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

// TestStripeDeepening covers the resources added after v1: coupons and
// promotion codes, the invoice lifecycle and invoice items, setup intents,
// SEPA Direct Debit and iDEAL, the billing portal, product and price edits,
// and subscription item changes with proration.
func TestStripeDeepening(t *testing.T) {
	t.Parallel() // the refund or debit settles in real time, over real sockets
	r := newRig(t, "stripe")

	t.Run("coupon validation", func(t *testing.T) {
		if out := r.stripe("POST", "/v1/coupons", "percent_off=150&duration=once"); out.Code != 400 {
			t.Errorf("percent_off over 100 was accepted: %s", out.Raw)
		}
		if out := r.stripe("POST", "/v1/coupons", "percent_off=10&amount_off=500&currency=usd&duration=once"); out.Code != 400 {
			t.Errorf("both percent and amount were accepted: %s", out.Raw)
		}
		if out := r.stripe("POST", "/v1/coupons", "percent_off=10&duration=repeating"); out.Code != 400 {
			t.Errorf("repeating without duration_in_months was accepted: %s", out.Raw)
		}
		c := r.must(r.stripe("POST", "/v1/coupons", "percent_off=25&duration=once&name=Quarter"), 200)
		if c["valid"] != true || c["percent_off"] != 25.0 {
			t.Errorf("%+v", c)
		}
	})

	t.Run("discount on an invoice", func(t *testing.T) {
		cus := str(r.must(r.stripe("POST", "/v1/customers", "email=disc@example.com"), 200)["id"])
		coupon := str(r.must(r.stripe("POST", "/v1/coupons", "percent_off=25&duration=once"), 200)["id"])
		inv := str(r.must(r.stripe("POST", "/v1/invoices", "customer="+cus), 200)["id"])
		r.must(r.stripe("POST", "/v1/invoiceitems", "customer="+cus+"&invoice="+inv+"&amount=1000&currency=usd"), 200)
		got := r.must(r.stripe("POST", "/v1/invoices/"+inv, "discounts[0][coupon]="+coupon), 200)
		if toInt(got["subtotal"]) != 1000 || toInt(got["total"]) != 750 {
			t.Fatalf("subtotal=%v total=%v", got["subtotal"], got["total"])
		}
		open := r.must(r.stripe("POST", "/v1/invoices/"+inv+"/finalize", ""), 200)
		if open["status"] != "open" || toInt(open["amount_due"]) != 750 {
			t.Fatalf("%+v", open)
		}
		paid := r.must(r.stripe("POST", "/v1/invoices/"+inv+"/pay", "payment_method=pm_card_visa"), 200)
		if paid["status"] != "paid" || toInt(paid["amount_remaining"]) != 0 {
			t.Errorf("not paid: %+v", paid)
		}
	})

	t.Run("promotion code redeemed by id", func(t *testing.T) {
		cus := str(r.must(r.stripe("POST", "/v1/customers", "email=promo@example.com"), 200)["id"])
		coupon := str(r.must(r.stripe("POST", "/v1/coupons", "amount_off=300&currency=usd&duration=once"), 200)["id"])
		promo := r.must(r.stripe("POST", "/v1/promotion_codes", "promotion[type]=coupon&promotion[coupon]="+coupon+"&code=SAVE3"), 200)
		if promo["code"] != "SAVE3" || dig(promo, "promotion", "coupon") != coupon {
			t.Fatalf("%+v", promo)
		}
		// A second active code with the same text is refused.
		if out := r.stripe("POST", "/v1/promotion_codes", "promotion[type]=coupon&promotion[coupon]="+coupon+"&code=SAVE3"); out.Code != 400 {
			t.Errorf("a duplicate active code was accepted: %s", out.Raw)
		}
		inv := str(r.must(r.stripe("POST", "/v1/invoices", "customer="+cus), 200)["id"])
		r.must(r.stripe("POST", "/v1/invoiceitems", "customer="+cus+"&invoice="+inv+"&amount=1000&currency=usd"), 200)
		got := r.must(r.stripe("POST", "/v1/invoices/"+inv, "discounts[0][promotion_code]="+str(promo["id"])), 200)
		if toInt(got["total"]) != 700 {
			t.Errorf("amount_off coupon not applied: total=%v", got["total"])
		}
	})

	t.Run("draft invoice can be deleted, open cannot", func(t *testing.T) {
		cus := str(r.must(r.stripe("POST", "/v1/customers", "email=del@example.com"), 200)["id"])
		inv := str(r.must(r.stripe("POST", "/v1/invoices", "customer="+cus), 200)["id"])
		r.must(r.stripe("POST", "/v1/invoiceitems", "customer="+cus+"&invoice="+inv+"&amount=500&currency=usd"), 200)
		if r.must(r.stripe("DELETE", "/v1/invoices/"+inv, ""), 200)["deleted"] != true {
			t.Error("draft not deleted")
		}
		r.must(r.stripe("GET", "/v1/invoices/"+inv, ""), 404)
		inv2 := str(r.must(r.stripe("POST", "/v1/invoices", "customer="+cus), 200)["id"])
		r.must(r.stripe("POST", "/v1/invoiceitems", "customer="+cus+"&invoice="+inv2+"&amount=500&currency=usd"), 200)
		r.must(r.stripe("POST", "/v1/invoices/"+inv2+"/finalize", ""), 200)
		if out := r.stripe("DELETE", "/v1/invoices/"+inv2, ""); out.Code != 400 {
			t.Errorf("an open invoice was deleted: %s", out.Raw)
		}
		if out := r.stripe("POST", "/v1/invoices/"+inv2+"/void", ""); out.Code != 200 || r.must(r.stripe("GET", "/v1/invoices/"+inv2, ""), 200)["status"] != "void" {
			t.Errorf("void failed: %s", out.Raw)
		}
	})

	t.Run("hosted invoice page is a labelled mock", func(t *testing.T) {
		cus := str(r.must(r.stripe("POST", "/v1/customers", "email=page@example.com"), 200)["id"])
		inv := str(r.must(r.stripe("POST", "/v1/invoices", "customer="+cus+"&collection_method=send_invoice&days_until_due=7"), 200)["id"])
		r.must(r.stripe("POST", "/v1/invoiceitems", "customer="+cus+"&invoice="+inv+"&amount=1500&currency=usd"), 200)
		fin := r.must(r.stripe("POST", "/v1/invoices/"+inv+"/finalize", ""), 200)
		u, _ := url.Parse(str(fin["hosted_invoice_url"]))
		if u.Path == "" {
			t.Fatalf("no hosted_invoice_url: %+v", fin)
		}
		pg := r.do("stripe", "GET", u.Path, "")
		if pg.Code != 200 || !strings.Contains(pg.Raw, "agnt mock") {
			t.Errorf("the invoice page is not a labelled mock: %d", pg.Code)
		}
		if back := r.do("stripe", "POST", u.Path, "card=4242424242424242"); back.Code != 200 {
			t.Errorf("paying on the page failed: %d %s", back.Code, back.Raw)
		}
		if r.must(r.stripe("GET", "/v1/invoices/"+inv, ""), 200)["status"] != "paid" {
			t.Error("not paid after the page")
		}
	})

	t.Run("setup intent off session", func(t *testing.T) {
		cus := str(r.must(r.stripe("POST", "/v1/customers", "email=si@example.com"), 200)["id"])
		si := r.must(r.stripe("POST", "/v1/setup_intents", "customer="+cus+"&payment_method=pm_card_visa&confirm=true"), 200)
		if si["status"] != "succeeded" || si["payment_method"] == nil {
			t.Fatalf("%+v", si)
		}
		// Confirming again is refused once it has succeeded.
		if out := r.stripe("POST", "/v1/setup_intents/"+str(si["id"])+"/confirm", ""); out.Code != 400 {
			t.Errorf("a succeeded setup intent was confirmed again: %s", out.Raw)
		}
	})

	t.Run("setup intent needs authentication", func(t *testing.T) {
		cus := str(r.must(r.stripe("POST", "/v1/customers", "email=si2@example.com"), 200)["id"])
		si := r.must(r.stripe("POST", "/v1/setup_intents", "customer="+cus+"&payment_method=pm_card_authenticationRequiredOnSetup&confirm=true&return_url=http://localhost/back"), 200)
		if si["status"] != "requires_action" {
			t.Fatalf("%+v", si)
		}
		u, _ := url.Parse(str(dig(si, "next_action", "redirect_to_url", "url")))
		if pg := r.do("stripe", "GET", u.Path, ""); !strings.Contains(pg.Raw, "agnt mock") {
			t.Error("the 3-D Secure page is not labelled")
		}
		if back := r.do("stripe", "POST", u.Path, "do=approve"); back.Code != 303 {
			t.Errorf("approval failed: %d", back.Code)
		}
		if r.must(r.stripe("GET", "/v1/setup_intents/"+str(si["id"]), ""), 200)["status"] != "succeeded" {
			t.Error("not set up after approval")
		}
	})

	t.Run("SEPA Direct Debit settles later", func(t *testing.T) {
		pi := r.must(r.stripe("POST", "/v1/payment_intents",
			"amount=2000&currency=eur&confirm=true&automatic_payment_methods[enabled]=true&return_url=http://localhost/done&payment_method_data[type]=sepa_debit"+
				"&payment_method_data[sepa_debit][iban]=DE89370400440532013000"+
				"&payment_method_data[billing_details][name]=Jenny&payment_method_data[billing_details][email]=j@example.com"+
				"&mandate_data[customer_acceptance][type]=offline"), 200)
		if pi["status"] != "processing" {
			t.Fatalf("a bank debit should start as processing: %+v", pi)
		}
		id := str(pi["id"])
		wait.Until(t, "SEPA debit settlement", func() bool {
			return r.must(r.stripe("GET", "/v1/payment_intents/"+id, ""), 200)["status"] == "succeeded"
		}, wait.Within(6*time.Second))
	})

	t.Run("an unpublished IBAN is refused", func(t *testing.T) {
		out := r.stripe("POST", "/v1/payment_intents",
			"amount=2000&currency=eur&confirm=true&automatic_payment_methods[enabled]=true&return_url=http://localhost/done&payment_method_data[type]=sepa_debit"+
				"&payment_method_data[sepa_debit][iban]=DE00000000000000000000"+
				"&payment_method_data[billing_details][name]=X&payment_method_data[billing_details][email]=x@example.com")
		if out.Code != 501 {
			t.Errorf("an arbitrary IBAN was accepted: %d %s", out.Code, out.Raw)
		}
	})

	t.Run("product and price edits", func(t *testing.T) {
		prod := str(r.must(r.stripe("POST", "/v1/products", "name=Widget"), 200)["id"])
		price := str(r.must(r.stripe("POST", "/v1/prices", "currency=usd&unit_amount=500&product="+prod+"&lookup_key=widget_monthly"), 200)["id"])
		if r.must(r.stripe("POST", "/v1/products/"+prod, "name=Gadget"), 200)["name"] != "Gadget" {
			t.Error("product name not updated")
		}
		found := r.must(r.stripe("GET", "/v1/prices?lookup_keys[]=widget_monthly", ""), 200)
		if d := found["data"].([]any); len(d) != 1 || str(dig(d[0], "id")) != price {
			t.Errorf("lookup_key search did not find the price: %+v", found)
		}
		if r.must(r.stripe("POST", "/v1/prices/"+price, "active=false"), 200)["active"] != false {
			t.Error("price not deactivated")
		}
		// A product with a price cannot be deleted; deactivate instead.
		if out := r.stripe("DELETE", "/v1/products/"+prod, ""); out.Code != 400 {
			t.Errorf("a product in use was deleted: %s", out.Raw)
		}
	})

	t.Run("subscription item change with proration", func(t *testing.T) {
		cus := str(r.must(r.stripe("POST", "/v1/customers", "email=pro@example.com"), 200)["id"])
		p1 := str(r.must(r.stripe("POST", "/v1/prices", "currency=usd&unit_amount=1000&recurring[interval]=month&product_data[name]=Basic"), 200)["id"])
		p2 := str(r.must(r.stripe("POST", "/v1/prices", "currency=usd&unit_amount=3000&recurring[interval]=month&product_data[name]=Pro"), 200)["id"])
		sub := r.must(r.stripe("POST", "/v1/subscriptions", "customer="+cus+"&items[0][price]="+p1+"&payment_behavior=default_incomplete"), 200)
		item := str(dig(asList(dig(sub, "items", "data"))[0], "id"))
		up := r.must(r.stripe("POST", "/v1/subscriptions/"+str(sub["id"]),
			"items[0][id]="+item+"&items[0][price]="+p2+"&proration_behavior=create_prorations"), 200)
		if str(dig(asList(dig(up, "items", "data"))[0], "price", "id")) != p2 {
			t.Errorf("the item price did not change: %+v", up)
		}
		// A proration invoice item is waiting for the next invoice.
		pend := r.must(r.stripe("GET", "/v1/invoiceitems?customer="+cus, ""), 200)
		var prorations int
		for _, it := range pend["data"].([]any) {
			if dig(it, "proration") == true {
				prorations++
			}
		}
		if prorations == 0 {
			t.Error("no proration line items were created")
		}
	})

	t.Run("billing portal cancels a subscription", func(t *testing.T) {
		cus := str(r.must(r.stripe("POST", "/v1/customers", "email=portal@example.com"), 200)["id"])
		price := str(r.must(r.stripe("POST", "/v1/prices", "currency=usd&unit_amount=900&recurring[interval]=month&product_data[name]=Plan"), 200)["id"])
		sub := r.must(r.stripe("POST", "/v1/subscriptions", "customer="+cus+"&items[0][price]="+price+"&payment_behavior=default_incomplete"), 200)
		ps := r.must(r.stripe("POST", "/v1/billing_portal/sessions", "customer="+cus+"&return_url=http://localhost/account"), 200)
		u, _ := url.Parse(str(ps["url"]))
		if u.Path == "" || !strings.Contains(str(ps["url"]), "/portal/") {
			t.Fatalf("no portal url: %+v", ps)
		}
		if pg := r.do("stripe", "GET", u.Path, ""); pg.Code != 200 || !strings.Contains(pg.Raw, "agnt mock") {
			t.Errorf("the portal page is not a labelled mock: %d", pg.Code)
		}
		if back := r.do("stripe", "POST", u.Path, "do=cancel:"+str(sub["id"])); back.Code != 200 {
			t.Errorf("cancelling on the portal failed: %d %s", back.Code, back.Raw)
		}
		if r.must(r.stripe("GET", "/v1/subscriptions/"+str(sub["id"]), ""), 200)["cancel_at_period_end"] != true {
			t.Error("the subscription was not set to cancel at period end")
		}
	})
}
