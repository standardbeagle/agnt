package chromedp

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/standardbeagle/agnt/internal/browserexit"
	"github.com/standardbeagle/agnt/internal/pathutil"
)

var (
	// ErrSessionExists is returned when trying to create a session with an existing ID.
	ErrSessionExists = errors.New("session already exists")
	// ErrSessionNotFound is returned when a session ID is not found.
	ErrSessionNotFound = errors.New("session not found")
	// ErrSessionAmbiguous is returned when a fuzzy lookup matches multiple sessions.
	ErrSessionAmbiguous = errors.New("session ID is ambiguous - multiple matches")
	// ErrSessionCapReached is returned by Start when the concurrent-session
	// ceiling is reached. Wrapped with an actionable message naming the limit
	// and how to free a slot (Silent Failure Prohibition,
	// .claude/rules/daemon-architecture.md).
	ErrSessionCapReached = errors.New("concurrent browser automation session cap reached")
)

// DefaultMaxSessions is the default ceiling on concurrent chromedp automation
// sessions. It is deliberately single-digit, not 100 like PageTracker/daemon
// client caps: every session is a full headless Chrome process (hundreds of MB
// RSS plus its own renderer subprocesses), so four concurrent sessions already
// costs on the order of a gigabyte. The failure mode of an uncapped manager is
// an agent looping the automation/browser tools until the host swaps and OOMs —
// far more expensive than a leaked lightweight process. Four leaves room for
// modest parallel automation (e.g. a handful of concurrent audits) while
// keeping the worst case well below a developer machine's memory budget.
// Raise it deliberately via automation.max-sessions in .agnt.kdl.
//
// Kept in sync with config.DefaultAutomationMaxSessions (config must not import
// chromedp; both are 4).
const DefaultMaxSessions = 4

// SessionManager manages chromedp automation sessions.
// It uses lock-free sync.Map for the session registry and atomic counters
// for metrics, following the same patterns as browser.Manager.
type SessionManager struct {
	sessions     sync.Map // map[string]*AutomationSession
	active       atomic.Int32
	maxSessions  atomic.Int32 // daemon-wide ceiling; <=0 means DefaultMaxSessions
	baseMax      atomic.Int32 // ceiling used while no project declares a quota
	totalStarted atomic.Int64
	totalFailed  atomic.Int64
	shuttingDown atomic.Bool

	// projectQuotas holds each connected project's own ceiling, keyed by
	// normalized project path (map[string]*projectQuota). Read by Start on every
	// admission and by ProjectMaxSessions; written by SetProjectMaxSessions /
	// ClearProjectMaxSessions on session connect and project teardown, and
	// retired by the last session release of a cleared project. User-visible
	// through Start's refusal message and ProjectMaxSessions.
	projectQuotas sync.Map

	// quotaMu serializes the writes that create, clear and retire a
	// projectQuotas entry, so a retirement can never delete an entry another
	// writer has just given a quota.
	quotaMu sync.Mutex

	// ended holds sessions whose Chrome went away without a requested stop,
	// keyed by id, for browserexit.DefaultTombstoneTTL (at most
	// DefaultTombstoneMax). Read by Get/GetWithPathFilter, List and
	// ListByPath, so AUTOMATION STATUS and LIST — user-visible — report
	// "crashed: …" instead of "not found". Retired by Stop (dismissal), a new
	// Start under the same id, the project's teardown (StopByProjectPath) and
	// StopAll.
	ended *browserexit.Tombstones[*AutomationSession]

	// onUnexpectedExit is called once for every session whose Chrome went
	// away without a requested stop, after its entry has moved to ended.
	onUnexpectedExit atomic.Pointer[func(*AutomationSession)]

	// startSession launches the browser for an already-reserved session.
	// Overridable in tests so the concurrency cap can be exercised without
	// spawning real Chrome processes. Defaults to (*AutomationSession).Start.
	startSession func(ctx context.Context, s *AutomationSession) error
}

// NewSessionManager creates a new session manager with the default ceiling
// (DefaultMaxSessions) on concurrent sessions.
func NewSessionManager() *SessionManager {
	return NewSessionManagerWithMax(DefaultMaxSessions)
}

// NewSessionManagerWithMax creates a session manager with an explicit
// concurrent-session ceiling. A max <= 0 falls back to DefaultMaxSessions.
func NewSessionManagerWithMax(max int) *SessionManager {
	m := &SessionManager{
		startSession: func(ctx context.Context, s *AutomationSession) error {
			return s.Start(ctx)
		},
		ended: browserexit.NewTombstones[*AutomationSession](browserexit.DefaultTombstoneTTL, browserexit.DefaultTombstoneMax),
	}
	m.SetMaxSessions(max)
	return m
}

// OnUnexpectedExit registers fn to be called for each session whose Chrome
// went away without a requested stop. s.Exit() describes how it ended. fn runs
// on the session's exit goroutine and must not block.
func (m *SessionManager) OnUnexpectedExit(fn func(s *AutomationSession)) {
	m.onUnexpectedExit.Store(&fn)
}

// projectQuota is one project's ceiling and its live session count. A max of
// 0 marks a project whose last session has left while some of its automation
// sessions were still running: it declares no quota any more (its sessions are
// held to the daemon-wide ceiling alone, which is what ProjectMaxSessions
// reports), and the entry is retired when its last automation session exits.
type projectQuota struct {
	max    atomic.Int32
	active atomic.Int32
}

// SetMaxSessions updates the daemon-wide ceiling used while no project has
// declared its own quota. A max <= 0 restores DefaultMaxSessions. Safe to call
// concurrently with Start. Lowering the ceiling below the current active count
// never evicts a session an agent is mid-way through using; it only refuses new
// Start calls until the count drops.
func (m *SessionManager) SetMaxSessions(max int) {
	if max <= 0 {
		max = DefaultMaxSessions
	}
	m.baseMax.Store(int32(max))
	m.recomputeCeiling()
}

// SetProjectMaxSessions records one project's automation.max-sessions. The
// project's own sessions are counted against this value, so a second project
// connecting with a different value cannot change the first project's quota.
// The daemon-wide ceiling becomes the largest quota any connected project
// declares: each Chrome is a host-memory cost, so the host total stays bounded
// by the most any single operator config authorised rather than by the sum.
// A max <= 0 means DefaultMaxSessions. An empty path is ignored — sessions with
// no project are bounded by the daemon-wide ceiling alone.
func (m *SessionManager) SetProjectMaxSessions(projectPath string, max int) {
	key := projectQuotaKey(projectPath)
	if key == "" {
		return
	}
	if max <= 0 {
		max = DefaultMaxSessions
	}
	m.quotaMu.Lock()
	q, _ := m.projectQuotas.LoadOrStore(key, &projectQuota{})
	q.(*projectQuota).max.Store(int32(max))
	m.quotaMu.Unlock()
	m.recomputeCeiling()
}

// ClearProjectMaxSessions drops a project's declared quota when the project's
// last session leaves, so a departed project stops propping up the daemon-wide
// ceiling. An entry with no running sessions is removed at once. One that still
// counts sessions (a stopped session's slot is released on its exit goroutine,
// after Stop has returned; a stop can also fail) keeps counting them with no
// quota of its own, and is removed by the release of the last of them
// (releaseProjectQuota) — it never lingers.
func (m *SessionManager) ClearProjectMaxSessions(projectPath string) {
	key := projectQuotaKey(projectPath)
	if key == "" {
		return
	}
	m.quotaMu.Lock()
	if v, ok := m.projectQuotas.Load(key); ok {
		q := v.(*projectQuota)
		q.max.Store(0)
		if q.active.Load() <= 0 {
			m.projectQuotas.CompareAndDelete(key, v)
		}
	}
	m.quotaMu.Unlock()
	m.recomputeCeiling()
}

// reserveProjectQuota counts a new session against its project's entry, if
// the project has one, refusing it when the project's declared quota is full.
// It returns the entry reserved against (nil when there is none) and the
// quota that refused it. A cleared entry (max 0) imposes no limit but still
// counts, so the entry is retired only after its last session exits.
//
// It holds quotaMu: a reservation racing a retirement could otherwise land on
// an entry already removed from the map, and count against nothing. Admission
// precedes a Chrome launch, so the lock costs nothing that matters.
func (m *SessionManager) reserveProjectQuota(key string) (q *projectQuota, refusedAt int32) {
	m.quotaMu.Lock()
	defer m.quotaMu.Unlock()
	v, ok := m.projectQuotas.Load(key)
	if !ok {
		return nil, 0
	}
	q = v.(*projectQuota)
	if max := q.max.Load(); max > 0 && q.active.Load() >= max {
		return nil, max
	}
	q.active.Add(1)
	return q, 0
}

// releaseProjectQuota gives back one reservation and retires a cleared entry
// once nothing counts against it.
func (m *SessionManager) releaseProjectQuota(key string, q *projectQuota) {
	m.quotaMu.Lock()
	defer m.quotaMu.Unlock()
	if q.active.Add(-1) <= 0 && q.max.Load() <= 0 {
		m.projectQuotas.CompareAndDelete(key, q)
	}
}

// ProjectMaxSessions returns the quota a project's sessions are held to: its
// declared value, or the daemon-wide ceiling when it has declared none.
func (m *SessionManager) ProjectMaxSessions(projectPath string) int {
	if v, ok := m.projectQuotas.Load(projectQuotaKey(projectPath)); ok {
		if max := v.(*projectQuota).max.Load(); max > 0 {
			return int(max)
		}
	}
	return m.MaxSessions()
}

// recomputeCeiling sets the daemon-wide ceiling to the largest declared project
// quota, or to the base ceiling when no project declares one.
func (m *SessionManager) recomputeCeiling() {
	var largest int32
	m.projectQuotas.Range(func(_, v any) bool {
		if max := v.(*projectQuota).max.Load(); max > largest {
			largest = max
		}
		return true
	})
	if largest == 0 {
		largest = m.baseMax.Load()
	}
	if largest <= 0 {
		largest = DefaultMaxSessions
	}
	m.maxSessions.Store(largest)
}

func projectQuotaKey(projectPath string) string {
	if projectPath == "" {
		return ""
	}
	return pathutil.NormalizeTrailingSlash(projectPath)
}

// MaxSessions returns the current concurrent-session ceiling.
func (m *SessionManager) MaxSessions() int {
	return int(m.maxSessions.Load())
}

// Start starts an automation session with the given configuration.
func (m *SessionManager) Start(ctx context.Context, id string, config SessionConfig) (*AutomationSession, error) {
	if m.shuttingDown.Load() {
		return nil, fmt.Errorf("session manager is shutting down")
	}

	// Check if session already exists
	if _, loaded := m.sessions.Load(id); loaded {
		return nil, ErrSessionExists
	}

	// Ensure ID is set in config
	config.ID = id

	session := NewSession(config)

	// Store before starting to prevent race
	if _, loaded := m.sessions.LoadOrStore(id, session); loaded {
		return nil, ErrSessionExists
	}

	// Reserve a concurrency slot BEFORE the expensive Chrome launch. The CAS
	// loop is the single atomic admission point: the check and the increment
	// are one indivisible step, so no number of racing Start calls can drive
	// active past the ceiling (the load-then-add TOCTOU window of the
	// ProcessManager Start/Shutdown bug — publish-security-review-lessons.md
	// §4 — is structurally avoided). A CompareAndSwap that only commits when
	// cur < max also means ActiveCount() never even momentarily exceeds the
	// cap, unlike an add-then-rollback. Refuse LOUDLY at the cap rather than
	// silently queueing or evicting a session an agent is mid-way through
	// using (Silent Failure Prohibition).
	//
	// The project's own quota is reserved first, then the daemon-wide ceiling;
	// a refusal at the second releases the first.
	quotaKey := projectQuotaKey(config.Path)
	quota, projectMax := m.reserveProjectQuota(quotaKey)
	if projectMax > 0 {
		m.sessions.CompareAndDelete(id, session)
		return nil, fmt.Errorf(
			"cannot start browser automation session %q: %w of %d for this project "+
				"(each session is a full Chrome process using hundreds of MB). "+
				"Stop an existing session (browser/automation stop) or raise "+
				"automation.max-sessions in .agnt.kdl",
			id, ErrSessionCapReached, projectMax)
	}
	releaseProject := func() {
		if quota != nil {
			m.releaseProjectQuota(quotaKey, quota)
		}
	}

	max := m.maxSessions.Load()
	for {
		cur := m.active.Load()
		if cur >= max {
			m.sessions.CompareAndDelete(id, session)
			releaseProject()
			return nil, fmt.Errorf(
				"cannot start browser automation session %q: %w of %d across all projects "+
					"(each session is a full Chrome process using hundreds of MB). "+
					"Stop an existing session (browser/automation stop) or raise "+
					"automation.max-sessions in .agnt.kdl",
				id, ErrSessionCapReached, max)
		}
		if m.active.CompareAndSwap(cur, cur+1) {
			break
		}
	}

	if err := m.startSession(ctx, session); err != nil {
		m.sessions.CompareAndDelete(id, session)
		m.active.Add(-1) // release the reserved slot
		releaseProject()
		m.totalFailed.Add(1)
		return nil, err
	}

	m.totalStarted.Add(1)
	// A new session under this id replaces the record of an earlier one.
	m.ended.Delete(id)

	// Clean up when session exits. One whose Chrome went away on its own is
	// recorded in ended first, so there is no moment at which STATUS finds
	// nothing.
	go func() {
		<-session.Done()
		unexpected := session.Exit() != nil
		if unexpected {
			m.ended.Put(id, session)
		}
		m.sessions.CompareAndDelete(id, session)
		m.active.Add(-1)
		releaseProject()
		if unexpected {
			if fn := m.onUnexpectedExit.Load(); fn != nil {
				(*fn)(session)
			}
		}
	}()

	return session, nil
}

// Stop stops a session by ID. Stopping a session whose Chrome already went
// away dismisses its exit record.
func (m *SessionManager) Stop(ctx context.Context, id string) error {
	value, ok := m.sessions.Load(id)
	if !ok {
		if s, ok := m.ended.Get(id); ok {
			m.ended.CompareAndDelete(id, s)
			return nil
		}
		return ErrSessionNotFound
	}

	session := value.(*AutomationSession)
	return session.Stop(ctx)
}

// all returns the running sessions and the ended ones still on record. A
// running session hides an ended record under the same id.
func (m *SessionManager) all() map[string]*AutomationSession {
	out := m.ended.Snapshot()
	maps.Copy(out, m.running())
	return out
}

func (m *SessionManager) running() map[string]*AutomationSession {
	out := map[string]*AutomationSession{}
	m.sessions.Range(func(key, value any) bool {
		out[key.(string)] = value.(*AutomationSession)
		return true
	})
	return out
}

// Get returns a session by ID with fuzzy matching support.
// First tries exact match, then looks for sessions where the ID contains
// the search string as a component (for compound IDs).
func (m *SessionManager) Get(id string) (*AutomationSession, error) {
	return m.GetWithPathFilter(id, "")
}

// GetWithPathFilter retrieves a session by ID with fuzzy matching, filtered by path.
// If pathFilter is non-empty, only sessions with matching Path are considered for fuzzy lookup.
// Exact matches are always returned regardless of path filter.
func (m *SessionManager) GetWithPathFilter(id, pathFilter string) (*AutomationSession, error) {
	// A running session wins over the record of an ended one: the record must
	// not hide it, nor make its short name ambiguous.
	found, err := matchAutomationSession(m.running(), id, pathFilter)
	if errors.Is(err, ErrSessionNotFound) {
		return matchAutomationSession(m.ended.Snapshot(), id, pathFilter)
	}
	return found, err
}

func matchAutomationSession(entries map[string]*AutomationSession, id, pathFilter string) (*AutomationSession, error) {
	// An exact match works regardless of path.
	if found, ok := entries[id]; ok {
		return found, nil
	}

	// Fuzzy match: the ID contains the search string as a component.
	// Compound ID format: {project-hash}:{session-name}
	normalizedFilter := pathutil.NormalizeTrailingSlash(pathFilter)
	var matches []*AutomationSession
	for entryID, entry := range entries {
		if normalizedFilter != "" && normalizedFilter != "." &&
			pathutil.NormalizeTrailingSlash(entry.Path()) != normalizedFilter {
			continue
		}
		if slices.Contains(strings.Split(entryID, ":"), id) {
			matches = append(matches, entry)
		}
	}

	if len(matches) == 0 {
		return nil, ErrSessionNotFound
	}
	if len(matches) > 1 {
		return nil, ErrSessionAmbiguous
	}
	return matches[0], nil
}

// List returns information about all sessions, including those whose Chrome
// went away on its own and that are still on record.
func (m *SessionManager) List() []SessionInfo {
	var infos []SessionInfo
	for _, session := range m.all() {
		infos = append(infos, session.Info())
	}
	return infos
}

// ListByPath returns sessions filtered by project path.
// If pathFilter is empty, returns all sessions.
func (m *SessionManager) ListByPath(pathFilter string) []SessionInfo {
	if pathFilter == "" {
		return m.List()
	}

	normalizedFilter := pathutil.NormalizeTrailingSlash(pathFilter)
	var infos []SessionInfo
	for _, session := range m.all() {
		if pathutil.NormalizeTrailingSlash(session.Path()) == normalizedFilter {
			infos = append(infos, session.Info())
		}
	}
	return infos
}

// StopByProjectPath stops all sessions for a specific project path.
// This is used for session-scoped cleanup when a client disconnects.
// Returns the list of stopped session IDs.
func (m *SessionManager) StopByProjectPath(ctx context.Context, projectPath string) ([]string, error) {
	normalizedPath := pathutil.NormalizeTrailingSlash(projectPath)
	// The project is being torn down: its exit records go with it.
	m.ended.DeleteFunc(func(_ string, s *AutomationSession) bool {
		return pathutil.NormalizeTrailingSlash(s.Path()) == normalizedPath
	})
	var toStop []*AutomationSession
	m.sessions.Range(func(key, value any) bool {
		session := value.(*AutomationSession)
		if pathutil.NormalizeTrailingSlash(session.Path()) == normalizedPath {
			toStop = append(toStop, session)
		}
		return true
	})

	if len(toStop) == 0 {
		return nil, nil
	}

	var stopWg sync.WaitGroup
	var errMu sync.Mutex
	var errs []error
	var stoppedIDs []string
	var stoppedMu sync.Mutex

	for _, session := range toStop {
		stopWg.Add(1)
		go func(s *AutomationSession) {
			defer stopWg.Done()
			id := s.ID()
			if err := m.Stop(ctx, id); err != nil {
				errMu.Lock()
				errs = append(errs, err)
				errMu.Unlock()
			} else {
				stoppedMu.Lock()
				stoppedIDs = append(stoppedIDs, id)
				stoppedMu.Unlock()
			}
		}(session)
	}

	done := make(chan struct{})
	go func() {
		stopWg.Wait()
		close(done)
	}()

	select {
	case <-done:
	case <-ctx.Done():
		// The stop goroutines may still be appending: read both lists under
		// their locks, and copy them so a late append cannot write into the
		// slice the caller now holds.
		errMu.Lock()
		errs = append(slices.Clone(errs), ctx.Err())
		errMu.Unlock()
		stoppedMu.Lock()
		ids := slices.Clone(stoppedIDs)
		stoppedMu.Unlock()
		if len(errs) == 1 {
			return ids, ctx.Err()
		}
		return ids, errors.Join(errs...)
	}

	if len(errs) > 0 {
		return stoppedIDs, errors.Join(errs...)
	}
	return stoppedIDs, nil
}

// ActiveCount returns the number of active sessions.
func (m *SessionManager) ActiveCount() int {
	return int(m.active.Load())
}

// TotalStarted returns the total number of sessions started.
func (m *SessionManager) TotalStarted() int64 {
	return m.totalStarted.Load()
}

// TotalFailed returns the total number of sessions that failed to start.
func (m *SessionManager) TotalFailed() int64 {
	return m.totalFailed.Load()
}

// IsShuttingDown returns true if the manager is shutting down.
func (m *SessionManager) IsShuttingDown() bool {
	return m.shuttingDown.Load()
}

// StopAll stops all running sessions.
// Unlike Shutdown, this does NOT set shuttingDown flag, allowing new sessions
// to be started afterward. This is used for cleanup when the last client disconnects.
func (m *SessionManager) StopAll(ctx context.Context) ([]string, error) {
	m.ended.DeleteFunc(func(string, *AutomationSession) bool { return true })
	var wg sync.WaitGroup
	var firstErr error
	var errMu sync.Mutex
	var stoppedIDs []string
	var stoppedMu sync.Mutex

	m.sessions.Range(func(key, value interface{}) bool {
		session := value.(*AutomationSession)
		wg.Add(1)
		go func(s *AutomationSession) {
			defer wg.Done()
			id := s.ID()
			if err := s.Stop(ctx); err != nil {
				errMu.Lock()
				if firstErr == nil {
					firstErr = err
				}
				errMu.Unlock()
			} else {
				stoppedMu.Lock()
				stoppedIDs = append(stoppedIDs, id)
				stoppedMu.Unlock()
			}
		}(session)
		return true
	})

	done := make(chan struct{})
	go func() {
		wg.Wait()
		close(done)
	}()

	select {
	case <-done:
		return stoppedIDs, firstErr
	case <-ctx.Done():
		// Stops may still be in flight; copy the list under its lock.
		stoppedMu.Lock()
		defer stoppedMu.Unlock()
		return slices.Clone(stoppedIDs), ctx.Err()
	}
}

// Shutdown stops all sessions and prevents new ones from starting.
func (m *SessionManager) Shutdown(ctx context.Context) error {
	m.shuttingDown.Store(true)

	var wg sync.WaitGroup
	var firstErr error
	var errMu sync.Mutex

	m.sessions.Range(func(key, value interface{}) bool {
		session := value.(*AutomationSession)
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := session.Stop(ctx); err != nil {
				errMu.Lock()
				if firstErr == nil {
					firstErr = err
				}
				errMu.Unlock()
			}
		}()
		return true
	})

	done := make(chan struct{})
	go func() {
		wg.Wait()
		close(done)
	}()

	select {
	case <-done:
		return firstErr
	case <-ctx.Done():
		return ctx.Err()
	}
}

// Stats returns manager statistics.
type ManagerStats struct {
	ActiveSessions int   `json:"active_sessions"`
	TotalStarted   int64 `json:"total_started"`
	TotalFailed    int64 `json:"total_failed"`
	ShuttingDown   bool  `json:"shutting_down"`
}

// Stats returns current manager statistics.
func (m *SessionManager) Stats() ManagerStats {
	return ManagerStats{
		ActiveSessions: m.ActiveCount(),
		TotalStarted:   m.TotalStarted(),
		TotalFailed:    m.TotalFailed(),
		ShuttingDown:   m.IsShuttingDown(),
	}
}
