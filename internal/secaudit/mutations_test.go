package secaudit

import (
	"context"
	"encoding/json"
	"html"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/testutil/bubble"
)

// mutationApp is one small API in two builds: vulnerable accepts every
// mutation, secure refuses each. Every recommended-test kind that agnt can
// run gets a hole in one and a quiet twin in the other.
func mutationApp(secure bool, hits *atomic.Int32, unlabelled *atomic.Int32) http.Handler {
	var mu sync.Mutex
	redeemed := map[string]bool{}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if r.Header.Get(ProbeLabelHeader) == "" {
			unlabelled.Add(1)
		}
		w.Header().Set("Content-Type", "application/json")
		raw, _ := io.ReadAll(r.Body)
		switch r.URL.Path {
		case "/api/profile": // method-change
			if r.Method == "GET" {
				_, _ = w.Write([]byte(`{"name":"ada"}`))
				return
			}
			if secure {
				w.WriteHeader(405)
				return
			}
			_, _ = w.Write([]byte(`{"updated":true}`))
		case "/api/items": // mass-assignment, type-confusion, negative-value, malformed-body
			var m map[string]any
			if err := json.Unmarshal(raw, &m); err != nil {
				if secure {
					w.WriteHeader(400)
					return
				}
				// vulnerable: a lenient parser accepts the broken body
				w.WriteHeader(201)
				_, _ = w.Write([]byte(`{"id":"1"}`))
				return
			}
			if q, ok := m["qty"]; ok {
				n, isNum := q.(float64)
				switch {
				case !isNum && secure, isNum && n < 0 && secure:
					w.WriteHeader(400)
					return
				case !isNum:
					w.WriteHeader(500)
					_, _ = w.Write([]byte(`{"error":"interface conversion"}`))
					return
				}
			}
			out := map[string]any{"name": m["name"], "qty": m["qty"]}
			if !secure {
				out = m // binds everything, echoes it back
			}
			w.WriteHeader(201)
			_ = json.NewEncoder(w).Encode(out)
		case "/api/find": // injection-canary
			w.Header().Set("Content-Type", "text/html")
			q := r.URL.Query().Get("q")
			if secure {
				q = html.EscapeString(q)
			}
			_, _ = w.Write([]byte("<p>results for " + q + "</p>"))
		case "/api/me": // remove-auth
			if secure && r.Header.Get("Authorization") == "" {
				w.WriteHeader(401)
				return
			}
			_, _ = w.Write([]byte(`{"email":"ada@example.test","plan":"pro"}`))
		case "/api/redeem": // replay-token
			var m map[string]string
			_ = json.Unmarshal(raw, &m)
			mu.Lock()
			used := redeemed[m["code"]]
			redeemed[m["code"]] = true
			mu.Unlock()
			if secure && used {
				w.WriteHeader(409)
				return
			}
			_, _ = w.Write([]byte(`{"ok":true}`))
		default:
			w.WriteHeader(404)
		}
	})
}

func mutationEndpoints() []Endpoint {
	return []Endpoint{
		{Method: "GET", Path: "/api/profile"},
		{Method: "POST", Path: "/api/items", SampleBody: `{"name":"x","qty":1}`, ContentType: "application/json"},
		{Method: "GET", Path: "/api/find?q=phone"},
		{Method: "GET", Path: "/api/me", BearerToken: "tok-abc"},
		{Method: "POST", Path: "/api/redeem", SampleBody: `{"code":"WELCOME"}`, ContentType: "application/json"},
		{Method: "POST", Path: "/api/logout"},
	}
}

func mt(kind MutationKind, method, path, param string) MutationTest {
	return MutationTest{ID: mkID("ai-suggested", kind, method, path, param), Source: "ai-suggested", Kind: kind,
		Method: method, Path: path, Parameter: param, Mutation: "m", ExpectSafe: "refused"}
}

func runMutationsAgainst(t *testing.T, secure bool, consent Consent, tests ...MutationTest) (*APIReport, int32, int32) {
	t.Helper()
	var hits, unlabelled atomic.Int32
	srv := bubble.Serve(t, mutationApp(secure, &hits, &unlabelled))
	t.Cleanup(srv.Close)
	rep := Run(context.Background(), loopbackTarget(t, srv), mutationEndpoints(), Config{Consent: consent, Mutations: tests})
	return rep, hits.Load(), unlabelled.Load()
}

func outcomeOf(t *testing.T, rep *APIReport, id string) MutationResult {
	t.Helper()
	for _, m := range rep.Mutations {
		if m.TestID == id {
			return m
		}
	}
	t.Fatalf("no result for %s in %+v", id, rep.Mutations)
	return MutationResult{}
}

// Each runnable kind fails against its hole and passes against the twin.
func TestMutationTests_EachKindHasAHoleAndAQuietTwin(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		tests := []MutationTest{
			mt(MutMethodChange, "GET", "/api/profile", ""),
			mt(MutMassAssign, "POST", "/api/items", "role"),
			mt(MutForceState, "POST", "/api/items", "status"),
			mt(MutTypeConfusion, "POST", "/api/items", "qty"),
			mt(MutNegativeValue, "POST", "/api/items", "qty"),
			mt(MutMalformedBody, "POST", "/api/items", ""),
			mt(MutInjection, "GET", "/api/find", "q"),
			mt(MutRemoveAuth, "GET", "/api/me", ""),
			mt(MutReplayToken, "POST", "/api/redeem", ""),
		}
		consent := Consent{StateChanging: true}
		vuln, _, _ := runMutationsAgainst(t, false, consent, tests...)
		sec, _, _ := runMutationsAgainst(t, true, consent, tests...)
		for _, tc := range tests {
			v, s := outcomeOf(t, vuln, tc.ID), outcomeOf(t, sec, tc.ID)
			require.Equal(t, MutationFailed, v.Outcome, "%s against the hole: %+v", tc.Kind, v)
			require.Equal(t, MutationPassed, s.Outcome, "%s against the twin: %+v", tc.Kind, s)
			require.NotEmpty(t, v.Judged, "%s states no rule", tc.Kind)
		}
		require.Empty(t, vuln.Checks, "a mutation-test run must not report the baseline checks as not tested")
	})
}

// mass-assignment accepted without any echo cannot be judged: not tested,
// never passed.
func TestMutationTests_MassAssignWithoutEchoIsNotTested(t *testing.T) {
	srv := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) }))
	t.Cleanup(srv.Close)
	tc := mt(MutMassAssign, "POST", "/api/x", "role")
	rep := Run(context.Background(), loopbackTarget(t, srv), []Endpoint{{Method: "POST", Path: "/api/x", SampleBody: `{"name":"x"}`}},
		Config{Consent: Consent{StateChanging: true}, Mutations: []MutationTest{tc}})
	require.Equal(t, MutationNotTested, outcomeOf(t, rep, tc.ID).Outcome)
}

// A body at the cap is handled by both builds here, so oversized-body passes;
// it fails only on a server error, which the hole below gives.
func TestMutationTests_OversizedBodyFailsOnServerError(t *testing.T) {
	srv := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		if len(raw) > 1024 {
			w.WriteHeader(500)
			return
		}
		w.WriteHeader(201)
	}))
	t.Cleanup(srv.Close)
	tc := mt(MutOversizedBody, "POST", "/api/up", "")
	rep := Run(context.Background(), loopbackTarget(t, srv), []Endpoint{{Method: "POST", Path: "/api/up", SampleBody: `{}`}},
		Config{Consent: Consent{StateChanging: true}, Mutations: []MutationTest{tc}})
	require.Equal(t, MutationFailed, outcomeOf(t, rep, tc.ID).Outcome)
}

// The guards apply to a recommended test exactly as to the baseline: no
// consent, a skip-listed route, an unobserved path, or a kind agnt cannot
// express as a request is never sent, and says why.
func TestMutationTests_GuardsAndNotTestedReasons(t *testing.T) {
	cases := []struct {
		name    string
		test    MutationTest
		consent Consent
		reason  string
	}{
		{"no state-change consent", mt(MutMassAssign, "POST", "/api/items", "role"), Consent{}, "state-change opt-in"},
		{"skip-listed route", mt(MutReplayToken, "POST", "/api/logout", ""), Consent{StateChanging: true}, "skipped"},
		{"unobserved path", mt(MutMethodChange, "GET", "/api/never-seen", ""), Consent{StateChanging: true}, "not in the observed traffic"},
		{"other-user", mt(MutOtherUser, "GET", "/api/me", ""), Consent{}, "second signed-in persona"},
		{"skip-step", mt(MutSkipStep, "POST", "/api/redeem", ""), Consent{StateChanging: true}, "step order"},
		{"unknown kind", mt("rm-rf", "GET", "/api/me", ""), Consent{}, "unknown mutation kind"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			rep, hits, _ := runMutationsAgainst(t, false, c.consent, c.test)
			r := outcomeOf(t, rep, c.test.ID)
			require.Equal(t, MutationNotTested, r.Outcome)
			require.Contains(t, r.Reason, c.reason)
			require.Zero(t, hits, "a refused test reached the server")
		})
	}
}

// remove-auth without a readable credential and without a session page is
// not tested, never "passed".
func TestMutationTests_RemoveAuthWithoutCredentialIsNotTested(t *testing.T) {
	var hits, unl atomic.Int32
	srv := bubble.Serve(t, mutationApp(true, &hits, &unl))
	t.Cleanup(srv.Close)
	tc := mt(MutRemoveAuth, "GET", "/api/me", "")
	rep := Run(context.Background(), loopbackTarget(t, srv), []Endpoint{{Method: "GET", Path: "/api/me"}}, Config{Mutations: []MutationTest{tc}})
	r := outcomeOf(t, rep, tc.ID)
	require.Equal(t, MutationNotTested, r.Outcome)
	require.Contains(t, r.Reason, "no credential to remove")
}

func TestMutationTests_EveryRequestIsLabelled(t *testing.T) {
	tests := []MutationTest{mt(MutMassAssign, "POST", "/api/items", "role"), mt(MutInjection, "GET", "/api/find", "q"), mt(MutReplayToken, "POST", "/api/redeem", "")}
	_, hits, unlabelled := runMutationsAgainst(t, false, Consent{StateChanging: true}, tests...)
	require.NotZero(t, hits)
	require.Zero(t, unlabelled, "a mutation-test request went out without the probe label")
}

// Records the mutation tests create are accounted for like the baseline's.
func TestMutationTests_CreatedRecordsAreListed(t *testing.T) {
	rep, _, _ := runMutationsAgainst(t, false, Consent{StateChanging: true}, mt(MutMalformedBody, "POST", "/api/items", ""))
	require.NotEmpty(t, rep.Created, "the lenient create was not listed")
	require.Contains(t, rep.Created[0].Cleanup, "left_behind")
}

func TestMutationStore(t *testing.T) {
	_, err := NewMutationStore("relative/dir")
	require.Error(t, err, "a relative directory would resolve against the cwd")

	dir := t.TempDir()
	s, err := NewMutationStore(dir)
	require.NoError(t, err)
	require.Equal(t, filepath.Join(dir, ".agnt", "security", "mutation-tests.json"), s.Path())

	a, b := mt(MutMassAssign, "POST", "/api/items", "role"), mt(MutInjection, "GET", "/api/find", "q")
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	n, err := s.Accept([]MutationTest{a, b}, now)
	require.NoError(t, err)
	require.Equal(t, 2, n)
	n, err = s.Accept([]MutationTest{a}, now)
	require.NoError(t, err)
	require.Zero(t, n, "an accepted test was stored twice")

	got, missing, err := s.Select([]string{b.ID, "mt_nope"})
	require.NoError(t, err)
	require.Equal(t, []string{"mt_nope"}, missing)
	require.Len(t, got, 1)
	require.Equal(t, b.ID, got[0].ID)

	reg, err := s.RegressionSet()
	require.NoError(t, err)
	require.Empty(t, reg, "a test joined the regression set before it passed")

	require.NoError(t, s.Record([]MutationResult{{TestID: a.ID, Outcome: MutationPassed, Status: 400}, {TestID: b.ID, Outcome: MutationFailed}}, now))
	reg, _ = s.RegressionSet()
	require.Len(t, reg, 1)
	require.Equal(t, a.ID, reg[0].ID)

	// A later failure keeps it in the set: that failure is the regression.
	require.NoError(t, s.Record([]MutationResult{{TestID: a.ID, Outcome: MutationFailed, Reason: "accepted"}}, now.Add(time.Hour)))
	all, err := s.Load()
	require.NoError(t, err)
	for _, st := range all {
		if st.ID == a.ID {
			require.True(t, st.Regression)
			require.Equal(t, MutationFailed, st.LastRun.Outcome)
			require.Equal(t, "accepted", st.LastRun.Reason)
		}
	}

	raw, err := os.ReadFile(s.Path())
	require.NoError(t, err)
	require.True(t, strings.Contains(string(raw), `"version": 1`))
	entries, _ := os.ReadDir(filepath.Dir(s.Path()))
	require.Len(t, entries, 1, "a temp file was left beside the store")
}
