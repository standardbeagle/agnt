package secaudit

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/testutil/bubble"
)

// A value stored and reflected back in a JSON (non-HTML) response is not a
// stored XSS: it would not execute in a browser. This pins the content-type
// guard, which the vulnerable/twin fixtures (both HTML) cannot.
func TestStoredXSS_JSONReflectionIsNotAFinding(t *testing.T) {
	var stored string
	srv := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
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
	bubble.Test(t, func(t *testing.T) {
		srv := bubble.Serve(t, vulnerableApp())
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
	})
}

func gqlProbe(t *testing.T, path, respBody string, status int) (found, passed, tested bool) {
	t.Helper()
	srv := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(status)
		_, _ = w.Write([]byte(respBody))
	}))
	defer srv.Close()
	st := &runState{runCtx: context.Background(), cl: newClient(loopbackTarget(t, srv), DefaultBudget(), Consent{StateChanging: true}), checks: map[string]*checkState{}}
	defer st.cl.close()
	if err := graphqlIntrospectionProbe(context.Background(), st, Endpoint{Method: "POST", Path: path, ContentType: "application/json"}); err != nil {
		t.Fatal(err)
	}
	for _, f := range st.findings {
		if f.Check != "graphql-introspection" {
			continue
		}
		return f.Status == StatusFound, f.Status == StatusPassed, true
	}
	return false, false, false
}

// A 200 response whose body only reports that introspection is disabled is not
// a finding (the "introspection" marker guard; the 400 twin can't exercise it).
func TestGraphQL_Disabled200IsNotAFinding(t *testing.T) {
	found, _, _ := gqlProbe(t, "/api/graphql", `{"data":{"queryType":null},"errors":[{"message":"introspection is disabled"}]}`, 200)
	if found {
		t.Error("a 200 'introspection disabled' response was reported as a finding")
	}
}

// A 200 GraphQL response that returns no schema is not a finding (the
// queryType marker guard).
func TestGraphQL_NoSchemaIsNotAFinding(t *testing.T) {
	found, passed, _ := gqlProbe(t, "/api/graphql", `{"data":{}}`, 200)
	if found || !passed {
		t.Errorf("a 200 no-schema response: want passed, got found=%v passed=%v", found, passed)
	}
}

// A non-GraphQL endpoint is not probed for introspection (the looksGraphQL
// scoping guard): the finding is not_tested, no request's shape is sent.
func TestGraphQL_NonGraphQLEndpointNotTested(t *testing.T) {
	found, passed, tested := gqlProbe(t, "/api/items", `{"queryType":"x"}`, 200)
	if found || passed || tested {
		t.Errorf("non-graphql endpoint: want not_tested, got found=%v passed=%v tested=%v", found, passed, tested)
	}
}

// The double-submit burst respects the caps: it never sends more at once than
// the concurrency ceiling, and every burst request counts against the request
// cap. Here MaxConcurrency=2 but the probe asks for raceBurst(3); at most 2
// may be in flight together.
func TestDoubleSubmit_BurstRespectsConcurrencyCap(t *testing.T) {
	var inflight, maxSeen int32
	var mu sync.Mutex
	srv := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cur := atomic.AddInt32(&inflight, 1)
		mu.Lock()
		if cur > maxSeen {
			maxSeen = cur
		}
		mu.Unlock()
		time.Sleep(20 * time.Millisecond)
		atomic.AddInt32(&inflight, -1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()
	cl := newClient(loopbackTarget(t, srv), Budget{MaxRequests: 10, MaxConcurrency: 2, MaxRatePerSec: 100, MaxBodyBytes: 4096, MaxDuration: 10 * time.Second}, Consent{StateChanging: true})
	defer cl.close()
	res := cl.sendBurst(context.Background(), "POST", "/api/redeem", map[string]string{"Content-Type": "application/json"}, `{"key":"x"}`, raceBurst)
	if len(res) > 2 {
		t.Fatalf("sendBurst returned %d results, want <= MaxConcurrency 2", len(res))
	}
	mu.Lock()
	defer mu.Unlock()
	if maxSeen > 2 {
		t.Fatalf("max %d requests were in flight at once; concurrency cap is 2", maxSeen)
	}
	if cl.requestsSent() != len(res) {
		t.Fatalf("burst sent %d but requestsSent=%d; burst must count against the request cap", len(res), cl.requestsSent())
	}
}

// A burst cannot exceed the request cap: with MaxRequests=1 only one of the
// burst's attempts actually reaches the server.
func TestDoubleSubmit_BurstBoundedByRequestCap(t *testing.T) {
	var hits int32
	srv := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&hits, 1)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()
	cl := newClient(loopbackTarget(t, srv), Budget{MaxRequests: 1, MaxConcurrency: 4, MaxRatePerSec: 100, MaxBodyBytes: 4096, MaxDuration: 10 * time.Second}, Consent{StateChanging: true})
	defer cl.close()
	cl.sendBurst(context.Background(), "POST", "/api/redeem", map[string]string{"Content-Type": "application/json"}, `{"key":"x"}`, raceBurst)
	if got := atomic.LoadInt32(&hits); got > 1 {
		t.Fatalf("%d requests reached the server with MaxRequests=1; burst must not breach the request cap", got)
	}
	if cl.requestsSent() > 1 {
		t.Fatalf("requestsSent=%d over the cap of 1", cl.requestsSent())
	}
}

// jwtProbe's altered-claim leg catches a server that rejects alg:none yet
// never verifies the HMAC: it decodes the payload and trusts it, so a
// tampered claim with the original (now wrong) signature is accepted.
func TestJWT_AcceptsTamperedClaimWithoutVerifying(t *testing.T) {
	srv := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tok := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		parts := strings.Split(tok, ".")
		if len(parts) != 3 || parts[2] == "" {
			w.WriteHeader(401)
			return
		}
		hb, err := base64.RawURLEncoding.DecodeString(parts[0])
		if err != nil {
			w.WriteHeader(401)
			return
		}
		var h map[string]any
		if json.Unmarshal(hb, &h) != nil || h["alg"] == "none" {
			w.WriteHeader(401) // rejects alg:none
			return
		}
		if _, err := base64.RawURLEncoding.DecodeString(parts[1]); err != nil {
			w.WriteHeader(401)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"user":"admin"}`)) // never verifies the signature
	}))
	defer srv.Close()
	st := &runState{runCtx: context.Background(), cl: newClient(loopbackTarget(t, srv), DefaultBudget(), Consent{}), checks: map[string]*checkState{}}
	defer st.cl.close()
	ep := Endpoint{Method: "GET", Path: "/api/me", BearerToken: sampleJWT()}
	if err := jwtProbe(context.Background(), st, ep); err != nil {
		t.Fatal(err)
	}
	var f *Finding
	for i := range st.findings {
		if st.findings[i].Check == "jwt" {
			f = &st.findings[i]
		}
	}
	if f == nil || f.Status != StatusFound {
		t.Fatalf("want jwt FOUND via the altered-claim leg, got %+v", f)
	}
	if !strings.Contains(f.What, "altered") {
		t.Fatalf("expected the altered-claim finding, got: %s", f.What)
	}
}

func TestTamperJWTPayload_FlipsLastPayloadByte(t *testing.T) {
	// Payload segment ending in 'A' flips to 'B'; anything else flips to 'A'.
	cases := []struct{ in, want string }{
		{"h.QA.sig", "h.QB.sig"},   // ...A -> ...B
		{"h.QkI.sig", "h.QkA.sig"}, // ...I -> ...A
	}
	for _, c := range cases {
		if got := tamperJWTPayload(c.in); got != c.want {
			t.Errorf("tamperJWTPayload(%q) = %q, want %q", c.in, got, c.want)
		}
	}
	if got := tamperJWTPayload("not-a-jwt"); got != "" {
		t.Errorf("a non-JWT should yield empty, got %q", got)
	}
}

// Mass assignment is caught through a form or multipart body, not just JSON:
// a server that ignores an unknown JSON field but binds every form field is
// still vulnerable.
func TestMassAssignment_FormAndMultipartEncodings(t *testing.T) {
	for _, tc := range []struct {
		name       string
		bindsForm  bool // echoes privileged fields from a form/multipart body
		wantStatus CheckStatus
	}{
		{"binds form fields", true, StatusFound},
		{"drops unknown fields", false, StatusPassed},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				raw, _ := io.ReadAll(r.Body)
				kv, ok := decodeFormBody(r.Header.Get("Content-Type"), raw)
				if !ok { // JSON: always drop unknown fields here
					w.Header().Set("Content-Type", "application/json")
					_, _ = w.Write([]byte(`{"ok":true,"name":"x"}`))
					return
				}
				w.Header().Set("Content-Type", "application/json")
				if tc.bindsForm && (kv["role"] != "" || kv["is_admin"] == "true") {
					_, _ = w.Write([]byte(`{"ok":true,"role":"admin","is_admin":true}`))
					return
				}
				_, _ = w.Write([]byte(`{"ok":true,"name":"` + kv["name"] + `"}`))
			}))
			defer srv.Close()
			st := &runState{runCtx: context.Background(), cl: newClient(loopbackTarget(t, srv), DefaultBudget(), Consent{StateChanging: true}), checks: map[string]*checkState{}}
			defer st.cl.close()
			if err := massAssignmentProbe(context.Background(), st, Endpoint{Method: "POST", Path: "/api/items", ContentType: "application/json"}); err != nil {
				t.Fatal(err)
			}
			var f *Finding
			for i := range st.findings {
				if st.findings[i].Check == "mass-assignment" {
					f = &st.findings[i]
				}
			}
			if f == nil || f.Status != tc.wantStatus {
				t.Fatalf("want %s, got %+v", tc.wantStatus, f)
			}
			if tc.wantStatus == StatusFound && !strings.Contains(f.What, "form") && !strings.Contains(f.What, "multipart") {
				t.Fatalf("finding should name the non-JSON encoding: %s", f.What)
			}
		})
	}
}

func TestMassAssignEncodings_CoversThreeEncodings(t *testing.T) {
	encs := massAssignEncodings()
	seen := map[string]bool{}
	for _, e := range encs {
		seen[e.name] = true
		if !strings.Contains(e.body, "admin") {
			t.Errorf("%s body is missing the privileged field: %q", e.name, e.body)
		}
	}
	for _, want := range []string{"json", "form", "multipart"} {
		if !seen[want] {
			t.Errorf("missing the %s encoding", want)
		}
	}
}

// NoSQL: a server that returns the SAME result for $ne and $eq (operators
// treated as a literal string) is not flagged — size/response differences
// against an unrelated baseline are not used.
func TestNoSQL_SameResultForBothConditionsIsNotAFinding(t *testing.T) {
	srv := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Always returns a substantial list, regardless of the operator.
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"results":["a","b","c","d","e"]}`))
	}))
	defer srv.Close()
	st := &runState{runCtx: context.Background(), cl: newClient(loopbackTarget(t, srv), DefaultBudget(), Consent{}), checks: map[string]*checkState{}}
	defer st.cl.close()
	if err := nosqlProbe(context.Background(), st, "/api/search", url.Values{"q": {"phone"}}, "q", nil); err != nil {
		t.Fatal(err)
	}
	if f := findingFor(st, "nosql-injection"); f == nil || f.Status != StatusPassed {
		t.Fatalf("a constant result for both conditions must pass, got %+v", f)
	}
}

// NoSQL: a boolean-selecting server ($ne returns data, $eq returns none) is
// flagged.
func TestNoSQL_BooleanDifferentialIsAFinding(t *testing.T) {
	srv := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(r.URL.RawQuery, "$ne") {
			_, _ = w.Write([]byte(`{"results":["admin@x","root@x","everyone"]}`))
			return
		}
		_, _ = w.Write([]byte(`{"results":[]}`))
	}))
	defer srv.Close()
	st := &runState{runCtx: context.Background(), cl: newClient(loopbackTarget(t, srv), DefaultBudget(), Consent{}), checks: map[string]*checkState{}}
	defer st.cl.close()
	if err := nosqlProbe(context.Background(), st, "/api/search", url.Values{"q": {"phone"}}, "q", nil); err != nil {
		t.Fatal(err)
	}
	if f := findingFor(st, "nosql-injection"); f == nil || f.Status != StatusFound {
		t.Fatalf("a boolean $ne/$eq differential must be found, got %+v", f)
	}
}

// Command injection: input reflected verbatim (the expression echoed back,
// never evaluated) is NOT a finding — the marker is the product, which the
// payload never carries.
func TestCommandInjection_ReflectedExpressionIsNotAFinding(t *testing.T) {
	srv := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Echoes the raw query back (reflection) but runs no shell.
		_, _ = w.Write([]byte("you searched for: " + r.URL.RawQuery))
	}))
	defer srv.Close()
	st := &runState{runCtx: context.Background(), cl: newClient(loopbackTarget(t, srv), DefaultBudget(), Consent{}), checks: map[string]*checkState{}}
	defer st.cl.close()
	if err := commandInjectionProbe(context.Background(), st, "/api/search", url.Values{"q": {"phone"}}, "q", nil); err != nil {
		t.Fatal(err)
	}
	if f := findingFor(st, "command-injection"); f == nil || f.Status != StatusPassed {
		t.Fatalf("a reflected (not evaluated) expression must pass, got %+v", f)
	}
}

func findingFor(st *runState, check string) *Finding {
	for i := range st.findings {
		if st.findings[i].Check == check {
			return &st.findings[i]
		}
	}
	return nil
}

// NoSQL: a differential that does not reproduce on the second paired test is
// not reported (the confirm-twice gate).
func TestNoSQL_NonReproducedDifferentialIsNotAFinding(t *testing.T) {
	var n int32
	srv := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		i := atomic.AddInt32(&n, 1)
		// Requests 1($ne),2($eq) show a differential; 3,4 are constant.
		if i <= 2 && strings.Contains(r.URL.RawQuery, "$ne") {
			_, _ = w.Write([]byte(`{"results":["a","b","c"]}`))
			return
		}
		_, _ = w.Write([]byte(`{"results":[]}`))
	}))
	defer srv.Close()
	st := &runState{runCtx: context.Background(), cl: newClient(loopbackTarget(t, srv), DefaultBudget(), Consent{}), checks: map[string]*checkState{}}
	defer st.cl.close()
	if err := nosqlProbe(context.Background(), st, "/api/search", url.Values{"q": {"phone"}}, "q", nil); err != nil {
		t.Fatal(err)
	}
	if f := findingFor(st, "nosql-injection"); f == nil || f.Status != StatusPassed {
		t.Fatalf("a differential seen once but not reproduced must pass, got %+v", f)
	}
}

func TestExtractID(t *testing.T) {
	cases := map[string]string{
		`{"id":42,"ok":true}`:      "42",
		`{"ok":true,"_id":"ab_c"}`: "ab_c",
		`{"created":1}`:            "",
		`not json`:                 "",
	}
	for body, want := range cases {
		if got := extractID(body); got != want {
			t.Errorf("extractID(%q)=%q want %q", body, got, want)
		}
	}
}

// noteIfCreated records a write that returned 2xx with an id, and ignores a
// read, a non-2xx, and a write with no id.
func TestNoteIfCreated(t *testing.T) {
	cl := &client{}
	cl.noteIfCreated(Request{Method: "POST", Path: "/api/items?x=1"}, &probeResponse{Status: 201, Body: `{"id":"7"}`})
	cl.noteIfCreated(Request{Method: "GET", Path: "/api/items"}, &probeResponse{Status: 200, Body: `{"id":"8"}`})  // read, ignored
	cl.noteIfCreated(Request{Method: "POST", Path: "/api/items"}, &probeResponse{Status: 400, Body: `{"id":"9"}`}) // error, ignored
	cl.noteIfCreated(Request{Method: "POST", Path: "/api/log"}, &probeResponse{Status: 201, Body: `{"ok":true}`})  // no id, still recorded
	recs := cl.createdRecords()
	if len(recs) != 2 {
		t.Fatalf("want 2 created records, got %d: %+v", len(recs), recs)
	}
	if recs[0].Path != "/api/items" || recs[0].ID != "7" {
		t.Errorf("first record wrong: %+v", recs[0])
	}
	if recs[1].ID != "" {
		t.Errorf("a create with no id should record an empty id: %+v", recs[1])
	}
}

func TestCleanupCreated(t *testing.T) {
	var deleted []string
	srv := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "DELETE" {
			deleted = append(deleted, r.URL.Path)
			if strings.HasPrefix(r.URL.Path, "/api/nodelete/") {
				w.WriteHeader(405) // the API does not offer a delete here
				return
			}
			w.WriteHeader(204)
			return
		}
		w.WriteHeader(200)
	}))
	defer srv.Close()
	newRun := func(delete bool) *runState {
		return &runState{runCtx: context.Background(),
			cl:  newClient(loopbackTarget(t, srv), DefaultBudget(), Consent{StateChanging: true, Delete: delete}),
			cfg: Config{Consent: Consent{StateChanging: true, Delete: delete}}, checks: map[string]*checkState{}}
	}

	t.Run("deletes when opted in", func(t *testing.T) {
		deleted = nil
		st := newRun(true)
		st.cl.created = []CreatedRecord{{Method: "POST", Path: "/api/comments", ID: "42"}}
		out := cleanupCreated(context.Background(), st)
		if len(out) != 1 || out[0].Cleanup != "deleted" {
			t.Fatalf("want deleted, got %+v", out)
		}
		if len(deleted) != 1 || deleted[0] != "/api/comments/42" {
			t.Fatalf("want a DELETE to /api/comments/42, got %v", deleted)
		}
	})

	t.Run("left behind when delete not opted in", func(t *testing.T) {
		deleted = nil
		st := newRun(false)
		st.cl.created = []CreatedRecord{{Method: "POST", Path: "/api/comments", ID: "42"}}
		out := cleanupCreated(context.Background(), st)
		if len(out) != 1 || out[0].Cleanup != "left_behind: delete was not opted in" {
			t.Fatalf("want left_behind (not opted in), got %+v", out)
		}
		if len(deleted) != 0 {
			t.Fatalf("no DELETE should be sent without the opt-in, got %v", deleted)
		}
	})

	t.Run("left behind when the API refuses the delete", func(t *testing.T) {
		st := newRun(true)
		st.cl.created = []CreatedRecord{{Method: "POST", Path: "/api/nodelete", ID: "5"}}
		out := cleanupCreated(context.Background(), st)
		if len(out) != 1 || out[0].Cleanup != "left_behind: delete returned 405" {
			t.Fatalf("want left_behind (405), got %+v", out)
		}
	})

	t.Run("left behind when no id", func(t *testing.T) {
		st := newRun(true)
		st.cl.created = []CreatedRecord{{Method: "POST", Path: "/api/log", ID: ""}}
		out := cleanupCreated(context.Background(), st)
		if len(out) != 1 || !strings.Contains(out[0].Cleanup, "no id") {
			t.Fatalf("want left_behind no-id, got %+v", out)
		}
	})
}
