package daemon

import (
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
		`{"method":"Fetch.requestPaused","sessionId":"child","params":{"requestId":"a","resourceType":"Fetch","request":{"url":"http://other.test/data?secret","method":"GET"}}}`,
		`{"method":"Fetch.requestPaused","sessionId":"child","params":{"requestId":"b","resourceType":"Fetch","request":{"url":"http://app.test/save","method":"POST"}}}`,
	}}
	var blocked []string
	g := guardedCrawl("http://app.test", func(raw string) { blocked = append(blocked, raw) }, func(s string) { t.Fatal(s) })
	require.ErrorIs(t, g.serve(socket, "root", make(chan struct{})), io.EOF)
	require.Len(t, socket.sent, 7)
	require.JSONEq(t, `{"id":1,"method":"Target.setAutoAttach","params":{"autoAttach":true,"waitForDebuggerOnStart":true,"flatten":true}}`, socket.sent[0])
	require.JSONEq(t, `{"id":2,"sessionId":"child","method":"Fetch.enable","params":{"handleAuthRequests":false,"patterns":[{"urlPattern":"*","requestStage":"Request"}]}}`, socket.sent[1])
	require.Contains(t, socket.sent[2], "Network.enable")
	require.JSONEq(t, `{"id":4,"sessionId":"child","method":"Target.setAutoAttach","params":{"autoAttach":true,"waitForDebuggerOnStart":true,"flatten":true}}`, socket.sent[3])
	require.JSONEq(t, `{"id":5,"sessionId":"child","method":"Runtime.runIfWaitingForDebugger","params":{}}`, socket.sent[4])
	for _, msg := range socket.sent {
		require.NotContains(t, msg, "Fetch.continueRequest")
	}
	require.JSONEq(t, `{"id":6,"sessionId":"child","method":"Fetch.failRequest","params":{"requestId":"a","errorReason":"BlockedByClient"}}`, socket.sent[5])
	require.JSONEq(t, `{"id":7,"sessionId":"child","method":"Fetch.failRequest","params":{"requestId":"b","errorReason":"BlockedByClient"}}`, socket.sent[6])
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

func TestCrawlWebSocketStops(t *testing.T) {
	for _, mode := range []crawlsafe.State{crawlsafe.Guarded, crawlsafe.Breakable} {
		socket := &scriptedGuardSocket{events: []string{
			`{"method":"Network.webSocketCreated","params":{"url":"ws://app.test/socket"}}`,
			`{"method":"Network.webSocketCreated","params":{"url":"ws://other.test/socket"}}`,
		}}
		var stopped string
		g := guardedCrawl("http://app.test", func(string) {}, func(reason string) { stopped = reason })
		if mode == crawlsafe.Breakable {
			g = breakableCrawl("http://app.test", "", nil, []string{"http://other.test"}, g.blocked, g.stop)
		}
		require.ErrorContains(t, g.serve(socket, "root", make(chan struct{})), "WebSocket")
		require.Contains(t, stopped, "other.test")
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
	require.Empty(t, newCrawlBrowser("", nil).Config().ExtraFlags)
	s := newCrawlBrowser("", crawlsafe.Pins{"app.test": {"::1", "127.0.0.2"}})
	require.Equal(t, "MAP app.test 127.0.0.2", s.Config().ExtraFlags["host-resolver-rules"])
}
