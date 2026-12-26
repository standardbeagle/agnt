//go:build !windows

package platform

import (
	"os/exec"
	"syscall"
	"time"
)

// StopOnCancel makes the end of cmd's context ask the program to stop: SIGTERM,
// and SIGKILL if it still runs after grace. exec.CommandContext on its own
// kills at once, so the program never saves anything. Call it before Start.
//
// It signals the program alone. One that starts others in its own process
// group needs StopGroupOnCancel.
func StopOnCancel(cmd *exec.Cmd, grace time.Duration) {
	cmd.Cancel = func() error { return cmd.Process.Signal(syscall.SIGTERM) }
	cmd.WaitDelay = grace
}

// StopGroupOnCancel starts cmd as the leader of its own process group and makes
// the end of its context stop that whole group: SIGTERM, grace, SIGKILL. Wait
// returns only once the group is gone, so a child that is still saving when its
// parent shell has already exited keeps its grace too. Call it before Start.
func StopGroupOnCancel(cmd *exec.Cmd, grace time.Duration) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return KillSessionPGID(cmd.Process.Pid, 0, grace, false) }
	// Bounds Wait on a program outside the group that holds the output open.
	cmd.WaitDelay = grace
}
