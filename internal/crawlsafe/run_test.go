package crawlsafe

import (
	"slices"
	"strings"
	"testing"
	"time"
)

func TestCrawlSafety_GuardedRunsNoScripts(t *testing.T) {
	permissions := map[State][]Action{
		"preflight": {ReadConfig},
		"guarded":   {BrowserSafeMethod},
		"verifying": {CanaryGET, MockReset},
		"breakable": {BrowserSafeMethod, BrowserOtherMethod, Hooks, MockMutate, MockReset, PersonaSignIn, RunScript, CanaryGET, ResetHook},
		"stopping":  {ResetHook, MockReset},
		"done":      {},
	}
	edges := map[State][]State{"preflight": {"guarded", "verifying"},
		"guarded": {"done"}, "verifying": {"guarded", "breakable", "done"},
		"breakable": {"stopping"},
		"stopping":  {"done"}}
	for s, want := range permissions {
		for _, a := range []Action{ReadConfig, BrowserSafeMethod, BrowserOtherMethod, Hooks, MockMutate, MockReset, PersonaSignIn, RunScript, CanaryGET, ResetHook} {
			if Allowed(s, a) != slices.Contains(want, a) {
				t.Error(s, a)
			}
		}
		for next := range permissions {
			var r Report
			r.State = s
			err := r.Transition(next)
			if (err == nil) != slices.Contains(edges[s], next) || err != nil && r.State != s || err == nil && r.State != next {
				t.Error(s, next, err)
			}
		}
	}
}

func TestCrawlReport(t *testing.T) {
	r := Report{State: "verifying"}
	for _, next := range []State{"breakable", "stopping", "done"} {
		if err := r.Transition(next); err != nil {
			t.Fatal(err)
		}
		if r.ResidualRisk != "- server-to-server calls to services that are **not** declared providers;\n- credentials the app reads from places other than its env and `.env*` files, such as a secrets manager or a config file;\n- a database that is not disposable." {
			t.Fatal(r)
		}
	}
}

func TestCrawlSafety_StopsOnReceiptChange(t *testing.T) {
	for _, field := range []string{"config hash", "pinned addresses", "PID", "start time", "mocks instance", "dev-oidc generation"} {
		r := Receipt{Pins: Pins{"app": {"::1"}}, Backends: map[string]Backend{"app": {PID: 1}}}
		ticks, hits := 0, 0
		r.Watch(t.Context(), time.Millisecond, func() Receipt {
			ticks++
			if ticks == 1 {
				return r
			}
			if ticks > 3 {
				t.Fatal("missed", field)
			}
			switch field {
			case "config hash":
				r.ConfigHash = "new"
			case "pinned addresses":
				r.Pins["app"][0] = "127.0.0.1"
			case "PID":
				r.Backends["app"] = Backend{PID: 2}
			case "start time":
				r.Backends["app"] = Backend{PID: 1, Start: time.Now()}
			case "mocks instance":
				r.MocksID = 1
			case "dev-oidc generation":
				r.OIDCGeneration++
			}
			return r
		}, func(reason string) {
			hits++
			if !strings.Contains(reason, field) {
				t.Fatal(reason)
			}
		})
		if ticks != 2 || hits != 1 {
			t.Fatal(field, ticks, hits)
		}
	}
}
