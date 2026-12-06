package proxy

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/devoidc"
	"github.com/standardbeagle/agnt/internal/testutil"
)

func TestIsAgntRoute(t *testing.T) {
	for _, p := range []string{"/__agnt", "/__agnt/oidc/state", "/__devtool_metrics", "/__devtool/x.js"} {
		if !IsAgntRoute(p) {
			t.Errorf("%s is agnt's route", p)
		}
	}
	// Near misses: app paths that only resemble agnt's.
	for _, p := range []string{"/__agntish", "/api/__agnt/oidc", "/devtool", "/"} {
		if IsAgntRoute(p) {
			t.Errorf("%s is the app's route", p)
		}
	}
}

// The persona chip asks /__agnt/oidc/state only when the shell says an issuer
// is mounted. Without one, the app answered that probe 404 on every page load
// and it surfaced to the agent as an http_4xx warning.
func TestShellFlagsDevOIDCOnlyWithAnIssuer(t *testing.T) {
	for _, withIssuer := range []bool{false, true} {
		backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/html")
			io.WriteString(w, "<!doctype html><html><head></head><body>app</body></html>")
		}))
		ps, err := NewProxyServer(ProxyConfig{ID: "oidc-flag", TargetURL: backend.URL, MaxLogSize: 50})
		if err != nil {
			t.Fatal(err)
		}
		ps.listen = testutil.LoopbackListen(t)
		if withIssuer {
			is, err := devoidc.New(devOIDCTestConfig())
			if err != nil {
				t.Fatal(err)
			}
			ps.SetDevOIDC(is)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		if err := ps.Start(ctx); err != nil {
			t.Fatal(err)
		}
		req, _ := http.NewRequest(http.MethodGet, "http://"+ps.ListenAddr+"/", nil)
		req.Header.Set("Sec-Fetch-Dest", "document")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		ps.Stop(context.Background())
		cancel()
		backend.Close()
		if !strings.Contains(string(body), `window.__devtool_role="chrome"`) {
			t.Fatalf("premise: a top-level navigation gets the shell: %.200s", body)
		}
		if got := strings.Contains(string(body), "window.__devtool_dev_oidc=true;"); got != withIssuer {
			t.Errorf("issuer=%v: shell dev-oidc flag present=%v", withIssuer, got)
		}
	}
}
