package mocks

import (
	"regexp"
	"slices"
	"strings"
)

var currencyRe = regexp.MustCompile(`^[a-z]{3}$`)

const maxAmount = 99999999

// amount checks a charge amount.
func (s *stripe) amount(q *Req, name string) (int64, *Reply) {
	n, ok, bad := s.whole(q, name)
	if bad != nil {
		return 0, bad
	}
	if !ok {
		r := s.missing(name)
		return 0, &r
	}
	if n < 1 {
		r := s.err(400, "invalid_request_error", "parameter_invalid_integer", name, "This value must be greater than or equal to 1.")
		return 0, &r
	}
	if n > maxAmount {
		r := s.err(400, "invalid_request_error", "amount_too_large", name, "Amount must be no more than $999,999.99")
		return 0, &r
	}
	return n, nil
}

func (s *stripe) currency(q *Req) (string, *Reply) {
	c := strings.ToLower(s.text(q, "currency"))
	if c == "" {
		r := s.missing("currency")
		return "", &r
	}
	if !currencyRe.MatchString(c) {
		r := s.err(400, "invalid_request_error", "", "currency", "Invalid currency: "+clip(c, 20)+".")
		return "", &r
	}
	return c, nil
}

// oneOf refuses a value the provider does not list, and fails loudly for one
// it does list but the mock does not do.
func (s *stripe) oneOf(q *Req, name, def string, does []string, documented ...string) (string, *Reply) {
	v := s.text(q, name)
	if v == "" {
		return def, nil
	}
	for _, d := range does {
		if v == d {
			return v, nil
		}
	}
	for _, d := range documented {
		if v == d {
			r := s.Fail(q, FailUnsupported, 501, "agnt mock: "+name+"="+v+" is not supported")
			return "", &r
		}
	}
	r := s.err(400, "invalid_request_error", "", name, "Invalid "+name+": must be one of "+strings.Join(append(does, documented...), ", "))
	return "", &r
}

func (s *stripe) customer(q *Req) (string, *Reply) {
	id := s.text(q, "customer")
	if id != "" && s.get(id, "customer") == nil {
		r := s.noSuch("customer", id, "customer")
		return "", &r
	}
	return id, nil
}

// --- payment methods --------------------------------------------------

// gateFreeCard refuses a failure/chaos test card, or a bank method, on the
// free tier — so a decline, 3-D Secure, dispute, delayed settlement or
// SEPA/iDEAL test never silently passes as a plain successful payment. Plain
// success cards stay free. It returns nil when advanced_testing is granted.
func (s *stripe) gateFreeCard(q *Req, c *testCard) *Reply {
	if c == nil || s.srv.advanced() {
		return nil
	}
	if c.kind != "" {
		r := s.srv.proRefused(q, "SEPA Direct Debit and iDEAL")
		return &r
	}
	// Any non-success card is a failure or chaos mode: a decline (code or
	// decline set), a 3-D Secure challenge (auth), a dispute, or a refund that
	// does not clear. Refusing loudly keeps a decline/3DS/dispute test from
	// ever reading as a quiet success it never really ran.
	if c.code != "" || c.decline != "" || c.auth != "" || c.dispute != "" || c.refund != "" {
		r := s.srv.proRefused(q, "the failure and chaos test cards (decline, 3-D Secure, dispute, refund)")
		return &r
	}
	return nil
}

func (s *stripe) newPM(c *testCard) object {
	return object{"id": s.id("pm_"), "object": "payment_method", "type": "card", "created": s.now(), "livemode": false, "customer": nil,
		"allow_redisplay": "unspecified", "metadata": object{},
		"billing_details": object{"address": object{"city": nil, "country": nil, "line1": nil, "line2": nil, "postal_code": nil, "state": nil}, "email": nil, "name": nil, "phone": nil, "tax_id": nil},
		"card":            cardDetails(c, s.srv.set.Now().Year()+4), "_card": c.number}
}

func cardDetails(c *testCard, year int) object {
	return object{"brand": c.brand, "country": c.country, "display_brand": c.brand, "exp_month": 12, "exp_year": year, "funding": c.funding, "last4": c.last4(),
		"fingerprint": "mock" + c.last4(), "generated_from": nil, "wallet": nil, "regulated_status": "unregulated",
		"checks":   object{"address_line1_check": nil, "address_postal_code_check": nil, "cvc_check": "pass"},
		"networks": object{"available": []any{c.brand}, "preferred": nil}, "three_d_secure_usage": object{"supported": true}}
}

// resolvePM finds a payment method, or makes one from a pm_card_ name.
func (s *stripe) resolvePM(q *Req, id, param string) (object, *Reply) {
	if c := cardByPM[id]; c != nil && strings.HasPrefix(id, "pm_card_") {
		if bad := s.gateFreeCard(q, c); bad != nil {
			return nil, bad
		}
		return s.keep(s.newPM(c)), nil
	}
	if m := sepaTokenRe.FindStringSubmatch(id); m != nil && sepaTokens[m[1]] != "" {
		b := banks[sepaTokens[m[1]]]
		if bad := s.gateFreeCard(q, b); bad != nil {
			return nil, bad
		}
		return s.keep(s.newBankPM(b)), nil
	}
	if n := achTokens[strings.TrimPrefix(id, "pm_usBankAccount_")]; strings.HasPrefix(id, "pm_usBankAccount_") && n != "" {
		b := banks[n]
		if bad := s.gateFreeCard(q, b); bad != nil {
			return nil, bad
		}
		return s.keep(s.newBankPM(b)), nil
	}
	if strings.HasPrefix(id, "pm_card_") || strings.HasPrefix(id, "pm_sepaDebit_") || strings.HasPrefix(id, "pm_usBankAccount_") {
		r := s.Fail(q, FailUnsupported, 501, "agnt mock: the test payment method "+clip(id, 80)+" is not reproduced here")
		return nil, &r
	}
	if pm := s.get(id, "payment_method"); pm != nil {
		return pm, nil
	}
	r := s.noSuch("PaymentMethod", id, param)
	return nil, &r
}

func (s *stripe) createPM(q *Req) Reply {
	if t := s.text(q, "type"); t == "" {
		return s.missing("type")
	} else if !slices.Contains(payTypes, t) {
		return s.Fail(q, FailUnsupported, 501, "agnt mock: payment method type "+clip(t, 40)+" is not supported; only "+strings.Join(payTypes, ", ")+" are")
	}
	pm, bad := s.pmFromData(q, object{"type": s.arg(q, "type"), "card": s.arg(q, "card"), "sepa_debit": s.arg(q, "sepa_debit"), "ideal": s.arg(q, "ideal"), "us_bank_account": s.arg(q, "us_bank_account"), "billing_details": s.arg(q, "billing_details")}, "card")
	if bad != nil {
		return *bad
	}
	s.meta(q, pm)
	return s.done(q, pm)
}

// pmFromData makes a payment method from card data, which must be one of
// Stripe's published test cards.
func (s *stripe) pmFromData(q *Req, data object, at string) (object, *Reply) {
	if t := str(data["type"]); t != "" && t != "card" {
		if !slices.Contains(payTypes, t) {
			r := s.Fail(q, FailUnsupported, 501, "agnt mock: payment method type "+clip(t, 40)+" is not supported; only "+strings.Join(payTypes, ", ")+" are")
			return nil, &r
		}
		if bad := s.gateFreeCard(q, &testCard{kind: t}); bad != nil {
			return nil, bad
		}
		pm, bad := s.bankFrom(q, data, strings.TrimSuffix(at, "card"))
		if bad == nil {
			s.setBilling(pm, asMap(data["billing_details"]))
		}
		return pm, bad
	}
	card := asMap(data["card"])
	var c *testCard
	if tok := str(card["token"]); tok != "" {
		if c = cardByPM[tok]; c == nil || !strings.HasPrefix(tok, "tok_") {
			r := s.Fail(q, FailUnsupported, 501, "agnt mock: the token "+clip(redact(tok), 60)+" is not reproduced here")
			return nil, &r
		}
	} else {
		n := onlyDigits(str(card["number"]))
		if n == "" {
			r := s.missing(at + "[number]")
			return nil, &r
		}
		known := false
		if c, known = testCards[n]; c == nil {
			if known {
				r := s.Fail(q, FailUnsupported, 501, "agnt mock: the test card ending "+n[len(n)-4:]+" is not reproduced here")
				return nil, &r
			}
			if !luhn(n) || len(n) < 13 {
				r := s.cardErr(402, object{"code": "incorrect_number", "param": "number", "message": "Your card number is incorrect."})
				return nil, &r
			}
			r := s.cardErr(402, object{"code": "card_declined", "decline_code": "test_mode_live_card",
				"message": "Your card was declined. Your request was in test mode, but used a non test card. For a list of valid test cards, visit: https://stripe.com/docs/testing."})
			return nil, &r
		}
	}
	if bad := s.gateFreeCard(q, c); bad != nil {
		return nil, bad
	}
	pm := s.keep(s.newPM(c))
	if m := str(card["exp_month"]); m != "" {
		pm["card"].(object)["exp_month"] = atoi(m)
	}
	if y := atoi(str(card["exp_year"])); y > 0 {
		if y < 100 {
			y += 2000
		}
		now := s.srv.set.Now()
		if y < now.Year() || y == now.Year() && atoi(str(card["exp_month"])) < int(now.Month()) {
			r := s.cardErr(402, object{"code": "invalid_expiry_year", "param": "exp_year", "message": "Your card's expiration year is invalid."})
			return nil, &r
		}
		pm["card"].(object)["exp_year"] = y
	}
	s.setBilling(pm, asMap(data["billing_details"]))
	return pm, nil
}

func (s *stripe) setBilling(pm, bd object) {
	have := pm["billing_details"].(object)
	for _, k := range []string{"email", "name", "phone"} {
		if v := str(bd[k]); v != "" {
			have[k] = v
		}
	}
	for k, v := range asMap(bd["address"]) {
		have["address"].(object)[k] = v
	}
}

func atoi(s string) int {
	n := 0
	for _, r := range s {
		if r < '0' || r > '9' || n > 1e6 {
			return 0
		}
		n = n*10 + int(r-'0')
	}
	return n
}

func (s *stripe) cardErr(status int, fields object) Reply {
	fields["type"] = "card_error"
	if c := str(fields["code"]); c != "" {
		fields["doc_url"] = "https://docs.stripe.com/error-codes/" + strings.ReplaceAll(c, "_", "-")
	}
	return Reply{Status: status, Body: object{"error": fields}, Header: map[string]string{"Request-Id": "req_" + s.srv.set.ids.str(alnum, 14)}}
}

func (s *stripe) attach(q *Req) Reply {
	cus, bad := s.customer(q)
	if bad != nil {
		return *bad
	}
	if cus == "" {
		return s.missing("customer")
	}
	pm, bad := s.resolvePM(q, q.Path["payment_method"], "")
	if bad != nil {
		return *bad
	}
	if bad := s.attachTo(pm, cus); bad != nil {
		return *bad
	}
	return s.done(q, pm)
}

func (s *stripe) attachTo(pm object, cus string) *Reply {
	if have := pm["customer"]; have != nil && have != cus {
		r := s.err(400, "invalid_request_error", "", "", "The payment method you provided has already been attached to a customer.")
		return &r
	}
	c := source(pm)
	if c.kind == "" && c.code != "" && !c.attaches {
		e := object{"code": c.code, "message": c.message}
		if c.decline != "" {
			e["decline_code"] = c.decline
		}
		r := s.cardErr(402, e)
		return &r
	}
	if pm["customer"] == nil {
		pm["customer"] = cus
		s.emit("payment_method.attached", pm, nil)
	}
	return nil
}

func (s *stripe) detach(q *Req) Reply {
	pm := s.get(q.Path["payment_method"], "payment_method")
	if pm == nil {
		return s.noSuch("PaymentMethod", q.Path["payment_method"], "")
	}
	if pm["customer"] == nil {
		return s.err(400, "invalid_request_error", "", "", "The payment method you provided is not attached to a customer so detachment is impossible.")
	}
	prev := pm["customer"]
	pm["customer"] = nil
	s.emit("payment_method.detached", pm, object{"customer": prev})
	return s.done(q, pm)
}

// --- payment intents --------------------------------------------------

func (s *stripe) newPI(amount int64, currency string) object {
	id := "pi_" + s.srv.set.ids.str(alnum, 24)
	return s.keep(object{"id": id, "object": "payment_intent", "amount": amount, "amount_capturable": 0, "amount_details": object{"tip": object{}}, "amount_received": 0,
		"application": nil, "application_fee_amount": nil, "automatic_payment_methods": nil, "canceled_at": nil, "cancellation_reason": nil,
		"capture_method": "automatic", "client_secret": id + "_secret_" + s.srv.set.ids.str(alnum, 25), "confirmation_method": "automatic", "created": s.now(),
		"currency": currency, "customer": nil, "description": nil, "last_payment_error": nil, "latest_charge": nil, "livemode": false, "metadata": object{},
		"next_action": nil, "on_behalf_of": nil, "payment_method": nil, "payment_method_options": object{}, "payment_method_types": []any{"card"}, "processing": nil,
		"receipt_email": nil, "review": nil, "setup_future_usage": nil, "shipping": nil, "statement_descriptor": nil, "statement_descriptor_suffix": nil,
		"status": "requires_payment_method", "transfer_data": nil, "transfer_group": nil})
}

// setPI applies the parameters create, update and confirm share.
func (s *stripe) setPI(q *Req, pi object) *Reply {
	for _, k := range []string{"description", "receipt_email", "statement_descriptor", "statement_descriptor_suffix", "transfer_group"} {
		if v := s.arg(q, k); v != nil {
			pi[k] = orNil(str(v))
		}
	}
	if v := asMap(s.arg(q, "shipping")); v != nil {
		pi["shipping"] = v
	}
	if v, bad := s.oneOf(q, "setup_future_usage", "", []string{"off_session", "on_session"}); bad != nil {
		return bad
	} else if v != "" {
		pi["setup_future_usage"] = v
	}
	if v, bad := s.oneOf(q, "capture_method", "", []string{"automatic", "automatic_async", "manual"}); bad != nil {
		return bad
	} else if v != "" {
		pi["capture_method"] = v
	}
	s.meta(q, pi)
	id, data := s.text(q, "payment_method"), asMap(s.arg(q, "payment_method_data"))
	if id == "" && data == nil {
		return nil
	}
	var pm object
	var bad *Reply
	if id != "" {
		pm, bad = s.resolvePM(q, id, "payment_method")
	} else {
		pm, bad = s.pmFromData(q, data, "payment_method_data[card]")
	}
	if bad != nil {
		return bad
	}
	if owner := pm["customer"]; owner != nil && owner != pi["customer"] {
		r := s.err(400, "invalid_request_error", "", "payment_method", "The PaymentMethod "+str(pm["id"])+" belongs to the Customer "+str(owner)+". Please include the Customer in the `customer` parameter on the PaymentIntent.")
		return &r
	}
	if bad := s.takes(pi, pm); bad != nil {
		return bad
	}
	pi["payment_method"] = pm["id"]
	if pi["status"] == "requires_payment_method" {
		pi["status"] = "requires_confirmation"
	}
	return nil
}

func (s *stripe) createPI(q *Req) Reply {
	amount, bad := s.amount(q, "amount")
	if bad != nil {
		return *bad
	}
	cur, bad := s.currency(q)
	if bad != nil {
		return *bad
	}
	cus, bad := s.customer(q)
	if bad != nil {
		return *bad
	}
	defer s.on(s.lineOf(cus))()
	confirm := s.text(q, "confirm") == "true"
	if !confirm && s.text(q, "off_session") != "" {
		return s.err(400, "invalid_request_error", "", "off_session", "The parameter `off_session` can only be used when `confirm` is true.")
	}
	before := len(s.order)
	pi := s.newPI(amount, cur)
	pi["customer"] = orNil(cus)
	if a := asMap(s.arg(q, "automatic_payment_methods")); a != nil {
		pi["automatic_payment_methods"] = object{"enabled": str(a["enabled"]) == "true", "allow_redirects": orDefault(str(a["allow_redirects"]), "always")}
	}
	s.setTypes(q, pi, cur)
	if v := s.text(q, "confirmation_method"); v == "manual" {
		pi["confirmation_method"] = v
	}
	if bad := s.setPI(q, pi); bad != nil {
		s.forget(before)
		return *bad
	}
	s.emit("payment_intent.created", pi, nil)
	if confirm {
		if bad := s.confirmPI(q, pi); bad != nil {
			return *bad
		}
	}
	return s.done(q, pi)
}

func orDefault(s, def string) string {
	if s == "" {
		return def
	}
	return s
}

// forget drops objects made by an operation that then failed validation.
func (s *stripe) forget(from int) {
	for _, id := range s.order[from:] {
		delete(s.objs, id)
	}
	s.order = s.order[:from]
}

func (s *stripe) pi(q *Req) (object, *Reply) {
	pi := s.get(q.Path["intent"], "payment_intent")
	if pi == nil {
		r := s.noSuch("payment_intent", q.Path["intent"], "")
		return nil, &r
	}
	return pi, nil
}

func (s *stripe) wrongState(pi object, doing string) *Reply {
	r := s.err(400, "invalid_request_error", "payment_intent_unexpected_state", "", "This PaymentIntent's status is "+str(pi["status"])+", so it cannot be "+doing+".")
	r.Body.(object)["error"].(object)["payment_intent"] = s.out(pi, nil)
	return &r
}

func (s *stripe) updatePI(q *Req) Reply {
	pi, bad := s.pi(q)
	if bad != nil {
		return *bad
	}
	if st := pi["status"]; st == "succeeded" || st == "canceled" {
		// Stripe allows a few fields after the end; metadata is the common one.
		for _, k := range keysOf(q.Form) {
			if k != "metadata" && k != "description" && k != "receipt_email" && k != "expand" {
				return *s.wrongState(pi, "updated")
			}
		}
	}
	if q.Form["amount"] != nil {
		n, bad := s.amount(q, "amount")
		if bad != nil {
			return *bad
		}
		pi["amount"] = n
	}
	if q.Form["currency"] != nil {
		c, bad := s.currency(q)
		if bad != nil {
			return *bad
		}
		pi["currency"] = c
	}
	if q.Form["customer"] != nil {
		c, bad := s.customer(q)
		if bad != nil {
			return *bad
		}
		pi["customer"] = orNil(c)
	}
	if bad := s.setPI(q, pi); bad != nil {
		return *bad
	}
	return s.done(q, pi)
}

func (s *stripe) confirmOp(q *Req) Reply {
	pi, bad := s.pi(q)
	if bad != nil {
		return *bad
	}
	s.used["client_secret"] = true
	switch pi["status"] {
	case "requires_payment_method", "requires_confirmation", "requires_action":
	default:
		return *s.wrongState(pi, "confirmed")
	}
	if pi["status"] == "requires_action" {
		pi["status"], pi["next_action"] = "requires_confirmation", nil
	}
	if bad := s.setPI(q, pi); bad != nil {
		return *bad
	}
	if bad := s.confirmPI(q, pi); bad != nil {
		return *bad
	}
	return s.done(q, pi)
}

// confirmPI tries to take the payment.
func (s *stripe) confirmPI(q *Req, pi object) *Reply {
	defer s.on(s.lineOf(str(pi["customer"])))()
	if pi["payment_method"] == nil {
		r := s.err(400, "invalid_request_error", "parameter_missing", "payment_method", "You cannot confirm this PaymentIntent because it's missing a payment method. You can either update the PaymentIntent with a payment method and then confirm it again, or confirm it again directly with a payment method or ConfirmationToken.")
		return &r
	}
	off := s.text(q, "off_session")
	ret := s.text(q, "return_url")
	if a := asMap(pi["automatic_payment_methods"]); a != nil && a["enabled"] == true && a["allow_redirects"] == "always" && ret == "" && s.text(q, "use_stripe_sdk") != "true" {
		r := s.err(400, "invalid_request_error", "", "return_url", "This PaymentIntent is configured to accept payment methods enabled in your Dashboard. Because some of these payment methods might redirect your customer off of your page, you must provide a `return_url`. If you don't want to accept redirect-based payment methods, set `automatic_payment_methods[enabled]` to `true` and `automatic_payment_methods[allow_redirects]` to `never` when creating Setup Intents and Payment Intents.")
		return &r
	}
	return s.charge(pi, chargeOpts{offSession: off != "" && off != "false", returnURL: ret, noAction: s.text(q, "error_on_requires_action") == "true"})
}

type chargeOpts struct {
	offSession, noAction, authed bool
	returnURL                    string
}

// charge runs the card behind an intent. It changes the intent, emits the
// events, and returns an error reply when the card is refused.
func (s *stripe) charge(pi object, o chargeOpts) *Reply {
	pm := s.objs[str(pi["payment_method"])]
	c := source(pm)
	if c.kind == "sepa_debit" || c.kind == "us_bank_account" {
		// Verification may defer processing beyond the lifetime of autoPay.
		pi["_automatic"] = s.objs[str(pi["_invoice"])]["_automatic"] == true
		if cus := str(pi["customer"]); cus != "" && pi["setup_future_usage"] != nil && pm["customer"] == nil {
			s.attachTo(pm, cus)
		}
		if c.kind == "us_bank_account" {
			s.achDebit(pi, pm, c)
		} else {
			s.processing(pi, pm, c)
		}
		return nil
	}
	needs := c.auth == "always" || c.auth == "unless_set_up" && pm["_set_up"] != true
	if needs && !o.authed {
		if o.offSession || o.noAction {
			return s.refuse(pi, pm, "authentication_required", "authentication_required", "Your card was declined. This transaction requires authentication.")
		}
		page := s.srv.URL() + "/3ds/" + str(pi["id"])
		pi["status"] = "requires_action"
		if o.returnURL != "" {
			pi["next_action"] = object{"type": "redirect_to_url", "redirect_to_url": object{"return_url": o.returnURL, "url": page}}
		} else {
			pi["next_action"] = object{"type": "use_stripe_sdk", "use_stripe_sdk": object{"type": "three_d_secure_redirect", "stripe_js": page}}
		}
		s.emit("payment_intent.requires_action", pi, nil)
		return nil
	}
	if c.code != "" {
		return s.refuse(pi, pm, c.code, c.decline, c.message)
	}
	if pi["setup_future_usage"] == "off_session" {
		pm["_set_up"] = true
	}
	if cus := str(pi["customer"]); cus != "" && pi["setup_future_usage"] != nil && pm["customer"] == nil {
		s.attachTo(pm, cus)
	}
	ch := s.newCharge(pi, pm, true)
	pi["latest_charge"], pi["last_payment_error"], pi["next_action"] = ch["id"], nil, nil
	if pi["capture_method"] == "manual" {
		ch["captured"], ch["amount_captured"] = false, 0
		pi["status"], pi["amount_capturable"] = "requires_capture", pi["amount"]
		s.emit("charge.succeeded", ch, nil)
		s.emit("payment_intent.amount_capturable_updated", pi, nil)
		return nil
	}
	pi["status"], pi["amount_received"] = "succeeded", pi["amount"]
	s.emit("charge.succeeded", ch, nil)
	s.emit("payment_intent.succeeded", pi, nil)
	s.invoicePaid(pi)
	if c.dispute != "" {
		s.openDispute(ch, 0, c.dispute)
	}
	return nil
}

func (s *stripe) refuse(pi, pm object, code, decline, msg string) *Reply {
	ch := s.newCharge(pi, pm, false)
	ch["failure_code"], ch["failure_message"] = code, msg
	ch["outcome"] = object{"network_status": "declined_by_network", "reason": orNil(decline), "risk_level": "normal", "seller_message": "The bank did not return any further decline details.", "type": "issuer_declined"}
	e := object{"code": code, "message": msg, "charge": ch["id"], "payment_method": s.out(pm, nil)}
	if decline != "" {
		e["decline_code"] = decline
	}
	last, _ := clone(e).(object)
	last["type"] = "card_error"
	last["doc_url"] = "https://docs.stripe.com/error-codes/" + strings.ReplaceAll(code, "_", "-")
	pi["latest_charge"], pi["last_payment_error"], pi["next_action"] = ch["id"], last, nil
	pi["status"], pi["payment_method"] = "requires_payment_method", nil
	s.emit("charge.failed", ch, nil)
	s.emit("payment_intent.payment_failed", pi, nil)
	s.invoiceFailed(pi)
	e["payment_intent"] = s.out(pi, nil)
	r := s.cardErr(402, e)
	return &r
}

func (s *stripe) newCharge(pi, pm object, ok bool) object {
	status, got := "succeeded", pi["amount"]
	if !ok {
		status, got = "failed", 0
	}
	card, _ := clone(pm["card"]).(object)
	how := object{"type": pm["type"]}
	switch pm["type"] {
	case "card":
		how["card"] = object{"brand": card["brand"], "country": card["country"], "exp_month": card["exp_month"], "exp_year": card["exp_year"],
			"funding": card["funding"], "last4": card["last4"], "network": card["brand"], "fingerprint": card["fingerprint"], "checks": card["checks"], "three_d_secure": nil, "wallet": nil}
	case "ideal":
		how["ideal"] = object{"bank": nil, "bic": nil, "generated_sepa_debit": nil, "generated_sepa_debit_mandate": nil, "iban_last4": nil, "verified_name": nil}
	case "us_bank_account":
		d, _ := clone(pm["us_bank_account"]).(object)
		how["us_bank_account"] = object{"account_holder_type": d["account_holder_type"], "account_type": d["account_type"], "bank_name": d["bank_name"],
			"fingerprint": d["fingerprint"], "last4": d["last4"], "mandate": nil, "payment_reference": nil, "routing_number": d["routing_number"]}
	case "sepa_debit":
		d, _ := clone(pm["sepa_debit"]).(object)
		delete(d, "generated_from")
		d["mandate"] = nil
		how["sepa_debit"] = d
	}
	return s.keep(object{"id": s.id("ch_"), "object": "charge", "amount": pi["amount"], "amount_captured": got, "amount_refunded": 0, "application": nil,
		"application_fee": nil, "application_fee_amount": nil, "balance_transaction": nil, "billing_details": clone(pm["billing_details"]), "calculated_statement_descriptor": nil,
		"captured": ok, "created": s.now(), "currency": pi["currency"], "customer": pi["customer"], "description": pi["description"], "disputed": false,
		"failure_balance_transaction": nil, "failure_code": nil, "failure_message": nil, "fraud_details": object{}, "livemode": false, "metadata": clone(pi["metadata"]), "on_behalf_of": nil,
		"outcome": object{"network_status": "approved_by_network", "reason": nil, "risk_level": "normal", "seller_message": "Payment complete.", "type": "authorized"},
		"paid":    ok, "payment_intent": pi["id"], "payment_method": pm["id"],
		"payment_method_details": how,
		"receipt_email":          pi["receipt_email"], "receipt_number": nil, "receipt_url": nil, "refunded": false, "review": nil, "shipping": pi["shipping"], "source_transfer": nil,
		"statement_descriptor": nil, "statement_descriptor_suffix": nil, "status": status, "transfer_data": nil, "transfer_group": nil})
}

func (s *stripe) capturePI(q *Req) Reply {
	pi, bad := s.pi(q)
	if bad != nil {
		return *bad
	}
	if pi["status"] != "requires_capture" {
		return s.err(400, "invalid_request_error", "payment_intent_unexpected_state", "", "This PaymentIntent could not be captured because it has a status of "+str(pi["status"])+". Only a PaymentIntent with one of the following statuses may be captured: requires_capture.")
	}
	total := toInt(pi["amount"])
	n, ok, bad := s.whole(q, "amount_to_capture")
	if bad != nil {
		return *bad
	}
	if !ok {
		n = total
	}
	if n < 1 || n > total {
		return s.err(400, "invalid_request_error", "amount_too_large", "amount_to_capture", "The requested capture amount is greater than the amount you can capture for this charge.")
	}
	s.meta(q, pi)
	ch := s.objs[str(pi["latest_charge"])]
	ch["captured"], ch["amount_captured"] = true, n
	if n < total {
		ch["amount_refunded"] = total - n
	}
	pi["status"], pi["amount_received"], pi["amount_capturable"] = "succeeded", n, 0
	s.emit("charge.captured", ch, nil)
	s.emit("payment_intent.succeeded", pi, nil)
	return s.done(q, pi)
}

func toInt(v any) int64 {
	switch t := v.(type) {
	case int:
		return int64(t)
	case int64:
		return t
	case float64:
		return int64(t)
	}
	return 0
}

func (s *stripe) cancelPI(q *Req) Reply {
	pi, bad := s.pi(q)
	if bad != nil {
		return *bad
	}
	switch pi["status"] {
	case "succeeded", "canceled", "processing":
		return *s.wrongState(pi, "canceled")
	}
	why, bad := s.oneOf(q, "cancellation_reason", "", []string{"duplicate", "fraudulent", "requested_by_customer", "abandoned"})
	if bad != nil {
		return *bad
	}
	if ch := s.objs[str(pi["latest_charge"])]; ch != nil && pi["status"] == "requires_capture" {
		ch["refunded"], ch["amount_refunded"] = true, ch["amount"]
	}
	pi["status"], pi["canceled_at"], pi["cancellation_reason"], pi["amount_capturable"], pi["next_action"] = "canceled", s.now(), orNil(why), 0, nil
	s.emit("payment_intent.canceled", pi, nil)
	return s.done(q, pi)
}

// authenticate is the customer finishing (or failing) 3-D Secure.
func (s *stripe) authenticate(pi object, ok bool) {
	if pi["status"] != "requires_action" {
		return
	}
	if !ok {
		pm := s.objs[str(pi["payment_method"])]
		s.refuse(pi, pm, "payment_intent_authentication_failure", "", "The provided PaymentMethod has failed authentication. You can provide payment_method_data or a new PaymentMethod to attempt to fulfill this PaymentIntent again.")
		return
	}
	s.charge(pi, chargeOpts{authed: true})
}

// --- refunds and disputes ---------------------------------------------

func (s *stripe) createRefund(q *Req) Reply {
	var ch object
	if id := s.text(q, "payment_intent"); id != "" {
		pi := s.get(id, "payment_intent")
		if pi == nil {
			return s.noSuch("payment_intent", id, "payment_intent")
		}
		if ch = s.objs[str(pi["latest_charge"])]; ch == nil || pi["status"] != "succeeded" {
			return s.err(400, "invalid_request_error", "", "payment_intent", "This PaymentIntent ("+id+") does not have a successful charge to refund.")
		}
	} else if id := s.text(q, "charge"); id != "" {
		if ch = s.get(id, "charge"); ch == nil {
			return s.noSuch("charge", id, "charge")
		}
	} else {
		return s.err(400, "invalid_request_error", "parameter_missing", "", "One of the following params should be provided for this request: payment_intent or charge.")
	}
	if ch["status"] != "succeeded" {
		return s.err(400, "invalid_request_error", "", "charge", "Charge "+str(ch["id"])+" is "+str(ch["status"])+", so there is nothing to refund.")
	}
	if ch["disputed"] == true {
		return s.err(400, "invalid_request_error", "charge_disputed", "", "Charge "+str(ch["id"])+" has been charged back; cannot issue a refund.")
	}
	left := toInt(ch["amount_captured"]) - toInt(ch["amount_refunded"])
	if left <= 0 {
		return s.err(400, "invalid_request_error", "charge_already_refunded", "", "Charge "+str(ch["id"])+" has already been refunded.")
	}
	n, ok, bad := s.whole(q, "amount")
	if bad != nil {
		return *bad
	}
	if !ok {
		n = left
	}
	if n < 1 {
		return s.err(400, "invalid_request_error", "parameter_invalid_integer", "amount", "This value must be greater than or equal to 1.")
	}
	if n > left {
		return s.err(400, "invalid_request_error", "", "amount", "Refund amount is greater than unrefunded amount on charge.")
	}
	why, bad := s.oneOf(q, "reason", "", []string{"duplicate", "fraudulent", "requested_by_customer"})
	if bad != nil {
		return *bad
	}
	re := object{"id": s.id("re_"), "object": "refund", "amount": n, "balance_transaction": nil, "charge": ch["id"], "created": s.now(), "currency": ch["currency"],
		"destination_details": object{"type": "card", "card": object{"reference_status": "pending", "reference_type": "acquirer_reference_number", "type": "refund"}},
		"metadata":            object{}, "payment_intent": ch["payment_intent"], "reason": orNil(why), "receipt_number": nil, "source_transfer_reversal": nil, "status": "succeeded", "transfer_reversal": nil}
	s.meta(q, re)
	s.keep(re)
	if how := source(s.objs[str(ch["payment_method"])]).refund; how != "" {
		if how == "pending" {
			re["status"] = "pending"
		}
		s.srv.after(asyncDelay, func() { s.finishRefund(re, ch, how == "fails") })
	}
	prev := ch["amount_refunded"]
	ch["amount_refunded"] = toInt(prev) + n
	ch["refunded"] = toInt(ch["amount_refunded"]) == toInt(ch["amount"])
	s.emit("refund.created", re, nil)
	s.emit("charge.refunded", ch, object{"amount_refunded": prev})
	return s.done(q, re)
}

// openDispute is the bank taking money back. amount 0 means what is left.
func (s *stripe) openDispute(ch object, amount int64, reason string) object {
	if amount == 0 {
		amount = toInt(ch["amount_captured"]) - toInt(ch["amount_refunded"])
	}
	var how any
	if card := asMap(dig(ch, "payment_method_details", "card")); card != nil {
		how = object{"type": "card", "card": object{"brand": card["brand"], "case_type": "chargeback", "network": card["brand"], "network_reason_code": nil}}
	}
	d := s.keep(object{"id": s.id("du_"), "object": "dispute", "amount": amount, "balance_transactions": []any{}, "charge": ch["id"], "created": s.now(), "currency": ch["currency"],
		"enhanced_eligibility_types": []any{}, "evidence": object{"enhanced_evidence": object{}, "uncategorized_text": nil},
		"evidence_details":     object{"due_by": s.now() + 7*86400, "enhanced_eligibility": object{}, "has_evidence": false, "past_due": false, "submission_count": 0},
		"is_charge_refundable": false, "livemode": false, "metadata": object{}, "payment_intent": ch["payment_intent"],
		"payment_method_details": how,
		"reason":                 reason, "status": "needs_response"})
	ch["disputed"] = true
	s.emit("charge.dispute.created", d, nil)
	s.emit("charge.dispute.funds_withdrawn", d, nil)
	return d
}

// endDispute closes a dispute as won or lost.
func (s *stripe) endDispute(d object, won bool) {
	d["status"] = "lost"
	if won {
		d["status"] = "won"
		s.emit("charge.dispute.funds_reinstated", d, nil)
	}
	s.emit("charge.dispute.closed", d, nil)
}

func (s *stripe) updateDispute(q *Req) Reply {
	d := s.get(q.Path["dispute"], "dispute")
	if d == nil {
		return s.noSuch("dispute", q.Path["dispute"], "")
	}
	if d["status"] != "needs_response" {
		return s.err(400, "invalid_request_error", "", "", "This dispute is already closed or under review.")
	}
	s.meta(q, d)
	if e := asMap(s.arg(q, "evidence")); e != nil {
		for k, v := range e {
			d["evidence"].(object)[k] = v
		}
		d["evidence_details"].(object)["has_evidence"] = true
	}
	if s.text(q, "submit") != "false" && d["evidence_details"].(object)["has_evidence"] == true {
		d["status"] = "under_review"
		d["evidence_details"].(object)["submission_count"] = 1
	}
	s.emit("charge.dispute.updated", d, nil)
	// Stripe's two published evidence texts decide the dispute.
	if t := str(dig(d, "evidence", "uncategorized_text")); d["status"] == "under_review" && (t == "winning_evidence" || t == "losing_evidence") {
		s.endDispute(d, t == "winning_evidence")
	}
	return s.done(q, d)
}

func (s *stripe) closeDispute(q *Req) Reply {
	d := s.get(q.Path["dispute"], "dispute")
	if d == nil {
		return s.noSuch("dispute", q.Path["dispute"], "")
	}
	if d["status"] != "needs_response" {
		return s.err(400, "invalid_request_error", "", "", "This dispute is already closed or under review.")
	}
	s.endDispute(d, false)
	return s.done(q, d)
}
