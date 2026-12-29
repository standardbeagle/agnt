//go:build statewalk && linux

package daemon

// The statewalk driver for agnt's race models (models/races/*.kdl). It speaks statewalk's JSON-lines
// driver protocol (v1) on stdin and stdout and drives the daemon's real code, in process, through the
// pause points of package seams, which exist only in this `statewalk` build.
//
// Built and run as a test binary, never by `go test ./...` (the build tag keeps it out of every normal
// build, and it skips unless AGNT_RACE_DRIVER=1):
//
//	go test -c -tags statewalk -o models/out/bin/race-driver ./internal/daemon
//	statewalk run models/races/proc-restart-race.kdl <features> \
//	    --driver "env AGNT_RACE_DRIVER=1 models/out/bin/race-driver -test.run=^TestStatewalkRaceDriver$"
//
// Each model actor is a goroutine running the daemon function the model names (restartProcess,
// restartProxy, stopProxyResolved, doCleanupExact, SESSION REGISTER over the daemon's socket, the idle
// watcher). Every point is armed for every arrival; a step releases one actor from the point it is parked
// at and lets it run until it parks at the point the step ends at, returns, or blocks. Only one actor is
// ever unparked, so each arrival is that actor's. A point on the way that the step does not end at is
// passed through.
//
// Observations read the daemon (its registries, the bookkeeping maps, pids through kill(pid, 0)). An
// actor's own state is the point it is parked at, which is its program counter. A gate's state is read
// from where its holders are parked: Held while an actor is between taking it and releasing it.

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/scope"
	"github.com/standardbeagle/agnt/internal/seams"
	goprocess "github.com/standardbeagle/go-cli-server/process"
	hubproto "github.com/standardbeagle/go-cli-server/protocol"
)

// settleWindow is how long a step may run before it counts as blocked. Steps that stop a process wait
// for it to exit (SIGTERM to sleep is immediate); a proxy restart that finds its port held waits 2s.
// A test that expects a step to block shortens it (tryAdvance).
var settleWindow = 8 * time.Second

type swRequest struct {
	ID       int               `json:"id"`
	Op       string            `json:"op"`
	Protocol int               `json:"protocol,omitempty"`
	Model    string            `json:"model,omitempty"`
	Fixture  string            `json:"fixture,omitempty"`
	Machine  string            `json:"machine,omitempty"`
	Action   string            `json:"action,omitempty"`
	Instance string            `json:"instance,omitempty"`
	Args     map[string]string `json:"args,omitempty"`
}

type swReply struct {
	ID       int            `json:"id"`
	Result   string         `json:"result"`
	Code     string         `json:"code,omitempty"`
	Message  string         `json:"message,omitempty"`
	State    string         `json:"state,omitempty"`
	Fields   map[string]any `json:"fields,omitempty"`
	Driver   string         `json:"driver,omitempty"`
	Adapters []string       `json:"adapters,omitempty"`
}

func swDone() swReply          { return swReply{Result: "done"} }
func swOK() swReply            { return swReply{Result: "ok"} }
func swState(s string) swReply { return swReply{Result: "ok", State: s} }
func swFault(f string, a ...any) swReply {
	return swReply{Result: "fault", Message: fmt.Sprintf(f, a...)}
}

// raceActor is one model actor: a goroutine running a daemon function, parked at pause points.
type raceActor struct {
	name    string
	run     func() any // the daemon call; its result is kept in result
	started bool
	done    chan struct{}
	result  any
	parked  *seams.Parked
	at      string // the point it is parked at; "" before it starts; "end" once it returned
}

func newActor(name string, run func() any) *raceActor {
	return &raceActor{name: name, run: run, done: make(chan struct{})}
}

// advance lets the actor run until it parks at one of targets ("end" for its return). Points on the way
// that are not targets are passed through.
func (a *raceActor) advance(targets ...string) error {
	if a.at == "end" {
		return fmt.Errorf("%s has already returned", a.name)
	}
	if a.parked != nil {
		a.parked.Release()
		a.parked = nil
	} else if !a.started {
		a.started = true
		go func() {
			defer close(a.done)
			a.result = a.run()
		}()
	}
	for {
		o := seams.Settle(a.done, settleWindow)
		switch {
		case o.Parked != nil:
			if contains(targets, o.Parked.Point) {
				a.parked, a.at = o.Parked, o.Parked.Point
				return nil
			}
			o.Parked.Release()
		case o.Ended:
			a.at = "end"
			if contains(targets, "end") {
				return nil
			}
			return fmt.Errorf("%s returned (%v) before reaching %v", a.name, a.result, targets)
		default:
			return fmt.Errorf("%s blocked before reaching %v", a.name, targets)
		}
	}
}

// release lets a parked actor go and waits for it to return, passing every point (the world's close).
func (a *raceActor) finish() {
	if !a.started || a.at == "end" {
		return
	}
	for i := 0; i < 32 && a.at != "end"; i++ {
		if a.advance("end") != nil {
			return
		}
	}
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

// raceWorld is one reset's daemon and actors.
type raceWorld struct {
	t      *testing.T
	d      *Daemon
	root   string
	actors map[string]*raceActor
	// unblock runs before the actors are waited for: it ends what would keep one from returning.
	unblock func()
	closers []func()
}

func (w *raceWorld) close() {
	start := time.Now()
	seams.Reset()
	if w.unblock != nil {
		w.unblock()
	}
	for _, a := range w.actors {
		a.finish()
	}
	finished := time.Now()
	for i := len(w.closers) - 1; i >= 0; i-- {
		w.closers[i]()
	}
	if w.d != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		_ = w.d.Stop(ctx)
		cancel()
	}
	fmt.Fprintf(os.Stderr, "race-driver: world closed: actors %s, daemon %s\n",
		finished.Sub(start).Round(time.Millisecond), time.Since(finished).Round(time.Millisecond))
}

func pidLive(pid int) bool {
	if pid <= 0 {
		return false
	}
	if syscall.Kill(pid, 0) != nil {
		return false
	}
	// A zombie is not running: its parent has not reaped it yet.
	stat, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
	if err != nil {
		return false
	}
	if i := strings.LastIndexByte(string(stat), ')'); i > 0 && i+2 < len(stat) {
		return stat[i+2] != 'Z'
	}
	return true
}

func procState(p *goprocess.ManagedProcess, unborn string) string {
	if p == nil {
		return unborn
	}
	if pidLive(p.PID()) {
		return "Running"
	}
	return "Stopped"
}

// raceBinding binds one model.
type raceBinding interface {
	reset(w *raceWorld, fixture string) swReply
	perform(w *raceWorld, r swRequest) swReply
	observe(w *raceWorld, machine, instance string) swReply
}

func TestStatewalkRaceDriver(t *testing.T) {
	if os.Getenv("AGNT_RACE_DRIVER") != "1" {
		t.Skip("the statewalk race driver runs only under statewalk (AGNT_RACE_DRIVER=1)")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, ".config"))
	t.Setenv("XDG_STATE_HOME", filepath.Join(home, ".local", "state"))
	t.Setenv("XDG_DATA_HOME", filepath.Join(home, ".local", "share"))
	t.Setenv("XDG_CACHE_HOME", filepath.Join(home, ".cache"))

	in := bufio.NewScanner(os.Stdin)
	in.Buffer(make([]byte, 1<<20), 1<<24)
	out := json.NewEncoder(os.Stdout)
	var (
		b raceBinding
		w *raceWorld
	)
	closeWorld := func() {
		if w != nil {
			w.close()
			w = nil
		}
	}
	for in.Scan() {
		var r swRequest
		if err := json.Unmarshal(in.Bytes(), &r); err != nil {
			_ = out.Encode(swFault("not a request: %v", err))
			continue
		}
		var rep swReply
		switch r.Op {
		case "hello":
			b = bindingFor(r.Model)
			switch {
			case r.Protocol != 1:
				rep = swFault("this driver speaks protocol 1, not %d", r.Protocol)
			case b == nil:
				rep = swFault("no bindings for model %q", r.Model)
			default:
				rep = swReply{Result: "ok", Driver: "agnt-race-driver", Adapters: []string{"api"}}
			}
		case "reset":
			closeWorld()
			w = &raceWorld{t: t, root: t.TempDir(), actors: map[string]*raceActor{}}
			seams.Reset()
			rep = b.reset(w, r.Fixture)
		case "perform", "advance":
			rep = b.perform(w, r)
		case "observe":
			rep = b.observe(w, r.Machine, r.Instance)
		case "bye":
			rep = swReply{Result: "ok"}
		default:
			rep = swFault("unknown op %q", r.Op)
		}
		rep.ID = r.ID
		fmt.Fprintf(os.Stderr, "%s race-driver: %s %s.%s %s -> %s %s %s\n", time.Now().Format("15:04:05.000"),
			r.Op, r.Machine, r.Action, r.Instance, rep.Result, rep.State, rep.Message)
		if err := out.Encode(rep); err != nil {
			break
		}
		if r.Op == "bye" {
			break
		}
	}
	closeWorld()
	// Exit here: the test framework's own PASS line must not follow the protocol on stdout.
	os.Exit(0)
}

func bindingFor(model string) raceBinding {
	// statewalk calls the variant "unprotected" of a model "<model>-unprotected".
	model, unprotected := strings.CutSuffix(model, "-unprotected")
	protected := !unprotected
	switch model {
	case "proc-restart-race":
		return &procRestartBinding{protected: protected}
	case "autorestart-stop-race":
		if protected {
			return &autoRestartStopBinding{}
		}
	case "proxy-reap-race":
		if protected {
			return &proxyReapBinding{}
		}
	case "proxy-restart-race":
		return &proxyRestartBinding{protected: protected}
	case "reload-proxy-race":
		if protected {
			return &reloadProxyBinding{}
		}
	case "session-end-race":
		return &sessionEndBinding{protected: protected}
	case "idle-exit-race":
		return &idleExitBinding{protected: protected}
	}
	return nil
}

func armAll(points ...string) {
	for _, p := range points {
		seams.Arm(p, -1)
	}
}

func newDriverDaemon(w *raceWorld, cfg DaemonConfig) *Daemon {
	if cfg.SocketPath == "" {
		dir, err := os.MkdirTemp("", "sw")
		if err != nil {
			w.t.Fatalf("socket dir: %v", err)
		}
		w.closers = append(w.closers, func() { _ = os.RemoveAll(dir) })
		cfg.SocketPath = filepath.Join(dir, "d.sock")
	}
	d := NewForTest(w.t, cfg)
	w.d = d
	return d
}

// ---------------------------------------------------------------------------------------------------
// proc-restart-race

type procRestartBinding struct {
	protected bool
	path, id  string
	old, b, c *goprocess.ManagedProcess
}

func (pb *procRestartBinding) reset(w *raceWorld, fixture string) swReply {
	if fixture != "proc-dev-running" {
		return swReply{Result: "unsupported", Message: "fixture " + fixture}
	}
	d := newDriverDaemon(w, DaemonConfig{})
	pb.path = normalizePath(filepath.Join(w.root, "proj"))
	_ = os.MkdirAll(pb.path, 0o755)
	pb.id = makeProcessID(pb.path, "dev")
	pb.b, pb.c = nil, nil
	old, err := d.hub.ProcessManager().StartCommand(context.Background(), goprocess.ProcessConfig{
		ID: pb.id, ProjectPath: pb.path, WorkingDir: pb.path, Command: "sleep", Args: []string{"300"},
	})
	if err != nil {
		return swFault("start dev: %v", err)
	}
	pb.old = old
	// Kill every lifetime before the daemon stops: an orphan the registry lost (the bug this model
	// is about) is not stopped by the daemon, and its exit watcher would hold Stop to its deadline.
	w.closers = append(w.closers, func() {
		killed := map[int]bool{}
		for _, p := range []*goprocess.ManagedProcess{pb.old, pb.b, pb.c} {
			if p != nil && p.PID() > 0 && !killed[p.PID()] {
				killed[p.PID()] = true
				_ = syscall.Kill(p.PID(), syscall.SIGKILL)
			}
		}
		for _, a := range w.actors {
			if p, ok := a.result.(*goprocess.ManagedProcess); ok && p.PID() > 0 && !killed[p.PID()] {
				killed[p.PID()] = true
				_ = syscall.Kill(p.PID(), syscall.SIGKILL)
			}
		}
	})
	armAll("proc.restart.begin", "proc.restart.locked", "proc.restart.stopping", "proc.restart.removing", "proc.restart.spawning")
	// Both requests resolved the running process before either acts: each is parked at the start of
	// restartProcess with `old`.
	for _, name := range []string{"r1", "r2"} {
		a := newActor(name, func() any {
			p, err := d.restartProcess(context.Background(), old, "")
			if err != nil {
				return err
			}
			return p
		})
		w.actors[name] = a
		if err := a.advance("proc.restart.begin"); err != nil {
			return swFault("%v", err)
		}
	}
	return swOK()
}

func (pb *procRestartBinding) perform(w *raceWorld, r swRequest) swReply {
	a := w.actors[r.Instance]
	if a == nil {
		return swFault("no actor %s", r.Instance)
	}
	var target string
	switch r.Action {
	case "lock":
		target = "proc.restart.locked"
	case "findsOld", "resolve":
		target = "proc.restart.stopping"
	case "stop":
		target = "proc.restart.removing"
	case "remove":
		target = "proc.restart.spawning"
	case "findsNewer", "spawnB", "spawnC", "reuse":
		target = "end"
	default:
		return swFault("no binding for %s", r.Action)
	}
	if err := a.advance(target); err != nil {
		return swFault("%s %s: %v", r.Action, r.Instance, err)
	}
	if target == "end" {
		p, ok := a.result.(*goprocess.ManagedProcess)
		if !ok {
			return swFault("%s %s: restart returned %v", r.Action, r.Instance, a.result)
		}
		if p != pb.old && p != pb.b && p != pb.c {
			if r.Instance == "r1" {
				pb.b = p
			} else {
				pb.c = p
			}
		}
	}
	return swDone()
}

func (pb *procRestartBinding) restartState(w *raceWorld, name string) string {
	a := w.actors[name]
	switch a.at {
	case "proc.restart.begin":
		return "Asked"
	case "proc.restart.locked":
		return "Locked"
	case "proc.restart.stopping":
		return "Resolved"
	case "proc.restart.removing":
		return "Stopped"
	case "proc.restart.spawning":
		return "Removed"
	case "end":
		p, _ := a.result.(*goprocess.ManagedProcess)
		own := pb.b
		if name == "r2" {
			own = pb.c
		}
		if p != nil && p == own {
			return "Done"
		}
		if pb.protected {
			return "Coalesced"
		}
		return "Reused"
	}
	return "Unknown(" + a.at + ")"
}

func (pb *procRestartBinding) observe(w *raceWorld, machine, instance string) swReply {
	switch machine {
	case "Gate":
		for _, n := range []string{"r1", "r2"} {
			switch w.actors[n].at {
			case "proc.restart.locked", "proc.restart.stopping", "proc.restart.removing", "proc.restart.spawning":
				return swState("Held")
			}
		}
		return swState("Free")
	case "Key":
		cur, err := w.d.hub.ProcessManager().GetByPath(pb.id, pb.path)
		switch {
		case err != nil:
			return swState("Empty")
		case cur == pb.old:
			return swState("Old")
		case pb.b != nil && cur == pb.b:
			return swState("B")
		case pb.c != nil && cur == pb.c:
			return swState("C")
		}
		return swState("Unknown")
	case "Proc":
		switch instance {
		case "old":
			return swState(procState(pb.old, "Unspawned"))
		case "b":
			return swState(procState(pb.b, "Unspawned"))
		case "c":
			return swState(procState(pb.c, "Unspawned"))
		}
	case "Restart":
		return swState(pb.restartState(w, instance))
	}
	return swFault("no observation for %s %s", machine, instance)
}

// ---------------------------------------------------------------------------------------------------
// autorestart-stop-race

type autoRestartStopBinding struct {
	id, path string
	old, new *goprocess.ManagedProcess
}

// reset starts dev, which exits at once, and registers it for auto-restart. The monitor (actor m) is run
// here instead of by Register, so that its points are this actor's; it parks when the restart delay is
// over. The stop (actor s) is parked at its start.
func (ab *autoRestartStopBinding) reset(w *raceWorld, fixture string) swReply {
	if fixture != "dev-crashed-relaunch-due" {
		return swReply{Result: "unsupported", Message: "fixture " + fixture}
	}
	d := newDriverDaemon(w, DaemonConfig{StartupMonitorTimeout: 150 * time.Millisecond})
	ab.path = normalizePath(filepath.Join(w.root, "proj"))
	_ = os.MkdirAll(ab.path, 0o755)
	ab.id, ab.new = makeProcessID(ab.path, "dev"), nil
	old, err := d.hub.ProcessManager().StartCommand(context.Background(), goprocess.ProcessConfig{
		ID: ab.id, ProjectPath: ab.path, WorkingDir: ab.path, Command: "false",
	})
	if err != nil {
		return swFault("start dev: %v", err)
	}
	ab.old = old
	<-old.Done()

	r := d.autoRestarter
	cfg := DefaultAutoRestartConfig()
	cfg.Enabled, cfg.RestartDelay = true, time.Millisecond
	state := &processRestartState{
		config: cfg, command: "sleep", args: []string{"300"}, projectPath: ab.path, workingDir: ab.path,
	}
	state.monitorCtx, state.monitorCancel = context.WithCancel(r.ctx)
	r.mu.Lock()
	r.processes[ab.id] = state
	r.mu.Unlock()
	w.unblock = func() { r.Unregister(ab.id) }
	w.closers = append(w.closers, func() {
		if ab.new != nil && ab.new.PID() > 0 {
			_ = syscall.Kill(ab.new.PID(), syscall.SIGKILL)
		}
	})

	armAll("proc.autorestart.begin", "proc.autorestart.locked", "proc.autorestart.launching", "proc.autorestart.launched",
		"proc.stop.begin", "proc.stop.cancelled", "proc.stop.locked")
	r.wg.Add(1)
	m := newActor("m", func() any { r.monitorProcess(ab.id, state); return nil })
	w.actors["m"] = m
	if err := m.advance("proc.autorestart.begin"); err != nil {
		return swFault("%v", err)
	}
	s := newActor("s", func() any {
		_, err := d.stopProcess(context.Background(), ab.id, ab.path, stopGraceful)
		return err
	})
	w.actors["s"] = s
	if err := s.advance("proc.stop.begin"); err != nil {
		return swFault("%v", err)
	}
	return swOK()
}

func (ab *autoRestartStopBinding) perform(w *raceWorld, r swRequest) swReply {
	a := w.actors[r.Instance]
	if a == nil {
		return swFault("no actor %s", r.Instance)
	}
	var target string
	switch r.Machine + "." + r.Action {
	case "Monitor.lock":
		target = "proc.autorestart.locked"
	case "Monitor.remove":
		target = "proc.autorestart.launching"
	case "Monitor.spawn":
		target = "proc.autorestart.launched"
	case "Monitor.giveUpWaiting", "Monitor.giveUpLocked":
		target = "end"
	case "Stop.withdraw":
		target = "proc.stop.cancelled"
	case "Stop.lock":
		target = "proc.stop.locked"
	case "Stop.stop":
		target = "end"
	default:
		return swFault("no binding for %s.%s", r.Machine, r.Action)
	}
	if err := a.advance(target); err != nil {
		return swFault("%s %s: %v", r.Action, r.Instance, err)
	}
	if err, ok := a.result.(error); ok && err != nil {
		return swFault("%s %s: %v", r.Action, r.Instance, err)
	}
	if cur, err := w.d.hub.ProcessManager().GetByPath(ab.id, ab.path); err == nil && cur != ab.old {
		ab.new = cur
	}
	return swDone()
}

func (ab *autoRestartStopBinding) observe(w *raceWorld, machine, instance string) swReply {
	switch machine {
	case "Gate":
		switch w.actors["m"].at {
		case "proc.autorestart.locked", "proc.autorestart.launching":
			return swState("Held")
		}
		if w.actors["s"].at == "proc.stop.locked" {
			return swState("Held")
		}
		return swState("Free")
	case "Registration":
		if w.d.autoRestarter.IsRegistered(ab.id) {
			return swState("Registered")
		}
		return swState("Withdrawn")
	case "Key":
		cur, err := w.d.hub.ProcessManager().GetByPath(ab.id, ab.path)
		switch {
		case err != nil:
			return swState("Empty")
		case cur == ab.old:
			return swState("Old")
		}
		return swState("New")
	case "Proc":
		return swState(procState(ab.new, "Unspawned"))
	case "Monitor":
		return swState(map[string]string{
			"proc.autorestart.begin": "Due", "proc.autorestart.locked": "Locked",
			"proc.autorestart.launching": "Removed", "proc.autorestart.launched": "Launched", "end": "GaveUp",
		}[w.actors["m"].at])
	case "Stop":
		return swState(map[string]string{
			"proc.stop.begin": "Asked", "proc.stop.cancelled": "Cancelled", "proc.stop.locked": "Locked", "end": "Answered",
		}[w.actors["s"].at])
	}
	return swFault("no observation for %s %s", machine, instance)
}

// ---------------------------------------------------------------------------------------------------
// proxy-reap-race

type proxyReapBinding struct{}

// restoredProxy starts proxy web of a project with no session, as a daemon that restarted restores it.
func restoredProxy(w *raceWorld, d *Daemon) (path string, err error) {
	app := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, _ *http.Request) {
		_, _ = rw.Write([]byte("app"))
	}))
	w.closers = append(w.closers, app.Close)
	path = normalizePath(filepath.Join(w.root, "proj"))
	_ = os.MkdirAll(path, 0o755)
	d.handleExplicitStart(ProxyEvent{
		Type: ExplicitStart, ProxyID: "web", Path: path, Config: &config.ProxyConfig{URL: app.URL, MaxLogSize: 100},
	})
	if _, ok := d.exactProxy("web"); !ok {
		return "", errors.New("proxy web did not start")
	}
	return path, nil
}

func (proxyReapBinding) reset(w *raceWorld, fixture string) swReply {
	if fixture != "restored-proxy-no-session" {
		return swReply{Result: "unsupported", Message: "fixture " + fixture}
	}
	d := newDriverDaemon(w, DaemonConfig{EnableStatePersistence: true, StatePath: filepath.Join(w.root, "state.json")})
	path, err := restoredProxy(w, d)
	if err != nil {
		return swFault("%v", err)
	}
	client := daemonclient.NewClient(daemonclient.WithSocketPath(d.hub.SocketPath()))
	if err := client.Connect(); err != nil {
		return swFault("connect: %v", err)
	}
	w.closers = append(w.closers, func() { _ = client.Close() })
	armAll("proxy.reap.begin", "proxy.reap.locked", "proxy.reap.decided", "session.register.begin", "session.register.locked")
	r := newActor("r", func() any { d.reapUnclaimed(map[string]string{"web": path}); return nil })
	w.actors["r"] = r
	if err := r.advance("proxy.reap.begin"); err != nil {
		return swFault("%v", err)
	}
	j := newActor("j", func() any {
		_, err := client.SessionRegister("s1", "", path, "sh", nil)
		return err
	})
	w.actors["j"] = j
	if err := j.advance("session.register.begin"); err != nil {
		return swFault("%v", err)
	}
	return swOK()
}

func (proxyReapBinding) perform(w *raceWorld, r swRequest) swReply {
	a := w.actors[r.Instance]
	if a == nil {
		return swFault("no actor %s", r.Instance)
	}
	var target string
	switch r.Machine + "." + r.Action {
	case "Reap.lock":
		target = "proxy.reap.locked"
	case "Reap.seesNone":
		target = "proxy.reap.decided"
	case "Join.lock":
		target = "session.register.locked"
	case "Reap.seesSession", "Reap.stop", "Join.register":
		target = "end"
	default:
		return swFault("no binding for %s.%s", r.Machine, r.Action)
	}
	if err := a.advance(target); err != nil {
		return swFault("%s %s: %v", r.Action, r.Instance, err)
	}
	if err, ok := a.result.(error); ok && err != nil {
		return swFault("%s %s: %v", r.Action, r.Instance, err)
	}
	return swDone()
}

func (proxyReapBinding) observe(w *raceWorld, machine, instance string) swReply {
	reap, join := w.actors["r"], w.actors["j"]
	switch machine {
	case "Gate":
		if reap.at == "proxy.reap.locked" || reap.at == "proxy.reap.decided" || join.at == "session.register.locked" {
			return swState("Held")
		}
		return swState("Free")
	case "Proxy":
		if _, ok := w.d.exactProxy("web"); ok {
			return swState("Running")
		}
		return swState("Stopped")
	case "Reap":
		return swState(map[string]string{
			"proxy.reap.begin": "Due", "proxy.reap.locked": "Locked", "proxy.reap.decided": "Condemned", "end": "Done",
		}[reap.at])
	case "Join":
		return swState(map[string]string{
			"session.register.begin": "Asked", "session.register.locked": "Locked", "end": "Registered",
		}[join.at])
	}
	return swFault("no observation for %s %s", machine, instance)
}

// ---------------------------------------------------------------------------------------------------
// proxy-restart-race

type proxyRestartBinding struct {
	protected   bool
	s1Resolved  bool
	id          string
	old, n1, n2 *proxy.ProxyServer
}

func (xb *proxyRestartBinding) reset(w *raceWorld, fixture string) swReply {
	if fixture != "proxy-px-running" {
		return swReply{Result: "unsupported", Message: "fixture " + fixture}
	}
	app := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, _ *http.Request) {
		_, _ = rw.Write([]byte("app"))
	}))
	w.closers = append(w.closers, app.Close)
	d := newDriverDaemon(w, DaemonConfig{EnableStatePersistence: true, StatePath: filepath.Join(w.root, "state.json")})
	path := normalizePath(filepath.Join(w.root, "proj"))
	_ = os.MkdirAll(path, 0o755)
	xb.id, xb.n1, xb.n2, xb.s1Resolved = "px", nil, nil, false
	d.handleExplicitStart(ProxyEvent{
		Type: ExplicitStart, ProxyID: xb.id, Path: path, OwnerSession: "owner-session",
		Config: &config.ProxyConfig{URL: app.URL, MaxLogSize: 100},
	})
	old, ok := d.exactProxy(xb.id)
	if !ok {
		return swFault("proxy px did not start")
	}
	xb.old = old
	if _, ok := d.incidentProxyOwner.Load(xb.id); !ok {
		return swFault("proxy px started with no incident owner")
	}
	armAll("proxy.restart.begin", "proxy.restart.locked", "proxy.restart.replacing", "proxy.restart.replaced",
		"proxy.stop.begin", "proxy.stop.locked")
	for _, name := range []string{"r1", "r2"} {
		a := newActor(name, func() any {
			p, err := d.restartProxy(context.Background(), old, "")
			if err != nil {
				return err
			}
			return p
		})
		w.actors[name] = a
		if err := a.advance("proxy.restart.begin"); err != nil {
			return swFault("%v", err)
		}
	}
	s1 := newActor("s1", func() any { return d.stopProxyResolved(context.Background(), old, "") })
	w.actors["s1"] = s1
	if err := s1.advance("proxy.stop.begin"); err != nil {
		return swFault("%v", err)
	}
	return swOK()
}

func (xb *proxyRestartBinding) perform(w *raceWorld, r swRequest) swReply {
	a := w.actors[r.Instance]
	if a == nil {
		return swFault("no actor %s", r.Instance)
	}
	var target string
	switch {
	case r.Machine == "Stop" && r.Action == "lock":
		target = "proxy.stop.locked"
	case r.Machine == "Stop" && r.Action == "resolve":
		// The stop resolved `old` before it was called; it is parked at its start.
		xb.s1Resolved = true
		return swDone()
	case r.Machine == "Stop":
		target = "end"
	case r.Action == "lock":
		target = "proxy.restart.locked"
	case r.Action == "findsOld" || r.Action == "resolve":
		target = "proxy.restart.replacing"
	case r.Action == "replace1" || r.Action == "replace2":
		target = "proxy.restart.replaced"
	case r.Action == "register" || r.Action == "findsNewer" || r.Action == "findsNone" || r.Action == "replaceLoses":
		target = "end"
	default:
		return swFault("no binding for %s", r.Action)
	}
	if err := a.advance(target); err != nil {
		return swFault("%s %s: %v", r.Action, r.Instance, err)
	}
	if target == "proxy.restart.replaced" || (target == "end" && r.Machine == "Restart") {
		if cur, ok := w.d.exactProxy(xb.id); ok && cur != xb.old && cur != xb.n1 && cur != xb.n2 {
			if r.Instance == "r1" {
				xb.n1 = cur
			} else {
				xb.n2 = cur
			}
		}
	}
	return swDone()
}

func (xb *proxyRestartBinding) observe(w *raceWorld, machine, instance string) swReply {
	d := w.d
	switch machine {
	case "Gate":
		for _, n := range []string{"r1", "r2"} {
			switch w.actors[n].at {
			case "proxy.restart.locked", "proxy.restart.replacing", "proxy.restart.replaced":
				return swState("Held")
			}
		}
		if w.actors["s1"].at == "proxy.stop.locked" {
			return swState("Held")
		}
		return swState("Free")
	case "Registry":
		cur, ok := d.exactProxy(xb.id)
		switch {
		case !ok:
			return swState("Empty")
		case cur == xb.old:
			return swState("Old")
		case xb.n1 != nil && cur == xb.n1:
			return swState("N1")
		case xb.n2 != nil && cur == xb.n2:
			return swState("N2")
		}
		return swState("Unknown")
	case "Book":
		present := false
		switch instance {
		case "owner":
			_, present = d.incidentProxyOwner.Load(xb.id)
		case "persist":
			for _, pc := range d.stateMgr.GetProxies() {
				if pc.ID == xb.id {
					present = true
				}
			}
		}
		if present {
			return swState("Present")
		}
		return swState("Absent")
	case "Server":
		var p *proxy.ProxyServer
		switch instance {
		case "old":
			p = xb.old
		case "n1":
			p = xb.n1
		case "n2":
			p = xb.n2
		}
		if p == nil {
			return swState("Unstarted")
		}
		if p.IsRunning() {
			return swState("Running")
		}
		return swState("Stopped")
	case "Restart":
		a := w.actors[instance]
		switch a.at {
		case "proxy.restart.begin":
			return swState("Asked")
		case "proxy.restart.locked":
			return swState("Locked")
		case "proxy.restart.replacing":
			return swState("Resolved")
		case "proxy.restart.replaced":
			return swState("Replaced")
		case "end":
			switch res := a.result.(type) {
			case *proxy.ProxyServer:
				own := xb.n1
				if instance == "r2" {
					own = xb.n2
				}
				if res == own {
					return swState("Done")
				}
				return swState("Coalesced")
			case error:
				if strings.Contains(res.Error(), "not found") {
					return swState("NotFound")
				}
				return swState("Failed")
			}
		}
		return swState("Unknown(" + a.at + ")")
	case "Stop":
		a := w.actors[instance]
		switch a.at {
		case "proxy.stop.begin":
			if xb.s1Resolved {
				return swState("Resolved")
			}
			return swState("Asked")
		case "proxy.stop.locked":
			return swState("Locked")
		case "end":
			return swState("Done")
		}
		return swState("Unknown(" + a.at + ")")
	}
	return swFault("no observation for %s %s", machine, instance)
}

// ---------------------------------------------------------------------------------------------------
// session-end-race

type sessionEndBinding struct {
	protected bool
	path      string
	pw, cw    *goprocess.ManagedProcess
	client    *daemonclient.Client
}

func (sb *sessionEndBinding) reset(w *raceWorld, fixture string) swReply {
	if fixture != "project-two-sessions" {
		return swReply{Result: "unsupported", Message: "fixture " + fixture}
	}
	d := newDriverDaemon(w, DaemonConfig{})
	sb.path = normalizePath(filepath.Join(w.root, "proj"))
	_ = os.MkdirAll(sb.path, 0o755)
	sb.cw = nil
	now := time.Now()
	sessions := map[string]*Session{}
	for _, code := range []string{"a", "b"} {
		s := &Session{Code: code, ProjectPath: sb.path, Command: "sh", StartedAt: now, LastSeen: now, Status: SessionStatusActive}
		if err := d.sessionRegistry.Register(s); err != nil {
			return swFault("register %s: %v", code, err)
		}
		sessions[code] = s
	}
	pw, err := d.hub.ProcessManager().StartCommand(context.Background(), goprocess.ProcessConfig{
		ID: "pw", ProjectPath: sb.path, WorkingDir: sb.path, Command: "sleep", Args: []string{"300"},
	})
	if err != nil {
		return swFault("start pw: %v", err)
	}
	sb.pw = pw
	w.closers = append(w.closers, func() {
		for _, p := range []*goprocess.ManagedProcess{sb.pw, sb.cw} {
			if p != nil && p.PID() > 0 {
				_ = syscall.Kill(p.PID(), syscall.SIGKILL)
			}
		}
	})
	armAll("session.cleanup.begin", "session.cleanup.locked", "session.cleanup.decided", "session.cleanup.unregistering",
		"session.register.begin", "session.register.locked")
	for _, e := range []struct{ actor, code string }{{"ea", "a"}, {"eb", "b"}} {
		s := sessions[e.code]
		code := e.code
		a := newActor(e.actor, func() any { d.doCleanupExact(code, s, nil); return nil })
		w.actors[e.actor] = a
		if err := a.advance("session.cleanup.begin"); err != nil {
			return swFault("%v", err)
		}
	}
	sb.client = daemonclient.NewClient(daemonclient.WithSocketPath(d.hub.SocketPath()))
	if err := sb.client.Connect(); err != nil {
		return swFault("connect: %v", err)
	}
	client := sb.client
	w.closers = append(w.closers, func() { _ = client.Close() })
	jc := newActor("jc", func() any {
		_, err := client.SessionRegister("c", "", sb.path, "sh", nil)
		return err
	})
	w.actors["jc"] = jc
	if err := jc.advance("session.register.begin"); err != nil {
		return swFault("%v", err)
	}
	return swOK()
}

func (sb *sessionEndBinding) perform(w *raceWorld, r swRequest) swReply {
	if r.Action == "startWork" {
		cw, err := w.d.hub.ProcessManager().StartCommand(context.Background(), goprocess.ProcessConfig{
			ID: "cw", ProjectPath: sb.path, WorkingDir: sb.path, Command: "sleep", Args: []string{"300"},
		})
		if err != nil {
			return swFault("start cw: %v", err)
		}
		sb.cw = cw
		return swDone()
	}
	a := w.actors[r.Instance]
	if a == nil {
		return swFault("no actor %s", r.Instance)
	}
	var target string
	switch {
	case r.Machine == "Join" && r.Action == "lock":
		target = "session.register.locked"
	case r.Machine == "Join" && r.Action == "register":
		target = "end"
	case r.Action == "lock":
		target = "session.cleanup.locked"
	case r.Action == "seesAnother" || r.Action == "seesNone":
		target = "session.cleanup.decided"
	case r.Action == "retire":
		target = "session.cleanup.unregistering"
	case r.Action == "unregisterA" || r.Action == "unregisterB":
		target = "end"
	default:
		return swFault("no binding for %s", r.Action)
	}
	if err := a.advance(target); err != nil {
		return swFault("%s %s: %v", r.Action, r.Instance, err)
	}
	if r.Machine == "Join" && target == "end" {
		if err, _ := a.result.(error); err != nil {
			return swFault("SESSION REGISTER c: %v", err)
		}
	}
	return swDone()
}

func (sb *sessionEndBinding) observe(w *raceWorld, machine, instance string) swReply {
	d := w.d
	switch machine {
	case "Gate":
		for _, n := range []string{"ea", "eb"} {
			switch w.actors[n].at {
			case "session.cleanup.locked", "session.cleanup.decided", "session.cleanup.unregistering":
				return swState("Held")
			}
		}
		if w.actors["jc"].at == "session.register.locked" {
			return swState("Held")
		}
		return swState("Free")
	case "Session":
		if _, ok := d.sessionRegistry.Get(instance); ok {
			return swState("Registered")
		}
		return swState("Gone")
	case "Work":
		if instance == "pw" {
			return swState(procState(sb.pw, "Unstarted"))
		}
		return swState(procState(sb.cw, "Unstarted"))
	case "Cleanup":
		switch w.actors[instance].at {
		case "session.cleanup.begin":
			return swState("Pending")
		case "session.cleanup.locked":
			return swState("Locked")
		case "session.cleanup.decided":
			// Kept and Last both wait here; the model tells them apart by what follows.
			return swState("Kept")
		case "session.cleanup.unregistering":
			return swState("Retired")
		case "end":
			return swState("Done")
		}
	case "Join":
		a := w.actors[instance]
		switch a.at {
		case "session.register.begin":
			return swState("Asked")
		case "session.register.locked":
			return swState("Locked")
		case "end":
			if sb.cw != nil {
				return swState("Working")
			}
			return swState("Joined")
		}
	}
	return swFault("no observation for %s %s", machine, instance)
}

// ---------------------------------------------------------------------------------------------------
// idle-exit-race

type idleExitBinding struct {
	protected bool
	watcher   *raceActor
	client    *daemonclient.Client
	clientAt  string // Away, Connected, Served, Refused
	pid       int
	stopped   bool
}

func (ib *idleExitBinding) reset(w *raceWorld, fixture string) swReply {
	if fixture != "isolated-daemon-idle" {
		return swReply{Result: "unsupported", Message: "fixture " + fixture}
	}
	d := newDriverDaemon(w, DaemonConfig{})
	_ = os.MkdirAll(filepath.Join(w.root, "proj"), 0o755)
	ib.clientAt, ib.pid, ib.stopped, ib.client = "Away", 0, false, nil
	armAll("daemon.idle.decided")
	// What the CLI's onIdle does (cancel the run context; main then calls Stop), done inline: the
	// watcher here is not one of the daemon's tracked goroutines, so Stop does not wait for it.
	d.SetOnIdle(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		_ = d.Stop(ctx)
	})
	ib.watcher = newActor("d", func() any { d.watchIdle(time.Millisecond, 20*time.Millisecond); return nil })
	w.actors["d"] = ib.watcher
	w.closers = append(w.closers, func() {
		if ib.client != nil {
			_ = ib.client.Close()
		}
	})
	return swOK()
}

func (ib *idleExitBinding) perform(w *raceWorld, r swRequest) swReply {
	switch r.Action {
	case "decide":
		if err := ib.watcher.advance("daemon.idle.decided"); err != nil {
			return swFault("decide: %v", err)
		}
	case "stop":
		if err := ib.watcher.advance("end"); err != nil {
			return swFault("stop: %v", err)
		}
		ib.stopped = true
		if ib.clientAt == "Connected" {
			ib.clientAt = "Dropped"
		}
	case "connect":
		ib.client = daemonclient.NewClient(daemonclient.WithSocketPath(w.d.hub.SocketPath()))
		if err := ib.client.Connect(); err != nil {
			return swFault("connect: %v", err)
		}
		ib.clientAt = "Connected"
	case "run", "refused":
		resp, err := ib.client.Run(hubproto.RunConfig{
			ID: "w", Path: filepath.Join(w.root, "proj"), Mode: "background", Command: "sleep", Args: []string{"300"},
		})
		if err != nil {
			ib.clientAt = "Refused"
			break
		}
		ib.clientAt = "Served"
		if pid, ok := resp["pid"].(float64); ok {
			ib.pid = int(pid)
		}
	default:
		return swFault("no binding for %s", r.Action)
	}
	return swDone()
}

func (ib *idleExitBinding) observe(w *raceWorld, machine, instance string) swReply {
	switch machine {
	case "Daemon":
		switch {
		case ib.stopped:
			return swState("Gone")
		case ib.watcher.at == "daemon.idle.decided":
			return swState("Exiting")
		}
		return swState("Serving")
	case "Client":
		return swState(ib.clientAt)
	case "Work":
		switch {
		case ib.pid == 0:
			return swState("None")
		case pidLive(ib.pid):
			return swState("Running")
		}
		return swState("Killed")
	}
	return swFault("no observation for %s %s", machine, instance)
}

// ---------------------------------------------------------------------------------------------------
// reload-proxy-race

// reloadProxyConfig links a proxy to the script dev, created for each URL dev prints.
const reloadProxyConfig = "proxies {\n    web {\n        script \"dev\"\n    }\n}\n"

type reloadProxyBinding struct {
	path, id string
	old      *goprocess.ManagedProcess
	loop     *seams.Parked // where the proxy event loop is parked
	replaced bool
}

func (xb *reloadProxyBinding) reset(w *raceWorld, fixture string) swReply {
	if fixture != "dev-running-url-event-taken" {
		return swReply{Result: "unsupported", Message: "fixture " + fixture}
	}
	path := normalizePath(filepath.Join(w.root, "proj"))
	if err := os.MkdirAll(path, 0o755); err != nil {
		return swFault("%v", err)
	}
	writeConfig(w.t, path, reloadProxyConfig)
	d := newDriverDaemon(w, DaemonConfig{StartupMonitorTimeout: 150 * time.Millisecond})
	*xb = reloadProxyBinding{path: path, id: makeProcessID(path, "dev")}
	w.unblock = func() {
		if xb.loop != nil {
			xb.loop.Release()
			xb.loop = nil
		}
	}
	if err := xb.start(d); err != nil {
		return swFault("dev did not start: %v", err)
	}
	old, err := d.hub.ProcessManager().Get(xb.id)
	if err != nil {
		return swFault("dev is not registered: %v", err)
	}
	xb.old = old
	seams.Arm("proxy.events.url.current", 1)
	seams.Arm("proxy.events.url.handled", 1)
	seams.Arm("reconcile.proxies.queued", 1)
	d.proxyEvents <- ProxyEvent{Type: URLDetected, ScriptID: xb.id, URL: "http://localhost:3002", Path: path, process: old}
	if xb.loop, err = seams.Expect(nil, "proxy.events.url.current", settleWindow); err != nil {
		return swFault("%v", err)
	}
	w.actors["rl"] = newActor("rl", func() any {
		return d.stopReconcileScript(context.Background(), "dev", path, false)
	})
	return swOK()
}

func (xb *reloadProxyBinding) start(d *Daemon) error {
	_, err := d.StartScript(context.Background(), StartScriptConfig{
		ProcessID: xb.id, ProjectPath: xb.path, WorkingDir: xb.path, Command: "sleep", Args: []string{"300"},
	})
	return err
}

func (xb *reloadProxyBinding) perform(w *raceWorld, r swRequest) swReply {
	rl := w.actors["rl"]
	switch r.Action {
	case "handle", "handleEnded":
		xb.loop.Release()
		xb.loop = nil
		var err error
		if xb.loop, err = seams.Expect(nil, "proxy.events.url.handled", settleWindow); err != nil {
			return swFault("handle: %v", err)
		}
	case "stop":
		if err := rl.advance("reconcile.proxies.queued"); err != nil {
			return swFault("stop: %v", err)
		}
	case "clean":
		w.unblock()
		if err := rl.advance("end"); err != nil {
			return swFault("clean: %v", err)
		}
		if rl.result != nil {
			return swFault("clean: %v", rl.result)
		}
	case "start":
		if err := xb.start(w.d); err != nil {
			return swFault("start: %v", err)
		}
		xb.replaced = true
	default:
		return swFault("no binding for %s", r.Action)
	}
	return swDone()
}

func (xb *reloadProxyBinding) observe(w *raceWorld, machine, _ string) swReply {
	at := w.actors["rl"].at
	switch machine {
	case "Reload":
		switch {
		case xb.replaced:
			return swState("Done")
		case at == "end":
			return swState("Cleaned")
		case at == "reconcile.proxies.queued":
			return swState("Queued")
		}
		return swState("Asked")
	case "Event":
		if xb.loop != nil && xb.loop.Point == "proxy.events.url.current" {
			return swState("Taken")
		}
		return swState("Handled")
	case "Script":
		cur, err := w.d.hub.ProcessManager().Get(xb.id)
		switch {
		case err != nil:
			return swState("Gone")
		case cur == xb.old:
			return swState("Old")
		}
		return swState("New")
	case "Proxy":
		if len(w.d.proxym.ListScoped(scope.Project(xb.path))) > 0 {
			return swState("OldPort")
		}
		return swState("Absent")
	}
	return swFault("no machine %s", machine)
}
