package daemon

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

// PROC STOP on a process that crashed under auto-restart answered "already
// stopped" and left the registration in place, so the monitor relaunched the
// process when its restart delay ran out — after the user had stopped it.
func TestProcStop_ExitedProcessCancelsPendingAutoRestart(t *testing.T) {
	// No t.Parallel(): starts real processes.
	d := newReviewBatchDaemon(t)
	dir := normalizePath(shortTempDir(t))
	id := makeProcessID(dir, "crasher")
	cmd, args := failExec()

	const restartDelay = 2 * time.Second
	cfg := DefaultAutoRestartConfig()
	cfg.Enabled = true
	cfg.MaxRestarts = 5
	cfg.RestartDelay = restartDelay
	_, err := d.StartScript(context.Background(), StartScriptConfig{
		ProcessID: id, ProjectPath: dir, WorkingDir: dir, Command: cmd, Args: args,
		AutoRestart: true, AutoRestartConfig: &cfg,
	})
	require.NoError(t, err)

	// The crash has happened; the monitor is now waiting out the delay.
	require.Eventually(t, func() bool {
		proc, getErr := d.hub.ProcessManager().GetByPath(id, dir)
		return getErr == nil && proc.IsDone() && len(startupEvents(d, id, "exited")) > 0
	}, 10*time.Second, 10*time.Millisecond)
	require.True(t, d.autoRestarter.IsRegistered(id))

	// The proxy is kept while a restart is due.
	d.trackScriptProxy(id, "proxy-of-crasher")

	client := daemonclient.NewClient(daemonclient.WithSocketPath(d.config.SocketPath))
	require.NoError(t, client.Connect())
	t.Cleanup(func() { _ = client.Close() })
	_, err = client.ProcStop(id, false)
	require.NoError(t, err)

	assert.False(t, d.autoRestarter.IsRegistered(id), "PROC STOP must cancel the pending auto-restart")
	wait.Until(t, "the proxy kept for the restart to go", func() bool { return len(scriptProxyIDs(d, id)) == 0 })
	time.Sleep(restartDelay + time.Second)
	assert.Empty(t, startupEvents(d, id, "restarted"), "a stopped process must not be relaunched")
	t.Cleanup(func() { _ = d.hub.ProcessManager().Stop(context.Background(), id) })
}

// A process between two lifetimes is in no registry list, only in the
// auto-restart registrations. A stop by short name must count it: with another
// project's process of that name running, the name looked unique and the stop
// ended the wrong one.
func TestResolveProcToStop_CountsAProcessBeingRelaunched(t *testing.T) {
	// No t.Parallel(): starts real processes.
	d := newReviewBatchDaemon(t)
	running, relaunching := normalizePath(shortTempDir(t)), normalizePath(shortTempDir(t))
	cmd, args := stayAliveExec()
	started, err := d.StartScript(context.Background(), StartScriptConfig{
		ProcessID: makeProcessID(running, "dev"), ProjectPath: running, WorkingDir: running, Command: cmd, Args: args,
	})
	require.NoError(t, err)
	// Registered with no process: what a relaunch looks like midway. (Register
	// would start a monitor, which drops a registration with no process.)
	d.autoRestarter.mu.Lock()
	d.autoRestarter.processes[makeProcessID(relaunching, "dev")] = &processRestartState{
		projectPath: relaunching, monitorCancel: func() {},
	}
	d.autoRestarter.mu.Unlock()

	client := daemonclient.NewClient(daemonclient.WithSocketPath(d.config.SocketPath))
	require.NoError(t, client.Connect())
	t.Cleanup(func() { _ = client.Close() })
	_, err = client.ProcStop("dev", false)
	require.ErrorContains(t, err, "2 projects", "the name belongs to two processes")
	assert.True(t, started.Process.IsRunning(), "the other project's process was stopped")
}
