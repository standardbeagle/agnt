package proxy

import (
	"encoding/json"
	"fmt"
	"net/http"

	"github.com/standardbeagle/agnt/internal/debug"
)

// mocksPrefix is where the page reaches the project's mock services. It is the
// same as mocks.WebPrefix (checked by that package's tests): internal/mocks
// uses this package's chaos engine, so it cannot be imported here.
const mocksPrefix = "/__devtool_mocks/"

// MockServices is a project's mocks as the proxy uses them.
type MockServices interface {
	// RewriteHTML points a page's provider script tags at the stand-ins.
	RewriteHTML(body []byte) []byte
	// HeadJS runs before the app's scripts in a content frame.
	HeadJS() string
	ServeWeb(w http.ResponseWriter, r *http.Request)
	PanelState() any
	Panel(action string, params map[string]any) (any, error)
}

type proxyMocks struct{ MockServices }

// SetMocks installs the project's mocks on the proxy, or removes them with
// nil, and tells the open panels.
func (ps *ProxyServer) SetMocks(m MockServices) {
	var next *proxyMocks
	if m != nil {
		next = &proxyMocks{m}
	}
	if prev := ps.mocks.Swap(next); prev == nil && next == nil {
		return
	}
	ps.BroadcastMocksState()
}

// mocksStateFrame is the mocks_state frame: the tab exists while active.
func (ps *ProxyServer) mocksStateFrame() []byte {
	var st any = map[string]bool{"active": false}
	if m := ps.mocks.Load(); m != nil {
		st = m.PanelState()
	}
	b, err := json.Marshal(map[string]any{"type": "mocks_state", "payload": st})
	if err != nil {
		debug.Error("proxy", "mocks_state: %v", err)
		return nil
	}
	return b
}

// BroadcastMocksState sends the counts to the trusted browser clients.
func (ps *ProxyServer) BroadcastMocksState() {
	if frame := ps.mocksStateFrame(); frame != nil {
		ps.broadcastTrusted(frame)
	}
}

// serveMocks hands a page's calls to the mocks. Trusted callers only: the
// mocks answer anyone who reaches them, and a visitor on a public tunnel must
// not be able to mark an order paid.
func (ps *ProxyServer) serveMocks(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if !ps.httpCallerTrusted(r) {
		http.Error(w, "agnt mocks: "+privilegedRefusalMessage, http.StatusForbidden)
		return
	}
	m := ps.mocks.Load()
	if m == nil {
		http.Error(w, "agnt mocks: not on for this project (add a mocks block to .agnt.kdl)", http.StatusNotFound)
		return
	}
	m.ServeWeb(w, r)
}

// handleMocksRequestMsg serves the Mocks tab. The control WebSocket's trust
// verdict gates all of it.
func (c *wsConnState) handleMocksRequestMsg(msg *wsMessage) {
	requestID := getStringField(msg.Data, "request_id")
	if c.refusePrivileged("mocks_request") {
		writeControlResponse(c.asyncConn, "mocks_response", requestID, nil, privilegedRefusalMessage)
		return
	}
	c.spawnHandler(func() {
		var result any
		err := fmt.Errorf("the mocks are not on for this project")
		if m := c.ps.mocks.Load(); m != nil {
			result, err = m.Panel(getStringField(msg.Data, "action"), getMapField(msg.Data, "params"))
		}
		text := ""
		if err != nil {
			text = err.Error()
		}
		writeControlResponse(c.asyncConn, "mocks_response", requestID, result, text)
	})
}
