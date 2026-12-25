package daemonclient

import (
	"context"
	"errors"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/testutil/sockdir"
)

// The upgrader must spawn the replacement daemon through the same provisioning
// step as autostart, which refreshes the `agnt-daemon` copy from the current
// binary. Picking up whatever `<exe>-daemon` already sits on disk restarted the
// stale pre-upgrade copy (and on Windows looked for `agnt.exe-daemon`, which
// never exists, so it self-exec'd instead).
func TestUpgraderSpawnsProvisionedDaemonCopy(t *testing.T) {
	fresh := filepath.Join(t.TempDir(), "agnt-daemon")
	orig := provisionDaemonBinary
	provisionDaemonBinary = func() string { return fresh }
	t.Cleanup(func() { provisionDaemonBinary = orig })

	u := NewDaemonUpgrader(UpgradeConfig{SocketPath: filepath.Join(t.TempDir(), "d.sock")})
	if got := u.autoStartConfig().toLibraryConfig().HubPath; got != fresh {
		t.Fatalf("upgrade spawns %q, want the provisioned copy %q", got, fresh)
	}
}

// An explicit NewBinaryPath still wins over provisioning.
func TestUpgraderSpawnsExplicitNewBinary(t *testing.T) {
	orig := provisionDaemonBinary
	provisionDaemonBinary = func() string { t.Fatal("provisioning must not run when NewBinaryPath is set"); return "" }
	t.Cleanup(func() { provisionDaemonBinary = orig })

	explicit := filepath.Join(t.TempDir(), "new-agnt")
	u := NewDaemonUpgrader(UpgradeConfig{SocketPath: filepath.Join(t.TempDir(), "d.sock"), NewBinaryPath: explicit})
	if got := u.autoStartConfig().toLibraryConfig().HubPath; got != explicit {
		t.Fatalf("upgrade spawns %q, want NewBinaryPath %q", got, explicit)
	}
}

// The upgrader waits up to its Timeout for the replacement daemon to listen.
// A retry cap of 50 x 100 ms ended that wait at 5 s whatever Timeout said
// (TestUpgradeStaleSocket failed on windows-2022 with "max retries exceeded
// waiting for hub" after 5.2 s of a 10 s budget).
func TestUpgraderWaitIsBoundedByTimeoutNotRetryCount(t *testing.T) {
	for _, timeout := range []time.Duration{10 * time.Second, 30 * time.Second} {
		u := NewDaemonUpgrader(UpgradeConfig{
			SocketPath:    filepath.Join(t.TempDir(), "d.sock"),
			NewBinaryPath: filepath.Join(t.TempDir(), "new-agnt"),
			Timeout:       timeout,
		})
		lc := u.autoStartConfig().toLibraryConfig()
		if lc.StartTimeout != timeout {
			t.Fatalf("StartTimeout = %v, want the upgrade Timeout %v", lc.StartTimeout, timeout)
		}
		if lc.MaxRetries > 0 && time.Duration(lc.MaxRetries)*lc.RetryInterval < timeout {
			t.Fatalf("retry cap %d x %v ends the wait before Timeout %v", lc.MaxRetries, lc.RetryInterval, timeout)
		}
	}
}

// A lock file that cannot be opened (a directory in its place) fails the
// upgrade with an error naming it, instead of being retried forever.
func TestAcquireLock_UnusableLockFileFails(t *testing.T) {
	u := NewDaemonUpgrader(UpgradeConfig{SocketPath: filepath.Join(t.TempDir(), "d.sock")})
	if err := os.Mkdir(u.lockPath, 0o700); err != nil {
		t.Fatal(err)
	}
	err := u.acquireLock(context.Background())
	if err == nil {
		u.releaseLock()
		t.Fatal("acquireLock succeeded over a directory")
	}
	if !strings.Contains(err.Error(), u.lockPath) {
		t.Errorf("error should name the lock: %v", err)
	}
}

// writerFunc is an io.Writer calling a function.
type writerFunc func(p []byte)

func (f writerFunc) Write(p []byte) (int, error) { f(p); return len(p), nil }

// Two clients see the older daemon after a package upgrade. The second failed
// its connect with "upgrade already in progress". It now waits for the first
// and finds the daemon up to date (models/races/upgrade-lock-race.kdl).
func TestUpgradeWaitsForARunningUpgrade(t *testing.T) {
	sock := filepath.Join(sockdir.Short(t), "d.sock")
	var upgraded atomic.Bool
	hub := startFakeHubFunc(t, sock, func() string {
		if upgraded.Load() {
			return Version
		}
		return "0.0.1"
	})
	hub.onShutdown = func() { t.Error("the second upgrade stopped the daemon the first had just started") }

	first := NewDaemonUpgrader(UpgradeConfig{SocketPath: sock})
	if err := first.acquireLock(context.Background()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(first.releaseLock)

	// The first upgrade finishes only once the second says it is waiting.
	saved := log.Writer()
	t.Cleanup(func() { log.SetOutput(saved) })
	log.SetOutput(writerFunc(func(p []byte) {
		if strings.Contains(string(p), "waiting for it to finish") {
			upgraded.Store(true)
			first.releaseLock()
		}
	}))
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := NewDaemonUpgrader(UpgradeConfig{SocketPath: sock, Verbose: true}).Upgrade(ctx); err != nil {
		t.Fatalf("second upgrade: %v", err)
	}
	if !upgraded.Load() {
		t.Error("the second upgrade did not wait for the first")
	}
}

// An upgrade killed midway leaves its lock file behind. Every client that still
// found the older daemon then failed until the file was 5 minutes old.
func TestUpgradeIgnoresAKilledUpgradesLockFile(t *testing.T) {
	sock := filepath.Join(sockdir.Short(t), "d.sock")
	startFakeHub(t, sock, Version)
	u := NewDaemonUpgrader(UpgradeConfig{SocketPath: sock})
	if err := os.WriteFile(u.lockPath, []byte("999999\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := u.Upgrade(ctx); err != nil {
		t.Fatalf("Upgrade over a killed upgrade's lock file: %v", err)
	}
}

// Two clients judge the same old lock file stale. The first removes it and takes
// its own; the second, acting on what it saw before, removed that one too, and
// both upgraded. The age is set back here to stand for the second's older look.
func TestAcquireLock_OldLockFileIsNotTakenFromItsHolder(t *testing.T) {
	sock := filepath.Join(t.TempDir(), "d.sock")
	first := NewDaemonUpgrader(UpgradeConfig{SocketPath: sock})
	second := NewDaemonUpgrader(UpgradeConfig{SocketPath: sock})
	old := time.Now().Add(-time.Hour)
	if err := os.WriteFile(first.lockPath, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(first.lockPath, old, old); err != nil {
		t.Fatal(err)
	}
	if err := first.acquireLock(context.Background()); err != nil {
		t.Fatal(err)
	}
	defer first.releaseLock()
	if err := os.Chtimes(first.lockPath, old, old); err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	err := second.acquireLock(ctx)
	if err == nil {
		second.releaseLock()
		t.Fatal("two upgrades hold the lock")
	}
	if !errors.Is(err, context.Canceled) {
		t.Errorf("second acquireLock = %v, want it to give up with its context", err)
	}
}

// The time to upgrade can run out while waiting for the lock. The daemon is then
// left alone: stopping it with no time left to start the next one left nothing
// running.
func TestUpgradeOutOfTimeLeavesTheDaemonRunning(t *testing.T) {
	sock := filepath.Join(sockdir.Short(t), "d.sock")
	hub := startFakeHub(t, sock, "0.0.1")
	hub.onShutdown = func() { t.Error("an upgrade with no time left stopped the daemon") }

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	saved := log.Writer()
	t.Cleanup(func() { log.SetOutput(saved) })
	log.SetOutput(writerFunc(func(p []byte) {
		if strings.Contains(string(p), "Upgrading daemon from") {
			cancel()
		}
	}))
	err := NewDaemonUpgrader(UpgradeConfig{SocketPath: sock, Verbose: true, Force: true}).Upgrade(ctx)
	if !errors.Is(err, context.Canceled) {
		t.Errorf("Upgrade = %v, want context.Canceled", err)
	}
}
