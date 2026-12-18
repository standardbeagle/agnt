package proxy

import (
	"errors"
	"net"
	"net/http"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The port-in-use auto-assign fallback must keep the original interface scope.
// A bare ":0" binds 0.0.0.0/[::], silently promoting a loopback-only dev proxy
// to LAN-reachable — an unintended network exposure.
func TestAutoAssignAddr_PreservesHostScope(t *testing.T) {
	cases := map[string]string{
		"127.0.0.1:8080": "127.0.0.1:0",
		"[::1]:8080":     "[::1]:0",
		"0.0.0.0:8080":   "0.0.0.0:0",
		":8080":          "127.0.0.1:0", // empty host must NOT widen to all-interfaces
		"garbage":        "127.0.0.1:0", // unparseable falls back to loopback, never wider
	}
	for in, want := range cases {
		ps := &ProxyServer{ListenAddr: in}
		if got := ps.autoAssignAddr(); got != want {
			t.Errorf("autoAssignAddr(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestNewProxyServer_DefaultVerifiesTLS(t *testing.T) {
	config := ProxyConfig{
		ID:         "tls-default",
		TargetURL:  "https://localhost:9999",
		ListenPort: 0,
		MaxLogSize: 100,
	}

	ps, err := NewProxyServer(config)
	require.NoError(t, err)

	transport := extractHTTPTransport(t, ps)
	if transport.TLSClientConfig != nil {
		assert.False(t, transport.TLSClientConfig.InsecureSkipVerify,
			"default config should verify TLS certificates")
	}
	// TLSClientConfig == nil also means verification is enabled (Go default)
}

func TestNewProxyServer_SkipTLSVerifyDisablesCertCheck(t *testing.T) {
	config := ProxyConfig{
		ID:            "tls-skip",
		TargetURL:     "https://localhost:9999",
		ListenPort:    0,
		MaxLogSize:    100,
		SkipTLSVerify: true,
	}

	ps, err := NewProxyServer(config)
	require.NoError(t, err)

	transport := extractHTTPTransport(t, ps)
	require.NotNil(t, transport.TLSClientConfig,
		"SkipTLSVerify should set TLSClientConfig")
	assert.True(t, transport.TLSClientConfig.InsecureSkipVerify,
		"SkipTLSVerify: true should set InsecureSkipVerify")
}

func TestNewProxyServer_SkipTLSVerifyFalseVerifiesCerts(t *testing.T) {
	config := ProxyConfig{
		ID:            "tls-explicit-false",
		TargetURL:     "https://localhost:9999",
		ListenPort:    0,
		MaxLogSize:    100,
		SkipTLSVerify: false,
	}

	ps, err := NewProxyServer(config)
	require.NoError(t, err)

	transport := extractHTTPTransport(t, ps)
	if transport.TLSClientConfig != nil {
		assert.False(t, transport.TLSClientConfig.InsecureSkipVerify,
			"explicit SkipTLSVerify: false should verify TLS certificates")
	}
}

// extractHTTPTransport unwraps the ChaosTransport (and optional
// TLSFallbackTransport) to get the underlying *http.Transport.
func extractHTTPTransport(t *testing.T, ps *ProxyServer) *http.Transport {
	t.Helper()

	chaosTransport, ok := ps.proxy.Transport.(*ChaosTransport)
	require.True(t, ok, "expected ChaosTransport wrapper, got %T", ps.proxy.Transport)

	underlying := chaosTransport.underlying
	// Ordinary requests pass through the crawl router to the shared chain.
	if r, ok := underlying.(crawlRouter); ok {
		underlying = r.Unwrap()
	}
	// For HTTPS targets, a TLSFallbackTransport may sit between Chaos and
	// the raw *http.Transport — unwrap it too.
	if fb, ok := underlying.(*TLSFallbackTransport); ok {
		underlying = fb.secure
	}
	// The *http.Transport itself sits behind a swapTransport (what
	// FlushConnections replaces).
	if swap, ok := underlying.(*swapTransport); ok {
		underlying = swap.cur.Load()
	}
	httpTransport, ok := underlying.(*http.Transport)
	require.True(t, ok, "expected *http.Transport underneath ChaosTransport, got %T", underlying)

	return httpTransport
}

// TestNewProxyServer_TLSBypassEmitsAgentVisibleDiagnostic pins that a TLS
// certificate bypass surfaces as a warning-level diagnostic (which the
// incident pipeline forwards to the AI agent), not a level="warn" custom log
// that the agent's error/incident surfaces silently ignore. Regression guard
// for the "errors that popup in the proxy toast aren't sent to the coding
// agent" report.
func TestNewProxyServer_TLSBypassEmitsAgentVisibleDiagnostic(t *testing.T) {
	config := ProxyConfig{
		ID:         "tls-bypass-diag",
		TargetURL:  "https://localhost:9999",
		ListenPort: 0,
		MaxLogSize: 100,
		// SkipTLSVerify defaults false → TLSFallbackTransport is wired.
	}

	ps, err := NewProxyServer(config)
	require.NoError(t, err)

	fb := servingFallback(t, ps)
	require.NotNil(t, fb.onSkipped, "fallback transport must carry an onSkipped callback")

	// Simulate the cert-verification fallback firing once.
	fb.onSkipped(errors.New("x509: certificate signed by unknown authority"))

	// Must be a warning-level diagnostic — the designed agent-facing channel.
	diags := ps.logger.Query(LogFilter{Types: []LogEntryType{LogTypeDiagnostic}})
	var found *ProxyDiagnostic
	for i := range diags {
		if diags[i].Diagnostic != nil && diags[i].Diagnostic.Event == "cert_bypass" {
			found = diags[i].Diagnostic
			break
		}
	}
	require.NotNil(t, found, "TLS bypass should log a cert_bypass diagnostic")
	assert.Equal(t, DiagnosticWarning, found.Level,
		"cert bypass must be warning level so FromProxyDiagnostic forwards it")
	assert.NotEqual(t, "transport", found.Category,
		"cert_bypass must not be transport category — would falsely trip outage suppression")

	// Must NOT regress to the old invisible level=warn custom log.
	customs := ps.logger.Query(LogFilter{Types: []LogEntryType{LogTypeCustom}})
	for _, e := range customs {
		if e.Custom != nil {
			assert.NotContains(t, e.Custom.Message, "verification failed and was bypassed",
				"TLS bypass must no longer be recorded as an agent-invisible custom-warn log")
		}
	}
}

func TestNewProxyServer_DefaultBindAddressIsLocalhost(t *testing.T) {
	config := ProxyConfig{
		ID:         "bind-default",
		TargetURL:  "http://localhost:3000",
		ListenPort: 0,
		MaxLogSize: 100,
	}

	ps, err := NewProxyServer(config)
	require.NoError(t, err)
	assert.Equal(t, "127.0.0.1", ps.BindAddress)
}

func TestNewProxyServer_ExternalBindRejectsWithoutAllowExternal(t *testing.T) {
	cases := []struct {
		name string
		addr string
	}{
		{"all-interfaces-ipv4", "0.0.0.0"},
		{"all-interfaces-ipv6", "::"},
		{"specific-external-ip", "192.168.1.100"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			config := ProxyConfig{
				ID:          "bind-ext-" + tc.name,
				TargetURL:   "http://localhost:3000",
				ListenPort:  0,
				MaxLogSize:  100,
				BindAddress: tc.addr,
			}

			_, err := NewProxyServer(config)
			require.Error(t, err)
			assert.Contains(t, err.Error(), "allow_external")
			assert.Contains(t, err.Error(), tc.addr)
		})
	}
}

func TestNewProxyServer_ExternalBindAllowedWithFlag(t *testing.T) {
	cases := []struct {
		name string
		addr string
	}{
		{"all-interfaces-ipv4", "0.0.0.0"},
		{"all-interfaces-ipv6", "::"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			config := ProxyConfig{
				ID:            "bind-ok-" + tc.name,
				TargetURL:     "http://localhost:3000",
				ListenPort:    0,
				MaxLogSize:    100,
				BindAddress:   tc.addr,
				AllowExternal: true,
			}

			ps, err := NewProxyServer(config)
			require.NoError(t, err)
			assert.Equal(t, tc.addr, ps.BindAddress)
		})
	}
}

func TestNewProxyServer_LocalhostBindNeedsNoFlag(t *testing.T) {
	cases := []struct {
		name string
		addr string
		want string
	}{
		{"empty-defaults-to-localhost", "", "127.0.0.1"},
		{"explicit-localhost-ip", "127.0.0.1", "127.0.0.1"},
		{"ipv6-loopback", "::1", "::1"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			config := ProxyConfig{
				ID:          "bind-local-" + tc.name,
				TargetURL:   "http://localhost:3000",
				ListenPort:  0,
				MaxLogSize:  100,
				BindAddress: tc.addr,
			}

			ps, err := NewProxyServer(config)
			require.NoError(t, err)
			assert.Equal(t, tc.want, ps.BindAddress)
		})
	}
}

func TestClassifyBindAddress(t *testing.T) {
	cases := []struct {
		addr     string
		ip       string
		external bool
	}{
		{"", "127.0.0.1", false},
		{"127.0.0.1", "127.0.0.1", false},
		{"localhost", "127.0.0.1", false},
		{"LOCALHOST", "127.0.0.1", false},
		{"::1", "::1", false},
		{"[::1]", "::1", false},
		{"0.0.0.0", "0.0.0.0", true},
		{"::", "::", true},
		{"[::]", "::", true},
		{"192.168.1.1", "192.168.1.1", true},
		{"10.0.0.1", "10.0.0.1", true},
	}
	for _, tc := range cases {
		t.Run(tc.addr, func(t *testing.T) {
			ip, external, err := classifyBindAddress(tc.addr)
			require.NoError(t, err)
			assert.Equal(t, tc.ip, ip)
			assert.Equal(t, tc.external, external)
		})
	}

	// Default-deny: what cannot be classified is refused, and reported as
	// external so no caller can mistake the zero value for "loopback".
	for _, addr := range []string{"not-an-ip", "example.com", "my-host.local", "fe80::1%eth0", "[", "0.0.0.0:80"} {
		t.Run("refused/"+addr, func(t *testing.T) {
			_, external, err := classifyBindAddress(addr)
			require.Error(t, err)
			assert.True(t, external)
		})
	}
}

// The allow-external gate, through the constructor, for every spelling of an
// all-interfaces or unclassifiable bind. Before the gate was default-deny,
// "[::]" and any hostname were waved through as "not external" and then
// listened wherever net.Listen resolved them.
func TestNewProxyServer_BindGateIsDefaultDeny(t *testing.T) {
	newProxy := func(addr string, allow bool) (*ProxyServer, error) {
		ps, err := NewProxyServer(ProxyConfig{
			ID: "bind-gate", TargetURL: "http://localhost:3000", ListenPort: 8123,
			MaxLogSize: 100, BindAddress: addr, AllowExternal: allow,
		})
		if ps != nil {
			t.Cleanup(func() { ps.pageTracker.Stop(); ps.StopChaos() })
		}
		return ps, err
	}

	// External spellings: refused by the allow-external gate without the
	// flag, accepted with it, and given a listen address net.Listen can parse.
	external := map[string]string{
		"0.0.0.0": "0.0.0.0:8123",
		"::":      "[::]:8123",
		"[::]":    "[::]:8123",
	}
	for addr, wantListen := range external {
		_, err := newProxy(addr, false)
		require.Errorf(t, err, "bind %q must need allow-external", addr)
		assert.Containsf(t, err.Error(), "allow_external", "bind %q was refused for the wrong reason: %v", addr, err)

		ps, err := newProxy(addr, true)
		require.NoErrorf(t, err, "bind %q with allow-external", addr)
		assert.Equal(t, wantListen, ps.ListenAddr)
		_, _, splitErr := net.SplitHostPort(ps.ListenAddr)
		assert.NoErrorf(t, splitErr, "listen address %q must be parseable", ps.ListenAddr)
	}

	// Loopback spellings need no flag and stay on loopback.
	loopback := map[string]string{
		"":          "127.0.0.1:8123",
		"127.0.0.1": "127.0.0.1:8123",
		"localhost": "127.0.0.1:8123",
		"::1":       "[::1]:8123",
		"[::1]":     "[::1]:8123",
	}
	for addr, wantListen := range loopback {
		ps, err := newProxy(addr, false)
		require.NoErrorf(t, err, "bind %q", addr)
		assert.Equal(t, wantListen, ps.ListenAddr)
	}

	// A hostname is refused outright — allow-external does not rescue it,
	// because nothing here can say what it would resolve to.
	for _, allow := range []bool{false, true} {
		_, err := newProxy("dev.example.com", allow)
		require.Errorf(t, err, "a hostname bind must be refused (allow-external=%v)", allow)
		assert.Contains(t, err.Error(), "not a usable bind address")
	}
}

func TestNewProxyServer_HTTPTargetNoTLSConfig(t *testing.T) {
	// For plain HTTP targets, SkipTLSVerify should still be respected
	// but TLSClientConfig may or may not be set depending on the base transport
	config := ProxyConfig{
		ID:         "http-target",
		TargetURL:  "http://localhost:3000",
		ListenPort: 0,
		MaxLogSize: 100,
	}

	ps, err := NewProxyServer(config)
	require.NoError(t, err)

	transport := extractHTTPTransport(t, ps)
	// For HTTP targets with default config, InsecureSkipVerify should NOT be set
	if transport.TLSClientConfig != nil {
		assert.False(t, transport.TLSClientConfig.InsecureSkipVerify,
			"HTTP target should not have InsecureSkipVerify set")
	}
}

// --- Health check probe tests ---

func TestProbeTCP_Success(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	defer listener.Close()

	err = probeTCP(listener.Addr().String(), time.Second)
	assert.NoError(t, err, "probeTCP should succeed when backend is listening")
}

func TestProbeTCP_Failure(t *testing.T) {
	err := probeTCP("127.0.0.1:1", 100*time.Millisecond)
	assert.Error(t, err, "probeTCP should fail when nothing is listening")
}

func TestProbeBackend_HealthyToUnhealthy(t *testing.T) {
	config := ProxyConfig{
		ID:                  "health-dead",
		TargetURL:           "http://127.0.0.1:1",
		ListenPort:          0,
		MaxLogSize:          100,
		HealthCheckInterval: 30 * time.Second,
		HealthFailThreshold: 3,
	}

	ps, err := NewProxyServer(config)
	require.NoError(t, err)
	ps.healthProbeTimeout = 100 * time.Millisecond // fast timeout for test
	ps.backendHealthy.Store(true)

	// First two failures: should not trigger unhealthy
	ps.probeBackend()
	assert.True(t, ps.backendHealthy.Load(), "should still be healthy after 1 failure")
	assert.Equal(t, int32(1), ps.healthFailCount.Load())

	ps.probeBackend()
	assert.True(t, ps.backendHealthy.Load(), "should still be healthy after 2 failures")
	assert.Equal(t, int32(2), ps.healthFailCount.Load())

	// Third failure: should trigger unhealthy
	ps.probeBackend()
	assert.False(t, ps.backendHealthy.Load(), "should be unhealthy after 3 failures")
	assert.Equal(t, int32(3), ps.healthFailCount.Load())

	// Verify diagnostic was logged
	diags := ps.logger.Query(LogFilter{Types: []LogEntryType{LogTypeDiagnostic}})
	require.Len(t, diags, 1, "should have logged one unhealthy diagnostic")
	assert.Equal(t, "backend_unhealthy", diags[0].Diagnostic.Event)
}

func TestProbeBackend_UnhealthyRecovery(t *testing.T) {
	backend, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	defer backend.Close()

	_, port, _ := net.SplitHostPort(backend.Addr().String())
	config := ProxyConfig{
		ID:                  "health-recover",
		TargetURL:           "http://127.0.0.1:" + port,
		ListenPort:          0,
		MaxLogSize:          100,
		HealthCheckInterval: 30 * time.Second,
		HealthFailThreshold: 2,
	}

	ps, err := NewProxyServer(config)
	require.NoError(t, err)

	// Simulate prior unhealthy state
	ps.healthFailCount.Store(2)
	ps.backendHealthy.Store(false)

	// Backend is listening, so probe should succeed and trigger recovery
	ps.probeBackend()

	assert.True(t, ps.backendHealthy.Load(), "should recover when backend responds")
	assert.Equal(t, int32(0), ps.healthFailCount.Load(), "failure count should reset on recovery")
}

func TestProbeBackend_HealthyBackendStaysHealthy(t *testing.T) {
	backend, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	defer backend.Close()

	_, port, _ := net.SplitHostPort(backend.Addr().String())
	config := ProxyConfig{
		ID:                  "health-ok",
		TargetURL:           "http://127.0.0.1:" + port,
		ListenPort:          0,
		MaxLogSize:          100,
		HealthCheckInterval: 30 * time.Second,
		HealthFailThreshold: 3,
	}

	ps, err := NewProxyServer(config)
	require.NoError(t, err)
	ps.backendHealthy.Store(true)

	for i := 0; i < 5; i++ {
		ps.probeBackend()
	}

	assert.True(t, ps.backendHealthy.Load(), "should stay healthy")
	assert.Equal(t, int32(0), ps.healthFailCount.Load(), "failure count should stay at 0")
}

func TestStats_IncludesBackendHealth(t *testing.T) {
	backend, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	defer backend.Close()

	_, port, _ := net.SplitHostPort(backend.Addr().String())
	config := ProxyConfig{
		ID:                  "health-stats",
		TargetURL:           "http://127.0.0.1:" + port,
		ListenPort:          0,
		MaxLogSize:          100,
		HealthCheckInterval: 30 * time.Second,
		HealthFailThreshold: 3,
	}

	ps, err := NewProxyServer(config)
	require.NoError(t, err)
	ps.backendHealthy.Store(true)

	stats := ps.Stats()
	assert.True(t, stats.BackendHealthy, "BackendHealthy should be true")
	assert.Equal(t, int32(0), stats.ConsecutiveFailures, "no failures expected")

	// Simulate some failures
	ps.healthFailCount.Store(2)
	stats = ps.Stats()
	assert.Equal(t, int32(2), stats.ConsecutiveFailures)
}

func TestHealthCheckInterval_Default(t *testing.T) {
	config := ProxyConfig{
		ID:         "health-defaults",
		TargetURL:  "http://localhost:3000",
		ListenPort: 0,
		MaxLogSize: 100,
	}

	ps, err := NewProxyServer(config)
	require.NoError(t, err)

	assert.Equal(t, 30*time.Second, ps.healthCheckInterval, "default interval should be 30s")
	assert.Equal(t, int32(3), ps.healthFailThreshold, "default threshold should be 3")
}

func TestHealthCheckThreshold_Custom(t *testing.T) {
	config := ProxyConfig{
		ID:                  "health-custom-threshold",
		TargetURL:           "http://localhost:3000",
		ListenPort:          0,
		MaxLogSize:          100,
		HealthFailThreshold: 5,
	}

	ps, err := NewProxyServer(config)
	require.NoError(t, err)

	assert.Equal(t, int32(5), ps.healthFailThreshold, "custom threshold should be set")
}

// --- Restart backoff tests ---

func TestRestartBackoff_InitialDelayIsOneSecond(t *testing.T) {
	config := ProxyConfig{
		ID:         "backoff-init",
		TargetURL:  "http://localhost:3000",
		ListenPort: 0,
		MaxLogSize: 100,
	}

	ps, err := NewProxyServer(config)
	require.NoError(t, err)

	// Initial backoff should be 0 (no restarts yet)
	assert.Equal(t, time.Duration(0), ps.restartDelay(), "initial delay should be zero")

	// After first restart, backoff should start at 1s
	ps.advanceBackoff()
	delay := ps.restartDelay()
	assert.GreaterOrEqual(t, delay, 750*time.Millisecond, "jitter should not go below 75%% of base")
	assert.LessOrEqual(t, delay, 1250*time.Millisecond, "jitter should not exceed 125%% of base")
}

func TestRestartBackoff_DoublesEachRestart(t *testing.T) {
	config := ProxyConfig{
		ID:         "backoff-double",
		TargetURL:  "http://localhost:3000",
		ListenPort: 0,
		MaxLogSize: 100,
	}

	ps, err := NewProxyServer(config)
	require.NoError(t, err)

	expectedBases := []time.Duration{1 * time.Second, 2 * time.Second, 4 * time.Second, 8 * time.Second, 16 * time.Second}
	for i, expectedBase := range expectedBases {
		ps.advanceBackoff()
		delay := ps.restartDelay()
		minDelay := time.Duration(float64(expectedBase) * 0.75)
		maxDelay := time.Duration(float64(expectedBase) * 1.25)
		assert.GreaterOrEqual(t, delay, minDelay, "restart %d: delay should be >= 75%% of %v", i+1, expectedBase)
		assert.LessOrEqual(t, delay, maxDelay, "restart %d: delay should be <= 125%% of %v", i+1, expectedBase)
	}
}

func TestRestartBackoff_CapsAtMax(t *testing.T) {
	config := ProxyConfig{
		ID:         "backoff-cap",
		TargetURL:  "http://localhost:3000",
		ListenPort: 0,
		MaxLogSize: 100,
	}

	ps, err := NewProxyServer(config)
	require.NoError(t, err)

	// Advance beyond the sequence to verify it caps
	for i := 0; i < 10; i++ {
		ps.advanceBackoff()
	}
	delay := ps.restartDelay()
	maxAllowed := time.Duration(float64(16*time.Second) * 1.25)
	assert.LessOrEqual(t, delay, maxAllowed, "backoff should cap at 16s (plus jitter)")
}

func TestRestartBackoff_ResetsAfterStablePeriod(t *testing.T) {
	config := ProxyConfig{
		ID:         "backoff-reset",
		TargetURL:  "http://localhost:3000",
		ListenPort: 0,
		MaxLogSize: 100,
	}

	ps, err := NewProxyServer(config)
	require.NoError(t, err)

	// Advance backoff to 8s
	for i := 0; i < 4; i++ {
		ps.advanceBackoff()
	}
	delay := ps.restartDelay()
	assert.GreaterOrEqual(t, delay, 6*time.Second, "should be at 8s base before reset")

	// Simulate 30s of stable operation
	ps.resetBackoff()

	// Backoff should be back to zero
	assert.Equal(t, time.Duration(0), ps.restartDelay(), "should reset after stable period")

	// Next advance should start at 1s again
	ps.advanceBackoff()
	delay = ps.restartDelay()
	assert.GreaterOrEqual(t, delay, 750*time.Millisecond, "should restart at 1s base after reset")
	assert.LessOrEqual(t, delay, 1250*time.Millisecond, "should restart at 1s base after reset")
}

func TestRestartBackoff_JitterRange(t *testing.T) {
	config := ProxyConfig{
		ID:         "backoff-jitter",
		TargetURL:  "http://localhost:3000",
		ListenPort: 0,
		MaxLogSize: 100,
	}

	ps, err := NewProxyServer(config)
	require.NoError(t, err)

	// Set a known backoff for deterministic jitter testing
	ps.advanceBackoff() // 1s base

	// Collect many samples to verify jitter distribution
	var minSeen, maxSeen time.Duration
	for i := 0; i < 100; i++ {
		d := ps.restartDelay()
		if i == 0 || d < minSeen {
			minSeen = d
		}
		if i == 0 || d > maxSeen {
			maxSeen = d
		}
	}

	// With 100 samples of +-25% jitter on 1s, we should see spread
	assert.GreaterOrEqual(t, minSeen, 750*time.Millisecond, "min jitter should be >= 75%% of base")
	assert.LessOrEqual(t, maxSeen, 1250*time.Millisecond, "max jitter should be <= 125%% of base")
	// Verify actual variation (extremely unlikely all 100 are identical with rand)
	assert.NotEqual(t, minSeen, maxSeen, "jitter should produce different values")
}

func TestRestartBackoff_IntegrationWithShouldRestart(t *testing.T) {
	config := ProxyConfig{
		ID:         "backoff-integration",
		TargetURL:  "http://localhost:3000",
		ListenPort: 0,
		MaxLogSize: 100,
	}

	ps, err := NewProxyServer(config)
	require.NoError(t, err)

	// shouldRestart should still work independently of backoff
	assert.True(t, ps.shouldRestart(), "should allow first restart")

	// Record restarts up to the limit
	for i := 0; i < 5; i++ {
		ps.recordRestart()
	}
	assert.False(t, ps.shouldRestart(), "should block after 5 restarts")
}

func TestRestartBackoff_StatsIncludesBackoffInfo(t *testing.T) {
	config := ProxyConfig{
		ID:         "backoff-stats",
		TargetURL:  "http://localhost:3000",
		ListenPort: 0,
		MaxLogSize: 100,
	}

	ps, err := NewProxyServer(config)
	require.NoError(t, err)

	// Before any restarts
	stats := ps.Stats()
	assert.Equal(t, time.Duration(0), stats.BackoffDelay, "initial backoff should be zero")

	// After 3 restarts: 0->1s->2s->4s
	ps.advanceBackoff()
	ps.advanceBackoff()
	ps.advanceBackoff()
	stats = ps.Stats()
	assert.Equal(t, 4*time.Second, stats.BackoffDelay, "should show 4s base backoff (3 advances)")
}

// servingFallback is the TLS fallback the proxy's serving chain (chaos, then
// the crawl router) actually sends ordinary requests through.
func servingFallback(t *testing.T, ps *ProxyServer) *TLSFallbackTransport {
	t.Helper()
	chaos, ok := ps.proxy.Transport.(*ChaosTransport)
	require.True(t, ok, "expected ChaosTransport wrapper, got %T", ps.proxy.Transport)
	router, ok := chaos.underlying.(crawlRouter)
	require.True(t, ok, "expected the crawl router under chaos, got %T", chaos.underlying)
	fb, ok := router.Unwrap().(*TLSFallbackTransport)
	require.True(t, ok, "HTTPS target should route ordinary requests through a TLSFallbackTransport, got %T", router.Unwrap())
	require.Same(t, ps.tlsFallback, fb, "FlushConnections flushes ps.tlsFallback; it must be the one requests use")
	return fb
}
