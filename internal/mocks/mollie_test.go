package mocks

import (
	"encoding/json"
	"net/url"
	"strings"
	"testing"
	"time"
)

// A test key built from parts, so no key-shaped literal sits in the source.
var molKey = "Bearer " + "test" + "_" + strings.Repeat("x", 30)

func (r *rig) mollie(method, path, body string) reply {
	r.t.Helper()
	return r.do("mollie", method, path, body, "Authorization", molKey)
}

// molHook reads the next webhook: a form with the payment id and nothing else.
func (r *rig) molHook() string {
	r.t.Helper()
	q, body := r.hook()
	v, err := url.ParseQuery(string(body))
	if err != nil || len(v) != 1 || q.Header.Get("Content-Type") != "application/x-www-form-urlencoded" {
		r.t.Fatalf("webhook is not a form with only id: %s %s", q.Header.Get("Content-Type"), body)
	}
	for k := range q.Header {
		if strings.Contains(strings.ToLower(k), "signature") {
			r.t.Fatalf("Mollie documents no webhook signature, but %s was sent", k)
		}
	}
	return v.Get("id")
}

func TestMollie(t *testing.T) {
	r := newRig(t, "mollie")
	hook := r.set.Server("mollie").cfg.Webhook
	create := func(value string) map[string]any {
		t.Helper()
		out := r.mollie("POST", "/v2/payments", `{"amount":{"currency":"EUR","value":"`+value+`"},"description":"Order 1","redirectUrl":"http://localhost/done","webhookUrl":"`+hook+`"}`)
		if out.Code != 201 || out.Header.Get("Content-Type") != "application/hal+json" {
			t.Fatalf("create: %d %s %s", out.Code, out.Header.Get("Content-Type"), out.Raw)
		}
		return out.JSON
	}
	pick := func(id, status string) reply {
		return r.do("mollie", "POST", "/checkout/"+id, url.Values{"status": {status}}.Encode())
	}

	t.Run("keys: missing, live and not test are refused", func(t *testing.T) {
		if out := r.do("mollie", "GET", "/v2/payments", ""); out.Code != 401 || out.JSON["title"] != "Unauthorized Request" {
			t.Fatalf("no key: %d %s", out.Code, out.Raw)
		}
		live := "Bearer " + "live" + "_" + strings.Repeat("x", 30)
		if out := r.do("mollie", "GET", "/v2/payments", "", "Authorization", live); out.Code != 401 || !strings.Contains(out.Raw, "live") {
			t.Fatalf("live key: %d %s", out.Code, out.Raw)
		}
	})

	t.Run("pay at the checkout page; the webhook carries only the id", func(t *testing.T) {
		p := create("10.00")
		if p["status"] != "open" || !strings.HasPrefix(str(p["id"]), "tr_") || dig(p, "_links", "checkout", "href") == nil {
			t.Fatalf("payment: %v", p)
		}
		page := r.do("mollie", "GET", "/checkout/"+str(p["id"]), "")
		if page.Code != 200 || !strings.Contains(page.Raw, "agnt mock checkout, not Mollie") || strings.Contains(page.Raw, "<script") {
			t.Fatalf("page: %d %s", page.Code, page.Raw)
		}
		if out := pick(str(p["id"]), "paid"); out.Code != 200 {
			t.Fatalf("pick: %d", out.Code)
		}
		if id := r.molHook(); id != p["id"] {
			t.Fatalf("webhook id %q", id)
		}
		got := r.mollie("GET", "/v2/payments/"+str(p["id"]), "").JSON
		if got["status"] != "paid" || got["method"] != "creditcard" || dig(got, "amountRemaining", "value") != "10.00" || dig(got, "_links", "checkout") != nil {
			t.Fatalf("paid: %v", got)
		}
		if out := pick(str(p["id"]), "paid"); out.Code != 409 {
			t.Fatalf("picked twice: %d", out.Code)
		}
	})

	t.Run("magic amount gives its failureReason", func(t *testing.T) {
		p := create("1007.00")
		pick(str(p["id"]), "failed")
		r.molHook()
		got := r.mollie("GET", "/v2/payments/"+str(p["id"]), "").JSON
		if got["status"] != "failed" || dig(got, "details", "failureReason") != "insufficient_funds" {
			t.Fatalf("failed: %v", got)
		}
	})

	t.Run("cancel an open payment, not a paid one", func(t *testing.T) {
		p := create("5.00")
		c := r.must(r.mollie("DELETE", "/v2/payments/"+str(p["id"]), ""), 200)
		if c["status"] != "canceled" || c["isCancelable"] != nil {
			t.Fatalf("cancel: %v", c)
		}
		r.molHook()
		if out := r.mollie("DELETE", "/v2/payments/"+str(p["id"]), ""); out.Code != 422 || out.Header.Get("Content-Type") != "application/hal+json" {
			t.Fatalf("cancel twice: %d %s", out.Code, out.Raw)
		}
	})

	t.Run("refunds: bounded, cancelable while pending, settle later", func(t *testing.T) {
		p := create("20.00")
		id := str(p["id"])
		if out := r.mollie("POST", "/v2/payments/"+id+"/refunds", `{"amount":{"currency":"EUR","value":"1.00"}}`); out.Code != 422 {
			t.Fatalf("refund of an open payment: %d", out.Code)
		}
		pick(id, "paid")
		r.molHook()
		if out := r.mollie("POST", "/v2/payments/"+id+"/refunds", `{"amount":{"currency":"EUR","value":"25.00"}}`); out.Code != 422 || out.JSON["field"] != "amount" {
			t.Fatalf("over-refund: %d %s", out.Code, out.Raw)
		}
		a := r.must(r.mollie("POST", "/v2/payments/"+id+"/refunds", `{"amount":{"currency":"EUR","value":"5.00"}}`), 201)
		b := r.must(r.mollie("POST", "/v2/payments/"+id+"/refunds", `{"amount":{"currency":"EUR","value":"3.00"}}`), 201)
		if a["status"] != "pending" || !strings.HasPrefix(str(a["id"]), "re_") {
			t.Fatalf("refund: %v", a)
		}
		if out := r.mollie("DELETE", "/v2/payments/"+id+"/refunds/"+str(b["id"]), ""); out.Code != 204 {
			t.Fatalf("cancel refund: %d %s", out.Code, out.Raw)
		}
		if got := r.mollie("GET", "/v2/payments/"+id, "").JSON; dig(got, "amountRemaining", "value") != "15.00" || dig(got, "amountRefunded", "value") != "5.00" {
			t.Fatalf("amounts: %v %v", got["amountRemaining"], got["amountRefunded"])
		}
		deadline := time.Now().Add(6 * time.Second) // a generous ceiling over the 2s settle
		for {
			if r.mollie("GET", "/v2/payments/"+id+"/refunds/"+str(a["id"]), "").JSON["status"] == "refunded" {
				break
			}
			if time.Now().After(deadline) {
				t.Fatal("refund never settled")
			}
			time.Sleep(100 * time.Millisecond)
		}
		if got := r.molHook(); got != id {
			t.Fatalf("refund webhook id %q", got)
		}
		l := r.must(r.mollie("GET", "/v2/payments/"+id+"/refunds", ""), 200)
		if l["count"] != 2.0 || len(asList(dig(l, "_embedded", "refunds"))) != 2 {
			t.Fatalf("refund list: %v", l)
		}
	})

	t.Run("lists page newest first", func(t *testing.T) {
		l := r.must(r.mollie("GET", "/v2/payments?limit=2", ""), 200)
		ps := asList(dig(l, "_embedded", "payments"))
		if len(ps) != 2 || dig(l, "_links", "next", "href") == nil {
			t.Fatalf("list: %v", l)
		}
		next, _ := url.Parse(str(dig(l, "_links", "next", "href")))
		more := r.must(r.mollie("GET", "/v2/payments?"+next.RawQuery, ""), 200)
		if asMap(asList(dig(more, "_embedded", "payments"))[0])["id"] == asMap(ps[1])["id"] {
			t.Fatal("the next page repeats the last payment")
		}
	})

	t.Run("validation, unsupported and the page's links", func(t *testing.T) {
		if out := r.mollie("POST", "/v2/payments", `{"amount":{"currency":"EUR","value":"10"},"description":"x","redirectUrl":"http://localhost/"}`); out.JSON["field"] != "amount.value" {
			t.Fatalf("amount format: %s", out.Raw)
		}
		if out := r.mollie("POST", "/v2/payments", `{"amount":{"currency":"EUR","value":"10.00"},"description":"x","redirectUrl":"javascript:alert(1)"}`); out.JSON["field"] != "redirectUrl" {
			t.Fatalf("script URL: %s", out.Raw)
		}
		if out := r.mollie("POST", "/v2/payments", `{"amount":{"currency":"EUR","value":"10.00"},"description":"x","redirectUrl":"http://localhost/","sequenceType":"first"}`); out.Code != 501 {
			t.Fatalf("recurring: %d %s", out.Code, out.Raw)
		}
		if out := r.mollie("POST", "/v2/payments/tr_x/captures", `{}`); out.Code != 501 || out.Header.Get("Content-Type") != "application/hal+json" {
			t.Fatalf("captures: %d %s", out.Code, out.Raw)
		}
		if out := r.mollie("GET", "/v2/payments/tr_none", ""); out.Code != 404 {
			t.Fatalf("not found: %d", out.Code)
		}
		p := r.must(r.mollie("POST", "/v2/payments", `{"amount":{"currency":"EUR","value":"10.00"},"description":"<b>x</b>","redirectUrl":"http://localhost/?a=\"><script>"}`), 201)
		page := r.do("mollie", "GET", "/checkout/"+str(p["id"]), "")
		if strings.Contains(page.Raw, "<b>x</b>") || strings.Contains(page.Raw, "<script") {
			t.Fatalf("the page is not escaped: %s", page.Raw)
		}
		done := pick(str(p["id"]), "paid")
		if strings.Contains(done.Raw, `"><script>`) {
			t.Fatalf("the back link is not escaped: %s", done.Raw)
		}
		var b map[string]any
		json.Unmarshal([]byte(r.mollie("GET", "/v2/payments/"+str(p["id"]), "").Raw), &b)
		if b["_refunds"] != nil {
			t.Fatal("the mock's own keys leak into the payment")
		}
	})
}
