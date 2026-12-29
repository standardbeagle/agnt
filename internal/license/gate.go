package license

import (
	"errors"
	"fmt"
	"os"
	"sync"
	"time"
)

// Capability is a Pro capability key. A license payload lists the capabilities
// it grants; Check authorizes a feature only if its capability is granted and
// the license is in a serving state.
type Capability string

const (
	// CapWholeSite gates whole-site / multi-page crawling and operations
	// (vs. the free single-page tools).
	CapWholeSite Capability = "whole_site"
	// CapAnalysisReport gates generated analysis / reporting features.
	CapAnalysisReport Capability = "analysis_report"
	// CapComponentExtract gates component-library / CSS extraction from a
	// codebase.
	CapComponentExtract Capability = "component_extract"
	// CapAdvancedTesting gates the advanced testing suite.
	CapAdvancedTesting Capability = "advanced_testing"
)

// now is overridable in tests; production uses time.Now.
var now = time.Now

// Manager loads and caches the installed license, and is the single chokepoint
// Pro features consult via Check. Validation (ECDSA verify) happens once per
// version of the license file, never on the hot path.
//
// The cache follows the file. A Manager lives as long as the MCP server that
// owns it, and `agnt activate` / `agnt license deactivate` run in a different
// process: a cache loaded once kept answering "no license installed. Run
// `agnt activate`" after the user had done exactly that, and kept serving a
// deactivated or expired license until the server restarted. Each read now
// compares the stamp (three stats) with the one it loaded, reloads on a
// difference, and re-evaluates expiry against the clock.
type Manager struct {
	mu      sync.RWMutex
	loaded  bool
	status  Status
	loadErr error // unexpected I/O error from the last Load; nil on success
	stamp   diskStamp
	// early is when Check last said that the license ends soon.
	early time.Time
	// pinned marks a Manager built by NewManagerForTest: its status was
	// supplied, not read, so it never consults the disk or the clock.
	pinned bool
}

// diskStamp identifies one version of what a license is judged by: its file,
// and what the machine and its saved licenses know of revoked keys.
type diskStamp struct{ license, revocations, saved fileStamp }

// fileStamp identifies one version of a file.
type fileStamp struct {
	exists  bool
	modTime time.Time
	size    int64
}

func currentStamp() diskStamp {
	return diskStamp{license: stampOf(statePath()), revocations: stampOf(revocationsPath()), saved: stampOf(savedDir())}
}

func stampOf(path string) fileStamp {
	info, err := os.Stat(path)
	if err != nil {
		return fileStamp{}
	}
	return fileStamp{exists: true, modTime: info.ModTime(), size: info.Size()}
}

// NewManager returns an unloaded Manager. Call Load (or let Check lazy-load)
// before relying on its state.
func NewManager() *Manager { return &Manager{} }

// NewManagerForTest returns a Manager preloaded with the given Status, bypassing
// disk load and signature validation. It exists so external-package tests can
// build a Manager that grants (or denies) a capability deterministically. For
// tests only — production code must use NewManager + Load.
func NewManagerForTest(s Status) *Manager {
	m := &Manager{pinned: true}
	m.set(s, nil)
	return m
}

// Load reads, verifies, and evaluates the stored license, caching the result.
// A missing license is not an error — it yields StateMissing. A present but
// unverifiable blob yields StateInvalid (also not an error: the agent should
// see the state, not a failure). Returns an error only for unexpected I/O.
func (m *Manager) Load() error {
	// Stamp before reading: a write that lands in between leaves a stale
	// stamp, so the next read reloads rather than trusting what was read.
	// The stamp is published together with the status it was read for, so
	// two concurrent loads can never leave a newer stamp paired with an
	// older license.
	stamp := currentStamp()
	blob, err := Load()
	if err == ErrNoLicense {
		m.publish(Status{State: StateMissing}, nil, stamp)
		return nil
	}
	if err != nil {
		// Cache the failure so Status/Check can report the real problem
		// (e.g. a permission error) instead of misreading the zero-value
		// status as "no license installed".
		m.publish(Status{State: StateMissing}, err, stamp)
		return err
	}
	payload, err := Validate(blob)
	if err != nil {
		m.publish(Status{State: StateInvalid, Problem: err}, nil, stamp)
		return nil
	}
	m.publish(Evaluate(payload, now()), nil, stamp)
	return nil
}

func (m *Manager) set(s Status, loadErr error) {
	m.mu.Lock()
	m.status = s
	m.loadErr = loadErr
	m.loaded = true
	m.mu.Unlock()
}

func (m *Manager) publish(s Status, loadErr error, stamp diskStamp) {
	m.mu.Lock()
	m.status = s
	m.loadErr = loadErr
	m.stamp = stamp
	m.loaded = true
	m.mu.Unlock()
}

// Reload forces a re-read from disk (e.g. after `agnt activate`).
func (m *Manager) Reload() error {
	m.mu.Lock()
	m.loaded = false
	m.mu.Unlock()
	return m.Load()
}

// ensureCurrent brings the cache up to date: a first load, a reload when the
// license file changed since the last one, and otherwise a re-evaluation of
// the cached payload against the clock so a term that ran out while the
// process was up stops serving.
func (m *Manager) ensureCurrent() {
	m.mu.RLock()
	loaded, pinned, stamp := m.loaded, m.pinned, m.stamp
	var clock *ClockError
	// The clock may be set right, or wrong, at any time.
	again := errors.As(m.status.Problem, &clock) || m.status.Payload.fromFuture()
	// So may a file that could not be read, without a new stamp.
	again = again || m.loadErr != nil
	m.mu.RUnlock()
	if pinned {
		return
	}
	if !loaded || again || stamp != currentStamp() {
		_ = m.Load()
		return
	}
	m.mu.Lock()
	if m.status.Payload != nil {
		m.status = Evaluate(m.status.Payload, now())
	}
	m.mu.Unlock()
}

// Status returns the current license status, loading or reloading as needed
// (see ensureCurrent).
func (m *Manager) Status() Status {
	m.ensureCurrent()
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.status
}

// LoadError returns the unexpected I/O error from the last Load, if any.
// A non-nil LoadError means the cached status is a placeholder — callers
// must surface the error rather than the (misleading) missing-license state.
func (m *Manager) LoadError() error {
	m.ensureCurrent()
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.loadErr
}

// GateError is returned by Check when a Pro capability is denied. It carries
// the deciding state so callers can tailor messaging.
type GateError struct {
	Capability Capability
	State      State
	// Payload is the installed license; nil when there is none or it does not
	// verify.
	Payload *Payload
	// Problem is why an invalid license does not verify.
	Problem error
	// Saved names a license set aside on this machine that does grant the
	// capability now, as a sentence with a leading space; empty when none does.
	Saved string
}

func (e *GateError) Error() string { return e.reason() + e.Saved }

func (e *GateError) reason() string {
	pro := fmt.Sprintf("%q is a Pro feature — ", e.Capability)
	p := e.Payload
	if p == nil {
		p = &Payload{}
	}
	switch e.State {
	case StateMissing:
		return pro + "no license installed. " + GetLicense()
	case StateInvalid:
		if e.Problem == nil {
			return pro + "the installed license is invalid. Re-run `agnt activate <key>` with a valid key."
		}
		return pro + "the installed license cannot be used: " + Explain(e.Problem) + "."
	case StateExpired:
		return pro + ended(p) + ". " + Renew(p)
	default:
		// Serving state but capability not granted by this license.
		return fmt.Sprintf("%q is not included in your current license plan.%s", e.Capability, buyHint())
	}
}

// ended says that an expired license stopped working, in its own terms.
func ended(p *Payload) string {
	what := "your license"
	switch {
	case p.Trial():
		return "your free trial has ended"
	case p.SeatID != "":
		what = "your seat license"
	}
	switch days := p.graceDays(); days {
	case 0:
		return what + " has expired"
	case 1:
		return what + " expired more than a day ago"
	default:
		return fmt.Sprintf("%s expired more than %d days ago", what, days)
	}
}

// Check authorizes a Pro capability. It returns nil when the license is in a
// serving state (Valid or Grace) and grants cap; otherwise a *GateError. The
// warning, when there is one, is for the user: in the grace period on every
// call, and shortly before the end (EndsSoon) once a day. The error is still
// nil then. An unexpected license-read I/O error is returned as-is: remediating
// with `agnt activate` cannot fix a disk problem, so it must not be misreported
// as a missing license.
func (m *Manager) Check(cap Capability) (warning string, err error) {
	if loadErr := m.LoadError(); loadErr != nil {
		return "", fmt.Errorf("reading license: %w. The license was left as it is: make that file readable for you and try again", loadErr)
	}
	s := m.Status()
	if !s.State.serving() || s.Payload == nil || !s.Payload.Grants(cap) {
		gate := &GateError{Capability: cap, State: s.State, Payload: s.Payload, Problem: s.Problem}
		if !m.pinned {
			gate.Saved = savedGranting(cap)
		}
		return "", gate
	}
	if s.State == StateGrace {
		what := "license"
		if s.Payload.SeatID != "" {
			what = "seat license"
		}
		return fmt.Sprintf("%s expired; Pro features keep working for %d more day(s). %s", what, s.DaysLeft, Renew(s.Payload)), nil
	}
	return m.endsSoon(s), nil
}

// endsSoon is EndsSoon at most once a day, so that it does not come with every
// call.
func (m *Manager) endsSoon(s Status) string {
	text := EndsSoon(s)
	if text == "" {
		return ""
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	at := now()
	if since := at.Sub(m.early); !m.early.IsZero() && since >= 0 && since < earlyEvery {
		return ""
	}
	m.early = at
	return text
}

// savedGranting names the saved license that grants cap for the longest time.
func savedGranting(cap Capability) string {
	saved, err := savedLicenses()
	if err != nil {
		return "" // the refusal stands on its own
	}
	var best *Saved
	for i, s := range saved {
		if s.Status.State.serving() && s.Status.Payload.Grants(cap) &&
			(best == nil || s.Status.Payload.ServesUntil().After(best.Status.Payload.ServesUntil())) {
			best = &saved[i]
		}
	}
	if best == nil {
		return ""
	}
	p := best.Status.Payload
	return fmt.Sprintf(" A license saved on this machine works (%s, until %s): `agnt license use %s` switches to it.",
		p.Plan, p.ServesUntil().UTC().Format(time.DateOnly), best.ID)
}
