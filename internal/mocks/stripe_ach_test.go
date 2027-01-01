package mocks

import (
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/testutil/bubble"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

// waitPI polls an intent until its status is want.
func (r *rig) waitPI(id, want string) map[string]any {
	r.t.Helper()
	var status any
	return wait.Value(r.t, "intent "+id+" status "+want, func() (map[string]any, bool) {
		pi := r.must(r.stripe("GET", "/v1/payment_intents/"+id, ""), 200)
		status = pi["status"]
		return pi, status == want
	}, wait.Within(8*time.Second), wait.Show(func() string { return fmt.Sprint(status) }))
}

const achPI = "amount=2000&currency=usd&allowed_payment_method_types[0]=us_bank_account"

// A bank account entered by hand is verified with microdeposits before the
// debit; the debit is processing, then succeeds.
func TestACHMicrodepositsThenProcessing(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		r := newScheduleRig(t)
		pi := r.must(r.stripe("POST", "/v1/payment_intents", achPI), 200)
		id := str(pi["id"])
		acct := "&payment_method_data[type]=us_bank_account&payment_method_data[us_bank_account][account_number]=000123456789&payment_method_data[us_bank_account][routing_number]=110000000&payment_method_data[us_bank_account][account_holder_type]=individual"
		if p := r.stripe("POST", "/v1/payment_intents/"+id+"/confirm", strings.TrimPrefix(acct, "&")); p.Code != 400 || !strings.Contains(p.Raw, "billing_details") {
			t.Fatalf("no account holder name: %d %s", p.Code, p.Raw)
		}
		pi = r.must(r.stripe("POST", "/v1/payment_intents/"+id+"/confirm", strings.TrimPrefix(acct, "&")+"&payment_method_data[billing_details][name]=Jenny"), 200)
		if pi["status"] != "requires_action" || dig(pi, "next_action", "type") != "verify_with_microdeposits" || dig(pi, "next_action", "verify_with_microdeposits", "microdeposit_type") != "descriptor_code" {
			t.Fatalf("after confirm: %v %v", pi["status"], pi["next_action"])
		}
		p := r.stripe("POST", "/v1/payment_intents/"+id+"/verify_microdeposits", "descriptor_code=SM00XX")
		if p.Code != 400 || dig(p.JSON, "error", "code") != "payment_method_microdeposit_verification_descriptor_code_mismatch" || !strings.Contains(p.Raw, "9 verification attempts remaining") {
			t.Fatalf("a wrong code: %d %s", p.Code, p.Raw)
		}
		pi = r.must(r.stripe("POST", "/v1/payment_intents/"+id+"/verify_microdeposits", "descriptor_code=SM11AA"), 200)
		if pi["status"] != "processing" {
			t.Fatalf("after verifying: %v", pi["status"])
		}
		pi = r.waitPI(id, "succeeded")
		if dig(pi, "payment_method_types") == nil {
			t.Error("no payment_method_types")
		}
	})
}

// The published failing accounts are processing first, then fail with the
// documented code; the token accounts need no microdeposits.
func TestACHTokensFailLater(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		r := newScheduleRig(t)
		for tok, code := range map[string]string{"accountClosed": "account_closed", "insufficientFunds": "insufficient_funds", "debitNotAuthorized": "debit_not_authorized", "noAccount": "no_account"} {
			pi := r.must(r.stripe("POST", "/v1/payment_intents", achPI+"&confirm=true&payment_method=pm_usBankAccount_"+tok), 200)
			if pi["status"] != "processing" {
				t.Fatalf("%s: %v", tok, pi["status"])
			}
			pi = r.waitPI(str(pi["id"]), "requires_payment_method")
			if dig(pi, "last_payment_error", "code") != code {
				t.Errorf("%s: %v, want %s", tok, dig(pi, "last_payment_error", "code"), code)
			}
		}
		// The processing account never settles.
		pi := r.must(r.stripe("POST", "/v1/payment_intents", achPI+"&confirm=true&payment_method=pm_usBankAccount_processing"), 200)
		time.Sleep(asyncDelay + 500*time.Millisecond)
		if got := r.must(r.stripe("GET", "/v1/payment_intents/"+str(pi["id"]), ""), 200)["status"]; got != "processing" {
			t.Errorf("the processing account: %v", got)
		}
		// Microdeposits that can't be sent fail at once.
		pi = r.must(r.stripe("POST", "/v1/payment_intents", achPI+"&confirm=true&payment_method=pm_usBankAccount_failMicrodeposits"), 200)
		if pi["status"] != "requires_payment_method" || dig(pi, "last_payment_error", "code") != "payment_method_microdeposit_failed" {
			t.Errorf("failMicrodeposits: %v %v", pi["status"], dig(pi, "last_payment_error", "code"))
		}
		// ACH takes dollars only.
		if p := r.stripe("POST", "/v1/payment_intents", "amount=2000&currency=eur&allowed_payment_method_types[0]=us_bank_account&confirm=true&payment_method=pm_usBankAccount_success"); p.Code != 400 || !strings.Contains(p.Raw, "usd") {
			t.Errorf("ACH in euros: %d %s", p.Code, p.Raw)
		}
	})
}

// Too many wrong amounts end the verification.
func TestACHMicrodepositAttempts(t *testing.T) {
	r := newScheduleRig(t)
	acct := "&payment_method_data[type]=us_bank_account&payment_method_data[us_bank_account][account_number]=000123456789&payment_method_data[us_bank_account][routing_number]=110000000&payment_method_data[billing_details][name]=J"
	pi := r.must(r.stripe("POST", "/v1/payment_intents", achPI+"&confirm=true"+acct), 200)
	id := str(pi["id"])
	for i := 0; i < 2; i++ {
		if p := r.stripe("POST", "/v1/payment_intents/"+id+"/verify_microdeposits", "amounts[0]=1&amounts[1]=2"); dig(p.JSON, "error", "code") != "payment_method_microdeposit_verification_amounts_mismatch" {
			t.Fatalf("wrong amounts %d: %s", i, p.Raw)
		}
	}
	if p := r.stripe("POST", "/v1/payment_intents/"+id+"/verify_microdeposits", "amounts[0]=1&amounts[1]=2"); dig(p.JSON, "error", "code") != "payment_method_microdeposit_verification_attempts_exceeded" {
		t.Fatalf("the third wrong pair: %s", p.Raw)
	}
	if got := r.must(r.stripe("GET", "/v1/payment_intents/"+id, ""), 200)["status"]; got != "requires_payment_method" {
		t.Errorf("after too many attempts: %v", got)
	}
}

func (r *clockRig) invoiceIntent(inv object) string {
	srv := r.set.Server("stripe")
	srv.mu.Lock()
	defer srv.mu.Unlock()
	return str(srv.prov.(*stripe).objs[str(inv["id"])]["_pi"])
}

func TestACHRenewalOnTestClock(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		r := newClockRig(t)
		cus := r.customer("pm_card_visa")
		sub := r.subscribe(cus, "")
		id := str(sub["id"])
		r.switchCard(cus, "pm_usBankAccount_insufficientFunds")
		frozen := periodEnd(sub) + 7200
		r.runTo(frozen)
		got := r.sub(id)
		if got["status"] != "active" {
			t.Fatal("bank answered during the advance")
		}
		pi := r.invoiceIntent(asMap(got["latest_invoice"]))
		r.waitPI(pi, "requires_payment_method")
		got = r.sub(id)
		if got["status"] != "past_due" || toInt(dig(got, "latest_invoice", "next_payment_attempt")) != frozen+smartWindow/smartRetries {
			t.Fatalf("bank failure: %v, retry %v", got["status"], dig(got, "latest_invoice", "next_payment_attempt"))
		}
	})
}

func TestACHTimeoutOnlyForSameVerification(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		r := newScheduleRig(t)
		var ids []string
		for _, form := range []string{"descriptor_code=SM44DD", "descriptor_code=SM44DD", "descriptor_code=SM44DD", "amounts[0]=40&amounts[1]=41"} {
			pi := r.must(r.stripe("POST", "/v1/payment_intents", achPI+"&confirm=true&payment_method_data[type]=us_bank_account&payment_method_data[us_bank_account][account_number]=000123456789&payment_method_data[us_bank_account][routing_number]=110000000&payment_method_data[billing_details][name]=J"), 200)
			id := str(pi["id"])
			ids = append(ids, id)
			r.must(r.stripe("POST", "/v1/payment_intents/"+id+"/verify_microdeposits", form), 200)
		}
		srv := r.set.Server("stripe")
		srv.mu.Lock()
		s := srv.prov.(*stripe)
		s.objs[ids[0]]["payment_method"] = s.objs[ids[1]]["payment_method"]
		s.objs[ids[1]]["next_action"] = object{"type": "redirect_to_url"}
		srv.mu.Unlock()
		for _, id := range ids[2:] {
			pi := r.waitPI(id, "requires_payment_method")
			if dig(pi, "last_payment_error", "code") != "payment_method_microdeposit_verification_timeout" {
				t.Error("unchanged verification did not time out")
			}
		}
		for _, id := range ids[:2] {
			if got := r.must(r.stripe("GET", "/v1/payment_intents/"+id, ""), 200)["status"]; got != "requires_action" {
				t.Errorf("stale timeout changed %s to %v", id, got)
			}
		}
	})
}

const achForm = "type=us_bank_account&billing_details[name]=Jenny&us_bank_account[routing_number]=110000000&us_bank_account[account_number]="

func TestACHAccountDetails(t *testing.T) {
	r := newScheduleRig(t)
	base := achForm + "000123456789"
	pm := r.must(r.stripe("POST", "/v1/payment_methods", base+"&us_bank_account[account_holder_type]=company&us_bank_account[account_type]=savings"), 200)
	if dig(pm, "us_bank_account", "account_holder_type") != "company" || dig(pm, "us_bank_account", "account_type") != "savings" {
		t.Error(pm["us_bank_account"])
	}
	for _, key := range []string{"account_type", "account_holder_type"} {
		r.must(r.stripe("POST", "/v1/payment_methods", base+"&us_bank_account["+key+"]=other"), 400)
	}
}

func TestACHVerificationCounters(t *testing.T) {
	r := newScheduleRig(t)
	pm := r.must(r.stripe("POST", "/v1/payment_methods", achForm+"000123456789"), 200)
	start := func() string {
		pi := r.must(r.stripe("POST", "/v1/payment_intents", achPI+"&confirm=true&payment_method="+str(pm["id"])), 200)
		return "/v1/payment_intents/" + str(pi["id"]) + "/verify_microdeposits"
	}
	a := start()
	check := func(path, form, code string) {
		t.Helper()
		p := r.must(r.stripe("POST", path, form), 400)
		if dig(p, "error", "code") != "payment_method_microdeposit_verification_"+code {
			t.Fatalf("%s: %v", form, p)
		}
	}
	check(a, "amounts[0]=3.2&amounts[1]=45", "amounts_invalid")
	for i := 0; i < 9; i++ {
		check(a, "descriptor_code=SM00XX", "descriptor_code_mismatch")
	}
	b := start()
	// Reconfirming the same intent must not replenish its attempts.
	r.must(r.stripe("POST", strings.TrimSuffix(a, "/verify_microdeposits")+"/confirm", ""), 200)
	for i := 0; i < 2; i++ {
		check(a, "amounts[0]=1&amounts[1]=2", "amounts_mismatch")
	}
	check(a, "descriptor_code=SM00XX", "attempts_exceeded")
	check(b, "descriptor_code=SM00XX", "descriptor_code_mismatch")
	check(b, "amounts[0]=10&amounts[1]=11", "attempts_exceeded")
}

func TestACHAmountsAndDispute(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		r := newClockRig(t)
		pm := r.must(r.stripe("POST", "/v1/payment_methods", achForm+"000555555559"), 200)
		pi := r.must(r.stripe("POST", "/v1/payment_intents", achPI+"&confirm=true&payment_method="+str(pm["id"])), 200)
		id := str(pi["id"])
		r.must(r.stripe("POST", "/v1/payment_intents/"+id+"/verify_microdeposits", "amounts[0]=32&amounts[1]=45"), 200)
		r.waitPI(id, "succeeded")
		events := r.events()
		i := slices.Index(events, "payment_intent.succeeded")
		if i < 0 || slices.Index(events, "charge.dispute.created") <= i {
			t.Fatal(events)
		}
	})
}

func TestACHSharedDeadline(t *testing.T) {
	r := newScheduleRig(t)
	pm := r.must(r.stripe("POST", "/v1/payment_methods", achForm+"000123456789"), 200)
	pi := r.must(r.stripe("POST", "/v1/payment_intents", achPI+"&confirm=true&payment_method="+str(pm["id"])), 200)
	if _, err := r.set.Trigger("stripe", "advance_time", map[string]any{"by": "241h"}); err != nil {
		t.Fatal(err)
	}
	got := r.must(r.stripe("GET", "/v1/payment_intents/"+str(pi["id"]), ""), 200)
	if dig(got, "last_payment_error", "code") != "payment_method_microdeposit_verification_timeout" {
		t.Fatal(got["status"])
	}
}

func TestACHInvoiceVerification(t *testing.T) {
	for _, how := range []string{"failed", "attempts", "deadline", "verified"} {
		t.Run(how, func(t *testing.T) {
			bubble.Test(t, func(t *testing.T) {
				r := newClockRig(t)
				cus := r.customer("pm_card_visa")
				sub := r.subscribe(cus, "")
				id := str(sub["id"])
				r.switchCard(cus, "pm_usBankAccount_failMicrodeposits")
				end := periodEnd(sub) + 3600
				r.runTo(end)
				inv := asMap(r.sub(id)["latest_invoice"])
				if toInt(inv["attempt_count"]) != 1 || r.sub(id)["status"] != "past_due" {
					t.Fatalf("microdeposit failure: attempts %v", inv["attempt_count"])
				}
				if how == "failed" {
					return
				}
				pm := r.must(r.stripe("POST", "/v1/payment_methods", achForm+"000222222227"), 200)
				r.switchCard(cus, str(pm["id"]))
				retry := toInt(inv["next_payment_attempt"])
				r.runTo(retry)
				pi := r.invoiceIntent(inv)
				verify := "/v1/payment_intents/" + pi + "/verify_microdeposits"
				switch how {
				case "attempts":
					r.must(r.stripe("POST", verify, "descriptor_code=SM33CC"), 400)
				case "verified":
					r.must(r.stripe("POST", verify, "descriptor_code=SM11AA"), 200)
					r.waitPI(pi, "requires_payment_method")
				case "deadline":
					r.runTo(retry + 10*oneDay - 1)
					if got := r.must(r.stripe("GET", "/v1/payment_intents/"+pi, ""), 200); got["status"] != "requires_action" {
						t.Fatal(got["status"])
					}
					r.runTo(retry + 10*oneDay)
					if got := r.must(r.stripe("GET", "/v1/payment_intents/"+pi, ""), 200); dig(got, "last_payment_error", "code") != "payment_method_microdeposit_verification_timeout" {
						t.Fatal(got["status"])
					}
				}
				got := asMap(r.sub(id)["latest_invoice"])
				if toInt(got["attempt_count"]) != 2 || toInt(got["next_payment_attempt"]) <= retry {
					t.Fatalf("attempts=%v next=%v", got["attempt_count"], got["next_payment_attempt"])
				}
			})
		})
	}
}

func TestACHRetryExhaustion(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		r := newClockRig(t)
		if _, err := r.set.Trigger("stripe", "retry_settings", map[string]any{"days": []any{1.0, 2.0, 3.0}, "outcome": "unpaid"}); err != nil {
			t.Fatal(err)
		}
		cus := r.customer("pm_card_visa")
		sub := r.subscribe(cus, "")
		r.switchCard(cus, "pm_usBankAccount_insufficientFunds")
		next := periodEnd(sub) + 3600
		for i := int64(1); i <= 4; i++ {
			r.runTo(next)
			inv := asMap(r.sub(str(sub["id"]))["latest_invoice"])
			pi := r.invoiceIntent(inv)
			r.waitPI(pi, "requires_payment_method")
			got := r.sub(str(sub["id"]))
			inv = asMap(got["latest_invoice"])
			if toInt(inv["attempt_count"]) != i {
				t.Fatalf("attempt %d: %v", i, inv["attempt_count"])
			}
			if i < 4 {
				next += i * oneDay
				if got["status"] != "past_due" || toInt(inv["next_payment_attempt"]) != next {
					t.Fatalf("retry %d: %v %v", i, got["status"], inv["next_payment_attempt"])
				}
			} else if got["status"] != "unpaid" || inv["next_payment_attempt"] != nil {
				t.Fatalf("outcome %v next %v", got["status"], inv["next_payment_attempt"])
			}
		}
	})
}

func TestACHClockVerificationReplacement(t *testing.T) {
	r := newClockRig(t)
	cus := r.customer("")
	method := func() string {
		return str(r.must(r.stripe("POST", "/v1/payment_methods", achForm+"000123456789"), 200)["id"])
	}
	pi := r.must(r.stripe("POST", "/v1/payment_intents", achPI+"&customer="+cus+"&confirm=true&payment_method="+method()), 200)
	path := "/v1/payment_intents/" + str(pi["id"])
	if toInt(pi["created"]) != r.start {
		t.Fatal(pi["created"])
	}
	r.runTo(r.start + oneDay)
	r.must(r.stripe("POST", path+"/confirm", "payment_method="+method()), 200)
	r.runTo(r.start + 10*oneDay)
	if got := r.must(r.stripe("GET", path, ""), 200); got["status"] != "requires_action" {
		t.Fatal("previous deadline ended the new verification")
	}
	r.runTo(r.start + 11*oneDay)
	if got := r.must(r.stripe("GET", path, ""), 200); dig(got, "last_payment_error", "code") != "payment_method_microdeposit_verification_timeout" {
		t.Fatal(got["status"])
	}
}
