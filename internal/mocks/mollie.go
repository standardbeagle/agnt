package mocks

import (
	"fmt"
	"html"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Mollie: Payments API v2 payments and refunds, built from Mollie's published
// OpenAPI description (github.com/mollie/openapi, specs.yaml) and
// docs.mollie.com: testing, webhooks and error handling.
//
// In test mode Mollie's hosted checkout is replaced by a screen where the
// payment's outcome is picked (docs.mollie.com/docs/testing). The mock's
// stand-in is a page at _links.checkout that does the same. Webhooks carry
// only the payment id, as Mollie documents; the app fetches the payment back.

func init() { builders["mollie"] = newMollie }

type mollie struct {
	srv      *Server
	payments map[string]object
	refunds  map[string]object
	order    []string // payment ids, oldest first
	rorder   []string
	profile  string
}

func newMollie(srv *Server) Provider {
	p := &mollie{srv: srv, profile: "pfl_" + stableSecret(srv, "")[:10]}
	p.Reset()
	return p
}

func (p *mollie) Reset() {
	p.payments, p.refunds, p.order, p.rorder = map[string]object{}, map[string]object{}, nil, nil
}

func (p *mollie) Info() Info {
	return Info{
		Name: "mollie", Title: "Mollie (Payments API v2)", Kind: "payments", Pro: true,
		Override: []string{
			"REST calls you write yourself: use AGNT_MOCK_MOLLIE_URL in place of https://api.mollie.com, with a test API key (test_…)",
			"A Mollie API client: set its API endpoint to AGNT_MOCK_MOLLIE_URL, where your client version takes one",
			"Paying: open the payment's _links.checkout, the mock's own page, and pick the outcome, as Mollie's test mode checkout does",
		},
		Webhooks: "A form POST of id=<payment id> and nothing else, as Mollie documents; the app fetches the payment to see what changed. Sent to the webhook named in .agnt.kdl, and only for payments created with a webhookUrl",
		Limits: []string{
			"One-off payments only: recurring and first sequenceType, customers, mandates, orders, captures and payment routes answer 501",
			"No real methods are run: the checkout page sets the outcome (paid, failed, canceled, expired). A payment with no method is paid by creditcard; one given a list of methods is paid by the first",
			"method must be one the create-payment reference lists; iDEAL and Bancontact take EUR only, as their pages say. Other per-method limits (amounts, countries) are not checked",
			"For a creditcard payment set to failed, the documented magic EUR amounts (1001.00 to 1011.00) give their failureReason",
			"Open payments do not expire on their own. Refunds settle 2 seconds after they are made, not two hours",
			"The webhook goes to the URL in .agnt.kdl, whatever webhookUrl the payment names",
		},
	}
}

func (p *mollie) Env() [][2]string { return nil }

// Mollie takes an Idempotency-Key header (the published spec's idempotency-key parameter).
func (p *mollie) Idempotency() *Idempotency {
	return &Idempotency{Header: "Idempotency-Key", Methods: "POST", Save: func(s int) bool { return s < 500 }}
}

// problem is Mollie's error object, served as application/hal+json.
func (p *mollie) problem(status int, title, detail, field string) Reply {
	b := object{"status": status, "title": title, "detail": detail,
		"_links": object{"documentation": object{"href": "https://docs.mollie.com/errors", "type": "text/html"}}}
	if field != "" {
		b["field"] = field
	}
	return Reply{Status: status, Raw: jsonBytes(b), Type: "application/hal+json"}
}

func (p *mollie) invalid(field, detail string) Reply {
	return p.problem(422, "Unprocessable Entity", detail, field)
}

func (p *mollie) Fail(q *Req, why Failure, status int, msg string) Reply {
	switch why {
	case FailUnsupported:
		return p.problem(501, "Not Implemented", msg, "")
	case FailBadBody:
		return p.problem(400, "Bad Request", msg, "")
	case FailInFlight:
		return p.problem(409, "Conflict", "A request with this idempotency key is already being processed.", "")
	case FailFault:
		return p.problem(status, "Service Unavailable", msg, "")
	case FailPro:
		return p.problem(status, "Payment Required", msg, "")
	}
	return p.problem(401, "Unauthorized Request", msg, "")
}

func (p *mollie) Before(q *Req) *Reply {
	key, ok := strings.CutPrefix(q.Header.Get("Authorization"), "Bearer ")
	switch {
	case !ok || key == "":
		r := p.problem(401, "Unauthorized Request", "Missing authentication, or failed to authenticate", "")
		return &r
	case strings.HasPrefix(key, "live_"):
		q.Note("refused: a live Mollie API key")
		r := p.problem(401, "Unauthorized Request", "agnt mock: this is a live Mollie API key. Mocks never accept live keys; use a test key (test_…)", "")
		return &r
	case !strings.HasPrefix(key, "test_"):
		r := p.problem(401, "Unauthorized Request", "Missing authentication, or failed to authenticate. agnt mock: any test key (test_…) works", "")
		return &r
	}
	return nil
}

func (p *mollie) Ops() []Op {
	return []Op{
		{Method: "POST", Path: "/v2/payments", Do: p.create, Note: "One-off payments; the outcome is picked at the checkout page."},
		{Method: "GET", Path: "/v2/payments", Do: p.listPayments, Note: "Newest first; from and limit."},
		{Method: "GET", Path: "/v2/payments/{paymentId}", Do: p.get},
		{Method: "DELETE", Path: "/v2/payments/{paymentId}", Do: p.cancel},
		{Method: "POST", Path: "/v2/payments/{paymentId}/refunds", Do: p.refund, Note: "Settles 2 seconds later."},
		{Method: "GET", Path: "/v2/payments/{paymentId}/refunds", Do: p.listPaymentRefunds},
		{Method: "GET", Path: "/v2/payments/{paymentId}/refunds/{refundId}", Do: p.getRefund},
		{Method: "DELETE", Path: "/v2/payments/{paymentId}/refunds/{refundId}", Do: p.cancelRefund},
		{Method: "GET", Path: "/v2/refunds", Do: p.listRefunds, Note: "Newest first; from and limit."},
		{Method: "GET", Path: "/checkout/{paymentId}", Do: p.checkoutPage, Own: true},
		{Method: "POST", Path: "/checkout/{paymentId}", Do: p.checkoutSet, Own: true},
	}
}

func (p *mollie) ts(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05+00:00") }

func (p *mollie) newID(prefix string) string { return prefix + p.srv.set.ids.str(alnum, 10) }

func (p *mollie) link(path string) object {
	return object{"href": p.srv.URL() + path, "type": "application/hal+json"}
}

var mollieValue = regexp.MustCompile(`^\d+\.\d{2}$`)

func (p *mollie) amount(v any, field string) (object, float64, *Reply) {
	m := asMap(v)
	if m == nil {
		r := p.invalid(field, "The amount is required")
		return nil, 0, &r
	}
	val, cur := str(m["value"]), strings.ToUpper(str(m["currency"]))
	if !mollieValue.MatchString(val) {
		r := p.invalid(field+".value", "The amount contains an invalid value; it must be a string with exactly two decimals, such as \"10.00\"")
		return nil, 0, &r
	}
	if len(cur) != 3 {
		r := p.invalid(field+".currency", "The currency is invalid")
		return nil, 0, &r
	}
	f, _ := strconv.ParseFloat(val, 64)
	if f <= 0 {
		r := p.invalid(field+".value", "The amount must be higher than zero")
		return nil, 0, &r
	}
	return object{"value": val, "currency": cur}, f, nil
}

func mollieMoney(f float64, cur string) object {
	return object{"value": strconv.FormatFloat(f, 'f', 2, 64), "currency": cur}
}

func (p *mollie) create(q *Req) Reply {
	amt, _, bad := p.amount(q.Form["amount"], "amount")
	if bad != nil {
		return *bad
	}
	desc := str(q.Form["description"])
	if desc == "" {
		return p.invalid("description", "The description is required")
	}
	if s := str(q.Form["sequenceType"]); s != "" && s != "oneoff" {
		return p.Fail(q, FailUnsupported, 501, "agnt mock: sequenceType "+clip(s, 20)+" (recurring payments) is not supported by the Mollie mock. Nothing was done")
	}
	for _, k := range []string{"customerId", "mandateId", "routing", "lines", "applicationFee", "captureMode", "orderId"} {
		if q.Form[k] != nil {
			return p.Fail(q, FailUnsupported, 501, "agnt mock: "+k+" is not supported by the Mollie mock. Nothing was done")
		}
	}
	if bad := p.checkMethod(q.Form["method"], str(amt["currency"])); bad != nil {
		return *bad
	}
	redirect := str(q.Form["redirectUrl"])
	if redirect == "" {
		return p.invalid("redirectUrl", "The redirect URL is required")
	}
	if !webURL(redirect) {
		return p.invalid("redirectUrl", "The redirect URL is invalid")
	}
	if c := str(q.Form["cancelUrl"]); c != "" && !webURL(c) {
		return p.invalid("cancelUrl", "The cancel URL is invalid")
	}
	webhook := str(q.Form["webhookUrl"])
	if webhook != "" && webhook != p.srv.cfg.Webhook {
		q.Note("webhookUrl %s is not the webhook named in .agnt.kdl; the mock posts to that one", clip(redact(webhook), 80))
	}
	now := p.srv.set.Now()
	id := p.newID("tr_")
	pay := object{
		"resource": "payment", "id": id, "mode": "test", "createdAt": p.ts(now), "amount": amt, "description": desc,
		"method": q.Form["method"], "metadata": q.Form["metadata"], "status": "open", "isCancelable": true,
		"expiresAt": p.ts(now.Add(15 * time.Minute)), "details": nil, "profileId": p.profile, "sequenceType": "oneoff",
		"redirectUrl": redirect, "cancelUrl": q.Form["cancelUrl"], "webhookUrl": nilIfEmpty(webhook), "locale": q.Form["locale"],
	}
	p.links(pay)
	p.payments[id] = pay
	p.order = append(p.order, id)
	return p.hal(201, pay)
}

// mollieMethods are the method values the published create-payment reference
// lists (docs.mollie.com/reference/create-payment).
var mollieMethods = []string{"alma", "applepay", "bacs", "bancomatpay", "bancontact", "banktransfer", "belfius", "billie", "billink", "bizum", "blik",
	"creditcard", "directdebit", "eps", "giftcard", "ideal", "in3", "kbc", "klarna", "mbway", "mobilepay", "multibanco", "mybank", "paybybank",
	"paypal", "paysafecard", "pointofsale", "przelewy24", "riverty", "satispay", "swish", "trustly", "twint", "vipps", "voucher", "wero"}

// mollieEUROnly are the methods whose Mollie pages list EUR as the only
// currency (docs.mollie.com/docs/ideal, /docs/bancontact).
var mollieEUROnly = []string{"ideal", "bancontact"}

// checkMethod refuses a method Mollie doesn't list, and iDEAL or Bancontact
// in another currency than EUR, loudly.
func (p *mollie) checkMethod(m any, currency string) *Reply {
	var ms []string
	switch v := m.(type) {
	case nil:
		return nil
	case string:
		ms = []string{v}
	case []any:
		for _, x := range v {
			ms = append(ms, str(x))
		}
	default:
		r := p.invalid("method", "The method must be a string or a list of strings")
		return &r
	}
	for _, x := range ms {
		if !slices.Contains(mollieMethods, x) {
			r := p.invalid("method", "The payment method "+clip(x, 30)+" is invalid")
			return &r
		}
		if slices.Contains(mollieEUROnly, x) && currency != "EUR" {
			r := p.invalid("method", "agnt mock: "+x+" takes EUR only, as its Mollie page lists; this payment is in "+clip(currency, 5))
			return &r
		}
	}
	return nil
}

// webURL accepts only http and https URLs, so a page link cannot run script.
func webURL(s string) bool {
	u, err := url.Parse(s)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Host != ""
}

// links sets _links for the payment's current state.
func (p *mollie) links(pay object) {
	id := str(pay["id"])
	l := object{"self": p.link("/v2/payments/" + id),
		"documentation": object{"href": "https://docs.mollie.com/reference/get-payment", "type": "text/html"}}
	if pay["status"] == "open" {
		l["checkout"] = object{"href": p.srv.URL() + "/checkout/" + id, "type": "text/html"}
	}
	if len(asList(pay["_refunds"])) > 0 {
		l["refunds"] = p.link("/v2/payments/" + id + "/refunds")
	}
	pay["_links"] = l
}

// out is a payment as sent: the mock's own keys (starting with "_" but not
// "_links") are left out.
func mollieOut(o object) object {
	c := object{}
	for k, v := range o {
		if !strings.HasPrefix(k, "_") || k == "_links" || k == "_embedded" {
			c[k] = v
		}
	}
	return c
}

func (p *mollie) find(q *Req) (object, *Reply) {
	id := q.Path["paymentId"]
	pay := p.payments[id]
	if pay == nil {
		r := p.problem(404, "Not Found", "No payment exists with token "+clip(redact(id), 40)+".", "")
		return nil, &r
	}
	return pay, nil
}

func (p *mollie) hal(status int, o object) Reply {
	return Reply{Status: status, Raw: jsonBytes(mollieOut(o)), Type: "application/hal+json"}
}

func (p *mollie) get(q *Req) Reply {
	pay, bad := p.find(q)
	if bad != nil {
		return *bad
	}
	return p.hal(200, pay)
}

func (p *mollie) cancel(q *Req) Reply {
	pay, bad := p.find(q)
	if bad != nil {
		return *bad
	}
	if pay["status"] != "open" {
		return p.invalid("", "The payment cannot be canceled from status "+str(pay["status"]))
	}
	p.settle(pay, "canceled")
	return p.hal(200, pay)
}

// listOf builds Mollie's list response: count, _embedded and _links, newest
// first, starting at the id in from.
func (p *mollie) listOf(q *Req, kind, path string, ids []string, get func(string) object) Reply {
	limit := int(toInt(jsonNumber(q.Query.Get("limit"))))
	if limit <= 0 || limit > 250 {
		limit = 50
	}
	from := q.Query.Get("from")
	started := from == ""
	var items []any
	next := ""
	for _, id := range slices.Backward(ids) {
		if !started {
			started = id == from
			if !started {
				continue
			}
		}
		o := get(id)
		if o == nil {
			continue
		}
		if len(items) == limit {
			next = id
			break
		}
		items = append(items, mollieOut(o))
	}
	if items == nil {
		items = []any{}
	}
	links := object{"self": p.link(path + "?limit=" + strconv.Itoa(limit)), "previous": nil, "next": nil,
		"documentation": object{"href": "https://docs.mollie.com/reference/list-" + kind, "type": "text/html"}}
	if next != "" {
		links["next"] = p.link(path + "?from=" + url.QueryEscape(next) + "&limit=" + strconv.Itoa(limit))
	}
	return Reply{Status: 200, Raw: jsonBytes(object{"count": len(items), "_embedded": object{kind: items}, "_links": links}), Type: "application/hal+json"}
}

func (p *mollie) listPayments(q *Req) Reply {
	return p.listOf(q, "payments", "/v2/payments", p.order, func(id string) object { return p.payments[id] })
}

// mollieMagic is the documented test table: a creditcard payment forced to
// failed with this EUR amount reports this failureReason.
var mollieMagic = map[string]string{
	"1001.00": "invalid_card_number", "1002.00": "invalid_cvv", "1003.00": "invalid_card_holder_name", "1004.00": "card_expired",
	"1005.00": "invalid_card_type", "1006.00": "refused_by_issuer", "1007.00": "insufficient_funds", "1008.00": "inactive_card",
	"1009.00": "possible_fraud", "1010.00": "authentication_failed", "1011.00": "card_declined",
}

// settle moves an open payment to a final status and calls the webhook.
func (p *mollie) settle(pay object, status string) {
	now := p.ts(p.srv.set.Now())
	if l, ok := pay["method"].([]any); ok && (status == "paid" || status == "failed") {
		pay["method"] = l[0] // a list limits the choice; the customer used the first
	}
	if pay["method"] == nil && (status == "paid" || status == "failed") {
		pay["method"] = "creditcard"
	}
	pay["status"] = status
	delete(pay, "isCancelable")
	delete(pay, "expiresAt")
	amt := asMap(pay["amount"])
	switch status {
	case "paid":
		pay["paidAt"] = now
		pay["amountRefunded"] = object{"value": "0.00", "currency": amt["currency"]}
		pay["amountRemaining"] = amt
	case "failed":
		pay["failedAt"] = now
		if r := mollieMagic[str(amt["value"])]; r != "" && amt["currency"] == "EUR" && pay["method"] == "creditcard" {
			pay["details"] = object{"failureReason": r}
		}
	case "canceled":
		pay["canceledAt"] = now
	case "expired":
		pay["expiredAt"] = now
	}
	p.links(pay)
	p.call(pay)
}

// call is Mollie's webhook: id=<payment id>, nothing else, no signature.
func (p *mollie) call(pay object) {
	if pay["webhookUrl"] == nil {
		return
	}
	id := str(pay["id"])
	p.srv.set.hooks.Emit(&Event{ID: id + "@" + strconv.FormatUint(p.srv.set.ids.next(), 36), Service: p.srv.cfg.Name, Type: "payment " + str(pay["status"]),
		URL: p.srv.cfg.Webhook, Body: []byte(url.Values{"id": {id}}.Encode()), CType: "application/x-www-form-urlencoded",
		Sign: func([]byte, time.Time) map[string]string { return nil }})
}

func (p *mollie) refund(q *Req) Reply {
	pay, bad := p.find(q)
	if bad != nil {
		return *bad
	}
	amt, f, bad := p.amount(q.Form["amount"], "amount")
	if bad != nil {
		return *bad
	}
	if pay["status"] != "paid" {
		return p.invalid("", "The payment is not refundable: its status is "+str(pay["status"]))
	}
	paid := asMap(pay["amount"])
	if amt["currency"] != paid["currency"] {
		return p.invalid("amount.currency", "The refund currency must match the payment's currency")
	}
	left, _ := strconv.ParseFloat(str(dig(pay, "amountRemaining", "value")), 64)
	if f > left+0.0001 {
		return p.invalid("amount", fmt.Sprintf("The amount is higher than the amount remaining (%.2f %s)", left, paid["currency"]))
	}
	done, _ := strconv.ParseFloat(str(dig(pay, "amountRefunded", "value")), 64)
	pay["amountRefunded"] = mollieMoney(done+f, str(paid["currency"]))
	pay["amountRemaining"] = mollieMoney(left-f, str(paid["currency"]))
	pid, id := str(pay["id"]), p.newID("re_")
	r := object{"resource": "refund", "id": id, "mode": "test", "description": str(q.Form["description"]), "amount": amt, "metadata": q.Form["metadata"],
		"paymentId": pid, "status": "pending", "createdAt": p.ts(p.srv.set.Now()),
		"_links": object{"self": p.link("/v2/payments/" + pid + "/refunds/" + id), "payment": p.link("/v2/payments/" + pid),
			"documentation": object{"href": "https://docs.mollie.com/reference/create-refund", "type": "text/html"}}}
	p.refunds[id] = r
	p.rorder = append(p.rorder, id)
	pay["_refunds"] = append(asList(pay["_refunds"]), id)
	p.links(pay)
	p.srv.after(asyncDelay, func() {
		if r["status"] == "pending" {
			r["status"] = "refunded"
			p.call(pay)
		}
	})
	return p.hal(201, r)
}

func (p *mollie) findRefund(q *Req) (object, *Reply) {
	pay, bad := p.find(q)
	if bad != nil {
		return nil, bad
	}
	id := q.Path["refundId"]
	r := p.refunds[id]
	if r == nil || r["paymentId"] != pay["id"] {
		e := p.problem(404, "Not Found", "No refund exists with token "+clip(redact(id), 40)+".", "")
		return nil, &e
	}
	return r, nil
}

func (p *mollie) getRefund(q *Req) Reply {
	r, bad := p.findRefund(q)
	if bad != nil {
		return *bad
	}
	return p.hal(200, r)
}

func (p *mollie) cancelRefund(q *Req) Reply {
	r, bad := p.findRefund(q)
	if bad != nil {
		return *bad
	}
	if r["status"] != "queued" && r["status"] != "pending" {
		return p.invalid("", "The refund cannot be canceled from status "+str(r["status"]))
	}
	r["status"] = "canceled"
	pay := p.payments[str(r["paymentId"])]
	cur := str(dig(pay, "amount", "currency"))
	f, _ := strconv.ParseFloat(str(dig(r, "amount", "value")), 64)
	done, _ := strconv.ParseFloat(str(dig(pay, "amountRefunded", "value")), 64)
	left, _ := strconv.ParseFloat(str(dig(pay, "amountRemaining", "value")), 64)
	pay["amountRefunded"], pay["amountRemaining"] = mollieMoney(done-f, cur), mollieMoney(left+f, cur)
	return Reply{Status: 204}
}

func (p *mollie) listPaymentRefunds(q *Req) Reply {
	pay, bad := p.find(q)
	if bad != nil {
		return *bad
	}
	var ids []string
	for _, id := range asList(pay["_refunds"]) {
		ids = append(ids, str(id))
	}
	return p.listOf(q, "refunds", "/v2/payments/"+str(pay["id"])+"/refunds", ids, func(id string) object { return p.refunds[id] })
}

func (p *mollie) listRefunds(q *Req) Reply {
	return p.listOf(q, "refunds", "/v2/refunds", p.rorder, func(id string) object { return p.refunds[id] })
}

var mollieOutcomes = []string{"paid", "failed", "canceled", "expired"}

func (p *mollie) page(status int, title, body string) Reply {
	doc := `<!doctype html><html><head><meta charset="utf-8"><title>` + html.EscapeString(title) + ` (agnt mock checkout, not Mollie)</title>
<style>body{font:16px system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem}button{display:block;width:100%;margin:.4rem 0;padding:.7rem;font:inherit;text-align:left}.note{color:#555;font-size:.9rem}</style></head>
<body><p class="note">agnt mock checkout, not Mollie. Pick the payment's outcome, as in Mollie's test mode. No card details are asked for.</p>` + body + `</body></html>`
	return Reply{Status: status, Raw: []byte(doc), Type: "text/html; charset=utf-8"}
}

func (p *mollie) checkoutPage(q *Req) Reply {
	pay := p.payments[q.Path["paymentId"]]
	if pay == nil {
		return p.page(404, "Not found", "<h1>No such payment</h1>")
	}
	if pay["status"] != "open" {
		return p.page(409, "Not open", "<h1>This payment is "+html.EscapeString(str(pay["status"]))+"</h1>")
	}
	var b strings.Builder
	fmt.Fprintf(&b, "<h1>%s</h1><p>%s %s</p><form method=post>", html.EscapeString(str(pay["description"])),
		html.EscapeString(str(dig(pay, "amount", "value"))), html.EscapeString(str(dig(pay, "amount", "currency"))))
	for _, s := range mollieOutcomes {
		fmt.Fprintf(&b, `<button name=status value="%s">%s</button>`, s, html.EscapeString(strings.ToUpper(s[:1])+s[1:]))
	}
	b.WriteString("</form>")
	return p.page(200, "Checkout", b.String())
}

func (p *mollie) checkoutSet(q *Req) Reply {
	pay := p.payments[q.Path["paymentId"]]
	if pay == nil {
		return p.page(404, "Not found", "<h1>No such payment</h1>")
	}
	if pay["status"] != "open" {
		return p.page(409, "Not open", "<h1>This payment is "+html.EscapeString(str(pay["status"]))+"</h1>")
	}
	s := str(q.Form["status"])
	if !slices.Contains(mollieOutcomes, s) {
		return p.page(400, "Pick an outcome", "<h1>Pick one of: paid, failed, canceled, expired</h1>")
	}
	p.settle(pay, s)
	back := str(pay["redirectUrl"])
	if s == "canceled" && pay["cancelUrl"] != nil {
		back = str(pay["cancelUrl"])
	}
	return p.page(200, "Done", "<h1>Payment "+html.EscapeString(s)+"</h1><p><a href=\""+html.EscapeString(back)+"\">Back to the shop</a></p>")
}
