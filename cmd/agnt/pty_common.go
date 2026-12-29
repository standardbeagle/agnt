package main

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/spf13/cobra"
	"golang.org/x/term"

	"github.com/standardbeagle/agnt/internal/agentadapter"
	"github.com/standardbeagle/agnt/internal/agntprompt"
	"github.com/standardbeagle/agnt/internal/aichannel"
	"github.com/standardbeagle/agnt/internal/beagleterm"
	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/daemon"
	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/debug"
	"github.com/standardbeagle/agnt/internal/overlay"
	"github.com/standardbeagle/agnt/internal/pathutil"
	"github.com/standardbeagle/agnt/internal/project"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/selflog"
	"github.com/standardbeagle/agnt/internal/shims"
	"github.com/standardbeagle/agnt/internal/tools"
	"github.com/standardbeagle/agnt/internal/winapp"
)

// portConflictInfo describes a port conflict detected during autostart.
type portConflictInfo struct {
	ScriptName  string
	Port        int
	PIDs        []int
	ProcessName string
}

// daemonSessionHandle manages the daemon connection and session registration.
// It encapsulates the resilient client, heartbeat goroutine, and session state.
type daemonSessionHandle struct {
	// mu guards client and closed. Registration runs in a goroutine, so the
	// client is published after the handle is handed to the caller — and Close
	// can arrive before that.
	mu     sync.Mutex
	closed bool

	client        *daemonclient.ResilientClient
	heartbeatOnce sync.Once
	// heartbeatStop is allocated at handle construction (before the handle is
	// shared), so Close can never race a nil channel with the registration
	// goroutine that starts the heartbeat loop.
	heartbeatStop     chan struct{}
	sessionCode       string
	sessionRegistered atomic.Bool

	// Completion signaling for async registration
	registrationDone chan struct{}
	// registrationErr records why the session failed to connect or register,
	// if it did. Written by the registration goroutine before closing
	// registrationDone (happens-before the WaitRegistered reader), read by
	// status printers. Surfaced to the user instead of being swallowed.
	registrationErr  error
	autostartScripts []string // scripts successfully started
	autostartProxies []string // proxies successfully started
	autostartErrors  []string // errors encountered during autostart
	autostartStatus  string
	autostartHandle  string
	portConflicts    []portConflictInfo
	portsCleared     []portConflictInfo
	projectPath      string

	// Activity and preview broadcasts are called from the PTY output path, so
	// they hand off to these instead of waiting on a daemon round trip.
	activitySend latestSender
	previewSend  latestSender
}

// latestSender runs sends one at a time off the caller's goroutine, keeping
// only the newest pending one: a slow receiver gets the current state, in
// order, instead of a backlog. The zero value is ready to use.
type latestSender struct {
	mu      sync.Mutex
	pending func()
	running bool
}

// Send queues f, replacing any send not yet started, and returns at once.
func (s *latestSender) Send(f func()) {
	s.mu.Lock()
	s.pending = f
	if s.running {
		s.mu.Unlock()
		return
	}
	s.running = true
	s.mu.Unlock()
	go func() {
		for {
			s.mu.Lock()
			next := s.pending
			s.pending = nil
			if next == nil {
				s.running = false
				s.mu.Unlock()
				return
			}
			s.mu.Unlock()
			next()
		}
	}()
}

// adoptClient hands the registration goroutine's client to the handle. It
// reports false when the handle is already closed, in which case the caller owns
// the client and must close it: Close ran before the client existed, so it saw
// nothing to close, and nothing else ever will.
func (h *daemonSessionHandle) adoptClient(c *daemonclient.ResilientClient) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed {
		return false
	}
	h.client = c
	return true
}

// takeClient claims the client for shutdown, marking the handle closed so a
// registration goroutine still in flight closes its own client instead.
func (h *daemonSessionHandle) takeClient() *daemonclient.ResilientClient {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.closed = true
	c := h.client
	h.client = nil
	return c
}

// Close cleans up daemon session resources.
// Stops heartbeat, unregisters session, and closes the client connection.
//
// Registration runs in a goroutine, so Close can land before the client exists.
// It used to read h.client directly and find nil, leaving the client — and its
// reconnect loop, which retries for the life of the process — running forever.
// Marking the handle closed makes the registration goroutine dispose of its own
// client instead. Close is idempotent.
func (h *daemonSessionHandle) Close() {
	if h == nil {
		return
	}
	// Stop heartbeat
	h.heartbeatOnce.Do(func() {
		close(h.heartbeatStop)
	})

	client := h.takeClient()
	if client == nil {
		return
	}
	if h.sessionRegistered.Load() {
		_ = client.SessionUnregister(h.sessionCode)
	}
	client.Close()
}

// currentClient returns the live client, or nil once Close has taken it.
func (h *daemonSessionHandle) currentClient() *daemonclient.ResilientClient {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.client
}

// WaitRegistered blocks until the registration goroutine completes or the timeout expires.
// Returns true if registration completed within the timeout.
func (h *daemonSessionHandle) WaitRegistered(timeout time.Duration) bool {
	if h == nil || h.registrationDone == nil {
		return false
	}
	select {
	case <-h.registrationDone:
		return true
	case <-time.After(timeout):
		return false
	}
}

// IsConnected returns true if the daemon client is connected.
func (h *daemonSessionHandle) IsConnected() bool {
	if h == nil {
		return false
	}
	c := h.currentClient()
	return c != nil && c.IsConnected()
}

// BroadcastActivity sends activity state to the daemon without blocking the
// caller (the PTY write path).
func (h *daemonSessionHandle) BroadcastActivity(active bool) {
	if h == nil {
		return
	}
	h.activitySend.Send(func() {
		if h.IsConnected() {
			if c := h.currentClient(); c != nil {
				_ = c.BroadcastActivity(active)
			}
		}
	})
}

// SetForwarding tells the daemon to pause/resume agent-inbound push (incident
// digest pings) for this session. Best-effort; the in-process PTY gate is the
// primary path and does not depend on this succeeding.
func (h *daemonSessionHandle) SetForwarding(paused bool) {
	if h.IsConnected() {
		if c := h.currentClient(); c != nil {
			_ = c.SetForwarding(paused)
		}
	}
}

// BroadcastOutputPreview sends output preview lines to the daemon without
// blocking the caller; a newer preview supersedes one not yet sent.
func (h *daemonSessionHandle) BroadcastOutputPreview(lines []string, throbber string) {
	if h == nil {
		return
	}
	h.previewSend.Send(func() {
		if h.IsConnected() {
			if c := h.currentClient(); c != nil {
				_ = c.BroadcastOutputPreview(lines, throbber)
			}
		}
	})
}

// daemonSessionConfig contains configuration for daemon session registration.
type daemonSessionConfig struct {
	SessionCode       string
	OverlayEndpoint   string
	ProjectPath       string
	Command           string
	CmdArgs           []string
	SocketPath        string
	SkipAutostart     bool
	HeartbeatInterval time.Duration
	// SessionPGID is the POSIX process group ID of the PTY child (the
	// session leader). The daemon uses it at session cleanup time to
	// reap every descendant the coding agent spawned via non-interactive
	// bash (`npm run dev &` etc.) that the daemon has no explicit handle
	// on. Zero on Windows (the Job Object held by this process contains
	// the subtree there) or when the caller cannot determine a pgid.
	SessionPGID int
	// SessionJobHandle is a legacy wire field and is always sent as 0.
	// A handle value only means something in the process that created
	// it, so the daemon never acts on one; the Job Object stays in this
	// process and KILL_ON_JOB_CLOSE contains the subtree.
	SessionJobHandle uint64
}

// registerShims refreshes the project's shim bin dir and records it with
// the daemon so shutdown/session-end/watcher cleanup can find it. Best-
// effort: a daemon without the SHIM verb (older binary) just errors and
// the shims still work via fail-open passthrough.
func registerShims(client *daemonclient.Client, cfg daemonSessionConfig) {
	binDir, err := shims.Ensure(cfg.ProjectPath)
	if err != nil || binDir == "" {
		return
	}
	_ = client.ShimRegister(protocol.ShimRegisterRequest{
		ProjectPath: cfg.ProjectPath,
		BinDir:      binDir,
		SessionCode: cfg.SessionCode,
	})
}

// startDaemonSession starts daemon connection and session registration in a goroutine.
// Returns a handle that can be used to interact with the daemon and must be closed when done.
// The registration happens asynchronously; use handle.WaitRegistered() to block until complete.
func startDaemonSession(ctx context.Context, cfg daemonSessionConfig) *daemonSessionHandle {
	handle := &daemonSessionHandle{
		sessionCode:      cfg.SessionCode,
		registrationDone: make(chan struct{}),
		heartbeatStop:    make(chan struct{}),
	}

	go func() {
		defer close(handle.registrationDone)

		config := daemonclient.DefaultResilientClientConfig()
		if cfg.SocketPath != "" {
			config.AutoStartConfig.SocketPath = cfg.SocketPath
		}

		// Re-register session when connection is restored after daemon restart.
		// Session registration handles per-project overlay endpoint scoping.
		config.OnReconnect = func(client *daemonclient.Client) error {
			_, _ = client.SessionRegisterWithContainment(cfg.SessionCode, cfg.OverlayEndpoint, cfg.ProjectPath, cfg.Command, cfg.CmdArgs, cfg.SessionPGID, cfg.SessionJobHandle)
			registerShims(client, cfg)
			return nil
		}

		client := daemonclient.NewResilientClient(config)
		if !handle.adoptClient(client) {
			// Close beat us here; nobody else will ever close this client.
			client.Close()
			return
		}
		if err := client.Connect(); err != nil {
			// Connection is best-effort, but record why so the status
			// printer can tell the user rather than a bare "not available".
			handle.registrationErr = fmt.Errorf("connect: %w", err)
			debug.Log("daemon", "session connect failed: %v", err)
			return
		}

		// Register session with daemon (autostart and overlay scoping happen server-side)
		result, err := client.SessionRegisterWithContainment(cfg.SessionCode, cfg.OverlayEndpoint, cfg.ProjectPath, cfg.Command, cfg.CmdArgs, cfg.SessionPGID, cfg.SessionJobHandle)
		if err != nil {
			handle.registrationErr = fmt.Errorf("register: %w", err)
			debug.Log("daemon", "session register failed: %v", err)
			return
		}

		handle.sessionRegistered.Store(true)
		handle.projectPath = cfg.ProjectPath
		registerShims(client.Client(), cfg)
		if result != nil {
			if status, ok := result["status"].(string); ok {
				handle.autostartStatus = status
			}
			if autostartHandle, ok := result["autostart_handle"].(string); ok {
				handle.autostartHandle = autostartHandle
			}
		}

		// Capture autostart results
		if result != nil && !cfg.SkipAutostart {
			if autostart, ok := result["autostart"].(map[string]interface{}); ok {
				if scripts, ok := autostart["scripts"].([]interface{}); ok {
					for _, s := range scripts {
						if str, ok := s.(string); ok {
							handle.autostartScripts = append(handle.autostartScripts, str)
						}
					}
				}
				if proxies, ok := autostart["proxies"].([]interface{}); ok {
					for _, p := range proxies {
						if str, ok := p.(string); ok {
							handle.autostartProxies = append(handle.autostartProxies, str)
						}
					}
				}
				if errs, ok := autostart["errors"].([]interface{}); ok {
					for _, e := range errs {
						if str, ok := e.(string); ok {
							handle.autostartErrors = append(handle.autostartErrors, str)
						}
					}
				}
				if conflicts, ok := autostart["port_conflicts"].([]interface{}); ok {
					for _, c := range conflicts {
						if cm, ok := c.(map[string]interface{}); ok {
							info := portConflictInfo{}
							if s, ok := cm["script_name"].(string); ok {
								info.ScriptName = s
							}
							if p, ok := cm["port"].(float64); ok {
								info.Port = int(p)
							}
							if s, ok := cm["process_name"].(string); ok {
								info.ProcessName = s
							}
							if pids, ok := cm["pids"].([]interface{}); ok {
								for _, p := range pids {
									if pid, ok := p.(float64); ok {
										info.PIDs = append(info.PIDs, int(pid))
									}
								}
							}
							handle.portConflicts = append(handle.portConflicts, info)
						}
					}
				}
				if cleared, ok := autostart["ports_cleared"].([]interface{}); ok {
					for _, c := range cleared {
						if cm, ok := c.(map[string]interface{}); ok {
							info := portConflictInfo{}
							if s, ok := cm["script_name"].(string); ok {
								info.ScriptName = s
							}
							if p, ok := cm["port"].(float64); ok {
								info.Port = int(p)
							}
							if s, ok := cm["process_name"].(string); ok {
								info.ProcessName = s
							}
							handle.portsCleared = append(handle.portsCleared, info)
						}
					}
				}
			}
		}

		// Start heartbeat goroutine
		interval := cfg.HeartbeatInterval
		if interval == 0 {
			interval = 30 * time.Second
		}
		go func() {
			ticker := time.NewTicker(interval)
			defer ticker.Stop()
			for {
				select {
				case <-handle.heartbeatStop:
					return
				case <-ctx.Done():
					return
				case <-ticker.C:
					if handle.IsConnected() {
						_ = client.SessionHeartbeat(cfg.SessionCode)
					}
				}
			}
		}()
	}()

	return handle
}

// mergeAutostartResult updates the handle with results from the resumed autostart.
func mergeAutostartResult(handle *daemonSessionHandle, result map[string]interface{}) {
	if result == nil {
		return
	}
	if scripts, ok := result["scripts"].([]interface{}); ok {
		for _, s := range scripts {
			if str, ok := s.(string); ok {
				handle.autostartScripts = append(handle.autostartScripts, str)
			}
		}
	}
	if proxies, ok := result["proxies"].([]interface{}); ok {
		for _, p := range proxies {
			if str, ok := p.(string); ok {
				handle.autostartProxies = append(handle.autostartProxies, str)
			}
		}
	}
	if errs, ok := result["errors"].([]interface{}); ok {
		for _, e := range errs {
			if str, ok := e.(string); ok {
				handle.autostartErrors = append(handle.autostartErrors, str)
			}
		}
	}
}

// printAutostartProgressNotice emits the "autostart still in progress, nothing
// to show yet" line — e.g. "[agnt] autostart starting for ai-storyteller —
// check `daemon startup_log` or `proc list` for progress".
//
// It fires only when the daemon reported a non-terminal status (anything other
// than "" or "done") AND nothing else was surfaced to the user (no started
// scripts/proxies, no errors, no port conflicts). In that case the message is
// pure progress noise, so it is gated behind debug mode (`--debug` /
// AGNT_DEBUG). A normal session shows nothing here.
//
// The visible string is assembled from daemon-supplied `autostartStatus`
// ("starting", ...) and the project basename, so grepping for the whole line
// finds nothing — search for this function or "autostart status" instead.
func printAutostartProgressNotice(notify overlay.Notifier, handle *daemonSessionHandle, started []string, hasErrors bool) {
	if !debug.IsEnabled() {
		return
	}
	inProgress := handle.autostartStatus != "" && handle.autostartStatus != "done"
	nothingSurfaced := len(started) == 0 && !hasErrors && len(handle.portConflicts) == 0
	if !inProgress || !nothingSurfaced {
		return
	}
	msg := "autostart " + handle.autostartStatus
	if handle.autostartHandle != "" {
		msg += " for " + filepath.Base(handle.autostartHandle)
	}
	notify.Notify(overlay.Notification{ID: "autostart-progress", Level: overlay.LevelInfo,
		Text: msg + " — check `daemon startup_log` or `proc list` for progress"})
}

// displayAutostartResults waits for daemon registration to complete and
// reports autostart results through notify (one-line outcomes: started
// set, cleared ports, registration failures). Only the interactive
// port-conflict prompt and the multi-line autostart error dump still write
// to w, the gated terminal writer, because a notification row cannot hold
// a prompt or a captured output block.
//
// stdin is the session's single stdin owner (the input router, or the raw
// relay under --no-overlay); the prompt borrows input through its modal
// capture and never reads os.Stdin itself. A nil stdin means there is no way
// to ask, which declines.
func displayAutostartResults(handle *daemonSessionHandle, notify overlay.Notifier, stdin stdinModal, w io.Writer, timeout time.Duration) {
	if handle == nil {
		return
	}
	if !handle.WaitRegistered(timeout) {
		notify.Notify(overlay.Notification{Level: overlay.LevelError,
			Text: fmt.Sprintf("daemon session registration timed out after %s — autostart and project-scoped startup logs may not run until the daemon session registers", timeout)})
		return
	}
	if handle.registrationErr != nil {
		notify.Notify(overlay.Notification{Level: overlay.LevelError,
			Text: fmt.Sprintf("daemon session unavailable: %v — autostart and project-scoped startup logs will not run until the daemon session registers", handle.registrationErr)})
		return
	}

	// Show auto-cleared ports (auto-kill mode)
	for _, c := range handle.portsCleared {
		notify.Notify(overlay.Notification{Level: overlay.LevelWarn,
			Text: fmt.Sprintf("cleared port %d (was: %s PID %v)", c.Port, c.ProcessName, c.PIDs)})
	}

	// Handle port conflicts (prompt mode)
	if len(handle.portConflicts) > 0 {
		fmt.Fprintf(w, "\x1b[33m[agnt] port conflicts detected:\x1b[0m\r\n")
		for _, c := range handle.portConflicts {
			fmt.Fprintf(w, "\x1b[33m  %d (%s) <- %s (PID %v)\x1b[0m\r\n", c.Port, c.ScriptName, c.ProcessName, c.PIDs)
		}
		// Take ownership of input for the answer keystroke BEFORE showing the
		// prompt. The session's stdin owner is the sole reader of stdin in
		// every mode; routing the prompt through its modal channel is what
		// keeps a second reader from racing it for the byte. Capture can
		// begin before the owner's loop is running — the first byte it reads
		// is diverted either way.
		var modalCh <-chan byte
		if stdin != nil {
			modalCh = stdin.BeginModalCapture()
		}

		fmt.Fprintf(w, "\x1b[33m  Kill all blocking processes? [Y/n] \x1b[0m")

		// Killing another process is destructive and must never happen
		// unattended, so every path that is not an explicit keypress means
		// "decline" (proceed without killing), not the [Y] default: no
		// keypress within the window, or no stdin owner to ask through. An
		// awake developer who wants the kill still presses Enter/Y.
		answer := byte('n')
		if stdin != nil {
			select {
			case b := <-modalCh:
				answer = 'Y'
				if b != '\n' && b != '\r' {
					answer = b
				}
			case <-time.After(timeout):
			}
			stdin.EndModalCapture()
		}

		if answer == 'n' || answer == 'N' {
			fmt.Fprintf(w, "\r\n\x1b[2m[agnt] proceeding without killing -- scripts may fail to bind\x1b[0m\r\n")
			if hc := handle.currentClient(); hc != nil && handle.IsConnected() {
				var result map[string]interface{}
				_ = hc.WithClient(func(c *daemonclient.Client) error {
					var err error
					result, err = c.AutostartContinue(handle.projectPath)
					return err
				})
				mergeAutostartResult(handle, result)
			}
		} else {
			fmt.Fprintf(w, "\r\n")
			if hc := handle.currentClient(); hc != nil && handle.IsConnected() {
				var result map[string]interface{}
				_ = hc.WithClient(func(c *daemonclient.Client) error {
					var err error
					result, err = c.AutostartClearPorts(handle.projectPath)
					return err
				})
				mergeAutostartResult(handle, result)
			}
		}
	}

	started := append(handle.autostartScripts, handle.autostartProxies...)
	hasErrors := len(handle.autostartErrors) > 0
	printAutostartProgressNotice(notify, handle, started, hasErrors)

	if len(started) > 0 {
		msg := "auto-started: " + strings.Join(started, ", ")
		level := overlay.LevelInfo
		if hasErrors {
			msg += fmt.Sprintf(" (%d errors)", len(handle.autostartErrors))
			level = overlay.LevelWarn
		}
		notify.Notify(overlay.Notification{ID: "autostart-summary", Level: level, Text: msg})
	}

	// Errors still go to the terminal since they need multiple lines
	for _, e := range handle.autostartErrors {
		lines := strings.SplitN(e, "\n", 2)
		summary := lines[0]
		fmt.Fprintf(w, "\x1b[31m[agnt] autostart error: %s\x1b[0m\r\n", summary)
		if len(lines) > 1 && strings.TrimSpace(lines[1]) != "" {
			for _, outputLine := range strings.Split(strings.TrimSpace(lines[1]), "\n") {
				fmt.Fprintf(w, "\x1b[2m  | %s\x1b[0m\r\n", outputLine)
			}
		}
	}
	if hasErrors {
		fmt.Fprintf(w, "\x1b[33m[agnt] tip: run the failed command directly to see full output, or use get_incidents for details\x1b[0m\r\n")
	}
}

// setupAlertScanner creates an AlertScanner from .agnt.kdl config.
// Returns nil if alerts are disabled or config can't be loaded.
// If daemonHandle is non-nil, alerts are also pushed to the daemon's alert store
// so they can be queried by the get_incidents MCP tool.
//
// onDelivered, when non-nil, is told about every batch text injected into the
// agent and its match count. It is called from the queue's delivery callback,
// after every gate, so a mirror (BeagleTerm) sees exactly what the agent saw.
func setupAlertScanner(projectPath, sessionCode string, netOverlay *Overlay, daemonHandle *daemonSessionHandle, actState func() overlay.ActivityState, onDelivered func(text string, count int)) *overlay.AlertScanner {
	agntCfg, err := loadResolvedConfig(projectPath)
	if err != nil {
		// No silent default substitution: a broken config must not quietly
		// change alert behavior. Skip the feature loudly.
		notifyUser(overlay.LevelWarn, "alerts disabled: failed to load config for alert scanner: %v", err)
		return nil
	}

	// Check if alerts are explicitly disabled
	if agntCfg.Alerts != nil && !agntCfg.Alerts.IsEnabled() {
		return nil
	}

	scannerCfg := overlay.AlertScannerConfig{
		ActivityState: actState,
		OnAlert: func(batch *overlay.AlertBatch) {
			// Forwarding pause gates only the PUSH (PTY injection) of
			// auto-generated alerts. The AlertReport below still runs, so
			// errors stay pullable via get_incidents while the
			// agent is muted. Protected (explicit user action) matches are
			// never dropped: a paused session still receives the protected
			// subset of the batch.
			if netOverlay != nil {
				deliverAlertText(batch, netOverlay.IsForwardingPaused(), func(text string, count int) {
					netOverlay.typeText(TypeMessage{Text: text, Enter: true, Instant: true})
					if onDelivered != nil {
						onDelivered(text, count)
					}
				})
			}
			// Push alert matches to daemon store for get_incidents queries.
			// Protected (explicit user action) matches are not errors — skip
			// them so panel messages / sketches don't pollute get_incidents.
			if daemonHandle != nil && daemonHandle.IsConnected() {
				hc := daemonHandle.currentClient()
				if hc == nil {
					return
				}
				for _, m := range batch.Matches {
					if m.Protected {
						continue
					}
					_ = hc.AlertReport(protocol.AlertReportPayload{
						PatternID:   m.Pattern.ID,
						Severity:    string(m.Pattern.Severity),
						Category:    m.Pattern.Category,
						Description: m.Pattern.Description,
						Line:        m.Line,
						ScriptID:    m.ScriptID,
						ProjectPath: projectPath,
						Timestamp:   m.Timestamp.Format(time.RFC3339),
					})
				}
			}
		},
	}

	// Apply config overrides via the shared builder (also used by the
	// daemon's per-project process-output scanner —
	// internal/daemon/daemon.go::buildProjectAlertScanner). A bad pattern
	// regex or an unrecognized severity string must not fail silently
	// (AGENTS.md "No silent failures"): debug.Log alone never reaches the
	// agent or session log, so surface it with notifyUser too.
	if agntCfg.Alerts != nil {
		fromCfg := overlay.AlertScannerConfigFromAlerts(agntCfg.Alerts, func(patternID, reason string) {
			// Config load does not compile these, so this is the first place
			// the mistake is detectable: say so on screen and in the
			// self-error log (`agnt hook log`), not just the debug log.
			debug.Log("alerts", "custom pattern %q: %s", patternID, reason)
			notifyUser(overlay.LevelWarn, "alerts: custom pattern %q: %s", patternID, reason)
			selflog.Record("alerts", "custom pattern %q: %s", patternID, reason)
		})
		if fromCfg.BatchWindow > 0 {
			scannerCfg.BatchWindow = fromCfg.BatchWindow
		}
		if fromCfg.DedupeWindow > 0 {
			scannerCfg.DedupeWindow = fromCfg.DedupeWindow
		}
		scannerCfg.DisabledIDs = fromCfg.DisabledIDs
		scannerCfg.Patterns = fromCfg.Patterns
	}

	return overlay.NewAlertScanner(scannerCfg)
}

// daemonClientAdapter wraps *daemon.Conn to implement overlay.DaemonClient.
// Defined in cmd/agnt because it bridges the daemon and overlay packages,
// which must not import each other.
type daemonClientAdapter struct {
	conn *daemon.Conn
}

// newDaemonClientAdapter wraps a *daemon.Conn as an overlay.DaemonClient.
func newDaemonClientAdapter(conn *daemon.Conn) overlay.DaemonClient {
	return &daemonClientAdapter{conn: conn}
}

func (a *daemonClientAdapter) SocketPath() string     { return a.conn.SocketPath() }
func (a *daemonClientAdapter) EnsureConnected() error { return a.conn.EnsureConnected() }
func (a *daemonClientAdapter) IsConnected() bool      { return a.conn.IsConnected() }
func (a *daemonClientAdapter) Close() error           { return a.conn.Close() }
func (a *daemonClientAdapter) Disconnect() error      { return a.conn.Disconnect() }
func (a *daemonClientAdapter) Ping() error            { return a.conn.Ping() }

func (a *daemonClientAdapter) RequestJSON(verb string, payload interface{}, args ...string) (map[string]interface{}, error) {
	req := a.conn.Request(verb, args...)
	if payload != nil {
		req.WithJSON(payload)
	}
	return req.JSON()
}

func (a *daemonClientAdapter) RequestData(verb string, data []byte, args ...string) (map[string]interface{}, error) {
	return a.conn.Request(verb, args...).WithData(data).JSON()
}

func (a *daemonClientAdapter) RequestString(verb string, args ...string) (string, error) {
	return a.conn.Request(verb, args...).String()
}

func (a *daemonClientAdapter) RequestOK(verb string, payload interface{}, args ...string) error {
	req := a.conn.Request(verb, args...)
	if payload != nil {
		req.WithJSON(payload)
	}
	return req.OK()
}

// daemonConnector implements overlay.DaemonConnector using a shared daemon connection.
// Defined in cmd/agnt because it requires daemon-specific auto-start functionality
// (CleanupZombieDaemons, AutoStartConfig) that the overlay package cannot import.
type daemonConnector struct {
	conn *daemon.Conn
}

// newDaemonConnector creates a new overlay.DaemonConnector using a shared connection.
func newDaemonConnector(conn *daemon.Conn) overlay.DaemonConnector {
	return &daemonConnector{conn: conn}
}

// Connect attempts to connect to the daemon, auto-starting it if needed.
func (c *daemonConnector) Connect() error {
	socketPath := c.conn.SocketPath()

	// First clean up any zombie daemons, but not a daemon that is still
	// stopping: one that closed its socket and whose process is alive is
	// waited for (up to DaemonStopBound) before anything is killed.
	daemonclient.CleanupZombieDaemonsAfterStop(socketPath, daemonclient.DaemonStopBound())

	// Use auto-start client to ensure daemon is running
	config := daemonclient.AutoStartConfig{
		SocketPath:    socketPath,
		StartTimeout:  5 * time.Second,
		RetryInterval: 100 * time.Millisecond,
		MaxRetries:    50,
	}
	autoClient := daemonclient.NewAutoStartClient(config)

	if err := autoClient.Connect(); err != nil {
		return err
	}
	autoClient.Close()

	// Now connect the shared connection
	return c.conn.EnsureConnected()
}

// IsConnected returns true if currently connected to the daemon.
func (c *daemonConnector) IsConnected() bool {
	return c.conn.IsConnected()
}

// ===========================================================================
// Shared `agnt run` command surface (cobra spec, flag parsing, helpers).
// The platform-specific PTY entry points runWithPTY (Unix) and
// runWithConPTY (Windows) live in run.go / run_windows.go and are dispatched
// by runCommand below. Everything in this section is identical across
// platforms — reviewers should NOT re-introduce divergent copies in the
// per-platform files. See task wkDDSC2FgNc6.
// ===========================================================================

var runCmd = &cobra.Command{
	Use:   "run <command> [args...]",
	Short: "Run an AI coding tool with overlay features",
	Long: `Run any AI coding tool (Claude, Gemini, Copilot, etc.) with overlay features.

The command is executed in a pseudo-terminal (PTY on Unix, ConPTY on Windows)
that allows:
- Capturing and forwarding all input/output
- Injecting synthetic input from external sources (like devtool proxy events)
- Terminal resize handling
- Session management for programmatic message injection and scheduling

Flags:
  --session <code>      Session code for identifying this run (auto-generated if not set)
  --overlay-socket      Custom socket path for overlay server
  --no-indicator        Disable the indicator bar
  --no-overlay          Disable terminal overlay entirely
  --no-autostart        Skip auto-starting scripts and proxies from .agnt.kdl
  --config <path>       Use a specific .agnt.kdl (default: <cwd>/.agnt.kdl, no walk-up)
  --                    End of agnt flags; the rest goes to the command untouched

agnt's flags (the list above, plus --debug/-d and --debug-log) are recognized
anywhere on the line, before or after the command. To pass the wrapped command
a flag with one of those names, put it after "--":

  agnt run claude -- --debug              # claude gets --debug, not agnt
  agnt run --session dev codex -- --config model=o3

Examples:
  agnt run claude --dangerously-skip-permissions
  agnt run claude --session dev
  agnt run claude
  agnt run claude --no-autostart    # Skip .agnt.kdl autostart
  agnt run gemini
  agnt run copilot
  agnt run opencode

Overlay Features:
- CTRL+←/→: Browse process, proxy, and log panels
- Status bar: Shows running services and proxy URLs for browser access
- Auto-start: Loads .agnt.kdl to auto-start configured dev scripts and proxies

The overlay listens on a per-session Unix socket (see DefaultOverlaySocketPath)
for events from the daemon that can be injected as user input. Sessions can receive
scheduled messages via MCP tools, CLI commands, or the devtools API.

Exit status: agnt run exits with the wrapped command's status (128+N when a
signal N killed it), so a script or supervisor sees the agent's own verdict.`,
	DisableFlagParsing: true,
	Args:               cobra.MinimumNArgs(1),
	Run:                runCommand,
}

var (
	overlaySocketPath string
	showIndicator     bool = true
	useTermOverlay    bool = true
	sessionCode       string
	skipAutostart     bool = false
	// setupOnlyMode is set by `agnt init` to run a single setup phase
	// (configure the project, no relaunch) regardless of the first-run gate.
	setupOnlyMode bool = false
	// configOverride is the value of the --config flag. Empty means "use
	// <cwd>/.agnt.kdl"; a non-empty value points the config resolution at a
	// specific file (see config.ResolveConfigPath). Config scope is otherwise
	// the cwd of execution only — there is no walk-up.
	configOverride string
)

// validateResolvedConfig resolves the config path for projectPath (honoring
// the --config override) and parses it early, before any PTY/terminal setup.
// A missing --config file or a parse error is fatal — the user has a config
// they expect to work. A bare cwd with no config is fine (returns nil). Shared
// by the Unix and Windows run orchestrators so the validation cannot drift.
func validateResolvedConfig(projectPath string) error {
	configPath, err := config.ResolveConfigPath(projectPath, configOverride)
	if err != nil {
		return err
	}
	if configPath == "" {
		return nil
	}
	if _, err := config.LoadAgntConfigFile(configPath); err != nil {
		return fmt.Errorf("%s: %w", configPath, err)
	}
	return nil
}

// loadResolvedConfig loads the config that applies for projectPath, honoring
// the --config override. With no config file present it returns
// DefaultAgntConfig (never nil), matching config.LoadAgntConfig semantics. A
// missing --config file or a parse error is surfaced to the caller.
func loadResolvedConfig(projectPath string) (*config.AgntConfig, error) {
	p, err := config.ResolveConfigPath(projectPath, configOverride)
	if err != nil {
		return nil, err
	}
	if p == "" {
		return config.DefaultAgntConfig(), nil
	}
	return config.LoadAgntConfigFile(p)
}

// hasResolvedConfig reports whether a config file applies for projectPath,
// honoring the --config override. A missing --config file resolves to an error
// here (treated as "no config" for the gate); runWithPTY surfaces that error
// loudly during validation so the user is not left guessing.
func hasResolvedConfig(projectPath string) bool {
	p, err := config.ResolveConfigPath(projectPath, configOverride)
	return err == nil && p != ""
}

func init() {
	// We use DisableFlagParsing so flags are parsed manually
	// to allow passing all flags to the wrapped command.
}

// runCommand parses our private flags out of args and dispatches to the
// platform-specific PTY entry point (runPlatformPTY, defined in run.go /
// run_windows.go).
func runCommand(cmd *cobra.Command, args []string) {
	// Handle help manually since DisableFlagParsing prevents cobra from doing
	// it. Only leading agnt-run help should be consumed here; child help such
	// as `agnt run claude --help` must pass through to the wrapped command.
	if runHelpRequested(args) {
		cmd.Help()
		return
	}

	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, "Error: command is required")
		cmd.Help()
		os.Exit(1)
	}

	// Parse our own flags from args.
	overlaySocketPath = "" // will use default
	commandArgs, err := wrappedCommand(args, setupOnlyMode)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}

	if err := routeRunLogsToFile(); err != nil {
		fmt.Fprintf(os.Stderr, "Warning: failed to set debug log file: %v\n", err)
	}

	if err := runPlatformPTY(commandArgs, overlaySocketPath, sessionCode); err != nil {
		log.Fatalf("Error: %v", err)
	}
	// Every deferred PTY/terminal restore has run by now; hand the wrapped
	// command's status to our caller instead of always reporting success.
	if runChildExitCode != 0 {
		os.Exit(runChildExitCode)
	}
}

// routeRunLogsToFile sends the debug logger to agnt-run.log when no log file
// was chosen, whether or not debug is enabled: debug.Error/Warn/Info always
// print, and the wrapped agent owns the terminal, so anything on stderr
// corrupts its screen.
func routeRunLogsToFile() error {
	if debug.GetLogFilePath() == "" {
		return debug.SetLogFile("agnt-run.log")
	}
	return nil
}

// runChildExitCode is the status `agnt run` exits with, recorded by
// finishSession from the wrapped command's Wait. Phases run sequentially, so
// the last child to finish (the coding phase after a first-run setup) decides.
var runChildExitCode int

func runHelpRequested(args []string) bool {
	for i := 0; i < len(args); i++ {
		switch args[i] {
		case "-h", "--help", "help":
			return true
		case "--overlay-socket", "--session", "--debug-log", "--config", "--socket":
			if i+1 >= len(args) {
				return false
			}
			i++
		case "--no-indicator", "--no-overlay", "--no-autostart", "--debug", "-d":
			// Keep scanning leading agnt-run/global flags.
		default:
			if strings.HasPrefix(args[i], "--socket=") {
				continue
			}
			// The first non-agnt flag is the wrapped command. From this point
			// onward, arguments belong to that command.
			return false
		}
	}
	return false
}

// wrappedCommand is the command line `agnt run` / `agnt init` launches: args
// with agnt's own flags removed. `agnt init` defaults to claude when only agnt
// flags were given; `agnt run` requires a command.
func wrappedCommand(args []string, setupOnly bool) ([]string, error) {
	commandArgs, err := parseRunCommandArgs(args)
	if err != nil {
		return nil, err
	}
	if len(commandArgs) == 0 {
		if !setupOnly {
			return nil, errors.New("command is required")
		}
		commandArgs = []string{"claude"}
	}
	return commandArgs, nil
}

func parseRunCommandArgs(args []string) ([]string, error) {
	commandArgs := make([]string, 0, len(args))
	runOwnArgs = nil
	for i := 0; i < len(args); i++ {
		first := i
		switch args[i] {
		case "--":
			// End of agnt's own flags: everything after the first `--` belongs
			// to the wrapped command verbatim, the `--` itself consumed. agnt
			// flags are otherwise recognized anywhere in the line (`agnt run
			// claude --session dev`), so this is the only way to hand the
			// child a flag that shares a name with one of ours — `--debug`,
			// `--config`, `--session`.
			return append(commandArgs, args[i+1:]...), nil
		case "--overlay-socket":
			if i+1 >= len(args) {
				return nil, fmt.Errorf("%s requires a value", args[i])
			}
			overlaySocketPath = args[i+1]
			i++
		case "--socket":
			// The root persistent flag (`agnt --socket X run ...`): cobra hands
			// it to us unparsed because run disables flag parsing. It selects the
			// daemon through AGNT_SOCKET, so the wrapped agent's own `agnt mcp`
			// reaches the same daemon.
			if i+1 >= len(args) {
				return nil, fmt.Errorf("%s requires a value", args[i])
			}
			if err := os.Setenv("AGNT_SOCKET", args[i+1]); err != nil {
				return nil, fmt.Errorf("--socket: %w", err)
			}
			i++
		case "--session":
			if i+1 >= len(args) {
				return nil, fmt.Errorf("%s requires a value", args[i])
			}
			sessionCode = args[i+1]
			i++
		case "--config":
			if i+1 >= len(args) {
				return nil, fmt.Errorf("%s requires a value", args[i])
			}
			configOverride = args[i+1]
			i++
		case "--no-indicator":
			showIndicator = false
		case "--no-overlay":
			useTermOverlay = false
		case "--no-autostart":
			skipAutostart = true
		case "--debug", "-d":
			// Handle global debug flag (since DisableFlagParsing prevents cobra from parsing it).
			debug.Enable()
			if debug.GetLogFilePath() == "" {
				// In PTY context, stderr corrupts terminal output; force file logging.
				if err := debug.SetLogFile("agnt-run.log"); err != nil {
					fmt.Fprintf(os.Stderr, "Warning: failed to set debug log file: %v\n", err)
				}
			}
		case "--debug-log":
			if i+1 >= len(args) {
				return nil, fmt.Errorf("%s requires a value", args[i])
			}
			debug.Enable()
			if err := debug.SetLogFile(args[i+1]); err != nil {
				fmt.Fprintf(os.Stderr, "Warning: failed to set debug log file: %v\n", err)
			}
			i++
		default:
			if p, ok := strings.CutPrefix(args[i], "--socket="); ok {
				if err := os.Setenv("AGNT_SOCKET", p); err != nil {
					return nil, fmt.Errorf("--socket: %w", err)
				}
				continue
			}
			commandArgs = append(commandArgs, args[i])
			continue
		}
		runOwnArgs = append(runOwnArgs, args[first:i+1]...)
	}
	return commandArgs, nil
}

// spinner displays a loading animation and returns a stop function.
// Uses braille frames — Windows Terminal and modern macOS/Linux terminals
// all support unicode. Falls back gracefully if not supported (frames
// just render as box characters, the rotation effect still works).
func spinner(message string) func() {
	frames := []string{"⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"}
	done := make(chan struct{})
	var wg sync.WaitGroup
	wg.Add(1)

	go func() {
		defer wg.Done()
		i := 0
		ticker := time.NewTicker(80 * time.Millisecond)
		defer ticker.Stop()

		for {
			select {
			case <-done:
				// No need to clear - screen clear after PTY start handles it
				return
			case <-ticker.C:
				fmt.Printf("\r%s %s", frames[i%len(frames)], message)
				i++
			}
		}
	}()

	return func() {
		close(done)
		wg.Wait()
	}
}

// detectAIAgent detects the first available AI agent in PATH.
// Returns empty string if none found.
func detectAIAgent() string {
	agents := aichannel.DetectAvailableAgents()
	if len(agents) > 0 {
		return string(agents[0])
	}
	return ""
}

// generateSessionCode generates a unique session code based on the command name.
// Format: <command>-<sequence> (e.g., "claude-1", "gemini-2"). Strips path
// components (handles both / and \), and trailing .exe so Windows paths
// like `C:\Program Files\claude.exe` and Unix paths like `/usr/bin/claude`
// produce the same base name.
func generateSessionCode(command string) string {
	// Extract base command name (handle paths like /usr/bin/claude or
	// C:\Program Files\claude.exe). Strip both separators so the same
	// helper handles Unix paths under WSL and Windows paths.
	base := command
	if idx := strings.LastIndex(command, "/"); idx >= 0 {
		base = command[idx+1:]
	}
	if idx := strings.LastIndex(base, "\\"); idx >= 0 {
		base = base[idx+1:]
	}
	// Strip the .exe extension (no-op on Unix, important on Windows so
	// "claude.exe" and "claude" share a session series).
	base = strings.TrimSuffix(base, ".exe")

	// Connect to daemon to get a unique sequence number
	socketPath := getSocketPath(rootCmd)

	client := daemonclient.NewClient(daemonclient.WithSocketPath(socketPath))
	if err := client.Connect(); err == nil {
		defer client.Close()
		// Use the daemon's session registry to generate a unique code
		code, err := client.SessionGenerateCode(base)
		if err == nil {
			return code
		}
	}

	// Daemon unavailable: derive the suffix from crypto/rand, not a
	// timestamp — UnixNano()%10000 collides across rapid successive launches.
	var suffix [2]byte
	if _, err := rand.Read(suffix[:]); err != nil {
		// crypto/rand failure is fatal-worthy nowhere else; surface it.
		debug.Warn("run", "crypto/rand unavailable for session code: %v", err)
		return fmt.Sprintf("%s-%d", base, os.Getpid())
	}
	return fmt.Sprintf("%s-%04x", base, binary.BigEndian.Uint16(suffix[:]))
}

// cleanupTerminal resets the terminal state to prevent display corruption on exit.
// This ensures the scroll region is reset and the cursor is visible. The
// `?9001l` (disable win32-input-mode) escape is harmless on Unix terminals
// — they ignore unknown sequences — so we emit it unconditionally.
// finishSession is the shared teardown tail for both platform entrypoints:
// restore the terminal, then surface an abrupt agent exit persistently so the
// user sees why when they return to the tab. Kept here (not in run*.go) to hold
// those files under their line budget (TestRunFilesUnderBudget).
func finishSession(height int, waitErr error, userInterrupted bool, rt *pipelineRuntime) {
	runChildExitCode = childExitCode(waitErr)
	cleanupTerminal(height)
	if rt != nil && rt.restoreNotifier != nil {
		rt.restoreNotifier()
	}
	var launch agentLaunch
	var tail, res []string
	if rt != nil {
		launch = rt.launch
		tail = rt.outputTap.Tail()
		res = rt.outputTap.Resource()
	}
	reportUnexpectedShutdown(waitErr, userInterrupted, launch, tail, res)
}

// terminalSaneReset disables DEC private modes the child may have left
// enabled when it stopped without running its own cleanup (a stopped, killed
// or crashed process cannot emit its restore sequences). Claude Code and
// similar TUIs enable mouse reporting, bracketed paste, and the alternate
// screen; if we hand the tty back to the shell with those still on, mouse
// movement echoes as raw escape bytes and the terminal appears corrupted
// until `reset`. Complements term.Restore, which only fixes termios, not DEC
// modes. Mirrors the constants in internal/overlay/render.go (CursorShow,
// ExitAltScreen); the mouse/paste modes are child-owned so they live here.
const terminalSaneReset = "\x1b[?1003l\x1b[?1002l\x1b[?1000l" + // mouse tracking (any-motion, button-motion, click)
	"\x1b[?1006l\x1b[?1015l" + // mouse encodings (SGR, urxvt)
	"\x1b[?1004l" + // focus reporting
	"\x1b[?2004l" + // bracketed paste
	"\x1b[?1049l" + // return to main screen buffer
	"\x1b[?25h" // show cursor

func cleanupTerminal(height int) {
	// Re-query the current terminal height: the terminal may have been resized
	// since startup, and clearing/positioning against the stale startup height
	// would wipe the wrong row and leave the cursor misplaced. Fall back to the
	// passed-in height if the query fails (e.g. stdout is not a TTY).
	if _, h, err := term.GetSize(int(os.Stdout.Fd())); err == nil && h > 0 {
		height = h
	}

	// Disable extended keyboard/input modes that the child process may have enabled
	// These cause garbage output (semicolons, escape sequences) if left enabled.
	// A child that crashed or was killed never emitted its own restore
	// sequences, so mouse reporting and the alternate screen are reset too.
	fmt.Fprint(os.Stdout, terminalSaneReset)
	fmt.Fprint(os.Stdout, "\x1b[?9001l") // Disable win32-input-mode (extended key reporting)
	fmt.Fprint(os.Stdout, "\x1b[?1l")    // Disable application cursor keys (DECCKM)

	// Reset scroll region to full screen (removes protected area)
	fmt.Fprint(os.Stdout, "\x1b[r")

	// Reset all text attributes
	fmt.Fprint(os.Stdout, "\x1b[0m")

	// Move to the bottom row and clear it (remove status bar remnants)
	fmt.Fprintf(os.Stdout, "\x1b[%d;1H\x1b[2K", height)

	// Move cursor to a reasonable position (bottom-left)
	fmt.Fprintf(os.Stdout, "\x1b[%d;1H", height)
}

// buildAgntSystemPrompt queries the daemon for running services and builds
// a system prompt to inject into the AI agent (Claude, Gemini, etc.) with
// context about agnt and auto-started services. Loads configuration from
// .agnt.kdl to include configured scripts/proxies and any custom system
// prompt overrides.
// phaseCmdArgsAndPrompt selects the system prompt for a run phase and returns
// the adapter-built cmdArgs alongside the prompt. The setup phase may hand the
// prompt to runOverlayPipeline for stdin delivery; the coding phase persists
// non-Claude guidance to context files instead. With a nil adapter both are
// passthrough/empty. Shared by both platform children to keep run.go /
// run_windows.go under their line budget (TestRunFilesUnderBudget).
// agentLaunch describes how agnt launched the coding agent for one run phase.
// It is the evidence the shutdown reporter needs to explain a failed launch:
// what the user asked for (Command), what the child actually received (Args),
// and which of those args agnt added on the user's behalf (Injected) — the one
// part of the launch the user did not write and therefore cannot be expected
// to suspect.
type agentLaunch struct {
	// Command is the agent as the user typed it, e.g. "kimi".
	Command string
	// Args is the final argv handed to the child, injection included.
	Args []string
	// Injected are the args agnt appended for prompt injection. Empty for
	// stdin-based adapters and when injection is disabled.
	Injected []string
	// Adapter is the adapter's canonical name — the `ai.adapters` config key
	// the user needs to override its behavior. May differ from Command (the
	// kimi-cli adapter answers to "kimi").
	Adapter string
	// LaunchedAt is when the child started (zero when unknown). A flag the
	// agent rejects fails it at startup; an agent that ran past
	// flagRejectionWindow stopped for some other reason (the user declined
	// its folder-trust prompt, quit, a crash), so agnt does not blame its own
	// flags for that exit.
	LaunchedAt time.Time
	// Env are KEY=value entries agnt adds to the child's environment (the
	// opencode session MCP server).
	Env []string
	// Cleanup deletes what the launch left on disk; nil when there is nothing.
	Cleanup func()
}

func (l agentLaunch) cleanup() {
	if l.Cleanup != nil {
		l.Cleanup()
	}
}

// CommandLine renders the launch for display, e.g. `kimi --agent-file /tmp/x`.
// Long arguments (the injected system prompt runs to kilobytes) are shortened,
// or the report would push its own explanation off the screen.
func (l agentLaunch) CommandLine() string {
	return strings.TrimSpace(l.Command + " " + displayArgs(l.Args))
}

// displayArgs joins args for a human, eliding the middle of any argument
// longer than maxDisplayArg runes and saying how long it was.
func displayArgs(args []string) string {
	const maxDisplayArg = 60
	out := make([]string, len(args))
	for i, a := range args {
		r := []rune(a)
		if len(r) <= maxDisplayArg {
			out[i] = a
			continue
		}
		head := strings.Join(strings.Fields(string(r[:maxDisplayArg-12])), " ")
		out[i] = fmt.Sprintf("%q… (%d characters)", head, len(r))
	}
	return strings.Join(out, " ")
}

// injectedArgs returns the args BuildArgs appended to base. Adapters append
// rather than rewrite; when that does not hold (a future adapter reorders or
// replaces args) this reports nothing rather than guessing wrong, since the
// value is only ever used to explain a failure to a human.
func injectedArgs(base, built []string) []string {
	if len(built) <= len(base) {
		return nil
	}
	for i, a := range base {
		if built[i] != a {
			return nil
		}
	}
	return built[len(base):]
}

// projectDir is the destination for the agent-context file and is resolved by
// the caller, never from the process cwd. Resolving it here would make the
// write depend on process-global state: `os.Chdir` is not isolation, so a test
// exercising this function could only fence the write by moving the whole
// process, and any interleaving or early exit before the restore landed the
// file in whatever tree the process happened to be sitting in.
func phaseCmdArgsAndPrompt(adapter agentadapter.Adapter, command string, cmdArgs []string, setupPhase bool, socketPath, projectDir string) (agentLaunch, string, bool) {
	if adapter == nil {
		return agentLaunch{Command: command, Args: cmdArgs}, "", false
	}
	var prompt string
	injectInitialPrompt := false
	if setupPhase {
		prompt = buildSetupSystemPrompt(adapter.Name())
		// Prefer the agent's startup-loaded context file over typing a visible
		// message into its interactive prompt. This also avoids TUIs (notably
		// kimi) that accept pasted text but require a second manual Enter.
		// Agents without an automatically loaded context mechanism (aider), or
		// a failed/disabled persistence write, retain the stdin fallback.
		if lookupAgentSupport(adapter.Name()).Mechanism == mechNone ||
			!persistAdapterContext(adapter, projectDir, prompt) {
			injectInitialPrompt = true
		}
	} else {
		prompt = buildAgntSystemPrompt(socketPath)
		// Persist the steering block into the agent's always-loaded context
		// file (AGENTS.md, GEMINI.md, …) so non-Claude agents keep the agnt
		// tool guidance every turn without injecting a visible first user
		// message.
		// No-op for Claude, for an empty projectDir, when disabled in config
		// (`persist-context false` or the adapter's `disabled true`), and for
		// a command agnt has no context file for. Best-effort: never blocks
		// launch.
		persisted := persistAdapterContext(adapter, projectDir, prompt)
		if msg := unsteeredAgentNotice(adapter, persisted, cmdArgs, prompt); msg != "" {
			notifyUser(overlay.LevelInfo, "%s", msg)
		}
	}
	built, removePrompt := promptThroughFile(adapter, command, prompt, adapter.BuildArgs(cmdArgs, prompt))
	injected := injectedArgs(cmdArgs, built)
	var mcp sessionMCP
	if !setupPhase {
		mcp = sessionMCPFor(adapter, command, projectDir, cmdArgs, built, agntExecutable())
		built = append(append(append([]string{}, mcp.Prepend...), built...), mcp.Append...)
		injected = append(append(append([]string{}, mcp.Prepend...), injected...), mcp.Append...)
		if mcp.Notice != "" {
			// Printed before the session clears the screen, so keep it in
			// the self-log too, where the exit banner sends people.
			selflog.Record("run", "%s", mcp.Notice)
			notifyUser(overlay.LevelWarn, "%s", mcp.Notice)
		}
	}
	return agentLaunch{
		Command:  command,
		Args:     built,
		Injected: injected,
		Adapter:  adapter.Name(),
		Env:      mcp.Env,
		Cleanup:  removePrompt,
	}, prompt, injectInitialPrompt
}

// suppressAutostartDuringSetup forces skipAutostart on for the setup phase and
// returns a restore func; the coding phase gets a no-op. Phases run
// sequentially, so this package-global mutation is race-free. (Setup has no
// config yet so autostart is moot — this is belt-and-braces.) Call as:
// defer suppressAutostartDuringSetup(setupPhase)().
func suppressAutostartDuringSetup(setupPhase bool) func() {
	if !setupPhase {
		return func() {}
	}
	prev := skipAutostart
	skipAutostart = true
	return func() { skipAutostart = prev }
}

// runSession validates the project config, then runs the first-run gate and
// the agent phases through child. quit ends the session exactly as a SIGINT
// to agnt does, setup phase included (no coding phase follows it); the
// panels' Ctrl+C twice calls it.
func runSession(ctx context.Context, args []string, child func(ctx context.Context, quit func(), setupPhase bool, args []string) (int, error)) error {
	projectPath, _ := os.Getwd()
	if err := validateResolvedConfig(projectPath); err != nil {
		return err
	}
	ctx, quit := context.WithCancel(ctx)
	defer quit()
	return firstRunOrCoding(projectPath, args, func(setupPhase bool, a []string) (int, error) {
		if ctx.Err() != nil {
			return 0, nil
		}
		return child(ctx, quit, setupPhase, a)
	}, reapSessionPGID)
}

// firstRunOrCoding is the shared run-orchestration wiring for both platform
// entrypoints. It drives the optional first-run two-phase setup→relaunch flow
// for ANY agent (the gate is verb-driven, not Claude-specific). Only the launch
// + reap callbacks — which own the platform-specific PTY backend — differ
// between Unix and Windows, so they are injected here rather than duplicating
// the firstRunDeps construction in run.go and run_windows.go (enforced by
// TestRunFilesUnderBudget).
func firstRunOrCoding(projectPath string, args []string,
	launch func(setupPhase bool, args []string) (int, error), reap func(int)) error {
	// Deterministic auto-config first: a simple project (package.json web app,
	// dotnet site, Go/Python repo) gets a generated .agnt.kdl with no LLM
	// round-trip. After this writes, the gate below sees a config and goes
	// straight to the coding launch — the LLM is only involved for projects
	// agnt cannot confidently configure on its own.
	autoConfigured := false
	if !hasResolvedConfig(projectPath) && configOverride == "" {
		if tryAutoConfig(projectPath) {
			autoConfigured = true
			// Best-effort: a failed marker write only re-shows the setup nudge
			// next run. debug.Log is the only safe channel on the PTY path.
			if err := writeFirstRunMarker(firstRunStatePath(projectPath), setupOutcomeMarker(true, time.Now())); err != nil {
				debug.Log("firstrun", "marker write failed (will re-nudge): %v", err)
			}
		}
	}

	// `agnt init`: run one setup phase for any agent, no relaunch. On success
	// record a permanent marker so a later `agnt run` skips the setup nudge.
	if setupOnlyMode {
		// If auto-config just wrote the config, the project is configured with
		// no LLM round-trip — nothing left for init to do. (A pre-existing
		// config still runs setup: an explicit `agnt init` means reconfigure.)
		if autoConfigured {
			return nil
		}
		pgid, err := launch(true, args)
		if err != nil {
			return err
		}
		reap(pgid) // the session is over; see runFirstRunFlow
		if hasResolvedConfig(projectPath) {
			// Best-effort: a failed marker write only re-shows the setup nudge
			// next run. debug.Log is the only safe channel on the PTY path.
			if err := writeFirstRunMarker(firstRunStatePath(projectPath), setupOutcomeMarker(true, time.Now())); err != nil {
				debug.Log("firstrun", "marker write failed (will re-nudge): %v", err)
			}
		}
		return nil
	}
	// Verb-driven: the first-run gate fires for any agent, not just Claude. The
	// gate (config presence + marker/TTL) decides whether to run setup; the
	// adapter only dictates HOW the setup prompt is injected (flag vs stdin),
	// resolved per-phase inside the launch callback.
	return runFirstRunFlow(firstRunDeps{
		now:         time.Now(),
		ttl:         renudgeTTLForProject(projectPath),
		hasConfig:   func() bool { return hasResolvedConfig(projectPath) },
		readMarker:  func() (*firstRunMarker, error) { return readFirstRunMarker(firstRunStatePath(projectPath)) },
		writeMarker: func(m firstRunMarker) error { return writeFirstRunMarker(firstRunStatePath(projectPath), m) },
		args:        args,
		launch:      launch,
		reap:        reap,
		notice:      func(msg string) { notifyUser(overlay.LevelWarn, "%s", msg) },
	})
}

func buildAgntSystemPrompt(socketPath string) string {
	if socketPath == "" {
		socketPath = daemonclient.DefaultSocketPath()
	}

	// Load agnt config from current directory.
	// Config was already validated at startup; errors here are unexpected, so
	// they are surfaced loudly rather than silently swapped for defaults.
	cwd, _ := os.Getwd()
	agntConfig, err := loadResolvedConfig(cwd)
	if err != nil {
		debug.Warn("run", "config load failed in buildAgntSystemPrompt (using defaults): %v", err)
		agntConfig = config.DefaultAgntConfig()
	}

	// If full system prompt override is set, use it directly
	if agntConfig.AI != nil && agntConfig.AI.SystemPrompt != "" {
		return agntConfig.AI.SystemPrompt
	}

	// Build the base prompt from config (includes configured scripts/proxies).
	// The cheat sheet is appended here (rather than inside config.BuildSystemPrompt)
	// because internal/tools imports internal/config — the reverse import would be
	// a cycle. Every agent-prompt consumer (Claude flag, stdin adapters, `agnt ai`
	// REPL) flows through buildAgntSystemPrompt, so one site covers all delivery
	// paths with identical content.
	basePrompt := agntConfig.BuildSystemPrompt()
	if agntConfig.AI.CheatSheetEnabled() {
		basePrompt = basePrompt + "\n" + agntprompt.BuildCheatSheet(tools.DevToolAPIFunctions)
	}
	if detected, err := project.Detect(cwd); err != nil {
		debug.Warn("run", "project detection failed in buildAgntSystemPrompt: %v", err)
	} else if desktop := winapp.GuidanceFor(context.Background(), detected); desktop != "" {
		basePrompt += "\n" + desktop
	}

	// Try to connect to a running daemon to add runtime state.
	// Use the lightweight non-auto-start client: if the daemon is already
	// running (e.g. a previous session left processes alive) we get their
	// state. If not, the config-based prompt is sufficient — startDaemonSession
	// will start the daemon and trigger autostart after the PTY launches.
	client := daemonclient.NewClient(daemonclient.WithSocketPath(socketPath))
	if err := client.Connect(); err != nil {
		return basePrompt
	}
	defer client.Close()

	var sb strings.Builder
	sb.WriteString(basePrompt)

	// Add current runtime state: processes/proxies already running.
	// Scoped to cwd so we don't list another project's services.
	var hasRuntime bool

	procFilter := protocol.DirectoryFilter{Directory: cwd}
	procs, err := client.ProcList(procFilter)
	if err == nil {
		if processes, ok := procs["processes"].([]interface{}); ok && len(processes) > 0 {
			if !hasRuntime {
				sb.WriteString("\n## Current Runtime State\n")
				sb.WriteString("These processes and proxies are already running — do NOT start them again.\n")
				hasRuntime = true
			}
			sb.WriteString("\n**Running processes**:\n")
			for _, p := range processes {
				if pm, ok := p.(map[string]interface{}); ok {
					id := pm["id"]
					state := pm["state"]
					cmd := pm["command"]
					sb.WriteString(fmt.Sprintf("- **%s**: `%s` (state: %s)\n", id, cmd, state))
					sb.WriteString(fmt.Sprintf("  - Output: `proc {action: \"output\", id: \"%s\"}`\n", id))
					sb.WriteString(fmt.Sprintf("  - Errors: `get_incidents {process_id: \"%s\"}`\n", id))
				}
			}
		}
	}

	proxyFilter := protocol.DirectoryFilter{Directory: cwd}
	proxies, err := client.ProxyList(proxyFilter)
	if err == nil {
		if proxyList, ok := proxies["proxies"].([]interface{}); ok && len(proxyList) > 0 {
			if !hasRuntime {
				sb.WriteString("\n## Current Runtime State\n")
				sb.WriteString("These processes and proxies are already running — do NOT start them again.\n")
				hasRuntime = true
			}
			sb.WriteString("\n**Running proxies** (browser traffic being captured):\n")
			for _, p := range proxyList {
				if pm, ok := p.(map[string]interface{}); ok {
					id := pm["id"]
					target := pm["target_url"]
					listen := pm["listen_addr"]
					sb.WriteString(fmt.Sprintf("- **%s**: %s → %s\n", id, listen, target))
					sb.WriteString(fmt.Sprintf("  - Logs: `proxylog {action: \"query\", proxy_id: \"%s\"}`\n", id))
					sb.WriteString(fmt.Sprintf("  - Errors: `get_incidents {proxy_id: \"%s\"}`\n", id))
					sb.WriteString(fmt.Sprintf("  - Diagnose: `diagnose {action: \"click\", proxy_id: \"%s\"}` (or `action: \"layout\"`)\n", id))
				}
			}
		}
	}

	return sb.String()
}

// ===========================================================================
// Shared overlay/runtime pipeline.
// runOverlayPipeline handles everything between "PTY started" and "PTY exited".
// Both the Unix (run.go) and Windows (run_windows.go) entry points construct
// a ptyHandle, call runOverlayPipeline, and then handle the platform-specific
// child cleanup.
// ===========================================================================

// ptyHandle bundles the platform-specific PTY backend with the metadata
// required to drive the shared overlay pipeline. Each field is set by the
// per-platform PTY entrypoint before calling runOverlayPipeline.
type ptyHandle struct {
	// Backend is the underlying PTY (creack/pty *os.File on Unix,
	// aymanbagabas/go-pty Pty on Windows). Both satisfy io.ReadWriter
	// and overlay.PtyReadWriter so the same overlay/InputRouter code
	// drives both backends without conditional compilation.
	Backend overlay.PtyReadWriter

	// Quit shuts the whole session down, as a SIGINT to agnt does.
	Quit func()

	// Width/Height are the host terminal dimensions at PTY start.
	Width, Height int

	// SessionPGID is the POSIX process group leader's PID on Unix
	// (zero on Windows). The daemon uses it for cleanup. See
	// daemonSessionConfig.SessionPGID.
	SessionPGID int

	// SessionJobHandle is the Windows Job Object handle as a uint64
	// (zero on Unix). See daemonSessionConfig.SessionJobHandle.
	SessionJobHandle uint64

	// Resume relays the child's resume reports; nil where agnt has no terminal
	// to report to, and on Windows.
	Resume *resumeRelay

	// Resize is invoked by the resize watcher (SIGWINCH on Unix,
	// polling on Windows) when the host terminal changes size. childRows
	// is already adjusted for the protected indicator row.
	Resize func(childCols, childRows int) error

	// Interrupt sends Ctrl+C / SIGINT to the entire PTY process group
	// (Unix) or the Job Object root (Windows). Called when the
	// shared loop receives ctx.Done().
	Interrupt func()

	// PreRedraw is called whenever the gate unfreezes (menu closes).
	// On Unix it sends SIGWINCH to the child to force a redraw; on
	// Windows it is typically a no-op (the gate-unfreeze callback
	// itself handles scroll-region re-enforcement). Optional.
	PreRedraw func()

	// ForceRepaint forces a child repaint after a menu close when the
	// child is in the alternate screen buffer. A bare same-size SIGWINCH
	// (PreRedraw) is ignored by newer TUI renderers (Claude Code,
	// opencode) which diff the winsize and skip the repaint — leaving the
	// screen blank after the overlay drew panels into their alt buffer. A
	// transient winsize change ("jiggle") forces the repaint. Optional;
	// when nil the gate-unfreeze path falls back to PreRedraw.
	ForceRepaint func()

	// WrapOutput optionally wraps the activity-monitor output writer.
	// Used by Windows to inject the BrowserHelper that auto-opens
	// OAuth URLs ConPTY can't surface. Returns dest unchanged when
	// nil.
	WrapOutput func(dest io.Writer) io.Writer

	// EnableSplash controls whether the startup-tip splash is shown.
	// Unix enables it; Windows does not (ConPTY clears the screen).
	EnableSplash bool
}

// pipelineRuntime holds the runtime handles produced by runOverlayPipeline
// so the per-platform exit path can stop them cleanly. Caller is responsible
// for invoking Stop() before terminal cleanup.
type pipelineRuntime struct {
	done            chan struct{}
	wg              *sync.WaitGroup
	netOverlay      *Overlay
	daemonHandle    *daemonSessionHandle
	termOverlay     *overlay.Overlay
	restoreNotifier func() // reinstates the stderr notifier after teardown
	inputRouter     *overlay.InputRouter
	statusFetcher   *overlay.StatusFetcher
	outputFilter    *overlay.ProtectedWriter
	outputGate      *overlay.OutputGate
	startupSplash   *overlay.StartupSplash
	// stdin is this session's lease on the process stdin pump: the one input
	// stream the router (or the raw relay) reads. Stop closes it, which ends
	// that reader instead of leaving it parked in os.Stdin.Read.
	stdin *stdinLease
	// stdinModal is whichever stdin owner is running (router or raw relay),
	// for prompts that need to borrow input. Nil only before wiring.
	stdinModal stdinModal
	// alertScanner is assigned from the PTY-output goroutine and read from the
	// StatusFetcher goroutine (queue-depth provider) and Stop(); an atomic
	// pointer keeps those cross-goroutine accesses race-free.
	alertScanner atomic.Pointer[overlay.AlertScanner]

	// activityMon is assigned from the PTY-output goroutine and read from the
	// overlay's draw path (input goroutine), the alert scanner's state probe,
	// the resize watcher and Stop(). Same reason as alertScanner above: the
	// monitor may not exist yet when its readers are wired up. It is the only
	// handle on the monitor — there is deliberately no plain field beside it.
	activityMon atomic.Pointer[overlay.ActivityMonitor]
	daemonConn  *daemon.Conn
	outputTap   *childOutputTap
	// beagle drives BeagleTerm's dock, notifications, browser panel and panes
	// when agnt runs inside BeagleTerm; nil otherwise (cmd/agnt/beagleterm.go).
	beagle *beagleterm.Bridge
	// launch records how the child was started so an abrupt exit can be
	// explained in terms of what agnt actually ran.
	launch agentLaunch
}

// Done returns the channel that closes when the PTY output goroutine
// finishes (i.e. the child process exited and io.Copy returned).
func (r *pipelineRuntime) Done() <-chan struct{} { return r.done }

// Stop tears down all overlay components in dependency order. Safe to call
// multiple times. The per-platform exit path must call Stop before
// cleanupTerminal so escape-sequence emission doesn't race with overlay
// redraws.
func (r *pipelineRuntime) Stop() {
	if r == nil {
		return
	}
	if r.inputRouter != nil {
		r.inputRouter.Stop()
	}
	// End the session's stdin reader. Without this the --no-overlay stdin
	// copy stays blocked in Read and the wg.Wait below hangs until a keypress;
	// with the router it stops the producer goroutine from outliving the
	// session and eating the next phase's keystrokes.
	if r.stdin != nil {
		_ = r.stdin.Close()
	}
	if r.startupSplash != nil {
		r.startupSplash.Stop()
	}
	if r.outputFilter != nil {
		r.outputFilter.Stop()
	}
	if am := r.activityMon.Load(); am != nil {
		am.Stop()
	}
	if s := r.alertScanner.Load(); s != nil {
		s.Stop()
	}
	if r.statusFetcher != nil {
		r.statusFetcher.Stop()
	}
	if r.netOverlay != nil {
		r.netOverlay.Stop()
	}
	closeBeagleBridge(r.beagle)
	if r.daemonHandle != nil {
		r.daemonHandle.Close()
	}
	if r.daemonConn != nil {
		r.daemonConn.Close()
	}
	// Wait for goroutines after stopping their inputs.
	if r.wg != nil {
		r.wg.Wait()
	}
}

// runOverlayPipeline owns everything between PTY start and PTY exit.
// It wires daemon session, overlay (network + terminal), input/output
// goroutines, resize handler, alert scanner, and activity monitor. The
// returned runtime exposes Done() to block on PTY exit and Stop() to tear
// everything down. ctx cancellation triggers handle.Interrupt() so the
// caller does not need to handle SIGINT separately.
func runOverlayPipeline(
	ctx context.Context,
	handle *ptyHandle,
	launch agentLaunch,
	adapter agentadapter.Adapter,
	adapterPrompt string,
	injectInitialPrompt bool,
	projectPath string,
	sessionCodeArg string,
) *pipelineRuntime {
	sessionCode := sessionCodeArg
	rt := &pipelineRuntime{
		done:   make(chan struct{}),
		wg:     &sync.WaitGroup{},
		launch: launch,
	}

	// Per-session overlay socket path so concurrent sessions don't collide.
	resolvedOverlayPath := overlaySessionSocketPath(sessionCode)

	// Every writer below reaches the agent through this one gate.
	agentTTY := overlay.NewAgentTTY(handle.Backend)
	handle.Backend = agentTTY
	agentTTY.SetWriteErrorHandler(reportAgentWriteError)

	// Network overlay (browser → agent message channel).
	rt.netOverlay = newOverlay(resolvedOverlayPath, agentTTY)
	rt.netOverlay.ttyRecorder = agentTTY.Recorder()
	if err := rt.netOverlay.Start(ctx); err != nil {
		notifyUser(overlay.LevelWarn, "overlay socket failed to start: %v (browser messages will not reach your AI)", err)
	}

	// Daemon session registration (autostart + overlay endpoint scoping).
	daemonSocketPath := getSocketPath(rootCmd)
	rt.daemonHandle = startDaemonSession(ctx, daemonSessionConfig{
		SessionCode: sessionCode,
		// Empty when the overlay failed to start: never register a socket
		// this session is not listening on.
		OverlayEndpoint:  rt.netOverlay.Endpoint(),
		ProjectPath:      projectPath,
		Command:          launch.Command,
		CmdArgs:          launch.Args,
		SocketPath:       daemonSocketPath,
		SkipAutostart:    skipAutostart,
		SessionPGID:      handle.SessionPGID,
		SessionJobHandle: handle.SessionJobHandle,
	})

	// BeagleTerm mode: auto-detected, configured by `.agnt.kdl` beagleterm {}.
	rt.beagle = newBeagleBridge(projectPath)

	// Terminal overlay (indicator bar, menus, status fetcher, input router).
	// From here on user messages go through the overlay's notification
	// stack (or CRLF lines in raw passthrough); finishSession restores stderr.
	// One stdin owner per session, reading a lease on the process-wide pump
	// (see stdinPump): the input router when the overlay is on, a raw relay
	// otherwise. Both can lend input to a modal prompt.
	rt.stdin = processStdin.Acquire()
	var rawRelay *rawStdinRelay
	if useTermOverlay {
		setupTerminalOverlay(ctx, handle, rt)
		rt.inputRouter.SetInput(rt.stdin)
		rt.stdinModal = rt.inputRouter
		rt.restoreNotifier = setUserNotifier(rt.termOverlay)
	} else {
		rawRelay = newRawStdinRelay(rt.stdin, agentTTY.From("keyboard-raw"))
		rt.stdinModal = rawRelay
		rt.restoreNotifier = setUserNotifier(overlay.NewLineNotifier(os.Stderr, true))
	}
	// The setup phase is already configuring the project (skipAutostart is on
	// for exactly that phase, or by the user's flag): nothing to suggest.
	if msg := emptyProjectNotice(projectPath); msg != "" && !skipAutostart {
		notifyUserID("empty-project", overlay.LevelInfo, "%s", msg)
	}

	// Initial indicator draw after a short delay so the child has a chance
	// to clear/redraw first.
	if rt.termOverlay != nil && showIndicator {
		rt.wg.Add(1)
		go func() {
			defer rt.wg.Done()
			select {
			case <-ctx.Done():
				return
			case <-rt.done:
				return
			case <-time.After(50 * time.Millisecond):
				if rt.outputFilter != nil {
					rt.outputFilter.EnforceScrollRegion()
				}
				rt.termOverlay.Redraw()
			}
		}()
	}

	// Splash text fills the gap between PTY start and first child output.
	if handle.EnableSplash && rt.outputGate != nil {
		rt.startupSplash = overlay.NewStartupSplash(rt.outputGate, handle.Width, handle.Height)
		if rt.termOverlay != nil {
			// Notifications own the rows above the status bar while active.
			rt.startupSplash.YieldTo(rt.termOverlay.HasNotifications)
		}
		rt.startupSplash.Start()
	}

	// Display autostart results in the status bar (errors fall back to
	// the gate since they need multi-line output).
	rt.wg.Add(1)
	go func() {
		defer rt.wg.Done()
		var autostartOut io.Writer = os.Stdout
		if rt.outputGate != nil {
			autostartOut = rt.outputGate
		}
		displayAutostartResults(rt.daemonHandle, userNotifier.Load().n, rt.stdinModal, autostartOut, 10*time.Second)
		beagleOnAutostart(rt.beagle, rt.daemonHandle, daemonSocketPath)
	}()

	// Resize watcher — platform-specific dispatcher (SIGWINCH on Unix,
	// polling on Windows) lives in run.go / run_windows.go and feeds
	// dimensions to the shared dispatcher below.
	rt.wg.Add(1)
	go func() {
		defer rt.wg.Done()
		watchResize(ctx, rt.done, handle, rt)
	}()

	// Stdin → PTY (via input router when overlay is enabled, raw copy
	// otherwise). The router handles hotkeys, menu navigation, and
	// daemon RPCs.
	rt.wg.Add(1)
	go func() {
		defer rt.wg.Done()
		if rt.inputRouter != nil {
			rt.inputRouter.Run()
		} else {
			rawRelay.Run()
		}
	}()

	// outputPulse fires on every chunk the child writes. The initial-stdin
	// injector uses it to detect "the agent rendered and went quiet" — a far
	// better ready-for-input signal than a fixed delay from launch.
	outputPulse := make(chan struct{}, 1)

	// PTY → activity monitor → filter → gate → stdout.
	// Activity monitor detects when the agent is working and surfaces
	// state to the daemon (which forwards to the browser indicator).
	rt.wg.Add(1)
	go func() {
		defer rt.wg.Done()
		var outputDest io.Writer = os.Stdout
		if rt.outputFilter != nil {
			outputDest = rt.outputFilter
		} else if rt.outputGate != nil {
			outputDest = rt.outputGate
		}
		if handle.WrapOutput != nil {
			outputDest = handle.WrapOutput(outputDest)
		}

		activityCfg := overlay.DefaultActivityMonitorConfig()
		// With the indicator the filter already models the screen from every
		// byte; the monitor reads that model instead of parsing a second copy.
		if rt.outputFilter != nil {
			activityCfg.SharedScreen = rt.outputFilter
		}
		// Otherwise the monitor keeps its own model, sized to the child PTY so
		// the emulated snapshot wraps and repaints exactly as the child
		// renders. Resize keeps it current on SIGWINCH (see the resize watcher).
		activityCfg.InitialCols = handle.Width
		// Child rows, not host rows: the indicator owns the bottom line, and
		// the resize watcher already sizes the screen this way on SIGWINCH.
		// Starting a row too tall let the model claim the status-bar row until
		// the first resize corrected it.
		activityCfg.InitialRows = handle.Height
		if showIndicator && handle.Height > 1 {
			activityCfg.InitialRows = handle.Height - 1
		}
		// Tap every output line so an abrupt agent exit can be explained in
		// the agent's own words (see reportUnexpectedShutdown).
		rt.outputTap = newChildOutputTap(10, 5)
		activityCfg.OnOutputLine = rt.outputTap.Observe
		activityCfg.OnStateChange = func(state overlay.ActivityState) {
			rt.daemonHandle.BroadcastActivity(state == overlay.ActivityActive)
			rt.beagle.Activity(state == overlay.ActivityActive)
			if state == overlay.ActivityActive && rt.netOverlay != nil {
				rt.netOverlay.NotifyActivity()
			}
		}
		activityCfg.OnOutputPreview = func(lines []string, throbber string) {
			rt.daemonHandle.BroadcastOutputPreview(lines, throbber)
		}
		if rt.startupSplash != nil {
			activityCfg.OnFirstActivity = rt.startupSplash.OnFirstActivity()
		}

		// alertScanner is the canonical batch/activity-defer queue in front
		// of the agent's input. Stored on the
		// runtime so Stop() can call alertScanner.Stop() deterministically.
		scanner := setupAlertScanner(projectPath, sessionCode, rt.netOverlay, rt.daemonHandle, func() overlay.ActivityState {
			if am := rt.activityMon.Load(); am != nil {
				return am.State()
			}
			return overlay.ActivityIdle
		}, rt.beagle.Alert)
		rt.alertScanner.Store(scanner)
		if scanner != nil {
			if rt.netOverlay != nil {
				rt.netOverlay.SetAlertScanner(scanner)
			}
		}

		activityMonitor := overlay.NewActivityMonitor(outputDest, activityCfg)
		rt.activityMon.Store(activityMonitor)
		if rt.netOverlay != nil {
			rt.netOverlay.SetInputProbe(activityMonitor.CursorRowsContain)
		}
		// Past the gate: it holds output back while a menu is open, and drops it
		// when the menu closes.
		emit := func(b []byte) { _, _ = os.Stdout.Write(b) }
		if gate := rt.outputGate; gate != nil {
			emit = func(b []byte) { _, _ = gate.WriteDirect(b) }
		}
		childOutput := handle.Resume.wrap(io.MultiWriter(newActivityPulse(outputPulse), activityMonitor), emit, rt.done)
		_, _ = io.Copy(childOutput, handle.Backend)
		close(rt.done)
	}()

	// Setup mode may need to deliver an inline prompt to stdin-based adapters.
	// Normal coding sessions keep agnt guidance in the persistent context file
	// instead, so they do not start with a visible injected user message.
	// Both goroutines are tracked in rt.wg so Stop()'s wait actually covers
	// them — untracked, they could still write to a torn-down PTY after Stop
	// returned.
	if injectInitialPrompt && adapter != nil {
		if stdin := adapter.InitialStdin(adapterPrompt); len(stdin) > 0 {
			rt.wg.Add(1)
			go func() {
				defer rt.wg.Done()
				injectInitialStdin(ctx, agentTTY.From("initial-stdin"), stdin, outputPulse, adapter.StdinDelay())
			}()
		}
	}

	// Forward ctx cancellation to the platform-specific interrupt handler.
	rt.wg.Add(1)
	go func() {
		defer rt.wg.Done()
		select {
		case <-ctx.Done():
			if handle.Interrupt != nil {
				handle.Interrupt()
			}
		case <-rt.done:
		}
	}()

	return rt
}

// maxStdinReadyWait bounds how long injectInitialStdin waits for the agent
// to become ready before injecting anyway. A silent agent (no startup banner)
// gives no readiness signal, so the message is delivered best-effort after
// this ceiling rather than never. Var (not const) so tests can shorten it.
var maxStdinReadyWait = 8 * time.Second

// activityPulse is an io.Writer that pulses a channel on every non-empty
// write. Teed into the child-output copy so the stdin injector can observe
// when the agent is producing output and when it has gone quiet. The send is
// non-blocking with a 1-slot buffer: callers only need "did output happen
// since I last looked," not every chunk.
type activityPulse struct{ ch chan<- struct{} }

func newActivityPulse(ch chan<- struct{}) *activityPulse { return &activityPulse{ch: ch} }

func (a *activityPulse) Write(p []byte) (int, error) {
	if len(p) > 0 {
		select {
		case a.ch <- struct{}{}:
		default:
		}
	}
	return len(p), nil
}

// injectInitialStdin writes the agent's initial context message to its stdin
// once the agent is ready to read it. Readiness = the agent has produced
// output (it is alive and past exec) and then gone quiet for `settle` (it
// finished its initial render and is waiting for input). This is the
// deterministic alternative to a fixed delay from launch, which fires while
// the agent is still starting and loses the message to cooked-mode echo +
// stdin flush. A silent agent that never outputs is handled by the
// maxStdinReadyWait ceiling.
func injectInitialStdin(ctx context.Context, w io.Writer, data []byte, pulse <-chan struct{}, settle time.Duration) {
	if settle <= 0 {
		settle = agentadapter.DefaultStdinDelay
	}
	deadline := time.NewTimer(maxStdinReadyWait)
	defer deadline.Stop()

	// Wait for the first sign of life (or the ceiling, or cancel).
	select {
	case <-pulse:
	case <-deadline.C:
		writeIfLive(ctx, w, data)
		return
	case <-ctx.Done():
		return
	}

	// Wait for output to settle: each new chunk restarts the quiet window, so
	// we inject only after the agent stops rendering. The overall deadline
	// still bounds a chatty agent that never pauses.
	quiet := time.NewTimer(settle)
	defer quiet.Stop()
	for {
		select {
		case <-pulse:
			if !quiet.Stop() {
				<-quiet.C
			}
			quiet.Reset(settle)
		case <-quiet.C:
			writeIfLive(ctx, w, data)
			return
		case <-deadline.C:
			writeIfLive(ctx, w, data)
			return
		case <-ctx.Done():
			return
		}
	}
}

// writeIfLive writes data unless the context is already cancelled.
func writeIfLive(ctx context.Context, w io.Writer, data []byte) {
	if ctx.Err() != nil {
		return
	}
	_, _ = w.Write(data)
}

// overlayCore bundles the overlay component chain shared by the PTY pipeline
// (setupTerminalOverlay) and the AI REPL (runAiClaudeOverlay): output gate,
// terminal overlay, input router, the shared daemon connection with its
// adapters, the AI summarizer, and the status fetcher (the input router
// refreshes it directly after commands). Callers own lifecycle (Start/Stop the fetcher,
// Close the conn) and wire their bespoke bits (output filter, gate
// callbacks, resize) on top.
type overlayCore struct {
	gate          *overlay.OutputGate
	term          *overlay.Overlay
	router        *overlay.InputRouter
	daemonConn    *daemon.Conn
	statusFetcher *overlay.StatusFetcher
}

// newOverlayCore builds the shared overlay chain for a backend (PTY handle
// or REPL adapter — both satisfy overlay.PtyReadWriter). The gate is a
// parameter (not created inside) because the AI REPL's backend wraps a line
// editor that itself wraps the gate, so the gate must exist first.
func newOverlayCore(backend overlay.PtyReadWriter, width, height int, showIndicator bool, gate *overlay.OutputGate) *overlayCore {
	c := &overlayCore{gate: gate}

	cfg := overlay.DefaultConfig()
	cfg.ShowIndicator = showIndicator
	cfg.Version = appVersion

	c.term = overlay.New(backend, width, height, cfg)
	c.term.SetGate(c.gate)
	c.router = overlay.NewInputRouter(backend, c.term)

	// Shared daemon connection for all overlay components.
	c.daemonConn = daemon.NewConn(getSocketPath(rootCmd))
	daemonClient := newDaemonClientAdapter(c.daemonConn)
	c.router.SetOutputFetcher(overlay.NewDaemonOutputFetcher(daemonClient))
	c.router.SetDaemonConnector(newDaemonConnector(c.daemonConn))
	c.router.SetScriptController(overlay.NewDaemonScriptController(daemonClient))

	// Detect first available AI agent for summarizer.
	if agent := detectAIAgent(); agent != "" {
		c.router.SetSummarizer(overlay.NewSummarizer(daemonClient, overlay.SummarizerConfig{
			Agent:       aichannel.AgentType(agent),
			Timeout:     2 * time.Minute,
			ProjectPath: currentProjectPath(),
		}))
	}

	c.statusFetcher = overlay.NewStatusFetcher(daemonClient, c.term, 2*time.Second)
	c.router.SetStatusFetcher(c.statusFetcher)

	return c
}

// setupTerminalOverlay constructs the overlay components (gate, filter,
// indicator, input router, status fetcher, daemon adapters) and stores
// them on the pipelineRuntime. Extracted from runOverlayPipeline so the
// outer flow stays readable.
func setupTerminalOverlay(ctx context.Context, handle *ptyHandle, rt *pipelineRuntime) {
	// Gate is the final stage before stdout — when the menu is open it
	// freezes output (buffering it for the close) to prevent corruption.
	core := newOverlayCore(handle.Backend, handle.Width, handle.Height, showIndicator, overlay.NewOutputGate(os.Stdout))
	rt.outputGate = core.gate
	rt.termOverlay = core.term
	rt.inputRouter = core.router
	core.router.SetQuitHandler(handle.Quit)
	rt.daemonConn = core.daemonConn
	rt.statusFetcher = core.statusFetcher

	// Output filter protects the indicator bar. Filter writes to gate
	// (not directly to stdout) so the gate can freeze for menus.
	if showIndicator {
		filterCfg := overlay.FilterConfig{
			ProtectBottomRows: 1,
			RedrawInterval:    200 * time.Millisecond,
			OnRedraw: func() {
				if rt.termOverlay != nil {
					rt.termOverlay.RedrawAfterChildOutput()
				}
			},
		}
		rt.outputFilter = overlay.NewProtectedWriter(rt.outputGate, handle.Width, handle.Height, filterCfg)
		rt.termOverlay.SetAltScreenChecker(rt.outputFilter.InAltScreen)
		rt.termOverlay.SetChildMouseRestore(rt.outputFilter.ChildMouseRestore)
		// The filter models the host terminal's cursor from the bytes it sends,
		// so overlay draws can restore it with an absolute CUP. Without this the
		// overlay uses the terminal's single SCP/RCP save slot, which the child
		// TUI also uses — see internal/overlay/cursorpark.go.
		overlay.SetChildCursorSource(rt.outputFilter.HoldChildCursor)
	}

	// Repaint the child from our own model of its screen when a panel closes
	// over a fullscreen TUI. Loaded lazily: the monitor is created by the
	// PTY-output goroutine, which may not have run yet.
	if rt.termOverlay != nil {
		rt.termOverlay.SetChildScreenSource(func() []byte {
			am := rt.activityMon.Load()
			if am == nil {
				return nil
			}
			return am.RenderScreen()
		})
	}

	// Gate-unfreeze callback re-enforces the scroll region and on Unix
	// also kicks the child with SIGWINCH to force a redraw clearing
	// any artifacts the menu left behind. Windows skips the SIGWINCH —
	// see run_windows.go for the rationale.
	rt.outputGate.SetCallbacks(nil, func() {
		// When the child is in the alternate screen buffer, the overlay drew
		// panels directly into that buffer, so the child must repaint. Newer
		// renderers ignore a same-size SIGWINCH (PreRedraw), so force the
		// repaint with a winsize jiggle. On the main screen, ExitAltScreen
		// already restored the child's content, so a plain SIGWINCH suffices.
		// When the overlay repainted from its model the screen is already
		// right: the child is not asked at all.
		inAlt := rt.outputFilter != nil && rt.outputFilter.InAltScreen()
		switch {
		case inAlt && rt.termOverlay != nil && rt.termOverlay.RepaintedFromModel():
		case inAlt && handle.ForceRepaint != nil:
			handle.ForceRepaint()
		case handle.PreRedraw != nil:
			handle.PreRedraw()
		}
		if rt.outputFilter != nil {
			rt.outputFilter.EnforceScrollRegion()
		}
	})

	// Surface the in-process alert-queue depth in the status bar / overview.
	// Read lazily through the atomic pointer because the scanner is created
	// by the PTY-output goroutine, which may not have run yet.
	rt.statusFetcher.SetQueueDepthProvider(func() overlay.QueueDepth {
		if s := rt.alertScanner.Load(); s != nil {
			return s.DepthSnapshot()
		}
		return overlay.QueueDepth{}
	})
	rt.statusFetcher.Start(ctx)

	// Forwarding pause/resume: gate the in-process PTY injection and tell the
	// daemon to drop incident-digest pings for this session. rt.netOverlay and
	// rt.daemonHandle are captured lazily (set earlier in the run flow).
	rt.inputRouter.SetForwardingToggle(func(paused bool) {
		if rt.netOverlay != nil {
			rt.netOverlay.SetForwardingPaused(paused)
		}
		if rt.daemonHandle != nil {
			rt.daemonHandle.SetForwarding(paused)
		}
	})
}

// currentProjectPath returns the working directory as the project path.
// ptyHandle doesn't carry one (it's only used by the summarizer).
func currentProjectPath() string {
	cwd, _ := os.Getwd()
	return cwd
}

// overlaySessionSocketPath returns the per-session overlay socket path,
// preferring the user-supplied --overlay-socket value when set. The
// session code is sanitized so it can safely appear in a path component.
func overlaySessionSocketPath(sessionCode string) string {
	if overlaySocketPath != "" {
		return overlaySocketPath
	}
	defaultPath := DefaultOverlaySocketPath()
	if defaultPath == "" {
		return ""
	}
	dir := filepath.Dir(defaultPath)
	safeCode := pathutil.SafePathComponent(sessionCode)
	return filepath.Join(dir, fmt.Sprintf("devtool-overlay-%s.sock", safeCode))
}

// The scanner groups by proxy while it waits for an idle terminal. Preserve
// each preflighted panel message as one injection, even in a mixed batch.
func deliverAlertText(batch *overlay.AlertBatch, paused bool, send func(string, int)) {
	if paused {
		batch = batch.ProtectedOnly()
		if batch == nil {
			return
		}
	}
	rest := *batch
	flush := func(matches []*overlay.AlertMatch) {
		rest.Matches = matches
		if text := rest.Format(); text != "" {
			send(text, len(matches))
			rest.Suppressed = 0
		}
	}
	start := 0
	for i, m := range batch.Matches {
		if m.Protected && m.Pattern != nil && m.Pattern.ID == "user:panel_message" {
			flush(batch.Matches[start:i])
			send(m.RenderedText, 1)
			start = i + 1
		}
	}
	flush(batch.Matches[start:])
	if rest.Suppressed > 0 {
		send(fmt.Sprintf("%d alerts suppressed while busy.\n", rest.Suppressed), 0)
	}
}
