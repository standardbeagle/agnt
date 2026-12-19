package proxy

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

func waitForPageSessions(t *testing.T, ps *ProxyServer) []*PageSession {
	t.Helper()
	return wait.Value(t, "active page session", func() ([]*PageSession, bool) {
		sessions := ps.PageTracker().GetActiveSessions()
		return sessions, len(sessions) > 0
	}, wait.Within(500*time.Millisecond), wait.Show(func() string {
		return fmt.Sprintf("%d HTTP log entries", len(ps.Logger().Query(LogFilter{Types: []LogEntryType{LogTypeHTTP}})))
	}))
}

func waitForProxyHTTP(t *testing.T, url string) {
	t.Helper()
	client := http.Client{Timeout: 5 * time.Second}
	wait.Until(t, "HTTP response from "+url, func() bool {
		resp, err := client.Get(url)
		if err != nil {
			return false
		}
		resp.Body.Close()
		return true
	}, wait.Within(5*time.Second))
}

func TestProxy_PageTracking_Integration(t *testing.T) {
	// Create a backend server that serves HTML
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.WriteHeader(http.StatusOK)
			w.Write([]byte("<html><head></head><body>Hello World</body></html>"))
		case "/script.js":
			w.Header().Set("Content-Type", "application/javascript")
			w.WriteHeader(http.StatusOK)
			w.Write([]byte("console.log('hello');"))
		case "/api/data":
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusOK)
			w.Write([]byte(`{"status": "ok"}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(func() { backend.Close() })

	// Create proxy pointing to backend
	config := ProxyConfig{
		ID:         "test-proxy",
		TargetURL:  backend.URL,
		ListenPort: 0, // Auto-assign port
		MaxLogSize: 100,
	}

	ps, err := NewProxyServer(config)
	if err != nil {
		t.Fatalf("Failed to create proxy: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(func() { cancel() })

	if err := ps.Start(ctx); err != nil {
		t.Fatalf("Failed to start proxy: %v", err)
	}
	t.Cleanup(func() { ps.Stop(ctx) })

	// Wait for proxy to be ready
	select {
	case <-ps.Ready():
		// Server is ready
	case <-ctx.Done():
		t.Fatal("Context cancelled while waiting for proxy to be ready")
	}

	// Use ListenAddr directly since it now includes the bind address
	proxyURL := fmt.Sprintf("http://%s", ps.ListenAddr)

	// Make a request for the HTML page
	resp, err := http.Get(proxyURL + "/")
	if err != nil {
		t.Fatalf("Failed to request HTML page: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()

	t.Logf("HTML response status: %d", resp.StatusCode)
	t.Logf("HTML response Content-Type: %s", resp.Header.Get("Content-Type"))
	t.Logf("HTML response body length: %d", len(body))

	// Poll for session creation — logging runs after ServeHTTP returns,
	// which can race with the client reading the response under load.
	sessions := waitForPageSessions(t, ps)
	t.Logf("Page sessions after HTML request: %d", len(sessions))

	if len(sessions) != 1 {
		// Debug: check what logs we have
		stats := ps.Logger().Stats()
		t.Logf("Logger stats: total=%d, available=%d", stats.TotalEntries, stats.AvailableEntries)

		entries := ps.Logger().Query(LogFilter{Types: []LogEntryType{LogTypeHTTP}, Limit: 10})
		t.Logf("HTTP log entries: %d", len(entries))
		for i, entry := range entries {
			if entry.HTTP != nil {
				t.Logf("  Entry %d: %s %s -> %d, Content-Type: %s",
					i, entry.HTTP.Method, entry.HTTP.URL, entry.HTTP.StatusCode,
					entry.HTTP.ResponseHeaders["Content-Type"])
			}
		}

		t.Errorf("Expected 1 page session after HTML request, got %d", len(sessions))
	}

	// Make a request for a JavaScript file with Referer
	req, _ := http.NewRequest("GET", proxyURL+"/script.js", nil)
	req.Header.Set("Referer", proxyURL+"/")
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("Failed to request JS file: %v", err)
	}
	resp.Body.Close()

	t.Logf("JS response status: %d", resp.StatusCode)
	t.Logf("JS response Content-Type: %s", resp.Header.Get("Content-Type"))

	// The client can receive the response before ServeHTTP records it in the
	// page tracker. Wait for that observable result, as for the document above.
	require.Eventually(t, func() bool {
		sessions = ps.PageTracker().GetActiveSessions()
		return len(sessions) == 1 && len(sessions[0].Resources) == 1
	}, time.Second, time.Millisecond, "expected the JavaScript resource in the page session")

	// Make a request for an API endpoint (should NOT create a new session)
	resp, err = http.Get(proxyURL + "/api/data")
	if err != nil {
		t.Fatalf("Failed to request API: %v", err)
	}
	resp.Body.Close()

	sessions = ps.PageTracker().GetActiveSessions()
	t.Logf("Page sessions after API request: %d", len(sessions))
}

func TestProxy_PageTracking_URLFormat(t *testing.T) {
	// This test verifies what URL format is stored in page sessions
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Logf("Backend received request: URL=%s, Path=%s, Host=%s", r.URL.String(), r.URL.Path, r.Host)
		w.Header().Set("Content-Type", "text/html")
		w.Write([]byte("<html></html>"))
	}))
	t.Cleanup(func() { backend.Close() })

	config := ProxyConfig{
		ID:         "test-url",
		TargetURL:  backend.URL,
		ListenPort: 0,
		MaxLogSize: 100,
	}

	ps, err := NewProxyServer(config)
	if err != nil {
		t.Fatalf("Failed to create proxy: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(func() { cancel() })

	if err := ps.Start(ctx); err != nil {
		t.Fatalf("Failed to start proxy: %v", err)
	}
	t.Cleanup(func() { ps.Stop(ctx) })

	// Wait for proxy to be ready
	select {
	case <-ps.Ready():
		// Server is ready
	case <-ctx.Done():
		t.Fatal("Context cancelled while waiting for proxy to be ready")
	}

	// Use ListenAddr directly since it now includes the bind address
	proxyURL := fmt.Sprintf("http://%s", ps.ListenAddr)

	// Make the test request
	resp, err := http.Get(proxyURL + "/some/path?query=1")
	if err != nil {
		t.Fatalf("Failed to request: %v", err)
	}
	// Read full body to ensure complete response
	_, _ = io.ReadAll(resp.Body)
	resp.Body.Close()

	// Poll for session creation — logging runs after ServeHTTP returns,
	// which can race with the client reading the response under load.
	sessions := waitForPageSessions(t, ps)

	// Find the session for our test URL
	var testSession *PageSession
	for _, s := range sessions {
		t.Logf("Session found: %q", s.URL)
		if strings.Contains(s.URL, "some/path") {
			testSession = s
		}
	}

	if testSession == nil {
		t.Fatal("Session for /some/path?query=1 not found")
	}
	t.Logf("Test session URL: %q", testSession.URL)

	// Check that the URL contains the expected path and query
	if !strings.Contains(testSession.URL, "/some/path") {
		t.Errorf("Expected URL to contain '/some/path', got %q", testSession.URL)
	}
	if !strings.Contains(testSession.URL, "query=1") {
		t.Errorf("Expected URL to contain 'query=1', got %q", testSession.URL)
	}
}

func TestProxy_PageTracking_ResponseHeaders(t *testing.T) {
	// This test verifies that response headers are correctly captured and passed to PageTracker
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("X-Custom-Header", "test-value")
		w.WriteHeader(http.StatusOK)
		w.Write([]byte("<html><body>Test</body></html>"))
	}))
	t.Cleanup(func() { backend.Close() })

	config := ProxyConfig{
		ID:         "test-headers",
		TargetURL:  backend.URL,
		ListenPort: 0,
		MaxLogSize: 100,
	}

	ps, err := NewProxyServer(config)
	if err != nil {
		t.Fatalf("Failed to create proxy: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(func() { cancel() })

	if err := ps.Start(ctx); err != nil {
		t.Fatalf("Failed to start proxy: %v", err)
	}
	t.Cleanup(func() { ps.Stop(ctx) })

	// Wait for proxy to be ready
	select {
	case <-ps.Ready():
		// Server is ready
	case <-ctx.Done():
		t.Fatal("Context cancelled while waiting for proxy to be ready")
	}

	// Use ListenAddr directly since it now includes the bind address
	proxyURL := fmt.Sprintf("http://%s", ps.ListenAddr)

	// Make the test request
	resp, err := http.Get(proxyURL + "/")
	if err != nil {
		t.Fatalf("Failed to request: %v", err)
	}
	// Read full body to ensure complete response
	_, _ = io.ReadAll(resp.Body)
	resp.Body.Close()

	// Wait for HTTP log entry to appear (logging may be slightly async)
	entries := wait.Value(t, "HTTP log entry", func() ([]LogEntry, bool) {
		entries := ps.Logger().Query(LogFilter{Types: []LogEntryType{LogTypeHTTP}, Limit: 1})
		return entries, len(entries) > 0
	}, wait.Within(500*time.Millisecond))

	entry := entries[0].HTTP
	if entry == nil {
		t.Fatal("HTTP entry is nil")
	}

	t.Logf("Logged response headers: %+v", entry.ResponseHeaders)

	contentType := entry.ResponseHeaders["Content-Type"]
	if contentType == "" {
		// Check lowercase
		contentType = entry.ResponseHeaders["content-type"]
	}

	if !strings.Contains(contentType, "text/html") {
		t.Errorf("Expected Content-Type to contain 'text/html', got '%s'", contentType)
		t.Logf("All response headers: %+v", entry.ResponseHeaders)
	}
}
