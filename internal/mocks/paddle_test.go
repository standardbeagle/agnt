package mocks

import (
	"encoding/json"
	"net/url"
	"strings"
	"testing"
)

// A sandbox key in Paddle's documented shape, built from parts so no
// key-shaped literal sits in the source.
var pdKey = "Bearer " + strings.Join([]string{"pdl", "sdbx", "apikey", strings.Repeat("0", 26), strings.Repeat("a", 22), "abc"}, "_")

func (r *rig) paddle(method, path, body string) reply {
	r.t.Helper()
	return r.do("paddle", method, path, body, "Authorization", pdKey)
}

// pdHook reads the next webhook and checks its Paddle-Signature.
func (r *rig) pdHook(secret string) map[string]any {
	r.t.Helper()
	q, body := r.hook()
	sig := q.Header.Get("Paddle-Signature")
	ts, h1, _ := strings.Cut(strings.TrimPrefix(sig, "ts="), ";h1=")
	if h1 != paddleSign(secret, ts, body) {
		r.t.Fatalf("Paddle-Signature %q does not verify over %s", sig, body)
	}
	var ev map[string]any
	json.Unmarshal(body, &ev)
	return ev
}

// pdHookFor skips webhooks until one of the given type arrives.
func (r *rig) pdHookFor(secret, typ string) map[string]any {
	r.t.Helper()
	for range 20 {
		if ev := r.pdHook(secret); ev["event_type"] == typ {
			return ev
		}
	}
	r.t.Fatalf("no %s webhook", typ)
	return nil
}

func TestPaddle(t *testing.T) {
	t.Parallel() // the refund or debit settles in real time, over real sockets
	r := newRig(t, "paddle")
	srv := r.set.Server("paddle")
	secret := srv.prov.(*paddle).secret

	t.Run("keys: missing, live and not sandbox are refused", func(t *testing.T) {
		if out := r.do("paddle", "GET", "/products", ""); out.Code != 403 || dig(out.JSON, "error", "code") != "authentication_missing" {
			t.Fatalf("no key: %d %s", out.Code, out.Raw)
		}
		live := "Bearer " + strings.Join([]string{"pdl", "live", "apikey", strings.Repeat("0", 26), strings.Repeat("a", 22), "abc"}, "_")
		if out := r.do("paddle", "GET", "/products", "", "Authorization", live); out.Code != 403 || !strings.Contains(out.Raw, "live") {
			t.Fatalf("live key: %d %s", out.Code, out.Raw)
		}
		if out := r.do("paddle", "GET", "/products", "", "Authorization", "Bearer something"); dig(out.JSON, "error", "code") != "invalid_token" {
			t.Fatalf("other key: %s", out.Raw)
		}
	})

	var txn map[string]any
	t.Run("catalog, customer and a transaction", func(t *testing.T) {
		prod := asMap(r.must(r.paddle("POST", "/products", `{"name":"Plan","tax_category":"standard"}`), 201)["data"])
		if !strings.HasPrefix(str(prod["id"]), "pro_") || len(str(prod["id"])) != 30 {
			t.Fatalf("product id: %v", prod["id"])
		}
		second := asMap(r.must(r.paddle("POST", "/products", `{"name":"Second","tax_category":"saas"}`), 201)["data"])
		if str(second["id"]) <= str(prod["id"]) {
			t.Fatalf("ids do not sort by creation: %v then %v", prod["id"], second["id"])
		}
		r.pdHook(secret)
		if ev := r.pdHook(secret); ev["event_type"] != "product.created" || !strings.HasPrefix(str(ev["event_id"]), "evt_") {
			t.Fatalf("event: %v", ev)
		}
		price := asMap(r.must(r.paddle("POST", "/prices", `{"description":"One-off","product_id":"`+str(prod["id"])+`","unit_price":{"amount":"1250","currency_code":"USD"}}`), 201)["data"])
		cust := asMap(r.must(r.paddle("POST", "/customers", `{"email":"buyer@example.com"}`), 201)["data"])
		txn = asMap(r.must(r.paddle("POST", "/transactions", `{"customer_id":"`+str(cust["id"])+`","items":[{"price_id":"`+str(price["id"])+`","quantity":2}]}`), 201)["data"])
		if txn["status"] != "ready" || dig(txn, "details", "totals", "grand_total") != "2500" || txn["currency_code"] != "USD" {
			t.Fatalf("transaction: %v", txn)
		}
		got := r.must(r.paddle("GET", "/transactions/"+str(txn["id"]), ""), 200)
		if dig(got, "data", "id") != txn["id"] || dig(got, "meta", "request_id") == nil {
			t.Fatalf("get: %v", got)
		}
		l := r.must(r.paddle("GET", "/prices?product_id="+str(prod["id"]), ""), 200)
		if len(asList(l["data"])) != 1 || dig(l, "meta", "pagination", "has_more") != false {
			t.Fatalf("list: %v", l)
		}
		if out := r.paddle("GET", "/products/pro_nope", ""); out.Code != 404 || dig(out.JSON, "error", "documentation_url") != "https://developer.paddle.com/errors/shared/not_found" {
			t.Fatalf("not found: %d %s", out.Code, out.Raw)
		}
		if out := r.paddle("POST", "/products", `{"name":"x"}`); out.Code != 400 || dig(asList(dig(out.JSON, "error", "errors"))[0], "field") != "tax_category" {
			t.Fatalf("validation: %d %s", out.Code, out.Raw)
		}
	})

	pay := func(t *testing.T, id, card string) reply {
		t.Helper()
		return r.do("paddle", "POST", "/checkout/"+id, url.Values{"card": {card}, "email": {"buyer@example.com"}}.Encode())
	}

	t.Run("checkout page: decline, then pay", func(t *testing.T) {
		page := r.do("paddle", "GET", "/checkout/"+str(txn["id"]), "")
		if page.Code != 200 || !strings.Contains(page.Raw, "agnt mock") || !strings.Contains(page.Raw, "4242") {
			t.Fatalf("page: %d %s", page.Code, page.Raw)
		}
		if out := pay(t, str(txn["id"]), "4000000000000002"); out.Code != 402 {
			t.Fatalf("decline: %d", out.Code)
		}
		ev := r.pdHookFor(secret, "transaction.payment_failed")
		if dig(asList(dig(ev, "data", "payments"))[0], "error_code") != "declined" {
			t.Fatalf("failed payment: %v", ev)
		}
		if out := pay(t, str(txn["id"]), "4111111111111111"); out.Code != 400 {
			t.Fatalf("an unlisted card: %d", out.Code)
		}
		if log, _ := json.Marshal(r.set.Calls("paddle", false, 50)); strings.Contains(string(log), "4111111111111111") {
			t.Fatalf("an unlisted card number reached the call log")
		}
		if out := pay(t, str(txn["id"]), "4242424242424242"); out.Code != 200 {
			t.Fatalf("pay: %d %s", out.Code, out.Raw)
		}
		r.pdHookFor(secret, "transaction.paid")
		ev = r.pdHookFor(secret, "transaction.completed")
		if dig(ev, "data", "status") != "completed" || dig(asList(dig(ev, "data", "payments"))[0], "status") != "captured" {
			t.Fatalf("completed: %v", ev)
		}
		if out := pay(t, str(txn["id"]), "4242424242424242"); out.Code != 409 {
			t.Fatalf("paid twice: %d", out.Code)
		}
	})

	t.Run("refunds: bounded, one pending at a time, approved later", func(t *testing.T) {
		item := str(asMap(asList(dig(txn, "details", "line_items"))[0])["id"])
		over := r.paddle("POST", "/adjustments", `{"action":"refund","transaction_id":"`+str(txn["id"])+`","reason":"r","items":[{"item_id":"`+item+`","type":"partial","amount":"9999"}]}`)
		if over.Code != 400 || dig(over.JSON, "error", "code") != "adjustment_amount_above_remaining_allowed" {
			t.Fatalf("over-refund: %d %s", over.Code, over.Raw)
		}
		adj := asMap(r.must(r.paddle("POST", "/adjustments", `{"action":"refund","transaction_id":"`+str(txn["id"])+`","reason":"r","items":[{"item_id":"`+item+`","type":"partial","amount":"1000"}]}`), 201)["data"])
		if adj["status"] != "pending_approval" || dig(adj, "totals", "total") != "1000" {
			t.Fatalf("adjustment: %v", adj)
		}
		if out := r.paddle("POST", "/adjustments", `{"action":"refund","transaction_id":"`+str(txn["id"])+`","reason":"r","type":"full"}`); dig(out.JSON, "error", "code") != "adjustment_pending_refund_request" {
			t.Fatalf("second while pending: %s", out.Raw)
		}
		ev := r.pdHookFor(secret, "adjustment.updated")
		if dig(ev, "data", "status") != "approved" {
			t.Fatalf("approved: %v", ev)
		}
		full := asMap(r.must(r.paddle("POST", "/adjustments", `{"action":"refund","transaction_id":"`+str(txn["id"])+`","reason":"r","type":"full"}`), 201)["data"])
		if dig(full, "totals", "total") != "1500" {
			t.Fatalf("full refund of the rest: %v", full)
		}
	})

	t.Run("unsupported answers 501, never success", func(t *testing.T) {
		if out := r.paddle("POST", "/subscriptions/x/activate", `{}`); out.Code != 501 {
			t.Fatalf("trial activation: %d %s", out.Code, out.Raw)
		}
		if out := r.paddle("POST", "/transactions", `{"collection_mode":"manual","items":[{"price_id":"pri_x"}]}`); out.Code != 501 {
			t.Fatalf("manual collection: %d %s", out.Code, out.Raw)
		}
		if out := r.paddle("POST", "/adjustments", `{"action":"credit","transaction_id":"x","reason":"r"}`); out.Code != 501 {
			t.Fatalf("credit: %d %s", out.Code, out.Raw)
		}
		draft := asMap(r.must(r.paddle("POST", "/transactions", `{"items":[{"price_id":"`+str(asMap(asMap(asList(txn["items"])[0])["price"])["id"])+`"}]}`), 201)["data"])
		if draft["status"] != "draft" {
			t.Fatalf("no customer: %v", draft["status"])
		}
	})
}
