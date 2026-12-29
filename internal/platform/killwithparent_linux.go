//go:build linux

package platform

import (
	"os/exec"
	"syscall"
)

// KillWithParent makes the system kill cmd when this process dies, however it
// dies. Call it before Start. Only Linux can do this.
func KillWithParent(cmd *exec.Cmd) {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.Pdeathsig = syscall.SIGKILL
}
