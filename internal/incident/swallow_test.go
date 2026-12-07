package incident

import (
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/proxy"
)

// base is a fixed clock origin; tests advance from it deterministically.
var base = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

func TestSwallowDetector_FaultWithNoAppErrorIsSwallowed(t *testing.T) {
	d := NewSwallowDetector(time.Second)
	d.RecordFault("px1", "http://app/api/x", 500, base)

	// Before the window elapses, nothing is swallowed yet.
	if evs := d.Sweep(base.Add(900 * time.Millisecond)); len(evs) != 0 {
		t.Fatalf("premature sweep emitted %d incidents, want 0", len(evs))
	}

	// After the window, the unhandled fault becomes one incident.
	evs := d.Sweep(base.Add(1100 * time.Millisecond))
	if len(evs) != 1 {
		t.Fatalf("expected 1 swallowed incident, got %d", len(evs))
	}
	ev := evs[0]
	if ev.Source != SourceChaosSwallow || ev.Severity != SeverityWarning || ev.Ctx.ProxyID != "px1" {
		t.Fatalf("incident wrong: source=%s sev=%s proxy=%s", ev.Source, ev.Severity, ev.Ctx.ProxyID)
	}

	// A swept fault is consumed — a second sweep yields nothing.
	if evs := d.Sweep(base.Add(2 * time.Second)); len(evs) != 0 {
		t.Fatalf("fault re-emitted after sweep: %d", len(evs))
	}
}

func TestSwallowDetector_AppErrorClearsFault(t *testing.T) {
	d := NewSwallowDetector(time.Second)
	d.RecordFault("px1", "http://app/api/x", 500, base)
	// App surfaced an error 300ms later — within the window → handled.
	d.RecordAppError("px1", base.Add(300*time.Millisecond))

	if evs := d.Sweep(base.Add(2 * time.Second)); len(evs) != 0 {
		t.Fatalf("handled fault still swallowed: %d incidents", len(evs))
	}
}

func TestSwallowDetector_AppErrorOnDifferentProxyDoesNotClear(t *testing.T) {
	d := NewSwallowDetector(time.Second)
	d.RecordFault("px1", "http://app/api/x", 500, base)
	// Error on a different proxy must not absolve px1.
	d.RecordAppError("px2", base.Add(200*time.Millisecond))

	if evs := d.Sweep(base.Add(1100 * time.Millisecond)); len(evs) != 1 {
		t.Fatalf("cross-proxy clear leaked: got %d incidents, want 1", len(evs))
	}
}

func TestSwallowDetector_LateAppErrorDoesNotClear(t *testing.T) {
	d := NewSwallowDetector(time.Second)
	d.RecordFault("px1", "http://app/api/x", 500, base)
	// App error arrives after the window — too late to count as handling.
	d.RecordAppError("px1", base.Add(1500*time.Millisecond))

	if evs := d.Sweep(base.Add(1600 * time.Millisecond)); len(evs) != 1 {
		t.Fatalf("late app error wrongly cleared fault: got %d, want 1", len(evs))
	}
}

func TestSwallowDetector_StormCollapsesToOneFingerprint(t *testing.T) {
	d := NewSwallowDetector(time.Second)
	for i := 0; i < 5; i++ {
		d.RecordFault("px1", "http://app/api/x", 500, base.Add(time.Duration(i)*time.Millisecond))
	}
	evs := d.Sweep(base.Add(2 * time.Second))
	if len(evs) != 5 {
		t.Fatalf("expected 5 raw incidents, got %d", len(evs))
	}
	// All share one storm fingerprint so the inbox dedupes them downstream.
	fp := evs[0].Fingerprint
	for _, ev := range evs {
		if ev.Fingerprint != fp {
			t.Fatalf("fingerprints diverged: %q vs %q", ev.Fingerprint, fp)
		}
	}
}

func TestSwallowDetector_NilSafe(t *testing.T) {
	var d *SwallowDetector
	d.RecordFault("px", "u", 500, base)   // must not panic
	d.RecordAppError("px", base)          // must not panic
	if evs := d.Sweep(base); evs != nil { // nil receiver → nil result
		t.Fatalf("nil detector swept %d", len(evs))
	}
}

func TestSwallowDetector_AppErrorReportsTheFaultItAnswered(t *testing.T) {
	d := NewSwallowDetector(time.Second)
	d.RecordFault("px1", "http://app/api/report?kind=a", 500, base)
	d.RecordFault("px1", "http://app/api/report?kind=b", 503, base.Add(100*time.Millisecond))

	f, ok := d.RecordAppError("px1", base.Add(300*time.Millisecond))
	if !ok || f.Status != 503 || f.URL != "http://app/api/report?kind=b" {
		t.Fatalf("want the newest answered fault (503 kind=b), got ok=%v %+v", ok, f)
	}
	if _, ok := d.RecordAppError("px2", base.Add(300*time.Millisecond)); ok {
		t.Fatal("an error on another proxy must not answer px1's fault")
	}
}

// An unwatched injected fault (swallow detection off) is still correlated:
// the page reporting it is expected, not a new defect.
func TestSwallowDetector_UnwatchedInjectedFaultIsCorrelated(t *testing.T) {
	d := NewSwallowDetector(time.Second)
	d.RecordInjected("px1", "http://app/api/x", 500, base)

	f, ok := d.RecordAppError("px1", base.Add(400*time.Millisecond))
	if !ok || f.Status != 500 {
		t.Fatalf("unwatched injected fault not correlated: ok=%v %+v", ok, f)
	}
	if evs := d.Sweep(base.Add(2 * time.Second)); len(evs) != 0 {
		t.Fatalf("an unwatched fault must never be swept as swallowed: %d", len(evs))
	}
	if _, ok := d.RecordAppError("px1", base.Add(1500*time.Millisecond)); ok {
		t.Fatal("an error after the window must not be attributed to the fault")
	}
}

func TestSwallowDetector_RecentFaultsAreBounded(t *testing.T) {
	d := NewSwallowDetector(time.Hour)
	for i := 0; i < maxRecentFaults*3; i++ {
		d.RecordInjected("px1", "http://app/x", 500, base.Add(time.Duration(i)*time.Millisecond))
	}
	if len(d.recent) != maxRecentFaults {
		t.Fatalf("recent list not bounded: %d", len(d.recent))
	}
}

func TestChaosReported_RefilesAsExpectedAndCollapsesPerPath(t *testing.T) {
	f := InjectedFault{URL: "http://app/api/report?kind=revenue", Status: 500, At: base}
	mk := func(msg string) IncidentEvent {
		ev := NewIncidentEvent(SourceBrowserJS, SeverityError, "Error", msg, Context{ProxyID: "px1", URL: "http://app/"}, nil)
		return ChaosReported(ev, f)
	}
	a := mk("report revenue failed: HTTP 500")
	b := mk("report orders failed: HTTP 500")
	if a.Source != SourceChaosReported || a.Severity != SeverityInfo {
		t.Fatalf("want chaos_reported_error/info, got %s/%s", a.Source, a.Severity)
	}
	if a.Fingerprint != b.Fingerprint {
		t.Fatal("two widgets reporting the same injected 500 on one path must be one incident")
	}
	if a.Ctx.ChaosStatus != 500 || a.Ctx.ChaosURL != f.URL {
		t.Fatalf("injected fault not carried: %+v", a.Ctx)
	}
	h := headlineForEvent(&a, 1)
	if h.Title != "Page reported the injected 500 on /api/report" || h.Path != "/api/report" || h.Status != 500 {
		t.Fatalf("headline: %+v", h)
	}
	if h.Detail != "Console: report revenue failed: HTTP 500" {
		t.Fatalf("detail should keep the app's own words: %q", h.Detail)
	}
	if h3 := headlineForEvent(&a, 3); h3.Title != "Page reported 3 injected 500s on /api/report" {
		t.Fatalf("count title: %q", h3.Title)
	}
}

// TestReportsInjectedFault_StatusMustBeAWholeNumber: the status counts as
// named only as a whole number, so "timed out after 15000ms" is no report of
// an injected 500; an unhandled rejection is never one, whatever it names.
func TestReportsInjectedFault_StatusMustBeAWholeNumber(t *testing.T) {
	f := InjectedFault{URL: "http://app/api/report", Status: 500}
	if ReportsInjectedFault(proxy.FrontendError{Message: "request timed out after 15000ms"}, f) {
		t.Fatal("15000 read as naming 500")
	}
	if !ReportsInjectedFault(proxy.FrontendError{Message: "report failed: HTTP 500"}, f) {
		t.Fatal("HTTP 500 not read as naming 500")
	}
	if !ReportsInjectedFault(proxy.FrontendError{Message: "could not GET /api/report"}, f) {
		t.Fatal("faulted path not read as a report")
	}
	if ReportsInjectedFault(proxy.FrontendError{Message: "Unhandled Promise Rejection: Error: HTTP 500"}, f) {
		t.Fatal("unhandled rejection downgraded")
	}
}
