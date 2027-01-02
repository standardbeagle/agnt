package daemon

import (
	"context"
	"fmt"
	"maps"
	"slices"
	"strings"
	"sync/atomic"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/mocks"
	"github.com/standardbeagle/agnt/internal/outbox"
	"github.com/standardbeagle/agnt/internal/scope"
)

var nextMocksID atomic.Uint64

// projectMocks is one project's running mock services. d.mocks holds it by
// normalized project path while the approved config declares a `mocks` block.
// The panel, the `mocks` tool and the launch environment read it from there;
// it is replaced, never changed.
type projectMocks struct {
	*mocks.Set
	instanceID uint64
	cfg        *config.MocksConfig
	// triedFromWindows is the one field that changes (checkMocksFromWindows).
	triedFromWindows atomic.Bool
}

func newProjectMocks(set *mocks.Set, cfg *config.MocksConfig) *projectMocks {
	return &projectMocks{Set: set, cfg: cfg, instanceID: nextMocksID.Add(1)}
}

// applyMocks makes the project's mocks match its approved config and installs
// them on the project's proxies. Like applyOutbox it runs before any script
// starts, and reports whether the addresses scripts are given changed. An
// unchanged block keeps its mocks and their state; a changed one starts fresh.
func (d *Daemon) applyMocks(projectPath string, cfg *config.AgntConfig) (changed bool) {
	return d.applyMocksCtx(context.Background(), projectPath, cfg)
}

// applyMocksCtx is applyMocks for work that can be called off: an autostart
// whose session has left. The check is made under the lock that retireMocks
// takes, so mocks started for a session that is gone cannot outlive it.
func (d *Daemon) applyMocksCtx(ctx context.Context, projectPath string, cfg *config.AgntConfig) (changed bool) {
	projectPath = normalizePath(projectPath)
	if projectPath == "" || cfg == nil {
		return false
	}
	d.mocksMu.Lock()
	defer d.mocksMu.Unlock()
	if ctx.Err() != nil {
		return false
	}
	prev := d.mocks[projectPath]
	if !cfg.Mocks.IsEnabled() || d.isShuttingDown() {
		d.dropMocksLocked(projectPath, prev)
		return prev != nil
	}
	if prev != nil && prev.cfg.Equal(cfg.Mocks) {
		return false
	}
	d.dropMocksLocked(projectPath, prev)
	log := d.startupLog(projectPath)
	o := mocks.Options{
		ProjectDir: projectPath,
		App:        cfg.Mocks.App,
		OnChange:   func() { d.broadcastMocksState(projectPath) },
		// Mail and texts sent to a mock land in the outbox too, when it is on.
		Sent: func(m outbox.Message) {
			if b := d.outboxFor(projectPath); b != nil {
				b.box.Add(m)
			}
		},
		Warn: func(service, message string) {
			log.Error("", "mock_problem", fmt.Sprintf("mocks: %s: %s", service, message))
		},
		// The Pro gateways, Pro operations and failure/chaos modes are gated on
		// the advanced_testing capability, checked live so a license installed
		// or removed while the daemon runs takes effect at the next request.
		Advanced: d.config.Advanced,
	}
	for _, name := range slices.Sorted(maps.Keys(cfg.Mocks.Services)) {
		c := mocks.ServiceConfig{Name: name}
		if s := cfg.Mocks.Services[name]; s != nil {
			c.Port, c.Webhook, c.File, c.Events, c.Token, c.Senders, c.Streams = s.Port, s.Webhook, s.File, s.Events, s.Token, s.Senders, s.Streams
		}
		o.Services = append(o.Services, c)
	}
	set, err := mocks.Open(o)
	if err != nil {
		log.Error("", "mocks_failed", fmt.Sprintf("mocks: not started, so the app's calls are NOT mocked: %v", err))
		return prev != nil
	}
	if d.mocks == nil {
		d.mocks = map[string]*projectMocks{}
	}
	next := newProjectMocks(set, cfg.Mocks)
	d.mocks[projectPath] = next
	for _, p := range d.proxym.ListScoped(scope.Project(projectPath)) {
		p.SetMocks(next)
	}
	d.watchProjectGone(projectPath)
	names := set.Services()
	if cfg.Mocks.Dotnet != nil {
		names = append(names, "injected services of the .NET apps agnt starts")
	}
	if len(names) > 0 {
		log.Info("", "mocks_started", "mocks: running "+strings.Join(names, ", "))
	} else {
		log.Error("", "mocks_empty", "mocks: the mocks block runs no service. Name some under services { }: "+strings.Join(mocks.Names(), ", "))
	}
	return true
}

func (d *Daemon) dropMocksLocked(projectPath string, m *projectMocks) {
	if m == nil {
		return
	}
	for _, p := range d.proxym.ListScoped(scope.Project(projectPath)) {
		p.SetMocks(nil)
	}
	m.Close()
	if d.mocks[projectPath] == m {
		delete(d.mocks, projectPath)
	}
}

// retireMocks stops a project's mocks when its last session leaves.
func (d *Daemon) retireMocks(projectPath string) {
	projectPath = normalizePath(projectPath)
	d.mocksMu.Lock()
	defer d.mocksMu.Unlock()
	d.dropMocksLocked(projectPath, d.mocks[projectPath])
	maps.DeleteFunc(d.mocksLaunches, func(_ string, l *mocksLaunch) bool { return l.project == projectPath })
}

// closeMocks stops every project's mocks (daemon shutdown).
func (d *Daemon) closeMocks() {
	d.mocksMu.Lock()
	defer d.mocksMu.Unlock()
	for _, m := range d.mocks {
		m.Close()
	}
	d.mocks = nil
	d.projectWatches.Range(func(k, _ any) bool {
		d.unwatchProject(k.(string))
		return true
	})
}

// mocksFor returns the project's mocks, or nil when it has none.
func (d *Daemon) mocksFor(projectPath string) *projectMocks {
	d.mocksMu.Lock()
	defer d.mocksMu.Unlock()
	return d.mocks[normalizePath(projectPath)]
}

func (d *Daemon) broadcastMocksState(projectPath string) {
	for _, p := range d.proxym.ListScoped(scope.Project(projectPath)) {
		p.BroadcastMocksState()
	}
}

// mocksEnv returns the variables that tell a script where the mocks are. A
// name the script or the project's secrets already set is left alone, and the
// log says so.
func (d *Daemon) mocksEnv(projectPath, processID string, own []string) (env []string) {
	m := d.mocksFor(projectPath)
	if m == nil {
		return nil
	}
	set := map[string]string{}
	for _, kv := range own {
		if k, v, ok := strings.Cut(kv, "="); ok {
			set[k] = v
		}
	}
	var kept []string
	for _, kv := range m.Env() {
		if v, ok := set[kv[0]]; ok && v != kv[1] {
			kept = append(kept, kv[0])
			continue
		}
		env = append(env, kv[0]+"="+kv[1])
	}
	if len(kept) > 0 && processID != "" {
		d.recordStartupEntry(processID, stripProcessPrefix(processID), "warning", "mocks_env_overridden",
			fmt.Sprintf("mocks: %s is set for this script (its env block or a stored secret), so the mock's own value is not used", strings.Join(kept, ", ")), 0)
	}
	return env
}

// mocksRestartNote names the running scripts that still have the old values.
func mocksRestartNote(running map[string]string) string {
	names := slices.Sorted(maps.Keys(running))
	if len(names) == 0 {
		return ""
	}
	return "mocks changed: restart " + strings.Join(names, ", ") + " to give " + plural(len(names), "it", "them") + " the new addresses"
}
