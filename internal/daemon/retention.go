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

// retireProcessErrorsUpTo clears processID's errors stamped at or before the
// boundary from the alert ring and every session's incident inbox, and never
// one stamped after it. Pinned copies are unaffected. The clear is logged with
// its trigger so retention activity is diagnosable, and the removed count is
// returned for surfacing in command responses (never a silent skip).
func (d *Daemon) retireProcessErrorsUpTo(processID string, before time.Time, trigger string) int {
	return d.retireProcessErrorsBounded(processID, before, before, trigger)
}

// retireProcessErrorsBounded is retireProcessErrorsUpTo with separate
// boundaries: alertBefore for the alert ring (stamped with output-line time),
// busBefore for the incident inboxes (stamped with publish time). FIFO on the
// bus's inbound channel puts every event published before this call ahead of
// the clear, so the boundary alone decides which are retired.
func (d *Daemon) retireProcessErrorsBounded(processID string, alertBefore, busBefore time.Time, trigger string) int {
	if processID == "" {
		return 0
	}
	removed := d.alertStore.ClearProcessBefore(processID, alertBefore)
	if d.incidentBus != nil {
		d.incidentBus.ClearProcessBefore(processID, busBefore)
	}
	if removed > 0 {
		debug.Log("retention", "retired %d alert(s) for process %s (trigger: %s)", removed, processID, trigger)
	}
	return removed
}

// maybeRetireOnBuildSuccess fires trigger 1 when the matched pattern is the
// build-success signal. ts is the success line's timestamp — the alert ring's
// boundary. line is the success line itself: the evidence the page's
// build-failure card shows when it turns verified.
//
// The inboxes are retired up to the trigger's own time, taken once here (or
// ts, if later): incident events are stamped at publish, so the line's time
// would miss failures already in flight, while a later clock reading would
// also retire a failure that arrived after the clean build.
func (d *Daemon) maybeRetireOnBuildSuccess(patternID, processID, line string, ts time.Time) {
	if patternID != buildSuccessPatternID || processID == "" {
		return
	}
	if !d.retentionForProcess(processID).ClearOnBuildSuccess() {
		return
	}
	triggerAt := time.Now()
	if ts.After(triggerAt) {
		triggerAt = ts
	}
	if d.buildFailRetiring != nil {
		d.buildFailRetiring(processID)
	}
	d.retireProcessErrorsBounded(processID, ts, triggerAt, "build-success")
	d.resolveBuildFailCards(processID, triggerAt, "rebuilt", strings.TrimSpace(line))
}

// maybeRetireOnProcStop fires trigger 2 for explicit PROC STOP / RESTART,
// retiring up to the stop's own time: a failure from after it (a restarted
// process's first build) is not the stopped process's.
func (d *Daemon) maybeRetireOnProcStop(processID string) int {
	if !d.retentionForProcess(processID).ClearOnProcStop() {
		return 0
	}
	triggerAt := time.Now()
	if d.buildFailRetiring != nil {
		d.buildFailRetiring(processID)
	}
	n := d.retireProcessErrorsUpTo(processID, triggerAt, "proc-stop")
	d.resolveBuildFailCards(processID, triggerAt, "stopped", "process stopped")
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
