package daemon

import (
	"time"

	"github.com/standardbeagle/agnt/internal/incident"
	"github.com/standardbeagle/agnt/internal/proxy"
)

// broadcastIncidentDigest is the one emit point for an agent-directed incident
// ping. It fans the ping out to STREAM-EVENTS subscribers as a synthetic
// incident_digest LogEntry, the cross-process transport for the agent-inbound
// queue; the compact text rides in Custom.Message and level is the severity.
//
// sessionCode scopes the digest to one agent's inbox (streamFilter.session), so
// two agents in one checkout do not see each other's pings; empty leaves it
// project-scoped. The sender never picks a transport: via is the session's
// connector (see connectorFor), and each front end acts only on its own. Empty
// via leaves the digest unrouted (observers only).
func (d *Daemon) broadcastIncidentDigest(level, projectPath, sessionCode, via string, payload incident.PingPayload) {
	if d.eventHub == nil {
		return
	}
	// Never broadcast a digest unscoped: an empty project path disables the
	// project filter in BroadcastLogEntryForProject and would leak this
	// session's pings to every other project. Callers must resolve the owning
	// project first; drop defensively if they didn't.
	if projectPath == "" {
		return
	}
	entry := proxy.LogEntry{
		Type: proxy.LogTypeIncidentDigest,
		Custom: &proxy.CustomLog{
			Level:   level,
			Message: incident.CompactDigestText(payload),
			// The structured ping rides along for consumers that can render
			// more than the one-line text: with channel mode on, the MCP
			// process delivers the digest as a channel event and lists the top
			// incidents from this.
			Data: map[string]interface{}{
				incident.DigestPayloadKey: payload,
				incident.DigestKindKey:    incident.DigestKindAgentMessage,
			},
		},
	}
	if sessionCode != "" {
		entry.Custom.Data[incident.DigestSessionKey] = sessionCode
	}
	if via != "" {
		entry.Custom.Data[incident.DigestViaKey] = via
	}
	// Stamp the digest with the owning session's project so project-scoped
	// STREAM-EVENTS subscribers in other projects don't receive this session's
	// pings. projectPath is guaranteed non-empty by the guard above.
	d.eventHub.BroadcastLogEntryForProject(entry, projectPath)
}

// addIncidentSession registers a session pipeline on the incident bus, wired so
// the pinger broadcasts digests over the STREAM-EVENTS transport. Replaces the
// prior nil-sink (pull-only) registration. Safe no-op when the bus is absent.
func (d *Daemon) addIncidentSession(sessionCode string) {
	if d.incidentBus == nil {
		return
	}
	// Idempotent: a pipeline already exists for a re-register or a second
	// connection attaching to the same session. AddSession tears the old
	// pipeline down (wiping unread incidents), so skip it — the mcpNotify
	// closure is session-independent, nothing to refresh.
	if d.incidentBus.HasSession(sessionCode) {
		return
	}
	mcpNotify, channelNotify, ptyInject := d.incidentSinkCallbacks(sessionCode)
	d.incidentBus.AddSession(sessionCode, mcpNotify, channelNotify, ptyInject)
}

// incidentSinkCallbacks wires the effective alerts.push policy to the incident
// pinger. Callbacks remain registered and gate at delivery time, so applying a
// project config after session registration takes effect without replacing the
// pipeline (which would discard unread incidents).
func (d *Daemon) incidentSinkCallbacks(sessionCode string) (incident.MCPNotifyFn, incident.ChannelNotifyFn, incident.PTYInjectFn) {
	mcpNotify := func(level string, payload incident.PingPayload) error {
		// Pause = drop the push, not the record. The incident already landed in
		// this session's inbox upstream of the pinger, so get_incidents
		// stay pullable; we only suppress the interrupt into the agent.
		if d.IsForwardingPaused(sessionCode) {
			// The page still learns the incident was recorded and that the
			// push was held, so "agent notified" is never implied.
			d.pushIncidentsToPages(payload, agentLoopPaused, "")
			return nil
		}
		// Resolve the project fresh each ping — a session's project path is
		// stable for its lifetime, but looking it up here avoids capturing a
		// stale value if the session re-registers.
		//
		// Fail closed on a registry miss: during the teardown window the
		// session is unregistered before the incident bus removes it, so a
		// ping can fire with the session already gone. Broadcasting with an
		// empty project path would degrade to an UNSCOPED broadcast, leaking
		// this session's digest into every other project's STREAM-EVENTS
		// stream. Drop the push instead — the incident already landed in the
		// inbox upstream, so it stays pullable via get_incidents.
		s, ok := d.sessionRegistry.Get(sessionCode)
		if !ok || s.ProjectPath == "" {
			return nil
		}
		push := d.alertPushConfigForProject(s.ProjectPath)
		via := connectorFor(s)
		if !push.MCPNotificationsEnabled() {
			// No digest goes out. A stdin session may still be pinged by the
			// PTY sink (same ping, gated below in ptyInject).
			if via == connectorStdin && push.PTYInjectionEnabled() {
				d.pushIncidentsToPages(payload, agentLoopSent, string(via))
			} else {
				d.pushIncidentsToPages(payload, agentLoopInbox, "")
			}
			return nil
		}
		// A stdin session's digest reaches the agent through the PTY sink only;
		// with pty-injection off it is recorded for observers, not delivered.
		if via == connectorStdin && !push.PTYInjectionEnabled() {
			d.pushIncidentsToPages(payload, agentLoopInbox, "")
		} else {
			d.pushIncidentsToPages(payload, agentLoopSent, string(via))
		}
		// Observers (the incidents CLI, a Claude mod's pane) see every digest;
		// the stamp tells the MCP process whether this session's agent is its to
		// notify.
		d.broadcastIncidentDigest(level, s.ProjectPath, sessionCode, string(connectorFor(s)), payload)
		return nil
	}
	ptyInject := func(text string, evenIfBusy bool) error {
		s, ok := d.sessionRegistry.Get(sessionCode)
		if !ok || connectorFor(s) != connectorStdin {
			return incident.ErrPushHeld
		}
		if !d.alertPushConfigForProject(s.ProjectPath).PTYInjectionEnabled() || d.IsForwardingPaused(sessionCode) {
			return incident.ErrPushHeld
		}
		if d.incidentPTYInject != nil {
			return d.incidentPTYInject(s.OverlayPath, text)
		}
		if evenIfBusy {
			return d.sendMessageToOverlay(s.OverlayPath, text)
		}
		return d.postToOverlay(s.OverlayPath, overlayInjectIfIdle, text)
	}
	// There is no daemon-side claude/channel callback: a channel notification
	// can only be sent by the MCP process that owns the agent's connection. The
	// digest this mcpNotify broadcasts is what that process delivers — as a
	// channel event when channel mode is on, as an MCP log notification
	// otherwise (tools.ForwardIncidentDigest) — so both transports sit behind
	// the same pause / alerts.push gate above, and alerts.push needs no
	// separate channel bit.
	return mcpNotify, nil, ptyInject
}

// Delivery states an agent_loop frame reports for a ping (see
// proxy.AgentLoopEvent.Delivery).
const (
	agentLoopSent   = "sent"
	agentLoopPaused = "paused"
	agentLoopInbox  = "inbox"
)

// pushIncidentsToPages shows a ping's proxy incidents on the pages of the
// proxies that produced them: the in-page "agent notified" card
// (agent-loop.js). It is a sink of the pinger's own output, not a second alert
// path — it never reaches the agent, and it runs only when the pinger emitted,
// so the page sees exactly the incidents the agent was (or, with delivery
// paused/inbox, was not) told about, after the same coalescing and flow gates.
//
// Only proxy-scoped incidents from trusted callers are shown; an untrusted
// report is visitor-authored text and is not presented as a caught error.
func (d *Daemon) pushIncidentsToPages(payload incident.PingPayload, delivery, via string) {
	if d.proxym == nil || len(payload.Top) == 0 {
		return
	}
	byProxy := agentLoopItemsByProxy(payload)
	// Build failures come from a process, not a proxy: they go to the pages
	// of that process's project (build_fail_cards.go).
	for id, items := range d.buildFailItemsByProxy(payload) {
		byProxy[id] = append(byProxy[id], items...)
	}
	for id, items := range byProxy {
		p, err := d.proxym.Get(id)
		if err != nil || p == nil {
			continue
		}
		// A build failure carded on a page that was reached needs no toast.
		if d.broadcastAgentLoop(p, proxy.AgentLoopEvent{Kind: "incident", Delivery: delivery, Via: via, Items: items}) > 0 {
			d.buildFailCardShown(items)
		}
	}
}

// agentLoopItemsByProxy groups a ping's top incidents by the proxy that
// produced them, keeping only those a page may show: proxy-scoped, with a
// headline, from a trusted caller.
func agentLoopItemsByProxy(payload incident.PingPayload) map[string][]proxy.AgentLoopItem {
	byProxy := make(map[string][]proxy.AgentLoopItem)
	for _, t := range payload.Top {
		if t.ProxyID == "" || t.Title == "" || isUntrustedSource(t.Source) {
			continue
		}
		byProxy[t.ProxyID] = append(byProxy[t.ProxyID], toAgentLoopItem(t))
	}
	return byProxy
}

// toAgentLoopItem is a ping row as the page's card reads it.
func toAgentLoopItem(t incident.TopEntry) proxy.AgentLoopItem {
	return proxy.AgentLoopItem{
		Fingerprint: t.Fingerprint,
		Source:      string(t.Source),
		Severity:    string(t.Severity),
		Count:       t.Count,
		Title:       t.Title,
		Detail:      t.Detail,
		Method:      t.Method,
		Path:        t.Path,
		Status:      t.Status,
		Summary:     t.Summary,
		FirstSeen:   unixMilliOrZero(t.FirstSeen),
	}
}

// notifyPagesIncidentsPulled tells the pages of the proxies whose incidents a
// read of the session's inbox returned that the agent has pulled them. It is
// driven by the read itself (INCIDENTS QUERY), so the page's "agent pulled it"
// step is an observed action, never a guess.
func (d *Daemon) notifyPagesIncidentsPulled(entries []incident.InboxEntry) {
	if d.proxym == nil || len(entries) == 0 {
		return
	}
	byProxy, itemsByProxy := pulledByProxy(entries)
	bfFps, bfItems := d.buildFailPulledByProxy(entries)
	for id, fps := range bfFps {
		byProxy[id] = append(byProxy[id], fps...)
		itemsByProxy[id] = append(itemsByProxy[id], bfItems[id]...)
	}
	for id, fps := range byProxy {
		p, err := d.proxym.Get(id)
		if err != nil || p == nil {
			continue
		}
		d.broadcastAgentLoop(p, proxy.AgentLoopEvent{Kind: "pulled", Fingerprints: fps, Items: itemsByProxy[id]})
	}
}

// pulledByProxy groups a read's entries by the proxy that produced them: the
// fingerprints read, and the headlines of those that have one. Untrusted and
// proxy-less entries are left out, as on the ping path.
func pulledByProxy(entries []incident.InboxEntry) (map[string][]string, map[string][]proxy.AgentLoopItem) {
	byProxy := make(map[string][]string)
	itemsByProxy := make(map[string][]proxy.AgentLoopItem)
	for _, e := range entries {
		if e.Sample == nil || e.Sample.Ctx.ProxyID == "" || isUntrustedSource(e.Sample.Source) {
			continue
		}
		id := e.Sample.Ctx.ProxyID
		byProxy[id] = append(byProxy[id], e.Fingerprint)
		// The headline rides along: an incident can be read before any ping
		// carried it (a pull inside the coalescing window), and the page still
		// has to know what was read — e.g. that the page now reports an
		// injected failure it used to swallow.
		h := incident.HeadlineFor(e)
		if h.Title == "" {
			continue
		}
		itemsByProxy[id] = append(itemsByProxy[id], proxy.AgentLoopItem{
			Fingerprint: e.Fingerprint,
			Source:      string(e.Sample.Source),
			Severity:    string(e.Severity),
			Count:       e.Count,
			Title:       h.Title,
			Detail:      h.Detail,
			Method:      h.Method,
			Path:        h.Path,
			Status:      h.Status,
			FirstSeen:   unixMilliOrZero(e.FirstSeenAt),
		})
	}
	return byProxy, itemsByProxy
}

func unixMilliOrZero(t time.Time) int64 {
	if t.IsZero() {
		return 0
	}
	return t.UnixMilli()
}

func isUntrustedSource(s incident.Source) bool {
	return s == incident.SourceBrowserJSUntrusted || s == incident.SourceHTTP5xxUntrusted
}
