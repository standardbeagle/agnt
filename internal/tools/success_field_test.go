//go:build !windows

package tools

import (
	"bufio"
	"context"
	"encoding/json"
	"net"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/go-cli-server/protocol"
	"github.com/standardbeagle/go-sdk/mcp"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// TestSuccessFieldReachesClient reads the JSON an MCP client receives. An action
// with an outcome must say `success` either way: the field was dropped when it
// was false, so a partial failure looked like a reply that says nothing about
// success. An action that only reads has no outcome and leaves the field out.
//
// The daemon is a stub hub, because the real one reports most of these failures
// only when a process refuses to die.
func TestSuccessFieldReachesClient(t *testing.T) {
	const absent = "absent"
	tests := []struct {
		name  string
		tool  string
		args  map[string]any
		reply string // the hub's JSON; empty means a plain OK
		want  any    // true, false or absent
	}{
		{"stop_all partial", "daemon", map[string]any{"action": "stop_all"}, `{"processes_stopped":1,"processes_failed":1}`, false},
		{"stop_all", "daemon", map[string]any{"action": "stop_all"}, `{"processes_stopped":2}`, true},
		{"restart_all process failed", "daemon", map[string]any{"action": "restart_all"}, `{"processes_failed":1}`, false},
		{"restart_all proxy failed", "daemon", map[string]any{"action": "restart_all"}, `{"proxies_failed":1}`, false},
		{"restart_all", "daemon", map[string]any{"action": "restart_all"}, `{"processes_restarted":1}`, true},
		{"doctor error", "daemon", map[string]any{"action": "doctor"}, `{"status":"error"}`, false},
		{"doctor ok", "daemon", map[string]any{"action": "doctor"}, `{"status":"ok"}`, true},
		{"startup_log", "daemon", map[string]any{"action": "startup_log"}, `{"entries":[]}`, true},
		{"daemon start", "daemon", map[string]any{"action": "start"}, ``, true},
		{"daemon status", "daemon", map[string]any{"action": "status"}, ``, absent},
		{"daemon info", "daemon", map[string]any{"action": "info"}, `{"version":"test"}`, absent},

		{"navigate failed", "automation", map[string]any{"action": "navigate", "session_id": "a", "url": "http://localhost"}, `{"success":false}`, false},
		{"navigate", "automation", map[string]any{"action": "navigate", "session_id": "a", "url": "http://localhost"}, `{"success":true}`, true},
		{"evaluate failed", "automation", map[string]any{"action": "evaluate", "session_id": "a", "script": "1"}, `{"success":false}`, false},
		{"evaluate", "automation", map[string]any{"action": "evaluate", "session_id": "a", "script": "1"}, `{"success":true,"result":1}`, true},
		{"screenshot", "automation", map[string]any{"action": "screenshot", "session_id": "a"}, `{"path":"a.png"}`, true},
		{"automation stop", "automation", map[string]any{"action": "stop", "id": "a"}, ``, true},
		{"automation status", "automation", map[string]any{"action": "status", "id": "a"}, `{"id":"a"}`, absent},
		{"automation list", "automation", map[string]any{"action": "list"}, `{"sessions":[]}`, absent},

		{"send failed", "session", map[string]any{"action": "send", "code": "c", "message": "m"}, `{"success":false}`, false},
		{"send", "session", map[string]any{"action": "send", "code": "c", "message": "m"}, `{"success":true}`, true},
		{"schedule failed", "session", map[string]any{"action": "schedule", "code": "c", "duration": "5m", "message": "m"}, `{"success":false}`, false},
		{"schedule", "session", map[string]any{"action": "schedule", "code": "c", "duration": "5m", "message": "m"}, `{"success":true}`, true},
		{"cancel", "session", map[string]any{"action": "cancel", "task_id": "t"}, ``, true},
		{"session list", "session", map[string]any{"action": "list"}, `{"sessions":[]}`, absent},
		{"session get", "session", map[string]any{"action": "get", "code": "c"}, `{"code":"c"}`, absent},
		{"session tasks", "session", map[string]any{"action": "tasks"}, `{"tasks":[]}`, absent},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := callThroughClient(t, tt.reply, tt.tool, tt.args)
			value, present := got["success"]
			if tt.want == absent {
				assert.False(t, present, "success = %v, want the field left out", value)
				return
			}
			require.True(t, present, "the client got no success field: %v", got)
			assert.Equal(t, tt.want, value)
		})
	}
}

// callThroughClient calls one tool over an MCP connection, with a stub hub that
// gives every command the same reply, and returns the structured content as the
// client decodes it.
func callThroughClient(t *testing.T, reply, tool string, args map[string]any) map[string]any {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(cancel)

	sock := shortDemoSock(t)
	ln, err := net.Listen("unix", sock)
	require.NoError(t, err)
	t.Cleanup(func() { _ = ln.Close() })
	go serveReply(ln, reply)

	dt := NewDaemonTools(daemonclient.AutoStartConfig{SocketPath: sock}, "")
	dt.SetNoAutoAttach(true)
	t.Cleanup(func() { _ = dt.Close() })

	server := mcp.NewServer(&mcp.Implementation{Name: "agnt", Version: "test"}, nil)
	RegisterDaemonManagementTool(server, dt)
	RegisterAutomationTool(server, dt)
	RegisterSessionTool(server, dt)

	clientTransport, serverTransport := mcp.NewInMemoryTransports()
	ss, err := server.Connect(ctx, serverTransport, nil)
	require.NoError(t, err)
	t.Cleanup(func() { _ = ss.Close() })
	cs, err := mcp.NewClient(&mcp.Implementation{Name: "client", Version: "test"}, nil).Connect(ctx, clientTransport, nil)
	require.NoError(t, err)
	t.Cleanup(func() { _ = cs.Close() })

	res, err := cs.CallTool(ctx, &mcp.CallToolParams{Name: tool, Arguments: args})
	require.NoError(t, err)
	require.False(t, res.IsError, "tool error: %v", res.Content)

	raw, err := json.Marshal(res.StructuredContent)
	require.NoError(t, err)
	var got map[string]any
	require.NoError(t, json.Unmarshal(raw, &got))
	require.NotNil(t, got, "no structured content")
	return got
}

// serveReply answers every command with reply, or with OK when it is empty.
func serveReply(ln net.Listener, reply string) {
	for {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		go func() {
			defer c.Close()
			r, w := bufio.NewReader(c), protocol.NewWriter(c)
			var frame strings.Builder
			for {
				b, err := r.ReadByte()
				if err != nil {
					return
				}
				frame.WriteByte(b)
				if !strings.HasSuffix(frame.String(), protocol.CommandTerminator) {
					continue
				}
				frame.Reset()
				if reply == "" {
					err = w.WriteOK("")
				} else {
					err = w.WriteJSON([]byte(reply))
				}
				if err != nil {
					return
				}
			}
		}()
	}
}
