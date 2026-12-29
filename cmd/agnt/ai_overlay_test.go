package main

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/standardbeagle/agnt/internal/agentmsg"
)

func proxyEvent(t *testing.T, typ string, data any) agentmsg.Event {
	t.Helper()
	raw, err := json.Marshal(data)
	if err != nil {
		t.Fatalf("marshal event data: %v", err)
	}
	return agentmsg.Event{Type: typ, ProxyID: "dev", Data: raw}
}

// newTestAIOverlay builds an AIOverlay with no listener: processProxyEvent and
// the queue need none.
func newTestAIOverlay(queue int) *AIOverlay {
	return &AIOverlay{messages: make(chan aiOverlayMessage, queue)}
}

func drainAI(a *AIOverlay) []aiOverlayMessage {
	var out []aiOverlayMessage
	for {
		select {
		case m := <-a.messages:
			out = append(out, m)
		default:
			return out
		}
	}
}

// An error event is the digest's to deliver (through /inject); an explicit user
// action is always delivered here, marked protected.
func TestAIOverlayQueuesUserActionsOnly(t *testing.T) {
	a := newTestAIOverlay(8)
	a.processProxyEvent(proxyEvent(t, "browser_error", map[string]any{"message": "TypeError: x is undefined"}))
	a.processProxyEvent(proxyEvent(t, "sketch", map[string]any{"file_path": "/tmp/s.png", "description": "move this"}))
	got := drainAI(a)
	if len(got) != 1 || !got[0].protected || !strings.Contains(got[0].text, "move this") {
		t.Fatalf("got %+v, want exactly the sketch, protected", got)
	}
}

// TestAIOverlayCountsQueueOverflow: a full queue drops the message but the
// loss is counted for the consumer to report, not left in the debug log.
func TestAIOverlayCountsQueueOverflow(t *testing.T) {
	a := newTestAIOverlay(2)
	for i := 0; i < 5; i++ {
		a.enqueue(aiOverlayMessage{text: "m", protected: true})
	}
	if got := a.TakeDropped(); got != 3 {
		t.Fatalf("TakeDropped = %d, want 3", got)
	}
	if got := a.TakeDropped(); got != 0 {
		t.Fatalf("TakeDropped did not reset: %d", got)
	}
}
