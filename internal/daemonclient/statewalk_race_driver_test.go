//go:build statewalk && linux

package daemonclient

// The statewalk driver for models/races/upgrade-lock-race.kdl (models/README.md "The race driver"). It skips
// unless AGNT_RACE_DRIVER=1.
//
//	go test -c -tags statewalk -o models/out/bin/race-driver-client ./internal/daemonclient
//	statewalk run models/races/upgrade-lock-race.kdl <features> \
//	    --driver "env AGNT_RACE_DRIVER=1 models/out/bin/race-driver-client -test.run=^TestStatewalkRaceDriver$"
//
// Each upgrade is a process running DaemonUpgrader.Upgrade, parked at pause points. The older daemon is a
// process too, and the new one is started by the upgrade itself, as in a real one. Both daemons are fakeHubs:
// what is under test is the upgrader, and the older one has to stay "stopping" for as long as a step wants.

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"syscall"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/filelock"
	"github.com/standardbeagle/agnt/internal/statewalk/proto"
	"github.com/standardbeagle/agnt/internal/statewalk/racedriver"
)

const (
	upgradeLocked   = "daemon.upgrade.locked"
	upgradeSilent   = "daemon.upgrade.silent"
	upgradeAsked    = "daemon.upgrade.stop.asked"
	upgradeStarting = "daemon.upgrade.starting"

	upgradeOldVersion = "0.0.1"
	upgradeNewVersion = "9.9.9"

	upgradeSocketEnv = "AGNT_RACE_UPGRADE_SOCKET"
	upgradeBinaryEnv = "AGNT_RACE_UPGRADE_BINARY"
	upgradeDaemonEnv = "AGNT_RACE_UPGRADE_DAEMON" // the version a daemon process answers with

	// upgradePoll replaces stopWaitPoll; upgradeHeld is how long an upgrade is watched for starting the new
	// daemon while the older one is still stopping.
	upgradePoll = 5 * time.Millisecond
	upgradeHeld = 60 * time.Millisecond
)

func TestStatewalkRaceDriver(t *testing.T) {
	racedriver.Main(t, "agnt-race-driver-client", func(model string) racedriver.Reset {
		if model != "upgrade-lock-race" {
			return nil
		}
		return newUpgradeWorld
	})
}

type upgradeWorld struct {
	dir, sock, binary string
	older             *racedriver.Process
	upgrades          map[string]*racedriver.Process
	at                map[string]string // where each upgrade is parked; "end" once it returned
}

func newUpgradeWorld(fixture string) (racedriver.World, proto.Reply) {
	if fixture != "older-daemon-running" {
		return nil, proto.Unsupported("fixture " + fixture)
	}
	dir, err := os.MkdirTemp("", "sw") // short: it holds a Unix socket
	if err != nil {
		return nil, racedriver.Fault("%v", err)
	}
	w := &upgradeWorld{dir: dir, sock: filepath.Join(dir, "d.sock"), binary: filepath.Join(dir, "agnt-new"),
		upgrades: map[string]*racedriver.Process{}, at: map[string]string{}}
	exe, err := os.Executable()
	if err != nil {
		return w, racedriver.Fault("%v", err)
	}
	script := fmt.Sprintf("#!/bin/sh\n[ \"$1\" = --version ] && { echo 'agnt v%s'; exit; }\n%s=%s exec '%s' '-test.run=^TestStatewalkUpgradeDaemon$'\n",
		upgradeNewVersion, upgradeDaemonEnv, upgradeNewVersion, exe)
	if err := os.WriteFile(w.binary, []byte(script), 0o700); err != nil {
		return w, racedriver.Fault("%v", err)
	}
	if w.older, err = racedriver.StartProcess("TestStatewalkUpgradeDaemon", dir,
		upgradeSocketEnv+"="+w.sock, upgradeDaemonEnv+"="+upgradeOldVersion); err != nil {
		return w, racedriver.Fault("start the older daemon: %v", err)
	}
	if _, err := w.older.Ask("ready"); err != nil {
		return w, racedriver.Fault("start the older daemon: %v", err)
	}
	return w, proto.OK()
}

func (w *upgradeWorld) Perform(r proto.Request) proto.Reply {
	if r.Action == "exits" {
		// A last look at the upgrades that wait for it: none may have gone on by now.
		for name, at := range w.at {
			if at != upgradeAsked && at != upgradeSilent {
				continue
			}
			if at, err := w.upgrades[name].Ask("wait"); err != nil || at == upgradeStarting {
				return racedriver.Fault("exits: %s had gone on to start the new daemon over the one that is stopping (%v)", name, err)
			}
		}
		w.older.End()
		return proto.Done(nil)
	}
	name, step := r.Instance, r.Action
	switch r.Action {
	case "acquire":
		p, err := racedriver.StartProcess("TestStatewalkUpgrade", w.dir,
			upgradeSocketEnv+"="+w.sock, upgradeBinaryEnv+"="+w.binary)
		if err != nil {
			return racedriver.Fault("start the upgrade: %v", err)
		}
		w.upgrades[name] = p
	case "killed":
		w.upgrades[name].Kill()
		w.at[name] = "killed"
		return proto.Done(nil)
	}
	at, err := w.upgrades[name].Ask(step)
	if err != nil {
		return racedriver.Fault("%s %s: %v", step, name, err)
	}
	w.at[name] = at
	if at != upgradeAsked && at != upgradeSilent {
		return proto.Done(nil)
	}
	// Let it go on: what it must do now is wait, for as long as the older daemon's process runs.
	if w.olderAlive() {
		if at, err := w.upgrades[name].Ask("wait"); err != nil || at == upgradeStarting {
			return racedriver.Fault("%s %s: it went on to start the new daemon over the one that is stopping (%v)", step, name, err)
		}
	}
	return proto.Done(nil)
}

func (w *upgradeWorld) olderAlive() bool {
	select {
	case <-w.older.Exited:
		return false
	default:
		return true
	}
}

// answers returns the version of the daemon on the socket, "" when none answers.
func (w *upgradeWorld) answers() (string, error) {
	c := NewClient(WithSocketPath(w.sock))
	if err := c.Connect(); err != nil {
		return "", nil
	}
	defer c.Close()
	info, err := c.Info()
	if err != nil {
		return "", err
	}
	return info.Version, nil
}

// lockHeld asks the kernel.
func (w *upgradeWorld) lockHeld() (bool, error) {
	f, err := os.OpenFile(w.sock+".upgrade.lock", os.O_RDWR, 0)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	defer f.Close() // releases it
	err = filelock.TryLock(f)
	if errors.Is(err, filelock.ErrHeld) {
		return true, nil
	}
	return false, err
}

func (w *upgradeWorld) Observe(machine, instance string) proto.Reply {
	switch machine {
	case "Daemon":
		version, err := w.answers()
		alive := w.olderAlive()
		switch {
		case err != nil:
			return racedriver.Fault("the daemon: %v", err)
		case alive && version == upgradeOldVersion:
			return racedriver.State("Older")
		case alive && version == "":
			return racedriver.State("Stopping")
		case !alive && version == "":
			return racedriver.State("Down")
		case !alive && version == upgradeNewVersion:
			return racedriver.State("Current")
		}
		return racedriver.Fault("version %q answers, and the older daemon's process running is %v", version, alive)
	case "Lock":
		held, err := w.lockHeld()
		if err != nil {
			return racedriver.Fault("the lock: %v", err)
		}
		if held {
			return racedriver.State("Held")
		}
		return racedriver.State("Free")
	case "Upgrade":
		state, ok := map[string]string{"": "Asked", upgradeLocked: "Holding", upgradeAsked: "Waiting", upgradeSilent: "Waiting",
			upgradeStarting: "Replacing", "end": "Done", "killed": "Killed"}[w.at[instance]]
		if !ok {
			return racedriver.Fault("%s is at %q", instance, w.at[instance])
		}
		return racedriver.State(state)
	}
	return proto.Unsupported("machine " + machine)
}

func (w *upgradeWorld) Close() {
	for name, p := range w.upgrades {
		if w.at[name] != "killed" {
			p.Kill()
		}
	}
	if w.older != nil {
		w.older.Kill()
	}
	// The new daemon is no child of this process: it is known by the pid file it wrote.
	if pid := DaemonPID(w.sock); pid != 0 && (w.older == nil || pid != w.older.Pid) {
		_ = syscall.Kill(pid, syscall.SIGKILL)
	}
	_ = os.RemoveAll(w.dir)
}

// TestStatewalkUpgrade is the process of one upgrade: it runs DaemonUpgrader.Upgrade from one point to the next.
func TestStatewalkUpgrade(t *testing.T) {
	sock := os.Getenv(upgradeSocketEnv)
	if sock == "" {
		t.Skip("run by the statewalk race driver only")
	}
	stopWaitPoll = upgradePoll
	racedriver.Arm(upgradeLocked, upgradeSilent, upgradeAsked, upgradeStarting)
	upgrade := racedriver.NewActor("upgrade", func() any {
		return NewDaemonUpgrader(UpgradeConfig{SocketPath: sock, NewBinaryPath: os.Getenv(upgradeBinaryEnv)}).Upgrade(context.Background())
	})
	racedriver.Serve(func(command string) (string, error) {
		var err error
		switch command {
		case "acquire":
			err = upgrade.Advance(racedriver.SettleWindow, upgradeLocked)
		case "stopOld":
			err = upgrade.Advance(racedriver.SettleWindow, upgradeAsked)
		case "findsSilence":
			err = upgrade.Advance(racedriver.SettleWindow, upgradeSilent)
		case "wait":
			_ = upgrade.Advance(upgradeHeld, upgradeStarting) // blocked is what it should be
		case "seesExit":
			err = upgrade.Advance(racedriver.SettleWindow, upgradeStarting)
		case "startNew", "findsCurrent":
			if err = upgrade.Advance(racedriver.SettleWindow, "end"); err == nil {
				err, _ = upgrade.Result.(error)
			}
		default:
			err = fmt.Errorf("unknown command %q", command)
		}
		return upgrade.At, err
	})
	os.Exit(0)
}

// TestStatewalkUpgradeDaemon is the process of a daemon. The older one closes its socket when it is asked to
// stop, and exits when its driver ends it; the new one, which no driver holds, runs until it is killed.
func TestStatewalkUpgradeDaemon(t *testing.T) {
	version, sock := os.Getenv(upgradeDaemonEnv), os.Getenv(upgradeSocketEnv)
	if version == "" {
		t.Skip("run by the statewalk race driver only")
	}
	if err := os.WriteFile(sock+".pid", []byte(strconv.Itoa(os.Getpid())), 0o600); err != nil {
		t.Fatal(err)
	}
	hub := startFakeHub(t, sock, version) // after the pid file: who finds it answering can stop it
	hub.onShutdown = func() { _ = hub.ln.Close() }
	if version == upgradeNewVersion {
		time.Sleep(time.Minute) // a driver that was killed leaves it behind for no longer
		_ = os.Remove(sock + ".pid")
		os.Exit(0)
	}
	racedriver.Serve(func(string) (string, error) { return "", nil })
	_ = os.Remove(sock + ".pid")
	os.Exit(0)
}
