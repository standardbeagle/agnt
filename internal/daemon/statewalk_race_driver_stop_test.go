//go:build statewalk && linux

package daemon

import (
	"context"
	"os"
	"path/filepath"
	"time"

	"github.com/standardbeagle/agnt/internal/statewalk/proto"
	"github.com/standardbeagle/agnt/internal/statewalk/racedriver"
	goprocess "github.com/standardbeagle/go-cli-server/process"
)

// daemonStopBinding binds daemon-stop-race. The caller that comes first is inside go-cli-server, where no
// pause point can go, so the managed process holds it: it answers SIGTERM only once the file `release` exists.
type daemonStopBinding struct {
	work    *goprocess.ManagedProcess
	release string
	second  bool          // Daemon.Stop has called hub.Stop after the command did
	command chan struct{} // the SHUTDOWN command's hub.Stop, closed when it has returned; nil before it is called
}

// stopHeld is how long Daemon.Stop is watched for going past a hub that is still stopping. `finish` looks
// again for stopHeldAgain before it lets the process end. A daemon that goes on later than both is missed.
const (
	stopHeld      = 200 * time.Millisecond
	stopHeldAgain = 20 * time.Millisecond
)

func (sb *daemonStopBinding) reset(w *raceWorld, fixture string) proto.Reply {
	if fixture != "daemon-running-with-work" {
		return proto.Unsupported("fixture " + fixture)
	}
	// The grace is far past any scenario, so only `release` ends the process.
	d := newDriverDaemon(w, DaemonConfig{ProcessConfig: goprocess.ManagerConfig{GracefulTimeout: time.Minute}})
	*sb = daemonStopBinding{release: filepath.Join(w.root, "release")}
	ready := filepath.Join(w.root, "ready")
	// Both loops end after about five minutes, should the driver be killed.
	work, err := d.hub.ProcessManager().StartCommand(context.Background(), goprocess.ProcessConfig{
		ID: "work", ProjectPath: w.root, WorkingDir: w.root, Command: "sh",
		Args: []string{"-c", `trap 'j=0; while [ ! -e "$0" ] && [ $((j+=1)) -lt 30000 ]; do sleep 0.01; done; exit 0' TERM; : >"$1"; i=0; while [ $((i+=1)) -lt 6000 ]; do sleep 0.05; done`,
			sb.release, ready},
	})
	if err != nil {
		return racedriver.Fault("start the managed process: %v", err)
	}
	sb.work = work
	w.unblock = func() { _ = os.WriteFile(sb.release, nil, 0o600) }
	w.closers = append(w.closers, func() {
		if sb.command != nil {
			<-sb.command
		}
	})
	if !eventually(func() bool { _, err := os.Stat(ready); return err == nil }) {
		return racedriver.Fault("the managed process did not install its trap")
	}
	armAll("daemon.stop.hub", "daemon.stop.hub.answered", "daemon.stop.processes.stopped")
	m := newActor("m", func() any { return d.Stop(context.Background()) })
	w.actors["m"] = m
	if err := m.advance("daemon.stop.hub"); err != nil {
		return racedriver.Fault("%v", err)
	}
	return proto.OK()
}

// eventually polls for what the product has no event for.
func eventually(cond func() bool) bool {
	for deadline := time.Now().Add(settleWindow); time.Now().Before(deadline); time.Sleep(2 * time.Millisecond) {
		if cond() {
			return true
		}
	}
	return false
}

func (sb *daemonStopBinding) perform(w *raceWorld, r proto.Request) proto.Reply {
	m, hub := w.actors["m"], w.d.hub
	switch r.Action {
	case "command":
		sb.command = make(chan struct{})
		go func() { defer close(sb.command); _ = hub.Stop(context.Background()) }()
		if !eventually(hub.ProcessManager().IsShuttingDown) {
			return racedriver.Fault("command: the hub did not begin to stop its processes")
		}
	case "stopFirst":
		// It stays inside hub.Stop until the process ends.
		if err := m.Advance(stopHeld, "daemon.stop.hub.answered"); err == nil {
			return racedriver.Fault("stopFirst: the hub was stopped while the managed process ran")
		}
		if !eventually(hub.ProcessManager().IsShuttingDown) {
			return racedriver.Fault("stopFirst: the hub did not begin to stop its processes")
		}
	case "stopSecond":
		sb.second = true
		if sb.work.IsDone() {
			if err := m.advance("daemon.stop.processes.stopped"); err != nil {
				return racedriver.Fault("stopSecond: %v", err)
			}
			break
		}
		// It has to wait while the process runs, whether hub.Stop holds it or Daemon.Stop's own wait does.
		if err := m.Advance(stopHeld, "daemon.stop.processes.stopped"); err == nil && !sb.work.IsDone() {
			return racedriver.Fault("stopSecond: Daemon.Stop went on while the managed process ran")
		}
	case "finish":
		past := ""
		switch {
		case sb.second:
			past = "daemon.stop.processes.stopped"
		case sb.command == nil:
			past = "daemon.stop.hub.answered"
		}
		if past != "" && m.Advance(stopHeldAgain, past) == nil && !sb.work.IsDone() {
			return racedriver.Fault("finish: Daemon.Stop had gone on while the managed process ran")
		}
		w.unblock()
		select {
		case <-sb.work.Done():
		case <-time.After(settleWindow):
			return racedriver.Fault("finish: the managed process did not end")
		}
	case "exitAfterOwnStop", "exit":
		if err := m.advance("end"); err != nil {
			return racedriver.Fault("%s: %v", r.Action, err)
		}
		if err, _ := m.result.(error); err != nil {
			return racedriver.Fault("%s: Daemon.Stop: %v", r.Action, err)
		}
	default:
		return racedriver.Fault("no binding for %s", r.Action)
	}
	return proto.Done(nil)
}

func (sb *daemonStopBinding) observe(w *raceWorld, machine, instance string) proto.Reply {
	m, stopping := w.actors["m"], w.d.hub.ProcessManager().IsShuttingDown()
	switch machine {
	case "Hub":
		switch {
		case !stopping:
			return racedriver.State("Serving")
		case !sb.work.IsDone():
			return racedriver.State("Stopping")
		}
		return racedriver.State("Stopped")
	case "Main":
		switch {
		case m.at == "end":
			return racedriver.State("Exited")
		case sb.second:
			return racedriver.State("Second")
		case stopping && sb.command == nil:
			return racedriver.State("First")
		}
		return racedriver.State("Running")
	case "Work":
		switch {
		case !pidLive(sb.work.PID()):
			return racedriver.State("Stopped")
		case m.at == "end":
			return racedriver.State("Orphaned")
		}
		return racedriver.State("Running")
	}
	return racedriver.Fault("no observation for %s %s", machine, instance)
}
