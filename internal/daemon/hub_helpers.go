package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/standardbeagle/agnt/internal/daemon/health"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/debug"
	"github.com/standardbeagle/agnt/internal/incident"
	"github.com/standardbeagle/agnt/internal/pathutil"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/scope"

	"github.com/standardbeagle/agnt/internal/project"
	"github.com/standardbeagle/agnt/internal/proxy"
	hubpkg "github.com/standardbeagle/go-cli-server/hub"
	goprocess "github.com/standardbeagle/go-cli-server/process"
	hubproto "github.com/standardbeagle/go-cli-server/protocol"
)

// unmarshalCommand decodes cmd.Data into T. Returns zero value of T with nil
// error when Data is empty (valid case — no config provided). Returns an error
// when Data is non-empty but cannot be decoded.
func unmarshalCommand[T any](cmd *hubproto.Command) (T, error) {
	var zero T
	if len(cmd.Data) == 0 {
		return zero, nil
	}
	var v T
	if err := json.Unmarshal(cmd.Data, &v); err != nil {
		return zero, err
	}
	return v, nil
}

// commandPath returns the project path a path-taking command names: the JSON
// payload's "directory", else the first positional argument, else "". The
// payload is the only carrier for a path the wire format cannot hold as an
// argument, such as one containing a space (see protocol.PathArgs).
func commandPath(cmd *hubproto.Command) (string, error) {
	payload, err := unmarshalCommand[protocol.PathPayload](cmd)
	if err != nil {
		return "", err
	}
	if payload.Directory != "" {
		return payload.Directory, nil
	}
	if len(cmd.Args) > 0 {
		return cmd.Args[0], nil
	}
	return "", nil
}

// writeStructuredErr writes a structured error as an ERR frame whose message is
// the error's JSON, and logs it for debugging.
//
// It must be an ERR frame, not the hub's conn.WriteStructuredErr: that one
// sends the error as an ordinary JSON response, which the client returns as a
// result map with a nil error, so every caller that checks only err reads an
// "unknown sub-command" or "missing parameter" as success. As an ERR frame the
// client surfaces "[code] {json}", the form formatDaemonError
// (internal/tools/toolhelpers.go) parses back into valid actions and params.
func writeStructuredErr(conn *hubpkg.Connection, component string, err *hubproto.StructuredError) error {
	debug.Log(component, "error: %s - %s (code=%v)", err.Command, err.Message, err.Code)
	data, marshalErr := json.Marshal(err)
	if marshalErr != nil {
		return conn.WriteErr(err.Code, err.Message)
	}
	return conn.WriteErr(err.Code, string(data))
}

// normalizePath normalizes a path for consistent comparison. The form is
// shared with the MCP tools, which send project filters the daemon matches
// against these keys — see pathutil.NormalizeProjectPath.
func normalizePath(path string) string {
	return pathutil.NormalizeProjectPath(path)
}

// getSessionScoped retrieves a resource with session-scoped fuzzy matching.
// If the connection has an associated session, only resources in that session's
// project path are considered for fuzzy lookup. Exact ID matches always work.
func getSessionScoped[T any](d *Daemon, conn *hubpkg.Connection, id string, getFn func(string, string) (T, error)) (T, error) {
	var pathFilter string
	if sessionCode := conn.SessionCode(); sessionCode != "" {
		session, ok := d.sessionRegistry.Get(sessionCode)
		if !ok {
			// A bound session that is no longer registered has no project to
			// confine the lookup to; an unscoped fuzzy match would reach into
			// every project. Fail closed, like resolveProjectScope.
			var zero T
			return zero, fmt.Errorf("session %q is no longer registered: re-attach to resolve %q", sessionCode, id)
		}
		pathFilter = session.ProjectPath
	}
	return getFn(id, pathFilter)
}

// pathVisibleTo reports whether a verb that names a session or task by id may
// act on one that belongs to projectPath. A connection bound to a session (an
// `agnt run` wrapper) is confined to its own project, like the other ID-scoped
// verbs; an unbound connection (the CLI, an MCP server before it attaches)
// names its target explicitly and is not confined here.
func (d *Daemon) pathVisibleTo(conn *hubpkg.Connection, projectPath string) bool {
	if code := conn.SessionCode(); code != "" {
		if _, ok := d.sessionRegistry.Get(code); !ok {
			return false // bound to a retired session: confined to nothing
		}
	}
	own := d.getSessionProjectPath(conn)
	if own == "" || projectPath == "" {
		return true
	}
	return normalizePath(own) == normalizePath(projectPath)
}

// sessionVisibleTo is pathVisibleTo for a session.
func (d *Daemon) sessionVisibleTo(conn *hubpkg.Connection, s *Session) bool {
	return d.pathVisibleTo(conn, s.ProjectPath)
}

// getSessionProjectPath returns the project path from the connection's session.

func (d *Daemon) getSessionProjectPath(conn *hubpkg.Connection) string {
	if sessionCode := conn.SessionCode(); sessionCode != "" {
		if session, ok := d.sessionRegistry.Get(sessionCode); ok {
			return session.ProjectPath
		}
	}
	return ""
}

// startProjectPath returns the project a newly started browser or automation
// session belongs to: the connection's bound session, else the session or
// directory the caller named on the wire. The MCP connection is not
// session-bound, so without the wire fallback its resources start with no
// project and never appear in that project's scoped listing. An empty result
// means the caller named no project at all.
func (d *Daemon) startProjectPath(conn *hubpkg.Connection, s protocol.StartScope) (string, error) {
	if path := d.getSessionProjectPath(conn); path != "" {
		return path, nil
	}
	if s.SessionCode != "" {
		session, ok := d.sessionRegistry.Get(s.SessionCode)
		if !ok {
			return "", fmt.Errorf("session %q not found", s.SessionCode)
		}
		return session.ProjectPath, nil
	}
	if s.Directory != "" {
		return normalizePath(s.Directory), nil
	}
	return "", nil
}

// errNoSessionScope is returned by resolveProjectScope when a non-global
// query arrives on a connection with no resolvable session. It mirrors the
// INCIDENTS QUERY "no session attached" contract: scope is mandatory, so an
// unscopable non-global call fails loud rather than silently leaking every
// project's data.
var errNoSessionScope = errors.New("no session attached — call SESSION ATTACH first or pass global:true")

// resolveProjectScope is the session-scope chokepoint. It is the single
// resolution point every non-debug list/query handler routes through (wired
// in C4/C5). Given a per-call DirectoryFilter and the connection's bound
// session code, it returns the project path the handler must filter by:
//
//   - global == true  → ("", true, nil): no project filter (cross-project).
//   - explicit SessionCode → that session's project path (error if unknown).
//   - explicit Directory   → the normalized directory.
//   - otherwise the connection's bound session's project path.
//   - none of the above   → ("", false, errNoSessionScope): fail loud.
//
// Per-call global always wins. Resolution order mirrors the existing
// proc/proxy LIST handlers so behavior is uniform across the surface.
func (d *Daemon) resolveProjectScope(filter protocol.DirectoryFilter, connSessionCode string) (projectPath string, global bool, err error) {
	globalValue, globalSpecified := filter.GlobalSetting()
	if globalSpecified && globalValue {
		return "", true, nil
	}
	var path string
	if filter.SessionCode != "" {
		session, ok := d.sessionRegistry.Get(filter.SessionCode)
		if !ok {
			return "", false, fmt.Errorf("session %q not found", filter.SessionCode)
		}
		path = normalizePath(session.ProjectPath)
	} else if filter.Directory != "" {
		path = normalizePath(filter.Directory)
	} else if connSessionCode != "" {
		if session, ok := d.sessionRegistry.Get(connSessionCode); ok {
			path = normalizePath(session.ProjectPath)
		}
	}
	if path == "" {
		return "", false, errNoSessionScope
	}
	if globalSpecified {
		return path, false, nil
	}
	cfg, loadErr := config.LoadAgntConfig(path)
	if loadErr != nil {
		// A broken .agnt.kdl must not take down every scoped verb — STARTUP-LOG
		// and `agnt monitor` included, which is where the agent would look for
		// the cause. Fall back to the default (false: this project only, the
		// narrower answer) and put the parse error in the project's startup log.
		d.reportScopeConfigError(path, loadErr)
		return path, false, nil
	}
	d.scopeConfigErrReported.Delete(path)
	if cfg != nil && cfg.Scope != nil && cfg.Scope.DefaultGlobal {
		return "", true, nil
	}
	return path, false, nil
}

// reportScopeConfigError records, once per distinct error, that path's
// .agnt.kdl failed to load while resolving scope.default-global. Scope is
// resolved on every scoped query (a monitor polls), so an unconditional entry
// would flood the shared 100-entry startup log and evict real errors.
func (d *Daemon) reportScopeConfigError(path string, loadErr error) {
	msg := fmt.Sprintf("failed to load .agnt.kdl from %s: %v; scope.default-global falls back to false (queries stay scoped to this project) until the file parses", path, loadErr)
	if prev, loaded := d.scopeConfigErrReported.Swap(path, msg); loaded && prev == msg {
		return
	}
	d.startupLog(path).Warn("", "config_error", msg)
}

// resolveScope is the scoped-token form of resolveProjectScope. It is the
// single bridge between the legacy (path, global) resolution chain and the
// scope.Scope token consumed by delivery paths (proxy lookups, overlay
// broadcasts). A session-less, non-global call fails loud exactly as
// resolveProjectScope does, so callers cannot accidentally fall through to a
// global. An explicit global flag becomes an audited Unscoped scope.
func (d *Daemon) resolveScope(filter protocol.DirectoryFilter, connSessionCode string) (scope.Scope, error) {
	path, global, err := d.resolveProjectScope(filter, connSessionCode)
	if err != nil {
		return scope.Scope{}, err
	}
	if global {
		return scope.Unscoped("explicit global flag on hub query"), nil
	}
	return scope.Project(path), nil
}

// RogueProcessInfo contains information about a detected rogue process.
type RogueProcessInfo struct {
	Port       int   // The port being used
	PIDs       []int // PIDs of processes using the port
	IsManaged  bool  // Whether any of the PIDs are managed by agnt
	HasWarning bool  // Whether to show warning
}

// detectRogueProcess checks if there's an unmanaged process using the port
// associated with a stopped/failed process. Returns info about the rogue process.

func (d *Daemon) detectRogueProcess(ctx context.Context, proc *goprocess.ManagedProcess) *RogueProcessInfo {
	// Only check stopped/failed processes
	state := proc.State()
	if state != goprocess.StateStopped && state != goprocess.StateFailed {
		return nil
	}

	// Try to determine the expected port
	port := d.getExpectedPortForProcess(proc)
	if port <= 0 {
		return nil
	}

	// Check if port is in use
	pids := config.FindPIDsByPort(ctx, port)
	if len(pids) == 0 {
		return nil
	}

	// Check if any of these PIDs are managed by agnt
	isManaged := false
	for _, pid := range pids {
		if d.hub.ProcessManager().IsManagedPID(pid) {
			isManaged = true
			break
		}
	}

	// If port is in use by unmanaged process, return warning info
	if !isManaged {
		return &RogueProcessInfo{
			Port:       port,
			PIDs:       pids,
			IsManaged:  false,
			HasWarning: true,
		}
	}

	return nil
}

// getExpectedPortForProcess extracts the expected port for a process.
// Checks URLs from URL tracker, then falls back to command-line parsing.

func (d *Daemon) getExpectedPortForProcess(proc *goprocess.ManagedProcess) int {
	// First, check URLs from URL tracker
	urls := d.urlTracker.GetURLs(proc.ID)
	for _, urlStr := range urls {
		if port := extractPortFromURL(urlStr); port > 0 {
			return port
		}
	}

	// Fall back to command-line parsing
	return extractPortFromCommand(proc.Command, proc.Args)
}

// localhostPortREs match localhost-style URLs with an explicit port. Compiled
// once at package init rather than per extractPortFromURL call.
var localhostPortREs = []*regexp.Regexp{
	regexp.MustCompile(`localhost:(\d+)`),
	regexp.MustCompile(`127\.0\.0\.1:(\d+)`),
	regexp.MustCompile(`0\.0\.0\.0:(\d+)`),
	regexp.MustCompile(`\[::1\]:(\d+)`),
}

// extractPortFromURL extracts a port number from a URL string.

func extractPortFromURL(urlStr string) int {
	for _, re := range localhostPortREs {
		if matches := re.FindStringSubmatch(urlStr); len(matches) > 1 {
			if port, err := strconv.Atoi(matches[1]); err == nil && port > 0 && port < 65536 {
				return port
			}
		}
	}
	return 0
}

// registerAgntCommands registers agnt-specific commands with the Hub.
// This enables Hub's command dispatch to route these commands to the daemon's handlers.
// Note: Registering a command that Hub already registered will override Hub's handler.

func formatDuration(d time.Duration) string {
	return health.FormatDuration(d)
}

// hubHandleDetect handles the DETECT command.
func (d *Daemon) hubHandleDetect(ctx context.Context, conn *hubpkg.Connection, cmd *hubproto.Command) error {
	// The directory is a filesystem path, carried in the JSON data frame. A
	// malformed frame must not fall through to "." — that silently detects
	// whatever project the daemon's own cwd happens to sit in.
	meta, err := unmarshalCommand[struct {
		Directory string `json:"directory"`
	}](cmd)
	if err != nil {
		return conn.WriteErr(hubproto.ErrInvalidArgs, fmt.Sprintf("invalid DETECT payload: %v", err))
	}
	path := meta.Directory
	if path == "" {
		path = "."
	}

	proj, err := project.Detect(path)
	if err != nil {
		return conn.WriteErr(hubproto.ErrInternal, err.Error())
	}

	resp := map[string]interface{}{
		"type":            proj.Type,
		"path":            proj.Path,
		"package_manager": proj.PackageManager,
		"scripts":         project.GetCommandNames(proj),
	}

	data, err := json.Marshal(resp)
	if err != nil {
		return conn.WriteErr(hubproto.ErrInternal, err.Error())
	}

	return conn.WriteJSON(data)
}

// wireProxyLogger connects a proxy's traffic logger to the alert hub
// so that log entries are broadcast to active stream sinks.
//
// The TrafficLogger ring buffer always receives the entry first (the
// ring write happens upstream in TrafficLogger.LogEntry, before the
// SetOnLogEntry callback runs), so `proxylog query` continues to surface
// suppressed entries on demand.
//
// Suppression contract: when the proxy is linked to a process that is in
// a transient/unhealthy state (Starting, Stopping, Failed, or within the
// 5s grace window after returning to Running), the gate drops the
// broadcast to the alert hub. See proxyBroadcastGate for the gate logic
// and internal/daemon/health_tracker.go for the full state matrix.
//
// Transport-signal contract: in addition to process-state suppression,
// the gate watches for transport-error bursts (refused/EOF/dial timeout)
// and HTTP 2xx/3xx recoveries. A burst flips the proxy into synthetic
// outage and held entries collect in the health.HoldBuffer. A recovery signal
// drains the buffer — cascade entries are dropped, real errors emitted.
// See internal/daemon/hold_buffer.go and the OutageHold config block.
func (d *Daemon) wireProxyLogger(server *proxy.ProxyServer) {
	// Every daemon proxy-creation path funnels through here, so this is the
	// single chokepoint applying project-level .agnt.kdl settings that live
	// outside the per-proxy block (currently: auth-breakout, dev-oidc,
	// secret sink), and the project-bound backend of the browser
	// session/store API.
	d.applyProjectProxySettings(server)
	d.wireSecretSink(server)
	d.wireSessionClient(server)
	d.announceRecordPasswords(server)
	if d.eventHub == nil {
		return
	}
	proxyID := server.ID
	projectPath := normalizePath(server.Path)
	owner, _ := d.incidentProxyOwner.Load(proxyID)
	lifetimeOwner, _ := owner.(*health.ResourceOwner)
	d.eventHub.RegisterProxyPath(proxyID, server.Path)
	server.Logger().SetOnLogEntry(func(entry proxy.LogEntry) {
		d.mem.NoteActivity()
		// A browser error/log from the security audit's in-page frame is the
		// audit's own doing: it stays in the traffic log (written before this
		// callback) and reaches no stream sink, incident or detector.
		if isSecurityProbeFrame(entry) {
			return
		}
		// Feed transport signals to the tracker before gating so the
		// classifier sees recovery signals immediately.
		d.feedTransportSignals(proxyID, entry)

		decision := d.proxyBroadcastDecision(proxyID, entry)
		switch decision {
		case gateAccept:
			d.fireGatedFanOutForOwner(entry, proxyID, 1, lifetimeOwner)
		case gateHold:
			// Resolved per entry: the project's buffer appears, or is
			// replaced, when its alerts config is applied.
			hb := d.holdBufferForProject(projectPath)
			if hb == nil {
				return
			}
			fp := health.FingerprintForEntry(entry)
			cascade := classifyCascade(entry, hb)
			hb.HoldForOwner(entry, proxyID, fp, cascade, lifetimeOwner)
		case gateDrop:
			// Drop without emission — used for diagnostic suppression
			// markers we never want to re-emit.
		}
	})
}

// registerIncidentProxyOwner records the exact session captured when a proxy
// is created. LoadOrStore makes ownership immutable for the resource lifetime.
func (d *Daemon) registerIncidentProxyOwner(proxyID, sessionCode string) {
	if proxyID == "" || sessionCode == "" {
		return
	}
	d.incidentProxyOwner.LoadOrStore(proxyID, &health.ResourceOwner{SessionCode: sessionCode})
}

// registerIncidentProxyResourceOwner transfers the process lifetime's exact
// typed owner to a proxy created on that process's behalf. Keeping the same
// pointer is required by stampIncidentOwner's lifetime identity check.
func (d *Daemon) registerIncidentProxyResourceOwner(proxyID string, owner *health.ResourceOwner) {
	if proxyID == "" || owner == nil || owner.SessionCode == "" {
		return
	}
	d.incidentProxyOwner.LoadOrStore(proxyID, owner)
}

func (d *Daemon) registerIncidentProcessOwner(processID, sessionCode string) {
	if processID != "" && sessionCode != "" {
		d.incidentProcessOwner.LoadOrStore(processID, &health.ResourceOwner{SessionCode: sessionCode})
	}
}

// retireIncidentProxyOwner ends the ownership binding with the proxy lifetime.
// A later proxy reusing the same ID must be able to establish a fresh owner.
// retireIncidentProxyOwner drops all per-proxy tracking: the incident owner
// stamp and the event-hub path mapping. Both are keyed by proxyID and die
// with the proxy, so they are retired together at every proxy-stop site.
func (d *Daemon) retireIncidentProxyOwner(proxyID string) {
	d.proxyConfigs.Delete(proxyID)
	d.untrackScriptProxy(proxyID)
	d.incidentProxyOwner.Delete(proxyID)
	if d.eventHub != nil {
		d.eventHub.UnregisterProxyPath(proxyID)
	}
}

func (d *Daemon) retireIncidentProcessOwner(processID string) {
	d.incidentProcessOwner.Delete(processID)
}

// stampIncidentOwner stamps exact resource ownership and fails closed when it
// was not captured at creation time.
func (d *Daemon) stampIncidentOwner(ev *incident.IncidentEvent, owners *sync.Map, resourceID string, captured *health.ResourceOwner) bool {
	if ev == nil {
		return false
	}
	if ev.Ctx.SessionID != "" {
		return true
	}
	owner, ok := owners.Load(resourceID)
	if !ok || captured == nil || owner != captured {
		return false
	}
	ev.Ctx.SessionID = captured.SessionCode
	return true
}

// applyProjectProxySettings loads the project's .agnt.kdl once and installs
// its top-level proxy settings (auth-breakout, dev-oidc) on a new proxy. A
// load failure is reported on the proxy's log by applyDevOIDC.
func (d *Daemon) applyProjectProxySettings(server *proxy.ProxyServer) {
	if server == nil || server.Path == "" {
		return
	}
	cfg, err := config.LoadAgntConfig(server.Path)
	d.applyDevOIDC(server, cfg, err)
	if err == nil {
		d.applyAuthBreakout(server, cfg)
	}
	if o := d.outboxFor(server.Path); o != nil {
		server.SetOutbox(o.box, o.notifications)
	}
	if m := d.mocksFor(server.Path); m != nil {
		server.SetMocks(m)
	}
	d.mountDesignLibrary(server)
}

// applyAuthBreakout installs the project's auth-breakout rules (top-level
// .agnt.kdl block) on a freshly created proxy.
func (d *Daemon) applyAuthBreakout(server *proxy.ProxyServer, cfg *config.AgntConfig) {
	if cfg == nil {
		return
	}
	ab := cfg.AuthBreakout
	if !ab.IsEnabled() {
		return
	}
	server.SetAuthBreakout(&proxy.AuthBreakout{
		Mode:     ab.GetMode(),
		Patterns: ab.GetPatterns(),
	})
	debug.Log("daemon", "auth breakout enabled for proxy %s (mode=%s, %d patterns)", server.ID, ab.GetMode(), len(ab.GetPatterns()))
}

// announceRecordPasswords records, once per proxy start, that the proxy's
// record-passwords opt-in is on, so recording passwords is never silently
// enabled. It goes to the project's startup log, where config warnings go.
func (d *Daemon) announceRecordPasswords(server *proxy.ProxyServer) {
	if !server.RecordPasswords() {
		return
	}
	d.startupLog(server.Path).Warn("", "record_passwords_on", fmt.Sprintf(
		"proxy %s: record-passwords is on: what is typed into password fields of its pages is recorded in interactions "+
			"(from trusted connections only, and not while a public URL is bound). Meant for test accounts.", server.ID))
}

// feedTransportSignals inspects the entry for transport-error or
// recovery signals and updates the health.HealthTracker accordingly. Diagnostic
// entries categorised "transport" trigger an err record; HTTP responses
// with status <500 (non-error) trigger a recovery signal (proof the
// upstream is reachable).
func (d *Daemon) feedTransportSignals(proxyID string, entry proxy.LogEntry) {
	if d.healthTracker == nil {
		return
	}
	now := time.Now()
	switch entry.Type {
	case proxy.LogTypeDiagnostic:
		if entry.Diagnostic == nil {
			return
		}
		if entry.Diagnostic.Category == "transport" || isTransportEvent(entry.Diagnostic.Event) {
			d.healthTracker.RecordTransportError(proxyID, now)
		}
	case proxy.LogTypeHTTP:
		if entry.HTTP == nil {
			return
		}
		// Anything below 500 is "upstream answered" — counts as recovery.
		// 5xx is server-error, not connection failure, so it doesn't
		// signal connection health either way.
		if entry.HTTP.StatusCode > 0 && entry.HTTP.StatusCode < 500 {
			d.healthTracker.RecordRecoverySignal(proxyID, now)
		}
	}
}

// classifyCascade reports whether the entry should be treated as a
// transport-cascade message that the buffer drops on recovery. Transport
// diagnostics and matching browser-JS errors qualify; HTTP entries do
// not (5xx that arrives during outage is upstream signal worth keeping).
// The JS cascade patterns are those of hb, the buffer the entry goes to.
func classifyCascade(entry proxy.LogEntry, hb *health.HoldBuffer) bool {
	switch entry.Type {
	case proxy.LogTypeDiagnostic:
		return true
	case proxy.LogTypeError:
		if entry.Error == nil || hb == nil {
			return false
		}
		return hb.MatchesJSCascade(entry.Error.Message + " " + entry.Error.Stack)
	default:
		return false
	}
}

// isChaosFeedback reports a custom log the content frame sent because the
// page showed error feedback after a chaos-injected failure. The marker is a
// top-level frame field; __devtool.log nests its data, so an app's own log
// call does not set it.
func isChaosFeedback(c *proxy.CustomLog) bool {
	if c == nil {
		return false
	}
	on, _ := c.Data["chaos_feedback"].(bool)
	return on
}

// isSecurityProbeFrame reports a browser error or custom log the proxy marked
// as raised in the security audit's in-page frame (trusted connection, open
// window's nonce; see proxy.wsConnState.probeFrame).
func isSecurityProbeFrame(entry proxy.LogEntry) bool {
	switch entry.Type {
	case proxy.LogTypeError:
		return entry.Error != nil && entry.Error.SecurityProbe
	case proxy.LogTypeCustom:
		return entry.Custom != nil && entry.Custom.SecurityProbe
	}
	return false
}

func ownerAsIncidentResource(owner any) *health.ResourceOwner {
	result, _ := owner.(*health.ResourceOwner)
	return result
}

// fireGatedFanOutForOwner delivers an entry to all consumers after the gate
// (or hold-buffer emit) has approved it: EventHub stream sinks AND the
// incident bus. Used both for the immediate-pass path and as the
// health.HoldBuffer emit callback. mergedCount > 1 indicates the entry coalesced
// during the hold window; today the count is informational only — sinks
// see the original entry — but a future pass can synthesise a count
// prefix on the summary.
func (d *Daemon) fireGatedFanOutForOwner(entry proxy.LogEntry, proxyID string, _ int, owner *health.ResourceOwner) {
	if d.eventHub != nil {
		d.eventHub.BroadcastLogEntry(entry, proxyID)
	}
	d.fireToIncidentBusForOwner(entry, proxyID, owner)
}

// fireHoldEmitForOwner is the health.HoldBuffer emit callback. Same fan-out
// as direct gate-accept but with the merged-count signal preserved for
// telemetry.
func (d *Daemon) fireHoldEmitForOwner(entry proxy.LogEntry, proxyID string, mergedCount int, owner *health.ResourceOwner) {
	d.fireGatedFanOutForOwner(entry, proxyID, mergedCount, owner)
}

// fireToIncidentBus runs the right adapter for entry's type and publishes
// the result on the daemon's incident bus. This is the first production
// wire of the incident adapter layer (see Phase A migration in
// event_hub.go). For sessions without a registered pipeline the bus is a
// no-op, so this remains safe to call unconditionally.
func (d *Daemon) fireToIncidentBus(entry proxy.LogEntry, proxyID string) {
	owner, _ := d.incidentProxyOwner.Load(proxyID)
	d.fireToIncidentBusForOwner(entry, proxyID, ownerAsIncidentResource(owner))
}

func (d *Daemon) fireToIncidentBusForOwner(entry proxy.LogEntry, proxyID string, owner *health.ResourceOwner) {
	if d.incidentBus == nil {
		return
	}
	// The security audit's in-page frame: never an incident, and never "the
	// app handled a fault" for the swallow detector.
	if isSecurityProbeFrame(entry) {
		return
	}

	// Feed the swallowed-error heuristic before any suppression: a watched
	// injected fault must be recorded as pending even though it is kept out of
	// the inbox, and an app-side error clears recent pending faults. A fault is
	// "watched" only when the proxy's runtime swallow-detect panel toggle was
	// on at injection (stamped ChaosSwallowWatch); otherwise nothing is
	// recorded and the lazy sweeper never starts.
	//
	// Every injected error fault (watched or not) is also noted for
	// correlation: an app error right after one that evidently reports the
	// injected failure (incident.ReportsInjectedFault) — what a fixed error
	// path does — is re-filed as chaos_reported_error (info) instead of a new
	// browser_js error, so a correct fix for a swallowed error never reads as
	// a fresh defect. An uncaught crash in the window stays browser_js.
	var answered incident.InjectedFault
	var reportsChaos bool
	if d.swallowDetector != nil {
		switch entry.Type {
		case proxy.LogTypeHTTP:
			// A fault on the security audit's own labelled request is the
			// audit's evidence, not app behaviour: never a pending fault and
			// never a correlation anchor for a later app error.
			probe := entry.HTTP != nil && entry.HTTP.SecurityProbe
			if !probe && entry.HTTP != nil && entry.HTTP.Chaos && entry.HTTP.StatusCode >= 400 {
				d.swallowDetector.RecordInjected(proxyID, entry.HTTP.URL, entry.HTTP.StatusCode, time.Now())
			}
			if !probe && entry.HTTP != nil && entry.HTTP.ChaosSwallowWatch && entry.HTTP.StatusCode >= 400 {
				d.swallowDetector.RecordFault(proxyID, entry.HTTP.URL, entry.HTTP.StatusCode, time.Now())
				d.startSwallowSweeperOnce()
			}
		case proxy.LogTypeError:
			// Only an error the app itself is known to have raised clears a
			// pending fault. One reported by an untrusted connection is that
			// sender's claim: counting it would let a tunnel visitor mask a
			// swallowed fault by sending an error frame (and re-file a real
			// error as expected).
			if !entry.Untrusted && (entry.Error == nil || !entry.Error.Untrusted) {
				answered, reportsChaos = d.swallowDetector.RecordAppError(proxyID, time.Now())
			}
		case proxy.LogTypeCustom:
			// The content frame saw the page show an error on screen after
			// an injected failure (api-tracker.js chaos_feedback): an app
			// that reports errors in the DOM and logs nothing has handled
			// the fault. Only from a trusted connection, as above. It is
			// not an app error, so nothing is re-filed.
			if !entry.Untrusted && isChaosFeedback(entry.Custom) {
				d.swallowDetector.RecordAppError(proxyID, time.Now())
			}
		}
	}

	switch entry.Type {
	case proxy.LogTypeDiagnostic:
		if entry.Diagnostic == nil {
			return
		}
		if ev, ok := incident.FromProxyDiagnostic(*entry.Diagnostic, proxyID); ok {
			if d.stampIncidentOwner(&ev, &d.incidentProxyOwner, proxyID, owner) {
				d.incidentBus.Publish(ev)
			}
		}
	case proxy.LogTypeHTTP:
		if entry.HTTP == nil {
			return
		}
		// Chaos-injected faults are synthetic: they stay in the traffic log
		// (proxylog query surfaces them) and feed the swallow detector above,
		// but never enter the agent incident inbox — an injected 500 is not a
		// real backend error to chase.
		if entry.HTTP.Chaos {
			return
		}
		// The security probe's own requests: their answers are on its report.
		if entry.HTTP.SecurityProbe {
			return
		}
		// A dev server's clean answer for a source a build failure named is
		// that failure's retirement evidence (build_fail_cards.go).
		d.noteDevServerResponse(proxyID, entry.HTTP)
		// As for browser errors below: either placement of the trust marker
		// must reach the adapter.
		he := *entry.HTTP
		he.Untrusted = he.Untrusted || entry.Untrusted
		if ev, ok := incident.FromHTTPEntry(he, proxyID); ok {
			if d.stampIncidentOwner(&ev, &d.incidentProxyOwner, proxyID, owner) {
				d.incidentBus.Publish(ev)
			}
		}
	case proxy.LogTypeError:
		if entry.Error == nil {
			return
		}
		// The entry's trust marker decides, whichever of the envelope or the
		// payload carries it: an untrusted report must reach the adapter
		// marked, or it would be ingested as the page's own error.
		fe := *entry.Error
		fe.Untrusted = fe.Untrusted || entry.Untrusted
		ev := incident.FromFrontendError(fe, proxyID, entry.FrameID)
		// Only an error that evidently reports the injected fault is
		// re-filed: an uncaught crash right after one is the defect chaos
		// testing exists to find and stays browser_js.
		if reportsChaos && !fe.Untrusted && incident.ReportsInjectedFault(fe, answered) {
			ev = incident.ChaosReported(ev, answered)
		}
		if d.stampIncidentOwner(&ev, &d.incidentProxyOwner, proxyID, owner) {
			d.incidentBus.Publish(ev)
		}
	case proxy.LogTypeCustom:
		// A visitor's page is not the developer's: its render storm stays in
		// the traffic log, like an untrusted caller's 4xx.
		if entry.Custom == nil || entry.Untrusted {
			return
		}
		if ev, ok := incident.FromRenderStorm(*entry.Custom, proxyID, entry.FrameID); ok {
			if d.stampIncidentOwner(&ev, &d.incidentProxyOwner, proxyID, owner) {
				d.incidentBus.Publish(ev)
			}
		}
	}
}

// isTransportEvent mirrors the transport-event classification used by
// internal/incident/adapter_diag.go so the gate and adapter agree.
func isTransportEvent(event string) bool {
	switch strings.ToLower(event) {
	case "refused", "timeout", "error", "dial", "tls", "io_error", "net_error":
		return true
	}
	return false
}

// gateDecision is the tri-state output of the broadcast gate.
type gateDecision int

const (
	// gateAccept allows the entry to flow to all consumers immediately.
	gateAccept gateDecision = iota
	// gateHold queues the entry into the health.HoldBuffer; emission is
	// deferred until the hold window expires or the proxy recovers.
	gateHold
	// gateDrop discards the entry without emission. Used only for
	// diagnostic suppression markers that have already been delivered
	// once and should not be re-emitted.
	gateDrop
)

// proxyBroadcastGate is preserved as a thin wrapper over
// proxyBroadcastDecision for legacy callers. true == accept, false ==
// drop-or-hold (the wrapper collapses both into "do not call
// BroadcastLogEntry directly"). New code should use the tri-state
// proxyBroadcastDecision.
func (d *Daemon) proxyBroadcastGate(proxyID string, entry proxy.LogEntry) bool {
	return d.proxyBroadcastDecision(proxyID, entry) == gateAccept
}

// proxyBroadcastDecision returns the gate decision for entry on proxyID:
// accept (forward immediately), hold (queue into health.HoldBuffer), or drop
// (discard).
//
// Diagnostic entries always accept — they are how the daemon
// communicates suppression state to the agent.
//
// For non-diagnostic entries:
//   - The health.HealthTracker is invoked for its side-effect (edge detection,
//     marker emission) regardless of the result.
//   - The health.OutageClassifier's tri-state health.SuppressionMode now considers BOTH
//     the linked process state (existing behaviour) AND the proxy's
//     synthetic transport-outage flag (new behaviour). When the proxy is
//     in transport outage but the process is healthy, health.ModeFull applies.
//   - health.ModeFull → hold. health.ModeDiagnosticOnly → hold for error-class entries,
//     accept for the rest. health.ModeOff → accept.
//
// The hold buffer (health.NewHoldBuffer) drives final disposition: held entries
// either replay on window expiry or drop on recovery.
func (d *Daemon) proxyBroadcastDecision(proxyID string, entry proxy.LogEntry) gateDecision {
	if entry.Type == proxy.LogTypeDiagnostic {
		return gateAccept
	}
	linkedProcessID := d.linkedScriptForProxy(proxyID)
	if linkedProcessID != "" {
		// Drive process-edge detection bookkeeping for the classifier.
		_ = d.healthTracker.IsInSuppressionWindow(proxyID, linkedProcessID)
	}

	mode := d.outageClassifier.SuppressionModeProxy(proxyID, linkedProcessID)
	switch mode {
	case health.ModeFull:
		return gateHold
	case health.ModeDiagnosticOnly:
		if isErrorClassEntry(entry) {
			return gateHold
		}
		return gateAccept
	case health.ModeOff:
		fallthrough
	default:
		// Just past the grace window — emit the close marker now
		// (idempotent) so the agent sees suppression end at the same
		// instant errors actually start flowing again.
		if linkedProcessID != "" {
			d.healthTracker.MaybeCloseGraceWindow(proxyID, linkedProcessID)
		}
		return gateAccept
	}
}

// isErrorClassEntry reports whether a proxy log entry is "error class"
// for the purposes of health.ModeDiagnosticOnly suppression. Frontend errors,
// HTTP 5xx responses, and explicit error-level diagnostics all qualify.
// Diagnostics are handled before this gate function runs, so callers
// only see non-diagnostic types here.
func isErrorClassEntry(entry proxy.LogEntry) bool {
	switch entry.Type {
	case proxy.LogTypeError:
		return true
	case proxy.LogTypeHTTP:
		if entry.HTTP != nil && entry.HTTP.StatusCode >= 500 {
			return true
		}
		return false
	default:
		return false
	}
}
