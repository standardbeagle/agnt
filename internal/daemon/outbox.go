package daemon

import (
	"context"
	"crypto/sha256"
	"fmt"
	"maps"
	"net"
	"os"
	"slices"
	"strings"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/outbox"
	"github.com/standardbeagle/agnt/internal/platform"
	"github.com/standardbeagle/agnt/internal/progresume"
	"github.com/standardbeagle/agnt/internal/scope"
	"github.com/standardbeagle/agnt/internal/shims"
)

// projectOutbox is one project's caught messages and the two loopback
// listeners that take them in; it is never changed once stored. d.outboxes holds it by normalized project path
// while the project's config declares an `outbox` block; the panel, the
// `outbox` MCP tool and the launch environment all read it from there.
type projectOutbox struct {
	box           *outbox.Box
	smtp          *outbox.SMTPServer
	hook          *outbox.Hook
	wantPort      int // smtp-port as configured (0: any)
	notifications bool
}

func (o *projectOutbox) close() {
	if o.smtp != nil {
		o.smtp.Close()
	}
	if o.hook != nil {
		o.hook.Close()
	}
}

// applyOutbox makes the project's outbox match its approved config and
// installs it on the project's proxies. It runs on every autostart and every
// reconcile, before any script starts, so the scripts get its addresses.
// It reports whether the addresses scripts are given changed.
//
// Messages already caught survive a port change.
func (d *Daemon) applyOutbox(projectPath string, cfg *config.AgntConfig) (changed bool) {
	return d.applyOutboxCtx(context.Background(), projectPath, cfg)
}

// applyOutboxCtx is applyOutbox for work that can be called off: an autostart
// whose session has left. The check is made under the lock that retireOutbox
// takes, so an outbox started for a session that is gone cannot outlive it.
func (d *Daemon) applyOutboxCtx(ctx context.Context, projectPath string, cfg *config.AgntConfig) (changed bool) {
	projectPath = normalizePath(projectPath)
	if projectPath == "" || cfg == nil {
		return false
	}
	d.outboxMu.Lock()
	defer d.outboxMu.Unlock()
	if ctx.Err() != nil {
		return false
	}
	prev := d.outboxes[projectPath]
	if !cfg.Outbox.IsEnabled() || d.isShuttingDown() {
		if prev != nil {
			d.dropOutboxLocked(projectPath, prev)
		}
		return prev != nil
	}
	// A new value each time: readers keep the one outboxFor gave them.
	next := &projectOutbox{wantPort: cfg.Outbox.SMTPPort, notifications: cfg.Outbox.RecordsNotifications()}
	if prev != nil {
		next.box, next.smtp, next.hook = prev.box, prev.smtp, prev.hook
	} else {
		next.box = outbox.New(func() { d.broadcastOutboxState(projectPath) })
	}
	if prev == nil || prev.smtp == nil || prev.wantPort != next.wantPort {
		changed = true
		if next.smtp != nil {
			next.smtp.Close()
		}
		next.smtp = d.listenOutboxSMTP(projectPath, next.box, next.wantPort)
	}
	if next.hook == nil {
		hook, err := outbox.ListenHook(next.box)
		if err != nil {
			d.startupLog(projectPath).Error("", "outbox_failed", fmt.Sprintf("outbox: the hook for sms, push and chat messages did not start: %v", err))
		}
		next.hook = hook
	}
	next.box.SetCheckSettings(outbox.CheckSettings{ProductionURL: cfg.Outbox.ProductionURL, ExternalLinks: cfg.Outbox.ChecksExternalLinks(),
		Spamc: cfg.Outbox.Spamc, Spamd: cfg.Outbox.Spamd})
	if d.outboxes == nil {
		d.outboxes = map[string]*projectOutbox{}
	}
	d.outboxes[projectPath] = next
	for _, p := range d.proxym.ListScoped(scope.Project(projectPath)) {
		p.SetOutbox(next.box, next.notifications)
	}
	d.watchProjectGone(projectPath)
	return changed
}

// listenOutboxSMTP starts the mail catcher. A taken smtp-port falls back to a
// free one, loudly: scripts agnt starts are told the port, so their mail is
// still caught rather than sent wherever their own settings point.
func (d *Daemon) listenOutboxSMTP(projectPath string, box *outbox.Box, port int) *outbox.SMTPServer {
	log := d.startupLog(projectPath)
	srv, err := outbox.ListenSMTP(box, port)
	if err != nil && port != 0 {
		wanted := err
		if srv, err = outbox.ListenSMTP(box, 0); err == nil {
			log.WarnPort("", "outbox_port_taken", fmt.Sprintf("outbox: smtp-port %d is not available (%v); catching mail on %s instead. Scripts agnt starts are given that address; an app that names port %d in a file is not caught", port, wanted, srv.Addr(), port), port)
		}
	}
	if err != nil {
		log.Error("", "outbox_failed", fmt.Sprintf("outbox: the mail catcher did not start, so mail the project sends is NOT caught: %v", err))
		box.SetSMTPAddr("")
		return nil
	}
	box.SetSMTPAddr(srv.Addr())
	log.Info("", "outbox_started", "outbox: catching mail on "+srv.Addr())
	return srv
}

// dropOutboxLocked stops an outbox and takes it off the project's proxies.
func (d *Daemon) dropOutboxLocked(projectPath string, o *projectOutbox) {
	o.close()
	if d.outboxes[projectPath] == o {
		delete(d.outboxes, projectPath)
	}
	for _, p := range d.proxym.ListScoped(scope.Project(projectPath)) {
		p.SetOutbox(nil, false)
	}
}

// retireOutbox drops a project's outbox and its messages when the project's
// last session leaves.
func (d *Daemon) retireOutbox(projectPath string) {
	projectPath = normalizePath(projectPath)
	d.outboxMu.Lock()
	defer d.outboxMu.Unlock()
	if o := d.outboxes[projectPath]; o != nil {
		d.dropOutboxLocked(projectPath, o)
	}
}

// closeOutboxes stops every outbox (daemon shutdown).
func (d *Daemon) closeOutboxes() {
	d.outboxMu.Lock()
	defer d.outboxMu.Unlock()
	for _, o := range d.outboxes {
		o.close()
	}
	d.outboxes = nil
}

// outboxFor returns the project's outbox, or nil when it has none.
func (d *Daemon) outboxFor(projectPath string) *projectOutbox {
	d.outboxMu.Lock()
	defer d.outboxMu.Unlock()
	return d.outboxes[normalizePath(projectPath)]
}

// broadcastOutboxState tells the project's open panels the counts changed.
func (d *Daemon) broadcastOutboxState(projectPath string) {
	for _, p := range d.proxym.ListScoped(scope.Project(projectPath)) {
		p.BroadcastOutboxState()
	}
}

// outboxEnv returns the variables that point a script's mail and messages at
// the project's outbox. own is the environment the script is otherwise given
// (its `env` block and the project's secrets). Variables come in groups, and a
// group is left alone when own sets any of it: a host from one place with a
// port from the other reaches neither server.
//
// The names are what mail settings are commonly read from: SMTP_HOST/PORT and
// SMTP_URL (nodemailer apps and most templates), MAIL_HOST/PORT (Laravel),
// EMAIL_HOST/PORT (Django), MAILER_DSN (Symfony).
func (d *Daemon) outboxEnv(projectPath, processID string, own []string) []string {
	o := d.outboxFor(projectPath)
	if o == nil {
		return nil
	}
	set := make(map[string]string, len(own))
	for _, kv := range own {
		if k, v, ok := strings.Cut(kv, "="); ok {
			set[k] = v
		}
	}
	var groups [][][2]string
	if o.smtp != nil {
		host, port, err := net.SplitHostPort(o.smtp.Addr())
		if err == nil {
			addr := "smtp://" + net.JoinHostPort(host, port)
			groups = append(groups,
				[][2]string{{"SMTP_HOST", host}, {"SMTP_PORT", port}},
				[][2]string{{"MAIL_HOST", host}, {"MAIL_PORT", port}},
				[][2]string{{"EMAIL_HOST", host}, {"EMAIL_PORT", port}},
				[][2]string{{"SMTP_URL", addr}},
				[][2]string{{"MAILER_DSN", addr}})
		}
	}
	if o.hook != nil {
		groups = append(groups, [][2]string{{"AGNT_OUTBOX_URL", o.hook.URL()}})
	}
	var env, kept []string
	for _, group := range groups {
		owned := false
		for _, kv := range group {
			if v, ok := set[kv[0]]; ok && v != kv[1] {
				owned = true
				kept = append(kept, kv[0])
			}
		}
		if owned {
			continue
		}
		for _, kv := range group {
			env = append(env, kv[0]+"="+kv[1])
		}
	}
	if len(kept) > 0 && processID != "" {
		d.recordStartupEntry(processID, stripProcessPrefix(processID), "warning", "outbox_env_overridden",
			fmt.Sprintf("outbox: %s is set for this script (its env block or a stored secret), so what it sends there is not caught", strings.Join(kept, ", ")), 0)
	}
	return env
}

const launchMarkerEnv = "AGNT_LAUNCHED_BY"

func (d *Daemon) launchMarker(processID string) string {
	sum := sha256.Sum256([]byte(d.config.SocketPath))
	return fmt.Sprintf("%x:%s", sum[:6], processID)
}

// launchEnviron builds on the daemon's environment. exec is last-wins:
// script settings override the outbox, then secrets and finally the marker.
//
// In WSL the addresses of the outbox and the mocks are marked to cross to a
// Windows program. The script's own variables are not: env can be a client's
// whole environment, and a Linux PATH would break the Windows program. The user
// names those in WSLENV.
func (d *Daemon) launchEnviron(projectPath, processID string, env []string) []string {
	return d.launchEnvironOn(platform.IsWSL(), projectPath, processID, env)
}

func (d *Daemon) launchEnvironOn(wsl bool, projectPath, processID string, env []string) []string {
	secrets := d.injectSecretEnv(projectPath, processID, nil)
	own := append(append([]string(nil), env...), secrets...)
	caught := append(d.outboxEnv(projectPath, processID, own), d.mocksEnv(projectPath, processID, own)...)
	base := append(os.Environ(), caught...)
	all := append(append(base, own...), launchMarkerEnv+"="+d.launchMarker(processID))
	// Never inherited, from the daemon's own environment or a client's: it names
	// one launch, and without the project's dotnet node no app may have it.
	all = slices.DeleteFunc(all, func(kv string) bool { return strings.HasPrefix(kv, serviceMocksVar+"=") })
	if v := d.serviceMocksEnv(projectPath, processID); v != "" {
		caught = append(caught, v)
		all = append(all, v)
	}
	if wsl {
		names := make([]string, len(caught))
		for i, kv := range caught {
			names[i], _, _ = strings.Cut(kv, "=")
		}
		all = platform.CrossToWindows(all, names...)
	}
	// A program in the background has no terminal to report to, and a client
	// may have sent its own whole environment.
	return progresume.DropToken(shims.DropFromEnv(all))
}

// outboxRestartNote names the running scripts that still have the addresses
// they were started with after the outbox changed.
func outboxRestartNote(running map[string]string) string {
	names := slices.Sorted(maps.Keys(running))
	if len(names) == 0 {
		return ""
	}
	return "outbox changed: restart " + strings.Join(names, ", ") + " to give " + plural(len(names), "it", "them") + " the new mail settings"
}

func plural(n int, one, many string) string {
	if n == 1 {
		return one
	}
	return many
}
