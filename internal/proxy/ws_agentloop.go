package proxy

import (
	"encoding/json"

	"github.com/standardbeagle/agnt/internal/debug"
)

// AgentLoopItem is one incident shown on the page: the headline the agent's
// digest leads with, so the developer sees what agnt caught in the same words.
type AgentLoopItem struct {
	Fingerprint string `json:"fp"`
	Source      string `json:"source"`
	Severity    string `json:"severity"`
	Count       int    `json:"count"`
	Title       string `json:"title"`
	Detail      string `json:"detail,omitempty"`
	Method      string `json:"method,omitempty"`
	Path        string `json:"path,omitempty"`
	Status      int    `json:"status,omitempty"`
	// FirstSeen is the incident's first occurrence, unix milliseconds. The
	// page's agent-loop card only claims "Verified fixed" for a success from a
	// different page load than the failure; an incident first seen before the
	// succeeding load started came from an earlier load.
	FirstSeen int64 `json:"first_seen,omitempty"`
	// Summary is the incident's short raw text as the agent's digest carries
	// it (the error message, the response body excerpt). The card shows it
	// under Details.
	Summary string `json:"summary,omitempty"`
}

// AgentLoopEvent is the agent_loop frame: what the incident pipeline did with
// this proxy's incidents. It is built only from pipeline events — a ping the
// pinger emitted (Kind "incident", Delivery says what became of it) or a read
// of the session's inbox (Kind "pulled") — so the page never claims a state
// the daemon did not reach.
type AgentLoopEvent struct {
	Kind string `json:"kind"` // "incident" | "pulled" | "resolved"
	// Delivery is set on "incident": "sent" (handed to the session's agent
	// connector), "paused" (forwarding paused: recorded, not pushed) or
	// "inbox" (alerts.push leaves this connector off: recorded, not pushed).
	Delivery string `json:"delivery,omitempty"`
	// Via names the connector a "sent" digest went down: "mcp" or "stdin".
	Via string `json:"via,omitempty"`
	// Items are the incidents' headlines: on "incident" the ping's, on
	// "pulled" those of the entries the read returned.
	Items []AgentLoopItem `json:"items,omitempty"`
	// Fingerprints lists, on "pulled", the incidents the read returned.
	Fingerprints []string `json:"fingerprints,omitempty"`
	// Reason is set on "resolved" (the daemon retired these build failures):
	// "rebuilt" (the build tool printed a clean-build line), "loaded" (the
	// dev server answered the failing source without an error) or "stopped"
	// (the process was stopped: cleared, not fixed).
	Reason string `json:"reason,omitempty"`
	// Evidence is the observation behind a "resolved": the build tool's own
	// success line ("built in 9ms.") or the clean response.
	Evidence string `json:"evidence,omitempty"`
}

// BroadcastAgentLoop pushes an agent_loop frame to the trusted browser
// clients (agent-loop.js renders it). Incident text is operator material — a
// request path, an upstream error body — so a visitor on a public tunnel is
// not sent it. Returns the number of clients reached.
func (ps *ProxyServer) BroadcastAgentLoop(ev AgentLoopEvent) int {
	data, err := json.Marshal(map[string]interface{}{"type": "agent_loop", "payload": ev})
	if err != nil {
		debug.Error("proxy", "BroadcastAgentLoop: marshal failed: %v", err)
		return 0
	}
	return ps.broadcastTrusted(data)
}
