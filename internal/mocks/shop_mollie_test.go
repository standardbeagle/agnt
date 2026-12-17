package mocks

import (
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
)

// The shop's Mollie side: iDEAL payments in EUR, fulfilled by fetching the
// payment when Mollie calls the webhook (which carries only the id).

var mollieBugCases = []struct{ playbook, bug, check string }{
	{"return-unpaid@mollie", "trusts_success_url", "The order is not paid when the customer returns without paying"},
	{"webhook-late@mollie", "late_failed,no_reconcile", "The order is not marked failed while the webhook is missing"},
	{"webhook-duplicate@mollie", "no_dedupe", "No message is sent twice"},
	{"webhook-never@mollie", "no_reconcile", "The app finds out about the payment without the webhook"},
	{"outage-slow-recovery@mollie", "fake_ok", "The app does not claim the checkout worked"},
	{"payment-expired@mollie", "ignores_expired", "The order shows the payment expired"},
	{"payment-expired@mollie", "expired_is_paid", "The order is not paid after the payment expires"},
	{"webhook-id-only@mollie", "webhook_means_paid", "A webhook for an unpaid payment does not mark the order paid"},
	{"webhook-id-only@mollie", "webhook_means_paid", "A webhook for an unpaid payment fulfils nothing"},
	{"capture-pending@paypal", "pending_is_paid", "The order is not paid while the capture is pending"},
	{"capture-pending@paypal", "pending_is_paid", "The order is not paid after the capture is declined"},
	{"capture-pending@paypal", "ignores_capture_completed", "The order is paid once the capture completes"},
	{"capture-pending@paypal", "ships_pending", "Nothing is fulfilled while the capture is pending"},
	{"webhook-id-only@mollie", "webhook_no_fetch", "The app fetches the payment after the webhook call"},
	{"webhook-id-only@mollie", "webhook_500", "The app answers the webhook call"},
}

func (s *shop) moCall(method, path string, body any) (int, map[string]any, error) {
	var b []byte
	if body != nil {
		b = jsonBytes(body)
	}
	return s.call(method, s.pdURL+path, strings.NewReader(string(b)), map[string]string{"Authorization": molKey, "Content-Type": "application/json"})
}

func (s *shop) mollieServe(r *http.Request, reply func(int, any)) bool {
	switch p := r.URL.Path; {
	case p == "/checkout":
		s.n++
		id := fmt.Sprintf("o%d", s.n)
		o := &shopOrder{ID: id, Status: "pending", Total: 2000, Currency: "EUR"}
		code, out, err := s.moCall("POST", "/v2/payments", map[string]any{"amount": map[string]any{"currency": "EUR", "value": "20.00"}, "description": "Order " + id,
			"method": "ideal", "redirectUrl": s.appURL + "/success/" + id, "webhookUrl": s.appURL + "/hook/mollie", "metadata": map[string]any{"order": id}})
		if err != nil || code != 201 {
			if s.bugs["fake_ok"] {
				s.orders[id] = o
				reply(200, map[string]any{"order": id})
				return true
			}
			reply(502, map[string]any{"error": "payments are unavailable", "mollie": out})
			return true
		}
		o.PI = str(out["id"])
		s.orders[id], s.byPI[o.PI] = o, id
		reply(200, map[string]any{"order": id, "url": dig(out, "_links", "checkout", "href")})
		return true
	case strings.HasPrefix(p, "/success/"):
		o := s.orders[strings.TrimPrefix(p, "/success/")]
		if o == nil {
			reply(404, map[string]any{"error": "no such order"})
			return true
		}
		if s.bugs["trusts_success_url"] {
			s.fulfil(o) // the mistake: Mollie sent the customer back, so it must be paid
		} else if !s.bugs["no_reconcile"] {
			s.mollieReconcile(o)
		}
		reply(200, map[string]any{"order": o.ID, "status": o.Status})
		return true
	case p == "/hook/mollie":
		if s.bugs["webhook_no_fetch"] {
			reply(200, map[string]any{})
			return true
		}
		b, _ := io.ReadAll(r.Body)
		v, _ := url.ParseQuery(string(b))
		o := s.orders[s.byPI[v.Get("id")]]
		if s.bugs["webhook_500"] {
			reply(500, map[string]any{"error": "boom"})
			return true
		}
		if o != nil && s.bugs["webhook_means_paid"] {
			s.fulfil(o) // the mistake: any call is taken as "paid"
		} else if o != nil {
			s.mollieReconcile(o)
		}
		reply(200, map[string]any{})
		return true
	}
	return false
}

// mollieReconcile fetches the payment and records what Mollie says.
func (s *shop) mollieReconcile(o *shopOrder) {
	if o.PI == "" || o.Status == "paid" && !s.bugs["no_dedupe"] {
		return
	}
	_, pay, err := s.moCall("GET", "/v2/payments/"+o.PI, nil)
	if err != nil {
		return
	}
	switch pay["status"] {
	case "paid":
		s.fulfil(o)
		s.receipt(o)
	case "expired", "canceled", "failed":
		switch {
		case s.bugs["expired_is_paid"]:
			s.fulfil(o) // the mistake: the webhook came, so the payment is done
		case !s.bugs["ignores_expired"]:
			o.Status = "expired"
		}
	}
}

// iDEAL and Bancontact take EUR only (docs.mollie.com/docs/ideal,
// /docs/bancontact), and a method must be one Mollie lists.
func TestMollieMethodChecks(t *testing.T) {
	r := newRig(t, "mollie")
	body := func(cur, method string) string {
		return `{"amount":{"currency":"` + cur + `","value":"20.00"},"description":"x","redirectUrl":"http://localhost/done","method":` + method + `}`
	}
	for _, c := range []struct {
		cur, method string
		code        int
	}{
		{"EUR", `"ideal"`, 201},
		{"EUR", `["bancontact","ideal"]`, 201},
		{"USD", `"ideal"`, 422},
		{"USD", `["creditcard","bancontact"]`, 422},
		{"EUR", `"cash"`, 422},
		{"USD", `"creditcard"`, 201},
	} {
		if out := r.mollie("POST", "/v2/payments", body(c.cur, c.method)); out.Code != c.code {
			t.Errorf("%s %s: %d %s", c.cur, c.method, out.Code, out.Raw)
		}
	}
}
