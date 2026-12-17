package mocks

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"html"
	"maps"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Paddle Billing: products, prices, customers, transactions and refund
// adjustments, built from Paddle's published OpenAPI description
// (github.com/PaddleHQ/paddle-openapi) and developer.paddle.com: API keys,
// errors, Paddle IDs, test cards and webhook signature verification.
//
// Paddle's API never takes card details: a customer pays a transaction in
// Paddle Checkout. The mock's stand-in is a page at the transaction's
// checkout.url where the published sandbox test cards can be picked.

func init() { builders["paddle"] = newPaddle }

type paddle struct {
	srv      *Server
	ents     map[string]object // every entity, by Paddle ID
	order    []string          // ids, oldest first
	secret   string
	seq      uint64 // makes ids sort by creation; never reset, so ids stay unique
	last     time.Time
	subs     map[string]*pdSub
	settings pdSettings
	credits  map[pdAccount]int64
}

func newPaddle(srv *Server) Provider {
	p := &paddle{srv: srv, secret: "pdl_ntfset_" + stableSecret(srv, "")}
	p.Reset()
	return p
}

func (p *paddle) Reset() {
	p.ents, p.order = map[string]object{}, nil
	p.last = time.Time{}
	p.subs = make(map[string]*pdSub)
	p.credits = make(map[pdAccount]int64)
	p.settings = pdSettings{"0", "external", "cancel"}
}

func (p *paddle) Info() Info {
	return Info{
		Name: "paddle", Title: "Paddle Billing", Kind: "payments", Pro: true,
		Override: []string{
			`Advance the shared clock with advance_time {"by":"3d"} or {"by":3600} (seconds). Configure Paddle with settings {"tax_rate":"0.2","account_tax_mode":"external","dunning_end":"pause"} (internal or external, cancel, pause or stay)`,
			"In .agnt/mocks/app.json map checkout, order_id, order (field, values, total, fulfilled), complete and refund. For subscriptions map subscribe, account_id, account (field, values, fulfilled, access, total, plan and optional values.upgraded), upgrade, cancel, pause and resume. Set wait_seconds for delayed readings",
			"REST calls you write yourself: use AGNT_MOCK_PADDLE_URL in place of https://sandbox-api.paddle.com, with a sandbox API key (pdl_sdbx_apikey_…)",
			"A Paddle SDK: pass AGNT_MOCK_PADDLE_URL as the client's base URL, where your SDK version takes one",
			"Paying: open the transaction's checkout.url, the mock's own page, and pick one of Paddle's published sandbox test cards. Paddle.js is not stood in for",
		},
		Webhooks: "Paddle-Signature: ts=<unix time>;h1=<hex HMAC-SHA256 of \"ts:raw body\">, keyed with the secret in AGNT_MOCK_PADDLE_WEBHOOK_SECRET",
		Limits: []string{
			"Single reads and writes reject query parameters including include with 501. Timestamps use six fractional digits.",
			"Paddle’s provision-access-webhooks guide says “Resumed subscriptions go straight back to `active` (or `past_due`)”. Immediate pauses cancel overdue automatic renewals. For debts still outstanding on resume the mock restarts dunning from day zero.",
			"Catalog prices and automatic collection only. Trials, discounts, invoices, non-catalog items, item changes while paused, changes of currency or billing cycle and the customer portal answer 501",
			"Tax uses agnt's test rate (settings.tax_rate, decimal 0 to 1, default 0), never local rates. account_tax_mode defaults to external. Location pricing answers 501. Tax and minute proration round half-up per line. Fees and earnings are null",
			"Up to 100 items, 10^13 minor units per line before tax, 1000 deferred lines and cycles up to 100 years. Calendar renewals clamp to month end and return to the anchor day. Billing uses UTC seconds",
			"A customer makes a transaction ready. Checkout creates missing subscription addresses using US postal code 10021 from the OpenAPI example. Supplied address and business IDs are passed through without lookup. Payment completes in the same step. The 3DS card skips the challenge. 4000002760003184 declines every subsequent automatic charge, including retries",
			"The mock sends no dunning email. Dunning retries on days 1, 3, 5, 7, 14, 21 and 28 up to the window end. If the cutoff has passed or is now, the end action runs immediately. settings.dunning_end defaults to cancel. Dunning leaves unpaid transactions past_due even on pause or cancellation. Stay continues renewals. Updating the card pays other outstanding transactions immediately",
			"A specified pause policy carries over unless overridden on resume. Resume charges use subscription_recurring. Recovery emits subscription.updated. Immediate changes use the renewal payment sequence. Successful prevent_change emits subscription.updated just after transaction.paid. Scheduling failures on requests return 503. Failed prevent_change transactions are canceled, apply_change enters dunning. Where the references give no subscription error code the mock uses 400 invalid_field",
			"Proration uses the remaining minutes, rounded to the nearest minute, divided by period minutes and negative quantities for old items, with no separate credit adjustments (empty preview adjustments). Credit results show an unsigned amount with action credit. Net credits carry by customer and currency, applied at billing or checkout. Deferred lines use the tax setting when billed. Pausing forgives a net deferred credit. Full next period adds full changes at renewal. Full immediate charges increases only. Unbilled units have no credit. Reductions remove unbilled units first, then the last billed units. Credits use billed tax and the unused fraction of the billed minutes. Duplicate recurring prices answer 501. Deferred replacements drop superseded unbilled quantities. Deferred preview summaries show the net pending changes. Full deferred credits use rate 1. Refunds allocate the collected grand total across positive lines proportionally, rounding cumulative shares half-up. A zero collection has an empty full refund",
			"Refund amounts must include tax. Refund adjustments are approved after 2 seconds except when refund-fails-later forces rejection. Partial refunds allocate tax proportionally with cumulative half-up rounding",
			"Webhooks require HTTP 200 within five seconds. Sandbox attempts at 0s, 20s and about 1m 3s are compressed to waits of 1s and 5s after failures",
			"Paddle.js and its browser events (checkout.completed) are not stood in for: fulfil from transaction.completed or an API read, as Paddle recommends, and the return-unpaid playbook checks that",
		},
	}
}

func (p *paddle) Env() [][2]string {
	return [][2]string{{envName(p.srv.cfg.Name) + "_WEBHOOK_SECRET", p.secret}}
}

func (p *paddle) Idempotency() *Idempotency { return nil }

func (p *paddle) meta() object { return object{"request_id": p.srv.set.ids.uuid()} }

// fail is Paddle's error object. group is the docs folder for the code.
func (p *paddle) fail(status int, group, code, detail string, fields ...object) Reply {
	e := object{"type": "request_error", "code": code, "detail": detail, "documentation_url": "https://developer.paddle.com/errors/" + group + "/" + code}
	if status >= 500 {
		e["type"] = "api_error"
	}
	if len(fields) > 0 {
		l := make([]any, len(fields))
		for i, f := range fields {
			l[i] = f
		}
		e["errors"] = l
	}
	return Reply{Status: status, Body: object{"error": e, "meta": p.meta()}}
}

func (p *paddle) invalid(field, msg string) Reply {
	return p.fail(400, "shared", "invalid_field", "Request doesn't pass validation.", object{"field": field, "message": msg})
}

func (p *paddle) Fail(q *Req, why Failure, status int, msg string) Reply {
	switch why {
	case FailUnsupported:
		return p.fail(501, "shared", "not_implemented", msg)
	case FailBadBody:
		return p.fail(400, "shared", "bad_request", msg)
	case FailFault:
		return p.fail(status, "shared", "internal_error", msg)
	case FailPro:
		return p.fail(status, "shared", "forbidden", msg)
	}
	return p.fail(403, "shared", "forbidden", msg)
}

func (p *paddle) Before(q *Req) *Reply {
	auth := q.Header.Get("Authorization")
	key, ok := strings.CutPrefix(auth, "Bearer ")
	switch {
	case auth == "":
		r := p.fail(403, "shared", "authentication_missing", "Authentication header missing.")
		return &r
	case !ok || key == "":
		r := p.fail(403, "shared", "authentication_malformed", "Authentication header is malformed.")
		return &r
	case strings.HasPrefix(key, "pdl_live_"):
		q.Note("refused: a live Paddle API key")
		r := p.fail(403, "shared", "invalid_token", "agnt mock: this is a live Paddle API key. Mocks never accept live keys; use a sandbox key (pdl_sdbx_apikey_…)")
		return &r
	case !strings.HasPrefix(key, "pdl_sdbx_"):
		r := p.fail(403, "shared", "invalid_token", "Invalid or revoked API key. agnt mock: any sandbox key (pdl_sdbx_apikey_…) works")
		return &r
	}
	if len(q.Query) > 0 && (q.Method != "GET" || strings.Contains(strings.Trim(q.URL.Path, "/"), "/")) {
		bad := p.Fail(q, FailUnsupported, 501, "unsupported Paddle query parameters")
		return &bad
	}
	return nil
}

func (p *paddle) Ops() []Op {
	return []Op{
		{Method: "POST", Path: "/products", Do: p.createProduct},
		{Method: "GET", Path: "/products", Do: p.list("pro_", nil)},
		{Method: "GET", Path: "/products/{product_id}", Do: p.get("product_id", "Product")},
		{Method: "POST", Path: "/prices", Do: p.createPrice},
		{Method: "GET", Path: "/prices", Do: p.list("pri_", []string{"product_id"})},
		{Method: "GET", Path: "/prices/{price_id}", Do: p.get("price_id", "Price")},
		{Method: "POST", Path: "/customers", Do: p.createCustomer},
		{Method: "GET", Path: "/customers", Do: p.list("ctm_", []string{"email"})},
		{Method: "GET", Path: "/customers/{customer_id}", Do: p.get("customer_id", "Customer")},
		{Method: "POST", Path: "/transactions", Do: p.createTxn, Note: "Catalog prices; automatic collection."},
		{Method: "GET", Path: "/transactions", Do: p.list("txn_", []string{"customer_id", "status", "subscription_id"})},
		{Method: "GET", Path: "/transactions/{transaction_id}", Do: p.get("transaction_id", "Transaction")},
		{Method: "GET", Path: "/subscriptions", Do: p.list("sub_", []string{"customer_id", "status"})},
		{Method: "GET", Path: "/subscriptions/{subscription_id}", Do: p.get("subscription_id", "Subscription")},
		{Method: "PATCH", Path: "/subscriptions/{subscription_id}", Do: p.updateSub(false)},
		{Method: "PATCH", Path: "/subscriptions/{subscription_id}/preview", Do: p.updateSub(true)},
		{Method: "POST", Path: "/subscriptions/{subscription_id}/pause", Do: p.changeSub("pause")},
		{Method: "POST", Path: "/subscriptions/{subscription_id}/resume", Do: p.changeSub("resume")},
		{Method: "POST", Path: "/subscriptions/{subscription_id}/cancel", Do: p.changeSub("cancel")},
		{Method: "GET", Path: "/subscriptions/{subscription_id}/update-payment-method-transaction", Do: p.paymentTxn},
		{Method: "GET", Path: "/portal/{subscription_id}", Own: true, Do: func(*Req) Reply {
			return Reply{Status: 501, Type: "text/plain", Raw: []byte("The customer portal is not stood in for by the Paddle mock.")}
		}},
		{Method: "POST", Path: "/adjustments", Do: p.createAdjustment, Note: "Refunds only; reviewed 2 seconds later."},
		{Method: "GET", Path: "/adjustments", Do: p.list("adj_", []string{"transaction_id", "status"})},
		{Method: "GET", Path: "/checkout/{transaction_id}", Do: p.checkoutPage, Own: true},
		{Method: "POST", Path: "/checkout/{transaction_id}", Do: p.checkoutPay, Own: true},
	}
}

// now is the time in Paddle's format. It never repeats or goes back, so
// events made in one call still order by occurred_at, as Paddle tells apps
// to rely on.
func (p *paddle) now() string {
	t := p.srv.set.Now().UTC().Truncate(time.Microsecond)
	if !t.After(p.last) {
		t = p.last.Add(time.Microsecond)
	}
	p.last = t
	return pdTimestamp(t)
}

// id is a Paddle ID: a prefix and 26 lowercase alphanumerics, sortable by
// creation as Paddle documents.
func (p *paddle) id(prefix string) string {
	p.seq++
	seq := strconv.FormatUint(p.seq%3656158440062976, 36) // 36^10: ten base-36 digits
	return prefix + strings.Repeat("0", 10-min(10, len(seq))) + seq + p.srv.set.ids.str("abcdefghijklmnopqrstuvwxyz0123456789", 16)
}

func (p *paddle) keep(o object) object {
	p.ents[str(o["id"])] = o
	p.order = append(p.order, str(o["id"]))
	return o
}

func (p *paddle) done(status int, o object) Reply {
	return Reply{Status: status, Body: object{"data": o, "meta": p.meta()}}
}

func (p *paddle) get(param, kind string) func(q *Req) Reply {
	return func(q *Req) Reply {
		id := q.Path[param]
		o := p.ents[id]
		if o == nil || !strings.HasPrefix(id, prefixOf(kind)) {
			return p.fail(404, "shared", "not_found", kind+" "+clip(redact(id), 60)+" not found.")
		}
		return p.done(200, o)
	}
}

func prefixOf(kind string) string {
	return map[string]string{"Product": "pro_", "Price": "pri_", "Customer": "ctm_", "Transaction": "txn_", "Subscription": "sub_"}[kind]
}

// list is a list endpoint: filters are exact matches on top-level fields
// (comma-separated values), paged by per_page and after.
func (p *paddle) list(prefix string, filters []string) func(q *Req) Reply {
	return func(q *Req) Reply {
		for key, values := range q.Query {
			if len(values) != 1 || key != "per_page" && key != "after" && !slices.Contains(filters, key) {
				return p.Fail(q, FailUnsupported, 501, "unsupported query parameter "+clip(key, 80))
			}
		}
		per := int(toInt(jsonNumber(q.Query.Get("per_page"))))
		if per <= 0 || per > 200 {
			per = 50
		}
		after := q.Query.Get("after")
		var hits []any
		for _, id := range p.order {
			if !strings.HasPrefix(id, prefix) || (after != "" && id <= after) {
				continue
			}
			o := p.ents[id]
			ok := true
			for _, f := range filters {
				if v := q.Query.Get(f); v != "" && !slices.Contains(strings.Split(v, ","), str(o[f])) {
					ok = false
				}
			}
			if ok {
				hits = append(hits, o)
			}
		}
		total := len(hits)
		more := total > per
		if more {
			hits = hits[:per]
		}
		data := []any{}
		data = append(data, hits...)
		next := p.srv.URL() + q.URL.Path + "?per_page=" + strconv.Itoa(per)
		for _, f := range filters {
			if v := q.Query.Get(f); v != "" {
				next += "&" + f + "=" + url.QueryEscape(v)
			}
		}
		if len(data) > 0 {
			next += "&after=" + str(asMap(data[len(data)-1])["id"])
		}
		m := p.meta()
		m["pagination"] = object{"per_page": per, "next": next, "has_more": more, "estimated_total": total}
		return Reply{Status: 200, Body: object{"data": data, "meta": m}}
	}
}

var paddleTaxCategories = []string{"digital-goods", "ebooks", "implementation-services", "professional-services", "saas", "software-programming-services", "standard", "training-services", "website-hosting"}

func (p *paddle) createProduct(q *Req) Reply {
	if bad := p.fields(q, "name", "description", "type", "tax_category", "image_url", "custom_data"); bad.Status != 0 {
		return bad
	}
	name := str(q.Form["name"])
	if name == "" {
		return p.invalid("name", "must be provided as part of the request")
	}
	tc := str(q.Form["tax_category"])
	if !slices.Contains(paddleTaxCategories, tc) {
		return p.invalid("tax_category", "must be one of "+strings.Join(paddleTaxCategories, ", "))
	}
	now := p.now()
	o := object{"id": p.id("pro_"), "name": name, "description": q.Form["description"], "type": orDefault(str(q.Form["type"]), "standard"),
		"tax_category": tc, "image_url": q.Form["image_url"], "custom_data": q.Form["custom_data"], "status": "active", "import_meta": nil, "created_at": now, "updated_at": now}
	p.keep(o)
	p.emit("product.created", o)
	return p.done(201, o)
}

func (p *paddle) createPrice(q *Req) Reply {
	if bad := p.checkPrice(q); bad.Status != 0 {
		return bad
	}
	if str(q.Form["description"]) == "" {
		return p.invalid("description", "must be provided as part of the request")
	}
	prod := str(q.Form["product_id"])
	if p.ents[prod] == nil || !strings.HasPrefix(prod, "pro_") {
		return p.fail(404, "shared", "not_found", "Product "+clip(redact(prod), 60)+" not found.")
	}
	up := asMap(q.Form["unit_price"])
	amt, cur := str(up["amount"]), strings.ToUpper(str(up["currency_code"]))
	if _, err := strconv.ParseUint(amt, 10, 63); err != nil || amt == "" {
		return p.invalid("unit_price.amount", "must be a string of digits, in the lowest denomination of the currency")
	}
	if len(cur) != 3 {
		return p.invalid("unit_price.currency_code", "must be a supported three-letter currency code")
	}
	qty := asMap(q.Form["quantity"])
	if qty == nil {
		qty = object{"minimum": 1, "maximum": 100}
	}
	now := p.now()
	o := object{"id": p.id("pri_"), "product_id": prod, "description": q.Form["description"], "type": orDefault(str(q.Form["type"]), "standard"),
		"name": q.Form["name"], "billing_cycle": q.Form["billing_cycle"], "trial_period": q.Form["trial_period"], "tax_mode": orDefault(str(q.Form["tax_mode"]), "account_setting"),
		"unit_price": object{"amount": amt, "currency_code": cur}, "unit_price_overrides": []any{}, "quantity": qty, "status": "active",
		"custom_data": q.Form["custom_data"], "import_meta": nil, "created_at": now, "updated_at": now}
	p.keep(o)
	p.emit("price.created", o)
	return p.done(201, o)
}

func (p *paddle) createCustomer(q *Req) Reply {
	if bad := p.fields(q, "email", "name"); bad.Status != 0 {
		return bad
	}
	email := str(q.Form["email"])
	if !validAddr(email) {
		return p.invalid("email", "must be a valid email address")
	}
	if c := p.customerByEmail(email); c != nil {
		// developer.paddle.com/errors/customers/customer_already_exists
		return p.fail(409, "customers", "customer_already_exists", "Customer email conflicts with existing customer ID "+str(c["id"])+".")
	}
	return p.done(201, p.customer(email, q.Form["name"]))
}

// customerByEmail is the customer with this email, if any. Emails compare
// case-insensitively.
func (p *paddle) customerByEmail(email string) object {
	for _, id := range p.order {
		if c := p.ents[id]; strings.HasPrefix(id, "ctm_") && strings.EqualFold(str(c["email"]), email) {
			return c
		}
	}
	return nil
}

func (p *paddle) customer(email string, name any) object {
	now := p.now()
	o := object{"id": p.id("ctm_"), "name": name, "email": email, "marketing_consent": false, "status": "active", "custom_data": nil,
		"locale": "en", "created_at": now, "updated_at": now, "import_meta": nil}
	p.keep(o)
	p.emit("customer.created", o)
	return o
}

func pdMoney(n int64) string { return strconv.FormatInt(n, 10) }

func (p *paddle) createTxn(q *Req) Reply {
	if m := str(q.Form["collection_mode"]); q.Form["collection_mode"] != nil && m != "automatic" {
		return p.Fail(q, FailUnsupported, 501, "agnt mock: collection_mode "+clip(m, 20)+" (invoicing) is not supported by the Paddle mock. Nothing was done")
	}
	if q.Form["discount_id"] != nil || q.Form["discount"] != nil {
		return p.Fail(q, FailUnsupported, 501, "agnt mock: discounts are not supported by the Paddle mock. Nothing was done")
	}
	if bad := p.fields(q, "items", "customer_id", "custom_data", "collection_mode", "discount_id", "discount", "currency_code", "address_id", "business_id"); bad.Status != 0 {
		return bad
	}
	if q.Form["custom_data"] != nil && asMap(q.Form["custom_data"]) == nil {
		return p.invalid("custom_data", "must be an object or null")
	}
	cust := str(q.Form["customer_id"])
	if q.Form["customer_id"] != nil && cust == "" {
		return p.invalid("customer_id", "expected a customer ID")
	}
	if cust != "" && (p.ents[cust] == nil || !strings.HasPrefix(cust, "ctm_")) {
		return p.fail(404, "shared", "not_found", "Customer "+clip(redact(cust), 60)+" not found.")
	}
	items, cur, bad := p.catalogItems(q, nil)
	if bad.Status != 0 {
		return bad
	}
	if requested := q.Form["currency_code"]; requested != nil && requested != cur {
		return p.Fail(q, FailUnsupported, 501, "currency conversion is not supported")
	}
	for field, prefix := range map[string]string{"address_id": "add_", "business_id": "biz_"} {
		if v := q.Form[field]; v != nil && !strings.HasPrefix(str(v), prefix) {
			return p.invalid(field, "expected a Paddle ID with prefix "+prefix)
		}
	}
	t := p.transaction(object{"address_id": q.Form["address_id"], "business_id": q.Form["business_id"], "customer_id": nilIfEmpty(cust), "custom_data": q.Form["custom_data"], "currency_code": cur}, "api", nil, items)
	return p.done(201, t)
}

func nilIfEmpty(s string) any {
	if s == "" {
		return nil
	}
	return s
}

// paddleCards are the sandbox test cards developer.paddle.com publishes
// (concepts/payment-methods/credit-debit-card). decline is the outcome.
type paddleCard struct {
	number, label string
	decline       bool
}

var paddleCards = []paddleCard{
	{"4000056655665556", "Valid Visa debit card", false},
	{"4242424242424242", "Valid card without 3DS", false},
	{"4000003800000446", "Valid card with 3DS (approved without a challenge here)", false},
	{"4000000000000002", "Declined card", true},
	{"4000002760003184", "Initial success, subsequent decline", false},
}

func paddleCardFor(number string) (paddleCard, bool) {
	i := slices.IndexFunc(paddleCards, func(c paddleCard) bool { return c.number == number })
	if i < 0 {
		return paddleCard{}, false
	}
	return paddleCards[i], true
}

func (p *paddle) txnOf(q *Req) object {
	id := q.Path["transaction_id"]
	if !strings.HasPrefix(id, "txn_") {
		return nil
	}
	return p.ents[id]
}

func (p *paddle) page(status int, title, body string) Reply {
	doc := `<!doctype html><html><head><meta charset="utf-8"><title>` + html.EscapeString(title) + ` (agnt mock)</title>
<style>body{font:16px system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem}button{display:block;width:100%;margin:.4rem 0;padding:.7rem;font:inherit;text-align:left}.note{color:#555;font-size:.9rem}</style></head>
<body><p class="note">agnt mock checkout, not Paddle. No card details are entered: pick one of Paddle's published sandbox test cards.</p>` + body + `</body></html>`
	return Reply{Status: status, Raw: []byte(doc), Type: "text/html; charset=utf-8"}
}

func (p *paddle) checkoutPage(q *Req) Reply {
	t := p.txnOf(q)
	if t == nil {
		return p.page(404, "Not found", "<h1>No such transaction</h1>")
	}
	if !p.payable(t) {
		return p.page(409, "Already paid", "<h1>This transaction is "+html.EscapeString(str(t["status"]))+"</h1>")
	}
	var b strings.Builder
	fmt.Fprintf(&b, "<h1>Pay %s %s</h1><form method=post>", html.EscapeString(str(dig(t, "details", "totals", "grand_total"))), html.EscapeString(str(t["currency_code"])))
	if t["customer_id"] == nil {
		b.WriteString(`<label>Email <input name=email type=email value="buyer@example.com" required></label>`)
	}
	for _, c := range paddleCards {
		fmt.Fprintf(&b, `<button name=card value="%s">%s · ending %s</button>`, c.number, html.EscapeString(c.label), c.number[12:])
	}
	b.WriteString("</form>")
	return p.page(200, "Checkout", b.String())
}

func (p *paddle) checkoutPay(q *Req) Reply {
	if len(q.Query) > 0 {
		return p.Fail(q, FailUnsupported, 501, "unsupported checkout query parameters")
	}
	t := p.txnOf(q)
	if t == nil {
		return p.page(404, "Not found", "<h1>No such transaction</h1>")
	}
	if !p.payable(t) {
		return p.page(409, "Already paid", "<h1>This transaction is "+html.EscapeString(str(t["status"]))+"</h1>")
	}
	num := str(q.Form["card"])
	i := slices.IndexFunc(paddleCards, func(c paddleCard) bool { return c.number == num })
	if i < 0 {
		q.Note("checkout card is not one of Paddle's published test cards; refused and not recorded")
		return p.page(400, "Not a test card", "<h1>Only Paddle's published sandbox test cards are accepted</h1>")
	}
	switch p.pay(t, paddleCards[i], str(q.Form["email"])) {
	case payScheduleFailed:
		return p.scheduleFailure()
	case payNeedsEmail:
		return p.page(400, "Email needed", "<h1>Enter a valid email address</h1>")
	case payDeclined:
		q.Note("%s: the published declined card", num)
		return p.page(402, "Declined", "<h1>Payment declined</h1><p>The published declined test card was used. <a href=\"\">Try again</a></p>")
	}
	return p.page(200, "Paid", "<h1>Payment complete</h1><p>Transaction "+html.EscapeString(str(t["id"]))+" is completed.</p>")
}

type payResult int

const (
	payDone payResult = iota
	payDeclined
	payNeedsEmail
	payScheduleFailed
)

// pay is one payment attempt on a draft or ready transaction with a published
// test card: the checkout page's work, and the playbooks' customer. A decline
// leaves the transaction ready to pay again and sends
// transaction.payment_failed; a success sends transaction.paid and then
// transaction.completed.
func (p *paddle) pay(t object, card paddleCard, email string) payResult {
	if !card.decline && t["subscription_id"] == nil && len(pdRecurring(asList(t["items"]))) > 0 && len(p.srv.jobs) >= maxJobs {
		return payScheduleFailed
	}
	if t["customer_id"] == nil {
		if !validAddr(email) {
			return payNeedsEmail
		}
		c := p.customerByEmail(email)
		if c == nil {
			c = p.customer(email, nil)
		}
		t["customer_id"] = c["id"]
	}
	return p.collect(t, card, true, nil)
}

func (p *paddle) collect(t object, card paddleCard, checkout bool, commit func()) payResult {
	wasDue := t["status"] == "past_due"
	if checkout && t["origin"] == "api" {
		p.applyCredit(t, false)
		p.readyRecurring(t)
	}
	now := p.now()
	pay := object{"payment_attempt_id": p.srv.set.ids.uuid(), "stored_payment_method_id": p.srv.set.ids.uuid(), "payment_method_id": p.id("paymtd_"),
		"amount": dig(t, "details", "totals", "grand_total"), "status": "captured", "error_code": nil, "created_at": now, "captured_at": now,
		"method_details": object{"type": "card", "underlying_details": nil, "south_korea_local_card": nil, "paypal": nil,
			"card": object{"type": "visa", "last4": card.number[12:], "expiry_month": 12, "expiry_year": p.srv.set.Now().Year() + 4, "cardholder_name": "agnt mock"}}}
	t["payments"] = append([]any{pay}, asList(t["payments"])...)
	t["updated_at"] = now
	if card.decline && (checkout || pay["amount"] != "0") {
		pay["status"], pay["error_code"], pay["captured_at"] = "error", "declined", nil
		if t["status"] == "draft" {
			t["status"] = "ready"
		}
		p.emit("transaction.payment_failed", t)
		return payDeclined
	}
	if t["origin"] == "api" {
		p.applyCredit(t, true)
	}
	if t["billed_at"] == nil {
		t["billed_at"] = now
	}
	t["status"] = "paid"
	if tot := asMap(dig(t, "details", "totals")); tot != nil {
		tot["balance"] = "0" // nothing is due once the payment is captured
	}
	p.emit("transaction.paid", t)
	if commit != nil {
		commit()
	}
	if t["subscription_id"] == nil {
		if err := p.subscribe(t, card); err != nil {
			return payScheduleFailed
		}
	}
	if t["subscription_id"] != nil {
		t["updated_at"] = p.now()
		p.emit("transaction.updated", t)
	}
	t["status"] = "completed"
	p.emit("transaction.completed", t)
	if wasDue || t["origin"] == "subscription_payment_method_change" {
		p.recoverPayment(t, card, checkout)
	}
	return payDone
}

func (p *paddle) createAdjustment(q *Req) Reply {
	if bad := p.fields(q, "action", "transaction_id", "reason", "tax_mode", "type", "items"); bad.Status != 0 {
		return bad
	}
	if a := str(q.Form["action"]); a != "refund" {
		if a == "" {
			return p.invalid("action", "must be provided as part of the request")
		}
		return p.Fail(q, FailUnsupported, 501, "agnt mock: adjustment action "+clip(a, 30)+" is not supported; the Paddle mock makes refunds only. Nothing was done")
	}
	tid, reason := str(q.Form["transaction_id"]), str(q.Form["reason"])
	if reason == "" {
		return p.invalid("reason", "must be provided as part of the request")
	}
	t := p.ents[tid]
	if t == nil || !strings.HasPrefix(tid, "txn_") {
		return p.fail(404, "shared", "not_found", "Transaction "+clip(redact(tid), 60)+" not found.")
	}
	if t["status"] != "completed" {
		return p.fail(400, "adjustments", "adjustment_transaction_invalid_status_for_refund", "Transaction status isn't supported for refund adjustment. Transaction ID: "+tid+".")
	}
	for _, id := range p.order {
		if a := p.ents[id]; strings.HasPrefix(id, "adj_") && a["transaction_id"] == tid && a["status"] == "pending_approval" {
			return p.fail(400, "adjustments", "adjustment_pending_refund_request", "Can't create further adjustments against this transaction because there's a pending refund request.")
		}
	}
	if q.Form["tax_mode"] != nil && q.Form["tax_mode"] != "internal" {
		return p.Fail(q, FailUnsupported, 501, "refund amounts must include tax")
	}
	lines := pdRefundLines(t)
	remaining := func(itemID string) int64 {
		total, _ := strconv.ParseInt(str(dig(lines[itemID], "totals", "total")), 10, 64)
		for _, id := range p.order {
			a := p.ents[id]
			if !strings.HasPrefix(id, "adj_") || a["transaction_id"] != tid || a["status"] == "rejected" {
				continue
			}
			for _, it := range asList(a["items"]) {
				if asMap(it)["item_id"] == itemID {
					n, _ := strconv.ParseInt(str(asMap(it)["amount"]), 10, 64)
					total -= n
				}
			}
		}
		return total
	}
	typ := orDefault(str(q.Form["type"]), "partial")
	var want []any
	if typ == "full" {
		for _, l := range asList(dig(t, "details", "line_items")) {
			id := str(dig(l, "id"))
			if remaining(id) > 0 {
				want = append(want, object{"item_id": id, "type": "full"})
			}
		}
		if len(want) == 0 && pdAmount(dig(t, "details", "totals", "grand_total")) > 0 {
			return p.fail(400, "adjustments", "adjustment_amount_above_remaining_allowed", "Nothing remains to refund.")
		}
	} else if typ == "partial" {
		want = asList(q.Form["items"])
		if len(want) == 0 {
			return p.invalid("items", "must be provided for a partial adjustment")
		}
	} else {
		return p.invalid("type", "must be full or partial")
	}
	items := []any{}
	var sum, sumTax int64
	asked := map[string]int64{} // earlier entries of this request, per item
	for _, w := range want {
		m := asMap(w)
		iid := str(m["item_id"])
		if lines[iid] == nil {
			return p.fail(400, "adjustments", "adjustment_transaction_item_invalid", "One or more adjustment items can't be processed.")
		}
		left := remaining(iid) - asked[iid]
		amt := left
		if str(m["type"]) != "full" {
			if str(m["type"]) != "partial" {
				return p.Fail(q, FailUnsupported, 501, "agnt mock: adjustment item type "+clip(str(m["type"]), 20)+" is not supported. Nothing was done")
			}
			n, err := strconv.ParseInt(str(m["amount"]), 10, 64)
			if err != nil || n <= 0 {
				return p.invalid("items.amount", "must be a positive string of digits")
			}
			amt = n
		}
		if amt > left || amt <= 0 {
			return p.fail(400, "adjustments", "adjustment_amount_above_remaining_allowed", fmt.Sprintf("Adjustment amount for transaction item exceeds the remaining allowed. Item ID: %s, amount remaining: %d.", iid, left))
		}
		tax := pdRefundTax(lines[iid], left, amt)
		sumTax += tax
		sum += amt
		asked[iid] += amt
		items = append(items, object{"id": p.id("adjitm_"), "item_id": iid, "type": m["type"], "amount": pdMoney(amt), "proration": nil,
			"totals": object{"subtotal": pdMoney(amt - tax), "tax": pdMoney(tax), "total": pdMoney(amt)}})
	}
	now := p.now()
	a := object{"id": p.id("adj_"), "action": "refund", "type": typ, "transaction_id": tid, "subscription_id": t["subscription_id"], "customer_id": t["customer_id"],
		"reason": reason, "credit_applied_to_balance": nil, "currency_code": t["currency_code"], "status": "pending_approval", "items": items,
		"totals":        object{"subtotal": pdMoney(sum - sumTax), "tax": pdMoney(sumTax), "total": pdMoney(sum), "fee": "0", "earnings": nil, "currency_code": t["currency_code"]},
		"payout_totals": nil, "tax_rates_used": []any{object{"tax_rate": asMap(asList(dig(t, "details", "tax_rates_used"))[0])["tax_rate"], "totals": object{"subtotal": pdMoney(sum - sumTax), "tax": pdMoney(sumTax), "total": pdMoney(sum)}}}, "created_at": now, "updated_at": now}
	p.keep(a)
	p.emit("adjustment.created", a)
	p.srv.after(asyncDelay, func() { p.finishAdjustment(a, false) })
	return p.done(201, a)
}

// OpenAPI AdjustmentStatus: a pending refund can be rejected on review.
// Only approval changes the transaction's adjusted totals.
func (p *paddle) finishAdjustment(a object, reject bool) {
	if a["status"] != "pending_approval" {
		return
	}
	a["updated_at"] = p.now()
	if reject {
		a["status"] = "rejected"
	} else {
		a["status"] = "approved"
		t := p.ents[str(a["transaction_id"])]
		sum, sumTax := pdAmount(dig(a, "totals", "total")), pdAmount(dig(a, "totals", "tax"))
		adj := asMap(dig(t, "details", "adjusted_totals"))
		for k, n := range map[string]int64{"subtotal": sum - sumTax, "tax": sumTax, "total": sum, "grand_total": sum, "grand_total_tax": sumTax} {
			adj[k] = pdMoney(pdAmount(adj[k]) - n)
		}
	}
	p.emit("adjustment.updated", a)
}

// emit sends a webhook in Paddle's event shape, signed as Paddle documents
// (developer.paddle.com/webhooks/signature-verification).
func (p *paddle) emit(typ string, data object) {
	// OpenAPI webhooks.subscription.updated and siblings explicitly exclude temporary management links.
	if strings.HasPrefix(typ, "subscription.") {
		data = maps.Clone(data)
		delete(data, "management_urls")
	}
	ev := object{"event_id": p.id("evt_"), "event_type": typ, "occurred_at": p.now(), "notification_id": p.id("ntf_"), "data": data}
	body, _ := json.Marshal(ev)
	p.srv.set.hooks.Emit(&Event{ID: str(ev["event_id"]), Service: p.srv.cfg.Name, Type: typ, URL: p.srv.cfg.Webhook, Body: body, CType: "application/json", AnswerDeadline: 5 * time.Second, SuccessStatus: 200,
		Sign: func(b []byte, at time.Time) map[string]string {
			ts := strconv.FormatInt(at.Unix(), 10)
			return map[string]string{"Paddle-Signature": "ts=" + ts + ";h1=" + paddleSign(p.secret, ts, b)}
		}})
}

func paddleSign(secret, ts string, body []byte) string {
	m := hmac.New(sha256.New, []byte(secret))
	m.Write([]byte(ts + ":"))
	m.Write(body)
	return hex.EncodeToString(m.Sum(nil))
}
