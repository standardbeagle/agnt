package proxy

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/debug"
	"github.com/standardbeagle/agnt/internal/httpcaps"
	"github.com/standardbeagle/agnt/internal/publish"
	"github.com/standardbeagle/agnt/internal/tunnel"
)

// Stop gracefully stops the proxy server.
func (ps *ProxyServer) Stop(ctx context.Context) error {
	debug.Log("proxy", "Stop: id=%s", ps.ID)
	ps.mu.Lock()
	defer ps.mu.Unlock()

	wasRunning, err := ps.teardownLocked(ctx)
	if !wasRunning {
		debug.Log("proxy", "Stop: proxy %s not running", ps.ID)
		return errProxyNotRunning
	}
	return err
}

// teardown releases everything the proxy owns, whatever state it is in. It is
// Stop without the "not running" error, for callers retiring a crashed proxy.
func (ps *ProxyServer) teardown(ctx context.Context) {
	ps.mu.Lock()
	defer ps.mu.Unlock()
	_, _ = ps.teardownLocked(ctx)
}

// teardownLocked is the body of Stop. ps.mu must be held.
//
// It runs in full regardless of `running`, which is status only: runServer
// clears it when Serve returns unexpectedly, and a proxy in that state still
// owns its context (health probe, restart loop), its named tunnel and
// cloudflared child, and every hijacked WebSocket connection. Returning early
// on !running left all of those alive behind a proxy the manager had already
// deregistered — and a Stop landing in the restart backoff let runServer
// rebind and serve again. Every step is idempotent, so a second Stop is safe.
func (ps *ProxyServer) teardownLocked(ctx context.Context) (wasRunning bool, err error) {
	wasRunning = ps.running.Load()

	// Stop tunnel first
	if n := ps.tunnel.Swap(nil); n != nil {
		n.stop()
	}

	// Cancelling under ps.mu is what stops a pending auto-restart: runServer
	// re-checks the context under the same lock before it publishes a rebound
	// server.
	if ps.cancelFunc != nil {
		ps.cancelFunc()
	}

	if srv := ps.httpServer.Load(); srv != nil {
		err = srv.Shutdown(ctx)
	}
	// Shutdown closes only the listeners Serve already tracks; close ours too
	// so the port is free when Stop returns even if runServer has not reached
	// Serve yet (a same-port Replace would otherwise hit "address in use").
	// Serve on the closed listener then returns at once and runServer exits on
	// the cancelled context. A second close only reports net.ErrClosed.
	if ps.listener != nil {
		if cerr := ps.listener.Close(); cerr != nil && !errors.Is(cerr, net.ErrClosed) {
			debug.Log("proxy", "error closing listener of proxy %s: %v", ps.ID, cerr)
		}
		ps.listener = nil
	}
	ps.running.Store(false)

	// Close active WebSocket connections and drop them from the registry so a
	// restart on the same port does not inherit stale conns (broadcasts to a
	// dead conn, or a slow drain goroutine outliving the server).
	ps.wsConns.Range(func(key, value any) bool {
		if c, ok := connFromMap(value).(interface{ Close() error }); ok {
			// Best-effort: closing a conn we are tearing down anyway; an error
			// here only means the peer already went away.
			if err := c.Close(); err != nil {
				debug.Log("proxy", "error closing WS conn during shutdown of proxy %s: %v", ps.ID, err)
			}
		}
		ps.wsConns.CompareAndDelete(key, value)
		return true
	})

	// Release idle backend connections so the pool does not keep half-open
	// sockets to a backend that may itself be restarting.
	ps.closeIdleBackendConns()

	// Stop the page-tracker actor goroutine after the HTTP server has drained
	// (no more TrackHTTPRequest senders).
	ps.pageTracker.Stop()

	// The large exec results this proxy saved die with it: their only
	// pointers are its traffic log and the exec replies it already sent.
	ps.removeLargeResults()

	// Mirror the proxy_started diagnostic (server.go Start) so STREAM-EVENTS
	// consumers can tear down a forward event-driven rather than only on the
	// next periodic PROXY LIST poll. Once per started proxy: a crashed proxy
	// announced its start too, and a repeated Stop must not announce twice.
	if ps.started && !ps.stopAnnounced {
		ps.stopAnnounced = true
		ps.logger.LogDiagnostic(ProxyDiagnostic{
			Timestamp: time.Now(),
			Level:     DiagnosticInfo,
			Category:  "proxy",
			Event:     "proxy_stopped",
			Message:   fmt.Sprintf("proxy %s stopped", ps.ID),
			Target:    ps.ListenAddr,
			Data: map[string]any{
				"proxy_id":    ps.ID,
				"listen_addr": ps.ListenAddr,
			},
		})
	}

	// Deterministically reclaim the async onLogEntry worker goroutine now that
	// the proxy is fully torn down, rather than waiting on the finalizer
	// backstop (which nothing schedules while the daemon's ProxyManager still
	// references this server). Closed AFTER the proxy_stopped diagnostic above
	// so that event is still handed to the dispatcher. Close() is idempotent
	// and a no-op when no callback was ever registered.
	ps.logger.Close()

	return wasRunning, err
}

// IsRunning returns true if the proxy is running.
func (ps *ProxyServer) IsRunning() bool {
	return ps.running.Load()
}

// TunnelURL returns the public tunnel URL if a tunnel is running.
func (ps *ProxyServer) TunnelURL() string {
	if n := ps.tunnel.Load(); n != nil {
		return n.tun.PublicURL()
	}
	return ""
}

// IsTunnelRunning returns true if the proxy's own tunnel is connected.
func (ps *ProxyServer) IsTunnelRunning() bool {
	n := ps.tunnel.Load()
	return n != nil && n.tun.State() == tunnel.StateConnected
}

// HasTunnel returns true if the proxy declares its own tunnel.
func (ps *ProxyServer) HasTunnel() bool {
	return ps.namedTunnelSetup != nil
}

// Logger returns the traffic logger.
func (ps *ProxyServer) Logger() *TrafficLogger {
	return ps.logger
}

// PageTracker returns the page tracker for this proxy server.
func (ps *ProxyServer) PageTracker() *PageTracker {
	return ps.pageTracker
}

// ChaosEngine returns the chaos engine for this proxy server.
func (ps *ProxyServer) ChaosEngine() *ChaosEngine {
	return ps.chaosEngine
}

// Ready returns a channel that is closed when the server is ready to accept connections.
// Use this to wait for server readiness instead of polling or sleeping.
func (ps *ProxyServer) Ready() <-chan struct{} {
	return ps.ready
}

// SetOverlayEndpoint configures the overlay endpoint for forwarding events.
// Example: "http://127.0.0.1:19191"
func (ps *ProxyServer) SetOverlayEndpoint(endpoint string) {
	ps.overlayNotifier.SetEndpoint(endpoint)
}

// AutoRestart reports whether the proxy restarts its listener after a crash.
func (ps *ProxyServer) AutoRestart() bool {
	return ps.autoRestart
}

// OverlayEndpoint returns the overlay endpoint this proxy is bound to, or "".
func (ps *ProxyServer) OverlayEndpoint() string {
	return ps.overlayNotifier.GetEndpoint()
}

// CompareAndSwapOverlayEndpoint rebinds the proxy to next only while it is
// still bound to old ("" meaning unbound), and reports whether it did.
func (ps *ProxyServer) CompareAndSwapOverlayEndpoint(old, next string) bool {
	return ps.overlayNotifier.CompareAndSwapEndpoint(old, next)
}

// HasOverlayEndpoint returns true if this proxy has an overlay endpoint bound.
func (ps *ProxyServer) HasOverlayEndpoint() bool {
	return ps.overlayNotifier.IsEnabled()
}

// SetPublicURL sets the public URL for tunnel services.
// This URL is used for URL rewriting when behind a tunnel.
// Example: "https://abc123.trycloudflare.com"
func (ps *ProxyServer) SetPublicURL(publicURL string) {
	ps.publicURL.Store(&publicURLBinding{url: publicURL})
}

// publicURLBinding is immutable. A tunnel binding expires with its process,
// restoring the previous live binding without a cleanup goroutine.
type publicURLBinding struct {
	url      string
	done     <-chan struct{}
	previous *publicURLBinding
	// kind says what put the URL here: the tunnel agnt itself started
	// (SetTunnelURL), or "" for a URL bound any other way (SetPublicURL — an
	// operator's public-url, a restored value). It is the source of truth for
	// the control WebSocket's local-caller rule; a hostname is not, because
	// the same hostnames serve kinds of tunnel that behave differently.
	kind TunnelKind
}

// TunnelKind names the kind of tunnel agnt started in front of a proxy.
type TunnelKind string

const (
	// TunnelKindCloudflareQuick is `cloudflared tunnel --url` (a
	// *.trycloudflare.com quick tunnel) pointed at the proxy's own listener.
	TunnelKindCloudflareQuick TunnelKind = "cloudflare-quick"
	// TunnelKindCloudflareNamed is the proxy's own named Cloudflare tunnel,
	// which forwards to a separate ingress listener.
	TunnelKindCloudflareNamed TunnelKind = "cloudflare-named"
	// TunnelKindTailscaleServe is `tailscale serve` (tailnet-private).
	TunnelKindTailscaleServe TunnelKind = "tailscale-serve"
	// TunnelKindNgrok is `ngrok http`.
	TunnelKindNgrok TunnelKind = "ngrok"
)

// SetTunnelURL binds URL rewriting to the lifetime of a tunnel agnt started.
// kind is what started it; pass "" only when that is genuinely unknown, in
// which case the binding gets no treatment that depends on the provider.
func (ps *ProxyServer) SetTunnelURL(url string, done <-chan struct{}, kind TunnelKind) {
	for {
		previous := ps.activePublicURL()
		binding := &publicURLBinding{url: url, done: done, previous: previous, kind: kind}
		if ps.publicURL.CompareAndSwap(previous, binding) {
			return
		}
	}
}

func (ps *ProxyServer) activePublicURL() *publicURLBinding {
	for {
		binding := ps.publicURL.Load()
		if binding == nil || binding.done == nil {
			return binding
		}
		select {
		case <-binding.done:
			ps.publicURL.CompareAndSwap(binding, binding.previous)
		default:
			return binding
		}
	}
}

// CopyPublicURLFrom preserves tunnel lifetimes across a proxy restart.
func (ps *ProxyServer) CopyPublicURLFrom(previous *ProxyServer) {
	ps.publicURL.Store(previous.activePublicURL())
}

// GetPublicURL returns the public URL for tunnel services, or "" if unset.
func (ps *ProxyServer) GetPublicURL() string {
	if p := ps.activePublicURL(); p != nil {
		return p.url
	}
	return ""
}

// SetStatusURL sets the display-only address the overlay shows for this
// proxy. Deliberately NOT wired into the URL rewriter or the origin check —
// see ProxyConfig.StatusURL for why that separation exists.
func (ps *ProxyServer) SetStatusURL(statusURL string) {
	ps.statusURL.Store(&statusURL)
}

// GetStatusURL returns the display-only address, or "" if unset.
func (ps *ProxyServer) GetStatusURL() string {
	if p := ps.statusURL.Load(); p != nil {
		return *p
	}
	return ""
}

// SetSessionClientFactory sets the factory for creating session clients.
// This is used by the browser session API to communicate with the daemon.
//
// The factory's clients must be bound to this proxy's project: the browser
// never chooses a scope (see ws_session.go), so whatever the client can reach
// is what a page on this proxy can reach. Safe to call while serving; nil
// removes it.
func (ps *ProxyServer) SetSessionClientFactory(factory SessionClientFactory) {
	if factory == nil {
		ps.sessionClientFactory.Store(nil)
		return
	}
	ps.sessionClientFactory.Store(&factory)
}

// sessionClient builds a client for one browser session/store request. ok is
// false when no factory is installed.
func (ps *ProxyServer) sessionClient() (client SessionClient, ok bool, err error) {
	factory := ps.sessionClientFactory.Load()
	if factory == nil {
		return nil, false, nil
	}
	client, err = (*factory)()
	return client, true, err
}

// OverlayNotifier returns the overlay notifier for direct access.
func (ps *ProxyServer) OverlayNotifier() *OverlayNotifier {
	return ps.overlayNotifier
}

// FlushConnections replaces the transport to kill both idle and in-flight
// connections to the backend. Call this when the backend restarts so requests
// don't hang on half-open TCP connections waiting for the OS timeout.
func (ps *ProxyServer) FlushConnections() {
	// Each pool is swapped behind its own atomic pointer (swapTransport), so
	// this is safe against in-flight RoundTrips and against itself — a backend
	// restart fails many requests at once and each calls here. The wrappers
	// (chaos, TLS fallback and its skipped state) are left in place: replacing
	// the chain with a bare clone dropped the TLS fallback, after which a
	// self-signed backend failed verification until the proxy was recreated.
	switch {
	case ps.tlsFallback != nil:
		ps.tlsFallback.flush()
	case ps.baseTransport != nil:
		ps.baseTransport.flush()
	default:
		return
	}
	debug.Log("proxy", "Replaced transport for proxy %s (flushed all connections)", ps.ID)
}

// closeIdleBackendConns releases idle backend connections on every pool.
func (ps *ProxyServer) closeIdleBackendConns() {
	if ps.tlsFallback != nil {
		ps.tlsFallback.closeIdle()
	}
	if ps.baseTransport != nil {
		ps.baseTransport.closeIdle()
	}
}

// SetDependencies registers the set of dependency names the proxy
// must wait on before it begins forwarding requests. Passing an empty
// or nil slice opens the gate immediately. See readiness.go for the
// full contract.
func (ps *ProxyServer) SetDependencies(deps []string) {
	if ps.readiness == nil {
		return
	}
	ps.readiness.SetDependencies(deps)
}

// MarkDependencyReady removes dep from the pending set. Returns true
// when the call transitions the gate from closed to open, so the
// caller can fire a one-shot proxy_ready event.
func (ps *ProxyServer) MarkDependencyReady(dep string) (openedNow bool) {
	if ps.readiness == nil {
		return false
	}
	return ps.readiness.MarkDependencyReady(dep)
}

// IsReadyForForwarding returns true when the readiness gate is open
// (no pending dependencies). This is separate from IsRunning, which
// only reports whether the underlying HTTP server is serving
// connections — a running proxy may still be gated.
func (ps *ProxyServer) IsReadyForForwarding() bool {
	if ps.readiness == nil {
		return true
	}
	return ps.readiness.IsReady()
}

// PendingDependencies returns the sorted list of dependencies the
// proxy is still waiting on. Returns an empty slice when the gate is
// open. Callers may modify the returned slice safely.
func (ps *ProxyServer) PendingDependencies() []string {
	if ps.readiness == nil {
		return nil
	}
	return ps.readiness.PendingDependencies()
}

// formatPendingJSON renders a JSON array literal for the pending list.
// Kept separate from encoding/json.Marshal so the logging branch in
// handleProxy can build the body without allocating a map.
func formatPendingJSON(pending []string) string {
	if len(pending) == 0 {
		return "[]"
	}
	out := "["
	for i, p := range pending {
		if i > 0 {
			out += ","
		}
		// Minimal JSON string escape for the characters that can legally
		// appear in a process ID (letters, digits, colon, dash, dot,
		// underscore). Any escape-requiring char is replaced with a
		// placeholder so the JSON stays valid without pulling in
		// encoding/json here.
		out += `"` + escapePendingName(p) + `"`
	}
	out += "]"
	return out
}

// escapePendingName replaces JSON-unsafe characters in a dependency
// name. In practice dependency names are script IDs or process IDs,
// which only contain alphanumerics and `:-._/`; the escape is a
// defensive no-op for the common case.
func escapePendingName(s string) string {
	needsEscape := false
	for _, r := range s {
		if r == '"' || r == '\\' || r < 0x20 {
			needsEscape = true
			break
		}
	}
	if !needsEscape {
		return s
	}
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		switch {
		case r == '"':
			b.WriteString(`\"`)
		case r == '\\':
			b.WriteString(`\\`)
		case r < 0x20:
			b.WriteRune(' ')
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

// Stats returns proxy statistics.
func (ps *ProxyServer) Stats() ProxyStats {
	stats := ProxyStats{
		ID:            ps.ID,
		TargetURL:     ps.TargetURL.String(),
		ListenAddr:    ps.ListenAddr,
		URL:           ps.URL(),
		Path:          ps.Path,
		BindAddress:   ps.BindAddress,
		PublicURL:     ps.GetPublicURL(),
		StatusURL:     ps.GetStatusURL(),
		Running:       ps.running.Load(),
		Uptime:        time.Since(ps.startTime),
		TotalRequests: ps.requestSeq.Load(),
		LoggerStats:   ps.logger.Stats(),
		AutoRestart:   ps.autoRestart,
	}

	// Include last error if server crashed
	if errVal := ps.lastError.Load(); errVal != nil {
		stats.LastError = errVal.(string)
	}

	// Include restart count from current window
	ps.restartsMu.Lock()
	now := time.Now()
	cutoff := now.Add(-ps.restartWindow)
	restartCount := 0
	for _, t := range ps.restarts {
		if t.After(cutoff) {
			restartCount++
		}
	}
	ps.restartsMu.Unlock()
	stats.RestartCount = restartCount

	// Backend health probe state
	stats.BackendHealthy = ps.backendHealthy.Load()
	stats.ConsecutiveFailures = ps.healthFailCount.Load()
	if t, ok := ps.lastHealthCheck.Load().(time.Time); ok && !t.IsZero() {
		stats.LastHealthCheck = t
	}

	// Restart backoff state
	stats.BackoffDelay = time.Duration(ps.backoffDuration.Load())

	// Readiness gate state — distinguishes "waiting for dependencies"
	// from plain "running" in proxy list / proxy status output. When
	// the proxy has no declared `wait-for`, ReadyForForwarding is
	// always true and WaitingFor is empty.
	if ps.readiness != nil {
		stats.ReadyForForwarding = ps.readiness.IsReady()
		stats.WaitingFor = ps.readiness.PendingDependencies()
	} else {
		stats.ReadyForForwarding = true
	}

	return stats
}

// ProxyStats holds proxy statistics.
type ProxyStats struct {
	ID            string        `json:"id"`
	TargetURL     string        `json:"target_url"`
	ListenAddr    string        `json:"listen_addr"`
	URL           string        `json:"url"`                    // What a client dials: scheme + host + port (see ProxyServer.URL)
	Path          string        `json:"path,omitempty"`         // Working directory where proxy was created
	BindAddress   string        `json:"bind_address,omitempty"` // Bind address (127.0.0.1 or 0.0.0.0)
	PublicURL     string        `json:"public_url,omitempty"`   // Public URL for tunnels
	StatusURL     string        `json:"status_url,omitempty"`   // Display-only address shown in the overlay
	Running       bool          `json:"running"`
	Uptime        time.Duration `json:"uptime"`
	TotalRequests int64         `json:"total_requests"`
	LoggerStats   LoggerStats   `json:"logger_stats"`
	LastError     string        `json:"last_error,omitempty"` // Set if server crashed
	RestartCount  int           `json:"restart_count"`        // Number of restarts in current window
	AutoRestart   bool          `json:"auto_restart"`         // Whether auto-restart is enabled

	// Backend health probe state
	BackendHealthy      bool      `json:"backend_healthy"`                // false after consecutive probe failures
	LastHealthCheck     time.Time `json:"last_health_check,omitempty"`    // time of last probe
	ConsecutiveFailures int32     `json:"consecutive_failures,omitempty"` // current consecutive failure count

	// Restart backoff
	BackoffDelay time.Duration `json:"backoff_delay,omitempty"` // current backoff base duration (0 = no backoff active)

	// Readiness gate (wait-for dependencies). ReadyForForwarding is
	// false while the proxy is gating on declared script dependencies;
	// WaitingFor holds the sorted list of pending dep names. An empty
	// WaitingFor with ReadyForForwarding=true is the normal running case.
	ReadyForForwarding bool     `json:"ready_for_forwarding"`
	WaitingFor         []string `json:"waiting_for,omitempty"`
}

// handleProxy handles HTTP requests and logs traffic.
func (ps *ProxyServer) handleProxy(w http.ResponseWriter, r *http.Request) {
	startTime := time.Now()
	seq := ps.requestSeq.Add(1)
	reqID := fmt.Sprintf("req-%d", seq)

	reqHeaders := captureHeaders(r.Header)
	// Readiness gate: if the proxy is still waiting on declared
	// dependencies, reject with a sentinel 503 instead of forwarding.
	// The body marker (`agnt_proxy_not_ready`) lets the incident adapter drop
	// these responses from its error feed during the startup race.
	if ps.readiness != nil && !ps.readiness.IsReady() {
		pending := ps.readiness.PendingDependencies()
		writeReadinessNotReady(w, pending)

		// Log the 503 so proxylog query can still surface it on demand,
		// but leave it flagged as a gate response via the Error field.
		ps.logger.LogHTTP(HTTPLogEntry{
			ID:             reqID,
			Timestamp:      startTime,
			Method:         r.Method,
			URL:            publish.ScrubSharePath(r.URL.String()),
			RequestHeaders: reqHeaders,
			StatusCode:     http.StatusServiceUnavailable,
			ResponseBody:   `{"error":"` + ReadinessSentinel + `","pending":` + formatPendingJSON(pending) + `}`,
			Duration:       time.Since(startTime),
			Error:          ReadinessSentinel,
		})
		return
	}

	// Check if this is a WebSocket upgrade request
	isWebSocket := r.Method == http.MethodGet && r.ContentLength == 0 &&
		strings.EqualFold(r.Header.Get("Upgrade"), "websocket") &&
		strings.Contains(strings.ToLower(r.Header.Get("Connection")), "upgrade")

	if isWebSocket {
		debug.Log("proxy", "WebSocket upgrade detected: %s %s", r.Method, r.URL.Path)
	}

	// Capture the request body when it is small and its length is known. A
	// chunked/unknown-length or oversized body is deliberately NOT read (reading
	// it would require buffering an unbounded stream — the same OOM vector the
	// response recorder guards against), but the reason is recorded as a marker
	// so the agent can tell "no body" apart from "body present but not captured".
	//
	// While a chaos rule matches on the body (body_pattern, graphql_operation)
	// a body up to maxChaosMatchBody is read too, so the rule can see it; the
	// log still keeps only a body under maxRecordedBody.
	var reqBody string
	var matchBody []byte
	readLimit := int64(maxRecordedBody)
	if ps.chaosEngine.NeedsBody() {
		readLimit = maxChaosMatchBody
	}
	switch {
	case isWebSocket || r.Body == nil || r.ContentLength == 0:
		// No body to capture (or a genuinely empty one) — leave reqBody empty.
	case r.ContentLength < 0:
		reqBody = "[request body not captured: chunked or unknown length]"
		r.Body = newIdleDeadlineBody(r.Body, w, requestBodyIdleTimeout)
	case r.ContentLength >= readLimit:
		reqBody = fmt.Sprintf("[request body not captured: %d bytes exceeds %dKB cap]",
			r.ContentLength, maxRecordedBody/1024)
		r.Body = newIdleDeadlineBody(r.Body, w, requestBodyIdleTimeout)
	default:
		// This listener has no whole-request read deadline (it streams — see
		// httpcaps.Streaming), so bound this one buffered read: a client that
		// declares a small body and never sends it would otherwise hold the
		// handler, and its connection slot, for as long as it liked. The
		// deadline is lifted again before the request is forwarded. A writer
		// that cannot take a deadline (a test recorder) is left as it was.
		rc := http.NewResponseController(w)
		deadlineSet := rc.SetReadDeadline(time.Now().Add(requestBodyCaptureTimeout)) == nil
		bodyBytes, err := io.ReadAll(r.Body)
		if deadlineSet {
			_ = rc.SetReadDeadline(time.Time{})
		}
		if err != nil {
			// The body is partially consumed; forwarding it with the original
			// Content-Length intact would leave the backend waiting for bytes
			// that never come (hang). Fail the request instead.
			ps.logger.LogHTTP(HTTPLogEntry{
				ID:             reqID,
				Timestamp:      startTime,
				Method:         r.Method,
				URL:            publish.ScrubSharePath(r.URL.String()),
				RequestHeaders: reqHeaders,
				StatusCode:     http.StatusBadRequest,
				Duration:       time.Since(startTime),
				Error:          fmt.Sprintf("request body read error: %v", err),
				Untrusted:      !ps.httpCallerTrusted(r),
			})
			http.Error(w, "failed to read request body", http.StatusBadRequest)
			return
		}
		if len(bodyBytes) >= maxRecordedBody {
			reqBody = fmt.Sprintf("[request body not captured: %d bytes exceeds %dKB cap]",
				len(bodyBytes), maxRecordedBody/1024)
		} else {
			reqBody = string(bodyBytes)
		}
		matchBody = bodyBytes
		// Restore body for proxy. GetBody lets a transport retry replay it
		// (TLSFallbackTransport's insecure retry after a certificate error).
		r.Body = io.NopCloser(bytes.NewReader(bodyBytes))
		r.GetBody = func() (io.ReadCloser, error) {
			return io.NopCloser(bytes.NewReader(bodyBytes)), nil
		}
	}

	// errorHandler receives the rewritten outbound request; it judges the caller by this one.
	r = r.WithContext(context.WithValue(r.Context(), inboundRequestKey{}, r))

	// For WebSocket upgrades, proxy directly without response recording
	if isWebSocket {
		// Log the upgrade request
		ps.logger.LogHTTP(HTTPLogEntry{
			ID:             reqID,
			Timestamp:      startTime,
			Method:         r.Method,
			URL:            publish.ScrubSharePath(r.URL.String()),
			RequestHeaders: reqHeaders,
			StatusCode:     http.StatusSwitchingProtocols,
			Duration:       0,
		})

		// Proxy the WebSocket upgrade directly
		ps.proxy.ServeHTTP(w, r)
		return
	}

	// Check for chaos rules that apply to this request. The match is made
	// once, against the inbound path, and carried to ChaosTransport.
	if matchBody != nil {
		r = r.WithContext(WithChaosBody(r.Context(), matchBody))
	}
	chaosRules := ps.chaosEngine.MatchingRules(r)
	r = r.WithContext(WithChaosMatch(r.Context(), chaosRules))

	// HTTP error injection - return error without calling backend
	if errorCode, errorMsg := ps.chaosEngine.GetHTTPError(chaosRules); errorCode != 0 {
		// A fault on the security audit's own labelled request (its in-page
		// phase) is evidence for the audit, not app behaviour: it is marked a
		// probe and never watched by the swallowed-error detector.
		probeFault := AnyRunOwned(chaosRules) || ps.isSecurityProbe(r)
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("X-Chaos-Injected", "true")
		w.WriteHeader(errorCode)
		if errorMsg == "" {
			errorMsg = http.StatusText(errorCode)
		}
		w.Write([]byte(errorMsg))

		// Log the chaos-injected error
		ps.logger.LogHTTP(HTTPLogEntry{
			ID:                reqID,
			Timestamp:         startTime,
			Method:            r.Method,
			URL:               publish.ScrubSharePath(r.URL.String()),
			RequestHeaders:    reqHeaders,
			RequestBody:       reqBody,
			StatusCode:        errorCode,
			ResponseBody:      errorMsg,
			Duration:          time.Since(startTime),
			Chaos:             true,
			SecurityProbe:     probeFault,
			ChaosSwallowWatch: ps.chaosEngine.SwallowDetectEnabled() && !probeFault,
		})
		return
	}

	// Body-shaping chaos writers wrap the client's writer, and the recorder
	// sits on top of them: recorder → chaos writers → client. They must never
	// wrap the recorder itself — pointing the recorder at a writer that wraps
	// it made every Header/Write recurse between the two until the stack
	// overflowed, a fatal error that took the daemon down.
	var chaosWriter http.ResponseWriter = w

	// Slow-drip chaos - stream bytes slowly
	if bytesPerMs, chunkSize := ps.chaosEngine.GetSlowDripConfig(chaosRules); bytesPerMs > 0 {
		chaosWriter = NewSlowDripWriter(chaosWriter, bytesPerMs, chunkSize, r.Context())
	}

	// Connection drop chaos - drop connection mid-response
	if afterPercent, afterBytes := ps.chaosEngine.GetDropConfig(chaosRules); afterPercent > 0 || afterBytes > 0 {
		// We need to estimate content length for percentage-based drops
		// This is a best-effort estimate; actual size may vary
		expectedSize := int64(10 * 1024) // Default 10KB estimate
		chaosWriter = NewConnectionDropWriter(chaosWriter, afterPercent, afterBytes, expectedSize)
	}

	// Truncation chaos - truncate response body
	if truncatePercent := ps.chaosEngine.GetTruncateConfig(chaosRules); truncatePercent > 0 {
		expectedSize := int64(10 * 1024) // Default 10KB estimate
		chaosWriter = NewTruncationWriter(chaosWriter, truncatePercent, expectedSize)
	}

	// Create response recorder to capture response for non-WebSocket requests
	recorder := &responseRecorder{
		ResponseWriter: chaosWriter,
		statusCode:     http.StatusOK,
		body:           &bytes.Buffer{},
		reqID:          reqID,
	}
	// A request from this proxy's running security probe is the probe's, not
	// the app's: no flow or replay recording, no incident, no overlay error.
	probe := ps.isSecurityProbe(r)
	if !probe && !IsAgntRoute(r.URL.Path) {
		ps.lastAppRequest.Store(startTime.UnixNano())
	}
	if !probe {
		if fr, withBody := ps.beginFlow(r); fr != nil {
			// Runs after the transaction is recorded, also when it aborts.
			defer fr.end()
			recorder.flow = fr
			if withBody {
				recorder.flowBody = &bytes.Buffer{}
			}
		}
	}
	// A replaytest recording keeps the upstream's own response (see
	// replay_recorder.go); modifyResponse fills the capture.
	var replayCap *replayCapture
	if !probe {
		replayCap = ps.replayCaptureFor(r, reqHeaders)
	}
	if replayCap != nil {
		for _, h := range conditionalRequestHeaders {
			r.Header.Del(h)
		}
		r = r.WithContext(withReplayCapture(r.Context(), replayCap))
	}

	// Under a real server, ReverseProxy aborts a response whose body copy
	// fails — a client that went away mid-body, a chaos disconnect — by
	// panicking with http.ErrAbortHandler, so nothing after ServeHTTP runs.
	// The transaction is logged from this defer on that path, so an aborted
	// response still gets its one entry; the panic then continues to the
	// server, which closes the connection.
	completed := false
	defer func() {
		if completed {
			return
		}
		if r.Context().Err() != nil {
			recorder.clientCanceled = true
		}
		if recorder.proxyErr == "" {
			recorder.proxyErr = "response aborted before its body was complete"
		}
		ps.logProxiedRequest(r, reqID, startTime, reqHeaders, reqBody, recorder)
		ps.finishReplayCapture(r, replayCap, reqHeaders, reqBody, true, recorder.clientCanceled)
	}()

	// Proxy the request
	ps.proxy.ServeHTTP(recorder, r)
	completed = true
	ps.logProxiedRequest(r, reqID, startTime, reqHeaders, reqBody, recorder)
	ps.finishReplayCapture(r, replayCap, reqHeaders, reqBody, recorder.proxyErr != "", recorder.clientCanceled)
}

// logProxiedRequest records one forwarded request: its traffic-log entry, its
// page-tracker sample, and — for an error from a trusted caller — the overlay
// forward.
func (ps *ProxyServer) logProxiedRequest(r *http.Request, reqID string, startTime time.Time, reqHeaders map[string]string, reqBody string, recorder *responseRecorder) {
	duration := time.Since(startTime)

	// Capture response
	respHeaders := captureHeaders(recorder.Header())

	respBody := recorder.body.String()
	if recorder.binaryType != "" {
		respBody = fmt.Sprintf("[%s body not captured: %d bytes]", recorder.binaryType, recorder.skippedBytes)
	} else if recorder.truncated {
		respBody += TruncatedBodySuffix
	}

	// Log the HTTP transaction. A public walkthrough share path carries the
	// secret token in the path segment (/s/{token}); scrub it to hash[:8] BEFORE
	// it reaches the traffic log so the token never lands in a persisted URL
	// (INV-9). Non-share paths pass through unchanged.
	httpEntry := HTTPLogEntry{
		ID:              reqID,
		Timestamp:       startTime,
		Method:          r.Method,
		URL:             publish.ScrubSharePath(r.URL.String()),
		RequestHeaders:  reqHeaders,
		RequestBody:     reqBody,
		StatusCode:      recorder.statusCode,
		ResponseHeaders: respHeaders,
		ResponseBody:    respBody,
		Duration:        duration,
		Error:           recorder.proxyErr,
		// A skipped binary body counts only when bytes were skipped: an empty
		// image response is complete.
		ResponseBodyIncomplete: recorder.truncated || (recorder.binaryType != "" && recorder.skippedBytes > 0),
		SecurityProbe:          ps.isSecurityProbe(r),
	}
	if recorder.clientCanceled {
		httpEntry.StatusCode = StatusClientClosedRequest
	}
	// An error response becomes an incident whose text is the request's method
	// and path, so the caller's trust is recorded with it: a visitor on a
	// public tunnel chooses that path. Only error responses pay for the check.
	isError := httpEntry.StatusCode >= 400 && httpEntry.StatusCode != StatusClientClosedRequest &&
		!IsAgntRoute(r.URL.Path)
	if isError || recorder.proxyErr != "" {
		httpEntry.Untrusted = !ps.httpCallerTrusted(r)
	}
	ps.logger.LogFromConnection(LogEntry{Type: LogTypeHTTP, HTTP: &httpEntry}, httpEntry.Untrusted)
	if !httpEntry.SecurityProbe {
		ps.recordFlow(r, startTime, duration, httpEntry.StatusCode, reqBody, recorder)
	}

	// Track page session
	ps.pageTracker.TrackHTTPRequest(httpEntry)

	// Auto-forward HTTP errors (5xx, 4xx) to overlay for PTY injection. The
	// transaction is already in the traffic log (above), so overlay forwarding
	// is supplementary. It types the request's method and path into the
	// agent's terminal, so — like a browser error frame — only for a trusted
	// caller. The queue is non-blocking (see OverlayNotifier.EnqueueHTTPError).
	if isError && !httpEntry.Untrusted && !httpEntry.SecurityProbe && ps.overlayNotifier.IsEnabled() {
		ps.overlayNotifier.EnqueueHTTPError(ps.ID, httpEntry)
	}
}

// maxRecordedBody caps how many response bytes the recorder buffers for the
// traffic log. The full body is still streamed to the client; only this prefix
// is retained, so a large download or an unbounded SSE stream cannot grow the
// per-request buffer without bound (previously the whole body was buffered and
// truncated only afterwards — an OOM vector).
const maxRecordedBody = 10 * 1024

// requestBodyCaptureTimeout bounds the read of a small request body that
// handleProxy buffers for the traffic log (under maxRecordedBody bytes, so
// this is generous for any real client).
const requestBodyCaptureTimeout = httpcaps.DefaultReadTimeout

func captureHeaders(h http.Header) map[string]string {
	out := make(map[string]string, len(h))
	for k, values := range h {
		name := strings.ToLower(k)
		if name == "authorization" || name == "proxy-authorization" || name == "cookie" || name == "set-cookie" || strings.HasPrefix(name, "cf-access-") {
			out[k] = "[REDACTED]"
		} else {
			out[k] = strings.Join(values, ", ")
		}
	}
	return out
}

type inboundRequestKey struct{}

// responseRecorder captures response data for logging.
type responseRecorder struct {
	http.ResponseWriter
	statusCode  int
	body        *bytes.Buffer
	wroteHeader bool
	truncated   bool
	// typeChecked/binaryType: decided once, at the first body write, from the
	// response headers. skippedBytes counts what was streamed but not kept.
	typeChecked  bool
	binaryType   string
	skippedBytes int64

	// flow is the flow recording this request began in, nil when none ran.
	// flowBody, when non-nil, is that recording's larger capture
	// (FlowMaxBody); flowSize counts every body byte streamed.
	flow          *FlowRecorder
	flowBody      *bytes.Buffer
	flowTruncated bool
	flowSize      int64

	// reqID is handleProxy's id for this request; errorHandler reuses it.
	reqID string
	// proxyErr and clientCanceled are set by errorHandler when the reverse
	// proxy failed, so handleProxy's single log entry carries the outcome.
	proxyErr       string
	clientCanceled bool
}

// StatusClientClosedRequest is the status recorded for a request whose
// client went away before the response completed (tab closed, navigation,
// AbortController) — nginx's 499. It is not an upstream failure:
// incident.FromHTTPEntry and the overlay forward both drop it.
const StatusClientClosedRequest = 499

func (rr *responseRecorder) WriteHeader(statusCode int) {
	// A 1xx other than 101 is informational (103 Early Hints): the final
	// status still follows, so it is forwarded without being recorded as the
	// response's status or ending the header phase.
	if statusCode >= 100 && statusCode < 200 && statusCode != http.StatusSwitchingProtocols {
		rr.ResponseWriter.WriteHeader(statusCode)
		return
	}
	if !rr.wroteHeader {
		rr.statusCode = statusCode
		rr.wroteHeader = true
		rr.ResponseWriter.WriteHeader(statusCode)
	}
}

// uncapturableBodyType returns a label when the response body is not worth
// recording as text (binary media, fonts, wasm, or any content-encoded
// payload), or "" when it should be captured. An absent Content-Type is
// captured: the type is unknown and the body may well be text.
func uncapturableBodyType(h http.Header) string {
	if codings := contentCodings(h); len(codings) > 0 {
		return "content-encoded " + strings.Join(codings, ", ")
	}
	ct := strings.ToLower(strings.TrimSpace(h.Get("Content-Type")))
	if ct == "" {
		return ""
	}
	if i := strings.IndexByte(ct, ';'); i >= 0 {
		ct = strings.TrimSpace(ct[:i])
	}
	switch {
	case strings.HasPrefix(ct, "text/"),
		strings.HasSuffix(ct, "+json"), strings.HasSuffix(ct, "+xml"),
		strings.Contains(ct, "json"), strings.Contains(ct, "xml"),
		strings.Contains(ct, "javascript"), strings.Contains(ct, "ecmascript"),
		strings.Contains(ct, "x-www-form-urlencoded"), strings.Contains(ct, "graphql"),
		strings.Contains(ct, "yaml"), strings.Contains(ct, "event-stream"):
		return ""
	case strings.HasPrefix(ct, "image/"), strings.HasPrefix(ct, "video/"),
		strings.HasPrefix(ct, "audio/"), strings.HasPrefix(ct, "font/"),
		strings.Contains(ct, "wasm"), strings.Contains(ct, "octet-stream"),
		strings.Contains(ct, "zip"), strings.Contains(ct, "pdf"), strings.Contains(ct, "protobuf"):
		return ct
	}
	return "" // unknown application/* types stay captured
}

func (rr *responseRecorder) Write(b []byte) (int, error) {
	if !rr.wroteHeader {
		rr.WriteHeader(http.StatusOK)
	}
	if !rr.typeChecked {
		rr.typeChecked = true
		rr.binaryType = uncapturableBodyType(rr.Header())
	}
	rr.captureFlow(b)
	if rr.binaryType != "" {
		// Images, fonts, wasm and compressed payloads are not readable as the
		// string the log stores; keeping 10KB of each per request (and again in
		// the page tracker) only cost memory.
		rr.skippedBytes += int64(len(b))
		return rr.ResponseWriter.Write(b)
	}
	// Capture only the first maxRecordedBody bytes for logging; never buffer the
	// whole body. The full payload is streamed to the client unchanged below.
	if remaining := maxRecordedBody - rr.body.Len(); remaining > 0 {
		if len(b) <= remaining {
			rr.body.Write(b)
		} else {
			rr.body.Write(b[:remaining])
			rr.truncated = true
		}
	} else if len(b) > 0 {
		rr.truncated = true
	}
	return rr.ResponseWriter.Write(b)
}

// captureFlow keeps up to FlowMaxBody bytes for a running flow recording. It
// keeps content-encoded bodies too (gzip/deflate are decoded at analysis); it
// skips media, which no flow rule reads.
func (rr *responseRecorder) captureFlow(b []byte) {
	rr.flowSize += int64(len(b))
	if rr.flowBody == nil {
		return
	}
	if rr.binaryType != "" && !strings.HasPrefix(rr.binaryType, "content-encoded") {
		rr.flowBody = nil
		return
	}
	if remaining := FlowMaxBody - rr.flowBody.Len(); remaining > 0 {
		if len(b) <= remaining {
			rr.flowBody.Write(b)
		} else {
			rr.flowBody.Write(b[:remaining])
			rr.flowTruncated = true
		}
	} else if len(b) > 0 {
		rr.flowTruncated = true
	}
}

// Hijack implements http.Hijacker for WebSocket support.
func (rr *responseRecorder) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	hijacker, ok := rr.ResponseWriter.(http.Hijacker)
	if !ok {
		return nil, nil, fmt.Errorf("underlying ResponseWriter does not support hijacking")
	}
	return hijacker.Hijack()
}

// Flush implements http.Flusher so httputil.ReverseProxy's FlushInterval = -1
// ("flush after every write") actually reaches the client through the
// recorder — without it the type assertion in the copy loop fails silently
// and SSE/streaming responses are buffered whole.
func (rr *responseRecorder) Flush() {
	if flusher, ok := rr.ResponseWriter.(http.Flusher); ok {
		flusher.Flush()
	}
}

// IsAgntRoute reports whether path is one of agnt's own routes: /__agnt/...
// (dev OIDC and friends) or /__devtool... (the injected bundle, the metrics
// WebSocket, assets). A response on one is agnt's traffic, never an app
// fault, so it is never an HTTP incident or an overlay-forwarded error; it
// stays in the traffic log.
func IsAgntRoute(path string) bool {
	return path == "/__agnt" || strings.HasPrefix(path, "/__agnt/") || strings.HasPrefix(path, "/__devtool")
}
