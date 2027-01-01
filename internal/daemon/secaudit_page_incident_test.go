package daemon

import (
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/incident"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/stretchr/testify/require"
)

func sessionHasSource(d *Daemon, session string, src incident.Source) bool {
	entries, _ := d.incidentBus.QuerySession(session, incident.QueryFilter{})
	for _, e := range entries {
		if e.Sample != nil && e.Sample.Source == src {
			return true
		}
	}
	return false
}

// The security audit's own in-page fault is never a pending swallowed fault,
// even with swallow detection watching: a fail-open app swallows exactly this
// fault, which the audit reports as its finding, so it must not also raise a
// chaos_swallowed_error incident. (TestSwallowHeuristic_RaisesIncidentWhenAppEatsFault
// is the premise: the same entry without the probe mark does raise one.)
func TestSecurityPageFault_NeverASwallowedFault(t *testing.T) {
	t.Parallel()
	d := NewForTest(t, DaemonConfig{})
	d.addIncidentSession("sess-page")
	d.registerIncidentProxyOwner("px1", "sess-page")
	d.swallowDetector = incident.NewSwallowDetector(200 * time.Millisecond)

	e := chaosHTTPEntry(503, true, true)
	e.HTTP.SecurityProbe = true
	d.fireToIncidentBus(e, "px1")

	time.Sleep(900 * time.Millisecond) // past the window and a sweep tick
	require.False(t, sessionHasSource(d, "sess-page", incident.SourceChaosSwallow),
		"the audit's own fault raised a swallowed-error incident")
}

// An error raised in the audit's frame (marked by the proxy) is no incident,
// and does not count as the app handling a real swallowed fault.
func TestSecurityPageFrame_NoIncidentAndDoesNotMaskSwallow(t *testing.T) {
	t.Parallel()
	d := NewForTest(t, DaemonConfig{})
	d.addIncidentSession("sess-frame")
	d.registerIncidentProxyOwner("px1", "sess-frame")
	d.swallowDetector = incident.NewSwallowDetector(200 * time.Millisecond)

	// A real watched fault (the user's own chaos), then the audit frame's error.
	d.fireToIncidentBus(chaosHTTPEntry(500, true, true), "px1")
	d.fireToIncidentBus(proxy.LogEntry{
		Type:  proxy.LogTypeError,
		Error: &proxy.FrontendError{Message: "TypeError: session gone", URL: "http://app", SecurityProbe: true},
	}, "px1")

	require.Eventually(t, func() bool { return sessionHasSource(d, "sess-frame", incident.SourceChaosSwallow) },
		3*time.Second, 20*time.Millisecond, "the audit frame's error masked a real swallowed fault")
	require.False(t, sessionHasSource(d, "sess-frame", incident.SourceBrowserJS),
		"the audit frame's error became a browser_js incident")
}

func TestIsSecurityProbeFrame(t *testing.T) {
	require.True(t, isSecurityProbeFrame(proxy.LogEntry{Type: proxy.LogTypeError, Error: &proxy.FrontendError{SecurityProbe: true}}))
	require.True(t, isSecurityProbeFrame(proxy.LogEntry{Type: proxy.LogTypeCustom, Custom: &proxy.CustomLog{SecurityProbe: true}}))
	require.False(t, isSecurityProbeFrame(proxy.LogEntry{Type: proxy.LogTypeError, Error: &proxy.FrontendError{}}))
	require.False(t, isSecurityProbeFrame(proxy.LogEntry{Type: proxy.LogTypeCustom, Custom: &proxy.CustomLog{}}))
	require.False(t, isSecurityProbeFrame(proxy.LogEntry{Type: proxy.LogTypeHTTP, HTTP: &proxy.HTTPLogEntry{SecurityProbe: true}}),
		"an HTTP probe entry keeps its own handling (traffic log, report), not the frame drop")
}
