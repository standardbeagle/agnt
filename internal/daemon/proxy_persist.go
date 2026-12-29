package daemon

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"path/filepath"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/debug"
	"github.com/standardbeagle/agnt/internal/incident"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/seams"
)

// A proxy outlives the daemon that runs it. models/tla/DaemonProtocol.tla
// (configuration `design`) states what that takes, and this file is its four
// parts:
//
//   - keep the state across a stop: every running proxy is in the state file
//     (written through, so a crash right after a start cannot lose it), and a
//     graceful stop (`agnt daemon restart`, `agnt upgrade`, the installer)
//     leaves the file as it is, so the next daemon restores every proxy;
//   - reap the unclaimed: a restored proxy whose project no session claims
//     within restoreClaimGrace is stopped, since its clients left while the
//     daemon was down and nothing else would ever stop it;
//   - tell a reconnecting client what it lost: the MCP server's side
//     (tools.DaemonTools), which checks the proxies it started after every
//     reconnect; the daemon's part is answering PROXY commands only after the
//     restore, so a proxy still being restored never reads as lost;
//   - tell the others on a shared stop: a proxy is the project's, so stopping
//     it tells the project's other sessions (tellProxyStopped).

// defaultRestoreClaimGrace is how long a restored proxy waits for a session of
// its project before it is reaped. A client's reconnect takes seconds (its
// backoff tops out at 30s); a client that comes back later still learns what
// it lost when it reconnects.
const defaultRestoreClaimGrace = 2 * time.Minute

// StatePathForSocket is the state file of the daemon on socketPath: the
// default for the host's daemon, and one beside a socket of its own otherwise,
// as the PID tracker's is, so two daemons never restore each other's proxies.
func StatePathForSocket(socketPath string) string {
	if !protocol.IsIsolatedSocket(socketPath) {
		return DefaultStatePath()
	}
	return isolatedSocketFile(socketPath, "state")
}

// isolatedSocketFile is where the isolated daemon on socketPath keeps its file
// of the given kind. Decide "isolated" with protocol.IsIsolatedSocket, never by
// comparing with protocol.DefaultSocketPath: that one returns AGNT_SOCKET when
// it is set, so a daemon isolated that way would share the host daemon's files,
// find the host daemon on its own saved ports and kill it.
func isolatedSocketFile(socketPath, kind string) string {
	if strings.HasPrefix(socketPath, `\\.\pipe\`) {
		// A named pipe is no directory to put a file beside.
		sum := sha256.Sum256([]byte(socketPath))
		return filepath.Join(filepath.Dir(DefaultStatePath()), kind+"-"+hex.EncodeToString(sum[:6])+".json")
	}
	return socketPath + "." + kind + ".json"
}

func (d *Daemon) restoreClaimGrace() time.Duration {
	if d.config.RestoreClaimGrace > 0 {
		return d.config.RestoreClaimGrace
	}
	return defaultRestoreClaimGrace
}

// persistProxy records a running proxy and writes the file at once: a crash
// after the start reply must still find the proxy in the file.
func (d *Daemon) persistProxy(pc PersistentProxyConfig) {
	if d.stateMgr == nil {
		return
	}
	d.stateMgr.AddProxy(pc)
	if err := d.stateMgr.Flush(); err != nil {
		d.daemonStartupLog("warning", "state_persist_failed",
			fmt.Sprintf("proxy %s may not come back after a daemon restart: the state file was not written: %v", pc.ID, err))
	}
}

// unpersistProxy forgets a proxy that was stopped on purpose. While the daemon
// is shutting down it does nothing: the proxies stop with the daemon, and the
// next daemon restores them.
func (d *Daemon) unpersistProxy(id string) {
	if d.stateMgr == nil || d.isShuttingDown() {
		return
	}
	d.stateMgr.RemoveProxy(id)
	if err := d.stateMgr.Flush(); err != nil {
		d.daemonStartupLog("warning", "state_persist_failed",
			fmt.Sprintf("stopped proxy %s may be restored after a daemon restart: the state file was not written: %v", id, err))
	}
}

// awaitRestore holds a PROXY command until the proxies of the last daemon are
// restored, so a client that reconnects first does not read one as gone.
func (d *Daemon) awaitRestore() {
	if d.restoreDone == nil {
		return
	}
	select {
	case <-d.restoreDone:
	case <-d.ctx.Done():
	case <-time.After(30 * time.Second):
		debug.Warn("daemon", "proxy restore still running after 30s; answering anyway")
	}
}

// claimRestored arms the reap of the proxies just restored: when the grace
// runs out, each one whose project has no session is stopped.
func (d *Daemon) claimRestored(restored map[string]string) {
	if len(restored) == 0 {
		return
	}
	t := time.AfterFunc(d.restoreClaimGrace(), func() {
		if d.isShuttingDown() {
			return
		}
		d.reapUnclaimed(restored)
	})
	d.restoreReapTimer.Store(t)
}

// reapUnclaimed stops each restored proxy (id -> project) that is still
// running and whose project has no session: every client of it left while the
// daemon was down, so nothing would ever stop it.
func (d *Daemon) reapUnclaimed(restored map[string]string) {
	ctx, cancel := context.WithTimeout(d.ctx, 10*time.Second)
	defer cancel()
	for id, projectPath := range restored {
		d.reapIfUnclaimed(ctx, id, projectPath)
	}
}

// reapIfUnclaimed holds the project's gate from its look at the sessions to
// the end of the stop. SESSION REGISTER takes the gate to add a session, so a
// session either is seen here and keeps the proxy, or registers after the
// proxy is gone and its autostart starts what the config declares. Without the gate a session
// that came back between the two lost the proxy it had just claimed. See
// models/races/proxy-reap-race.kdl.
func (d *Daemon) reapIfUnclaimed(ctx context.Context, id, projectPath string) {
	if seams.Enabled {
		seams.At("proxy.reap.begin")
	}
	unlockProject := d.projectLifecycle.lock(normalizePath(projectPath))
	defer unlockProject()
	if seams.Enabled {
		seams.At("proxy.reap.locked")
	}
	// Exact: Get also matches a part of an id, so for a proxy already gone it
	// could find, and stop, another project's.
	if _, ok := d.exactProxy(id); !ok {
		return
	}
	if len(d.projectSessions(projectPath)) > 0 {
		return
	}
	if seams.Enabled {
		seams.At("proxy.reap.decided")
	}
	if err := d.proxym.Stop(ctx, id); err != nil {
		debug.Log("daemon", "reap of unclaimed proxy %s: %v", id, err)
	}
	d.retireIncidentProxyOwner(id)
	d.retireExplicitProxyEntry(projectPath, id)
	d.unpersistProxy(id)
	d.startupLog(projectPath).Warn(stripProcessPrefix(id), "proxy_reaped",
		fmt.Sprintf("proxy %s was restored after a daemon restart, but no session of its project came back within %s, so it was stopped", id, d.restoreClaimGrace()))
}

// tellProxyStopped tells the project's other sessions that a proxy they may
// rely on was stopped: proxies are the project's, so one client's stop is
// every client's loss. by is the stopping connection's session ("" when it
// has none).
func (d *Daemon) tellProxyStopped(projectPath, id, by string) {
	if d.incidentBus == nil || d.sessionRegistry == nil || projectPath == "" {
		return
	}
	who := "another client"
	if by != "" {
		who = "session " + by
	}
	msg := fmt.Sprintf("proxy %s was stopped by %s of this project; its address no longer answers. Start it again with proxy {action: start} if you still need it", stripProcessPrefix(id), who)
	for _, s := range d.projectSessions(projectPath) {
		if s.Code == by || !d.incidentBus.HasSession(s.Code) {
			continue
		}
		d.incidentBus.Publish(incident.NewIncidentEvent(
			incident.SourceProxyDiag, incident.SeverityWarning, "proxy_stopped", msg,
			incident.Context{SessionID: s.Code, ProjectPath: projectPath, ProxyID: id},
			nil,
		))
	}
}

// projectSessions lists the sessions registered for projectPath, comparing
// normalized paths as publishExternalIncident does.
func (d *Daemon) projectSessions(projectPath string) []*Session {
	want := normalizePath(projectPath)
	var out []*Session
	for _, s := range d.sessionRegistry.List("", true) {
		if s.ProjectPath != "" && normalizePath(s.ProjectPath) == want {
			out = append(out, s)
		}
	}
	return out
}
