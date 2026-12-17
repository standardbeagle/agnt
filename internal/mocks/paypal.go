package mocks

import (
	"crypto"
	crand "crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"hash/crc32"
	"math/big"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

func init() { builders["paypal"] = newPayPal }

type paypal struct {
	srv       *Server
	orders    map[string]object
	captures  map[string]object
	auths     map[string]object
	refunds   map[string]object
	tokens    map[string]bool
	webhookID string
	// pendNext, set by a playbook, makes the next order capture come back
	// PENDING with this status_details.reason.
	pendNext string

	once sync.Once
	key  *rsa.PrivateKey
	cert []byte // PEM
}

func newPayPal(srv *Server) Provider {
	p := &paypal{srv: srv, webhookID: strings.ToUpper(stableSecret(srv, "")[:17])}
	p.Reset()
	return p
}

func (p *paypal) Reset() {
	p.orders, p.captures, p.auths, p.refunds, p.tokens = map[string]object{}, map[string]object{}, map[string]object{}, map[string]object{}, map[string]bool{}
	p.pendNext = ""
}

func (p *paypal) Info() Info {
	return Info{
		Name: "paypal", Title: "PayPal", Kind: "payments", Pro: true,
		Override: []string{
			"REST calls you write yourself: use the mock's URL in place of https://api-m.sandbox.paypal.com",
			"@paypal/paypal-js: loadScript({clientId, sdkBaseUrl: '/__devtool_mocks/paypal/sdk/js'}) on a page opened through the agnt proxy",
			"@paypal/paypal-server-sdk has no base URL setting (only Sandbox and Production), so it cannot use the mock",
		},
		Webhooks: "PAYPAL-TRANSMISSION-SIG: SHA256withRSA over \"id|time|webhook id|crc32(body)\", certificate at PAYPAL-CERT-URL; or ask the mock's verify-webhook-signature",
		Limits: []string{
			"Orders paid with a PayPal account. No card fields, vaulting, subscriptions, payouts or disputes",
			"The certificate is made by agnt, not signed by PayPal's authority, so a library that checks the chain refuses it",
			"A repeated PayPal-Request-Id gets the first answer again; PayPal documents that it answers with the request's current status",
			"A PENDING capture happens only inside the capture-pending playbook: PayPal documents the status and its webhook but publishes no sandbox value that causes one",
		},
	}
}

func (p *paypal) Env() [][2]string {
	return [][2]string{{envName(p.srv.cfg.Name) + "_WEBHOOK_ID", p.webhookID}}
}

func (p *paypal) Idempotency() *Idempotency {
	// "The PayPal-Request-Id header value must be unique for both each
	// request and an API call type" (developer.paypal.com/api/rest/reference/idempotency).
	return &Idempotency{Header: "PayPal-Request-Id", Methods: "POST", PerOperation: true, Save: func(s int) bool { return s < 300 }}
}

func (p *paypal) err(status int, name, msg string, details ...any) Reply {
	b := object{"name": name, "message": msg, "debug_id": p.srv.set.ids.str(hexes, 13), "links": []any{}}
	if len(details) > 0 {
		b["details"] = details
	}
	return Reply{Status: status, Body: b, Header: map[string]string{"Paypal-Debug-Id": str(b["debug_id"])}}
}

const ppSemantic = "The requested action could not be performed, semantically incorrect, or failed business validation."
const ppSyntax = "Request is not well-formed, syntactically incorrect, or violates schema."

func (p *paypal) unprocessable(issue, desc string) Reply {
	return p.err(422, "UNPROCESSABLE_ENTITY", ppSemantic, object{"issue": issue, "description": desc})
}

func (p *paypal) invalid(issue, field, desc string) Reply {
	return p.err(400, "INVALID_REQUEST", ppSyntax, object{"issue": issue, "field": field, "location": "body", "description": desc})
}

func (p *paypal) notFound(what string) Reply {
	return p.err(404, "RESOURCE_NOT_FOUND", "The specified resource does not exist.", object{"issue": "INVALID_RESOURCE_ID", "description": "Specified resource ID does not exist. Please check the resource ID and try again. (" + what + ")"})
}

func (p *paypal) Fail(q *Req, why Failure, status int, msg string) Reply {
	switch why {
	case FailInFlight:
		return p.err(409, "RESOURCE_CONFLICT", "The server has detected a conflict while processing this request.", object{"issue": "PREVIOUS_REQUEST_IN_PROGRESS", "description": "A previous request on this resource is currently in progress. Please wait for some time and try again. It is best to space out the initial and the subsequent request(s) to avoid receiving this error."})
	case FailUnsupported:
		return p.err(501, "NOT_IMPLEMENTED", msg)
	case FailBadBody:
		return p.err(status, "INVALID_REQUEST", ppSyntax, object{"issue": "MALFORMED_REQUEST_JSON", "description": msg})
	case FailFault:
		if status == 429 {
			return p.err(429, "RATE_LIMIT_REACHED", msg)
		}
		return p.err(status, "INTERNAL_SERVER_ERROR", msg)
	}
	return p.err(status, "NOT_AUTHORIZED", msg)
}

func (p *paypal) size() int {
	return len(p.orders) + len(p.captures) + len(p.auths) + len(p.refunds) + len(p.tokens)
}

func (p *paypal) Before(q *Req) *Reply {
	path := q.URL.Path
	if path == "/v1/oauth2/token" || strings.HasPrefix(path, "/v1/notifications/certs/") {
		return nil
	}
	tok := strings.TrimPrefix(q.Header.Get("Authorization"), "Bearer ")
	if p.tokens[tok] {
		return nil
	}
	r := Reply{Status: 401, Body: object{"error": "invalid_token", "error_description": "Token signature verification failed"}}
	return &r
}

func (p *paypal) Ops() []Op {
	return []Op{
		{Method: "POST", Path: "/v1/oauth2/token", Do: p.token, Note: "Any non-empty client id and secret."},
		{Method: "POST", Path: "/v2/checkout/orders", Do: p.create},
		{Method: "GET", Path: "/v2/checkout/orders/{id}", Do: p.getOrder},
		{Method: "PATCH", Path: "/v2/checkout/orders/{id}", Do: p.patch, Note: "Replaces the first purchase unit's amount, invoice_id, custom_id or description."},
		{Method: "POST", Path: "/v2/checkout/orders/{id}/capture", Do: p.capture},
		{Method: "POST", Path: "/v2/checkout/orders/{id}/authorize", Do: p.authorize},
		{Method: "GET", Path: "/v2/payments/authorizations/{authorization_id}", Do: p.getFrom(&p.auths, "authorization_id")},
		{Method: "POST", Path: "/v2/payments/authorizations/{authorization_id}/capture", Do: p.captureAuth, Note: "The full amount, once."},
		{Method: "POST", Path: "/v2/payments/authorizations/{authorization_id}/void", Do: p.voidAuth},
		{Method: "GET", Path: "/v2/payments/captures/{capture_id}", Do: p.getFrom(&p.captures, "capture_id")},
		{Method: "POST", Path: "/v2/payments/captures/{capture_id}/refund", Do: p.refund},
		{Method: "GET", Path: "/v2/payments/refunds/{refund_id}", Do: p.getFrom(&p.refunds, "refund_id")},
		{Method: "POST", Path: "/v1/notifications/verify-webhook-signature", Do: p.verify},
		{Method: "GET", Path: "/v1/notifications/certs/{id}", Do: p.certificate, Own: true},
		{Method: "GET", Path: "/checkoutnow", Do: p.page, Own: true},
		{Method: "POST", Path: "/checkoutnow", Do: p.submit, Own: true},
	}
}

func (p *paypal) token(q *Req) Reply {
	id, secret, ok := q.BasicAuth()
	if !ok || id == "" || secret == "" {
		return Reply{Status: 401, Body: object{"error": "invalid_client", "error_description": "Client Authentication failed"}}
	}
	if str(q.Form["grant_type"]) != "client_credentials" {
		return Reply{Status: 400, Body: object{"error": "unsupported_grant_type", "error_description": "agnt mock: only client_credentials is supported"}}
	}
	q.Note("PayPal client ids do not say whether they are live. agnt cannot tell, so keep live credentials out of this app's dev settings")
	t := "A21AA" + p.srv.set.ids.str(alnum, 60)
	p.tokens[t] = true
	return Reply{Status: 200, Body: object{"scope": "https://uri.paypal.com/services/payments/payment", "access_token": t, "token_type": "Bearer", "app_id": "APP-AGNTMOCK", "expires_in": 32400, "nonce": p.now() + p.srv.set.ids.str(alnum, 20)}}
}

func (p *paypal) now() string             { return p.srv.set.Now().UTC().Format("2006-01-02T15:04:05Z") }
func (p *paypal) id() string              { return p.srv.set.ids.str(upper, 17) }
func (p *paypal) link(path string) string { return p.srv.URL() + path }

func (p *paypal) getFrom(m *map[string]object, param string) func(*Req) Reply {
	return func(q *Req) Reply {
		if o := (*m)[q.Path[param]]; o != nil {
			return Reply{Status: 200, Body: p.out(o)}
		}
		return p.notFound(param)
	}
}

func (p *paypal) out(o object) object {
	c, _ := clone(o).(object)
	strip(c)
	return c
}

var moneyRe = regexp.MustCompile(`^\d{1,10}(\.\d{1,3})?$`)
var noDecimals = map[string]bool{"JPY": true, "HUF": true, "TWD": true}

// cents reads an amount as hundredths.
func cents(v string) (int64, bool) {
	if !moneyRe.MatchString(v) {
		return 0, false
	}
	whole, frac, _ := strings.Cut(v, ".")
	frac = (frac + "000")[:3]
	if frac[2] != '0' {
		return 0, false
	}
	n, _ := strconv.ParseInt(whole+frac[:2], 10, 64)
	return n, true
}

func dollars(n int64) string {
	f := strconv.FormatInt(n%100, 10)
	if len(f) < 2 {
		f = "0" + f
	}
	return strconv.FormatInt(n/100, 10) + "." + f
}

func (p *paypal) checkAmount(a object, at string) (int64, *Reply) {
	cur, val := str(a["currency_code"]), str(a["value"])
	if cur == "" || val == "" {
		field := at + "/value"
		if cur == "" {
			field = at + "/currency_code"
		}
		r := p.invalid("MISSING_REQUIRED_PARAMETER", field, "A required field / parameter is missing.")
		return 0, &r
	}
	if len(cur) != 3 || strings.ToUpper(cur) != cur {
		r := p.invalid("INVALID_STRING_LENGTH", at+"/currency_code", "The value of a field is either too short or too long.")
		return 0, &r
	}
	n, ok := cents(val)
	if !ok || noDecimals[cur] && n%100 != 0 {
		r := p.unprocessable("DECIMAL_PRECISION", "If the currency supports decimals, only two decimal place precision is supported.")
		return 0, &r
	}
	if n == 0 {
		r := p.unprocessable("CANNOT_BE_ZERO_OR_NEGATIVE", "Must be greater than zero. If the currency supports decimals, only two decimal place precision is supported.")
		return 0, &r
	}
	return n, nil
}

func (p *paypal) create(q *Req) Reply {
	intent := str(q.Form["intent"])
	if intent == "" {
		return p.invalid("MISSING_REQUIRED_PARAMETER", "/intent", "A required field / parameter is missing.")
	}
	if intent != "CAPTURE" && intent != "AUTHORIZE" {
		return p.invalid("INVALID_PARAMETER_VALUE", "/intent", "The value of a field is invalid.")
	}
	in := asList(q.Form["purchase_units"])
	if len(in) == 0 {
		return p.invalid("MISSING_REQUIRED_PARAMETER", "/purchase_units", "A required field / parameter is missing.")
	}
	src := asMap(q.Form["payment_source"])
	for k := range src {
		if k != "paypal" {
			return p.Fail(q, FailUnsupported, 501, "agnt mock: payment_source."+clip(k, 40)+" is not supported; only paypal is")
		}
	}
	var units []any
	refs := map[string]bool{}
	for i, u := range in {
		m, _ := clone(asMap(u)).(object)
		at := "/purchase_units/" + strconv.Itoa(i)
		if asMap(m["amount"]) == nil {
			return p.invalid("MISSING_REQUIRED_PARAMETER", at+"/amount", "A required field / parameter is missing.")
		}
		n, bad := p.checkAmount(asMap(m["amount"]), at+"/amount")
		if bad != nil {
			return *bad
		}
		if items := asList(m["items"]); items != nil {
			want, ok := cents(str(dig(m, "amount", "breakdown", "item_total", "value")))
			if !ok {
				return p.unprocessable("ITEM_TOTAL_REQUIRED", "If item details are specified (items.unit_amount and items.quantity) corresponding amount.breakdown.item_total is required.")
			}
			var sum int64
			for _, it := range items {
				c, _ := cents(str(dig(it, "unit_amount", "value")))
				sum += c * int64(atoi(str(dig(it, "quantity"))))
			}
			if sum != want {
				return p.unprocessable("ITEM_TOTAL_MISMATCH", "Should equal sum of (unit_amount * quantity) across all items for a given purchase_unit")
			}
		}
		if b := asMap(dig(m, "amount", "breakdown")); b != nil {
			var sum int64
			for k, sign := range map[string]int64{"item_total": 1, "shipping": 1, "handling": 1, "tax_total": 1, "insurance": 1, "shipping_discount": -1, "discount": -1} {
				if v := str(dig(b, k, "value")); v != "" {
					c, _ := cents(v)
					sum += sign * c
				}
			}
			if sum != n {
				return p.unprocessable("AMOUNT_MISMATCH", "Should equal item_total + tax_total + shipping + handling + insurance - shipping_discount - discount.")
			}
		}
		if str(m["reference_id"]) == "" {
			m["reference_id"] = "default"
		}
		if refs[str(m["reference_id"])] {
			return p.unprocessable("DUPLICATE_REFERENCE_ID", "`reference_id` must be unique if multiple `purchase_unit` are provided.")
		}
		refs[str(m["reference_id"])] = true
		m["payee"] = object{"email_address": "merchant@example.com", "merchant_id": "AGNTMOCKSHOP1"}
		units = append(units, m)
	}
	id := p.id()
	ctx := asMap(dig(src, "paypal", "experience_context"))
	if ctx == nil {
		ctx = asMap(q.Form["application_context"])
	}
	o := object{"id": id, "intent": intent, "status": "CREATED", "create_time": p.now(), "purchase_units": units, "_return": str(ctx["return_url"]), "_cancel": str(ctx["cancel_url"])}
	rel := "approve"
	if src != nil {
		o["status"], o["payment_source"], rel = "PAYER_ACTION_REQUIRED", object{"paypal": object{}}, "payer-action"
	}
	o["links"] = []any{object{"href": p.link("/v2/checkout/orders/" + id), "rel": "self", "method": "GET"},
		object{"href": p.link("/checkoutnow?token=" + id), "rel": rel, "method": "GET"},
		object{"href": p.link("/v2/checkout/orders/" + id), "rel": "update", "method": "PATCH"},
		object{"href": p.link("/v2/checkout/orders/" + id + "/" + strings.ToLower(intent)), "rel": strings.ToLower(intent), "method": "POST"}}
	p.orders[id] = o
	body := p.out(o)
	if q.Header.Get("Prefer") != "return=representation" {
		for _, k := range []string{"intent", "purchase_units", "create_time"} {
			delete(body, k)
		}
	}
	status := 201
	if src != nil {
		status = 200
	}
	return Reply{Status: status, Body: body}
}

func (p *paypal) getOrder(q *Req) Reply {
	o := p.orders[q.Path["id"]]
	if o == nil {
		return p.notFound("order")
	}
	return Reply{Status: 200, Body: p.out(o)}
}

func (p *paypal) patch(q *Req) Reply {
	o := p.orders[q.Path["id"]]
	if o == nil {
		return p.notFound("order")
	}
	if o["status"] == "COMPLETED" {
		return p.unprocessable("ORDER_ALREADY_COMPLETED", "The order cannot be patched after it is completed.")
	}
	unit := asMap(o["purchase_units"].([]any)[0])
	for _, it := range q.List {
		m := asMap(it)
		path := str(m["path"])
		field := path[strings.LastIndexByte(path, '/')+1:]
		switch {
		case !strings.HasPrefix(path, "/purchase_units/@reference_id=='"+str(unit["reference_id"])+"'/"),
			str(m["op"]) != "replace" && str(m["op"]) != "add",
			field != "amount" && field != "invoice_id" && field != "custom_id" && field != "description":
			return p.Fail(q, FailUnsupported, 501, "agnt mock: this patch is not supported: "+clip(str(m["op"])+" "+path, 120))
		}
		if field == "amount" {
			if _, bad := p.checkAmount(asMap(m["value"]), path); bad != nil {
				return *bad
			}
		}
		unit[field] = m["value"]
	}
	return Reply{Status: 204}
}

// approve is the customer saying yes on PayPal's page.
func (p *paypal) approve(o object) bool {
	if o["status"] != "CREATED" && o["status"] != "PAYER_ACTION_REQUIRED" {
		return false
	}
	payer := object{"name": object{"given_name": "Test", "surname": "Customer"}, "email_address": "customer@example.com", "payer_id": "AGNTMOCKPAYER", "address": object{"country_code": "US"}}
	o["status"], o["payer"] = "APPROVED", payer
	o["payment_source"] = object{"paypal": object{"email_address": "customer@example.com", "account_id": "AGNTMOCKPAYER", "account_status": "VERIFIED", "name": payer["name"], "address": payer["address"]}}
	p.emit("CHECKOUT.ORDER.APPROVED", "checkout-order", "An order has been approved by buyer", o)
	return true
}

// ready checks that an order can be captured or authorized.
func (p *paypal) ready(q *Req, intent string) (object, *Reply) {
	var r Reply
	o := p.orders[q.Path["id"]]
	switch {
	case o == nil:
		r = p.notFound("order")
	case o["intent"] != intent:
		r = p.unprocessable("ACTION_DOES_NOT_MATCH_INTENT", "Order was created with an intent to "+str(o["intent"])+".")
	case o["status"] == "COMPLETED":
		if intent == "CAPTURE" {
			r = p.unprocessable("ORDER_ALREADY_CAPTURED", "Order already captured. If 'intent=CAPTURE' only one capture per order is allowed.")
		} else {
			r = p.unprocessable("ORDER_ALREADY_AUTHORIZED", "Order already authorized. If 'intent=AUTHORIZE' only one authorization per order is allowed.")
		}
	case o["status"] != "APPROVED":
		r = p.unprocessable("ORDER_NOT_APPROVED", "Payer has not yet approved the Order for payment. Please redirect the payer to the 'rel':'approve' url returned as part of the HATEOAS links within the Create Order call or provide a valid payment_source in the request.")
	default:
		return o, nil
	}
	return nil, &r
}

// answer is the minimal or full representation, as Prefer asks.
func (p *paypal) answer(q *Req, status int, o object) Reply {
	body := p.out(o)
	if q.Header.Get("Prefer") != "return=representation" {
		for _, u := range asList(body["purchase_units"]) {
			m := asMap(u)
			for k := range m {
				if k != "reference_id" && k != "payments" && k != "shipping" {
					delete(m, k)
				}
			}
		}
		delete(body, "intent")
		delete(body, "create_time")
	}
	return Reply{Status: status, Body: body}
}

func (p *paypal) capture(q *Req) Reply {
	o, bad := p.ready(q, "CAPTURE")
	if bad != nil {
		return *bad
	}
	for _, u := range o["purchase_units"].([]any) {
		m := asMap(u)
		c := p.newCapture(m, o, "")
		m["payments"] = object{"captures": []any{c}}
	}
	o["status"], o["update_time"] = "COMPLETED", p.now()
	reason := p.pendNext
	p.pendNext = ""
	for _, u := range o["purchase_units"].([]any) {
		c := asMap(asMap(asMap(u)["payments"])["captures"].([]any)[0])
		if reason != "" {
			// The order is COMPLETED and its capture is PENDING: the money
			// has not moved yet (the capture_status enum and
			// capture_status_details.reason in PayPal's published Orders v2
			// spec; the PAYMENT.CAPTURE.PENDING webhook).
			c["status"], c["status_details"] = "PENDING", object{"reason": reason}
			p.emit("PAYMENT.CAPTURE.PENDING", "capture", "Payment pending", c)
			continue
		}
		p.emit("PAYMENT.CAPTURE.COMPLETED", "capture", "Payment completed", c)
	}
	return p.answer(q, 201, o)
}

// settleCapture ends a PENDING capture: COMPLETED, or DECLINED.
func (p *paypal) settleCapture(c object, status string) {
	c["status"], c["update_time"] = status, p.now()
	delete(c, "status_details")
	if status == "COMPLETED" {
		p.emit("PAYMENT.CAPTURE.COMPLETED", "capture", "Payment completed", c)
		return
	}
	p.emit("PAYMENT.CAPTURE.DECLINED", "capture", "Payment declined", c)
}

func (p *paypal) newCapture(unit, order object, auth string) object {
	id := p.id()
	amount := asMap(unit["amount"])
	a := object{"currency_code": amount["currency_code"], "value": amount["value"]}
	c := object{"id": id, "status": "COMPLETED", "amount": a, "final_capture": true, "seller_protection": object{"status": "ELIGIBLE", "dispute_categories": []any{"ITEM_NOT_RECEIVED", "UNAUTHORIZED_TRANSACTION"}},
		"seller_receivable_breakdown": object{"gross_amount": clone(a), "paypal_fee": object{"currency_code": a["currency_code"], "value": "0.00"}, "net_amount": clone(a)},
		"create_time":                 p.now(), "update_time": p.now(), "supplementary_data": object{"related_ids": object{"order_id": order["id"]}},
		"links": []any{object{"href": p.link("/v2/payments/captures/" + id), "rel": "self", "method": "GET"}, object{"href": p.link("/v2/payments/captures/" + id + "/refund"), "rel": "refund", "method": "POST"},
			object{"href": p.link("/v2/checkout/orders/" + str(order["id"])), "rel": "up", "method": "GET"}}, "_refunded": int64(0)}
	for _, k := range []string{"invoice_id", "custom_id"} {
		if v := str(unit[k]); v != "" {
			c[k] = v
		}
	}
	if auth != "" {
		c["supplementary_data"].(object)["related_ids"].(object)["authorization_id"] = auth
	}
	p.captures[id] = c
	return c
}

func (p *paypal) authorize(q *Req) Reply {
	o, bad := p.ready(q, "AUTHORIZE")
	if bad != nil {
		return *bad
	}
	for _, u := range o["purchase_units"].([]any) {
		m := asMap(u)
		id := p.id()
		a := object{"id": id, "status": "CREATED", "amount": clone(m["amount"]), "create_time": p.now(), "update_time": p.now(), "expiration_time": p.srv.set.Now().Add(29 * 24 * time.Hour).UTC().Format("2006-01-02T15:04:05Z"),
			"seller_protection": object{"status": "ELIGIBLE"}, "links": []any{object{"href": p.link("/v2/payments/authorizations/" + id), "rel": "self", "method": "GET"}}, "_unit": m, "_order": o["id"]}
		delete(asMap(a["amount"]), "breakdown")
		p.auths[id] = a
		m["payments"] = object{"authorizations": []any{p.out(a)}}
		p.emit("PAYMENT.AUTHORIZATION.CREATED", "authorization", "A payment authorization was created", a)
	}
	o["status"], o["update_time"] = "COMPLETED", p.now()
	return p.answer(q, 201, o)
}

func (p *paypal) captureAuth(q *Req) Reply {
	a := p.auths[q.Path["authorization_id"]]
	if a == nil {
		return p.notFound("authorization")
	}
	switch a["status"] {
	case "CAPTURED":
		return p.unprocessable("AUTHORIZATION_ALREADY_CAPTURED", "Authorization has already been captured.")
	case "VOIDED":
		return p.unprocessable("AUTHORIZATION_VOIDED", "A voided authorization cannot be captured or reauthorized.")
	}
	if v := str(dig(q.Form["amount"], "value")); v != "" && v != str(dig(a["amount"], "value")) {
		return p.Fail(q, FailUnsupported, 501, "agnt mock: capturing part of an authorization is not supported")
	}
	a["status"] = "CAPTURED"
	c := p.newCapture(asMap(a["_unit"]), p.orders[str(a["_order"])], str(a["id"]))
	p.emit("PAYMENT.CAPTURE.COMPLETED", "capture", "Payment completed", c)
	return p.minimal(q, 201, c)
}

func (p *paypal) minimal(q *Req, status int, o object) Reply {
	body := p.out(o)
	if q.Header.Get("Prefer") != "return=representation" {
		body = object{"id": body["id"], "status": body["status"], "links": body["links"]}
	}
	return Reply{Status: status, Body: body}
}

func (p *paypal) voidAuth(q *Req) Reply {
	a := p.auths[q.Path["authorization_id"]]
	if a == nil {
		return p.notFound("authorization")
	}
	switch a["status"] {
	case "CAPTURED":
		return p.unprocessable("PREVIOUSLY_CAPTURED", "Authorization has been previously captured and hence cannot be voided.")
	case "VOIDED":
		return p.unprocessable("PREVIOUSLY_VOIDED", "Authorization has been previously voided and hence cannot be voided again.")
	}
	a["status"] = "VOIDED"
	p.emit("PAYMENT.AUTHORIZATION.VOIDED", "authorization", "A payment authorization was voided", a)
	return Reply{Status: 204}
}

func (p *paypal) refund(q *Req) Reply {
	c := p.captures[q.Path["capture_id"]]
	if c == nil {
		return p.notFound("capture")
	}
	total, _ := cents(str(dig(c, "amount", "value")))
	done := toInt(c["_refunded"])
	if done >= total {
		return p.unprocessable("CAPTURE_FULLY_REFUNDED", "The capture has already been fully refunded.")
	}
	n := total - done
	cur := str(dig(c, "amount", "currency_code"))
	if a := asMap(q.Form["amount"]); a != nil {
		v, bad := p.checkAmount(a, "/amount")
		if bad != nil {
			return *bad
		}
		if str(a["currency_code"]) != cur {
			return p.unprocessable("REFUND_CAPTURE_CURRENCY_MISMATCH", "Refund must be in the same currency as the capture.")
		}
		n = v
	}
	if n > total-done {
		return p.unprocessable("REFUND_AMOUNT_EXCEEDED", "The refund amount must be less than or equal to the capture amount that has not yet been refunded.")
	}
	c["_refunded"] = done + n
	c["status"] = "PARTIALLY_REFUNDED"
	if done+n == total {
		c["status"] = "REFUNDED"
	}
	id := p.id()
	r := object{"id": id, "status": "COMPLETED", "amount": object{"currency_code": cur, "value": dollars(n)}, "create_time": p.now(), "update_time": p.now(),
		"links": []any{object{"href": p.link("/v2/payments/refunds/" + id), "rel": "self", "method": "GET"}, object{"href": p.link("/v2/payments/captures/" + str(c["id"])), "rel": "up", "method": "GET"}}}
	for _, k := range []string{"invoice_id", "custom_id", "note_to_payer"} {
		if v := str(q.Form[k]); v != "" {
			r[k] = v
		}
	}
	p.refunds[id] = r
	p.emit("PAYMENT.CAPTURE.REFUNDED", "refund", "A "+str(r["amount"].(object)["value"])+" "+cur+" capture payment was refunded", r)
	return p.minimal(q, 201, r)
}

// --- webhooks ---------------------------------------------------------

func (p *paypal) emit(typ, resType, summary string, res object) {
	ev := object{"id": "WH-" + p.id() + "-" + p.id(), "event_version": "1.0", "create_time": p.now(), "resource_type": resType, "resource_version": "2.0", "event_type": typ,
		"summary": summary, "resource": p.out(res), "links": []any{}}
	body, _ := json.Marshal(ev)
	id := p.srv.set.ids.uuid()
	p.srv.set.hooks.Emit(&Event{ID: str(ev["id"]), Service: p.srv.cfg.Name, Type: typ, URL: p.srv.cfg.Webhook, Body: body, CType: "application/json",
		Sign: func(b []byte, at time.Time) map[string]string { return p.sign(id, b, at) }})
}

func (p *paypal) keys() {
	p.once.Do(func() {
		p.key, _ = rsa.GenerateKey(crand.Reader, 2048)
		t := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "agnt mock (not PayPal)"}, NotBefore: time.Now().Add(-24 * time.Hour), NotAfter: time.Now().AddDate(1, 0, 0)}
		der, _ := x509.CreateCertificate(crand.Reader, t, t, &p.key.PublicKey, p.key)
		p.cert = pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	})
}

func (p *paypal) digest(id, at, hookID string, body []byte) []byte {
	sum := sha256.Sum256([]byte(id + "|" + at + "|" + hookID + "|" + strconv.FormatUint(uint64(crc32.ChecksumIEEE(body)), 10)))
	return sum[:]
}

func (p *paypal) sign(id string, body []byte, at time.Time) map[string]string {
	p.keys()
	t := at.UTC().Format("2006-01-02T15:04:05Z")
	sig, _ := rsa.SignPKCS1v15(crand.Reader, p.key, crypto.SHA256, p.digest(id, t, p.webhookID, body))
	return map[string]string{"PAYPAL-TRANSMISSION-ID": id, "PAYPAL-TRANSMISSION-TIME": t, "PAYPAL-TRANSMISSION-SIG": base64.StdEncoding.EncodeToString(sig),
		"PAYPAL-CERT-URL": p.link("/v1/notifications/certs/CERT-agnt-mock"), "PAYPAL-AUTH-ALGO": "SHA256withRSA"}
}

func (p *paypal) certificate(q *Req) Reply {
	p.keys()
	return Reply{Status: 200, Raw: p.cert, Type: "application/x-pem-file"}
}

// verify checks a delivery. PayPal asks for the event exactly as received, so
// the raw bytes are cut out of the request instead of being encoded again.
func (p *paypal) verify(q *Req) Reply {
	for _, k := range []string{"auth_algo", "cert_url", "transmission_id", "transmission_sig", "transmission_time", "webhook_id", "webhook_event"} {
		if q.Form[k] == nil {
			return p.invalid("MISSING_REQUIRED_PARAMETER", "/"+k, "A required field / parameter is missing.")
		}
	}
	var in struct {
		Event json.RawMessage `json:"webhook_event"`
	}
	json.Unmarshal(q.Raw, &in)
	p.keys()
	sig, _ := base64.StdEncoding.DecodeString(str(q.Form["transmission_sig"]))
	ok := false
	if str(q.Form["webhook_id"]) == p.webhookID {
		ok = rsa.VerifyPKCS1v15(&p.key.PublicKey, crypto.SHA256, p.digest(str(q.Form["transmission_id"]), str(q.Form["transmission_time"]), p.webhookID, in.Event), sig) == nil
	}
	if !ok {
		q.Note("the signature did not match: the event must be sent byte for byte as it was received, with webhook id %s", p.webhookID)
		return Reply{Status: 200, Body: object{"verification_status": "FAILURE"}}
	}
	return Reply{Status: 200, Body: object{"verification_status": "SUCCESS"}}
}

// --- pages ------------------------------------------------------------

func (p *paypal) page(q *Req) Reply {
	o := p.orders[q.Query.Get("token")]
	if o == nil {
		return page{Title: "No such order", Provider: "PayPal", Text: "The mock forgets everything when it restarts."}.reply(404)
	}
	if o["status"] != "CREATED" && o["status"] != "PAYER_ACTION_REQUIRED" {
		return page{Title: "This order is " + strings.ToLower(str(o["status"])), Provider: "PayPal", Link: p.back(o, "_return")}.reply(200)
	}
	pg := page{Title: "Approve a payment", Provider: "PayPal", Text: "You are paying as customer@example.com, a customer agnt made up.", Buttons: [][2]string{{"approve", "Approve"}, {"cancel", "Cancel"}}}
	for _, u := range o["purchase_units"].([]any) {
		pg.Lines = append(pg.Lines, [2]string{orDefault(str(dig(u, "description")), "Purchase"), str(dig(u, "amount", "value")) + " " + str(dig(u, "amount", "currency_code"))})
	}
	return pg.reply(200)
}

func (p *paypal) back(o object, which string) string {
	u, err := url.Parse(str(o[which]))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return ""
	}
	v := u.Query()
	v.Set("token", str(o["id"]))
	if which == "_return" {
		v.Set("PayerID", "AGNTMOCKPAYER")
	}
	u.RawQuery = v.Encode()
	return u.String()
}

func (p *paypal) submit(q *Req) Reply {
	o := p.orders[q.Query.Get("token")]
	if o == nil {
		return p.page(q)
	}
	which := "_cancel"
	if str(q.Form["do"]) == "approve" {
		p.approve(o)
		which = "_return"
	}
	if to := p.back(o, which); to != "" {
		return redirect(to)
	}
	done := "Cancelled"
	if which == "_return" {
		done = "Approved"
	}
	return page{Title: done, Provider: "PayPal", Text: "The order has no return URL, so close this page and go back to the app."}.reply(200)
}
