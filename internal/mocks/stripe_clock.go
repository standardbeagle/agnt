package mocks

import (
	"cmp"
	"fmt"
	"slices"
	"time"
)

// --- test clocks and the subscription schedule --------------------------
//
// A subscription's renewal, the end of its trial and the retries of a failed
// renewal are work for a later time, planned on the mock's schedule
// (clock.go). A subscription whose customer is on a test clock plans on that
// clock's timeline, which moves only when the clock is advanced
// (docs.stripe.com/billing/testing/test-clocks/api-advanced-usage). Any other
// subscription plans on the shared mock clock, which the advance_time event
// moves.

const clockKind = "test_helpers.test_clock"

// clockLag is how long an advance stays "advancing" before the clock's work
// runs. Stripe documents that advancing "takes a few seconds", and an app must
// wait for the ready event or poll the clock; the mock keeps it short.
const clockLag = 1500 * time.Millisecond

// Limits documented for test clocks: three customers per clock, three
// subscriptions per customer.
const (
	clockCustomers = 3
	clockSubs      = 3
)

// Smart Retries, as Stripe sets it up for new accounts: up to 8 retries
// within 2 weeks (docs.stripe.com/billing/revenue-recovery/smart-retries).
// Stripe picks the times with a model; the mock spaces them evenly.
const (
	smartRetries = 8
	smartWindow  = 14 * 86400
)

// hardDeclines can't be retried with the same payment method. Retries stay
// scheduled and count, but charge only once there is a new one (same page).
var hardDeclines = []string{"incorrect_number", "lost_card", "pickup_card", "stolen_card", "revocation_of_authorization",
	"revocation_of_all_authorizations", "authentication_required", "highest_risk_level", "transaction_not_allowed"}

// retrySettings is the account's retry schedule: Smart Retries, or a custom
// schedule of up to three retries, each some days after the one before, and
// what happens once they all fail.
type retrySettings struct {
	days    []int // nil: Smart Retries
	outcome string
}

// now is the time for the object being worked on: a test clock's frozen time
// while one is in use, the shared mock clock otherwise.
func (s *stripe) now() int64 {
	if s.at != 0 {
		return s.at
	}
	return s.srv.set.Now().Unix()
}

// lineOf is the timeline a customer's objects live on: its test clock's id,
// or "" for the shared clock.
func (s *stripe) lineOf(cus string) string {
	return str(dig(s.objs[cus], "test_clock"))
}

// on makes now the timeline's time until the returned func is called.
func (s *stripe) on(line string) func() {
	prev := s.at
	if c := s.objs[line]; line != "" && c != nil {
		s.at = toInt(c["frozen_time"])
	}
	return func() { s.at = prev }
}

// periodEnd is when the subscription's current period ends.
func periodEnd(sub object) int64 {
	var end int64
	for _, it := range asList(dig(sub, "items", "data")) {
		if e := toInt(asMap(it)["current_period_end"]); end == 0 || e < end {
			end = e
		}
	}
	return end
}

// planSub schedules what a subscription does next: its trial ending (and the
// warning three days before), or its renewal. A subscription plans one next
// step at a time; each step plans the one after it.
func (s *stripe) planSub(sub object) {
	id := str(sub["id"])
	switch sub["status"] {
	case "incomplete":
		inv := s.get(str(sub["latest_invoice"]), "invoice")
		if inv == nil || inv["billing_reason"] != "subscription_create" || sub["_planned"] == "expiry" {
			return
		}
		if s.scheduleFor(sub, toInt(sub["created"])+23*3600, "incomplete expires "+id, func() {
			if sub["status"] != "incomplete" {
				return
			}
			delete(sub, "_planned")
			sub["status"] = "incomplete_expired"
			if inv["status"] == "open" {
				s.voidInvoice(nil, inv)
			}
			s.emit("customer.subscription.updated", sub, object{"status": "incomplete"})
		}) {
			sub["_planned"] = "expiry"
		}
	case "trialing":
		end := toInt(sub["trial_end"])
		key := fmt.Sprintf("trial:%d", end)
		if sub["_planned"] == key {
			return
		}
		// customer.subscription.trial_will_end comes three days before, the
		// default notification window (docs.stripe.com/billing/testing).
		if warn := end - 3*86400; warn > s.now() {
			s.scheduleFor(sub, warn, "trial_will_end "+id, func() {
				if sub["status"] == "trialing" && toInt(sub["trial_end"]) == end {
					s.emit("customer.subscription.trial_will_end", sub, nil)
				}
			})
		}
		if s.scheduleFor(sub, end, "trial ends "+id, func() { s.trialEnds(sub, end) }) {
			sub["_planned"] = key
		}
	case "active", "past_due", "unpaid":
		end := periodEnd(sub)
		key := fmt.Sprintf("renew:%d", end)
		if end == 0 || sub["_planned"] == key {
			return
		}
		if s.scheduleFor(sub, end, "renewal "+id, func() {
			if periodEnd(sub) != end {
				return // moved on, ended, or replanned
			}
			delete(sub, "_planned")
			switch sub["status"] {
			case "active", "past_due", "unpaid":
				s.renewPeriod(sub, true)
			}
		}) {
			sub["_planned"] = key
		}
	}
}

// scheduleFor records the customer so its work can move intact to a test clock.
func (s *stripe) scheduleFor(o object, at int64, name string, f func()) bool {
	if !s.schedule(str(o["test_clock"]), at, name, f) {
		return false
	}
	jobs := s.srv.jobs
	jobs[len(jobs)-1].owner = str(o["customer"])
	return true
}

func (s *stripe) schedule(line string, at int64, name string, f func()) bool {
	srv := s.srv
	if line != "" {
		at = max(at, toInt(s.objs[line]["frozen_time"]))
	}
	if err := srv.plan(line, at, name, f); err != nil {
		msg := err.Error() + ": " + name + " was not scheduled"
		if srv.request != nil {
			srv.request.Note("%s", msg)
		} else {
			srv.set.mu.Lock()
			srv.scheduleWarnings = append(srv.scheduleWarnings, msg)
			if len(srv.scheduleWarnings) > maxCalls {
				srv.scheduleWarnings = srv.scheduleWarnings[1:]
			}
			srv.set.mu.Unlock()
			srv.set.record(&Call{At: time.Unix(s.now(), 0).UTC().Format(time.RFC3339), Service: srv.cfg.Name, Method: "SCHEDULE", Path: name, Status: 501, Notes: []string{msg}})
		}
		if w := srv.set.opts.Warn; w != nil {
			w(srv.cfg.Name, msg)
		}
		return false
	}
	return true
}

// trialEnds is the end of a trial. With a payment method the subscription
// starts its first paid period. Without one it does what its
// trial_settings.end_behavior.missing_payment_method says
// (docs.stripe.com/billing/subscriptions/trials/free-trials): cancel, pause, or
// create_invoice, which leaves it past_due with the invoice open.
func (s *stripe) trialEnds(sub object, end int64) {
	if sub["status"] != "trialing" || toInt(sub["trial_end"]) != end {
		return
	}
	delete(sub, "_planned")
	if sub["cancel_at_period_end"] == true {
		s.endSub(sub)
		return
	}
	if s.subPM(sub) == "" {
		switch dig(sub, "trial_settings", "end_behavior", "missing_payment_method") {
		case "cancel":
			s.endSub(sub)
			return
		case "pause":
			sub["status"] = "paused"
			s.emit("customer.subscription.paused", sub, nil)
			s.emit("customer.subscription.updated", sub, object{"status": "trialing"})
			return
		}
	}
	s.renewPeriod(sub, true)
}

// planFinalization collects a scheduled invoice using the payment method
// available when the draft window closes.
func (s *stripe) planFinalization(inv object) {
	at := toInt(inv["automatically_finalizes_at"])
	if !s.scheduleFor(inv, at, "finalize "+str(inv["id"]), func() {
		sub := s.get(str(inv["_sub"]), "subscription")
		if sub == nil || inv["status"] != "draft" || inv["automatically_finalizes_at"] != at {
			return
		}
		if inv["auto_advance"] != true || sub["status"] != "active" && sub["status"] != "past_due" {
			inv["automatically_finalizes_at"] = nil
			return
		}
		s.finalize(inv)
		s.autoPay(inv)
	}) {
		inv["automatically_finalizes_at"], inv["_unscheduled"] = nil, true
	} else {
		delete(inv, "_unscheduled")
	}
}

// dunning plans what follows a failed renewal payment: the next retry on the
// account's schedule. It reports true when none is left, and the account's
// outcome is due. attempt_count already counts the failure.
func (s *stripe) dunning(inv, pi object) (exhausted bool) {
	sub := s.objs[str(inv["_sub"])]
	if sub == nil {
		return false
	}
	now := s.now()
	if inv["_first_fail"] == nil {
		inv["_first_fail"] = now
	}
	if code := str(dig(pi, "last_payment_error", "decline_code")); slices.Contains(hardDeclines, code) || slices.Contains(hardDeclines, str(dig(pi, "last_payment_error", "code"))) {
		// The refusal has already cleared the intent's payment_method; the
		// error names the one that was declined.
		inv["_hard_pm"] = str(dig(pi, "last_payment_error", "payment_method", "id"))
	}
	n := int(toInt(inv["attempt_count"])) // failed attempts so far, the first included
	var next int64
	if r := s.retry; r.days == nil {
		if n <= smartRetries {
			next = toInt(inv["_first_fail"]) + int64(n)*smartWindow/smartRetries
			if next <= now {
				next = now + smartWindow/smartRetries
			}
		}
	} else if n <= len(r.days) {
		next = now + int64(max(1, r.days[n-1]))*86400
	}
	if next == 0 {
		inv["next_payment_attempt"] = nil
		return true
	}
	inv["next_payment_attempt"] = next
	if !s.planRetry(inv) {
		inv["next_payment_attempt"], inv["_unscheduled"] = nil, true
	} else {
		delete(inv, "_unscheduled")
	}
	return false
}

func (s *stripe) planRetry(inv object) bool {
	next := toInt(inv["next_payment_attempt"])
	invID := str(inv["id"])
	return s.scheduleFor(inv, next, "retry "+invID, func() {
		sub := s.get(str(inv["_sub"]), "subscription")
		if sub == nil || sub["status"] != "past_due" || inv["status"] != "open" || toInt(inv["next_payment_attempt"]) != next {
			return
		}
		pm := s.invoicePM(inv)
		if pm == "" || pm == str(inv["_hard_pm"]) {
			// After a hard decline the retry counts and charges nothing until
			// there is a new payment method.
			inv["attempt_count"] = toInt(inv["attempt_count"]) + 1
			done := s.dunning(inv, object{})
			s.emit("invoice.updated", inv, object{"attempt_count": toInt(inv["attempt_count"]) - 1})
			if done {
				s.exhausted(sub)
			}
			return
		}
		s.autoPay(inv)
	})
}

// exhausted is the account's outcome once every retry has failed.
func (s *stripe) exhausted(sub object) {
	if out := s.retry.outcome; out != "past_due" && sub["status"] == "past_due" {
		s.giveUp(sub, out)
	}
}

// --- the test clock API ------------------------------------------------

func (s *stripe) newClock(frozen int64, name string) object {
	now := s.srv.set.Now().Unix()
	return s.keep(object{"id": s.id("clock_"), "object": clockKind, "created": now, "deletes_after": now + 30*86400, "frozen_time": frozen,
		"livemode": false, "name": orNil(name), "status": "ready", "status_details": object{}})
}

func (s *stripe) createClock(q *Req) Reply {
	frozen, ok, bad := s.whole(q, "frozen_time")
	if bad != nil {
		return *bad
	}
	if !ok {
		return s.missing("frozen_time")
	}
	if frozen <= 0 {
		return s.err(400, "invalid_request_error", "", "frozen_time", "frozen_time must be positive.")
	}
	var cus object
	if id := s.text(q, "customer"); id != "" {
		cus = s.get(id, "customer")
		if cus == nil {
			return s.noSuch("customer", id, "customer")
		}
		if cus["test_clock"] != nil {
			return s.err(400, "invalid_request_error", "", "customer", "This customer is already attached to a test clock.")
		}
		// An existing customer's clock can't start in the past, and the
		// customer must be within the subscription limit (same page).
		if frozen < s.srv.set.Now().Unix() {
			return s.err(400, "invalid_request_error", "", "frozen_time", "A test clock for an existing customer can't start in the past.")
		}
		if len(s.subsOf(id)) > clockSubs {
			return s.err(400, "invalid_request_error", "", "customer", clockSubLimit())
		}
	}
	c := s.newClock(frozen, s.text(q, "name"))
	defer s.on(str(c["id"]))()
	s.emit("test_helpers.test_clock.created", c, nil)
	if cus != nil {
		cus["test_clock"] = c["id"]
		for _, oid := range s.order {
			o := s.objs[oid]
			if o["customer"] == cus["id"] && (o["object"] == "subscription" || o["object"] == "invoice") {
				o["test_clock"] = c["id"]
			}
		}
		// Move the jobs themselves, preserving deadline order even when
		// several overdue jobs now share the same frozen time.
		srv := s.srv
		var moved []*job
		for _, j := range srv.jobs {
			if j.line == "" && j.owner == str(cus["id"]) {
				moved = append(moved, j)
			}
		}
		slices.SortStableFunc(moved, func(a, b *job) int { return cmp.Compare(a.at, b.at) })
		for _, j := range moved {
			srv.jobSeq++
			j.line, j.at, j.seq = str(c["id"]), max(frozen, j.at), srv.jobSeq
		}
	}
	return s.done(q, c)
}

// subsOf is a customer's subscriptions.
func (s *stripe) subsOf(cus string) []object {
	var out []object
	for _, id := range s.order {
		if sub := s.get(id, "subscription"); sub != nil && sub["customer"] == cus {
			out = append(out, sub)
		}
	}
	return out
}

// clockCustomer checks a customer can join a clock, before it is made.
func (s *stripe) clockCustomer(q *Req) (object, *Reply) {
	id := s.text(q, "test_clock")
	if id == "" {
		return nil, nil
	}
	c := s.get(id, clockKind)
	if c == nil {
		r := s.noSuch("test_clock", id, "test_clock")
		return nil, &r
	}
	n := 0
	for _, oid := range s.order {
		if o := s.get(oid, "customer"); o != nil && o["test_clock"] == id {
			n++
		}
	}
	if n >= clockCustomers {
		r := s.err(400, "invalid_request_error", "", "test_clock", fmt.Sprintf("A test clock can have at most %d customers.", clockCustomers))
		return nil, &r
	}
	return c, nil
}

// advanceLimit is how far a clock may move in one advance: two intervals of
// its shortest subscription, or two years with none (the API reference;
// Stripe's guide says six years for a clock without subscriptions, and the
// mock keeps to the reference).
func (s *stripe) advanceLimit(c object) (int64, string) {
	frozen := toInt(c["frozen_time"])
	limit, why := time.Unix(frozen, 0).UTC().AddDate(2, 0, 0).Unix(), "two years, as the clock has no subscriptions"
	found := false
	for _, id := range s.order {
		sub := s.get(id, "subscription")
		if sub == nil || sub["test_clock"] != c["id"] || sub["status"] == "canceled" || sub["status"] == "incomplete_expired" {
			continue
		}
		for _, it := range asList(dig(sub, "items", "data")) {
			rec := asMap(dig(it, "price", "recurring"))
			if rec == nil {
				continue
			}
			if l := periodAt(frozen, rec, 2); !found || l < limit {
				limit, found = l, true
				why = fmt.Sprintf("two intervals of the shortest subscription on the clock (%v %v)", rec["interval_count"], rec["interval"])
			}
		}
	}
	return limit, why
}

func (s *stripe) advanceClock(q *Req) Reply {
	id := q.Path["test_clock"]
	c := s.get(id, clockKind)
	if c == nil {
		return s.noSuch("test_clock", id, "")
	}
	to, ok, bad := s.whole(q, "frozen_time")
	if bad != nil {
		return *bad
	}
	if !ok {
		return s.missing("frozen_time")
	}
	if c["status"] == "internal_failure" {
		return s.Fail(q, FailUnsupported, 501, "agnt mock: this test clock stopped at the scheduled job limit")
	}
	if c["status"] != "ready" {
		return s.err(400, "invalid_request_error", "", "", "agnt mock: the test clock is still advancing. Wait for test_helpers.test_clock.ready, or poll the clock until its status is ready")
	}
	if to <= toInt(c["frozen_time"]) {
		return s.err(400, "invalid_request_error", "", "frozen_time", "The test clock's frozen_time can only move forward: frozen_time must be after "+fmt.Sprint(c["frozen_time"])+".")
	}
	if limit, why := s.advanceLimit(c); to > limit {
		return s.err(400, "invalid_request_error", "", "frozen_time", fmt.Sprintf("frozen_time can be at most %d: %s.", limit, why))
	}
	c["status"], c["status_details"] = "advancing", object{"advancing": object{"target_frozen_time": to}}
	defer s.on(str(c["id"]))()
	s.emit("test_helpers.test_clock.advancing", c, nil)
	srv, gen := s.srv, s.srv.gen
	time.AfterFunc(clockLag, func() {
		srv.mu.Lock()
		defer srv.mu.Unlock()
		if srv.shut || srv.gen != gen || s.objs[id] == nil {
			return
		}
		s.runClock(c, to)
	})
	return s.done(q, c)
}

// runClock runs jobs in time order, stopping at the last completed job if
// the cap is reached. The caller holds the service's lock.
func (s *stripe) runClock(c object, to int64) {
	line := str(c["id"])
	defer s.on(line)()
	_, stopped := s.srv.runDue(line, to, func(at int64) {
		s.at = at
		c["frozen_time"] = at
	})
	if stopped {
		c["status"], c["status_details"] = "internal_failure", object{}
		s.emit("test_helpers.test_clock.internal_failure", c, nil)
		return
	}
	s.at = to
	c["frozen_time"], c["status"], c["status_details"] = to, "ready", object{}
	s.emit("test_helpers.test_clock.ready", c, nil)
}

func (s *stripe) deleteClock(q *Req) Reply {
	id := q.Path["test_clock"]
	c := s.get(id, clockKind)
	if c == nil {
		return s.noSuch("test_clock", id, "")
	}
	// Deleting the clock deletes its customers and their subscriptions
	// (same page). Nothing more is sent for them.
	customers := map[string]bool{}
	for _, oid := range s.order {
		if o := s.get(oid, "customer"); o != nil && o["test_clock"] == id {
			customers[oid] = true
		}
	}
	for _, oid := range s.order {
		o := s.objs[oid]
		if o != nil && (o["test_clock"] == id || customers[str(o["customer"])]) {
			delete(s.objs, oid)
		}
	}
	s.srv.dropLine(id)
	defer s.on(str(c["id"]))()
	delete(s.objs, id)
	s.emit("test_helpers.test_clock.deleted", c, nil)
	return s.done(q, object{"id": id, "object": clockKind, "deleted": true})
}

// retrySettingsEvent is the retry_settings event: the account's retry
// schedule and what happens when the retries run out.
func (s *stripe) retrySettingsEvent(params map[string]any) (any, error) {
	r := retrySettings{outcome: "cancel"}
	if o := str(params["outcome"]); o != "" {
		if o != "cancel" && o != "unpaid" && o != "past_due" {
			return nil, fmt.Errorf("outcome is cancel, unpaid or past_due (what the account does when the retries run out), not %q", o)
		}
		r.outcome = o
	}
	if v, ok := params["days"]; ok && v != nil {
		l, ok := v.([]any)
		if !ok || len(l) < 1 || len(l) > 3 {
			return nil, fmt.Errorf("days is a custom schedule of one to three retries, each a whole number of days after the one before (for example [3, 5, 7]); leave it out for Smart Retries")
		}
		for _, x := range l {
			d, ok := x.(float64)
			if !ok || d < 1 || d > 60 || d != float64(int(d)) {
				return nil, fmt.Errorf("each retry is a whole number of days from 1 to 60, not %v", x)
			}
			r.days = append(r.days, int(d))
		}
	}
	s.retry = r
	sched := "Smart Retries: up to 8 retries within 2 weeks (the mock spaces them evenly; Stripe picks the times)"
	if r.days != nil {
		sched = fmt.Sprintf("custom: retries %v days after the attempt before", r.days)
	}
	return map[string]any{"schedule": sched, "outcome": r.outcome}, nil
}
