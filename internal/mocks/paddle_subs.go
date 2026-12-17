package mocks

import (
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"
)

// Only data goes on the wire. Keep the previous period even while Paddle
// exposes current_billing_period as null, for a resume without a new bill.
type pdSub struct {
	data                      object
	card                      paddleCard
	anchor                    int
	start, end                time.Time
	pending                   []any
	billed                    map[string][]pdBasis
	updateMode                string // last committed item change, for the upgrade playbook
	continuePeriod, pausedDue bool
}

func (p *paddle) billingTime() time.Time { return p.srv.set.Now().UTC().Truncate(time.Second) }

func pdTime(t time.Time) string      { return pdTimestamp(t.Truncate(time.Second)) }
func pdTimestamp(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05.000000Z") }

func pdPeriod(start, end time.Time) object {
	return object{"starts_at": pdTime(start), "ends_at": pdTime(end)}
}

func (s *pdSub) next(start time.Time) time.Time {
	cycle := asMap(s.data["billing_cycle"])
	n := int(toInt(cycle["frequency"]))
	switch cycle["interval"] {
	case "day":
		return start.AddDate(0, 0, n)
	case "week":
		return start.AddDate(0, 0, 7*n)
	case "year":
		n *= 12
	}
	first := start.AddDate(0, n, 1-start.Day())
	return first.AddDate(0, 0, min(s.anchor, first.AddDate(0, 1, -1).Day())-1)
}

func pdRecurring(items []any) []any {
	return slices.DeleteFunc(slices.Clone(items), func(it any) bool { return dig(it, "price", "billing_cycle") == nil })
}

func pdTxItems(sub object) []any {
	var items []any
	for _, v := range asList(sub["items"]) {
		it := asMap(v)
		items = append(items, object{"price": it["price"], "quantity": it["quantity"], "proration": nil})
	}
	return items
}

func (p *paddle) subItems(items []any, sub object, now string, billed bool) []any {
	var out []any
	for _, v := range items {
		it := asMap(v)
		price := asMap(it["price"])
		itemBilled := billed
		item := object{"status": "active", "quantity": it["quantity"], "recurring": true, "created_at": now, "updated_at": now,
			"previously_billed_at": nil, "next_billed_at": sub["next_billed_at"], "trial_dates": nil, "price": price, "product": p.ents[str(price["product_id"])]}
		for _, old := range asList(sub["items"]) {
			if dig(old, "price", "id") == price["id"] {
				item["created_at"], item["previously_billed_at"] = asMap(old)["created_at"], asMap(old)["previously_billed_at"]
				if toInt(it["quantity"]) <= toInt(dig(old, "quantity")) {
					itemBilled = false
				}
				break
			}
		}
		if itemBilled {
			item["previously_billed_at"] = now
		}
		out = append(out, item)
	}
	return out
}

func (p *paddle) readyRecurring(t object) {
	if len(pdRecurring(asList(t["items"]))) == 0 || t["address_id"] != nil && t["status"] != "draft" {
		return
	}
	if t["address_id"] == nil {
		t["address_id"] = p.id("add_")
		now := p.now()
		p.emit("address.created", object{"id": t["address_id"], "customer_id": t["customer_id"], "description": nil, "first_line": nil, "second_line": nil, "city": nil, "postal_code": "10021", "region": nil, "country_code": "US", "status": "active", "custom_data": nil, "import_meta": nil, "created_at": now, "updated_at": now})
	}
	p.emit("transaction.updated", t)
	if t["status"] == "draft" {
		t["status"] = "ready"
		p.emit("transaction.ready", t)
		p.emit("transaction.updated", t)
	}
}

func (p *paddle) subscribe(t object, card paddleCard) error {
	items := pdRecurring(asList(t["items"]))
	if len(items) == 0 {
		return nil
	}
	now := p.billingTime()
	id := p.id("sub_")
	portal := p.srv.URL() + "/portal/" + id
	sub := object{"id": id, "status": "active", "customer_id": t["customer_id"], "address_id": t["address_id"], "business_id": t["business_id"], "currency_code": t["currency_code"],
		"created_at": pdTime(now), "updated_at": pdTime(now), "started_at": pdTime(now), "first_billed_at": pdTime(now), "paused_at": nil, "canceled_at": nil,
		"discount": nil, "collection_mode": "automatic", "billing_details": nil, "billing_cycle": dig(items[0], "price", "billing_cycle"), "scheduled_change": nil,
		"custom_data": t["custom_data"], "import_meta": nil, "consent_requirements": []any{},
		"management_urls": object{"update_payment_method": portal, "cancel": portal, "view_subscription": portal}}
	s := &pdSub{data: sub, card: card, anchor: now.Day()}
	p.subs[id] = s
	s.period(now)
	sub["items"] = p.subItems(items, sub, pdTime(now), true)
	s.resetBilled(asList(dig(t, "details", "line_items")))
	p.keep(sub)
	t["subscription_id"] = id
	created := maps.Clone(sub)
	created["transaction_id"] = t["id"]
	p.emit("subscription.created", created)
	p.emit("subscription.activated", sub)
	p.emit("transaction.updated", t)
	t["billing_period"] = sub["current_billing_period"]
	return p.planRenewal(s)
}

func (s *pdSub) period(start time.Time) {
	s.start, s.end = start, s.next(start)
	s.data["current_billing_period"] = pdPeriod(start, s.end)
	s.data["next_billed_at"] = pdTime(s.end)
	for _, v := range asList(s.data["items"]) {
		asMap(v)["previously_billed_at"] = pdTime(start)
	}
}

func (p *paddle) touchSub(s *pdSub) {
	sub := s.data
	sub["updated_at"] = p.now()
	for _, v := range asList(sub["items"]) {
		it := asMap(v)
		it["updated_at"], it["next_billed_at"] = sub["updated_at"], sub["next_billed_at"]
		it["status"] = "active"
		if sub["status"] == "paused" || sub["status"] == "canceled" {
			it["status"] = "inactive"
		}
	}
}

func (p *paddle) updated(s *pdSub) {
	p.touchSub(s)
	p.emit("subscription.updated", s.data)
}

// Replacing a renewal or a scheduled resume removes the old job. A dunning
// job belongs to its transaction, so several unpaid periods cannot collide.
func (p *paddle) unplan(id string) {
	p.srv.jobs = slices.DeleteFunc(p.srv.jobs, func(j *job) bool { return j.owner == id })
}

func (p *paddle) plan(id string, at time.Time, name string, run func()) error {
	srv := p.srv
	if err := srv.plan("", at.Unix(), name+" "+id, run); err != nil {
		p.scheduleError(id, name, err)
		return err
	}
	p.unplan(id)
	srv.jobs[len(srv.jobs)-1].owner = id
	return nil
}

func (p *paddle) scheduleError(id, name string, err error) {
	srv := p.srv
	msg := fmt.Sprintf("%s: %s %s was not scheduled", err, name, id)
	if srv.request != nil {
		srv.request.Note("%s", msg)
	}
	srv.set.record(&Call{At: pdTime(p.billingTime()), Service: srv.cfg.Name, Method: "SCHEDULE", Path: name, Status: 503, Notes: []string{msg}})
	if warn := srv.set.opts.Warn; warn != nil {
		warn(srv.cfg.Name, msg)
	}
}

func (p *paddle) scheduleFailure() Reply {
	return p.fail(503, "shared", "service_unavailable", "Paddle mock could not schedule subscription work.")
}

func (p *paddle) planRenewal(s *pdSub) error {
	sub := s.data
	return p.plan(str(sub["id"]), s.end, "renewal", func() {
		if sub["status"] != "active" && sub["status"] != "past_due" {
			return
		}
		if change := asMap(sub["scheduled_change"]); change != nil {
			p.stopSub(s, str(change["action"]), str(change["resume_at"]), pdScheduled)
			return
		}
		s.period(s.end)
		p.updated(s)
		p.renew(s)
	})
}

func (p *paddle) renew(s *pdSub) error {
	items := append(pdTxItems(s.data), s.pending...)
	s.pending = nil
	_, err := p.bill(s, "subscription_recurring", asMap(s.data["current_billing_period"]), items, nil)
	if s.data["status"] == "paused" || s.data["status"] == "canceled" {
		return err
	}
	nextErr := p.planRenewal(s)
	if err != nil {
		return err
	}
	return nextErr
}

// setSubCard lets playbooks force a decline or recovery without changing
// any API object. Like pay, it runs under srv.mu.
func (p *paddle) setSubCard(id, number string) error {
	s := p.subs[id]
	if s == nil {
		return fmt.Errorf("no such subscription %q", id)
	}
	card, ok := paddleCardFor(number)
	if !ok {
		return fmt.Errorf("use a published Paddle test card")
	}
	s.card = card
	return nil
}

func (s *pdSub) automaticCard() paddleCard {
	c := s.card
	c.decline = c.decline || c.number == "4000002760003184"
	return c
}

// bill follows GET /simulation-types, subscription_renewal, up through
// transaction.updated. collect supplies the payment and completion events.
func (p *paddle) bill(s *pdSub, origin string, period object, items []any, commit func()) (bool, error) {
	t := p.transaction(s.data, origin, period, items)
	if origin == "subscription_update" {
		for _, v := range asList(dig(t, "details", "line_items")) {
			line := asMap(v)
			if toInt(line["quantity"]) <= 0 {
				continue
			}
			minutes := int64(s.end.Sub(s.start) / time.Minute)
			if line["proration"] != nil {
				minutes = int64((s.end.Sub(p.billingTime()) + 30*time.Second) / time.Minute)
			}
			id := str(line["price_id"])
			s.billed[id] = append(s.billed[id], pdBilled(line, minutes))
		}
	} else if origin == "subscription_recurring" {
		s.resetBilled(asList(dig(t, "details", "line_items"))[:len(asList(s.data["items"]))])
	}
	p.applyCredit(t, true)
	t["status"], t["billed_at"] = "billed", p.now()
	p.emit("transaction.billed", t)
	t["updated_at"] = t["billed_at"]
	p.emit("transaction.updated", t)
	if p.collect(t, s.automaticCard(), false, commit) == payDone {
		return true, nil
	}
	if commit != nil {
		p.cancelTxn(t)
		return false, nil
	}
	t["status"] = "past_due"
	p.emit("transaction.past_due", t)
	if s.data["status"] != "past_due" {
		s.data["status"] = "past_due"
		s.data["updated_at"] = p.now()
		p.emit("subscription.past_due", s.data)
		p.updated(s)
	}
	return false, p.startDunning(s, t)
}

func (p *paddle) startDunning(s *pdSub, t object) error {
	first := p.billingTime()
	end := first.AddDate(0, 0, 30)
	if cut := s.end.AddDate(0, 0, -1); cut.Before(end) {
		end = cut
	}
	return p.dunning(s, t, first, end, 0)
}

func (p *paddle) dunning(s *pdSub, t object, first, end time.Time, index int) error {
	days := [...]int{1, 3, 5, 7, 14, 21, 28}
	if index < len(days) {
		at := first.AddDate(0, 0, days[index])
		if !at.After(end) {
			return p.plan(str(t["id"]), at, "retry", func() {
				if s.data["status"] == "past_due" && t["status"] == "past_due" && p.collect(t, s.automaticCard(), false, nil) == payDeclined {
					p.dunning(s, t, first, end, index+1)
				}
			})
		}
	}
	finish := func() {
		if t["status"] == "past_due" && s.data["status"] == "past_due" && p.settings.end != "stay" {
			p.stopSub(s, p.settings.end, "", pdDunning)
		}
	}
	if !end.After(p.billingTime()) {
		finish()
		return nil
	}
	return p.plan(str(t["id"]), end, "end dunning", finish)
}

func (p *paddle) overdue(s *pdSub) []object {
	var due []object
	for _, id := range p.order {
		if t := p.ents[id]; strings.HasPrefix(id, "txn_") && t["subscription_id"] == s.data["id"] && t["status"] == "past_due" {
			due = append(due, t)
		}
	}
	return due
}

func (p *paddle) recoverPayment(t object, card paddleCard, checkout bool) {
	s := p.subs[str(t["subscription_id"])]
	p.unplan(str(t["id"]))
	if checkout {
		s.card = card
		for _, other := range p.overdue(s) {
			p.collect(other, s.automaticCard(), false, nil)
		}
	}
	if s.data["status"] == "past_due" && len(p.overdue(s)) == 0 {
		s.data["status"] = "active"
		p.updated(s)
	}
}

func (p *paddle) payable(t object) bool {
	if t["subscription_id"] == nil {
		return t["status"] == "draft" || t["status"] == "ready"
	}
	sub := p.ents[str(t["subscription_id"])]
	return (sub["status"] == "past_due" || sub["status"] == "active") && (t["status"] == "ready" || t["status"] == "past_due")
}

func (p *paddle) paymentTxn(q *Req) Reply {
	s := p.subs[q.Path["subscription_id"]]
	if s == nil {
		return p.subMissing()
	}
	if due := p.overdue(s); s.data["status"] == "past_due" && len(due) > 0 {
		return p.done(200, due[len(due)-1])
	}
	if s.data["status"] != "active" {
		return p.invalid("subscription_id", "only active and past_due subscriptions can update payment details")
	}
	// OpenAPI GET update-payment-method-transaction uses a zero-length transaction
	// period and rate zero over the full current period on each item.
	items := pdTxItems(s.data)
	for _, it := range items {
		asMap(it)["proration"] = object{"rate": "0", "billing_period": s.data["current_billing_period"]}
	}
	return p.done(200, p.transaction(s.data, "subscription_payment_method_change", pdPeriod(s.start, s.start), items))
}

func (p *paddle) subMissing() Reply {
	return p.fail(404, "shared", "not_found", "Subscription not found.")
}

func (p *paddle) cancelTxn(t object) {
	p.unplan(str(t["id"]))
	p.credits[pdKeyFor(t)] += pdAmount(dig(t, "details", "totals", "credit"))
	t["status"], t["updated_at"] = "canceled", p.now()
	p.emit("transaction.canceled", t)
}

func pdChange(action, at, resume string) object {
	return object{"action": action, "effective_at": at, "resume_at": nilIfEmpty(resume)}
}

type pdStopReason int

const (
	pdImmediate pdStopReason = iota
	pdScheduled
	pdDunning
)

func (p *paddle) stopSub(s *pdSub, action, resume string, reason pdStopReason) error {
	sub := s.data
	if resume != "" {
		if err := p.planResume(s, resume); err != nil {
			return err
		}
	} else {
		p.unplan(str(sub["id"]))
		sub["next_billed_at"], sub["scheduled_change"] = nil, nil
	}
	s.pausedDue = sub["status"] == "past_due"
	if reason == pdDunning {
		s.continuePeriod = false
	}
	for _, t := range p.overdue(s) {
		p.unplan(str(t["id"]))
		if reason != pdDunning && (action == "cancel" || t["origin"] == "subscription_recurring") {
			p.cancelTxn(t)
		}
	}
	sub["current_billing_period"] = nil
	if action == "cancel" {
		sub["paused_at"] = nil
		sub["status"], sub["canceled_at"] = "canceled", p.now()
		s.pending = nil
	} else {
		sub["status"], sub["paused_at"] = "paused", p.now()
		// The pause guide forgives pending credits but retains charges.
		if len(s.pending) > 0 {
			details, _ := p.details(s.pending, str(sub["currency_code"]), 0)
			if pdAmount(dig(details, "totals", "total")) < 0 {
				s.pending = nil
			}
		}
	}
	// For a scheduled pause or cancel, subscription.updated was emitted
	// when the change was requested (see the two webhook descriptions).
	if reason == pdScheduled {
		p.touchSub(s)
	} else {
		p.updated(s)
	}
	p.emit("subscription."+str(sub["status"]), sub)
	return nil
}

func (p *paddle) planResume(s *pdSub, at string) error {
	when, _ := time.Parse(time.RFC3339, at)
	id := str(s.data["id"])
	if err := p.plan(id, when, "resume", func() {
		if err := p.resume(s); err != nil {
			p.scheduleError(id, "resume billing", err)
		}
	}); err != nil {
		return err
	}
	s.data["scheduled_change"] = pdChange("resume", at, "")
	s.data["next_billed_at"] = at
	if s.continuePeriod {
		s.data["next_billed_at"] = pdTime(s.end)
	}
	return nil
}

func (p *paddle) resume(s *pdSub) error {
	sub := s.data
	due := p.overdue(s)
	// srv.mu protects the capacity check through the last plan. Allow
	// space for the new renewal, old debts and a declining resume charge.
	needed := 1 + len(due)
	if !s.continuePeriod && s.automaticCard().decline {
		details, _ := p.details(append(pdTxItems(sub), s.pending...), str(sub["currency_code"]), p.credits[pdKeyFor(sub)])
		if pdAmount(dig(details, "totals", "grand_total")) > 0 {
			needed++
		}
	}
	if len(p.srv.jobs)+needed > maxJobs {
		return errScheduleFull
	}
	sub["status"], sub["paused_at"], sub["scheduled_change"] = "active", nil, nil
	if s.continuePeriod {
		sub["current_billing_period"], sub["next_billed_at"] = pdPeriod(s.start, s.end), pdTime(s.end)
	} else {
		now := p.billingTime()
		s.anchor = now.Day()
		s.period(now)
	}
	if len(due) > 0 {
		sub["status"] = "past_due"
	}
	p.updated(s)
	p.emit("subscription.resumed", sub)
	for _, t := range due {
		if err := p.startDunning(s, t); err != nil {
			return err
		}
		if sub["status"] != "past_due" {
			return nil
		}
	}
	if s.continuePeriod {
		return p.planRenewal(s)
	}
	return p.renew(s)
}

func (p *paddle) fields(q *Req, allowed ...string) Reply {
	if q.List != nil || len(q.Raw) > 0 && q.Form == nil {
		return p.invalid("body", "expected an object")
	}
	for k := range q.Form {
		if !slices.Contains(allowed, k) {
			return p.Fail(q, FailUnsupported, 501, "unsupported field "+clip(k, 80))
		}
	}
	return Reply{}
}

func (p *paddle) changeSub(action string) func(*Req) Reply {
	return func(q *Req) Reply {
		s := p.subs[q.Path["subscription_id"]]
		if s == nil {
			return p.subMissing()
		}
		sub := s.data
		if sub["status"] == "canceled" {
			return p.invalid("subscription_id", "a canceled subscription cannot be changed")
		}
		allowed := []string{"effective_from"}
		if action != "cancel" {
			allowed = append(allowed, "on_resume")
		}
		if action == "pause" {
			allowed = append(allowed, "resume_at")
		}
		if bad := p.fields(q, allowed...); bad.Status != 0 {
			return bad
		}
		from := q.Form["effective_from"]
		mode, specified := q.Form["on_resume"]
		if specified && mode != "continue_existing_billing_period" && mode != "start_new_billing_period" {
			return p.invalid("on_resume", "use continue_existing_billing_period or start_new_billing_period")
		}
		cont := mode == "continue_existing_billing_period"
		if action == "resume" && !specified {
			cont = s.continuePeriod
		}
		if cont && (sub["status"] == "past_due" || sub["status"] == "paused" && s.pausedDue) {
			return p.invalid("on_resume", "cannot continue a past due billing period")
		}
		now := p.billingTime()
		if action == "resume" {
			paused := sub["status"] == "paused"
			if !paused && dig(sub, "scheduled_change", "action") != "pause" {
				return p.invalid("subscription_id", "subscription must be paused or scheduled to pause")
			}
			at := now
			immediate := from == nil || from == "immediately"
			if immediate {
				if !paused {
					return p.invalid("effective_from", "only paused subscriptions can resume immediately")
				}
			} else {
				var err error
				at, err = time.Parse(time.RFC3339, str(from))
				if err != nil || at.Unix() <= now.Unix() || !paused && at.Unix() <= s.end.Unix() {
					return p.invalid("effective_from", "use immediately or an RFC 3339 time after the pause and in the future")
				}
			}
			if cont && !at.Before(s.end) {
				return p.invalid("on_resume", "the existing billing period has ended by the resume date")
			}
			prev := s.continuePeriod
			s.continuePeriod = cont
			if immediate {
				if err := p.resume(s); err != nil {
					s.continuePeriod = prev
					return p.scheduleFailure()
				}
			} else {
				if paused {
					if err := p.planResume(s, pdTime(at)); err != nil {
						s.continuePeriod = prev
						return p.scheduleFailure()
					}
				} else {
					asMap(sub["scheduled_change"])["resume_at"] = pdTime(at)
				}
				p.updated(s)
			}
			return p.done(200, sub)
		}
		if from == nil {
			from = "next_billing_period"
		}
		if from != "immediately" && from != "next_billing_period" {
			return p.invalid("effective_from", "use immediately or next_billing_period")
		}
		if sub["status"] == "paused" {
			if action != "cancel" || from != "immediately" {
				return p.invalid("effective_from", "paused subscriptions may only be canceled immediately")
			}
		} else if s.end.Sub(now) <= 30*time.Minute {
			return p.invalid("effective_from", "cannot cancel or pause within 30 minutes of the next billing date")
		}
		resume := ""
		if v := q.Form["resume_at"]; v != nil {
			at, err := time.Parse(time.RFC3339, str(v))
			if err != nil || at.Unix() <= now.Unix() || from == "next_billing_period" && at.Unix() <= s.end.Unix() {
				return p.invalid("resume_at", "expected an RFC 3339 time after the pause")
			}
			if cont && !at.Before(s.end) {
				return p.invalid("on_resume", "cannot continue beyond the existing billing period")
			}
			resume = pdTime(at)
		}
		prev := s.continuePeriod
		s.continuePeriod = cont
		if from == "immediately" {
			if err := p.stopSub(s, action, resume, pdImmediate); err != nil {
				s.continuePeriod = prev
				return p.scheduleFailure()
			}
		} else {
			sub["scheduled_change"] = pdChange(action, pdTime(s.end), resume)
			sub["next_billed_at"] = nil
			p.updated(s)
		}
		return p.done(200, sub)
	}
}
