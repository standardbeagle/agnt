package platform

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// ProcInfo describes a running process discovered via OS-level scanning.
type ProcInfo struct {
	PID     int
	PPID    int    // parent PID (0 if unavailable)
	Command string // basename of the executable
	Cmdline string // full command line
	Cwd     string // working directory (may be empty on some platforms)
}

// ProcessIdentity names one process instance: its PID together with the
// kernel birth identity (ProcessBirthID) observed for it. Every OS recycles
// PIDs, Windows quickly; the pair is not recycled. A caller that finds a PID
// now and kills it later keeps the identity and kills with KillProcess, which
// refuses a PID that now names a different process.
type ProcessIdentity struct {
	PID   int
	Birth string
}

// ErrProcessIdentityChanged is returned (wrapped) when a PID no longer names
// the process an identity was taken from: that one exited and the PID was
// given to another.
var ErrProcessIdentityChanged = errors.New("pid now names a different process")

// IdentifyProcess captures the identity of the process that holds pid now. It
// reports false when no process holds the PID or its birth identity cannot be
// read.
//
// Unlike ProcessBirthID on Windows, it also identifies a process that has
// exited while a handle to it is still open: the PID is still its own.
func IdentifyProcess(pid int) (ProcessIdentity, bool) {
	if pid <= 0 {
		return ProcessIdentity{}, false
	}
	return identifyProcess(pid)
}

// CouldBeChildOf reports whether id was born no earlier than parent. A parent
// PID recorded for a process proves nothing on its own: Windows keeps it after
// the parent has exited, and by then it may be another process's PID. A birth
// identity that cannot be read as a number answers false.
func (id ProcessIdentity) CouldBeChildOf(parent ProcessIdentity) bool {
	whole, frac, ok := splitBirth(id.Birth)
	parentWhole, parentFrac, parentOK := splitBirth(parent.Birth)
	if !ok || !parentOK {
		return false
	}
	if whole != parentWhole {
		return whole > parentWhole
	}
	return frac >= parentFrac
}

// splitBirth reads a birth identity: a decimal counter on Linux and Windows,
// "seconds.microseconds" on macOS.
func splitBirth(birth string) (whole, frac uint64, ok bool) {
	w, f, hasFrac := strings.Cut(birth, ".")
	whole, err := strconv.ParseUint(w, 10, 64)
	if err != nil {
		return 0, 0, false
	}
	if hasFrac {
		if frac, err = strconv.ParseUint(f, 10, 64); err != nil {
			return 0, 0, false
		}
	}
	return whole, frac, true
}

// KillProcess ends exactly the process id names, the way KillPID does. A
// process that is already gone is success. A PID that now names another
// process returns ErrProcessIdentityChanged, and that process is not touched.
func KillProcess(id ProcessIdentity, gracefulTimeout int) error {
	if id.PID <= 1 || id.Birth == "" {
		return fmt.Errorf("kill: incomplete process identity %+v", id)
	}
	return killProcess(id, gracefulTimeout)
}

// KillPID sends SIGTERM to pid, or to its process group when it leads one,
// waits up to gracefulTimeout seconds, then escalates to SIGKILL. On Windows
// it uses TerminateProcess at once. Use it only for a PID that was just
// obtained; one found earlier must be killed with KillProcess.
func KillPID(pid int, gracefulTimeout int) error {
	return killPID(pid, gracefulTimeout)
}
