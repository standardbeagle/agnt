package proxy

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	mrand "math/rand/v2"
	"net/http"
	"regexp"
	"slices"
	"sort"
	"sync"
	"sync/atomic"
	"time"
)

// ChaosType defines the type of chaos to inject
type ChaosType string

const (
	// Network chaos
	ChaosLatency    ChaosType = "latency"     // Add delays to responses
	ChaosBandwidth  ChaosType = "bandwidth"   // Limit data transfer rate
	ChaosPacketLoss ChaosType = "packet_loss" // Drop random requests
	ChaosDisconnect ChaosType = "disconnect"  // Drop connection mid-response
	ChaosSlowClose  ChaosType = "slow_close"  // Delay TCP close
	// ChaosLostResponse lets the request through and loses the answer: the
	// server did the work and the caller cannot know it.
	ChaosLostResponse ChaosType = "lost_response"

	// Response timing
	ChaosSlowDrip   ChaosType = "slow_drip"    // Trickle bytes slowly
	ChaosTimeout    ChaosType = "timeout"      // Never respond (simulate timeout)
	ChaosStale      ChaosType = "stale"        // Very long delays (hours)
	ChaosOutOfOrder ChaosType = "out_of_order" // Reorder responses

	// HTTP errors
	ChaosHTTPError ChaosType = "http_error" // Inject HTTP error codes
	ChaosRateLimit ChaosType = "rate_limit" // Simulate rate limiting (429)

	// Data corruption
	ChaosBitFlip     ChaosType = "bit_flip"     // Random byte changes
	ChaosTruncate    ChaosType = "truncate"     // Cut off response body
	ChaosCorruptJSON ChaosType = "corrupt_json" // Malform JSON responses

	// Protocol edge cases
	ChaosChunkedAbort ChaosType = "chunked_abort" // No terminal chunk
	ChaosPartialBody  ChaosType = "partial_body"  // Incomplete body
	ChaosHeaderBomb   ChaosType = "header_bomb"   // Many headers
)

// LoggingMode defines how chaos events are logged
type LoggingMode int32

const (
	LoggingModeSilent      LoggingMode = 0 // No chaos-specific logging
	LoggingModeTesting     LoggingMode = 1 // Log session start/stop + stats
	LoggingModeCoordinated LoggingMode = 2 // Minimal logging
)

// ChaosRule defines a single chaos behavior
type ChaosRule struct {
	ID      string    `json:"id"`
	Name    string    `json:"name"`
	Type    ChaosType `json:"type"`
	Enabled bool      `json:"enabled"`

	// Matching criteria
	URLPattern  string   `json:"url_pattern,omitempty"` // Regex pattern for URL
	Methods     []string `json:"methods,omitempty"`     // HTTP methods (empty = all)
	Probability float64  `json:"probability,omitempty"` // 0.0-1.0, default 1.0
	MaxHits     int64    `json:"max_hits,omitempty"`    // Stop after this many requests (0 = no limit)
	// BodyPattern is a regex matched against the request body. A rule with
	// one never matches a request whose body the proxy could not read
	// (none, chunked, or over maxChaosMatchBody).
	BodyPattern string `json:"body_pattern,omitempty"`
	// GraphQLOperation matches a GraphQL request by operation name: the
	// body's operationName, else the name in its query document (any entry
	// of a batch), else a GET's operationName query parameter.
	GraphQLOperation string `json:"graphql_operation,omitempty"`

	// Latency config
	MinLatencyMs int `json:"min_latency_ms,omitempty"`
	MaxLatencyMs int `json:"max_latency_ms,omitempty"`
	JitterMs     int `json:"jitter_ms,omitempty"`

	// Slow-drip config
	BytesPerMs int `json:"bytes_per_ms,omitempty"` // Bytes to write per millisecond
	ChunkSize  int `json:"chunk_size,omitempty"`   // Size of each write chunk

	// Connection drop config
	DropAfterPercent float64 `json:"drop_after_percent,omitempty"` // Drop after % of body
	DropAfterBytes   int64   `json:"drop_after_bytes,omitempty"`   // Drop after N bytes

	// Error injection config
	ErrorCodes   []int  `json:"error_codes,omitempty"` // HTTP status codes
	ErrorMessage string `json:"error_message,omitempty"`

	// Truncation config
	TruncatePercent float64 `json:"truncate_percent,omitempty"` // Keep this % of response

	// Out-of-order config
	ReorderMinRequests int `json:"reorder_min_requests,omitempty"` // Min concurrent to reorder
	ReorderMaxWaitMs   int `json:"reorder_max_wait_ms,omitempty"`  // Max wait for batch

	// Stale config
	StaleDelayMs int64 `json:"stale_delay_ms,omitempty"` // Delay in milliseconds

	// Compiled regexes (internal)
	urlRegex  *regexp.Regexp
	bodyRegex *regexp.Regexp

	// probe marks a rule owned by a running security audit (AddProbeRule).
	// It cannot be set from JSON or the panel. A probe rule matches even while
	// the engine is off (without waking the user's rules), and only requests
	// probeGate admits — the audit's own labelled requests.
	probe     bool
	probeGate func(*http.Request) bool
}

// RunOwned reports whether r was added by a running security audit.
func (r *ChaosRule) RunOwned() bool { return r != nil && r.probe }

// AnyRunOwned reports whether any of rules was added by a security audit.
func AnyRunOwned(rules []*ChaosRule) bool {
	for _, r := range rules {
		if r.RunOwned() {
			return true
		}
	}
	return false
}

// ChaosConfig defines chaos rules for a proxy
type ChaosConfig struct {
	Enabled     bool         `json:"enabled"`
	Rules       []*ChaosRule `json:"rules"`
	GlobalOdds  float64      `json:"global_odds,omitempty"` // 0.0-1.0, applies to all
	Seed        int64        `json:"seed,omitempty"`        // For reproducible chaos
	LoggingMode LoggingMode  `json:"logging_mode,omitempty"`
}

// ChaosStats tracks chaos injection statistics
type ChaosStats struct {
	TotalRequests   int64            `json:"total_requests"`
	AffectedCount   int64            `json:"affected_count"`
	LatencyInjected int64            `json:"latency_injected_ms"`
	ErrorsInjected  int64            `json:"errors_injected"`
	DropsInjected   int64            `json:"drops_injected"`
	TruncatedCount  int64            `json:"truncated_count"`
	ReorderedCount  int64            `json:"reordered_count"`
	RuleStats       map[string]int64 `json:"rule_stats"` // Rule ID -> times applied
}

// ChaosEngine manages chaos rules and injection
type ChaosEngine struct {
	enabled     atomic.Bool
	loggingMode atomic.Int32
	// probeRules counts security-audit rules (AddProbeRule), so a disabled
	// engine with none skips matching without taking the lock.
	probeRules atomic.Int32
	// needsBody is set while any rule matches on the request body.
	needsBody atomic.Bool

	// swallowDetect toggles the daemon-side swallowed-error heuristic for this
	// proxy. Controlled at runtime from the browser chaos panel (not config):
	// when on, injected error faults that produce no app-side error are raised
	// as incidents. Read at the injection site to stamp the fault entry.
	swallowDetect atomic.Bool

	mu     sync.RWMutex
	config *ChaosConfig
	rules  []*chaosRuleState

	// rng is lock-free: unseeded draws use math/rand/v2's concurrency-safe
	// process-global PRNG; seeded (deterministic) draws use an atomic-counter
	// SplitMix64 stream. Used on the hot per-request path where ce.mu is only
	// RLocked, so it must tolerate concurrent draws without a mutex.
	rng chaosRand

	// Reorder queue for out-of-order responses
	reorderQueue *ReorderQueue

	// Statistics (lock-free)
	stats chaosStatsAtomic

	// Optional logger for chaos testing mode
	logger *TrafficLogger

	// onChange is invoked (asynchronously) after any mutation to enabled
	// state, config, rules, or stats reset. Used by ProxyServer to push
	// chaos_state updates to connected browser clients regardless of which
	// control surface (MCP, hub, browser panel) made the change.
	onChange atomic.Pointer[func()]
	// notifyPending coalesces bursts of mutations onto a single in-flight
	// notification goroutine instead of one unbounded goroutine per change.
	notifyPending atomic.Bool
	// notifyDirty records a change that arrived while a notification was in
	// flight, so the in-flight goroutine runs once more and the last state is
	// always pushed (a burst never ends on a stale snapshot).
	notifyDirty atomic.Bool
	// statsArmed throttles injection-driven pushes: the live intercept count
	// on the page (agent-loop.js chaos HUD) updates at most every
	// statsPushInterval however fast requests are injected.
	statsArmed atomic.Bool

	// hits is the hit log the page's chaos HUD lists: the last
	// chaosHitLogSize requests a rule affected, written lock-free on the hot
	// path (hitSeq picks the slot). Read by Snapshot (RecentHits).
	hits   [chaosHitLogSize]atomic.Pointer[ChaosHit]
	hitSeq atomic.Uint64
}

// chaosHitLogSize bounds the hit log carried in every chaos_state push.
const chaosHitLogSize = 8

// maxHitPath caps the request path+query a hit records.
const maxHitPath = 160

// ChaosHit is one request chaos rules affected: when, which request, and the
// ids of the rules that matched it. The page names the fault from the rule
// (its error codes or latency), so the hit log reads "GET /api/report?kind=
// orders → 500 injected".
type ChaosHit struct {
	At     int64    `json:"at"` // unix milliseconds
	Method string   `json:"method"`
	Path   string   `json:"path"`
	Rules  []string `json:"rules"`
}

// statsPushInterval bounds how often an injected fault pushes a chaos_state
// refresh to the page.
const statsPushInterval = 250 * time.Millisecond

// chaosRuleState holds a rule with atomic enabled state
type chaosRuleState struct {
	rule    *ChaosRule
	enabled atomic.Bool
	applied atomic.Int64
}

// chaosStatsAtomic holds atomic counters for stats
type chaosStatsAtomic struct {
	totalRequests   atomic.Int64
	affectedCount   atomic.Int64
	latencyInjected atomic.Int64
	errorsInjected  atomic.Int64
	dropsInjected   atomic.Int64
	truncatedCount  atomic.Int64
	reorderedCount  atomic.Int64
}

// reset zeroes every counter with atomic stores. It must NOT be done by
// whole-struct assignment (`s = chaosStatsAtomic{}`): the hot request path
// (MatchingRules) and GetStats touch these fields with atomic Add/Load while
// holding only an RLock or no lock at all, so overwriting the struct memory
// races with those atomic accesses. Per-field Store keeps every access atomic.
func (s *chaosStatsAtomic) reset() {
	s.totalRequests.Store(0)
	s.affectedCount.Store(0)
	s.latencyInjected.Store(0)
	s.errorsInjected.Store(0)
	s.dropsInjected.Store(0)
	s.truncatedCount.Store(0)
	s.reorderedCount.Store(0)
}

// NewChaosEngine creates a new chaos engine
func NewChaosEngine(logger *TrafficLogger) *ChaosEngine {
	ce := &ChaosEngine{
		logger: logger,
	}
	ce.reorderQueue = NewReorderQueue(ce)
	return ce
}

// Stop stops the chaos engine and drains its background goroutines.
// Must be called when the owning ProxyServer shuts down.
func (ce *ChaosEngine) Stop() {
	ce.reorderQueue.Stop()
}

// SetSwallowDetect toggles the swallowed-error heuristic for this proxy and
// notifies listeners so the panel reflects the new state.
func (ce *ChaosEngine) SetSwallowDetect(on bool) {
	ce.swallowDetect.Store(on)
	ce.notifyChange()
}

// SwallowDetectEnabled reports whether swallowed-error detection is active.
func (ce *ChaosEngine) SwallowDetectEnabled() bool {
	return ce.swallowDetect.Load()
}

// SetOnChange registers a callback fired after any chaos mutation.
func (ce *ChaosEngine) SetOnChange(fn func()) {
	ce.onChange.Store(&fn)
}

// notifyChange fires the onChange callback on a single coalesced goroutine.
// Async so callers may invoke it while holding ce.mu without deadlocking
// callbacks that read engine state. A burst of mutations (e.g. rapid rule
// toggles) collapses into one in-flight notification rather than spawning an
// unbounded goroutine per change; state pushes are idempotent, so the
// intermediate states need no individual broadcast.
func (ce *ChaosEngine) notifyChange() {
	if ce.onChange.Load() == nil {
		return
	}
	ce.notifyDirty.Store(true)
	if !ce.notifyPending.CompareAndSwap(false, true) {
		return
	}
	go func() {
		for {
			ce.notifyDirty.Store(false)
			if fn := ce.onChange.Load(); fn != nil && *fn != nil {
				(*fn)()
			}
			ce.notifyPending.Store(false)
			// A change that landed while fn ran must still be pushed; re-take
			// the slot unless another goroutine already has.
			if !ce.notifyDirty.Load() || !ce.notifyPending.CompareAndSwap(false, true) {
				return
			}
		}
	}()
}

// notifyStats schedules one state push after an injection, throttled to
// statsPushInterval, so the page's intercept counter tracks live traffic
// without a broadcast per request.
func (ce *ChaosEngine) notifyStats() {
	if ce.onChange.Load() == nil {
		return
	}
	if !ce.statsArmed.CompareAndSwap(false, true) {
		return
	}
	time.AfterFunc(statsPushInterval, func() {
		ce.statsArmed.Store(false)
		ce.notifyChange()
	})
}

// Enable enables chaos injection
func (ce *ChaosEngine) Enable() {
	ce.enabled.Store(true)
	ce.notifyChange()
}

// Disable disables chaos injection
func (ce *ChaosEngine) Disable() {
	ce.enabled.Store(false)
	ce.notifyChange()
}

// IsEnabled returns whether chaos is enabled
func (ce *ChaosEngine) IsEnabled() bool {
	return ce.enabled.Load()
}

// SetLoggingMode sets the logging mode
func (ce *ChaosEngine) SetLoggingMode(mode LoggingMode) {
	ce.loggingMode.Store(int32(mode))
}

// GetLoggingMode returns the current logging mode
func (ce *ChaosEngine) GetLoggingMode() LoggingMode {
	return LoggingMode(ce.loggingMode.Load())
}

// SetConfig sets the chaos configuration
func (ce *ChaosEngine) SetConfig(config *ChaosConfig) error {
	ce.mu.Lock()
	defer ce.mu.Unlock()

	// Compile URL patterns
	rules := make([]*chaosRuleState, 0, len(config.Rules))
	for _, r := range config.Rules {
		if err := r.compile(); err != nil {
			return err
		}

		// Set defaults
		if r.Probability == 0 {
			r.Probability = 1.0
		}

		state := &chaosRuleState{rule: r}
		state.enabled.Store(r.Enabled)
		rules = append(rules, state)
	}

	ce.config = config
	// A running security audit's rule survives a config replacement; the run
	// removes it itself when its window closes.
	ce.rules = append(rules, ce.probeStatesLocked()...)
	ce.recountProbeLocked()
	// A new rule set is a new run: counters that kept the old set's hits
	// made affected_count disagree with the new rules' rule_stats.
	ce.stats.reset()
	ce.clearHits()
	ce.enabled.Store(config.Enabled)
	ce.loggingMode.Store(int32(config.LoggingMode))

	// Seed RNG if specified
	if config.Seed != 0 {
		ce.rng.Reseed(config.Seed)
	}

	ce.notifyChange()
	return nil
}

// chaosRand is a lock-free random source. With no seed set, draws delegate to
// math/rand/v2's process-global PRNG (safe for concurrent use, no visible
// locking). With a seed set, draws come from a SplitMix64 counter stream:
// draw n is mix(seed + n*gamma), so concurrent goroutines share one atomic
// counter and never share mutable generator state.
//
// Seeded determinism is per-draw-count, not per-draw-order: concurrent
// requests interleave their counter increments nondeterministically — exactly
// as they interleaved mutex acquisition before. Serial use (tests) is fully
// reproducible.
type chaosRand struct {
	seed atomic.Int64 // 0 = unseeded → process-global PRNG
	seq  atomic.Uint64
}

// splitmix64Gamma is the SplitMix64 state increment ("golden gamma").
const splitmix64Gamma = 0x9E3779B97F4A7C15

// splitmix64Mix is the SplitMix64 output mixing function.
func splitmix64Mix(x uint64) uint64 {
	x = (x ^ (x >> 30)) * 0xBF58476D1CE4E5B9
	x = (x ^ (x >> 27)) * 0x94D049BB133111EB
	return x ^ (x >> 31)
}

// Reseed switches the source to a deterministic stream starting from seed.
func (r *chaosRand) Reseed(seed int64) {
	r.seq.Store(0)
	r.seed.Store(seed)
}

func (r *chaosRand) next(seed int64) uint64 {
	return splitmix64Mix(uint64(seed) + r.seq.Add(1)*splitmix64Gamma)
}

// Float64 returns a uniform value in [0, 1).
func (r *chaosRand) Float64() float64 {
	if s := r.seed.Load(); s != 0 {
		return float64(r.next(s)>>11) / (1 << 53)
	}
	return mrand.Float64()
}

// Intn returns a uniform value in [0, n). n must be > 0. The seeded path uses
// a plain modulo — the bias (< 2⁻⁵² for chaos-sized n) is irrelevant here.
func (r *chaosRand) Intn(n int) int {
	if s := r.seed.Load(); s != 0 {
		return int(r.next(s) % uint64(n))
	}
	return mrand.IntN(n)
}

// GetConfig returns the current configuration
func (ce *ChaosEngine) GetConfig() *ChaosConfig {
	ce.mu.RLock()
	defer ce.mu.RUnlock()
	return ce.config
}

// ChaosRuleSnapshot is a point-in-time view of a rule with its live enabled
// state and applied count. Rules added via AddRule never sync back into
// config.Rules, and per-rule toggles live in chaosRuleState — so UI surfaces
// must read this snapshot, not GetConfig.
type ChaosRuleSnapshot struct {
	*ChaosRule
	Enabled bool  `json:"enabled"`
	Applied int64 `json:"applied"`
}

// ChaosSnapshot is the full live state of the engine for UI consumption.
type ChaosSnapshot struct {
	Enabled    bool                 `json:"enabled"`
	GlobalOdds float64              `json:"global_odds,omitempty"`
	Seed       int64                `json:"seed,omitempty"`
	Rules      []*ChaosRuleSnapshot `json:"rules"`
	Stats      ChaosStats           `json:"stats"`
	// SwallowDetect mirrors the runtime swallowed-error toggle so the panel
	// renders the switch in the right position.
	SwallowDetect bool `json:"swallow_detect"`
	// Recent is the hit log, newest first (at most chaosHitLogSize).
	Recent []ChaosHit `json:"recent,omitempty"`
}

// Snapshot returns the live engine state: master enabled flag, config-level
// knobs, and every rule with its current enabled state and applied count.
func (ce *ChaosEngine) Snapshot() *ChaosSnapshot {
	snap := &ChaosSnapshot{
		Enabled:       ce.enabled.Load(),
		SwallowDetect: ce.swallowDetect.Load(),
	}

	ce.mu.RLock()
	if ce.config != nil {
		snap.GlobalOdds = ce.config.GlobalOdds
		snap.Seed = ce.config.Seed
	}
	snap.Rules = make([]*ChaosRuleSnapshot, 0, len(ce.rules))
	for _, r := range ce.rules {
		rc := copyRule(r.rule)
		rc.Enabled = r.enabled.Load()
		snap.Rules = append(snap.Rules, &ChaosRuleSnapshot{
			ChaosRule: rc,
			Enabled:   rc.Enabled,
			Applied:   r.applied.Load(),
		})
	}
	ce.mu.RUnlock()

	snap.Stats = ce.GetStats()
	snap.Recent = ce.RecentHits()
	return snap
}

// recordHit appends one affected request to the hit log. Lock-free: each
// writer claims the next slot of the ring.
func (ce *ChaosEngine) recordHit(req *http.Request, rules []*ChaosRule) {
	path := req.URL.Path
	if req.URL.RawQuery != "" {
		path += "?" + req.URL.RawQuery
	}
	if len(path) > maxHitPath {
		path = path[:maxHitPath] + "…"
	}
	ids := make([]string, 0, len(rules))
	for _, r := range rules {
		ids = append(ids, r.ID)
	}
	h := &ChaosHit{At: time.Now().UnixMilli(), Method: req.Method, Path: path, Rules: ids}
	n := ce.hitSeq.Add(1)
	ce.hits[(n-1)%chaosHitLogSize].Store(h)
}

// RecentHits returns the hit log, newest first.
func (ce *ChaosEngine) RecentHits() []ChaosHit {
	out := make([]ChaosHit, 0, chaosHitLogSize)
	for i := range ce.hits {
		if h := ce.hits[i].Load(); h != nil {
			out = append(out, *h)
		}
	}
	sort.Slice(out, func(a, b int) bool { return out[a].At > out[b].At })
	return out
}

// clearHits empties the hit log (a cleared rule set or reset stats starts a
// fresh run).
func (ce *ChaosEngine) clearHits() {
	for i := range ce.hits {
		ce.hits[i].Store(nil)
	}
}

// Clear clears all chaos rules
func (ce *ChaosEngine) Clear() {
	ce.mu.Lock()
	defer ce.mu.Unlock()

	ce.config = nil
	ce.rules = ce.probeStatesLocked()
	ce.recountProbeLocked()
	ce.enabled.Store(false)

	// Reset stats with atomic stores, not struct overwrite (races with the
	// lock-free hot path / GetStats).
	ce.stats.reset()
	ce.clearHits()

	ce.notifyChange()
}

// AddRule adds a single rule
func (ce *ChaosEngine) AddRule(rule *ChaosRule) error {
	ce.mu.Lock()
	defer ce.mu.Unlock()

	if err := rule.compile(); err != nil {
		return err
	}

	if rule.Probability == 0 {
		rule.Probability = 1.0
	}

	state := &chaosRuleState{rule: rule}
	state.enabled.Store(rule.Enabled)
	ce.rules = append(ce.rules, state)
	ce.recountProbeLocked()

	ce.notifyChange()
	return nil
}

// probeStatesLocked returns the security audit's rules. ce.mu must be held.
func (ce *ChaosEngine) probeStatesLocked() []*chaosRuleState {
	var out []*chaosRuleState
	for _, r := range ce.rules {
		if r.rule.probe {
			out = append(out, r)
		}
	}
	return out
}

// recountProbeLocked refreshes probeRules and needsBody after ce.rules
// changed. ce.mu must be held for writing.
func (ce *ChaosEngine) recountProbeLocked() {
	ce.probeRules.Store(int32(len(ce.probeStatesLocked())))
	needs := false
	for _, r := range ce.rules {
		if r.rule.needsBody() {
			needs = true
			break
		}
	}
	ce.needsBody.Store(needs)
}

// NeedsBody reports whether any rule matches on the request body, so the
// proxy reads bodies up to maxChaosMatchBody for matching.
func (ce *ChaosEngine) NeedsBody() bool { return ce.needsBody.Load() }

// compile compiles the rule's URL and body patterns.
func (r *ChaosRule) compile() error {
	r.urlRegex, r.bodyRegex = nil, nil
	if r.URLPattern != "" {
		re, err := regexp.Compile(r.URLPattern)
		if err != nil {
			return err
		}
		r.urlRegex = re
	}
	if r.BodyPattern != "" {
		re, err := regexp.Compile(r.BodyPattern)
		if err != nil {
			return fmt.Errorf("body_pattern: %w", err)
		}
		r.bodyRegex = re
	}
	return nil
}

func (r *ChaosRule) needsBody() bool { return r.BodyPattern != "" || r.GraphQLOperation != "" }

// AddProbeRule adds a rule owned by a running security audit. It matches only
// requests gate admits, whether or not the engine is enabled, and global odds
// and probability do not apply to it. The caller removes it with RemoveRule.
func (ce *ChaosEngine) AddProbeRule(rule *ChaosRule, gate func(*http.Request) bool) error {
	if gate == nil {
		return fmt.Errorf("a probe rule needs a request gate")
	}
	rule.probe = true
	rule.probeGate = gate
	rule.Enabled = true
	rule.Probability = 1.0
	return ce.AddRule(rule)
}

// RemoveRule removes a rule by ID
func (ce *ChaosEngine) RemoveRule(ruleID string) bool {
	ce.mu.Lock()
	defer ce.mu.Unlock()

	for i, r := range ce.rules {
		if r.rule.ID == ruleID {
			ce.rules = append(ce.rules[:i], ce.rules[i+1:]...)
			ce.recountProbeLocked()
			ce.notifyChange()
			return true
		}
	}
	return false
}

// EnableRule enables a specific rule
func (ce *ChaosEngine) EnableRule(ruleID string) bool {
	ce.mu.RLock()
	defer ce.mu.RUnlock()

	for _, r := range ce.rules {
		if r.rule.ID == ruleID {
			r.enabled.Store(true)
			ce.notifyChange()
			return true
		}
	}
	return false
}

// DisableRule disables a specific rule
func (ce *ChaosEngine) DisableRule(ruleID string) bool {
	ce.mu.RLock()
	defer ce.mu.RUnlock()

	for _, r := range ce.rules {
		if r.rule.ID == ruleID {
			r.enabled.Store(false)
			ce.notifyChange()
			return true
		}
	}
	return false
}

// GetStats returns current statistics
func (ce *ChaosEngine) GetStats() ChaosStats {
	ce.mu.RLock()
	ruleStats := make(map[string]int64)
	for _, r := range ce.rules {
		ruleStats[r.rule.ID] = r.applied.Load()
	}
	ce.mu.RUnlock()

	return ChaosStats{
		TotalRequests:   ce.stats.totalRequests.Load(),
		AffectedCount:   ce.stats.affectedCount.Load(),
		LatencyInjected: ce.stats.latencyInjected.Load(),
		ErrorsInjected:  ce.stats.errorsInjected.Load(),
		DropsInjected:   ce.stats.dropsInjected.Load(),
		TruncatedCount:  ce.stats.truncatedCount.Load(),
		ReorderedCount:  ce.stats.reorderedCount.Load(),
		RuleStats:       ruleStats,
	}
}

// ResetStats resets all statistics
func (ce *ChaosEngine) ResetStats() {
	ce.stats.reset()
	ce.clearHits()

	ce.mu.RLock()
	for _, r := range ce.rules {
		r.applied.Store(0)
	}
	ce.mu.RUnlock()

	ce.notifyChange()
}

// MatchingRules returns all rules that match the request
func (ce *ChaosEngine) MatchingRules(req *http.Request) []*ChaosRule {
	enabled := ce.enabled.Load()
	if !enabled && ce.probeRules.Load() == 0 {
		return nil
	}

	if enabled {
		ce.stats.totalRequests.Add(1)
	}

	ce.mu.RLock()
	defer ce.mu.RUnlock()

	// Global odds apply to the user's rules only, never to a probe rule.
	oddsPass := true
	if ce.config != nil && ce.config.GlobalOdds > 0 && ce.config.GlobalOdds < 1.0 {
		oddsPass = ce.rng.Float64() <= ce.config.GlobalOdds
	}

	var matches []*ChaosRule
	for _, state := range ce.rules {
		if !state.enabled.Load() {
			continue
		}

		rule := state.rule
		if rule.probe {
			// A security audit's rule: only its own labelled requests.
			if rule.probeGate == nil || !rule.probeGate(req) || !ce.ruleMatches(rule, req) {
				continue
			}
			matches = append(matches, rule)
			continue
		}
		if !enabled || !oddsPass {
			continue
		}
		if ce.ruleMatches(rule, req) {
			// Check probability
			if rule.Probability < 1.0 && ce.rng.Float64() > rule.Probability {
				continue
			}

			// Count first, then compare: two requests at once cannot both take
			// the last hit.
			if n := state.applied.Add(1); rule.MaxHits > 0 && n > rule.MaxHits {
				state.applied.Add(-1)
				continue
			}

			matches = append(matches, rule)
		}
	}

	if len(matches) > 0 {
		ce.stats.affectedCount.Add(1)
		ce.recordHit(req, matches)
		ce.notifyStats()
	}

	return matches
}

// chaosMatchKey carries handleProxy's MatchingRules result to ChaosTransport.
type chaosMatchKey struct{}

// WithChaosMatch records the rules the handler matched for this request
// (possibly none), so the transport applies that one decision instead of
// matching again.
func WithChaosMatch(ctx context.Context, rules []*ChaosRule) context.Context {
	return context.WithValue(ctx, chaosMatchKey{}, rules)
}

// chaosMatchFrom returns the rules the handler matched, and whether it did.
func chaosMatchFrom(ctx context.Context) ([]*ChaosRule, bool) {
	rules, ok := ctx.Value(chaosMatchKey{}).([]*ChaosRule)
	return rules, ok
}

// ruleMatches checks if a rule matches the request
func (ce *ChaosEngine) ruleMatches(rule *ChaosRule, req *http.Request) bool {
	// Check method
	if len(rule.Methods) > 0 {
		methodMatch := false
		for _, m := range rule.Methods {
			if m == req.Method {
				methodMatch = true
				break
			}
		}
		if !methodMatch {
			return false
		}
	}

	// Check URL pattern
	if rule.urlRegex != nil {
		if !rule.urlRegex.MatchString(req.URL.String()) {
			return false
		}
	}

	if rule.needsBody() {
		body, _ := chaosBodyFrom(req.Context())
		if rule.bodyRegex != nil && (len(body) == 0 || !rule.bodyRegex.Match(body)) {
			return false
		}
		if rule.GraphQLOperation != "" && !slices.Contains(graphQLOperations(req, body), rule.GraphQLOperation) {
			return false
		}
	}

	return true
}

// maxChaosMatchBody bounds the request body the proxy reads so a body or
// GraphQL-operation rule can match it. A larger or chunked body is forwarded
// unread and matches no such rule.
const maxChaosMatchBody = 256 * 1024

// chaosBodyKey carries the request body handleProxy read to rule matching.
type chaosBodyKey struct{}

// WithChaosBody records the request body for body-matching rules.
func WithChaosBody(ctx context.Context, body []byte) context.Context {
	return context.WithValue(ctx, chaosBodyKey{}, body)
}

func chaosBodyFrom(ctx context.Context) ([]byte, bool) {
	b, ok := ctx.Value(chaosBodyKey{}).([]byte)
	return b, ok
}

// gqlOperationRe finds the named operations in a GraphQL document.
var gqlOperationRe = regexp.MustCompile(`\b(?:query|mutation|subscription)\s+([_A-Za-z][_0-9A-Za-z]*)`)

// graphQLOperations returns the operation names a GraphQL request carries:
// each body entry's operationName (a batch is a JSON array), else the names
// declared in its query document; for a GET, the operationName and query
// parameters.
func graphQLOperations(req *http.Request, body []byte) []string {
	var names []string
	fromDoc := func(op, doc string) {
		if op != "" {
			names = append(names, op)
			return
		}
		for _, m := range gqlOperationRe.FindAllStringSubmatch(doc, -1) {
			names = append(names, m[1])
		}
	}
	if req.Method == http.MethodGet {
		q := req.URL.Query()
		fromDoc(q.Get("operationName"), q.Get("query"))
		return names
	}
	type gqlRequest struct {
		OperationName string `json:"operationName"`
		Query         string `json:"query"`
	}
	trimmed := bytes.TrimSpace(body)
	switch {
	case len(trimmed) == 0:
	case trimmed[0] == '[':
		var batch []gqlRequest
		if json.Unmarshal(trimmed, &batch) == nil {
			for _, g := range batch {
				fromDoc(g.OperationName, g.Query)
			}
		}
	case trimmed[0] == '{':
		var g gqlRequest
		if json.Unmarshal(trimmed, &g) == nil {
			fromDoc(g.OperationName, g.Query)
		}
	}
	return names
}

// GetLatencyDelay calculates latency delay for matching rules
func (ce *ChaosEngine) GetLatencyDelay(rules []*ChaosRule) time.Duration {
	var totalDelay time.Duration

	for _, rule := range rules {
		if rule.Type != ChaosLatency {
			continue
		}

		minMs := rule.MinLatencyMs
		maxMs := rule.MaxLatencyMs
		if maxMs <= minMs {
			maxMs = minMs + 1
		}

		delay := minMs + ce.rng.Intn(maxMs-minMs)

		// Add jitter
		if rule.JitterMs > 0 {
			jitter := ce.rng.Intn(rule.JitterMs*2) - rule.JitterMs
			delay += jitter
			if delay < 0 {
				delay = 0
			}
		}

		totalDelay += time.Duration(delay) * time.Millisecond
	}

	if totalDelay > 0 {
		ce.stats.latencyInjected.Add(int64(totalDelay / time.Millisecond))
	}

	return totalDelay
}

// Unapply gives back the hit MatchingRules counted for each of rules, for a
// caller that matched a rule and then did not act it out (another fault took
// precedence). A max_hits rule keeps its hit for a request it really fails.
func (ce *ChaosEngine) Unapply(rules []*ChaosRule) {
	if len(rules) == 0 {
		return
	}
	ce.mu.RLock()
	defer ce.mu.RUnlock()
	for _, st := range ce.rules {
		for _, r := range rules {
			if st.rule == r {
				st.applied.Add(-1)
			}
		}
	}
}

// GetHTTPError returns an HTTP error code to inject, or 0 if none
func (ce *ChaosEngine) GetHTTPError(rules []*ChaosRule) (int, string) {
	for _, rule := range rules {
		if rule.Type != ChaosHTTPError {
			continue
		}

		if len(rule.ErrorCodes) == 0 {
			continue
		}

		code := rule.ErrorCodes[ce.rng.Intn(len(rule.ErrorCodes))]
		ce.stats.errorsInjected.Add(1)
		return code, rule.ErrorMessage
	}
	return 0, ""
}

// ShouldDrop returns true if the connection should be dropped
func (ce *ChaosEngine) ShouldDrop(rules []*ChaosRule) bool {
	for _, rule := range rules {
		if rule.Type == ChaosPacketLoss || rule.Type == ChaosDisconnect {
			ce.stats.dropsInjected.Add(1)
			return true
		}
	}
	return false
}

// GetDropConfig returns connection drop configuration
func (ce *ChaosEngine) GetDropConfig(rules []*ChaosRule) (afterPercent float64, afterBytes int64) {
	for _, rule := range rules {
		if rule.Type != ChaosDisconnect {
			continue
		}

		if rule.DropAfterPercent > 0 {
			return rule.DropAfterPercent, 0
		}
		if rule.DropAfterBytes > 0 {
			return 0, rule.DropAfterBytes
		}
		// Default: drop after 50%
		return 0.5, 0
	}
	return 0, 0
}

// GetSlowDripConfig returns slow-drip configuration
func (ce *ChaosEngine) GetSlowDripConfig(rules []*ChaosRule) (bytesPerMs, chunkSize int) {
	for _, rule := range rules {
		if rule.Type != ChaosSlowDrip {
			continue
		}

		bpm := rule.BytesPerMs
		if bpm <= 0 {
			bpm = 10 // Default: 10 bytes per ms (10KB/s)
		}

		cs := rule.ChunkSize
		if cs <= 0 {
			cs = 1 // Default: 1 byte chunks
		}

		return bpm, cs
	}
	return 0, 0
}

// GetTruncateConfig returns truncation configuration
func (ce *ChaosEngine) GetTruncateConfig(rules []*ChaosRule) float64 {
	for _, rule := range rules {
		if rule.Type != ChaosTruncate {
			continue
		}

		percent := rule.TruncatePercent
		if percent <= 0 || percent > 1.0 {
			percent = 0.5 // Default: keep 50%
		}

		ce.stats.truncatedCount.Add(1)
		return percent
	}
	return 0
}

// ShouldReorder returns true if responses should be reordered
func (ce *ChaosEngine) ShouldReorder(rules []*ChaosRule) bool {
	for _, rule := range rules {
		if rule.Type == ChaosOutOfOrder {
			return true
		}
	}
	return false
}

// GetReorderConfig returns out-of-order configuration
func (ce *ChaosEngine) GetReorderConfig(rules []*ChaosRule) (minRequests int, maxWait time.Duration) {
	for _, rule := range rules {
		if rule.Type != ChaosOutOfOrder {
			continue
		}

		min := rule.ReorderMinRequests
		if min <= 0 {
			min = 2 // Default: wait for 2 requests
		}

		wait := time.Duration(rule.ReorderMaxWaitMs) * time.Millisecond
		if wait <= 0 {
			wait = 500 * time.Millisecond // Default: 500ms max wait
		}

		return min, wait
	}
	return 2, 500 * time.Millisecond
}

// GetStaleDelay returns stale response delay
func (ce *ChaosEngine) GetStaleDelay(rules []*ChaosRule) time.Duration {
	for _, rule := range rules {
		if rule.Type != ChaosStale {
			continue
		}

		delay := time.Duration(rule.StaleDelayMs) * time.Millisecond
		if delay <= 0 {
			delay = 3 * time.Hour // Default: 3 hours
		}

		return delay
	}
	return 0
}

// HasRuleType checks if any matching rule has the specified type
func (ce *ChaosEngine) HasRuleType(rules []*ChaosRule, ruleType ChaosType) bool {
	for _, rule := range rules {
		if rule.Type == ruleType {
			return true
		}
	}
	return false
}

// IncrementReordered increments the reordered counter
func (ce *ChaosEngine) IncrementReordered() {
	ce.stats.reorderedCount.Add(1)
}
