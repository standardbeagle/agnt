//go:build !windows

package daemon

import (
	"context"
	"os/exec"
	"syscall"
	"testing"

	goprocess "github.com/standardbeagle/go-cli-server/process"
	"github.com/stretchr/testify/require"
)

// A dev server started from a script shares the script's process group without
// leading it. Freeing its port must leave the rest of the group running, also
// when the server ignores SIGTERM and has to be force-killed.
func TestKillPortHolders_LeavesTheRestOfTheGroupRunning(t *testing.T) {
	defer func(s int) { listenerKillGraceSeconds = s }(listenerKillGraceSeconds)
	listenerKillGraceSeconds = 1
	for name, ignoreTerm := range map[string]bool{"exits on SIGTERM": false, "ignores SIGTERM": true} {
		t.Run(name, func(t *testing.T) {
			leader := exec.Command("sleep", "60")
			leader.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
			require.NoError(t, leader.Start())
			exited := make(chan struct{})
			go func() { _ = leader.Wait(); close(exited) }()
			t.Cleanup(func() { _ = leader.Process.Kill(); <-exited })

			holder := startPortHolderWith(t, "", func(cmd *exec.Cmd) {
				cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true, Pgid: leader.Process.Pid}
				if ignoreTerm {
					cmd.Env = append(cmd.Env, "AGNT_TEST_IGNORE_TERM=1")
				}
			})
			pgid, err := syscall.Getpgid(holder.pid)
			require.NoError(t, err)
			require.Equal(t, leader.Process.Pid, pgid, "premise broken: the holder must share the leader's group")

			pm := goprocess.NewProcessManager(goprocess.DefaultManagerConfig())
			defer func() { _ = pm.Shutdown(context.Background()) }()
			killed, protected, err := killPortHoldersGuarded(context.Background(), pm, holder.port)
			require.NoError(t, err)
			require.Empty(t, protected)
			require.Equal(t, []int{holder.pid}, killed)
			holder.requireExited(t)

			// A signal to the group is queued before the kill call returns,
			// and a killed process is a zombie or gone by the time its Wait
			// returns, so ask the kernel rather than waiting a while.
			require.NoError(t, leader.Process.Signal(syscall.SIGTERM), "the group's leader was killed with the holder")
			<-exited
			status := leader.ProcessState.Sys().(syscall.WaitStatus)
			require.Equal(t, syscall.SIGTERM, status.Signal(), "the group's leader was killed with the holder")
		})
	}
}
