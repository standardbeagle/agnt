package daemon

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/daemon/health"
	"github.com/standardbeagle/agnt/internal/debug"
	"github.com/standardbeagle/agnt/internal/overlay"
	"github.com/standardbeagle/agnt/internal/platform"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/seams"
	"github.com/standardbeagle/go-cli-server/script"
)

// restoreProxies brings back every proxy the last daemon had running: a
// graceful stop and a crash both leave them in the state file. Each comes
// back on the port it had, since its clients hold that address. A restored
// proxy no session of its project claims is reaped later (claimRestored).
func (d *Daemon) restoreProxies() {
	if done := d.restoreDone; done != nil {
		defer func() {
			select {
			case <-done: // restored before (a test may restore twice)
			default:
				close(done)
			}
		}()
	}
	if d.stateMgr == nil {
		return
	}

	proxies := d.stateMgr.GetProxies()
	if len(proxies) == 0 {
		return
	}

	restored := make(map[string]string, len(proxies)) // id -> project
	defer func() { d.claimRestored(restored) }()

	for _, pc := range proxies {
		if pc.ConfigName != "" {
			cfg, err := d.loadExecutionConfig(d.ctx, pc.Path)
			if err != nil {
				d.startupLog(pc.Path).Error(pc.ConfigName, "proxy_creation_failed", fmt.Sprintf("cannot restore proxy config: %v", err))
				continue
			}
			source := cfg.Proxies[pc.ConfigName]
			if source == nil || !source.ShouldAutostart() {
				d.stateMgr.RemoveProxy(pc.ID)
				continue
			}
			d.handleExplicitStart(ProxyEvent{Type: ExplicitStart, ProxyID: pc.ID, ProxyName: pc.ConfigName, Config: source, Path: pc.Path})
			if p, err := d.proxym.Get(pc.ID); err == nil && p != nil {
				restored[pc.ID] = pc.Path
			}
			continue
		}
		config := proxy.ProxyConfig{
			ID:          pc.ID,
			TargetURL:   pc.TargetURL,
			ListenPort:  pc.Port,
			MaxLogSize:  pc.MaxLogSize,
			AutoRestart: true,
			Path:        pc.Path,
		}

		proxyServer, err := d.proxym.Create(d.ctx, config)
		if err != nil {
			debug.Log("daemon", "failed to restore proxy %s: %v", pc.ID, err)
			// The proxy is about to vanish from state; say so where the
			// agent and developer look, not only in the debug file.
			d.startupLog(pc.Path).ErrorPort(stripProcessPrefix(pc.ID), "proxy_restore_failed",
				fmt.Sprintf("cannot restore proxy %s (-> %s) after daemon restart; it was removed: %v", pc.ID, pc.TargetURL, err), pc.Port)
			// Remove from state if it can't be restored
			d.stateMgr.RemoveProxy(pc.ID)
			continue
		}

		d.wireProxyLogger(proxyServer)

		// Bind to the owning session's overlay; fail closed (late-bind on
		// session connect) rather than leaking to a global default.
		if ep := d.overlayEndpointForProject(pc.Path); ep != "" {
			proxyServer.SetOverlayEndpoint(ep)
		}

		// Register a proxy-kind admin entry so the restored proxy appears in
		// SCRIPT LIST (and therefore the overlay status bar) just like a
		// freshly-started one. Without this, a daemon restart silently drops
		// the proxy from the admin surface even though proxym has it running
		// again — T5 closes the gap between the start path
		// (handleExplicitStart → registerExplicitProxyEntry) and the restart
		// path.
		d.registerExplicitProxyEntry(pc.Path, pc.ID, proxyServer.ListenAddr)
		restored[pc.ID] = pc.Path
	}
}

func (d *Daemon) cleanupOrphans() {
	if d.pidTracker == nil {
		return
	}

	killedCount, err := d.pidTracker.CleanupOrphans(os.Getpid())
	if err != nil {
		debug.Log("daemon", "failed to cleanup orphans: %v", err)
		d.daemonStartupLog("warning", "orphan_cleanup_failed",
			fmt.Sprintf("failed to cleanup orphans: %v", err))
		return
	}

	if killedCount > 0 {
		debug.Log("daemon", "cleaned up %d orphaned process(es) from previous crash", killedCount)
		d.daemonStartupLog("info", "orphan_cleanup",
			fmt.Sprintf("cleaned up %d orphaned process(es) from previous crash", killedCount))
	}

	// Set current daemon PID for future crash detection
	if err := d.pidTracker.SetDaemonPID(os.Getpid()); err != nil {
		debug.Log("daemon", "failed to set daemon PID: %v", err)
	}
}

// startupPortCleanup scans ports referenced by persisted proxy state and kills
// any unmanaged processes holding them. This runs after cleanupOrphans() to
// handle the race where orphaned processes were killed but ports remain bound
// by zombie child processes that escaped the process group.
// Returns the number of ports cleaned.
func (d *Daemon) startupPortCleanup(ctx context.Context) int {
	ports := d.collectPersistedPorts()
	if len(ports) == 0 {
		return 0
	}

	managedPIDs := d.collectManagedPIDs()
	selfPID := os.Getpid()
	cleaned := 0

	for _, port := range ports {
		linuxPIDs, windowsPIDs := findPortHoldersWithRetry(ctx, port)
		unmanagedLocal, remoteWindows := startupPortKillPlan(linuxPIDs, windowsPIDs, selfPID, managedPIDs)
		if len(unmanagedLocal) == 0 && len(remoteWindows) == 0 {
			continue
		}

		// A persisted port only proves agnt once listened there. After a crash
		// any other application may have taken it, so every holder must be
		// positively identified as an agnt binary before anything is killed.
		if foreign := foreignPortHolders(unmanagedLocal, remoteWindows); len(foreign) > 0 {
			msg := fmt.Sprintf("port %d is held by a process agnt cannot show it started (PIDs: %v); not killed", port, foreign)
			debug.Warn("daemon", "startup port cleanup: %s", msg)
			d.daemonStartupLogPort("warning", "startup_port_cleanup_skipped_foreign", msg, port)
			continue
		}

		all := append(append([]int{}, unmanagedLocal...), remoteWindows...)
		procName := config.ProcessNameByPID(all[0])
		debug.Info("daemon", "startup port cleanup: port %d held by %s (PIDs: %v), killing", port, procName, all)
		d.daemonStartupLogPort("info", "startup_port_cleanup",
			fmt.Sprintf("port %d held by %s (PIDs: %v), killing", port, procName, all), port)

		var killErrs []string

		// Local PIDs: ProcessManager re-discovers them via the vendored
		// port lookup at kill time (the filter above is void by then), so
		// route through the guard that refuses to fire when the port is held
		// by the daemon itself or a managed process (or a descendant). Skip
		// when there's nothing local to avoid the redundant scan.
		if len(unmanagedLocal) > 0 {
			killed, protected, err := killPortHoldersGuarded(ctx, d.hub.ProcessManager(), port)
			if err != nil {
				killErrs = append(killErrs, fmt.Sprintf("local kill: %v", err))
			} else {
				debug.Log("daemon", "startup port cleanup: killed %d process(es) on port %d", len(killed), port)
			}
			if len(protected) > 0 {
				killErrs = append(killErrs, fmt.Sprintf("port %d held by daemon or managed process (PIDs %v), kill skipped", port, protected))
			}
		}

		// WSL Windows-side PIDs: per-PID taskkill.exe via interop. Each
		// failure is surfaced as a warning event AND captured in the
		// startupErrorStore so the AI agent sees it.
		for _, pid := range remoteWindows {
			if err := platform.KillWindowsPID(pid); err != nil {
				msg := fmt.Sprintf("startup port cleanup: failed to kill Windows-side pid %d on port %d: %v", pid, port, err)
				killErrs = append(killErrs, fmt.Sprintf("windows pid %d: %v", pid, err))
				debug.Warn("daemon", "%s", msg)
				if d.eventHub != nil {
					d.eventHub.Deliver("warning", msg)
				}
			}
		}

		if len(killErrs) > 0 {
			d.daemonStartupLogPort("warning", "startup_port_cleanup_failed",
				fmt.Sprintf("failed to kill process on port %d: %s", port, joinErrs(killErrs)), port)
		}

		if waitPortFree(port, 2*time.Second) {
			cleaned++
		} else if len(killErrs) == 0 {
			debug.Warn("daemon", "startup port cleanup: port %d still in use after kill", port)
		}
	}

	if cleaned > 0 {
		debug.Info("daemon", "startup port cleanup: freed %d port(s)", cleaned)
	}
	return cleaned
}

// portHolderIsAgnt reports whether pid's executable is an agnt binary (the
// binary, its agnt-daemon copy, or the legacy devtool-mcp alias). A variable so
// tests can stand in for a leaked agnt process.
var portHolderIsAgnt = func(pid int) bool {
	name := strings.ToLower(config.ProcessNameByPID(pid))
	name = strings.TrimSuffix(name, ".exe")
	return name == "agnt" || name == "agnt-daemon" || name == "devtool-mcp"
}

// foreignPortHolders returns the holders not proven to be agnt processes.
// WSL Windows-side PIDs can never be proven, so they are always foreign.
func foreignPortHolders(local, remoteWindows []int) []int {
	foreign := append([]int(nil), remoteWindows...)
	for _, pid := range local {
		if !portHolderIsAgnt(pid) {
			foreign = append(foreign, pid)
		}
	}
	return foreign
}

// startupPortKillPlan splits a port probe result into the holders the guarded
// local kill (killPortHoldersGuarded) covers and the WSL Windows-side PIDs that
// are taskkill'd one by one. Both lists exclude this process and managed PIDs.
//
// On native Windows every holder comes back on the Windows side and those PIDs
// are our own (windowsPIDsAreLocal): the daemon, its managed dev servers and
// their children. They are local holders and go through the guard; sending
// them down the per-PID taskkill path killed them unguarded. Under WSL the
// Windows-side PIDs belong to the Windows kernel, are never ours, and cannot be
// reached by the local kill, so they stay on the taskkill path.
func startupPortKillPlan(linuxPIDs, windowsPIDs []int, self int, managed map[int]bool) (local, remoteWindows []int) {
	candidates := linuxPIDs
	if windowsPIDsAreLocal {
		candidates = append(append([]int(nil), linuxPIDs...), windowsPIDs...)
	} else {
		remoteWindows = windowsPIDs
	}
	for _, pid := range candidates {
		if pid == self || managed[pid] {
			continue
		}
		local = append(local, pid)
	}
	return local, remoteWindows
}

// findPortHoldersWithRetry scans a port for holders, retrying a handful of
// times with a short backoff while the port is still occupied. A single
// /proc snapshot (config.FindPIDsByPortTagged walks /proc/net/tcp then
// /proc/*/fd) can transiently miss a socket that is genuinely bound at scan
// time when the host is under heavy scheduling pressure — the walk across a
// crowded /proc can simply not land on the right fd in one pass. Gating the
// entire cleanup decision for a port on a single such scan means a transient
// miss silently skips killing an orphan we already know (from persisted
// proxy state) was expected to be there. Retrying turns that one-shot gate
// into a poll-until-settled read. The independent bind probe lets a genuinely
// free port return after the first scan instead of paying every backoff.
func findPortHoldersWithRetry(ctx context.Context, port int) (linuxPIDs, windowsPIDs []int) {
	return findPortHoldersWithRetryUsing(ctx, port, config.FindPIDsByPortTagged, portInUse, sleepWithContext)
}

func findPortHoldersWithRetryUsing(
	ctx context.Context,
	port int,
	scan func(context.Context, int) ([]int, []int),
	inUse func(int) bool,
	sleep func(context.Context, time.Duration) bool,
) (linuxPIDs, windowsPIDs []int) {
	const attempts = 4
	const backoff = 50 * time.Millisecond
	for i := 0; i < attempts; i++ {
		linuxPIDs, windowsPIDs = scan(ctx, port)
		if len(linuxPIDs) > 0 || len(windowsPIDs) > 0 {
			return linuxPIDs, windowsPIDs
		}
		if !inUse(port) || i == attempts-1 || !sleep(ctx, backoff) {
			return linuxPIDs, windowsPIDs
		}
	}
	return linuxPIDs, windowsPIDs
}

func portInUse(port int) bool {
	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		return true
	}
	_ = ln.Close()
	return false
}

func sleepWithContext(ctx context.Context, duration time.Duration) bool {
	timer := time.NewTimer(duration)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

// collectPersistedPorts returns deduplicated ports from persisted proxy state.
func (d *Daemon) collectPersistedPorts() []int {
	if d.stateMgr == nil {
		return nil
	}
	seen := make(map[int]bool)
	var ports []int
	for _, pc := range d.stateMgr.GetProxies() {
		if pc.Port > 0 && !seen[pc.Port] {
			seen[pc.Port] = true
			ports = append(ports, pc.Port)
		}
	}
	return ports
}

func (d *Daemon) Stop(ctx context.Context) error {
	d.shutdownMu.Lock()
	if d.shutdown {
		d.shutdownMu.Unlock()
		return nil
	}
	d.shutdown = true
	d.shutdownMu.Unlock()

	debug.Log("daemon", "Daemon stopping")
	d.endCrawlRuns() // reset while the process manager and mocks are still available
	d.daemonStartupLog("info", "daemon_stopping", "daemon shutdown starting")

	// Signal all goroutines to stop
	d.cancel()
	d.daemonStartupLog("info", "daemon_context_cancelled", "daemon context cancelled")

	// Close the dedicated public-plane listener so its Serve goroutine (tracked
	// by d.wg) returns before the later d.wg.Wait(). Close is idempotent and
	// nil-safe; a nil server means no public listener was started.
	if d.publicServer != nil {
		_ = d.publicServer.Close()
		d.daemonStartupLog("info", "public_listener_stopped", "public plane listener stopped")
	}

	// Stop all deferred session-cleanup timers BEFORE tearing down the hub,
	// ProcessManager, and proxy manager that their doCleanupExact callbacks touch.
	// These AfterFunc timers (grace window, default 5s) are not tracked by
	// d.wg; a connection that dropped seconds before Stop() would otherwise
	// fire its timer after the managers are gone, running doCleanupExact against a
	// stopped hub. The shutdown flag is already set, so any timer that fired in
	// the gap between that and here also short-circuits (see AfterFunc guard).
	d.drainPendingCleanups()
	if t := d.restoreReapTimer.Load(); t != nil {
		t.Stop()
	}

	// Cancel all in-flight autostart runs before shutting down the Hub's
	// ProcessManager. Without this, an autostart goroutine in the middle of
	// ProcessManager.Start races with ProcessManager.Shutdown and triggers
	// the race detector. Autostart goroutines check ctx.Done() at each
	// iteration of the runLayer wait loop, so they will exit shortly after.
	if d.autostartManager != nil {
		d.autostartManager.CancelAll()
		d.daemonStartupLog("info", "autostart_runs_cancelled", "in-flight autostart runs cancelled")
	}

	// The shutdown flag is set, so no outbox is opened after this.
	d.closeMocks()
	d.closeOutboxes()

	// Stop Hub (handles listener, clients, connections, and ProcessManager)
	d.daemonStartupLog("info", "hub_stopping", "stopping daemon hub")
	// Not on ctx: a crawl's reset above may have used it up, and the process
	// manager kills at once when little of its time is left.
	hubCtx, cancelHub := d.stopContext(ctx)
	defer cancelHub()
	if seams.Enabled {
		seams.At("daemon.stop.hub")
	}
	if err := d.hub.Stop(hubCtx); err != nil {
		debug.Log("daemon", "error stopping hub: %v", err)
		d.daemonStartupLog("warning", "hub_stop_failed", fmt.Sprintf("error stopping hub: %v", err))
	} else {
		d.daemonStartupLog("info", "hub_stopped", "daemon hub stopped")
	}

	if seams.Enabled {
		seams.At("daemon.stop.hub.answered")
	}

	// Shutdown agnt-specific managers
	var errs []error

	if err := d.awaitProcessesStopped(hubCtx); err != nil {
		debug.Error("daemon", "managed processes still stopping: %v", err)
		d.daemonStartupLog("warning", "processes_stop_timeout", fmt.Sprintf("managed processes still stopping: %v", err))
		errs = append(errs, fmt.Errorf("process manager: %w", err))
	}
	if seams.Enabled {
		seams.At("daemon.stop.processes.stopped")
	}

	// Stop scheduler
	d.scheduler.Stop(ctx)
	d.daemonStartupLog("info", "scheduler_stopped", "scheduler stopped")

	// Stop update checker
	if d.updateChecker != nil {
		d.updateChecker.Stop(ctx)
		d.daemonStartupLog("info", "update_checker_stopped", "update checker stopped")
	}

	// Stop process auto-restarter first (before processes are stopped)
	if d.autoRestarter != nil {
		d.autoRestarter.Shutdown(ctx)
		d.daemonStartupLog("info", "auto_restarter_stopped", "process auto-restarter stopped")
	}

	// Close incident bus — signals dispatch goroutine to drain and exit.
	if d.incidentBus != nil {
		d.incidentBus.Close()
		d.daemonStartupLog("info", "incident_bus_closed", "incident bus closed")
	}

	// Stop every per-project alert scanner (cancels any pending
	// time.AfterFunc batch flush). One scanner per project — see
	// alertScannerFor / buildProjectAlertScanner in daemon.go.
	stoppedScanners := 0
	d.alertScanners.Range(func(_, v any) bool {
		v.(*overlay.AlertScanner).Stop()
		stoppedScanners++
		return true
	})
	if stoppedScanners > 0 {
		d.daemonStartupLog("info", "alert_scanner_stopped", fmt.Sprintf("%d alert scanner(s) stopped", stoppedScanners))
	}

	// Stop the hold buffer goroutine. Pending entries are dropped. Swap to nil
	// (not Load) so a hold buffer installed by a racing ApplyAlertsConfig before
	// this point is still claimed and stopped here; one installed after this
	// point is handled by ApplyAlertsConfig's own post-swap shutdown check. This
	// closes the shutdown race that otherwise leaked the buffer's goroutine.
	if hb := d.holdBuffer.Swap(nil); hb != nil {
		hb.Stop()
		d.daemonStartupLog("info", "hold_buffer_stopped", "hold buffer stopped")
	}
	// Per-project buffers: LoadAndDelete claims each one exactly once against
	// swapHoldBuffer's own post-install shutdown check.
	d.projectHoldBuffers.Range(func(k, _ any) bool {
		if v, ok := d.projectHoldBuffers.LoadAndDelete(k); ok {
			v.(*health.HoldBuffer).Stop()
		}
		return true
	})

	if err := d.tunnelm.Shutdown(ctx); err != nil {
		debug.Error("daemon", "tunnel manager shutdown error: %v", err)
		d.daemonStartupLog("warning", "tunnel_manager_shutdown_failed", fmt.Sprintf("tunnel manager shutdown error: %v", err))
		errs = append(errs, fmt.Errorf("tunnel manager: %w", err))
	} else {
		d.daemonStartupLog("info", "tunnel_manager_stopped", "tunnel manager stopped")
	}

	if err := d.browserm.Shutdown(ctx); err != nil {
		debug.Error("daemon", "browser manager shutdown error: %v", err)
		d.daemonStartupLog("warning", "browser_manager_shutdown_failed", fmt.Sprintf("browser manager shutdown error: %v", err))
		errs = append(errs, fmt.Errorf("browser manager: %w", err))
	} else {
		d.daemonStartupLog("info", "browser_manager_stopped", "browser manager stopped")
	}

	if err := d.sessionm.Shutdown(ctx); err != nil {
		debug.Error("daemon", "session manager shutdown error: %v", err)
		d.daemonStartupLog("warning", "session_manager_shutdown_failed", fmt.Sprintf("session manager shutdown error: %v", err))
		errs = append(errs, fmt.Errorf("session manager: %w", err))
	} else {
		d.daemonStartupLog("info", "session_manager_stopped", "session manager stopped")
	}

	if err := d.proxym.Shutdown(ctx); err != nil {
		debug.Error("daemon", "proxy manager shutdown error: %v", err)
		d.daemonStartupLog("warning", "proxy_manager_shutdown_failed", fmt.Sprintf("proxy manager shutdown error: %v", err))
		errs = append(errs, fmt.Errorf("proxy manager: %w", err))
	} else {
		d.daemonStartupLog("info", "proxy_manager_stopped", "proxy manager stopped")
	}

	// Remove shell shim bin dirs before going down. Shims only function
	// with a live daemon, and their fail-open design means removal is safe
	// even for shells still holding .agnt/bin on PATH. The external watcher
	// (agnt shim watch) observes the emptied manifest and exits on its own.
	d.cleanupAllShims()

	// Flush and close state managers so pending writes reach disk
	if d.stateMgr != nil {
		if err := d.stateMgr.Close(); err != nil {
			debug.Error("daemon", "state manager close error: %v", err)
			d.daemonStartupLog("warning", "state_manager_close_failed", fmt.Sprintf("state manager close error: %v", err))
			errs = append(errs, fmt.Errorf("state manager: %w", err))
		} else {
			d.daemonStartupLog("info", "state_manager_closed", "state manager closed")
		}
	}
	if d.schedulerStateMgr != nil {
		if err := d.schedulerStateMgr.Close(); err != nil {
			debug.Error("daemon", "scheduler state manager close error: %v", err)
			d.daemonStartupLog("warning", "scheduler_state_manager_close_failed", fmt.Sprintf("scheduler state manager close error: %v", err))
			errs = append(errs, fmt.Errorf("scheduler state manager: %w", err))
		} else {
			d.daemonStartupLog("info", "scheduler_state_manager_closed", "scheduler state manager closed")
		}
	}

	// Preserve PID tracking file across daemon restarts. Do NOT clear it
	// here -- if any processes survived hub shutdown (e.g., grandchildren
	// that escaped process group signals), the next daemon startup will
	// find and kill them via cleanupOrphans(). Clearing the tracker here
	// would lose track of survivors, leaving them as permanent orphans.
	// The cleanupOrphans() path handles stale entries gracefully by
	// checking isProcessAlive before killing.

	// Wait for goroutines with timeout
	done := make(chan struct{})
	go func() {
		d.wg.Wait()
		close(done)
	}()

	select {
	case <-done:
		// Clean exit
		d.daemonStartupLog("info", "daemon_goroutines_stopped", "daemon goroutines stopped")
	case <-ctx.Done():
		d.daemonStartupLog("warning", "daemon_goroutines_stop_timeout", fmt.Sprintf("daemon goroutine shutdown timed out: %v", ctx.Err()))
		errs = append(errs, ctx.Err())
	}

	// Socket cleanup is handled by Hub.Stop()

	debug.Log("daemon", "Daemon stopped")
	d.daemonStartupLog("info", "daemon_stopped", "daemon stopped")

	if len(errs) > 0 {
		return errors.Join(errs...)
	}
	return nil
}

// awaitProcessesStopped returns once the process manager has stopped every
// managed process, whoever began that, or with ctx's error.
//
// On a SHUTDOWN command two callers stop the hub: the hub itself, and Stop,
// which the command's callback wakes. The second hub.Stop used to return at once
// while the first was still stopping processes. When that was Stop's, the daemon
// exited there and left its processes running with nothing tracking them
// (models/races/daemon-stop-race.kdl). It waits for the first one now, so this
// finds the processes stopped unless ctx ran out. ProcessManager.Shutdown runs
// once, and a second caller waits for that one run.
func (d *Daemon) awaitProcessesStopped(ctx context.Context) error {
	stopped := make(chan error, 1)
	go func() { stopped <- d.hub.ProcessManager().Shutdown(ctx) }()
	select {
	case err := <-stopped:
		return err
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (d *Daemon) Wait() {
	<-d.ctx.Done()
	d.wg.Wait()
}

// SetOnShutdown registers a callback invoked when the hub receives a remote
// SHUTDOWN command.  The host process typically uses this to cancel its own
// signal context so it exits cleanly instead of lingering (important on
// Windows where Unix signals are not delivered).
//
// The hub takes the process manager down as soon as the callback returns, not
// waiting for Stop. So crawl runs, whose reset needs it, end before fn runs.
func (d *Daemon) SetOnShutdown(fn func()) {
	d.hub.SetOnShutdown(func() {
		d.endCrawlRuns()
		fn()
	})
}

func (d *Daemon) StopAllResources(ctx context.Context) {
	// Nothing may start a process back up behind the stop.
	quiesceCtx, cancelQuiesce := d.stopContext(ctx)
	defer cancelQuiesce()
	d.quiesceLaunchers(quiesceCtx, "")
	// From here, so that the wait above costs the programs none of their grace.
	cleanupCtx, cancel := d.stopContext(ctx)
	defer cancel()
	defer d.markStoppedScripts(d.scriptRegistry.ListAll())

	var wg sync.WaitGroup

	// Stop all tunnels
	wg.Add(1)
	go func() {
		defer wg.Done()
		if err := d.tunnelm.StopAll(cleanupCtx); err != nil {
			debug.Log("daemon", "error stopping tunnels: %v", err)
			d.daemonStartupLog("warning", "stop_failed",
				fmt.Sprintf("error stopping tunnels: %v", err))
		}
	}()

	// Stop all browsers
	wg.Add(1)
	go func() {
		defer wg.Done()
		if _, err := d.browserm.StopAll(cleanupCtx); err != nil {
			debug.Log("daemon", "error stopping browsers: %v", err)
			d.daemonStartupLog("warning", "stop_failed",
				fmt.Sprintf("error stopping browsers: %v", err))
		}
	}()

	// Stop all chromedp automation sessions (StopAll, unlike Shutdown, lets
	// new sessions start afterwards).
	wg.Add(1)
	go func() {
		defer wg.Done()
		if _, err := d.sessionm.StopAll(cleanupCtx); err != nil {
			debug.Log("daemon", "error stopping automation sessions: %v", err)
			d.daemonStartupLog("warning", "stop_failed",
				fmt.Sprintf("error stopping automation sessions: %v", err))
		}
	}()

	// Stop all proxies and update state
	wg.Add(1)
	go func() {
		defer wg.Done()
		stoppedIDs, err := d.proxym.StopAll(cleanupCtx)
		if err != nil {
			debug.Log("daemon", "error stopping proxies: %v", err)
			d.daemonStartupLog("warning", "proxy_stop_failed",
				fmt.Sprintf("error stopping proxies: %v", err))
		}
		for _, id := range stoppedIDs {
			d.retireIncidentProxyOwner(id)
		}
		// Remove stopped proxies from persisted state
		for _, id := range stoppedIDs {
			d.unpersistProxy(id)
		}
	}()

	// Stop all processes
	wg.Add(1)
	go func() {
		defer wg.Done()
		if err := d.hub.ProcessManager().StopAll(cleanupCtx); err != nil {
			debug.Log("daemon", "error stopping processes: %v", err)
			d.daemonStartupLog("warning", "stop_failed",
				fmt.Sprintf("error stopping processes: %v", err))
		}
		d.incidentProcessOwner.Range(func(key, _ any) bool {
			id, ok := key.(string)
			if !ok {
				return true
			}
			proc, getErr := d.hub.ProcessManager().Get(id)
			if getErr != nil || proc.IsDone() {
				d.retireIncidentProcessOwner(id)
			}
			return true
		})
	}()

	wg.Wait()

	// Clear overlay endpoint since no clients are connected
	d.SetOverlayEndpoint("")

	debug.Log("daemon", "all resources stopped (last client disconnected)")
}

// quiesceLaunchers removes everything that would start a process again after a
// stop-all: every auto-restart registration, and every launch still waiting on
// depends_on. Without it the auto-restart monitor sees the stop as an exit and
// relaunches the process a couple of seconds after STOP-ALL reported it
// stopped, and a gated PROC RUN launches when its dependency's readiness
// signal arrives.
//
// projectPath selects what to cancel: a normalized project path, or "" for
// every project.
func (d *Daemon) quiesceLaunchers(ctx context.Context, projectPath string) {
	if d.autoRestarter != nil {
		d.cancelAutoRestarts(ctx, d.autoRestarter.RegisteredIDs(projectPath))
	}
	if d.pendingProcs == nil {
		return
	}
	for _, pending := range d.pendingProcs.ListByProject(projectPath) {
		if d.pendingProcs.Cancel(pending.ProcessID) && d.readySignaler != nil {
			d.readySignaler.SignalFailed(pending.ProcessID, errors.New("not started: launch cancelled by STOP-ALL"))
		}
	}
}

// markStoppedScripts moves the script-registry entries of processes a stop-all
// took down to StateStopped, so SCRIPT LIST and the overlay indicators do not
// keep reporting them as running. An entry whose process is still running
// (the stop failed or timed out) is left alone — the registry must not claim
// more than the OS confirms.
func (d *Daemon) markStoppedScripts(entries []*script.Entry) {
	pm := d.hub.ProcessManager()
	for _, entry := range entries {
		if proc, err := pm.GetByPath(entry.ProcessID, entry.ProjectPath); err == nil && !proc.IsDone() {
			continue // still running: its stop failed
		}
		state := entry.State()
		if state == script.StateRunning || state == script.StateStarting || state == script.StateRestarting {
			entry.CompareAndSwapState(state, script.StateStopped)
		}
	}
}

// stopProjectAutomationSessions stops projectPath's chromedp automation
// sessions, each a full Chrome process holding a slot under the daemon-wide
// session cap. A failure is reported to the startup log, not only debug.Log.
func (d *Daemon) stopProjectAutomationSessions(ctx context.Context, projectPath string) {
	stoppedIDs, err := d.sessionm.StopByProjectPath(ctx, projectPath)
	if err != nil {
		debug.Log("daemon", "error stopping automation sessions for project %s: %v", projectPath, err)
		d.daemonStartupLog("warning", "stop_failed",
			fmt.Sprintf("error stopping automation sessions for project %s: %v", projectPath, err))
	}
	if len(stoppedIDs) > 0 {
		debug.Log("daemon", "stopped automation sessions: %v", stoppedIDs)
	}
}

// StopProjectResources is the project-scoped sibling of StopAllResources. Where
// StopAllResources is the true global daemon-shutdown path (StopAll on every
// manager plus clearing the daemon-wide overlay endpoint), this stops ONLY the
// resources owned by projectPath: its processes, proxies, tunnels, and browser
// sessions, routed through each manager's StopByProjectPath.
//
// It deliberately does NOT clear the daemon-wide overlay endpoint. A
// project-scoped lifecycle command that blasted the shared overlay
// (SetOverlayEndpoint("")) was the documented cross-project leak — a stop in
// project A would tear down the overlay binding every other project relies on.
// Per-proxy overlay bindings are released when their own proxy is stopped; the
// other projects' proxies keep theirs.
func (d *Daemon) StopProjectResources(ctx context.Context, projectPath string) {
	// Nothing may start a process back up behind the stop. Pending launches
	// are keyed by the normalized path PROC RUN used.
	quiesceCtx, cancelQuiesce := d.stopContext(ctx)
	defer cancelQuiesce()
	d.quiesceLaunchers(quiesceCtx, normalizePath(projectPath))
	// From here, so that the wait above costs the programs none of their grace.
	cleanupCtx, cancel := d.stopContext(ctx)
	defer cancel()
	defer d.markStoppedScripts(d.scriptRegistry.List(projectPath))

	var wg sync.WaitGroup

	// Stop this project's tunnels
	wg.Add(1)
	go func() {
		defer wg.Done()
		if _, err := d.tunnelm.StopByProjectPath(cleanupCtx, projectPath); err != nil {
			debug.Log("daemon", "error stopping tunnels for project %s: %v", projectPath, err)
			d.daemonStartupLog("warning", "stop_failed",
				fmt.Sprintf("error stopping tunnels for project %s: %v", projectPath, err))
		}
	}()

	// Stop this project's browsers
	wg.Add(1)
	go func() {
		defer wg.Done()
		if _, err := d.browserm.StopByProjectPath(cleanupCtx, projectPath); err != nil {
			debug.Log("daemon", "error stopping browsers for project %s: %v", projectPath, err)
			d.daemonStartupLog("warning", "stop_failed",
				fmt.Sprintf("error stopping browsers for project %s: %v", projectPath, err))
		}
	}()

	// Stop this project's chromedp automation sessions
	wg.Add(1)
	go func() {
		defer wg.Done()
		d.stopProjectAutomationSessions(cleanupCtx, projectPath)
	}()

	// Stop this project's proxies and drop them from persisted state
	wg.Add(1)
	go func() {
		defer wg.Done()
		stoppedIDs, err := d.proxym.StopByProjectPath(cleanupCtx, projectPath)
		if err != nil {
			debug.Log("daemon", "error stopping proxies for project %s: %v", projectPath, err)
			d.daemonStartupLog("warning", "proxy_stop_failed",
				fmt.Sprintf("error stopping proxies for project %s: %v", projectPath, err))
		}
		for _, id := range stoppedIDs {
			d.retireIncidentProxyOwner(id)
		}
		for _, id := range stoppedIDs {
			d.unpersistProxy(id)
		}
	}()

	// Stop this project's processes
	wg.Add(1)
	go func() {
		defer wg.Done()
		if _, err := d.stopProjectProcesses(cleanupCtx, projectPath); err != nil {
			debug.Log("daemon", "error stopping processes for project %s: %v", projectPath, err)
			d.daemonStartupLog("warning", "stop_failed",
				fmt.Sprintf("error stopping processes for project %s: %v", projectPath, err))
		}
	}()

	wg.Wait()

	// Deliberately NOT calling d.SetOverlayEndpoint("") — see doc comment.
	debug.Log("daemon", "project resources stopped for %s", projectPath)
}

// CleanupSessionResources stops all processes and proxies for a specific session.
