package daemon

import (
	"context"
	"os/exec"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/platform"
	"github.com/stretchr/testify/require"
)

// Opening a session must not stop processes agnt did not start, however alike
// they look. Two real processes named `dotnet` run in the project directory;
// the scan used to SIGTERM every one but the lowest PID.
func TestAutostart_LeavesUnownedProcessesRunning(t *testing.T) {
	project := t.TempDir()
	exited := make(chan int, 2)
	var pids []int
	for range 2 {
		cmd := &exec.Cmd{Path: "/bin/sh", Args: []string{"dotnet", "-c", "read line"}, Dir: project}
		stdin, err := cmd.StdinPipe()
		require.NoError(t, err)
		require.NoError(t, cmd.Start())
		pid, done := cmd.Process.Pid, make(chan struct{})
		pids = append(pids, pid)
		go func() {
			_ = cmd.Wait()
			exited <- pid
			close(done)
		}()
		t.Cleanup(func() {
			_ = stdin.Close()
			<-done
		})
	}

	// Premise: the scanner's process list sees both as `dotnet` in the project.
	require.Eventually(t, func() bool {
		procs, err := platform.Scan()
		if err != nil {
			return false
		}
		seen := 0
		for _, p := range procs {
			if (p.PID == pids[0] || p.PID == pids[1]) && p.Command == "dotnet" && pathMatches(project, p.Cwd) {
				seen++
			}
		}
		return seen == 2
	}, 5*time.Second, 20*time.Millisecond, "premise broken: the scan does not see both processes")

	d := NewForTest(t, DaemonConfig{})
	progress := make(chan AutostartProgress, 64)
	d.makeAutostartStartFn(normalizePath(project), project, "")(context.Background(), progress)

	select {
	case pid := <-exited:
		t.Fatalf("PID %d was stopped; agnt did not start it", pid)
	case <-time.After(500 * time.Millisecond):
	}
}
