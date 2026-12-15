package proxy

import (
	"path/filepath"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/testutil/sockdir"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Every design-mode message that carries a client_id gets exactly one
// panel_ack naming what happened to it, so design mode's status line and ship
// receipt say "sent", "saved" or "not sent" from fact rather than hope.
func TestDesignMessages_AckReportsDelivery(t *testing.T) {
	_, liveSock := startOverlayCapture(t)
	deadSock := filepath.Join(sockdir.Short(t), "gone.sock")

	handlers := map[string]func(*wsConnState, *wsMessage){
		"design_state":   (*wsConnState).handleDesignState,
		"design_request": (*wsConnState).handleDesignRequest,
		"design_chat":    (*wsConnState).handleDesignChat,
		"design_edit":    (*wsConnState).handleDesignEdit,
	}
	cases := []struct {
		name     string
		trusted  bool
		endpoint string
		status   string
		reason   string
	}{
		{"delivered to a bound session", true, liveSock, panelDelivered, ""},
		{"logged without a session", true, "", panelLogged, ""},
		{"failed when the session is gone", true, deadSock, panelFailed, "your AI session did not accept it"},
		{"failed for an untrusted caller", false, liveSock, panelFailed, privilegedRefusalMessage},
	}
	for typ, handle := range handlers {
		for _, tc := range cases {
			t.Run(typ+"/"+tc.name, func(t *testing.T) {
				ps := newGateProxy(t)
				ps.overlayNotifier.SetEndpoint(tc.endpoint)
				c, stub := newGateConn(t, ps, tc.trusted)
				handle(c, &wsMessage{Type: typ, Data: map[string]interface{}{
					"client_id": "d-1", "selector": ".card", "message": "tighter",
				}})
				acks := func() []map[string]interface{} {
					var out []map[string]interface{}
					for _, f := range stub.frames(t) {
						if f["type"] == "panel_ack" {
							out = append(out, f)
						}
					}
					return out
				}
				require.Eventually(t, func() bool { return len(acks()) > 0 }, 2*time.Second, 5*time.Millisecond)
				got := acks()
				require.Len(t, got, 1, "exactly one ack per message")
				assert.Equal(t, "d-1", got[0]["client_id"])
				assert.Equal(t, tc.status, got[0]["status"])
				if tc.reason == "" {
					assert.NotContains(t, got[0], "error")
				} else {
					assert.Equal(t, tc.reason, got[0]["error"])
				}
			})
		}
	}
}
