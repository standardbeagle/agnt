package proxy

import (
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestProvenanceReader_UntrustedCallerRefused(t *testing.T) {
	ps := newGateProxy(t)
	c, _ := newGateConn(t, ps, false)
	c.spawnHandler = func(func()) { t.Fatal("untrusted provenance lookup dispatched") }
	dispatch(c, &wsMessage{Type: "provenance_request", Data: map[string]any{"action": "context"}})
	require.Contains(t, diagnosticEvents(ps), "ws_privileged_frame_refused")
}

func TestProvenanceRoundTrip(t *testing.T) {
	ps := newGateProxy(t)
	for file, body := range map[string]string{
		"style.css":  "/* Theme Name: Lorem */\n.card {color:red}",
		"index.php":  `<main id="lorem"></main>`,
		"theme.json": `{"settings":{"custom":{"size":"2rem"}}}`,
	} {
		require.NoError(t, os.WriteFile(filepath.Join(ps.Path, file), []byte(body), 0600))
	}
	require.Equal(t, "WordPress", detectDesignStack(ps.Path))
	url := "/wp-content/themes/" + filepath.Base(ps.Path) + "/style.css"
	for _, tc := range []struct {
		action string
		params map[string]any
		key    string
		value  any
	}{
		{"context", nil, "stack", "wordpress"},
		{"theme", map[string]any{"asset_urls": []string{url}}, "path", "."},
		{"hierarchy", map[string]any{"theme_dir": ".", "input": map[string]any{"body_classes": []string{"blog"}}}, "chain", []any{"index.php"}},
		{"text_match", map[string]any{"tokens": map[string]any{"id": "lorem"}}, "count", float64(1)},
		{"rule", map[string]any{"stylesheet_url": url, "page_origin": "http://wp.test", "selector": ".card", "declarations": "color:red"}, "status", "mapped"},
		{"token", map[string]any{"theme_dir": ".", "name": "--wp--custom--size"}, "declared", "2rem"},
		{"unknown", nil, "", "context, theme, hierarchy, text_match, rule or token"},
		{"token", map[string]any{"theme_dir": "../other"}, "", "theme_dir"},
	} {
		t.Run(tc.action, func(t *testing.T) {
			c, stub := newGateConn(t, ps, true)
			dispatch(c, &wsMessage{Type: "provenance_request", Data: map[string]any{"action": tc.action, "params": tc.params, "request_id": "r1"}})
			require.Eventually(t, func() bool { return stub.count() == 1 }, 3*time.Second, time.Millisecond)
			reply := stub.frames(t)[0]
			require.Equal(t, "provenance_response", reply["type"])
			require.Equal(t, "r1", reply["request_id"])
			if tc.key == "" {
				require.Contains(t, reply["error"], tc.value)
				require.NotContains(t, reply, "result")
				return
			}
			require.NotContains(t, reply, "error")
			result := reply["result"].(map[string]any)
			require.Equal(t, tc.value, result[tc.key])
		})
	}
}

// The WordPress canonical redirect compares home_url's port with the
// upstream Host. Exercise the real Rewrite and local TLS transports together.
func TestProvenanceWordPressProxy(t *testing.T) {
	for _, tc := range []struct {
		name string
		tls  bool
	}{
		{"TestWP_LocalHTTPSTLSFallback", true}, {"TestWP_NoPortRedirectThroughProxy", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Host != r.Context().Value(http.LocalAddrContextKey).(net.Addr).String() {
					http.Redirect(w, r, "/canonical", 301)
					return
				}
				w.WriteHeader(http.StatusNoContent)
			})
			start := httptest.NewServer
			if tc.tls {
				start = httptest.NewTLSServer
			}
			backend := start(handler)
			defer backend.Close()
			ps, err := NewProxyServer(ProxyConfig{ID: "wp", TargetURL: backend.URL, MaxLogSize: 100, Path: t.TempDir()})
			require.NoError(t, err)
			t.Cleanup(func() { ps.pageTracker.Stop(); ps.StopChaos() })
			w := httptest.NewRecorder()
			ps.proxy.ServeHTTP(w, httptest.NewRequest("GET", "http://127.0.0.1:8123/", nil))
			require.Equal(t, http.StatusNoContent, w.Code)
			if tc.tls {
				require.True(t, servingFallback(t, ps).skipped.Load())
			}
		})
	}
}

func TestWordPressAnnotationAction(t *testing.T) {
	ps := newGateProxy(t)
	require.NoError(t, os.WriteFile(filepath.Join(ps.Path, "style.css"), []byte("Theme Name: Demo"), 0600))
	require.NoError(t, os.WriteFile(filepath.Join(ps.Path, "index.php"), nil, 0600))
	c, stub := newGateConn(t, ps, true)
	dispatch(c, &wsMessage{Type: "provenance_request", Data: map[string]any{
		"action": "annotation", "request_id": "paths",
		"params": map[string]any{"paths": []string{"theme:index.php", "theme:missing.php", "core:wp-load.php"}},
	}})
	require.Eventually(t, func() bool { return stub.count() == 1 }, 3*time.Second, time.Millisecond)
	require.Equal(t, []any{
		map[string]any{"status": "ok", "path": "index.php"},
		map[string]any{"status": "not_found", "path": ""},
		map[string]any{"status": "outside_project", "path": ""},
	}, stub.frames(t)[0]["result"])
	_, err := ps.provenanceResult("annotation", nil)
	require.ErrorContains(t, err, "requires paths")
}
