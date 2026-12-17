package mocks

import (
	"fmt"
	"slices"
	"strings"
	"time"
)

var intervals = []string{"day", "week", "month", "year"}

func (s *stripe) newCustomer(id string) object {
	return s.keep(object{"id": id, "object": "customer", "address": nil, "balance": 0, "created": s.now(), "currency": nil, "default_source": nil, "delinquent": false,
		"description": nil, "email": nil, "invoice_prefix": s.srv.set.ids.str(upper, 8),
		"invoice_settings": object{"custom_fields": nil, "default_payment_method": nil, "footer": nil, "rendering_options": nil},
		"livemode":         false, "metadata": object{}, "name": nil, "next_invoice_sequence": 1, "phone": nil, "preferred_locales": []any{}, "shipping": nil, "tax_exempt": "none", "test_clock": nil})
}

func (s *stripe) setCustomer(q *Req, c object) *Reply {
	for _, k := range []string{"email", "name", "phone", "description"} {
		if v := s.arg(q, k); v != nil {
			if k == "email" && str(v) != "" && !strings.Contains(str(v), "@") {
				r := s.err(400, "invalid_request_error", "email_invalid", "email", "Invalid email address: "+clip(str(v), 80))
				return &r
			}
			c[k] = orNil(str(v))
		}
	}
	for _, k := range []string{"address", "shipping"} {
		if v := asMap(s.arg(q, k)); v != nil {
			c[k] = v
		}
	}
	s.meta(q, c)
	if id := s.text(q, "payment_method"); id != "" {
		pm, bad := s.resolvePM(q, id, "payment_method")
		if bad == nil {
			bad = s.attachTo(pm, str(c["id"]))
		}
		if bad != nil {
			return bad
		}
	}
	if d := str(dig(asMap(s.arg(q, "invoice_settings")), "default_payment_method")); d != "" {
		pm, bad := s.resolvePM(q, d, "invoice_settings[default_payment_method]")
		if bad != nil {
			return bad
		}
		if pm["customer"] != c["id"] {
			r := s.err(400, "invalid_request_error", "resource_missing", "invoice_settings[default_payment_method]", "The customer does not have a payment method with the ID "+clip(d, 80)+". The payment method must be attached to the customer.")
			return &r
		}
		c["invoice_settings"].(object)["default_payment_method"] = pm["id"]
	}
	return nil
}

func (s *stripe) createCustomer(q *Req) Reply {
	clock, bad := s.clockCustomer(q)
	if bad != nil {
		return *bad
	}
	if clock != nil {
		defer s.on(str(clock["id"]))()
	}
	before := len(s.order)
	c := s.newCustomer(s.id("cus_"))
	if clock != nil {
		c["test_clock"] = clock["id"]
	}
	if bad := s.setCustomer(q, c); bad != nil {
		s.forget(before)
		return *bad
	}
	s.emit("customer.created", c, nil)
	return s.done(q, c)
}

func (s *stripe) updateCustomer(q *Req) Reply {
	c := s.get(q.Path["customer"], "customer")
	if c == nil {
		return s.noSuch("customer", q.Path["customer"], "")
	}
	defer s.on(str(c["test_clock"]))()
	if bad := s.setCustomer(q, c); bad != nil {
		return *bad
	}
	s.emit("customer.updated", c, object{})
	return s.done(q, c)
}

func (s *stripe) deleteCustomer(q *Req) Reply {
	id := q.Path["customer"]
	c := s.get(id, "customer")
	if c == nil {
		return s.noSuch("customer", id, "")
	}
	defer s.on(str(c["test_clock"]))()
	for _, sid := range s.order {
		if sub := s.get(sid, "subscription"); sub != nil && sub["customer"] == id && sub["status"] != "canceled" {
			s.endSub(sub)
		}
	}
	delete(s.objs, id)
	s.emit("customer.deleted", c, nil)
	return s.done(q, object{"id": id, "object": "customer", "deleted": true})
}

// --- products and prices ----------------------------------------------

func (s *stripe) newProduct(id, name string) object {
	return s.keep(object{"id": id, "object": "product", "active": true, "created": s.now(), "default_price": nil, "description": nil, "images": []any{}, "livemode": false,
		"marketing_features": []any{}, "metadata": object{}, "name": name, "package_dimensions": nil, "shippable": nil, "statement_descriptor": nil, "tax_code": nil,
		"unit_label": nil, "updated": s.now(), "url": nil})
}

func newRecurring(interval string, count int64) object {
	return object{"interval": interval, "interval_count": count, "meter": nil, "usage_type": "licensed"}
}

func (s *stripe) newPrice(id, product, currency string, amount int64, recurring any) object {
	typ := "one_time"
	if recurring != nil {
		typ = "recurring"
	}
	return s.keep(object{"id": id, "object": "price", "active": true, "billing_scheme": "per_unit", "created": s.now(), "currency": currency, "custom_unit_amount": nil,
		"livemode": false, "lookup_key": nil, "metadata": object{}, "nickname": nil, "product": product, "recurring": recurring, "tax_behavior": "unspecified",
		"tiers_mode": nil, "transform_quantity": nil, "type": typ, "unit_amount": amount, "unit_amount_decimal": str(float64(amount))})
}

func (s *stripe) createProduct(q *Req) Reply {
	name := s.text(q, "name")
	if name == "" {
		return s.missing("name")
	}
	id := s.text(q, "id")
	if id == "" {
		id = s.id("prod_")
	} else if s.objs[id] != nil {
		return s.err(400, "invalid_request_error", "resource_already_exists", "id", "Product already exists.")
	}
	p := s.newProduct(id, name)
	for _, k := range []string{"description", "statement_descriptor", "unit_label", "url"} {
		p[k] = orNil(s.text(q, k))
	}
	if s.text(q, "active") == "false" {
		p["active"] = false
	}
	if d := asMap(s.arg(q, "default_price_data")); d != nil {
		d["product"] = id
		pr, bad := s.priceFrom(q, d, "default_price_data")
		if bad != nil {
			s.forget(len(s.order) - 1)
			return *bad
		}
		p["default_price"] = pr["id"]
	}
	if im := asList(s.arg(q, "images")); im != nil {
		p["images"] = im
	}
	s.meta(q, p)
	s.emit("product.created", p, nil)
	return s.done(q, p)
}

// priceFrom reads price fields, from a price call or inline price_data.
func (s *stripe) priceFrom(q *Req, data object, at string) (object, *Reply) {
	name := func(k string) string {
		if at == "" {
			return k
		}
		head, rest, _ := strings.Cut(k, "[")
		if rest != "" {
			rest = "[" + rest
		}
		return at + "[" + head + "]" + rest
	}
	cur := strings.ToLower(str(data["currency"]))
	if cur == "" {
		r := s.missing(name("currency"))
		return nil, &r
	}
	if !currencyRe.MatchString(cur) {
		r := s.err(400, "invalid_request_error", "", name("currency"), "Invalid currency: "+clip(cur, 20)+".")
		return nil, &r
	}
	raw := str(data["unit_amount"])
	if raw == "" {
		r := s.err(400, "invalid_request_error", "parameter_missing", name("unit_amount"), "agnt mock: unit_amount is required; decimal, custom and tiered amounts are not supported")
		return nil, &r
	}
	n := atoi(raw)
	if str(float64(n)) != raw {
		r := s.err(400, "invalid_request_error", "parameter_invalid_integer", name("unit_amount"), "Invalid integer: "+clip(raw, 60))
		return nil, &r
	}
	product := str(data["product"])
	if pd := asMap(data["product_data"]); pd != nil && product == "" {
		if str(pd["name"]) == "" {
			r := s.missing(name("product_data[name]"))
			return nil, &r
		}
		product = str(s.newProduct(s.id("prod_"), str(pd["name"]))["id"])
	} else if product == "" {
		r := s.missing(name("product"))
		return nil, &r
	} else if s.get(product, "product") == nil {
		r := s.noSuch("product", product, name("product"))
		return nil, &r
	}
	var rec any
	if rd := asMap(data["recurring"]); rd != nil {
		iv := str(rd["interval"])
		if !slices.Contains(intervals, iv) {
			r := s.err(400, "invalid_request_error", "", name("recurring[interval]"), "Invalid recurring[interval]: must be one of day, week, month, or year")
			return nil, &r
		}
		rec = newRecurring(iv, int64(max(1, atoi(str(rd["interval_count"])))))
	}
	return s.newPrice(s.id("price_"), product, cur, int64(n), rec), nil
}

func (s *stripe) createPrice(q *Req) Reply {
	data := object{}
	for _, k := range []string{"currency", "unit_amount", "product", "product_data", "recurring"} {
		data[k] = s.arg(q, k)
	}
	before := len(s.order)
	p, bad := s.priceFrom(q, data, "")
	if bad != nil {
		return *bad
	}
	p["nickname"] = orNil(s.text(q, "nickname"))
	if bad := s.setLookup(q, p, s.text(q, "lookup_key")); bad != nil {
		s.forget(before)
		return *bad
	}
	if s.text(q, "active") == "false" {
		p["active"] = false
	}
	s.meta(q, p)
	s.emit("price.created", p, nil)
	return s.done(q, p)
}

// --- checkout ---------------------------------------------------------

func (s *stripe) createSession(q *Req) Reply {
	mode, bad := s.oneOf(q, "mode", "", []string{"payment", "subscription"}, "setup")
	if bad != nil {
		return *bad
	}
	if mode == "" {
		return s.missing("mode")
	}
	// Payment-mode checkout is the free basic Stripe; subscription and setup
	// mode are depth beyond a plain payment: Pro.
	if mode != "payment" && !s.srv.advanced() {
		return s.srv.proRefused(q, "checkout in "+mode+" mode")
	}
	ui, bad := s.oneOf(q, "ui_mode", "hosted_page", []string{"hosted_page", "hosted"}, "embedded_page", "embedded", "elements", "custom", "form")
	if bad != nil {
		return *bad
	}
	success := s.text(q, "success_url")
	if success == "" {
		return s.missing("success_url")
	}
	if !strings.HasPrefix(success, "http://") && !strings.HasPrefix(success, "https://") {
		return s.err(400, "invalid_request_error", "url_invalid", "success_url", "Not a valid URL")
	}
	items := asList(s.arg(q, "line_items"))
	if len(items) == 0 {
		return s.missing("line_items")
	}
	cus, bad := s.customer(q)
	if bad != nil {
		return *bad
	}
	before := len(s.order)
	var lines []any
	var total int64
	cur := ""
	recurring := 0
	var interval object
	for i, it := range items {
		at := "line_items[" + str(float64(i)) + "]"
		m := asMap(it)
		var price object
		if id := str(m["price"]); id != "" {
			if price = s.get(id, "price"); price == nil {
				s.forget(before)
				return s.noSuch("price", id, at+"[price]")
			}
		} else if pd := asMap(m["price_data"]); pd != nil {
			if price, bad = s.priceFrom(q, pd, at+"[price_data]"); bad != nil {
				s.forget(before)
				return *bad
			}
		} else {
			return s.missing(at + "[price]")
		}
		qty := int64(atoi(str(m["quantity"])))
		if qty < 1 {
			s.forget(before)
			return s.missing(at + "[quantity]")
		}
		if cur != "" && cur != price["currency"] {
			s.forget(before)
			return s.err(400, "invalid_request_error", "", "line_items", "All prices on a Checkout Session must use the same currency.")
		}
		cur = str(price["currency"])
		if rec := asMap(price["recurring"]); rec != nil {
			if mode == "subscription" && mixedIntervals(interval, rec) {
				s.forget(before)
				return s.Fail(q, FailUnsupported, 501, "agnt mock: a subscription whose prices bill on different intervals is not supported")
			}
			interval = rec
			recurring++
		}
		sum := toInt(price["unit_amount"]) * qty
		total += sum
		lines = append(lines, object{"id": s.id("li_"), "object": "item", "amount_discount": 0, "amount_subtotal": sum, "amount_tax": 0, "amount_total": sum, "currency": cur,
			"description": dig(s.objs[str(price["product"])], "name"), "price": clone(price), "quantity": qty})
	}
	if recurring > 0 && mode == "payment" {
		s.forget(before)
		return s.err(400, "invalid_request_error", "", "mode", "You specified `payment` mode but passed a recurring price. Either switch to `subscription` mode or use only one-time prices.")
	}
	if recurring == 0 && mode == "subscription" {
		s.forget(before)
		return s.err(400, "invalid_request_error", "", "mode", "You must provide at least one recurring price in `subscription` mode when using prices.")
	}
	if mode == "subscription" && recurring != len(items) {
		s.forget(before)
		return s.Fail(q, FailUnsupported, 501, "agnt mock: Checkout subscriptions with both one-time and recurring prices are not supported")
	}
	// A discount changes what the customer pays, so it is applied, never
	// noted and ignored: an app that passes one must see Stripe's total.
	var deals []deal
	if v := s.arg(q, "discounts"); v != nil {
		if !s.srv.advanced() {
			s.forget(before)
			return s.srv.proRefused(q, "discounts on a Checkout Session")
		}
		if mode != "payment" {
			s.forget(before)
			return s.Fail(q, FailUnsupported, 501, "agnt mock: discounts on a Checkout Session in "+mode+" mode are not supported; payment mode is")
		}
		if deals, bad = s.deals(q, purchaseOf{cus, cur, total}); bad != nil {
			s.forget(before)
			return *bad
		}
		if len(deals) > 1 {
			s.forget(before)
			return s.err(400, "invalid_request_error", "", "discounts", "Only up to one discount may be specified on a Checkout Session.")
		}
	}
	if s.text(q, "allow_promotion_codes") == "true" {
		s.forget(before)
		return s.Fail(q, FailUnsupported, 501, "agnt mock: allow_promotion_codes is not supported: the mock's checkout page has no field for a code. Pass the code with discounts[0][promotion_code]")
	}
	subtotal, discount := total, int64(0)
	if len(deals) == 1 {
		discount = off(deals[0].coupon, total)
		var amounts []int64
		for _, l := range lines {
			amounts = append(amounts, toInt(asMap(l)["amount_subtotal"]))
		}
		for i, part := range spread(discount, amounts) {
			l := asMap(lines[i])
			l["amount_discount"], l["amount_total"] = part, toInt(l["amount_subtotal"])-part
		}
		total -= discount
		if total == 0 {
			s.forget(before)
			return s.Fail(q, FailUnsupported, 501, "agnt mock: a Checkout Session whose discount brings the total to 0 is not supported; what Stripe reports for it (payment_status, a PaymentIntent or none) is not documented in the pages the mock follows")
		}
	}
	id := "cs_test_" + s.srv.set.ids.str(alnum, 48)
	cs := s.keep(object{"id": id, "object": "checkout.session", "adaptive_pricing": nil, "after_expiration": nil, "allow_promotion_codes": nil, "amount_subtotal": subtotal, "amount_total": total,
		"automatic_tax": object{"enabled": false, "liability": nil, "provider": nil, "status": nil}, "billing_address_collection": nil, "cancel_url": orNil(s.text(q, "cancel_url")),
		"client_reference_id": orNil(s.text(q, "client_reference_id")), "client_secret": nil, "consent": nil, "consent_collection": nil, "created": s.now(), "currency": cur,
		"custom_fields": []any{}, "custom_text": object{"after_submit": nil, "shipping_address": nil, "submit": nil, "terms_of_service_acceptance": nil}, "customer": orNil(cus),
		"customer_creation": nil, "customer_details": nil, "customer_email": orNil(s.text(q, "customer_email")), "discounts": []any{}, "expires_at": s.now() + 86400, "invoice": nil,
		"invoice_creation": nil, "livemode": false, "locale": nil, "metadata": object{}, "mode": mode, "payment_intent": nil, "payment_link": nil, "payment_method_collection": nil,
		"payment_method_options": object{}, "payment_method_types": []any{"card"}, "payment_status": "unpaid", "phone_number_collection": object{"enabled": false}, "recovered_from": nil,
		"setup_intent": nil, "shipping_address_collection": nil, "shipping_cost": nil, "shipping_options": []any{}, "status": "open", "submit_type": nil, "subscription": nil, "success_url": success,
		"total_details": object{"amount_discount": discount, "amount_shipping": 0, "amount_tax": 0}, "ui_mode": ui, "url": s.srv.URL() + "/pay/" + id,
		"_line_items": object{"object": "list", "data": lines, "has_more": false, "url": "/v1/checkout/sessions/" + id + "/line_items"},
		"_pi_data":    s.arg(q, "payment_intent_data"), "_sub_data": s.arg(q, "subscription_data")})
	for k, does := range map[string][]string{"_pi_data": {"metadata", "description", "capture_method", "setup_future_usage", "receipt_email"}, "_sub_data": {"metadata", "trial_period_days"}} {
		for _, f := range keysOf(asMap(cs[k])) {
			if !slices.Contains(does, f) {
				q.Note("%s.%s was accepted and has no effect in this mock", strings.TrimPrefix(k, "_"), f)
			}
		}
	}
	if mode == "payment" && cus == "" {
		cs["customer_creation"] = orDefault(s.text(q, "customer_creation"), "if_required")
	}
	// In this API version a session's payment methods are computed for its
	// currency, and allowed_payment_method_types filters them (spec3). Of
	// what the mock simulates, a euro session offers card, sepa_debit and
	// ideal. Dollar sessions offer ACH on request.
	offered := []string{"card"}
	if cur == "eur" {
		offered = []string{"card", "sepa_debit", "ideal"}
	}
	if allowed := strs(asList(s.arg(q, "allowed_payment_method_types"))); len(allowed) > 0 {
		if cur == "usd" && slices.Contains(allowed, "us_bank_account") {
			offered = append(offered, "us_bank_account")
		}
		offered = slices.DeleteFunc(offered, func(t string) bool { return !slices.Contains(allowed, t) })
		for _, t := range allowed {
			if !slices.Contains(payTypes, t) {
				s.forget(before)
				return s.Fail(q, FailUnsupported, 501, "agnt mock: Checkout does not simulate payment method type "+clip(t, 40))
			}
		}
	}
	for _, t := range strs(asList(s.arg(q, "excluded_payment_method_types"))) {
		offered = slices.DeleteFunc(offered, func(x string) bool { return x == t })
	}
	if len(offered) == 0 {
		s.forget(before)
		return s.err(400, "invalid_request_error", "", "allowed_payment_method_types", "No payment method this Checkout Session allows can take "+cur+".")
	}
	types := make([]any, len(offered))
	for i, t := range offered {
		types[i] = t
	}
	cs["payment_method_types"] = types
	if len(deals) == 1 {
		// Redeemed when the session is paid (paySession), so an abandoned
		// checkout does not use up a coupon's max_redemptions.
		var promo any
		if deals[0].promo != nil {
			promo = deals[0].promo["id"]
		}
		cs["discounts"], cs["_coupon"], cs["_promo"] = []any{object{"coupon": deals[0].coupon["id"], "promotion_code": promo}}, deals[0].coupon["id"], promo
	}
	s.meta(q, cs)
	return s.done(q, cs)
}

func (s *stripe) expireSession(q *Req) Reply {
	cs := s.get(q.Path["session"], "checkout.session")
	if cs == nil {
		return s.noSuch("checkout.session", q.Path["session"], "")
	}
	if cs["status"] != "open" {
		return s.err(400, "invalid_request_error", "", "", "Only Checkout Sessions with a status in [\"open\"] can be expired. This Checkout Session has a status of `"+str(cs["status"])+"`.")
	}
	cs["status"], cs["url"] = "expired", nil
	s.emit("checkout.session.expired", cs, nil)
	return s.done(q, cs)
}

// paySession is the customer submitting the checkout page with a test card.
// It returns "" when paid, "auth" when 3-D Secure is needed, else the
// refusal's message.
func (s *stripe) paySession(cs object, c *testCard, email string, authed bool) string {
	if cs["status"] != "open" {
		return "This checkout session is no longer open."
	}
	line := s.lineOf(str(cs["customer"]))
	if cs["mode"] == "subscription" && line != "" && len(s.subsOf(str(cs["customer"]))) >= clockSubs {
		return clockSubLimit()
	}
	defer s.on(line)()
	kind := orDefault(c.kind, "card")
	if !slices.Contains(strs(asList(cs["payment_method_types"])), kind) {
		return "This checkout session does not take " + kind + "; its payment_method_types are " + strings.Join(strs(asList(cs["payment_method_types"])), ", ") + "."
	}
	var pm object
	if c.kind != "" {
		pm = s.keep(s.newBankPM(c))
	} else {
		pm = s.keep(s.newPM(c))
	}
	if email == "" {
		email = orDefault(str(cs["customer_email"]), "customer@example.com")
	}
	pm["billing_details"].(object)["email"] = email
	cus := str(cs["customer"])
	if cus == "" && (cs["mode"] == "subscription" || cs["customer_creation"] == "always") {
		o := s.newCustomer(s.id("cus_"))
		o["email"] = email
		s.emit("customer.created", o, nil)
		cus = str(o["id"])
	}
	var pi object
	if cs["mode"] == "payment" {
		if pi = s.objs[str(cs["_pi"])]; pi == nil {
			pi = s.newPI(toInt(cs["amount_total"]), str(cs["currency"]))
			cs["_pi"], pi["_session"], pi["payment_method_types"] = pi["id"], cs["id"], cs["payment_method_types"]
			d := asMap(cs["_pi_data"])
			for _, k := range []string{"description", "capture_method", "setup_future_usage", "receipt_email"} {
				if v := str(d[k]); v != "" {
					pi[k] = v
				}
			}
			if m := asMap(d["metadata"]); m != nil {
				pi["metadata"] = m
			}
			s.emit("payment_intent.created", pi, nil)
		}
		pi["customer"], pi["payment_method"] = orNil(cus), pm["id"]
		if c.auth != "" && !authed {
			return "auth"
		}
		if bad := s.charge(pi, chargeOpts{authed: authed}); bad != nil {
			return str(dig(bad.Body, "error", "message"))
		}
		cs["payment_intent"] = pi["id"]
		if c := s.get(str(cs["_coupon"]), "coupon"); c != nil && cs["_redeemed"] == nil {
			d := s.discount(deal{coupon: c, promo: s.get(str(cs["_promo"]), "promotion_code")}, cus, "checkout_session", str(cs["id"]))
			cs["_redeemed"] = d["id"]
			for _, l := range asList(asMap(cs["_line_items"])["data"]) {
				l := asMap(l)
				l["discounts"] = []any{object{"amount": l["amount_discount"], "discount": clone(d)}}
			}
		}
	} else {
		if c.auth != "" && !authed {
			return "auth"
		}
		if bad := s.attachTo(pm, cus); bad != nil {
			return str(dig(bad.Body, "error", "message"))
		}
		var items []any
		for _, l := range asMap(cs["_line_items"])["data"].([]any) {
			items = append(items, object{"price": dig(l, "price", "id"), "quantity": dig(l, "quantity")})
		}
		d := asMap(cs["_sub_data"])
		var trialEnd int64
		if days := int64(atoi(str(d["trial_period_days"]))); days > 0 {
			trialEnd = s.now() + days*86400
		}
		sub := s.newSub(cus, items, str(pm["id"]), trialEnd)
		if m := asMap(d["metadata"]); m != nil {
			sub["metadata"] = m
		}
		if bad := s.startSub(sub, authed); bad != nil {
			s.endSub(sub)
			return str(dig(bad.Body, "error", "message"))
		}
		s.planSub(sub)
		cs["subscription"], cs["invoice"] = sub["id"], sub["latest_invoice"]
		inv := s.objs[str(cs["invoice"])]
		pi = s.objs[str(inv["_pi"])]
		if pi != nil {
			pi["_session"] = cs["id"]
		}
	}
	cs["customer"], cs["status"], cs["url"], cs["payment_status"] = orNil(cus), "complete", nil, "paid"
	// A capture still to come, or a bank debit still processing, completes
	// the session unpaid; settleDebit sends async_payment_succeeded or
	// async_payment_failed when the bank answers.
	if pi == nil && cs["mode"] == "subscription" {
		cs["payment_status"] = "no_payment_required"
	} else if pi != nil && pi["status"] != "succeeded" {
		cs["payment_status"] = "unpaid"
	}
	cs["customer_details"] = object{"address": nil, "business_name": nil, "email": email, "individual_name": nil, "name": nil, "phone": nil, "tax_exempt": "none", "tax_ids": []any{}}
	s.emit("checkout.session.completed", cs, nil)
	return ""
}

// --- subscriptions and invoices ---------------------------------------

func addPeriod(t int64, rec object) int64 {
	return periodAt(t, rec, 1)
}

// Count from the anchor so a short February never shifts later periods.
func periodAt(t int64, rec object, periods int64) int64 {
	n := int(toInt(rec["interval_count"]) * periods)
	at := time.Unix(t, 0).UTC()
	switch rec["interval"] {
	case "day":
		return at.AddDate(0, 0, n).Unix()
	case "week":
		return at.AddDate(0, 0, 7*n).Unix()
	case "year":
		n *= 12
	}
	// The last day of a short month, not the first days of the next.
	next := at.AddDate(0, n, 0)
	if next.Day() != at.Day() {
		next = next.AddDate(0, 0, -next.Day())
	}
	return next.Unix()
}

func (s *stripe) newSub(cus string, items []any, pm string, trialEnd int64) object {
	now := s.now()
	id := s.id("sub_")
	var data []any
	cur := "usd"
	for _, it := range items {
		p := s.objs[str(dig(it, "price"))]
		if p == nil || p["recurring"] == nil {
			continue
		}
		cur = str(p["currency"])
		end := addPeriod(now, asMap(p["recurring"]))
		if trialEnd != 0 {
			end = trialEnd
		}
		qty := int64(1)
		if n := toInt(dig(it, "quantity")); n > 0 {
			qty = n
		}
		data = append(data, object{"id": s.id("si_"), "object": "subscription_item", "billing_thresholds": nil, "created": now, "current_period_start": now, "current_period_end": end,
			"discounts": []any{}, "metadata": object{}, "price": clone(p), "quantity": qty, "subscription": id, "tax_rates": []any{}})
	}
	var ts, te any
	if trialEnd != 0 {
		ts, te = now, trialEnd
	}
	return s.keep(object{"id": id, "object": "subscription", "application": nil, "application_fee_percent": nil, "automatic_tax": object{"disabled_reason": nil, "enabled": false, "liability": nil},
		"billing_cycle_anchor": now, "billing_cycle_anchor_config": nil, "billing_mode": object{"type": "flexible"}, "billing_schedules": []any{}, "billing_thresholds": nil, "cancel_at": nil,
		"cancel_at_period_end": false, "canceled_at": nil, "cancellation_details": object{"comment": nil, "feedback": nil, "reason": nil}, "collection_method": "charge_automatically",
		"created": now, "currency": cur, "customer": cus, "days_until_due": nil, "default_payment_method": orNil(pm), "default_source": nil, "default_tax_rates": []any{}, "description": nil,
		"discounts": []any{}, "ended_at": nil, "invoice_settings": object{"account_tax_ids": nil, "issuer": object{"type": "self"}},
		"items":          object{"object": "list", "data": data, "has_more": false, "url": "/v1/subscription_items?subscription=" + id},
		"latest_invoice": nil, "livemode": false, "metadata": object{}, "next_pending_invoice_item_invoice": nil, "on_behalf_of": nil, "pause_collection": nil,
		"payment_settings":              object{"payment_method_options": nil, "payment_method_types": nil, "save_default_payment_method": "off"},
		"pending_invoice_item_interval": nil, "pending_setup_intent": nil, "pending_update": nil, "schedule": nil, "start_date": now, "status": "incomplete", "test_clock": orNil(s.lineOf(cus)),
		"transfer_data": nil, "trial_end": te, "trial_settings": object{"end_behavior": object{"missing_payment_method": "create_invoice"}}, "trial_start": ts})
}

func (s *stripe) subPM(sub object) string {
	if pm := str(sub["default_payment_method"]); pm != "" {
		return pm
	}
	return str(dig(s.objs[str(sub["customer"])], "invoice_settings", "default_payment_method"))
}

func clockSubLimit() string {
	return fmt.Sprintf("A customer on a test clock can have at most %d subscriptions.", clockSubs)
}

func mixedIntervals(first, rec object) bool {
	return first != nil && (rec["interval"] != first["interval"] || toInt(rec["interval_count"]) != toInt(first["interval_count"]))
}

func (s *stripe) createSub(q *Req) Reply {
	cus, bad := s.customer(q)
	if bad != nil {
		return *bad
	}
	if cus == "" {
		return s.missing("customer")
	}
	if line := s.lineOf(cus); line != "" {
		defer s.on(line)()
		if len(s.subsOf(cus)) >= clockSubs {
			return s.err(400, "invalid_request_error", "", "customer", clockSubLimit())
		}
	}
	for _, k := range []string{"billing_cycle_anchor", "cancel_at", "pause_collection"} {
		if s.arg(q, k) != nil {
			return s.Fail(q, FailUnsupported, 501, "agnt mock: "+k+" on subscription creation is not supported")
		}
	}
	missingPM := "create_invoice"
	if v := dig(asMap(s.arg(q, "trial_settings")), "end_behavior", "missing_payment_method"); v != nil {
		missingPM = str(v)
		if missingPM != "cancel" && missingPM != "pause" && missingPM != "create_invoice" {
			return s.err(400, "invalid_request_error", "", "trial_settings[end_behavior][missing_payment_method]", "Invalid trial_settings[end_behavior][missing_payment_method]: must be one of cancel, create_invoice, or pause")
		}
	}
	items := asList(s.arg(q, "items"))
	if len(items) == 0 {
		return s.missing("items")
	}
	var recurring object
	for i, it := range items {
		at := "items[" + str(float64(i)) + "][price]"
		id := str(dig(it, "price"))
		if id == "" {
			return s.err(400, "invalid_request_error", "parameter_missing", at, "agnt mock: each item needs a price id; inline price_data is supported on checkout sessions only")
		}
		p := s.get(id, "price")
		if p == nil {
			return s.noSuch("price", id, at)
		}
		if p["recurring"] == nil {
			return s.err(400, "invalid_request_error", "", at, "The price specified is set to `type=one_time` but this field only accepts prices with `type=recurring`.")
		}
		rec := asMap(p["recurring"])
		if mixedIntervals(recurring, rec) {
			return s.Fail(q, FailUnsupported, 501, "agnt mock: a subscription whose prices bill on different intervals is not supported")
		}
		recurring = rec
		if n := atoi(str(dig(it, "quantity"))); n > 0 {
			it.(object)["quantity"] = int64(n)
		}
	}
	behaviour, bad := s.oneOf(q, "payment_behavior", "allow_incomplete", []string{"allow_incomplete", "default_incomplete", "error_if_incomplete"}, "pending_if_incomplete")
	if bad != nil {
		return *bad
	}
	if _, bad := s.oneOf(q, "collection_method", "", []string{"charge_automatically"}, "send_invoice"); bad != nil {
		return *bad
	}
	pm := ""
	if id := s.text(q, "default_payment_method"); id != "" {
		o, bad := s.resolvePM(q, id, "default_payment_method")
		if bad != nil {
			return *bad
		}
		if o["customer"] != cus {
			return s.err(400, "invalid_request_error", "resource_missing", "default_payment_method", "The customer does not have a payment method with the ID "+clip(id, 80)+". The payment method must be attached to the customer.")
		}
		pm = str(o["id"])
	}
	days, hasDays, bad := s.whole(q, "trial_period_days")
	if bad != nil {
		return *bad
	}
	var trialEnd int64
	if s.arg(q, "trial_end") != nil {
		if hasDays {
			return s.err(400, "invalid_request_error", "", "trial_end", "Specify only one of trial_end and trial_period_days.")
		}
		if s.text(q, "trial_end") != "now" {
			end, ok, bad := s.whole(q, "trial_end")
			if bad != nil {
				return *bad
			}
			if !ok || end <= s.now() {
				return s.err(400, "invalid_request_error", "", "trial_end", "trial_end must be a future timestamp or now.")
			}
			trialEnd = end
		}
	} else if days > 0 {
		trialEnd = s.now() + days*86400
	}
	var first int64
	cur := ""
	for _, it := range items {
		p := s.objs[str(dig(it, "price"))]
		first += toInt(p["unit_amount"]) * max(1, toInt(dig(it, "quantity")))
		if cur != "" && cur != p["currency"] {
			return s.err(400, "invalid_request_error", "", "items", "All prices on a subscription must use the same currency.")
		}
		cur = str(p["currency"])
	}
	deals, bad := s.deals(q, purchaseOf{cus, cur, first})
	if bad != nil {
		return *bad
	}
	save, bad := s.saveDefault(q)
	if bad != nil {
		return *bad
	}
	before := len(s.order)
	sub := s.newSub(cus, items, pm, trialEnd)
	sub["trial_settings"] = object{"end_behavior": object{"missing_payment_method": missingPM}}
	s.meta(q, sub)
	sub["description"] = orNil(s.text(q, "description"))
	if s.text(q, "cancel_at_period_end") == "true" {
		s.endAtPeriod(sub, true)
	}
	if save != "" {
		sub["payment_settings"].(object)["save_default_payment_method"] = save
	}
	if s.subPM(sub) == "" && behaviour != "default_incomplete" && trialEnd == 0 {
		s.forget(before)
		return s.err(400, "invalid_request_error", "resource_missing", "", "This customer has no attached payment source or default payment method. Please consider adding a default payment method.")
	}
	s.give(sub, deals, cus, "subscription")
	if behaviour == "default_incomplete" {
		if trialEnd != 0 {
			sub["status"] = "trialing"
		}
		s.emit("customer.subscription.created", sub, nil)
		// With nothing to pay now, the customer is asked for a card instead.
		if inv := s.subInvoice(sub, "subscription_create", true); inv["status"] == "paid" && s.subPM(sub) == "" {
			si := s.newSI(cus, "off_session")
			si["_sub"] = sub["id"]
			sub["pending_setup_intent"] = si["id"]
			s.emit("setup_intent.created", si, nil)
		}
		s.planSub(sub)
		return s.done(q, sub)
	}
	if bad := s.startSub(sub, false); bad != nil && behaviour == "error_if_incomplete" {
		// the events already sent describe the failed attempt
		s.endSub(sub)
		return *bad
	}
	s.planSub(sub)
	return s.done(q, sub)
}

// startSub bills the first period.
func (s *stripe) startSub(sub object, authed bool) *Reply {
	if sub["trial_end"] != nil {
		sub["status"] = "trialing"
	}
	s.emit("customer.subscription.created", sub, nil)
	inv := s.subInvoice(sub, "subscription_create", true)
	return s.payInvoice(inv, s.subPM(sub), !authed, authed)
}

func pad4(n int64) string {
	t := str(float64(n))
	return strings.Repeat("0", max(0, 4-len(t))) + t
}

func (s *stripe) payInvoice(inv object, pm string, off, authed bool) *Reply {
	if inv["status"] == "paid" {
		return nil // nothing was due
	}
	if pm == "" {
		r := s.err(400, "invalid_request_error", "", "", "There is no `default_payment_method` set on this Customer or Invoice. Please set either an `invoice.default_payment_method` or `customer.invoice_settings.default_payment_method`.")
		return &r
	}
	pi := s.objs[str(inv["_pi"])]
	pi["payment_method"] = pm
	return s.charge(pi, chargeOpts{offSession: off, authed: authed})
}

// autoPay marks the attempt while charge calls back into settlement or failure.
func (s *stripe) autoPay(inv object) *Reply {
	inv["_automatic"] = true
	defer delete(inv, "_automatic")
	pm := s.invoicePM(inv)
	if pm == "" && inv["status"] == "open" {
		s.invoiceFailed(s.objs[str(inv["_pi"])])
	}
	return s.payInvoice(inv, pm, true, false)
}

// Only the first manual attempt can advance the retry schedule.
func countAttempt(inv object) bool {
	n := toInt(inv["attempt_count"])
	if n > 0 && inv["_automatic"] != true {
		return false
	}
	inv["attempted"], inv["attempt_count"] = true, n+1
	return true
}

func (s *stripe) invoiceFailed(pi object) {
	inv := s.objs[str(pi["_invoice"])]
	if inv == nil || inv["status"] != "open" {
		return
	}
	counted := countAttempt(inv)
	// The next retry is on the invoice when invoice.payment_failed is sent
	// (docs.stripe.com/billing/revenue-recovery/smart-retries).
	retryable := inv["_sub"] != nil && inv["billing_reason"] != "subscription_create" && inv["collection_method"] == "charge_automatically"
	exhausted := counted && retryable && s.dunning(inv, pi)
	s.emit("invoice.payment_failed", inv, nil)
	if inv["_automatic"] == true && dig(pi, "last_payment_error", "code") == "authentication_required" {
		s.emit("invoice.payment_action_required", inv, nil)
	}
	sub := s.objs[str(inv["_sub"])]
	if sub != nil && sub["status"] == "incomplete" && inv["billing_reason"] == "subscription_create" {
		s.planSub(sub)
	}
	if sub != nil && sub["status"] == "active" {
		sub["status"] = "past_due"
		if s.trialEvents == nil {
			s.emit("customer.subscription.updated", sub, object{"status": "active"})
		}
	}
	if exhausted && sub != nil {
		s.exhausted(sub)
	}
}

// renew moves a subscription into its next period and bills it.
func (s *stripe) renew(sub object) *Reply {
	return s.renewPeriod(sub, false)
}

func (s *stripe) renewPeriod(sub object, scheduled bool) *Reply {
	if sub["cancel_at_period_end"] == true {
		s.endSub(sub)
		return nil
	}
	prev := object{"latest_invoice": sub["latest_invoice"]}
	if sub["status"] == "trialing" {
		prev["status"] = "trialing"
		sub["status"] = "active"
		s.newPeriod(sub, periodEnd(sub))
	} else {
		n := toInt(sub["_periods"]) + 1
		sub["_periods"] = n
		var old []any
		for _, it := range asList(dig(sub, "items", "data")) {
			m := asMap(it)
			old = append(old, object{"current_period_start": m["current_period_start"], "current_period_end": m["current_period_end"]})
			m["current_period_start"] = m["current_period_end"]
			m["current_period_end"] = periodAt(toInt(sub["billing_cycle_anchor"]), asMap(dig(m, "price", "recurring")), n+1)
		}
		prev["items"] = object{"data": old}
	}
	if d := asList(sub["discounts"]); d == nil {
		sub["discounts"] = []any{}
	}
	inv := s.draftSubInvoice(sub, "subscription_cycle", true)
	if sub["status"] == "unpaid" {
		inv["auto_advance"] = false
	} else if scheduled {
		inv["automatically_finalizes_at"] = s.now() + 3600
		s.planFinalization(inv)
	}
	s.emit("customer.subscription.updated", sub, prev)
	s.emit("invoice.created", inv, nil)
	s.planSub(sub)
	if scheduled || sub["status"] == "unpaid" {
		return nil
	}
	s.finalize(inv)
	return s.autoPay(inv)
}

// giveUp is the end of dunning, when every retry of a past_due subscription's
// invoice has failed. The account's settings say what happens then
// (billing/revenue-recovery/smart-retries): cancel the subscription, mark it
// unpaid, or leave it past_due. The invoice stays open.
func (s *stripe) giveUp(sub object, outcome string) {
	switch outcome {
	case "cancel":
		sub["status"], sub["canceled_at"], sub["ended_at"] = "canceled", s.now(), s.now()
		sub["cancellation_details"].(object)["reason"] = "payment_failed"
		s.emit("customer.subscription.deleted", sub, nil)
	case "unpaid":
		sub["status"] = "unpaid"
		s.emit("customer.subscription.updated", sub, object{"status": "past_due"})
	}
}

func (s *stripe) endSub(sub object) {
	sub["status"], sub["canceled_at"], sub["ended_at"] = "canceled", s.now(), s.now()
	sub["cancellation_details"].(object)["reason"] = "cancellation_requested"
	s.emit("customer.subscription.deleted", sub, nil)
}

func (s *stripe) updateSub(q *Req) Reply {
	id := q.Path["subscription_exposed_id"]
	sub := s.get(id, "subscription")
	if sub == nil {
		return s.noSuch("subscription", id, "")
	}
	defer s.on(str(sub["test_clock"]))()
	if sub["status"] == "canceled" {
		return s.err(400, "invalid_request_error", "", "", "A canceled subscription can only update its cancellation_details and metadata.")
	}
	for _, k := range []string{"pause_collection", "cancel_at", "add_invoice_items", "transfer_data"} {
		if v := s.arg(q, k); v != nil && str(v) != "" || asMap(v) != nil {
			return s.Fail(q, FailUnsupported, 501, "agnt mock: changing "+k+" on a subscription is not supported")
		}
	}
	anchor, bad := s.oneOf(q, "billing_cycle_anchor", "unchanged", []string{"unchanged"}, "now")
	if bad != nil {
		return *bad
	}
	_ = anchor
	trialEnd, bad := s.oneOf(q, "trial_end", "", []string{"now"})
	if bad != nil {
		return s.Fail(q, FailUnsupported, 501, "agnt mock: trial_end can only be \"now\"")
	}
	save, bad := s.saveDefault(q)
	if bad != nil {
		return *bad
	}
	prev := object{}
	if save != "" {
		sub["payment_settings"].(object)["save_default_payment_method"] = save
	}
	if v := s.arg(q, "discounts"); v != nil {
		deals, bad := s.deals(q, purchaseOf{str(sub["customer"]), str(sub["currency"]), maxAmount})
		if bad != nil {
			return *bad
		}
		prev["discounts"] = sub["discounts"]
		s.give(sub, deals, str(sub["customer"]), "subscription")
	}
	if v := s.text(q, "cancel_at_period_end"); v != "" {
		prev["cancel_at_period_end"] = sub["cancel_at_period_end"]
		s.endAtPeriod(sub, v == "true")
	}
	if v := s.text(q, "default_payment_method"); v != "" {
		pm, bad := s.resolvePM(q, v, "default_payment_method")
		if bad != nil {
			return *bad
		}
		if pm["customer"] != sub["customer"] {
			return s.err(400, "invalid_request_error", "resource_missing", "default_payment_method", "The customer does not have a payment method with the ID "+clip(v, 80)+". The payment method must be attached to the customer.")
		}
		prev["default_payment_method"] = sub["default_payment_method"]
		sub["default_payment_method"] = pm["id"]
	}
	if in := asList(s.arg(q, "items")); in != nil {
		prev["items"] = clone(sub["items"])
		if bad := s.changeItems(q, sub, in); bad != nil {
			return *bad
		}
	}
	s.meta(q, sub)
	if trialEnd == "now" && sub["status"] == "trialing" {
		prev["latest_invoice"] = sub["latest_invoice"]
		prev["status"], prev["trial_end"] = "trialing", sub["trial_end"]
		sub["status"], sub["trial_end"] = "active", s.now()
		s.newPeriod(sub, s.now())
		// A synchronous failure ends the trial directly in past_due.
		// A delayed debit reports its own outcome later.
		var events []object
		func() {
			// Never leave events buffered, even if the payment panics.
			s.trialEvents = []object{}
			defer func() { events, s.trialEvents = s.trialEvents, nil }()
			s.autoPay(s.subInvoice(sub, "subscription_update", true))
		}()
		s.emit("customer.subscription.updated", sub, prev)
		for _, ev := range events {
			s.publishEvent(ev)
		}
	} else {
		s.emit("customer.subscription.updated", sub, prev)
	}
	s.planSub(sub)
	return s.done(q, sub)
}

// saveDefault reads payment_settings[save_default_payment_method].
func (s *stripe) saveDefault(q *Req) (string, *Reply) {
	v := str(dig(asMap(s.arg(q, "payment_settings")), "save_default_payment_method"))
	if v != "" && v != "off" && v != "on_subscription" {
		r := s.err(400, "invalid_request_error", "", "payment_settings[save_default_payment_method]", "Invalid save_default_payment_method: must be one of off or on_subscription")
		return "", &r
	}
	return v, nil
}

func (s *stripe) cancelSub(q *Req) Reply {
	id := q.Path["subscription_exposed_id"]
	sub := s.get(id, "subscription")
	if sub == nil || sub["status"] == "canceled" {
		return s.noSuch("subscription", id, "")
	}
	defer s.on(str(sub["test_clock"]))()
	for _, k := range []string{"prorate", "invoice_now"} {
		if s.text(q, k) == "true" {
			return s.Fail(q, FailUnsupported, 501, "agnt mock: "+k+" when cancelling a subscription is not supported")
		}
	}
	s.endSub(sub)
	return s.done(q, sub)
}

// invoicePM is the payment method an invoice is charged to.
func (s *stripe) invoicePM(inv object) string {
	if pm := str(inv["default_payment_method"]); pm != "" {
		return pm
	}
	if sub := s.objs[str(inv["_sub"])]; sub != nil {
		return s.subPM(sub)
	}
	return str(dig(s.objs[str(inv["customer"])], "invoice_settings", "default_payment_method"))
}

func (s *stripe) payInvoiceOp(q *Req) Reply {
	inv := s.get(q.Path["invoice"], "invoice")
	if inv == nil {
		return s.noSuch("invoice", q.Path["invoice"], "")
	}
	defer s.on(s.lineOf(str(inv["customer"])))()
	if inv["status"] == "draft" {
		s.finalize(inv)
	}
	if inv["status"] != "open" && inv["status"] != "uncollectible" {
		return s.err(400, "invalid_request_error", "", "", "Invoice is already "+str(inv["status"]))
	}
	if s.text(q, "paid_out_of_band") == "true" {
		inv["amount_paid_off_stripe"] = inv["amount_due"]
		s.settle(inv)
		return s.done(q, inv)
	}
	pm := s.text(q, "payment_method")
	if pm != "" {
		o, bad := s.resolvePM(q, pm, "payment_method")
		if bad != nil {
			return *bad
		}
		pm = str(o["id"])
	} else {
		pm = s.invoicePM(inv)
	}
	if bad := s.payInvoice(inv, pm, s.text(q, "off_session") != "false", false); bad != nil {
		return *bad
	}
	return s.done(q, inv)
}
