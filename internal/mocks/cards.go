package mocks

import "strings"

// testCard is a published test card and what the mock does with it.
type testCard struct {
	number, brand, funding, country string
	pms                             []string

	// code and decline are the documented refusal. message is the mock's
	// wording.
	code, decline, message string
	// attaches: the card can be saved to a customer and then fails to charge.
	attaches bool
	// auth is when 3-D Secure is needed: "always", "unless_set_up" or "".
	auth string
	// refund is how a refund of this card ends: "pending" or "fails".
	refund string
	// kind is the payment method type when it is not a card; slow ones take
	// minutes to settle.
	kind string
	slow bool
	// stall: the debit stays processing; microFail: microdeposits can't be
	// sent to the account.
	stall, microFail bool
	// dispute opens a dispute with this reason after the charge.
	dispute string
}

func (c *testCard) last4() string { return c.number[len(c.number)-4:] }

const declinedMsg = "Your card was declined."

// specialCards do something other than succeed.
var specialCards = []testCard{
	{number: "4000000000000002", pms: []string{"pm_card_visa_chargeDeclined"}, code: "card_declined", decline: "generic_decline", message: declinedMsg},
	{number: "4000000000009995", pms: []string{"pm_card_visa_chargeDeclinedInsufficientFunds"}, code: "card_declined", decline: "insufficient_funds", message: "Your card has insufficient funds."},
	{number: "4000000000009987", pms: []string{"pm_card_visa_chargeDeclinedLostCard"}, code: "card_declined", decline: "lost_card", message: declinedMsg},
	{number: "4000000000009979", pms: []string{"pm_card_visa_chargeDeclinedStolenCard"}, code: "card_declined", decline: "stolen_card", message: declinedMsg},
	{number: "4000000000000069", pms: []string{"pm_card_chargeDeclinedExpiredCard"}, code: "expired_card", message: "Your card has expired."},
	{number: "4000000000000127", pms: []string{"pm_card_chargeDeclinedIncorrectCvc"}, code: "incorrect_cvc", message: "Your card's security code is incorrect."},
	{number: "4000000000000119", pms: []string{"pm_card_chargeDeclinedProcessingError"}, code: "processing_error", message: "An error occurred while processing your card. Try again in a little bit."},
	{number: "4000000000006975", pms: []string{"pm_card_visa_chargeDeclinedVelocityLimitExceeded"}, code: "card_declined", decline: "card_velocity_exceeded", message: declinedMsg},
	{number: "4000000000000341", pms: []string{"pm_card_chargeCustomerFail"}, code: "card_declined", decline: "generic_decline", message: declinedMsg, attaches: true},
	{number: "4000002760003184", pms: []string{"pm_card_authenticationRequired"}, auth: "always"},
	{number: "4000002500003155", pms: []string{"pm_card_authenticationRequiredOnSetup"}, auth: "unless_set_up"},
	{number: "4000000000003220", pms: []string{"pm_card_threeDSecure2Required"}, auth: "always"},
	{number: "4000008400001629", pms: []string{"pm_card_threeDSecureRequiredChargeDeclined"}, auth: "always", code: "card_declined", decline: "generic_decline", message: declinedMsg, attaches: true},
	{number: "4000000000007726", pms: []string{"pm_card_pendingRefund"}, refund: "pending"},
	{number: "4000000000005126", pms: []string{"pm_card_refundFail"}, refund: "fails"},
	{number: "4000000000000259", pms: []string{"pm_card_createDispute"}, dispute: "fraudulent"},
	{number: "4000000000002685", pms: []string{"pm_card_createDisputeProductNotReceived"}, dispute: "product_not_received"},
}

var (
	testCards = map[string]*testCard{} // every published number; nil = known, not reproduced
	cardByPM  = map[string]*testCard{}
)

func init() {
	for _, n := range otherTestCards {
		testCards[n] = nil
	}
	for _, list := range [][]testCard{plainCards, specialCards} {
		for i := range list {
			c := &list[i]
			if c.brand == "" {
				c.brand, c.funding, c.country = "visa", "credit", "US"
			}
			testCards[c.number] = c
			for _, pm := range c.pms {
				cardByPM[pm] = c
				// tok_x names the same card as pm_card_x.
				cardByPM["tok_"+strings.TrimPrefix(pm, "pm_card_")] = c
			}
		}
	}
}

// TestValues returns fresh maps of published provider sandbox values for bindings.
func TestValues() map[string]map[string]string {
	stripe := map[string]string{
		"card_visa":               "4242424242424242",
		"card_declined":           "4000000000000002",
		"card_insufficient_funds": "4000000000009995",
		"card_3ds":                "4000002760003184",
		"card_3ds_declined":       "4000008400001629",
	}
	for id := range cardByPM {
		if strings.HasPrefix(id, "pm_card_") {
			stripe[id] = id
		}
	}
	return map[string]map[string]string{"stripe": stripe, "postmark": {"token": "POSTMARK_API_TEST"}}
}
