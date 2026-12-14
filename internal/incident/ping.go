package incident

import (
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/standardbeagle/agnt/internal/debug"
	"github.com/standardbeagle/agnt/internal/selflog"
)

const (
	defaultMaxTopFingerprints = 5
	sessionPingFP             = "__session_ping__" // synthetic fp for session-level coalescer slot
	maxSummaryInPing          = 100                // chars
)

// PingConfig controls which channels emit pings and their content density.
type PingConfig struct {
	MCPNotifications bool
	ChannelEnabled   bool
	PTYInjection     bool
	MaxTopFPs        int        // 0 → defaultMaxTopFingerprints
	IncludeSummary   bool       // include short summary text per top entry
	Delays           PingDelays // coalesce backoff; zero → DefaultPingDelays
	// TypedFilter says which incidents may be typed into the agent's input;
	// nil admits all. It narrows the PTY sink only: the inbox and the other
	// sinks still carry what it refuses.
	TypedFilter func(*IncidentEvent) bool
}

// PingStats is the compact summary inside PingPayload.
type PingStats struct {
	Critical int `json:"critical"`
	Error    int `json:"error"`
	Warning  int `json:"warning"`
	Info     int `json:"info"`
	New      int `json:"new"` // unread entries at time of ping
}

// TopEntry is one fingerprint row in PingPayload.Top.
type TopEntry struct {
	Fingerprint string   `json:"fp"`
	Category    string   `json:"category,omitempty"`
	Count       int      `json:"count"`
	Severity    Severity `json:"severity"`
	Summary     string   `json:"summary,omitempty"`
	// Source and ProxyID say where the incident came from, so a consumer can
	// route it (the daemon pushes proxy incidents to that proxy's page).
	Source  Source `json:"source,omitempty"`
	ProxyID string `json:"proxy_id,omitempty"`
	// Headline is the human-readable form: the failed operation and the cause
	// the evidence names. It leads the digest line.
	Headline
	// FirstSeen is the incident's first occurrence. Not part of the agent
	// payload; the daemon passes it to the page so the agent-loop card can
	// tell whether a later success came from a different page load.
	FirstSeen time.Time `json:"-"`
	// ProcessID names the managed process a process-sourced incident (a build
	// failure) came from. Not part of the agent payload; the daemon routes
	// build failures to the pages of that process's project by it.
	ProcessID string `json:"-"`
	// Page is the path of the page a browser error came from, and OtherOps how
	// many other requests failed under the same fingerprint since the agent was
	// last told. Both are for the typed message only.
	Page     string `json:"-"`
	OtherOps int    `json:"-"`
}

// PingPayload is the stable schema for all channels. Target size < 2KB.
type PingPayload struct {
	Type    string     `json:"type"`    // "agnt.incident_ping"
	Version int        `json:"version"` // 1
	Session string     `json:"session"`
	Summary PingStats  `json:"summary"`
	Top     []TopEntry `json:"top,omitempty"`
}

// MCPNotifyFn sends an MCP Log notification. level is "error", "warning", or "info".
type MCPNotifyFn func(level string, payload PingPayload) error

// ChannelNotifyFn sends a claude/channel notification. content is compact text.
type ChannelNotifyFn func(content string, payload PingPayload) error

// PTYInjectFn types a message into the agent's input. ErrPushHeld says it was
// deliberately not typed (delivery paused or switched off), ErrAgentBusy that
// the agent is mid-task; evenIfBusy forbids the latter.
type PTYInjectFn func(text string, evenIfBusy bool) error

// ErrPushHeld is returned by a sink that held a message back on purpose. It is
// not a delivery failure, but the agent has not been told.
var ErrPushHeld = errors.New("push held")

// ErrAgentBusy is returned by the PTY sink while the agent is working. The
// emitter asks again and writes the message anew each time, so what is typed
// counts every repeat up to then and leaves out what the agent read meanwhile.
var ErrAgentBusy = errors.New("agent busy")

const (
	busyRetryInterval = 2 * time.Second
	// maxBusyHold is how long a message waits for a busy agent before it is
	// typed anyway: output that never pauses must not hide errors for good.
	maxBusyHold = 2 * time.Minute
)

// PingEmitter subscribes to an Inbox, applies flow gating, and fans pings out to
// up to 3 channels (MCP log, claude/channel, PTY stdin).
//
// Critical events bypass the coalesce timer and emit immediately.
// Non-critical events are debounced via a session-level Coalescer slot.
type PingEmitter struct {
	inbox    *Inbox
	config   PingConfig
	flow     *FlowController
	coalesce *Coalescer

	mcpNotify     MCPNotifyFn
	channelNotify ChannelNotifyFn
	ptyInject     PTYInjectFn

	// typed is what the PTY sink has already told the agent, per fingerprint,
	// so an unread incident is typed once and not again under the next one.
	typedMu sync.Mutex
	typed   map[string]typedMark
	// busySince is when the waiting message was first refused by a busy agent
	// (zero: none waiting); busyTimer asks again. Both guarded by typedMu.
	busySince time.Time
	busyTimer coalesceTimer
	afterBusy func(time.Duration, func()) coalesceTimer // test seam; nil uses time.AfterFunc
	now       func() time.Time                          // test seam; nil uses time.Now

	cancel func() // unsubscribe from Inbox

	// stopped is set first thing in Stop. A delta the run goroutine was already
	// handling when Stop ran would otherwise re-arm the just-cleared coalescer
	// (or, for critical, emit synchronously) and call this torn-down session's
	// sinks after teardown — after a same-id AddSession, alongside the new
	// pipeline's pinger.
	stopped atomic.Bool
}

// NewPingEmitter creates and starts a PingEmitter. Stop() must be called to
// release the subscription goroutine. Any of mcpNotify, channelNotify, or
// ptyInject may be nil (that channel is skipped).
func NewPingEmitter(
	inbox *Inbox,
	config PingConfig,
	flow *FlowController,
	mcpNotify MCPNotifyFn,
	channelNotify ChannelNotifyFn,
	ptyInject PTYInjectFn,
) *PingEmitter {
	if config.MaxTopFPs <= 0 {
		config.MaxTopFPs = defaultMaxTopFingerprints
	}
	if config.Delays == (PingDelays{}) {
		config.Delays = DefaultPingDelays
	}

	pe := &PingEmitter{
		inbox:         inbox,
		config:        config,
		flow:          flow,
		mcpNotify:     mcpNotify,
		channelNotify: channelNotify,
		ptyInject:     ptyInject,
	}
	pe.coalesce = NewCoalescer(config.Delays, func(_ IncidentEvent) {
		pe.emit()
	})

	ch, cancel := inbox.Subscribe()
	pe.cancel = cancel
	go pe.run(ch)
	return pe
}

// Stop unsubscribes from the inbox and cancels all pending pings.
func (pe *PingEmitter) Stop() {
	pe.stopped.Store(true)
	pe.cancel()
	pe.coalesce.Stop()
	pe.typedMu.Lock()
	defer pe.typedMu.Unlock()
	if pe.busyTimer != nil {
		pe.busyTimer.Stop()
		pe.busyTimer = nil
	}
}

func (pe *PingEmitter) run(ch <-chan InboxDelta) {
	for delta := range ch {
		pe.handleDelta(delta)
	}
}

func (pe *PingEmitter) handleDelta(delta InboxDelta) {
	if pe.stopped.Load() {
		return
	}
	sev := delta.Entry.Severity

	// A repeat of an incident the agent has already been pinged about and has
	// not read yet changes nothing a ping reports (band counts and `new` are
	// unread-entry counts, not occurrence counts). Scheduling on it re-sent the
	// identical digest for as long as the error kept recurring — the "identical
	// events re-fire each window" spam. The occurrence is still merged into the
	// inbox; a recurrence after the agent reads the entry flips it unread again
	// and does ping. Checked before TryPing so it does not burn a flow token.
	if !delta.IsNew && !delta.Escalated && delta.WasUnread && !delta.NewOp {
		pe.coalesce.Touch(sessionPingFP)
		return
	}
	if !delta.NewOp || !delta.WasUnread {
		// First occurrence, recurrence after a read, or a higher severity: news.
		pe.forgetTyped(delta.Entry)
	}

	if !pe.flow.TryPing(sev) {
		return // over rate limit; event is still inboxed
	}

	if sev == SeverityCritical {
		// Cancel any pending coalesced ping and emit now. Stop() clears the
		// slot map but leaves the Coalescer reusable, so we do NOT reassign
		// pe.coalesce — reassigning it raced Stop() on the teardown goroutine.
		pe.coalesce.Stop()
		pe.emit()
		return
	}

	if delta.Escalated {
		// Severity escalation must emit a ping promptly. ForceFlush alone only
		// fires when a coalesced ping is already pending; with an empty
		// coalescer it no-ops, the flow token is already consumed, and the
		// escalation is silently dropped. Schedule the escalated event first so
		// a session-ping slot always exists, then force-flush it — guaranteeing
		// exactly one prompt ping whether or not one was already pending.
		ev := IncidentEvent{Fingerprint: sessionPingFP, Severity: sev}
		pe.coalesce.Schedule(ev)
		pe.coalesce.ForceFlush(sessionPingFP)
		return
	}

	// Non-critical: schedule via coalescer (backoff + MaxWait ceiling). There is
	// no daemon-side activity gate here: PTY activity-deferral is applied by the
	// overlay's own queue on the receiving side.
	ev := IncidentEvent{Fingerprint: sessionPingFP, Severity: sev}
	pe.coalesce.Schedule(ev)
}

func (pe *PingEmitter) emit() {
	// A timer armed by a delta that raced Stop still fires; it must not reach
	// the sinks of a stopped emitter.
	if pe.stopped.Load() {
		return
	}
	// Top must mirror Stats' unread-only semantics: re-surfacing entries the
	// agent already marked read makes every ping "shout" about acknowledged
	// incidents until they age out of the inbox.
	entries, stats := pe.inbox.Query(QueryFilter{UnreadOnly: true})
	payload := pe.buildPayload(stats, entries)
	pe.fanOut(payload)
	pe.typeFresh(entries)
}

// typedMark records one incident the agent was told about: when it had last
// happened, and which operations were named or counted.
type typedMark struct {
	lastSeen time.Time
	ops      map[string]int
}

// forgetTyped makes entry news again, unless the mark already covers this
// occurrence (a ping can overtake the delta that announces it).
func (pe *PingEmitter) forgetTyped(entry *InboxEntry) {
	pe.typedMu.Lock()
	defer pe.typedMu.Unlock()
	if m, ok := pe.typed[entry.Fingerprint]; ok && entry.LastSeenAt.After(m.lastSeen) {
		delete(pe.typed, entry.Fingerprint)
	}
}

// typeFresh types the unread incidents the agent has not been told about yet.
// Nothing fresh types nothing.
func (pe *PingEmitter) typeFresh(unread []InboxEntry) {
	if !pe.config.PTYInjection || pe.ptyInject == nil {
		return
	}
	var fresh []InboxEntry
	var stats Stats
	earlier := 0
	others := map[string]int{}

	pe.typedMu.Lock()
	previous := pe.typed
	marks := make(map[string]typedMark, len(unread))
	for _, e := range unread {
		if pe.config.TypedFilter != nil && e.Sample != nil && !pe.config.TypedFilter(e.Sample) {
			continue
		}
		mark, told := previous[e.Fingerprint]
		newOps := 0
		for op := range e.ops {
			if _, ok := mark.ops[op]; !ok {
				newOps++
			}
		}
		marks[e.Fingerprint] = typedMark{lastSeen: e.LastSeenAt, ops: e.ops}
		if told && newOps == 0 {
			earlier++
			continue
		}
		if newOps > 1 {
			others[e.Fingerprint] = newOps - 1
		}
		fresh = append(fresh, e)
		stats.New++
		switch e.Severity {
		case SeverityCritical:
			stats.Critical++
		case SeverityError:
			stats.Error++
		case SeverityWarning:
			stats.Warning++
		default:
			stats.Info++
		}
	}
	// Marks of entries no longer unread are dropped with the old map.
	pe.typed = marks
	if len(fresh) == 0 {
		pe.busySince = time.Time{}
	}
	evenIfBusy := !pe.busySince.IsZero() && pe.clock().Sub(pe.busySince) >= maxBusyHold
	pe.typedMu.Unlock()

	if len(fresh) == 0 {
		return
	}
	p := pe.buildPayload(stats, fresh)
	for i := range p.Top {
		p.Top[i].OtherOps = others[p.Top[i].Fingerprint]
	}
	err := pe.ptyInject(typedText(p, earlier), evenIfBusy)
	busy := errors.Is(err, ErrAgentBusy)
	if err != nil && !busy && !errors.Is(err, ErrPushHeld) {
		debug.Log("incident-pinger", "pty ping failed: %v", err)
		selflog.Record("pinger", "pty ping delivery failed: %v", err)
	}

	pe.typedMu.Lock()
	defer pe.typedMu.Unlock()
	if err != nil {
		// Not told after all: the next ping carries these again, less what an
		// earlier one did tell.
		for _, e := range fresh {
			if mark, told := previous[e.Fingerprint]; told {
				pe.typed[e.Fingerprint] = mark
			} else {
				delete(pe.typed, e.Fingerprint)
			}
		}
	}
	if !busy {
		pe.busySince = time.Time{}
		return
	}
	if pe.busySince.IsZero() {
		pe.busySince = pe.clock()
	}
	if pe.busyTimer == nil && !pe.stopped.Load() {
		pe.busyTimer = pe.after(busyRetryInterval, pe.retryTyped)
	}
}

// retryTyped writes the message a busy agent refused again, from what is unread
// now. Only the PTY sink is asked: the others already carried the ping.
func (pe *PingEmitter) retryTyped() {
	pe.typedMu.Lock()
	pe.busyTimer = nil
	pe.typedMu.Unlock()
	if pe.stopped.Load() {
		return
	}
	entries, _ := pe.inbox.Query(QueryFilter{UnreadOnly: true})
	pe.typeFresh(entries)
}

func (pe *PingEmitter) clock() time.Time {
	if pe.now != nil {
		return pe.now()
	}
	return time.Now()
}

func (pe *PingEmitter) after(d time.Duration, fn func()) coalesceTimer {
	if pe.afterBusy != nil {
		return pe.afterBusy(d, fn)
	}
	return time.AfterFunc(d, fn)
}

func (pe *PingEmitter) buildPayload(stats Stats, entries []InboxEntry) PingPayload {
	p := PingPayload{
		Type:    "agnt.incident_ping",
		Version: 1,
		Session: pe.inbox.SessionID,
		Summary: PingStats{
			Critical: stats.Critical,
			Error:    stats.Error,
			Warning:  stats.Warning,
			Info:     stats.Info,
			New:      stats.New, // total unread; band counts are already unread-only
		},
	}

	// Top N fingerprints sorted by severity then count.
	top := make([]InboxEntry, len(entries))
	copy(top, entries)
	sort.Slice(top, func(i, j int) bool {
		ri, rj := sevRank(top[i].Severity), sevRank(top[j].Severity)
		if ri != rj {
			return ri > rj
		}
		return top[i].Count > top[j].Count
	})
	if len(top) > pe.config.MaxTopFPs {
		top = top[:pe.config.MaxTopFPs]
	}

	for _, e := range top {
		te := TopEntry{
			Fingerprint: e.Fingerprint,
			Count:       e.titleCount(),
			Severity:    e.Severity,
		}
		if e.Sample != nil {
			te.Category = e.Sample.Category
			te.Source = e.Sample.Source
			te.ProxyID = e.Sample.Ctx.ProxyID
			te.Headline = HeadlineFor(e)
			te.FirstSeen = e.FirstSeenAt
			te.ProcessID = e.Sample.Ctx.ProcessID
			if e.Sample.Source == SourceBrowserJS || e.Sample.Source == SourceBrowserJSUntrusted {
				te.Page = pathOnly(e.Sample.Ctx.URL)
			}
			if pe.config.IncludeSummary {
				te.Summary = truncateToBytes(e.Sample.Summary, maxSummaryInPing)
			}
		}
		p.Top = append(p.Top, te)
	}
	return p
}

func (pe *PingEmitter) fanOut(payload PingPayload) {
	level := highestLevel(payload.Summary)

	// Pinger contract #7: delivery never blocks and one slow/broken sink must
	// not delay the others. Sink errors are best-effort by design — logged for
	// diagnosis, never propagated or retried here.
	if pe.config.MCPNotifications && pe.mcpNotify != nil {
		if err := pe.mcpNotify(level, payload); err != nil {
			debug.Log("incident-pinger", "mcp ping failed: %v", err)
			selflog.Record("pinger", "mcp ping delivery failed: %v", err)
		}
	}
	if pe.config.ChannelEnabled && pe.channelNotify != nil {
		if err := pe.channelNotify(compactText(payload), payload); err != nil {
			debug.Log("incident-pinger", "channel ping failed: %v", err)
			selflog.Record("pinger", "channel ping delivery failed: %v", err)
		}
	}
}

func highestLevel(s PingStats) string {
	switch {
	case s.Critical > 0:
		return "error" // MCP log level
	case s.Error > 0:
		return "error"
	case s.Warning > 0:
		return "warning"
	default:
		return "info"
	}
}

// DigestPayloadKey is the key under which the daemon attaches the structured
// PingPayload to the incident_digest stream entry's data, next to the one-line
// text. A consumer that can show more than one line (the channel transport)
// renders the top incidents from it; one that cannot ignores it.
const DigestPayloadKey = "payload"

// Stamps the daemon puts on a digest's Custom.Data besides the payload. They are
// shared so the emitter (daemon) and its consumers (MCP process, CLI) cannot drift.
const (
	// DigestSessionKey names the session whose inbox the digest came from.
	DigestSessionKey = "session_code"
	// DigestKindKey and DigestKindAgentMessage say the digest is addressed to the agent.
	DigestKindKey          = "kind"
	DigestKindAgentMessage = "agent_message"
	// DigestViaKey names the connector the session's agent is reached by
	// (DigestViaStdin or DigestViaMCP); each front end acts only on its own.
	DigestViaKey   = "via"
	DigestViaStdin = "stdin"
	DigestViaMCP   = "mcp"
)

// CompactDigestText renders the one-line digest summary for cross-process
// transport (daemon → STREAM-EVENTS → consumer). Exported wrapper over the
// internal compact formatter.
func CompactDigestText(p PingPayload) string {
	return compactText(p)
}

// compactText renders the digest line a person and an agent read first. It
// leads with what failed — "[agnt] 1 new error · POST /api/customers → 500 ·
// TypeError: … at api.mjs:4" — names the remaining unread incidents in words
// with zero buckets left out, and ends with the pull hint. The exact counts,
// fingerprints and per-incident fields stay machine-readable in the structured
// PingPayload the digest carries (DigestPayloadKey), so nothing a parser needs
// lives only in this text.
func compactText(p PingPayload) string {
	return digestLine(p, maxHeadlineInCompact) + " · pull: get_incidents"
}

// typedText is the message typed into the agent's input: what is new, named,
// then the pull that returns it. One incident is one line; several get a line
// each. earlier counts unread incidents the agent was already told about.
func typedText(p PingPayload, earlier int) string {
	var b strings.Builder
	if len(p.Top) <= 1 && p.Summary.New <= 1 {
		b.WriteString(digestLine(p, maxTypedRow))
		if len(p.Top) == 1 {
			b.WriteString(typedSuffix(p.Top[0]))
		}
	} else {
		b.WriteString("[agnt] " + countPhrase(p.Summary))
		shown := p.Top[:min(len(p.Top), maxTypedRows)]
		for _, t := range shown {
			b.WriteString("\n- " + clipRunes(topRow(t), maxTypedRow) + typedSuffix(t))
		}
		if more := p.Summary.New - len(shown); more > 0 {
			fmt.Fprintf(&b, "\n- and %d more", more)
		}
	}
	if earlier > 0 {
		fmt.Fprintf(&b, "\n(%d earlier still unread)", earlier)
	}
	b.WriteString("\npull: " + pullHint(p.Summary) + "\n")
	return b.String()
}

// typedSuffix is the context that does not belong in a headline.
func typedSuffix(t TopEntry) string {
	var s string
	if t.Page != "" {
		s += " · page " + clipRunes(t.Page, maxTypedPage)
	}
	if t.OtherOps == 1 {
		s += " · 1 other request failed too"
	} else if t.OtherOps > 1 {
		s += fmt.Sprintf(" · %d other requests failed too", t.OtherOps)
	}
	return s
}

// pullHint is the get_incidents call that returns what the message announces:
// it names the severities the message carries, so a lone warning is not answered
// by a pull for errors. mark_read is how a pull advances the cursor (a literal
// `since=cursor` is rejected).
func pullHint(s PingStats) string {
	var sev []string
	for _, b := range []struct {
		n    int
		name Severity
	}{{s.Critical, SeverityCritical}, {s.Error, SeverityError}, {s.Warning, SeverityWarning}, {s.Info, SeverityInfo}} {
		if b.n > 0 {
			sev = append(sev, strconv.Quote(string(b.name)))
		}
	}
	if len(sev) == 0 {
		return "get_incidents {mark_read: true}"
	}
	return "get_incidents {severity: [" + strings.Join(sev, ",") + "], mark_read: true}"
}

const (
	maxHeadlineInCompact = 160 // runes of title+detail in the stream/MCP line
	maxTypedRow          = 260 // runes of title+detail per typed incident: a full headline fits
	maxTypedRows         = 3
	maxTypedPage         = 80
)

// digestLine is the shared head of both digest forms: the unread count in
// words, then the top incident's headline (capped at maxHeadline runes, with
// any other unread bands appended as "+N more").
func digestLine(p PingPayload, maxHeadline int) string {
	s := p.Summary
	total := s.Critical + s.Error + s.Warning + s.Info
	if total == 0 {
		return "[agnt] no unread incidents"
	}
	var top *TopEntry
	if len(p.Top) > 0 {
		top = &p.Top[0]
	}
	head := "[agnt] " + countPhrase(s)
	if top == nil || top.Title == "" {
		if top != nil && top.Summary != "" {
			return head + " · " + clipRunes(firstLine(top.Summary), maxHeadline)
		}
		return head
	}
	return head + " · " + clipRunes(topRow(*top), maxHeadline)
}

// topRow names one incident: title, how often it happened, and the cause.
func topRow(t TopEntry) string {
	h := t.Title
	if h == "" {
		h = firstLine(t.Summary)
	}
	if h == "" {
		h = string(t.Severity) + " from " + string(t.Source)
	}
	if t.Count > 1 {
		h += fmt.Sprintf(" (×%d)", t.Count)
	}
	if t.Detail != "" {
		h += " · " + t.Detail
	}
	return h
}

// countPhrase says how many unread incidents there are, in words: "1 new
// error", "2 new: 1 error, 1 warning". Zero bands are left out. "new" is the
// unread count; when only some are unread-new the band totals still read.
func countPhrase(s PingStats) string {
	type band struct {
		n    int
		word string
	}
	bands := []band{{s.Critical, "critical"}, {s.Error, "error"}, {s.Warning, "warning"}, {s.Info, "info"}}
	var parts []string
	for _, b := range bands {
		if b.n == 0 {
			continue
		}
		w := b.word
		if b.n > 1 && w != "critical" && w != "info" {
			w += "s"
		}
		parts = append(parts, fmt.Sprintf("%d %s", b.n, w))
	}
	total := s.Critical + s.Error + s.Warning + s.Info
	lead := "new"
	if s.New == 0 {
		lead = "unread"
	}
	if len(parts) == 1 {
		n, word, _ := strings.Cut(parts[0], " ")
		return n + " " + lead + " " + word
	}
	return fmt.Sprintf("%d %s: %s", total, lead, strings.Join(parts, ", "))
}

// PingPayloadSize returns the JSON-marshalled byte count of a payload for
// size assertions in tests.
func PingPayloadSize(p PingPayload) int {
	b, _ := json.Marshal(p)
	return len(b)
}
