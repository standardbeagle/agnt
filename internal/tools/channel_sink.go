package tools

import (
	"context"
	"crypto/sha256"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/debug"
	"github.com/standardbeagle/agnt/internal/incident"
	"github.com/standardbeagle/agnt/internal/proxy"
)

const (
	// ChannelNotificationMethod is the MCP notification method for channel events.
	ChannelNotificationMethod = "notifications/claude/channel"

	// channelDedupeRingSize is the maximum number of dedupe entries.
	channelDedupeRingSize = 256
)

// NotifyFunc sends a notification with the given method and params.
// In production this wraps ServerSession.Notify; in tests it captures calls.
type NotifyFunc func(ctx context.Context, method string, params any) error

// ChannelSink bridges daemon StreamSink events to MCP channel notifications.
// It extracts message/severity/location from LogEntry union types, sanitizes
// meta keys, and filters by event type and severity.
//
// It carries only what the incident pipeline does NOT: the browser→agent
// conversation (panel messages, interactions, responsive handoffs) and the
// event types that have no incident adapter (custom logs, info-level
// diagnostics, transport failures with no HTTP status). Error-class events the
// pipeline ingests (see pipelineOwned) are never forwarded raw from here — they
// reach the agent once, as the incident digest, with the pipeline's dedup, flow
// control, coalescing, forwarding-pause and alerts.push applied. Forwarding
// them here as well was the parallel path the messaging-queue skill forbids.
type ChannelSink struct {
	cfg     *config.ChannelConfig
	notify  NotifyFunc
	nowFunc func() time.Time // injectable clock for tests

	dedupeRing []dedupeEntry
	dedupeMu   sync.Mutex
}

// dedupeEntry tracks a previously emitted event for deduplication.
type dedupeEntry struct {
	key       string
	timestamp time.Time
}

// channelNotification is the params payload sent via Notify.
type channelNotification struct {
	Content string            `json:"content"`
	Meta    map[string]string `json:"meta,omitempty"`
}

// NewChannelSink creates a channel sink with the given config and notify function.
func NewChannelSink(cfg *config.ChannelConfig, notify NotifyFunc) *ChannelSink {
	return &ChannelSink{
		cfg:        cfg,
		notify:     notify,
		nowFunc:    time.Now,
		dedupeRing: make([]dedupeEntry, 0, channelDedupeRingSize),
	}
}

// SetNowFunc overrides the clock function (for tests).
func (s *ChannelSink) SetNowFunc(fn func() time.Time) {
	s.nowFunc = fn
}

// HandleEntry processes a single LogEntry and emits a channel notification
// if it passes severity filtering and deduplication.
func (s *ChannelSink) HandleEntry(ctx context.Context, entry proxy.LogEntry) {
	if pipelineOwned(entry) {
		return
	}
	// An entry from an untrusted control connection (proxy.LogEntry.Untrusted
	// — for example a visitor on an unauthenticated public tunnel) is that
	// sender's text. A channel event is pushed into the agent's context as
	// something the page or the developer did, so such an entry is never
	// pushed from here, whatever its type or level. It stays in the traffic
	// log, where a deliberate proxylog pull shows it with its marker; an
	// untrusted browser error still reaches the agent, labelled, through the
	// incident pipeline.
	if entry.Untrusted {
		return
	}
	content, meta := extractChannelFields(entry)
	if content == "" {
		return
	}

	// Apply event type filter.
	if events := s.cfg.GetEvents(); len(events) > 0 {
		entryType := string(entry.Type)
		matched := false
		for _, ev := range events {
			if ev == entryType {
				matched = true
				break
			}
		}
		if !matched {
			return
		}
	}

	// Apply severity filter — to machine-generated events only. A user action
	// is stamped "info" for display, but it is not a log line with a level: it
	// is the developer talking to the agent. Filtering it by severity meant the
	// default threshold ("warning") dropped every panel message and
	// interaction, so a default-config channel delivered no user actions at
	// all. `events` (above) remains the selector for user actions.
	//
	// A feedback arrival on one of the project's public shares is exempt the
	// same way: it is the daemon telling the agent that someone answered its
	// demo, stamped "info", and the default threshold dropped every one.
	direct := isUserAction(entry.Type) || isFeedbackArrival(entry)
	if !direct && !passesSeverityFilter(meta, s.cfg.GetSeverity()) {
		return
	}

	// Deduplicate. DedupeWindow == 0 means disabled.
	// DefaultAgntConfig sets it to 2000, so 0 is always an explicit choice.
	//
	// Only machine-generated events are deduplicated (a `__devtool.log()` in a
	// render loop, a repeating info diagnostic). A user action is never
	// collapsed: sending the same panel message twice, or clicking the same
	// element twice, is two deliberate actions and both are delivered.
	// A feedback arrival is not collapsed either: its text is the same fixed
	// hint every time, so a second row inside the window was dropped with the
	// newer total it carries.
	if s.cfg.DedupeWindow > 0 && !direct {
		w := time.Duration(s.cfg.DedupeWindow) * time.Millisecond
		if s.isDuplicate(content, meta, w) {
			return
		}
	}

	// Sanitize meta keys.
	sanitized := make(map[string]string, len(meta))
	for k, v := range meta {
		clean := sanitizeMetaKey(k)
		if clean != "" {
			sanitized[clean] = v
		}
	}

	params := channelNotification{
		Content: content,
		Meta:    sanitized,
	}
	// Best-effort push: delivery is fire-and-forget (the notify fan-out already
	// isolates per-session failures); log so a broken transport is diagnosable.
	if err := s.notify(ctx, ChannelNotificationMethod, params); err != nil {
		debug.Log("channel-sink", "channel notification delivery failed: %v", err)
	}
}

// pipelineOwned reports whether the incident pipeline ingests this entry, in
// which case the channel must not forward it raw. The four cases mirror the
// daemon's proxy-side adapters exactly (fireToIncidentBus, hub_helpers.go):
//
//   - browser JS errors            → incident.FromFrontendError
//   - HTTP responses with a 4xx/5xx → incident.FromHTTPEntry
//   - non-info proxy diagnostics   → incident.FromProxyDiagnostic
//   - React render storms           → incident.FromRenderStorm
//
// Everything else has no incident adapter and stays on the channel: an HTTP
// entry that failed with no status (FromHTTPEntry ignores it), info-level
// diagnostics (FromProxyDiagnostic drops them), every other custom log, and
// every user action.
func pipelineOwned(entry proxy.LogEntry) bool {
	switch entry.Type {
	case proxy.LogTypeError:
		return true
	case proxy.LogTypeHTTP:
		return entry.HTTP != nil && entry.HTTP.StatusCode >= 400
	case proxy.LogTypeDiagnostic:
		return entry.Diagnostic != nil && entry.Diagnostic.Level != proxy.DiagnosticInfo
	case proxy.LogTypeCustom:
		return entry.Custom != nil && incident.IsRenderStorm(*entry.Custom)
	default:
		return false
	}
}

// feedbackArrivalID is the custom-log id the daemon's FeedbackHub stamps on a
// public share's feedback arrival (internal/daemon/feedback_events.go). A page
// cannot author it: a browser custom log carries its connection's own
// "metric-N" id (wsConnState).
const feedbackArrivalID = "feedback_arrival"

// isFeedbackArrival reports whether the entry is the daemon's feedback
// arrival notice for one of the project's public shares.
func isFeedbackArrival(entry proxy.LogEntry) bool {
	return entry.Type == proxy.LogTypeCustom && entry.Custom != nil && entry.Custom.ID == feedbackArrivalID
}

// isUserAction reports whether the entry is something the developer did in the
// browser, as opposed to something the page or proxy emitted on its own.
func isUserAction(t proxy.LogEntryType) bool {
	switch t {
	case proxy.LogTypePanelMessage, proxy.LogTypeInteraction, proxy.LogTypeResponsiveRequest,
		proxy.LogTypeDesignEdit:
		return true
	default:
		return false
	}
}

// isDuplicate checks if an identical event was emitted within the dedupe window.
func (s *ChannelSink) isDuplicate(content string, meta map[string]string, window time.Duration) bool {
	key := dedupeKey(string(meta["type"]), meta["severity"], content, meta["location"])
	now := s.nowFunc()

	s.dedupeMu.Lock()
	defer s.dedupeMu.Unlock()

	// Check existing entries (newest first for cache locality).
	for i := len(s.dedupeRing) - 1; i >= 0; i-- {
		if s.dedupeRing[i].key == key && now.Sub(s.dedupeRing[i].timestamp) < window {
			return true
		}
	}

	// Add new entry.
	s.dedupeRing = append(s.dedupeRing, dedupeEntry{key: key, timestamp: now})

	// Evict oldest if over capacity.
	if len(s.dedupeRing) > channelDedupeRingSize {
		s.dedupeRing = s.dedupeRing[len(s.dedupeRing)-channelDedupeRingSize:]
	}

	return false
}

// dedupeKey produces a deduplication key from event fields.
func dedupeKey(entryType, severity, content, location string) string {
	h := sha256.Sum256([]byte(content))
	return fmt.Sprintf("%s|%s|%x|%s", entryType, severity, h[:8], location)
}

// extractChannelFields extracts content and meta from a LogEntry.
// Returns empty content if the entry has no message to forward.
func extractChannelFields(entry proxy.LogEntry) (string, map[string]string) {
	meta := make(map[string]string)
	meta["type"] = string(entry.Type)

	switch entry.Type {
	case proxy.LogTypeError:
		if entry.Error == nil {
			return "", nil
		}
		msg := entry.Error.Message
		if msg == "" {
			return "", nil
		}
		meta["severity"] = "error"
		if entry.Error.Source != "" && entry.Error.LineNo > 0 {
			meta["location"] = fmt.Sprintf("%s:%d:%d", entry.Error.Source, entry.Error.LineNo, entry.Error.ColNo)
		}
		if entry.Error.URL != "" {
			meta["page"] = entry.Error.URL
		}
		return msg, meta

	case proxy.LogTypeHTTP:
		if entry.HTTP == nil {
			return "", nil
		}
		if entry.HTTP.StatusCode < 400 && entry.HTTP.Error == "" {
			return "", nil
		}
		severity := "warning"
		if entry.HTTP.StatusCode >= 500 || entry.HTTP.Error != "" {
			severity = "error"
		}
		meta["severity"] = severity
		var msg string
		if entry.HTTP.Error != "" {
			msg = fmt.Sprintf("%s %s: %s", entry.HTTP.Method, entry.HTTP.URL, entry.HTTP.Error)
		} else {
			msg = fmt.Sprintf("%s %s → %d", entry.HTTP.Method, entry.HTTP.URL, entry.HTTP.StatusCode)
		}
		return msg, meta

	case proxy.LogTypeDiagnostic:
		if entry.Diagnostic == nil {
			return "", nil
		}
		if entry.Diagnostic.Message == "" {
			return "", nil
		}
		meta["severity"] = string(entry.Diagnostic.Level)
		if entry.Diagnostic.Category != "" {
			meta["category"] = entry.Diagnostic.Category
		}
		return entry.Diagnostic.Message, meta

	case proxy.LogTypeCustom:
		if entry.Custom == nil {
			return "", nil
		}
		if entry.Custom.Message == "" {
			return "", nil
		}
		meta["severity"] = entry.Custom.Level
		if isFeedbackArrival(entry) {
			// The hint says "run `publish feedback` with this share id": the
			// id has to travel with it. Counts only; the token and the
			// feedback text never ride on the event.
			meta["kind"] = feedbackArrivalID
			for _, k := range []string{"share_id", "revision_id", "total", "dropped"} {
				if v, ok := entry.Custom.Data[k]; ok && v != nil {
					meta[k] = fmt.Sprint(v)
				}
			}
		}
		return entry.Custom.Message, meta

	case proxy.LogTypePanelMessage:
		if entry.PanelMessage == nil {
			return "", nil
		}
		if entry.PanelMessage.Message == "" {
			return "", nil
		}
		meta["severity"] = "info"
		if entry.PanelMessage.URL != "" {
			meta["page"] = entry.PanelMessage.URL
		}
		return entry.PanelMessage.Message, meta

	case proxy.LogTypeInteraction:
		if entry.Interaction == nil {
			return "", nil
		}
		meta["severity"] = "info"
		return fmt.Sprintf("%s on %s", entry.Interaction.EventType, entry.Interaction.Target.Selector), meta

	case proxy.LogTypeResponsiveRequest:
		// Responsive-mode handoff: the developer dialed into a width and pushed
		// the current layout-shift findings to the agent. Forward as a channel
		// event so the agent can pick it up and fix, then re-verify via
		// __devtool.responsive.setWidth.
		if entry.ResponsiveRequest == nil {
			return "", nil
		}
		meta["severity"] = "info"
		if entry.ResponsiveRequest.URL != "" {
			meta["page"] = entry.ResponsiveRequest.URL
		}
		if rr := entry.ResponsiveRequest; rr.Headline != "" {
			return fmt.Sprintf("Responsive handoff at %dpx: %s", rr.Width, rr.Headline), meta
		}
		return fmt.Sprintf("Responsive handoff at %dpx: %d layout shift(s)",
			entry.ResponsiveRequest.Width, len(entry.ResponsiveRequest.Shifts)), meta

	case proxy.LogTypeDesignEdit:
		// A resize-handle release in Inspect: the developer dragged an
		// element to a new size and asks for that size in the source. The
		// page already wears it as a preview override; the agent writes it.
		if entry.DesignEdit == nil {
			return "", nil
		}
		meta["severity"] = "info"
		if entry.DesignEdit.URL != "" {
			meta["page"] = entry.DesignEdit.URL
		}
		return formatDesignEditChannel(entry.DesignEdit), meta

	default:
		return "", nil
	}
}

// formatDesignEditChannel words a design_edit for the channel: the element,
// the property values to write, and the measured size before and after.
func formatDesignEditChannel(e *proxy.DesignEdit) string {
	target := e.Selector
	if target == "" {
		target = e.XPath
	}
	if target == "" {
		target = "the selected element"
	}
	keys := make([]string, 0, len(e.Deltas))
	for k := range e.Deltas {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		parts = append(parts, k+": "+e.Deltas[k])
	}
	var b strings.Builder
	fmt.Fprintf(&b, "Resized %s with the Inspect handles; make it so in the source: %s.", target, strings.Join(parts, "; "))
	if w, h := e.ComputedBefore["width"], e.ComputedBefore["height"]; w != "" || h != "" {
		fmt.Fprintf(&b, " Size before %s × %s, after %s × %s.", w, h, e.ComputedAfter["width"], e.ComputedAfter["height"])
	}
	if e.OID != "" {
		fmt.Fprintf(&b, " The element carries data-devtool-oid=%q if the selector is weak; the page shows a preview override, not a source change.", e.OID)
	}
	return b.String()
}

// severityOrder defines the ordering of severity levels (lower index = lower severity).
var severityOrder = []string{"trace", "debug", "info", "warning", "error"}

// passesSeverityFilter returns true if the entry's severity meets the threshold.
func passesSeverityFilter(meta map[string]string, threshold string) bool {
	entrySev, ok := meta["severity"]
	if !ok {
		return true
	}
	return severityRank(entrySev) >= severityRank(threshold)
}

// severityRank returns the numeric rank of a severity level. "warn" (the level
// custom logs use, proxy.CustomLog.Level) is an alias of "warning"; without it
// a __devtool.log warn ranked 0 and was dropped at every threshold above trace.
func severityRank(s string) int {
	if s == "warn" {
		s = "warning"
	}
	for i, v := range severityOrder {
		if v == s {
			return i
		}
	}
	return 0
}

// sanitizeMetaKey cleans a meta key to match [a-zA-Z0-9_]+.
// Hyphens become underscores; other invalid characters are dropped.
// The result is lowercased.
func sanitizeMetaKey(key string) string {
	var b strings.Builder
	b.Grow(len(key))
	for _, r := range key {
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '_' {
			b.WriteRune(r)
		} else if r == '-' {
			b.WriteByte('_')
		}
	}
	result := b.String()
	result = strings.ToLower(result)
	return result
}
