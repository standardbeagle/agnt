package mocks

import (
	"html/template"
	"net/url"
	"slices"
	"strings"
)

func (s *stripe) getOp(kind, param string) func(*Req) Reply {
	return func(q *Req) Reply {
		o := s.get(q.Path[param], kind)
		if o == nil {
			return s.noSuch(kind, q.Path[param], "")
		}
		return s.done(q, o)
	}
}

// listOp lists a kind, filtered by the named fields when they are given.
func (s *stripe) listOp(kind, url string, filters ...string) func(*Req) Reply {
	return func(q *Req) Reply {
		want := map[string]string{}
		for _, f := range filters {
			if v := s.text(q, f); v != "" {
				want[f] = v
			}
		}
		// List calls leave out what test clocks made unless the query names a
		// clause that reaches it: the customer, the subscription or the clock
		// (docs.stripe.com/billing/testing/test-clocks/api-advanced-usage).
		clause := want["customer"] != "" || want["subscription"] != "" || want["test_clock"] != ""
		return s.list(q, kind, url, func(o object) bool {
			if !clause && o["test_clock"] != nil && (kind == "customer" || kind == "subscription" || kind == "invoice") {
				return false
			}
			for f, v := range want {
				if f == "subscription" {
					if str(o["_sub"]) != v {
						return false
					}
				} else if str(o[f]) != v {
					return false
				}
			}
			return kind != "subscription" || want["status"] != "" || o["status"] != "canceled"
		})
	}
}

func (s *stripe) Ops() []Op {
	return []Op{
		{Method: "POST", Path: "/v1/payment_intents", Do: s.createPI, Note: "Cards only."},
		{Method: "GET", Path: "/v1/payment_intents", Do: s.listOp("payment_intent", "/v1/payment_intents", "customer")},
		{Method: "GET", Path: "/v1/payment_intents/{intent}", Do: s.getOp("payment_intent", "intent")},
		{Method: "POST", Path: "/v1/payment_intents/{intent}", Do: s.updatePI},
		{Method: "POST", Path: "/v1/payment_intents/{intent}/confirm", Do: s.confirmOp, Note: "3-D Secure is a mock page."},
		{Method: "POST", Path: "/v1/payment_intents/{intent}/verify_microdeposits", Do: s.verifyMicrodeposits, Pro: true, Note: "The published descriptor codes and amounts: SM11AA or 32 and 45 verify."},
		{Method: "POST", Path: "/v1/payment_intents/{intent}/capture", Do: s.capturePI},
		{Method: "POST", Path: "/v1/payment_intents/{intent}/cancel", Do: s.cancelPI},

		{Method: "POST", Path: "/v1/payment_methods", Do: s.createPM, Note: "Published test cards only."},
		{Method: "GET", Path: "/v1/payment_methods", Do: s.listOp("payment_method", "/v1/payment_methods", "customer", "type")},
		{Method: "GET", Path: "/v1/payment_methods/{payment_method}", Do: s.getOp("payment_method", "payment_method")},
		{Method: "POST", Path: "/v1/payment_methods/{payment_method}", Do: s.updatePM},
		{Method: "POST", Path: "/v1/payment_methods/{payment_method}/attach", Do: s.attach},
		{Method: "POST", Path: "/v1/payment_methods/{payment_method}/detach", Do: s.detach},
		{Method: "GET", Path: "/v1/customers/{customer}/payment_methods", Do: s.customerPMs},
		{Method: "GET", Path: "/v1/customers/{customer}/payment_methods/{payment_method}", Do: s.customerPM},

		// Setup intents are Stripe depth beyond a plain payment: Pro.
		{Method: "POST", Path: "/v1/setup_intents", Do: s.createSI, Pro: true, Note: "Cards, SEPA Direct Debit and iDEAL."},
		{Method: "GET", Path: "/v1/setup_intents", Do: s.listOp("setup_intent", "/v1/setup_intents", "customer", "payment_method"), Pro: true},
		{Method: "GET", Path: "/v1/setup_intents/{intent}", Do: s.getOp("setup_intent", "intent"), Pro: true},
		{Method: "POST", Path: "/v1/setup_intents/{intent}", Do: s.inSI(s.updateSI), Pro: true},
		{Method: "POST", Path: "/v1/setup_intents/{intent}/confirm", Do: s.inSI(s.confirmSI), Pro: true, Note: "3-D Secure is a mock page."},
		{Method: "POST", Path: "/v1/setup_intents/{intent}/cancel", Do: s.inSI(s.cancelSI), Pro: true},

		{Method: "GET", Path: "/v1/charges/{charge}", Do: s.getOp("charge", "charge")},
		{Method: "GET", Path: "/v1/charges", Do: s.listOp("charge", "/v1/charges", "customer", "payment_intent")},

		{Method: "POST", Path: "/v1/refunds", Do: s.createRefund},
		{Method: "GET", Path: "/v1/refunds", Do: s.listOp("refund", "/v1/refunds", "charge", "payment_intent")},
		{Method: "GET", Path: "/v1/refunds/{refund}", Do: s.getOp("refund", "refund")},
		{Method: "POST", Path: "/v1/refunds/{refund}", Do: s.updateRefund, Note: "metadata only."},

		// Coupons and promotion codes are Stripe depth: Pro.
		{Method: "POST", Path: "/v1/coupons", Do: s.createCoupon, Pro: true},
		{Method: "GET", Path: "/v1/coupons", Do: s.listOp("coupon", "/v1/coupons"), Pro: true},
		{Method: "GET", Path: "/v1/coupons/{coupon}", Do: s.getOp("coupon", "coupon"), Pro: true},
		{Method: "POST", Path: "/v1/coupons/{coupon}", Do: s.updateCoupon, Pro: true, Note: "name and metadata only."},
		{Method: "DELETE", Path: "/v1/coupons/{coupon}", Do: s.deleteCoupon, Pro: true},
		{Method: "POST", Path: "/v1/promotion_codes", Do: s.createPromo, Pro: true},
		{Method: "GET", Path: "/v1/promotion_codes", Do: s.listPromos, Pro: true},
		{Method: "GET", Path: "/v1/promotion_codes/{promotion_code}", Do: s.getOp("promotion_code", "promotion_code"), Pro: true},
		{Method: "POST", Path: "/v1/promotion_codes/{promotion_code}", Do: s.updatePromo, Pro: true, Note: "active and metadata only."},

		// Disputes come from the dispute chaos cards: Pro.
		{Method: "GET", Path: "/v1/disputes", Do: s.listOp("dispute", "/v1/disputes", "charge", "payment_intent"), Pro: true},
		{Method: "GET", Path: "/v1/disputes/{dispute}", Do: s.getOp("dispute", "dispute"), Pro: true},
		{Method: "POST", Path: "/v1/disputes/{dispute}", Do: s.updateDispute, Pro: true},
		{Method: "POST", Path: "/v1/disputes/{dispute}/close", Do: s.closeDispute, Pro: true},

		{Method: "POST", Path: "/v1/customers", Do: s.createCustomer},
		{Method: "GET", Path: "/v1/customers", Do: s.listOp("customer", "/v1/customers", "email", "test_clock")},
		{Method: "GET", Path: "/v1/customers/{customer}", Do: s.getOp("customer", "customer"), Note: "A deleted customer is not found; Stripe returns a deleted stub."},
		{Method: "POST", Path: "/v1/customers/{customer}", Do: s.updateCustomer},
		{Method: "DELETE", Path: "/v1/customers/{customer}", Do: s.deleteCustomer},

		{Method: "POST", Path: "/v1/products", Do: s.createProduct},
		{Method: "GET", Path: "/v1/products", Do: s.listOp("product", "/v1/products", "active")},
		{Method: "GET", Path: "/v1/products/{id}", Do: s.getOp("product", "id")},
		{Method: "POST", Path: "/v1/prices", Do: s.createPrice, Note: "Fixed unit_amount only; no tiers."},
		{Method: "GET", Path: "/v1/prices", Do: s.listPrices},
		{Method: "GET", Path: "/v1/prices/{price}", Do: s.getOp("price", "price")},
		{Method: "POST", Path: "/v1/prices/{price}", Do: s.updatePrice, Pro: true, Note: "active, nickname, metadata and lookup_key only."},
		{Method: "POST", Path: "/v1/products/{id}", Do: s.updateProduct, Pro: true},
		{Method: "DELETE", Path: "/v1/products/{id}", Do: s.deleteProduct, Pro: true},

		{Method: "POST", Path: "/v1/checkout/sessions", Do: s.createSession, Note: "Hosted page. Payment mode is free; subscription and setup mode are Pro."},
		{Method: "GET", Path: "/v1/checkout/sessions", Do: s.listOp("checkout.session", "/v1/checkout/sessions", "customer", "payment_intent", "subscription", "status")},
		{Method: "GET", Path: "/v1/checkout/sessions/{session}", Do: s.getOp("checkout.session", "session")},
		{Method: "GET", Path: "/v1/checkout/sessions/{session}/line_items", Do: s.sessionLines},
		{Method: "POST", Path: "/v1/checkout/sessions/{session}/expire", Do: s.expireSession},

		// Subscriptions, invoices, invoice items and the billing portal are
		// Stripe depth beyond a plain payment: Pro.
		{Method: "POST", Path: "/v1/test_helpers/test_clocks", Do: s.createClock, Pro: true, Note: "Up to three customers, three subscriptions each."},
		{Method: "GET", Path: "/v1/test_helpers/test_clocks", Do: s.listOp(clockKind, "/v1/test_helpers/test_clocks"), Pro: true},
		{Method: "GET", Path: "/v1/test_helpers/test_clocks/{test_clock}", Do: s.getOp(clockKind, "test_clock"), Pro: true},
		{Method: "DELETE", Path: "/v1/test_helpers/test_clocks/{test_clock}", Do: s.deleteClock, Pro: true, Note: "Deletes the clock's customers and subscriptions."},
		{Method: "POST", Path: "/v1/test_helpers/test_clocks/{test_clock}/advance", Do: s.advanceClock, Pro: true, Note: "Advancing for about 1.5 seconds, then ready. Runs renewals, trial ends and retries in time order."},
		{Method: "POST", Path: "/v1/subscriptions", Do: s.createSub, Pro: true, Note: "No taxes or send_invoice."},
		{Method: "GET", Path: "/v1/subscriptions", Do: s.listOp("subscription", "/v1/subscriptions", "customer", "status", "test_clock"), Pro: true},
		{Method: "GET", Path: "/v1/subscriptions/{subscription_exposed_id}", Do: s.getOp("subscription", "subscription_exposed_id"), Pro: true},
		{Method: "POST", Path: "/v1/subscriptions/{subscription_exposed_id}", Do: s.updateSub, Pro: true},
		{Method: "DELETE", Path: "/v1/subscriptions/{subscription_exposed_id}", Do: s.cancelSub, Pro: true},

		{Method: "POST", Path: "/v1/invoices", Do: s.createInvoice, Pro: true, Note: "Draft; finalize to issue it."},
		{Method: "GET", Path: "/v1/invoices", Do: s.listOp("invoice", "/v1/invoices", "customer", "subscription", "status"), Pro: true},
		{Method: "GET", Path: "/v1/invoices/{invoice}", Do: s.getOp("invoice", "invoice"), Pro: true},
		{Method: "POST", Path: "/v1/invoices/{invoice}", Do: s.inInvoice("draft open uncollectible", s.updateInvoice), Pro: true},
		{Method: "DELETE", Path: "/v1/invoices/{invoice}", Do: s.deleteInvoice, Pro: true},
		{Method: "GET", Path: "/v1/invoices/{invoice}/lines", Do: s.invoiceLines, Pro: true},
		{Method: "POST", Path: "/v1/invoices/{invoice}/finalize", Do: s.inInvoice("draft", s.finalizeOp), Pro: true},
		{Method: "POST", Path: "/v1/invoices/{invoice}/pay", Do: s.payInvoiceOp, Pro: true},
		{Method: "POST", Path: "/v1/invoices/{invoice}/send", Do: s.inInvoice("draft open", s.sendInvoice), Pro: true, Note: "No email; the page is hosted_invoice_url."},
		{Method: "POST", Path: "/v1/invoices/{invoice}/void", Do: s.inInvoice("open", s.voidInvoice), Pro: true},
		{Method: "POST", Path: "/v1/invoices/{invoice}/mark_uncollectible", Do: s.inInvoice("open", s.writeOff), Pro: true},

		{Method: "POST", Path: "/v1/invoiceitems", Do: s.createItem, Pro: true},
		{Method: "GET", Path: "/v1/invoiceitems", Do: s.listOp("invoiceitem", "/v1/invoiceitems", "customer", "invoice"), Pro: true},
		{Method: "GET", Path: "/v1/invoiceitems/{invoiceitem}", Do: s.getOp("invoiceitem", "invoiceitem"), Pro: true},
		{Method: "DELETE", Path: "/v1/invoiceitems/{invoiceitem}", Do: s.deleteItem, Pro: true},

		{Method: "POST", Path: "/v1/billing_portal/sessions", Do: s.createPortal, Pro: true, Note: "Hosted page; the default configuration only."},

		{Method: "GET", Path: "/v1/events", Do: s.listOp("event", "/v1/events", "type")},
		{Method: "GET", Path: "/v1/events/{id}", Do: s.getOp("event", "id")},

		{Method: "GET", Path: "/pay/{session}", Own: true, Do: s.payPage},
		{Method: "POST", Path: "/pay/{session}", Own: true, Do: s.paySubmit},
		{Method: "GET", Path: "/3ds/{intent}", Own: true, Do: s.authPage},
		{Method: "POST", Path: "/3ds/{intent}", Own: true, Do: s.authSubmit},
		{Method: "GET", Path: "/portal/{session}", Own: true, Do: s.portalPage},
		{Method: "POST", Path: "/portal/{session}", Own: true, Do: s.portalSubmit},
		{Method: "GET", Path: "/invoice/{invoice}", Own: true, Do: s.invoicePage},
		{Method: "POST", Path: "/invoice/{invoice}", Own: true, Do: s.invoiceSubmit},
	}
}

func (s *stripe) sessionLines(q *Req) Reply {
	cs := s.get(q.Path["session"], "checkout.session")
	if cs == nil {
		return s.noSuch("checkout.session", q.Path["session"], "")
	}
	return s.done(q, asMap(cs["_line_items"]))
}

// --- pages ------------------------------------------------------------

// pageTmpl is every page a mock draws. The banner is not optional: nobody
// should be able to take one for the provider's page.
var pageTmpl = template.Must(template.New("page").Parse(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>agnt mock: {{.Title}}</title><style>
body{font:16px/1.5 system-ui,sans-serif;margin:0;background:#f4f4f2;color:#1b1b1b}
.mock{background:#1b1b1b;color:#fff;padding:.6rem 1rem;text-align:center}
main{max-width:30rem;margin:2rem auto;padding:1.5rem;background:#fff;border:1px solid #ccc}
h1{font-size:1.25rem;margin:0 0 1rem}table{width:100%;border-collapse:collapse}td{padding:.3rem 0}td:last-child{text-align:right}
label{display:block;margin:1rem 0 .3rem}select,input{width:100%;padding:.5rem;font:inherit;box-sizing:border-box}
button{font:inherit;padding:.6rem 1rem;margin:1rem .5rem 0 0;cursor:pointer}.err{color:#a30000}
@media(prefers-color-scheme:dark){body{background:#161616;color:#eee}main{background:#222;border-color:#444}.err{color:#ff9d9d}.mock{background:#eee;color:#111}}
</style></head><body><p class="mock" style="margin:0"><strong>agnt mock</strong>. This is not {{.Provider}}. No money moves and no card is charged.</p>
<main><h1>{{.Title}}</h1>{{if .Error}}<p class="err" role="alert">{{.Error}}</p>{{end}}{{if .Text}}<p>{{.Text}}</p>{{end}}
{{if .Lines}}<table>{{range .Lines}}<tr><td>{{index . 0}}</td><td>{{index . 1}}</td></tr>{{end}}</table>{{end}}
{{if .Buttons}}<form method="post">{{if .Cards}}<label for="card">Test card</label><select id="card" name="card">{{range .Cards}}<option value="{{index . 0}}">{{index . 1}}</option>{{end}}</select>
<label for="email">Email</label><input id="email" name="email" type="email" value="{{.Email}}">{{end}}{{range $k, $v := .Hidden}}<input type="hidden" name="{{$k}}" value="{{$v}}">{{end}}
{{range .Buttons}}<button name="do" value="{{index . 0}}">{{index . 1}}</button>{{end}}</form>{{end}}
{{if .Link}}<p><a href="{{.Link}}">Return to the app</a></p>{{end}}</main></body></html>`))

type page struct {
	Title, Provider, Error, Text, Email, Link string
	Lines                                     [][2]string
	Cards, Buttons                            [][2]string
	Hidden                                    map[string]string
}

func (p page) reply(status int) Reply {
	var b strings.Builder
	if err := pageTmpl.Execute(&b, p); err != nil {
		return Reply{Status: 500, Raw: []byte("agnt mock: the page could not be drawn"), Type: "text/plain"}
	}
	return Reply{Status: status, Raw: []byte(b.String()), Type: "text/html; charset=utf-8", Header: map[string]string{
		"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors http://localhost:* http://127.0.0.1:*", "Cache-Control": "no-store"}}
}

func redirect(to string) Reply {
	return Reply{Status: 303, Raw: []byte{}, Header: map[string]string{"Location": to}}
}

func money(n int64, cur string) string {
	sign := ""
	if n < 0 {
		sign, n = "-", -n
	}
	switch cur {
	case "jpy", "krw", "vnd", "clp", "xaf", "xof", "xpf", "bif", "djf", "gnf", "kmf", "mga", "pyg", "rwf", "ugx", "vuv":
		return sign + str(float64(n)) + " " + strings.ToUpper(cur)
	}
	c := str(float64(n % 100))
	if len(c) < 2 {
		c = "0" + c
	}
	return sign + str(float64(n/100)) + "." + c + " " + strings.ToUpper(cur)
}

// pageCards are the choices on the checkout page.
var pageCards = [][2]string{
	{"4242424242424242", "Visa ending 4242: pays"},
	{"4000000000003220", "ending 3220: needs 3-D Secure"},
	{"4000000000000002", "ending 0002: declined"},
	{"4000000000009995", "ending 9995: insufficient funds"},
	{"4000000000000069", "ending 0069: expired"},
	{"4000000000000259", "ending 0259: pays, then is disputed"},
	{"4000000000000341", "ending 0341: can be saved, fails to charge"},
}

func (s *stripe) sessionPage(cs object, msg string) page {
	p := page{Title: "Checkout", Provider: "Stripe", Error: msg, Cards: pageCards, Email: str(cs["customer_email"]), Buttons: [][2]string{{"pay", "Pay " + money(toInt(cs["amount_total"]), str(cs["currency"]))}, {"cancel", "Cancel"}}}
	for _, l := range asMap(cs["_line_items"])["data"].([]any) {
		p.Lines = append(p.Lines, [2]string{str(dig(l, "description")) + " × " + str(float64(toInt(dig(l, "quantity")))), money(toInt(dig(l, "amount_total")), str(cs["currency"]))})
	}
	return p
}

func (s *stripe) payPage(q *Req) Reply {
	cs := s.get(q.Path["session"], "checkout.session")
	if cs == nil {
		return page{Title: "No such checkout session", Provider: "Stripe", Text: "The mock forgets everything when it restarts."}.reply(404)
	}
	if cs["status"] != "open" {
		return page{Title: "This checkout session is " + str(cs["status"]), Provider: "Stripe", Link: s.successURL(cs)}.reply(200)
	}
	if !slices.Contains(strs(asList(cs["payment_method_types"])), "card") {
		return s.Fail(q, FailUnsupported, 501, "agnt mock: the hosted Checkout page takes test cards only. This session requires a non-card payment method.")
	}
	return s.sessionPage(cs, "").reply(200)
}

func (s *stripe) successURL(cs object) string {
	return strings.ReplaceAll(strings.ReplaceAll(str(cs["success_url"]), "{CHECKOUT_SESSION_ID}", str(cs["id"])), "%7BCHECKOUT_SESSION_ID%7D", str(cs["id"]))
}

func (s *stripe) paySubmit(q *Req) Reply {
	cs := s.get(q.Path["session"], "checkout.session")
	if cs == nil {
		return s.payPage(q)
	}
	if str(q.Form["do"]) == "cancel" {
		if u := str(cs["cancel_url"]); u != "" {
			return redirect(u)
		}
		return s.sessionPage(cs, "This session has no cancel_url, so there is nowhere to go back to.").reply(200)
	}
	if !slices.Contains(strs(asList(cs["payment_method_types"])), "card") {
		return s.payPage(q)
	}
	c := testCards[str(q.Form["card"])]
	if c == nil {
		return s.sessionPage(cs, "Choose one of the test cards.").reply(400)
	}
	switch msg := s.paySession(cs, c, str(q.Form["email"]), str(q.Form["do"]) == "authed"); msg {
	case "":
		return redirect(s.successURL(cs))
	case "auth":
		return page{Title: "3-D Secure", Provider: "your bank", Text: "The bank asks the customer to approve this payment.", Hidden: map[string]string{"card": c.number, "email": str(q.Form["email"])},
			Buttons: [][2]string{{"authed", "Approve"}, {"cancel", "Cancel"}}}.reply(200)
	default:
		return s.sessionPage(cs, msg).reply(200)
	}
}

func (s *stripe) authPage(q *Req) Reply {
	if pi := s.get(q.Path["intent"], "payment_intent"); pi != nil && pi["status"] == "requires_action" {
		return page{Title: "3-D Secure", Provider: "your bank", Text: "Approve a payment of " + money(toInt(pi["amount"]), str(pi["currency"])) + "?",
			Buttons: [][2]string{{"approve", "Approve"}, {"fail", "Fail authentication"}}}.reply(200)
	}
	if si := s.get(q.Path["intent"], "setup_intent"); si != nil && si["status"] == "requires_action" {
		return page{Title: "3-D Secure", Provider: "your bank", Text: "Approve saving this payment method?",
			Buttons: [][2]string{{"approve", "Approve"}, {"fail", "Fail authentication"}}}.reply(200)
	}
	return page{Title: "Nothing to approve", Provider: "your bank", Text: "This payment is not waiting for 3-D Secure."}.reply(200)
}

func (s *stripe) authSubmit(q *Req) Reply {
	ok := str(q.Form["do"]) == "approve"
	if pi := s.get(q.Path["intent"], "payment_intent"); pi != nil && pi["status"] == "requires_action" {
		back := str(dig(pi["next_action"], "redirect_to_url", "return_url"))
		s.authenticate(pi, ok)
		return s.backFromAuth(back, "payment_intent", pi)
	}
	if si := s.get(q.Path["intent"], "setup_intent"); si != nil && si["status"] == "requires_action" {
		back := str(dig(si["next_action"], "redirect_to_url", "return_url"))
		s.authenticateSI(si, ok)
		return s.backFromAuth(back, "setup_intent", si)
	}
	return s.authPage(q)
}

// backFromAuth returns to the app after 3-D Secure, as Stripe does: the
// intent's id, its client secret and the result in the query.
func (s *stripe) backFromAuth(back, kind string, o object) Reply {
	if back == "" {
		return page{Title: "Done", Provider: "your bank", Text: "You can close this page."}.reply(200)
	}
	u, err := url.Parse(back)
	if err != nil {
		return page{Title: "The return_url is not a URL", Provider: "your bank"}.reply(200)
	}
	v := u.Query()
	v.Set(kind, str(o["id"]))
	v.Set(kind+"_client_secret", str(o["client_secret"]))
	result := "failed"
	if o["status"] == "succeeded" || o["status"] == "requires_capture" {
		result = "succeeded"
	}
	v.Set("redirect_status", result)
	u.RawQuery = v.Encode()
	return redirect(u.String())
}
