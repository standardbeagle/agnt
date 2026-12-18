package daemon

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/crawlsafe"
	"github.com/stretchr/testify/require"
)

type scriptedGuardSocket struct {
	events []string
	sent   []string
}

func (*scriptedGuardSocket) Close() error { return nil }
func (s *scriptedGuardSocket) ReadJSON(v any) error {
	if len(s.events) == 0 {
		return io.EOF
	}
	raw := s.events[0]
	s.events = s.events[1:]
	return json.Unmarshal([]byte(raw), v)
}
func (s *scriptedGuardSocket) WriteJSON(v any) error {
	b, err := json.Marshal(v)
	s.sent = append(s.sent, string(b))
	return err
}
func (*scriptedGuardSocket) SetWriteDeadline(time.Time) error { return nil }

func TestCrawlChildGuard(t *testing.T) {
	socket := &scriptedGuardSocket{events: []string{
		`{"id":1,"result":{}}`,
		`{"method":"Target.attachedToTarget","params":{"sessionId":"child","targetInfo":{"type":"worker","targetId":"worker-1"},"waitingForDebugger":true}}`,
		`{"id":2,"sessionId":"child","result":{}}`,
		`{"id":3,"sessionId":"child","result":{}}`,
		`{"id":4,"sessionId":"child","result":{}}`,
		`{"id":5,"sessionId":"child","result":{}}`,
		`{"method":"Fetch.requestPaused","sessionId":"child","params":{"requestId":"a","resourceType":"Fetch","request":{"url":"http://other.test/data?secret","method":"GET"}}}`,
		`{"method":"Fetch.requestPaused","sessionId":"child","params":{"requestId":"b","resourceType":"Fetch","request":{"url":"http://app.test/save","method":"POST"}}}`,
	}}
	var blocked []string
	g := guardedCrawl("http://app.test", func(raw string) { blocked = append(blocked, raw) }, func(s string) { t.Fatal(s) })
	require.ErrorIs(t, g.serve(socket, "root", make(chan struct{})), io.EOF)
	require.Len(t, socket.sent, 8)
	require.JSONEq(t, `{"id":1,"method":"Target.setAutoAttach","params":{"autoAttach":true,"waitForDebuggerOnStart":true,"flatten":true}}`, socket.sent[0])
	require.JSONEq(t, `{"id":2,"sessionId":"child","method":"Fetch.enable","params":{"handleAuthRequests":false,"patterns":[{"urlPattern":"*","requestStage":"Request"}]}}`, socket.sent[1])
	require.Contains(t, socket.sent[2], "Network.enable")
	require.Contains(t, socket.sent[3], "Runtime.enable")
	require.JSONEq(t, `{"id":5,"sessionId":"child","method":"Target.setAutoAttach","params":{"autoAttach":true,"waitForDebuggerOnStart":true,"flatten":true}}`, socket.sent[4])
	require.JSONEq(t, `{"id":6,"sessionId":"child","method":"Runtime.runIfWaitingForDebugger","params":{}}`, socket.sent[5])
	for _, msg := range socket.sent {
		require.NotContains(t, msg, "Fetch.continueRequest")
	}
	require.JSONEq(t, `{"id":7,"sessionId":"child","method":"Fetch.failRequest","params":{"requestId":"a","errorReason":"BlockedByClient"}}`, socket.sent[6])
	require.JSONEq(t, `{"id":8,"sessionId":"child","method":"Fetch.failRequest","params":{"requestId":"b","errorReason":"BlockedByClient"}}`, socket.sent[7])
	require.Equal(t, []string{"http://other.test/data", "http://app.test/save"}, blocked)
}

func TestCrawlFailBeforeStop(t *testing.T) {
	socket := &scriptedGuardSocket{events: []string{
		`{"method":"Fetch.requestPaused","sessionId":"child","params":{"requestId":"a","resourceType":"Fetch","request":{"url":"http://other.test/data","method":"GET"}}}`,
	}}
	var stopped string
	g := breakableCrawl("http://app.test", "", nil, nil, func(string) {}, func(reason string) {
		require.Len(t, socket.sent, 2)
		require.Contains(t, socket.sent[1], "Fetch.failRequest")
		stopped = reason
	})
	require.ErrorContains(t, g.serve(socket, "root", make(chan struct{})), "off-allowlist")
	require.Contains(t, stopped, "other.test")
}

func TestCrawlWebSocketOrigins(t *testing.T) {
	for _, mode := range []crawlsafe.State{crawlsafe.Guarded, crawlsafe.Breakable} {
		socket := &scriptedGuardSocket{events: []string{
			`{"method":"Network.webSocketCreated","params":{"url":"ws://app.test/socket"}}`,
			`{"method":"Network.webSocketCreated","params":{"url":"ws://other.test/socket"}}`,
			`{"method":"Network.webSocketCreated","params":{"url":"ws://foreign.test/socket"}}`,
		}}
		var stopped string
		g := guardedCrawl("http://app.test", func(string) {}, func(reason string) { stopped = reason })
		if mode == crawlsafe.Breakable {
			g = breakableCrawl("http://app.test", "", nil, []string{"http://other.test"}, g.blocked, g.stop)
		}
		require.ErrorContains(t, g.serve(socket, "root", make(chan struct{})), "WebSocket")
		if mode == crawlsafe.Breakable {
			require.Contains(t, stopped, "foreign.test")
		} else {
			require.Contains(t, stopped, "other.test")
		}
	}
}

func TestCrawlDispositionErrors(t *testing.T) {
	for _, backend := range []string{"app", "other"} {
		for _, tc := range []struct {
			code   int
			msg    string
			benign bool
		}{
			{-32602, "Invalid InterceptionId.", true},
			{-32001, "Session with given id not found.", true},
			{-32000, "Target closed.", true},
			{-32000, "Session detached", true},
			{-32602, "Target closed.", false},
			{-32000, "Unexpected error", false},
		} {
			socket := &scriptedGuardSocket{events: []string{
				fmt.Sprintf(`{"method":"Fetch.requestPaused","params":{"requestId":"a","resourceType":"Fetch","request":{"url":"http://%s.test/","method":"GET"}}}`, backend),
				fmt.Sprintf(`{"id":2,"error":{"code":%d,"message":%q}}`, tc.code, tc.msg),
			}}
			g := guardedCrawl("http://app.test", func(string) {}, func(s string) { t.Fatal(s) })
			err := g.serve(socket, "root", make(chan struct{}))
			if tc.benign {
				require.ErrorIs(t, err, io.EOF)
			} else {
				require.ErrorContains(t, err, "command 2 failed")
			}
		}
	}
	socket := &scriptedGuardSocket{events: []string{`{"id":1,"error":{"code":-32000,"message":"Target closed."}}`}}
	require.ErrorContains(t, (&crawlGuard{}).serve(socket, "root", make(chan struct{})), "command 1 failed")
}

func TestCrawlBrowserLaunchPins(t *testing.T) {
	// No pins: only the catch-all, plus the mouse settings every crawl launches with.
	require.Equal(t, map[string]string{"host-resolver-rules": "MAP * ~NOTFOUND", "blink-settings": crawlMouseBlinkSettings}, newCrawlBrowser("", nil).Config().ExtraFlags)
	verified := crawlsafe.Pins{"localhost": {"127.0.0.1"}, "api.test": {"::1", "127.0.0.2"}, "issuer.test": {"::1"}, "hidden.test": {"127.0.0.3"}}
	for _, g := range []*crawlGuard{guardedCrawl("http://localhost", nil, nil), breakableCrawl("http://localhost", "https://issuer.test", nil, []string{"http://api.test"}, nil, nil)} {
		pins, err := g.browserPins(t.Context(), verified)
		require.NoError(t, err)
		want := "MAP localhost 127.0.0.1, MAP * ~NOTFOUND"
		if g.mode == crawlsafe.Breakable {
			want = "MAP api.test 127.0.0.2, MAP issuer.test [::1], " + want
		}
		require.Equal(t, want, newCrawlBrowser("", pins).Config().ExtraFlags["host-resolver-rules"])
	}
}

func TestCrawlSocketScriptBeforeResume(t *testing.T) {
	for _, kind := range []string{"page", "iframe"} {
		s := &scriptedGuardSocket{events: []string{fmt.Sprintf(`{"method":"Target.attachedToTarget","params":{"sessionId":"s","targetInfo":{"type":%q,"targetId":"a"},"waitingForDebugger":true}}`, kind)}}
		for i := 2; i <= 8; i++ {
			s.events = append(s.events, fmt.Sprintf(`{"id":%d,"result":{}}`, i))
		}
		g := guardedCrawl("http://localhost", nil, nil)
		require.ErrorIs(t, g.serve(s, "a", make(chan struct{})), io.EOF)
		require.Len(t, s.sent, 9)
		require.Contains(t, s.sent[4], "Runtime.addBinding")
		require.Contains(t, s.sent[6], "Page.addScriptToEvaluateOnNewDocument")
		require.Contains(t, s.sent[6], "window.WebSocket = guard")
		require.Contains(t, s.sent[6], "window.WebSocketStream = guard")
		require.Contains(t, s.sent[6], "window.WebTransport = class")
		require.Contains(t, s.sent[8], "Runtime.runIfWaitingForDebugger")
	}
}

func TestCrawlLocalSchemes(t *testing.T) {
	g := guardedCrawl("http://app.test", func(string) {}, nil)
	for _, mode := range []crawlsafe.State{crawlsafe.Guarded, crawlsafe.Breakable} {
		g.mode = mode
		for _, raw := range []string{"data:text/plain,hi", "blob:http://app.test/id", "about:blank"} {
			ok, reason := g.allow(raw, "GET", "Document")
			require.True(t, ok, raw)
			require.Empty(t, reason)
		}
		ok, reason := g.allow("file:///tmp/private", "GET", "Other")
		require.False(t, ok)
		require.Contains(t, reason, "file:")
		require.NotContains(t, reason, "private")
	}
}

func TestCrawlTargetSetupErrors(t *testing.T) {
	for _, id := range []string{"child", "root"} {
		for step := 2; step <= 9; step++ {
			for _, failure := range []struct {
				code  int
				msg   string
				stale bool
			}{
				{-32000, "Session detached", true},
				{-32001, "Session with given id not found.", true},
				{-32602, "Invalid InterceptionId", false},
				{-32000, "unexpected failure", false},
			} {
				socket := &scriptedGuardSocket{events: []string{fmt.Sprintf(`{"method":"Target.attachedToTarget","params":{"sessionId":"s","targetInfo":{"type":"iframe","targetId":%q},"waitingForDebugger":true}}`, id)}}
				for i := 2; i < step; i++ {
					socket.events = append(socket.events, fmt.Sprintf(`{"id":%d,"result":{}}`, i))
				}
				socket.events = append(socket.events, fmt.Sprintf(`{"id":%d,"error":{"code":%d,"message":%q}}`, step, failure.code, failure.msg))
				err := (&crawlGuard{}).serve(socket, "root", make(chan struct{}))
				if id == "child" && failure.stale {
					require.ErrorIs(t, err, io.EOF)
				} else {
					require.ErrorContains(t, err, "failed")
				}
				require.Len(t, socket.sent, step)
			}
		}
	}
}

func TestCrawlWorkerFetchUnavailable(t *testing.T) {
	for _, kind := range []string{"worker", "shared_worker", "service_worker"} {
		socket := &scriptedGuardSocket{events: []string{
			fmt.Sprintf(`{"method":"Target.attachedToTarget","params":{"sessionId":"s","targetInfo":{"type":%q,"targetId":"w"}}}`, kind),
			`{"id":2,"error":{"code":-32601,"message":"missing"}}`,
		}}
		var stopped string
		g := &crawlGuard{stop: func(s string) { stopped = s }}
		err := g.serve(socket, "root", make(chan struct{}))
		if kind == "worker" {
			require.ErrorIs(t, err, io.EOF)
			require.Contains(t, socket.sent[2], "Network.enable")
			continue
		}
		want := "a " + kind + " started, which the crawl guard cannot intercept"
		require.EqualError(t, err, want)
		require.Equal(t, want, stopped)
		require.Len(t, socket.sent, 2)
	}
}

func TestCrawlGuardedWebSocketRisk(t *testing.T) {
	r := crawlsafe.Report{State: crawlsafe.StatePreflight}
	require.NoError(t, r.Transition(crawlsafe.Guarded))
	require.Contains(t, r.ResidualRisk, "a same-origin WebSocket that writes")
}

type idleGuardSocket struct {
	scriptedGuardSocket
	closed chan struct{}
}

func (s *idleGuardSocket) Close() error { close(s.closed); return nil }
func (s *idleGuardSocket) ReadJSON(any) error {
	select {
	case <-s.closed:
		return io.EOF
	case <-time.After(time.Second):
		return context.DeadlineExceeded
	}
}

func TestCrawlGuardSessionClose(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	socket := &idleGuardSocket{closed: make(chan struct{})}
	require.ErrorIs(t, (&crawlGuard{}).serveSession(ctx, socket, "root", make(chan struct{})), io.EOF)
}

func TestCrawlBrowserRunHeader(t *testing.T) {
	g := breakableCrawl("http://localhost", "", nil, nil, nil, nil)
	g.nonce = "run-nonce"
	s := &scriptedGuardSocket{events: []string{
		`{"method":"Target.attachedToTarget","params":{"sessionId":"s","targetInfo":{"type":"page","targetId":"root"}}}`,
		`{"id":2,"result":{}}`, `{"id":3,"result":{}}`,
	}}
	require.ErrorIs(t, g.serve(s, "root", make(chan struct{})), io.EOF)
	require.JSONEq(t, `{"id":4,"method":"Network.setExtraHTTPHeaders","sessionId":"s","params":{"headers":{"X-Agnt-Crawl-Run":"run-nonce"}}}`, s.sent[3])
}

func TestCrawlProxyMethods(t *testing.T) {
	g := guardedCrawl("http://app.test", func(string) {}, nil)
	for _, path := range []string{"/__devtool_mocks/stripe/reset", "/__agnt/oidc/switch", "/__agnt/oidc/handoff", "/__agnt/oidc/pick", "/__devtool_beacon"} {
		for _, method := range []string{"GET", "HEAD", "OPTIONS", "POST"} {
			ok, reason := g.allow("http://app.test"+path, method, "Fetch")
			require.Empty(t, reason)
			require.Equal(t, method != "POST" || path == "/__devtool_beacon", ok, method+" "+path)
		}
	}
}

func TestCrawlUnsafeResourcePaths(t *testing.T) {
	for _, rt := range []string{"Document", "XHR", "Fetch", "EventSource", "Ping", "Other", "Stylesheet", "Script", "Image", "Font", "Media", "Manifest", "TextTrack"} {
		t.Run(rt, func(t *testing.T) {
			var blocked []string
			g := guardedCrawl("http://app.test", func(s string) { blocked = append(blocked, s) }, func(s string) { t.Fatal(s) })
			for _, path := range []string{"/logout", "/api/orders/1/delete", "/add/icon.png"} {
				raw := "http://app.test" + path
				s := &scriptedGuardSocket{events: []string{fmt.Sprintf(`{"method":"Fetch.requestPaused","params":{"requestId":"a","resourceType":%q,"request":{"url":%q,"method":"GET"}}}`, rt, raw)}}
				require.ErrorIs(t, g.serve(s, "root", make(chan struct{})), io.EOF)
				switch rt {
				case "Document", "XHR", "Fetch", "EventSource", "Ping", "Other":
					require.Contains(t, s.sent[1], "Fetch.failRequest")
					require.Contains(t, blocked, raw)
				default:
					require.Contains(t, s.sent[1], "Fetch.continueRequest")
					require.Empty(t, blocked)
				}
			}
		})
	}
}

func TestCrawlWebTransportStop(t *testing.T) {
	s := &scriptedGuardSocket{events: []string{
		`{"method":"Runtime.bindingCalled","params":{"name":"__agntCrawlSocketBlocked","payload":"WebTransport"}}`,
	}}
	var blocked, stopped string
	g := guardedCrawl("http://app.test", func(s string) { blocked = s }, func(s string) { stopped = s })
	require.EqualError(t, g.serve(s, "root", make(chan struct{})), "crawl refused WebTransport")
	require.Equal(t, "WebTransport", blocked)
	require.Equal(t, "crawl refused WebTransport", stopped)
}

func TestStates_GuardServiceWorkerStartup(t *testing.T) {
	const attached = `{"method":"Target.attachedToTarget","params":{"sessionId":"sw","targetInfo":{"type":"service_worker","targetId":"worker","browserContextId":"ctx"},"waitingForDebugger":true}}`
	for _, tc := range []struct {
		name    string
		sealed  bool
		replies []int
		want    int
	}{
		{"waiting for fetch", false, nil, 2},
		{"sealed waits for network", true, []int{2, 3, 4}, 5},
		{"waiting for network", false, []int{2, 3, 4, 6}, 6},
		{"waiting for resume", false, []int{2, 3, 4, 5}, 6},
		{"ready", false, []int{2, 3, 4, 6, 5}, 6},
	} {
		t.Run(tc.name, func(t *testing.T) {
			socket := &scriptedGuardSocket{events: []string{attached}}
			for _, id := range tc.replies {
				socket.events = append(socket.events, fmt.Sprintf(`{"id":%d,"sessionId":"sw","result":{}}`, id))
			}
			g := guardedCrawl("http://app.test", nil, nil)
			if tc.sealed {
				g.seal("ctx", func(string, string) {})
			}
			require.ErrorIs(t, g.serve(socket, "root", make(chan struct{})), io.EOF)
			require.Len(t, socket.sent, tc.want)
			for i, method := range []string{"Target.setAutoAttach", "Fetch.enable", "Target.setAutoAttach", "Runtime.enable", "Network.enable", "Runtime.runIfWaitingForDebugger"}[:tc.want] {
				require.Contains(t, socket.sent[i], method)
			}
			require.Equal(t, tc.name == "ready", g.session("sw").isReady())
		})
	}
}
