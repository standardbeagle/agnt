//go:build !windows

package process

import (
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
)

// setProcAttr sets platform-specific process attributes for Unix systems.
// Each child process gets its own process group so we can signal it
// independently without affecting other processes or the parent daemon.
func setProcAttr(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{
		Setpgid: true, // Create new process group for this process
	}
}

// signalProcess sends a signal to a process this manager started, to its
// process group AND to every descendant, including setsid-escaped grandchildren
// that live in independent sessions or process groups.
//
// The process may be gone already: SIGKILLed by the exec.CommandContext watcher
// (triggered from proc.Cancel()), or reaped while Wait still waits for its
// output. Its pid may even belong to another process, which gets nothing.
//
// The caller should snapshot descendants via ProcessManager.snapshotDescendants
// BEFORE cancelling the process context. The managed-process descendant cache
// and the persistent tracker are consulted here to catch setsid-escaped
// grandchildren that have since been reparented to init.
func (pm *ProcessManager) signalProcess(proc *ManagedProcess, sig syscall.Signal) error {
	pm.signalTree(proc.cmd.Process.Pid, proc.spawnIdentity(), proc, sig)
	return nil
}

// askByPID sends SIGTERM to the tree of a process that need not be a managed
// one, such as the owner of a port. identity is what it had when it was found.
func (pm *ProcessManager) askByPID(pid int, identity string) error {
	pm.signalTree(pid, identity, pm.managedAs(pid, identity), syscall.SIGTERM)
	return nil
}

// killByPID is the SIGKILL that follows askByPID.
func (pm *ProcessManager) killByPID(pid int, _ string) {
	cleanupProcessTree(pid)
}

// signalTree signals the process that pid and identity name, with its group and
// its descendants. proc is its managed process, nil if it has none.
func (pm *ProcessManager) signalTree(pid int, identity string, proc *ManagedProcess, sig syscall.Signal) {
	// Listed before the first signal: the program answers it, or dies of it and
	// leaves its children to init.
	listed := pm.listDescendants(pid, identity, proc)
	if sig != syscall.SIGKILL {
		pm.askToStop(pid, identity, proc, sig, listed)
		return
	}

	pm.signalRoot(pid, identity, proc, sig)

	kill := func(childPID int, identity string) {
		if processIdentity(childPID) != identity {
			return
		}
		_ = syscall.Kill(childPID, sig)
		// Setsid-escaped descendants have their own pgid — signal that
		// group so any grandchildren of the escapee die too.
		signalVerifiedProcessGroup(childPID, sig, onlyIdentity(identity), syscall.Getpgid, syscall.Kill)
	}
	for childPID, d := range listed {
		kill(childPID, d.identity)
	}
	// Again, for what an escaped descendant started in the meantime.
	pm.eachDescendant(pid, identity, proc, func(childPID int, identity string) {
		if _, done := listed[childPID]; !done {
			kill(childPID, identity)
		}
	})
}

// signalRoot signals the process that pid and identity name and its process
// group, and reports whether the group got the signal. Another process that has
// the pid by now gets nothing. The check sits right before the signal: signals
// name a pid, not a process, so that window can be made small but not closed.
func (pm *ProcessManager) signalRoot(pid int, identity string, proc *ManagedProcess, sig syscall.Signal) bool {
	identityFn := pm.identity
	if identity != "" {
		now := pm.identity(pid)
		if now == "" && proc != nil {
			// Reaped, and nobody has the pid. Whoever is left in the group it led
			// holds its output and keeps the number from being given out.
			return syscall.Kill(-pid, sig) == nil
		}
		if !sameStart(now, identity) {
			return false
		}
		identityFn = func(pid int) string {
			if !sameStart(pm.identity(pid), identity) {
				return ""
			}
			return identity
		}
	}
	// UPSTREAM: never assume an arbitrary pid is a group leader. Verify both
	// leadership and stable identity immediately before the negative-PID signal.
	if signalVerifiedProcessGroup(pid, sig, identityFn, syscall.Getpgid, syscall.Kill) {
		return true
	}
	if identity == "" || identityFn(pid) != "" {
		_ = syscall.Kill(pid, sig)
	}
	return false
}

// askToStop sends a signal that a program may answer, such as SIGTERM, to pid's
// process group and to every listed descendant outside of it, once each.
//
// The list is from before the first signal. A program may start a command of
// its own to clean up when the signal arrives; listed afterwards, that command
// would get the signal too. Many programs also take a second signal as "stop at
// once, without cleaning up".
func (pm *ProcessManager) askToStop(pid int, identity string, proc *ManagedProcess, sig syscall.Signal, listed map[int]descendant) {
	asked := make(map[int]bool) // process groups that got the signal
	if pm.signalRoot(pid, identity, proc, sig) {
		asked[pid] = true
	}
	if pm.groupAskedHook != nil {
		pm.groupAskedHook()
	}

	// Each one's group is the one it was in when it was listed: a process that
	// got its group's signal may have left the group since, to clean up.
	// Groups come first, because a descendant's group may be led by another one.
	for childPID, d := range listed {
		if d.pgid == childPID && signalVerifiedProcessGroup(childPID, sig, onlyIdentity(d.identity), syscall.Getpgid, syscall.Kill) {
			asked[childPID] = true
		}
	}
	for childPID, d := range listed {
		if !asked[d.pgid] && processIdentity(childPID) == d.identity {
			_ = syscall.Kill(childPID, sig)
		}
	}
}

// descendant is what a process was when it was listed.
type descendant struct {
	identity string
	pgid     int
}

func (pm *ProcessManager) listDescendants(pid int, identity string, proc *ManagedProcess) map[int]descendant {
	listed := make(map[int]descendant)
	pm.eachDescendant(pid, identity, proc, func(childPID int, identity string) {
		pgid, err := syscall.Getpgid(childPID)
		if err == nil && processIdentity(childPID) == identity {
			listed[childPID] = descendant{identity: identity, pgid: pgid}
		}
	})
	return listed
}

// eachDescendant calls visit once for each descendant of pid, with its
// identity, from every available source:
//  1. live PPID walk (best-effort, may be empty if root is already gone)
//  2. descendant cache on the managed process (snapshotted pre-cancel)
//  3. persistent PID tracker (background scanner results)
//
// The first and the last go by the pid alone. They do not count once another
// process has it: what they found is that one's.
func (pm *ProcessManager) eachDescendant(pid int, identity string, proc *ManagedProcess, visit func(childPID int, identity string)) {
	seen := make(map[int]struct{})
	found := func(childPID int, identity string) {
		if childPID <= 1 || childPID == pid || identity == "" {
			return
		}
		if _, ok := seen[childPID]; ok {
			return
		}
		seen[childPID] = struct{}{}
		visit(childPID, identity)
	}

	live := descendantIdentities(findAllDescendants(pid))
	var tracked []VerifiedDescendant
	if dt, ok := pm.pidTracker.(VerifiedDescendantTracker); ok {
		tracked = dt.GetVerifiedDescendants(pid)
	} else if dt, ok := pm.pidTracker.(DescendantTracker); ok {
		for _, d := range dt.GetDescendants(pid) {
			tracked = append(tracked, VerifiedDescendant{PID: d, Identity: processIdentity(d)})
		}
	}
	// Asked after the walk, so that the answer holds for all of it.
	if pm.heldByAnother(pid, identity) {
		live, tracked = nil, nil
	}

	for d, identity := range live {
		found(d, identity)
	}
	if proc != nil {
		if stored, ok := pm.cleanupIdentities.Load(proc); ok {
			for d, identity := range stored.(map[int]string) {
				found(d, identity)
			}
		}
	}
	for _, d := range tracked {
		found(d.PID, d.Identity)
	}
}

// onlyIdentity is processIdentity for one process: it knows no other that got
// the same pid.
func onlyIdentity(identity string) func(int) string {
	return func(pid int) string {
		if processIdentity(pid) != identity {
			return ""
		}
		return identity
	}
}

// signalVerifiedProcessGroup emits a negative-PID signal only for a confirmed
// stable group leader, and reports whether it was sent. Arbitrary descendant
// PIDs are not PGIDs, and identity must be rechecked across the Getpgid syscall
// reuse window.
func signalVerifiedProcessGroup(pid int, sig syscall.Signal, identityFn func(int) string,
	getpgidFn func(int) (int, error), killFn func(int, syscall.Signal) error,
) bool {
	identity := identityFn(pid)
	if identity == "" {
		return false
	}
	pgid, err := getpgidFn(pid)
	if err != nil || pgid != pid || identityFn(pid) != identity {
		return false
	}
	return killFn(-pid, sig) == nil
}

// cleanupProcessTree kills all descendants of a process, including those that
// escaped to a new session/process group (e.g., dotnet watch → dotnet app).
// First signals the process group, then walks the descendant tree via /proc
// or pgrep to catch escapees.
func cleanupProcessTree(pid int) {
	// 1. Kill the process group (catches most children)
	pgid, err := syscall.Getpgid(pid)
	if err == nil && pgid > 0 {
		_ = syscall.Kill(-pgid, syscall.SIGKILL)
	}

	// 2. Walk the descendant tree to catch children in different groups
	descendants := findAllDescendants(pid)
	for _, childPID := range descendants {
		_ = syscall.Kill(childPID, syscall.SIGKILL)
	}
}

// killStoredDescendants kills PIDs from the tracker's stored descendant list.
// This catches processes that were descendants at the last scan but may have
// been reparented or escaped since then.
func killStoredDescendants(pids []int, identities map[int]string) {
	killStoredDescendantsWith(pids, identities, processIdentity, isProcessAlive, func(pid int) {
		_ = syscall.Kill(pid, syscall.SIGKILL)
	})
}

// UPSTREAM: only identity captured during a trusted live-tree walk authorizes
// a post-Wait kill. Sampling identity after Wait can bless a recycled PID.
func killStoredDescendantsWith(pids []int, identities map[int]string, identityFn func(int) string,
	aliveFn func(int) bool, killFn func(int),
) {
	for _, pid := range pids {
		expected := identities[pid]
		if expected == "" || !aliveFn(pid) || identityFn(pid) != expected {
			continue
		}
		killFn(pid)
	}
}

// findAllDescendants returns all descendant PIDs recursively.
//
// On Linux, walks the full /proc table by PPID to a fixed point. This is
// robust against processes that call setsid() and are reparented to init
// when an intermediate ancestor dies: as long as the walk happens while
// the tree is still intact, it catches every descendant regardless of
// process-group membership.
//
// On non-Linux systems, falls back to `pgrep -P PID` recursion.
func findAllDescendants(pid int) []int {
	if descendants, ok := findAllDescendantsProc(pid); ok {
		return descendants
	}
	return pgrepChildren(pid)
}

// findAllDescendantsProc walks /proc/*/stat PPID fields, building the
// descendant set iteratively until it stabilizes. Returns (nil, false)
// when /proc is not available (non-Linux).
func findAllDescendantsProc(root int) ([]int, bool) {
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return nil, false
	}

	// Collect (pid, ppid) for every numeric /proc entry.
	type procEntry struct {
		pid  int
		ppid int
	}
	procs := make([]procEntry, 0, len(entries))
	for _, e := range entries {
		name := e.Name()
		if len(name) == 0 || name[0] < '0' || name[0] > '9' {
			continue
		}
		pid, err := strconv.Atoi(name)
		if err != nil || pid <= 0 {
			continue
		}
		ppid, ok := readProcPPID(pid)
		if !ok {
			continue
		}
		procs = append(procs, procEntry{pid: pid, ppid: ppid})
	}

	// Iterative BFS/fixed-point: start with root, repeatedly pull in any
	// process whose PPID is already in the set. Each iteration is O(n).
	set := map[int]struct{}{root: {}}
	for {
		added := false
		for _, p := range procs {
			if _, already := set[p.pid]; already {
				continue
			}
			if _, parentIn := set[p.ppid]; parentIn {
				set[p.pid] = struct{}{}
				added = true
			}
		}
		if !added {
			break
		}
	}

	result := make([]int, 0, len(set)-1)
	for pid := range set {
		if pid == root {
			continue
		}
		result = append(result, pid)
	}
	return result, true
}

// readProcPPID parses the PPID (field 4) out of /proc/<pid>/stat.
// The comm field (field 2) is parenthesized and may contain spaces or
// parentheses, so we anchor on the last ')'.
func readProcPPID(pid int) (int, bool) {
	data, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
	if err != nil {
		return 0, false
	}
	s := string(data)
	idx := strings.LastIndexByte(s, ')')
	if idx < 0 || idx+2 >= len(s) {
		return 0, false
	}
	// After ") ": state PPID ...
	fields := strings.Fields(s[idx+2:])
	if len(fields) < 2 {
		return 0, false
	}
	ppid, err := strconv.Atoi(fields[1])
	if err != nil {
		return 0, false
	}
	return ppid, true
}

func pgrepChildren(pid int) []int {
	out, err := exec.Command("pgrep", "-P", strconv.Itoa(pid)).Output()
	if err != nil {
		return nil
	}
	var result []int
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		childPID, err := strconv.Atoi(strings.TrimSpace(line))
		if err != nil || childPID <= 0 {
			continue
		}
		result = append(result, childPID)
		result = append(result, pgrepChildren(childPID)...)
	}
	return result
}

// cleanupReapedProcessGroup handles cleanup after cmd.Wait reaped the leader.
// Any live occupant of its pid now is recycled and must not authorize a group kill.
// UPSTREAM: retain the pre-Wait identity and fail closed on a live replacement.
func (pm *ProcessManager) cleanupReapedProcessGroup(proc *ManagedProcess) {
	cleanupReapedProcessGroupWith(proc.cmd.Process.Pid, proc.spawnIdentity(), pm.identity, isProcessAlive, func(group int) {
		_ = syscall.Kill(-group, syscall.SIGKILL)
	})
}

func cleanupReapedProcessGroupWith(pgid int, originalIdentity string, identityFn func(int) string,
	aliveFn func(int) bool, killGroupFn func(int),
) {
	if pgid <= 1 || aliveFn(pgid) {
		return
	}
	if current := identityFn(pgid); current != "" && current != originalIdentity {
		return
	}
	killGroupFn(pgid)
}

// signalKill sends SIGKILL to the process.
func signalKill(pid int) error {
	return syscall.Kill(pid, syscall.SIGKILL)
}

// isProcessAlive checks if a process is still running.
func isProcessAlive(pid int) bool {
	return syscall.Kill(pid, syscall.Signal(0)) == nil
}

// getProcessGroupID returns the process group ID for a given PID.
func getProcessGroupID(pid int) int {
	pgid, err := syscall.Getpgid(pid)
	if err != nil {
		return pid
	}
	return pgid
}

// resumeStartedProcess is a no-op on Unix: children are not started suspended.
func resumeStartedProcess(cmd *exec.Cmd) error {
	return nil
}

// jobObject is a Windows job object; Unix has process groups instead.
type jobObject struct{}

func (*jobObject) assign(*exec.Cmd) error { return nil }

func (*jobObject) close() {}

// hasReleasedResources reports whether pid has stopped holding kernel resources
// — its file descriptors, and so any port it was listening on.
//
// isProcessAlive answers kill(pid, 0), which succeeds for a zombie: a process
// that has exited but whose parent has not yet reaped it. A zombie holds no
// descriptors, so for "is the port free" purposes it is gone. Waiting for the
// entry to disappear entirely would mean waiting on someone else's wait(2).
func hasReleasedResources(pid int) bool {
	if !isProcessAlive(pid) {
		return true
	}
	return isZombie(pid)
}
