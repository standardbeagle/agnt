package mocks

import (
	"fmt"
	"strconv"
	"strings"
)

// --- ACH Direct Debit (us_bank_account) ---------------------------------
//
// The test account numbers, tokens and microdeposit values are those published
// at docs.stripe.com/payments/ach-direct-debit/accept-a-payment ("Test your
// integration"); the failure codes are from docs.stripe.com/error-codes. ACH
// is a delayed-notification method: the payment is processing, and succeeds
// or fails later. Numbers the mock does not reproduce (Radar's highest risk,
// invalid currency, the weekly limit, a deactivated tokenized number) answer
// 501.

const achRouting = "110000000"

var achAccounts = map[string]*testCard{
	"000123456789": {kind: "us_bank_account"},
	"000111111113": {kind: "us_bank_account", code: "account_closed", message: "The customer's bank account has been closed."},
	"000111111116": {kind: "us_bank_account", code: "no_account", message: "The bank account couldn't be located."},
	"000222222227": {kind: "us_bank_account", code: "insufficient_funds", message: "The customer's account has insufficient funds to cover this payment."},
	"000333333335": {kind: "us_bank_account", code: "debit_not_authorized", message: "The customer has notified their bank that this payment was unauthorized."},
	"000555555559": {kind: "us_bank_account", dispute: "general"},
	"000000000009": {kind: "us_bank_account", stall: true},
	"000666666661": {kind: "us_bank_account", microFail: true},
}

var achTokens = map[string]string{
	"success": "000123456789", "accountClosed": "000111111113", "noAccount": "000111111116", "insufficientFunds": "000222222227",
	"debitNotAuthorized": "000333333335", "dispute": "000555555559", "processing": "000000000009", "failMicrodeposits": "000666666661",
}

// Microdeposit test values: verified, too many attempts, timed out.
var (
	microVerify  = map[string]string{"SM11AA": "ok", "SM33CC": "attempts", "SM44DD": "timeout"}
	microAmounts = map[string]string{"32,45": "ok", "10,11": "attempts", "40,41": "timeout"}
)

func init() {
	for n, b := range achAccounts {
		b.number = n
		banks[n] = b
	}
}

func achDetails(b *testCard) object {
	return object{"account_holder_type": "individual", "account_type": "checking", "bank_name": "STRIPE TEST BANK", "financial_connections_account": nil,
		"fingerprint": "mock" + b.last4(), "last4": b.last4(), "networks": object{"preferred": "ach", "supported": []any{"ach"}}, "routing_number": achRouting,
		"status_details": nil}
}

// achFrom makes a us_bank_account payment method from account and routing
// numbers. A bank account entered by hand is verified with microdeposits
// before it can be debited.
func (s *stripe) achFrom(q *Req, data object, at string) (object, *Reply) {
	acct := onlyDigits(str(dig(data["us_bank_account"], "account_number")))
	if acct == "" {
		r := s.missing(at + "us_bank_account[account_number]")
		return nil, &r
	}
	if rt := onlyDigits(str(dig(data["us_bank_account"], "routing_number"))); rt != achRouting {
		r := s.Fail(q, FailUnsupported, 501, "agnt mock: use the test routing number "+achRouting+" with a published test account number, such as 000123456789")
		return nil, &r
	}
	b := achAccounts[acct]
	if b == nil {
		r := s.Fail(q, FailUnsupported, 501, "agnt mock: this account number is not one of the published ACH test numbers the mock reproduces, such as 000123456789")
		return nil, &r
	}
	if str(dig(data["billing_details"], "name")) == "" {
		r := s.err(400, "invalid_request_error", "parameter_missing", at+"billing_details[name]", "Missing required param: billing_details[name].")
		return nil, &r
	}
	pm := s.newBankPM(b)
	details := asMap(pm["us_bank_account"])
	for key, alternate := range map[string]string{"account_holder_type": "company", "account_type": "savings"} {
		if value := dig(data, "us_bank_account", key); value != nil {
			if value != details[key] && value != alternate {
				r := s.err(400, "invalid_request_error", "", at+"us_bank_account["+key+"]", fmt.Sprintf("Invalid %s: expected %s or %s.", key, details[key], alternate))
				return nil, &r
			}
			details[key] = value
		}
	}
	s.keep(pm)
	pm["_unverified"] = true
	return pm, nil
}

// achDebit starts an ACH debit: verification first for an account entered by
// hand, then processing.
func (s *stripe) achDebit(pi, pm object, c *testCard) {
	if c.microFail {
		s.achFailed(pi, pm, "payment_method_microdeposit_failed", "Microdeposits were failed to be deposited into the customer's bank account. Check the account, institution, transit numbers, and currency type.")
		return
	}
	if pm["_unverified"] == true {
		pi["status"] = "requires_action"
		pi["next_action"] = object{"type": "verify_with_microdeposits", "verify_with_microdeposits": object{
			"arrival_date": s.now() + 2*86400, "hosted_verification_url": s.srv.URL() + "/verify/" + str(pi["id"]), "microdeposit_type": "descriptor_code"}}
		id, method := str(pi["id"]), str(pm["id"])
		line := s.lineOf(str(pi["customer"]))
		s.scheduleFor(object{"customer": pi["customer"], "test_clock": line}, s.now()+10*86400, "microdeposit deadline "+id, s.microTimeout(id, method))
		s.emit("payment_intent.requires_action", pi, nil)
		return
	}
	s.processing(pi, pm, c)
}

// achFailed ends a verification that failed: the intent asks for a new
// payment method.
func (s *stripe) achFailed(pi, pm object, code, msg string) {
	pi["status"], pi["payment_method"], pi["next_action"] = "requires_payment_method", nil, nil
	pi["last_payment_error"] = object{"type": "invalid_request_error", "code": code, "message": msg, "payment_method": s.out(pm, nil)}
	s.emit("payment_intent.payment_failed", pi, nil)
	defer s.resumeDebit(pi)()
	s.invoiceFailed(pi)
}

// Both the published timeout values and the scheduled deadline apply only
// to the verification that was pending when the timeout was requested.
func (s *stripe) microTimeout(id, method string) func() {
	return func() {
		pi := s.objs[id]
		if pi["status"] == "requires_action" && pi["payment_method"] == method && dig(pi, "next_action", "type") == "verify_with_microdeposits" {
			defer s.on(s.lineOf(str(pi["customer"])))()
			s.achFailed(pi, s.objs[method], "payment_method_microdeposit_verification_timeout", "Microdeposit timeout. Customer hasn't verified their bank account within the required 10 day period.")
		}
	}
}

// verifyMicrodeposits checks a descriptor code or two amounts. The published
// values verify, run out the attempts, or time out; anything else is a
// mismatch, with ten attempts for a code and three for amounts.
func (s *stripe) verifyMicrodeposits(q *Req) Reply {
	pi, bad := s.pi(q)
	if bad != nil {
		return *bad
	}
	if pi["status"] != "requires_action" || dig(pi, "next_action", "type") != "verify_with_microdeposits" {
		return *s.wrongState(pi, "verified with microdeposits")
	}
	defer s.on(s.lineOf(str(pi["customer"])))()
	pm := s.objs[str(pi["payment_method"])]
	code := strings.ToUpper(strings.TrimSpace(s.text(q, "descriptor_code")))
	var amounts []string
	for _, a := range asList(s.arg(q, "amounts")) {
		n, err := strconv.ParseUint(str(a), 10, 64)
		if err != nil {
			return s.err(400, "invalid_request_error", "payment_method_microdeposit_verification_amounts_invalid", "amounts", "Amounts must be whole numbers of cents.")
		}
		amounts = append(amounts, strconv.FormatUint(n, 10))
	}
	if (code == "") == (len(amounts) == 0) {
		return s.err(400, "invalid_request_error", "", "", "Provide either descriptor_code or amounts.")
	}
	counter, limit, what := "_descriptor_tries", int64(10), microVerify[code]
	if code == "" {
		counter, limit = "_amount_tries", 3
		if len(amounts) != 2 {
			return s.err(400, "invalid_request_error", "", "amounts", "Provide two amounts.")
		}
		what = microAmounts[strings.Join(amounts, ",")]
	}
	switch what {
	case "ok":
		delete(pm, "_unverified")
		pi["next_action"] = nil
		s.processing(pi, pm, source(pm))
		return s.done(q, pi)
	case "attempts":
		s.achFailed(pi, pm, "payment_method_microdeposit_verification_attempts_exceeded", "You have exceeded the number of allowed verification attempts.")
		r := s.err(400, "invalid_request_error", "payment_method_microdeposit_verification_attempts_exceeded", "", "You have exceeded the number of allowed verification attempts.")
		return r
	case "timeout":
		s.srv.after(asyncDelay, s.microTimeout(str(pi["id"]), str(pm["id"])))
		return s.done(q, pi)
	}
	pi[counter] = toInt(pi[counter]) + 1
	left := limit - toInt(pi[counter])
	if left <= 0 {
		s.achFailed(pi, pm, "payment_method_microdeposit_verification_attempts_exceeded", "You have exceeded the number of allowed verification attempts.")
		return s.err(400, "invalid_request_error", "payment_method_microdeposit_verification_attempts_exceeded", "", "You have exceeded the number of allowed verification attempts.")
	}
	if code != "" {
		return s.err(400, "invalid_request_error", "payment_method_microdeposit_verification_descriptor_code_mismatch", "descriptor_code", fmt.Sprintf("The verification code provided does not match the one sent to the bank account. You have %d verification attempts remaining.", left))
	}
	return s.err(400, "invalid_request_error", "payment_method_microdeposit_verification_amounts_mismatch", "amounts", fmt.Sprintf("The amounts provided do not match the amounts that were sent to the bank account. You have %d verification attempts remaining.", left))
}

// bankCurrency is the one currency a bank method takes.
func bankCurrency(kind string) string {
	if kind == "us_bank_account" {
		return "usd"
	}
	return "eur"
}
