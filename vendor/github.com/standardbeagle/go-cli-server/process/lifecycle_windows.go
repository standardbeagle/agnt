//go:build windows

package process

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"sync"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	kernel32                     = windows.NewLazySystemDLL("kernel32.dll")
	procGenerateConsoleCtrlEvent = kernel32.NewProc("GenerateConsoleCtrlEvent")
)

const (
	CTRL_C_EVENT     = 0
	CTRL_BREAK_EVENT = 1
)

// setProcAttr sets platform-specific process attributes for Windows.
//
// The child starts suspended: its primary thread runs no code, not even the
// loader, until resumeStartedProcess. Start assigns the job object in between,
// so every process the child creates is born inside the job. Assigned after
// the child was already running, a grandchild it spawned in that window (cmd /c
// starting the real program, a shim starting node) was outside the job and
// survived TerminateJobObject and JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE.
//
// PROC_THREAD_ATTRIBUTE_JOB_LIST would assign the job inside CreateProcess,
// but os/exec builds its own attribute list (parent process and handle list
// only) and offers no way to add to it.
func setProcAttr(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CreationFlags: syscall.CREATE_NEW_PROCESS_GROUP | windows.CREATE_SUSPENDED,
	}
}

// resumeStartedProcess lets a child started suspended by setProcAttr run.
// os/exec closes the primary thread's handle inside Start, so the thread is
// found by walking a thread snapshot. A process created suspended has exactly
// one thread, its primary, until it is resumed.
func resumeStartedProcess(cmd *exec.Cmd) error {
	if cmd.Process == nil {
		return errors.New("process not started")
	}
	return resumeProcessThreads(uint32(cmd.Process.Pid))
}

func resumeProcessThreads(pid uint32) error {
	snap, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPTHREAD, 0)
	if err != nil {
		return fmt.Errorf("thread snapshot: %w", err)
	}
	defer windows.CloseHandle(snap)

	var entry windows.ThreadEntry32
	entry.Size = uint32(unsafe.Sizeof(entry))
	resumed := 0
	for err = windows.Thread32First(snap, &entry); err == nil; err = windows.Thread32Next(snap, &entry) {
		if entry.OwnerProcessID != pid {
			continue
		}
		thread, openErr := windows.OpenThread(windows.THREAD_SUSPEND_RESUME, false, entry.ThreadID)
		if openErr != nil {
			return fmt.Errorf("open thread %d of pid %d: %w", entry.ThreadID, pid, openErr)
		}
		_, resumeErr := windows.ResumeThread(thread)
		windows.CloseHandle(thread)
		if resumeErr != nil {
			return fmt.Errorf("resume thread %d of pid %d: %w", entry.ThreadID, pid, resumeErr)
		}
		resumed++
	}
	if !errors.Is(err, windows.ERROR_NO_MORE_FILES) {
		return fmt.Errorf("walk threads of pid %d: %w", pid, err)
	}
	if resumed == 0 {
		return fmt.Errorf("no thread found for pid %d", pid)
	}
	return nil
}

func createJobObject() (windows.Handle, error) {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return 0, err
	}

	info := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{
		BasicLimitInformation: windows.JOBOBJECT_BASIC_LIMIT_INFORMATION{
			LimitFlags: windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
		},
	}

	_, err = windows.SetInformationJobObject(
		job,
		windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&info)),
		uint32(unsafe.Sizeof(info)),
	)
	if err != nil {
		windows.CloseHandle(job)
		return 0, err
	}

	return job, nil
}

func assignProcessToJob(job windows.Handle, pid int, processHandle uintptr) error {
	return windows.AssignProcessToJobObject(job, windows.Handle(processHandle))
}

func getProcessHandle(cmd *exec.Cmd) (uintptr, error) {
	if cmd.Process == nil {
		return 0, errors.New("process not started")
	}

	handle, err := windows.OpenProcess(
		windows.PROCESS_ALL_ACCESS,
		false,
		uint32(cmd.Process.Pid),
	)
	if err != nil {
		return 0, err
	}

	return uintptr(handle), nil
}

// jobObject is the job that owns a managed process and everything it starts. It
// belongs to the process and is not looked up by pid: Windows gives a pid out
// again as soon as Wait has let go of the process, and a clean-up by pid would
// then end the process that got it.
type jobObject struct {
	mu     sync.Mutex // a closed handle's number may name another object by now
	handle windows.Handle
}

// assign creates the job and puts the started process in it.
func (j *jobObject) assign(cmd *exec.Cmd) error {
	if cmd.Process == nil {
		return errors.New("process not started")
	}

	job, err := createJobObject()
	if err != nil {
		return err
	}

	handle, err := getProcessHandle(cmd)
	if err != nil {
		windows.CloseHandle(job)
		return err
	}
	defer windows.CloseHandle(windows.Handle(handle))

	if err := assignProcessToJob(job, cmd.Process.Pid, handle); err != nil {
		windows.CloseHandle(job)
		return err
	}

	j.mu.Lock()
	defer j.mu.Unlock()
	j.handle = job
	return nil
}

// terminate ends every process in the job, and reports whether it did. Without
// a job, or after close, it does not.
func (j *jobObject) terminate() bool {
	j.mu.Lock()
	defer j.mu.Unlock()
	return j.handle != 0 && windows.TerminateJobObject(j.handle, 1) == nil
}

// close closes the job, which ends what is still in it.
func (j *jobObject) close() {
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.handle != 0 {
		windows.CloseHandle(j.handle)
		j.handle = 0
	}
}

// cleanupReapedProcessGroup ends what the process left running. UPSTREAM: the
// job keeps its processes across Wait, so the guard against a recycled POSIX
// PGID has no Windows analogue.
func (pm *ProcessManager) cleanupReapedProcessGroup(proc *ManagedProcess) {
	proc.job.terminate()
}

// signalProcess sends a termination signal to a process this manager started,
// honoring the requested signal so Windows gets the same graceful-then-forceful
// contract as Unix. Previously it ignored sig and always called
// TerminateJobObject, so a SIGTERM (the graceful phase of StopProcess) was an
// instant hard kill and GracefulTimeout meant nothing.
func (pm *ProcessManager) signalProcess(proc *ManagedProcess, sig syscall.Signal) error {
	if sig == syscall.SIGKILL {
		// Force: terminate the whole job-object tree (children cascade), else kill
		// the bare process, through the handle os/exec holds: it never names
		// another process. Wait releases it when the process has ended, and Kill
		// answers EINVAL from then on.
		if proc.job.terminate() {
			return nil
		}
		err := proc.cmd.Process.Kill()
		if errors.Is(err, os.ErrProcessDone) || errors.Is(err, syscall.EINVAL) {
			return nil
		}
		return err
	}

	// Graceful (SIGTERM): deliver CTRL_BREAK to the child's process group so it can
	// run its shutdown handler. Children are started with CREATE_NEW_PROCESS_GROUP,
	// so their group id equals the PID. If no console is attached (a detached
	// daemon) this fails — return the error WITHOUT hard-killing, so the caller's
	// GracefulTimeout elapses and forceKill (SIGKILL) does the escalation. The
	// same when another process has the pid: the kill goes by handle.
	return pm.askByPID(proc.cmd.Process.Pid, proc.spawnIdentity())
}

// askByPID sends CTRL_BREAK to the group of a process that need not be a
// managed one, such as the owner of a port. identity is what it had when it was
// found; another process that has the pid by now gets nothing.
func (pm *ProcessManager) askByPID(pid int, identity string) error {
	if pm.heldByAnother(pid, identity) {
		return os.ErrProcessDone
	}
	return signalTerm(pid)
}

// killByPID is the kill that follows askByPID: the job if the process is a
// managed one, else the process alone.
func (pm *ProcessManager) killByPID(pid int, identity string) {
	if proc := pm.managedAs(pid, identity); proc != nil && proc.job.terminate() {
		return
	}
	if identity == "" {
		_ = signalKill(pid)
		return
	}
	killOrphanProcess(pid, 0, identity)
}

// signalTerm attempts graceful termination on Windows.
func signalTerm(pid int) error {
	ret, _, err := procGenerateConsoleCtrlEvent.Call(
		uintptr(CTRL_BREAK_EVENT),
		uintptr(pid),
	)
	if ret == 0 {
		return err
	}
	return nil
}

// signalKill forcefully terminates the process on Windows.
func signalKill(pid int) error {
	proc, err := os.FindProcess(pid)
	if err != nil {
		return err
	}
	return proc.Kill()
}

// isProcessAlive checks if a process is still running on Windows.
func isProcessAlive(pid int) bool {
	handle, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return false
	}
	defer windows.CloseHandle(handle)

	var exitCode uint32
	err = windows.GetExitCodeProcess(handle, &exitCode)
	if err != nil {
		return false
	}

	return exitCode == 259 // STILL_ACTIVE
}

// hasReleasedResources reports whether pid has stopped holding kernel resources
// (its handles, and so any port it was listening on). Windows has no zombie
// state: once a process exits, GetExitCodeProcess stops returning STILL_ACTIVE
// and the kernel has already torn down its handles. So "not alive" is exactly
// "resources released" here — no reap step to wait on, unlike the Unix twin
// which also counts a zombie as released.
func hasReleasedResources(pid int) bool {
	return !isProcessAlive(pid)
}

// isNoSuchProcess returns true if the error indicates the process doesn't exist.
func isNoSuchProcess(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, windows.ERROR_INVALID_PARAMETER) {
		return true
	}
	if errors.Is(err, syscall.EINVAL) {
		return true
	}
	return os.IsNotExist(err) || err == os.ErrProcessDone
}

// getProcessGroupID returns the process group ID for a given PID.
func getProcessGroupID(pid int) int {
	return pid
}

// findAllDescendants returns descendant PIDs. On Windows, Job Objects own
// the process tree and cascade-kill automatically via TerminateJobObject,
// so descendant enumeration is unnecessary — returns nil. Callers that
// snapshot descendants for the SIGKILL escalation path still work: the
// Job Object handles the escalation implicitly.
func findAllDescendants(pid int) []int {
	return nil
}
