package daemon

import (
	"encoding/json"
	"io"
	"testing"
	"time"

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
		`{"method":"Fetch.requestPaused","sessionId":"child","params":{"requestId":"a","resourceType":"Fetch","request":{"url":"http://other.test/data?secret","method":"GET"}}}`,
		`{"method":"Fetch.requestPaused","sessionId":"child","params":{"requestId":"b","resourceType":"Fetch","request":{"url":"http://app.test/save","method":"POST"}}}`,
	}}
	var blocked []string
	g := guardedCrawl("http://app.test", func(raw string) { blocked = append(blocked, raw) }, func(s string) { t.Fatal(s) })
	require.ErrorIs(t, g.serve(socket, "root", make(chan struct{})), io.EOF)
	require.Len(t, socket.sent, 6)
	require.JSONEq(t, `{"id":1,"method":"Target.setAutoAttach","params":{"autoAttach":true,"waitForDebuggerOnStart":true,"flatten":true}}`, socket.sent[0])
	require.JSONEq(t, `{"id":2,"sessionId":"child","method":"Fetch.enable","params":{"handleAuthRequests":false,"patterns":[{"urlPattern":"*","requestStage":"Request"}]}}`, socket.sent[1])
	require.JSONEq(t, `{"id":3,"sessionId":"child","method":"Target.setAutoAttach","params":{"autoAttach":true,"waitForDebuggerOnStart":true,"flatten":true}}`, socket.sent[2])
	require.JSONEq(t, `{"id":4,"sessionId":"child","method":"Runtime.runIfWaitingForDebugger","params":{}}`, socket.sent[3])
	for _, msg := range socket.sent {
		require.NotContains(t, msg, "Fetch.continueRequest")
	}
	require.JSONEq(t, `{"id":5,"sessionId":"child","method":"Fetch.failRequest","params":{"requestId":"a","errorReason":"BlockedByClient"}}`, socket.sent[4])
	require.JSONEq(t, `{"id":6,"sessionId":"child","method":"Fetch.failRequest","params":{"requestId":"b","errorReason":"BlockedByClient"}}`, socket.sent[5])
	require.Equal(t, []string{"http://other.test/data", "http://app.test/save"}, blocked)
}
