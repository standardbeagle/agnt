package proxy

import (
	"context"
	"crypto/tls"
	"fmt"
	"hash/fnv"
	"math/rand"
	"net"
	"net/http"
	"net/http/httputil"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/standardbeagle/agnt/internal/debug"
	"github.com/standardbeagle/agnt/internal/devoidc"
	"github.com/standardbeagle/agnt/internal/httpcaps"
	"github.com/standardbeagle/agnt/internal/platform"
	"github.com/standardbeagle/agnt/internal/publish"
	"github.com/standardbeagle/agnt/internal/store"
)

// ProxyServer is a reverse proxy that logs traffic and injects instrumentation.
type ProxyServer struct {
	ID            string
	TargetURL     *url.URL
	ListenAddr    string
	Path          string
	BindAddress   string // Bind address used (127.0.0.1 or 0.0.0.0)
	AllowExternal bool   // Whether external binding was explicitly allowed
	// StrictListenPort, when true, disables the silent :0 auto-assign
	// fallback in Start(). A bind failure on the requested listen port
	// becomes a hard error instead of being papered over with a random
	// port. Set by callers that hand us an explicit listen port (e.g.
	// autostart with .agnt.kdl `listen-port`).
	StrictListenPort bool
	SkipTLSVerify    bool // Whether TLS cert verification was disabled for the backend transport
	logger           *TrafficLogger
	// requestLimiter is the per-client request-rate cap (see rateLimited). Nil
	// until Start installs the default; tests set it first to inject a clock.
	requestLimiter *publish.RateLimiter
	// listen opens the proxy's TCP listener. Nil is net.Listen; tests set it to
	// exercise an all-interfaces bind without opening one.
	listen func(network, addr string) (net.Listener, error)
	// rateDiagnosticAt is the UnixNano of the last "request rate capped"
	// diagnostic, so a flood reports itself at a bounded rate.
	rateDiagnosticAt atomic.Int64
	refusedHostsMu   sync.Mutex
	refusedHosts     map[string]bool
	pageTracker      *PageTracker
	// httpServer is replaced by the runServer auto-restart loop, so it is
	// published atomically; readers (Stop, Serve) must Load() it.
	httpServer atomic.Pointer[http.Server]
	// bindConfig is the bind as configured, before NewProxyServer resolved it
	// (see CopyBindConfigTo). Immutable after construction.
	bindConfig bindConfig
	// listener is the socket the current httpServer serves, guarded by mu.
	// teardownLocked closes it itself: Shutdown only closes listeners Serve has
	// already tracked, so a Stop that lands before the runServer goroutine
	// reaches Serve would otherwise leave the port bound after Stop returned.
	listener net.Listener
	// publicURL holds the optional public URL for tunnel services. Tunnels
	// resolve their URL after the proxy is already serving, so SetPublicURL
	// races request-path readers (checkWSOrigin, URL rewriting, Stats) —
	// hence atomic. Access via GetPublicURL/SetPublicURL only.
	publicURL atomic.Pointer[publicURLBinding]
	// statusURL is the display-only address (see ProxyConfig.StatusURL).
	// Atomic for the same reason as publicURL: the overlay reads it from
	// the Stats path while a palette command may be setting it.
	statusURL atomic.Pointer[string]
	// tailnetIdentities resolves the authorities (MagicDNS name, tailscale
	// IPs) this node answers under on its tailnet, for checkWSOrigin. The
	// zero value is the production path (platform.TailscaleSelfIdentities);
	// tests inject a stub. Results are cached in tailnetCache.
	tailnetIdentities func(context.Context) []string
	tailnetCache      atomic.Pointer[tailnetIdentitySet]
	wsUpgrader        websocket.Upgrader
	proxy             *httputil.ReverseProxy
	running           atomic.Bool
	startTime         time.Time
	requestSeq        atomic.Int64
	lastAppRequest    atomic.Int64 // unix nanos; see LastAppRequestAt
	// secPage is the security run's open in-page phase, nil outside it
	// (secaudit_window.go). Read by the error/custom_log frame handlers and
	// the run-owned chaos rule's gate.
	secPage    atomic.Pointer[secPageWindow]
	initiators initiatorStore // who sent each observed call (secaudit_initiators.go)
	mu         sync.Mutex
	cancelFunc context.CancelFunc
	// started and stopAnnounced are guarded by mu: Start succeeded, and the
	// matching proxy_stopped diagnostic has been emitted.
	started       bool
	stopAnnounced bool
	// largeResults are the exec-result files this proxy wrote to the temp
	// dir (saveLargeResult); capped there, removed at teardown.
	largeResults writtenFiles
	// captureFiles are the capture files this proxy wrote under the project's
	// audit dir; capped by maxCaptureFiles/maxCaptureBytes, kept at teardown.
	captureFiles writtenFiles
	// wsConns is the registry of live control WebSocket connections
	// (connID → *asyncWSWriter). Readers: broadcastTrusted (toasts, chaos
	// state, activity state, agent output — trusted connections only), exec
	// targeting, and Stop. Entries are retired by identity
	// (CompareAndDelete), never by id alone.
	wsConns sync.Map
	// wsConnSeq and execSeq mint connection and exec ids. A counter, not the
	// clock: time.Now() advances in timer ticks on Windows, so two upgrades in
	// one tick shared an id and overwrote each other's registry entry.
	wsConnSeq atomic.Int64
	execSeq   atomic.Int64
	// outageStart is the UnixNano of the first upstream failure since the last
	// successful response (0 = no outage). The loading page's give-up budget is
	// measured from it. Access via noteUpstreamFailure/noteUpstreamSuccess.
	// lastUpstreamFailure is the UnixNano of the most recent failure.
	outageStart         atomic.Int64
	lastUpstreamFailure atomic.Int64
	lastError           atomic.Value // stores last error (string) if server crashed

	// Ready signal - closed when server is ready to accept connections
	ready     chan struct{}
	readyOnce sync.Once

	// Connection attempt log for the loading page
	connAttempts   []ConnAttempt
	connAttemptsMu sync.Mutex

	// Auto-restart configuration
	autoRestart   bool
	maxRestarts   int
	restartWindow time.Duration
	restarts      []time.Time // timestamps of recent restarts
	restartsMu    sync.Mutex

	// Pending executions for async results
	pendingExecs sync.Map // map[string]chan *ExecutionResult

	// activeFrameID is the content frame the page last reported as active (the
	// always-wrap model — docs/responsive-canonical-target.md §5.3). MCP exec /
	// audits default to it. Empty until a content frame reports in; a single
	// content frame reports on load so this is set in the common case.
	activeFrameID atomic.Pointer[string]

	// boundAddr holds the *live* listen address, updated atomically by the
	// runServer goroutine when an auto-restart rebinds to a different port
	// (the rare stolen-port fallback). The exported ListenAddr field is
	// written once before serving begins and never mutated afterward, so it
	// is race-free for the many cross-package readers; request-path code that
	// needs the current address after a restart calls liveAddr() instead.
	boundAddr atomic.Pointer[string]

	crawlPins    sync.Map         // nonce -> *crawlPool
	upstreamDial upstreamDialFunc // before the localhost preference

	// Backend connection pools, for FlushConnections and Stop. Exactly one is
	// set: tlsFallback for an HTTPS target without skip-tls-verify (it owns a
	// verifying and a non-verifying pool), baseTransport otherwise. Both are
	// swapped in place, so the transport chain itself is immutable after
	// construction.
	baseTransport *swapTransport
	tlsFallback   *TLSFallbackTransport

	// Overlay notifier for sending events to agent overlay
	overlayNotifier *OverlayNotifier

	// Voice sessions for speech-to-text (map[connID]*VoiceSession)
	voiceSessions sync.Map

	// namedTunnelSetup is the validated named-tunnel declaration (nil when
	// the proxy declares none); tunnel is the running instance, published by
	// Start and cleared by Stop. Tunnels started through the TUNNEL verb are
	// owned by the daemon's tunnel manager instead and bind via SetTunnelURL.
	namedTunnelSetup *namedTunnelSetup

	// tailnetTLS serves HTTPS with the tailnet certificate on a tailnet bind
	// (nil = plain HTTP). tailnetHTTPSReason says why a tailnet bind is on
	// plain HTTP; it is reported on start. Both are set at construction.
	tailnetTLS         *tailnetTLS
	tailnetHTTPSReason string
	tunnel             atomic.Pointer[namedTunnel]

	// devOIDC is the project's dev OIDC issuer mounted at /__agnt/oidc/.
	devOIDC devOIDCState

	// Chaos engine for failure injection
	chaosEngine *ChaosEngine

	// flow is the running flow recording (flow_recorder.go), nil when off.
	flow atomic.Pointer[FlowRecorder]

	// inventory is the running UI inventory (Pro), nil when none; its store and
	// licence gate are the daemon's (inventory_recorder.go). inventoryReveal is
	// the last unserved "show on the page" from a catalogue.
	inventory        atomic.Pointer[InventoryRecorder]
	inventoryBackend atomic.Pointer[InventoryBackend]
	inventoryReveal  atomic.Pointer[inventoryReveal]

	// designWalk is the running recording of a design library (design_walk.go),
	// nil when none.
	designWalk atomic.Pointer[designWalk]
	// designWalkSend orders the states sent to pages: each is read and queued
	// under it, so a page never ends on an older one.
	designWalkSend sync.Mutex

	// replay is the running replaytest recording (replay_recorder.go), nil
	// when off.
	replay atomic.Pointer[ReplayRecorder]

	// Backend health probe
	healthCheckInterval time.Duration
	healthFailThreshold int32
	healthFailCount     atomic.Int32
	backendHealthy      atomic.Bool
	lastHealthCheck     atomic.Value // stores time.Time
	healthProbeTimeout  time.Duration

	// Restart backoff (nanoseconds stored as int64 for lock-free access)
	backoffDuration atomic.Int64

	// Session client factory for handling session API requests from browser
	// Atomic: the daemon installs it after the proxy is constructed (the
	// wireProxyLogger chokepoint), by which time a restored proxy may already
	// be serving. Access via SetSessionClientFactory / sessionClient.
	sessionClientFactory atomic.Pointer[SessionClientFactory]

	// readiness gates the forwarding path while the proxy is waiting for
	// declared script dependencies to reach Running Healthy (or Running
	// With Errors). When the gate is closed, handleProxy returns a 503
	// with the ReadinessSentinel body instead of forwarding. See
	// readiness.go for the full contract.
	readiness *readinessGate

	// tlsCertSkipped is set when the TLS fallback transport detects a
	// self-signed or otherwise invalid cert and retries without verification.
	// New WebSocket clients receive a warning toast when this flag is set.
	tlsCertSkipped atomic.Bool

	// inlineCSPNoted keeps the inline_script_urls_not_rewritten diagnostic
	// to one per proxy (rewrite_scripts.go).
	inlineCSPNoted atomic.Bool

	// authBreakout holds the OAuth-breakout rules for this proxy (nil = off).
	// Atomic pointer: the daemon sets it post-create from the project's
	// .agnt.kdl (wireProxyLogger path) while requests are already flowing.
	authBreakout atomic.Pointer[AuthBreakout]

	// outbox is the project's caught mail and notifications (nil = off).
	outbox atomic.Pointer[proxyOutbox]

	// mocks are the project's stand-ins for external services (nil = off).
	mocks atomic.Pointer[proxyMocks]

	// designLib is the project's design library page (design_library.go),
	// mounted by the daemon. nil: not mounted.
	designLib atomic.Pointer[DesignLibraryHooks]

	// recordPasswords is ProxyConfig.RecordPasswords, fixed at construction.
	recordPasswords bool

	// secretSink receives secret values submitted from the browser's
	// secret-entry field (ws_handler "secret_submit"). The daemon wires it to
	// the project store at proxy creation. The sink is the ONLY place a
	// submitted secret value flows — it is branched off before any event
	// struct, log entry, or overlay notification is built, and none of those
	// ever carry the value.
	secretSink atomic.Pointer[func(name, value string) error]
}

// SetSecretSink installs the callback that receives browser-submitted
// secret values. See the secretSink field doc for the zero-leak contract.
func (ps *ProxyServer) SetSecretSink(fn func(name, value string) error) {
	ps.secretSink.Store(&fn)
}

// DeliverSecret validates a submitted secret and routes it to the wired
// sink. It never logs, stores, or echoes the value itself; the returned
// error message never contains the value either.
func (ps *ProxyServer) DeliverSecret(name, value string) error {
	if !store.ValidSecretName(name) {
		return fmt.Errorf("invalid secret name %q: must be env-var style ([A-Za-z_][A-Za-z0-9_]*)", name)
	}
	if value == "" {
		return fmt.Errorf("empty secret value")
	}
	sink := ps.secretSink.Load()
	if sink == nil {
		return fmt.Errorf("no secret sink configured for proxy %s", ps.ID)
	}
	return (*sink)(name, value)
}

// ProxyConfig holds configuration for creating a proxy server.
type ProxyConfig struct {
	ID          string
	TargetURL   string
	ListenPort  int
	MaxLogSize  int
	AutoRestart bool   // Enable automatic restart on crash (default: true)
	Path        string // Working directory where proxy was created
	BindAddress string // Bind address: "127.0.0.1" (default, localhost only), "0.0.0.0" (all interfaces), or BindTailscale
	// TailnetIP resolves this node's tailnet address when BindAddress is
	// BindTailscale. The zero value is the production path
	// (platform.TailscaleIP); tests inject a stub. The resolved address is
	// re-checked against the tailnet range either way, so a stub cannot hand
	// the proxy a posture the real lookup would refuse.
	TailnetIP func(context.Context) string
	// TailnetCertDomain and TailnetCert decide whether a tailnet bind serves
	// HTTPS: the first says whether the tailnet issues a certificate for this
	// node (platform.TailscaleCertDomain), the second fetches it
	// (platform.TailscaleCert). Zero values are the production path; tests
	// inject stubs. Consulted only for BindTailscale.
	TailnetCertDomain func(context.Context) string
	TailnetCert       func(context.Context, string) (*tls.Certificate, error)
	PublicURL         string // Optional public URL for tunnel services (e.g., "https://abc123.trycloudflare.com")
	// StatusURL is a display-only address surfaced to the overlay. Unlike
	// PublicURL it is never consulted by the URL rewriter or the origin
	// check — it changes what the developer is shown, not what is served.
	StatusURL     string
	AllowExternal bool // Allow binding to non-localhost addresses (0.0.0.0, ::). Requires explicit opt-in for security.
	SkipTLSVerify bool // Skip TLS certificate verification (default: false, verifies certs). Set true for self-signed/expired certs in dev.
	// RecordPasswords is the operator's .agnt.kdl opt-in to record what is
	// typed into password fields of this proxy's pages (record_passwords.go).
	// Never set from an MCP tool call.
	RecordPasswords bool
	// StrictListenPort disables the silent :0 auto-assign fallback when
	// ListenPort is already in use. When true, a bind conflict surfaces
	// as a hard error from Start(). Used by autostart when a user
	// explicitly declares `listen-port` in .agnt.kdl — an explicit port
	// means "this port or nothing", not "this port or a random one".
	StrictListenPort bool

	// HealthCheckInterval controls how often the backend is probed.
	// Zero disables health checks. Default: 30s.
	HealthCheckInterval time.Duration
	// HealthFailThreshold is the number of consecutive failures before
	// marking the backend unhealthy and emitting a diagnostic event.
	// Default: 3.
	HealthFailThreshold int

	// AuthBreakout enables OAuth-flow breakout from the content iframe
	// (nil = off). Populated from the project's .agnt.kdl auth-breakout
	// block; may also be set post-create via SetAuthBreakout.
	AuthBreakout *AuthBreakout

	// NamedTunnel runs a named Cloudflare tunnel in front of the proxy
	// (nil = none). NewProxyServer refuses one with neither a valid Access
	// application nor an explicit AllowUnauthenticated.
	NamedTunnel *NamedTunnelConfig
}

// SetAuthBreakout installs (or clears, with nil) the OAuth-breakout rules.
// Safe to call while the proxy is serving.
func (ps *ProxyServer) SetAuthBreakout(ab *AuthBreakout) {
	ps.authBreakout.Store(ab)
}

// AuthBreakoutRules returns the active OAuth-breakout rules, or nil.
func (ps *ProxyServer) AuthBreakoutRules() *AuthBreakout {
	return ps.authBreakout.Load()
}

// bindConfig is the bind a proxy was configured with: the address as written
// (BindTailscale, not the 100.x address it resolved to) and the tailnet
// lookups that resolved it.
type bindConfig struct {
	address    string
	tailnetIP  func(context.Context) string
	certDomain func(context.Context) string
	cert       func(context.Context, string) (*tls.Certificate, error)
}

// CopyBindConfigTo sets cfg's bind fields to the ones this proxy was built
// from, for a caller rebuilding it (PROXY RESTART). The exported BindAddress
// field is the resolved IP; copying that instead turns a tailnet bind into a
// plain external one, which needs allow_external and loses tailnet HTTPS.
func (ps *ProxyServer) CopyBindConfigTo(cfg *ProxyConfig) {
	cfg.BindAddress = ps.bindConfig.address
	cfg.AllowExternal = ps.AllowExternal
	cfg.TailnetIP = ps.bindConfig.tailnetIP
	cfg.TailnetCertDomain = ps.bindConfig.certDomain
	cfg.TailnetCert = ps.bindConfig.cert
}

// BindTailscale is the symbolic bind address that resolves to this node's
// tailnet IPv4 at proxy construction. It is written into .agnt.kdl instead of
// a literal address because that file is shared across machines and every
// machine's tailnet address is its own.
const BindTailscale = "tailscale"

// resolveTailnetBind turns BindTailscale into this node's tailnet address.
//
// The result is re-checked against the tailnet range rather than trusted from
// the resolver, because this address is exempt from the allow-external gate:
// the exemption belongs to tailnet addresses, not to the token that asked for
// one. A resolver returning a LAN or public address is refused here.
func resolveTailnetBind(resolve func(context.Context) string) (string, error) {
	if resolve == nil {
		resolve = platform.TailscaleIP
	}
	addr := resolve(context.Background())
	if addr == "" {
		return "", fmt.Errorf(`bind %q: this node has no tailnet address — is tailscale running and logged in?`, BindTailscale)
	}
	if !platform.IsTailnetAddress(addr) {
		return "", fmt.Errorf("bind %q: resolved %q, which is not a tailnet address", BindTailscale, addr)
	}
	return addr, nil
}

// classifyBindAddress turns a configured bind address into the literal IP the
// proxy listens on and says whether that IP is reachable beyond this machine.
//
// It is default-deny. Only three spellings are accepted: empty or "localhost"
// (both 127.0.0.1), and a literal IP address, with or without the brackets
// IPv6 is usually written in. Anything else — a hostname above all — is an
// error, never "let net.Listen sort it out": the classification below is the
// allow-external gate, and a value it cannot classify is one it cannot gate.
// (The previous version reported every unparseable value as not external, so
// bind "[::]" listened on all interfaces without allow-external, and a
// hostname bound wherever the resolver said.)
//
// The BindTailscale token is not handled here; NewProxyServer resolves it to
// an address first and that address is what gets classified.
func classifyBindAddress(addr string) (ip string, external bool, err error) {
	addr = strings.TrimSpace(addr)
	if len(addr) >= 2 && addr[0] == '[' && addr[len(addr)-1] == ']' {
		addr = addr[1 : len(addr)-1]
	}
	if addr == "" || strings.EqualFold(addr, "localhost") {
		return "127.0.0.1", false, nil
	}
	parsed, perr := netip.ParseAddr(addr)
	if perr != nil || parsed.Zone() != "" {
		return "", true, fmt.Errorf("bind %q is not a usable bind address: use an IP address, %q or %q", addr, "localhost", BindTailscale)
	}
	return parsed.String(), !parsed.Unmap().IsLoopback(), nil
}

// DefaultPortForURL computes a stable default port based on the target URL.
// The port is derived from a hash of the URL, mapped to the range 10000-60000.
// This ensures the same URL always gets the same default port while avoiding
// conflicts with common ports and ephemeral port ranges.
func DefaultPortForURL(targetURL string) int {
	h := fnv.New32a()
	h.Write([]byte(targetURL))
	hash := h.Sum32()

	// Map to range 10000-60000 (50000 ports)
	// This avoids: well-known ports (0-1023), registered ports (1024-9999),
	// and ephemeral port range (typically 32768-60999 on Linux, 49152-65535 on Windows)
	return 10000 + int(hash%50000)
}

// NewProxyServer creates a new reverse proxy server.
func NewProxyServer(config ProxyConfig) (*ProxyServer, error) {
	debug.Log("proxy", "NewProxyServer: id=%s target=%s port=%d", config.ID, config.TargetURL, config.ListenPort)
	targetURL, err := url.Parse(config.TargetURL)
	if err != nil {
		debug.Error("proxy", "invalid target URL %q: %v", config.TargetURL, err)
		return nil, fmt.Errorf("invalid target URL: %w", err)
	}

	// Validated before anything that starts goroutines, so a refused named
	// tunnel returns without leaking them.
	namedSetup, err := newNamedTunnelSetup(config.NamedTunnel)
	if err != nil {
		return nil, err
	}

	// Only set default port if not specified (negative values use default, 0 means auto-assign)
	if config.ListenPort < 0 {
		config.ListenPort = DefaultPortForURL(config.TargetURL)
	}

	if config.MaxLogSize <= 0 {
		config.MaxLogSize = 1000
	}

	// Default bind address to localhost for security
	bindAddress := strings.TrimSpace(config.BindAddress)

	// A tailnet bind is its own posture: reachable only from this tailnet,
	// authenticated and device-scoped, and never from the LAN. It is granted
	// by writing bind "tailscale", so it does not also need allow-external,
	// which exists to gate the far broader 0.0.0.0.
	tailnetBind := false
	if bindAddress == BindTailscale {
		resolved, err := resolveTailnetBind(config.TailnetIP)
		if err != nil {
			return nil, err
		}
		bindAddress, tailnetBind = resolved, true
	}

	// From here bindAddress is a literal IP: every other spelling is refused.
	bindAddress, externalBind, err := classifyBindAddress(bindAddress)
	if err != nil {
		return nil, err
	}
	var tailnetTLSState *tailnetTLS
	var tailnetHTTPSReason string
	if tailnetBind {
		tailnetTLSState, tailnetHTTPSReason = detectTailnetTLS(config.TailnetCertDomain, config.TailnetCert)
	}

	// Reject non-localhost bind addresses unless explicitly allowed
	if externalBind && !tailnetBind {
		if !config.AllowExternal {
			return nil, fmt.Errorf("binding to %s exposes the proxy to the network; set allow_external: true to confirm", bindAddress)
		}
		debug.Warn("proxy", "Proxy %s binding to %s — accessible from external network", config.ID, bindAddress)
	}

	// Validate public URL if provided
	if config.PublicURL != "" {
		if _, err := url.Parse(config.PublicURL); err != nil {
			return nil, fmt.Errorf("invalid public URL: %w", err)
		}
	}

	logger := NewTrafficLogger(config.MaxLogSize)

	// Health check defaults
	healthInterval := config.HealthCheckInterval
	if healthInterval == 0 {
		healthInterval = 30 * time.Second
	}
	healthThreshold := int32(config.HealthFailThreshold)
	if healthThreshold == 0 {
		healthThreshold = 3
	}

	ps := &ProxyServer{
		ID:        config.ID,
		TargetURL: targetURL,
		// JoinHostPort brackets an IPv6 literal; "%s:%d" made "::" into the
		// unlistenable ":::port".
		ListenAddr:          net.JoinHostPort(bindAddress, strconv.Itoa(config.ListenPort)),
		Path:                config.Path,
		BindAddress:         bindAddress,
		AllowExternal:       config.AllowExternal,
		StrictListenPort:    config.StrictListenPort && config.ListenPort > 0,
		SkipTLSVerify:       config.SkipTLSVerify,
		recordPasswords:     config.RecordPasswords,
		logger:              logger,
		pageTracker:         NewPageTracker(100, 5*time.Minute),
		ready:               make(chan struct{}),
		autoRestart:         config.AutoRestart,
		maxRestarts:         5,               // Max 5 restarts
		restartWindow:       1 * time.Minute, // Within 1 minute window
		restarts:            make([]time.Time, 0, 5),
		overlayNotifier:     NewOverlayNotifier(),
		chaosEngine:         NewChaosEngine(logger),
		healthCheckInterval: healthInterval,
		healthFailThreshold: healthThreshold,
		healthProbeTimeout:  5 * time.Second,
		readiness:           newReadinessGate(),
	}

	// Gate WebSocket upgrades to same-origin browser connections. The telemetry
	// channel carries control frames (frame_active retargets exec, etc.), so a
	// foreign page must not be able to open it and hijack the exec target.
	ps.wsUpgrader = websocket.Upgrader{CheckOrigin: ps.checkWSOrigin}

	ps.SetPublicURL(config.PublicURL)
	ps.SetStatusURL(config.StatusURL)

	ps.authBreakout.Store(config.AuthBreakout)

	ps.namedTunnelSetup = namedSetup
	ps.bindConfig = bindConfig{
		address:    strings.TrimSpace(config.BindAddress),
		tailnetIP:  config.TailnetIP,
		certDomain: config.TailnetCertDomain,
		cert:       config.TailnetCert,
	}
	ps.tailnetTLS = tailnetTLSState
	ps.tailnetHTTPSReason = tailnetHTTPSReason
	if tailnetTLSState != nil {
		tailnetTLSState.onRenewError = func(err error) {
			ps.logger.LogDiagnostic(ProxyDiagnostic{
				Timestamp: time.Now(),
				Level:     DiagnosticWarning,
				Category:  "proxy",
				Event:     "tailnet_https_renew_failed",
				Message:   fmt.Sprintf("renewing the tailnet certificate for %s failed; still serving the current one: %v", tailnetTLSState.domain, err),
				Target:    tailnetTLSState.domain,
				Data:      map[string]any{"proxy_id": ps.ID},
			})
		}
	}

	// Push chaos state to connected browser clients whenever any control
	// surface (MCP, hub, browser panel) mutates the engine.
	ps.chaosEngine.SetOnChange(func() { ps.BroadcastChaosState() })

	// The upstream request is built by the Rewrite hook set below.
	ps.proxy = &httputil.ReverseProxy{}

	// Configure base transport
	// By default, TLS certificates are verified. SkipTLSVerify opts in to insecure mode.
	baseTransport := ps.proxy.Transport
	if baseTransport == nil {
		baseTransport = http.DefaultTransport
	}

	if config.SkipTLSVerify {
		debug.Warn("proxy", "TLS certificate verification disabled for proxy %s — connections to %s will not verify server certificates", config.ID, config.TargetURL)
		// Explicit skip: clone and disable immediately, no fallback needed.
		if defaultTransport, ok := baseTransport.(*http.Transport); ok {
			clonedTransport := defaultTransport.Clone()
			if clonedTransport.TLSClientConfig == nil {
				clonedTransport.TLSClientConfig = &tls.Config{} //nolint:gosec
			}
			clonedTransport.TLSClientConfig.InsecureSkipVerify = true //nolint:gosec
			baseTransport = clonedTransport
		} else {
			baseTransport = &http.Transport{
				TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, //nolint:gosec
			}
		}
		ps.tlsCertSkipped.Store(true)
	}

	// Configure custom dialer to prefer IPv4 for localhost connections.
	// On Windows, "localhost" often resolves to [::1] (IPv6) first, but many
	// development servers only listen on 127.0.0.1 (IPv4), causing connection
	// failures. This ensures we try IPv4 first for localhost/127.0.0.1.
	// Always clone the transport to avoid mutating the shared http.DefaultTransport.
	if transport, ok := baseTransport.(*http.Transport); ok {
		if transport == http.DefaultTransport.(*http.Transport) {
			transport = transport.Clone()
			baseTransport = transport
		}
		originalDialContext := transport.DialContext
		if originalDialContext == nil {
			var d net.Dialer
			originalDialContext = d.DialContext
		}
		ps.upstreamDial = originalDialContext
		transport.DialContext = localhostDialer(originalDialContext)
	}

	// Configure transport timeouts for dev server proxying.
	// ResponseHeaderTimeout is 0 (no limit) because upstream APIs like Figma
	// may take 4-5+ seconds to respond. The custom DialContext handles dead
	// backend detection via TCP connect timeout instead.
	var httpTransport *http.Transport
	if transport, ok := baseTransport.(*http.Transport); ok {
		transport.ResponseHeaderTimeout = 0          // No limit - slow APIs are valid
		transport.IdleConnTimeout = 60 * time.Second // Amortize TLS handshake on HTTPS upstreams (was 10s — too aggressive, forced reconnects during bursts)
		transport.MaxIdleConnsPerHost = 6            // Limit pooled connections per backend
		httpTransport = transport
	}

	// For HTTPS targets without an explicit SkipTLSVerify, wrap the transport
	// in a TLSFallbackTransport that retries cert errors without verification,
	// logs a warning, and sets tlsCertSkipped so new WS clients receive a toast.
	// The bypass applies only to loopback/private/tailnet targets; any other
	// target keeps verification and reports cert_verification_failed.
	//
	// Either way the *http.Transport sits behind a swapTransport, which is what
	// FlushConnections replaces: the wrappers above it are never reassigned.
	if httpTransport != nil && (config.SkipTLSVerify || targetURL.Scheme != "https") {
		ps.baseTransport = newSwapTransport(httpTransport)
		baseTransport = ps.baseTransport
	}
	if !config.SkipTLSVerify && targetURL.Scheme == "https" {
		if baseT := httpTransport; baseT != nil {
			fallback := NewTLSFallbackTransport(baseT, func(certErr error) {
				debug.Warn("proxy", "TLS cert error for proxy %s (%s): %v — retrying without verification", config.ID, config.TargetURL, certErr)
				ps.tlsCertSkipped.Store(true)
				// Emit a warning-level diagnostic rather than a level="warn"
				// custom log: diagnostics route through the daemon broadcast
				// gate into the incident pipeline (FromProxyDiagnostic), so the
				// AI agent sees the bypass. A custom-warn is invisible to the
				// agent's error surfaces (only level="error" customs count).
				// Event is deliberately NOT a transport event ("cert_bypass")
				// so it does not trip transport-outage suppression.
				ps.logger.LogDiagnostic(ProxyDiagnostic{
					Timestamp: time.Now(),
					Level:     DiagnosticWarning,
					Category:  "proxy",
					Event:     "cert_bypass",
					Message:   "TLS certificate verification failed and was bypassed. The backend is using a self-signed or invalid certificate. Traffic is still being proxied.",
					Target:    config.TargetURL,
					Data: map[string]any{
						"proxy_id":   config.ID,
						"cert_error": certErr.Error(),
					},
				})
			})
			fallback.allow = isLocalFallbackTarget
			fallback.onRefused = func(certErr error) {
				debug.Warn("proxy", "TLS cert error for proxy %s (%s): %v — not bypassed, target is not local", config.ID, config.TargetURL, certErr)
				ps.logger.LogDiagnostic(ProxyDiagnostic{
					Timestamp: time.Now(),
					Level:     DiagnosticError,
					Category:  "proxy",
					Event:     "cert_verification_failed",
					Message:   "TLS certificate verification failed and was NOT bypassed: the automatic bypass applies only to loopback, private and tailnet targets. Set skip-tls-verify on this proxy to accept the certificate.",
					Target:    config.TargetURL,
					Data: map[string]any{
						"proxy_id":   config.ID,
						"cert_error": certErr.Error(),
					},
				})
			}
			ps.tlsFallback = fallback
			baseTransport = fallback
		}
	}

	// Wrap the transport with chaos transport for failure injection
	ps.proxy.Transport = NewChaosTransport(crawlRouter{ps, baseTransport}, ps.chaosEngine)

	// Rewrite, not the deprecated Director: ReverseProxy strips hop-by-hop
	// headers before Rewrite runs, so a client cannot name a header set here
	// in Connection and have it removed on the way upstream.
	ps.proxy.Rewrite = func(pr *httputil.ProxyRequest) {
		req := pr.Out

		// The proxy's own host (e.g., localhost:8080), as the client sent it.
		originalHost := pr.In.Host

		// ReverseProxy re-encodes a query it cannot parse before Rewrite runs.
		// A dev proxy forwards what the browser sent, so restore the original.
		req.URL.RawQuery = pr.In.URL.RawQuery

		// Route to the target. This also makes the upstream Host the target's
		// (critical for WordPress and other apps).
		pr.SetURL(targetURL)

		// Add X-Forwarded-For/-Host for applications that need to know the
		// request came through a proxy. ReverseProxy drops the inbound
		// X-Forwarded-* headers; keep the For chain a fronting tunnel supplied.
		if prior := pr.In.Header.Values("X-Forwarded-For"); len(prior) > 0 {
			req.Header["X-Forwarded-For"] = prior
		}
		pr.SetXForwarded()

		// The proxy listener is plain HTTP, but a request that arrived through
		// the named tunnel was HTTPS at the edge. Apps building absolute URLs
		// (OAuth redirect_uri above all) from forwarded headers need the
		// scheme the browser used, or the redirect URI stops matching.
		req.Header.Set("X-Forwarded-Proto", forwardedProto(pr.In))

		// Rewrite Origin ONLY when the inbound Origin is the proxy's own listen
		// origin — i.e. the origin agnt itself introduced by fronting the backend
		// on a hash-derived port (10000-60000). Left untouched, the browser sends
		// `Origin: http://localhost:<proxy-port>` and we forward it verbatim to a
		// backend whose CORS allowlist only knows its own origin; the backend's
		// CORS middleware then logs a mismatch on every request (harmless — the
		// browser sees same-origin on the proxy port so the CORS decision never
		// mattered — but it is agnt's cosmetic noise in the user's log).
		// Rewriting it to the backend's own origin makes that noise vanish.
		//
		// This is deliberately SCOPED, never a blanket rewrite: a genuinely
		// third-party Origin (a real cross-site request) is forwarded UNCHANGED
		// so the backend still sees it as cross-origin and its CSRF/CORS checks
		// fire. Blanket-rewriting every Origin would make a cross-site request
		// look same-origin to the backend — a CSRF hole. We only ever rewrite the
		// origin we manufactured, matched against the proxy's own request Host
		// (originalHost), which for a same-origin browser request equals the
		// Origin host because both derive from the same navigated proxy URL.
		//
		// Note: agnt's own control-channel WebSocket origin check (checkWSOrigin,
		// wired into ps.wsUpgrader for /__devtool_metrics) is unaffected — that
		// path is served by handleWebSocket and never runs this Rewrite, so it
		// still evaluates the browser's original, un-rewritten Origin.
		if origin := req.Header.Get("Origin"); origin != "" {
			if ou, err := url.Parse(origin); err == nil && ou.Host != "" &&
				strings.EqualFold(ou.Host, originalHost) {
				req.Header.Set("Origin", targetURL.Scheme+"://"+targetURL.Host)
			}
		}

		// agnt adds to this script (recordWorkerNotifications).
		if ps.isWorkerScriptRequest(req) {
			req.Header.Set("Accept-Encoding", "identity")
		}

		// Filter Accept-Encoding to only include formats we can decompress
		// This prevents the backend from sending unsupported formats
		// that would result in garbled output when we can't decompress them
		if acceptEncoding := req.Header.Get("Accept-Encoding"); acceptEncoding != "" {
			// Parse the Accept-Encoding values
			var supported []string
			for _, encoding := range strings.Split(acceptEncoding, ",") {
				encoding = strings.TrimSpace(strings.ToLower(encoding))
				// Remove quality values (e.g., "gzip;q=1.0" -> "gzip")
				if idx := strings.Index(encoding, ";"); idx != -1 {
					encoding = encoding[:idx]
				}
				// Only include encodings we support
				if encoding == "gzip" || encoding == "deflate" || encoding == "br" || encoding == "zstd" || encoding == "identity" {
					supported = append(supported, encoding)
				}
			}
			if len(supported) > 0 {
				req.Header.Set("Accept-Encoding", strings.Join(supported, ", "))
			} else {
				// If no supported encodings, request identity (uncompressed)
				req.Header.Set("Accept-Encoding", "identity")
			}
		}
	}

	ps.proxy.ErrorHandler = ps.errorHandler
	ps.proxy.ModifyResponse = ps.modifyResponse
	ps.proxy.FlushInterval = -1 // Flush immediately for streaming/WebSocket responses

	return ps, nil
}

// Start begins the proxy server.
// ctx is the lifetime of the proxy and of every request it serves, not a limit
// on starting: once it ends, requests are canceled. Wait on Ready for the start.
func (ps *ProxyServer) Start(ctx context.Context) error {
	debug.Log("proxy", "Start: id=%s addr=%s", ps.ID, ps.ListenAddr)
	// Build the injected-script bundles now, while the browser is still on
	// its way, instead of on the first proxied page. Once per process.
	go loadCachedScript()
	ps.mu.Lock()
	defer ps.mu.Unlock()

	if ps.running.Load() {
		debug.Log("proxy", "Start: proxy %s already running", ps.ID)
		return fmt.Errorf("proxy server already running")
	}

	ctx, cancel := context.WithCancel(ctx)
	ps.cancelFunc = cancel

	mux := http.NewServeMux()
	mux.HandleFunc("/__devtool_metrics", ps.handleWebSocket)
	mux.HandleFunc(beaconPath, ps.handleBeacon)
	mux.HandleFunc("/__devtool_axe", handleAxeCore)
	mux.HandleFunc("/__devtool_html2canvas", handleHtml2Canvas)
	mux.HandleFunc("/__devtool_impeccable", handleImpeccableDetect)
	mux.HandleFunc("/__devtool/", handleInstrumentationAsset)
	mux.HandleFunc(outboxPrefix, ps.serveOutbox)
	mux.HandleFunc(mocksPrefix, ps.serveMocks)
	mux.HandleFunc(designlib.ViewPath, ps.serveDesignLibrary)
	mux.HandleFunc(devoidc.Prefix+"/", ps.serveDevOIDC)
	mux.HandleFunc(inventoryPrefix, ps.serveInventory)
	mux.HandleFunc("/", ps.handleProxy)

	handler := ps.rateLimited(mux)

	// Try to bind to requested port first
	listener, err := ps.netListen(ps.ListenAddr)
	if err != nil {
		// If port is in use, try to find an available port — unless
		// the caller pinned an explicit listen port. A strict listen
		// port means "this port or fail"; silently drifting to a
		// random port would defeat the whole purpose of declaring one
		// in .agnt.kdl (CORS origin registration, shareable URLs,
		// hostname→port mapping).
		if isAddressInUse(err) && !ps.StrictListenPort {
			debug.Log("proxy", "address %s in use, trying auto-assign", ps.ListenAddr)
			// Auto-assign a port on the same host (preserves loopback scope).
			listener, err = ps.netListen(ps.autoAssignAddr())
			if err != nil {
				debug.Error("proxy", "failed to find available port: %v", err)
				cancel()
				return fmt.Errorf("failed to find available port: %w", err)
			}
		} else {
			debug.Error("proxy", "failed to listen on %s: %v", ps.ListenAddr, err)
			cancel()
			if ps.StrictListenPort && isAddressInUse(err) {
				return fmt.Errorf("strict listen port %s in use: %w", ps.ListenAddr, err)
			}
			return fmt.Errorf("failed to listen on %s: %w", ps.ListenAddr, err)
		}
	}

	// Update ListenAddr with actual bound address. This is the last write to
	// ListenAddr; the runServer goroutine never touches it again (see boundAddr).
	ps.ListenAddr = listener.Addr().String()
	ps.setBoundAddr(ps.ListenAddr)
	ps.listener = listener

	// Potentially-public (a tunnel can expose this proxy), so it is hardened to
	// public standard: header/idle/connection bounds via the shared constructor.
	// It uses the Streaming carve-out because a reverse proxy streams
	// arbitrary-length proxied bodies and hijacks WebSocket upgrades (e.g. Vite
	// HMR) — a whole-request write deadline would sever those. Slowloris and fd
	// exhaustion stay bounded by ReadHeaderTimeout + IdleTimeout + the connection
	// cap below, and request floods by the per-client rate cap in rateLimited.
	proxyCaps := httpcaps.Streaming()
	ps.httpServer.Store(proxyCaps.Apply(&http.Server{
		Addr:    ps.ListenAddr,
		Handler: handler,
		BaseContext: func(l net.Listener) context.Context {
			return ctx
		},
	}))

	ps.startTime = time.Now()
	ps.started = true
	ps.running.Store(true)

	// Start server in goroutine using existing listener, capped to a bounded
	// number of concurrent connections.
	go ps.runServer(ctx, ps.wrapTLS(proxyCaps.LimitListener(listener)))

	// Start backend health probe (non-zero interval means enabled)
	ps.backendHealthy.Store(true)
	go ps.runHealthCheck(ctx)

	if ps.namedTunnelSetup != nil {
		// The unwrapped mux: the ingress applies the rate cap itself, outside
		// its Access guard.
		ps.startNamedTunnel(ctx, mux)
	}

	// Emit a lifecycle diagnostic so STREAM-EVENTS consumers (e.g. agnt ssh's
	// port-forward manager, task 07 of the remote-ssh epic) can react to a
	// proxy coming up without polling PROXY LIST on every event. proxy_id and
	// listen_addr live in Data since ProxyDiagnostic has no dedicated fields
	// for them (see cert_bypass diagnostic above for the same pattern).
	ps.logger.LogDiagnostic(ProxyDiagnostic{
		Timestamp: time.Now(),
		Level:     DiagnosticInfo,
		Category:  "proxy",
		Event:     "proxy_started",
		Message:   fmt.Sprintf("proxy %s listening on %s", ps.ID, ps.ListenAddr),
		Target:    ps.ListenAddr,
		Data: map[string]any{
			"proxy_id":    ps.ID,
			"listen_addr": ps.ListenAddr,
			"url":         ps.ListenerOrigin(),
		},
	})
	ps.logTailnetHTTPS()

	return nil
}

// wrapTLS puts the tailnet certificate on the listener when this proxy
// serves HTTPS on its tailnet bind.
func (ps *ProxyServer) wrapTLS(l net.Listener) net.Listener {
	if ps.tailnetTLS == nil {
		return l
	}
	return ps.tailnetTLS.wrap(l)
}

// logTailnetHTTPS reports, on a tailnet bind, which scheme the proxy serves
// and why, so a proxy left on plain HTTP says what would change that.
func (ps *ProxyServer) logTailnetHTTPS() {
	switch {
	case ps.tailnetTLS != nil:
		ps.logger.LogDiagnostic(ProxyDiagnostic{
			Timestamp: time.Now(),
			Level:     DiagnosticInfo,
			Category:  "proxy",
			Event:     "tailnet_https",
			Message:   fmt.Sprintf("proxy %s serves %s with the tailnet certificate", ps.ID, ps.ListenerOrigin()),
			Target:    ps.ListenerOrigin(),
			Data:      map[string]any{"proxy_id": ps.ID},
		})
	case ps.tailnetHTTPSReason != "":
		ps.logger.LogDiagnostic(ProxyDiagnostic{
			Timestamp: time.Now(),
			Level:     DiagnosticWarning,
			Category:  "proxy",
			Event:     "tailnet_https_unavailable",
			Message:   fmt.Sprintf("proxy %s serves plain http on the tailnet: %s", ps.ID, ps.tailnetHTTPSReason),
			Target:    ps.ListenerOrigin(),
			Data:      map[string]any{"proxy_id": ps.ID},
		})
	}
}

// setBoundAddr publishes the current live listen address atomically.
func (ps *ProxyServer) setBoundAddr(addr string) {
	ps.boundAddr.Store(&addr)
}

// liveAddr returns the current listen address, preferring the atomically
// published value (which tracks auto-restart rebinds) and falling back to the
// write-once ListenAddr field before the first bind completes.
func (ps *ProxyServer) liveAddr() string {
	if p := ps.boundAddr.Load(); p != nil {
		return *p
	}
	return ps.ListenAddr
}

// netListen opens a TCP listener through the listen seam.
func (ps *ProxyServer) netListen(addr string) (net.Listener, error) {
	if ps.listen != nil {
		return ps.listen("tcp", addr)
	}
	return net.Listen("tcp", addr)
}

// autoAssignAddr returns the address to hand net.Listen for the port-in-use
// fallback: the *original host* with port 0, so the OS picks a free port while
// the interface scope is preserved. A bare ":0" would bind 0.0.0.0/[::] and
// silently promote a loopback-only dev proxy to a LAN-reachable one — an
// unintended network exposure. Falls back to 127.0.0.1 when the host cannot be
// parsed (never empty, so we never widen the scope by accident).
func (ps *ProxyServer) autoAssignAddr() string {
	host, _, err := net.SplitHostPort(ps.ListenAddr)
	if err != nil || host == "" {
		host = "127.0.0.1"
	}
	return net.JoinHostPort(host, "0")
}

// BoundPort returns the TCP port the proxy is actually listening on, parsed
// from ListenAddr (which Start updates to the real bound address, including
// the OS-assigned port when ListenPort was 0). Returns 0 if the address has no
// parseable port. Callers restarting a proxy use this to rebind the same port
// rather than letting it drift to a fresh auto-assignment.
func (ps *ProxyServer) BoundPort() int {
	_, portStr, err := net.SplitHostPort(ps.liveAddr())
	if err != nil {
		return 0
	}
	port, err := strconv.Atoi(portStr)
	if err != nil {
		return 0
	}
	return port
}

// URL is the address a client dials to reach this proxy: https at the
// MagicDNS name when a tailnet bind serves the tailnet certificate (the
// certificate names that host, not the address), http at the bound address
// otherwise. Every caller that connects to the proxy or shows where it is
// uses this, so the scheme cannot be assumed wrong.
func (ps *ProxyServer) URL() string {
	if ps.tailnetTLS != nil {
		return ps.ListenerOrigin()
	}
	return "http://" + ps.liveAddr()
}

// runServer runs the HTTP server with automatic restart on crash
func (ps *ProxyServer) runServer(ctx context.Context, listener net.Listener) {
	// Stop the chaos engine's background goroutines when the server exits.
	// ChaosEngine.reorderQueue uses its own context, so it must be stopped
	// explicitly rather than relying on the proxy's context cancellation.
	defer ps.StopChaos()

	// Signal that server is ready to accept connections
	// This must be done inside runServer to ensure the goroutine has started
	// and the server is about to call Serve(), which is the point where it
	// actually starts accepting connections.
	ps.readyOnce.Do(func() {
		close(ps.ready)
	})

	for {
		serveStart := time.Now()
		err := ps.httpServer.Load().Serve(listener)

		// Normal shutdown, exit
		if err == http.ErrServerClosed || ctx.Err() != nil {
			return
		}

		// Server crashed unexpectedly
		if err != nil {
			ps.running.Store(false)
			ps.lastError.Store(err.Error())

			// Check if auto-restart is enabled
			if !ps.autoRestart {
				ps.reportServeFailure("proxy_serve_failed",
					fmt.Sprintf("proxy %s stopped serving on %s and auto-restart is off: %v", ps.ID, ps.liveAddr(), err),
					err.Error())
				return
			}

			// Check restart limits
			if !ps.shouldRestart() {
				ps.reportServeFailure("proxy_restart_exhausted",
					fmt.Sprintf("proxy %s stopped serving on %s and gave up restarting (%d restarts within %v): %v",
						ps.ID, ps.liveAddr(), ps.maxRestarts, ps.restartWindow, err),
					fmt.Sprintf("max restarts exceeded: %v", err.Error()))
				return
			}

			// Reset backoff if server ran stably for the stable period
			if time.Since(serveStart) >= stablePeriod {
				ps.resetBackoff()
			}

			// Advance backoff for this restart attempt
			ps.advanceBackoff()

			// Wait for backoff delay before restarting
			delay := ps.restartDelay()
			if delay > 0 {
				debug.Log("proxy", "proxy %s backing off for %v before restart (crash after %v)",
					ps.ID, delay, time.Since(serveStart).Round(time.Millisecond))
				select {
				case <-time.After(delay):
				case <-ctx.Done():
					return
				}
			}

			// Record restart
			ps.recordRestart()

			// Try to create new listener on same address. If that port has
			// since been taken (another process grabbed it during the crash
			// window), fall back to an auto-assigned port — unless the caller
			// pinned an explicit StrictListenPort, in which case drifting would
			// defeat the declared port and we abort. Mirrors the initial-bind
			// policy above.
			newListener, restartErr := ps.netListen(ps.ListenAddr)
			if restartErr != nil {
				if isAddressInUse(restartErr) && !ps.StrictListenPort {
					debug.Log("proxy", "proxy %s restart: address %s in use, auto-assigning port", ps.ID, ps.ListenAddr)
					newListener, restartErr = ps.netListen(ps.autoAssignAddr())
				}
				if restartErr != nil {
					ps.reportServeFailure("proxy_restart_failed",
						fmt.Sprintf("proxy %s could not rebind %s after it stopped serving: %v (original: %v)",
							ps.ID, ps.ListenAddr, restartErr, err),
						fmt.Sprintf("restart failed: %v (original: %v)", restartErr.Error(), err.Error()))
					return
				}
			}

			// Update listener and server state. The bound address may differ from
			// the requested one after an auto-assign fallback. Publish it through
			// the atomic boundAddr rather than mutating the exported ListenAddr
			// field, which is read unsynchronized across packages.
			newAddr := newListener.Addr().String()
			// Re-cap on restart exactly as at initial bind (same Streaming caps),
			// so an auto-restart never silently drops the bounds.
			restartCaps := httpcaps.Streaming()
			// Publish the rebound server under ps.mu, re-checking the context
			// there. Stop cancels under the same lock, so either it ran first
			// (seen here: drop the listener and exit) or it runs after and
			// shuts down the server stored below. Without this a Stop landing
			// in the backoff window left a live listener nothing would stop.
			ps.mu.Lock()
			if ctx.Err() != nil {
				ps.mu.Unlock()
				_ = newListener.Close()
				return
			}
			listener = ps.wrapTLS(restartCaps.LimitListener(newListener))
			ps.listener = newListener
			ps.setBoundAddr(newAddr)
			ps.httpServer.Store(restartCaps.Apply(&http.Server{
				Addr:    newAddr,
				Handler: ps.httpServer.Load().Handler,
				BaseContext: func(l net.Listener) context.Context {
					return ctx
				},
			}))
			ps.running.Store(true)
			ps.mu.Unlock()

			// Continue loop to restart server
			continue
		}

		// Normal exit
		return
	}
}

// checkWSOrigin decides whether to accept a WebSocket upgrade. The control
// channel is browser-only, so an explicit HTTP(S) Origin is required. Ordinary
// same-origin requests are trusted only when their authority is loopback; this
// prevents a hostname rebound to the local listener from authorizing itself.
// A configured public URL is also trusted because it is an explicit proxy host.
func (ps *ProxyServer) checkWSOrigin(r *http.Request) bool {
	u, ok := wsOrigin(r)
	if !ok {
		return false
	}
	sameOrigin := strings.EqualFold(u.Host, r.Host)
	if sameLoopbackOrigin(r) {
		return true
	}
	if publicURL := ps.GetPublicURL(); publicURL != "" {
		if pu, perr := url.Parse(publicURL); perr == nil && pu.Host != "" && strings.EqualFold(pu.Host, u.Host) {
			return pu.Scheme == u.Scheme
		}
	}
	// A same-origin request whose authority is one of this node's own
	// tailnet identities (MagicDNS name or tailscale IP) is a browser on the
	// tailnet talking to a proxy bound beyond loopback. This does not reopen
	// DNS rebinding: an attacker-controlled hostname is never the node's own
	// identity. Checked last so loopback traffic never pays the lookup.
	return sameOrigin && ps.isTailnetAuthority(r.Context(), r.Host)
}

// wsOrigin parses the request's Origin header as a browser origin: an http(s)
// URL with a host and no userinfo. ok is false for anything else, including an
// absent header.
func wsOrigin(r *http.Request) (*url.URL, bool) {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return nil, false
	}
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" || u.User != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return nil, false
	}
	return u, true
}

// sameLoopbackOrigin reports whether the request's Origin names the same
// authority as its Host and that authority is loopback. It is checkWSOrigin's
// first accepting branch, and — being the one place that test is spelled — also
// the Origin half of the local-caller rule (isLocalControlCaller).
func sameLoopbackOrigin(r *http.Request) bool {
	u, ok := wsOrigin(r)
	return ok && strings.EqualFold(u.Host, r.Host) && isLoopbackAuthority(r.Host)
}

// tailnetIdentityTTL bounds how long a `tailscale status` answer is reused.
// The lookup shells out (~tens of ms), so it must not run per upgrade; the
// node's identities change only on re-login, so a minute of staleness is
// harmless.
const tailnetIdentityTTL = time.Minute

type tailnetIdentitySet struct {
	hosts   map[string]struct{}
	expires time.Time
}

// isTailnetAuthority reports whether authority's host (port stripped) is one
// of this node's tailnet identities. Fails closed when tailscale is absent,
// logged out, or the lookup times out.
func (ps *ProxyServer) isTailnetAuthority(ctx context.Context, authority string) bool {
	host := authority
	if parsedHost, _, err := net.SplitHostPort(authority); err == nil {
		host = parsedHost
	} else {
		host = strings.Trim(authority, "[]")
	}
	host = strings.TrimSuffix(strings.ToLower(host), ".")
	if host == "" {
		return false
	}
	_, ok := ps.tailnetIdentitySet(ctx).hosts[host]
	return ok
}

// tailnetIdentitySet returns the cached identity set, refreshing it when
// expired. Concurrent refreshes race benignly: each publishes an equivalent
// set, and the lookup is bounded by tailnetIdentityTTL either way.
func (ps *ProxyServer) tailnetIdentitySet(ctx context.Context) *tailnetIdentitySet {
	if cached := ps.tailnetCache.Load(); cached != nil && time.Now().Before(cached.expires) {
		return cached
	}
	resolve := ps.tailnetIdentities
	if resolve == nil {
		resolve = platform.TailscaleSelfIdentities
	}
	set := &tailnetIdentitySet{hosts: make(map[string]struct{}), expires: time.Now().Add(tailnetIdentityTTL)}
	for _, id := range resolve(ctx) {
		set.hosts[strings.TrimSuffix(strings.ToLower(id), ".")] = struct{}{}
	}
	ps.tailnetCache.Store(set)
	return set
}

func isLoopbackAuthority(authority string) bool {
	host := authority
	if parsedHost, _, err := net.SplitHostPort(authority); err == nil {
		host = parsedHost
	} else {
		host = strings.Trim(authority, "[]")
	}
	host = strings.TrimSuffix(strings.ToLower(host), ".")
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// reportServeFailure records why the proxy stopped serving for good: lastError
// for stats, and an error diagnostic so it reaches the agent (the incident
// pipeline ingests error diagnostics) instead of only the stats a caller has
// to think to ask for.
func (ps *ProxyServer) reportServeFailure(event, message, lastError string) {
	ps.lastError.Store(lastError)
	ps.logger.LogDiagnostic(ProxyDiagnostic{
		Timestamp: time.Now(),
		Level:     DiagnosticError,
		Category:  "proxy",
		Event:     event,
		Message:   message,
		Target:    ps.liveAddr(),
		Data: map[string]any{
			"proxy_id":    ps.ID,
			"listen_addr": ps.liveAddr(),
		},
	})
}

// shouldRestart checks if we should attempt another restart based on rate limits
func (ps *ProxyServer) shouldRestart() bool {
	ps.restartsMu.Lock()
	defer ps.restartsMu.Unlock()

	now := time.Now()
	cutoff := now.Add(-ps.restartWindow)

	// Remove old restarts outside the window
	validRestarts := make([]time.Time, 0, len(ps.restarts))
	for _, t := range ps.restarts {
		if t.After(cutoff) {
			validRestarts = append(validRestarts, t)
		}
	}
	ps.restarts = validRestarts

	// Check if we've hit the limit
	return len(ps.restarts) < ps.maxRestarts
}

// recordRestart records a restart timestamp
func (ps *ProxyServer) recordRestart() {
	ps.restartsMu.Lock()
	defer ps.restartsMu.Unlock()
	ps.restarts = append(ps.restarts, time.Now())
}

const (
	initialBackoff = 1 * time.Second
	maxBackoff     = 16 * time.Second
	stablePeriod   = 30 * time.Second
)

// advanceBackoff doubles the backoff duration for the next restart attempt.
// Sequence: 1s, 2s, 4s, 8s, 16s (capped).
func (ps *ProxyServer) advanceBackoff() {
	current := time.Duration(ps.backoffDuration.Load())
	if current == 0 {
		ps.backoffDuration.Store(int64(initialBackoff))
		return
	}
	next := current * 2
	if next > maxBackoff {
		next = maxBackoff
	}
	ps.backoffDuration.Store(int64(next))
}

// resetBackoff clears the backoff duration, called after stable operation.
func (ps *ProxyServer) resetBackoff() {
	ps.backoffDuration.Store(0)
}

// StopChaos stops the chaos engine's background goroutines. Called by
// runServer's defer for started servers. Tests that create a ProxyServer
// without calling Start must call this directly in their cleanup.
func (ps *ProxyServer) StopChaos() {
	ps.chaosEngine.Stop()
}

// restartDelay returns the current backoff duration with +-25% jitter.
// Returns 0 if no backoff is active (first restart).
func (ps *ProxyServer) restartDelay() time.Duration {
	base := time.Duration(ps.backoffDuration.Load())
	if base == 0 {
		return 0
	}
	jitter := time.Duration(float64(base) * (0.75 + rand.Float64()*0.5))
	return jitter
}

type upstreamDialFunc func(context.Context, string, string) (net.Conn, error)

func localhostDialer(originalDialContext upstreamDialFunc) upstreamDialFunc {
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		if err == nil && isLocalhost(host) {
			// Try IPv4 first for localhost
			conn, err := originalDialContext(ctx, "tcp4", net.JoinHostPort("127.0.0.1", port))
			if err == nil {
				return conn, nil
			}
			// Fall back to original behavior if IPv4 fails
		}
		return originalDialContext(ctx, network, addr)
	}
}

// ServedByProxy reports whether the proxy answers path itself, on its own mux
// (server.go), so a request to it never reaches the app. It is narrower than
// IsAgntRoute: an unregistered /__devtool... or /__agnt/... path falls
// through to the app. Keep in step with the mux.
func ServedByProxy(path string) bool {
	switch path {
	case "/__devtool_metrics", beaconPath, "/__devtool_axe", "/__devtool_html2canvas", "/__devtool_impeccable":
		return true
	}
	for _, prefix := range []string{"/__devtool/", outboxPrefix, mocksPrefix, inventoryPrefix, designlib.ViewPath, devoidc.Prefix + "/"} {
		if strings.HasPrefix(path, prefix) {
			return true
		}
	}
	return false
}
