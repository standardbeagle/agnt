//go:build !windows

package daemonclient

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/testutil/sockdir"
)

func TestDaemonPIDReadsThePidFile(t *testing.T) {
	sock := filepath.Join(t.TempDir(), "d.sock")
	if got := DaemonPID(sock); got != 0 {
		t.Fatalf("DaemonPID with no pid file = %d, want 0", got)
	}
	if err := os.WriteFile(sock+".pid", []byte(strconv.Itoa(os.Getppid())+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := DaemonPID(sock); got != os.Getppid() {
		t.Fatalf("DaemonPID = %d, want %d", got, os.Getppid())
	}
	// An in-process daemon (this test binary's own pid) is not waited for by pid.
	if err := os.WriteFile(sock+".pid", []byte(strconv.Itoa(os.Getpid())), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := DaemonPID(sock); got != 0 {
		t.Fatalf("DaemonPID of this process = %d, want 0", got)
	}
	// A pid that names no process says nothing about a daemon that answers.
	exited := exec.Command("true")
	if err := exited.Run(); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(sock+".pid", []byte(strconv.Itoa(exited.Process.Pid)), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := DaemonPID(sock); got != 0 {
		t.Fatalf("DaemonPID of an exited process = %d, want 0", got)
	}
}

// A daemon whose socket no longer answers is not gone while its process runs: the upgrader waits for
// the process before it starts the new daemon (models/races/daemon-replace-race.kdl).
func TestUpgraderWaitsForTheOldProcessAfterItsSocketCloses(t *testing.T) {
	sock := filepath.Join(sockdir.Short(t), "d.sock") // nothing listens on it
	old := exec.Command("sleep", "30")
	if err := old.Start(); err != nil {
		t.Fatal(err)
	}
	reaped := make(chan struct{})
	go func() { _ = old.Wait(); close(reaped) }()
	t.Cleanup(func() { _ = old.Process.Kill(); <-reaped })
	if err := os.WriteFile(sock+".pid", []byte(strconv.Itoa(old.Process.Pid)), 0o600); err != nil {
		t.Fatal(err)
	}

	returned := make(chan error, 1)
	go func() { returned <- WaitForDaemonExit(context.Background(), sock, DaemonPID(sock), DaemonStopBound) }()

	select {
	case err := <-returned:
		t.Fatalf("WaitForDaemonExit returned (%v) while the old daemon's process still runs", err)
	case <-time.After(500 * time.Millisecond):
	}
	_ = old.Process.Kill()
	<-reaped
	select {
	case err := <-returned:
		if err != nil {
			t.Fatalf("WaitForDaemonExit after the process exited: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("WaitForDaemonExit did not return after the old process exited")
	}
}

// The overlay's reconnect must not kill a daemon that has closed its socket and is still stopping: the
// zombie cleanup waits for its process within the bound, and only a daemon alive past the bound is
// cleaned up (models/races/daemon-replace-race.kdl).
func TestCleanupAfterStopWaitsForAStoppingDaemon(t *testing.T) {
	saved := stopWaitPoll
	stopWaitPoll = 10 * time.Millisecond
	t.Cleanup(func() { stopWaitPoll = saved })

	sock := filepath.Join(sockdir.Short(t), "d.sock") // nothing listens on it
	old := exec.Command("sleep", "30")
	if err := old.Start(); err != nil {
		t.Fatal(err)
	}
	reaped := make(chan struct{})
	go func() { _ = old.Wait(); close(reaped) }()
	t.Cleanup(func() { _ = old.Process.Kill(); <-reaped })
	if err := os.WriteFile(sock+".pid", []byte(strconv.Itoa(old.Process.Pid)), 0o600); err != nil {
		t.Fatal(err)
	}

	returned := make(chan struct{})
	go func() { CleanupZombieDaemonsAfterStop(sock, 10*time.Second); close(returned) }()
	select {
	case <-returned:
		t.Fatal("cleanup returned while the stopping daemon's process still runs within the bound")
	case <-reaped:
		t.Fatal("cleanup killed a daemon that was still within its stop bound")
	case <-time.After(500 * time.Millisecond):
	}

	// The daemon finishes stopping: the cleanup then returns.
	_ = old.Process.Signal(os.Interrupt)
	<-reaped
	select {
	case <-returned:
	case <-time.After(5 * time.Second):
		t.Fatal("cleanup did not return after the stopping daemon exited")
	}
}

// Another client starts a new daemon the moment the old one is gone. The upgrade
// used to wait for a silent socket, timed out with the user's processes already
// stopped, and then would have deleted the new daemon's socket and pid files
// (models/races/daemon-replace-race.kdl).
func TestUpgradeAcceptsADaemonAnotherClientStarted(t *testing.T) {
	sock := filepath.Join(sockdir.Short(t), "d.sock")
	old := exec.Command("sleep", "60")
	if err := old.Start(); err != nil {
		t.Fatal(err)
	}
	reaped := make(chan struct{})
	go func() { _ = old.Wait(); close(reaped) }()
	t.Cleanup(func() { _ = old.Process.Kill(); <-reaped })
	pidFile := sock + ".pid"
	if err := os.WriteFile(pidFile, []byte(strconv.Itoa(old.Process.Pid)), 0o600); err != nil {
		t.Fatal(err)
	}

	// The hub answers INFO as the old version until it is asked to stop. By the
	// time it replies to that, the old process has exited and a new daemon, with
	// its own pid file, answers on the socket.
	var stopped atomic.Bool
	hub := startFakeHubFunc(t, sock, func() string {
		if stopped.Load() {
			return "9.9.9"
		}
		return "0.0.1"
	})
	hub.onShutdown = func() {
		_ = old.Process.Kill()
		<-reaped
		if err := os.WriteFile(pidFile, []byte("999999"), 0o600); err != nil {
			t.Error(err)
		}
		stopped.Store(true)
	}

	saved := Version
	Version = "9.9.9"
	t.Cleanup(func() { Version = saved })
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := NewDaemonUpgrader(UpgradeConfig{SocketPath: sock}).Upgrade(ctx); err != nil {
		t.Fatalf("Upgrade with a new daemon already answering: %v", err)
	}
	for _, f := range []string{sock, pidFile} {
		if _, err := os.Stat(f); err != nil {
			t.Errorf("the new daemon's %s was removed: %v", filepath.Base(f), err)
		}
	}
}
