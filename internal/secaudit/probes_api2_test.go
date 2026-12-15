package secaudit

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// A value stored and reflected back in a JSON (non-HTML) response is not a
// stored XSS: it would not execute in a browser. This pins the content-type
// guard, which the vulnerable/twin fixtures (both HTML) cannot.
func TestStoredXSS_JSONReflectionIsNotAFinding(t *testing.T) {
	var stored string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "POST" {
			b := make([]byte, 4096)
			n, _ := r.Body.Read(b)
			stored = string(b[:n])
			w.WriteHeader(201)
			return
		}
		w.Header().Set("Content-Type", "application/json") // JSON, not HTML
		_, _ = w.Write([]byte(`{"last":` + jsonQuote(stored) + `}`))
	}))
	defer srv.Close()

	st := &runState{runCtx: context.Background(), cl: newClient(loopbackTarget(t, srv), DefaultBudget(), Consent{StateChanging: true}), checks: map[string]*checkState{}}
	defer st.cl.close()
	err := storedXSSProbe(context.Background(), st, Endpoint{Method: "POST", Path: "/api/notes", SampleBody: `{"name":"x"}`, ContentType: "application/json"})
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range st.findings {
		if f.Check == "stored-xss" && f.Status == StatusFound {
			t.Fatalf("a JSON reflection was reported as stored XSS: %+v", f)
		}
	}
}

func jsonQuote(s string) string {
	return `"` + strings.ReplaceAll(s, `"`, `\"`) + `"`
}

// Every API check that actually sent a request records how it was exercised.
// Today the API probes all use the direct sender (no session), so their
// findings and rollup carry direct_no_session; a check that never ran leaves
// the field empty.
func TestExercisedAs_DirectSenderByDefault(t *testing.T) {
	srv := httptest.NewServer(vulnerableApp())
	defer srv.Close()
	rep := Run(context.Background(), loopbackTarget(t, srv), sampleEndpoints(), Config{Consent: Consent{StateChanging: true}})

	sawDirect := false
	for _, f := range rep.Findings {
		if f.Side != "api" || f.Status == StatusNotTested {
			continue
		}
		if f.ExercisedAs != ExercisedDirectNoSession {
			t.Errorf("api finding %s exercised_as=%q, want %q", f.Check, f.ExercisedAs, ExercisedDirectNoSession)
		}
		sawDirect = true
	}
	if !sawDirect {
		t.Fatal("no api finding to check exercised_as on")
	}
	for _, c := range rep.Checks {
		if c.Status == StatusFound || c.Status == StatusPassed {
			if c.ExercisedAs == "" {
				t.Errorf("check %s ran (%s) but exercised_as is empty", c.Check, c.Status)
			}
		}
	}
}
