package incident

import (
	"fmt"
	"sync"
	"time"
)

// SwallowDetector implements the chaos "swallowed error" heuristic: when the
// chaos engine injects an error-status fault into a proxied response and the
// application produces NO app-side error signal (a frontend JS error on the
// same proxy) within a window, the fault was silently eaten — a real defect in
// the app's error handling that the chaos run exists to surface.
//
// The detector is a pure correlation state machine driven by three calls:
//
//   - RecordFault   — an injected fault was logged (pending until proven handled)
//   - RecordAppError — an app-side error arrived; clears recent pending faults
//     on that proxy (the app surfaced something, so it did not swallow)
//   - Sweep         — pending faults older than the window with no matching app
//     error become swallowed-error incidents
//
// Time is passed in explicitly (no internal clock) so the daemon can drive it
// with a ticker and tests can drive it deterministically.
//
// Correlation is per-proxy and time-windowed, not per-URL: a frontend JS error
// rarely names the request that triggered it, so any app error within the
// window after an injected fault counts as "handled". This is a heuristic by
// construction — it trades precision for catching the silent-failure case that
// nothing else can observe.
type SwallowDetector struct {
	window time.Duration

	mu      sync.Mutex
	pending []pendingFault
	// recent holds every injected error fault of the last window, watched or
	// not, so an app error that follows one can be recognised as the page
	// reporting an injected failure (RecordAppError's result) rather than a
	// new defect. Bounded by maxRecentFaults and pruned by age.
	recent []pendingFault
}

// maxRecentFaults caps the correlation list: a fault storm keeps only the
// newest faults, which are the ones a following app error can answer.
const maxRecentFaults = 64

// InjectedFault is the chaos-injected failure an app error answered: the
// request the proxy faulted and the status it injected.
type InjectedFault struct {
	URL    string
	Status int
	At     time.Time
}

type pendingFault struct {
	proxyID string
	url     string
	status  int
	at      time.Time
}

// NewSwallowDetector returns a detector with the given correlation window. A
// non-positive window falls back to two seconds.
func NewSwallowDetector(window time.Duration) *SwallowDetector {
	if window <= 0 {
		window = 2 * time.Second
	}
	return &SwallowDetector{window: window}
}

// RecordFault registers an injected error-status fault as pending. It becomes a
// swallowed-error incident on a later Sweep unless RecordAppError clears it
// first.
func (d *SwallowDetector) RecordFault(proxyID, url string, status int, now time.Time) {
	if d == nil {
		return
	}
	d.mu.Lock()
	d.pending = append(d.pending, pendingFault{proxyID: proxyID, url: url, status: status, at: now})
	d.mu.Unlock()
}

// RecordInjected notes an injected error fault whether or not the swallow
// heuristic watches it, so RecordAppError can tell an app error that reports
// an injected failure from a new defect.
func (d *SwallowDetector) RecordInjected(proxyID, url string, status int, now time.Time) {
	if d == nil {
		return
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	d.recent = append(d.pruneRecent(now), pendingFault{proxyID: proxyID, url: url, status: status, at: now})
	if over := len(d.recent) - maxRecentFaults; over > 0 {
		d.recent = append(d.recent[:0], d.recent[over:]...)
	}
}

// pruneRecent drops correlation entries older than the window. Caller holds mu.
func (d *SwallowDetector) pruneRecent(now time.Time) []pendingFault {
	kept := d.recent[:0]
	for _, p := range d.recent {
		if now.Sub(p.at) <= d.window {
			kept = append(kept, p)
		}
	}
	return kept
}

// RecordAppError clears every pending fault on proxyID that the app error
// falls within the window of (the app surfaced something, so it did not
// swallow those). It reports the most recent injected fault on that proxy the
// error answers, watched or not: ok is true when the error came within the
// window after an injected failure, i.e. the page is reporting chaos, not
// failing on its own. Correlation is temporal, per proxy (see the type doc).
func (d *SwallowDetector) RecordAppError(proxyID string, now time.Time) (fault InjectedFault, ok bool) {
	if d == nil {
		return InjectedFault{}, false
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	answers := func(p pendingFault) bool {
		return p.proxyID == proxyID && !now.Before(p.at) && now.Sub(p.at) <= d.window
	}
	kept := d.pending[:0]
	for _, p := range d.pending {
		if answers(p) {
			if !ok || p.at.After(fault.At) {
				fault, ok = InjectedFault{URL: p.url, Status: p.status, At: p.at}, true
			}
			continue
		}
		kept = append(kept, p)
	}
	d.pending = kept
	d.recent = d.pruneRecent(now)
	for _, p := range d.recent {
		if answers(p) && (!ok || p.at.After(fault.At)) {
			fault, ok = InjectedFault{URL: p.url, Status: p.status, At: p.at}, true
		}
	}
	return fault, ok
}

// set. Faults still inside the window are retained for a future sweep.
func (d *SwallowDetector) Sweep(now time.Time) []IncidentEvent {
	if d == nil {
		return nil
	}
	d.mu.Lock()
	defer d.mu.Unlock()

	var out []IncidentEvent
	kept := d.pending[:0]
	for _, p := range d.pending {
		if now.Sub(p.at) >= d.window {
			out = append(out, swallowedIncident(p, d.window))
			continue
		}
		kept = append(kept, p)
	}
	d.pending = kept
	return out
}

// swallowedIncident builds the incident raised for a fault the app swallowed.
func swallowedIncident(p pendingFault, window time.Duration) IncidentEvent {
	msg := fmt.Sprintf(
		"chaos injected %d on %s but the app produced no error within %s — possible swallowed error / missing error handling",
		p.status, p.url, window,
	)
	ev := NewIncidentEvent(
		SourceChaosSwallow, SeverityWarning, "chaos",
		msg,
		Context{ProxyID: p.proxyID, URL: p.url},
		nil,
	)
	// Collapse repeated swallows on the same proxy into one fingerprint so a
	// burst of injected faults does not flood the inbox.
	ev.Fingerprint = computeStormFingerprint(string(SourceChaosSwallow), "swallowed", p.proxyID)
	return ev
}

// ChaosReported re-files an app error that answered an injected fault
// (RecordAppError's ok result) as the page reporting chaos: source
// SourceChaosReported, severity info. It is not a new defect, so it must not
// read as one to the agent or on the page; it is still recorded and pinged,
// because "the page now reports the failure" is the evidence that a fix for a
// swallowed error worked. The app's own message is kept in full, after a lead
// line naming the injected fault. Errors answering the same injected status on
// the same path collapse into one fingerprint, so three widgets reporting
// three injected 500s on /api/report are one incident with count 3.
func ChaosReported(ev IncidentEvent, f InjectedFault) IncidentEvent {
	appMsg := ev.Summary
	if ev.payload != nil {
		appMsg = string(ev.payload)
	}
	msg := fmt.Sprintf("page reported chaos-injected %d on %s: %s", f.Status, f.URL, appMsg)
	ctx := ev.Ctx
	ctx.ChaosURL = f.URL
	ctx.ChaosStatus = f.Status
	out := NewIncidentEvent(SourceChaosReported, SeverityInfo, "chaos", msg, ctx, nil)
	out.Fingerprint = computeStormFingerprint(string(SourceChaosReported),
		fmt.Sprintf("%d %s", f.Status, pathOnly(f.URL)), ctx.ProxyID)
	return out
}
