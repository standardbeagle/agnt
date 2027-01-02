//go:build chromee2e

package proxy

// React render storms in a real browser, with real React builds: the page of
// the react-loop demo, whose berth plan renders again and again until fix.json
// is applied, while its tide gauge animates, its list updates twenty times a
// second and somebody types.

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const reactLoopDemo = "../../site/screenshots/demos/react-loop"

// reactLoopPage serves the demo's page, fixed or not, through a proxy, opens it
// in Chrome and returns the browser and the page's custom logs as they arrive.
func reactLoopPage(t *testing.T, fixed bool, query string) (context.Context, <-chan CustomLog) {
	t.Helper()
	app, err := os.ReadFile(filepath.Join(reactLoopDemo, "app", "app.js"))
	require.NoError(t, err)
	if fixed {
		var fix struct{ File, From, To string }
		raw, err := os.ReadFile(filepath.Join(reactLoopDemo, "fix.json"))
		require.NoError(t, err)
		require.NoError(t, json.Unmarshal(raw, &fix))
		require.Equal(t, "app.js", fix.File)
		require.Equal(t, 1, strings.Count(string(app), fix.From), "fix.json must match app.js once")
		app = []byte(strings.Replace(string(app), fix.From, fix.To, 1))
	}
	files := http.FileServer(http.Dir(filepath.Join(reactLoopDemo, "app")))
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/app.js":
			w.Header().Set("Content-Type", "text/javascript")
			w.Write(app)
		case "/api/berths":
			time.Sleep(15 * time.Millisecond) // a quick local API
			http.ServeFile(w, r, filepath.Join(reactLoopDemo, "app", "berths.json"))
		default:
			files.ServeHTTP(w, r)
		}
	}))
	t.Cleanup(backend.Close)

	ps := startWrapProxy(t, backend)
	logs := make(chan CustomLog, 16)
	ps.Logger().SetOnLogEntry(func(e LogEntry) {
		if e.Type == LogTypeCustom && e.Custom != nil {
			select {
			case logs <- *e.Custom:
			default:
			}
		}
	})

	allocCtx, allocCancel := cdp.NewExecAllocator(context.Background(),
		append(cdp.DefaultExecAllocatorOptions[:], cdp.Flag("headless", true), cdp.Flag("no-sandbox", true), cdp.Flag("disable-gpu", true), cdp.WindowSize(1280, 800))...)
	t.Cleanup(allocCancel)
	ctx, cancel := cdp.NewContext(allocCtx)
	t.Cleanup(cancel)
	ctx, tcancel := context.WithTimeout(ctx, 60*time.Second)
	t.Cleanup(tcancel)
	require.NoError(t, cdp.Run(ctx, cdp.Navigate("http://"+ps.ListenAddr+"/"+query)))
	require.NoError(t, cdp.Run(ctx, cdp.Poll(reactLoopFrame+`.document.querySelectorAll('.berth').length === 6`, nil, cdp.WithPollingTimeout(20*time.Second))), "the page shows its berths")
	return ctx, logs
}

// reactLoopFrame is the app's own window: the proxy shows the page in a frame.
const reactLoopFrame = `document.querySelector('iframe').contentWindow`

type reactRenders struct {
	React, Reason, Version string
	Commits                int
	Storms                 []struct{ Component string }
	Components             []struct {
		Name    string
		Renders int
		Peak    int
	}
}

func readReactRenders(ctx context.Context, t *testing.T) (r reactRenders) {
	t.Helper()
	evalJSON(ctx, t, `return `+reactLoopFrame+`.__devtool_react.renders()`, &r)
	return r
}

func (r reactRenders) peak(component string) int {
	for _, c := range r.Components {
		if c.Name == component {
			return c.Peak
		}
	}
	return 0
}

func TestE2E_ReactLoop_WarnsAndNamesTheTrigger(t *testing.T) {
	skipIfNoBrowser(t)
	ctx, logs := reactLoopPage(t, false, "")

	var got CustomLog
	select {
	case got = <-logs:
	case <-time.After(30 * time.Second):
		t.Fatalf("no warning; the tracker says %+v", readReactRenders(ctx, t))
	}
	assert.Equal(t, "warn", got.Level)
	assert.Regexp(t, `^React render storm: <BerthPlan> rendered \d+ times in \d+\.\d s and goes on\nTrigger: state hook 1 \(useState\) set to a new object with the same value\n`, got.Message)
	storm, _ := got.Data["data"].(map[string]any)
	assert.Equal(t, "react_render_storm", storm["kind"])
	assert.Equal(t, "BerthPlan", storm["component"])

	r := readReactRenders(ctx, t)
	assert.Equal(t, "present", r.React)
	require.Len(t, r.Storms, 1, "the gauge and the list beside the loop are no storms: %+v", r)
}

func TestE2E_ReactLoop_FixedPageIsQuiet(t *testing.T) {
	skipIfNoBrowser(t)
	ctx, logs := reactLoopPage(t, true, "")

	// The premise: the gauge animates and the list updates for well over the
	// three seconds a storm takes to be reported, with and without typing.
	// Real time has to pass: nothing happening is what is checked.
	require.NoError(t, cdp.Run(ctx, cdp.Sleep(5*time.Second)))
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(reactLoopFrame+`.document.getElementById('find').focus()`, nil)))
	for range 12 {
		for _, key := range "gull " {
			require.NoError(t, cdp.Run(ctx, cdp.KeyEvent(string(key)), cdp.Sleep(60*time.Millisecond)))
		}
	}
	r := readReactRenders(ctx, t)
	assert.Equal(t, "present", r.React)
	assert.GreaterOrEqual(t, r.peak("TideGauge"), 30, "the animation ran")
	assert.GreaterOrEqual(t, r.peak("Approaching"), 10, "the list updated")
	assert.GreaterOrEqual(t, r.peak("HarbourDesk"), 5, "the typing reached the page")
	assert.Empty(t, r.Storms)
	select {
	case l := <-logs:
		t.Errorf("a page without a loop logged %q", l.Message)
	default:
	}
}

func TestE2E_ReactLoop_ProductionBuildSaysItCannotBeRead(t *testing.T) {
	skipIfNoBrowser(t)
	ctx, logs := reactLoopPage(t, false, "?react=production")

	select {
	case got := <-logs:
		assert.Equal(t, "info", got.Level)
		assert.Contains(t, got.Message, "production build of React")
	case <-time.After(20 * time.Second):
		t.Fatal("nothing was said about the production build")
	}
	r := readReactRenders(ctx, t)
	assert.Equal(t, "production", r.React)
	assert.Contains(t, r.Reason, "cannot tell which component")
	assert.Empty(t, r.Components)
}
