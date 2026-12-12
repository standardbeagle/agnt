package daemon

import (
	"encoding/json"
	"errors"

	"github.com/standardbeagle/agnt/internal/proxy"
	hubpkg "github.com/standardbeagle/go-cli-server/hub"
	hubproto "github.com/standardbeagle/go-cli-server/protocol"
)

// Replaytest recording verbs (proxy/replay_recorder.go). ID-scoped like the
// flow verbs: the proxy is resolved through getSessionScoped. The licence gate
// is the `replaytest` MCP tool's.

// replayStartRequest is the REPLAY-START payload.
type replayStartRequest struct {
	Name string `json:"name"`
}

// hubHandleProxyReplayStart handles PROXY REPLAY-START <id> {name}.
func (d *Daemon) hubHandleProxyReplayStart(conn *hubpkg.Connection, cmd *hubproto.Command) error {
	if len(cmd.Args) < 1 {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "PROXY REPLAY-START requires: <id>")
	}
	p, err := getSessionScoped(d, conn, cmd.Args[0], d.proxym.GetWithPathFilter)
	if err != nil {
		return conn.WriteErr(hubproto.ErrNotFound, err.Error())
	}
	req, err := unmarshalCommand[replayStartRequest](cmd)
	if err != nil {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "invalid replay start payload: "+err.Error())
	}
	if req.Name == "" {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "replay recording name is required")
	}
	if err := p.StartReplayRecording(req.Name); err != nil {
		if errors.Is(err, proxy.ErrReplayActive) {
			return conn.WriteErr(hubproto.ErrAlreadyExists, err.Error())
		}
		return conn.WriteErr(hubproto.ErrInternal, err.Error())
	}
	data, _ := json.Marshal(map[string]any{"success": true, "proxy_id": p.ID, "name": req.Name})
	return conn.WriteJSON(data)
}

// hubHandleProxyReplayStop handles PROXY REPLAY-STOP <id> <name>; replies with the
// recording.
func (d *Daemon) hubHandleProxyReplayStop(conn *hubpkg.Connection, cmd *hubproto.Command) error {
	if len(cmd.Args) != 2 {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "PROXY REPLAY-STOP requires: <id> <name>")
	}
	p, err := getSessionScoped(d, conn, cmd.Args[0], d.proxym.GetWithPathFilter)
	if err != nil {
		return conn.WriteErr(hubproto.ErrNotFound, err.Error())
	}
	rec, err := p.StopReplayRecording(cmd.Args[1])
	if err != nil {
		return conn.WriteErr(hubproto.ErrNotFound, err.Error()+" (a proxy restart discards a running recording)")
	}
	data, err := json.Marshal(rec)
	if err != nil {
		return conn.WriteErr(hubproto.ErrInternal, "encode recording: "+err.Error())
	}
	return conn.WriteJSON(data)
}
