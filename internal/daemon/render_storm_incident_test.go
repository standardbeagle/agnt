package daemon

import (
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/incident"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// A render storm the page reports becomes one warning in the owning session's
// inbox. The same report from an untrusted connection, and the page's other
// custom logs, become none.
func TestFireToIncidentBus_RenderStormIsAWarning(t *testing.T) {
	d := &Daemon{
		incidentBus:     incident.NewMPSCBus(nil),
		sessionRegistry: NewSessionRegistry(time.Minute),
	}
	t.Cleanup(d.incidentBus.Close)
	require.NoError(t, d.sessionRegistry.Register(&Session{
		Code: "owner", ProjectPath: "/project/a", StartedAt: time.Now(), Status: SessionStatusActive,
	}))
	d.addIncidentSession("owner")
	d.registerIncidentProxyOwner("proxy-a", "owner")

	log := func(component, kind string, untrusted bool) proxy.LogEntry {
		return proxy.LogEntry{Type: proxy.LogTypeCustom, Untrusted: untrusted, Custom: &proxy.CustomLog{
			Level: "warn", Message: "React render storm: <" + component + ">", URL: "http://localhost:3000/",
			Data: map[string]any{"data": map[string]any{"kind": kind, "component": component}},
		}}
	}
	d.fireToIncidentBus(log("Visitor", "react_render_storm", true), "proxy-a")
	d.fireToIncidentBus(log("Logged", "stock_low", false), "proxy-a")
	d.fireToIncidentBus(log("BerthPlan", "react_render_storm", false), "proxy-a")
	d.fireToIncidentBus(log("Last", "react_render_storm", false), "proxy-a")

	// The bus keeps the order, so once the last one is in, the others were seen.
	var entries []incident.InboxEntry
	require.Eventually(t, func() bool {
		entries, _ = d.incidentBus.QuerySession("owner", incident.QueryFilter{})
		for _, e := range entries {
			if e.Sample.Summary == "React render storm: <Last>" {
				return true
			}
		}
		return false
	}, 3*time.Second, 10*time.Millisecond)
	require.Len(t, entries, 2)
	for _, e := range entries {
		assert.Equal(t, incident.SourceRenderStorm, e.Sample.Source)
		assert.Equal(t, incident.SeverityWarning, e.Severity)
		assert.NotContains(t, e.Sample.Summary, "Visitor")
	}
}
