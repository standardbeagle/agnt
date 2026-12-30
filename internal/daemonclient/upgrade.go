package daemonclient

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"os/exec"
	"strings"
	"time"

	agntconfig "github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/filelock"
	"github.com/standardbeagle/agnt/internal/seams"
	"github.com/standardbeagle/agnt/internal/updater"
	goclient "github.com/standardbeagle/go-cli-server/client"
)

// Version is the agnt version this binary was built from. Bump alongside
// internal/daemon/daemon.go's Version in scripts/release.sh (the two are
// separate vars so the upgrader does not depend on the daemon package).
var Version = "0.20.0"

// UpgradeConfig holds configuration for daemon upgrades.
type UpgradeConfig struct {
	// SocketPath is the socket path to connect to the daemon.
	// If empty, uses DefaultSocketPath().
	SocketPath string

	// NewBinaryPath is the path to the new daemon binary.
	// If empty, uses the current executable.
	NewBinaryPath string

	// Timeout is the maximum time for the entire upgrade process.
	// Default: 30 seconds.
	Timeout time.Duration

	// GracefulTimeout is the timeout for graceful daemon shutdown.
	// Default: 5 seconds.
	GracefulTimeout time.Duration

	// Force bypasses version checks and performs upgrade even if versions match.
	Force bool

	// Verbose enables detailed logging during upgrade.
	Verbose bool
}

// DefaultUpgradeConfig returns sensible defaults.
func DefaultUpgradeConfig() UpgradeConfig {
	return UpgradeConfig{
		SocketPath:      DefaultSocketPath(),
		Timeout:         30 * time.Second,
		GracefulTimeout: agntconfig.DefaultGracefulTimeout,
		Force:           false,
		Verbose:         false,
	}
}

// DaemonUpgrader handles atomic daemon upgrades with locking.
type DaemonUpgrader struct {
	config   UpgradeConfig
	lockPath string   // Path to upgrade lock file
	lockFile *os.File // Active lock file handle
}

// NewDaemonUpgrader creates a new daemon upgrader.
func NewDaemonUpgrader(config UpgradeConfig) *DaemonUpgrader {
	if config.SocketPath == "" {
		config.SocketPath = DefaultSocketPath()
	}
	if config.Timeout == 0 {
		config.Timeout = 30 * time.Second
	}
	if config.GracefulTimeout == 0 {
		config.GracefulTimeout = agntconfig.DefaultGracefulTimeout
	}

	lockPath := config.SocketPath + ".upgrade.lock"

	return &DaemonUpgrader{
		config:   config,
		lockPath: lockPath,
	}
}

// Upgrade performs an atomic daemon upgrade with the following steps:
//  1. Acquire upgrade lock (waits for a concurrent upgrade, whose daemon step 2
//     then finds up to date)
//  2. Connect to running daemon and get current version
//  3. Request graceful shutdown (stops all processes)
//  4. Wait for daemon to exit
//  5. Start new daemon binary, or reach the one another client has started
//  6. Wait for new daemon to be ready
//  7. Verify new daemon version
//  8. Release upgrade lock
//
// ctx is checked while waiting for the lock and once more before step 3, or
// before step 5 when no daemon answers. From then on the upgrade goes on in its
// own bounded time, whatever becomes of ctx.
func (u *DaemonUpgrader) Upgrade(ctx context.Context) error {
	// Step 1: Acquire upgrade lock
	if err := u.acquireLock(ctx); err != nil {
		return fmt.Errorf("failed to acquire upgrade lock: %w", err)
	}
	defer u.releaseLock()
	if seams.Enabled {
		seams.At("daemon.upgrade.locked")
	}

	u.log("Starting daemon upgrade...")

	// Step 2: Connect to running daemon and get version
	client := NewClient(WithSocketPath(u.config.SocketPath))
	err := client.Connect()
	if err != nil {
		if errors.Is(err, ErrSocketNotFound) {
			if err := ctx.Err(); err != nil {
				return err
			}
			// Nothing to stop, but one may still be stopping: its upgrade may
			// have been killed, and then only this one replaces it. The wait has
			// its own time, as after step 3.
			ctx = context.WithoutCancel(ctx)
			u.log("No daemon answers; waiting for one that may still be stopping...")
			if seams.Enabled {
				seams.At("daemon.upgrade.silent")
			}
			WaitForStoppingDaemon(ctx, u.config.SocketPath, DaemonStopBound())
			u.log("Starting new daemon...")
			return u.startNewDaemon(ctx)
		}
		return fmt.Errorf("failed to connect to daemon: %w", err)
	}

	// Get current daemon info
	info, err := client.Info()
	if err != nil {
		client.Close()
		return fmt.Errorf("failed to get daemon info: %w", err)
	}

	u.log("Current daemon version: %s", info.Version)

	// Check if upgrade is needed
	newVersion := u.getNewVersion()
	if !u.config.Force && goclient.VersionsMatch(info.Version, newVersion) {
		client.Close()
		u.log("Daemon already at version %s, no upgrade needed", newVersion)
		return nil
	}

	// Never downgrade. A stale client (an IDE holding an old binary) would
	// otherwise restart a newer daemon, and the newer clients would restart it
	// back, killing every project's processes on each flip.
	if !u.config.Force {
		if daemonNewer, perr := updater.IsNewerVersion(info.Version, newVersion); perr == nil && daemonNewer {
			client.Close()
			u.log("Daemon %s is newer than this binary (%s), not downgrading", info.Version, newVersion)
			return nil
		}
	}

	u.log("Upgrading daemon from %s to %s...", info.Version, newVersion)

	// Put the new daemon binary in place before the old daemon stops: any other
	// client may start the next daemon the moment the socket closes, and must not
	// find the pre-upgrade copy.
	if u.config.NewBinaryPath == "" {
		provisionDaemonBinary()
	}

	// ctx may be used up by the wait for the lock. Past this point the upgrade
	// has its own time: it must not stop a daemon and then give up on replacing
	// it because its caller's time ran out.
	if err := ctx.Err(); err != nil {
		client.Close()
		return err
	}
	// The daemon's own stop has DaemonShutdownBudget; a short
	// GracefulTimeout must not give up on a daemon that is stopping properly.
	bound := max(u.config.GracefulTimeout, DaemonStopBound())
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), bound+u.config.Timeout)
	defer cancel()

	// Step 3: Request graceful shutdown. The pid is read first: only that
	// process exiting says the daemon is gone (OldDaemonGone).
	oldPID := DaemonPID(u.config.SocketPath)
	u.log("Requesting graceful shutdown...")
	if err := client.Shutdown(); err != nil {
		client.Close()
		return fmt.Errorf("failed to request shutdown: %w", err)
	}
	client.Close()

	if seams.Enabled {
		seams.At("daemon.upgrade.stop.asked")
	}

	// Step 4: Wait for daemon to exit
	u.log("Waiting for daemon to exit...")
	if err := WaitForDaemonExit(ctx, u.config.SocketPath, oldPID, bound); err != nil {
		return fmt.Errorf("daemon did not exit: %w", err)
	}

	// Step 5: Start new daemon. Socket and pid files the old one left are the
	// start's to clear: it checks whose they are, and by now they may belong to a
	// daemon another client started.
	u.log("Starting new daemon...")
	if err := u.startNewDaemon(ctx); err != nil {
		return fmt.Errorf("failed to start new daemon: %w", err)
	}

	// Step 6: Wait for new daemon to be ready
	u.log("Waiting for new daemon to be ready...")
	if err := u.waitForDaemonReady(ctx); err != nil {
		return fmt.Errorf("new daemon failed to start: %w", err)
	}

	// Step 7: Verify new daemon version
	u.log("Verifying new daemon version...")
	if err := u.verifyNewVersion(newVersion); err != nil {
		return fmt.Errorf("version verification failed: %w", err)
	}

	u.log("✓ Upgrade complete! Daemon now at version %s", newVersion)
	return nil
}

// upgradeLockPoll is how often a held upgrade lock is tried again.
const upgradeLockPoll = 100 * time.Millisecond

// acquireLock takes the upgrade lock, waiting for a running upgrade to finish
// until ctx ends. It is a kernel lock on a file that stays on disk, so an
// upgrade that was killed blocks nobody (models/races/upgrade-lock-race.kdl).
func (u *DaemonUpgrader) acquireLock(ctx context.Context) error {
	f, err := os.OpenFile(u.lockPath, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	ticker := time.NewTicker(upgradeLockPoll)
	defer ticker.Stop()
	for waiting := false; ; {
		err := filelock.TryLock(f)
		if err == nil {
			break
		}
		if !errors.Is(err, filelock.ErrHeld) {
			f.Close()
			return fmt.Errorf("lock %s: %w", u.lockPath, err)
		}
		if !waiting {
			waiting = true
			u.log("Another upgrade is running, waiting for it to finish...")
		}
		select {
		case <-ctx.Done():
			f.Close()
			return fmt.Errorf("another agnt process is still upgrading the daemon (%s): %w", u.lockPath, ctx.Err())
		case <-ticker.C:
		}
	}
	// agnt releases before the kernel lock go by the file alone and take one
	// older than 5 minutes for stale: this write keeps them out while this
	// upgrade runs. They do not hold the kernel lock, so nothing keeps this one
	// out while theirs does. A failed write matters only to them.
	if err := f.Truncate(0); err == nil {
		_, _ = fmt.Fprintf(f, "%d\n", os.Getpid())
	}
	u.lockFile = f
	return nil
}

// releaseLock releases the upgrade lock.
func (u *DaemonUpgrader) releaseLock() {
	if u.lockFile != nil {
		_ = filelock.Unlock(u.lockFile)
		u.lockFile.Close()
		u.lockFile = nil
	}
}

// startNewDaemon starts the new daemon binary.
func (u *DaemonUpgrader) startNewDaemon(ctx context.Context) error {
	if seams.Enabled {
		seams.At("daemon.upgrade.starting")
	}
	client := NewAutoStartClient(u.autoStartConfig())
	if err := client.Connect(); err != nil {
		return err
	}
	client.Close()

	return nil
}

// autoStartConfig is the spawn configuration for the replacement daemon. With
// no explicit NewBinaryPath, DaemonPath stays empty so toLibraryConfig
// provisions the `agnt-daemon` copy exactly as autostart does: refreshed from
// the current binary, named correctly on Windows (agnt-daemon.exe). Reusing
// whatever `<exe>-daemon` was on disk restarted the stale pre-upgrade copy.
func (u *DaemonUpgrader) autoStartConfig() AutoStartConfig {
	return AutoStartConfig{
		SocketPath:    u.config.SocketPath,
		DaemonPath:    u.config.NewBinaryPath,
		StartTimeout:  u.config.Timeout,
		RetryInterval: 100 * time.Millisecond,
		// No retry cap: Timeout alone bounds the wait. 50 retries at 100 ms
		// ended it after 5 s whatever Timeout said, which failed upgrades on
		// slow Windows runners whose daemon took longer than that to listen.
		MaxRetries: -1,
	}
}

// waitForDaemonReady waits for the new daemon to be ready and accepting connections.
func (u *DaemonUpgrader) waitForDaemonReady(ctx context.Context) error {
	deadline := time.Now().Add(u.config.Timeout)
	ticker := time.NewTicker(100 * time.Millisecond)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
			if time.Now().After(deadline) {
				return errors.New("timeout waiting for daemon to be ready")
			}

			// Try to ping daemon
			client := NewClient(WithSocketPath(u.config.SocketPath))
			if err := client.Connect(); err == nil {
				if err := client.Ping(); err == nil {
					client.Close()
					return nil
				}
				client.Close()
			}
		}
	}
}

// verifyNewVersion verifies that the new daemon is running the expected
// version. A newer one, started by a newer client meanwhile, is as good unless
// the upgrade was forced: Upgrade never downgrades.
func (u *DaemonUpgrader) verifyNewVersion(expectedVersion string) error {
	client := NewClient(WithSocketPath(u.config.SocketPath))
	if err := client.Connect(); err != nil {
		return err
	}
	defer client.Close()

	info, err := client.Info()
	if err != nil {
		return err
	}

	if !goclient.VersionsMatch(info.Version, expectedVersion) {
		if newer, err := updater.IsNewerVersion(info.Version, expectedVersion); err == nil && newer && !u.config.Force {
			return nil
		}
		return fmt.Errorf("version mismatch after upgrade: expected %s, got %s",
			expectedVersion, info.Version)
	}

	return nil
}

// getNewVersion returns the version of the new daemon binary.
func (u *DaemonUpgrader) getNewVersion() string {
	binaryPath := u.config.NewBinaryPath
	if binaryPath == "" {
		// Use current executable version (from build-time injection)
		return Version
	}

	// Exec the binary with --version to get its actual version
	// A wedged binary must not hang the upgrade path indefinitely.
	vctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(vctx, binaryPath, "--version")
	output, err := cmd.Output()
	if err != nil {
		u.log("Warning: could not get version from %s: %v", binaryPath, err)
		return Version
	}

	// Parse "agnt vX.Y.Z" format (first line only - subsequent lines have daemon status)
	lines := strings.Split(strings.TrimSpace(string(output)), "\n")
	if len(lines) == 0 {
		return Version
	}
	version := strings.TrimSpace(lines[0])
	version = strings.TrimPrefix(version, "agnt ")
	version = strings.TrimPrefix(version, "v")
	return version
}

// log prints a message if verbose logging is enabled.
func (u *DaemonUpgrader) log(format string, args ...interface{}) {
	if u.config.Verbose {
		log.Printf("[Upgrade] "+format, args...)
	}
}

// UpgradeDaemon is a convenience function for upgrading the daemon.
// It creates a DaemonUpgrader with the given config and runs the upgrade.
func UpgradeDaemon(ctx context.Context, config UpgradeConfig) error {
	upgrader := NewDaemonUpgrader(config)
	return upgrader.Upgrade(ctx)
}
