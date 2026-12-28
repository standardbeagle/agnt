//go:build windows

package daemon

import (
	"os/exec"
	"time"

	"github.com/standardbeagle/agnt/internal/platform"
)

// configureHookProcessGroup makes a hook timeout kill the hook's whole process
// tree, not just the shell. CommandContext's default cancel terminates only the
// direct child, so a hook's children (a dev tool it launched, a pinger) outlived
// the timeout — the Windows side of the Unix process-group kill.
//
// The tree is found from parent links at kill time rather than with a job
// object: a job with KILL_ON_JOB_CLOSE would also reap children a hook
// backgrounds on purpose when the hook finishes normally, which the Unix path
// does not do. Windows has no SIGTERM to ask with first, so the grace is not
// used. WaitDelay bounds how long Wait hangs on a descendant that still holds
// an inherited handle.
//
// The timeout can fire just as the shell exits and Wait lets go of it, after
// which its PID may be another process's. WithHandle keeps the PID the shell's
// for the whole kill, or reports that the shell is already done.
func configureHookProcessGroup(c *exec.Cmd, _ time.Duration) {
	c.Cancel = func() error {
		var killErr error
		err := c.Process.WithHandle(func(uintptr) {
			root, ok := platform.IdentifyProcess(c.Process.Pid)
			if !ok {
				killErr = c.Process.Kill() // the shell alone, through its own handle
				return
			}
			killErr = platform.KillProcessTree(root)
		})
		if err != nil {
			return err
		}
		return killErr
	}
	c.WaitDelay = 2 * time.Second
}
