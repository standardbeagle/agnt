package chromecheck

import (
	"os/exec"
	"syscall"
)

// dieWithParent ends Chrome when the test binary is killed. chromedp does this
// by itself, but not for a command that ModifyCmdFunc changes.
func dieWithParent(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Pdeathsig: syscall.SIGKILL}
}
