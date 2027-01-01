package daemon

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/debug"
	"github.com/standardbeagle/agnt/internal/platform"
	"github.com/standardbeagle/agnt/internal/seams"
	"github.com/standardbeagle/go-cli-server/process"
	"github.com/standardbeagle/go-cli-server/script"
	"golang.org/x/sync/semaphore"
)

// AutoRestartConfig holds auto-restart settings for a process.
type AutoRestartConfig struct {
	Enabled       bool          // Whether auto-restart is enabled
	MaxRestarts   int           // Max restarts within window (0 = unlimited)
	RestartWindow time.Duration // Time window for restart limit (default 1 minute)
	RestartDelay  time.Duration // Delay before restart (default 1 second)
	OnlyOnError   bool          // Only restart if exit code != 0
}

// DefaultAutoRestartConfig returns sensible defaults.
// Auto-restart is disabled by default — users restart manually from the overlay
// or via MCP tools. Enable explicitly in .agnt.kdl with `auto-restart true`.
func DefaultAutoRestartConfig() AutoRestartConfig {
	return AutoRestartConfig{
		Enabled:       false,
		MaxRestarts:   5,
		RestartWindow: time.Minute,
		RestartDelay:  2 * time.Second,
		OnlyOnError:   false,
	}
}

// autoRestartDefaults is auto-restart as this daemon turns it on when nothing
// else is said.
func (d *Daemon) autoRestartDefaults() AutoRestartConfig {
	cfg := DefaultAutoRestartConfig()
	cfg.Enabled = true
	cfg.RestartDelay = d.config.periods.autoRestart
	return cfg
}

// RestartEvent captures information about a process restart for output display.
type RestartEvent struct {
	Timestamp  time.Time     // When the restart occurred
	ExitCode   int           // Exit code of the failed process
	Runtime    time.Duration // How long the process ran before failing
	LastOutput string        // Last N lines of output before crash
}

// maxRestartEvents is the maximum number of restart events to retain per process.
const maxRestartEvents = 10

// maxLastOutputLines is the number of output lines to capture from the failed process.
const maxLastOutputLines = 20

// processRestartState tracks restart history for rate limiting.
type processRestartState struct {
	config           AutoRestartConfig
	command          string
	args             []string
	env              []string
	expectedPorts    []int          // Ports to clean up before restart (preflight cleanup)
	projectPath      string         // Root project path (for session association)
	workingDir       string         // Working directory for the process (may differ from projectPath)
	restarts         []time.Time    // Timestamps of recent restarts
	restartEvents    []RestartEvent // History of restart events for output display
	consecutiveFails int            // Consecutive rapid failures for backoff calculation
	mu               sync.Mutex

	// monitorCtx/monitorCancel bound the monitor goroutine spawned for this
	// registration. Re-registering or unregistering a process cancels the old
	// monitor so it cannot race the new one through a duplicate restart.
	monitorCtx    context.Context
	monitorCancel context.CancelFunc

	// Atomic stats for lock-free reads from Stats().
	// These mirror data in the mutex-protected fields above but allow
	// Stats() to avoid acquiring per-process locks.
	restartCount    atomic.Int64
	lastRestartTime atomic.Pointer[time.Time]
}

// shouldRestart checks if a restart is allowed based on rate limits.
func (s *processRestartState) shouldRestart(exitCode int) bool {
	s.mu.Lock()
	defer s.mu.Unlock()

	if !s.config.Enabled {
		return false
	}

	// Check exit code condition
	if s.config.OnlyOnError && exitCode == 0 {
		return false
	}

	// Check rate limit
	if s.config.MaxRestarts > 0 {
		// Remove stale entries outside the window
		cutoff := time.Now().Add(-s.config.RestartWindow)
		var recent []time.Time
		for _, t := range s.restarts {
			if t.After(cutoff) {
				recent = append(recent, t)
			}
		}
		s.restarts = recent

		if len(s.restarts) >= s.config.MaxRestarts {
			return false
		}
	}

	return true
}

// recordRestart records a restart timestamp.
func (s *processRestartState) recordRestart() {
	now := time.Now()
	s.mu.Lock()
	s.restarts = append(s.restarts, now)
	s.mu.Unlock()
	s.restartCount.Add(1)
	s.lastRestartTime.Store(&now)
}

// addRestartEvent records a restart event with debug info from the failed process.
func (s *processRestartState) addRestartEvent(event RestartEvent) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.restartEvents = append(s.restartEvents, event)
	if len(s.restartEvents) > maxRestartEvents {
		s.restartEvents = s.restartEvents[len(s.restartEvents)-maxRestartEvents:]
	}
}

// getRestartEvents returns a copy of all restart events.
func (s *processRestartState) getRestartEvents() []RestartEvent {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.restartEvents) == 0 {
		return nil
	}
	events := make([]RestartEvent, len(s.restartEvents))
	copy(events, s.restartEvents)
	return events
}

// maxConcurrentMonitors is the upper bound on simultaneous monitor goroutines.
const maxConcurrentMonitors = 50

// ProcessAutoRestarter manages auto-restart for processes.
type ProcessAutoRestarter struct {
	daemon     *Daemon
	processes  map[string]*processRestartState // processID -> state
	mu         sync.RWMutex
	ctx        context.Context
	cancel     context.CancelFunc
	wg         sync.WaitGroup
	monitorSem *semaphore.Weighted // bounds concurrent monitor goroutines

	// shutdownMu/shutdown guard wg.Add against Shutdown's wg.Wait, mirroring
	// Daemon.goTracked: an Add racing Wait is a WaitGroup misuse panic.
	shutdownMu sync.Mutex
	shutdown   bool
}

// NewProcessAutoRestarter creates a new auto-restarter.
func NewProcessAutoRestarter(d *Daemon) *ProcessAutoRestarter {
	ctx, cancel := context.WithCancel(context.Background())
	return &ProcessAutoRestarter{
		daemon:     d,
		processes:  make(map[string]*processRestartState),
		ctx:        ctx,
		cancel:     cancel,
		monitorSem: semaphore.NewWeighted(maxConcurrentMonitors),
	}
}

// Register enables auto-restart for a process.
// Re-registering replaces the previous registration and cancels its monitor,
// so exactly one monitor goroutine is active per process at any time.
func (r *ProcessAutoRestarter) Register(processID string, config AutoRestartConfig, command string, args []string, env []string, expectedPorts []int, projectPath, workingDir string) {
	monitorCtx, monitorCancel := context.WithCancel(r.ctx)
	state := &processRestartState{
		config:        config,
		command:       command,
		args:          args,
		env:           env,
		expectedPorts: expectedPorts,
		projectPath:   projectPath,
		workingDir:    workingDir,
		monitorCtx:    monitorCtx,
		monitorCancel: monitorCancel,
	}

	r.mu.Lock()
	old := r.processes[processID]
	r.processes[processID] = state
	r.mu.Unlock()
	if old != nil {
		old.monitorCancel()
	}

	// Acquire semaphore outside the lock to prevent deadlock: monitor goroutines
	// need r.mu.RLock, so we cannot hold the write lock while blocking on Acquire.
	//
	// The wait is bound to this registration's own context, not the daemon's:
	// an Unregister, Take or re-Register of the id cancels monitorCtx and ends the
	// wait. A full monitor pool is reported, because a process whose restarts are
	// not being watched is otherwise indistinguishable from a healthy one.
	if !r.monitorSem.TryAcquire(1) {
		msg := fmt.Sprintf("auto-restart monitor capacity (%d) is exhausted; %s is not watched until a slot frees", maxConcurrentMonitors, processID)
		debug.Warn("daemon", "%s", msg)
		if r.daemon != nil {
			r.daemon.daemonStartupLog("warning", "autorestart_capacity_exhausted", msg)
		}
		if err := r.monitorSem.Acquire(monitorCtx, 1); err != nil {
			monitorCancel()
			r.removeIfCurrent(processID, state)
			if r.ctx.Err() != nil {
				debug.Warn("daemon", "Cannot start monitor for %s: daemon shutting down", processID)
			} else {
				debug.Log("daemon", "Auto-restart registration for %s withdrawn while waiting for monitor capacity", processID)
			}
			return
		}
	}

	// The Add must be atomic with the shutdown check: Shutdown sets shutdown
	// under shutdownMu before wg.Wait(), so taking the same lock means Add(1)
	// either strictly precedes Wait or is skipped.
	r.shutdownMu.Lock()
	if r.shutdown {
		r.shutdownMu.Unlock()
		monitorCancel()
		r.monitorSem.Release(1)
		r.removeIfCurrent(processID, state)
		return
	}
	r.wg.Add(1)
	r.shutdownMu.Unlock()

	go func() {
		defer r.monitorSem.Release(1)
		r.monitorProcess(processID, state)
	}()
}

// removeIfCurrent deletes the registry entry for processID only when it still
// holds this exact state instance — a concurrent Register may have replaced it
// with a live one. Used on every path where registration fails or the monitor
// exits terminally, so IsRegistered never reports true with nothing watching.
func (r *ProcessAutoRestarter) removeIfCurrent(processID string, state *processRestartState) {
	r.mu.Lock()
	if cur, ok := r.processes[processID]; ok && cur == state {
		delete(r.processes, processID)
	}
	r.mu.Unlock()
}

// Unregister disables auto-restart for a process. It removes whatever
// registration the id holds: every caller is a stop intent for the process
// under that id, so a registration made a moment earlier is meant to go too.
// A caller that needs to put the registration back must use Take, which reads
// and removes the same instance.
func (r *ProcessAutoRestarter) Unregister(processID string) {
	r.Take(processID)
}

// Take removes the registration for processID and returns what it held, in one
// step. Reading with Registration and then calling Unregister could remove a
// registration made between the two calls and hand back the older settings.
func (r *ProcessAutoRestarter) Take(processID string) (autoRestartRegistration, bool) {
	r.mu.Lock()
	old := r.processes[processID]
	delete(r.processes, processID)
	r.mu.Unlock()
	if old == nil {
		return autoRestartRegistration{}, false
	}
	old.monitorCancel()
	return autoRestartRegistration{
		Config:        old.config,
		Env:           old.env,
		ExpectedPorts: old.expectedPorts,
		WorkingDir:    old.workingDir,
	}, true
}

// IsRegistered checks if a process has auto-restart enabled.
func (r *ProcessAutoRestarter) IsRegistered(processID string) bool {
	r.mu.RLock()
	defer r.mu.RUnlock()
	_, exists := r.processes[processID]
	return exists
}

// GetConfig returns the auto-restart config for a process.
func (r *ProcessAutoRestarter) GetConfig(processID string) (AutoRestartConfig, bool) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	state, exists := r.processes[processID]
	if !exists {
		return AutoRestartConfig{}, false
	}
	return state.config, true
}

// autoRestartRegistration is what a process was registered with. A caller that
// unregisters to restart the process by hand reads it first, so it can register
// again with the same launch settings instead of defaults.
type autoRestartRegistration struct {
	Config        AutoRestartConfig
	Env           []string
	ExpectedPorts []int
	WorkingDir    string
}

// RegisteredProject returns the project path a process is registered with. It
// answers while a relaunch is between the old process and the new one, when
// the process registry holds nothing under the id.
func (r *ProcessAutoRestarter) RegisteredProject(processID string) (string, bool) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	state, exists := r.processes[processID]
	if !exists {
		return "", false
	}
	return state.projectPath, true
}

// RegisteredNamed returns the registered processes with this short name, as id
// to project path.
func (r *ProcessAutoRestarter) RegisteredNamed(name string) map[string]string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	named := map[string]string{}
	for id, state := range r.processes {
		if stripProcessPrefix(id) == name {
			named[id] = state.projectPath
		}
	}
	return named
}

// RegisteredIDs returns the ids registered for projectPath, or every id when
// projectPath is "". It includes a process that is between two lifetimes,
// which the process registry does not list.
func (r *ProcessAutoRestarter) RegisteredIDs(projectPath string) []string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	var ids []string
	for id, state := range r.processes {
		if projectPath == "" || normalizePath(state.projectPath) == normalizePath(projectPath) {
			ids = append(ids, id)
		}
	}
	return ids
}

// Registration returns the current registration for a process, if any.
func (r *ProcessAutoRestarter) Registration(processID string) (autoRestartRegistration, bool) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	state, exists := r.processes[processID]
	if !exists {
		return autoRestartRegistration{}, false
	}
	return autoRestartRegistration{
		Config:        state.config,
		Env:           state.env,
		ExpectedPorts: state.expectedPorts,
		WorkingDir:    state.workingDir,
	}, true
}

// GetRestartEvents returns restart event history for a process.
// Returns nil if the process is not registered or has no restart events.
func (r *ProcessAutoRestarter) GetRestartEvents(processID string) []RestartEvent {
	r.mu.RLock()
	state, exists := r.processes[processID]
	r.mu.RUnlock()
	if !exists {
		return nil
	}
	return state.getRestartEvents()
}

// FormatRestartDelimiter formats restart events as a delimiter string
// that can be prepended to process output.
func FormatRestartDelimiter(events []RestartEvent) string {
	if len(events) == 0 {
		return ""
	}
	var b strings.Builder
	for i, event := range events {
		b.WriteString("═══════════════════════════════════════════════\n")
		b.WriteString(fmt.Sprintf(" PROCESS RESTARTED (exit code: %d) at %s\n",
			event.ExitCode, event.Timestamp.Format("15:04:05")))
		if event.Runtime > 0 {
			b.WriteString(fmt.Sprintf(" Previous run: %s\n", formatRestartRuntime(event.Runtime)))
		}
		b.WriteString("═══════════════════════════════════════════════\n")
		if event.LastOutput != "" {
			b.WriteString(" Last output before exit:\n")
			for _, line := range strings.Split(event.LastOutput, "\n") {
				b.WriteString("   ")
				b.WriteString(line)
				b.WriteString("\n")
			}
		}
		b.WriteString("───────────────────────────────────────────────\n")
		if i < len(events)-1 {
			b.WriteString("\n")
		}
	}
	return b.String()
}

func formatRestartRuntime(d time.Duration) string {
	if d < time.Second {
		return fmt.Sprintf("%dms", d.Milliseconds())
	}
	if d < time.Minute {
		return fmt.Sprintf("%.0fs", d.Seconds())
	}
	m := int(d.Minutes())
	s := int(d.Seconds()) % 60
	if s == 0 {
		return fmt.Sprintf("%dm", m)
	}
	return fmt.Sprintf("%dm %ds", m, s)
}

// monitorProcess watches a process and restarts it when it exits.
// It owns the registration state: on every iteration it verifies the map still
// holds myState, so a superseded or unregistered monitor exits instead of
// racing a newer monitor through a duplicate restart.
func (r *ProcessAutoRestarter) monitorProcess(processID string, myState *processRestartState) {
	defer r.wg.Done()

	pm := r.daemon.hub.ProcessManager()

	for {
		// Confirm we're still the active registration before touching anything.
		r.mu.RLock()
		current := r.processes[processID]
		r.mu.RUnlock()
		if current != myState {
			return
		}

		// Get process scoped to this registration's project path. A bare Get
		// would report ErrProcessAmbiguous when two projects share a script
		// name, which is a normal multi-project state — not a removal.
		proc, err := pm.GetByPath(processID, myState.projectPath)
		if err != nil {
			// Process doesn't exist (might have been removed). Only drop the
			// registration if it is still ours.
			r.mu.Lock()
			if r.processes[processID] == myState {
				delete(r.processes, processID)
			}
			r.mu.Unlock()
			return
		}

		// Wait for process to finish
		select {
		case <-r.ctx.Done():
			return
		case <-myState.monitorCtx.Done():
			return
		case <-proc.Done():
			// Process exited
		}

		// Check if we should restart
		r.mu.RLock()
		current = r.processes[processID]
		r.mu.RUnlock()

		if current != myState {
			// Auto-restart was disabled or re-registered (new monitor owns it)
			return
		}

		exitCode := proc.ExitCode()
		scriptName := stripProcessPrefix(processID)

		// Log process death to session log
		r.daemon.recordStartupEntry(processID, scriptName, "info", "exited",
			fmt.Sprintf("process exited with code %s (runtime: %s)", platform.FormatExitCode(exitCode), formatRestartRuntime(proc.Runtime())), 0)

		// ScriptEntry state on process exit is now handled by ProcessManager lifecycle

		if !myState.shouldRestart(exitCode) {
			debug.Log("daemon", "Process %s exited (code %s), max restarts reached or disabled", processID, platform.FormatExitCode(exitCode))
			r.daemon.recordStartupEntry(processID, scriptName, "warning", "restart_gave_up",
				fmt.Sprintf("auto-restart exhausted or disabled (exit code %s)", platform.FormatExitCode(exitCode)), 0)
			// The monitor exits here; drop the registration so IsRegistered
			// never reports true with nothing watching.
			r.removeIfCurrent(processID, myState)
			// No restart follows, so the exit watcher left the proxies to us.
			r.daemon.emitScriptExited(processID)
			return
		}

		// Calculate restart delay with exponential backoff for rapid failures.
		// A process that ran < 5s is considered a rapid failure (likely port conflict).
		delay := myState.config.RestartDelay
		myState.mu.Lock()
		if proc.Runtime() < 5*time.Second {
			myState.consecutiveFails++
			// Exponential backoff: 1s, 2s, 4s, 8s, 16s (capped)
			for i := 1; i < myState.consecutiveFails && delay < 16*time.Second; i++ {
				delay *= 2
			}
			debug.Log("daemon", "Process %s failed rapidly (%v), backoff delay %v (attempt %d)", processID, proc.Runtime(), delay, myState.consecutiveFails)
			r.daemon.recordStartupEntry(processID, scriptName, "warning", "crash_loop_backoff",
				fmt.Sprintf("rapid failure (runtime %v), backoff delay %v (attempt %d)", proc.Runtime(), delay, myState.consecutiveFails), 0)
		} else {
			myState.consecutiveFails = 0 // Reset on successful run
		}
		myState.mu.Unlock()

		// Wait before restart
		select {
		case <-r.ctx.Done():
			return
		case <-myState.monitorCtx.Done():
			return
		case <-time.After(delay):
		}

		// Double-check we're still the active registration
		r.mu.RLock()
		current = r.processes[processID]
		r.mu.RUnlock()
		if current != myState {
			return
		}

		debug.Log("daemon", "Restarting process %s (exit code was %d)", processID, exitCode)

		// Mark ScriptEntry as restarting (not handled by ProcessManager lifecycle)
		if scriptEntry, ok := r.daemon.scriptRegistry.GetByProcessID(processID); ok {
			scriptEntry.SetState(script.StateRestarting)
			scriptEntry.AddRestartMarker()
		}

		// Fire on-restart hook before re-launching (blocks up to 5s).
		if cfgVal, ok := r.daemon.scriptConfigs.Load(processID); ok {
			if scriptCfg, ok := cfgVal.(*config.ScriptConfig); ok && scriptCfg.Hooks != nil && scriptCfg.Hooks.OnRestart != "" {
				restartScriptName := processID
				if entry, ok := r.daemon.scriptRegistry.GetByProcessID(processID); ok {
					restartScriptName = entry.Name
				}
				r.daemon.runLifecycleHook(scriptCfg.Hooks.OnRestart, restartScriptName, "restart", scriptCfg, myState.projectPath, exitCode)
			}
		}

		// Capture restart event from the dying process before removing it
		stdout, _ := proc.Stdout()
		stderr, _ := proc.Stderr()
		combined := string(stdout) + "\n" + string(stderr)
		myState.addRestartEvent(RestartEvent{
			Timestamp:  time.Now(),
			ExitCode:   exitCode,
			Runtime:    proc.Runtime(),
			LastOutput: lastLines(combined, maxLastOutputLines),
		})

		// Clear URL tracker state so new process output is scanned fresh
		r.daemon.urlTracker.ClearProcess(processID)

		proc, startupErr, outcome := r.relaunch(processID, proc, myState)
		switch outcome {
		case relaunchWithdrawn:
			// Ends the Restarting state set above; the withdrawal may have
			// come from something other than a stop.
			r.daemon.markScriptNotRunning(processID)
			return
		case relaunchReplaced:
			continue
		}

		if startupErr != nil {
			debug.Error("daemon", "Failed to restart process %s: %v", processID, startupErr)
			r.daemon.emitScriptExited(processID)

			// Log restart failure to session log
			r.daemon.startupErrorStore.Add(&StartupLogEntry{
				ProcessID:  processID,
				ScriptName: scriptName,
				Level:      "error",
				EventType:  "restart_failed",
				Message:    fmt.Sprintf("restart failed: %s", startupErr.Message),
				Output:     startupErr.Output,
				Port:       startupErr.Port,
				Timestamp:  time.Now(),
			})
			return
		}

		if seams.Enabled {
			seams.At("proc.autorestart.launched")
		}
		myState.recordRestart()
		debug.Log("daemon", "Process %s restarted (new PID: %d)", processID, proc.PID())

		// Log restart success to session log
		r.daemon.recordStartupEntry(processID, scriptName, "info", "restarted",
			fmt.Sprintf("process restarted with new PID %d", proc.PID()), 0)

		// ScriptEntry running state is now set by ProcessManager lifecycle on process start

		// Flush stale connections on proxies linked to this process
		r.daemon.FlushScriptProxyConnections(processID)
	}
}

// relaunchOutcome says what relaunch did when it is not simply "launched, or
// failed with the returned error".
type relaunchOutcome int

const (
	relaunchTried     relaunchOutcome = iota // the launch ran; its error says how it ended
	relaunchWithdrawn                        // the registration is gone: nothing was started
	relaunchReplaced                         // someone else already runs a new process under the id
)

// relaunch replaces the exited process dead with a new one, as one step under
// the process's operation gate.
//
// A stop withdraws the registration first and takes the gate second
// (lockProcForStop). So either the check below sees the registration
// withdrawn and nothing starts, or the launch is finished before the stop
// looks the process up, and the stop finds it. Without the gate a stop that
// landed between the remove and the spawn found no process, answered "not
// found", and the process then started. See
// models/races/autorestart-stop-race.kdl.
func (r *ProcessAutoRestarter) relaunch(processID string, dead *process.ManagedProcess, myState *processRestartState) (*process.ManagedProcess, *StartupError, relaunchOutcome) {
	if seams.Enabled {
		seams.At("proc.autorestart.begin")
	}
	// The wait ends with the registration: whoever withdrew it may hold the
	// gate and be waiting for this monitor's slot (Register).
	unlock, err := r.daemon.lockProcCtx(myState.monitorCtx, processID, myState.projectPath)
	if err != nil {
		return nil, nil, relaunchWithdrawn
	}
	defer unlock()
	if seams.Enabled {
		seams.At("proc.autorestart.locked")
	}
	if myState.monitorCtx.Err() != nil {
		return nil, nil, relaunchWithdrawn
	}

	// Remove the dead process, but only if the registry still holds this
	// instance: a manual restart since the exit has registered a live
	// replacement we must not delete (mirrors the instance-identity check in
	// process_exit_watcher.go). A lookup error means it is already removed.
	pm := r.daemon.hub.ProcessManager()
	if cur, getErr := pm.GetByPath(processID, myState.projectPath); getErr == nil {
		if cur != dead {
			return nil, nil, relaunchReplaced
		}
		pm.RemoveByPath(processID, myState.projectPath)
	}
	if seams.Enabled {
		seams.At("proc.autorestart.launching")
	}

	// Restart with EADDRINUSE recovery (use startScriptWithRetry instead of StartScript
	// to avoid re-registering for auto-restart, since we're already monitoring).
	// No timeout — startup may take a long time (e.g., dotnet restore + compile).
	//
	// autoRestart=true: a crash inside the startup watch comes back as the
	// exited proc, not an error, so the next iteration of the monitor's loop
	// sees it die and runs it through shouldRestart and the backoff. With
	// false, a fast crasher got exactly one restart and then the monitor quit,
	// never reaching MaxRestarts, crash_loop_backoff or restart_gave_up.
	r.daemon.readySignaler.Reset(processID)
	proc, startupErr := r.daemon.startScriptWithRetry(myState.monitorCtx, processID, myState.projectPath, myState.workingDir, myState.command, myState.args, myState.env, myState.expectedPorts, true)
	if startupErr != nil {
		if myState.monitorCtx.Err() != nil {
			// Withdrawn mid-launch: the stop explains the end, so it is not
			// logged as a failure. What waited for this launch must still
			// hear that it will not come.
			r.daemon.readySignaler.SignalFailed(processID, startupErr)
			if !r.daemon.restartWillFollow(processID) {
				r.daemon.emitScriptExited(processID)
			}
			return nil, nil, relaunchWithdrawn
		}
		// Under the gate, so this cannot land on a process started by whoever
		// takes it next.
		r.daemon.readySignaler.SignalFailed(processID, startupErr)
		// The monitor exits on this, so the registration must go with it:
		// leaving the entry would make IsRegistered report true with nothing
		// watching.
		r.removeIfCurrent(processID, myState)
		// The process never started, so its lifecycle won't record this.
		if scriptEntry, ok := r.daemon.scriptRegistry.GetByProcessID(processID); ok {
			scriptEntry.SetState(script.StateFailed)
			scriptEntry.SetLastError(startupErr.Error())
			scriptEntry.IncrementFailCount()
		}
		return nil, startupErr, relaunchTried
	}
	r.daemon.armReadiness(processID, myState.expectedPorts)
	return proc, nil, relaunchTried
}

// Shutdown stops all monitoring goroutines. The provided context bounds how long
// Shutdown will wait for monitor goroutines to finish. If ctx expires, Shutdown
// returns immediately (goroutines are still cancelled via r.cancel but may not
// have exited yet).
func (r *ProcessAutoRestarter) Shutdown(ctx context.Context) {
	r.shutdownMu.Lock()
	r.shutdown = true
	r.shutdownMu.Unlock()
	r.cancel()

	done := make(chan struct{})
	go func() {
		r.wg.Wait()
		close(done)
	}()

	select {
	case <-done:
	case <-ctx.Done():
	}
}

// Stats returns auto-restart statistics.
// Uses atomic fields for restart_count and last_restart to avoid acquiring
// per-process locks, eliminating the nested lock pattern (r.mu RLock + state.mu Lock).
func (r *ProcessAutoRestarter) Stats() map[string]interface{} {
	r.mu.RLock()
	defer r.mu.RUnlock()

	stats := make(map[string]interface{})
	for id, state := range r.processes {
		entry := map[string]interface{}{
			"enabled":       state.config.Enabled,
			"max_restarts":  state.config.MaxRestarts,
			"restart_count": state.restartCount.Load(),
			"only_on_error": state.config.OnlyOnError,
		}
		if t := state.lastRestartTime.Load(); t != nil {
			entry["last_restart"] = t.Format(time.RFC3339)
		}
		stats[id] = entry
	}
	return stats
}
