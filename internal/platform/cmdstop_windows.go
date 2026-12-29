//go:build windows

package platform

import (
	"os/exec"
	"time"
)

// StopOnCancel leaves the end of cmd's context a kill: Windows has no SIGTERM,
// and a console event reaches only a program that shares this one's console.
func StopOnCancel(cmd *exec.Cmd, grace time.Duration) {
	cmd.WaitDelay = grace
}
