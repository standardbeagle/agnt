package mocks

import (
	"strings"
	"testing"
	"time"
)

// waitPI polls an intent until its status is want.
func (r *rig) waitPI(id, want string) map[string]any {
	r.t.Helper()
	end := time.Now().Add(8 * time.Second)
	for {
		pi := r.must(r.stripe("GET", "/v1/payment_intents/"+id, ""), 200)
		if pi["status"] == want || time.Now().After(end) {
			if pi["status"] != want {
				r.t.Fatalf("intent %s is %v, want %s", id, pi["status"], want)
			}
			return pi
		}
		time.Sleep(50 * time.Millisecond)
	}
}

const achPI = "amount=2000&currency=usd&allowed_payment_method_types[0]=us_bank_account"

// A bank account entered by hand is verified with microdeposits before the
// debit; the debit is processing, then succeeds.
func TestACHMicrodepositsThenProcessing(t *testing.T) {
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
}

// The published failing accounts are processing first, then fail with the
// documented code; the token accounts need no microdeposits.
func TestACHTokensFailLater(t *testing.T) {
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

func TestACHRenewalOnTestClock(t *testing.T) {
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
	srv := r.set.Server("stripe")
	srv.mu.Lock()
	inv := srv.prov.(*stripe).objs[str(dig(got, "latest_invoice", "id"))]
	pi := str(inv["_pi"])
	srv.mu.Unlock()
	r.waitPI(pi, "requires_payment_method")
	got = r.sub(id)
	if got["status"] != "past_due" || toInt(dig(got, "latest_invoice", "next_payment_attempt")) != frozen+smartWindow/smartRetries {
		t.Fatalf("bank failure: %v, retry %v", got["status"], dig(got, "latest_invoice", "next_payment_attempt"))
	}
}

func TestACHTimeoutOnlyForSameVerification(t *testing.T) {
	r := newScheduleRig(t)
	var ids []string
	for i := 0; i < 3; i++ {
		pi := r.must(r.stripe("POST", "/v1/payment_intents", achPI+"&confirm=true&payment_method_data[type]=us_bank_account&payment_method_data[us_bank_account][account_number]=000123456789&payment_method_data[us_bank_account][routing_number]=110000000&payment_method_data[billing_details][name]=J"), 200)
		id := str(pi["id"])
		ids = append(ids, id)
		r.must(r.stripe("POST", "/v1/payment_intents/"+id+"/verify_microdeposits", "descriptor_code=SM44DD"), 200)
	}
	srv := r.set.Server("stripe")
	srv.mu.Lock()
	s := srv.prov.(*stripe)
	s.objs[ids[0]]["payment_method"] = s.objs[ids[1]]["payment_method"]
	s.objs[ids[1]]["next_action"] = object{"type": "redirect_to_url"}
	srv.mu.Unlock()
	pi := r.waitPI(ids[2], "requires_payment_method")
	if dig(pi, "last_payment_error", "code") != "payment_method_microdeposit_verification_timeout" {
		t.Error("unchanged verification did not time out")
	}
	for _, id := range ids[:2] {
		if got := r.must(r.stripe("GET", "/v1/payment_intents/"+id, ""), 200)["status"]; got != "requires_action" {
			t.Errorf("stale timeout changed %s to %v", id, got)
		}
	}
}
