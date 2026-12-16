package secaudit

import (
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// A probe can make the dev server print an error or exit. That output is the
// probe's doing, so it must not reach the agent as an incident. Each run keeps
// a ledger of its requests; the daemon asks Attribute about every error line
// and exit from a managed process, and output tied to a probe request becomes
// evidence on the report instead. Output that cannot be tied to one — because
// real traffic overlapped — is let through as an incident, labelled, and
// counted on the report.

// attributionGrace is how long after a probe request ends its output can still
// arrive: servers log after they answer, and output is read asynchronously.
const attributionGrace = 2 * time.Second

// maxLedger bounds a run's ledger; it equals the request ceiling.
const maxLedger = MaxRequestsCeiling

// RunMeta says what a run probes, so output can be matched to it.
type RunMeta struct {
	ProjectPath string // the proxy's project; output from that project's processes is matched
	Plan        *Plan  // what the run will probe and skip; echoed by RunStatusOf
}

// requestRecord is one probe request in the ledger. End is zero while in flight.
type requestRecord struct {
	Method, Path string
	Start, End   time.Time
	Status       int
	Failed       bool // transport error or no answer
}

func (r *requestRecord) label() string { return r.Method + " " + r.Path }

// ServerOutput is a server error line or exit tied to a probe request.
type ServerOutput struct {
	Request string    `json:"request"` // "METHOD /path?query" that caused it
	Kind    string    `json:"kind"`    // "output" or "exit"
	At      time.Time `json:"at"`
	Line    string    `json:"line"` // redacted
}

// ledger is guarded by its run's mutex.
type ledger struct {
	reqs         []*requestRecord
	output       []ServerOutput
	unattributed int
}

// track records a request starting and returns the function that records it
// ending. It is the Config.Track a run gets from StartRun.
func (r *activeRun) track(method, path string) func(status int, failed bool) {
	rec := &requestRecord{Method: method, Path: path, Start: time.Now()}
	r.mu.Lock()
	if len(r.ledger.reqs) < maxLedger {
		r.ledger.reqs = append(r.ledger.reqs, rec)
	}
	r.mu.Unlock()
	return func(status int, failed bool) {
		r.mu.Lock()
		rec.End, rec.Status, rec.Failed = time.Now(), status, failed
		r.mu.Unlock()
	}
}

// Attribution is Attribute's answer.
type Attribution struct {
	Probe     bool   // a probe request could have caused it
	Ambiguous bool   // ...but real traffic overlapped, so it cannot be told apart
	Request   string // the probe request
	RunKey    string
}

// Attribute reports whether output from a process in projectPath at time at
// was caused by a probe: a request of a run on that project that was in
// flight then, or that failed (5xx, 4xx or no answer) within the grace before.
// realTraffic reports whether the proxy saw any non-probe request between two
// times; if it did, the output cannot be told apart and Ambiguous is set.
func Attribute(projectPath string, at time.Time, realTraffic func(runKey string, from, to time.Time) bool) Attribution {
	want := cleanPath(projectPath)
	if want == "" {
		return Attribution{}
	}
	var best Attribution
	var bestStart time.Time
	runs.Range(func(k, v any) bool {
		r := v.(*activeRun)
		if cleanPath(r.meta.ProjectPath) != want {
			return true
		}
		r.mu.Lock()
		for _, rec := range r.ledger.reqs {
			inFlight := rec.End.IsZero() && !at.Before(rec.Start)
			failedRecently := !rec.End.IsZero() && (rec.Status >= 400 || rec.Failed) &&
				!at.Before(rec.Start) && !at.After(rec.End.Add(attributionGrace))
			if (inFlight || failedRecently) && rec.Start.After(bestStart) {
				best = Attribution{Probe: true, Request: rec.label(), RunKey: k.(string)}
				bestStart = rec.Start
			}
		}
		r.mu.Unlock()
		return true
	})
	if best.Probe && realTraffic != nil && realTraffic(best.RunKey, bestStart, at) {
		best.Ambiguous = true
	}
	return best
}

func cleanPath(p string) string {
	if strings.TrimSpace(p) == "" {
		return ""
	}
	return filepath.Clean(p)
}

// AttachServerOutput records output tied to a probe request on that run. It
// shows on the report whether the run is still going or has just ended.
func AttachServerOutput(runKey, request, kind, line string, at time.Time) {
	v, ok := runs.Load(runKey)
	if !ok {
		return
	}
	r := v.(*activeRun)
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.ledger.output) >= 100 {
		return
	}
	r.ledger.output = append(r.ledger.output, ServerOutput{Request: request, Kind: kind, At: at, Line: snippet(line, 300)})
}

// NoteUnattributed counts output during a run that could not be tied to a
// probe and was left as an incident.
func NoteUnattributed(runKey string) {
	if v, ok := runs.Load(runKey); ok {
		r := v.(*activeRun)
		r.mu.Lock()
		r.ledger.unattributed++
		r.mu.Unlock()
	}
}

// withLedger returns a copy of rep carrying the run's server output: on the
// report, and on each finding about the request that caused it. Called under
// r.mu.
func (r *activeRun) withLedger(rep *APIReport) *APIReport {
	if rep == nil {
		return nil
	}
	out := *rep
	out.Findings = append([]Finding(nil), rep.Findings...)
	out.Limits = append([]string(nil), rep.Limits...)
	out.ServerOutput = append([]ServerOutput(nil), r.ledger.output...)
	sort.Slice(out.ServerOutput, func(i, j int) bool { return out.ServerOutput[i].At.Before(out.ServerOutput[j].At) })
	for i := range out.Findings {
		f := &out.Findings[i]
		for _, so := range out.ServerOutput {
			method, path, _ := strings.Cut(so.Request, " ")
			if stripQuery(path) == f.Where && (f.Method == "" || strings.EqualFold(f.Method, method)) {
				f.ServerOutput = append(f.ServerOutput, so)
			}
		}
		f.Source = sourceRefs(f.ServerOutput)
	}
	if r.ledger.unattributed > 0 {
		out.Limits = append(out.Limits, itoa(r.ledger.unattributed)+
			" server error(s) printed during this run could not be tied to a probe request, because other traffic overlapped; they were left in the incident inbox, labelled as possibly caused by this probe.")
	}
	return &out
}
