package mocks

import (
	"context"
	"fmt"
	"net/http"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/testutil/bubble"
)

const (
	pdGood   = "4242424242424242"
	pdLater  = "4000002760003184"
	pdUpdate = "/update-payment-method-transaction"
)

func (r *rig) pdData(method, path, body string) object {
	r.t.Helper()
	code := 200
	if method == "POST" && !strings.HasPrefix(path, "/subscriptions/") {
		code = 201
	}
	res := r.paddle(method, path, body)
	if strings.Contains(res.Raw, `"_`) || strings.Contains(res.Raw, pdGood) || strings.Contains(res.Raw, pdLater) {
		r.t.Fatalf("private data in %s", res.Raw)
	}
	return asMap(r.must(res, code)["data"])
}

func (r *rig) pdPrice(amount, mode, interval string) string {
	r.t.Helper()
	product := r.pdData("POST", "/products", `{"name":"Plan","tax_category":"saas"}`)
	price := object{"description": "Plan", "product_id": product["id"], "tax_mode": mode, "unit_price": object{"amount": amount, "currency_code": "USD"}}
	if interval != "" {
		price["billing_cycle"] = object{"interval": interval, "frequency": 1}
	}
	return str(r.pdData("POST", "/prices", string(jsonBytes(price)))["id"])
}

func (r *rig) pdPay(id, card string) {
	r.t.Helper()
	r.must(r.do("paddle", "POST", "/checkout/"+id, "card="+card+"&email=buyer%40example.com"), 200)
}

func (r *rig) pdStart(card, interval string) (string, object) {
	r.t.Helper()
	price := r.pdPrice("1000", "account_setting", interval)
	once := r.pdPrice("250", "external", "")
	tx := r.pdData("POST", "/transactions", fmt.Sprintf(`{"custom_data":{"ref":"order"},"items":[{"price_id":%q},{"price_id":%q}]}`, price, once))
	id := str(tx["id"])
	r.pdPay(id, card)
	tx = r.pdData("GET", "/transactions/"+id, "")
	if tx["status"] != "completed" || !strings.HasPrefix(str(tx["subscription_id"]), "sub_") {
		r.t.Fatal(tx)
	}
	return "/subscriptions/" + str(tx["subscription_id"]), tx
}

func (r *rig) pdAdvance(by string) {
	r.t.Helper()
	if _, err := r.set.Trigger("paddle", "advance_time", object{"by": by}); err != nil {
		r.t.Fatal(err)
	}
}

func (r *rig) pdTxns() []any {
	return asList(r.must(r.paddle("GET", "/transactions", ""), 200)["data"])
}

func (r *rig) pdCheckTx(count int, amount, status string) object {
	r.t.Helper()
	all := r.pdTxns()
	if len(all) != count {
		r.t.Fatalf("%d transactions, expected %d", len(all), count)
	}
	tx := asMap(all[count-1])
	if tx["status"] != status || dig(tx, "details", "totals", "grand_total") != amount || dig(asList(tx["payments"])[0], "amount") != amount {
		r.t.Fatalf("unexpected charge %v", tx)
	}
	return tx
}

func (r *rig) pdEvents(types ...string) {
	r.t.Helper()
	secret := r.set.Server("paddle").prov.(*paddle).secret
	for _, typ := range types {
		ev := r.pdHook(secret)
		if ev["event_type"] != typ {
			r.t.Fatalf("got %v, want %s", ev["event_type"], typ)
		}
		if strings.HasPrefix(typ, "subscription.") && dig(ev, "data", "management_urls") != nil {
			r.t.Fatal("management links leaked")
		}
	}
}

func (r *rig) pdCard(id, card string) {
	srv := r.set.Server("paddle")
	srv.mu.Lock()
	defer srv.mu.Unlock()
	if err := srv.prov.(*paddle).setSubCard(id, card); err != nil {
		r.t.Fatal(err)
	}
}

func TestPaddleSubscription(t *testing.T) {
	r := newRig(t, "paddle")
	path, tx := r.pdStart(pdGood, "week")
	r.pdCheckTx(1, "1250", "completed")
	sub := r.pdData("GET", path, "")
	if len(sub) != 24 || sub["status"] != "active" || len(asList(sub["items"])) != 1 || dig(sub, "custom_data", "ref") != "order" || !reflect.DeepEqual(tx["billing_period"], sub["current_billing_period"]) {
		t.Fatal(sub)
	}
	list := r.must(r.paddle("GET", "/subscriptions?customer_id="+str(sub["customer_id"])+"&status=active", ""), 200)
	if len(asList(list["data"])) != 1 {
		t.Fatal(list)
	}
	r.must(r.do("paddle", "GET", "/portal/"+str(sub["id"]), ""), 501)
	secret := r.set.Server("paddle").prov.(*paddle).secret
	r.pdHookFor(secret, "transaction.created")
	r.pdEvents("customer.created")
	address := r.pdHook(secret)
	if address["event_type"] != "address.created" || dig(address, "data", "id") != sub["address_id"] || dig(address, "data", "customer_id") != sub["customer_id"] || dig(address, "data", "country_code") != "US" || len(asMap(address["data"])) != 14 {
		t.Fatal(address)
	}
	r.pdEvents("transaction.updated", "transaction.ready", "transaction.updated")
	ev := r.pdHook(secret)
	if ev["event_type"] != "transaction.paid" {
		t.Fatal(ev)
	}
	if dig(ev, "data", "subscription_id") != nil {
		t.Fatal(ev)
	}
	created := r.pdHook(r.set.Server("paddle").prov.(*paddle).secret)
	if created["event_type"] != "subscription.created" || dig(created, "data", "transaction_id") != tx["id"] || dig(created, "data", "management_urls") != nil {
		t.Fatal(created)
	}
	r.pdEvents("subscription.activated", "transaction.updated", "transaction.updated", "transaction.completed")
	r.pdAdvance("7d")
	r.pdEvents("subscription.updated", "transaction.created", "transaction.billed", "transaction.updated", "transaction.paid", "transaction.updated", "transaction.completed")
	renewal := r.pdCheckTx(2, "1000", "completed")
	if renewal["origin"] != "subscription_recurring" || renewal["subscription_id"] != sub["id"] || dig(renewal, "billing_period", "starts_at") != sub["next_billed_at"] {
		t.Fatal(renewal)
	}
}

func TestPaddleCalendar(t *testing.T) {
	for _, tc := range []struct{ interval, start, first, second string }{{"month", "2027-01-31", "2027-02-28", "2027-03-31"}, {"year", "2028-02-29", "2029-02-28", "2030-02-28"}} {
		start, _ := time.Parse(time.DateOnly, tc.start)
		s := pdSub{anchor: start.Day(), data: object{"billing_cycle": object{"interval": tc.interval, "frequency": 1}}}
		first := s.next(start)
		if first.Format(time.DateOnly) != tc.first || s.next(first).Format(time.DateOnly) != tc.second {
			t.Fatal(first, s.next(first))
		}
	}
}

func TestPaddleRecovery(t *testing.T) {
	r := newRig(t, "paddle")
	path, _ := r.pdStart(pdLater, "week")
	r.pdHookFor(r.set.Server("paddle").prov.(*paddle).secret, "transaction.completed")
	r.pdAdvance("7d")
	tx := r.pdCheckTx(2, "1000", "past_due")
	if dig(asList(tx["payments"])[0], "status") != "error" {
		t.Fatal(tx)
	}
	r.pdHookFor(r.set.Server("paddle").prov.(*paddle).secret, "transaction.payment_failed")
	r.pdEvents("transaction.past_due", "subscription.past_due", "subscription.updated")
	before := r.pdData("GET", path, "")
	if before["status"] != "past_due" {
		t.Fatal(before)
	}
	r.must(r.paddle("POST", path+"/pause", `{"on_resume":"continue_existing_billing_period"}`), 400)
	r.pdAdvance("3d")
	r.pdEvents("transaction.payment_failed", "transaction.payment_failed")
	update := r.pdData("GET", path+pdUpdate, "")
	if update["id"] != tx["id"] || len(asList(update["payments"])) != 3 || dig(update, "checkout", "url") == nil {
		t.Fatal(update)
	}
	r.pdPay(str(update["id"]), pdGood)
	r.pdCheckTx(2, "1000", "completed")
	after := r.pdData("GET", path, "")
	if after["status"] != "active" || after["next_billed_at"] != before["next_billed_at"] {
		t.Fatal(after)
	}
	r.pdAdvance("4d")
	r.pdCheckTx(3, "1000", "completed")
	update = r.pdData("GET", path+pdUpdate, "")
	if update["origin"] != "subscription_payment_method_change" || dig(update, "details", "totals", "grand_total") != "0" {
		t.Fatal(update)
	}
	current := r.pdData("GET", path, "")["current_billing_period"]
	start := dig(current, "starts_at")
	item := asList(update["items"])[0]
	if dig(update, "billing_period", "starts_at") != start || dig(update, "billing_period", "ends_at") != start || dig(item, "proration", "rate") != "0" || !reflect.DeepEqual(dig(item, "proration", "billing_period"), current) {
		t.Fatal(update)
	}
	for _, key := range []string{"subtotal", "tax", "discount", "total", "grand_total", "grand_total_tax", "credit", "balance", "credit_to_balance"} {
		if dig(update, "details", "totals", key) != "0" {
			t.Fatal(update)
		}
	}
	r.pdPay(str(update["id"]), pdLater)
	r.pdAdvance("7d")
	r.pdCheckTx(5, "1000", "past_due")
	r.pdCard(str(after["id"]), pdGood)
	r.pdAdvance("1d")
	r.pdCheckTx(5, "1000", "completed")
	if r.pdData("GET", path, "")["status"] != "active" {
		t.Fatal("retry failed")
	}
}

func TestPaddleDunning(t *testing.T) {
	for action, status := range map[string]string{"cancel": "canceled", "pause": "paused", "stay": "past_due"} {
		t.Run(action, func(t *testing.T) {
			r := newRig(t, "paddle")
			if action != "cancel" {
				if _, err := r.set.Trigger("paddle", "settings", object{"dunning_end": action}); err != nil {
					t.Fatal(err)
				}
			}
			path, _ := r.pdStart(pdLater, "week")
			r.pdAdvance("12d")
			if r.pdData("GET", path, "")["status"] != "past_due" {
				t.Fatal("ended early")
			}
			r.pdAdvance("1d")
			if r.pdData("GET", path, "")["status"] != status {
				t.Fatal("wrong end action")
			}
			if len(asList(r.pdCheckTx(2, "1000", "past_due")["payments"])) != 4 {
				t.Fatal("wrong retry count")
			}
		})
	}
}

func TestPaddlePauseResume(t *testing.T) {
	r := newRig(t, "paddle")
	path, tx := r.pdStart(pdGood, "week")
	sub := r.pdData("POST", path+"/pause", `{"effective_from":"immediately"}`)
	if sub["status"] != "paused" || sub["current_billing_period"] != nil || dig(asList(sub["items"])[0], "status") != "inactive" {
		t.Fatal(sub)
	}
	r.pdAdvance("1d")
	sub = r.pdData("POST", path+"/resume", `{"on_resume":"continue_existing_billing_period"}`)
	if !reflect.DeepEqual(tx["billing_period"], sub["current_billing_period"]) {
		t.Fatal(sub)
	}
	r.pdCheckTx(1, "1250", "completed")
	resume := pdTime(r.set.Now().Add(8 * 24 * time.Hour))
	sub = r.pdData("POST", path+"/pause", `{"resume_at":"`+resume+`"}`)
	if dig(sub, "scheduled_change", "action") != "pause" || sub["status"] != "active" {
		t.Fatal(sub)
	}
	r.pdAdvance("6d")
	if r.pdData("GET", path, "")["status"] != "paused" {
		t.Fatal("missed pause")
	}
	r.must(r.paddle("POST", path+"/resume", `{"on_resume":"continue_existing_billing_period"}`), 400)
	r.pdAdvance("2d")
	if dig(r.pdCheckTx(2, "1000", "completed"), "billing_period", "starts_at") != resume {
		t.Fatal("wrong anchor")
	}
	r.pdAdvance("7d")
	r.pdCheckTx(3, "1000", "completed")
}

func TestPaddleCancel(t *testing.T) {
	for _, when := range []string{"immediately", "next_billing_period"} {
		t.Run(when, func(t *testing.T) {
			r := newRig(t, "paddle")
			path, _ := r.pdStart(pdGood, "day")
			sub := r.pdData("POST", path+"/cancel", `{"effective_from":"`+when+`"}`)
			if when == "next_billing_period" {
				if dig(sub, "scheduled_change", "action") != "cancel" || sub["next_billed_at"] != nil {
					t.Fatal(sub)
				}
				sub = r.pdData("PATCH", path, `{"scheduled_change":null}`)
				if sub["next_billed_at"] == nil {
					t.Fatal(sub)
				}
				r.pdData("POST", path+"/cancel", "")
			} else if sub["status"] != "canceled" {
				t.Fatal(sub)
			}
			r.pdAdvance("2d")
			if r.pdData("GET", path, "")["status"] != "canceled" {
				t.Fatal("not canceled")
			}
			r.must(r.paddle("PATCH", path, `{"custom_data":null}`), 400)
			r.must(r.paddle("POST", path+"/resume", "{}"), 400)
			r.pdCheckTx(1, "1250", "completed")
		})
	}
	r := newRig(t, "paddle")
	path, _ := r.pdStart(pdGood, "day")
	r.pdAdvance("23h31m")
	for _, action := range []string{"pause", "cancel"} {
		out := r.paddle("POST", path+"/"+action, "{}")
		if out.Code != 400 || !strings.Contains(out.Raw, "30 minutes") {
			t.Fatal(out)
		}
	}
}

func pdReplace(price, mode string) string {
	return fmt.Sprintf(`{"items":[{"price_id":%q,"quantity":1}],"proration_billing_mode":%q}`, price, mode)
}

func TestPaddleProration(t *testing.T) {
	for _, tc := range []struct{ mode, now, next string }{
		{"prorated_immediately", "500", "2000"}, {"full_immediately", "2000", "2000"},
		{"prorated_next_billing_period", "", "2500"}, {"full_next_billing_period", "", "3000"}, {"do_not_bill", "", "2000"},
	} {
		t.Run(tc.mode, func(t *testing.T) {
			bubble.Test(t, func(t *testing.T) {
				r := newRig(t, "paddle")
				path, _ := r.pdStart(pdGood, "week")
				price := r.pdPrice("2000", "external", "week")
				r.pdAdvance("84h")
				body := pdReplace(price, tc.mode)
				before := r.pdData("GET", path, "")
				hooks := r.set.hooks
				hooks.mu.Lock()
				count := len(hooks.kept)
				hooks.mu.Unlock()
				prev := r.pdData("PATCH", path+"/preview", body)
				hooks.mu.Lock()
				after := len(hooks.kept)
				hooks.mu.Unlock()
				if count != after || !reflect.DeepEqual(before, r.pdData("GET", path, "")) || len(r.pdTxns()) != 1 {
					t.Fatal("preview changed state")
				}
				if str(dig(prev, "immediate_transaction", "details", "totals", "grand_total")) != tc.now || dig(prev, "next_transaction", "details", "totals", "grand_total") != tc.next || dig(prev, "recurring_transaction_details", "totals", "grand_total") != "2000" {
					t.Fatal(prev)
				}
				if strings.HasPrefix(tc.mode, "prorated") && (dig(prev, "update_summary", "credit", "amount") != "-500" || dig(prev, "update_summary", "charge", "amount") != "1000") {
					t.Fatal(prev["update_summary"])
				}
				sub := r.pdData("PATCH", path, body)
				if dig(asList(sub["items"])[0], "price", "id") != price {
					t.Fatal(sub)
				}
				n := 1
				if tc.now != "" {
					n++
					tx := r.pdCheckTx(n, tc.now, "completed")
					if tx["origin"] != "subscription_update" {
						t.Fatal(tx)
					}
					if tc.mode == "prorated_immediately" {
						lines := asList(dig(tx, "details", "line_items"))
						if dig(lines[0], "quantity") != float64(-1) || dig(lines[0], "totals", "total") != "-500" || dig(lines[1], "totals", "total") != "1000" || dig(lines[1], "proration", "billing_period") == nil || dig(lines[0], "proration", "rate") != dig(lines[1], "proration", "rate") {
							t.Fatal(tx)
						}
					}
				}
				r.pdAdvance("84h")
				r.pdCheckTx(n+1, tc.next, "completed")
				r.pdAdvance("7d")
				r.pdCheckTx(n+2, "2000", "completed")
			})
		})
	}
}

func TestPaddleChangeFailureAndCredit(t *testing.T) {
	r := newRig(t, "paddle")
	path, tx := r.pdStart(pdGood, "week")
	r.pdCard(str(tx["subscription_id"]), "4000000000000002")
	before := r.pdData("GET", path, "")
	change := pdReplace(r.pdPrice("2000", "external", "week"), "full_immediately")
	r.must(r.paddle("PATCH", path, change), 400)
	if !reflect.DeepEqual(before, r.pdData("GET", path, "")) {
		t.Fatal("failed change applied")
	}
	r.pdCheckTx(2, "2000", "canceled")
	sub := r.pdData("PATCH", path, strings.TrimSuffix(change, "}")+`,"on_payment_failure":"apply_change"}`)
	if sub["status"] != "past_due" {
		t.Fatal(sub)
	}
	r.pdCheckTx(3, "2000", "past_due")
	r.pdCard(str(sub["id"]), pdGood)
	r.pdAdvance("84h")
	r.pdData("PATCH", path, pdReplace(r.pdPrice("1000", "external", "week"), "prorated_immediately"))
	if dig(r.pdCheckTx(4, "0", "completed"), "details", "totals", "credit_to_balance") != "500" {
		t.Fatal("missing credit")
	}
	r.pdAdvance("84h")
	if dig(r.pdCheckTx(5, "500", "completed"), "details", "totals", "credit") != "500" {
		t.Fatal("credit unused")
	}
	for _, v := range r.pdTxns()[3:] {
		refund := r.pdData("POST", "/adjustments", fmt.Sprintf(`{"type":"full","action":"refund","reason":"requested","transaction_id":%q}`, dig(v, "id")))
		if dig(refund, "totals", "total") != dig(v, "details", "totals", "grand_total") {
			t.Fatal(refund)
		}
	}
}

func TestPaddleTax(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		r := newRig(t, "paddle")
		for _, v := range []object{{"tax_rate": 0.2}, {"tax_rate": "-0.1"}, {"account_tax_mode": "bad"}, {"dunning_end": "bad"}, {"other": "setting"}} {
			if _, err := r.set.Trigger("paddle", "settings", v); err == nil {
				t.Fatal(v)
			}
		}
		if _, err := r.set.Trigger("paddle", "settings", object{"account_tax_mode": "internal", "tax_rate": "0.2"}); err != nil {
			t.Fatal(err)
		}
		_, tx := r.pdStart(pdGood, "week")
		tot := asMap(dig(tx, "details", "totals"))
		if tot["subtotal"] != "1083" || tot["tax"] != "217" || tot["grand_total_tax"] != "217" || tot["grand_total"] != "1300" || tot["balance"] != "0" {
			t.Fatal(tot)
		}
		lines := asList(dig(tx, "details", "line_items"))
		if dig(lines[0], "totals", "tax") != "167" || dig(lines[1], "totals", "tax") != "50" || dig(asList(dig(tx, "details", "tax_rates_used"))[0], "tax_rate") != "0.2" {
			t.Fatal(lines)
		}
		r.pdAdvance("7d")
		if dig(r.pdCheckTx(2, "1000", "completed"), "details", "adjusted_totals", "tax") != "167" {
			t.Fatal("renewal tax")
		}
		r.pdHookFor(r.set.Server("paddle").prov.(*paddle).secret, "transaction.completed")
		adj := r.pdData("POST", "/adjustments", fmt.Sprintf(`{"action":"refund","type":"full","reason":"test","transaction_id":%q}`, tx["id"]))
		if dig(adj, "totals", "tax") != "217" || dig(adj, "totals", "total") != "1300" {
			t.Fatal(adj)
		}
		r.pdHookFor(r.set.Server("paddle").prov.(*paddle).secret, "adjustment.updated")
		if dig(r.pdData("GET", "/transactions/"+str(tx["id"]), ""), "details", "adjusted_totals", "tax") != "0" {
			t.Fatal("tax still due")
		}
		r.set.Reset(1)
		r.pdStart(pdGood, "week")
		r.pdCheckTx(1, "1250", "completed")
	})
}

func TestPaddlePriceValidation(t *testing.T) {
	r := newRig(t, "paddle")
	for _, cycle := range []string{`{"interval":"month","frequency":0}`, `{"interval":"week","frequency":1.2}`, `{"interval":"hour","frequency":1}`} {
		out := r.paddle("POST", "/prices", `{"billing_cycle":`+cycle+"}")
		if out.Code != 400 || dig(out.JSON, "error", "code") != "invalid_field" {
			t.Fatal(out)
		}
	}
	r.must(r.paddle("POST", "/prices", `{"trial_period":{"frequency":1,"interval":"day"}}`), 501)
	a, b := r.pdPrice("200", "internal", "year"), r.pdPrice("100", "external", "month")
	r.must(r.paddle("POST", "/transactions", fmt.Sprintf(`{"items":[{"price_id":%q},{"price_id":%q}]}`, a, b)), 400)
}

func TestPaddleDeadline(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		var calls atomic.Int32
		web := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
			switch calls.Add(1) {
			case 1:
				time.Sleep(5500 * time.Millisecond)
			case 2:
				w.WriteHeader(204)
			default:
				time.Sleep(time.Millisecond) // an answer takes some time
			}
		}))
		r := newRig(t, "paddle")
		srv := r.set.Server("paddle")
		srv.cfg.Webhook = web.URL
		h := r.set.hooks
		h.retry = []time.Duration{time.Millisecond, time.Millisecond}
		r.pdData("POST", "/products", `{"name":"test","tax_category":"saas"}`)
		ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		if err := h.settle(ctx); err != nil {
			t.Fatal(err)
		}
		d := h.Deliveries("paddle", 3)
		if len(d) != 3 || d[2].State != "failed" || d[2].AnswerMS < 4900 || d[2].AnswerMS > 5500 || d[1].State != "refused" || d[0].State != "delivered" || d[0].AnswerMS <= 0 {
			t.Fatal(d)
		}
	})
}

func TestPaddleScheduledResumeAndRemoval(t *testing.T) {
	r := newRig(t, "paddle")
	path, _ := r.pdStart(pdGood, "week")
	r.pdData("POST", path+"/pause", `{"effective_from":"immediately"}`)
	r.must(r.paddle("POST", path+"/cancel", "{}"), 400)
	at := pdTime(r.set.Now().Add(2 * 24 * time.Hour))
	body := `{"effective_from":"` + at + `"}`
	sub := r.pdData("POST", path+"/resume", body)
	if sub["status"] != "paused" || dig(sub, "scheduled_change", "effective_at") != at {
		t.Fatal(sub)
	}
	r.pdData("PATCH", path, `{"scheduled_change":null}`)
	r.pdAdvance("2d")
	if r.pdData("GET", path, "")["status"] != "paused" {
		t.Fatal("removed resume ran")
	}
	r.pdCheckTx(1, "1250", "completed")
	r.pdData("POST", path+"/resume", `{"effective_from":"immediately"}`)
	r.pdCheckTx(2, "1000", "completed")
	r.pdAdvance("5d")
	r.pdCheckTx(2, "1000", "completed")
	r.pdAdvance("2d")
	r.pdCheckTx(3, "1000", "completed")
}

func TestPaddleDunningThirtyDays(t *testing.T) {
	r := newRig(t, "paddle")
	path, tx := r.pdStart(pdLater, "year")
	end, _ := time.Parse(time.RFC3339, str(dig(tx, "billing_period", "ends_at")))
	r.pdAdvance(fmt.Sprintf("%ds", end.Unix()-r.set.Now().Unix()+29*86400))
	if r.pdData("GET", path, "")["status"] != "past_due" {
		t.Fatal("expired before day 30")
	}
	attempts := asList(r.pdCheckTx(2, "1000", "past_due")["payments"])
	if len(attempts) != 8 {
		t.Fatal(attempts)
	}
	for i, day := range []int{28, 21, 14, 7, 5, 3, 1, 0} {
		at, err := time.Parse(time.RFC3339, str(dig(attempts[i], "created_at")))
		if err != nil || at.Unix() != end.AddDate(0, 0, day).Unix() || dig(attempts[i], "amount") != "1000" {
			t.Fatal(attempts[i])
		}
	}
	r.pdAdvance("1d")
	if r.pdData("GET", path, "")["status"] != "canceled" {
		t.Fatal("missed day 30")
	}
}

func TestPaddleMultipleOverdue(t *testing.T) {
	r := newRig(t, "paddle")
	if _, err := r.set.Trigger("paddle", "settings", object{"dunning_end": "stay"}); err != nil {
		t.Fatal(err)
	}
	path, tx := r.pdStart(pdLater, "week")
	r.pdAdvance("14d")
	recent := r.pdCheckTx(3, "1000", "past_due")
	if r.pdData("GET", path+pdUpdate, "")["id"] != recent["id"] {
		t.Fatal("checkout must return the newest unpaid transaction")
	}
	r.pdCard(str(tx["subscription_id"]), pdGood)
	r.pdAdvance("1d")
	r.pdCheckTx(3, "1000", "completed")
	if r.pdData("GET", path, "")["status"] != "past_due" {
		t.Fatal("older balance still unpaid")
	}
	r.pdPay(str(r.pdData("GET", path+pdUpdate, "")["id"]), pdGood)
	if r.pdData("GET", path, "")["status"] != "active" {
		t.Fatal("all periods paid")
	}
}

func TestPaddleSettingsGateAndUnsupported(t *testing.T) {
	free := newFreeRig(t, "paddle")
	if _, err := free.set.Trigger("paddle", "settings", object{"tax_rate": "0.2"}); err == nil {
		t.Fatal("settings accepted without Pro")
	}
	r := newRig(t, "paddle")
	path, _ := r.pdStart(pdGood, "week")
	for _, suffix := range []string{"", "/preview"} {
		out := r.paddle("PATCH", path+suffix, `{"next_billed_at":"2030-01-01T00:00:00Z"}`)
		if out.Code != 501 || !strings.Contains(out.Raw, "next_billed_at") {
			t.Fatal(out)
		}
	}
	r.must(r.paddle("PATCH", path, `{"items":[]}`), 400)
	r.must(r.paddle("POST", path+"/pause", `{"resume_at":"bad"}`), 400)
	r.pdCheckTx(1, "1250", "completed")
}

func TestPaddleLifecycleEvents(t *testing.T) {
	r := newRig(t, "paddle")
	path, _ := r.pdStart(pdGood, "week")
	r.pdHookFor(r.set.Server("paddle").prov.(*paddle).secret, "transaction.completed")
	r.pdData("POST", path+"/pause", "{}")
	r.pdAdvance("7d")
	r.pdEvents("subscription.updated", "subscription.paused")
	r.pdData("POST", path+"/resume", "{}")
	r.pdEvents("subscription.updated", "subscription.resumed", "transaction.created", "transaction.billed", "transaction.updated", "transaction.paid", "transaction.updated", "transaction.completed")
	r.pdData("POST", path+"/cancel", "{}")
	r.pdAdvance("7d")
	r.pdEvents("subscription.updated", "subscription.canceled")
	r.pdCheckTx(2, "1000", "completed")
}

func TestPaddleBilledChanges(t *testing.T) {
	r := newRig(t, "paddle")
	path, tx := r.pdStart(pdGood, "week")
	basic := str(dig(asList(tx["items"])[0], "price", "id"))
	high := r.pdPrice("9000", "external", "week")
	r.pdAdvance("84h")
	r.pdData("PATCH", path, pdReplace(high, "do_not_bill"))
	r.pdData("PATCH", path, pdReplace(basic, "prorated_immediately"))
	paid := r.pdCheckTx(2, "500", "completed")
	if len(asList(paid["items"])) != 1 || dig(paid, "details", "totals", "credit_to_balance") != "0" {
		t.Fatal(paid)
	}
	r.pdData("PATCH", path, pdReplace(basic, "full_immediately"))
	r.pdCheckTx(2, "500", "completed")
	both := func(n int, mode string) string {
		return fmt.Sprintf(`{"items":[{"price_id":%q,"quantity":1},{"price_id":%q,"quantity":%d}],"proration_billing_mode":%q}`, basic, high, n, mode)
	}
	r.pdData("PATCH", path, both(1, "full_immediately"))
	r.pdCheckTx(3, "9000", "completed")
	r.pdData("PATCH", path, both(3, "do_not_bill"))
	r.pdData("PATCH", path, both(4, "prorated_immediately"))
	line := r.pdCheckTx(4, "4500", "completed")
	if len(asList(line["items"])) != 1 || dig(asList(line["items"])[0], "quantity") != float64(1) {
		t.Fatal(line)
	}
	r.pdData("PATCH", path, both(1, "full_next_billing_period"))
	r.pdAdvance("84h")
	renewal := r.pdCheckTx(5, "5500", "completed")
	if len(asList(renewal["items"])) != 3 {
		t.Fatal(renewal)
	}
}

func TestPaddleBilledTaxAndUpdateOrder(t *testing.T) {
	r := newRig(t, "paddle")
	path, _ := r.pdStart(pdGood, "week")
	high := r.pdPrice("2000", "external", "week")
	r.pdHookFor(r.set.Server("paddle").prov.(*paddle).secret, "transaction.completed")
	r.pdEvents("product.created", "price.created")
	if _, err := r.set.Trigger("paddle", "settings", object{"tax_rate": "0.2"}); err != nil {
		t.Fatal(err)
	}
	r.pdAdvance("84h")
	r.pdData("PATCH", path, pdReplace(high, "prorated_immediately"))
	r.pdEvents("transaction.created", "transaction.billed", "transaction.updated", "transaction.paid", "subscription.updated", "transaction.updated", "transaction.completed")
	if dig(asList(r.pdData("GET", path, "")["items"])[0], "price", "id") != high {
		t.Fatal("old plan on completion")
	}
	lines := asList(dig(r.pdCheckTx(2, "700", "completed"), "details", "line_items"))
	if dig(lines[0], "tax_rate") != "0" || dig(lines[1], "tax_rate") != "0.2" {
		t.Fatal(lines)
	}
}

func TestPaddleExpiredDunningAndPausedCancel(t *testing.T) {
	r := newRig(t, "paddle")
	path, _ := r.pdStart(pdLater, "day")
	r.pdAdvance("1d")
	if r.pdData("GET", path, "")["status"] != "canceled" {
		t.Fatal("daily dunning did not end")
	}
	path, _ = r.pdStart(pdLater, "week")
	r.pdAdvance("156h")
	change := pdReplace(r.pdPrice("2000", "external", "week"), "full_immediately")
	if r.pdData("PATCH", path, strings.TrimSuffix(change, "}")+`,"on_payment_failure":"apply_change"}`)["status"] != "canceled" {
		t.Fatal("late dunning did not end")
	}
	path, _ = r.pdStart(pdGood, "week")
	r.pdData("POST", path+"/pause", `{"effective_from":"immediately"}`)
	sub := r.pdData("POST", path+"/cancel", `{"effective_from":"immediately"}`)
	if v, ok := sub["paused_at"]; !ok || v != nil || sub["status"] != "canceled" {
		t.Fatal(sub)
	}
}

func TestPaddleScheduleFull(t *testing.T) {
	r := newRig(t, "paddle")
	path, _ := r.pdStart(pdGood, "week")
	r.set.opts.Warn = nil
	old := maxJobs
	defer func() { maxJobs = old }()
	maxJobs = 0
	r.pdData("POST", path+"/pause", `{"effective_from":"immediately"}`)
	reply := r.paddle("POST", path+"/resume", `{"effective_from":"immediately"}`)
	if reply.Code != 503 || dig(reply.JSON, "error", "code") == nil {
		t.Fatal(reply)
	}
	price := r.pdPrice("1000", "external", "week")
	tx := r.pdData("POST", "/transactions", fmt.Sprintf(`{"items":[{"price_id":%q}]}`, price))
	reply = r.do("paddle", "POST", "/checkout/"+str(tx["id"]), "card="+pdGood+"&email=buyer%40example.com")
	if reply.Code != 503 || dig(reply.JSON, "error", "code") == nil {
		t.Fatal(reply)
	}
}

func TestPaddleUnsupportedFields(t *testing.T) {
	r := newRig(t, "paddle")
	for _, path := range []string{"/products", "/customers", "/prices", "/transactions", "/adjustments", "/subscriptions"} {
		r.must(r.paddle("GET", path+"?unknown=value", ""), 501)
		if path != "/subscriptions" {
			r.must(r.paddle("POST", path, `{"unknown":true}`), 501)
		}
	}
}

func TestPaddleDeferredRefunds(t *testing.T) {
	for _, tc := range []struct{ mode, want string }{{"full_next_billing_period", "4900"}, {"prorated_next_billing_period", "3900"}} {
		t.Run(tc.mode, func(t *testing.T) {
			r := newRig(t, "paddle")
			basic := r.pdPrice("900", "external", "week")
			tx := r.pdData("POST", "/transactions", fmt.Sprintf(`{"items":[{"price_id":%q}]}`, basic))
			r.pdPay(str(tx["id"]), pdGood)
			path := "/subscriptions/" + str(r.pdData("GET", "/transactions/"+str(tx["id"]), "")["subscription_id"])
			r.pdAdvance("84h")
			r.pdData("PATCH", path, pdReplace(r.pdPrice("1900", "external", "week"), tc.mode))
			body := pdReplace(r.pdPrice("2900", "external", "week"), tc.mode)
			prev := r.pdData("PATCH", path+"/preview", body)
			if dig(prev, "next_transaction", "details", "totals", "grand_total") != tc.want || pdAmount(dig(prev, "update_summary", "result", "amount")) != pdAmount(tc.want)-2900 {
				t.Fatal(prev)
			}
			r.pdData("PATCH", path, body)
			r.pdAdvance("84h")
			renewal := r.pdCheckTx(2, tc.want, "completed")
			lines := asList(dig(renewal, "details", "line_items"))
			if len(lines) != 3 || dig(lines[1], "price_id") != basic || toInt(dig(lines[1], "quantity")) != -1 || dig(lines[1], "proration", "rate") == nil {
				t.Fatal(lines)
			}
			req := object{"transaction_id": renewal["id"], "action": "refund", "reason": "requested", "type": "partial"}
			req["items"] = []any{object{"item_id": dig(lines[0], "id"), "type": "partial", "amount": "2900"}, object{"item_id": dig(lines[2], "id"), "type": "partial", "amount": pdMoney(pdAmount(tc.want) - 2900 + 1)}}
			r.must(r.paddle("POST", "/adjustments", string(jsonBytes(req))), 400)
			req["type"] = "full"
			delete(req, "items")
			a := r.pdData("POST", "/adjustments", string(jsonBytes(req)))
			if dig(a, "totals", "total") != tc.want || len(asList(a["items"])) != 2 {
				t.Fatal(a)
			}
		})
	}
}

func TestPaddleScheduleAtomic(t *testing.T) {
	r := newRig(t, "paddle")
	path, _ := r.pdStart(pdGood, "week")
	r.set.opts.Warn = nil
	old := maxJobs
	defer func() { maxJobs = old }()
	maxJobs = 1
	at := pdTime(r.set.Now().Add(24 * time.Hour))
	later := pdTime(r.set.Now().Add(48 * time.Hour))
	srv := r.set.Server("paddle")
	refused := func(action, body string) {
		t.Helper()
		before := r.pdData("GET", path, "")
		job := srv.jobs[0]
		r.must(r.paddle("POST", path+action, body), 503)
		if !reflect.DeepEqual(before, r.pdData("GET", path, "")) || len(srv.jobs) != 1 || srv.jobs[0] != job {
			t.Fatal("failed schedule changed subscription or job")
		}
	}
	refused("/pause", `{"effective_from":"immediately","resume_at":"`+at+`"}`)
	r.pdData("POST", path+"/pause", `{"effective_from":"immediately"}`)
	r.pdData("POST", path+"/resume", `{"effective_from":"`+at+`"}`)
	refused("/resume", `{"effective_from":"`+later+`","on_resume":"continue_existing_billing_period"}`)
	refused("/resume", `{"effective_from":"immediately"}`)
	r.pdAdvance("1d")
	r.pdCheckTx(2, "1000", "completed")
}

func TestPaddleResumeOverdue(t *testing.T) {
	for _, action := range []string{"immediate", "dunning"} {
		t.Run(action, func(t *testing.T) {
			r := newRig(t, "paddle")
			path, tx := r.pdStart(pdLater, "week")
			if action == "immediate" {
				body := pdReplace(r.pdPrice("2000", "external", "week"), "full_immediately")
				r.pdData("PATCH", path, strings.TrimSuffix(body, "}")+`,"on_payment_failure":"apply_change"}`)
				r.pdData("POST", path+"/pause", `{"effective_from":"immediately"}`)
			} else {
				if _, err := r.set.Trigger("paddle", "settings", object{"dunning_end": "pause"}); err != nil {
					t.Fatal(err)
				}
				r.pdAdvance("13d")
			}
			due := asMap(r.pdTxns()[1])
			if due["status"] != "past_due" || r.pdData("GET", path, "")["status"] != "paused" {
				t.Fatal(due)
			}
			r.pdCard(str(tx["subscription_id"]), pdGood)
			if sub := r.pdData("POST", path+"/resume", "{}"); sub["status"] != "past_due" {
				t.Fatal(sub)
			}
			r.pdAdvance("1d")
			if r.pdData("GET", path, "")["status"] != "active" || r.pdData("GET", "/transactions/"+str(due["id"]), "")["status"] != "completed" {
				t.Fatal("old debt did not recover")
			}
		})
	}
}

func TestPaddleQueriesAndPrecision(t *testing.T) {
	r := newRig(t, "paddle")
	for _, resource := range []string{"products", "prices", "customers", "transactions", "subscriptions", "adjustments"} {
		if resource != "adjustments" {
			r.must(r.paddle("GET", "/"+resource+"/id?include=items", ""), 501)
		}
		if resource != "subscriptions" {
			r.must(r.paddle("POST", "/"+resource+"?include=items", "{}"), 501)
		}
	}
	path, _ := r.pdStart(pdGood, "week")
	r.must(r.paddle("PATCH", path+"?include=items", "{}"), 501)
	r.must(r.paddle("POST", path+"/pause?unknown=yes", "{}"), 501)
	sub := r.pdData("PATCH", path, `{"custom_data":null}`)
	for _, v := range []any{sub["created_at"], sub["updated_at"], sub["next_billed_at"], dig(sub, "current_billing_period", "starts_at")} {
		if _, err := time.Parse("2006-01-02T15:04:05.000000Z", str(v)); err != nil {
			t.Fatal(err)
		}
	}
}
