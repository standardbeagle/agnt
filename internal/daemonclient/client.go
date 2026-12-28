package daemonclient

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"syscall"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/debug"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/secaudit"
	"github.com/standardbeagle/agnt/internal/sessionhost"
	"github.com/standardbeagle/agnt/internal/uiinventory"
	"github.com/standardbeagle/go-cli-server/client"
	"github.com/standardbeagle/go-cli-server/socket"
)

// hookSendDeadline bounds the total wall time an `agnt hook` CLI invocation
// will spend talking to the daemon. Claude Code blocks on hook exit, so this
// number is visible as added latency on every tool call. 50ms is the agreed
// upper bound — anything longer and the CLI hits one of the sentinel errors
// below and falls through to silent exit 0 so the hook remains invisible.
const hookSendDeadline = 50 * time.Millisecond

// ErrHookDaemonDown is returned from HookSend when the daemon socket is not
// reachable (connection refused, socket file missing, etc). The CLI maps
// this to silent exit 0 — hooks are fire-and-forget and a missing daemon is
// not a user-visible failure.
var ErrHookDaemonDown = errors.New("agnt hook: daemon not reachable")

// ErrHookDeadline is returned from HookSend when the write or ack did not
// complete inside hookSendDeadline. The CLI maps this to silent exit 0 —
// dropping a hook silently is far better than blocking Claude's tool call.
var ErrHookDeadline = errors.New("agnt hook: daemon enqueue deadline exceeded")

// Client is a client for communicating with the daemon over the socket.
// This wraps go-cli-server/client.Conn with agnt-specific methods.
type Client struct {
	conn *client.Conn
}

// clientConfig holds options for creating a client.
type clientConfig struct {
	socketPath string
	timeout    time.Duration
}

// ClientOption configures a Client.
type ClientOption func(*clientConfig)

// WithSocketPath sets the socket path for the client.
func WithSocketPath(path string) ClientOption {
	return func(c *clientConfig) {
		c.socketPath = path
	}
}

// WithTimeout sets the default timeout for operations.
func WithTimeout(d time.Duration) ClientOption {
	return func(c *clientConfig) {
		c.timeout = d
	}
}

// NewClient creates a new daemon client.
func NewClient(opts ...ClientOption) *Client {
	cfg := &clientConfig{
		socketPath: DefaultSocketPath(),
		timeout:    30 * time.Second,
	}

	for _, opt := range opts {
		opt(cfg)
	}

	conn := client.NewConn(
		client.WithSocketPath(cfg.socketPath),
		client.WithTimeout(cfg.timeout),
	)

	return &Client{conn: conn}
}

// NewClientWithPath creates a new daemon client with a specific socket path.
func NewClientWithPath(socketPath string) *Client {
	if socketPath == "" {
		socketPath = DefaultSocketPath()
	}
	return &Client{
		conn: client.NewConn(
			client.WithSocketPath(socketPath),
			client.WithTimeout(30*time.Second),
		),
	}
}

// Conn returns the underlying hub connection for raw verb requests. Tests
// and advanced callers use it for verbs without a typed wrapper.
func (c *Client) Conn() *client.Conn {
	return c.conn
}

// Connect connects to the daemon.
func (c *Client) Connect() error {
	debug.Log("client", "Connect: socket=%s", c.conn.SocketPath())
	err := c.conn.EnsureConnected()
	if err != nil {
		debug.Log("client", "Connect failed: %v", err)
	}
	return err
}

// Close closes the connection to the daemon.
func (c *Client) Close() error {
	return c.conn.Close()
}

// IsConnected returns whether the client is connected.
func (c *Client) IsConnected() bool {
	return c.conn.IsConnected()
}

// SocketPath returns the socket path.
func (c *Client) SocketPath() string {
	return c.conn.SocketPath()
}

// Ping sends a ping to the daemon and waits for a pong response.
func (c *Client) Ping() error {
	return c.conn.Ping()
}

// Info retrieves daemon information.
// Uses STATUS command to get full daemon info (Hub's INFO is minimal).
// Falls back to INFO if STATUS is not available (for backwards compatibility).
func (c *Client) Info() (*DaemonInfo, error) {
	debug.Log("client", "Info: requesting daemon status")
	// Try STATUS first (returns full daemon info)
	result, err := c.conn.Request(protocol.VerbStatus).JSON()
	if err != nil {
		debug.Log("client", "STATUS failed, falling back to INFO: %v", err)
		// Fall back to INFO for older daemons that don't have STATUS
		result, err = c.conn.Request(protocol.VerbInfo).JSON()
		if err != nil {
			debug.Log("client", "Info failed: %v", err)
			return nil, err
		}
	}

	data, err := json.Marshal(result)
	if err != nil {
		return nil, fmt.Errorf("failed to marshal result: %w", err)
	}

	var info DaemonInfo
	if err := json.Unmarshal(data, &info); err != nil {
		return nil, fmt.Errorf("failed to unmarshal info: %w", err)
	}

	return &info, nil
}

// Shutdown requests the daemon to shut down.
func (c *Client) Shutdown() error {
	return c.conn.Request(protocol.VerbShutdown).OK()
}

// ShimExecTimeout bounds a single SHIM EXEC round-trip. One-shot routed
// commands (builds, tests) block daemon-side until the managed process
// exits, so this must comfortably exceed the longest reasonable build.
// Callers construct their client with WithTimeout(ShimExecTimeout).
const ShimExecTimeout = 10 * time.Minute

// ShimExec asks the daemon to route one shimmed command. Any error is
// fail-open for the caller (`agnt shim exec` execs the real binary).
func (c *Client) ShimExec(req protocol.ShimExecRequest) (*protocol.ShimExecResponse, error) {
	result, err := c.conn.Request(protocol.VerbShim, protocol.SubVerbExec).WithJSON(req).JSON()
	if err != nil {
		return nil, err
	}
	data, err := json.Marshal(result)
	if err != nil {
		return nil, err
	}
	var resp protocol.ShimExecResponse
	if err := json.Unmarshal(data, &resp); err != nil {
		return nil, err
	}
	return &resp, nil
}

// ShimRegister records a project's installed shim bin dir with the daemon
// for lifecycle cleanup. Best-effort: callers ignore errors.
func (c *Client) ShimRegister(req protocol.ShimRegisterRequest) error {
	return c.conn.Request(protocol.VerbShim, protocol.SubVerbRegister).WithJSON(req).OK()
}

// Detect detects the project type at the given path.
func (c *Client) Detect(path string) (map[string]interface{}, error) {
	// path is a filesystem path — carry it in the JSON data frame, not an arg.
	req := c.conn.Request(protocol.VerbDetect)
	if path != "" && path != "." {
		req = req.WithJSON(map[string]interface{}{"directory": path})
	}
	return req.JSON()
}

// Run starts a process on the daemon.
// The config is marshaled to JSON and can be protocol.RunConfig or any struct
// that embeds it (e.g., with additional fields like no_auto_restart).
func (c *Client) Run(config interface{}) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbRunJSON).WithJSON(config).JSON()
}

// ProcRunConfig holds the JSON payload for PROC RUN. Mirrors the
// procRunPayload struct in hub_proc.go — kept in sync with the wire
// contract (extra / renamed fields require updating both sides).
type ProcRunConfig struct {
	Run         string            `json:"run,omitempty"`
	Command     string            `json:"command,omitempty"`
	Args        []string          `json:"args,omitempty"`
	Cwd         string            `json:"cwd,omitempty"`
	Env         map[string]string `json:"env,omitempty"`
	URLMatchers []string          `json:"url_matchers,omitempty"`
	AutoRestart bool              `json:"auto_restart,omitempty"`
	ProjectPath string            `json:"project_path,omitempty"`
	// DependsOn lists script names this process must wait for before
	// launching. Empty means start immediately.
	DependsOn []string `json:"depends_on,omitempty"`
	// DependsOnTimeout is the per-process upper bound on the dep wait
	// in seconds. Zero (or omitted) → 30s default.
	DependsOnTimeout int `json:"depends_on_timeout,omitempty"`
	// FromConfig starts the script declared under the PROC RUN name in the
	// project's .agnt.kdl, with its full configuration; the daemon reads the
	// config itself. Not combined with the inline fields above.
	FromConfig bool `json:"from_config,omitempty"`
	// ExtraArgs are appended to a FromConfig script's command line.
	ExtraArgs []string `json:"extra_args,omitempty"`
	// NoAutoRestart turns off a FromConfig script's configured auto-restart
	// for this launch.
	NoAutoRestart bool `json:"no_auto_restart,omitempty"`
	// Mode is background (default), foreground, or foreground-raw. The
	// foreground modes block until the process exits.
	Mode string `json:"mode,omitempty"`
}

// ProcRun starts an admin-aware process via PROC RUN. Unlike the top-level
// RUN verb (Client.Run), PROC RUN routes through the daemon's
// StartScriptExplicit so the new process becomes a process-kind admin
// registry entry visible in SCRIPT LIST and the overlay admin screen.
func (c *Client) ProcRun(name string, cfg ProcRunConfig) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbProc, "RUN", name).WithJSON(cfg).JSON()
}

// ProcRunGroupConfig holds the JSON payload for PROC RUN-GROUP. Mirrors
// the procRunGroupPayload struct in hub_proc.go.
type ProcRunGroupConfig struct {
	ProjectPath      string                  `json:"project_path,omitempty"`
	DependsOnTimeout int                     `json:"depends_on_timeout,omitempty"`
	Processes        []protocol.GroupProcess `json:"processes"`
}

// ProcRunGroup launches a multi-process startup group via PROC RUN-GROUP.
// Cycle detection runs before any process launches; on cycle detection
// the request returns ErrInvalidArgs with the cycle description. Per-
// process kickoff results are returned in declaration order; agents poll
// PROC STATUS to observe individual processes transitioning from
// "pending" → "starting" → "running".
func (c *Client) ProcRunGroup(cfg ProcRunGroupConfig) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbProc, protocol.SubVerbRunGroup).WithJSON(cfg).JSON()
}

// ProcStatus gets the status of a process.
func (c *Client) ProcStatus(processID string) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbProc, protocol.SubVerbStatus, processID).JSON()
}

// ProcOutput gets the output of a process. The filter (which includes a
// free-form grep pattern) travels in the JSON data frame, not as command args:
// an arbitrary pattern cannot ride the space-delimited arg slot — the server
// already reads the filter via unmarshalCommand, and the hardened wire protocol
// rejects args containing whitespace / newlines / the "--" data marker.
func (c *Client) ProcOutput(processID string, filter protocol.OutputFilter) (string, error) {
	return c.conn.Request(protocol.VerbProc, protocol.SubVerbOutput, processID).
		WithJSON(filter).String()
}

// ProcStop stops a process.
func (c *Client) ProcStop(processID string, force bool) (map[string]interface{}, error) {
	args := []string{protocol.SubVerbStop, processID}
	if force {
		args = append(args, "force")
	}
	return c.conn.Request(protocol.VerbProc, args...).JSON()
}

// ProcList lists all processes.
func hasDirectoryFilter(filter protocol.DirectoryFilter) bool {
	_, globalSpecified := filter.GlobalSetting()
	return filter.SessionCode != "" || filter.Directory != "" || globalSpecified
}

// ResolveQueryScope asks the daemon's canonical scope chokepoint to apply the
// per-project default when the call did not provide an explicit override.
func (c *Client) ResolveQueryScope(filter protocol.DirectoryFilter) (bool, error) {
	result, err := c.conn.Request(protocol.VerbScope, protocol.SubVerbResolve).WithJSON(filter).JSON()
	if err != nil {
		return false, err
	}
	global, _ := result["global"].(bool)
	return global, nil
}

func (c *Client) ProcList(dirFilter protocol.DirectoryFilter) (map[string]interface{}, error) {
	req := c.conn.Request(protocol.VerbProc, protocol.SubVerbList)
	if hasDirectoryFilter(dirFilter) {
		req = req.WithJSON(dirFilter)
	}
	return req.JSON()
}

// ProcCleanupPort kills processes on a specific port.
func (c *Client) ProcCleanupPort(port int) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbProc, protocol.SubVerbCleanupPort, fmt.Sprintf("%d", port)).JSON()
}

// ProxyStartConfig holds configuration for starting a proxy.
type ProxyStartConfig struct {
	Path          string `json:"path,omitempty"`
	BindAddress   string `json:"bind_address,omitempty"`
	AllowExternal bool   `json:"allow_external,omitempty"`
	PublicURL     string `json:"public_url,omitempty"`
	SkipTLSVerify bool   `json:"skip_tls_verify,omitempty"`
}

// ProxyStart starts a reverse proxy.
func (c *Client) ProxyStart(id, targetURL string, port, maxLogSize int, path string) (map[string]interface{}, error) {
	return c.ProxyStartWithConfig(id, targetURL, port, maxLogSize, ProxyStartConfig{Path: path})
}

// ProxyStartWithConfig starts a reverse proxy with extended configuration.
func (c *Client) ProxyStartWithConfig(id, targetURL string, port, maxLogSize int, config ProxyStartConfig) (map[string]interface{}, error) {
	args := []string{protocol.SubVerbStart, id, targetURL, fmt.Sprintf("%d", port)}
	if maxLogSize > 0 {
		args = append(args, fmt.Sprintf("%d", maxLogSize))
	}
	return c.conn.Request(protocol.VerbProxy, args...).WithJSON(config).JSON()
}

// ProxyStop stops a reverse proxy.
func (c *Client) ProxyStop(id string) error {
	return c.conn.Request(protocol.VerbProxy, protocol.SubVerbStop, id).OK()
}

// ProxyStatus gets the status of a proxy.
func (c *Client) ProxyStatus(id string) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbProxy, protocol.SubVerbStatus, id).JSON()
}

// ProxyList lists all proxies.
func (c *Client) ProxyList(dirFilter protocol.DirectoryFilter) (map[string]interface{}, error) {
	req := c.conn.Request(protocol.VerbProxy, protocol.SubVerbList)
	if hasDirectoryFilter(dirFilter) {
		req = req.WithJSON(dirFilter)
	}
	return req.JSON()
}

// ProxyExec executes JavaScript in connected browsers.
func (c *Client) ProxyExec(id, code string, frameID ...string) (map[string]interface{}, error) {
	// Optional frame id is passed as an extra positional arg (always-wrap model
	// — docs/responsive-canonical-target.md §5.3); omitted when empty so the
	// daemon defaults to the active content frame.
	args := []string{protocol.SubVerbExec, id}
	if len(frameID) > 0 && frameID[0] != "" {
		args = append(args, frameID[0])
	}
	return c.conn.Request(protocol.VerbProxy, args...).WithData([]byte(code)).JSON()
}

// ProxyToast sends a toast notification to connected browsers.
func (c *Client) ProxyToast(id string, toast protocol.ToastConfig) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbProxy, protocol.SubVerbToast, id).WithJSON(toast).JSON()
}

func (c *Client) SetForwardMappings(set protocol.ForwardSet) error {
	return c.conn.Request(protocol.VerbPorts, protocol.SubVerbSetForwards).WithJSON(set).OK()
}

func (c *Client) ReportDeveloperEvent(event protocol.DeveloperEvent) error {
	return c.conn.Request(protocol.VerbPorts, protocol.SubVerbDeveloperEvent).WithJSON(event).OK()
}

// ProxyLogQuery queries proxy logs.
func (c *Client) ProxyLogQuery(proxyID string, filter protocol.LogQueryFilter) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbProxyLog, protocol.SubVerbQuery, proxyID).WithJSON(filter).JSON()
}

// ProxyLogQueryFull returns typed log entries and the available and dropped counts.
func (c *Client) ProxyLogQueryFull(proxyID string, filter protocol.LogQueryFilter) ([]proxy.LogEntry, int64, int64, error) {
	var result struct {
		Entries        []proxy.LogEntry `json:"entries"`
		TotalAvailable any              `json:"total_available"`
		Dropped        any              `json:"dropped"`
	}
	err := c.conn.Request(protocol.VerbProxyLog, protocol.SubVerbQuery, proxyID).WithJSON(filter).JSONInto(&result)
	// Missing or nonnumeric counters read as zero.
	total, _ := result.TotalAvailable.(float64)
	dropped, _ := result.Dropped.(float64)
	if err != nil {
		result.Entries = nil
	}
	return result.Entries, int64(total), int64(dropped), err
}

// ProxyLogClear clears proxy logs.
func (c *Client) ProxyLogClear(proxyID string) error {
	return c.conn.Request(protocol.VerbProxyLog, protocol.SubVerbClear, proxyID).OK()
}

// ProxyLogStats gets proxy log statistics.
func (c *Client) ProxyLogStats(proxyID string) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbProxyLog, protocol.SubVerbStats, proxyID).JSON()
}

// CurrentPageList lists active page sessions.
func (c *Client) CurrentPageList(proxyID string) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbCurrentPage, protocol.SubVerbList, proxyID).JSON()
}

// CurrentPageGet gets details for a specific page session.
func (c *Client) CurrentPageGet(proxyID, sessionID string) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbCurrentPage, protocol.SubVerbGet, proxyID, sessionID).JSON()
}

// CurrentPageClear clears page sessions.
func (c *Client) CurrentPageClear(proxyID string) error {
	return c.conn.Request(protocol.VerbCurrentPage, protocol.SubVerbClear, proxyID).OK()
}

// OverlaySet sets the overlay endpoint URL.
func (c *Client) OverlaySet(endpoint string) (map[string]interface{}, error) {
	// endpoint is a socket path — send it in the JSON data frame (the server
	// already reads it via unmarshalCommand), not as a command arg.
	return c.conn.Request(protocol.VerbOverlay, protocol.SubVerbSet).
		WithJSON(map[string]interface{}{"endpoint": endpoint}).JSON()
}

// OverlayGet gets the current overlay endpoint configuration.
func (c *Client) OverlayGet() (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbOverlay, protocol.SubVerbGet).JSON()
}

// OverlayClear clears the overlay endpoint configuration.
func (c *Client) OverlayClear() error {
	return c.conn.Request(protocol.VerbOverlay, protocol.SubVerbClear).OK()
}

// BroadcastActivity broadcasts an activity state update to connected browsers via specified proxies.
func (c *Client) BroadcastActivity(active bool, proxyIDs ...string) error {
	activeStr := "false"
	if active {
		activeStr = "true"
	}
	args := append([]string{protocol.SubVerbActivity, activeStr}, proxyIDs...)
	_, err := c.conn.Request(protocol.VerbOverlay, args...).JSON()
	return err
}

// SetForwarding pauses or resumes agent-inbound push delivery for this
// session. Paused only gates the push; incidents stay pullable.
func (c *Client) SetForwarding(paused bool) error {
	pausedStr := "false"
	if paused {
		pausedStr = "true"
	}
	_, err := c.conn.Request(protocol.VerbOverlay, protocol.SubVerbForwarding, pausedStr).JSON()
	return err
}

// BroadcastOutputPreview broadcasts output preview lines to connected browsers via proxies.
// throbber carries the in-flight animated line (spinner text) rendered in place client-side.
func (c *Client) BroadcastOutputPreview(lines []string, throbber string, proxyIDs ...string) error {
	payload := map[string]interface{}{
		"lines":     lines,
		"throbber":  throbber,
		"proxy_ids": proxyIDs,
	}
	_, err := c.conn.Request(protocol.VerbOverlay, protocol.SubVerbOutputPreview).WithJSON(payload).JSON()
	return err
}

// TunnelStart starts a tunnel for a local port.
func (c *Client) TunnelStart(config protocol.TunnelStartConfig) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbTunnel, protocol.SubVerbStart, config.ID).WithJSON(config).JSON()
}

// TunnelStop stops a running tunnel.
func (c *Client) TunnelStop(id string) error {
	return c.conn.Request(protocol.VerbTunnel, protocol.SubVerbStop, id).OK()
}

// TunnelStatus gets the status of a tunnel.
func (c *Client) TunnelStatus(id string) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbTunnel, protocol.SubVerbStatus, id).JSON()
}

// TunnelList lists all active tunnels.
func (c *Client) TunnelList(dirFilter protocol.DirectoryFilter) (map[string]interface{}, error) {
	req := c.conn.Request(protocol.VerbTunnel, protocol.SubVerbList)
	if hasDirectoryFilter(dirFilter) {
		req = req.WithJSON(dirFilter)
	}
	return req.JSON()
}

// Mocks runs one MOCKS verb on the project's mock services: STATUS, LOG, SHOW,
// RESET, EVENT, RUN or REPORT.
func (c *Client) Mocks(verb string, dirFilter protocol.DirectoryFilter, params map[string]interface{}) (map[string]interface{}, error) {
	payload := outboxScope(dirFilter)
	for k, v := range params {
		payload[k] = v
	}
	return c.conn.Request(protocol.VerbMocks, verb).WithJSON(payload).JSON()
}

// DesignLibrary sends one DESIGNLIB verb (STATUS, CRAWL, STOP, SUMMARY,
// EXPORT, CLEAR) for the project dirFilter names.
func (c *Client) DesignLibrary(verb string, dirFilter protocol.DirectoryFilter, params map[string]interface{}) (map[string]interface{}, error) {
	payload := outboxScope(dirFilter)
	for k, v := range params {
		payload[k] = v
	}
	return c.conn.Request(protocol.VerbDesignLib, verb).WithJSON(payload).JSON()
}

// OutboxList lists the project's caught email and notifications.
func (c *Client) OutboxList(dirFilter protocol.DirectoryFilter, kind string, limit int) (map[string]interface{}, error) {
	payload := outboxScope(dirFilter)
	if kind != "" {
		payload["kind"] = kind
	}
	if limit > 0 {
		payload["limit"] = limit
	}
	return c.conn.Request(protocol.VerbOutbox, protocol.SubVerbList).WithJSON(payload).JSON()
}

// OutboxShow returns one caught message.
func (c *Client) OutboxShow(dirFilter protocol.DirectoryFilter, id string) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbOutbox, "SHOW", id).WithJSON(dirFilter).JSON()
}

// OutboxCheck checks one caught message: its links, its compatibility with
// the major mail clients, and its spam score when SpamAssassin is installed.
func (c *Client) OutboxCheck(dirFilter protocol.DirectoryFilter, id string) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbOutbox, "CHECK", id).WithJSON(dirFilter).JSON()
}

// OutboxClear drops the project's caught messages.
func (c *Client) OutboxClear(dirFilter protocol.DirectoryFilter) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbOutbox, protocol.SubVerbClear).WithJSON(dirFilter).JSON()
}

// outboxScope is a filter's wire form as a map, to add the list's own fields
// to (DirectoryFilter marshals itself, so it cannot be embedded).
func outboxScope(f protocol.DirectoryFilter) map[string]interface{} {
	payload := map[string]interface{}{}
	if f.SessionCode != "" {
		payload["session_code"] = f.SessionCode
	}
	if f.Directory != "" {
		payload["directory"] = f.Directory
	}
	if global, set := f.GlobalSetting(); set {
		payload["global"] = global
	}
	return payload
}

// BrowserStart starts a browser instance.
func (c *Client) BrowserStart(config protocol.BrowserStartConfig) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbBrowser, protocol.SubVerbStart).WithJSON(config).JSON()
}

// BrowserStop stops a running browser instance.
func (c *Client) BrowserStop(id string) error {
	return c.conn.Request(protocol.VerbBrowser, protocol.SubVerbStop, id).OK()
}

// BrowserStatus gets the status of a browser instance.
func (c *Client) BrowserStatus(id string) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbBrowser, protocol.SubVerbStatus, id).JSON()
}

// BrowserList lists all active browser instances.
func (c *Client) BrowserList(dirFilter protocol.DirectoryFilter) (map[string]interface{}, error) {
	req := c.conn.Request(protocol.VerbBrowser, protocol.SubVerbList)
	if hasDirectoryFilter(dirFilter) {
		req = req.WithJSON(dirFilter)
	}
	return req.JSON()
}

// AutomationStart starts a chromedp automation session.
func (c *Client) AutomationStart(config protocol.AutomationStartConfig) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbAutomation, protocol.SubVerbStart).WithJSON(config).JSON()
}

// AutomationStop stops an automation session.
func (c *Client) AutomationStop(id string) error {
	return c.conn.Request(protocol.VerbAutomation, protocol.SubVerbStop, id).OK()
}

// AutomationStatus gets the status of an automation session.
func (c *Client) AutomationStatus(id string) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbAutomation, protocol.SubVerbStatus, id).JSON()
}

// AutomationList lists all active automation sessions.
func (c *Client) AutomationList(dirFilter protocol.DirectoryFilter) (map[string]interface{}, error) {
	req := c.conn.Request(protocol.VerbAutomation, protocol.SubVerbList)
	if hasDirectoryFilter(dirFilter) {
		req = req.WithJSON(dirFilter)
	}
	return req.JSON()
}

// AutomationScreenshot takes a screenshot in an automation session.
func (c *Client) AutomationScreenshot(config protocol.AutomationScreenshotConfig) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbAutomation, protocol.SubVerbScreenshot).WithJSON(config).JSON()
}

// AutomationNavigate navigates to a URL in an automation session.
func (c *Client) AutomationNavigate(config protocol.AutomationNavigateConfig) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbAutomation, protocol.SubVerbNavigate).WithJSON(config).JSON()
}

// AutomationEvaluate evaluates JavaScript in an automation session.
func (c *Client) AutomationEvaluate(config protocol.AutomationEvaluateConfig) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbAutomation, protocol.SubVerbEvaluate).WithJSON(config).JSON()
}

// The CHAOS mutations (ENABLE, DISABLE, PRESET, SET, ADD-RULE, REMOVE-RULE,
// CLEAR) reply OK, not JSON, and PRESET, ADD-RULE and REMOVE-RULE take their
// argument in the JSON payload (chaos_preset, chaos_rule, chaos_rule_id), not
// as a positional arg. See internal/daemon/hub_chaos.go.

// ChaosEnable enables chaos injection on a proxy.
func (c *Client) ChaosEnable(proxyID string) error {
	return c.conn.Request(protocol.VerbChaos, protocol.SubVerbEnable, proxyID).OK()
}

// ChaosDisable disables chaos injection on a proxy.
func (c *Client) ChaosDisable(proxyID string) error {
	return c.conn.Request(protocol.VerbChaos, protocol.SubVerbDisable, proxyID).OK()
}

// ChaosStatus gets the chaos status of a proxy.
func (c *Client) ChaosStatus(proxyID string) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbChaos, protocol.SubVerbStatus, proxyID).JSON()
}

// ChaosPreset applies a preset chaos configuration to a proxy.
func (c *Client) ChaosPreset(proxyID, preset string) error {
	return c.conn.Request(protocol.VerbChaos, protocol.SubVerbPreset, proxyID).
		WithJSON(map[string]string{"chaos_preset": preset}).OK()
}

// ChaosSet sets the full chaos configuration on a proxy.
func (c *Client) ChaosSet(proxyID string, config protocol.ChaosConfigPayload) error {
	return c.conn.Request(protocol.VerbChaos, protocol.SubVerbSet, proxyID).WithJSON(config).OK()
}

// ChaosAddRule adds a single rule to a proxy's chaos engine.
func (c *Client) ChaosAddRule(proxyID string, rule protocol.ChaosRuleConfig) error {
	return c.conn.Request(protocol.VerbChaos, protocol.SubVerbAddRule, proxyID).
		WithJSON(map[string]protocol.ChaosRuleConfig{"chaos_rule": rule}).OK()
}

// ChaosRemoveRule removes a rule from a proxy's chaos engine.
func (c *Client) ChaosRemoveRule(proxyID, ruleID string) error {
	return c.conn.Request(protocol.VerbChaos, protocol.SubVerbRemoveRule, proxyID).
		WithJSON(map[string]string{"chaos_rule_id": ruleID}).OK()
}

// ChaosListRules lists all chaos rules for a proxy.
func (c *Client) ChaosListRules(proxyID string) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbChaos, protocol.SubVerbListRules, proxyID).JSON()
}

// ChaosStats gets chaos statistics for a proxy.
func (c *Client) ChaosStats(proxyID string) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbChaos, protocol.SubVerbStats, proxyID).JSON()
}

// ChaosClear clears all chaos rules and resets stats for a proxy.
func (c *Client) ChaosClear(proxyID string) error {
	return c.conn.Request(protocol.VerbChaos, protocol.SubVerbClear, proxyID).OK()
}

// ChaosListPresets returns the list of available chaos presets.
func (c *Client) ChaosListPresets() (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbChaos, "LIST-PRESETS").JSON()
}

// SessionRegister registers a new session with the daemon.
func (c *Client) SessionRegister(code string, overlayPath string, projectPath string, command string, args []string) (map[string]interface{}, error) {
	return c.SessionRegisterWithPGID(code, overlayPath, projectPath, command, args, 0)
}

// SessionRegisterWithPGID registers a new session and reports the POSIX
// process group ID of the PTY child (the session leader). On session
// shutdown the daemon will `killpg(sessionPGID, SIGTERM)` to reap every
// descendant the session produced — including background jobs the coding
// agent spawned via non-interactive bash. Pass 0 for the PGID on Windows
// or when the caller has no pgid to share.
func (c *Client) SessionRegisterWithPGID(code string, overlayPath string, projectPath string, command string, args []string, sessionPGID int) (map[string]interface{}, error) {
	return c.SessionRegisterWithContainment(code, overlayPath, projectPath, command, args, sessionPGID, 0)
}

// SessionRegisterWithContainment registers a new session and reports the
// Unix session pgid of the PTY child subtree, which the daemon reaps at
// session cleanup. Pass 0 for sessionPGID on Windows.
//
// sessionJobHandle is a legacy wire field: pass 0 on every platform. A
// Windows handle is an index into the owning process's handle table, so
// the daemon cannot act on one from another process — it reports a
// non-zero value and ignores it. Windows containment belongs to the
// `agnt run` process, whose Job Object kills the tree when it exits.
func (c *Client) SessionRegisterWithContainment(code string, overlayPath string, projectPath string, command string, args []string, sessionPGID int, sessionJobHandle uint64) (map[string]interface{}, error) {
	metadata := protocol.SessionRegisterConfig{
		OverlayPath:      overlayPath,
		ProjectPath:      projectPath,
		Command:          command,
		Args:             args,
		SessionPGID:      sessionPGID,
		SessionJobHandle: sessionJobHandle,
		OwnerPID:         os.Getpid(),
	}
	// overlayPath is a socket path and rides the JSON metadata only — not a
	// positional arg. (Server reads metadata.OverlayPath; the old Args[1] copy
	// was redundant and a filesystem path can't safely ride the arg slot.)
	return c.conn.Request(protocol.VerbSession, protocol.SubVerbRegister, code).WithJSON(metadata).JSON()
}

// SessionUnregister unregisters a session from the daemon.
func (c *Client) SessionUnregister(code string) error {
	return c.conn.Request(protocol.VerbSession, protocol.SubVerbUnregister, code).OK()
}

// SessionHeartbeat sends a heartbeat for a session.
func (c *Client) SessionHeartbeat(code string) error {
	return c.conn.Request(protocol.VerbSession, protocol.SubVerbHeartbeat, code).OK()
}

// SessionList lists active sessions.
func (c *Client) SessionList(dirFilter protocol.DirectoryFilter) (map[string]interface{}, error) {
	req := c.conn.Request(protocol.VerbSession, protocol.SubVerbList)
	if hasDirectoryFilter(dirFilter) {
		req = req.WithJSON(dirFilter)
	}
	return req.JSON()
}

// SessionGet retrieves a specific session.
func (c *Client) SessionGet(code string) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbSession, protocol.SubVerbGet, code).JSON()
}

// SessionSend sends an immediate message to a session.
func (c *Client) SessionSend(code string, message string) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbSession, protocol.SubVerbSend, code).WithData([]byte(message)).JSON()
}

// SessionSchedule schedules a message for future delivery.
func (c *Client) SessionSchedule(code string, duration string, message string) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbSession, protocol.SubVerbSchedule, code, duration).WithData([]byte(message)).JSON()
}

// SessionCancel cancels a scheduled task.
func (c *Client) SessionCancel(taskID string) error {
	return c.conn.Request(protocol.VerbSession, protocol.SubVerbCancel, taskID).OK()
}

// SessionTasks lists scheduled tasks.
func (c *Client) SessionTasks(dirFilter protocol.DirectoryFilter) (map[string]interface{}, error) {
	req := c.conn.Request(protocol.VerbSession, protocol.SubVerbTasks)
	if hasDirectoryFilter(dirFilter) {
		req = req.WithJSON(dirFilter)
	}
	return req.JSON()
}

// SessionGenerateCode returns a new session code for command: "<command>-<8 hex>".
//
// The suffix is 32 bits from crypto/rand, generated locally. It used to be
// time.Now().UnixNano()%10000 — ten thousand values at best, about a hundred
// where the clock ticks in 100ns units — and SESSION REGISTER treats an
// existing code as a reconnect, so two sessions drawing the same code meant
// the second took over the first's registration.
func (c *Client) SessionGenerateCode(command string) (string, error) {
	var suffix [4]byte
	if _, err := rand.Read(suffix[:]); err != nil {
		return "", fmt.Errorf("generate session code: %w", err)
	}
	return fmt.Sprintf("%s-%s", command, hex.EncodeToString(suffix[:])), nil
}

// pathRequest builds a request for a command that takes a project path. The
// path travels in the JSON payload, which the daemon reads first, and also as
// the positional argument when the wire format can carry it: a path with a
// space cannot be an argument, and sending it as one failed client-side.
func (c *Client) pathRequest(verb, subVerb, path string) *client.RequestBuilder {
	args := append([]string{subVerb}, protocol.PathArgs(path)...)
	return c.conn.Request(verb, args...).WithJSON(protocol.PathPayload{Directory: path})
}

// SessionFind finds a session by directory ancestry.
func (c *Client) SessionFind(directory string) (map[string]interface{}, error) {
	return c.pathRequest(protocol.VerbSession, protocol.SubVerbFind, directory).JSON()
}

// SessionAttach attaches to a session found by directory ancestry.
func (c *Client) SessionAttach(directory string) (map[string]interface{}, error) {
	return c.pathRequest(protocol.VerbSession, protocol.SubVerbAttach, directory).JSON()
}

// SessionURL reports a detected URL from an agnt run session.
// This triggers proxy creation for any matching proxy configurations.
func (c *Client) SessionURL(code string, url string, scriptName string) (map[string]interface{}, error) {
	req := c.conn.Request(protocol.VerbSession, protocol.SubVerbURL, code, url)
	if scriptName != "" {
		req = req.WithJSON(map[string]string{"script": scriptName})
	}
	return req.JSON()
}

// InvestigationGet reads the per-session investigation record (INVESTIGATION
// GET). sessionCode may be empty when the connection itself is session-bound;
// the MCP daemon connection must name one. A retired session returns a result
// with Found=false and a nil Investigation — never a stale record.
func (c *Client) InvestigationGet(sessionCode string) (*protocol.InvestigationResult, error) {
	result, err := c.conn.Request(protocol.VerbInvestigation, protocol.SubVerbGet).
		WithJSON(protocol.InvestigationGetRequest{SessionCode: sessionCode}).JSON()
	if err != nil {
		return nil, err
	}
	data, err := json.Marshal(result)
	if err != nil {
		return nil, err
	}
	var resp protocol.InvestigationResult
	if err := json.Unmarshal(data, &resp); err != nil {
		return nil, err
	}
	return &resp, nil
}

// InvestigationMerge applies patch to the session's investigation record
// (INVESTIGATION MERGE) and returns the merged record. Merge semantics:
// non-zero scalars replace, Findings append capped at
// protocol.MaxInvestigationFindings (FIFO), FailedAreas set-union capped at
// protocol.MaxInvestigationFailedAreas; a zero-valued patch is a no-op except
// UpdatedAt.
func (c *Client) InvestigationMerge(sessionCode string, patch protocol.InvestigationPatch) (*protocol.InvestigationResult, error) {
	result, err := c.conn.Request(protocol.VerbInvestigation, protocol.SubVerbMerge).
		WithJSON(protocol.InvestigationMergeRequest{SessionCode: sessionCode, Patch: patch}).JSON()
	if err != nil {
		return nil, err
	}
	data, err := json.Marshal(result)
	if err != nil {
		return nil, err
	}
	var resp protocol.InvestigationResult
	if err := json.Unmarshal(data, &resp); err != nil {
		return nil, err
	}
	return &resp, nil
}

// StoreGet retrieves a value from the key-value store.
func (c *Client) StoreGet(req protocol.StoreGetRequest) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbStore, protocol.SubVerbGet).WithJSON(req).JSON()
}

// StoreSet stores a value in the key-value store.
func (c *Client) StoreSet(req protocol.StoreSetRequest) error {
	return c.conn.Request(protocol.VerbStore, protocol.SubVerbSet).WithJSON(req).OK()
}

// StoreDelete deletes a value from the key-value store.
func (c *Client) StoreDelete(req protocol.StoreDeleteRequest) error {
	return c.conn.Request(protocol.VerbStore, protocol.SubVerbDelete).WithJSON(req).OK()
}

// StoreList lists all keys in a scope.
func (c *Client) StoreList(req protocol.StoreListRequest) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbStore, protocol.SubVerbList).WithJSON(req).JSON()
}

// StoreClear clears all entries in a scope.
func (c *Client) StoreClear(req protocol.StoreClearRequest) error {
	return c.conn.Request(protocol.VerbStore, protocol.SubVerbClear).WithJSON(req).OK()
}

// StoreGetAll retrieves all key-value pairs in a scope.
func (c *Client) StoreGetAll(req protocol.StoreGetAllRequest) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbStore, protocol.SubVerbGetAll).WithJSON(req).JSON()
}

// ===========================================================================
// SESSION-HOST: daemon-owned detachable PTY sessions. See
// docs/design/2026-07-03-remote-ssh-design.md §1-2 and
// internal/sessionhost. CREATE/LIST/KILL/RESIZE/STDIN/DETACH are ordinary
// request/response calls; ATTACH is a long-lived, server-to-client-only
// stream (client pushes stdin/resize/detach over separate connections via
// the other methods here — see hubHandleSessionHostAttach's transport note).
// ===========================================================================

// SessionHostCreate spawns a new daemon-owned PTY session and returns its
// id and pgid.
func (c *Client) SessionHostCreate(cfg protocol.SessionHostCreateConfig) (protocol.SessionHostCreateResult, error) {
	var res protocol.SessionHostCreateResult
	err := c.conn.Request(protocol.VerbSessionHost, protocol.SubVerbCreate).WithJSON(cfg).JSONInto(&res)
	return res, err
}

// SessionHostList lists session-host sessions, project-scoped by default
// (per tool session-scoping doctrine); set dirFilter.Global for all projects.
func (c *Client) SessionHostList(dirFilter protocol.DirectoryFilter) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbSessionHost, protocol.SubVerbList).WithJSON(dirFilter).JSON()
}

// SessionHostKill explicitly terminates a session-host session: reaps the
// PTY child's pgid (if still alive) and tears down both registries.
func (c *Client) SessionHostKill(id string) error {
	return c.conn.Request(protocol.VerbSessionHost, protocol.SubVerbKill, id).OK()
}

// SessionHostResize changes a session-host session's PTY window size for
// every current attach (spec §1.3 invariant 8 — no partial re-render).
func (c *Client) SessionHostResize(id string, cols, rows int) error {
	return c.conn.Request(protocol.VerbSessionHost, protocol.SubVerbResize, id).
		WithJSON(protocol.SessionHostResizeConfig{SessionID: id, Cols: cols, Rows: rows}).OK()
}

// SessionHostStdin writes raw bytes to a session-host session's PTY child
// stdin, on behalf of attachID. The daemon rejects this with a structured
// error if attachID is not the current primary attach (spec §1.3 invariant 3
// — silent-failure prohibition, not a silent drop).
func (c *Client) SessionHostStdin(id, attachID string, data []byte) error {
	payload := struct {
		AttachID string `json:"attach_id"`
		Data     string `json:"data"`
	}{AttachID: attachID, Data: base64.StdEncoding.EncodeToString(data)}
	return c.conn.Request(protocol.VerbSessionHost, "STDIN", id).WithJSON(payload).OK()
}

// SessionHostDetach ends attachID's subscription without touching the PTY
// child (spec §1.3 invariant 4 — detach is not kill; the session keeps
// running for future re-attach).
func (c *Client) SessionHostDetach(id, attachID string) error {
	payload := struct {
		AttachID string `json:"attach_id"`
	}{AttachID: attachID}
	return c.conn.Request(protocol.VerbSessionHost, protocol.SubVerbDetach, id).WithJSON(payload).OK()
}

// SessionHostAttach opens a long-lived stream to a session-host session on
// its own connection (spec §1.3, modeled on StreamEvents). It blocks: the
// first frame is always type="attached" and is delivered via onAttached
// (attach_id + primary status, needed for subsequent Stdin/Resize/Detach
// calls); every later frame goes to onFrame, in order, until ctx is
// canceled, the session exits, or the connection drops. A "keepalive" frame
// is swallowed here rather than forwarded — callers never see it. This
// method is a dumb, read-only relay: it never itself writes stdin/resize/
// detach, matching the daemon-side transport split (stdin/resize/detach are
// separate short-lived connections via the sibling methods above).
func (c *Client) SessionHostAttach(ctx context.Context, id string, onAttached func(attachID string, isPrimary bool), onFrame func(sessionhost.Frame) error) error {
	conn, err := socket.Connect(c.conn.SocketPath())
	if err != nil {
		return fmt.Errorf("attach connect failed: %w", err)
	}
	defer conn.Close()

	stopWatch := make(chan struct{})
	defer close(stopWatch)
	go func() {
		select {
		case <-ctx.Done():
			conn.Close()
		case <-stopWatch:
		}
	}()

	w := protocol.NewWriter(conn)
	if err := w.WriteCommandWithSubVerb(protocol.VerbSessionHost, "ATTACH", []string{id}, nil); err != nil {
		return fmt.Errorf("attach send failed: %w", err)
	}

	p := protocol.NewParser(conn)
	sawAttached := false
	for {
		resp, err := p.ParseResponse()
		if err != nil {
			if ctx.Err() != nil || err == io.EOF {
				return nil
			}
			return fmt.Errorf("attach read failed: %w", err)
		}

		switch resp.Type {
		case protocol.ResponseOK:
			continue
		case protocol.ResponseErr:
			return fmt.Errorf("server error: [%s] %s", resp.Code, resp.Message)
		case protocol.ResponseEnd:
			return nil
		case protocol.ResponseChunk:
			if len(resp.Data) == 0 {
				continue
			}
			var f sessionhost.Frame
			if err := json.Unmarshal(resp.Data, &f); err != nil {
				debug.Log("client", "SessionHostAttach: failed to unmarshal frame: %v", err)
				continue
			}
			if !sawAttached {
				sawAttached = true
				var attached struct {
					AttachID  string `json:"attach_id"`
					IsPrimary bool   `json:"is_primary"`
				}
				if err := json.Unmarshal(f.Data, &attached); err != nil {
					// A malformed attach frame must not deliver an empty
					// AttachID to the caller as if it were real.
					debug.Log("client", "SessionHostAttach: failed to unmarshal attached frame: %v", err)
					continue
				}
				if onAttached != nil {
					onAttached(attached.AttachID, attached.IsPrimary)
				}
				continue
			}
			if f.Type == "keepalive" {
				continue
			}
			if err := onFrame(f); err != nil {
				return err
			}
		}
	}
}

// StopAll stops the running processes, proxies, and tunnels owned by the
// connection's bound session project. It carries an empty DirectoryFilter, so
// the daemon resolves scope from the connection's session (session-bound
// callers like the overlay/resilient client) and fails loud on an unattached
// connection. Cross-project callers use StopAllScoped with an explicit global.
func (c *Client) StopAll() (map[string]interface{}, error) {
	return c.StopAllScoped(protocol.DirectoryFilter{})
}

// StopAllScoped stops resources for the project resolved by filter. A
// connection is session-bound only after SESSION REGISTER or SESSION ATTACH,
// so a caller that may not be attached names the project (or global)
// explicitly via the filter — mirroring the other gated tools.
func (c *Client) StopAllScoped(filter protocol.DirectoryFilter) (map[string]interface{}, error) {
	return c.conn.Request("STOP-ALL").WithJSON(filter).JSON()
}

// RestartAll restarts the processes and proxies owned by the connection's
// bound session project. See StopAll for the scoping contract.
func (c *Client) RestartAll() (map[string]interface{}, error) {
	return c.RestartAllScoped(protocol.DirectoryFilter{})
}

// RestartAllScoped restarts resources for the project resolved by filter.
func (c *Client) RestartAllScoped(filter protocol.DirectoryFilter) (map[string]interface{}, error) {
	return c.conn.Request("RESTART-ALL").WithJSON(filter).JSON()
}

// ProcRestart restarts a single process by ID.
func (c *Client) ProcRestart(processID string) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbProc, protocol.SubVerbRestart, processID).JSON()
}

// ProcAutoRestartConfig holds configuration for process auto-restart.
type ProcAutoRestartConfig struct {
	MaxRestarts    int  `json:"max_restarts,omitempty"`
	OnlyOnError    bool `json:"only_on_error,omitempty"`
	RestartDelayMs int  `json:"restart_delay_ms,omitempty"`
}

// ProcAutoRestart enables, disables, or queries auto-restart for a process.
// action can be "enable", "disable", or "status".
func (c *Client) ProcAutoRestart(processID, action string, config *ProcAutoRestartConfig) (map[string]interface{}, error) {
	req := c.conn.Request(protocol.VerbProc, "AUTORESTART", processID, action)
	if config != nil {
		req = req.WithJSON(config)
	}
	return req.JSON()
}

// ProxyRestart restarts a single proxy by ID.
func (c *Client) ProxyRestart(id string) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbProxy, protocol.SubVerbRestart, id).JSON()
}

// AlertReport sends an alert report to the daemon.
func (c *Client) AlertReport(payload protocol.AlertReportPayload) error {
	return c.conn.Request(protocol.VerbAlerts, protocol.SubVerbReport).WithJSON(payload).OK()
}

// AlertQuery queries alerts from the daemon.
func (c *Client) AlertQuery(filter protocol.AlertQueryFilter) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbAlerts, protocol.SubVerbQuery).WithJSON(filter).JSON()
}

// IncidentQuery queries the incident inbox for the current session.
func (c *Client) IncidentQuery(filter protocol.IncidentQueryFilter) (*protocol.IncidentQueryResult, error) {
	raw, err := c.conn.Request(protocol.VerbIncidents, protocol.SubVerbQuery).WithJSON(filter).JSON()
	if err != nil {
		return nil, err
	}
	b, err := json.Marshal(raw)
	if err != nil {
		return nil, err
	}
	var result protocol.IncidentQueryResult
	if err := json.Unmarshal(b, &result); err != nil {
		return nil, err
	}
	return &result, nil
}

// IncidentPin pins an inbox entry so it survives band eviction and every
// retention clear until unpinned. The target is always the caller connection's
// own session inbox — there is no cross-session pin path.
func (c *Client) IncidentPin(payload protocol.IncidentPinPayload) (*protocol.IncidentPinResult, error) {
	return incidentRequest[protocol.IncidentPinResult](c, "PIN", payload)
}

// IncidentUnpin releases a pin previously created with IncidentPin.
func (c *Client) IncidentUnpin(payload protocol.IncidentPinPayload) (*protocol.IncidentPinResult, error) {
	return incidentRequest[protocol.IncidentPinResult](c, "UNPIN", payload)
}

// IncidentClear retires the caller session's current incidents. Pinned entries
// are kept and reported separately.
func (c *Client) IncidentClear() (*protocol.IncidentClearResult, error) {
	raw, err := c.conn.Request(protocol.VerbIncidents, "CLEAR").JSON()
	if err != nil {
		return nil, err
	}
	return decodeInto[protocol.IncidentClearResult](raw)
}

// incidentRequest sends an INCIDENTS sub-verb with a JSON payload and decodes
// the typed response.
func incidentRequest[T any](c *Client, sub string, payload any) (*T, error) {
	raw, err := c.conn.Request(protocol.VerbIncidents, sub).WithJSON(payload).JSON()
	if err != nil {
		return nil, err
	}
	return decodeInto[T](raw)
}

// PublishCreate validates + publishes a walkthrough and returns the share id and
// the plaintext token (returned exactly once).
func (c *Client) PublishCreate(req protocol.PublishCreateRequest) (*protocol.PublishCreateResult, error) {
	return publishRequest[protocol.PublishCreateResult](c, protocol.SubVerbCreate, req)
}

// PublishRotate mints a fresh token for a share (old token dies immediately).
func (c *Client) PublishRotate(id string) (*protocol.PublishRotateResult, error) {
	return publishRequest[protocol.PublishRotateResult](c, protocol.SubVerbRotate, protocol.PublishRotateRequest{ID: id})
}

// PublishRevoke tombstones a share; the token stops verifying immediately.
func (c *Client) PublishRevoke(id string) error {
	return c.conn.Request(protocol.VerbPublish, protocol.SubVerbRevoke).
		WithJSON(protocol.PublishRevokeRequest{ID: id}).OK()
}

// PublishStatus returns the redaction-safe status of a share (never the token).
func (c *Client) PublishStatus(id string) (*protocol.PublishShareInfo, error) {
	return publishRequest[protocol.PublishShareInfo](c, protocol.SubVerbStatus, protocol.PublishStatusRequest{ID: id})
}

// PublishList lists the caller's project-scoped shares (never the token).
func (c *Client) PublishList() (*protocol.PublishListResult, error) {
	raw, err := c.conn.Request(protocol.VerbPublish, protocol.SubVerbList).JSON()
	if err != nil {
		return nil, err
	}
	return decodeInto[protocol.PublishListResult](raw)
}

// PublishFeedback reads the owner-scoped feedback rows for a share (never the
// token). id is the viewer-safe share id; cursor/limit paginate. Ownership is
// enforced daemon-side — a share owned by another project is reported not-found.
func (c *Client) PublishFeedback(id, cursor string, limit int) (*protocol.PublishFeedbackResult, error) {
	return publishRequest[protocol.PublishFeedbackResult](c, protocol.SubVerbFeedback,
		protocol.PublishFeedbackRequest{ID: id, Cursor: cursor, Limit: limit})
}

// publishRequest sends a PUBLISH sub-verb with a JSON payload and decodes the
// typed response.
func publishRequest[T any](c *Client, sub string, payload any) (*T, error) {
	raw, err := c.conn.Request(protocol.VerbPublish, sub).WithJSON(payload).JSON()
	if err != nil {
		return nil, err
	}
	return decodeInto[T](raw)
}

// decodeInto re-marshals a decoded generic JSON value into a typed struct.
func decodeInto[T any](raw any) (*T, error) {
	b, err := json.Marshal(raw)
	if err != nil {
		return nil, err
	}
	var out T
	if err := json.Unmarshal(b, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// StartupLog queries the startup log from the daemon. The dirFilter carries
// the session-scope fields (Global / SessionCode / Directory) the daemon's
// STARTUP-LOG handler routes through resolveProjectScope; a non-global call
// with no resolvable project is rejected fail-loud daemon-side.
func (c *Client) StartupLog(limit int, dirFilter protocol.DirectoryFilter) (map[string]interface{}, error) {
	payload := map[string]interface{}{"limit": limit}
	if global, specified := dirFilter.GlobalSetting(); specified {
		payload["global"] = global
	}
	if dirFilter.SessionCode != "" {
		payload["session_code"] = dirFilter.SessionCode
	}
	if dirFilter.Directory != "" {
		payload["directory"] = dirFilter.Directory
	}
	return c.conn.Request(protocol.VerbAlerts, protocol.SubVerbStartupLog).
		WithJSON(payload).JSON()
}

// Doctor runs health checks and returns a diagnostic report. The project path
// is a filesystem path (can contain spaces) so it rides the JSON data frame,
// not a command arg.
func (c *Client) Doctor(projectPath string) (map[string]interface{}, error) {
	req := c.conn.Request(protocol.VerbDoctor)
	if projectPath != "" {
		req = req.WithJSON(map[string]interface{}{"directory": projectPath})
	}
	return req.JSON()
}

// ScriptList lists all scripts for a project directory.
func (c *Client) ScriptList(projectPath string) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbScript, protocol.SubVerbList).
		WithJSON(map[string]interface{}{"directory": projectPath}).JSON()
}

// ScriptGet retrieves full detail for a named script.
func (c *Client) ScriptGet(name, projectPath string) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbScript, protocol.SubVerbGet, name).
		WithJSON(map[string]interface{}{"directory": projectPath}).JSON()
}

// ScriptOutput retrieves output history for a named script.
func (c *Client) ScriptOutput(name, projectPath string, tail int) (map[string]interface{}, error) {
	payload := map[string]interface{}{"directory": projectPath}
	if tail > 0 {
		payload["tail"] = tail
	}
	return c.conn.Request(protocol.VerbScript, protocol.SubVerbOutput, name).
		WithJSON(payload).JSON()
}

// ScriptRestart restarts a script by name.
func (c *Client) ScriptRestart(name, projectPath string) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbScript, protocol.SubVerbRestart, name).
		WithJSON(map[string]interface{}{"directory": projectPath}).JSON()
}

// ScriptStop stops a script by name.
func (c *Client) ScriptStop(name, projectPath string) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbScript, protocol.SubVerbStop, name).
		WithJSON(map[string]interface{}{"directory": projectPath}).JSON()
}

// AutostartClearPorts kills port blockers and resumes autostart for a project.
func (c *Client) AutostartClearPorts(projectPath string) (map[string]interface{}, error) {
	return c.pathRequest(protocol.VerbAutostart, protocol.SubVerbClearPorts, projectPath).JSON()
}

// AutostartContinue resumes autostart without killing port blockers.
func (c *Client) AutostartContinue(projectPath string) (map[string]interface{}, error) {
	return c.pathRequest(protocol.VerbAutostart, protocol.SubVerbContinue, projectPath).JSON()
}

// AutostartRun triggers a non-interactive autostart run for a project path.
// Used by the MCP InitializedHandler in channel mode. The daemon-side handler
// overrides port-conflict "prompt" to "skip" because there is no stdin.
func (c *Client) AutostartRun(projectPath string) (map[string]interface{}, error) {
	cfg := protocol.AutostartRunConfig{
		ProjectPath:    projectPath,
		NonInteractive: true,
	}
	return c.conn.Request(protocol.VerbAutostart, protocol.SubVerbAutostartRun).WithJSON(cfg).JSON()
}

// AutostartReconcile live-applies the current .agnt.kdl to a project's running
// scripts (start added, stop removed, restart changed) without a daemon or
// session restart. Returns the reconcile plan the daemon executed.
func (c *Client) AutostartReconcile(projectPath string) (map[string]interface{}, error) {
	return c.pathRequest(protocol.VerbAutostart, protocol.SubVerbReconcile, projectPath).JSON()
}

// HookSend enqueues a Claude Code hook event in the daemon's ring buffer and
// returns as fast as possible. The protocol is fire-and-ack: the daemon's
// verb handler pushes the event into an in-memory ring buffer and replies OK
// synchronously off the drain path, so the CLI's wall-clock cost is
// dominated by the connect + write + single-line read.
//
// The total operation is bounded by hookSendDeadline. On deadline, refused
// connection, or EAGAIN we return a typed sentinel error so the CLI can map
// it to silent exit 0 — hooks must never block Claude's tool call with a
// visible error.
//
// Unlike the rest of this client HookSend does NOT reuse Client.conn. The
// shared Conn does not expose SetWriteDeadline on its underlying socket, and
// the hook hot path needs a deadline strictly scoped to this one call so
// that a slow or wedged daemon on a previous request cannot stretch into the
// hook. A dedicated short-lived socket is the cleanest way to get that
// containment on both Unix and Windows.
func (c *Client) HookSend(ctx context.Context, event string, payloadJSON json.RawMessage, tags map[string]string) error {
	if event == "" {
		return fmt.Errorf("HookSend: event required")
	}

	// Scope the deadline to the caller's context as well. If the caller
	// cancels (e.g. Claude killed the hook process) we want to bail out
	// immediately regardless of the 50ms budget.
	deadline := time.Now().Add(hookSendDeadline)
	if d, ok := ctx.Deadline(); ok && d.Before(deadline) {
		deadline = d
	}

	conn, err := socket.Connect(c.conn.SocketPath())
	if err != nil {
		return mapHookSendError(err)
	}
	defer conn.Close()

	// Single deadline covers both the outbound write and the OK ack. The
	// daemon handler is non-blocking (ring buffer push + write OK), so the
	// ack ought to return within a microsecond or two of the write
	// completing. If it doesn't, we want to bail out, not wait.
	if err := conn.SetDeadline(deadline); err != nil {
		return mapHookSendError(err)
	}

	payload := protocol.HookPayload{
		Event:   event,
		Payload: payloadJSON,
		Tags:    tags,
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("HookSend: marshal payload: %w", err)
	}

	w := protocol.NewWriter(conn)
	if err := w.WriteCommandWithSubVerb(protocol.VerbHook, "", nil, body); err != nil {
		return mapHookSendError(err)
	}

	p := protocol.NewParser(conn)
	resp, err := p.ParseResponse()
	if err != nil {
		return mapHookSendError(err)
	}

	switch resp.Type {
	case protocol.ResponseOK:
		return nil
	case protocol.ResponseErr:
		return fmt.Errorf("HookSend: daemon error: [%s] %s", resp.Code, resp.Message)
	default:
		return fmt.Errorf("HookSend: unexpected response type %q", resp.Type)
	}
}

// mapHookSendError translates a raw network/io error into the appropriate
// sentinel the CLI can test against. Keep this tight: we only want to hide
// the specific "daemon isn't talking to us in time" cases. Anything else
// (e.g. malformed data, server error) falls through as a wrapped error and
// the CLI will surface it on its verbose path.
func mapHookSendError(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, io.EOF) {
		return fmt.Errorf("%w: %v", ErrHookDaemonDown, err)
	}
	// socket.Connect reports a missing or refusing socket as the bare
	// ErrSocketNotFound sentinel, so that is the usual "daemon down" form.
	if errors.Is(err, ErrSocketNotFound) || errors.Is(err, syscall.ECONNREFUSED) || errors.Is(err, syscall.ENOENT) {
		return fmt.Errorf("%w: %v", ErrHookDaemonDown, err)
	}
	if errors.Is(err, syscall.EAGAIN) || errors.Is(err, syscall.EWOULDBLOCK) {
		return fmt.Errorf("%w: %v", ErrHookDeadline, err)
	}
	// errors.As, not a type assertion: a deadline that fires after part of the
	// ack was read arrives wrapped in protocol.PartialFrameError.
	var netErr net.Error
	if errors.As(err, &netErr) && netErr.Timeout() {
		return fmt.Errorf("%w: %v", ErrHookDeadline, err)
	}
	// Fall through: unknown error, surface it verbatim so the CLI's
	// verbose path can print it.
	return err
}

// StreamEvents opens a long-lived event stream from the daemon.
// It creates a dedicated connection and calls handler for each event received.
// The stream runs until ctx is cancelled or the connection drops.
func (c *Client) StreamEvents(ctx context.Context, filter protocol.StreamEventFilter, handler func(proxy.LogEntry) error) error {
	conn, err := socket.Connect(c.conn.SocketPath())
	if err != nil {
		return fmt.Errorf("stream connect failed: %w", err)
	}
	defer conn.Close()

	w := protocol.NewWriter(conn)
	filterData, _ := json.Marshal(filter)
	if err := w.WriteCommandWithSubVerb(protocol.VerbStreamEvents, "", nil, filterData); err != nil {
		return fmt.Errorf("stream send failed: %w", err)
	}

	p := protocol.NewParser(conn)
	for {
		select {
		case <-ctx.Done():
			return nil
		default:
		}

		conn.SetReadDeadline(time.Now().Add(5 * time.Second))

		resp, err := p.ParseResponse()
		if err != nil {
			if netErr, ok := err.(net.Error); ok && netErr.Timeout() {
				continue
			}
			if err == io.EOF {
				return nil
			}
			if ctx.Err() != nil {
				return nil
			}
			return fmt.Errorf("stream read failed: %w", err)
		}

		switch resp.Type {
		case protocol.ResponseOK:
			continue
		case protocol.ResponseChunk:
			if len(resp.Data) > 0 {
				if string(resp.Data) == `{"type":"keepalive"}` {
					continue
				}
				var entry proxy.LogEntry
				if err := json.Unmarshal(resp.Data, &entry); err != nil {
					debug.Log("client", "StreamEvents: failed to unmarshal event: %v", err)
					continue
				}
				if err := handler(entry); err != nil {
					return err
				}
			}
		case protocol.ResponseEnd:
			return nil
		case protocol.ResponseErr:
			return fmt.Errorf("server error: [%s] %s", resp.Code, resp.Message)
		}
	}
}

// ProxyFlowStart starts a flow recording named name on a proxy.
func (c *Client) ProxyFlowStart(id, name string) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbProxy, protocol.SubVerbFlowStart, id).WithJSON(map[string]string{"name": name}).JSON()
}

// ProxyFlowStop ends a proxy's flow recording and returns it.
func (c *Client) ProxyFlowStop(id string) (*proxy.FlowRecording, error) {
	m, err := c.conn.Request(protocol.VerbProxy, protocol.SubVerbFlowStop, id).JSON()
	if err != nil {
		return nil, err
	}
	raw, err := json.Marshal(m)
	if err != nil {
		return nil, err
	}
	var rec proxy.FlowRecording
	if err := json.Unmarshal(raw, &rec); err != nil {
		return nil, err
	}
	return &rec, nil
}

// ProxyInventoryStart starts a UI inventory named name on a proxy.
func (c *Client) ProxyInventoryStart(id, name string) error {
	_, err := c.conn.Request(protocol.VerbProxy, protocol.SubVerbInventoryStart, id).WithJSON(map[string]string{"name": name}).JSON()
	return err
}

// ProxyInventoryStop ends a proxy's UI inventory. The daemon analyses and
// saves it; the reply names where.
func (c *Client) ProxyInventoryStop(id string, discard bool) (*uiinventory.Summary, error) {
	raw, err := c.conn.Request(protocol.VerbProxy, protocol.SubVerbInventoryStop, id).WithJSON(map[string]bool{"discard": discard}).Bytes()
	if err != nil {
		return nil, err
	}
	var s uiinventory.Summary
	if err := json.Unmarshal(raw, &s); err != nil {
		return nil, err
	}
	return &s, nil
}

// ProxyInventoryStatus reports a proxy's running UI inventory.
func (c *Client) ProxyInventoryStatus(id string) (*proxy.InventoryStatusInfo, error) {
	raw, err := c.conn.Request(protocol.VerbProxy, protocol.SubVerbInventoryState, id).Bytes()
	if err != nil {
		return nil, err
	}
	var s proxy.InventoryStatusInfo
	if err := json.Unmarshal(raw, &s); err != nil {
		return nil, err
	}
	return &s, nil
}

// ProxyReplayStart starts a replaytest recording named name on a proxy: from
// now the proxy keeps whole, decoded documents and API/data responses.
func (c *Client) ProxyReplayStart(id, name string) error {
	_, err := c.conn.Request(protocol.VerbProxy, protocol.SubVerbReplayStart, id).WithJSON(map[string]string{"name": name}).JSON()
	return err
}

// ProxyReplayStop ends a proxy's replaytest recording and returns it.
func (c *Client) ProxyReplayStop(id, name string) (*proxy.ReplayRecording, error) {
	raw, err := c.conn.Request(protocol.VerbProxy, protocol.SubVerbReplayStop, id, name).Bytes()
	if err != nil {
		return nil, err
	}
	var rec proxy.ReplayRecording
	if err := json.Unmarshal(raw, &rec); err != nil {
		return nil, err
	}
	return &rec, nil
}

// ProxyFlowStatus reports a proxy's running flow recording.
func (c *Client) ProxyFlowStatus(id string) (map[string]interface{}, error) {
	return c.conn.Request(protocol.VerbProxy, protocol.SubVerbFlowStatus, id).JSON()
}

// ProxySecProbe starts the active API security baseline against a proxy's own
// upstream and returns the run's status; follow it with ProxySecStatus.
func (c *Client) ProxySecProbe(id string, payload any) (*secaudit.RunStatus, error) {
	return c.secRun(c.conn.Request(protocol.VerbProxy, protocol.SubVerbSecProbe, id).WithJSON(payload).Bytes())
}

// ProxySecStatus reports the proxy's security probe: progress, then the report.
func (c *Client) ProxySecStatus(id string) (*secaudit.RunStatus, error) {
	return c.secRun(c.conn.Request(protocol.VerbProxy, protocol.SubVerbSecStatus, id).Bytes())
}

// ProxySecCancel cancels the proxy's security probe.
func (c *Client) ProxySecCancel(id string) (*secaudit.RunStatus, error) {
	return c.secRun(c.conn.Request(protocol.VerbProxy, protocol.SubVerbSecCancel, id).Bytes())
}

func (c *Client) secRun(raw []byte, err error) (*secaudit.RunStatus, error) {
	if err != nil {
		return nil, err
	}
	var st secaudit.RunStatus
	if err := json.Unmarshal(raw, &st); err != nil {
		return nil, err
	}
	return &st, nil
}

// The shared IPC deadline is 30s. Scoped verification needs room for
// preflight and one full timeout per provider without blocking other calls.
// Preserve the original connection when it supplies the implicit session.
func (c *Client) crawlConnection(action string, filter protocol.DirectoryFilter) *client.Conn {
	if filter.SessionCode == "" && filter.Directory == "" {
		return c.conn
	}
	var budget time.Duration
	switch action {
	case "START", "VERIFY":
		budget = time.Minute + time.Duration(len(config.CrawlProviders())*config.MaxCanaryTimeout)*time.Second
	case "DRIVE":
		budget = 120 * time.Second
	case "END":
		budget = 150 * time.Second
	default:
		return c.conn
	}
	return client.NewConn(client.WithSocketPath(c.SocketPath()), client.WithTimeout(budget))
}

// Crawl checks or verifies one project's crawl environment.
func (c *Client) Crawl(action string, filter protocol.DirectoryFilter, proxyID string, seed uint64) (map[string]any, error) {
	payload := outboxScope(filter)
	payload["proxy_id"] = proxyID
	payload["seed"] = seed
	conn := c.crawlConnection(action, filter)
	if conn != c.conn {
		defer conn.Close()
	}
	return conn.Request(protocol.VerbCrawl, action).WithJSON(payload).JSON()
}
