package mocks

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

func init() {
	playbooks = append(playbooks,
		playbook{PlaybookInfo{"subscription-webhooks-replayed", "Duplicate renewal and late subscription update", "Replay a completed renewal, then deliver an older active update after cancellation.", []string{"payments", "webhook", "subscribe"}, "paddle"}, paddleReplay},
		playbook{PlaybookInfo{"pause-resume", "Pause and restart billing", "Pause immediately, cross a renewal date and resume with a new paid period.", []string{"payments", "webhook", "subscribe", "pause", "resume"}, "paddle"}, paddlePause},
		playbook{PlaybookInfo{"cancel-at-period-end", "Cancellation at the end of the paid period", "Schedule cancellation and check access before and after it takes effect.", []string{"payments", "webhook", "subscribe", "cancel"}, "paddle"}, paddleCancel},
		playbook{PlaybookInfo{"dunning-canceled", "Dunning ends in cancellation", "The renewal and every retry fail. The account stays past due until Paddle cancels the subscription.", []string{"payments", "webhook", "subscribe"}, "paddle"}, func(r *Run) error { return paddleRenewal(r, true) }},
		playbook{PlaybookInfo{"upgrade-prorated", "A customer upgrades halfway through a period", "Call upgrade and compare account.total with Paddle's charge for the change.", []string{"payments", "webhook", "subscribe"}, "paddle"}, paddleUpgrade},
		playbook{PlaybookInfo{"tax-total", "Tax added and tax included", "Compare order.total with Paddle's grand total on two purchases using agnt's 20% test rate.", []string{"payments", "webhook", "checkout", "order"}, "paddle"}, paddleTaxTotal})
}

// Keep only the subscription ID and period outside the server lock.
type paddlePlan struct {
	id         string
	start, end time.Time
}

func (r *Run) paddleSubscribe(number string) (*paddlePlan, map[string]string, error) {
	pd := r.pay.paddle()
	var from int
	r.pay.with(func() { from = len(pd.order) })
	a := r.ask(r.app.Subscribe, nil)
	r.step("the customer subscribes: %s", a)
	if !a.ok() {
		return nil, nil, fmt.Errorf("subscribe failed: %s", a)
	}
	var plan *paddlePlan
	card, ok := paddleCardFor(number)
	if !ok {
		return nil, nil, fmt.Errorf("unknown Paddle test card")
	}
	var matches int
	r.pay.with(func() {
		var t object
		for _, id := range pd.order[from:] {
			candidate := pd.ents[id]
			if strings.HasPrefix(id, "txn_") && candidate["origin"] == "api" && len(pdRecurring(asList(candidate["items"]))) > 0 {
				matches++
				t = candidate
			}
		}
		if matches == 1 && pd.payable(t) && pd.pay(t, card, "customer@example.com") == payDone {
			subID := str(t["subscription_id"])
			if s := pd.subs[subID]; s != nil && s.data["status"] == "active" {
				plan = &paddlePlan{subID, s.start, s.end}
			}
		}
	})
	if matches != 1 {
		return nil, nil, fmt.Errorf("subscribe must create exactly one recurring Paddle transaction, found %d", matches)
	}
	if plan == nil {
		return nil, nil, fmt.Errorf("subscribe did not produce a payable recurring transaction that started an active Paddle subscription")
	}
	r.step("the customer pays with Paddle's %s test card", card.label)
	vars := map[string]string{"account": str(dig(a.body, strings.Split(orDefault(r.app.AccountID, "id"), ".")...))}
	r.tookAll(r.flush())
	got := r.until(r.app.Account, vars, "active")
	if !r.check("The subscription starts active", got == "active", got, "The customer paid and has no access.") {
		return nil, vars, nil
	}
	return plan, vars, nil
}

func (r *Run) paddleStatus(vars map[string]string, want, name, why string) bool {
	if len(r.app.Account.Values[want]) == 0 {
		r.skip(name, "Set account.values."+want+" in "+AppFile+".")
		return false
	}
	got := r.until(r.app.Account, vars, want)
	return r.check(name, got == want, got, why)
}

func paddleRenewal(r *Run, cancel bool) error {
	plan, vars, err := r.paddleSubscribe("4000002760003184")
	if err != nil || plan == nil {
		return err
	}
	failed := "Nothing is granted for a failed renewal"
	if cancel {
		failed = "Nothing is granted during failed retries"
	}
	before, known := r.periods(vars, failed)
	if err := r.pass(plan.end.Sub(r.set.Now()), "the renewal is declined"); err != nil {
		return err
	}
	pd := r.pay.paddle()
	var tid string
	var window time.Duration
	r.pay.with(func() {
		s := pd.subs[plan.id]
		due := pd.overdue(s)
		if s.data["status"] != "past_due" || len(due) != 1 || due[0]["origin"] != "subscription_recurring" {
			return
		}
		attempts := asList(due[0]["payments"])
		if len(attempts) == 1 && dig(attempts[0], "error_code") == "declined" {
			tid = str(due[0]["id"])
			window = min(30*24*time.Hour, s.end.Sub(s.start)-24*time.Hour)
		}
	})
	if tid == "" {
		return fmt.Errorf("agnt mock: expected one past due Paddle renewal")
	}
	if cancel {
		if window <= 24*time.Hour {
			return fmt.Errorf("use a longer billing cycle to observe retries before cancellation")
		}
		if err := r.pass(min(3*24*time.Hour, window/2), "the card still declines during dunning"); err != nil {
			return err
		}
		var overdue bool
		r.pay.with(func() {
			overdue = pd.ents[plan.id]["status"] == "past_due" && len(asList(pd.ents[tid]["payments"])) > 1
		})
		if !overdue {
			return fmt.Errorf("agnt mock: expected past_due after a retry")
		}
		r.paddleStatus(vars, "past_due", "The subscription stays past due during dunning", "Keep access while Paddle retries the payment.")
		r.paddleAccess(vars, true, "The app keeps access while past due")
		r.unchangedPeriods(vars, "A failed retry grants no provisional period", before, known)
		if err := r.pass(plan.end.Add(window).Sub(r.set.Now()), "every retry fails and dunning ends"); err != nil {
			return err
		}
		r.pay.with(func() {
			if pd.ents[plan.id]["status"] != "canceled" || pd.ents[tid]["status"] != "past_due" {
				err = fmt.Errorf("agnt mock: expected cancellation with an unpaid renewal")
			}
			for _, attempt := range asList(pd.ents[tid]["payments"]) {
				if dig(attempt, "status") != "error" {
					err = fmt.Errorf("agnt mock: expected every attempt to fail")
				}
			}
		})
		if err != nil {
			return err
		}
		r.paddleStatus(vars, "canceled", "The app shows the cancellation after dunning", "Paddle canceled the subscription after the last failed retry.")
		r.paddleAccess(vars, false, "The app removes access when the subscription is canceled")
		if known {
			r.unchangedPeriods(vars, failed, before, true)
		}
		return nil
	}
	dueSeen := r.paddleStatus(vars, "past_due", "The app shows the failed renewal", "The customer needs to update their card.")
	if known {
		r.unchangedPeriods(vars, failed, before, true)
	}
	r.pay.with(func() {
		reply := pd.paymentTxn(&Req{Path: map[string]string{"subscription_id": plan.id}})
		t := pd.ents[tid]
		card, _ := paddleCardFor(cardGood)
		if dig(reply.Body, "data", "id") != tid || !pd.payable(t) || pd.pay(t, card, "") != payDone {
			err = fmt.Errorf("agnt mock: expected the overdue payment update transaction")
			return
		}
		attempts := asList(t["payments"])
		if pd.ents[plan.id]["status"] != "active" || t["status"] != "completed" || len(attempts) != 2 || dig(attempts[0], "status") != "captured" || dig(attempts[1], "status") != "error" {
			err = fmt.Errorf("agnt mock: expected one decline and one capture on %s and an active subscription", tid)
		}
	})
	if err != nil {
		return err
	}
	r.step("the customer pays the update-payment-method transaction with a working card")
	r.tookAll(r.flush())
	r.paddleRecovered(vars, dueSeen, "The subscription is active after the payment is recovered")
	const recovered = "The recovered period is granted once"
	if !known {
		r.skip(recovered, "The initial period count is unavailable.")
	} else if n, ok := r.periods(vars, recovered); ok {
		r.check(recovered, n == before+1, fmt.Sprintf("%d periods before, %d after", before, n), "Grant one period per transaction ID even when both transaction.paid and transaction.completed arrive.")
		before = n
	}
	return r.paddleAutomatic(plan, vars, before, known)
}

func (r *Run) paddleRecovered(vars map[string]string, dueSeen bool, name string) {
	if len(r.app.Account.Values["past_due"]) == 0 {
		r.skip(name, "Set account.values.past_due to observe recovery.")
		return
	}
	got := r.until(r.app.Account, vars, "active")
	r.check(name, dueSeen && got == "active", fmt.Sprintf("observed past_due %t, then %s", dueSeen, got), "Show past_due before restoring active status.")
}

func paddleUpgrade(r *Run) error {
	const periods = "The upgrade grants no extra paid period"
	const shown = "The app shows the upgraded plan"
	const request = "The upgrade request succeeds"
	const higher = "Paddle has a higher-priced plan"
	const positive = "The prorated charge is positive"
	const once = "The upgrade is charged once"
	const amount = "The app records Paddle's prorated amount"
	plan, vars, err := r.paddleSubscribe(cardGood)
	if err != nil || plan == nil {
		return err
	}
	if r.app.Upgrade == nil {
		for _, name := range []string{request, higher, once, positive, amount, periods, shown} {
			r.skip(name, "Set upgrade in "+AppFile+" to the request that moves the account to its higher plan.")
		}
		return nil
	}
	if err := r.pass(plan.start.Add(plan.end.Sub(plan.start)/2).Sub(r.set.Now()), "half the billing period passes"); err != nil {
		return err
	}
	pd := r.pay.paddle()
	var before, after object
	var from int
	r.pay.with(func() {
		before = asMap(clone(pd.subs[plan.id].data))
		from = len(pd.order)
	})
	initial, known := r.periods(vars, periods)
	a := r.ask(r.app.Upgrade, vars)
	r.step("the customer upgrades: %s", a)
	r.tookAll(r.flush())
	if !r.check(request, a.ok() && a.status < 300, a.String(), "The upgrade request must return 2xx.") {
		return nil
	}
	var mode string
	r.pay.with(func() {
		mode = pd.subs[plan.id].updateMode
		after = asMap(clone(pd.subs[plan.id].data))
	})
	prices := pdHigherPrices(before, after)
	if !r.check(higher, len(prices) > 0, mode, "Replace the plan with a higher-priced recurring item.") {
		return nil
	}
	st := r.app.Account
	if st.Plan == "" {
		r.skip(shown, "Set account.plan to the plan or price ID field.")
	} else {
		reading := *st
		reading.Field = st.Plan
		reading.Values = map[string][]string{"upgraded": append(prices, st.Values["upgraded"]...)}
		got := r.until(&reading, vars, "upgraded")
		r.check(shown, got == "upgraded", got, "Update the account to the new Paddle price or a mapped upgraded plan.")
	}
	if known {
		r.unchangedPeriods(vars, periods, initial, true)
	}
	deferred := strings.HasSuffix(mode, "_next_billing_period")
	if deferred {
		if err := r.pass(plan.end.Sub(r.set.Now()), "the upgrade is billed at renewal"); err != nil {
			return err
		}
	}
	count := 0
	var total, grand int64
	r.pay.with(func() {
		for _, id := range pd.order[from:] {
			t := pd.ents[id]
			if t["subscription_id"] != plan.id || t["status"] != "completed" {
				continue
			}
			switch t["origin"] {
			case "subscription_update":
				count++
				total = pdAmount(dig(t, "details", "totals", "grand_total"))
				grand = total
			case "subscription_recurring":
				if deferred {
					count++
					grand = pdAmount(dig(t, "details", "totals", "grand_total"))
					// The new plan's regular price is due anyway. Only deferred
					// proration lines add to the renewal.
					for _, line := range asList(dig(t, "details", "line_items")) {
						if dig(line, "proration") != nil {
							total += pdAmount(dig(line, "totals", "total"))
						}
					}
				}
			}
		}
	})
	if !r.check(once, count == 1, fmt.Sprintf("%d completed transactions (%s)", count, mode), "One upgrade should produce one charge.") {
		r.skip(amount, "No unique upgrade charge to compare.")
		return nil
	}
	r.check(positive, strings.HasPrefix(mode, "prorated_") && grand > 0 && total > 0, fmt.Sprintf("%s, grand total %d, change %d", mode, grand, total), "Use prorated billing and collect a positive amount for the upgrade.")
	r.paddleTotal(r.app.Account, vars, "account", amount, total)
	return nil
}

func (r *Run) paddleTotal(st *appState, vars map[string]string, field, name string, want int64) {
	if st.Total == "" {
		r.skip(name, "Set "+field+".total in "+AppFile+" to the recorded amount in minor units.")
		return
	}
	end := time.Now().Add(time.Duration(r.app.WaitSeconds) * time.Second)
	got, why := r.readCount(st, vars, st.Total)
	for (why != "" || got != want) && time.Now().Before(end) && r.ctx.Err() == nil {
		r.sleep(150 * time.Millisecond)
		got, why = r.readCount(st, vars, st.Total)
	}
	if why != "" {
		r.skip(name, why)
		return
	}
	r.check(name, got == want, fmt.Sprintf("app %d, Paddle %d", got, want), "Record the amount from Paddle's completed transaction.")
}

func (r *Run) paddleAccess(vars map[string]string, want bool, name string) {
	st := r.app.Account
	if st.Access == "" {
		r.skip(name, "Set account.access in "+AppFile+" to the boolean for paid features.")
		return
	}
	end := time.Now().Add(time.Duration(r.app.WaitSeconds) * time.Second)
	for {
		a := r.ask(&st.appRequest, vars)
		got := dig(a.body, strings.Split(st.Access, ".")...)
		ok := a.ok() && got == want
		if ok || time.Now().After(end) || r.ctx.Err() != nil {
			r.check(name, ok, fmt.Sprintf("%s = %v", st.Access, got), "Check paid features separately from subscription status.")
			return
		}
		r.sleep(150 * time.Millisecond)
	}
}

func paddleCancel(r *Run) error {
	plan, vars, err := r.paddleSubscribe(cardGood)
	if err != nil || plan == nil {
		return err
	}
	a := r.ask(r.app.Cancel, vars)
	r.step("the customer requests cancellation: %s", a)
	r.tookAll(r.flush())
	pd := r.pay.paddle()
	var scheduled bool
	r.pay.with(func() {
		sub := pd.subs[plan.id].data
		scheduled = sub["status"] == "active" && dig(sub, "scheduled_change", "action") == "cancel" && dig(sub, "scheduled_change", "effective_at") == pdTime(plan.end)
	})
	if !r.check("Paddle schedules cancellation at period end", a.ok() && scheduled, a.String(), "Request cancellation for the next billing period.") {
		return nil
	}
	r.quiet()
	const keep = "The app keeps access until the cancellation takes effect"
	got, a := r.state(r.app.Account, vars)
	access := r.app.Account.Access
	enabled := dig(a.body, strings.Split(access, ".")...)
	r.check(keep, got == "active" && (access == "" || enabled == true), fmt.Sprintf("status %s, access %v", got, enabled), "Keep the account active for the rest of the paid period.")
	if err := r.pass(plan.end.Add(time.Second).Sub(r.set.Now()), "the scheduled cancellation takes effect"); err != nil {
		return err
	}
	r.paddleStatus(vars, "canceled", "The app shows the subscription canceled", "Apply the cancellation when Paddle sends subscription.canceled.")
	r.paddleAccess(vars, false, "The app removes access")
	return nil
}

// After checkout recovery, fail a separate renewal and fix the existing
// method before day one's automatic retry. No checkout pays this invoice.
func (r *Run) paddleAutomatic(plan *paddlePlan, vars map[string]string, before int64, known bool) error {
	pd := r.pay.paddle()
	var end time.Time
	var err error
	r.pay.with(func() {
		end = pd.subs[plan.id].end
		err = pd.setSubCard(plan.id, paddleDeclinedCard)
	})
	if err != nil {
		return err
	}
	if err = r.pass(end.Sub(r.set.Now()), "the next renewal fails on the existing method"); err != nil {
		return err
	}
	dueSeen := r.paddleStatus(vars, "past_due", "The app shows the second failed renewal", "Show past_due before the automatic retry.")
	var tid string
	r.pay.with(func() {
		sub := pd.subs[plan.id]
		due := pd.overdue(sub)
		if len(due) != 1 || sub.data["status"] != "past_due" {
			err = fmt.Errorf("expected one overdue renewal before automatic retry")
			return
		}
		tid = str(due[0]["id"])
		end = sub.end
		err = pd.setSubCard(plan.id, cardGood)
	})
	if err != nil {
		return err
	}
	if err = r.pass(24*time.Hour, "the existing method works on Paddle's scheduled retry"); err != nil {
		return err
	}
	r.pay.with(func() {
		t := pd.ents[tid]
		attempts := asList(t["payments"])
		if pd.subs[plan.id].data["status"] != "active" || t["status"] != "completed" || len(attempts) != 2 || dig(attempts[0], "status") != "captured" {
			err = fmt.Errorf("expected automatic recovery of %s", tid)
		}
	})
	if err != nil {
		return err
	}
	r.paddleRecovered(vars, dueSeen, "The subscription is active after automatic retry")
	check := func(name string) {
		want := before + 1
		if !known {
			r.skip(name, "The initial period count is unavailable.")
			return
		}
		if n, ok := r.periods(vars, name); ok {
			r.check(name, n == want, fmt.Sprintf("%d periods, expected %d", n, want), "Grant exactly one period for each paid renewal.")
			before = n
		}
	}
	check("The automatic retry grants one period")
	if err = r.pass(end.Sub(r.set.Now()), "the following renewal succeeds on the first attempt"); err != nil {
		return err
	}
	r.pay.with(func() {
		sub := pd.subs[plan.id]
		if !sub.start.Equal(end) || sub.data["status"] != "active" || len(pd.overdue(sub)) != 0 {
			err = fmt.Errorf("expected a successful renewal after automatic recovery")
		}
	})
	if err != nil {
		return err
	}
	check("The next renewal grants one more period")
	return nil
}

func pdHigherPrices(before, after object) []string {
	prices := func(sub object) (map[string]int64, int64) {
		amounts := map[string]int64{}
		var total int64
		for _, it := range asList(sub["items"]) {
			amount := pdAmount(dig(it, "price", "unit_price", "amount"))
			amounts[str(dig(it, "price", "id"))] = amount
			total += amount * toInt(dig(it, "quantity"))
		}
		return amounts, total
	}
	old, a := prices(before)
	next, b := prices(after)
	if b <= a {
		return nil
	}
	var higher []string
	for id, n := range next {
		if _, exists := old[id]; exists {
			continue
		}
		for prev, m := range old {
			if _, kept := next[prev]; !kept && n > m {
				higher = append(higher, id)
				break
			}
		}
	}
	return higher
}

// Hold back the renewal's subscription.updated so the stale event has a
// genuine earlier occurred_at and an event_id the app hasn't seen.
func paddleReplay(r *Run) error {
	plan, vars, err := r.paddleSubscribe(cardGood)
	if err != nil || plan == nil {
		return err
	}
	const repeated = "A redelivered renewal grants no extra period"
	before, known := r.periods(vars, repeated)
	r.step("advance to the first renewal and hold its subscription update")
	if _, _, _, err = r.set.moveClock(plan.end.Sub(r.set.Now())); err != nil {
		return err
	}
	var completed, stale *Event
	var deliver []*Event
	for _, e := range r.set.hooks.take() {
		if e.Service == r.pay.srv.cfg.Name {
			var payload object
			if err := json.Unmarshal(e.Body, &payload); err != nil {
				return err
			}
			data := asMap(payload["data"])
			if e.Type == "subscription.updated" && data["id"] == plan.id && data["status"] == "active" {
				stale = e
				continue
			}
			if e.Type == "transaction.completed" && data["subscription_id"] == plan.id && data["origin"] == "subscription_recurring" {
				completed = e
			}
		}
		deliver = append(deliver, e)
	}
	if completed == nil || stale == nil {
		return fmt.Errorf("expected renewal completion and active subscription update")
	}
	r.tookAll(r.deliver(deliver))
	r.quiet()
	var paid int64
	if known {
		paid, known = r.periods(vars, repeated)
	}
	r.step("redeliver the renewal with the same event ID")
	r.tookAll(r.deliver([]*Event{completed}))
	r.quiet()
	if known {
		if n, ok := r.periods(vars, repeated); ok {
			r.check(repeated, paid == before+1 && n == paid, fmt.Sprintf("periods before %d, paid %d, replayed %d", before, paid, n), "Grant one period for the renewal and ignore its duplicate.")
		}
	}
	pd := r.pay.paddle()
	r.pay.with(func() {
		err = pd.stopSub(pd.subs[plan.id], "cancel", "", pdImmediate)
	})
	if err != nil {
		return err
	}
	r.tookAll(r.flush())
	const name = "An older subscription event doesn't undo the cancellation"
	var canceled string
	if len(r.app.Account.Values["canceled"]) != 0 {
		canceled = r.until(r.app.Account, vars, "canceled")
	}
	r.step("deliver the earlier active subscription update after cancellation")
	r.tookAll(r.deliver([]*Event{stale}))
	if canceled == "" {
		r.skip(name, "Set account.values.canceled.")
		return nil
	}
	r.quiet()
	got, _ := r.state(r.app.Account, vars)
	r.check(name, canceled == "canceled" && got == "canceled", canceled+" then "+got, "Store and check the occurred_at date before applying a subscription update.")
	return nil
}

func paddlePause(r *Run) error {
	plan, vars, err := r.paddleSubscribe(cardGood)
	if err != nil || plan == nil {
		return err
	}
	const unchanged = "Paid periods stay unchanged while paused"
	before, known := r.periods(vars, unchanged)
	pd := r.pay.paddle()
	var from int
	r.pay.with(func() { from = len(pd.order) })
	a := r.ask(r.app.Pause, vars)
	r.step("pause immediately: %s", a)
	r.tookAll(r.flush())
	var immediate bool
	r.pay.with(func() { immediate = pd.subs[plan.id].data["status"] == "paused" })
	r.paddleStatus(vars, "paused", "The app shows the subscription paused", "Show paused after an immediate pause.")
	r.paddleAccess(vars, false, "The app removes access while paused")
	if err = r.pass(plan.end.Add(time.Second).Sub(r.set.Now()), "the original renewal date passes"); err != nil {
		return err
	}
	var paused bool
	r.pay.with(func() {
		paused = pd.subs[plan.id].data["status"] == "paused"
		for _, id := range pd.order[from:] {
			if t := pd.ents[id]; t["subscription_id"] == plan.id && t["origin"] == "subscription_recurring" {
				paused = false
			}
		}
		from = len(pd.order)
	})
	if !r.check("No renewal is billed while paused", immediate && paused && a.ok() && a.status < 300, fmt.Sprintf("%s, paused immediately %t, stayed unbilled %t", a, immediate, paused), "Pause immediately and leave the subscription paused through the billing date.") {
		return nil
	}
	if known {
		if n, ok := r.periods(vars, unchanged); ok {
			r.check(unchanged, n == before, fmt.Sprintf("periods %d to %d", before, n), "Grant no period while paused.")
			before = n
		} else {
			known = false
		}
	}
	a = r.ask(r.app.Resume, vars)
	r.step("resume with a new billing period: %s", a)
	r.tookAll(r.flush())
	r.paddleStatus(vars, "active", "The app shows the subscription active again", "Show active after resuming.")
	r.paddleAccess(vars, true, "The app restores access after resume")
	charges := 0
	r.pay.with(func() {
		for _, id := range pd.order[from:] {
			if t := pd.ents[id]; t["subscription_id"] == plan.id && t["origin"] == "subscription_recurring" && t["status"] == "completed" {
				charges++
			}
		}
	})
	const once = "The resume charge grants exactly one period"
	if !known {
		r.skip(once, "The initial period count is unavailable.")
	} else if n, ok := r.periods(vars, once); ok {
		r.check(once, a.ok() && a.status < 300 && charges == 1 && n == before+1, fmt.Sprintf("%d charges, periods %d to %d", charges, before, n), "Start a new billing period and grant it once.")
	}
	return nil
}
