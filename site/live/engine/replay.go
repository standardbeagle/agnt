//go:build js && wasm

package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"syscall/js"
	"time"

	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/replaytest"
)

// replays records a run through the app and plays it back. The installed agnt
// drives a headless Chrome and answers its requests over the DevTools
// protocol. A page cannot do that, so here the page half (demos/replay-tests.js)
// drives a frame, and the recording's in-page matcher answers it.
type replays struct {
	app    *app
	ps     *proxy.ProxyServer
	client *http.Client
	since  time.Time
	sc     *replaytest.Scenario
}

func startReplays(e *engine) (map[string]call, error) {
	r := &replays{app: e.app, ps: e.ps, client: e.client}
	e.replayPage = r.page
	return map[string]call{"recStart": r.start, "recStop": r.stop, "recCheck": r.check, "server": r.server}, nil
}

func (r *replays) start([]js.Value) (any, error) {
	r.since = time.Now()
	return nil, r.ps.StartReplayRecording("booking")
}

// stop answers with the scenario as `replaytest stop` would save it.
func (r *replays) stop([]js.Value) (any, error) {
	rec, err := r.ps.StopReplayRecording("booking")
	if err != nil {
		return nil, err
	}
	sc := replaytest.Assemble("booking", "http://"+appAddr, r.ps.Logger().Query(proxy.LogFilter{Since: &r.since}), rec)
	if len(sc.Steps) < 2 {
		return nil, errors.New("nothing was clicked while it recorded")
	}
	replaytest.Redact(sc, replaytest.RedactRules{})
	r.sc = sc
	b, err := json.Marshal(sc)
	return string(b), err
}

// server switches the sample app's own server off and on. Its page and
// scripts are still served: replay takes those from the front end.
func (r *replays) server(args []js.Value) (any, error) {
	r.app.down.Store(!args[0].Bool())
	return nil, nil
}

// page is the app's own page with the recording answering for its server.
func (r *replays) page(path string) (any, error) {
	if r.sc == nil {
		return nil, errors.New("nothing is recorded yet")
	}
	bundle, err := replaytest.GenerateBundle(r.sc, "")
	if err != nil {
		return nil, err
	}
	resp, err := r.client.Get("http://" + appAddr + path)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}
	html := strings.Replace(string(body), "<head>", "<head><script>"+strings.ReplaceAll(bundle, "</script", `<\/script`)+"</script>", 1)
	return map[string]any{"status": resp.StatusCode, "headers": []any{[]any{"Content-Type", contentType(".html")}}, "body": jsBytes([]byte(html))}, nil
}

// check compares the page after step i with the first good run's, which it
// keeps: {step, body HTML, keep} -> what is wrong, or "".
func (r *replays) check(args []js.Value) (any, error) {
	i := args[0].Int()
	if r.sc == nil || i < 0 || i >= len(r.sc.Steps) {
		return nil, fmt.Errorf("the recording has no step %d", i+1)
	}
	step, got := &r.sc.Steps[i], replaytest.DOMSkeleton(args[1].String())
	if len(step.DOMSkeleton) == 0 {
		if args[2].Bool() {
			step.DOMSkeleton = got
		}
		return "", nil
	}
	if d := replaytest.CompareSkeleton(step.DOMSkeleton, got); !d.OK(replaytest.DefaultDOMSimilarity) {
		return d.String(replaytest.DefaultDOMSimilarity), nil
	}
	return "", nil
}
