package mocks

import (
	"fmt"
	"maps"
	"math/big"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// Trigger checks advanced_testing and holds the service lock. Validate the
// whole patch before publishing any part of it.
type pdSettings struct{ rate, mode, end string }

var pdDecimal = regexp.MustCompile(`^[0-9]+(\.[0-9]+)?$`)

func (p *paddle) event(name string, params map[string]any) (any, error) {
	if name != "settings" {
		return nil, errNoEvent
	}
	s := p.settings
	if len(params) == 0 {
		return nil, fmt.Errorf("settings needs tax_rate, account_tax_mode or dunning_end")
	}
	for k, v := range params {
		val, _ := v.(string)
		switch k {
		case "tax_rate":
			if !pdDecimal.MatchString(val) {
				return nil, fmt.Errorf("tax_rate must be a decimal string such as 0.2")
			}
			r, ok := new(big.Rat).SetString(val)
			if !ok || r.Cmp(big.NewRat(1, 1)) > 0 {
				return nil, fmt.Errorf("tax_rate must be between 0 and 1")
			}
			s.rate = val
		case "account_tax_mode":
			if val != "external" && val != "internal" {
				return nil, fmt.Errorf("account_tax_mode must be external or internal")
			}
			s.mode = val
		case "dunning_end":
			if !slices.Contains([]string{"cancel", "pause", "stay"}, val) {
				return nil, fmt.Errorf("dunning_end must be cancel, pause or stay")
			}
			s.end = val
		default:
			return nil, fmt.Errorf("unknown Paddle setting %q", k)
		}
	}
	p.settings = s
	return object{"tax_rate": s.rate, "account_tax_mode": s.mode, "dunning_end": s.end}, nil
}

func (p *paddle) checkPrice(q *Req) Reply {
	if bad := p.fields(q, "product_id", "description", "name", "type", "tax_mode", "billing_cycle", "trial_period", "unit_price", "quantity", "custom_data"); bad.Status != 0 {
		return bad
	}
	if q.Form["trial_period"] != nil {
		return p.Fail(q, FailUnsupported, 501, "trials are not supported by the Paddle mock")
	}
	if v, ok := q.Form["tax_mode"]; ok {
		switch v {
		case "internal", "external", "account_setting":
		case "location":
			return p.Fail(q, FailUnsupported, 501, "location tax mode is not supported")
		default:
			return p.invalid("tax_mode", "must be account_setting, external, internal or location")
		}
	}
	if v := q.Form["billing_cycle"]; v != nil {
		c := asMap(v)
		limit := map[string]int64{"day": 36525, "week": 5217, "month": 1200, "year": 100}[str(c["interval"])]
		if limit == 0 {
			return p.invalid("billing_cycle.interval", "must be day, week, month or year")
		}
		n, ok := c["frequency"].(float64)
		if !ok || n < 1 || n != float64(int64(n)) {
			return p.invalid("billing_cycle.frequency", "must be an integer of at least 1")
		}
		if int64(n) > limit {
			return p.Fail(q, FailUnsupported, 501, "billing cycles over 100 years are not supported")
		}
		if len(c) != 2 {
			return p.invalid("billing_cycle", "only interval and frequency are accepted")
		}
	}
	return Reply{}
}

// catalogItems resolves both checkout and subscription replacement lists.
// The line bound keeps sums including tax and deferred lines within int64.
func (p *paddle) catalogItems(q *Req, sub object) ([]any, string, Reply) {
	items := asList(q.Form["items"])
	if len(items) < 1 || len(items) > 100 {
		return nil, "", p.invalid("items", "provide 1 to 100 items")
	}
	var result []any
	seen := map[string]bool{}
	cur := str(sub["currency_code"])
	cycle := asMap(sub["billing_cycle"])
	for i, v := range items {
		m := asMap(v)
		for k := range m {
			if k != "price_id" && k != "quantity" {
				return nil, "", p.Fail(q, FailUnsupported, 501, "unsupported item field "+k)
			}
		}
		id := str(m["price_id"])
		price := p.ents[id]
		if price == nil || !strings.HasPrefix(id, "pri_") {
			return nil, "", p.fail(404, "shared", "not_found", "Price "+clip(redact(id), 60)+" not found.")
		}
		c := asMap(price["billing_cycle"])
		if c == nil && sub != nil {
			return nil, "", p.invalid("items", "subscription items must be recurring")
		}
		if c != nil {
			if seen[id] {
				return nil, "", p.Fail(q, FailUnsupported, 501, "duplicate recurring price")
			}
			seen[id] = true
			if cycle != nil && !maps.Equal(c, cycle) {
				if sub != nil {
					return nil, "", p.Fail(q, FailUnsupported, 501, "changing the billing cycle is not supported")
				}
				return nil, "", p.invalid("items", "all recurring items must share one billing cycle")
			}
			cycle = c
		}
		up := asMap(price["unit_price"])
		if cur == "" {
			cur = str(up["currency_code"])
		}
		if cur != up["currency_code"] {
			return nil, "", p.invalid("items", "all prices must use the same currency")
		}
		qty := int64(1)
		field := fmt.Sprintf("items[%d].quantity", i)
		if val, exists := m["quantity"]; exists {
			n, ok := val.(float64)
			if !ok || n < 1 || n != float64(int64(n)) {
				return nil, "", p.invalid(field, "must be a positive integer")
			}
			qty = int64(n)
		} else if sub != nil {
			qty = 0
			for _, old := range asList(sub["items"]) {
				if dig(old, "price", "id") == id {
					qty = toInt(asMap(old)["quantity"])
				}
			}
			if qty == 0 {
				return nil, "", p.invalid(field, "required for new subscription items")
			}
		}
		limits := asMap(price["quantity"])
		if qty < toInt(limits["minimum"]) || limits["maximum"] != nil && qty > toInt(limits["maximum"]) {
			return nil, "", p.invalid(field, "outside the quantity limits for this price")
		}
		if pdAmount(up["amount"]) > 10_000_000_000_000/qty {
			return nil, "", p.invalid(field, "line total exceeds the mock limit of 10^13")
		}
		result = append(result, object{"price": price, "quantity": qty, "proration": nil})
	}
	return result, cur, Reply{}
}

// Only for already validated amounts and totals generated here.
func pdAmount(v any) int64 { n, _ := strconv.ParseInt(str(v), 10, 64); return n }

// pdRound uses exact rationals so a half-cent tie stays a tie.
func pdRound(amount int64, rate *big.Rat) int64 {
	v := new(big.Rat).Mul(big.NewRat(amount, 1), rate)
	if v.Sign() < 0 {
		v.Sub(v, big.NewRat(1, 2))
	} else {
		v.Add(v, big.NewRat(1, 2))
	}
	return new(big.Int).Quo(v.Num(), v.Denom()).Int64()
}

func pdTotals(total, tax int64) object {
	return object{"subtotal": pdMoney(total - tax), "discount": "0", "tax": pdMoney(tax), "total": pdMoney(total)}
}

func (p *paddle) lineTotals(price object, qty int64, proration object) object {
	amount := pdAmount(dig(price, "unit_price", "amount")) * qty
	rate, _ := new(big.Rat).SetString(p.settings.rate)
	inclusive := price["tax_mode"] == "internal" || price["tax_mode"] == "account_setting" && p.settings.mode == "internal"
	if inclusive {
		rate.Quo(rate, new(big.Rat).Add(rate, big.NewRat(1, 1)))
	}
	tax := pdRound(amount, rate)
	if !inclusive {
		amount += tax
	}
	if proration != nil {
		r := pdProrationRate(proration)
		amount, tax = pdRound(amount, r), pdRound(tax, r)
	}
	return pdTotals(amount, tax)
}

type pdAccount struct{ customer, currency string }

func pdKeyFor(t object) pdAccount { return pdAccount{str(t["customer_id"]), str(t["currency_code"])} }

func pdCredit(tot object, available int64) int64 {
	amount := pdAmount(tot["total"])
	applied := min(max(amount, 0), available)
	due := max(amount-applied, 0)
	tax := int64(0)
	if amount > 0 {
		tax = pdRound(pdAmount(tot["tax"]), big.NewRat(due, amount))
	}
	tot["credit"], tot["credit_to_balance"] = pdMoney(applied), pdMoney(max(-amount, 0))
	tot["grand_total"], tot["balance"], tot["grand_total_tax"] = pdMoney(due), pdMoney(due), pdMoney(tax)
	return available - applied + max(-amount, 0)
}

func (p *paddle) applyCredit(t object, commit bool) {
	k := pdKeyFor(t)
	tot := asMap(dig(t, "details", "totals"))
	remaining := pdCredit(tot, p.credits[k])
	if commit {
		p.credits[k] = remaining
	}
	adj := asMap(dig(t, "details", "adjusted_totals"))
	adj["grand_total"], adj["grand_total_tax"] = tot["grand_total"], tot["grand_total_tax"]
}

// details is shared by previews and real transactions. Only real transactions
// allocate line IDs or commit customer credit.
func (p *paddle) details(items []any, cur string, available int64) (object, int64) {
	var lines, rates []any
	var total, tax int64
	byRate := map[string]object{}
	for _, v := range items {
		it := asMap(v)
		credit, isCredit := v.(pdCreditItem)
		if isCredit {
			it = credit.item
		}
		pr, qty, pro := asMap(it["price"]), toInt(it["quantity"]), asMap(it["proration"])
		rate := p.settings.rate
		var amounts, unit object
		if isCredit {
			b := credit.basis
			rate = b.rate
			amount, tax := -b.total, -b.tax
			if pro != nil {
				amount, tax = pdRound(amount, pdProrationRate(pro)), pdRound(tax, pdProrationRate(pro))
			}
			amounts = pdTotals(amount, tax)
			per := big.NewRat(1, qty)
			unit = pdTotals(pdRound(amount, per), pdRound(tax, per))
		} else {
			amounts, unit = p.lineTotals(pr, qty, pro), p.lineTotals(pr, 1, pro)
		}
		a, t := pdAmount(amounts["total"]), pdAmount(amounts["tax"])
		total += a
		tax += t
		group := byRate[rate]
		if group == nil {
			group = object{"tax_rate": rate}
			byRate[rate] = group
			rates = append(rates, group)
		}
		group["totals"] = pdTotals(a+pdAmount(dig(group, "totals", "total")), t+pdAmount(dig(group, "totals", "tax")))
		lines = append(lines, object{"price_id": pr["id"], "quantity": qty, "proration": it["proration"], "tax_rate": rate, "unit_totals": unit, "totals": amounts, "product": p.ents[str(pr["product_id"])]})
	}
	tot := pdTotals(total, tax)
	tot["currency_code"], tot["fee"], tot["earnings"] = cur, nil, nil
	left := pdCredit(tot, available)
	return object{"tax_rates_used": rates, "line_items": lines, "totals": tot}, left
}

func (p *paddle) transaction(src object, origin string, period object, items []any) object {
	details, _ := p.details(items, str(src["currency_code"]), p.credits[pdKeyFor(src)])
	items = slices.Clone(items)
	for i, v := range items {
		if credit, ok := v.(pdCreditItem); ok {
			items[i] = credit.item
		}
	}
	for _, l := range asList(details["line_items"]) {
		asMap(l)["id"] = p.id("txnitm_")
	}
	adj := maps.Clone(asMap(details["totals"]))
	for _, k := range []string{"balance", "credit", "credit_to_balance", "discount"} {
		delete(adj, k)
	}
	adj["retained_fee"] = "0"
	details["adjusted_totals"], details["payout_totals"], details["adjusted_payout_totals"] = adj, nil, nil
	id, now := p.id("txn_"), p.now()
	status := "ready"
	if src["customer_id"] == nil {
		status = "draft"
	}
	t := object{"id": id, "status": status, "customer_id": src["customer_id"], "address_id": src["address_id"], "business_id": src["business_id"], "custom_data": src["custom_data"],
		"currency_code": src["currency_code"], "origin": origin, "subscription_id": src["id"], "invoice_id": nil, "invoice_number": nil, "collection_mode": "automatic",
		"discount_id": nil, "billing_details": nil, "billing_period": nil, "items": items, "payments": []any{}, "details": details,
		"checkout": object{"url": p.srv.URL() + "/checkout/" + id}, "created_at": now, "updated_at": now, "billed_at": nil, "revised_at": nil}
	if period != nil {
		t["billing_period"] = period
	}
	p.keep(t)
	p.emit("transaction.created", t)
	return t
}

// Allocate cash, excluding old-item credits and customer balance. Cumulative
// rounding makes the line limits add up to the captured amount exactly.
func pdRefundLines(t object) map[string]object {
	items := asList(dig(t, "details", "line_items"))
	var gross, seen, allocated, tax int64
	for _, item := range items {
		gross += max(0, pdAmount(dig(item, "totals", "total")))
	}
	lines := make(map[string]object)
	cash := pdAmount(dig(t, "details", "totals", "grand_total"))
	cashTax := pdAmount(dig(t, "details", "totals", "grand_total_tax"))
	for _, item := range items {
		n := pdAmount(dig(item, "totals", "total"))
		if n <= 0 || cash == 0 {
			continue
		}
		seen += n
		share := big.NewRat(seen, gross)
		next := pdRound(cash, share)
		nextTax := pdRound(cashTax, big.NewRat(next, cash))
		if cash == gross {
			nextTax = tax + pdAmount(dig(item, "totals", "tax"))
		}
		if next > allocated {
			lines[str(dig(item, "id"))] = object{"totals": pdTotals(next-allocated, nextTax-tax)}
		}
		allocated, tax = next, nextTax
	}
	return lines
}

// Cumulative allocation ensures splitting a refund cannot create or lose tax.
func pdRefundTax(line object, left, amount int64) int64 {
	total := pdAmount(dig(line, "totals", "total"))
	ratio := big.NewRat(pdAmount(dig(line, "totals", "tax")), total)
	return pdRound(total-left+amount, ratio) - pdRound(total-left, ratio)
}
