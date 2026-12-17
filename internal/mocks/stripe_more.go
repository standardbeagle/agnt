package mocks

import (
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
)

// --- payment methods that are not cards -------------------------------

// asyncDelay is how long a bank debit takes to settle, and slowDelay how long
// the numbers Stripe documents as delayed take.
const (
	asyncDelay = 2 * time.Second
	slowDelay  = 3 * time.Minute
)

// banks are the methods besides cards. They use testCard, because what
// matters about them is the same: how the payment ends. The IBANs are those
// published for Germany at https://docs.stripe.com/testing; the tokens work
// for every published country.
var banks = map[string]*testCard{
	"DE89370400440532013000": {kind: "sepa_debit"},
	"DE08370400440532013003": {kind: "sepa_debit", slow: true},
	"DE62370400440532013001": {kind: "sepa_debit", code: "generic_decline", message: sepaFailed},
	"DE78370400440532013004": {kind: "sepa_debit", code: "generic_decline", message: sepaFailed, slow: true},
	"DE65370400440000343434": {kind: "sepa_debit", code: "charge_exceeds_source_limit", message: "The payment is over the account's weekly volume limit."},
	"DE27370400440000121212": {kind: "sepa_debit", code: "charge_exceeds_weekly_limit", message: "The payment is over the account's weekly transaction limit."},
	"DE35370400440532013002": {kind: "sepa_debit", dispute: "general"},
	"DE65370400440002222227": {kind: "sepa_debit", code: "insufficient_funds", message: "The customer's account has insufficient funds."},
	"ideal":                  {kind: "ideal", auth: "always"},
}

const sepaFailed = "The customer's bank refused the debit."

var sepaTokens = map[string]string{
	"success": "DE89370400440532013000", "successDelayed": "DE08370400440532013003", "failed": "DE62370400440532013001", "failedDelayed": "DE78370400440532013004",
	"exceedsWeeklyVolumeLimit": "DE65370400440000343434", "exceedsWeeklyTransactionLimit": "DE27370400440000121212", "disputed": "DE35370400440532013002", "insufficientFunds": "DE65370400440002222227",
}

var sepaTokenRe = regexp.MustCompile(`^pm_sepaDebit_([A-Za-z]+)_(at|be|hr|ee|fi|fr|de|gi|ie|li|lt|lu|nl|no|pt|es|se|ch|gb)$`)

func init() {
	for n, b := range banks {
		b.number = n
	}
}

// source is the test card or bank behind a payment method.
func source(pm object) *testCard {
	n := str(pm["_card"])
	if b := banks[n]; b != nil {
		return b
	}
	return testCards[n]
}

func (s *stripe) newBankPM(b *testCard) object {
	pm := s.newPM(testCards[cardGood])
	delete(pm, "card")
	pm["type"], pm["_card"] = b.kind, b.number
	if b.kind == "ideal" {
		pm["ideal"] = object{"bank": nil, "bic": nil}
	} else if b.kind == "us_bank_account" {
		pm["us_bank_account"] = achDetails(b)
	} else {
		pm["sepa_debit"] = object{"bank_code": b.number[4:12], "branch_code": "", "country": b.number[:2], "fingerprint": "mock" + b.number[len(b.number)-4:], "generated_from": object{"charge": nil, "setup_attempt": nil}, "last4": b.number[len(b.number)-4:]}
	}
	return pm
}

// bankFrom makes a SEPA or iDEAL payment method from its data.
func (s *stripe) bankFrom(q *Req, data object, at string) (object, *Reply) {
	if data["ideal"] != nil || data["type"] == "ideal" {
		return s.keep(s.newBankPM(banks["ideal"])), nil
	}
	if data["us_bank_account"] != nil || data["type"] == "us_bank_account" {
		return s.achFrom(q, data, at)
	}
	iban := strings.ToUpper(strings.ReplaceAll(str(dig(data["sepa_debit"], "iban")), " ", ""))
	if iban == "" {
		r := s.missing(at + "sepa_debit[iban]")
		return nil, &r
	}
	b := banks[iban]
	if b == nil || iban == "IDEAL" {
		r := s.Fail(q, FailUnsupported, 501, "agnt mock: this IBAN is not one of the published German test IBANs, such as DE89370400440532013000")
		return nil, &r
	}
	if str(dig(data["billing_details"], "name")) == "" || str(dig(data["billing_details"], "email")) == "" {
		r := s.err(400, "invalid_request_error", "parameter_missing", at+"billing_details", "SEPA Direct Debit needs billing_details[name] and billing_details[email].")
		return nil, &r
	}
	return s.keep(s.newBankPM(b)), nil
}

var payTypes = []string{"card", "sepa_debit", "ideal", "us_bank_account"}

// takes checks that an intent accepts a kind of payment method.
func (s *stripe) takes(intent, pm object) *Reply {
	t := str(pm["type"])
	for _, x := range asList(intent["payment_method_types"]) {
		if x == t {
			if cur := bankCurrency(t); t != "card" && intent["object"] == "payment_intent" && intent["currency"] != cur {
				r := s.err(400, "invalid_request_error", "payment_intent_invalid_currency", "currency", "The payment method `"+t+"` only supports the currency: `"+cur+"`.")
				return &r
			}
			return nil
		}
	}
	r := s.err(400, "invalid_request_error", "", "payment_method", "The PaymentMethod provided ("+t+") is not allowed for this intent. Please attach a PaymentMethod of one of the following types: "+strings.Join(strs(asList(intent["payment_method_types"])), ", ")+".")
	return &r
}

func strs(l []any) []string {
	out := make([]string, len(l))
	for i, x := range l {
		out[i] = str(x)
	}
	return out
}

// setTypes fills payment_method_types. Without a list, automatic payment
// methods offer everything the mock has for the currency.
func (s *stripe) setTypes(q *Req, intent object, cur string) *Reply {
	var types []any
	// This API version names them allowed_payment_method_types; older ones
	// payment_method_types.
	asked := asList(s.arg(q, "allowed_payment_method_types"))
	if asked == nil {
		asked = asList(s.arg(q, "payment_method_types"))
	}
	for _, t := range asked {
		if slices.Contains(payTypes, str(t)) {
			types = append(types, t)
		} else {
			q.Note("payment method type %s is not simulated; only %s are", clip(str(t), 40), strings.Join(payTypes, ", "))
		}
	}
	if types == nil {
		types = []any{"card"}
		if dig(intent, "automatic_payment_methods", "enabled") == true && cur == "eur" {
			types = []any{"card", "sepa_debit", "ideal"}
		}
	}
	intent["payment_method_types"] = types
	return nil
}

// processing starts a bank debit: the answer comes later.
func (s *stripe) processing(pi, pm object, c *testCard) {
	ch := s.newCharge(pi, pm, true)
	ch["status"], ch["paid"], ch["captured"], ch["amount_captured"] = "pending", false, false, 0
	ch["outcome"] = object{"network_status": "approved_by_network", "reason": nil, "risk_level": "not_assessed", "seller_message": "Payment pending.", "type": "authorized"}
	pi["latest_charge"], pi["last_payment_error"], pi["next_action"], pi["status"] = ch["id"], nil, nil, "processing"
	s.emit("charge.pending", ch, nil)
	s.emit("payment_intent.processing", pi, nil)
	d := asyncDelay
	if c.slow {
		d = slowDelay
	}
	if c.stall {
		return // the published "processing" account never settles
	}
	s.srv.after(d, func() { s.settleDebit(pi) })
}

// resumeDebit restores the attempt type captured before verification or
// processing. A synchronous verification failure is still inside autoPay.
func (s *stripe) resumeDebit(pi object) func() {
	inv := s.objs[str(pi["_invoice"])]
	automatic := pi["_automatic"] == true
	delete(pi, "_automatic")
	if automatic && inv != nil && inv["_automatic"] != true {
		inv["_automatic"] = true
		return func() { delete(inv, "_automatic") }
	}
	return func() {}
}

// settleDebit is the bank's answer to a debit.
func (s *stripe) settleDebit(pi object) bool {
	if pi["status"] != "processing" || s.objs[str(pi["id"])] == nil {
		return false
	}
	defer s.on(s.lineOf(str(pi["customer"])))()
	defer s.resumeDebit(pi)()
	pm, ch := s.objs[str(pi["payment_method"])], s.objs[str(pi["latest_charge"])]
	c := source(pm)
	cs := s.objs[str(pi["_session"])]
	if c.code != "" {
		ch["status"], ch["failure_code"], ch["failure_message"] = "failed", c.code, c.message
		pi["status"], pi["payment_method"] = "requires_payment_method", nil
		pi["last_payment_error"] = object{"type": "card_error", "code": c.code, "message": c.message, "charge": ch["id"], "payment_method": s.out(pm, nil)}
		s.emit("charge.failed", ch, nil)
		s.emit("payment_intent.payment_failed", pi, nil)
		s.invoiceFailed(pi)
		if cs != nil {
			s.emit("checkout.session.async_payment_failed", cs, nil)
		}
		return true
	}
	ch["status"], ch["paid"], ch["captured"], ch["amount_captured"] = "succeeded", true, true, ch["amount"]
	pi["status"], pi["amount_received"] = "succeeded", pi["amount"]
	s.emit("charge.succeeded", ch, nil)
	s.emit("payment_intent.succeeded", pi, nil)
	s.invoicePaid(pi)
	if cs != nil {
		cs["payment_status"] = "paid"
		s.emit("checkout.session.async_payment_succeeded", cs, nil)
	}
	if c.dispute != "" {
		s.openDispute(ch, 0, c.dispute)
	}
	return true
}

// --- setup intents ----------------------------------------------------

func (s *stripe) newSI(cus, usage string) object {
	id := "seti_" + s.srv.set.ids.str(alnum, 24)
	return s.keep(object{"id": id, "object": "setup_intent", "application": nil, "automatic_payment_methods": nil, "cancellation_reason": nil, "client_secret": id + "_secret_" + s.srv.set.ids.str(alnum, 34),
		"created": s.now(), "customer": orNil(cus), "description": nil, "flow_directions": nil, "last_setup_error": nil, "latest_attempt": nil, "livemode": false, "mandate": nil, "metadata": object{},
		"next_action": nil, "on_behalf_of": nil, "payment_method": nil, "payment_method_options": object{}, "payment_method_types": []any{"card"}, "single_use_mandate": nil,
		"status": "requires_payment_method", "usage": usage})
}

// setSI applies what create, update and confirm share.
func (s *stripe) setSI(q *Req, si object) *Reply {
	if v := s.arg(q, "description"); v != nil {
		si["description"] = orNil(str(v))
	}
	s.meta(q, si)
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
	if bad == nil {
		bad = s.takes(si, pm)
	}
	if bad != nil {
		return bad
	}
	if owner := pm["customer"]; owner != nil && owner != si["customer"] {
		r := s.err(400, "invalid_request_error", "", "payment_method", "The PaymentMethod "+str(pm["id"])+" belongs to the Customer "+str(owner)+". Please include the Customer in the `customer` parameter on the SetupIntent.")
		return &r
	}
	si["payment_method"] = pm["id"]
	if si["status"] == "requires_payment_method" {
		si["status"] = "requires_confirmation"
	}
	return nil
}

func (s *stripe) createSI(q *Req) Reply {
	cus, bad := s.customer(q)
	if bad != nil {
		return *bad
	}
	usage, bad := s.oneOf(q, "usage", "off_session", []string{"off_session", "on_session"})
	if bad != nil {
		return *bad
	}
	before := len(s.order)
	si := s.newSI(cus, usage)
	if a := asMap(s.arg(q, "automatic_payment_methods")); a != nil {
		si["automatic_payment_methods"] = object{"enabled": str(a["enabled"]) == "true", "allow_redirects": orDefault(str(a["allow_redirects"]), "always")}
	}
	s.setTypes(q, si, "eur")
	if bad := s.setSI(q, si); bad != nil {
		s.forget(before)
		return *bad
	}
	s.emit("setup_intent.created", si, nil)
	if s.text(q, "confirm") == "true" {
		if bad := s.confirmSI(q, si); bad != nil {
			return *bad
		}
	}
	return s.done(q, si)
}

// inSI runs an operation on a setup intent that is not finished.
func (s *stripe) inSI(do func(*Req, object) *Reply) func(*Req) Reply {
	return func(q *Req) Reply {
		si := s.get(q.Path["intent"], "setup_intent")
		if si == nil {
			return s.noSuch("setupintent", q.Path["intent"], "")
		}
		if si["status"] == "succeeded" || si["status"] == "canceled" {
			return s.err(400, "invalid_request_error", "setup_intent_unexpected_state", "", "This SetupIntent's status is "+str(si["status"])+", so this cannot be done.")
		}
		if bad := do(q, si); bad != nil {
			return *bad
		}
		return s.done(q, si)
	}
}

func (s *stripe) updateSI(q *Req, si object) *Reply {
	if q.Form["customer"] != nil {
		c, bad := s.customer(q)
		if bad != nil {
			return bad
		}
		si["customer"] = orNil(c)
	}
	return s.setSI(q, si)
}

func (s *stripe) confirmSI(q *Req, si object) *Reply {
	s.used["client_secret"] = true
	if si["status"] == "requires_action" {
		si["status"], si["next_action"] = "requires_confirmation", nil
	}
	if bad := s.setSI(q, si); bad != nil {
		return bad
	}
	if si["payment_method"] == nil {
		r := s.err(400, "invalid_request_error", "parameter_missing", "payment_method", "You cannot confirm this SetupIntent because it's missing a payment method. Update the SetupIntent with a payment method and then confirm it again.")
		return &r
	}
	ret := s.text(q, "return_url")
	if a := asMap(si["automatic_payment_methods"]); a != nil && a["enabled"] == true && a["allow_redirects"] == "always" && ret == "" && s.text(q, "use_stripe_sdk") != "true" {
		r := s.err(400, "invalid_request_error", "", "return_url", "This SetupIntent is configured to accept payment methods that might redirect your customer off of your page, so you must provide a `return_url`, or set `automatic_payment_methods[allow_redirects]` to `never`.")
		return &r
	}
	return s.save(si, ret, false)
}

// authenticateSI finishes a setup intent's 3-D Secure, from the mock page.
func (s *stripe) authenticateSI(si object, ok bool) {
	if si["status"] != "requires_action" {
		return
	}
	if !ok {
		pm := s.objs[str(si["payment_method"])]
		s.refuseSI(si, pm, "setup_intent_authentication_failure", "", "The provided PaymentMethod has failed authentication. Provide a new PaymentMethod to attempt to set up this SetupIntent again.")
		return
	}
	s.save(si, "", true)
}

// save runs the payment method behind a setup intent.
func (s *stripe) save(si object, ret string, authed bool) *Reply {
	pm := s.objs[str(si["payment_method"])]
	c := source(pm)
	if c.auth != "" && !authed {
		page := s.srv.URL() + "/3ds/" + str(si["id"])
		si["status"] = "requires_action"
		if ret != "" {
			si["next_action"] = object{"type": "redirect_to_url", "redirect_to_url": object{"return_url": ret, "url": page}}
		} else {
			si["next_action"] = object{"type": "use_stripe_sdk", "use_stripe_sdk": object{"type": "three_d_secure_redirect", "stripe_js": page}}
		}
		s.emit("setup_intent.requires_action", si, nil)
		return nil
	}
	if c.kind == "" && c.code != "" && !c.attaches {
		return s.refuseSI(si, pm, c.code, c.decline, c.message)
	}
	if cus := str(si["customer"]); cus != "" {
		if bad := s.attachTo(pm, cus); bad != nil {
			return bad
		}
	}
	pm["_set_up"] = true
	si["status"], si["next_action"], si["last_setup_error"] = "succeeded", nil, nil
	s.emit("setup_intent.succeeded", si, nil)
	if sub := s.objs[str(si["_sub"])]; sub != nil {
		sub["pending_setup_intent"] = nil
		if dig(sub, "payment_settings", "save_default_payment_method") == "on_subscription" {
			sub["default_payment_method"] = pm["id"]
		}
		s.emit("customer.subscription.updated", sub, object{"pending_setup_intent": si["id"]})
	}
	return nil
}

func (s *stripe) refuseSI(si, pm object, code, decline, msg string) *Reply {
	e := object{"code": code, "message": msg, "payment_method": s.out(pm, nil)}
	if decline != "" {
		e["decline_code"] = decline
	}
	last, _ := clone(e).(object)
	last["type"] = "card_error"
	si["last_setup_error"], si["status"], si["payment_method"], si["next_action"] = last, "requires_payment_method", nil, nil
	s.emit("setup_intent.setup_failed", si, nil)
	e["setup_intent"] = s.out(si, nil)
	r := s.cardErr(402, e)
	return &r
}

func (s *stripe) cancelSI(q *Req, si object) *Reply {
	why, bad := s.oneOf(q, "cancellation_reason", "", []string{"abandoned", "duplicate", "requested_by_customer"})
	if bad != nil {
		return bad
	}
	si["status"], si["cancellation_reason"], si["next_action"] = "canceled", orNil(why), nil
	s.emit("setup_intent.canceled", si, nil)
	return nil
}

// --- customer portal --------------------------------------------------

// portalConfig is the one configuration the mock has.
func (s *stripe) portalConfig() object {
	for _, id := range s.order {
		if c := s.get(id, "billing_portal.configuration"); c != nil {
			return c
		}
	}
	return s.keep(object{"id": s.id("bpc_"), "object": "billing_portal.configuration", "active": true, "application": nil,
		"business_profile": object{"headline": nil, "privacy_policy_url": nil, "terms_of_service_url": nil}, "created": s.now(), "default_return_url": nil,
		"features": object{"customer_update": object{"allowed_updates": []any{}, "enabled": false}, "invoice_history": object{"enabled": true},
			"payment_method_update": object{"enabled": true, "payment_method_configuration": nil},
			"subscription_cancel":   object{"cancellation_reason": object{"enabled": false, "options": []any{}}, "enabled": true, "mode": "at_period_end", "proration_behavior": "none"},
			"subscription_update":   object{"default_allowed_updates": []any{}, "enabled": false, "proration_behavior": "none", "schedule_at_period_end": object{"conditions": []any{}}, "trial_update_behavior": "end_trial"}},
		"is_default": true, "livemode": false, "login_page": object{"enabled": false, "url": nil}, "metadata": object{}, "name": nil, "updated": s.now()})
}

func (s *stripe) createPortal(q *Req) Reply {
	cus, bad := s.customer(q)
	if bad != nil {
		return *bad
	}
	if cus == "" {
		return s.missing("customer")
	}
	if s.arg(q, "flow_data") != nil {
		return s.Fail(q, FailUnsupported, 501, "agnt mock: flow_data (a link to one portal page) is not supported")
	}
	cfg := s.portalConfig()
	if id := s.text(q, "configuration"); id != "" && id != cfg["id"] {
		return s.noSuch("configuration", id, "configuration")
	}
	id := s.id("bps_")
	return s.done(q, s.keep(object{"id": id, "object": "billing_portal.session", "configuration": cfg["id"], "created": s.now(), "customer": cus, "customer_account": nil, "flow": nil,
		"livemode": false, "locale": orNil(s.text(q, "locale")), "on_behalf_of": nil, "return_url": orNil(s.text(q, "return_url")), "url": s.srv.URL() + "/portal/" + id}))
}

func (s *stripe) portalPage(q *Req) Reply { return s.portal(q, "") }

func (s *stripe) portal(q *Req, msg string) Reply {
	ps := s.get(q.Path["session"], "billing_portal.session")
	if ps == nil {
		return page{Title: "No such portal session", Provider: "Stripe", Text: "The mock forgets everything when it restarts."}.reply(404)
	}
	p := page{Title: "Your subscriptions", Provider: "Stripe", Error: msg, Link: str(ps["return_url"])}
	for _, id := range s.order {
		sub := s.get(id, "subscription")
		if sub == nil || sub["customer"] != ps["customer"] || sub["status"] == "canceled" {
			continue
		}
		name := str(dig(s.objs[str(dig(asList(dig(sub, "items", "data"))[0], "price", "product"))], "name"))
		state, act := str(sub["status"]), [2]string{"cancel:" + id, "Cancel " + name}
		if sub["cancel_at_period_end"] == true {
			state, act = "ends "+day(toInt(sub["cancel_at"])), [2]string{"renew:" + id, "Keep " + name}
		}
		p.Lines = append(p.Lines, [2]string{name, state})
		p.Buttons = append(p.Buttons, act)
	}
	if len(p.Lines) == 0 {
		p.Text = "This customer has no subscriptions."
	}
	p.Cards = pageCards
	p.Buttons = append(p.Buttons, [2]string{"card", "Use this card from now on"})
	return p.reply(200)
}

func (s *stripe) portalSubmit(q *Req) Reply {
	ps := s.get(q.Path["session"], "billing_portal.session")
	if ps == nil {
		return s.portalPage(q)
	}
	what, id, _ := strings.Cut(str(q.Form["do"]), ":")
	if what == "card" {
		c := testCards[str(q.Form["card"])]
		if c == nil {
			return s.portal(q, "Choose one of the test cards.")
		}
		pm := s.keep(s.newPM(c))
		if bad := s.attachTo(pm, str(ps["customer"])); bad != nil {
			return s.portal(q, str(dig(bad.Body, "error", "message")))
		}
		pm["_set_up"] = true
		cus := s.objs[str(ps["customer"])]
		cus["invoice_settings"].(object)["default_payment_method"] = pm["id"]
		s.emit("customer.updated", cus, object{})
		for _, id := range s.order {
			if sub := s.get(id, "subscription"); sub != nil && sub["customer"] == cus["id"] && sub["default_payment_method"] != nil && sub["status"] != "canceled" {
				sub["default_payment_method"] = pm["id"]
				s.emit("customer.subscription.updated", sub, object{})
			}
		}
		return s.portal(q, "")
	}
	sub := s.get(id, "subscription")
	if sub == nil || sub["customer"] != ps["customer"] || sub["status"] == "canceled" {
		return s.portal(q, "That subscription is not here any more.")
	}
	s.endAtPeriod(sub, what == "cancel")
	s.emit("customer.subscription.updated", sub, object{"cancel_at_period_end": what != "cancel"})
	return s.portal(q, "")
}

func (s *stripe) endAtPeriod(sub object, end bool) {
	sub["cancel_at_period_end"], sub["cancel_at"], sub["canceled_at"] = end, nil, nil
	sub["cancellation_details"].(object)["reason"] = nil
	if end {
		sub["cancel_at"], sub["canceled_at"] = dig(asList(dig(sub, "items", "data"))[0], "current_period_end"), s.now()
		sub["cancellation_details"].(object)["reason"] = "cancellation_requested"
	}
}

// --- the hosted invoice page ------------------------------------------

func (s *stripe) invoicePage(q *Req) Reply { return s.showInvoice(q, "") }

func (s *stripe) showInvoice(q *Req, msg string) Reply {
	inv := s.get(q.Path["invoice"], "invoice")
	if inv == nil || inv["status"] == "draft" {
		return page{Title: "No such invoice", Provider: "Stripe"}.reply(404)
	}
	cur := str(inv["currency"])
	p := page{Title: "Invoice " + str(inv["number"]) + ": " + str(inv["status"]), Provider: "Stripe", Error: msg}
	for _, l := range asList(dig(inv, "lines", "data")) {
		p.Lines = append(p.Lines, [2]string{str(dig(l, "description")), money(toInt(dig(l, "amount")), cur)})
	}
	p.Lines = append(p.Lines, [2]string{"Due", money(toInt(inv["amount_remaining"]), cur)})
	if inv["status"] == "open" {
		p.Cards, p.Email, p.Buttons = pageCards, str(inv["customer_email"]), [][2]string{{"pay", "Pay"}}
	}
	return p.reply(200)
}

func (s *stripe) invoiceSubmit(q *Req) Reply {
	inv := s.get(q.Path["invoice"], "invoice")
	c := testCards[str(q.Form["card"])]
	if inv == nil || inv["status"] != "open" {
		return s.showInvoice(q, "")
	}
	if c == nil {
		return s.showInvoice(q, "Choose one of the test cards.")
	}
	if bad := s.payInvoice(inv, str(s.keep(s.newPM(c))["id"]), false, true); bad != nil {
		return s.showInvoice(q, str(dig(bad.Body, "error", "message")))
	}
	return s.showInvoice(q, "")
}

// --- small additions to products, prices, methods and refunds ---------

func (s *stripe) updatePM(q *Req) Reply {
	pm := s.get(q.Path["payment_method"], "payment_method")
	if pm == nil {
		return s.noSuch("PaymentMethod", q.Path["payment_method"], "")
	}
	if pm["customer"] == nil {
		return s.err(400, "invalid_request_error", "", "", "You must save this PaymentMethod to a customer before you can update it.")
	}
	s.setBilling(pm, asMap(s.arg(q, "billing_details")))
	if c := asMap(s.arg(q, "card")); c != nil && pm["card"] != nil {
		for _, k := range []string{"exp_month", "exp_year"} {
			if n := atoi(str(c[k])); n > 0 {
				pm["card"].(object)[k] = n
			}
		}
	}
	s.meta(q, pm)
	s.emit("payment_method.updated", pm, object{})
	return s.done(q, pm)
}

func (s *stripe) customerPMs(q *Req) Reply {
	cus := q.Path["customer"]
	if s.get(cus, "customer") == nil {
		return s.noSuch("customer", cus, "")
	}
	t := s.text(q, "type")
	return s.list(q, "payment_method", "/v1/customers/"+url.PathEscape(cus)+"/payment_methods", func(o object) bool { return o["customer"] == cus && (t == "" || o["type"] == t) })
}

func (s *stripe) customerPM(q *Req) Reply {
	pm := s.get(q.Path["payment_method"], "payment_method")
	if pm == nil || pm["customer"] != q.Path["customer"] {
		return s.noSuch("PaymentMethod", q.Path["payment_method"], "")
	}
	return s.done(q, pm)
}

func (s *stripe) updateProduct(q *Req) Reply {
	p := s.get(q.Path["id"], "product")
	if p == nil {
		return s.noSuch("product", q.Path["id"], "")
	}
	for _, k := range []string{"name", "description", "statement_descriptor", "unit_label", "url"} {
		if v := s.arg(q, k); v != nil {
			p[k] = orNil(str(v))
		}
	}
	if v := s.text(q, "active"); v != "" {
		p["active"] = v == "true"
	}
	if im := asList(s.arg(q, "images")); im != nil {
		p["images"] = im
	}
	if id := s.text(q, "default_price"); id != "" {
		if pr := s.get(id, "price"); pr == nil || pr["product"] != p["id"] {
			return s.noSuch("price", id, "default_price")
		}
		p["default_price"] = id
	}
	s.meta(q, p)
	p["updated"] = s.now()
	s.emit("product.updated", p, object{})
	return s.done(q, p)
}

func (s *stripe) deleteProduct(q *Req) Reply {
	id := q.Path["id"]
	p := s.get(id, "product")
	if p == nil {
		return s.noSuch("product", id, "")
	}
	for _, o := range s.order {
		if pr := s.get(o, "price"); pr != nil && pr["product"] == id {
			return s.err(400, "invalid_request_error", "", "id", "This product cannot be deleted because it has one or more user-created prices.")
		}
	}
	delete(s.objs, id)
	s.emit("product.deleted", p, nil)
	return s.done(q, object{"id": id, "object": "product", "deleted": true})
}

func (s *stripe) updatePrice(q *Req) Reply {
	p := s.get(q.Path["price"], "price")
	if p == nil {
		return s.noSuch("price", q.Path["price"], "")
	}
	if v := s.arg(q, "nickname"); v != nil {
		p["nickname"] = orNil(str(v))
	}
	if v := s.text(q, "active"); v != "" {
		p["active"] = v == "true"
	}
	if v := s.arg(q, "lookup_key"); v != nil {
		if bad := s.setLookup(q, p, str(v)); bad != nil {
			return *bad
		}
	}
	s.meta(q, p)
	s.emit("price.updated", p, object{})
	return s.done(q, p)
}

// setLookup gives a price a lookup key, which only one active price may have.
func (s *stripe) setLookup(q *Req, p object, key string) *Reply {
	move := s.text(q, "transfer_lookup_key") == "true"
	for _, id := range s.order {
		o := s.get(id, "price")
		if key == "" || o == nil || o["id"] == p["id"] || o["lookup_key"] != key {
			continue
		}
		if !move {
			r := s.err(400, "invalid_request_error", "", "lookup_key", "A price (`"+id+"`) already uses that lookup key.")
			return &r
		}
		o["lookup_key"] = nil
	}
	p["lookup_key"] = orNil(key)
	return nil
}

func (s *stripe) listPrices(q *Req) Reply {
	want := map[string]string{}
	for _, f := range []string{"active", "product", "type", "currency"} {
		want[f] = s.text(q, f)
	}
	var keys []string
	for k, v := range q.Query {
		if strings.HasPrefix(k, "lookup_keys") {
			keys = append(keys, v...)
		}
	}
	s.used["lookup_keys"] = true
	return s.list(q, "price", "/v1/prices", func(o object) bool {
		for f, v := range want {
			if v != "" && str(o[f]) != v {
				return false
			}
		}
		return len(keys) == 0 || slices.Contains(keys, str(o["lookup_key"]))
	})
}

func (s *stripe) updateRefund(q *Req) Reply {
	re := s.get(q.Path["refund"], "refund")
	if re == nil {
		return s.noSuch("refund", q.Path["refund"], "")
	}
	s.meta(q, re)
	s.emit("refund.updated", re, object{})
	return s.done(q, re)
}

// finishRefund is the bank's later answer to a refund: the two published
// cards whose refunds do not settle at once.
func (s *stripe) finishRefund(re, ch object, fails bool) {
	// Once only: a playbook may answer for the bank before the timer does.
	if re["_finished"] == true {
		return
	}
	re["_finished"] = true
	if fails {
		re["status"], re["failure_reason"] = "failed", "unknown"
		ch["amount_refunded"] = toInt(ch["amount_refunded"]) - toInt(re["amount"])
		ch["refunded"] = false
		s.emit("refund.failed", re, object{"status": "succeeded"})
		return
	}
	re["status"] = "succeeded"
	s.emit("refund.updated", re, object{"status": "pending"})
}
