package overlay

import (
	"crypto/sha256"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/standardbeagle/agnt/internal/alert"
	"github.com/standardbeagle/agnt/internal/config"
)

// The alert domain types live in internal/alert (their canonical home —
// the incident pipeline consumes them and must not depend on this UI
// package). These aliases keep the scanner/delivery surface source-stable.
type (
	AlertSeverity = alert.AlertSeverity
	AlertPattern  = alert.AlertPattern
	AlertSource   = alert.AlertSource
	AlertMatch    = alert.AlertMatch
)

const (
	AlertSeverityError   = alert.AlertSeverityError
	AlertSeverityWarning = alert.AlertSeverityWarning
	AlertSeverityInfo    = alert.AlertSeverityInfo

	AlertSourceProcess = alert.AlertSourceProcess
	AlertSourceBrowser = alert.AlertSourceBrowser
	AlertSourceHTTP    = alert.AlertSourceHTTP
	AlertSourceUser    = alert.AlertSourceUser
)

// AlertScannerConfig configures the AlertScanner.
type AlertScannerConfig struct {
	// Patterns are additional custom patterns to register.
	Patterns []*AlertPattern

	// DisabledIDs is a set of pattern IDs to disable.
	DisabledIDs []string

	// BatchWindow is how long to collect alerts before flushing.
	// Default: 3 seconds.
	BatchWindow time.Duration

	// DedupeWindow is how long to suppress duplicate alerts.
	// Default: 60 seconds.
	DedupeWindow time.Duration

	// ActivityState returns the current activity state of the AI agent.
	// If non-nil and returns ActivityActive, flush is deferred.
	ActivityState func() ActivityState

	// OnAlert is called when a batch of alerts is ready for delivery.
	OnAlert func(*AlertBatch)

	// RetryInterval is how often the scanner retries delivering deferred alerts.
	// Zero means use the default (2s).
	RetryInterval time.Duration

	// MaxPending caps the depth of the pending batch — the overload throttle.
	// While the agent is busy, flush is deferred and distinct (non-duplicate)
	// alerts accumulate; without a cap a burst would flood the agent's input
	// the moment it goes idle. When pending exceeds MaxPending the scanner
	// evicts the oldest lowest-severity entry (errors are preserved longest)
	// and counts it as suppressed. Zero means use the default (50).
	MaxPending int
}

// Batch-window policy — stated in ONE place so the divergence between the
// short and default windows is explicit rather than inferred from constants
// scattered across files.
//
// Three forces set how long the scanner coalesces before flushing to the agent:
//
//   - defaultBatchWindow (3s): the anti-churn window for ordinary output
//     (warnings/info). Coalescing a noisy log stream over a few seconds keeps
//     the agent from being churned one line at a time. This is the value
//     NewAlertScanner falls back to when the caller sets no BatchWindow, and the
//     "default 3s" referenced by internal/daemon/daemon.go.
//
//   - protectedBatchWindow (150ms): an explicit user action (panel message,
//     sketch, design interaction) should reach an idle agent promptly rather
//     than wait out the error-oriented window.
//
//   - errorBatchWindow (250ms): the HIGHEST-severity signal — an error-level
//     alert such as a dying autostart script / `fatal:` line — is exactly when
//     the agent most needs to steer, so it must not be the slowest to arrive.
//     Chosen slightly above protectedBatchWindow to give a genuine error burst a
//     marginally wider coalesce window (errors storm more readily than user
//     actions) while still delivering ~12x faster than the 3s default. It stays
//     within the 150-300ms band this behaviour was scoped to.
//
// Both short windows only ever pull the flush IN: they apply when strictly
// shorter than the window otherwise in effect, and a later same-severity match
// never pushes the deadline back out. So an error storm coalesces over one
// short window measured from its first line — anti-churn survives, it is just
// fast. All three are honored equally under activity-deferral (nothing lands
// mid-response). Protected/error matches still route through the same dedup and
// overload-throttle path; only the flush TIMING scales with severity.
const (
	defaultBatchWindow   = 3 * time.Second
	protectedBatchWindow = 150 * time.Millisecond
	errorBatchWindow     = 250 * time.Millisecond
)

// matchBufSize is the fixed capacity of the ring buffer for recent matches.
const matchBufSize = 200

// recentLineBufSize is how many recent non-empty lines we retain per scanner
// to attach preceding context ("cause line") to an unparsed catch-all match.
const recentLineBufSize = 3

// unparsedPatternID is the synthetic pattern ID stamped on catch-all matches
// for error-looking lines that no real pattern classified. Surfacing them
// (rather than dropping them) guarantees no genuine error is silently lost;
// downstream consumers key on Category=="unparsed" to render them distinctly.
const unparsedPatternID = "unparsed"

// unparsedErrorRe is a deliberately conservative whole-word heuristic for
// "this stderr line looks like an error" used only as a last resort after the
// real pattern bank declines a line. Word boundaries keep it from firing on
// substrings ("errorless", "refusenik") and the term set is limited to high-
// signal failure vocabulary so ordinary log chatter is not promoted to an
// alert. Existing dedup + batch caps bound any residual flooding.
var unparsedErrorRe = regexp.MustCompile(`(?i)\b(error|errors|failed|failure|exception|fatal|panic|denied|refused|not valid|invalid|unauthorized)\b`)

// unparsedPattern is the synthetic AlertPattern carried by catch-all matches.
var unparsedPattern = &AlertPattern{
	ID:          unparsedPatternID,
	Pattern:     unparsedErrorRe,
	Severity:    AlertSeverityError,
	Category:    "unparsed",
	Description: "Unclassified error-looking output (no specific pattern matched)",
}

// AlertScanner matches process output lines against known error/warning patterns,
// deduplicates, batches, and delivers alerts through a callback.
type AlertScanner struct {
	patterns    []*AlertPattern
	disabledIDs map[string]bool
	patternMu   sync.RWMutex // protects patterns and disabledIDs
	onAlert     func(*AlertBatch)
	actState    func() ActivityState

	batchWindow  time.Duration
	dedupeWindow time.Duration

	mu            sync.Mutex
	pending       []*AlertMatch
	batchTimer    *time.Timer
	batchDeadline time.Time            // absolute time batchTimer will fire; pull-in only
	dedupe        map[string]time.Time // fingerprint -> last seen
	enabled       atomic.Bool
	stopped       atomic.Bool
	// retired is set by StopAsync before Stop runs: from that moment the
	// scanner takes no line, though Stop's flush may still be pending.
	retired       atomic.Bool
	stopCh        chan struct{}
	flushRetries  int
	deferredSince time.Time     // when the current batch was first deferred; zero when not deferring
	maxDeferral   time.Duration // longest a batch waits for a busy agent to go idle
	retryInterval time.Duration
	maxPending    int // overload-throttle high-water mark for pending
	suppressed    int // alerts dropped by the throttle since last flush

	// deliverCh serializes alert delivery. flush() enqueues batches here and a
	// single deliveryLoop goroutine calls onAlert one batch at a time. onAlert
	// injects Enter keystrokes into the PTY and can block for seconds
	// (sendEntersUntilActivity); without this single-consumer serialization two
	// overlapping flush() calls (a rescheduled retry timer racing a fresh batch
	// timer) could call onAlert concurrently and interleave PTY injection.
	deliverCh   chan *AlertBatch
	deliverDone chan struct{}
	// deliveryStarted guards lazy creation of the deliveryLoop goroutine so a
	// scanner that never emits an alert (the common case for short-lived daemon
	// instances in tests) never spins up a goroutine to leak. Guarded by mu.
	deliveryStarted bool

	// clockNow returns the current time. Defaults to time.Now.
	// Tests may substitute a stub to control dedup window checks.
	clockNow func() time.Time

	// afterFunc schedules f to run after d. Defaults to time.AfterFunc.
	// Tests may substitute a stub to control batch/retry timer firing.
	afterFunc func(d time.Duration, f func()) *time.Timer

	// Ring buffer for recent matches (pre-dedup, all matches retained).
	matchBuf     [matchBufSize]*AlertMatch
	matchBufHead int // next write position
	matchBufLen  int // number of entries (max matchBufSize)
	matchBufMu   sync.RWMutex

	// recentLines is a small per-scanner ring of the most recent non-empty
	// lines seen, used to attach a preceding context line to an unparsed
	// catch-all match (e.g. the Prisma invocation anchor that precedes the
	// auth-failure signal). Guarded by lineMu.
	recentLines    [recentLineBufSize]string
	recentLineHead int
	recentLineLen  int
	lineMu         sync.Mutex
}

// AlertScannerConfigFromAlerts translates a project's .agnt.kdl `alerts`
// block into the Patterns/DisabledIDs/BatchWindow/DedupeWindow fields of an
// AlertScannerConfig. It is the single place both agent-facing scanners
// build from config, so the daemon's per-project process-output scanner
// (internal/daemon/daemon.go::buildProjectAlertScanner) and the PTY-side
// browser/HTTP scanner (cmd/agnt/pty_common.go::setupAlertScanner) parse
// `alerts.patterns` / `alerts.disable` / `alerts.batch-window` /
// `alerts.dedupe-window` identically instead of drifting.
//
// The caller still owns OnAlert, ActivityState, and RetryInterval/MaxPending
// — those are delivery-surface concerns, not config concerns.
//
// onInvalidPattern, when non-nil, is called for every config problem this
// function would otherwise have to drop silently: a pattern regex that
// fails to compile, or a severity string that is neither "", "error",
// "warning" (or its alias "warn"), nor "info". Callers must surface these visibly (notifyUser,
// a daemon startup-log entry, …) — see AGENTS.md "No silent failures".
func AlertScannerConfigFromAlerts(cfg *config.AlertsConfig, onInvalidPattern func(patternID, reason string)) AlertScannerConfig {
	var out AlertScannerConfig
	if cfg == nil {
		return out
	}
	if cfg.BatchWindow > 0 {
		out.BatchWindow = time.Duration(cfg.BatchWindow) * time.Second
	}
	if cfg.DedupeWindow > 0 {
		out.DedupeWindow = time.Duration(cfg.DedupeWindow) * time.Second
	}
	out.DisabledIDs = cfg.Disable

	// Sorted so problems are reported, and patterns tried, in a stable order.
	for _, id := range slices.Sorted(maps.Keys(cfg.Patterns)) {
		pcfg := cfg.Patterns[id]
		if pcfg == nil {
			continue
		}
		compiled, err := regexp.Compile(pcfg.Pattern)
		if err != nil {
			if onInvalidPattern != nil {
				onInvalidPattern(id, fmt.Sprintf("invalid regex %q, the pattern will never fire: %v", pcfg.Pattern, err))
			}
			continue
		}
		var sev AlertSeverity
		switch pcfg.Severity {
		case "", "error":
			sev = AlertSeverityError
		case "warning", "warn": // "warn" loaded as warning before validation existed
			sev = AlertSeverityWarning
		case "info":
			sev = AlertSeverityInfo
		default:
			if onInvalidPattern != nil {
				onInvalidPattern(id, fmt.Sprintf("unknown severity %q (want error|warning|info); defaulting to error", pcfg.Severity))
			}
			sev = AlertSeverityError
		}
		out.Patterns = append(out.Patterns, &AlertPattern{
			ID:       id,
			Pattern:  compiled,
			Severity: sev,
			Category: "custom",
		})
	}
	return out
}

// NewAlertScanner creates and starts a new AlertScanner with the given config.
func NewAlertScanner(cfg AlertScannerConfig) *AlertScanner {
	batchWindow := cfg.BatchWindow
	if batchWindow == 0 {
		batchWindow = defaultBatchWindow
	}
	dedupeWindow := cfg.DedupeWindow
	if dedupeWindow == 0 {
		dedupeWindow = 60 * time.Second
	}

	disabledIDs := make(map[string]bool, len(cfg.DisabledIDs))
	for _, id := range cfg.DisabledIDs {
		disabledIDs[id] = true
	}

	retryInterval := cfg.RetryInterval
	if retryInterval == 0 {
		retryInterval = 2 * time.Second
	}

	maxPending := cfg.MaxPending
	if maxPending == 0 {
		maxPending = 50
	}

	s := &AlertScanner{
		patterns:      append(DefaultAlertPatterns(), cfg.Patterns...),
		disabledIDs:   disabledIDs,
		onAlert:       cfg.OnAlert,
		actState:      cfg.ActivityState,
		batchWindow:   batchWindow,
		dedupeWindow:  dedupeWindow,
		dedupe:        make(map[string]time.Time),
		stopCh:        make(chan struct{}),
		maxDeferral:   maxActivityDeferral,
		retryInterval: retryInterval,
		maxPending:    maxPending,
		clockNow:      time.Now,
		afterFunc:     time.AfterFunc,
		deliverCh:     make(chan *AlertBatch, 128),
		deliverDone:   make(chan struct{}),
	}
	s.enabled.Store(true)

	// deliveryLoop starts lazily on the first enqueue — see ensureDeliveryLoop.

	return s
}

// ProcessLine checks a single line of output against all enabled patterns.
func (s *AlertScanner) ProcessLine(line string, scriptID string) {
	s.ProcessLineWithLifetime(line, scriptID, nil)
}

// ProcessLineWithLifetime is ProcessLine with an opaque resource-lifetime
// token that survives the scanner's deferred batch delivery.
func (s *AlertScanner) ProcessLineWithLifetime(line string, scriptID string, lifetimeToken any) {
	if !s.enabled.Load() || s.stopped.Load() || s.retired.Load() {
		return
	}
	if strings.TrimSpace(line) == "" {
		return
	}

	var matched *AlertMatch

	s.patternMu.RLock()
	for _, p := range s.patterns {
		if s.disabledIDs[p.ID] {
			continue
		}
		if p.Pattern.MatchString(line) {
			matched = &AlertMatch{
				Pattern:       p,
				Line:          strings.TrimSpace(line),
				Timestamp:     s.clockNow(),
				ScriptID:      scriptID,
				LifetimeToken: lifetimeToken,
			}
			break // One pattern match per line is sufficient
		}
	}
	s.patternMu.RUnlock()

	if matched != nil {
		s.recordMatch(matched)
		s.addMatch(matched)
		s.pushRecentLine(strings.TrimSpace(line))
		return
	}

	trimmed := strings.TrimSpace(line)

	// Structured parsers ([G3]): fold a recognized multi-line/noisy error block
	// (Prisma client error, raw DB-auth failure) into a single compact
	// {kind, message, file:line} line BEFORE the catch-all, so the agent gets
	// structure instead of a dump. Runs only on lines the pattern bank did not
	// classify. The cause line reaches back into the recent-line ring for the
	// preceding banner/call-site.
	if se, ok := runStructuredParsers(trimmed, s.recentSnapshot()); ok {
		sp := &AlertPattern{
			ID:          "structured-" + se.Kind,
			Severity:    AlertSeverity(se.Severity),
			Category:    se.Category,
			Description: "structured " + se.Kind + " error",
		}
		m := &AlertMatch{
			Pattern:       sp,
			Line:          se.Compact(),
			Timestamp:     s.clockNow(),
			ScriptID:      scriptID,
			LifetimeToken: lifetimeToken,
		}
		s.recordMatch(m)
		s.addMatch(m)
		s.pushRecentLine(trimmed)
		return
	}

	// Structural prefix lines (Prisma block header/invocation banner) are folded
	// by the structured parser at the cause line — don't surface them as
	// standalone unparsed noise. They remain in the recent ring for that fold.
	if isStructuralPrefix(trimmed) {
		s.pushRecentLine(trimmed)
		return
	}

	// Catch-all: a line that no real pattern classified but that looks like
	// an error must still surface, marked unparsed, so nothing is silently
	// dropped. Keep the heuristic conservative; rely on dedup + batch caps to
	// bound flooding. Operators who want the safety net off can disable it
	// like any other pattern via DisablePattern(unparsedPatternID).
	s.patternMu.RLock()
	catchAllDisabled := s.disabledIDs[unparsedPatternID]
	s.patternMu.RUnlock()

	if !catchAllDisabled && unparsedErrorRe.MatchString(trimmed) {
		um := &AlertMatch{
			Pattern:       unparsedPattern,
			Line:          s.withRecentContext(trimmed),
			Timestamp:     s.clockNow(),
			ScriptID:      scriptID,
			LifetimeToken: lifetimeToken,
		}
		s.recordMatch(um)
		s.addMatch(um)
	}

	s.pushRecentLine(trimmed)
}

// pushRecentLine records a non-empty line in the per-scanner recent-line ring.
func (s *AlertScanner) pushRecentLine(line string) {
	if line == "" {
		return
	}
	s.lineMu.Lock()
	s.recentLines[s.recentLineHead] = line
	s.recentLineHead = (s.recentLineHead + 1) % recentLineBufSize
	if s.recentLineLen < recentLineBufSize {
		s.recentLineLen++
	}
	s.lineMu.Unlock()
}

// recentSnapshot returns the buffered recent non-empty lines, oldest→newest,
// for structured parsers that need to reach back for a preceding banner or
// call-site line.
func (s *AlertScanner) recentSnapshot() []string {
	s.lineMu.Lock()
	defer s.lineMu.Unlock()
	if s.recentLineLen == 0 {
		return nil
	}
	out := make([]string, 0, s.recentLineLen)
	start := (s.recentLineHead - s.recentLineLen + recentLineBufSize) % recentLineBufSize
	for i := 0; i < s.recentLineLen; i++ {
		out = append(out, s.recentLines[(start+i)%recentLineBufSize])
	}
	return out
}

// withRecentContext prefixes the signal line with the single most recent
// non-blank, non-duplicate preceding line as a compact "cause" hint. Kept to
// one line to stay token-efficient — no raw multi-line dumps.
func (s *AlertScanner) withRecentContext(signal string) string {
	s.lineMu.Lock()
	defer s.lineMu.Unlock()
	if s.recentLineLen == 0 {
		return signal
	}
	// Most recent line is one slot behind head.
	prev := s.recentLines[(s.recentLineHead-1+recentLineBufSize)%recentLineBufSize]
	if prev == "" || prev == signal {
		return signal
	}
	return prev + " | " + signal
}

// Inject adds a pre-classified match to the scanner without regex
// matching, sharing the same dedup / batch / activity-defer pipeline as
// regex-matched alerts. Used by non-process sources (browser-JS errors,
// HTTP errors) so every PTY-bound alert flows through one queue. The
// canonical-queue invariant (see .claude/skills/messaging-queue) requires
// callers to use this entry point rather than writing directly to the
// PTY.
//
// Callers that classify by canonical message (rather than regex pattern)
// must still set Pattern.ID + Pattern.Severity so dedup keying and
// severity ordering work. Source distinguishes presentation; RenderedText
// is the pre-formatted text for the non-process render path.
func (s *AlertScanner) Inject(m *AlertMatch) {
	if m == nil || !s.enabled.Load() || s.stopped.Load() || s.retired.Load() {
		return
	}
	if m.Pattern == nil {
		return
	}
	if m.Timestamp.IsZero() {
		m.Timestamp = s.clockNow()
	}
	s.recordMatch(m)
	s.addMatch(m)
}

// addMatch adds a match to the pending batch, applying deduplication.
func (s *AlertScanner) addMatch(m *AlertMatch) {
	fp := fingerprint(m.Pattern.ID, m.Line)

	s.mu.Lock()
	defer s.mu.Unlock()

	// Deduplicate — but never for protected (explicit user action) content: a
	// user repeating an action means it intentionally, so each one is delivered.
	if !m.Protected {
		if lastSeen, ok := s.dedupe[fp]; ok {
			if s.clockNow().Sub(lastSeen) < s.dedupeWindow {
				return
			}
		}
		s.dedupe[fp] = s.clockNow()
	}

	s.pending = append(s.pending, m)

	// Overload throttle: keep the pending batch bounded. When the agent is
	// busy, flush is deferred and distinct alerts pile up here; without this
	// cap a burst would dump everything into the agent's input at once. Evict
	// the oldest lowest-severity droppable entry so genuine errors survive
	// longest, and count the drop so flush can append a "N suppressed" summary.
	// Protected entries are never evicted — if the queue is entirely protected
	// it is allowed to exceed the cap rather than drop user content.
	if s.maxPending > 0 && len(s.pending) > s.maxPending {
		if s.evictOneLocked() {
			s.suppressed++
		}
	}

	// Schedule the batch flush, scaling the coalesce window by severity (see the
	// batch-window policy block). Higher-severity / protected matches target a
	// shorter window; if one arrives while a longer window is already pending,
	// pull the deadline IN. The pull is strictly one-directional (earlier only),
	// so an error storm cannot repeatedly defer its own flush — the batch fires a
	// short window after its FIRST high-severity line and coalesces the rest.
	window := s.batchWindowFor(m)
	deadline := s.clockNow().Add(window)
	switch {
	case s.batchTimer == nil:
		s.batchDeadline = deadline
		s.batchTimer = s.afterFunc(window, func() { s.flush() })
	case s.flushRetries == 0 && deadline.Before(s.batchDeadline):
		// A pending normal batch timer (not an activity-deferral retry) is set
		// to fire later than this higher-severity match wants. Pull it in.
		s.batchTimer.Stop()
		s.batchDeadline = deadline
		s.batchTimer = s.afterFunc(window, func() { s.flush() })
	}
}

// batchWindowFor returns the coalesce window a single match should target. The
// highest-severity signals collapse the wait: an explicit user action, and an
// error-level alert (a dying autostart script / `fatal:` line), each flush at
// their short window so they reach the agent promptly; warnings/info keep the
// full anti-churn window. A short window only applies when strictly shorter than
// the configured batch window, so callers with an already-tiny window (tests)
// are unaffected. Coalescing still applies within the returned window — a
// shorter window bounds latency, it does not disable dedup/batching.
func (s *AlertScanner) batchWindowFor(m *AlertMatch) time.Duration {
	w := s.batchWindow
	if m.Protected && protectedBatchWindow < w {
		w = protectedBatchWindow
	}
	if m.Pattern != nil && m.Pattern.Severity == AlertSeverityError && errorBatchWindow < w {
		w = errorBatchWindow
	}
	return w
}

// evictOneLocked removes a single droppable entry from pending to honor the
// overload cap. It drops the oldest entry of the lowest severity present (info
// before warning before error), so error-level alerts are retained the longest
// under sustained pressure. Protected (explicit user action) entries are never
// dropped. Returns true if an entry was evicted. Caller must hold s.mu.
func (s *AlertScanner) evictOneLocked() bool {
	for _, sev := range []AlertSeverity{AlertSeverityInfo, AlertSeverityWarning, AlertSeverityError} {
		for i, m := range s.pending {
			if m.Protected {
				continue
			}
			if m.Pattern.Severity == sev {
				s.pending = append(s.pending[:i], s.pending[i+1:]...)
				return true
			}
		}
	}
	// Everything pending is protected (or has no recognized severity): drop
	// nothing — user content is never sacrificed to the cap.
	return false
}

// QueueDepth is a point-in-time snapshot of the alert queue, surfaced to the
// overlay status bar and overview panel so the developer can see throttling.
type QueueDepth struct {
	Pending    int  // entries waiting in the current batch
	Suppressed int  // alerts dropped by the throttle since the last flush
	Deferred   bool // flush is currently held off because the agent is busy
}

// DepthSnapshot returns the current queue depth for display. Safe for
// concurrent use.
func (s *AlertScanner) DepthSnapshot() QueueDepth {
	s.mu.Lock()
	defer s.mu.Unlock()
	return QueueDepth{
		Pending:    len(s.pending),
		Suppressed: s.suppressed,
		Deferred:   s.flushRetries > 0,
	}
}

// pruneDedup removes expired dedup entries.
func (s *AlertScanner) pruneDedup() {
	s.mu.Lock()
	defer s.mu.Unlock()

	now := s.clockNow()
	for fp, ts := range s.dedupe {
		if now.Sub(ts) > s.dedupeWindow {
			delete(s.dedupe, fp)
		}
	}
}

// AddPattern registers an additional alert pattern.
func (s *AlertScanner) AddPattern(p *AlertPattern) {
	s.patternMu.Lock()
	defer s.patternMu.Unlock()
	s.patterns = append(s.patterns, p)
}

// DisablePattern disables a pattern by ID.
func (s *AlertScanner) DisablePattern(id string) {
	s.patternMu.Lock()
	defer s.patternMu.Unlock()
	s.disabledIDs[id] = true
}

// SetEnabled enables or disables the scanner.
func (s *AlertScanner) SetEnabled(enabled bool) {
	s.enabled.Store(enabled)
}

// recordMatch stores a match in the ring buffer. Called from ProcessLine
// before addMatch, so it captures every match regardless of dedup.
func (s *AlertScanner) recordMatch(m *AlertMatch) {
	s.matchBufMu.Lock()
	s.matchBuf[s.matchBufHead] = m
	s.matchBufHead = (s.matchBufHead + 1) % matchBufSize
	if s.matchBufLen < matchBufSize {
		s.matchBufLen++
	}
	s.matchBufMu.Unlock()
}

// RecentMatches returns matches from the ring buffer with timestamp >= since.
// If since is the zero time, all buffered matches are returned.
// Results are ordered oldest-to-newest.
func (s *AlertScanner) RecentMatches(since time.Time) []*AlertMatch {
	s.matchBufMu.RLock()
	defer s.matchBufMu.RUnlock()

	if s.matchBufLen == 0 {
		return nil
	}

	// Start index is the oldest entry in the ring buffer.
	start := (s.matchBufHead - s.matchBufLen + matchBufSize) % matchBufSize
	isZero := since.IsZero()

	result := make([]*AlertMatch, 0, s.matchBufLen)
	for i := 0; i < s.matchBufLen; i++ {
		idx := (start + i) % matchBufSize
		m := s.matchBuf[idx]
		if isZero || !m.Timestamp.Before(since) {
			result = append(result, m)
		}
	}
	return result
}

// fingerprint creates a dedup key from pattern ID and the matched line.
func fingerprint(patternID, line string) string {
	h := sha256.Sum256([]byte(strings.TrimSpace(line)))
	return patternID + ":" + fmt.Sprintf("%x", h[:8])
}
