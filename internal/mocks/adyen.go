package mocks

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"strconv"
	"strings"
	"time"
)

// Adyen: Checkout API v72 card payments and modifications, built from
// Adyen's published OpenAPI description (github.com/Adyen/adyen-openapi,
// CheckoutService-v72.json) and its public docs: test card numbers,
// result-code testing, error codes, idempotency and HMAC webhook signatures
// (docs.adyen.com/development-resources/...).

func init() { builders["adyen"] = newAdyen }

const adyenVersion = "/v72"

type adyen struct {
	srv      *Server
	payments map[string]object // by pspReference
	byRef    map[string]string // merchant reference -> pspReference
	hmacKey  string            // hex, as the Customer Area gives it
}

func newAdyen(srv *Server) Provider {
	sum := sha256.Sum256([]byte(stableSecret(srv, "adyen-hmac:")))
	p := &adyen{srv: srv, hmacKey: strings.ToUpper(hex.EncodeToString(sum[:]))}
	p.Reset()
	return p
}

func (p *adyen) Reset() { p.payments, p.byRef = map[string]object{}, map[string]string{} }

func (p *adyen) Info() Info {
	return Info{
		Name: "adyen", Title: "Adyen (Checkout API v72)", Kind: "payments", Pro: true,
		Override: []string{
			"REST calls you write yourself: use AGNT_MOCK_ADYEN_URL + /v72 in place of https://checkout-test.adyen.com/v72",
			"An Adyen library pinned to Checkout v72: set its Checkout endpoint to AGNT_MOCK_ADYEN_URL, where your library version takes one. Other API versions answer 501",
		},
		Webhooks: "Standard webhooks, signed as Adyen documents: additionalData.hmacSignature is base64 HMAC-SHA256 over pspReference:originalReference:merchantAccountCode:merchantReference:value:currency:eventCode:success, keyed with the hex key in AGNT_MOCK_ADYEN_HMAC_KEY",
		Limits: []string{
			"Card payments (paymentMethod.type scheme) with the published test card numbers only, raw or with the documented test_ prefix on the encrypted fields. Other payment methods answer 501",
			"No 3D Secure: every card is authorised without a challenge, or refused as the result-code testing table says (paymentMethod.holderName or additionalData.RequestedTestAcquirerResponseCode)",
			"Payments are captured at once unless additionalData.manualCapture is \"true\" or captureDelayHours is set",
			"Modifications answer 201 received and settle in the webhook 2 seconds later; an unknown paymentPspReference answers 422 here",
			"The webhook's paymentMethod brand is worked out from the card number by the mock",
		},
	}
}

func (p *adyen) Env() [][2]string {
	return [][2]string{{envName(p.srv.cfg.Name) + "_HMAC_KEY", p.hmacKey}}
}

// Adyen replays the first response to a repeated idempotency-key
// (docs.adyen.com/development-resources/api-idempotency).
func (p *adyen) Idempotency() *Idempotency {
	return &Idempotency{Header: "Idempotency-Key", Replay: "Idempotency-Key", Methods: "POST", Save: func(s int) bool { return s < 500 }}
}

func (p *adyen) err(status int, code, typ, msg string) Reply {
	psp := p.psp()
	return Reply{Status: status, Body: object{"status": status, "errorCode": code, "message": msg, "errorType": typ, "pspReference": psp}, Header: map[string]string{"pspReference": psp}}
}

func (p *adyen) Fail(q *Req, why Failure, status int, msg string) Reply {
	switch why {
	case FailUnsupported:
		return p.err(501, "000", "internal", msg)
	case FailBadBody:
		return p.err(400, "702", "validation", msg)
	case FailInFlight:
		return p.err(409, "000", "validation", "A request with this idempotency key is in progress.")
	case FailFault:
		return p.err(status, "000", "internal", msg)
	}
	return p.err(status, "000", "security", msg)
}

func (p *adyen) Before(q *Req) *Reply {
	if q.Header.Get("X-API-Key") == "" {
		if u, pw, ok := q.BasicAuth(); !ok || u == "" || pw == "" {
			r := p.err(401, "000", "security", "HTTP Status Response - Unauthorized")
			return &r
		}
	}
	return nil
}

func (p *adyen) Ops() []Op {
	v := adyenVersion
	return []Op{
		{Method: "POST", Path: v + "/payments", Do: p.pay, Note: "Card payments with the published test cards; no 3D Secure or redirects."},
		{Method: "POST", Path: v + "/payments/{paymentPspReference}/captures", Do: p.modify("CAPTURE")},
		{Method: "POST", Path: v + "/payments/{paymentPspReference}/cancels", Do: p.modify("CANCELLATION")},
		{Method: "POST", Path: v + "/payments/{paymentPspReference}/refunds", Do: p.modify("REFUND")},
		{Method: "POST", Path: v + "/payments/{paymentPspReference}/reversals", Do: p.modify("CANCEL_OR_REFUND")},
		{Method: "POST", Path: v + "/cancels", Do: p.cancelByRef, Note: "Cancels by the payment's merchant reference."},
	}
}

func (p *adyen) psp() string { return p.srv.set.ids.str("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", 16) }

func (p *adyen) missing(code, msg string) Reply { return p.err(422, code, "validation", msg) }

func (p *adyen) amount(v any) (int64, string, *Reply) {
	m := asMap(v)
	if m == nil {
		r := p.missing("100", "Required object 'amount' is not provided.")
		return 0, "", &r
	}
	val, cur := toInt(m["value"]), strings.ToUpper(str(m["currency"]))
	if len(cur) != 3 {
		r := p.missing("000", "agnt mock: amount.currency must be a three-letter ISO 4217 code")
		return 0, "", &r
	}
	if val <= 0 {
		r := p.missing("137", "Field 'amount' is not valid")
		return 0, "", &r
	}
	return val, cur, nil
}

// adyenTestCards are the card numbers docs.adyen.com publishes for the test
// platform (development-resources/test-cards-and-credentials/test-card-numbers).
var adyenTestCards = map[string]bool{}

func init() {
	for _, n := range strings.Fields(`370000000000002 5127880999999990 6703444444444449 48710499999999101 4360000001000005
4035501000000008 4035501428146300 8171999927660000 8171999900000000021 6243030000000001 5019555544445555 4571000000000001
36006666333344 6011601160116611 6445644564456445 4687380100010006 4089670000000014 5066991111111118 6062828888666688
3569990010095841 6771798021000008 2222400070000005 5577000055770004 5555444433331111 2222410740360010 5555555555554444
2222410700000002 2222400010000008 2223000048410010 5130290000000009 2222400060000007 2223520443560010 2222400030000004
5100060000000002 2222400050000009 5103221911199245 135410014004955 4400002000000004 4000033003300335 5002510000000013
5413330033003303 6011609900000003 6445645000000002 4988438843884305 4166676667666746 4646464646464644 4000620000000007
4000060000000006 4293189100000008 4988080000000000 4001590000000001 4000180000000002 4000020000000000 4000160000000004
4002690000000008 4400000000000008 4484600000000004 4607000000000009 4977949494949497 4000640000000005 4003550000000003
4000760000000001 40173400000000031 4005519000000006 4131840000000003 4151500000000008 4199350000000002 4001020000000009
4013250000000000006 371449635398431 4871049999999910 6250947000000014 6250946000000016 30569309025904 6011111111111117
3566111111111113 5000550000000029 5454545454545454 4917610000000000`) {
		adyenTestCards[n] = true
	}
}

// adyenRefusals is the result-code testing table: holderName and
// RequestedTestAcquirerResponseCode values, and what they trigger
// (docs.adyen.com/development-resources/testing/result-codes).
var adyenRefusals = []struct{ reason, result, holder, code string }{
	{"Unknown", "Error", "UNKNOWN", "0"}, {"", "Authorised", "APPROVED", "1"}, {"Refused", "Refused", "DECLINED", "2"},
	{"Referral", "Refused", "REFERRAL", "3"}, {"Acquirer Error", "Error", "ERROR", "4"}, {"Blocked Card", "Refused", "BLOCK_CARD", "5"},
	{"Expired Card", "Refused", "CARD_EXPIRED", "6"}, {"Invalid Amount", "Refused", "INVALID_AMOUNT", "7"},
	{"Invalid Card Number", "Refused", "INVALID_CARD_NUMBER", "8"}, {"Issuer Unavailable", "Refused", "ISSUER_UNAVAILABLE", "9"},
	{"Not supported", "Refused", "NOT_SUPPORTED", "10"}, {"3D Not Authenticated", "Refused", "NOT_3D_AUTHENTICATED", "11"},
	{"Not enough balance", "Refused", "NOT_ENOUGH_BALANCE", "12"}, {"", "Received", "PENDING", "13"},
	{"Acquirer Fraud", "Refused", "ACQUIRER_FRAUD", "14"}, {"Cancelled", "Refused", "CANCELLED", "15"},
	{"Shopper Cancelled", "Refused", "SHOPPER_CANCELLED", "16"}, {"Invalid Pin", "Refused", "INVALID_PIN", "17"},
	{"Pin tries exceeded", "Refused", "PIN_TRIES_EXCEEDED", "18"}, {"Pin validation not possible", "Refused", "PIN_VALIDATION_NOT_POSSIBLE", "19"},
	{"FRAUD", "Refused", "FRAUD", "20"}, {"Not Submitted", "Refused", "NOT_SUBMITTED", "21"},
	{"FRAUD-CANCELLED", "Cancelled", "FRAUD_CANCELLED", "22"}, {"Transaction Not Permitted", "Refused", "TRANSACTION_NOT_PERMITTED", "23"},
	{"CVC Declined", "Refused", "CVC_DECLINED", "24"}, {"Restricted Card", "Refused", "RESTRICTED_CARD", "25"},
	{"Revocation Of Auth", "Refused", "REVOCATION_OF_AUTH", "26"}, {"Declined Non Generic", "Refused", "DECLINED_NON_GENERIC", "27"},
	{"Withdrawal amount exceeded", "Refused", "WITHDRAWAL_AMOUNT_EXCEEDED", "28"}, {"Withdrawal count exceeded", "Refused", "WITHDRAWAL_COUNT_EXCEEDED", "29"},
	{"Issuer Suspected Fraud", "Refused", "ISSUER_SUSPECTED_FRAUD", "31"}, {"AVS Declined", "Refused", "AVS_DECLINED", "32"},
	{"Card requires online pin", "Refused", "PIN_REQUIRED", "33"}, {"No checking account available on Card", "Refused", "NO_CHECKING_ACCOUNT_AVAILABLE_ON_CARD", "34"},
	{"No savings account available on Card", "Refused", "NO_SAVINGS_ACCOUNT_AVAILABLE_ON_CARD", "35"}, {"Mobile PIN required", "Refused", "MOBILE_PIN_REQUIRED", "36"},
	{"Contactless fallback", "Refused", "CONTACTLESS_FALLBACK", "37"}, {"Authentication required", "Refused", "AUTHENTICATION_REQUIRED", "38"},
	{"RReq not received from DS", "Refused", "RREQ_NOT_RECEIVED", "39"}, {"Current AID is in Penalty Box.", "Refused", "BAN_CURRENT_AID", "40"},
	{"CVM Required Restart Payment", "Refused", "CVM_REQUIRED_RESTART_PAYMENT", "41"}, {"3DS Authentication Error", "Refused", "THREED_SECURE_AUTHENTICATION_ERROR", "42"},
	{"Online PIN required", "Refused", "ONLINE_PIN_REQUIRED", "43"}, {"Try another interface", "Refused", "TRY_ANOTHER_INTERFACE", "44"},
	{"Chip downgrade mode", "Refused", "CHIP_DOWNGRADE_MODE", "45"}, {"Transaction blocked by Adyen to prevent excessive retry fees", "Refused", "ERPS_BLOCK", "46"},
}

// adyenBrand is the mock's guess at the card's variant from its number.
func adyenBrand(n string) string {
	switch {
	case strings.HasPrefix(n, "34") || strings.HasPrefix(n, "37"):
		return "amex"
	case strings.HasPrefix(n, "4"):
		return "visa"
	case n[0] == '5' && n[1] >= '1' && n[1] <= '5' || strings.HasPrefix(n, "22") || strings.HasPrefix(n, "23") || strings.HasPrefix(n, "24") || strings.HasPrefix(n, "25") || strings.HasPrefix(n, "26") || strings.HasPrefix(n, "27"):
		return "mc"
	case strings.HasPrefix(n, "6011") || strings.HasPrefix(n, "644") || strings.HasPrefix(n, "645") || strings.HasPrefix(n, "65"):
		return "discover"
	case strings.HasPrefix(n, "62"):
		return "cup"
	case strings.HasPrefix(n, "35"):
		return "jcb"
	case strings.HasPrefix(n, "30") || strings.HasPrefix(n, "36") || strings.HasPrefix(n, "38"):
		return "diners"
	}
	return "maestro"
}

func (p *adyen) pay(q *Req) Reply {
	if str(q.Form["merchantAccount"]) == "" {
		return p.missing("901", "Invalid Merchant Account")
	}
	val, cur, bad := p.amount(q.Form["amount"])
	if bad != nil {
		return *bad
	}
	ref := str(q.Form["reference"])
	if ref == "" {
		return p.missing("130", "Reference Missing")
	}
	pm := asMap(q.Form["paymentMethod"])
	if pm == nil {
		return p.missing("000", "agnt mock: paymentMethod is required")
	}
	if t := str(pm["type"]); t != "scheme" && t != "" {
		return p.Fail(q, FailUnsupported, 501, "agnt mock: paymentMethod.type "+clip(t, 40)+" is not supported by the Adyen mock; it takes card payments (scheme) with the published test cards. Nothing was done")
	}
	num := str(pm["number"])
	if enc := str(pm["encryptedCardNumber"]); enc != "" {
		if !strings.HasPrefix(enc, "test_") {
			return p.Fail(q, FailUnsupported, 501, "agnt mock: card details encrypted by Adyen's client cannot be read by the mock; use the documented test_ prefix (encryptedCardNumber: test_<test card number>). Nothing was done")
		}
		num = strings.TrimPrefix(enc, "test_")
	}
	if pm["storedPaymentMethodId"] != nil || pm["recurringDetailReference"] != nil {
		return p.Fail(q, FailUnsupported, 501, "agnt mock: stored payment methods are not supported. Nothing was done")
	}
	num = strings.ReplaceAll(num, " ", "")
	if !adyenTestCards[num] {
		// Never echo or log what might be a real card number.
		q.Note("card number is not one of Adyen's published test cards; refused and not recorded")
		return p.missing("101", "Invalid card number")
	}
	result, reason, code := "Authorised", "", ""
	trigger := str(pm["holderName"])
	if c := str(dig(q.Form, "additionalData", "RequestedTestAcquirerResponseCode")); c != "" {
		trigger = "\x00" + c
	}
	for _, r := range adyenRefusals {
		if trigger == r.holder || trigger == "\x00"+r.code {
			result, reason, code = r.result, r.reason, r.code
			q.Note("result-code test value %s: %s %s", r.holder, r.result, r.reason)
			break
		}
	}
	psp := p.psp()
	manual := str(dig(q.Form, "additionalData", "manualCapture")) == "true" || toInt(q.Form["captureDelayHours"]) > 0
	pay := object{"pspReference": psp, "merchantReference": ref, "merchantAccount": q.Form["merchantAccount"], "value": val, "currency": cur,
		"result": result, "brand": adyenBrand(num), "captured": int64(0), "refunded": int64(0), "state": "authorised"}
	out := object{"pspReference": psp, "resultCode": result, "merchantReference": ref, "amount": object{"value": val, "currency": cur},
		"paymentMethod": object{"type": "scheme", "brand": pay["brand"]}}
	if reason != "" {
		out["refusalReason"], out["refusalReasonCode"] = reason, code
	}
	ok := result == "Authorised"
	if ok {
		p.payments[psp] = pay
		p.byRef[ref] = psp
		if !manual {
			pay["captured"] = val
		}
	}
	if result != "Received" {
		p.notify("AUTHORISATION", pay, psp, "", val, ok, reason)
	}
	return Reply{Status: 200, Body: out}
}

func (p *adyen) modify(event string) func(q *Req) Reply {
	return func(q *Req) Reply {
		if str(q.Form["merchantAccount"]) == "" {
			return p.missing("901", "Invalid Merchant Account")
		}
		id := q.Path["paymentPspReference"]
		pay := p.payments[id]
		if pay == nil {
			return p.missing("000", "agnt mock: no payment with pspReference "+clip(redact(id), 40)+" (Adyen may accept the request and report the failure in the webhook)")
		}
		val, cur := toInt(pay["value"]), str(pay["currency"])
		if event == "CAPTURE" || event == "REFUND" {
			v, c, bad := p.amount(q.Form["amount"])
			if bad != nil {
				return *bad
			}
			val, cur = v, c
		}
		psp := p.psp()
		resp := object{"merchantAccount": q.Form["merchantAccount"], "paymentPspReference": id, "pspReference": psp, "status": "received"}
		if v := str(q.Form["reference"]); v != "" {
			resp["reference"] = v
		}
		if event == "CAPTURE" || event == "REFUND" {
			resp["amount"] = object{"value": val, "currency": cur}
		}
		p.srv.after(asyncDelay, func() { p.settle(event, pay, psp, val, cur) })
		return Reply{Status: 201, Body: resp}
	}
}

func (p *adyen) cancelByRef(q *Req) Reply {
	if str(q.Form["merchantAccount"]) == "" {
		return p.missing("901", "Invalid Merchant Account")
	}
	ref := str(q.Form["paymentReference"])
	if ref == "" {
		return p.missing("000", "agnt mock: paymentReference is required")
	}
	psp := p.psp()
	resp := object{"merchantAccount": q.Form["merchantAccount"], "paymentReference": ref, "pspReference": psp, "status": "received"}
	if v := str(q.Form["reference"]); v != "" {
		resp["reference"] = v
	}
	if pay := p.payments[p.byRef[ref]]; pay != nil {
		p.srv.after(asyncDelay, func() { p.settle("CANCELLATION", pay, psp, toInt(pay["value"]), str(pay["currency"])) })
	} else {
		q.Note("no payment with reference %s: the CANCELLATION webhook reports a failure", clip(redact(ref), 40))
		pay := object{"pspReference": "", "merchantReference": ref, "merchantAccount": q.Form["merchantAccount"], "currency": "EUR", "brand": ""}
		p.srv.after(asyncDelay, func() { p.notify("CANCELLATION", pay, psp, "", 0, false, "Unknown payment reference") })
	}
	return Reply{Status: 201, Body: resp}
}

// settle decides a modification and sends its webhook.
func (p *adyen) settle(event string, pay object, psp string, val int64, cur string) {
	total, captured, refunded := toInt(pay["value"]), toInt(pay["captured"]), toInt(pay["refunded"])
	ok, reason := true, ""
	switch event {
	case "CAPTURE":
		switch {
		case pay["state"] != "authorised":
			ok, reason = false, "Payment is "+str(pay["state"])
		case captured+val > total:
			ok, reason = false, "Insufficient balance on payment"
		default:
			pay["captured"] = captured + val
		}
	case "CANCELLATION":
		switch {
		case pay["state"] != "authorised":
			ok, reason = false, "Payment is "+str(pay["state"])
		case captured > 0:
			ok, reason = false, "Payment is already captured"
		default:
			pay["state"] = "cancelled"
		}
	case "REFUND":
		switch {
		case cur != pay["currency"]:
			ok, reason = false, "Currency mismatch"
		case refunded+val > captured:
			ok, reason = false, "Insufficient balance on payment"
		default:
			pay["refunded"] = refunded + val
		}
	case "CANCEL_OR_REFUND":
		if captured > 0 {
			if refunded >= captured {
				ok, reason = false, "Payment is already refunded"
			} else {
				pay["refunded"] = captured
				val = captured - refunded
			}
		} else if pay["state"] == "authorised" {
			pay["state"] = "cancelled"
		} else {
			ok, reason = false, "Payment is "+str(pay["state"])
		}
	}
	p.notify(event, pay, psp, str(pay["pspReference"]), val, ok, reason)
}

// notify sends a standard webhook with one NotificationRequestItem, signed as
// Adyen documents (development-resources/webhooks/secure-webhooks/verify-hmac-signatures).
func (p *adyen) notify(event string, pay object, psp, original string, val int64, ok bool, reason string) {
	success := strconv.FormatBool(ok)
	cur := str(pay["currency"])
	item := object{"amount": object{"value": val, "currency": cur}, "pspReference": psp, "eventCode": event,
		"eventDate": p.srv.set.Now().Format("2006-01-02T15:04:05.000-07:00"), "merchantAccountCode": pay["merchantAccount"],
		"merchantReference": pay["merchantReference"], "paymentMethod": pay["brand"], "success": success}
	if original != "" {
		item["originalReference"] = original
	}
	if reason != "" {
		item["reason"] = reason
	}
	if event == "AUTHORISATION" && ok {
		item["operations"] = []any{"CANCEL", "CAPTURE", "REFUND"}
	}
	item["additionalData"] = object{"hmacSignature": adyenSign(p.hmacKey, adyenSigning(psp, original, str(pay["merchantAccount"]), str(pay["merchantReference"]), val, cur, event, success))}
	body, _ := json.Marshal(object{"live": "false", "notificationItems": []any{object{"NotificationRequestItem": item}}})
	p.srv.set.hooks.Emit(&Event{ID: psp, Service: p.srv.cfg.Name, Type: event, URL: p.srv.cfg.Webhook, Body: body, CType: "application/json",
		Sign: func([]byte, time.Time) map[string]string { return nil }})
}

// adyenSigning is the payload Adyen's docs give for the HMAC.
func adyenSigning(psp, original, merchant, ref string, val int64, cur, event, success string) string {
	return strings.Join([]string{psp, original, merchant, ref, strconv.FormatInt(val, 10), cur, event, success}, ":")
}

func adyenSign(hexKey, payload string) string {
	key, _ := hex.DecodeString(hexKey)
	m := hmac.New(sha256.New, key)
	m.Write([]byte(payload))
	return base64.StdEncoding.EncodeToString(m.Sum(nil))
}
