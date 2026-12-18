package crawlsafe

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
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
		"breakable": {"stopping", "done"},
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
		r.Watch(t.Context(), time.Millisecond, func(context.Context) (Receipt, error) {
			ticks++
			if ticks == 1 {
				return r, nil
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
			return r, nil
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

func TestCrawlReceiptFailures(t *testing.T) {
	for _, tc := range []struct {
		name    string
		recover bool
		want    string
		ticks   int
	}{
		{"third failure", false, "cannot re-check the receipt: lookup 3", 3},
		{"success resets count", true, "config hash changed", 6},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				r := Receipt{ConfigHash: "original"}
				calls := 0
				var stopped string
				r.Watch(t.Context(), time.Second, func(ctx context.Context) (Receipt, error) {
					calls++
					if tc.recover && calls == 3 {
						return r, nil
					}
					if calls >= 6 {
						return Receipt{ConfigHash: "changed"}, nil
					}
					return Receipt{}, fmt.Errorf("lookup %d", calls)
				}, func(reason string) { stopped = reason })
				if stopped != tc.want || calls != tc.ticks {
					t.Fatalf("stop after %d: %q", calls, stopped)
				}
			})
		})
	}
}

func TestCrawlReceiptTimeout(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
		defer cancel()
		var stopped string
		start := time.Now()
		Receipt{}.Watch(ctx, time.Second, func(ctx context.Context) (Receipt, error) {
			<-ctx.Done()
			return Receipt{}, ctx.Err()
		}, func(reason string) { stopped = reason })
		if stopped != "cannot re-check the receipt: context deadline exceeded" || time.Since(start) != 16*time.Second {
			t.Fatal(stopped, time.Since(start))
		}
	})
}

func TestCrawlReceiptCancel(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		entered, release, done := make(chan struct{}), make(chan struct{}), make(chan struct{})
		go func() {
			defer close(done)
			Receipt{}.Watch(ctx, time.Second, func(context.Context) (Receipt, error) {
				close(entered)
				<-release // emulate a non-cancelable file read
				return Receipt{}, nil
			}, func(reason string) { t.Error(reason) })
		}()
		<-entered
		cancel()
		defer close(release)
		select {
		case <-done:
		case <-time.After(time.Second):
			t.Fatal("watcher did not join")
		}
	})
}
