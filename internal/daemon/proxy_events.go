package daemon

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/debug"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/seams"
	"github.com/standardbeagle/agnt/internal/tunnel"
	"github.com/standardbeagle/go-cli-server/process"
)

// buildProxyServerConfig builds a proxy.ProxyConfig from a .agnt.kdl
// ProxyConfig, honoring explicit ListenPort / SkipTLSVerify when set.
//
// Behavior:
//   - ListenPort <= 0 in the .agnt.kdl config → pass -1 to trigger the
//     hash-based stable allocator (preserves pre-feature behavior).
//   - ListenPort > 0 → pass the literal port and set StrictListenPort
//     so Start() will NOT silently fall back to :0 on bind conflict.
//   - SkipTLSVerify is a pure pass-through; the runtime already
//     supports it (see proxy/server.go).
//
// Callers are responsible for pre-flight port conflict detection
// when ListenPort is set — the daemon autostart path surfaces the
// owning process via the startupErrorStore before Create() even
// runs, so the conflict is visible to the AI agent even if the
// runtime bind error would otherwise be terse.
func buildProxyServerConfig(id, targetURL, projectPath string, cfg *config.ProxyConfig) proxy.ProxyConfig {
	listenPort := -1 // default: hash-based allocator
	strict := false
	if cfg != nil && cfg.ListenPort > 0 {
		listenPort = cfg.ListenPort
		strict = true
	}
	var (
		maxLog        int
		bind          string
		skipTLSVerify bool
		allowExternal bool
		publicURL     string
		statusURL     string
		recordPw      bool
	)
	if cfg != nil {
		maxLog = cfg.MaxLogSize
		bind = cfg.Bind
		skipTLSVerify = cfg.SkipTLSVerify
		allowExternal = cfg.AllowExternal
		publicURL = cfg.PublicURL
		statusURL = cfg.StatusURL
		recordPw = cfg.RecordPasswords
	}
	return proxy.ProxyConfig{
		ID:               id,
		TargetURL:        targetURL,
		ListenPort:       listenPort,
		StrictListenPort: strict,
		MaxLogSize:       maxLog,
		AutoRestart:      true,
		Path:             projectPath,
		BindAddress:      bind,
		SkipTLSVerify:    skipTLSVerify,
		AllowExternal:    allowExternal,
		PublicURL:        publicURL,
		StatusURL:        statusURL,
		RecordPasswords:  recordPw,
		NamedTunnel:      namedTunnelConfig(projectPath, cfg),
	}
}

// namedTunnelConfig translates a proxy's cloudflare-tunnel block. The block
// was validated at parse time; the credentials path resolves against the
// project here. A path that cannot resolve is passed through verbatim so the
// tunnel's own credential check fails loud naming it.
func namedTunnelConfig(projectPath string, cfg *config.ProxyConfig) *proxy.NamedTunnelConfig {
	if cfg == nil || cfg.CloudflareTunnel == nil {
		return nil
	}
	ct := cfg.CloudflareTunnel
	creds, err := ct.CredentialsPath(projectPath)
	if err != nil {
		creds = ct.CredentialsFile
	}
	nt := &proxy.NamedTunnelConfig{
		Tunnel: tunnel.NamedCloudflare{
			TunnelID:        ct.ID,
			Hostname:        ct.Hostname,
			CredentialsFile: creds,
		},
		AllowUnauthenticated: ct.AllowUnauthenticated,
	}
	if ct.Access != nil {
		nt.AccessTeamDomain = ct.Access.TeamDomain
		nt.AccessAUD = ct.Access.AUD
	}
	return nt
}

// handleProxyEvents runs the proxy event handling loop.
// It listens for events and creates/destroys proxies accordingly.
func (d *Daemon) handleProxyEvents() {
	debug.Log("daemon", "Proxy event handler started")

	for {
		select {
		case <-d.ctx.Done():
			debug.Log("daemon", "Proxy event handler stopping (context done)")
			return
		case event := <-d.proxyEvents:
			debug.Log("daemon", "Received proxy event: type=%d scriptID=%s URL=%s path=%s", event.Type, event.ScriptID, event.URL, event.Path)
			switch event.Type {
			case URLDetected:
				if seams.Enabled {
					seams.At("proxy.events.url")
				}
				d.handleURLDetected(event)
				if seams.Enabled {
					seams.At("proxy.events.url.handled")
				}
			case ExplicitStart:
				d.handleExplicitStart(event)
			case ScriptStopped:
				if seams.Enabled {
					seams.At("proxy.events.stopped")
				}
				d.handleScriptStopped(event)
			case FallbackPortCheck:
				d.handleFallbackPortCheck(event)
			default:
				debug.Warn("daemon", "Unknown proxy event type: %d", event.Type)
			}
			if event.handled != nil {
				close(event.handled)
			}
		}
	}
}

// handleURLDetected handles URL detection events from scripts.
// Creates proxies for any proxy configs linked to the script. A fallback-port
// proxy already running for the same proxy name is replaced on its port
// (replaceFallbackProxy) unless it already targets the detected URL, so a late
// detection never leaves two proxies for one config.
func (d *Daemon) handleURLDetected(event ProxyEvent) {
	d.scriptProxyCreation.Lock()
	defer d.scriptProxyCreation.Unlock()
	d.createURLProxies(event)
}

func (d *Daemon) createURLProxies(event ProxyEvent) {
	debug.Log("daemon", "URL detected from %s: %s (path: %s)", event.ScriptID, event.URL, event.Path)

	runEnded := func() bool {
		return event.process != nil && (!d.processIsLive(event.ScriptID) || !d.isRegisteredProcess(event.process))
	}
	if runEnded() {
		debug.Log("daemon", "Ignoring URL %s: the run of %s that printed it has ended", event.URL, event.ScriptID)
		return
	}
	if seams.Enabled {
		seams.At("proxy.events.url.current")
	}

	// Get project path from event
	projectPath := event.Path
	if projectPath == "" {
		debug.Warn("daemon", "No project path in URL detection event for script %s", event.ScriptID)
		d.recordStartupEntry(event.ScriptID, "", "warning", "proxy_creation_failed",
			"no project path in URL detection event, proxy not created", 0)
		return
	}

	// Extract script name from process ID (format: {basename}:{scriptName})
	parts := strings.SplitN(event.ScriptID, ":", 2)
	if len(parts) < 2 {
		debug.Warn("daemon", "Cannot parse script name from script ID: %s", event.ScriptID)
		return
	}
	scriptName := parts[1]
	debug.Log("daemon", "Extracted script name: %q from process ID: %s", scriptName, event.ScriptID)

	// Load agnt configuration
	agntConfig, err := d.loadExecutionConfig(d.ctx, projectPath)
	if err != nil {
		debug.Warn("daemon", "Failed to load agnt config for %s: %v", projectPath, err)
		d.recordStartupEntry(event.ScriptID, "", "warning", "proxy_creation_failed",
			fmt.Sprintf("failed to load agnt config for %s: %v", projectPath, err), 0)
		return
	}
	debug.Log("daemon", "Loaded %d proxies from config", len(agntConfig.Proxies))
	if seams.Enabled {
		seams.At("proxy.events.url.config")
	}

	// Find proxy configs linked to this script
	outdated := false
	for proxyName, proxyConfig := range agntConfig.Proxies {
		debug.Log("daemon", "Checking proxy %q (script=%q) against scriptName=%q", proxyName, proxyConfig.Script, scriptName)
		if proxyConfig.Script != scriptName {
			debug.Log("daemon", "Proxy %s script %q != %q, skipping", proxyName, proxyConfig.Script, scriptName)
			continue // Not linked to this script
		}
		debug.Log("daemon", "Proxy %s matches script %s, will create proxy for URL %s", proxyName, scriptName, event.URL)

		// Check URL pattern filter if configured
		if proxyConfig.URLPattern != "" {
			matched, err := regexp.MatchString(proxyConfig.URLPattern, event.URL)
			if err != nil {
				debug.Warn("daemon", "Invalid url-pattern regex for proxy %s: %v", proxyName, err)
				d.startupLog(projectPath).Warn(proxyName, "proxy_url_pattern_invalid",
					fmt.Sprintf("invalid url-pattern %q for proxy %s: %v — proxy not created", proxyConfig.URLPattern, proxyName, err))
				continue
			}
			if !matched {
				debug.Log("daemon", "URL %s does not match pattern %q for proxy %s, skipping", event.URL, proxyConfig.URLPattern, proxyName)
				continue
			}
		}

		// Create proxy for this URL
		proxyID := makeProxyIDFromURL(projectPath, proxyName, event.URL)

		// Check if proxy already exists
		if _, err := d.proxym.Get(proxyID); err == nil {
			debug.Log("daemon", "Proxy %s already exists, skipping", proxyID)
			continue
		}

		// A fallback-port proxy for this proxy name (handleFallbackPortCheck,
		// id makeProcessID) means detection came late. Already pointing at the
		// detected URL: keep it. Otherwise it is replaced below, on its port.
		fallback, hasFallback := d.exactProxy(makeProcessID(projectPath, proxyName))
		if hasFallback && sameProxyTarget(fallback.TargetURL, event.URL) {
			debug.Log("daemon", "Fallback proxy %s already targets %s, keeping it", fallback.ID, event.URL)
			continue
		}

		// Check proxy limit per session
		d.scriptProxyMu.RLock()
		currentCount := len(d.scriptProxies[event.ScriptID])
		d.scriptProxyMu.RUnlock()
		if hasFallback && d.linkedScriptForProxy(fallback.ID) == event.ScriptID {
			currentCount-- // replaced, not added
		}

		if currentCount >= 5 {
			debug.Warn("daemon", "Proxy limit (5) reached for script %s, skipping %s", event.ScriptID, event.URL)
			d.recordStartupEntry(event.ScriptID, "", "warning", "proxy_limit_reached",
				fmt.Sprintf("proxy limit (5) reached, skipping URL %s", event.URL), 0)
			continue
		}

		if seams.Enabled {
			seams.At("proxy.events.url.create")
		}

		// Create proxy
		proxyServerConfig := buildProxyServerConfig(proxyID, event.URL, projectPath, proxyConfig)

		var (
			server        *proxy.ProxyServer
			fallbackOwner any
		)
		if hasFallback {
			server, fallbackOwner, err = d.replaceFallbackProxy(fallback, proxyServerConfig, event.ScriptID, proxyName)
		} else {
			server, err = d.proxym.Create(d.ctx, proxyServerConfig)
		}
		if err != nil {
			debug.Error("daemon", "Failed to create proxy %s: %v", proxyID, err)
			d.recordStartupEntry(event.ScriptID, "", "error", "proxy_creation_failed",
				fmt.Sprintf("failed to create proxy %s: %v", proxyID, err), 0)
			continue
		}
		d.inheritProxyOwner(server.ID, event.ScriptID, fallbackOwner)
		d.snapshotProxyConfig(server.ID, proxyName, proxyConfig)
		d.wireCreatedProxy(server, proxyConfig, URLDetected, event.ScriptID)
		// During reload, ScriptStopped can run before the proxy is linked.
		if runEnded() {
			if err := d.stopExactProxy(d.ctx, server); err != nil {
				d.recordStartupEntry(event.ScriptID, proxyName, "warning", "proxy_stop_failed",
					fmt.Sprintf("dropping proxy %s: its shutdown failed: %v", server.ID, err), 0)
			}
			return
		}
		if seams.Enabled {
			seams.At("proxy.events.url.registered")
		}
		if d.dropOutdatedProxy(server, proxyName, proxyConfig, event.ScriptID) {
			outdated = true
			continue
		}
		if !hasFallback {
			// Resolves an earlier proxy_creation_failed for this script in the
			// notices banner (same key). The replace path records its own
			// outcome (startup_proxy_fallback_replaced / _replace_failed).
			d.recordStartupEntry(event.ScriptID, proxyName, "info", "proxy_started",
				fmt.Sprintf("proxy %s started for detected URL %s", proxyID, event.URL), server.BoundPort())
		}

		debug.Log("daemon", "Created proxy %s targeting %s", proxyID, event.URL)
	}
	if outdated {
		d.createURLProxies(event)
	}
}

// handleExplicitStart handles explicit proxy start events (fully-specified proxies).
func (d *Daemon) handleExplicitStart(event ProxyEvent) {
	if event.Config == nil || event.ProxyID == "" {
		debug.Warn("daemon", "Invalid ExplicitStart event: missing config or proxyID")
		return
	}

	// Check if already exists — by exact id. A fuzzy Get would let a short id
	// ("dev") match another project's compound id and skip this start.
	if _, ok := d.exactProxy(event.ProxyID); ok {
		debug.Log("daemon", "Proxy %s already exists, skipping", event.ProxyID)
		return
	}

	// Determine target URL from config
	targetURL := event.Config.ExplicitTargetURL()
	if targetURL == "" {
		debug.Warn("daemon", "ExplicitStart event for %s has no target URL", event.ProxyID)
		return
	}

	// Create proxy
	proxyServerConfig := buildProxyServerConfig(event.ProxyID, targetURL, event.Path, event.Config)

	server, err := d.proxym.Create(d.ctx, proxyServerConfig)
	if err != nil {
		debug.Error("daemon", "Failed to create proxy %s: %v", event.ProxyID, err)
		d.recordStartupEntry(event.ProxyID, "", "error", "proxy_creation_failed",
			fmt.Sprintf("failed to create explicit proxy %s: %v", event.ProxyID, err), 0)
		return
	}

	d.recordStartupEntry(event.ProxyID, event.ProxyName, "info", "proxy_started", fmt.Sprintf("proxy %s started", event.ProxyName), 0)
	// Manual proxies have no config node for reconciliation.
	if event.ProxyName != "" {
		d.snapshotProxyConfig(server.ID, event.ProxyName, event.Config)
	}
	if d.stateMgr != nil {
		// Persist the port actually bound: the requested one is -1 (allocate)
		// when no listen-port is declared, which a restore cannot honour.
		port := server.BoundPort()
		if port <= 0 {
			port = proxyServerConfig.ListenPort
		}
		d.persistProxy(PersistentProxyConfig{
			ID:         server.ID,
			ConfigName: event.ProxyName,
			TargetURL:  server.TargetURL.String(),
			Port:       port,
			MaxLogSize: proxyServerConfig.MaxLogSize,
			Path:       event.Path,
		})
	}

	// Register an admin-surface entry so the overlay status bar and
	// SCRIPT LIST can render an indicator for this explicit proxy.
	// Script-linked proxies are skipped inside registerExplicitProxyEntry
	// (the script.Entry registered by autostartScript owns that row), so
	// this is safe to call unconditionally. event.Path may be empty for
	// degenerate events — registerExplicitProxyEntry is a no-op in that
	// case. T5 owns the cleanup side of this registration.
	d.registerExplicitProxyEntry(event.Path, event.ProxyID, server.ListenAddr)

	d.registerIncidentProxyOwner(server.ID, event.OwnerSession)
	d.wireCreatedProxy(server, event.Config, ExplicitStart, "")

	// Populate the script→proxy reverse index when the explicit proxy
	// declares a linked script. This mirrors the URL-detected path's
	// trackScriptProxy call so handleScriptStopped tears down the proxy
	// symmetrically when the linked script exits. Without this, explicit
	// proxies with `script = "<name>"` kept running even after their
	// backing script died — the proxy would serve 502s until the next
	// session-disconnect sweep reached it.
	//
	// Resolution: the config carries a bare script name; we look up the
	// script.Entry by (name, projectPath) to obtain the fully-qualified
	// process ID (`{projectHash}:{name}`) used as the scriptProxies key.
	// Unknown names are skipped — ScriptStopped wouldn't fire for them
	// anyway, so the reverse-index entry would be dead weight.
	if event.Config.Script != "" && event.Path != "" && d.scriptRegistry != nil {
		if entry, ok := d.scriptRegistry.Get(event.Config.Script, event.Path); ok {
			d.trackScriptProxy(entry.ProcessID, event.ProxyID)
		}
	}

	debug.Log("daemon", "Created explicit proxy %s targeting %s", event.ProxyID, targetURL)
}

func (d *Daemon) snapshotProxyConfig(id, name string, cfg *config.ProxyConfig) {
	d.proxyConfigs.Store(id, configuredProxy{name: name, signature: proxySignature(cfg)})
}

func (d *Daemon) inheritProxyOwner(id, scriptID string, fallbackOwner any) {
	owner, ok := d.incidentProcessOwner.Load(scriptID)
	if !ok {
		owner = fallbackOwner
	}
	d.registerIncidentProxyResourceOwner(id, ownerAsIncidentResource(owner))
}

// Register the owner first: wireProxyLogger captures it for the server's lifetime.
func (d *Daemon) wireCreatedProxy(server *proxy.ProxyServer, cfg *config.ProxyConfig, source ProxyEventType, scriptID string) {
	d.wireProxyLogger(server)
	// Fail closed: rebindProxyOverlays late-binds on session connect. A global
	// fallback would route browser messages to another project's session.
	if server.Path == "" {
		debug.Log("daemon", "Explicit proxy %s has no project path — no overlay binding (proxy→agent messages unavailable)", server.ID)
	} else if ep := d.overlayEndpointForProject(server.Path); ep != "" {
		server.SetOverlayEndpoint(ep)
		debug.Log("daemon", "Set session overlay endpoint for proxy %s: %s", server.ID, ep)
	} else {
		debug.Log("daemon", "No session overlay for proxy %s (path=%q) yet — will late-bind on session connect", server.ID, server.Path)
	}
	if source == ExplicitStart && !server.HasOverlayEndpoint() {
		d.recordStartupEntry(server.ID, server.ID, "warning", "proxy_no_overlay",
			fmt.Sprintf("proxy %s has no overlay endpoint — browser messages will not reach agent", server.ID), 0)
	}
	if scriptID != "" {
		d.trackScriptProxy(scriptID, server.ID)
	}
	d.registerProxyDependencies(server, server.ID, cfg, server.Path)
}

// exactProxy returns the proxy registered under exactly id. ProxyManager.Get
// also resolves a single component of a compound id ("dev" finds
// "myapp-1a2b:dev:localhost-3000", in any project), which suits a caller
// naming a proxy to act on but is wrong for "does this id exist".
func (d *Daemon) exactProxy(id string) (*proxy.ProxyServer, bool) {
	p, err := d.proxym.Get(id)
	if err != nil || p == nil || p.ID != id {
		return nil, false
	}
	return p, true
}

// fallbackRebindTimeout bounds how long a replacement waits for the fallback
// proxy's port to be released before giving up on keeping it.
const fallbackRebindTimeout = 2 * time.Second

// replaceFallbackProxy swaps a fallback-port proxy for one targeting the URL
// detection found, keeping the port the browser already has open. The proxy id
// changes (makeProcessID → makeProxyIDFromURL), so open browser connections
// drop and reconnect to the same address.
//
// The fallback is stopped with the full cleanup a PROXY STOP does: config
// snapshot, script link, incident owner, admin entry, persisted state. The
// replacement keeps its auto-restart setting and, when it comes back on the
// same port, its live public URL (a tunnel to that port still reaches it).
//
// The port is rebound strictly, retried until fallbackRebindTimeout. When it
// cannot be reclaimed the failure is recorded as an error
// (startup_proxy_fallback_replace_failed) and the proxy is created on the
// port its config would give it, rather than leaving the script with none.
//
// It returns the fallback's incident owner so the caller can carry it when
// the script has none of its own. The caller records creation failure.
func (d *Daemon) replaceFallbackProxy(fallback *proxy.ProxyServer, cfg proxy.ProxyConfig, scriptID, proxyName string) (*proxy.ProxyServer, any, error) {
	oldID := fallback.ID
	oldTarget := fallback.TargetURL.String()
	port := fallback.BoundPort()
	cfg.AutoRestart = fallback.AutoRestart()
	owner, _ := d.incidentProxyOwner.Load(oldID)

	stopErr := d.proxym.Stop(d.ctx, oldID)
	d.retireIncidentProxyOwner(oldID)
	d.retireExplicitProxyEntry(fallback.Path, oldID)
	d.unpersistProxy(oldID)
	if stopErr != nil && !errors.Is(stopErr, proxy.ErrProxyNotFound) {
		d.recordStartupEntry(scriptID, proxyName, "warning", "proxy_stop_failed",
			fmt.Sprintf("replacing fallback proxy %s: its shutdown failed: %v", oldID, stopErr), port)
	}

	if port > 0 {
		pinned := cfg
		pinned.ListenPort = port
		pinned.StrictListenPort = true
		// Bound from the start: a live tunnel still reaches this port.
		publicURL := fallback.GetPublicURL()
		if publicURL != "" {
			pinned.PublicURL = publicURL
		}
		server, err := d.createWithRetry(pinned, fallbackRebindTimeout)
		if err == nil {
			if publicURL != "" {
				server.CopyPublicURLFrom(fallback)
			}
			d.recordStartupEntry(scriptID, proxyName, "info", "startup_proxy_fallback_replaced",
				fmt.Sprintf("proxy %s: URL detection replaced fallback proxy %s (%s) with %s (%s) on port %d; open browser connections reconnect",
					proxyName, oldID, oldTarget, server.ID, server.TargetURL.String(), port), port)
			return server, owner, nil
		}
		server, err2 := d.proxym.Create(d.ctx, cfg)
		msg := fmt.Sprintf("proxy %s: could not rebind fallback port %d for detected target %s: %v", proxyName, port, cfg.TargetURL, err)
		if err2 == nil {
			msg += fmt.Sprintf("; proxy %s now listens on port %d — reopen the browser there", server.ID, server.BoundPort())
		}
		d.recordStartupEntry(scriptID, proxyName, "error", "startup_proxy_fallback_replace_failed", msg, port)
		return server, owner, err2
	}

	server, err := d.proxym.Create(d.ctx, cfg)
	return server, owner, err
}

// createWithRetry creates a proxy, retrying until timeout so a port another
// listener is still releasing can be reclaimed. ErrProxyExists is final.
func (d *Daemon) createWithRetry(cfg proxy.ProxyConfig, timeout time.Duration) (*proxy.ProxyServer, error) {
	deadline := time.Now().Add(timeout)
	for {
		server, err := d.proxym.Create(d.ctx, cfg)
		if err == nil || errors.Is(err, proxy.ErrProxyExists) || d.ctx.Err() != nil || !time.Now().Before(deadline) {
			return server, err
		}
		time.Sleep(100 * time.Millisecond)
	}
}

// sameProxyTarget reports whether detected names the same upstream as target:
// scheme, host and port (defaulted), and path up to a trailing slash.
func sameProxyTarget(target *url.URL, detected string) bool {
	u, err := url.Parse(detected)
	if target == nil || err != nil {
		return false
	}
	port := func(u *url.URL) string {
		if p := u.Port(); p != "" {
			return p
		}
		if strings.EqualFold(u.Scheme, "https") {
			return "443"
		}
		return "80"
	}
	return strings.EqualFold(target.Scheme, u.Scheme) &&
		strings.EqualFold(target.Hostname(), u.Hostname()) &&
		port(target) == port(u) &&
		strings.TrimSuffix(target.EscapedPath(), "/") == strings.TrimSuffix(u.EscapedPath(), "/")
}

// handleFallbackPortCheck handles delayed fallback-port checks for script-linked
// proxies whose URL detection never fired. Scheduled by
// scheduleFallbackPortChecks 30 seconds after autostart, it either:
//
//  1. Finds an already-created proxy (URL detection won the race) and logs
//     startup_proxy_fallback_skipped_already_running, or
//  2. Creates a proxy targeting http://localhost:<fallback-port> using the
//     same proxy-id scheme as handleExplicitStart (makeProcessID), and logs
//     startup_proxy_fallback_used on success or startup_proxy_fallback_failed
//     on failure. A config reload may have changed or removed the proxy since
//     the check was scheduled, so the config is read again: when it no longer
//     asks for this fallback, startup_proxy_fallback_skipped_config_changed is
//     logged and nothing is created.
//
// Both success and failure entries flow through startupErrorStore so the
// decision is visible via get_incidents and the overlay — no silent drops.
func (d *Daemon) handleFallbackPortCheck(event ProxyEvent) {
	d.scriptProxyCreation.Lock()
	defer d.scriptProxyCreation.Unlock()
	d.checkFallbackPort(event)
}

func (d *Daemon) checkFallbackPort(event ProxyEvent) {
	if event.Config == nil || event.ProxyName == "" || event.Path == "" {
		debug.Warn("daemon", "Invalid FallbackPortCheck event: missing config, proxyName, or path")
		d.recordStartupEntry(event.ScriptID, event.ProxyName, "warning", "startup_proxy_fallback_failed",
			"invalid FallbackPortCheck event: missing config, proxy name, or project path", 0)
		return
	}

	if event.Config.FallbackPort <= 0 {
		debug.Warn("daemon", "FallbackPortCheck for proxy %s has no fallback-port configured", event.ProxyName)
		d.recordStartupEntry(event.ScriptID, event.ProxyName, "warning", "startup_proxy_fallback_failed",
			fmt.Sprintf("fallback-port check for proxy %s has no fallback-port configured", event.ProxyName), 0)
		return
	}

	// The check fires fallbackCheckDelay after autostart. If the script died or
	// was stopped meanwhile, handleScriptStopped has already run and nothing
	// would tear down a proxy created now, so it would leak its listen port.
	stopped := event.ScriptID != "" && d.processKnownStopped(event.ScriptID)
	retired := false
	if event.fallbackScript != nil {
		current, _ := d.scriptRegistry.Get(event.Config.Script, event.Path)
		retired = current != event.fallbackScript
		if !retired && !stopped && current.StartCount() != event.fallbackStarts {
			// The script restarted inside the window: the new run gets its
			// own full window instead of this run's verdict.
			event.fallbackStarts = current.StartCount()
			d.recordStartupEntry(event.ScriptID, event.ProxyName, "info", "startup_proxy_fallback_rescheduled",
				fmt.Sprintf("fallback-port check for proxy %s: %s restarted, check rescheduled", event.ProxyName, event.Config.Script), 0)
			d.queueFallbackCheck(event)
			return
		}
	}
	if retired || stopped {
		debug.Log("daemon", "Fallback check for proxy %s: original run of %s ended, skipping", event.ProxyName, event.ScriptID)
		d.recordStartupEntry(event.ScriptID, event.ProxyName, "info", "startup_proxy_fallback_skipped_script_stopped",
			fmt.Sprintf("fallback-port check for proxy %s: original run of %s ended, no fallback proxy created", event.ProxyName, event.Config.Script), 0)
		return
	}

	// Use the explicit-start proxy id scheme. Script-linked proxies created
	// via URLDetected use makeProxyIDFromURL (which embeds host+port), so we
	// also need to scan any existing proxies linked to this script to detect
	// the URL-detection-won-the-race case.
	fallbackProxyID := makeProcessID(event.Path, event.ProxyName)

	// Race check 1: an existing proxy with the fallback id (another fallback
	// check for the same name somehow fired twice, or explicit-start path
	// already created one).
	if _, err := d.proxym.Get(fallbackProxyID); err == nil {
		debug.Log("daemon", "Fallback proxy %s already exists, skipping", fallbackProxyID)
		d.recordStartupEntry(event.ScriptID, event.ProxyName, "info", "startup_proxy_fallback_skipped_already_running",
			fmt.Sprintf("fallback-port check for proxy %s: proxy already running (id=%s)", event.ProxyName, fallbackProxyID), 0)
		return
	}

	// Race check 2: URL detection created a proxy via makeProxyIDFromURL
	// whose id has the form "{fallbackProxyID}:{host}-{port}". Match by
	// prefix so we only skip when a proxy for THIS specific proxy-name was
	// already created (not a sibling proxy config linked to the same
	// script). This matters when a single script has multiple linked
	// proxy configs and only some of them have URL detection succeed.
	if event.ScriptID != "" {
		idPrefix := fallbackProxyID + ":"
		d.scriptProxyMu.RLock()
		tracked := d.scriptProxies[event.ScriptID]
		var raceWinner string
		for _, id := range tracked {
			if strings.HasPrefix(id, idPrefix) {
				raceWinner = id
				break
			}
		}
		d.scriptProxyMu.RUnlock()
		if raceWinner != "" {
			debug.Log("daemon", "Fallback proxy %s: URL detection already created %s, skipping", event.ProxyName, raceWinner)
			d.recordStartupEntry(event.ScriptID, event.ProxyName, "info", "startup_proxy_fallback_skipped_already_running",
				fmt.Sprintf("fallback-port check for proxy %s: URL detection already created proxy %s for script %s", event.ProxyName, raceWinner, event.Config.Script), 0)
			return
		}
	}

	// No proxy exists. event.Config is as old as the check's delay, so take the
	// proxy from the config of now.
	agntConfig, err := d.loadExecutionConfig(d.ctx, event.Path)
	if err != nil {
		debug.Warn("daemon", "Fallback check for proxy %s: failed to load agnt config for %s: %v", event.ProxyName, event.Path, err)
		d.recordStartupEntry(event.ScriptID, event.ProxyName, "warning", "startup_proxy_fallback_failed",
			fmt.Sprintf("fallback-port check for proxy %s: failed to load agnt config for %s: %v", event.ProxyName, event.Path, err), 0)
		return
	}
	current := agntConfig.Proxies[event.ProxyName]
	if current == nil || current.Script != event.Config.Script || current.FallbackPort <= 0 {
		debug.Log("daemon", "Fallback check for proxy %s: the config no longer declares it for script %s, skipping", event.ProxyName, event.Config.Script)
		d.recordStartupEntry(event.ScriptID, event.ProxyName, "info", "startup_proxy_fallback_skipped_config_changed",
			fmt.Sprintf("fallback-port check for proxy %s: the config no longer has a fallback-port for it on script %s, no fallback proxy created", event.ProxyName, event.Config.Script), 0)
		return
	}
	event.Config = current
	if seams.Enabled {
		seams.At("proxy.events.fallback.current")
	}

	// Create the proxy, targeting the fallback port.
	targetURL := config.LocalHTTPURL(event.Config.Host, event.Config.FallbackPort)

	proxyServerConfig := buildProxyServerConfig(fallbackProxyID, targetURL, event.Path, event.Config)

	server, err := d.proxym.Create(d.ctx, proxyServerConfig)
	if err != nil {
		debug.Error("daemon", "Failed to create fallback proxy %s: %v", fallbackProxyID, err)
		d.recordStartupEntry(event.ScriptID, event.ProxyName, "warning", "startup_proxy_fallback_failed",
			fmt.Sprintf("failed to create fallback proxy %s targeting %s: %v", event.ProxyName, targetURL, err), event.Config.FallbackPort)
		return
	}

	d.snapshotProxyConfig(server.ID, event.ProxyName, event.Config)
	d.inheritProxyOwner(server.ID, event.ScriptID, nil)
	d.wireCreatedProxy(server, event.Config, FallbackPortCheck, event.ScriptID)

	if d.dropOutdatedProxy(server, event.ProxyName, event.Config, event.ScriptID) {
		d.checkFallbackPort(event)
		return
	}

	d.recordStartupEntry(event.ScriptID, event.ProxyName, "info", "startup_proxy_fallback_used",
		fmt.Sprintf("created fallback proxy %s for script %s targeting %s", event.ProxyName, event.Config.Script, targetURL), event.Config.FallbackPort)
	debug.Log("daemon", "Created fallback proxy %s targeting %s (script %s)", fallbackProxyID, targetURL, event.Config.Script)
}

// dropOutdatedProxy stops a proxy just created from used when the config
// declares it differently by now, and reports whether it did. A reload that
// listed the project's proxies before this one was registered left it alone.
// Its config was on disk by then, so reading again shows it; a reload after
// this read finds the proxy itself.
func (d *Daemon) dropOutdatedProxy(server *proxy.ProxyServer, name string, used *config.ProxyConfig, scriptID string) bool {
	if !d.proxyConfigChanged(server.Path, name, used) {
		return false
	}
	debug.Log("daemon", "Proxy %s: its config changed while it was created, checking again", server.ID)
	if err := d.stopExactProxy(d.ctx, server); err != nil {
		d.recordStartupEntry(scriptID, name, "warning", "proxy_stop_failed",
			fmt.Sprintf("dropping proxy %s: its shutdown failed: %v", server.ID, err), 0)
	}
	return true
}

// proxyConfigChanged reports whether the project's config now declares proxy
// name differently from used, or not at all. A config that cannot be loaded or
// is not approved is no change: a reload does not apply it either.
func (d *Daemon) proxyConfigChanged(projectPath, name string, used *config.ProxyConfig) bool {
	cfg, err := d.loadExecutionConfig(d.ctx, projectPath)
	return err == nil && proxySignature(cfg.Proxies[name]) != proxySignature(used)
}

// stopExactProxy stops server and forgets it, never a proxy created meanwhile
// under the same id. The bookkeeping goes by id, so it stays when another proxy
// has it by then. It goes last: events of the stop still need the proxy's
// project and owner.
func (d *Daemon) stopExactProxy(ctx context.Context, server *proxy.ProxyServer) error {
	err := d.proxym.StopServer(ctx, server)
	if now, ok := d.exactProxy(server.ID); !ok || now == server {
		d.retireIncidentProxyOwner(server.ID)
		d.retireExplicitProxyEntry(server.Path, server.ID)
		d.unpersistProxy(server.ID)
	}
	return err
}

// processKnownStopped reports whether the ProcessManager holds processID in a
// state that is not running or starting. An id it does not hold is not "known
// stopped": the caller cannot tell a removed process from one never started.
func (d *Daemon) processKnownStopped(processID string) bool {
	if d.hub == nil {
		return false
	}
	if _, err := d.hub.ProcessManager().Get(processID); err != nil {
		return false
	}
	return !d.processIsLive(processID)
}

// isRegisteredProcess reports whether the ProcessManager still holds this very
// process, not a later one under the same id.
func (d *Daemon) isRegisteredProcess(p *process.ManagedProcess) bool {
	current, err := d.hub.ProcessManager().GetByPath(p.ID, p.ProjectPath)
	return err == nil && current == p
}

// processIsLive reports whether the ProcessManager currently holds a running
// or starting process under processID. A running state is checked against the
// OS: reconciliation emits ScriptStopped precisely for processes whose cached
// state still says running after their PID died.
func (d *Daemon) processIsLive(processID string) bool {
	if d.hub == nil {
		return false
	}
	proc, err := d.hub.ProcessManager().Get(processID)
	if err != nil {
		return false
	}
	switch proc.State() {
	case process.StateStarting:
		return true
	case process.StateRunning:
		pid := proc.PID()
		return pid > 0 && pidAlive(pid)
	default:
		return false
	}
}

// handleScriptStopped handles script stopped events.
// Stops all proxies associated with the script.
func (d *Daemon) handleScriptStopped(event ProxyEvent) {
	debug.Log("daemon", "Script stopped: %s, cleaning up proxies", event.ScriptID)

	// Free the script's readiness state (signal channel + any running port
	// probe). This is the teardown counterpart to setupReadinessSignal: ready
	// state lives for the process's lifetime, not just the autostart window, so
	// a late-registering proxy gate can still observe it (see
	// daemon_autostart.go startAutostartScripts NOTE). When the process truly
	// stops, the fact is cleared — a restart re-arms a fresh signal, and
	// waiters still blocked carry over to it (ReadySignaler.Reset).
	//
	// This event is delivered asynchronously, so a restart may already have
	// replaced the process and re-armed its readiness by the time it lands.
	// Every start path resets readiness itself; resetting again here would
	// wipe the replacement's signal and strand its dependents.
	//
	// The same goes for the proxies: a live replacement owns them now, and
	// stopping them would cut its browser off until the next URL detection.
	if d.processIsLive(event.ScriptID) {
		debug.Log("daemon", "Script %s is running again; keeping its proxies", event.ScriptID)
		return
	}
	if d.readySignaler != nil && !event.KeepReadiness {
		d.readySignaler.Reset(event.ScriptID)
	}

	// Get all proxies for this script
	d.scriptProxyMu.RLock()
	proxyIDs := d.scriptProxies[event.ScriptID]
	d.scriptProxyMu.RUnlock()

	if len(proxyIDs) == 0 {
		debug.Log("daemon", "No proxies to clean up for script %s", event.ScriptID)
		return
	}

	// Stop each proxy and retire it at once, which also unlinks it. An id
	// linked after that, or still registered after a failed stop, belongs to a
	// proxy created meanwhile and keeps its link: without it, later script-stop
	// events and restarts could not reach that proxy.
	for _, proxyID := range proxyIDs {
		debug.Log("daemon", "Stopping proxy %s (script: %s)", proxyID, event.ScriptID)
		err := d.proxym.Stop(d.ctx, proxyID)
		if err == nil {
			d.retireIncidentProxyOwner(proxyID)
			continue
		}
		// Already gone is success for a teardown intent, not a failure. The
		// proxy can be removed by another path before this event runs — e.g.
		// CleanupSessionResources stops all project proxies on session restart,
		// then the script-stop event arrives with the proxy still in the
		// scriptProxies index. Surfacing "proxy not found" as a warning to the
		// agent is noise; treat idempotent teardown as done.
		if errors.Is(err, proxy.ErrProxyNotFound) {
			d.retireIncidentProxyOwner(proxyID)
			debug.Log("daemon", "Proxy %s already stopped (script: %s)", proxyID, event.ScriptID)
			continue
		}
		debug.Warn("daemon", "Failed to stop proxy %s: %v", proxyID, err)
		d.recordStartupEntry(event.ScriptID, "", "warning", "proxy_stop_failed",
			fmt.Sprintf("failed to stop proxy %s on script stop: %v", proxyID, err), 0)
		if _, registered := d.exactProxy(proxyID); !registered {
			d.retireIncidentProxyOwner(proxyID)
		}
	}

	if seams.Enabled {
		seams.At("proxy.events.stopped.proxies")
	}
	d.forgetScriptHealth(event.ScriptID)
}

// FlushScriptProxyConnections closes idle connections on all proxies linked to a script.
// Call this when a backend process restarts to avoid stale connection errors.
func (d *Daemon) FlushScriptProxyConnections(scriptID string) {
	d.scriptProxyMu.RLock()
	proxyIDs := d.scriptProxies[scriptID]
	d.scriptProxyMu.RUnlock()

	for _, proxyID := range proxyIDs {
		if ps, err := d.proxym.Get(proxyID); err == nil {
			ps.FlushConnections()
		}
	}
}

// trackScriptProxy records a script -> proxy association.
//
// Maintains both the forward index (scriptID → []proxyID, used to clean up
// proxies on script stop) and the reverse index (proxyID → scriptID, used
// by the health tracker to look up the linked process for suppression
// decisions on every proxy log entry).
func (d *Daemon) trackScriptProxy(scriptID, proxyID string) {
	d.scriptProxyMu.Lock()
	defer d.scriptProxyMu.Unlock()

	d.scriptProxies[scriptID] = append(d.scriptProxies[scriptID], proxyID)
	if d.proxyToScript == nil {
		d.proxyToScript = make(map[string]string)
	}
	d.proxyToScript[proxyID] = scriptID
	debug.Log("daemon", "Tracked proxy %s for script %s", proxyID, scriptID)
}

// linkedScriptForProxy returns the script ID a proxy is linked to, or
// empty string for unlinked proxies. Lock-free for hot-path callers when
// the entry already exists, taking only an RLock for the lookup.
func (d *Daemon) linkedScriptForProxy(proxyID string) string {
	d.scriptProxyMu.RLock()
	defer d.scriptProxyMu.RUnlock()
	if d.proxyToScript == nil {
		return ""
	}
	return d.proxyToScript[proxyID]
}

func (d *Daemon) untrackScriptProxy(proxyID string) {
	d.scriptProxyMu.Lock()
	defer d.scriptProxyMu.Unlock()
	scriptID, ok := d.proxyToScript[proxyID]
	if !ok {
		return
	}
	delete(d.proxyToScript, proxyID)
	ids := d.scriptProxies[scriptID]
	// Readers retain snapshots after releasing the lock; do not mutate their
	// backing array while removing an association.
	kept := make([]string, 0, len(ids))
	for _, id := range ids {
		if id != proxyID {
			kept = append(kept, id)
		}
	}
	if len(kept) == 0 {
		delete(d.scriptProxies, scriptID)
	} else {
		d.scriptProxies[scriptID] = kept
	}
}

// getProxiesForScript returns all proxy IDs for a script.
func (d *Daemon) getProxiesForScript(scriptID string) []string {
	d.scriptProxyMu.RLock()
	defer d.scriptProxyMu.RUnlock()

	// Return copy
	proxies := d.scriptProxies[scriptID]
	result := make([]string, len(proxies))
	copy(result, proxies)
	return result
}

// clearScriptProxies removes all proxy tracking for a script.
//
// Drops both the forward index entry and any reverse index entries for
// proxies owned by the script. Also instructs the health tracker to
// forget the script so it does not retain a stale lastHealthyAt entry
// for a process that no longer exists.
func (d *Daemon) clearScriptProxies(scriptID string) {
	d.scriptProxyMu.Lock()
	proxyIDs := d.scriptProxies[scriptID]
	delete(d.scriptProxies, scriptID)
	if d.proxyToScript != nil {
		for _, proxyID := range proxyIDs {
			delete(d.proxyToScript, proxyID)
		}
	}
	d.scriptProxyMu.Unlock()

	d.forgetScriptHealth(scriptID)
	debug.Log("daemon", "Cleared proxy tracking for script %s", scriptID)
}

func (d *Daemon) forgetScriptHealth(scriptID string) {
	if d.healthTracker != nil {
		d.healthTracker.Forget(scriptID)
	}
	if d.outageClassifier != nil {
		d.outageClassifier.Forget(scriptID)
	}
}

// makeProxyIDFromURL creates a unique proxy ID from project path, proxy name, and URL.
// Format: {hash}:{proxyName}:{host}-{port}
func makeProxyIDFromURL(projectPath, proxyName, urlStr string) string {
	// Parse URL to extract host and port
	u, err := url.Parse(urlStr)
	if err != nil {
		// Fallback to simple ID if URL parsing fails
		return makeProcessID(projectPath, proxyName)
	}

	host := u.Hostname()
	port := u.Port()
	if port == "" {
		// Default ports
		if u.Scheme == "https" {
			port = "443"
		} else {
			port = "80"
		}
	}

	// Sanitize host for use in ID (replace dots and colons with dashes)
	cleanHost := strings.ReplaceAll(host, ".", "-")
	cleanHost = strings.ReplaceAll(cleanHost, ":", "-")

	return fmt.Sprintf("%s:%s-%s", makeProcessID(projectPath, proxyName), cleanHost, port)
}
