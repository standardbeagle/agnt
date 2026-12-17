package mocks

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"html"
	"math"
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
	srv    *Server
	ents   map[string]object // every entity, by Paddle ID
	order  []string          // ids, oldest first
	secret string
	seq    uint64 // makes ids sort by creation; never reset, so ids stay unique
	last   time.Time
}

func newPaddle(srv *Server) Provider {
	p := &paddle{srv: srv, secret: "pdl_ntfset_" + stableSecret(srv, "")}
	p.Reset()
	return p
}

func (p *paddle) Reset() { p.ents, p.order = map[string]object{}, nil }

func (p *paddle) Info() Info {
	return Info{
		Name: "paddle", Title: "Paddle Billing", Kind: "payments", Pro: true,
		Override: []string{
			"REST calls you write yourself: use AGNT_MOCK_PADDLE_URL in place of https://sandbox-api.paddle.com, with a sandbox API key (pdl_sdbx_apikey_…)",
			"A Paddle SDK: pass AGNT_MOCK_PADDLE_URL as the client's base URL, where your SDK version takes one",
			"Paying: open the transaction's checkout.url, the mock's own page, and pick one of Paddle's published sandbox test cards. Paddle.js is not stood in for",
		},
		Webhooks: "Paddle-Signature: ts=<unix time>;h1=<hex HMAC-SHA256 of \"ts:raw body\">, keyed with the secret in AGNT_MOCK_PADDLE_WEBHOOK_SECRET",
		Limits: []string{
			"Catalog prices only, one-time: a recurring price or a non-catalog item answers 501, as do manual (invoice) collection, subscriptions and discounts",
			"No tax: tax is 0, total equals subtotal, and fees and earnings are null",
			"A transaction is ready when it has a customer and draft otherwise; either can be paid at its checkout.url. A paid transaction is completed at once",
			"The card with 3D Secure is approved without a challenge; the 'initial success, subsequent decline' card succeeds, since there are no renewals",
			"Refund adjustments only. They are approved 2 seconds after they are made",
			"A webhook the app refuses or doesn't answer is tried 3 times in all, as Paddle's sandbox does (developer.paddle.com/webhooks/respond-to-webhooks), but 1 and 5 seconds apart instead of within about two minutes. Live accounts retry up to 60 times over about two days",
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
		{Method: "POST", Path: "/transactions", Do: p.createTxn, Note: "Catalog one-time prices; automatic collection."},
		{Method: "GET", Path: "/transactions", Do: p.list("txn_", []string{"customer_id", "status"})},
		{Method: "GET", Path: "/transactions/{transaction_id}", Do: p.get("transaction_id", "Transaction")},
		{Method: "POST", Path: "/adjustments", Do: p.createAdjustment, Note: "Refunds only; approved 2 seconds later."},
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
	return t.Format("2006-01-02T15:04:05.000000Z")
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
	return map[string]string{"Product": "pro_", "Price": "pri_", "Customer": "ctm_", "Transaction": "txn_"}[kind]
}

// list is a list endpoint: filters are exact matches on top-level fields
// (comma-separated values), paged by per_page and after.
func (p *paddle) list(prefix string, filters []string) func(q *Req) Reply {
	return func(q *Req) Reply {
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
	if m := str(q.Form["collection_mode"]); m != "" && m != "automatic" {
		return p.Fail(q, FailUnsupported, 501, "agnt mock: collection_mode "+clip(m, 20)+" (invoicing) is not supported by the Paddle mock. Nothing was done")
	}
	if q.Form["discount_id"] != nil || q.Form["discount"] != nil {
		return p.Fail(q, FailUnsupported, 501, "agnt mock: discounts are not supported by the Paddle mock. Nothing was done")
	}
	items := asList(q.Form["items"])
	if len(items) == 0 {
		return p.invalid("items", "must be provided as part of the request")
	}
	cust := str(q.Form["customer_id"])
	if cust != "" && (p.ents[cust] == nil || !strings.HasPrefix(cust, "ctm_")) {
		return p.fail(404, "shared", "not_found", "Customer "+clip(redact(cust), 60)+" not found.")
	}
	var lines, txItems []any
	cur, sub := "", int64(0)
	for i, it := range items {
		m := asMap(it)
		if m["price"] != nil {
			return p.Fail(q, FailUnsupported, 501, "agnt mock: non-catalog items (a price object in place of price_id) are not supported. Nothing was done")
		}
		pid := str(m["price_id"])
		pr := p.ents[pid]
		if pr == nil || !strings.HasPrefix(pid, "pri_") {
			return p.fail(404, "shared", "not_found", "Price "+clip(redact(pid), 60)+" not found.")
		}
		if pr["billing_cycle"] != nil {
			return p.Fail(q, FailUnsupported, 501, "agnt mock: "+pid+" is a recurring price; subscriptions are not supported by the Paddle mock. Nothing was done")
		}
		qty := toInt(m["quantity"])
		if m["quantity"] == nil {
			qty = 1
		}
		if qty < 1 {
			return p.invalid(fmt.Sprintf("items[%d].quantity", i), "must be at least 1")
		}
		up := asMap(pr["unit_price"])
		if cur == "" {
			cur = str(up["currency_code"])
		} else if cur != up["currency_code"] {
			return p.invalid(fmt.Sprintf("items[%d].price_id", i), "all prices in a transaction must use the same currency")
		}
		unit, _ := strconv.ParseInt(str(up["amount"]), 10, 64)
		if unit > 0 && qty > math.MaxInt64/unit {
			return p.invalid(fmt.Sprintf("items[%d].quantity", i), "the total is too large")
		}
		total := unit * qty
		if sub > math.MaxInt64-total {
			return p.invalid(fmt.Sprintf("items[%d].quantity", i), "the total is too large")
		}
		if limits := asMap(pr["quantity"]); limits != nil {
			min, max := int64(1), int64(math.MaxInt64)
			if limits["minimum"] != nil {
				min = toInt(limits["minimum"])
			}
			if limits["maximum"] != nil {
				max = toInt(limits["maximum"])
			}
			if qty < min || qty > max {
				return p.invalid(fmt.Sprintf("items[%d].quantity", i), fmt.Sprintf("must be between %d and %d for this price", min, max))
			}
		}
		sub += total
		zero := func(n int64) object {
			return object{"subtotal": pdMoney(n), "discount": "0", "tax": "0", "total": pdMoney(n)}
		}
		txItems = append(txItems, object{"price": pr, "quantity": qty, "proration": nil})
		lines = append(lines, object{"id": p.id("txnitm_"), "price_id": pid, "quantity": qty, "proration": nil, "tax_rate": "0",
			"unit_totals": zero(unit), "totals": zero(total), "product": p.ents[str(pr["product_id"])]})
	}
	now := p.now()
	status := "draft"
	if cust != "" {
		status = "ready"
	}
	id := p.id("txn_")
	t := object{
		"id": id, "status": status, "customer_id": nilIfEmpty(cust), "address_id": nil, "business_id": nil, "custom_data": q.Form["custom_data"],
		"currency_code": cur, "origin": "api", "subscription_id": nil, "invoice_id": nil, "invoice_number": nil, "collection_mode": "automatic",
		"discount_id": nil, "billing_details": nil, "billing_period": nil, "items": txItems, "payments": []any{},
		"checkout": object{"url": p.srv.URL() + "/checkout/" + id}, "created_at": now, "updated_at": now, "billed_at": nil, "revised_at": nil,
		"details": object{"tax_rates_used": []any{}, "line_items": lines, "payout_totals": nil, "adjusted_payout_totals": nil,
			"totals":          object{"subtotal": pdMoney(sub), "discount": "0", "tax": "0", "total": pdMoney(sub), "credit": "0", "credit_to_balance": "0", "balance": pdMoney(sub), "grand_total": pdMoney(sub), "grand_total_tax": "0", "fee": nil, "earnings": nil, "currency_code": cur},
			"adjusted_totals": object{"subtotal": pdMoney(sub), "tax": "0", "total": pdMoney(sub), "grand_total": pdMoney(sub), "grand_total_tax": "0", "fee": nil, "retained_fee": "0", "earnings": nil, "currency_code": cur}},
	}
	p.keep(t)
	p.emit("transaction.created", t)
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
	if t["status"] != "draft" && t["status"] != "ready" {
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
	t := p.txnOf(q)
	if t == nil {
		return p.page(404, "Not found", "<h1>No such transaction</h1>")
	}
	if t["status"] != "draft" && t["status"] != "ready" {
		return p.page(409, "Already paid", "<h1>This transaction is "+html.EscapeString(str(t["status"]))+"</h1>")
	}
	num := str(q.Form["card"])
	i := slices.IndexFunc(paddleCards, func(c paddleCard) bool { return c.number == num })
	if i < 0 {
		q.Note("checkout card is not one of Paddle's published test cards; refused and not recorded")
		return p.page(400, "Not a test card", "<h1>Only Paddle's published sandbox test cards are accepted</h1>")
	}
	switch p.pay(t, paddleCards[i], str(q.Form["email"])) {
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
)

// pay is one payment attempt on a draft or ready transaction with a published
// test card: the checkout page's work, and the playbooks' customer. A decline
// leaves the transaction ready to pay again and sends
// transaction.payment_failed; a success sends transaction.paid and then
// transaction.completed.
func (p *paddle) pay(t object, card paddleCard, email string) payResult {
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
	now := p.now()
	pay := object{"payment_attempt_id": p.srv.set.ids.uuid(), "stored_payment_method_id": p.srv.set.ids.uuid(), "payment_method_id": p.id("paymtd_"),
		"amount": dig(t, "details", "totals", "grand_total"), "status": "captured", "error_code": nil, "created_at": now, "captured_at": now,
		"method_details": object{"type": "card", "underlying_details": nil, "south_korea_local_card": nil, "paypal": nil,
			"card": object{"type": "visa", "last4": card.number[12:], "expiry_month": 12, "expiry_year": p.srv.set.Now().Year() + 4, "cardholder_name": "agnt mock"}}}
	t["payments"] = append([]any{pay}, asList(t["payments"])...)
	t["updated_at"] = now
	if card.decline {
		pay["status"], pay["error_code"], pay["captured_at"] = "error", "declined", nil
		t["status"] = "ready"
		p.emit("transaction.payment_failed", t)
		return payDeclined
	}
	t["status"], t["billed_at"] = "paid", now
	if tot := asMap(dig(t, "details", "totals")); tot != nil {
		tot["balance"] = "0" // nothing is due once the payment is captured
	}
	p.emit("transaction.paid", t)
	t["status"] = "completed"
	p.emit("transaction.completed", t)
	return payDone
}

func (p *paddle) createAdjustment(q *Req) Reply {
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
	lines := map[string]object{}
	for _, l := range asList(dig(t, "details", "line_items")) {
		lines[str(asMap(l)["id"])] = asMap(l)
	}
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
			want = append(want, object{"item_id": asMap(l)["id"], "type": "full"})
		}
	} else if typ == "partial" {
		want = asList(q.Form["items"])
		if len(want) == 0 {
			return p.invalid("items", "must be provided for a partial adjustment")
		}
	} else {
		return p.invalid("type", "must be full or partial")
	}
	var items []any
	sum := int64(0)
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
		sum += amt
		asked[iid] += amt
		items = append(items, object{"id": p.id("adjitm_"), "item_id": iid, "type": m["type"], "amount": pdMoney(amt), "proration": nil,
			"totals": object{"subtotal": pdMoney(amt), "tax": "0", "total": pdMoney(amt)}})
	}
	now := p.now()
	a := object{"id": p.id("adj_"), "action": "refund", "type": typ, "transaction_id": tid, "subscription_id": nil, "customer_id": t["customer_id"],
		"reason": reason, "credit_applied_to_balance": nil, "currency_code": t["currency_code"], "status": "pending_approval", "items": items,
		"totals":        object{"subtotal": pdMoney(sum), "tax": "0", "total": pdMoney(sum), "fee": "0", "earnings": nil, "currency_code": t["currency_code"]},
		"payout_totals": nil, "tax_rates_used": []any{}, "created_at": now, "updated_at": now}
	p.keep(a)
	p.emit("adjustment.created", a)
	p.srv.after(asyncDelay, func() {
		if a["status"] == "pending_approval" {
			a["status"], a["updated_at"] = "approved", p.now()
			p.emit("adjustment.updated", a)
		}
	})
	return p.done(201, a)
}

// emit sends a webhook in Paddle's event shape, signed as Paddle documents
// (developer.paddle.com/webhooks/signature-verification).
func (p *paddle) emit(typ string, data object) {
	snap, _ := json.Marshal(data) // the state now, not when it is delivered
	var d any
	json.Unmarshal(snap, &d)
	ev := object{"event_id": p.id("evt_"), "event_type": typ, "occurred_at": p.now(), "notification_id": p.id("ntf_"), "data": d}
	body, _ := json.Marshal(ev)
	p.srv.set.hooks.Emit(&Event{ID: str(ev["event_id"]), Service: p.srv.cfg.Name, Type: typ, URL: p.srv.cfg.Webhook, Body: body, CType: "application/json",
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
