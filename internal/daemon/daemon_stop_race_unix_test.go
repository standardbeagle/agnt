//go:build unix

package daemon

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/testutil/wait"
	goprocess "github.com/standardbeagle/go-cli-server/process"
)

// The hub stops itself on a SHUTDOWN command while the daemon's own Stop runs.
// Whichever stopped the hub second was answered at once; when that was Stop, the
// daemon exited and its scripts ran on. The order of models/races/daemon-stop-race.kdl.
func TestStop_WaitsForProcessesTheHubIsStopping(t *testing.T) {
	d := NewForTest(t, DaemonConfig{})
	pm := d.hub.ProcessManager()

	// It takes a moment to end on SIGTERM, so that a Stop that does not wait returns first.
	proc, err := pm.StartCommand(t.Context(), goprocess.ProcessConfig{
		ID: "slow-to-stop", ProjectPath: t.TempDir(), Command: "sh",
		Args: []string{"-c", `trap 'sleep 0.25; exit 0' TERM; echo ready; while :; do sleep 0.05; done`},
	})
	require.NoError(t, err)
	wait.Until(t, "the script installs its trap", func() bool {
		out, _ := proc.CombinedOutput()
		return len(out) > 0
	})

	hubStopped := make(chan error, 1)
	go func() { hubStopped <- d.hub.Stop(context.Background()) }()
	wait.Until(t, "the hub begins to stop its processes", pm.IsShuttingDown)

	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	stopErr := d.Stop(ctx)
	done := proc.IsDone()
	// Before any verdict, so that a failing run leaves no script behind.
	require.NoError(t, wait.For(t, "the hub stops its processes", hubStopped))
	require.NoError(t, stopErr)
	require.True(t, done, "Stop returned while the script (pid %d) still ran", proc.PID())
}
