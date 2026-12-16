package mocks

import (
	"net/http/httptest"
	"testing"
)

// A handler returns live state (a stored refund); the body is encoded after
// the server lock is released, while a delayed settle may change that state.
// The reply must therefore not share memory with what the provider stores.
// Without detach this fails every time; the race it prevents shows only
// when a settle lands in a narrow window, so -race alone catches it rarely.
func TestReplyDoesNotShareProviderState(t *testing.T) {
	r := newRig(t, "square")
	p := asMap(r.must(r.square("POST", "/v2/payments", `{"idempotency_key":"d1","source_id":"cnon:card-nonce-ok","amount_money":{"amount":500,"currency":"USD"}}`), 200)["payment"])
	rf := asMap(r.must(r.square("POST", "/v2/refunds", `{"idempotency_key":"d2","payment_id":"`+str(p["id"])+`","amount_money":{"amount":100,"currency":"USD"}}`), 200)["refund"])
	id := str(rf["id"])

	srv := r.set.servers["square"]
	if srv == nil {
		t.Fatal("premise broken: no square server in the set")
	}
	hr := httptest.NewRequest("GET", "/v2/refunds/"+id, nil)
	hr.Header.Set("Authorization", sqTok)
	hr.Header.Set("Square-Version", "2026-12-16")
	q := &Req{Request: hr, Query: hr.URL.Query(), Path: map[string]string{}, Form: map[string]any{}}
	reply, lost := srv.answer(q, &Call{})
	if lost || reply.Status != 200 {
		t.Fatalf("premise broken: GET refund answered %d (lost %v)", reply.Status, lost)
	}
	got, _ := reply.Body.(object)["refund"].(object)
	if got == nil || got["id"] != id {
		t.Fatalf("premise broken: reply has no refund %s: %v", id, reply.Body)
	}

	srv.mu.Lock()
	stored := srv.prov.(*square).refunds[id]
	stored["status"] = "MUTATED_AFTER_REPLY"
	srv.mu.Unlock()
	if got["status"] == "MUTATED_AFTER_REPLY" {
		t.Fatal("the reply body aliases the stored refund: a later settle changes it while it is being encoded")
	}
}
