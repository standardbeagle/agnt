//go:build statewalk && linux

package daemon

// Each test here forces one interleaving of a race the models in models/races/ describe, through the
// pause points of package seams (compiled only into this `statewalk` build), and checks the invariant the
// model states. Each failed before its fix, unless its comment says otherwise. A point added with a fix marks a place the code
// before it had too.
//
//	go test -tags statewalk -run 'TestRace' ./internal/daemon

import (
	"context"
	"fmt"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/scope"
	"github.com/standardbeagle/agnt/internal/seams"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
	goprocess "github.com/standardbeagle/go-cli-server/process"
	hubproto "github.com/standardbeagle/go-cli-server/protocol"
)

func raceWorldFor(t *testing.T) *raceWorld {
	t.Helper()
	seams.Reset()
	// The caller defers w.close: a deferred call runs before NewForTest's cleanup stops the daemon, so
	// the actors finish against a running daemon.
	return &raceWorld{t: t, root: t.TempDir(), actors: map[string]*raceActor{}}
}

func mustAdvance(t *testing.T, a *raceActor, targets ...string) {
	t.Helper()
	if err := a.advance(targets...); err != nil {
		t.Fatal(err)
	}
}

// tryAdvance is advance for a step that may block on a gate: it waits a short window, and a blocked
// actor stays where it is (it arrives at its next point once released; the caller advances it then).
func tryAdvance(a *raceActor, targets ...string) error {
	saved := settleWindow
	settleWindow = time.Second
	defer func() { settleWindow = saved }()
	return a.advance(targets...)
}

func liveProcs(t *testing.T, ps ...*goprocess.ManagedProcess) int {
	t.Helper()
	n := 0
	seen := map[*goprocess.ManagedProcess]bool{}
	for _, p := range ps {
		if p != nil && !seen[p] && pidLive(p.PID()) {
			n++
		}
		seen[p] = true
	}
	return n
}

// raceClient connects to the world's daemon, bound to no session.
func raceClient(t *testing.T, w *raceWorld) *daemonclient.Client {
	t.Helper()
	client := daemonclient.NewClient(daemonclient.WithSocketPath(w.d.hub.SocketPath()))
	if err := client.Connect(); err != nil {
		t.Fatal(err)
	}
	w.closers = append(w.closers, func() { _ = client.Close() })
	return client
}

// proc-restart-race: two PROC RESTARTs of one id, both resolved before either acts, the second sent
// through while the first is between its stop and its spawn. Before the per-process gate the second stopped nothing, deleted the first's new process from the
// registry and started a third: two lifetimes running, one of them reachable by nothing.
func TestRaceProcRestartTwiceLeavesOneRegisteredProcess(t *testing.T) {
	w := raceWorldFor(t)
	defer w.close()
	pb := &procRestartBinding{protected: true}
	if rep := pb.reset(w, "proc-dev-running"); rep.Result != "ok" {
		t.Fatalf("reset: %+v", rep)
	}
	r1, r2 := w.actors["r1"], w.actors["r2"]
	// r1 stops at removing: it has stopped the old lifetime and is about to drop it from the
	// registry. r2 is then sent through to the end. Under the per-process gate it parks at the gate
	// until r1 is done; without the gate it stops nothing, removes what r1 is about to replace and
	// spawns its own lifetime beside r1's.
	mustAdvance(t, r1, "proc.restart.removing")
	if err := tryAdvance(r2, "end"); err == nil {
		t.Logf("the second restart ran to the end while the first was mid-way")
	}
	mustAdvance(t, r1, "end")
	if r2.at != "end" {
		mustAdvance(t, r2, "end")
	}

	got1, _ := r1.result.(*goprocess.ManagedProcess)
	got2, _ := r2.result.(*goprocess.ManagedProcess)
	if got1 == nil || got2 == nil {
		t.Fatalf("restarts returned %v and %v", r1.result, r2.result)
	}
	cur, err := w.d.hub.ProcessManager().GetByPath(pb.id, pb.path)
	if err != nil {
		t.Fatalf("no process registered under %s after two restarts: %v", pb.id, err)
	}
	if n := liveProcs(t, pb.old, got1, got2, cur); n != 1 {
		t.Fatalf("%d processes of %s run after two restarts (want 1): the registry holds pid %d, the restarts returned pids %d and %d",
			n, pb.id, cur.PID(), got1.PID(), got2.PID())
	}
	if got1 != cur || got2 != cur {
		t.Fatalf("a restart returned a process the registry does not hold: registry pid %d, restarts %d and %d", cur.PID(), got1.PID(), got2.PID())
	}
}

// proxy-restart-race: two PROXY RESTARTs of one proxy, both resolved before either acts. Before the
// per-proxy gate the second found the old server already stopped, retired the incident owner and the
// admin entry of the first's new server, and lost the swap: the proxy ran with no owner, so every
// incident it raised was dropped.
func TestRaceProxyRestartTwiceKeepsTheOwner(t *testing.T) {
	w := raceWorldFor(t)
	defer w.close()
	xb := &proxyRestartBinding{protected: true}
	if rep := xb.reset(w, "proxy-px-running"); rep.Result != "ok" {
		t.Fatalf("reset: %+v", rep)
	}
	mustAdvance(t, w.actors["r1"], "end")
	mustAdvance(t, w.actors["r2"], "end")

	cur, ok := w.d.exactProxy(xb.id)
	if !ok || !cur.IsRunning() {
		t.Fatalf("proxy %s is not running after two restarts", xb.id)
	}
	if _, ok := w.d.incidentProxyOwner.Load(xb.id); !ok {
		t.Fatalf("proxy %s runs with no incident owner after two restarts: its incidents are dropped", xb.id)
	}
	if r2, ok := w.actors["r2"].result.(*proxy.ProxyServer); !ok || r2 != cur {
		t.Fatalf("the second restart answered %v, not the running proxy", w.actors["r2"].result)
	}
}

// proxy-restart-race: a PROXY STOP that resolved the proxy, landing between a restart's swap and its
// bookkeeping. Before the gate the stop stopped the new server by id and unpersisted it, then the
// restart persisted it again: a proxy nobody runs, brought back on the next daemon start.
func TestRaceProxyStopDuringRestartLeavesNothingPersisted(t *testing.T) {
	w := raceWorldFor(t)
	defer w.close()
	xb := &proxyRestartBinding{protected: true}
	if rep := xb.reset(w, "proxy-px-running"); rep.Result != "ok" {
		t.Fatalf("reset: %+v", rep)
	}
	r1, s1 := w.actors["r1"], w.actors["s1"]
	mustAdvance(t, r1, "proxy.restart.replaced")
	// The stop may not act while the restart is between its swap and its bookkeeping.
	if err := tryAdvance(s1, "end"); err == nil {
		t.Logf("the stop ran while the restart was mid-way")
	}
	mustAdvance(t, r1, "end")
	if s1.at != "end" {
		mustAdvance(t, s1, "end")
	}

	_, running := w.d.exactProxy(xb.id)
	persisted := false
	for _, pc := range w.d.stateMgr.GetProxies() {
		persisted = persisted || pc.ID == xb.id
	}
	_, owned := w.d.incidentProxyOwner.Load(xb.id)
	if running || persisted || owned {
		t.Fatalf("after stop and restart: running=%v persisted=%v owner=%v; a stopped proxy must leave none of them", running, persisted, owned)
	}
}

// session-end-race: both sessions of a project end at once and each scans the registry before either
// removes itself. Before the project gate each saw the other, neither retired the project, and its
// processes outlived every session.
func TestRaceTwoLastSessionsRetireTheProject(t *testing.T) {
	w := raceWorldFor(t)
	defer w.close()
	sb := &sessionEndBinding{protected: true}
	if rep := sb.reset(w, "project-two-sessions"); rep.Result != "ok" {
		t.Fatalf("reset: %+v", rep)
	}
	ea, eb := w.actors["ea"], w.actors["eb"]
	mustAdvance(t, ea, "session.cleanup.decided")
	// eb's scan must wait for ea to finish; before the gate it ran now, saw a, and kept the project.
	_ = tryAdvance(eb, "session.cleanup.decided")
	mustAdvance(t, ea, "end")
	for eb.at != "end" {
		mustAdvance(t, eb, "session.cleanup.locked", "session.cleanup.decided", "session.cleanup.unregistering", "end")
	}
	if _, ok := w.d.sessionRegistry.Get("a"); ok {
		t.Fatal("session a is still registered")
	}
	if _, ok := w.d.sessionRegistry.Get("b"); ok {
		t.Fatal("session b is still registered")
	}
	if pidLive(sb.pw.PID()) {
		t.Fatalf("the project's process (pid %d) runs with no session left: neither cleanup retired the project", sb.pw.PID())
	}
}

// session-end-race: the last session's cleanup has decided to retire the project when a new session of
// the project registers and starts work. Before the project gate the retirement stopped the new
// session's work.
func TestRaceJoinDuringLastSessionEndKeepsTheNewWork(t *testing.T) {
	w := raceWorldFor(t)
	defer w.close()
	sb := &sessionEndBinding{protected: true}
	if rep := sb.reset(w, "project-two-sessions"); rep.Result != "ok" {
		t.Fatalf("reset: %+v", rep)
	}
	ea, eb, jc := w.actors["ea"], w.actors["eb"], w.actors["jc"]
	mustAdvance(t, eb, "end") // b leaves first: a is still there
	mustAdvance(t, ea, "session.cleanup.decided")
	// c registers now; before the gate it did, and its work started before a's cleanup retired P.
	joined := tryAdvance(jc, "end") == nil
	if joined {
		if rep := sb.perform(w, swRequest{Machine: "Join", Action: "startWork", Instance: "jc"}); rep.Result != "done" {
			t.Fatalf("start c's work: %+v", rep)
		}
	}
	for ea.at != "end" {
		mustAdvance(t, ea, "session.cleanup.locked", "session.cleanup.decided", "session.cleanup.unregistering", "end")
	}
	if !joined {
		for jc.at != "end" {
			mustAdvance(t, jc, "session.register.locked", "end")
		}
		if rep := sb.perform(w, swRequest{Machine: "Join", Action: "startWork", Instance: "jc"}); rep.Result != "done" {
			t.Fatalf("start c's work: %+v", rep)
		}
	}
	if _, ok := w.d.sessionRegistry.Get("c"); !ok {
		t.Fatal("session c is not registered")
	}
	if !pidLive(sb.cw.PID()) {
		t.Fatalf("session c is registered and its work (pid %d) was stopped by a's cleanup", sb.cw.PID())
	}
}

// idle-exit-race: an idle daemon has decided to exit when a client connects and RUNs a process. Before
// the admission gate the RUN was answered with the started process, which the shutdown then killed.
func TestRaceIdleExitNeverKillsServedWork(t *testing.T) {
	w := raceWorldFor(t)
	defer w.close()
	ib := &idleExitBinding{protected: true}
	if rep := ib.reset(w, "isolated-daemon-idle"); rep.Result != "ok" {
		t.Fatalf("reset: %+v", rep)
	}
	if rep := ib.perform(w, swRequest{Action: "decide"}); rep.Result != "done" {
		t.Fatalf("decide: %+v", rep)
	}
	if rep := ib.perform(w, swRequest{Action: "connect"}); rep.Result != "done" {
		t.Fatalf("connect: %+v", rep)
	}
	resp, runErr := ib.client.Run(hubproto.RunConfig{
		ID: "w", Path: filepath.Join(w.root, "proj"), Mode: "background", Command: "sleep", Args: []string{"300"},
	})
	pid := 0
	if runErr == nil {
		if p, ok := resp["pid"].(float64); ok {
			pid = int(p)
		}
	}
	if rep := ib.perform(w, swRequest{Action: "stop"}); rep.Result != "done" {
		t.Fatalf("stop: %+v", rep)
	}
	if runErr == nil && !pidLive(pid) {
		t.Fatalf("RUN was answered with pid %d after the daemon decided to exit, and the exit killed it", pid)
	}
}

// session-end-race, session-host join: a session-host registers in the project while its last classic
// session's cleanup holds the "last session?" decision. Before the session-host path took the project
// gate it registered mid-way, and the cleanup went on to retire the project it had just joined.
func TestRaceSessionHostJoinWaitsForTheLastSessionsCleanup(t *testing.T) {
	w := raceWorldFor(t)
	defer w.close()
	sb := &sessionEndBinding{protected: true}
	if rep := sb.reset(w, "project-two-sessions"); rep.Result != "ok" {
		t.Fatalf("reset: %+v", rep)
	}
	armAll("sessionhost.create.locked")
	ea, eb := w.actors["ea"], w.actors["eb"]
	hc := newActor("hc", func() any {
		return w.d.registerSessionHostEntry(&Session{
			Code: "h", ProjectPath: sb.path, Command: "sh", StartedAt: time.Now(), LastSeen: time.Now(),
			Status: SessionStatusActive, Kind: SessionKindSessionHost,
		})
	})
	w.actors["hc"] = hc
	mustAdvance(t, eb, "end") // b leaves first: a is the last classic session
	mustAdvance(t, ea, "session.cleanup.decided")
	if err := tryAdvance(hc, "sessionhost.create.locked", "end"); err == nil {
		t.Fatalf("the session-host registered (at %s) while the project's last session's cleanup was mid-way", hc.at)
	}
	for ea.at != "end" {
		mustAdvance(t, ea, "session.cleanup.locked", "session.cleanup.decided", "session.cleanup.unregistering", "end")
	}
	for hc.at != "end" {
		mustAdvance(t, hc, "sessionhost.create.locked", "end")
	}
	if err, _ := hc.result.(error); err != nil {
		t.Fatalf("session-host register: %v", err)
	}
	if _, ok := w.d.sessionRegistry.Get("h"); !ok {
		t.Fatal("the session-host is not registered after the cleanup finished")
	}
}

// session-end-race, reconnect with no project: a re-registration naming no project keeps its existing
// entry's project, so it joins that project and must hold its gate. Before, it locked "" (nothing) and
// merged into the project while that project's last session's cleanup was mid-way.
func TestRaceReconnectWithNoProjectWaitsForTheProjectsCleanup(t *testing.T) {
	w := raceWorldFor(t)
	defer w.close()
	sb := &sessionEndBinding{protected: true}
	if rep := sb.reset(w, "project-two-sessions"); rep.Result != "ok" {
		t.Fatalf("reset: %+v", rep)
	}
	ea, eb, jc := w.actors["ea"], w.actors["eb"], w.actors["jc"]
	// The fixture parks c's register at session.register.begin, and one actor parks at a point at a
	// time: let it finish so the reconnect below can reach that point.
	mustAdvance(t, jc, "end")
	// r is already registered in the project; its client reconnects naming no project. (The fixture
	// parks session c's register, which holds c's session gate, so this uses another code.)
	c := &Session{Code: "r", ProjectPath: sb.path, Command: "sh", StartedAt: time.Now(), LastSeen: time.Now(), Status: SessionStatusActive}
	if err := w.d.sessionRegistry.Register(c); err != nil {
		t.Fatal(err)
	}
	client := sb.client
	rc := newActor("rc", func() any {
		_, err := client.SessionRegister("r", "", "", "sh", nil)
		return err
	})
	w.actors["rc"] = rc
	mustAdvance(t, eb, "end")
	mustAdvance(t, ea, "session.cleanup.locked")
	if err := tryAdvance(rc, "session.register.locked", "end"); err == nil {
		t.Fatalf("the no-project reconnect got past the project gate (at %s) while the project's cleanup held it", rc.at)
	}
	for ea.at != "end" {
		mustAdvance(t, ea, "session.cleanup.locked", "session.cleanup.decided", "session.cleanup.unregistering", "end")
	}
	for rc.at != "end" {
		mustAdvance(t, rc, "session.register.locked", "end")
	}
}

// autorestart-stop-race: a PROC STOP that lands while the auto-restart monitor has removed the crashed
// process and not yet started the new one. Before the monitor took the per-process gate, the stop found
// nothing under the id and answered "not found", and the monitor then started the process.
func TestRaceProcStopDuringAutoRestartLaunch(t *testing.T) {
	t.Run("full id", func(t *testing.T) { procStopDuringAutoRestartLaunch(t, func(id string) string { return id }) })
	// The client is bound to no session, so the name is looked up daemon-wide.
	t.Run("short name", func(t *testing.T) { procStopDuringAutoRestartLaunch(t, stripProcessPrefix) })
}

func procStopDuringAutoRestartLaunch(t *testing.T, stopArg func(id string) string) {
	w := raceWorldFor(t)
	defer w.close()
	d := newDriverDaemon(w, DaemonConfig{StartupMonitorTimeout: 150 * time.Millisecond})
	id, path, parked := parkRelaunch(t, w)

	client := raceClient(t, w)
	stop := newActor("stop", func() any {
		_, err := client.ProcStop(stopArg(id), false)
		return err
	})
	w.actors["stop"] = stop
	// The stop must wait for the launch: before the fix it answered here.
	if err := tryAdvance(stop, "end"); err == nil {
		t.Logf("the stop answered (%v) while the relaunch was mid-way", stop.result)
	}
	parked.Release()
	if stop.at != "end" {
		mustAdvance(t, stop, "end")
	}
	if err, _ := stop.result.(error); err != nil {
		t.Errorf("PROC STOP of a process being relaunched: %v", err)
	}

	assertStaysStopped(t, d, id, path)
}

// parkRelaunch starts dev under auto-restart. It crashes on its first run and
// stays up on its second; the monitor is parked having removed the first and
// not yet started the second.
func parkRelaunch(t *testing.T, w *raceWorld) (id, path string, parked *seams.Parked) {
	t.Helper()
	return parkRelaunchAt(t, w, "proc.autorestart.launching")
}

// parkRelaunchAt is parkRelaunch with the monitor parked at another point.
func parkRelaunchAt(t *testing.T, w *raceWorld, point string) (id, path string, parked *seams.Parked) {
	t.Helper()
	d := w.d
	path = normalizePath(w.root)
	id = makeProcessID(path, "dev")
	seams.Arm(point, 1)

	// dev crashes on its first run and stays up on its second.
	cfg := DefaultAutoRestartConfig()
	cfg.Enabled, cfg.RestartDelay = true, time.Millisecond
	marker := filepath.Join(w.root, "crashed-once")
	if _, err := d.StartScript(context.Background(), StartScriptConfig{
		ProcessID: id, ProjectPath: path, WorkingDir: path,
		Command: "sh", Args: []string{"-c", `[ -e "$0" ] && exec sleep 300; : >"$0"; exit 1`, marker},
		AutoRestart: true, AutoRestartConfig: &cfg,
	}); err != nil {
		t.Fatal(err)
	}
	parked, err := seams.Expect(nil, point, settleWindow)
	if err != nil {
		t.Fatal(err)
	}

	return id, path, parked
}

// assertStaysStopped waits for every auto-restart monitor to end, so nothing
// can start afterwards, and checks that dev does not run.
func assertStaysStopped(t *testing.T, d *Daemon, id, path string) {
	t.Helper()
	monitorsDone := make(chan struct{})
	go func() { d.autoRestarter.wg.Wait(); close(monitorsDone) }()
	select {
	case <-monitorsDone:
	case <-time.After(settleWindow):
		t.Errorf("the auto-restart monitor of %s still runs after the stop", id)
	}
	if cur, err := d.hub.ProcessManager().GetByPath(id, path); err == nil && pidLive(cur.PID()) {
		t.Errorf("process %s (pid %d) runs after the stop finished", id, cur.PID())
	}
}

// The stops that cover more than one named process, landing in the same place
// of a relaunch as in TestRaceProcStopDuringAutoRestartLaunch.
func TestRaceProjectStopsDuringAutoRestartLaunch(t *testing.T) {
	stops := map[string]func(d *Daemon, path string) error{
		"session end": func(d *Daemon, path string) error {
			s, _ := d.sessionRegistry.Get("s1")
			d.doCleanupExact("s1", s, nil)
			return nil
		},
		"stop all": func(d *Daemon, path string) error {
			d.StopAllResources(context.Background())
			return nil
		},
		"config reload": func(d *Daemon, path string) error {
			return d.stopReconcileScript(context.Background(), "dev", path, true)
		},
	}
	for name, stop := range stops {
		t.Run(name, func(t *testing.T) {
			w := raceWorldFor(t)
			defer w.close()
			d := newDriverDaemon(w, DaemonConfig{StartupMonitorTimeout: 150 * time.Millisecond})
			id, path, parked := parkRelaunch(t, w)
			if _, err := raceClient(t, w).SessionRegister("s1", "", path, "sh", nil); err != nil {
				t.Fatal(err)
			}
			a := newActor("stop", func() any { return stop(d, path) })
			w.actors["stop"] = a
			if err := tryAdvance(a, "end"); err == nil {
				t.Logf("the stop finished (%v) while the relaunch was mid-way", a.result)
			}
			parked.Release()
			if a.at != "end" {
				mustAdvance(t, a, "end")
			}
			if err, _ := a.result.(error); err != nil {
				t.Errorf("stop: %v", err)
			}
			assertStaysStopped(t, d, id, path)
			if name == "config reload" {
				// The stop was marked as planned before the relaunch finished,
				// so the process it then killed was reported as a crash.
				wait.Until(t, "the killed process to be recorded as stopped", func() bool {
					info, ok := d.processExitInfo.Get(id, path)
					return ok && info.Reason == "stopped"
				})
			}
		})
	}
}

// autorestart-prune-race: autostart prunes the scripts the config does not have, while dev is between two
// lifetimes. It used to take dev for stale: the relaunch still started the new process, with no
// registration and no script entry, and a session that ended before that did not find it.
func TestRaceAutostartPruneDuringAutoRestartLaunch(t *testing.T) {
	w := raceWorldFor(t)
	defer w.close()
	d := newDriverDaemon(w, DaemonConfig{StartupMonitorTimeout: 150 * time.Millisecond})
	id, path, parked := parkRelaunch(t, w)
	// Without waiting for the relaunch: the other scripts would wait too.
	d.registerAndStartScripts(context.Background(), &config.AgntConfig{}, path, &AutostartResult{}, nil)
	parked.Release()

	wait.Until(t, "the new process to run", func() bool {
		cur, err := d.hub.ProcessManager().GetByPath(id, path)
		return err == nil && pidLive(cur.PID())
	})
	if !d.autoRestarter.IsRegistered(id) {
		t.Error("the new process runs and auto-restart does not watch it")
	}
	if _, ok := d.scriptRegistry.Get("dev", path); !ok {
		t.Error("the new process runs and has no script entry")
	}
	d.StopAllResources(context.Background())
	assertStaysStopped(t, d, id, path)
}

// The other order: the prune comes first, while the crashed process waits for its relaunch.
// This held before the fix too: the prune has to withdraw the registration as well as take the gate.
func TestRaceAutostartPruneBeforeAutoRestartLaunch(t *testing.T) {
	w := raceWorldFor(t)
	defer w.close()
	d := newDriverDaemon(w, DaemonConfig{StartupMonitorTimeout: 150 * time.Millisecond})
	id, path, parked := parkRelaunchAt(t, w, "proc.autorestart.begin")
	d.registerAndStartScripts(context.Background(), &config.AgntConfig{}, path, &AutostartResult{}, nil)
	parked.Release()

	assertStaysStopped(t, d, id, path)
	if _, ok := d.scriptRegistry.Get("dev", path); ok {
		t.Error("the stale script entry is still there")
	}
}

// reload-proxy-race: an event of the old process that the proxy event loop handles late. The reload used
// to start the replacement without waiting for it. The exit event then found the script running and kept
// its proxies; a URL event created one. Both proxies pointed at the port the script no longer used.
func TestRaceReloadDropsProxiesBeforeTheReplacementStarts(t *testing.T) {
	for _, tc := range []struct {
		name, point string
		event       ProxyEventType
		giveUp      bool // the reload stops waiting before the loop gets to its cleanup
	}{
		{"exit event handled late", "proxy.events.stopped", ScriptStopped, false},
		{"url event half handled", "proxy.events.url.current", URLDetected, false},
		{"url event handled after the reload gave up", "proxy.events.url", URLDetected, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := raceWorldFor(t)
			defer w.close()
			path := normalizePath(w.root)
			writeConfig(t, path, reloadProxyConfig)
			d := newDriverDaemon(w, DaemonConfig{StartupMonitorTimeout: 150 * time.Millisecond})
			id := makeProcessID(path, "dev")
			start := func() {
				t.Helper()
				if _, err := d.StartScript(context.Background(), StartScriptConfig{
					ProcessID: id, ProjectPath: path, WorkingDir: path, Command: "sleep", Args: []string{"300"},
				}); err != nil {
					t.Fatal(err)
				}
			}
			start()
			old, err := d.hub.ProcessManager().Get(id)
			if err != nil {
				t.Fatal(err)
			}
			oldURL := ProxyEvent{Type: URLDetected, ScriptID: id, URL: "http://localhost:3002", Path: path, process: old}
			held := oldURL
			if tc.event == ScriptStopped {
				d.handleURLDetected(oldURL)
				if len(scriptProxyIDs(d, id)) != 1 {
					t.Fatal("dev has no proxy to begin with")
				}
				held = ProxyEvent{Type: ScriptStopped, ScriptID: id, KeepReadiness: true}
			}
			seams.Arm(tc.point, 1)
			d.proxyEvents <- held
			loop, err := seams.Expect(nil, tc.point, settleWindow)
			if err != nil {
				t.Fatal(err)
			}
			var once sync.Once
			release := func() { once.Do(loop.Release) }
			w.unblock = release

			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			seams.Arm("reconcile.proxies.queued", 1)
			stop := newActor("reload", func() any {
				return d.stopReconcileScript(ctx, "dev", path, false)
			})
			w.actors["reload"] = stop
			mustAdvance(t, stop, "reconcile.proxies.queued", "end")
			if stop.at != "end" {
				if tc.giveUp {
					cancel()
				} else {
					release()
				}
				mustAdvance(t, stop, "end")
			}
			if (stop.result != nil) != tc.giveUp {
				t.Fatalf("the stop returned %v", stop.result)
			}
			start()
			release()
			drainProxyEvents(t, d)

			if ids := scriptProxyIDs(d, id); len(ids) != 0 {
				t.Errorf("the replacement runs with the old process's proxies %v", ids)
			}
			if ps := d.proxym.ListScoped(scope.Project(path)); len(ps) != 0 {
				t.Errorf("a proxy to %s still runs beside the replacement", ps[0].TargetURL)
			}
			// The replacement's own URL still gets its proxy.
			cur, err := d.hub.ProcessManager().Get(id)
			if err != nil {
				t.Fatal(err)
			}
			d.handleURLDetected(ProxyEvent{Type: URLDetected, ScriptID: id, URL: "http://localhost:3003", Path: path, process: cur})
			if ids := scriptProxyIDs(d, id); len(ids) != 1 {
				t.Errorf("the replacement's URL gave it the proxies %v, want one", ids)
			}
		})
	}
}

// The cleanup after a script's stop used to unlink every proxy the script had by the time it finished,
// also one a replacement got while the old ones were being stopped. Later stops then did not reach it.
func TestRaceScriptStopKeepsTheReplacementsProxyLinked(t *testing.T) {
	w := raceWorldFor(t)
	defer w.close()
	d := newDriverDaemon(w, DaemonConfig{})
	const id = "stopped-script"
	d.trackScriptProxy(id, "old-proxy")
	seams.Arm("proxy.events.stopped.proxies", 1)
	d.emitScriptStopped(id)
	loop, err := seams.Expect(nil, "proxy.events.stopped.proxies", settleWindow)
	if err != nil {
		t.Fatal(err)
	}
	// The replacement's proxies. One prints the old URL again, so it has the old id.
	d.trackScriptProxy(id, "old-proxy")
	d.trackScriptProxy(id, "new-proxy")
	loop.Release()
	drainProxyEvents(t, d)
	if ids := scriptProxyIDs(d, id); len(ids) != 2 {
		t.Errorf("linked proxies %v, want the replacement's old-proxy and new-proxy", ids)
	}
}

// The config is reloaded between the fallback check's read of it and the
// creation of the proxy: the reload finds no proxy to replace.
func TestRaceFallbackCheckSeesAReloadDuringCreation(t *testing.T) {
	for _, tc := range []struct{ name, reloaded, target string }{
		{"proxy removed", "scripts {\n    dev {\n        run \"true\"\n    }\n}\n", ""},
		{"fallback-port changed", "proxies {\n    web {\n        script \"dev\"\n        fallback-port 18092\n    }\n}\n", "http://localhost:18092"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := raceWorldFor(t)
			defer w.close()
			d := newDriverDaemon(w, DaemonConfig{})
			d.fallbackCheckDelay = time.Hour // the reload's own check must not fire during the test
			dir := normalizePath(t.TempDir())
			writeFallbackConfig(t, dir, "web", "dev", 18091)

			seams.Arm("proxy.events.fallback.current", 1)
			d.proxyEvents <- ProxyEvent{
				Type: FallbackPortCheck, ScriptID: makeProcessID(dir, "dev"), ProxyName: "web", Path: dir,
				Config: &config.ProxyConfig{Script: "dev", FallbackPort: 18091},
			}
			check, err := seams.Expect(nil, "proxy.events.fallback.current", settleWindow)
			if err != nil {
				t.Fatal(err)
			}
			writeConfig(t, dir, tc.reloaded)
			if _, err := d.ReconcileProjectConfig(t.Context(), dir); err != nil {
				t.Fatal(err)
			}
			check.Release()
			drainProxyEvents(t, d)

			target := ""
			if p, ok := d.exactProxy(makeProcessID(dir, "web")); ok {
				target = p.Stats().TargetURL
			}
			if target != tc.target {
				t.Errorf("fallback proxy targets %q, want %q", target, tc.target)
			}
			want := 0
			if tc.target != "" {
				want = 1
			}
			if ids := scriptProxyIDs(d, makeProcessID(dir, "dev")); len(ids) != want {
				t.Errorf("linked proxies %v, want %d", ids, want)
			}
		})
	}
}

// The same for a proxy created for a detected URL. An unprotected daemon keeps
// the proxy with the old config until the next edit.
func TestRaceDetectedURLSeesAReloadDuringCreation(t *testing.T) {
	const web = "proxies {\n    web {\n        script \"dev\"\n        max-log-size %d\n    }\n}\n"
	for _, tc := range []struct {
		name, reloaded string
		want           int
	}{
		{"proxy removed", "scripts {\n    dev {\n        run \"true\"\n    }\n}\n", 0},
		{"proxy changed", fmt.Sprintf(web, 222), 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := raceWorldFor(t)
			defer w.close()
			d := newDriverDaemon(w, DaemonConfig{})
			dir := normalizePath(t.TempDir())
			scriptID := makeProcessID(dir, "dev")
			writeConfig(t, dir, fmt.Sprintf(web, 111))

			seams.Arm("proxy.events.url.config", 1)
			d.proxyEvents <- ProxyEvent{Type: URLDetected, ScriptID: scriptID, URL: "http://localhost:18093", Path: dir}
			loop, err := seams.Expect(nil, "proxy.events.url.config", settleWindow)
			if err != nil {
				t.Fatal(err)
			}
			writeConfig(t, dir, tc.reloaded)
			if _, err := d.ReconcileProjectConfig(t.Context(), dir); err != nil {
				t.Fatal(err)
			}
			loop.Release()
			drainProxyEvents(t, d)

			ps := d.proxym.ListScoped(scope.Project(dir))
			if ids := scriptProxyIDs(d, scriptID); len(ps) != tc.want || len(ids) != tc.want {
				t.Fatalf("%d proxies run and %v are linked, want %d", len(ps), ids, tc.want)
			}
			if tc.want == 0 {
				return
			}
			cfg, err := d.loadExecutionConfig(t.Context(), dir)
			if err != nil {
				t.Fatal(err)
			}
			got, _ := d.proxyConfigs.Load(ps[0].ID)
			if got != (configuredProxy{name: "web", signature: proxySignature(cfg.Proxies["web"])}) {
				t.Errorf("the proxy runs with %v, not with the reloaded config", got)
			}
		})
	}
}

func TestRaceScriptStopsDuringReloadURLReplay(t *testing.T) {
	w := raceWorldFor(t)
	defer w.close()
	d := newDriverDaemon(w, DaemonConfig{})
	dir := normalizePath(w.root)
	id := makeProcessID(dir, "dev")
	pm := d.hub.ProcessManager()
	proc, err := pm.StartCommand(t.Context(), goprocess.ProcessConfig{
		ID: id, ProjectPath: dir, Command: "sh",
		Args: []string{"-c", "echo http://localhost:18095; exec tail -f /dev/null"},
	})
	if err != nil {
		t.Fatal(err)
	}
	wait.Until(t, "dev URL to be tracked", func() bool {
		d.urlTracker.scanProcess(proc)
		return len(d.urlTracker.GetURLs(id)) == 1
	})
	drainProxyEvents(t, d)

	writeConfig(t, dir, "proxies {\n    web {\n        script \"dev\"\n    }\n}\n")
	seams.Arm("proxy.events.url.create", 1)
	reload := newActor("reload", func() any {
		_, err := d.ReconcileProjectConfig(t.Context(), dir)
		return err
	})
	w.actors["reload"] = reload
	mustAdvance(t, reload, "proxy.events.url.create")
	if err := pm.StopProcess(t.Context(), proc); err != nil {
		t.Fatal(err)
	}
	d.proxyEvents <- ProxyEvent{Type: ScriptStopped, ScriptID: id}
	drainProxyEvents(t, d)
	mustAdvance(t, reload, "end")
	if reload.result != nil {
		t.Fatal(reload.result)
	}

	ps := d.proxym.ListScoped(scope.Project(dir))
	if ids := scriptProxyIDs(d, id); len(ps) != 0 || len(ids) != 0 {
		t.Errorf("%d proxies run and %v are linked after dev stopped", len(ps), ids)
	}
	if started := startupEvents(d, id, "proxy_started"); len(started) != 0 {
		t.Errorf("reported a proxy start after dev stopped: %s", started[0].Message)
	}
}

// A reload replays a URL while the event loop creates the proxy for it. The loop's creation failed then,
// and the user was told that the proxy, which ran, could not be created.
func TestRaceURLReplayedDuringCreation(t *testing.T) {
	w := raceWorldFor(t)
	defer w.close()
	d := newDriverDaemon(w, DaemonConfig{})
	dir := normalizePath(t.TempDir())
	writeConfig(t, dir, "proxies {\n    web {\n        script \"dev\"\n    }\n}\n")
	event := ProxyEvent{Type: URLDetected, ScriptID: makeProcessID(dir, "dev"), URL: "http://localhost:18094", Path: dir}

	seams.Arm("proxy.events.url.create", 1)
	d.proxyEvents <- event
	loop, err := seams.Expect(nil, "proxy.events.url.create", settleWindow)
	if err != nil {
		t.Fatal(err)
	}
	reload := newActor("reload", func() any { d.handleURLDetected(event); return nil })
	w.actors["reload"] = reload
	_ = tryAdvance(reload, "end") // waits for the loop
	loop.Release()
	drainProxyEvents(t, d)
	if reload.at != "end" {
		mustAdvance(t, reload, "end")
	}

	if failed := startupEvents(d, event.ScriptID, "proxy_creation_failed"); len(failed) != 0 {
		t.Errorf("reported as failed: %s", failed[0].Message)
	}
	ps := d.proxym.ListScoped(scope.Project(dir))
	if ids := scriptProxyIDs(d, event.ScriptID); len(ps) != 1 || len(ids) != 1 {
		t.Errorf("%d proxies run and %v are linked, want one", len(ps), ids)
	}
}

// The reload is about to stop a proxy when another takes its id. One that has
// the new config must stay, one restarted with the old config must go.
func TestRaceReloadStopsTheOutdatedProxyOnly(t *testing.T) {
	for _, tc := range []struct {
		name    string
		replace func(t *testing.T, d *Daemon, old *proxy.ProxyServer, check ProxyEvent)
		target  string
	}{
		{"replaced by the fallback check", func(t *testing.T, d *Daemon, old *proxy.ProxyServer, check ProxyEvent) {
			if err := d.stopExactProxy(d.ctx, old); err != nil {
				t.Error(err)
			}
			d.proxyEvents <- check
			drainProxyEvents(t, d)
		}, "http://localhost:18092"},
		{"restarted with the old config", func(t *testing.T, d *Daemon, old *proxy.ProxyServer, _ ProxyEvent) {
			cfg := proxy.ProxyConfig{ID: old.ID, TargetURL: "http://localhost:18091", ListenPort: -1, Path: old.Path}
			if _, err := d.proxym.Replace(d.ctx, old, cfg, nil); err != nil {
				t.Error(err)
			}
		}, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := raceWorldFor(t)
			defer w.close()
			d := newDriverDaemon(w, DaemonConfig{})
			d.fallbackCheckDelay = time.Hour // the reload's own check must not fire during the test
			dir := normalizePath(t.TempDir())
			scriptID, id := makeProcessID(dir, "dev"), makeProcessID(dir, "web")
			check := ProxyEvent{
				Type: FallbackPortCheck, ScriptID: scriptID, ProxyName: "web", Path: dir,
				Config: &config.ProxyConfig{Script: "dev", FallbackPort: 18091},
			}
			writeFallbackConfig(t, dir, "web", "dev", 18091)
			d.proxyEvents <- check
			drainProxyEvents(t, d)
			old, ok := d.exactProxy(id)
			if !ok {
				t.Fatal("no fallback proxy")
			}

			writeFallbackConfig(t, dir, "web", "dev", 18092)
			seams.Arm("reconcile.proxies.stop", 1)
			reloaded := make(chan error, 1)
			go func() {
				_, err := d.ReconcileProjectConfig(context.Background(), dir)
				reloaded <- err
			}()
			reload, err := seams.Expect(nil, "reconcile.proxies.stop", settleWindow)
			if err != nil {
				t.Fatal(err)
			}
			tc.replace(t, d, old, check)
			reload.Release()
			select {
			case err := <-reloaded:
				if err != nil {
					t.Errorf("reload: %v", err)
				}
			case <-time.After(settleWindow):
				t.Fatal("the reload did not finish")
			}

			target, want := "", 0
			if p, ok := d.exactProxy(id); ok {
				target = p.Stats().TargetURL
			}
			if target != tc.target {
				t.Errorf("proxy targets %q, want %q", target, tc.target)
			}
			if tc.target != "" {
				want = 1
			}
			_, known := d.proxyConfigs.Load(id)
			if ids := scriptProxyIDs(d, scriptID); known != (want == 1) || len(ids) != want {
				t.Errorf("config known: %v, linked proxies %v, want %d", known, ids, want)
			}
		})
	}
}

// drainProxyEvents returns once the proxy event loop has handled everything queued so far.
func drainProxyEvents(t *testing.T, d *Daemon) {
	t.Helper()
	handled := make(chan struct{})
	d.proxyEvents <- ProxyEvent{Type: ScriptStopped, ScriptID: "no-such-script", handled: handled}
	select {
	case <-handled:
	case <-time.After(settleWindow):
		t.Fatal("the proxy event loop did not handle its queue")
	}
}

// The project's last session ends while its autostart is about to store its errors as alerts. They were
// stored after the end had cleared the project's alerts, and the next session found them.
func TestRaceSessionEndAgainstAutostartAlerts(t *testing.T) {
	w := raceWorldFor(t)
	defer w.close()
	d := newDriverDaemon(w, DaemonConfig{})
	dir := normalizePath(w.root)
	writeConfig(t, dir, "proxies {") // does not parse
	if err := d.sessionRegistry.Register(&Session{
		Code: "last", ProjectPath: dir, Command: "claude", StartedAt: time.Now(), LastSeen: time.Now(), Status: SessionStatusActive,
	}); err != nil {
		t.Fatal(err)
	}
	seams.Arm("autostart.alerts.current", 1)
	run := newActor("autostart", func() any {
		<-d.autostartManager.GetOrCreate(dir, d.makeAutostartStartFn(dir, dir, "last")).Done()
		return nil
	})
	end := newActor("session end", func() any { d.CleanupSessionResources("last"); return nil })
	w.actors["run"], w.actors["end"] = run, end

	mustAdvance(t, run, "autostart.alerts.current")
	_ = tryAdvance(end, "end") // waits for the alerts, which it then clears
	mustAdvance(t, run, "end")
	if end.at != "end" {
		mustAdvance(t, end, "end")
	}
	if _, ok := d.sessionRegistry.Get("last"); ok {
		t.Fatal("the session is still registered")
	}
	if n := d.alertStore.Len(); n != 0 {
		t.Errorf("%d alerts are left for the next session", n)
	}
}

// proxy-reap-race: a session of the project registers after the reap of a restored proxy found none and
// before it stops the proxy. Without the project gate the session registered, and then lost the proxy.
func TestRaceProxyReapAgainstReturningSession(t *testing.T) {
	w := raceWorldFor(t)
	defer w.close()
	d := newDriverDaemon(w, DaemonConfig{EnableStatePersistence: true, StatePath: filepath.Join(w.root, "state.json")})
	path, err := restoredProxy(w, d)
	if err != nil {
		t.Fatal(err)
	}
	client := raceClient(t, w)
	armAll("proxy.reap.decided")
	reap := newActor("reap", func() any { d.reapUnclaimed(map[string]string{"web": path}); return nil })
	w.actors["reap"] = reap
	mustAdvance(t, reap, "proxy.reap.decided")

	join := newActor("join", func() any {
		_, err := client.SessionRegister("s1", "", path, "sh", nil)
		return err
	})
	w.actors["join"] = join
	joinedFirst := tryAdvance(join, "end") == nil
	mustAdvance(t, reap, "end")
	if !joinedFirst {
		mustAdvance(t, join, "end")
	}
	if err, _ := join.result.(error); err != nil {
		t.Fatalf("SESSION REGISTER: %v", err)
	}
	if _, running := d.exactProxy("web"); joinedFirst && !running {
		t.Error("the session registered and its project's proxy was then reaped as unclaimed")
	}
}

func TestRaceAutostartPruneAfterRestartLookup(t *testing.T) {
	w := raceWorldFor(t)
	defer w.close()
	d := newDriverDaemon(w, DaemonConfig{StartupMonitorTimeout: 150 * time.Millisecond})
	id, path, parked := parkRelaunchAt(t, w, "proc.autorestart.begin")
	defer parked.Release()
	proc, err := d.hub.ProcessManager().GetByPath(id, path)
	if err != nil {
		t.Fatal(err)
	}

	seams.Arm("proc.restart.begin", 1)
	restart := newActor("restart", func() any {
		_, err := d.restartProcess(context.Background(), proc, "")
		return err
	})
	w.actors["restart"] = restart
	mustAdvance(t, restart, "proc.restart.begin")
	d.registerAndStartScripts(context.Background(), &config.AgntConfig{}, path, &AutostartResult{}, nil)
	mustAdvance(t, restart, "end")
	if restart.result != goprocess.ErrProcessNotFound {
		t.Fatalf("restart returned %v, want process not found", restart.result)
	}
}
