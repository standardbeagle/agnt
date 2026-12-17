package mocks

import (
	"fmt"
	"strconv"
	"strings"
	"time"
)

// Playbooks that move the clock: the subscription's own renewals, retries and
// trial end run from the mock's schedule as the clock passes them
// (clock.go, stripe_clock.go), in the order Stripe would run them.

var clockPlaybooks = []playbook{
	{PlaybookInfo{"renewal-needs-auth", "A renewal needs authentication", "The card requires authentication off-session. The app should ask the customer to authenticate and grant no paid period.", []string{"stripe", "webhook", "subscribe"}, "stripe"}, renewalNeedsAuth},
	{PlaybookInfo{"renewal-retry-recovers", "A failed renewal is paid after the card is changed", "Recover a decline on Stripe’s next retry or through Paddle’s payment update checkout. Paddle also tests automatic recovery and the following renewal. Grant each period once.", []string{"payments", "webhook", "subscribe"}, "stripe, paddle"}, renewalRetryRecovers},
	{PlaybookInfo{"dunning-unpaid", "Every retry fails and the subscription becomes unpaid", "The account is set to mark subscriptions unpaid when the retries run out (Stripe's other setting besides cancel). The renewal and three retries fail: the subscription is unpaid, not deleted.", []string{"stripe", "webhook", "subscribe"}, "stripe"}, dunningUnpaid},
	{PlaybookInfo{"trial-ends-no-card", "A free trial ends with no card", "A trial started without a payment method reaches its end. Stripe cancels it, pauses it or leaves an unpaid invoice, as the subscription's trial_settings say; the app must stop treating it as a trial.", []string{"stripe", "webhook", "trial"}, "stripe"}, trialEndsNoCard},
}

func init() { playbooks = append(playbooks, clockPlaybooks...) }

// pass moves the clock and runs the mocks' scheduled work on the way, then
// sends the webhooks it made.
func (r *Run) pass(d time.Duration, what string) error {
	_, to, ran, err := r.set.moveClock(d)
	if err != nil {
		return err
	}
	r.step("%s (the clock is now %s; %d scheduled steps ran)", what, to.UTC().Format("2006-01-02 15:04"), len(ran[r.pay.srv.cfg.Name]))
	r.tookAll(r.flush())
	return nil
}

// cardFor makes a published test card the subscription's payment method.
func (r *Run) cardFor(sub object, number string) {
	s := r.pay.stripe()
	r.pay.with(func() {
		pm := s.keep(s.newPM(testCards[number]))
		pm["customer"], pm["_set_up"] = sub["customer"], true
		sub["default_payment_method"] = pm["id"]
	})
}

// untilRenewal is how far the clock must move to pass the subscription's
// period end.
func (r *Run) untilRenewal(sub object) time.Duration {
	var end int64
	r.pay.with(func() { end = periodEnd(sub) })
	return time.Unix(end, 0).Sub(r.set.Now()) + time.Hour
}

// periods reads how many paid periods the app granted, when app.json says
// where (account.fulfilled).
func (r *Run) periods(vars map[string]string, name string) (int64, bool) {
	if r.app.Account.Fulfilled == "" {
		r.skip(name, "account.fulfilled is not set in "+AppFile+": name where the account reading says how many paid periods were granted.")
		return 0, false
	}
	a := r.ask(&r.app.Account.appRequest, vars)
	if !a.ok() {
		r.skip(name, a.String())
		return 0, false
	}
	v := dig(a.body, strings.Split(r.app.Account.Fulfilled, ".")...)
	var n int64
	switch x := v.(type) {
	case float64:
		n = int64(x)
	case string:
		i, err := strconv.ParseInt(x, 10, 64)
		if err != nil {
			r.skip(name, fmt.Sprintf("%s = %v is not a whole number", r.app.Account.Fulfilled, v))
			return 0, false
		}
		n = i
	default:
		r.skip(name, fmt.Sprintf("%s = %v is not a whole number", r.app.Account.Fulfilled, v))
		return 0, false
	}
	return n, true
}

func (r *Run) unchangedPeriods(vars map[string]string, name string, before int64, known bool) {
	if !known {
		r.skip(name, "The initial period count is unavailable.")
		return
	}
	if n, ok := r.periods(vars, name); ok {
		r.check(name, n == before, fmt.Sprintf("%d periods before, %d after", before, n), "The paid period count changed before payment.")
	}
}

func renewalNeedsAuth(r *Run) error {
	sub, vars, err := r.subscribeActive()
	if err != nil || sub == nil {
		return err
	}
	const granted = "Nothing is granted while authentication is required"
	const action = "The app shows that authentication is required"
	before, known := r.periods(vars, granted)
	r.cardFor(sub, "4000002760003184")
	if err := r.pass(r.untilRenewal(sub), "the renewal requires off-session authentication"); err != nil {
		return err
	}
	s := r.pay.stripe()
	r.pay.with(func() {
		inv := s.objs[str(sub["latest_invoice"])]
		pi := s.objs[str(inv["_pi"])]
		if inv["billing_reason"] != "subscription_cycle" || dig(pi, "last_payment_error", "code") != "authentication_required" {
			err = fmt.Errorf("agnt mock: expected a renewal requiring authentication")
		}
	})
	if err != nil {
		return err
	}
	if len(r.app.Account.Values["action_required"]) == 0 {
		r.skip(action, "account.values.action_required is not set in "+AppFile+".")
	} else {
		got := r.until(r.app.Account, vars, "action_required")
		r.check(action, got == "action_required", got, "The customer needs to authenticate the renewal payment.")
	}
	if known {
		r.unchangedPeriods(vars, granted, before, known)
	}
	return nil
}

func renewalRetryRecovers(r *Run) error {
	if r.pay.paddle() != nil {
		return paddleRenewal(r, false)
	}
	sub, vars, err := r.subscribeActive()
	if err != nil || sub == nil {
		return err
	}
	r.pay.with(func() { r.pay.stripe().retry = retrySettings{outcome: "cancel"} }) // Smart Retries
	const failed = "Nothing is granted for a failed renewal"
	const recovered = "The recovered period is granted once"
	before, known := r.periods(vars, failed)
	if !known {
		r.skip(recovered, "The initial period count is unavailable.")
	}
	r.cardFor(sub, "4000000000000341")
	const remaining = 50 * time.Minute
	if err := r.pass(r.untilRenewal(sub)-remaining, "ten minutes after the period ends, the renewal invoice is still a draft"); err != nil {
		return err
	}
	r.unchangedPeriods(vars, "Nothing is granted before the renewal is paid", before, known)
	if err := r.pass(remaining, "the draft hour ends and the renewal is declined"); err != nil {
		return err
	}
	var failedID string
	r.pay.with(func() {
		inv := r.pay.stripe().get(str(sub["latest_invoice"]), "invoice")
		if inv["status"] == "open" && inv["billing_reason"] == "subscription_cycle" && toInt(inv["attempt_count"]) > 0 {
			failedID = str(inv["id"])
		}
	})
	if failedID == "" {
		return fmt.Errorf("agnt mock: no failed renewal invoice")
	}
	if len(r.app.Account.Values["past_due"]) == 0 {
		r.skip("The app shows the failed renewal", "account.values.past_due is not set in "+AppFile+".")
	} else {
		got := r.until(r.app.Account, vars, "past_due")
		r.check("The app shows the failed renewal", got == "past_due", got, "The customer is not asked for a new card.")
	}
	if known {
		if n, ok := r.periods(vars, failed); ok {
			r.check(failed, n == before, fmt.Sprintf("%d periods before, %d after", before, n), "A new billing period began but the payment failed.")
		}
	}
	r.cardFor(sub, cardGood)
	if err := r.pass(2*24*time.Hour, "the customer adds a working card; two days later Stripe's next retry runs"); err != nil {
		return err
	}
	r.pay.with(func() { err = r.pay.stripe().checkRecovery(sub, failedID) })
	if err != nil {
		return err
	}
	got := r.until(r.app.Account, vars, "active")
	r.check("The subscription is active after the retry pays", got == "active", got, "The customer paid and is still shown as past due, or locked out.")
	if known {
		if n, ok := r.periods(vars, recovered); ok {
			r.check(recovered, n == before+1, fmt.Sprintf("%d periods before, %d after", before, n),
				"Stripe sends invoice.paid and invoice.payment_succeeded for the one payment; an app that grants a period on both gives the customer two.")
		}
	}
	return nil
}

// checkRecovery verifies the mock's payment independently of the app.
func (s *stripe) checkRecovery(sub object, id string) error {
	inv := s.get(id, "invoice")
	successes := 0
	for _, ch := range s.objs {
		if ch["object"] == "charge" && ch["status"] == "succeeded" && ch["payment_intent"] == inv["_pi"] {
			successes++
		}
	}
	if sub["status"] != "active" || inv["status"] != "paid" || toInt(inv["attempt_count"]) < 2 || successes != 1 {
		return fmt.Errorf("agnt mock: retry of %s left subscription %v, invoice %v, attempts %v, successful charges %d", id, sub["status"], inv["status"], inv["attempt_count"], successes)
	}
	return nil
}

func dunningUnpaid(r *Run) error {
	sub, vars, err := r.subscribeActive()
	if err != nil || sub == nil {
		return err
	}
	r.pay.with(func() { r.pay.stripe().retry = retrySettings{days: []int{1, 2, 3}, outcome: "unpaid"} })
	const failed = "Nothing is granted for the failed renewal"
	before, known := r.periods(vars, failed)
	r.cardFor(sub, "4000000000000341")
	if err := r.pass(r.untilRenewal(sub), "a month passes; the renewal is declined"); err != nil {
		return err
	}
	var renewal string
	r.pay.with(func() { renewal = str(sub["latest_invoice"]) })
	if known {
		r.unchangedPeriods(vars, failed, before, known)
	}
	if err := r.pass(7*24*time.Hour, "a week of retries (1, 2 and 3 days apart) all fail; the account marks the subscription unpaid"); err != nil {
		return err
	}
	r.pay.with(func() { err = r.pay.stripe().checkUnpaid(sub, renewal) })
	if err != nil {
		return err
	}
	r.unchangedPeriods(vars, "Nothing is granted during failed retries", before, known)
	if len(r.app.Account.Values["unpaid"]) == 0 {
		r.skip("The app shows the subscription as unpaid", "account.values.unpaid is not set in "+AppFile+": name the values the app shows for a subscription that is unpaid (or ended).")
		return nil
	}
	got := r.until(r.app.Account, vars, "unpaid")
	r.check("The app shows the subscription as unpaid", got == "unpaid", got,
		"The subscription became unpaid without a customer.subscription.deleted event. The app did not show the new status.")
	return nil
}

func (s *stripe) checkUnpaid(sub object, renewal string) error {
	inv := s.get(renewal, "invoice")
	if inv["billing_reason"] != "subscription_cycle" || toInt(inv["attempt_count"]) != 4 || sub["status"] != "unpaid" {
		return fmt.Errorf("agnt mock: expected an unpaid subscription after 4 renewal attempts, got status %v and %v attempts on %s", sub["status"], inv["attempt_count"], renewal)
	}
	return nil
}

func trialEndsNoCard(r *Run) error {
	s := r.pay.stripe()
	var before int
	r.pay.with(func() { before = len(s.order) })
	a := r.ask(r.app.SubscribeTrial, nil)
	r.step("customer starts a free trial with no card: %s", a)
	if !a.ok() {
		return fmt.Errorf("the app's subscribe_trial request failed before any fault: %s", a)
	}
	var sub object
	r.pay.with(func() {
		for i := before; i < len(s.order); i++ {
			if o := s.get(s.order[i], "subscription"); o != nil {
				if o["status"] == "trialing" && s.subPM(o) == "" {
					sub = o
				}
				return
			}
		}
	})
	if sub == nil {
		return fmt.Errorf("subscribe_trial did not start a trial without a payment method at the mock")
	}
	vars := map[string]string{"account": str(dig(a.body, strings.Split(orDefault(r.app.AccountID, "id"), ".")...))}
	r.tookAll(r.flush())
	const trial = "The app shows the trial before it ends"
	if len(r.app.Account.Values["trialing"]) == 0 {
		r.skip(trial, "account.values.trialing is not set in "+AppFile+".")
	} else {
		got := r.until(r.app.Account, vars, "trialing")
		r.check(trial, got == "trialing", got, "The customer has a trial but the app does not show it.")
	}
	var left time.Duration
	r.pay.with(func() { left = time.Unix(toInt(sub["trial_end"]), 0).Sub(r.set.Now()) })
	if err := r.pass(left+time.Hour, "the trial ends with no card"); err != nil {
		return err
	}
	var status, behaviour any
	r.pay.with(func() {
		status, behaviour = sub["status"], dig(sub, "trial_settings", "end_behavior", "missing_payment_method")
	})
	want := map[any]string{"canceled": "canceled", "paused": "paused", "past_due": "past_due"}[status]
	if want == "" {
		return fmt.Errorf("the trial ended as %v at the mock", status)
	}
	if len(r.app.Account.Values[want]) == 0 {
		r.skip("The app no longer treats the trial as running", fmt.Sprintf("account.values.%s is not set in %s: Stripe %s the subscription (missing_payment_method=%v).", want, AppFile, status, behaviour))
		return nil
	}
	got := r.until(r.app.Account, vars, want)
	r.check("The app no longer treats the trial as running", got == want, got,
		fmt.Sprintf("Stripe set the subscription %v when the trial ended without a card (missing_payment_method=%v), and the app still shows the trial or the paid plan.", status, behaviour))
	return nil
}
