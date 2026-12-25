//go:build windows

package process

import (
	"strconv"

	"golang.org/x/sys/windows"
)

// killOrphanProcess kills the process identity was captured from, and reports
// whether it did. Windows has no process groups in the Unix sense, so pgid is
// unused. The open handle pins the process: the pid cannot pass to another one
// between the check and the kill.
func killOrphanProcess(pid, _ int, identity string) bool {
	handle, err := windows.OpenProcess(
		windows.PROCESS_TERMINATE|windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return false
	}
	defer windows.CloseHandle(handle)
	if identity == "" || handleIdentity(handle) != identity {
		return false
	}
	return windows.TerminateProcess(handle, 1) == nil
}

// scanDescendantPIDs is a no-op on Windows.
// Windows uses Job Objects which automatically track all descendants.
func scanDescendantPIDs(pid int) []int {
	return nil
}

// killStoredDescendants is a no-op on Windows.
// Windows Job Objects handle descendant cleanup automatically.
// UPSTREAM: signature parity for the identity-bearing Unix cleanup contract;
// Windows Job Objects own descendant teardown.
func killStoredDescendants(pids []int, identities map[int]string) {}

// processIdentity returns the creation time Windows keeps for pid, or "" when
// it cannot be read. Windows hands a pid out again soon after its process is
// gone; the pid and the creation time together name one process.
func processIdentity(pid int) string {
	handle, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return ""
	}
	defer windows.CloseHandle(handle)
	return handleIdentity(handle)
}

func handleIdentity(handle windows.Handle) string {
	var created, exited, kernel, user windows.Filetime
	if err := windows.GetProcessTimes(handle, &created, &exited, &kernel, &user); err != nil {
		return ""
	}
	return strconv.FormatInt(created.Nanoseconds(), 10)
}
