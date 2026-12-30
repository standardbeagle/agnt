package client

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/standardbeagle/go-cli-server/socket"
)

var errStartupLockHeld = errors.New("startup lock held by another process")

// AutoStartConfig holds configuration for auto-starting the hub.
type AutoStartConfig struct {
	// SocketPath is the socket path to connect to.
	SocketPath string
	// HubPath is the path to the hub executable.
	// If empty, will look for a "-daemon" variant of the current executable.
	HubPath string
	// HubArgs are the arguments to pass to the hub executable.
	// Defaults to ["--socket", socketPath].
	HubArgs []string
	// StartTimeout is how long to wait for the hub to start.
	StartTimeout time.Duration
	// RetryInterval is how long to wait between connection attempts.
	RetryInterval time.Duration
	// MaxRetries is the maximum number of connection attempts.
	MaxRetries int
	// ProcessMatcher is an optional function to detect if a PID belongs to this hub.
	// Used for zombie process cleanup.
	ProcessMatcher func(pid int) bool
	// OutputPath is the file the started hub's stdout and stderr are written
	// to, truncated at each start. When the hub never comes up, the last
	// StartupOutputTail bytes of it are quoted in the error, so a hub that
	// exits at once says why. Empty means SocketPath + ".output.log";
	// DiscardHubOutput ("-") sends the output nowhere, as before.
	OutputPath string
}

// DiscardHubOutput as AutoStartConfig.OutputPath discards the hub's output.
const DiscardHubOutput = "-"

// StartupOutputTail is how much of the hub's output, from the end, an
// auto-start error quotes.
const StartupOutputTail = 4096

// DefaultAutoStartConfig returns sensible defaults.
func DefaultAutoStartConfig(socketName string) AutoStartConfig {
	return AutoStartConfig{
		SocketPath:    socket.DefaultSocketPath(socketName),
		StartTimeout:  5 * time.Second,
		RetryInterval: 100 * time.Millisecond,
		MaxRetries:    50,
	}
}

// AutoStartConn wraps a Conn with auto-start capability.
type AutoStartConn struct {
	*Conn
	config AutoStartConfig

	// Set by startHub for the error waitForHub returns when the hub never
	// comes up. waitStart marks when this attempt began, so output a previous
	// hub left in the file is not quoted as this one's.
	waitStart  time.Time
	outputErr  error         // why the output file could not be opened
	hubExited  chan struct{} // closed when the hub this conn started exits
	hubExitErr error         // valid once hubExited is closed
	startedHub bool
}

// NewAutoStartConn creates a new auto-start connection.
func NewAutoStartConn(config AutoStartConfig) *AutoStartConn {
	return &AutoStartConn{
		Conn: NewConn(
			WithSocketPath(config.SocketPath),
			WithTimeout(30*time.Second),
		),
		config: config,
	}
}

// Connect connects to the hub, starting it if necessary.
func (c *AutoStartConn) Connect() error {
	return c.ConnectContext(context.Background())
}

// ConnectContext is Connect, abandoning the wait for a starting hub when ctx is
// cancelled. A caller that can be shut down (a reconnect loop, say) must not be
// pinned here for the full StartTimeout after it is told to stop.
func (c *AutoStartConn) ConnectContext(ctx context.Context) error {
	// Reject an empty socket path outright: it would derive a relative
	// ".startup.lock" in the working directory and connect nowhere useful.
	if c.config.SocketPath == "" {
		return fmt.Errorf("auto-start requires a non-empty SocketPath")
	}

	// First, try to connect directly
	err := c.Conn.EnsureConnected()
	if err == nil {
		return nil
	}

	// If the socket wasn't found, try to start the hub
	if err != socket.ErrSocketNotFound {
		return err
	}

	// Start the hub
	c.waitStart = time.Now()
	lockPath := c.config.SocketPath + ".startup.lock"
	lockFile, err := c.startHub(ctx, lockPath)
	if err != nil {
		releaseStartupLock(lockFile, lockPath)
		return fmt.Errorf("failed to start hub: %w", err)
	}

	// Wait for hub to be ready
	bootEnds := time.Now().Add(c.startTimeout())
	err = c.waitForHub(ctx)
	if ctx.Err() != nil && lockFile != nil && c.startedHub {
		// Only the wait was given up: the hub still boots, and without the lock
		// the next client would take it for a zombie.
		exited, limit := c.hubExited, time.Until(bootEnds)
		go func() {
			c.waitForBoot(exited, limit)
			releaseStartupLock(lockFile, lockPath)
		}()
		return err
	}
	releaseStartupLock(lockFile, lockPath)
	return err
}

// waitForBoot returns when a hub answers, when the one that was started has
// exited, or after limit: it counts as hung then.
func (c *AutoStartConn) waitForBoot(exited <-chan struct{}, limit time.Duration) {
	timeout := time.NewTimer(limit)
	defer timeout.Stop()
	ticker := time.NewTicker(c.retryInterval())
	defer ticker.Stop()
	for !socket.IsRunning(c.config.SocketPath) {
		select {
		case <-exited:
			return
		case <-timeout.C:
			return
		case <-ticker.C:
		}
	}
}

func (c *AutoStartConn) startTimeout() time.Duration {
	if c.config.StartTimeout <= 0 {
		return 10 * time.Second
	}
	return c.config.StartTimeout
}

func (c *AutoStartConn) retryInterval() time.Duration {
	if c.config.RetryInterval <= 0 {
		return 50 * time.Millisecond
	}
	return c.config.RetryInterval
}

// startHub returns the startup lock even on error. The caller holds it
// until the hub answers or its boot is over (ConnectContext), so another client
// cannot clean up the booting daemon.
func (c *AutoStartConn) startHub(ctx context.Context, lockPath string) (*os.File, error) {
	// Acquire startup lock to prevent race conditions when multiple clients
	// try to start the hub simultaneously
	lockFile, err := acquireStartupLock(lockPath)
	if err != nil {
		if errors.Is(err, errStartupLockHeld) {
			// Another process is starting the hub; wait for it below.
			return nil, nil
		}
		return nil, err
	}

	// Double-check: hub might have started while we were acquiring the lock
	if socket.IsRunning(c.config.SocketPath) {
		return lockFile, nil
	}

	// First, clean up a hub that hangs, or let one that is stopping finish
	socket.CleanupZombieDaemonsContext(ctx, c.config.SocketPath, c.config.ProcessMatcher)
	if err := ctx.Err(); err != nil {
		return lockFile, err
	}

	execPath := c.config.HubPath
	if execPath == "" {
		// Look for daemon binary next to current executable
		// This avoids self-exec restrictions in sandboxed environments
		selfPath, err := os.Executable()
		if err != nil {
			return lockFile, fmt.Errorf("failed to get executable path: %w", err)
		}

		// Try the dedicated daemon binary first (e.g., myapp-daemon)
		daemonPath := selfPath + "-daemon"
		if _, err := os.Stat(daemonPath); err == nil {
			execPath = daemonPath
		} else if isGoTestBinary(selfPath) {
			// Refuse to self-spawn a Go test binary. Without a dedicated
			// daemon binary next to it, falling through to selfPath would
			// invoke the test binary with hub args like "--socket /path".
			// The test binary's flag.Parse()
			// ignores positional args and runs the entire test suite
			// recursively, producing long-lived leaked processes that stay
			// alive for hours and break subsequent test runs.
			//
			// Callers in test context should set HubPath explicitly or
			// ensure an in-process hub is already listening on SocketPath
			// before calling Connect().
			return lockFile, fmt.Errorf("refusing to self-spawn test binary %q: set AutoStartConfig.HubPath or ensure an in-process hub is listening on %s before calling Connect()", selfPath, c.config.SocketPath)
		} else {
			// Fall back to self-exec if daemon binary not found
			execPath = selfPath
		}
	}

	// Build command arguments
	args := c.config.HubArgs
	if len(args) == 0 {
		args = defaultHubArgs(c.config.SocketPath)
	}

	cmd := exec.Command(execPath, args...)

	// Detach from parent process. The hub's output goes to a file rather
	// than a pipe: the hub outlives this process, and a write to a pipe
	// nobody reads any more would kill it with SIGPIPE.
	cmd.Stdin = nil
	var out *os.File
	if path := c.outputPath(); path != "" {
		out, err = openHubOutput(path)
		if err != nil {
			c.outputErr = err
			out = nil
		}
	}
	if out != nil {
		cmd.Stdout = out
		cmd.Stderr = out
	}

	// Set process group to prevent hub from receiving signals sent to parent
	setSysProcAttr(cmd)

	err = cmd.Start()
	if out != nil {
		out.Close() // the hub has its own descriptor now
	}
	if err != nil {
		return lockFile, fmt.Errorf("failed to start hub process: %w", err)
	}

	// Don't wait for hub (it runs in background), but note if it exits so
	// a startup failure can report how.
	exited := make(chan struct{})
	c.hubExited = exited
	c.startedHub = true
	go func() {
		c.hubExitErr = cmd.Wait()
		close(exited)
	}()

	return lockFile, nil
}

// outputPath is where the hub's output goes, or "" to discard it.
func (c *AutoStartConn) outputPath() string {
	switch c.config.OutputPath {
	case DiscardHubOutput:
		return ""
	case "":
		return c.config.SocketPath + ".output.log"
	default:
		return c.config.OutputPath
	}
}

// openHubOutput opens (truncating) the file the hub's output goes to. It
// refuses anything but a regular file, and does not follow a symlink, since
// the default path may sit in a shared directory.
func openHubOutput(path string) (*os.File, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	if info, err := os.Lstat(path); err == nil && !info.Mode().IsRegular() {
		return nil, fmt.Errorf("%s is not a regular file", path)
	}
	return os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_TRUNC|openNoFollow, 0o600)
}

// startupFailure builds the error for a hub that never came up: the reason,
// how the hub exited if it has, and the end of what it wrote.
func (c *AutoStartConn) startupFailure(reason string) error {
	var b strings.Builder
	b.WriteString(reason)
	if c.hubExited != nil {
		select {
		case <-c.hubExited:
			if c.hubExitErr != nil {
				fmt.Fprintf(&b, "; the hub exited: %v", c.hubExitErr)
			} else {
				b.WriteString("; the hub exited with status 0")
			}
		default:
		}
	}
	path := c.outputPath()
	switch {
	case path == "":
		// Output discarded by request.
	case c.outputErr != nil:
		fmt.Fprintf(&b, "; the hub's output was not captured: %v", c.outputErr)
	default:
		tail, ok := readOutputTail(path, c.waitStart)
		switch {
		case !ok:
		case tail == "":
			fmt.Fprintf(&b, "; the hub wrote nothing to %s", path)
		default:
			fmt.Fprintf(&b, "; the hub's output (%s):\n%s", path, tail)
		}
	}
	return errors.New(b.String())
}

// readOutputTail returns the last StartupOutputTail bytes of the output file,
// trimmed. ok is false when there is no file written since this attempt began
// (another client started the hub and no output of this start exists, or the
// file is left from an earlier hub).
func readOutputTail(path string, since time.Time) (string, bool) {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return "", false
	}
	// Two seconds of slack for coarse filesystem timestamps.
	if !since.IsZero() && info.ModTime().Before(since.Add(-2*time.Second)) {
		return "", false
	}
	f, err := os.Open(path)
	if err != nil {
		return "", false
	}
	defer f.Close()
	offset := info.Size() - StartupOutputTail
	if offset < 0 {
		offset = 0
	}
	buf := make([]byte, info.Size()-offset)
	n, err := f.ReadAt(buf, offset)
	if err != nil && n == 0 && len(buf) > 0 {
		return "", false
	}
	buf = buf[:n]
	if offset > 0 {
		// Drop a rune cut in half at the start and mark the cut.
		for len(buf) > 0 && !utf8.RuneStart(buf[0]) {
			buf = buf[1:]
		}
		return "..." + strings.TrimSpace(string(buf)), true
	}
	return strings.TrimSpace(string(buf)), true
}

func defaultHubArgs(socketPath string) []string {
	return []string{"--socket", socketPath}
}

// isGoTestBinary returns true if the given executable path looks like a Go
// test binary. Go test binaries end in ".test" (or ".test.exe" on Windows) or
// live under a go-build temp directory. Detecting these prevents the
// self-spawn path in startHub() from invoking the test binary with subcommand
// args, which would trigger recursive test-suite execution.
func isGoTestBinary(path string) bool {
	if strings.HasSuffix(path, ".test") || strings.HasSuffix(path, ".test.exe") {
		return true
	}
	// Go test binaries are built into a temp directory named like
	// /tmp/go-build<number>/b001/<pkg>.test on unix or
	// C:\Users\...\AppData\Local\Temp\go-build<number>\b001\<pkg>.test.exe
	// on Windows. The "go-build" segment is stable.
	return strings.Contains(path, string(os.PathSeparator)+"go-build")
}

// acquireStartupLock attempts to acquire an exclusive lock for hub startup.
// Returns the lock file handle on success, or errStartupLockHeld if another
// process holds the lock.
func acquireStartupLock(lockPath string) (*os.File, error) {
	if err := os.MkdirAll(filepath.Dir(lockPath), 0o700); err != nil {
		return nil, err
	}
	f, err := openStartupFile(lockPath)
	if err != nil {
		return nil, err
	}
	if err := lockStartupFile(f); err != nil {
		f.Close()
		return nil, err
	}

	// Write PID and timestamp
	if err := f.Truncate(0); err != nil {
		_ = unlockStartupFile(f)
		f.Close()
		return nil, err
	}
	if _, err := f.Seek(0, 0); err != nil {
		_ = unlockStartupFile(f)
		f.Close()
		return nil, err
	}
	fmt.Fprintf(f, "%d\n", os.Getpid())
	return f, nil
}

// waitForHub waits for the hub to be ready to accept connections.
func (c *AutoStartConn) waitForHub(parent context.Context) error {
	ctx, cancel := context.WithTimeout(parent, c.startTimeout())
	defer cancel()

	ticker := time.NewTicker(c.retryInterval())
	defer ticker.Stop()

	retries := 0
	for {
		select {
		case <-ctx.Done():
			if parent.Err() != nil {
				return parent.Err()
			}
			return c.startupFailure("timeout waiting for hub to start")
		case <-ticker.C:
			err := c.Conn.EnsureConnected()
			if err == nil {
				return nil
			}
			if err != socket.ErrSocketNotFound {
				return err
			}
			retries++
			// MaxRetries <= 0 means rely solely on the context timeout.
			if c.config.MaxRetries > 0 && retries >= c.config.MaxRetries {
				return c.startupFailure("max retries exceeded waiting for hub")
			}
		}
	}
}

// EnsureHubRunning ensures the hub is running, starting it if needed.
// Returns a connected Conn.
func EnsureHubRunning(config AutoStartConfig) (*Conn, error) {
	return EnsureHubRunningContext(context.Background(), config)
}

// EnsureHubRunningContext is EnsureHubRunning, abandoning the wait for a
// starting hub when ctx is cancelled.
func EnsureHubRunningContext(ctx context.Context, config AutoStartConfig) (*Conn, error) {
	client := NewAutoStartConn(config)
	if err := client.ConnectContext(ctx); err != nil {
		return nil, err
	}
	return client.Conn, nil
}

// StopHub connects to a running hub and requests shutdown.
func StopHub(socketPath string) error {
	if socketPath == "" {
		socketPath = socket.DefaultSocketPath(socket.DefaultSocketName)
	}

	conn := NewConn(WithSocketPath(socketPath))
	if err := conn.EnsureConnected(); err != nil {
		if err == socket.ErrSocketNotFound {
			return nil // Hub not running, nothing to stop
		}
		return err
	}
	defer conn.Close()

	// Send SHUTDOWN command
	return conn.Request("SHUTDOWN").OK()
}

// IsHubRunning checks if the hub is running at the given socket path.
func IsHubRunning(socketPath string) bool {
	if socketPath == "" {
		socketPath = socket.DefaultSocketPath(socket.DefaultSocketName)
	}
	return socket.IsRunning(socketPath)
}
