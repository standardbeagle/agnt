package proxy

import (
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// A panel message is logged with the client id the panel put on it, so a
// later proxylog read can name it back to the panel.
func TestPanelMessage_LogsClientID(t *testing.T) {
	ps := newGateProxy(t)
	page, _ := registerConn(t, ps, "conn-page", true)
	dispatch(page, &wsMessage{Type: "panel_message", Data: map[string]interface{}{
		"payload": map[string]interface{}{"client_id": "m-abc-123", "message": "the total is wrong"},
	}})
	entries := ps.Logger().Query(LogFilter{Types: []LogEntryType{LogTypePanelMessage}})
	require.Len(t, entries, 1)
	assert.Equal(t, "m-abc-123", entries[0].PanelMessage.ClientID)
	assert.Equal(t, []string{"m-abc-123"}, PanelReadClientIDs(entries))
}

// panel_read names the messages a read returned, deduplicated, to trusted
// pages only; with no ids nothing is sent.
func TestBroadcastPanelRead_TrustedOnlyAndDeduped(t *testing.T) {
	ps := newGateProxy(t)
	_, pageStub := registerConn(t, ps, "conn-page", true)
	_, visitorStub := registerConn(t, ps, "conn-visitor", false)

	assert.Zero(t, ps.BroadcastPanelRead(nil))
	assert.Zero(t, ps.BroadcastPanelRead([]string{""}))
	assert.Equal(t, 1, ps.BroadcastPanelRead([]string{"m-1", "", "m-2", "m-1"}))

	require.Eventually(t, func() bool { return len(framesOfType(t, pageStub, "panel_read")) == 1 },
		3*time.Second, 5*time.Millisecond)
	f := framesOfType(t, pageStub, "panel_read")[0]
	assert.Equal(t, []interface{}{"m-1", "m-2"}, f["client_ids"])
	assert.Zero(t, visitorStub.count(), "an untrusted connection must not learn what the agent read")
}

// When the agent receives the page's answer to its exec, the trusted pages
// are told: the id, ok, duration and the (capped) result text. A result
// from a connection the exec was not sent to announces nothing.
func TestExecDone_AnnouncedOnlyForADeliveredAnswer(t *testing.T) {
	ps := newGateProxy(t)
	page, pageStub := registerConn(t, ps, "conn-page", true)
	_, visitorStub := registerConn(t, ps, "conn-visitor", false)

	execID, resultCh, err := ps.ExecuteJavaScript("JSON.stringify({count: 5})")
	require.NoError(t, err)
	late, _ := registerConn(t, ps, "conn-late", true)
	dispatch(late, executionReply(execID, `{"count":0}`))
	assert.Empty(t, framesOfType(t, pageStub, "exec_done"), "a refused answer must not be announced")

	dispatch(page, &wsMessage{Type: "execution", Data: map[string]interface{}{
		"exec_id": execID, "result": `{"count":5}`, "duration": float64(38),
	}})
	select {
	case <-resultCh:
	case <-time.After(3 * time.Second):
		t.Fatal("result not delivered")
	}
	require.Eventually(t, func() bool { return len(framesOfType(t, pageStub, "exec_done")) == 1 },
		3*time.Second, 5*time.Millisecond)
	f := framesOfType(t, pageStub, "exec_done")[0]
	assert.Equal(t, execID, f["id"])
	assert.Equal(t, true, f["ok"])
	assert.Equal(t, float64(38), f["ms"])
	assert.Equal(t, `{"count":5}`, f["result"])
	assert.Nil(t, f["truncated"])
	for _, vf := range visitorStub.frames(t) {
		assert.NotEqual(t, "exec_done", vf["type"], "an untrusted connection must not see exec results")
	}
}

// A long result is cut on a rune boundary and marked truncated (the panel
// never parses a partial value); an error sends its first line only.
func TestExecDone_TruncatesAndSummarisesErrors(t *testing.T) {
	ps := newGateProxy(t)
	_, pageStub := registerConn(t, ps, "conn-page", true)
	long := strings.Repeat("é", execDoneResultMax) // 2 bytes per rune
	ps.broadcastExecDone("exec-1", true, long, "", 0)
	ps.broadcastExecDone("exec-2", true, "", "TypeError: x is null\n    at eval", 0)
	ps.broadcastExecDone("exec-3", false, long, "", 0)
	require.Eventually(t, func() bool { return len(framesOfType(t, pageStub, "exec_done")) == 3 },
		3*time.Second, 5*time.Millisecond)
	fs := framesOfType(t, pageStub, "exec_done")
	got := fs[0]["result"].(string)
	assert.LessOrEqual(t, len(got), execDoneResultMax)
	assert.True(t, strings.HasSuffix(got, "é"), "cut on a rune boundary")
	assert.Equal(t, true, fs[0]["truncated"])
	assert.Equal(t, false, fs[1]["ok"])
	assert.Equal(t, "TypeError: x is null", fs[1]["error"])
	assert.Nil(t, fs[2]["result"], "a result saved to a file is summarised by size only")
	assert.Equal(t, float64(len(long)), fs[2]["size"])
}
