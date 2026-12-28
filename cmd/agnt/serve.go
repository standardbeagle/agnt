package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/standardbeagle/agnt/internal/brand"
	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/debug"

	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/license"
	"github.com/standardbeagle/agnt/internal/selflog"
	"github.com/standardbeagle/agnt/internal/snapshot"
	"github.com/standardbeagle/agnt/internal/tools"

	"github.com/spf13/cobra"
	"github.com/standardbeagle/go-sdk/mcp"
)

var serveCmd = &cobra.Command{
	Use:   "serve",
	Short: "Run as shared server",
	Long: `Run as a shared server that syncronizes processes and proxies across clients.

Uses a background daemon for persistent state across connections.`,
	Run: runServe,
}

var mcpCmd = &cobra.Command{
	Use:   "mcp",
	Short: "Run as MCP server",
	Long: `Run as an MCP (Model Context Protocol) server for AI coding assistants.

This is the primary mode for integration with Claude Code, Claude Desktop, and other MCP clients.
Uses a background daemon for persistent state across connections.`,
	Run: runMCP,
}

var (
	mcpNoAttach bool
)

func init() {
	mcpCmd.Flags().BoolVar(&mcpNoAttach, "no-attach", false, "Don't auto-attach to existing session (operate globally)")
}

func runServe(cmd *cobra.Command, args []string) {
	socketPath, _ := cmd.Flags().GetString("socket")
	if socketPath == "" {
		socketPath = daemonclient.DefaultSocketPath()
	}

	runDaemonClient(socketPath)
}

func runMCP(cmd *cobra.Command, args []string) {
	socketPath, _ := cmd.Flags().GetString("socket")
	if socketPath == "" {
		socketPath = daemonclient.DefaultSocketPath()
	}

	runDaemonClient(socketPath, mcpNoAttach)
}

func newMCPServer(dt *tools.DaemonTools, channel *config.ChannelConfig, initialized func(context.Context, *mcp.InitializedRequest)) *mcp.Server {
	serverOpts := &mcp.ServerOptions{
		HasTools:           true,
		InitializedHandler: initialized,
		Instructions: `Development tool server for project detection, process management, and reverse proxy with traffic logging.

Uses a background daemon for persistent state across connections:
- Processes and proxies survive client disconnections
- State is shared across multiple MCP clients
- Auto-starts daemon if not running

Available tools:
- detect: Detect project type and available scripts
- run: Run scripts or raw commands (background/foreground modes)
- proc: Manage processes (status, output, find, stop, restart, list, run, run_group, wait, snapshot, cleanup_port, ...)
- proxy: Reverse proxy with traffic logging and JS instrumentation (start, exec, navigate, resize, toast, chaos, ...)
- proxylog: Query proxy traffic logs
- tunnel: Expose a proxy through cloudflare/ngrok/tailscale
- outbox: Read the email and notifications the app sent (caught by agnt, not delivered)
- mocks: Stand-ins for Stripe, PayPal, email and SMS services, and failure playbooks (running a playbook is Pro)
- crawl: Check crawl safety for free or verify mock wiring with GET canaries (Pro)
- design_library: Crawl the app into a design library of its colours, text styles, spacing and components, find off-system values, export DESIGN.md (Pro)
- currentpage: Inspect the current page (framework triage, layout diagnosis, sessions)
- get_incidents: The error/incident surface across processes and proxies — pull this when pinged
- error_queue: Queue an external (CI/deploy) failure so it appears in get_incidents
- diagnose: Dead-click triage or composite layout diagnosis in one call
- verify_change: Recheck the session's recorded findings after a change
- release_qa: Release gate — verify the changed flow, then one broad audit
- responsive_audit: Responsive design audits across multiple viewport sizes
- api_audit: API efficiency audit (waterfall, N+1, duplicate, chatty-load)
- loading_audit: Loading-UX audit (spinner cascade, fragmentation)
- security_audit: Security baseline (page + API, cross-linked); active API probe is a separate opt-in
- snapshot: Visual regression testing (baseline/compare screenshots)
- browser: Launch and manage a real browser against a URL or proxy
- automation: Headless browser sessions (screenshot, navigate, evaluate)
- replaytest: Record and replay deterministic browser replay-tests (Pro)
- flow: Record a multi-page flow; find duplicate, N+1 and computable API calls and React render storms (Pro)
- inventory: Audit every font, button and colour an app uses, only when the user asks (Pro)
- walkthrough: Live in-browser walkthrough step list
- board: Wireframe and hi-fi design boards in .agnt/designs (list/templates/create/validate/export/open); only when the user asks for one
- figma_export: Send a browser snapshot to Figma through your Figma MCP connection, only on request
- publish: Public walkthrough shares (create/status/list/revoke/rotate/feedback)
- demo: Narrated demo-video authoring (repo-checkout capability)
- devauth: Dev OIDC personas
- session: List agent sessions and send or schedule messages to them
- store: Scoped key/value store
- watch: Get the agnt monitor command for streaming events
- channel_reply: Message the developer's browser overlay (channel mode only)
- daemon: Manage the background daemon service`,
	}

	server := mcp.NewServer(
		&mcp.Implementation{
			Name:    appName,
			Version: appVersion,
			Icons:   []mcp.Icon{{Source: brand.FaviconDataURI, MIMEType: "image/svg+xml", Sizes: []string{"any"}}},
		},
		tools.ChannelServerOptions(serverOpts, channel),
	)

	// Register daemon-aware tools
	tools.RegisterDaemonTools(server, dt)
	tools.RegisterDaemonManagementTool(server, dt)
	tools.RegisterTunnelTool(server, dt)
	tools.RegisterOutboxTool(server, dt)
	tools.RegisterDevAuthTool(server, dt)
	tools.RegisterBrowserTool(server, dt)
	tools.RegisterAutomationTool(server, dt)
	tools.RegisterResponsiveAuditTool(server, dt)
	tools.RegisterDiagnoseTool(server, dt)
	tools.RegisterAPIAuditTool(server, dt)
	tools.RegisterLoadingAuditTool(server, dt)
	tools.RegisterSecurityAuditTool(server, dt)
	tools.RegisterGetIncidentsTool(server, dt)
	tools.RegisterVerifyChangeTool(server, dt)
	tools.RegisterReleaseQATool(server, dt)

	// Register the replaytest tool (Pro: advanced_testing). The license manager
	// validates the installed license once at load.
	licMgr := license.NewManager()
	// Best-effort: a missing/invalid license is the normal free-tier state, so
	// the tool still registers (gated at call time). Record why for diagnosis.
	if err := licMgr.Load(); err != nil {
		debug.Log("license", "license load failed, continuing on free tier: %v", err)
	}
	tools.RegisterReplaytestTool(server, licMgr, dt.ReplaytestLogClient)
	tools.RegisterMocksTool(server, licMgr, dt)
	tools.RegisterCrawlTool(server, licMgr, dt)
	tools.RegisterDesignLibraryTool(server, licMgr, dt)
	// flow (Pro: whole_site) — multi-page flow recording and API-waste report.
	tools.RegisterFlowTool(server, licMgr, dt.FlowClient)
	// inventory (Pro: whole_site) — fonts, styles and colours of the whole app.
	tools.RegisterInventoryTool(server, licMgr, dt.InventoryClient)

	// Register channel_reply tool when channel mode is enabled and reply-tool is on.
	if channel.IsEnabled() && channel.ReplyToolEnabled() {
		tools.RegisterChannelReplyTool(server, dt)
	}

	// Register snapshot tools (visual regression testing)
	snapshotManager, err := snapshot.NewManager("", 0.01) // Default path and 1% threshold
	if err != nil {
		log.Printf("Warning: Failed to initialize snapshot manager: %v", err)
	} else {
		tools.RegisterSnapshotTools(server, snapshotManager, dt)
	}

	// Register walkthrough tool (live-demo step list; daemon mode only).
	tools.RegisterWalkthroughTool(server, dt)

	// Register board tool (wireframe / hi-fi boards in .agnt/designs).
	tools.RegisterBoardTool(server, dt)
	tools.RegisterFigmaExportTool(server)
	return server
}

// runDaemonClient runs the MCP server that communicates with the daemon.
func runDaemonClient(socketPath string, noAttach ...bool) {
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer cancel()

	daemonCfg := daemonclient.AutoStartConfig{
		SocketPath:    socketPath,
		StartTimeout:  5 * time.Second,
		RetryInterval: 100 * time.Millisecond,
		MaxRetries:    50,
	}

	dt := tools.NewDaemonTools(daemonCfg, appVersion)
	defer dt.Close()
	if len(noAttach) > 0 && noAttach[0] {
		dt.SetNoAutoAttach(true)
	}

	// Always trigger autostart on MCP initialized. In agnt run mode,
	// SESSION REGISTER drives autostart; StartScriptExplicit skips scripts
	// already in Running/Starting state, so both paths are safe to coexist.
	agntCfg := loadMCPConfig(".", os.Stderr)
	server := newMCPServer(dt, agntCfg.Channel, mcpAutostartHandler(dt.RunAutostart))

	// Resolve working directory once — used for digest/channel sink scoping and
	// session registration so all three operate on the same project path.
	cwd, cwdErr := os.Getwd()
	if cwdErr != nil {
		cwd = "."
	}

	// Subscribe an always-on incident-digest sink so the unified inbox's
	// periodic digest reaches the agent via MCP Log notifications, independent
	// of channel mode. Rides the STREAM-EVENTS transport, scoped to this
	// project so another project's digests never reach this agent. With channel
	// mode on the digest is delivered as a channel event instead of a log
	// notification — one transport per digest, never both.
	digestCancel := dt.StartIncidentDigestSink(server, cwd, agntCfg.Channel)
	defer digestCancel()

	// A proxy this server started that does not come back after a daemon
	// restart is told to the agent as it is found (and named again on the next
	// proxy result), not left for it to find at a dead address.
	dt.SetLossNotifier(func(ctx context.Context, message string) {
		for session := range server.Sessions() {
			if err := session.Log(ctx, &mcp.LoggingMessageParams{Level: "warning", Logger: "agnt-proxies", Data: message}); err != nil {
				debug.Log("mcp", "lost-proxy notify failed: %v", err)
			}
		}
	})

	// When channel mode is active, subscribe a ChannelSink to the daemon's
	// event stream. Non-error events (panel messages, interactions, responsive
	// handoffs, custom logs) that pass type/severity filtering are forwarded as
	// notifications/claude/channel notifications to all connected MCP
	// sessions; errors arrive through the digest sink above. Project path scopes the subscription so two
	// simultaneous MCP clients don't receive each other's proxy events.
	channelCancel := dt.StartChannelSink(server, agntCfg.Channel, cwd)
	defer channelCancel()

	// Register a daemon session owned by this MCP process — in channel mode,
	// and whenever it does not run under `agnt run` (whose wrapper owns the
	// session). It is registered before server.Run, so before the autostart
	// the initialized handler triggers: what that autostart starts (scripts,
	// proxies, mocks) is retired by the last-session rule when this process
	// exits, or is killed and its connection drops. SessionPGID=0 because
	// there is no PTY child. Cleanup (unregister + heartbeat stop) runs when
	// the handle is closed.
	mcpSession := registerMCPSession(ctx, dt, agntCfg.Channel, cwd, os.Getenv)
	defer mcpSession.Close()

	// Handle context cancellation
	go func() {
		<-ctx.Done()
		debug.Log("mcp", "MCP client shutdown signal received")
	}()

	// Run server over stdio
	log.SetOutput(os.Stderr)
	debug.Log("mcp", "Starting %s v%s (daemon mode)", appName, appVersion)

	if err := server.Run(ctx, &mcp.StdioTransport{}); err != nil {
		// A closed stdio pipe surfaces as io.EOF / ErrConnectionClosed
		// ("server is closing: EOF"). This is the normal teardown path:
		// MCP clients such as Claude Code close stdin instead of sending
		// SIGINT/SIGTERM, so ctx is never cancelled. Treating that as a
		// fatal error made the client log "Server error" and exit non-zero,
		// which looks like a crash. Only a genuinely unexpected error is fatal.
		if ctx.Err() == nil && !isClientDisconnect(err) {
			// Persist the reason so it survives the process exit and surfaces
			// via `agnt hook log` and the overlay ⚠ notice on the next run.
			selflog.Record("mcp", "MCP server exited with error: %v", err)
			log.Fatalf("Server error: %v", err)
		}
		debug.Log("mcp", "MCP server stopped: %v", err)
	}

	debug.Log("mcp", "MCP client shutdown complete")
}

// isClientDisconnect reports whether err is the benign "the MCP client closed
// the stdio pipe" condition rather than a real server fault. Clients tear the
// server down by closing stdin (EOF) instead of signalling, so this must not be
// treated as fatal.
func isClientDisconnect(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, io.EOF) || errors.Is(err, mcp.ErrConnectionClosed) {
		return true
	}
	msg := err.Error()
	return strings.Contains(msg, "EOF") ||
		strings.Contains(msg, "connection closed") ||
		strings.Contains(msg, "server is closing") ||
		strings.Contains(msg, "file already closed")
}

// runAutostartFunc is the signature for triggering a non-interactive autostart.
type runAutostartFunc func(projectDir string) (map[string]interface{}, error)

// mcpAutostartHandler returns an InitializedHandler that triggers project
// autostart for the current working directory. Safe to run alongside agnt run:
// AutostartManager.GetOrCreate ensures at-most-one autostart per project.
//
// The autostart runs on its own goroutine and the handler returns immediately.
// This is load-bearing, not a latency optimisation: the MCP SDK dispatches
// notifications *synchronously* on the JSON-RPC handler queue (only calls get
// jsonrpc2.Async), so anything this handler blocks on blocks every subsequent
// request on the session — including tools/list, which needs no daemon at all.
// Autostart reaches the daemon and can legitimately take a long time (a
// depends-on wait is bounded only by the caller's context, per
// .claude/rules/daemon-lifecycle.md), so blocking here turns a slow project
// start into a permanently silent MCP server. Nothing consumes the result but
// the diagnostics below, so detaching loses nothing.
// loadMCPConfig loads .agnt.kdl from dir. A parse/read error falls back to the
// defaults, but never silently: it is reported on w and in the self-error log,
// since channel mode and other declared settings would otherwise just vanish.
func loadMCPConfig(dir string, w io.Writer) *config.AgntConfig {
	cfg, err := config.LoadAgntConfig(dir)
	if err != nil {
		fmt.Fprintf(w, "agnt: failed to load .agnt.kdl, using defaults: %v\n", err)
		selflog.Record("mcp", "failed to load .agnt.kdl, using defaults: %v", err)
		return config.DefaultAgntConfig()
	}
	return cfg
}

// registerMCPSession registers the session this MCP process owns, when it owns
// one (tools.MCPOwnsSession). nil when it does not, or registration failed.
func registerMCPSession(ctx context.Context, dt *tools.DaemonTools, cfg *config.ChannelConfig, cwd string, getenv func(string) string) *tools.ChannelSessionHandle {
	if !tools.MCPOwnsSession(cfg, getenv) {
		return nil
	}
	return dt.RegisterMCPSession(ctx, cwd)
}

func mcpAutostartHandler(runAutostart runAutostartFunc) func(context.Context, *mcp.InitializedRequest) {
	return func(ctx context.Context, req *mcp.InitializedRequest) {
		cwd, err := os.Getwd()
		if err != nil {
			fmt.Fprintf(os.Stderr, "[agnt] autostart: failed to get working directory: %v\n", err)
			return
		}

		go func() {
			done := make(chan struct{})
			defer close(done)
			// A stalled autostart used to be indistinguishable from a healthy
			// idle server: no output, no error, nothing to search for. Name it
			// out loud, and say explicitly that tools still work, so a slow
			// project start is not misread as the MCP server having died.
			go watchAutostartStall(os.Stderr, cwd, autostartStallNotice, done)

			result, err := runAutostart(cwd)
			if err != nil {
				// Persist as well as print: a stalled or failed autostart is
				// exactly the condition a developer goes looking for later,
				// and MCP clients routinely discard the server's stderr.
				selflog.Record("mcp", "autostart failed for %s: %v", cwd, err)
				fmt.Fprintf(os.Stderr, "[agnt] autostart failed for %s: %v\n", cwd, err)
				fmt.Fprintf(os.Stderr, "[agnt]   MCP tools are unaffected — the daemon is queried per call.\n")
				fmt.Fprintf(os.Stderr, "[agnt]   Diagnose with: agnt doctor   (details: agnt hook log)\n")
				return
			}

			// Standalone MCP can have no daemon session (and thus no inbox).
			if warning, ok := result["warning"].(string); ok {
				fmt.Fprintln(os.Stderr, "[agnt]", warning)
				if req != nil && req.Session != nil {
					_ = req.Session.Log(context.WithoutCancel(ctx), &mcp.LoggingMessageParams{Level: "warning", Data: warning})
				}
			}
			if scripts, ok := result["scripts"]; ok {
				fmt.Fprintf(os.Stderr, "[agnt] autostart completed: scripts=%v\n", scripts)
			}
		}()
	}
}

// autostartStallNotice is how long autostart may run before it is reported as
// still in flight. A project whose dev server takes longer than this to signal
// ready is normal (dotnet cold start, NuGet restore); a project that never
// signals is not, and the two are indistinguishable from the outside without a
// message. Long enough not to fire on an ordinary start, short enough to beat
// a developer's "is this thing hung?" instinct.
//
// watchAutostartStall takes the period as a parameter rather than reading this
// directly, so a test can assert the notice's shape in milliseconds without
// mutating package state that a still-running watcher may be reading.
const autostartStallNotice = 20 * time.Second

// watchAutostartStall reports an autostart that is still running when the
// notice window elapses, then repeats on the same period so an indefinite
// depends-on wait (bounded only by the daemon's context — see
// daemon.waitForSingleDependency) leaves a trail instead of silence. Returns as
// soon as done is closed.
// The writer is a parameter rather than a hardcoded os.Stderr so tests can
// capture the notice without swapping the process-global stderr, which would
// race every other parallel test in this package.
func watchAutostartStall(w io.Writer, projectDir string, every time.Duration, done <-chan struct{}) {
	ticker := time.NewTicker(every)
	defer ticker.Stop()

	waited := time.Duration(0)
	for {
		select {
		case <-done:
			return
		case <-ticker.C:
			waited += every
			msg := fmt.Sprintf("autostart still running after %s for %s", waited, projectDir)
			selflog.Record("mcp", "%s", msg)
			fmt.Fprintf(w, "[agnt] %s\n", msg)
			fmt.Fprintf(w, "[agnt]   MCP tools are NOT blocked by this — calls are served normally.\n")
			fmt.Fprintf(w, "[agnt]   Most likely a script's depends-on target has not signalled ready;\n")
			fmt.Fprintf(w, "[agnt]   that wait is unbounded unless the dependency declares timeout=N in .agnt.kdl.\n")
			fmt.Fprintf(w, "[agnt]   Inspect with: agnt doctor  |  agnt errors  |  proc list\n")
		}
	}
}

// channelAutostartHandler is kept for tests that reference it by name.
// New code should call mcpAutostartHandler directly.
func channelAutostartHandler(cfg *config.ChannelConfig, runAutostart runAutostartFunc) func(context.Context, *mcp.InitializedRequest) {
	if cfg == nil || !cfg.IsEnabled() {
		return nil
	}
	return mcpAutostartHandler(runAutostart)
}
