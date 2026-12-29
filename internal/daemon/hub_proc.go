package daemon

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/debug"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/seams"

	hubpkg "github.com/standardbeagle/go-cli-server/hub"
	goprocess "github.com/standardbeagle/go-cli-server/process"
	hubproto "github.com/standardbeagle/go-cli-server/protocol"
	"github.com/standardbeagle/go-cli-server/script"
)

func (d *Daemon) procActions() map[string]handlerFn {
	actions := map[string]handlerFn{
		"RUN":          d.hubHandleProcRun,
		"RUN-GROUP":    d.hubHandleProcRunGroup,
		"STATUS":       d.hubHandleProcStatus,
		"OUTPUT":       d.hubHandleProcOutput,
		"STOP":         d.hubHandleProcStop,
		"RESTART":      d.hubHandleProcRestart,
		"LIST":         d.hubHandleProcList,
		"CLEANUP-PORT": d.hubHandleProcCleanupPort,
		"AUTORESTART":  d.hubHandleProcAutoRestart,
		"STDIN":        d.hubHandleProcStdin,
	}
	valid := routerSubVerbs(actions)
	actions[""] = func(_ context.Context, conn *hubpkg.Connection, _ *hubproto.Command) error {
		return writeStructuredErr(conn, "daemon", &hubproto.StructuredError{
			Code:         hubproto.ErrMissingParam,
			Message:      "action required",
			Command:      "PROC",
			Param:        "action",
			ValidActions: valid,
		})
	}
	return actions
}

func (d *Daemon) hubHandleProc(ctx context.Context, conn *hubpkg.Connection, cmd *hubproto.Command) error {
	actions := d.procActions()
	return newCommandRouter("PROC").
		withDefault(func(_ context.Context, conn *hubpkg.Connection, cmd *hubproto.Command) error {
			return writeStructuredErr(conn, "daemon", &hubproto.StructuredError{
				Code:         hubproto.ErrInvalidAction,
				Message:      "unknown action",
				Command:      "PROC",
				Action:       cmd.SubVerb,
				ValidActions: routerSubVerbs(actions),
			})
		}).
		dispatch(ctx, conn, cmd, actions)
}

// hubHandleProcStatus handles PROC STATUS <id>.

func (d *Daemon) hubHandleProcStatus(ctx context.Context, conn *hubpkg.Connection, cmd *hubproto.Command) error {
	if len(cmd.Args) < 1 {
		return conn.WriteErr(hubproto.ErrMissingParam, "process_id required")
	}

	processID := cmd.Args[0]
	proc, err := d.resolveProc(conn, processID)
	if err != nil {
		// ProcessManager miss might mean the process is still pending
		// on dependencies — check the pending tracker before returning
		// NotFound. A pending process has a registry entry but no
		// ManagedProcess yet (StartScriptExplicit hasn't run).
		if pending, ok := d.pendingProcs.Get(d.pendingProcID(conn, processID)); ok && !errors.Is(err, goprocess.ErrProcessAmbiguous) {
			resp := pendingStatusResponse(pending)
			data, _ := json.Marshal(resp)
			return conn.WriteJSON(data)
		}
		return d.writeProcLookupErr(conn, processID, err)
	}
	// Everything below is keyed by the process's own id; the caller may have
	// passed its short name.
	processID = proc.ID

	resp := map[string]interface{}{
		"id": proc.ID,
		// The short name the process runs under; PROC verbs accept it from
		// the process's own project.
		"name":         stripProcessPrefix(proc.ID),
		"command":      proc.Command,
		"args":         proc.Args,
		"state":        proc.State().String(),
		"summary":      proc.Summary(),
		"runtime":      formatDuration(proc.Runtime()),
		"runtime_ms":   proc.Runtime().Milliseconds(),
		"project_path": proc.ProjectPath,
	}

	// Surface in-flight `waiting_for` if the process has been deferred
	// pending dep resolution. This handles the brief window where the
	// pending entry hasn't been removed yet (between dep-ready and
	// StartScriptExplicit's ProcessManager.Register call).
	if pending, ok := d.pendingProcs.Get(processID); ok && len(pending.WaitingFor) > 0 {
		resp["waiting_for"] = pending.WaitingFor
	}

	if pid := proc.PID(); pid > 0 {
		resp["pid"] = pid
	}
	if proc.State().String() == "stopped" || proc.State().String() == "failed" {
		resp["exit_code"] = proc.ExitCode()
	}

	// Surface the last known death record so a simple status call
	// reveals "never started" vs "died at T with code C".
	if info, ok := d.processExitInfo.Get(proc.ID, proc.ProjectPath); ok {
		exitInfoToResponse(resp, info)
	}

	// Add URLs from URL tracker
	if urls := d.urlTracker.GetURLs(processID); len(urls) > 0 {
		resp["urls"] = urls
	}

	// Check for rogue process using the same port
	if rogueInfo := d.detectRogueProcess(ctx, proc); rogueInfo != nil && rogueInfo.HasWarning {
		resp["warning"] = fmt.Sprintf(
			"Port %d is in use by unmanaged process (PID %v). "+
				"Run 'proc {action: \"restart\", process_id: \"%s\"}' to kill the rogue process and restart properly.",
			rogueInfo.Port, rogueInfo.PIDs, proc.ID)
		resp["rogue_process"] = map[string]interface{}{
			"port": rogueInfo.Port,
			"pids": rogueInfo.PIDs,
		}
	}

	data, _ := json.Marshal(resp)
	return conn.WriteJSON(data)
}

// pendingStatusResponse formats a PROC STATUS response for a process
// that is still waiting on dependencies (no ManagedProcess yet). The
// response shape mirrors the ManagedProcess response so clients can
// consume both paths uniformly.
//
// State is "pending" while waiting; "failed" once a dep timed out and
// the entry hasn't been GC'd yet. waiting_for lists the unresolved deps
// in alphabetical order.
func pendingStatusResponse(p PendingProcess) map[string]interface{} {
	state := "pending"
	if p.State == PendingFailed {
		state = "failed"
	}
	resp := map[string]interface{}{
		"id":           p.ProcessID,
		"command":      p.Command,
		"state":        state,
		"summary":      "waiting for dependencies",
		"project_path": p.ProjectPath,
	}
	if len(p.WaitingFor) > 0 {
		resp["waiting_for"] = p.WaitingFor
	}
	if p.FailureReason != "" {
		resp["failure_reason"] = p.FailureReason
	}
	return resp
}

// hubHandleProcOutput handles PROC OUTPUT <id> [filter].

func (d *Daemon) hubHandleProcOutput(ctx context.Context, conn *hubpkg.Connection, cmd *hubproto.Command) error {
	if len(cmd.Args) < 1 {
		return conn.WriteErr(hubproto.ErrMissingParam, "process_id required")
	}

	processID := cmd.Args[0]
	proc, err := d.resolveProc(conn, processID)
	if err != nil {
		return d.writeProcLookupErr(conn, processID, err)
	}
	processID = proc.ID

	// Parse optional filter from JSON data
	filter, err := unmarshalCommand[hubproto.OutputFilter](cmd)
	if err != nil {
		return conn.WriteErr(hubproto.ErrInvalidArgs, fmt.Sprintf("invalid filter JSON: %v", err))
	}

	var output []byte
	var truncated bool
	switch filter.Stream {
	case "stdout":
		output, truncated = proc.Stdout()
	case "stderr":
		output, truncated = proc.Stderr()
	default:
		output, truncated = proc.CombinedOutput()
	}
	if truncated {
		debug.Warn("daemon", "process %q output was truncated (stream=%s)", processID, filter.Stream)
	}

	// Prepend restart event delimiters if this process was auto-restarted
	if d.autoRestarter != nil {
		if events := d.autoRestarter.GetRestartEvents(processID); len(events) > 0 {
			delimiter := FormatRestartDelimiter(events)
			output = append([]byte(delimiter), output...)
		}
	}

	// Apply filters
	lines := strings.Split(string(output), "\n")
	var filtered []string

	for _, line := range lines {
		if filter.Grep != "" {
			match := strings.Contains(line, filter.Grep)
			if filter.GrepV {
				match = !match
			}
			if !match {
				continue
			}
		}
		filtered = append(filtered, line)
	}

	// Apply head/tail limits
	if filter.Head > 0 && len(filtered) > filter.Head {
		filtered = filtered[:filter.Head]
	}
	if filter.Tail > 0 && len(filtered) > filter.Tail {
		filtered = filtered[len(filtered)-filter.Tail:]
	}

	// Return output as chunked response (client expects CHUNK + END for .String())
	outputStr := strings.Join(filtered, "\n")
	if truncated {
		notice := "[WARNING: output was truncated due to buffer size limit]\n"
		if err := conn.WriteChunk([]byte(notice)); err != nil {
			return err
		}
	}
	if len(outputStr) > 0 {
		if err := conn.WriteChunk([]byte(outputStr)); err != nil {
			return err
		}
	}
	return conn.WriteEnd()
}

// hubHandleProcStdin handles PROC STDIN <id> with the bytes to write as data.
// It replaces the shared hub's handler only to resolve the id the way every
// other PROC verb does (resolveProc), so a short name reaches the process; the
// write itself is the ProcessManager's. Only a process started with a stdin
// pipe (RUN enable_stdin) accepts it.
func (d *Daemon) hubHandleProcStdin(_ context.Context, conn *hubpkg.Connection, cmd *hubproto.Command) error {
	if len(cmd.Args) < 1 {
		return conn.WriteErr(hubproto.ErrMissingParam, "process_id required")
	}
	if len(cmd.Data) == 0 {
		return conn.WriteErr(hubproto.ErrMissingParam, "PROC STDIN requires data")
	}
	proc, err := d.resolveProc(conn, cmd.Args[0])
	if err != nil {
		return d.writeProcLookupErr(conn, cmd.Args[0], err)
	}
	n, err := d.hub.ProcessManager().WriteStdin(proc.ID, cmd.Data)
	if err != nil {
		return conn.WriteErr(hubproto.ErrInvalidState, err.Error())
	}
	data, _ := json.Marshal(map[string]interface{}{"bytes_written": n})
	return conn.WriteJSON(data)
}

// procStopStartingWait bounds how long PROC STOP waits for a process in its
// spawn window (Starting: between the OS spawn and its publication as Running)
// before it can be stopped. The window is normally milliseconds.
const procStopStartingWait = 5 * time.Second

// waitPastStarting waits until proc leaves Starting, and reports whether it
// did before timeout or ctx ended. The process manager publishes no event for
// the Starting -> Running transition, so this re-reads the state on a short
// tick; it exits at once for a process that is not starting.
func waitPastStarting(ctx context.Context, proc *goprocess.ManagedProcess, timeout time.Duration) bool {
	if proc.State() != goprocess.StateStarting {
		return true
	}
	deadline := time.NewTimer(timeout)
	defer deadline.Stop()
	tick := time.NewTicker(5 * time.Millisecond)
	defer tick.Stop()
	for proc.State() == goprocess.StateStarting {
		select {
		case <-ctx.Done():
			return false
		case <-deadline.C:
			return false
		case <-proc.Done():
			return true // finished: nothing left to stop
		case <-tick.C:
		}
	}
	return true
}

// hubHandleProcStop handles PROC STOP <id> [force].
func (d *Daemon) hubHandleProcStop(ctx context.Context, conn *hubpkg.Connection, cmd *hubproto.Command) error {
	if len(cmd.Args) < 1 {
		return conn.WriteErr(hubproto.ErrMissingParam, "process_id required")
	}

	// The pending launch, like the process, may be named by its short name.
	processID := d.pendingProcID(conn, cmd.Args[0])

	// A process still waiting on depends_on has no ProcessManager entry —
	// only a pending launch. Cancel that first, whatever the ProcessManager
	// says: a stale stopped process and a fresh pending launch can share an
	// ID, and "stop" must mean the launch does not happen later either.
	cancelledPending := d.pendingProcs.Cancel(processID)
	if cancelledPending {
		d.readySignaler.SignalFailed(processID, errors.New("not started: launch cancelled by PROC STOP"))
	}

	processID, projectPath, err := d.resolveProcToStop(conn, processID)
	if err != nil {
		if !cancelledPending {
			return d.writeProcLookupErr(conn, processID, err)
		}
		d.retireIncidentProcessOwner(processID)
		resp := map[string]interface{}{
			"process_id": processID,
			"state":      "cancelled",
			"success":    true,
			"message":    fmt.Sprintf("process %q was waiting on dependencies; pending launch cancelled", processID),
		}
		data, _ := json.Marshal(resp)
		return conn.WriteJSON(data)
	}

	force := len(cmd.Args) > 1 && cmd.Args[1] == "force"
	how := stopGraceful
	if force {
		how = stopForce
	}
	stopped, err := d.stopProcess(ctx, processID, projectPath, how)
	if err != nil {
		return conn.WriteErr(hubproto.ErrInternal, err.Error())
	}

	var message string
	if stopped.wasRunning {
		// Retention trigger 2: an explicit stop starts a fresh error slate.
		retired := d.maybeRetireOnProcStop(processID)

		message = fmt.Sprintf("process %q stopped", processID)
		if force {
			message = fmt.Sprintf("process %q killed", processID)
		}
		if retired > 0 {
			message = fmt.Sprintf("%s (%d stale error(s) cleared; pinned errors kept)", message, retired)
		}
	} else {
		message = fmt.Sprintf("process %q already stopped", processID)
		if cancelledPending {
			message += "; pending relaunch cancelled"
		}
		if stopped.cancelledRestart {
			message += "; auto-restart cancelled"
		}
	}
	resp := map[string]interface{}{
		"process_id": processID,
		"state":      stopped.state,
		"success":    true,
		"message":    message,
	}
	data, _ := json.Marshal(resp)
	return conn.WriteJSON(data)
}

// resolveProcToStop resolves the argument of a stop to a process registry key.
// It is resolveProc, plus a process that auto-restart is relaunching right
// now: the registry holds nothing under its id until the new process starts,
// but there is something to stop. A short name follows resolveProc's rules, and
// counts such a process too: a name two projects use stays ambiguous while one
// of them is being relaunched. On failure it returns the argument.
func (d *Daemon) resolveProcToStop(conn *hubpkg.Connection, processID string) (id, projectPath string, err error) {
	proc, err := d.resolveProc(conn, processID)
	if err == nil {
		id, projectPath = proc.ID, proc.ProjectPath
	} else if !errors.Is(err, goprocess.ErrProcessNotFound) {
		return processID, "", err
	}
	if d.autoRestarter == nil || id == processID {
		return cmp.Or(id, processID), projectPath, err
	}
	own := d.getSessionProjectPath(conn)
	if id == "" {
		candidates := []string{processID}
		if own != "" {
			candidates = []string{makeProcessID(own, processID), processID}
		}
		for _, candidate := range candidates {
			if path, ok := d.autoRestarter.RegisteredProject(candidate); ok {
				return candidate, path, nil
			}
		}
	}
	if own == "" {
		for registeredID, path := range d.autoRestarter.RegisteredNamed(processID) {
			if id != "" && id != registeredID {
				return processID, "", goprocess.ErrProcessAmbiguous
			}
			id, projectPath = registeredID, path
		}
	}
	if id == "" {
		return processID, "", err
	}
	return id, projectPath, nil
}

// procStopOutcome is what a stop found and did.
type procStopOutcome struct {
	state            string // the process's state after the stop
	wasRunning       bool   // it was running, and this stop ended it
	cancelledRestart bool   // it was registered for auto-restart
}

// procStopMode is how stopProcess ends a process that runs.
type procStopMode int

const (
	stopGraceful procStopMode = iota
	stopForce                 // without the graceful SIGTERM window
	stopPlanned               // graceful, and the exit is no crash to report (plannedStops)
)

// stopProcess stops whatever the registry holds under one key, and makes it
// stay stopped: its auto-restart registration goes with it, including when the
// process has already exited and a relaunch is pending or under way. A stop
// that fails leaves the process running and puts the registration back.
func (d *Daemon) stopProcess(ctx context.Context, processID, projectPath string, how procStopMode) (procStopOutcome, error) {
	if seams.Enabled {
		seams.At("proc.stop.begin")
	}
	// Stop what the registry holds under the id now, not an instance resolved
	// before a concurrent restart replaced it: that stop answered "stopped"
	// while the replacement ran on.
	unlockProc, reg, hadReg := d.lockProcForStop(processID, projectPath)
	defer unlockProc()

	proc, err := d.hub.ProcessManager().GetByPath(processID, projectPath)
	if err != nil {
		d.retireIncidentProcessOwner(processID)
		d.markScriptNotRunning(processID)
		if hadReg && !d.restartWillFollow(processID) {
			// Its proxies were kept for the restart that is now cancelled.
			d.emitScriptExited(processID)
		}
		return procStopOutcome{state: goprocess.StateStopped.String(), cancelledRestart: hadReg}, nil
	}

	// A stop that failed leaves the process running; without its
	// registration a later crash would never be restarted.
	restoreAutoRestart := func() {
		if state := proc.State(); hadReg && (state == goprocess.StateRunning || state == goprocess.StateStarting) {
			d.autoRestarter.Register(processID, reg.Config, proc.Command, proc.Args,
				d.envAsLaunched(proc), reg.ExpectedPorts, proc.ProjectPath, reg.WorkingDir)
		}
	}

	// A process in its spawn window (Starting) is about to be published
	// Running; treating it as already stopped would leave it running after
	// the user stopped it. StopProcess cannot stop it yet, so wait for the
	// spawn to settle first.
	if !waitPastStarting(ctx, proc, procStopStartingWait) {
		restoreAutoRestart()
		return procStopOutcome{}, fmt.Errorf(
			"process %q is still starting after %s; retry the stop", processID, procStopStartingWait)
	}

	// One that another stop is ending still runs: StopProcess waits for it.
	if !proc.IsRunning() && proc.State() != goprocess.StateStopping {
		d.retireIncidentProcessOwner(processID)
		d.markScriptNotRunning(processID)
		if hadReg && !d.restartWillFollow(processID) {
			// Its proxies were kept for the restart that is now cancelled.
			d.emitScriptExited(processID)
		}
		return procStopOutcome{state: proc.State().String(), cancelledRestart: hadReg}, nil
	}

	// PROC STOP <id> force skips the graceful SIGTERM window. StopProcess
	// honours an already-cancelled context by going straight to its
	// force-kill path (after snapshotting the descendant tree), so a
	// cancelled context is how force reaches it.
	stopCtx := ctx
	if how == stopForce {
		var cancel context.CancelFunc
		stopCtx, cancel = context.WithCancel(ctx)
		cancel()
	}

	// Stop the instance that was resolved, not whatever a second bare-ID
	// lookup would find.
	if how == stopPlanned {
		d.plannedStops.Store(proc, struct{}{})
	}
	err = d.stopManaged(stopCtx, proc)
	if how == stopForce && errors.Is(err, context.Canceled) && ctx.Err() == nil {
		// Another stop already owns the process (state Stopping) and will
		// escalate on its own; wait for it like a plain stop would.
		err = d.stopManaged(ctx, proc)
	}
	if err != nil {
		if how == stopPlanned {
			d.plannedStops.Delete(proc)
		}
		restoreAutoRestart()
		return procStopOutcome{}, fmt.Errorf("failed to stop: %w", err)
	}
	d.retireIncidentProcessOwner(processID)
	return procStopOutcome{state: goprocess.StateStopped.String(), wasRunning: true, cancelledRestart: hadReg}, nil
}

// markScriptNotRunning ends a script entry's Restarting state after a stop
// that found no running process. The auto-restart monitor sets that state
// before its on-restart hook runs; with the relaunch cancelled, nothing else
// would ever end it.
func (d *Daemon) markScriptNotRunning(processID string) {
	if entry, ok := d.scriptRegistry.GetByProcessID(processID); ok {
		entry.CompareAndSwapState(script.StateRestarting, script.StateStopped)
	}
}

// hubHandleProcList handles PROC LIST [filter].

func (d *Daemon) hubHandleProcList(ctx context.Context, conn *hubpkg.Connection, cmd *hubproto.Command) error {
	procs := d.hub.ProcessManager().List()

	// Parse directory filter from JSON data (optional)
	dirFilter, err := unmarshalCommand[protocol.DirectoryFilter](cmd)
	if err != nil {
		return conn.WriteErr(hubproto.ErrInvalidArgs, fmt.Sprintf("invalid filter JSON: %v", err))
	}

	// Route through the mandatory session-scope chokepoint: one gate for
	// every non-debug list/query (see resolveProjectScope). A non-global
	// query with no resolvable project fails loud rather than leaking all
	// projects' processes.
	projectPath, global, err := d.resolveProjectScope(dirFilter, conn.SessionCode())
	if err != nil {
		return d.writeScopeErr(conn, err, "session_code")
	}
	sessionCode := dirFilter.SessionCode
	if sessionCode == "" {
		sessionCode = conn.SessionCode()
	}
	filteredProcs := procs

	// Filter processes by project path
	if !global && projectPath != "" {
		normalizedDir := normalizePath(projectPath)
		var filtered []*goprocess.ManagedProcess
		for _, p := range procs {
			if normalizePath(p.ProjectPath) == normalizedDir {
				filtered = append(filtered, p)
			}
		}
		filteredProcs = filtered
	}

	entries := make([]map[string]interface{}, 0, len(filteredProcs))
	var warnings []string
	// seenProcessIDs tracks which IDs are present as ManagedProcess entries
	// so we don't duplicate a pending entry for the same ID once it has
	// transitioned out of pending.
	seenProcessIDs := make(map[string]bool, len(filteredProcs))
	for _, p := range filteredProcs {
		seenProcessIDs[p.ID] = true
		entry := map[string]interface{}{
			"id":           p.ID,
			"name":         stripProcessPrefix(p.ID),
			"command":      p.Command,
			"state":        p.State().String(),
			"summary":      p.Summary(),
			"runtime":      formatDuration(p.Runtime()),
			"runtime_ms":   p.Runtime().Milliseconds(),
			"project_path": p.ProjectPath,
		}
		// Surface in-flight waiting_for if the process is briefly still
		// in the pending tracker (between dep-ready and ProcessManager
		// registration).
		if pending, ok := d.pendingProcs.Get(p.ID); ok && len(pending.WaitingFor) > 0 {
			entry["waiting_for"] = pending.WaitingFor
		}
		// Add URLs from URL tracker
		if urls := d.urlTracker.GetURLs(p.ID); len(urls) > 0 {
			entry["urls"] = urls
		}
		// Surface death records inline so proc list shows dead processes
		// at a glance.
		if info, ok := d.processExitInfo.Get(p.ID, p.ProjectPath); ok {
			exitInfoToResponse(entry, info)
		}
		// Check for rogue process using the same port
		if rogueInfo := d.detectRogueProcess(ctx, p); rogueInfo != nil && rogueInfo.HasWarning {
			warning := fmt.Sprintf(
				"Process %q shows as %s but port %d is in use by unmanaged process (PID %v). "+
					"Run 'proc {action: \"restart\", process_id: \"%s\"}' to kill the rogue process and restart properly.",
				p.ID, p.State().String(), rogueInfo.Port, rogueInfo.PIDs, p.ID)
			entry["warning"] = warning
			entry["rogue_process"] = map[string]interface{}{
				"port": rogueInfo.Port,
				"pids": rogueInfo.PIDs,
			}
			warnings = append(warnings, warning)
		}
		entries = append(entries, entry)
	}

	// Merge in pending processes that don't yet have a ManagedProcess
	// entry. This is the "depends_on gate is still closed" case — the
	// agent needs to see them in PROC LIST so `waiting_for` is visible
	// before any process actually launches.
	var pendingFilter string
	if !global && projectPath != "" {
		pendingFilter = normalizePath(projectPath)
	}
	for _, pending := range d.pendingProcs.ListByProject(pendingFilter) {
		if seenProcessIDs[pending.ProcessID] {
			continue // already represented by a ManagedProcess entry
		}
		entries = append(entries, pendingStatusResponse(pending))
	}

	resp := map[string]interface{}{
		"count":           len(entries),
		"processes":       entries,
		"global":          global,
		"total_in_daemon": len(procs),
	}
	if projectPath != "" {
		resp["project_path"] = normalizePath(projectPath)
	}
	if sessionCode != "" {
		resp["session_code"] = sessionCode
	}
	if len(warnings) > 0 {
		resp["warnings"] = warnings
	}

	data, _ := json.Marshal(resp)
	return conn.WriteJSON(data)
}

// hubHandleProcCleanupPort handles PROC CLEANUP-PORT <port>.

func (d *Daemon) hubHandleProcCleanupPort(ctx context.Context, conn *hubpkg.Connection, cmd *hubproto.Command) error {
	if len(cmd.Args) < 1 {
		return conn.WriteErr(hubproto.ErrMissingParam, "port required")
	}

	port, err := strconv.Atoi(cmd.Args[0])
	if err != nil || port <= 0 || port > 65535 {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "invalid port number")
	}

	// Describe the holders first: once they are killed there is nothing left
	// to read, and the caller needs to see what was taken down.
	described := describePortHolders(ctx, port)

	pids, protected, err := killPortHoldersGuarded(ctx, d.hub.ProcessManager(), port)
	if err != nil {
		return conn.WriteErr(hubproto.ErrInternal, err.Error())
	}
	if len(protected) > 0 {
		return conn.WriteErr(hubproto.ErrInvalidArgs,
			fmt.Sprintf("port %d is held by the daemon or a managed process (PIDs %v); use proc stop for managed processes\n%s",
				port, protected, formatPortHolders(described, protected)))
	}

	resp := map[string]interface{}{
		"port":         port,
		"killed_count": len(pids),
		"killed_pids":  pids,
		"killed":       portHolderEntries(described, pids),
	}

	data, _ := json.Marshal(resp)
	return conn.WriteJSON(data)
}

// formatDuration formats a duration for display.

func (d *Daemon) hubHandleProcRestart(ctx context.Context, conn *hubpkg.Connection, cmd *hubproto.Command) error {
	if len(cmd.Args) < 1 {
		return conn.WriteErr(hubproto.ErrMissingParam, "process_id required")
	}

	processID := cmd.Args[0]

	// Get the process to capture its config
	proc, err := d.resolveProc(conn, processID)
	if err != nil {
		return d.writeProcLookupErr(conn, processID, err)
	}
	processID = proc.ID

	// Check if process is in a restartable state
	state := proc.State().String()
	if state != "running" && state != "stopping" && state != "stopped" && state != "failed" {
		return conn.WriteErr(hubproto.ErrInvalidState, fmt.Sprintf("process %q is in state %s, cannot restart", processID, state))
	}

	newProc, err := d.restartProcess(ctx, proc, conn.SessionCode())
	if errors.Is(err, goprocess.ErrProcessNotFound) {
		return d.writeProcLookupErr(conn, processID, err)
	}
	if err != nil {
		return conn.WriteErr(hubproto.ErrInternal, fmt.Sprintf("failed to restart: %v", err))
	}

	resp := map[string]interface{}{
		"id":           processID,
		"process_id":   processID,
		"command":      proc.Command,
		"args":         proc.Args,
		"project_path": proc.ProjectPath,
		"state":        newProc.State().String(),
		"pid":          newProc.PID(),
		"restarted":    true,
		"success":      true,
		"message":      fmt.Sprintf("Process %q restarted successfully", processID),
	}

	data, _ := json.Marshal(resp)
	return conn.WriteJSON(data)
}

// restartProcess stops proc if it is running and starts it again with the
// launch settings it already had: command, args, env, working directory, and —
// when it was registered for auto-restart — that registration's config, env
// and ports. PROC RESTART and RESTART-ALL both go through it so the two cannot
// drift.
//
// callerSession is the session the restart is issued from. It becomes the new
// lifetime's incident owner; when the caller has none, the previous owner is
// kept, so a restart from an unbound connection does not cut the process off
// from its session's incident inbox.
func (d *Daemon) restartProcess(ctx context.Context, proc *goprocess.ManagedProcess, callerSession string) (*goprocess.ManagedProcess, error) {
	if seams.Enabled {
		seams.At("proc.restart.begin")
	}
	pm := d.hub.ProcessManager()

	// One stop-and-replace of a process id at a time. Two restarts (or a
	// restart beside a stop or a start) that resolved the same process used
	// to act on it one after the other: the second stopped nothing, deleted
	// the first one's new process from the registry (RemoveByPath deletes by
	// key, not by instance) and started a third, leaving two running and one
	// of them reachable by nothing. Under the gate the id is looked up again.
	unlock := d.lockProc(proc.ID, proc.ProjectPath)
	defer unlock()
	if seams.Enabled {
		seams.At("proc.restart.locked")
	}
	cur, err := pm.GetByPath(proc.ID, proc.ProjectPath)
	if err != nil {
		return nil, err
	}
	if cur != proc {
		switch cur.State() {
		case goprocess.StateRunning, goprocess.StateStarting:
			// Another restart (or a start) has already replaced the process
			// this request resolved: that is this restart's work done.
			return cur, nil
		}
		// A newer lifetime that has since stopped: restart that one.
		proc = cur
	}
	processID := proc.ID

	// The old lifetime's exit is part of this restart: keep the exit watcher
	// from tearing down the script's proxies. They go at the end if nothing
	// replaced the stopped process.
	defer d.expectRestart(processID, proc.ProjectPath)()

	// Capture config before stopping. proc.Env is the env after secret
	// injection; relaunching from it would replay deleted secrets and append a
	// second copy of every injected pair. Use the env as launched, before
	// injection — startScriptWithRetry injects the current secrets again.
	command := proc.Command
	args := proc.Args
	env := d.envAsLaunched(proc)
	projectPath := proc.ProjectPath
	workingDir := proc.WorkingDir

	// Capture the auto-restart registration before stopping so it can be put
	// back as it was, then unregister so the monitor does not race this
	// explicit restart.
	var prior autoRestartRegistration
	wasAutoRestart := false
	if d.autoRestarter != nil {
		prior, wasAutoRestart = d.autoRestarter.Take(processID)
	}

	// Ports for pre-flight cleanup and EADDRINUSE recovery: the registered set
	// when there is one, else the single port the URL tracker or command line
	// reveals.
	expectedPorts := prior.ExpectedPorts
	if len(expectedPorts) == 0 {
		expectedPorts = []int{d.getExpectedPortForProcess(proc)}
	}

	// Put the auto-restart registration back with what it had. The env is the
	// registered one when present (the configured env, before secret
	// injection), else the env the process ran with.
	restoreAutoRestart := func() {
		if !wasAutoRestart || d.autoRestarter == nil {
			return
		}
		restartConfig := prior.Config
		restartConfig.Enabled = true // Preserve the explicit enable
		restartEnv := prior.Env
		if restartEnv == nil {
			restartEnv = env
		}
		restartDir := prior.WorkingDir
		if restartDir == "" {
			restartDir = workingDir
		}
		d.autoRestarter.Register(processID, restartConfig, command, args, restartEnv, expectedPorts, projectPath, restartDir)
	}

	if seams.Enabled {
		seams.At("proc.restart.stopping")
	}
	// Stop the process if running. One that another stop is ending still runs
	// too: StopProcess waits for it, under the other stop's time limit.
	if state := proc.State(); state == goprocess.StateRunning || state == goprocess.StateStopping {
		// Mark this stop as daemon-initiated so the health.OutageClassifier
		// treats the upcoming outage as a Rebuild rather than a Crash.
		d.healthTracker.MarkDaemonInitiatedStop(processID)
		// A restart is never a kill: not even for a caller that has gone.
		if err := d.stopManaged(context.WithoutCancel(ctx), proc); err != nil {
			debug.Warn("daemon", "error stopping process %s: %v", processID, err)
			d.recordStartupEntry(processID, "", "warning", "stop_failed",
				fmt.Sprintf("restart: failed to stop process: %v", err), 0)
			// A process that is still running was not stopped: dropping it from
			// the registry and launching a second copy would orphan it, holding
			// its port, with nothing tracking it. Leave it as it was.
			if !proc.IsDone() {
				// Not for one that is already being ended, by this stop or by
				// another: relaunching it would undo that stop.
				if proc.State() != goprocess.StateStopping {
					restoreAutoRestart()
				}
				return nil, fmt.Errorf("restart aborted: process %s is still running after a failed stop: %w", processID, err)
			}
		}
		// Wait for process to fully stop
		time.Sleep(100 * time.Millisecond)
	}

	ownerSession := callerSession
	if ownerSession == "" {
		if prev, ok := d.incidentProcessOwner.Load(processID); ok {
			if owner := ownerAsIncidentResource(prev); owner != nil {
				ownerSession = owner.SessionCode
			}
		}
	}

	// Clear URL tracker state so new process output is scanned fresh
	d.urlTracker.ClearProcess(processID)

	// Retention trigger 2: an explicit restart starts a fresh error slate.
	// Fires before the new process starts so its output is never clipped by
	// the timestamp boundary.
	d.maybeRetireOnProcStop(processID)

	if seams.Enabled {
		seams.At("proc.restart.removing")
	}
	// Remove the old process registration
	pm.RemoveByPath(processID, projectPath)
	if seams.Enabled {
		seams.At("proc.restart.spawning")
	}
	d.retireIncidentProcessOwner(processID)
	d.registerIncidentProcessOwner(processID, ownerSession)

	// Start with EADDRINUSE recovery (pre-flight cleanup + startup monitoring)
	d.readySignaler.Reset(processID)
	newProc, startupErr := d.startScriptWithRetry(ctx, processID, projectPath, workingDir, command, args, env, expectedPorts, false)
	if startupErr != nil {
		d.readySignaler.SignalFailed(processID, startupErr)
		d.retireIncidentProcessOwner(processID)
		return nil, startupErr
	}
	d.armReadiness(processID, expectedPorts)

	restoreAutoRestart()

	return newProc, nil
}

// lockProc takes the operation gate of one process registry key (id and
// project path) and returns its release. Restart, stop and start of the key
// take it; see Daemon.resourceOps.
func (d *Daemon) lockProc(processID, projectPath string) func() {
	return d.resourceOps.lock(procGateKey(processID, projectPath))
}

// lockProcCtx is lockProc for a wait that ends with ctx. The auto-restart
// monitor uses it, so a withdrawn registration never keeps it waiting.
func (d *Daemon) lockProcCtx(ctx context.Context, processID, projectPath string) (func(), error) {
	return d.resourceOps.lockCtx(ctx, procGateKey(processID, projectPath))
}

func procGateKey(processID, projectPath string) string {
	return "proc:" + processID + "\x00" + normalizePath(projectPath)
}

// cancelAutoRestarts withdraws the auto-restart registrations of processes
// that are about to be stopped together, and waits for the relaunches already
// under way, so whatever they started is in the process registry when it
// returns. Call it before the stop: a process that exits while its siblings
// are still stopping is otherwise relaunched. ctx bounds the wait.
//
// It does not cover a PROC RESTART under way, which has taken the registration
// out and puts it back when the new process runs.
func (d *Daemon) cancelAutoRestarts(ctx context.Context, processIDs []string) {
	if d.autoRestarter == nil {
		return
	}
	// Withdraw them all before waiting for any.
	projects := make(map[string]string, len(processIDs))
	for _, id := range processIDs {
		if projectPath, ok := d.autoRestarter.RegisteredProject(id); ok {
			projects[id] = projectPath
			d.autoRestarter.Unregister(id)
		}
	}
	for id, projectPath := range projects {
		unlock, err := d.lockProcCtx(ctx, id, projectPath)
		if err != nil {
			debug.Log("daemon", "gave up waiting for a relaunch of %s: %v", id, err)
			return
		}
		// A restart that held the gate registers before it releases it.
		d.autoRestarter.Unregister(id)
		unlock()
	}
}

// lockProcForStop takes the operation gate for a caller that is about to stop
// the process, and withdraws its auto-restart registration, which it returns.
//
// The registration goes first: that cancels a relaunch the monitor is waiting
// to make and ends the startup watch of one it is making. The gate comes
// second: the relaunch holds it from removing the old process to starting the
// new one, so once it is taken the registry holds everything there is to stop.
// Look the process up after this returns, never before.
func (d *Daemon) lockProcForStop(processID, projectPath string) (unlock func(), reg autoRestartRegistration, hadReg bool) {
	if d.autoRestarter != nil {
		reg, hadReg = d.autoRestarter.Take(processID)
	}
	if seams.Enabled {
		seams.At("proc.stop.cancelled")
	}
	unlock = d.lockProc(processID, projectPath)
	// A start or restart that held the gate registers before it releases it.
	if d.autoRestarter != nil {
		if later, ok := d.autoRestarter.Take(processID); ok {
			reg, hadReg = later, true
		}
	}
	if seams.Enabled {
		seams.At("proc.stop.locked")
	}
	return unlock, reg, hadReg
}

// resolveProc looks a process up for an ID-scoped PROC verb. The argument is
// either a process id ("myapp-1a2b3c4d:dev", what RUN and PROC RUN return) or
// the short name the process was started under ("dev").
//
//  1. The caller's own project, by id and then by short name. A short name
//     several projects use therefore resolves to the caller's process.
//  2. The exact id, daemon-wide. Derived ids encode the project and are
//     unique; a bare id two projects share is ErrProcessAmbiguous.
//  3. For a connection bound to no session only: the short name, daemon-wide,
//     when exactly one process has it (ErrProcessAmbiguous otherwise). A
//     session-bound caller's short names stay inside its project.
func (d *Daemon) resolveProc(conn *hubpkg.Connection, processID string) (*goprocess.ManagedProcess, error) {
	pm := d.hub.ProcessManager()
	projectPath := d.getSessionProjectPath(conn)
	if projectPath != "" {
		if proc, err := pm.GetByPath(processID, projectPath); err == nil {
			return proc, nil
		}
		if proc, err := pm.GetByPath(makeProcessID(projectPath, processID), projectPath); err == nil {
			return proc, nil
		}
	}
	proc, err := pm.Get(processID)
	if err == nil || errors.Is(err, goprocess.ErrProcessAmbiguous) || projectPath != "" {
		return proc, err
	}
	var match *goprocess.ManagedProcess
	for _, p := range pm.List() {
		if p.ID != processID && stripProcessPrefix(p.ID) == processID {
			if match != nil {
				return nil, goprocess.ErrProcessAmbiguous
			}
			match = p
		}
	}
	if match == nil {
		return nil, goprocess.ErrProcessNotFound
	}
	return match, nil
}

// pendingProcID returns the id a dependency-gated launch is tracked under for
// the name the caller gave: the argument itself when a launch is pending under
// it, else the caller's project's derived id when one is pending under that.
func (d *Daemon) pendingProcID(conn *hubpkg.Connection, processID string) string {
	if _, ok := d.pendingProcs.Get(processID); ok {
		return processID
	}
	if projectPath := d.getSessionProjectPath(conn); projectPath != "" {
		derived := makeProcessID(projectPath, processID)
		if _, ok := d.pendingProcs.Get(derived); ok {
			return derived
		}
	}
	return processID
}

// writeProcLookupErr reports a failed resolveProc. An ambiguous ID is not
// "not found": the reply names the projects that have it, so the caller can
// see why and which session to issue the command from.
func (d *Daemon) writeProcLookupErr(conn *hubpkg.Connection, processID string, err error) error {
	if !errors.Is(err, goprocess.ErrProcessAmbiguous) {
		return conn.WriteErr(hubproto.ErrNotFound, fmt.Sprintf("process %q not found", processID))
	}
	var projects []string
	for _, p := range d.hub.ProcessManager().List() {
		if p.ID == processID || stripProcessPrefix(p.ID) == processID {
			projects = append(projects, p.ProjectPath)
		}
	}
	if d.autoRestarter != nil {
		// One that is being relaunched is in no process list.
		for _, path := range d.autoRestarter.RegisteredNamed(processID) {
			projects = append(projects, path)
		}
	}
	sort.Strings(projects)
	projects = slices.Compact(projects)
	return conn.WriteErr(hubproto.ErrInvalidArgs, fmt.Sprintf(
		"process %q is ambiguous: %d projects have a process with that id (%s) — issue the command from a session attached to one of them",
		processID, len(projects), strings.Join(projects, ", ")))
}

// envAsLaunched returns the env proc was launched with, before secret
// injection (launchEnv, written by startScriptWithRetry). proc.Env already
// holds the injected secrets, so a relaunch from it would replay deleted
// secrets and append a second copy of every injected pair. A process that did
// not go through startScriptWithRetry may still have a launch marker.
func (d *Daemon) envAsLaunched(proc *goprocess.ManagedProcess) []string {
	if launched, ok := d.launchEnv.Load(proc.ID); ok {
		return launched.([]string)
	}
	return configuredEnv(proc.Env)
}

func configuredEnv(env []string) []string {
	return slices.DeleteFunc(slices.Clone(env), func(pair string) bool {
		return strings.HasPrefix(pair, launchMarkerEnv+"=")
	})
}

// hubHandleProcAutoRestart handles PROC AUTORESTART <id> [enable|disable|status].
// Enables or disables automatic restart for a process when it exits.

func (d *Daemon) hubHandleProcAutoRestart(ctx context.Context, conn *hubpkg.Connection, cmd *hubproto.Command) error {
	if len(cmd.Args) < 1 {
		return conn.WriteErr(hubproto.ErrMissingParam, "process_id required")
	}

	processID := cmd.Args[0]
	action := "enable" // default action
	if len(cmd.Args) > 1 {
		action = cmd.Args[1]
	}

	// Get the process
	proc, err := d.resolveProc(conn, processID)
	if err != nil {
		return d.writeProcLookupErr(conn, processID, err)
	}
	processID = proc.ID

	switch action {
	case "enable":
		config := DefaultAutoRestartConfig()
		config.Enabled = true
		payload, err := unmarshalCommand[struct {
			MaxRestarts    int     `json:"max_restarts"`
			OnlyOnError    bool    `json:"only_on_error"`
			RestartDelayMs float64 `json:"restart_delay_ms"`
		}](cmd)
		if err != nil {
			// Enabling with defaults would silently ignore the limits asked for.
			return conn.WriteErr(hubproto.ErrInvalidArgs, fmt.Sprintf("invalid AUTORESTART payload: %v", err))
		}
		if payload.MaxRestarts > 0 {
			config.MaxRestarts = payload.MaxRestarts
		}
		config.OnlyOnError = payload.OnlyOnError
		if payload.RestartDelayMs > 0 {
			config.RestartDelay = time.Duration(payload.RestartDelayMs) * time.Millisecond
		}

		unlock := d.lockProc(processID, proc.ProjectPath)
		defer unlock()
		proc, err = d.hub.ProcessManager().GetByPath(processID, proc.ProjectPath)
		if err != nil {
			return d.writeProcLookupErr(conn, processID, err)
		}

		// Register for auto-restart with the env the process was launched with
		// and the port it is known to use: a restart without them comes back
		// without its configured environment and skips port cleanup. The env
		// is the pre-injection one — every auto-restart injects the current
		// secrets again, so registering proc.Env would replay deleted secrets
		// and append a second copy of each injected pair.
		var expectedPorts []int
		if port := d.getExpectedPortForProcess(proc); port > 0 {
			expectedPorts = []int{port}
		}
		d.autoRestarter.Register(processID, config, proc.Command, proc.Args, d.envAsLaunched(proc), expectedPorts, proc.ProjectPath, proc.WorkingDir)

		resp := map[string]interface{}{
			"id":            processID,
			"auto_restart":  true,
			"max_restarts":  config.MaxRestarts,
			"only_on_error": config.OnlyOnError,
			"restart_delay": config.RestartDelay.String(),
			"message":       fmt.Sprintf("Auto-restart enabled for process %q", processID),
		}
		data, _ := json.Marshal(resp)
		return conn.WriteJSON(data)

	case "disable":
		d.autoRestarter.Unregister(processID)

		resp := map[string]interface{}{
			"id":           processID,
			"auto_restart": false,
			"message":      fmt.Sprintf("Auto-restart disabled for process %q", processID),
		}
		data, _ := json.Marshal(resp)
		return conn.WriteJSON(data)

	case "status":
		config, enabled := d.autoRestarter.GetConfig(processID)
		resp := map[string]interface{}{
			"id":           processID,
			"auto_restart": enabled,
		}
		if enabled {
			resp["max_restarts"] = config.MaxRestarts
			resp["only_on_error"] = config.OnlyOnError
			resp["restart_delay"] = config.RestartDelay.String()
		}
		data, _ := json.Marshal(resp)
		return conn.WriteJSON(data)

	default:
		return conn.WriteErr(hubproto.ErrInvalidArgs, fmt.Sprintf("unknown autorestart action %q, valid: enable, disable, status", action))
	}
}

// procRunPayload shapes the JSON body for PROC RUN. Fields mirror
// config.ScriptConfig — the handler builds a *config.ScriptConfig from
// this payload and delegates to StartScriptExplicit. Keeping the wire
// shape separate from config.ScriptConfig so KDL-only fields (e.g.
// AutostartFlag) don't leak into the MCP contract.
type procRunPayload struct {
	Run         string            `json:"run,omitempty"`
	Command     string            `json:"command,omitempty"`
	Args        []string          `json:"args,omitempty"`
	Cwd         string            `json:"cwd,omitempty"`
	Env         map[string]string `json:"env,omitempty"`
	URLMatchers []string          `json:"url_matchers,omitempty"`
	AutoRestart bool              `json:"auto_restart,omitempty"`
	ProjectPath string            `json:"project_path,omitempty"`
	// DependsOn lists script names the process must wait for before
	// launching. Each name is resolved to a daemon process ID via
	// makeProcessID(projectPath, name). Empty (or omitted) means the
	// process starts immediately.
	DependsOn []string `json:"depends_on,omitempty"`
	// DependsOnTimeout is the per-process upper bound on the dep wait
	// in seconds. Zero (or omitted) means use DefaultDependsOnTimeout
	// (30s). Negative means wait indefinitely (parent ctx only).
	DependsOnTimeout int `json:"depends_on_timeout,omitempty"`
	// FromConfig starts the script declared under <name> in the project's
	// .agnt.kdl, with everything it declares: env, cwd, shell, ports,
	// url-matchers, depends-on, auto-restart, and lifecycle hooks. The daemon
	// reads the config itself, so no field can be lost on the way here. The
	// inline run/command/cwd/env/depends_on fields are refused alongside it.
	FromConfig bool `json:"from_config,omitempty"`
	// ExtraArgs are appended to the configured script's command line. Only
	// meaningful with FromConfig.
	ExtraArgs []string `json:"extra_args,omitempty"`
	// NoAutoRestart turns off a FromConfig script's configured auto-restart
	// for this launch.
	NoAutoRestart bool `json:"no_auto_restart,omitempty"`
	// Mode is background (default), foreground, or foreground-raw — the same
	// contract as RUN: the foreground modes reply when the process exits.
	Mode string `json:"mode,omitempty"`
}

// scriptFromProjectConfig returns the script declared as name in projectPath's
// .agnt.kdl, with extraArgs applied, plus its depends-on names and the wait
// bound they declare (negative = unbounded, which is what an absent timeout
// means in .agnt.kdl).
//
// The returned config is a copy: extraArgs belong to this one launch.
func (d *Daemon) scriptFromProjectConfig(ctx context.Context, projectPath, name string, extraArgs []string) (*config.ScriptConfig, []string, time.Duration, error) {
	agntCfg, err := d.loadExecutionConfig(ctx, projectPath)
	if err != nil {
		return nil, nil, 0, fmt.Errorf("failed to load .agnt.kdl from %s: %w", projectPath, err)
	}
	if agntCfg == nil {
		return nil, nil, 0, fmt.Errorf("no .agnt.kdl in %s", projectPath)
	}
	// A declared script can be the first thing started in a project that has
	// no session (an MCP client without agnt run), so its outbox starts here.
	d.applyOutbox(projectPath, agntCfg)
	d.applyMocks(projectPath, agntCfg)
	declared, ok := agntCfg.Scripts[name]
	if !ok {
		return nil, nil, 0, fmt.Errorf("script %q is not declared in .agnt.kdl", name)
	}

	scriptCfg := *declared
	if len(extraArgs) > 0 {
		if scriptCfg.Run != "" {
			scriptCfg.Run += " " + strings.Join(extraArgs, " ")
		} else {
			scriptCfg.Args = append(append([]string(nil), scriptCfg.Args...), extraArgs...)
		}
	}

	var deps []string
	depTimeout := -1 * time.Second
	for _, dep := range scriptCfg.DependsOn {
		deps = append(deps, dep.Name)
		if dep.Timeout > depTimeout && dep.Timeout > 0 {
			depTimeout = dep.Timeout
		}
	}
	return &scriptCfg, deps, depTimeout, nil
}

// awaitProcRunLaunch blocks until a dependency-gated PROC RUN has launched its
// process, and returns it. It ends with an error when the launch fails (a
// dependency timed out or failed), is cancelled, or ctx ends first.
func (d *Daemon) awaitProcRunLaunch(ctx context.Context, processID string) (*goprocess.ManagedProcess, error) {
	ticker := time.NewTicker(100 * time.Millisecond)
	defer ticker.Stop()
	for {
		pending, waiting := d.pendingProcs.Get(processID)
		proc, getErr := d.hub.ProcessManager().Get(processID)
		switch {
		case waiting && pending.State == PendingFailed:
			// A launch that exited inside the startup window is recorded as a
			// failed start, but it did run: report the process, not the label.
			if getErr == nil && proc.IsDone() {
				return proc, nil
			}
			return nil, fmt.Errorf("process %q did not launch: %s", processID, pending.FailureReason)
		case !waiting && getErr == nil:
			return proc, nil
		case !waiting:
			return nil, fmt.Errorf("process %q did not launch: its pending start was cancelled", processID)
		}
		select {
		case <-ctx.Done():
			return nil, fmt.Errorf("stopped waiting for process %q to launch (waiting for %v): %w", processID, pending.WaitingFor, ctx.Err())
		case <-ticker.C:
		}
	}
}

// procRunGroupPayload shapes the JSON body for PROC RUN-GROUP. Each
// entry corresponds to a single process; cycle detection runs on the
// `depends_on` graph BEFORE any process is launched.
type procRunGroupPayload struct {
	ProjectPath string `json:"project_path,omitempty"`
	// DependsOnTimeout applies to every process in the group as the
	// per-process default when a process doesn't override it. Zero
	// means use DefaultDependsOnTimeout.
	DependsOnTimeout int                     `json:"depends_on_timeout,omitempty"`
	Processes        []protocol.GroupProcess `json:"processes"`
}

// hubHandleProcRun handles PROC RUN <name>.
//
// Thin wrapper over StartScriptExplicit — the MCP PROC RUN path and the
// autostart path share the same per-script wire-up (scriptConfigs cache,
// scriptRegistry.Register, command resolution, StartScript + state
// transitions). Before T4 the only MCP tool path that started processes
// was the top-level RUN verb, which bypassed the script registry and
// left MCP-started processes invisible to the overlay admin screen
// (SCRIPT LIST shows registry entries). PROC RUN fills that gap: the
// new process appears as a process-kind entry in SCRIPT LIST exactly
// like an autostart script.
//
// Project path resolution: prefer the JSON payload's ProjectPath; fall
// back to the connection's session ProjectPath. If neither is set the
// handler errors — StartScriptExplicit requires a non-empty projectPath
// to key scriptConfigs / scriptRegistry entries.
func (d *Daemon) hubHandleProcRun(ctx context.Context, conn *hubpkg.Connection, cmd *hubproto.Command) error {
	if len(cmd.Args) < 1 {
		return conn.WriteErr(hubproto.ErrMissingParam, "PROC RUN requires: <name>")
	}

	name := cmd.Args[0]
	if name == "" {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "PROC RUN: name must not be empty")
	}

	payload, err := unmarshalCommand[procRunPayload](cmd)
	if err != nil {
		return conn.WriteErr(hubproto.ErrInvalidArgs, fmt.Sprintf("invalid PROC RUN payload: %v", err))
	}

	if !validRunMode(payload.Mode) {
		return conn.WriteErr(hubproto.ErrInvalidArgs, fmt.Sprintf("PROC RUN: unknown mode %q, valid: background, foreground, foreground-raw", payload.Mode))
	}
	if payload.FromConfig {
		if payload.Run != "" || payload.Command != "" || len(payload.Args) > 0 || payload.Cwd != "" ||
			len(payload.Env) > 0 || len(payload.URLMatchers) > 0 || payload.AutoRestart || len(payload.DependsOn) > 0 {
			return conn.WriteErr(hubproto.ErrInvalidArgs, "PROC RUN: from_config takes the script from .agnt.kdl; inline run/command/args/cwd/env/url_matchers/auto_restart/depends_on are not combined with it (use extra_args to add arguments)")
		}
	} else if payload.Run == "" && payload.Command == "" {
		return conn.WriteErr(hubproto.ErrMissingParam, "PROC RUN requires `run` or `command` in payload")
	} else if len(payload.ExtraArgs) > 0 || payload.NoAutoRestart {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "PROC RUN: extra_args and no_auto_restart apply only with from_config; use `args` and `auto_restart` for an inline process")
	}

	// Resolve project path: explicit override > session binding.
	projectPath := payload.ProjectPath
	if projectPath == "" {
		if session, ok := d.sessionRegistry.Get(conn.SessionCode()); ok {
			projectPath = session.ProjectPath
		}
	}
	if projectPath == "" {
		return conn.WriteErr(hubproto.ErrMissingParam, "PROC RUN: project_path required (or attach session with ProjectPath)")
	}
	projectPath = normalizePath(projectPath)
	if !d.pathVisibleTo(conn, projectPath) {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "PROC RUN: project_path belongs to another project than this session")
	}

	scriptCfg := &config.ScriptConfig{
		Run:         payload.Run,
		Command:     payload.Command,
		Args:        payload.Args,
		Cwd:         payload.Cwd,
		Env:         payload.Env,
		URLMatchers: payload.URLMatchers,
		AutoRestart: payload.AutoRestart,
	}
	deps := payload.DependsOn

	// Respect caller cancellation before we touch the registry.
	select {
	case <-ctx.Done():
		return conn.WriteErr(hubproto.ErrInternal, ctx.Err().Error())
	default:
	}

	// Translate the wire-level int seconds into time.Duration.
	// 0 → DefaultDependsOnTimeout, negative → unbounded.
	var depTimeout time.Duration
	switch {
	case payload.DependsOnTimeout < 0:
		depTimeout = -1 * time.Second // any negative → unbounded path
	case payload.DependsOnTimeout > 0:
		depTimeout = time.Duration(payload.DependsOnTimeout) * time.Second
	default:
		depTimeout = 0 // sentinel for "use default"
	}

	if payload.FromConfig {
		callerTimeout := depTimeout
		var cfgErr error
		scriptCfg, deps, depTimeout, cfgErr = d.scriptFromProjectConfig(withAutostartOwner(ctx, conn.SessionCode()), projectPath, name, payload.ExtraArgs)
		if cfgErr != nil {
			return conn.WriteErr(hubproto.ErrNotFound, fmt.Sprintf("PROC RUN: %v", cfgErr))
		}
		// An explicit bound from the caller — a number of seconds, or negative
		// for unbounded — still wins over the config's.
		if payload.DependsOnTimeout != 0 {
			depTimeout = callerTimeout
		}
		if payload.NoAutoRestart {
			scriptCfg.AutoRestart = false
		}
	}

	// StartProcessWithDeps handles both fast-path (no deps, synchronous)
	// and dep-gated (async wait + StartScriptExplicit) cases. proxyConfigs
	// is implicitly nil — MCP ad-hoc processes have no linked proxy config;
	// port resolution falls back to command-line / PORT env scanning in
	// getExpectedPortsForScript.
	processID := makeProcessID(projectPath, name)
	// An inline PROC RUN is an ad-hoc command, like a top-level RUN: config
	// reconcile and the autostart prune leave it alone. A from_config launch
	// is the declared script and follows config — including when it replaces
	// an earlier ad-hoc launch under the same name.
	if payload.FromConfig {
		d.runLaunches.Delete(processID)
	} else {
		d.markAdHocLaunch(processID, false)
	}
	d.registerIncidentProcessOwner(processID, conn.SessionCode())
	launchCtx := ctx
	if !payload.FromConfig {
		// The caller's session owns an inline launch, as it owns a RUN: the
		// run tool sends an ad-hoc command here when it carries depends_on, and
		// the process must still go when that session ends.
		launchCtx = withAutostartOwner(ctx, conn.SessionCode())
	}
	result := d.StartProcessWithDeps(launchCtx, name, scriptCfg, projectPath, deps, depTimeout)
	foreground := isForegroundRunMode(payload.Mode)
	if result.Err != nil {
		// StartScript reports any exit inside its startup window as a failed
		// start. A foreground caller asked for exactly that exit, and a
		// one-shot that finished cleanly did not fail for anyone: both get the
		// process's result rather than the startup-window error.
		proc, getErr := d.hub.ProcessManager().Get(processID)
		ranToExit := getErr == nil && proc.IsDone()
		if !ranToExit || !(foreground || proc.ExitCode() == 0) {
			d.retireIncidentProcessOwner(processID)
			debug.Warn("daemon", "PROC RUN %q failed: %v", name, result.Err)
			return conn.WriteErr(hubproto.ErrInternal, result.Err.Error())
		}
		result.State = proc.State().String()
		// An inline one-shot that exited 0 did not fail; the registry entry
		// StartScriptExplicit marked failed is put right, as for RUN.
		if !payload.FromConfig {
			d.settleRunEntry(name, projectPath, proc)
		}
	}

	processID = result.ProcessID

	resp := map[string]interface{}{
		"name":         name,
		"process_id":   processID,
		"project_path": projectPath,
		"state":        result.State,
		"command":      resolveCommandString(scriptCfg),
	}
	if len(result.WaitingFor) > 0 {
		resp["waiting_for"] = result.WaitingFor
	}

	// Surface PID when the ProcessManager knows about the new process.
	// For pending processes the ProcessManager entry doesn't exist yet
	// (start happens after deps resolve); the caller can poll PROC STATUS
	// once `waiting_for` empties.
	if result.State == "starting" {
		if proc, getErr := d.hub.ProcessManager().Get(processID); getErr == nil {
			resp["pid"] = proc.PID()
			// Override the "starting" hint from result.State with the
			// authoritative ProcessManager state once we have it.
			resp["state"] = proc.State().String()
		}
	}

	if foreground {
		proc, err := d.awaitProcRunLaunch(ctx, processID)
		if err != nil {
			return conn.WriteErr(hubproto.ErrInternal, err.Error())
		}
		delete(resp, "waiting_for")
		resp["pid"] = proc.PID()
		if err := awaitForegroundRun(ctx, proc, payload.Mode, resp); err != nil {
			return conn.WriteErr(hubproto.ErrInternal, err.Error())
		}
	} else if proc, getErr := d.hub.ProcessManager().Get(processID); getErr == nil && proc.IsDone() {
		// A one-shot that already finished: say how it ended.
		resp["state"] = proc.State().String()
		resp["exit_code"] = proc.ExitCode()
	}

	data, _ := json.Marshal(resp)
	return conn.WriteJSON(data)
}

// hubHandleProcRunGroup handles PROC RUN-GROUP.
//
// Cycle detection runs BEFORE any process is launched. On detection
// the call returns ErrInvalidArgs with the cycle description; no
// process is started. Per-process kickoff results are returned in
// declaration order; agents poll PROC STATUS to observe individual
// processes transitioning from "pending" → "starting" → "running".
//
// Project path resolution mirrors PROC RUN: explicit payload override
// > session binding. Empty project path is fatal.
func (d *Daemon) hubHandleProcRunGroup(ctx context.Context, conn *hubpkg.Connection, cmd *hubproto.Command) error {
	payload, err := unmarshalCommand[procRunGroupPayload](cmd)
	if err != nil {
		return conn.WriteErr(hubproto.ErrInvalidArgs, fmt.Sprintf("invalid PROC RUN-GROUP payload: %v", err))
	}

	if len(payload.Processes) == 0 {
		return conn.WriteErr(hubproto.ErrMissingParam, "PROC RUN-GROUP: processes list cannot be empty")
	}

	projectPath := payload.ProjectPath
	if projectPath == "" {
		if session, ok := d.sessionRegistry.Get(conn.SessionCode()); ok {
			projectPath = session.ProjectPath
		}
	}
	if projectPath == "" {
		return conn.WriteErr(hubproto.ErrMissingParam, "PROC RUN-GROUP: project_path required (or attach session with ProjectPath)")
	}
	projectPath = normalizePath(projectPath)
	if !d.pathVisibleTo(conn, projectPath) {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "PROC RUN-GROUP: project_path belongs to another project than this session")
	}

	// Translate per-group default timeout (int seconds) to Duration.
	var depTimeout time.Duration
	switch {
	case payload.DependsOnTimeout < 0:
		depTimeout = -1 * time.Second
	case payload.DependsOnTimeout > 0:
		depTimeout = time.Duration(payload.DependsOnTimeout) * time.Second
	default:
		depTimeout = 0
	}

	groupResult := d.StartProcessGroup(ctx, projectPath, payload.Processes, depTimeout)
	if groupResult.Err != nil {
		// Cycle detection / validation failures land here. Use
		// ErrInvalidArgs so clients distinguish "your config is wrong"
		// from "internal failure".
		return conn.WriteErr(hubproto.ErrInvalidArgs, groupResult.Err.Error())
	}

	procs := make([]map[string]interface{}, 0, len(groupResult.Processes))
	for _, r := range groupResult.Processes {
		entry := map[string]interface{}{
			"process_id": r.ProcessID,
			"state":      r.State,
		}
		if len(r.WaitingFor) > 0 {
			entry["waiting_for"] = r.WaitingFor
		}
		if r.Err != nil {
			entry["error"] = r.Err.Error()
		}
		procs = append(procs, entry)
	}

	resp := map[string]interface{}{
		"project_path": projectPath,
		"count":        len(procs),
		"processes":    procs,
	}
	data, _ := json.Marshal(resp)
	return conn.WriteJSON(data)
}

// hubHandleProxyRestart handles PROXY RESTART <id>.
// Stops a proxy and restarts it with the same configuration.
