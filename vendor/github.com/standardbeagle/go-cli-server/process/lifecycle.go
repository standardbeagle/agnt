package process

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"syscall"
	"time"

	"github.com/standardbeagle/go-cli-server/script"
)

// Start begins execution of a process.
func (pm *ProcessManager) Start(ctx context.Context, proc *ManagedProcess) error {
	// Take the WaitGroup ticket under startMu, ordered against Shutdown's
	// shuttingDown.Store(true). This closes the TOCTOU where a Start that passed
	// a bare shuttingDown guard but had not yet reached wg.Add(1) could leak its
	// waitForProcess goroutine past a Shutdown whose wg.Wait() saw a zero counter.
	// Once we hold the ticket, wg.Wait() must account for the eventual waiter.
	pm.startMu.Lock()
	if pm.shuttingDown.Load() {
		pm.startMu.Unlock()
		return ErrShuttingDown
	}
	pm.wg.Add(1)
	pm.startMu.Unlock()

	// The ticket is owned by this Start until the process is actually spawned and
	// its waitForProcess goroutine is launched. Any early-error return below hands
	// the ticket back here (the process never spawned, so there is no waiter to
	// call wg.Done). Once started=true, ownership of the single wg.Done passes to
	// waitForProcess.
	started := false
	defer func() {
		if !started {
			pm.wg.Done()
		}
	}()

	// Atomic state transition: Pending -> Starting
	if !proc.CompareAndSwapState(StatePending, StateStarting) {
		return fmt.Errorf("%w: cannot start process %s (state: %s)",
			ErrInvalidState, proc.ID, proc.State())
	}

	// Register the process
	if err := pm.Register(proc); err != nil {
		proc.SetState(StatePending)
		return err
	}

	// Test seam: freeze a Start in the window after it has passed the
	// shutting-down guard AND Register's own guard but before the process is
	// spawned, so a race test can drive Shutdown to completion concurrently. Nil
	// in production. With the fix the WaitGroup ticket is already held here, so a
	// concurrent Shutdown's wg.Wait() must still account for this Start.
	if pm.startGuardHook != nil {
		pm.startGuardHook()
	}

	// Build the command
	proc.cmd = exec.CommandContext(proc.ctx, proc.Command, proc.Args...)
	proc.cmd.Dir = proc.WorkingDir // Use WorkingDir for actual cwd (may differ from ProjectPath)

	if len(proc.Env) > 0 {
		proc.cmd.Env = proc.Env
	} else {
		proc.cmd.Env = os.Environ()
	}

	// Set platform-specific process attributes
	setProcAttr(proc.cmd)

	// On context cancellation (run-timeout or manual Cancel), do a GRACEFUL group
	// stop instead of the exec default (immediate SIGKILL of the root only). The
	// hook snapshots the descendant tree while it is still intact — after the root
	// is reaped the /proc PPID chain is gone and grandchildren (e.g. dotnet
	// watch → app) would be un-findable, left orphaned holding ports.
	// Give the tree kill time to find new descendants before os/exec kills
	// just the root and breaks that chain. No more than that: WaitDelay is also
	// how long a program that ended by itself counts as running while a
	// descendant holds its output.
	grace := pm.gracefulTimeout()
	proc.cmd.WaitDelay = grace + time.Second
	proc.cmd.Cancel = func() error {
		if !proc.stopAsked.CompareAndSwap(false, true) {
			return nil // a stop has asked already; a second signal would end the clean-up
		}
		pm.snapshotDescendants(proc)
		if proc.cmd.Process != nil {
			err := pm.signalProcess(proc, syscall.SIGTERM)
			if err != nil {
				proc.stopAsked.Store(false) // it was not: a stop tries again
			}
			timer := time.NewTimer(grace)
			go func() {
				defer timer.Stop()
				select {
				case <-proc.done:
				case <-timer.C:
					if !pm.isGone(proc) {
						_ = pm.signalProcess(proc, syscall.SIGKILL)
					}
				}
			}()
			return err
		}
		return nil
	}

	// Connect output streams to ring buffers, optionally wrapping with line callbacks
	if proc.outputCallback != nil {
		proc.stdoutLineWriter = newLineWriter(proc.stdout, proc.ID, proc.outputCallback)
		proc.stderrLineWriter = newLineWriter(proc.stderr, proc.ID, proc.outputCallback)
		proc.cmd.Stdout = proc.stdoutLineWriter
		proc.cmd.Stderr = proc.stderrLineWriter
	} else {
		proc.cmd.Stdout = proc.stdout
		proc.cmd.Stderr = proc.stderr
	}

	// Setup stdin pipe if enabled
	if proc.stdinEnabled {
		stdinPipe, err := proc.cmd.StdinPipe()
		if err != nil {
			pm.failStart(proc)
			return fmt.Errorf("failed to create stdin pipe for %s: %w", proc.ID, err)
		}
		proc.stdin = stdinPipe
	}

	// UPSTREAM: make the final shutdown check, OS spawn, and publication of
	// StateRunning one critical section ordered against Shutdown's flag set and
	// process snapshot. Shutdown therefore observes either no spawned process or
	// a fully-published Running process; there is no check->spawn escape window.
	pm.startMu.Lock()
	if pm.shuttingDown.Load() {
		pm.startMu.Unlock()
		pm.failStart(proc)
		return ErrShuttingDown
	}
	if state := proc.State(); state != StateStarting { // see withdrawStart
		pm.startMu.Unlock()
		pm.failStart(proc)
		return fmt.Errorf("%w: process %s was stopped before it ran", ErrInvalidState, proc.ID)
	}
	if pm.spawnGuardHook != nil {
		pm.spawnGuardHook()
	}
	if err := proc.cmd.Start(); err != nil {
		pm.startMu.Unlock()
		pm.failStart(proc)
		return fmt.Errorf("failed to start process %s: %w", proc.ID, err)
	}

	// Before anything can Wait: until the process is reaped, its pid is its own.
	identity := pm.identity(proc.cmd.Process.Pid)
	proc.identity.Store(&identity)

	if pm.postSpawnHook != nil {
		pm.postSpawnHook()
	}

	// Setup platform-specific process group management (non-fatal if it fails).
	// On Windows the child is still suspended here (setProcAttr), so the job
	// is in place before it can create a process of its own.
	_ = proc.job.assign(proc.cmd)

	// Let the child run. A child that cannot be resumed would sit suspended
	// forever, reported as running: kill it and fail the start instead.
	if err := resumeStartedProcess(proc.cmd); err != nil {
		_ = proc.cmd.Process.Kill()
		_ = proc.cmd.Wait()
		proc.job.close()
		pm.startMu.Unlock()
		pm.failStart(proc)
		return fmt.Errorf("failed to start process %s: %w", proc.ID, err)
	}

	// Record start time and PID
	now := time.Now()
	proc.startTime.Store(&now)
	pid := proc.cmd.Process.Pid
	proc.pid.Store(int32(pid))
	proc.SetState(StateRunning)
	pm.startMu.Unlock()

	pm.recordStart(proc, pid)

	// Start goroutine to wait for completion. The process is spawned; hand the
	// WaitGroup ticket to waitForProcess (its deferred wg.Done pairs with the
	// Add above) and disarm this frame's fallback Done.
	started = true
	go pm.waitForProcess(proc)

	return nil
}

// withdrawStart keeps a process that has not been spawned yet from being
// spawned. It reports false when the process is past that point. startMu orders
// it against the spawn: Start looks at the state again under the same lock.
func (pm *ProcessManager) withdrawStart(proc *ManagedProcess) bool {
	pm.startMu.Lock()
	defer pm.startMu.Unlock()
	return proc.CompareAndSwapState(StateStarting, StateStopping)
}

func (pm *ProcessManager) failStart(proc *ManagedProcess) {
	if !proc.CompareAndSwapState(StateStopping, StateStopped) { // else a stop withdrew it
		proc.SetState(StateFailed)
		pm.IncrementFailed()
	}
	pm.remove(proc)
	if proc.cancel != nil {
		proc.cancel()
	}
	close(proc.done)
}

// waitForProcess monitors the process until it exits.
func (pm *ProcessManager) waitForProcess(proc *ManagedProcess) {
	defer pm.wg.Done()

	err := proc.cmd.Wait()
	if pm.reapedHook != nil {
		pm.reapedHook(proc)
	}
	waitDelay := errors.Is(err, exec.ErrWaitDelay)
	if waitDelay {
		err = nil
	}

	// Gather the descendant set from snapshots taken while the tree was still
	// intact: the cmd.Cancel hook (timeout/manual-cancel path) and StopProcess
	// (explicit stop) both populate proc.Descendants(); the background tracker,
	// if any, contributes its last scan. Read AFTER Wait so the Cancel hook's
	// snapshot is visible — after Wait the /proc chain is gone, so a live walk
	// here would find nothing.
	descendants := proc.Descendants()
	descendantIDs := make(map[int]string)
	if stored, ok := pm.cleanupIdentities.LoadAndDelete(proc); ok {
		for pid, identity := range stored.(map[int]string) {
			descendantIDs[pid] = identity
		}
	}
	tracker := pm.pidTracker
	if pm.pidReused(proc) {
		tracker = nil // it goes by the pid: its answer may be about the other process
	}
	if dt, ok := tracker.(VerifiedDescendantTracker); ok {
		descendants = mergeVerifiedDescendants(descendants, descendantIDs, dt.GetVerifiedDescendants(proc.PID()))
	} else if dt, ok := tracker.(DescendantTracker); ok {
		descendants = append(descendants, dt.GetDescendants(proc.PID())...)
	}

	// Kill any surviving children — but ONLY on an abnormal/killed exit. The
	// group kill and the snapshotted-descendant kill both race the kernel
	// recycling the reaped root's PID (== PGID) into an unrelated group leader:
	// kill(-pgid, SIGKILL) would then murder an innocent process tree. cmd.Wait
	// has already reaped the root, so the guard that restricted descendant kills
	// to abnormal exits must cover the group kill too. A clean exit means the
	// process managed its own lifetime; its group is already empty.
	if err != nil {
		pm.cleanupReapedProcessGroup(proc)
		killStoredDescendants(descendants, descendantIDs)
	}

	// Cleanup platform-specific resources
	proc.job.close()

	// Close stdin if open
	if proc.stdin != nil {
		proc.stdin.Close()
	}

	now := time.Now()
	proc.endTime.Store(&now)

	// Flush any remaining partial output lines
	if proc.stdoutLineWriter != nil {
		proc.stdoutLineWriter.flush()
	}
	if proc.stderrLineWriter != nil {
		proc.stderrLineWriter.flush()
	}

	if err != nil {
		if exitErr, ok := err.(*exec.ExitError); ok {
			proc.exitCode.Store(int32(exitErr.ExitCode()))
		} else {
			proc.exitCode.Store(-1)
		}

		// A process we deliberately stopped dies by signal, so cmd.Wait returns a
		// non-nil ExitError with code -1 — but that is a normal stop, not a
		// failure. If the state is already Stopping (set by StopProcess), settle
		// to Stopped and do NOT inflate the failure counter. Only a process that
		// died on its own (from Running/Starting) is a genuine failure.
		if proc.CompareAndSwapState(StateStopping, StateStopped) {
			err = nil
		} else {
			proc.SetState(StateFailed)
			pm.IncrementFailed()
		}
	} else {
		proc.exitCode.Store(0)
		proc.SetState(StateStopped)
	}

	if pm.exitGuardHook != nil {
		pm.exitGuardHook(proc)
	}
	pm.recordExit(proc, err)

	// Release the process context now that it is reaped. On the graceful stop path
	// StopProcess no longer cancels it (that would SIGKILL early), so cancel here
	// to avoid leaking the context's goroutine. Wait has already returned, so
	// os/exec's watcher is gone and this will not fire the cmd.Cancel hook.
	if proc.cancel != nil {
		proc.cancel()
	}

	close(proc.done)
}

// recordStart tells the PID tracker and the script registry that proc runs.
func (pm *ProcessManager) recordStart(proc *ManagedProcess, pid int) {
	pm.recordMu.Lock()
	defer pm.recordMu.Unlock()

	if pm.recorded == nil {
		pm.recorded = make(map[string]*ManagedProcess)
	}
	pm.recorded[processKey(proc.ID, proc.ProjectPath)] = proc
	if pm.pidTracker != nil {
		_ = pm.pidTracker.Add(proc.ID, pid, getProcessGroupID(pid), proc.ProjectPath)
	}
	if entry := pm.scriptEntry(proc); entry != nil {
		entry.SetState(script.StateRunning)
		entry.IncrementStartCount()
	}
}

// recordExit tells them that proc ended; failure is nil for a clean or wanted
// end. A process shows as ended before this runs, so its replacement may have
// started by now. Both records are kept by ID and are the replacement's then:
// clearing them would lose a live process from the orphan file and show its
// script as stopped.
func (pm *ProcessManager) recordExit(proc *ManagedProcess, failure error) {
	pm.recordMu.Lock()
	defer pm.recordMu.Unlock()

	key := processKey(proc.ID, proc.ProjectPath)
	if pm.recorded[key] != proc {
		return
	}
	delete(pm.recorded, key)
	if pm.pidTracker != nil {
		_ = pm.pidTracker.Remove(proc.ID, proc.ProjectPath)
	}
	entry := pm.scriptEntry(proc)
	if entry == nil {
		return
	}
	if failure == nil {
		entry.SetState(script.StateStopped)
		return
	}
	entry.SetState(script.StateFailed)
	entry.IncrementFailCount()
	entry.SetLastError(failure.Error())
}

func (pm *ProcessManager) scriptEntry(proc *ManagedProcess) *script.Entry {
	if pm.scriptRegistry == nil {
		return nil
	}
	entry, _ := pm.scriptRegistry.GetByProcessID(proc.ID)
	return entry
}

// mergeVerifiedDescendants carries scanner-captured identities unchanged into
// post-Wait cleanup. UPSTREAM: never call processIdentity here; verification
// and cleanup are separated by a PID-reuse window.
func mergeVerifiedDescendants(descendants []int, identities map[int]string, verified []VerifiedDescendant) []int {
	for _, descendant := range verified {
		if descendant.PID <= 1 || descendant.Identity == "" {
			continue
		}
		descendants = append(descendants, descendant.PID)
		identities[descendant.PID] = descendant.Identity
	}
	return descendants
}

// Stop terminates a process gracefully.
func (pm *ProcessManager) Stop(ctx context.Context, id string) error {
	proc, err := pm.Get(id)
	if err != nil {
		return err
	}

	return pm.StopProcess(ctx, proc)
}

// snapshotDescendants captures the current descendant tree for proc and stores
// it on the ManagedProcess. Must be called while the root process is still
// alive — any later call will return a partial or empty set because cancelled
// contexts cause exec.CommandContext to SIGKILL the root, reparenting every
// descendant to init and destroying the PPID chain.
func (pm *ProcessManager) snapshotDescendants(proc *ManagedProcess) {
	if proc == nil || proc.cmd == nil || proc.cmd.Process == nil {
		return
	}
	proc.snapshotMu.Lock()
	defer proc.snapshotMu.Unlock()
	pid := proc.cmd.Process.Pid
	descendants := findAllDescendants(pid)
	// UPSTREAM: this walk occurred while the root was confirmed alive, making
	// it the last safe point to bind numeric descendant PIDs to identities.
	identities := make(map[int]string)
	for descendant, identity := range descendantIdentities(descendants) {
		identities[descendant] = identity
	}
	// Asked after the walk, so that the answer holds for all of it.
	reused := pm.pidReused(proc)
	if reused {
		descendants, identities = nil, make(map[int]string) // the other process's
	}
	// Keep what an earlier snapshot found: a time limit's signal may have ended
	// its parent since, and this walk no longer sees it.
	if stored, ok := pm.cleanupIdentities.Load(proc); ok {
		for descendant, identity := range stored.(map[int]string) {
			if _, listed := identities[descendant]; !listed && processIdentity(descendant) == identity {
				identities[descendant] = identity
				descendants = append(descendants, descendant)
			}
		}
	}
	proc.SetDescendants(descendants)
	pm.cleanupIdentities.Store(proc, identities)

	// Mirror the snapshot into the persistent tracker if available so that
	// the SIGKILL escalation path (which runs after Wait() reaps the root)
	// still has something to kill.
	if pm.pidTracker != nil && !reused {
		if dt, ok := pm.pidTracker.(DescendantTracker); ok {
			_ = dt.UpdateDescendants(pid, descendants)
		}
	}
}

// StopProcess terminates the given process. One that is still being started is
// not spawned any more, and its Start returns ErrInvalidState.
func (pm *ProcessManager) StopProcess(ctx context.Context, proc *ManagedProcess) error {
	for !proc.CompareAndSwapState(StateRunning, StateStopping) {
		if pm.stopRetryHook != nil {
			pm.stopRetryHook()
		}
		state := proc.State()
		switch state {
		case StateRunning:
			continue
		case StateStarting:
			if pm.withdrawStart(proc) {
				return nil
			}
			continue
		case StateStopped, StateFailed:
			return nil
		case StateStopping:
			return pm.waitForStop(ctx, proc)
		}
		return fmt.Errorf("%w: cannot stop process %s (state: %s)",
			ErrInvalidState, proc.ID, state)
	}

	// Snapshot descendants while the tree is still intact (before any kill).
	pm.snapshotDescendants(proc)

	// Honor an already-cancelled caller context.
	select {
	case <-ctx.Done():
		return pm.forceKill(proc)
	default:
	}

	// Graceful stop: SIGTERM the whole group first. Do NOT proc.Cancel() here —
	// exec.CommandContext's cancel path escalates immediately, which previously
	// SIGKILLed the root before SIGTERM could ever be honored, making
	// GracefulTimeout an illusion. Cancellation is deferred to forceKill.
	//
	// If the graceful signal cannot be delivered (Windows with no console attached,
	// where CTRL_BREAK fails; or a group that is already gone), escalate now instead
	// of idling the full GracefulTimeout waiting for a signal the process never got.
	if proc.cmd != nil && proc.cmd.Process != nil && proc.stopAsked.CompareAndSwap(false, true) {
		if gerr := pm.signalProcess(proc, syscall.SIGTERM); gerr != nil {
			return pm.forceKill(proc)
		}
	}

	select {
	case <-proc.done:
		return nil
	case <-time.After(pm.gracefulTimeout()):
		return pm.forceKill(proc)
	case <-ctx.Done():
		return pm.forceKill(proc)
	}
}

func (pm *ProcessManager) gracefulTimeout() time.Duration {
	if pm.config.GracefulTimeout == 0 {
		return 5 * time.Second
	}
	return pm.config.GracefulTimeout
}

// killTimeout is how long a killed process may take to go. The system ends one
// at once, unless it is stuck in a call that cannot be interrupted.
const killTimeout = 5 * time.Second

// forceKill kills the process and waits until it is gone.
func (pm *ProcessManager) forceKill(proc *ManagedProcess) error {
	if err := pm.kill(proc); err != nil {
		return err
	}
	return pm.waitUntilGone(context.Background(), proc, killTimeout)
}

// waitForStop waits for a stop that another caller began, and kills the process
// again when that one is over: its kill may have been refused.
func (pm *ProcessManager) waitForStop(ctx context.Context, proc *ManagedProcess) error {
	err := pm.waitUntilGone(ctx, proc, pm.gracefulTimeout()+killTimeout)
	if errors.Is(err, ErrStillRunning) {
		return pm.forceKill(proc)
	}
	return err
}

// waitUntilGone returns nil once the process has ended, ErrStillRunning when
// limit passes first. Its end is recorded after its output is closed, which a
// surviving child can delay by seconds; after a moment, the process itself being
// gone is enough.
func (pm *ProcessManager) waitUntilGone(ctx context.Context, proc *ManagedProcess, limit time.Duration) error {
	expired := pm.after(limit)
	tick := time.NewTicker(100 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case <-proc.done:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		case <-tick.C:
			if pm.isGone(proc) {
				return nil
			}
		case <-expired:
			if pm.isGone(proc) {
				return nil
			}
			return fmt.Errorf("process %s (pid %d) is %w; it is probably stuck in a system call, "+
				"such as one to a disk or network drive that does not answer", proc.ID, proc.PID(), ErrStillRunning)
		}
	}
}

// isGone reports whether the process no longer runs, or never will.
func (pm *ProcessManager) isGone(proc *ManagedProcess) bool {
	select {
	case <-proc.done:
		return true
	default:
		if proc.State() == StateStarting { // before the pid: Start sets both
			return false
		}
		pid := proc.PID()
		return pid <= 0 || pm.released(pid) || pm.pidReused(proc)
	}
}

// kill sends the kill and does not wait for it.
func (pm *ProcessManager) kill(proc *ManagedProcess) error {
	if proc.cmd == nil || proc.cmd.Process == nil {
		return nil
	}
	for {
		state := proc.State()
		if state == StateStopping || state == StateStopped || state == StateFailed {
			break
		}
		if proc.CompareAndSwapState(state, StateStopping) {
			break
		}
	}

	// Escalation: SIGKILL the whole group, then cancel the exec context so the
	// runtime's own killer fires and pipes/resources are released.
	killErr := pm.signalProcess(proc, syscall.SIGKILL)
	proc.Cancel()
	if killErr != nil {
		return fmt.Errorf("failed to force kill process %s: %w", proc.ID, killErr)
	}
	return nil
}

// Restart stops a process and starts a new one with the same configuration.
func (pm *ProcessManager) Restart(ctx context.Context, id string) (*ManagedProcess, error) {
	proc, err := pm.Get(id)
	if err != nil {
		return nil, err
	}

	// Add restart marker to script entry before stopping
	if pm.scriptRegistry != nil {
		if entry, ok := pm.scriptRegistry.GetByProcessID(proc.ID); ok {
			entry.AddRestartMarker()
			entry.SetState(script.StateRestarting)
		}
	}

	if err := pm.StopProcess(ctx, proc); err != nil {
		return nil, fmt.Errorf("failed to stop process for restart: %w", err)
	}

	pm.remove(proc)

	newProc := NewManagedProcess(ProcessConfig{
		ID:             id,
		ProjectPath:    proc.ProjectPath,
		WorkingDir:     proc.WorkingDir,
		Command:        proc.Command,
		Args:           proc.Args,
		Env:            proc.Env,
		Labels:         proc.Labels,
		BufferSize:     proc.stdout.Cap(),
		Timeout:        proc.timeout,
		EnableStdin:    proc.stdinEnabled,
		OutputCallback: proc.outputCallback,
	})

	if err := pm.Start(ctx, newProc); err != nil {
		return nil, fmt.Errorf("failed to start process after restart: %w", err)
	}

	return newProc, nil
}

// StartCommand is a convenience method to create and start a process.
func (pm *ProcessManager) StartCommand(ctx context.Context, cfg ProcessConfig) (*ManagedProcess, error) {
	if cfg.BufferSize <= 0 {
		cfg.BufferSize = pm.config.MaxOutputBuffer
	}

	if cfg.Timeout == 0 && pm.config.DefaultTimeout > 0 {
		cfg.Timeout = pm.config.DefaultTimeout
	}

	proc := NewManagedProcess(cfg)
	if err := pm.Start(ctx, proc); err != nil {
		return nil, err
	}

	return proc, nil
}

// StartOrReuseResult contains the result of StartOrReuse operation.
type StartOrReuseResult struct {
	Process      *ManagedProcess
	Reused       bool
	Cleaned      bool
	PortRetried  bool
	PortsCleared []int
	PortError    string
}

// StartOrReuse implements idempotent process start.
func (pm *ProcessManager) StartOrReuse(ctx context.Context, cfg ProcessConfig) (*StartOrReuseResult, error) {
	if cfg.BufferSize <= 0 {
		cfg.BufferSize = pm.config.MaxOutputBuffer
	}

	if cfg.Timeout == 0 && pm.config.DefaultTimeout > 0 {
		cfg.Timeout = pm.config.DefaultTimeout
	}

	result := &StartOrReuseResult{}

	existing, err := pm.GetByPath(cfg.ID, cfg.ProjectPath)
	if err == nil {
		state := existing.State()
		switch state {
		case StateRunning, StateStarting:
			result.Process = existing
			result.Reused = true
			return result, nil
		case StateStopped, StateFailed:
			pm.remove(existing)
			result.Cleaned = true
		case StateStopping:
			if err := pm.waitForStop(ctx, existing); err != nil {
				return nil, err
			}
			pm.remove(existing)
			result.Cleaned = true
		default:
			pm.remove(existing)
		}
	}

	proc := NewManagedProcess(cfg)
	err = pm.Start(ctx, proc)
	if errors.Is(err, ErrProcessExists) {
		return pm.StartOrReuse(ctx, cfg) // another caller was first: use its process
	}
	if err != nil {
		return nil, err
	}

	result.Process = proc
	return result, nil
}

// RunSync starts a process and waits for it to complete.
func (pm *ProcessManager) RunSync(ctx context.Context, cfg ProcessConfig) (int, error) {
	proc, err := pm.StartCommand(ctx, cfg)
	if err != nil {
		return -1, err
	}

	select {
	case <-proc.done:
		pm.remove(proc)
		return proc.ExitCode(), nil
	case <-ctx.Done():
		if err := pm.StopProcess(ctx, proc); err != nil {
			return -1, errors.Join(ctx.Err(), err)
		}
		pm.remove(proc)
		return -1, ctx.Err()
	}
}
