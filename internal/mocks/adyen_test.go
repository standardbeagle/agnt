package mocks

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/standardbeagle/agnt/internal/testutil/bubble"
)

func (r *rig) adyen(path, body string, hdr ...string) reply {
	r.t.Helper()
	return r.do("adyen", "POST", "/v72"+path, body, append([]string{"X-API-Key", "agnt-mock-test"}, hdr...)...)
}

// adyenHook reads the next webhook's only NotificationRequestItem and checks
// its HMAC the way Adyen's docs describe.
func (r *rig) adyenHook(key string) map[string]any {
	r.t.Helper()
	_, body := r.hook()
	var n map[string]any
	json.Unmarshal(body, &n)
	it := asMap(dig(asList(n["notificationItems"])[0], "NotificationRequestItem"))
	want := adyenSign(key, adyenSigning(str(it["pspReference"]), str(it["originalReference"]), str(it["merchantAccountCode"]), str(it["merchantReference"]),
		toInt(dig(it, "amount", "value")), str(dig(it, "amount", "currency")), str(it["eventCode"]), str(it["success"])))
	if got := str(dig(it, "additionalData", "hmacSignature")); got != want || n["live"] != "false" {
		r.t.Fatalf("webhook signature %q, want %q: %s", got, want, body)
	}
	return it
}

func TestAdyen(t *testing.T) {
	const visa = `{"type":"scheme","encryptedCardNumber":"test_4111111111111111","encryptedExpiryMonth":"test_03","encryptedExpiryYear":"test_2030","encryptedSecurityCode":"test_737"}`
	// 4111111111111111 is not on Adyen's list; use one that is.
	mc := strings.ReplaceAll(visa, "4111111111111111", "5555555555554444")
	type payFunc func(ref, pm string, extra ...string) reply
	open := func(t *testing.T) (*rig, string, payFunc) {
		r := newRig(t, "adyen")
		return r, r.set.Server("adyen").prov.(*adyen).hmacKey, func(ref, pm string, extra ...string) reply {
			return r.adyen("/payments", `{"merchantAccount":"TestMerchant","reference":"`+ref+`","returnUrl":"http://localhost/back","amount":{"value":1130,"currency":"EUR"},"paymentMethod":`+pm+strings.Join(extra, "")+`}`)
		}
	}
	r, key, pay := open(t)

	t.Run("the signature matches Adyen's published example", func(t *testing.T) {
		// docs.adyen.com/development-resources/webhooks/secure-webhooks/verify-hmac-signatures
		sample := "44782DEF547AAA06" + "C910C43932B1EB0C" + "71FC68D9D0C05755" + "0C48EC2ACF6BA056"
		got := adyenSign(sample, adyenSigning("7914073381342284", "", "TestMerchant", "TestPayment-1407325143704", 1130, "EUR", "AUTHORISATION", "true"))
		if got != "coqCmt/IZ4E3CzPvMY8zTjQVL5hYJUiBRg8UU+iCWo0=" {
			t.Fatalf("signature %q", got)
		}
	})

	t.Run("needs an API key", func(t *testing.T) {
		out := r.do("adyen", "POST", "/v72/payments", `{}`)
		if out.Code != 401 || out.JSON["errorType"] != "security" {
			t.Fatalf("no key: %d %s", out.Code, out.Raw)
		}
	})

	t.Run("authorised with the test_ prefix, captured at once", func(t *testing.T) {
		bubble.Test(t, func(t *testing.T) {
			r, key, pay := open(t)
			out := r.must(pay("order-1", mc), 200)
			if out["resultCode"] != "Authorised" || len(str(out["pspReference"])) != 16 || dig(out, "paymentMethod", "brand") != "mc" {
				t.Fatalf("payment: %v", out)
			}
			it := r.adyenHook(key)
			if it["eventCode"] != "AUTHORISATION" || it["success"] != "true" || it["pspReference"] != out["pspReference"] || it["merchantReference"] != "order-1" {
				t.Fatalf("webhook: %v", it)
			}
			ref := r.must(r.adyen("/payments/"+str(out["pspReference"])+"/refunds", `{"merchantAccount":"TestMerchant","amount":{"value":500,"currency":"EUR"}}`), 201)
			if ref["status"] != "received" || ref["paymentPspReference"] != out["pspReference"] {
				t.Fatalf("refund: %v", ref)
			}
			it = r.adyenHook(key)
			if it["eventCode"] != "REFUND" || it["success"] != "true" || it["originalReference"] != out["pspReference"] || toInt(dig(it, "amount", "value")) != 500 {
				t.Fatalf("refund webhook: %v", it)
			}
		})
	})

	t.Run("manual capture, over-capture fails in the webhook, cancel after capture fails", func(t *testing.T) {
		bubble.Test(t, func(t *testing.T) {
			r, key, pay := open(t)
			out := r.must(pay("order-2", mc, `,"additionalData":{"manualCapture":"true"}`), 200)
			r.adyenHook(key)
			psp := str(out["pspReference"])
			r.must(r.adyen("/payments/"+psp+"/refunds", `{"merchantAccount":"TestMerchant","amount":{"value":100,"currency":"EUR"}}`), 201)
			if it := r.adyenHook(key); it["success"] != "false" {
				t.Fatalf("refund before capture: %v", it)
			}
			r.must(r.adyen("/payments/"+psp+"/captures", `{"merchantAccount":"TestMerchant","amount":{"value":2000,"currency":"EUR"}}`), 201)
			if it := r.adyenHook(key); it["eventCode"] != "CAPTURE" || it["success"] != "false" {
				t.Fatalf("over-capture: %v", it)
			}
			r.must(r.adyen("/payments/"+psp+"/captures", `{"merchantAccount":"TestMerchant","amount":{"value":1130,"currency":"EUR"}}`), 201)
			if it := r.adyenHook(key); it["success"] != "true" {
				t.Fatalf("capture: %v", it)
			}
			r.must(r.adyen("/payments/"+psp+"/cancels", `{"merchantAccount":"TestMerchant"}`), 201)
			if it := r.adyenHook(key); it["eventCode"] != "CANCELLATION" || it["success"] != "false" {
				t.Fatalf("cancel after capture: %v", it)
			}
			r.must(r.adyen("/payments/"+psp+"/reversals", `{"merchantAccount":"TestMerchant"}`), 201)
			if it := r.adyenHook(key); it["eventCode"] != "CANCEL_OR_REFUND" || it["success"] != "true" || toInt(dig(it, "amount", "value")) != 1130 {
				t.Fatalf("reversal: %v", it)
			}
		})
	})

	t.Run("cancel by merchant reference", func(t *testing.T) {
		bubble.Test(t, func(t *testing.T) {
			r, key, pay := open(t)
			r.must(pay("order-3", mc, `,"additionalData":{"manualCapture":"true"}`), 200)
			r.adyenHook(key)
			r.must(r.adyen("/cancels", `{"merchantAccount":"TestMerchant","paymentReference":"order-3"}`), 201)
			if it := r.adyenHook(key); it["eventCode"] != "CANCELLATION" || it["success"] != "true" {
				t.Fatalf("cancel: %v", it)
			}
		})
	})

	t.Run("result-code testing values", func(t *testing.T) {
		withHolder := strings.Replace(mc, `"type":"scheme"`, `"type":"scheme","holderName":"CVC_DECLINED"`, 1)
		out := r.must(pay("order-4", withHolder), 200)
		if out["resultCode"] != "Refused" || out["refusalReason"] != "CVC Declined" || out["refusalReasonCode"] != "24" {
			t.Fatalf("holderName: %v", out)
		}
		if it := r.adyenHook(key); it["success"] != "false" || it["reason"] != "CVC Declined" {
			t.Fatalf("refusal webhook: %v", it)
		}
		out = r.must(pay("order-5", mc, `,"additionalData":{"RequestedTestAcquirerResponseCode":"6"}`), 200)
		if out["resultCode"] != "Refused" || out["refusalReason"] != "Expired Card" {
			t.Fatalf("response code: %v", out)
		}
		r.adyenHook(key)
	})

	t.Run("validation, unsupported and unknown cards", func(t *testing.T) {
		if out := r.adyen("/payments", `{"merchantAccount":"TestMerchant","amount":{"value":1,"currency":"EUR"},"paymentMethod":`+mc+`}`); out.Code != 422 || out.JSON["errorCode"] != "130" {
			t.Fatalf("no reference: %d %s", out.Code, out.Raw)
		}
		if out := pay("x", visa); out.Code != 422 || out.JSON["errorCode"] != "101" || strings.Contains(out.Raw, "4111111111111111") {
			t.Fatalf("an unlisted card: %d %s", out.Code, out.Raw)
		}
		if out := pay("x", `{"type":"ideal"}`); out.Code != 501 || !strings.Contains(out.Raw, "agnt mock") {
			t.Fatalf("ideal: %d %s", out.Code, out.Raw)
		}
		if out := pay("x", `{"type":"scheme","encryptedCardNumber":"adyenjs_0_1_25$abc"}`); out.Code != 501 {
			t.Fatalf("real client encryption: %d %s", out.Code, out.Raw)
		}
		if out := r.adyen("/payments/NOPE/captures", `{"merchantAccount":"TestMerchant","amount":{"value":1,"currency":"EUR"}}`); out.Code != 422 {
			t.Fatalf("unknown psp: %d %s", out.Code, out.Raw)
		}
		if out := r.adyen("/sessions", `{}`); out.Code != 501 || out.JSON["errorCode"] == nil {
			t.Fatalf("sessions: %d %s", out.Code, out.Raw)
		}
		if out := r.do("adyen", "POST", "/v71/payments", `{}`, "X-API-Key", "agnt-mock-test"); out.Code != 501 {
			t.Fatalf("another API version: %d %s", out.Code, out.Raw)
		}
	})

	t.Run("an idempotency key replays the first answer", func(t *testing.T) {
		body := `{"merchantAccount":"TestMerchant","reference":"order-6","returnUrl":"http://localhost/back","amount":{"value":1130,"currency":"EUR"},"paymentMethod":` + mc + `}`
		a := r.must(r.adyen("/payments", body, "Idempotency-Key", "k-6"), 200)
		b := r.adyen("/payments", body, "Idempotency-Key", "k-6")
		if b.JSON["pspReference"] != a["pspReference"] || b.Header.Get("Idempotency-Key") == "" {
			t.Fatalf("replay: %v / %s", a, b.Raw)
		}
		r.adyenHook(key)
	})
}
