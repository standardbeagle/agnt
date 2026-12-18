package daemon

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/seams"

	hubpkg "github.com/standardbeagle/go-cli-server/hub"
	hubproto "github.com/standardbeagle/go-cli-server/protocol"
)

// DefaultIsolatedIdleExit is how long an isolated daemon (one on a socket other than the
// platform default, e.g. AGNT_SOCKET=/tmp/agnt-ws-<name>-<uid>/d.sock) may sit with no client and
// nothing it runs before it exits. On build3 (2026-12-06) agents had started nine such daemons
// for throwaway workspaces and never stopped them; each held its private 146M binary pair in a RAM
// /tmp for over a day. The host's shared daemon on the default socket never exits on its own.
const DefaultIsolatedIdleExit = 30 * time.Minute

// IdleExitEnv overrides the idle exit for any daemon: a Go duration ("45m"), or "0"/"off" for none.
const IdleExitEnv = "AGNT_DAEMON_IDLE_EXIT"

// IdleExitFor is the idle exit of a daemon on socketPath: IdleExitEnv when set, else
// DefaultIsolatedIdleExit for an isolated socket and none (0) for the platform default.
func IdleExitFor(socketPath string, getenv func(string) string) (time.Duration, error) {
	if v := strings.TrimSpace(getenv(IdleExitEnv)); v != "" {
		if v == "0" || strings.EqualFold(v, "off") {
			return 0, nil
		}
		d, err := time.ParseDuration(v)
		if err != nil || d < 0 {
			return 0, fmt.Errorf("%s=%q: want a duration such as 30m, or off", IdleExitEnv, v)
		}
		return d, nil
	}
	if protocol.IsIsolatedSocket(socketPath) {
		return DefaultIsolatedIdleExit, nil
	}
	return 0, nil
}

// idleClock decides when a daemon has been idle long enough to exit. It is fed one observation
// per check; any busy observation restarts the count.
type idleClock struct {
	after time.Duration
	since time.Time // zero while busy
}

// observe records whether the daemon is busy at now and reports whether it has now been idle
// for the whole of c.after.
func (c *idleClock) observe(now time.Time, busy bool) bool {
	if busy {
		c.since = time.Time{}
		return false
	}
	if c.since.IsZero() {
		c.since = now
	}
	return now.Sub(c.since) >= c.after
}

// busyReason names what keeps the daemon in use, or "" when nothing does: a connected client, or
// any process, proxy, tunnel or browser it runs.
func (d *Daemon) busyReason() string {
	switch {
	case d.hub.ClientCount() > 0:
		return fmt.Sprintf("%d client(s)", d.hub.ClientCount())
	case d.hub.ProcessManager().ActiveCount() > 0:
		return fmt.Sprintf("%d process(es)", d.hub.ProcessManager().ActiveCount())
	case d.proxym.ActiveCount() > 0:
		return fmt.Sprintf("%d proxy(ies)", d.proxym.ActiveCount())
	case d.tunnelm.ActiveCount() > 0:
		return fmt.Sprintf("%d tunnel(s)", d.tunnelm.ActiveCount())
	case d.browserm.ActiveCount() > 0:
		return fmt.Sprintf("%d browser(s)", d.browserm.ActiveCount())
	}
	return ""
}

// SetOnIdle registers what runs once the daemon has been idle for its IdleExit: the host process
// cancels its run context, so the daemon stops as it would on SIGTERM.
func (d *Daemon) SetOnIdle(fn func()) { d.onIdle = fn }

// watchIdle checks every interval and calls d.onIdle once the daemon has been idle for after.
func (d *Daemon) watchIdle(after, interval time.Duration) {
	clock := idleClock{after: after}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-d.ctx.Done():
			return
		case now := <-ticker.C:
			if !clock.observe(now, d.busyReason() != "") {
				continue
			}
			// Decide under the admission gate, so no command is admitted between
			// the decision and the shutdown it starts. A client accepted in that
			// window used to be served (a RUN answered with its process) and then
			// lose the process to the shutdown, told nothing. Now its commands are
			// refused and its connection closed, and it reconnects to a new daemon.
			if !d.admission.decide(d.busyReason) {
				clock.observe(now, true)
				continue
			}
			if seams.Enabled {
				seams.At("daemon.idle.decided")
			}
			msg := fmt.Sprintf("no client and nothing running for %s on isolated socket %s; exiting (%s to change)", after, d.hub.SocketPath(), IdleExitEnv)
			d.daemonStartupLog("info", "idle_exit", msg)
			fmt.Fprintln(os.Stderr, "agnt daemon: "+msg)
			if d.onIdle != nil {
				d.onIdle()
			}
			return
		}
	}
}

// commandAdmission orders every agnt command against the idle-exit decision
// (models/races/idle-exit-race.kdl). A command enters before its handler runs
// and leaves when it returns; the decision is taken only with no command in
// flight and nothing busy, and once taken no command enters again.
type commandAdmission struct {
	mu       sync.Mutex
	inFlight int
	exiting  bool
}

// enter admits a command, or refuses it once the daemon has decided to exit.
func (a *commandAdmission) enter() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.exiting {
		return false
	}
	a.inFlight++
	return true
}

func (a *commandAdmission) leave() {
	a.mu.Lock()
	a.inFlight--
	a.mu.Unlock()
}

// decide commits to exiting when no command is in flight and busy reports
// nothing, and reports whether it did.
func (a *commandAdmission) decide(busy func() string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.inFlight > 0 || busy() != "" {
		return false
	}
	a.exiting = true
	return true
}

// errExitingIdle ends the connection of a command refused after the idle-exit
// decision, so its client reconnects (and starts a fresh daemon).
var errExitingIdle = errors.New("daemon is exiting after being idle")

// admitted wraps an agnt command handler in the admission gate.
func (d *Daemon) admitted(h hubpkg.CommandHandler) hubpkg.CommandHandler {
	return func(ctx context.Context, conn *hubpkg.Connection, cmd *hubproto.Command) error {
		if !d.admission.enter() {
			_ = conn.WriteErr(hubproto.ErrShuttingDown, "the daemon is exiting after being idle; reconnect to start a fresh one")
			return errExitingIdle
		}
		defer d.admission.leave()
		return h(ctx, conn, cmd)
	}
}

// idleCheckInterval is how often watchIdle looks: a tenth of the idle time, between 1s and 1m.
func idleCheckInterval(after time.Duration) time.Duration {
	i := after / 10
	if i < time.Second {
		i = time.Second
	}
	if i > time.Minute {
		i = time.Minute
	}
	return i
}
