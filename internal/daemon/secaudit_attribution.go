package daemon

import (
	"time"

	"github.com/standardbeagle/agnt/internal/secaudit"
)

// probeOutcome is what to do with a dev-server error line or exit seen while
// a security probe runs on the same project.
type probeOutcome int

const (
	probeNone      probeOutcome = iota // not during a probe: an ordinary incident
	probeCaused                        // tied to a probe request: evidence on the report, no incident
	probeAmbiguous                     // a probe request was in flight but real traffic overlapped: incident, labelled
)

// attributeToProbe ties server output from a managed process to the security
// probe request that caused it, if one can be told apart. A probe request in
// flight at that moment, or one that failed shortly before, is a candidate;
// if any other request reached the project's proxy in that window, or the
// output cannot be placed in a project, it stays an incident. Traffic that
// bypasses the proxy (a direct curl, a background job) is invisible here, so
// a probe-window error from such a source is attributed to the probe; the
// report says so.
func (d *Daemon) attributeToProbe(processID, kind, line string, at time.Time) (probeOutcome, string) {
	project := d.projectOfProcess(processID)
	if project == "" {
		return probeNone, ""
	}
	a := secaudit.Attribute(normalizePath(project), at, func(runKey string, from, _ time.Time) bool {
		ps, err := d.proxym.Get(runKey)
		if err != nil {
			return true // cannot check: assume real traffic, keep the incident
		}
		last := ps.LastAppRequestAt()
		return !last.IsZero() && !last.Before(from)
	})
	switch {
	case !a.Probe:
		return probeNone, ""
	case a.Ambiguous:
		secaudit.NoteUnattributed(a.RunKey)
		return probeAmbiguous, a.Request
	default:
		secaudit.AttachServerOutput(a.RunKey, a.Request, kind, line, at)
		return probeCaused, a.Request
	}
}

// probeLabel prefixes an incident summary that may have been caused by a
// probe request.
func probeLabel(summary, request string) string {
	out := "[during agnt security probe " + request + "; may be its doing] " + summary
	if len(out) > 200 {
		out = out[:200]
	}
	return out
}
