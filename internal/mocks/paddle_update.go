package mocks

import (
	"encoding/json"
	"maps"
	"math/big"
	"slices"
	"strings"
	"time"
)

// Preserve the exact minute ratio until line rounding, including for a
// deferred charge. The public rate is a decimal string.
type pdRate struct{ *big.Rat }

func (r pdRate) MarshalJSON() ([]byte, error) {
	return json.Marshal(strings.TrimRight(strings.TrimRight(r.FloatString(16), "0"), "."))
}

func pdProrationRate(pro object) *big.Rat {
	if r, ok := pro["rate"].(pdRate); ok {
		return r.Rat
	}
	return new(big.Rat) // zero-value payment method change
}

// Keep the actual rounded charge for each batch of units. A later increase
// may have a different tax rate or cover fewer minutes than the original.
type pdBasis struct {
	qty, total, tax, minutes int64
	rate                     string
}

func pdBilled(line object, minutes int64) pdBasis {
	return pdBasis{toInt(line["quantity"]), pdAmount(dig(line, "totals", "total")), pdAmount(dig(line, "totals", "tax")), minutes, str(line["tax_rate"])}
}

func (s *pdSub) resetBilled(lines []any) {
	s.billed = make(map[string][]pdBasis)
	for _, v := range lines {
		line := asMap(v)
		id := str(line["price_id"])
		for _, item := range asList(s.data["items"]) {
			if dig(item, "price", "id") == id {
				s.billed[id] = []pdBasis{pdBilled(line, int64(s.end.Sub(s.start)/time.Minute))}
			}
		}
	}
}

// A credit carries its original tax and amounts until details builds the
// public line. Only the embedded item goes into transaction.items.
type pdCreditItem struct {
	item  object
	basis pdBasis
}

func (s *pdSub) changes(items []any, mode string, period object, now time.Time) ([]any, map[string][]pdBasis) {
	remaining := int64((s.end.Sub(now) + 30*time.Second) / time.Minute) // nearest minute: seconds of request latency must not move the rate
	duration := int64(s.end.Sub(s.start) / time.Minute)
	proration := func(minutes int64) any {
		if !strings.HasPrefix(mode, "prorated_") {
			return nil
		}
		return object{"rate": pdRate{big.NewRat(remaining, minutes)}, "billing_period": period}
	}
	old, next := map[string]int64{}, map[string]int64{}
	for _, it := range items {
		next[str(dig(it, "price", "id"))] = toInt(dig(it, "quantity"))
	}
	billed := make(map[string][]pdBasis)
	var lines []any
	for _, it := range pdTxItems(s.data) {
		id := str(dig(it, "price", "id"))
		old[id] = toInt(dig(it, "quantity"))
		keep := next[id]
		for _, b := range s.billed[id] {
			n := min(keep, b.qty)
			keep -= n
			if n > 0 {
				fraction := big.NewRat(n, b.qty)
				kept := pdBasis{n, pdRound(b.total, fraction), pdRound(b.tax, fraction), b.minutes, b.rate}
				billed[id] = append(billed[id], kept)
				b.qty -= n
				b.total -= kept.total
				b.tax -= kept.tax
			}
			if b.qty > 0 && mode != "do_not_bill" && mode != "full_immediately" {
				pro := proration(b.minutes)
				if mode == "full_next_billing_period" {
					pro = object{"rate": pdRate{big.NewRat(1, 1)}, "billing_period": pdPeriod(s.start, s.end)}
				}
				credit := object{"price": dig(it, "price"), "quantity": -b.qty, "proration": pro}
				lines = append(lines, pdCreditItem{credit, b})
			}
		}
	}
	if mode != "do_not_bill" {
		for _, it := range items {
			id := str(dig(it, "price", "id"))
			if delta := next[id] - old[id]; delta > 0 {
				lines = append(lines, object{"price": dig(it, "price"), "quantity": delta, "proration": proration(duration)})
			}
		}
	}
	return lines, billed
}

// Pending increases have not been billed. Keep only quantities still in
// the subscription after billed units, preserving their original rates.
// Never mutate a line shared with a preview or a rejected update.
func (s *pdSub) retainedPending(items []any, billed map[string][]pdBasis) []any {
	keep := map[string]int64{}
	for _, it := range items {
		id := str(dig(it, "price", "id"))
		keep[id] = toInt(dig(it, "quantity"))
		for _, b := range billed[id] {
			keep[id] -= b.qty
		}
	}
	var result []any
	for _, v := range s.pending {
		if _, ok := v.(pdCreditItem); ok {
			result = append(result, v)
			continue
		}
		id := str(dig(v, "price", "id"))
		qty := min(keep[id], toInt(dig(v, "quantity")))
		if qty > 0 {
			it := maps.Clone(asMap(v))
			it["quantity"] = qty
			result = append(result, it)
			keep[id] -= qty
		}
	}
	return result
}

func pdSummary(details object, cur string) object {
	var charge, credit int64
	for _, v := range asList(details["line_items"]) {
		total := pdAmount(dig(v, "totals", "total"))
		if total < 0 {
			credit -= total
		} else {
			charge += total
		}
	}
	money := func(amount int64) object { return object{"amount": pdMoney(amount), "currency_code": cur} }
	result := money(charge - credit)
	result["action"] = "charge"
	if credit > charge {
		result["action"], result["amount"] = "credit", pdMoney(credit-charge)
	}
	return object{"charge": money(charge), "credit": money(-credit), "result": result}
}

func (p *paddle) preview(s *pdSub, sub, period object, immediate, deferred, pending []any) Reply {
	delete(sub, "id")
	cur := str(sub["currency_code"])
	available := p.credits[pdKeyFor(sub)]
	sub["immediate_transaction"], sub["next_transaction"], sub["update_summary"] = nil, nil, nil
	if immediate != nil {
		details, left := p.details(immediate, cur, available)
		sub["immediate_transaction"] = object{"billing_period": period, "details": details, "adjustments": []any{}}
		sub["update_summary"] = pdSummary(details, cur)
		available = left
	} else if deferred != nil {
		details, _ := p.details(pending, cur, available)
		sub["update_summary"] = pdSummary(details, cur)
	}
	recurring := pdTxItems(sub)
	sub["recurring_transaction_details"], _ = p.details(recurring, cur, 0)
	if sub["status"] == "active" && sub["scheduled_change"] == nil {
		details, _ := p.details(append(recurring, pending...), cur, available)
		sub["next_transaction"] = object{"billing_period": pdPeriod(s.end, s.next(s.end)), "details": details, "adjustments": []any{}}
	}
	return p.done(200, sub)
}

func (p *paddle) updateSub(preview bool) func(*Req) Reply {
	return func(q *Req) Reply {
		s := p.subs[q.Path["subscription_id"]]
		if s == nil {
			return p.subMissing()
		}
		if bad := p.fields(q, "items", "proration_billing_mode", "on_payment_failure", "custom_data", "scheduled_change"); bad.Status != 0 {
			return bad
		}
		if len(q.Form) == 0 {
			return p.invalid("body", "provide a subscription change")
		}
		sub := maps.Clone(s.data)
		if sub["status"] == "canceled" {
			return p.invalid("subscription_id", "a canceled subscription cannot be changed")
		}
		change, remove := q.Form["scheduled_change"]
		if change != nil {
			return p.invalid("scheduled_change", "only null removes a scheduled change")
		}
		if sub["status"] == "past_due" && (!remove || len(q.Form) != 1) {
			return p.invalid("subscription_id", "only scheduled changes can be removed when past_due")
		}
		if remove {
			sub["scheduled_change"], sub["next_billed_at"] = nil, nil
			if sub["status"] != "paused" {
				sub["next_billed_at"] = pdTime(s.end)
			}
			var copyItems []any
			for _, v := range asList(sub["items"]) {
				it := maps.Clone(asMap(v))
				it["next_billed_at"] = sub["next_billed_at"]
				copyItems = append(copyItems, it)
			}
			sub["items"] = copyItems
		}
		if data, ok := q.Form["custom_data"]; ok {
			if data != nil && asMap(data) == nil {
				return p.invalid("custom_data", "must be an object or null")
			}
			sub["custom_data"] = data
		}
		mode, hasMode := q.Form["proration_billing_mode"]
		failure, hasFailure := q.Form["on_payment_failure"]
		if hasFailure && failure != "apply_change" && failure != "prevent_change" {
			return p.invalid("on_payment_failure", "use prevent_change or apply_change")
		}
		now := p.billingTime()
		period := pdPeriod(now, s.end)
		var immediate, deferred []any
		billed := s.billed
		if _, replace := q.Form["items"]; replace {
			if sub["status"] != "active" {
				return p.Fail(q, FailUnsupported, 501, "item changes require an active subscription")
			}
			if sub["scheduled_change"] != nil {
				return p.invalid("items", "remove the scheduled change before changing items")
			}
			if s.end.Sub(now) <= 30*time.Minute {
				return p.invalid("items", "cannot change items within 30 minutes of the next billing date")
			}
			items, _, bad := p.catalogItems(q, sub)
			if bad.Status != 0 {
				return bad
			}
			lines, basis := s.changes(items, str(mode), period, now)
			billed = basis
			switch mode {
			case "prorated_immediately", "full_immediately":
				immediate = lines
			case "prorated_next_billing_period", "full_next_billing_period":
				deferred = lines
			case "do_not_bill":
			default:
				return p.invalid("proration_billing_mode", "a supported proration billing mode is required with items")
			}
			sub["items"] = p.subItems(items, sub, pdTime(now), immediate != nil)
		} else if hasMode {
			return p.invalid("proration_billing_mode", "requires items")
		}
		if hasFailure && !strings.HasSuffix(str(mode), "_immediately") {
			return p.invalid("on_payment_failure", "requires an immediate charge")
		}
		pending := s.pending
		if hasMode {
			pending = s.retainedPending(asList(sub["items"]), billed)
		}
		if len(pending)+len(deferred) > 1000 {
			return p.Fail(q, FailUnsupported, 501, "too many deferred lines")
		}
		pending = slices.Concat(pending, deferred)
		if preview {
			return p.preview(s, sub, period, immediate, deferred, pending)
		}
		if immediate != nil && failure == "apply_change" && s.automaticCard().decline && len(p.srv.jobs) >= maxJobs {
			details, _ := p.details(immediate, str(sub["currency_code"]), p.credits[pdKeyFor(sub)])
			if pdAmount(dig(details, "totals", "grand_total")) > 0 {
				return p.scheduleFailure()
			}
		}
		commit := func() {
			if remove && sub["status"] == "paused" {
				p.unplan(str(sub["id"]))
			}
			maps.Copy(s.data, sub)
			s.pending, s.billed = pending, billed
			if hasMode {
				s.updateMode = str(mode)
			}
			p.updated(s)
		}
		if immediate != nil && failure != "apply_change" {
			proposed := *s
			proposed.data, proposed.billed = sub, billed
			if ok, _ := p.bill(&proposed, "subscription_update", period, immediate, commit); !ok {
				return p.invalid("on_payment_failure", "payment declined, subscription change prevented")
			}
		} else {
			commit()
			if immediate != nil {
				if _, err := p.bill(s, "subscription_update", period, immediate, nil); err != nil {
					return p.scheduleFailure()
				}
			}
		}
		return p.done(200, s.data)
	}
}
