//go:build unix

package main

import (
	"bytes"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/creack/pty"

	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/testutil/sockdir"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

// TestRunNoOverlayExitsWithoutKeypress is the end-to-end regression for `agnt
// run --no-overlay` hanging after the agent exits. Teardown used to join the
// stdin copy goroutine, which was parked in os.Stdin.Read and only returned
// when the user pressed a key. The child here exits immediately and the test
// never writes to the terminal, so the only way agnt can exit is on its own.
//
// Spawns the real binary under a real PTY, so no t.Parallel().
func TestRunNoOverlayExitsWithoutKeypress(t *testing.T) {
	if testing.Short() {
		t.Skip("spawns the agnt binary")
	}
	bin := findAgntBinary(t)

	// A config in the project dir skips the first-run setup gate, so the child
	// is launched exactly once as the coding phase.
	projectDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(projectDir, ".agnt.kdl"), []byte(runTestConfig), 0o644); err != nil {
		t.Fatalf("write config: %v", err)
	}

	master, slave := openRunTestPTY(t)

	const marker = "agnt-no-overlay-child-ran"
	cmd := exec.Command(bin, "run", "--no-overlay", "--no-autostart", "--session", "nooverlay-test",
		"sh", "-c", "echo "+marker)
	cmd.Dir = projectDir
	cmd.Env = append(startRunTestDaemon(t, bin, os.Environ()), "TERM=xterm")
	cmd.Stdin, cmd.Stdout, cmd.Stderr = slave, slave, slave
	if err := cmd.Start(); err != nil {
		t.Fatalf("start agnt run: %v", err)
	}
	_ = slave.Close()

	// Drain the terminal so agnt never blocks on output; keep what it wrote.
	var mu sync.Mutex
	var output strings.Builder
	drained := make(chan struct{})
	go func() {
		defer close(drained)
		buf := make([]byte, 4096)
		for {
			n, err := master.Read(buf)
			if n > 0 {
				mu.Lock()
				output.Write(buf[:n])
				mu.Unlock()
			}
			if err != nil {
				return
			}
		}
	}()

	started := time.Now()
	exited := make(chan error, 1)
	go func() { exited <- cmd.Wait() }()

	select {
	case <-exited:
		t.Logf("agnt run exited %s after launch with no input", time.Since(started).Round(time.Millisecond))
	case <-time.After(90 * time.Second):
		_ = cmd.Process.Kill()
		<-exited
		mu.Lock()
		got := output.String()
		mu.Unlock()
		t.Fatalf("agnt run --no-overlay did not exit after its child exited (no keypress was sent)\noutput:\n%s", got)
	}

	_ = master.Close()
	<-drained
	mu.Lock()
	got := output.String()
	mu.Unlock()
	if !strings.Contains(got, marker) {
		t.Fatalf("child output %q not relayed; got:\n%s", marker, got)
	}
}

// TestRunExitsWithChildStatus is the end-to-end regression for `agnt run`
// reporting success whatever its child did: the wrapped command's exit status
// was dropped and agnt always exited 0.
//
// Spawns the real binary under a real PTY, so no t.Parallel().
func TestRunExitsWithChildStatus(t *testing.T) {
	if testing.Short() {
		t.Skip("spawns the agnt binary")
	}
	bin := findAgntBinary(t)

	projectDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(projectDir, ".agnt.kdl"), []byte(runTestConfig), 0o644); err != nil {
		t.Fatalf("write config: %v", err)
	}
	master, slave := openRunTestPTY(t)

	cmd := exec.Command(bin, "run", "--no-overlay", "--no-autostart", "--session", "exitcode-test",
		"sh", "-c", "exit 7")
	cmd.Dir = projectDir
	cmd.Env = append(startRunTestDaemon(t, bin, os.Environ()), "TERM=xterm")
	cmd.Stdin, cmd.Stdout, cmd.Stderr = slave, slave, slave
	if err := cmd.Start(); err != nil {
		t.Fatalf("start agnt run: %v", err)
	}
	_ = slave.Close()
	go func() { _, _ = io.Copy(io.Discard, master) }()

	exited := make(chan error, 1)
	go func() { exited <- cmd.Wait() }()
	var err error
	select {
	case err = <-exited:
	case <-time.After(90 * time.Second):
		_ = cmd.Process.Kill()
		<-exited
		t.Fatal("agnt run did not exit after its child exited")
	}
	var ee *exec.ExitError
	if !errors.As(err, &ee) || ee.ExitCode() != 7 {
		t.Fatalf("agnt run exit = %v, want status 7 (the child's)", err)
	}
}

// openRunTestPTY opens a PTY pair closed at test cleanup.
func openRunTestPTY(t *testing.T) (master, slave *os.File) {
	t.Helper()
	master, slave, err := pty.Open()
	if err != nil {
		t.Skipf("cannot open a PTY: %v", err)
	}
	t.Cleanup(func() {
		_ = master.Close()
		_ = slave.Close()
	})
	return master, slave
}

// runTestConfig is the .agnt.kdl of a project an `agnt run` test runs in. With
// shims on, the daemon starts a watcher that is made to outlive it and writes to
// the state directory by itself.
const runTestConfig = "shims {\n    enabled false\n}\n"

// startRunTestDaemon starts a daemon for one test's `agnt run` and returns env
// with that daemon's socket and a state directory of the test's own.
//
// A daemon outlives the run that starts it, by design, and keeps the state
// directory it got from that run. Left to start its own, a run given a
// t.TempDir() leaves a daemon writing there while the test removes it. Here the
// daemon is the test's child: it has exited before the directory is removed.
func startRunTestDaemon(t *testing.T, bin string, env []string) []string {
	t.Helper()
	sock := filepath.Join(sockdir.Short(t), "d.sock")
	env = append(slices.Clone(env), "XDG_STATE_HOME="+t.TempDir(), "AGNT_SOCKET="+sock)
	var out bytes.Buffer // read only once the daemon has exited
	daemon := exec.Command(bin, "daemon", "start", "--socket", sock)
	daemon.Dir, daemon.Env = filepath.Dir(sock), env
	daemon.Stdout, daemon.Stderr = &out, &out
	daemon.WaitDelay = 5 * time.Second // a child of the daemon may hold its output open
	if err := daemon.Start(); err != nil {
		t.Fatalf("start the daemon: %v", err)
	}
	exited := make(chan struct{})
	go func() {
		_ = daemon.Wait()
		close(exited)
	}()
	t.Cleanup(func() {
		_ = daemon.Process.Signal(syscall.SIGTERM)
		select {
		case <-exited:
		case <-time.After(30 * time.Second):
			_ = daemon.Process.Kill()
			<-exited
			t.Errorf("the daemon did not stop on SIGTERM:\n%s", out.String())
		}
	})
	wait.Until(t, "the daemon to answer", func() bool {
		select {
		case <-exited:
			t.Fatalf("the daemon ended at its start:\n%s", out.String())
		default:
		}
		return daemonclient.IsRunning(sock)
	}, wait.Within(30*time.Second))
	return env
}
