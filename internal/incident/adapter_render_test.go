package incident

import (
	"strings"
	"testing"

	"github.com/standardbeagle/agnt/internal/proxy"
)

// renderStormLog is the custom_log react-renders.js sends for a render storm.
func renderStormLog(component, hook, count string) proxy.CustomLog {
	return proxy.CustomLog{
		Level: "warn",
		URL:   "http://localhost:3000/berths",
		Message: "React render storm: <" + component + "> rendered " + count + " times in 3.0 s and goes on\n" +
			"Trigger: " + hook + " set to a new object with the same value\nNothing it shows changed, and nobody touched the page.",
		Data: map[string]any{"level": "warn", "data": map[string]any{
			"kind": "react_render_storm", "component": component,
			"trigger": map[string]any{"kind": "state", "detail": hook, "same_value": true},
		}},
	}
}

func TestFromRenderStorm(t *testing.T) {
	t.Parallel()
	ev, ok := FromRenderStorm(renderStormLog("BerthPlan", "state hook 1 (useState)", "412"), "dev", "main")
	if !ok {
		t.Fatal("a render storm gave no incident")
	}
	if ev.Source != SourceRenderStorm || ev.Severity != SeverityWarning {
		t.Errorf("got %s/%s, want render_storm/warning", ev.Source, ev.Severity)
	}
	if ev.Ctx.ProxyID != "dev" || ev.Ctx.FrameID != "main" || ev.Ctx.URL != "http://localhost:3000/berths" {
		t.Errorf("Ctx = %+v", ev.Ctx)
	}
	h := headlineForEvent(&ev, 1)
	if h.Title != "React render storm: <BerthPlan> rendered 412 times in 3.0 s and goes on" {
		t.Errorf("Title = %q", h.Title)
	}
	if !strings.HasPrefix(h.Detail, "Trigger: state hook 1 (useState)") {
		t.Errorf("Detail = %q", h.Detail)
	}
}

func TestFromRenderStorm_SameLoopIsOneIncident(t *testing.T) {
	t.Parallel()
	// Every page load has a frame of its own, named in the URL too.
	loads := 0
	fp := func(component, hook, count string) string {
		loads++
		frame := strings.Repeat("a", loads)
		c := renderStormLog(component, hook, count)
		c.URL += "?__devtool_frame=" + frame
		ev, _ := FromRenderStorm(c, "dev", frame)
		return ev.Fingerprint
	}
	first := fp("BerthPlan", "state hook 1 (useState)", "412")
	if first != fp("BerthPlan", "state hook 1 (useState)", "398") {
		t.Error("the same loop after a reload has another fingerprint")
	}
	if first == fp("TideClock", "state hook 1 (useState)", "412") {
		t.Error("two components share a fingerprint")
	}
	if first == fp("BerthPlan", "state hook 2 (useState)", "412") {
		t.Error("two triggers share a fingerprint")
	}
}

func TestFromRenderStorm_IgnoresOtherCustomLogs(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]proxy.CustomLog{
		"no data":          {Level: "warn", Message: "React render storm: <X>"},
		"production build": {Level: "info", Data: map[string]any{"data": map[string]any{"kind": "react_production_build"}}},
		"app's own log":    {Level: "error", Data: map[string]any{"data": "react_render_storm"}},
	} {
		if _, ok := FromRenderStorm(c, "dev", ""); ok || IsRenderStorm(c) {
			t.Errorf("%s became a render storm", name)
		}
	}
}
