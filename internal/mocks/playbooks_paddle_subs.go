package mocks

import (
	"fmt"
	"strings"
	"time"
)

func init() {
	playbooks = append(playbooks,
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
	r.pay.with(func() {
		for i := len(pd.order) - 1; i >= from; i-- {
			id := pd.order[i]
			t := pd.ents[id]
			if !strings.HasPrefix(id, "txn_") || t["origin"] != "api" || len(pdRecurring(asList(t["items"]))) == 0 {
				continue
			}
			if pd.payable(t) && pd.pay(t, card, "customer@example.com") == payDone {
				subID := str(t["subscription_id"])
				if s := pd.subs[subID]; s != nil && s.data["status"] == "active" {
					plan = &paddlePlan{subID, s.start, s.end}
				}
			}
			break
		}
	})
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

func (r *Run) paddleStatus(vars map[string]string, want, name, why string) {
	if len(r.app.Account.Values[want]) == 0 {
		r.skip(name, "Set account.values."+want+" in "+AppFile+".")
		return
	}
	got := r.until(r.app.Account, vars, want)
	r.check(name, got == want, got, why)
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
		r.paddleStatus(vars, "canceled", "The app revokes access when dunning cancels the subscription", "Paddle canceled the subscription after the last failed retry.")
		if known {
			r.unchangedPeriods(vars, failed, before, true)
		}
		return nil
	}
	r.paddleStatus(vars, "past_due", "The app shows the failed renewal", "The customer needs to update their card.")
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
	r.paddleStatus(vars, "active", "The subscription is active after the payment is recovered", "The overdue transaction was paid and the account still lacks active status.")
	const recovered = "The recovered period is granted once"
	if !known {
		r.skip(recovered, "The initial period count is unavailable.")
	} else if n, ok := r.periods(vars, recovered); ok {
		r.check(recovered, n == before+1, fmt.Sprintf("%d periods before, %d after", before, n), "Grant one period per transaction ID even when both transaction.paid and transaction.completed arrive.")
	}
	return nil
}

func paddleUpgrade(r *Run) error {
	const once = "The upgrade is charged once"
	const amount = "The app records Paddle's prorated amount"
	plan, vars, err := r.paddleSubscribe(cardGood)
	if err != nil || plan == nil {
		return err
	}
	if r.app.Upgrade == nil {
		r.skip(once, "Set upgrade in "+AppFile+" to the request that moves the account to its higher plan.")
		r.skip(amount, "No upgrade request in "+AppFile+".")
		return nil
	}
	if err := r.pass(plan.start.Add(plan.end.Sub(plan.start)/2).Sub(r.set.Now()), "half the billing period passes"); err != nil {
		return err
	}
	a := r.ask(r.app.Upgrade, vars)
	r.step("the customer upgrades: %s", a)
	r.tookAll(r.flush())
	pd := r.pay.paddle()
	var mode string
	r.pay.with(func() { mode = pd.subs[plan.id].updateMode })
	deferred := strings.HasSuffix(mode, "_next_billing_period")
	if deferred {
		if err := r.pass(plan.end.Sub(r.set.Now()), "the upgrade is billed at renewal"); err != nil {
			return err
		}
	}
	count := 0
	var total int64
	r.pay.with(func() {
		for _, id := range pd.order {
			t := pd.ents[id]
			if t["subscription_id"] != plan.id || t["status"] != "completed" {
				continue
			}
			switch t["origin"] {
			case "subscription_update":
				count++
				total = pdAmount(dig(t, "details", "totals", "grand_total"))
			case "subscription_recurring":
				if deferred {
					count++
					// The new plan's regular price is due anyway. Only deferred
					// proration lines add to the renewal (zero for full_next).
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
	r.paddleTotal(r.app.Account, vars, "account", amount, total)
	return nil
}

func (r *Run) paddleTotal(st *appState, vars map[string]string, field, name string, want int64) {
	if st.Total == "" {
		r.skip(name, "Set "+field+".total in "+AppFile+" to the recorded amount in minor units.")
		return
	}
	got, why := r.readCount(st, vars, st.Total)
	if why != "" {
		r.skip(name, why)
		return
	}
	r.check(name, got == want, fmt.Sprintf("app %d, Paddle %d", got, want), "Record the amount from Paddle's completed transaction.")
}
