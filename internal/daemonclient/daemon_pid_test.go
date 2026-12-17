//go:build !windows

package daemonclient

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/testutil/sockdir"
)

func TestDaemonPIDReadsThePidFile(t *testing.T) {
	sock := filepath.Join(t.TempDir(), "d.sock")
	if got := DaemonPID(sock); got != 0 {
		t.Fatalf("DaemonPID with no pid file = %d, want 0", got)
	}
	if err := os.WriteFile(sock+".pid", []byte("4242\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := DaemonPID(sock); got != 4242 {
		t.Fatalf("DaemonPID = %d, want 4242", got)
	}
	// An in-process daemon (this test binary's own pid) is not waited for by pid.
	if err := os.WriteFile(sock+".pid", []byte(strconv.Itoa(os.Getpid())), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := DaemonPID(sock); got != 0 {
		t.Fatalf("DaemonPID of this process = %d, want 0", got)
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

	u := NewDaemonUpgrader(UpgradeConfig{SocketPath: sock, GracefulTimeout: time.Second})
	returned := make(chan error, 1)
	go func() { returned <- u.waitForDaemonExit(context.Background(), DaemonPID(sock)) }()

	select {
	case err := <-returned:
		t.Fatalf("waitForDaemonExit returned (%v) while the old daemon's process still runs", err)
	case <-time.After(500 * time.Millisecond):
	}
	_ = old.Process.Kill()
	<-reaped
	select {
	case err := <-returned:
		if err != nil {
			t.Fatalf("waitForDaemonExit after the process exited: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("waitForDaemonExit did not return after the old process exited")
	}
}
