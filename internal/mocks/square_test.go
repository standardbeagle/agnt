package mocks

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

const sqTok = "Bearer EAAAEagntmock"

func (r *rig) square(method, path, body string) reply {
	r.t.Helper()
	return r.do("square", method, path, body, "Authorization", sqTok, "Square-Version", "2026-12-16")
}

func sqCode(p reply) string { return str(dig(asList(p.JSON["errors"])[0], "code")) }

func TestSquare(t *testing.T) {
	t.Parallel() // the refund or debit settles in real time, over real sockets
	r := newRig(t, "square")
	srv := r.set.Server("square")
	key := srv.prov.(*square).sigKey
	n := 0
	pay := func(extra string) reply {
		n++
		return r.square("POST", "/v2/payments", `{"idempotency_key":"k`+strings.Repeat("x", n)+`","amount_money":{"amount":1000,"currency":"USD"}`+extra+`}`)
	}

	t.Run("needs a token", func(t *testing.T) {
		if out := r.do("square", "GET", "/v2/payments", ""); out.Code != 401 || sqCode(out) != "UNAUTHORIZED" {
			t.Fatalf("no token: %d %s", out.Code, out.Raw)
		}
	})

	t.Run("card payment completes and signs its webhook", func(t *testing.T) {
		p := asMap(r.must(pay(`,"source_id":"cnon:card-nonce-ok"`), 200)["payment"])
		if p["status"] != "COMPLETED" || dig(p, "card_details", "status") != "CAPTURED" {
			t.Fatalf("payment: %v", p)
		}
		q, body := r.hook()
		if got, want := q.Header.Get("x-square-hmacsha256-signature"), sqSign(key, srv.cfg.Webhook, body); got != want {
			t.Fatalf("signature %q, want %q", got, want)
		}
		var ev map[string]any
		json.Unmarshal(body, &ev)
		if ev["type"] != "payment.created" || dig(ev, "data", "id") != p["id"] || dig(ev, "data", "object", "payment", "id") != p["id"] {
			t.Fatalf("event: %s", body)
		}
		got := asMap(r.must(r.square("GET", "/v2/payments/"+str(p["id"]), ""), 200)["payment"])
		if got["status"] != "COMPLETED" {
			t.Fatalf("get: %v", got)
		}
		if l := asList(r.must(r.square("GET", "/v2/payments?limit=1", ""), 200)["payments"]); len(l) != 1 {
			t.Fatalf("list: %v", l)
		}
	})

	t.Run("the signature matches Square's published example", func(t *testing.T) {
		// developer.squareup.com/docs/webhooks/step3validate
		if got := sqSign("asdf1234", "https://example.com/webhook", []byte(`{"hello":"world"}`)); got != "2kRE5qRU2tR+tBGlDwMEw2avJ7QM4ikPYD/PJ3bd9Og=" {
			t.Fatalf("signature %q", got)
		}
	})

	t.Run("idempotency key in the body", func(t *testing.T) {
		b := `{"idempotency_key":"same","source_id":"cnon:card-nonce-ok","amount_money":{"amount":500,"currency":"USD"}}`
		a := r.must(r.square("POST", "/v2/payments", b), 200)
		again := r.must(r.square("POST", "/v2/payments", b), 200)
		if dig(a, "payment", "id") != dig(again, "payment", "id") {
			t.Fatal("a retry made a second payment")
		}
		out := r.square("POST", "/v2/payments", strings.Replace(b, "500", "600", 1))
		if out.Code != 400 || sqCode(out) != "IDEMPOTENCY_KEY_REUSED" {
			t.Fatalf("changed body: %d %s", out.Code, out.Raw)
		}
		if out := r.square("POST", "/v2/payments", `{"source_id":"cnon:card-nonce-ok","amount_money":{"amount":1,"currency":"USD"}}`); sqCode(out) != "MISSING_REQUIRED_PARAMETER" {
			t.Fatalf("no key: %s", out.Raw)
		}
	})

	t.Run("delayed capture: complete and cancel", func(t *testing.T) {
		p := asMap(r.must(pay(`,"source_id":"cnon:card-nonce-ok","autocomplete":false`), 200)["payment"])
		if p["status"] != "APPROVED" || dig(p, "card_details", "status") != "AUTHORIZED" {
			t.Fatalf("approved: %v", p)
		}
		done := asMap(r.must(r.square("POST", "/v2/payments/"+str(p["id"])+"/complete", `{}`), 200)["payment"])
		if done["status"] != "COMPLETED" {
			t.Fatalf("complete: %v", done)
		}
		if out := r.square("POST", "/v2/payments/"+str(p["id"])+"/cancel", `{}`); out.Code != 400 {
			t.Fatalf("cancel after complete: %d", out.Code)
		}
		v := asMap(r.must(pay(`,"source_id":"cnon:card-nonce-ok","autocomplete":false`), 200)["payment"])
		c := asMap(r.must(r.square("POST", "/v2/payments/"+str(v["id"])+"/cancel", `{}`), 200)["payment"])
		if c["status"] != "CANCELED" || dig(c, "card_details", "status") != "VOIDED" {
			t.Fatalf("cancel: %v", c)
		}
		if out := r.square("POST", "/v2/payments/"+str(v["id"])+"/complete", `{}`); out.Code != 400 {
			t.Fatalf("complete after cancel: %d", out.Code)
		}
		r.must(r.square("POST", "/v2/payments", `{"idempotency_key":"bykey","source_id":"cnon:card-nonce-ok","autocomplete":false,"amount_money":{"amount":700,"currency":"USD"}}`), 200)
		r.must(r.square("POST", "/v2/payments/cancel", `{"idempotency_key":"bykey"}`), 200)
		k := srv.prov.(*square).keys["payment\x00bykey"]
		if s := srv.prov.(*square).payments[k.payment]["status"]; s != "CANCELED" {
			t.Fatalf("cancel by key: %v", s)
		}
	})

	t.Run("published failure tokens", func(t *testing.T) {
		for tok, code := range map[string]string{
			"cnon:card-nonce-declined": "CARD_DECLINED", "cnon:card-nonce-rejected-cvv": "CVV_FAILURE",
			"cnon:card-nonce-rejected-postalcode": "ADDRESS_VERIFICATION_FAILURE", "cnon:card-nonce-rejected-expiration": "INVALID_EXPIRATION",
			"cnon:card-nonce-already-used": "CARD_TOKEN_USED",
		} {
			out := pay(`,"source_id":"` + tok + `"`)
			if out.Code != 400 || sqCode(out) != code {
				t.Fatalf("%s: %d %s", tok, out.Code, out.Raw)
			}
			if code != "CARD_TOKEN_USED" && dig(out.JSON, "payment", "status") != "FAILED" {
				t.Fatalf("%s: no FAILED payment: %s", tok, out.Raw)
			}
		}
	})

	t.Run("other sources are refused or unsupported, never charged", func(t *testing.T) {
		out := pay(`,"source_id":"4111111111111111"`)
		if out.Code != 400 || sqCode(out) != "INVALID_CARD_DATA" || strings.Contains(out.Raw, "4111111111111111") {
			t.Fatalf("card-shaped source: %d %s", out.Code, out.Raw)
		}
		if out := pay(`,"source_id":"cnon:gift-card-nonce-ok"`); out.Code != 501 || !strings.Contains(out.Raw, "agnt mock") {
			t.Fatalf("gift card: %d %s", out.Code, out.Raw)
		}
		if out := r.square("PUT", "/v2/payments/x", `{"idempotency_key":"u"}`); out.Code != 501 {
			t.Fatalf("UpdatePayment: %d %s", out.Code, out.Raw)
		}
	})

	t.Run("refunds settle and are bounded", func(t *testing.T) {
		p := asMap(r.must(pay(`,"source_id":"cnon:card-nonce-ok"`), 200)["payment"])
		id := str(p["id"])
		rf := asMap(r.must(r.square("POST", "/v2/refunds", `{"idempotency_key":"r1","payment_id":"`+id+`","amount_money":{"amount":400,"currency":"USD"},"reason":"test"}`), 200)["refund"])
		if rf["status"] != "PENDING" || rf["payment_id"] != id {
			t.Fatalf("refund: %v", rf)
		}
		if out := r.square("POST", "/v2/refunds", `{"idempotency_key":"r2","payment_id":"`+id+`","amount_money":{"amount":700,"currency":"USD"}}`); sqCode(out) != "REFUND_AMOUNT_INVALID" {
			t.Fatalf("over-refund: %s", out.Raw)
		}
		if out := r.square("POST", "/v2/refunds", `{"idempotency_key":"r3","payment_id":"`+id+`","amount_money":{"amount":1,"currency":"EUR"}}`); sqCode(out) != "CURRENCY_MISMATCH" {
			t.Fatalf("currency: %s", out.Raw)
		}
		a := asMap(r.must(pay(`,"source_id":"cnon:card-nonce-ok","autocomplete":false`), 200)["payment"])
		if out := r.square("POST", "/v2/refunds", `{"idempotency_key":"r4","payment_id":"`+str(a["id"])+`","amount_money":{"amount":1,"currency":"USD"}}`); sqCode(out) != "PAYMENT_NOT_REFUNDABLE" {
			t.Fatalf("approved payment: %s", out.Raw)
		}
		if got := asMap(r.must(r.square("GET", "/v2/payments/"+id, ""), 200)["payment"]); dig(got, "refunded_money", "amount") != 400.0 {
			t.Fatalf("refunded_money: %v", got["refunded_money"])
		}
		var got map[string]any
		wait.Until(t, "Square refund settlement", func() bool {
			got = asMap(r.must(r.square("GET", "/v2/refunds/"+str(rf["id"]), ""), 200)["refund"])
			return got["status"] == "COMPLETED"
		}, wait.Within(6*time.Second), wait.Show(func() string { return fmt.Sprint(got) }))
		if l := asList(r.must(r.square("GET", "/v2/refunds?status=COMPLETED", ""), 200)["refunds"]); len(l) != 1 {
			t.Fatalf("refund list: %v", l)
		}
	})
}
