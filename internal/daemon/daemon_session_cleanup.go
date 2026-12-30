package daemon

import (
	"context"
	"errors"
	"fmt"
	"os"
	"sync"
	"time"

	"github.com/standardbeagle/agnt/internal/debug"
	"github.com/standardbeagle/agnt/internal/platform"
	"github.com/standardbeagle/agnt/internal/seams"
	"github.com/standardbeagle/agnt/internal/selflog"
	goprocess "github.com/standardbeagle/go-cli-server/process"
	"github.com/standardbeagle/go-cli-server/script"
)

// defaultCleanupGracePeriod is used when config has no explicit value.
const defaultCleanupGracePeriod = 5 * time.Second

// sessionLifecycleGates is a set of mutexes keyed by a string: lock(key)
// waits for and takes key's mutex, and the returned func releases it. lockCtx
// gives the wait up when its context ends, and tryLock does not wait. A key's
// entry exists only while someone holds or waits for it. The daemon keeps one
// set per kind of key (session code, project path, resource).
type sessionLifecycleGate struct {
	held chan struct{} // capacity 1: full while someone holds the gate
	refs int
}

type sessionLifecycleGates struct {
	mu    sync.Mutex
	gates map[string]*sessionLifecycleGate
}

func (g *sessionLifecycleGates) lock(code string) func() {
	unlock, _ := g.lockCtx(context.Background(), code) // never ends early
	return unlock
}

// tryLock is lock for a caller that does not wait: when someone holds the gate
// or waits for it, it reports false and the gate is not taken.
func (g *sessionLifecycleGates) tryLock(code string) (unlock func(), free bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.gates[code] != nil {
		return nil, false
	}
	gate := g.addLocked(code)
	gate.refs++
	gate.held <- struct{}{} // nobody else has the gate yet
	return func() { g.release(code, gate) }, true
}

// addLocked makes key's gate. The caller holds g.mu.
func (g *sessionLifecycleGates) addLocked(code string) *sessionLifecycleGate {
	if g.gates == nil {
		g.gates = make(map[string]*sessionLifecycleGate)
	}
	gate := &sessionLifecycleGate{held: make(chan struct{}, 1)}
	g.gates[code] = gate
	return gate
}

func (g *sessionLifecycleGates) release(code string, gate *sessionLifecycleGate) {
	<-gate.held
	g.unref(code, gate)
}

// unref ends one hold of or wait for gate, and drops its entry with the last.
func (g *sessionLifecycleGates) unref(code string, gate *sessionLifecycleGate) {
	g.mu.Lock()
	defer g.mu.Unlock()
	gate.refs--
	if gate.refs == 0 && g.gates[code] == gate {
		delete(g.gates, code)
	}
}

// lockCtx is lock for a caller whose wait can be called off. When ctx has
// ended it returns its error and the gate is not held.
func (g *sessionLifecycleGates) lockCtx(ctx context.Context, code string) (func(), error) {
	g.mu.Lock()
	gate := g.gates[code]
	if gate == nil {
		gate = g.addLocked(code)
	}
	gate.refs++
	g.mu.Unlock()

	// An ended context wins over a free gate: select picks either at random.
	if err := ctx.Err(); err != nil {
		g.unref(code, gate)
		return nil, err
	}
	select {
	case gate.held <- struct{}{}:
	case <-ctx.Done():
		g.unref(code, gate)
		return nil, ctx.Err()
	}
	return func() { g.release(code, gate) }, nil
}

// killSessionPGID reaps every process that inherited the session pgid
// from the PTY child. No-op on Windows (SessionPGID is always 0) or when
// the client didn't report a pgid at registration time. Self-exclusion
// protects the daemon process in the (defensive) case where they
// accidentally share a pgid.
type sessionPGIDIdentity struct {
	pgid    int
	members map[int]string
}

func inspectSessionPGIDIdentity(pgid int) (sessionPGIDIdentity, bool) {
	if pgid <= 1 {
		return sessionPGIDIdentity{}, false
	}
	members := platform.MembersOfPGID(pgid)
	if len(members) == 0 {
		return sessionPGIDIdentity{}, false
	}
	identity := sessionPGIDIdentity{pgid: pgid, members: make(map[int]string, len(members))}
	for _, pid := range members {
		birthID, ok := platform.ProcessBirthID(pid)
		if !ok {
			return sessionPGIDIdentity{}, false
		}
		identity.members[pid] = birthID
	}
	return identity, true
}

func sessionPGIDIdentityMatches(expected sessionPGIDIdentity, currentMembers []int, birthFn func(int) (string, bool)) bool {
	if expected.pgid <= 1 || len(expected.members) == 0 || len(currentMembers) == 0 || birthFn == nil {
		return false
	}
	for _, pid := range currentMembers {
		currentBirth, ok := birthFn(pid)
		expectedBirth, known := expected.members[pid]
		if !ok || !known || currentBirth != expectedBirth {
			return false
		}
	}
	return true
}

func killSessionPGIDIfIdentityMatches(
	pgid int,
	expected sessionPGIDIdentity,
	membersFn func(int) []int,
	birthFn func(int) (string, bool),
	killFn func(int) error,
) (bool, error) {
	if membersFn == nil || killFn == nil {
		return false, nil
	}
	// Keep this identity check directly adjacent to signal delivery to minimize
	// the unavoidable inspect->kill scheduling window. KillSessionPGID's first
	// delivery is a single atomic kill(-pgid, SIGTERM) when self-exclusion does
	// not apply.
	if !sessionPGIDIdentityMatches(expected, membersFn(pgid), birthFn) {
		return false, nil
	}
	return true, killFn(pgid)
}

// sessionPGIDReapOutcome says what a reap attempt actually did. The two skip
// reasons are deliberately distinct values: "we never captured ownership
// evidence" and "the evidence we captured no longer matches" are different
// events, and reporting the first as the second hides that a cleanup ran
// blind.
type sessionPGIDReapOutcome int

const (
	// sessionPGIDReapNoPGID: nothing to reap (Windows, or no pgid reported).
	sessionPGIDReapNoPGID sessionPGIDReapOutcome = iota
	// sessionPGIDReapIdentityUnavailable: inspectSessionPGIDIdentity failed when
	// the cleanup was scheduled, so the stored identity is the zero value.
	sessionPGIDReapIdentityUnavailable
	// sessionPGIDReapIdentityChanged: the live group no longer matches the
	// captured identity — pgid recycled, or members replaced.
	sessionPGIDReapIdentityChanged
	// sessionPGIDReapKilled: the signal was delivered to the group.
	sessionPGIDReapKilled
	// sessionPGIDReapNotExclusive: the live group contains a process this
	// session cannot own (the daemon, or the `agnt run` wrapper that owns the
	// session), so the reported pgid is an ancestor group — the user's
	// terminal — not the PTY child's.
	sessionPGIDReapNotExclusive
)

// skipReason maps a non-killing outcome to its startup-log event type and a
// human explanation. Kept beside the outcome constants so a new outcome cannot
// silently inherit another's wording.
func (o sessionPGIDReapOutcome) skipReason() (eventType, reason string) {
	switch o {
	case sessionPGIDReapIdentityUnavailable:
		return "session_pgid_kill_skipped_no_identity",
			"no leader identity could be captured when cleanup was scheduled, so there was never any evidence this daemon owned that process group"
	case sessionPGIDReapIdentityChanged:
		return "session_pgid_kill_skipped_stale",
			"its leader identity changed before cleanup ran, so the pgid now belongs to unrelated processes"
	case sessionPGIDReapNotExclusive:
		return "session_pgid_kill_skipped_not_exclusive",
			"the live process group contains a process this session cannot own, so the reported pgid is a shared/ancestor group rather than the PTY child's"
	default:
		return "session_pgid_kill_skipped", "nothing to reap"
	}
}

// recordSessionPGIDReap writes the kill where the user can find it
// (`agnt hook log`). The reap takes the session's whole process group —
// including the coding agent itself — so from the user's seat the agent dies
// to a signal with no explanation, and `agnt run`'s shutdown banner can only
// report "terminated by a signal" without naming the sender. debug.Log alone
// does not surface it (debug file, off by default), which made agnt's own kill
// the one cause a user could never diagnose. It must therefore ride EVERY
// branch that actually terminates something, not just one of them.
//
// It reports the two facts that decide whether a reap deserves alarm, neither
// of which the original wording carried:
//
//   - How many processes were actually in the group. Every clean `agnt run`
//     exit ends in an explicit UNREGISTER after the PTY child is already gone,
//     so the group is empty and the signal terminates nothing. Announcing that
//     as "any agent running in it was terminated" turned every normal session
//     end into an unexplained kill in `agnt hook log`.
//   - Which trigger fired. An explicit unregister means the wrapper asked for
//     this; a deferred cleanup means the control connection dropped and the
//     agent may have been alive. Byte-identical records for the two is why the
//     reported incidents could not be adjudicated from the log at all.
func recordSessionPGIDReap(code, projectPath string, pgid, memberCount int, deferredTrigger bool) {
	if memberCount == 0 {
		// The group was already empty: the signal was a no-op and there is no
		// termination to report. Saying otherwise is the false alarm.
		return
	}
	if projectPath == "" {
		projectPath = "(no project)"
	}
	trigger := "explicit session unregister"
	if deferredTrigger {
		trigger = "deferred cleanup after the control connection dropped"
	}
	selflog.Record("daemon", "reaped session %s (project %s) process group (pgid %d, %d process(es)) on %s — any agent running in it was terminated",
		code, projectPath, pgid, memberCount, trigger)
}

// pgidExclusivelyOwned reports the live membership of pgid and whether the
// session may signal it.
//
// creack/pty starts the PTY child with Setsid, so the child is the leader of a
// fresh POSIX session and its pgid equals its pid (measured on this project's
// Linux/WSL2 target: pgid == pid == sid, with the wrapper's group disjoint).
// Neither the daemon nor the `agnt run` wrapper that owns the session can
// therefore be a member of the session's own group. If one of them IS a
// member, the reported SessionPGID is an ancestor group — the user's terminal
// — and signalling it kills processes that never belonged to this session.
//
// Membership is the evidence the whole judgement rests on, so an unreadable
// membership is refused rather than waved through: unprovable ownership must
// fail safe, exactly as unknown wrapper ownership does in ownerConfirmedGone.
// A zero/absent foreign pid is ignored — pid 0 is never a real group member,
// and matching it would disable every legitimate reap.
func pgidExclusivelyOwned(pgid int, foreignPIDs []int, membersFn func(int) ([]int, error)) ([]int, bool) {
	if membersFn == nil {
		return nil, false
	}
	members, err := membersFn(pgid)
	if err != nil {
		// Unreadable membership is not an empty group. Without the member list
		// there is no evidence of ownership at all, and the loop below would
		// "prove" exclusivity by iterating nothing.
		return nil, false
	}
	for _, member := range members {
		for _, foreign := range foreignPIDs {
			if foreign > 1 && member == foreign {
				return members, false
			}
		}
	}
	return members, true
}

// errPGIDMembershipUnreadable says the process table could not be enumerated,
// so nothing is known about the group — which is categorically different from
// knowing the group is empty.
var errPGIDMembershipUnreadable = errors.New("process-group membership could not be enumerated")

// checkedPGIDMembers is the production membersFn for the reap seam.
func checkedPGIDMembers(pgid int) ([]int, error) {
	return checkedMembers(platform.MembersOfPGID(pgid))
}

// checkedMembers is the single translation point from a platform membership
// read to the reap seam's contract, and it exists so that a failed enumeration
// is unrepresentable as an empty group rather than merely discouraged.
//
// platform.MembersOfPGID reports failure as nil and a live-but-empty group as
// a non-nil zero-length slice. Every reap decision flows through here, so no
// future caller has to remember the distinction — the alternative (a "check
// the read succeeded first" rule at each call site) is exactly the shape
// .claude/rules/publish-security-review-lessons.md §12 says to avoid.
func checkedMembers(members []int) ([]int, error) {
	if members == nil {
		return nil, errPGIDMembershipUnreadable
	}
	return members, nil
}

// reapSessionPGID applies the identity guard and, when it holds, reaps the
// group and records it. Dependencies are injected so tests can exercise the
// killing path without signalling a real process group; d.killSessionPGID
// supplies the platform implementations.
//
// A nil expected identity is the immediate-cleanup contract: explicit
// UNREGISTER and daemon shutdown route through CleanupSessionResources, which
// runs with no grace window and therefore captures no identity beforehand.
// There is no recycle window to guard against, so that kill skips the identity
// check — but never the exclusivity check below, which is the one guard that
// must hold on every path.
//
// foreignPIDs are processes that cannot possibly belong to this session's own
// process group: the daemon, and the `agnt run` wrapper that owns the session.
// See pgidExclusivelyOwned.
func reapSessionPGID(
	code, projectPath string,
	pgid int,
	foreignPIDs []int,
	expected *sessionPGIDIdentity,
	membersFn func(int) ([]int, error),
	birthFn func(int) (string, bool),
	killFn func(int) error,
) (sessionPGIDReapOutcome, error) {
	if pgid <= 1 || killFn == nil {
		return sessionPGIDReapNoPGID, nil
	}

	liveMembers, exclusive := pgidExclusivelyOwned(pgid, foreignPIDs, membersFn)
	if !exclusive {
		return sessionPGIDReapNotExclusive, nil
	}

	if expected == nil {
		err := killFn(pgid)
		recordSessionPGIDReap(code, projectPath, pgid, len(liveMembers), false)
		return sessionPGIDReapKilled, err
	}

	if expected.pgid <= 1 || len(expected.members) == 0 {
		return sessionPGIDReapIdentityUnavailable, nil
	}

	// The identity check re-reads the group immediately before signalling it, so
	// that read gets the same treatment as the guard's: a failure means "we
	// could not tell", which is unprovable ownership, NOT "the identity
	// changed". Reporting it as a change would file an enumeration outage under
	// a pgid-recycle heading and hide that the check ran blind.
	var readErr error
	adapted := func(p int) []int {
		members, err := membersFn(p)
		if err != nil {
			readErr = err
			return nil
		}
		return members
	}

	killed, err := killSessionPGIDIfIdentityMatches(pgid, *expected, adapted, birthFn, killFn)
	if !killed {
		if readErr != nil {
			return sessionPGIDReapNotExclusive, nil
		}
		return sessionPGIDReapIdentityChanged, nil
	}
	// Recorded after delivery, never between the identity check and the signal:
	// killSessionPGIDIfIdentityMatches keeps those two adjacent on purpose.
	recordSessionPGIDReap(code, projectPath, pgid, len(liveMembers), true)
	return sessionPGIDReapKilled, err
}

// killSessionPGID stops what is left in the process group of the session's
// agent, commonly a dev server it put in the background, with the configured
// grace. On a dropped connection this runs only after the owning agnt wrapper
// is confirmed gone; explicit unregister/shutdown are independently
// authoritative.
func (d *Daemon) killSessionPGID(session *Session, expected *sessionPGIDIdentity) {
	session.mu.RLock()
	pgid := session.SessionPGID
	code := session.Code
	projectPath := session.ProjectPath
	ownerPID := session.OwnerPID
	session.mu.RUnlock()

	if pgid <= 1 {
		return
	}

	grace := d.stopGrace()
	debug.Log("daemon", "session %s: killing pgid %d (grace=%s)", code, pgid, grace)

	outcome, err := reapSessionPGID(code, projectPath, pgid, []int{os.Getpid(), ownerPID}, expected,
		checkedPGIDMembers, platform.ProcessBirthID,
		func(pgid int) error {
			return platform.KillSessionPGID(pgid, os.Getpid(), grace, false)
		})

	if outcome != sessionPGIDReapKilled {
		eventType, reason := outcome.skipReason()
		debug.Warn("daemon", "session %s: skipping pgid %d — %s", code, pgid, reason)
		d.daemonStartupLog("warning", eventType,
			fmt.Sprintf("session %s: skipped reaping pgid %d because %s", code, pgid, reason))
		return
	}

	if err != nil {
		debug.Warn("daemon", "session %s: killpg(%d) failed: %v", code, pgid, err)
		d.daemonStartupLog("warning", "session_pgid_kill_failed",
			fmt.Sprintf("session %s: failed to reap pgid %d: %v", code, pgid, err))
	}
}

// killSessionJobObject never acts on the job handle a client reported.
//
// A Windows handle value is an index into the handle table of the process
// that owns it. The number `agnt run` sent is that process's index; in the
// daemon it names whatever the daemon holds in the same slot — a pipe, a
// log file, or the Job Object of an unrelated managed process. Terminating
// or closing it here took that object down instead of the session's job.
//
// Windows session containment is owned by `agnt run`: its job object carries
// JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, so the tree dies when that process
// releases the handle or exits. Current clients report 0. A non-zero value
// can only come from an older client, and is reported and ignored.
func (d *Daemon) killSessionJobObject(session *Session) {
	session.mu.RLock()
	handle := session.SessionJobHandle
	code := session.Code
	session.mu.RUnlock()

	if handle == 0 {
		return
	}

	debug.Warn("daemon", "session %s: ignoring job handle 0x%x reported by the client (not valid in this process)", code, handle)
	d.daemonStartupLog("warning", "session_job_handle_ignored",
		fmt.Sprintf("session %s: job handle 0x%x belongs to the client process and was not acted on; upgrade the agnt client", code, handle))
}

func (d *Daemon) cleanupGracePeriod() time.Duration {
	if d.config.CleanupGracePeriod > 0 {
		return d.config.CleanupGracePeriod
	}
	return defaultCleanupGracePeriod
}

// ownerConfirmedGone is the safety gate for cleanup caused solely by a lost
// control connection. Unknown ownership fails safe: explicit UNREGISTER and
// daemon shutdown remain authoritative cleanup paths, but a socket outage may
// never be treated as evidence that the wrapper exited.
func ownerConfirmedGone(session *Session) bool {
	session.mu.RLock()
	ownerPID := session.OwnerPID
	birth := session.ownerBirthID
	session.mu.RUnlock()
	if ownerPID <= 1 {
		return false
	}
	if !pidAlive(ownerPID) {
		return true
	}
	// A live PID with a different birth token is a recycled PID: the wrapper
	// is gone and its session's processes would otherwise leak until restart.
	if birth != "" {
		if now, ok := platform.ProcessBirthID(ownerPID); ok && now != birth {
			return true
		}
	}
	return false
}

// deferAgainWhileOwnerMayLive reschedules the ownership check and reports
// whether cleanup must stop. Polling is intentionally bounded to one timer per
// session; CleanupSessionResourcesDeferred replaces any prior timer.
//
// identity is the PGID identity captured when the connection first dropped. It
// is carried into the next round rather than captured again: a fresh capture
// after the PTY child exited and its pgid was recycled would fingerprint the
// unrelated group, and the identity check would then approve killing it.
func (d *Daemon) deferAgainWhileOwnerMayLive(sessionCode string, session *Session, identity *sessionPGIDIdentity) bool {
	if ownerConfirmedGone(session) {
		return false
	}
	session.mu.RLock()
	ownerPID := session.OwnerPID
	session.mu.RUnlock()
	debug.Log("daemon", "session %s: control connection absent but owner pid %d is alive or unknown; deferring cleanup", sessionCode, ownerPID)
	d.cleanupSessionResourcesDeferred(sessionCode, identity)
	return true
}

// cancelPendingCleanup cancels any deferred cleanup for the given session code.
// Called when a session is re-registered (reconnection) to prevent killing
// processes that are still running.
func (d *Daemon) cancelPendingCleanup(sessionCode string) {
	if val, ok := d.pendingCleanups.LoadAndDelete(sessionCode); ok {
		val.(*time.Timer).Stop()
		debug.Log("daemon", "cancelled pending cleanup for session %s (re-registered)", sessionCode)
	}
}

// drainPendingCleanups stops every scheduled deferred-cleanup timer and clears
// the map. Called once during Stop() before the managers those timers' callbacks
// touch are torn down. A timer that already fired (Stop returns false) is
// additionally short-circuited by the isShuttingDown() guard in its callback.
func (d *Daemon) drainPendingCleanups() {
	d.pendingCleanups.Range(func(key, val any) bool {
		if t, ok := val.(*time.Timer); ok {
			t.Stop()
		}
		d.pendingCleanups.Delete(key)
		return true
	})
}

// CleanupSessionResources performs immediate session resource cleanup.
// Used for explicit UNREGISTER and direct calls. For connection drops, use
// CleanupSessionResourcesDeferred instead.
func (d *Daemon) CleanupSessionResources(sessionCode string) {
	// Cancel any pending deferred cleanup first
	d.cancelPendingCleanup(sessionCode)
	session, ok := d.sessionRegistry.Get(sessionCode)
	if !ok {
		unlock := d.sessionLifecycle.lock(sessionCode)
		defer unlock()
		// Re-check after acquiring the gate: a registration may have won the
		// race. Never clear state installed for that new lifetime.
		if _, registered := d.sessionRegistry.Get(sessionCode); !registered {
			d.finalizeSessionState(sessionCode)
		}
		return
	}
	d.doCleanupExact(sessionCode, session, nil)
	// A session's resources (proxies with their logs and page history, process
	// output rings) just went away: let the governor return the pages promptly.
	d.mem.NoteRelease(sessionReleaseEstimate)
}

// CleanupSessionResourcesDeferred schedules resource cleanup with a grace period.
// Called when a connection drops unexpectedly. The daemonclient.ResilientClient may reconnect
// and re-register the same session within seconds — the grace period prevents
// killing processes during that window. If the session is re-registered before
// the timer fires, the cleanup is cancelled entirely.
func (d *Daemon) CleanupSessionResourcesDeferred(sessionCode string) {
	d.cleanupSessionResourcesDeferred(sessionCode, nil)
}

// cleanupSessionResourcesDeferred schedules the cleanup. carried is the PGID
// identity an earlier round already captured for this same dropped connection
// (see deferAgainWhileOwnerMayLive); nil captures it now.
func (d *Daemon) cleanupSessionResourcesDeferred(sessionCode string, carried *sessionPGIDIdentity) {
	// Get session to find project path
	session, ok := d.sessionRegistry.Get(sessionCode)
	if !ok {
		debug.Log("daemon", "session %s not found for deferred cleanup", sessionCode)
		return
	}

	// A session-host session's PTY child is reaped only by SESSION-HOST KILL, by
	// the child exiting, or by the startup orphan scan. A dropped connection is
	// explicitly not one of those cases — surviving client disconnect is the
	// entire point of session-host. doCleanupExact guards this too, but the
	// no-project branch below reaps the pgid without going through it.
	if session.Kind == SessionKindSessionHost {
		debug.Log("daemon", "session %s is session-host: skipping deferred cleanup (explicit-kill-only)", sessionCode)
		return
	}

	projectPath := session.ProjectPath
	grace := d.cleanupGracePeriod()
	// Capture the PTY leader identity before the grace window. PID and PGID
	// numbers are recyclable; the timer must not signal an unrelated process
	// that acquired the same numeric identity after this session exited.
	expectedPGIDIdentity := carried
	if expectedPGIDIdentity == nil {
		expectedPGIDIdentity = &sessionPGIDIdentity{}
		if identity, ok := inspectSessionPGIDIdentity(session.SessionPGID); ok {
			expectedPGIDIdentity = &identity
		}
	}

	if projectPath == "" {
		// A session with no project path still owns its PTY child's pgid and any
		// backgrounded jobs under it, so the kill cannot be skipped. But it must
		// not be immediate either: this path is a dropped connection, not an
		// unregister, and an acp one-shot or cooked REPL that reconnects within
		// the grace window would have had its process tree reaped out from under
		// it — while every project-scoped session gets that window.
		//
		// Reaping inline also blocked the hub's disconnect callback for the full
		// SIGTERM→SIGKILL escalation (up to 2s).
		debug.Log("daemon", "deferring pgid-only cleanup for session %s (no project, grace: %s)", sessionCode, grace)
		d.cancelPendingCleanup(sessionCode)
		timer := time.AfterFunc(grace, func() {
			d.pendingCleanups.Delete(sessionCode)

			d.shutdownMu.Lock()
			if d.shutdown {
				d.shutdownMu.Unlock()
				return
			}
			d.wg.Add(1)
			d.shutdownMu.Unlock()
			defer d.wg.Done()

			s, ok := d.sessionRegistry.Get(sessionCode)
			if !ok {
				return
			}
			if s.Kind == SessionKindSessionHost {
				return // re-registered as a session-host session; explicit-kill-only
			}
			if time.Since(s.GetLastSeen()) < grace {
				debug.Log("daemon", "skipping deferred cleanup for session %s — re-registered during grace period", sessionCode)
				return
			}
			if d.deferAgainWhileOwnerMayLive(sessionCode, s, expectedPGIDIdentity) {
				return
			}
			d.doCleanupExact(sessionCode, session, expectedPGIDIdentity)
		})
		d.pendingCleanups.Store(sessionCode, timer)
		return
	}

	debug.Log("daemon", "deferring cleanup for session %s (project: %s, grace: %s)", sessionCode, projectPath, grace)

	// Cancel any previously scheduled cleanup for this session (e.g., rapid
	// reconnect/disconnect cycles).
	d.cancelPendingCleanup(sessionCode)

	// Schedule the actual cleanup. If the session is re-registered before the
	// timer fires (daemonclient.ResilientClient reconnect → OnReconnect → SessionRegister),
	// cancelPendingCleanup will cancel this timer and processes stay alive.
	timer := time.AfterFunc(grace, func() {
		d.pendingCleanups.Delete(sessionCode)

		// Register with the shutdown waitgroup so the process cannot exit while a
		// cleanup is in flight. This does NOT order the cleanup before the
		// managers it touches: Stop()'s d.wg.Wait() runs after hub.Stop() and
		// proxym.Shutdown(), so a cleanup that started just before Stop runs
		// concurrently with that teardown. It is safe because each manager is
		// individually shutdown-safe, not because the waitgroup sequences them.
		//
		// The wg.Add must be atomic with the shutdown check: Stop() sets
		// d.shutdown under shutdownMu before it calls d.wg.Wait(), so taking the
		// same lock guarantees we either bail (shutting down — Stop reaps
		// resources itself) or Add(1) strictly before Wait, never Add-after-Wait.
		d.shutdownMu.Lock()
		if d.shutdown {
			d.shutdownMu.Unlock()
			return
		}
		d.wg.Add(1)
		d.shutdownMu.Unlock()
		defer d.wg.Done()

		if s, ok := d.sessionRegistry.Get(sessionCode); ok {
			if time.Since(s.GetLastSeen()) < grace {
				debug.Log("daemon", "skipping deferred cleanup for session %s — re-registered during grace period", sessionCode)
				return
			}
			if d.deferAgainWhileOwnerMayLive(sessionCode, s, expectedPGIDIdentity) {
				return
			}
		}

		d.doCleanupExact(sessionCode, session, expectedPGIDIdentity)
	})
	d.pendingCleanups.Store(sessionCode, timer)
}

// doCleanupExact performs the actual session resource cleanup, but only when
// the registry entry still holds the exact *Session identity captured when the
// cleanup was scheduled. A reconnect swaps in a fresh identity under the same
// lifecycle gate, so a stale cleanup finds a mismatch and retires nothing.
func (d *Daemon) doCleanupExact(sessionCode string, expected *Session, expectedPGIDIdentity *sessionPGIDIdentity) {
	unlock := d.sessionLifecycle.lock(sessionCode)
	defer unlock()

	session, ok := d.sessionRegistry.Get(sessionCode)
	if !ok || session != expected {
		debug.Log("daemon", "session %s not found for cleanup", sessionCode)
		return
	}

	// Session-host sessions are explicit-kill-only (spec §2.2 invariant 11,
	// .claude/rules/daemon-architecture.md § Session Containment). Nothing
	// should route a session-host session's code into doCleanupExact in the
	// first place (SESSION-HOST ATTACH never calls conn.SetSessionCode), but
	// this guard is belt-and-braces: if it ever does, doCleanupExact must not
	// reap the PTY pgid or tear down project resources — only
	// SESSION-HOST KILL (hub_sessionhost.go) may do that.
	if session.Kind == SessionKindSessionHost {
		debug.Log("daemon", "session %s is session-host: skipping doCleanupExact teardown (explicit-kill-only)", sessionCode)
		return
	}

	projectPath := session.ProjectPath
	if projectPath == "" {
		debug.Log("daemon", "session %s has no project path, skipping resource cleanup", sessionCode)
		// Still reap the PTY child's process group. killSessionPGID no-ops
		// on Windows (SessionPGID is 0 there; `agnt run`'s own Job Object
		// contains the tree). killSessionJobObject kills nothing on any
		// platform — it only reports a legacy client's non-zero handle.
		d.killSessionPGID(session, expectedPGIDIdentity)
		d.killSessionJobObject(session)
		d.finalizeSessionRetirement(sessionCode, session)
		return
	}

	if seams.Enabled {
		seams.At("session.cleanup.begin")
	}
	// The project's gate is held from the "last session?" scan below to the
	// removal of this session's entry at the end, and SESSION REGISTER takes
	// it to add a session. The session gate above covers only this code: with
	// it alone, two sessions ending together each saw the other and neither
	// retired the project (its processes, proxies and mocks outlived every
	// session), and a session registering after the last one had decided had
	// its autostart and processes torn down under it.
	unlockProject := d.projectLifecycle.lock(projectPath)
	defer unlockProject()
	if seams.Enabled {
		seams.At("session.cleanup.locked")
	}
	debug.Log("daemon", "cleaning up resources for session %s (project: %s)", sessionCode, projectPath)

	// Reap every process in the PTY child's session pgid BEFORE we touch
	// managed processes or proxies. This catches background jobs the
	// coding agent spawned through non-interactive bash (e.g.
	// `npm run dev &`) that the daemon has no explicit handle on. Managed
	// `proc run` children live in their own pgids and are stopped
	// separately below via ProcessManager — losing this call would leak
	// anything the agent started outside the daemon's view.
	//
	// pgid cleanup no-ops on Windows (SessionPGID is always 0 there):
	// that tree is contained by the Job Object `agnt run` owns, which
	// kills it when `agnt run` releases the handle or exits. The daemon
	// never terminates a job object. killSessionJobObject only reports a
	// non-zero SessionJobHandle — a legacy wire field current clients
	// send as 0 — and ignores it.
	d.killSessionPGID(session, expectedPGIDIdentity)
	d.killSessionJobObject(session)

	// Handle script ownership transfer or cleanup.
	// Remove the session as observer first, then check ownership.
	var orphanedProcessIDs []string
	for _, entry := range d.scriptRegistry.List(projectPath) {
		entry.RemoveSession(sessionCode)

		if entry.Owner() != sessionCode {
			continue
		}

		// This session owns this script — transfer or stop
		newOwner := entry.TransferOwnership()
		if newOwner != "" {
			debug.Log("daemon", "transferred ownership of script %s from %s to %s", entry.Name, sessionCode, newOwner)
		} else {
			debug.Log("daemon", "no observers for script %s, marking for stop", entry.Name)
			entry.SetState(script.StateStopped)
			orphanedProcessIDs = append(orphanedProcessIDs, entry.ProcessID)
		}
	}

	ctx, cancel := d.stopContext(context.Background())
	defer cancel()

	// Check if any other sessions remain for this project
	hasOtherSessions := false
	for _, s := range d.sessionRegistry.List(projectPath, false) {
		if s.Code != sessionCode {
			hasOtherSessions = true
			break
		}
	}

	if seams.Enabled {
		seams.At("session.cleanup.decided")
	}

	// Detach the ending session from the project's shim manifest entry.
	// Runs for EVERY session end, not just the last — see
	// releaseProjectShims for why a skipped detach leaks the bin dir. The one
	// exception is a session-host session of the project that runs under the
	// same id: the entry is its own, and SESSION-HOST KILL releases it.
	if !d.sessionHostRuns(projectPath, sessionCode) {
		d.releaseProjectShims(projectPath, sessionCode)
	}

	var wg sync.WaitGroup

	if !hasOtherSessions {
		// Last session for this project — stop all proxies and browsers
		wg.Add(1)
		go func() {
			defer wg.Done()
			stoppedIDs, err := d.proxym.StopByProjectPath(ctx, projectPath)
			if err != nil {
				debug.Log("daemon", "error stopping proxies for project %s: %v", projectPath, err)
				d.daemonStartupLog("warning", "proxy_stop_failed",
					fmt.Sprintf("error stopping proxies for project %s: %v", projectPath, err))
			}
			for _, id := range stoppedIDs {
				d.retireIncidentProxyOwner(id)
			}
			if len(stoppedIDs) > 0 {
				debug.Log("daemon", "stopped proxies: %v", stoppedIDs)
				for _, id := range stoppedIDs {
					d.unpersistProxy(id)
				}
			}
		}()

		wg.Add(1)
		go func() {
			defer wg.Done()
			stoppedIDs, err := d.browserm.StopByProjectPath(ctx, projectPath)
			if err != nil {
				debug.Log("daemon", "error stopping browsers for project %s: %v", projectPath, err)
				d.daemonStartupLog("warning", "stop_failed",
					fmt.Sprintf("error stopping browsers for project %s: %v", projectPath, err))
			}
			if len(stoppedIDs) > 0 {
				debug.Log("daemon", "stopped browsers: %v", stoppedIDs)
			}
		}()

		wg.Add(1)
		go func() {
			defer wg.Done()
			d.stopProjectAutomationSessions(ctx, projectPath)
		}()
	}

	// The processes that outlived their stop keep their records: they run on.
	survivors := make(map[string]bool)

	// Stop only orphaned script processes (no remaining observers)
	if len(orphanedProcessIDs) > 0 || !hasOtherSessions {
		wg.Add(1)
		go func() {
			defer wg.Done()
			pm := d.hub.ProcessManager()
			// First, so the auto-restart monitor cannot take these stops for
			// crashes. The last session's end also covers the project's bare
			// `proc run` processes.
			ending := orphanedProcessIDs
			if !hasOtherSessions && d.autoRestarter != nil {
				ending = append(ending, d.autoRestarter.RegisteredIDs(projectPath)...)
			}
			d.cancelAutoRestarts(ctx, ending)
			// Together, and each with a grace of its own: one after the other
			// under one deadline, the last ones would be killed unasked.
			procs := make([]*goprocess.ManagedProcess, len(orphanedProcessIDs))
			errs := make([]error, len(orphanedProcessIDs))
			var stops sync.WaitGroup
			for i, pid := range orphanedProcessIDs {
				if procs[i], errs[i] = pm.Get(pid); errs[i] != nil {
					continue
				}
				stops.Add(1)
				go func() {
					defer stops.Done()
					errs[i] = d.stopManaged(context.Background(), procs[i])
				}()
			}
			stops.Wait()
			for i, pid := range orphanedProcessIDs {
				proc, err := procs[i], errs[i]
				if err != nil {
					survivors[pid] = proc != nil && !proc.IsDone()
					debug.Log("daemon", "error stopping orphaned process %s: %v", pid, err)
					d.recordStartupEntry(pid, "", "warning", "stop_failed",
						fmt.Sprintf("error stopping orphaned process: %v", err), 0)
				} else {
					d.retireIncidentProcessOwner(pid)
					debug.Log("daemon", "stopped orphaned process %s", pid)
				}
			}
			// Last session: stop everything remaining for the project —
			// including bare `proc run` processes, which are never in the
			// orphaned-scripts list and would otherwise leak.
			if !hasOtherSessions {
				rest, cancelRest := d.stopContext(context.Background())
				defer cancelRest()
				stoppedIDs, err := d.stopProjectProcesses(rest, projectPath)
				if err != nil {
					debug.Log("daemon", "error stopping processes for project %s: %v", projectPath, err)
					d.daemonStartupLog("warning", "stop_failed",
						fmt.Sprintf("error stopping processes for project %s: %v", projectPath, err))
				}
				for _, id := range stoppedIDs {
					d.retireIncidentProcessOwner(id)
				}
				if len(stoppedIDs) > 0 {
					debug.Log("daemon", "stopped processes: %v", stoppedIDs)
				}
				clear(survivors) // that stopped the orphans again
				for _, proc := range procsForProject(pm.List(), projectPath) {
					survivors[proc.ID] = !proc.IsDone()
				}
			}
		}()
	}

	wg.Wait()

	// Remove orphaned script entries from the registry.
	// This must happen after processes are stopped to avoid race conditions.
	if !hasOtherSessions {
		// Last session: remove ALL script entries for this project.
		// The next session will re-register from current .agnt.kdl config.
		for _, entry := range d.scriptRegistry.List(projectPath) {
			if survivors[entry.ProcessID] {
				entry.SetState(script.StateStopped) // so the next session starts it, once this one is gone
				continue
			}
			d.scriptRegistry.Remove(entry.Name, projectPath)
			d.scriptConfigs.Delete(entry.ProcessID)
			d.portKillDeclined.Delete(entry.ProcessID)
			d.launchEnv.Delete(entry.ProcessID)
			d.runLaunches.Delete(entry.ProcessID)
		}

		// Cancel any PROC RUN launches still waiting on dependencies for
		// this project. Removing the tracker entry alone is not enough:
		// the wait goroutine would live on and launch the process when a
		// readiness signal arrived, after its session had ended. Cancel
		// stops the goroutine; one caught mid-launch stops what it started.
		if d.pendingProcs != nil {
			// Pending entries are keyed by the normalized path PROC RUN used.
			for _, pending := range d.pendingProcs.ListByProject(normalizePath(projectPath)) {
				d.pendingProcs.Cancel(pending.ProcessID)
			}
		}

		// Retire the project's readiness state. Nothing in it describes a
		// live process any more, and waiters still parked on it (proxy
		// wait-for gates whose proxy was just stopped) wake and exit.
		if d.readySignaler != nil {
			d.readySignaler.ResetPrefix(makeProcessID(projectPath, ""))
		}

		// Clear proxy-kind admin entries registered by handleExplicitStart.
		// StopByProjectPath already stopped the underlying proxies and removed
		// them from stateMgr above — this sweep drops the admin-surface
		// projection so SCRIPT LIST on the next session doesn't render a
		// phantom indicator for a proxy that no longer exists.
		//
		// Also drops any script→proxy reverse-index entries populated by
		// handleExplicitStart for script-linked explicit proxies, so
		// clearScriptProxies doesn't leak a stale mapping across sessions.
		if d.proxyEntries != nil {
			for _, pe := range d.proxyEntries.List(projectPath) {
				d.proxyEntries.Remove(pe.ProjectPath(), pe.Name())
				if scriptID := d.linkedScriptForProxy(pe.ProxyID()); scriptID != "" {
					d.clearScriptProxies(scriptID)
				}
			}
		}

		debug.Log("daemon", "cleared script registry for project %s (last session)", projectPath)

		// Cancel any in-flight autostart run for this project, then drop the
		// handle so the next session triggers a fresh autostart. Matching the
		// "script registry is ephemeral" rule: autostart state does not carry
		// over between sessions. Cancel must precede Remove — Cancel(projectPath)
		// looks the handle up by key and is a no-op once the entry is gone.
		// It also precedes the retire calls below: an autostart that has not
		// yet applied the runtime config or started the mocks or the outbox
		// sees it is cancelled (the apply...Ctx functions) and does not.
		// Nor does it store alerts after they are cleared (autostartAlertMu).
		if d.autostartManager != nil {
			d.autostartManager.Cancel(projectPath)
			d.autostartManager.Remove(projectPath)
		}

		// Clear this project's startup log — next session starts fresh.
		// Scoped by the project's ProcessID prefix so tearing down this
		// project's last session does not wipe other projects' startup logs
		// from the shared ring buffer.
		d.startupErrorStore.ClearByPrefix(makeProcessID(projectPath, ""))
		for id, runs := range survivors {
			if runs {
				d.startupLog(projectPath).Warn(stripProcessPrefix(id), "stop_failed",
					fmt.Sprintf("%s still runs: it could not be stopped when the project's last session ended", id))
			}
		}

		// Retention trigger 3: clear the project's alert-ring entries too —
		// the next session must not inherit errors from processes that were
		// just torn down. Pinned errors survive (they live outside the ring).
		d.autostartAlertMu.Lock()
		d.maybeRetireOnSessionEnd(projectPath)
		d.autostartAlertMu.Unlock()

		d.retireProjectRuntimeConfig(projectPath)
		d.retireMocks(projectPath)
		d.retireOutbox(projectPath)
		d.unwatchProject(projectPath)
	} else {
		// Other sessions remain: only remove entries that were orphaned (no observers).
		for _, pid := range orphanedProcessIDs {
			if entry, ok := d.scriptRegistry.GetByProcessID(pid); ok {
				if survivors[pid] {
					continue
				}
				d.scriptRegistry.Remove(entry.Name, entry.ProjectPath)
				d.scriptConfigs.Delete(pid)
				d.portKillDeclined.Delete(pid)
				d.launchEnv.Delete(pid)
				d.runLaunches.Delete(pid)
			}
		}
	}

	if seams.Enabled {
		seams.At("session.cleanup.unregistering")
	}
	d.finalizeSessionRetirement(sessionCode, session)

	debug.Log("daemon", "session %s cleanup complete", sessionCode)
}

// finalizeSessionRetirement clears every session-scoped surface while the
// session lifecycle gate is held. Keeping this after exact registry retirement
// prevents an old cleanup from deleting state installed by a reconnect.
func (d *Daemon) finalizeSessionRetirement(sessionCode string, expected *Session) {
	if !d.sessionRegistry.UnregisterExact(sessionCode, expected) {
		return
	}
	d.releaseProxyOverlays(expected)
	d.finalizeSessionState(sessionCode)
}

func (d *Daemon) finalizeSessionState(sessionCode string) {
	if d.incidentBus != nil {
		d.incidentBus.RemoveSession(sessionCode)
	}
	d.forwardMappings.Delete(sessionCode)
	d.forwardingPaused.Delete(sessionCode)
	d.sessionControlConns.Delete(sessionCode)
	// A scheduled message is addressed to this session. Left pending it would
	// be typed into whichever later session registered under the same code.
	if d.scheduler != nil {
		d.scheduler.CancelSession(sessionCode)
	}
}
