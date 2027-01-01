package daemon

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
	"github.com/standardbeagle/go-cli-server/process"
	"github.com/stretchr/testify/require"
)

func TestLaunchPortPolicy(t *testing.T) {
	for _, tc := range []struct {
		name, policy, marker   string
		recovery, launch, kill bool
	}{
		{name: "foreign"},
		{name: "bind failure", recovery: true},
		{name: "own", marker: "same", launch: true, kill: true},
		{name: "other script", marker: "script"},
		{name: "other daemon", marker: "daemon"},
		{name: "approved", policy: "auto-kill", launch: true, kill: true},
		{name: "unapproved", policy: "auto-kill"},
		{name: "private daemon", policy: "auto-kill"},
		{name: "skip", policy: "skip", launch: true},
		{name: "fail", policy: "fail"},
		{name: "prompt", policy: "prompt"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if tc.marker == "same" && runtime.GOOS != "linux" && runtime.GOOS != "darwin" {
				t.Skip("cannot read process environment")
			}
			d := newReviewBatchDaemon(t)
			d.config.Private = tc.name == "private daemon"
			dir := normalizePath(t.TempDir())
			id := makeProcessID(dir, "dev")
			if tc.policy != "" {
				data := fmt.Sprintf("project {\n port-conflict %q\n}\n", tc.policy)
				require.NoError(t, os.WriteFile(filepath.Join(dir, ".agnt.kdl"), []byte(data), 0600))
				if tc.name != "unapproved" {
					allowTestProjects(t, dir)
				}
			}
			var marker string
			switch tc.marker {
			case "same":
				marker = d.launchMarker(id)
			case "script":
				marker = d.launchMarker(makeProcessID(dir, "other"))
			case "daemon":
				marker = newReviewBatchDaemon(t).launchMarker(id)
			}
			h := startPortHolder(t, marker)
			cmd, args := stayAliveExec()
			cfg := StartScriptConfig{ProcessID: id, ProjectPath: dir, WorkingDir: dir,
				Command: cmd, Args: args, ExpectedPorts: []int{h.port}}
			if tc.recovery {
				// The watch ends at the bind error. The child is this test
				// binary, which can need longer than the short default just
				// to start under -race on a loaded runner.
				d.config.StartupMonitorTimeout = 30 * time.Second
				cfg.ExpectedPorts = nil
				cfg.Command, cfg.Args = os.Args[0], []string{portHelperArg}
				cfg.Env = []string{fmt.Sprintf("AGNT_TEST_LISTEN_PORT=%d", h.port)}
			}
			result, err := d.StartScript(t.Context(), cfg)
			if tc.launch {
				require.NoError(t, err)
				require.NotNil(t, result)
			} else {
				require.Nil(t, result)
				var refusal *StartupError
				require.ErrorAs(t, err, &refusal)
				require.Equal(t, "port_held", refusal.ErrorType)
				require.Equal(t, h.port, refusal.Port)
				require.Contains(t, refusal.Message, fmt.Sprintf("pid %d", h.pid))
				require.Contains(t, refusal.Message, "cleanup_port")
				require.NotContains(t, refusal.Message, "private-argument")
				events := startupEvents(d, id, "port_held")
				require.Len(t, events, 1)
				require.Equal(t, refusal.Message, events[0].Message)
				_, err := d.ProcessManager().GetByPath(id, dir)
				require.Error(t, err)
				if tc.recovery {
					require.Len(t, startupEvents(d, id, "eaddrinuse_detected"), 1)
				}
			}
			if tc.kill {
				if !strings.Contains(startupLogText(d, id), "killed 1 process(es)") {
					t.Fatalf("no kill of pid %d recorded; startup log:\n%s", h.pid, startupLogText(d, id))
				}
				h.requireExited(t)
			} else {
				h.requireListening(t)
			}
			if tc.policy == "skip" {
				require.Len(t, startupEvents(d, id, "port_cleanup_declined"), 1)
			}
		})
	}
}

func startupLogText(d *Daemon, processID string) string {
	var b strings.Builder
	for _, e := range d.startupErrorStore.Query(StartupLogFilter{ProcessID: processID}) {
		fmt.Fprintf(&b, "%s: %s\n", e.EventType, e.Message)
	}
	return b.String()
}

// injectPortScan replaces the first failures scans of port with a scan that
// found nothing and returned err. A negative count replaces all of them.
func injectPortScan(t *testing.T, port, failures int, err error) {
	t.Helper()
	real := scanPortListeners
	var scans atomic.Int64
	scanPortListeners = func(ctx context.Context, p int) ([]int, []int, error) {
		if p == port && (failures < 0 || scans.Add(1) <= int64(failures)) {
			return nil, nil, err
		}
		return real(ctx, p)
	}
	t.Cleanup(func() { scanPortListeners = real })
}

// A scan that finds no holder on a held port is not a free port. One that
// recovers must still lead to the kill, and one that does not must be reported.
func TestLaunchPortScanMiss(t *testing.T) {
	scanErr := errors.New("injected scan failure")
	for _, tc := range []struct {
		name     string
		failures int
		err      error
		want     string
	}{
		{name: "failed once", failures: 1, err: scanErr},
		{name: "empty once", failures: 1},
		{name: "failed", failures: -1, err: scanErr, want: scanErr.Error()},
		{name: "empty", failures: -1, want: "in use"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d := newReviewBatchDaemon(t)
			dir := normalizePath(t.TempDir())
			id := makeProcessID(dir, "dev")
			require.NoError(t, os.WriteFile(filepath.Join(dir, ".agnt.kdl"),
				[]byte("project {\n port-conflict \"auto-kill\"\n}\n"), 0600))
			allowTestProjects(t, dir)
			h := startPortHolder(t, "")
			injectPortScan(t, h.port, tc.failures, tc.err)
			command, args := stayAliveExec()
			_, err := d.StartScript(t.Context(), StartScriptConfig{
				ProcessID: id, ProjectPath: dir, WorkingDir: dir,
				Command: command, Args: args, ExpectedPorts: []int{h.port},
			})
			require.NoError(t, err)
			if tc.want == "" {
				require.Len(t, startupEvents(d, id, "port_cleanup"), 1, startupLogText(d, id))
				h.requireExited(t)
				return
			}
			h.requireListening(t)
			failed := startupEvents(d, id, "port_cleanup_failed")
			require.Len(t, failed, 1, startupLogText(d, id))
			require.Contains(t, failed[0].Message, tc.want)
		})
	}
}

// A listener too busy to answer in time still holds its port.
func TestFindPortListenersSlowAnswer(t *testing.T) {
	for _, host := range []string{"127.0.0.1", "::1"} {
		t.Run(host, func(t *testing.T) {
			ln, err := net.Listen("tcp", net.JoinHostPort(host, "0"))
			if err != nil && host == "::1" {
				t.Skipf("no IPv6 loopback: %v", err)
			}
			require.NoError(t, err)
			defer ln.Close()
			port := ln.Addr().(*net.TCPAddr).Port
			real := dialPort
			dialPort = func(network, addr string, timeout time.Duration) (net.Conn, error) {
				if addr == ln.Addr().String() {
					return nil, &net.OpError{Op: "dial", Net: network, Err: os.ErrDeadlineExceeded}
				}
				return real(network, addr, timeout)
			}
			t.Cleanup(func() { dialPort = real })
			injectPortScan(t, port, -1, nil)
			_, _, err = findPortListeners(t.Context(), port)
			require.ErrorIs(t, err, errPortHolderUnknown)

			require.NoError(t, ln.Close())
			dialPort = real
			// A free port is not reported as held. The look at it is a dial with
			// a 100 ms limit, which a loaded machine can miss once.
			wait.Until(t, "the closed port to be seen as free", func() bool {
				_, _, err = findPortListeners(t.Context(), port)
				return err == nil
			})
		})
	}
}

// With no holder to kill, bind recovery waits for the port and tries again.
func TestLaunchPortScanMissRecovery(t *testing.T) {
	d := newReviewBatchDaemon(t)
	d.config.StartupMonitorTimeout = 30 * time.Second
	dir := normalizePath(t.TempDir())
	id := makeProcessID(dir, "dev")
	h := startPortHolder(t, "")
	injectPortScan(t, h.port, -1, errors.New("injected scan failure"))
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	launched := make(chan struct{})
	go func() {
		defer close(launched)
		_, _ = d.StartScript(ctx, StartScriptConfig{
			ProcessID: id, ProjectPath: dir, WorkingDir: dir,
			Command: os.Args[0], Args: []string{portHelperArg},
			Env: []string{fmt.Sprintf("AGNT_TEST_LISTEN_PORT=%d", h.port)},
		})
	}()
	show := wait.Show(func() string { return startupLogText(d, id) })
	wait.Until(t, "the failed scan to be reported", func() bool {
		return len(startupEvents(d, id, "port_cleanup_failed")) == 1
	}, wait.Within(30*time.Second), show)
	holder, err := os.FindProcess(h.pid)
	require.NoError(t, err)
	require.NoError(t, holder.Kill())
	h.requireExited(t)
	wait.Until(t, "the script to be started again on the freed port", func() bool {
		conn, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", h.port), time.Second)
		if err != nil {
			return false
		}
		_ = conn.Close()
		return true
	}, wait.Within(30*time.Second), show)
	cancel()
	<-launched
}

// A netstat that cannot run is an error, not a port without listeners.
func TestScanPortListenersReportsNetstatFailure(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("native Windows only: the scan runs netstat")
	}
	t.Setenv("PATH", t.TempDir())
	_, _, err := config.ScanPortListeners(t.Context(), 1)
	require.ErrorContains(t, err, "netstat")
}

func TestLaunchPortPolicyMultiPort(t *testing.T) {
	if runtime.GOOS != "linux" && runtime.GOOS != "darwin" {
		t.Skip("cannot read process environment")
	}
	d := newReviewBatchDaemon(t)
	dir := normalizePath(t.TempDir())
	id := makeProcessID(dir, "dev")
	own := startPortHolder(t, d.launchMarker(id))
	foreign := startPortHolder(t, "")
	command, args := stayAliveExec()
	_, err := d.StartScript(t.Context(), StartScriptConfig{
		ProcessID: id, ProjectPath: dir, WorkingDir: dir, Command: command, Args: args,
		ExpectedPorts: []int{own.port, foreign.port},
	})
	var refusal *StartupError
	require.ErrorAs(t, err, &refusal)
	require.Equal(t, foreign.port, refusal.Port)
	own.requireListening(t)
	foreign.requireListening(t)
}

func TestLaunchPortPolicyAutoRestart(t *testing.T) {
	d := newReviewBatchDaemon(t)
	dir := normalizePath(t.TempDir())
	id := makeProcessID(dir, "dev")
	command, args := failExec()
	dead, err := d.ProcessManager().StartCommand(t.Context(), process.ProcessConfig{
		ID: id, ProjectPath: dir, Command: command, Args: args,
	})
	require.NoError(t, err)
	<-dead.Done()
	h := startPortHolder(t, "")
	cfg := DefaultAutoRestartConfig()
	cfg.Enabled = true
	cfg.RestartDelay = 0
	cfg.MaxRestarts = 1
	d.autoRestarter.Register(id, cfg, command, args, nil, []int{h.port}, dir, dir)
	done := make(chan struct{})
	go func() {
		d.autoRestarter.wg.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("restart monitor did not exit")
	}
	held := startupEvents(d, id, "port_held")
	failed := startupEvents(d, id, "restart_failed")
	require.Len(t, held, 1)
	require.Len(t, failed, 1)
	require.Contains(t, failed[0].Message, held[0].Message)
	h.requireListening(t)
}

func TestLaunchPortPolicyAutostart(t *testing.T) {
	if runtime.GOOS != "linux" && runtime.GOOS != "darwin" {
		t.Skip("cannot read process environment")
	}
	d := newReviewBatchDaemon(t)
	dir := normalizePath(t.TempDir())
	id := makeProcessID(dir, "dev")
	h := startPortHolder(t, d.launchMarker(id))
	command, args := stayAliveExec()
	writeConfig(t, dir, fmt.Sprintf("scripts {\n dev {\n %s\n autostart true\n ports %d\n }\n}\n", kdlExec(command, args), h.port))
	result := d.RunAutostart(t.Context(), dir)
	require.Empty(t, result.PortConflicts)
	require.Empty(t, result.Errors)
	require.Contains(t, result.Scripts, "dev")
	h.requireExited(t)
}
