package incident

import "github.com/standardbeagle/agnt/internal/proxy"

// renderStormKind marks the custom_log that react-renders.js sends for a
// render storm.
const renderStormKind = "react_render_storm"

// renderStormData returns the page's record of a render storm, or nil when c
// is any other custom log. custom_log nests the sender's data under "data".
func renderStormData(c proxy.CustomLog) map[string]any {
	d, _ := c.Data["data"].(map[string]any)
	if kind, _ := d["kind"].(string); kind != renderStormKind {
		return nil
	}
	return d
}

// IsRenderStorm reports whether c is a render storm, which FromRenderStorm
// turns into an incident.
func IsRenderStorm(c proxy.CustomLog) bool { return renderStormData(c) != nil }

// FromRenderStorm converts a React render storm the page reported into a
// warning. Every other custom log has no incident (returns zero, false).
//
// The message is the page's: what rendered how often, then what triggers it.
// The counts, the frame and the frame's id in the URL differ from one page load
// to the next, so the fingerprint is made of the component, its trigger and the
// page's path: the same loop after a reload is the same incident.
func FromRenderStorm(c proxy.CustomLog, proxyID, frameID string) (IncidentEvent, bool) {
	d := renderStormData(c)
	if d == nil {
		return IncidentEvent{}, false
	}
	component, _ := d["component"].(string)
	trigger, _ := d["trigger"].(map[string]any)
	kind, _ := trigger["kind"].(string)
	detail, _ := trigger["detail"].(string)

	ev := NewIncidentEvent(SourceRenderStorm, SeverityWarning, "render_storm", c.Message,
		Context{ProxyID: proxyID, URL: c.URL, FrameID: frameID}, nil)
	ev.Fingerprint = computeFingerprint(string(SourceRenderStorm), component, kind+" "+detail,
		fingerprintLocation(Context{ProxyID: proxyID, URL: pathOnly(c.URL)}))
	return ev, true
}
