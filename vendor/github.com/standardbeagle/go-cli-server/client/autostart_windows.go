//go:build windows

package client

import (
	"os/exec"
	"syscall"

	"golang.org/x/sys/windows"
)

// hubCreationFlags keeps a hub alive past the terminal that started it.
//
// CREATE_NO_WINDOW gives the hub a console of its own, with no window. A new
// process group alone leaves it on the starter's console, and closing that
// terminal sends every process on it CTRL_CLOSE_EVENT, which shut the hub and
// everything it managed down. DETACHED_PROCESS would also leave the terminal,
// but with no console at all: each console program the hub starts would open a
// window, and CTRL_BREAK could no longer reach the hub's children.
const hubCreationFlags = syscall.CREATE_NEW_PROCESS_GROUP | windows.CREATE_NO_WINDOW

// setSysProcAttr sets Windows-specific process attributes for daemon mode.
func setSysProcAttr(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CreationFlags: hubCreationFlags,
	}
}

// lockOwnerAlive reports whether the startup-lock owner PID is still a live
// process. OpenProcess fails once the PID is gone.
func lockOwnerAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	handle, err := syscall.OpenProcess(syscall.PROCESS_QUERY_INFORMATION, false, uint32(pid))
	if err != nil {
		return false
	}
	syscall.CloseHandle(handle)
	return true
}

// openNoFollow is zero on Windows; openHubOutput's Lstat check refuses a
// symlink there.
const openNoFollow = 0
