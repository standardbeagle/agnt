package daemon

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"runtime"
	"slices"
	"sort"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/platform"
	goprocess "github.com/standardbeagle/go-cli-server/process"
)

// PortConflict describes an unmanaged process blocking a declared port.
//
// PIDs is the union of LinuxPIDs + WindowsPIDs. The split exists so the
// kill path can tell PIDs of this kernel from Windows-side PIDs seen from WSL,
// which only platform.KillWindowsPID (taskkill.exe interop) reaches. On native
// Windows every holder is in WindowsPIDs and is local (windowsPIDsAreLocal);
// on Linux without WSL and on macOS WindowsPIDs is always nil.
type PortConflict struct {
	ScriptName  string `json:"script_name"`
	Port        int    `json:"port"`
	PIDs        []int  `json:"pids"`
	ProcessName string `json:"process_name,omitempty"`

	// LinuxPIDs are sourced from /proc/net/tcp (Linux) or lsof (macOS).
	// Killable via platform.KillPID.
	LinuxPIDs []int `json:"linux_pids,omitempty"`

	// WindowsPIDs are the port table's holders on native Windows. Under WSL
	// they are sourced from netstat.exe via interop, live in the Windows
	// kernel namespace, are unreachable from syscall.Kill, and require
	// platform.KillWindowsPID (taskkill.exe).
	WindowsPIDs []int `json:"windows_pids,omitempty"`
}

// portProbe resolves which PIDs hold a given port, tagged by OS side. It is
// injected so the conflict-classification logic can be unit-tested without
// depending on the real (and, on WSL, intermittent) /proc + netstat.exe scan —
// the source of the TestDetectPortConflicts_* flakes. Production passes
// config.FindPIDsByPortTagged.
type portProbe func(ctx context.Context, port int) (linuxPIDs, windowsPIDs []int)

// detectPortConflicts scans all declared ports from autostart scripts and
// returns conflicts where unmanaged processes hold those ports. Each
// conflict's PIDs are partitioned into LinuxPIDs and WindowsPIDs so the
// kill path can route them to the correct termination primitive. The probe
// is injected (see portProbe).
func detectPortConflicts(ctx context.Context, scripts map[string]*config.ScriptConfig, managedPIDs map[int]bool, probe portProbe) []PortConflict {
	var conflicts []PortConflict

	names := make([]string, 0, len(scripts))
	for name := range scripts {
		names = append(names, name)
	}
	sort.Strings(names)

	for _, name := range names {
		sc := scripts[name]
		for _, port := range sc.Ports {
			linuxPIDs, windowsPIDs := probe(ctx, port)
			if len(linuxPIDs) == 0 && len(windowsPIDs) == 0 {
				continue
			}
			unmanagedLinux := filterUnmanaged(linuxPIDs, managedPIDs)
			// Under WSL, Windows-side PIDs are never in our managed set (we
			// only register Linux PIDs with the ProcessManager), so the
			// "managed" filter does not apply to them. On native Windows they
			// ARE our namespace — every managed process is a Windows PID — so
			// they get the same filter the Linux side does.
			if windowsPIDsAreLocal {
				windowsPIDs = filterUnmanaged(windowsPIDs, managedPIDs)
			}
			if len(unmanagedLinux) == 0 && len(windowsPIDs) == 0 {
				continue
			}
			all := make([]int, 0, len(unmanagedLinux)+len(windowsPIDs))
			all = append(all, unmanagedLinux...)
			all = append(all, windowsPIDs...)
			procName := config.ProcessNameByPID(all[0])
			conflicts = append(conflicts, PortConflict{
				ScriptName:  name,
				Port:        port,
				PIDs:        all,
				ProcessName: procName,
				LinuxPIDs:   unmanagedLinux,
				WindowsPIDs: windowsPIDs,
			})
		}
	}
	return conflicts
}

// filterUnmanaged drops any PIDs the ProcessManager already owns. Returns
// nil rather than an empty slice when nothing remains, matching the
// existing detect path's nil-vs-empty semantics.
func filterUnmanaged(pids []int, managedPIDs map[int]bool) []int {
	if len(pids) == 0 {
		return nil
	}
	if managedPIDs == nil {
		return pids
	}
	var out []int
	for _, pid := range pids {
		if managedPIDs[pid] {
			continue
		}
		out = append(out, pid)
	}
	return out
}

// windowsPIDsAreLocal reports whether the PIDs a port probe tags as
// Windows-side live in this process's own PID namespace. True on native
// Windows, where the probe returns every holder in the windows slice and those
// PIDs include the daemon itself and everything it manages. False under WSL
// (GOOS=linux), where they belong to the Windows kernel and a numeric match
// with one of our Linux PIDs is a coincidence, never an identity.
//
// A variable so the native-Windows classification is testable on any host.
var windowsPIDsAreLocal = runtime.GOOS == "windows"

// protectedPortHolders returns the port holders a kill must never reach: this
// process and anything the ProcessManager owns. It reads both sides of the
// probe result, because which side carries our own PIDs depends on the host
// (see windowsPIDsAreLocal) — checking only the Linux side left the guard
// inert on native Windows.
func protectedPortHolders(linuxPIDs, windowsPIDs []int, self int, isManaged func(pid int) bool) []int {
	candidates := linuxPIDs
	if windowsPIDsAreLocal {
		candidates = append(append([]int(nil), linuxPIDs...), windowsPIDs...)
	}
	var protected []int
	for _, pid := range candidates {
		if pid == self || isManaged(pid) {
			protected = append(protected, pid)
		}
	}
	return protected
}

// scanProcs lists live processes with their parents. A variable so the
// descendant walk in managedTreeChecker is testable without real processes.
var scanProcs = platform.Scan

// managedTreeChecker returns a predicate that is true for a PID the
// ProcessManager owns or any descendant of one. A dev server is rarely the PID
// the manager started: `cmd /c`, `npm run`, `dotnet watch` and friends leave the
// listener one or more levels down, so matching only the managed PID itself
// leaves the process that actually holds the port unprotected. The process
// table is scanned once, on the first PID that is not directly managed.
func managedTreeChecker(pm *goprocess.ProcessManager) func(pid int) bool {
	var parents map[int]int
	return func(pid int) bool {
		if pm == nil {
			return false
		}
		if pm.IsManagedPID(pid) {
			return true
		}
		if parents == nil {
			procs, _ := scanProcs()
			parents = make(map[int]int, len(procs))
			for _, p := range procs {
				parents[p.PID] = p.PPID
			}
		}
		visited := map[int]bool{pid: true}
		for ppid, ok := parents[pid]; ok && ppid > 1 && !visited[ppid]; ppid, ok = parents[ppid] {
			if pm.IsManagedPID(ppid) {
				return true
			}
			visited[ppid] = true
		}
		return false
	}
}

// killPortHoldersGuarded kills whatever listens on port, unless one of the
// holders is this process itself, a PID the ProcessManager owns, or a
// descendant of one. The check and the kill use the same scan. A refusal
// returns the protected PIDs so the caller can surface the skip loudly (Silent
// Failure Prohibition). Without the guard, a proxy listener inside the daemon,
// or a managed dev server sharing the port, gets SIGTERM'd by our own cleanup.
//
// It does not use ProcessManager.KillProcessByPort, for three reasons:
//   - It finds the holders again, so the check above would not cover them.
//   - On macOS it also matches clients of the port, such as the browser.
//   - On Unix its SIGKILL step signals the holder's whole process group, even
//     when the holder does not lead it. A dev server started from a script
//     then takes the script, and everything else in that group, down with it.
func killPortHoldersGuarded(ctx context.Context, pm *goprocess.ProcessManager, port int) (killed, protected []int, err error) {
	defer invalidatePortsCache()
	return killPortHolders(ctx, port, hostPortKillOps(pm))
}

// scanPortListeners is the host scan for a port's listeners. A variable so a
// failed or empty scan can be injected.
var scanPortListeners = config.ScanPortListeners

// errPortHolderUnknown means the port may be held, but the scan named no holder.
var errPortHolderUnknown = errors.New("could not find which process holds the port, so nothing was stopped")

// findPortListeners returns the port's listeners. One scan can fail or miss a
// live listener, and an empty answer lets a launch go ahead over the holder, so
// it scans again while the scan fails or the port still answers. If that finds
// nobody it returns errPortHolderUnknown, never an empty result.
func findPortListeners(ctx context.Context, port int) (linuxPIDs, windowsPIDs []int, err error) {
	var scanErr error
	answers := false
	linuxPIDs, windowsPIDs = findPortHoldersWithRetryUsing(ctx, port,
		func(ctx context.Context, port int) (linux, windows []int) {
			linux, windows, scanErr = scanPortListeners(ctx, port)
			return linux, windows
		},
		func(port int) bool {
			answers = portAnswers(port)
			return answers || scanErr != nil
		},
		sleepWithContext)
	switch {
	case len(linuxPIDs)+len(windowsPIDs) > 0:
		return linuxPIDs, windowsPIDs, nil
	case scanErr != nil:
		return nil, nil, fmt.Errorf("port %d: %w: %w", port, errPortHolderUnknown, scanErr)
	case answers:
		return nil, nil, fmt.Errorf("port %d is in use: %w", port, errPortHolderUnknown)
	}
	return nil, nil, nil
}

func hostPortKillOps(pm *goprocess.ProcessManager) portKillOps {
	return portKillOps{
		listeners:   findPortListeners,
		self:        os.Getpid(),
		isProtected: managedTreeChecker(pm),
		killPID:     killListenerPID,
	}
}

// listenerKillGraceSeconds is how long a listener gets between SIGTERM and
// SIGKILL. Only a test changes it.
var listenerKillGraceSeconds = 3

// portKillOps are the host operations killPortHolders needs. Injected so the
// decision — who is protected, who is selected — runs the same on any OS under
// test.
type portKillOps struct {
	// listeners returns the PIDs LISTENING on the port, tagged by OS side. An
	// error means the holders are unknown, not that there are none.
	listeners func(ctx context.Context, port int) (linuxPIDs, windowsPIDs []int, err error)
	// self is this process's PID.
	self int
	// isProtected is true for a PID the ProcessManager owns or a descendant.
	isProtected func(pid int) bool
	// refuse applies launch policy to the protected check's scan.
	refuse func(linuxPIDs, windowsPIDs []int) error
	// killPID terminates one listener PID.
	killPID func(pid int) error
}

func (ops portKillOps) check(ctx context.Context, port int) (local, protected []int, err error) {
	linux, windows, err := ops.listeners(ctx, port)
	if err != nil {
		return nil, nil, err
	}
	protected = protectedPortHolders(linux, windows, ops.self, ops.isProtected)
	if len(protected) > 0 {
		return nil, protected, nil
	}
	if ops.refuse != nil {
		if err := ops.refuse(linux, windows); err != nil {
			return nil, nil, err
		}
	}
	if windowsPIDsAreLocal {
		linux = append(linux, windows...)
	}
	return linux, nil, nil
}

// killPortHolders is killPortHoldersGuarded with its host operations injected.
// One scan decides both questions: a protected holder refuses the kill, and the
// same scan's listener set is the complete target list, so nothing found by a
// second, different lookup can be killed.
func killPortHolders(ctx context.Context, port int, ops portKillOps) (killed, protected []int, err error) {
	local, protected, err := ops.check(ctx, port)
	if len(protected) > 0 || err != nil {
		return nil, protected, err
	}
	var errs []error
	for _, pid := range portKillTargets(local, ops.self) {
		if killErr := ops.killPID(pid); killErr != nil {
			errs = append(errs, fmt.Errorf("pid %d: %w", pid, killErr))
			continue
		}
		killed = append(killed, pid)
	}
	return killed, nil, errors.Join(errs...)
}

// portKillTargets returns the PIDs to signal: the listener set, de-duplicated, in order, without this process, init, or
// anything that is not a real PID. It takes only the listener set on purpose —
// a process that is a client of the port is not an input, so it cannot be an
// output.
func portKillTargets(listeners []int, self int) []int {
	var targets []int
	seen := make(map[int]bool, len(listeners))
	for _, pid := range listeners {
		if pid <= 1 || pid == self || seen[pid] {
			continue
		}
		seen[pid] = true
		targets = append(targets, pid)
	}
	return targets
}

// killListenerPID terminates one listener: SIGTERM, a grace period, SIGKILL,
// to the PID and — when it leads one — its process group, with the kernel
// birth identity re-checked before escalation (platform.KillPID).
// Children outside that group are not signalled; the port is released once the
// listener is gone.
//
// A listener that exited on its own between the scan and the signal is not a
// failure: the port is free, which is what the caller asked for.
func killListenerPID(pid int) error {
	if err := platform.KillPID(pid, listenerKillGraceSeconds); err != nil && pidAlive(pid) {
		return err
	}
	return nil
}

// killListenerTree is killListenerPID for native Windows, where the listener's
// children go too. One of them may be the next listener in the list.
func killListenerTree(pid int) error {
	if err := platform.KillWindowsPID(pid); err != nil && pidAlive(pid) {
		return err
	}
	return nil
}

// stillHolding returns the Windows-side PIDs, found earlier, that a new scan
// still names as holders of the port. The others exited since, and their PIDs
// may be other programs' now. An error means the holders are unknown.
func stillHolding(ctx context.Context, port int, pids []int) ([]int, error) {
	_, now, err := findPortListeners(ctx, port)
	if err != nil {
		return nil, err
	}
	var held []int
	for _, pid := range pids {
		if slices.Contains(now, pid) {
			held = append(held, pid)
		}
	}
	return held, nil
}

// KillResult reports what happened for each conflict.
type KillResult struct {
	PortConflict
	Killed bool   `json:"killed"`
	Error  string `json:"error,omitempty"`
}

// killPortBlockers kills processes blocking declared ports.
//
// Local holders are looked up again and killed from that scan
// (killPortHolders), never by the PIDs in the conflict: with port-conflict
// "prompt" the user may answer minutes after those were found, and by then one
// may be the PID of an unrelated process. On native Windows a holder's children
// go with it, as taskkill /T does under WSL.
//
// Windows-side PIDs seen from WSL are checked against a new scan too
// (stillHolding), then go through platform.KillWindowsPID, which
// shells to taskkill.exe — required because they live in a different kernel
// namespace and syscall.Kill returns ESRCH for them.
//
// Kill failures are surfaced as warning-severity alerts via eventHub (when
// non-nil), satisfying the Silent Failure Prohibition rule. A nil eventHub is
// allowed for tests and for callers that prefer to inspect the returned
// KillResult.Error directly.
//
// Verifies each port is free after kill.
func killPortBlockers(ctx context.Context, pm *goprocess.ProcessManager, eventHub *EventHub, conflicts []PortConflict) []KillResult {
	results := make([]KillResult, len(conflicts))
	defer invalidatePortsCache()

	for i, c := range conflicts {
		results[i].PortConflict = c

		var errs []string
		fail := func(msg string) {
			errs = append(errs, msg)
			if eventHub != nil {
				eventHub.Deliver("warning", msg)
			}
		}

		remoteWindows := c.WindowsPIDs
		if windowsPIDsAreLocal {
			remoteWindows = nil
		}

		freeWithin := 2 * time.Second

		// A conflict built without the split (PIDs only) is local. Skip the
		// scan when every holder is on the Windows side of WSL.
		if len(c.PIDs) > len(remoteWindows) {
			ops := hostPortKillOps(pm)
			if windowsPIDsAreLocal {
				ops.killPID = killListenerTree
			}
			_, protected, err := killPortHolders(ctx, c.Port, ops)
			if err != nil {
				// "local": these are PIDs of this kernel, as opposed to the
				// Windows-side PIDs below.
				fail(fmt.Sprintf("local kill failed: %v", err))
			}
			if len(protected) > 0 {
				fail(fmt.Sprintf("port %d held by daemon or managed process (PIDs %v), kill skipped", c.Port, protected))
				if len(remoteWindows) == 0 {
					freeWithin = 0 // nothing was ended, so there is nothing to wait for
				}
			}
		}

		if len(remoteWindows) > 0 {
			var err error
			if remoteWindows, err = stillHolding(ctx, c.Port, remoteWindows); err != nil {
				fail(fmt.Sprintf("port %d: Windows-side holders not stopped: %v", c.Port, err))
			}
		}
		for _, pid := range remoteWindows {
			if err := platform.KillWindowsPID(pid); err != nil {
				fail(fmt.Sprintf("port %d: failed to kill Windows-side pid %d: %v", c.Port, pid, err))
			}
		}

		if waitPortFree(c.Port, freeWithin) {
			results[i].Killed = true
			// Even when the port is free, surface kill errors so the
			// caller can see partial failures (e.g. one of three PIDs
			// died on its own while another was access-denied).
			if len(errs) > 0 {
				results[i].Error = joinErrs(errs)
			}
		} else {
			if len(errs) == 0 {
				errs = append(errs, fmt.Sprintf("port %d still in use after kill", c.Port))
			}
			results[i].Error = joinErrs(errs)
		}
	}

	return results
}

// joinErrs concatenates kill errors with a "; " separator for the
// human-readable KillResult.Error field. Single-element slices return
// the message as-is.
func joinErrs(errs []string) string {
	if len(errs) == 1 {
		return errs[0]
	}
	out := errs[0]
	for _, e := range errs[1:] {
		out += "; " + e
	}
	return out
}

// portPoll is how often a wait for a port looks again. Both looks at a port, a
// bind and a dial on loopback, cost microseconds.
const portPoll = 20 * time.Millisecond

// waitPortFree polls until port is free or timeout expires. It looks at least
// once.
func waitPortFree(port int, timeout time.Duration) bool {
	deadline := time.Now().Add(timeout)
	for {
		ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
		if err == nil {
			ln.Close()
			return true
		}
		if !time.Now().Before(deadline) {
			return false
		}
		time.Sleep(portPoll)
	}
}
