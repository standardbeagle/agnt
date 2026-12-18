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
	"github.com/standardbeagle/agnt/internal/updater"
	goclient "github.com/standardbeagle/go-cli-server/client"
)

// Version is the agnt version this binary was built from. Bump alongside
// internal/daemon/daemon.go's Version in scripts/release.sh (the two are
// separate vars so the upgrader does not depend on the daemon package).
var Version = "0.17.1"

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
//  1. Acquire upgrade lock (prevents concurrent upgrades)
//  2. Connect to running daemon and get current version
//  3. Request graceful shutdown (stops all processes)
//  4. Wait for daemon to exit
//  5. Clean up stale socket/PID files
//  6. Start new daemon binary
//  7. Wait for new daemon to be ready
//  8. Verify new daemon version
//  9. Release upgrade lock
func (u *DaemonUpgrader) Upgrade(ctx context.Context) error {
	// Step 1: Acquire upgrade lock
	if err := u.acquireLock(); err != nil {
		return fmt.Errorf("failed to acquire upgrade lock: %w", err)
	}
	defer u.releaseLock()

	u.log("Starting daemon upgrade...")

	// Step 2: Connect to running daemon and get version
	client := NewClient(WithSocketPath(u.config.SocketPath))
	err := client.Connect()
	if err != nil {
		if errors.Is(err, ErrSocketNotFound) {
			// No daemon running - just start new one
			u.log("No daemon running, starting new daemon...")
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

	// Step 3: Request graceful shutdown. The pid is read first: the daemon
	// closes its socket long before its process exits, and only the exit says
	// it is gone (see waitForDaemonExit).
	oldPID := DaemonPID(u.config.SocketPath)
	u.log("Requesting graceful shutdown...")
	if err := client.Shutdown(); err != nil {
		client.Close()
		return fmt.Errorf("failed to request shutdown: %w", err)
	}
	client.Close()

	// Step 4: Wait for daemon to exit
	u.log("Waiting for daemon to exit...")
	if err := u.waitForDaemonExit(ctx, oldPID); err != nil {
		return fmt.Errorf("daemon did not exit: %w", err)
	}

	// Step 5: Clean up stale files
	u.log("Cleaning up stale files...")
	u.cleanupStaleFiles()

	// Step 6: Start new daemon
	u.log("Starting new daemon...")
	if err := u.startNewDaemon(ctx); err != nil {
		return fmt.Errorf("failed to start new daemon: %w", err)
	}

	// Step 7: Wait for new daemon to be ready
	u.log("Waiting for new daemon to be ready...")
	if err := u.waitForDaemonReady(ctx); err != nil {
		return fmt.Errorf("new daemon failed to start: %w", err)
	}

	// Step 8: Verify new daemon version
	u.log("Verifying new daemon version...")
	if err := u.verifyNewVersion(newVersion); err != nil {
		return fmt.Errorf("version verification failed: %w", err)
	}

	u.log("✓ Upgrade complete! Daemon now at version %s", newVersion)
	return nil
}

// acquireLock acquires the upgrade lock file.
// Returns error if another upgrade is in progress or lock acquisition fails.
func (u *DaemonUpgrader) acquireLock() error {
	// Two attempts at most: the second follows removing a stale lock. A lock
	// that cannot be removed must fail here, not retry forever.
	for attempt := 0; ; attempt++ {
		// Try to create lock file exclusively
		f, err := os.OpenFile(u.lockPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err == nil {
			// Write PID to lock file
			fmt.Fprintf(f, "%d\n", os.Getpid())
			u.lockFile = f
			return nil
		}
		// Lock file exists - check if stale
		if !os.IsExist(err) {
			return err
		}

		// Check if lock is stale (>5 minutes old)
		info, statErr := os.Stat(u.lockPath)
		if attempt == 0 && statErr == nil && time.Since(info.ModTime()) > 5*time.Minute {
			u.log("Removing stale upgrade lock (>5 minutes old)")
			if rmErr := os.Remove(u.lockPath); rmErr != nil {
				return fmt.Errorf("stale upgrade lock %s cannot be removed: %w", u.lockPath, rmErr)
			}
			continue
		}

		return errors.New("upgrade already in progress (lock file exists)")
	}
}

// releaseLock releases the upgrade lock.
func (u *DaemonUpgrader) releaseLock() {
	if u.lockFile != nil {
		u.lockFile.Close()
		os.Remove(u.lockPath)
		u.lockFile = nil
	}
}

// waitForDaemonExit waits for the daemon to exit: nothing accepts on its
// socket and its process (oldPID, 0 when unknown) has exited. Waiting for the
// socket alone returned while the old daemon was still stopping its processes;
// the new daemon's start then took it for a zombie and killed it, leaving its
// managed processes running untracked (models/races/daemon-replace-race.kdl).
func (u *DaemonUpgrader) waitForDaemonExit(ctx context.Context, oldPID int) error {
	// The daemon's own stop is bounded at 20s (its shutdown context); a short
	// GracefulTimeout must not give up on a daemon that is stopping properly.
	wait := u.config.GracefulTimeout
	if wait < DaemonStopBound {
		wait = DaemonStopBound
	}
	deadline := time.Now().Add(wait)
	ticker := time.NewTicker(100 * time.Millisecond)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
			if time.Now().After(deadline) {
				return errors.New("timeout waiting for daemon to exit")
			}

			if daemonGone(u.config.SocketPath, oldPID) {
				return nil
			}
		}
	}
}

// cleanupStaleFiles removes stale socket and PID files.
func (u *DaemonUpgrader) cleanupStaleFiles() {
	// Remove socket file
	if err := os.Remove(u.config.SocketPath); err != nil && !os.IsNotExist(err) {
		u.log("Warning: failed to remove socket file: %v", err)
	}

	// Remove PID file. go-cli-server's socket.Manager keys it on the socket
	// path (<socket>.pid) on every platform, Windows included.
	pidFile := u.config.SocketPath + ".pid"
	if err := os.Remove(pidFile); err != nil && !os.IsNotExist(err) {
		u.log("Warning: failed to remove PID file: %v", err)
	}
}

// startNewDaemon starts the new daemon binary.
func (u *DaemonUpgrader) startNewDaemon(ctx context.Context) error {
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

// verifyNewVersion verifies that the new daemon is running the expected version.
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
