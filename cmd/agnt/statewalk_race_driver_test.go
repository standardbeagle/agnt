//go:build statewalk && linux

package main

// The statewalk driver for models/races/daemon-replace-race.kdl (models/README.md "The race driver"). It skips
// unless AGNT_RACE_DRIVER=1.
//
//	go test -c -tags statewalk -o models/out/bin/race-driver-agnt ./cmd/agnt
//	go build -o models/out/bin/replace/agnt ./cmd/agnt
//	statewalk run models/races/daemon-replace-race.kdl <features> --driver "env AGNT_RACE_DRIVER=1 \
//	    AGNT_BIN=$PWD/models/out/bin/replace/agnt models/out/bin/race-driver-agnt -test.run=^TestStatewalkRaceDriver$"
//
// Every actor is a process. Both daemons and the other client are AGNT_BIN, a normal build. The restart is this
// test binary running daemonLifecycle.restart, parked at pause points. What the old daemon manages holds it
// between "listener closed" and "exited": a script that answers SIGTERM only once the file `release` exists.

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/statewalk/proto"
	"github.com/standardbeagle/agnt/internal/statewalk/racedriver"
)

const (
	replaceAsked    = "daemon.retire.asked"
	replaceStarting = "daemon.restart.starting"

	replaceSocketEnv = "AGNT_RACE_REPLACE_SOCKET"

	// replaceBound is the restart's exitTimeout here, DaemonStopBound in the product. Every step that finds the
	// old daemon "Stopping" has to come within it.
	replaceBound = 10 * time.Second
	// replaceStart is how long the start may take: go-cli-server's start check gives a daemon that is still
	// stopping 30s before it kills it, which is what the start of a broken restart does.
	replaceStart = 45 * time.Second
)

func TestStatewalkRaceDriver(t *testing.T) {
	racedriver.Main(t, "agnt-race-driver-agnt", func(model string) racedriver.Reset {
		switch model {
		// statewalk calls the variant "x" of a model "<model>-x". The variants fit a build with their fault put back.
		case "daemon-replace-race", "daemon-replace-race-silent-socket", "daemon-replace-race-unprotected":
			return newReplaceWorld
		}
		return nil
	})
}

type replaceWorld struct {
	agnt, dir, sock, release string

	old       *exec.Cmd
	oldExited chan struct{} // closed once it has been reaped
	work      int           // pid of the process the old daemon manages
	asked     time.Time     // when the old daemon had been sent SHUTDOWN

	restart *racedriver.Process
	at      string // where the restart is parked; "end" once it returned
	gaveUp  bool   // it returned a failure
}

func newReplaceWorld(fixture string) (racedriver.World, proto.Reply) {
	if fixture != "daemon-running-with-work" {
		return nil, proto.Unsupported("fixture " + fixture)
	}
	agnt := os.Getenv("AGNT_BIN")
	if !filepath.IsAbs(agnt) {
		return nil, racedriver.Fault("AGNT_BIN=%q: want the absolute path of the agnt to drive", agnt)
	}
	dir, err := os.MkdirTemp("", "sw") // short: it holds a Unix socket
	if err != nil {
		return nil, racedriver.Fault("%v", err)
	}
	w := &replaceWorld{agnt: agnt, dir: dir, sock: filepath.Join(dir, "d.sock"), release: filepath.Join(dir, "release"),
		oldExited: make(chan struct{})}
	if err := w.start(); err != nil {
		return w, racedriver.Fault("%v", err)
	}
	return w, proto.OK()
}

// start brings up the old daemon with its managed process, and the restart, which waits for its first step.
func (w *replaceWorld) start() error {
	// Every process of this world inherits these.
	for name, value := range map[string]string{
		"XDG_CONFIG_HOME": filepath.Join(w.dir, "config"),
		"XDG_STATE_HOME":  filepath.Join(w.dir, "state"),
		"XDG_RUNTIME_DIR": w.dir,
		// Should this driver be killed, its daemons end by themselves.
		"AGNT_DAEMON_IDLE_EXIT": "2m",
		"AGNT_PUBLIC_ADDR":      "",
	} {
		if err := os.Setenv(name, value); err != nil {
			return err
		}
	}
	// The grace is far past any scenario, so only `release` ends the managed process.
	config := filepath.Join(w.dir, "config", "agnt")
	if err := os.MkdirAll(config, 0o700); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(config, "config.kdl"), []byte("settings {\n    graceful-timeout 3600\n}\n"), 0o600); err != nil {
		return err
	}

	w.old = exec.Command(w.agnt, "daemon", "start", "--socket", w.sock)
	w.old.Dir, w.old.Stderr = w.dir, os.Stderr
	if err := w.old.Start(); err != nil {
		w.old = nil
		return fmt.Errorf("start the old daemon: %w", err)
	}
	go func() {
		defer close(w.oldExited)
		_ = w.old.Wait()
	}()
	if !replaceEventually(func() bool { return daemonclient.IsRunning(w.sock) }) {
		return errors.New("the old daemon does not answer")
	}

	ready := filepath.Join(w.dir, "ready")
	client := daemonclient.NewClient(daemonclient.WithSocketPath(w.sock))
	if err := client.Connect(); err != nil {
		return err
	}
	defer client.Close()
	// Both loops end after about five minutes, should the driver be killed.
	if _, err := client.ProcRun("work", daemonclient.ProcRunConfig{
		ProjectPath: w.dir, Cwd: w.dir, Command: "sh",
		Args: []string{"-c", `trap 'j=0; while [ ! -e "$0" ] && [ $((j+=1)) -lt 30000 ]; do sleep 0.01; done; exit 0' TERM; echo $$ >"$1.tmp"; mv "$1.tmp" "$1"; i=0; while [ $((i+=1)) -lt 6000 ]; do sleep 0.05; done`,
			w.release, ready},
	}); err != nil {
		return fmt.Errorf("start the managed process: %w", err)
	}
	if !replaceEventually(func() bool {
		data, err := os.ReadFile(ready)
		if err == nil {
			w.work, err = strconv.Atoi(strings.TrimSpace(string(data)))
		}
		return err == nil
	}) {
		return errors.New("the managed process did not install its trap")
	}

	var err error
	w.restart, err = racedriver.StartProcess("TestStatewalkRestart", w.dir, replaceSocketEnv+"="+w.sock)
	return err
}

// replaceEventually polls for what another process does and reports no event for.
func replaceEventually(cond func() bool) bool {
	for deadline := time.Now().Add(racedriver.SettleWindow); time.Now().Before(deadline); time.Sleep(5 * time.Millisecond) {
		if cond() {
			return true
		}
	}
	return false
}

func (w *replaceWorld) oldAlive() bool {
	select {
	case <-w.oldExited:
		return false
	default:
		return true
	}
}

// answering is the pid of the daemon that answers on the socket, 0 when none does.
func (w *replaceWorld) answering() int {
	if !daemonclient.IsRunning(w.sock) {
		return 0
	}
	return daemonclient.DaemonPID(w.sock)
}

// next is the pid of a daemon other than the old one that answers on the socket, 0 when there is none.
func (w *replaceWorld) next() int {
	if pid := w.answering(); pid != w.old.Process.Pid {
		return pid
	}
	return 0
}

func (w *replaceWorld) Perform(r proto.Request) proto.Reply {
	if err := w.perform(r.Action); err != nil {
		return racedriver.Fault("%s: %v", r.Action, err)
	}
	return proto.Done(nil)
}

func (w *replaceWorld) perform(action string) error {
	switch action {
	case "send", "seesGone", "giveUp", "start":
		before := w.next()
		at, err := w.restart.Ask(action)
		if at != "" {
			w.at = at
		}
		if err != nil {
			return err
		}
		switch action {
		case "send":
			w.asked = time.Now()
			// The daemon answers the command first and closes its listener after.
			if !replaceEventually(func() bool { return !daemonclient.IsRunning(w.sock) }) {
				return errors.New("the old daemon still answers on the socket")
			}
		case "giveUp":
			w.gaveUp = true
		case "start":
			if now := w.next(); now == 0 || (before != 0 && now != before) {
				return fmt.Errorf("the restart is done and daemon %d answers; before it, %d did (0: none)", now, before)
			}
		}
		return nil
	case "finish":
		if err := os.WriteFile(w.release, nil, 0o600); err != nil {
			return err
		}
		select {
		case <-w.oldExited:
			return nil
		case <-time.After(racedriver.SettleWindow):
			return errors.New("the old daemon did not exit once its managed process could")
		}
	case "hang":
		select {
		case <-w.oldExited:
			return errors.New("the old daemon exited while its managed process was held")
		case <-time.After(time.Until(w.asked.Add(replaceBound))):
			return nil
		}
	case "otherClientStarts":
		ctx, cancel := context.WithTimeout(context.Background(), racedriver.SettleWindow)
		defer cancel()
		if out, err := exec.CommandContext(ctx, w.agnt, "daemon", "ensure", "--socket", w.sock).CombinedOutput(); err != nil {
			return fmt.Errorf("%w: %s", err, out)
		}
		return nil
	}
	return errors.New("no binding")
}

func (w *replaceWorld) Observe(machine, instance string) proto.Reply {
	old := w.observeOld()
	switch machine {
	case "Old":
		return racedriver.State(old)
	case "Next":
		if w.next() != 0 {
			return racedriver.State("Answering")
		}
		return racedriver.State("None")
	case "Work":
		switch {
		case !daemonclient.ProcessAlive(w.work):
			return racedriver.State("Stopped")
		case !w.oldAlive():
			return racedriver.State("Orphaned")
		case old == "Hung":
			return racedriver.State("Held")
		}
		return racedriver.State("Running")
	case "Restart":
		switch {
		case w.at == "":
			return racedriver.State("Asked")
		case w.at == replaceAsked:
			return racedriver.State("Sent")
		case w.at == replaceStarting:
			return racedriver.State("Starting")
		case w.at == "end" && w.gaveUp:
			return racedriver.State("GaveUp")
		case w.at == "end":
			return racedriver.State("Done")
		}
		return racedriver.Fault("the restart is at %q", w.at)
	}
	return racedriver.Fault("no observation for %s %s", machine, instance)
}

func (w *replaceWorld) observeOld() string {
	if !w.oldAlive() {
		if w.old.ProcessState.Success() {
			return "Exited"
		}
		return "Killed"
	}
	switch {
	case w.answering() == w.old.Process.Pid:
		return "Serving"
	case !w.asked.IsZero() && time.Since(w.asked) >= replaceBound:
		return "Hung"
	}
	return "Stopping"
}

func (w *replaceWorld) Close() {
	// The restart first, so that it starts nothing more.
	if w.restart != nil {
		w.restart.Kill()
	}
	_ = os.WriteFile(w.release, nil, 0o600)
	if w.old != nil {
		if w.asked.IsZero() {
			_ = w.old.Process.Signal(syscall.SIGTERM) // not to one that is stopping: it would die of it, mid-stop
		}
		select {
		case <-w.oldExited:
		case <-time.After(racedriver.SettleWindow):
			fmt.Fprintln(os.Stderr, "race-driver: the old daemon did not exit, killing it")
			_ = w.old.Process.Kill()
			<-w.oldExited
		}
	}
	// A new daemon is no child of this process. The socket's path, which no other world has, names it.
	if !replaceEventually(func() bool {
		pids := processesNaming(w.sock)
		for _, pid := range pids {
			_ = syscall.Kill(pid, syscall.SIGKILL)
		}
		return len(pids) == 0
	}) {
		fmt.Fprintf(os.Stderr, "race-driver: left running on %s: %v\n", w.sock, processesNaming(w.sock))
	}
	if daemonclient.ProcessAlive(w.work) && !replaceEventually(func() bool { return !daemonclient.ProcessAlive(w.work) }) {
		fmt.Fprintf(os.Stderr, "race-driver: the managed process %d was left running, killing it\n", w.work)
		_ = syscall.Kill(w.work, syscall.SIGKILL)
	}
	_ = os.RemoveAll(w.dir)
}

// processesNaming returns the live processes with sock among their arguments.
func processesNaming(sock string) []int {
	files, _ := filepath.Glob("/proc/[0-9]*/cmdline")
	var pids []int
	for _, file := range files {
		args, err := os.ReadFile(file)
		if err != nil || !bytes.Contains(args, []byte(sock+"\x00")) {
			continue
		}
		if pid, err := strconv.Atoi(filepath.Base(filepath.Dir(file))); err == nil && pid != os.Getpid() {
			pids = append(pids, pid)
		}
	}
	return pids
}

// TestStatewalkRestart is the process of `agnt daemon restart`: it runs daemonLifecycle.restart from one point
// to the next. Two things differ from the command: the bound, and the binary the new daemon is started from,
// which would be this test binary.
func TestStatewalkRestart(t *testing.T) {
	sock := os.Getenv(replaceSocketEnv)
	if sock == "" {
		t.Skip("run by the statewalk race driver only")
	}
	l := defaultDaemonLifecycle()
	l.exitTimeout = replaceBound
	l.startDetached = func(socketPath string) error {
		config := daemonclient.DefaultAutoStartConfig()
		config.SocketPath, config.DaemonPath = socketPath, os.Getenv("AGNT_BIN")
		client, err := daemonclient.EnsureDaemonRunning(config)
		if err != nil {
			return err
		}
		return client.Close()
	}
	racedriver.Arm(replaceAsked, replaceStarting)
	var stderr bytes.Buffer
	restart := racedriver.NewActor("restart", func() any { return l.restart(sock, os.Stderr, &stderr) })
	racedriver.Serve(func(command string) (string, error) {
		var err error
		switch command {
		case "send":
			err = restart.Advance(racedriver.SettleWindow, replaceAsked)
		case "seesGone":
			err = restart.Advance(racedriver.SettleWindow, replaceStarting)
		case "giveUp":
			if err = restart.Advance(replaceBound+racedriver.SettleWindow, replaceStarting, "end"); err != nil {
				break
			}
			if restart.At != "end" {
				err = errors.New("it went on to start a new daemon while the old one's process ran")
			} else if restart.Result != 1 || !strings.Contains(stderr.String(), "still running") {
				err = fmt.Errorf("exit %v, want 1 and a report that the old daemon is still running: %s", restart.Result, &stderr)
			}
		case "start":
			if err = restart.Advance(replaceStart, "end"); err == nil && restart.Result != 0 {
				err = fmt.Errorf("exit %v: %s", restart.Result, &stderr)
			}
		default:
			err = fmt.Errorf("unknown command %q", command)
		}
		return restart.At, err
	})
	os.Exit(0)
}
