//go:build windows

package platform

import (
	"errors"
	"fmt"
	"os"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Scan returns all running processes on Windows.
func Scan() ([]ProcInfo, error) {
	return scanWindows()
}

// scanWindows enumerates processes from a Toolhelp snapshot: one kernel call,
// no child process.
//
// It used to run `tasklist /fo CSV /nh` and parse the output. That had two
// defects. tasklist takes from half a second to several seconds and ran with
// no deadline and no way to cancel, so the daemon's autostart worker (which
// scans on every autostart, collectManagedPIDs) could still be parked in it
// after Daemon.Stop had returned. And tasklist reports no parent PID, so
// every ProcInfo.PPID was 0: the parent-chain walks that protect a managed
// process's children from port cleanup found no children on Windows.
//
// Command and Cmdline are both the image name ("node.exe"), as before; the
// full command line and the working directory need a per-process handle and
// are not read here.
func scanWindows() ([]ProcInfo, error) {
	snapshot, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return nil, fmt.Errorf("process snapshot: %w", err)
	}
	defer windows.CloseHandle(snapshot)

	var entry windows.ProcessEntry32
	entry.Size = uint32(unsafe.Sizeof(entry))
	if err := windows.Process32First(snapshot, &entry); err != nil {
		return nil, fmt.Errorf("process snapshot: %w", err)
	}
	var procs []ProcInfo
	for {
		// PID 0 is the System Idle Process, a placeholder with no image.
		if entry.ProcessID != 0 {
			name := windows.UTF16ToString(entry.ExeFile[:])
			procs = append(procs, ProcInfo{
				PID:     int(entry.ProcessID),
				PPID:    int(entry.ParentProcessID),
				Command: name,
				Cmdline: name,
			})
		}
		if err := windows.Process32Next(snapshot, &entry); err != nil {
			if errors.Is(err, windows.ERROR_NO_MORE_FILES) {
				return procs, nil
			}
			return nil, fmt.Errorf("process snapshot: %w", err)
		}
	}
}

// killPID identifies pid now and terminates that process.
func killPID(pid int, gracefulTimeout int) error {
	if pid <= 1 {
		return fmt.Errorf("invalid pid %d", pid)
	}
	id, ok := identifyProcess(pid)
	if !ok {
		return fmt.Errorf("cannot verify pid %d identity before terminating", pid)
	}
	return killProcess(id, gracefulTimeout)
}

func identifyProcess(pid int) (ProcessIdentity, bool) {
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return ProcessIdentity{}, false
	}
	defer windows.CloseHandle(h)
	birth, ok := handleBirth(h)
	return ProcessIdentity{PID: pid, Birth: birth}, ok
}

// killProcess checks the identity and terminates through one handle, so the
// PID cannot change hands between the two. Windows has no SIGTERM to ask with
// first, so the grace is not used.
func killProcess(id ProcessIdentity, _ int) error {
	p, err := openIdentified(id)
	if err != nil || p == nil {
		return err
	}
	defer p.release()
	return p.kill()
}

// KillProcessTree terminates the process id names and all its descendants. Its
// refusals are KillProcess's: nothing is killed when the PID names another
// process now. A root that has exited still leads its tree for as long as
// someone holds a handle to it.
//
// Not a Job Object: a running process's job cannot be opened, and it may hold
// unrelated processes too (a terminal or an IDE puts everything in one).
func KillProcessTree(id ProcessIdentity) error {
	if id.PID <= 1 || id.Birth == "" {
		return fmt.Errorf("kill tree: incomplete process identity %+v", id)
	}
	root, err := openIdentified(id)
	if err != nil || root == nil {
		return err
	}
	return killTree(root, treeHost{self: os.Getpid(), scan: Scan, open: openTreeProcess})
}

const (
	// winKillAccess is what a handle needs to be checked, terminated and
	// waited on.
	winKillAccess = windows.PROCESS_TERMINATE | windows.PROCESS_QUERY_LIMITED_INFORMATION | windows.SYNCHRONIZE
	// winExitWait bounds the wait for a terminated process to exit.
	// TerminateProcess only starts that; until it is done the process still
	// holds its ports.
	winExitWait = 5 * time.Second
)

// winProc is an open handle and the identity read through it. While it is open
// Windows cannot give the PID to another process.
type winProc struct {
	id ProcessIdentity
	h  windows.Handle
}

func (p *winProc) identity() ProcessIdentity { return p.id }

func (p *winProc) release() { _ = windows.CloseHandle(p.h) }

func (p *winProc) kill() error {
	if p.exited(0) {
		return nil
	}
	// TerminateProcess also fails for a process that is already on its way out.
	err := windows.TerminateProcess(p.h, 1)
	switch {
	case p.exited(winExitWait):
		return nil
	case err != nil:
		return fmt.Errorf("terminate pid %d: %w", p.id.PID, err)
	}
	return fmt.Errorf("pid %d still running %s after TerminateProcess", p.id.PID, winExitWait)
}

func (p *winProc) exited(within time.Duration) bool {
	ev, err := windows.WaitForSingleObject(p.h, uint32(within.Milliseconds()))
	return err == nil && ev == windows.WAIT_OBJECT_0
}

// openProc opens pid for killing. It returns (nil, nil) when no process holds
// the PID.
func openProc(pid int) (*winProc, error) {
	h, err := windows.OpenProcess(winKillAccess, false, uint32(pid))
	if errors.Is(err, windows.ERROR_INVALID_PARAMETER) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("open pid %d: %w", pid, err)
	}
	birth, ok := handleBirth(h)
	if !ok {
		_ = windows.CloseHandle(h)
		return nil, fmt.Errorf("cannot read the creation time of pid %d", pid)
	}
	return &winProc{id: ProcessIdentity{PID: pid, Birth: birth}, h: h}, nil
}

// openIdentified is openProc for the process id names and no other.
func openIdentified(id ProcessIdentity) (*winProc, error) {
	p, err := openProc(id.PID)
	if err != nil || p == nil {
		return nil, err
	}
	if p.id != id {
		p.release()
		return nil, fmt.Errorf("pid %d: %w", id.PID, ErrProcessIdentityChanged)
	}
	return p, nil
}

// openTreeProcess opens pid and reads its recorded parent PID through the same
// handle.
func openTreeProcess(pid int) (treeProcess, int, error) {
	p, err := openProc(pid)
	if err != nil || p == nil {
		return nil, 0, err
	}
	var info windows.PROCESS_BASIC_INFORMATION
	if err := windows.NtQueryInformationProcess(p.h, windows.ProcessBasicInformation,
		unsafe.Pointer(&info), uint32(unsafe.Sizeof(info)), nil); err != nil {
		p.release()
		return nil, 0, fmt.Errorf("read the parent of pid %d: %w", pid, err)
	}
	return p, int(info.InheritedFromUniqueProcessId), nil
}

// ScanWindows is a no-op on native Windows (already covered by Scan).
func ScanWindows() ([]ProcInfo, error) {
	return nil, nil
}

// IsWSL returns false on native Windows. WSL processes run as Linux binaries
// and use the unix build of this package.
func IsWSL() bool {
	return false
}

// ShouldUseWindowsShell always returns true on native Windows. Path is
// ignored — the platform shell is cmd.exe regardless of whether the
// script lives on the C: drive, a UNC share, or anywhere else. The
// signature matches the unix variant so callers can stay
// platform-agnostic.
func ShouldUseWindowsShell(_ string) bool {
	return true
}

// ShouldUseWindowsCommand always selects cmd.exe on native Windows.
func ShouldUseWindowsCommand(_ string) bool { return true }
