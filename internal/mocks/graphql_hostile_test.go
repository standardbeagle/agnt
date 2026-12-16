package mocks

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

// Hostile GraphQL documents must get a clean GraphQL error, and the mock must
// still answer afterwards. A Go stack overflow is fatal and cannot be
// recovered, so the cases run in a child copy of this test binary: if the
// reader recursed without bound, the child dies and this test fails instead
// of the whole test binary (or, in production, the daemon).
func TestGraphQLHostileInput(t *testing.T) {
	if os.Getenv("AGNT_GQL_HOSTILE_CHILD") == "1" {
		hostileCases(t)
		fmt.Println("CHILD-OK")
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestGraphQLHostileInput$", "-test.count=1", "-test.v")
	cmd.Env = append(os.Environ(), "AGNT_GQL_HOSTILE_CHILD=1")
	cmd.Dir = t.TempDir()
	out, err := cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(out), "CHILD-OK") {
		tail := string(out)
		if len(tail) > 4000 {
			tail = tail[:2000] + "\n…\n" + tail[len(tail)-2000:]
		}
		t.Fatalf("the hostile-input child failed (%v): %s", err, tail)
	}
}

func hostileCases(t *testing.T) {
	// Stripe's expand paths are request input too, and objects refer to each
	// other (an intent's charge points back at the intent).
	st := newRig(t, "stripe")
	pi := st.must(st.stripe("POST", "/v1/payment_intents", "amount=100&currency=usd&confirm=true&payment_method=pm_card_visa"), 200)
	long := strings.TrimSuffix(strings.Repeat("latest_charge.payment_intent.", 30000), ".")
	if out := st.stripe("GET", "/v1/payment_intents/"+str(pi["id"])+"?expand[]="+long, ""); out.Code != 400 || !strings.Contains(out.Raw, "more than 4 levels") {
		t.Fatalf("a long expand path: %d %s", out.Code, clip(out.Raw, 300))
	}
	if out := st.stripe("GET", "/v1/payment_intents/"+str(pi["id"])+"?expand[]=latest_charge.payment_intent.latest_charge.payment_intent", ""); out.Code != 200 {
		t.Fatalf("a four-level expand: %d %s", out.Code, clip(out.Raw, 300))
	}

	r := newRig(t, "braintree")
	alive := func(after string) {
		t.Helper()
		if out := r.gql("query { ping }", nil); dig(out.JSON, "data", "ping") != "pong" {
			t.Fatalf("after %s the mock does not answer ping: %d %s", after, out.Code, out.Raw)
		}
	}
	refused := func(name, query, want string) {
		t.Helper()
		began := time.Now()
		out := r.gql(query, nil)
		if out.Code != 200 || btErrClass(out) != "VALIDATION" || !strings.Contains(out.Raw, want) {
			t.Fatalf("%s: want a VALIDATION error containing %q, got %d %s", name, want, out.Code, clip(out.Raw, 400))
		}
		if d := time.Since(began); d > 10*time.Second {
			t.Fatalf("%s took %v", name, d)
		}
		alive(name)
	}

	refused("a fragment that spreads itself", `query { ping ...A } fragment A on Query { ...A }`, `Cannot spread fragment \"A\" within itself.`)
	refused("an indirect fragment cycle", `query { ping ...A } fragment A on Query { ...B } fragment B on Query { ...A }`, `Cannot spread fragment \"A\" within itself via \"B\".`)
	refused("a cycle in an unused fragment", `query { ping } fragment A on Query { ping ...A }`, `Cannot spread fragment \"A\" within itself.`)
	refused("an unknown fragment", `query { ping ...Nope }`, `Unknown fragment \"Nope\".`)

	// "Billion laughs": each fragment spreads the next twice, 2^30 fields.
	var b strings.Builder
	b.WriteString("query { ...F0 }")
	for i := 0; i < 30; i++ {
		fmt.Fprintf(&b, " fragment F%d on Query { ...F%d ...F%d }", i, i+1, i+1)
	}
	b.WriteString(" fragment F30 on Query { ping }")
	refused("exponential fragment fan-out", b.String(), "fields")

	// About a megabyte of nesting, inside the 2 MiB body cap.
	refused("nested selection sets", "query "+strings.Repeat("{ ping ", 140000), "nested")
	refused("nested list values", "query { ping(x: "+strings.Repeat("[", 900000)+") }", "nested")
	refused("nested object values", "query { ping(x: "+strings.Repeat("{a: ", 300000)+") }", "nested")
	refused("nested inline fragments", "query { "+strings.Repeat("... on Query { ", 70000)+" }", "nested")
	refused("nested type references", "query ($v: "+strings.Repeat("[", 900000)+") { ping }", "nested")

	// Depth that only builds up across fragments: each one is shallow, the
	// expansion is not. Projected against a value that refers to itself.
	b.Reset()
	b.WriteString("query { ...D0 }")
	for i := 0; i < 200; i++ {
		fmt.Fprintf(&b, " fragment D%d on Loop { next { ...D%d } }", i, i+1)
	}
	b.WriteString(" fragment D200 on Loop { __typename }")
	op, frags, err := parseGraphQL(b.String(), "")
	if err != nil {
		t.Fatalf("a deep but finite fragment chain should parse: %v", err)
	}
	loop := map[string]any{"__typename": "Loop"}
	loop["next"] = loop
	x := &gqlExec{vars: map[string]any{}, frags: frags, missing: map[string]bool{}}
	if err := catchGQL(func() { x.project(loop, op.Sel) }); err == nil || !strings.Contains(err.Error(), "nested") {
		t.Fatalf("projection depth is not bounded: %v", err)
	}

	// The body cap: one byte over 2 MiB is refused before it is parsed.
	big, _ := json.Marshal(map[string]any{"query": "query { ping }" + strings.Repeat(" ", maxBody)})
	if out := r.do("braintree", "POST", "/graphql", string(big), "Authorization", btAuth, "Braintree-Version", "2019-01-01"); out.Code != 413 {
		t.Fatalf("an over-limit body: %d %s", out.Code, clip(out.Raw, 200))
	}
	alive("an over-limit body")
}
