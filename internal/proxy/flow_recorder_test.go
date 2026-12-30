package proxy

import (
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// newFlowTestProxy builds an unstarted proxy in front of a backend that
// answers /page with HTML, /big with an oversize JSON body, /logo.png with an
// image, and everything else with a small JSON body.
func newFlowTestProxy(t *testing.T) *ProxyServer {
	t.Helper()
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/page":
			w.Header().Set("Content-Type", "text/html")
			_, _ = io.WriteString(w, "<html><head></head><body>hi</body></html>")
		case "/big":
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `"`+strings.Repeat("x", FlowMaxBody+10)+`"`)
		case "/logo.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write([]byte{0x89, 'P', 'N', 'G'})
		default:
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"ok":true}`)
		}
	}))
	t.Cleanup(backend.Close)
	return newFlowProxyTo(t, backend)
}

// newFlowProxyTo builds an unstarted proxy in front of backend.
func newFlowProxyTo(t *testing.T, backend *httptest.Server) *ProxyServer {
	t.Helper()
	ps, err := NewProxyServer(ProxyConfig{ID: "flow", TargetURL: backend.URL, ListenPort: 0})
	if err != nil {
		t.Fatalf("NewProxyServer: %v", err)
	}
	t.Cleanup(func() {
		ps.StopChaos()
		ps.pageTracker.Stop()
	})
	return ps
}

func flowReq(ps *ProxyServer, path, dest, referer string) {
	req := httptest.NewRequest(http.MethodGet, path, nil)
	if dest != "-" {
		req.Header.Set("Sec-Fetch-Dest", dest)
	}
	if referer != "" {
		req.Header.Set("Referer", referer)
	}
	ps.handleProxy(httptest.NewRecorder(), req)
}

func TestFlowRecorder_Classification(t *testing.T) {
	ps := newFlowTestProxy(t)
	flowReq(ps, "/api/before", "empty", "") // before start: not recorded
	if err := ps.StartFlow("checkout"); err != nil {
		t.Fatal(err)
	}
	flowReq(ps, "/page", "iframe", "")
	flowReq(ps, "/api/items", "empty", "http://127.0.0.1:9/page?x=1")
	flowReq(ps, "/app.js", "script", "http://127.0.0.1:9/page")
	flowReq(ps, "/logo.png", "image", "http://127.0.0.1:9/page")
	flowReq(ps, "/__devtool/metrics", "empty", "")
	flowReq(ps, "/api/curl", "-", "") // no Fetch Metadata, JSON response: a call
	flowReq(ps, "/page", "-", "")     // no Fetch Metadata, HTML: not a call
	rec, err := ps.StopFlow()
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, c := range rec.Calls {
		got = append(got, c.Kind+" "+c.URL+" page="+c.Page+" body="+c.Body)
	}
	want := []string{
		"navigation /page page=/page body=",
		`call /api/items page=/page?x=1 body={"ok":true}`,
		`call /api/curl page= body={"ok":true}`,
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("calls:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	flowReq(ps, "/api/after", "empty", "")
	if ps.FlowStatus() != nil {
		t.Fatal("recording still running after stop")
	}
}

func TestFlowRecorder_OneAtATimeAndStopWithoutStart(t *testing.T) {
	ps := newFlowTestProxy(t)
	if _, err := ps.StopFlow(); !errors.Is(err, ErrNoFlow) {
		t.Fatalf("stop without start: %v", err)
	}
	if err := ps.StartFlow("a"); err != nil {
		t.Fatal(err)
	}
	err := ps.StartFlow("b")
	if !errors.Is(err, ErrFlowActive) || !strings.Contains(err.Error(), `"a"`) {
		t.Fatalf("second start: %v", err)
	}
}

func TestFlowRecorder_BodyCapIsCounted(t *testing.T) {
	ps := newFlowTestProxy(t)
	_ = ps.StartFlow("big")
	flowReq(ps, "/big", "empty", "")
	rec, _ := ps.StopFlow()
	if len(rec.Calls) != 1 || !rec.Calls[0].BodyTruncated || rec.BodiesCut != 1 {
		t.Fatalf("got %+v cut=%d", rec.Calls, rec.BodiesCut)
	}
	if len(rec.Calls[0].Body) != FlowMaxBody || rec.Calls[0].Size != int64(FlowMaxBody+12) {
		t.Fatalf("body %d size %d", len(rec.Calls[0].Body), rec.Calls[0].Size)
	}
}

func TestFlowRecorder_BudgetsAreCounted(t *testing.T) {
	fr := &FlowRecorder{}
	big := strings.Repeat("y", FlowMaxTotalBody/2+1)
	fr.add(FlowCall{Kind: FlowKindCall, Body: big})
	fr.add(FlowCall{Kind: FlowKindCall, Body: big}) // over the total budget
	if fr.rec.BodiesDropped != 1 || !fr.rec.Calls[1].BodyDropped || fr.rec.Calls[1].Body != "" {
		t.Fatalf("budget: dropped=%d %+v", fr.rec.BodiesDropped, fr.rec.Calls[1].BodyDropped)
	}
	for i := len(fr.rec.Calls); i < FlowMaxCalls; i++ {
		fr.add(FlowCall{Kind: FlowKindCall})
	}
	fr.add(FlowCall{Kind: FlowKindCall})
	if len(fr.rec.Calls) != FlowMaxCalls || fr.rec.CallsDropped != 1 {
		t.Fatalf("calls=%d dropped=%d", len(fr.rec.Calls), fr.rec.CallsDropped)
	}
}

func TestFlowPage(t *testing.T) {
	for in, want := range map[string]string{
		"":                           "",
		"http://127.0.0.1:5/a/b?q=1": "/a/b?q=1",
		"http://127.0.0.1:5":         "/",
		"/already/relative":          "/already/relative",
	} {
		if got := flowPage(in); got != want {
			t.Errorf("flowPage(%q) = %q, want %q", in, got, want)
		}
	}
}
