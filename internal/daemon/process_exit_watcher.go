// Package daemon — process_exit_watcher.go
//
// Every managed process is watched from start to exit. When a process
// transitions Running → Stopped or Running → Failed, the watcher captures
// exit metadata (code, reason, uptime, stderr tail) and publishes it two
// ways:
//
//  1. A process:lifecycle AlertEntry is pushed into the daemon's alertStore
//     so get_incidents surfaces the death alongside proxy-side effects. This
//     closes the diagnostic gap where an agent sees proxy 502s but no
//     breadcrumb that the upstream dev server actually died.
//
//  2. A ProcessExitInfo record is stored in an in-memory, TTL-bounded side
//     map keyed by processID. proc status and proc list read from this map
//     and include last_exit_at / last_exit_code / last_exit_reason /
//     last_stderr_tail fields so a simple status call reveals the death.
//
// Retention is in-memory only — 10 minutes, or until the process restarts
// (whichever comes first). This is a deliberate scope decision: persistence
// across daemon restart would require a real event store, which is way out
// of scope for closing the immediate diagnostic gap.
//
// The watcher goroutine reads process state lock-free via the vendored
// ManagedProcess atomics. Exit info storage uses a small map protected
// by an RWMutex — sufficient for an in-memory store keyed by process ID
// that only grows on exit and is read by proc status/list handlers. No
// new mutex is introduced on the ManagedProcess struct itself.

package daemon

import (
	"fmt"
	"strconv"
	"sync"
	"time"

	goprocess "github.com/standardbeagle/go-cli-server/process"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/debug"
	"github.com/standardbeagle/agnt/internal/incident"
	"github.com/standardbeagle/agnt/internal/platform"
)

// CategoryProcessLifecycle is the AlertEntry category used for
// process-death events. Keeping it distinct from the AlertScanner-derived
// "process error" / "compile error" / etc. categories lets dedup in
// get_incidents collapse a single death into exactly one unified error rather
// than merging it with unrelated output.
const CategoryProcessLifecycle = "process_lifecycle"

// defaultExitInfoRetention bounds how long a death record stays queryable
// in proc status / proc list after the process exits. Short enough to
// avoid stale data confusing the next session, long enough for an agent
// to correlate downstream proxy errors with the upstream death.
const defaultExitInfoRetention = 10 * time.Minute

// stderrTailLines is the number of lines of stderr captured on exit. Small
// enough to fit inside a status response, large enough to carry the panic
// / error stack that the agent needs.
const stderrTailLines = 15

// ProcessExitInfo is a snapshot of a process death. It is held in the
// daemon's in-memory exit-info store and rendered into proc status /
// proc list responses.
type ProcessExitInfo struct {
	ProjectPath string    `json:"-"`
	ProcessID   string    `json:"process_id"`
	ExitCode    int       `json:"exit_code"`
	Reason      string    `json:"reason"` // "stopped" | "crash" | "signal"
	StartedAt   time.Time `json:"started_at,omitempty"`
	EndedAt     time.Time `json:"ended_at"`
	Uptime      time.Duration
	StderrTail  string `json:"stderr_tail,omitempty"`
}

// processExitInfoStore is a TTL-bounded in-memory store of death records
// keyed by process and project. Safe for concurrent use.
type processExitInfoStore struct {
	mu      sync.RWMutex
	entries map[exitKey]*ProcessExitInfo
	// watched is the process whose exit each key waits for. Only that one may
	// write the key's record.
	watched   map[exitKey]*goprocess.ManagedProcess
	retention time.Duration
}

// exitKey names a process as the process manager does: two projects can each
// have one with the same id.
type exitKey struct{ id, projectPath string }

func newProcessExitInfoStore(retention time.Duration) *processExitInfoStore {
	if retention <= 0 {
		retention = defaultExitInfoRetention
	}
	return &processExitInfoStore{
		entries:   make(map[exitKey]*ProcessExitInfo),
		watched:   make(map[exitKey]*goprocess.ManagedProcess),
		retention: retention,
	}
}

// Set records a death. Overwrites any prior record for the same
// process — matching the "10 min or until next start" contract.
func (s *processExitInfoStore) Set(info *ProcessExitInfo) {
	if s == nil || info == nil {
		return
	}
	s.mu.Lock()
	s.entries[exitKey{info.ProcessID, info.ProjectPath}] = info
	s.mu.Unlock()
}

// Watch drops the record of an earlier process under proc's id and makes proc
// the one whose death SetFor records.
func (s *processExitInfoStore) Watch(proc *goprocess.ManagedProcess) {
	if s == nil {
		return
	}
	key := exitKey{proc.ID, proc.ProjectPath}
	s.mu.Lock()
	delete(s.entries, key)
	s.watched[key] = proc
	s.mu.Unlock()
}

// SetFor records proc's death, unless a newer process is watched under its id:
// its record would describe a process that runs as dead. It reports whether it
// recorded it.
func (s *processExitInfoStore) SetFor(proc *goprocess.ManagedProcess, info *ProcessExitInfo) bool {
	if s == nil || info == nil {
		return false
	}
	key := exitKey{proc.ID, proc.ProjectPath}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.watched[key] != proc {
		return false
	}
	delete(s.watched, key)
	s.entries[key] = info
	return true
}

// Get returns the project's death record for processID if one is within the
// retention window. Evicts stale records on read. Returns (nil, false) if
// no record exists or it is too old.
func (s *processExitInfoStore) Get(processID, projectPath string) (*ProcessExitInfo, bool) {
	if s == nil {
		return nil, false
	}
	key := exitKey{processID, projectPath}
	s.mu.RLock()
	info, ok := s.entries[key]
	s.mu.RUnlock()
	if !ok || info == nil {
		return nil, false
	}
	if time.Since(info.EndedAt) > s.retention {
		s.mu.Lock()
		// Re-check under the write lock to avoid racing with a fresh Set.
		if cur, ok := s.entries[key]; ok && cur == info {
			delete(s.entries, key)
		}
		s.mu.Unlock()
		return nil, false
	}
	return info, true
}

// classifyExitReason maps an exit code to a reason string.
//
//	0           → "stopped"  (normal shutdown, any Stop call)
//	>0          → "crash"    (process died with a non-zero code)
//	<0          → "signal"   (Go's exec.Wait reports -1 on signal-kill
//	                          or otherwise unexpected termination)
func classifyExitReason(exitCode int) string {
	switch {
	case exitCode == 0:
		return "stopped"
	case exitCode < 0:
		return "signal"
	default:
		return "crash"
	}
}

// buildLifecycleAlert converts an exit info snapshot into an AlertEntry
// that flows through the existing alertStore → collectProcessAlerts path
// in get_incidents. A crash or signal is an error; a clean stop is info so
// it does not pollute the error list.
func buildLifecycleAlert(info *ProcessExitInfo) *AlertEntry {
	if info == nil {
		return nil
	}

	severity := "error"
	if info.ExitCode == 0 || info.Reason == "stopped" {
		severity = "info"
	}

	description := fmt.Sprintf(
		"process %s exited (code %s, reason %s, uptime %s)",
		info.ProcessID, platform.FormatExitCode(info.ExitCode), info.Reason, formatExitUptime(info.Uptime),
	)

	// The "line" field is rendered as the error message in get_incidents —
	// we want agents to see WHY it died, so prefer the last stderr line.
	line := info.StderrTail
	if line == "" {
		line = description
	}

	// PatternID is stable per death event (timestamp-encoded) so multiple
	// queries of the same death collapse via dedup, while two deaths of
	// the same process at different times stay distinct.
	patternID := "process_lifecycle:" + info.ProcessID + ":" + strconv.FormatInt(info.EndedAt.UnixNano(), 10)

	return &AlertEntry{
		PatternID:   patternID,
		Severity:    severity,
		Category:    CategoryProcessLifecycle,
		Description: description,
		Line:        line,
		ScriptID:    info.ProcessID,
		Timestamp:   info.EndedAt,
	}
}

// formatExitUptime is a compact human-readable duration used in the
// lifecycle alert description.
func formatExitUptime(d time.Duration) string {
	if d <= 0 {
		return "0s"
	}
	if d < time.Second {
		return fmt.Sprintf("%dms", d.Milliseconds())
	}
	if d < time.Minute {
		return fmt.Sprintf("%ds", int(d.Seconds()))
	}
	if d < time.Hour {
		m := int(d.Minutes())
		s := int(d.Seconds()) - m*60
		if s == 0 {
			return fmt.Sprintf("%dm", m)
		}
		return fmt.Sprintf("%dm%ds", m, s)
	}
	h := int(d.Hours())
	m := int(d.Minutes()) - h*60
	return fmt.Sprintf("%dh%dm", h, m)
}

// watchProcessExit launches a goroutine that waits for a managed process
// to exit, then captures its death metadata and publishes it. Idempotent —
// caller is responsible for not double-registering the same process.
//
// The watcher lives for exactly one process lifetime. On restart, the
// next start path calls watchProcessExit() again to begin a fresh
// watch against the new ManagedProcess instance.
//
// Must be called AFTER a successful start so proc.Done() is wired up.
func (d *Daemon) watchProcessExit(proc *goprocess.ManagedProcess) {
	if d == nil || proc == nil {
		return
	}
	if d.processExitInfo == nil {
		return
	}

	// Clear any prior death record for this process — we're starting
	// fresh and the next status call should reflect the NEW run, not the
	// previous death.
	d.processExitInfo.Watch(proc)

	// goTracked declines to start once Stop has begun; a watcher spawned after
	// Stop's wg.Wait would run against torn-down managers (and its unguarded
	// wg.Add racing that Wait is a WaitGroup misuse panic).
	d.goTracked(func() {
		owner, hadOwner := d.incidentProcessOwner.Load(proc.ID)
		select {
		case <-proc.Done():
			// Process exited normally — capture its metadata.
		case <-d.ctx.Done():
			// Daemon shutting down. Don't record a spurious "exit".
			return
		}

		info := captureExitInfo(proc)
		_, planned := d.plannedStops.LoadAndDelete(proc)
		if info == nil {
			return
		}
		if planned {
			info.Reason = "stopped"
		}

		// Guard against the autorestart race: by the time we publish,
		// the daemon may have already replaced this ManagedProcess with
		// a fresh instance under the same ID. Only claim the exit-info
		// slot if the ProcessManager still points at the same instance
		// (or has removed it entirely — in which case we're the last
		// record, which is what the user wants). If a DIFFERENT instance
		// is registered, its own watcher will publish eventually; skip.
		retireOwner := false
		if current, err := d.hub.ProcessManager().GetByPath(proc.ID, proc.ProjectPath); err == nil {
			if current != proc {
				return
			}
		} else if hadOwner {
			// Keep the captured owner in the registry until after the incident is
			// stamped below. stampIncidentOwner deliberately verifies lifetime
			// identity against that registry before delivering to an agent.
			retireOwner = true
		}

		// Fire on-stop or on-crash lifecycle hook if configured.
		if cfgVal, ok := d.scriptConfigs.Load(proc.ID); ok {
			if scriptCfg, ok := cfgVal.(*config.ScriptConfig); ok && scriptCfg.Hooks != nil {
				scriptName := proc.ID
				if entry, ok := d.scriptRegistry.GetByProcessID(proc.ID); ok {
					scriptName = entry.Name
				}
				// "stopped" = clean exit (code 0); "signal" = killed by SIGTERM/SIGKILL
				// (user or daemon-initiated Stop); "crash" = unexpected non-zero exit.
				// Both "stopped" and "signal" trigger on-stop; only "crash" triggers on-crash.
				isIntentionalStop := info.Reason == "stopped" || info.Reason == "signal"
				if isIntentionalStop && scriptCfg.Hooks.OnStop != "" {
					d.runLifecycleHook(scriptCfg.Hooks.OnStop, scriptName, "stop", scriptCfg, proc.ProjectPath, info.ExitCode)
				} else if !isIntentionalStop && scriptCfg.Hooks.OnCrash != "" {
					d.runLifecycleHook(scriptCfg.Hooks.OnCrash, scriptName, "crash", scriptCfg, proc.ProjectPath, info.ExitCode)
				}
			}
		}

		// The hook can take seconds, long enough for a restart, so look again.
		// SetFor refuses the record once the new process is watched; the lookup
		// covers its startup, before that.
		current, err := d.hub.ProcessManager().GetByPath(proc.ID, proc.ProjectPath)
		replaced := err == nil && current != proc
		if !replaced {
			replaced = !d.processExitInfo.SetFor(proc, info)
		}

		// A script that exits on its own stays in the process manager, so the
		// URL tracker's removal path never fires ScriptStopped for it and its
		// proxies kept fronting a dead upstream. Tear them down here unless a
		// restart will follow: the auto-restart monitor decides for a registered
		// process (and emits on give-up), restartProcess for a manual restart.
		if !replaced && !d.restartWillFollow(proc.ID) {
			d.emitScriptExited(proc.ID)
		}

		// Only push an alert for real deaths. A clean exit (reason
		// "stopped") is always either user-initiated or an expected
		// short-lived script — pushing those as lifecycle entries
		// would pollute get_incidents with noise. Clean exits are still
		// recorded in processExitInfo so proc status can show them.
		// A death the security probe caused is evidence on its report
		// (secaudit_attribution.go), not a lifecycle alert or incident.
		probeOutcome, probeReq := probeNone, ""
		if info.Reason != "stopped" {
			probeOutcome, probeReq = d.attributeToProbe(proc.ID, "exit",
				fmt.Sprintf("process exited: code=%d reason=%s %s", info.ExitCode, info.Reason, info.StderrTail), time.Now())
		}
		if d.alertStore != nil && info.Reason != "stopped" && probeOutcome != probeCaused {
			if alert := buildLifecycleAlert(info); alert != nil {
				// Project-scoped ALERTS QUERY filters on ProjectPath; an
				// unstamped death was visible to global queries only.
				alert.ProjectPath = normalizePath(proc.ProjectPath)
				d.alertStore.Add(alert)
			}
		}

		// Lifecycle entries make a crash pull-visible via get_incidents, but agents
		// also need the immediate incident ping. Use the exact owner captured at
		// watcher creation so a recycled process ID cannot leak into another
		// session's inbox.
		if d.incidentBus != nil && info.Reason != "stopped" && probeOutcome != probeCaused {
			ev := incident.FromProcessExit(info.ProcessID, info.Reason, info.ExitCode, info.StderrTail)
			if probeOutcome == probeAmbiguous {
				ev.Summary = probeLabel(ev.Summary, probeReq)
			}
			if d.stampIncidentOwner(&ev, &d.incidentProcessOwner, proc.ID, ownerAsIncidentResource(owner)) {
				d.incidentBus.Publish(ev)
			}
		}
		if retireOwner {
			// The manager removed this exact lifetime. CompareAndDelete prevents a
			// replacement with a different owner from being erased.
			d.incidentProcessOwner.CompareAndDelete(proc.ID, owner)
		}

		debug.Log("daemon", "process %s exited: code=%d reason=%s uptime=%s",
			proc.ID, info.ExitCode, info.Reason, info.Uptime)
	})
}

// restartWillFollow reports whether a process's exit is about to be followed
// by a relaunch under the same ID, so its proxies should be kept.
func (d *Daemon) restartWillFollow(processID string) bool {
	d.restartPendingMu.Lock()
	pending := d.restartPending[processID] > 0
	d.restartPendingMu.Unlock()
	if pending {
		return true
	}
	return d.autoRestarter != nil && d.autoRestarter.IsRegistered(processID)
}

// expectRestart marks a process that the caller is about to stop and start
// again, so the stop keeps its proxies. Call the returned function when the
// start is over: with no process running and no other restart under way then,
// the proxies go.
func (d *Daemon) expectRestart(processID, projectPath string) (over func()) {
	d.restartPendingMu.Lock()
	if d.restartPending == nil {
		d.restartPending = make(map[string]int)
	}
	d.restartPending[processID]++
	d.restartPendingMu.Unlock()
	return func() {
		d.restartPendingMu.Lock()
		if d.restartPending[processID]--; d.restartPending[processID] == 0 {
			delete(d.restartPending, processID)
		}
		d.restartPendingMu.Unlock()
		if proc, err := d.hub.ProcessManager().GetByPath(processID, projectPath); err == nil && !proc.IsDone() {
			return
		}
		if !d.restartWillFollow(processID) {
			d.emitScriptExited(processID)
		}
	}
}

// removeStopped drops the process under a registry key unless it is live. A
// start may have replaced the one the caller stopped, and a removal by key
// would leave that process running with nothing tracking it.
func (d *Daemon) removeStopped(processID, projectPath string) {
	unlock := d.lockProc(processID, projectPath)
	defer unlock()
	if proc, err := d.hub.ProcessManager().GetByPath(processID, projectPath); err == nil && proc.IsDone() {
		d.hub.ProcessManager().RemoveByPath(processID, projectPath)
	}
}

// exitInfoToResponse merges a ProcessExitInfo into a response map used by
// hub_proc.go handlers for proc status / proc list. The caller decides
// whether the record exists; this helper just adds the keys.
//
// Keys added:
//
//	last_exit_at       RFC3339 timestamp of the exit
//	last_exit_code     integer exit code
//	last_exit_reason   "stopped" | "crash" | "signal"
//	last_uptime        human-readable uptime before exit
//	last_uptime_ms     uptime in milliseconds
//	last_stderr_tail   up to stderrTailLines lines of stderr at exit
func exitInfoToResponse(dst map[string]interface{}, info *ProcessExitInfo) {
	if dst == nil || info == nil {
		return
	}
	dst["last_exit_at"] = info.EndedAt.Format(time.RFC3339)
	dst["last_exit_code"] = info.ExitCode
	dst["last_exit_reason"] = info.Reason
	dst["last_uptime"] = formatExitUptime(info.Uptime)
	dst["last_uptime_ms"] = info.Uptime.Milliseconds()
	if info.StderrTail != "" {
		dst["last_stderr_tail"] = info.StderrTail
	}
}

// captureExitInfo snapshots the metadata of a just-exited process into a
// ProcessExitInfo. Reads atomics from the vendored ManagedProcess and
// grabs a stderr tail from the ring buffer. Returns nil if the process
// does not have end-time metadata yet (should not happen after Done() has
// fired, but defensive).
func captureExitInfo(proc *goprocess.ManagedProcess) *ProcessExitInfo {
	if proc == nil {
		return nil
	}

	endedAt := time.Now()
	if et := proc.EndTime(); et != nil && !et.IsZero() {
		endedAt = *et
	}

	startedAt := time.Time{}
	if st := proc.StartTime(); st != nil {
		startedAt = *st
	}

	exitCode := proc.ExitCode()

	// Prefer stderr tail because panics and compile errors usually land
	// on stderr. Fall back to combined output if stderr is empty.
	tailBytes, _ := proc.Stderr()
	tail := lastLines(string(tailBytes), stderrTailLines)
	if tail == "" {
		combinedBytes, _ := proc.CombinedOutput()
		tail = lastLines(string(combinedBytes), stderrTailLines)
	}

	return &ProcessExitInfo{
		ProjectPath: proc.ProjectPath,
		ProcessID:   proc.ID,
		ExitCode:    exitCode,
		Reason:      classifyExitReason(exitCode),
		StartedAt:   startedAt,
		EndedAt:     endedAt,
		Uptime:      proc.Runtime(),
		StderrTail:  tail,
	}
}
