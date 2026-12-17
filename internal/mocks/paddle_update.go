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

// The OpenAPI preview example has a negative quantity for the old
// item, a positive unit price and rate, and a negative summary credit.
func pdProrate(s *pdSub, items []any, period object, now time.Time) []any {
	remaining := int64(s.end.Sub(now) / time.Minute)
	duration := int64(s.end.Sub(s.start) / time.Minute)
	pro := object{"rate": pdRate{big.NewRat(remaining, duration)}, "billing_period": period}
	old := pdTxItems(s.data)
	for _, it := range old {
		asMap(it)["quantity"] = -toInt(asMap(it)["quantity"])
	}
	lines := append(old, items...)
	for _, it := range lines {
		asMap(it)["proration"] = pro
	}
	return lines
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
		details, _ := p.details(deferred, cur, available)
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
			switch mode {
			case "prorated_immediately":
				immediate = pdProrate(s, items, period, now)
			case "full_immediately":
				immediate = items
			case "prorated_next_billing_period":
				deferred = pdProrate(s, items, period, now)
			case "full_next_billing_period", "do_not_bill": // only the new recurring items are due at renewal
			default:
				return p.invalid("proration_billing_mode", "a supported proration billing mode is required with items")
			}
			sub["items"] = p.subItems(items, sub, pdTime(now), immediate != nil)
		} else if hasMode {
			return p.invalid("proration_billing_mode", "requires items")
		}
		if hasFailure && immediate == nil {
			return p.invalid("on_payment_failure", "requires an immediate charge")
		}
		if len(s.pending)+len(deferred) > 1000 {
			return p.Fail(q, FailUnsupported, 501, "too many deferred lines")
		}
		pending := slices.Concat(s.pending, deferred)
		if preview {
			return p.preview(s, sub, period, immediate, deferred, pending)
		}
		// With prevent_change, keep all proposed fields private until collection
		// succeeds. A failed attempt is still a real, canceled transaction.
		if immediate != nil && failure != "apply_change" {
			proposed := *s
			proposed.data = sub
			if !p.bill(&proposed, "subscription_update", period, immediate, true) {
				return p.invalid("on_payment_failure", "payment declined, subscription change prevented")
			}
		}
		if remove && sub["status"] == "paused" {
			p.unplan(str(sub["id"]))
		}
		maps.Copy(s.data, sub)
		s.pending = pending
		if hasMode {
			s.updateMode = str(mode)
		}
		p.updated(s)
		if immediate != nil && failure == "apply_change" {
			p.bill(s, "subscription_update", period, immediate, false)
		}
		return p.done(200, s.data)
	}
}
