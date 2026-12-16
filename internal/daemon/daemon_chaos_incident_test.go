package daemon

import (
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/incident"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/stretchr/testify/require"
)

// chaosHTTPEntry builds a proxied HTTP log entry. chaos marks it synthetic
// (suppressed from the inbox); watch additionally arms the swallow heuristic
// (set at injection only when the proxy panel toggle is on).
func chaosHTTPEntry(status int, chaos, watch bool) proxy.LogEntry {
	return proxy.LogEntry{
		Type: proxy.LogTypeHTTP,
		HTTP: &proxy.HTTPLogEntry{
			Method:            "GET",
			URL:               "http://app/api/x",
			StatusCode:        status,
			Chaos:             chaos,
			ChaosSwallowWatch: watch,
		},
	}
}

// TestChaosInjectedFault_SuppressedFromIncidentInbox pins the marker fix: a
// real backend 500 reaches the incident inbox, but a chaos-injected 500 (same
// status) is kept out — it is synthetic, not a bug to chase.
func TestChaosInjectedFault_SuppressedFromIncidentInbox(t *testing.T) {
	t.Parallel()
	d := NewForTest(t, DaemonConfig{})
	require.NotNil(t, d.incidentBus)
	d.addIncidentSession("sess-chaos")
	d.registerIncidentProxyOwner("px-real", "sess-chaos")

	// Control: a genuine backend 500 surfaces.
	d.fireToIncidentBus(chaosHTTPEntry(500, false, false), "px-real")
	require.Eventually(t, func() bool {
		entries, _ := d.incidentBus.QuerySession("sess-chaos", incident.QueryFilter{})
		for _, e := range entries {
			if e.Sample != nil && e.Sample.Source == incident.SourceHTTP5xx {
				return true
			}
		}
		return false
	}, 3*time.Second, 20*time.Millisecond, "real backend 500 should reach the inbox")

	// Chaos-injected 500 must NOT add any chaos-origin HTTP incident.
	d.fireToIncidentBus(chaosHTTPEntry(500, true, false), "px-chaos")
	// Give the async bus a moment, then assert the injected proxy never shows.
	time.Sleep(200 * time.Millisecond)
	entries, _ := d.incidentBus.QuerySession("sess-chaos", incident.QueryFilter{})
	for _, e := range entries {
		if e.Sample != nil && e.Sample.Ctx.ProxyID == "px-chaos" {
			t.Fatalf("chaos-injected fault leaked into incident inbox: %+v", e.Sample)
		}
	}
}

// TestSwallowHeuristic_RaisesIncidentWhenAppEatsFault drives the full enabled
// path: ApplyChaosConfig turns the detector on, an injected fault with no
// following app error is swept into a swallowed-error incident on the bus.
func TestSwallowHeuristic_RaisesIncidentWhenAppEatsFault(t *testing.T) {
	t.Parallel()
	d := NewForTest(t, DaemonConfig{})
	d.addIncidentSession("sess-swallow")
	d.registerIncidentProxyOwner("px1", "sess-swallow")
	// Use a short window so the sweeper raises the incident quickly.
	d.swallowDetector = incident.NewSwallowDetector(200 * time.Millisecond)

	// Watched injected fault, no app error follows → swallowed.
	d.fireToIncidentBus(chaosHTTPEntry(500, true, true), "px1")

	require.Eventually(t, func() bool {
		entries, _ := d.incidentBus.QuerySession("sess-swallow", incident.QueryFilter{})
		for _, e := range entries {
			if e.Sample != nil && e.Sample.Source == incident.SourceChaosSwallow {
				return true
			}
		}
		return false
	}, 3*time.Second, 20*time.Millisecond, "swallowed fault should raise a chaos_swallowed_error incident")
}

// TestSwallowHeuristic_AppErrorSuppressesIncident confirms the inverse: when an
// app-side error follows the injected fault, no swallowed-error incident fires.
func TestSwallowHeuristic_AppErrorSuppressesIncident(t *testing.T) {
	t.Parallel()
	d := NewForTest(t, DaemonConfig{})
	d.addIncidentSession("sess-handled")
	d.registerIncidentProxyOwner("px1", "sess-handled")
	d.swallowDetector = incident.NewSwallowDetector(200 * time.Millisecond)

	d.fireToIncidentBus(chaosHTTPEntry(500, true, true), "px1")
	// App reports a JS error promptly → handled.
	d.fireToIncidentBus(proxy.LogEntry{
		Type:  proxy.LogTypeError,
		Error: &proxy.FrontendError{Message: "fetch failed", URL: "http://app"},
	}, "px1")

	// Wait past the window + a sweep tick; assert no swallowed incident.
	time.Sleep(900 * time.Millisecond)
	entries, _ := d.incidentBus.QuerySession("sess-handled", incident.QueryFilter{})
	for _, e := range entries {
		if e.Sample != nil && e.Sample.Source == incident.SourceChaosSwallow {
			t.Fatalf("handled fault wrongly raised a swallowed-error incident")
		}
	}
}

// TestChaosReportedError_FixedPageIsNotANewDefect pins the reconciliation: an
// app error right after an injected fault (the page now reporting the
// failure, as a fix for a swallowed error does) is filed as
// chaos_reported_error at info, never as a fresh browser_js error — with or
// without swallow detection watching the fault.
func TestChaosReportedError_FixedPageIsNotANewDefect(t *testing.T) {
	t.Parallel()
	for _, watch := range []bool{true, false} {
		sess := "sess-reported"
		if !watch {
			sess += "-unwatched"
		}
		d := NewForTest(t, DaemonConfig{})
		d.addIncidentSession(sess)
		d.registerIncidentProxyOwner("px1", sess)
		d.swallowDetector = incident.NewSwallowDetector(2 * time.Second)

		d.fireToIncidentBus(chaosHTTPEntry(500, true, watch), "px1")
		d.fireToIncidentBus(proxy.LogEntry{
			Type:  proxy.LogTypeError,
			Error: &proxy.FrontendError{Message: "report revenue failed: HTTP 500", URL: "http://app"},
		}, "px1")

		var got *incident.IncidentEvent
		require.Eventually(t, func() bool {
			entries, _ := d.incidentBus.QuerySession(sess, incident.QueryFilter{})
			for _, e := range entries {
				if e.Sample != nil {
					got = e.Sample
					return true
				}
			}
			return false
		}, 3*time.Second, 20*time.Millisecond, "the page's report should still be recorded")
		require.Equal(t, incident.SourceChaosReported, got.Source, "watch=%v", watch)
		require.Equal(t, incident.SeverityInfo, got.Severity)
		require.Equal(t, 500, got.Ctx.ChaosStatus)
	}
}

// TestChaosReportedError_UnrelatedErrorStaysAnError is the near miss: with no
// injected fault in the window, the same error is a real browser_js error.
func TestChaosReportedError_UnrelatedErrorStaysAnError(t *testing.T) {
	t.Parallel()
	d := NewForTest(t, DaemonConfig{})
	d.addIncidentSession("sess-real")
	d.registerIncidentProxyOwner("px1", "sess-real")
	d.fireToIncidentBus(proxy.LogEntry{
		Type:  proxy.LogTypeError,
		Error: &proxy.FrontendError{Message: "report revenue failed: HTTP 500", URL: "http://app"},
	}, "px1")
	require.Eventually(t, func() bool {
		entries, _ := d.incidentBus.QuerySession("sess-real", incident.QueryFilter{})
		for _, e := range entries {
			if e.Sample != nil && e.Sample.Source == incident.SourceBrowserJS && e.Sample.Severity == incident.SeverityError {
				return true
			}
		}
		return false
	}, 3*time.Second, 20*time.Millisecond)
}

// firstSample waits for the session's first incident and returns its sample.
func firstSample(t *testing.T, d *Daemon, sess string) *incident.IncidentEvent {
	t.Helper()
	var got *incident.IncidentEvent
	require.Eventually(t, func() bool {
		entries, _ := d.incidentBus.QuerySession(sess, incident.QueryFilter{})
		for _, e := range entries {
			if e.Sample != nil {
				got = e.Sample
				return true
			}
		}
		return false
	}, 3*time.Second, 20*time.Millisecond)
	return got
}

// TestChaosReportedError_CrashAfterFaultStaysADefect pins the review finding:
// correlation with an injected fault is time-only, so an app that does not
// handle the injected 500 and then crashes must not have its crash filed as
// "the page reported the injected 500". An uncaught exception or unhandled
// rejection is never a report, whatever it says; a console.error that is a
// logged exception is not one either. A console.error report of the failure
// (the near miss) still is.
func TestChaosReportedError_CrashAfterFaultStaysADefect(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name   string
		fe     proxy.FrontendError
		source incident.Source
	}{
		{"uncaught TypeError", proxy.FrontendError{
			Message: "Uncaught TypeError: Cannot read properties of undefined (reading 'total')",
			Error:   "TypeError: Cannot read properties of undefined (reading 'total')",
			Source:  "http://app/assets/report.js", LineNo: 41, ColNo: 7, URL: "http://app",
		}, incident.SourceBrowserJS},
		{"uncaught without prefix (Firefox)", proxy.FrontendError{
			Message: "TypeError: data is undefined",
			Error:   "TypeError: data is undefined",
			Source:  "http://app/assets/report.js", LineNo: 41, URL: "http://app",
		}, incident.SourceBrowserJS},
		{"unhandled rejection naming the status", proxy.FrontendError{
			Message: "Unhandled Promise Rejection: Error: HTTP 500",
			Error:   "Error: HTTP 500", URL: "http://app",
		}, incident.SourceBrowserJS},
		{"console.error of an exception", proxy.FrontendError{
			Message: "Console Error: TypeError: Cannot read properties of undefined (reading 'total')",
			Error:   "TypeError: Cannot read properties of undefined (reading 'total')",
			Source:  "console", URL: "http://app",
		}, incident.SourceBrowserJS},
		{"console.error report (near miss)", proxy.FrontendError{
			Message: "Console Error: Could not load the revenue report",
			Error:   "Could not load the revenue report",
			Source:  "console", URL: "http://app",
		}, incident.SourceChaosReported},
		{"console.error exception naming the path (near miss)", proxy.FrontendError{
			Message: "Console Error: Error: GET /api/x failed",
			Error:   "Error: GET /api/x failed",
			Source:  "console", URL: "http://app",
		}, incident.SourceChaosReported},
	}
	for i, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			sess := "sess-crash-" + string(rune('a'+i))
			d := NewForTest(t, DaemonConfig{})
			d.addIncidentSession(sess)
			d.registerIncidentProxyOwner("px1", sess)
			d.swallowDetector = incident.NewSwallowDetector(2 * time.Second)

			d.fireToIncidentBus(chaosHTTPEntry(500, true, false), "px1")
			fe := tc.fe
			d.fireToIncidentBus(proxy.LogEntry{Type: proxy.LogTypeError, Error: &fe}, "px1")

			got := firstSample(t, d, sess)
			require.Equal(t, tc.source, got.Source)
			if tc.source == incident.SourceBrowserJS {
				require.Equal(t, incident.SeverityError, got.Severity)
			}
		})
	}
}

// chaosFeedbackEntry is the content frame's report that the page showed an
// error on screen after an injected failure (api-tracker.js chaos_feedback).
func chaosFeedbackEntry(untrusted bool) proxy.LogEntry {
	return proxy.LogEntry{
		Type:      proxy.LogTypeCustom,
		Untrusted: untrusted,
		Custom: &proxy.CustomLog{
			Level:   "info",
			Message: "chaos: the page showed error feedback for the injected 500 on /api/x: Couldn't save",
			Data:    map[string]interface{}{"chaos_feedback": true, "fault_status": float64(500), "fault_url": "/api/x"},
		},
	}
}

func swallowedOn(t *testing.T, d *Daemon, sess string) bool {
	t.Helper()
	entries, _ := d.incidentBus.QuerySession(sess, incident.QueryFilter{})
	for _, e := range entries {
		if e.Sample != nil && e.Sample.Source == incident.SourceChaosSwallow {
			return true
		}
	}
	return false
}

// An app that shows its errors on screen and logs no console error was
// reported as swallowing every injected fault. The page's on-screen error
// feedback counts as handling it.
func TestSwallowHeuristic_OnScreenFeedbackSuppressesIncident(t *testing.T) {
	t.Parallel()
	d := NewForTest(t, DaemonConfig{})
	d.addIncidentSession("sess-feedback")
	d.registerIncidentProxyOwner("px1", "sess-feedback")
	d.swallowDetector = incident.NewSwallowDetector(200 * time.Millisecond)

	d.fireToIncidentBus(chaosHTTPEntry(500, true, true), "px1")
	d.fireToIncidentBus(chaosFeedbackEntry(false), "px1")

	time.Sleep(900 * time.Millisecond)
	if swallowedOn(t, d, "sess-feedback") {
		t.Fatal("a fault the page showed on screen was raised as swallowed")
	}
}

// Feedback from an untrusted connection is that sender's claim and must not
// mask a swallowed fault.
func TestSwallowHeuristic_UntrustedFeedbackDoesNotSuppress(t *testing.T) {
	t.Parallel()
	d := NewForTest(t, DaemonConfig{})
	d.addIncidentSession("sess-fb-untrusted")
	d.registerIncidentProxyOwner("px1", "sess-fb-untrusted")
	d.swallowDetector = incident.NewSwallowDetector(200 * time.Millisecond)

	d.fireToIncidentBus(chaosHTTPEntry(500, true, true), "px1")
	d.fireToIncidentBus(chaosFeedbackEntry(true), "px1")

	require.Eventually(t, func() bool { return swallowedOn(t, d, "sess-fb-untrusted") },
		3*time.Second, 20*time.Millisecond, "untrusted feedback masked a swallowed fault")
}
