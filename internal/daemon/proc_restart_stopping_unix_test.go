//go:build unix

package daemon

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/testutil/wait"
	"github.com/standardbeagle/go-cli-server/process"
)

// PROC RESTART of a process that another stop was still ending dropped it from
// the registry and started a second copy beside it.
func TestProcRestart_WaitsForAProcessThatIsStopping(t *testing.T) {
	// No t.Parallel(): starts real processes.
	t.Run("command", func(t *testing.T) {
		restartWhileStopping(t, func(d *Daemon, old *process.ManagedProcess) error {
			_, err := connectClient(t, d.config.SocketPath).ProcRestart(old.ID)
			return err
		})
	})
	// The process can also start to stop after the command has checked it.
	t.Run("restartProcess", func(t *testing.T) {
		restartWhileStopping(t, func(d *Daemon, old *process.ManagedProcess) error {
			_, err := d.restartProcess(context.Background(), old, "")
			return err
		})
	})
}

func restartWhileStopping(t *testing.T, restart func(d *Daemon, old *process.ManagedProcess) error) {
	t.Helper()
	procCfg := process.DefaultManagerConfig()
	procCfg.GracefulTimeout = 500 * time.Millisecond // well past the 100 ms a restart waits by itself
	d := NewForTest(t, DaemonConfig{
		SocketPath: shortSockPath(t), ProcessConfig: procCfg,
	})
	dir := normalizePath(shortTempDir(t))
	// It ignores SIGTERM, so only the end of the graceful timeout ends it.
	started, err := d.StartScript(context.Background(), StartScriptConfig{
		ProcessID: makeProcessID(dir, "dev"), ProjectPath: dir, WorkingDir: dir,
		Command: "sh", Args: []string{"-c", "trap '' TERM; echo ready; while :; do sleep 0.1; done"},
	})
	require.NoError(t, err)
	old := started.Process
	wait.Until(t, "the process to ignore SIGTERM", func() bool {
		out, _ := old.Stdout()
		return strings.Contains(string(out), "ready")
	})

	stopped := make(chan error, 1)
	go func() { stopped <- d.hub.ProcessManager().StopProcess(context.Background(), old) }()
	wait.Until(t, "the stop to be under way", func() bool { return old.State() == process.StateStopping })

	err = restart(d, old)
	oldEnded := old.IsDone()
	require.NoError(t, err)
	require.True(t, oldEnded, "the old process still ran when its replacement was started")
	replacement, err := d.hub.ProcessManager().GetByPath(old.ID, dir)
	require.NoError(t, err)
	require.NotEqual(t, old.PID(), replacement.PID())
	require.NoError(t, wait.For(t, "the first stop", stopped))
	// It ignores SIGTERM too: do not wait out its grace at the end of the test.
	_, err = d.stopProcess(context.Background(), old.ID, dir, stopForce)
	require.NoError(t, err)
}
