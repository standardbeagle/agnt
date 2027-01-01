package secaudit

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/testutil/bubble"
)

func TestBudgetClamp_NeverExceedsCeilings(t *testing.T) {
	huge := Budget{
		MaxRequests:    1_000_000,
		MaxConcurrency: 1000,
		MaxRatePerSec:  100000,
		MaxBodyBytes:   1 << 30,
		MaxDuration:    24 * time.Hour,
	}
	c := huge.Clamp()
	if c.MaxRequests != MaxRequestsCeiling {
		t.Errorf("MaxRequests not clamped: %d", c.MaxRequests)
	}
	if c.MaxConcurrency != MaxConcurrencyCeiling {
		t.Errorf("MaxConcurrency not clamped: %d", c.MaxConcurrency)
	}
	if c.MaxRatePerSec != MaxRatePerSecCeiling {
		t.Errorf("MaxRatePerSec not clamped: %d", c.MaxRatePerSec)
	}
	if c.MaxBodyBytes != MaxBodyBytesCeiling {
		t.Errorf("MaxBodyBytes not clamped: %d", c.MaxBodyBytes)
	}
	if c.MaxDuration != MaxDurationCeiling {
		t.Errorf("MaxDuration not clamped: %v", c.MaxDuration)
	}
}

func TestBudgetClamp_FillsZero(t *testing.T) {
	c := Budget{}.Clamp()
	d := DefaultBudget()
	if c != d {
		t.Errorf("zero budget should clamp to default, got %+v want %+v", c, d)
	}
}

func TestAuthorize_Policy(t *testing.T) {
	none, change, all := Consent{}, Consent{StateChanging: true}, Consent{StateChanging: true, Delete: true}
	cases := []struct {
		method, path string
		consent      Consent
		allowed      bool
	}{
		{"GET", "/api/items", none, true},
		{"OPTIONS", "/api/items", none, true},
		{"POST", "/api/items", none, false},
		{"PUT", "/api/items", none, false},
		{"PATCH", "/api/items", none, false},
		{"TRACE", "/api/items", none, false},
		{"POST", "/api/items", change, true},
		{"DELETE", "/api/items/5", none, false},
		{"DELETE", "/api/items/5", change, false},
		{"DELETE", "/api/items/5", Consent{Delete: true}, true},
		{"GET", "/admin/reset", none, false},
		{"HEAD", "/items/5/delete", none, false},
		{"OPTIONS", "/admin/reset", none, false},
		{"GET", "/admin/re%73et", none, false},
		{"GET", "/admin/reset", change, true},
		{"GET", "/logout", all, false},
		{"GET", "/log%6Fut", all, false},
		{"GET", "/a/../logout", all, false},
		{"POST", "/api/payment", all, false},
		{"POST", "/send-email", all, false},
		{"POST", "/api/sms", all, false},
	}
	for _, tc := range cases {
		err := authorize(tc.method, tc.path, false, tc.consent)
		var pe *PolicyError
		if tc.allowed && err != nil {
			t.Errorf("%s %s %+v: refused: %v", tc.method, tc.path, tc.consent, err)
		}
		if !tc.allowed && !errors.As(err, &pe) {
			t.Errorf("%s %s %+v: want a policy refusal, got %v", tc.method, tc.path, tc.consent, err)
		}
	}
}

// What reaches the wire is what counts: the server records every request of a
// whole run over endpoints that tempt each probe.
func TestRun_NothingForbiddenReachesTheServer(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		eps := []Endpoint{
			{Method: "GET", Path: "/logout"}, // first GET: the burst must not pick it
			{Method: "GET", Path: "/admin/reset?scope=all"},
			{Method: "GET", Path: "/items?action=delete&id=4"},
			{Method: "GET", Path: "/api/items?q=a"},
			{Method: "POST", Path: "/api/items", SampleBody: `{"a":1}`},
			{Method: "DELETE", Path: "/api/items/7"},
			{Method: "POST", Path: "/api/payment"},
		}
		run := func(c Consent) map[string]int {
			var mu sync.Mutex
			got := map[string]int{}
			srv := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				mu.Lock()
				got[r.Method+" "+r.URL.Path]++
				mu.Unlock()
				_, _ = w.Write([]byte("{}"))
			}))
			defer srv.Close()
			Run(context.Background(), loopbackTarget(t, srv), eps, Config{Consent: c})
			return got
		}

		got := run(Consent{})
		if got["GET /api/items"] == 0 {
			t.Fatal("the run sent nothing at all, so the refusals below prove nothing")
		}
		for k := range got {
			if k != "GET /api/items" && k != "OPTIONS /api/items" && k != "GET /" { // GET / is the document check
				t.Errorf("without consent the server received %s", k)
			}
		}
		got = run(Consent{StateChanging: true})
		for k := range got {
			if strings.HasPrefix(k, "DELETE ") || strings.Contains(k, "logout") || strings.Contains(k, "payment") {
				t.Errorf("with only the state-change opt-in the server received %s", k)
			}
		}
		if got["POST /api/items"] == 0 || got["GET /admin/reset"] == 0 {
			t.Errorf("the state-change opt-in had no effect: %v", got)
		}
	})
}
