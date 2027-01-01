package mocks

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/testutil/bubble"
)

// The shop's Paddle side: catalog purchases and subscriptions through Paddle Billing,
// fulfilled from transaction.completed, as developer.paddle.com recommends.

// paddleBugCases are the Paddle (and PayPal return-page) mistakes each
// playbook must catch, in the check that names it. "id@gw" picks the shop.
var paddleBugCases = []struct{ playbook, bug, check string }{
	{"upgrade-prorated@paddle", "period_on_upgrade", "The upgrade grants no extra paid period"},
	{"upgrade-prorated@paddle", "stale_plan", "The app shows the upgraded plan"},
	{"renewal-retry-recovers@paddle", "stuck_active", "The app shows the failed renewal"},
	{"renewal-retry-recovers@paddle", "stuck_active", "The app shows the second failed renewal"},
	{"renewal-retry-recovers@paddle", "stuck_active", "The subscription is active after automatic retry"},
	{"renewal-retry-recovers@paddle", "stuck_active", "The subscription is active after the payment is recovered"},
	{"dunning-canceled@paddle", "provisional_then_revoked", "A failed retry grants no provisional period"},
	{"refund-fails-later@paddle", "refunds_one_cent", "The app asks Paddle for the full refund"},
	{"subscription-webhooks-replayed@paddle", "no_dedupe_renewal", "A redelivered renewal grants no extra period"},
	{"subscription-webhooks-replayed@paddle", "stale_overwrites", "An older subscription event doesn't undo the cancellation"},
	{"pause-resume@paddle", "ignores_pause", "The app shows the subscription paused"},
	{"pause-resume@paddle", "ignores_resume", "The app shows the subscription active again"},
	{"pause-resume@paddle", "access_while_paused", "The app removes access while paused"},
	{"pause-resume@paddle", "no_pause_request", "No renewal is billed while paused"},
	{"pause-resume@paddle", "period_on_pause", "Paid periods stay unchanged while paused"},
	{"pause-resume@paddle", "ignores_resume", "The app restores access after resume"},
	{"pause-resume@paddle", "double_resume", "The resume charge grants exactly one period"},
	{"dunning-canceled@paddle", "revokes_on_past_due", "The app keeps access while past due"},
	{"dunning-canceled@paddle", "access_after_cancel", "The app removes access when the subscription is canceled"},
	{"cancel-at-period-end@paddle", "immediate_cancel", "Paddle schedules cancellation at period end"},
	{"cancel-at-period-end@paddle", "revokes_on_scheduled_cancel", "The app keeps access until the cancellation takes effect"},
	{"cancel-at-period-end@paddle", "ignores_cancel", "The app shows the subscription canceled"},
	{"cancel-at-period-end@paddle", "access_after_cancel", "The app removes access"},
	{"renewal-retry-recovers@paddle", "ignores_retry_success", "The subscription is active after automatic retry"},
	{"renewal-retry-recovers@paddle", "misses_retry_grant", "The automatic retry grants one period"},
	{"renewal-retry-recovers@paddle", "double_on_next_renewal", "The next renewal grants one more period"},
	{"upgrade-prorated@paddle", "upgrade_noop", "Paddle has a higher-priced plan"},
	{"upgrade-prorated@paddle", "upgrade_500", "The upgrade request succeeds"},
	{"upgrade-prorated@paddle", "upgrade_redirect", "The upgrade request succeeds"},
	{"upgrade-prorated@paddle", "upgrade_zero", "The prorated charge is positive"},
	{"refund-fails-later@paddle", "refund_500", "The app accepts the refund request"},
	{"refund-fails-later@paddle", "refund_redirect", "The app accepts the refund request"},
	{"refund-fails-later@paddle", "refunded_while_pending", "The order is not shown refunded while Paddle reviews the refund"},
	{"renewal-retry-recovers@paddle", "never_activates", "The subscription starts active"},
	{"renewal-retry-recovers@paddle", "ignore_past_due", "The app shows the failed renewal"},
	{"renewal-retry-recovers@paddle", "ignore_past_due", "The subscription is active after the payment is recovered"},
	{"dunning-canceled@paddle", "grants_on_retry", "A failed retry grants no provisional period"},
	{"renewal-retry-recovers@paddle", "grants_on_renewal_created", "Nothing is granted for a failed renewal"},
	{"renewal-retry-recovers@paddle", "ignores_recovery", "The subscription is active after the payment is recovered"},
	{"renewal-retry-recovers@paddle", "double_provisions", "The recovered period is granted once"},
	{"dunning-canceled@paddle", "grants_on_retry", "Nothing is granted during failed retries"},
	{"dunning-canceled@paddle", "cancels_on_first_failure", "The subscription stays past due during dunning"},
	{"dunning-canceled@paddle", "ignores_dunning_cancel", "The app shows the cancellation after dunning"},
	{"upgrade-prorated@paddle", "own_math", "The app records Paddle's prorated amount"},
	{"upgrade-prorated@paddle", "upgrade_twice", "The upgrade is charged once"},
	{"tax-total@paddle", "rejects_prices", "The app accepts every webhook"},
	{"tax-total@paddle", "records_price", "The order total is Paddle's grand total (tax added)"},
	{"tax-total@paddle", "adds_tax_itself", "The order total is Paddle's grand total (tax included)"},
	{"charge-timeout-retry@paddle", "blocks_retry", "The customer can try again"},
	{"charge-timeout-retry@paddle", "loses_payment,no_reconcile", "The order ends up paid"},
	{"charge-timeout-retry@paddle", "two_checkouts", "Only one transaction for the order is paid"},
	{"charge-timeout-retry@paddle", "slow_hook", "The app answers Paddle's webhooks within five seconds"},
	{"refund-fails-later@paddle", "refunds_rejection", "The order is not left refunded when the refund fails"},
	{"refund-too-much@paddle", "partial_is_full", "A partial refund does not mark the order refunded"},
	{"refund-too-much@paddle", "swallows_refund_error", "The app reports the refused refund as failed"},
	{"refund-too-much@paddle", "records_refused_refund", "A refused refund does not mark the order refunded"},
	{"refund-too-much@paddle", "refund_wrong_amount", "Paddle refunded only what was asked and allowed"},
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
	{"webhook-forged@paddle", "reserializes", "The app verifies the raw body, not re-serialised JSON"},
	{"webhook-duplicate@paddle", "fulfils_on_paid", "The first delivery fulfils the order once"},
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
	s := newShop(bugs...)
	if s.bugs["async_totals"] {
		app = strings.Replace(app, `"wait_seconds": 1`, `"wait_seconds": 3`, 1)
	}
	write(t, dir, ".agnt/mocks/app.json", app)
	s.gw = gw
	web := bubble.Serve(t, s)
	s.client.Transport = bubble.Transport(t)
	services := []ServiceConfig{{Name: gw, Webhook: web.URL + "/hook/" + gw}, {Name: "resend", Webhook: web.URL + "/hook/resend"}}
	set, err := Open(Options{listen: bubble.Listen(t), dial: bubble.Dial(t), ProjectDir: dir, App: web.URL, Services: services, Advanced: func() bool { return true }, Warn: func(n, m string) { t.Errorf("%s: %s", n, m) }})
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
	case p == "/subscribe":
		if s.pdBasic == "" {
			amount := "900"
			if s.bugs["upgrade_zero"] {
				amount = "899"
			}
			s.pdBasic = s.paddlePrice("Plan", amount, true)
		}
		if s.pdPro == "" {
			amount := "1900"
			if s.bugs["upgrade_zero"] {
				amount = "900"
			}
			s.pdPro = s.paddlePrice("Pro plan", amount, true)
		}
		code, c, _ := s.pdCall("POST", "/customers", object{"email": "sub@example.com"})
		if code != 201 || s.pdBasic == "" || s.pdPro == "" {
			reply(502, c)
			return true
		}
		body := object{"customer_id": dig(c, "data", "id"), "items": pdShopItems(s.pdBasic), "custom_data": object{"account": "acct1"}}
		if s.bugs["no_recurring"] {
			reply(200, object{"id": "acct1"})
			return true
		}
		if s.bugs["two_recurring"] {
			s.pdCall("POST", "/transactions", body)
		}
		code, _, _ = s.pdCall("POST", "/transactions", body)
		if code != 201 {
			reply(502, object{})
			return true
		}
		reply(200, object{"id": "acct1"})
		return true
	case p == "/pause/acct1" || p == "/resume/acct1":
		action := strings.TrimSuffix(p, "/acct1")
		if action == "/pause" && s.bugs["no_pause_request"] {
			s.plan, s.pdAccess = "paused", false
			reply(200, object{})
			return true
		}
		body := object{"effective_from": "immediately"}
		if action == "/resume" {
			body["on_resume"] = "start_new_billing_period"
		}
		code, out, _ := s.pdCall("POST", "/subscriptions/"+s.planID+action, body)
		reply(code, out)
		return true
	case p == "/cancel/acct1":
		body := object{}
		if s.bugs["immediate_cancel"] {
			body["effective_from"] = "immediately"
		}
		code, out, _ := s.pdCall("POST", "/subscriptions/"+s.planID+"/cancel", body)
		reply(code, out)
		return true
	case p == "/upgrade/acct1":
		if s.bugs["upgrade_redirect"] {
			reply(302, object{})
			return true
		}
		if s.bugs["upgrade_500"] {
			reply(500, object{})
			return true
		}
		if s.bugs["upgrade_noop"] {
			s.pdPro = s.pdBasic
		}
		mode := "prorated_immediately"
		if s.bugs["deferred"] {
			mode = "prorated_next_billing_period"
		}
		patch := object{"items": pdShopItems(s.pdPro), "proration_billing_mode": mode}
		code, out, _ := s.pdCall("PATCH", "/subscriptions/"+s.planID, patch)
		if s.bugs["upgrade_twice"] {
			patch["items"] = pdShopItems(s.paddlePrice("Premium", "2900", true))
			code, out, _ = s.pdCall("PATCH", "/subscriptions/"+s.planID, patch)
		}
		if s.bugs["own_math"] {
			s.pdTotal = 1900 - 900
		}
		reply(code, out)
		return true
	case p == "/account/acct1":
		plan := s.pdPlan
		if s.bugs["named_plan"] && plan == s.pdPro {
			plan = "pro"
		}
		reply(200, object{"price_id": plan, "access": s.pdAccess, "plan": s.plan, "periods": s.periods, "total": s.pdTotal})
		return true
	case strings.HasPrefix(p, "/refund/"):
		if s.bugs["refund_redirect"] {
			reply(302, object{})
			return true
		}
		if s.bugs["refund_500"] {
			reply(500, object{})
			return true
		}
		o := s.orders[strings.TrimPrefix(p, "/refund/")]
		var in struct{ Amount string }
		json.NewDecoder(r.Body).Decode(&in)
		_, t, _ := s.pdCall("GET", "/transactions/"+o.PI, nil)
		lines := asList(dig(t, "data", "details", "line_items"))
		if len(lines) != 1 {
			reply(502, object{})
			return true
		}
		if s.bugs["refund_wrong_amount"] && in.Amount == "1500" {
			in.Amount = "1400"
		}
		if s.bugs["refunds_one_cent"] {
			in.Amount = "1"
		}
		item := object{"item_id": dig(lines[0], "id"), "type": "partial", "amount": in.Amount}
		code, out, _ := s.pdCall("POST", "/adjustments", object{"action": "refund", "transaction_id": o.PI, "reason": "requested", "type": "partial", "items": []any{item}})
		if code >= 400 {
			if pdAmount(dig(t, "data", "details", "adjusted_totals", "grand_total")) > 0 {
				o.Status = "paid"
			}
			if s.bugs["records_refused_refund"] {
				o.Status = "refunded"
			}
			if s.bugs["swallows_refund_error"] {
				code = 200
			}
		}
		reply(code, out)
		return true
	case p == "/checkout":
		if s.pdBlocked {
			reply(409, object{})
			return true
		}
		s.n++
		id := fmt.Sprintf("o%d", s.n)
		if s.pdPrice == "" {
			s.pdPrice = s.paddlePrice("Thing", "2000", false)
		}
		body := object{"items": pdShopItems(s.pdPrice), "custom_data": object{"order": id}}
		code, out, err := s.pdCall("POST", "/transactions", body)
		if err != nil {
			if s.bugs["blocks_retry"] {
				s.pdBlocked = true
				reply(502, object{})
				return true
			}
			// Look up the original transaction before presenting another checkout.
			_, list, _ := s.pdCall("GET", "/transactions", nil)
			for _, t := range asList(list["data"]) {
				if dig(t, "custom_data", "order") == id {
					code, out, err = 201, object{"data": t}, nil
					if s.bugs["two_checkouts"] {
						body["custom_data"] = object{"reference": id}
						// Both checkout links reach the customer, who pays both.
						code, out, err = s.pdCall("POST", "/transactions", body)
						for _, txn := range []any{t, out["data"]} {
							s.call("POST", str(dig(txn, "checkout", "url")), strings.NewReader("email=buyer@example.com&card="+cardGood), map[string]string{"Content-Type": "application/x-www-form-urlencoded"})
						}
					}
					break
				}
			}
		}
		o := &shopOrder{ID: id, Status: "pending", Currency: "USD"}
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
		s.paddleRecord(o, asMap(t["data"]))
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
	if s.bugs["reserializes"] {
		// The mistake: the body is parsed and hashed as re-serialised JSON.
		var v any
		json.Unmarshal(body, &v)
		body, _ = json.Marshal(v)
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
	if s.bugs["slow_hook"] {
		delete(s.bugs, "slow_hook")
		time.Sleep(6 * time.Second)
	}
	if dig(data, "custom_data", "account") == "acct1" {
		if first {
			at := str(ev["occurred_at"])
			if !strings.HasPrefix(typ, "subscription.") {
				s.paddleAccountEvent(typ, data)
			} else if at > s.pdOccurred || s.bugs["stale_overwrites"] {
				s.pdOccurred = at
				s.paddleAccountEvent(typ, data)
			}
		} else if s.bugs["no_dedupe_renewal"] && typ == "transaction.completed" && data["origin"] == "subscription_recurring" {
			s.periods++
		}
	}
	if first && strings.HasPrefix(typ, "adjustment.") {
		order := s.orders[s.byPI[str(data["transaction_id"])]]
		if order != nil {
			if data["status"] == "rejected" && s.bugs["refunded_while_pending"] {
				order.Status = "paid"
			}
			premature := typ == "adjustment.created" && s.bugs["refunded_while_pending"] || data["status"] == "rejected" && s.bugs["refunds_rejection"]
			full := pdAmount(dig(data, "totals", "total")) == order.Total || s.bugs["partial_is_full"]
			if premature || data["status"] == "approved" && full {
				order.Status = "refunded"
			}
		}
	}
	handled := strings.HasPrefix(typ, "transaction.")
	switch {
	case !handled && s.bugs["unknown_500"], typ == "price.created" && s.bugs["rejects_prices"]:
		reply(500, map[string]any{"error": "unhandled event " + typ})
		return
	case o == nil || s.bugs["loses_payment"]:
	case typ == "transaction.paid" && s.bugs["fulfils_on_paid"]:
		o.Shipments++ // the mistake: paid and completed each ship it
	case typ == "transaction.completed" && data["status"] == "completed":
		s.paddleRecord(o, data)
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

// Paddle refuses a second customer with the same email
// (developer.paddle.com/errors/customers/customer_already_exists), and one
// partial refund request can't take an item past what was paid.
func TestPaddleCustomerConflictAndRefundTotal(t *testing.T) {
	r := newRig(t, "paddle")
	if out := r.paddle("POST", "/customers", `{"email":"a@example.com"}`); out.Code != 201 {
		t.Fatalf("first: %d %s", out.Code, out.Raw)
	}
	out := r.paddle("POST", "/customers", `{"email":"A@example.com"}`)
	if out.Code != 409 || dig(out.JSON, "error", "code") != "customer_already_exists" {
		t.Errorf("second: %d %s", out.Code, out.Raw)
	}
	prod := r.paddle("POST", "/products", `{"name":"Thing","tax_category":"standard"}`)
	price := r.paddle("POST", "/prices", `{"product_id":"`+str(dig(prod.JSON, "data", "id"))+`","description":"x","unit_price":{"amount":"2000","currency_code":"USD"}}`)
	cust := r.paddle("POST", "/customers", `{"email":"b@example.com"}`)
	txn := r.paddle("POST", "/transactions", `{"customer_id":"`+str(dig(cust.JSON, "data", "id"))+`","items":[{"price_id":"`+str(dig(price.JSON, "data", "id"))+`","quantity":1}]}`)
	id := str(dig(txn.JSON, "data", "id"))
	if pay := r.do("paddle", "POST", "/checkout/"+id, "card=4242424242424242"); pay.Code != 200 {
		t.Fatalf("pay: %d %s", pay.Code, pay.Raw)
	}
	got := r.paddle("GET", "/transactions/"+id, "")
	if b := dig(got.JSON, "data", "details", "totals", "balance"); b != "0" {
		t.Errorf("balance after payment: %v", b)
	}
	item := str(dig(asList(dig(got.JSON, "data", "details", "line_items"))[0], "id"))
	twice := `{"action":"refund","type":"partial","reason":"x","transaction_id":"` + id + `","items":[{"item_id":"` + item + `","type":"partial","amount":"1500"},{"item_id":"` + item + `","type":"partial","amount":"1500"}]}`
	if out := r.paddle("POST", "/adjustments", twice); out.Code != 400 || dig(out.JSON, "error", "code") != "adjustment_amount_above_remaining_allowed" {
		t.Errorf("3000 of 2000 in one request: %d %s", out.Code, out.Raw)
	}
}

func TestPaddleTransactionLimits(t *testing.T) {
	r := newRig(t, "paddle")
	prod := r.paddle("POST", "/products", `{"name":"Thing","tax_category":"standard"}`)
	price := func(amount string) string {
		out := r.paddle("POST", "/prices", `{"product_id":"`+str(dig(prod.JSON, "data", "id"))+`","description":"x","unit_price":{"amount":"`+amount+`","currency_code":"USD"},"quantity":{"minimum":2,"maximum":3}}`)
		if out.Code != 201 {
			t.Fatalf("price: %d %s", out.Code, out.Raw)
		}
		return str(dig(out.JSON, "data", "id"))
	}
	regular := price("2000")
	for _, tc := range []struct {
		id        string
		qty, want int
	}{
		{price("5000000000000000000"), 2, 400},
		{regular, 1, 400},
		{regular, 4, 400},
		{regular, 2, 201},
	} {
		out := r.paddle("POST", "/transactions", fmt.Sprintf(`{"items":[{"price_id":"%s","quantity":%d}]}`, tc.id, tc.qty))
		if out.Code != tc.want {
			t.Errorf("price %s quantity %d: got %d, want %d: %s", tc.id, tc.qty, out.Code, tc.want, out.Raw)
		}
	}
}

func pdShopItems(price string) []any { return []any{object{"price_id": price, "quantity": 1}} }

func (s *shop) paddlePrice(name, amount string, monthly bool) string {
	code, prod, _ := s.pdCall("POST", "/products", object{"name": name, "tax_category": "standard"})
	if code != 201 {
		return ""
	}
	price := object{"product_id": dig(prod, "data", "id"), "description": name, "unit_price": object{"amount": amount, "currency_code": "USD"}}
	if monthly {
		price["billing_cycle"] = object{"interval": "month", "frequency": 1}
	}
	_, pr, _ := s.pdCall("POST", "/prices", price)
	return str(dig(pr, "data", "id"))
}

func (s *shop) paddleRecord(o *shopOrder, t object) {
	s.pdRecordTotal(&o.Total, t)
	if s.bugs["records_price"] {
		o.Total = 2000
	}
	if s.bugs["adds_tax_itself"] {
		o.Total = 2000 * 12 / 10
	}
}

func (s *shop) paddleAccountEvent(typ string, data object) {
	id := str(data["id"])
	if strings.HasPrefix(typ, "subscription.") {
		s.planID = id
		scheduled := dig(data, "scheduled_change", "action") == "cancel"
		status := str(data["status"])
		if s.pdPlan == "" || !s.bugs["stale_plan"] {
			s.pdPlan = str(dig(asList(data["items"])[0], "price", "id"))
		}
		if status == "active" && s.plan == "paused" && s.bugs["ignores_resume"] {
			return
		}
		if status == "paused" && s.plan != "paused" && s.bugs["period_on_pause"] {
			s.periods++
		}
		if status == "canceled" && s.bugs["provisional_then_revoked"] {
			s.periods = 1
		}
		s.pdAccess = status == "active" && !(scheduled && s.bugs["revokes_on_scheduled_cancel"]) ||
			status == "past_due" && !s.bugs["revokes_on_past_due"] ||
			status == "canceled" && s.bugs["access_after_cancel"] || status == "paused" && s.bugs["access_while_paused"]
		// A broken status handler can miss the change on both the
		// dedicated event and subscription.updated.
		switch status {
		case "paused":
			if s.bugs["ignores_pause"] {
				return
			}
		case "active":
			if s.bugs["ignores_retry_success"] && s.pdRenewals == 2 && s.plan == "past_due" {
				return
			}
			if s.bugs["never_activates"] || s.plan == "past_due" && s.pdRenewals == 1 && s.bugs["ignores_recovery"] {
				return
			}
		case "past_due":
			if s.bugs["stuck_active"] || s.bugs["ignore_past_due"] && s.pdRenewals == 1 || s.bugs["cancels_on_first_failure"] {
				return
			}
		case "canceled":
			if s.bugs["ignores_cancel"] || s.bugs["ignores_dunning_cancel"] {
				return
			}
		}
		s.plan = status
		return
	}
	if data["subscription_id"] == nil {
		return
	}
	switch typ {
	case "transaction.created":
		if data["origin"] == "subscription_recurring" {
			s.pdRenewals++
		}
		if s.bugs["grants_on_renewal_created"] && data["origin"] == "subscription_recurring" {
			s.periods++
			s.paidInv[id] = true
		}
	case "transaction.payment_failed":
		if s.bugs["cancels_on_first_failure"] {
			s.plan = "canceled"
		}
		if (s.bugs["grants_on_retry"] || s.bugs["provisional_then_revoked"]) && len(asList(data["payments"])) > 1 {
			s.periods++
		}
	case "transaction.paid":
		if s.bugs["double_provisions"] && s.pdRenewals == 1 {
			s.periods++
		}
	case "transaction.completed":
		if data["origin"] == "subscription_recurring" {
			if s.pdRenewals == 2 && s.bugs["misses_retry_grant"] {
				return
			}
			if s.pdRenewals == 3 && s.bugs["double_on_next_renewal"] {
				s.periods++
			}
		}
		if s.bugs["double_resume"] && data["origin"] == "subscription_recurring" {
			s.periods++
		}
		if !s.paidInv[id] && (data["origin"] == "api" || data["origin"] == "subscription_recurring" || s.bugs["period_on_upgrade"]) {
			s.periods++
			s.paidInv[id] = true
		}
		if data["origin"] == "subscription_update" && !s.bugs["own_math"] {
			s.pdRecordTotal(&s.pdTotal, data)
		}
		if data["origin"] == "subscription_recurring" && s.bugs["deferred"] {
			s.pdTotal = pdAmount(dig(data, "details", "totals", "grand_total")) - 1900
		}
		if s.planID == "" {
			s.planID = str(data["subscription_id"])
			_, sub, _ := s.pdCall("GET", "/subscriptions/"+s.planID, nil)
			s.plan = str(dig(sub, "data", "status"))
		}
	}
}

func TestPaddleDeferredUpgrade(t *testing.T) {
	if rep := play(t, openShopOn(t, "paddle", "deferred"), "upgrade-prorated", 42); rep.Result != "passed" {
		t.Error(dump(rep))
	}
}

func TestPaddleUpgradeReadings(t *testing.T) {
	named := openShopOn(t, "paddle", "named_plan")
	write(t, named.opts.ProjectDir, AppFile, strings.Replace(shopAppJSON, `"active": ["active"]`, `"active": ["active"], "upgraded":["pro"]`, 1))
	if rep := play(t, named, "upgrade-prorated", 42); rep.Result != "passed" {
		t.Fatal(dump(rep))
	}
	for _, tc := range []struct{ remove, check string }{
		{`"plan":"price_id",`, "The app shows the upgraded plan"},
		{`"upgrade": {"method":"POST", "path":"/upgrade/{account}"},`, "The upgrade is charged once"},
		{`"total":"total",`, "The app records Paddle's prorated amount"},
	} {
		set := openShopOn(t, "paddle")
		write(t, set.opts.ProjectDir, AppFile, strings.Replace(shopAppJSON, tc.remove, "", 1))
		rep := play(t, set, "upgrade-prorated", 42)
		found := false
		for _, c := range rep.Checks {
			if c.Name == tc.check && c.Result == "not_checked" && c.Why != "" {
				found = true
			}
		}
		if !found || rep.Result != "incomplete" {
			t.Error(dump(rep))
		}
	}
}

func TestPaddleReviewAndSettings(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		set := openShopOn(t, "paddle")
		rep := play(t, set, "refund-fails-later", 42)
		updated := false
		for _, d := range set.Deliveries("paddle", maxDeliveries) {
			if d.Type == "adjustment.updated" && d.State == "delivered" {
				updated = true
			}
		}
		if rep.Result != "passed" || !updated {
			t.Error(dump(rep))
		}
		set = openShopOn(t, "paddle")
		rep = play(t, set, "tax-total", 42)
		srv := set.Server("paddle")
		srv.mu.Lock()
		settings := srv.prov.(*paddle).settings
		srv.mu.Unlock()
		if rep.Result != "passed" || settings != (pdSettings{"0", "external", "cancel"}) {
			t.Errorf("settings %v: %s", settings, dump(rep))
		}
	})
}

func (s *shop) pdRecordTotal(dst *int64, t object) {
	amount := pdAmount(dig(t, "details", "totals", "grand_total"))
	if !s.bugs["async_totals"] {
		*dst = amount
		return
	}
	time.AfterFunc(1500*time.Millisecond, func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		*dst = amount
	})
}

func TestPaddleAsyncTotals(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		for _, id := range []string{"tax-total", "upgrade-prorated"} {
			if rep := play(t, openShopOn(t, "paddle", "async_totals"), id, 42); rep.Result != "passed" {
				t.Error(dump(rep))
			}
		}
	})
}

func TestPaddleSubscriptionSetup(t *testing.T) {
	for _, bug := range []string{"no_recurring", "two_recurring"} {
		rep := play(t, openShopOn(t, "paddle", bug), "dunning-canceled", 42)
		if rep.Result != "could_not_run" || !strings.Contains(rep.Reason, "exactly one recurring") {
			t.Error(dump(rep))
		}
	}
	set := openShopOn(t, "paddle")
	write(t, set.opts.ProjectDir, AppFile, strings.Replace(shopAppJSON, `"access":"access",`, "", 1))
	rep := play(t, set, "dunning-canceled", 42)
	skipped := 0
	for _, c := range rep.Checks {
		if c.Result == "not_checked" && !c.NotApplicable && strings.Contains(c.Why, "account.access") {
			skipped++
		}
	}
	if rep.Result != "incomplete" || skipped != 2 {
		t.Fatal(dump(rep))
	}
}
