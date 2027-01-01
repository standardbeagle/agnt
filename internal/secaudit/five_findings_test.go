package secaudit

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/standardbeagle/agnt/internal/testutil/bubble"
)

func fastBudget() Budget { return Budget{MaxRatePerSec: 50, MaxConcurrency: 4} }

func outcome(rep *APIReport, check string) CheckOutcome {
	for _, c := range rep.Checks {
		if c.Check == check {
			return c
		}
	}
	return CheckOutcome{}
}

// signedInApp answers 401 to every request that does not carry the session
// header, and a plain JSON body to every request that does.
func signedInApp(session string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Type", "application/json")
		if r.Header.Get("Authorization") != session {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":"unauthorized"}`))
			return
		}
		_, _ = w.Write([]byte(`{"data":{"items":[]}}`))
	})
}

func walledEndpoints() []Endpoint {
	return []Endpoint{
		{Method: "GET", Path: "/api/items?q=1"},
		{Method: "POST", Path: "/graphql", SampleBody: `{"query":"{items{id}}"}`, ContentType: "application/json"},
	}
}

// A1: a check whose every answer was 401 never reached the code it tests. It
// must read not tested (needs a session), never passed.
func TestRun_AllAnswers401ReadNotTestedNotPassed(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		srv := bubble.Serve(t, signedInApp("Bearer good"))
		defer srv.Close()
		rep := Run(context.Background(), loopbackTarget(t, srv), walledEndpoints(), Config{Budget: fastBudget(), Consent: Consent{StateChanging: true}})

		for _, c := range []string{"cors", "method-tampering", "sql-injection", "mass-assignment", "type-confusion", "oversized-body", "csrf-origin", "graphql-introspection", "verbose-errors", "stored-xss"} {
			o := outcome(rep, c)
			if o.Status != StatusNotTested {
				t.Errorf("%s: status %s, want not_tested (every answer was 401)", c, o.Status)
				continue
			}
			if !strings.Contains(o.Reason, "needs a session") {
				t.Errorf("%s: reason %q should say it needs a session", c, o.Reason)
			}
		}
		// Still true on a 401: its headers are real, and a refusal is missing-auth's pass.
		if o := outcome(rep, "security-headers"); o.Status != StatusPassed {
			t.Errorf("security-headers: %s, want passed", o.Status)
		}
		for _, f := range rep.Findings {
			if f.Status == StatusPassed && f.Check == "cors" {
				t.Errorf("a cors finding still reads passed: %+v", f)
			}
		}
	})
}

// The authenticated half: a supplied session reaches the code behind sign-in,
// runs the JWT checks, and never appears in the report.
func TestRun_SuppliedSessionReachesSignedInCode(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		tok := sampleJWT()
		srv := bubble.Serve(t, signedInApp("Bearer "+tok))
		defer srv.Close()
		rep := Run(context.Background(), loopbackTarget(t, srv), walledEndpoints(), Config{
			Budget: fastBudget(), Consent: Consent{StateChanging: true},
			Session: &Session{Header: "Authorization", Value: "Bearer " + tok},
		})
		for _, c := range []string{"cors", "method-tampering", "sql-injection", "graphql-introspection"} {
			o := outcome(rep, c)
			if o.Status != StatusPassed {
				t.Errorf("%s: %s (%s), want passed with the session", c, o.Status, o.Reason)
			}
			if o.ExercisedAs != ExercisedSuppliedSession {
				t.Errorf("%s: exercised_as %q, want %q", c, o.ExercisedAs, ExercisedSuppliedSession)
			}
		}
		if o := outcome(rep, "jwt"); o.Status == StatusNotTested {
			t.Errorf("jwt should run on the supplied bearer JWT, got not_tested: %s", o.Reason)
		}
		raw, _ := json.Marshal(rep)
		if strings.Contains(string(raw), tok) || strings.Contains(string(raw), tok[len(tok)-12:]) {
			t.Fatalf("the supplied session leaked into the report")
		}
	})
}

// With a supplied Cookie session, missing-auth compares signed in with signed
// out: a route that serves both is found.
func TestRun_SuppliedSessionMissingAuthComparison(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		srv := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"email":"a@example.test"}`)) // ignores the session
		}))
		defer srv.Close()
		rep := Run(context.Background(), loopbackTarget(t, srv), []Endpoint{{Method: "GET", Path: "/api/account"}}, Config{
			Budget: fastBudget(), Session: &Session{Header: "Cookie", Value: "sid=abcdefgh12345678"},
		})
		if len(findingsByCheck(rep, "missing-auth")) == 0 {
			t.Fatalf("missing-auth should be found when the route serves with and without the session; checks=%+v", rep.Checks)
		}
	})
}

// A3: static assets are one class; data endpoints go first and get the budget.
func TestRun_StaticAssetsDoNotEatTheBudget(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		var graphqlHits int
		srv := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if strings.HasPrefix(r.URL.Path, "/graphql") {
				graphqlHits++
			}
			_, _ = w.Write([]byte("{}"))
		}))
		defer srv.Close()
		var eps []Endpoint
		for i := 0; i < 70; i++ {
			eps = append(eps, Endpoint{Method: "GET", Path: fmt.Sprintf("/assets/chunk-%03d.js", i)})
		}
		eps = append(eps, Endpoint{Method: "GET", Path: "/assets/app.css"}, Endpoint{Method: "GET", Path: "/graphql?query=%7Bx%7D"})
		rep := Run(context.Background(), loopbackTarget(t, srv), eps, Config{Budget: Budget{MaxRequests: 60, MaxRatePerSec: 50}})

		if graphqlHits == 0 {
			t.Fatalf("the data endpoint was never probed; probed %d/%d, stopped %q", rep.EndpointsProbed, rep.EndpointsSeen, rep.Stopped)
		}
		if rep.EndpointsProbed > 1+maxAssetsProbed {
			t.Errorf("probed %d endpoints, want the data endpoint plus %d assets", rep.EndpointsProbed, maxAssetsProbed)
		}
		assetSkips := 0
		for _, s := range rep.Skipped {
			if strings.Contains(s.Reason, "static asset") {
				assetSkips++
			}
		}
		if assetSkips != 71-maxAssetsProbed {
			t.Errorf("%d assets skipped as a class, want %d", assetSkips, 71-maxAssetsProbed)
		}
		if plan := PlanRun(eps, Consent{}); len(plan.Probe) != 1+maxAssetsProbed {
			t.Errorf("plan probes %d, want %d", len(plan.Probe), 1+maxAssetsProbed)
		}
	})
}

// A4: a bundle named after a sensitive word is still just a file.
func TestAuthorize_SensitiveWordInAssetName(t *testing.T) {
	for _, p := range []string{"/assets/invoices-3f2a.js", "/assets/invoices-3f2a.css", "/assets/uninvoiced-9c.js"} {
		if err := authorize("GET", p, false, Consent{}); err != nil {
			t.Errorf("GET %s withheld: %v", p, err)
		}
	}
	for _, p := range []string{"/api/invoices", "/invoice/pay"} {
		if err := authorize("GET", p, false, Consent{}); err == nil {
			t.Errorf("GET %s should stay a sensitive route", p)
		}
	}
	if err := authorize("POST", "/assets/pay.js", false, Consent{StateChanging: true}); err == nil {
		t.Errorf("a POST is never a static read, whatever its extension")
	}
}

// A5: the same result on many endpoints is one finding naming the others.
func TestRun_DuplicateFindingsAreGrouped(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		srv := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte("{}")) // no nosniff anywhere
		}))
		defer srv.Close()
		eps := []Endpoint{{Method: "GET", Path: "/api/a"}, {Method: "GET", Path: "/api/b"}, {Method: "GET", Path: "/api/c"}}
		rep := Run(context.Background(), loopbackTarget(t, srv), eps, Config{Budget: fastBudget()})
		fs := findingsByCheck(rep, "security-headers")
		if len(fs) != 1 {
			t.Fatalf("want one grouped nosniff finding, got %d: %+v", len(fs), fs)
		}
		if fs[0].Count != 3 || len(fs[0].AlsoAt) != 2 {
			t.Errorf("grouped finding count %d also_at %v, want 3 and two others", fs[0].Count, fs[0].AlsoAt)
		}
	})
}

// A7: Server names the stack just as X-Powered-By does.
func TestRun_ServerHeaderIsFlagged(t *testing.T) {
	srv := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Server", "Kestrel")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		_, _ = w.Write([]byte("{}"))
	}))
	defer srv.Close()
	rep := Run(context.Background(), loopbackTarget(t, srv), []Endpoint{{Method: "GET", Path: "/api/a"}}, Config{Budget: fastBudget()})
	for _, f := range findingsByCheck(rep, "security-headers") {
		if strings.Contains(f.Evidence, "Server: Kestrel") {
			return
		}
	}
	t.Fatalf("Server: Kestrel was not flagged; findings=%+v", rep.Findings)
}

// A6: a document behind sign-in says so, not "nothing observed".
func TestRun_Document401SaysWhy(t *testing.T) {
	srv := bubble.Serve(t, signedInApp("Bearer x"))
	defer srv.Close()
	rep := Run(context.Background(), loopbackTarget(t, srv), nil, Config{Budget: fastBudget()})
	for _, c := range documentChecks {
		o := outcome(rep, c)
		if o.Status != StatusNotTested || !strings.Contains(o.Reason, "answered 401 without a session") {
			t.Errorf("%s: %s %q, want not_tested naming the 401", c, o.Status, o.Reason)
		}
	}
}

// A2: the table states every endpoint's reason, and the JWT reason names the
// redaction that makes it untestable without a supplied token.
func TestRun_NotTestedReasonCoversEveryEndpoint(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		srv := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte("{}")) }))
		defer srv.Close()
		rep := Run(context.Background(), loopbackTarget(t, srv), []Endpoint{{Method: "GET", Path: "/"}, {Method: "GET", Path: "/graphql"}}, Config{Budget: fastBudget()})
		o := outcome(rep, "missing-auth")
		if !strings.Contains(o.Reason, "/graphql") || !strings.Contains(o.Reason, "endpoint / ") {
			t.Errorf("missing-auth reason %q should cover both endpoints", o.Reason)
		}
		if j := outcome(rep, "jwt"); !strings.Contains(j.Reason, "redacts Authorization") {
			t.Errorf("jwt reason %q should name the redaction", j.Reason)
		}
	})
}

// A8: a GraphQL endpoint in the run puts the GraphQL gap in the report.
func TestLimits_SayGraphQLIsNotModelled(t *testing.T) {
	lims := strings.Join(limitsFor(Config{}, []Endpoint{{Method: "POST", Path: "/graphql"}}, nil), "\n")
	if !strings.Contains(lims, "GraphQL is not modelled") {
		t.Fatalf("limits do not state the GraphQL gap:\n%s", lims)
	}
}
