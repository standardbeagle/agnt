package secaudit

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/standardbeagle/agnt/internal/testutil/bubble"
)

// site is the vulnerable app or its fixed twin. They serve the same routes.
func site(vulnerable bool) http.Handler {
	api := secureApp()
	if vulnerable {
		api = vulnerableApp()
	}
	mux := http.NewServeMux()
	mux.Handle("/api/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "TRACE" {
			if vulnerable {
				fmt.Fprintf(w, "TRACE %s HTTP/1.1\r\n", r.URL.Path)
				return
			}
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		if n := r.URL.Query().Get("burst"); n != "" && !vulnerable {
			w.Header().Set("X-Content-Type-Options", "nosniff")
			w.Header().Set("RateLimit-Remaining", "3")
		}
		api.ServeHTTP(w, r)
	}))
	mux.HandleFunc("/app.js", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "var a=1;\n")
		if vulnerable {
			fmt.Fprint(w, "//# sourceMappingURL=app.js.map\n")
		}
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/app.js.map" && vulnerable {
			fmt.Fprint(w, `{"version":3,"sources":["a.ts"],"sourcesContent":["let a=1"],"mappings":"AAAA"}`)
			return
		}
		// Any other path answers the page, as a single-page app does, so the
		// twin's missing source map comes back as HTML with a 200.
		w.Header().Set("Content-Type", "text/html")
		if vulnerable {
			w.Header().Set("Content-Security-Policy", "script-src 'self' 'unsafe-inline'")
			w.Header().Set("Set-Cookie", "session=abc123; Path=/")
		} else {
			w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self' 'nonce-r4nd' 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'")
			w.Header().Set("X-Content-Type-Options", "nosniff")
			w.Header().Set("Referrer-Policy", "same-origin")
			w.Header().Set("Set-Cookie", "session=abc123; Path=/; HttpOnly; SameSite=Lax")
		}
		fmt.Fprint(w, `<!doctype html><script src="/app.js"></script>`)
	})
	return mux
}

func runSite(t *testing.T, vulnerable bool) *APIReport {
	t.Helper()
	srv := bubble.Serve(t, site(vulnerable))
	defer srv.Close()
	// The burst takes the first admitted GET.
	eps := append([]Endpoint{{Method: "GET", Path: "/api/data?burst=1"}}, sampleEndpoints()...)
	return Run(context.Background(), loopbackTarget(t, srv), eps, Config{Pages: []string{"/"}, Consent: Consent{StateChanging: true}})
}

// provenElsewhere names checks whose hole needs its own server, and the test
// that plants it.
var provenElsewhere = map[string]string{
	"server-stability":    "TestRun_ReportsTheRequestThatKilledTheServer",
	"other-users-objects": "TestIDOR_FindsAnotherUsersObjectViaThePage",
}

func TestRegistry_EveryCheckHasAHoleAndAQuietTwin(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		bad, good := runSite(t, true), runSite(t, false)
		status := func(r *APIReport, id string) CheckOutcome {
			for _, c := range r.Checks {
				if c.Check == id {
					return c
				}
			}
			return CheckOutcome{}
		}
		for _, c := range Checks {
			if c.Engine == "browser" {
				continue // proven in the jstest tier; see TestBrowserChecks_RegistryMatchesShippedJS
			}
			if provenElsewhere[c.ID] != "" {
				continue
			}
			if got := status(bad, c.ID); got.Status != StatusFound {
				t.Errorf("%s did not find its planted hole: %+v", c.ID, got)
			}
			// Passed, not merely quiet: not_tested on the twin would prove nothing.
			if got := status(good, c.ID); got.Status != StatusPassed {
				t.Errorf("%s on the fixed twin: %+v %+v", c.ID, got, findingsByCheck(good, c.ID))
			}
		}
	})
}

// A server that really dies mid-run: it closes its listener and connections
// when it sees a quote.
func TestRun_ReportsTheRequestThatKilledTheServer(t *testing.T) {
	var srv *httptest.Server
	srv = bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(r.URL.Query().Get("q"), "'") {
			_ = srv.Listener.Close()
			panic(http.ErrAbortHandler)
		}
		fmt.Fprint(w, "{}")
	}))
	defer srv.Close()
	rep := Run(context.Background(), loopbackTarget(t, srv), []Endpoint{{Method: "GET", Path: "/find?q=a"}}, Config{})
	if !strings.Contains(rep.ServerDied, "/find?q=a") || !strings.Contains(rep.ServerDied, "%27") {
		t.Fatalf("want the request with the quote named, got %q (stopped: %q)", rep.ServerDied, rep.Stopped)
	}
	if len(findingsByCheck(rep, "server-stability")) != 1 {
		t.Fatalf("want one server-stability finding: %+v", rep.Findings)
	}
}

func TestCSPWeaknesses(t *testing.T) {
	for policy, weak := range map[string]bool{
		"default-src 'self'; base-uri 'self'": false,
		"script-src 'nonce-a' 'strict-dynamic' https: 'unsafe-inline'; object-src 'none'; base-uri 'none'": false,
		"default-src *; base-uri 'self'":                                      true,
		"script-src 'self' 'unsafe-eval'; object-src 'none'; base-uri 'self'": true,
		"img-src 'self'": true,
	} {
		got := cspWeaknesses(cspDirectives(http.Header{"Content-Security-Policy": {policy}}))
		if (len(got) > 0) != weak {
			t.Errorf("%q: weaknesses %v, want any=%v", policy, got, weak)
		}
	}
}

// The documented table is the registry, so the docs cannot claim a check that
// does not exist.
func TestDocsTableMatchesRegistry(t *testing.T) {
	raw, err := os.ReadFile("../../docs/mcp-tools.md")
	if err != nil {
		t.Fatal(err)
	}
	_, rest, ok := strings.Cut(string(raw), "<!-- secaudit-checks:start -->\n")
	got, _, ok2 := strings.Cut(rest, "<!-- secaudit-checks:end -->")
	if !ok || !ok2 {
		t.Fatal("docs/mcp-tools.md has no secaudit-checks table")
	}
	want := "| Check | Covers | Engine | What it looks for |\n|---|---|---|---|\n"
	for _, c := range Checks {
		engine := c.Engine
		if engine == "" {
			engine = "go"
		}
		want += fmt.Sprintf("| `%s` | %s | %s | %s |\n", c.ID, c.Side, engine, c.Title)
	}
	if got != want {
		t.Errorf("docs table differs from secaudit.Checks\ngot:\n%s\nwant:\n%s", got, want)
	}
}
