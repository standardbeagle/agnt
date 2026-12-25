//go:build darwin

package process

import (
	"fmt"

	"golang.org/x/sys/unix"
)

// processIdentity returns the start time and owning uid the kernel keeps for
// pid, or "" when there is no such process. See identity_proc.go.
func processIdentity(pid int) string {
	info, err := unix.SysctlKinfoProc("kern.proc.pid", pid)
	if err != nil || int(info.Proc.P_pid) != pid {
		return ""
	}
	start := info.Proc.P_starttime
	return fmt.Sprintf("%d.%06d:%d", start.Sec, start.Usec, info.Eproc.Ucred.Uid)
}

// zombie is SZOMB in <sys/proc.h>.
const zombie = 5

// isZombie reports whether pid has exited and waits for its parent to reap it.
func isZombie(pid int) bool {
	info, err := unix.SysctlKinfoProc("kern.proc.pid", pid)
	return err == nil && int(info.Proc.P_pid) == pid && info.Proc.P_stat == zombie
}
