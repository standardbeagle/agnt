package mocks

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"
)

// The shop's Paddle side: one-time catalog purchases through Paddle Billing,
// fulfilled from transaction.completed, as developer.paddle.com recommends.

// paddleBugCases are the Paddle (and PayPal return-page) mistakes each
// playbook must catch, in the check that names it. "id@gw" picks the shop.
var paddleBugCases = []struct{ playbook, bug, check string }{
	{"return-unpaid@paddle", "trusts_success_url", "The order is not paid when the customer returns without paying"},
	{"return-unpaid@paddle", "trusts_success_url", "Nothing is fulfilled for an unpaid return"},
	{"return-unpaid@paypal", "trusts_success_url", "The order is not paid when the customer returns without paying"},
	{"webhook-late@paddle", "late_failed,no_reconcile", "The order is not marked failed while the webhook is missing"},
	{"webhook-duplicate@paddle", "no_dedupe", "The second delivery changes nothing in the order"},
	{"webhook-duplicate@paddle", "no_dedupe", "No message is sent twice"},
	{"webhook-out-of-order@paddle", "trusts_order,no_reconcile", "The order ends up paid"},
	{"webhook-never@paddle", "no_reconcile", "The app finds out about the payment without the webhook"},
	{"outage-slow-recovery@paddle", "fake_ok", "The app does not claim the checkout worked"},
	{"webhook-forged@paddle", "no_verify", "The app refuses a webhook with a bad signature"},
	{"webhook-forged@paddle", "no_verify", "A forged webhook does not mark the order paid"},
	{"webhook-forged@paddle", "verify_if_present", "The app refuses a webhook with no signature"},
	{"webhook-forged@paddle", "no_tolerance", "The app refuses a stale webhook"},
	{"webhook-forged@paddle", "trusts_header_shape", "The app refuses a webhook whose body was changed"},
	{"webhook-forged@paddle", "refuses_all", "The app accepts the real, signed webhook"},
	{"unknown-event@paddle", "unknown_500", "The app accepts an event type it does not handle"},
	{"card-declined@paddle", "decline_fails_order", "The order stays payable after a decline"},
}

// openGatewayShop opens the shop on Paddle or Mollie. The order may read
// "expired" (Mollie's expired and canceled payments).
func openGatewayShop(t *testing.T, gw string, bugs ...string) *Set {
	t.Helper()
	dir := t.TempDir()
	app := strings.Replace(shopAppJSON, `"refund":`, `"complete": {"method": "POST", "path": "/success/{order}"}, "refund":`, 1)
	app = strings.Replace(app, `"disputed": ["disputed"]`, `"disputed": ["disputed"], "expired": ["expired"]`, 1)
	write(t, dir, ".agnt/mocks/app.json", app)
	s := newShop(bugs...)
	s.gw = gw
	web := httptest.NewServer(s)
	t.Cleanup(web.Close)
	services := []ServiceConfig{{Name: gw, Webhook: web.URL + "/hook/" + gw}, {Name: "resend", Webhook: web.URL + "/hook/resend"}}
	set, err := Open(Options{ProjectDir: dir, App: web.URL, Services: services, Advanced: func() bool { return true }, Warn: func(n, m string) { t.Errorf("%s: %s", n, m) }})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(set.Close)
	s.mailURL = set.Server("resend").URL()
	s.pdURL = set.Server(gw).URL()
	s.appURL = web.URL
	if gw == "mollie" {
		return set
	}
	for _, kv := range set.Env() {
		if kv[0] == "AGNT_MOCK_PADDLE_WEBHOOK_SECRET" {
			s.pdSecret = kv[1]
		}
	}
	if s.pdSecret == "" {
		t.Fatal("no AGNT_MOCK_PADDLE_WEBHOOK_SECRET in the mocks' environment")
	}
	return set
}

func (s *shop) pdCall(method, path string, body any) (int, map[string]any, error) {
	var b []byte
	if body != nil {
		b, _ = json.Marshal(body)
	}
	return s.call(method, s.pdURL+path, strings.NewReader(string(b)), map[string]string{"Authorization": pdKey, "Content-Type": "application/json"})
}

// paddleServe handles the routes that differ for a Paddle shop. It reports
// whether it answered.
func (s *shop) paddleServe(r *http.Request, reply func(int, any)) bool {
	switch p := r.URL.Path; {
	case p == "/checkout":
		s.n++
		id := fmt.Sprintf("o%d", s.n)
		if s.pdPrice == "" {
			_, prod, err := s.pdCall("POST", "/products", map[string]any{"name": "Thing", "tax_category": "standard"})
			if err == nil && prod != nil {
				_, pr, _ := s.pdCall("POST", "/prices", map[string]any{"product_id": dig(prod, "data", "id"), "description": "One thing", "unit_price": map[string]any{"amount": "2000", "currency_code": "USD"}})
				s.pdPrice = str(dig(pr, "data", "id"))
			}
		}
		code, out, err := s.pdCall("POST", "/transactions", map[string]any{"items": []any{map[string]any{"price_id": s.pdPrice, "quantity": 1}}, "custom_data": map[string]any{"order": id}})
		o := &shopOrder{ID: id, Status: "pending", Total: 2000, Currency: "USD"}
		if err != nil || code != 201 {
			if s.bugs["fake_ok"] {
				s.orders[id] = o
				reply(200, map[string]any{"order": id})
				return true
			}
			reply(502, map[string]any{"error": "payments are unavailable"})
			return true
		}
		o.PI = str(dig(out, "data", "id"))
		s.orders[id], s.byPI[o.PI] = o, id
		reply(200, map[string]any{"order": id, "url": dig(out, "data", "checkout", "url")})
		return true
	case strings.HasPrefix(p, "/success/"):
		o := s.orders[strings.TrimPrefix(p, "/success/")]
		if o == nil {
			reply(404, map[string]any{"error": "no such order"})
			return true
		}
		if s.bugs["trusts_success_url"] {
			s.fulfil(o) // the mistake: reaching the success page is taken as payment
		} else if !s.bugs["no_reconcile"] {
			s.paddleReconcile(o)
		}
		reply(200, map[string]any{"order": o.ID, "status": o.Status})
		return true
	case p == "/hook/paddle":
		b, _ := io.ReadAll(r.Body)
		if !s.pdSigned(r.Header.Get("Paddle-Signature"), b) {
			reply(400, map[string]any{"error": "bad signature"})
			return true
		}
		var ev map[string]any
		json.Unmarshal(b, &ev)
		s.paddleEvent(ev, reply)
		return true
	}
	return false
}

// paddleReconcile reads the transaction and fulfils a completed one.
func (s *shop) paddleReconcile(o *shopOrder) {
	if o.PI == "" || o.Status == "paid" {
		return
	}
	if _, t, err := s.pdCall("GET", "/transactions/"+o.PI, nil); err == nil && dig(t, "data", "status") == "completed" {
		s.fulfil(o)
		s.receipt(o)
	}
}

// pdSigned checks Paddle-Signature: ts=<unix>;h1=<hex HMAC-SHA256 of ts:raw
// body>, within Paddle's SDK tolerance of five seconds.
func (s *shop) pdSigned(h string, body []byte) bool {
	if s.bugs["no_verify"] || s.bugs["verify_if_present"] && h == "" {
		return true
	}
	if s.bugs["refuses_all"] {
		return false
	}
	var ts, h1 string
	for _, part := range strings.Split(h, ";") {
		k, v, _ := strings.Cut(part, "=")
		switch k {
		case "ts":
			ts = v
		case "h1":
			h1 = v
		}
	}
	at, err := strconv.ParseInt(ts, 10, 64)
	if err != nil || h1 == "" {
		return false
	}
	fresh := s.bugs["no_tolerance"] || time.Since(time.Unix(at, 0)).Abs() <= 5*time.Second
	if s.bugs["trusts_header_shape"] {
		return len(h1) == 64 && fresh // the mistake: no HMAC over the body
	}
	m := hmac.New(sha256.New, []byte(s.pdSecret))
	m.Write([]byte(ts + ":"))
	m.Write(body)
	return hmac.Equal([]byte(h1), []byte(hex.EncodeToString(m.Sum(nil)))) && fresh
}

func (s *shop) paddleEvent(ev map[string]any, reply func(int, any)) {
	id, typ := str(ev["event_id"]), str(ev["event_type"])
	data := asMap(ev["data"])
	o := s.orders[str(dig(data, "custom_data", "order"))]
	first := !s.seen[id]
	s.seen[id] = true
	handled := strings.HasPrefix(typ, "transaction.")
	switch {
	case !handled && s.bugs["unknown_500"]:
		reply(500, map[string]any{"error": "unhandled event " + typ})
		return
	case o == nil:
	case typ == "transaction.completed" && data["status"] == "completed":
		if first || s.bugs["no_dedupe"] {
			s.fulfil(o)
		}
		s.receipt(o)
	case typ == "transaction.payment_failed" && s.bugs["decline_fails_order"]:
		o.Status = "failed"
	case (typ == "transaction.created" || typ == "transaction.ready") && s.bugs["trusts_order"]:
		o.Status = "pending" // the mistake: an older event overwrites a newer state
	}
	reply(200, map[string]any{})
}

// The Paddle shop as a whole passes, and each Paddle playbook names the
// gateway it ran on.
func TestPaddlePlaybookRefusesAnotherGateway(t *testing.T) {
	set := openShop(t, false)
	if _, err := set.Start("return-unpaid", "", 1); err == nil || !strings.Contains(err.Error(), "paypal, paddle") {
		t.Errorf("return-unpaid ran against Stripe: %v", err)
	}
}
