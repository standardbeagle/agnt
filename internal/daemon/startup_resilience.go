// Package daemon provides the background daemon service.
package daemon

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/url"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/debug"
	"github.com/standardbeagle/agnt/internal/platform"
	"github.com/standardbeagle/agnt/internal/project"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/go-cli-server/process"
	"github.com/standardbeagle/go-cli-server/script"
)

// StartScriptConfig holds configuration for starting a script/process.
// This unified config is used by both autostartScript and hub handlers
// to ensure consistent behavior (EADDRINUSE recovery, URL tracking, auto-restart).
type StartScriptConfig struct {
	// ProcessID is the unique identifier for the process
	ProcessID string
	// ProjectPath is the root project directory (where .agnt.kdl is located).
	// Used for session association and proxy event handling.
	// If empty, defaults to WorkingDir.
	ProjectPath string
	// WorkingDir is the working directory for the process (may differ from ProjectPath
	// when script has cwd configured)
	WorkingDir string
	// Command is the executable to run
	Command string
	// Args are the command arguments
	Args []string
	// Env are environment variables (KEY=VALUE format)
	Env []string
	// ExpectedPorts are the ports the process is expected to use (for pre-flight cleanup and EADDRINUSE recovery)
	ExpectedPorts []int
	// URLMatchers are patterns for URL detection in output
	URLMatchers []string
	// AutoRestart enables automatic restart on process exit
	AutoRestart bool
	// AutoRestartConfig is optional custom restart configuration
	AutoRestartConfig *AutoRestartConfig
	// SkipPortCleanup forbids killing whatever holds ExpectedPorts, both in the
	// pre-flight cleanup and in EADDRINUSE recovery. Set when the port-conflict
	// policy or the user declined the kill; the process then starts anyway and
	// fails on bind if the port really is taken.
	SkipPortCleanup bool
}

// portCleanupDeclinedKey marks a launch context whose port cleanup was
// declined — by port-conflict "skip" or by AUTOSTART CONTINUE.
type portCleanupDeclinedKey struct{}

// withPortCleanupDeclined returns a ctx under which script launches kill no
// port holders.
func withPortCleanupDeclined(ctx context.Context) context.Context {
	return context.WithValue(ctx, portCleanupDeclinedKey{}, true)
}

func portCleanupDeclined(ctx context.Context) bool {
	declined, _ := ctx.Value(portCleanupDeclinedKey{}).(bool)
	return declined
}

// StartScriptResult holds the result of starting a script.
type StartScriptResult struct {
	Process *process.ManagedProcess
	Reused  bool // True if an existing process was reused
}

// StartScript starts a script/process with unified behavior:
// - Pre-flight port cleanup and EADDRINUSE recovery
// - URL matcher setup for proxy auto-creation
// - Auto-restart registration for crash recovery
//
// This is the canonical way to start processes in the daemon.
// Both autostartScript and hub handlers should use this.
func (d *Daemon) StartScript(ctx context.Context, cfg StartScriptConfig) (*StartScriptResult, error) {
	// Default ProjectPath to WorkingDir if not set, and normalize so the
	// scriptRegistry key matches what RunAutostart / SCRIPT LIST / cleanup
	// paths use. Without this, callers that pass a raw cwd (e.g. Windows
	// mixed-case 'C:\Users\RUNNER~1\...') stash the entry under one key and
	// subsequent lookups with the normalized form miss it.
	projectPath := cfg.ProjectPath
	if projectPath == "" {
		projectPath = cfg.WorkingDir
	}
	projectPath = normalizePath(projectPath)

	// Ensure a ScriptEntry exists (idempotent). For standalone processes not
	// from .agnt.kdl, this creates the entry so the code path is uniform.
	//
	// The registry keys on (projectPath, name); with either empty the entry is
	// unreachable from SCRIPT LIST and the project-scoped cleanup paths, so a
	// registration would be write-only. Skip it rather than store an orphan.
	//
	// Only when no entry exists: an autostarted script was registered with its
	// full .agnt.kdl config a moment ago, and upserting this reduced config
	// (command and args only) over it replaced that entry. The next autostart
	// then saw a config change and swapped in a fresh idle entry for a script
	// that was still running.
	scriptName := stripProcessPrefix(cfg.ProcessID)
	switch _, registered := d.scriptRegistry.Get(scriptName, projectPath); {
	case registered:
		// keep the registered entry and its config
	case scriptName != "" && projectPath != "":
		if _, err := d.registerScriptEntry(scriptName, projectPath, &script.Config{
			Command: cfg.Command,
			Args:    cfg.Args,
		}); err != nil {
			return nil, fmt.Errorf("script registry: %w", err)
		}
	default:
		debug.Warn("daemon", "StartScript: no script entry for %q (name=%q project=%q)", cfg.ProcessID, scriptName, projectPath)
	}

	// Set URL matchers BEFORE starting the process to ensure they're available
	// when the URL tracker first scans the process output
	if len(cfg.URLMatchers) > 0 {
		d.urlTracker.SetURLMatchers(cfg.ProcessID, cfg.URLMatchers)
		debug.Log("daemon", "Pre-set URL matchers for %s: %v", cfg.ProcessID, cfg.URLMatchers)
	}

	// Record whether this process's port cleanup was declined. Every launch of
	// it reads the mark, so a later auto-restart or PROC RESTART honours the
	// decision too; a start that did not decline clears a stale one.
	if cfg.SkipPortCleanup {
		d.portKillDeclined.Store(cfg.ProcessID, struct{}{})
	} else {
		d.portKillDeclined.Delete(cfg.ProcessID)
	}

	// Start with automatic EADDRINUSE recovery.
	// Pass autoRestart so that non-EADDRINUSE early exits are treated as the
	// first crash cycle rather than fatal startup failures.
	proc, startupErr := d.startScriptWithRetry(ctx, cfg.ProcessID, projectPath, cfg.WorkingDir, cfg.Command, cfg.Args, cfg.Env, cfg.ExpectedPorts, cfg.AutoRestart)
	if startupErr != nil {
		// Clean up pre-set matchers on failure
		d.urlTracker.SetURLMatchers(cfg.ProcessID, nil)

		if startupErr.ErrorType == "port_held" {
			return nil, startupErr // already recorded by the launch guard
		}

		// Any exit inside the startup watch comes back as a startup error.
		// For an ad-hoc launch that exited 0 it is a one-shot command that
		// finished — a build, a migration, an `echo`. Recording that as an
		// error told the agent a successful command had failed to start. The
		// error is still returned: callers that need the distinction (PROC
		// RUN, RUN, dependency ordering) read the process's exit themselves.
		if d.isAdHocLaunch(cfg.ProcessID) {
			if exited, getErr := d.hub.ProcessManager().GetByPath(cfg.ProcessID, projectPath); getErr == nil &&
				exited.State() == process.StateStopped && exited.ExitCode() == 0 {
				d.startupErrorStore.Add(&StartupLogEntry{
					ProcessID:  cfg.ProcessID,
					ScriptName: stripProcessPrefix(cfg.ProcessID),
					Level:      "info",
					EventType:  "completed",
					Message:    fmt.Sprintf("command finished with exit code 0 (runtime %s)", formatRestartRuntime(exited.Runtime())),
					Timestamp:  time.Now(),
				})
				return nil, startupErr
			}
		}

		// Record in startup error store for later diagnosis
		d.startupErrorStore.Add(&StartupLogEntry{
			ProcessID:  cfg.ProcessID,
			ScriptName: stripProcessPrefix(cfg.ProcessID),
			Level:      "error",
			EventType:  startupErr.ErrorType,
			Message:    startupErr.Message,
			Output:     startupErr.Output,
			Port:       startupErr.Port,
			Timestamp:  time.Now(),
		})

		return nil, startupErr
	}

	// A deferred launch (runProcessAfterDeps) learns the exact lifetime it owns.
	notifyLaunchCapture(ctx, proc)

	// Register for auto-restart if enabled. When the process exits quickly
	// (e.g. `exit 1`), startScriptWithRetry returns the already-failed proc.
	// monitorProcess finds it via GetByPath, receives from the already-closed
	// proc.Done(), and proceeds with restart logic immediately. It must get the
	// normalized projectPath the process was registered under: with any other
	// spelling the lookup misses and the monitor silently drops the entry.
	if cfg.AutoRestart && d.autoRestarter != nil {
		restartConfig := DefaultAutoRestartConfig()
		restartConfig.Enabled = true
		if cfg.AutoRestartConfig != nil {
			restartConfig = *cfg.AutoRestartConfig
		}
		d.autoRestarter.Register(cfg.ProcessID, restartConfig, cfg.Command, cfg.Args, cfg.Env, cfg.ExpectedPorts, projectPath, cfg.WorkingDir)
		debug.Log("daemon", "Registered %s for auto-restart", cfg.ProcessID)
	}

	return &StartScriptResult{
		Process: proc,
		Reused:  false, // startScriptWithRetry always creates new process
	}, nil
}

// StartupError represents a startup failure with recovery information.
type StartupError struct {
	ProcessID string
	Port      int
	ErrorType string // "EADDRINUSE", "generic"
	Message   string
	Output    string // Last lines of process output (for user-facing diagnostics)
	// ExitCode is the process's exit code when it died inside the startup
	// window (ErrorType "startup_failed"); 0 otherwise.
	ExitCode int
	Retried  bool
}

// loaderInitRetryBackoff is the pause before relaunching a process that died
// in Windows loader initialisation, long enough for the burst of process
// starts that exhausted the desktop heap to pass.
const loaderInitRetryBackoff = 500 * time.Millisecond

// isTransientLaunchFailure reports whether a startup failure is a process that
// died in Windows loader initialisation (STATUS_DLL_INIT_FAILED) before any of
// its own code ran, so launching it again cannot repeat a side effect.
func isTransientLaunchFailure(e *StartupError) bool {
	return e != nil && e.ErrorType == "startup_failed" && platform.IsTransientLaunchFailure(e.ExitCode)
}

// startupExitMessage is the message for a process that exited inside the
// startup window. A Windows loader status is spelled out ("Windows could not
// initialise the process (STATUS_DLL_INIT_FAILED, 0xC0000142) ..."), never a
// bare negative exit code.
func startupExitMessage(exitCode int) string {
	if explanation := platform.ExitCodeExplanation(exitCode); explanation != "" {
		return fmt.Sprintf("process exited during startup: %s (exit code %d)", explanation, exitCode)
	}
	return fmt.Sprintf("process exited with code %s during startup", platform.FormatExitCode(exitCode))
}

// launchRetryingLoaderInit runs launch (spawn plus startup watch) and, when
// that attempt died in Windows loader initialisation, waits backoff, calls
// discard on the dead lifetime and runs launch exactly once more. Any other
// outcome, and a cancelled ctx during the wait, returns the first attempt as
// it stands. A second loader failure comes back Retried with a message that
// says so.
func launchRetryingLoaderInit(
	ctx context.Context,
	backoff time.Duration,
	launch func() (*process.ManagedProcess, *StartupError),
	discard func(failed *process.ManagedProcess, err *StartupError),
) (*process.ManagedProcess, *StartupError) {
	proc, startupErr := launch()
	if !isTransientLaunchFailure(startupErr) {
		return proc, startupErr
	}

	timer := time.NewTimer(backoff)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return proc, startupErr
	case <-timer.C:
	}

	discard(proc, startupErr)
	proc, retryErr := launch()
	if retryErr != nil {
		retryErr.Retried = true
		if isTransientLaunchFailure(retryErr) {
			retryErr.Message += "; it failed the same way when launched a second time"
		}
	}
	return proc, retryErr
}

func (e *StartupError) Error() string {
	return e.Message
}

// portPatterns matches common port specifications in scripts
var portPatterns = []*regexp.Regexp{
	regexp.MustCompile(`-p\s+(\d+)`),           // -p 3000
	regexp.MustCompile(`--port[=\s]+(\d+)`),    // --port 3000 or --port=3000
	regexp.MustCompile(`PORT[=:]\s*(\d+)`),     // PORT=3000 or PORT: 3000
	regexp.MustCompile(`localhost:(\d+)`),      // localhost:3000
	regexp.MustCompile(`127\.0\.0\.1:(\d+)`),   // 127.0.0.1:3000
	regexp.MustCompile(`0\.0\.0\.0:(\d+)`),     // 0.0.0.0:3000
	regexp.MustCompile(`next dev.*-p\s*(\d+)`), // next dev -p 3000
	regexp.MustCompile(`vite.*--port\s*(\d+)`), // vite --port 3000
}

// eaddrinusePatterns matches EADDRINUSE error messages across platforms.
// Includes Node.js EADDRINUSE, Go bind errors, .NET HttpListener conflicts,
// and generic port-in-use messages.
var eaddrinusePatterns = []*regexp.Regexp{
	regexp.MustCompile(`(?i)EADDRINUSE.*:(\d+)`),
	regexp.MustCompile(`(?i)address already in use.*:(\d+)`),
	regexp.MustCompile(`(?i)listen.*EADDRINUSE`),
	regexp.MustCompile(`(?i)port (\d+).*already in use`),
	regexp.MustCompile(`(?i)address.*:(\d+).*in use`),
	// .NET HttpListener / HTTP.sys on Windows
	regexp.MustCompile(`(?i)conflicts with an existing registration.*:(\d+)`),
	regexp.MustCompile(`(?i)Failed to listen on prefix.*:(\d+)`),
	// .NET Kestrel
	regexp.MustCompile(`(?i)Unable to bind to.*:(\d+)`),
	// Python
	regexp.MustCompile(`(?i)OSError.*Address already in use.*:(\d+)`),
	regexp.MustCompile(`(?i)\[Errno 98\].*:(\d+)`),    // Linux
	regexp.MustCompile(`(?i)\[Errno 10048\].*:(\d+)`), // Windows
}

// bareColonPortPattern matches any ":<port>" token; used as a fallback when an
// eaddrinuse pattern matched but captured no port. Package-level so it is
// compiled once, not on every extractPortFromError call.
var bareColonPortPattern = regexp.MustCompile(`:(\d{2,5})\b`)

// extractPortFromCommand extracts a port number from a command and its arguments.
func extractPortFromCommand(command string, args []string) int {
	// Build full command line for pattern matching
	fullCmd := command + " " + strings.Join(args, " ")

	for _, pattern := range portPatterns {
		if matches := pattern.FindStringSubmatch(fullCmd); len(matches) > 1 {
			if port, err := strconv.Atoi(matches[1]); err == nil && port > 0 && port < 65536 {
				return port
			}
		}
	}
	return 0
}

// extractPortFromProxyConfig gets the expected port from a proxy configuration.
func extractPortFromProxyConfig(proxyConfig *config.ProxyConfig) int {
	if proxyConfig == nil {
		return 0
	}

	// Direct port specification
	if proxyConfig.Port > 0 {
		return proxyConfig.Port
	}

	// Extract from URL
	if proxyConfig.URL != "" {
		if u, err := url.Parse(proxyConfig.URL); err == nil {
			if port := u.Port(); port != "" {
				if p, err := strconv.Atoi(port); err == nil {
					return p
				}
			}
		}
	}

	// Extract from legacy target
	if proxyConfig.Target != "" {
		if u, err := url.Parse(proxyConfig.Target); err == nil {
			if port := u.Port(); port != "" {
				if p, err := strconv.Atoi(port); err == nil {
					return p
				}
			}
		}
	}

	// Fallback port (used when URL detection fails)
	if proxyConfig.FallbackPort > 0 {
		return proxyConfig.FallbackPort
	}

	return 0
}

// detectEADDRINUSE checks process output for EADDRINUSE errors.
// Returns the port number if found, 0 otherwise.
func detectEADDRINUSE(output string) int {
	for _, pattern := range eaddrinusePatterns {
		if matches := pattern.FindStringSubmatch(output); len(matches) > 1 {
			if port, err := strconv.Atoi(matches[1]); err == nil && port > 0 && port < 65536 {
				return port
			}
		}
		// Pattern matched but no port captured - try to find port separately
		if pattern.MatchString(output) {
			// Look for any port number in the error line
			if matches := bareColonPortPattern.FindStringSubmatch(output); len(matches) > 1 {
				if port, err := strconv.Atoi(matches[1]); err == nil && port > 0 && port < 65536 {
					return port
				}
			}
		}
	}
	return 0
}

// preflightPortCleanup clears approved listeners for a launch or bind retry.
func (d *Daemon) preflightPortCleanup(ctx context.Context, projectPath, processID string, port int) ([]int, error) {
	if port <= 0 {
		return nil, nil
	}

	debug.Log("daemon", "Pre-flight cleanup: checking port %d", port)

	defer invalidatePortsCache()
	killedPIDs, protected, err := killPortHolders(ctx, port, d.launchPortOps(ctx, projectPath, processID, port))
	if err != nil {
		return nil, err
	}
	if len(protected) > 0 {
		return nil, fmt.Errorf("port %d held by daemon or managed process (PIDs %v), kill skipped", port, protected)
	}

	if len(killedPIDs) > 0 {
		debug.Info("daemon", "Pre-flight cleanup: killed %d process(es) on port %d: %v", len(killedPIDs), port, killedPIDs)
		// Poll until the port is actually free (up to 5 seconds)
		d.waitForPortFree(ctx, port, 5*time.Second)
	}

	return killedPIDs, nil
}

// dialPort opens the probe connection. A variable so a slow answer can be
// injected.
var dialPort = net.DialTimeout

// portAnswers reports whether something listens on port on the IPv4 or IPv6
// loopback address. A free port refuses at once, so a connection that times out
// is a listener too busy to answer. Windows retries a refused connection for
// longer than the timeout, so there a timeout counts only if the address cannot
// be opened either.
func portAnswers(port int) bool {
	for _, host := range []string{"127.0.0.1", "::1"} {
		addr := net.JoinHostPort(host, strconv.Itoa(port))
		conn, err := dialPort("tcp", addr, 100*time.Millisecond)
		if err == nil {
			_ = conn.Close()
			return true
		}
		var netErr net.Error
		if errors.As(err, &netErr) && netErr.Timeout() &&
			(runtime.GOOS != "windows" || !canListen(addr)) {
			return true
		}
	}
	return false
}

func canListen(addr string) bool {
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return false
	}
	_ = ln.Close()
	return true
}

// waitForPortFree polls until the given port is free, timeout expires or ctx
// ends.
// Checks both IPv4 and IPv6 loopback since the process may bind on either.
func (d *Daemon) waitForPortFree(ctx context.Context, port int, timeout time.Duration) {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if !portAnswers(port) {
			debug.Log("daemon", "Port %d is free", port)
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(200 * time.Millisecond):
		}
	}
	debug.Warn("daemon", "Port %d still in use after %v", port, timeout)
	d.daemonStartupLogPort("warning", "port_cleanup_timeout",
		fmt.Sprintf("port %d still in use after %v", port, timeout), port)
}

// startScriptWithRetry starts a script with automatic EADDRINUSE recovery.
// It monitors the process output for startup failures and retries once after cleanup.
// projectPath is the root project directory (for session association).
// workingDir is the actual working directory for the process (may differ when script has cwd).
func (d *Daemon) startScriptWithRetry(
	ctx context.Context,
	processID string,
	projectPath string,
	workingDir string,
	command string,
	args []string,
	env []string,
	expectedPorts []int,
	autoRestart bool,
) (*process.ManagedProcess, *StartupError) {

	// Remember the env as configured, before secret injection: PROC RESTART
	// relaunches from it, so a deleted secret is not carried forward and
	// injected pairs do not pile up on every restart.
	env = configuredEnv(env)
	d.launchEnv.Store(processID, env)

	// Consume store-held secrets by NAME: agnt-managed processes get them as
	// env vars at spawn, so the values never pass through the agent/channel.
	// The outbox's mail addresses go in here too.
	env = d.launchEnviron(projectPath, processID, env)
	record := classifyLaunch(projectPath, env)
	d.checkMocksFromWindows(projectPath, processID, command, args)

	killDeclined, refusal := d.checkLaunchPorts(ctx, projectPath, processID, expectedPorts)
	if refusal != nil {
		return nil, refusal
	}

	// Wire output callback to feed ScriptEntry output buffer and broadcast to stream sinks.
	// The OutputCallback does not distinguish stdout/stderr, so stream is set to "combined".
	var scriptEntry *script.Entry
	if e, ok := d.scriptRegistry.Get(stripProcessPrefix(processID), projectPath); ok {
		scriptEntry = e
	}
	outputCB := d.processOutputCallback(processID, projectPath, scriptEntry)

	// URL state is keyed by process id and survives a dead lifetime that is
	// replaced in place, so a relaunch would inherit the old URLs (instant
	// false readiness in monitorStartupFailure) and the exhausted scan offsets
	// (its own URL never detected). Start each lifetime from a clean slate.
	d.clearURLStateForLaunch(processID, projectPath)

	// Monitor for early failure (first N seconds, configurable via DaemonConfig).
	// Use first expected port for EADDRINUSE detection.
	expectedPort := 0
	if len(expectedPorts) > 0 {
		expectedPort = expectedPorts[0]
	}
	monitorTimeout := d.config.StartupMonitorTimeout
	if monitorTimeout <= 0 {
		monitorTimeout = 3 * time.Second
	}

	// Start the process and watch its startup window.
	launch := func() (*process.ManagedProcess, *StartupError) {
		result, err := d.hub.ProcessManager().StartOrReuse(ctx, process.ProcessConfig{
			ID:             processID,
			ProjectPath:    projectPath,
			WorkingDir:     workingDir,
			Command:        command,
			Args:           args,
			Env:            env,
			OutputCallback: outputCB,
			// Only a RUN caller can ask for a stdin pipe; the mark makes every
			// launch of that process — retry, restart — keep it.
			EnableStdin: d.runStdinEnabled(processID),
		})
		if err != nil {
			return nil, &StartupError{
				ProcessID: processID,
				ErrorType: "start_failed",
				Message:   fmt.Sprintf("failed to start process: %v", err),
			}
		}
		if !result.Reused {
			d.recordLaunch(result.Process, record)
		}
		return result.Process, d.monitorStartupFailure(ctx, result.Process, expectedPort, monitorTimeout)
	}

	// A process that died in Windows loader initialisation never ran its own
	// code: launch it once more before calling it a failure. The dead lifetime
	// is dropped the way the EADDRINUSE recovery drops its failed attempt, so
	// its exit is not stamped as the relaunch's.
	discard := func(failed *process.ManagedProcess, failure *StartupError) {
		debug.Warn("daemon", "%s died in Windows loader initialisation, relaunching once: %s", processID, failure.Message)
		d.recordStartupEntry(processID, stripProcessPrefix(processID), "warning", "loader_init_retry",
			failure.Message+"; launching it once more", failure.Port)
		if scriptEntry, ok := d.scriptRegistry.GetByProcessID(processID); ok {
			scriptEntry.AddRestartMarker()
		}
		owner, hadOwner := d.incidentProcessOwner.Load(failed.ID)
		d.retireIncidentProcessOwner(failed.ID)
		d.hub.ProcessManager().RemoveByPath(processID, projectPath)
		d.clearURLStateForLaunch(processID, projectPath)
		if hadOwner {
			d.incidentProcessOwner.Store(processID, owner)
		}
	}

	proc, startupErr := launchRetryingLoaderInit(ctx, loaderInitRetryBackoff, launch, discard)
	if proc == nil {
		return nil, startupErr
	}
	if startupErr == nil {
		d.watchProcessExit(proc)
		return proc, nil
	}

	// EADDRINUSE recovery kills the port holder. With cleanup declined that is
	// exactly what must not happen, so the failure is reported as it stands.
	if startupErr.ErrorType == "EADDRINUSE" && killDeclined {
		startupErr.Message = fmt.Sprintf("port %d already in use; port cleanup was declined, so the process holding it was not killed", startupErr.Port)
		d.recordStartupEntry(processID, stripProcessPrefix(processID), "warning", "eaddrinuse_cleanup_declined",
			startupErr.Message, startupErr.Port)
	}

	// Startup failed - check if it's EADDRINUSE
	if startupErr.ErrorType != "EADDRINUSE" || killDeclined {
		// When auto-restart is enabled, a quick exit (e.g. `exit 1`) is the
		// first crash cycle — not a fatal failure. Return the failed proc so
		// StartScript can register it with the auto-restarter. The auto-restarter
		// calls proc.Done() (already closed) and immediately schedules the restart.
		// The exit watcher still records this lifetime's death (exit info,
		// crash incident, on-crash hook) — a crash cycle is not silent.
		if autoRestart {
			debug.Log("daemon", "auto-restart: treating quick exit of %s as first crash cycle", processID)
			d.watchProcessExit(proc)
			return proc, nil
		}
		// Process crashed during startup — still fire on-crash hook. proc.Done()
		// is already closed so the goroutine proceeds immediately.
		d.watchProcessExit(proc)
		return nil, startupErr
	}

	debug.Info("daemon", "Detected EADDRINUSE on port %d for %s, attempting recovery", startupErr.Port, processID)
	d.recordStartupEntry(processID, "", "warning", "eaddrinuse_detected",
		fmt.Sprintf("EADDRINUSE on port %d, attempting recovery", startupErr.Port), startupErr.Port)

	// Record EADDRINUSE retry in ScriptEntry
	if scriptEntry, ok := d.scriptRegistry.GetByProcessID(processID); ok {
		scriptEntry.AddRestartMarker()
	}

	// Stop the failed process. One that did not end keeps its registration: a
	// second copy beside it would leave the first with nothing tracking it.
	if err := d.stopManaged(context.WithoutCancel(ctx), proc); err != nil {
		debug.Log("startup-resilience", "stop of EADDRINUSE process %s failed during recovery: %v", processID, err)
		if !proc.IsDone() {
			d.recordStartupEntry(processID, stripProcessPrefix(processID), "warning", "stop_failed",
				fmt.Sprintf("EADDRINUSE recovery ended: %v", err), startupErr.Port)
			d.watchProcessExit(proc)
			startupErr.Message = fmt.Sprintf("%s; not started again: %v", startupErr.Message, err)
			return nil, startupErr
		}
	}
	// The retry reuses outputCB, which captured this owner's pointer, and
	// stampIncidentOwner accepts an event only while the registry holds that
	// same pointer. Keep it to reinstate for the retry; retired here, so the
	// failed attempt's exit is not stamped as the retry's.
	owner, hadOwner := d.incidentProcessOwner.Load(proc.ID)
	d.retireIncidentProcessOwner(proc.ID)
	d.hub.ProcessManager().RemoveByPath(processID, projectPath)

	// Clean up the port
	portToClean := startupErr.Port
	if portToClean == 0 && expectedPort > 0 {
		portToClean = expectedPort
	}

	if portToClean > 0 {
		killedPIDs, err := d.preflightPortCleanup(ctx, projectPath, processID, portToClean)
		if refusal, ok := err.(*StartupError); ok {
			return nil, refusal
		}
		if err == errPortCleanupDeclined {
			startupErr.Message = d.recordPortDecline(processID, portToClean)
			return nil, startupErr
		}
		if errors.Is(err, errPortHolderUnknown) {
			// Nothing to kill, but the port may still free itself below.
			d.recordStartupEntry(processID, stripProcessPrefix(processID), "warning", "port_cleanup_failed",
				fmt.Sprintf("EADDRINUSE recovery: %v", err), portToClean)
			err = nil
		}
		if err != nil {
			return nil, &StartupError{
				ProcessID: processID,
				Port:      portToClean,
				ErrorType: "cleanup_failed",
				Message:   fmt.Sprintf("EADDRINUSE recovery failed: could not cleanup port %d: %v", portToClean, err),
				Retried:   true,
			}
		}
		if len(killedPIDs) == 0 {
			// No process found — port may be in TIME_WAIT or held by the kernel.
			// Wait for it to free naturally before retrying.
			debug.Log("daemon", "Port %d in use but no process found — waiting for release", portToClean)
			d.waitForPortFree(ctx, portToClean, 10*time.Second)
		}
		debug.Info("daemon", "Killed %d process(es) on port %d, retrying startup", len(killedPIDs), portToClean)
		d.recordStartupEntry(processID, "", "info", "eaddrinuse_killed",
			fmt.Sprintf("killed %d process(es) on port %d for EADDRINUSE recovery", len(killedPIDs), portToClean), portToClean)
	}

	// The cleanup above can take seconds. A launch cancelled meanwhile must not
	// start a process: whoever cancelled it may have stopped waiting for one.
	if err := ctx.Err(); err != nil {
		return nil, &StartupError{
			ProcessID: processID,
			Port:      portToClean,
			ErrorType: "retry_failed",
			Message:   fmt.Sprintf("retry after EADDRINUSE cancelled: %v", err),
		}
	}

	// Retry: Start the process again, with the same output callback as the
	// first attempt — without it the recovered process is cut off from script
	// history, output streaming, and alert classification.
	d.clearURLStateForLaunch(processID, projectPath)
	if hadOwner {
		d.incidentProcessOwner.Store(processID, owner)
	}
	result, err := d.hub.ProcessManager().StartOrReuse(ctx, process.ProcessConfig{
		ID:             processID,
		ProjectPath:    projectPath,
		WorkingDir:     workingDir,
		Command:        command,
		Args:           args,
		Env:            env,
		OutputCallback: outputCB,
		// Only a RUN caller can ask for a stdin pipe; the mark makes every
		// launch of that process — retry, restart — keep it.
		EnableStdin: d.runStdinEnabled(processID),
	})
	if err != nil {
		d.retireIncidentProcessOwner(processID)
		return nil, &StartupError{
			ProcessID: processID,
			Port:      portToClean,
			ErrorType: "retry_failed",
			Message:   fmt.Sprintf("retry after EADDRINUSE failed: %v", err),
			Retried:   true,
		}
	}

	proc = result.Process

	// Monitor the retry
	retryErr := d.monitorStartupFailure(ctx, proc, expectedPort, monitorTimeout)
	if retryErr != nil {
		retryErr.Retried = true
		// An EADDRINUSE seen in the output of a process that is still alive
		// leaves it running and registered under this id, cut off from every
		// owner. Stop it the way the first attempt's recovery does.
		if proc.State() == process.StateRunning || proc.State() == process.StateStarting {
			if err := d.stopManaged(context.WithoutCancel(ctx), proc); err != nil {
				debug.Log("startup-resilience", "stop of failed EADDRINUSE retry %s failed: %v", processID, err)
				d.recordStartupEntry(processID, stripProcessPrefix(processID), "warning", "stop_failed",
					fmt.Sprintf("EADDRINUSE retry failed and the process could not be stopped: %v", err), retryErr.Port)
				retryErr.Message = fmt.Sprintf("%s; it could not be stopped: %v", retryErr.Message, err)
			}
		}
		// Mirror the first attempt: the exit watcher records this death, and
		// with auto-restart the failure is a crash cycle for the restarter.
		d.watchProcessExit(proc)
		if autoRestart {
			// The caller sees no error on this path, so record it here.
			d.recordStartupEntry(processID, stripProcessPrefix(processID), "warning", "eaddrinuse_retry_failed",
				retryErr.Message, retryErr.Port)
			return proc, nil
		}
		return nil, retryErr
	}

	debug.Info("daemon", "Successfully recovered from EADDRINUSE for %s", processID)
	d.recordStartupEntry(processID, "", "info", "eaddrinuse_recovered",
		"successfully recovered from EADDRINUSE", 0)
	d.watchProcessExit(proc)
	return proc, nil
}

// processOutputCallback builds the per-line output callback every managed
// process is started with: it appends to the script entry's history (when the
// process has one), broadcasts the line to stream sinks, and feeds the alert
// scanner. The incident owner is read once, here, so every alert the process
// raises carries the owner of this lifetime — register the owner first.
func (d *Daemon) processOutputCallback(processID, projectPath string, scriptEntry *script.Entry) func(string, string) {
	owner, _ := d.incidentProcessOwner.Load(processID)
	lifetimeOwner := ownerAsIncidentResource(owner)
	return func(_ string, line string) {
		d.mem.NoteActivity()
		if scriptEntry != nil {
			scriptEntry.AppendOutput(line)
		}
		d.eventHub.BroadcastProcessOutput(proxy.LogEntry{
			Type: proxy.LogTypeProcessOutput,
			ProcessOutput: &proxy.ProcessOutputEvent{
				ProcessID: processID,
				Stream:    "combined",
				Line:      line,
				Timestamp: time.Now(),
			},
		}, projectPath)
		d.alertScannerFor(projectPath).ProcessLineWithLifetime(line, processID, lifetimeOwner)
	}
}

// clearURLStateForLaunch drops the URL tracker's per-id state ahead of a new
// lifetime under processID. A live process under the id is left alone: the
// launch will reuse it (StartOrReuse), and its URLs are still true.
func (d *Daemon) clearURLStateForLaunch(processID, projectPath string) {
	if d.urlTracker == nil {
		return
	}
	if existing, err := d.hub.ProcessManager().GetByPath(processID, projectPath); err == nil {
		if s := existing.State(); s == process.StateRunning || s == process.StateStarting {
			return
		}
	}
	d.urlTracker.ClearProcess(processID)
}

// monitorStartupFailure watches process output for early startup failures.
// Returns nil if the process starts successfully, or a StartupError if it fails.
func (d *Daemon) monitorStartupFailure(
	ctx context.Context,
	proc *process.ManagedProcess,
	expectedPort int,
	timeout time.Duration,
) *StartupError {

	deadline := time.Now().Add(timeout)
	ticker := time.NewTicker(100 * time.Millisecond)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return nil // Context cancelled, not a startup error

		case <-ticker.C:
			// Check if process is still running
			state := proc.State()
			if state == process.StateFailed || state == process.StateStopped {
				// Process died during startup - check output for cause
				stdout, _ := proc.Stdout()
				stderr, _ := proc.Stderr()
				combined := string(stdout) + "\n" + string(stderr)

				// Check for EADDRINUSE
				if port := detectEADDRINUSE(combined); port > 0 {
					return &StartupError{
						ProcessID: proc.ID,
						Port:      port,
						ErrorType: "EADDRINUSE",
						Message:   fmt.Sprintf("port %d already in use", port),
					}
				}

				// Generic startup failure
				exitCode := proc.ExitCode()
				return &StartupError{
					ProcessID: proc.ID,
					Port:      expectedPort,
					ErrorType: "startup_failed",
					Message:   startupExitMessage(exitCode),
					Output:    lastLines(combined, 15),
					ExitCode:  exitCode,
				}
			}

			// Check output even while running (some frameworks log errors but stay alive briefly)
			stderr, _ := proc.Stderr()
			// A process that is still running has not failed to start: an
			// "address already in use" line for a side port (inspector, livereload)
			// is a warning, not a dead server. When a port is declared only that port
			// counts here;
			// acting on any other port stopped a healthy process and killed whatever
			// else held that port.
			if port := detectEADDRINUSE(string(stderr)); port > 0 && (expectedPort <= 0 || port == expectedPort) {
				return &StartupError{
					ProcessID: proc.ID,
					Port:      port,
					ErrorType: "EADDRINUSE",
					Message:   fmt.Sprintf("port %d already in use", port),
				}
			}

			// Positive-readiness early exit.
			//
			// A URL detected in the process's OWN output (URLTracker scans stdout
			// and stderr — see urltracker.go) is AFFIRMATIVE evidence of health:
			// the process itself announced a serving URL (e.g. Vite's
			// "Local: http://localhost:5173/"). That is categorically different
			// from "has not crashed yet" — a URL cannot be printed by a process
			// that is mid-crash, and it cannot be attributed to a pre-existing
			// port holder (unlike a bare TCP probe), because it comes from the
			// process's captured output, not from the socket table. Once we have
			// it, blocking the caller for the remainder of the crash-watch window
			// buys nothing: the outcome is no longer uncertain.
			//
			// Ordering is load-bearing: this check runs AFTER both EADDRINUSE
			// checks above, so a process that logged EADDRINUSE (dead OR still
			// alive) is classified as a failure on this same tick before any
			// readiness is considered — crash/EADDRINUSE detection is fully
			// preserved. It also runs BEFORE the deadline check, so a healthy
			// process exits early instead of waiting out the full window.
			//
			// We deliberately do NOT treat "the process is still alive and has
			// produced no error" as ready — that is exactly the not-yet-crashed
			// trap: a `sleep 0.3 && exit 1` process is "not crashed" for its
			// first few ticks yet is not healthy. Readiness requires an
			// affirmative signal, not the absence of a negative one. (A bare
			// expected-port TCP probe was considered and rejected here: a probe
			// can succeed against a pre-existing holder while our own process is
			// mid-EADDRINUSE-crash, which would regress the in-monitor EADDRINUSE
			// recovery path. URL-from-own-output has no such ambiguity.)
			if d.urlTracker != nil && len(d.urlTracker.GetURLs(proc.ID)) > 0 {
				return nil
			}

			// Timeout check
			if time.Now().After(deadline) {
				// Process survived startup period - assume success
				return nil
			}
		}
	}
}

// getExpectedPortsForScript determines the ports a script uses.
// Checks: explicit config ports, linked proxy, command args, package.json.
func (d *Daemon) getExpectedPortsForScript(
	scriptName string,
	script *config.ScriptConfig,
	proxyConfigs map[string]*config.ProxyConfig,
	projectPath string,
	command string,
	args []string,
) []int {
	seen := make(map[int]bool)
	var ports []int
	add := func(port int) {
		if port > 0 && !seen[port] {
			seen[port] = true
			ports = append(ports, port)
		}
	}

	// Explicit ports from config (most reliable)
	for _, p := range script.Ports {
		add(p)
	}

	// Linked proxy port
	for _, proxyConfig := range proxyConfigs {
		if proxyConfig.Script == scriptName {
			add(extractPortFromProxyConfig(proxyConfig))
		}
	}

	// Extract from command line arguments
	add(extractPortFromCommand(command, args))

	// For Node.js projects, check the package.json script content
	if scriptCmd := project.GetScriptCommand(projectPath, scriptName); scriptCmd != "" {
		add(extractPortFromCommand(scriptCmd, nil))
	}

	return ports
}

// lastLines returns the last n non-empty lines from text.
func lastLines(text string, n int) string {
	lines := strings.Split(strings.TrimSpace(text), "\n")
	// Filter empty lines
	var nonEmpty []string
	for _, l := range lines {
		if trimmed := strings.TrimSpace(l); trimmed != "" {
			nonEmpty = append(nonEmpty, trimmed)
		}
	}
	if len(nonEmpty) == 0 {
		return ""
	}
	if len(nonEmpty) > n {
		nonEmpty = nonEmpty[len(nonEmpty)-n:]
	}
	return strings.Join(nonEmpty, "\n")
}
