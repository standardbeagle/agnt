// Package daemon implements the agnt background service.
//
// # go-cli-server Boundary
//
// The daemon is built on top of github.com/standardbeagle/go-cli-server, which
// provides the core IPC hub, process management, and script registry. The boundary
// between the two packages is:
//
// go-cli-server owns:
//   - hub.Hub — socket server, client lifecycle, session management
//   - hub.Connection — per-client connection handler
//   - process.ProcessManager — process creation, monitoring, termination
//   - process.ManagedProcess — individual process state machine
//   - script.Registry — per-script state that persists across process restarts
//   - protocol.Command — parsed IPC command (Verb, SubVerb, Args)
//   - protocol.StructuredError — typed error responses
//   - client.Conn — client-side IPC connection
//   - socket.Manager — Unix socket / named pipe lifecycle
//
// agnt/daemon owns:
//   - Daemon — composes hub.Hub with agnt-specific managers (proxy, tunnel, browser, etc.)
//   - proxy.ProxyManager — reverse proxy lifecycle
//   - tunnel.Manager — cloudflare/ngrok tunnel management
//   - browser.Manager — browser instance management
//   - SessionRegistry — agnt session tracking (distinct from hub sessions)
//   - URLTracker — URL detection from process output
//   - All hub_*.go handlers — agnt-specific command implementations
//   - Conn / RequestBuilder — shared client connection wrapper (see conn.go)
//
// Import convention within this package:
//   - hubpkg  = go-cli-server/hub
//   - goprocess = go-cli-server/process
//   - hubproto  = go-cli-server/protocol
//   - goclient  = go-cli-server/client
//   - Direct imports for go-cli-server/script (no alias needed)
//
// No go-cli-server types are re-exported from this package. A small number of
// error sentinel values are re-exported for internal convenience (see
// socket_compat.go, conn.go). Consumers that need go-cli-server types should
// import go-cli-server directly.
package daemon

import (
	"context"
	"errors"
	"fmt"
	"github.com/standardbeagle/agnt/internal/memgov"
	"net/http"
	"os"
	"reflect"
	"sync"
	"sync/atomic"
	"time"

	"github.com/standardbeagle/agnt/internal/daemon/health"

	"github.com/standardbeagle/agnt/internal/protocol"

	"github.com/standardbeagle/agnt/internal/automation"
	"github.com/standardbeagle/agnt/internal/browser"
	"github.com/standardbeagle/agnt/internal/chromedp"
	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/debug"
	"github.com/standardbeagle/agnt/internal/incident"
	"github.com/standardbeagle/agnt/internal/overlay"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/publish"
	"github.com/standardbeagle/agnt/internal/sessionhost"
	"github.com/standardbeagle/agnt/internal/shims"
	"github.com/standardbeagle/agnt/internal/store"
	"github.com/standardbeagle/agnt/internal/tunnel"
	"github.com/standardbeagle/agnt/internal/updater"
	"github.com/standardbeagle/go-cli-server/hub"
	"github.com/standardbeagle/go-cli-server/process"
	"github.com/standardbeagle/go-cli-server/script"
)

// Version is the daemon version.
// Can be overridden at build time with: -ldflags "-X github.com/standardbeagle/agnt/internal/daemon.Version=x.y.z"
var Version = "0.20.0"

// BuildTime is the build timestamp (RFC3339 format).
// Set at build time with: -ldflags "-X github.com/standardbeagle/agnt/internal/daemon.BuildTime=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
var BuildTime = ""

// GitCommit is the git commit hash.
// Set at build time with: -ldflags "-X github.com/standardbeagle/agnt/internal/daemon.GitCommit=$(git rev-parse HEAD)"
var GitCommit = ""

// ProxyEventType represents the type of proxy event.
type ProxyEventType int

const (
	// URLDetected indicates a URL was detected from script output
	URLDetected ProxyEventType = iota
	// ExplicitStart indicates a proxy should start with explicit config
	ExplicitStart
	// ScriptStopped indicates a script stopped and its proxies should be cleaned up
	ScriptStopped
	// FallbackPortCheck indicates a delayed check for script-linked proxies that
	// weren't created by URL detection — creates proxy using fallback-port if needed
	FallbackPortCheck
)

// ProxyEvent represents an event that triggers proxy creation or cleanup.
type ProxyEvent struct {
	Type         ProxyEventType
	ScriptID     string // Process/script ID that triggered the event
	URL          string // Detected URL (for URLDetected events)
	ProxyID      string // Specific proxy ID (for ExplicitStart events)
	ProxyName    string // Config proxy name (for FallbackPortCheck events)
	Config       *config.ProxyConfig
	Path         string // Project path
	OwnerSession string // immutable session owner captured at creation request
	// KeepReadiness, on ScriptStopped, tears down the proxies but leaves the
	// process's readiness as it is. Set when the process exited but is still
	// registered (emitScriptExited): a one-shot prerequisite that exited 0 is
	// ready for its dependents, and a failed relaunch has recorded a failure
	// they must see, not a reset that leaves them waiting.
	KeepReadiness  bool
	fallbackScript *script.Entry // original registry entry; reconcile can retire it before the timer fires
	fallbackStarts int64         // a restart reuses the entry
	handled        chan struct{} // closed once the event was handled, when set
	// process is the one that printed a URLDetected event's URL, when known.
	// Its replacement runs under the same ScriptID and listens elsewhere.
	process *process.ManagedProcess
}

// DaemonConfig holds configuration for the daemon.
type DaemonConfig struct {
	// Socket configuration
	SocketPath string

	// IdleExit, when positive, is how long the daemon may have no client and run nothing (no
	// process, proxy, tunnel or browser) before it calls the SetOnIdle callback. 0 never exits.
	// The CLI sets it from IdleExitFor: on by default for isolated sockets only.
	IdleExit time.Duration

	// Process manager configuration
	ProcessConfig process.ManagerConfig

	// Max concurrent clients (0 = unlimited)
	MaxClients int

	// Connection read timeout (0 = no timeout)
	ReadTimeout time.Duration

	// Connection write timeout (0 = no timeout)
	WriteTimeout time.Duration

	// OverlayEndpoint is the URL of the agnt overlay server for forwarding events.
	// Example: "http://127.0.0.1:19191"
	// When set, proxies will forward panel messages, sketches, etc. to the overlay.
	OverlayEndpoint string

	// EnableStatePersistence enables persisting proxy configs for recovery.
	EnableStatePersistence bool

	// StatePath is the path to the state file.
	// If empty, uses default location.
	StatePath string

	// RestoreClaimGrace is how long a proxy restored from the state file waits
	// for a session of its project before it is stopped as unclaimed.
	// Default: 2m (defaultRestoreClaimGrace).
	RestoreClaimGrace time.Duration

	// PublishDir is the directory for the durable publish-share store (P6).
	// If empty, production uses DefaultPublishDir(); tests inject a temp dir via
	// NewForTest so publish state stays hermetic and never touches real state.
	PublishDir string

	// FeedbackDir is the directory for the durable public-plane feedback store
	// (P8/P9). If empty it defaults to DefaultFeedbackDir(); tests inject a temp
	// dir via NewForTest so feedback state stays hermetic.
	FeedbackDir string

	// FeedbackLimits are the public-plane feedback ingest/retention bounds
	// (config.FeedbackConfig, spec §5). Zero-value fields are normalized to the
	// spec defaults so an unconfigured daemon still enforces every guard.
	FeedbackLimits config.FeedbackConfig

	// PublicPlaneLimits are the public-plane request-rate bounds (artifact GET
	// per (share,IP) + per-origin outbound fetch). Zero-value fields normalize to
	// the house defaults so an unconfigured daemon still rate-caps every guard.
	PublicPlaneLimits config.PublicPlaneConfig

	// PublicListenAddr is the bind address for the anonymous-viewer PUBLIC plane
	// (P7 NewPublicHandler / spec §2b). When non-empty the daemon stands up a
	// dedicated HTTP listener serving ONLY the token-gated public routes; the dev
	// control surface is structurally absent from that handler (INV-1/INV-2).
	// Empty (the zero value) leaves the public plane unmounted — the safe default
	// until an operator opts a project into public serving. Tests pass
	// "127.0.0.1:0" and read PublicPlaneAddr() for the ephemeral port.
	PublicListenAddr string

	// EnableUpdateCheck enables periodic update checking.
	// Default: true
	EnableUpdateCheck bool

	// UpdateCheckInterval is the interval between update checks.
	// Default: 24 hours
	UpdateCheckInterval time.Duration

	// CleanupGracePeriod is how long to wait before cleaning up session
	// resources after a connection drops. Allows daemonclient.ResilientClient reconnects
	// to cancel the cleanup. Set to 0 for immediate cleanup (tests).
	// Default: 5s
	CleanupGracePeriod time.Duration

	// StartupMonitorTimeout is how long monitorStartupFailure watches a newly
	// started process for early exit before declaring it healthy. Set to a
	// short value in tests to avoid the 3s × N-scripts wall-clock cost.
	// Default: 3s
	StartupMonitorTimeout time.Duration

	periods periods

	// OrphanScanEnabled gates startupOrphanPGIDScan. Default zero-value
	// (false) is the test-safe default: tests must NEVER walk host /proc
	// or issue real kill(2) syscalls against pgids owned by other host
	// processes under the same uid.
	//
	// Production sets this to true explicitly in cmd/agnt/daemon.go.
	// One production site vs 40+ test constructors made positive naming +
	// explicit-production the better trade than negative naming +
	// explicit-tests.
	//
	// Replaces the legacy AGNT_DISABLE_ORPHAN_SCAN env var fence; see iter 15
	// (task 6btkGG5QUGTL) for the migration. Never expose this field to end
	// users — it is an internal test-safety knob, not a product feature.
	OrphanScanEnabled bool

	// ShimWatcherEnabled gates spawning the detached `agnt shim watch`
	// cleanup process. Default zero-value (false) is the test-safe default:
	// ensureShimWatcher spawns os.Executable(), which under `go test` is
	// the test binary — an unguarded spawn would re-run the whole suite as
	// a detached process.
	//
	// Production sets this to true explicitly in cmd/agnt/daemon.go. Same
	// positive-naming rationale as OrphanScanEnabled. Internal test-safety
	// knob — never expose to end users.
	ShimWatcherEnabled bool

	// Private is a daemon that lives inside one command (internal/cirun) beside
	// the one the user works with. It leaves alone what the two would share:
	// the shim manifest, which its start and stop would clear, the log file,
	// which it would rotate, and whatever holds a port its scripts want, also
	// when .agnt.kdl says auto-kill.
	Private bool

	// Advanced reports whether the advanced_testing capability is granted.
	// It is threaded into mocks.Options.Advanced and checked live per request,
	// so installing or removing a Pro license takes effect without restarting
	// the daemon. Nil means the free tier. Production sets it from a license
	// manager in cmd/agnt/daemon.go; tests inject a closure.
	Advanced func() bool

	// DesignLibrary reports whether component_extract is granted (the design
	// library, designlib.go); WholeSite whether whole_site is (its crawl).
	// Checked live per call like Advanced. Nil means the free tier.
	DesignLibrary func() bool
	WholeSite     func() bool
}

// DefaultDaemonConfig returns sensible defaults.
func DefaultDaemonConfig() DaemonConfig {
	return DaemonConfig{
		SocketPath:             protocol.DefaultSocketPath(),
		ProcessConfig:          process.DefaultManagerConfig(),
		MaxClients:             100,
		ReadTimeout:            0, // No timeout for long-running commands
		WriteTimeout:           30 * time.Second,
		EnableStatePersistence: true,
		EnableUpdateCheck:      true,
		UpdateCheckInterval:    24 * time.Hour,
		CleanupGracePeriod:     5 * time.Second,
		StartupMonitorTimeout:  3 * time.Second,
	}
}

// Daemon is the main daemon process that manages state across client connections.
// The daemon is built on top of go-cli-server Hub, which owns the ProcessManager
// and handles session/client lifecycle. Daemon adds agnt-specific functionality:
// proxy management, tunnel management, URL tracking, and scheduling.
type Daemon struct {
	// onIdle runs once the daemon has been idle for config.IdleExit (SetOnIdle).
	onIdle func()

	config DaemonConfig

	// mem is the memory governor. Nil until Start (tests build daemons with
	// NewForTest and must not change the process-wide memory limit); every
	// governor method is nil-safe.
	mem *memgov.Governor

	// Core hub (owns ProcessManager, sessions, clients)
	hub *hub.Hub

	// agnt-specific managers
	proxym               *proxy.ProxyManager
	tunnelm              *tunnel.Manager
	browserm             *browser.Manager
	sessionm             *chromedp.SessionManager // chromedp automation sessions
	storem               *store.StoreManager
	automator            atomic.Pointer[automation.Processor]   // lazily built by getOrCreateAutomator
	autoRestarter        *ProcessAutoRestarter                  // Process auto-restart manager
	alertStore           *ProcessAlertStore                     // Ring buffer store for process output alerts
	retentionCfg         atomic.Pointer[config.RetentionConfig] // Error-retention trigger gates
	alertScanners        sync.Map                               // projectPath -> *overlay.AlertScanner (lazy, config-driven; see alertScannerFor)
	alertScannerMu       sync.Mutex                             // serializes lazy alertScanners creation per key
	processExitInfo      *processExitInfoStore                  // In-memory death records (proc status + get_incidents)
	startupErrorStore    *StartupLogStore                       // Ring buffer for startup events
	eventHub             *EventHub                              // Routes alerts to overlay/MCP/stream sinks
	incidentBus          *incident.MPSCBus                      // Incident pipeline event bus (L8+)
	incidentProxyOwner   sync.Map                               // proxy ID -> *health.ResourceOwner for one lifetime
	devIssuers           sync.Map                               // normalized project path -> *devoidc.Issuer (dev-oidc block)
	runtimeConfigMu      sync.Mutex                             // orders applying a project's runtime config against its retirement
	outboxMu             sync.Mutex                             // guards outboxes and every projectOutbox in it
	mocksMu              sync.Mutex                             // guards mocks, mocksLaunches and mocksRefused
	mocks                map[string]*projectMocks               // normalized project path -> its mock services (mocks block)
	mocksLaunches        map[string]*mocksLaunch                // launch id -> the process it was given to (serviceMocksEnv)
	mocksRefused         map[string]bool                        // the refusals of apps that were logged (logMocksRefusal)
	serviceMocksConns    atomic.Int32                           // open SERVICE-MOCKS connections
	designStores         sync.Map                               // normalized project path -> *designlib.Store: the design library; read by the proxies' library page and the DESIGNLIB verb (user-visible)
	designCrawls         sync.Map                               // normalized project path -> *designCrawlState: the running or last crawl (DESIGNLIB STATUS)
	outboxes             map[string]*projectOutbox              // normalized project path -> its outbox (outbox block)
	projectWatches       sync.Map                               // normalized project path -> *fsnotify.Watcher: stops its listeners when the directory is deleted (project_gone.go)
	incidentProcessOwner sync.Map                               // process ID -> *health.ResourceOwner for one lifetime
	buildFails           sync.Map                               // process ID -> *buildFailState: open build failures (build_fail_cards.go)
	hookRing             *hookRingBuffer                        // Claude Code hook event ring buffer (phase 1 scope)

	// tunnelURLTimeout overrides defaultTunnelURLTimeout for a TUNNEL START
	// that names no url_timeout_ms. Zero means the default; tests shorten it.
	tunnelURLTimeout time.Duration

	// forwardingPaused records per-session "stop pushing to the agent" toggles
	// set from the overlay (OVERLAY FORWARDING verb). When a session is paused,
	// the incident-digest MCP sink drops pings — but the inbox still accumulates
	// them, so get_incidents stays pullable. Keyed by session code.
	forwardingPaused sync.Map // map[string]bool
	forwardMappings  sync.Map // source -> []protocol.ForwardMapping

	// swallowDetector runs the chaos "swallowed error" heuristic. It is always
	// allocated (cheap) but only fed when a fault entry is stamped
	// ChaosSwallowWatch — i.e. the proxy's runtime swallow-detect panel toggle
	// was on. The sweeper goroutine starts lazily on the first watched fault,
	// so projects that never enable it pay nothing.
	swallowDetector       *incident.SwallowDetector
	swallowSweeperStarted atomic.Bool
	scriptRegistry        *script.Registry // Per-script state that persists across process restarts
	scriptConfigs         sync.Map         // processID -> *config.ScriptConfig (agnt-specific config)
	// portKillDeclined marks processes whose port cleanup was declined
	// (port-conflict "skip", or AUTOSTART CONTINUE). startScriptWithRetry reads
	// it on every launch — first start, PROC RESTART, auto-restart — and kills
	// nothing on the process's ports while the mark is set. Not user-visible.
	// Each StartScript call rewrites the mark; it is retired with scriptConfigs.
	portKillDeclined sync.Map // processID -> struct{}
	// launchEnv holds each process's env as launched, before secret injection
	// (startScriptWithRetry writes it on every launch). Read by restartProcess
	// (PROC RESTART / RESTART-ALL) so a relaunch re-injects the current
	// secrets rather than replaying the last ones. Not user-visible; retired
	// with portKillDeclined.
	launchEnv sync.Map // processID -> []string
	// crawlEnvs keeps the redacted post-injection record until the process exits.
	crawlEnvs     sync.Map // *process.ManagedProcess -> *crawlLaunch
	crawlRuns     sync.Map // run ID -> *crawlRun
	crawlProjects sync.Map // normalized project -> *crawlRun
	// crawlResetWindow is defaultCrawlResetWindow; a test shortens it.
	crawlResetWindow time.Duration
	// scopeConfigErrReported holds, per project path, the .agnt.kdl load error
	// resolveProjectScope last put in that project's startup log, so a polled
	// scoped query records it once rather than on every call. Cleared when the
	// file loads again. Read only by reportScopeConfigError; not user-visible.
	scopeConfigErrReported sync.Map // project path -> message
	// untrustedReported dedupes the config_untrusted startup-log entry: shims
	// and hooks hit the check per command, and the log is a shared ring.
	untrustedReported sync.Map // project path -> message
	// restartPending counts the restarts under way per process id, so that a
	// stop which is half of one does not tear down the script's proxies.
	// Written by expectRestart only; not user-visible.
	restartPendingMu sync.Mutex
	restartPending   map[string]int
	// plannedStops marks the exact process a live config edit is stopping. The
	// exit watcher consumes it and records the exit as "stopped": agnt killing
	// it is no crash to report to the AI. Keyed by instance, not ID, so a crash
	// of the relaunched process is still reported.
	plannedStops sync.Map // *goprocess.ManagedProcess -> struct{}
	// runLaunches marks processes started by the top-level RUN verb (see
	// runLaunch in hub_run.go). Not user-visible; retired with scriptConfigs.
	runLaunches  sync.Map // processID -> runLaunch
	proxyConfigs sync.Map // proxyID -> configuredProxy (launch snapshot)

	// Session and scheduling (agnt-specific extensions)
	sessionRegistry   *SessionRegistry
	scheduler         *Scheduler
	schedulerStateMgr *SchedulerStateManager

	// sessionHosts holds daemon-owned detachable PTY sessions (SESSION-HOST
	// verb). See internal/sessionhost and .claude/rules/daemon-architecture.md
	// § Session Containment. Distinct from sessionRegistry: sessionRegistry
	// tracks connection/heartbeat bookkeeping for classic `agnt run`
	// sessions, sessionHosts owns the actual PTY child + scrollback + attach
	// fan-out for the daemon-owned flavor.
	sessionHosts *sessionhost.Registry

	// State persistence
	stateMgr *StateManager
	// restoreDone is closed once restoreProxies has run (nil when it never
	// runs, as under NewForTest); PROXY commands wait for it.
	restoreDone chan struct{}
	// restoreReapTimer holds the *time.Timer that reaps unclaimed restored
	// proxies (claimRestored), so Stop can cancel it.
	restoreReapTimer atomic.Pointer[time.Timer]
	pidTracker       *process.FilePIDTracker

	// stopManaged is stopPolitely. A test has no process that
	// survives a kill, so it replaces this to stand for one.
	stopManaged func(context.Context, *process.ManagedProcess) error
	// stopProjectProcesses is stopManaged for every process of a project: the
	// process manager's StopByProjectPath, replaced by tests for the same reason.
	stopProjectProcesses func(ctx context.Context, projectPath string) ([]string, error)

	// publishStore is the durable, authoritative store for public walkthrough
	// shares + their token lifecycle (P6). Unlike every other daemon-side state
	// above (caches, rebuilt-from-config or evicted on session end), its on-disk
	// record IS the source of truth and outlives the session — the documented
	// daemon-architecture.md exception. Constructed in bootstrap(); nil (verbs
	// error) if the persisted store failed to load loud on boot.
	publishStore *publish.Store

	// feedbackStore is the durable public-plane feedback sink (P8): anonymous
	// viewer feedback rows, rate-limited and retention-bounded. Like publishStore
	// its on-disk record is the source of truth. Constructed in bootstrap(); nil
	// (public feedback POST returns 503, control read is empty) if it failed
	// to load loud on boot.
	feedbackStore *publish.FeedbackStore

	// feedbackHub fans project-scoped, counts-only feedback ARRIVAL events to the
	// owning project's dev/agent subscribers (P9). Always allocated.
	feedbackHub *FeedbackHub

	// publicHandler is the anonymous-viewer public plane (P7). Built in
	// bootstrap() over publishStore (token verifier) + the feedback arrival sink.
	// nil until bootstrap runs.
	publicHandler *proxy.PublicHandler

	// publicServer + publicAddr hold the dedicated public-plane HTTP listener
	// (only when config.PublicListenAddr is set). publicAddr is the bound address
	// (resolved after Listen, so an ephemeral :0 port is observable).
	publicServer *http.Server
	publicAddr   atomic.Pointer[string]

	// URL tracking for processes
	urlTracker *URLTracker

	// Readiness coordination for dependency-ordered autostart
	readySignaler *ReadySignaler

	// readinessWatchdogGrace bounds how long a proxy may sit gated on its
	// `wait-for` dependencies before the daemon surfaces a warning (Silent
	// Failure Prohibition). Set once at construction; tests override it on
	// their own instance to keep the watchdog deterministic. Zero falls back
	// to defaultReadinessWatchdogGrace.
	readinessWatchdogGrace time.Duration

	// pendingProcs tracks PROC RUN / PROC RUN-GROUP processes that are
	// waiting on declared `depends_on` dependencies before launching. The
	// tracker is the single surface that PROC STATUS / PROC LIST consult
	// to populate the `waiting_for` field while a process is gated. See
	// internal/daemon/proc_pending.go for the lifecycle contract.
	pendingProcs *PendingProcessTracker

	// Proxy event system
	proxyEvents chan ProxyEvent
	// fallbackCheckDelay is how long scheduleFallbackPortChecks waits after
	// autostart before emitting a FallbackPortCheck for a script-linked proxy
	// whose URL detection never fired. Production is always 30s (set in New);
	// this is an internal test seam so tests can exercise the scheduling path
	// without a 30s wait. Never expose in .agnt.kdl.
	fallbackCheckDelay time.Duration
	scriptProxies      map[string][]string // scriptID -> []proxyID
	proxyToScript      map[string]string   // proxyID -> scriptID (reverse index for suppression lookup)
	scriptProxyMu      sync.RWMutex

	// proxyEntries is the admin-surface shim for explicit proxies — proxies
	// started without a linked script (MCP tool path or standalone-proxy
	// autostart). The vendored script.Registry only tracks process-kind
	// entries, so without this shim explicit proxies never appear in
	// SCRIPT LIST and therefore never get a status-bar indicator. Entries
	// are keyed by (projectPath, proxyName) and merged into
	// hubHandleScriptList's response with kind="proxy". Cleanup of these
	// entries is T5 scope.
	proxyEntries *proxyEntryStore

	// healthTracker observes process state edges to drive proxy error
	// stream suppression during rebuild/restart windows. See
	// internal/daemon/health_tracker.go for the suppression contract.
	healthTracker *health.HealthTracker

	// outageClassifier wraps healthTracker with rebuild-vs-crash
	// classification. The proxy broadcast gate consults its
	// health.SuppressionMode() on every log entry. See
	// internal/daemon/outage_classifier.go for the rules.
	outageClassifier *health.OutageClassifier

	// holdBuffer holds transport / browser-JS errors during synthetic
	// transport outage and replays them on window expiry, dropping
	// transport-cascade noise that arrived during a successful recovery.
	// See internal/daemon/hold_buffer.go for semantics.
	//
	// atomic.Pointer because Stop swaps it out on shutdown while hub-handler
	// goroutines read it on every proxy log entry. It is installed once at
	// startup with built-in settings; no config replaces it. All
	// health.HoldBuffer methods are nil/closed-safe, so Load → call is lock-free
	// and correct even against a concurrent Swap+Stop.
	//
	// It is the default buffer: it serves proxies whose project has had no
	// alerts block applied. A project that has gets its own buffer in
	// projectHoldBuffers, so one project's outage-hold settings never govern
	// another project's proxies.
	holdBuffer atomic.Pointer[health.HoldBuffer]

	// projectHoldBuffers, projectTransport and projectRetention hold each
	// project's alerts settings once ApplyAlertsConfig has run for it, keyed by
	// normalized project path. Read on every proxy log entry (hold gate,
	// transport detector) and by the retention triggers; written by
	// ApplyAlertsConfig; retired with the project's last session
	// (retireProjectAlertsConfig). Not user-visible.
	projectHoldBuffers sync.Map // project path -> *health.HoldBuffer
	projectTransport   sync.Map // project path -> health.TransportConfig
	projectRetention   sync.Map // project path -> *config.RetentionConfig
	// holdSwapMu serializes ApplyAlertsConfig's compare-and-replace of a
	// buffer. Readers never take it.
	holdSwapMu sync.Mutex

	// alertPushConfigs stores effective alerts.push policy by normalized project
	// path. Pinger callbacks resolve their session's current project at delivery
	// time, preventing one project's latest config from leaking into another.
	alertPushConfigs sync.Map // normalized project path -> *config.PushConfig
	// typedAlertPolicies holds each project's filter for typed browser and HTTP
	// errors (typed_alerts.go), applied and retired with alertPushConfigs.
	typedAlertPolicies sync.Map // normalized project path -> typedAlertPolicy
	// incidentPTYInject is a test seam; nil uses sendMessageToOverlay.
	incidentPTYInject func(socketPath, line string) error
	// agentLoopBroadcast is a test seam; nil uses ProxyServer.BroadcastAgentLoop.
	agentLoopBroadcast func(p *proxy.ProxyServer, ev proxy.AgentLoopEvent) int
	// buildFailToasts holds the browser toast of a build failure that should
	// show as an incident card instead, keyed by incident fingerprint, until a
	// card carrying it reaches a page (toast dropped) or buildFailToastWait
	// passes without one (toast delivered). Read by the toast path only
	// (build_fail_toast.go); the toast it holds is user-visible.
	buildFailToasts sync.Map // fingerprint -> *heldBuildFailToast
	// buildFailToastWait overrides defaultBuildFailToastWait (tests).
	buildFailToastWait time.Duration
	// buildFailRetiring is a test seam: called for each process a retirement
	// trigger (clean load, clean-build line, PROC STOP) is about to retire,
	// after the trigger's time is fixed and before the retirement.
	buildFailRetiring func(processID string)

	// Update checker
	updateChecker *updater.UpdateChecker

	// Duplicate process scanner
	dupScanner *DuplicateScanner

	// Overlay endpoint (can be set dynamically)
	overlayEndpoint atomic.Pointer[string]

	// Pending two-phase autostarts (prompt mode)
	pendingAutostarts sync.Map // projectPath → *pendingAutostart

	// Pending session cleanups — deferred to allow reconnection to cancel them.
	// Key: session code, Value: *time.Timer (Stop cancels, fire runs cleanup).
	pendingCleanups sync.Map
	// sessionLifecycle serializes registration and retirement for the same
	// session code. Different session codes use independent gates.
	sessionLifecycle sessionLifecycleGates
	// projectLifecycle serializes the "is this the project's last session?"
	// decision and the retirement it leads to against every other end and
	// registration of the same project (keyed by normalized project path).
	// Taken after sessionLifecycle, never before it. See
	// models/races/session-end-race.kdl.
	projectLifecycle sessionLifecycleGates
	// resourceOps serializes the operations that stop and replace one process
	// ("proc:" + its registry key) or one proxy ("proxy:" + its id): restart,
	// stop and start. Each re-resolves the resource under its gate, so a
	// request that resolved it before another request replaced it acts on
	// what is registered now. See models/races/proc-restart-race.kdl and
	// proxy-restart-race.kdl.
	resourceOps sessionLifecycleGates
	// scriptProxyCreation serializes the two that create proxies for a script's
	// URLs: the event loop, and a config reload replaying the URLs it knows.
	// Both find no proxy and create it, and the second one's port is taken.
	scriptProxyCreation sync.Mutex
	// autostartAlertMu makes "not cancelled, so store the alerts" of an
	// autostart one step for the session end that cancels it and then clears
	// the project's alerts.
	autostartAlertMu sync.Mutex
	// admission orders every agnt command against the idle-exit decision
	// (idle_exit.go).
	admission commandAdmission
	// sessionControlConns records the connection that registered each classic
	// session (code -> *hub.Connection). SESSION ATTACH binds further
	// connections to the same code for scoping, and the hub reports every bound
	// connection's close; only the registering connection's close is a reason
	// to schedule cleanup. Written under the session lifecycle gate, retired in
	// finalizeSessionState. Not user-visible.
	sessionControlConns sync.Map

	// autostartManager coordinates at-most-one autostart run per project path.
	// Session registration delegates autostart to GetOrCreate so multiple
	// concurrent registrations for the same project share a single run.
	autostartManager *AutostartManager

	// Lifecycle
	ctx        context.Context
	cancel     context.CancelFunc
	wg         sync.WaitGroup
	started    time.Time
	shutdownMu sync.Mutex
	shutdown   bool
	// crawlsEnded refuses new crawl runs. It is set under shutdownMu, and a
	// SHUTDOWN command sets it before shutdown.
	crawlsEnded bool
}

// pidTrackerPathFor returns the PID-tracking file this daemon owns.
//
// The tracker records every managed process and its descendants, keyed by
// process ID. Every daemon used to share one file (AppName "devtool-mcp"), so
// two daemons on different sockets — two test daemons, or a user running a
// second daemon under AGNT_SOCKET — shared one keyspace. Process IDs are not
// globally unique ("client", "server", "dev"), so one daemon's cleanup reads the
// other's entry and kills a live process it does not own. That is what "process
// exited with code -1 during startup" was.
//
// A daemon on the default socket keeps the historical path, so an upgrade still
// finds the orphans a previous run left behind. Any other socket gets its own
// file beside it.
// PIDTrackerPath is where the daemon on socketPath records its own PID and
// managed processes; "" means the library default (the default socket). Doctor
// reads the same file when the daemon does not answer.
func PIDTrackerPath(socketPath string) string { return pidTrackerPathFor(socketPath) }

func pidTrackerPathFor(socketPath string) string {
	if !protocol.IsIsolatedSocket(socketPath) {
		return "" // library default: XDG state dir, AppName-derived
	}
	return isolatedSocketFile(socketPath, "pids")
}

// isShuttingDown reports whether Stop has begun. Used by ApplyAlertsConfig to
// avoid leaking a hold-buffer goroutine when it races daemon shutdown.
func (d *Daemon) isShuttingDown() bool {
	d.shutdownMu.Lock()
	defer d.shutdownMu.Unlock()
	return d.shutdown
}

// goTracked runs fn in a goroutine tracked by d.wg, unless shutdown has begun.
// It reports whether the goroutine was started.
//
// The Add must be atomic with the shutdown check. Stop sets d.shutdown under
// shutdownMu before it calls d.wg.Wait(), so taking the same lock means we
// either bail — Stop reaps the resources itself — or Add(1) strictly before
// Wait. An unguarded Add racing Wait is a WaitGroup misuse panic, and a
// goroutine that starts after Wait returns runs against managers Stop has
// already torn down.
func (d *Daemon) goTracked(fn func()) bool {
	d.shutdownMu.Lock()
	if d.shutdown {
		d.shutdownMu.Unlock()
		return false
	}
	d.wg.Add(1)
	d.shutdownMu.Unlock()

	go func() {
		defer d.wg.Done()
		fn()
	}()
	return true
}

// New creates a new daemon instance.
func New(config DaemonConfig) *Daemon {
	config.periods = config.periods.withDefaults(config.IdleExit)
	ctx, cancel := context.WithCancel(context.Background())

	// Create session registry with 60-second heartbeat timeout (agnt-specific)
	sessionRegistry := NewSessionRegistry(60 * time.Second)

	// Create scheduler state manager for per-project task persistence
	schedulerStateMgr := NewSchedulerStateManager()

	// Create scheduler
	scheduler := NewScheduler(DefaultSchedulerConfig(), sessionRegistry, schedulerStateMgr)

	// Create PID tracker for orphan cleanup
	pidTracker := process.NewFilePIDTracker(process.FilePIDTrackerConfig{
		AppName: "devtool-mcp",
		Path:    pidTrackerPathFor(config.SocketPath),
	})

	// Configure Hub with ProcessManager enabled
	procConfig := config.ProcessConfig
	procConfig.PIDTracker = pidTracker

	hubConfig := hub.Config{
		SocketPath:            config.SocketPath,
		SocketName:            "devtool-mcp", // Keep existing socket name
		MaxClients:            config.MaxClients,
		ReadTimeout:           config.ReadTimeout,
		WriteTimeout:          config.WriteTimeout,
		SocketCheckInterval:   config.periods.socketCheck,
		EnableProcessMgmt:     true,
		EnableProcessCommands: true,
		ProcessConfig:         procConfig,
		Version:               Version,
	}

	h := hub.New(hubConfig)
	eventHub := NewEventHub()

	incBus := incident.NewMPSCBus(nil)

	d := &Daemon{
		config:             config,
		hub:                h,
		proxym:             proxy.NewProxyManager(),
		tunnelm:            tunnel.NewManager(),
		browserm:           browser.NewManager(),
		sessionm:           chromedp.NewSessionManager(),
		storem:             store.NewStoreManager(),
		alertStore:         NewProcessAlertStore(500),
		processExitInfo:    newProcessExitInfoStore(defaultExitInfoRetention),
		startupErrorStore:  NewStartupLogStore(100),
		eventHub:           eventHub,
		incidentBus:        incBus,
		swallowDetector:    incident.NewSwallowDetector(2 * time.Second),
		hookRing:           newHookRingBuffer(hookRingCapacity),
		scriptRegistry:     script.NewRegistry(),
		feedbackHub:        NewFeedbackHub(eventHub),
		sessionRegistry:    sessionRegistry,
		sessionHosts:       sessionhost.NewRegistry(),
		scheduler:          scheduler,
		schedulerStateMgr:  schedulerStateMgr,
		pidTracker:         pidTracker,
		proxyEvents:        make(chan ProxyEvent, 10), // Buffer 10 events
		fallbackCheckDelay: 30 * time.Second,
		scriptProxies:      make(map[string][]string),
		proxyToScript:      make(map[string]string),
		proxyEntries:       newProxyEntryStore(),
		ctx:                ctx,
		cancel:             cancel,
	}
	d.stopManaged = d.stopPolitely
	d.stopProjectProcesses = func(ctx context.Context, projectPath string) ([]string, error) {
		return d.hub.ProcessManager().StopByProjectPath(ctx, projectPath)
	}
	d.crawlResetWindow = defaultCrawlResetWindow
	incBus.SetTypedFilter(d.mayTypeIncident)

	// Wire proxy manager into EventHub so crash alerts are broadcast to
	// connected browser overlays as toast notifications.
	d.eventHub.SetProxyBroadcaster(newProxyManagerBroadcaster(d.proxym))
	d.eventHub.AddAgentNoticeSink(sessionHostAgentNoticeSink{registry: d.sessionHosts})
	d.wireBrowserExitReports()

	// A scheduled task whose state file cannot be written is alive in memory
	// but will not survive a restart; say so in the project's startup log.
	schedulerStateMgr.SetWriteErrorHandler(func(projectPath string, err error) {
		d.startupLog(projectPath).Error("", "scheduled_task_persist_failed",
			fmt.Sprintf("failed to save scheduled tasks (they will not survive a daemon restart): %v", err))
	})

	// A scheduled message dropped after its retries are exhausted would
	// otherwise vanish; tell the project's startup log.
	d.scheduler.SetTaskFailedHandler(func(task *ScheduledTask, errMsg string) {
		if task.Status() == TaskStatusUnconfirmed {
			d.logUnconfirmedTask(task)
			return
		}
		d.startupLog(task.ProjectPath).Error("", "scheduled_task_failed",
			fmt.Sprintf("scheduled message %s for session %s was dropped after %d failed deliveries: %s", task.ID, task.SessionCode, task.Attempts(), errMsg))
	})

	// health.HealthTracker is initialised after the struct so it can capture `d`
	// in its lookup closures. Its emitDiagnostic routes back through the
	// EventHub directly so suppression markers always bypass the gate.
	d.healthTracker = health.NewHealthTracker(
		func(processID string) (*process.ManagedProcess, error) {
			return d.hub.ProcessManager().Get(processID)
		},
		func(entry proxy.LogEntry, proxyID string) {
			if d.eventHub == nil {
				return
			}
			d.eventHub.BroadcastLogEntry(entry, proxyID)
		},
	)

	// health.HoldBuffer suppresses transport-cascade noise during synthetic
	// transport outages. The emit callback fans replays through both the
	// EventHub (legacy stream sinks) and the incident bus (get_incidents).
	// Construction uses default config until the per-project AgntConfig is
	// loaded; ApplyAlertsConfig replaces it on session connect.
	d.holdBuffer.Store(health.NewOwnedHoldBuffer(nil, d.fireHoldEmitForOwner))
	d.healthTracker.SetTransportConfig(health.DefaultTransportConfig)
	d.healthTracker.SetTransportConfigResolver(d.transportConfigForProxy)

	// Wire transport-recovery callback so health.HealthTracker exits to the buffer
	// flush path on every recovery signal. The proxy's entries may sit in its
	// project's buffer or, if they were held before that project's config was
	// applied, in the default one; a buffer holding nothing for the proxy
	// ignores the signal.
	d.healthTracker.SetOnTransportRecovery(func(proxyID string) {
		d.eachHoldBuffer(func(hb *health.HoldBuffer) { hb.OnRecovery(proxyID) })
	})

	// health.OutageClassifier extends health.HealthTracker with rebuild/crash
	// classification. It needs the same process lookup, an emitter for
	// long-rebuild heartbeats and the expired-rebuild warning, and a
	// reverse lookup from processID → proxyID so heartbeat diagnostics
	// can be addressed to the right proxy.
	d.outageClassifier = health.NewOutageClassifier(
		d.healthTracker,
		func(processID string) (*process.ManagedProcess, error) {
			return d.hub.ProcessManager().Get(processID)
		},
		func(entry proxy.LogEntry, proxyID string) {
			if d.eventHub == nil {
				return
			}
			d.eventHub.BroadcastLogEntry(entry, proxyID)
		},
		func(processID string) string {
			proxies := d.getProxiesForScript(processID)
			if len(proxies) == 0 {
				return ""
			}
			return proxies[0]
		},
	)

	// alertScanner(s) scan daemon-managed process output (proc run) for error
	// patterns and route matches into alertStore + eventHub — the same
	// surfaces get_incidents and agnt monitor query. There is one scanner PER
	// PROJECT (not one daemon-wide): a project's .agnt.kdl `alerts` block
	// (enabled/patterns/disable/batch-window/dedupe-window) previously had no
	// consumer here — only the PTY-side scanner in cmd/agnt/pty_common.go
	// applied it — so every project silently shared one hardcoded-default
	// scanner. Construction is therefore deferred to alertScannerFor
	// (config isn't resolvable yet at New() time, before any project is
	// known); see that method and buildProjectAlertScanner below.

	// Autostart manager fans every progress event out to the alert hub so
	// that monitor/MCP watch subscribers see real-time autostart phases.
	// The closure captures `d` lazily; eventHub is set on the line above
	// via the struct literal so it is safe to dereference inside the
	// callback.
	d.autostartManager = NewAutostartManagerWithBroadcast(func(projectPath string, ev AutostartProgress) {
		d.broadcastAutostartProgress(projectPath, ev)
	})

	// Wire script registry into ProcessManager for automatic lifecycle updates
	h.ProcessManager().SetScriptRegistry(d.scriptRegistry)

	// Initialize process auto-restarter
	d.autoRestarter = NewProcessAutoRestarter(d)

	// Initialize ready signaler for dependency-ordered autostart
	d.readySignaler = NewReadySignaler()
	d.readinessWatchdogGrace = defaultReadinessWatchdogGrace

	// Initialize pending-process tracker for PROC RUN dep-gated launches.
	d.pendingProcs = NewPendingProcessTracker()

	// Create URLTracker with callbacks to emit proxy events
	// Access ProcessManager through Hub
	urlTracker := NewURLTracker(h.ProcessManager(), URLTrackerConfig{ScanInterval: config.periods.urlScan})
	urlTracker.onMatcherError = func(processID, message string) {
		d.daemonStartupLog("warning", "url_matcher_invalid", message)
	}
	urlTracker.onURLDetected = func(proc *process.ManagedProcess, url string) {
		processID := proc.ID
		if !d.isRegisteredProcess(proc) {
			debug.Log("daemon", "Ignoring URL %s of an ended run of %s", url, processID)
			return
		}
		// Signal readiness for dependency ordering
		d.readySignaler.SignalReady(processID)

		// Send event to proxy event handler (non-blocking send)
		select {
		case d.proxyEvents <- ProxyEvent{
			Type:     URLDetected,
			ScriptID: processID,
			URL:      url,
			Path:     proc.ProjectPath,
			process:  proc,
		}:
		default:
			debug.Warn("daemon", "Proxy event channel full, dropping URL detection event for %s: %s", processID, url)
			if d.startupErrorStore != nil {
				d.recordStartupEntry(processID, stripProcessPrefix(processID), "warning", "proxy_event_dropped",
					fmt.Sprintf("proxy event channel full: URL %s detected but event dropped — proxy may not be created", url), 0)
			}
		}
	}
	urlTracker.onProcessStopped = func(processID string) {
		// Send script stopped event (non-blocking send)
		select {
		case d.proxyEvents <- ProxyEvent{
			Type:     ScriptStopped,
			ScriptID: processID,
		}:
		default:
			debug.Warn("daemon", "Proxy event channel full, dropping process stopped event for %s", processID)
			if d.startupErrorStore != nil {
				d.recordStartupEntry(processID, stripProcessPrefix(processID), "warning", "proxy_event_dropped",
					fmt.Sprintf("proxy event channel full: script stopped event dropped for %s — proxies may not be cleaned up", processID), 0)
			}
		}
	}
	urlTracker.onProcessFirstSeen = func(processID string) {
		// Load URL matchers from config when a process is first detected
		d.LoadURLMatchersForProcess(processID)
	}
	d.urlTracker = urlTracker

	// Initialize state manager if persistence is enabled
	if config.EnableStatePersistence {
		d.stateMgr = NewStateManager(StateManagerConfig{
			StatePath: config.StatePath,
			AutoLoad:  true,
		})
		if err := d.stateMgr.LoadError(); err != nil {
			d.daemonStartupLog("warning", "state_load_failed",
				fmt.Sprintf("persisted daemon state was unreadable and was not restored (proxies from the last run will not be re-created): %v", err))
		}
	}

	// Set initial overlay endpoint from config or persisted state
	if config.OverlayEndpoint != "" {
		d.overlayEndpoint.Store(&config.OverlayEndpoint)
	} else if d.stateMgr != nil {
		if endpoint := d.stateMgr.GetOverlayEndpoint(); endpoint != "" {
			d.overlayEndpoint.Store(&endpoint)
		}
	}

	// Initialize update checker if enabled
	if config.EnableUpdateCheck {
		updateConfig := updater.Config{
			CurrentVersion: Version,
			CheckInterval:  config.UpdateCheckInterval,
			GitHubRepo:     updater.DefaultGitHubRepo,
			Enabled:        true,
		}
		d.updateChecker = updater.NewUpdateChecker(updateConfig)
	}

	// Initialize duplicate process scanner
	d.dupScanner = NewDuplicateScanner(d)

	return d
}

// registerCommands registers agnt-specific commands with the Hub.
// This delegates to registerAgntCommands() in hub_run.go.
func (d *Daemon) registerCommands() error {
	return d.registerAgntCommands()
}

// bootstrap performs the minimum wiring shared by Start() and NewForTest():
// registers commands, wires hub session cleanup, starts the hub socket,
// and kicks off the scheduler, URL tracker, proxy event loop, and hook
// drain goroutine. It deliberately excludes orphan scans, port cleanup,
// proxy restoration, and the update checker — those belong to the
// production Start() path only.
//
// The split exists so tests can spin up a live daemon in <100ms without
// walking /proc, touching persisted state, or issuing kill(2) syscalls.
// Production byte-for-byte behavior lives in Start(); bootstrap() is
// called from both paths to keep them in sync. See the "Test startup
// contract" section of .claude/rules/daemon-architecture.md.
func (d *Daemon) bootstrap() error {
	// Before anything is launched, here or by a client.
	if err := shims.DropFromProcessPATH(); err != nil {
		return fmt.Errorf("remove shim directories from PATH: %w", err)
	}

	d.daemonStartupLog("info", "daemon_starting", "daemon bootstrap starting")

	// Open the durable publish-share store. A corrupt/unreadable persisted store
	// fails loud (Silent Failure Prohibition): we surface a visible startup error
	// and leave publishStore nil so publish verbs error out — we never silently
	// serve an empty store past a corruption. See publishstore + spec §8 / INV-8.
	publishDir := d.config.PublishDir
	if publishDir == "" {
		publishDir = DefaultPublishDir()
	}
	if store, err := publish.New(publishDir, nil); err != nil {
		d.daemonStartupLog("error", "publish_store_load_failed",
			fmt.Sprintf("publish store failed to load (shares unavailable until resolved): %v", err))
	} else {
		d.publishStore = store
		d.daemonStartupLog("info", "publish_store_loaded", "publish store loaded")
		// A stored share the store loaded but will not serve is not a load
		// failure — its siblings work — so nothing above reports it. Say so
		// here, per share, where the agent and the session log can see it.
		d.logQuarantinedShares(store.Quarantined())
	}

	// Build the public plane: the durable feedback store, the P7 public handler
	// over the publish-store token verifier + the arrival-emitting feedback sink,
	// and (when configured) the dedicated public listener. This is the P9 wiring
	// that P7/P8 deferred — before it, the public plane was never mounted.
	d.buildPublicPlane()

	// Register agnt-specific commands with Hub before starting.
	if err := d.registerCommands(); err != nil {
		d.daemonStartupLog("error", "daemon_register_commands_failed", fmt.Sprintf("register commands: %v", err))
		return fmt.Errorf("register commands: %w", err)
	}
	d.daemonStartupLog("info", "daemon_commands_registered", "daemon hub commands registered")

	// Register session cleanup callback with Hub
	// Uses deferred cleanup so daemonclient.ResilientClient reconnects don't kill processes.
	d.hub.SetSessionCleanup(d.onSessionConnectionClosed)
	d.hub.SetOnSocketRestored(d.onSocketRestored)
	d.daemonStartupLog("info", "daemon_session_cleanup_registered", "daemon session cleanup callback registered")

	// Start the Hub (handles socket creation, accept loop, client management)
	d.daemonStartupLog("info", "hub_starting", fmt.Sprintf("starting daemon hub on %s", d.config.SocketPath))
	if err := d.hub.Start(); err != nil {
		debug.Error("daemon", "failed to start hub: %v", err)
		d.daemonStartupLog("error", "hub_start_failed", fmt.Sprintf("failed to start hub: %v", err))
		return fmt.Errorf("failed to start hub: %w", err)
	}
	d.started = time.Now()
	d.daemonStartupLog("info", "hub_started", fmt.Sprintf("daemon hub listening on %s", d.config.SocketPath))

	// Bind the public listener only once this daemon owns the control socket.
	// Autostart races are normal: a daemon that loses hub.Start (ErrDaemonRunning)
	// used to have already taken AGNT_PUBLIC_ADDR, leaving the winner without a
	// public plane for its whole lifetime.
	d.startPublicListener()

	// Start the scheduler for scheduled message delivery. A start failure
	// leaves scheduled-message delivery silently disabled, so surface it
	// through the startup error store (debug.Log alone only reaches the
	// debug file — see Silent Failure Prohibition in daemon-architecture.md).
	if err := d.scheduler.Start(d.ctx); err != nil {
		debug.Log("daemon", "failed to start scheduler: %v", err)
		d.daemonStartupLog("error", "scheduler_start_failed",
			fmt.Sprintf("failed to start scheduler: %v", err))
	} else {
		d.daemonStartupLog("info", "scheduler_started", "scheduler started")
	}

	// Start URL tracker for process URL detection
	d.urlTracker.Start(d.ctx)
	d.daemonStartupLog("info", "url_tracker_started", "URL tracker started")

	// Start proxy event handler for event-driven proxy creation
	// The three loops start through goTracked so a Stop racing bootstrap cannot
	// Add after Wait. A refused start is logged, never silent.
	if d.goTracked(d.handleProxyEvents) {
		d.daemonStartupLog("info", "proxy_event_loop_started", "proxy event loop started")
	} else {
		d.daemonStartupLog("warning", "proxy_event_loop_skipped", "proxy event loop not started: daemon is shutting down")
	}

	// Start the hook event drain goroutine. It pops events from the
	// hookRing (pushed by the HOOK verb handler on each `agnt hook`
	// RPC) and fans them out through the eventHub to any registered
	// HookEventSinks. Exits when d.ctx is cancelled.
	if d.goTracked(func() { d.drainHooks(d.ctx) }) {
		d.daemonStartupLog("info", "hook_drain_started", "hook event drain started")
	} else {
		d.daemonStartupLog("warning", "hook_drain_skipped", "hook event drain not started: daemon is shutting down")
	}

	// Mark sessions whose heartbeats stopped as disconnected. Without this
	// sweep the heartbeat timeout was never applied: every registered session
	// stayed "active" for as long as it sat in the registry. Exits when d.ctx
	// is cancelled.
	if !d.goTracked(func() { d.runHeartbeatSweep(d.ctx, d.sessionRegistry.HeartbeatTimeout()/4) }) {
		d.daemonStartupLog("warning", "heartbeat_sweep_skipped", "heartbeat sweep not started: daemon is shutting down")
	}

	return nil
}

// publishShareQuarantinedEvent is the startup-log event type for a stored share
// the publish store refuses to serve.
const publishShareQuarantinedEvent = "publish_share_quarantined"

// quarantinedShareLogName is the startup-log name a quarantined share's entry
// is recorded under, so each share has one entry that can be found again.
func quarantinedShareLogName(shareID string) string {
	return "publish-share-" + shareID
}

// logQuarantinedShares writes one error-level startup-log entry per share the
// publish store quarantined (publish.Store.Quarantined): the share id, its
// title, the reason it may not be served, and the record file. The entry is
// stamped with the share's project, so that project's startup_log shows it; a
// share with no project path is recorded daemon-wide.
//
// A share that already has its entry in the log is skipped, so calling this at
// boot and again when the project's session registers does not repeat it.
func (d *Daemon) logQuarantinedShares(shares []publish.QuarantinedShare) {
	if d.startupErrorStore == nil {
		return
	}
	for _, q := range shares {
		name := quarantinedShareLogName(q.ID)
		projectPath := normalizePath(q.ProjectPath)
		processID := makeProcessID(projectPath, name)
		already := false
		for _, e := range d.startupErrorStore.Query(StartupLogFilter{ProcessID: processID, Level: "error"}) {
			if e.EventType == publishShareQuarantinedEvent {
				already = true
				break
			}
		}
		if already {
			continue
		}
		title := q.Title
		if title == "" {
			title = "(untitled)"
		}
		msg := fmt.Sprintf("published share %s (%q) is quarantined and is NOT being served: %s. Other shares are unaffected. To clear it, revoke share %s, or delete its record file: %s",
			q.ID, title, q.Reason, q.ID, q.RecordPath)
		if q.SourceFile != "" {
			msg += fmt.Sprintf(" (source file: %s)", q.SourceFile)
		}
		d.startupLog(projectPath).Error(name, publishShareQuarantinedEvent, msg)
		debug.Error("daemon", "%s", msg)
	}
}

// logQuarantinedSharesForProject repeats the report for one project's shares.
// The project's startup log is cleared when its last session leaves, and the
// boot-time entry goes with it; a session that registers afterwards must still
// be told.
func (d *Daemon) logQuarantinedSharesForProject(projectPath string) {
	if d.publishStore == nil || projectPath == "" {
		return
	}
	var mine []publish.QuarantinedShare
	for _, q := range d.publishStore.Quarantined() {
		if normalizePath(q.ProjectPath) == normalizePath(projectPath) {
			mine = append(mine, q)
		}
	}
	d.logQuarantinedShares(mine)
}

// runHeartbeatSweep calls SessionRegistry.CheckHeartbeats every interval until
// ctx ends. The sweep only flips status (and drops the investigation record,
// see markDisconnectedIfStale); it never tears a session down — a later
// heartbeat or re-register revives it.
func (d *Daemon) runHeartbeatSweep(ctx context.Context, interval time.Duration) {
	if interval <= 0 {
		interval = 15 * time.Second
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			d.sessionRegistry.CheckHeartbeats()
		}
	}
}

// onSessionConnectionClosed is the hub's callback for the close of any
// connection bound to a session code. Both SESSION REGISTER and SESSION ATTACH
// bind one, so an MCP connection that attached for scoping reports here too
// when it goes away. Only the loss of the connection that registered the
// session says anything about the session itself; the close of an attached
// connection while that one is still open is ignored.
//
// A session with no recorded control connection keeps the old behaviour:
// every bound connection's close schedules the deferred cleanup.
func (d *Daemon) onSessionConnectionClosed(sessionCode string) {
	if v, ok := d.sessionControlConns.Load(sessionCode); ok {
		if control, ok := v.(*hub.Connection); ok && !control.IsClosed() {
			debug.Log("daemon", "session %s: an attached connection closed; control connection is still open, no cleanup scheduled", sessionCode)
			return
		}
	}
	d.CleanupSessionResourcesDeferred(sessionCode)
}

// Start starts the daemon and begins accepting connections.
func (d *Daemon) Start() error {
	d.shutdownMu.Lock()
	if d.shutdown {
		d.shutdownMu.Unlock()
		debug.Log("daemon", "Start() called but daemon already shutdown")
		return errors.New("daemon already shutdown")
	}
	d.shutdownMu.Unlock()

	// Setup file-based logging for debugging (captures output even when daemon runs detached)
	if !d.config.Private {
		setupDebugLogging()
	}

	// A daemon started from a script of another daemon has that script's launch.
	// Nothing this one starts may pass for it, whichever way it is started.
	_ = os.Unsetenv(serviceMocksVar)

	// Before bootstrap: output and proxy callbacks read d.mem, so it must be set
	// before anything can start producing output.
	d.startMemoryGovernor()

	// PROXY commands wait for the restore below: the hub accepts connections
	// in bootstrap, and a client reconnecting before its proxy is back would
	// read it as lost.
	d.restoreDone = make(chan struct{})

	// Shared wiring: commands, hub, scheduler, URL tracker, proxy events, hook drain.
	if err := d.bootstrap(); err != nil {
		return err
	}

	// Hand off from a pre-0.13.32 daemon still listening on the old socket path.
	d.migrateLegacySocket()

	// Clean up orphaned processes from previous crash.
	// Note: port-based cleanup happens lazily in preflightPortCleanup when
	// scripts are started via StartScript/RunAutostart, not at daemon startup.
	d.cleanupOrphans()

	// Clean up orphaned port bindings from persisted proxy state.
	// This handles the race where orphaned processes were killed above but
	// child/zombie processes still hold the ports.
	d.startupPortCleanup(d.ctx)

	// Scan /proc for orphaned POSIX process groups whose leader PID is
	// dead but whose members are still running. These are leftovers from
	// a daemon crash mid-session: the session-pgid tracker from Slice A
	// was in memory, so it could not fire. No project path is known yet
	// at daemon startup, so this pass runs with the default (enabled) and
	// an empty knownProjects set — it can reap only pgids whose ownership
	// evidence needs no project match. The daemon is never "reinvoked"
	// with a projectPath later: instead, RunAutostartAsync
	// (daemon_autostart.go) runs a second, project-scoped scan — deduped to
	// once per project — the first time it loads that project's real
	// .agnt.kdl, which is the actual point session.orphan-pgid-scan's
	// per-project opt-out takes effect.
	d.startupOrphanPGIDScan("")

	// Restore proxies from persisted state
	d.restoreProxies()

	// Reconcile the shim manifest: drop entries whose bin dir vanished
	// while the daemon was down, reset session lists (no session survives
	// a daemon restart), and respawn the external cleanup watcher.
	d.sweepShimManifest()

	// Start update checker if enabled
	if d.updateChecker != nil {
		d.updateChecker.Start()
	}

	if after := d.config.IdleExit; after > 0 {
		d.goTracked(func() { d.watchIdle(after, d.config.periods.idleCheck) })
	}

	return nil
}

// Info returns daemon information.
func (d *Daemon) Info() protocol.DaemonInfo {
	info := protocol.DaemonInfo{
		Version:     Version,
		BuildTime:   BuildTime,
		GitCommit:   GitCommit,
		SocketPath:  d.hub.SocketPath(),
		Uptime:      time.Since(d.started),
		ClientCount: d.hub.ClientCount(),
		ProcessInfo: protocol.ProcessInfo{
			Active:       d.hub.ProcessManager().ActiveCount(),
			TotalStarted: d.hub.ProcessManager().TotalStarted(),
			TotalFailed:  d.hub.ProcessManager().TotalFailed(),
		},
		ProxyInfo: protocol.ProxyInfo{
			Active:       d.proxym.ActiveCount(),
			TotalStarted: d.proxym.TotalStarted(),
		},
		TunnelInfo: protocol.TunnelInfo{
			Active: int64(d.tunnelm.ActiveCount()),
		},
		BrowserInfo: protocol.BrowserInfo{
			Active:       int64(d.browserm.ActiveCount()),
			TotalStarted: d.browserm.TotalStarted(),
		},
		SessionInfo:   d.sessionRegistry.Info(),
		SchedulerInfo: d.scheduler.Info(),
	}

	// Include update info if update checker is enabled
	if d.updateChecker != nil {
		updateInfo := d.updateChecker.GetUpdateInfo()
		info.UpdateInfo = &updateInfo
	}

	return info
}

// ProcessManager returns the process manager.
func (d *Daemon) ProcessManager() *process.ProcessManager {
	return d.hub.ProcessManager()
}

// ProxyManager returns the proxy manager.
func (d *Daemon) ProxyManager() *proxy.ProxyManager {
	return d.proxym
}

// TunnelManager returns the tunnel manager.
func (d *Daemon) TunnelManager() *tunnel.Manager {
	return d.tunnelm
}

// BrowserManager returns the browser manager.
func (d *Daemon) BrowserManager() *browser.Manager {
	return d.browserm
}

// SessionManager returns the chromedp session manager.
func (d *Daemon) SessionManager() *chromedp.SessionManager {
	return d.sessionm
}

// AutoRestarter returns the process auto-restart manager.
func (d *Daemon) AutoRestarter() *ProcessAutoRestarter {
	return d.autoRestarter
}

// alertScannerFor returns the process-output AlertScanner for projectPath,
// building it on first use from that project's .agnt.kdl `alerts` block.
// One scanner per project (not one daemon-wide): projects can set
// conflicting alerts.enabled/patterns/disable/batch-window/dedupe-window, and
// a shared scanner cannot honor both. Guarded by alertScannerMu rather than
// sync.Map's own LoadOrStore so two racing first-lines for the same project
// build exactly one scanner (LoadOrStore would still construct-then-discard
// the loser, which double-starts the scanner's goroutine-on-first-alert
// lazily — harmless today but wasteful and worth avoiding).
func (d *Daemon) alertScannerFor(projectPath string) *overlay.AlertScanner {
	projectPath = normalizePath(projectPath)
	if v, ok := d.alertScanners.Load(projectPath); ok {
		return v.(*overlay.AlertScanner)
	}
	d.alertScannerMu.Lock()
	defer d.alertScannerMu.Unlock()
	if v, ok := d.alertScanners.Load(projectPath); ok {
		return v.(*overlay.AlertScanner)
	}
	scanner := d.buildProjectAlertScanner(projectPath)
	d.alertScanners.Store(projectPath, scanner)
	return scanner
}

// retireAlertScanner drops a project's cached scanner so the next output line
// rebuilds it from the current `.agnt.kdl`. Stop flushes the old scanner's
// pending batch, and can block on PTY-bound delivery, so it runs off the
// caller's path (StopAsync); the swap itself is immediate, and the old scanner
// takes no line from the moment it is retired. Only a line already past the
// guard when it is retired is still scanned — one in-flight line per process.
func (d *Daemon) retireAlertScanner(projectPath string) {
	d.alertScannerMu.Lock()
	old, ok := d.alertScanners.LoadAndDelete(normalizePath(projectPath))
	d.alertScannerMu.Unlock()
	if ok {
		old.(*overlay.AlertScanner).StopAsync()
	}
}

// buildProjectAlertScanner constructs the process-output AlertScanner for one
// project, applying its .agnt.kdl `alerts` block via the same
// overlay.AlertScannerConfigFromAlerts builder the PTY-side scanner uses
// (cmd/agnt/pty_common.go::setupAlertScanner) so the two paths cannot drift.
// A config load failure or a disabled scanner still return a working (if
// unconfigured / permanently-disabled) scanner rather than nil — callers
// (startScriptWithRetry) always have a scanner to feed lines into; SetEnabled
// governs whether it emits.
func (d *Daemon) buildProjectAlertScanner(projectPath string) *overlay.AlertScanner {
	cfg, err := config.LoadAgntConfig(projectPath)
	if err != nil {
		debug.Warn("daemon", "alerts: failed to load config for %q, using defaults: %v", projectPath, err)
		d.recordStartupEntry("", "", "warning", "alert_config_load_failed",
			fmt.Sprintf("project %q alert scanner using defaults: .agnt.kdl failed to load: %v", projectPath, err), 0)
	}

	scannerCfg := overlay.AlertScannerConfig{
		BatchWindow: d.config.periods.alertBatch,
		OnAlert: func(batch *overlay.AlertBatch) {
			ts := time.Now()
			// A build failure shown as an incident card on the project's
			// page is not toasted too: the toast would repeat it, with
			// restart advice that is wrong for a build error.
			rest := make([]*overlay.AlertMatch, 0, len(batch.Matches))
			for i := range batch.Matches {
				if !d.ingestProcessAlert(batch.Matches[i], ts) {
					rest = append(rest, batch.Matches[i])
				}
			}
			toast := batch
			if len(rest) != len(batch.Matches) {
				toast = &overlay.AlertBatch{Matches: rest, ScriptID: batch.ScriptID, Suppressed: batch.Suppressed}
			}
			formatted := toast.Format()
			if formatted != "" {
				d.eventHub.Deliver(string(toast.MaxSeverity()), formatted)
			}
		},
	}

	var alertsCfg *config.AlertsConfig
	if cfg != nil {
		alertsCfg = cfg.Alerts
	}
	if alertsCfg != nil {
		fromCfg := overlay.AlertScannerConfigFromAlerts(alertsCfg, func(patternID, reason string) {
			debug.Warn("daemon", "alerts: project %q custom pattern %q: %s", projectPath, patternID, reason)
			d.recordStartupEntry("", "", "warning", "alert_pattern_invalid",
				fmt.Sprintf("project %q custom alert pattern %q: %s", projectPath, patternID, reason), 0)
		})
		if fromCfg.BatchWindow > 0 {
			scannerCfg.BatchWindow = fromCfg.BatchWindow
		}
		scannerCfg.DedupeWindow = fromCfg.DedupeWindow
		scannerCfg.DisabledIDs = fromCfg.DisabledIDs
		scannerCfg.Patterns = fromCfg.Patterns
	}

	scanner := overlay.NewAlertScanner(scannerCfg)
	if alertsCfg != nil && !alertsCfg.IsEnabled() {
		scanner.SetEnabled(false)
	}
	return scanner
}

// ingestProcessAlert routes a single AlertScanner match to every agent-facing
// surface: the alertStore (overlay + proc snapshot) AND the incident bus
// (get_incidents). Before this, process alerts reached only alertStore + the
// browser toast (EventHub.Deliver), so process errors appeared as toasts but
// never entered registered session inboxes.
// fallbackTS is used when the match carries no timestamp. It reports whether
// the match was published as a build failure that the project's pages show as
// an incident card (the caller then leaves it out of the browser toast).
func (d *Daemon) ingestProcessAlert(m *overlay.AlertMatch, fallbackTS time.Time) bool {
	mts := m.Timestamp
	if mts.IsZero() {
		mts = fallbackTS
	}
	// An error the security probe caused is evidence on its report, not an
	// alert or incident (secaudit_attribution.go). Rebuild lines are health
	// signals and are never attributed.
	probeReq := ""
	if incident.AlertMatchIsIncident(m) && m.ScriptID != "" {
		switch outcome, req := d.attributeToProbe(m.ScriptID, "output", m.Line, mts); outcome {
		case probeCaused:
			return true
		case probeAmbiguous:
			probeReq = req
		}
	}
	// Stamp the owning project path at ingest so the session-scope chokepoint
	// can filter alerts by project. The scanner only fires for daemon-managed
	// processes, so the script ID resolves to a managed process whose
	// ProjectPath is the source of truth. Fail loud (not silent empty) when it
	// can't be resolved.
	projectPath := ""
	if m.ScriptID != "" {
		if proc, err := d.hub.ProcessManager().Get(m.ScriptID); err == nil {
			projectPath = proc.ProjectPath
		}
		if projectPath == "" {
			debug.Warn("daemon", "alert ingest: unresolved project path for script %q; storing alert unscoped", m.ScriptID)
		}
	}
	d.alertStore.Add(&AlertEntry{
		PatternID:   m.Pattern.ID,
		Severity:    string(m.Pattern.Severity),
		Category:    m.Pattern.Category,
		Description: m.Pattern.Description,
		Line:        m.Line,
		ScriptID:    m.ScriptID,
		ProjectPath: projectPath,
		Timestamp:   mts,
	})
	if m.Pattern.Category == "rebuild" && m.ScriptID != "" {
		d.healthTracker.RecordRebuildSignal(m.ScriptID)
	}
	// Retention trigger 1: a clean build retires the process's stale errors
	// (timestamp-bounded at the success line; see retention.go).
	d.maybeRetireOnBuildSuccess(m.Pattern.ID, m.ScriptID, m.Line, mts)
	// Mirror into the always-active incident pipeline. The bus is a no-op when no
	// session inbox is registered, so this is safe to call unconditionally — it
	// matches the dual-write pattern fireToIncidentBus uses for proxy signals.
	if d.incidentBus != nil {
		return d.ingestProcessIncident(m, probeReq)
	}
	return false
}

// ingestProcessIncident publishes a scanner match to the incident bus and
// reports whether it was a build failure the project's pages show as a card.
func (d *Daemon) ingestProcessIncident(m *overlay.AlertMatch, probeReq string) bool {
	// Rebuild-lifecycle lines (build succeeded, rebuilding, page reload) are
	// health/retention signals handled by the caller, not incidents.
	if !incident.AlertMatchIsIncident(m) {
		return false
	}
	ev := incident.FromAlertMatch(m, m.ScriptID)
	if probeReq != "" {
		ev.Summary = probeLabel(ev.Summary, probeReq)
	}
	owner, _ := m.LifetimeToken.(*health.ResourceOwner)
	if !d.stampIncidentOwner(&ev, &d.incidentProcessOwner, m.ScriptID, owner) {
		return false
	}
	// A build failure is tracked so the project's pages show it as a card
	// and learn when it is retired (build_fail_cards.go).
	project := d.projectOfProcess(m.ScriptID)
	d.noteBuildFail(&ev, project)
	// Its toast is held, not dropped: only a card that reaches a page drops
	// it (build_fail_toast.go). Held before Publish so a prompt ping cannot
	// card it first.
	carded := ev.Source == incident.SourceBuildFail && len(d.projectProxies(project)) > 0
	if carded {
		d.holdBuildFailToast(ev.Fingerprint, m)
	}
	d.incidentBus.Publish(ev)
	return carded
}

// AlertStore returns the process alert store.
func (d *Daemon) AlertStore() *ProcessAlertStore {
	return d.alertStore
}

// EventHub returns the alert hub for event routing.
func (d *Daemon) EventHub() *EventHub {
	return d.eventHub
}

// IncidentBus returns the incident event bus.
func (d *Daemon) IncidentBus() *incident.MPSCBus {
	return d.incidentBus
}

// ApplyAlertsConfig pushes the alerts block from a project's AgntConfig
// into the daemon's runtime alert subsystems: the health.HoldBuffer's per-proxy
// hold window and cascade patterns, the health.HealthTracker's transport
// outage thresholds, and the error-retention gates. Each project keeps its own
// settings: they govern only proxies and processes of that project. Anything
// without an applied block uses the built-in defaults installed at startup,
// which no config changes; projectPath is normalized, so "" names the current
// directory's project, not the defaults. Safe to call multiple times — the
// latest values for a project win. A nil cfg restores defaults.
func (d *Daemon) ApplyAlertsConfig(projectPath string, cfg *config.AlertsConfig) {
	if d == nil {
		return
	}

	var holdCfg *config.OutageHoldConfig
	var pushCfg *config.PushConfig
	if cfg != nil {
		holdCfg = cfg.OutageHold
		pushCfg = cfg.GetPushConfig()
	}
	transport := health.TransportConfig{
		Threshold:        holdCfg.GetTransportErrThreshold(),
		Window:           holdCfg.GetTransportErrWindow(),
		RecoveryDebounce: holdCfg.GetRecoveryDebounce(),
	}
	projectPath = normalizePath(projectPath)
	// The process-output scanner is built once per project from this same
	// block; rebuild it so enabled/patterns/disable/windows edits apply.
	d.retireAlertScanner(projectPath)
	if pushCfg == nil {
		d.alertPushConfigs.Delete(projectPath)
	} else {
		mcp, pty := pushCfg.MCPNotificationsEnabled(), pushCfg.PTYInjectionEnabled()
		d.alertPushConfigs.Store(projectPath, &config.PushConfig{MCPNotifications: &mcp, PTYInjection: &pty})
	}
	d.typedAlertPolicies.Store(projectPath, newTypedAlertPolicy(cfg))
	d.projectRetention.Store(projectPath, cfg.GetRetention())
	d.projectTransport.Store(projectPath, transport)
	d.swapHoldBuffer(projectPath, holdCfg)
}

// swapHoldBuffer installs a buffer built from holdCfg as the project's buffer.
// This runs on every session connect and AUTOSTART RECONCILE, so an unchanged
// config keeps the running buffer and everything it holds. A replaced buffer
// retires into the new one: its held entries move over with their deadlines
// instead of being dropped.
func (d *Daemon) swapHoldBuffer(project string, holdCfg *config.OutageHoldConfig) {
	d.holdSwapMu.Lock()
	defer d.holdSwapMu.Unlock()

	var cur *health.HoldBuffer
	if v, ok := d.projectHoldBuffers.Load(project); ok {
		cur = v.(*health.HoldBuffer)
	}
	if cur != nil && reflect.DeepEqual(cur.Config(), holdCfg) {
		return
	}

	newHB := health.NewOwnedHoldBuffer(holdCfg, d.fireHoldEmitForOwner)
	d.projectHoldBuffers.Store(project, newHB)
	// Concurrent readers see either the old buffer (its methods are
	// closed-safe) or the new one.
	if cur != nil {
		cur.StopInto(newHB)
	}
	// Shutdown race: Stop may already have claimed the installed buffers. Then
	// the one just installed would never be stopped and its goroutine would
	// leak. Reclaim it only if it is still installed; if Stop got it first,
	// Stop owns the teardown.
	if d.isShuttingDown() && d.projectHoldBuffers.CompareAndDelete(project, newHB) {
		newHB.Stop()
	}
}

// holdBufferForProject returns the hold buffer governing a project's proxies:
// its own once its alerts config was applied, otherwise the default.
func (d *Daemon) holdBufferForProject(projectPath string) *health.HoldBuffer {
	if projectPath != "" {
		if v, ok := d.projectHoldBuffers.Load(projectPath); ok {
			return v.(*health.HoldBuffer)
		}
	}
	return d.holdBuffer.Load()
}

// eachHoldBuffer calls fn with every installed hold buffer.
func (d *Daemon) eachHoldBuffer(fn func(*health.HoldBuffer)) {
	if hb := d.holdBuffer.Load(); hb != nil {
		fn(hb)
	}
	d.projectHoldBuffers.Range(func(_, v any) bool {
		fn(v.(*health.HoldBuffer))
		return true
	})
}

// transportConfigForProxy resolves the transport outage thresholds for a
// proxy from its project's alerts config. false means the project has none
// and the tracker's default applies.
func (d *Daemon) transportConfigForProxy(proxyID string) (health.TransportConfig, bool) {
	if d.proxym == nil {
		return health.TransportConfig{}, false
	}
	ps, err := d.proxym.Get(proxyID)
	if err != nil || ps == nil || ps.Path == "" {
		return health.TransportConfig{}, false
	}
	v, ok := d.projectTransport.Load(normalizePath(ps.Path))
	if !ok {
		return health.TransportConfig{}, false
	}
	return v.(health.TransportConfig), true
}

// retireProjectAlertsConfig drops a project's alerts settings when its last
// session leaves. Entries its buffer still holds belong to proxies that are
// being stopped with the project, so they move to the default buffer and emit
// there rather than vanish.
func (d *Daemon) retireProjectAlertsConfig(projectPath string) {
	projectPath = normalizePath(projectPath)
	if projectPath == "" {
		return
	}
	d.projectRetention.Delete(projectPath)
	d.projectTransport.Delete(projectPath)
	d.alertPushConfigs.Delete(projectPath)
	d.typedAlertPolicies.Delete(projectPath)
	d.holdSwapMu.Lock()
	defer d.holdSwapMu.Unlock()
	if v, ok := d.projectHoldBuffers.LoadAndDelete(projectPath); ok {
		v.(*health.HoldBuffer).StopInto(d.holdBuffer.Load())
	}
}

func (d *Daemon) alertPushConfigForProject(projectPath string) *config.PushConfig {
	if d == nil {
		return nil
	}
	if push, ok := d.alertPushConfigs.Load(normalizePath(projectPath)); ok {
		return push.(*config.PushConfig)
	}
	return nil // nil is the documented universal default
}

// startSwallowSweeperOnce launches the single sweeper goroutine that drains the
// swallow detector and publishes any swallowed-error incidents. It is started
// lazily on the first ChaosSwallowWatch fault (so a daemon whose proxies never
// turn the panel toggle on pays nothing) and exits on context cancel.
func (d *Daemon) startSwallowSweeperOnce() {
	if !d.swallowSweeperStarted.CompareAndSwap(false, true) {
		return
	}
	d.goTracked(func() {
		ticker := time.NewTicker(d.config.periods.swallowSweep)
		defer ticker.Stop()
		for {
			select {
			case <-d.ctx.Done():
				return
			case <-ticker.C:
				if d.swallowDetector == nil || d.incidentBus == nil {
					continue
				}
				for _, ev := range d.swallowDetector.Sweep(time.Now()) {
					owner, _ := d.incidentProxyOwner.Load(ev.Ctx.ProxyID)
					if d.stampIncidentOwner(&ev, &d.incidentProxyOwner, ev.Ctx.ProxyID, ownerAsIncidentResource(owner)) {
						d.incidentBus.Publish(ev)
					}
				}
			}
		}
	})
}

// StartupLogStore returns the startup log store.
func (d *Daemon) StartupLogStore() *StartupLogStore {
	return d.startupErrorStore
}

// ScriptRegistry returns the script registry.
func (d *Daemon) ScriptRegistry() *script.Registry {
	return d.scriptRegistry
}

// SessionRegistry returns the session registry.
func (d *Daemon) SessionRegistry() *SessionRegistry {
	return d.sessionRegistry
}

// Scheduler returns the message scheduler.
func (d *Daemon) Scheduler() *Scheduler {
	return d.scheduler
}

// GetSession retrieves a session by code.
func (d *Daemon) GetSession(code string) (*Session, bool) {
	return d.sessionRegistry.Get(code)
}

// SetOverlayEndpoint records the daemon-wide default overlay endpoint in
// persistent state. It deliberately does NOT push the endpoint onto existing
// proxies: overlay binding is per-project and owned by rebindProxyOverlays,
// which matches a proxy to the session that owns its project path. The old
// behavior — blasting one endpoint onto every proxy across all projects — was
// the cause of cross-project message leaks (a message from project A's browser
// reaching project B's agent), so it has been removed.
//
// Per-proxy binding goes through ProxyServer.SetOverlayEndpoint via
// rebindProxyOverlays / overlayEndpointForProject; this method only persists
// the default for OVERLAY GET and state restore.
func (d *Daemon) SetOverlayEndpoint(endpoint string) {
	if endpoint == "" {
		d.overlayEndpoint.Store(nil)
	} else {
		d.overlayEndpoint.Store(&endpoint)
	}

	// Persist to state
	if d.stateMgr != nil {
		d.stateMgr.SetOverlayEndpoint(endpoint)
	}
}

// StateManager returns the state manager (may be nil if persistence is disabled).
func (d *Daemon) StateManager() *StateManager {
	return d.stateMgr
}

// OverlayEndpoint returns the current overlay endpoint URL, or empty string if not set.
func (d *Daemon) OverlayEndpoint() string {
	ptr := d.overlayEndpoint.Load()
	if ptr == nil {
		return ""
	}
	return *ptr
}

// LoadURLMatchersForProcess loads URL matchers from agnt.kdl for a process and sets them on the URL tracker.
// Process ID format: {basename}:{scriptName} (e.g., "my-project:dev")
