package daemon

import (
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/debug"
)

// Error retention: when the daemon retires stale errors so the agent's error
// view reflects the code that is actually running, not history.
//
// Three automatic triggers, each config-gated (alerts { retention { ... } },
// all default-on):
//
//  1. Build success — the AlertScanner's "rebuild-build-success" pattern
//     means the process rebuilt cleanly, so errors stamped at or before the
//     success line are retired. Timestamp-bounded: anything emitted after the
//     success signal survives.
//  2. Explicit PROC STOP / RESTART — an intentional lifecycle action starts a
//     fresh error slate for that process. Crash restarts never trigger this;
//     crash evidence must survive for diagnosis.
//  3. Last-session disconnect — doCleanup clears the project's alert-ring
//     entries alongside the startup log it already clears.
//
// Incidents the agent pinned (INCIDENTS PIN) are exempt from the inbox side of
// these triggers; the alert ring has no pin concept.

// buildSuccessPatternID is the classify pattern that certifies a clean build.
// Start-of-build signals (rebuild-generic etc.) intentionally do not clear.
const buildSuccessPatternID = "rebuild-build-success"

// retention returns the gates for a project: its own once ApplyAlertsConfig
// ran for it, else the daemon-wide ones. nil is valid: all getters default to
// enabled.
func (d *Daemon) retention(projectPath string) *config.RetentionConfig {
	if projectPath != "" {
		if v, ok := d.projectRetention.Load(normalizePath(projectPath)); ok {
			return v.(*config.RetentionConfig)
		}
	}
	return d.retentionCfg.Load()
}

// retentionForProcess returns the gates for the project processID runs in.
func (d *Daemon) retentionForProcess(processID string) *config.RetentionConfig {
	var projectPath string
	if d.hub != nil {
		if proc, err := d.hub.ProcessManager().Get(processID); err == nil {
			projectPath = proc.ProjectPath
		}
	}
	return d.retention(projectPath)
}

// retireProcessErrors clears processID's errors stamped at or before the
// boundary from the alert ring and every session's incident inbox. Pinned
// copies are unaffected. The clear is logged with its trigger so retention
// activity is diagnosable, and the removed count is returned for surfacing
// in command responses (never a silent skip).
func (d *Daemon) retireProcessErrors(processID string, before time.Time, trigger string) int {
	if processID == "" {
		return 0
	}
	removed := d.alertStore.ClearProcessBefore(processID, before)
	if d.incidentBus != nil {
		// The bus boundary is trigger time, not the match-line time: incident
		// events are stamped ReceivedAt at publish, so a backdated match ts
		// would miss events already in flight. FIFO on the inbound channel
		// guarantees everything published before this call sorts below the
		// boundary, and anything published after it is stamped later.
		busBoundary := time.Now()
		if before.After(busBoundary) {
			busBoundary = before
		}
		d.incidentBus.ClearProcessBefore(processID, busBoundary)
	}
	if removed > 0 {
		debug.Log("retention", "retired %d alert(s) for process %s (trigger: %s)", removed, processID, trigger)
	}
	return removed
}

// retireProcessErrorsUpTo is retireProcessErrors with an exact boundary in
// the incident inboxes too: only errors last seen at or before before are
// retired, never one stamped after it. For a trigger whose evidence has a
// time of its own (a clean response's start), so an error that arrived after
// the evidence is not retired by it.
func (d *Daemon) retireProcessErrorsUpTo(processID string, before time.Time, trigger string) int {
	if processID == "" {
		return 0
	}
	removed := d.alertStore.ClearProcessBefore(processID, before)
	if d.incidentBus != nil {
		d.incidentBus.ClearProcessBefore(processID, before)
	}
	if removed > 0 {
		debug.Log("retention", "retired %d alert(s) for process %s (trigger: %s)", removed, processID, trigger)
	}
	return removed
}

// maybeRetireOnBuildSuccess fires trigger 1 when the matched pattern is the
// build-success signal. ts is the success line's timestamp — the boundary.
// line is the success line itself: the evidence the page's build-failure card
// shows when it turns verified.
func (d *Daemon) maybeRetireOnBuildSuccess(patternID, processID, line string, ts time.Time) {
	if patternID != buildSuccessPatternID || processID == "" {
		return
	}
	if !d.retentionForProcess(processID).ClearOnBuildSuccess() {
		return
	}
	d.retireProcessErrors(processID, ts, "build-success")
	d.resolveBuildFailCards(processID, "rebuilt", strings.TrimSpace(line))
}

// maybeRetireOnProcStop fires trigger 2 for explicit PROC STOP / RESTART.
func (d *Daemon) maybeRetireOnProcStop(processID string) int {
	if !d.retentionForProcess(processID).ClearOnProcStop() {
		return 0
	}
	n := d.retireProcessErrors(processID, time.Now(), "proc-stop")
	d.resolveBuildFailCards(processID, "stopped", "process stopped")
	return n
}

// maybeRetireOnSessionEnd fires trigger 3 from doCleanup's last-session path.
func (d *Daemon) maybeRetireOnSessionEnd(projectPath string) {
	if projectPath == "" || !d.retention(projectPath).ClearOnSessionEnd() {
		return
	}
	if removed := d.alertStore.ClearProject(projectPath); removed > 0 {
		debug.Log("retention", "retired %d alert(s) for project %s (trigger: session-end)", removed, projectPath)
	}
}
