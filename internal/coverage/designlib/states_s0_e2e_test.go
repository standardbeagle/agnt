//go:build chromee2e

package designlib

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

type s0Params map[string]any

type s0Event struct {
	Method, SessionID string
	Params            json.RawMessage
}

type s0Error struct {
	Code    int
	Message string
}

func (e *s0Error) Error() string { return fmt.Sprintf("CDP %d: %s", e.Code, e.Message) }

type s0Message struct {
	s0Event
	ID     int
	Result json.RawMessage
	Error  *s0Error
}

type cdpConn struct {
	t       *testing.T
	ctx     context.Context
	ws      *websocket.Conn
	writeMu sync.Mutex
	mu      sync.Mutex
	next    int
	pending map[int]chan s0Message
	subs    []chan s0Event
	done    chan struct{}
	err     error
}

func (c *cdpConn) Events() <-chan s0Event {
	c.mu.Lock()
	defer c.mu.Unlock()
	ch := make(chan s0Event, 1024)
	c.subs = append(c.subs, ch)
	return ch
}

func (c *cdpConn) read() {
	defer close(c.done)
	for {
		var m s0Message
		if err := c.ws.ReadJSON(&m); err != nil {
			c.err = err
			return
		}
		c.mu.Lock()
		if m.ID != 0 {
			if ch := c.pending[m.ID]; ch != nil {
				ch <- m
				delete(c.pending, m.ID)
			}
		} else {
			for _, ch := range c.subs {
				// A subscriber that stopped reading (an earlier nav) must not
				// stall or kill the reader: its events are dropped.
				select {
				case ch <- m.s0Event:
				default:
				}
			}
		}
		c.mu.Unlock()
	}
}

func (c *cdpConn) Call(ctx context.Context, sessionID, method string, params any) (json.RawMessage, error) {
	ch := make(chan s0Message, 1)
	c.mu.Lock()
	c.next++
	id := c.next
	c.pending[id] = ch
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		delete(c.pending, id)
		c.mu.Unlock()
	}()
	req := s0Params{"id": id, "method": method}
	if sessionID != "" {
		req["sessionId"] = sessionID
	}
	if params != nil {
		req["params"] = params
	}
	c.writeMu.Lock()
	deadline, _ := ctx.Deadline()
	c.ws.SetWriteDeadline(deadline)
	err := c.ws.WriteJSON(req)
	c.writeMu.Unlock()
	if err != nil {
		return nil, err
	}
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-c.done:
		return nil, c.err
	case m := <-ch:
		if m.Error != nil {
			return nil, m.Error
		}
		return m.Result, nil
	}
}

func s0Browser(t *testing.T, extra ...string) *cdpConn {
	t.Helper()
	if os.Getenv("SKIP_BROWSER_TESTS") != "" {
		t.Skip("SKIP_BROWSER_TESTS set")
	}
	var bin string
	for _, name := range []string{"google-chrome", "google-chrome-stable", "chromium", "chromium-browser"} {
		if path, err := exec.LookPath(name); err == nil {
			bin = path
			break
		}
	}
	if bin == "" {
		t.Skip("Chrome unavailable")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 60*time.Second)
	t.Cleanup(cancel)
	dir, err := os.MkdirTemp("", "agnt-s0-*")
	s0Check(t, err)
	t.Cleanup(func() { _ = os.RemoveAll(dir) }) // Chrome may still be writing as it exits
	args := []string{"--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + dir,
		"--no-first-run", "--no-default-browser-check", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1"}
	if os.Getenv("AGNT_CHROME_NO_SANDBOX") == "1" {
		args = append(args, "--no-sandbox")
	}
	args = append(args, extra...)
	cmd := exec.Command(bin, args...)
	s0Check(t, cmd.Start())
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
	})
	until, stop := context.WithTimeout(ctx, 15*time.Second)
	defer stop()
	for {
		data, _ := os.ReadFile(filepath.Join(dir, "DevToolsActivePort"))
		lines := strings.Fields(string(data))
		if len(lines) >= 2 {
			ws, resp, err := websocket.DefaultDialer.DialContext(until, "ws://127.0.0.1:"+lines[0]+lines[1], nil)
			if resp != nil {
				resp.Body.Close()
			}
			s0Check(t, err)
			c := &cdpConn{t: t, ctx: ctx, ws: ws, pending: make(map[int]chan s0Message), done: make(chan struct{})}
			go c.read()
			t.Cleanup(func() {
				ws.Close()
				<-c.done
			})
			return c
		}
		select {
		case <-until.Done():
			t.Fatal("Chrome did not publish DevToolsActivePort")
		case <-time.After(50 * time.Millisecond):
		}
	}
}

func s0Check(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func s0Decode[T any](t *testing.T, data json.RawMessage) T {
	t.Helper()
	var v T
	s0Check(t, json.Unmarshal(data, &v))
	return v
}

func s0JSON(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return string(b)
}

var s0RecordMu sync.Mutex

// s0Expected is what S0 found on 2026-12-17 (headless Chrome, spec §10 S0
// table). A probe that comes out differently fails: the browser changed, and
// the spec's S0 table and the design that depends on it must be revisited.
var s0Expected = map[string]bool{
	"TestS0_ContextDisposal":         true,
	"TestS0_SealBlocksAllTargets":    true,
	"TestS0_OfflineVsOpenSocket":     false, // an open WebSocket and EventSource keep working while offline
	"TestS0_KeyboardFocusPair":       true,
	"TestS0_AXFocusable":             false, // AX focusable includes tabindex=-1, which Tab never reaches
	"TestS0_ForcedVsNativeState":     true,
	"TestS0_MatchMediaReadback":      true, // hover and pointer only through the launch flag and touch emulation
	"TestS0_ContainerMatchConfirmed": true,
	"TestS0_ReplaceSyncCrossOrigin":  true,
	"TestS0_NestingResolution":       true,
	"TestS0_TailwindV4Compiled":      true, // with the mouse launch flag
	"TestS0_ShadowMutationsSeen":     true,
	"TestS0_TransitionFrozen":        true,
}

func s0Record(t *testing.T, name string, supported bool, detail string) {
	t.Helper()
	s0RecordMu.Lock()
	defer s0RecordMu.Unlock()
	t.Logf("S0 %s supported=%v %s", name, supported, detail)
	if want, ok := s0Expected[name]; !ok || want != supported {
		t.Errorf("S0 capability changed: %s supported=%v, the spec's S0 table records %v; revisit docs/design/2026-12-17-css-state-graph.md", name, supported, want)
	}
	if path := os.Getenv("S0_RESULTS"); path != "" {
		f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0600)
		s0Check(t, err)
		err = json.NewEncoder(f).Encode(s0Params{"test": name, "supported": supported, "detail": detail})
		closeErr := f.Close()
		s0Check(t, err)
		s0Check(t, closeErr)
	}
}

type s0Page struct {
	*cdpConn
	session string
	root    int
}

func (p s0Page) call(method string, params any) json.RawMessage {
	p.t.Helper()
	data, err := p.Call(p.ctx, p.session, method, params)
	if err != nil {
		p.t.Fatalf("%s: %v", method, err)
	}
	return data
}

func newContextPage(ctx context.Context, c *cdpConn) (browserContextID, targetID, sessionID string) {
	type result struct{ BrowserContextID, TargetID, SessionID string }
	call := func(method string, params any) result {
		data, err := c.Call(ctx, "", method, params)
		s0Check(c.t, err)
		return s0Decode[result](c.t, data)
	}
	browserContextID = call("Target.createBrowserContext", nil).BrowserContextID
	targetID = call("Target.createTarget", s0Params{"url": "about:blank", "browserContextId": browserContextID}).TargetID
	sessionID = call("Target.attachToTarget", s0Params{"targetId": targetID, "flatten": true}).SessionID
	return
}

func (c *cdpConn) disposeContext(id string) {
	s0Page{cdpConn: c}.call("Target.disposeBrowserContext", s0Params{"browserContextId": id})
}

func (p *s0Page) nav(url string) {
	p.root = 0
	p.call("Page.enable", nil)
	events := p.Events()
	r := s0Decode[struct{ ErrorText string }](p.t, p.call("Page.navigate", s0Params{"url": url}))
	if r.ErrorText != "" {
		p.t.Fatal(r.ErrorText)
	}
	ctx, cancel := context.WithTimeout(p.ctx, 15*time.Second)
	defer cancel()
	for {
		select {
		case e := <-events:
			if e.SessionID == p.session && e.Method == "Page.loadEventFired" {
				return
			}
		case <-p.done:
			p.t.Fatal(p.err)
		case <-ctx.Done():
			p.t.Fatal("page load timeout", url)
		}
	}
}

func (p s0Page) eval(expr string) (json.RawMessage, error) {
	data, err := p.Call(p.ctx, p.session, "Runtime.evaluate", s0Params{"expression": expr, "returnByValue": true, "awaitPromise": true})
	if err != nil {
		return nil, err
	}
	r := s0Decode[struct {
		Result           struct{ Value json.RawMessage }
		ExceptionDetails json.RawMessage
	}](p.t, data)
	if r.ExceptionDetails != nil {
		return nil, fmt.Errorf("JS exception: %s", r.ExceptionDetails)
	}
	return r.Result.Value, nil
}

func (p s0Page) js(expr string) json.RawMessage {
	p.t.Helper()
	data, err := p.eval(expr)
	s0Check(p.t, err)
	return data
}

func (p s0Page) waitEval(expr string, timeout time.Duration) {
	until := time.Now().Add(timeout)
	for string(p.js(expr)) != "true" {
		if time.Now().After(until) {
			p.t.Fatal("timeout waiting for", expr)
		}
		time.Sleep(25 * time.Millisecond)
	}
}

func s0Serve(t *testing.T, handler http.Handler) string {
	s := httptest.NewServer(handler)
	t.Cleanup(s.Close)
	return s.URL
}

// s0HoverFine launches Chrome as if it had a mouse: headless Chrome otherwise
// reports (hover: none) and (pointer: none) for every page.
var s0HoverFine = []string{"--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4"}

func s0Load(t *testing.T, handler http.Handler, extra ...string) s0Page {
	url := s0Serve(t, handler)
	c := s0Browser(t, extra...)
	_, _, session := newContextPage(c.ctx, c)
	p := s0Page{cdpConn: c, session: session}
	p.nav(url + "/")
	return p
}

func TestS0_ContextDisposal(t *testing.T) {
	url := s0Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "<!doctype html><title>Storage</title>")
	}))
	c := s0Browser(t)
	id, _, a := newContextPage(c.ctx, c)
	p := s0Page{cdpConn: c, session: a}
	p.nav(url)
	p.js(`localStorage.x="1"; document.cookie="c=1; max-age=3600";
	new Promise((resolve,reject)=>{
		const req=indexedDB.open("s0",1);
		req.onupgradeneeded=()=>req.result.createObjectStore("store").put("value",1);
		req.onerror=()=>reject(req.error);
		req.onsuccess=()=>{req.result.close();resolve(true)};
	})`)
	c.disposeContext(id)
	_, _, b := newContextPage(c.ctx, c)
	p.session = b
	p.nav(url)
	data := p.js(`(async()=>({x:localStorage.x??null,cookie:document.cookie,dbs:(await indexedDB.databases()).map(d=>d.name)}))()`)
	v := s0Decode[struct {
		X, Cookie string
		DBs       []string
	}](t, data)
	s0Record(t, t.Name(), v.X == "" && v.Cookie == "" && len(v.DBs) == 0, string(data))
}

func (p s0Page) seal() []string {
	var failures []string
	for _, op := range []struct {
		method string
		params any
	}{
		{"Network.enable", nil},
		{"Network.emulateNetworkConditions", s0Params{"offline": true, "latency": 0, "downloadThroughput": -1, "uploadThroughput": -1}},
		{"Network.setBypassServiceWorker", s0Params{"bypass": true}},
		{"Fetch.enable", s0Params{"patterns": []s0Params{{"urlPattern": "*", "requestStage": "Request"}}}},
	} {
		if _, err := p.Call(p.ctx, p.session, op.method, op.params); err != nil {
			var protocolErr *s0Error
			if !errors.As(err, &protocolErr) {
				p.t.Fatal(err)
			}
			failures = append(failures, op.method+": "+err.Error())
		}
	}
	return failures
}

// Drain paused requests on the test goroutine so the reader can deliver replies.
func (c *cdpConn) blockRequests(events <-chan s0Event, duration time.Duration) {
	timer := time.NewTimer(duration)
	defer timer.Stop()
	for {
		select {
		case <-timer.C:
			return
		case <-c.ctx.Done():
			c.t.Fatal(c.ctx.Err())
		case e := <-events:
			if e.Method == "Fetch.requestPaused" {
				req := s0Decode[struct{ RequestID string }](c.t, e.Params)
				s0Page{cdpConn: c, session: e.SessionID}.call("Fetch.failRequest", s0Params{"requestId": req.RequestID, "errorReason": "BlockedByClient"})
			}
		}
	}
}

func TestS0_SealBlocksAllTargets(t *testing.T) {
	var sealed atomic.Bool
	var mu sync.Mutex
	hits := map[string]int{}
	count := func(path string) {
		if sealed.Load() {
			mu.Lock()
			hits[path]++
			mu.Unlock()
		}
	}
	b := s0Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		count(r.URL.Path)
		if r.URL.Path == "/frame.html" {
			fmt.Fprint(w, `<script>onmessage=e=>{if(e.data==="go")fetch("/from-xframe")}</script>`)
		}
	}))
	a := s0Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		count(r.URL.Path)
		switch r.URL.Path {
		case "/":
			fmt.Fprintf(w, `<!doctype html><iframe src="/frame.html"></iframe><iframe src="%s/frame.html"></iframe>
			<script>
			const worker=new Worker("/w.js");
			Promise.all([new Promise(resolve=>worker.onmessage=resolve),
				new Promise(resolve=>addEventListener("load",resolve)),
				navigator.serviceWorker.register("/sw.js",{scope:"/"}).then(()=>navigator.serviceWorker.ready)
			]).then(([,,reg])=>{
				window.go=()=>{
					fetch("/from-page");
					for(const f of document.querySelectorAll("iframe"))f.contentWindow.postMessage("go","*");
					worker.postMessage(1);
					(navigator.serviceWorker.controller || reg.active).postMessage(1);
				};
				window.ready=true;
			});
			</script>`, b)
		case "/frame.html":
			fmt.Fprint(w, `<script>onmessage=e=>{if(e.data==="go")fetch("/from-frame")}</script>`)
		case "/w.js":
			w.Header().Set("Content-Type", "application/javascript")
			fmt.Fprint(w, `onmessage=()=>fetch("/from-worker");postMessage("ready")`)
		case "/sw.js":
			w.Header().Set("Content-Type", "application/javascript")
			fmt.Fprint(w, `self.onmessage=e=>e.waitUntil(fetch("/from-sw"))`)
		}
	}))
	c := s0Browser(t)
	_, _, session := newContextPage(c.ctx, c)
	p := s0Page{cdpConn: c, session: session}
	events := c.Events()
	p.call("Target.setAutoAttach", s0Params{"autoAttach": true, "waitForDebuggerOnStart": false, "flatten": true})
	p.nav(a)
	p.waitEval("window.ready", 15*time.Second)
	paused := c.Events()
	failures := map[string][]string{"page": p.seal()}
	for len(events) > 0 {
		e := <-events
		if e.Method == "Target.attachedToTarget" {
			child := s0Decode[struct {
				SessionID  string
				TargetInfo struct{ Type string }
			}](t, e.Params)
			kind := child.TargetInfo.Type
			failures[kind] = append(failures[kind], s0Page{cdpConn: c, session: child.SessionID}.seal()...)
		}
	}
	sealed.Store(true)
	p.js("go()")
	c.blockRequests(paused, 3*time.Second)
	mu.Lock()
	got := maps.Clone(hits)
	mu.Unlock()
	ok := true
	for path := range got {
		if strings.HasPrefix(path, "/from-") {
			ok = false
		}
	}
	// Control: the same page in a fresh, unsealed context must reach every
	// path, or a zero above proves nothing.
	sealed.Store(false)
	mu.Lock()
	clear(hits)
	mu.Unlock()
	_, _, cs := newContextPage(c.ctx, c)
	q := s0Page{cdpConn: c, session: cs}
	q.nav(a)
	q.waitEval("window.ready", 15*time.Second)
	sealed.Store(true)
	q.js("go()")
	time.Sleep(3 * time.Second)
	mu.Lock()
	control := maps.Clone(hits)
	mu.Unlock()
	for _, path := range []string{"/from-page", "/from-frame", "/from-xframe", "/from-worker", "/from-sw"} {
		if control[path] == 0 {
			ok = false
		}
	}
	s0Record(t, t.Name(), ok, s0JSON(s0Params{"hits": got, "control": control, "failures": failures}))
}

func TestS0_OfflineVsOpenSocket(t *testing.T) {
	var messages atomic.Int32
	p := s0Load(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/ws":
			var upgrader websocket.Upgrader
			ws, err := upgrader.Upgrade(w, r, nil)
			if err != nil {
				return
			}
			defer ws.Close()
			for {
				kind, data, err := ws.ReadMessage()
				if err != nil {
					return
				}
				messages.Add(1)
				if ws.WriteMessage(kind, data) != nil {
					return
				}
			}
		case "/sse":
			w.Header().Set("Content-Type", "text/event-stream")
			ticker := time.NewTicker(200 * time.Millisecond)
			defer ticker.Stop()
			for {
				select {
				case <-r.Context().Done():
					return
				case <-t.Context().Done():
					return
				case <-ticker.C:
					fmt.Fprint(w, "data: tick\n\n")
					w.(http.Flusher).Flush()
				}
			}
		case "/":
			fmt.Fprint(w, `<script>
			window.ws=new WebSocket("ws://"+location.host+"/ws");
			window.sseCount=0;
			window.sse=new EventSource("/sse");
			sse.onmessage=()=>sseCount++;
			</script>`)
		}
	}))
	p.waitEval("ws.readyState===1 && sse.readyState===1 && sseCount>0", 15*time.Second)
	events := p.Events()
	before := s0Decode[int](t, p.js("sseCount"))
	failures := p.seal()
	send := p.js(`(()=>{try{ws.send("after-seal");return ws.readyState}catch(e){return String(e)}})()`)
	p.blockRequests(events, 1500*time.Millisecond)
	n := messages.Load()
	after := s0Decode[int](t, p.js("sseCount"))
	s0Record(t, t.Name(), n == 0 && before == after, s0JSON(s0Params{
		"ws": n, "send": send, "sseBefore": before, "sseAfter": after, "failures": failures,
	}))
}

func (p s0Page) tab() {
	for _, kind := range []string{"keyDown", "keyUp"} {
		p.call("Input.dispatchKeyEvent", s0Params{"type": kind, "key": "Tab", "code": "Tab", "windowsVirtualKeyCode": 9})
	}
}

func (p s0Page) css() {
	p.call("DOM.enable", nil)
	p.call("CSS.enable", nil)
}

func (p *s0Page) node(selector string) int {
	// Keep node IDs stable between forcing a state and clearing it.
	if p.root == 0 {
		doc := s0Decode[struct{ Root struct{ NodeID int } }](p.t, p.call("DOM.getDocument", nil))
		p.root = doc.Root.NodeID
	}
	data := p.call("DOM.querySelector", s0Params{"nodeId": p.root, "selector": selector})
	return s0Decode[struct{ NodeID int }](p.t, data).NodeID
}

func (p *s0Page) force(selector string, states ...string) {
	p.call("CSS.forcePseudoState", s0Params{"nodeId": p.node(selector), "forcedPseudoClasses": append([]string{}, states...)})
}

func (p s0Page) style(selector, prop string) string {
	return s0Decode[string](p.t, p.js("getComputedStyle(document.querySelector("+s0JSON(selector)+"))."+prop))
}

func TestS0_KeyboardFocusPair(t *testing.T) {
	p := s0Load(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `<style>:focus{outline-color:rgb(255,0,0)}:focus-visible{background-color:rgb(0,0,255)}</style>
		<button id=b1>Button</button><a id=a1 href=#x>Link</a><input id=i1>`)
	}))
	type sample struct{ ID, Outline, Background string }
	read := func(element string) sample {
		return s0Decode[sample](t, p.js(`(e=>({id:e.id,outline:getComputedStyle(e).outlineColor,
			background:getComputedStyle(e).backgroundColor}))(`+element+`)`))
	}
	var rows [3]struct{ Tab, Forced sample }
	for i := range rows {
		p.tab()
		rows[i].Tab = read("document.activeElement")
	}
	p.nav(s0Decode[string](t, p.js("location.href")))
	p.css()
	ok := true
	for i, selector := range []string{"#b1", "#a1", "#i1"} {
		p.force(selector, "focus", "focus-visible")
		rows[i].Forced = read("document.querySelector(" + s0JSON(selector) + ")")
		p.force(selector)
		ok = ok && rows[i].Tab == rows[i].Forced
	}
	s0Record(t, t.Name(), ok, s0JSON(rows))
}

func TestS0_AXFocusable(t *testing.T) {
	p := s0Load(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `<!doctype html><button id=b>Button</button><a id=a href=#x>Link</a><a id=nohref>Text</a>
		<div id=zero tabindex=0>Zero</div><div id=neg tabindex=-1>Negative</div>
		<button id=disabled disabled>Disabled</button><button id=hidden style="display:none">Hidden</button>`)
	}))
	tab, ax := []string{}, []string{}
	for range 10 {
		p.tab()
		id := s0Decode[string](t, p.js("document.activeElement.id||document.activeElement.nodeName"))
		if id == "BODY" {
			break
		}
		if id == "" || slices.Contains(tab, id) {
			break
		}
		tab = append(tab, id)
	}
	p.call("DOM.enable", nil)
	p.call("Accessibility.enable", nil)
	p.call("DOM.getDocument", s0Params{"depth": -1})
	// The full tree names each node's backend DOM node; resolve it back to its id.
	full := s0Decode[struct {
		Nodes []struct {
			BackendDOMNodeID int
			Properties       []struct {
				Name  string
				Value struct{ Value json.RawMessage }
			}
		}
	}](t, p.call("Accessibility.getFullAXTree", nil))
	for _, node := range full.Nodes {
		focusable := false
		for _, prop := range node.Properties {
			if prop.Name == "focusable" && string(prop.Value.Value) == "true" {
				focusable = true
			}
		}
		if !focusable || node.BackendDOMNodeID == 0 {
			continue
		}
		obj := s0Decode[struct{ Object struct{ ObjectID string } }](t, p.call("DOM.resolveNode", s0Params{"backendNodeId": node.BackendDOMNodeID}))
		got := s0Decode[struct{ Result struct{ Value string } }](t, p.call("Runtime.callFunctionOn", s0Params{
			"objectId": obj.Object.ObjectID, "functionDeclaration": "function(){return this.id||this.nodeName}", "returnByValue": true}))
		if id := got.Result.Value; id != "" && id != "#document" && id != "HTML" && id != "BODY" {
			ax = append(ax, id)
		}
	}
	detail := s0JSON(s0Params{"tab": tab, "ax": ax, "axNodes": len(full.Nodes), "firstFocus": s0Decode[string](t, p.js("document.activeElement.nodeName"))})
	slices.Sort(tab)
	slices.Sort(ax)
	s0Record(t, t.Name(), slices.Equal(tab, ax), detail)
}

func TestS0_ForcedVsNativeState(t *testing.T) {
	p := s0Load(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `<style>input:enabled{color:rgb(0,128,0)} input:disabled{color:rgb(128,0,0)}</style><input id=d disabled>`)
	}))
	p.css()
	before := p.style("#d", "color")
	p.force("#d", "enabled")
	after := p.style("#d", "color")
	p.force("#d", "enabled", "disabled")
	both := p.style("#d", "color")
	s0Record(t, t.Name(), after == "rgb(0, 128, 0)", s0JSON(s0Params{"before": before, "enabled": after, "both": both}))
}

func (p s0Page) media(name, value string) {
	features := []s0Params{}
	if name != "" {
		features = append(features, s0Params{"name": name, "value": value})
	}
	p.call("Emulation.setEmulatedMedia", s0Params{"features": features})
}

func TestS0_MatchMediaReadback(t *testing.T) {
	p := s0Load(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "<!doctype html><title>Media</title>")
	}))
	missed := []string{}
	for _, feature := range []string{
		"prefers-color-scheme:dark", "prefers-color-scheme:light", "prefers-reduced-motion:reduce",
		"forced-colors:active", "prefers-contrast:more", "hover:none", "hover:hover", "pointer:coarse", "pointer:fine",
	} {
		name, value, _ := strings.Cut(feature, ":")
		p.media(name, value)
		if string(p.js("matchMedia('("+feature+")').matches")) != "true" {
			missed = append(missed, feature)
		}
	}
	p.call("Emulation.setDeviceMetricsOverride", s0Params{"width": 375, "height": 800, "deviceScaleFactor": 1, "mobile": false})
	width := p.js("innerWidth")
	if string(p.js(`matchMedia("(max-width: 400px)").matches`)) != "true" || string(width) != "375" {
		missed = append(missed, "max-width:400px")
	}
	// hover and pointer: setEmulatedMedia leaves them alone in headless Chrome,
	// so probe the two other ways to set them.
	reads := func(q s0Page, queries ...string) s0Params {
		out := s0Params{}
		for _, query := range queries {
			out[query] = string(q.js("matchMedia('("+query+")').matches")) == "true"
		}
		return out
	}
	p.media("", "")
	p.call("Emulation.setTouchEmulationEnabled", s0Params{"enabled": true, "maxTouchPoints": 1})
	touch := reads(p, "hover:none", "pointer:coarse", "hover:hover", "pointer:fine")
	p.call("Emulation.setTouchEmulationEnabled", s0Params{"enabled": false})
	defaults := reads(p, "hover:none", "pointer:none", "hover:hover", "pointer:fine")
	fine := s0Load(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "<!doctype html><title>Media</title>")
	}), s0HoverFine...)
	mouse := reads(fine, "hover:hover", "pointer:fine")
	fine.call("Emulation.setTouchEmulationEnabled", s0Params{"enabled": true, "maxTouchPoints": 1})
	mouseThenTouch := reads(fine, "hover:none", "pointer:coarse")
	prefersOK := !slices.ContainsFunc(missed, func(m string) bool { return !strings.HasPrefix(m, "hover") && !strings.HasPrefix(m, "pointer") })
	hoverOK := mouse["hover:hover"] == true && mouse["pointer:fine"] == true && mouseThenTouch["hover:none"] == true && mouseThenTouch["pointer:coarse"] == true
	s0Record(t, t.Name(), prefersOK && hoverOK, s0JSON(s0Params{"setEmulatedMediaMissed": missed, "innerWidth": width,
		"defaultLaunch": defaults, "touchEmulation": touch, "hoverFineLaunch": mouse, "hoverFineThenTouch": mouseThenTouch}))
}

type s0Match struct {
	Rule struct {
		SelectorList     struct{ Text string }
		NestingSelectors []string
		ContainerQueries []struct{ Text, Name string }
		Origin           string
	}
}

func (p *s0Page) matches(selector string) []s0Match {
	data := p.call("CSS.getMatchedStylesForNode", s0Params{"nodeId": p.node(selector)})
	return s0Decode[struct{ MatchedCSSRules []s0Match }](p.t, data).MatchedCSSRules
}

func TestS0_ContainerMatchConfirmed(t *testing.T) {
	p := s0Load(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `<!doctype html><style>
		@container card (max-width:400px){#pn{color:rgb(1,2,3)}}
		@container (max-width:400px){#pu{color:rgb(4,5,6)}}
		</style><div id=named style="container: card / inline-size; width:600px"><p id=pn>x</p></div>
		<div id=unnamed style="container-type:inline-size; width:600px"><p id=pu>y</p></div>`)
	}))
	p.css()
	ok, rows := true, s0Params{}
	for _, tc := range []struct{ id, child, want string }{{"named", "#pn", "rgb(1, 2, 3)"}, {"unnamed", "#pu", "rgb(4, 5, 6)"}} {
		p.js("document.getElementById('" + tc.id + "').style.width='300px'")
		matches := p.matches(tc.child)
		found := slices.ContainsFunc(matches, func(m s0Match) bool {
			return m.Rule.SelectorList.Text == tc.child && len(m.Rule.ContainerQueries) > 0
		})
		color := p.style(tc.child, "color")
		rows[tc.id] = s0Params{"matches": matches, "color": color}
		ok = ok && found && color == tc.want
	}
	s0Record(t, t.Name(), ok, s0JSON(rows))
}

func TestS0_ReplaceSyncCrossOrigin(t *testing.T) {
	const css = `@layer base { .lb{color:rgb(10,20,30)} }
.card{ & .title{color:rgb(40,50,60)} }`
	url := s0Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/css")
		fmt.Fprint(w, css)
	})) + "/x.css"
	p := s0Load(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, `<!doctype html><link rel=stylesheet href="%s">`, url)
	}))
	access := p.js(`(()=>{try{return document.styleSheets[0].cssRules.length}catch(e){return e.name}})()`)
	events := p.Events()
	p.css()
	var text string
	for len(events) > 0 {
		e := <-events
		if e.Method != "CSS.styleSheetAdded" || e.SessionID != p.session {
			continue
		}
		h := s0Decode[struct {
			Header struct{ SourceURL, StyleSheetID string }
		}](t, e.Params).Header
		if h.SourceURL == url {
			data := p.call("CSS.getStyleSheetText", s0Params{"styleSheetId": h.StyleSheetID})
			text = s0Decode[struct{ Text string }](t, data).Text
			break
		}
	}
	parsed := p.js(`(()=>{
		const s=new CSSStyleSheet(), types=[];
		let layers=0,nested=0;
		try{s.replaceSync(` + s0JSON(text) + `)}catch(e){return {error:String(e)}}
		for(const r of s.cssRules){
			types.push(r.constructor.name);
			if(r.constructor.name==="CSSLayerBlockRule")layers++;
			for(const child of r.cssRules||[]){
				types.push(r.constructor.name+" > "+child.constructor.name);
				if(r instanceof CSSStyleRule && child instanceof CSSStyleRule)nested++;
			}
		}
		return {types,layers,nested};
	})()`)
	v := s0Decode[struct{ Layers, Nested int }](t, parsed)
	s0Record(t, t.Name(), text == css && v.Layers > 0 && v.Nested > 0,
		s0JSON(s0Params{"cssRules": access, "textMatches": text == css, "parsed": parsed}))
}

func TestS0_NestingResolution(t *testing.T) {
	p := s0Load(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `<!doctype html><style>
		.a{color:rgb(1,1,1); & .b{color:rgb(2,2,2)} > .c{color:rgb(3,3,3)}
			&:hover{color:rgb(4,4,4)} .d &{color:rgb(5,5,5)}}
		</style><div class=a><div class=b>b</div><div class=c>c</div></div><div class=d><div class=a>a</div></div>`)
	}))
	p.css()
	ok, rows := true, s0Params{}
	for _, tc := range []struct{ node, full, nested, color string }{
		{".b", ".a .b", "& .b", "rgb(2, 2, 2)"},
		{".c", ".a > .c", "& > .c", "rgb(3, 3, 3)"},
		{".d .a", ".d .a", ".d &", "rgb(5, 5, 5)"},
	} {
		matches := p.matches(tc.node)
		resolved := slices.ContainsFunc(matches, func(m s0Match) bool {
			s := strings.Join(strings.Fields(m.Rule.SelectorList.Text), " ")
			if strings.HasPrefix(s, ">") {
				s = "& " + s
			}
			return s == tc.full || (s == tc.nested && slices.Contains(m.Rule.NestingSelectors, ".a"))
		})
		color := p.style(tc.node, "color")
		rows[tc.node] = s0Params{"matches": matches, "color": color, "resolved": resolved}
		ok = ok && resolved && color == tc.color
	}
	s0Record(t, t.Name(), ok, s0JSON(rows))
}

func TestS0_TailwindV4Compiled(t *testing.T) {
	p := s0Load(t, http.FileServer(http.Dir("testdata/s0/tailwind")), s0HoverFine...)
	p.css()
	ok, rows := true, s0Params{}
	check := func(name, selector, prop, token string, apply func(), want bool) {
		before := p.style(selector, prop)
		apply()
		after := p.style(selector, prop)
		// Resolve the theme variable to the same computed serialization Chrome uses.
		expected := s0Decode[string](t, p.js(`(()=>{
			const el=document.body.appendChild(document.createElement("span"));
			el.style.color="var(--color-`+token+`)";
			const color=getComputedStyle(el).color;
			el.remove();
			return color;
		})()`))
		selectors := []string{}
		for _, m := range p.matches(selector) {
			if strings.Contains(m.Rule.SelectorList.Text, token) {
				selectors = append(selectors, m.Rule.SelectorList.Text)
			}
		}
		rows[name] = s0Params{"before": before, "after": after, "expectedColor": expected, "selectors": selectors,
			"hoverMedia": p.js(`matchMedia("(hover:hover)").matches`)}
		if want {
			ok = ok && before != after && after == expected
		} else {
			ok = ok && before == after && after != expected
		}
	}
	hover := func() { p.force("#hov", "hover") }
	check("hover", "#hov", "backgroundColor", "blue-700", hover, true)
	p.force("#hov")
	check("group", "#grpchild", "color", "red-600", func() { p.force("#grp", "hover") }, true)
	p.force("#grp")
	// (hover: none) comes from touch emulation; setEmulatedMedia does not
	// realise hover or pointer (TestS0_MatchMediaReadback). Turning touch
	// emulation off again does not bring (hover: hover) back, so it runs last
	// among the hover checks and is recorded.
	p.call("Emulation.setTouchEmulationEnabled", s0Params{"enabled": true, "maxTouchPoints": 1})
	check("hover:none", "#hov", "backgroundColor", "blue-700", hover, false)
	p.force("#hov")
	p.call("Emulation.setTouchEmulationEnabled", s0Params{"enabled": false})
	rows["touchOffRestoresHover"] = string(p.js(`matchMedia("(hover:hover)").matches`)) == "true"
	check("peer", "#peerlabel", "color", "green-600", func() { p.js("document.querySelector('#peer').checked=true") }, true)
	check("has", "#ghchild", "color", "purple-600", func() { p.js("document.querySelector('#gh input').checked=true") }, true)
	check("data", "#dark", "backgroundColor", "yellow-200", func() { p.js("document.querySelector('#dark').dataset.state='open'") }, true)
	p.js("delete document.querySelector('#dark').dataset.state")
	check("aria", "#dark", "backgroundColor", "pink-200", func() {
		p.js(`document.querySelector("#dark").setAttribute("aria-expanded","true")`)
	}, true)
	s0Record(t, t.Name(), ok, s0JSON(rows))
}

func TestS0_ShadowMutationsSeen(t *testing.T) {
	p := s0Load(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `<!doctype html><div id=host></div><script>
		const root=document.querySelector("#host").attachShadow({mode:"open"});
		const span=root.appendChild(document.createElement("span"));
		span.textContent="before";
		window.seen={document:false,shadow:false};
		for(const [key,target] of [["document",document],["shadow",root]]){
			new MutationObserver(records=>{
				if(records.some(r=>r.target===span||span.contains(r.target)))seen[key]=true;
			}).observe(target,{subtree:true,attributes:true,childList:true,characterData:true});
		}
		setTimeout(()=>{span.firstChild.data="after";span.setAttribute("data-x","1");window.changed=true},200);
		</script>`)
	}))
	p.waitEval("window.changed", 5*time.Second)
	data := p.js("window.seen")
	s0Record(t, t.Name(), s0Decode[struct{ Shadow bool }](t, data).Shadow, string(data))
}

func TestS0_TransitionFrozen(t *testing.T) {
	p := s0Load(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `<!doctype html><style>#t{background-color:rgb(0,0,0);transition:background-color 2s linear}
		#t.on{background-color:rgb(255,255,255)}</style><div id=t>Transition</div>`)
	}))
	p.style("#t", "backgroundColor")
	p.js(`document.querySelector("#t").classList.add("on");new Promise(r=>setTimeout(r,100))`)
	control := p.style("#t", "backgroundColor")
	p.nav(s0Decode[string](t, p.js("location.href")))
	p.style("#t", "backgroundColor")
	p.js(`document.head.appendChild(document.createElement("style")).textContent=
		"*,*::before,*::after{transition:none!important;animation:none!important}"`)
	p.call("Animation.enable", nil)
	p.call("Animation.setPlaybackRate", s0Params{"playbackRate": 0})
	frozen := s0Decode[string](t, p.js(`new Promise(resolve=>{
		const el=document.querySelector("#t");
		el.classList.add("on");
		requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(getComputedStyle(el).backgroundColor)));
	})`))
	s0Record(t, t.Name(), frozen == "rgb(255, 255, 255)", s0JSON(s0Params{"control": control, "frozen": frozen}))
}
