package secaudit

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/standardbeagle/agnt/internal/testutil/bubble"
)

// forwardingPage is a page sender for tests: it pulls the fetch spec the probe
// built (the trailing JSON the shipped script embeds), performs that request
// against the server with the signed-in user's cookie, and returns the JSON
// the browser script would have produced. It faithfully exercises the
// page-sender path without a real browser.
type forwardingPage struct {
	base   string
	cookie string
	client *http.Client
}

func (p *forwardingPage) ExecInPage(ctx context.Context, script string) (string, error) {
	// The shipped pageFetchScript ends with `...})(<json>)`; take that spec.
	open := strings.LastIndex(script, ")(")
	specJSON := script[open+2 : len(script)-1]
	var spec struct {
		Method, Path, Body string
		Headers            map[string]string
	}
	if err := json.Unmarshal([]byte(specJSON), &spec); err != nil {
		return "", err
	}
	var bodyR *strings.Reader
	if spec.Body != "" {
		bodyR = strings.NewReader(spec.Body)
	} else {
		bodyR = strings.NewReader("")
	}
	req, err := http.NewRequestWithContext(ctx, spec.Method, p.base+spec.Path, bodyR)
	if err != nil {
		return "", err
	}
	for k, v := range spec.Headers {
		req.Header.Set(k, v)
	}
	req.Header.Set("Cookie", p.cookie) // the browser attaches the app's session
	resp, err := p.client.Do(req)
	if err != nil {
		return `{"error":"` + err.Error() + `"}`, nil
	}
	defer resp.Body.Close()
	buf := make([]byte, 64*1024)
	n, _ := resp.Body.Read(buf)
	out, _ := json.Marshal(map[string]any{"status": resp.StatusCode, "type": "basic", "headers": map[string]string{}, "body": string(buf[:n])})
	return string(out), nil
}

// idorApp serves objects by numeric id. vulnerable: any signed-in user reads
// any object. secure: an object is served only to its owner.
func idorApp(vulnerable bool) http.Handler {
	owners := map[string]string{"1": "alice", "2": "bob", "3": "alice"}
	mux := http.NewServeMux()
	h := func(w http.ResponseWriter, r *http.Request) {
		who := strings.TrimPrefix(r.Header.Get("Cookie"), "session=")
		if who == "" {
			w.WriteHeader(401)
			return
		}
		id := strings.TrimPrefix(r.URL.Path, "/api/orders/")
		owner, ok := owners[id]
		if !ok {
			w.WriteHeader(404)
			return
		}
		if !vulnerable && owner != who {
			w.WriteHeader(403) // secure: not your object
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":` + id + `,"owner":"` + owner + `","total":42}`))
	}
	mux.HandleFunc("/api/orders/", h)
	return mux
}

// idorNoOwnerApp serves objects that carry no ownership field, so a neighbour
// cannot be judged by owner.
func idorNoOwnerApp() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/orders/", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Cookie") == "" {
			w.WriteHeader(401)
			return
		}
		id := strings.TrimPrefix(r.URL.Path, "/api/orders/")
		if id != "1" && id != "2" {
			w.WriteHeader(404)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":` + id + `,"total":42}`)) // no owner field
	})
	return mux
}

func runIDORAt(t *testing.T, h http.Handler, path string) CheckOutcome {
	t.Helper()
	srv := bubble.Serve(t, h)
	t.Cleanup(srv.Close)
	page := &forwardingPage{base: srv.URL, cookie: "session=alice", client: srv.Client()}
	return idorOutcome(Run(context.Background(), loopbackTarget(t, srv), []Endpoint{{Method: "GET", Path: path}}, Config{Page: page}))
}

// A neighbour owned by the SAME user is not a finding — the owner-diff guard.
func TestIDOR_SameOwnerNeighbourIsNotAFinding(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		// Observe order #3 (alice); neighbour #2 is bob's (a finding) — so observe
		// #1 (alice) whose only in-range neighbour #2 is bob's... use #3 whose
		// neighbours are #2 (bob) and #4 (404). To isolate same-owner, serve a map
		// where both neighbours share the owner.
		owners := map[string]string{"5": "alice", "6": "alice"}
		srv := bubble.Serve(t, func() http.Handler {
			mux := http.NewServeMux()
			mux.HandleFunc("/api/orders/", func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Cookie") == "" {
					w.WriteHeader(401)
					return
				}
				id := strings.TrimPrefix(r.URL.Path, "/api/orders/")
				owner, ok := owners[id]
				if !ok {
					w.WriteHeader(404)
					return
				}
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"id":` + id + `,"owner":"` + owner + `"}`))
			})
			return mux
		}())
		defer srv.Close()
		page := &forwardingPage{base: srv.URL, cookie: "session=alice", client: srv.Client()}
		got := idorOutcome(Run(context.Background(), loopbackTarget(t, srv), []Endpoint{{Method: "GET", Path: "/api/orders/5"}}, Config{Page: page}))
		if got.Status == StatusFound {
			t.Errorf("same-owner neighbour was reported as IDOR: %+v", got)
		}
	})
}

// An object with no ownership field cannot be judged: passed, not found.
func TestIDOR_NoOwnerFieldIsNotAFinding(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		got := runIDORAt(t, idorNoOwnerApp(), "/api/orders/1")
		if got.Status == StatusFound {
			t.Errorf("no-owner-field object reported as IDOR: %+v", got)
		}
	})
}

// The observed object carries no owner field but a neighbour does: without a
// baseline marker to compare, this must not be a finding (the mineHas guard).
func TestIDOR_NoBaselineOwnerIsNotAFinding(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		srv := bubble.Serve(t, func() http.Handler {
			mux := http.NewServeMux()
			mux.HandleFunc("/api/orders/", func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Cookie") == "" {
					w.WriteHeader(401)
					return
				}
				w.Header().Set("Content-Type", "application/json")
				switch strings.TrimPrefix(r.URL.Path, "/api/orders/") {
				case "1":
					_, _ = w.Write([]byte(`{"id":1,"total":42}`)) // no owner field
				case "2":
					_, _ = w.Write([]byte(`{"id":2,"owner":"bob"}`)) // neighbour has one
				default:
					w.WriteHeader(404)
				}
			})
			return mux
		}())
		defer srv.Close()
		page := &forwardingPage{base: srv.URL, cookie: "session=alice", client: srv.Client()}
		got := idorOutcome(Run(context.Background(), loopbackTarget(t, srv), []Endpoint{{Method: "GET", Path: "/api/orders/1"}}, Config{Page: page}))
		if got.Status == StatusFound {
			t.Errorf("no baseline owner field: must not be a finding, got %+v", got)
		}
	})
}

func TestNumericID(t *testing.T) {
	for seg, wantOK := range map[string]bool{"1": true, "42": true, "0": true, "": false, "current": false, "1a": false, "a1": false, "12x": false} {
		if _, ok := numericID(seg); ok != wantOK {
			t.Errorf("numericID(%q) ok=%v, want %v", seg, ok, wantOK)
		}
	}
}

func runIDOR(t *testing.T, vulnerable bool) *APIReport {
	t.Helper()
	srv := bubble.Serve(t, idorApp(vulnerable))
	t.Cleanup(srv.Close)
	page := &forwardingPage{base: srv.URL, cookie: "session=alice", client: srv.Client()}
	// Observed endpoint: alice's own order #1.
	eps := []Endpoint{{Method: "GET", Path: "/api/orders/1"}}
	return Run(context.Background(), loopbackTarget(t, srv), eps, Config{Page: page})
}

func idorOutcome(r *APIReport) CheckOutcome {
	for _, c := range r.Checks {
		if c.Check == "other-users-objects" {
			return c
		}
	}
	return CheckOutcome{}
}

func TestIDOR_FindsAnotherUsersObjectViaThePage(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		bad := idorOutcome(runIDOR(t, true))
		if bad.Status != StatusFound {
			t.Errorf("vulnerable IDOR app: want found, got %+v", bad)
		}
		if bad.ExercisedAs != ExercisedPageSession {
			t.Errorf("IDOR finding exercised_as=%q, want %q", bad.ExercisedAs, ExercisedPageSession)
		}
		good := idorOutcome(runIDOR(t, false))
		if good.Status != StatusPassed {
			t.Errorf("secure twin: want passed, got %+v", good)
		}
	})
}

// With no page sender, IDOR cannot be judged and is recorded not tested,
// marked as needing a session.
func TestIDOR_NoPageIsNotTested(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		srv := bubble.Serve(t, idorApp(true))
		defer srv.Close()
		rep := Run(context.Background(), loopbackTarget(t, srv), []Endpoint{{Method: "GET", Path: "/api/orders/1"}}, Config{})
		got := idorOutcome(rep)
		if got.Status != StatusNotTested || got.ExercisedAs != ExercisedNone {
			t.Errorf("no-page IDOR: want not_tested/none, got %+v", got)
		}
	})
}

// cookieAuthApp is a protected resource whose auth is a session cookie (what
// the page sender carries). vulnerable serves regardless; secure requires it.
func cookieAuthApp(vulnerable bool) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/account", func(w http.ResponseWriter, r *http.Request) {
		if !vulnerable && r.Header.Get("Cookie") == "" {
			w.WriteHeader(401)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":1,"email":"alice@example.com","balance":4200}`))
	})
	return mux
}

func missingAuthOutcome(r *APIReport) CheckOutcome {
	for _, c := range r.Checks {
		if c.Check == "missing-auth" {
			return c
		}
	}
	return CheckOutcome{}
}

// With the page sender, missing-auth is a true signed-in vs no-session
// comparison. The vulnerable app serves both; the twin serves only with the
// session cookie.
func TestMissingAuth_PageSessionComparison(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		run := func(vulnerable bool) CheckOutcome {
			srv := bubble.Serve(t, cookieAuthApp(vulnerable))
			t.Cleanup(srv.Close)
			page := &forwardingPage{base: srv.URL, cookie: "session=alice", client: srv.Client()}
			rep := Run(context.Background(), loopbackTarget(t, srv), []Endpoint{{Method: "GET", Path: "/api/account"}}, Config{Page: page})
			return missingAuthOutcome(rep)
		}
		bad := run(true)
		if bad.Status != StatusFound || bad.ExercisedAs != ExercisedPageSession {
			t.Errorf("vulnerable: want found/page_session, got %+v", bad)
		}
		good := run(false)
		if good.Status != StatusPassed || good.ExercisedAs != ExercisedPageSession {
			t.Errorf("twin: want passed/page_session, got %+v", good)
		}
	})
}
