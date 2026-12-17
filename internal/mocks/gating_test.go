package mocks

import (
	"encoding/base64"
	"strings"
	"testing"
)

// A Pro refusal is an HTTP 402 whose body starts with "agnt mock" and names
// Pro, in the provider's own error shape — never a quiet success and never the
// provider's own failure code (so a decline test cannot pass by accident).
func (r *rig) proRefused(p reply, where string) {
	r.t.Helper()
	if p.Code != 402 {
		r.t.Fatalf("%s: status %d, want 402 Pro refusal: %s", where, p.Code, p.Raw)
	}
	if !strings.Contains(p.Raw, "agnt mock") || !strings.Contains(p.Raw, "Pro") {
		r.t.Fatalf("%s: 402 body is not the loud Pro refusal: %s", where, p.Raw)
	}
}

// On the free tier the basic happy-path Stripe mock, the mail/SMS catcher and
// custom mocks work; every other gateway, the Stripe depth, and every failure
// or chaos mode are refused loudly. Nothing fails silently.
func TestFreeTierGate(t *testing.T) {
	r := newFreeRig(t, "stripe", "paypal", "square", "braintree", "adyen", "paddle", "mollie", "resend", "postmark", "ses", "twilio")

	t.Run("basic Stripe payment works", func(t *testing.T) {
		ok := r.must(r.stripe("POST", "/v1/payment_intents", "amount=2000&currency=usd&confirm=true&payment_method=pm_card_visa"), 200)
		if ok["status"] != "succeeded" {
			t.Fatalf("basic payment did not succeed: %v", ok["status"])
		}
		// Customers, products, prices and a payment-mode checkout are free too.
		r.must(r.stripe("POST", "/v1/customers", "email=a@example.com"), 200)
		pr := r.must(r.stripe("POST", "/v1/prices", "unit_amount=900&currency=usd&product_data[name]=Plan"), 200)
		r.must(r.stripe("POST", "/v1/checkout/sessions",
			"mode=payment&success_url=http://localhost/ok&line_items[0][price]="+str(pr["id"])+"&line_items[0][quantity]=1"), 200)
	})

	t.Run("failure and chaos test cards are refused, not silently run", func(t *testing.T) {
		// A decline must never read as a success the app never tested.
		r.proRefused(r.stripe("POST", "/v1/payment_intents", "amount=2000&currency=usd&confirm=true&payment_method=pm_card_visa_chargeDeclined"), "decline card")
		r.proRefused(r.stripe("POST", "/v1/payment_intents", "amount=2000&currency=usd&confirm=true&payment_method=pm_card_authenticationRequired&return_url=http://localhost/"), "3DS card")
		r.proRefused(r.stripe("POST", "/v1/payment_intents", "amount=2000&currency=usd&confirm=true&payment_method=pm_card_createDispute&return_url=http://localhost/"), "dispute card")
	})

	t.Run("SEPA and iDEAL are refused", func(t *testing.T) {
		r.proRefused(r.stripe("POST", "/v1/payment_intents",
			"amount=2000&currency=eur&confirm=true&automatic_payment_methods[enabled]=true&return_url=http://localhost/done&payment_method_data[type]=sepa_debit&payment_method_data[sepa_debit][iban]=DE89370400440532013000&payment_method_data[billing_details][name]=A&payment_method_data[billing_details][email]=a@example.com"), "SEPA")
	})

	t.Run("Stripe depth operations are refused", func(t *testing.T) {
		r.proRefused(r.stripe("POST", "/v1/coupons", "percent_off=25&duration=once"), "coupon")
		r.proRefused(r.stripe("POST", "/v1/subscriptions", "customer=cus_x&items[0][price]=price_x"), "subscription")
		r.proRefused(r.stripe("POST", "/v1/invoices", "customer=cus_x"), "invoice")
		r.proRefused(r.stripe("POST", "/v1/setup_intents", ""), "setup intent")
		r.proRefused(r.stripe("POST", "/v1/billing_portal/sessions", "customer=cus_x&return_url=http://localhost/"), "billing portal")
	})

	t.Run("checkout subscription mode is refused", func(t *testing.T) {
		r.proRefused(r.stripe("POST", "/v1/checkout/sessions",
			"mode=subscription&success_url=http://localhost/ok&line_items[0][price]=price_x&line_items[0][quantity]=1"), "checkout subscription mode")
	})

	t.Run("the other gateways are refused", func(t *testing.T) {
		r.proRefused(r.do("paypal", "POST", "/v2/checkout/orders",
			`{"intent":"CAPTURE","purchase_units":[{"amount":{"currency_code":"USD","value":"10.00"}}]}`,
			"Authorization", "Bearer A", "Content-Type", "application/json"), "paypal order")
		r.proRefused(r.do("square", "POST", "/v2/payments",
			`{"idempotency_key":"k","source_id":"cnon:card-nonce-ok","amount_money":{"amount":100,"currency":"USD"}}`,
			"Authorization", "Bearer EAAA"), "square payment")
		r.proRefused(r.do("braintree", "POST", "/graphql", `{"query":"query { ping }"}`,
			"Authorization", btAuth, "Braintree-Version", "2019-01-01"), "braintree ping")
		r.proRefused(r.do("adyen", "POST", "/v72/payments", `{"merchantAccount":"M","reference":"r","amount":{"value":1,"currency":"EUR"},"paymentMethod":{"type":"scheme"}}`,
			"X-API-Key", "agnt-mock-test"), "adyen payment")
		r.proRefused(r.do("paddle", "GET", "/products", "", "Authorization", pdKey), "paddle products")
		r.proRefused(r.do("mollie", "GET", "/v2/payments", "", "Authorization", molKey), "mollie payments")
	})

	t.Run("the mail and SMS catcher works, its failure addresses do not", func(t *testing.T) {
		basic := "Basic " + base64.StdEncoding.EncodeToString([]byte("AC1:tok"))
		// Plain capture is free on every provider.
		r.must(r.do("resend", "POST", "/emails", `{"from":"a@example.com","to":"b@example.com","subject":"s","text":"t"}`, "Authorization", "Bearer re_1"), 200)
		r.must(r.do("postmark", "POST", "/email", `{"From":"a@example.com","To":"b@example.com","Subject":"s","TextBody":"t"}`, "X-Postmark-Server-Token", "POSTMARK_API_TEST"), 200)
		r.must(r.do("postmark", "POST", "/templates", `{"Name":"W","Alias":"welcome","Subject":"s","TextBody":"t"}`, "X-Postmark-Server-Token", "POSTMARK_API_TEST"), 200)
		r.must(r.do("postmark", "POST", "/email/withTemplate", `{"From":"a@example.com","To":"b@example.com","TemplateAlias":"welcome","TemplateModel":{}}`, "X-Postmark-Server-Token", "POSTMARK_API_TEST"), 200)
		r.must(r.do("postmark", "POST", "/email/batchWithTemplates", `{"Messages":[{"From":"a@example.com","To":"b@example.com","TemplateAlias":"welcome","TemplateModel":{}}]}`, "X-Postmark-Server-Token", "POSTMARK_API_TEST"), 200)
		r.must(r.do("ses", "POST", "/v2/email/outbound-emails", `{"FromEmailAddress":"a@example.com","Destination":{"ToAddresses":["b@example.com"]},"Content":{"Simple":{"Subject":{"Data":"s"},"Body":{"Text":{"Data":"t"}}}}}`, "Authorization", "AWS4-HMAC-SHA256 x"), 200)
		r.must(r.do("twilio", "POST", "/2010-04-01/Accounts/AC1/Messages.json", "To=%2B15551234567&From=%2B15005550006&Body=hi", "Authorization", basic), 201)

		// The published failure test addresses and magic numbers are Pro.
		r.proRefused(r.do("resend", "POST", "/emails", `{"from":"a@example.com","to":"bounced@resend.dev","subject":"s","text":"t"}`, "Authorization", "Bearer re_1"), "resend bounce address")
		r.proRefused(r.do("postmark", "POST", "/email", `{"From":"a@example.com","To":"hardbounce@bounce-testing.postmarkapp.com","Subject":"s","TextBody":"t"}`, "X-Postmark-Server-Token", "POSTMARK_API_TEST"), "postmark bounce address")
		r.proRefused(r.do("postmark", "POST", "/email/withTemplate", `{"From":"a@example.com","To":"hardbounce@bounce-testing.postmarkapp.com","TemplateAlias":"welcome","TemplateModel":{}}`, "X-Postmark-Server-Token", "POSTMARK_API_TEST"), "postmark template bounce address")
		r.proRefused(r.do("postmark", "POST", "/email/batchWithTemplates", `{"Messages":[{"From":"a@example.com","To":"b@example.com","TemplateAlias":"welcome","TemplateModel":{}},{"From":"a@example.com","To":"hardbounce@bounce-testing.postmarkapp.com","TemplateAlias":"welcome","TemplateModel":{}}]}`, "X-Postmark-Server-Token", "POSTMARK_API_TEST"), "postmark template batch bounce address")
		r.proRefused(r.do("ses", "POST", "/v2/email/outbound-emails", `{"FromEmailAddress":"a@example.com","Destination":{"ToAddresses":["bounce@simulator.amazonses.com"]},"Content":{"Simple":{"Subject":{"Data":"s"},"Body":{"Text":{"Data":"t"}}}}}`, "Authorization", "AWS4-HMAC-SHA256 x"), "ses bounce address")
		r.proRefused(r.do("twilio", "POST", "/2010-04-01/Accounts/AC1/Messages.json", "To=%2B15005550001&From=%2B15005550006&Body=hi", "Authorization", basic), "twilio magic number")
	})

	t.Run("the capability turns Pro on live, without a restart", func(t *testing.T) {
		// Same Set, no reopen: a coupon is refused on the free tier.
		r.proRefused(r.stripe("POST", "/v1/coupons", "percent_off=25&duration=once"), "coupon before toggle")
		r.adv = true // the operator installs the licence; Options.Advanced reads it live.
		r.must(r.stripe("POST", "/v1/coupons", "percent_off=25&duration=once"), 200)
		// And a decline card now runs for real: a genuine card_declined, not Pro.
		dec := r.stripe("POST", "/v1/payment_intents", "amount=2000&currency=usd&confirm=true&payment_method=pm_card_visa_chargeDeclined")
		if dec.Code != 402 || dig(dec.JSON, "error", "code") != "card_declined" {
			t.Fatalf("after toggle a decline should run for real: %s", dec.Raw)
		}
		r.adv = false // and back off again, still no restart.
		r.proRefused(r.stripe("POST", "/v1/coupons", "percent_off=25&duration=once"), "coupon after toggle back")
	})
}
