//go:build !windows

package daemonclient

import (
	"fmt"
	"os"
	"strings"
	"syscall"
)

// ProcessAlive reports whether pid is a running process. A zombie (exited,
// not yet reaped by its parent) is not running.
func ProcessAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	if err := syscall.Kill(pid, 0); err != nil && err != syscall.EPERM {
		return false
	}
	// /proc exists on Linux only; elsewhere signal 0 is the whole answer.
	stat, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
	if err != nil {
		return true
	}
	if i := strings.LastIndexByte(string(stat), ')'); i > 0 && i+2 < len(stat) {
		return stat[i+2] != 'Z'
	}
	return true
}
