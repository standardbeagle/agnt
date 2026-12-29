//go:build !windows

package process

import "syscall"

// killOrphanProcess kills an orphan process. When pgid is a real process-group
// leader id (pid == pgid, i.e. the process was started with Setpgid) we signal
// the whole group to catch children; otherwise we only signal the single pid.
// Treating an arbitrary descendant pid as a pgid (kill(-pid)) would blast an
// unrelated process group that happens to share the numeric id.
//
// It kills only the process identity was captured from, and reports whether it
// did. The check sits right before the signal: signals name a pid, not a
// process, so that window can be made small but not closed.
func killOrphanProcess(pid, pgid int, identity string) bool {
	if !isSameProcess(pid, identity) {
		return false
	}
	killed := false
	if pgid > 1 && pgid == pid {
		// pid is its own group leader — killing the group catches its children.
		killed = syscall.Kill(-pgid, syscall.SIGKILL) == nil
	}
	return syscall.Kill(pid, syscall.SIGKILL) == nil || killed
}

// scanDescendantPIDs returns all descendant PIDs for the given process.
// Delegates to findAllDescendants which uses /proc (Linux) or pgrep (macOS).
func scanDescendantPIDs(pid int) []int {
	return findAllDescendants(pid)
}
