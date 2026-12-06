package proxy

import (
	"encoding/json"
	"time"
	"unicode/utf8"

	"github.com/standardbeagle/agnt/internal/debug"
)

// Frames that let the floating panel show the agent's side of a request with
// observed facts only (indicator-thread.js):
//
//   panel_read  — a proxylog read returned these panel messages, so the agent
//                 (or whatever reads the log for it) has picked them up.
//   exec_done   — the page answered one of the agent's proxy execs and the
//                 agent received that answer: how long it took, whether it
//                 threw, and the first execDoneResultMax bytes of the value.
//
// Both carry the agent's or the page's own material, so they go to trusted
// connections only, like every other agent-loop frame.

// execDoneResultMax caps the result text an exec_done frame carries. The panel
// reads small JSON verdicts ({count: 5}, {total: 2100, diff: 450}); a large
// result is summarised by its size instead.
const execDoneResultMax = 2048

// maxPanelReadIDs caps the client ids one panel_read frame names.
const maxPanelReadIDs = 50

// BroadcastPanelRead tells the trusted pages that a read of the proxy log
// returned the panel messages with these client ids. Empty ids are skipped;
// nothing is sent when none remain. Returns the number of clients reached.
func (ps *ProxyServer) BroadcastPanelRead(clientIDs []string) int {
	ids := make([]string, 0, len(clientIDs))
	seen := make(map[string]bool, len(clientIDs))
	for _, id := range clientIDs {
		if id == "" || seen[id] || len(id) > 64 {
			continue
		}
		seen[id] = true
		ids = append(ids, id)
		if len(ids) == maxPanelReadIDs {
			break
		}
	}
	if len(ids) == 0 {
		return 0
	}
	data, err := json.Marshal(map[string]interface{}{"type": "panel_read", "client_ids": ids})
	if err != nil {
		debug.Error("proxy", "BroadcastPanelRead: marshal failed: %v", err)
		return 0
	}
	return ps.broadcastTrusted(data)
}

// PanelReadClientIDs lists the client ids of the panel messages among entries.
func PanelReadClientIDs(entries []LogEntry) []string {
	var ids []string
	for _, e := range entries {
		if e.Type == LogTypePanelMessage && e.PanelMessage != nil && e.PanelMessage.ClientID != "" {
			ids = append(ids, e.PanelMessage.ClientID)
		}
	}
	return ids
}

// broadcastExecDone announces to the trusted pages that the agent received the
// page's answer to exec execID. inline is false when the result was too large
// to keep in the log (saved to a file), in which case only its size is sent.
func (ps *ProxyServer) broadcastExecDone(execID string, inline bool, result, execErr string, d time.Duration) int {
	frame := map[string]interface{}{
		"type": "exec_done",
		"id":   execID,
		"ok":   execErr == "",
		"ms":   d.Milliseconds(),
		"size": len(result),
	}
	if inline && result != "" {
		text, cut := clipUTF8(result, execDoneResultMax)
		frame["result"] = text
		if cut {
			frame["truncated"] = true
		}
	}
	if execErr != "" {
		first := execErr
		for i, r := range execErr {
			if r == '\n' {
				first = execErr[:i]
				break
			}
		}
		first, _ = clipUTF8(first, 200)
		frame["error"] = first
	}
	data, err := json.Marshal(frame)
	if err != nil {
		debug.Error("proxy", "broadcastExecDone: marshal failed: %v", err)
		return 0
	}
	return ps.broadcastTrusted(data)
}

// clipUTF8 returns s cut to at most max bytes on a rune boundary, and whether
// it was cut.
func clipUTF8(s string, max int) (string, bool) {
	if len(s) <= max {
		return s, false
	}
	cut := max
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return s[:cut], true
}
