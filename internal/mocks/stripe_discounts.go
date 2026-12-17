package mocks

import (
	"math"
	"slices"
	"strconv"
	"strings"
	"time"
)

// --- coupons and promotion codes --------------------------------------

func (s *stripe) createCoupon(q *Req) Reply {
	dur, bad := s.oneOf(q, "duration", "once", []string{"once", "forever", "repeating"})
	if bad != nil {
		return *bad
	}
	c := object{"object": "coupon", "amount_off": nil, "created": s.now(), "currency": nil, "duration": dur, "duration_in_months": nil, "livemode": false,
		"max_redemptions": nil, "metadata": object{}, "name": orNil(s.text(q, "name")), "percent_off": nil, "redeem_by": nil, "times_redeemed": 0, "valid": true}
	for _, k := range []string{"applies_to", "currency_options"} {
		if s.arg(q, k) != nil {
			return s.Fail(q, FailUnsupported, 501, "agnt mock: coupons with "+k+" are not supported")
		}
	}
	pct, off := s.text(q, "percent_off"), s.text(q, "amount_off")
	switch {
	case pct != "" && off != "":
		return s.err(400, "invalid_request_error", "", "", "You may only specify one of these parameters: amount_off, percent_off.")
	case pct != "":
		f, err := strconv.ParseFloat(pct, 64)
		if err != nil || !(f > 0 && f <= 100) {
			return s.err(400, "invalid_request_error", "", "percent_off", "Invalid percent_off: must be greater than 0 and no more than 100.")
		}
		c["percent_off"] = f
	case off != "":
		n, bad := s.amount(q, "amount_off")
		if bad != nil {
			return *bad
		}
		cur, bad := s.currency(q)
		if bad != nil {
			return *bad
		}
		c["amount_off"], c["currency"] = n, cur
	default:
		return s.err(400, "invalid_request_error", "parameter_missing", "", "Must provide percent_off or amount_off.")
	}
	for _, k := range []string{"duration_in_months", "max_redemptions", "redeem_by"} {
		n, ok, bad := s.whole(q, k)
		if bad != nil {
			return *bad
		}
		if ok {
			c[k] = n
		}
	}
	if (dur == "repeating") != (c["duration_in_months"] != nil) {
		return s.err(400, "invalid_request_error", "", "duration_in_months", "duration_in_months is required when duration is `repeating`, and not allowed otherwise.")
	}
	id := s.text(q, "id")
	if id == "" {
		id = s.srv.set.ids.str(alnum, 8)
	} else if s.objs[id] != nil {
		return s.err(400, "invalid_request_error", "resource_already_exists", "id", "Coupon already exists.")
	}
	c["id"] = id
	s.meta(q, c)
	s.keep(c)
	s.emit("coupon.created", c, nil)
	return s.done(q, c)
}

func (s *stripe) updateCoupon(q *Req) Reply {
	c := s.get(q.Path["coupon"], "coupon")
	if c == nil {
		return s.noSuch("coupon", q.Path["coupon"], "")
	}
	if v := s.arg(q, "name"); v != nil {
		c["name"] = orNil(str(v))
	}
	s.meta(q, c)
	s.emit("coupon.updated", c, object{})
	return s.done(q, c)
}

func (s *stripe) deleteCoupon(q *Req) Reply {
	id := q.Path["coupon"]
	c := s.get(id, "coupon")
	if c == nil {
		return s.noSuch("coupon", id, "")
	}
	// Discounts already given keep working, as at Stripe.
	c["valid"] = false
	s.gone[id] = c
	delete(s.objs, id)
	s.emit("coupon.deleted", c, nil)
	return s.done(q, object{"id": id, "object": "coupon", "deleted": true})
}

// couponOf finds a coupon that a discount names, deleted or not.
func (s *stripe) couponOf(id string) object {
	if c := s.get(id, "coupon"); c != nil {
		return c
	}
	return s.gone[id]
}

func (s *stripe) createPromo(q *Req) Reply {
	pr := asMap(s.arg(q, "promotion"))
	if pr == nil {
		return s.missing("promotion")
	}
	if t := str(pr["type"]); t != "coupon" {
		return s.err(400, "invalid_request_error", "", "promotion[type]", "Invalid promotion[type]: must be coupon")
	}
	co := s.get(str(pr["coupon"]), "coupon")
	if co == nil {
		return s.noSuch("coupon", str(pr["coupon"]), "promotion[coupon]")
	}
	cus, bad := s.customer(q)
	if bad != nil {
		return *bad
	}
	code := s.text(q, "code")
	if code == "" {
		code = s.srv.set.ids.str(upper, 8)
	}
	for _, id := range s.order {
		if p := s.get(id, "promotion_code"); p != nil && p["active"] == true && strings.EqualFold(str(p["code"]), code) && (p["customer"] == nil || p["customer"] == orNil(cus)) {
			return s.err(400, "invalid_request_error", "", "code", "An active promotion code with `code: "+clip(code, 80)+"` already exists.")
		}
	}
	p := object{"id": s.id("promo_"), "object": "promotion_code", "active": s.text(q, "active") != "false", "code": code, "created": s.now(), "customer": orNil(cus), "customer_account": nil,
		"expires_at": nil, "livemode": false, "max_redemptions": nil, "metadata": object{}, "promotion": object{"type": "coupon", "coupon": co["id"]}, "times_redeemed": 0,
		"restrictions": object{"first_time_transaction": false, "minimum_amount": nil, "minimum_amount_currency": nil}}
	for _, k := range []string{"expires_at", "max_redemptions"} {
		n, ok, bad := s.whole(q, k)
		if bad != nil {
			return *bad
		}
		if ok {
			p[k] = n
		}
	}
	if r := asMap(s.arg(q, "restrictions")); r != nil {
		if r["currency_options"] != nil {
			return s.Fail(q, FailUnsupported, 501, "agnt mock: restrictions.currency_options is not supported")
		}
		to := p["restrictions"].(object)
		to["first_time_transaction"] = str(r["first_time_transaction"]) == "true"
		if n := atoi(str(r["minimum_amount"])); n > 0 {
			if str(r["minimum_amount_currency"]) == "" {
				return s.missing("restrictions[minimum_amount_currency]")
			}
			to["minimum_amount"], to["minimum_amount_currency"] = int64(n), strings.ToLower(str(r["minimum_amount_currency"]))
		}
	}
	s.meta(q, p)
	s.keep(p)
	s.emit("promotion_code.created", p, nil)
	return s.done(q, p)
}

func (s *stripe) updatePromo(q *Req) Reply {
	p := s.get(q.Path["promotion_code"], "promotion_code")
	if p == nil {
		return s.noSuch("promotion code", q.Path["promotion_code"], "")
	}
	if v := s.text(q, "active"); v != "" {
		p["active"] = v == "true"
	}
	if s.arg(q, "restrictions") != nil {
		return s.Fail(q, FailUnsupported, 501, "agnt mock: changing a promotion code's restrictions is not supported")
	}
	s.meta(q, p)
	s.emit("promotion_code.updated", p, object{})
	return s.done(q, p)
}

func (s *stripe) listPromos(q *Req) Reply {
	coupon, code := s.text(q, "coupon"), s.text(q, "code")
	active, cus := s.text(q, "active"), s.text(q, "customer")
	return s.list(q, "promotion_code", "/v1/promotion_codes", func(o object) bool {
		return (coupon == "" || dig(o, "promotion", "coupon") == coupon) && (code == "" || strings.EqualFold(str(o["code"]), code)) &&
			(active == "" || str(o["active"]) == active) && (cus == "" || o["customer"] == cus)
	})
}

// deal is a coupon about to be applied, and the code it came by.
type deal struct{ coupon, promo object }

// purchaseOf is what a deal is checked against.
type purchaseOf struct {
	customer, currency string
	amount             int64
}

// redeemable says why a deal cannot be used, or "".
func (s *stripe) redeemable(d deal, p purchaseOf) (code, why string) {
	now := s.now()
	c := d.coupon
	if at := toInt(c["redeem_by"]); at > 0 && now > at {
		return "coupon_expired", "Coupon expired: " + str(c["id"])
	}
	if n := toInt(c["max_redemptions"]); c["valid"] != true || n > 0 && toInt(c["times_redeemed"]) >= n {
		return "coupon_expired", "This coupon has been used the most times it can be."
	}
	if cur := str(c["currency"]); cur != "" && cur != p.currency {
		return "", "The coupon's currency (" + cur + ") is not the currency of this purchase (" + p.currency + ")."
	}
	if d.promo == nil {
		return "", ""
	}
	r := d.promo["restrictions"].(object)
	switch at, n := toInt(d.promo["expires_at"]), toInt(d.promo["max_redemptions"]); {
	case d.promo["active"] != true:
		return "", "This promotion code is not active."
	case at > 0 && now > at:
		return "", "This promotion code has expired."
	case n > 0 && toInt(d.promo["times_redeemed"]) >= n:
		return "", "This promotion code has been used the most times it can be."
	case d.promo["customer"] != nil && d.promo["customer"] != p.customer:
		return "", "This promotion code is for another customer."
	case toInt(r["minimum_amount"]) > p.amount:
		return "", "This promotion code needs a purchase of at least " + money(toInt(r["minimum_amount"]), str(r["minimum_amount_currency"])) + "."
	case r["first_time_transaction"] == true && p.customer != "" && slices.ContainsFunc(s.order, func(id string) bool {
		o := s.get(id, "charge")
		return o != nil && o["customer"] == p.customer && o["status"] == "succeeded"
	}):
		return "", "This promotion code is for a customer's first purchase."
	}
	return "", ""
}

// deals reads a discounts parameter.
func (s *stripe) deals(q *Req, p purchaseOf) ([]deal, *Reply) {
	var out []deal
	v := s.arg(q, "discounts")
	if str(v) == "" && asList(v) != nil && len(asList(v)) == 1 {
		if _, isText := v.(string); isText {
			return []deal{}, nil // discounts="" clears them
		}
	}
	for i, e := range asList(v) {
		at := "discounts[" + strconv.Itoa(i) + "]"
		m := asMap(e)
		var d deal
		if id := str(m["promotion_code"]); id != "" {
			if d.promo = s.get(id, "promotion_code"); d.promo == nil {
				r := s.noSuch("promotion code", id, at+"[promotion_code]")
				return nil, &r
			}
			d.coupon = s.couponOf(str(dig(d.promo, "promotion", "coupon")))
		} else if id := str(m["coupon"]); id != "" {
			if d.coupon = s.get(id, "coupon"); d.coupon == nil {
				r := s.noSuch("coupon", id, at+"[coupon]")
				return nil, &r
			}
		} else {
			r := s.Fail(q, FailUnsupported, 501, "agnt mock: "+at+" needs a coupon or a promotion_code; reusing a discount is not supported")
			return nil, &r
		}
		if code, why := s.redeemable(d, p); why != "" {
			r := s.err(400, "invalid_request_error", code, at, why)
			return nil, &r
		}
		out = append(out, d)
	}
	return out, nil
}

// discount redeems a deal. where names what it belongs to.
func (s *stripe) discount(d deal, cus, where, id string) object {
	o := object{"id": s.id("di_"), "object": "discount", "checkout_session": nil, "customer": orNil(cus), "customer_account": nil, "end": nil, "invoice": nil, "invoice_item": nil,
		"promotion_code": nil, "source": object{"type": "coupon", "coupon": d.coupon["id"]}, "start": s.now(), "subscription": nil, "subscription_item": nil}
	o[where] = id
	if n := toInt(d.coupon["duration_in_months"]); n > 0 {
		o["end"] = addPeriod(s.now(), newRecurring("month", n))
	}
	d.coupon["times_redeemed"] = toInt(d.coupon["times_redeemed"]) + 1
	if n := toInt(d.coupon["max_redemptions"]); n > 0 && toInt(d.coupon["times_redeemed"]) >= n {
		d.coupon["valid"] = false
	}
	if d.promo != nil {
		o["promotion_code"] = d.promo["id"]
		d.promo["times_redeemed"] = toInt(d.promo["times_redeemed"]) + 1
	}
	return s.keep(o)
}

func (s *stripe) give(to object, deals []deal, cus, where string) {
	var ids []any
	for _, d := range deals {
		ids = append(ids, s.discount(d, cus, where, str(to["id"]))["id"])
	}
	to["discounts"] = append([]any{}, ids...)
}

// off is what a coupon takes from an amount.
func off(c object, amount int64) int64 {
	if amount <= 0 {
		return 0
	}
	if p, ok := c["percent_off"].(float64); ok {
		return int64(math.Round(float64(amount) * p / 100))
	}
	return min(toInt(c["amount_off"]), amount)
}

// spread shares n over amounts in proportion; the last takes the rounding.
func spread(n int64, amounts []int64) []int64 {
	out := make([]int64, len(amounts))
	var sum, used int64
	last := -1
	for i, a := range amounts {
		if a > 0 {
			sum, last = sum+a, i
		}
	}
	for i, a := range amounts {
		if a <= 0 {
			continue
		}
		if i == last {
			out[i] = n - used
		} else {
			out[i] = n * a / sum
			used += out[i]
		}
	}
	return out
}

// --- invoices ---------------------------------------------------------

// draftInvoice starts an invoice with no lines.
func (s *stripe) draftInvoice(cus object, cur, why string, sub object) object {
	id, now := s.id("in_"), s.now()
	inv := object{"id": id, "object": "invoice", "account_country": "US", "account_name": "agnt mock", "account_tax_ids": nil, "amount_due": 0, "amount_overpaid": 0, "amount_paid": 0,
		"amount_paid_off_stripe": 0, "amount_remaining": 0, "amount_shipping": 0, "application": nil, "attempt_count": 0, "attempted": false, "auto_advance": true,
		"automatic_tax": object{"disabled_reason": nil, "enabled": false, "liability": nil, "provider": nil, "status": nil}, "automatically_finalizes_at": nil, "billing_reason": why,
		"collection_method": "charge_automatically", "created": now, "currency": cur, "custom_fields": nil, "customer": cus["id"], "customer_address": cus["address"],
		"customer_email": cus["email"], "customer_name": cus["name"], "customer_phone": cus["phone"], "customer_shipping": nil, "customer_tax_exempt": "none", "customer_tax_ids": []any{},
		"default_payment_method": nil, "default_source": nil, "default_tax_rates": []any{}, "description": nil, "discounts": []any{}, "due_date": nil, "effective_at": nil, "ending_balance": nil,
		"footer": nil, "from_invoice": nil, "hosted_invoice_url": nil, "invoice_pdf": nil, "issuer": object{"type": "self"}, "last_finalization_error": nil, "latest_revision": nil,
		"lines": object{"object": "list", "data": []any{}, "has_more": false, "url": "/v1/invoices/" + id + "/lines"}, "livemode": false, "metadata": object{}, "next_payment_attempt": nil,
		"number": nil, "on_behalf_of": nil, "parent": nil,
		"payment_settings": object{"default_mandate": nil, "payment_method_options": nil, "payment_method_types": nil}, "period_end": now, "period_start": now,
		"post_payment_credit_notes_amount": 0, "pre_payment_credit_notes_amount": 0, "receipt_number": nil, "rendering": nil, "shipping_cost": nil, "shipping_details": nil,
		"starting_balance": toInt(cus["balance"]), "statement_descriptor": nil, "status": "draft",
		"status_transitions": object{"finalized_at": nil, "marked_uncollectible_at": nil, "paid_at": nil, "voided_at": nil},
		"subtotal":           0, "subtotal_excluding_tax": 0, "test_clock": orNil(str(cus["test_clock"])), "total": 0, "total_discount_amounts": []any{}, "total_excluding_tax": 0,
		"total_pretax_credit_amounts": []any{}, "total_taxes": []any{}, "webhooks_delivered_at": nil, "_pi": nil, "_sub": nil,
		"_payments": object{"object": "list", "has_more": false, "url": "/v1/invoice_payments", "data": []any{}}}
	if sub != nil {
		inv["_sub"] = sub["id"]
		inv["parent"] = object{"type": "subscription_details", "quote_details": nil, "subscription_details": object{"metadata": clone(sub["metadata"]), "subscription": sub["id"]}}
	}
	return s.keep(inv)
}

func (s *stripe) addLine(inv object, desc string, amount int64, qty any, price object, start, end int64, parent object, discountable bool) {
	id := s.id("il_")
	l := object{"id": id, "object": "line_item", "amount": amount, "currency": inv["currency"], "description": orNil(desc),
		"discount_amounts": []any{}, "discountable": discountable, "discounts": []any{}, "invoice": inv["id"], "livemode": false, "metadata": object{}, "parent": parent,
		"period": object{"start": start, "end": end}, "pretax_credit_amounts": []any{}, "pricing": nil, "quantity": qty, "subtotal": amount, "taxes": []any{}}
	if price != nil {
		l["pricing"] = object{"type": "price_details", "price_details": object{"price": price["id"], "product": price["product"]}, "unit_amount_decimal": price["unit_amount_decimal"]}
	}
	lines := inv["lines"].(object)
	lines["data"] = append(lines["data"].([]any), l)
}

// takePending moves the customer's waiting invoice items onto an invoice.
func (s *stripe) takePending(inv object) {
	for _, id := range s.order {
		it := s.get(id, "invoiceitem")
		if it == nil || it["invoice"] != nil || it["customer"] != inv["customer"] || it["currency"] != inv["currency"] {
			continue
		}
		if on := str(it["_sub"]); on != "" && on != str(inv["_sub"]) {
			continue
		}
		s.putItem(inv, it)
	}
}

func (s *stripe) putItem(inv, it object) {
	it["invoice"] = inv["id"]
	parent := object{"type": "invoice_item_details", "subscription_item_details": nil, "invoice_item_details": object{"invoice_item": it["id"], "proration": it["proration"], "proration_details": object{"credited_items": nil}, "subscription": orNil(str(it["_sub"]))}}
	s.addLine(inv, str(it["description"]), toInt(it["amount"]), it["quantity"], s.objs[str(dig(it, "pricing", "price_details", "price"))],
		toInt(dig(it, "period", "start")), toInt(dig(it, "period", "end")), parent, it["discountable"] == true)
}

// retotal works out an invoice from its lines and discounts.
func (s *stripe) retotal(inv object) {
	lines := asList(dig(inv, "lines", "data"))
	var subtotal, taken int64
	left := make([]int64, len(lines)) // what is still discountable on each line
	for i, l := range lines {
		m := asMap(l)
		n := toInt(m["amount"])
		subtotal += n
		if m["discountable"] == true {
			left[i] = n
		}
		m["discount_amounts"] = []any{}
	}
	totals := []any{}
	for _, d := range asList(inv["discounts"]) {
		c := s.couponOf(str(dig(s.objs[str(d)], "source", "coupon")))
		var base int64
		for _, n := range left {
			base += max(n, 0)
		}
		n := off(c, base)
		taken += n
		for i, part := range spread(n, left) {
			if part > 0 {
				m := asMap(lines[i])
				m["discount_amounts"] = append(m["discount_amounts"].([]any), object{"amount": part, "discount": d})
				left[i] -= part
			}
		}
		totals = append(totals, object{"amount": n, "discount": d})
	}
	total := subtotal - taken
	due := max(0, total+toInt(inv["starting_balance"]))
	for k, v := range map[string]any{"subtotal": subtotal, "subtotal_excluding_tax": subtotal, "total": total, "total_excluding_tax": total, "amount_due": due, "amount_remaining": due, "total_discount_amounts": totals} {
		inv[k] = v
	}
}

// finalize opens an invoice, with a payment intent when money is due. One
// with nothing to pay is paid at once.
func (s *stripe) finalize(inv object) {
	inv["automatically_finalizes_at"] = nil
	cus := s.objs[str(inv["customer"])]
	seq := toInt(cus["next_invoice_sequence"])
	cus["next_invoice_sequence"] = seq + 1
	start := toInt(cus["balance"])
	inv["starting_balance"] = start
	s.retotal(inv)
	end := min(0, start+toInt(inv["total"]))
	inv["ending_balance"], cus["balance"] = end, end
	inv["number"], inv["status"], inv["effective_at"], inv["webhooks_delivered_at"] = str(cus["invoice_prefix"])+"-"+pad4(seq), "open", s.now(), s.now()
	inv["hosted_invoice_url"] = s.srv.URL() + "/invoice/" + str(inv["id"])
	inv["status_transitions"].(object)["finalized_at"] = s.now()
	due := toInt(inv["amount_due"])
	if due == 0 {
		s.emit("invoice.finalized", inv, nil)
		s.settle(inv)
		return
	}
	pi := s.newPI(due, str(inv["currency"]))
	pi["customer"], pi["_invoice"] = inv["customer"], inv["id"]
	if inv["_sub"] != nil {
		pi["setup_future_usage"] = "off_session"
	}
	inv["_pi"], inv["_confirmation_secret"] = pi["id"], object{"client_secret": pi["client_secret"], "type": "payment_intent"}
	inv["_payments"].(object)["data"] = []any{object{"id": s.id("inpay_"), "object": "invoice_payment", "amount_paid": nil, "amount_requested": due, "created": s.now(), "currency": inv["currency"],
		"invoice": inv["id"], "is_default": true, "livemode": false, "payment": object{"type": "payment_intent", "payment_intent": pi["id"]}, "status": "open", "status_transitions": object{"canceled_at": nil, "paid_at": nil}}}
	s.emit("invoice.finalized", inv, nil)
	s.emit("payment_intent.created", pi, nil)
}

// subInvoice bills a subscription: its current period when whole is set, and
// whatever is waiting.
func (s *stripe) subInvoice(sub object, why string, whole bool) object {
	inv := s.draftSubInvoice(sub, why, whole)
	s.emit("invoice.created", inv, nil)
	s.finalize(inv)
	return inv
}

func (s *stripe) draftSubInvoice(sub object, why string, whole bool) object {
	inv := s.draftInvoice(s.objs[str(sub["customer"])], str(sub["currency"]), why, sub)
	inv["collection_method"] = sub["collection_method"]
	trial := sub["status"] == "trialing"
	if whole {
		for _, it := range asList(dig(sub, "items", "data")) {
			m := asMap(it)
			n := toInt(dig(m, "price", "unit_amount")) * toInt(m["quantity"])
			desc := str(dig(s.objs[str(dig(m, "price", "product"))], "name"))
			if trial {
				n, desc = 0, "Trial period for "+desc
			}
			s.addLine(inv, desc, n, m["quantity"], asMap(m["price"]), toInt(m["current_period_start"]), toInt(m["current_period_end"]),
				object{"type": "subscription_item_details", "invoice_item_details": nil, "subscription_item_details": object{"invoice_item": nil, "proration": false,
					"proration_details": object{"credited_items": nil}, "subscription": sub["id"], "subscription_item": m["id"]}}, true)
		}
	}
	s.takePending(inv)
	if !trial {
		inv["discounts"] = s.liveDiscounts(sub)
	}
	s.retotal(inv)
	sub["latest_invoice"] = inv["id"]
	return inv
}

// liveDiscounts are a subscription's discounts for the invoice being made. A
// "once" coupon is used up by it, and one past its end is dropped.
func (s *stripe) liveDiscounts(sub object) []any {
	use, keep := []any{}, []any{}
	for _, id := range asList(sub["discounts"]) {
		d := s.objs[str(id)]
		if end := toInt(d["end"]); end > 0 && s.periodStart(sub) >= end {
			s.emit("customer.discount.deleted", d, nil)
			continue
		}
		use = append(use, id)
		if c := s.couponOf(str(dig(d, "source", "coupon"))); c["duration"] != "once" {
			keep = append(keep, id)
		}
	}
	sub["discounts"] = keep
	return use
}

func (s *stripe) periodStart(sub object) int64 {
	return toInt(dig(asList(dig(sub, "items", "data"))[0], "current_period_start"))
}

// settle marks an invoice paid, and its subscription active.
func (s *stripe) settle(inv object) {
	inv["status"], inv["amount_paid"], inv["amount_remaining"], inv["attempted"], inv["next_payment_attempt"] = "paid", inv["amount_due"], 0, true, nil
	inv["status_transitions"].(object)["paid_at"] = s.now()
	for _, x := range asList(dig(inv, "_payments", "data")) {
		p := asMap(x)
		p["status"], p["amount_paid"] = "paid", inv["amount_due"]
		p["status_transitions"].(object)["paid_at"] = s.now()
		countAttempt(inv)
	}
	s.emit("invoice.paid", inv, nil)
	s.emit("invoice.payment_succeeded", inv, nil)
	if sub := s.objs[str(inv["_sub"])]; sub != nil && (sub["status"] == "incomplete" || sub["status"] == "past_due" || sub["status"] == "unpaid") {
		prev := sub["status"]
		sub["status"] = "active"
		s.planSub(sub)
		s.emit("customer.subscription.updated", sub, object{"status": prev})
	}
}

// invoicePaid settles the invoice an intent belongs to.
func (s *stripe) invoicePaid(pi object) {
	inv := s.objs[str(pi["_invoice"])]
	if inv == nil || inv["status"] != "open" && inv["status"] != "uncollectible" {
		return
	}
	if sub := s.objs[str(inv["_sub"])]; sub != nil && dig(sub, "payment_settings", "save_default_payment_method") == "on_subscription" {
		sub["default_payment_method"] = pi["payment_method"]
	}
	s.settle(inv)
}

func (s *stripe) createInvoice(q *Req) Reply {
	cus, bad := s.customer(q)
	if bad != nil {
		return *bad
	}
	if cus == "" {
		return s.missing("customer")
	}
	if s.text(q, "subscription") != "" || s.arg(q, "from_invoice") != nil {
		return s.Fail(q, FailUnsupported, 501, "agnt mock: an invoice made from a subscription or another invoice is not supported")
	}
	pending, bad := s.oneOf(q, "pending_invoice_items_behavior", "exclude", []string{"include", "exclude"})
	if bad != nil {
		return *bad
	}
	cur := strings.ToLower(s.text(q, "currency"))
	for _, id := range s.order {
		if it := s.get(id, "invoiceitem"); cur == "" && it != nil && it["customer"] == cus && it["invoice"] == nil {
			cur = str(it["currency"])
		}
	}
	deals, bad := s.deals(q, purchaseOf{customer: cus, currency: orDefault(cur, "usd"), amount: maxAmount})
	if bad != nil {
		return *bad
	}
	before := len(s.order)
	inv := s.draftInvoice(s.objs[cus], orDefault(cur, "usd"), "manual", nil)
	if bad := s.setInvoice(q, inv); bad != nil {
		s.forget(before)
		return *bad
	}
	if pending == "include" {
		s.takePending(inv)
	}
	s.give(inv, deals, cus, "invoice")
	s.retotal(inv)
	s.emit("invoice.created", inv, nil)
	return s.done(q, inv)
}

func (s *stripe) setInvoice(q *Req, inv object) *Reply {
	how, bad := s.oneOf(q, "collection_method", str(inv["collection_method"]), []string{"charge_automatically", "send_invoice"})
	if bad != nil {
		return bad
	}
	inv["collection_method"] = how
	if n, ok, bad := s.whole(q, "days_until_due"); bad != nil {
		return bad
	} else if ok {
		if how != "send_invoice" {
			r := s.err(400, "invalid_request_error", "", "days_until_due", "You can only specify `days_until_due` if collection method is `send_invoice`")
			return &r
		}
		inv["due_date"] = s.now() + n*86400
	}
	if n, ok, bad := s.whole(q, "due_date"); bad != nil {
		return bad
	} else if ok {
		inv["due_date"] = n
	}
	if how == "send_invoice" && inv["due_date"] == nil {
		r := s.err(400, "invalid_request_error", "", "days_until_due", "If invoice collection method is `send_invoice`, you must specify `due_date` or `days_until_due`.")
		return &r
	}
	for _, k := range []string{"description", "footer"} {
		if v := s.arg(q, k); v != nil {
			inv[k] = orNil(str(v))
		}
	}
	if v := s.text(q, "auto_advance"); v != "" {
		inv["auto_advance"] = v == "true"
	}
	if id := s.text(q, "default_payment_method"); id != "" {
		pm, bad := s.ownPM(q, id, str(inv["customer"]), "default_payment_method")
		if bad != nil {
			return bad
		}
		inv["default_payment_method"] = pm["id"]
	}
	s.meta(q, inv)
	return nil
}

// ownPM finds a payment method that has to belong to the customer.
func (s *stripe) ownPM(q *Req, id, cus, param string) (object, *Reply) {
	pm, bad := s.resolvePM(q, id, param)
	if bad == nil && pm["customer"] != cus {
		r := s.err(400, "invalid_request_error", "resource_missing", param, "The customer does not have a payment method with the ID "+clip(id, 80)+". The payment method must be attached to the customer.")
		bad = &r
	}
	return pm, bad
}

// inInvoice runs an operation on an invoice in one of the named states.
func (s *stripe) inInvoice(states string, do func(*Req, object) *Reply) func(*Req) Reply {
	return func(q *Req) Reply {
		inv := s.get(q.Path["invoice"], "invoice")
		if inv == nil {
			return s.noSuch("invoice", q.Path["invoice"], "")
		}
		if !slices.Contains(strings.Fields(states), str(inv["status"])) {
			return s.err(400, "invalid_request_error", "", "", "This invoice is "+str(inv["status"])+"; this call needs one that is "+strings.ReplaceAll(states, " ", " or ")+".")
		}
		if bad := do(q, inv); bad != nil {
			return *bad
		}
		return s.done(q, inv)
	}
}

func (s *stripe) updateInvoice(q *Req, inv object) *Reply {
	if inv["status"] != "draft" {
		for _, k := range keysOf(q.Form) {
			if k != "metadata" && k != "expand" && k != "auto_advance" {
				r := s.err(400, "invalid_request_error", "", k, "Finalized invoices can't be updated in this way.")
				return &r
			}
		}
		s.meta(q, inv)
		return nil
	}
	if bad := s.setInvoice(q, inv); bad != nil {
		return bad
	}
	if s.arg(q, "discounts") != nil {
		d, bad := s.deals(q, purchaseOf{str(inv["customer"]), str(inv["currency"]), maxAmount})
		if bad != nil {
			return bad
		}
		s.give(inv, d, str(inv["customer"]), "invoice")
	}
	s.retotal(inv)
	s.emit("invoice.updated", inv, object{})
	return nil
}

func (s *stripe) finalizeOp(q *Req, inv object) *Reply {
	if v := s.text(q, "auto_advance"); v != "" {
		inv["auto_advance"] = v == "true"
	}
	s.finalize(inv)
	if inv["status"] == "open" && inv["collection_method"] == "charge_automatically" && inv["auto_advance"] == true {
		if inv["_sub"] != nil || s.invoicePM(inv) != "" {
			s.autoPay(inv) // a decline leaves it open, as at Stripe
		}
	}
	return nil
}

func (s *stripe) sendInvoice(q *Req, inv object) *Reply {
	if inv["status"] == "draft" {
		s.finalize(inv)
	}
	q.Note("no email is sent; the invoice page is hosted_invoice_url")
	s.emit("invoice.sent", inv, nil)
	return nil
}

func (s *stripe) voidInvoice(_ *Req, inv object) *Reply {
	inv["status"] = "void"
	inv["status_transitions"].(object)["voided_at"] = s.now()
	if pi := s.objs[str(inv["_pi"])]; pi != nil && pi["status"] != "succeeded" {
		pi["status"], pi["canceled_at"] = "canceled", s.now()
		s.emit("payment_intent.canceled", pi, nil)
	}
	s.emit("invoice.voided", inv, nil)
	return nil
}

func (s *stripe) writeOff(_ *Req, inv object) *Reply {
	inv["status"] = "uncollectible"
	inv["status_transitions"].(object)["marked_uncollectible_at"] = s.now()
	s.emit("invoice.marked_uncollectible", inv, nil)
	return nil
}

func (s *stripe) deleteInvoice(q *Req) Reply {
	inv := s.get(q.Path["invoice"], "invoice")
	if inv == nil {
		return s.noSuch("invoice", q.Path["invoice"], "")
	}
	if inv["status"] != "draft" {
		return s.err(400, "invalid_request_error", "", "", "You can only delete draft invoices. Void this one instead.")
	}
	for _, id := range s.order {
		if it := s.get(id, "invoiceitem"); it != nil && it["invoice"] == inv["id"] {
			it["invoice"] = nil
		}
	}
	delete(s.objs, str(inv["id"]))
	s.emit("invoice.deleted", inv, nil)
	return s.done(q, object{"id": inv["id"], "object": "invoice", "deleted": true})
}

func (s *stripe) invoiceLines(q *Req) Reply {
	inv := s.get(q.Path["invoice"], "invoice")
	if inv == nil {
		return s.noSuch("invoice", q.Path["invoice"], "")
	}
	return s.done(q, asMap(inv["lines"]))
}

// newItem makes an invoice item that waits for the next invoice.
func (s *stripe) newItem(cus, cur, desc string, amount, qty int64, price, sub object, start, end int64, proration bool) object {
	it := object{"id": s.id("ii_"), "object": "invoiceitem", "amount": amount, "currency": cur, "customer": cus, "customer_account": nil, "date": s.now(), "description": orNil(desc),
		"discountable": !proration && amount > 0, "discounts": []any{}, "invoice": nil, "livemode": false, "metadata": object{}, "net_amount": amount, "parent": nil,
		"period": object{"start": start, "end": end}, "pricing": nil, "proration": proration, "quantity": qty, "quantity_decimal": str(float64(qty)), "tax_rates": []any{}, "test_clock": orNil(s.lineOf(cus))}
	if price != nil {
		it["pricing"] = object{"type": "price_details", "price_details": object{"price": price["id"], "product": price["product"]}, "unit_amount_decimal": price["unit_amount_decimal"]}
	}
	if sub != nil {
		it["_sub"] = sub["id"]
		it["parent"] = object{"type": "subscription_details", "subscription_details": object{"subscription": sub["id"]}}
	}
	return s.keep(it)
}

func (s *stripe) createItem(q *Req) Reply {
	cus, bad := s.customer(q)
	if bad != nil {
		return *bad
	}
	if cus == "" {
		return s.missing("customer")
	}
	var inv object
	if id := s.text(q, "invoice"); id != "" {
		if inv = s.get(id, "invoice"); inv == nil {
			return s.noSuch("invoice", id, "invoice")
		}
		if inv["status"] != "draft" {
			return s.err(400, "invalid_request_error", "invoice_not_editable", "invoice", "This invoice is no longer editable")
		}
	}
	var sub object
	if id := s.text(q, "subscription"); id != "" {
		if sub = s.get(id, "subscription"); sub == nil {
			return s.noSuch("subscription", id, "subscription")
		}
	}
	for _, k := range []string{"discounts", "tax_rates", "unit_amount_decimal", "quantity_decimal", "period"} {
		if s.arg(q, k) != nil {
			return s.Fail(q, FailUnsupported, 501, "agnt mock: "+k+" on an invoice item is not supported")
		}
	}
	before := len(s.order)
	qty, has, bad := s.whole(q, "quantity")
	if bad != nil {
		return *bad
	}
	if !has {
		qty = 1
	}
	var price object
	if id := str(dig(asMap(s.arg(q, "pricing")), "price")); id != "" {
		if price = s.get(id, "price"); price == nil {
			return s.noSuch("price", id, "pricing[price]")
		}
	} else if pd := asMap(s.arg(q, "price_data")); pd != nil {
		if price, bad = s.priceFrom(q, pd, "price_data"); bad != nil {
			s.forget(before)
			return *bad
		}
	}
	var amount int64
	var cur, desc string
	if price != nil {
		if price["recurring"] != nil {
			s.forget(before)
			return s.err(400, "invalid_request_error", "", "pricing[price]", "The price specified is set to `type=recurring` but this field only accepts prices with `type=one_time`.")
		}
		amount, cur, desc = toInt(price["unit_amount"])*qty, str(price["currency"]), str(dig(s.objs[str(price["product"])], "name"))
	} else {
		raw := s.text(q, "amount")
		n, err := strconv.ParseInt(raw, 10, 64)
		if raw == "" {
			return s.missing("amount")
		} else if err != nil || n > maxAmount || n < -maxAmount {
			return s.err(400, "invalid_request_error", "parameter_invalid_integer", "amount", "Invalid integer: "+clip(raw, 60))
		}
		if amount = n; inv != nil && s.text(q, "currency") == "" {
			cur = str(inv["currency"])
		} else if cur, bad = s.currency(q); bad != nil {
			return *bad
		}
	}
	if inv != nil && inv["currency"] != cur {
		s.forget(before)
		return s.err(400, "invalid_request_error", "", "currency", "The currency of the invoice item must be the invoice's currency ("+str(inv["currency"])+").")
	}
	it := s.newItem(cus, cur, orDefault(s.text(q, "description"), desc), amount, qty, price, sub, s.now(), s.now(), false)
	if v := s.text(q, "discountable"); v != "" {
		it["discountable"] = v == "true" && amount > 0
	}
	s.meta(q, it)
	s.emit("invoiceitem.created", it, nil)
	if inv != nil {
		s.putItem(inv, it)
		s.retotal(inv)
		s.emit("invoice.updated", inv, object{})
	}
	return s.done(q, it)
}

func (s *stripe) deleteItem(q *Req) Reply {
	id := q.Path["invoiceitem"]
	it := s.get(id, "invoiceitem")
	if it == nil {
		return s.noSuch("invoiceitem", id, "")
	}
	if it["invoice"] != nil {
		return s.err(400, "invalid_request_error", "", "", "agnt mock: an item that is already on an invoice cannot be deleted")
	}
	delete(s.objs, id)
	s.emit("invoiceitem.deleted", it, nil)
	return s.done(q, object{"id": id, "object": "invoiceitem", "deleted": true})
}

// --- changing what is subscribed to -----------------------------------

func day(t int64) string { return time.Unix(t, 0).UTC().Format("2 Jan 2006") }

// changeItems applies an items parameter, and bills the difference the way
// proration_behavior asks. It changes nothing when it returns a refusal.
func (s *stripe) changeItems(q *Req, sub object, in []any) *Reply {
	refuse := func(r Reply) *Reply { return &r }
	how, bad := s.oneOf(q, "proration_behavior", "create_prorations", []string{"create_prorations", "always_invoice", "none"})
	if bad != nil {
		return bad
	}
	if _, bad := s.oneOf(q, "payment_behavior", "allow_incomplete", []string{"allow_incomplete"}, "default_incomplete", "error_if_incomplete", "pending_if_incomplete"); bad != nil {
		return bad
	}
	now := s.now()
	if n, ok, bad := s.whole(q, "proration_date"); bad != nil {
		return bad
	} else if ok {
		now = n
	}
	data := asList(clone(dig(sub, "items", "data")))
	old := asList(clone(data))
	for i, e := range in {
		m := asMap(e)
		at := "items[" + strconv.Itoa(i) + "]"
		for _, k := range keysOf(m) {
			if !slices.Contains([]string{"id", "price", "quantity", "deleted", "metadata"}, k) {
				return refuse(s.Fail(q, FailUnsupported, 501, "agnt mock: "+at+"["+k+"] is not supported"))
			}
		}
		var it object
		if id := str(m["id"]); id != "" {
			j := slices.IndexFunc(data, func(x any) bool { return dig(x, "id") == id })
			if j < 0 {
				return refuse(s.noSuch("subscription_item", id, at+"[id]"))
			}
			if str(m["deleted"]) == "true" {
				data = slices.Delete(data, j, j+1)
				continue
			}
			it = asMap(data[j])
		}
		if id := str(m["price"]); id != "" {
			p := s.get(id, "price")
			if p == nil {
				return refuse(s.noSuch("price", id, at+"[price]"))
			}
			if p["recurring"] == nil {
				return refuse(s.err(400, "invalid_request_error", "", at+"[price]", "The price specified is set to `type=one_time` but this field only accepts prices with `type=recurring`."))
			}
			if p["currency"] != sub["currency"] {
				return refuse(s.err(400, "invalid_request_error", "", at+"[price]", "The price's currency must be the subscription's ("+str(sub["currency"])+")."))
			}
			if it == nil {
				if slices.ContainsFunc(data, func(x any) bool { return dig(x, "price", "id") == id }) {
					return refuse(s.err(400, "invalid_request_error", "", at+"[price]", "Cannot add multiple subscription items with the same plan: "+clip(id, 80)+". To change an item, pass its id."))
				}
				it = object{"id": s.id("si_"), "object": "subscription_item", "billing_thresholds": nil, "created": now, "current_period_start": now, "current_period_end": dig(old[0], "current_period_end"),
					"discounts": []any{}, "metadata": object{}, "quantity": int64(1), "subscription": sub["id"], "tax_rates": []any{}}
				data = append(data, it)
			}
			it["price"] = clone(p)
		} else if it == nil {
			return refuse(s.missing(at + "[price]"))
		}
		if v := str(m["quantity"]); v != "" {
			it["quantity"] = int64(atoi(v))
		}
	}
	if len(data) == 0 {
		return refuse(s.err(400, "invalid_request_error", "", "items", "A subscription must have at least one active plan."))
	}
	every := func(x any) string {
		return str(dig(x, "price", "recurring", "interval")) + str(float64(toInt(dig(x, "price", "recurring", "interval_count"))))
	}
	for _, x := range data[1:] {
		if every(x) != every(data[0]) {
			return refuse(s.Fail(q, FailUnsupported, 501, "agnt mock: prices with different billing intervals in one subscription are not supported"))
		}
	}
	start, end := toInt(dig(old[0], "current_period_start")), toInt(dig(old[0], "current_period_end"))
	if now < start || now > end {
		return refuse(s.err(400, "invalid_request_error", "", "proration_date", "Cannot specify a proration date outside of current subscription period."))
	}
	reset := every(old[0]) != every(data[0])
	trial := sub["status"] == "trialing"
	part := float64(end-now) / float64(end-start)
	price := func(x any) int64 {
		n := toInt(dig(x, "price", "unit_amount")) * toInt(dig(x, "quantity"))
		for _, d := range asList(sub["discounts"]) {
			if c := s.couponOf(str(dig(s.objs[str(d)], "source", "coupon"))); c["percent_off"] != nil {
				n -= off(c, n)
			}
		}
		return int64(math.Round(float64(n) * part))
	}
	name := func(x any) string {
		n := str(dig(s.objs[str(dig(x, "price", "product"))], "name"))
		if c := toInt(dig(x, "quantity")); c != 1 {
			n = str(float64(c)) + " × " + n
		}
		return n
	}
	find := func(l []any, id any) any {
		if i := slices.IndexFunc(l, func(x any) bool { return dig(x, "id") == id }); i >= 0 {
			return l[i]
		}
		return nil
	}
	if how != "none" && !trial {
		add := func(x any, n int64, words string) {
			if n != 0 {
				it := s.newItem(str(sub["customer"]), str(sub["currency"]), words+name(x)+" after "+day(now), n, toInt(dig(x, "quantity")), asMap(dig(x, "price")), sub, now, end, true)
				s.emit("invoiceitem.created", it, nil)
			}
		}
		changed := func(a, b any) bool {
			return reset || a == nil || b == nil || dig(a, "price", "id") != dig(b, "price", "id") || toInt(dig(a, "quantity")) != toInt(dig(b, "quantity"))
		}
		for _, x := range old {
			if changed(x, find(data, dig(x, "id"))) {
				add(x, -price(x), "Unused time on ")
			}
		}
		for _, x := range data {
			if !reset && changed(find(old, dig(x, "id")), x) {
				add(x, price(x), "Remaining time on ")
			}
		}
	}
	sub["items"].(object)["data"] = data
	if reset && !trial {
		s.newPeriod(sub, now)
	}
	if trial || how != "always_invoice" && !reset {
		return nil
	}
	// A decline leaves the invoice open and the subscription past due.
	s.autoPay(s.subInvoice(sub, "subscription_update", reset))
	return nil
}

// newPeriod starts a billing period now.
func (s *stripe) newPeriod(sub object, now int64) {
	for _, x := range asList(dig(sub, "items", "data")) {
		m := asMap(x)
		m["current_period_start"], m["current_period_end"] = now, addPeriod(now, asMap(dig(m, "price", "recurring")))
	}
	sub["billing_cycle_anchor"] = now
	delete(sub, "_periods")
}
