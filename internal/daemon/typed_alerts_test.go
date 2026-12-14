package daemon

import (
	"testing"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/incident"
	"github.com/standardbeagle/agnt/internal/proxy"
)

func typedHTTP(t *testing.T, url string, status int) *incident.IncidentEvent {
	t.Helper()
	ev, ok := incident.FromHTTPEntry(proxy.HTTPLogEntry{Method: "GET", URL: url, StatusCode: status}, "p")
	if !ok {
		t.Fatalf("premise broken: %s %d is no incident", url, status)
	}
	return &ev
}

func typedJS(msg string) *incident.IncidentEvent {
	ev := incident.FromFrontendError(proxy.FrontendError{Message: msg}, "p", "")
	return &ev
}

// The alerts block decides which browser and HTTP errors are typed to the AI.
// It used to act on the overlay's own copy of each error only, while the digest
// typed the same error regardless.
func TestTypedAlertPolicy(t *testing.T) {
	off := false
	af := func(a config.AutoForwardConfig) *config.AlertsConfig { return &config.AlertsConfig{AutoForward: &a} }
	js := typedJS("TypeError: x is undefined")
	viteFrame := typedJS("TypeError: x is undefined\n    at http://localhost/@vite/client:1:1")
	build := &incident.IncidentEvent{Source: incident.SourceBuildFail, Summary: "[vite] boom"}

	for name, tc := range map[string]struct {
		cfg  *config.AlertsConfig
		ev   *incident.IncidentEvent
		want bool
	}{
		"default: js error":                   {nil, js, true},
		"default: 500":                        {nil, typedHTTP(t, "/api/x", 500), true},
		"default: 4xx":                        {nil, typedHTTP(t, "/api/x", 404), true},
		"default: missing image is noise":     {nil, typedHTTP(t, "/logo.png?v=2", 404), false},
		"default: reconnect noise":            {nil, typedJS("[vite] send was called before connect"), false},
		"default: noise word in a stack only": {nil, viteFrame, true},
		"alerts off: js error":                {&config.AlertsConfig{Enabled: &off}, js, false},
		"auto-forward off: js error":          {af(config.AutoForwardConfig{Enabled: &off}), js, false},
		"auto-forward off: build still typed": {af(config.AutoForwardConfig{Enabled: &off}), build, true},
		"sources browser: 500":                {af(config.AutoForwardConfig{Sources: []string{"browser"}}), typedHTTP(t, "/api/x", 500), false},
		"sources browser: js":                 {af(config.AutoForwardConfig{Sources: []string{"browser"}}), js, true},
		"severity error: 4xx":                 {af(config.AutoForwardConfig{Severity: "error"}), typedHTTP(t, "/api/x", 422), false},
		"severity error: 500":                 {af(config.AutoForwardConfig{Severity: "error"}), typedHTTP(t, "/api/x", 500), true},
	} {
		if got := newTypedAlertPolicy(tc.cfg).admits(tc.ev); got != tc.want {
			t.Errorf("%s: admits = %v, want %v", name, got, tc.want)
		}
	}
}

// The policy follows the session's project, and goes with the project.
func TestMayTypeIncident_PerProject(t *testing.T) {
	d := &Daemon{eventHub: NewEventHub(), sessionRegistry: NewSessionRegistry(0)}
	defer func() {
		if hold := d.holdBuffer.Swap(nil); hold != nil {
			hold.Stop()
		}
	}()
	d.sessionRegistry.Register(&Session{Code: "quiet", ProjectPath: "/quiet", OverlayPath: "/q.sock"})
	d.sessionRegistry.Register(&Session{Code: "loud", ProjectPath: "/loud", OverlayPath: "/l.sock"})
	off := false
	d.ApplyAlertsConfig("/quiet", &config.AlertsConfig{AutoForward: &config.AutoForwardConfig{Enabled: &off}})
	js := typedJS("TypeError: boom")
	if d.mayTypeIncident("quiet", js) {
		t.Error("a project with auto-forward off had a browser error typed")
	}
	if !d.mayTypeIncident("loud", js) {
		t.Error("another project's alerts block silenced this one")
	}
	d.ApplyAlertsConfig("/quiet", nil)
	if !d.mayTypeIncident("quiet", js) {
		t.Error("removing the alerts block did not restore the default")
	}
}
