package mocks

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"slices"
	"strings"
	"time"
)

// Square: the Payments and Refunds APIs, built from Square's published
// OpenAPI description (github.com/square/connect-api-specification) and the
// Sandbox test values page (developer.squareup.com/docs/devtools/sandbox/payments).

func init() { builders["square"] = newSquare }

type square struct {
	srv      *Server
	payments map[string]object
	refunds  map[string]object
	order    []string // payment ids, oldest first
	rorder   []string // refund ids, oldest first
	keys     map[string]sqKey
	sigKey   string
	location string
	merchant string
}

// sqKey is an idempotency key: Square takes it in the body, not a header.
type sqKey struct {
	body    string
	reply   Reply
	payment string
}

// sqCard is a published Sandbox card token. err is the documented failure.
type sqCard struct {
	err, field, detail string
}

// The card tokens the Sandbox page publishes for CreatePayment. The page names
// each failure ("Bad CVV"); the code is the ErrorCode whose description says
// the same thing.
var sqCards = map[string]*sqCard{
	"cnon:card-nonce-ok":                  {},
	"cnon:card-nonce-declined":            {err: "CARD_DECLINED", detail: "Card declined."},
	"cnon:card-nonce-rejected-cvv":        {err: "CVV_FAILURE", detail: "Card verification code check failed."},
	"cnon:card-nonce-rejected-postalcode": {err: "ADDRESS_VERIFICATION_FAILURE", detail: "Postal code check failed."},
	"cnon:card-nonce-rejected-expiration": {err: "INVALID_EXPIRATION", detail: "Card expiration date is invalid."},
	"cnon:card-nonce-already-used":        {err: "CARD_TOKEN_USED", detail: "Card nonce already used; please request new nonce."},
}

// Published Sandbox sources the mock does not take: they get a 501, not a
// pretend success.
var sqOtherSources = []string{"cnon:gift-card-", "ccof:", "bnon:", "wnon:", "cnon:card-edit-"}

func newSquare(srv *Server) Provider {
	q := &square{srv: srv, sigKey: stableSecret(srv, ""), location: "LAGNTMOCK0001", merchant: "MAGNTMOCK0001"}
	q.Reset()
	return q
}

func (p *square) Reset() {
	p.payments, p.refunds, p.order, p.rorder, p.keys = map[string]object{}, map[string]object{}, nil, nil, map[string]sqKey{}
}

func (p *square) Info() Info {
	return Info{
		Name: "square", Title: "Square", Kind: "payments", Pro: true,
		Override: []string{
			"REST calls you write yourself: use AGNT_MOCK_SQUARE_URL in place of https://connect.squareupsandbox.com",
			"A Square SDK: pass AGNT_MOCK_SQUARE_URL as the client's base URL or environment, where your SDK version takes one",
		},
		Webhooks: "x-square-hmacsha256-signature: base64 HMAC-SHA256 of the notification URL followed by the raw body, keyed with AGNT_MOCK_SQUARE_WEBHOOK_SIGNATURE_KEY; the notification URL is the webhook set for the mock",
		Limits: []string{
			"Card payments from the published Sandbox card tokens only (cnon:card-nonce-*). Gift cards, cards on file, ACH, Afterpay and Cash App tokens get a 501",
			"Declines answer HTTP 400 with the FAILED payment; Square documents only that errors are 400 to 599",
			"The card's brand and last 4 digits are the mock's own, not what the Sandbox returns",
			"No orders, tips, app fees, delayed-capture timers or risk evaluation; a refund settles 2 seconds after it is made",
		},
	}
}

func (p *square) Env() [][2]string {
	return [][2]string{{envName(p.srv.cfg.Name) + "_WEBHOOK_SIGNATURE_KEY", p.sigKey}}
}

// Idempotency is handled by the provider: the key is in the body.
func (p *square) Idempotency() *Idempotency { return nil }

func sqErr(status int, category, code, detail, field string) Reply {
	e := object{"category": category, "code": code, "detail": detail}
	if field != "" {
		e["field"] = field
	}
	return Reply{Status: status, Body: object{"errors": []any{e}}}
}

func (p *square) Fail(q *Req, why Failure, status int, msg string) Reply {
	switch why {
	case FailUnsupported:
		return sqErr(501, "API_ERROR", "NOT_IMPLEMENTED", msg, "")
	case FailBadBody:
		return sqErr(400, "INVALID_REQUEST_ERROR", "BAD_REQUEST", msg, "")
	case FailInFlight:
		return sqErr(409, "INVALID_REQUEST_ERROR", "CONFLICT", msg, "")
	case FailFault:
		if status == 429 {
			return sqErr(429, "RATE_LIMIT_ERROR", "RATE_LIMITED", msg, "")
		}
		return sqErr(status, "API_ERROR", "INTERNAL_SERVER_ERROR", msg, "")
	}
	return sqErr(status, "AUTHENTICATION_ERROR", "UNAUTHORIZED", msg, "")
}

func (p *square) Before(q *Req) *Reply {
	if strings.TrimPrefix(q.Header.Get("Authorization"), "Bearer ") == "" || !strings.HasPrefix(q.Header.Get("Authorization"), "Bearer ") {
		r := sqErr(401, "AUTHENTICATION_ERROR", "UNAUTHORIZED", "This request could not be authorized.", "")
		return &r
	}
	return nil
}

func (p *square) Ops() []Op {
	return []Op{
		{Method: "POST", Path: "/v2/payments", Do: p.create, Note: "Card tokens only; no orders, tips or app fees."},
		{Method: "GET", Path: "/v2/payments", Do: p.list, Note: "Newest first; filters location_id and limit; one page."},
		{Method: "GET", Path: "/v2/payments/{payment_id}", Do: p.get},
		{Method: "POST", Path: "/v2/payments/{payment_id}/complete", Do: p.complete},
		{Method: "POST", Path: "/v2/payments/{payment_id}/cancel", Do: p.cancel},
		{Method: "POST", Path: "/v2/payments/cancel", Do: p.cancelByKey},
		{Method: "POST", Path: "/v2/refunds", Do: p.refund, Note: "Refunds of a payment only; no unlinked refunds."},
		{Method: "GET", Path: "/v2/refunds", Do: p.listRefunds, Note: "Newest first; filters location_id, status and limit; one page."},
		{Method: "GET", Path: "/v2/refunds/{refund_id}", Do: p.getRefund},
	}
}

func (p *square) now() string { return p.srv.set.Now().UTC().Format("2006-01-02T15:04:05.000Z") }

func (p *square) newID() string { return p.srv.set.ids.str(alnum, 29) }

func (p *square) notFound(what, id string) Reply {
	return sqErr(404, "INVALID_REQUEST_ERROR", "NOT_FOUND", "Could not find "+what+" with id: "+clip(redact(id), 60), "")
}

func (p *square) missing(field string) Reply {
	return sqErr(400, "INVALID_REQUEST_ERROR", "MISSING_REQUIRED_PARAMETER", "Field must be set", field)
}

// replay answers a repeated idempotency key: the first answer when the body is
// the same, IDEMPOTENCY_KEY_REUSED when it is not.
func (p *square) replay(q *Req, op, key string) (Reply, bool) {
	k, ok := p.keys[op+"\x00"+key]
	if !ok {
		return Reply{}, false
	}
	if k.body != string(q.Raw) {
		return sqErr(400, "INVALID_REQUEST_ERROR", "IDEMPOTENCY_KEY_REUSED", "The idempotency key can only be retried with the same request data.", "idempotency_key"), true
	}
	q.Note("idempotency key %q: the first answer again", clip(key, 40))
	return k.reply, true
}

// copyReply freezes a reply's body so a replay answers what was sent then.
func copyReply(r Reply) Reply {
	b, _ := json.Marshal(r.Body)
	var v any
	json.Unmarshal(b, &v)
	r.Body = v
	return r
}

func (p *square) money(v any, field string) (object, *Reply) {
	m := asMap(v)
	if m == nil {
		r := p.missing(field)
		return nil, &r
	}
	amt, cur := toInt(m["amount"]), strings.ToUpper(str(m["currency"]))
	if amt <= 0 {
		r := sqErr(400, "INVALID_REQUEST_ERROR", "INVALID_VALUE", "Amount must be greater than zero.", field+".amount")
		return nil, &r
	}
	if len(cur) != 3 {
		r := sqErr(400, "INVALID_REQUEST_ERROR", "INVALID_VALUE", "Currency must be a three-letter ISO 4217 code.", field+".currency")
		return nil, &r
	}
	return object{"amount": amt, "currency": cur}, nil
}

func (p *square) create(q *Req) Reply {
	key, source := str(q.Form["idempotency_key"]), str(q.Form["source_id"])
	if key == "" {
		return p.missing("idempotency_key")
	}
	if r, ok := p.replay(q, "payment", key); ok {
		return r
	}
	if source == "" {
		return p.missing("source_id")
	}
	card := sqCards[source]
	if card == nil {
		for _, pre := range sqOtherSources {
			if strings.HasPrefix(source, pre) {
				return p.Fail(q, FailUnsupported, 501, "agnt mock: Square source "+clip(source, 60)+" is a published Sandbox value the mock does not support; it takes the cnon:card-nonce-* card tokens")
			}
		}
		// Never echo or log what might be real card data.
		q.Note("source_id is not a published Square Sandbox card token; refused and not recorded")
		return sqErr(400, "INVALID_REQUEST_ERROR", "INVALID_CARD_DATA", "agnt mock: only the published Square Sandbox card tokens are accepted (cnon:card-nonce-ok and the documented failure tokens)", "source_id")
	}
	amt, bad := p.money(q.Form["amount_money"], "amount_money")
	if bad != nil {
		return *bad
	}
	auto := true
	if v, ok := q.Form["autocomplete"].(bool); ok {
		auto = v
	}
	action := strings.ToUpper(str(q.Form["delay_action"]))
	if action == "" {
		action = "CANCEL"
	}
	if action != "CANCEL" && action != "COMPLETE" {
		return sqErr(400, "INVALID_REQUEST_ERROR", "INVALID_VALUE", "delay_action must be CANCEL or COMPLETE.", "delay_action")
	}
	now := p.now()
	id := p.newID()
	pay := object{
		"id": id, "created_at": now, "updated_at": now,
		"amount_money": amt, "total_money": amt, "approved_money": amt,
		"source_type": "CARD", "location_id": orDefault(str(q.Form["location_id"]), p.location),
		"order_id": p.newID(), "receipt_number": id[:4],
		"delay_action": action, "version_token": p.newID(),
		"card_details": object{
			"status": "CAPTURED", "entry_method": "KEYED", "cvv_status": "CVV_ACCEPTED", "avs_status": "AVS_ACCEPTED",
			"statement_description": "SQ *AGNT MOCK",
			"card":                  object{"card_brand": "VISA", "last_4": "1111", "exp_month": 12, "exp_year": p.srv.set.Now().Year() + 4, "card_type": "CREDIT", "prepaid_type": "NOT_PREPAID", "bin": "411111", "fingerprint": "sq-1-agnt-mock"},
			"card_payment_timeline": object{"authorized_at": now, "captured_at": now},
		},
		"application_details": object{"square_product": "ECOMMERCE_API", "application_id": "sandbox-sq0idb-agnt-mock"},
		"status":              "COMPLETED",
	}
	for _, k := range []string{"reference_id", "note", "customer_id", "buyer_email_address"} {
		if v := str(q.Form[k]); v != "" {
			pay[k] = v
		}
	}
	if d := str(q.Form["delay_duration"]); d != "" {
		pay["delay_duration"] = d
	}
	cd := pay["card_details"].(object)
	var reply Reply
	switch {
	case card.err != "":
		pay["status"] = "FAILED"
		pay["approved_money"] = object{"amount": 0, "currency": amt["currency"]}
		cd["status"] = "FAILED"
		delete(cd, "card_payment_timeline")
		switch card.err {
		case "CVV_FAILURE":
			cd["cvv_status"] = "CVV_REJECTED"
		case "ADDRESS_VERIFICATION_FAILURE":
			cd["avs_status"] = "AVS_REJECTED"
		}
		e := object{"category": "PAYMENT_METHOD_ERROR", "code": card.err, "detail": card.detail}
		cd["errors"] = []any{e}
		reply = Reply{Status: 400, Body: object{"errors": []any{e}, "payment": pay}}
		q.Note("%s: the documented %s failure", source, card.err)
	case !auto:
		pay["status"] = "APPROVED"
		cd["status"] = "AUTHORIZED"
		delete(cd["card_payment_timeline"].(object), "captured_at")
		reply = Reply{Status: 200, Body: object{"payment": pay}}
	default:
		reply = Reply{Status: 200, Body: object{"payment": pay}}
	}
	if card.err != "CARD_TOKEN_USED" {
		p.payments[id] = pay
		p.order = append(p.order, id)
		p.emit("payment.created", "payment", id, pay)
	}
	reply = copyReply(reply)
	p.keys["payment\x00"+key] = sqKey{body: string(q.Raw), reply: reply, payment: id}
	return reply
}

func (p *square) payment(q *Req) (object, *Reply) {
	id := q.Path["payment_id"]
	pay := p.payments[id]
	if pay == nil {
		r := p.notFound("payment", id)
		return nil, &r
	}
	return pay, nil
}

func (p *square) get(q *Req) Reply {
	pay, bad := p.payment(q)
	if bad != nil {
		return *bad
	}
	return Reply{Status: 200, Body: object{"payment": pay}}
}

func (p *square) list(q *Req) Reply {
	loc, limit := q.Query.Get("location_id"), limitOf(q.Query.Get("limit"), 100)
	out := []any{}
	for _, id := range slices.Backward(p.order) {
		pay := p.payments[id]
		if loc != "" && pay["location_id"] != loc {
			continue
		}
		if len(out) == limit {
			break
		}
		out = append(out, pay)
	}
	body := object{}
	if len(out) > 0 {
		body["payments"] = out
	}
	return Reply{Status: 200, Body: body}
}

func limitOf(s string, max int) int {
	n := int(toInt(jsonNumber(s)))
	if n <= 0 || n > max {
		return max
	}
	return n
}

func jsonNumber(s string) any {
	var v any
	if json.Unmarshal([]byte(s), &v) != nil {
		return nil
	}
	return v
}

func (p *square) wrongState(pay object, want string) Reply {
	return sqErr(400, "INVALID_REQUEST_ERROR", "BAD_REQUEST", "Payment "+str(pay["id"])+" is "+str(pay["status"])+"; only an APPROVED payment can be "+want+".", "")
}

func (p *square) touch(pay object) {
	pay["updated_at"] = p.now()
	pay["version_token"] = p.newID()
}

func (p *square) complete(q *Req) Reply {
	pay, bad := p.payment(q)
	if bad != nil {
		return *bad
	}
	if pay["status"] != "APPROVED" {
		return p.wrongState(pay, "completed")
	}
	if v := str(q.Form["version_token"]); v != "" && v != pay["version_token"] {
		return sqErr(400, "INVALID_REQUEST_ERROR", "BAD_REQUEST", "The version_token does not match the payment's current version.", "version_token")
	}
	cd := pay["card_details"].(object)
	pay["status"], cd["status"] = "COMPLETED", "CAPTURED"
	cd["card_payment_timeline"].(object)["captured_at"] = p.now()
	p.touch(pay)
	p.emit("payment.updated", "payment", str(pay["id"]), pay)
	return Reply{Status: 200, Body: object{"payment": pay}}
}

func (p *square) cancelPayment(pay object) Reply {
	if pay["status"] != "APPROVED" {
		return p.wrongState(pay, "canceled")
	}
	cd := pay["card_details"].(object)
	pay["status"], cd["status"] = "CANCELED", "VOIDED"
	pay["approved_money"] = object{"amount": 0, "currency": asMap(pay["amount_money"])["currency"]}
	cd["card_payment_timeline"].(object)["voided_at"] = p.now()
	p.touch(pay)
	p.emit("payment.updated", "payment", str(pay["id"]), pay)
	return Reply{Status: 200, Body: object{"payment": pay}}
}

func (p *square) cancel(q *Req) Reply {
	pay, bad := p.payment(q)
	if bad != nil {
		return *bad
	}
	return p.cancelPayment(pay)
}

// cancelByKey voids the payment a CreatePayment with this key made; an unknown
// key is answered with an empty success, as Square documents for a create that
// never reached it.
func (p *square) cancelByKey(q *Req) Reply {
	key := str(q.Form["idempotency_key"])
	if key == "" {
		return p.missing("idempotency_key")
	}
	k, ok := p.keys["payment\x00"+key]
	if !ok || p.payments[k.payment] == nil {
		return Reply{Status: 200, Body: object{}}
	}
	if r := p.cancelPayment(p.payments[k.payment]); r.Status != 200 {
		return r
	}
	return Reply{Status: 200, Body: object{}}
}

func (p *square) refund(q *Req) Reply {
	key := str(q.Form["idempotency_key"])
	if key == "" {
		return p.missing("idempotency_key")
	}
	if r, ok := p.replay(q, "refund", key); ok {
		return r
	}
	amt, bad := p.money(q.Form["amount_money"], "amount_money")
	if bad != nil {
		return *bad
	}
	pid := str(q.Form["payment_id"])
	if pid == "" {
		if q.Form["unlinked"] == true {
			return p.Fail(q, FailUnsupported, 501, "agnt mock: unlinked refunds are not supported; refund a payment by payment_id")
		}
		return p.missing("payment_id")
	}
	pay := p.payments[pid]
	if pay == nil {
		return p.notFound("payment", pid)
	}
	if pay["status"] != "COMPLETED" {
		return sqErr(400, "REFUND_ERROR", "PAYMENT_NOT_REFUNDABLE", "Payment "+pid+" is "+str(pay["status"])+"; only a COMPLETED payment can be refunded.", "payment_id")
	}
	paid := asMap(pay["amount_money"])
	if amt["currency"] != paid["currency"] {
		return sqErr(400, "REFUND_ERROR", "CURRENCY_MISMATCH", "The refund currency must match the payment's currency.", "amount_money.currency")
	}
	done := toInt(dig(pay, "refunded_money", "amount"))
	if done+toInt(amt["amount"]) > toInt(paid["amount"]) {
		return sqErr(400, "REFUND_ERROR", "REFUND_AMOUNT_INVALID", "The requested refund amount exceeds the amount available to refund.", "amount_money.amount")
	}
	now := p.now()
	id := pid + "_" + p.srv.set.ids.str(alnum, 29)
	r := object{"id": id, "status": "PENDING", "location_id": pay["location_id"], "amount_money": amt, "payment_id": pid, "order_id": pay["order_id"],
		"destination_type": "CARD", "created_at": now, "updated_at": now}
	if v := str(q.Form["reason"]); v != "" {
		r["reason"] = v
	}
	p.refunds[id] = r
	p.rorder = append(p.rorder, id)
	pay["refunded_money"] = object{"amount": done + toInt(amt["amount"]), "currency": paid["currency"]}
	ids, _ := pay["refund_ids"].([]any)
	pay["refund_ids"] = append(ids, id)
	p.touch(pay)
	p.emit("refund.created", "refund", id, r)
	p.emit("payment.updated", "payment", pid, pay)
	p.srv.after(asyncDelay, func() {
		if r["status"] == "PENDING" {
			r["status"], r["updated_at"] = "COMPLETED", p.now()
			p.emit("refund.updated", "refund", id, r)
		}
	})
	reply := copyReply(Reply{Status: 200, Body: object{"refund": r}})
	p.keys["refund\x00"+key] = sqKey{body: string(q.Raw), reply: reply}
	return reply
}

func (p *square) getRefund(q *Req) Reply {
	id := q.Path["refund_id"]
	r := p.refunds[id]
	if r == nil {
		return p.notFound("refund", id)
	}
	return Reply{Status: 200, Body: object{"refund": r}}
}

func (p *square) listRefunds(q *Req) Reply {
	loc, status, limit := q.Query.Get("location_id"), q.Query.Get("status"), limitOf(q.Query.Get("limit"), 100)
	out := []any{}
	for _, id := range slices.Backward(p.rorder) {
		r := p.refunds[id]
		if (loc != "" && r["location_id"] != loc) || (status != "" && r["status"] != status) {
			continue
		}
		if len(out) == limit {
			break
		}
		out = append(out, r)
	}
	body := object{}
	if len(out) > 0 {
		body["refunds"] = out
	}
	return Reply{Status: 200, Body: body}
}

// emit sends a webhook in Square's event shape, signed as Square documents.
func (p *square) emit(typ, kind, id string, o object) {
	ev := object{"merchant_id": p.merchant, "type": typ, "event_id": p.srv.set.ids.uuid(), "created_at": p.now(),
		"data": object{"type": kind, "id": id, "object": object{kind: o}}}
	body, _ := json.Marshal(ev)
	p.srv.set.hooks.Emit(&Event{ID: str(ev["event_id"]), Service: p.srv.cfg.Name, Type: typ, URL: p.srv.cfg.Webhook, Body: body, CType: "application/json",
		Sign: func(b []byte, _ time.Time) map[string]string {
			return map[string]string{"x-square-hmacsha256-signature": sqSign(p.sigKey, p.srv.cfg.Webhook, b)}
		}})
}

// sqSign is Square's webhook signature: base64(HMAC-SHA256(key, url + body)).
func sqSign(key, url string, body []byte) string {
	m := hmac.New(sha256.New, []byte(key))
	m.Write([]byte(url))
	m.Write(body)
	return base64.StdEncoding.EncodeToString(m.Sum(nil))
}
