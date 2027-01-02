package daemon

import (
	"strings"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/incident"
)

// typedAlertPolicy is a project's `alerts` filter for browser and HTTP errors
// typed into the input of an agent agnt started (`agnt run`, `agnt ai`,
// `agnt acp`): the enabled switches, alerts.auto-forward, and the
// transport-noise patterns. It narrows the typed message only; every incident
// stays in the inbox for get_incidents.
type typedAlertPolicy struct {
	browser, http bool
	errorsOnly    bool     // auto-forward severity "error": no 4xx
	cascade       []string // lowercased substrings of dev-server reconnect noise
}

func newTypedAlertPolicy(cfg *config.AlertsConfig) typedAlertPolicy {
	var af *config.AutoForwardConfig
	var hold *config.OutageHoldConfig
	enabled := true
	if cfg != nil {
		af, hold, enabled = cfg.AutoForward, cfg.OutageHold, cfg.IsEnabled()
	}
	enabled = enabled && af.IsEnabled()
	p := typedAlertPolicy{
		browser:    enabled && af.ShouldForwardSource("browser"),
		http:       enabled && af.ShouldForwardSource("http"),
		errorsOnly: af.GetSeverity() == "error",
	}
	for _, c := range hold.GetJSCascadePatterns() {
		if c != "" {
			p.cascade = append(p.cascade, strings.ToLower(c))
		}
	}
	return p
}

// admits reports whether ev may be typed. Sources auto-forward does not name
// (builds, process exits, diagnostics) always may.
func (p typedAlertPolicy) admits(ev *incident.IncidentEvent) bool {
	switch ev.Source {
	case incident.SourceBrowserJS, incident.SourceBrowserJSUntrusted:
		if !p.browser {
			return false
		}
		// The message only: a stack names files, and "@vite/client" in a frame
		// does not make an app error noise.
		msg, _, _ := strings.Cut(strings.ToLower(ev.Summary), "\n")
		for _, c := range p.cascade {
			if strings.Contains(msg, c) {
				return false
			}
		}
		return true
	case incident.SourceRenderStorm:
		return p.browser && !p.errorsOnly
	case incident.SourceHTTP4xx:
		return p.http && !p.errorsOnly && !isAsset404(ev)
	case incident.SourceHTTP5xx, incident.SourceHTTP5xxUntrusted:
		return p.http
	}
	return true
}

// isAsset404 reports a missing static file or a dev server's own reload route:
// recorded, but not worth interrupting anyone for.
func isAsset404(ev *incident.IncidentEvent) bool {
	first, _, _ := strings.Cut(ev.Summary, "\n")
	if !strings.HasSuffix(strings.TrimSpace(first), "→ 404") {
		return false
	}
	path := strings.ToLower(ev.Ctx.URL)
	if i := strings.IndexAny(path, "?#"); i >= 0 {
		path = path[:i]
	}
	for _, ext := range []string{".css", ".js", ".map", ".ico", ".png", ".jpg", ".svg", ".woff", ".woff2", ".ttf"} {
		if strings.HasSuffix(path, ext) {
			return true
		}
	}
	for _, part := range []string{"/@", "/__webpack", "/socket", "/hot"} {
		if strings.Contains(path, part) {
			return true
		}
	}
	return false
}

// mayTypeIncident is the incident bus's typed filter. The project is resolved
// per message, so an edited alerts block applies without a restart.
func (d *Daemon) mayTypeIncident(sessionCode string, ev *incident.IncidentEvent) bool {
	s, ok := d.sessionRegistry.Get(sessionCode)
	if !ok {
		return true // ptyInject refuses a session it cannot resolve
	}
	if v, ok := d.typedAlertPolicies.Load(normalizePath(s.ProjectPath)); ok {
		return v.(typedAlertPolicy).admits(ev)
	}
	return newTypedAlertPolicy(nil).admits(ev)
}
