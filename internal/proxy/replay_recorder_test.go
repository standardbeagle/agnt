package proxy

import (
	"bytes"
	"compress/gzip"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/andybalholm/brotli"
)

func gz(s string) []byte {
	var b bytes.Buffer
	w := gzip.NewWriter(&b)
	_, _ = io.WriteString(w, s)
	_ = w.Close()
	return b.Bytes()
}

func br(s string) []byte {
	var b bytes.Buffer
	w := brotli.NewWriter(&b)
	_, _ = io.WriteString(w, s)
	_ = w.Close()
	return b.Bytes()
}

const replayDoc = `<!DOCTYPE html><html><head><title>App</title></head><body><a href="http://TARGET/next">next</a></body></html>`

// newReplayTestProxy builds an unstarted proxy in front of a backend that
// answers like a Next.js app: gzip JSON, brotli RSC, gzip HTML documents,
// static chunks, and a response in a coding nobody decodes.
func newReplayTestProxy(t *testing.T) (*ProxyServer, *atomic.Value) {
	t.Helper()
	var lastIfNoneMatch atomic.Value
	lastIfNoneMatch.Store("")
	var backend *httptest.Server
	backend = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		lastIfNoneMatch.Store(r.Header.Get("If-None-Match"))
		switch {
		case r.URL.Path == "/page":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Content-Encoding", "gzip")
			w.Header().Set("Content-Security-Policy", "default-src 'self'; worker-src 'self'")
			_, _ = w.Write(gz(strings.ReplaceAll(replayDoc, "TARGET", r.Host)))
		case r.URL.Path == "/api/items":
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Content-Encoding", "gzip")
			_, _ = w.Write(gz(`{"items":[1,2,3]}`))
		case r.Header.Get("RSC") == "1":
			w.Header().Set("Content-Type", "text/x-component")
			w.Header().Set("Content-Encoding", "br")
			_, _ = w.Write(br(`0:["$","div",null,{"children":"rsc"}]`))
		case r.URL.Path == "/api/compress":
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Content-Encoding", "compress")
			_, _ = w.Write([]byte{0x1f, 0x9d, 0x90})
		case r.URL.Path == "/api/corrupt":
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Content-Encoding", "gzip")
			_, _ = w.Write([]byte("not gzip at all"))
		case r.URL.Path == "/api/slow":
			// Answers 200 ms after it is asked, and says when it was asked.
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("X-Asked-At", time.Now().Format(time.RFC3339Nano))
			time.Sleep(200 * time.Millisecond)
			_, _ = io.WriteString(w, `{"slow":true}`)
		case r.URL.Path == "/api/login" && r.Method == http.MethodPost:
			body, _ := io.ReadAll(r.Body)
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"ok":true,"echo":"`+string(body)+`"}`)
		case strings.HasPrefix(r.URL.Path, "/_next/static/"), strings.HasSuffix(r.URL.Path, ".css"):
			w.Header().Set("Content-Type", "application/javascript")
			w.Header().Set("Content-Encoding", "gzip")
			_, _ = w.Write(gz("console.log(1)"))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(backend.Close)
	ps, err := NewProxyServer(ProxyConfig{ID: "replay", TargetURL: backend.URL, ListenPort: 0})
	if err != nil {
		t.Fatalf("NewProxyServer: %v", err)
	}
	t.Cleanup(func() {
		ps.StopChaos()
		ps.pageTracker.Stop()
	})
	return ps, &lastIfNoneMatch
}

func replayReq(ps *ProxyServer, method, target, dest string, hdr map[string]string, body string) *httptest.ResponseRecorder {
	var rd io.Reader
	if body != "" {
		rd = strings.NewReader(body)
	}
	req := httptest.NewRequest(method, target, rd)
	req.Host = "localhost:3858"
	if dest != "-" {
		req.Header.Set("Sec-Fetch-Dest", dest)
	}
	req.Header.Set("Accept-Encoding", "gzip, br")
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	ps.handleProxy(w, req)
	return w
}

func TestReplayRecorder_KeepsWholeDecodedDocumentsAndData(t *testing.T) {
	ps, lastINM := newReplayTestProxy(t)
	if err := ps.StartReplayRecording("story"); err != nil {
		t.Fatal(err)
	}
	// A top-level navigation is answered with the chrome shell; the content
	// frame then fetches the real page with the frame marker.
	replayReq(ps, "GET", "/page?x=1", "document", map[string]string{"Sec-Fetch-Mode": "navigate", "Upgrade-Insecure-Requests": "1"}, "")
	replayReq(ps, "GET", "/page?x=1&__devtool_frame=ab12cd34", "iframe", map[string]string{"If-None-Match": `"v1"`}, "")
	if got := lastINM.Load().(string); got != "" {
		t.Errorf("a conditional header reached the upstream during recording (%q): a 304 has no body to replay", got)
	}
	replayReq(ps, "GET", "/api/items", "empty", nil, "")
	replayReq(ps, "GET", "/build?_rsc=1x2y", "empty", map[string]string{"RSC": "1"}, "")
	replayReq(ps, "GET", "/_next/static/chunks/app.js", "script", nil, "")
	replayReq(ps, "GET", "/_next/static/chunks/lazy.js", "empty", nil, "")
	replayReq(ps, "GET", "/theme.css", "style", nil, "")
	replayReq(ps, "POST", "/api/login", "empty", map[string]string{"Content-Type": "application/x-www-form-urlencoded"}, "csrfToken=abc&email=a%40b.c")
	replayReq(ps, "GET", "/__devtool/inject.js", "script", nil, "")

	rec, err := ps.StopReplayRecording()
	if err != nil {
		t.Fatal(err)
	}
	byURL := map[string]ReplayCall{}
	var urls []string
	for _, c := range rec.Calls {
		byURL[c.URL] = c
		urls = append(urls, c.Kind+" "+c.URL)
	}
	if len(rec.Calls) != 4 {
		t.Fatalf("want the content-frame document, the JSON, the RSC payload and the POST; got:\n%s", strings.Join(urls, "\n"))
	}
	if rec.StaticSkipped != 3 {
		t.Errorf("static assets skipped: got %d, want 3 (two chunks and a stylesheet)", rec.StaticSkipped)
	}

	doc, ok := byURL["/page?x=1"]
	if !ok {
		t.Fatalf("the document is recorded under its URL without the frame marker: %v", urls)
	}
	if doc.Kind != ReplayKindDocument || doc.Undecodable != "" || doc.BodyBase64 {
		t.Fatalf("document: %+v", doc)
	}
	if strings.Contains(doc.Body, "__devtool") || !strings.HasPrefix(doc.Body, "<!DOCTYPE html>") {
		t.Errorf("the recorded document is not the upstream's own (agnt's runtime or shell leaked in): %.200s", doc.Body)
	}
	if doc.Headers["Content-Encoding"] != "" || doc.Headers["Content-Length"] != "" {
		t.Errorf("a decoded body keeps no Content-Encoding/Length: %v", doc.Headers)
	}
	if doc.Headers["Content-Security-Policy"] == "" {
		t.Errorf("the upstream's own headers are kept: %v", doc.Headers)
	}

	data := byURL["/api/items"]
	if data.Kind != ReplayKindData || data.Body != `{"items":[1,2,3]}` {
		t.Errorf("gzip JSON is stored decoded, never as a placeholder: %+v", data)
	}
	rsc := byURL["/build?_rsc=1x2y"]
	if rsc.Kind != ReplayKindData || rsc.Body != `0:["$","div",null,{"children":"rsc"}]` {
		t.Errorf("brotli RSC payload is data, decoded: %+v", rsc)
	}
	login := byURL["/api/login"]
	if login.RequestBody != "csrfToken=abc&email=a%40b.c" || login.RequestContentType != "application/x-www-form-urlencoded" {
		t.Errorf("the request body is kept for matching: %+v", login)
	}
	if len(rec.ProxyOrigins) != 1 || rec.ProxyOrigins[0] != "http://localhost:3858" {
		t.Errorf("proxy origins: %v", rec.ProxyOrigins)
	}
}

func TestReplayStopLeavesOtherRecordingIntact(t *testing.T) {
	ps, _ := newReplayTestProxy(t)
	if err := ps.StartReplayRecording("b"); err != nil {
		t.Fatal(err)
	}
	if _, err := ps.StopReplayRecording("a"); err == nil {
		t.Fatal("stopping a consumed b")
	}
	if rec, err := ps.StopReplayRecording("b"); err != nil || rec.Name != "b" {
		t.Fatalf("b was lost: %+v, %v", rec, err)
	}
}

func TestReplayStopCountsUnfinishedRequests(t *testing.T) {
	ps, _ := newReplayTestProxy(t)
	if err := ps.StartReplayRecording("slow"); err != nil {
		t.Fatal(err)
	}
	ps.replayCaptureFor(httptest.NewRequest("GET", "/api/slow", nil), nil)
	replayReq(ps, "GET", "/api/fast", "empty", nil, "")
	rec, err := ps.StopReplayRecording()
	if err != nil || rec.InFlight != 1 || len(rec.Calls) != 1 {
		t.Fatalf("want one unfinished and one recorded request, got %+v, %v", rec, err)
	}
}

// A call's Time is when the proxy received the request, before the upstream
// was even asked, not when the answer ended: replaytest credits a request to
// the step the page made it in, and a slow answer must not move it into the
// next step.
func TestReplayRecorder_CallTimeIsWhenTheRequestArrived(t *testing.T) {
	ps, _ := newReplayTestProxy(t)
	if err := ps.StartReplayRecording("slow"); err != nil {
		t.Fatal(err)
	}
	replayReq(ps, "GET", "/api/slow", "empty", nil, "")
	done := time.Now()
	rec, err := ps.StopReplayRecording()
	if err != nil {
		t.Fatal(err)
	}
	if len(rec.Calls) != 1 {
		t.Fatalf("calls = %d, want 1", len(rec.Calls))
	}
	c := rec.Calls[0]
	asked, err := time.Parse(time.RFC3339Nano, c.Headers["X-Asked-At"])
	if err != nil {
		t.Fatalf("upstream's asked-at header: %v", err)
	}
	if c.Time.IsZero() || c.Time.After(asked) {
		t.Errorf("call time %v is after the upstream was asked (%v): it is the answer's end, not the request's arrival", c.Time.Format(time.StampMicro), asked.Format(time.StampMicro))
	}
	if !c.Time.Before(done) {
		t.Errorf("call time %v is not before the request returned (%v)", c.Time, done)
	}
}

func TestReplayRecorder_UndecodableBodyIsMarkedNotFaked(t *testing.T) {
	ps, _ := newReplayTestProxy(t)
	_ = ps.StartReplayRecording("bad")
	replayReq(ps, "GET", "/api/compress", "empty", nil, "")
	replayReq(ps, "GET", "/api/corrupt", "empty", nil, "")
	rec, _ := ps.StopReplayRecording()
	if len(rec.Calls) != 2 {
		t.Fatalf("calls: %+v", rec.Calls)
	}
	for _, c := range rec.Calls {
		if c.Undecodable == "" || c.Body != "" {
			t.Errorf("%s: an undecodable body is marked and empty, got %+v", c.URL, c)
		}
		if strings.Contains(c.Body, "not captured") {
			t.Errorf("%s: placeholder stored as a body", c.URL)
		}
	}
}

func TestReplayRecorder_BodyCapIsCountedAndNotRecordingIsSilent(t *testing.T) {
	ps, _ := newReplayTestProxy(t)
	replayReq(ps, "GET", "/api/items", "empty", nil, "") // before start
	if _, err := ps.StopReplayRecording(); !errors.Is(err, ErrNoReplay) {
		t.Fatalf("stop without start: %v", err)
	}
	if err := ps.StartReplayRecording("a"); err != nil {
		t.Fatal(err)
	}
	if err := ps.StartReplayRecording("b"); !errors.Is(err, ErrReplayActive) {
		t.Fatalf("second start: %v", err)
	}
	rr := ps.replay.Load()
	rr.add(ReplayCall{Body: strings.Repeat("x", ReplayMaxTotalBody)}, "")
	rr.add(ReplayCall{Body: "over budget"}, "")
	rec, _ := ps.StopReplayRecording()
	if rec.BodiesDropped != 1 || rec.Calls[1].Undecodable == "" || rec.Calls[1].Body != "" {
		t.Fatalf("a body over the budget is dropped and marked: %+v", rec.Calls[1])
	}
}

func TestClassifyReplayCall(t *testing.T) {
	cases := []struct {
		path, dest, rsc, ct, want string
	}{
		{"/page", "document", "", "", ReplayKindDocument},
		{"/page", "iframe", "", "", ReplayKindDocument},
		{"/api/x", "empty", "", "", ReplayKindData},
		{"/build?_rsc=1", "empty", "1", "", ReplayKindData},
		{"/build", "", "", "text/x-component", ReplayKindData},
		{"/_next/static/chunks/a.js", "script", "", "", ReplayKindStatic},
		{"/_next/static/chunks/a.js", "empty", "", "", ReplayKindStatic},
		{"/logo.png", "image", "", "", ReplayKindStatic},
		{"/font.woff2", "font", "", "", ReplayKindStatic},
		{"/api/x", "", "", "application/json", ReplayKindData},
		{"/page", "", "", "text/html", ReplayKindDocument},
		{"/__devtool/inject.js", "script", "", "", ""},
	}
	for _, c := range cases {
		h := map[string]string{}
		if c.dest != "" {
			h["Sec-Fetch-Dest"] = c.dest
		}
		if c.rsc != "" {
			h["Rsc"] = c.rsc
		}
		if got := ClassifyReplayCall(c.path, h, c.ct); got != c.want {
			t.Errorf("%s dest=%q rsc=%q ct=%q: got %q want %q", c.path, c.dest, c.rsc, c.ct, got, c.want)
		}
	}
}
