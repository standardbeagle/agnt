package mocks

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/testutil/bubble"
)

// shop is a small made-up store: the app under test for every playbook. With
// no bugs it does everything right. Each bug is one common mistake.
type shop struct {
	mu         bubble.Mutex
	bugs       map[string]bool
	stripeURL  string
	mailURL    string
	paypalURL  string
	secret     string
	paypal     bool
	gw         string // "paddle" for a Paddle shop; stripe or paypal otherwise
	pdURL      string
	pdSecret   string
	pdPrice    string
	pdPlan     string
	pdOccurred string
	pdBasic    string
	pdPro      string
	pdTotal    int64
	pdAccess   bool
	pdRenewals int
	pdBlocked  bool
	appURL     string
	orders     map[string]*shopOrder
	byPI       map[string]string
	seen       map[string]bool
	plan       string
	planID     string
	periods    int
	paidInv    map[string]bool
	n          int
	client     *http.Client
}

type shopOrder struct {
	ID, PI, Status string
	Shipments      int
	Credits        int
	Receipt        bool
	Total          int64
	Currency       string
	processing     bool
	disputed       bool
}

func newShop(bugs ...string) *shop {
	s := &shop{mu: bubble.NewMutex(), bugs: map[string]bool{}, orders: map[string]*shopOrder{}, byPI: map[string]string{}, seen: map[string]bool{}, plan: "none", paidInv: map[string]bool{}, client: &http.Client{Timeout: 8 * time.Second}}
	for _, b := range bugs {
		s.bugs[b] = true
	}
	return s
}

// call talks to a provider, retrying a lost answer or a 5xx twice.
func (s *shop) call(method, u string, body io.Reader, hdr map[string]string) (int, map[string]any, error) {
	var b []byte
	if body != nil {
		b, _ = io.ReadAll(body)
	}
	var code int
	var out map[string]any
	var err error
	for try := range 3 {
		req, _ := http.NewRequest(method, u, bytes.NewReader(b))
		for k, v := range hdr {
			req.Header.Set(k, v)
		}
		if hdr["Idempotency-Key"] != "" && s.bugs["new_key"] {
			req.Header.Set("Idempotency-Key", fmt.Sprintf("%s-%d", hdr["Idempotency-Key"], try))
		}
		if hdr["Idempotency-Key"] != "" && s.bugs["new_key_looks_secret"] {
			// Different keys that the log, which hides secrets, shows alike.
			req.Header.Set("Idempotency-Key", fmt.Sprintf("key-%032x", try+1))
		}
		var resp *http.Response
		if resp, err = s.client.Do(req); err != nil {
			if s.gw == "paddle" && method == "POST" && u == s.pdURL+"/transactions" {
				return 0, nil, err // reconcile before retrying a create without an idempotency key
			}
			continue
		}
		out = nil
		json.NewDecoder(resp.Body).Decode(&out)
		resp.Body.Close()
		code = resp.StatusCode
		if code < 500 {
			return code, out, nil
		}
		time.Sleep(20 * time.Millisecond)
	}
	return code, out, err
}

func (s *shop) stripeCall(method, path string, form url.Values, key string) (int, map[string]any, error) {
	h := map[string]string{"Authorization": "Bearer sk_test_shop", "Content-Type": "application/x-www-form-urlencoded"}
	if key != "" {
		h["Idempotency-Key"] = key
	}
	return s.call(method, s.stripeURL+path, strings.NewReader(form.Encode()), h)
}

// mail sends one message through Resend. It reports whether it was accepted.
func (s *shop) mail(to, subject, key string) bool {
	for range 5 {
		b, _ := json.Marshal(map[string]any{"from": "shop@example.com", "to": to, "subject": subject, "text": "hello"})
		u, h := s.mailURL+"/emails", map[string]string{"Authorization": "Bearer re_shop", "Content-Type": "application/json", "Idempotency-Key": key}
		if s.bugs["via_ses"] {
			b, _ = json.Marshal(map[string]any{"FromEmailAddress": "shop@example.com", "Destination": map[string]any{"ToAddresses": []string{to}},
				"Content": map[string]any{"Simple": map[string]any{"Subject": map[string]any{"Data": subject}, "Body": map[string]any{"Text": map[string]any{"Data": "hello"}}}}})
			u, h = s.mailURL+"/v2/email/outbound-emails", map[string]string{"Authorization": "AWS4-HMAC-SHA256 Credential=x", "Content-Type": "application/json"}
		}
		code, _, err := s.call("POST", u, bytes.NewReader(b), h)
		if err == nil && code == 200 {
			return true
		}
		if code != 429 || s.bugs["skip_429"] {
			return false
		}
		time.Sleep(20 * time.Millisecond)
	}
	return false
}

func (s *shop) fulfil(o *shopOrder) {
	if o.Status == "paid" && !s.bugs["no_dedupe"] {
		return
	}
	o.Status = "paid"
	o.Shipments++
}

// credit gives the customer loyalty points for a paid order.
func (s *shop) credit(o *shopOrder, first bool) {
	if first || s.bugs["credit_twice"] {
		o.Credits += 10
	}
}

func (s *shop) receipt(o *shopOrder) {
	if s.mailURL == "" || o.Receipt && !s.bugs["no_dedupe"] || s.bugs["no_receipt"] {
		return
	}
	key := "receipt-" + o.ID
	if s.bugs["no_dedupe"] {
		key = ""
	}
	o.Receipt = s.mail("buyer@example.com", "Receipt "+o.ID, key)
	if !o.Receipt && s.bugs["email_blocks"] {
		o.Status = "pending"
	}
}

func (s *shop) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	reply := func(code int, v any) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(code)
		json.NewEncoder(w).Encode(v)
	}
	if s.gw == "paddle" && s.paddleServe(r, reply) || s.gw == "mollie" && s.mollieServe(r, reply) {
		return
	}
	switch p := r.URL.Path; {
	case p == "/checkout":
		s.n++
		id := fmt.Sprintf("o%d", s.n)
		o := &shopOrder{ID: id, Status: "pending", Total: 2000}
		if s.paypal {
			code, out, err := s.call("POST", s.paypalURL+"/v2/checkout/orders", strings.NewReader(`{"intent":"CAPTURE","purchase_units":[{"amount":{"currency_code":"USD","value":"20.00"}}]}`),
				map[string]string{"Authorization": "Bearer " + s.ppToken(), "Content-Type": "application/json", "PayPal-Request-Id": "create-" + id})
			if err != nil || code >= 300 {
				reply(502, map[string]any{"error": "payments are unavailable"})
				return
			}
			o.PI, _ = out["id"].(string)
		} else {
			code, out, err := s.stripeCall("POST", "/v1/payment_intents", url.Values{"amount": {"2000"}, "currency": {"usd"}, "metadata[order]": {id}}, "order-"+id)
			if err != nil || code != 200 {
				if s.bugs["fake_ok"] {
					s.orders[id] = o
					reply(200, map[string]any{"order": id})
					return
				}
				reply(502, map[string]any{"error": "payments are unavailable"})
				return
			}
			o.PI, _ = out["id"].(string)
		}
		s.orders[id], s.byPI[o.PI] = o, id
		reply(200, map[string]any{"order": id})
	case p == "/checkout/priced":
		s.n++
		id := fmt.Sprintf("o%d", s.n)
		var in struct{ Currency, Amount, Promo string }
		json.NewDecoder(r.Body).Decode(&in)
		minor, ok := toMinor(in.Amount, in.Currency, s.bugs["times_100"])
		if s.bugs["charges_usd"] {
			in.Currency = "usd"
		}
		if !ok {
			reply(400, map[string]any{"error": "bad price"})
			return
		}
		form := url.Values{"mode": {"payment"}, "success_url": {"http://shop.example/ok"}, "client_reference_id": {id}, "payment_intent_data[metadata][order]": {id},
			"line_items[0][price_data][currency]": {in.Currency}, "line_items[0][price_data][unit_amount]": {fmt.Sprint(minor)},
			"line_items[0][price_data][product_data][name]": {"Thing"}, "line_items[0][quantity]": {"1"}}
		if in.Promo != "" && s.bugs["local_discount"] {
			// The mistake: the code's text is enough, and the app takes the
			// percentage off itself.
			_, l, _ := s.stripeCall("GET", "/v1/promotion_codes?code="+url.QueryEscape(in.Promo), nil, "")
			if data, _ := l["data"].([]any); len(data) > 0 {
				c := fmt.Sprint(dig(data[0], "promotion", "coupon"))
				_, co, _ := s.stripeCall("GET", "/v1/coupons/"+c, nil, "")
				if pct, ok := co["percent_off"].(float64); ok {
					minor -= int64(float64(minor) * pct / 100)
				}
				form.Set("line_items[0][price_data][unit_amount]", fmt.Sprint(minor))
			}
		} else if in.Promo != "" {
			_, l, err := s.stripeCall("GET", "/v1/promotion_codes?active=true&code="+url.QueryEscape(in.Promo), nil, "")
			data, _ := l["data"].([]any)
			if err != nil || len(data) == 0 {
				reply(400, map[string]any{"error": "that code does not work"})
				return
			}
			form.Set("discounts[0][promotion_code]", fmt.Sprint(data[0].(map[string]any)["id"]))
		}
		code, out, err := s.stripeCall("POST", "/v1/checkout/sessions", form, "order-"+id)
		if err != nil || code != 200 {
			reply(502, map[string]any{"error": "payments are unavailable", "stripe": out})
			return
		}
		o := &shopOrder{ID: id, Status: "pending", Total: toInt(out["amount_total"]), Currency: strings.ToUpper(in.Currency)}
		if s.bugs["records_usd"] {
			o.Currency = "USD"
		}
		if s.bugs["pre_discount_total"] {
			o.Total = minor
		}
		s.orders[id] = o
		reply(200, map[string]any{"order": id, "url": out["url"]})
	case strings.HasPrefix(p, "/capture/"):
		o := s.orders[strings.TrimPrefix(p, "/capture/")]
		h := map[string]string{"Authorization": "Bearer " + s.ppToken(), "Content-Type": "application/json", "PayPal-Request-Id": "capture-" + o.ID}
		code, out, err := s.call("POST", s.paypalURL+"/v2/checkout/orders/"+o.PI+"/capture", strings.NewReader("{}"), h)
		if err != nil || code >= 300 {
			if s.bugs["trusts_success_url"] {
				s.fulfil(o) // the mistake: the customer came back, so it must be paid
			}
			if err == nil && code < 500 {
				reply(409, map[string]any{"error": "the payment is not approved yet", "paypal": out})
				return
			}
			reply(502, out)
			return
		}
		var st any
		if u := asList(out["purchase_units"]); len(u) > 0 {
			if c := asList(dig(u[0], "payments", "captures")); len(c) > 0 {
				st = asMap(c[0])["status"]
			}
		}
		if st == "COMPLETED" || s.bugs["pending_is_paid"] {
			s.fulfil(o)
		} else if s.bugs["ships_pending"] {
			o.Shipments++ // the mistake: the order waits, the goods don't
		}
		reply(200, map[string]any{"order": o.ID})
	case s.bugs["read_500"] && (strings.HasPrefix(p, "/orders/") || strings.HasPrefix(p, "/account/")):
		reply(500, map[string]any{"error": "the database is down"})
	case strings.HasPrefix(p, "/orders/"):
		o := s.orders[strings.TrimPrefix(p, "/orders/")]
		if o == nil {
			reply(404, map[string]any{"error": "no such order"})
			return
		}
		if o.Status == "pending" && s.bugs["late_failed"] {
			o.Status = "failed"
		}
		if o.Status == "pending" && !s.bugs["no_reconcile"] && s.gw == "paddle" {
			s.paddleReconcile(o)
		}
		if o.Status == "pending" && !s.bugs["no_reconcile"] && s.gw == "mollie" {
			s.mollieReconcile(o)
		}
		if o.Status == "pending" && !s.bugs["no_reconcile"] && !s.paypal && s.gw != "paddle" && s.gw != "mollie" {
			if _, pi, err := s.stripeCall("GET", "/v1/payment_intents/"+o.PI, nil, ""); err == nil && pi["status"] == "succeeded" {
				s.fulfil(o)
				s.receipt(o)
			}
		}
		st := o.Status
		if o.disputed {
			st = "disputed"
		}
		reply(200, map[string]any{"status": st, "total": o.Total, "currency": o.Currency, "shipments": o.Shipments, "lifetime_credits": o.Credits, "read_at": time.Now(), "updatedAt": time.Now().UnixNano()})
	case strings.HasPrefix(p, "/refund/"):
		o := s.orders[strings.TrimPrefix(p, "/refund/")]
		var in struct{ Amount string }
		json.NewDecoder(r.Body).Decode(&in)
		code, _, _ := s.stripeCall("POST", "/v1/refunds", url.Values{"payment_intent": {o.PI}, "amount": {in.Amount}}, "refund-"+o.ID+"-"+in.Amount)
		if s.bugs["records_refused_refund"] {
			o.Status = "refunded"
		}
		if s.bugs["swallows_refund_error"] {
			code = 200
		}
		reply(code, map[string]any{})
	case p == "/subscribe":
		_, c, _ := s.stripeCall("POST", "/v1/customers", url.Values{"email": {"sub@example.com"}, "payment_method": {"pm_card_visa"}}, "")
		_, l, _ := s.stripeCall("GET", "/v1/payment_methods?customer="+fmt.Sprint(c["id"]), nil, "")
		pm := l["data"].([]any)[0].(map[string]any)["id"].(string)
		code, sub, _ := s.stripeCall("POST", "/v1/subscriptions", url.Values{"customer": {fmt.Sprint(c["id"])}, "items[0][price]": {"price_plan"}, "default_payment_method": {pm}}, "")
		s.planID, _ = sub["id"].(string)
		reply(code, map[string]any{"id": "acct1"})
	case p == "/subscribe_trial":
		_, c, _ := s.stripeCall("POST", "/v1/customers", url.Values{"email": {"trial@example.com"}}, "")
		code, sub, _ := s.stripeCall("POST", "/v1/subscriptions", url.Values{"customer": {fmt.Sprint(c["id"])}, "items[0][price]": {"price_plan"}, "trial_period_days": {"7"},
			"payment_behavior": {"default_incomplete"}, "trial_settings[end_behavior][missing_payment_method]": {"pause"}}, "")
		s.planID, _ = sub["id"].(string)
		s.plan = "trialing"
		if s.bugs["second_subscription"] {
			extra, _, _ := s.stripeCall("POST", "/v1/subscriptions", url.Values{"customer": {fmt.Sprint(c["id"])}, "items[0][price]": {"price_plan"}, "payment_behavior": {"default_incomplete"}}, "")
			if extra != 200 {
				code = extra
			}
		}
		reply(code, map[string]any{"id": "acct1"})
	case p == "/account/acct1":
		plan := s.plan
		if s.bugs["always_ended"] {
			plan = "canceled"
		}
		reply(200, map[string]any{"plan": plan, "periods": s.periods})
	case p == "/notify":
		for _, to := range []string{"a@example.com", "b@example.com", "c@example.com", "d@example.com"} {
			s.mail(to, "News", "news-"+to)
		}
		reply(200, map[string]any{})
	case p == "/hook/resend" || p == "/hook/ses":
		if s.bugs["bounce_500"] {
			reply(500, map[string]any{})
			return
		}
		reply(200, map[string]any{})
	case p == "/hook/paypal":
		b, _ := io.ReadAll(r.Body)
		var ev map[string]any
		json.Unmarshal(b, &ev)
		if o := s.orders[s.byPI[fmt.Sprint(dig(ev, "resource", "supplementary_data", "related_ids", "order_id"))]]; o != nil && ev["event_type"] == "PAYMENT.CAPTURE.COMPLETED" && !s.bugs["ignores_capture_completed"] {
			s.fulfil(o)
			s.receipt(o)
		}
		reply(200, map[string]any{})
	case p == "/hook/stripe":
		b, _ := io.ReadAll(r.Body)
		if !s.signed(r.Header.Get("Stripe-Signature"), b) {
			reply(400, map[string]any{"error": "bad signature"})
			return
		}
		var ev map[string]any
		json.Unmarshal(b, &ev)
		s.stripeEvent(ev, reply)
	default:
		reply(404, map[string]any{"error": p})
	}
}

func (s *shop) ppToken() string {
	_, out, _ := s.call("POST", s.paypalURL+"/v1/oauth2/token", strings.NewReader("grant_type=client_credentials"), map[string]string{"Authorization": "Basic Y2xpZW50OnNlY3JldA==", "Content-Type": "application/x-www-form-urlencoded"})
	t, _ := out["access_token"].(string)
	return t
}

func (s *shop) signed(h string, body []byte) bool {
	if s.bugs["no_verify"] || s.bugs["verify_if_present"] && h == "" {
		return true
	}
	if s.bugs["refuses_all"] {
		return false
	}
	if s.bugs["trusts_header_shape"] {
		// The mistake: the header looks right and is recent, so it is taken
		// as proof, without the HMAC over the body.
		t, sig, ok := strings.Cut(strings.TrimPrefix(h, "t="), ",v1=")
		at, err := strconv.ParseInt(t, 10, 64)
		return ok && len(sig) == 64 && err == nil && time.Since(time.Unix(at, 0)).Abs() <= 5*time.Minute
	}
	// The header is t=…,v1=…[,v1=…]: one v1 per active secret while one is
	// being rolled. Any of them may be ours.
	var t string
	var sigs []string
	for _, part := range strings.Split(h, ",") {
		k, v, _ := strings.Cut(part, "=")
		switch k {
		case "t":
			t = v
		case "v1":
			sigs = append(sigs, v)
		}
	}
	if s.bugs["first_v1_only"] && len(sigs) > 1 {
		sigs = sigs[:1]
	}
	m := hmac.New(sha256.New, []byte(s.secret))
	m.Write([]byte(t + "."))
	m.Write(body)
	want := hex.EncodeToString(m.Sum(nil))
	ok := false
	for _, sig := range sigs {
		ok = ok || hmac.Equal([]byte(sig), []byte(want))
	}
	if t == "" || !ok {
		return false
	}
	at, err := strconv.ParseInt(t, 10, 64)
	return err == nil && (s.bugs["no_tolerance"] || time.Since(time.Unix(at, 0)).Abs() <= 5*time.Minute)
}

// toMinor turns a price as a customer reads it into Stripe's minor units.
func toMinor(amount, currency string, times100 bool) (int64, bool) {
	exp := 2
	if strings.EqualFold(currency, "jpy") {
		exp = 0
	}
	if times100 {
		exp = 2
	}
	whole, frac, _ := strings.Cut(amount, ".")
	if len(frac) > exp && !times100 {
		return 0, false
	}
	frac += strings.Repeat("0", max(0, exp-len(frac)))
	n, err := strconv.ParseInt(whole+frac[:exp], 10, 64)
	return n, err == nil
}

func (s *shop) stripeEvent(ev map[string]any, reply func(int, any)) {
	id := fmt.Sprint(ev["id"])
	typ := fmt.Sprint(ev["type"])
	obj := asMap(dig(ev, "data", "object"))
	pi := str(obj["payment_intent"])
	if obj["object"] == "payment_intent" {
		pi = str(obj["id"])
	}
	o := s.orders[s.byPI[pi]]
	if o == nil {
		o = s.orders[str(dig(obj, "metadata", "order"))]
	}
	if obj["object"] == "checkout.session" {
		o = s.orders[str(obj["client_reference_id"])]
		if o != nil && pi != "" {
			o.PI, s.byPI[pi] = pi, o.ID
		}
	}
	first := !s.seen[id]
	s.seen[id] = true
	handled := strings.HasPrefix(typ, "payment_intent.") || strings.HasPrefix(typ, "invoice.") || strings.HasPrefix(typ, "customer.") ||
		strings.HasPrefix(typ, "checkout.session.") || strings.HasPrefix(typ, "refund.") || strings.HasPrefix(typ, "charge.dispute.") ||
		typ == "charge.succeeded" || typ == "charge.pending" || typ == "charge.failed" || typ == "charge.refunded" || typ == "payment_method.attached"
	switch {
	case !handled && s.bugs["unknown_500"]:
		reply(500, map[string]any{"error": "unhandled event " + typ})
		return
	case typ == "invoice.created" && obj["billing_reason"] == "subscription_cycle" && s.bugs["grants_at_period_end"]:
		s.periods++
	case typ == "invoice.payment_failed" && s.bugs["grants_on_retry"] && toInt(obj["attempt_count"]) > 1:
		s.periods++
	case typ == "invoice.payment_action_required":
		s.plan = "action_required"
		if s.bugs["action_is_decline"] {
			s.plan = "past_due"
		}
	case typ == "customer.subscription.updated" && s.bugs["grants_on_period_change"] && dig(ev, "data", "previous_attributes", "items", "data") != nil:
		s.periods++
	case typ == "invoice.paid" || typ == "invoice.payment_succeeded":
		if obj["billing_reason"] == "subscription_create" && toInt(obj["amount_due"]) == 0 && s.plan == "trialing" {
			break
		}
		// One paid invoice is one period, however many events say so; the
		// double_provisions bug grants one per event.
		s.plan = "active"
		if inv := str(obj["id"]); s.bugs["double_provisions"] || !s.paidInv[inv] {
			s.paidInv[inv] = true
			s.periods++
		}
	case typ == "customer.subscription.updated" && obj["status"] == "unpaid" && !s.bugs["keeps_access_after_unpaid"]:
		s.plan = "unpaid"
	case typ == "customer.subscription.paused" && !s.bugs["ignores_trial_end"]:
		s.plan = "paused"
	case typ == "customer.subscription.deleted" && !s.bugs["ignore_cancel"]:
		s.plan = "canceled"
	case typ == "invoice.payment_failed" && !s.bugs["ignore_failed_renewal"]:
		s.plan = "past_due"
	case typ == "charge.dispute.created":
		if s.bugs["dispute_500"] {
			reply(500, map[string]any{"error": "unknown event"})
			return
		}
		if o != nil {
			o.disputed = true
		}
	case o == nil:
	case typ == "payment_intent.succeeded" && o.processing && s.bugs["ignores_late_success"]:
	case typ == "payment_intent.succeeded":
		newly := o.Status != "paid"
		if first || s.bugs["no_dedupe"] {
			s.fulfil(o)
		}
		if s.bugs["dedupes_event_id_only"] {
			newly = first
		}
		s.credit(o, newly)
		s.receipt(o)
	case typ == "payment_intent.payment_failed" && s.bugs["decline_fails_order"]:
		o.Status = "failed"
	case typ == "payment_intent.requires_action" && s.bugs["action_is_paid"]:
		s.fulfil(o)
	case typ == "payment_intent.processing":
		o.processing = true
		if s.bugs["processing_is_paid"] {
			s.fulfil(o)
		}
	case typ == "checkout.session.completed" && (obj["payment_status"] == "paid" || s.bugs["completed_is_paid"]):
		s.fulfil(o)
	case typ == "checkout.session.async_payment_succeeded" && !s.bugs["ignores_late_success"]:
		s.fulfil(o)
	case typ == "refund.failed" && !s.bugs["ignore_refund_failed"]:
		if o.Status == "refunded" {
			o.Status = "paid"
		}
	case typ == "payment_intent.created" && s.bugs["trusts_order"]:
		o.Status = "pending"
	case typ == "charge.refunded" && !s.bugs["no_refund_state"] && (s.bugs["partial_is_full"] || obj["refunded"] == true):
		o.Status = "refunded"
	}
	reply(200, map[string]any{})
}

const shopAppJSON = `{
  "links": [{"name": "signup", "start": {"method": "POST", "path": "/signup", "body": {"email": "{email}"}},
             "state": {"method": "GET", "path": "/test/account?email={email}", "field": "status",
                       "values": {"done": ["verified"], "pending": ["pending"], "undeliverable": ["bounced"]}}}],
  "checkout": {"method": "POST", "path": "/checkout"},
  "priced_checkout": {"method": "POST", "path": "/checkout/priced", "body": {"currency": "{currency}", "amount": "{amount}", "promo": "{promo}"}},
  "order_id": "order",
  "order": {"path": "/orders/{order}", "field": "status", "total": "total", "currency": "currency", "fulfilled": "shipments", "values": {"paid": ["paid"], "unpaid": ["pending"], "refunded": ["refunded"], "disputed": ["disputed"]}},
  "refund": {"path": "/refund/{order}", "body": {"amount": "{amount}"}},
  "subscribe": {"method": "POST", "path": "/subscribe"},
  "pause":{"method":"POST","path":"/pause/{account}"},
  "resume":{"method":"POST","path":"/resume/{account}"},
  "cancel": {"method":"POST","path":"/cancel/{account}"},
  "upgrade": {"method":"POST", "path":"/upgrade/{account}"},
  "account_id": "id",
  "account": {"path": "/account/{account}", "field": "plan", "access":"access", "plan":"price_id", "total":"total", "fulfilled": "periods", "values": {"active": ["active"], "past_due": ["past_due"], "canceled": ["canceled"], "unpaid": ["unpaid"], "paused": ["paused"], "trialing": ["trialing"], "action_required": ["action_required"]}},
  "subscribe_trial": {"method": "POST", "path": "/subscribe_trial"},
  "notify": {"method": "POST", "path": "/notify", "recipients": ["a@example.com", "b@example.com", "c@example.com", "d@example.com"]},
  "wait_seconds": 1
}`

// openShop starts the mocks and the shop, joined the way a project joins them.
func openShop(t *testing.T, paypal bool, bugs ...string) *Set {
	t.Helper()
	if paypal {
		return openShopOn(t, "paypal", bugs...)
	}
	return openShopOn(t, "stripe", bugs...)
}

// openShopOn is openShop for one gateway: stripe, paypal or paddle.
func openShopOn(t *testing.T, gw string, bugs ...string) *Set {
	t.Helper()
	if gw == "paddle" || gw == "mollie" {
		return openGatewayShop(t, gw, bugs...)
	}
	paypal := gw == "paypal"
	dir := t.TempDir()
	app := shopAppJSON
	if paypal {
		app = strings.Replace(app, `"refund":`, `"complete": {"method": "POST", "path": "/capture/{order}"}, "refund":`, 1)
	}
	write(t, dir, ".agnt/mocks/app.json", app)
	write(t, dir, ".agnt/mocks/stripe.json", `{"prices": [{"id": "price_plan", "unit_amount": 900, "currency": "usd", "product_name": "Plan", "interval": "month"}]}`)
	s := newShop(bugs...)
	web := bubble.Serve(t, s)
	s.client.Transport = bubble.Transport(t)
	services := []ServiceConfig{{Name: "stripe", Webhook: web.URL + "/hook/stripe"}, {Name: "resend", Webhook: web.URL + "/hook/resend"}}
	if s.bugs["via_ses"] {
		services[1] = ServiceConfig{Name: "ses", Webhook: web.URL + "/hook/ses"}
	}
	if paypal {
		services[0] = ServiceConfig{Name: "paypal", Webhook: web.URL + "/hook/paypal"}
	}
	// Playbooks are Pro (advanced_testing), and they drive the Pro mocks
	// (PayPal, subscriptions, bounce injection), so the harness grants it.
	set, err := Open(Options{listen: bubble.Listen(t), dial: bubble.Dial(t), ProjectDir: dir, App: web.URL, Services: services, Advanced: func() bool { return true }, Warn: func(n, m string) { t.Errorf("%s: %s", n, m) }})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(set.Close)
	s.paypal = paypal
	s.mailURL = set.Server(services[1].Name).URL()
	if paypal {
		s.paypalURL = set.Server("paypal").URL()
	} else {
		s.stripeURL = set.Server("stripe").URL()
		for _, kv := range set.Env() {
			if kv[0] == "STRIPE_WEBHOOK_SECRET" {
				s.secret = kv[1]
			}
		}
	}
	return set
}

func write(t *testing.T, dir, rel, body string) {
	t.Helper()
	p := filepath.Join(dir, rel)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

func play(t *testing.T, set *Set, id string, seed uint64) *Report {
	t.Helper()
	if _, err := set.Start(id, "", seed); err != nil {
		t.Fatal(err)
	}
	rep := set.LastReport(2 * time.Minute)
	if rep.Result == "running" {
		t.Fatalf("%s did not finish", id)
	}
	return rep
}

func dump(r *Report) string { b, _ := json.MarshalIndent(r, "", " "); return string(b) }

func TestPlaybooksPassAGoodShop(t *testing.T) {
	for _, p := range Playbooks() {
		if linkPlaybook(p) {
			continue // the shop has no emailed links: linkapp_test.go
		}
		pb := playbook{PlaybookInfo: p}
		if gws := pb.gateways(); gws == nil || slices.Contains(gws, "stripe") {
			t.Run(p.ID, func(t *testing.T) {
				t.Parallel()
				bubble.Test(t, func(t *testing.T) {
					if rep := play(t, openShop(t, false), p.ID, 42); rep.Result != "passed" {
						t.Errorf("%s", dump(rep))
					}
				})
			})
		}
		for _, gw := range []string{"paddle", "mollie"} {
			if slices.Contains(pb.gateways(), gw) {
				t.Run(p.ID+"/"+gw, func(t *testing.T) {
					t.Parallel()
					bubble.Test(t, func(t *testing.T) {
						if rep := play(t, openShopOn(t, gw), p.ID, 42); rep.Result != "passed" {
							t.Errorf("%s", dump(rep))
						}
					})
				})
			}
		}
		if strings.Contains(p.Services, "paypal") {
			t.Run(p.ID+"/paypal", func(t *testing.T) {
				t.Parallel()
				bubble.Test(t, func(t *testing.T) {
					rep := play(t, openShop(t, true), p.ID, 42)
					if rep.Result != "passed" {
						t.Errorf("%s", dump(rep))
					}
				})
			})
		}
	}
}

// Every playbook has to catch the mistake it exists for, in the check that
// names it.
func TestPlaybooksCatchTheirBug(t *testing.T) {
	cases := []struct{ playbook, bug, check string }{
		{"webhook-late", "late_failed", "The order is not marked failed while the webhook is missing"},
		{"webhook-duplicate", "no_dedupe", "The second delivery fulfils nothing more"},
		{"webhook-duplicate", "no_dedupe", "The second delivery changes nothing in the order"},
		{"webhook-duplicate", "no_dedupe", "No message is sent twice"},
		{"webhook-duplicate", "dedupes_event_id_only", "A second event for the same payment changes nothing"},
		{"webhook-out-of-order", "trusts_order,no_reconcile", "The order ends up paid"},
		{"webhook-never", "no_reconcile", "The app finds out about the payment without the webhook"},
		{"charge-timeout-retry", "new_key", "The retry carries the same idempotency key"},
		{"3ds-abandoned", "action_is_paid", "The order is not paid when 3-D Secure is abandoned"},
		{"refund-then-dispute", "partial_is_full", "A partial refund does not mark the order fully refunded"},
		{"refund-then-dispute", "dispute_500", "The app accepts the dispute webhook"},
		{"renewal-recovered", "ignore_failed_renewal", "The app shows the failed renewal"},
		{"email-batch-trouble", "skip_429", "Everyone in the batch is sent to"},
		{"email-batch-trouble", "bounce_500", "The app accepts the bounce webhook"},
		{"payment-ok-email-down", "email_blocks,no_reconcile", "The order is paid although email is down"},
		{"outage-slow-recovery", "fake_ok", "The app does not claim the checkout worked"},
		{"processing-then-failed", "processing_is_paid", "The order is not paid while the debit is processing"},
		{"processing-then-failed", "processing_is_paid", "The order is not paid after the debit fails"},
		{"processing-then-failed", "ignores_late_success,no_reconcile", "The order is paid once the debit settles"},
		{"webhook-forged", "refuses_all", "The app accepts the real, signed webhook"},
		{"webhook-forged", "no_verify", "The app refuses a webhook with a bad signature"},
		{"webhook-forged", "no_verify", "A forged webhook does not mark the order paid"},
		{"webhook-forged", "no_tolerance", "The app refuses a stale webhook"},
		{"webhook-forged", "trusts_header_shape", "The app refuses a webhook whose body was changed"},
		{"webhook-forged", "first_v1_only", "The app accepts the real, signed webhook"},
		{"processing-then-failed", "late_failed", "The order is waiting, not failed, while the debit is processing"},
		{"refund-fails-later", "no_refund_state", "The order shows the refund"},
		{"unknown-event", "unknown_500", "The app accepts an event type it does not handle"},
		{"refund-fails-later", "ignore_refund_failed", "The order is not left refunded when the refund fails"},
		{"renewal-lost", "ignore_cancel", "The app shows the subscription as canceled"},
		{"renewal-retry-recovers", "grants_at_period_end", "Nothing is granted before the renewal is paid"},
		{"dunning-unpaid", "grants_on_retry", "Nothing is granted during failed retries"},
		{"renewal-needs-auth", "action_is_decline", "The app shows that authentication is required"},
		{"renewal-needs-auth", "grants_at_period_end", "Nothing is granted while authentication is required"},
		{"renewal-retry-recovers", "ignore_failed_renewal", "The app shows the failed renewal"},
		{"renewal-retry-recovers", "grants_on_period_change", "Nothing is granted for a failed renewal"},
		{"trial-ends-no-card", "always_ended", "The app shows the trial before it ends"},
		{"renewal-retry-recovers", "double_provisions", "The recovered period is granted once"},
		{"dunning-unpaid", "grants_on_period_change", "Nothing is granted for the failed renewal"},
		{"dunning-unpaid", "keeps_access_after_unpaid", "The app shows the subscription as unpaid"},
		{"trial-ends-no-card", "ignores_trial_end", "The app no longer treats the trial as running"},
		{"zero-decimal", "times_100", "The customer is charged 500 JPY, not 50000"},
		{"discount-total", "pre_discount_total", "The order's total is Stripe's total"},
		{"card-declined", "decline_fails_order", "The order stays payable after a decline"},
		{"refund-too-much", "records_refused_refund", "A refused refund does not mark the order refunded"},
		{"discount-total", "pre_discount_total", "A fixed discount's total is Stripe's"},
		{"zero-decimal", "records_usd", "The order records 500 JPY in the right currency"},
		{"webhook-forged", "verify_if_present", "The app refuses a webhook with no signature"},
		{"refund-too-much", "swallows_refund_error", "The app reports the refused refund as failed"},
		{"discount-total", "local_discount", "Stripe applied the discount"},
		{"webhook-forged", "no_verify", "A forged webhook fulfils nothing"},
		{"zero-decimal", "charges_usd", "The customer is charged 500 JPY, not 50000 in JPY"},
		{"processing-then-failed", "completed_is_paid", "The order is not paid while the debit is processing"},
		{"refund-too-much", "partial_is_full", "A partial refund does not mark the order refunded"},
		{"processing-then-failed", "processing_is_paid", "Nothing is fulfilled for a failed debit"},
		{"webhook-duplicate", "no_dedupe", "The order is fulfilled once"},
		{"discount-total", "local_discount", "An inactive code gives no discount"},
	}
	covered := map[string]bool{}
	for _, c := range append(append(cases, paddleBugCases...), mollieBugCases...) {
		id, gw, _ := strings.Cut(c.playbook, "@")
		if gw == "" {
			gw = "stripe"
		}
		covered[id] = true
		t.Run(c.playbook+"/"+c.bug, func(t *testing.T) {
			t.Parallel()
			bubble.Test(t, func(t *testing.T) {
				rep := play(t, openShopOn(t, gw, strings.Split(c.bug, ",")...), id, 7)
				if gw == "paddle" && slices.Contains([]string{"renewal-retry-recovers", "dunning-canceled", "cancel-at-period-end", "subscription-webhooks-replayed", "pause-resume", "upgrade-prorated", "tax-total", "charge-timeout-retry", "refund-too-much", "refund-fails-later"}, id) {
					if rep.Result != "failed" {
						t.Fatalf("expected a failed run: %s", dump(rep))
					}
					// One mistake can invalidate multiple observations of the
					// same transition. Each expected failure has its own case.
					for _, k := range rep.Checks {
						if k.Result == "failed" && !slices.Contains(paddleBugCases, struct{ playbook, bug, check string }{c.playbook, c.bug, k.Name}) {
							t.Errorf("unexpected failure %q: %s", k.Name, dump(rep))
						}
					}
				}
				for _, k := range rep.Checks {
					if k.Name == c.check && k.Result == "failed" && k.Why != "" {
						return
					}
				}
				t.Errorf("%q did not fail:\n%s", c.check, dump(rep))
			})
		})
	}
	for _, p := range Playbooks() {
		if !covered[p.ID] && !linkPlaybook(p) {
			t.Errorf("no buggy shop proves that %s catches anything", p.ID)
		}
	}
}

// A seed repeats what happens. The ids are new every run: an app that
// remembers the events it handled has to see new ones.
func TestSameSeedSameRun(t *testing.T) {
	t.Parallel()
	trace := func(seed uint64) (string, []string) {
		set := openShop(t, false)
		rep := play(t, set, "email-batch-trouble", seed)
		var b strings.Builder
		var ids []string
		for _, c := range set.Calls("", false, maxCalls) {
			full, _ := set.CallByID(c.ID)
			fmt.Fprintln(&b, c.Service, c.Method, c.Operation, c.Status, c.Fault)
			ids = append(ids, str(dig(decoded(full.Response), "id")))
		}
		for _, s := range rep.Steps {
			fmt.Fprintln(&b, s)
		}
		return b.String(), ids
	}
	a, ida := trace(99)
	b, idb := trace(99)
	c, _ := trace(100)
	if a != b {
		t.Errorf("seed 99 gave two different runs:\n%s\n%s", a, b)
	}
	if a == c {
		t.Error("seed 100 gave the same run as seed 99")
	}
	if strings.Join(ida, ",") == strings.Join(idb, ",") {
		t.Errorf("two runs with one seed made the same ids: %v", ida)
	}
}

func decoded(s string) any { var v any; json.Unmarshal([]byte(s), &v); return v }

func TestPlaybookRefusals(t *testing.T) {
	set := openShop(t, false)
	if _, err := set.Start("nope", "", 1); err == nil || !strings.Contains(err.Error(), "webhook-late") {
		t.Errorf("unknown playbook: %v", err)
	}
	if _, err := set.Start("webhook-late", "twilio", 1); err == nil {
		t.Error("a service the project does not have was accepted")
	}
	os.Remove(filepath.Join(set.opts.ProjectDir, AppFile))
	if _, err := set.Start("webhook-late", "", 1); err == nil || !strings.Contains(err.Error(), "app.json") {
		t.Errorf("no app.json: %v", err)
	}
	for body, want := range map[string]string{
		`{"checkout": {"path": "http://example.com/"}}`:  "path",
		`{"checkout": {"path": "//example.com/"}}`:       "path",
		`{"chekout": {"path": "/"}}`:                     "chekout",
		`{"wait_seconds": 600}`:                          "wait_seconds",
		`{"order": {"path": "/o/{order}", "field": ""}}`: "field",
	} {
		write(t, set.opts.ProjectDir, AppFile, body)
		if _, err := set.Start("webhook-late", "", 1); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v", body, err)
		}
	}
}

func TestSchedulePlaybookFirstTrial(t *testing.T) {
	if rep := play(t, openShop(t, false, "second_subscription"), "trial-ends-no-card", 42); rep.Result != "passed" {
		t.Fatal(dump(rep))
	}
}

func TestSchedulePlaybookCap(t *testing.T) {
	old := maxDue
	maxDue = 1
	defer func() { maxDue = old }()
	rep := play(t, openShop(t, false), "trial-ends-no-card", 42)
	if rep.Result != "could_not_run" || !strings.Contains(rep.Reason, "did not run") {
		t.Fatal(dump(rep))
	}
}

func TestScheduleRecoveryRequiresOneChargeOnFailedInvoice(t *testing.T) {
	inv := object{"object": "invoice", "_pi": "pi_failed", "status": "paid", "attempt_count": 2}
	sub := object{"status": "active"}
	s := &stripe{objs: map[string]object{"in_failed": inv, "ch_other": {"object": "charge", "payment_intent": "pi_other", "status": "succeeded"}}}
	check := func(want bool) {
		t.Helper()
		if err := s.checkRecovery(sub, "in_failed"); (err == nil) != want {
			t.Fatalf("want recovery %t, got %v", want, err)
		}
	}
	check(false)
	s.objs["ch_one"] = object{"object": "charge", "payment_intent": "pi_failed", "status": "succeeded"}
	check(true)
	inv["status"] = "open"
	check(false)
	inv["status"], inv["attempt_count"] = "paid", 1
	check(false)
	inv["attempt_count"] = 2
	s.objs["ch_two"] = clone(s.objs["ch_one"]).(object)
	check(false)
}

func TestScheduleUnpaidRequiresFourAttempts(t *testing.T) {
	inv := object{"object": "invoice", "billing_reason": "subscription_cycle", "attempt_count": 3}
	s := &stripe{objs: map[string]object{"in_renewal": inv}}
	sub := object{"status": "unpaid"}
	if err := s.checkUnpaid(sub, "in_renewal"); err == nil || !strings.Contains(err.Error(), "agnt mock:") {
		t.Fatalf("expected mock error, got %v", err)
	}
	inv["attempt_count"] = 4
	if err := s.checkUnpaid(sub, "in_renewal"); err != nil {
		t.Fatal(err)
	}
}

func TestScheduleAuthWithoutReading(t *testing.T) {
	set := openShop(t, false)
	write(t, set.opts.ProjectDir, AppFile, strings.Replace(shopAppJSON, `, "action_required": ["action_required"]`, "", 1))
	rep := play(t, set, "renewal-needs-auth", 42)
	results := map[string]string{}
	for _, c := range rep.Checks {
		results[c.Name] = c.Result
	}
	if results["The app shows that authentication is required"] != "not_checked" || results["Nothing is granted while authentication is required"] != "passed" {
		t.Fatal(dump(rep))
	}
}
