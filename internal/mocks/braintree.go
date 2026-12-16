package mocks

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
)

// Braintree: the GraphQL API, built from Braintree's published schema
// (github.com/braintree/graphql-api), its API guide
// (graphql.braintreepayments.com/guides/making_api_calls) and the sandbox
// testing page (developer.paypal.com/braintree/docs/reference/general/testing).
//
// The server SDKs call an XML gateway Braintree does not document, so the
// mock does not offer it. Webhooks are not sent: Braintree documents the
// bt_signature and bt_payload fields but not how they are made.

func init() { builders["braintree"] = newBraintree }

type braintree struct {
	srv   *Server
	txns  map[string]object // by id
	refs  map[string]object // refunds by id
	keyed map[string]btKey
	known map[string]bool // every published Query and Mutation field
}

type btKey struct {
	input string
	id    string
}

// btResolver answers one top-level field.
type btResolver func(q *Req, args map[string]any) (any, *btErr)

type btErr struct {
	msg, class, legacy string
	input              []any
}

func newBraintree(srv *Server) Provider {
	p := &braintree{srv: srv, known: map[string]bool{}}
	if s := loadSpec("braintree"); s != nil {
		for _, o := range s.Operations {
			p.known[o] = true
		}
	}
	p.Reset()
	return p
}

func (p *braintree) Reset() {
	p.txns, p.refs, p.keyed = map[string]object{}, map[string]object{}, map[string]btKey{}
}

func (p *braintree) Info() Info {
	return Info{
		Name: "braintree", Title: "Braintree (GraphQL)", Kind: "payments", Pro: true,
		Override: []string{
			"GraphQL calls you write yourself: POST to AGNT_MOCK_BRAINTREE_URL + /graphql in place of https://payments.sandbox.braintree-api.com/graphql, with Authorization: Basic base64(public_key:private_key) and a Braintree-Version header",
			"The server SDKs (braintree-node, braintree_python, braintree-java and the rest) call an XML gateway Braintree does not document, so they cannot use the mock",
		},
		Webhooks: "Not sent. Braintree documents that a notification is a form POST of bt_signature and bt_payload, but not how they are signed or encoded, so the mock cannot make one your SDK would accept",
		Limits: []string{
			"Card transactions from the published fake-valid-*-nonce values only; the sandbox test amounts decide the outcome (2000.00-2999.99 processor declined, 3000.00-3000.99 failed, 5001.00 gateway rejected). Other published nonces get a 501",
			"A declined, failed or rejected charge returns the transaction with that status and no errors entry; Braintree documents the status, not the response shape",
			"Submitted transactions and refunds settle 2 seconds later; the settlement-declined amounts settle like any other",
			"A field the mock does not model is answered null, and the call log names it. An unsupported top-level field answers HTTP 501 and nothing is done, where Braintree always answers 200",
			"The card's brand comes from the nonce's name; its last 4 digits and expiry are the mock's own",
		},
	}
}

func (p *braintree) Env() [][2]string          { return nil }
func (p *braintree) Idempotency() *Idempotency { return nil }

func (p *braintree) Ops() []Op {
	ops := []Op{{Method: "POST", Path: "/graphql", Do: p.graphql, Own: true}}
	for _, f := range []struct{ kind, name, note string }{
		{"query", "ping", ""},
		{"mutation", "chargePaymentMethod", "Card nonces; the test amounts decide the outcome."},
		{"mutation", "authorizePaymentMethod", "Card nonces; the test amounts decide the outcome."},
		{"mutation", "captureTransaction", "Amount may be lower than authorized; no partial captures."},
		{"mutation", "voidTransaction", ""},
		{"mutation", "refundTransaction", "Settled transactions; full or partial amount."},
		{"mutation", "reverseTransaction", "Voids an unsettled transaction, refunds a settled one in full."},
	} {
		ops = append(ops, Op{Method: f.kind, Path: f.name, Do: p.graphql, Note: f.note})
	}
	return ops
}

func (p *braintree) resolvers(kind string) map[string]btResolver {
	if kind == "query" {
		return map[string]btResolver{"ping": func(*Req, map[string]any) (any, *btErr) { return "pong", nil }}
	}
	return map[string]btResolver{
		"chargePaymentMethod":    func(q *Req, a map[string]any) (any, *btErr) { return p.transact(q, a, "chargePaymentMethod", true) },
		"authorizePaymentMethod": func(q *Req, a map[string]any) (any, *btErr) { return p.transact(q, a, "authorizePaymentMethod", false) },
		"captureTransaction":     p.capture,
		"voidTransaction":        p.void,
		"refundTransaction":      p.refund,
		"reverseTransaction":     p.reverse,
	}
}

func (p *braintree) Fail(q *Req, why Failure, status int, msg string) Reply {
	class := map[Failure]string{FailUnsupported: "NOT_IMPLEMENTED", FailBadBody: "VALIDATION", FailFault: "INTERNAL", FailInFlight: "VALIDATION", FailPro: "AUTHORIZATION"}[why]
	if class == "" {
		class = "AUTHENTICATION"
	}
	return p.reply(status, nil, []any{object{"message": msg, "extensions": object{"errorClass": class}}})
}

func (p *braintree) Before(*Req) *Reply { return nil }

func (p *braintree) reply(status int, data any, errs []any) Reply {
	b := object{"extensions": object{"requestId": p.srv.set.ids.uuid()}}
	if data != nil {
		b["data"] = data
	}
	if len(errs) > 0 {
		b["errors"] = errs
	}
	return Reply{Status: status, Body: b}
}

var btVersion = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)

func (p *braintree) graphql(q *Req) Reply {
	fail := func(msg, class string) Reply {
		return p.reply(200, nil, []any{object{"message": msg, "extensions": object{"errorClass": class}}})
	}
	auth, basic := q.Header.Get("Authorization"), false
	if b, ok := strings.CutPrefix(auth, "Basic "); ok {
		raw, err := base64.StdEncoding.DecodeString(b)
		pub, priv, found := strings.Cut(string(raw), ":")
		basic = err == nil && found && pub != "" && priv != ""
	}
	if !basic && !strings.HasPrefix(auth, "Bearer ") {
		return fail("Authentication credentials are missing or invalid.", "AUTHENTICATION")
	}
	if !btVersion.MatchString(q.Header.Get("Braintree-Version")) {
		return fail("agnt mock: the Braintree-Version header is required, as a date (YYYY-MM-DD)", "VALIDATION")
	}
	src := str(q.Form["query"])
	if src == "" {
		return fail("The request body must contain a query.", "VALIDATION")
	}
	vars := asMap(q.Form["variables"])
	op, frags, err := parseGraphQL(src, str(q.Form["operationName"]))
	if err != nil {
		e := object{"message": err.Error(), "extensions": object{"errorClass": "VALIDATION"}}
		if g, ok := err.(*gqlError); ok && g.line > 0 {
			e["locations"] = []any{object{"line": g.line, "column": g.col}}
		}
		return p.reply(200, nil, []any{e})
	}
	if op.Kind == "subscription" {
		return p.Fail(q, FailUnsupported, 501, "agnt mock: subscriptions are not supported. Nothing was done")
	}
	x := &gqlExec{vars: vars, frags: frags, missing: map[string]bool{}}
	for _, v := range op.Vars {
		if _, ok := vars[v]; !ok {
			x.vars[v] = nil
		}
	}
	var top []*gqlField
	if err := catchGQL(func() { top = x.fields(op.Sel, map[string]string{"query": "Query", "mutation": "Mutation"}[op.Kind]) }); err != nil {
		return fail(err.Error(), "VALIDATION")
	}
	res := p.resolvers(op.Kind)
	// Check every top-level field before doing any of them.
	for _, f := range top {
		if f.Name == "__typename" || res[f.Name] != nil {
			continue
		}
		if p.known[op.Kind+" "+f.Name] {
			return p.Fail(q, FailUnsupported, 501, fmt.Sprintf("agnt mock: %s %s is not supported by the Braintree mock. Nothing was done. See the coverage table: mocks {action: \"coverage\", service: \"braintree\"}", op.Kind, f.Name))
		}
		return fail(fmt.Sprintf("Cannot query field %q on type %q.", f.Name, map[string]string{"query": "Query", "mutation": "Mutation"}[op.Kind]), "VALIDATION")
	}
	if op.Kind == "mutation" && !basic {
		return fail("agnt mock: money movement needs API key authentication (Authorization: Basic base64(public_key:private_key)); a tokenization key or client token is not enough", "AUTHORIZATION")
	}
	data, errs := object{}, []any{}
	for _, f := range top {
		key := f.Alias
		if key == "" {
			key = f.Name
		}
		if f.Name == "__typename" {
			data[key] = map[string]string{"query": "Query", "mutation": "Mutation"}[op.Kind]
			continue
		}
		v, e := res[f.Name](q, f.Args)
		if e != nil {
			data[key] = nil
			ext := object{"errorClass": e.class}
			if e.legacy != "" {
				ext["legacyCode"] = e.legacy
			}
			if e.input != nil {
				ext["inputPath"] = e.input
			}
			errs = append(errs, object{"message": e.msg, "locations": []any{object{"line": f.Line, "column": f.Col}}, "path": []any{key}, "extensions": ext})
			continue
		}
		if f.Sel != nil {
			if err := catchGQL(func() { v = x.project(v, f.Sel) }); err != nil {
				return fail(err.Error(), "VALIDATION")
			}
		}
		data[key] = v
	}
	if len(x.missing) > 0 {
		var names []string
		for n := range x.missing {
			names = append(names, n)
		}
		q.Note("fields the mock does not model, answered null: %s", strings.Join(sortedStrings(names), ", "))
	}
	return copyReply(p.reply(200, data, errs))
}

func catchGQL(f func()) (err error) {
	defer func() {
		if r := recover(); r != nil {
			e, ok := r.(*gqlError)
			if !ok {
				panic(r)
			}
			err = e
		}
	}()
	f()
	return nil
}

func sortedStrings(s []string) []string {
	for i := 1; i < len(s); i++ {
		for j := i; j > 0 && s[j] < s[j-1]; j-- {
			s[j], s[j-1] = s[j-1], s[j]
		}
	}
	return s
}

// --- transactions ------------------------------------------------------

// btBrands maps the published fake-valid-<brand>-nonce names to brand codes.
var btBrands = map[string]string{"visa": "VISA", "mastercard": "MASTERCARD", "amex": "AMERICAN_EXPRESS", "discover": "DISCOVER", "jcb": "JCB", "dinersclub": "DINERS", "maestro": "UK_MAESTRO"}

var btAmount = regexp.MustCompile(`^\d+(\.\d{1,3})?$`)

func (p *braintree) invalid(msg string, input ...any) *btErr {
	return &btErr{msg: msg, class: "VALIDATION", input: input}
}

func (p *braintree) now() string { return p.srv.set.Now().UTC().Format("2006-01-02T15:04:05.000000Z") }

func (p *braintree) money(v any, path ...any) (float64, *btErr) {
	s := str(v)
	if f, ok := v.(float64); ok {
		s = strconv.FormatFloat(f, 'f', -1, 64)
	}
	if !btAmount.MatchString(s) {
		return 0, p.invalid("Amount is an invalid format.", path...)
	}
	f, _ := strconv.ParseFloat(s, 64)
	if f <= 0 {
		return 0, p.invalid("Amount must be greater than zero.", path...)
	}
	return f, nil
}

func btMoney(f float64, cur string) object {
	return object{"__typename": "MonetaryAmount", "value": strconv.FormatFloat(f, 'f', 2, 64), "currencyCode": cur, "currencyIsoCode": cur}
}

func (p *braintree) event(status string, amt float64, cur string, extra object) object {
	e := object{"__typename": btEventType(status), "status": status, "timestamp": p.now(), "amount": btMoney(amt, cur), "terminal": false}
	for k, v := range extra {
		e[k] = v
	}
	return e
}

func btEventType(status string) string {
	var b strings.Builder
	for _, w := range strings.Split(strings.ToLower(status), "_") {
		if w != "" {
			b.WriteString(strings.ToUpper(w[:1]) + w[1:])
		}
	}
	return b.String() + "Event"
}

func (p *braintree) setStatus(o object, status string, amt float64, extra object) {
	o["status"] = status
	o["statusHistory"] = append([]any{p.event(status, amt, str(dig(o, "amount", "currencyCode")), extra)}, asList(o["statusHistory"])...)
}

// keyed replays an apiRequestKey: the same transaction in its current status
// when the input matches, an error when it does not.
func (p *braintree) keyedReplay(field string, args map[string]any) (object, *btErr, bool) {
	in := asMap(args["input"])
	k := str(in["apiRequestKey"])
	if k == "" {
		return nil, nil, false
	}
	b, _ := json.Marshal(in)
	prev, ok := p.keyed[field+"\x00"+k]
	if !ok {
		return nil, nil, false
	}
	if prev.input != string(b) {
		return nil, p.invalid("agnt mock: this apiRequestKey was used with different input values; Braintree requires the same input", "input", "apiRequestKey"), true
	}
	return p.txns[prev.id], nil, true
}

func (p *braintree) remember(field string, args map[string]any, id string) {
	in := asMap(args["input"])
	if k := str(in["apiRequestKey"]); k != "" {
		b, _ := json.Marshal(in)
		p.keyed[field+"\x00"+k] = btKey{input: string(b), id: id}
	}
}

func (p *braintree) transact(q *Req, args map[string]any, field string, submit bool) (any, *btErr) {
	if t, e, hit := p.keyedReplay(field, args); hit {
		if e != nil {
			return nil, e
		}
		q.Note("apiRequestKey repeated: the same transaction in its current status")
		return object{"__typename": "TransactionPayload", "clientMutationId": dig(args, "input", "clientMutationId"), "transaction": t}, nil
	}
	in := asMap(args["input"])
	if in == nil {
		return nil, p.invalid("Variable 'input' has an invalid value: it must be provided.", "input")
	}
	nonce := str(in["paymentMethodId"])
	if nonce == "" {
		return nil, p.invalid("paymentMethodId is required.", "input", "paymentMethodId")
	}
	brand := ""
	if strings.HasPrefix(nonce, "fake-valid-") && strings.HasSuffix(nonce, "-nonce") || nonce == "fake-valid-nonce" {
		brand = "VISA"
		if b := btBrands[strings.TrimSuffix(strings.TrimPrefix(nonce, "fake-valid-"), "-nonce")]; b != "" {
			brand = b
		}
	}
	if brand == "" {
		if strings.HasPrefix(nonce, "fake-") {
			return nil, &btErr{msg: "agnt mock: " + clip(nonce, 80) + " is a published sandbox nonce the mock does not support; it takes the fake-valid-*-nonce card nonces", class: "NOT_IMPLEMENTED", input: []any{"input", "paymentMethodId"}}
		}
		q.Note("paymentMethodId is not a published Braintree sandbox nonce; refused and not recorded")
		// The documented answer for a payment method the gateway cannot use.
		return nil, &btErr{msg: "Unknown or expired single-use payment method.", class: "VALIDATION", legacy: "91565", input: []any{"input", "paymentMethodId"}}
	}
	tx := asMap(in["transaction"])
	amt, bad := p.money(tx["amount"], "input", "transaction", "amount")
	if bad != nil {
		return nil, bad
	}
	cur, legacy := "USD", p.srv.set.ids.str("abcdefghijklmnopqrstuvwxyz0123456789", 8)
	now := p.now()
	t := object{
		"__typename": "Transaction", "id": base64.RawStdEncoding.EncodeToString([]byte("transaction_" + legacy)), "legacyId": legacy,
		"createdAt": now, "amount": btMoney(amt, cur), "merchantAccountId": orDefault(str(tx["merchantAccountId"]), "agnt_mock_usd"),
		"merchantId": "agntmockmerchant", "orderId": tx["orderId"], "purchaseOrderNumber": tx["purchaseOrderNumber"], "channel": tx["channel"],
		"customFields": nil, "refunds": []any{}, "statusHistory": []any{},
		"paymentMethodSnapshot": object{"__typename": "CreditCardDetails", "brandCode": brand, "last4": "1881", "bin": "401288",
			"expirationMonth": "12", "expirationYear": strconv.Itoa(p.srv.set.Now().Year() + 4), "cardholderName": nil},
	}
	// The sandbox test amounts (developer.paypal.com/braintree/docs/reference/general/testing).
	cents := int(math.Round(amt * 100))
	resp := func(code, msg string) {
		r := object{"__typename": "TransactionAuthorizationProcessorResponse", "legacyCode": code, "message": msg, "cvvResponse": nil, "avsPostalCodeResponse": nil, "avsStreetAddressResponse": nil}
		t["processorAuthorizationResponse"], t["processorResponse"] = r, r
	}
	switch {
	case cents >= 200000 && cents <= 299999:
		code := strconv.Itoa(cents / 100)
		resp(code, "Processor declined (agnt mock: sandbox test amount)")
		p.setStatus(t, "PROCESSOR_DECLINED", amt, object{"processorResponse": t["processorAuthorizationResponse"]})
		q.Note("amount %s is a sandbox decline amount: processor response %s", str(dig(t, "amount", "value")), code)
	case cents >= 300000 && cents <= 300099:
		resp("3000", "Processor network unavailable (agnt mock: sandbox test amount)")
		p.setStatus(t, "FAILED", amt, nil)
		q.Note("amount %s is the sandbox failure amount: processor response 3000", str(dig(t, "amount", "value")))
	case cents == 500100:
		p.setStatus(t, "GATEWAY_REJECTED", amt, nil)
		q.Note("amount 5001.00 is the sandbox gateway rejection amount (application incomplete)")
	default:
		resp("1000", "Approved")
		p.setStatus(t, "AUTHORIZED", amt, object{"processorResponse": t["processorAuthorizationResponse"]})
		if submit {
			p.submit(t, amt)
		}
	}
	p.txns[str(t["id"])] = t
	p.remember(field, args, str(t["id"]))
	return object{"__typename": "TransactionPayload", "clientMutationId": in["clientMutationId"], "transaction": t}, nil
}

// submit moves a transaction to SUBMITTED_FOR_SETTLEMENT; it settles after
// asyncDelay, as the sandbox amounts below 2000.00 are documented to.
func (p *braintree) submit(o object, amt float64) {
	p.setStatus(o, "SUBMITTED_FOR_SETTLEMENT", amt, nil)
	p.srv.after(asyncDelay, func() {
		if o["status"] == "SUBMITTED_FOR_SETTLEMENT" {
			p.setStatus(o, "SETTLED", amt, nil)
		}
	})
}

func (p *braintree) find(args map[string]any) (object, *btErr) {
	id := str(dig(args, "input", "transactionId"))
	if id == "" {
		return nil, p.invalid("transactionId is required.", "input", "transactionId")
	}
	t := p.txns[id]
	if t == nil {
		return nil, &btErr{msg: "An object with this ID was not found.", class: "NOT_FOUND", input: []any{"input", "transactionId"}}
	}
	return t, nil
}

func btValue(o object) float64 {
	f, _ := strconv.ParseFloat(str(dig(o, "amount", "value")), 64)
	return f
}

func (p *braintree) capture(q *Req, args map[string]any) (any, *btErr) {
	t, e := p.find(args)
	if e != nil {
		return nil, e
	}
	if t["status"] != "AUTHORIZED" {
		return nil, p.invalid("Transaction can only be captured if status is AUTHORIZED; it is "+str(t["status"])+".", "input", "transactionId")
	}
	amt := btValue(t)
	if v := dig(args, "input", "transaction", "amount"); v != nil {
		a, bad := p.money(v, "input", "transaction", "amount")
		if bad != nil {
			return nil, bad
		}
		if a > amt {
			return nil, p.invalid("Settlement amount cannot be more than the authorized amount.", "input", "transaction", "amount")
		}
		amt = a
		t["amount"] = btMoney(a, str(dig(t, "amount", "currencyCode")))
	}
	p.submit(t, amt)
	return object{"__typename": "TransactionPayload", "clientMutationId": dig(args, "input", "clientMutationId"), "transaction": t}, nil
}

func (p *braintree) voidable(t object) bool {
	return t["status"] == "AUTHORIZED" || t["status"] == "SUBMITTED_FOR_SETTLEMENT"
}

func (p *braintree) void(q *Req, args map[string]any) (any, *btErr) {
	t, e := p.find(args)
	if e != nil {
		return nil, e
	}
	if !p.voidable(t) {
		return nil, p.invalid("Transaction can only be voided if status is AUTHORIZED or SUBMITTED_FOR_SETTLEMENT; it is "+str(t["status"])+".", "input", "transactionId")
	}
	p.setStatus(t, "VOIDED", btValue(t), nil)
	return object{"__typename": "VoidTransactionPayload", "clientMutationId": dig(args, "input", "clientMutationId"), "transaction": t}, nil
}

func (p *braintree) refundOf(t object, amt float64, in map[string]any) (object, *btErr) {
	if t["status"] != "SETTLED" && t["status"] != "SETTLING" {
		return nil, p.invalid("Cannot refund a transaction unless it is settled; it is "+str(t["status"])+".", "input", "transactionId")
	}
	done := 0.0
	for _, r := range asList(t["refunds"]) {
		done += btValue(asMap(r))
	}
	if math.Round((done+amt)*100) > math.Round(btValue(t)*100) {
		return nil, p.invalid("Refund amount is too large.", "input", "refund", "amount")
	}
	legacy := p.srv.set.ids.str("abcdefghijklmnopqrstuvwxyz0123456789", 8)
	cur := str(dig(t, "amount", "currencyCode"))
	r := object{"__typename": "Refund", "id": base64.RawStdEncoding.EncodeToString([]byte("refund_" + legacy)), "legacyId": legacy, "createdAt": p.now(),
		"amount": btMoney(amt, cur), "orderId": in["orderId"], "merchantAccountId": t["merchantAccountId"], "merchantId": t["merchantId"],
		"paymentMethodSnapshot": t["paymentMethodSnapshot"], "statusHistory": []any{}, "refundedTransaction": t}
	p.submit(r, amt)
	t["refunds"] = append(asList(t["refunds"]), r)
	p.refs[str(r["id"])] = r
	return r, nil
}

func (p *braintree) refund(q *Req, args map[string]any) (any, *btErr) {
	t, e := p.find(args)
	if e != nil {
		return nil, e
	}
	in := asMap(dig(args, "input", "refund"))
	amt := btValue(t)
	for _, r := range asList(t["refunds"]) {
		amt -= btValue(asMap(r))
	}
	if v := in["amount"]; v != nil {
		a, bad := p.money(v, "input", "refund", "amount")
		if bad != nil {
			return nil, bad
		}
		amt = a
	}
	r, e := p.refundOf(t, amt, in)
	if e != nil {
		return nil, e
	}
	return object{"__typename": "RefundTransactionPayload", "clientMutationId": dig(args, "input", "clientMutationId"), "refund": r}, nil
}

func (p *braintree) reverse(q *Req, args map[string]any) (any, *btErr) {
	t, e := p.find(args)
	if e != nil {
		return nil, e
	}
	var rev object
	if p.voidable(t) {
		p.setStatus(t, "VOIDED", btValue(t), nil)
		rev = t
	} else {
		if len(asList(t["refunds"])) > 0 {
			return nil, p.invalid("agnt mock: a transaction that was already partly refunded cannot be reversed here; refund the rest with refundTransaction", "input", "transactionId")
		}
		r, e := p.refundOf(t, btValue(t), nil)
		if e != nil {
			return nil, e
		}
		rev = r
	}
	return object{"__typename": "ReverseTransactionPayload", "clientMutationId": dig(args, "input", "clientMutationId"), "reversal": rev}, nil
}
