package daemon

import (
	"encoding/json"
	"errors"

	"github.com/standardbeagle/agnt/internal/proxy"
	hubpkg "github.com/standardbeagle/go-cli-server/hub"
	hubproto "github.com/standardbeagle/go-cli-server/protocol"
)

// Flow recording verbs (docs/design/2026-12-09-flow-history-pro.md). ID-scoped
// like PROXY TOAST: the proxy is resolved through getSessionScoped. The licence
// gate is the `flow` MCP tool's — the daemon holds no licence state.

// flowStartRequest is the FLOW-START payload.
type flowStartRequest struct {
	Name string `json:"name"`
}

// hubHandleProxyFlowStart handles PROXY FLOW-START <id> {name}.
func (d *Daemon) hubHandleProxyFlowStart(conn *hubpkg.Connection, cmd *hubproto.Command) error {
	if len(cmd.Args) < 1 {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "PROXY FLOW-START requires: <id>")
	}
	p, err := getSessionScoped(d, conn, cmd.Args[0], d.proxym.GetWithPathFilter)
	if err != nil {
		return conn.WriteErr(hubproto.ErrNotFound, err.Error())
	}
	req, err := unmarshalCommand[flowStartRequest](cmd)
	if err != nil {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "invalid flow start payload: "+err.Error())
	}
	if req.Name == "" {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "flow name is required")
	}
	if err := p.StartFlow(req.Name); err != nil {
		if errors.Is(err, proxy.ErrFlowActive) {
			return conn.WriteErr(hubproto.ErrAlreadyExists, err.Error())
		}
		return conn.WriteErr(hubproto.ErrInternal, err.Error())
	}
	data, _ := json.Marshal(map[string]any{"success": true, "proxy_id": p.ID, "name": req.Name})
	return conn.WriteJSON(data)
}

// hubHandleProxyFlowStop handles PROXY FLOW-STOP <id>; replies with the
// recording.
func (d *Daemon) hubHandleProxyFlowStop(conn *hubpkg.Connection, cmd *hubproto.Command) error {
	if len(cmd.Args) < 1 {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "PROXY FLOW-STOP requires: <id>")
	}
	p, err := getSessionScoped(d, conn, cmd.Args[0], d.proxym.GetWithPathFilter)
	if err != nil {
		return conn.WriteErr(hubproto.ErrNotFound, err.Error())
	}
	rec, err := p.StopFlow()
	if err != nil {
		return conn.WriteErr(hubproto.ErrNotFound, err.Error()+" (a proxy restart discards a running recording)")
	}
	data, err := json.Marshal(rec)
	if err != nil {
		return conn.WriteErr(hubproto.ErrInternal, "encode recording: "+err.Error())
	}
	return conn.WriteJSON(data)
}

// hubHandleProxyFlowStatus handles PROXY FLOW-STATUS <id>.
func (d *Daemon) hubHandleProxyFlowStatus(conn *hubpkg.Connection, cmd *hubproto.Command) error {
	if len(cmd.Args) < 1 {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "PROXY FLOW-STATUS requires: <id>")
	}
	p, err := getSessionScoped(d, conn, cmd.Args[0], d.proxym.GetWithPathFilter)
	if err != nil {
		return conn.WriteErr(hubproto.ErrNotFound, err.Error())
	}
	st := p.FlowStatus()
	data, _ := json.Marshal(map[string]any{"recording": st != nil, "status": st})
	return conn.WriteJSON(data)
}
