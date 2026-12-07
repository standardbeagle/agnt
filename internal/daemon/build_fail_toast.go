package daemon

import (
	"time"

	"github.com/standardbeagle/agnt/internal/incident"
	"github.com/standardbeagle/agnt/internal/overlay"
	"github.com/standardbeagle/agnt/internal/proxy"
)

// Build-failure toast hand-off.
//
// A build failure the project's pages can show as an incident card is not
// toasted too: the toast repeats it with restart advice that is wrong for a
// build error. But whether a card appears is decided later, by the pinger: it
// appears only when a ping carries the failure in Top and that ping's
// agent_loop frame reaches a trusted page connection. None of that happens
// when Top is full of higher-ranked incidents, when the failure repeats an
// already-pinged unread fingerprint (no ping), when the session is gone or has
// no project, or when the only open page is untrusted. So the toast is held,
// not dropped: a card broadcast that reached a page drops it, and otherwise it
// is delivered once defaultBuildFailToastWait has passed (no silent failure).

// defaultBuildFailToastWait outlasts the longest a pending ping can be pushed
// back (incident.DefaultPingDelays.MaxWait), with slack for the sink.
var defaultBuildFailToastWait = incident.DefaultPingDelays.MaxWait + 2*time.Second

// heldBuildFailToast is one build failure's held toast.
type heldBuildFailToast struct {
	match *overlay.AlertMatch
	timer *time.Timer
}

// holdBuildFailToast holds the toast for match, filed as fingerprint fp, until
// a card for fp reaches a page or the wait passes. A failure already held keeps
// its first toast. Call it before the incident is published, so a prompt ping
// cannot card it before the hold exists.
func (d *Daemon) holdBuildFailToast(fp string, match *overlay.AlertMatch) {
	wait := d.buildFailToastWait
	if wait <= 0 {
		wait = defaultBuildFailToastWait
	}
	h := &heldBuildFailToast{match: match}
	// The timer exists before h is published, so no reader sees h without it;
	// a timer whose h never got stored finds nothing to deliver.
	h.timer = time.AfterFunc(wait, func() {
		// Deliver only the hold this timer belongs to, once.
		if !d.buildFailToasts.CompareAndDelete(fp, h) {
			return
		}
		batch := &overlay.AlertBatch{Matches: []*overlay.AlertMatch{h.match}, ScriptID: h.match.ScriptID}
		if formatted := batch.Format(); formatted != "" {
			d.eventHub.Deliver(string(batch.MaxSeverity()), formatted)
		}
	})
	if _, loaded := d.buildFailToasts.LoadOrStore(fp, h); loaded {
		h.timer.Stop()
	}
}

// buildFailCardShown drops the held toasts of the build failures a card
// broadcast just reached a page with.
func (d *Daemon) buildFailCardShown(items []proxy.AgentLoopItem) {
	for _, it := range items {
		if it.Source != string(incident.SourceBuildFail) {
			continue
		}
		v, ok := d.buildFailToasts.LoadAndDelete(it.Fingerprint)
		if !ok {
			continue
		}
		v.(*heldBuildFailToast).timer.Stop()
	}
}

// broadcastAgentLoop sends an agent_loop frame to p's trusted pages and
// returns how many it reached.
func (d *Daemon) broadcastAgentLoop(p *proxy.ProxyServer, ev proxy.AgentLoopEvent) int {
	if d.agentLoopBroadcast != nil {
		return d.agentLoopBroadcast(p, ev)
	}
	return p.BroadcastAgentLoop(ev)
}
