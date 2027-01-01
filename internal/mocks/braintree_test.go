package mocks

import (
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

var btAuth = "Basic " + base64.StdEncoding.EncodeToString([]byte("pubkey:privkey"))

// gql sends a GraphQL request the way Braintree's API guide shows.
func (r *rig) gql(query string, vars map[string]any) reply {
	r.t.Helper()
	b, _ := json.Marshal(map[string]any{"query": query, "variables": vars})
	return r.do("braintree", "POST", "/graphql", string(b), "Authorization", btAuth, "Braintree-Version", "2019-01-01")
}

func btErrClass(p reply) string {
	return str(dig(asList(p.JSON["errors"])[0], "extensions", "errorClass"))
}

const btTxFields = `transaction { id legacyId status amount { value currencyCode } paymentMethodSnapshot { __typename ... on CreditCardDetails { brandCode last4 } } statusHistory { __typename ... on PaymentStatusEvent { status } } processorAuthorizationResponse { legacyCode } }`

func TestBraintree(t *testing.T) {
	t.Parallel() // the refund or debit settles in real time, over real sockets
	r := newRig(t, "braintree")
	charge := func(field, nonce, amount string) map[string]any {
		t.Helper()
		out := r.must(r.gql(`mutation ($input: ChargePaymentMethodInput!) { `+field+`(input: $input) { clientMutationId `+btTxFields+` } }`,
			map[string]any{"input": map[string]any{"clientMutationId": "c1", "paymentMethodId": nonce, "transaction": map[string]any{"amount": amount}}}), 200)
		if out["errors"] != nil {
			t.Fatalf("%s %s %s: %v", field, nonce, amount, out["errors"])
		}
		return asMap(dig(out, "data", field, "transaction"))
	}

	t.Run("ping, as the guide shows", func(t *testing.T) {
		out := r.must(r.gql("query { ping }", nil), 200)
		if dig(out, "data", "ping") != "pong" || dig(out, "extensions", "requestId") == nil {
			t.Fatalf("ping: %v", out)
		}
	})

	t.Run("auth and version are checked", func(t *testing.T) {
		if out := r.do("braintree", "POST", "/graphql", `{"query":"query { ping }"}`, "Braintree-Version", "2019-01-01"); btErrClass(out) != "AUTHENTICATION" {
			t.Fatalf("no auth: %s", out.Raw)
		}
		if out := r.do("braintree", "POST", "/graphql", `{"query":"query { ping }"}`, "Authorization", btAuth); btErrClass(out) != "VALIDATION" {
			t.Fatalf("no version: %s", out.Raw)
		}
		out := r.do("braintree", "POST", "/graphql", `{"query":"mutation { voidTransaction(input: {transactionId: \"x\"}) { clientMutationId } }"}`, "Authorization", "Bearer tokenization_key", "Braintree-Version", "2019-01-01")
		if btErrClass(out) != "AUTHORIZATION" {
			t.Fatalf("tokenization key moving money: %s", out.Raw)
		}
	})

	t.Run("sale settles; selection is projected", func(t *testing.T) {
		tx := charge("chargePaymentMethod", "fake-valid-mastercard-nonce", "11.23")
		if tx["status"] != "SUBMITTED_FOR_SETTLEMENT" || dig(tx, "amount", "value") != "11.23" || dig(tx, "paymentMethodSnapshot", "brandCode") != "MASTERCARD" {
			t.Fatalf("sale: %v", tx)
		}
		if _, extra := tx["createdAt"]; extra {
			t.Fatal("a field nobody asked for was returned")
		}
		if h := asList(tx["statusHistory"]); len(h) != 2 || dig(h[0], "__typename") != "SubmittedForSettlementEvent" {
			t.Fatalf("history: %v", h)
		}
	})

	t.Run("aliases and two mutations in one call", func(t *testing.T) {
		out := r.must(r.gql(`mutation twoChargesAtOnce($tx1: ChargePaymentMethodInput!, $tx2: ChargePaymentMethodInput!) { firstTransaction: chargePaymentMethod(input: $tx1) { transaction { amount { value currencyIsoCode } } } secondTransaction: chargePaymentMethod(input: $tx2) { transaction { amount { value currencyIsoCode } } } }`,
			map[string]any{"tx1": map[string]any{"paymentMethodId": "fake-valid-visa-nonce", "transaction": map[string]any{"amount": "11.25"}}, "tx2": map[string]any{"paymentMethodId": "fake-valid-amex-nonce", "transaction": map[string]any{"amount": "11.23"}}}), 200)
		if dig(out, "data", "firstTransaction", "transaction", "amount", "value") != "11.25" || dig(out, "data", "secondTransaction", "transaction", "amount", "currencyIsoCode") != "USD" {
			t.Fatalf("aliases: %v", out)
		}
	})

	t.Run("sandbox test amounts", func(t *testing.T) {
		for amount, want := range map[string][2]string{"2000.00": {"PROCESSOR_DECLINED", "2000"}, "2046.10": {"PROCESSOR_DECLINED", "2046"}, "3000.00": {"FAILED", "3000"}, "5001.00": {"GATEWAY_REJECTED", ""}} {
			tx := charge("chargePaymentMethod", "fake-valid-nonce", amount)
			if tx["status"] != want[0] || (want[1] != "" && dig(tx, "processorAuthorizationResponse", "legacyCode") != want[1]) {
				t.Fatalf("%s: %v", amount, tx)
			}
		}
	})

	t.Run("authorize, capture less, void", func(t *testing.T) {
		tx := charge("authorizePaymentMethod", "fake-valid-visa-nonce", "50.00")
		if tx["status"] != "AUTHORIZED" {
			t.Fatalf("authorize: %v", tx)
		}
		out := r.must(r.gql(`mutation { captureTransaction(input: {transactionId: "`+str(tx["id"])+`", transaction: {amount: "40.00"}}) { transaction { status amount { value } } } }`, nil), 200)
		if dig(out, "data", "captureTransaction", "transaction", "status") != "SUBMITTED_FOR_SETTLEMENT" || dig(out, "data", "captureTransaction", "transaction", "amount", "value") != "40.00" {
			t.Fatalf("capture: %v", out)
		}
		again := r.must(r.gql(`mutation { captureTransaction(input: {transactionId: "`+str(tx["id"])+`"}) { transaction { status } } }`, nil), 200)
		if btErrClass(reply{JSON: again}) != "VALIDATION" || dig(again, "data", "captureTransaction") != nil {
			t.Fatalf("second capture: %v", again)
		}
		v := r.must(r.gql(`mutation { voidTransaction(input: {transactionId: "`+str(tx["id"])+`"}) { transaction { status } } }`, nil), 200)
		if dig(v, "data", "voidTransaction", "transaction", "status") != "VOIDED" {
			t.Fatalf("void: %v", v)
		}
		if out := r.must(r.gql(`mutation { voidTransaction(input: {transactionId: "nope"}) { transaction { status } } }`, nil), 200); btErrClass(reply{JSON: out}) != "NOT_FOUND" {
			t.Fatalf("unknown id: %v", out)
		}
	})

	t.Run("apiRequestKey returns the same transaction", func(t *testing.T) {
		in := map[string]any{"input": map[string]any{"apiRequestKey": "k1", "paymentMethodId": "fake-valid-nonce", "transaction": map[string]any{"amount": "9.00"}}}
		q := `mutation ($input: ChargePaymentMethodInput!) { chargePaymentMethod(input: $input) { transaction { id } } }`
		a := r.must(r.gql(q, in), 200)
		b := r.must(r.gql(q, in), 200)
		if dig(a, "data", "chargePaymentMethod", "transaction", "id") != dig(b, "data", "chargePaymentMethod", "transaction", "id") {
			t.Fatal("a repeated apiRequestKey made a second transaction")
		}
		in["input"].(map[string]any)["transaction"] = map[string]any{"amount": "10.00"}
		if out := r.must(r.gql(q, in), 200); btErrClass(reply{JSON: out}) != "VALIDATION" {
			t.Fatalf("changed input: %v", out)
		}
	})

	t.Run("other nonces and fields are refused loudly", func(t *testing.T) {
		out := r.must(r.gql(`mutation { chargePaymentMethod(input: {paymentMethodId: "4111111111111111", transaction: {amount: "1.00"}}) { transaction { id } } }`, nil), 200)
		if dig(asList(out["errors"])[0], "extensions", "legacyCode") != "91565" || strings.Contains(r.gql("query { ping }", nil).Raw, "4111111111111111") {
			t.Fatalf("card-shaped id: %v", out)
		}
		out = r.must(r.gql(`mutation { chargePaymentMethod(input: {paymentMethodId: "fake-paypal-one-time-nonce", transaction: {amount: "1.00"}}) { transaction { id } } }`, nil), 200)
		if btErrClass(reply{JSON: out}) != "NOT_IMPLEMENTED" {
			t.Fatalf("paypal nonce: %v", out)
		}
		if p := r.gql(`mutation { vaultPaymentMethod(input: {paymentMethodId: "fake-valid-nonce"}) { clientMutationId } ping2: chargePaymentMethod(input: {paymentMethodId: "fake-valid-nonce", transaction: {amount: "1.00"}}) { clientMutationId } }`, nil); p.Code != 501 || !strings.Contains(p.Raw, "agnt mock") {
			t.Fatalf("vaultPaymentMethod: %d %s", p.Code, p.Raw)
		}
		if p := r.gql(`query { notAField }`, nil); p.Code != 200 || btErrClass(p) != "VALIDATION" {
			t.Fatalf("unknown field: %d %s", p.Code, p.Raw)
		}
		if p := r.gql(`query { ping `, nil); btErrClass(p) != "VALIDATION" || dig(asList(p.JSON["errors"])[0], "locations") == nil {
			t.Fatalf("syntax error: %s", p.Raw)
		}
	})

	t.Run("refund after settlement, reverse", func(t *testing.T) {
		tx := charge("chargePaymentMethod", "fake-valid-visa-nonce", "30.00")
		id := str(tx["id"])
		early := r.must(r.gql(`mutation { refundTransaction(input: {transactionId: "`+id+`"}) { refund { id } } }`, nil), 200)
		if btErrClass(reply{JSON: early}) != "VALIDATION" {
			t.Fatalf("refund before settlement: %v", early)
		}
		wait.Until(t, "Braintree settlement", func() bool {
			srv := r.set.Server("braintree")
			srv.mu.Lock()
			st := srv.prov.(*braintree).txns[id]["status"]
			srv.mu.Unlock()
			return st == "SETTLED"
		}, wait.Within(6*time.Second))
		out := r.must(r.gql(`mutation { refundTransaction(input: {transactionId: "`+id+`", refund: {amount: "10.00"}}) { refund { status amount { value } refundedTransaction { id } } } }`, nil), 200)
		if dig(out, "data", "refundTransaction", "refund", "amount", "value") != "10.00" || dig(out, "data", "refundTransaction", "refund", "refundedTransaction", "id") != id {
			t.Fatalf("refund: %v", out)
		}
		if over := r.must(r.gql(`mutation { refundTransaction(input: {transactionId: "`+id+`", refund: {amount: "25.00"}}) { refund { id } } }`, nil), 200); btErrClass(reply{JSON: over}) != "VALIDATION" {
			t.Fatalf("over-refund: %v", over)
		}
		a := charge("authorizePaymentMethod", "fake-valid-nonce", "5.00")
		rev := r.must(r.gql(`mutation { reverseTransaction(input: {transactionId: "`+str(a["id"])+`"}) { reversal { __typename ... on Transaction { status } } } }`, nil), 200)
		if dig(rev, "data", "reverseTransaction", "reversal", "__typename") != "Transaction" || dig(rev, "data", "reverseTransaction", "reversal", "status") != "VOIDED" {
			t.Fatalf("reverse: %v", rev)
		}
	})
}
