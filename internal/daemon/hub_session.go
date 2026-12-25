package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/standardbeagle/agnt/internal/platform"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/debug"
	"github.com/standardbeagle/agnt/internal/incident"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/seams"

	hubpkg "github.com/standardbeagle/go-cli-server/hub"
	hubproto "github.com/standardbeagle/go-cli-server/protocol"
)

func (d *Daemon) hubHandleSession(ctx context.Context, conn *hubpkg.Connection, cmd *hubproto.Command) error {
	return newCommandRouter("SESSION").dispatch(ctx, conn, cmd, d.sessionActions())
}

func (d *Daemon) sessionActions() map[string]handlerFn {
	return map[string]handlerFn{
		"REGISTER":   noCtx(d.hubHandleSessionRegister),
		"UNREGISTER": noCtx(d.hubHandleSessionUnregister),
		"HEARTBEAT":  noCtx(d.hubHandleSessionHeartbeat),
		"LIST":       noCtx(d.hubHandleSessionList),
		"GET":        noCtx(d.hubHandleSessionGet),
		"SEND":       noCtx(d.hubHandleSessionSend),
		"SCHEDULE":   noCtx(d.hubHandleSessionSchedule),
		"CANCEL":     noCtx(d.hubHandleSessionCancel),
		"TASKS":      noCtx(d.hubHandleSessionTasks),
		"FIND":       noCtx(d.hubHandleSessionFind),
		"ATTACH":     noCtx(d.hubHandleSessionAttach),
		"URL":        noCtx(d.hubHandleSessionURL),
	}
}

// sessionRegisterMetadata mirrors the JSON metadata payload clients send on
// SESSION REGISTER. Stored as its own type so parseSessionRegisterArgs can
// return both the unnormalized original project path (which
// RunAutostartAsync needs) and the fully-built Session struct.
type sessionRegisterMetadata struct {
	OverlayPath      string   `json:"overlay_path"`
	ProjectPath      string   `json:"project_path"`
	Command          string   `json:"command"`
	Args             []string `json:"args"`
	SessionPGID      int      `json:"session_pgid,omitempty"`
	SessionJobHandle uint64   `json:"session_job_handle,omitempty"`
	OwnerPID         int      `json:"owner_pid,omitempty"`
}

// parseSessionRegisterArgs validates the SESSION REGISTER command and
// constructs a Session from its Args/Data payload. Returns the session plus
// the raw (unnormalized) metadata — callers that need the pre-normalization
// project path for downstream calls use the metadata.ProjectPath field.
func parseSessionRegisterArgs(cmd *hubproto.Command) (*Session, sessionRegisterMetadata, error) {
	var metadata sessionRegisterMetadata
	if len(cmd.Args) < 1 {
		return nil, metadata, fmt.Errorf("SESSION REGISTER requires: <code>")
	}
	code := cmd.Args[0]

	metadata, err := unmarshalCommand[sessionRegisterMetadata](cmd)
	if err != nil {
		// Malformed metadata JSON: reject rather than registering a session
		// with an empty ProjectPath/OverlayPath, which would silently break
		// project scoping and overlay delivery.
		return nil, metadata, fmt.Errorf("invalid session metadata: %w", err)
	}

	// Overlay path is optional: sessions without an overlay (e.g. acp
	// one-shot, cooked-mode REPL) register with an empty path. overlayPath is a
	// socket path — it rides the JSON metadata only, never a positional arg (a
	// filesystem path can't safely traverse the space-delimited arg slot).
	overlayPath := metadata.OverlayPath

	now := time.Now()
	session := &Session{
		Code:             code,
		OverlayPath:      overlayPath,
		ProjectPath:      normalizePath(metadata.ProjectPath),
		Command:          metadata.Command,
		Args:             metadata.Args,
		StartedAt:        now,
		Status:           SessionStatusActive,
		LastSeen:         now,
		SessionPGID:      metadata.SessionPGID,
		SessionJobHandle: metadata.SessionJobHandle,
		OwnerPID:         metadata.OwnerPID,
	}
	if metadata.OwnerPID > 1 {
		session.ownerBirthID, _ = platform.ProcessBirthID(metadata.OwnerPID)
	}
	return session, metadata, nil
}

// joinOrStartAutostart decides whether this session should start a new
// autostart run for the project or join an existing one as an observer.
// Returns the project's autostart handle (nil for late joiners on an
// untracked project) and the join status string reported back to the client.
//
// rawProjectPath is the pre-normalization metadata path that
// RunAutostartAsync still normalizes on its own for legacy-caller parity.
func (d *Daemon) joinOrStartAutostart(session *Session, rawProjectPath string) (*AutostartHandle, string) {
	if d.autostartManager == nil {
		return nil, "joined"
	}

	// GetOrCreate is exactly-once per project path (LoadOrStore installs a
	// single handle; the loser of the race gets the winner's handle without
	// re-running startFn). Route ALL registrations through it unconditionally.
	//
	// The previous pre-check inspected the active-session set and skipped
	// GetOrCreate when any other session existed for the project. Two sessions
	// registering the same project concurrently both landed in the registry
	// before either ran this check, so each saw the other as an existing owner,
	// each took the "joined" branch, and neither ever called GetOrCreate —
	// autostart silently never ran. Since a handle persists in the manager for
	// the whole project lifetime (removed only at last-session cleanup),
	// GetOrCreate correctly loads the already-running/-completed handle for a
	// genuine late joiner and never re-runs autostart for it.
	//
	// The join-status string is cosmetic; deriving it from a best-effort Get
	// (a concurrent first registrant may still report "starting") is fine.
	joinStatus := "starting"
	if d.autostartManager.Get(session.ProjectPath) != nil {
		joinStatus = "joined"
		debug.Log("daemon", "session %s joining existing project %s (observer)",
			session.Code, session.ProjectPath)
	}

	startFn := d.makeAutostartStartFn(session.ProjectPath, rawProjectPath, session.Code)
	handle := d.autostartManager.GetOrCreate(session.ProjectPath, startFn)
	return handle, joinStatus
}

// buildSessionRegisterResponse assembles the SESSION REGISTER response map.
// Never blocks on handle.Done() — if the run is already finished by the time
// we get here (empty config, cache hit, late joiner on a completed run), the
// full AutostartResult is folded in so clients get synchronous semantics
// when available. Otherwise the response carries only the join status and an
// empty backward-compat result.
func buildSessionRegisterResponse(
	d *Daemon,
	code, projectPath string,
	handle *AutostartHandle,
	joinStatus string,
) map[string]interface{} {
	resp := map[string]interface{}{"code": code}

	if handle == nil {
		// No autostart handle at all (late joiner on an untracked project).
		resp["status"] = joinStatus
		resp["autostart"] = &AutostartResult{}
		resp["progress"] = []map[string]interface{}{}
		return resp
	}

	resp["autostart_handle"] = handle.ProjectPath()
	resp["progress"] = progressProtoEvents(handle.Progress())

	select {
	case <-handle.Done():
		// Run finished — publish the full result AND a "done" status.
		result := handle.Result()
		if result == nil {
			result = &AutostartResult{}
		}
		emitAutostartErrorsToAlertStore(d, projectPath, result)
		resp["status"] = "done"
		resp["result"] = result
		resp["autostart"] = result // backward compat for existing clients
	default:
		// Run still in flight. Report the join status and emit an empty
		// backward-compat autostart map so clients that blindly read
		// result["autostart"] don't crash.
		resp["status"] = joinStatus
		resp["autostart"] = &AutostartResult{}
	}
	return resp
}

// hubHandleSessionRegister handles SESSION REGISTER command.
// SESSION REGISTER <code> <overlay_path> -- <json_metadata>
//
// The handler returns immediately after kicking off (or joining) the
// project's autostart run. PTY registration must not block on autostart.
func (d *Daemon) hubHandleSessionRegister(conn *hubpkg.Connection, cmd *hubproto.Command) error {
	session, metadata, err := parseSessionRegisterArgs(cmd)
	if err != nil {
		return conn.WriteErr(hubproto.ErrInvalidArgs, err.Error())
	}

	unlockLifecycle := d.sessionLifecycle.lock(session.Code)
	lifecycleLocked := true
	defer func() {
		if lifecycleLocked {
			unlockLifecycle()
		}
	}()

	if seams.Enabled {
		seams.At("session.register.begin")
	}
	// Adding a session to a project is ordered against a cleanup deciding
	// whether its session was the project's last (doCleanupExact holds the
	// project gate from that scan to its own removal). Released with the
	// session gate, before the autostart: a cleanup that runs after that sees
	// this session registered.
	//
	// A re-registration may name no project ("" or "."): it then keeps the
	// existing entry's project (below), so that is the project it joins and
	// the gate it must hold. The session gate is held, so the entry cannot
	// change between this lookup and the merge.
	lockPath := session.ProjectPath
	if lockPath == "" || lockPath == "." {
		if existing, ok := d.sessionRegistry.Get(session.Code); ok {
			existing.mu.RLock()
			lockPath = existing.ProjectPath
			existing.mu.RUnlock()
		}
	}
	unlockProject := func() {}
	if lockPath != "" && lockPath != "." {
		unlockProject = d.projectLifecycle.lock(lockPath)
	}
	projectLocked := true
	defer func() {
		if projectLocked {
			unlockProject()
		}
	}()
	if seams.Enabled {
		seams.At("session.register.locked")
	}
	if err := d.sessionRegistry.Register(session); err != nil {
		// Only an already-exists collision is a legitimate re-registration
		// (reconnect). Any other Register failure (e.g. empty code) is a real
		// error and must not be silently swallowed as a reconnect.
		if !errors.Is(err, ErrSessionExists) {
			return conn.WriteErr(hubproto.ErrInvalidArgs, err.Error())
		}
		// Cross-kind guard: SESSION REGISTER is classic-only. A session-host
		// entry never re-registers through this path, so a code collision with
		// one is a genuine name clash, not a reconnect. The two id spaces are
		// independent counters over a user-supplied name (classic
		// "<command-base>-<seq>", session-host "<cfg.Name>-<idCounter>"), so
		// `--name claude` makes `claude-3` reachable on both sides. Treating that
		// as a reconnect would ReplaceExact the session-host entry, breaking its
		// explicit-kill-only invariant (a later conn drop would then run deferred
		// cleanup against a daemon-owned PTY). Fail loud before any merge. Placed
		// ahead of cancelPendingCleanup — a session-host has no deferred cleanup
		// timer to cancel, so nothing to undo on this early return, and the
		// deferred unlockLifecycle still releases the gate.
		if existing, ok := d.sessionRegistry.Get(session.Code); ok {
			existing.mu.RLock()
			existingKind := existing.Kind
			existing.mu.RUnlock()
			if existingKind == SessionKindSessionHost {
				return conn.WriteErr(hubproto.ErrInvalidArgs, fmt.Sprintf(
					"session code %q is owned by a session-host session; choose a different session name", session.Code))
			}
		}
		// Session already exists — this is a re-registration (reconnect).
		// Cancel any pending cleanup from the old connection and refresh the
		// session's mutable metadata under a single lock. The overlay path in
		// particular MUST be refreshed: a reconnecting client rebuilds its
		// overlay on a new socket, and a stale OverlayPath would send SESSION
		// SEND / scheduled deliveries to a dead socket.
		if existing, ok := d.sessionRegistry.Get(session.Code); ok {
			// A reconnect comes from the wrapper process that registered the
			// session. A different, known owner while the recorded one is still
			// running is a second session that drew the same code: merging it
			// would hand it the first session's registration, and the first
			// session's exit would then tear the second one down. Refused before
			// cancelPendingCleanup so the live session's state is untouched.
			existing.mu.RLock()
			existingOwner := existing.OwnerPID
			existing.mu.RUnlock()
			if existingOwner > 1 && session.OwnerPID > 1 && existingOwner != session.OwnerPID && pidAlive(existingOwner) {
				return conn.WriteErr(hubproto.ErrAlreadyExists, fmt.Sprintf(
					"session code %q is already registered by a running agnt process (pid %d); choose a different session name",
					session.Code, existingOwner))
			}
		}
		d.cancelPendingCleanup(session.Code)
		if existing, ok := d.sessionRegistry.Get(session.Code); ok {
			existing.mu.RLock()
			if session.Kind == "" {
				session.Kind = existing.Kind
			}
			if session.OverlayPath == "" {
				session.OverlayPath = existing.OverlayPath
			}
			if session.ProjectPath != "" && session.ProjectPath != "." {
				// Keep the newly supplied project path.
			} else {
				session.ProjectPath = existing.ProjectPath
			}
			if session.Command == "" {
				session.Command = existing.Command
				session.Args = existing.Args
			}
			if session.SessionPGID <= 0 {
				session.SessionPGID = existing.SessionPGID
			}
			if session.OwnerPID <= 0 {
				session.OwnerPID = existing.OwnerPID
				session.ownerBirthID = existing.ownerBirthID
			}
			if session.SessionJobHandle == 0 {
				session.SessionJobHandle = existing.SessionJobHandle
			}
			// A reconnect is the same logical session, so it inherits the
			// original lifetime's StartedAt unconditionally. The fresh Session
			// was stamped StartedAt=now at parse time; leaving that in place
			// would make a reconnect masquerade as the newest session and let
			// sessionMoreRecent (FindByDirectory's last-started-wins tiebreak)
			// flip overlay ownership within a project on every reconnect.
			session.StartedAt = existing.StartedAt
			existing.mu.RUnlock()
			// The investigation record belongs to the logical session, which a
			// reconnect continues; only unregister, heartbeat timeout, and
			// shutdown end it.
			session.investigation.Store(existing.investigation.Load())
			session.LastSeen = time.Now()
			session.Status = SessionStatusActive
			if !d.sessionRegistry.ReplaceExact(session.Code, existing, session) {
				return conn.WriteErr(hubproto.ErrInternal, "session registration changed during reconnect")
			}
		}
	}

	d.logSessionTargetStarting(session)
	conn.SetSessionCode(session.Code)
	// This connection is the session's control connection: only its loss
	// schedules deferred cleanup (see onSessionConnectionClosed).
	d.sessionControlConns.Store(session.Code, conn)
	d.addIncidentSession(session.Code)
	// Scheduled tasks persist per project; pick up the ones a previous daemon
	// lifetime left for this project now that it has a session again.
	d.scheduler.RestoreProject(session.ProjectPath)
	d.logUnconfirmedTasksForProject(session.ProjectPath)
	// A quarantined share is reported at boot, but this project's startup log
	// is cleared with its last session: tell every new session again.
	d.logQuarantinedSharesForProject(session.ProjectPath)

	// Rebind overlay endpoints for existing proxies that may have been
	// created before this session registered.
	d.rebindProxyOverlays(session)
	unlockProject()
	projectLocked = false
	unlockLifecycle()
	lifecycleLocked = false

	// Reconcile script states against OS truth before deciding autostart.
	// Detects processes that died between sessions and transitions them to
	// Stopped so the agent receives verified-accurate state.
	if reconciled := d.reconcileScriptStates(session.ProjectPath); len(reconciled) > 0 {
		names := make([]string, len(reconciled))
		for i, e := range reconciled {
			names[i] = e.Name
		}
		debug.Log("daemon", "session %s: reconciled %d dead scripts: %v",
			session.Code, len(reconciled), names)
	}

	handle, joinStatus := d.joinOrStartAutostart(session, metadata.ProjectPath)
	d.claimProjectScripts(session)

	resp := buildSessionRegisterResponse(d, session.Code, session.ProjectPath, handle, joinStatus)
	data, _ := json.Marshal(resp)
	return conn.WriteJSON(data)
}

// logSessionTargetStarting writes a "target_starting" entry to the startup
// log so the overlay shows the PTY target command as soon as the session
// registers. No-op when the session has no command metadata.
func (d *Daemon) logSessionTargetStarting(session *Session) {
	if session.Command == "" {
		return
	}
	cmdLabel := session.Command
	if len(session.Args) > 0 {
		cmdLabel += " " + strings.Join(session.Args, " ")
	}
	d.startupLog(session.ProjectPath).Info("", "target_starting", fmt.Sprintf("starting %s", cmdLabel))
}

// claimProjectScripts adds the session as an observer of all scripts for its
// project and claims ownership of any that are currently unowned. Script
// entries created by autostart may not exist yet if the run is still in its
// early phase — that's fine, subsequent SCRIPT LIST queries will pick them up.
func (d *Daemon) claimProjectScripts(session *Session) {
	if session.ProjectPath == "" {
		return
	}
	for _, entry := range d.scriptRegistry.List(session.ProjectPath) {
		entry.AddSession(session.Code)
		if entry.Owner() == "" {
			entry.SetOwner(session.Code)
		}
	}
}

// makeAutostartStartFn returns an AutostartStartFunc that runs the duplicate
// scan then invokes RunAutostartAsync. The function captures both the
// normalized project path (used for scans and as the handle key) and the
// original (unnormalized) metadata path, which RunAutostartAsync needs so
// that its own normalization stays consistent with legacy callers.
func (d *Daemon) makeAutostartStartFn(normalizedPath, metadataPath, ownerSession string) AutostartStartFunc {
	return func(ctx context.Context, progress chan<- AutostartProgress) *AutostartResult {
		// Emit immediately so late-joiner observers can detect that autostart
		// has begun, even before the dup scan and config load.
		emitProgress(progress, normalizedPath, AutostartProgress{Phase: PhaseInitiated})

		// Before autostart, so the report cannot include what autostart is
		// about to start. It reports only; it never signals a process.
		if d.dupScanner != nil {
			d.dupScanner.ReportForProject(normalizedPath)
		}

		// Run autostart, writing progress directly to the manager's channel.
		// The AutostartManager broadcast callback (configured at construction
		// time on the daemon) fans these events out to the alert hub for
		// monitor/MCP watch subscribers — no manual tee required here.
		result := d.RunAutostartAsync(withAutostartOwner(ctx, ownerSession), metadataPath, progress)

		// A cancelled run has no errors to show: its last session has gone, and
		// the next one would find these.
		d.autostartAlertMu.Lock()
		defer d.autostartAlertMu.Unlock()
		if ctx.Err() == nil {
			if seams.Enabled {
				seams.At("autostart.alerts.current")
			}
			emitAutostartErrorsToAlertStore(d, normalizedPath, result)
		}
		return result
	}
}

// broadcastAutostartProgress forwards an autostart progress event onto the
// alert hub as a diagnostic-style log entry so stream subscribers see it.
// Silently no-ops when the hub is unavailable.
func (d *Daemon) broadcastAutostartProgress(projectPath string, ev AutostartProgress) {
	if d.eventHub == nil {
		return
	}
	msg := fmt.Sprintf("autostart phase=%s script=%s layer=%d", phaseName(ev.Phase), ev.Script, ev.Layer)
	if ev.Err != nil {
		msg += " err=" + ev.Err.Error()
	}
	entry := proxy.LogEntry{
		Type: proxy.LogTypeDiagnostic,
		Diagnostic: &proxy.ProxyDiagnostic{
			Level:     diagnosticLevelForPhase(ev.Phase),
			Category:  "autostart",
			Event:     phaseName(ev.Phase),
			Message:   msg,
			Timestamp: ev.Timestamp,
		},
	}
	d.eventHub.BroadcastLogEntry(entry, projectPath)
}

// diagnosticLevelForPhase maps an autostart phase to a diagnostic level used
// by stream subscribers to filter events.
func diagnosticLevelForPhase(p AutostartPhase) proxy.ProxyDiagnosticLevel {
	if p == PhaseScriptFailed {
		return proxy.DiagnosticError
	}
	return proxy.DiagnosticInfo
}

// progressProtoEvents converts a slice of AutostartProgress into the
// wire-format progress payload returned by SESSION REGISTER.
func progressProtoEvents(events []AutostartProgress) []map[string]interface{} {
	out := make([]map[string]interface{}, 0, len(events))
	for _, ev := range events {
		entry := map[string]interface{}{
			"phase": phaseName(ev.Phase),
			"layer": ev.Layer,
		}
		if ev.Script != "" {
			entry["script"] = ev.Script
		}
		if ev.Dependency != "" {
			entry["dependency"] = ev.Dependency
		}
		if !ev.Timestamp.IsZero() {
			entry["timestamp"] = ev.Timestamp.Format(time.RFC3339Nano)
		}
		if ev.Err != nil {
			entry["error"] = ev.Err.Error()
		}
		out = append(out, entry)
	}
	return out
}

// emitAutostartErrorsToAlertStore pushes autostart errors into the
// agent-facing alert store so `get_incidents` surfaces them immediately.
// Idempotent for the caller: safe to invoke multiple times if errors change.
func emitAutostartErrorsToAlertStore(d *Daemon, projectPath string, result *AutostartResult) {
	if result == nil || len(result.Errors) == 0 || d.alertStore == nil {
		return
	}
	for _, errMsg := range result.Errors {
		d.alertStore.Add(&AlertEntry{
			Severity:    "error",
			Category:    "autostart",
			Description: errMsg,
			ScriptID:    projectPath,
			// Project-scoped ALERTS QUERY filters on ProjectPath; without it
			// these were visible to global queries only.
			ProjectPath: normalizePath(projectPath),
			Timestamp:   time.Now(),
		})
	}
}

// hubHandleSessionUnregister handles SESSION UNREGISTER command.
// SESSION UNREGISTER <code>

func (d *Daemon) hubHandleSessionUnregister(conn *hubpkg.Connection, cmd *hubproto.Command) error {
	if len(cmd.Args) < 1 {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "SESSION UNREGISTER requires: <code>")
	}

	code := cmd.Args[0]

	// Cancel any pending deferred cleanup synchronously (just cancels a timer —
	// cheap and safe even when the session is already gone: it prevents a stale
	// timer from firing after we return).
	d.cancelPendingCleanup(code)

	session, ok := d.sessionRegistry.Get(code)
	if !ok {
		// Idempotent: UNREGISTER of an absent session has already reached the
		// desired end state (session gone), so it is success, not error. A
		// normal shutdown race — the deferred cleanup wins the disconnect, then
		// the client sends an explicit UNREGISTER — must not surface a spurious
		// ErrNotFound.
		return conn.WriteOK(fmt.Sprintf("session %s already unregistered", code))
	}

	// Run cleanup in background; client can disconnect immediately. goTracked
	// makes shutdown wait for an in-flight cleanup, and declines to start one
	// once Stop has begun (Stop reaps those resources itself).
	//
	// reconnect-wins semantics: this goroutine captured the exact *Session
	// pointer resolved above. If a reconnect swaps a fresh identity in under the
	// lifecycle gate before this runs, doCleanupExact pointer-compares and
	// no-ops while this handler has already returned OK — intended, so a stale
	// UNREGISTER request cannot disturb the new lifetime.
	d.goTracked(func() {
		d.doCleanupExact(code, session, nil)
	})

	return conn.WriteOK(fmt.Sprintf("session %s unregistered", code))
}

// hubHandleSessionHeartbeat handles SESSION HEARTBEAT command.
// SESSION HEARTBEAT <code>

func (d *Daemon) hubHandleSessionHeartbeat(conn *hubpkg.Connection, cmd *hubproto.Command) error {
	if len(cmd.Args) < 1 {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "SESSION HEARTBEAT requires: <code>")
	}

	code := cmd.Args[0]

	if err := d.sessionRegistry.Heartbeat(code); err != nil {
		return conn.WriteErr(hubproto.ErrNotFound, err.Error())
	}

	return conn.WriteOK("heartbeat received")
}

// hubHandleSessionList handles SESSION LIST command.
// SESSION LIST [-- <directory_filter_json>]

func (d *Daemon) hubHandleSessionList(conn *hubpkg.Connection, cmd *hubproto.Command) error {
	filter, err := unmarshalCommand[protocol.DirectoryFilter](cmd)
	if err != nil {
		return conn.WriteErr(hubproto.ErrInvalidArgs, fmt.Sprintf("invalid filter JSON: %v", err))
	}

	// Route through the mandatory session-scope chokepoint (see
	// resolveProjectScope). A non-global query with no resolvable project
	// fails loud rather than listing every project's sessions.
	projectPath, global, err := d.resolveProjectScope(filter, conn.SessionCode())
	if err != nil {
		return d.writeScopeErr(conn, err, "session_code")
	}

	sessions := d.sessionRegistry.List(projectPath, global)

	// Convert to response format
	sessionList := make([]map[string]interface{}, 0, len(sessions))
	for _, s := range sessions {
		sessionList = append(sessionList, s.ToJSON())
	}

	resp := map[string]interface{}{
		"sessions":  sessionList,
		"count":     len(sessionList),
		"directory": projectPath,
		"global":    global,
	}

	data, _ := json.Marshal(resp)
	return conn.WriteJSON(data)
}

// hubHandleSessionGet handles SESSION GET command.
// SESSION GET <code>

func (d *Daemon) hubHandleSessionGet(conn *hubpkg.Connection, cmd *hubproto.Command) error {
	if len(cmd.Args) < 1 {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "SESSION GET requires: <code>")
	}

	code := cmd.Args[0]

	session, ok := d.sessionRegistry.Get(code)
	if !ok || !d.sessionVisibleTo(conn, session) {
		return conn.WriteErr(hubproto.ErrNotFound, fmt.Sprintf("session %q not found", code))
	}

	data, _ := json.Marshal(session.ToJSON())
	return conn.WriteJSON(data)
}

// hubHandleSessionSend handles SESSION SEND command.
// SESSION SEND <code> -- <message>

func (d *Daemon) hubHandleSessionSend(conn *hubpkg.Connection, cmd *hubproto.Command) error {
	if len(cmd.Args) < 1 {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "SESSION SEND requires: <code>")
	}
	if len(cmd.Data) == 0 {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "SESSION SEND requires message data")
	}

	code := cmd.Args[0]
	message := string(cmd.Data)

	// Get session
	session, ok := d.sessionRegistry.Get(code)
	if !ok || !d.sessionVisibleTo(conn, session) {
		return conn.WriteErr(hubproto.ErrNotFound, fmt.Sprintf("session %q not found", code))
	}

	if session.GetStatus() != SessionStatusActive {
		return conn.WriteErr(hubproto.ErrInvalidState, fmt.Sprintf("session %q is not active", code))
	}

	// Send message to overlay
	if err := d.sendMessageToOverlay(session.OverlayPath, message); err != nil {
		return conn.WriteErr(hubproto.ErrInternal, fmt.Sprintf("failed to send message: %v", err))
	}

	resp := map[string]interface{}{
		"success":      true,
		"session_code": code,
		"message_len":  len(message),
	}

	data, _ := json.Marshal(resp)
	return conn.WriteJSON(data)
}

// hubHandleSessionSchedule handles SESSION SCHEDULE command.
// SESSION SCHEDULE <code> <duration> -- <message>

func (d *Daemon) hubHandleSessionSchedule(conn *hubpkg.Connection, cmd *hubproto.Command) error {
	if len(cmd.Args) < 2 {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "SESSION SCHEDULE requires: <code> <duration>")
	}
	if len(cmd.Data) == 0 {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "SESSION SCHEDULE requires message data")
	}

	code := cmd.Args[0]
	durationStr := cmd.Args[1]
	message := string(cmd.Data)

	// Parse duration
	duration, err := time.ParseDuration(durationStr)
	if err != nil {
		return conn.WriteErr(hubproto.ErrInvalidArgs, fmt.Sprintf("invalid duration %q: %v", durationStr, err))
	}

	// Get session to determine project path
	session, ok := d.sessionRegistry.Get(code)
	if !ok || !d.sessionVisibleTo(conn, session) {
		return conn.WriteErr(hubproto.ErrNotFound, fmt.Sprintf("session %q not found", code))
	}

	// Schedule the task
	task, err := d.scheduler.Schedule(code, duration, message, session.ProjectPath)
	if err != nil {
		return conn.WriteErr(hubproto.ErrInternal, fmt.Sprintf("failed to schedule: %v", err))
	}

	resp := map[string]interface{}{
		"task_id":      task.ID,
		"session_code": code,
		"deliver_at":   task.GetDeliverAt().Format(time.RFC3339),
		"message_len":  len(message),
	}

	data, _ := json.Marshal(resp)
	return conn.WriteJSON(data)
}

// logUnconfirmedTask tells the project's startup log, where the sender of a
// scheduled message looks for one that failed, that nobody knows whether this
// one arrived. It says so once for as long as the log keeps it.
func (d *Daemon) logUnconfirmedTask(task *ScheduledTask) {
	message := fmt.Sprintf("scheduled message %s for session %s may not have arrived (%s). It will not be sent again by itself: "+
		"if it did not arrive, schedule it again. SESSION TASKS shows its text, and cancelling %s removes it.",
		task.ID, task.SessionCode, task.LastError(), task.ID)
	for _, e := range d.startupErrorStore.Query(StartupLogFilter{ProjectPath: task.ProjectPath}) {
		if e.Message == message {
			return
		}
	}
	d.startupLog(task.ProjectPath).Error("", "scheduled_task_unconfirmed", message)
}

// logUnconfirmedTasksForProject repeats it for a new session: the log is
// cleared with a project's last one.
func (d *Daemon) logUnconfirmedTasksForProject(projectPath string) {
	for _, task := range d.scheduler.ListTasks(projectPath, false) {
		if task.Status() == TaskStatusUnconfirmed {
			d.logUnconfirmedTask(task)
		}
	}
}

// hubHandleSessionCancel handles SESSION CANCEL command.
// SESSION CANCEL <task_id>

func (d *Daemon) hubHandleSessionCancel(conn *hubpkg.Connection, cmd *hubproto.Command) error {
	if len(cmd.Args) < 1 {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "SESSION CANCEL requires: <task_id>")
	}

	taskID := cmd.Args[0]

	// Task ids are sequential, so a bound caller must not be able to cancel
	// another project's task by guessing one.
	if v, ok := d.scheduler.tasks.Load(taskID); ok {
		if task := v.(*ScheduledTask); !d.pathVisibleTo(conn, task.ProjectPath) {
			return conn.WriteErr(hubproto.ErrNotFound, fmt.Sprintf("task %q not found", taskID))
		}
	}

	if err := d.scheduler.Cancel(taskID); err != nil {
		return conn.WriteErr(hubproto.ErrNotFound, err.Error())
	}

	return conn.WriteOK(fmt.Sprintf("task %s cancelled", taskID))
}

// hubHandleSessionTasks handles SESSION TASKS command.
// SESSION TASKS [-- <directory_filter_json>]

func (d *Daemon) hubHandleSessionTasks(conn *hubpkg.Connection, cmd *hubproto.Command) error {
	filter, err := unmarshalCommand[protocol.DirectoryFilter](cmd)
	if err != nil {
		return conn.WriteErr(hubproto.ErrInvalidArgs, fmt.Sprintf("invalid filter JSON: %v", err))
	}

	// Route through the mandatory session-scope chokepoint (see
	// resolveProjectScope). A non-global query with no resolvable project
	// fails loud rather than listing every project's scheduled tasks.
	projectPath, global, err := d.resolveProjectScope(filter, conn.SessionCode())
	if err != nil {
		return d.writeScopeErr(conn, err, "session_code")
	}

	tasks := d.scheduler.ListTasks(projectPath, global)

	// Convert to response format
	taskList := make([]map[string]interface{}, 0, len(tasks))
	for _, t := range tasks {
		taskList = append(taskList, t.ToJSON())
	}

	resp := map[string]interface{}{
		"tasks":     taskList,
		"count":     len(taskList),
		"directory": projectPath,
		"global":    global,
	}

	data, _ := json.Marshal(resp)
	return conn.WriteJSON(data)
}

// hubHandleSessionFind handles SESSION FIND command.
// SESSION FIND <directory>

func (d *Daemon) hubHandleSessionFind(conn *hubpkg.Connection, cmd *hubproto.Command) error {
	directory, err := commandPath(cmd)
	if err != nil || directory == "" {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "SESSION FIND requires: <directory>")
	}

	session, found := d.sessionRegistry.FindByDirectory(directory)
	if !found {
		return conn.WriteErr(hubproto.ErrNotFound, fmt.Sprintf("no active session found for directory %q or its parents", directory))
	}

	data, _ := json.Marshal(session.ToJSON())
	return conn.WriteJSON(data)
}

// hubHandleSessionAttach handles SESSION ATTACH command.
// SESSION ATTACH <directory>

func (d *Daemon) hubHandleSessionAttach(conn *hubpkg.Connection, cmd *hubproto.Command) error {
	directory, err := commandPath(cmd)
	if err != nil || directory == "" {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "SESSION ATTACH requires: <directory>")
	}

	session, found := d.sessionRegistry.FindByDirectory(directory)
	if !found {
		return conn.WriteErr(hubproto.ErrNotFound, fmt.Sprintf("no active session found for directory %q or its parents", directory))
	}

	// Associate this connection with the session
	conn.SetSessionCode(session.Code)
	d.addIncidentSession(session.Code)

	resp := map[string]interface{}{
		"attached":     true,
		"session_code": session.Code,
		"project_path": session.ProjectPath,
		"command":      session.Command,
		"started_at":   session.StartedAt.Format(time.RFC3339),
	}

	data, _ := json.Marshal(resp)
	return conn.WriteJSON(data)
}

// hubHandleSessionURL handles SESSION URL command.
// Reports a detected URL from an agnt run session, triggering proxy creation.
// SESSION URL <code> <url> -- {"script": "dev"}

func (d *Daemon) hubHandleSessionURL(conn *hubpkg.Connection, cmd *hubproto.Command) error {
	if len(cmd.Args) < 2 {
		return conn.WriteErr(hubproto.ErrInvalidArgs, "SESSION URL requires: <code> <url>")
	}

	code := cmd.Args[0]
	detectedURL := cmd.Args[1]

	// Get session
	session, ok := d.sessionRegistry.Get(code)
	if !ok {
		return conn.WriteErr(hubproto.ErrNotFound, fmt.Sprintf("session %q not found", code))
	}

	// Parse script name from data payload (default to "dev")
	scriptName := "dev"
	urlPayload, err := unmarshalCommand[struct {
		Script string `json:"script"`
	}](cmd)
	if err != nil {
		// Falling back to "dev" would attribute the URL to the wrong script.
		return conn.WriteErr(hubproto.ErrInvalidArgs, fmt.Sprintf("invalid SESSION URL payload: %v", err))
	}
	if urlPayload.Script != "" {
		scriptName = urlPayload.Script
	}

	// Construct scriptID in the format: {basename}:{scriptName}
	scriptID := makeProcessID(session.ProjectPath, scriptName)

	// Send proxy event to trigger proxy creation
	select {
	case d.proxyEvents <- ProxyEvent{
		Type:     URLDetected,
		ScriptID: scriptID,
		URL:      detectedURL,
		Path:     session.ProjectPath,
	}:
		// Event queued successfully
	default:
		return conn.WriteErr(hubproto.ErrInternal, "proxy event queue full")
	}

	resp := map[string]interface{}{
		"success":      true,
		"session_code": code,
		"url":          detectedURL,
		"script":       scriptName,
		"script_id":    scriptID,
	}

	data, _ := json.Marshal(resp)
	return conn.WriteJSON(data)
}

// sendMessageToOverlay sends a message to an overlay socket.
//
// Each call builds its own transport for one request, so keep-alives are off:
// a pooled idle connection would outlive the call (and its transport), holding
// a socket and two goroutines here and one of the overlay listener's capped
// connection slots (httpcaps MaxConns) until the overlay's idle timeout. The
// incident PTY sink calls this on every ping, so an error storm filled the
// overlay's slots and it stopped accepting connections.
func (d *Daemon) sendMessageToOverlay(socketPath string, message string) error {
	return d.postToOverlay(socketPath, "/inject", message)
}

// overlayInjectIfIdle asks the wrapper to refuse (409) while the agent works.
// A wrapper from before it, and one without an activity monitor, queue the
// message as /inject does.
const overlayInjectIfIdle = "/inject?when=idle"

func (d *Daemon) postToOverlay(socketPath, path, message string) error {
	// Create HTTP client that connects via Unix socket
	transport := &http.Transport{
		DisableKeepAlives: true,
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			var dialer net.Dialer
			return dialer.DialContext(ctx, "unix", socketPath)
		},
	}
	defer transport.CloseIdleConnections()
	client := &http.Client{
		Timeout:   5 * time.Second,
		Transport: transport,
	}

	// Build request body
	body := bytes.NewBufferString(message)

	req, err := http.NewRequest("POST", "http://unix"+path, body)
	if err != nil {
		return fmt.Errorf("failed to create request: %w", err)
	}
	req.Header.Set("Content-Type", "text/plain")

	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("failed to send to overlay: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusConflict {
		return incident.ErrAgentBusy
	}
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("overlay returned status %d", resp.StatusCode)
	}

	return nil
}

// hubHandleStore handles the STORE command and its sub-verbs.
